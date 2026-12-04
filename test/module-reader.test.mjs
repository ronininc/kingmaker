// test/module-reader.test.mjs — fold-in items 4 + 9 + 10 (owner, 2026-11-05):
//   item 4  training modules for continuity of reasoning live in the Brain Library catalog
//           (catalog/training/, schema kingmaker.training-modules/1, enumerated via lib/brain-library.mjs);
//   item 9  lib/module-reader.mjs is the missing channel that puts module TEXT into a session's context;
//   item 10 MemPalace properties: (a) PARTIAL READING — only the parts a query needs are opened;
//           (b) QUALITY SELECTION — selection is customizable by quality tier/score, not just source count.
// The modules exercised here are the item-4 deliverable itself (authored for this fold-in), read through
// the real catalog on disk — a recording readText proves which files the reader actually opened.
import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdir, mkdtemp, readFile, readdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { QUALITY_TIERS, TRAINING_INDEX_URL, loadTrainingIndex, qualityRank } from '../lib/brain-library.mjs';
import { createModuleReader } from '../lib/module-reader.mjs';

const ROUTING_Q = 'routing doctrine: which daemon owns a pipeline and who do I delegate to';
const isPartFile = (loc) => String(loc).includes('/training/modules/') && String(loc).includes('/parts/');
const recordingReader = (reads) => createModuleReader({
  readText: async (loc) => { reads.push(String(loc)); return readFile(loc, 'utf8'); },
});
async function countPartFilesOnDisk() {
  const base = new URL('../catalog/training/modules/', import.meta.url);
  let n = 0;
  for (const mod of await readdir(base)) for (const f of await readdir(new URL(`${mod}/parts/`, base))) if (f.endsWith('.md')) n++;
  return n;
}

test('item 4 — discovery: the training catalog enumerates through brain-library, not a hardcoded path', async () => {
  const fromLibrary = loadTrainingIndex(); // brain-library reads catalog/training/index.json itself
  assert.ok(fromLibrary.length >= 3, `at least 3 training modules (got ${fromLibrary.length})`);
  assert.deepEqual(fromLibrary.map((m) => m.id), [
    'reasoning-continuity-fundamentals', 'evidence-and-grading-standards', 'method-file-discipline', 'routing-field-notes',
  ]);
  for (const m of fromLibrary) {
    assert.ok(QUALITY_TIERS.includes(m.quality.tier), `${m.id} carries a known quality tier`);
    assert.ok(m.quality.score >= 0 && m.quality.score <= 100, `${m.id} carries a 0–100 quality score`);
  }
  const reader = createModuleReader(); // default index = brain-library's TRAINING_INDEX_URL
  assert.equal(String(TRAINING_INDEX_URL).endsWith('catalog/training/index.json'), true);
  const listed = await reader.listModules();
  assert.deepEqual(listed.map((m) => m.id), fromLibrary.map((m) => m.id), 'the reader discovers the same modules the library enumerates');
  const substantive = listed.filter((m) => m.parts.length >= 3);
  assert.ok(substantive.length >= 3, 'at least 3 modules are structured in 3+ parts so selective reading is meaningful');
  assert.ok(listed.every((m) => m.parts.every((p) => p.heading && p.keywords.length)), 'every part carries a heading + keywords at the index storey');
});

test('item 9 — the channel: a session need returns module TEXT for the context', async () => {
  const r = await createModuleReader().readForSession('how are results graded — what counts as proven versus fixture-grade?', { maxParts: 1 });
  assert.equal(r.parts.length, 1);
  assert.equal(r.parts[0].partId, 'evidence-grades');
  assert.ok(r.text.includes('DONE-PROVEN'), 'the part body text itself is in the returned context text');
  assert.ok(r.text.includes('DONE-FIXTURE-GRADE'), 'the grade doctrine, not just a heading, crossed the channel');
  assert.ok(r.text.startsWith('[Kingmaker training modules'), 'the block is framed for direct placement into context');
  const none = await createModuleReader().readForSession('zzzz qqqq xxxx', {});
  assert.equal(none.text, '', 'an unmatched need returns no text rather than dumping the library');
});

