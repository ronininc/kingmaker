import { listCredentialMetadata } from '../storage/credentials-vault.js';
import { generateId } from '../utils/ids.js';
import { currentTurnPrincipal, normalizeUtterance, parseReply } from './control-surface/contracts.js';
import { claimLegacyCommit } from './control-surface/authority/legacy-commit.js';

// CREDENTIAL-LOGIN VOICE COMMAND — spoken "log into <service>" → propose → confirm →
// execute, grounded against the vault. The first utterance PROPOSES (parses the service,
// checks a credential is actually stored, reads it back for confirmation). Only an
// explicit "yes" YIELDS a confirmed request the runtime can dispatch to
// loginWithVaultCredential (with actionConfirmed=true) — this module never touches the
// browser or a secret; it decides WHAT to do, the gated injection lane does it.

// A login command is an IMPERATIVE, and it is the WHOLE utterance: "log into clover",
// "sign in to gmail", "connect to authorize dot net". It is NOT a verb that happens to
// appear somewhere inside a sentence about something else.
//
// This lane runs BEFORE the router (governed-conversation-service) and a match CLAIMS the
// turn, so a false positive does not merely degrade an answer — it replaces it. The old
// pattern was unanchored and let "connect"/"open" match anywhere with no preposition, so
//   "make a render of a supercar and use open source programs you find while researching
//    to help you achieve my goal"
// was read as a request to sign into the service "source programs you find while
// researching to help you achieve my goal". The vault missed, the login lane answered
// "I don't have a saved login for ...", and the render request never reached the router.
// Observed on the operator's own build. "open the dashboard" was stolen the same way.
//
// Three guards, all of which fail OPEN (fall through to the router) rather than claiming:
//   1. ANCHORED at the start of the utterance, past only a wake word / courtesy prefix.
//   2. "connect"/"open" REQUIRE an explicit to/into — bare "open X" is indistinguishable
//      from a surface command ("open the dashboard") and from ordinary prose ("open source").
//   3. The captured phrase must still LOOK like a service name (see looksLikeServiceName).
// Handling "into" as one word is why we can't lean on a \b after "in".
const LEAD_RE = /^(?:(?:hey|ok|okay)\s+)?(?:solomon[,\s]+)?(?:(?:please|can you|could you|would you|i want you to|i need you to|i'd like you to)\s+)*/i;
const LOGIN_RE = /^(?:log|sign)\s?(?:me\s)?in(?:\s?to|to)?\s+(.+)$|^(?:connect|open)\s+(?:in\s?to|into|to)\s+(.+)$/i;

// A service NAME is short and nameish ("clover", "authorize dot net", "google workspace").
// A CLAUSE is not a service, however confidently the verb matched. Anything carrying a
// pronoun, a subordinating conjunction or a second verb is prose that merely began with a
// login-shaped word, so the lane declines it and the router gets the turn it should have had.
const CLAUSE_MARKER_RE = /\b(?:you|your|yours|we|us|our|i|me|my|mine|while|that|which|whose|because|since|so|then|find|finds|help|helps|using|use|uses|with|and|or|but|if|when|where|about|from)\b/i;
const MAX_SERVICE_WORDS = 5;
const MAX_SERVICE_CHARS = 48;

function looksLikeServiceName(phrase: string): boolean {
  if (!phrase || phrase.length > MAX_SERVICE_CHARS) return false;
  if (phrase.split(/\s+/).filter(Boolean).length > MAX_SERVICE_WORDS) return false;
  return !CLAUSE_MARKER_RE.test(phrase);
}
// THE ONE REPLY GRAMMAR (control-surface contract cs-v2 §B4): negation anywhere in a short reply cancels;
// a yes is a whole-utterance match of the closed affirmation set. 'ok', 'okay', 'sure' and 'go' are ambient
// speech and never inject a credential. This lane additionally accepts its own unambiguous whole-utterance
// imperative ("log me in" / "sign me in").
const LANE_AFFIRMATIONS = new Set(['log me in', 'sign me in', 'log me in please', 'sign me in please', 'please log me in', 'please sign me in']);
function replyKind(transcript: string): 'AFFIRM' | 'NEGATE' | 'OTHER' {
  const reply = parseReply(transcript);
  if (reply.kind === 'NEGATE') return 'NEGATE';
  if (reply.kind === 'AFFIRM') return 'AFFIRM';
  const t = normalizeUtterance(transcript).replace(/^(?:(?:hey|ok|okay)\s+)?solomon\s+/, '');
  return LANE_AFFIRMATIONS.has(t) ? 'AFFIRM' : 'OTHER';
}

/** Spoken when a yes reaches this lane from a principal that may not commit (an enforced, unverified turn). */
export const LOGIN_NEEDS_OWNER_SPOKEN = "I only sign in for my owner's verified voice or a typed confirmation.";

/** Normalize a spoken service phrase for matching: "authorize dot net" → "authorize.net". */
function normToken(s: string): string {
  return String(s || '').toLowerCase().replace(/\bdot\b/g, '.').replace(/[^a-z0-9.]/g, '');
}

/** Pull the target-service phrase out of a login utterance, or null if it isn't one. */
export function parseLoginPhrase(transcript: string): string | null {
  const t = String(transcript || '').trim().replace(LEAD_RE, '').trim();
  const m = LOGIN_RE.exec(t);
  if (!m) return null;
  let rest = (m[1] ?? m[2] ?? '').trim();
  rest = rest.replace(/^(?:my|the)\s+/i, '').replace(/\b(?:account|please|now|for me)\b/gi, '').replace(/[.?!,]+$/, '').trim();
  rest = rest.replace(/\s{2,}/g, ' ').trim();
  if (!looksLikeServiceName(rest)) return null;
  return rest ? rest.toLowerCase() : null;
}

export type CredentialLoginProposalResult =
  | { status: 'NOT_A_LOGIN' }
  | { status: 'NO_CREDENTIAL'; phrase: string; spoken: string }
  | { status: 'AMBIGUOUS'; phrase: string; options: string[]; spoken: string }
  | { status: 'PROPOSED'; service: string; account?: string; maskedUser: string; spoken: string };

interface Pending { service: string; account?: string; maskedUser: string; expiresAt: number; }
const pending = new Map<string, Pending>();
const PROPOSAL_TTL_MS = 10 * 60 * 1000; // a confirmation is a reply, not a standing order
let clock: () => number = () => Date.now();
export function __setLoginVoiceClock(fn: () => number): void { clock = fn; }
export function __resetLoginVoiceCommands(): void { pending.clear(); clock = () => Date.now(); }

/** Resolve a spoken login phrase against what's ACTUALLY in the vault and, if a single
 *  live credential matches, remember a one-reply proposal and read it back. */
export function proposeCredentialLogin(conversationId: string, transcript: string): CredentialLoginProposalResult {
  const phrase = parseLoginPhrase(transcript);
  if (!phrase) return { status: 'NOT_A_LOGIN' };
  const want = normToken(phrase);
  if (!want) return { status: 'NOT_A_LOGIN' };

  const live = listCredentialMetadata().filter((c) => c.revokedAt === null);
  const matches = live.filter((c) => { const s = normToken(c.service); return s === want || s.includes(want) || want.includes(s); });

  if (matches.length === 0) return { status: 'NO_CREDENTIAL', phrase, spoken: `I don't have a saved login for ${phrase}. Add it to the vault first, then I can sign in.` };
  if (matches.length > 1) {
    const options = [...new Set(matches.map((m) => m.service))];
    return { status: 'AMBIGUOUS', phrase, options, spoken: `I have more than one saved login matching ${phrase}: ${options.join(', ')}. Which one?` };
  }
  const chosen = matches[0];
  pending.set(conversationId, { service: chosen.service, account: undefined, maskedUser: chosen.usernameMasked, expiresAt: clock() + PROPOSAL_TTL_MS });
  return { status: 'PROPOSED', service: chosen.service, maskedUser: chosen.usernameMasked, spoken: `Sign into ${chosen.service} as ${chosen.usernameMasked}? Say yes to confirm.` };
}

export type CredentialLoginConfirmation =
  | { status: 'NONE' }
  | { status: 'EXPIRED'; spoken: string }
  | { status: 'CANCELLED'; spoken: string }
  /** A yes from a principal that may not commit: nothing is injected and the proposal stays standing. */
  | { status: 'NEEDS_OWNER'; spoken: string }
  | { status: 'CONFIRMED'; service: string; account?: string; actionConfirmed: true; approvalId: string; spoken: string };

/** Consume a pending proposal on yes/no. A "yes" yields the confirmed request the runtime
 *  dispatches to the gated injection lane (actionConfirmed=true + a fresh approvalId) — but ONLY when the
 *  current turn's principal may commit (mayCommitLegacy: the verified owner's voice or a typed/UI operator
 *  in the enforced desktop runtime). Otherwise NEEDS_OWNER, and the proposal is left standing. */
export function resolveCredentialLoginConfirmation(conversationId: string, transcript: string): CredentialLoginConfirmation {
  const p = pending.get(conversationId);
  if (!p) return { status: 'NONE' };
  if (clock() > p.expiresAt) { pending.delete(conversationId); return { status: 'EXPIRED', spoken: `That sign-in confirmation timed out. Ask me to log in again when you're ready.` }; }
  const kind = replyKind(String(transcript || '').trim());
  if (kind === 'NEGATE') { pending.delete(conversationId); return { status: 'CANCELLED', spoken: `Okay — I won't sign into ${p.service}.` }; }
  if (kind === 'AFFIRM') {
    // mayCommitLegacy, plus: an attested owner decision is SPENT here, once (a replayed token injects nothing).
    if (!claimLegacyCommit(currentTurnPrincipal())) return { status: 'NEEDS_OWNER', spoken: LOGIN_NEEDS_OWNER_SPOKEN };
    pending.delete(conversationId);
    return { status: 'CONFIRMED', service: p.service, account: p.account, actionConfirmed: true, approvalId: generateId('vlogin'), spoken: `Signing into ${p.service}.` };
  }
  return { status: 'NONE' }; // neither yes nor no — leave the proposal standing
}

export function hasPendingLogin(conversationId: string): boolean {
  const p = pending.get(conversationId);
  if (!p) return false;
  if (clock() > p.expiresAt) { pending.delete(conversationId); return false; }
  return true;
}
