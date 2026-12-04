// DEVICE-ACTION GOVERNANCE — the safety spine of the device-orchestration loop.
//
// Doctrine: "anything the operator could do with their hands, I can do" — BUT every irreversible
// step is proposed, shown live in the evidence square, and confirmed before it commits; and a hard set
// of actions is REFUSED outright (I never type a password, enter a card, solve a CAPTCHA,
// creates an account, accepts terms, or grants OAuth — the operator does those themselves).
//
// This module is ACTUATOR-AGNOSTIC. It governs the PLAN, not the pixels: it classifies each step, marks
// the confirm checkpoint (the first committing step), refuses prohibited steps, and produces the
// proposal + narration for the evidence square. The web actuator (governed-browser-write-runtime.ts +
// playwright-browser-runtime.ts) and a future Mac actuator EXECUTE the plan by calling gateDeviceStep()
// before every step. It generalizes the connector-specific WRITE_PROPOSAL_PENDING_CONFIRMATION gate into
// one contract that works for ANY app and ANY step — which is what turns "drive Clover/Shopify" into
// "drive anything (iMessage, Instagram, Discord, WhatsApp, a merchant admin) by voice."
//
// FAIL CLOSED: an unrecognised step kind is treated as COMMITTING (needs confirmation), never as benign.

export type DeviceSurface = 'web_app' | 'mac_app';

export type DeviceStepKind =
  // Reversible / read-only — never commit, run without confirmation.
  | 'navigate' | 'read' | 'scroll' | 'hover' | 'focus' | 'select' | 'type_draft'
  // Committing / effectively irreversible — REQUIRE an explicit operator yes after the live screen.
  | 'click' | 'submit' | 'send' | 'post' | 'publish' | 'purchase' | 'pay' | 'delete' | 'confirm' | 'approve' | 'transfer'
  // Prohibited — Solomon NEVER performs these; the operator must (they refuse the whole action).
  | 'enter_password' | 'enter_payment_card' | 'solve_captcha' | 'create_account' | 'accept_terms' | 'grant_oauth';

export interface DeviceActionStep {
  kind: DeviceStepKind;
  /** Human-readable description for the evidence square + spoken narration. */
  describe: string;
  /** Selector / element / coordinates — opaque to governance; the actuator interprets it. */
  target?: string;
  /** Text to type. A `type_draft` only fills a field; a `send`/`submit` is what commits it. */
  text?: string;
  /** For a committing step: text expected to appear AFTER the commit, used to VERIFY it actually landed
   *  (no verifyText → the actuator returns landing UNVERIFIED rather than claiming success). */
  verifyText?: string;
}

export interface DeviceAction {
  surface: DeviceSurface;
  /** App name (mac) or origin/URL (web). */
  appTarget: string;
  intent: string;
  steps: DeviceActionStep[];
}

const COMMITTING = new Set<DeviceStepKind>(['click', 'submit', 'send', 'post', 'publish', 'purchase', 'pay', 'delete', 'confirm', 'approve', 'transfer']);
const PROHIBITED = new Set<DeviceStepKind>(['enter_password', 'enter_payment_card', 'solve_captcha', 'create_account', 'accept_terms', 'grant_oauth']);
const BENIGN = new Set<DeviceStepKind>(['navigate', 'read', 'scroll', 'hover', 'focus', 'select', 'type_draft']);

export type StepRisk = 'BENIGN' | 'COMMITTING' | 'PROHIBITED' | 'UNKNOWN';

export function classifyStep(kind: DeviceStepKind): StepRisk {
  if (PROHIBITED.has(kind)) return 'PROHIBITED';
  if (COMMITTING.has(kind)) return 'COMMITTING';
  if (BENIGN.has(kind)) return 'BENIGN';
  return 'UNKNOWN'; // fail closed — an unrecognised step is treated as committing.
}

export type DeviceActionVerdict = 'REFUSED' | 'READY_NO_CONFIRM' | 'REQUIRES_CONFIRM';

export interface DeviceActionPlan {
  verdict: DeviceActionVerdict;
  /** Index of the first committing step (the confirm checkpoint), or -1 if none. */
  confirmBeforeStep: number;
  refusedSteps: Array<{ index: number; kind: DeviceStepKind; reason: string }>;
  committingSteps: Array<{ index: number; kind: DeviceStepKind; describe: string }>;
  reason: string;
  /** What Solomon says before it reaches the confirm checkpoint. */
  narration: string;
}

