// DEVICE-ACTION PER-STEP LEDGER — increment 10 of the device-orchestration loop. Every step of a device
// action (each benign step, the confirm checkpoint, and the committing send) is appended to the canonical
// tamper-evident, hash-chained ledger (storage/ledger.ts, recordType 'ACTION'), so there is an immutable,
// verifiable record of exactly what Solomon did on the device — and, just as important, what it did NOT do
// (a REFUSED prohibited step, an unconfirmed halt, a send that did not land).
//
// The executor emits into an injected SINK, so the safety loop stays actuator-agnostic and unit-testable:
// tests inject an in-memory sink and assert the trail; production injects the ledger sink that hash-chains
// each entry into the governed store (verifiable via verifyTenantChain).

import { appendLedger } from '../storage/ledger.js';
import { logger } from '../utils/logging.js';
import type { DeviceSurface, DeviceStepKind, StepRisk } from './device-action-governance.js';

export type DeviceAuditPhase = 'STEP_EXECUTED' | 'AWAITING_CONFIRM' | 'COMMITTED' | 'REFUSED' | 'FAILED';

export interface DeviceActionAuditEntry {
  phase: DeviceAuditPhase;
  surface: DeviceSurface;
  appTarget: string;
  intent: string;
  /** Step index, or -1 for a whole-plan event (a plan-level refusal). */
  stepIndex: number;
  kind: DeviceStepKind | 'plan';
  risk: StepRisk | 'n/a';
  describe: string;
  /** Whether this transition was performed under an explicit operator confirmation (true for a COMMITTED). */
  confirmed: boolean;
  /** For a COMMITTED/FAILED commit: whether the change verifiably landed. */
  landed: boolean | null;
  /** Verify detail / gate reason / error. */
  detail: string;
  /** The live screen pinned at the confirm checkpoint (the evidence the operator saw). */
  evidenceUrl: string | null;
  /** The before/after change summary shown at the gate. */
  changeSummary: string | null;
}

export interface DeviceActionAuditSink {
  record(entry: DeviceActionAuditEntry): void;
}

/** Map an audit entry to the canonical ledger's append params (pure — testable without a DB). The "what
 *  was attempted" is the request payload; the "what happened" is the response payload. recordType 'ACTION'. */
export function buildDeviceAuditLedgerParams(entry: DeviceActionAuditEntry, tenantId: string, userId: string): Parameters<typeof appendLedger>[0] {
  return {
    tenantId,
    userId,
    recordType: 'ACTION',
    requestPayload: {
      kind: 'device_action_step',
      phase: entry.phase,
      surface: entry.surface,
      appTarget: entry.appTarget,
      intent: entry.intent,
      stepIndex: entry.stepIndex,
      stepKind: entry.kind,
      risk: entry.risk,
      describe: entry.describe,
      confirmed: entry.confirmed,
    },
    responsePayload: {
      phase: entry.phase,
      landed: entry.landed,
      detail: entry.detail,
      evidenceUrl: entry.evidenceUrl,
      changeSummary: entry.changeSummary,
    },
  };
}

/** The production sink: each step hash-chains into the governed per-tenant ledger. A ledger THROW must not
 *  abort a mid-flight device action, so the append never rethrows — but it is LOUDLY logged (at error) so a
 *  send can never go silently un-recorded. The executor's own fail-closed gates remain the safety boundary. */
export function deviceActionLedgerSink(tenantId: string, userId: string): DeviceActionAuditSink {
  return {
    record(entry) {
      try { appendLedger(buildDeviceAuditLedgerParams(entry, tenantId, userId)); }
      catch (error) {
        logger.error('device-action-ledger', 'Failed to append a device-action audit record — the action is NOT on the ledger', {
          tenantId, userId, phase: entry.phase, stepKind: entry.kind, stepIndex: entry.stepIndex,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    },
  };
}

/** An in-memory sink for tests / live inspection of the trail. */
export function collectingDeviceAuditSink(): { sink: DeviceActionAuditSink; entries: () => DeviceActionAuditEntry[] } {
  const entries: DeviceActionAuditEntry[] = [];
  return { sink: { record: (e) => entries.push(e) }, entries: () => entries.slice() };
}
