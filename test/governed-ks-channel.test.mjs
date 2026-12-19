// Kingmaker-side governed K↔S channel: a SOLOMON-role client completes
// /ks/handshake/init, reaches paired:true, and flushes a sanitized capability
// entry to the KINGMAKER-role listener.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  HANDSHAKE_COMPLETE_PATH, HANDSHAKE_INIT_PATH, MESSAGE_PATH,
  assertSanitizedAlert, attachKsChannelToHttp, detachKsChannelFromHttp, hmacProofHex, ksChannelEnabled,
  ksListenPlan, proofMatches, startKingmakerKsHost, startKsLanNode,
  withKsChannelImport, ksChannelBackendEnv,
} from '../lib/governed-ks-channel.mjs';

const TOKEN = 'ks-channel-test-join-token';
const SKILL = { kind: 'skill', skillId: 'cap.taco-truck', verdict: 'ALLOWED', categories: ['ops'], sanitized: true };
const FEDERATION = {
  kind: 'federation', installationId: 'local', blockedCount: 0, sanitized: true,
  skills: [{ id: 'cap.taco-truck', name: 'Taco truck copy', category: 'ops', graduated: true }],
};

async function withNodes(fn, kingmakerOpts = {}) {
  const kingmaker = await startKsLanNode({ role: 'KINGMAKER', port: 0, bindHost: '127.0.0.1', joinToken: TOKEN, onLog: () => {}, ...kingmakerOpts });
  const solomon = await startKsLanNode({ role: 'SOLOMON', port: 0, bindHost: '127.0.0.1', joinToken: TOKEN, onLog: () => {} });
  try { await fn({ kingmaker, solomon }); }
  finally { await solomon.close(); await kingmaker.close(); }
}

test('channel stays off unless the enable flag and a join token are set', () => {
  assert.equal(ksChannelEnabled({}), false);
  assert.deepEqual(ksListenPlan({}), { mode: 'off', reason: 'channel disabled' });
  assert.deepEqual(ksListenPlan({ SOLOMON_KS_CHANNEL_ENABLED: '1' }), { mode: 'off', reason: 'join token unset' });
  assert.equal(ksListenPlan({ SOLOMON_KS_CHANNEL_ENABLED: '1', SOLOMON_KS_JOIN_TOKEN: TOKEN, SOLOMON_PORT: '3413' }).mode, 'attach');
  assert.equal(ksListenPlan({ KINGMAKER_KS_CHANNEL_ENABLED: '1', KINGMAKER_KS_JOIN_TOKEN: TOKEN, SOLOMON_KS_PORT: '3414', SOLOMON_PORT: '3413' }).mode, 'dedicated');
  assert.equal(ksChannelBackendEnv({ PATH: '/bin' }, { port: 3413 }).NODE_OPTIONS, undefined);
  const attached = withKsChannelImport(
    ksChannelBackendEnv({ SOLOMON_KS_CHANNEL_ENABLED: '1', SOLOMON_KS_JOIN_TOKEN: TOKEN }, { port: 3413 }),
    'file:///tmp/ks-channel-preload.mjs',
  );
  assert.match(attached.NODE_OPTIONS, /ks-channel-preload/);
  assert.equal(attached.KINGMAKER_KS_ENGINE_PORT, '3413');
});

test('join-token proofs compare in constant time and reject a wrong token', () => {
  const expected = hmacProofHex(TOKEN, 'KS-HANDSHAKE-INIT', ['aa', 'bb', 'cc', 'dd']);
  assert.equal(proofMatches(expected, expected), true);
  assert.equal(proofMatches(expected, hmacProofHex('other-token', 'KS-HANDSHAKE-INIT', ['aa', 'bb', 'cc', 'dd'])), false);
  assert.equal(proofMatches(expected, 'zz'), false);
  assert.equal(proofMatches(expected, expected.slice(0, 8)), false);
});

test('sanitized capability allowlist rejects payloads, transcripts, and unmarked items', () => {
  assertSanitizedAlert(SKILL);
  assertSanitizedAlert(FEDERATION);
  assert.throws(() => assertSanitizedAlert({ ...SKILL, payload: { secret: 'no' } }), /unsanitized field "payload"/);
  assert.throws(() => assertSanitizedAlert({ ...FEDERATION, transcript: 'the user said' }), /unsanitized field "transcript"/);
  assert.throws(() => assertSanitizedAlert({ kind: 'skill', skillId: 's1', verdict: 'ALLOWED', categories: [] }), /sanitized:true/);
});

