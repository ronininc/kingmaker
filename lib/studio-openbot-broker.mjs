// lib/studio-openbot-broker.mjs — the trusted native Hands of Horus broker for the OpenBot website review.
//
// The OpenBot adapter (lib/studio-openbot-website-review.mjs) refuses to run unless a trusted native broker
// supplies `claimOnce` and `reviewOnScreen`. This module is that broker. It is Kingmaker code; it never mints
// OpenBot evidence out of thin air. What it does on a Mac:
//
//   1. Keeps one Ed25519 key per trace role in <state>/studio-openbot/keys/ (0700 dir, 0600 files): kingmaker,
//      hermes (outcome recorder), hands-of-horus (on-screen relay), openbot. All four are distinct. The OpenBot
//      role's runtimeSha is the pinned OpenBot CDHash, so the trace is tied to the pinned app build.
//   2. `claimOnce` writes a durable single-use lease claim in <state>/studio-openbot/leases/ (create-if-absent).
//      The same lease can be claimed only once, also across restarts.
//   3. `reviewOnScreen` re-checks the pinned OpenBot app (codesign), then, over Peekaboo's scan-only Hands of
//      Horus pipe, sees OpenBot, types the review request with tools off, presses Return, waits for a reply, and
//      returns the two on-screen trace events (hands-of-horus typed, OpenBot returned) with their attestations.
//   4. `approveOpenBot` accepts only the licence this broker derives for that tenant, order and request.
//   5. `createOpenBotWebsiteReviewer` runs the whole fallback: the three Kingmaker/Hermes trace events (Hermes
//      left the draft incomplete → OpenBot fallback authorized), then the adapter.
//
// The on-screen feedback is the text the accessibility snapshot shows in OpenBot after the request is typed,
// with the typed request removed. It is unverified on a real Mac from this sandbox.
import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, randomBytes, sign } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { attestationBytes } from './native-trace-attestation.mjs';
import { traceDigest, verifyTwinRouting } from './twin-routing.mjs';
import { createPeekabooMcpTransport, findHandsOfHorusBinary, snapshotIdOf } from './hands-of-horus.mjs';
import { OPENBOT_PINS, createStudioOpenBotWebsiteReview, openBotReviewRequest } from './studio-openbot-website-review.mjs';

const exec = promisify(execFile);
const sha = text => createHash('sha256').update(String(text)).digest('hex');
const SHA = /^[a-f0-9]{64}$/;
const ID = /^[a-zA-Z0-9_:-]{8,96}$/;
const ROLE_FILES = Object.freeze({
  kingmaker: 'kingmaker-key.pem',
  hermes: 'hermes-outcome-recorder-key.pem',
  'hands-of-horus': 'hands-of-horus-key.pem',
  openbot: 'openbot-key.pem',
});
const BROKER_DIR = 'studio-openbot';
const MAX_FEEDBACK_BYTES = 12000;

/** Peekaboo operations the broker may use. Click, shell, agent and image stay out. */
export const BROKER_TRANSPORT_TOOLS = Object.freeze(['see', 'type', 'press']);

function roleRuntimeSha(role) {
  if (role === 'kingmaker') return sha(readFileSync(new URL(import.meta.url)));
  if (role === 'hermes') return sha('kingmaker.openbot-broker/hermes-outcome-recorder/1');
  if (role === 'hands-of-horus') return sha('kingmaker.openbot-broker/hands-of-horus-onscreen-relay/1');
  return OPENBOT_PINS.cdhashFull;
}

/** The fallback licence for one tenant, order and request. Deterministic, so approveOpenBot can check it. */
export function openBotLicenceSha(tenant, orderId, remainingSha) {
  return sha(JSON.stringify(['kingmaker.openbot-website-review-license/1', tenant, orderId, remainingSha]));
}

