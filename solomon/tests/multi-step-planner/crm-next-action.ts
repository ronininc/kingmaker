import assert from 'node:assert/strict';
import { planMultiStep } from '../../server/src/runtime/multi-step-planner.js';

const context = { tenantId: 'synthetic-next-action', userId: 'fixture-operator', conversationId: 'fixture-next-action' };

async function main(): Promise<void> {
  for (const transcript of [
    'give me my revenue brief and the next best sales action',
    'show my pipeline and the next sales action',
    'give me my revenue brief for next month',
  ]) {
    const plan = await planMultiStep({ ...context, transcript });
    assert.equal(plan.multiStep, false, transcript);
    assert.equal(plan.hops.length, 1, transcript);
    assert.equal(plan.hops[0].segment, transcript, 'the entire CRM request must survive segmentation');
    assert.equal(plan.hops[0].route, 'crm', transcript);
  }
  for (const transcript of [
    'research competitor pricing, next decide whether to raise prices',
    'research competitor pricing, next, decide whether to raise prices',
    'research competitor pricing and then decide whether to raise prices',
    'research competitor pricing, next please decide whether to raise prices',
  ]) {
    const plan = await planMultiStep({ ...context, transcript });
    assert.equal(plan.multiStep, true, transcript);
    assert.deepEqual(plan.hops.map((hop) => hop.route), ['research', 'decision'], transcript);
  }
  const readNext = await planMultiStep({ ...context, transcript: 'research competitor pricing, next show my pipeline' });
  assert.equal(readNext.multiStep, true);
  assert.deepEqual(readNext.hops.map((hop) => hop.route), ['research', 'crm']);
  console.log('MULTI_STEP_CRM_NEXT_ACTION_PASS 3 intact CRM reads; 5 explicit sequences');
}
main().catch((error) => { console.error(error); process.exit(1); });
