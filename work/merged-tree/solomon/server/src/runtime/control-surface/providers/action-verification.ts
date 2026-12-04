// PER-ACTION VERIFICATION — one pure rule for "did this web action take effect?", shared by the browser
// provider, the live-web provider (whose desktop half returns raw before/after page signals) and the
// browser device actuator's commit.
//
// Each side captures a PageSignals snapshot before and after the action; actionVerification() lists which
// signals CHANGED and says the action is done ONLY when a signal appropriate to that action type changed:
//   click   url / title / focused element / page text / interactable count / target value-or-state, or the
//           target is gone (a dialog closed, a row was removed)
//   fill    the target's value now equals what was typed (read back, never assumed)
//   press   url / title / focused element / page text / interactable count / target value
//   scroll  the scroll offset moved, or what is on screen changed
//   navigate, back   url or title
//   commit  url changed, or a NEW matching receipt element appeared over the pre-click baseline
// When the caller supplied an `expect` text it must ALSO have newly appeared. "target still visible" is
// reported but never counts as a change on its own. Anything else is "did not take effect".
//
// Portions adapted from auto-browser, Copyright (c) 2026 JAI Studios, MIT License
// (controller/app/browser/services/actions.py, action_verification).
import { createHash } from 'node:crypto';

export type VerifiableAction = 'click' | 'fill' | 'press' | 'scroll' | 'navigate' | 'back' | 'commit';

export interface TargetSignals {
  /** The target is still in the interactables after the action. */
  present: boolean;
  /** A non-sensitive field's value (never read for password / card / one-time-code fields). */
  value?: string | null;
  /** checked / pressed / selected / expanded state, when the control has one. */
  state?: string | null;
}

export interface PageSignals {
  url?: string | null;
  title?: string | null;
  /** A stable identity for the focused element (ref + name), or null when nothing is focused. */
  focused?: string | null;
  /** Hash of the page's visible names/text. */
  textHash?: string | null;
  interactableCount?: number | null;
  scrollY?: number | null;
  target?: TargetSignals | null;
  /** Number of elements matching the commit's receipt text (BDA verifyText). */
  expectCount?: number | null;
  /** Whether the caller's `expect` text is on the page. */
  expectSeen?: boolean | null;
}

export type VerificationSignal =
  | 'url_changed' | 'title_changed' | 'focus_changed' | 'text_changed' | 'interactables_changed' | 'scroll_changed'
  | 'target_value_changed' | 'target_state_changed' | 'target_value_matches' | 'target_still_visible' | 'target_no_longer_visible'
  | 'expect_appeared' | 'expect_count_increased';

export interface VerificationResult { verified: boolean; signals: VerificationSignal[]; reason: string }

const differs = (a: unknown, b: unknown): boolean => a !== undefined && b !== undefined && a !== null && b !== null && a !== b;
const nullableDiffers = (a: unknown, b: unknown): boolean => a !== undefined && b !== undefined && (a ?? null) !== (b ?? null);

/** Which signals changed between two snapshots (order is stable). */
export function changedSignals(before: PageSignals, after: PageSignals, opts: { expectedValue?: string | null } = {}): VerificationSignal[] {
  const out: VerificationSignal[] = [];
  if (differs(before.url, after.url)) out.push('url_changed');
  if (differs(before.title, after.title)) out.push('title_changed');
  if (nullableDiffers(before.focused, after.focused)) out.push('focus_changed');
  if (differs(before.textHash, after.textHash)) out.push('text_changed');
  if (differs(before.interactableCount, after.interactableCount)) out.push('interactables_changed');
  if (differs(before.scrollY, after.scrollY)) out.push('scroll_changed');
  const bt = before.target ?? null;
  const at = after.target ?? null;
  if (bt && at && at.present) {
    if (nullableDiffers(bt.value, at.value)) out.push('target_value_changed');
    if (nullableDiffers(bt.state, at.state)) out.push('target_state_changed');
  }
  if (typeof opts.expectedValue === 'string' && at?.present && typeof at.value === 'string' && at.value === opts.expectedValue) out.push('target_value_matches');
  if (bt?.present && at) out.push(at.present ? 'target_still_visible' : 'target_no_longer_visible');
  if (before.expectSeen === false && after.expectSeen === true) out.push('expect_appeared');
  if (typeof before.expectCount === 'number' && typeof after.expectCount === 'number' && after.expectCount > before.expectCount) out.push('expect_count_increased');
  return out;
}