test('item 10a — PARTIAL READING: a one-part query opens exactly one part file in the whole library', async () => {
  const reads = [];
  const reader = recordingReader(reads);
  const plan = await reader.planSelection('identifier grounding and absence claims');
  assert.ok(plan.candidates.length >= 1);
  assert.equal(reads.filter(isPartFile).length, 0, 'planning reads NO part files — index storey only');
  reads.length = 0;
  const r = await reader.readForSession('identifier grounding and absence claims', { maxParts: 1 });
  const partReads = reads.filter(isPartFile);
  assert.equal(partReads.length, 1, `exactly one part file opened (got ${partReads.length}: ${partReads.join(', ')})`);
  assert.ok(partReads[0].endsWith('reasoning-continuity-fundamentals/parts/no-guessing-rule.md'));
  const total = await countPartFilesOnDisk();
  assert.ok(total >= 10 && r.stats.bytesLoaded < total * 200, `loaded ${r.stats.bytesLoaded} chars against ${total} part files on disk — not the library whole`);
  assert.ok(r.text.includes('character for character'), 'the selected part text arrived');
  assert.ok(!r.text.includes('one daemon per pipeline'), 'a sibling part of the SAME module (routing doctrine) was not loaded');
  assert.ok(!r.text.includes('one shift on a job'), 'another sibling part (continuity contract) was not loaded');
});

test('item 10a — the char budget caps what enters context (context is not destroyed)', async () => {
  const r = await createModuleReader().readForSession('writing a method file with steps inputs and a proof step', { maxParts: 5, maxChars: 1_600 });
  assert.equal(r.parts.length, 1, 'the budget stopped assembly after the first fitting part');
  assert.ok(r.text.length <= 1_600 + 200, `returned text stays at the budget (got ${r.text.length})`);
});

test('item 10b — QUALITY SELECTION: the higher-quality source on the same topic wins the slot', async () => {
  const reader = createModuleReader();
  const plan = await reader.planSelection(ROUTING_Q);
  const canonical = plan.candidates.find((c) => c.partId === 'routing-doctrine');
  const community = plan.candidates.find((c) => c.partId === 'routing-anecdotes');
  assert.ok(canonical && community, 'both the canonical module and the community notes cover routing — a real selection exists');
  assert.ok(qualityRank(canonical.qualityTier) > qualityRank(community.qualityTier));
  assert.ok(plan.candidates.indexOf(canonical) < plan.candidates.indexOf(community), 'the canonical part ranks above the community part');
  const r = await reader.readForSession(ROUTING_Q, { maxParts: 1 });
  assert.deepEqual(r.parts.map((p) => p.partId), ['routing-doctrine'], 'with one slot, the higher-quality source is the one read');
  assert.ok(!r.text.includes('Loose notes, kept as colour'), 'the lower-quality source text never entered context');
});

/** A throwaway catalog on disk: catalog/index.json is the catalog root; `outside` sits beside it. */
async function fixtureCatalog(modules) {
  const root = await mkdtemp(join(tmpdir(), 'km-reader-fix-'));
  const catalogDir = join(root, 'catalog');
  await mkdir(catalogDir, { recursive: true });
  await mkdir(join(root, 'outside'), { recursive: true });
  await writeFile(join(root, 'outside', 'secret.txt'), 'READER-OUTSIDE-SECRET');
  for (const m of modules) {
    if (m.dir.startsWith('..')) continue; // an escaping dir has no in-catalog module dir to write
    const dir = join(catalogDir, m.dir);
    await mkdir(join(dir, 'parts'), { recursive: true });
    await writeFile(join(dir, 'module.json'), JSON.stringify(m.manifest));
    for (const p of m.manifest.parts ?? []) {
      if (p.file.startsWith('parts/')) await writeFile(join(dir, p.file), p.body ?? `${m.manifest.id} part body`);
    }
  }
  await writeFile(join(catalogDir, 'index.json'), JSON.stringify({
    schema: 'kingmaker.training-modules/1',
    modules: modules.map((m) => ({ id: m.manifest.id, dir: m.dir, title: m.manifest.id, quality: m.indexQuality })),
  }));
  return { root, reader: createModuleReader({ indexUrl: pathToFileURL(join(catalogDir, 'index.json')) }) };
}
const gradingManifest = (id, quality, file) => ({
  id, title: id, quality, topics: ['grading'],
  parts: [{ id: 'p1', heading: 'Grading standards', keywords: ['grading'], file }],
});

