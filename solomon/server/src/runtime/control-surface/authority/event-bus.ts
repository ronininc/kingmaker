// CONTROL EVENT BUS (WP1): in-process, TENANT-SCOPED fan-out for proposal/arming/tool events. A
// subscriber only ever receives events whose tenantId equals the tenant it subscribed with — there is no
// wildcard subscription, so no consumer (the SSE route included) can observe another tenant's events.
// A throwing subscriber never breaks the publisher or other subscribers.

import type { ControlEvent as SeededControlEvent, ControlEventBus as SeededControlEventBus } from '../contracts.js';
import { logger } from '../../../utils/logging.js';

// Post-integration source events extend the bus here; the seeded cs-v2 contract stays byte-identical.
//   planner.changed   the agent planner model changed (WP2)
//   bot_orders.asks   the CRM bots' open word-asks, shown in the control dock beside the proposals (solomon-bot-orders.ts)
//   studio_project.changed  a background studio project moved (studio-project/runner.ts): Sol Ghost's glow shows
//                     work while one is active, and a `spoken` line (an install to approve, done) is said aloud
//   key_handoff.console  headless: a turn started an API-key handoff the owner console takes at its terminal
//                     (api-key-handoff.ts); catalog fields only, never key material
export type ControlSourceEvent = SeededControlEvent
  | (Omit<SeededControlEvent, 'type'> & { type: 'planner.changed' })
  | (Omit<SeededControlEvent, 'type'> & { type: 'bot_orders.asks' })
  | (Omit<SeededControlEvent, 'type'> & { type: 'studio_project.changed' })
  | (Omit<SeededControlEvent, 'type'> & { type: 'key_handoff.console' });
export interface ControlSourceEventBus extends SeededControlEventBus {
  publish(event: ControlSourceEvent): void;
  observeSources(tenantId: string, fn: (event: ControlSourceEvent) => void): () => void;
}

export class InProcessControlEventBus implements ControlSourceEventBus, SeededControlEventBus {
  private readonly subscribers = new Map<string, Set<(event: ControlSourceEvent) => void>>();

  publish(event: ControlSourceEvent): void {
    const tenantId = String(event?.tenantId ?? '').trim();
    if (!tenantId) return;
    const set = this.subscribers.get(tenantId);
    if (!set || set.size === 0) return;
    for (const fn of [...set]) {
      try { fn(event); } catch (error) {
        logger.warn('control-surface', 'control event subscriber threw', { type: event.type, error: error instanceof Error ? error.message : String(error) });
      }
    }
  }

  // Seeded consumers receive only their declared event set; new source events never widen it.
  subscribe(tenantId: string, fn: (event: SeededControlEvent) => void): () => void {
    return this.observeSources(tenantId, (event) => { if (event.type !== 'planner.changed' && event.type !== 'bot_orders.asks' && event.type !== 'studio_project.changed' && event.type !== 'key_handoff.console') fn(event); });
  }

  observeSources(tenantId: string, fn: (event: ControlSourceEvent) => void): () => void {
    const key = String(tenantId ?? '').trim();
    if (!key) return () => undefined;
    let set = this.subscribers.get(key);
    if (!set) { set = new Set(); this.subscribers.set(key, set); }
    set.add(fn);
    return () => {
      const current = this.subscribers.get(key);
      if (!current) return;
      current.delete(fn);
      if (current.size === 0) this.subscribers.delete(key);
    };
  }

  subscriberCount(tenantId?: string): number {
    if (tenantId) return this.subscribers.get(tenantId)?.size ?? 0;
    let n = 0;
    for (const set of this.subscribers.values()) n += set.size;
    return n;
  }
}

export function createControlEventBus(): InProcessControlEventBus {
  return new InProcessControlEventBus();
}
