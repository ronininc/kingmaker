// ── OWN-KNOWLEDGE RECALL ─────────────────────────────────────────────────────────
//
// "What do you know about Valley Titans?" is not a research question. It asks what SOLOMON
// holds — the operator's own uploads, captured sources and governed memory — and the only
// honest answer comes from that material or is an honest "I don't hold anything on that".
//
// Before this the router had no such intent. Every recall phrasing fell to the general
// question lane, which reaches the internet, so on the operator's own machine (2026-09-22):
//
//   "what do you know about Valley Titans"              -> Greek text about Cottus and divine wisdom
//   "remind me what my quality bar is for client sites" -> "Israel has said it would bomb anything
//                                                          along the Canal"
//
// Valley Titans is the operator's own client and the quality bar is their own stated
// preference. Both are in local knowledge. Neither was ever consulted, because the global
// corpus is admitted only when context is explicitly ATTACHED to the turn
// (governed-conversation-service: UNSCOPED_GLOBAL_CORPUS_BYPASS). That membrane exists for a
// real reason — an unscoped corpus can inject an unrelated domain into the current project —
// but it made the knowledge base unreachable for the one kind of question that is ABOUT it.
//
// A recall turn is the case where the operator has explicitly pointed at their own material,
// so admitting the corpus is what they asked for rather than a silent injection. The membrane
// is unchanged for every other turn.
//
// Deliberately a deterministic pattern test, not a model call: this decides whether to read a
// local index, it runs on every turn, and a classifier that needs the model in order to decide
// whether to look something up is a latency cost on the fast path for no gain in honesty.

/** Phrasings that address SOLOMON's own store rather than the world. */
const RECALL_RE: readonly RegExp[] = [
  // "what do you know about X" / "what do we know about X"
  /\bwhat\s+do\s+(?:you|we|i)\s+(?:already\s+)?(?:know|have)\b/i,
  // "do you know anything about X", "do you have anything on X"
  /\bdo\s+(?:you|we)\s+(?:know|have|remember)\b/i,
  // "do you remember", "remember when"
  /\b(?:do\s+you\s+)?remember\b/i,
  /\brecall\b/i,
  // "remind me what / about ..." — about previously held material. [WP5] NOT "remind me to|in|at|on
  // tomorrow …": that is a request to SET a reminder (a task), and answering it from held material is
  // how "remind me to call mom tomorrow at 6pm" came back as the previous turn's raw palace JSON.
  /\bremind\s+me\b(?!\s+(?:to|in|at|on|by|tomorrow|tonight|today|later|next|every|this|when|once|after|before)\b)/i,
  // "what did we decide / say / agree / choose / settle on"
  /\bwhat\s+did\s+(?:we|i|you)\s+(?:decide|say|agree|choose|pick|settle|conclude|call|name|talk|discuss|mention|cover)\b/i,
  // "what have I told you", "what did I tell you about"
  /\bwhat\s+(?:have|did)\s+i\s+(?:told|tell)\s+you\b/i,
  // "what's in my notes / my knowledge base / our records"
  /\b(?:in|from)\s+(?:my|our)\s+(?:notes?|records?|files?|knowledge\s*base|kb|memory|docs?|documents?)\b/i,
  // "check my notes" / "check our records"
  /\bcheck\s+(?:my|our)\s+(?:notes?|records?|files?|memory)\b/i,
  // "what do you have on <subject>"
  /\bwhat\s+(?:do|have)\s+(?:you|we)\s+(?:got|have)\s+on\b/i,
];

/** Phrases meaning the operator wants the WORLD, even if recall wording appears nearby.
 *  An explicit reach outward always wins: "look up the latest on X" is research, not recall. */
const OUTWARD_RE: readonly RegExp[] = [
  /\b(?:search|google|look\s+up)\s+(?:the\s+)?(?:web|internet|online)\b/i,
  /\b(?:latest|current|today'?s|this\s+week'?s|breaking)\b/i,
  /\bnews\b/i,
  /\bonline\b/i,
  /\bon\s+the\s+(?:web|internet)\b/i,
];

