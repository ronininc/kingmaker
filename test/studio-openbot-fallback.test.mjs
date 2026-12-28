// The OpenBot fallback in the website flow (lib/studio-website-inbox.mjs): when the Hermes website draft job
// fails with a real draft failure and the caller offers an on-screen OpenBot session, the inbox runs the trusted
// broker's review() and returns its verified feedback. Hermetic: no Mac, stub Hermes run, fake Peekaboo pipe,
// fake app check, real seat bind + sockets.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createHash, createPrivateKey, sign } from 'node:crypto';
import { chmodSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { bindStudio } from '../lib/studio-bind.mjs';
import { createStudioWebsiteInbox, isHermesDraftFailure } from '../lib/studio-website-inbox.mjs';
import { approvalBytes } from '../lib/governed-hermes-issuer.mjs';

const sha = text => createHash('sha256').update(text).digest('hex');
const TEXT = 'Design a small website draft for Riverside Bistro. Open daily.';
const hermesOffline = async () => { throw Error('HERMES_ENGINE_OFFLINE'); };
const waitFor = async (check, ms = 2000) => {
  const until = Date.now() + ms;
  while (!check()) { if (Date.now() > until) throw Error('waitFor timeout'); await new Promise(r => setTimeout(r, 2)); }
};

/** A fake Peekaboo pipe: `see` returns OpenBot's window text, `type` types, `press` Return makes a reply appear. */
function fakePipe({ reply = 'Headline is clear. Add opening hours under the address.', silent = false } = {}) {
  const calls = [];
  let typed = null;
  let sent = false;
  const text = () => (typed === null ? 'OpenBot window: New chat. Message OpenBot'
    : sent ? `OpenBot window: New chat. ${typed}\nOpenBot: ${reply}` : `OpenBot window: New chat. ${typed}`);
  return {
    calls,
    async call(name, args) {
      calls.push({ name, args });
      if (name === 'see') return `{"snapshot_id":"ps1_${'a'.repeat(32)}","text":${JSON.stringify(text())}}`;
      if (name === 'type') { typed = args.text; return 'typed'; }
      if (name === 'press') { if (!silent) sent = args.key === 'return'; return 'pressed'; }
      throw Error(`unexpected tool ${name}`);
    },
    close() { calls.push({ name: 'close' }); },
  };
}

/** A fake pipe whose first `see` waits until `release()` is called, so a review can be held in flight. */
function gatedPipe(inner = fakePipe()) {
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const state = { held: false };
  return {
    calls: inner.calls,
    state,
    release,
    async call(name, args) {
      if (name === 'see' && !state.held) { state.held = true; await gate; }
      return inner.call(name, args);
    },
    close() { inner.close(); },
  };
}

/** A bound seat with the website authority, two local sockets (never read here), and a signed owner approval. */
async function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'km-openbot-fallback-'));
  const state = join(dir, 'state');
  const seatFile = join(dir, 'seat', 'owner.key');
  const previous = process.env.KINGMAKER_STUDIO_OWNER_ANCHOR;
  process.env.KINGMAKER_STUDIO_OWNER_ANCHOR = seatFile;
  const servers = [];
  t.after(() => {
    for (const server of servers) server.close();
    if (previous === undefined) delete process.env.KINGMAKER_STUDIO_OWNER_ANCHOR;
    else process.env.KINGMAKER_STUDIO_OWNER_ANCHOR = previous;
    rmSync(dir, { recursive: true, force: true });
  });
  bindStudio({ state });
  const website = join(state, 'studio-website');
  for (const name of ['observer.sock', 'provider.sock']) {
    const socketPath = join(website, name);
    const server = createServer(socket => socket.end());
    await new Promise((resolve, reject) => { server.once('error', reject); server.listen(socketPath, resolve); });
    chmodSync(socketPath, 0o600);
    servers.push(server);
  }
  const cfg = JSON.parse(readFileSync(join(website, 'authority.json'), 'utf8'));
  const owner = createPrivateKey(readFileSync(seatFile, 'utf8'));
  const approval = (orderId) => {
    const body = { instanceId: cfg.instanceId, tenantId: cfg.tenantId, orderId, textSha256: sha(TEXT), expiresAt: Date.now() + 120000 };
    return { ...body, signature: sign(null, approvalBytes(body), owner).toString('base64url') };
  };
  return { state, cfg, approval };
}

// The stub serial replaces the real Ollama occupancy check and lease folder, so the tests do not need a local Ollama.
const serialStub = { runExclusive: task => task(), assertOllamaEmpty: async () => {}, quarantine() {} };
const inboxFor = (state, pipe, { runNative = hermesOffline, broker = {} } = {}) =>
  createStudioWebsiteInbox(state, { runNative, serial: serialStub,
    broker: { transport: pipe, verifyApp: async () => true, pollMs: 5, ...broker } });
