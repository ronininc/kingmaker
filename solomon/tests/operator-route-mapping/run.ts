#!/usr/bin/env tsx
// PHASE-2 DISPATCH MAPPING — proves the bridge that lets the brain DRIVE dispatch: a governed
// OperatorObjective maps to the engine route the turn dispatches, or defers (null) so the existing
// classifier is never overridden by a guess. Deterministic; no model, no DB.

import assert from 'node:assert/strict';
import { planOperatorIntent } from '../../server/src/runtime/intelligent-operator.js';
import { mapObjectiveToRoute } from '../../server/src/runtime/operator-route-mapping.js';

let passed = 0;
const check = (n: string, fn: () => void | Promise<void>) => Promise.resolve(fn()).then(() => { passed += 1; console.log(`  PASS ${n}`); });

async function routeFor(intent: string) {
  const plan = await planOperatorIntent(intent);
  return { plan, route: mapObjectiveToRoute(plan.objective) };
}

async function main(): Promise<void> {
  await check('ORM-01 WRITE→clover imperative maps to the connector engine', async () => {
    const { plan, route } = await routeFor("build La Carreta's menu into Clover from the menu sheet");
    assert.equal(plan.objective.action, 'WRITE');
    assert.equal(route, 'connector');
  });
  await check('ORM-02 MESSAGE maps to the connector engine', async () => {
    assert.equal((await routeFor('text the owner that the site is live')).route, 'connector');
  });
  await check('ORM-03 BUILD maps to codegen', async () => {
    const { plan, route } = await routeFor('build a landing page for the new listing');
    assert.equal(plan.objective.action, 'BUILD');
    assert.equal(route, 'codegen');
  });
  await check('ORM-04 a READ question defers (null) — never hijacks the answer lane', async () => {
    assert.equal((await routeFor('what is my highest-priority unread email')).route, null);
  });
  await check('ORM-05 an ambiguous/blocked intent defers (null)', async () => {
    assert.equal((await routeFor('do the thing')).route, null);
  });
  await check('ORM-06 a write with no named target defers (null) — never guesses a route', async () => {
    assert.equal((await routeFor('update the price')).route, null);
  });

  console.log(`\nOPERATOR ROUTE MAPPING: ${passed}/6 PASSED`);
}

main().catch((error) => { console.error(error); process.exit(1); });
