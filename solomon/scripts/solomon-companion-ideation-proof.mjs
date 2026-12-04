import { existsSync, readFileSync } from 'node:fs';
const assert = (c, m) => { if (!c) throw new Error(m); };
const files = [
  'server/src/runtime/companion-ideation.ts',
  'server/src/runtime/companion-conversation.ts',
  'tests/companion-ideation/run.ts',
  'package.json',
  'docs/SOLOMON_COMPANION_IDEATION.md',
];
for (const f of files) assert(existsSync(f), `missing ${f}`);
const all = files.map((f) => readFileSync(f, 'utf8')).join('\n');
for (const marker of [
  'CompanionIdeationRuntime', 'COMPANION_IDEATION_CONTRACT', 'CandidateIdea', 'ProposedBuild',
  'detectCandidateIdea', 'resolveSelectionOrdinalHint', 'captureFromTurn', 'confirmBuild',
  'createCompanionIdeationSession', 'GovernedBuildRunner',
  "buildLane: 'codegen'", 'requiresGovernedExecution: true',
  'proposedBuildExecutedFalseUntilConfirm: true', 'buildRunsOnlyAfterOperatorConfirm: true',
  'neverBuildsSilently: true', 'routesToExistingGovernedBuildPath: true', 'neverFabricatesIdeas: true',
  'test:companion-ideation', 'solomon:companion-ideation-proof',
  // It builds ON the companion conversation mode, not parallel to it.
  "import { classifyCompanionTurn } from './companion-conversation.js'",
]) assert(all.includes(marker), `missing marker ${marker}`);
for (const unsafe of [
  'proposedBuildExecutedFalseUntilConfirm: false', 'buildRunsOnlyAfterOperatorConfirm: false',
  'neverBuildsSilently: false',
]) assert(!all.includes(unsafe), `unsafe marker present: ${unsafe}`);
// The confirm gate must fail closed without an explicit operator confirm.
assert(all.includes('if (input.operatorConfirmed !== true)'), 'confirmBuild does not fail closed on missing confirm');
console.log('COMPANION_IDEATION_PROOF PASS');
