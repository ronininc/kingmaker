// Incoming community learning (lib/fleet-transport.mjs, lib/sharing.mjs): a signed collective bundle is
// verified, trialed on the owner's own records, and only preference kinds the owner already holds are adopted.
// Hermetic: generated test keys, fake fetch, temp state folders.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  LEARNING_BUNDLE_DOMAIN, adoptLearningBundle, createFleetLearningBundleChallenge, fleetTransport,
  trialLearningBundle, validLearningArtifacts,
} from '../lib/fleet-transport.mjs';
import { dailyCommunity, openSharing, FLEET_DISCLOSURE_DIGEST, BOX_WORDING_VERSION } from '../lib/sharing.mjs';
import { canonicalJson } from '../vendor/fleet/fleet-packet.mjs';

const sha = text => createHash('sha256').update(text).digest('hex');
const INSTALL = 'fi_' + 'a'.repeat(32);
const KEY = generateKeyPairSync('ed25519');
const PUB = KEY.publicKey.export({ type: 'spki', format: 'pem' });
const OTHER = generateKeyPairSync('ed25519');
const PREF_ARTIFACT = { kind: 'preference_stats', prefs: [
  { pref: 'price_first', polarity: 'always', n: 5 },
  { pref: 'tone_warm', polarity: 'always', n: 3 },
] };
const SKILL_ARTIFACT = { kind: 'skill_package', skillId: 'file-review', category: 'codegen',
  requires: ['codegen'], steps: [{ op: 'read', engine: 'codegen', slot: 'file' }],
  scorecard: { runs: 3, window: 5, cleanStreak: 1, consistency: 0.5, meanScore: 0.8, graduated: false } };
const ARTIFACTS = [PREF_ARTIFACT, SKILL_ARTIFACT];
const LOCAL_PREFS = [{ statement: 'Always give me the price first? No, price first please.', polarity: 'always' }];

const bundleEnvelope = ({ nonce, priv = KEY.privateKey, artifacts = ARTIFACTS, issuedAt = Date.now(), tamper = null }) => {
  const doc = { schema: LEARNING_BUNDLE_DOMAIN, installationId: INSTALL, nonce, issuedAt, expiresAt: issuedAt + 60000,
    bundleHash: sha(canonicalJson(artifacts)), artifacts };
  const signature = sign(null, Buffer.from(LEARNING_BUNDLE_DOMAIN + ':' + canonicalJson(doc)), priv).toString('base64');
  const signed = { doc, signature };
  return tamper ? tamper(signed) : signed;
};

const stateFixture = t => {
  const state = mkdtempSync(join(tmpdir(), 'km-learning-receive-'));
  t.after(() => rmSync(state, { recursive: true, force: true }));
  return state;
};

/** Fake fleet host: challenge, enrollment status, and the signed learning bundle. */
function host({ state, artifacts = ARTIFACTS, status = 200, tamper = null, priv = KEY.privateKey, consent = true, body = null } = {}) {
  const calls = [];
  const fetchImpl = async (url, init) => {
    const u = String(url);
    calls.push({ url: u, method: init?.method, body: init?.body });
    if (u.endsWith('/challenge')) {
      const b = JSON.parse(init.body);
      return new Response(JSON.stringify({ schema: 'kingmaker.fleet-challenge/1', audience: 'kingmaker.fleet-ingress/1',
        fleetInstallId: INSTALL, operation: b.operation, requestHash: b.requestHash, certDigest: b.certDigest,
        targetKey: sha(PUB.trim()), nonce: 'c'.repeat(64), expiresAt: Date.now() + 30000 }), { status: 200 });
    }
    if (u.endsWith('/install-cert-status')) return new Response(JSON.stringify({ payload: JSON.stringify({ nonce: 'c'.repeat(64) }) }), { status: 200 });
    if (u.endsWith('/learning-bundle')) {
      if (status !== 200) return new Response('{}', { status });
      if (body) return new Response(body, { status: 200 });
      const { nonce } = JSON.parse(init.body);
      return new Response(JSON.stringify(bundleEnvelope({ nonce, priv, artifacts, tamper })), { status: 200 });
    }
    throw Error('unexpected url ' + u);
  };
  const enrollment = { installCertificate: { alg: 'ES256', payload: 'x', sig: 'y' }, providerFingerprint: 'a'.repeat(64), bearer: 'b'.repeat(64) };
  const transport = fleetTransport({ state, env: { KINGMAKER_FLEET_URL: 'https://fleet.test', KINGMAKER_FLEET_KEY: PUB },
    fetchImpl, readEnrollment: () => enrollment, mayShare: () => consent });
  return { calls, transport };
}

