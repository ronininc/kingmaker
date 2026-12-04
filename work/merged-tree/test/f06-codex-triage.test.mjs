// f06-codex-triage battery — F-06 (Codex review 2026-10-27, triaged
// against the merged tree 2026-10-28). Proves the three REAL findings
// are fixed, end to end against the real daemon / airlock:
//
//   (a) egress framing bounds — a cell-side frame with a ~4 GiB
//       header-length claim, or a negative declared payload length,
//       is refused at the framing layer (connection destroyed by the
//       daemon, refusal testified), while a valid frame still lands.
//   (c) egress-drain timeout — with a policy-shortened drain cap and
//       a frame held in flight by an unanswering peer, the activation
//       record is finalized as explicitly indeterminate
//       (egress_drained: false + egress_unresolved), and the late
//       handler completion is testified, never silently merged.
//   (b) airlock custody testimony — an item staged and never given a
//       disposition is persisted LOCALLY (custody-testimony.jsonl,
//       fsynced) before the chamber is wiped at close, so the loss
//       survives a dead control channel.
//   (d) coverage — package.json carries one combined verification
//       target (test:all) wiring the main suite, the OS suite, the
//       armor batteries (test:armor) and the typecheck.
//
// Harness helpers are condensed from scripture-armor/test/
// run-tests-v2-cell.mjs (the Closure 2 battery).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import {
  loadIdentity, parseScriptureFile, ownerSocketFor, ownerTokenPathFor,
} from '../scripture-armor/armor.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.dirname(HERE); // merged tree root
const ARMOR_DIR = path.join(ROOT, 'scripture-armor');
const ARMOR = path.join(ARMOR_DIR, 'armor.mjs');
const VAULTD = path.join(ARMOR_DIR, 'vaultd.mjs');
const AIRLOCK = path.join(ARMOR_DIR, 'airlock.mjs');
const NODE = process.execPath;
const FIX = path.join(HERE, 'fixtures-f06');
const SCAN_POLICY = { scan: {} };

