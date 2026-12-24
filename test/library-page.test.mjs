// The Brain Library is brought up to date without losing anything, and its page says what its data has
// (lib/brain-library.mjs mergeLibrary, lib/library-page.mjs, scripts/brain-library.mjs build and page).
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { LIBRARY_SCHEMA, buildLibrary, mergeLibrary, picksFor } from '../lib/brain-library.mjs';
import { updateNotice, updatePage } from '../lib/library-page.mjs';

const JEV = 'zefancai/open-jev-2b:merged-abliterated', WRITER = 'huihui_ai/qwen3-abliterated:8b';
const model = (tag, more = {}) => ({ tag, slug: tag.replace(/[^a-z0-9.]+/gi, '-').toLowerCase(), from: tag, base: null, license: null, kind: 'stock', redistributable: false, note: null, capabilities: ['completion'], picks: [], status: 'option', bench: [], weights: null, ...more });
/** As it is published: more in it than Kingmaker's own table knows. */
const published = () => ({
  schema: LIBRARY_SCHEMA, repo: 'ronininc/kingmaker-brain-library', license: 'the owner\'s', updatedAt: '2026-12-20T09:14:42Z', source: 'by hand',
  devices: [{ id: 'm1-8gb', chip: 'M1', ramGb: 8, bandwidthGBs: 68, macs: 'MacBook Air', class: 8, pack: '8' }],
  classes: [8, 16, 64].map((c) => ({ class: c, pack: `${c} GB · Pack`, label: `${c} GB`, roles: { writer: WRITER, scanner: JEV }, maxResidentGb: 7.5, context: 8192, concurrent: 2, voice: c === 8 ? 'off' : 'on', pictures: c > 8, status: c === 64 ? 'estimate' : 'measured', measuredOn: c === 64 ? [] : ['m5-pro-24gb.json'] })),
  models: [
    model(WRITER, { kind: 'abliterated', license: 'apache-2.0', redistributable: true, from: 'huihui-ai/Qwen3-8B-abliterated', base: 'Qwen/Qwen3-8B', picks: [{ class: 16, role: 'writer' }], status: 'pick', weights: { release: 'model-writer' }, bench: [{ file: 'a.json', context: 8192, tokS: 40, holdsGb: 5.2, fits: false, why: 'holds 9.1 GB > 7.5 GB' }] }),
    model(JEV, { kind: 'merged-model', license: 'apache-2.0', redistributable: true, from: 'the merge', changes: 'merged by us.', capabilities: ['scoring'], picks: [{ class: 8, role: 'scanner' }], status: 'pick', summary: 'Works after the big model.', checked: { on: '2026-12-24', result: 'Sorted 11 of 12 texts' }, weights: { release: 'model-jev' }, package: { head: 'kept' } }),
    model('hf.co/someone/Listed-By-Hand-9B-GGUF:Q4_K_M'),
  ],
  bigOptions: [{ tag: 'Big-One', slug: 'big-one', kind: 'stock', license: 'mit', from: 'x/Big-One', params: '422B', context: '1M advertised; not verified', forRamGb: [], files: [], runtime: 'servers', note: 'long note', summary: 'Short words.', status: 'option', links: ['https://example.org/big'] },
    { tag: 'Two-Repos', slug: 'two-repos', kind: 'abliterated', license: 'mit', from: 'y/Open-One', gguf: 'z/Open-One-GGUF', params: '9B', context: '1M tokens', forRamGb: [96, 128], files: [{ quant: 'Q4', gb: 50 }], runtime: 'llama.cpp', note: 'All there is to say.', status: 'option', links: ['https://huggingface.co/y/Closed-One', 'https://huggingface.co/y/Open-One', 'https://huggingface.co/z/Open-One-GGUF/tree/main', 'https://example.org/notes'] }],
  applications: [{ id: 'app', name: 'App', version: '1.2', summary: 'Does things.', license: 'MIT', source: 'https://example.org/app', upstreamCommit: 'c8dbf96e9dfee43b30f7c3f440175d6bd4de61de' }],
  skills: [{ id: 'review', name: 'Source review', summary: 'Review a source.' }], bench: ['a.json'],
});
const PAGE = `<p>picture</p>

# Kingmaker Brain Library

The owner's words, | even with a bar |.

## The stack

| a | table |
|---|---|
| of | their own |

## Picks per Mac class

| Pack | Macs |
|---|---|
| old | row |

Words after the table.

## Models

Words before it.

| Model |
|---|
| \`gone\` |

## Install a pick with Kingmaker

as it was
`;

