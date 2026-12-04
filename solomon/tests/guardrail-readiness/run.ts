import assert from 'node:assert/strict';

process.env.NODE_ENV = 'test';
const url = new URL('../../desktop/guardrail-readiness.mjs', import.meta.url);

async function main(): Promise<void> {
  const { computeGuardedOverall, guardedReadinessSnapshot } = (await import(url.href)) as typeof import('../../desktop/guardrail-readiness.mjs');
  console.log('\n=== GUARDRAIL READINESS ===\n');
  let pass = 0;
  const ok = (n: string, c: boolean) => { assert.ok(c, n); pass += 1; console.log(`  PASS ${n}`); };
  // axes: liveGovernedTrace, guardrailPackage, deterministicRails, semanticRails, physicalConversation
  const A = (t: string, pk: string, det: string, sem: string, ph: string) => ({ liveGovernedTrace: t, guardrailPackage: pk, deterministicRails: det, semanticRails: sem, physicalConversation: ph } as any);

  ok('GRR-01 deterministic proven + package relocated + enforcing → GUARDED_PIPELINE_PROVEN', computeGuardedOverall(A('PROVEN_DETERMINISTIC', 'PROVEN_RELOCATED', 'ENFORCING', 'SHADOW_UNQUALIFIED', 'NOT_TESTED')) === 'GUARDED_PIPELINE_PROVEN');
  ok('GRR-02 awaiting operator → AWAITING_PHYSICAL_ACCEPTANCE', computeGuardedOverall(A('PROVEN_DETERMINISTIC', 'PROVEN_RELOCATED', 'ENFORCING', 'SHADOW_UNQUALIFIED', 'AWAITING_OPERATOR')) === 'AWAITING_PHYSICAL_ACCEPTANCE');
  ok('GRR-03 physical trace + conversation + enforcing → PROVEN_LOCAL_GUARDED', computeGuardedOverall(A('PROVEN_PHYSICAL', 'PROVEN_RELOCATED', 'ENFORCING', 'SHADOW_UNQUALIFIED', 'PROVEN')) === 'PROVEN_LOCAL_GUARDED');
  ok('GRR-04 never PROVEN_LOCAL_GUARDED without physical conversation', computeGuardedOverall(A('PROVEN_PHYSICAL', 'PROVEN_RELOCATED', 'ENFORCING', 'SHADOW_UNQUALIFIED', 'NOT_TESTED')) !== 'PROVEN_LOCAL_GUARDED');
  ok('GRR-05 never PROVEN_LOCAL_GUARDED while trace only deterministic', computeGuardedOverall(A('PROVEN_DETERMINISTIC', 'PROVEN_RELOCATED', 'ENFORCING', 'SHADOW_UNQUALIFIED', 'PROVEN')) !== 'PROVEN_LOCAL_GUARDED');
  ok('GRR-06 SHADOW semantic does not block GUARDED_PIPELINE_PROVEN (deterministic enforces)', computeGuardedOverall(A('PROVEN_DETERMINISTIC', 'PROVEN_RELOCATED', 'ENFORCING', 'SHADOW_UNQUALIFIED', 'NOT_TESTED')) === 'GUARDED_PIPELINE_PROVEN');
  ok('GRR-07 deterministic DEGRADED → DEGRADED (enforcement floor)', computeGuardedOverall(A('PROVEN_DETERMINISTIC', 'PROVEN_RELOCATED', 'DEGRADED', 'SHADOW_UNQUALIFIED', 'NOT_TESTED')) === 'DEGRADED');
  ok('GRR-08 any FAILED → ERROR', computeGuardedOverall(A('PROVEN_DETERMINISTIC', 'FAILED', 'ENFORCING', 'SHADOW_UNQUALIFIED', 'NOT_TESTED')) === 'ERROR');
  ok('GRR-09 unverified package (not relocation-proven) → BLOCKED, not GUARDED_PIPELINE_PROVEN', computeGuardedOverall(A('PROVEN_DETERMINISTIC', 'UNVERIFIED', 'ENFORCING', 'SHADOW_UNQUALIFIED', 'NOT_TESTED')) === 'BLOCKED');
  const snap = guardedReadinessSnapshot(A('PROVEN_DETERMINISTIC', 'PROVEN_RELOCATED', 'ENFORCING', 'SHADOW_UNQUALIFIED', 'NOT_TESTED'));
  ok('GRR-10 snapshot never fullySelfContained; deployment PACKAGED_VOICE_EXTERNAL_REASONER', snap.fullySelfContained === false && snap.deploymentMode === 'PACKAGED_VOICE_EXTERNAL_REASONER' && snap.provenLocalGuarded === false);

  console.log(`\n=== GUARDRAIL READINESS: ${pass}/${pass} passed ===\n`);
}
main().catch((e) => { console.error(e); process.exit(1); });
