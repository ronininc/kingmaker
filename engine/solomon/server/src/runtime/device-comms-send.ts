// DEVICE COMMS SEND — the confirmed-send execute path: the operator's "yes" turns a resolved plan into a
// real, verified, audited send. This is the ONE irreversible tail of the device-orchestration loop, so it
// is gated many ways, all fail-closed, every attempt (incl. refusals) is written to the tamper-evident
// ledger, and the send is BOUND to exactly what the operator approved.
//
// GATES (all must pass; any failure → refused/blocked, no device touch):
//  1. EXPLICIT CONFIRMATION — the request must carry the operator's yes (confirmed === true).
//  2. RELEASE SWITCH — SOLOMON_DEVICE_SEND_ENABLED must be on. Default OFF: no live send exists until the
//     operator flips it AFTER the supervised Mac smoke-test + the voice release gate (99.99% accuracy).
//     (On a loopback sovereign box the approver is the owner's ROOT session — that is the intended local
//     model; this gate + the confirmation binding, not an interactive login, is what stops a stray send.)
//  3. AUTHENTICATED APPROVER — a session-bound approverId (the route supplies it; never the request body).
//  4. CONFIRMATION BINDING — if the caller passes the handle/message it was shown in the preview, the
//     re-derived plan MUST resolve to the SAME handle + message, or the send is blocked. This stops an
//     irreversible send to the wrong person if resolution drifts between preview and confirm.
//  5. IDEMPOTENCY — at most one send per (tenant, approver, handle, message) within a short window, so a
//     double-click / retry can never double-send.
//
// It re-derives the plan from the intent and runs the WHOLE action fresh on one actuator in a single atomic
// pass — navigate → stage the draft → send — authorising exactly the one committing step. chat.db remains
// the arbiter of landed; an unverified send is reported not-landed, never a false success.

import { planCommsTurn, buildMacCommsSources } from './device-comms-orchestrator.js';
import { executeDeviceAction, type DeviceRunState } from './device-action-executor.js';
import { deviceActionLedgerSink, type DeviceActionAuditSink } from './device-action-ledger.js';
import { execFileRunner, type ExecRunner } from './mac-device-actuator.js';
import { normHandle } from './handle-normalization.js';
import type { ContactSource } from './contact-resolver.js';

/** The hard release switch for a live device send. Fail-closed: off unless explicitly enabled. */
export function deviceCommsSendEnabled(): boolean {
  return String(process.env.SOLOMON_DEVICE_SEND_ENABLED ?? '').trim().toLowerCase() === 'true';
}

export interface DeviceCommsSendRequest {
  intent: string;
  /** The operator's explicit yes. */
  confirmed: boolean;
  /** Session-bound authenticated identity — supplied by the route, NEVER the request body. */
  approverId: string;
  tenantId: string;
  /** The handle the operator saw in the preview — the send fails closed if re-resolution drifts from it. */
  expectedHandle?: string;
  /** The message the operator saw — fails closed if the re-parsed message differs. */
  expectedMessage?: string;
  sources?: ContactSource[];
  runner?: ExecRunner;
}

export type DeviceCommsSendStatus = 'sent' | 'not_landed' | 'refused' | 'blocked';
export interface DeviceCommsSendResult {
  status: DeviceCommsSendStatus;
  landed: boolean;
  detail: string;
  resolvedHandle?: string;
  contactName?: string;
  runState?: DeviceRunState;
}

// At-most-once dedup across requests (double-click / retry). Per-process; a short window covers the
// realistic duplicate. Reserved BEFORE the send and kept for the window on ANY outcome, so an unverified
// send is not auto-re-sent. (A durable cross-restart dedup can layer on later.)
const recentSends = new Map<string, number>();
const SEND_DEDUP_TTL_MS = 90_000;
function sendKey(req: DeviceCommsSendRequest, handle: string, message: string): string {
  const sep = String.fromCharCode(31); // unit separator — cannot appear in a tenant/handle/message
  return [req.tenantId, req.approverId, normHandle(handle), message].join(sep);
}
function reserveSend(key: string, now: number): boolean {
  for (const [k, t] of recentSends) if (now - t > SEND_DEDUP_TTL_MS) recentSends.delete(k);
  if (recentSends.has(key)) return false;
  recentSends.set(key, now);
  return true;
}

function auditPlanLevel(audit: DeviceActionAuditSink, req: DeviceCommsSendRequest, phase: 'REFUSED', detail: string): void {
  audit.record({
    phase, surface: 'mac_app', appTarget: 'Messages', intent: req.intent, stepIndex: -1, kind: 'plan', risk: 'n/a',
    describe: 'device comms send attempt', confirmed: req.confirmed === true, landed: false, detail, evidenceUrl: null, changeSummary: null,
  });
}