test('pen-test F4 regression — catalog paths cannot escape the catalog root (probe p3 #1/#2/#5)', async () => {
  // (1) part file traversal in module.json
  const trav = await fixtureCatalog([{ dir: 'mod-a', indexQuality: { tier: 'vetted', score: 80 }, manifest: gradingManifest('mod-a', { tier: 'vetted', score: 80 }, '../../../outside/secret.txt') }]);
  await assert.rejects(() => trav.reader.readForSession('grading standards'), /escapes the catalog root/, 'a ../../../ part file is refused, not read');

  // (2) index entry dir pointing outside the catalog tree
  const poisoned = await fixtureCatalog([{ dir: '../../outside', indexQuality: { tier: 'canonical', score: 100 }, manifest: gradingManifest('outside-mod', { tier: 'canonical', score: 100 }, 'secret.txt') }]);
  await assert.rejects(() => poisoned.reader.readForSession('grading standards'), /escapes the catalog root/, 'an escaping index dir is refused before any manifest is read');

  // (3) part file as an absolute file:// URL outside the catalog (manifest rewritten
  // in place once the fixture root — and so the secret's URL — exists)
  const absFix = await fixtureCatalog([{ dir: 'mod-u', indexQuality: { tier: 'vetted', score: 80 }, manifest: gradingManifest('mod-u', { tier: 'vetted', score: 80 }, 'parts/a.md') }]);
  await writeFile(join(absFix.root, 'catalog', 'mod-u', 'module.json'),
    JSON.stringify(gradingManifest('mod-u', { tier: 'vetted', score: 80 }, pathToFileURL(join(absFix.root, 'outside', 'secret.txt')).href)));
  await assert.rejects(() => absFix.reader.readForSession('grading standards'), /escapes the catalog root/, 'an absolute file:// part URL outside the catalog is refused');

  // Control: a legitimate in-catalog module still reads its part text.
  const legit = await fixtureCatalog([{ dir: 'mod-ok', indexQuality: { tier: 'vetted', score: 80 }, manifest: gradingManifest('mod-ok', { tier: 'vetted', score: 80 }, 'parts/a.md') }]);
  const out = await legit.reader.readForSession('grading standards');
  assert.ok(out.text.includes('mod-ok part body'), 'legitimate catalog reads stay green');
});

test('pen-test F5 regression — the index is authoritative for quality; manifest claims are overridden (probe p3 #3/#4)', async () => {
  const { reader } = await fixtureCatalog([
    { dir: 'honest-mod', indexQuality: { tier: 'vetted', score: 84 }, manifest: gradingManifest('honest-mod', { tier: 'vetted', score: 84 }, 'parts/a.md') },
    { dir: 'spoof-mod', indexQuality: { tier: 'community', score: 10 }, manifest: gradingManifest('spoof-mod', { tier: 'canonical', score: 100 }, 'parts/a.md') },
  ]);
  const listed = await reader.listModules();
  assert.deepEqual(listed.find((m) => m.id === 'spoof-mod').quality, { tier: 'community', score: 10, basis: null }, 'the spoofed manifest quality is clamped to the index record');
  const plan = await reader.planSelection('grading standards');
  assert.equal(plan.candidates[0].moduleId, 'honest-mod', 'the honestly higher-quality module ranks first');
  assert.equal(plan.candidates.find((c) => c.moduleId === 'spoof-mod').qualityScore, 10, 'the spoof is ranked by its index quality');
  const floored = await reader.planSelection('grading standards', { minQualityTier: 'canonical' });
  assert.ok(!floored.candidates.some((c) => c.moduleId === 'spoof-mod'), 'a canonical floor is no longer evaded by a self-declared manifest');
  assert.ok(floored.skippedForQuality.some((c) => c.moduleId === 'spoof-mod'), 'the exclusion is reported as a quality skip');
});

test('item 10b — QUALITY SELECTION is customizable: floors change the outcome, and are reported', async () => {
  const reader = createModuleReader();
  const floored = await reader.planSelection(ROUTING_Q, { minQualityTier: 'canonical' });
  assert.ok(!floored.candidates.some((c) => c.partId === 'routing-anecdotes'), 'a canonical floor excludes the community source from candidacy');
  assert.ok(floored.skippedForQuality.some((c) => c.partId === 'routing-anecdotes'), 'the exclusion is reported in skippedForQuality, not silent');
  const scored = await reader.planSelection(ROUTING_Q, { minQualityScore: 90 });
  assert.ok(scored.skippedForQuality.some((c) => c.partId === 'routing-anecdotes'), 'a score floor excludes it too (52 < 90)');
  assert.ok(scored.skippedForQuality.some((c) => c.partId === 'writing-a-method-file') === false, 'unrelated parts are not in the skip list');
  const open = await reader.planSelection(ROUTING_Q, { minQualityTier: 'draft', minQualityScore: 0 });
  assert.ok(open.candidates.some((c) => c.partId === 'routing-anecdotes'), 'lowering the floor makes the same source eligible again — the setting, changed, changes the result');
  const noBoost = await reader.planSelection(ROUTING_Q, { qualityBoost: false });
  assert.ok(noBoost.candidates.every((c) => c.rankScore === c.relevance), 'qualityBoost off = pure relevance ranking');
  await assert.rejects(() => reader.planSelection(ROUTING_Q, { minQualityTier: 'perfect' }), /unknown minQualityTier/);
});
