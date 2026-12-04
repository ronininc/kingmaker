import assert from 'node:assert/strict';
import express from '../../server/node_modules/express/index.js';
import { connectorPermissionGrantsRouter } from '../../server/src/routes/connector-permission-grants.js';
import { classifyPermissionVoiceResponse, ConnectorPermissionGrantRuntime, PERMISSION_GRANT_CONNECTORS } from '../../server/src/runtime/connector-permission-grants.js';
import {
  CS_KEYS, nonePrincipal, registerControlService, resetControlSurfaceForTests, runWithTurnPrincipal,
  type Principal, type PrincipalKind, type PrincipalVerifier,
} from '../../server/src/runtime/control-surface/contracts.js';

process.env.NODE_ENV = 'test';

// PRINCIPAL-DERIVED CONFIRMATION. A grant's voiceConfirmed / typedFallbackConfirmed flags come from WHO is on
// the request (the control-surface PrincipalVerifier, or the turn principal), never from the request body:
// voiceConfirmed = owner_voice, typedFallbackConfirmed = operator_typed. The verifier is WP1's; here a FAKE
// verifier maps the test header x-test-principal to a principal kind (loopback without it = local_process).
const principalOf = (kind: PrincipalKind, tenantId: string, userId: string): Principal => ({
  ...nonePrincipal(tenantId, userId, kind === 'owner_voice' ? 'owner_match' : kind === 'operator_typed' ? 'desktop_nonce' : 'local_process', true),
  kind,
});
const fakeVerifier: PrincipalVerifier = {
  fromTurn: () => { throw new Error('not used'); },
  fromHttpRequest: (req, ids) => principalOf((String(req.header('x-test-principal') ?? '') || 'local_process') as PrincipalKind, ids.tenantId, ids.userId),
  consumeDecision: () => true,
};
resetControlSurfaceForTests();
registerControlService(CS_KEYS.principal, fakeVerifier);

const app = express();
// A mount whose requests run inside an HTTP-turn principal context (as WP5's conversation turn does).
app.use('/turn-owner/api/connector-permission-grants', (_req, _res, next) => runWithTurnPrincipal(principalOf('owner_voice', 'tenant-a', 'owner'), () => next()), connectorPermissionGrantsRouter);
app.use('/api/connector-permission-grants', connectorPermissionGrantsRouter);
const server = app.listen(0);
const origin = `http://127.0.0.1:${(server.address() as any).port}`;
const base = `${origin}/api/connector-permission-grants`;
const OWNER = { 'x-test-principal': 'owner_voice' };
const TYPED = { 'x-test-principal': 'operator_typed' };

