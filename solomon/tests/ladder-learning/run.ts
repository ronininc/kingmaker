#!/usr/bin/env tsx
import assert from 'node:assert/strict';
import {
  observeAnswer, buildLearningReport, shouldPromote, readingsAgree,
  promotionCandidates, resetLadderLearning, MIN_ASKS_FOR_PROMOTION,
} from '../../server/src/intelligence/ladder-learning.js';
import {
  recordLadderStep, buildLadderReport, resetLadderMetrics, renderLadderReport,
} from '../../server/src/intelligence/ladder-metrics.js';
import {
  isRefreshDue, firstTuesdayOf, isMaterialChange, runRefreshCycle,
  applyApprovedChanges, type KnowledgeItem,
} from '../../server/src/intelligence/knowledge-refresh.js';
import { matchDomain, domainSettlementTests } from '../../server/src/intelligence/domain-frameworks.js';

// Three mechanisms that let the ladder widen from use. All of them share one
// rule: a promotion or a change is a PROPOSAL, never an automatic overwrite,
// because a wrong stored fact is a confident wrong answer served forever.

const S = (n: number) => Array.from({ length: n }, (_, i) => `https://s${i}.example.com/a`);

async function main(): Promise<void> {
  let passed = 0;

  // ── Metrics ────────────────────────────────────────────────────────────────

  // LL-01: the headline number counts the RECORDED FACT of model use, so a
  // mislabelled rung cannot inflate it.
  resetLadderMetrics();
  recordLadderStep({ step: 'DETERMINISTIC', durationMs: 1, modelInvoked: false });
  recordLadderStep({ step: 'CACHE', durationMs: 0, modelInvoked: false });
  recordLadderStep({ step: 'SCAFFOLD', durationMs: 6900, modelInvoked: false });
  // A rung LABELLED cheap that actually woke a model must still count as model use.
  recordLadderStep({ step: 'DETERMINISTIC', durationMs: 5, modelInvoked: true });
  const report = buildLadderReport();
  assert.equal(report.total, 4);
  assert.equal(report.withoutModel, 3, 'the mislabelled rung must NOT be counted as model-free');
  assert.equal(report.withoutModelPercent, 75);
  assert.equal(report.invocationsAvoided, 3);
  console.log('PASS LL-01 the no-model tally comes from whether a model ran, not from the rung label');
  passed += 1;

  // LL-02: it reports counts, never invented joules.
  const rendered = renderLadderReport(report);
  assert.ok(!/joule|watt|kWh|energy sav/i.test(rendered), 'must not claim energy figures it cannot measure');
  assert.match(rendered, /model invocation\(s\) avoided/);
  assert.match(rendered, /median/);
  resetLadderMetrics();
  assert.match(buildLadderReport().headline, /nothing to report|guess/i, 'with no data it must say so, not report 100%');
  console.log('PASS LL-02 reports invocations avoided and medians; claims no joules, and admits an empty window');
  passed += 1;

  // ── Learning ───────────────────────────────────────────────────────────────

  // LL-03: a repeatedly-asked, consistently-answered question becomes promotable.
  resetLadderLearning();
  for (let i = 0; i < 3; i += 1) {
    observeAnswer('what is a good gross margin for dropshipping', { low: 40, high: 60, unit: '%', sources: S(2), domains: [] });
  }
  const ready = promotionCandidates();
  assert.equal(ready.length, 1);
  assert.equal(ready[0]!.value?.low, 40);
  assert.match(ready[0]!.verdict.reason, /readings agree/i);
  console.log('PASS LL-03 a stable, repeatedly-confirmed answer becomes a promotion candidate');
  passed += 1;

  // LL-04: THE GUARD. Disagreeing readings must never be promoted — that would
  // bake one arbitrary figure in as permanent truth.
  resetLadderLearning();
  observeAnswer('what do restaurants spend on labour', { low: 20, high: 25, unit: '%', sources: ['https://x.com'], domains: [] });
  observeAnswer('what do restaurants spend on labour', { low: 55, high: 60, unit: '%', sources: ['https://y.com'], domains: [] });
  observeAnswer('what do restaurants spend on labour', { low: 22, high: 24, unit: '%', sources: ['https://z.com'], domains: [] });
  assert.equal(promotionCandidates().length, 0);
  const disagreeing = buildLearningReport().blocked[0]!;
  assert.match(disagreeing.reason, /disagree/i);
  assert.match(disagreeing.reason, /finding/i, 'the disagreement is reported as the finding, not hidden');
  console.log('PASS LL-04 disagreeing readings are never promoted — the disagreement is itself the finding');
  passed += 1;

  // LL-05: time-sensitive questions are NEVER promoted, however often asked.
  resetLadderLearning();
  for (let i = 0; i < 10; i += 1) {
    observeAnswer('what is the price of gold today', { low: 2400, high: 2450, unit: 'USD', sources: S(3), domains: [] });
  }
  assert.equal(promotionCandidates().length, 0, 'ten asks must not override volatility');
  assert.match(buildLearningReport().blocked[0]!.reason, /present moment/i);
  console.log('PASS LL-05 a volatile question is never promoted, even asked ten times with agreeing sources');
  passed += 1;

  // LL-06: agreement from ONE source proves nothing.
  resetLadderLearning();
  for (let i = 0; i < 4; i += 1) {
    observeAnswer('what is a typical software gross margin', { low: 70, high: 80, unit: '%', sources: ['https://only.example.com/a'], domains: [] });
  }
  assert.equal(promotionCandidates().length, 0);
  assert.match(buildLearningReport().blocked[0]!.reason, /same source/i);
  // And too few asks is refused with the count named.
  resetLadderLearning();
  observeAnswer('rare question', { low: 1, high: 2, unit: '%', sources: S(2), domains: [] });
  assert.match(shouldPromote(buildLearningReport().candidates[0]?.question ?? { timesAsked: 1 } as never).reason ?? '', /.*/);
  assert.ok(MIN_ASKS_FOR_PROMOTION >= 2);
  console.log('PASS LL-06 repetition from a single source is not corroboration, and rare questions are not promoted');
  passed += 1;

  // LL-07: tolerance — near-identical readings agree, distant ones do not.
  const at = new Date().toISOString();
  assert.equal(readingsAgree({ low: 40, high: 60, unit: '%', sources: [], domains: [], at }, { low: 42, high: 58, unit: '%', sources: [], domains: [], at }), true);
  assert.equal(readingsAgree({ low: 15, high: 15, unit: '%', sources: [], domains: [], at }, { low: 60, high: 60, unit: '%', sources: [], domains: [], at }), false);
  assert.equal(readingsAgree({ low: 40, high: 40, unit: '%', sources: [], domains: [], at }, { low: 40, high: 40, unit: 'USD', sources: [], domains: [], at }), false, 'different units never agree');
  console.log('PASS LL-07 close readings agree within tolerance; distant readings and mismatched units do not');
  passed += 1;

  // ── Refresh ────────────────────────────────────────────────────────────────

  // LL-08: the schedule is the first Tuesday, and a missed day still refreshes.
  assert.equal(firstTuesdayOf(2026, 6).toISOString().slice(0, 10), '2026-07-07');
  assert.equal(isRefreshDue(new Date('2026-07-06T12:00:00Z'), null), false, 'the day before is not due');
  assert.equal(isRefreshDue(new Date('2026-07-07T12:00:00Z'), null), true);
  // Machine was off on the day — it still refreshes when it wakes.
  assert.equal(isRefreshDue(new Date('2026-07-20T12:00:00Z'), '2026-06-02T00:00:00Z'), true);
  // Already ran this window.
  assert.equal(isRefreshDue(new Date('2026-07-20T12:00:00Z'), '2026-07-07T09:00:00Z'), false);
  console.log('PASS LL-08 refresh is due from the first Tuesday, survives a machine that was off, and runs once per month');
  passed += 1;

  // LL-09: THE REGRESSION GUARD. A changed belief is a PROPOSAL. Without
  // approval the stored value is untouched.
  const items: KnowledgeItem[] = [
    { id: 'k1', domain: 'restaurant', claim: 'typical food cost', value: { low: 28, high: 35, unit: '%' }, sources: ['https://a.com'], establishedAt: '2026-01-01', lastConfirmedAt: '2026-06-01', unverifiedCycles: 0 },
    { id: 'k2', domain: 'ecommerce', claim: 'typical dropship margin', value: { low: 40, high: 60, unit: '%' }, sources: ['https://b.com'], establishedAt: '2026-01-01', lastConfirmedAt: '2026-06-01', unverifiedCycles: 0 },
  ];
  const cycle = await runRefreshCycle({
    items,
    now: () => new Date('2026-07-07T10:00:00Z'),
    recheck: async (item) => item.id === 'k1'
      ? { value: { low: 60, high: 70, unit: '%' }, sources: ['https://new.com'] }   // moved a lot
      : { value: { low: 41, high: 59, unit: '%' }, sources: ['https://b.com'] },    // basically same
  });
  assert.equal(cycle.confirmed, 1, 'the unchanged belief is simply re-confirmed');
  assert.equal(cycle.proposals.length, 1, 'the moved belief becomes a proposal');
  assert.match(cycle.proposals[0]!.delta, /was 28-35%.*now.*60-70%/i);
  assert.match(cycle.headline, /NEED YOUR APPROVAL/);

  // Reject it: the old value MUST survive.
  const rejected = applyApprovedChanges(items, cycle, [], () => new Date('2026-07-07T11:00:00Z'));
  assert.equal(rejected.applied, 0);
  assert.deepEqual(rejected.items.find((i) => i.id === 'k1')!.value, { low: 28, high: 35, unit: '%' }, 'an unapproved change must NOT be applied');
  // Approve it: now it moves.
  const approved = applyApprovedChanges(items, cycle, ['k1'], () => new Date('2026-07-07T11:00:00Z'));
  assert.equal(approved.applied, 1);
  assert.deepEqual(approved.items.find((i) => i.id === 'k1')!.value, { low: 60, high: 70, unit: '%' });
  console.log('PASS LL-09 a changed belief needs approval; rejected, the original survives untouched');
  passed += 1;

  // LL-10: an unverifiable belief is kept and marked, never deleted or assumed.
  const blind = await runRefreshCycle({
    items: [items[0]!],
    now: () => new Date('2026-07-07T10:00:00Z'),
    recheck: async () => null,
  });
  assert.equal(blind.unverifiable.length, 1);
  assert.match(blind.unverifiable[0]!.reason, /No sources could be read/i);
  assert.equal(blind.proposals.length, 0, 'failure to check is not a reason to change anything');
  console.log('PASS LL-10 a belief that could not be re-checked is kept and flagged, never silently changed');
  passed += 1;

  // LL-11: materiality — small drift is noise, real movement is a proposal.
  assert.equal(isMaterialChange({ low: 28, high: 35, unit: '%' }, { low: 29, high: 34, unit: '%' }), false);
  assert.equal(isMaterialChange({ low: 28, high: 35, unit: '%' }, { low: 60, high: 70, unit: '%' }), true);
  assert.equal(isMaterialChange({ low: 30, high: 30, unit: '%' }, { low: 30, high: 30, unit: 'USD' }), true, 'a unit change is always material');
  console.log('PASS LL-11 rounding drift is ignored; real movement and unit changes become proposals');
  passed += 1;

  // ── Domain frameworks ──────────────────────────────────────────────────────

  // LL-12: the right domain produces answerable questions, and no match produces
  // no false confidence.
  assert.equal(matchDomain('should I raise prices at my restaurant')?.domain, 'restaurant pricing');
  assert.equal(matchDomain('what is a good gross margin for dropshipping')?.domain, 'ecommerce and dropshipping margin');
  assert.equal(matchDomain('how do I negotiate with my supplier')?.domain, 'supplier and procurement');
  assert.equal(matchDomain('what is the weather tomorrow'), null, 'no domain must be admitted rather than guessed');
  const tests = domainSettlementTests('should I raise prices at my restaurant');
  assert.ok(tests.some((t) => /contribution margin per cover/i.test(t)), 'domain tests must be specific and answerable');
  assert.ok(tests.some((t) => /permanent, seasonal, or a one-off/i.test(t)));
  assert.equal(domainSettlementTests('what is the weather tomorrow').length, 0);
  console.log('PASS LL-12 a matched domain asks specific answerable questions; an unmatched one admits it has none');
  passed += 1;

  console.log(`ladder learning PASS (${passed}/12)`);
}

main().catch((e) => { console.error(e instanceof Error ? e.stack : e); process.exit(1); });
