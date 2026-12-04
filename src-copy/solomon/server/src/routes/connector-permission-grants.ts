import { LOCAL_PRIMARY_TENANT } from '../runtime/tenant-constants.js';
import express from 'express';
import {
  sharedConnectorPermissionGrantRuntime as runtime,
  CONNECTOR_PERMISSION_GRANT_CONTRACT,
  PERMISSION_GRANT_CONNECTORS,
  PERMISSION_GRANT_SCOPES,
  PERMISSION_GRANT_DURATIONS,
  classifyPermissionVoiceResponse,
  type PermissionGrantScope,
  type PermissionGrantDuration,
} from '../runtime/connector-permission-grants.js';
import { ConnectorOrchestrationRuntime } from '../runtime/connector-orchestration-runtime.js';
import { canAuthorize, CS_KEYS, currentTurnPrincipal, getControlService, type Principal, type PrincipalVerifier } from '../runtime/control-surface/contracts.js';

// Connector permission grants API — confirmation is PRINCIPAL-DERIVED.
//
// voiceConfirmed = (principal.kind === 'owner_voice'); typedFallbackConfirmed = (principal.kind ===
// 'operator_typed'). The principal is the turn principal (currentTurnPrincipal) when one is in context,
// else the control-surface PrincipalVerifier's fromHttpRequest. Body voiceConfirmed/typedFallbackConfirmed
// flags are IGNORED. No principal, or one that cannot authorize (a local process, an unverified voice) ->
// 403 OWNER_REQUIRED and the grant is untouched. Denying/revoking stays open to anyone (the safe direction).
//
// This route records who has been granted ACCESS to which connector. Access is
// NOT execution: a granted write scope still requires the correct scope, an
// explicit confirmation, and an audit at execution time. Every endpoint fails
// closed. Mounted behind authSessionMiddleware + requireRoles(['ROOT']).
export const connectorPermissionGrantsRouter = express.Router();
connectorPermissionGrantsRouter.use(express.json({ limit: '1mb' }));

const connectorRuntime = new ConnectorOrchestrationRuntime();
const truth = {
  permissionGrantDoesNotExecuteAction: true,
  connectorWritesRequireScope: true,
  operatorConfirmationRequired: true,
  auditRequired: true,
  noRawAudioStored: true,
  noSilentPermissionGrant: true,
  noPermissionFromUnreviewedTranscript: true,
  persistentAccessIsRevocable: true,
  voiceGrantDoesNotBypassGovernance: true,
  noFakeReadiness: true,
};
const tenant = (req: express.Request) => String(req.header('x-tenant-id') ?? req.query.tenantId ?? req.body?.tenantId ?? LOCAL_PRIMARY_TENANT);
const asScope = (value: unknown): PermissionGrantScope | null => (PERMISSION_GRANT_SCOPES.includes(value as PermissionGrantScope) ? (value as PermissionGrantScope) : null);
const asDuration = (value: unknown): PermissionGrantDuration | null => (PERMISSION_GRANT_DURATIONS.includes(value as PermissionGrantDuration) ? (value as PermissionGrantDuration) : null);

function safe<T>(res: express.Response, fn: () => T, status = 200) {
  try { res.status(status).json({ ok: true, ...truth, data: fn() }); }
  catch (error) { res.status(400).json({ ok: false, ...truth, permissionRequired: true, granted: false, error: error instanceof Error ? error.message : 'PERMISSION_GRANT_FAILED' }); }
}

// The default scope the connector-readiness board checks per connector.
const DEFAULT_SCOPE_BY_CONNECTOR: Record<string, PermissionGrantScope> = {
  gmail: 'send_message', google_chat: 'send_message', sms_twilio: 'send_message',
  clover: 'clover_read', os_terminal: 'terminal_diagnostics', google_calendar: 'calendar_read',
  browser: 'browser_capture', evidence: 'evidence_fetch',
};

