#!/usr/bin/env tsx
import assert from 'node:assert/strict';
import {
  checkUtterance,
  isProtectedAssertion,
  composeAnswer,
  composeCorrection,
  frictionFor,
  violatesSludgeSymmetry,
  renderTrackRecord,
} from '../../server/src/intelligence/interaction-model.js';

// Deep research produced ~70 interaction principles; an adversarial pass killed
// most of them for THIS user — a founder under time pressure who has said he
// does not want to be patronised. What survived is mostly prohibition, so this
// is a linter, not a generator: it does not write sentences, it refuses bad ones.

function main(): void {
  let passed = 0;

  // IM-01: pressure aimed at the PERSON is refused.
  for (const bad of [
    'You need to raise prices this quarter.',
    'You must cut the Tuesday shift.',
    'You have to deal with the supplier.',
  ]) {
    const v = checkUtterance(bad);
    assert.ok(v.some((x) => x.kind === 'CONTROLLING_PERSON'), `"${bad}" must be flagged`);
    assert.ok(v[0]!.instead.length > 10, 'every violation must carry a concrete rewrite');
  }
  console.log('PASS IM-01 second-person deontic pressure is refused, with a rewrite offered');
  passed += 1;

  // IM-02: THE DISTINCTION THAT MATTERS. Assertions about the WORLD stay blunt.
  // Softening a claim the evidence supports would be sandbagging.
  for (const claim of [
    'Margins in this sector are thin.',
    'Below 12% you are losing money on every cover.',
    'That supplier is 18% more expensive than Restaurant Depot.',
    'This will not work at your current volume.',
  ]) {
    assert.equal(checkUtterance(claim).filter((v) => v.kind === 'CONTROLLING_PERSON').length, 0, `"${claim}" is a claim about the world and must NOT be softened`);
    assert.equal(isProtectedAssertion(claim), true);
  }
  assert.equal(isProtectedAssertion('You must raise prices.'), false);
  console.log('PASS IM-02 blunt assertions about the world are protected; only pressure on the person is refused');
  passed += 1;

  // IM-03: confirmshaming is a named dark pattern and is refused.
  for (const shame of [
    'Any serious owner would fix this.',
    'If you really care about the business, do it now.',
    'Most successful operators would have moved already.',
  ]) {
    assert.ok(checkUtterance(shame).some((v) => v.kind === 'CONFIRMSHAMING'), `"${shame}" must be flagged`);
  }
  console.log('PASS IM-03 confirmshaming is refused — the number should argue, not the guilt');
  passed += 1;

  // IM-04: sycophancy. Flattery openers cost a line and buy nothing, and
  // agreement without a stated reason is how a model gets talked out of a
  // correct answer.
  assert.ok(checkUtterance('Great question! Here is the margin.').some((v) => v.kind === 'SYCOPHANTIC_OPENER'));
  assert.ok(checkUtterance("You're absolutely right, I'll change it.").some((v) => v.kind === 'SYCOPHANTIC_OPENER'));
  // The operator-fact carve-out: agreement IS allowed when it names the fact.
  assert.equal(
    checkUtterance('You are right that the lease renews in March, because that moves the break-even date.').filter((v) => v.kind === 'SYCOPHANTIC_OPENER').length,
    0,
    'agreement tied to a stated fact is legitimate — the answer may change on a FACT',
  );
  console.log('PASS IM-04 flattery and reasonless agreement are refused; agreement citing a fact is allowed');
  passed += 1;

  // IM-05: therapy register. Condescending from a business tool.
  for (const therapy of [
    'It sounds like you are feeling overwhelmed by the numbers.',
    'That must be really frustrating.',
    'What I am hearing is that cash is tight.',
    'Let me reflect back what you said.',
  ]) {
    assert.ok(checkUtterance(therapy).some((v) => v.kind === 'THERAPY_REGISTER'), `"${therapy}" must be flagged`);
  }
  console.log('PASS IM-05 reflective-listening and emotion-labelling registers are refused');
  passed += 1;

  // IM-06: a hedge with no number is unusable. Uncertainty belongs in the
  // sentence as a range.
  for (const hedge of ['It really depends on your market.', 'Hard to say what the margin should be.', 'That varies a lot.']) {
    assert.ok(checkUtterance(hedge).some((v) => v.kind === 'HEDGE_WITHOUT_NUMBER'), `"${hedge}" must be flagged`);
  }
  assert.equal(checkUtterance('About 40% (30–55% across the sources I read).').length, 0, 'a quantified range is exactly right');
  console.log('PASS IM-06 verbal hedges without a quantity are refused; a numeric range passes clean');
  passed += 1;

  // IM-07: apology inflation and unkeepable promises.
  assert.ok(checkUtterance('I am so sorry about that.').some((v) => v.kind === 'APOLOGY_INFLATION'));
  assert.ok(checkUtterance('It will not happen again.').some((v) => v.kind === 'APOLOGY_INFLATION'));
  console.log('PASS IM-07 inflated apologies and promises about future behaviour are refused');
  passed += 1;

  // IM-08: manufactured urgency and engagement bait. Both optimise for
  // something other than the operator's interest.
  assert.ok(checkUtterance('Act now before it is too late.').some((v) => v.kind === 'MANUFACTURED_URGENCY'));
  assert.ok(checkUtterance('Would you like me to tell you more?').some((v) => v.kind === 'ENGAGEMENT_BAIT'));
  assert.ok(checkUtterance('Anything else I can help with?').some((v) => v.kind === 'ENGAGEMENT_BAIT'));
  // A REAL deadline is not urgency theatre.
  assert.equal(checkUtterance('The supplier quote expires on the 14th.').length, 0);
  console.log('PASS IM-08 manufactured urgency and turn-baiting are refused; a real deadline passes');
  passed += 1;

  // ── Composition ────────────────────────────────────────────────────────────

  // IM-09: answer first, quantity with its range in the same sentence, coverage
  // stated, limitation as one clause — and nothing else.
  const answer = composeAnswer({
    answer: 'raising the set menu by £2 clears the wage increase.',
    quantity: { value: '£4,200/month', range: '£3,600–£4,900' },
    coverage: 'This is card sales only — cash and the Saturday market are not in it.',
    limitation: 'I cannot see your supplier invoices, so food cost is estimated.',
  });
  assert.ok(answer.startsWith('£4,200/month (£3,600–£4,900) —'), `answer must lead with the quantity and range: ${answer}`);
  assert.ok(answer.includes('card sales only'));
  assert.equal(checkUtterance(answer).length, 0, 'a well-composed answer must pass its own linter');
  console.log('PASS IM-09 answers lead with the quantity and its range, then coverage, then the limitation');
  passed += 1;

  // IM-10: a correction leads, unsoftened, with its source. Padding it with
  // validation buries the thing he needs.
  const correction = composeCorrection({ wrong: '30%', right: '8.8%', source: 'https://oysterlink.com/x' });
  assert.ok(correction.startsWith('That is not right:'), 'the correction is sentence one');
  assert.ok(correction.includes('8.8%') && correction.includes('30%'));
  assert.ok(correction.includes('oysterlink.com'), 'a correction carries its source');
  assert.equal(checkUtterance(correction).length, 0);
  console.log('PASS IM-10 a factual correction leads the reply, unsoftened, carrying its source');
  passed += 1;

  // ── Friction ───────────────────────────────────────────────────────────────

  // IM-11: friction ONLY where an action cannot be undone. Confirming a
  // reversible action substitutes the system's risk tolerance for the owner's.
  assert.deepEqual(frictionFor({ reversibility: 'REVERSIBLE', description: 'update the draft menu' }), { confirm: false, consequence: '' });
  const irreversible = frictionFor({ reversibility: 'IRREVERSIBLE', description: 'publish the price change to Clover', consequence: 'Every till and online menu updates immediately.' });
  assert.equal(irreversible.confirm, true);
  assert.match(irreversible.consequence, /immediately/);
  console.log('PASS IM-11 only irreversible actions get a confirmation, and it states the consequence');
  passed += 1;

  // IM-12: sludge symmetry — leaving must never cost more than arriving.
  assert.equal(violatesSludgeSymmetry(1, 5), true);
  assert.equal(violatesSludgeSymmetry(2, 2), false);
  assert.equal(violatesSludgeSymmetry(3, 1), false);
  console.log('PASS IM-12 undoing something may never take more steps than doing it');
  passed += 1;

  // IM-13: a track record is COMPUTED or it is not claimed. Asserting
  // reliability with no ledger behind it is the fabrication everything else here
  // exists to prevent.
  assert.match(renderTrackRecord(null), /No track record yet/);
  assert.match(renderTrackRecord({ metric: 'food cost', forecasts: 0, withinTolerance: 0 }), /No track record yet/);
  assert.match(renderTrackRecord({ metric: 'food cost', forecasts: 12, withinTolerance: 9 }), /Last 12 forecast\(s\) on food cost: 9 within tolerance/);
  console.log('PASS IM-13 a calibration claim requires resolved outcomes, or it says there are none');
  passed += 1;

  console.log(`interaction model PASS (${passed}/13)`);
}

main();