export interface OwnKnowledgeRecallReading {
  /** True when this turn asks what Solomon already holds. */
  isRecall: boolean;
  /** The pattern that matched, for the feed/audit line — never a bare boolean in the log. */
  matched: string | null;
  /** True when an explicit outward reach overrode a recall phrasing. */
  outwardOverride: boolean;
}

/**
 * Does this turn ask what Solomon already HOLDS, rather than what is true in the world?
 *
 * Conservative by construction: a miss costs only the old behaviour (research), while a false
 * positive would answer a world question from a stale local note. So an explicit reach outward
 * always wins, and only recall-shaped phrasing qualifies — a bare "what is X" does not, because
 * that is a question about the world.
 */
/** [WP5] "remind me to … / remind me in 2 hours to … / remind me tomorrow …" — a reminder request. */
const REMINDER_REQUEST_RE = /\bremind\s+me\s+(?:to|in|at|on|by|tomorrow|tonight|today|later|next|every|this|when|once|after|before)\b/i;

export function readOwnKnowledgeRecall(transcript: string): OwnKnowledgeRecallReading {
  const text = String(transcript ?? '').trim();
  if (text.length < 3) return { isRecall: false, matched: null, outwardOverride: false };
  // A reminder request is a task, never a recall — even when it also says "remember".
  if (REMINDER_REQUEST_RE.test(text)) return { isRecall: false, matched: null, outwardOverride: false };

  const hit = RECALL_RE.find((re) => re.test(text));
  if (!hit) return { isRecall: false, matched: null, outwardOverride: false };

  if (OUTWARD_RE.some((re) => re.test(text))) {
    return { isRecall: false, matched: hit.source, outwardOverride: true };
  }
  return { isRecall: true, matched: hit.source, outwardOverride: false };
}

/** Convenience predicate for call sites that only need the decision. */
export function isOwnKnowledgeRecall(transcript: string): boolean {
  return readOwnKnowledgeRecall(transcript).isRecall;
}

// ── ECHOES MUST NOT OUTRANK REAL KNOWLEDGE ───────────────────────────────────────
//
// Every completed turn files its own transcript into the memory palace as
// `Operator: <what they said>\nSolomon: <what it answered>` (governed-conversation-service),
// under the conductor drawer plus the turn's specialist drawers. That filing is useful — it
// is how continuity survives a restart — but it makes the palace full of text that CONTAINS
// the operator's own questions.
//
// Retrieval scores on term overlap, so on a recall query those transcripts match better than
// anything else: the strongest lexical match for "what do you know about Valley Titans" is
// the record of the operator ASKING "what do you know about Valley Titans". The result reads
// as knowledge and is really an echo — measured 2026-09-22, the top held source for that very
// question was `conductor · domain:general — Operator: what do you know about Valley Titans`.
//
// The codebase already names this problem where it extracts accepted sources into memory:
// "so a future turn recalls 'site X states <passage>' instead of only 'operator asked X,
// Solomon said Y'". This is the ranking half of that intent.
//
// Nothing is deleted. A transcript is still real provenance and still answerable — it is
// simply ranked BENEATH substantive material, and dropped only when it is circular: when the
// thing it echoes is the very question being asked, it cannot be evidence for its own answer.

/** The smallest shape this ranking needs; callers pass palace entries and corpus hits alike. */
export interface HeldKnowledgeItem {
  title: string;
  summary: string;
  /** [WP5] When the item was held (ISO time or epoch ms). Orders a generic recall by recency. */
  at?: string | number | null;
}

export type HeldKnowledgeKind = 'SUBSTANTIVE' | 'CONVERSATION_RECORD' | 'CIRCULAR_ECHO';

export interface RankedHeldKnowledge<T extends HeldKnowledgeItem = HeldKnowledgeItem> {
  item: T;
  kind: HeldKnowledgeKind;
}

export interface HeldKnowledgeRanking<T extends HeldKnowledgeItem = HeldKnowledgeItem> {
  /** Substantive material first, then conversation records. Circular echoes are excluded. */
  ranked: RankedHeldKnowledge<T>[];
  substantiveCount: number;
  conversationCount: number;
  /** Echoes of the asked question itself, dropped as circular. */
  droppedCircular: number;
  /** [WP5] Raw palace records with no verbatim field, dropped rather than read aloud. */
  droppedRawRecords: number;
  /** [WP5] Items below the relevance floor (only when options.minRelevance is set). */
  droppedIrrelevant: number;
  /** [WP5] 'topical': the question has a topic, the relevance floor applies to it. 'generic_recency': the
   *  question has no topical content ("what do you remember", "what did we talk about yesterday"), so no
   *  floor applies and the most recently held items come first. */
  mode: 'topical' | 'generic_recency';
}