const claimsDir = state => join(state, 'studio-website', 'openbot-fallbacks');
const readClaim = (state, file) => JSON.parse(readFileSync(join(claimsDir(state), file), 'utf8'));
const hermesJobId = (cfg, orderId) => 'kmh_' + sha(JSON.stringify([cfg.instanceId, cfg.tenantId, orderId])).slice(0, 40);

test('only real Hermes draft failures may reach the OpenBot fallback', () => {
  for (const reason of ['HERMES_DRAFT_FAILED: spawn /usr/bin/codesign ENOENT', 'HERMES_DRAFT_FAILED: exit 1',
    'INVALID_HERMES_DRAFT', 'UNVERIFIED_HERMES_DRAFT']) assert.equal(isHermesDraftFailure(reason), true, reason);
  for (const reason of ['KINGMAKER_ISSUER_BUSY', 'EXACT_OWNER_APPROVAL_REQUIRED', 'STUDIO_WEBSITE_APPROVAL_EXPIRED',
    'STUDIO_WEBSITE_LOCAL_LEASE_HELD', 'STUDIO_WEBSITE_SLOT_OCCUPIED', 'STUDIO_WEBSITE_SLOT_UNKNOWN',
    'UNVERIFIED_HERMES_RECEIPT', 'OBSERVER_DRAFT_MISMATCH', 'STUDIO_WEBSITE_DRAFT_ABORTED',
    'connect ECONNREFUSED 127.0.0.1:11434', '', null, undefined])
    assert.equal(isHermesDraftFailure(reason), false, String(reason));
});

test('a failed Hermes draft falls back to the OpenBot broker review and ties the evidence to the failed job', async t => {
  const { state, cfg, approval } = await fixture(t);
  const pipe = fakePipe();
  const inbox = inboxFor(state, pipe);
  const orderId = 'order-openbot-1';
  const result = await inbox({ text: TEXT, approval: approval(orderId),
    openBotUiSession: 'openbot-ui-0001', signal: new AbortController().signal });
  assert.equal(result.state, 'done');
  assert.equal(result.fallback, 'openbot');
  assert.match(result.feedback, /Headline is clear\. Add opening hours under the address\./);
  assert.equal(result.audit.length, 5, 'issue-hermes, return-hermes incomplete, authorize-openbot, type-openbot, return-openbot');
  assert.equal(result.productionWrite, false);
  assert.equal(result.evidence.kind, 'openbot-onscreen-review');
  assert.equal(result.evidence.reviewRequired, true);
  assert.equal(result.evidence.instanceId, cfg.instanceId);
  assert.equal(result.evidence.tenantId, cfg.tenantId);
  assert.equal(result.evidence.orderId, orderId);
  assert.equal(result.evidence.jobId, hermesJobId(cfg, orderId), 'evidence names the failed Hermes job');
  assert.match(result.evidence.hermesError, /^HERMES_DRAFT_FAILED: HERMES_ENGINE_OFFLINE/);
  assert.equal(result.evidence.outputSha256, sha(result.feedback));
  assert.equal(readdirSync(join(state, 'studio-openbot', 'leases')).length, 1, 'the on-screen lease was claimed once');
  assert.deepEqual([...new Set(pipe.calls.map(c => c.name))].sort(), ['press', 'see', 'type'], 'only see, type and press are used');
  const files = readdirSync(claimsDir(state));
  assert.equal(files.length, 1, 'one durable fallback claim for the approval');
  const claim = readClaim(state, files[0]);
  assert.equal(claim.state, 'done');
  assert.equal(claim.orderId, orderId);
  assert.equal(claim.failedJobId, hermesJobId(cfg, orderId));
  assert.deepEqual(claim.result.evidence, result.evidence);
});

test('a replay of the same approval returns the stored result and never types into OpenBot again', async t => {
  const { state, approval } = await fixture(t);
  const pipe = fakePipe();
  const inbox = inboxFor(state, pipe);
  const approved = approval('order-openbot-7');
  const first = await inbox({ text: TEXT, approval: approved, openBotUiSession: 'openbot-ui-0001' });
  const calls = pipe.calls.length;
  const again = await inbox({ text: TEXT, approval: approved, openBotUiSession: 'openbot-ui-0001' });
  assert.deepEqual(again, first, 'the replay gets the same verified result');
  assert.equal(pipe.calls.length, calls, 'nothing was typed or read for the replay');
  assert.equal(readdirSync(join(state, 'studio-openbot', 'leases')).length, 1, 'no second on-screen lease');
  assert.equal(readdirSync(claimsDir(state)).length, 1, 'no second claim');
});

