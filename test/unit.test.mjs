import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseSseFrame } from '../lib/client.mjs';
import { callTool, handleMessage, TOOLS } from '../lib/mcp.mjs';
import { findGhostBinary, resolvePaths, singletonPid } from '../lib/paths.mjs';
import { DESKTOP_NONCE_HEADER, ghostBackendEnv, mintLaunchSecrets, redactedEnv } from '../lib/profile.mjs';
import { startBlockers } from '../lib/runtime.mjs';
import { classifyLine, newestPending } from '../lib/session.mjs';
import { createSegmenter, isNonSpeech, splitWake, wakePhrasesFromKeywords, wavBytes } from '../lib/voice.mjs';

import { existsSync } from 'node:fs';
// App-mode paths whatever this checkout carries: hide solomon/ so the installed-app expectations hold
// (fork mode has its own test below).
const appModeExists = (p) => !/[\\/]solomon[\\/]server[\\/]/.test(p) && existsSync(p);
const paths = resolvePaths({ SOL_GHOST_HOME: '/tmp/sg-state' }, '/Users/owner', { exists: appModeExists });
const secrets = { nonce: 'a'.repeat(64), voiceKey: 'b'.repeat(64) };

test('keeps its OWN data folder; never the window app\'s unless the operator opts in', () => {
  assert.equal(paths.runtimeHome, '/tmp/sg-state/runtime');
  assert.equal(paths.sharesDesktopData, false);
  assert.equal(paths.singletonLock, '/tmp/sg-state/SingletonLock', 'no window app ever holds Sol Ghost\'s own folder');
  assert.equal(paths.managedRuntimes, '/Users/owner/Library/Application Support/solomon-desktop/runtimes', 'machine-level tool installs are shared, not data');
  const shared = resolvePaths({ SOL_GHOST_HOME: '/tmp/sg-state', SOL_GHOST_SOLOMON_USERDATA: '/Users/owner/Library/Application Support/solomon-desktop' }, '/Users/owner');
  assert.equal(shared.runtimeHome, '/Users/owner/Library/Application Support/solomon-desktop/runtime');
  assert.equal(shared.singletonLock, '/Users/owner/Library/Application Support/solomon-desktop/SingletonLock');
  assert.equal(shared.sharesDesktopData, true);
});

test('from a git checkout it borrows the installed Solomon.app', () => {
  assert.equal(paths.runtimeSource, 'solomon-app');
  assert.equal(paths.headlessEntry, '/Applications/Solomon.app/Contents/Resources/app.asar/desktop/headless-server.mjs');
});

test('fork mode: runs Solomon from solomon/ when it is there, the installed app otherwise or when forced', () => {
  const withFork = resolvePaths({ SOL_GHOST_HOME: '/tmp/sg' }, '/Users/o', { exists: (p) => p.endsWith('solomon/server/src/index.ts') });
  assert.equal(withFork.runtimeSource, 'fork');
  assert.equal(withFork.desktopModules, withFork.fork.desktop, 'plain-Node desktop modules come from the source tree');
  assert.equal(withFork.forkInstalled, false, 'no server deps yet');
  const noFork = resolvePaths({ SOL_GHOST_HOME: '/tmp/sg' }, '/Users/o', { exists: () => false });
  assert.equal(noFork.runtimeSource, 'solomon-app');
  assert.match(noFork.desktopModules, /Solomon\.app\/Contents\/Resources\/app\.asar\/desktop$/);
  const forced = resolvePaths({ SOL_GHOST_HOME: '/tmp/sg', SOL_GHOST_RUNTIME: 'app' }, '/Users/o', { exists: () => true });
  assert.equal(forced.runtimeSource, 'solomon-app');
});

