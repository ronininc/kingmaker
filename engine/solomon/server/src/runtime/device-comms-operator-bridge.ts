// DEVICE COMMS OPERATOR BRIDGE — the last wiring hop of the device-orchestration loop. When the operator
// brain classifies a turn as a MESSAGE to the Mac messaging surface, this runs planCommsTurn (parse →
// resolve the recipient → build the actuator) and attaches the LOCKED before/after preview to the plan the
// evidence box renders. So "text Sarah: your order ships today" flows all the way to the evidence box.
//
// GATES (fail-closed):
//  • Only a MESSAGE action bound to messages_sms goes through — email/other targets are left untouched.
//  • DRIVING THE REAL DEVICE (opening Messages, staging the draft, pinning the live screen) is off by
//    default (SOLOMON_DEVICE_DRIVE_ENABLED). Until the operator's one-time Mac smoke-test flips it on, the
//    preview is FORECAST-ONLY: it shows what WILL change, without touching the device. Nothing here sends —
//    the actual confirmed send is a separate, still-gated execute path (no live send until voice-perfect +
//    the smoke test, per the autonomy release gate).
//  • Any failure returns the plan unchanged — a device-lane hiccup must never break the turn.

import type { OperatorPlanView } from '../../../contracts/types.js';
import { planCommsTurn, buildMacCommsSources } from './device-comms-orchestrator.js';
import { buildDeviceActionDiff, deviceActionDiffToView } from './device-action-diff.js';
import { executeDeviceAction } from './device-action-executor.js';
import { execFileRunner, type ExecRunner } from './mac-device-actuator.js';
import type { ContactSource } from './contact-resolver.js';
import { deviceActionLedgerSink, type DeviceActionAuditSink } from './device-action-ledger.js';

const MAC_TARGETS = new Set(['messages_sms']);

/** Whether Solomon may DRIVE the real Messages app for a live before-screen. Fail-closed: off unless the
 *  operator has explicitly enabled it (after the supervised Mac smoke-test). */
export function deviceCommsDriveEnabled(): boolean {
  return String(process.env.SOLOMON_DEVICE_DRIVE_ENABLED ?? '').trim().toLowerCase() === 'true';
}

export interface DeviceCommsBridgeDeps {
  /** Contact sources for resolution; defaults to macOS Contacts (+ CRM if a search fn is supplied elsewhere). */
  sources?: ContactSource[];
  runner?: ExecRunner;
  /** Override the device-drive gate (tests). Defaults to deviceCommsDriveEnabled(). */
  driveDevice?: boolean;
  /** When driving the device, each step is recorded into this tamper-evident sink (deviceActionLedgerSink). */
  audit?: DeviceActionAuditSink;
  /** Tenant/user to bind the production ledger sink to when driving the device and no explicit `audit` sink
   *  is injected. Without an audit sink AND without these, the bridge will NOT drive the real device (it
   *  degrades to forecast-only) so pre-confirmation device activity is never left off the ledger. */
  tenantId?: string;
  userId?: string;
}

function dedupe(xs: string[]): string[] { return [...new Set(xs.filter(Boolean))]; }

/**
 * Enrich a projected operator plan with the device-comms before/after preview when it is a Mac MESSAGE.
 * Returns the plan unchanged for any non-device intent, and fails closed (unchanged) on any error.
 */
export async function attachDeviceCommsPreview(view: OperatorPlanView, intent: string, deps: DeviceCommsBridgeDeps = {}): Promise<OperatorPlanView> {
  if (view.action !== 'MESSAGE') return view;
  // A MESSAGE bound to a non-Mac surface (email etc.) is not this lane's job.
  if (view.targetSystem && !MAC_TARGETS.has(view.targetSystem)) return view;

  try {
    const runner = deps.runner ?? execFileRunner;
    const sources = deps.sources ?? buildMacCommsSources({ runner });
    const turn = await planCommsTurn(intent, { sources, runner });

    if (turn.status === 'unrecognized' || turn.status === 'unsupported_surface') return view;

    if (turn.status === 'not_found' || turn.status === 'ambiguous') {
      // The recipient couldn't be pinned — the box shows a BLOCKED plan asking the operator to resolve it.
      return { ...view, status: 'BLOCKED_NEEDS_INPUT', blocked: true, needsConfirmation: false, claim: turn.narration, unknowns: dedupe([...view.unknowns, turn.narration]) };
    }

    // ready_to_confirm — build the before/after. Driving the real device is GATED (default off) AND may
    // never happen without a tamper-evident audit trail: prefer an injected sink, else build the production
    // ledger sink from tenant/user. If we would drive but cannot audit, DEGRADE to forecast-only so no
    // pre-confirmation device activity (open Messages, stage the draft, pin the live screen) goes unrecorded.
    const drive = deps.driveDevice ?? deviceCommsDriveEnabled();
    const audit = deps.audit ?? (deps.tenantId && deps.userId ? deviceActionLedgerSink(deps.tenantId, deps.userId) : undefined);
    const canDrive = drive && !!audit;
    let diff = null;
    let liveEvidenceCaptured = false;
    if (canDrive && turn.action && turn.actuator) {
      // ON: run the benign steps + pin the real live screen, halting at the send. No send happens here.
      // Each executed step is recorded into the tamper-evident ledger via the audit sink.
      const run = await executeDeviceAction(turn.action, turn.actuator, { audit });
      diff = run.diff;
      liveEvidenceCaptured = !!run.liveEvidence;
    } else if (turn.action) {
      // OFF (default) / un-auditable: forecast-only preview — WHAT will change, without touching the device.
      const sendIndex = turn.action.steps.findIndex((s) => s.kind === 'send' || s.kind === 'post');
      if (sendIndex >= 0) diff = buildDeviceActionDiff(turn.action, sendIndex, { screenshot: null, observedText: '' });
    }

    return {
      ...view,
      status: 'PLAN_READY',
      action: 'MESSAGE',
      targetSystem: view.targetSystem ?? 'messages_sms',
      needsConfirmation: true,
      blocked: false,
      claim: turn.narration,
      beforeAfter: diff ? deviceActionDiffToView(diff) : view.beforeAfter,
      // The confirm binding the client echoes back on "yes". Exposed ONLY after a live drive actually pinned
      // the screen the operator is about to approve: a forecast-only preview (no live evidence) must NOT carry
      // a send binding, or a BeforeAfterDiff would treat that binding alone as confirmable and could fire the
      // irreversible send while the UI still says "no live screen captured". (The send endpoint is separately
      // gated, but the binding is withheld here so the surface never offers a send it hasn't shown.)
      deviceSend: liveEvidenceCaptured && turn.handle && turn.parsed ? { intent, handle: turn.handle, message: turn.parsed.message, service: turn.service ?? 'imessage' } : undefined,
    };
  } catch {
    return view; // fail-closed
  }
}