export interface HeldKnowledgeRankOptions {
  /** [WP5] Drop items whose relevance overlap with the question is below this share (0..1). */
  minRelevance?: number;
}

// A filed transcript reaches this ranking by TWO different routes, and the naive "starts with
// Operator:" test only caught one of them:
//   1. a palace entry, whose verbatim IS the transcript:            `Operator: ...\nSolomon: ...`
//   2. a corpus hit, where the whole palace record has been serialized into the summary:
//      `MEMPALACE_SOLOMON_ADAPTER project_memory {"...","verbatim":"Operator: ...\nSolomon: ..."}`
// Route 2 is the one that actually shipped the echo to the operator (observed live), so the
// marker is matched ANYWHERE in the text and the escaped-newline form is handled too.
const TRANSCRIPT_RE = /Operator:\s/i;
const SPEAKER_END_RE = /\\?n?\s*Solomon:\s?/i;

const STOP = new Set([
  'a', 'about', 'an', 'and', 'any', 'anything', 'are', 'as', 'at', 'be', 'by', 'did', 'do',
  'does', 'for', 'from', 'had', 'has', 'have', 'i', 'in', 'is', 'it', 'know', 'me', 'my',
  'of', 'on', 'or', 'our', 'remember', 'remind', 'said', 'say', 'that', 'the', 'their',
  'them', 'there', 'they', 'this', 'to', 'told', 'was', 'we', 'were', 'what', 'when',
  'where', 'which', 'who', 'with', 'you', 'your',
]);

function contentTokens(text: string): string[] {
  return String(text ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter((token) => token.length > 2 && !STOP.has(token));
}

// A THIRD container for the same echo, found live: a `source_memory` whose identity IS the
// question, e.g. `web-question:remind-my-quality-bar-client-sites` carrying {"question":"remind
// me what my quality bar is for client sites"}. It is a record that the question was once
// ASKED and researched — provenance, not an answer — so it is the same circular material in a
// different wrapper, and it outranked everything for exactly the query that created it.
const QUESTION_RECORD_RE = /web-question:|"question"\s*:/i;
const QUESTION_FIELD_RE = /"question"\s*:\s*"([^"]{3,400})"/i;

/** Is this held item a filed turn transcript rather than subject material? */
export function isConversationRecord(summary: string): boolean {
  const text = String(summary ?? '');
  return TRANSCRIPT_RE.test(text) || QUESTION_RECORD_RE.test(text);
}

/** The operator's own line from a filed transcript, or '' when this is not one.
 *  Works whether the transcript is the whole summary or is embedded in a serialized record. */
