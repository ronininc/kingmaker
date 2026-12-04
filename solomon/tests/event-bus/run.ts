#!/usr/bin/env tsx
import { createResultsHarness, initMetaGovernanceTestRuntime, bootstrapMetaGovernanceStorage } from '../meta-governance/setup.js';

initMetaGovernanceTestRuntime('solomon-event-bus-');

async function main(): Promise<void> {
  const harness = createResultsHarness('SOLOMON EVENT BUS VALIDATION');
  harness.start();
  await bootstrapMetaGovernanceStorage();

  const { publishSystemEvent, subscribeSystemEvent, resetEventSubscribers } = await import('../../server/src/runtime/control-plane/event-bus.js');

  resetEventSubscribers();
  let handledCount = 0;
  subscribeSystemEvent('notify-subscriber', 'order.completed', async () => {
    handledCount += 1;
    return { handled: true, detail: 'notification queued' };
  });

  const first = await publishSystemEvent({
    tenantId: 'primary',
    userId: 'tester',
    eventType: 'order.completed',
    payload: { orderId: 'ord-1' },
    idempotencyKey: 'order-completed-1',
  });
  const replay = await publishSystemEvent({
    tenantId: 'primary',
    userId: 'tester',
    eventType: 'order.completed',
    payload: { orderId: 'ord-1' },
    idempotencyKey: 'order-completed-1',
  });
  harness.check(
    'EVT-01 new events publish and notify subscribers exactly once',
    first.subscriberResults.length === 1 && handledCount === 1,
    `subscriberResults=${first.subscriberResults.length} handled=${handledCount}`,
  );

  harness.check(
    'EVT-02 idempotent replay does not rerun subscribers',
    replay.replayed === true && handledCount === 1,
    `replayed=${replay.replayed} handled=${handledCount}`,
  );

  harness.check(
    'EVT-03 published events preserve tenant scoping',
    first.event.tenantId === 'primary' && first.event.payload.orderId === 'ord-1',
    `${first.event.tenantId}/${String(first.event.payload.orderId)}`,
  );
  const otherTenant = await publishSystemEvent({
    tenantId: 'tenant-b',
    userId: 'tester-b',
    eventType: 'order.completed',
    payload: { orderId: 'ord-b' },
    idempotencyKey: 'order-completed-1',
  });
  harness.check(
    'EVT-04 idempotency keys dedupe only within their tenant',
    otherTenant.replayed === false
      && otherTenant.event.id !== first.event.id
      && otherTenant.event.tenantId === 'tenant-b'
      && handledCount === 2,
    `replayed=${otherTenant.replayed} tenant=${otherTenant.event.tenantId} handled=${handledCount}`,
  );

  harness.finish();
}

main().catch((error) => {
  console.error('Fatal:', error);
  process.exit(1);
});
