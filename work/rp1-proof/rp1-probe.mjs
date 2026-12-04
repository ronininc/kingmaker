// rp1-probe.mjs — PHASE 0 MERGE GATE RP-1 PROOF (2026-10-26)
//
// Question: does `refit-net.mjs` (merged-line carryover, NO public counterpart)
// work against the public v4 armor line in folded geometry — i.e. can the
// engine trio load, and does the Flow packet layer (M.8) function end-to-end
// on v4 (ML-KEM-era) identities created by the PUBLIC armor.mjs?
//
// Geometry: ./geometry/ = Lane A folded tree (public armor + trio with RP-3/RP-5
// applied) + scripture-armor/refit-net.mjs copied from the merged line
// (sha256 1067bf31daf1bc009113572eeacc77351c04d2745c3371233af75318bdb8d485).
//
// Flow cases mirror test/run-tests-refit.mjs M.8/M.18 shapes verbatim where
// possible; the ONLY change is the armor line that creates the identities.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const GEO = path.join(HERE, 'geometry');

let passed = 0, failed = 0;
const failures = [];
function check(name, cond, extra = '') {
  if (cond) { passed++; console.log(`  PASS  ${name}`); }
  else { failed++; failures.push(name); console.log(`  FAIL  ${name}${extra ? ` — ${extra}` : ''}`); }
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitFor(fn, timeoutMs, label) {
  const t0 = Date.now();
  for (;;) {
    try { const v = await fn(); if (v) return v; } catch {}
    if (Date.now() - t0 > timeoutMs) throw new Error(`waitFor timeout: ${label}`);
    await sleep(200);
  }
}
function freePort() {
  return new Promise((resolve) => {
    const s = net.createServer();
    s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)); });
  });
}

// ---------- Probe A: trio loads in folded+carryover geometry ----------
console.log('[A] engine trio import probe (folded geometry + refit-net carryover)');
let native, egress, bridge;
try {
  native = await import(path.join(GEO, 'lib/armor-native.mjs'));
  check('armor-native.mjs loads', true);
} catch (e) { check('armor-native.mjs loads', false, e.message); }
try {
  egress = await import(path.join(GEO, 'lib/armor-egress.mjs'));
  check('armor-egress.mjs loads', true);
} catch (e) { check('armor-egress.mjs loads', false, e.message); }
try {
  bridge = await import(path.join(GEO, 'surface/kernel/armor-bridge.mjs'));
  check('armor-bridge.mjs loads', true);
} catch (e) { check('armor-bridge.mjs loads', false, e.message); }
check('trio re-exports Flow', typeof native?.Flow === 'function');
check('trio re-exports openFlow', typeof native?.openFlow === 'function');

// ---------- Probe B: M.8 flow leg on v4 identities (public armor) ----------
console.log('[B] M.8 sealed flows on PUBLIC v4 identities (identities created by folded armor.mjs)');
const armor = await import(path.join(GEO, 'scripture-armor/armor.mjs'));
const { Flow, Shaper, serveFlows, openFlow } = await import(path.join(GEO, 'scripture-armor/refit-net.mjs'));
function mkId(label) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `rp1-id-${label}-`));
  return armor.createIdentity(dir, label);
}
const fA = mkId('flow-a'); const fB = mkId('flow-b'); const fX = mkId('flow-x');
check('identities are v4 (ML-KEM keypairs present on both flow endpoints)',
  fA.kemPub?.type === 'public' && fA.kemPriv?.type === 'private' && fB.kemPub?.type === 'public' && fB.kemPriv?.type === 'private'
    && typeof fA.kem_pub === 'string' && fA.kem_pub.length > 100
    && typeof armor.parsePublicBlock(armor.publicBlock(fA)).kem_pub === 'string',
  `fA.kemPub=${fA.kemPub?.type}/${fA.kemPriv?.type} fB.kemPub=${fB.kemPub?.type}/${fB.kemPriv?.type} kem_pub len=${(fA.kem_pub || '').length}`);
console.log(`  info  identity fields: kem_pub (${(fA.kem_pub || '').length} chars), mldsa_pub present: ${typeof fA.mldsa_pub === 'string'}, kemFp: ${String(fA.kemFp).slice(0, 12)}…`);

