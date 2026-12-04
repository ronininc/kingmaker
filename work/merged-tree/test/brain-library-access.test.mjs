// test/brain-library-access.test.mjs — fold-in item 13 (owner, 2026-11-05): the Data Sets
// end state. "A person downloads Kingmaker and the Launcher, downloads the brains they
// want, and streams the ones they don't. The knowledge base — which also houses the
// training data — streams through Kingmaker directly. All of it appears in Data Sets
// under the Kingmaker Brain Library." Purpose (item 14): heavy knowledge does NOT live
// resident on weak machines; no pay gate anywhere.
//
//   (a) the split: every item offers DOWNLOAD (resident, hash-verified) and STREAM
//       (portion/range reads, nothing heavy left on disk); the choice is the user's,
//       recorded per item in the datasets mode store, stream by default.
//   (b) the knowledge base streams through Kingmaker directly: the module reader reads
//       training content (housed in the knowledge-library dataset) in stream mode —
//       parts pulled on demand through Kingmaker's own read path, not bulk-copied.
//   (c) the weak-machine property, on disk: streaming a large item end to end leaves
//       only ONE bounded, named cache artifact (≤ one portion) and no resident copy;
//       downloading leaves the item resident and hash-verified; forget() reverses it.
//   (d) the real catalog presents all of it: models come from injected pinned sources
//       in the catalog-hash shape, training/methods/knowledge from buildCatalogSources()
//       over the tree's own catalog — and no source/entry carries a pay gate or
//       entitlement field.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { KNOWLEDGE_ID, MODE_DOWNLOAD, MODE_STREAM, buildCatalogSources, bufferSource, createBrainLibraryAccess, planSegments, readKnowledgeStreamed } from '../lib/brain-library-access.mjs';
import { createItemModeStore, recordedMode } from '../lib/datasets.mjs';

const sha256 = (buf) => createHash('sha256').update(buf).digest('hex');
// A deterministic "large brain": 300,000 bytes, bigger than any single portion.
const BRAIN = Buffer.alloc(300_000);
for (let i = 0; i < BRAIN.length; i++) BRAIN[i] = (i * 31 + 7) % 251;
const brainSource = () => bufferSource({ id: 'model:test-brain', kind: 'model', name: 'Test Brain', data: BRAIN });

async function fixture(sources) {
  const root = await mkdtemp(join(tmpdir(), 'brain-access-'));
  const storeDir = join(root, 'store'), cacheDir = join(root, 'cache');
  const modeStore = createItemModeStore({ file: join(root, 'state', 'brain-library-modes.json') });
  const access = createBrainLibraryAccess({ sources, storeDir, cacheDir, modeStore });
  return { root, storeDir, cacheDir, modeStore, access };
}

test('item 13a — mode state: stream is the default, the user choice is recorded per item', async () => {
  const { access, modeStore } = await fixture(new Map([['model:test-brain', brainSource()]]));
  assert.equal(access.getMode('model:test-brain'), MODE_STREAM, 'unrecorded items stream');
  assert.equal(recordedMode(modeStore.all(), 'model:test-brain'), MODE_STREAM);
  access.setMode('model:test-brain', MODE_DOWNLOAD);
  assert.equal(access.getMode('model:test-brain'), MODE_DOWNLOAD);
  // The record survives a fresh store over the same file (it is state, not session memory).
  const reread = createItemModeStore({ file: modeStore.file });
  assert.equal(reread.mode('model:test-brain'), MODE_DOWNLOAD);
  access.setMode('model:test-brain', 'nonsense');
  assert.equal(access.getMode('model:test-brain'), MODE_STREAM, 'unknown modes normalize to stream, never to a gate');
  assert.throws(() => access.setMode('model:nope', MODE_DOWNLOAD), /unknown library item/);
});

test('item 13c — STREAM: a large item streamed end to end leaves no resident copy, only a bounded named cache', async () => {
  const { access } = await fixture(new Map([['model:test-brain', brainSource()]]));
  const before = await access.diskState();
  assert.equal(before.storeBytes, 0); assert.equal(before.cacheBytes, 0);
  const seen = [];
  const r = await access.streamThrough('model:test-brain', { portionBytes: 4096, onPortion: (d, start) => seen.push([start, d]) });
  assert.equal(r.bytes, BRAIN.length);
  assert.ok(r.portions > 70, `streamed in portions, not one bulk pull (got ${r.portions})`);
  assert.ok(Buffer.concat(seen.sort((a, b) => a[0] - b[0]).map(([, d]) => d)).equals(BRAIN), 'the portions reassemble to the item, in order');
  const after = await access.diskState();
  assert.equal(after.storeBytes, 0, 'STREAM leaves nothing in the resident store');
  assert.deepEqual(after.storeFiles, []);
  assert.equal(after.cacheFiles.length, 1, 'exactly one rolling cache artifact');
  // Pen-test F6: on-disk names now carry a hash suffix of the full item id (injective
  // naming), so the exact name is 'model-test-brain-<id-hash>.stream-cache'.
  assert.match(after.cacheFiles[0].name, /^model-test-brain-[0-9a-f]{16}\.stream-cache$/, 'the cache artifact is named for its item (id + hash suffix)');
  assert.ok(after.cacheFiles[0].bytes <= 4096, `cache is bounded by one portion (got ${after.cacheFiles[0].bytes} of a ${BRAIN.length}-byte item)`);
  const [item] = await access.listItems();
  assert.equal(item.mode, MODE_STREAM); assert.equal(item.resident, false);
});