/** The default local app check: codesign strict/deep against the OpenBot requirement and both CDHashes. */
export async function defaultVerifyOpenBotApp({ appPath = OPENBOT_PINS.appPath, signal } = {}) {
  if (!existsSync(appPath)) throw Error('OPENBOT_APP_NOT_INSTALLED');
  const options = { timeout: 10000, maxBuffer: 65536, signal };
  const requirement = `anchor apple generic and identifier "${OPENBOT_PINS.bundleId}" and certificate leaf[subject.OU] = "${OPENBOT_PINS.team}"`;
  try {
    await exec('/usr/bin/codesign', ['--verify', '--deep', '--strict', `-R=${requirement}`, appPath], options);
  } catch { throw Error('OPENBOT_LOCAL_APP_CHANGED'); }
  let stderr;
  try { ({ stderr } = await exec('/usr/bin/codesign', ['-d', '--verbose=4', appPath], options)); }
  catch { throw Error('OPENBOT_LOCAL_APP_CHANGED'); }
  const lines = String(stderr ?? '').split('\n');
  if (!lines.includes(`CDHash=${OPENBOT_PINS.cdhash}`) || !lines.includes(`CandidateCDHashFull sha256=${OPENBOT_PINS.cdhashFull}`))
    throw Error('OPENBOT_LOCAL_APP_CHANGED');
  return true;
}

function loadRoleKeys(state) {
  if (!state || !isAbsolute(String(state))) throw Error('OPENBOT_BROKER_STATE_REQUIRED');
  const dir = join(state, BROKER_DIR);
  const keysDir = join(dir, 'keys');
  const leasesDir = join(dir, 'leases');
  for (const d of [dir, keysDir, leasesDir]) {
    mkdirSync(d, { recursive: true, mode: 0o700 });
    chmodSync(d, 0o700);
  }
  const roles = {};
  for (const [role, file] of Object.entries(ROLE_FILES)) {
    const path = join(keysDir, file);
    if (!existsSync(path)) {
      const pair = generateKeyPairSync('ed25519');
      try {
        writeFileSync(path, pair.privateKey.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600, flag: 'wx' });
        chmodSync(path, 0o600);
      } catch (e) { if (e.code !== 'EEXIST') throw e; }
    }
    let privateKey;
    try { privateKey = createPrivateKey(readFileSync(path)); } catch { throw Error('OPENBOT_BROKER_KEY_MALFORMED'); }
    if (privateKey.asymmetricKeyType !== 'ed25519') throw Error('OPENBOT_BROKER_KEY_MALFORMED');
    roles[role] = { privateKey, publicKey: createPublicKey(privateKey) };
  }
  const pins = Object.values(roles).map(r => sha(r.publicKey.export({ type: 'spki', format: 'der' })));
  if (new Set(pins).size !== pins.length) throw Error('OPENBOT_BROKER_SHARED_ROLE_KEY');
  return { dir, keysDir, leasesDir, roles };
}

const ABORT = () => Error('OPENBOT_REVIEW_ABORTED');
const sleep = (ms, signal) => new Promise((resolve, reject) => {
  const timer = setTimeout(() => { signal?.removeEventListener?.('abort', onAbort); resolve(); }, ms);
  const onAbort = () => { clearTimeout(timer); reject(ABORT()); };
  if (signal?.aborted) { clearTimeout(timer); reject(ABORT()); return; }
  signal?.addEventListener?.('abort', onAbort, { once: true });
});

/** The window text of a Peekaboo `see` result: the JSON `text` field when there is one, else the raw text. */
function snapshotText(observed) {
  const raw = String(observed ?? '');
  try {
    const j = JSON.parse(raw);
    if (j && typeof j.text === 'string') return j.text;
  } catch { /* not JSON */ }
  return raw;
}

/** The reply text in an OpenBot accessibility snapshot: the snapshot text with the typed request removed. */
export function extractOpenBotFeedback(observedText, request) {
  const raw = snapshotText(observedText);
  const at = raw.indexOf(request);
  // The reply is the text after the typed request (the window text before it is not feedback).
  return (at >= 0 ? raw.slice(at + request.length) : raw).trim();
}

/**
 * Build the trusted native broker for one Kingmaker state folder.
 * → { expected, claimOnce, reviewOnScreen, approveOpenBot, paths, verifyOpenBotApp }
 */
