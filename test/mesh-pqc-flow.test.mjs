import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import net from 'node:net';
import { createBundleIdentity, sealBundlePackage, openBundlePackage } from '../lib/armor-bundle.mjs';
import { armor, connectArmorPqcWrap } from '../lib/armor-connection.mjs';
import { createArmorEgress } from '../lib/armor-egress.mjs';
import { ensureIdentity, enrollPeer, publicBlockOf, loadPeers, savePeers } from '../lib/armor-native.mjs';
import { exchangeMeshPqc } from '../lib/mesh-pqc-flow.mjs';
import { ARMOR_SKIP, ARMOR_KEM_SKIP } from './helpers/host-tool-skips.mjs';

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'km-mesh-pqc-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const a = join(dir, 'a'), b = join(dir, 'b'), c = join(dir, 'c');
  const meA = ensureIdentity(a), meB = ensureIdentity(b), meC = ensureIdentity(c);
  const blockA = publicBlockOf(a), blockB = publicBlockOf(b);
  const peerB = armor.parsePublicBlock(blockB);
  const setup = (state, name, block) => {
    enrollPeer(state, name, block);
    const peers = loadPeers(state); peers[name].mode = 'flow'; savePeers(state, peers);
  };
  setup(a, 'b', blockB); setup(b, 'a', blockA);
  return { dir, a, b, meA, meB, meC, peerB };
}
async function listener(t, f, onPacket) {
  const served = await createArmorEgress({ state: f.b, timeoutMs: 1500 }).serveFlow('a', { port: 0, onPacket });
  t.after(() => served.close());
  const port = served.server.address().port;
  const p = loadPeers(f.a); p.b.flowPort = port; savePeers(f.a, p);
  return port;
}
test('real enrolled flow round-trip and receipt through Kingmaker egress', { skip: ARMOR_SKIP }, async t => {
  const f = fixture(t);
  const body = Buffer.from('synthetic request');
  let seen = 0;
  await listener(t, f, async bytes => { seen++; assert.deepEqual(bytes, body); return Buffer.from('synthetic reply'); });
  const result = await createArmorEgress({ state: f.a, timeoutMs: 1500 }).flowExchange('b', body);
  assert.equal(result.replies[0].toString(), 'synthetic reply');
  assert.equal(result.provenance.protection, 'scripture-armor-v4-hybrid');
  assert.equal(result.receipt.verified, true);
  assert.equal(seen, 1);
});
test('unenrolled sender and missing PQ key are refused before execution', { skip: ARMOR_SKIP }, async t => {
  const f = fixture(t); let executed = 0;
  const port = await listener(t, f, async bytes => { executed++; return bytes; });
  const opts = { peer: f.peerB, host: '127.0.0.1', port, payload: Buffer.from('synthetic'), timeoutMs: 1000 };
  await assert.rejects(exchangeMeshPqc({ ...opts, me: f.meC }));
  await assert.rejects(exchangeMeshPqc({ ...opts, me: f.meA, peer: { ...f.peerB, mldsa_pub: undefined } }), /ML-DSA/);
  assert.equal(executed, 0);
});
test('old classical listener cannot receive application data or cause fallback', { skip: ARMOR_SKIP }, async t => {
  const f = fixture(t); let bytes = 0;
  const server = net.createServer(sock => { sock.on('data', b => { bytes += b.length; }); sock.write('{"legacy":true}\n'); });
  await new Promise(res => server.listen(0, '127.0.0.1', res));
  t.after(() => new Promise(res => server.close(res)));
  await assert.rejects(exchangeMeshPqc({ me: f.meA, peer: f.peerB, host: '127.0.0.1', port: server.address().port, payload: Buffer.from('must stay private'), timeoutMs: 1000 }), /CHALLENGE_INVALID/);
  assert.equal(bytes, 0);
});
test('captured signed request cannot be replayed on a new connection; tamper and stripped PQ signature rejected', { skip: ARMOR_SKIP }, async t => {
  const f = fixture(t); let executed = 0;
  const port = await listener(t, f, async bytes => { executed++; return bytes; });
  const api = connectArmorPqcWrap();
  const core = api.createPqcWrapCore({ me: f.meA, peer: f.peerB });
  async function send(build) {
    const s = net.createConnection(port, '127.0.0.1');
    let data = '';
    try {
      return await new Promise((resolve, reject) => {
        s.setTimeout(1000, () => s.destroy(Error('test timeout')));
        s.on('error', reject);
        let sent = false;
        s.on('data', chunk => { data += chunk.toString(); if (!data.endsWith('\n')) return;
          const msg = JSON.parse(data); data = '';
          if (!sent) { sent = true; s.write(JSON.stringify(build(msg.challenge)) + '\n'); }
          else { resolve(msg); s.destroy(); }
        });
        s.on('close', () => resolve(null));
      });
    } finally { s.destroy(); }
  }
  let captured;
  const create = challenge => api.sealExchange(core, Buffer.from(JSON.stringify({ schema: 'kingmaker.mesh-pqc-flow/1', direction: 'request', challenge, body: 'eA==' }))).envelope;
  assert.ok(await send(challenge => (captured = create(challenge))));
  assert.equal(await send(() => captured), null);
  assert.equal(await send(challenge => { const e = create(challenge); delete e.frame.sig_pq; return e; }), null);
  assert.equal(await send(challenge => { const e = create(challenge); const bytes = Buffer.from(e.payload, 'base64'); bytes[0] ^= 1; e.payload = bytes.toString('base64'); return e; }), null);
  assert.equal(executed, 1);
});
test('Headscale resolver bundle binds both pinned signer fingerprints to the actual keys', { skip: ARMOR_KEM_SKIP }, t => {
  const dir = mkdtempSync(join(tmpdir(), 'km-mesh-pin-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const a = createBundleIdentity(join(dir, 'a'), 'a'), b = createBundleIdentity(join(dir, 'b'), 'b'), c = createBundleIdentity(join(dir, 'c'), 'c');
  const good = sealBundlePackage(Buffer.from('ok'), a, b.publicPeer);
  const pins = { expectSenderSignFp: a.signFp, expectSenderMldsaFp: a.mldsaFp };
  assert.equal(openBundlePackage(good, b, pins).toString(), 'ok');
  // Correct Ed25519 signer paired with an unexpected ML-DSA signer.
  const mixed = { ...a, mldsaFp: c.mldsaFp, mldsaPriv: c.mldsaPriv, doc: { ...a.doc, mldsa_pub: c.doc.mldsa_pub } };
  assert.throws(() => openBundlePackage(sealBundlePackage(Buffer.from('x'), mixed, b.publicPeer), b, pins), /pinned sender/);
  // Attacker signs a frame that falsely claims A's fingerprints.
  const impostor = { ...c, signFp: a.signFp, mldsaFp: a.mldsaFp };
  assert.throws(() => openBundlePackage(sealBundlePackage(Buffer.from('x'), impostor, b.publicPeer), b, pins), /fingerprint binding/);
});
test('a running receiver refuses an enrollment removed after startup', { skip: ARMOR_SKIP }, async t => {
  const f = fixture(t); let executed = 0;
  await listener(t, f, async bytes => { executed++; return bytes; });
  savePeers(f.b, {});
  await assert.rejects(createArmorEgress({ state: f.a, timeoutMs: 1000 }).flowExchange('b', Buffer.from('revoked')));
  assert.equal(executed, 0);
});
test('a signed but unrelated request receipt is not accepted', { skip: ARMOR_SKIP }, async t => {
  const f = fixture(t);
  const api = connectArmorPqcWrap();
  const core = api.createPqcWrapCore({ me: f.meB, peer: armor.parsePublicBlock(publicBlockOf(f.a)) });
  const challenge = 'a'.repeat(64);
  const server = net.createServer(s => {
    s.write(JSON.stringify({ schema: 'kingmaker.mesh-pqc-flow/1', challenge }) + '\n');
    let input = '';
    s.on('data', chunk => {
      input += chunk.toString();
      if (!input.endsWith('\n')) return;
      const req = api.openExchange(core, JSON.parse(input));
      const response = api.sealExchange(core, Buffer.from(JSON.stringify({
        schema: 'kingmaker.mesh-pqc-flow/1', direction: 'response', challenge,
        request_sha256: '0'.repeat(64), body: 'eA==',
      })), { id: req.id });
      s.end(JSON.stringify(response.envelope) + '\n');
    });
  });
  await new Promise(res => server.listen(0, '127.0.0.1', res));
  t.after(() => new Promise(res => server.close(res)));
  await assert.rejects(exchangeMeshPqc({ me: f.meA, peer: f.peerB, host: '127.0.0.1', port: server.address().port, payload: Buffer.from('request'), timeoutMs: 1000 }), /RECEIPT_INVALID/);
});
