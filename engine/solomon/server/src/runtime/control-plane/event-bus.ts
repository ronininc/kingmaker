import type { EventSubscriberResult, SystemEventEnvelope } from '../../../../contracts/types.js';
import { getGovernanceStorage } from '../../storage/db.js';
import { appendMetaSystemEvent } from '../../storage/meta-governance.js';
import { mapSystemEventRecord } from './shared.js';

type EventHandler = (event: SystemEventEnvelope) => { handled: boolean; detail: string } | Promise<{ handled: boolean; detail: string }>;

interface SubscriberRecord {
  subscriberId: string;
  eventType: string;
  handler: EventHandler;
}

const subscribers = new Map<string, SubscriberRecord>();

function readEventByIdempotencyKey(tenantId: string, idempotencyKey: string): SystemEventEnvelope | null {
  return getGovernanceStorage().read('readMetaEventByIdempotencyKey', (db) => {
    const row = db.prepare('SELECT * FROM meta_system_events WHERE tenantId = ? AND idempotencyKey = ? LIMIT 1')
      .get(tenantId, idempotencyKey) as {
      id: string;
      schemaVersion: string;
      eventType: string;
      tenantId: string;
      userId: string;
      sessionId: string | null;
      workflowId: string | null;
      idempotencyKey: string;
      causalEventId: string | null;
      payloadJson: string;
      createdAt: string;
      ledgerHash: string;
    } | undefined;
    return row ? mapSystemEventRecord(row) : null;
  });
}

export function resetEventSubscribers(): void {
  subscribers.clear();
}

export function subscribeSystemEvent(subscriberId: string, eventType: string, handler: EventHandler): void {
  subscribers.set(subscriberId, { subscriberId, eventType, handler });
}

export async function publishSystemEvent(params: {
  tenantId: string;
  userId: string;
  eventType: string;
  payload: Record<string, unknown>;
  idempotencyKey: string;
  sessionId?: string | null;
  workflowId?: string | null;
  causalEventId?: string | null;
  schemaVersion?: string;
}): Promise<{ event: SystemEventEnvelope; subscriberResults: EventSubscriberResult[]; replayed: boolean }> {
  const existing = readEventByIdempotencyKey(params.tenantId, params.idempotencyKey);
  if (existing) {
    return { event: existing, subscriberResults: [], replayed: true };
  }

  const event = mapSystemEventRecord(
    appendMetaSystemEvent({
      tenantId: params.tenantId,
      userId: params.userId,
      eventType: params.eventType,
      payload: params.payload,
      sessionId: params.sessionId ?? null,
      workflowId: params.workflowId ?? null,
      idempotencyKey: params.idempotencyKey,
      causalEventId: params.causalEventId ?? null,
      schemaVersion: params.schemaVersion ?? '1',
    }),
  );

  const subscriberResults: EventSubscriberResult[] = [];
  for (const subscriber of subscribers.values()) {
    if (subscriber.eventType !== '*' && subscriber.eventType !== params.eventType) {
      continue;
    }
    try {
      const result = await subscriber.handler(event);
      subscriberResults.push({
        subscriberId: subscriber.subscriberId,
        handled: result.handled,
        detail: result.detail,
      });
    } catch (error) {
      subscriberResults.push({
        subscriberId: subscriber.subscriberId,
        handled: false,
        detail: error instanceof Error ? error.message : String(error),
      });
    }
  }

  return { event, subscriberResults, replayed: false };
}
