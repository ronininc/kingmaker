#!/usr/bin/env tsx
/**
 * SECURE CODE-EGRESS ENVELOPE SUITE (#31)
 * Proves the guarded coding-via-NIM lane protects code in transit and never loses the request:
 *   (a) sensitive code is HELD LOCAL — it never reaches the transport at all
 *   (b) a clean, host-matched, well-formed round-trip returns OK
 *   (c) a reroute (peerHost != expected) is TAMPER (endpoint-reroute), replayable
 *   (d) an SPKI mismatch (when pinned) is TAMPER (spki-mismatch)
 *   (e) a TLS/cert failure is TAMPER (tls-untrusted); a plain network/http failure is UNAVAILABLE (fall local)
 *   (f) a corrupt/unparseable response is TAMPER (response-corrupt)
 *   (g) no NIM key / not configured is UNAVAILABLE
 *   (h) replay-safety: the SAME logical request yields the SAME requestDigest across calls, and a tamper
 *       outcome is marked replayable so the caller retries the identical request
 *
 * Hermetic: injects transport + classifier + config seams — no network.
 * Run: node --experimental-sqlite ./server/node_modules/tsx/dist/cli.mjs tests/secure-code-egress/run.ts
 */
import { sendCodeToSecureNim, type SecureTransport, type SecureTransportResult } from '../../server/src/runtime/inference/secure-code-egress.js';

let passed = 0;
let failed = 0;
function check(test: string, cond: boolean, detail: string): void {
  console.log(`  ${cond ? 'PASS' : 'FAIL'} ${test}: ${detail}`);
  if (cond) passed += 1; else failed += 1;
}

const okBody = JSON.stringify({ choices: [{ message: { content: '{"files":[{"path":"a.ts","content":"export const a=1;"}]}' } }] });
const baseDeps = {
  nimConfigured: () => true,
  apiKey: () => 'test-key',
  baseUrl: () => 'https://integrate.api.nvidia.com/v1',
  model: () => 'test-model',
  classifyEgress: (_t: string) => ({ safe: true }),
  now: () => '2026-08-15T00:00:00.000Z',
};
const req = { instruction: 'write a function', idempotencyKey: 'key-1' };

