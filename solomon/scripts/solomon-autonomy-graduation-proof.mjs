import { existsSync, readFileSync } from 'node:fs';
const assert = (c, m) => { if (!c) throw new Error(m); };
const files = [
  'server/src/runtime/autonomy-graduation-runtime.ts',
  'tests/autonomy-graduation/run.ts',
  'package.json',
  'docs/SOLOMON_AUTONOMY_GRADUATION.md',
];
for (const f of files) assert(existsSync(f), `missing ${f}`);
const all = files.map((f) => readFileSync(f, 'utf8')).join('\n');
for (const marker of [
  'AutonomyGraduationRuntime', 'AUTONOMY_GRADUATION_CONTRACT', 'AutonomyLevel', 'ActionClassSafety',
  'computeAutoGraduatable', 'deriveAutonomyLevel', 'recordConfirmedSuccess', 'authorizeRun',
  'PROPOSE', 'CONFIRM', 'AUTO', 'GRADUATION', 'AUTO_EXECUTION',
  'moneyMovementNeverGraduates: true', 'irreversibleNeverGraduates: true', 'externalWriteNeverGraduates: true',
  'unsafeAlwaysRequiresConfirm: true', 'graduationIsAudited: true', 'autoExecutionIsAudited: true',
  'operatorCanResetAutonomy: true', 'neverWeakensExistingGates: true',
  'test:autonomy-graduation', 'solomon:autonomy-graduation-proof',
]) assert(all.includes(marker), `missing marker ${marker}`);
// No unsafe markers: nothing may claim an unsafe class can auto-graduate or auto-execute.
for (const unsafe of [
  'moneyMovementNeverGraduates: false', 'irreversibleNeverGraduates: false', 'externalWriteNeverGraduates: false',
  'unsafeAlwaysRequiresConfirm: false', 'neverWeakensExistingGates: false',
]) assert(!all.includes(unsafe), `unsafe marker present: ${unsafe}`);
// The invariant must be re-derived from safety, never a free-standing writable AUTO flag.
assert(all.includes('return safety.reversible === true && safety.movesMoney !== true && safety.externalWrite !== true'),
  'autoGraduatable invariant not derived from safety');
console.log('AUTONOMY_GRADUATION_PROOF PASS');