const sha256Hex = (buf) => crypto.createHash('sha256').update(buf).digest('hex');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function run(file, args, { env = {}, cwd = ARMOR_DIR } = {}) {
  const r = spawnSync(file, args, { env: { ...process.env, ...env }, cwd, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  return { code: r.status, out: r.stdout || '', err: r.stderr || '' };
}
const armor = (args, opts) => run(NODE, [ARMOR, ...args], opts);

const BLOCKS = new Map();
function publicBlockOf(dir) {
  if (BLOCKS.has(dir)) return BLOCKS.get(dir);
  const r = armor(['identity', '--identity-dir', dir]);
  const block = r.out.trim();
  if (block.length > 40) { BLOCKS.set(dir, block); return block; }
  return null;
}
function writePolicy(storeDir, policy) {
  fs.writeFileSync(path.join(storeDir, 'policy.json'), JSON.stringify(policy, null, 2), { mode: 0o600 });
}
function mkStore(label, policy = SCAN_POLICY) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `f06-${label}-`));
  const r = armor(['identity', '--label', label, '--identity-dir', dir]);
  if (r.code !== 0) throw new Error(`identity ${label}: ${r.err}`);
  const block = r.out.trim();
  if (block.length > 40) BLOCKS.set(dir, block);
  if (policy) writePolicy(dir, policy);
  return dir;
}
function trustSelf(storeDir) {
  const me = loadIdentity(storeDir);
  const block = publicBlockOf(storeDir);
  const r = armor(['trust', me.label, block, '--identity-dir', storeDir]);
  if (r.code !== 0) throw new Error(`trust self ${me.label}: ${r.err}`);
}
function registryOf(storeDir) {
  try { return JSON.parse(fs.readFileSync(path.join(storeDir, 'registry.json'), 'utf8')); }
  catch { return { entries: {} }; }
}
function vaultLog(storeDir) {
  try { return fs.readFileSync(path.join(storeDir, 'vaultd.log'), 'utf8'); } catch { return ''; }
}
function entryForPkg(storeDir, pkgPath) {
  try {
    const { frame } = parseScriptureFile(fs.readFileSync(pkgPath, 'utf8'));
    return registryOf(storeDir).entries[frame.canary];
  } catch { return undefined; }
}
async function startDaemon(storeDir) {
  const socket = path.join(storeDir, 'vaultd.sock');
  const proc = spawn(NODE, [VAULTD, 'serve', '--identity-dir', storeDir, '--approval-window-ms', '120000'], {
    env: { ...process.env }, stdio: ['ignore', 'pipe', 'pipe'],
  });
  let out = '';
  await new Promise((resolve, reject) => {
    const to = setTimeout(() => reject(new Error(`daemon start timeout: ${out}`)), 15000);
    proc.stdout.on('data', (d) => { out += d; if (out.includes('listening')) { clearTimeout(to); resolve(); } });
    proc.on('exit', (c) => { clearTimeout(to); reject(new Error(`daemon exited ${c}: ${out}`)); });
  });
  return { proc, socket, storeDir };
}
function rpcOnce(socket, obj, timeoutMs = 15000) {
  return new Promise((resolve, reject) => {
    const conn = net.createConnection(socket);
    let buf = '';
    conn.on('connect', () => conn.write(JSON.stringify(obj) + '\n'));
    conn.on('data', (d) => {
      buf += d;
      const i = buf.indexOf('\n');
      if (i >= 0) { try { conn.end(); } catch {} resolve(JSON.parse(buf.slice(0, i))); }
    });
    conn.on('error', reject);
    setTimeout(() => { try { conn.destroy(); } catch {} reject(new Error('rpc timeout')); }, timeoutMs);
  });
}
function ownerRpc(socket, obj) {
  let token = '';
  try { token = fs.readFileSync(ownerTokenPathFor(socket), 'utf8').trim(); } catch {}
  return rpcOnce(ownerSocketFor(socket), { ...obj, owner_token: token });
}
function activateStream(socket, pkgPath) {
  const msgs = [];
  let pendingResolve;
  const pending = new Promise((r) => { pendingResolve = r; setTimeout(() => r(null), 60000); });
  const final = new Promise((resolve) => {
    const conn = net.createConnection(socket);
    let buf = '';
    const done = () => { try { conn.end(); } catch {} resolve(msgs); };
    conn.on('connect', () => conn.write(JSON.stringify({ cmd: 'activate', path: pkgPath }) + '\n'));
    conn.on('data', (d) => {
      buf += d; let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i); buf = buf.slice(i + 1);
        if (!line.trim()) continue;
        const m = JSON.parse(line); msgs.push(m);
        if (m.state === 'pending-approval') pendingResolve(m);
        if (m.state === 'activation-complete' || m.ok === false || m.beacon) { setTimeout(done, 50); return; }
      }
    });
    conn.on('error', () => resolve(msgs));
    setTimeout(done, 150000);
  });
  return { pending, final, msgs };
}
async function activateAndApprove(socket, pkgPath) {
  const s = activateStream(socket, pkgPath);
  const pend = await s.pending;
  if (!pend) { const msgs = await s.final; return { pend: null, last: msgs[msgs.length - 1], msgs }; }
  await ownerRpc(socket, { cmd: 'approve', id: pend.id });
  const msgs = await s.final;
  return { pend, last: msgs[msgs.length - 1], msgs };
}
const wrapAct = (storeDir, socket, file) => armor(
  ['wrap', file, '--to', loadIdentity(storeDir).label, '--for-activation', '--socket', socket, '--identity-dir', storeDir]);