test('inside a built Sol Ghost.app it runs its OWN runtime; SOL_GHOST_SOLOMON_APP is only the dev fallback', () => {
  const modulePath = '/Users/owner/Applications/Sol Ghost.app/Contents/Resources/sol-ghost/lib/paths.mjs';
  const own = resolvePaths({ SOL_GHOST_HOME: '/tmp/sg-state', SOL_GHOST_SOLOMON_APP: '/nowhere/Solomon.app' }, '/Users/owner', { modulePath, exists: () => true });
  assert.equal(own.runtimeSource, 'bundle');
  assert.equal(own.app, '/Users/owner/Applications/Sol Ghost.app');
  assert.equal(own.binary, '/Users/owner/Applications/Sol Ghost.app/Contents/MacOS/Solomon');
  assert.equal(own.headlessEntry, '/Users/owner/Applications/Sol Ghost.app/Contents/Resources/app.asar/desktop/headless-server.mjs');
  assert.ok(!JSON.stringify(own).includes('/nowhere/'), 'a missing Solomon.app path is never consulted');
  // A thin dev build (scripts/build-app.sh) carries no runtime: it borrows the installed app.
  const thin = resolvePaths({ SOL_GHOST_HOME: '/tmp/sg-state' }, '/Users/owner', { modulePath, exists: (p) => !p.endsWith('solomon-runtime') });
  assert.equal(thin.runtimeSource, 'solomon-app');
  assert.equal(thin.binary, '/Applications/Solomon.app/Contents/MacOS/Solomon');
});

test('the server gets the plain wake PHRASE file, never the tokenized spotter keywords', () => {
  assert.equal(paths.voice.wakePhraseFile, '/tmp/sg-state/wake-word.txt');
  const desktopPhrase = '/Users/owner/Library/Application Support/solomon-desktop/wake-word.txt';
  const borrowed = resolvePaths({ SOL_GHOST_HOME: '/tmp/sg-state' }, '/Users/owner', { exists: (p) => p === desktopPhrase });
  assert.equal(borrowed.voice.wakePhraseFile, desktopPhrase);
  const env = ghostBackendEnv({ env: {}, paths, port: 3001, secrets: { nonce: 'a', voiceKey: 'b' }, ghostBin: null });
  assert.equal(env.SOLOMON_WAKE_WORD_PATH, '/tmp/sg-state/wake-word.txt');
  assert.equal(env.SOLOMON_HEADLESS_LAUNCHER, 'sol-ghost');
});

test('launch secrets are 64 hex and differ per launch', () => {
  const a = mintLaunchSecrets(); const b = mintLaunchSecrets();
  assert.match(a.nonce, /^[0-9a-f]{64}$/); assert.match(a.voiceKey, /^[0-9a-f]{64}$/);
  assert.notEqual(a.nonce, b.nonce);
});

test('backend env: enforcement secrets are fixed and cannot be overridden from the environment', () => {
  const env = ghostBackendEnv({ env: { PATH: '/usr/bin', SOLOMON_DESKTOP_CONTROL_NONCE: 'attacker', SOLOMON_VOICE_ATTESTATION_KEY: 'attacker' }, paths, port: 3001, secrets, ghostBin: '/opt/homebrew/bin/ghost' });
  assert.equal(env.SOLOMON_DESKTOP_CONTROL_NONCE, secrets.nonce);
  assert.equal(env.SOLOMON_VOICE_ATTESTATION_KEY, secrets.voiceKey);
  assert.equal(env.ELECTRON_RUN_AS_NODE, '1');
  assert.equal(env.SOLOMON_HEADLESS_HOME, paths.runtimeHome);
  assert.deepEqual(JSON.parse(env.SOLOMON_GHOST_MCP_CMD), ['/opt/homebrew/bin/ghost', 'mcp']);
  assert.equal(env.SOLOMON_DEVICE_MAC_CONTROL_ENABLED, 'true');
  assert.ok(env.PATH.startsWith('/opt/homebrew/bin:'));
});