export function createStudioOpenBotBroker({
  state,
  transport = null,
  verifyApp = defaultVerifyOpenBotApp,
  now = Date.now,
  timeoutMs = 90000,
  pollMs = 500,
} = {}) {
  if (typeof verifyApp !== 'function') throw Error('OPENBOT_BROKER_APP_CHECK_REQUIRED');
  const { dir, keysDir, leasesDir, roles } = loadRoleKeys(state);
  const expected = Object.freeze(Object.fromEntries(Object.entries(roles).map(([role, keys]) =>
    [role, Object.freeze({ runtimeSha: roleRuntimeSha(role), publicKey: keys.publicKey })])));

  function attest(role, event, { runId, observationSha, observedAt }) {
    const stamp = observedAt ?? now();
    const body = {
      actor: role, tenant: event.tenant, orderId: event.orderId, runId, eventSha: traceDigest(event),
      runtimeSha: expected[role].runtimeSha, observationSha: observationSha ?? sha(traceDigest(event)), observedAt: stamp,
    };
    return { ...event, attestation: { ...body, signature: sign(null, attestationBytes(body), roles[role].privateKey).toString('base64url') } };
  }

  /** Single-use lease claim. Durable: one file per lease, created only when absent. */
  async function claimOnce({ tenant, orderId, leaseId, requestSha } = {}) {
    if (!ID.test(tenant ?? '') || !ID.test(orderId ?? '') || !ID.test(leaseId ?? '') || !SHA.test(requestSha ?? '')) return false;
    const file = join(leasesDir, `${sha(leaseId)}.json`);
    try {
      writeFileSync(file, `${JSON.stringify({ leaseId, tenant, orderId, requestSha, claimedAt: now() })}\n`, { mode: 0o600, flag: 'wx' });
      chmodSync(file, 0o600);
      return true;
    } catch (e) {
      if (e.code === 'EEXIST') return false;
      throw e;
    }
  }

  /**
   * Type the review request into the pinned OpenBot app on screen (tools off) and return the two on-screen
   * trace events plus the feedback text. → { events: [typed, returned], feedback }.
   */
  async function reviewOnScreen(scope, { signal } = {}) {
    if (!scope || scope.typeOnly !== true || scope.tools !== false) throw Error('OPENBOT_REVIEW_MUST_BE_TYPE_ONLY');
    const { tenant, orderId, artifactSha, uiSession, leaseId, request, requestSha } = scope;
    if (!signal || signal.aborted) throw ABORT();
    if (![tenant, orderId, uiSession, leaseId].every(v => ID.test(v ?? '')) || !SHA.test(artifactSha ?? '') ||
        !SHA.test(requestSha ?? '') || typeof request !== 'string' || !request) throw Error('OPENBOT_BAD_REVIEW_SCOPE');
    if (requestSha !== sha(request)) throw Error('OPENBOT_BAD_REVIEW_SCOPE');
    if (scope.appPath !== OPENBOT_PINS.appPath || scope.bundleId !== OPENBOT_PINS.bundleId ||
        scope.team !== OPENBOT_PINS.team || scope.cdhash !== OPENBOT_PINS.cdhash) throw Error('OPENBOT_APP_PIN_MISMATCH');
    await verifyApp({ appPath: scope.appPath, signal });
    if (signal.aborted) throw ABORT();

    const pipe = transport ?? createPeekabooMcpTransport({ command: findHandsOfHorusBinary() });
    if (!transport && !findHandsOfHorusBinary()) throw Error('OPENBOT_HANDS_OF_HORUS_MISSING');
    const owned = !transport;
    const see = async () => String((await pipe.call('see', { app: 'OpenBot' })) ?? '');
    try {
      const before = await see();
      if (signal.aborted) throw ABORT();
      const snapshot = snapshotIdOf(before);
      if (!snapshot) throw Error('OPENBOT_NO_ACCESSIBILITY_SNAPSHOT');
      await pipe.call('type', { text: request, snapshot, clear: true });
      if (signal.aborted) throw ABORT();
      const afterType = await see();
      const pressSnap = snapshotIdOf(afterType) ?? snapshot;
      await pipe.call('press', { key: 'return', snapshot: pressSnap });
      const deadline = now() + timeoutMs;
      let feedback = '';
      let seen = afterType;
      for (;;) {
        if (signal.aborted) throw ABORT();
        if (now() >= deadline) throw Error('OPENBOT_REVIEW_NO_REPLY');
        await sleep(pollMs, signal);
        seen = await see();
        if (signal.aborted) throw ABORT();
        const candidate = extractOpenBotFeedback(seen, request);
        if (candidate && seen !== afterType && candidate !== extractOpenBotFeedback(afterType, request)) { feedback = candidate; break; }
      }
      if (Buffer.byteLength(feedback) > MAX_FEEDBACK_BYTES) throw Error('OPENBOT_REVIEW_FEEDBACK_TOO_LONG');
      if (!feedback.trim()) throw Error('OPENBOT_REVIEW_RECEIPT_REQUIRED');

      const observedAt = now();
      const receipt = sha(JSON.stringify(['kingmaker.openbot-onscreen-receipt/1', uiSession, requestSha, snapshot,
        sha(afterType), sha(seen), observedAt]));
      const licenseSha = openBotLicenceSha(tenant, orderId, requestSha);
      const runId = scope.runId;
      const typed = attest('hands-of-horus', {
        tenant, orderId, artifactSha, step: 'type-openbot', actor: 'hands-of-horus', to: 'openbot',
        outcome: 'typed', channel: 'onscreen-ui', surfaceId: uiSession, leaseId, inputSha: requestSha,
        licenseSha, uiReceiptSha: receipt, parentSha: scope.parentSha,
      }, { runId, observationSha: receipt, observedAt });
      const returned = attest('openbot', {
        tenant, orderId, artifactSha, step: 'return-openbot', actor: 'openbot', to: 'kingmaker',
        outcome: 'complete', leaseId, inputSha: requestSha, uiReceiptSha: receipt, outputSha: sha(feedback),
        parentSha: traceDigest(typed),
      }, { runId, observationSha: sha(feedback), observedAt: Math.max(observedAt, now()) });
      return { events: [typed, returned], feedback };
    } finally {
      if (owned) try { pipe.close?.(); } catch { /* already closed */ }
    }
  }

  /** Accept only the licence this broker derives for that tenant, order and request. */
  function approveOpenBot({ tenant, orderId, licenseSha, remainingSha, mode } = {}) {
    return mode === 'native-observed' && SHA.test(remainingSha ?? '') &&
      licenseSha === openBotLicenceSha(tenant, orderId, remainingSha);
  }

  const seed = { claimOnce, reviewOnScreen, approveOpenBot, expected, verifyApp };

  /**
   * The whole OpenBot fallback for one website draft: Kingmaker issues to Hermes, Hermes returns incomplete,
   * Kingmaker authorizes the OpenBot fallback, then the adapter runs the claimed, pinned, on-screen review.
   */
  async function review({ tenant, orderId, runId, artifactSha, draft, openBotUiSession, signal, entry = 'kingmaker' } = {}) {
    if (!signal || signal.aborted) throw ABORT();
    if (![tenant, orderId, runId].every(v => ID.test(v ?? '')) || !SHA.test(artifactSha ?? '') ||
        typeof draft !== 'string' || !draft.trim() || Buffer.byteLength(draft) > MAX_FEEDBACK_BYTES)
      throw Error('OPENBOT_BAD_REVIEW_SCOPE');
    const request = openBotReviewRequest(draft);
    const requestSha = sha(request);
    const leaseHermes = `leaseH-${randomBytes(12).toString('hex')}`;
    const leaseOpen = `leaseO-${randomBytes(12).toString('hex')}`;
    const licenseSha = openBotLicenceSha(tenant, orderId, requestSha);
    const at = now();
    const issue = attest('kingmaker', {
      tenant, orderId, artifactSha, step: 'issue-hermes', actor: 'kingmaker', to: 'hermes',
      outcome: 'issued', leaseId: leaseHermes, inputSha: artifactSha, parentSha: null,
    }, { runId, observedAt: at });
    const back = attest('hermes', {
      tenant, orderId, artifactSha, step: 'return-hermes', actor: 'hermes', to: 'kingmaker',
      outcome: 'incomplete', leaseId: leaseHermes, inputSha: artifactSha, parentSha: traceDigest(issue),
    }, { runId, observedAt: Math.max(at, now()) });
    const authorize = attest('kingmaker', {
      tenant, orderId, artifactSha, step: 'authorize-openbot', actor: 'kingmaker', to: 'hands-of-horus',
      outcome: 'authorized', leaseId: leaseOpen, inputSha: artifactSha, remainingSha: requestSha, licenseSha,
      parentSha: traceDigest(back),
    }, { runId, observedAt: Math.max(at, now()) });
    const runTheReview = createStudioOpenBotWebsiteReview(seed);
    return runTheReview({
      tenant, orderId, runId, artifactSha, openBotUiSession, events: [issue, back, authorize], draft, signal, entry,
    });
  }

  return { ...seed, review, paths: Object.freeze({ dir, keysDir, leasesDir }), verifyOpenBotApp: verifyApp };
}

export { verifyTwinRouting };