test('SOLOMON client completes /ks/handshake/init, reaches paired:true, and flushes a sanitized capability', async () => {
  await withNodes(async ({ kingmaker, solomon }) => {
    const received = [];
    kingmaker.onSanitizedAlerts((items) => { received.push(...items); });
    assert.equal(solomon.paired, false);
    const init = await fetch(`${kingmaker.url}${HANDSHAKE_INIT_PATH}`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ fromHex: solomon.idHex, nonceHex: 'ab'.repeat(16), selfUrl: solomon.url }),
    });
    assert.equal(init.status, 200);
    const challenge = await init.json();
    assert.equal(typeof challenge.idHex, 'string');
    assert.equal(typeof challenge.proofHex, 'string');

    await solomon.pairWith(kingmaker.url);
    assert.equal(solomon.paired, true);
    assert.equal(kingmaker.paired, true);

    const flushed = await solomon.sendSanitizedAlerts([SKILL, FEDERATION]);
    assert.equal(flushed.delivered, 2);
    assert.equal(received.length, 2);
    assert.equal(received[0].skillId, 'cap.taco-truck');
    assert.equal(received[1].kind, 'federation');
    assert.equal('payload' in received[0], false);
    assert.equal(kingmaker.receivedAlerts().length, 2);
  });
});

test('wrong join token is rejected and never pairs', async () => {
  const kingmaker = await startKsLanNode({ role: 'KINGMAKER', port: 0, bindHost: '127.0.0.1', joinToken: TOKEN, onLog: () => {} });
  const solomon = await startKsLanNode({ role: 'SOLOMON', port: 0, bindHost: '127.0.0.1', joinToken: 'wrong-token', onLog: () => {} });
  try {
    await assert.rejects(() => solomon.pairWith(kingmaker.url), /peer proof rejected/);
    assert.equal(solomon.paired, false);
    assert.equal(kingmaker.paired, false);
  } finally {
    await solomon.close();
    await kingmaker.close();
  }
});

test('KINGMAKER listener attached to an existing HTTP server answers /ks on that same port', async () => {
  const kingmaker = await startKsLanNode({
    role: 'KINGMAKER', attach: true, port: 0, joinToken: TOKEN, onLog: () => {},
  });
  const attached = createServer((req, res) => {
    if (String(req.url || '').startsWith('/ks/')) { void kingmaker.handle(req, res); return; }
    res.writeHead(404, { 'content-type': 'text/plain' });
    res.end(`Cannot POST ${req.url}`);
  });
  await new Promise((resolve) => attached.listen(0, '127.0.0.1', resolve));
  const attachedPort = attached.address().port;
  kingmaker.url = `http://127.0.0.1:${attachedPort}`;
  const solomon = await startKsLanNode({ role: 'SOLOMON', port: 0, bindHost: '127.0.0.1', joinToken: TOKEN, onLog: () => {} });
  try {
    const before = await fetch(`http://127.0.0.1:${attachedPort}${HANDSHAKE_INIT_PATH}`, { method: 'POST' });
    // Unwrapped engine-style 404 is what Mac Studio saw; this attached server must not emit it.
    assert.notEqual(await before.text(), `Cannot POST ${HANDSHAKE_INIT_PATH}`);
    await solomon.pairWith(kingmaker.url);
    assert.equal(solomon.paired, true);
    const flushed = await solomon.sendSanitizedAlerts([FEDERATION]);
    assert.equal(flushed.delivered, 1);
    assert.equal(kingmaker.receivedAlerts()[0].kind, 'federation');
  } finally {
    await solomon.close();
    await kingmaker.close();
    await new Promise((resolve) => attached.close(resolve));
  }
});