test('backend env: no ghost binary → no mac control; God\'s Eye on with no boot prewarm; operator overrides win', () => {
  const env = ghostBackendEnv({ env: { SOLOMON_LOCAL_CODING_MODEL: 'mine' }, paths, port: 3001, secrets, ghostBin: null });
  assert.equal(env.SOLOMON_GHOST_MCP_CMD, undefined);
  assert.equal(env.SOLOMON_DEVICE_MAC_CONTROL_ENABLED, undefined);
  assert.equal(env.SOLOMON_GODS_EYE_APP_ROOT, undefined, 'God\'s Eye stays available for the browser');
  assert.equal(env.SOLOMON_GODS_EYE_PREWARM, '0');
  assert.equal(env.SOLOMON_MONEY_POLICY, 'spoken-second-confirm', 'the operator\'s Ghost money rule');
  assert.equal(ghostBackendEnv({ env: { SOLOMON_MONEY_POLICY: 'prohibited' }, paths, port: 3001, secrets, ghostBin: null }).SOLOMON_MONEY_POLICY, 'prohibited', 'the environment can turn payments off');
  assert.equal(env.SOLOMON_LOCAL_CODING_MODEL, 'mine');
  const off = ghostBackendEnv({ env: { SOL_GHOST_GODS_EYE: '0' }, paths, port: 3001, secrets, ghostBin: null });
  assert.equal(off.SOLOMON_GODS_EYE_APP_ROOT, '/tmp/sg-state/gods-eye-off');
});

test('redacted env never prints a secret', () => {
  const env = ghostBackendEnv({ env: {}, paths, port: 3001, secrets, ghostBin: null });
  const shown = JSON.stringify(redactedEnv(env));
  assert.ok(!shown.includes(secrets.nonce)); assert.ok(!shown.includes(secrets.voiceKey));
});

test('refuses to start beside the window app or on a busy port', async () => {
  const blockers = await startBlockers(paths, 3001, { exists: () => true, desktopPid: () => 63761, isPortFree: async () => false });
  assert.equal(blockers.length, 2);
  assert.match(blockers[0], /window app is running \(pid 63761\)/);
  assert.equal((await startBlockers(paths, 3001, { exists: () => true, desktopPid: () => null, isPortFree: async () => true })).length, 0);
  assert.match((await startBlockers(paths, 3001, { exists: () => false, desktopPid: () => null, isPortFree: async () => true }))[0], /No Solomon to run/);
  const other = await startBlockers(paths, 3001, { exists: () => true, desktopPid: () => null, otherHeadless: () => ({ pid: 4242, launcher: 'sol-ghost' }), isPortFree: async () => true });
  assert.match(other[0], /Another headless Solomon \(sol-ghost, pid 4242\) is running on \/tmp\/sg-state\/runtime/);
  const forkNoDeps = { ...paths, runtimeSource: 'fork', forkInstalled: false, fork: { solomon: '/x/solomon' } };
  assert.match((await startBlockers(forkNoDeps, 3001, { exists: () => true, desktopPid: () => null, isPortFree: async () => true }))[0], /npm ci --prefix \/x\/solomon\/server/);
});

test('singleton lock target → pid', () => {
  assert.equal(singletonPid('yordans-MacBook-Pro.local-63761'), 63761);
  assert.equal(singletonPid('garbage'), null);
});

test('ghost binary: explicit path must exist', () => {
  assert.equal(findGhostBinary({ SOL_GHOST_GHOST_BIN: '/nope' }, () => false), null);
  assert.equal(findGhostBinary({}, (p) => p === '/usr/local/bin/ghost'), '/usr/local/bin/ghost');
});

test('wake phrases come from the spotter file, not a hardcoded name', () => {
  assert.deepEqual(wakePhrasesFromKeywords('▁SO LO M ON @hey_solomon\n'), ['hey solomon', 'solomon']);
  assert.deepEqual(wakePhrasesFromKeywords('▁MI A @mia'), ['mia']);
  assert.deepEqual(wakePhrasesFromKeywords('no label here'), []);
});

test('splitWake strips the wake phrase and keeps the command', () => {
  const p = ['hey solomon', 'solomon'];
  assert.deepEqual(splitWake('Hey Solomon, open Calculator and press 7.', p), { addressed: true, command: 'open Calculator and press 7.' });
  assert.deepEqual(splitWake('Solomon.', p), { addressed: true, command: '' });
  assert.equal(splitWake('open the door', p).addressed, false);
  assert.equal(splitWake('solomonic wisdom', p).addressed, false);
});

test('whisper placeholders are not speech', () => {
  for (const t of ['', '[BLANK_AUDIO]', '(music)', ' ... ']) assert.ok(isNonSpeech(t), t);
  assert.ok(!isNonSpeech('yes'));
});