export async function executeDeviceCommsSend(req: DeviceCommsSendRequest): Promise<DeviceCommsSendResult> {
  // The audit sink is built UP FRONT so even refused/blocked attempts leave a tamper-evident record.
  const audit = deviceActionLedgerSink(req.tenantId, String(req.approverId ?? '').trim() || 'unauthenticated');
  const refuse = (detail: string): DeviceCommsSendResult => { auditPlanLevel(audit, req, 'REFUSED', detail); return { status: 'refused', landed: false, detail }; };
  const block = (detail: string): DeviceCommsSendResult => { auditPlanLevel(audit, req, 'REFUSED', `blocked: ${detail}`); return { status: 'blocked', landed: false, detail }; };

  // GATE 1 — explicit operator confirmation.
  if (req.confirmed !== true) return refuse('No explicit operator confirmation — send refused (fail-closed).');
  // GATE 2 — the release switch (default off until the Mac smoke-test + voice release gate).
  if (!deviceCommsSendEnabled()) return refuse('Live device send is disabled (SOLOMON_DEVICE_SEND_ENABLED is off). Enable it only after the supervised Mac smoke-test and the voice release gate.');
  // GATE 3 — authenticated approver (bound to the session by the route).
  if (!String(req.approverId ?? '').trim()) return refuse('No authenticated approver identity — send refused.');
  // GATE 3.5 — a send MUST be bound to the preview the operator approved. Without the preview's handle
  // AND message, a bare {intent, confirmed:true} would send a freshly-resolved plan the operator never
  // saw; GATE 4 below only *matches* them WHEN present, so absence must fail closed here.
  if (!String(req.expectedHandle ?? '').trim() || req.expectedMessage === undefined) {
    return block('a send must be bound to the approved preview (expectedHandle + expectedMessage are required) — refusing an unbound send.');
  }

  const runner = req.runner ?? execFileRunner;
  const sources = req.sources ?? buildMacCommsSources({ runner });
  const turn = await planCommsTurn(req.intent, { sources, runner });

  // Only a fully-resolved, unambiguous Mac plan may send. Anything else fails closed with the reason.
  if (turn.status !== 'ready_to_confirm' || !turn.action || !turn.actuator) {
    return block(`the recipient/plan is not resolved: ${turn.reason}`);
  }

  // GATE 4 — bind the send to EXACTLY what the operator approved. If the preview's handle/message were
  // supplied, the re-derived plan must match them, or resolution drifted → refuse (wrong-person guard).
  // EXACT canonical equality (not handlesMatch's 10-digit-tail match): a re-resolution to a different
  // country-code variant sharing the same trailing digits is a DIFFERENT recipient the operator never
  // approved, and must block the send.
  if (req.expectedHandle && normHandle(turn.handle ?? '') !== normHandle(req.expectedHandle)) {
    return block(`the recipient resolved differently than you approved (approved ${req.expectedHandle}, now resolves to ${turn.handle ?? 'nothing'}) — not sending.`);
  }
  if (req.expectedMessage !== undefined && (turn.parsed?.message ?? '') !== req.expectedMessage) {
    return block('the message text changed since you approved — not sending.');
  }

  const sendIndex = turn.action.steps.findIndex((s) => s.kind === 'send' || s.kind === 'post');
  if (sendIndex < 0) return block('the plan has no committing send step.');

  // GATE 5 — idempotency: reserve this exact send; a duplicate within the window is refused (no re-send).
  if (!reserveSend(sendKey(req, turn.handle ?? '', turn.parsed?.message ?? ''), timeNow())) {
    return refuse('A matching send was just issued — refusing a duplicate (idempotency guard).');
  }

  // Atomic confirmed run: one fresh actuator does navigate → stage draft → send(confirmed at sendIndex).
  // Every step is written to the tamper-evident ledger under the authenticated approver.
  const runState = await executeDeviceAction(turn.action, turn.actuator, { confirmed: req.confirmed === true, confirmStepIndex: sendIndex, audit });

  if (runState.phase === 'COMPLETED' && runState.applied) {
    // HONEST detail: carry the actuator's own verification wording ("chat.db row" vs "UI-verified only"),
    // never a blanket "verified".
    return { status: 'sent', landed: true, detail: `Sent to ${turn.contactName ?? turn.handle}. ${runState.appliedDetail ?? ''}`.trim(), resolvedHandle: turn.handle, contactName: turn.contactName, runState };
  }
  return { status: 'not_landed', landed: false, detail: runState.reason, resolvedHandle: turn.handle, contactName: turn.contactName, runState };
}

// Isolated so the module has one clock reference (Date.now is fine in server runtime; only workflow scripts forbid it).
function timeNow(): number { return Date.now(); }