function operatorLineOf(summary: string): string {
  const text = String(summary ?? '');
  // A stored question record carries the asked question in its own field; that field IS the
  // operator's line for circularity purposes.
  const asked = QUESTION_FIELD_RE.exec(text);
  if (asked) return asked[1].trim();
  const marker = TRANSCRIPT_RE.exec(text);
  if (!marker) {
    // `web-question:<slug>` with no question field: the slug itself is the asked question.
    const slug = /web-question:([a-z0-9-]{3,200})/i.exec(text);
    return slug ? slug[1].replace(/-/g, ' ').trim() : '';
  }
  const afterMarker = text.slice(marker.index + marker[0].length);
  const end = SPEAKER_END_RE.exec(afterMarker);
  const line = end ? afterMarker.slice(0, end.index) : afterMarker;
  // A serialized record leaves JSON punctuation around the value; it is not content.
  return line.replace(/\\?"[\s\S]*$/, '').trim();
}

/**
 * Order held material so substance answers the question and echoes never stand in for it.
 *
 * A conversation record whose operator line carries essentially the SAME content words as the
 * current question is circular — it is a recording of this question being asked, so it cannot
 * be evidence for its answer — and is dropped. Every other conversation record is kept but
 * ranked beneath substantive material. Ordering within each band is preserved, so an upstream
 * relevance score still decides among peers.
 */
export function rankHeldKnowledge<T extends HeldKnowledgeItem>(items: readonly T[], query: string, options: HeldKnowledgeRankOptions = {}): HeldKnowledgeRanking<T> {
  const queryTokens = contentTokens(query);
  const querySet = new Set(queryTokens);
  const minRelevance = Math.max(0, Math.min(1, Number(options.minRelevance ?? 0) || 0));
  // [WP5] The floor measures overlap with the question's TOPIC — its content words once the recall frame
  // ("what did we decide", "do you remember", "in my notes") is removed. A generic recall question
  // ("what do you remember", "what have I told you") has no topic, so nothing can be "irrelevant" to it:
  // the floor is skipped rather than dropping every held item and falsely answering "I hold nothing".
  const topicTokens = recallTopicTokens(query);
  const generic = topicTokens.length === 0;
  const applyFloor = minRelevance > 0 && !generic;

  const substantive: RankedHeldKnowledge<T>[] = [];
  const conversation: RankedHeldKnowledge<T>[] = [];
  let droppedCircular = 0;
  let droppedRawRecords = 0;
  let droppedIrrelevant = 0;

  for (const rawItem of items) {
    // [WP5] Raw palace JSON is never answer material: use its verbatim field, or drop it.
    const clean = unwrapPalaceRecord(String(rawItem.summary ?? ''));
    if (clean === null) { droppedRawRecords++; continue; }
    const item = clean === rawItem.summary ? rawItem : { ...rawItem, summary: clean } as T;
    const summary = clean;
    // [WP5] Relevance floor: a held item that shares too little with the question cannot answer it.
    if (applyFloor && relevanceOverlap(topicTokens, summary + ' ' + String(item.title ?? '')) < minRelevance) { droppedIrrelevant++; continue; }
    if (!isConversationRecord(summary)) {
      substantive.push({ item, kind: 'SUBSTANTIVE' });
      continue;
    }
    const askedTokens = contentTokens(operatorLineOf(summary));
    // Circular when the recorded question adds no content word the current question lacks.
    // With no content words on either side there is nothing to distinguish, so treat it as
    // circular rather than let an empty match masquerade as knowledge.
    const novel = askedTokens.filter((token) => !querySet.has(token));
    // A record of a contentless question ("Operator: what do you remember") carries nothing either,
    // so it is circular even when the current question is contentless too.
    const isCircular = novel.length === 0 && (queryTokens.length > 0 || askedTokens.length === 0);
    if (isCircular) { droppedCircular++; continue; }
    conversation.push({ item, kind: 'CONVERSATION_RECORD' });
  }

  let ranked = [...substantive, ...conversation];
  // [WP5] GENERIC RECALL → RECENCY. With no topic there is nothing to score relevance against, so the most
  // recently held items answer first (a stable sort: undated items keep their banded order after dated ones).
  if (generic) {
    ranked = ranked
      .map((entry, index) => ({ entry, index, at: heldAt(entry.item.at) }))
      .sort((a, b) => (b.at ?? -Infinity) - (a.at ?? -Infinity) || a.index - b.index)
      .map(({ entry }) => entry);
  }
  return {
    ranked,
    mode: generic ? 'generic_recency' : 'topical',
    substantiveCount: substantive.length,
    conversationCount: conversation.length,
    droppedCircular,
    droppedRawRecords,
    droppedIrrelevant,
  };
}

// ── [WP5] RECALL HYGIENE ─────────────────────────────────────────────────────────
//
// A corpus hit for a palace memory carries the WHOLE serialized record as its summary:
// `MEMPALACE_SOLOMON_ADAPTER project_memory {"schemaVersion":"solomon-mempalace-v1",…,"verbatim":"…"}`.
// That JSON was read aloud as an answer. Only the record's `verbatim` field is material; a record
// without one is dropped rather than surfaced.
const PALACE_RECORD_RE = /solomon-mempalace-v1|MEMPALACE_SOLOMON_ADAPTER/;
const VERBATIM_FIELD_RE = /"verbatim"\s*:\s*"((?:[^"\\]|\\.)*)"/;

