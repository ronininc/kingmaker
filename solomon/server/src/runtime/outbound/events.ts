// OUTBOUND CHANGE EVENTS — what makes /api/outbound/events push a fresh snapshot (slice 2, plan §6).
//
// Every outbound state change already goes through outboundLedger() (stop, arm, trip, stage, drop, approve,
// refuse, expire, declare, suppress, config), so store.ts calls notifyOutboundChanged there: one hook point.
// Notifications are coalesced per tenant with setImmediate, so a listener runs after the transaction that
// wrote the change has committed and reads committed state, and a burst of rows (a batch approval writes one
// event per item) pushes one snapshot, not twenty. Pure in-process fan-out: no storage, no socket.
import { logger } from '../../utils/logging.js';

const listeners = new Map<string, Set<() => void>>();
const pending = new Set<string>();

/** Subscribe to one tenant's outbound changes. Returns the unsubscribe. */
export function onOutboundChanged(tenantId: string, fn: () => void): () => void {
  const key = String(tenantId ?? '').trim();
  let set = listeners.get(key);
  if (!set) { set = new Set(); listeners.set(key, set); }
  set.add(fn);
  return () => {
    const current = listeners.get(key);
    if (!current) return;
    current.delete(fn);
    if (current.size === 0) listeners.delete(key);
  };
}

/** Schedule one notification for the tenant (no-op when nobody listens). Never throws. */
export function notifyOutboundChanged(tenantId: string): void {
  const key = String(tenantId ?? '').trim();
  if (!listeners.has(key) || pending.has(key)) return;
  pending.add(key);
  setImmediate(() => {
    pending.delete(key);
    for (const fn of [...(listeners.get(key) ?? [])]) {
      try { fn(); } catch (error) { logger.warn('outbound', 'An outbound change listener threw', { error: error instanceof Error ? error.message : String(error) }); }
    }
  });
}

/** Test seam. */
export function __resetOutboundEventsForTests(): void { listeners.clear(); pending.clear(); }
