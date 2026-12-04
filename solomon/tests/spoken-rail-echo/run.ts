import assert from 'node:assert/strict';
import { verifyAnswerGrounding as verify } from '../../server/src/guardrails/answer-grounding.js';

// Live 2026-09-27: "show me London, scan Big Ben…" was withheld as ungrounded because the reply named
// Big Ben and God's Eye — words the OPERATOR said and Solomon's own engine. Echoes are exempt; invented
// specifics are still caught.
const src = [{ label: 'map', value: 'Greater London, England geocoded', detail: '', state: 'ONLINE_PROVEN' as const }];
const reply = "Opening God's Eye on London and scanning Big Ben.";
assert.equal(verify(reply, src).verdict, 'UNGROUNDED', 'without the request, the names are unsupported');
assert.notEqual(verify(reply, src, { operatorText: 'show me London, scan Big Ben and make a cutscene' }).verdict, 'UNGROUNDED', 'echoing the request is not a fabrication');
const invented = verify('Big Ben is 96 metres tall and was finished in 1859.', src, { operatorText: 'how tall is Big Ben' });
assert.deepEqual(invented.unsupportedClaims, ['96', '1859'], 'invented figures are still caught');
assert.equal(verify('Your food cost is 34% against an industry 28%.', [], { operatorText: 'what is my food cost' }).verdict, 'UNGROUNDED', 'no sources + invented numbers stays ungrounded');
assert.notEqual(verify('Working out 15 percent of 240 for you.', [], { operatorText: 'what is 15 percent of 240' }).verdict, 'UNGROUNDED', 'the operator\'s own numbers are echoes');
// Live 2026-09-27: a correct answer was withheld with unsupported:["I'll"]. Contractions of pronouns /
// function words name nothing; a possessive proper noun is still a claim.
const noSrc: never[] = [];
assert.equal(verify("Sure, I'll pull that up and we're set.", noSrc).verdict, 'NOT_APPLICABLE', "I'll / we're are not claims");
assert.equal(verify('Okay, Here\u2019s what It\u2019s doing, and Don\u2019t worry.', noSrc).verdict, 'NOT_APPLICABLE', 'curly-apostrophe contractions are not claims');
assert.deepEqual(verify("Yes, Tesla's margin fell.", noSrc).unsupportedClaims, ["Tesla's"], 'a possessive proper noun stays checkable');
// Solomon's own feature names are self-reference, with straight or curly apostrophes, possessive or not.
assert.equal(verify('Now opening God\u2019s Eye and Solomon\u2019s Kingmaker view.', noSrc).verdict, 'NOT_APPLICABLE', "God's Eye / Kingmaker are Solomon's own surfaces");
assert.deepEqual(verify("Opening God's Eye over Paris.", noSrc).unsupportedClaims, ['Paris'], 'a real place beside a self-name is still checked');
console.log('SPOKEN RAIL ECHO PASS 10/10');
