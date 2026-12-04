// DEVICE-ACTION EXECUTOR — increment 2 of the device-orchestration loop.
//
// Drives a DeviceAction plan through an injected actuator, enforcing the governance spine at every step:
// benign steps run; the first committing step HALTS and pins the live screen for the evidence-square yes;
// a prohibited step refuses; a committing step runs ONLY when explicitly confirmed. The executor is
// actuator-AGNOSTIC — read-ops come from the read-only browser observation lane (playwright-browser-
// runtime), commit-ops from the governed-browser-write lane, and a Mac actuator plugs into the SAME
// interface — so the safety loop is written once and reused for every surface.

import { planDeviceAction, gateDeviceStep, classifyStep, type DeviceAction, type DeviceActionStep } from './device-action-governance.js';
import { buildDeviceActionDiff, type DeviceActionDiff } from './device-action-diff.js';
import type { DeviceActionAuditSink, DeviceAuditPhase } from './device-action-ledger.js';

export interface DeviceActuatorScreenshot { path: string; previewUrl: string }

/**
 * The primitives an actuator must provide. `commit` is ONLY ever called after gateDeviceStep allows it
 * (i.e. the operator confirmed after the live screen), and it must report whether the change actually
 * landed — never claim success it did not verify.
 */
export interface DeviceActuator {
  navigate(target: string): Promise<void>;
  read(target?: string): Promise<string>;
  typeDraft(target: string, text: string): Promise<void>;
  /** Pin the current live screen — the evidence-square artifact shown at the confirm checkpoint. */
  screenshot(): Promise<DeviceActuatorScreenshot>;
  /** Execute a committing step (send/submit/purchase/...). Returns whether it verifiably landed. */
  commit(step: DeviceActionStep): Promise<{ landed: boolean; landedUrl?: string; detail: string }>;
  /** Open (and verify) a SPECIFIC recipient/thread before drafting — a `select` step such as
   *  `__recipient__:@acme`. Benign (reversible navigation), but it MUST actually happen: silently skipping
   *  it would draft into the inbox/current thread and target the wrong conversation. Optional so an
   *  actuator whose plans never carry a `select` need not implement it; the executor FAILS CLOSED when a
   *  plan requires `select` but the actuator provides no such primitive. */
  select?(step: DeviceActionStep): Promise<void>;
}

export type DeviceRunPhase = 'COMPLETED' | 'AWAITING_CONFIRM' | 'REFUSED' | 'FAILED';

export interface DeviceRunState {
  phase: DeviceRunPhase;
  /** Steps executed in this invocation. */
  executedSteps: number;
  /** The committing step index awaiting the operator's yes (or -1). Re-invoke with resumeFrom = this + confirmed:true. */
  pendingStep: number;
  /** Live screen pinned at the confirm checkpoint — what the operator sees before saying yes. */
  liveEvidence: DeviceActuatorScreenshot | null;
  /** Before/after diff at the confirm checkpoint (the LOCKED preview): current state vs predicted result. */
  diff: DeviceActionDiff | null;
  narration: string;
  applied: boolean;
  /** The actuator's own verification detail for the committing step (e.g. "verified by a chat.db row" vs
   *  "UI-verified only") — so callers report landing HONESTLY and never over-claim "verified". */
  appliedDetail?: string;
  reason: string;
}

/**
 * Run (or resume) a device action. First call runs benign steps and stops at the first committing step
 * with AWAITING_CONFIRM + a live screenshot. Re-invoke with `{ resumeFrom: pendingStep, confirmed: true }`
 * to perform that one committing step; it then continues and stops again at the next committing step.
 * Every commit is individually confirmed. Fail-closed throughout.
 */
