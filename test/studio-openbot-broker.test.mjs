// The trusted native Hands of Horus broker for the OpenBot website review (lib/studio-openbot-broker.mjs).
// Hermetic: the Peekaboo transport is a fake that records every call; codesign is a fake app check.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readdirSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createStudioOpenBotBroker, extractOpenBotFeedback, openBotLicenceSha } from '../lib/studio-openbot-broker.mjs';
import { OPENBOT_PINS } from '../lib/studio-openbot-website-review.mjs';

const sha = text => createHash('sha256').update(text).digest('hex');
const temp = t => { const dir = mkdtempSync(join(tmpdir(), 'km-openbot-')); t.after(() => rmSync(dir, { recursive: true, force: true })); return dir; };
const SIGNAL = () => { const c = new AbortController(); return c; };
const scope = (extra = {}) => ({
  tenant: 'owner-tenant', orderId: 'order-openbot-1', runId: 'run-openbot-1', artifactSha: 'a'.repeat(64),
  draft: '<h1>Riverside Bistro</h1><p>Open daily.</p>', openBotUiSession: 'openbot-ui-0001',
  signal: SIGNAL().signal, ...extra,
});

/** A fake Peekaboo pipe: `see` returns OpenBot's window text, `type` types, `press` Return makes a reply appear. */
function fakePipe({ reply = 'Headline is clear. Add opening hours under the address.', snapshotPrefix = 'ps1_' } = {}) {
  const calls = [];
  let typed = null;
  let sent = false;
  const snap = id => `${snapshotPrefix}${id}`;
  let n = 0;
  const text = () => (typed === null ? 'OpenBot window: New chat. Message OpenBot'
    : sent ? `OpenBot window: New chat. ${typed}\nOpenBot: ${reply}` : `OpenBot window: New chat. ${typed}`);
  return {
    calls,
    async call(name, args) {
      calls.push({ name, args });
      if (name === 'see') return `{"snapshot_id":"${snap('a'.repeat(32))}","text":${JSON.stringify(text())}}`;
      if (name === 'type') { typed = args.text; n += 1; return 'typed'; }
      if (name === 'press') { sent = args.key === 'return'; return 'pressed'; }
      throw Error(`unexpected tool ${name}`);
    },
    close() { calls.push({ name: 'close' }); },
  };
}

test('extractOpenBotFeedback keeps the reply after the typed request', () => {
  assert.equal(extractOpenBotFeedback('window request text reply here', 'request text'), 'reply here');
  assert.equal(extractOpenBotFeedback('  just a reply  ', 'not present'), 'just a reply');
  assert.equal(extractOpenBotFeedback(JSON.stringify({ snapshot_id: 'ps1_x', text: 'win req OpenBot: good' }), 'req'), 'OpenBot: good');
});

test('the broker keeps four distinct role keys in the state folder and pins OpenBot by CDHash', t => {
  const state = temp(t);
  const broker = createStudioOpenBotBroker({ state, transport: fakePipe(), verifyApp: async () => true });
  assert.deepEqual(Object.keys(broker.expected).sort(), ['hands-of-horus', 'hermes', 'kingmaker', 'openbot']);
  assert.equal(broker.expected.openbot.runtimeSha, OPENBOT_PINS.cdhashFull);
  for (const key of Object.keys(broker.expected)) {
    assert.equal(statSync(join(broker.paths.keysDir, `${key === 'hermes' ? 'hermes-outcome-recorder' : key}-key.pem`)).mode & 0o077, 0);
  }
  assert.equal(statSync(broker.paths.dir).mode & 0o077, 0);
  const again = createStudioOpenBotBroker({ state, transport: fakePipe(), verifyApp: async () => true });
  for (const role of Object.keys(broker.expected))
    assert.equal(sha(again.expected[role].publicKey.export({ type: 'spki', format: 'der' })),
      sha(broker.expected[role].publicKey.export({ type: 'spki', format: 'der' })), 'keys persist in the state folder');
  assert.throws(() => createStudioOpenBotBroker({ state: 'relative/path' }), /OPENBOT_BROKER_STATE_REQUIRED/);
});

test('claimOnce is durable and single-use for a lease', async t => {
  const state = temp(t);
  const broker = createStudioOpenBotBroker({ state, transport: fakePipe(), verifyApp: async () => true });
  const claim = { tenant: 'owner-tenant', orderId: 'order-openbot-1', leaseId: 'leaseO-abc123', requestSha: 'b'.repeat(64) };
  assert.equal(await broker.claimOnce(claim), true);
  assert.equal(await broker.claimOnce(claim), false, 'the same lease cannot be claimed twice');
  assert.equal(readdirSync(broker.paths.leasesDir).length, 1);
  const restarted = createStudioOpenBotBroker({ state, transport: fakePipe(), verifyApp: async () => true });
  assert.equal(await restarted.claimOnce(claim), false, 'a restart does not release the claim');
  assert.equal(await restarted.claimOnce({ ...claim, leaseId: 'leaseO-abc124' }), true);
  assert.equal(await broker.claimOnce({ ...claim, leaseId: 'bad lease id!' }), false);
  assert.equal(await broker.claimOnce({ ...claim, requestSha: 'short' }), false);
});