/**
 * Plan a device action: classify every step, find the confirm checkpoint, and refuse the whole action
 * if it contains a prohibited step (I cannot honestly propose to "finish" an action whose crux a
 * human must perform). Read-only actions run without confirmation; anything that commits stops for a
 * live-screen yes.
 */
export function planDeviceAction(action: DeviceAction): DeviceActionPlan {
  const refusedSteps: DeviceActionPlan['refusedSteps'] = [];
  const committingSteps: DeviceActionPlan['committingSteps'] = [];
  let confirmBeforeStep = -1;

  action.steps.forEach((step, i) => {
    const risk = classifyStep(step.kind);
    if (risk === 'PROHIBITED') {
      refusedSteps.push({ index: i, kind: step.kind, reason: `${step.kind.replace(/_/g, ' ')} is never performed by Solomon — the operator must do this themselves.` });
    } else if (risk === 'COMMITTING' || risk === 'UNKNOWN') {
      committingSteps.push({ index: i, kind: step.kind, describe: step.describe });
      if (confirmBeforeStep === -1) confirmBeforeStep = i;
    }
  });

  if (refusedSteps.length > 0) {
    return {
      verdict: 'REFUSED', confirmBeforeStep, refusedSteps, committingSteps,
      reason: `Refused: ${refusedSteps.length} step(s) Solomon must never perform (${refusedSteps.map((r) => r.kind).join(', ')}). ${refusedSteps[0].reason}`,
      narration: `I can't complete this on your behalf — it needs you to ${refusedSteps.map((r) => r.kind.replace(/_/g, ' ')).join(' and ')} yourself. I'll drive it to that point and hand it to you.`,
    };
  }
  if (committingSteps.length === 0) {
    return {
      verdict: 'READY_NO_CONFIRM', confirmBeforeStep: -1, refusedSteps, committingSteps,
      reason: 'All steps are read-only / reversible; nothing commits, so no confirmation is required.',
      narration: 'This only reads and navigates — nothing changes — so I\'ll just do it.',
    };
  }
  const lead = action.steps.slice(0, confirmBeforeStep).map((s) => s.describe).filter(Boolean);
  return {
    verdict: 'REQUIRES_CONFIRM', confirmBeforeStep, refusedSteps, committingSteps,
    reason: `${committingSteps.length} step(s) commit; the first is step ${confirmBeforeStep} (${committingSteps[0].describe}). I stop and shows the live screen before it runs.`,
    narration: `${lead.length ? `First I'll ${lead.join(', then ')}. ` : ''}Then, before I ${committingSteps[0].describe}, I'll stop, show you the actual screen, and wait for your yes.`,
  };
}

export type DeviceActionPhase = 'PROPOSED' | 'AWAITING_CONFIRM' | 'CONFIRMED_EXECUTING' | 'COMPLETED' | 'REFUSED' | 'CANCELLED';

/**
 * The gate the actuator calls BEFORE executing each step. Benign steps run freely; a committing (or
 * unrecognised) step runs ONLY when the operator has explicitly confirmed AFTER the live screen was
 * shown; a prohibited step never runs. This is the fail-closed enforcement point — the plan describes
 * intent, this decides each actual step.
 */
export function gateDeviceStep(
  action: DeviceAction,
  stepIndex: number,
  opts: { confirmed?: boolean } = {},
): { allowed: boolean; risk: StepRisk; reason: string } {
  const step = action.steps[stepIndex];
  if (!step) return { allowed: false, risk: 'UNKNOWN', reason: `No step at index ${stepIndex}.` };
  const risk = classifyStep(step.kind);
  if (risk === 'PROHIBITED') return { allowed: false, risk, reason: `${step.kind.replace(/_/g, ' ')} is prohibited — I never perform it; the operator must.` };
  if (risk === 'BENIGN') return { allowed: true, risk, reason: 'Reversible step; runs without confirmation.' };
  if (opts.confirmed === true) return { allowed: true, risk, reason: `Committing step (${step.kind}) — explicitly confirmed by the operator after the live screen.` };
  return { allowed: false, risk, reason: `Committing step (${step.kind}) requires an explicit operator yes after the live screen — withheld (fail closed).` };
}
