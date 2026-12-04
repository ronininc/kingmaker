// WP5 — the unverified-voice route policy (architecture D3 iv).
//
// Applied ONLY when the turn's principal is enforced, the turn is spoken (mode 'voice') and the
// principal cannot authorize: a stranger, the TV, an echo, a too-short utterance, or a voice
// whose owner check could not run. Such a voice keeps the public answer lanes and loses
// everything that reads the owner's private data or acts:
//
//   - PUBLIC_ROUTES (conversation, question, research, introspection, unknown) stay available,
//     but palace, own-knowledge and founder-memory recall are switched off for that turn, and the
//     turn is not filed back into the owner's palace.
//   - Every other route (crm, codegen, fabrication, connector, project, showcase, create, render,
//     world, decision, evidence-recall, guarded-mutation) is refused with OWNER_REQUIRED_ROUTE_LINE.
//   - evidence-recall is then refined by evaluateUnverifiedEvidenceRecall (below): re-reading PUBLIC web
//     evidence already on the board, or a correction/remark, is allowed; private evidence stays refused.
//
// Text turns are governed by mayCommitLegacy() at the legacy commit points instead; this policy
// is deliberately voice-only (package spec WP5 §3).
import { isIP } from 'node:net';
import { canAuthorize, currentTurnPrincipal, type Principal } from '../contracts.js';
import { isFetchableAddress } from '../../native-web-fetch.js';

export const PUBLIC_ROUTES: ReadonlySet<string> = new Set(['conversation', 'question', 'research', 'introspection', 'unknown']);

export const OWNER_REQUIRED_ROUTE_LINE = "I can only do that for my owner's verified voice. Type it, or enroll your voice in Settings.";
/** An unverified voice said "yes" (or confirmed) to something waiting. */
export const HEARD_YES_UNVERIFIED_LINE = "I heard a yes, but I couldn't verify it was your voice, so I didn't do anything. Say it again, or press Confirm on the screen.";
/** A typed turn from something that is not the owner's console (a local program, no session). */
export const OWNER_ONLY_TYPED_LINE = "Only the owner can confirm or run that. Use Confirm at Solomon's console.";

/** The honest owner-required line for this turn: a reply vs an action, spoken vs typed. */
export function ownerRequiredLine(mode: 'voice' | 'text' | string, kind: 'reply' | 'action'): string {
  if (mode !== 'voice') return OWNER_ONLY_TYPED_LINE;
  return kind === 'reply' ? HEARD_YES_UNVERIFIED_LINE : OWNER_REQUIRED_ROUTE_LINE;
}

/** Does the unverified-voice policy govern this turn? */
export function unverifiedVoicePolicyApplies(principal: Principal | null | undefined, mode: 'voice' | 'text' | string): boolean {
  return !!principal && principal.enforced === true && mode === 'voice' && !canAuthorize(principal);
}

/** Same question, asked of the ambient per-turn principal (runWithTurnPrincipal). */
export function unverifiedVoiceTurnActive(mode: 'voice' | 'text' | string): boolean {
  return unverifiedVoicePolicyApplies(currentTurnPrincipal(), mode);
}

export interface UnverifiedRouteDecision {
  /** The policy governs this turn at all. */
  applies: boolean;
  /** The chosen route may run. */
  allowed: boolean;
  /** Palace / own-knowledge / founder-memory recall (and palace filing) must be off for this turn. */
  disableRecall: boolean;
  /** What to say instead when the route is refused. */
  spoken: string | null;
}

export function evaluateUnverifiedRoutePolicy(input: { principal: Principal | null | undefined; mode: 'voice' | 'text' | string; route: string }): UnverifiedRouteDecision {
  if (!unverifiedVoicePolicyApplies(input.principal, input.mode)) {
    return { applies: false, allowed: true, disableRecall: false, spoken: null };
  }
  const allowed = PUBLIC_ROUTES.has(String(input.route));
  return { applies: true, allowed, disableRecall: true, spoken: allowed ? null : OWNER_REQUIRED_ROUTE_LINE };
}

