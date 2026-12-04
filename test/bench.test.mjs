// test/bench.test.mjs — validates the bench's records against the bench's own rules:
// every kit record is complete (BOM non-empty, class label set, Solomon flag present),
// no kit or listing record carries a sale price, the provisioning method names the
// two-key flow + activation-born mesh, and the acceptance method names the full loop.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const readJson = (p) => JSON.parse(readFileSync(join(root, p), 'utf8'));
const readText = (p) => readFileSync(join(root, p), 'utf8');

const index = readJson('kits/kits.json');
const kits = index.kits.map((k) => readJson(`kits/${k.file}`));

test('kits index names exactly the kits on disk', () => {
  const files = readdirSync(join(root, 'kits')).filter((f) => f.endsWith('.json') && f !== 'kits.json').sort();
  assert.deepEqual(index.kits.map((k) => k.file).sort(), files);
  assert.equal(kits.length, 3);
});

for (const kit of kits) {
  test(`kit ${kit.id}: complete record`, () => {
    assert.ok(Array.isArray(kit.bom) && kit.bom.length > 0, 'BOM non-empty');
    for (const part of kit.bom) {
      assert.ok(part.part && part.spec && part.qty >= 1, `BOM line complete: ${part.part}`);
    }
    assert.ok(kit.class === 'tether' || kit.class === 'origin', 'class label set (tether|origin)');
    assert.ok(Array.isArray(kit.assemblyNotes) && kit.assemblyNotes.length > 0, 'assembly notes present');
    assert.equal(kit.line, 'kingmaker');
  });

  test(`kit ${kit.id}: K/S separation flags present and honest`, () => {
    assert.ok('solomonEligible' in kit, 'Solomon flag present');
    assert.equal(kit.solomonEligible, false, 'no bench kit is Solomon-class');
    assert.match(kit.solomonNote, /NOT-SOLOMON-CLASS/);
    assert.match(kit.solomonNote, /PRICING-STUDY-V2/, 'cites the Solomon pricing study instead of inventing a Solomon offer');
  });

  test(`kit ${kit.id}: no sale price; cost basis labeled as cost basis`, () => {
    assert.equal(kit.price, null, 'sale price is null (owner-set)');
    assert.ok(kit.costBasis, 'cost basis recorded');
    assert.match(kit.costBasis.note, /never a sale price/);
    assert.ok(kit.priceStatus, 'price re-verify status recorded');
  });
}

test('origin-floor carries the spec floor lines and the recorded street range', () => {
  const floor = kits.find((k) => k.id === 'origin-floor');
  const bomText = JSON.stringify(floor.bom);
  assert.match(bomText, /32 GB DDR5/);
  assert.match(bomText, /1 TB NVMe/);
  assert.match(bomText, /780M/);
  assert.match(bomText, /HS-class/);
  assert.deepEqual(floor.costBasis.streetRangeUSD, [410, 550]);
  assert.equal(floor.costBasis.asOf, '2026-10-28');
});

test('tether node is sold only as a tethered node', () => {
  const tether = kits.find((k) => k.id === 'tether-node');
  assert.equal(tether.class, 'tether');
  assert.match(tether.classNote, /never as a standalone Kingmaker/);
  assert.match(JSON.stringify(tether.bom), /8 GB/);
});

test('listing drafts: K Office record shape, price null, cost basis never a price', () => {
  const files = readdirSync(join(root, 'listings')).filter((f) => f.endsWith('.json'));
  assert.equal(files.length, kits.length);
  for (const f of files) {
    const listing = readJson(`listings/${f}`);
    assert.equal(listing.price, null, `${f}: sale price null (OWNER-SET)`);
    assert.equal(listing.baseCost, null, `${f}: no invented base cost`);
    assert.equal(listing.status, 'draft');
    assert.equal(listing.tier, 'hardware');
    assert.equal(listing.line, 'kingmaker');
    assert.equal(listing.solomonEligible, false);
    assert.ok(kits.some((k) => k.id === listing.kitRef), `${f}: kitRef resolves to a kit record`);
    if (listing.costBasis.streetRangeUSD) {
      assert.match(listing.costBasis.note, /never the sale price/);
    }
  }
});

test('provisioning method names the two-key flow and the activation-born mesh', () => {
  const m = readText('methods/bench-provision.md');
  assert.match(m, /two-key/);
  assert.match(m, /npm install command/);
  assert.match(m, /matching hash for this device/);
  assert.match(m, /Headscale control plane comes up ON THIS UNIT/);
  assert.match(m, /mesh:join/);
});

test('acceptance method names the full fresh-install loop as the exit gate', () => {
  const m = readText('methods/bench-accept.md');
  for (const step of ['Download', 'Install', 'Read', 'Replicate', 'Ask', 'Improve']) {
    assert.match(m, new RegExp(`\\*\\*${step}\\.\\*\\*`), `loop step named: ${step}`);
  }
  assert.match(m, /does not leave the bench until the loop passes on that unit|does not ship on provisioning alone|A kit does not leave the bench/);
  assert.match(m, /ronin\.hardware-bench\/acceptance\/1/, 'per-unit acceptance file shape present');
});

test('unit ledger spec carries serial, kit, acceptance result, ship state', () => {
  const spec = readText('ledger/unit-record.md');
  for (const field of ['"serial"', '"kit"', '"acceptance"', '"shipState"', 'RB-<KIT>-<YYYYMMDD>-<SEQ>']) {
    assert.ok(spec.includes(field), `unit record field documented: ${field}`);
  }
  assert.ok(existsSync(join(root, 'ledger/units.jsonl')), 'units.jsonl exists');
  const lines = readText('ledger/units.jsonl').split('\n').filter((l) => l.trim());
  for (const line of lines) {
    const unit = JSON.parse(line);
    assert.equal(unit.schema, 'ronin.hardware-bench/unit/1');
    assert.ok(unit.serial && unit.kit && unit.shipState, 'unit record carries serial, kit, ship state');
  }
});