export async function executeDeviceAction(
  action: DeviceAction,
  actuator: DeviceActuator,
  opts: {
    confirmed?: boolean;
    resumeFrom?: number;
    /** The committing step index the confirmation authorises. Defaults to resumeFrom (the two-call resume
     *  model). Set it to run the WHOLE action fresh in one pass (navigate → draft → send) while authorising
     *  exactly that one committing step — the stateless confirmed-send path uses this. */
    confirmStepIndex?: number;
    audit?: DeviceActionAuditSink;
  } = {},
): Promise<DeviceRunState> {
  // Emit one tamper-evident audit entry per step transition into the injected sink (no-op if none).
  const emit = (phase: DeviceAuditPhase, i: number, step: DeviceActionStep | null, extra: Partial<{ confirmed: boolean; landed: boolean | null; detail: string; evidenceUrl: string | null; changeSummary: string | null }> = {}) => {
    opts.audit?.record({
      phase, surface: action.surface, appTarget: action.appTarget, intent: action.intent,
      stepIndex: i, kind: step ? step.kind : 'plan', risk: step ? classifyStep(step.kind) : 'n/a',
      describe: step ? step.describe : action.intent,
      confirmed: extra.confirmed ?? false, landed: extra.landed ?? null, detail: extra.detail ?? '',
      evidenceUrl: extra.evidenceUrl ?? null, changeSummary: extra.changeSummary ?? null,
    });
  };

  const plan = planDeviceAction(action);
  if (plan.verdict === 'REFUSED') {
    emit('REFUSED', -1, null, { detail: plan.reason });
    return { phase: 'REFUSED', executedSteps: 0, pendingStep: -1, liveEvidence: null, diff: null, narration: plan.narration, applied: false, reason: plan.reason };
  }

  const start = Math.max(0, opts.resumeFrom ?? 0);
  let executed = 0;
  let applied = false;
  let appliedDetail: string | undefined;
  // The step the loop is on right now — so a mid-run actuator throw is attributed to the step that
  // actually raised it (not always `start`), and the returned pendingStep points at that same step.
  let currentIndex = start;

  try {
    for (let i = start; i < action.steps.length; i += 1) {
      currentIndex = i;
      const step = action.steps[i];
      const risk = classifyStep(step.kind);
      // A confirmation authorises EXACTLY ONE committing step: the confirmStepIndex (or, in the two-call
      // resume model, the step we resumed at). Never a different or later committing step.
      const confirmTarget = opts.confirmStepIndex ?? start;
      const confirmedForThis = opts.confirmed === true && i === confirmTarget;
      const gate = gateDeviceStep(action, i, { confirmed: confirmedForThis });

      if (!gate.allowed) {
        if (risk === 'PROHIBITED') {
          emit('REFUSED', i, step, { detail: gate.reason });
          return { phase: 'REFUSED', executedSteps: executed, pendingStep: -1, liveEvidence: null, diff: null, narration: plan.narration, applied, reason: gate.reason };
        }
        // Committing/unknown and not confirmed → stop, pin the live screen, and build the before/after diff
        // (current state vs predicted result) for the operator's yes. The 'before' observation is best-effort.
        const shot = await actuator.screenshot().catch(() => null);
        const observedText = await actuator.read().catch(() => '');
        const diff = buildDeviceActionDiff(action, i, { screenshot: shot, observedText });
        emit('AWAITING_CONFIRM', i, step, { evidenceUrl: shot?.previewUrl ?? null, changeSummary: diff.changeSummary, detail: gate.reason });
        return { phase: 'AWAITING_CONFIRM', executedSteps: executed, pendingStep: i, liveEvidence: shot, diff, narration: plan.narration, applied, reason: gate.reason };
      }

      if (risk === 'BENIGN') {
        if (step.kind === 'navigate') await actuator.navigate(step.target ?? action.appTarget);
        else if (step.kind === 'type_draft') await actuator.typeDraft(step.target ?? '', step.text ?? '');
        else if (step.kind === 'read') await actuator.read(step.target);
        else if (step.kind === 'select') {
          // Opening a SPECIFIC recipient/thread must genuinely happen before drafting — counting it as
          // done without performing it would draft into the wrong conversation. Dispatch to the actuator's
          // select primitive; if it has none, FAIL CLOSED rather than draft blind.
          if (typeof actuator.select !== 'function') {
            const reason = `Cannot open the requested recipient/thread (${step.describe}) — this actuator has no recipient-selection primitive; refusing rather than drafting into the wrong conversation.`;
            emit('REFUSED', i, step, { detail: reason });
            return { phase: 'REFUSED', executedSteps: executed, pendingStep: -1, liveEvidence: null, diff: null, narration: plan.narration, applied, reason };
          }
          await actuator.select(step);
        }
        // scroll / hover / focus are handled inside navigate/read by the concrete actuator.
        emit('STEP_EXECUTED', i, step, { detail: gate.reason });
      } else {
        const result = await actuator.commit(step);
        applied = applied || result.landed;
        appliedDetail = result.detail;
        if (!result.landed) {
          emit('FAILED', i, step, { confirmed: true, landed: false, detail: result.detail });
          return { phase: 'FAILED', executedSteps: executed, pendingStep: i, liveEvidence: null, diff: null, narration: plan.narration, applied, appliedDetail, reason: `Commit did not land: ${result.detail}` };
        }
        emit('COMMITTED', i, step, { confirmed: true, landed: result.landed, detail: result.detail });
      }
      executed += 1;
    }

    return {
      phase: 'COMPLETED', executedSteps: executed, pendingStep: -1, liveEvidence: null, diff: null, narration: plan.narration, applied, appliedDetail,
      reason: `Ran ${executed} step(s).${applied ? ` Committing change applied — ${appliedDetail ?? 'landed'}.` : ' No committing change (read-only).'}`,
    };
  } catch (error) {
    const detail = `Actuator error: ${error instanceof Error ? error.message : String(error)}`;
    emit('FAILED', currentIndex, action.steps[currentIndex] ?? null, { detail });
    return { phase: 'FAILED', executedSteps: executed, pendingStep: currentIndex, liveEvidence: null, diff: null, narration: plan.narration, applied, reason: detail };
  }
}
