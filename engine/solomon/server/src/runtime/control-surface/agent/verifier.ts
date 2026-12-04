// Step verification (WP2). A step counts as landed ONLY when one of these was actually observed:
//  (a) the provider's own observation says verified (it observed its post-condition),
//  (b) the call's `expect` text newly appears in the next observe() (it was absent before),
//  (c) the before/after state hash changed AND the target label is present afterwards.
// (b) and (c) need a before and after of the SAME front app (when the observations name it).
// (a)/(b) → VERIFIED, (c) → UI_OBSERVED (the UI changed around the target); anything else → UNVERIFIED, and the
// loop never says "Done" for it: "I did X, but I couldn't confirm it landed."
import type { ToolCall, ToolObservation } from '../contracts.js';
import { sha256 } from './text.js';

export type VerifyOutcome = 'VERIFIED' | 'UI_OBSERVED' | 'UNVERIFIED';
export interface VerifyResult { outcome: VerifyOutcome; verified: boolean; reason: string }

const norm = (s: string) => String(s ?? '').toLowerCase().replace(/\s+/g, ' ').trim();
function contains(hay: string | undefined, needle: string): boolean {
  const n = norm(needle);
  return !!n && norm(hay ?? '').includes(n);
}

function targetLabel(call: ToolCall, result: ToolObservation): string | null {
  const a = call.args ?? {};
  for (const k of ['label', 'name', 'app', 'title', 'text']) if (typeof a[k] === 'string' && (a[k] as string).trim()) return a[k] as string;
  return result.evidence?.targetLabel ?? null;
}

export function verifyStep(input: { call: ToolCall; result: ToolObservation; before?: ToolObservation | null; after?: ToolObservation | null }): VerifyResult {
  const { call, result, before, after } = input;
  if (result.status !== 'OK') return { outcome: 'UNVERIFIED', verified: false, reason: `status:${result.status}` };
  if (result.verified === true) return { outcome: 'VERIFIED', verified: true, reason: 'provider_observed' };
  // Observations of DIFFERENT front apps (the step brought its bound app back to the front, or the owner
  // switched apps) differ trivially and may already show the expected text: they prove nothing by themselves.
  const beforeApp = norm(before?.evidence?.targetApp ?? '');
  const afterApp = norm(after?.evidence?.targetApp ?? '');
  if (beforeApp && afterApp && beforeApp !== afterApp) return { outcome: 'UNVERIFIED', verified: false, reason: 'front_app_changed' };
  if (call.expect && after && contains(after.text, call.expect) && before && !contains(before.text, call.expect)) {
    return { outcome: 'VERIFIED', verified: true, reason: 'expect_appeared' };
  }
  const beforeHash = result.evidence?.beforeHash ?? (before ? sha256(norm(before.text)) : null);
  const afterHash = result.evidence?.afterHash ?? (after ? sha256(norm(after.text)) : null);
  const label = targetLabel(call, result);
  if (beforeHash && afterHash && beforeHash !== afterHash && label && after && contains(after.text, label)) {
    return { outcome: 'UI_OBSERVED', verified: true, reason: 'state_changed_with_target_present' };
  }
  return { outcome: 'UNVERIFIED', verified: false, reason: 'no_post_condition_observed' };
}