connectorPermissionGrantsRouter.get('/contract', (_req, res) => res.json({ ok: true, ...truth, data: CONNECTOR_PERMISSION_GRANT_CONTRACT }));

connectorPermissionGrantsRouter.get('/connectors', (_req, res) => res.json({ ok: true, ...truth, data: { connectors: PERMISSION_GRANT_CONNECTORS, scopes: PERMISSION_GRANT_SCOPES, durations: PERMISSION_GRANT_DURATIONS } }));

// Classify a reviewed voice-response transcript to grant/deny/revoke/show/
// ambiguous WITHOUT recording anything. Lets the UI preview the intent.
connectorPermissionGrantsRouter.post('/classify', (req, res) => safe(res, () => classifyPermissionVoiceResponse(String(req.body?.transcriptText ?? req.body?.transcript ?? ''))));

// List all grants for the tenant, plus persistence posture + active summary.
connectorPermissionGrantsRouter.get('/', (req, res) => safe(res, () => ({
  tenantId: tenant(req),
  persistenceMode: runtime.persistenceMode,
  durable: runtime.durable,
  persistentGrantsSurviveRestart: runtime.durable,
  grants: runtime.list(tenant(req)),
  active: runtime.active(tenant(req)),
})));

connectorPermissionGrantsRouter.get('/audits', (req, res) => safe(res, () => runtime.listAudits(tenant(req))));

// Combined connector readiness (config + permission). This is where connector
// orchestration integrates the permission grants: an adapter can be
// CONFIG_REQUIRED, PERMISSION_REQUIRED, READY_FOR_READ/DRAFT/WRITE_CONFIRMATION,
// BLOCKED, or (for a channel with no adapter) UNSUPPORTED_CHANNEL.
connectorPermissionGrantsRouter.get('/connector-readiness', (req, res) => safe(res, () => {
  const t = tenant(req);
  const adapters = connectorRuntime.listAdapters(t);
  const board = adapters.map((adapter) => {
    const scope = DEFAULT_SCOPE_BY_CONNECTOR[adapter.adapterId] ?? 'connector_read';
    const resolved = runtime.resolveReadinessState({ configured: adapter.configured, requestedScope: scope, tenantId: t, connectorId: adapter.adapterId });
    return { connectorId: adapter.adapterId, label: adapter.label, configured: adapter.configured, secretResolvable: adapter.secretResolvable, defaultScope: scope, readinessState: resolved.state, permissionStatus: resolved.permissionStatus, actionStillRequiresConfirmation: true };
  });
  // Channels with no real adapter fail closed as UNSUPPORTED_CHANNEL — never Gmail.
  const unsupportedChannels = [
    { channel: 'imessage', readinessState: 'UNSUPPORTED_CHANNEL' as const, reason: 'No real iMessage adapter exists; the request fails closed and is never routed to Gmail.' },
    { channel: 'whatsapp', readinessState: 'UNSUPPORTED_CHANNEL' as const, reason: 'No real WhatsApp adapter exists; fails closed.' },
  ];
  return { tenantId: t, board, unsupportedChannels, noFakeReadiness: true };
}));

// Step 1 — request access. Creates a grant in pending_voice_confirmation.
connectorPermissionGrantsRouter.post('/request', (req, res) => safe(res, () => {
  const scope = asScope(req.body?.requestedScope);
  if (!scope) throw new Error('UNKNOWN_SCOPE');
  const duration = req.body?.duration === undefined ? undefined : (asDuration(req.body?.duration) ?? 'INVALID');
  if (duration === 'INVALID') throw new Error('UNKNOWN_DURATION');
  return runtime.request({
    tenantId: tenant(req),
    connectorId: String(req.body?.connectorId ?? ''),
    requestedScope: scope,
    duration,
    requestedBy: req.body?.requestedBy ? String(req.body.requestedBy) : undefined,
    transcriptText: req.body?.transcriptText ? String(req.body.transcriptText) : undefined,
    transcriptReviewed: req.body?.transcriptReviewed === true,
  });
}, 201));

