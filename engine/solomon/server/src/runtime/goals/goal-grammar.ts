// WP5 — the deterministic goal/reminder grammar. No model: a phrase either matches a frame whose
// arguments are all bound from the utterance itself, or it is not a goal utterance (null).
//
// CAPTURE needs an explicit marker — merely wanting something is not a goal:
//   "my goal (this quarter) is (to) …", "my top goal for the year is …", "one of my goals is …",
//   "I want to <verb> … by <time>", "this <period> I need to …", "add a goal (to) …", "new goal: …"
//   "I want a pizza", "I want to go to bed", "the goal of the game is to score" → null.
//   "my goal is what?", "my goal is to" → null (a question / an unfinished complement). Any other complement of a
//   clear marker is captured as said: a goal write is never auto-approved, so a status remark ("my goal is done")
//   costs one read-back question ('Save this as a goal: "done"?') and the owner's "cancel", never a stored goal.
// LIST     "what are my goals / priorities", "list my goals", "what's my top priority"
// UPDATE   "mark <ref> (as) done", "I finished my goal to <ref>", "drop the <ref> goal",
//          "pause my <ref> goal", "resume my <ref> goal", "make <ref> my top priority"
//          (any negation — "not done", "not my top priority", "never", "no longer", "dont" → null, never inverted;
//           any qualifier before the status/priority word — "as almost done", "my second top priority" → null)
// REVIEW   "how am I doing on <ref>", "how's my <ref> goal going", "progress on <ref>"
// REMIND   "remind me to X <when>", "remind me <when> to X", "set a reminder to X <when>"
//          (no recognisable time → null: a reminder with no time is not bound)
//          "what are my reminders", "cancel the reminder to X"
import { parseWhen, stripWhen, type ParsedWhen } from './time-parse.js';
import type { GoalStatus } from '../control-surface/contracts.js';

export type GoalIntent =
  | { kind: 'capture'; title: string; horizon: string | null; dueAt: string | null; priority: number | null }
  | { kind: 'list'; top: boolean }
  | { kind: 'update'; ref: string; status?: GoalStatus; priority?: number }
  | { kind: 'review'; ref: string }
  | { kind: 'reminder_create'; text: string; dueAt: string; when: string | null }
  | { kind: 'reminder_list' }
  | { kind: 'reminder_cancel'; ref: string };

function normalize(text: string): string {
  return String(text ?? '')
    .normalize('NFKC')
    .replace(/[‘’ʼ]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^(?:(?:hey|ok|okay)\s+)?solomon[,.!:\s]+/i, '')
    .replace(/^(?:so|ok|okay|well|alright|right|um|uh)[,\s]+/i, '')
    .replace(/[.!]+$/, '')
    .trim();
}

function tidyTitle(raw: string): string {
  return raw
    .replace(/^(?:to|that|i|we)\s+/i, '')
    .replace(/^(?:will\s+|to\s+)/i, '')
    .replace(/\s+/g, ' ')
    .replace(/[\s,.;:!-]+$/g, '')
    .trim();
}

const PERIOD = '(?:week|month|quarter|year|summer|winter|spring|fall|autumn|semester)';
const MY_GOAL_RE = new RegExp(
  `^(?:my|our)\\s+((?:[a-z#-]+\\s+){0,2})goal(?:\\s+(?:for\\s+)?((?:this|next|the)\\s+${PERIOD}))?\\s+(?:is|will\\s+be|this\\s+${PERIOD}\\s+is)\\s+(.+)$`, 'i');
