// ── ENTITY RESOLUTION ────────────────────────────────────────────────────────────
//
// "What do you know about Valley Titans?" is a question about a NAMED THING. Solomon never
// asked what that thing is; it matched the string. "Valley Titans" tokenizes to valley +
// titans, `titans` matches the local classics shard (499 MB of Hesiod's Theogony), and a
// question about the operator's Mesa arena-football client was answered with:
//
//   "And blameless Cottus answered him again: 'Divine one, you speak that which we know
//    well...'"  (Cottus is a Hecatoncheires. Observed live, 2026-09-23.)
//
// This was never a web-retrieval failure, which is why it survived so long — it is Solomon's
// OWN corpus. And it is the trap a general-purpose knowledge base sets for itself: the broader
// the world knowledge, the more confidently it can answer a question about the operator's world
// with somebody else's.
//
// The rule that closes it is general and cheap: a source may answer a question about a named
// entity only if it mentions THE WHOLE NAME. Theogony contains "Titans"; it never contains
// "Valley Titans". No entity list, no model call, no network — a phrase test that holds for
// every vertical, which matters because Solomon is meant to complete goals in any of them, not
// just business.

import { isOpinionOrSuggestion } from '../intelligence/opinion-ask.js';

/** How the subject of a recall question was recognised. */
export interface EntitySubject {
  /** The NAME alone, e.g. "Valley Titans" — what a source must mention to be about this thing. */
  phrase: string;
  /** True when the phrase reads as a proper name rather than a common noun phrase. */
  named: boolean;
  /**
   * Category words the operator wrote alongside the name ("arena football team").
   *
   * These belong in the SEARCH and must never join the name-match requirement. Keeping them in
   * the name was a real defect: "tell me about the Valley Titans arena football team" demanded a
   * source containing that entire phrase verbatim, which nothing does, so supplying the very
   * qualifier that made the operator's own Google search work made Solomon's worse.
   */
  qualifiers: string[];
}

// "about X" / "on X" / "of X" carry the subject in every recall phrasing we accept.
const SUBJECT_RE = /\b(?:about|on|regarding|concerning|for)\s+(.{2,80})$/i;

// Trailing words that belong to the question, not the subject.
const TRAILING_NOISE_RE = /\b(?:please|now|again|for me|thanks?|ok|okay)\b[\s.?!]*$/i;

const LOWER_CONNECTORS = new Set(['of', 'the', 'and', 'for', 'de', 'la', 'el', 'del', 'von', 'van']);

/**
 * Pull the subject of a recall question, or null when there is no clear one.
 * Deterministic and punctuation-tolerant; it never guesses a subject that is not written.
 */
export function extractEntitySubject(transcript: string): EntitySubject | null {
  const text = String(transcript ?? '').trim().replace(/[?!.]+$/, '');
  if (!text) return null;
  // "a good name FOR a golden retriever puppy" is a suggestion ask, not a question ABOUT a named thing:
  // no entity narrowing of the search, no whole-name guard (which refused every page on dog names).
  if (isOpinionOrSuggestion(text)) return null;
  const match = SUBJECT_RE.exec(text);
  if (!match) return null;
  const raw = match[1].replace(TRAILING_NOISE_RE, '').replace(/[,;:]+$/, '').trim();
  if (raw.length < 2) return null;
  // "…would it run ON MY 8GB M3" is the operator's own thing, not a public entity: no web source names
  // it, so narrowing the search to it and requiring sources to mention it refused the whole question
  // (sbench sb-muhdegce-uyh0: a Qwen model question answered nothing about Qwen). A possessive phrase
  // is operator context — leave the question unnarrowed rather than pick it as the subject.
  if (/^(?:my|our|your)\b/i.test(raw)) return null;
  // The preposition must introduce a NOUN PHRASE. "…for solomon — would it run on my 8GB M3" matched
  // from the leftmost "for" and swallowed a whole clause; a dash break or an auxiliary+pronoun question
  // clause ("would it", "is this", "can we") inside the candidate means it is not a subject.
  if (/\s[—–]\s|\s-\s/.test(raw) || /\b(?:would|could|should|will|can|does|do|did|is|are|was|were)\s+(?:it|this|that|they|i|we|you|he|she)\b/i.test(raw)) return null;
  const { name, qualifiers } = splitNameFromQualifiers(raw);
  if (name.length < 2) return null;
  return { phrase: name, named: looksLikeNamedEntity(name), qualifiers };
}

