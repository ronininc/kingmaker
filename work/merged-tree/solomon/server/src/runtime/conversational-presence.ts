// CONVERSATIONAL PRESENCE — how the assistant SOUNDS between the facts: mannerisms, not empathy.
//
// Operator, 2026-10-09: "make sure when Mia is called it's fully interactive, not just order = action. She should
// humanize herself. Empathy is a bit much, but mannerisms and the like are perfect." And: "that should also result
// in context leading to better outputs, because the user is just asking questions."
//
// This module is the SPOKEN layer only. It never decides a route, never runs or skips an action, and never touches
// a gated read-back (a confirm gate, a slot question, an approval) — those are spoken exactly as the engine wrote
// them. What it does:
//   • MANNERISMS — a short acknowledgement in front of the outcome ("Got it —", "Okay, done.", "One sec, pulling
//     that up."), varied from a small per-conversation rotation so the same opener is never said twice running;
//     contractions; an occasional light line when the moment is casual. Outcome first, answers stay short.
//   • NO THERAPY-SPEAK — a deny-list strips "I understand how you feel", "that must be hard", apology loops and
//     gushing from anything it shapes.
//   • INTERACTIVE — ONE short next-step offer ("Want tomorrow's too?") sometimes, never every turn, never on top
//     of a question the line already asks. Small talk is answered as conversation, not routed to an engine.
//   • CONTEXT — "do it again", "that one", "what about tomorrow", "and the other merchant?" are resolved against
//     the conversation's last request and the names it carried, so a plain follow-up runs as the full request.
//
// The name is never hardcoded: it is the install's wake word (assistant-identity.ts).
// State lives on the existing per-speaker conversation record (voice-conversation-memory.ts), not a parallel store.

import { resolveAssistantIdentity } from './assistant-identity.js';
import { operatorUtterance } from './plain-system-status.js';
import { voicePresence, updateVoicePresence, type VoicePresenceState } from './voice-conversation-memory.js';

// ── No therapy-speak ──────────────────────────────────────────────────────────────────────────────────────────
/** Phrases the assistant never says. Exported so the proof can scan every shaped line against it. */
export const EMPATHY_DENY_LIST: readonly RegExp[] = [
  /\bi\s+(?:completely\s+|totally\s+)?understand\s+how\s+you(?:'re|\s+are)?\s+feel(?:ing)?\b/i,
  /\bi\s+hear\s+you\b/i,
  /\bthat\s+(?:must|sounds\s+like\s+it\s+must)\s+(?:be|have\s+been)\s+(?:hard|difficult|tough|frustrating|so\s+hard)\b/i,
  /\byour\s+feelings\s+are\s+valid\b/i,
  /\bit'?s\s+(?:completely\s+|totally\s+)?(?:okay|ok|normal)\s+to\s+feel\b/i,
  /\bi'?m\s+(?:so\s+|really\s+|truly\s+)?sorry\s+(?:to\s+hear|you(?:'re|\s+are)\s+(?:going|feeling))\b/i,
  /\bi\s+(?:sincerely\s+|truly\s+)?apologi[sz]e\s+for\s+(?:any|the)\s+(?:confusion|inconvenience)\b/i,
  /\bthank\s+you\s+(?:so\s+much\s+)?for\s+(?:sharing|telling\s+me|opening\s+up)\b/i,
  /\bi'?m\s+(?:always\s+)?(?:right\s+)?here\s+for\s+you\b/i,
  /\bwhat\s+a\s+(?:great|wonderful|fantastic)\s+question\b/i,
  /\b(?:absolutely|i'?d\s+be)\s+(?:thrilled|delighted)\s+to\s+help\b/i,
];

/** Strip deny-listed sentences/clauses. Never empties a real line: if everything would go, the original stays. */
export function stripEmpathy(text: string): string {
  const src = String(text ?? '');
  const sentences = src.split(/(?<=[.!?])\s+/);
  const kept = sentences.filter((sentence) => !EMPATHY_DENY_LIST.some((re) => re.test(sentence)));
  const out = kept.join(' ').replace(/\s+/g, ' ').trim();
  return out || src.trim();
}

export function containsEmpathyPhrase(text: string): boolean {
  return EMPATHY_DENY_LIST.some((re) => re.test(String(text ?? '')));
}