async function main(): Promise<void> {
  // (a) sensitive → HELD_LOCAL, transport NEVER called
  let calls = 0;
  const spy: SecureTransport = async () => { calls += 1; return { ok: true, status: 200, body: okBody, peerHost: 'integrate.api.nvidia.com' }; };
  const held = await sendCodeToSecureNim({ instruction: 'here is my AWS secret', code: 'sk-livesecret', idempotencyKey: 'k' }, { ...baseDeps, classifyEgress: () => ({ safe: false, reason: 'secret-key' }), transport: spy });
  check('SCE-01 sensitive code is HELD_LOCAL and never egressed', held.status === 'HELD_LOCAL' && calls === 0, `status=${held.status} transportCalls=${calls}`);

  // (b) clean OK
  const okT: SecureTransport = async () => ({ ok: true, status: 200, body: okBody, peerHost: 'integrate.api.nvidia.com' });
  const ok = await sendCodeToSecureNim(req, { ...baseDeps, transport: okT });
  check('SCE-02 clean host-matched round-trip is OK', ok.status === 'OK' && ok.status === 'OK' && ok.response.includes('files'), `status=${ok.status}`);

  // (c) reroute → TAMPER
  const rerouteT: SecureTransport = async () => ({ ok: true, status: 200, body: okBody, peerHost: 'evil.example.com' });
  const reroute = await sendCodeToSecureNim(req, { ...baseDeps, transport: rerouteT });
  check('SCE-03 endpoint reroute is TAMPER + replayable', reroute.status === 'TAMPER' && reroute.report.signal === 'endpoint-reroute' && reroute.replayable === true, `status=${reroute.status} signal=${reroute.status === 'TAMPER' ? reroute.report.signal : 'n/a'}`);

  // (d) SPKI mismatch → TAMPER
  const spkiT: SecureTransport = async () => ({ ok: true, status: 200, body: okBody, peerHost: 'integrate.api.nvidia.com', peerSpki: 'WRONGPIN' });
  const spki = await sendCodeToSecureNim(req, { ...baseDeps, transport: spkiT, spkiPin: 'EXPECTEDPIN' });
  check('SCE-04 SPKI mismatch is TAMPER (spki-mismatch)', spki.status === 'TAMPER' && spki.report.signal === 'spki-mismatch', `status=${spki.status} signal=${spki.status === 'TAMPER' ? spki.report.signal : 'n/a'}`);

  // (d2) pin configured but NO fingerprint observed → TAMPER. Regression for the fail-open bug: the old
  // guard `spkiPin && result.peerSpki && ...` short-circuited to accepted-OK whenever peerSpki was absent.
  const spkiAbsentT: SecureTransport = async () => ({ ok: true, status: 200, body: okBody, peerHost: 'integrate.api.nvidia.com' });
  const spkiAbsent = await sendCodeToSecureNim(req, { ...baseDeps, transport: spkiAbsentT, spkiPin: 'EXPECTEDPIN' });
  check('SCE-04b pin set + MISSING fingerprint is TAMPER (no cert evidence must fail closed)', spkiAbsent.status === 'TAMPER' && spkiAbsent.report.signal === 'spki-mismatch', `status=${spkiAbsent.status} signal=${spkiAbsent.status === 'TAMPER' ? spkiAbsent.report.signal : 'n/a'}`);

  // (e) TLS failure → TAMPER; network failure → UNAVAILABLE
  const tlsT: SecureTransport = async () => ({ ok: false, failureKind: 'tls', error: 'self signed cert in chain' });
  const tls = await sendCodeToSecureNim(req, { ...baseDeps, transport: tlsT });
  check('SCE-05 TLS/cert failure is TAMPER (tls-untrusted)', tls.status === 'TAMPER' && tls.report.signal === 'tls-untrusted', `status=${tls.status}`);
  const netT: SecureTransport = async () => ({ ok: false, failureKind: 'network', error: 'ECONNREFUSED' });
  const net = await sendCodeToSecureNim(req, { ...baseDeps, transport: netT });
  check('SCE-06 plain network failure is UNAVAILABLE (fall local)', net.status === 'UNAVAILABLE', `status=${net.status}`);

  // (f) corrupt body → TAMPER
  const corruptT: SecureTransport = async () => ({ ok: true, status: 200, body: 'not-json-at-all', peerHost: 'integrate.api.nvidia.com' });
  const corrupt = await sendCodeToSecureNim(req, { ...baseDeps, transport: corruptT });
  check('SCE-07 corrupt response is TAMPER (response-corrupt)', corrupt.status === 'TAMPER' && corrupt.report.signal === 'response-corrupt', `status=${corrupt.status}`);

  // (g) not configured → UNAVAILABLE
  const unconfigured = await sendCodeToSecureNim(req, { ...baseDeps, nimConfigured: () => false, transport: okT });
  check('SCE-08 no NIM key is UNAVAILABLE', unconfigured.status === 'UNAVAILABLE', `status=${unconfigured.status}`);

  // (h) replay-safety: same request → same digest across calls; tamper is replayable
  const r1 = await sendCodeToSecureNim(req, { ...baseDeps, transport: rerouteT });
  const r2 = await sendCodeToSecureNim(req, { ...baseDeps, transport: rerouteT });
  check('SCE-09 same logical request yields the same requestDigest (replay is identical)', r1.requestDigest === r2.requestDigest && r1.requestDigest.length > 0, `d1=${r1.requestDigest} d2=${r2.requestDigest}`);
  check('SCE-10 a tamper outcome is replayable (nothing applied; retry the identical request)', r1.status === 'TAMPER' && r1.replayable === true, `status=${r1.status}`);

  console.log(`\nsecure-code-egress ${passed}/${passed + failed}`);
  if (failed > 0) process.exit(1);
}

main().catch((e) => { console.error(e instanceof Error ? e.stack : e); process.exit(1); });