/** Category words that genuinely narrow an entity search when the operator supplied one. */
const TYPE_HINT_RE = /\b(?:football|basketball|baseball|soccer|hockey|lacrosse|rugby|arena|team|club|league|restaurant|cafe|bar|bakery|taqueria|salon|barber|clinic|dental|law|firm|agency|studio|church|school|academy|gym|brewery|winery|hotel|motel|dealership|nonprofit|charity|band|festival|syndrome|disease|protein|gene|species|statute|case|company|inc|llc)\b/gi;

// Category words describe WHAT KIND of thing something is; they are not part of its name. A
// leading article is not either. Splitting them off is what lets the qualifier reach the search
// while the name-match requirement stays on the name.
const LEADING_ARTICLE_RE = /^(?:the|a|an|my|our|their)\s+/i;

/**
 * Separate "the Valley Titans arena football team" into the name and its category words.
 *
 * CAPITALISATION decides. A proper name may legitimately END in category words — "Arena Football
 * League", "Mayo Clinic", "Phoenix Suns Basketball Club" — so peeling every trailing type word
 * turned "the Arena Football League" into the name "Arena". When the operator has capitalised,
 * that is them telling us where the name stops, and it is respected.
 *
 * A wholly lowercase phrase is a spoken transcript with no such signal, so there the type words
 * are peeled — but never past a two-word remainder, because a one-word name is usually the
 * peeler having gone too far.
 */
export function splitNameFromQualifiers(raw: string): { name: string; qualifiers: string[] } {
  const stripped = String(raw ?? '').replace(LEADING_ARTICLE_RE, '').trim();
  const words = stripped.split(/\s+/).filter(Boolean);
  const hasCapitals = /[A-Z]/.test(stripped);
  const minimumName = hasCapitals ? 1 : 2;
  const isTypeWord = (word: string): boolean =>
    new RegExp(`^(?:${TYPE_HINT_RE.source.replace(/\\b|\(\?:|\)/g, '')})$`, 'i').test(word);

  const qualifiers: string[] = [];
  while (words.length > minimumName) {
    const last = words[words.length - 1];
    if (!isTypeWord(last)) break;
    // With capitals present, a CAPITALISED trailing type word is part of the name, not a category.
    if (hasCapitals && /^[A-Z]/.test(last)) break;
    qualifiers.unshift(words.pop()!.toLowerCase());
  }
  return { name: words.join(' '), qualifiers };
}

/**
 * Does this phrase read as a proper name?
 *
 * Capitalisation is the signal the operator actually supplies when they type, and a named
 * entity is the case where a partial-token match is dangerous. A lowercase phrase ("my quality
 * bar") is a common noun phrase, and the ordinary lexical lane is appropriate for it. Spoken
 * input arrives without reliable capitalisation, so a multi-word phrase with no stop words also
 * qualifies — that keeps "valley titans" from a transcript working.
 */
