// The OpenBot fallback in the website flow (lib/studio-website-inbox.mjs): when the Hermes website draft job
// fails and the caller offers an on-screen OpenBot session, the inbox runs the trusted broker's review() and
// returns its verified feedback. Hermetic: no Mac, fake Peekaboo pipe, fake app check, real seat bind + sockets.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createHash, createPrivateKey, sign } from 'node:crypto';
import { chmodSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { bindStudio } from '../lib/studio-bind.mjs';
import { createStudioWebsiteInbox } from '../lib/studio-website-inbox.mjs';
import { approvalBytes } from '../lib/governed-hermes-issuer.mjs';

const sha = text => createHash('sha256').update(text).digest('hex');
const TEXT = 'Design a small website draft for Riverside Bistro. Open daily.';

/** A fake Peekaboo pipe: `see` returns OpenBot's window text, `type` types, `press` Return makes a reply appear. */
function fakePipe({ reply = 'Headline is clear. Add opening hours under the address.' } = {}) {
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
      if (name === 'press') { sent = args.key === 'return'; return 'pressed'; }
      throw Error(`unexpected tool ${name}`);
    },
    close() { calls.push({ name: 'close' }); },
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
  return { state, approval };
}

test('when the Hermes draft fails, the website inbox falls back to the OpenBot broker review on screen', async t => {
  const { state, approval } = await fixture(t);
  const pipe = fakePipe();
  const inbox = createStudioWebsiteInbox(state, { transport: pipe, verifyApp: async () => true, pollMs: 5 });
  const result = await inbox({ text: TEXT, approval: approval('order-openbot-1'),
    openBotUiSession: 'openbot-ui-0001', signal: new AbortController().signal });
  assert.equal(result.state, 'done');
  assert.equal(result.fallback, 'openbot');
  assert.match(result.feedback, /Headline is clear\. Add opening hours under the address\./);
  assert.equal(result.audit.length, 5, 'issue-hermes, return-hermes incomplete, authorize-openbot, type-openbot, return-openbot');
  assert.equal(result.productionWrite, false);
  assert.equal(result.evidence.kind, 'openbot-onscreen-review');
  assert.equal(result.evidence.reviewRequired, true);
  assert.equal(result.evidence.outputSha256, sha(result.feedback));
  assert.equal(readdirSync(join(state, 'studio-openbot', 'leases')).length, 1, 'the on-screen lease was claimed once');
  assert.deepEqual([...new Set(pipe.calls.map(c => c.name))].sort(), ['press', 'see', 'type'], 'only see, type and press are used');
});

test('an invalid owner approval does not reach the OpenBot fallback', async t => {
  const { state, approval } = await fixture(t);
  const pipe = fakePipe();
  const inbox = createStudioWebsiteInbox(state, { transport: pipe, verifyApp: async () => true, pollMs: 5 });
  const bad = { ...approval('order-openbot-3'), signature: 'A'.repeat(86) };
  await assert.rejects(inbox({ text: TEXT, approval: bad, openBotUiSession: 'openbot-ui-0001',
    signal: new AbortController().signal }), /EXACT_OWNER_APPROVAL_REQUIRED/);
  assert.equal(existsSync(join(state, 'studio-openbot')), false, 'no broker keys or leases were made');
  assert.equal(pipe.calls.length, 0, 'nothing was typed into OpenBot');
});

test('without an on-screen OpenBot session the failed Hermes job does not reach the broker', async t => {
  const { state, approval } = await fixture(t);
  const pipe = fakePipe();
  const inbox = createStudioWebsiteInbox(state, { transport: pipe, verifyApp: async () => true, pollMs: 5 });
  const result = await inbox({ text: TEXT, approval: approval('order-openbot-2') });
  assert.equal(result.state, 'failed');
  assert.equal(existsSync(join(state, 'studio-openbot')), false, 'no broker keys or leases were made');
  assert.equal(pipe.calls.length, 0, 'nothing was typed into OpenBot');
});