test('bringing the library up to date loses nothing that is published', () => {
  const lib = published(), run = { host: { chip: 'Apple M5 Pro', ramGb: 24 }, results: [{ model: WRITER, context: 4096, speed: { genTokS: 50 }, memory: { steadyRssGb: 5 } }, { model: 'hf.co/new/Fresh-4B-GGUF:Q4_K_M', context: 4096 }] };
  const built = buildLibrary({ benches: { 'b.json': run }, capabilities: { [WRITER]: ['completion', 'tools'] }, source: 'a build', now: '2027-01-01T00:00:00Z' });
  assert.ok(!built.models.some((m) => m.tag === JEV) && !built.classes, 'the build on its own knows neither Jev nor the sizes');
  const next = mergeLibrary(lib, built), of = (tag) => next.models.find((m) => m.tag === tag);
  for (const m of lib.models) assert.ok(of(m.tag), `${m.tag} is still there`);
  assert.deepEqual(of(JEV), lib.models[1], 'Jev exactly as published'); assert.deepEqual(next.classes, lib.classes); assert.deepEqual(next.applications, lib.applications); assert.deepEqual(next.skills, lib.skills); assert.equal(next.license, lib.license);
  assert.ok(next.bigOptions.some((o) => o.tag === 'Big-One') && next.bigOptions.length > 1, 'their big one, and the ones the build knows');
  assert.deepEqual(next.devices[0], lib.devices[0]); assert.ok(next.devices.length > 50); assert.equal(next.floor, undefined, 'one way of picking, not two');
  assert.deepEqual(of(WRITER).bench[0], lib.models[0].bench[0], 'a published run as it was judged'); assert.deepEqual([of(WRITER).bench.length, of(WRITER).bench[1].file, of(WRITER).bench[1].tokS], [2, 'b.json', 50], 'and the new one beside it'); assert.deepEqual(of(WRITER).capabilities, ['completion', 'tools']); assert.deepEqual(of(WRITER).picks, lib.models[0].picks); assert.deepEqual(of(WRITER).weights, { release: 'model-writer' });
  assert.deepEqual([of('hf.co/new/Fresh-4B-GGUF:Q4_K_M').status, of('hf.co/new/Fresh-4B-GGUF:Q4_K_M').picks], ['option', []]); assert.ok(next.models.filter((m) => m.status === 'pick').length === 2, 'picks change only by review');
  assert.deepEqual(next.bench, ['a.json', 'b.json']); assert.equal(next.source, 'a build'); assert.equal(next.updatedAt, '2027-01-01T00:00:00Z');
  assert.equal(mergeLibrary({ models: [] }, built), built); assert.equal(mergeLibrary(null, built), built); assert.ok(mergeLibrary(built, built).floor, 'a library with one floor keeps it');
});