// ── Contractions ──────────────────────────────────────────────────────────────────────────────────────────────
const CONTRACTIONS: Array<[RegExp, string]> = [
  [/\bI am\b/g, "I'm"], [/\bI have\b(?!\s+(?:a|an|the|no|some|any|to)\b)/g, "I've"], [/\bI will\b/g, "I'll"], [/\bI would\b/g, "I'd"],
  [/\b([Ii])t is\b/g, "$1t's"], [/\b([Tt])hat is\b/g, "$1hat's"], [/\b([Tt])here is\b/g, "$1here's"], [/\b([Hh])ere is\b/g, "$1ere's"],
  [/\b([Yy])ou are\b/g, "$1ou're"], [/\b([Ww])e are\b/g, "$1e're"], [/\b([Tt])hey are\b/g, "$1hey're"],
  [/\b([Dd])o not\b/g, "$1on't"], [/\b([Dd])oes not\b/g, "$1oesn't"], [/\b([Dd])id not\b/g, "$1idn't"],
  [/\b([Cc])annot\b/g, "$1an't"], [/\b([Cc])ould not\b/g, "$1ouldn't"], [/\b([Ww])ould not\b/g, "$1ouldn't"],
  [/\b([Ii])s not\b/g, "$1sn't"], [/\b([Aa])re not\b/g, "$1ren't"], [/\b([Ww])as not\b/g, "$1asn't"],
  [/\b([Hh])as not\b/g, "$1asn't"], [/\b([Hh])ave not\b/g, "$1aven't"], [/\b([Ww])ill not\b/g, "$1on't"],
];