test('F-06a: egress framing refuses oversized header claim and negative payload length', { timeout: 240000 }, async (t) => {
  const A = mkStore('framea');
  trustSelf(A);
  const dA = await startDaemon(A);
  t.after(() => { try { dA.proc.kill('SIGTERM'); } catch {} });
  const fixture = path.join(FIX, 'framing-flood.mjs');
  const w = wrapAct(A, dA.socket, fixture);
  assert.equal(w.code, 0, `wrap failed: ${w.err.slice(0, 200)}`);
  const r = await activateAndApprove(dA.socket, `${fixture}.scripture`);
  assert.equal(r.last?.state, 'activation-complete', JSON.stringify(r.last).slice(0, 300));
  assert.equal(r.last?.exit, 0, `fixture exit=${r.last?.exit} stderr=${(r.last?.stderr_tail || '').slice(0, 200)}`);
  const log = vaultLog(A);
  assert.match(log, /"event":\s*"egress-frame-refused".*"reason":\s*"header-length"/, 'no header-length refusal testified');
  assert.match(log, /"event":\s*"egress-frame-refused".*"reason":\s*"payload-length"/, 'no payload-length refusal testified');
  assert.match(log, /framing-flood-report destroyed1=true destroyed2=true/, 'fixture did not observe both daemon-side destroys (or its valid report frame did not land)');
  assert.match(log, /"event":\s*"activation-complete"/, 'activation did not complete cleanly after the attack');
});

test('F-06c: drain timeout finalizes indeterminate; late completion is testified', { timeout: 240000 }, async (t) => {
  const A = mkStore('drainc', { scan: {}, cell: { egress_drain_cap_ms: 300 } });
  const B = mkStore('drainpeer');
  // Trust the peer with its daemon socket pointed at a blackhole the
  // battery hosts: accepts the registration RPC, never answers, so
  // the handler stays in flight for the RPC's full 5 s timeout.
  const blackholePath = path.join(B, 'vaultd.sock');
  const bh = net.createServer((c) => { c.on('error', () => {}); });
  await new Promise((res) => bh.listen(blackholePath, res));
  t.after(() => { try { bh.close(); } catch {} });
  const block = publicBlockOf(B);
  assert.ok(block, 'no public block for peer');
  const tr = armor(['trust', 'f06peer', block, '--daemon-socket', blackholePath, '--identity-dir', A]);
  assert.equal(tr.code, 0, `trust failed: ${tr.err.slice(0, 200)}`);
  trustSelf(A);
  const dA = await startDaemon(A);
  t.after(() => { try { dA.proc.kill('SIGTERM'); } catch {} });
  const fixture = path.join(FIX, 'slow-emit.mjs');
  const w = wrapAct(A, dA.socket, fixture);
  assert.equal(w.code, 0, `wrap failed: ${w.err.slice(0, 200)}`);
  const r = await activateAndApprove(dA.socket, `${fixture}.scripture`);
  assert.equal(r.last?.state, 'activation-complete', JSON.stringify(r.last).slice(0, 300));
  const entry = entryForPkg(A, `${fixture}.scripture`);
  const rec = (entry?.activations || [])[(entry?.activations || []).length - 1];
  assert.ok(rec, 'no activation record in the registry');
  assert.equal(rec.egress_drained, false, `record not marked indeterminate: ${JSON.stringify(rec).slice(0, 300)}`);
  assert.ok(rec.egress_unresolved && rec.egress_unresolved.in_flight >= 1,
    `no unresolved counts on the record: ${JSON.stringify(rec.egress_unresolved)}`);
  // The in-flight handler completes ~5 s after the frame (RPC timeout);
  // its completion must be testified as late, never silently merged.
  await sleep(7000);
  const log = vaultLog(A);
  assert.match(log, /"event":\s*"egress-drain-timeout"/, 'drain timeout not testified in the daemon log');
  assert.match(log, /"event":\s*"egress-completed-after-finalize"/, 'late handler completion not testified');
});

