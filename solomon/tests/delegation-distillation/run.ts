// Proof of delegation DISTILLATION — record delegations, surface graduation candidates. Hermetic, pure.
import { createResultsHarness } from '../meta-governance/setup.js';
import { taskShapeFingerprint, distillDelegation, graduationCandidates, __resetDistillationForTests } from '../../server/src/runtime/delegation-distillation.js';
import { composeTaskPacket, type GovernedDelegationResult } from '../../server/src/runtime/external-brain-delegation.js';

const h = createResultsHarness('DELEGATION DISTILLATION (learn from delegations)');
h.start();

function packetFor(goal: string) { return composeTaskPacket({ goal, acceptanceCriteria: ['under 120 words'], outputContract: 'plain text' }).packet; }
function result(approved: boolean, brain: 'claude' | 'openai' = 'claude'): GovernedDelegationResult {
  return { taskId: 't', brain, status: approved ? 'ADVISORY_ACCEPTED' : 'ADVISORY_REJECTED', advisory: true, output: 'x', acceptance: [], approved, reason: '', redactions: 0 };
}

function main(): void {
  __resetDistillationForTests();

  // DD-01 same task SHAPE, different details → same fingerprint
  const fpA = taskShapeFingerprint(packetFor('draft a reply to Maria about her order'));
  const fpB = taskShapeFingerprint(packetFor('draft a reply to Juan about his order'));
  h.check('DD-01 same shape (different names) → same fingerprint', fpA === fpB, `${fpA} vs ${fpB}`);
  const fpC = taskShapeFingerprint(packetFor('build a website for the taco shop'));
  h.check('DD-01b a different task → different fingerprint', fpA !== fpC, '');

  // DD-02 3 approved delegations of one shape → a graduation candidate
  for (let i = 0; i < 3; i += 1) distillDelegation(result(true), packetFor(`draft a reply to Person${i} about their order`));
  const cands = graduationCandidates();
  h.check('DD-02 a repeated successful shape graduates', cands.length === 1 && cands[0].successes === 3 && cands[0].total === 3, JSON.stringify(cands.map((c) => ({ s: c.successes, t: c.total }))));
  h.check('DD-02b the candidate carries an exemplar goal + brain + recommendation', /draft a reply/i.test(cands[0].exemplarGoal) && cands[0].brain === 'claude' && cands[0].recommendation.length > 0, cands[0].recommendation);

  // DD-03 one success is not enough
  __resetDistillationForTests();
  distillDelegation(result(true), packetFor('summarize this contract'));
  h.check('DD-03 a single success does NOT graduate (default min 3)', graduationCandidates().length === 0, '');

  // DD-04 a mostly-failing shape does not graduate even with volume
  __resetDistillationForTests();
  for (let i = 0; i < 5; i += 1) distillDelegation(result(i < 2), packetFor(`generate code for module ${i}`)); // 2/5 succeed
  h.check('DD-04 a mostly-rejected shape does not graduate (rate < 0.75)', graduationCandidates().length === 0, JSON.stringify(graduationCandidates()));

  h.finish();
}
main();