// ── EVIDENCE RECALL for an unverified voice ──────────────────────────────────────────────────────
// 'evidence-recall' re-displays what the LAST answer was grounded on. For a voice that is not the verified
// owner it is decided by WHAT that evidence is, not refused wholesale:
//   • PUBLIC web pages the research/question lanes fetched from the open web and already put on the board
//     ("can you read those sources to me?") expose nothing private — they are re-read.
//   • Anything else stays owner-only: a CRM record, a knowledge-library or uploaded passage, a map/weather
//     read derived from the device's home, Solomon's own receipts, an answer from any non-public route.
//     Such evidence is WITHHELD; if nothing public is left, the recall is refused with the owner line.
//   • A frustrated correction ("you heard me say but instead of bought") is a REMARK, not a request for
//     private data: it is never refused. It re-surfaces only the public evidence, or is acknowledged.
// Live 2026-10-06: both of those utterances were refused with OWNER_REQUIRED_ROUTE_LINE.
/** The answer routes whose web sources are public pages fetched from the open web. */
export const PUBLIC_EVIDENCE_ROUTES: ReadonlySet<string> = new Set(['question', 'research']);

export interface RecallSourceLike { url?: string; origin?: 'local' | 'online'; proofId?: string }
export interface RetainedEvidenceLike<T extends RecallSourceLike> { route?: string | null; sources: T[] }

/** Is this retained source a public web page (fetched from the open web, public host, web proof)? */
export function isPublicWebEvidence(source: RecallSourceLike | null | undefined): boolean {
  if (!source || source.origin === 'local') return false;
  // Only the informational lane's fetched pages carry a web: proof. CRM, map/weather (home-derived),
  // corpus, self-diagnosis and repair receipts carry their own prefixes and are never public here.
  if (!String(source.proofId ?? '').startsWith('web:')) return false;
  let parsed: URL;
  try { parsed = new URL(String(source.url ?? '').trim()); } catch { return false; }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (!host || host === 'localhost' || /\.(?:localhost|local|lan|internal|home\.arpa)$/.test(host)) return false;
  if (isIP(host) !== 0 && !isFetchableAddress(host)) return false;
  return true;
}

/** Split retained evidence into what an unverified voice may see and how much is withheld. */
export function partitionRecallEvidence<T extends RecallSourceLike>(retained: RetainedEvidenceLike<T> | null | undefined): { publicSources: T[]; withheld: number } {
  const sources = Array.isArray(retained?.sources) ? retained!.sources : [];
  if (sources.length === 0) return { publicSources: [], withheld: 0 };
  // Evidence an owner-only route produced is private whatever its URLs look like (a CRM deep link is https).
  if (!retained!.route || !PUBLIC_EVIDENCE_ROUTES.has(String(retained!.route))) return { publicSources: [], withheld: sources.length };
  const publicSources = sources.filter((source) => isPublicWebEvidence(source));
  return { publicSources, withheld: sources.length - publicSources.length };
}

/**
 * The evidence-recall refinement of the route policy. `decision` is evaluateUnverifiedRoutePolicy's verdict
 * for the 'evidence-recall' route; this allows it when the recall exposes nothing private.
 */
export function evaluateUnverifiedEvidenceRecall(
  decision: UnverifiedRouteDecision,
  recall: { publicSources: number; withheld: number; complaint: boolean },
): UnverifiedRouteDecision {
  if (!decision.applies || decision.allowed) return decision;
  // Nothing retained, something public to re-read, or a correction (a remark that asks for nothing).
  const allowed = recall.complaint || recall.publicSources > 0 || recall.withheld === 0;
  return { ...decision, allowed, spoken: allowed ? null : OWNER_REQUIRED_ROUTE_LINE };
}

/** What an unverified correction hears when there is nothing public to re-surface. */
export const CORRECTION_ACK_LINE = "Sorry, I got that wrong. Say it again and I'll take another pass.";