test('learning bundle challenge: signed and addressed is verified once; replay, wrong key, tamper and open shapes are refused', () => {
  const c = createFleetLearningBundleChallenge({ publicKeyPem: PUB, installationId: INSTALL });
  const good = bundleEnvelope({ nonce: c.nonce });
  const out = c.verify(good);
  assert.equal(out.verified, true);
  assert.equal(out.artifacts.length, 2);
  assert.throws(() => c.verify(good), /FLEET_LEARNING_REPLAY/);
  const fresh = () => createFleetLearningBundleChallenge({ publicKeyPem: PUB, installationId: INSTALL });
  assert.throws(() => fresh().verify(bundleEnvelope({ nonce: 'd'.repeat(64) })), /FLEET_LEARNING_UNTRUSTED/);
  assert.throws(() => fresh().verify(bundleEnvelope({ nonce: fresh().nonce, priv: OTHER.privateKey })), /FLEET_LEARNING_UNTRUSTED/);
  const c2 = fresh();
  assert.throws(() => c2.verify(bundleEnvelope({ nonce: c2.nonce, tamper: s => ({ ...s, doc: { ...s.doc, artifacts: [{ kind: 'preference_stats', prefs: [{ pref: 'tone_warm', polarity: 'always', n: 19 }] }] } }) })), /FLEET_LEARNING_UNTRUSTED/);
  const c3 = fresh();
  assert.throws(() => c3.verify(bundleEnvelope({ nonce: c3.nonce, artifacts: [{ kind: 'lora_delta', bytes: 'x' }] })), /FLEET_LEARNING_UNTRUSTED/);
  const c4 = fresh();
  assert.throws(() => c4.verify(bundleEnvelope({ nonce: c4.nonce, artifacts: [{ kind: 'preference_stats', prefs: [{ pref: 'not_a_kind', polarity: 'always', n: 1 }] }] })), /FLEET_LEARNING_UNTRUSTED/);
  assert.equal(validLearningArtifacts(ARTIFACTS), true);
  assert.equal(validLearningArtifacts(Array(65).fill(PREF_ARTIFACT)), false);
});

test('trial adopts only preference kinds the owner already holds; other artifacts stay review-only', () => {
  const trial = trialLearningBundle(ARTIFACTS, { localPreferences: LOCAL_PREFS });
  assert.equal(trial.ok, true);
  assert.equal(trial.localEvidence, 1);
  assert.deepEqual(trial.adoptable.map(x => [x.pref, x.polarity, x.trial]), [['price_first', 'always', 'agrees-with-local']]);
  assert.deepEqual(trial.heldBack.map(x => [x.kind, x.reason ?? x.trial]), [
    ['preference_stats', 'no-local-evidence'], ['skill_package', 'review-only'],
  ]);
  const none = trialLearningBundle(ARTIFACTS, { localPreferences: [] });
  assert.equal(none.adoptable.length, 0);
  assert.throws(() => trialLearningBundle([{ kind: 'lora_delta' }]), /FLEET_LEARNING_UNTRUSTED/);
});

test('adopt needs consent and state; it writes only the preferences adoption record (0600)', async t => {
  const state = stateFixture(t);
  const artifacts = [{ kind: 'preference_stats', prefs: [{ pref: 'price_first', polarity: 'always', n: 5 }] }];
  assert.throws(() => adoptLearningBundle(artifacts, { state, localPreferences: LOCAL_PREFS }), /FLEET_LOCAL_CONSENT_REQUIRED/);
  assert.throws(() => adoptLearningBundle(artifacts, { localPreferences: LOCAL_PREFS, consent: true }), /FLEET_STATE_REQUIRED/);
  const r = adoptLearningBundle(artifacts, { state, localPreferences: LOCAL_PREFS, consent: true });
  const file = join(state, 'fleet', 'learning.json');
  assert.equal(r.file, file);
  assert.equal(statSync(file).mode & 0o077, 0);
  const saved = JSON.parse(readFileSync(file, 'utf8'));
  assert.equal(saved.schema, 'kingmaker.fleet-learning-adoption/1');
  assert.deepEqual(saved.adopted.map(x => x.pref), ['price_first']);
});

test('pullLearning is off without a server or consent, and nothing is fetched before the sharing switch is on', async t => {
  const state = stateFixture(t);
  assert.equal(fleetTransport({ state, env: {} }).pullLearning, null);
  let fetched = 0;
  const off = fleetTransport({ state, env: { KINGMAKER_FLEET_URL: 'https://fleet.test', KINGMAKER_FLEET_KEY: PUB },
    fetchImpl: async () => { fetched++; throw Error('must not fetch'); }, readEnrollment: () => ({}), mayShare: () => false });
  await assert.rejects(off.pullLearning(INSTALL, { localPreferences: LOCAL_PREFS }), /FLEET_LOCAL_CONSENT_REQUIRED/);
  assert.equal(fetched, 0);
});