test('item 13a/c — DOWNLOAD: the item becomes resident, hash-verified, and serves locally; forget() reverses it', async () => {
  const { access, storeDir } = await fixture(new Map([['model:test-brain', brainSource()]]));
  const receipt = await access.download('model:test-brain');
  assert.equal(receipt.verified, true);
  assert.equal(receipt.sha256, sha256(BRAIN), 'resident accepted against the catalog hash');
  assert.equal(receipt.bytes, BRAIN.length);
  // Pen-test F6: the resident filename carries a hash suffix of the full id, so the
  // test addresses it through the download receipt's path rather than a fixed name.
  assert.equal((await stat(receipt.path)).size, BRAIN.length, 'the item IS resident, whole');
  assert.equal(access.getMode('model:test-brain'), MODE_DOWNLOAD, 'downloading records the choice');
  const local = await access.readPortion('model:test-brain', { start: 100_000, length: 500 });
  assert.equal(local.from, 'local'); assert.equal(local.mode, MODE_DOWNLOAD);
  assert.ok(local.data.equals(BRAIN.subarray(100_000, 100_500)));
  assert.equal(local.cacheBytes, 0, 'a resident read touches no stream cache');
  const v = await access.verifyResident('model:test-brain');
  assert.equal(v.ok, true);
  await access.forget('model:test-brain');
  const after = await access.diskState();
  assert.equal(after.storeBytes, 0, 'forget removes the resident copy');
  assert.equal(existsSync(receipt.path), false, 'forget removed the resident at the receipt path');
  assert.equal(access.getMode('model:test-brain'), MODE_STREAM, 'forget records the item back to stream');
});

test('item 13a — DOWNLOAD refuses a pull whose bytes fail the catalog hash', async () => {
  const corrupt = bufferSource({ id: 'model:corrupt', kind: 'model', name: 'Corrupt', data: Buffer.from('pulled bytes') });
  corrupt.sha256 = sha256(Buffer.from('the catalog bytes')); // pinned hash of OTHER bytes
  const { access } = await fixture(new Map([['model:corrupt', corrupt]]));
  await assert.rejects(() => access.download('model:corrupt'), /hash mismatch/);
  const after = await access.diskState();
  assert.equal(after.storeBytes, 0, 'a failed pull leaves no resident copy behind');
  assert.equal(access.getMode('model:corrupt'), MODE_STREAM);
});

test('item 13a — portions are bounded: an oversized portion request is refused, chunked plans are exact', async () => {
  const { access } = await fixture(new Map([['model:test-brain', brainSource()]]));
  await assert.rejects(() => access.readPortion('model:test-brain', { start: 0, length: 2_000_000 }), /portion bound/);
  assert.deepEqual(planSegments(10, 4), [{ start: 0, length: 4 }, { start: 4, length: 4 }, { start: 8, length: 2 }]);
});

test('item 13b/d — the real catalog: training, methods and the knowledge library all present, no pay gate anywhere', async () => {
  const sources = await buildCatalogSources();
  const { access } = await fixture(sources);
  const items = await access.listItems();
  const kinds = new Map();
  for (const i of items) kinds.set(i.kind, (kinds.get(i.kind) ?? 0) + 1);
  assert.ok(kinds.get('training') >= 4, `training modules present (got ${kinds.get('training')})`);
  assert.ok(kinds.get('method') >= 3, `method files present (got ${kinds.get('method')})`);
  const knowledge = items.find((i) => i.id === KNOWLEDGE_ID);
  assert.ok(knowledge, 'the knowledge-library dataset is itself a library item');
  assert.equal(knowledge.kind, 'knowledge');
  // The knowledge library houses the training data: its size is the sum of every part.
  const parts = items.filter((i) => i.kind === 'training-part');
  assert.ok(parts.length >= 10);
  assert.equal(knowledge.size, parts.reduce((a, p) => a + p.size, 0), 'knowledge size = all training parts it houses');
  for (const i of items) {
    assert.ok(!('entitlement' in i) && !('paywall' in i) && !('price' in i), `${i.id} carries no pay-gate field`);
    assert.equal(i.mode, MODE_STREAM, `${i.id} defaults to stream`);
  }
  // A method file reads as text through a stream portion.
  const m = await access.readTextPortion('method:funnel-assess-fit', { start: 0, length: 200 });
  assert.equal(m.from, 'stream'); assert.ok(m.text.length > 0);
});