test('segmenter: silence → speech → silence yields exactly one utterance', () => {
  const seg = createSegmenter();
  const frame = (amp, ms) => { const n = 16 * ms; const a = new Int16Array(n); for (let i = 0; i < n; i += 1) a[i] = Math.round(amp * Math.sin(i / 3)); return Buffer.from(a.buffer); };
  let got = [];
  got = got.concat(seg.push(frame(50, 900)));
  got = got.concat(seg.push(frame(6000, 1200)));
  got = got.concat(seg.push(frame(50, 1200)));
  assert.equal(got.length, 1);
  assert.ok(got[0].samples.length >= 16 * 1200 * 0.9);
  assert.ok(got[0].speechMs >= 1100 && got[0].speechMs <= 1200, `voiced ms only, never the silence: ${got[0].speechMs}`);
  assert.equal(seg.push(frame(50, 2000)).length, 0);
});

test('wav header is 44 bytes, 16 kHz mono 16-bit', () => {
  const w = wavBytes(new Int16Array(160));
  assert.equal(w.length, 44 + 320);
  assert.equal(w.toString('ascii', 0, 4), 'RIFF');
  assert.equal(w.readUInt32LE(24), 16000);
  assert.equal(w.readUInt16LE(22), 1);
});

test('console: yes/no/commands are told apart deterministically', () => {
  assert.equal(classifyLine('y'), 'yes'); assert.equal(classifyLine('Yes, go ahead'), 'yes');
  assert.equal(classifyLine('n'), 'no'); assert.equal(classifyLine('cancel'), 'no');
  assert.equal(classifyLine('open Blender'), 'text'); assert.equal(classifyLine('quit Blender'), 'text');
  assert.equal(classifyLine(':quit'), 'quit'); assert.equal(classifyLine('   '), 'empty');
});

test('a bare yes refers to the newest PENDING proposal only', () => {
  const p = newestPending([
    { proposalId: 'old', status: 'PENDING', createdAt: '2026-10-07T01:00:00Z' },
    { proposalId: 'done', status: 'CONFIRMED', createdAt: '2026-10-07T03:00:00Z' },
    { proposalId: 'new', status: 'PENDING', createdAt: '2026-10-07T02:00:00Z' },
  ]);
  assert.equal(p.proposalId, 'new');
  assert.equal(newestPending([]), null);
});

test('SSE frames parse; heartbeats are ignored', () => {
  assert.deepEqual(parseSseFrame('event: snapshot\ndata: {"armed":true}'), { type: 'snapshot', data: { armed: true } });
  assert.equal(parseSseFrame(': heartbeat 1'), null);
});

test('MCP: there is no approve tool, and calls never carry the owner nonce', async () => {
  assert.ok(!TOOLS.some((t) => /confirm|approve|arm/i.test(t.name)), 'no approving tool');
  const seen = [];
  const fetchImpl = async (url, init) => {
    seen.push({ url, headers: init.headers ?? {} });
    return new Response(JSON.stringify({ ok: true, data: { spokenResponse: 'I\'m ready to open Calculator.', confirmationRequired: true, conversationId: 'c1', controlSurface: { status: 'AWAITING_CONFIRMATION', proposalId: 'prp_1' } } }), { status: 200 });
  };
  const res = await callTool('solomon_turn', { text: 'open Calculator' }, { port: 3001, fetchImpl });
  const body = JSON.parse(res.content[0].text);
  assert.equal(body.awaitingOwnerApproval, true);
  assert.equal(body.proposalId, 'prp_1');
  assert.ok(seen.every((s) => !Object.keys(s.headers).map((k) => k.toLowerCase()).includes(DESKTOP_NONCE_HEADER)));
});