/** Contract the stiff forms. Quoted text is left alone (a quote is someone's exact words). */
export function contract(text: string): string {
  return String(text ?? '').split(/("[^"]*")/).map((part, i) => (i % 2 === 1 ? part : CONTRACTIONS.reduce((acc, [re, to]) => acc.replace(re, to), part))).join('');
}

// ── Openers (acknowledgements) ────────────────────────────────────────────────────────────────────────────────
export type PresenceMoment = 'action' | 'answer' | 'background' | 'casual';

const OPENERS: Record<PresenceMoment, readonly string[]> = {
  action: ['Done.', 'Got it —', 'On it — done.', 'All set.', 'Okay, done.', 'There you go.', 'Sorted.'],
  answer: ['Okay —', 'So,', 'Right,', 'Alright —', 'Here you go:', 'Quick answer:', 'Got it —'],
  background: ['On it.', 'One sec, pulling that up.', 'Give me a moment —', 'Working on it.', 'Okay, starting that now.', 'Hang tight —'],
  casual: [],
};

/** A line that already opens with an acknowledgement needs no second one. */
const ALREADY_ACKED = /^\s*(?:ok(?:ay)?|alright|all\s+set|done|got\s+it|sure|right|so|on\s+it|one\s+sec|hang\s+tight|sorted|there\s+you\s+go|yes|no|hey|hi|hello|well|nope|yep|here(?:'s|\s+you\s+go))\b/i;

/** The next opener for this moment that was NOT among the recent ones (rotation, starting where we left off). */
export function pickOpener(moment: PresenceMoment, recent: readonly string[], turnCount: number): string {
  const pool = OPENERS[moment];
  if (!pool.length) return '';
  for (let i = 0; i < pool.length; i += 1) {
    const candidate = pool[(turnCount + i) % pool.length]!;
    if (!recent.includes(candidate)) return candidate;
  }
  return pool[turnCount % pool.length]!;
}

function joinOpener(opener: string, line: string): string {
  if (!opener) return line;
  const body = line.trim();
  if (/[—:,]$/.test(opener)) {
    // "Got it — the order's in." / "So, it's 72 out." — lower-case the first word unless it is a name or "I".
    const first = /^([A-Z])([a-z]+)/.exec(body);
    const lowered = first && !/^I\b/.test(body) && !PROPER_HINT.test(body.split(/\s+/)[0] ?? '')
      ? `${first[1]!.toLowerCase()}${body.slice(1)}` : body;
    return `${opener} ${lowered}`;
  }
  return `${opener} ${body}`;
}
// Words that start sentences but are not names — anything else capitalised at the start is treated as a name.
const SENTENCE_STARTERS = new Set(["I'm", "I'll", "I've", "I'd", 'The', 'A', 'An', 'It', 'It’s', "It's", 'That', "That's", 'This', 'There', "There's", 'Here', "Here's", 'You', "You're", 'Your', 'We', 'They', 'Nothing', 'No', 'Yes', 'Your', 'Today', 'Tomorrow', 'Tonight', 'Right', 'Now', 'Done', 'Saved', 'Sent', 'Opened', 'Found', 'Checked', 'Running', 'Around', 'About', 'In', 'On', 'At', 'For', 'From', 'With', 'One', 'Two', 'Three', 'Some', 'Most', 'All', 'Not', 'What', 'When', 'Where', 'Which', 'Who', 'How', 'Why', 'And', 'But', 'Or', 'So', 'If', 'Okay', 'Sure', 'Also', 'Still', 'Just', 'My', 'Our', 'Their', 'His', 'Her', 'Its', 'Want', 'Should', 'Would', 'Could', 'Can', 'Will', 'Do', 'Did', 'Does', 'Is', 'Are', 'Was', 'Were', 'Have', 'Has', 'Had', 'Let', "Let's", 'Then', 'Next', 'Step', 'Say', 'Hey', 'Hi', 'Hello', 'Well', 'Good', 'Thanks', 'Thank', 'Yeah', 'Nope', 'Yep', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday', 'CRM', 'CodeGen', 'Research', 'Text', 'Email', 'Call', 'Open', 'Show', 'Find', 'Look', 'Pull', 'Send', 'Draft', 'Check', 'Tell', 'Give', 'Make', 'Build', 'Write', 'Get', 'Book', 'Add', 'Remind', 'Set', 'Play', 'Stop', 'Read', 'Search', 'Weather', 'Map']);
const PROPER_HINT = /^(?:[A-Z][a-z]+[A-Z]|[A-Z]{2,})/; // CodeGen, CRM — keep their case

// ── Follow-up offers (one, sometimes) ─────────────────────────────────────────────────────────────────────────
/** A next step worth offering after this kind of turn, or null. Offers only — nothing runs until the operator says so. */
export function followUpFor(route: string, request: string, entities: readonly string[]): string | null {
  const r = String(route || '').toLowerCase();
  const q = String(request || '').toLowerCase();
  const who = entities[0];
  if (/weather/.test(r) || /\bweather|forecast|rain|temperature\b/.test(q)) return /\btomorrow\b/.test(q) ? 'Want the weekend too?' : "Want tomorrow's too?";
  if (/\b(?:text|sms|message)\b/.test(q) && who) return `Want me to call ${who} too?`;
  if (/\bemail\b/.test(q) && who) return `Want me to text ${who} too?`;
  if (r === 'crm' || /\b(?:lead|merchant|client|customer)\b/.test(q)) return who ? `Want me to draft something to ${who}?` : 'Want me to draft a message?';
  if (r === 'research' || r === 'question') return 'Want the sources up?';
  if (/map|places|gods-eye/.test(r) || /\bnear\b/.test(q)) return 'Want directions to one?';
  if (r === 'codegen' || r === 'create') return 'Want me to open it?';
  if (r === 'decision') return 'Want me to plan the first step?';
  return null;
}

/** Offer cadence: never two turns running, never on top of a question, at most every third turn. */
export const FOLLOW_UP_MIN_GAP = 2;

// ── Small talk ────────────────────────────────────────────────────────────────────────────────────────────────
const SMALL_TALK = /^\s*(?:(?:hey|hi|hello|yo|ok(?:ay)?)[\s,]+)?(?:(?:[a-z]+)[\s,]+)?(?:how(?:'?s|\s+is)\s+it\s+going|how(?:'?s|\s+is)\s+(?:your\s+day|everything|life|things)(?:\s+going)?|how\s+(?:are\s+(?:you|ya|things)|you\s+doing|have\s+you\s+been)(?:\s+(?:doing|today|tonight))?|what'?s\s+(?:up|new|good)|how\s+was\s+your\s+day|thanks?(?:\s+you)?(?:\s+so\s+much)?|thank\s+you|cheers|nice(?:\s+one)?|cool|awesome|perfect|great(?:\s+job)?|good\s+job|lol|haha+|you'?re\s+(?:the\s+best|awesome|funny|smart)|nevermind|never\s+mind|nothing|all\s+good)(?:[\s,]+[a-z]+)?[\s.!?,]*$/i;

/** A conversational turn with no task in it: "how's it going", "thanks", "nice one". Never a command. */
export function isSmallTalk(transcript: string): boolean {
  // A CRM dock (Mia in the Orosolu CRM) wraps the operator's words in a frame + facts block: judge the words.
  const t = operatorUtterance(String(transcript ?? '')).trim();
  if (!t || t.split(/\s+/).length > 9) return false;
  return SMALL_TALK.test(t);
}

const SMALL_TALK_REPLIES: Record<string, readonly string[]> = {
  howAreYou: ["Pretty good — quiet day on my end. What've you got?", "Not bad at all. Keeping the lights on. What's up?", "Good, thanks. Ready when you are.", "Can't complain — nobody lets me. What do you need?"],
  whatsUp: ["Not much — waiting on you. What's the plan?", "All quiet here. What are we doing?", "Just keeping an eye on things. What's up with you?"],
  thanks: ['Anytime.', 'You got it.', 'Sure thing.', 'Happy to.', 'No problem.'],
  praise: ["I'll take it.", 'Appreciate that.', "Don't let it go to my head.", 'Glad that landed.'],
  nevermind: ['No worries.', 'All good.', 'Okay, dropping it.'],
};

function smallTalkBucket(t: string): keyof typeof SMALL_TALK_REPLIES {
  if (/\bthank|cheers\b/i.test(t)) return 'thanks';
  if (/\b(?:nice|cool|awesome|perfect|great|good\s+job|lol|haha|the\s+best|funny|smart)\b/i.test(t)) return 'praise';
  if (/\b(?:never\s*mind|nothing|all\s+good)\b/i.test(t)) return 'nevermind';
  if (/what'?s\s+(?:up|new|good)/i.test(t)) return 'whatsUp';
  return 'howAreYou';
}

/** A short, varied, human reply to small talk — never the same one twice running in a conversation. */
export function smallTalkReply(key: string, transcript: string, now: number = Date.now()): string {
  const state = voicePresence(key, now);
  const pool = SMALL_TALK_REPLIES[smallTalkBucket(operatorUtterance(transcript))]!;
  const line = pickFromPool(pool, state.recentOpeners, state.turnCount);
  updateVoicePresence(key, { ...state, recentOpeners: [...state.recentOpeners, line] }, now);
  return line;
}

function pickFromPool(pool: readonly string[], recent: readonly string[], turnCount: number): string {
  for (let i = 0; i < pool.length; i += 1) {
    const candidate = pool[(turnCount + i) % pool.length]!;
    if (!recent.includes(candidate)) return candidate;
  }
  return pool[turnCount % pool.length]!;
}

// ── Shaping the spoken line ───────────────────────────────────────────────────────────────────────────────────
export interface PresentSpokenLineInput {
  /** tenant+user+conversation key — the same key voice-conversation-memory uses. */
  key: string;
  transcript: string;
  line: string;
  route: string;
  /** A confirm gate, an approval, a slot question, a refusal, an exact reading: spoken VERBATIM, never shaped. */
  verbatimOnly: boolean;
  /** An engine actually did the thing this turn. */
  executed: boolean;
  /** Heavy work continues in the background; the line is the acknowledgement. */
  background: boolean;
  /** A conversational turn (small talk / companion) — no opener, no offer. */
  casual?: boolean;
  now?: number;
}

/** Everything that makes a spoken line VERBATIM-only (never shaped). One predicate, used by the route and the proof. */
export interface VerbatimGateInput {
  assistantCalled: boolean;
  confirmationRequired: boolean;
  awaitingSlotId: string | null | undefined;
  pendingApproval: unknown;
  disposition: string;
  answerSource: string;
  contractMode: string | null | undefined;
  statusBrief: unknown;
  multiStepPlan: unknown;
  deterministicExact: unknown;
}
export function presenceVerbatimOnly(g: VerbatimGateInput): boolean {
  return !g.assistantCalled
    || g.confirmationRequired === true || Boolean(g.awaitingSlotId) || Boolean(g.pendingApproval)
    || g.disposition !== 'ACCEPTED' || g.answerSource === 'routing-notice'
    || g.contractMode === 'deterministic' || g.contractMode === 'refusal'
    || Boolean(g.statusBrief) || Boolean(g.multiStepPlan) || Boolean(g.deterministicExact);
}

export interface PresentedLine {
  line: string;
  opener: string;
  followUp: string | null;
  shaped: boolean;
}

/**
 * Shape one spoken line: outcome first behind a short, rotating acknowledgement; contractions; no therapy-speak;
 * and, sometimes, ONE next-step offer. A verbatimOnly line (gated read-back) comes back byte-for-byte unchanged.
 */
export function presentSpokenLine(input: PresentSpokenLineInput): PresentedLine {
  const raw = String(input.line ?? '');
  if (input.verbatimOnly || !raw.trim()) return { line: raw, opener: '', followUp: null, shaped: false };
  const now = input.now ?? Date.now();
  const state = voicePresence(input.key, now);
  let body = contract(stripEmpathy(raw)).trim();
  const moment: PresenceMoment = input.casual ? 'casual' : input.background ? 'background' : input.executed ? 'action' : 'answer';
  const opener = ALREADY_ACKED.test(body) ? '' : pickOpener(moment, state.recentOpeners, state.turnCount);
  body = joinOpener(opener, body);

  let followUp: string | null = null;
  if (!input.casual && !input.background && !/\?\s*$/.test(body) && state.turnsSinceFollowUp >= FOLLOW_UP_MIN_GAP) {
    followUp = followUpFor(input.route, input.transcript, state.entities.length ? state.entities : extractEntities(input.transcript));
  }
  if (followUp) body = `${body.replace(/\s+$/, '')}${/[.!?]$/.test(body) ? '' : '.'} ${followUp}`;

  updateVoicePresence(input.key, {
    ...state,
    recentOpeners: opener ? [...state.recentOpeners, opener] : state.recentOpeners,
    turnCount: state.turnCount + 1,
    turnsSinceFollowUp: followUp ? 0 : state.turnsSinceFollowUp + 1,
  }, now);
  return { line: body, opener, followUp, shaped: true };
}

// ── Context: names, and follow-up reference resolution ────────────────────────────────────────────────────────
/** Proper names in the text, in order (deduped). The assistant's own name is not an entity. */
export function extractEntities(text: string): string[] {
  const own = resolveAssistantIdentity().name.toLowerCase();
  const out: string[] = [];
  const re = /\b([A-Z][a-zA-Z'’]+(?:\s+(?:[A-Z][a-zA-Z'’]+|de|la|del|of))*(?:\s+[A-Z][a-zA-Z'’]+)?)/g;
  for (const m of String(text ?? '').matchAll(re)) {
    let name = m[1]!.replace(/['’]s$/, '').trim();
    const words = name.split(/\s+/);
    while (words.length && SENTENCE_STARTERS.has(words[0]!)) words.shift();
    name = words.join(' ').replace(/\s+(?:de|la|del|of)$/, '');
    if (!name || name.toLowerCase() === own || name === 'I' || SENTENCE_STARTERS.has(name)) continue;
    if (!out.includes(name)) out.push(name);
  }
  return out;
}

const TIME_WORD = /\b(?:today|tonight|tomorrow(?:\s+(?:morning|afternoon|night|evening))?|this\s+(?:morning|afternoon|evening|weekend|week)|next\s+(?:week|weekend|month)|(?:on\s+)?(?:monday|tuesday|wednesday|thursday|friday|saturday|sunday)|the\s+weekend|yesterday)\b/i;
const AGAIN = /^\s*(?:(?:ok(?:ay)?|yeah|and|now)[\s,]+)?(?:do\s+(?:it|that|this)\s+again|(?:same|that)\s+again|again|one\s+more\s+time|repeat\s+that\s+(?:request|one)|run\s+(?:it|that)\s+again)(?:[\s,]+please)?[\s.!?]*$/i;
const WHAT_ABOUT = /^\s*(?:(?:ok(?:ay)?|and|so)[\s,]+)?(?:what|how)\s+about\s+(.+?)[\s.?!]*$|^\s*and\s+(.+?)\s*\?\s*$/i;
const THE_OTHER = /\bthe\s+other\s+(?:one|merchant|client|customer|lead|guy|person|store|shop|restaurant|place|account|contact|business)\b/i;
const THAT_ONE = /\b(?:that|this)\s+one\b/i;

export interface ResolvedReference {
  transcript: string;
  resolved: boolean;
  kind: 'again' | 'time-swap' | 'entity-swap' | 'that-one' | 'none';
}

/**
 * Resolve a follow-up against the conversation's last request. Deterministic and conservative: it only rewrites
 * when the reference is clear AND there is a last request to resolve it against; otherwise the transcript passes
 * through untouched. The rewritten request still goes through every route and gate exactly as if spoken in full.
 */
export function resolveConversationalReference(key: string, transcript: string, now: number = Date.now()): ResolvedReference {
  const full = String(transcript ?? '').trim();
  const words = operatorUtterance(full).trim();
  const r = resolveUtterance(key, words, now);
  // Framed (a CRM dock): swap the operator's words inside the frame, keep the frame + facts as they were.
  return r.resolved && words !== full ? { ...r, transcript: full.replace(words, r.transcript) } : r.resolved ? r : { transcript: full, resolved: false, kind: 'none' };
}

function resolveUtterance(key: string, transcript: string, now: number): ResolvedReference {
  const t = String(transcript ?? '').trim();
  const none: ResolvedReference = { transcript: t, resolved: false, kind: 'none' };
  if (!t || !key) return none;
  const state = voicePresence(key, now);
  const last = state.lastRequest;
  if (!last) return none;
  if (AGAIN.test(t)) return { transcript: last, resolved: true, kind: 'again' };

  const focus = extractEntities(last)[0] ?? state.entities[0];
  const other = state.entities.find((e) => e !== focus && !last.includes(e));
  // "the other merchant" → the name from the last exchange that was not the focus.
  const withOther = THE_OTHER.test(t) && other ? t.replace(THE_OTHER, other) : t;

  const about = WHAT_ABOUT.exec(withOther);
  if (about) {
    const subject = (about[1] ?? about[2] ?? '').replace(/^(?:for|on)\s+/i, '').trim();
    if (subject && subject.split(/\s+/).length <= 5) {
      if (TIME_WORD.test(subject)) {
        const swapped = TIME_WORD.test(last) ? last.replace(TIME_WORD, subject) : `${last.replace(/[.?!]+$/, '')} ${subject}`;
        return { transcript: swapped, resolved: true, kind: 'time-swap' };
      }
      if (focus && /^[A-Z]/.test(subject) && last.includes(focus)) {
        return { transcript: last.split(focus).join(subject), resolved: true, kind: 'entity-swap' };
      }
    }
  }
  if (withOther !== t) return { transcript: withOther, resolved: true, kind: 'entity-swap' };
  if (THAT_ONE.test(t) && focus) return { transcript: t.replace(THAT_ONE, focus), resolved: true, kind: 'that-one' };
  return none;
}

/** Bare confirmations/negations/references are not requests worth replaying. */
const NOT_A_REQUEST = /^\s*(?:yes|yeah|yep|no|nope|ok(?:ay)?|sure|go\s+ahead|do\s+it|confirm(?:ed)?|cancel|stop|never\s*mind|send\s+it|approve[d]?)\b[\s.!?]*$/i;

/** After a turn: remember the request (if it was one) and the names in it and in the answer. */
export function notePresenceTurn(key: string, input: { transcript: string; route: string; answer: string; now?: number }): void {
  if (!key) return;
  const now = input.now ?? Date.now();
  const state = voicePresence(key, now);
  const request = operatorUtterance(String(input.transcript ?? '')).trim();
  const isRequest = request && !NOT_A_REQUEST.test(request) && !isSmallTalk(request) && !['conversation', 'unknown'].includes(input.route);
  const names = [...extractEntities(request), ...extractEntities(input.answer)];
  updateVoicePresence(key, {
    ...state,
    lastRequest: isRequest ? request : state.lastRequest,
    lastRoute: isRequest ? input.route : state.lastRoute,
    entities: names.length ? [...new Set(names)] : state.entities,
  }, now);
}

export type { VoicePresenceState };