async function get(path: string, tenant = 'tenant-a') {
  const res = await fetch(`${base}${path}`, { headers: { 'x-tenant-id': tenant } });
  return res.json() as Promise<any>;
}
async function post(path: string, body: any, tenant = 'tenant-a', headers: Record<string, string> = {}, root = base) {
  const res = await fetch(`${root}${path}`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-tenant-id': tenant, ...headers }, body: JSON.stringify(body) });
  return { status: res.status, body: (await res.json()) as any };
}

async function main() {
  await post('/test/reset', {});

  // ── Classifier: explicit intents map correctly, vague answers do not grant ──
  assert.equal(classifyPermissionVoiceResponse('Yes, until I revoke it.').intent, 'grant');
  assert.equal(classifyPermissionVoiceResponse('Yes, until I revoke it.').duration, 'persistent_until_revoked');
  assert.equal(classifyPermissionVoiceResponse('Only once.').intent, 'grant');
  assert.equal(classifyPermissionVoiceResponse('Only once.').duration, 'once');
  assert.equal(classifyPermissionVoiceResponse('Yes, but only for this session.').duration, 'session');
  assert.equal(classifyPermissionVoiceResponse('No.').intent, 'deny');
  assert.equal(classifyPermissionVoiceResponse("Don't allow that.").intent, 'deny');
  assert.equal(classifyPermissionVoiceResponse('Revoke Gmail access.').intent, 'revoke');
  assert.equal(classifyPermissionVoiceResponse('Show my permissions.').intent, 'show');
  assert.equal(classifyPermissionVoiceResponse('Whatever.').intent, 'ambiguous');
  assert.equal(classifyPermissionVoiceResponse('Sure.').intent, 'ambiguous');
  assert.equal(classifyPermissionVoiceResponse('Allow Gmail drafts only.').scopeHint, 'draft_only');
  assert.equal(classifyPermissionVoiceResponse('Allow Gmail read-only.').scopeHint, 'read_only');

  // ── Request Gmail read permission ──
  const gmailRead = await post('/request', { connectorId: 'gmail', requestedScope: 'connector_read', duration: 'session', transcriptReviewed: true });
  assert.equal(gmailRead.status, 201);
  assert.equal(gmailRead.body.data.status, 'pending_voice_confirmation');
  assert.equal(gmailRead.body.data.rawAudioStored, false);
  assert.equal(gmailRead.body.data.rawTranscriptStoredByDefault, false);
  assert.equal(gmailRead.body.data.actionStillRequiresConfirmation, true);
  assert.equal(gmailRead.body.data.truthBoundaries.permissionGrantDoesNotExecuteAction, true);

  // ── Request Gmail draft permission ──
  const gmailDraft = await post('/request', { connectorId: 'gmail', requestedScope: 'draft_create', duration: 'persistent_until_revoked', transcriptReviewed: true });
  assert.equal(gmailDraft.body.data.requestedScope, 'draft_create');

  // ── No unreviewed transcript grant ── (fails closed to clarification_required)
  const unreviewed = await post(`/${gmailRead.body.data.grantId}/voice-confirm`, { transcriptText: 'Yes.', transcriptReviewed: false }, 'tenant-a', OWNER);
  assert.equal(unreviewed.body.data.status, 'clarification_required');

  // ── voice-confirm once ──
  const once = await post('/request', { connectorId: 'sms_twilio', requestedScope: 'send_message', duration: 'once', transcriptReviewed: true });
  const onceConfirm = await post(`/${once.body.data.grantId}/voice-confirm`, { transcriptText: 'Only once.', transcriptReviewed: true, voiceConfirmed: true }, 'tenant-a', OWNER);
  assert.equal(onceConfirm.body.data.status, 'granted');
  assert.equal(onceConfirm.body.data.duration, 'once');

  // ── voice-confirm session ──
  const sessionConfirm = await post(`/${gmailRead.body.data.grantId}/voice-confirm`, { transcriptText: 'Yes, for this session.', transcriptReviewed: true, voiceConfirmed: true }, 'tenant-a', OWNER);
  assert.equal(sessionConfirm.body.data.status, 'granted');

  // ── voice-confirm persistent_until_revoked ──
  const persistentConfirm = await post(`/${gmailDraft.body.data.grantId}/voice-confirm`, { transcriptText: 'Yes, until I revoke it.', transcriptReviewed: true, voiceConfirmed: true }, 'tenant-a', OWNER);
  assert.equal(persistentConfirm.body.data.status, 'granted');
  assert.equal(persistentConfirm.body.data.duration, 'persistent_until_revoked');

  // ── ambiguous voice response requires clarification (persistent/write) ──
  const cloverApply = await post('/request', { connectorId: 'clover', requestedScope: 'clover_apply', duration: 'persistent_until_revoked', transcriptReviewed: true });
  const ambiguous = await post(`/${cloverApply.body.data.grantId}/voice-confirm`, { transcriptText: 'Sure, whatever.', transcriptReviewed: true, voiceConfirmed: true }, 'tenant-a', OWNER);
  assert.equal(ambiguous.body.data.status, 'clarification_required');

  // ── raw audio is rejected ──
  const audioReq = await post('/request', { connectorId: 'google_chat', requestedScope: 'send_message', duration: 'session', transcriptReviewed: true });
  const audioReject = await post(`/${audioReq.body.data.grantId}/voice-confirm`, { transcriptText: 'data:audio/wav;base64,AAAA', transcriptReviewed: true }, 'tenant-a', OWNER);
  assert.equal(audioReject.body.data.status, 'blocked');

  // ── deny permission ──
  const denyReq = await post('/request', { connectorId: 'gmail', requestedScope: 'send_message', duration: 'session', transcriptReviewed: true });
  const deny = await post(`/${denyReq.body.data.grantId}/voice-confirm`, { transcriptText: 'No.', transcriptReviewed: true });
  assert.equal(deny.body.data.status, 'denied');

  // ── malformed or already-expired explicit windows fail closed ──
  const malformedExpiryRequest = await post('/request', { connectorId: 'gmail', requestedScope: 'connector_read', duration: 'expires_at', transcriptReviewed: true });
  const malformedExpiry = await post(`/${malformedExpiryRequest.body.data.grantId}/voice-confirm`, { transcriptText: 'Yes, allow it.', transcriptReviewed: true, voiceConfirmed: true, expiresAt: 'not-a-date' }, 'tenant-a', OWNER);
  assert.equal(malformedExpiry.body.ok, false);
  assert.equal(malformedExpiry.body.error, 'INVALID_GRANT_EXPIRY');
  const pastExpiryRequest = await post('/request', { connectorId: 'gmail', requestedScope: 'connector_read', duration: 'expires_at', transcriptReviewed: true });
  const pastExpiry = await post(`/${pastExpiryRequest.body.data.grantId}/voice-confirm`, { transcriptText: 'Yes, allow it.', transcriptReviewed: true, voiceConfirmed: true, expiresAt: '2020-01-01T00:00:00.000Z' }, 'tenant-a', OWNER);
  assert.equal(pastExpiry.body.ok, false);
  assert.equal(pastExpiry.body.error, 'INVALID_GRANT_EXPIRY');

  // ── check: granted vs missing ──
  const smsCheck = await post('/check', { connectorId: 'sms_twilio', requestedScope: 'send_message' });
  assert.equal(smsCheck.body.data.granted, true);
  assert.equal(smsCheck.body.data.actionStillRequiresConfirmation, true);
  const missingCheck = await post('/check', { connectorId: 'google_calendar', requestedScope: 'calendar_write' });
  assert.equal(missingCheck.body.data.permissionRequired, true);
  assert.equal(missingCheck.body.data.granted, false);

  // ── once consume expires the single-use grant ──
  const smsConsume = await post('/check', { connectorId: 'sms_twilio', requestedScope: 'send_message', consume: true });
  assert.equal(smsConsume.body.data.granted, true);
  const smsAfter = await post('/check', { connectorId: 'sms_twilio', requestedScope: 'send_message' });
  assert.equal(smsAfter.body.data.granted, false);

  // ── persistent grant is revocable ── (revoke the granted persistent draft)
  const revoked = await post(`/${gmailDraft.body.data.grantId}/revoke`, { reason: 'test revoke' });
  assert.equal(revoked.body.data.status, 'revoked');
  assert.ok(revoked.body.data.revokedAt);

  // ── revoke-by-connector ── (grant then revoke all gmail)
  const g2 = await post('/request', { connectorId: 'gmail', requestedScope: 'connector_read', duration: 'session', transcriptReviewed: true });
  await post(`/${g2.body.data.grantId}/voice-confirm`, { transcriptText: 'Yes, allow it for this session.', transcriptReviewed: true }, 'tenant-a', TYPED);
  const revokeAll = await post('/revoke-by-connector', { connectorId: 'gmail' });
  assert.ok(revokeAll.body.data.revoked >= 1);
  const gmailStillGranted = (await post('/check', { connectorId: 'gmail', requestedScope: 'connector_read' })).body.data.granted;
  assert.equal(gmailStillGranted, false);

  // ── list + active + audits + persistence posture ──
  const list = await get('/');
  assert.equal(list.data.persistenceMode, 'SESSION_ONLY_IN_MEMORY');
  assert.equal(list.data.persistentGrantsSurviveRestart, false);
  assert.ok(Array.isArray(list.data.grants) && list.data.grants.length > 0);
  const audits = await get('/audits');
  assert.ok(audits.data.length > 0);
  assert.ok(audits.data.every((a: any) => a.rawAudioStored === false));

  // ── connector readiness (config + permission) ──
  const readiness = await get('/connector-readiness');
  const gmailBoard = readiness.data.board.find((b: any) => b.connectorId === 'gmail');
  assert.equal(gmailBoard.readinessState, 'CONFIG_REQUIRED'); // unconfigured in bare test env
  assert.ok(readiness.data.unsupportedChannels.some((c: any) => c.channel === 'imessage' && c.readinessState === 'UNSUPPORTED_CHANNEL'));

  // ── unknown connector / scope / duration fail closed ──
  assert.equal((await post('/request', { connectorId: 'nonexistent', requestedScope: 'connector_read', transcriptReviewed: true })).body.ok, false);
  assert.equal((await post('/request', { connectorId: 'gmail', requestedScope: 'not_a_scope', transcriptReviewed: true })).body.ok, false);
  assert.equal((await post('/request', { connectorId: 'gmail', requestedScope: 'connector_read', duration: 'forever_always', transcriptReviewed: true })).body.ok, false);

  // ── tenant isolation: tenant-b sees none of tenant-a's grants ──
  const otherTenant = await get('/', 'tenant-b');
  assert.equal(otherTenant.data.grants.length, 0);

  // ── PRINCIPAL-DERIVED CONFIRMATION (body flags are IGNORED) ──
  // G-P1: a body voiceConfirmed:true without an owner principal is ignored -> OWNER_REQUIRED, nothing granted.
  const forged = await post('/request', { connectorId: 'gmail', requestedScope: 'send_message', duration: 'session', transcriptReviewed: true });
  const forgedConfirm = await post(`/${forged.body.data.grantId}/voice-confirm`, { transcriptText: 'Yes, allow it for this session.', transcriptReviewed: true, voiceConfirmed: true, typedFallbackConfirmed: true });
  assert.equal(forgedConfirm.status, 403, 'a local caller claiming voiceConfirmed in the body must be refused');
  assert.equal(forgedConfirm.body.ok, false);
  assert.equal(forgedConfirm.body.error, 'OWNER_REQUIRED');
  assert.equal((await get(`/${forged.body.data.grantId}`)).data.status, 'pending_voice_confirmation', 'the refused confirmation must not change the grant');
  // G-P2: an unverified voice (a stranger, the TV) is refused the same way.
  const strangerConfirm = await post(`/${forged.body.data.grantId}/voice-confirm`, { transcriptText: 'Yes, allow it for this session.', transcriptReviewed: true, voiceConfirmed: true }, 'tenant-a', { 'x-test-principal': 'unverified_voice' });
  assert.equal(strangerConfirm.status, 403);
  assert.equal(strangerConfirm.body.error, 'OWNER_REQUIRED');
  // G-P3: the owner's attested voice grants, and the recorded flags come from the principal, not the body.
  const ownerConfirm = await post(`/${forged.body.data.grantId}/voice-confirm`, { transcriptText: 'Yes, allow it for this session.', transcriptReviewed: true, voiceConfirmed: false, typedFallbackConfirmed: true }, 'tenant-a', OWNER);
  assert.equal(ownerConfirm.body.data.status, 'granted');
  assert.equal(ownerConfirm.body.data.voiceConfirmed, true, 'voiceConfirmed = (principal.kind === owner_voice), whatever the body says');
  assert.equal(ownerConfirm.body.data.typedFallbackConfirmed, false, 'typedFallbackConfirmed = (principal.kind === operator_typed), whatever the body says');
  // G-P4: an operator-typed confirmation records typedFallbackConfirmed only.
  const typedReq = await post('/request', { connectorId: 'google_chat', requestedScope: 'send_message', duration: 'session', transcriptReviewed: true });
  const typedConfirm = await post(`/${typedReq.body.data.grantId}/voice-confirm`, { transcriptText: 'Yes, allow it for this session.', transcriptReviewed: true, voiceConfirmed: true }, 'tenant-a', TYPED);
  assert.equal(typedConfirm.body.data.status, 'granted');
  assert.equal(typedConfirm.body.data.voiceConfirmed, false);
  assert.equal(typedConfirm.body.data.typedFallbackConfirmed, true);
  // G-P5: the TURN principal (currentTurnPrincipal) wins over the HTTP request's principal.
  const turnReq = await post('/request', { connectorId: 'google_calendar', requestedScope: 'calendar_read', duration: 'session', transcriptReviewed: true });
  const turnConfirm = await post(`/${turnReq.body.data.grantId}/voice-confirm`, { transcriptText: 'Yes, for this session.', transcriptReviewed: true }, 'tenant-a', {}, `${origin}/turn-owner/api/connector-permission-grants`);
  assert.equal(turnConfirm.body.data.status, 'granted', 'an owner-voice turn principal confirms even when the HTTP peer is a local process');
  assert.equal(turnConfirm.body.data.voiceConfirmed, true);
  // G-P6: saying NO needs no authority (the safe direction stays open to anyone).
  const denyAnyone = await post('/request', { connectorId: 'gmail', requestedScope: 'send_message', duration: 'session', transcriptReviewed: true });
  const denied = await post(`/${denyAnyone.body.data.grantId}/voice-confirm`, { transcriptText: 'No.', transcriptReviewed: true });
  assert.equal(denied.body.data.status, 'denied', 'anyone may deny');
  assert.equal(denied.body.data.voiceConfirmed, false);
  // G-P7: with NO verifier registered and no turn principal, a grant fails closed (OWNER_REQUIRED).
  resetControlSurfaceForTests();
  const noAuthorityReq = await post('/request', { connectorId: 'gmail', requestedScope: 'connector_read', duration: 'session', transcriptReviewed: true });
  const noAuthority = await post(`/${noAuthorityReq.body.data.grantId}/voice-confirm`, { transcriptText: 'Yes, for this session.', transcriptReviewed: true, voiceConfirmed: true }, 'tenant-a', OWNER);
  assert.equal(noAuthority.status, 403);
  assert.equal(noAuthority.body.error, 'OWNER_REQUIRED', 'no principal resolvable -> OWNER_REQUIRED (fail closed)');
  registerControlService(CS_KEYS.principal, fakeVerifier);

  // ── mcp_generic is grantable (it was UNKNOWN_CONNECTOR, so check() always answered 'none') ──
  assert.ok(PERMISSION_GRANT_CONNECTORS.some((c) => c.connectorId === 'mcp_generic' && c.supported), 'mcp_generic must be a permission-grant connector');
  const mcpReq = await post('/request', { connectorId: 'mcp_generic', requestedScope: 'connector_read', duration: 'session', transcriptReviewed: true });
  assert.equal(mcpReq.status, 201, `mcp_generic request must be accepted (got ${JSON.stringify(mcpReq.body.error)})`);
  const mcpNone = await post('/check', { connectorId: 'mcp_generic', requestedScope: 'connector_read' });
  assert.equal(mcpNone.body.data.status, 'pending_voice_confirmation', 'a pending mcp_generic grant is visible to check()');
  const mcpGrant = await post(`/${mcpReq.body.data.grantId}/voice-confirm`, { transcriptText: 'Yes, for this session.', transcriptReviewed: true }, 'tenant-a', OWNER);
  assert.equal(mcpGrant.body.data.status, 'granted');
  assert.equal((await post('/check', { connectorId: 'mcp_generic', requestedScope: 'connector_read' })).body.data.granted, true);
  const mcpRevoke = await post('/revoke-by-connector', { connectorId: 'mcp_generic' });
  assert.equal(mcpRevoke.body.data.revoked, 1, 'an mcp_generic grant is revocable');

  // ── readiness transitions (runtime-level): CONFIG_REQUIRED → PERMISSION_REQUIRED
  //    → READY_FOR_DRAFT / READY_FOR_WRITE_CONFIRMATION ──
  const rt = new ConnectorPermissionGrantRuntime();
  rt.resetForTests();
  // Unconfigured connector → CONFIG_REQUIRED regardless of permission.
  assert.equal(rt.resolveReadinessState({ configured: false, connectorId: 'gmail', requestedScope: 'draft_create' }).state, 'CONFIG_REQUIRED');
  // Configured but no permission granted → PERMISSION_REQUIRED.
  assert.equal(rt.resolveReadinessState({ configured: true, connectorId: 'gmail', requestedScope: 'draft_create' }).state, 'PERMISSION_REQUIRED');
  // Unsupported channel → UNSUPPORTED_CHANNEL.
  assert.equal(rt.resolveReadinessState({ configured: false, unsupported: true, connectorId: 'imessage', requestedScope: 'send_message' }).state, 'UNSUPPORTED_CHANNEL');
  // Grant a draft permission → READY_FOR_DRAFT once configured.
  const draftGrant = rt.request({ connectorId: 'gmail', requestedScope: 'draft_create', duration: 'persistent_until_revoked', transcriptReviewed: true });
  rt.voiceConfirm({ grantId: draftGrant.grantId, transcriptText: 'Yes, until I revoke it.', transcriptReviewed: true, voiceConfirmed: true });
  assert.equal(rt.resolveReadinessState({ configured: true, connectorId: 'gmail', requestedScope: 'draft_create' }).state, 'READY_FOR_DRAFT');
  // Grant a send permission → READY_FOR_WRITE_CONFIRMATION (still needs confirm+audit).
  const sendGrant = rt.request({ connectorId: 'sms_twilio', requestedScope: 'send_message', duration: 'session', transcriptReviewed: true });
  rt.voiceConfirm({ grantId: sendGrant.grantId, transcriptText: 'Yes, for this session.', transcriptReviewed: true, voiceConfirmed: true });
  assert.equal(rt.resolveReadinessState({ configured: true, connectorId: 'sms_twilio', requestedScope: 'send_message' }).state, 'READY_FOR_WRITE_CONFIRMATION');
  // Revoked grant → BLOCKED.
  rt.revoke({ grantId: sendGrant.grantId });
  assert.equal(rt.resolveReadinessState({ configured: true, connectorId: 'sms_twilio', requestedScope: 'send_message' }).state, 'BLOCKED');

  console.log('connector permission grants runtime test passed');
}

main().catch((e) => { console.error(e); process.exitCode = 1; }).finally(() => server.close());