/** The summary to use for a held item: unchanged, the palace record's verbatim text, or null (drop). */
export function unwrapPalaceRecord(summary: string): string | null {
  const text = String(summary ?? '');
  if (!PALACE_RECORD_RE.test(text) && !/"schemaVersion"\s*:/.test(text)) return text;
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start >= 0 && end > start) {
    try {
      const parsed = JSON.parse(text.slice(start, end + 1)) as { verbatim?: unknown };
      if (typeof parsed.verbatim === 'string' && parsed.verbatim.trim()) return parsed.verbatim.trim();
      return null;
    } catch { /* fall through to the field regex */ }
  }
  const field = VERBATIM_FIELD_RE.exec(text);
  if (field) {
    try {
      const value = JSON.parse(`"${field[1]}"`) as string;
      return value.trim() ? value.trim() : null;
    } catch { return null; }
  }
  return null;
}

/** Share of the question's content words that the held text carries (0 when the question has none). */
export function relevanceOverlap(queryTokens: readonly string[], text: string): number {
  const unique = [...new Set(queryTokens)];
  if (unique.length === 0) return 0;
  const itemTokens = new Set(contentTokens(text));
  return unique.filter((token) => itemTokens.has(token)).length / unique.length;
}

/** [WP5] The question's topic words: its content tokens once every recall-frame phrase and every PLACEMENT
 *  phrase (when/where the recall happened: "yesterday", "last week", "in the meeting", "on the call", "over the
 *  weekend") is removed. A context noun that is NOT a placement is the topic: "do you remember the meeting",
 *  "what do you recall about the call", "what did we decide about the weekend". */
export function recallTopicTokens(query: string): string[] {
  let text = String(query ?? '');
  for (const re of RECALL_RE) text = text.replace(new RegExp(re.source, re.flags.includes('g') ? re.flags : `${re.flags}g`), ' ');
  text = text.replace(PLACEMENT_RE, ' ').replace(RELATIVE_TIME_RE, ' ');
  return contentTokens(text).filter((token) => !RECALL_FRAME_WORDS.has(token));
}

/** Placement of the recall in a context: "in the meeting", "on our last call", "during the session",
 *  "over the weekend", "from yesterday's call". The context noun here says WHEN, not WHAT. */
const PLACEMENT_RE = /\b(?:in|on|at|during|from|over|after|before|since|throughout|across)\s+(?:(?:the|our|that|this|my|your|a|an|last|latest|first|previous|recent|earlier|yesterday'?s|today'?s|tonight'?s|monday'?s|tuesday'?s|wednesday'?s|thursday'?s|friday'?s|saturday'?s|sunday'?s|morning|afternoon|evening|weekly|daily|monday|tuesday|wednesday|thursday|friday|saturday|sunday)\s+)*(?:session|call|meeting|conversation|chat|weekend|week|month|morning|afternoon|evening|night|standup|sync)s?\b/gi;
/** "last weekend", "this week", "past few days": relative time, never the topic. */
const RELATIVE_TIME_RE = /\b(?:last|this|next|past|previous)\s+(?:weekend|week|month|year|night|time|session|call|meeting|conversation|chat)s?\b/gi;

function heldAt(value: HeldKnowledgeItem['at']): number | null {
  if (value === null || value === undefined || value === '') return null;
  const ms = typeof value === 'number' ? value : Date.parse(String(value));
  return Number.isFinite(ms) ? ms : null;
}

/** [WP5] True when a recall question has no topical content: answer it from the most recent held items. */
export function isGenericRecall(query: string): boolean {
  return recallTopicTokens(query).length === 0;
}