test('two on-screen reviews cannot overlap: a second order fails with OPENBOT_REVIEW_BUSY', async t => {
  const { state, approval } = await fixture(t);
  const pipe = gatedPipe();
  const inbox = inboxFor(state, pipe);
  const first = inbox({ text: TEXT, approval: approval('order-openbot-a'), openBotUiSession: 'openbot-ui-0001' });
  await waitFor(() => pipe.state.held);
  await assert.rejects(inbox({ text: TEXT, approval: approval('order-openbot-b'), openBotUiSession: 'openbot-ui-0001' }),
    /OPENBOT_REVIEW_BUSY/);
  assert.equal(readdirSync(claimsDir(state)).length, 1, 'the busy order wrote no claim');
  pipe.release();
  const done = await first;
  assert.equal(done.fallback, 'openbot');
  assert.equal(readdirSync(join(state, 'studio-openbot', 'leases')).length, 1);
  assert.deepEqual([...new Set(pipe.calls.map(c => c.name))].sort(), ['press', 'see', 'type']);
});

test('a non-Hermes failure (issuer busy) never reaches the OpenBot fallback', async t => {
  const { state, approval } = await fixture(t);
  const pipe = fakePipe();
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const slow = async () => { await gate; throw Error('HERMES_ENGINE_OFFLINE'); };
  const inbox = inboxFor(state, pipe, { runNative: slow });
  const first = inbox({ text: TEXT, approval: approval('order-openbot-c'), openBotUiSession: 'openbot-ui-0001' });
  await assert.rejects(inbox({ text: TEXT, approval: approval('order-openbot-d'), openBotUiSession: 'openbot-ui-0001' }),
    /KINGMAKER_ISSUER_BUSY/);
  assert.equal(pipe.calls.length, 0, 'nothing was typed into OpenBot');
  assert.equal(existsSync(claimsDir(state)), false, 'no fallback claim was made for the busy call');
  release();
  const done = await first;
  assert.equal(done.fallback, 'openbot');
});

test('a failed on-screen review keeps the claim and a replay does not retype', async t => {
  const { state, approval } = await fixture(t);
  const pipe = fakePipe({ silent: true });
  const inbox = inboxFor(state, pipe, { broker: { timeoutMs: 20 } });
  const orderId = 'order-openbot-5';
  await assert.rejects(inbox({ text: TEXT, approval: approval(orderId), openBotUiSession: 'openbot-ui-0001' }),
    /OPENBOT_REVIEW_NO_REPLY/);
  const files = readdirSync(claimsDir(state));
  assert.equal(files.length, 1);
  assert.equal(readClaim(state, files[0]).state, 'failed');
  const calls = pipe.calls.length;
  await assert.rejects(inbox({ text: TEXT, approval: approval(orderId), openBotUiSession: 'openbot-ui-0001' }),
    /OPENBOT_FALLBACK_ALREADY_USED/);
  assert.equal(pipe.calls.length, calls, 'the failed approval cannot type into OpenBot a second time');
  assert.equal(readdirSync(join(state, 'studio-openbot', 'leases')).length, 1);
});

test('an invalid owner approval does not reach the OpenBot fallback', async t => {
  const { state, approval } = await fixture(t);
  const pipe = fakePipe();
  const inbox = inboxFor(state, pipe);
  const bad = { ...approval('order-openbot-3'), signature: 'A'.repeat(86) };
  await assert.rejects(inbox({ text: TEXT, approval: bad, openBotUiSession: 'openbot-ui-0001',
    signal: new AbortController().signal }), /EXACT_OWNER_APPROVAL_REQUIRED/);
  assert.equal(existsSync(join(state, 'studio-openbot')), false, 'no broker keys or leases were made');
  assert.equal(existsSync(claimsDir(state)), false, 'no fallback claim was made');
  assert.equal(pipe.calls.length, 0, 'nothing was typed into OpenBot');
});

test('without an on-screen OpenBot session the failed Hermes job does not reach the broker', async t => {
  const { state, approval } = await fixture(t);
  const pipe = fakePipe();
  const inbox = inboxFor(state, pipe);
  const result = await inbox({ text: TEXT, approval: approval('order-openbot-2') });
  assert.equal(result.state, 'failed');
  assert.match(result.error, /^HERMES_DRAFT_FAILED: HERMES_ENGINE_OFFLINE/);
  assert.equal(existsSync(join(state, 'studio-openbot')), false, 'no broker keys or leases were made');
  assert.equal(existsSync(claimsDir(state)), false, 'no fallback claim was made');
  assert.equal(pipe.calls.length, 0, 'nothing was typed into OpenBot');
});
