// Proof for the apps:leadcount-validation finding (Codex comment 3826454729).
// The leadengine /run overrides enrichTopN / finalLeadCount both index the pipeline via slice(0, n).
// Before the fix the route accepted any finite number: finalLeadCount:0 → empty (but 200) paid CSV,
// enrichTopN:-1 → slice(0,-1) enriches nearly the whole seeded universe (unbounded DNS sweep).
// This exercises the REAL exported validateLeadCountOverride helper — no mocks.
import assert from 'node:assert/strict';
import { validateLeadCountOverride, LEAD_COUNT_MAX } from '../../server/src/routes/apps.ts';

let failures = 0;
function check(name: string, fn: () => void) {
  try { fn(); console.log(`  ok - ${name}`); }
  catch (e) { failures += 1; console.error(`  FAIL - ${name}: ${e instanceof Error ? e.message : e}`); }
}

// Absent → ok, no value (pipeline default applies).
check('undefined passes through with no value', () => {
  const r = validateLeadCountOverride('finalLeadCount', undefined);
  assert.equal(r.ok, true);
  assert.equal(r.value, undefined);
});
check('null passes through with no value', () => {
  const r = validateLeadCountOverride('enrichTopN', null);
  assert.equal(r.ok, true);
  assert.equal(r.value, undefined);
});

// The degenerate/malformed cases from the finding must be rejected.
check('finalLeadCount:0 is rejected (would produce an empty paid CSV)', () => {
  const r = validateLeadCountOverride('finalLeadCount', 0);
  assert.equal(r.ok, false);
  assert.ok(r.error, 'expected an error message');
});
check('enrichTopN:-1 is rejected (slice(0,-1) enriches the whole universe)', () => {
  const r = validateLeadCountOverride('enrichTopN', -1);
  assert.equal(r.ok, false);
});
check('fractional value is rejected', () => {
  const r = validateLeadCountOverride('enrichTopN', 12.5);
  assert.equal(r.ok, false);
});
check('NaN / non-numeric is rejected', () => {
  assert.equal(validateLeadCountOverride('enrichTopN', Number.NaN).ok, false);
  assert.equal(validateLeadCountOverride('enrichTopN', 'lots').ok, false);
});
check('oversized value beyond the cap is rejected', () => {
  const r = validateLeadCountOverride('finalLeadCount', LEAD_COUNT_MAX + 1);
  assert.equal(r.ok, false);
});

// A normal value passes through unchanged.
check('a normal value passes through as an integer', () => {
  const r = validateLeadCountOverride('finalLeadCount', 100);
  assert.equal(r.ok, true);
  assert.equal(r.value, 100);
});
check('the max boundary is accepted', () => {
  const r = validateLeadCountOverride('enrichTopN', LEAD_COUNT_MAX);
  assert.equal(r.ok, true);
  assert.equal(r.value, LEAD_COUNT_MAX);
});

if (failures > 0) { console.error(`\napps-leadcount-validation: ${failures} check(s) failed`); process.exit(1); }
console.log('\napps-leadcount-validation: all checks passed');
