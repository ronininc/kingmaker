#!/usr/bin/env tsx
// UNIVERSAL SOURCE MAPPING — proves the mapping engine is domain-NEUTRAL: the SAME
// applyMappingSpec() call, driven only by a declarative spec, maps a restaurant menu sheet
// into Clover-item records AND a senior-community lead sheet into CRM outreach records.
// No vertical logic lives in the engine — so nothing is hardcoded to any one business model.
// It also proves fail-closed behaviour: spacer/continuation/blank rows are SURFACED as
// warnings and skipped, never silently dropped or written as garbage.

import assert from 'node:assert/strict';
import { applyMappingSpec, type MappingSpec } from '../../server/src/runtime/structured-source-mapping.js';

let passed = 0;
const check = (name: string, fn: () => void) => { fn(); passed += 1; console.log(`  PASS ${name}`); };

// ── Domain 1: a real Orosolu menu-sheet shape (La Carreta De Lily columns). ──
const menuRows = [
  { CATEGORY: 'AGUAS', ITEM: 'Agua De Botella', MODIFIER: 'N/A', PRICE: '$1.99', 'ENGLISH DESCRIPTION': 'Bottled water, ready to drink.' },
  { CATEGORY: '', ITEM: 'Agua de Coco', MODIFIER: 'N/A', PRICE: '$1.99', 'ENGLISH DESCRIPTION': 'Fresh, natural coconut water.' },
  { CATEGORY: '', ITEM: 'Agua Fresca', MODIFIER: 'SIZE // MODIFIER: FLAVORS/ ICE', PRICE: '$4.99', 'ENGLISH DESCRIPTION': 'cup of fresh fruit water.' },
  { CATEGORY: '', ITEM: '', MODIFIER: 'FUNCTION: HORCHATA, LIMONADA, JAMAICA', PRICE: '$5.99' }, // continuation row, no ITEM
  { CATEGORY: 'FRAPPE', ITEM: 'Frappe Mocha', MODIFIER: 'N/A', PRICE: '$9.99' },
];

const menuSpec: MappingSpec = {
  id: 'orosolu-menu-to-clover-items',
  description: 'Map an Orosolu menu sheet into Clover item records',
  carryDownColumns: ['CATEGORY'],
  requireTargetField: 'label',
  fields: [
    { to: 'category', from: 'CATEGORY', transforms: ['trim'] },
    { to: 'label', from: 'ITEM', transforms: ['collapseSpace'] },
    { to: 'priceCents', from: 'PRICE', transforms: ['moneyToCents'] },
    { to: 'descriptionEn', from: 'ENGLISH DESCRIPTION', transforms: ['trim'] },
  ],
};

// ── Domain 2: a real senior-community lead-sheet shape (DMG East Mesa columns). ──
const leadRows = [
  { Tier: 'A', 'Community Name': 'Brookdale Baywood', Category: 'Assisted Living', Phone: '(480) 985-5778' },
  { Tier: '', 'Community Name': 'Brookdale East Mesa', Category: 'Assisted Living', Phone: '(480) 832-1300' },
  { Tier: 'B', 'Community Name': 'Fountain of the Sun', Category: '55+ Active Adult', Phone: 'Verify (HOA office)' },
  { Tier: '', 'Community Name': '', Phone: '' }, // blank spacer row
];

const leadSpec: MappingSpec = {
  id: 'senior-leads-to-crm-outreach',
  description: 'Map a senior-community lead sheet into CRM outreach records',
  carryDownColumns: ['Tier'],
  requireTargetField: 'business',
  fields: [
    { to: 'tier', from: 'Tier', transforms: ['upper'] },
    { to: 'business', from: 'Community Name', transforms: ['collapseSpace'] },
    { to: 'category', from: 'Category', transforms: ['trim'] },
    { to: 'phone', from: 'Phone', transforms: ['trim'] },
    { to: 'channel', constant: 'outreach' },
  ],
};

function main(): void {
  const menu = applyMappingSpec(menuRows, menuSpec);
  const leads = applyMappingSpec(leadRows, leadSpec);

  check('USM-01 menu: 4 real items mapped, continuation row skipped', () => {
    assert.equal(menu.mapped.length, 4);
    assert.equal(menu.skipped, 1);
    assert.deepEqual(menu.mapped.map((m) => m.label), ['Agua De Botella', 'Agua de Coco', 'Agua Fresca', 'Frappe Mocha']);
  });

  check('USM-02 menu: CATEGORY carries down to blank rows', () => {
    assert.equal(menu.mapped[1].category, 'AGUAS'); // Agua de Coco inherited AGUAS
    assert.equal(menu.mapped[2].category, 'AGUAS');
    assert.equal(menu.mapped[3].category, 'FRAPPE'); // Frappe Mocha
  });

  check('USM-03 menu: price coerces to integer cents', () => {
    assert.equal(menu.mapped[2].priceCents, 499); // $4.99
    assert.equal(menu.mapped[3].priceCents, 999); // $9.99
  });

  check('USM-04 menu: the skipped continuation row is SURFACED, not silent', () => {
    assert.ok(menu.warnings.some((w) => /no "label"/.test(w)), `expected a surfaced skip warning, got ${JSON.stringify(menu.warnings)}`);
  });

  // Same engine, a completely different vertical.
  check('USM-05 leads: 3 leads mapped, blank row skipped', () => {
    assert.equal(leads.mapped.length, 3);
    assert.equal(leads.skipped, 1);
    assert.deepEqual(leads.mapped.map((l) => l.business), ['Brookdale Baywood', 'Brookdale East Mesa', 'Fountain of the Sun']);
  });

  check('USM-06 leads: TIER carries down; constant field applies to every record', () => {
    assert.equal(leads.mapped[1].tier, 'A'); // Brookdale East Mesa inherited A
    assert.equal(leads.mapped[2].tier, 'B');
    assert.ok(leads.mapped.every((l) => l.channel === 'outreach'));
  });

  check('USM-07 SAME engine, no per-vertical code: target shapes differ entirely by spec', () => {
    // Menu records carry menu fields; lead records carry lead fields — from one function.
    assert.ok('priceCents' in menu.mapped[0] && !('priceCents' in leads.mapped[0]));
    assert.ok('phone' in leads.mapped[0] && !('phone' in menu.mapped[0]));
  });

  check('USM-08 deterministic: same records + same spec → identical output', () => {
    const again = applyMappingSpec(menuRows, menuSpec);
    assert.equal(JSON.stringify(again.mapped), JSON.stringify(menu.mapped));
  });

  console.log(`\nUNIVERSAL SOURCE MAPPING: ${passed}/8 PASSED`);
}

main();