export function looksLikeNamedEntity(phrase: string): boolean {
  const words = String(phrase ?? '').trim().split(/\s+/).filter(Boolean);
  if (!words.length || words.length > 6) return false;

  const contentWords = words.filter((word) => !LOWER_CONNECTORS.has(word.toLowerCase()));
  if (!contentWords.length) return false;

  const capitalised = contentWords.filter((word) => /^[A-Z][a-zA-Z'’-]*$/.test(word));
  if (capitalised.length === contentWords.length) return true;

  // Spoken input loses capitalisation: two or more content words, none of them a generic
  // possessive/qualifier, still reads as a name.
  const generic = new Set(['my', 'our', 'your', 'their', 'his', 'her', 'its', 'this', 'that', 'these', 'those']);
  if (contentWords.length >= 2 && !contentWords.some((word) => generic.has(word.toLowerCase()))) return true;

  return false;
}

/** Normalise for phrase comparison: fold case, punctuation and whitespace, keep word order. */
function normalizePhrase(text: string): string {
  return String(text ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Does this text mention the whole entity name?
 *
 * The WHOLE name, in order — this is the test that separates a source about the operator's
 * client from a source that merely shares one word with it. Hesiod has "titans"; it does not
 * have "valley titans".
 */
export function mentionsEntity(text: string, phrase: string): boolean {
  const needle = normalizePhrase(phrase);
  if (!needle) return false;
  const haystack = normalizePhrase(text);
  if (!haystack) return false;
  // Word-boundary containment, so "valley titans" does not match inside "valleytitansville".
  return new RegExp(`(?:^|\\s)${needle.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?:\\s|$)`).test(haystack);
}

export interface EntityFilterable {
  title: string;
  summary: string;
}

export interface EntityFilterResult<T extends EntityFilterable> {
  /** Sources that genuinely mention the entity. */
  kept: T[];
  /** Sources dropped because they matched only part of the name. */
  droppedPartialMatch: T[];
  /** The entity the filter was applied for, for the feed line. */
  entity: string;
}

/**
 * Keep only the sources that actually mention the named entity.
 *
 * Applied ONLY when the subject reads as a name — a common noun phrase keeps the ordinary
 * lexical behaviour, because requiring a whole-phrase match there would throw away legitimate
 * partial relevance. Dropping is reported rather than silent: "0 of 5 sources actually
 * mentioned Valley Titans" is a true and useful thing for the operator to see, and it is the
 * difference between an honest gap and a confident answer about Greek mythology.
 */
export function filterSourcesForEntity<T extends EntityFilterable>(sources: readonly T[], subject: EntitySubject): EntityFilterResult<T> {
  if (!subject.named) return { kept: [...sources], droppedPartialMatch: [], entity: subject.phrase };
  const kept: T[] = [];
  const dropped: T[] = [];
  for (const source of sources) {
    const text = `${source.title ?? ''} ${source.summary ?? ''}`;
    if (mentionsEntity(text, subject.phrase)) kept.push(source);
    else dropped.push(source);
  }
  return { kept, droppedPartialMatch: dropped, entity: subject.phrase };
}

// ── SAME NAME, DIFFERENT THINGS ──────────────────────────────────────────────────
//
// Once mythology stopped answering, what came back was the right CLASS and the wrong
// INSTANCE: "Blue Valley Titans Lacrosse... established in 2010 as the Mid Valley Titans"
// — real organisations that genuinely carry the name, none of them the operator's Mesa
// arena-football client.
//
// Picking one by location would be a guess dressed as an answer, and a confident wrong
// instance is the failure this whole thread has been about. So when the name resolves to more
// than one real thing, Solomon does not choose: it shows the candidates, HOLDS them, and asks.
// That is the same propose-then-confirm shape the rest of the runtime already uses for
// anything it must not decide alone.
//
// Location RANKS the options — the operator's own region first, because that is the most
// likely one — but never selects. Once they pick, the binding is theirs and can be remembered,
// so the question is asked once rather than every time.

export interface EntityCandidate {
  /** What to show the operator, e.g. "Blue Valley Titans Lacrosse". */
  label: string;
  /**
   * A stable id for this candidate — the host (or title) of the source that best describes it.
   * Only an id: the host is never what makes two candidates different things.
   */
  key: string;
  /** A short line that tells this candidate apart from its namesakes. */
  distinguisher: string;
  /** True when this candidate's material mentions the operator's own region. */
  nearOperator: boolean;
  /** How many sources backed this candidate. */
  sourceCount: number;
}

export interface CandidateSource {
  title: string;
  url?: string;
  relevantPassage?: string;
}

function hostOf(url: string | undefined): string {
  try { return new URL(String(url ?? '')).hostname.replace(/^www\./, ''); } catch { return ''; }
}

/** Region tokens worth matching on: "Phoenix, Arizona" -> ["phoenix","arizona"]. */
function regionTokens(regionLabel: string | null | undefined): string[] {
  return normalizePhrase(regionLabel ?? '').split(' ').filter((token) => token.length > 3);
}

// ── WHAT A SOURCE SAYS THE THING IS ──────────────────────────────────────────────
//
// Candidates used to be one per HOST, on the theory that two pages on one domain are one
// organisation. The converse does not hold, and it is the converse that bit: "what's the latest
// on the Phoenix Suns?" read a Valley Metro rail page, a Moovit directions page and a Ticketmaster
// listing — three sites, one team — and Solomon announced "3 different things called Phoenix
// Suns" and asked which (observed live, 2026-10-03). Different websites writing about one entity
// are not different entities, and one site (a directory) can list two namesakes.
//
// So identity is read from what each source SAYS the named thing is, and two sources are only
// different things when that evidence CONFLICTS. Absence of a signal is never a conflict: a
// ticket page that just mentions the name agrees with everything. The signals, all general:
//
//   • the NAME FORM — "Blue Valley Titans" and "Central Valley Titans" are longer proper names
//     that contain "Valley Titans", and are not it. In English the head of a name comes last, so
//     a capitalised word BEFORE the name makes a different name, while a word after it ("Phoenix
//     Suns Arena", "…Basketball Club") names something of, or about, the same thing.
//   • the KIND — what the source says it is: "…Titans Lacrosse", "are an arena football team".
//     Lacrosse and football are different things; a description that names no kind conflicts
//     with nothing.
//   • the PLACE it is described as being in — "a club in Overland Park, Kansas", "based in Mesa,
//     Arizona". Only a description counts; a game "in Denver" is an event, not where a team is.

/** A place a source DESCRIBES the entity as being in: "Mesa, Arizona" -> mesa / arizona. */
interface DescribedPlace { locality: string; region: string }

interface SourceIdentity {
  /** The name forms used: '' for the bare name, else the distinguishing prefix ("blue"). */
  forms: Set<string>;
  /** Kind words the source says the entity is ("lacrosse", "basketball"). */
  kinds: Set<string>;
  places: DescribedPlace[];
}

// Words that precede a name without being part of it. A capitalised word in front of the name
// extends it into a different name only when it is not one of these ("the", "at", "Buy", "Watch").
const NAME_PREFIX_STOP = new Set([
  'the', 'a', 'an', 'and', 'or', 'of', 'for', 'to', 'at', 'in', 'on', 'by', 'with', 'from', 'vs', 'v',
  'versus', 'via', 'as', 'about', 'into', 'over', 'under', 'after', 'before', 'against', 'between',
  'near', 'than', 'this', 'that', 'these', 'those', 'my', 'our', 'your', 'their', 'his', 'her', 'its',
  'how', 'what', 'when', 'where', 'why', 'who', 'which', 'is', 'are', 'was', 'were', 'be', 'if',
  'buy', 'get', 'watch', 'see', 'shop', 'find', 'book', 'visit', 'meet', 'join', 'follow', 'catch',
  'support', 'discover', 'explore', 'order', 'stream', 'read', 'view', 'learn', 'welcome', 'go', 'all',
  'official', 'latest', 'top', 'best', 'every', 'more', 'inside', 'home', 'today', 'tonight', 'live',
  'preseason', 'postseason', 'playoff', 'playoffs', 'tickets', 'news',
]);

// Type words that say an entity is an organisation or venue without saying WHICH kind of thing it
// is. "Phoenix Suns Arena" and "…are a team" carry no identity; "…Lacrosse" does.
const NON_IDENTITY_TYPE_WORDS = new Set(['arena', 'team', 'club', 'league', 'firm', 'company', 'inc', 'llc', 'case']);
const TYPE_WORDS = TYPE_HINT_RE.source.replace(/\\b|\(\?:|\)/g, '').split('|');
const TYPE_WORD_SET = new Set(TYPE_WORDS);
const KIND_WORDS = new Set(TYPE_WORDS.filter((word) => !NON_IDENTITY_TYPE_WORDS.has(word)));

// Where a description of the entity stops and its circumstances begin ("a club | in Kansas").
const DESCRIPTION_STOP = new Set(['in', 'at', 'of', 'that', 'which', 'who', 'based', 'located', 'with', 'from',
  'for', 'since', 'and', 'by', 'on', 'headquartered', 'founded', 'playing', 'serving', 'near']);

// A sentence or title segment boundary: what came before it says nothing about the name after it.
const CLAUSE_BREAK_RE = /[.!?:;|()[\]"“”]|\s[-–—]\s/;
const SENTENCE_END_RE = /[.!?;|](?:\s|$)|\s[-–—]\s/;

const PLACE = String.raw`([A-Z][\w'’.-]*(?:\s+[A-Z][\w'’.-]*){0,3})(?:,\s*([A-Z][\w'’.-]*(?:\s+[A-Z][\w'’.-]*){0,2}))?`;
const PLACE_DESCRIPTION_RE = new RegExp(
  String.raw`\b(?:(?:based|located|headquartered|situated)\s+(?:in|out\s+of)|(?:is|are|was|were)\s+(?:an?|the)\s+[^.!?;]{0,60}?\s+in)\s+(?:the\s+)?${PLACE}`);
const COPULA_DESCRIPTION_RE = /^(?:\s+[A-Z][\w'’&-]*)*\s*,?\s+(?:is|are|was|were)\s+(?:(?:an?|the|one\s+of\s+the)\s+)?([^.!?;:,]{1,80})/;

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Every place the name is written in this text, case-insensitively and punctuation-tolerant. */
function nameOccurrences(text: string, phrase: string): Array<{ start: number; end: number }> {
  const words = normalizePhrase(phrase).split(' ').filter(Boolean);
  if (!words.length) return [];
  const pattern = new RegExp(`(?<![a-z0-9])${words.map(escapeRegExp).join('[^a-z0-9]+')}(?![a-z0-9])`, 'gi');
  return [...text.matchAll(pattern)].map((match) => ({ start: match.index ?? 0, end: (match.index ?? 0) + match[0].length }));
}

/**
 * The capitalised words written directly in front of the name, and whether that capitalisation
 * means anything. Mid-sentence after a lowercase word ("as the Mid Valley Titans") it does; at
 * the start of a sentence or a Title Case segment ("Watch Phoenix Suns…") it may not.
 */
function prefixBefore(before: string): { prefix: string; informative: boolean } {
  if (!/\s$/.test(before)) return { prefix: '', informative: false };
  const words = (before.split(CLAUSE_BREAK_RE).pop() ?? '').trim().split(/\s+/).filter(Boolean);
  const run: string[] = [];
  let index = words.length - 1;
  while (index >= 0 && run.length < 3) {
    const word = words[index];
    if (!/^[A-Z][A-Za-z0-9&'’-]*$/.test(word) || NAME_PREFIX_STOP.has(word.toLowerCase()) || /['’]s$/i.test(word)) break;
    run.unshift(word);
    index -= 1;
  }
  const preceding = index >= 0 ? words[index] : '';
  return { prefix: normalizePhrase(run.join(' ')), informative: run.length > 0 && /^[a-z]/.test(preceding) };
}

/** Kind words written directly after the name ("…Titans Lacrosse", "…Suns basketball team"). */
function kindsAfter(after: string): string[] {
  const tokens = after.trim().split(/\s+/).filter(Boolean);
  const run: string[] = [];
  let punctuated = false;
  let index = 0;
  for (; index < tokens.length && run.length < 3; index += 1) {
    const word = tokens[index].replace(/[,.;:!?)'’"]+$/, '').toLowerCase();
    if (!TYPE_WORD_SET.has(word)) break;
    run.push(word);
    if (word !== tokens[index].toLowerCase()) { punctuated = true; index += 1; break; }
  }
  if (!run.length) return [];
  // "Phoenix Suns bar crawl": the kind word modifies the noun after it, so it is not a kind.
  const next = tokens[index] ?? '';
  const last = run[run.length - 1];
  if (!punctuated && KIND_WORDS.has(last) && /^[a-z]/.test(next) && !NAME_PREFIX_STOP.has(next.toLowerCase())) return [];
  return run.filter((word) => KIND_WORDS.has(word));
}

/** Kind words from a description of the name: "are an arena football team based in…". */
function kindsDescribed(after: string): string[] {
  const match = COPULA_DESCRIPTION_RE.exec(after);
  if (!match) return [];
  const described: string[] = [];
  for (const word of normalizePhrase(match[1]).split(' ')) {
    if (DESCRIPTION_STOP.has(word)) break;
    described.push(word);
  }
  return described.filter((word) => KIND_WORDS.has(word));
}

function placeDescribed(after: string): DescribedPlace | null {
  const match = PLACE_DESCRIPTION_RE.exec(after);
  if (!match) return null;
  const locality = normalizePhrase(match[1]);
  return locality ? { locality, region: normalizePhrase(match[2] ?? '') } : null;
}

/** Read what one source says the named thing is. */
function identityOf(source: CandidateSource, subject: EntitySubject): SourceIdentity {
  const prefixes = new Map<string, { count: number; informative: boolean }>();
  const kinds = new Set<string>();
  const places: DescribedPlace[] = [];
  let bare = false;

  for (const text of [String(source.title ?? ''), String(source.relevantPassage ?? '')]) {
    for (const { start, end } of nameOccurrences(text, subject.phrase)) {
      const { prefix, informative } = prefixBefore(text.slice(0, start));
      if (prefix) {
        const seen = prefixes.get(prefix) ?? { count: 0, informative: false };
        prefixes.set(prefix, { count: seen.count + 1, informative: seen.informative || informative });
      } else {
        bare = true;
      }
      const after = text.slice(end).split(SENTENCE_END_RE)[0] ?? '';
      for (const kind of [...kindsAfter(after), ...kindsDescribed(after)]) kinds.add(kind);
      const place = placeDescribed(after);
      if (place) places.push(place);
    }
  }

  // A prefix is a different NAME only when the source stands behind it: written where
  // capitalisation is meaningful, or used more than once. A lone Title Case word is not.
  const forms = new Set<string>();
  for (const [prefix, evidence] of prefixes) {
    if (evidence.informative || evidence.count >= 2) forms.add(prefix);
    else bare = true;
  }
  if (bare || forms.size === 0) forms.add('');
  return { forms, kinds, places };
}

function placesAgree(a: DescribedPlace, b: DescribedPlace): boolean {
  return a.locality === b.locality || a.locality === b.region || b.locality === a.region;
}

/** Two sources are different things only when what they say about the entity CONFLICTS. */
function identitiesConflict(a: SourceIdentity, b: SourceIdentity): boolean {
  if (![...a.forms].some((form) => b.forms.has(form))) return true;
  if (a.kinds.size && b.kinds.size && ![...a.kinds].some((kind) => b.kinds.has(kind))) return true;
  if (a.places.length && b.places.length && !a.places.some((place) => b.places.some((other) => placesAgree(place, other)))) return true;
  return false;
}

/** How much a source says about what the entity is — the best-described sources seed clusters. */
function identityEvidence(identity: SourceIdentity): number {
  return Number(!identity.forms.has('')) + Number(identity.kinds.size > 0) + Number(identity.places.length > 0);
}

/**
 * Cluster sources that name the entity into the DISTINCT things they are about.
 *
 * Grouped by what each source says the thing IS — its name form, its kind, the place it is
 * described in — never by which website said it. A source joins the first cluster none of whose
 * members it contradicts, so a page that only mentions the name agrees with the thing the rest
 * describe. Ordered so the operator's own region comes first — a ranking hint, never a selection.
 */
export function groupEntityCandidates(
  sources: readonly CandidateSource[],
  subject: EntitySubject,
  regionLabel?: string | null,
): EntityCandidate[] {
  const region = regionTokens(regionLabel);
  const read = sources.map((source, order) => ({ source, order, identity: identityOf(source, subject) }));
  const clusters: Array<{ members: typeof read; firstOrder: number }> = [];

  // Best-described sources first, so clusters form around what the sources actually say.
  const seeded = [...read].sort((a, b) => identityEvidence(b.identity) - identityEvidence(a.identity) || a.order - b.order);
  for (const entry of seeded) {
    const home = clusters.find((cluster) => cluster.members.every((member) => !identitiesConflict(member.identity, entry.identity)));
    if (home) { home.members.push(entry); home.firstOrder = Math.min(home.firstOrder, entry.order); continue; }
    clusters.push({ members: [entry], firstOrder: entry.order });
  }

  const usedKeys = new Set<string>();
  const candidates: EntityCandidate[] = clusters.sort((a, b) => a.firstOrder - b.firstOrder).map((cluster) => {
    const lead = cluster.members[0].source;
    const host = hostOf(lead.url);
    const base = host || normalizePhrase(lead.title).slice(0, 40) || 'unknown';
    let key = base;
    // One site can carry two namesakes (a directory), so the id is made unique, not merged.
    for (let n = 2; usedKeys.has(key); n += 1) key = `${base}#${n}`;
    usedKeys.add(key);
    const blob = cluster.members.map(({ source }) => `${source.title ?? ''} ${source.relevantPassage ?? ''}`).join(' ');
    const normalized = normalizePhrase(blob);
    const nearOperator = region.length > 0 && region.some((token) => normalized.includes(token));
    // The distinguisher is the first sentence that is not merely the name again.
    const sentence = String(blob).split(/(?<=[.!?])\s+/)
      .map((part) => part.trim())
      .find((part) => part.length > 20 && normalizePhrase(part) !== normalizePhrase(subject.phrase));
    return {
      key,
      label: String(lead.title || host || subject.phrase).trim().slice(0, 120),
      distinguisher: (sentence ?? key).slice(0, 160),
      nearOperator,
      sourceCount: cluster.members.length,
    };
  });

  // Operator's region first, then better-evidenced candidates. Ranking only.
  return candidates.sort((a, b) =>
    Number(b.nearOperator) - Number(a.nearOperator) || b.sourceCount - a.sourceCount);
}

/** The spoken question that shows the candidates and asks which one. */
export function composeEntityChoiceQuestion(subject: EntitySubject, candidates: readonly EntityCandidate[]): string {
  const lines = candidates.slice(0, 5).map((candidate, index) =>
    `${index + 1}. ${candidate.label}${candidate.nearOperator ? ' (near you)' : ''} — ${candidate.distinguisher}`);
  return `I found ${candidates.length} different things called ${subject.phrase}. I am not going to guess which one you mean:\n${lines.join('\n')}\nWhich one? Say the number, or a word that tells them apart, and I will remember it.`;
}

/**
 * Resolve the operator's reply to one of the held candidates, or null when it is not a choice.
 * Accepts an ordinal ("2", "the second one") or any distinguishing word from a candidate.
 */
export function resolveEntityChoice(candidates: readonly EntityCandidate[], reply: string): EntityCandidate | null {
  const text = String(reply ?? '').trim();
  if (!text || !candidates.length) return null;

  // TRUE ordinals always count. Bare number-words ("one", "two") only count when the reply is
  // essentially just that number — "the kansas lacrosse ONE" is not a vote for option 1, and
  // reading it as one binds the wrong candidate, which is the exact error this feature exists
  // to prevent.
  const ordinalWords: Record<string, number> = { first: 1, second: 2, third: 3, fourth: 4, fifth: 5 };
  const bareNumberWords: Record<string, number> = { one: 1, two: 2, three: 3, four: 4, five: 5 };
  const wordCount = text.split(/\s+/).filter(Boolean).length;
  const digit = /(?:^|\b)(\d)(?:\b|$)/.exec(text);
  const ordinalWord = Object.keys(ordinalWords).find((key) => new RegExp(`\\b${key}\\b`, 'i').test(text));
  const bareWord = wordCount <= 2
    ? Object.keys(bareNumberWords).find((key) => new RegExp(`\\b${key}\\b`, 'i').test(text))
    : undefined;
  const index = digit ? Number(digit[1])
    : ordinalWord ? ordinalWords[ordinalWord]
    : bareWord ? bareNumberWords[bareWord]
    : 0;
  if (index >= 1 && index <= candidates.length) return candidates[index - 1];

  // Otherwise match a distinguishing token the operator used against exactly one candidate.
  const replyTokens = normalizePhrase(text).split(' ').filter((token) => token.length > 3);
  if (!replyTokens.length) return null;
  const scored = candidates.map((candidate) => {
    const blob = normalizePhrase(`${candidate.label} ${candidate.distinguisher} ${candidate.key}`);
    return { candidate, hits: replyTokens.filter((token) => blob.includes(token)).length };
  }).filter((entry) => entry.hits > 0).sort((a, b) => b.hits - a.hits);
  if (!scored.length) return null;
  // Ambiguous when the top two tie — asking again beats binding the wrong one.
  if (scored.length > 1 && scored[0].hits === scored[1].hits) return null;
  return scored[0].candidate;
}

// ── HOLDING THE CANDIDATES ───────────────────────────────────────────────────────
//
// The options are useless if they evaporate before the operator answers, so they are held
// against the conversation until the reply comes. Short-lived by design: a choice is a reply,
// not a standing order, and a stale list is worse than asking again.

interface HeldCandidates { subject: EntitySubject; candidates: EntityCandidate[]; expiresAt: number }
const heldCandidates = new Map<string, HeldCandidates>();
const HOLD_TTL_MS = 15 * 60 * 1000;
let holdClock: () => number = () => Date.now();

export function __setEntityHoldClock(fn: () => number): void { holdClock = fn; }
export function __resetEntityHolds(): void { heldCandidates.clear(); holdClock = () => Date.now(); }

/** Hold the candidate list for this conversation until the operator picks one. */
export function holdEntityCandidates(conversationId: string, subject: EntitySubject, candidates: readonly EntityCandidate[]): void {
  const id = String(conversationId ?? '').trim();
  if (!id || !candidates.length) return;
  heldCandidates.set(id, { subject, candidates: [...candidates], expiresAt: holdClock() + HOLD_TTL_MS });
}

/** The candidates still on hold for this conversation, or null. */
export function peekEntityCandidates(conversationId: string): HeldCandidates | null {
  const held = heldCandidates.get(String(conversationId ?? '').trim());
  if (!held) return null;
  if (holdClock() > held.expiresAt) { heldCandidates.delete(String(conversationId ?? '').trim()); return null; }
  return held;
}

/** Consume the hold once the operator has chosen. */
export function clearEntityCandidates(conversationId: string): void {
  heldCandidates.delete(String(conversationId ?? '').trim());
}

/**
 * Apply the operator's reply to a held list. Returns the chosen candidate, or null when the
 * reply is not a choice — in which case the hold STAYS, because an unrelated remark must not
 * silently discard the question Solomon asked.
 */
export function applyEntityChoice(conversationId: string, reply: string): { subject: EntitySubject; chosen: EntityCandidate } | null {
  const held = peekEntityCandidates(conversationId);
  if (!held) return null;
  const chosen = resolveEntityChoice(held.candidates, reply);
  if (!chosen) return null;
  clearEntityCandidates(conversationId);
  return { subject: held.subject, chosen };
}

// ── ASKING THE SEARCH A BETTER QUESTION ──────────────────────────────────────────
//
// The operator searched "valley titans arena football" and the right team was the first
// result: a Facebook post naming the Mesa area, then ABC15 Arizona. Solomon searched the
// SENTENCE it was asked — "what do you know about Valley Titans" — with no category and no
// location, and surfaced namesakes in Kansas and California.
//
// Two things were wrong and neither was the retrieval engine:
//
//   1. It searched the QUESTION, not the THING. "what do you know about" contributes nothing
//      to finding an organisation and dilutes the terms that do.
//   2. It never used what it already knew. The turn resolves the operator's region on every
//      request (getActiveLocationContext) and no part of that reached the query, while Google
//      quietly applied the same signal and got the answer immediately.
//
// So an entity question is searched as the entity, plus the qualifiers Solomon can actually
// justify. Nothing is invented: a type term is used only when the operator WROTE it, and the
// region only when the runtime actually holds one. Whatever is added is reported, because a
// search Solomon widened on the operator's behalf is a thing they are entitled to see.

export interface EnrichedEntityQuery {
  /** The query actually sent to the search lane. */
  query: string;
  /** The query that would have been sent before enrichment. */
  original: string;
  /** Terms added, for the disclosure line. Empty when nothing could be justified. */
  added: string[];
  /** True when the sentence was reduced to the entity itself. */
  focusedOnEntity: boolean;
}

/**
 * Turn a question about a named thing into a query that can actually find it.
 *
 * Reduces the sentence to the entity, then appends only qualifiers with a real basis: category
 * words the operator themselves used, and the operator's region when the runtime holds one.
 * A non-named subject is left completely alone — a research question is already phrased the way
 * it should be searched, and rewriting it would be meddling.
 */
export function enrichEntityQuery(
  originalQuery: string,
  subject: EntitySubject | null,
  options: { regionLabel?: string | null; transcript?: string } = {},
): EnrichedEntityQuery {
  const original = String(originalQuery ?? '').trim();
  if (!subject?.named) return { query: original, original, added: [], focusedOnEntity: false };

  const terms: string[] = [subject.phrase];
  const added: string[] = [];
  const seen = new Set(normalizePhrase(subject.phrase).split(' '));

  // A category term only counts when the operator wrote it — in the question itself or the
  // wider transcript. Solomon does not get to decide what kind of thing this is.
  // Qualifiers the SPLITTER already separated from the name come first — they are the operator's
  // own category words, in their own order. The wider transcript is then scanned for any the
  // subject phrase did not carry.
  const haystack = `${options.transcript ?? ''} ${original}`;
  const fromTranscript = (haystack.match(TYPE_HINT_RE) ?? []).map((hit) => hit.toLowerCase());
  const typeHits = [...new Set([...(subject.qualifiers ?? []), ...fromTranscript])]
    .filter((hit) => !seen.has(hit))
    .slice(0, 3);
  for (const hit of typeHits) { terms.push(hit); added.push(hit); seen.add(hit); }

  // The region the runtime actually holds. Google applied this signal silently; Solomon says so.
  const region = String(options.regionLabel ?? '').trim();
  if (region) {
    const regionWords = normalizePhrase(region).split(' ').filter((word) => word.length > 2 && !seen.has(word));
    if (regionWords.length) { terms.push(region); added.push(region); }
  }

  return { query: terms.join(' ').replace(/\s+/g, ' ').trim(), original, added, focusedOnEntity: true };
}
