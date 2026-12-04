#!/usr/bin/env tsx
/**
 * OLLAMA RESIDENCY CAP — server-side honor of OLLAMA_MAX_LOADED_MODELS.
 *
 * Proves the PURE eviction planner that lets the server keep an already-running
 * Ollama within the launcher-set residency cap on the 8GB box:
 *   1. An unset / blank / non-numeric / ≤0 cap parses to null → enforcement is a no-op.
 *   2. Within-budget resident sets evict nothing.
 *   3. Over-budget sets evict exactly the surplus, keeping the most-recently-used.
 *   4. Protected (just-warmed) models are NEVER evicted, even under pressure.
 *   5. The plan is a BOUND only — it never invents a model, never egresses, and the
 *      kept+evicted partition exactly covers the de-duplicated resident set.
 *
 * Pure functions only — no Ollama, no network. Run:
 *   node --experimental-sqlite ./server/node_modules/tsx/dist/cli.mjs tests/ollama-residency-cap/run.ts
 */
import assert from 'node:assert/strict';
import {
  parseResidencyCap,
  planResidencyEviction,
  type ResidentModel,
} from '../../server/src/runtime/ollama-residency-cap.ts';

let passed = 0;
function ok(name: string): void { passed += 1; console.log(`  ok  ${name}`); }

const R = (name: string, recency?: number): ResidentModel => ({ name, recency });

// ── 1. Cap parsing: only a finite positive integer requests enforcement ──────────
assert.equal(parseResidencyCap(undefined), null, 'unset cap → null');
assert.equal(parseResidencyCap(null), null, 'null cap → null');
assert.equal(parseResidencyCap(''), null, 'blank cap → null');
assert.equal(parseResidencyCap('   '), null, 'whitespace cap → null');
assert.equal(parseResidencyCap('abc'), null, 'non-numeric cap → null');
assert.equal(parseResidencyCap('0'), null, 'zero cap → null');
assert.equal(parseResidencyCap('-2'), null, 'negative cap → null');
assert.equal(parseResidencyCap('1'), 1, 'cap 1 → 1');
assert.equal(parseResidencyCap('3'), 3, 'cap 3 → 3');
assert.equal(parseResidencyCap('2.9'), 2, 'cap floors to integer');
ok('parseResidencyCap only honors a finite positive integer');

// ── 2. No cap requested → pure no-op, everything stays resident ───────────────────
{
  const plan = planResidencyEviction({ cap: null, loaded: [R('a'), R('b'), R('c')] });
  assert.equal(plan.capActive, false, 'null cap is inactive');
  assert.deepEqual(plan.evict, [], 'null cap evicts nothing');
  assert.deepEqual(plan.keepResident.sort(), ['a', 'b', 'c'], 'null cap keeps all');
}
ok('an unset cap never evicts a model');

// ── 3. Within budget → nothing evicted ───────────────────────────────────────────
{
  const plan = planResidencyEviction({ cap: 3, loaded: [R('a'), R('b')] });
  assert.equal(plan.capActive, true);
  assert.deepEqual(plan.evict, [], 'under cap evicts nothing');
  assert.deepEqual(plan.keepResident.sort(), ['a', 'b']);
}
{
  const plan = planResidencyEviction({ cap: 2, loaded: [R('a'), R('b')] });
  assert.deepEqual(plan.evict, [], 'exactly at cap evicts nothing');
}
ok('a resident set within the cap evicts nothing');

// ── 4. Over budget → evict surplus, keep the MOST-RECENTLY-USED ───────────────────
{
  // recency: c(30) > b(20) > a(10). cap 1 keeps c, evicts a and b.
  const plan = planResidencyEviction({ cap: 1, loaded: [R('a', 10), R('b', 20), R('c', 30)] });
  assert.equal(plan.cap, 1);
  assert.deepEqual(plan.keepResident, ['c'], 'keeps the most-recently-used');
  assert.deepEqual(plan.evict.sort(), ['a', 'b'], 'evicts the two older models');
}
{
  // cap 2 keeps the two most-recent (b,c), evicts the oldest (a).
  const plan = planResidencyEviction({ cap: 2, loaded: [R('a', 10), R('b', 20), R('c', 30)] });
  assert.deepEqual(plan.keepResident.sort(), ['b', 'c']);
  assert.deepEqual(plan.evict, ['a']);
}
ok('an over-cap set evicts exactly the surplus, retaining the most-recently-used');

// ── 5. Protected (just-warmed) models are NEVER evicted ──────────────────────────
{
  // Even though "classifier" is the oldest by recency, it is protected and survives;
  // the unprotected surplus is evicted instead.
  const plan = planResidencyEviction({
    cap: 1,
    loaded: [R('classifier', 1), R('coder', 50), R('vision', 40)],
    keepModels: ['classifier'],
  });
  assert.ok(plan.keepResident.includes('classifier'), 'protected model stays resident');
  assert.ok(!plan.evict.includes('classifier'), 'protected model is never evicted');
  assert.deepEqual(plan.evict.sort(), ['coder', 'vision'], 'unprotected surplus evicted');
}
{
  // Protection can hold MORE than the cap: two protected models both survive a cap of 1.
  const plan = planResidencyEviction({
    cap: 1,
    loaded: [R('classifier'), R('general'), R('coder')],
    keepModels: ['classifier', 'general'],
  });
  assert.ok(plan.keepResident.includes('classifier') && plan.keepResident.includes('general'),
    'both protected models survive even past the cap');
  assert.deepEqual(plan.evict, ['coder'], 'only the unprotected model is evicted');
}
ok('protected models are never evicted, even under a tighter cap');

// ── 6. The plan is a faithful, bounded partition (never invents a model) ──────────
{
  // Duplicates de-duplicate by first occurrence; kept ∪ evicted == de-duped resident set.
  const loaded = [R('a', 5), R('a', 99), R('b', 3), R('c', 7)];
  const plan = planResidencyEviction({ cap: 1, loaded });
  const union = [...plan.keepResident, ...plan.evict].sort();
  assert.deepEqual(union, ['a', 'b', 'c'], 'kept ∪ evicted covers exactly the de-duped set');
  assert.equal(new Set(union).size, union.length, 'no model appears twice across kept/evicted');
  assert.equal(plan.keepResident.length, 1, 'keeps exactly cap models when none protected');
}
ok('the plan partitions the resident set exactly — no model invented or duplicated');

console.log(`\nOLLAMA_RESIDENCY_CAP PASS · ${passed} checks · server honors OLLAMA_MAX_LOADED_MODELS as a bounded, fail-soft eviction plan`);
