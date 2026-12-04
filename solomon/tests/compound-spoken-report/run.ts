import assert from 'node:assert/strict';
import { buildAnswerContract, resolveAnswerContractMode } from '../../server/src/intelligence/answer-contract.js';

// Live 2026-09-27: "show me London, scan Big Ben and make a cutscene" ran its chain, but the voice said
// "I could not ground this from local or online sources… 0% confidence" — the sourced-answer template
// replaced the chain's own report. A multi-step / compound turn is an action: it speaks what it did.
const base = { answerSource: 'route-reasoned', workflowRoute: 'question', deterministicExact: false };
assert.equal(resolveAnswerContractMode({ ...base }), 'standard', 'a plain reasoned answer still uses the template');
assert.equal(resolveAnswerContractMode({ ...base, multiStepPlan: { hops: 3 } }), 'verbatim', 'a compound chain speaks its own report');
const report = 'Step 1: London is on God\'s Eye. Step 2: Big Ben scanned from OpenStreetMap. Step 3 is waiting on a rigged character.';
const contract = buildAnswerContract({ query: 'show me London, scan Big Ben and make a cutscene', fullAnswer: report, answerEvidence: { sources: [], confidenceReport: null } as never, mode: 'verbatim', verbatimText: report });
assert.doesNotMatch(contract.spokenLine, /could not ground/i, 'no zero-source template on an action');
assert.match(contract.spokenLine, /London|Step 1/, 'the chain report is what is spoken');
console.log('COMPOUND SPOKEN REPORT PASS 4/4');
