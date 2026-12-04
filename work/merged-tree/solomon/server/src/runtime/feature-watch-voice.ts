// FEATURE-WATCH ASKS, ANSWERED BY VOICE. When Solomon finds a capability gap (or a launch worth building) it raises
// ONE ask (feature-watch.ts) that used to wait for a tap on the console card. With no window (Sol Ghost) there is no
// card: the ask is spoken from the feature-watch event stream, and the owner's next words answer it here, in the
// governed turn (a control-surface interceptor step), through the SAME function the card's
// POST /api/feature-watch/asks/:id/decision calls (decideFeatureWatchAsk).
//
//   approve  "yes, propose it" · "propose it" · "go ahead with that" · "build it"   (the card's "Propose it"/"Build it")
//   later    "not now" · "save it for later" · "later" · "ask me later"              (the card's "Later")
//   decline  "skip it" · "no thanks" · "don't build it" · "not interested"           (the card's "No")
//
// Approve only PROPOSES (the Kingmaker lifecycle entry): research, the contained trial, any install and any
// switch-on each still wait for the owner, exactly as from the card.
//
// TWO STRENGTHS, so a turn about something else is never swallowed:
//   specific — the words name the ask's own verbs ("propose it", "skip it", "save it for later"): they answer the
//              newest pending ask whenever one is pending.
//   generic  — "yes", "go ahead with that", "not now", "no": they answer an ask ONLY on the owner's next turn after
//              the ask was spoken (its event reached a listener, or a window announced it). Anything said in between
//              means the generic word belongs to whatever else is waiting (a broker proposal is always resolved first).
// OWNER ONLY: a principal that cannot authorize hears the owner-required line and nothing is decided. The asks are the
// local install's (LOCAL_PRIMARY_TENANT), like the ROOT-only card.
import { canAuthorize, normalizeUtterance, type Principal } from './control-surface/contracts.js';
import type { ControlTurnResultWithMeta } from './control-surface/integration/control-turn-data.js';
import { ownerRequiredLine } from './control-surface/integration/unverified-policy.js';
import { appendTurnDecisionLedger } from './control-surface/integration/turn-audit.js';
import { LOCAL_PRIMARY_TENANT } from './tenant-constants.js';
import type { FeatureWatchAsk, FeatureWatchDecision, FeatureWatchDecisionResult } from './feature-watch.js';
import { logger } from '../utils/logging.js';

export const FEATURE_WATCH_VOICE_ROUTE = 'feature-watch';
/** A generic word ("yes", "not now") answers an ask only within this long of hearing it. */
export const ASK_REPLY_WINDOW_MS = 30 * 60_000;

export type AskDecisionWord = { decision: Exclude<FeatureWatchDecision, 'reopen'>; strength: 'specific' | 'generic' };

