// Fixture tests for lib/brain-puller.mjs: a local server plays the GitHub asset API
// (302 → signed URL) and the signed host (Range-aware). Real-repo proof lives in
// scripts/streaming-puller-proof.mjs; these tests never leave the machine.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, existsSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fetchRange, downloadPartResumable, pullPortion, sha256OfBytes } from '../lib/brain-puller.mjs';

// Deterministic 300,000-byte "part".
const PART = Buffer.alloc(300_000);
for (let i = 0; i < PART.length; i += 1) PART[i] = (i * 31 + 7) % 251;
const PART_SHA = createHash('sha256').update(PART).digest('hex');

let server, base, rangeRequests = 0;
before(async () => {
  server = createServer((req, res) => {
    if (req.url === '/asset') { res.writeHead(302, { location: `${base}/signed` }); res.end(); return; }
    if (req.url === '/signed') {
      const m = /^bytes=(\d+)-(\d+)$/.exec(req.headers.range ?? '');
      if (!m) { res.writeHead(200, { 'content-length': PART.length }); res.end(PART); return; }
      rangeRequests += 1;
      const [s, e] = [Number(m[1]), Number(m[2])];
      res.writeHead(206, { 'content-range': `bytes ${s}-${e}/${PART.length}`, 'content-length': e - s + 1, 'accept-ranges': 'bytes' });
      res.end(PART.subarray(s, e + 1));
      return;
    }
    res.writeHead(404); res.end();
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => server.close());

const asset = () => ({ url: `${base}/asset`, headers: {} });

test('range fetch: exact mid-asset slice, byte-identical', async () => {
  const { bytes, sha256, total } = await fetchRange(asset(), 100_000, 100_999, {});
  assert.equal(bytes.length, 1000);
  assert.ok(bytes.equals(PART.subarray(100_000, 101_000)));
  assert.equal(sha256, sha256OfBytes(PART.subarray(100_000, 101_000)));
  assert.equal(total, PART.length);
});

test('resumable download: abort mid-part, resume moves only the remainder, hash matches', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'puller-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const dest = join(dir, 'part-000');
  const ctl = new AbortController();
  let calls = 0;
  await assert.rejects(
    downloadPartResumable(asset(), dest, {
      expectedSize: PART.length, expectedSha256: PART_SHA, segmentBytes: 50_000, signal: ctl.signal,
      onProgress: () => { calls += 1; if (calls === 2) ctl.abort(); },
    }),
    (e) => e.code === 'ABORTED' || e.name === 'AbortError',
  );
  assert.ok(existsSync(`${dest}.pull.json`), 'progress state persisted');
  const st = JSON.parse(readFileSync(`${dest}.pull.json`, 'utf8'));
  assert.equal(st.bytesDone, 100_000);
  const done = await downloadPartResumable(asset(), dest, { expectedSize: PART.length, expectedSha256: PART_SHA, segmentBytes: 50_000 });
  assert.equal(done.resumedFrom, 100_000);
  assert.equal(done.bytesMoved, PART.length - 100_000);
  assert.equal(done.sha256, PART_SHA);
  assert.ok(readFileSync(dest).equals(PART));
  const again = await downloadPartResumable(asset(), dest, { expectedSize: PART.length, expectedSha256: PART_SHA });
  assert.equal(again.already, true);
  assert.equal(again.bytesMoved, 0);
});

test('hash mismatch: assembled part is refused and deleted', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'puller-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const dest = join(dir, 'part-000');
  await assert.rejects(
    downloadPartResumable(asset(), dest, { expectedSize: PART.length, expectedSha256: '0'.repeat(64), segmentBytes: 100_000 }),
    /does not match its catalog SHA-256/,
  );
  assert.equal(existsSync(dest), false);
  assert.equal(existsSync(`${dest}.partial`), false);
});

test('portion seam: descriptor forms return exactly the named bytes', async () => {
  const model = { slug: 'fixture-brain', weights: { release: 'model-fixture', parts: [{ name: 'part-000', size: PART.length, sha256: PART_SHA }] } };
  // libraryReleaseAssets is bypassed here by stubbing through a local asset map is not
  // possible without network injection; exercise the seam against the fixture server by
  // pointing the release lookup at it via a minimal fetchImpl shim:
  const fetchImpl = async (url, o) => {
    if (String(url).includes('/releases/tags/')) return Response.json({ assets: [{ name: 'part-000', url: `${base}/asset` }] });
    return fetch(url, o);
  };
  const byRange = await pullPortion(model, { part: 0, start: 200_000, length: 4096 }, { token: 't', fetchImpl });
  assert.equal(byRange.bytesMoved, 4096);
  assert.ok(byRange.bytes.equals(PART.subarray(200_000, 204_096)));
  const byFraction = await pullPortion(model, { part: 'part-000', startFraction: 0.5, lengthFraction: 0.1 }, { token: 't', fetchImpl });
  assert.equal(byFraction.start, 150_000);
  assert.equal(byFraction.length, 30_000);
  assert.ok(byFraction.bytes.equals(PART.subarray(150_000, 180_000)));
  await assert.rejects(pullPortion(model, { part: 0, start: PART.length - 10, length: 100 }, { token: 't', fetchImpl }), /out of bounds/);
});

// ---- F7 regression: a lone portion/range must not imply verification ----
// The catalog publishes SHA-256 per PART, not per slice. The seam's contract:
// verified only against something external the caller supplies (an expected
// slice hash, or a hash-verified whole part on disk); otherwise the result
// says UNVERIFIED and the sha256 is of the received bytes only.
const hostileResp = (status, headers, body) => ({ status, headers: { get: (k) => headers[k.toLowerCase()] ?? null }, arrayBuffer: async () => body });
function tamperedFetch(content) {
  return async (url, opts = {}) => {
    if (String(url).startsWith('https://api.github.com/')) return hostileResp(302, { location: 'https://signed.example/asset' }, new ArrayBuffer(0));
    const m = /bytes=(\d+)-(\d+)/.exec(opts.headers?.range ?? '');
    const [s, e] = [Number(m[1]), Number(m[2])];
    return hostileResp(206, { 'content-range': `bytes ${s}-${e}/${content.length}` }, content.subarray(s, e + 1));
  };
}
const GH_ASSET = { url: 'https://api.github.com/repos/x/y/releases/assets/1', headers: {} };

test('F7: tampered lone range is UNVERIFIED by default, refused with an expected slice hash', async () => {
  const evil = Buffer.from(PART); evil[10] ^= 0xff;
  const sliceHash = sha256OfBytes(PART.subarray(0, 100));
  // No expectation supplied: bytes come back, but plainly UNVERIFIED — the
  // returned sha256 is the hash of the tampered bytes, checked against nothing.
  const r = await fetchRange(GH_ASSET, 0, 99, { fetchImpl: tamperedFetch(evil) });
  assert.equal(r.verification, 'UNVERIFIED');
  assert.ok(!r.bytes.equals(PART.subarray(0, 100)), 'fixture really served tampered bytes');
  assert.equal(r.sha256, sha256OfBytes(r.bytes));
  // With the expected slice hash: the same tampered bytes are REFUSED.
  await assert.rejects(
    fetchRange(GH_ASSET, 0, 99, { fetchImpl: tamperedFetch(evil), expectedSha256: sliceHash }),
    (e) => e.code === 'SLICE_HASH_MISMATCH' && /do not match the expected SHA-256/.test(e.message),
  );
  // And honest bytes with the correct expectation verify.
  const ok = await fetchRange(GH_ASSET, 0, 99, { fetchImpl: tamperedFetch(PART), expectedSha256: sliceHash });
  assert.equal(ok.verification, 'verified-expected-hash');
  assert.ok(ok.bytes.equals(PART.subarray(0, 100)));
});

test('F7: pullPortion verification shapes — UNVERIFIED default, expected hash, whole part, verified part on disk', async (t) => {
  const model = { slug: 'fixture-brain', weights: { release: 'model-fixture', parts: [{ name: 'part-000', size: PART.length, sha256: PART_SHA }] } };
  const shim = async (url, o) => {
    if (String(url).includes('/releases/tags/')) return Response.json({ assets: [{ name: 'part-000', url: `${base}/asset` }] });
    return fetch(url, o);
  };
  const slice = { part: 0, start: 200_000, length: 4096 };
  const sliceHash = sha256OfBytes(PART.subarray(200_000, 204_096));

  const plain = await pullPortion(model, slice, { token: 't', fetchImpl: shim });
  assert.equal(plain.verification, 'UNVERIFIED', 'lone portion without a caller-supplied check says so');

  const byHash = await pullPortion(model, { ...slice, expectedSha256: sliceHash }, { token: 't', fetchImpl: shim });
  assert.equal(byHash.verification, 'verified-expected-hash');
  await assert.rejects(
    pullPortion(model, { ...slice, expectedSha256: '0'.repeat(64) }, { token: 't', fetchImpl: shim }),
    (e) => e.code === 'SLICE_HASH_MISMATCH',
  );

  const whole = await pullPortion(model, { part: 0, start: 0, length: PART.length }, { token: 't', fetchImpl: shim });
  assert.equal(whole.verification, 'verified-whole-part', 'a whole-part portion verifies against the catalog part hash');
  assert.equal(whole.sha256, PART_SHA);

  const dir = mkdtempSync(join(tmpdir(), 'puller-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const onDisk = join(dir, 'part-000');
  writeFileSync(onDisk, PART);
  const byDisk = await pullPortion(model, slice, { token: 't', fetchImpl: shim, verifiedPartPath: onDisk });
  assert.equal(byDisk.verification, 'verified-whole-part');
  // A "reference" part that is not the catalog part is itself refused.
  const badRef = join(dir, 'part-bad');
  const tampered = Buffer.from(PART); tampered[0] ^= 0xff;
  writeFileSync(badRef, tampered);
  await assert.rejects(
    pullPortion(model, slice, { token: 't', fetchImpl: shim, verifiedPartPath: badRef }),
    /is not the catalog part/,
  );
});

test('F7: tampered portion bytes are refused when a verified whole part is on disk', async (t) => {
  const model = { slug: 'fixture-brain', weights: { release: 'model-fixture', parts: [{ name: 'part-000', size: PART.length, sha256: PART_SHA }] } };
  const dir = mkdtempSync(join(tmpdir(), 'puller-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const onDisk = join(dir, 'part-000');
  writeFileSync(onDisk, PART);
  const tamperingShim = async (url, o) => {
    if (String(url).includes('/releases/tags/')) return Response.json({ assets: [{ name: 'part-000', url: `${base}/asset` }] });
    const r = await fetch(url, o);
    if (String(url).endsWith('/signed')) {
      const buf = Buffer.from(await r.arrayBuffer()); buf[0] ^= 0xff;
      return new Response(buf, { status: r.status, headers: { 'content-range': r.headers.get('content-range') } });
    }
    return r;
  };
  await assert.rejects(
    pullPortion(model, { part: 0, start: 200_000, length: 4096 }, { token: 't', fetchImpl: tamperingShim, verifiedPartPath: onDisk }),
    (e) => e.code === 'SLICE_HASH_MISMATCH' && /hash-verified whole part/.test(e.message),
  );
});