const CLICK_SIGNALS: ReadonlySet<VerificationSignal> = new Set(['url_changed', 'title_changed', 'focus_changed', 'text_changed', 'interactables_changed', 'target_value_changed', 'target_state_changed', 'target_no_longer_visible']);
const PRESS_SIGNALS: ReadonlySet<VerificationSignal> = new Set(['url_changed', 'title_changed', 'focus_changed', 'text_changed', 'interactables_changed', 'target_value_changed', 'target_state_changed']);
const SCROLL_SIGNALS: ReadonlySet<VerificationSignal> = new Set(['scroll_changed', 'text_changed', 'interactables_changed']);
const NAV_SIGNALS: ReadonlySet<VerificationSignal> = new Set(['url_changed', 'title_changed']);

/** The signals that count as "it took effect" for one action type. */
export function effectSignalsFor(action: VerifiableAction): ReadonlySet<VerificationSignal> {
  switch (action) {
    case 'click': return CLICK_SIGNALS;
    case 'press': return PRESS_SIGNALS;
    case 'scroll': return SCROLL_SIGNALS;
    case 'navigate': case 'back': return NAV_SIGNALS;
    case 'fill': return new Set<VerificationSignal>(['target_value_matches']);
    case 'commit': return new Set<VerificationSignal>(['url_changed', 'expect_count_increased']);
    default: return new Set<VerificationSignal>();
  }
}

/** Done ⇔ a type-appropriate signal changed (and a supplied `expect` newly appeared). */
export function actionVerification(action: VerifiableAction, before: PageSignals, after: PageSignals, opts: { expectedValue?: string | null; requireExpect?: boolean } = {}): VerificationResult {
  const signals = changedSignals(before, after, opts);
  const wanted = effectSignalsFor(action);
  const hit = signals.filter((s) => wanted.has(s));
  if (!hit.length) {
    const reason = action === 'fill'
      ? 'the field does not hold the typed value'
      : signals.includes('target_still_visible') && signals.length === 1 ? 'nothing on the page changed (the target is still there, unchanged)' : 'nothing on the page changed';
    return { verified: false, signals, reason };
  }
  if (opts.requireExpect && !signals.includes('expect_appeared')) return { verified: false, signals, reason: `the page changed (${hit.join(', ')}) but the expected result did not appear` };
  return { verified: true, signals, reason: hit.join(', ') };
}

/** A digest of ONLY the action-relevant state, so a caller's before/after hashes differ exactly when a
 *  type-appropriate signal changed (an unrelated change can never be upgraded into "it landed"). */
export function verificationDigest(action: VerifiableAction, s: PageSignals, opts: { expectedValue?: string | null } = {}): string {
  const pick: Record<string, unknown> = {};
  switch (action) {
    case 'fill': pick.matches = typeof opts.expectedValue === 'string' && s.target?.present === true && s.target?.value === opts.expectedValue; break;
    case 'navigate': case 'back': pick.url = s.url ?? null; pick.title = s.title ?? null; break;
    case 'scroll': pick.scrollY = s.scrollY ?? null; pick.text = s.textHash ?? null; pick.count = s.interactableCount ?? null; break;
    case 'commit': pick.url = s.url ?? null; pick.expect = s.expectCount ?? null; break;
    default:
      pick.url = s.url ?? null; pick.title = s.title ?? null; pick.focused = s.focused ?? null; pick.text = s.textHash ?? null;
      pick.count = s.interactableCount ?? null; pick.value = s.target?.value ?? null; pick.state = s.target?.state ?? null;
      if (action === 'click') pick.present = s.target?.present ?? null;
  }
  return createHash('sha256').update(JSON.stringify(pick)).digest('hex');
}

/** Plain words for a signal list ("the address changed, the focus moved"). */
export function describeSignals(signals: readonly VerificationSignal[]): string {
  const words: Partial<Record<VerificationSignal, string>> = {
    url_changed: 'the address changed', title_changed: 'the title changed', focus_changed: 'the focus moved', text_changed: 'the page content changed',
    interactables_changed: 'the controls on the page changed', scroll_changed: 'the page scrolled', target_value_changed: 'the field\'s value changed',
    target_state_changed: 'the control\'s state changed', target_value_matches: 'the field holds the typed value', target_no_longer_visible: 'the control went away',
    expect_appeared: 'the expected result appeared', expect_count_increased: 'a new confirmation appeared',
  };
  return signals.map((s) => words[s]).filter(Boolean).join(', ');
}