// Step 2 — voice-confirm a grant. Transcript must be reviewed; response is
// classified to an explicit grant/deny/revoke intent (ambiguous fails closed
// for persistent/write scopes).
function confirmingPrincipal(req: express.Request, res: express.Response, tenantId: string): Principal | null {
  const turn = currentTurnPrincipal();
  if (turn) return turn;
  const verifier = getControlService<PrincipalVerifier>(CS_KEYS.principal);
  if (!verifier) return null; // fail closed: no authority service, no confirmation
  const account = (res.locals as { authSession?: { account?: { id?: unknown } } })?.authSession?.account;
  return verifier.fromHttpRequest(req, { tenantId, userId: typeof account?.id === 'string' ? account.id : 'operator' });
}

connectorPermissionGrantsRouter.post('/:grantId/voice-confirm', (req, res) => {
  const tenantId = tenant(req);
  const transcriptText = String(req.body?.transcriptText ?? req.body?.transcript ?? '');
  const intent = classifyPermissionVoiceResponse(transcriptText).intent;
  const principal = confirmingPrincipal(req, res, tenantId);
  const authorized = canAuthorize(principal);
  if (!authorized && intent !== 'deny' && intent !== 'revoke') {
    res.status(403).json({
      ok: false, ...truth, permissionRequired: true, granted: false, error: 'OWNER_REQUIRED',
      principalKind: principal?.kind ?? 'none',
      message: 'Only the owner can confirm a connector permission: by verified voice, or typed in Solomon. Nothing was granted.',
    });
    return;
  }
  safe(res, () => runtime.voiceConfirm({
    grantId: req.params.grantId,
    tenantId,
    transcriptText,
    transcriptReviewed: req.body?.transcriptReviewed === true,
    // Body flags are ignored: the flags record WHO confirmed.
    voiceConfirmed: authorized && principal!.kind === 'owner_voice',
    typedFallbackConfirmed: authorized && principal!.kind === 'operator_typed',
    expiresAt: req.body?.expiresAt ? String(req.body.expiresAt) : undefined,
  }));
});

// Step 3 — revoke a single grant.
connectorPermissionGrantsRouter.post('/:grantId/revoke', (req, res) => safe(res, () => runtime.revoke({ grantId: req.params.grantId, tenantId: tenant(req), reason: req.body?.reason ? String(req.body.reason) : undefined })));

// Revoke every active grant for a connector ("revoke Gmail access").
connectorPermissionGrantsRouter.post('/revoke-by-connector', (req, res) => safe(res, () => runtime.revokeByConnector({ tenantId: tenant(req), connectorId: String(req.body?.connectorId ?? ''), reason: req.body?.reason ? String(req.body.reason) : undefined })));

// Non-executing permission check for a connector + scope. Fails closed.
connectorPermissionGrantsRouter.post('/check', (req, res) => safe(res, () => {
  const scope = asScope(req.body?.requestedScope);
  if (!scope) throw new Error('UNKNOWN_SCOPE');
  return runtime.check({ tenantId: tenant(req), connectorId: String(req.body?.connectorId ?? ''), requestedScope: scope, consume: req.body?.consume === true });
}));

connectorPermissionGrantsRouter.get('/:grantId', (req, res) => safe(res, () => {
  const grant = runtime.get(req.params.grantId, tenant(req));
  if (!grant) throw new Error('GRANT_NOT_FOUND');
  return grant;
}));

connectorPermissionGrantsRouter.post('/test/reset', (_req, res) => {
  if (process.env.NODE_ENV !== 'test') return res.status(403).json({ ok: false, error: 'TEST_ONLY' });
  runtime.resetForTests();
  res.json({ ok: true, ...truth, data: { reset: true } });
});
