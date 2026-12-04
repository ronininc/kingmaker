import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';

process.env.NODE_ENV = 'test';

// Item 1 + item 16: the four-axis readiness model keeps packaged COMPONENT closure
// separate from a wired runtime PIPELINE and from the physical CONVERSATION, and
// derives one honest `overall`. PROVEN_LOCAL is granted ONLY by physical proof.

const url = new URL('../../desktop/speech-readiness.mjs', import.meta.url);

async function main(): Promise<void> {
  const { computeOverall, readinessSnapshot, uiSpeechLabel, DEPLOYMENT_MODE } =
    (await import(url.href)) as typeof import('../../desktop/speech-readiness.mjs');

  console.log('\n=== SPEECH READINESS MODEL ===\n');
  let pass = 0;
  const ok = (n: string, c: boolean, d = '') => { assert.ok(c, `${n} ${d}`); pass += 1; console.log(`  PASS ${n}`); };

  const A = (pc: string, rp: string, phys: string) => ({ packagedComponentClosure: pc, packagedRuntimePipeline: rp, physicalConversation: phys } as any);

  // Components not proven → nothing downstream claimable.
  ok('SR-01 components UNVERIFIED → CONFIGURED_UNVERIFIED', computeOverall(A('UNVERIFIED', 'UNWIRED', 'NOT_TESTED')) === 'CONFIGURED_UNVERIFIED');

  // Components proven, pipeline unwired → the honest current state after the prior pass.
  ok('SR-02 PROVEN components + UNWIRED pipeline → PACKAGED_COMPONENTS_PROVEN', computeOverall(A('PROVEN', 'UNWIRED', 'NOT_TESTED')) === 'PACKAGED_COMPONENTS_PROVEN');
  ok('SR-02b STARTING pipeline is still only PACKAGED_COMPONENTS_PROVEN', computeOverall(A('PROVEN', 'STARTING', 'NOT_TESTED')) === 'PACKAGED_COMPONENTS_PROVEN');

  // Deterministic pipeline proof (item 16 first promotion).
  ok('SR-03 PROVEN_DETERMINISTIC + NOT_TESTED → PIPELINE_PROVEN', computeOverall(A('PROVEN', 'PROVEN_DETERMINISTIC', 'NOT_TESTED')) === 'PIPELINE_PROVEN');

  // Physical PCM reaching the real pipeline (item 16 second promotion).
  ok('SR-04 AWAITING_OPERATOR → AWAITING_PHYSICAL_ACCEPTANCE', computeOverall(A('PROVEN', 'PROVEN_DETERMINISTIC', 'AWAITING_OPERATOR')) === 'AWAITING_PHYSICAL_ACCEPTANCE');

  // Full operator sequence (item 16 final promotion) — the ONLY path to PROVEN_LOCAL.
  ok('SR-05 PROVEN_PHYSICAL + PROVEN → PROVEN_LOCAL', computeOverall(A('PROVEN', 'PROVEN_PHYSICAL', 'PROVEN')) === 'PROVEN_LOCAL');
  ok('SR-05b PROVEN_PHYSICAL without conversation PROVEN is NOT PROVEN_LOCAL', computeOverall(A('PROVEN', 'PROVEN_PHYSICAL', 'AWAITING_OPERATOR')) !== 'PROVEN_LOCAL');

  // PROVEN_LOCAL is unreachable without physical proof, whatever else is true.
  for (const rp of ['UNWIRED', 'STARTING', 'PROVEN_DETERMINISTIC', 'DEGRADED']) {
    ok(`SR-06 never PROVEN_LOCAL while pipeline=${rp}`, computeOverall(A('PROVEN', rp, 'NOT_TESTED')) !== 'PROVEN_LOCAL');
  }

  // Failures dominate.
  ok('SR-07 any FAILED axis → ERROR', computeOverall(A('PROVEN', 'FAILED', 'NOT_TESTED')) === 'ERROR' && computeOverall(A('FAILED', 'UNWIRED', 'NOT_TESTED')) === 'ERROR');
  ok('SR-07b DEGRADED pipeline → DEGRADED', computeOverall(A('PROVEN', 'DEGRADED', 'NOT_TESTED')) === 'DEGRADED');

  // Snapshot never claims FULLY_SELF_CONTAINED and fixes the deployment mode.
  const snap = readinessSnapshot(A('PROVEN', 'PROVEN_DETERMINISTIC', 'NOT_TESTED'));
  ok('SR-08 snapshot deploymentMode = PACKAGED_VOICE_EXTERNAL_REASONER', snap.deploymentMode === DEPLOYMENT_MODE && DEPLOYMENT_MODE === 'PACKAGED_VOICE_EXTERNAL_REASONER');
  ok('SR-08b snapshot never fullySelfContained; provenLocal false here', snap.fullySelfContained === false && snap.provenLocal === false);

  // UI copy must NOT say "ready" while the pipeline is UNWIRED (item 1).
  ok('SR-09 UI label for UNWIRED pipeline does not claim readiness', !/\bready\b/i.test(uiSpeechLabel(A('PROVEN', 'UNWIRED', 'NOT_TESTED'))));
  ok('SR-09b UI label for deterministic proof states pipeline proven', /proven/i.test(uiSpeechLabel(A('PROVEN', 'PROVEN_DETERMINISTIC', 'NOT_TESTED'))));

  console.log(`\n=== SPEECH READINESS MODEL: ${pass}/${pass} passed ===\n`);
}

main().catch((e) => { console.error(e); process.exit(1); });
