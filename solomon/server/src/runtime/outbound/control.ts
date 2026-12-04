// OUTBOUND CONTROL — the one switch over the outbound loop: ARMED, STOPPED or TRIPPED.
//
// Fail closed: a tenant with no control row is STOPPED. Stop is always allowed and idempotent. A trip is a
// system act (safety-increasing); re-arming after one needs a named human who reads the trip reason back,
// so nobody re-arms without having heard why it stopped. armedAt starts the stop window: the trailing-
// bounce stop counts only sends after it. Only two acts set armedAt: the very first arm, and a re-arm
// from TRIPPED with the correct readback (the owner has heard the reason, so a fresh window starts).
//
// Three deliberate one-way rules, so neither the readback nor the window can be laundered:
//   • stop on a TRIPPED control leaves it TRIPPED (stop-then-arm would otherwise skip the readback);
//   • arm on an ARMED control changes nothing;
//   • arm from STOPPED keeps the previous armedAt (stop-then-arm would otherwise empty a window that
//     already holds two of the three hard bounces the stop allows).
import { getDb } from '../../storage/db.js';
import { ensureOutboundTables, outboundLedger, outboundNow, outboundTransaction, requireTenant, type Row } from './store.js';

export type OutboundControlState = 'ARMED' | 'STOPPED' | 'TRIPPED';

export interface OutboundControl {
  tenantId: string;
  state: OutboundControlState;
  reason: string;
  changedBy: string;
  changedAt: string;
  armedAt: string | null;
}

const NEVER = '1970-01-01T00:00:00.000Z';
const STATES: readonly OutboundControlState[] = ['ARMED', 'STOPPED', 'TRIPPED'];

/** No row → STOPPED. An unreadable state → STOPPED. */
export function getOutboundControl(tenantId: string): OutboundControl {
  requireTenant(tenantId);
  ensureOutboundTables();
  const row = getDb().prepare('SELECT * FROM ob_control WHERE tenant_id = ?').get(tenantId) as Row | undefined;
  if (!row) return { tenantId, state: 'STOPPED', reason: 'NOT_ARMED: outbound has never been armed for this tenant', changedBy: 'system', changedAt: NEVER, armedAt: null };
  const state = STATES.includes(String(row.state) as OutboundControlState) ? String(row.state) as OutboundControlState : 'STOPPED';
  return {
    tenantId,
    state,
    reason: String(row.reason ?? ''),
    changedBy: String(row.changed_by ?? 'system'),
    changedAt: String(row.changed_at ?? NEVER),
    armedAt: row.armed_at == null ? null : String(row.armed_at),
  };
}

function writeControl(next: OutboundControl, kind: string, recordType: 'DECISION' | 'ACTION', detail: Record<string, unknown> = {}): OutboundControl {
  outboundTransaction(kind, () => {
    getDb().prepare(`INSERT INTO ob_control (tenant_id, state, reason, changed_by, changed_at, armed_at) VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT(tenant_id) DO UPDATE SET state = excluded.state, reason = excluded.reason, changed_by = excluded.changed_by,
        changed_at = excluded.changed_at, armed_at = excluded.armed_at`)
      .run(next.tenantId, next.state, next.reason, next.changedBy, next.changedAt, next.armedAt);
    outboundLedger({ tenantId: next.tenantId, userId: next.changedBy, recordType, kind, detail: { state: next.state, reason: next.reason, armedAt: next.armedAt, ...detail } });
  });
  return next;
}

/** Always allowed, idempotent. A TRIPPED control stays TRIPPED (it is already not sending). */
export function stopOutbound(tenantId: string, by: string, reason?: string): OutboundControl {
  const current = getOutboundControl(tenantId);
  const who = String(by ?? '').trim() || 'unnamed';
  if (current.state === 'TRIPPED') {
    outboundLedger({ tenantId, userId: who, recordType: 'ACTION', kind: 'outbound.stop', detail: { state: 'TRIPPED', note: 'already tripped; stays tripped until re-armed with the readback' } });
    return current;
  }
  if (current.state === 'STOPPED' && current.changedAt !== NEVER) return current;
  return writeControl({ tenantId, state: 'STOPPED', reason: String(reason ?? '').trim() || `stopped by ${who}`, changedBy: who, changedAt: outboundNow(), armedAt: current.armedAt }, 'outbound.stop', 'ACTION');
}

/** System act, safety-increasing. Already TRIPPED → unchanged, so the first reason is the readback. */
export function tripOutbound(tenantId: string, reason: string): OutboundControl {
  const current = getOutboundControl(tenantId);
  if (current.state === 'TRIPPED') return current;
  const why = String(reason ?? '').trim() || 'tripped without a stated reason';
  return writeControl({ tenantId, state: 'TRIPPED', reason: why, changedBy: 'system', changedAt: outboundNow(), armedAt: current.armedAt }, 'outbound.trip', 'DECISION', { from: current.state });
}

/**
 * Arm. Needs a named human. From TRIPPED the readback must equal the trip reason. Already ARMED → unchanged.
 * armedAt (the start of the stop window) is set on the first arm and on a TRIPPED → ARMED readback only;
 * STOPPED → ARMED keeps the window it had.
 */
export function armOutbound(tenantId: string, by: string, readback: string): OutboundControl {
  const who = String(by ?? '').trim();
  if (!who) throw new Error('ARM_REQUIRES_A_NAMED_HUMAN');
  const current = getOutboundControl(tenantId);
  if (current.state === 'ARMED') return current;
  const fromTrip = current.state === 'TRIPPED';
  if (fromTrip && String(readback ?? '').trim() !== current.reason.trim()) throw new Error('ARM_READBACK_MISMATCH');
  const at = outboundNow();
  const armedAt = fromTrip || !current.armedAt ? at : current.armedAt;
  return writeControl({ tenantId, state: 'ARMED', reason: `armed by ${who}`, changedBy: who, changedAt: at, armedAt }, 'outbound.arm', 'ACTION', { from: current.state, readbackMatched: fromTrip, freshWindow: armedAt === at });
}
