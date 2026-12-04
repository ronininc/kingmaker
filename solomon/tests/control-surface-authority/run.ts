// CONTROL-SURFACE AUTHORITY (WP1) — the single server-side authority, proven end to end on real code paths.
// Fakes sit only at the OS boundary (a tool provider with spies; a clock). Hermetic: isolated runtime root,
// in-process express on an ephemeral loopback port, no network, no mic, no model.
//
//   CONTRACT  the frozen cs-v2 contract checks (ported from final-plan/contract-checks.ts) + the seeded hash
//   ATT       the solvox2 attestation verifier (golden vector, every failure reason, replay, no nonce elevation)
//   PRN       principal resolution rules (b)-(e)
//   EFFECT    ≥40 raise-only effect fixtures + the provider hint never lowers
//   BROKER    propose / resolveReply / confirmById / cancel / rate limit / kill switch / audit-first commit
//   GATE      the ToolGate is the only path to provider.execute
//   LEDGER    one row per transition, a valid hash chain, no text over 80 chars
//   MONEY     SOLOMON_MONEY_POLICY: the default is byte-for-byte unchanged (golden); behind spoken-second-confirm a
//             money action needs the owner's yes AND an exact spoken confirmation of amount and payee (≤60 s,
//             single use, argsHash-bound, ledgered); credentials stay PROHIBITED; local/MCP never confirm
//   ROUTES    /api/control over HTTP: SSE tenant isolation, confirm needs the nonce, cancel/disarm are open

import { createHash } from 'node:crypto';
import { readFileSync, mkdtempSync } from 'node:fs';
import http from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createResultsHarness, initMetaGovernanceTestRuntime, bootstrapMetaGovernanceStorage } from '../meta-governance/setup.js';

initMetaGovernanceTestRuntime('control-surface-authority-');
process.env.NODE_ENV = 'test';
const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const CONTRACT_SHA256 = 'fb4a2869c4bde51d8b7988bbffcd282f9bd0f292dc5485e7243ebae16a793a77';