test('the page has every table as the data has it, and the owner\'s words stay', () => {
  const lib = published(), page = updatePage(PAGE, lib);
  for (const m of lib.models) assert.ok(page.includes(`\`${m.tag.replace(/^(huihui_ai|hf\.co)\//, '')}\``), `${m.tag} is on the page`);
  assert.match(page, /\| Pack \| Macs \| Writer \| Decisions and scanning \|/); assert.ok(!page.includes('| old | row |') && !page.includes('`gone`'));
  assert.match(page, /`zefancai\/open-jev-2b:merged-abliterated`<br><small>Works after the big model\.<\/small> \| merged-model \| apache-2\.0 \| pick \(8 GB scanner\) \| \[model-jev\]\([^)]+\/model-jev\) \| Sorted 11 of 12 texts \(2026-12-24\) \|/);
  assert.match(page, /\[Big-One\]\(https:\/\/example\.org\/big\)<br><small>422B, context 1M advertised; not verified\. Short words\.<\/small> \| mit \| no Mac \| — \| servers \|/);
  assert.match(page, /\[Two-Repos\]\(https:\/\/huggingface\.co\/y\/Open-One\) · \[GGUF\]\(https:\/\/huggingface\.co\/z\/Open-One-GGUF\/tree\/main\)<br><small>9B, 1M tokens context\. All there is to say\.<\/small> \| mit \| 96 \/ 128 GB Macs \| Q4 50 GB \| llama\.cpp \|/, 'the repo it names, not the closed one before it');
  assert.match(page, /App<br><small>Does things\.<\/small> \| 1\.2 \| MIT \| \[commit c8dbf96e\]/); assert.match(page, /\[Source review\]\(skills\/review\/SKILL\.md\)/);
  for (const kept of ['<p>picture</p>', 'The owner\'s words, | even with a bar |.', '| of | their own |', 'Words after the table.', 'Words before it.', '\nas it was\n']) assert.ok(page.includes(kept), kept);
  assert.deepEqual([...page.matchAll(/^## (.+)$/gm)].map((m) => m[1]), ['The stack', 'Picks per Mac class', 'Models', 'Every Mac', 'For bigger Macs (options, not measured here)', 'Applications', 'Skills', 'Install a pick with Kingmaker']);
  assert.equal(updatePage(page, lib), page, 'written twice, the same');
  const more = { ...lib, models: [...lib.models, model('new/one:1b')] }; assert.equal(updatePage(page, more).replace(/\| `new\/one:1b`.*\n/, ''), page, 'one model more is one row more');
});

test('the notices name every model the library may keep a copy of, and what was changed', () => {
  const old = '# Notices\n\nWords.\n\n- `old/one:1b`: mit. From x. Changes: none.\n\nMore words.\n', said = updateNotice(old, published());
  assert.equal(said, `# Notices\n\nWords.\n\n- \`${WRITER}\`: apache-2.0. From huihui-ai/Qwen3-8B-abliterated, based on Qwen/Qwen3-8B. Changes: abliteration or quantization by the builders named, not by Ronin Inc.\n- \`${JEV}\`: apache-2.0. From the merge. Changes: merged by us.\n\nMore words.\n`);
  assert.equal(updateNotice(said, published()), said);
});

test('the picks for a Mac: its own size, the next smaller one, or the one floor', () => {
  const lib = published();
  for (const [ram, size] of [[8, 8], [16, 16], [18, 16], [36, 16], [512, 64], [4, 8]]) assert.equal(picksFor(lib, ram).size, size, `${ram} GB`);
  assert.equal(picksFor(lib, 24).roles.scanner, JEV); assert.deepEqual(picksFor(buildLibrary(), 24), { size: null, roles: buildLibrary().floor.roles });
});

test('the command: build keeps the library whole, page --check says when the page is behind', { timeout: 60_000 }, (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'km-library-')); t.after(() => rmSync(dir, { recursive: true, force: true }));
  const run = (...args) => spawnSync(process.execPath, [fileURLToPath(new URL('../scripts/brain-library.mjs', import.meta.url)), ...args], { encoding: 'utf8' }), put = (f, text) => writeFileSync(join(dir, f), text), got = (f) => readFileSync(join(dir, f), 'utf8');
  put('library.json', JSON.stringify(published())); put('README.md', PAGE); mkdirSync(join(dir, 'schema')); put('schema/library.schema.json', '{"the":"published one"}'); put('CONTRIBUTING.md', 'the owner\'s rules');
  const behind = run('page', dir, '--check'); assert.equal(behind.status, 1); assert.match(behind.stderr, /README\.md is behind/); assert.equal(got('README.md'), PAGE, 'checking changes nothing');
  assert.equal(run('page', dir).status, 0); assert.equal(run('page', dir, '--check').status, 0); assert.match(got('README.md'), /open-jev/); assert.match(got('NOTICE.md'), /open-jev/);
  const built = run('build', dir); assert.equal(built.status, 0, built.stderr); assert.match(built.stdout, /picks for 3 Mac sizes/);
  const lib = JSON.parse(got('library.json')); assert.deepEqual(lib.models.find((m) => m.tag === JEV), published().models[1]); assert.ok(lib.models.length > 30); assert.equal(lib.applications.length, 1);
  assert.equal(got('schema/library.schema.json'), '{"the":"published one"}'); assert.equal(got('CONTRIBUTING.md'), 'the owner\'s rules'); assert.equal(run('page', dir, '--check').status, 0, 'and the page came along');
});