const LEAD = /^(?:(?:hey|ok|okay)\s+)?(?:solomon\s+)?/;
const IT = '(?:it|that|this|that one|this one|them|that idea|this idea|the idea)';
const SPECIFIC: Array<{ decision: AskDecisionWord['decision']; rx: RegExp }> = [
  { decision: 'approve', rx: new RegExp(`^(?:(?:yes|yeah|yep|yup|sure|ok|okay|please)\\s+)*(?:go ahead and\\s+)?(?:please\\s+)?(?:propose (?:${IT}|one|the build)|build (?:your own|my own|the rest))(?: for me)?(?: please| now)?$`) },
  { decision: 'later', rx: new RegExp(`^(?:(?:no|not now|not yet|maybe)\\s+)?(?:save|keep|put) ${IT} (?:for later|on the list|on my list|aside)(?: please)?$`) },
  { decision: 'later', rx: /^(?:(?:no|not now|not yet)\s+)?(?:maybe |ask me |remind me |)later(?: please)?$/ },
  { decision: 'decline', rx: new RegExp(`^(?:(?:no|nope|nah)\\s+)?(?:(?:thanks|thank you)\\s+)?(?:skip|pass on|drop|decline) ${IT}$`) },
  { decision: 'decline', rx: new RegExp(`^(?:(?:no|nope|nah)\\s+)?(?:don'?t|do not) (?:propose|build) ${IT}$`) },
  { decision: 'decline', rx: /^(?:no\s+)?(?:(?:thanks|thank you)\s+)?(?:i'?m )?not interested$/ },
  { decision: 'decline', rx: new RegExp(`^(?:no\\s+)?(?:never|don'?t|do not) ask (?:me )?(?:about )?${IT} again$`) },
];
const GENERIC: Array<{ decision: AskDecisionWord['decision']; rx: RegExp }> = [
  { decision: 'approve', rx: /^(?:yes|yeah|yep|yup|yes please|go ahead|go for it|do it|yes do it|yes go ahead|sure go ahead)$/ },
  // The card's "Build it" — generic: a production proposal waiting on the same words keeps them unless the ask was just heard.
  { decision: 'approve', rx: new RegExp(`^(?:(?:yes|yeah|sure)\\s+)?(?:go ahead and\\s+)?build ${IT}$`) },
  { decision: 'approve', rx: new RegExp(`^(?:(?:yes|yeah|sure)\\s+)?go ahead with ${IT}$`) },
  { decision: 'later', rx: /^(?:not now|not right now|not yet|not today)(?: thanks| thank you)?$/ },
  { decision: 'decline', rx: /^(?:no|nope|nah|no thanks|no thank you|pass)$/ },
];

/** Pure: the ask decision these words make, and how strongly they point at an ask. */
export function parseAskDecision(raw: string): AskDecisionWord | null {
  const t = normalizeUtterance(raw).replace(LEAD, '').replace(/^please\s+/, '').trim();
  if (!t || t.split(' ').length > 9) return null;
  for (const s of SPECIFIC) if (s.rx.test(t)) return { decision: s.decision, strength: 'specific' };
  for (const g of GENERIC) if (g.rx.test(t)) return { decision: g.decision, strength: 'generic' };
  return null;
}

// ── "The next turn": when each ask was heard, and when each tenant's previous turn began ──────────────────────
const offered = new Map<string, number>();
const turns = new Map<string, { previous: number | null; current: number | null }>();
const MAX_TRACKED = 256;

/** An ask's line reached someone (an event listener, a catch-up replay, or a window's announcement). */
export function noteAskOffered(askId: string, at: number = Date.now()): void {
  const id = String(askId ?? '').trim();
  if (!id) return;
  offered.delete(id);
  offered.set(id, at);
  while (offered.size > MAX_TRACKED) { const oldest = offered.keys().next().value as string | undefined; if (oldest === undefined) break; offered.delete(oldest); }
}

/** Called by the conversation route at the start of every turn. */
export function noteTurnForAskReplies(tenantId: string, at: number = Date.now()): void {
  const tenant = String(tenantId ?? '').trim();
  if (!tenant) return;
  const prior = turns.get(tenant);
  turns.delete(tenant);
  turns.set(tenant, { previous: prior?.current ?? null, current: at });
  while (turns.size > MAX_TRACKED) { const oldest = turns.keys().next().value as string | undefined; if (oldest === undefined) break; turns.delete(oldest); }
}

/** When this tenant's turn BEFORE the current one began (null: this is the first turn seen). */
export function previousTurnAt(tenantId: string): number | null {
  return turns.get(String(tenantId ?? '').trim())?.previous ?? null;
}

export function __resetFeatureWatchVoiceForTests(): void { offered.clear(); turns.clear(); }

// ── The interceptor step ───────────────────────────────────────────────────────────────────────────────────────

export interface FeatureWatchVoiceDeps {
  listPending?: () => FeatureWatchAsk[];
  decide?: (input: { askId: string; decision: FeatureWatchDecision; actorId: string; tenantId: string }) => FeatureWatchDecisionResult;
  now?: () => number;
}

const handled = (spoken: string, status: string, extra: Partial<ControlTurnResultWithMeta> = {}): ControlTurnResultWithMeta =>
  ({ handled: true, kind: 'agent', spoken, executed: false, verified: false, status, proposal: null, runId: null, ...extra, meta: { route: FEATURE_WATCH_VOICE_ROUTE, internetUsed: false, ...(extra.meta ?? {}) } });

const EXPECTED_STATE: Record<AskDecisionWord['decision'], string> = { approve: 'APPROVED', later: 'LATER', decline: 'DECLINED' };

function decidedLine(word: AskDecisionWord['decision'], title: string, result: FeatureWatchDecisionResult): string {
  if (word === 'approve') {
    const next = String(result.plain ?? '').trim();
    return result.alreadyDecided
      ? `${title} is already proposed.${next ? ` ${next}` : ''}`
      : `Proposed: ${title}. Nothing is built or installed yet.${next && next !== 'Proposed.' ? ` Next: ${next.replace(/\.$/, '')}.` : ''}`;
  }
  if (word === 'later') return result.alreadyDecided ? `${title} is already saved for later.` : `Saved ${title} for later. I won't bring it up again on my own.`;
  return result.alreadyDecided ? `${title} was already declined.` : `Okay, I won't ask about ${title} again.`;
}

/**
 * Answer a pending feature-watch ask from the owner's words. Null when the words are not an ask answer, when no ask
 * is pending, or when a generic word was not said on the turn right after an ask was heard — the turn then goes on
 * exactly as before.
 */
export async function interceptFeatureWatchAskReply(
  input: { tenantId: string; userId: string; conversationId: string | null; utterance: string; mode: 'voice' | 'text'; principal: Principal },
  deps: FeatureWatchVoiceDeps = {},
): Promise<ControlTurnResultWithMeta | null> {
  const word = parseAskDecision(input.utterance);
  if (!word) return null;
  if (String(input.tenantId ?? '').trim() !== LOCAL_PRIMARY_TENANT) return null;
  const now = (deps.now ?? Date.now)();
  let pending: FeatureWatchAsk[];
  try {
    pending = deps.listPending ? deps.listPending() : (await import('./feature-watch.js')).listFeatureWatchAsks(['PENDING']);
  } catch (error) {
    logger.warn('feature-watch-voice', 'could not read pending asks; the turn goes on', { error: error instanceof Error ? error.message : String(error) });
    return null;
  }
  if (!pending.length) return null;
  const since = previousTurnAt(input.tenantId) ?? 0;
  const heard = pending
    .map((ask) => ({ ask, at: offered.get(ask.askId) ?? 0 }))
    .filter((entry) => entry.at > 0 && now - entry.at <= ASK_REPLY_WINDOW_MS)
    .sort((a, b) => b.at - a.at);
  const heardThisTurn = heard.filter((entry) => entry.at > since);
  let target: FeatureWatchAsk | null;
  if (word.strength === 'generic') {
    if (!heardThisTurn.length) return null;
    target = heardThisTurn[0]!.ask;
  } else {
    target = heard[0]?.ask ?? pending[0] ?? null;
  }
  if (!target) return null;
  if (!canAuthorize(input.principal)) {
    appendTurnDecisionLedger({ tenantId: input.tenantId, userId: input.userId, event: 'owner_required', principal: input.principal, utterance: input.utterance, conversationId: input.conversationId, status: 'OWNER_REQUIRED', reason: 'feature_watch_ask_needs_owner', detail: { askId: target.askId, decision: word.decision } });
    return { ...handled(ownerRequiredLine(input.mode, 'action'), 'NEEDS_OWNER'), kind: 'owner_required', meta: { route: FEATURE_WATCH_VOICE_ROUTE, output: { askId: target.askId, decision: word.decision } } };
  }
  const title = String(target.title ?? 'that idea').trim() || 'that idea';
  try {
    const decide = deps.decide ?? (await import('./feature-watch.js')).decideFeatureWatchAsk;
    const result = decide({ askId: target.askId, decision: word.decision, actorId: input.userId, tenantId: input.tenantId });
    const state = result.ask?.state ?? null;
    const took = state === EXPECTED_STATE[word.decision];
    offered.delete(target.askId);
    const left = Math.max(0, pending.length - 1);
    const more = took && left > 0 ? ` ${left} more idea${left === 1 ? ' is' : 's are'} waiting.` : '';
    return handled(`${decidedLine(word.decision, title, result)}${more}`, took ? 'EXECUTED' : 'FAILED', {
      executed: took, verified: took,
      meta: { route: FEATURE_WATCH_VOICE_ROUTE, output: { askId: target.askId, decision: word.decision, state, alreadyDecided: result.alreadyDecided, words: word.strength } },
    });
  } catch (error) {
    const code = (error as { code?: string })?.code ?? '';
    const message = error instanceof Error ? error.message : String(error);
    const spoken = code === 'STATE_CONFLICT' ? `${title} was already decided, so nothing changed.`
      : code === 'PROPOSAL_FAILED' ? `I couldn't put the proposal for ${title} together, so it's still waiting for you.`
        : `That didn't go through, so ${title} is unchanged.`;
    logger.warn('feature-watch-voice', 'ask decision by voice failed', { askId: target.askId, decision: word.decision, code, error: message });
    return handled(spoken, 'FAILED', { meta: { route: FEATURE_WATCH_VOICE_ROUTE, output: { askId: target.askId, decision: word.decision, error: code || 'FAILED' } } });
  }
}