test('a full OpenBot fallback review runs on screen with tools off and returns verified feedback', async t => {
  const state = temp(t);
  const pipe = fakePipe();
  const broker = createStudioOpenBotBroker({ state, transport: pipe, verifyApp: async () => true, pollMs: 5 });
  const res = await broker.review(scope());
  assert.match(res.feedback, /Headline is clear\. Add opening hours under the address\./);
  assert.equal(res.productionWrite, false);
  assert.equal(res.audit.length, 5, 'issue-hermes, return-hermes, authorize-openbot, type-openbot, return-openbot (leading to finish-kingmaker)');
  assert.deepEqual([...new Set(pipe.calls.map(c => c.name))].sort(), ['press', 'see', 'type'], 'only see, type and press are used');
  const typeCall = pipe.calls.find(c => c.name === 'type');
  assert.match(typeCall.args.text, /Do not run code, fetch URLs, use tools, publish/);
  assert.equal(typeCall.args.clear, true);
  assert.equal(readdirSync(broker.paths.leasesDir).length, 1, 'the on-screen lease was claimed once');
});

test('reviewOnScreen refuses a scope that is not type-only with tools off', async t => {
  const state = temp(t);
  const broker = createStudioOpenBotBroker({ state, transport: fakePipe(), verifyApp: async () => true });
  const base = { tenant: 'owner-tenant', orderId: 'order-openbot-1', runId: 'run-openbot-1', artifactSha: 'c'.repeat(64),
    appPath: OPENBOT_PINS.appPath, bundleId: OPENBOT_PINS.bundleId, team: OPENBOT_PINS.team, cdhash: OPENBOT_PINS.cdhash,
    uiSession: 'openbot-ui-0001', leaseId: 'leaseO-abc123', request: 'Review this draft', requestSha: sha('Review this draft'),
    parentSha: 'd'.repeat(64), typeOnly: true, tools: false };
  await assert.rejects(broker.reviewOnScreen({ ...base, tools: true }, { signal: SIGNAL().signal }), /OPENBOT_REVIEW_MUST_BE_TYPE_ONLY/);
  await assert.rejects(broker.reviewOnScreen({ ...base, typeOnly: false }, { signal: SIGNAL().signal }), /OPENBOT_REVIEW_MUST_BE_TYPE_ONLY/);
  await assert.rejects(broker.reviewOnScreen({ ...base, cdhash: 'e'.repeat(40) }, { signal: SIGNAL().signal }), /OPENBOT_APP_PIN_MISMATCH/);
  await assert.rejects(broker.reviewOnScreen({ ...base, requestSha: 'f'.repeat(64) }, { signal: SIGNAL().signal }), /OPENBOT_BAD_REVIEW_SCOPE/);
});

test('a changed OpenBot app stops the review before anything is typed', async t => {
  const state = temp(t);
  const pipe = fakePipe();
  const broker = createStudioOpenBotBroker({ state, transport: pipe, verifyApp: async () => { throw Error('OPENBOT_LOCAL_APP_CHANGED'); }, pollMs: 5 });
  await assert.rejects(broker.review(scope()), /OPENBOT_LOCAL_APP_CHANGED/);
  assert.equal(pipe.calls.filter(c => c.name === 'type').length, 0, 'nothing was typed');
});

test('no reply before the deadline fails and nothing is returned as feedback', async t => {
  const state = temp(t);
  const silent = fakePipe();
  silent.call = (orig => async (name, args) => {
    if (name === 'see') { silent.calls.push({ name, args }); return `{"snapshot_id":"ps1_${'f'.repeat(32)}","text":"OpenBot window: New chat."}`; }
    return orig(name, args);
  })(silent.call.bind(silent));
  const broker = createStudioOpenBotBroker({ state, transport: silent, verifyApp: async () => true, pollMs: 5, timeoutMs: 30 });
  await assert.rejects(broker.review(scope()), /OPENBOT_REVIEW_NO_REPLY/);
});

test('an aborted signal stops the review before it types', async t => {
  const state = temp(t);
  const pipe = fakePipe();
  const broker = createStudioOpenBotBroker({ state, transport: pipe, verifyApp: async () => true, pollMs: 5 });
  const c = SIGNAL();
  c.abort();
  await assert.rejects(broker.review(scope({ signal: c.signal })), /OPENBOT_REVIEW_ABORTED/);
  assert.equal(pipe.calls.length, 0);
});

test('approveOpenBot accepts only the licence derived for that tenant, order and request', t => {
  const state = temp(t);
  const broker = createStudioOpenBotBroker({ state, transport: fakePipe(), verifyApp: async () => true });
  const remainingSha = '9'.repeat(64);
  const licenseSha = openBotLicenceSha('owner-tenant', 'order-openbot-1', remainingSha);
  assert.equal(broker.approveOpenBot({ tenant: 'owner-tenant', orderId: 'order-openbot-1', licenseSha, remainingSha, mode: 'native-observed' }), true);
  assert.equal(broker.approveOpenBot({ tenant: 'other-tenant', orderId: 'order-openbot-1', licenseSha, remainingSha, mode: 'native-observed' }), false);
  assert.equal(broker.approveOpenBot({ tenant: 'owner-tenant', orderId: 'order-openbot-2', licenseSha, remainingSha, mode: 'native-observed' }), false);
  assert.equal(broker.approveOpenBot({ tenant: 'owner-tenant', orderId: 'order-openbot-1', licenseSha, remainingSha, mode: 'fixture' }), false);
  assert.equal(existsSync(broker.paths.dir), true);
});