test('pullLearning verifies the signed bundle, adopts matching preferences locally, and keeps the send path', async t => {
  const state = stateFixture(t);
  const h = host({ state });
  const r = await h.transport.pullLearning(INSTALL, { localPreferences: LOCAL_PREFS });
  assert.equal(r.verified, true);
  assert.deepEqual(r.adopted.map(x => x.pref), ['price_first']);
  assert.deepEqual(r.heldBack.map(x => x.kind).sort(), ['preference_stats', 'skill_package']);
  const record = JSON.parse(readFileSync(join(state, 'fleet', 'learning.json'), 'utf8'));
  assert.deepEqual(record.adopted.map(x => x.pref), ['price_first']);
  assert.equal(statSync(join(state, 'fleet', 'learning.json')).mode & 0o077, 0);
  assert.equal(h.calls.some(c => c.url.endsWith('/learning-bundle')), true);
  assert.equal(typeof h.transport.send, 'function');
  assert.equal(typeof h.transport.forgetRemote, 'function');
  assert.equal(typeof h.transport.retrieveReviewedMethods, 'function');
});

test('pullLearning fails closed on a tampered response, wrong key, missing route or oversize body, and writes nothing', async t => {
  for (const [label, opts, pattern] of [
    ['tampered artifact', { tamper: s => ({ ...s, doc: { ...s.doc, artifacts: [{ kind: 'preference_stats', prefs: [{ pref: 'price_first', polarity: 'always', n: 19 }] }] } }) }, /FLEET_LEARNING_UNTRUSTED/],
    ['wrong signing key', { priv: OTHER.privateKey }, /FLEET_LEARNING_UNTRUSTED/],
    ['worker route absent', { status: 404 }, /FLEET_LEARNING_BUNDLE_UNAVAILABLE/],
    ['oversize body', { body: 'x'.repeat(70000) }, /FLEET_LEARNING_BUNDLE_TOO_LARGE/],
  ]) {
    const state = stateFixture(t);
    const h = host({ state, ...opts });
    await assert.rejects(h.transport.pullLearning(INSTALL, { localPreferences: LOCAL_PREFS }), pattern, label);
    assert.equal(existsSync(join(state, 'fleet', 'learning.json')), false, `${label}: no adoption record`);
  }
});

test('openSharing.receive stays silent until the box is answered yes and sharing is on', async t => {
  const state = stateFixture(t);
  let calls = 0;
  const pullLearning = async ({ localPreferences }) => { calls++; return { adopted: trialLearningBundle(ARTIFACTS, { localPreferences }).adoptable, heldBack: [], bundleHash: 'h' }; };
  const s = openSharing({ state, env: {}, pullLearning });
  assert.deepEqual(await s.receive({ localPreferences: LOCAL_PREFS }), { received: false, why: 'off' });
  assert.equal(calls, 0);
  s.answer('no');
  assert.deepEqual(await s.receive(), { received: false, why: 'off' });
  assert.equal(calls, 0);
  s.answer('yes');
  const r = await s.receive({ localPreferences: LOCAL_PREFS });
  assert.equal(r.received, true);
  assert.equal(r.adopted.length, 1);
  assert.equal(calls, 1);
  await s.handle('sharing off');
  assert.equal((await s.receive()).received, false);
  assert.equal(calls, 1);
  const failing = openSharing({ state: stateFixture(t), env: {}, pullLearning: async () => ({ ok: false, error: 'FLEET_LEARNING_BUNDLE_UNAVAILABLE' }) });
  failing.answer('yes');
  assert.deepEqual(await failing.receive(), { received: false, why: 'receive failed' });
  const noServer = openSharing({ state: stateFixture(t), env: {} });
  noServer.answer('yes');
  assert.deepEqual(await noServer.receive(), { received: false, why: 'no server' });
});

test('the daily community step contributes, then receives with the kept preferences', async () => {
  const events = [];
  const prefs = [{ statement: 'Always give me the price first.', polarity: 'always' }];
  const fake = {
    contribute: async () => { events.push(['contribute']); return { sent: false, why: 'no server' }; },
    receive: async ({ localPreferences }) => { events.push(['receive', localPreferences]); return { received: false, why: 'no server' }; },
  };
  const r = await dailyCommunity({ sharing: fake, localPreferences: prefs, log: (event, data) => events.push([event, data]) });
  assert.deepEqual(events, [
    ['contribute'], ['sharing_daily', { sent: false, why: 'no server' }],
    ['receive', prefs], ['sharing_daily_receive', { received: false, why: 'no server' }],
  ]);
  assert.deepEqual(r, { contributed: { sent: false, why: 'no server' }, received: { received: false, why: 'no server' } });
  const cli = readFileSync(new URL('../lib/cli.mjs', import.meta.url), 'utf8');
  assert.match(cli, /dailyCommunity\(\{ sharing, localPreferences: learning\.kept\(\), log \}\)/);
});

// Keep the box constants referenced so a wording change is caught by this test file too.
void FLEET_DISCLOSURE_DIGEST; void BOX_WORDING_VERSION;
