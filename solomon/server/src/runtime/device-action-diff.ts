// DEVICE-ACTION BEFORE/AFTER DIFF — increment 8 of the device-orchestration loop, implementing the LOCKED
// doctrine: for ANY change to state, the evidence square shows TWO renders side by side BEFORE it happens —
// the CURRENT state (a real live capture) and a render of what it WILL look like AFTER the commit — and the
// operator approves the difference, not just the action. This permeates every mutating device lane because
// the gated executor builds it at every confirm checkpoint (browser + Mac alike).
//
// HONESTY: the BEFORE is a real pinned screen / observed content (predicted:false). The AFTER is a FORECAST
// derived deterministically from the pending step (predicted:true) — never presented as a real capture,
// always badged PREDICTED. We cannot commit-to-preview, so the after is what we KNOW will change, no more.

import type { DeviceAction, DeviceActionStep, DeviceStepKind } from './device-action-governance.js';
import type { DeviceActuatorScreenshot } from './device-action-executor.js';

export interface DeviceStateSnapshot {
  kind: 'live_capture' | 'predicted';
  predicted: boolean;
  screenshot: DeviceActuatorScreenshot | null;
  observedText: string;
  /** A self-contained HTML preview for the evidence square (badged PREDICTED for the after). */
  render: string;
  caption: string;
}

export interface DeviceStateChange { field: string; op: 'add' | 'remove' | 'modify'; before: string; after: string }

export interface DeviceActionDiff {
  committingStep: DeviceActionStep;
  before: DeviceStateSnapshot;
  after: DeviceStateSnapshot;
  changes: DeviceStateChange[];
  changeSummary: string;
  /** Committing device steps are treated as irreversible (fail-closed): the operator is told it can't be undone. */
  reversible: boolean;
  narration: string;
}

function escapeHtml(s: string): string {
  return String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}
function truncate(s: string, n: number): string { return s.length > n ? `${s.slice(0, n - 1)}…` : s; }

/** The human/target label a committing step acts on, taken from its describe ("send the iMessage to X"). */
function targetLabel(step: DeviceActionStep): string {
  const m = step.describe.match(/\bto\s+(.+)$/i);
  return (m ? m[1] : step.describe).trim();
}

/** The content a commit will add (the drafted text feeding it, or the step's own text). */
function draftedContent(action: DeviceAction, stepIndex: number, step: DeviceActionStep): string {
  if (step.text) return step.text;
  for (let i = stepIndex - 1; i >= 0; i -= 1) {
    if (action.steps[i].kind === 'type_draft' && action.steps[i].text) return action.steps[i].text as string;
  }
  return '';
}

interface Predicted { changes: DeviceStateChange[]; summary: string; afterHtml: string }

function predictAfter(kind: DeviceStepKind, content: string, target: string): Predicted {
  const msg = truncate(content, 280);
  const bubble = (label: string, body: string) => `<div style="margin-top:6px;padding:8px 12px;border-radius:14px;background:#0b93f6;color:#fff;display:inline-block;max-width:100%"><span style="opacity:.7;font-size:11px;display:block">${escapeHtml(label)}</span>${escapeHtml(body)}</div>`;
  switch (kind) {
    case 'send':
    case 'post': {
      const verb = kind === 'post' ? 'posted' : 'sent';
      return {
        changes: [{ field: 'message', op: 'add', before: '(drafted, not sent)', after: content }],
        summary: `A new ${verb} message to ${target} will appear: "${truncate(content, 120)}".`,
        afterHtml: bubble(`new outgoing message → ${target}`, msg),
      };
    }
    case 'delete':
      return { changes: [{ field: 'item', op: 'remove', before: target, after: '(removed)' }], summary: `${target} will be permanently removed.`, afterHtml: `<div style="text-decoration:line-through;opacity:.6">${escapeHtml(target)}</div>` };
    case 'purchase':
    case 'pay':
    case 'transfer':
      return { changes: [{ field: 'transaction', op: 'add', before: '(none)', after: target }], summary: `A ${kind} will be executed: ${target}. This moves money.`, afterHtml: `<div><strong>${escapeHtml(kind.toUpperCase())}</strong> · ${escapeHtml(target)}</div>` };
    default:
      return { changes: [{ field: 'state', op: 'modify', before: '(current)', after: target }], summary: `${target} will be committed.`, afterHtml: `<div>${escapeHtml(target)}</div>` };
  }
}

/**
 * Build the before/after diff for the committing step at stepIndex. `before` carries the real live capture
 * (a pinned screenshot + any observed content) taken at the confirm checkpoint; the after is a deterministic
 * forecast, badged PREDICTED. Callers surface both renders side by side and gate the commit on approval.
 */
export function buildDeviceActionDiff(
  action: DeviceAction,
  stepIndex: number,
  before: { screenshot: DeviceActuatorScreenshot | null; observedText?: string },
): DeviceActionDiff {
  const step = action.steps[stepIndex];
  const content = draftedContent(action, stepIndex, step);
  const target = targetLabel(step);
  const p = predictAfter(step.kind, content, target);
  const observed = String(before.observedText ?? '').trim();

  const beforeSnap: DeviceStateSnapshot = {
    kind: 'live_capture', predicted: false, screenshot: before.screenshot, observedText: observed,
    render: `<div data-solomon-diff="before"><div style="font-size:11px;opacity:.6;text-transform:uppercase">Current — live${before.screenshot ? '' : ' (no screen captured)'}</div>${observed ? `<pre style="white-space:pre-wrap;margin:4px 0">${escapeHtml(truncate(observed, 600))}</pre>` : ''}</div>`,
    caption: `Current state${before.screenshot ? ' (live screen)' : ''}`,
  };
  const afterSnap: DeviceStateSnapshot = {
    kind: 'predicted', predicted: true, screenshot: null, observedText: '',
    render: `<div data-solomon-diff="after" data-predicted="true"><div style="font-size:11px;font-weight:600;color:#b26b00;text-transform:uppercase">Predicted — not yet committed</div>${p.afterHtml}</div>`,
    caption: 'After you approve (predicted)',
  };

  return {
    committingStep: step,
    before: beforeSnap,
    after: afterSnap,
    changes: p.changes,
    changeSummary: p.summary,
    reversible: false,
    narration: `Right now, nothing has changed. If you approve: ${p.summary} This can't be undone — say yes to commit, or no to stop.`,
  };
}

/** The client-facing shape the evidence box renders (app/src/lib/types.ts → DeviceActionBeforeAfterView).
 *  Kept as a plain object so the server never depends on the app's types; the two agree by this contract. */
export interface DeviceActionBeforeAfterView {
  before: { predicted: false; screenshotUrl: string | null; observedText: string; caption: string };
  after: { predicted: true; caption: string; changes: DeviceStateChange[] };
  changeSummary: string;
  reversible: boolean;
  narration: string;
}

/** Flatten a DeviceActionDiff into the evidence-box view: strips the server-only HTML renders + screenshot
 *  path, exposing only what the client needs (the previewUrl, observed text, forecast changes). */
export function deviceActionDiffToView(diff: DeviceActionDiff): DeviceActionBeforeAfterView {
  return {
    before: { predicted: false, screenshotUrl: diff.before.screenshot?.previewUrl ?? null, observedText: diff.before.observedText, caption: diff.before.caption },
    after: { predicted: true, caption: diff.after.caption, changes: diff.changes },
    changeSummary: diff.changeSummary,
    reversible: diff.reversible,
    narration: diff.narration,
  };
}
