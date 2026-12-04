#!/usr/bin/env tsx
import assert from 'node:assert/strict';
import {
  judgePremium,
  filterPremiumQuotes,
  landedCostFor,
  buildNegotiationPosition,
  createNegotiationDraft,
  buildMorningApprovalQueue,
  approveDraft,
  approveDraftBatch,
  MORNING_DRAFT_TARGET,
  DEFAULT_PREMIUM_STANDARD,
  type SupplierQuote,
} from '../../server/src/runtime/supplier-negotiation.js';

const NOW = '2026-07-25T07:00:00.000Z';

function premiumQuote(over: Partial<SupplierQuote> = {}): SupplierQuote {
  return {
    supplierId: 'sup-1', supplierName: 'Shenzhen Optics', platform: 'alibaba',
    productRef: 'smart-glasses-pro', unitPriceMinor: 6000, moq: 50,
    shippingPerUnitMinor: 400, dutyBasisPoints: 250, leadTimeDays: 18,
    sourceUrl: 'https://www.alibaba.com/product-detail/x', observedAt: NOW,
    supplierVerified: true, tradeAssurance: true, rating: 4.8, reviewCount: 320,
    yearsActive: 7, authenticityVerified: true,
    ...over,
  };
}

function main(): void {
  let passed = 0;

  // SN-01: landed cost includes shipping AND duty — the number buyers get wrong.
  const landed = landedCostFor(premiumQuote(), 100);
  assert.equal(landed.dutyPerUnitMinor, 150); // 2.5% of 6000
  assert.equal(landed.landedUnitMinor, 6000 + 400 + 150);
  assert.equal(landed.moqSatisfied, true);
  console.log(`PASS SN-01 landed cost = unit + shipping + duty (${landed.landedUnitMinor} minor units)`);
  passed += 1;

  // SN-02: PREMIUM GATE — a fully evidenced supplier passes.
  const good = judgePremium(premiumQuote());
  assert.equal(good.premium, true);
  assert.equal(good.failures.length, 0);
  assert.ok(good.evidence.length >= 5);
  console.log(`PASS SN-02 fully evidenced supplier clears the premium bar (${good.evidence.length} evidence items)`);
  passed += 1;

  // SN-03: FAIL-CLOSED — a missing field is a failure, never a pass.
  const bare = judgePremium({
    supplierId: 's', supplierName: 'Unknown Trading', platform: 'alibaba',
    productRef: 'x', unitPriceMinor: 1000, moq: 1, observedAt: NOW,
  });
  assert.equal(bare.premium, false);
  for (const expected of ['not platform-verified', 'no trade assurance', 'authenticity not evidenced', 'no supplier rating', 'no review count', 'trading history unknown', 'no source URL']) {
    assert.ok(bare.failures.some((f) => f.includes(expected)), `missing failure: ${expected}`);
  }
  console.log(`PASS SN-03 a supplier with no evidence fails closed on all ${bare.failures.length} checks`);
  passed += 1;

  // SN-04: each premium dimension is independently enforced.
  assert.equal(judgePremium(premiumQuote({ rating: 4.1 })).premium, false);
  assert.equal(judgePremium(premiumQuote({ reviewCount: 10 })).premium, false);
  assert.equal(judgePremium(premiumQuote({ yearsActive: 1 })).premium, false);
  assert.equal(judgePremium(premiumQuote({ supplierVerified: false })).premium, false);
  assert.equal(judgePremium(premiumQuote({ tradeAssurance: false })).premium, false);
  assert.equal(judgePremium(premiumQuote({ authenticityVerified: false })).premium, false);
  console.log('PASS SN-04 rating, reviews, tenure, verification, assurance and authenticity each independently block');
  passed += 1;

  // SN-05: filtering keeps premium suppliers and REPORTS the rejects (never hides them).
  const mixed = [premiumQuote(), premiumQuote({ supplierId: 'sup-2', supplierName: 'Cheap Co', rating: 3.9, unitPriceMinor: 3000 })];
  const { accepted, rejected } = filterPremiumQuotes(mixed);
  assert.equal(accepted.length, 1);
  assert.equal(accepted[0].supplierId, 'sup-1');
  assert.equal(rejected.length, 1);
  assert.ok(rejected[0].failures.some((f) => /rating 3.9/.test(f)));
  console.log('PASS SN-05 cheaper-but-unverified supplier is rejected with its reason, not silently dropped');
  passed += 1;

  // SN-06: the walk-away price is arithmetic from the founder's margin floor.
  const position = buildNegotiationPosition({
    targetRetailMinor: 14900, minimumMarginBasisPoints: 4000, quantity: 100,
    quotes: [premiumQuote()],
  });
  assert.equal(position.walkAwayUnitMinor, Math.floor((14900 * 6000) / 10000)); // 8940
  assert.ok(position.targetUnitMinor < position.walkAwayUnitMinor, 'ask must sit below walk-away');
  assert.equal(position.meetsMarginFloor, true);
  console.log(`PASS SN-06 walk-away ${position.walkAwayUnitMinor} derived from a 40% floor; ask ${position.targetUnitMinor} sits below it`);
  passed += 1;

  // SN-07: a quote that does NOT clear the floor says so explicitly.
  const thin = buildNegotiationPosition({
    targetRetailMinor: 7000, minimumMarginBasisPoints: 4000, quantity: 100,
    quotes: [premiumQuote()],
  });
  assert.equal(thin.meetsMarginFloor, false);
  assert.ok(thin.rationale.some((r) => /ABOVE the walk-away/.test(r)));
  console.log('PASS SN-07 an unprofitable quote is flagged as above walk-away, with the shortfall stated');
  passed += 1;

  // SN-08: the draft cites REAL figures and a REAL competing quote — never invented.
  const competitor = premiumQuote({ supplierId: 'sup-3', supplierName: 'Canton Vision', unitPriceMinor: 6600 });
  const draft = createNegotiationDraft({
    id: 'draft-1', quote: premiumQuote(), createdAt: NOW,
    input: { targetRetailMinor: 14900, minimumMarginBasisPoints: 4000, quantity: 100, quotes: [premiumQuote(), competitor] },
  });
  assert.ok(draft.message.includes('Shenzhen Optics'));
  assert.ok(draft.message.includes('$65.50'), draft.message); // 6000+400+150 landed
  // A real competing PRICE is cited as leverage, but the competitor is NOT named —
  // revealing your alternative supplier hands the counterparty your supply chain.
  assert.ok(draft.message.includes('$71.65'), 'must cite the real competing landed price');
  assert.ok(!draft.message.includes('Canton Vision'), 'must not leak the competing supplier name');
  assert.ok(!/lowest price anywhere|guarantee/i.test(draft.message));
  assert.match(draft.message, /final approval/);
  assert.match(draft.message, /does not place or commit an order/);
  // THE ASK MUST IMPROVE ON THE CURRENT OFFER, never exceed it.
  assert.ok(draft.position.targetUnitMinor < draft.position.best!.landedUnitMinor,
    `ask ${draft.position.targetUnitMinor} must be below the current landed ${draft.position.best!.landedUnitMinor}`);
  console.log(`PASS SN-08 draft cites real figures, withholds the competitor name, and asks BELOW the current offer (${draft.position.targetUnitMinor} < ${draft.position.best!.landedUnitMinor})`);
  passed += 1;

  // SN-09: THE HARD BOUNDARY — a draft is never sent and cannot self-approve.
  assert.equal(draft.sent, false);
  assert.equal(draft.stage, 'DRAFTED');
  assert.throws(() => approveDraft(draft, '', NOW), /APPROVAL_REQUIRES_A_NAMED_HUMAN/);
  const approved = approveDraft(draft, 'robbie', NOW);
  assert.equal(approved.stage, 'APPROVED');
  assert.equal(approved.sent, false, 'approval must NOT dispatch — sending stays a separate human act');
  assert.throws(() => approveDraft(approved, 'robbie', NOW), /DRAFT_NOT_APPROVABLE_FROM_APPROVED/);
  console.log('PASS SN-09 drafts never self-send; approval needs a named human and still does not dispatch');
  passed += 1;

  // SN-10: MORNING QUEUE — ten best-margin drafts, ranked.
  const many = Array.from({ length: 14 }, (_, i) => createNegotiationDraft({
    id: `d-${i}`, quote: premiumQuote({ supplierId: `s-${i}`, unitPriceMinor: 5000 + i * 200 }), createdAt: NOW,
    input: { targetRetailMinor: 14900, minimumMarginBasisPoints: 3000, quantity: 100, quotes: [premiumQuote({ supplierId: `s-${i}`, unitPriceMinor: 5000 + i * 200 })] },
  }));
  const queue = buildMorningApprovalQueue(many, '2026-07-25');
  assert.equal(queue.drafts.length, MORNING_DRAFT_TARGET);
  const margins = queue.drafts.map((d) => d.position.currentMarginBasisPoints);
  assert.deepEqual(margins, [...margins].sort((a, b) => b - a), 'best margin first');
  assert.match(queue.headline, /10 merchant draft\(s\) ready for your approval/);
  assert.match(queue.manifestHash, /^[a-f0-9]{64}$/);
  console.log(`PASS SN-10 morning queue returns the ${MORNING_DRAFT_TARGET} best-margin drafts, ranked`);
  passed += 1;

  // SN-11: a short queue admits it rather than padding with invented suppliers.
  const thinQueue = buildMorningApprovalQueue(many.slice(0, 3), '2026-07-25');
  assert.equal(thinQueue.drafts.length, 3);
  assert.equal(thinQueue.shortfall, 7);
  assert.match(thinQueue.headline, /will not invent suppliers/);
  console.log('PASS SN-11 a short morning queue reports the shortfall and refuses to invent suppliers');
  passed += 1;

  // SN-12: with no quotes at all, nothing is drafted and it says why.
  const empty = buildMorningApprovalQueue([], '2026-07-25');
  assert.equal(empty.drafts.length, 0);
  assert.match(empty.headline, /No supplier drafts are ready/);
  const noQuote = buildNegotiationPosition({ targetRetailMinor: 10000, minimumMarginBasisPoints: 3000, quantity: 10, quotes: [] });
  assert.equal(noQuote.best, null);
  assert.ok(noQuote.rationale.some((r) => /nothing to negotiate against/.test(r)));
  console.log('PASS SN-12 no quotes yields no drafts and a truthful reason, never a fabricated approach');
  passed += 1;

  // SN-13: one click approves the exact frozen queue, without granting purchasing authority.
  const batch = approveDraftBatch(queue, queue.manifestHash, 'robbie', NOW);
  assert.equal(batch.drafts.length, 10);
  assert.ok(batch.drafts.every((item) => item.stage === 'APPROVED' && item.sent === false));
  assert.equal(batch.authority, 'SEND_NEGOTIATION_MESSAGES_ONLY');
  assert.ok(batch.excludedAuthority.includes('PURCHASE'));
  assert.ok(batch.excludedAuthority.includes('SPEND_MONEY'));
  console.log('PASS SN-13 Send All approves the frozen message batch only; no purchase or spend authority');
  passed += 1;

  // SN-14: one changed byte after review invalidates the whole batch.
  const changed = { ...queue, drafts: queue.drafts.map((item, index) => index === 0 ? { ...item, message: `${item.message} changed` } : item) };
  assert.throws(() => approveDraftBatch(changed, queue.manifestHash, 'robbie', NOW), /BATCH_MANIFEST_MISMATCH/);
  console.log('PASS SN-14 a changed message cannot slip through a stale Send All approval');
  passed += 1;

  // SN-15: an empty queue and anonymous click both fail closed.
  assert.throws(() => approveDraftBatch(queue, queue.manifestHash, '', NOW), /BATCH_APPROVAL_REQUIRES_A_NAMED_HUMAN/);
  assert.throws(() => approveDraftBatch(empty, empty.manifestHash, 'robbie', NOW), /BATCH_APPROVAL_REQUIRES_AT_LEAST_ONE_DRAFT/);
  console.log('PASS SN-15 Send All requires a named operator and at least one visible draft');
  passed += 1;

  console.log(`supplier negotiation PASS (${passed}/15)`);
}

main();
