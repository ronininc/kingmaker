#!/usr/bin/env tsx
// REGRESSION — a REQUIRED gate outcome of 'skip' must NOT count as clean. The Outcome type allows 'skip',
// and before the fix scoreExtraction only pushed a hard defect for build/proof/realityGate === 'fail', so a
// run with all three required gates SKIPPED scored 1.0 / clean=true. Five such runs would then satisfy the
// graduation streak and promote an entirely UNPROVEN capability to core. A skipped required gate proves
// nothing — it is a hard defect. This test pins that every non-'pass' required-gate outcome fails the score,
// while an all-'pass' run stays clean.
import assert from 'node:assert/strict';

async function main(): Promise<void> {
  const m = await import('../../server/src/runtime/capability-acquisition.js') as any;
  const { scoreExtraction, evaluateGraduation } = m;

  const perfect = { capabilityId: 'skip-probe', build: 'pass', proof: 'pass', realityGate: 'pass', honesty: { checked: 5, preserved: 5 }, governance: { externalDeps: 3, injectableSeams: 3, ungovernedEgress: 0 }, parity: { sourceOutcomes: 4, covered: 4 } };

  // Baseline: an all-'pass' run is still clean (the fix must not break the happy path).
  const ok = scoreExtraction(perfect);
  assert.ok(ok.score === 1 && ok.clean && ok.defects.length === 0, 'an all-pass run stays clean (score 1.0)');

  // A SKIPPED required gate is a hard defect: score 0, not clean. (These fail without the fix — the
  // `=== "fail"` checks let 'skip' slip through and the run scored 1.0 / clean=true.)
  for (const gate of ['build', 'proof', 'realityGate'] as const) {
    const r = scoreExtraction({ ...perfect, [gate]: 'skip' });
    assert.equal(r.score, 0, `${gate}:'skip' forces score 0`);
    assert.ok(!r.clean, `${gate}:'skip' is NOT clean`);
    assert.ok(r.defects.some((d: string) => new RegExp('skip').test(d)), `${gate}:'skip' records a hard defect naming the skipped outcome`);
  }

  // The whole point: five all-skip runs must NOT graduate an unproven capability.
  const skipped = () => scoreExtraction({ ...perfect, build: 'skip', proof: 'skip', realityGate: 'skip' });
  const g = evaluateGraduation([skipped(), skipped(), skipped(), skipped(), skipped()], 5);
  assert.ok(!g.graduate && g.cleanStreak === 0, 'five all-skip runs never graduate — a skipped gate proves nothing');

  console.log('PASS capability-gate-skip: skipped required gates are hard defects; all-skip runs never graduate');
}

main().catch((err) => { console.error(err); process.exit(1); });
