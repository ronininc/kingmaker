// Tests for the Brain Library's Data Sets surface (lib/brain-library-datasets.mjs): the catalog rendered
// as the Launcher Data Sets section's Kingmaker Brain Library dataset — everything streamable or
// downloadable, per-item download/stream actions, audience (exposure) filtering, and no pay gate.
// Fixture catalog: test/fixtures/module-reader/library.json (the catalog's real shape at fixture scale).
// Run: node --test test/brain-library-datasets.test.mjs
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { brainLibraryDataset, brainLibraryItems, datasetsAction, renderDatasetsList } from '../lib/brain-library-datasets.mjs';

const FIXTURES = join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'module-reader');
const library = JSON.parse(await readFile(join(FIXTURES, 'library.json'), 'utf8'));
const items = brainLibraryItems(library);
const byId = (id) => items.find((i) => i.id === id);

test('the list reflects the catalog: models with roles/classes/sizes, apps, modules, methods', () => {
  const granite = byId('model:granite4.1:3b');
  assert.ok(granite.detail.includes('reasoning · 8 GB'), `class/role detail from the catalog, got: ${granite.detail}`);
  assert.equal(granite.sizeBytes, 2_100_000_000);
  assert.equal(granite.sha256, 'a'.repeat(64));
  assert.deepEqual(granite.modes, ['download', 'stream']);
  assert.equal(byId('model:qwen3.6-27b-heretic').modes.join(','), 'stream',
    'a pointer-only model (no redistributable weights) can stream but not download from the library');
  assert.ok(byId('application:MoneyPrinterTurbo'));
  assert.equal(byId('application:MoneyPrinterTurbo').version, '1.2.0');
  assert.ok(byId('module:crm-operations'));
  const cad = byId('method:cad-bracket');
  assert.ok(cad, 'method files are listed as streamable/downloadable items');
  assert.ok(cad.detail.includes('for OpenCAD'));
});

test('knowledge and methods stream through Kingmaker; the rest through the feed', () => {
  assert.equal(byId('module:crm-operations').streamThrough, 'kingmaker');
  assert.equal(byId('method:node-enlist').streamThrough, 'kingmaker');
  assert.equal(byId('model:granite4.1:3b').streamThrough, null);
  const stream = datasetsAction(byId('module:crm-operations'), 'stream');
  assert.equal(stream.via, 'kingmaker');
  assert.equal(stream.cache, 'on-demand');
});

test('download means a pinned local copy, verified on arrival', () => {
  const dl = datasetsAction(byId('module:crm-operations'), 'download');
  assert.equal(dl.verify, 'sha256');
  assert.equal(dl.pin, byId('module:crm-operations').sha256);
  assert.equal(dl.dest, 'module-root');
  assert.equal(datasetsAction(byId('model:granite4.1:3b'), 'download').dest, 'weights-store');
  assert.throws(() => datasetsAction(byId('model:qwen3.6-27b-heretic'), 'download'), /does not offer "download"/);
});

test('audience is exposure: owner items are not listed on a member surface', () => {
  const member = brainLibraryItems(library, { audience: 'member' });
  const ids = member.map((i) => i.id);
  for (const id of ['module:crm-operations', 'module:crm-field-notes', 'module:doctrine-core', 'method:cad-bracket']) {
    assert.ok(!ids.includes(id), `${id} (audience owner) hidden from a member surface`);
  }
  for (const id of ['module:vision-playbook', 'method:node-enlist', 'model:granite4.1:3b', 'application:MoneyPrinterTurbo']) {
    assert.ok(ids.includes(id), `${id} still listed for members`);
  }
});

test('no pay gate anywhere in the surface', () => {
  const serialized = JSON.stringify(items);
  assert.ok(!/"(price|entitlement|checkout|paywall|subscription)"/i.test(serialized),
    'no payment or entitlement field exists on any listed item');
  for (const i of items) assert.ok(Array.isArray(i.modes) && i.modes.length >= 1, `${i.id} offers at least stream`);
});

test('the dataset entry matches the GET /admin/datasets shape, catalog attached', () => {
  const ds = brainLibraryDataset(library);
  assert.equal(ds.id, 'brain-library');
  assert.equal(ds.name, 'Kingmaker Brain Library');
  assert.equal(ds.source, 'brain-library');
  assert.equal(ds.connector, 'Kingmaker');
  assert.equal(ds.items, items.length);
  assert.equal(ds.syncStatus, 'ok');
  assert.ok(ds.bytes > 2_000_000_000, 'bytes sum the catalog sizes');
  assert.equal(ds.catalog.length, items.length);
  const memberDs = brainLibraryDataset(library, { audience: 'member' });
  assert.ok(memberDs.items < ds.items, 'the member-facing count excludes owner items');
});

test('the rendered list reads as the section shows it', () => {
  const text = renderDatasetsList(items);
  assert.ok(text.includes('## Models & weights'));
  assert.ok(text.includes('## Method files'));
  assert.ok(text.includes('cad-bracket v1.1.0'));
  assert.ok(text.includes('[download / stream via kingmaker]'));
  assert.ok(text.includes('granite4.1:3b'));
});