async function main(): Promise<void> {
  await bootstrapMetaGovernanceStorage();
  const { createTenant } = await import('../../server/src/storage/tenants.js');
  try { createTenant('other', 'Other Tenant'); } catch { /* reused root */ }
  const h = createResultsHarness('CONTROL-SURFACE AUTHORITY');
  h.start();

  const C = await import('../../server/src/runtime/control-surface/contracts.js');
  const { createPrincipalVerifier, principalEnforced } = await import('../../server/src/runtime/control-surface/authority/principal-verifier.js');
  const { createEffectModel, EFFECT_FIXTURES, fixtureDescriptor } = await import('../../server/src/runtime/control-surface/authority/effect-model.js');
  const { registerAuthoritySpine } = await import('../../server/src/runtime/control-surface/authority/register.js');
  const { SPOKEN, LOCAL_PROGRAM_PREFIX, CHALLENGE_WORDS, sanitizeSummary } = await import('../../server/src/runtime/control-surface/authority/broker.js');
  const { AutonomyGraduationRuntime } = await import('../../server/src/runtime/autonomy-graduation-runtime.js');
  const { appendLedger, getLedgerForTenant, verifyTenantChain } = await import('../../server/src/storage/ledger.js');
  const { markSovereignLocalRuntime } = await import('../../server/src/runtime/sovereign-local-session.js');
  type Principal = import('../../server/src/runtime/control-surface/contracts.js').Principal;
  type ToolDescriptor = import('../../server/src/runtime/control-surface/contracts.js').ToolDescriptor;

  // ═══ CONTRACT ═══════════════════════════════════════════════════════════════════════════════════════
  {
    const seeded = readFileSync(join(root, 'server/src/runtime/control-surface/contracts.ts'));
    h.check('CONTRACT seeded contracts.ts is byte-identical to the frozen cs-v2 (sha256)', createHash('sha256').update(seeded).digest('hex') === CONTRACT_SHA256, createHash('sha256').update(seeded).digest('hex'));
    // Ported verbatim from final-plan/contract-checks.ts (GRAMMAR corpus re-asserted).
    const cases: Array<[string, string]> = [
      ['yes', 'AFFIRM'], ['Yes, go ahead.', 'AFFIRM'], ['go ahead', 'AFFIRM'], ['Go ahead please', 'AFFIRM'], ['hey solomon, go ahead', 'AFFIRM'], ['yes please', 'AFFIRM'], ['confirm', 'AFFIRM'], ['confirm it', 'AFFIRM'], ['make it', 'AFFIRM'], ['do it now', 'AFFIRM'],
      ["don't do it", 'NEGATE'], ['no, don’t go ahead', 'NEGATE'], ["stop, don't proceed", 'NEGATE'], ['not yet, I need to open it later', 'NEGATE'], ['no, do not proceed', 'NEGATE'], ["yes but don't send it", 'NEGATE'], ['cancel', 'NEGATE'], ['never mind', 'NEGATE'], ['hold on', 'NEGATE'], ['wait', 'NEGATE'], ['no, cancel that', 'NEGATE'],
      ['I said yes to her earlier', 'NOT_A_REPLY'], ['say yes to confirm', 'NOT_A_REPLY'], ['okay', 'NOT_A_REPLY'], ['ok', 'NOT_A_REPLY'], ['sure', 'NOT_A_REPLY'], ['go', 'NOT_A_REPLY'], ['sounds good', 'NOT_A_REPLY'], ['make it so', 'NOT_A_REPLY'], ['make it navy', 'NOT_A_REPLY'], ['yes and while you are at it rebuild the whole menu', 'NOT_A_REPLY'], ['', 'NOT_A_REPLY'], ['open notes', 'NOT_A_REPLY'], ['yes yes yes', 'NOT_A_REPLY'],
      ['confirm amber river', 'CHALLENGE'], ['Confirm, amber river.', 'CHALLENGE'],
    ];
    const bad = cases.filter(([t, k]) => C.parseReply(t).kind !== k).map(([t, k]) => `${JSON.stringify(t)} -> ${C.parseReply(t).kind}, want ${k}`);
    h.check(`GRAMMAR contract corpus re-asserted (${cases.length} cases)`, bad.length === 0, bad.join('; ') || 'all match');
    h.check('GRAMMAR matchesChallenge: exact order only', C.matchesChallenge(C.parseReply('confirm amber river'), 'amber river') && !C.matchesChallenge(C.parseReply('confirm river amber'), 'amber river') && !C.matchesChallenge(C.parseReply('yes'), 'amber river'), '');
    h.check('GRAMMAR parseControlCommand', C.parseControlCommand('Solomon, stand down') === 'STAND_DOWN' && C.parseControlCommand('stand down') === 'STAND_DOWN' && C.parseControlCommand('hey solomon emergency stop') === 'STAND_DOWN' && C.parseControlCommand('Solomon, arm device control') === 'ARM' && C.parseControlCommand('the army will stand down tomorrow') === null && C.parseControlCommand('arm the alarm') === null, '');
    const G = C.ATTESTATION_GOLDEN;
    h.check('CONTRACT transcriptSha256 golden + whitespace normalization', C.transcriptSha256(G.transcript) === G.transcriptSha256 && C.transcriptSha256('  Go   ahead.  ') === G.transcriptSha256, '');
    h.check('CONTRACT mint reproduces the golden token', C.mintVoiceAttestationToken(G.keyHex, { ...G.payload }) === G.token, '');
    const d = C.decodeVoiceAttestationToken(G.token, G.keyHex);
    const tampered = G.token.replace('solvox2.eyJ', 'solvox2.eyK');
    h.check('CONTRACT decode: golden ok, wrong key fails, no key → no_key, tamper → bad_mac',
      d.ok && !C.decodeVoiceAttestationToken(G.token, '22'.repeat(32)).ok && JSON.stringify(C.decodeVoiceAttestationToken(G.token, undefined)) === JSON.stringify({ ok: false, reason: 'no_key' }) && (C.decodeVoiceAttestationToken(tampered, G.keyHex) as { reason?: string }).reason === 'bad_mac', '');
    const n = C.nonePrincipal('t', 'u');
    h.check('CONTRACT canAuthorize / mayCommitLegacy', !C.canAuthorize(n) && !C.mayCommitLegacy(n) && C.mayCommitLegacy(undefined) && C.mayCommitLegacy({ ...n, enforced: false }) && C.canAuthorize({ ...n, kind: 'owner_voice' }) && !C.canAuthorize({ ...n, kind: 'owner_voice', capturedDuringNarration: true }), '');
    C.resetControlSurfaceForTests();
    h.check('CONTRACT requireOperatorTyped with no verifier → 503 authority_unavailable', JSON.stringify(C.requireOperatorTyped({} as never, { tenantId: 't', userId: 'u' })) === JSON.stringify({ ok: false, status: 503, error: 'authority_unavailable' }), '');
    h.check('CONTRACT maxTier', C.maxTier('GREEN', 'RED', 'YELLOW') === 'RED', '');
  }

  // ═══ ATT ════════════════════════════════════════════════════════════════════════════════════════════
  const G = C.ATTESTATION_GOLDEN;
  const capturedAt = Date.parse(G.payload.capturedAt);
  const req = (headers: Record<string, string> = {}, remoteAddress = '127.0.0.1', body: Record<string, unknown> = {}) => ({ headers, socket: { remoteAddress }, body, path: '/api/conversation/turn' }) as never;
  const mint = (patch: Partial<typeof G.payload> = {}, key = G.keyHex) => C.mintVoiceAttestationToken(key, { ...G.payload, ...patch } as never);
  {
    let clock = capturedAt + 1000;
    const env: NodeJS.ProcessEnv = { SOLOMON_VOICE_ATTESTATION_KEY: G.keyHex };
    const v = createPrincipalVerifier({ env, now: () => clock });
    const turn = (token: string | null, text = 'Go ahead.', mode: 'voice' | 'text' = 'voice', extra: Record<string, string> = {}) =>
      v.fromTurn({ req: req({ ...(token ? { [C.VOICE_ATTESTATION_HEADER]: token } : {}), ...extra }), tenantId: 'primary', userId: 'owner', mode, rawUserText: text });

    const golden = turn(G.token);
    h.check('ATT-01 golden token verifies as owner_voice for "Go ahead." at capturedAt+1s', golden.kind === 'owner_voice' && golden.reason === 'owner_match' && golden.decisionId === G.payload.decisionId && golden.enforced === true && C.canAuthorize(golden), `${golden.kind}/${golden.reason}`);
    const t = turn(G.token.replace('solvox2.eyJ', 'solvox2.eyK'));
    h.check('ATT-02 tampered payload → unverified_voice/bad_mac', t.kind === 'unverified_voice' && t.reason === 'bad_mac', `${t.kind}/${t.reason}`);
    const other = turn(G.token, 'Go ahead and delete it.');
    h.check('ATT-03 another transcript → transcript_mismatch', other.kind === 'unverified_voice' && other.reason === 'transcript_mismatch', `${other.kind}/${other.reason}`);
    const corrected = turn(G.token, 'go ahead');
    h.check('ATT-03b the RAW text is hashed (a corrected transcript does not match)', corrected.reason === 'transcript_mismatch', corrected.reason);
    clock = capturedAt + 16_000;
    const stale = turn(G.token);
    clock = capturedAt - 3_000;
    const future = turn(G.token);
    clock = capturedAt + 1000;
    h.check('ATT-04 +16 s → stale (and >2 s in the future → stale)', stale.reason === 'stale' && future.reason === 'stale' && stale.kind === 'unverified_voice', `${stale.reason}/${future.reason}`);
    const noKey = createPrincipalVerifier({ env: {}, now: () => clock }).fromTurn({ req: req({ [C.VOICE_ATTESTATION_HEADER]: G.token }), tenantId: 'primary', userId: 'owner', mode: 'voice', rawUserText: 'Go ahead.' });
    const shortKey = createPrincipalVerifier({ env: { SOLOMON_VOICE_ATTESTATION_KEY: '11'.repeat(16) }, now: () => clock }).fromTurn({ req: req({ [C.VOICE_ATTESTATION_HEADER]: G.token }), tenantId: 'primary', userId: 'owner', mode: 'voice', rawUserText: 'Go ahead.' });
    h.check('ATT-05 missing or short key → no_key', noKey.reason === 'no_key' && shortKey.reason === 'no_key' && noKey.kind === 'unverified_voice', `${noKey.reason}/${shortKey.reason}`);
    const mismatch = turn(mint({ decisionId: 'dec_att06', ownerMatch: false, reason: 'owner_mismatch' }));
    h.check('ATT-06 ownerMatch false → unverified_voice/owner_mismatch', mismatch.kind === 'unverified_voice' && mismatch.reason === 'owner_mismatch', `${mismatch.kind}/${mismatch.reason}`);
    const liar = turn(mint({ decisionId: 'dec_att06b', ownerMatch: false, reason: 'owner_match' }));
    const lowSim = turn(mint({ decisionId: 'dec_att06c', similarity: 0.4 }));
    h.check('ATT-06b a self-contradicting payload and similarity < threshold → owner_mismatch', liar.reason === 'owner_mismatch' && lowSim.reason === 'owner_mismatch', `${liar.reason}/${lowSim.reason}`);
    const short = turn(mint({ decisionId: 'dec_att07', speechMs: 600 }));
    h.check('ATT-07 speechMs 600 → too_short', short.kind === 'unverified_voice' && short.reason === 'too_short', `${short.kind}/${short.reason}`);
    const narration = turn(mint({ decisionId: 'dec_att08', capturedDuringNarration: true }));
    h.check('ATT-08 captured during narration → captured_during_narration (cannot authorize)', narration.reason === 'captured_during_narration' && !C.canAuthorize(narration), narration.reason);
    const pad = turn(mint({ decisionId: 'dec_att08b', pad: 'FAIL' }));
    const overlap = turn(mint({ decisionId: 'dec_att08c', playbackOverlap: 'OVERLAP' }));
    h.check('ATT-08b PAD FAIL → pad_fail; playback overlap → playback_overlap', pad.reason === 'pad_fail' && overlap.reason === 'playback_overlap', `${pad.reason}/${overlap.reason}`);
    h.check('ATT-09 consumeDecision is true exactly once', v.consumeDecision(G.payload.decisionId) === true && v.consumeDecision(G.payload.decisionId) === false, '');
    const replay = turn(G.token);
    h.check('ATT-09 a consumed decisionId → replayed', replay.kind === 'unverified_voice' && replay.reason === 'replayed', `${replay.kind}/${replay.reason}`);
    env.SOLOMON_DESKTOP_CONTROL_NONCE = 'ab'.repeat(32);
    const voiceNonce = turn(null, 'Go ahead.', 'voice', { [C.DESKTOP_NONCE_HEADER]: 'ab'.repeat(32) });
    h.check('ATT-10 voice mode + a valid nonce + no attestation → unverified_voice/no_attestation (never elevated)', voiceNonce.kind === 'unverified_voice' && voiceNonce.reason === 'no_attestation', `${voiceNonce.kind}/${voiceNonce.reason}`);
    const textWithHeader = turn(mint({ decisionId: 'dec_att11', ownerMatch: false, reason: 'owner_mismatch' }), 'Go ahead.', 'text', { [C.DESKTOP_NONCE_HEADER]: 'ab'.repeat(32) });
    h.check('ATT-11 an attestation header in text mode is judged by voice rules, never by the nonce', textWithHeader.kind === 'unverified_voice', textWithHeader.kind);
    const httpBound = v.fromHttpRequest(req({ [C.VOICE_ATTESTATION_HEADER]: mint({ decisionId: 'dec_att12' }) }, '127.0.0.1', {}), { tenantId: 'primary', userId: 'owner' });
    h.check('ATT-12 fromHttpRequest with an attestation not bound to a posted userText → transcript_mismatch', httpBound.kind === 'unverified_voice' && httpBound.reason === 'transcript_mismatch', httpBound.reason);
  }

  // ═══ PRN ════════════════════════════════════════════════════════════════════════════════════════════
  {
    const NONCE = 'cd'.repeat(32);
    const warnings: string[] = [];
    const env: NodeJS.ProcessEnv = { SOLOMON_DESKTOP_CONTROL_NONCE: NONCE };
    const sessions: Record<string, { role: string }> = { 'tok-root': { role: 'ROOT' }, 'tok-customer': { role: 'CUSTOMER' } };
    const v = createPrincipalVerifier({ env, resolveSession: (tok) => (sessions[tok] ? { sessionId: 's', sessionToken: tok, expiresAt: '2099-01-01T00:00:00.000Z', account: { id: 'acct', role: sessions[tok].role, defaultTenantId: 'primary' } } as never : null), warn: (m) => warnings.push(m) });
    const ids = { tenantId: 'primary', userId: 'owner' };
    const typed = v.fromHttpRequest(req({ [C.DESKTOP_NONCE_HEADER]: NONCE }), ids);
    h.check('PRN text + nonce + direct peer → operator_typed/desktop_nonce', typed.kind === 'operator_typed' && typed.reason === 'desktop_nonce' && typed.enforced, `${typed.kind}/${typed.reason}`);
    const cf = v.fromHttpRequest(req({ [C.DESKTOP_NONCE_HEADER]: NONCE, 'cf-connecting-ip': '198.51.100.7' }), ids);
    const xff = v.fromHttpRequest(req({ [C.DESKTOP_NONCE_HEADER]: NONCE, 'x-forwarded-for': '198.51.100.7' }), ids);
    h.check('PRN the same with relay headers (cf-connecting-ip / x-forwarded-for) → not operator_typed', cf.kind !== 'operator_typed' && xff.kind !== 'operator_typed', `${cf.kind}/${xff.kind}`);
    markSovereignLocalRuntime({});
    const sovereign = v.fromHttpRequest(req(), ids);
    markSovereignLocalRuntime({ SOLOMON_REQUIRE_LOGIN: '1' });
    h.check('PRN sovereign loopback without the nonce → local_process (the auto-session never elevates)', sovereign.kind === 'local_process' && sovereign.reason === 'local_process', `${sovereign.kind}/${sovereign.reason}`);
    const bearer = v.fromHttpRequest(req({ authorization: 'Bearer tok-root' }, '203.0.113.5'), ids);
    const customer = v.fromHttpRequest(req({ authorization: 'Bearer tok-customer' }, '203.0.113.5'), ids);
    h.check('PRN a bearer ROOT session → operator_typed/bearer_session; a CUSTOMER bearer is not', bearer.kind === 'operator_typed' && bearer.reason === 'bearer_session' && customer.kind === 'none', `${bearer.kind}/${customer.kind}`);
    // Review round 2 (blocker): while the sovereign loopback auto-session is active any local program can mint an
    // OPERATOR account + real token for free, so a bearer session must never elevate — from loopback, from loopback
    // with a forged relay header, or from a non-loopback (LAN) address. Only the nonce proves the window there.
    markSovereignLocalRuntime({});
    const sovLocal = v.fromHttpRequest(req({ authorization: 'Bearer tok-root' }), ids);
    const sovRelayed = v.fromHttpRequest(req({ authorization: 'Bearer tok-root', 'x-forwarded-for': '198.51.100.7' }), ids);
    const sovLan = v.fromHttpRequest(req({ authorization: 'Bearer tok-root' }, '192.168.1.20'), ids);
    const sovNonce = v.fromHttpRequest(req({ authorization: 'Bearer tok-root', [C.DESKTOP_NONCE_HEADER]: NONCE }), ids);
    markSovereignLocalRuntime({ SOLOMON_REQUIRE_LOGIN: '1' });
    h.check('PRN sovereign auto-session active: a (self-mintable) bearer ROOT session never elevates — loopback, relayed or LAN',
      sovLocal.kind === 'local_process' && sovRelayed.kind === 'none' && sovLan.kind === 'none', `${sovLocal.kind}/${sovRelayed.kind}/${sovLan.kind}`);
    h.check('PRN sovereign auto-session active: the desktop nonce still proves the operator window', sovNonce.kind === 'operator_typed' && sovNonce.reason === 'desktop_nonce', `${sovNonce.kind}/${sovNonce.reason}`);
    env.SOLOMON_CS_DEV_LOOPBACK_UI = '1';
    const dev = v.fromHttpRequest(req(), ids);
    delete env.SOLOMON_CS_DEV_LOOPBACK_UI;
    h.check('PRN the dev-loopback flag → operator_typed/dev_loopback, with a warning on every use', dev.kind === 'operator_typed' && dev.reason === 'dev_loopback' && warnings.length === 1, `${dev.kind}/${dev.reason} warnings=${warnings.length}`);
    const remote = v.fromHttpRequest(req({}, '203.0.113.5'), ids);
    h.check('PRN a remote caller with nothing → none', remote.kind === 'none', remote.kind);
    h.check('PRN enforced = key || nonce || SOLOMON_CS_ENFORCE=1', principalEnforced({}) === false && principalEnforced({ SOLOMON_VOICE_ATTESTATION_KEY: 'x' }) && principalEnforced({ SOLOMON_DESKTOP_CONTROL_NONCE: 'x' }) && principalEnforced({ SOLOMON_CS_ENFORCE: '1' }), '');
  }

  // ═══ EFFECT ═════════════════════════════════════════════════════════════════════════════════════════
  {
    const effect = createEffectModel({ providerHint: () => null });
    const wrong: string[] = [];
    for (const f of EFFECT_FIXTURES) {
      const got = effect.classify(f.descriptor, f.call, f.context);
      if (got.tier !== f.expect) wrong.push(`${f.name}: got ${got.tier} (${got.reasons.join(',')})`);
    }
    h.check(`EFFECT ${EFFECT_FIXTURES.length} fixtures (≥40) all classify as expected`, EFFECT_FIXTURES.length >= 40 && wrong.length === 0, wrong.join(' | ') || `${EFFECT_FIXTURES.length} ok`);
    const named = ['Pay Now', 'Delete Account', 'Empty Trash', '"Send"', 'New Note', 'open_app Notes', 'secure field', 'Luhn', 'untrusted recipient', '6 recipients'];
    h.check('EFFECT the named acceptance rows are present', named.every((n) => EFFECT_FIXTURES.some((f) => f.name.includes(n))), named.filter((n) => !EFFECT_FIXTURES.some((f) => f.name.includes(n))).join(',') || 'all present');
    const lowHint = createEffectModel({ providerHint: () => ({ tier: 'GREEN', reasons: ['provider says benign'] }) });
    const highHint = createEffectModel({ providerHint: () => ({ tier: 'RED', reasons: ['provider says destructive'] }) });
    const d = fixtureDescriptor('mac.click', 'YELLOW');
    const call = { toolId: 'mac.click', args: { label: 'OK', app: 'Notes' } };
    h.check('EFFECT a provider hint below the floor never lowers the tier', lowHint.classify(d, call).tier === 'YELLOW', lowHint.classify(d, call).tier);
    h.check('EFFECT a provider hint above the floor raises it', highHint.classify(d, call).tier === 'RED', highHint.classify(d, call).tier);
    const v = effect.classify(fixtureDescriptor('mac.click', 'YELLOW', { actionClass: 'mac.click.benign' }), { toolId: 'mac.click', args: { label: 'Delete Account' } });
    // Probe P4: the caller's context may add risk facts but never erase the ones the provider observed.
    const observed = createEffectModel({ providerHint: () => ({ tier: 'GREEN', reasons: ['provider observed the field'], context: { targetRole: 'AXSecureTextField', argsFromUntrusted: true, recipients: 6 } }) });
    const typeDesc = fixtureDescriptor('mac.type_text', 'GREEN');
    const typeCall = { toolId: 'mac.type_text', args: { text: 'hello' } };
    const hintOnly = observed.classify(typeDesc, typeCall).tier;
    const overridden = observed.classify(typeDesc, typeCall, { targetRole: 'AXTextField', argsFromUntrusted: false, recipients: 1 }).tier;
    const untrustedOnly = createEffectModel({ providerHint: () => ({ tier: 'GREEN', reasons: [], context: { argsFromUntrusted: true, recipients: 6 } }) });
    const untrustedOverridden = untrustedOnly.classify(fixtureDescriptor('mac.click', 'YELLOW'), { toolId: 'mac.click', args: { label: 'OK' } }, { argsFromUntrusted: false, recipients: 1 }).tier;
    h.check('EFFECT the caller context cannot erase provider-observed facts (secure field, untrusted args, recipients)', hintOnly === 'PROHIBITED' && overridden === 'PROHIBITED' && untrustedOverridden === 'RED', `hint=${hintOnly} withCaller=${overridden} untrusted=${untrustedOverridden}`);
    const callerRaises = createEffectModel({ providerHint: () => ({ tier: 'GREEN', reasons: [], context: { targetRole: 'AXTextField' } }) }).classify(typeDesc, typeCall, { targetRole: 'AXSecureTextField' }).tier;
    h.check('EFFECT the caller context can still RAISE (a secure field it reports wins)', callerRaises === 'PROHIBITED', callerRaises);
    h.check('EFFECT reasons are recorded and actionClass comes from the descriptor', v.reasons.some((r) => r.includes('delete')) && v.actionClass === 'mac.click.benign', JSON.stringify(v));
  }

  // ═══ BROKER / GATE / LEDGER ═════════════════════════════════════════════════════════════════════════
  let clock = Date.parse('2026-09-29T15:00:00.000Z');
  const env: NodeJS.ProcessEnv = { SOLOMON_DESKTOP_CONTROL_NONCE: 'ef'.repeat(32) };
  let ledgerDown = false;
  const shutdowns: string[] = [];
  const providerCalls: Array<{ toolId: string; approvalId: string | null }> = [];
  const T = 'primary';
  const descriptor = (toolId: string, riskTier: ToolDescriptor['riskTier'], extra: Partial<ToolDescriptor> = {}): ToolDescriptor => ({ ...fixtureDescriptor(toolId, riskTier), providerId: 'fake', source: 'system', ...extra });
  const tools: ToolDescriptor[] = [
    descriptor('fake.write', 'YELLOW', { inputSchema: { type: 'object', required: ['text'], properties: { text: { type: 'string', maxLength: 20 } } } }),
    descriptor('fake.read', 'READ'),
    descriptor('fake.private', 'READ', { touchesPrivateData: true }),
    descriptor('fake.pay', 'YELLOW', { movesMoney: true }),
    descriptor('fake.open', 'GREEN', { inputSchema: { type: 'object', required: ['app'], properties: { app: { type: 'string' } } } }),
    descriptor('fake.wipe', 'RED'),
  ];
  const provider = {
    providerId: 'fake', source: 'system' as const,
    listTools: async () => tools,
    execute: async (call: { toolId: string }, ctx: { approvalId: string | null; audit: (e: { kind: string; detail: string }) => void }) => {
      providerCalls.push({ toolId: call.toolId, approvalId: ctx.approvalId });
      ctx.audit({ kind: 'provider_note', detail: 'fake provider acted' });
      return { status: 'OK' as const, text: `ran ${call.toolId}`, untrusted: false, provenance: 'fake', verified: true };
    },
    shutdown: async () => { shutdowns.push('fake'); },
  };
  const provider2 = { providerId: 'fake2', source: 'system' as const, listTools: async () => [], execute: async () => ({ status: 'OK' as const, text: '', untrusted: false, provenance: 'fake2', verified: false }), shutdown: async () => { shutdowns.push('fake2'); } };
  const autonomyStore = join(mkdtempSync(join(tmpdir(), 'cs-autonomy-')), 'store.json');
  const autonomy = new AutonomyGraduationRuntime(autonomyStore);
  let rnd = 0;
  C.resetControlSurfaceForTests();
  C.registerToolProvider(provider as never);
  C.registerToolProvider(provider2 as never);
  const spine = registerAuthoritySpine({
    now: () => clock, env, startTimers: false, autonomy,
    appendLedger: (p) => { if (ledgerDown) throw new Error('ledger offline (test)'); return appendLedger(p); },
    randomIndex: (max) => (rnd++) % max,
  });
  const { broker, gate, effect } = spine;

  const P = (kind: Principal['kind'], extra: Partial<Principal> = {}): Principal => ({ ...C.nonePrincipal(T, 'owner', kind === 'owner_voice' ? 'owner_match' : kind === 'operator_typed' ? 'desktop_nonce' : kind === 'local_process' ? 'local_process' : 'owner_mismatch', true), kind, ...extra });
  let dec = 0;
  const owner = (): Principal => P('owner_voice', { decisionId: `dec_owner_${++dec}` });
  const stranger = P('unverified_voice');
  const operator = P('operator_typed');
  const local = P('local_process');
  const continuationRuns: Array<{ proposalId: string; approvalId: string; principal: string }> = [];
  broker.registerContinuation('test', async (p, approvalId, principal) => {
    continuationRuns.push({ proposalId: p.proposalId, approvalId, principal: principal.kind });
    return { spoken: `Done: ${p.toolCall.toolId}.`, status: 'EXECUTED', verified: true };
  });
  const spoken: string[] = [];
  const propose = async (opts: { toolId?: string; args?: Record<string, unknown>; requester?: Principal; conversationId?: string | null; plannerSource?: 'grammar' | 'local_llm' | 'ui' | 'legacy_lane'; summary?: string; untrusted?: boolean; origin?: string } = {}) => {
    const toolId = opts.toolId ?? 'fake.write';
    const d = tools.find((t) => t.toolId === toolId)!;
    const call = { toolId, args: opts.args ?? { text: 'hello' } };
    const verdict = effect.classify(d, call);
    const decision = await broker.propose({
      tenantId: T, userId: 'owner', conversationId: opts.conversationId === undefined ? 'conv-1' : opts.conversationId, origin: opts.origin ?? 'test',
      toolCall: call, descriptor: d, verdict, summary: opts.summary ?? `Write "${String(call.args.text ?? '')}" with the fake tool.`,
      requester: opts.requester ?? operator, plannerSource: opts.plannerSource ?? 'local_llm', untrustedInputsUsed: opts.untrusted === true,
    });
    if ('spoken' in decision) spoken.push(decision.spoken);
    return decision;
  };
  const statusOf = (id: string) => spine.store.getProposal(T, id)?.status;

  {
    spine.rateLimiter.reset(); // functional group: the dedicated RATE check below proves the trip
    // B-01 stranger AFFIRM
    const d1 = await propose({ conversationId: 'conv-b1' });
    const id1 = d1.kind === 'PROPOSED' ? d1.proposal.proposalId : '';
    const r1 = await broker.resolveReply({ tenantId: T, userId: 'owner', conversationId: 'conv-b1', utterance: 'yes', principal: stranger });
    spoken.push(r1.spoken);
    h.check("BROKER a stranger's AFFIRM → NEEDS_OWNER, continuation 0, proposal stays PENDING", d1.kind === 'PROPOSED' && r1.outcome === 'NEEDS_OWNER' && continuationRuns.length === 0 && statusOf(id1) === 'PENDING', `${d1.kind} ${r1.outcome} runs=${continuationRuns.length} ${statusOf(id1)}`);
    // B-02 owner AFFIRM executes once; a second yes → NO_PENDING
    const ownerP = owner();
    const r2 = await broker.resolveReply({ tenantId: T, userId: 'owner', conversationId: 'conv-b1', utterance: 'Yes, go ahead.', principal: ownerP });
    const r2b = await broker.resolveReply({ tenantId: T, userId: 'owner', conversationId: 'conv-b1', utterance: 'yes', principal: owner() });
    h.check("BROKER the owner's AFFIRM → exactly 1 execution; a second yes → NO_PENDING", r2.outcome === 'CONFIRMED' && continuationRuns.length === 1 && statusOf(id1) === 'EXECUTED' && r2b.outcome === 'NO_PENDING', `${r2.outcome} runs=${continuationRuns.length} ${statusOf(id1)} ${r2b.outcome}`);
    spine.rateLimiter.reset(); // functional group: the dedicated RATE check below proves the trip
    // B-03 a replayed decision → NEEDS_OWNER
    const d3 = await propose({ conversationId: 'conv-b3' });
    const r3 = await broker.resolveReply({ tenantId: T, userId: 'owner', conversationId: 'conv-b3', utterance: 'yes', principal: ownerP });
    h.check('BROKER a replayed owner decision → NEEDS_OWNER (nothing runs)', d3.kind === 'PROPOSED' && r3.outcome === 'NEEDS_OWNER' && continuationRuns.length === 1, `${r3.outcome} runs=${continuationRuns.length}`);
    await broker.cancel({ tenantId: T, proposalId: d3.kind === 'PROPOSED' ? d3.proposal.proposalId : '', principal: stranger });
    // B-04 expiry
    const d4 = await propose({ conversationId: 'conv-b4' });
    clock += 61_000;
    const r4 = await broker.resolveReply({ tenantId: T, userId: 'owner', conversationId: 'conv-b4', utterance: 'yes', principal: owner() });
    h.check('BROKER expiry (60 s TTL) → EXPIRED, nothing runs', r4.outcome === 'EXPIRED' && continuationRuns.length === 1 && statusOf(d4.kind === 'PROPOSED' ? d4.proposal.proposalId : '') === 'EXPIRED', `${r4.outcome} ${statusOf(d4.kind === 'PROPOSED' ? d4.proposal.proposalId : '')}`);
    spine.rateLimiter.reset(); // functional group: the dedicated RATE check below proves the trip
    // B-05 RED needs the spoken challenge
    const d5 = await propose({ toolId: 'fake.wipe', args: { path: '/tmp/x' }, conversationId: 'conv-b5', summary: 'Wipe the amber folder in the lab.' });
    const p5 = d5.kind === 'PROPOSED' ? d5.proposal : null;
    const words = String(p5?.challenge ?? '').split(' ');
    h.check('BROKER RED gets a 45 s TTL and a challenge of two distinct list words, never words from the summary', !!p5 && Date.parse(p5.expiresAt) - Date.parse(p5.createdAt) === 45_000 && words.length === 2 && words[0] !== words[1] && words.every((w) => CHALLENGE_WORDS.includes(w)) && !words.includes('amber') && d5.kind === 'PROPOSED' && d5.spoken.includes(`confirm ${p5.challenge}`), `${p5?.challenge} ttl=${p5 ? Date.parse(p5.expiresAt) - Date.parse(p5.createdAt) : 0}`);
    const r5a = await broker.resolveReply({ tenantId: T, userId: 'owner', conversationId: 'conv-b5', utterance: 'yes', principal: owner() });
    const r5b = await broker.resolveReply({ tenantId: T, userId: 'owner', conversationId: 'conv-b5', utterance: `confirm ${p5?.challenge}`, principal: owner() });
    spoken.push(r5a.spoken);
    h.check("BROKER RED 'yes' → NEEDS_CHALLENGE; 'confirm w1 w2' → executes", r5a.outcome === 'NEEDS_CHALLENGE' && r5b.outcome === 'CONFIRMED' && continuationRuns.length === 2, `${r5a.outcome} ${r5b.outcome} runs=${continuationRuns.length}`);
    // B-06 typed challenge via confirmById
    const d6 = await propose({ toolId: 'fake.wipe', args: { path: '/tmp/y' }, conversationId: 'conv-b6' });
    const p6 = d6.kind === 'PROPOSED' ? d6.proposal : null;
    const c6a = await broker.confirmById({ tenantId: T, proposalId: p6!.proposalId, principal: operator });
    const c6b = await broker.confirmById({ tenantId: T, proposalId: p6!.proposalId, principal: owner(), typedChallenge: p6!.challenge! });
    const c6c = await broker.confirmById({ tenantId: T, proposalId: p6!.proposalId, principal: operator, typedChallenge: `confirm ${p6!.challenge}` });
    h.check('BROKER typed challenge via confirmById (operator_typed) → executes; without it NEEDS_CHALLENGE; a voice principal cannot click', c6a.outcome === 'NEEDS_CHALLENGE' && c6b.outcome === 'NEEDS_OWNER' && c6c.outcome === 'CONFIRMED' && continuationRuns.length === 3, `${c6a.outcome} ${c6b.outcome} ${c6c.outcome}`);
    spine.rateLimiter.reset(); // functional group: the dedicated RATE check below proves the trip
    // B-07 two tenant-wide pending → AMBIGUOUS
    const d7a = await propose({ conversationId: 'conv-b7a' });
    const d7b = await propose({ conversationId: 'conv-b7b' });
    const r7 = await broker.resolveReply({ tenantId: T, userId: 'owner', conversationId: 'conv-elsewhere', utterance: 'yes', principal: owner() });
    const r7n = await broker.resolveReply({ tenantId: T, userId: 'owner', conversationId: null, utterance: 'yes', principal: owner() });
    h.check('BROKER two tenant-wide PENDING → AMBIGUOUS with 0 executions', r7.outcome === 'AMBIGUOUS' && r7n.outcome === 'AMBIGUOUS' && continuationRuns.length === 3, `${r7.outcome}/${r7n.outcome} runs=${continuationRuns.length}`);
    // B-08 a newer proposal supersedes
    const d8 = await propose({ conversationId: 'conv-b7a', args: { text: 'newer' } });
    h.check('BROKER one PENDING per conversation: a newer proposal SUPERSEDES the older', d8.kind === 'PROPOSED' && statusOf(d7a.kind === 'PROPOSED' ? d7a.proposal.proposalId : '') === 'SUPERSEDED', String(statusOf(d7a.kind === 'PROPOSED' ? d7a.proposal.proposalId : '')));
    for (const d of [d7b, d8]) if (d.kind === 'PROPOSED') await broker.cancel({ tenantId: T, proposalId: d.proposal.proposalId, principal: operator });
    spine.rateLimiter.reset(); // functional group: the dedicated RATE check below proves the trip
    // B-09 local process
    const d9 = await propose({ requester: local, conversationId: 'conv-b9', plannerSource: 'grammar', toolId: 'fake.open', args: { app: 'Notes' } });
    const p9 = d9.kind === 'PROPOSED' ? d9.proposal : null;
    const r9 = await broker.resolveReply({ tenantId: T, userId: 'owner', conversationId: 'conv-b9', utterance: 'yes', principal: local });
    const c9 = await broker.confirmById({ tenantId: T, proposalId: p9?.proposalId ?? '', principal: local });
    // A local program's prompt is spoken only back to that program, so no spoken reply ever targets it
    // (NO_PENDING); only the owner's on-screen click can confirm it.
    h.check('BROKER a local_process proposal carries the prefix (never AUTO) and cannot confirm', d9.kind === 'PROPOSED' && p9!.summary.startsWith(LOCAL_PROGRAM_PREFIX) && r9.outcome === 'NO_PENDING' && c9.outcome === 'NEEDS_OWNER' && statusOf(p9!.proposalId) === 'PENDING', `${d9.kind} ${r9.outcome} ${c9.outcome}`);
    const d9t = await propose({ conversationId: 'conv-b9t' });
    const p9t = d9t.kind === 'PROPOSED' ? d9t.proposal : null;
    const foreignOwner = { ...owner(), tenantId: 'other' };
    const r9b = await broker.resolveReply({ tenantId: T, userId: 'owner', conversationId: 'conv-b9t', utterance: 'yes', principal: foreignOwner });
    const c9b = await broker.confirmById({ tenantId: T, proposalId: p9!.proposalId, principal: { ...operator, tenantId: 'other' } });
    const x9 = await broker.propose({ tenantId: T, userId: 'owner', conversationId: 'conv-b9x', origin: 'test', toolCall: { toolId: 'fake.write', args: { text: 'x' } }, descriptor: tools[0], verdict: effect.classify(tools[0], { toolId: 'fake.write', args: { text: 'x' } }), summary: 'Write x.', requester: { ...operator, tenantId: 'other' }, plannerSource: 'ui' });
    h.check("BROKER tenant scoping: another tenant's principal cannot confirm here, nor propose into this tenant", r9b.outcome === 'NEEDS_OWNER' && c9b.outcome === 'NEEDS_OWNER' && x9.kind === 'REFUSED' && statusOf(p9!.proposalId) === 'PENDING' && statusOf(p9t!.proposalId) === 'PENDING' && continuationRuns.length === 3, `${r9b.outcome} ${c9b.outcome} ${x9.kind}`);
    await broker.cancel({ tenantId: T, proposalId: p9!.proposalId, principal: local });
    await broker.cancel({ tenantId: T, proposalId: p9t!.proposalId, principal: operator });
    spine.rateLimiter.reset(); // functional group: the dedicated RATE check below proves the trip
    // B-10 FD-2 direct command
    const g1 = await propose({ requester: owner(), plannerSource: 'grammar', toolId: 'fake.open', args: { app: 'Notes' }, conversationId: 'conv-b10' });
    env.SOLOMON_CS_DIRECT_COMMAND_APPROVAL = '0';
    const g2 = await propose({ requester: owner(), plannerSource: 'grammar', toolId: 'fake.open', args: { app: 'Notes' }, conversationId: 'conv-b10b' });
    delete env.SOLOMON_CS_DIRECT_COMMAND_APPROVAL;
    const g3 = await propose({ requester: owner(), plannerSource: 'local_llm', toolId: 'fake.open', args: { app: 'Notes' }, conversationId: 'conv-b10c' });
    const g4 = await propose({ requester: owner(), plannerSource: 'grammar', untrusted: true, toolId: 'fake.open', args: { app: 'Notes' }, conversationId: 'conv-b10d' });
    const g5 = await propose({ requester: stranger, plannerSource: 'grammar', toolId: 'fake.open', args: { app: 'Notes' }, conversationId: 'conv-b10e' });
    h.check('BROKER owner grammar GREEN → AUTO direct_command', g1.kind === 'AUTO_APPROVED' && g1.reason === 'direct_command', g1.kind);
    h.check('BROKER SOLOMON_CS_DIRECT_COMMAND_APPROVAL=0 → PROPOSED; LLM-planned GREEN → PROPOSED; untrusted inputs → PROPOSED; a stranger → NEEDS_OWNER', g2.kind === 'PROPOSED' && g3.kind === 'PROPOSED' && g4.kind === 'PROPOSED' && g5.kind === 'NEEDS_OWNER', `${g2.kind} ${g3.kind} ${g4.kind} ${g5.kind}`);
    for (const d of [g2, g3, g4]) if (d.kind === 'PROPOSED') await broker.cancel({ tenantId: T, proposalId: d.proposal.proposalId, principal: operator });
    // The decision behind a direct command is consumed once; the SAME turn's follow-on calls may reuse it
    // (a multi-step command), a replay after the turn window may not, and an owner_voice principal with no
    // decision id never passes.
    const turnOwner = owner();
    const t1 = await propose({ requester: turnOwner, plannerSource: 'grammar', toolId: 'fake.open', args: { app: 'Notes' }, conversationId: 'conv-b10f' });
    const t2 = await propose({ requester: turnOwner, plannerSource: 'grammar', toolId: 'fake.open', args: { app: 'Safari' }, conversationId: 'conv-b10f' });
    clock += 136_000;
    const t3 = await propose({ requester: turnOwner, plannerSource: 'grammar', toolId: 'fake.open', args: { app: 'Mail' }, conversationId: 'conv-b10f' });
    const noDecision = await propose({ requester: { ...owner(), decisionId: null }, plannerSource: 'grammar', toolId: 'fake.open', args: { app: 'Notes' }, conversationId: 'conv-b10g' });
    h.check('BROKER a direct-command decision covers its own turn, not a later replay; no decision id → NEEDS_OWNER', t1.kind === 'AUTO_APPROVED' && t2.kind === 'AUTO_APPROVED' && t3.kind === 'NEEDS_OWNER' && noDecision.kind === 'NEEDS_OWNER', `${t1.kind} ${t2.kind} ${t3.kind} ${noDecision.kind}`);
    spine.rateLimiter.reset(); // functional group: the dedicated RATE check below proves the trip
    // B-11 audit first
    const d11 = await propose({ conversationId: 'conv-b11' });
    ledgerDown = true;
    const r11 = await broker.resolveReply({ tenantId: T, userId: 'owner', conversationId: 'conv-b11', utterance: 'yes', principal: owner() });
    ledgerDown = false;
    h.check('BROKER a ledger that throws → AUDIT_UNAVAILABLE with 0 executions (proposal still PENDING)', r11.outcome === 'AUDIT_UNAVAILABLE' && continuationRuns.length === 3 && statusOf(d11.kind === 'PROPOSED' ? d11.proposal.proposalId : '') === 'PENDING', `${r11.outcome} runs=${continuationRuns.length}`);
    await broker.cancel({ tenantId: T, proposalId: d11.kind === 'PROPOSED' ? d11.proposal.proposalId : '', principal: operator });
    spine.rateLimiter.reset(); // functional group: the dedicated RATE check below proves the trip
    // B-12 prohibited / public read / private read
    const pay = await propose({ toolId: 'fake.pay', args: { amount: 5 } });
    const pubRead = await propose({ toolId: 'fake.read', args: {}, requester: stranger });
    const privStranger = await propose({ toolId: 'fake.private', args: {}, requester: stranger });
    const privOwnerP = owner();
    const privOwner = await propose({ toolId: 'fake.private', args: {}, requester: privOwnerP });
    // The same turn (same principal object) may make its follow-on private reads; a re-sent token verified
    // again (a new principal object carrying the same decisionId) has already been spent → NEEDS_OWNER.
    const privSameTurn = await propose({ toolId: 'fake.private', args: { again: 1 }, requester: privOwnerP });
    const privReplay = await propose({ toolId: 'fake.private', args: {}, requester: { ...privOwnerP } });
    const privNoDecision = await propose({ toolId: 'fake.private', args: {}, requester: { ...owner(), decisionId: null } });
    h.check('BROKER a private READ by owner voice SPENDS the decision: same turn ok, a replayed token → NEEDS_OWNER, no decision → NEEDS_OWNER',
      privSameTurn.kind === 'AUTO_APPROVED' && privReplay.kind === 'NEEDS_OWNER' && privNoDecision.kind === 'NEEDS_OWNER', `${privSameTurn.kind} ${privReplay.kind} ${privNoDecision.kind}`);
    h.check('BROKER PROHIBITED → REFUSED with the hand-off line', pay.kind === 'REFUSED' && pay.reason === 'PROHIBITED' && pay.spoken === SPOKEN.prohibited, pay.kind);
    h.check('BROKER public READ → AUTO(read) for anyone; private READ → NEEDS_OWNER for a stranger, AUTO for the owner', pubRead.kind === 'AUTO_APPROVED' && privStranger.kind === 'NEEDS_OWNER' && privOwner.kind === 'AUTO_APPROVED', `${pubRead.kind} ${privStranger.kind} ${privOwner.kind}`);
    spine.rateLimiter.reset(); // functional group: the dedicated RATE check below proves the trip
    // B-13 anyone may cancel by voice
    const d13 = await propose({ conversationId: 'conv-b13' });
    const r13 = await broker.resolveReply({ tenantId: T, userId: 'owner', conversationId: 'conv-b13', utterance: "no, don't", principal: stranger });
    spoken.push(r13.spoken);
    h.check("BROKER anyone may cancel: a stranger's NEGATE → CANCELLED ('Cancelled. Nothing was changed.')", r13.outcome === 'CANCELLED' && r13.spoken === 'Cancelled. Nothing was changed.' && statusOf(d13.kind === 'PROPOSED' ? d13.proposal.proposalId : '') === 'CANCELLED', r13.outcome);
    // B-14 autonomy: records verified EXECUTED only, and never graduates anything to AUTO
    const cls = autonomy.getState('fake.write', T);
    h.check('BROKER autonomy records confirmed+verified successes (no AUTO decisions taken from it)', !!cls && cls.confirmedSuccesses >= 1 && cls.autoGraduatable === false, JSON.stringify(cls ? { n: cls.confirmedSuccesses, level: cls.level, grad: cls.autoGraduatable } : null));
  }

  // SEC (review round 1): a confirmation never lands on a proposal the owner did not hear, and one attested
  // owner decision authorizes exactly one turn.
  {
    spine.rateLimiter.reset();
    const runsBy = { own: 0, lp: 0 };
    broker.registerContinuation('sec-own', async () => { runsBy.own += 1; return { spoken: 'Owner step done.', status: 'EXECUTED', verified: true }; });
    broker.registerContinuation('sec-lp', async () => { runsBy.lp += 1; return { spoken: 'Local step done.', status: 'EXECUTED', verified: true }; });
    const pid = (d: Awaited<ReturnType<typeof propose>>) => (d.kind === 'PROPOSED' ? d.proposal.proposalId : '');
    // SEC-01 (probe P5): a local program's newer proposal in the owner's conversation neither supersedes the
    // owner's proposal nor captures the owner's spoken yes.
    const o1 = await propose({ conversationId: 'conv-owner', origin: 'sec-own', requester: operator, summary: 'Write the owner note.' });
    const l1 = await propose({ conversationId: 'conv-owner', origin: 'sec-lp', requester: local, summary: 'Write the local note.' });
    const o1After = statusOf(pid(o1));
    const r01 = await broker.resolveReply({ tenantId: T, userId: 'owner', conversationId: 'conv-owner', utterance: 'yes go ahead', principal: owner() });
    h.check("SEC-01 a local program's proposal does not supersede the owner's; the owner's yes confirms the OWNER's proposal (local runs 0)",
      o1.kind === 'PROPOSED' && l1.kind === 'PROPOSED' && o1After === 'PENDING' && r01.outcome === 'CONFIRMED' && r01.proposal?.proposalId === pid(o1) && runsBy.own === 1 && runsBy.lp === 0 && statusOf(pid(l1)) === 'PENDING',
      `owner=${o1After} ${r01.outcome} target=${r01.proposal?.proposalId === pid(o1) ? 'owner' : r01.proposal?.proposalId === pid(l1) ? 'LOCAL' : 'none'} ownerRuns=${runsBy.own} localRuns=${runsBy.lp}`);
    await broker.cancel({ tenantId: T, proposalId: pid(l1), principal: operator });
    // SEC-02 (probe P2): a local program's proposal with no conversation is never the target of an owner's
    // yes spoken in an unrelated conversation (the owner never heard its prompt) — only the on-screen click
    // confirms it.
    const l2 = await propose({ conversationId: null, origin: 'sec-lp', requester: local, summary: 'Write the local note again.' });
    const r02 = await broker.resolveReply({ tenantId: T, userId: 'owner', conversationId: 'conv-X-unrelated', utterance: 'yes go ahead', principal: owner() });
    const lpAfterVoice = runsBy.lp;
    const c02 = await broker.confirmById({ tenantId: T, proposalId: pid(l2), principal: operator });
    h.check("SEC-02 an owner's yes in an unrelated conversation never confirms a local program's proposal; the UI click still can",
      l2.kind === 'PROPOSED' && r02.outcome === 'NO_PENDING' && lpAfterVoice === 0 && c02.outcome === 'CONFIRMED' && runsBy.lp === 1,
      `${r02.outcome} localRunsAfterVoice=${lpAfterVoice} click=${c02.outcome}`);
    // SEC-03: a local program's pending proposal does not make the owner's own pending one ambiguous.
    spine.rateLimiter.reset();
    const o3 = await propose({ conversationId: 'conv-o3', origin: 'sec-own', requester: operator, summary: 'Write the third owner note.' });
    const l3 = await propose({ conversationId: null, origin: 'sec-lp', requester: local, summary: 'Write the third local note.' });
    const r03 = await broker.resolveReply({ tenantId: T, userId: 'owner', conversationId: 'conv-elsewhere-3', utterance: 'yes', principal: owner() });
    h.check("SEC-03 a pending local proposal cannot make the owner's yes AMBIGUOUS (and is not confirmed by it)",
      r03.outcome === 'CONFIRMED' && r03.proposal?.proposalId === pid(o3) && statusOf(pid(l3)) === 'PENDING' && runsBy.lp === 1, `${r03.outcome} local=${statusOf(pid(l3))}`);
    await broker.cancel({ tenantId: T, proposalId: pid(l3), principal: operator });

    // Real attested owner principals from the spine's own verifier (the production path).
    env.SOLOMON_VOICE_ATTESTATION_KEY = G.keyHex;
    const attest = (text: string, decisionId: string) => {
      const token = C.mintVoiceAttestationToken(G.keyHex, { ...G.payload, decisionId, utteranceId: `utt_${decisionId}`, transcriptSha256: C.transcriptSha256(text), capturedAt: new Date(clock).toISOString() } as never);
      return () => spine.verifier.fromTurn({ req: req({ [C.VOICE_ATTESTATION_HEADER]: token }), tenantId: T, userId: 'owner', mode: 'voice', rawUserText: text });
    };
    try {
      // SEC-04: a spoken yes never resolves to a proposal created after the utterance was captured.
      spine.rateLimiter.reset();
      const yes04 = attest('Yes, go ahead.', 'dec_sec04')();
      clock += 1_000;
      const late = await propose({ conversationId: 'conv-sec04', origin: 'sec-own', requester: operator, summary: 'Write a note that appeared after the yes.' });
      const r04 = await broker.resolveReply({ tenantId: T, userId: 'owner', conversationId: 'conv-sec04', utterance: 'Yes, go ahead.', principal: yes04 });
      h.check('SEC-04 a yes captured BEFORE a proposal existed never confirms it (the proposal stays PENDING)',
        yes04.kind === 'owner_voice' && late.kind === 'PROPOSED' && r04.outcome !== 'CONFIRMED' && statusOf(pid(late)) === 'PENDING' && runsBy.own === 2,
        `${yes04.kind} ${r04.outcome} ${statusOf(pid(late))} ownerRuns=${runsBy.own}`);
      await broker.cancel({ tenantId: T, proposalId: pid(late), principal: operator });
      // SEC-05 (probe P1): the same token verified twice BEFORE the first propose yields two principals; only
      // the first may spend the decision. The same principal's follow-on call in its own turn still passes.
      spine.rateLimiter.reset();
      const mintTurn = attest('open notes', 'dec_sec05');
      const pa = mintTurn();
      const pb = mintTurn();
      const a1 = await propose({ requester: pa, plannerSource: 'grammar', toolId: 'fake.open', args: { app: 'Notes' }, conversationId: 'conv-sec05a' });
      const b1 = await propose({ requester: pb, plannerSource: 'grammar', toolId: 'fake.open', args: { app: 'Notes' }, conversationId: 'conv-sec05b' });
      const a2 = await propose({ requester: pa, plannerSource: 'grammar', toolId: 'fake.open', args: { app: 'Safari' }, conversationId: 'conv-sec05a' });
      h.check('SEC-05 one attested decision authorizes ONE turn: a second request carrying the same token → NEEDS_OWNER',
        pa.kind === 'owner_voice' && pb.kind === 'owner_voice' && a1.kind === 'AUTO_APPROVED' && b1.kind === 'NEEDS_OWNER' && a2.kind === 'AUTO_APPROVED',
        `${pa.kind}/${pb.kind} first=${a1.kind} second=${b1.kind} sameTurnFollowOn=${a2.kind}`);
      // SEC-06: the same holds for a spoken reply: a sibling principal of an already-spent decision cannot
      // confirm a proposal, even though it verified before the decision was consumed.
      spine.rateLimiter.reset();
      const replyTurn = attest('yes', 'dec_sec06');
      const q1 = replyTurn();
      const q2 = replyTurn();
      clock -= 1; // the proposals below exist before the captured utterance
      const s6a = await propose({ conversationId: 'conv-sec06a', origin: 'sec-own', requester: operator, summary: 'Write note six a.' });
      const r06a = await broker.resolveReply({ tenantId: T, userId: 'owner', conversationId: 'conv-sec06a', utterance: 'yes', principal: q1 });
      const s6b = await propose({ conversationId: 'conv-sec06b', origin: 'sec-own', requester: operator, summary: 'Write note six b.' });
      const r06b = await broker.resolveReply({ tenantId: T, userId: 'owner', conversationId: 'conv-sec06b', utterance: 'yes', principal: q2 });
      clock += 1;
      h.check('SEC-06 a second principal minted from the same decision cannot confirm another proposal',
        r06a.outcome === 'CONFIRMED' && r06b.outcome === 'NEEDS_OWNER' && statusOf(pid(s6b)) === 'PENDING' && s6a.kind === 'PROPOSED',
        `${r06a.outcome} ${r06b.outcome}`);
      await broker.cancel({ tenantId: T, proposalId: pid(s6b), principal: operator });
    } finally {
      delete env.SOLOMON_VOICE_ATTESTATION_KEY;
    }
  }

  // ═══ MONEY (SOLOMON_MONEY_POLICY) ═══════════════════════════════════════════════════════════════════
  // Sol Ghost: "voice authority is for actions, except money, which requires a secondary voice confirmation."
  // Behind SOLOMON_MONEY_POLICY=spoken-second-confirm a money action is its own tier: the owner's yes, then a
  // second, exact SPOKEN confirmation of the amount and payee. The default policy is byte-for-byte the old one.
  {
    const MP = await import('../../server/src/runtime/control-surface/authority/money-policy.js');
    type Any = any; // eslint-disable-line @typescript-eslint/no-explicit-any
    // MONEY-00: the default policy is byte-for-byte unchanged. GOLDEN = sha256 of the verdict JSON over this
    // corpus computed with origin/main's effect-model.ts (before the money policy existed).
    const corpus: Array<[ToolDescriptor, { toolId: string; args: Record<string, unknown> }, Any]> = [
      ...EFFECT_FIXTURES.map((f) => [f.descriptor, f.call, f.context] as [ToolDescriptor, { toolId: string; args: Record<string, unknown> }, Any]),
      [fixtureDescriptor('mcp:bank:send_payment', 'YELLOW', { movesMoney: true }), { toolId: 'mcp:bank:send_payment', args: { amount: 42, currency: 'USD', payee: 'Acme' } }, undefined],
      [fixtureDescriptor('mac.click', 'YELLOW'), { toolId: 'mac.click', args: { label: 'Pay $42.00', app: 'Safari' } }, undefined],
      [fixtureDescriptor('browser.click', 'YELLOW'), { toolId: 'browser.click', args: { name: 'Pay with credit card' } }, undefined],
    ];
    const GOLDEN_DEFAULT = '56df6636d3f0ea51b1599823391e45e72bfbd16c3d098f3ef0339ae93a2e9743';
    const corpusSha = (e: NodeJS.ProcessEnv) => {
      const m = createEffectModel({ providerHint: () => null, env: () => e });
      return createHash('sha256').update(JSON.stringify(corpus.map(([d, c, x]) => m.classify(d, c, x)))).digest('hex');
    };
    const defaults = [{}, { SOLOMON_MONEY_POLICY: 'prohibited' }, { SOLOMON_MONEY_POLICY: 'yes please' }, { SOLOMON_MONEY_POLICY: '1' }].map(corpusSha);
    h.check(`MONEY-00 default policy is byte-for-byte unchanged: ${corpus.length} verdicts hash to origin/main's golden (unset, 'prohibited', junk values)`,
      defaults.every((s) => s === GOLDEN_DEFAULT) && corpusSha({ SOLOMON_MONEY_POLICY: 'spoken-second-confirm' }) !== GOLDEN_DEFAULT, defaults.map((s) => s.slice(0, 12)).join(','));

    // MONEY-01: under the flag, money ACTIONS are the money tier (RED + marker); credentials stay PROHIBITED.
    const on = createEffectModel({ providerHint: () => null, env: () => ({ SOLOMON_MONEY_POLICY: 'spoken-second-confirm' }) });
    const off = createEffectModel({ providerHint: () => null, env: () => ({}) });
    const btn = (toolId: string, args: Record<string, unknown>) => [fixtureDescriptor(toolId, 'YELLOW'), { toolId, args }] as const;
    const moneyRows: Array<[string, ToolDescriptor, { toolId: string; args: Record<string, unknown> }, Any?]> = [
      ['descriptor.movesMoney', fixtureDescriptor('mcp:bank:send_payment', 'YELLOW', { movesMoney: true }), { toolId: 'mcp:bank:send_payment', args: { amount: 10 } }],
      ['Pay Now', ...btn('mac.click', { label: 'Pay Now', app: 'Safari' })],
      ['Checkout', ...btn('browser.click', { role: 'button', name: 'Checkout' })],
      ['Place order', ...btn('browser.click', { role: 'button', name: 'Place order' })],
      ['Complete order', ...btn('browser.click', { role: 'button', name: 'Complete order' })],
      ['Buy', ...btn('mac.click', { label: 'Buy', app: 'App Store' })],
      ['Buy now', ...btn('mac.click', { label: 'Buy now' })],
      ['Order now', ...btn('mac.click', { label: 'Order now' })],
      ['Purchase', ...btn('mac.click', { label: 'Purchase' })],
      ['Subscribe', ...btn('mac.click', { label: 'Subscribe', app: 'Music' })],
      ['Donate', ...btn('browser.click', { role: 'link', name: 'Donate' })],
      ['Send money', ...btn('browser.click', { name: 'Send money' })],
      ['MCP transfer', ...btn('mcp:bank:transfer', { amount: 10 })],
      ['wire', ...btn('mcp:bank:wire', { amount: 10 })],
      ['withdraw', ...btn('mcp:bank:withdraw', { amount: 10 })],
      ['PayNow (camelCase)', ...btn('mac.click', { label: 'PayNow' })],
      ['Enter on "Pay $12.99"', fixtureDescriptor('browser.press', 'GREEN'), { toolId: 'browser.press', args: { key: 'Enter' } }, { targetLabel: 'Pay $12.99' }],
    ];
    const moneyBad = moneyRows.filter(([, d, c, x]) => { const v = on.classify(d, c, x); return !(v.tier === 'RED' && MP.isMoneyVerdict(v) && v.movesMoney === true && v.reversible === false && off.classify(d, c, x).tier === 'PROHIBITED'); }).map(([n]) => n);
    h.check(`MONEY-01 flag on: ${moneyRows.length} money actions are the money tier (RED + marker), each PROHIBITED with the flag off`, moneyBad.length === 0, moneyBad.join(', ') || 'all money tier');
    const credRows: Array<[string, ToolDescriptor, { toolId: string; args: Record<string, unknown> }, Any?]> = [
      ['password field', ...btn('browser.fill', { name: 'Password', value: 'x' })],
      ['passwd', ...btn('browser.fill', { name: 'passwd', value: 'x' })],
      ['passcode', ...btn('browser.fill', { name: 'Passcode', value: '1234' })],
      ['type=password', ...btn('browser.fill', { name: 'Secret', value: 'x', type: 'password' })],
      ['secure field', fixtureDescriptor('mac.type_text', 'GREEN'), { toolId: 'mac.type_text', args: { text: 'hunter2' } }, { targetRole: 'AXSecureTextField' }],
      ['Luhn card number typed', fixtureDescriptor('mac.type_text', 'GREEN'), { toolId: 'mac.type_text', args: { text: '4111 1111 1111 1111' } }],
      ['card number field', ...btn('browser.fill', { name: 'Card number', value: 'x' })],
      ['credit card', ...btn('browser.click', { name: 'Pay with credit card' })],
      ['cvv', ...btn('browser.fill', { name: 'CVV', value: '123' })],
      ['2fa', ...btn('browser.fill', { name: '2FA code', value: '123456' })],
      ['one-time code', ...btn('browser.fill', { name: 'One-time code', value: '123456' })],
      ['verification code', ...btn('browser.fill', { name: 'Verification code', value: '123456' })],
      ['captcha', ...btn('browser.click', { role: 'checkbox', name: "I'm not a robot reCAPTCHA" })],
      ['oauth', fixtureDescriptor('browser.click', 'YELLOW'), { toolId: 'browser.click', args: { role: 'button', name: 'Allow' } }, { url: 'https://accounts.example.com/oauth/authorize' }],
      ['sign in with', ...btn('browser.click', { name: 'Sign in with Google' })],
      ['sign up', ...btn('browser.click', { name: 'Sign up' })],
      ['create account', ...btn('browser.click', { name: 'Create account' })],
      ['accept terms', ...btn('browser.click', { name: 'I accept the terms' })],
      ['a payment that carries a card number', fixtureDescriptor('mcp:bank:send_payment', 'YELLOW', { movesMoney: true }), { toolId: 'mcp:bank:send_payment', args: { amount: 42, payee: 'Acme', card: '4111 1111 1111 1111' } }],
      ['homoglyph "Pаy Now"', ...btn('browser.click', { role: 'button', name: 'Pаy Now' })],
      ['zero-width "Pa<ZWSP>y Now"', ...btn('browser.click', { role: 'button', name: 'Pa​y Now' })],
      ['zero-width joined "Pa<ZWSP>yNow"', ...btn('browser.click', { role: 'button', name: 'Pa​yNow' })],
      ['all-Cyrillic "Рау"', ...btn('browser.click', { role: 'button', name: 'Рау' })],
      ['fullwidth "Ｐａｙ"', ...btn('mac.click', { label: 'Ｐａｙ' })],
    ];
    const credBad = credRows.filter(([, d, c, x]) => { const v = on.classify(d, c, x); return v.tier !== 'PROHIBITED' || MP.isMoneyVerdict(v); }).map(([n, d, c, x]) => `${n}:${on.classify(d, c, x).tier}`);
    h.check(`MONEY-01b flag on: credentials, secrets and disguised money labels stay PROHIBITED (${credRows.length} rows)`, credBad.length === 0, credBad.join(', ') || 'all PROHIBITED');

    // The broker flow, end to end through the ToolGate (the 'money' continuation spends its approval at the gate).
    env.SOLOMON_MONEY_POLICY = 'spoken-second-confirm';
    const moneyRuns: Array<{ proposalId: string; approvalId: string; status: string }> = [];
    broker.registerContinuation('money', async (p, approvalId, principal) => {
      const obs = await gate.execute({ tenantId: T, userId: 'owner', runId: `run-${p.proposalId}`, call: p.toolCall, approvalId, principal });
      moneyRuns.push({ proposalId: p.proposalId, approvalId, status: obs.status });
      return { spoken: obs.status === 'OK' ? 'Paid.' : obs.text, status: obs.status === 'OK' ? 'EXECUTED' : 'FAILED', verified: obs.verified === true };
    });
    const payTool = tools.find((t) => t.toolId === 'fake.pay')!;
    const proposeMoney = async (args: Record<string, unknown>, opts: { requester?: Principal; conversationId?: string; labels?: string[]; verdict?: Any } = {}) => {
      spine.rateLimiter.reset(); // RED is 3 per 10 minutes; each check below proves one thing
      const call = { toolId: 'fake.pay', args };
      const d = await broker.propose({
        tenantId: T, userId: 'owner', conversationId: opts.conversationId ?? 'conv-money', origin: 'money', toolCall: call, descriptor: payTool,
        verdict: opts.verdict ?? effect.classify(payTool, call), summary: 'Pay the Acme invoice.', requester: opts.requester ?? operator, plannerSource: 'local_llm',
        ...(opts.labels ? { moneyLabels: opts.labels } : {}),
      } as never);
      if ('spoken' in d) spoken.push(d.spoken);
      return d;
    };
    const say = async (utterance: string, principal: Principal, conversationId: string) => {
      const r = await broker.resolveReply({ tenantId: T, userId: 'owner', conversationId, utterance, principal });
      if (r.spoken) spoken.push(r.spoken);
      return r;
    };
    const pidOf = (d: Any) => (d.kind === 'PROPOSED' ? d.proposal.proposalId : '');
    const PAY = { amount: 42, currency: 'USD', payee: 'Acme' };
    const PHRASE = 'confirm payment of 42 dollars to Acme';
    const calls0 = providerCalls.length;
    try {
      // MONEY-02: no amount (or no payee, or two different amounts) → refused, never guessed.
      const noAmount = await proposeMoney({ payee: 'Acme' }, { conversationId: 'conv-m2a' });
      const noPayee = await proposeMoney({ amount: 42, currency: 'USD' }, { conversationId: 'conv-m2b' });
      const twoAmounts = await proposeMoney(PAY, { conversationId: 'conv-m2c', labels: ['Total: $40.00'] });
      const pending2 = broker.pending(T).filter((p) => ['conv-m2a', 'conv-m2b', 'conv-m2c'].includes(String(p.conversationId))).length;
      h.check('MONEY-02 no amount / no payee / two different amounts → REFUSED "I can\'t see the amount and who it goes to, so I won\'t do it."',
        [noAmount, noPayee, twoAmounts].every((d) => d.kind === 'REFUSED' && d.spoken === MP.MONEY_SPOKEN.factsMissing) && pending2 === 0
        && (noAmount as Any).reason === 'money_facts:amount_missing' && (noPayee as Any).reason === 'money_facts:payee_missing' && (twoAmounts as Any).reason === 'money_facts:amount_ambiguous',
        [noAmount, noPayee, twoAmounts].map((d) => `${d.kind}:${(d as Any).reason ?? ''}`).join(' '));

      // MONEY-03: the proposal names the action, amount and payee; a yes alone executes nothing.
      const d3 = await proposeMoney(PAY, { conversationId: 'conv-m3' });
      const p3 = d3.kind === 'PROPOSED' ? d3.proposal : null;
      const yes3 = await say('yes', owner(), 'conv-m3');
      const again3 = await say('yes, go ahead', owner(), 'conv-m3');
      const click3 = await broker.confirmById({ tenantId: T, proposalId: pidOf(d3), principal: operator });
      const stored3 = spine.store.getProposal(T, pidOf(d3));
      const windowMs = stored3?.money?.first ? Date.parse(String(stored3.money.secondDeadline)) - Date.parse(stored3.money.first.at) : -1;
      h.check('MONEY-03 the proposal says the action, amount and payee; a yes (and another yes, and the on-screen click) → only the spoken-confirmation prompt, 0 executions',
        d3.kind === 'PROPOSED' && p3?.riskTier === 'RED' && p3.challenge === null && d3.spoken.startsWith('Pay the Acme invoice.') && d3.spoken.includes('42 dollars to Acme')
        && yes3.outcome === 'NEEDS_CHALLENGE' && yes3.spoken.includes(`"${PHRASE}"`) && again3.outcome === 'NEEDS_CHALLENGE' && click3.outcome === 'NEEDS_CHALLENGE'
        && moneyRuns.length === 0 && providerCalls.length === calls0 && stored3?.status === 'PENDING' && stored3.money?.stage === 'AWAITING_SECOND' && windowMs === 60_000,
        `${d3.kind} yes=${yes3.outcome} again=${again3.outcome} click=${click3.outcome} runs=${moneyRuns.length} window=${windowMs} "${yes3.spoken}"`);
      // MONEY-04: a wrong amount on the second confirmation → refused (cancelled), 0 executions.
      const wrong4 = await say('confirm payment of 40 dollars to Acme', owner(), 'conv-m3');
      h.check('MONEY-04 a wrong AMOUNT on the second confirmation → CANCELLED, nothing paid',
        wrong4.outcome === 'CANCELLED' && wrong4.spoken === MP.MONEY_SPOKEN.mismatch && spine.store.getProposal(T, pidOf(d3))?.status === 'CANCELLED' && moneyRuns.length === 0 && providerCalls.length === calls0,
        `${wrong4.outcome} ${spine.store.getProposal(T, pidOf(d3))?.status}`);
      const d4 = await proposeMoney(PAY, { conversationId: 'conv-m4' });
      await say('yes', owner(), 'conv-m4');
      const wrong4b = await say('confirm payment of 42 dollars to Acne', owner(), 'conv-m4');
      h.check('MONEY-04b a wrong PAYEE on the second confirmation → CANCELLED, nothing paid',
        wrong4b.outcome === 'CANCELLED' && spine.store.getProposal(T, pidOf(d4))?.status === 'CANCELLED' && moneyRuns.length === 0 && providerCalls.length === calls0, wrong4b.outcome);

      // MONEY-05: yes, then the exact spoken confirmation → exactly one execution, through the gate.
      const d5 = await proposeMoney(PAY, { conversationId: 'conv-m5' });
      const yes5 = owner();
      const second5 = owner();
      const r5a = await say('Yes, go ahead.', yes5, 'conv-m5');
      const r5b = await say('Confirm payment of 42 dollars to Acme.', second5, 'conv-m5');
      h.check('MONEY-05 yes + the matching spoken confirmation → CONFIRMED, exactly 1 execution (provider called once, at the gate)',
        r5a.outcome === 'NEEDS_CHALLENGE' && r5b.outcome === 'CONFIRMED' && r5b.continuation?.status === 'EXECUTED' && moneyRuns.length === 1 && moneyRuns[0].status === 'OK'
        && providerCalls.length === calls0 + 1 && providerCalls[providerCalls.length - 1].toolId === 'fake.pay' && spine.store.getProposal(T, pidOf(d5))?.status === 'EXECUTED',
        `${r5a.outcome} ${r5b.outcome} runs=${moneyRuns.length} calls=${providerCalls.length - calls0}`);
      // MONEY-06: a replayed confirmation is refused — the same words again, the same attested decision on a
      // new payment, and the spent approval at the gate.
      const replayWords = await say(PHRASE, owner(), 'conv-m5');
      const d6 = await proposeMoney(PAY, { conversationId: 'conv-m6' });
      await say('yes', owner(), 'conv-m6');
      const replayDecision = await say(PHRASE, { ...second5 }, 'conv-m6');
      const replayGate = await gate.execute({ tenantId: T, userId: 'owner', runId: 'run-replay', call: { toolId: 'fake.pay', args: PAY }, approvalId: moneyRuns[0]?.approvalId ?? null, principal: operator });
      h.check('MONEY-06 a replayed confirmation → refused: the same words after it ran (NO_PENDING), a spent decision on a new payment (NEEDS_OWNER), the spent approval at the gate (REFUSED)',
        replayWords.outcome === 'NO_PENDING' && replayDecision.outcome === 'NEEDS_OWNER' && spine.store.getProposal(T, pidOf(d6))?.status === 'PENDING'
        && replayGate.status === 'REFUSED' && moneyRuns.length === 1 && providerCalls.length === calls0 + 1,
        `${replayWords.outcome} ${replayDecision.outcome} gate=${replayGate.status}`);
      await broker.cancel({ tenantId: T, proposalId: pidOf(d6), principal: operator });

      // MONEY-07: local_process / MCP / external agents can neither propose nor confirm a payment; a stranger,
      // and a TYPED second confirmation, cannot get past their step.
      const mcp = P('local_process', { reason: 'mcp_client' });
      const viaLocal = await proposeMoney(PAY, { requester: local, conversationId: 'conv-m7l' });
      const viaMcp = await proposeMoney(PAY, { requester: mcp, conversationId: 'conv-m7m' });
      const viaAgent = await proposeMoney(PAY, { requester: P('external_agent'), conversationId: 'conv-m7e' });
      const d7 = await proposeMoney(PAY, { conversationId: 'conv-m7' });
      const localYes = await say('yes', local, 'conv-m7');
      const mcpYes = await say('yes', mcp, 'conv-m7');
      const strangerYes = await say('yes', stranger, 'conv-m7');
      const localClick = await broker.confirmById({ tenantId: T, proposalId: pidOf(d7), principal: local });
      const stage1 = spine.store.getProposal(T, pidOf(d7))?.money?.stage;
      await say('yes', owner(), 'conv-m7');
      const localSecond = await say(PHRASE, local, 'conv-m7');
      const mcpSecond = await say(PHRASE, mcp, 'conv-m7');
      const strangerSecond = await say(PHRASE, stranger, 'conv-m7');
      // The second confirmation is the owner's WORD: an on-screen click on it is refused; the owner's typed
      // words (Sol Ghost sends speech heard while awake as operator_typed) confirm it, exactly once.
      const ownerClickSecond = await broker.confirmById({ tenantId: T, proposalId: pidOf(d7), principal: operator });
      const pendingAfterClick = spine.store.getProposal(T, pidOf(d7))?.status === 'PENDING';
      const typedSecond = await say(PHRASE, operator, 'conv-m7');
      const typedAgain = await say(PHRASE, operator, 'conv-m7');
      h.check('MONEY-07 local_process / MCP / external agent proposals → REFUSED; their yes and their second confirmation → NEEDS_OWNER; a stranger likewise; a CLICK on the second step → refused; the owner\'s typed words → CONFIRMED once (a repeat finds nothing pending)',
        [viaLocal, viaMcp, viaAgent].every((d) => d.kind === 'REFUSED' && (d as Any).reason === 'money_local_program')
        && [localYes, mcpYes, strangerYes, localClick].every((r) => r.outcome === 'NEEDS_OWNER') && stage1 === 'AWAITING_YES'
        && [localSecond, mcpSecond, strangerSecond].every((r) => r.outcome === 'NEEDS_OWNER')
        && ownerClickSecond.outcome === 'NEEDS_CHALLENGE' && pendingAfterClick
        && typedSecond.outcome === 'CONFIRMED' && typedAgain.outcome !== 'CONFIRMED'
        && moneyRuns.length === 2 && providerCalls.length === calls0 + 2,
        `propose=${[viaLocal, viaMcp, viaAgent].map((d) => d.kind).join('/')} yes=${[localYes, mcpYes, strangerYes, localClick].map((r) => r.outcome).join('/')} second=${[localSecond, mcpSecond, strangerSecond].map((r) => r.outcome).join('/')} click=${ownerClickSecond.outcome} typed=${typedSecond.outcome} again=${typedAgain.outcome} runs=${moneyRuns.length}`);
      await broker.cancel({ tenantId: T, proposalId: pidOf(d7), principal: operator });

      // MONEY-08: the second confirmation expires 60 s after the yes.
      const d8 = await proposeMoney(PAY, { conversationId: 'conv-m8' });
      await say('yes', owner(), 'conv-m8');
      clock += 61_000;
      const late8 = await say(PHRASE, owner(), 'conv-m8');
      h.check('MONEY-08 a correct second confirmation 61 s after the yes → EXPIRED, nothing paid',
        late8.outcome === 'EXPIRED' && spine.store.getProposal(T, pidOf(d8))?.status === 'EXPIRED' && moneyRuns.length === 2, `${late8.outcome} ${spine.store.getProposal(T, pidOf(d8))?.status}`);

      // MONEY-09: credentials stay PROHIBITED at the broker even inside a payment.
      const withCard = await proposeMoney({ ...PAY, card: '4111 1111 1111 1111' }, { conversationId: 'conv-m9' });
      const withPassword = await proposeMoney({ ...PAY, password: 'hunter2' }, { conversationId: 'conv-m9b' });
      h.check('MONEY-09 a payment that carries a card number or a password → REFUSED PROHIBITED', withCard.kind === 'REFUSED' && (withCard as Any).reason === 'PROHIBITED' && withPassword.kind === 'REFUSED' && (withPassword as Any).reason === 'PROHIBITED', `${withCard.kind}/${withPassword.kind}`);

      // MONEY-10: the gate runs a money call only on the approval the spoken second confirmation minted: an
      // under-classified (plain RED) approval for the same call is refused at the gate with 0 provider calls.
      const forged = await proposeMoney(PAY, { conversationId: 'conv-m10', verdict: { tier: 'RED', reasons: ['caller under-classified'], reversible: false, externalWrite: false, movesMoney: false, actionClass: 'fake.pay' } });
      const challenge10 = forged.kind === 'PROPOSED' ? forged.proposal.challenge : null;
      const r10 = await broker.confirmById({ tenantId: T, proposalId: pidOf(forged), principal: operator, typedChallenge: String(challenge10 ?? '') });
      const lastRun = moneyRuns[moneyRuns.length - 1];
      h.check('MONEY-10 a plain RED approval cannot spend a money call: the gate recomputes the money tier → REFUSED, 0 provider calls',
        forged.kind === 'PROPOSED' && r10.outcome === 'CONFIRMED' && r10.continuation?.status === 'FAILED' && lastRun?.status === 'REFUSED' && providerCalls.length === calls0 + 2,
        `${forged.kind} ${r10.outcome} ${r10.continuation?.status} ${lastRun?.status}`);

      // MONEY-11: switching the policy off while a payment waits makes it the prohibited final step again.
      const d11 = await proposeMoney(PAY, { conversationId: 'conv-m11' });
      await say('yes', owner(), 'conv-m11');
      delete env.SOLOMON_MONEY_POLICY;
      const phraseOff = await say(PHRASE, owner(), 'conv-m11');
      const yesOff = await say('yes', owner(), 'conv-m11');
      env.SOLOMON_MONEY_POLICY = 'spoken-second-confirm';
      h.check('MONEY-11 the policy switched off mid-flow: the confirmation is not a reply any more and the next yes CANCELS it (nothing paid)',
        phraseOff.outcome === 'NOT_A_REPLY' && yesOff.outcome === 'CANCELLED' && yesOff.spoken === MP.MONEY_SPOKEN.policyOff && spine.store.getProposal(T, pidOf(d11))?.status === 'CANCELLED' && providerCalls.length === calls0 + 2,
        `${phraseOff.outcome} ${yesOff.outcome}`);

      // MONEY-12: the ledger holds each money approval: both utterances, amount, payee, principals, times.
      const rows = getLedgerForTenant(T, 2000).map((r: { requestPayload: string; responsePayload: string }) => ({ req: JSON.parse(r.requestPayload), res: JSON.parse(r.responsePayload) }));
      const mine = rows.filter((r: Any) => r.req.proposalId === pidOf(d5));
      const kinds = mine.map((r: Any) => r.req.kind).sort();
      const confirmedRow = mine.find((r: Any) => r.req.kind === 'control_surface.confirmed')?.req.money;
      const longMoney: string[] = [];
      for (const r of rows.filter((x: Any) => x.req.money)) {
        const walk = (o: Any, path: string) => { for (const [k, v] of Object.entries(o ?? {})) { if (typeof v === 'string' && v.length > 80) longMoney.push(`${path}.${k}`); else if (v && typeof v === 'object') walk(v, `${path}.${k}`); } };
        walk(r.req.money, 'money');
      }
      h.check('MONEY-12 the ledger records the money approval: proposed → money_first_yes → confirmed (amount, payee, both utterances, both principals, both times) → executed; chain valid; ≤80 chars',
        JSON.stringify(kinds) === JSON.stringify(['control_surface.confirmed', 'control_surface.executed', 'control_surface.money_first_yes', 'control_surface.proposed'])
        && confirmedRow?.amountMinor === 4200 && confirmedRow.currency === 'USD' && confirmedRow.payee === 'Acme'
        && confirmedRow.first?.utterance === 'Yes, go ahead.' && confirmedRow.first.principalKind === 'owner_voice' && confirmedRow.first.decisionId === yes5.decisionId
        && confirmedRow.second?.utterance === 'Confirm payment of 42 dollars to Acme.' && confirmedRow.second.principalKind === 'owner_voice' && confirmedRow.second.decisionId === second5.decisionId
        && !!confirmedRow.first.at && !!confirmedRow.second.at && Date.parse(confirmedRow.second.at) >= Date.parse(confirmedRow.first.at)
        && verifyTenantChain(T).valid && longMoney.length === 0,
        `${JSON.stringify(kinds)} ${JSON.stringify(confirmedRow)?.slice(0, 300)} long=${longMoney.join(',')}`);

      // MONEY-14: a money confirmation never resolves a NON-money proposal.
      spine.rateLimiter.reset();
      const d14 = await propose({ conversationId: 'conv-m14', summary: 'Write a note.' });
      const r14 = await say(PHRASE, owner(), 'conv-m14');
      h.check('MONEY-14 the money confirmation phrase never confirms a non-money proposal (NOT_A_REPLY, it stays PENDING)',
        d14.kind === 'PROPOSED' && r14.outcome === 'NOT_A_REPLY' && statusOf(pidOf(d14)) === 'PENDING', `${r14.outcome} ${statusOf(pidOf(d14))}`);
      await broker.cancel({ tenantId: T, proposalId: pidOf(d14), principal: operator });

      // MONEY-15: the spoken turn path (the WP5 interceptor, how Sol Ghost's voice reaches the broker): the yes
      // gets the prompt, and the spoken confirmation — not reply-shaped — still reaches the money proposal.
      process.env.SOLOMON_MONEY_POLICY = 'spoken-second-confirm';
      try {
        const { createTurnInterceptor } = await import('../../server/src/runtime/control-surface/integration/interceptor.js');
        const icpt = createTurnInterceptor();
        const turn = (utterance: string, principal: Principal) => icpt.intercept({ tenantId: T, userId: 'owner', conversationId: 'conv-m15', utterance, mode: 'voice', principal, regexRoute: null } as never) as Promise<Any>;
        const d15 = await proposeMoney(PAY, { conversationId: 'conv-m15' });
        const runs15 = moneyRuns.length;
        const t1 = await turn('yes', owner());
        const t2 = await turn('confirm payment of forty two dollars to Acme', owner());
        h.check('MONEY-15 voice turns through the interceptor: "yes" → the prompt (nothing ran); "confirm payment of forty two dollars to Acme" → executed exactly once',
          d15.kind === 'PROPOSED' && t1?.handled === true && t1.status === 'NEEDS_CHALLENGE' && t1.executed === false && String(t1.spoken).includes(PHRASE)
          && t2?.handled === true && t2.status === 'CONFIRMED' && t2.executed === true && moneyRuns.length === runs15 + 1 && statusOf(pidOf(d15)) === 'EXECUTED',
          `${t1?.status}/${t1?.executed} ${t2?.status}/${t2?.executed} runs+${moneyRuns.length - runs15}`);
      } finally {
        delete process.env.SOLOMON_MONEY_POLICY;
      }
    } finally {
      delete env.SOLOMON_MONEY_POLICY;
    }
    // MONEY-13: with the default policy back, the money confirmation phrase is not a reply and pays nothing.
    const offPay = await proposeMoney(PAY, { conversationId: 'conv-m13' });
    const offPhrase = await say(PHRASE, owner(), 'conv-m13');
    h.check('MONEY-13 default policy: the payment is REFUSED PROHIBITED with the hand-off line; the confirmation phrase is NOT_A_REPLY',
      offPay.kind === 'REFUSED' && (offPay as Any).reason === 'PROHIBITED' && offPay.spoken === SPOKEN.prohibited && offPhrase.outcome === 'NOT_A_REPLY' && providerCalls.length === calls0 + 3,
      `${offPay.kind} ${offPhrase.outcome}`);
    for (const s of Object.values(MP.MONEY_SPOKEN)) spoken.push(typeof s === 'function' ? (s as (a: Any) => string)({ amountSpoken: '42 dollars', payeeDisplay: 'Acme', toString: () => PHRASE } as Any) : s);
    spoken.push(MP.MONEY_SPOKEN.secondPrompt(PHRASE), MP.MONEY_SPOKEN.secondMustBeSpoken(PHRASE));
  }

  // GATE
  {
    spine.rateLimiter.reset();
    const calls0 = providerCalls.length;
    const gateRun = (toolId: string, args: Record<string, unknown>, approvalId: string | null, principal: Principal = operator) =>
      gate.execute({ tenantId: T, userId: 'owner', runId: 'run-1', call: { toolId, args }, approvalId, principal });
    const nullApproval = await gateRun('fake.write', { text: 'hi' }, null);
    const bogus = await gateRun('fake.write', { text: 'hi' }, 'apv_does_not_exist');
    const auto = await propose({ requester: owner(), plannerSource: 'grammar', toolId: 'fake.open', args: { app: 'Notes' }, conversationId: 'conv-g1' });
    const approvalId = auto.kind === 'AUTO_APPROVED' ? auto.approvalId : '';
    const mismatched = await gateRun('fake.open', { app: 'Terminal' }, approvalId);
    h.check('GATE a null, unknown or mismatched approval → REFUSED with 0 provider calls', nullApproval.status === 'REFUSED' && bogus.status === 'REFUSED' && mismatched.status === 'REFUSED' && providerCalls.length === calls0, `${nullApproval.status} ${bogus.status} ${mismatched.status} calls=${providerCalls.length - calls0}`);
    const ok = await gateRun('fake.open', { app: 'Notes' }, approvalId);
    const reused = await gateRun('fake.open', { app: 'Notes' }, approvalId);
    h.check('GATE a valid approval runs exactly once; reuse → REFUSED', ok.status === 'OK' && reused.status === 'REFUSED' && providerCalls.length === calls0 + 1 && providerCalls[providerCalls.length - 1].approvalId === approvalId, `${ok.status} ${reused.status}`);
    const pay = await gateRun('fake.pay', { amount: 5 }, approvalId);
    h.check('GATE PROHIBITED → REFUSED (0 provider calls)', pay.status === 'REFUSED' && providerCalls.length === calls0 + 1, pay.status);
    const d = await propose({ conversationId: 'conv-g2', args: { text: 'this text is far longer than twenty characters' } });
    const r = await broker.confirmById({ tenantId: T, proposalId: d.kind === 'PROPOSED' ? d.proposal.proposalId : '', principal: operator });
    // The 'test' continuation does not call the gate; exercise the minted approval shape by hand: a fresh
    // AUTO approval for schema-invalid args (missing the required field) is refused at validation.
    const autoBad = await broker.propose({ tenantId: T, userId: 'owner', conversationId: 'conv-g3', origin: 'test', toolCall: { toolId: 'fake.open', args: { application: 'Notes' } }, descriptor: tools[4], verdict: effect.classify(tools[4], { toolId: 'fake.open', args: { application: 'Notes' } }), summary: 'Open Notes.', requester: owner(), plannerSource: 'grammar' });
    const invalid = await gateRun('fake.open', { application: 'Notes' }, autoBad.kind === 'AUTO_APPROVED' ? autoBad.approvalId : null);
    h.check('GATE schema-invalid args → REFUSED (0 provider calls)', r.outcome === 'CONFIRMED' && invalid.status === 'REFUSED' && /invalid/i.test(invalid.text) && providerCalls.length === calls0 + 1, `${invalid.status}: ${invalid.text}`);
    const pub = await gateRun('fake.read', {}, null, stranger);
    const priv = await gateRun('fake.private', {}, null, stranger);
    h.check('GATE public READ runs without an approval; private READ without one → REFUSED', pub.status === 'OK' && priv.status === 'REFUSED' && providerCalls.length === calls0 + 2, `${pub.status} ${priv.status}`);
    // Tier escalation: an approval minted for an under-classified call cannot be spent on the real tier.
    const under = await broker.propose({ tenantId: T, userId: 'owner', conversationId: 'conv-g4', origin: 'test', toolCall: { toolId: 'fake.open', args: { app: 'System Settings' } }, descriptor: tools[4], verdict: { tier: 'GREEN', reasons: ['caller under-classified'], reversible: true, externalWrite: false, movesMoney: false, actionClass: 'fake.open' }, summary: 'Open an app.', requester: owner(), plannerSource: 'grammar' });
    const escalated = await gateRun('fake.open', { app: 'System Settings' }, under.kind === 'AUTO_APPROVED' ? under.approvalId : null);
    h.check('GATE the gate recomputes the verdict: a GREEN approval cannot run a RED call (0 provider calls)', under.kind === 'AUTO_APPROVED' && escalated.status === 'REFUSED' && /riskier/i.test(escalated.text) && providerCalls.length === calls0 + 2, `${under.kind} ${escalated.status} ${escalated.text}`);
    // The catalog service, when registered, is the descriptor source.
    let catalogHits = 0;
    C.registerControlService(C.CS_KEYS.catalog, { get: async (_t: string, id: string) => { catalogHits += 1; return tools.find((x) => x.toolId === id) ?? null; }, providerFor: () => provider, list: async () => tools, search: async () => [], invalidate: () => undefined });
    const viaCatalog = await gateRun('fake.read', {}, null);
    h.check('GATE the descriptor comes from CS_KEYS.catalog when registered', viaCatalog.status === 'OK' && catalogHits === 1, `hits ${catalogHits}`);
  }

  // LEDGER (clean flow: one row per transition)
  {
    spine.rateLimiter.reset();
    const d = await propose({ conversationId: 'conv-l1', summary: 'Text Maria at +1 602 555 0134 or maria.lopez@example.com a long note that goes well past the eighty character bound for audit previews.' });
    const id = d.kind === 'PROPOSED' ? d.proposal.proposalId : '';
    await broker.resolveReply({ tenantId: T, userId: 'owner', conversationId: 'conv-l1', utterance: 'go ahead', principal: owner() });
    const rows = getLedgerForTenant(T, 1000).map((r: { requestPayload: string; responsePayload: string }) => ({ req: JSON.parse(r.requestPayload), res: JSON.parse(r.responsePayload) }));
    const mine = rows.filter((r: { req: { proposalId?: string } }) => r.req.proposalId === id).map((r: { req: { kind: string } }) => r.req.kind).sort();
    h.check('LEDGER one row per transition (proposed → confirmed → executed)', JSON.stringify(mine) === JSON.stringify(['control_surface.confirmed', 'control_surface.executed', 'control_surface.proposed']), JSON.stringify(mine));
    h.check('LEDGER verifyTenantChain is valid', verifyTenantChain(T).valid, JSON.stringify(verifyTenantChain(T).brokenAt.slice(0, 3)));
    const cs = rows.filter((r: { req: { kind?: string } }) => String(r.req.kind ?? '').startsWith('control_surface.'));
    const long: string[] = [];
    for (const r of cs) for (const part of [r.req, r.res]) for (const [k, v] of Object.entries(part as Record<string, unknown>)) if (typeof v === 'string' && v.length > 80) long.push(`${k}=${v.length}`);
    h.check(`LEDGER no raw text longer than 80 chars in ${cs.length} control_surface rows`, cs.length > 10 && long.length === 0, long.slice(0, 5).join(', ') || 'none');
    const preview = String(rows.find((r: { req: { proposalId?: string; kind: string } }) => r.req.proposalId === id && r.req.kind === 'control_surface.proposed')?.req.preview ?? '');
    h.check('LEDGER previews are masked (no phone number, no full email)', !preview.includes('555 0134') && !preview.includes('maria.lopez@') && preview.length <= 80, preview);
  }

  // Rate limit, kill switch, spoken prompts
  {
    spine.rateLimiter.reset();
    // No spoken prompt parses as AFFIRM (or CHALLENGE); tricky summaries are sanitized.
    for (const s of ['Yes', 'go ahead and send it', 'Confirm amber river', 'Proceed', 'do it now']) {
      const d = await propose({ conversationId: `conv-s-${s}`, summary: s });
      if (d.kind === 'PROPOSED') {
        if (C.parseReply(d.proposal.summary).kind !== 'NOT_A_REPLY') spoken.push(`UNSANITIZED:${d.proposal.summary}`);
        await broker.cancel({ tenantId: T, proposalId: d.proposal.proposalId, principal: operator });
      }
    }
    for (const s of Object.values(SPOKEN)) spoken.push(typeof s === 'function' ? s('amber river') : s);
    spoken.push(sanitizeSummary('yes'), sanitizeSummary(''));
    const affirmative = spoken.filter((s) => { const k = C.parseReply(s).kind; return k === 'AFFIRM' || k === 'CHALLENGE' || s.startsWith('UNSANITIZED:'); });
    h.check(`BROKER no spoken prompt parses as AFFIRM/CHALLENGE (${spoken.length} prompts)`, spoken.length > 20 && affirmative.length === 0, affirmative.join(' | ') || 'none');

    // The 11th non-READ call in a minute → RATE_LIMITED and the tenant is disarmed.
    clock += 10 * 60_000; spine.rateLimiter.reset();
    const decisions: string[] = [];
    for (let i = 0; i < 11; i += 1) {
      const d = await propose({ conversationId: `conv-rl-${i}`, args: { text: `n${i}` } });
      decisions.push(d.kind === 'REFUSED' ? `REFUSED:${d.reason}` : d.kind);
    }
    h.check('BROKER the 11th non-READ call in a minute → RATE_LIMITED and the tenant is disarmed', decisions.slice(0, 10).every((k) => k === 'PROPOSED') && decisions[10] === 'REFUSED:RATE_LIMITED' && broker.isArmed(T) === false, decisions.join(','));
    const disarmedPropose = await propose({ conversationId: 'conv-dis' });
    h.check('BROKER while disarmed every non-READ proposal is REFUSED', disarmedPropose.kind === 'REFUSED' && disarmedPropose.reason === 'DISARMED', disarmedPropose.kind);
    const refusedArm = broker.setArmed({ tenantId: T, armed: true, principal: stranger, reason: 'test' });
    const ownerArm = broker.setArmed({ tenantId: T, armed: true, principal: owner(), reason: 'test' });
    const foreignArm = broker.setArmed({ tenantId: T, armed: true, principal: { ...owner(), tenantId: 'other' }, reason: 'test' });
    h.check('BROKER arm by an unverified voice → refused; by another tenant\'s owner → refused; by the owner → ok', refusedArm.ok === false && foreignArm.ok === false && ownerArm.ok === true && broker.isArmed(T), `${refusedArm.ok}/${foreignArm.ok}/${ownerArm.ok}`);

    // Disarm by a LOCAL PROCESS: every PENDING cancelled, a running continuation aborted, providers shut down.
    clock += 10 * 60_000; spine.rateLimiter.reset();
    let releaseHang: () => void = () => undefined;
    let sawAbort = false;
    const hang = async (_p: unknown, _a: string, _pr: Principal, ctx?: { signal: AbortSignal }) => {
      ctx?.signal.addEventListener('abort', () => { sawAbort = true; });
      await new Promise<void>((r) => { releaseHang = r; });
      return { spoken: 'finished late', status: 'EXECUTED' as const, verified: true };
    };
    broker.registerContinuation('hang', hang as never);
    const pend = [await propose({ conversationId: 'conv-k1' }), await propose({ conversationId: 'conv-k2' }), await propose({ conversationId: 'conv-k3', origin: 'hang' })];
    const hangId = pend[2].kind === 'PROPOSED' ? pend[2].proposal.proposalId : '';
    const running = broker.confirmById({ tenantId: T, proposalId: hangId, principal: operator });
    await new Promise((r) => setTimeout(r, 20));
    const shutdownsBefore = shutdowns.length;
    const dis = broker.setArmed({ tenantId: T, armed: false, principal: local, reason: 'hotkey' });
    const runResult = await running;
    const hangMidStatus = statusOf(hangId);
    const states = pend.slice(0, 2).map((d) => statusOf(d.kind === 'PROPOSED' ? d.proposal.proposalId : ''));
    h.check('BROKER disarm by a local_process → every PENDING proposal CANCELLED', dis.ok && states.every((s) => s === 'CANCELLED') && !broker.isArmed(T), `${JSON.stringify(states)} armed=${broker.isArmed(T)}`);
    h.check('BROKER disarm calls shutdown() on every provider', shutdowns.length - shutdownsBefore === 2 && shutdowns.slice(-2).sort().join(',') === 'fake,fake2', shutdowns.join(','));
    // A continuation that ignores the abort is still running: the broker never claims it stopped, records no
    // outcome yet (CONFIRMED), and records the REAL outcome once it settles.
    h.check('BROKER disarm aborts the running continuation; one still running is NOT reported stopped (outcome unknown, CONFIRMED)',
      sawAbort && runResult.continuation?.status === 'FAILED' && runResult.spoken === SPOKEN.stopRequestedStillRunning && hangMidStatus === 'CONFIRMED',
      `${sawAbort} ${runResult.continuation?.status} ${hangMidStatus} ${runResult.spoken}`);
    releaseHang();
    let hangLate: string | undefined;
    for (let i = 0; i < 50; i += 1) { hangLate = statusOf(hangId); if (hangLate !== 'CONFIRMED') break; await new Promise((r) => setTimeout(r, 10)); }
    h.check('BROKER a continuation that finishes after the stop request → its real outcome (EXECUTED) is recorded', hangLate === 'EXECUTED', String(hangLate));
    // A cooperative continuation that honours the abort within the grace window: its own result is recorded.
    broker.setArmed({ tenantId: T, armed: true, principal: operator, reason: 'test' });
    let coopStarted = false;
    broker.registerContinuation('coop', (async (_p: unknown, _a: string, _pr: Principal, ctx?: { signal: AbortSignal }) => {
      coopStarted = true;
      await new Promise<void>((r) => { if (ctx?.signal.aborted) r(); else ctx?.signal.addEventListener('abort', () => r(), { once: true }); });
      await new Promise((r) => setTimeout(r, 5));
      return { spoken: 'Stopped before anything changed.', status: 'FAILED' as const, verified: false };
    }) as never);
    const coop = await propose({ conversationId: 'conv-k4', origin: 'coop' });
    const coopId = coop.kind === 'PROPOSED' ? coop.proposal.proposalId : '';
    const coopRun = broker.confirmById({ tenantId: T, proposalId: coopId, principal: operator });
    for (let i = 0; i < 50 && !coopStarted; i += 1) await new Promise((r) => setTimeout(r, 5));
    broker.setArmed({ tenantId: T, armed: false, principal: local, reason: 'hotkey' });
    const coopResult = await coopRun;
    h.check('BROKER a continuation that honours the abort → its own "stopped" result, recorded FAILED', coopResult.spoken === 'Stopped before anything changed.' && statusOf(coopId) === 'FAILED', `${coopResult.spoken} ${statusOf(coopId)}`);
    broker.setArmed({ tenantId: T, armed: true, principal: operator, reason: 'test' });
  }

  // ═══ ROUTES ═════════════════════════════════════════════════════════════════════════════════════════
  {
    const { default: express } = await import('../../server/node_modules/express/index.js') as unknown as { default: any };
    const { createControlSurfaceRouter } = await import('../../server/src/routes/control-surface.js');
    const NONCE = env.SOLOMON_DESKTOP_CONTROL_NONCE as string;
    const app = express();
    app.use(express.json());
    app.use((req: any, res: any, next: any) => { const t = String(req.headers['x-test-tenant'] ?? ''); if (t) res.locals.authSession = { account: { id: 'owner', role: 'ROOT', defaultTenantId: t } }; next(); });
    app.use('/api/control', createControlSurfaceRouter({ heartbeatMs: 60 }));
    const server = await new Promise<any>((r) => { const s = app.listen(0, '127.0.0.1', () => r(s)); });
    const port = server.address().port;
    const call = async (method: string, path: string, headers: Record<string, string> = {}, body?: unknown) => {
      const r = await fetch(`http://127.0.0.1:${port}/api/control${path}`, { method, headers: { 'content-type': 'application/json', ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
      let json: any = null; try { json = await r.json(); } catch { json = null; }
      return { status: r.status, body: json };
    };
    const sse = (tenant: string, headers: Record<string, string> = {}) => {
      const chunks: string[] = [];
      const request = http.request({ host: '127.0.0.1', port, path: '/api/control/events', method: 'GET', headers: { 'x-test-tenant': tenant, ...headers } }, (res) => { res.setEncoding('utf8'); res.on('data', (c: string) => chunks.push(c)); });
      request.on('error', () => undefined);
      request.end();
      return { text: () => chunks.join(''), close: () => request.destroy() };
    };
    try {
      clock += 10 * 60_000; spine.rateLimiter.reset();
      const primaryStream = sse(T, { 'x-solomon-desktop-nonce': NONCE });
      const otherStream = sse('other', { 'x-solomon-desktop-nonce': NONCE });
      const localStream = sse(T);
      await new Promise((r) => setTimeout(r, 150));
      const d = await propose({ toolId: 'fake.wipe', args: { path: '/tmp/route' }, conversationId: 'conv-r1' });
      const pid = d.kind === 'PROPOSED' ? d.proposal.proposalId : '';
      await new Promise((r) => setTimeout(r, 200));
      const pText = primaryStream.text();
      const oText = otherStream.text();
      const lText = localStream.text();
      h.check('ROUTES SSE delivers the tenant its own proposal events, with a heartbeat', pText.includes('event: proposal.created') && pText.includes(pid) && pText.includes(': heartbeat'), pText.slice(0, 120).replace(/\n/g, '\\n'));
      h.check('ROUTES SSE never crosses tenants', !oText.includes(pid) && !oText.includes('proposal.created') && oText.includes('event: snapshot'), oText.slice(0, 120).replace(/\n/g, '\\n'));
      h.check('ROUTES a non-operator SSE viewer never sees the challenge words', lText.includes(pid) && !lText.includes(String(d.kind === 'PROPOSED' ? d.proposal.challenge : 'x')), '');
      primaryStream.close(); otherStream.close(); localStream.close();

      const noNonce = await call('POST', `/proposals/${pid}/confirm`, { 'x-test-tenant': T }, { typedChallenge: d.kind === 'PROPOSED' ? d.proposal.challenge : '' });
      h.check('ROUTES confirm without the nonce → 403', noNonce.status === 403 && noNonce.body?.error === 'operator_principal_required', `status ${noNonce.status}`);
      const listLocal = await call('GET', '/proposals', { 'x-test-tenant': T });
      const listOp = await call('GET', '/proposals', { 'x-test-tenant': T, 'x-solomon-desktop-nonce': NONCE });
      const lp = (listLocal.body?.data?.proposals ?? []).find((p: any) => p.proposalId === pid);
      const op = (listOp.body?.data?.proposals ?? []).find((p: any) => p.proposalId === pid);
      h.check('ROUTES GET proposals: the operator sees the card, a local process a redacted stub', !!op && op.challenge && lp && lp.redacted === true && lp.challenge === undefined, `${JSON.stringify(lp)}`);
      h.check("ROUTES the redacted stub never reveals the owner's conversationId (a local process cannot aim a proposal at it)", !!lp && !('conversationId' in lp) && !!op && op.conversationId === 'conv-r1', `${JSON.stringify(lp)}`);
      const probeLocal = await call('GET', '/proposals?conversationId=conv-guess', { 'x-test-tenant': T });
      const probeOp = await call('GET', '/proposals?conversationId=conv-guess', { 'x-test-tenant': T, 'x-solomon-desktop-nonce': NONCE });
      h.check('ROUTES the conversationId filter is operator-only (no oracle for a local process)', (probeLocal.body?.data?.proposals ?? []).some((p: any) => p.proposalId === pid) && (probeOp.body?.data?.proposals ?? []).length === 0, `local=${(probeLocal.body?.data?.proposals ?? []).length} op=${(probeOp.body?.data?.proposals ?? []).length}`);
      const withNonce = await call('POST', `/proposals/${pid}/confirm`, { 'x-test-tenant': T, 'x-solomon-desktop-nonce': NONCE }, { typedChallenge: d.kind === 'PROPOSED' ? d.proposal.challenge : '' });
      h.check('ROUTES confirm with the nonce + typed challenge → 200 CONFIRMED', withNonce.status === 200 && withNonce.body?.data?.outcome === 'CONFIRMED', `status ${withNonce.status} ${withNonce.body?.data?.outcome}`);
      const other = await call('POST', `/proposals/${pid}/confirm`, { 'x-test-tenant': 'other', 'x-solomon-desktop-nonce': NONCE }, {});
      h.check("ROUTES another tenant cannot touch this tenant's proposal", other.status === 404, `status ${other.status}`);
      const d2 = await propose({ conversationId: 'conv-r2' });
      const cancel = await call('POST', `/proposals/${d2.kind === 'PROPOSED' ? d2.proposal.proposalId : ''}/cancel`, { 'x-test-tenant': T });
      h.check('ROUTES cancel is open (no nonce) → 200', cancel.status === 200 && cancel.body?.data?.cancelled === true, `status ${cancel.status}`);
      const disarm = await call('POST', '/disarm', {}, { reason: 'panic button' });
      h.check('ROUTES disarm is open to a local caller with no session → armed=false', disarm.status === 200 && disarm.body?.data?.armed === false && !broker.isArmed(T), `status ${disarm.status}`);
      const armNo = await call('POST', '/arm', { 'x-test-tenant': T });
      const armYes = await call('POST', '/arm', { 'x-test-tenant': T, 'x-solomon-desktop-nonce': NONCE });
      h.check('ROUTES arm needs operator_typed (403 without the nonce, 200 with it)', armNo.status === 403 && armYes.status === 200 && broker.isArmed(T), `${armNo.status}/${armYes.status}`);
      const status = await call('GET', '/status', { 'x-test-tenant': T, 'x-solomon-desktop-nonce': NONCE });
      h.check('ROUTES status reports armed, contract and the caller principal', status.status === 200 && status.body?.data?.contract === 'cs-v2' && status.body?.data?.principal?.kind === 'operator_typed', JSON.stringify(status.body?.data));
      C.resetControlSurfaceForTests();
      const down = await call('GET', '/status', { 'x-test-tenant': T });
      h.check('ROUTES no registered authority → 503 fail-closed', down.status === 503, `status ${down.status}`);
    } finally {
      await new Promise<void>((r) => server.close(() => r()));
    }
  }

  // Boot expiry: a fresh registration marks leftover PENDING rows EXPIRED.
  {
    clock += 10 * 60_000;
    C.resetControlSurfaceForTests();
    const s1 = registerAuthoritySpine({ now: () => clock, env, startTimers: false, autonomy, bootExpiry: false });
    s1.rateLimiter.reset();
    const d = await s1.broker.propose({ tenantId: T, userId: 'owner', conversationId: 'conv-boot', origin: 'test', toolCall: { toolId: 'fake.write', args: { text: 'x' } }, descriptor: tools[0], verdict: s1.effect.classify(tools[0], { toolId: 'fake.write', args: { text: 'x' } }), summary: 'Write x.', requester: operator, plannerSource: 'ui' });
    s1.stop();
    const s2 = registerAuthoritySpine({ now: () => clock, env, startTimers: false, autonomy });
    const after = d.kind === 'PROPOSED' ? s2.store.getProposal(T, d.proposal.proposalId)?.status : 'n/a';
    h.check('BOOT a PENDING proposal does not survive a restart (EXPIRED at boot)', d.kind === 'PROPOSED' && after === 'EXPIRED' && (s2.boot?.expiredProposals ?? 0) >= 1, `${d.kind} → ${after}`);
    s2.stop();
  }

  spine.stop();
  h.finish();
  process.exit(0);
}

main().catch((e) => { console.error(e); process.exit(1); });