const ONE_OF_MY_GOALS_RE = new RegExp(`^one\\s+of\\s+(?:my|our)\\s+(?:[a-z-]+\\s+)?goals(?:\\s+(?:for\\s+)?((?:this|next)\\s+${PERIOD}))?\\s+is\\s+(.+)$`, 'i');
const WANT_BY_RE = /^i(?:\s+really)?(?:\s+(?:want|would\s+like|plan|intend|aim|hope)|'d\s+(?:really\s+)?like)\s+to\s+(.+)$/i;
const PERIOD_NEED_RE = new RegExp(`^(this|next)\\s+(${PERIOD})\\s*,?\\s+(?:i|we)\\s+(?:need|want|have|plan|intend|aim|hope)\\s+to\\s+(.+)$`, 'i');
const ADD_GOAL_RE = /^(?:please\s+)?(?:add|set|create|make)\s+(?:a|an|another|one\s+more)?\s*(?:new\s+)?goal(?:\s*:|\s+to|\s+of|\s+called|\s+named|\s+that\s+i\s+(?:will|want\s+to|need\s+to))?\s+(.+)$/i;
const NEW_GOAL_RE = /^new\s+goal\s*[:,-]?\s+(.+)$/i;

const TOP_PRIORITY_WORDS = /^(?:top|main|biggest|primary|number\s+one|#1|first|most\s+important)\s*$/i;

function priorityFromQualifier(qualifier: string): number | null {
  const q = qualifier.trim();
  if (!q) return null;
  return TOP_PRIORITY_WORDS.test(q) ? 5 : null;
}

function horizonFromPeriod(period: string | undefined, now: Date): ParsedWhen | null {
  if (!period) return null;
  const parsed = parseWhen(period.replace(/^the\s+/i, 'this '), { now, dayDefault: 'end' });
  return parsed.dueAt ? parsed : null;
}

// [R7 — policy, not heuristics] A copular goal frame ("my goal is …", "one of my goals is …") also carries
// status remarks about a goal the owner already has ("my goal is done", "my goal is off track"). Rounds 4-6
// tried to refuse those with a growing status denylist and then a closed action allowlist, and every review
// round found more remarks that slipped through — because a grammar-sourced goals.capture used to be
// AUTO-APPROVED for the owner, so every misparse became a stored goal. That policy is gone: a goal write
// (goals.capture, and a goals.update that changes status or priority) is NEVER auto-approved. The provider
// raises it above the FD-2 direct-command tier and the turn interceptor always PROPOSES it with a read-back
// ('Save this as a goal: "done"? Say yes to save it.'), so a misparse costs one spoken question and the
// owner's "cancel", never a stored goal (goal-provider.ts classifyCall, goal-confirm.ts).
//
// The grammar therefore keeps only its clear positive capture markers and the minimum shape checks:
//   - an infinitive complement ("to ship the beta", "still to launch") → its verb phrase;
//   - a question ("my goal is what?") or an unfinished complement ("my goal is to", "… is still to") → null;
//   - anything else is the goal's name as said, and the owner confirms or cancels it on the read-back.
const INFINITIVE_LEAD_RE = /^(?:(?:still|also|really|actually|now|just|basically|simply|ultimately)\s+)?to\s+(?=\S)/i;
const UNFINISHED_COMPLEMENT_RE = /(?:^|\s)to\s*$/i;

/** The body of a copular goal frame, or null when the complement is a question or unfinished. */
function copularGoalBody(raw: string | undefined): string | null {
  const complement = String(raw ?? '').trim();
  if (!complement) return null;
  if (/\?\s*$/.test(complement) || UNFINISHED_COMPLEMENT_RE.test(complement)) return null;
  const infinitive = INFINITIVE_LEAD_RE.exec(complement);
  const body = infinitive ? complement.slice(infinitive[0].length).trim() : complement;
  return /[a-z0-9]/i.test(body) ? body : null;
}

function capture(text: string, now: Date): GoalIntent | null {
  let m = MY_GOAL_RE.exec(text);
  if (m) {
    const qualifier = (m[1] ?? '').trim();
    // "my wife's goal", "my team's goal": only the speaker's own goal counts.
    if (/'s?$/.test(qualifier) || /\b(?:wife|husband|son|daughter|team|boss|friend|kid|kids|mom|dad|partner|company)\b/i.test(qualifier)) return null;
    const periodInline = /\bthis\s+(week|month|quarter|year)\s+is\b/i.exec(text);
    const fromMarker = horizonFromPeriod(m[2] ?? (periodInline ? `this ${periodInline[1]}` : undefined), now);
    const body = copularGoalBody(m[3]);
    if (body === null) return null;
    return finishCapture(body, fromMarker, priorityFromQualifier(qualifier), now);
  }
  m = ONE_OF_MY_GOALS_RE.exec(text);
  if (m) {
    const body = copularGoalBody(m[2]);
    if (body === null) return null;
    return finishCapture(body, horizonFromPeriod(m[1], now), null, now);
  }
  m = PERIOD_NEED_RE.exec(text);
  if (m) return finishCapture(m[3], horizonFromPeriod(`${m[1]} ${m[2]}`, now), null, now);
  m = ADD_GOAL_RE.exec(text) ?? NEW_GOAL_RE.exec(text);
  if (m) return finishCapture(m[1], null, null, now);
  m = WANT_BY_RE.exec(text);
  if (m) {
    // "I want to <verb> … by <time>": the deadline is what makes it a goal.
    const body = m[1];
    const byIndex = body.search(/\bby\s+/i);
    if (byIndex <= 0) return null;
    const tail = body.slice(byIndex);
    const when = parseWhen(tail, { now, dayDefault: 'end' });
    if (!when.dueAt || !when.matched) return null;
    // The time must be what follows "by" — "go by the store tomorrow" is not a deadline.
    const afterBy = tail.replace(/^by\s+/i, '').toLowerCase();
    if (!afterBy.startsWith(when.matched.toLowerCase().replace(/^by\s+/, ''))) return null;
    const title = tidyTitle(body.slice(0, byIndex));
    if (!title) return null;
    return { kind: 'capture', title, horizon: when.horizon, dueAt: when.dueAt, priority: null };
  }
  return null;
}

function finishCapture(rawBody: string | undefined, markerWhen: ParsedWhen | null, priority: number | null, now: Date): GoalIntent | null {
  const body = String(rawBody ?? '').trim();
  if (!body) return null;
  const inline = parseWhen(body, { now, dayDefault: 'end' });
  const title = tidyTitle(inline.dueAt ? stripWhen(body, inline) : body);
  if (!title || title.length < 2) return null;
  const when = inline.dueAt ? inline : markerWhen;
  return { kind: 'capture', title, horizon: when?.horizon ?? null, dueAt: when?.dueAt ?? null, priority };
}

const LIST_RE = /^(?:what|which)\s+(?:are|were)\s+(?:all\s+)?(?:my|our)\s+(?:current\s+|active\s+|open\s+|main\s+|top\s+|big\s+)?(?:goals|priorities|objectives)\b|^(?:list|show|tell|read|give)\s+(?:me\s+)?(?:all\s+)?(?:of\s+)?(?:my|our)\s+(?:current\s+|active\s+|open\s+)?(?:goals|priorities|objectives)\b|^what\s+(?:goals|priorities)\s+do\s+i\s+have\b/i;
const TOP_RE = /^what(?:'s|\s+is)\s+my\s+(?:top|main|number\s+one|#1|biggest|first)\s+(?:goal|priority)\b/i;

const MARK_RE = /^mark\s+(?:my\s+|the\s+)?(?:goal\s+(?:to\s+|of\s+)?)?(.+?)(?:\s+goal)?\s+(?:as\s+)?(done|complete|completed|finished|achieved|dropped|paused|active)$/i;
const FINISHED_RE = /^i\s+(?:finished|completed|achieved|hit|reached|accomplished|met)\s+(?:my|the)\s+(?:goal\s+(?:to\s+|of\s+)(.+)|(.+?)\s+goal)$/i;
const DROP_RE = /^(?:drop|abandon|scrap|remove|cancel|give\s+up\s+on|stop\s+working\s+on)\s+(?:my|the)\s+(?:goal\s+(?:to\s+|of\s+)(.+)|(.+?)\s+goal)$/i;
const PAUSE_RE = /^(?:pause|put)\s+(?:my|the)\s+(?:goal\s+(?:to\s+|of\s+)(.+?)|(.+?)\s+goal)(?:\s+on\s+hold)?$/i;
const RESUME_RE = /^(?:resume|unpause|restart|reactivate|pick\s+up)\s+(?:my|the)\s+(?:goal\s+(?:to\s+|of\s+)(.+)|(.+?)\s+goal)$/i;
const PRIORITY_RE = /^make\s+(?:my\s+|the\s+)?(?:goal\s+(?:to\s+|of\s+))?(.+?)(?:\s+goal)?\s+(?:my\s+)?(?:(top|highest|number\s+one|#1|first)\s+priority|(?:a\s+)?(high|low|medium|normal)\s+priority)$/i;

const REVIEW_RE = /^how\s+am\s+i\s+doing\s+(?:on|with)\s+(?:my\s+|the\s+)?(?:goal\s+(?:to\s+|of\s+))?(.+?)(?:\s+goal)?$|^how(?:'s|\s+is)\s+my\s+(.+?)\s+goal\s+(?:going|coming\s+along|looking)$|^(?:what(?:'s|\s+is)\s+)?(?:my\s+)?progress\s+(?:on|toward|towards)\s+(?:my\s+|the\s+)?(?:goal\s+(?:to\s+|of\s+))?(.+?)(?:\s+goal)?$|^(?:review|check\s+on)\s+my\s+(.+?)\s+goal$/i;

const REMIND_RE = /^(?:please\s+)?(?:remind\s+me|set\s+(?:a|an|me\s+a)\s+reminder|create\s+(?:a\s+)?reminder|add\s+(?:a\s+)?reminder)\b\s*(.*)$/i;
const REMINDER_LIST_RE = /^(?:what\s+are|list|show(?:\s+me)?|read(?:\s+me)?|tell\s+me)\s+(?:all\s+)?(?:of\s+)?my\s+(?:upcoming\s+|pending\s+)?reminders\b|^what\s+reminders\s+do\s+i\s+have\b/i;
const REMINDER_CANCEL_RE = /^(?:cancel|delete|remove|clear|drop)\s+(?:the\s+|my\s+)?reminder\s+(?:to|about|for)\s+(.+)$/i;

// A negated update ("mark the beta goal as not done", "make it not my top priority", "never resume …") is
// never bound: the lazy ref capture would otherwise swallow the negation and the frame would apply the
// OPPOSITE of what was said (the read-back would then ask the owner to confirm the inverse). Refusing
// is the safe direction; the utterance is simply not a (grammar) goal update.
const NEGATION_RE = /\b(?:not|never|no|nor|neither|nothing|cannot|dont|doesnt|didnt|isnt|arent|wasnt|werent|havent|hasnt|hadnt|wont|cant|couldnt|shouldnt|wouldnt|aint)\b|n't\b|\bno\s+longer\b|\bdo\s+not\b/i;

// STRUCTURAL ref guard for MARK / PRIORITY (the negation list above is only a first line). The ref is a lazy
// capture that ends where the frame's fixed tail begins, so ANY qualifier the speaker put before the status
// or priority word ("as almost done", "as far from done", "as half done", "my second top priority") would be
// swallowed into the ref and the frame would apply the plain update. The only words allowed between the
// goal's name and the status/priority word are the frame's own: an optional "goal", then "as" (MARK) or
// "my"/"a" (PRIORITY). The set of pre-status modifiers the grammar accepts is closed and EMPTY, so:
//   - a ref may never contain the noun "goal" — the goal's name must end AT "goal";
//   - a MARK ref may never contain "as"; a PRIORITY ref may never contain "my" — those are frame words,
//     and one inside the ref means a qualifier sat between them and the status/priority word;
//   - a ref may never end in a degree/ordinal/hedge word ("almost", "half", "far from", "un", "second", …).
// Refusing is the safe direction: the utterance is simply not a grammar-bound update. The
// provider additionally requires EVERY raw word of a grammar ref (stop-words included — "will be", "to get",
// "some" are qualifiers too) to be a word of the goal it binds to (goal-provider.ts), so a qualifier this
// list does not know still cannot ride along.
const REF_TRAILING_QUALIFIER = new Set([
  'almost', 'nearly', 'half', 'halfway', 'partly', 'partially', 'mostly', 'largely', 'basically', 'practically', 'virtually',
  'far', 'from', 'un', 'barely', 'hardly', 'scarcely', 'somewhat', 'kind', 'kinda', 'sort', 'sorta', 'of', 'like', 'maybe',
  'probably', 'possibly', 'perhaps', 'semi', 'quasi', 'close', 'to', 'near', 'nowhere', 'less', 'least', 'more', 'most',
  'second', 'third', 'fourth', 'fifth', 'next', 'last', 'lowest', 'lower', 'higher', 'a', 'an', 'the', 'yet', 'still', 'already',
]);

function refIsStrict(ref: string, frameWords: readonly string[]): boolean {
  const tokens = ref.toLowerCase().split(/\s+/).filter(Boolean);
  if (!tokens.length) return false;
  if (tokens.some((t) => t === 'goal' || t === 'goals' || frameWords.includes(t))) return false;
  return !REF_TRAILING_QUALIFIER.has(tokens[tokens.length - 1]);
}

export function isNegatedGoalUtterance(text: string): boolean {
  return NEGATION_RE.test(String(text ?? '').replace(/[‘’ʼ]/g, "'"));
}

function firstGroup(m: RegExpExecArray | null): string | null {
  if (!m) return null;
  for (let i = 1; i < m.length; i += 1) if (m[i] && m[i].trim()) return m[i].trim();
  return null;
}

function reminder(text: string, now: Date): GoalIntent | null {
  const m = REMIND_RE.exec(text);
  if (!m) return null;
  const rest = (m[1] ?? '').trim();
  if (!rest) return null;
  const when = parseWhen(rest, { now, dayDefault: 'morning' });
  if (!when.dueAt) return null;
  const body = stripWhen(rest, when).replace(/^(?:to|that|about|of)\s+/i, '').trim();
  const what = tidyTitle(body);
  if (!what) return null;
  return { kind: 'reminder_create', text: what, dueAt: when.dueAt, when: when.horizon };
}

/** Parse one utterance against the goal grammar. Deterministic for a given `now`. */
export function parseGoalUtterance(utterance: string, now: Date = new Date()): GoalIntent | null {
  const text = normalize(utterance);
  if (!text) return null;

  if (REMINDER_LIST_RE.test(text)) return { kind: 'reminder_list' };
  const cancel = REMINDER_CANCEL_RE.exec(text);
  if (cancel) return { kind: 'reminder_cancel', ref: tidyTitle(cancel[1]) };
  if (/^(?:please\s+)?(?:remind\s+me|set\s+(?:a|an|me\s+a)\s+reminder|create\s+(?:a\s+)?reminder|add\s+(?:a\s+)?reminder)\b/i.test(text)) return reminder(text, now);

  if (TOP_RE.test(text)) return { kind: 'list', top: true };
  if (LIST_RE.test(text)) return { kind: 'list', top: false };

  const updateShaped = MARK_RE.test(text) || FINISHED_RE.test(text) || DROP_RE.test(text) || PAUSE_RE.test(text)
    || RESUME_RE.test(text) || PRIORITY_RE.test(text);
  if (updateShaped && isNegatedGoalUtterance(text)) return null;

  const mark = MARK_RE.exec(text);
  if (mark) {
    const word = mark[2].toLowerCase();
    const status: GoalStatus = word === 'dropped' ? 'dropped' : word === 'paused' ? 'paused' : word === 'active' ? 'active' : 'done';
    const ref = tidyTitle(mark[1]);
    if (!refIsStrict(ref, ['as'])) return null;
    return { kind: 'update', ref, status };
  }
  const finished = firstGroup(FINISHED_RE.exec(text));
  if (finished) return { kind: 'update', ref: tidyTitle(finished), status: 'done' };
  const dropped = firstGroup(DROP_RE.exec(text));
  if (dropped) return { kind: 'update', ref: tidyTitle(dropped), status: 'dropped' };
  const paused = firstGroup(PAUSE_RE.exec(text));
  if (paused) return { kind: 'update', ref: tidyTitle(paused), status: 'paused' };
  const resumed = firstGroup(RESUME_RE.exec(text));
  if (resumed) return { kind: 'update', ref: tidyTitle(resumed), status: 'active' };
  const prio = PRIORITY_RE.exec(text);
  if (prio) {
    const level = prio[2] ? 5 : prio[3] ? ({ high: 4, medium: 3, normal: 3, low: 2 } as Record<string, number>)[prio[3].toLowerCase()] ?? 3 : 3;
    const ref = tidyTitle(prio[1]);
    if (!refIsStrict(ref, ['my'])) return null;
    return { kind: 'update', ref, priority: level };
  }
  const review = firstGroup(REVIEW_RE.exec(text));
  if (review) return { kind: 'review', ref: tidyTitle(review) };

  return capture(text, now);
}