test('http.createServer attach intercepts /ks before the engine 404 handler', async () => {
  const kingmaker = await startKsLanNode({
    role: 'KINGMAKER', attach: true, port: 0, joinToken: TOKEN, onLog: () => {},
  });
  const solomon = await startKsLanNode({ role: 'SOLOMON', port: 0, bindHost: '127.0.0.1', joinToken: TOKEN, onLog: () => {} });
  attachKsChannelToHttp(kingmaker);
  const server = createServer((req, res) => {
    res.writeHead(404, { 'content-type': 'text/plain' });
    res.end(`Cannot POST ${req.url}`);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  kingmaker.url = `http://127.0.0.1:${port}`;
  try {
    const missing = await fetch(`http://127.0.0.1:${port}/not-ks`, { method: 'POST' });
    assert.equal(missing.status, 404);
    assert.equal(await missing.text(), 'Cannot POST /not-ks');
    await solomon.pairWith(`http://127.0.0.1:${port}`);
    assert.equal(solomon.paired, true);
    assert.equal((await solomon.sendSanitizedAlerts([SKILL])).delivered, 1);
  } finally {
    detachKsChannelFromHttp();
    await solomon.close();
    await kingmaker.close();
    await new Promise((resolve) => server.close(resolve));
  }
});

test('startKingmakerKsHost is a no-op when the channel is unset', async () => {
  const host = await startKingmakerKsHost({ env: {}, enginePort: 3413, attach: true });
  assert.equal(host, null);
});

test('unsanitized flush never leaves the SOLOMON client', async () => {
  await withNodes(async ({ kingmaker, solomon }) => {
    await solomon.pairWith(kingmaker.url);
    await assert.rejects(
      () => solomon.sendSanitizedAlerts([{ ...SKILL, credential: 'sk-live-xxxx' }]),
      /unsanitized field "credential"/,
    );
    assert.equal(kingmaker.receivedAlerts().length, 0);
  });
});

test('logs never include the join token', async () => {
  const lines = [];
  const kingmaker = await startKsLanNode({ role: 'KINGMAKER', port: 0, bindHost: '127.0.0.1', joinToken: TOKEN, onLog: (m) => lines.push(m) });
  const solomon = await startKsLanNode({ role: 'SOLOMON', port: 0, bindHost: '127.0.0.1', joinToken: TOKEN, onLog: (m) => lines.push(m) });
  try {
    await solomon.pairWith(kingmaker.url);
    await solomon.sendSanitizedAlerts([SKILL]);
    const blob = lines.join('\n');
    assert.equal(blob.includes(TOKEN), false);
    assert.match(blob, /handshake\/init/);
  } finally {
    await solomon.close();
    await kingmaker.close();
  }
});

test('KS paths match Solomon governed-ks-channel.ts', () => {
  assert.equal(HANDSHAKE_INIT_PATH, '/ks/handshake/init');
  assert.equal(HANDSHAKE_COMPLETE_PATH, '/ks/handshake/complete');
  assert.equal(MESSAGE_PATH, '/ks/message');
});

test('engine preload attaches /ks to a 404 server so handshake is no longer Cannot POST', async () => {
  const preload = pathToFileURL(fileURLToPath(new URL('../lib/ks-channel-preload.mjs', import.meta.url))).href;
  const child = spawn(process.execPath, ['--import', preload, '--input-type=module', '-e', `
    import { createServer } from 'node:http';
    const server = createServer((req, res) => {
      res.writeHead(404, { 'content-type': 'text/plain' });
      res.end('Cannot POST ' + req.url);
    });
    server.listen(0, '127.0.0.1', () => {
      process.stdout.write(String(server.address().port) + '\\n');
    });
  `], {
    env: {
      ...process.env,
      SOLOMON_KS_CHANNEL_ENABLED: '1',
      SOLOMON_KS_JOIN_TOKEN: TOKEN,
      KINGMAKER_KS_ENGINE_PORT: '3413',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const port = await new Promise((resolve, reject) => {
    let buf = '';
    const timer = setTimeout(() => reject(new Error('preload server did not start')), 5000);
    child.stdout.on('data', (chunk) => {
      buf += chunk.toString('utf8');
      const line = buf.split('\n')[0];
      if (line) { clearTimeout(timer); resolve(Number(line)); }
    });
    child.once('exit', (code) => { clearTimeout(timer); reject(new Error(`preload child exited ${code}`)); });
  });
  const solomon = await startKsLanNode({ role: 'SOLOMON', port: 0, bindHost: '127.0.0.1', joinToken: TOKEN, onLog: () => {} });
  try {
    const missing = await fetch(`http://127.0.0.1:${port}/ks/handshake/init`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
    assert.notEqual(await missing.text(), 'Cannot POST /ks/handshake/init');
    await solomon.pairWith(`http://127.0.0.1:${port}`);
    assert.equal(solomon.paired, true);
    assert.equal((await solomon.sendSanitizedAlerts([SKILL])).delivered, 1);
  } finally {
    await solomon.close();
    child.kill('SIGTERM');
  }
});
