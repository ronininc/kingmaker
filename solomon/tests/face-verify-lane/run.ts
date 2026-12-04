import assert from 'node:assert/strict';
import { verifyPublicHeadshot, AURAFACE_MODEL, type FaceEmbedder } from '../../server/src/runtime/face-verify-lane';

let passed = 0; const pass = (n: string) => { passed += 1; console.log(`PASS ${n}`); };
const img = (s: string) => new TextEncoder().encode(s);
const input = (c = 'c1') => ({ reference: { bytes: img('a'), source: 'linkedin' }, candidate: { bytes: img('b'), source: 'company-site' }, contactId: c });
const embedder = (vecs: Record<string, number[]>): FaceEmbedder => ({ async embed(b) { const k = new TextDecoder().decode(b); return vecs[k] ? new Float32Array(vecs[k]) : null; } });

async function main() {
  assert.equal(AURAFACE_MODEL.license, 'Apache-2.0');
  {
    delete process.env.SOLOMON_FACE_VERIFY;
    const r = await verifyPublicHeadshot(input(), embedder({ a: [1, 0], b: [1, 0] }));
    assert.equal(r.ok, false); assert.equal(r.reason, 'face_verify_disabled');
    pass('FV-01 OFF by default — no comparison runs without explicit operator opt-in');
  }
  process.env.SOLOMON_FACE_VERIFY = '1';
  {
    const r = await verifyPublicHeadshot(input());  // no embedder provisioned
    assert.equal(r.ok, false); assert.equal(r.reason, 'face_verify_unprovisioned');
    pass('FV-02 enabled but no model asset → graceful no-op, never a match');
  }
  {
    const r = await verifyPublicHeadshot({ ...input(''), contactId: '' }, embedder({ a: [1, 0], b: [1, 0] }));
    assert.equal(r.reason, 'contact_scope_required');
    pass('FV-03 refuses without a named contact scope (no 1-to-many / unknown-face path)');
  }
  {
    const same = await verifyPublicHeadshot(input(), embedder({ a: [1, 0, 0], b: [0.98, 0.02, 0] }));
    assert.ok(same.ok && same.sameSubject === true && (same.similarity ?? 0) > 0.9);
    const diff = await verifyPublicHeadshot(input(), embedder({ a: [1, 0, 0], b: [0, 1, 0] }));
    assert.ok(diff.ok && diff.sameSubject === false);
    pass('FV-04 verifies two public photos are the same named contact (1:1 similarity + threshold)');
  }
  {
    const noface = await verifyPublicHeadshot(input(), embedder({ a: [1, 0] }));  // candidate has no face
    assert.equal(noface.reason, 'no_face_detected');
    pass('FV-05 a photo with no detectable face is a no-op, not a guess');
  }
  delete process.env.SOLOMON_FACE_VERIFY;
  console.log(`\nface-verify-lane ${passed}/5`);
}
main().then(() => process.exit(0)).catch((e) => { console.error(e); process.exit(1); });
