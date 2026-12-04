#!/usr/bin/env tsx
/**
 * C1 gate-sensitive proof: the CodeGen model-lane truth classifier.
 *
 * Pins that a GREEN codegen suite can NEVER be read as "model generation proven"
 * unless the model lane is explicitly PROVEN, and that a model-capable host that
 * fell back to the template is recorded as DEFERRED (NOT proven) — never a silent
 * skip and never a pass. Deleting/loosening classifyModelLaneVerdict fails this.
 */
import assert from 'node:assert/strict';
import { classifyModelLaneVerdict } from '../codegen/model-lane-verdict.js';

let passed = 0;
function ok(name: string, condition: boolean, detail = ''): void {
  assert.ok(condition, `${name}: ${detail}`);
  console.log(`  PASS ${name}${detail ? ` — ${detail}` : ''}`);
  passed += 1;
}

function main(): void {
  console.log('\n  CODEGEN MODEL-LANE HONESTY (C1)\n');

  // MLH-01: no model resolved -> DEFERRED, not proven, not fatal (honest, but the
  // aggregate must not read as model-proven).
  const noModel = classifyModelLaneVerdict({ modelResolved: false });
  ok('MLH-01 no model resolved is DEFERRED and NOT proven',
    noModel.verdict === 'DEFERRED' && noModel.modelGenerationProven === false && noModel.fatal === false,
    `verdict=${noModel.verdict} proven=${noModel.modelGenerationProven}`);

  // MLH-02: a real local-model artifact that passed -> PROVEN, and the ONLY case
  // that sets modelGenerationProven true.
  const proven = classifyModelLaneVerdict({
    modelResolved: true,
    provenance: { modelGenerated: true, providerId: 'local-model', authority: 'MODEL_ASSISTED' },
    outputTruth: 'TESTED',
  });
  ok('MLH-02 kept local-model TESTED artifact is PROVEN',
    proven.verdict === 'PROVEN' && proven.modelGenerationProven === true && proven.fatal === false,
    `verdict=${proven.verdict} proven=${proven.modelGenerationProven}`);

  // MLH-03: THE honesty invariant — a model-capable host whose model fell back to
  // the template is DEFERRED (NOT proven), never a silent pass.
  const fellBack = classifyModelLaneVerdict({
    modelResolved: true,
    provenance: { modelGenerated: false, providerId: 'codegen-builtin-template', authority: 'DETERMINISTIC' },
    outputTruth: 'PARTIALLY_VALIDATED',
  });
  ok('MLH-03 model-capable host that fell back to template is DEFERRED and NOT proven',
    fellBack.verdict === 'DEFERRED' && fellBack.modelGenerationProven === false && fellBack.fatal === false,
    `verdict=${fellBack.verdict} proven=${fellBack.modelGenerationProven}`);

  // MLH-04: a kept "model" artifact that is not local-model / MODEL_ASSISTED / TESTED
  // is a contract violation -> FAILED (fatal). Guards against the template being
  // dressed up as a model.
  const mislabelledProvider = classifyModelLaneVerdict({
    modelResolved: true,
    provenance: { modelGenerated: true, providerId: 'codegen-builtin-template', authority: 'DETERMINISTIC' },
    outputTruth: 'TESTED',
  });
  ok('MLH-04 kept artifact with a non-model provider is FAILED',
    mislabelledProvider.verdict === 'FAILED' && mislabelledProvider.modelGenerationProven === false && mislabelledProvider.fatal === true,
    `verdict=${mislabelledProvider.verdict}`);

  // MLH-05: modelGenerated true but outputTruth not TESTED is also a contract
  // violation -> FAILED (a model artifact cannot be kept without passing validation).
  const notTested = classifyModelLaneVerdict({
    modelResolved: true,
    provenance: { modelGenerated: true, providerId: 'local-model', authority: 'MODEL_ASSISTED' },
    outputTruth: 'PARTIALLY_VALIDATED',
  });
  ok('MLH-05 kept model artifact that is not TESTED is FAILED',
    notTested.verdict === 'FAILED' && notTested.modelGenerationProven === false && notTested.fatal === true,
    `verdict=${notTested.verdict}`);

  // MLH-06: across every non-PROVEN verdict, modelGenerationProven is false — the
  // property that makes a GREEN suite unreadable as "model generation proven".
  const nonProven = [noModel, fellBack, mislabelledProvider, notTested];
  ok('MLH-06 only PROVEN sets modelGenerationProven',
    nonProven.every((c) => c.modelGenerationProven === false) && proven.modelGenerationProven === true,
    'DEFERRED/FAILED never claim model generation');

  console.log(`\n  CODEGEN MODEL-LANE HONESTY: ${passed}/6 PASSED\n`);
}

main();
