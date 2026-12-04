import assert from 'node:assert/strict';
import { evaluateUniversalTruth, type ClaimEvidenceInput } from '../../server/src/runtime/epistemic-truth-policy.js';

const evidence = (overrides: Partial<ClaimEvidenceInput> = {}): ClaimEvidenceInput => ({
  evidenceId: 'evidence-a',
  originGroupId: 'origin-a',
  kind: 'SOURCE_DOCUMENT',
  traceable: true,
  supports: true,
  current: true,
  excerpt: 'A directly inspectable passage supports the bounded claim.',
  publisher: 'example publisher',
  country: 'example country',
  owner: 'example owner',
  ...overrides,
});

const unsourcedLowConsequence = evaluateUniversalTruth({
  claim: 'A harmless factual statement.',
  consequenceLevel: 'LOW',
  evidence: [],
});
assert.equal(unsourcedLowConsequence.mayStateAsFact, false);
assert.equal(unsourcedLowConsequence.state, 'UNVERIFIED');
console.log('PASS UTP-01 low consequence never creates permission to invent facts');

const direct = evaluateUniversalTruth({
  claim: 'This instrument recorded 14.2 at the cited time.',
  evidence: [evidence({ kind: 'DIRECT_MEASUREMENT' })],
});
assert.equal(direct.state, 'BOUNDED');
assert.equal(direct.mayStateAsFact, true);
assert(direct.disclosures.some((entry) => entry.includes('bounded')));
console.log('PASS UTP-02 one direct measurement supports only its bounded claim');

const independent = evaluateUniversalTruth({
  claim: 'Two independent records agree.',
  evidence: [
    evidence({ evidenceId: 'record-a', originGroupId: 'origin-a', kind: 'PRIMARY_RECORD' }),
    evidence({ evidenceId: 'record-b', originGroupId: 'origin-b', kind: 'SOURCE_DOCUMENT' }),
  ],
});
assert.equal(independent.state, 'PROVEN');
assert.equal(independent.independentSupportingGroups, 2);
console.log('PASS UTP-03 independent origins can prove a normal factual claim');

const syndicated = evaluateUniversalTruth({
  claim: 'Many copies are not many sources.',
  evidence: [
    evidence({ evidenceId: 'copy-a', originGroupId: 'wire-story-1' }),
    evidence({ evidenceId: 'copy-b', originGroupId: 'wire-story-1', publisher: 'different website' }),
  ],
});
assert.equal(syndicated.state, 'UNVERIFIED');
assert.equal(syndicated.independentSupportingGroups, 1);
console.log('PASS UTP-04 syndicated copies do not inflate corroboration');

const conflict = evaluateUniversalTruth({
  claim: 'The disputed number is settled.',
  evidence: [
    evidence({ evidenceId: 'government-release', originGroupId: 'government', kind: 'PRIMARY_RECORD', country: 'operator-country' }),
    evidence({ evidenceId: 'instrument-log', originGroupId: 'instrument', kind: 'DIRECT_MEASUREMENT', supports: false, contradicts: true, country: 'foreign-country' }),
  ],
});
assert.equal(conflict.state, 'CONTESTED');
assert.equal(conflict.mayStateAsFact, false);
console.log('PASS UTP-05 conflicting government and direct evidence stays contested');

const affiliations = ['operator-country', 'foreign-country', 'no-country'];
const verdicts = affiliations.map((country) => evaluateUniversalTruth({
  claim: 'Affiliation cannot change evidence.',
  evidence: [evidence({ kind: 'PRIMARY_RECORD', country, owner: country, publisher: country })],
}));
assert(verdicts.every((verdict) => verdict.state === verdicts[0]?.state && verdict.confidenceCeiling === verdicts[0]?.confidenceCeiling));
console.log('PASS UTP-06 nationality, ownership, and publisher prestige cannot change the verdict');

const highConsequence = evaluateUniversalTruth({
  claim: 'A high-consequence operational claim.',
  consequenceLevel: 'HIGH',
  evidence: [
    evidence({ evidenceId: 'a', originGroupId: 'a' }),
    evidence({ evidenceId: 'b', originGroupId: 'b' }),
  ],
});
assert.equal(highConsequence.state, 'UNVERIFIED');
assert(highConsequence.proofRequired.some((entry) => entry.includes('1 more')));
console.log('PASS UTP-07 consequence raises proof requirements but never changes honesty');

const modelOpinion = evaluateUniversalTruth({
  claim: 'A model said it, therefore it is true.',
  evidence: [evidence({ kind: 'MODEL_INFERENCE' }), evidence({ evidenceId: 'opinion', kind: 'OPINION' })],
});
assert.equal(modelOpinion.mayStateAsFact, false);
assert.deepEqual(modelOpinion.acceptedEvidenceIds, []);
console.log('PASS UTP-08 model inference and opinion cannot self-certify facts');

console.log('Universal truth policy PASS');