test('pen-test F6 regression — ids that fold to the same characters never share a resident (probe p4 #4)', async () => {
  // "probe:a b" and "probe:a-b" folded to the SAME filename under the old safeName:
  // after downloading both, reading A served B's bytes from:'local', and both listed
  // verified:true because the receipt collided identically. Naming is now injective
  // (readable base + hash of the full id).
  const a = bufferSource({ id: 'probe:a b', kind: 'model', data: Buffer.alloc(100, 'A') });
  const b = bufferSource({ id: 'probe:a-b', kind: 'model', data: Buffer.alloc(100, 'B') });
  const { access } = await fixture(new Map([[a.id, a], [b.id, b]]));
  const ra = await access.download('probe:a b');
  const rb = await access.download('probe:a-b');
  assert.notEqual(ra.path, rb.path, 'distinct ids get distinct resident files');
  const disk = await access.diskState();
  assert.equal(disk.storeFiles.length, 4, 'two residents + two receipts, none shared');
  const read = await access.readPortion('probe:a b', { start: 0, length: 10 });
  assert.equal(read.from, 'local');
  assert.equal(read.data.toString('utf8')[0], 'A', "item A serves item A's bytes, not B's");
  const readB = await access.readPortion('probe:a-b', { start: 0, length: 10 });
  assert.equal(readB.data.toString('utf8')[0], 'B');
  const items = await access.listItems();
  assert.ok(items.every((i) => i.verified === true), 'both verify — each against its OWN receipt and bytes');
  assert.equal((await access.verifyResident('probe:a b')).sha256, sha256(Buffer.alloc(100, 'A')));
  assert.equal((await access.verifyResident('probe:a-b')).sha256, sha256(Buffer.alloc(100, 'B')));

  // Crafted lookalike: a plain, folding-safe id spelled exactly like A's suffixed
  // on-disk name must NOT land on A's file — the suffix-pattern guard suffixes it too.
  const lookalikeId = `probe-a-b-${sha256(Buffer.from('probe:a b', 'utf8')).slice(0, 16)}`;
  const c = bufferSource({ id: lookalikeId, kind: 'model', data: Buffer.alloc(100, 'C') });
  const second = await fixture(new Map([[a.id, a], [c.id, c]]));
  const ra2 = await second.access.download('probe:a b');
  const rc = await second.access.download(lookalikeId);
  assert.notEqual(rc.path, ra2.path, 'the lookalike id gets its own resident, not A\u2019s');
  assert.equal((await second.access.readPortion(lookalikeId, { start: 0, length: 10 })).data.toString('utf8')[0], 'C');
  assert.equal((await second.access.readPortion('probe:a b', { start: 0, length: 10 })).data.toString('utf8')[0], 'A');
});

test('item 13b — the knowledge base streams through Kingmaker directly: the module reader pulls training parts on demand, nothing resident', async () => {
  const sources = await buildCatalogSources();
  const { access } = await fixture(sources);
  const pulls = [];
  const r = await readKnowledgeStreamed(access, 'how are results graded — what counts as proven versus fixture-grade?', {
    maxParts: 1, streamOpts: { onPartPull: (p) => pulls.push(p) },
  });
  assert.equal(r.parts.length, 1);
  assert.equal(r.parts[0].partId, 'evidence-grades');
  assert.ok(r.text.includes('DONE-FIXTURE-GRADE'), 'the training part TEXT crossed Kingmaker\'s stream path into the session');
  assert.deepEqual(pulls.map((p) => p.id), ['training-part:evidence-and-grading-standards/evidence-grades'], 'exactly the selected part was pulled, on demand');
  assert.deepEqual(r.stats.partFilesRead, ['evidence-and-grading-standards/parts/evidence-grades.md']);
  const disk = await access.diskState();
  assert.equal(disk.storeBytes, 0, 'no resident copy of anything after a streamed knowledge read');
  assert.deepEqual(disk.storeFiles, []);
  const knowledge = (await access.listItems()).find((i) => i.id === KNOWLEDGE_ID);
  assert.ok(disk.cacheBytes < knowledge.size, `bounded cache (${disk.cacheBytes}) < the knowledge library whole (${knowledge.size}) — portions, not a bulk copy`);
  // And the knowledge item itself portion-reads: a slice of the training data it houses.
  const slice = await access.readPortion(KNOWLEDGE_ID, { start: 0, length: 256 });
  assert.equal(slice.from, 'stream'); assert.equal(slice.data.length, 256);
  const whole = await readFile(new URL('../catalog/training/modules/reasoning-continuity-fundamentals/parts/continuity-contract.md', import.meta.url));
  assert.ok(slice.data.equals(whole.subarray(0, 256)), 'the knowledge stream opens on its first housed training part');
});