/** Frame vocabulary that can survive the phrase strip ("what have I decided", "anything you recall"). */
const RECALL_FRAME_WORDS = new Set([
  'decide', 'decided', 'agree', 'agreed', 'choose', 'chose', 'chosen', 'pick', 'picked', 'settle', 'settled',
  'conclude', 'concluded', 'recall', 'recalled', 'remembered', 'tell', 'hold', 'held', 'got', 'already',
  'notes', 'note', 'records', 'record', 'files', 'memory', 'knowledge', 'base', 'docs', 'documents', 'check',
  'again', 'else', 'stuff', 'things', 'everything', 'something', 'far', 'yet', 'discussed', 'talked',
  // [R5] Conversation-frame verbs in every form: "what did we talk about", "what did we discuss" have no topic.
  'talk', 'talks', 'talking', 'discuss', 'discusses', 'discussing', 'discussion', 'says', 'saying', 'mention',
  'mentions', 'mentioned', 'mentioning', 'tells', 'telling', 'speak', 'spoke', 'spoken', 'speaking', 'chat', 'chatted',
  'chatting', 'decides', 'deciding', 'decision', 'decisions', 'agreeing', 'choosing', 'picking', 'settling',
  'recalls', 'recalling', 'remembers', 'remembering', 'asked', 'ask', 'asking', 'last', 'time', 'times',
  // [R5] Temporal / recency words place the recall in time; they are not its topic. "what did we decide last
  // week" asks for everything held from then, so the floor must not drop every item for lacking "week".
  'today', 'yesterday', 'tonight', 'earlier', 'recently', 'recent', 'lately', 'before', 'ago', 'previously', 'previous',
  'past', 'next', 'week', 'weeks', 'month', 'months', 'year', 'years', 'day', 'days', 'morning', 'afternoon',
  'evening', 'night', 'hour', 'hours', 'minute', 'minutes', 'while', 'once', 'monday', 'tuesday', 'wednesday',
  'thursday', 'friday', 'saturday', 'sunday', 'chats', 'few', 'couple', 'several', 'other', 'some', 'ages',
  // [R7] 'session', 'call', 'meeting', 'conversation' and 'weekend' are NOT frame words: as a placement ("in the
  // meeting", "over the weekend") PLACEMENT_RE / RELATIVE_TIME_RE remove them; anywhere else they are the topic.
  // [R6] Topic-frame prepositions introduce the topic; they are not the topic.
  'regarding', 'concerning',
]);

/** The floor the live recall path applies (package spec WP5: relevance overlap >= 0.3). */
export const HELD_KNOWLEDGE_MIN_RELEVANCE = 0.3;

/** The subset of a governed-memory row the recency path reads (structurally a GovernedMemoryRecord). */
export interface RecentPalaceCandidate {
  memoryId: string;
  projectId: string;
  source: string;
  stale: boolean;
  updatedAt: string;
  content: unknown;
}

/**
 * [WP5] GENERIC RECALL → RECENCY: pick the most recently held palace items of ONE room. A generic recall
 * ("what do you remember") has no topic words for recallFromPalace's lexical query, so the caller lists the
 * room's governed memory (tenant-scoped at the storage layer) and this keeps EXACTLY recallFromPalace's
 * membrane: the room (projectId), adapter-sourced rows, a drawer in the room's allowed knowledge drawers
 * (an item filed in an excluded drawer is never surfaced), not stale, not past validUntil. Only the
 * ordering differs: the input order (most recently updated first) is kept. No drawers → nothing.
 */
export function selectRecentPalaceItems<T extends RecentPalaceCandidate>(
  memories: readonly T[],
  options: { room: string; drawers: readonly string[]; excludeMemoryIds?: Iterable<string>; limit?: number; now?: number },
): Array<{ memory: T; drawer: string; verbatim: string }> {
  const drawers = new Set(options.drawers.map(String));
  if (!drawers.size) return [];
  const exclude = new Set(options.excludeMemoryIds ?? []);
  const now = options.now ?? Date.now();
  const limit = Math.max(1, Math.min(20, Math.trunc(options.limit ?? 5)));
  const picked: Array<{ memory: T; drawer: string; verbatim: string }> = [];
  for (const memory of memories) {
    if (picked.length >= limit) break;
    if (memory.projectId !== options.room || memory.source !== 'MEMPALACE_SOLOMON_ADAPTER' || memory.stale || exclude.has(memory.memoryId)) continue;
    const content = memory.content && typeof memory.content === 'object' ? memory.content as Record<string, unknown> : {};
    const drawer = String(content.drawer ?? '');
    if (!drawers.has(drawer)) continue;
    const until = content.validUntil;
    if (until && !(Date.parse(String(until)) >= now)) continue;
    picked.push({ memory, drawer, verbatim: String(content.verbatim ?? '') });
  }
  return picked;
}