test('MCP handshake: initialize, tools/list, notifications get no reply', async () => {
  const init = await handleMessage({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18' } }, { port: 3001 });
  assert.equal(init.result.serverInfo.name, 'sol-ghost');
  assert.ok(init.result.capabilities.tools);
  const list = await handleMessage({ jsonrpc: '2.0', id: 2, method: 'tools/list' }, { port: 3001 });
  assert.equal(list.result.tools.length, TOOLS.length);
  assert.equal(await handleMessage({ jsonrpc: '2.0', method: 'notifications/initialized' }, { port: 3001 }), null);
  assert.equal((await handleMessage({ jsonrpc: '2.0', id: 3, method: 'nope' }, { port: 3001 })).error.code, -32601);
});

import { chunkLevel, createBargeDetector, createWakeState } from '../lib/voice.mjs';
import { evidenceTargets } from '../lib/evidence.mjs';

test('asleep: nothing heard goes anywhere until the wake phrase', () => {
  const w = createWakeState({ wakePhrases: ['ghost wake up', 'hey solomon'], idleMs: 1000 });
  assert.equal(w.handle('send the email to Sarah', 0).action, 'ignore');
  assert.equal(w.handle('Ghost, wake up.', 10).action, 'wake');
  assert.deepEqual(w.handle('open Calculator', 20), { action: 'command', text: 'open Calculator' });
  assert.equal(w.handle('go to sleep', 30).action, 'sleep');
  assert.equal(w.handle('open Calculator', 40).action, 'ignore');
});

test('wake + command in one breath; the Solomon wake word also wakes it; idle puts it back to sleep', () => {
  const w = createWakeState({ wakePhrases: ['ghost wake up', 'hey solomon'], idleMs: 1000 });
  assert.deepEqual(w.handle('Hey Solomon, open Blender', 0), { action: 'command', text: 'open Blender', woke: true });
  assert.equal(w.handle('and Chrome', 900).action, 'command');
  assert.equal(w.handle('still there?', 3000).action, 'ignore', 'asleep again after idleMs of quiet');
});

test('barge-in: say\'s silent start and its own echo never trip it; talking over it does', () => {
  const b = createBargeDetector();
  const feed = (level, ms) => { let fired = false; for (let t = 0; t < ms; t += 64) fired = b.push(level, 64) || fired; return fired; };
  assert.equal(feed(150, 450), false, 'say is still silent: room level only');
  assert.equal(feed(1400, 1500), false, 'its own voice through the speakers');
  let at = -1; for (let t = 0; t < 1000 && at < 0; t += 64) if (b.push(6500, 64)) at = t + 64;
  assert.ok(at > 0 && at <= 384, `you talking over it stops it after ${at} ms`);
  b.reset();
  assert.equal(feed(150, 300) || feed(6500, 400), false, 'never inside the first 700 ms of a reply');
  assert.equal(chunkLevel(Buffer.from(new Int16Array([3, -4]).buffer)).ms > 0, true);
});

test('"Ghost, …" addresses it: the name strips off the command', () => {
  const w = createWakeState({ idleMs: 1000 });
  assert.deepEqual(w.handle('Ghost, open my Chrome.', 0), { action: 'command', text: 'open my Chrome.', woke: true });
  assert.equal(w.handle('Ghost wake up', 10).action, 'wake', 'the longer phrase still wins');
});

test('evidence: only Solomon\'s own output opens, as native windows', () => {
  const home = '/U/rt';
  const exists = (p) => p === '/U/rt/data/generated-media/poster.png';
  const raw = { data: {
    output: { url: '/generated-media/poster.png', other: 'http://127.0.0.1:3001/evidence-screenshots/s1.png' },
    sources: ['https://evil.example/generated-media/x.png', 'http://127.0.0.1:9999/generated-media/y.png'],
    notes: '/U/rt/data/sqlite/solomon.db', esc: '/generated-media/../keys/k',
  } };
  assert.deepEqual(evidenceTargets(raw, { port: 3001, runtimeHome: home, exists }), [
    { kind: 'file', target: '/U/rt/data/generated-media/poster.png' },
    { kind: 'url', target: 'http://127.0.0.1:3001/evidence-screenshots/s1.png' },
  ]);
});

import { rulesVerdict } from '../lib/cli.mjs';

test('fail closed unless the rules are enforced and this console is the owner', () => {
  assert.equal(rulesVerdict(null).ok, false);
  assert.equal(rulesVerdict({ enforced: false, principal: { kind: 'operator_typed' } }).ok, false);
  assert.equal(rulesVerdict({ enforced: true, principal: { kind: 'local_process' } }).ok, false);
  assert.equal(rulesVerdict({ enforced: true, principal: { kind: 'operator_typed' } }).ok, true);
});
