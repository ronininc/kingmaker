// Proof of delegation VERIFICATION — schema, code-shape, consistency, cross-check, strong verifier.
// Hermetic, pure/injectable.
import { createResultsHarness } from '../meta-governance/setup.js';
import {
  validateAgainstSchema, looksLikeCode, consistencyVote, crossCheckClaims, makeStrongVerifier, rerunPolicy,
  type Refuter,
} from '../../server/src/runtime/delegation-verification.js';
import { composeTaskPacket } from '../../server/src/runtime/external-brain-delegation.js';

const h = createResultsHarness('DELEGATION VERIFICATION (strong pass)');
h.start();

const schema = { type: 'object', required: ['reply', 'count'], properties: { reply: { type: 'string' }, count: { type: 'integer' } } };

async function main(): Promise<void> {
  // DV-01 schema validation
  h.check('DV-01 conforming JSON → valid', validateAgainstSchema('{"reply":"hi","count":3}', schema).valid, '');
  h.check('DV-01b missing required field → invalid', !validateAgainstSchema('{"reply":"hi"}', schema).valid, JSON.stringify(validateAgainstSchema('{"reply":"hi"}', schema).errors));
  h.check('DV-01c wrong type → invalid', !validateAgainstSchema('{"reply":"hi","count":"three"}', schema).valid, '');
  h.check('DV-01d non-JSON → invalid', !validateAgainstSchema('not json', schema).valid, '');

  // DV-02 code-shape pre-check
  h.check('DV-02 balanced code → plausible', looksLikeCode('function f(){ return 1; }').plausible, '');
  h.check('DV-02b prose lead-in → not code', !looksLikeCode('Here is the function you asked for: ...').plausible, '');
  h.check('DV-02c markdown fence → not code (strip it)', !looksLikeCode('```js\nx\n```').plausible, '');
  h.check('DV-02d a diff is recognized', looksLikeCode('@@ -1 +1 @@\n-old\n+new', 'diff').plausible, '');

  // DV-03 consistency vote
  h.check('DV-03 majority agree → agreed + answer', (() => { const v = consistencyVote(['open 9-5', 'Open 9-5', 'closed']); return v.agreed && v.answer !== null; })(), '');
  h.check('DV-03b no majority → not agreed, null answer', (() => { const v = consistencyVote(['a', 'b', 'c']); return !v.agreed && v.answer === null; })(), '');
  h.check('DV-03c empty → not agreed', consistencyVote([]).agreed === false, '');

  // DV-04 cross-check with an injected refuter
  const refuterAllOk: Refuter = async () => ({ refuted: false });
  const refuterOne: Refuter = async (c) => ({ refuted: /moon is cheese/i.test(c), reason: 'false' });
  h.check('DV-04 all claims survive a clean refuter', (await crossCheckClaims(['sky is blue', 'water is wet'], refuterAllOk)).survivedAll, '');
  const cc = await crossCheckClaims(['sky is blue', 'the moon is cheese'], refuterOne);
  h.check('DV-04b a false claim is refuted', !cc.survivedAll && cc.refuted.length === 1, JSON.stringify(cc.refuted));

  // DV-05 the composed strong verifier
  const { packet } = composeTaskPacket({ goal: 'return a reply', acceptanceCriteria: ['valid JSON'], outputContract: 'json {reply,count}' });
  const verifier = makeStrongVerifier({ jsonSchema: schema, refuter: refuterOne, claims: ['the moon is cheese'] });
  const checks = await verifier(packet, '{"reply":"hi"}');
  h.check('DV-05 strong verifier flags a schema failure', checks.some((c) => /schema/i.test(c.criterion) && c.met === false), JSON.stringify(checks));
  h.check('DV-05b strong verifier flags a refuted claim', checks.some((c) => /refut/i.test(c.criterion) && c.met === false), '');
  const okChecks = await makeStrongVerifier({ jsonSchema: schema })(packet, '{"reply":"hi","count":2}');
  h.check('DV-05c a conforming output passes the schema check', okChecks.every((c) => c.met), JSON.stringify(okChecks));

  // DV-06 rerun policy
  h.check('DV-06 structured output re-runs more than prose', rerunPolicy(packet).maxAttempts >= rerunPolicy(composeTaskPacket({ goal: 'write a haiku', acceptanceCriteria: ['short'], outputContract: 'plain text' }).packet).maxAttempts, '');

  h.finish();
}
void main();
