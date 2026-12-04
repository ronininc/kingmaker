#!/usr/bin/env tsx
// M1-2 — the read snapshot must INGEST live modifier-group data so the write
// lane can validate against something real. Everything here is about parsing a
// genuine Clover /items?expand=modifierGroups response faithfully and FAIL-SOFT:
// unusable rows are dropped, and a missing field stays undefined — never
// fabricated into a plausible-looking 0.

import assert from 'node:assert/strict';
import { parseCloverItemsToSnapshot } from '../../server/src/connectors/clover-snapshot-runtime.js';

// A realistic Clover REST body: the `{ elements: [...] }` list envelope, groups
// carrying maxAllowed/minRequired, and modifiers nested under modifiers.elements.
const body = {
  elements: [
    {
      id: 'ITM1', name: 'Burger', price: 1200, hidden: false,
      modifierGroups: {
        elements: [
          {
            id: 'MG1', name: 'Cheese', maxAllowed: 2, minRequired: 0,
            modifiers: { elements: [
              { id: 'MOD1', name: 'Cheddar', price: 50 },
              { id: 'MOD2', name: 'Swiss', price: 75 },
              { id: 'MOD3', name: '   ' }, // blank-name modifier — must be dropped
            ] },
          },
          {
            // No maxAllowed at all — must stay undefined, never invented as 0.
            id: 'MG2', name: 'Sauce', minRequired: 1,
            modifiers: { elements: [{ id: 'MOD4', name: 'Ketchup' }] },
          },
          { id: 'MG3', name: '   ', maxAllowed: 3, modifiers: { elements: [] } }, // blank-name group — dropped
        ],
      },
    },
    {
      // A second item whose modifier groups come as a BARE array (not enveloped),
      // and whose options are a bare array too — the parser tolerates both shapes.
      id: 'ITM2', name: 'Fries',
      modifierGroups: [
        { id: 'MG4', name: 'Size', maxSelections: 1, options: [{ id: 'MOD5', name: 'Small' }, { id: 'MOD6', name: 'Large' }] },
      ],
    },
    { id: 'ITM3', name: 'Water' }, // no modifierGroups key at all — must yield []
  ],
};

async function main(): Promise<void> {
  let passed = 0;

  const snap = parseCloverItemsToSnapshot(body, { merchantId: 'M1', merchantName: 'Test Kitchen' });

  // CMGI-01: modifier groups are actually ingested (previously always []).
  const burger = snap.items.find((i) => i.itemId === 'ITM1');
  assert.ok(burger, 'burger item must parse');
  assert.equal(burger!.modifierGroups.length, 2, 'the blank-name group must be dropped, leaving 2');
  const cheese = burger!.modifierGroups.find((g) => g.modifierGroupId === 'MG1');
  assert.ok(cheese, 'the Cheese group must be present with its id');
  assert.equal(cheese!.label, 'Cheese');
  assert.equal(cheese!.maxSelections, 2, 'maxAllowed -> maxSelections');
  assert.equal(cheese!.minSelections, 0, 'minRequired -> minSelections');
  console.log('PASS CMGI-01 modifier groups ingest with id, label, and max/min selections');
  passed += 1;

  // CMGI-02: the modifiers ("options") ingest, with id -> optionId and price -> priceCents;
  // a blank-name modifier is dropped.
  assert.equal(cheese!.options.length, 2, 'the blank-name modifier must be dropped');
  assert.deepEqual(cheese!.options[0], { label: 'Cheddar', optionId: 'MOD1', priceCents: 50 });
  assert.deepEqual(cheese!.options[1], { label: 'Swiss', optionId: 'MOD2', priceCents: 75 });
  console.log('PASS CMGI-02 modifier options ingest (id->optionId, price->priceCents) and blanks drop');
  passed += 1;

  // CMGI-03: fail-soft — a group with no maxAllowed keeps maxSelections UNDEFINED,
  // never a fabricated 0; a modifier with no price keeps priceCents undefined.
  const sauce = burger!.modifierGroups.find((g) => g.modifierGroupId === 'MG2');
  assert.ok(sauce);
  assert.equal(sauce!.maxSelections, undefined, 'a missing max must not be invented');
  assert.equal(sauce!.minSelections, 1);
  assert.equal(sauce!.options[0].priceCents, undefined, 'a missing price must not be invented as 0');
  assert.equal(sauce!.options[0].optionId, 'MOD4');
  console.log('PASS CMGI-03 missing max-selections and price stay undefined (never fabricated)');
  passed += 1;

  // CMGI-04: bare-array modifierGroups/options are tolerated; the fixture-style
  // maxSelections/minSelections field names are accepted alongside Clover's.
  const fries = snap.items.find((i) => i.itemId === 'ITM2');
  assert.ok(fries);
  assert.equal(fries!.modifierGroups.length, 1);
  assert.equal(fries!.modifierGroups[0].maxSelections, 1);
  assert.equal(fries!.modifierGroups[0].options.length, 2);
  console.log('PASS CMGI-04 bare-array groups/options and fixture field names parse the same');
  passed += 1;

  // CMGI-05: an item with no modifier groups yields [], and a JSON STRING body
  // parses identically to an object body (the read path may hand either).
  const water = snap.items.find((i) => i.itemId === 'ITM3');
  assert.ok(water);
  assert.deepEqual(water!.modifierGroups, [], 'no groups means an empty array, not a crash');
  const fromString = parseCloverItemsToSnapshot(JSON.stringify(body), { merchantId: 'M1' });
  assert.equal(fromString.items.find((i) => i.itemId === 'ITM1')!.modifierGroups.length, 2);
  console.log('PASS CMGI-05 no-group items yield [] and a JSON-string body parses the same');
  passed += 1;

  console.log(`clover modifier-group ingest PASS (${passed}/5)`);
}
main().catch((e) => { console.error(e instanceof Error ? e.stack : e); process.exit(1); });