test('F-06b: airlock persists custody testimony locally before the chamber wipe', { timeout: 60000 }, async (t) => {
  const sdir = fs.mkdtempSync(path.join(os.tmpdir(), 'f06-airlock-'));
  fs.mkdirSync(path.join(sdir, 'chamber'), { recursive: true, mode: 0o700 });
  fs.writeFileSync(path.join(sdir, 'config.json'), JSON.stringify({
    session: 'f06b', profile: { classes: ['text', 'data', 'source', 'binary'] }, limits: {},
  }), { mode: 0o600 });
  const proc = spawn(NODE, [AIRLOCK, 'serve', '--session-dir', sdir], { stdio: ['ignore', 'pipe', 'pipe'] });
  t.after(() => { try { proc.kill('SIGKILL'); } catch {} });
  // Control channel: the battery plays the daemon. The airlock binds
  // its sockets asynchronously — wait for the ctrl socket to appear.
  const ctrlPath = path.join(sdir, 'ctrl.sock');
  for (let i = 0; i < 100 && !fs.existsSync(ctrlPath); i++) await sleep(50);
  const ctrl = await new Promise((resolve, reject) => {
    const c = net.connect(ctrlPath);
    c.on('connect', () => resolve(c));
    c.on('error', reject);
  });
  const ctrlMsgs = [];
  let ctrlBuf = '';
  ctrl.on('data', (d) => {
    ctrlBuf += d.toString('utf8');
    let i;
    while ((i = ctrlBuf.indexOf('\n')) >= 0) {
      const line = ctrlBuf.slice(0, i); ctrlBuf = ctrlBuf.slice(i + 1);
      if (line.trim()) ctrlMsgs.push(JSON.parse(line));
    }
  });
  const waitCtrl = async (pred, ms = 10000) => {
    const t0 = Date.now();
    for (;;) {
      const hit = ctrlMsgs.find(pred);
      if (hit) return hit;
      if (Date.now() - t0 > ms) return null;
      await sleep(100);
    }
  };
  assert.ok(await waitCtrl((m) => m.type === 'ready'), 'airlock never became ready');
  // Peer channel: stage one data-class item; never give a disposition.
  const payload = Buffer.from('hello custody f06b', 'utf8');
  const peer = await new Promise((resolve, reject) => {
    const c = net.connect(path.join(sdir, 'peer.sock'));
    c.on('connect', () => resolve(c));
    c.on('error', reject);
  });
  const len = Buffer.alloc(4);
  len.writeUInt32BE(payload.length, 0);
  peer.write(Buffer.concat([len, payload]));
  const staged = await waitCtrl((m) => m.type === 'in-staged');
  assert.ok(staged, 'item was never staged');
  assert.equal(staged.sha256, sha256Hex(payload));
  // The supervisor vanishes (SIGTERM): close is immediate, custody is
  // still unsettled — the testimony must hit the local disk BEFORE
  // the chamber wipe, because the ctrl channel is about to die too.
  proc.kill('SIGTERM');
  const exited = await Promise.race([
    new Promise((r) => proc.on('exit', (code) => r(code))),
    sleep(8000).then(() => 'timeout'),
  ]);
  assert.notEqual(exited, 'timeout', 'airlock did not exit after SIGTERM');
  const testimonyPath = path.join(sdir, 'custody-testimony.jsonl');
  assert.ok(fs.existsSync(testimonyPath), 'no custody-testimony.jsonl persisted in the session dir');
  const lines = fs.readFileSync(testimonyPath, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.equal(lines.length, 1);
  assert.equal(lines[0].type, 'custody-unsettled');
  assert.equal(lines[0].sha256, sha256Hex(payload));
  assert.equal(lines[0].bytes, payload.length);
  assert.deepEqual(fs.readdirSync(path.join(sdir, 'chamber')), [], 'chamber was not wiped');
});

test('F-06d: one combined verification target wires main + OS + armor + typecheck', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  const runners = [
    'run-tests.mjs', 'run-tests-v2-scan.mjs', 'run-tests-v2-phase4.mjs', 'run-tests-v2-cell.mjs',
    'run-tests-v2-airlock.mjs', 'run-tests-v2-estate.mjs', 'run-tests-v4-pq.mjs', 'run-tests-gemini-fix.mjs',
  ];
  assert.ok(pkg.scripts['test:armor'], 'no test:armor script');
  for (const r of runners) {
    assert.ok(pkg.scripts['test:armor'].includes(r), `test:armor omits ${r}`);
    assert.ok(fs.existsSync(path.join(ARMOR_DIR, 'test', r)), `armor runner missing on disk: ${r}`);
  }
  const all = pkg.scripts['test:all'] || '';
  assert.match(all, /npm test/, 'test:all omits the main suite');
  assert.match(all, /test:os/, 'test:all omits the OS suite');
  assert.match(all, /test:armor/, 'test:all omits the armor batteries');
  assert.match(all, /typecheck/, 'test:all omits the typecheck');
});