const mkPair = () => {
  const a = new Flow(fA, fB.signFp, {});
  const b = new Flow(fB, fA.signFp, {});
  b.acceptHello(a.hello());
  a.acceptHello(b.hello());
  return { a, b };
};
{
  const { a, b } = mkPair();
  const s = a.send(Buffer.from('hello estate'));
  const r = b.receive(s.frame);
  check('a packet crosses the sealed flow', !!(s.ok && r.ok && r.plaintext.toString() === 'hello estate'), r.error || s.error || '');
  const rc = b.receipt();
  check('the rolling hash-chain receipt matches the sent chain', a.verifyReceipt(rc).ok);
}
{
  const { a, b } = mkPair();
  const s1 = a.send(Buffer.from('one'));
  b.receive(s1.frame);
  const s2 = a.send(Buffer.from('two'));
  const tampered = { counter: s2.frame.counter, body_b64: Buffer.from('AAAA' + s2.frame.body_b64.slice(4), 'base64').toString('base64') };
  const r = b.receive(tampered);
  check('one flipped packet kills the flow and beacons', !r.ok && !!b.dead && b.beacons.length === 1, r.error || '');
  const late = b.receive(a.send(Buffer.from('three')).frame);
  check('a killed flow stays dead', !late.ok);
}
{
  const { a, b } = mkPair();
  const s1 = a.send(Buffer.from('first'));
  b.receive(s1.frame);
  a.send(Buffer.from('second'));
  const replay = b.receive(s1.frame);
  check('a replayed packet breaks the counter and kills the flow', !replay.ok && /counter/.test(replay.error || ''), replay.error || '');
}
{
  const port = await freePort();
  const received = [];
  const { server } = await serveFlows(fB, {
    port, host: '127.0.0.1',
    admit: (hello) => hello.from_sign_fp === fA.signFp,
    onPacket: (flow, plain) => received.push(plain.toString()),
  });
  try {
    const c = await openFlow(fA, fB.signFp, { port, host: '127.0.0.1' });
    c.send(Buffer.from('socket packet 1'));
    c.send(Buffer.from('socket packet 2'));
    await waitFor(() => received.length >= 2, 5000, 'socket flow packets');
    check('flow packets cross a real socket', received.join('|') === 'socket packet 1|socket packet 2', received.join('|'));
    const receipt = await c.requestReceipt();
    check('the socket flow receipt verifies', c.flow.verifyReceipt(receipt).ok);
    c.close();
    let unenrolledRefused = false;
    try { await openFlow(fX, fB.signFp, { port, host: '127.0.0.1' }); }
    catch { unenrolledRefused = true; }
    check('an unenrolled endpoint cannot form a flow', unenrolledRefused);
  } finally {
    server.close();
  }
}
// M.18 shaper rides the same Flow class.
{
  const a = new Flow(fA, fB.signFp, {});
  const b = new Flow(fB, fA.signFp, {});
  b.acceptHello(a.hello());
  a.acceptHello(b.hello());
  const shaper = new Shaper(a, { tickMs: 5 });
  shaper.push(Buffer.from('a short coordination message'));
  const sizes = new Set();
  const frags = [];
  for (let i = 0; i < 24; i++) {
    const r = shaper.tick();
    if (!r.ok) break;
    sizes.add(Buffer.from(r.frame.body_b64, 'base64').length);
    const got = b.receive(r.frame);
    if (got.ok) {
      const frag = Shaper.unshape(got.plaintext);
      if (frag) frags.push(frag);
    }
  }
  check('every emitted cell is the same size on the wire', sizes.size === 1, [...sizes].join(','));
  check('idle ticks emit sealed chaff', shaper.chaffCells > 0, `chaff=${shaper.chaffCells}`);
  check('the payload reassembles from shaped cells', Buffer.concat(frags).toString() === 'a short coordination message');
}

// ---------- Probe C: the trio's OWN Flow/openFlow (the engine leg) ----------
console.log('[C] flow over real sockets via lib/armor-native.mjs re-exports (engine path)');
{
  const port = await freePort();
  const received = [];
  const { serveFlows: serveViaNative } = await import(path.join(GEO, 'scripture-armor/refit-net.mjs'));
  const { server } = await serveViaNative(fB, {
    port, host: '127.0.0.1',
    admit: (hello) => hello.from_sign_fp === fA.signFp,
    onPacket: (flow, plain) => received.push(plain.toString()),
  });
  try {
    const c = await native.openFlow(fA, fB.signFp, { port, host: '127.0.0.1' });
    c.send(Buffer.from('engine-leg packet'));
    await waitFor(() => received.length >= 1, 5000, 'engine-leg packet');
    check('packet crosses via armor-native.openFlow', received[0] === 'engine-leg packet', received.join('|'));
    c.close();
  } finally {
    server.close();
  }
}

console.log(`\nRP-1 PROBE: ${passed} passed, ${failed} failed`);
if (failures.length) { console.log('FAILURES: ' + failures.join(' | ')); process.exit(1); }
console.log('RP-1 PROBE: ALL PASSED');
