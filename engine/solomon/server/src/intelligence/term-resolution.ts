// TERM RESOLUTION — working out what someone actually meant, by reading three
// sources against each other instead of trusting any one of them.
//
// A slang dictionary on its own does not solve slang. "That party was sick" needs
// the dictionary sense (ill), the slang sense (excellent), and the knowledge that
// one of them inverts the meaning of the sentence — and then it needs a decision,
// because I have to act on one reading.
//
// So this reads in tandem:
//
//   DICTIONARY    the literal sense — what the word means on its own
//   ENCYCLOPEDIA  the referent — is this a person, a place, a thing, a meme
//   SLANG         the register sense — what it means in use, right now
//
// The layers disagreeing is the useful part, not a problem to be smoothed over.
// A word with a dictionary sense and NO slang sense is unambiguous. A word with
// both, pointing opposite ways, is the one that will make Solomon act wrongly if
// it guesses — and that case is detected and reported rather than silently
// resolved.
//
// ── WHY POLARITY IS TRACKED SEPARATELY FROM MEANING ──────────────────────────
//
// Most slang senses are mild: an unusual word for an ordinary thing. A few INVERT
// the sentence — sick, wicked, filthy, insane, mad, nasty, bad. Those are the ones
// that matter operationally, because reading "that supplier is sick" as an illness
// report rather than praise does not produce a slightly-off answer, it produces
// the opposite answer.
//
// So a conflict between layers is not scored down to a middling confidence and
// waved through. It is flagged, and where the reading would flip, Solomon should
// ask rather than assume — the elicitation surface already exists for exactly that.
//
// ── AND WHAT IS NOT HERE STAYS RESOLVABLE ────────────────────────────────────
//
// Nothing pre-loads every slang term, and nothing could: the vocabulary moves
// faster than any dump. A term that resolves in none of the layers is returned
// UNRESOLVED with the lookup already formed, so the caller can put it through the
// governed lookup and cache the answer back into the corpus — where it is verified
// once, like every other document. Slang that arrives after the download still
// lands.

export type SenseLayer = 'DICTIONARY' | 'ENCYCLOPEDIA' | 'SLANG';

export interface Sense {
  layer: SenseLayer;
  term: string;
  /** The definition, as the source words it. */
  gloss: string;
  /** Where it came from, so a reading can be argued with. */
  source: string;
  /** Register labels the source carried — "informal", "vulgar", "dated". */
  labels?: string[];
}

export interface TermResolution {
  term: string;
  /** The reading Solomon should act on, or null when nothing resolved. */
  chosen: Sense | null;
  /** The readings it did not take, kept so the choice is inspectable. */
  alternatives: Sense[];
  /** Why this reading won, in plain words. */
  reasoning: string;
  /**
   * TRUE when the layers point opposite ways and picking wrong would invert the
   * sentence. Solomon should ASK rather than assume.
   */
  polarityConflict: boolean;
  unresolved: boolean;
  /** Formed for the caller when nothing local resolved it. */
  lookupQuery?: string;
}

/**
 * Slang senses that INVERT rather than decorate.
 *
 * Deliberately a short, specific list rather than a sentiment model. These are
 * the words where the slang reading is the opposite of the literal one, and the
 * cost of being wrong is an answer that means the reverse of what was said. A
 * broader heuristic here would flag half the language and the warning would stop
 * meaning anything.
 */
const POLARITY_INVERTING = new Set([
  'sick', 'wicked', 'filthy', 'insane', 'mad', 'nasty', 'bad', 'ill', 'dope',
  'stupid', 'ridiculous', 'silly', 'deadly', 'brutal', 'savage', 'killer',
  'cooked', 'cracked', 'unhinged', 'feral', 'gross',
]);

/**
 * Frames that mark an evaluative, informal reading.
 *
 * Matched against the sentence around the term rather than the term itself,
 * because the word is identical in both readings — the frame is the only thing
 * that distinguishes "that party was sick" from "the chef was sick".
 */
const EVALUATIVE_FRAME =
  /\b(?:so|that|this|was|is|were|are|absolutely|actually|straight|dead|lowkey|highkey|kinda|pretty|real|hella|mad|proper)\s+\w*$|\b(?:af|as hell|as fuck|ngl|no cap|fr|deadass|on god)\b/i;

/** Markers that the speaker is in an informal register generally. */
const INFORMAL_REGISTER =
  /\b(?:gonna|wanna|gotta|ain'?t|yeah|nah|dude|bro|homie|y'?all|kinda|sorta|lowkey|highkey|vibe[sd]?|bruh|fam|legit|af|ngl|fr|deadass|bet|sus|mid|slaps?|bangs?|goes hard)\b/i;

/** A referent is being named rather than a word being used. */
const REFERENTIAL_FRAME = /\b(?:the|a|an|watch|watched|listen|listened|played|playing|read|reading|from|by|called|named)\s+\w*$/i;

export interface ResolveInput {
  term: string;
  /** The sentence it appeared in. Without this, disambiguation is guesswork. */
  context: string;
  /** What the layers offered. Empty layers are normal, not an error. */
  senses: Sense[];
  /** TRUE when the term was capitalised in the original — a proper-noun signal. */
  capitalised?: boolean;
}

/**
 * Decide which reading to act on.
 *
 * The signals are deliberately simple and inspectable: an evaluative frame or an
 * informal register favours the slang sense, a referential frame or capitalisation
 * favours the encyclopedia sense, and the dictionary is what is left. A model
 * would score better on average and would be impossible to argue with when it got
 * one wrong — and the operator has to be able to see WHY Solomon read them the way
 * it did, because that is the thing they will want to correct.
 */
export function resolveTerm(input: ResolveInput): TermResolution {
  const term = String(input.term ?? '').trim();
  const context = String(input.context ?? '');
  const senses = (input.senses ?? []).filter((s) => s?.gloss?.trim());

  if (!term || senses.length === 0) {
    return {
      term,
      chosen: null,
      alternatives: [],
      reasoning: term
        ? 'Nothing in the dictionary, the encyclopedia or the slang layer had this word.'
        : 'No term was given.',
      polarityConflict: false,
      unresolved: true,
      lookupQuery: term ? `${term} meaning slang definition` : undefined,
    };
  }

  const byLayer = (layer: SenseLayer) => senses.filter((s) => s.layer === layer);
  const slang = byLayer('SLANG');
  const encyclopedia = byLayer('ENCYCLOPEDIA');
  const dictionary = byLayer('DICTIONARY');

  // The window BEFORE the term is what carries the frame. Matching against the
  // whole sentence would let a frame after the word decide the reading, which is
  // not how the framing works and produced false positives on long sentences.
  const before = precedingWindow(context, term);
  const evaluative = EVALUATIVE_FRAME.test(before);
  // THE TERM IS REMOVED BEFORE THE REGISTER IS READ.
  //
  // INFORMAL_REGISTER lists slang markers, and the ambiguous words being resolved
  // are themselves on that list — so testing the raw sentence let the word vote
  // for its own reading. "the mid section of the report" registered as informal
  // solely because it contained "mid", and resolved to the slang sense in a
  // plainly formal sentence.
  //
  // The register has to be evidence from the REST of the sentence, or it is not
  // evidence at all. Same failure as a gate re-deriving its answer from its own
  // output and reading that as confirmation.
  const informal = INFORMAL_REGISTER.test(withoutTerm(context, term));
  const referential = REFERENTIAL_FRAME.test(before);

  // POLARITY FIRST — before choosing, establish whether choosing wrong inverts
  // the sentence. This is reported whichever way the choice then goes.
  const polarityConflict = slang.length > 0 && dictionary.length > 0 && POLARITY_INVERTING.has(term.toLowerCase());

  let chosen: Sense;
  let reasoning: string;

  if (encyclopedia.length > 0 && (input.capitalised || referential) && slang.length === 0) {
    chosen = encyclopedia[0]!;
    reasoning = input.capitalised
      ? `Capitalised mid-sentence and the encyclopedia has it, so I read it as a name rather than a word.`
      : `The phrasing points at a thing rather than a description, so I took the encyclopedia entry.`;
  } else if (slang.length > 0 && (evaluative || informal)) {
    chosen = slang[0]!;
    reasoning = evaluative
      ? `The phrasing around it is evaluative, so I took the slang sense over the literal one.`
      : `You were speaking informally, so I took the slang sense.`;
  } else if (dictionary.length > 0) {
    chosen = dictionary[0]!;
    reasoning = slang.length > 0
      ? `Nothing in the phrasing marked it as slang, so I took the plain meaning.`
      : `Only the dictionary had it.`;
  } else if (slang.length > 0) {
    chosen = slang[0]!;
    reasoning = 'Only the slang layer had it.';
  } else {
    chosen = encyclopedia[0]!;
    reasoning = 'Only the encyclopedia had it.';
  }

  return {
    term,
    chosen,
    alternatives: senses.filter((s) => s !== chosen),
    reasoning: polarityConflict
      // Said out loud rather than buried in a field. This is the case where being
      // wrong means the opposite answer, and the operator can settle it in three
      // words if asked.
      ? `${reasoning} Worth flagging: the plain and slang readings of "${term}" are opposites, so tell me if I have taken it the wrong way.`
      : reasoning,
    polarityConflict,
    unresolved: false,
  };
}

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** The sentence with every occurrence of the term removed. */
function withoutTerm(context: string, term: string): string {
  if (!term) return context;
  return context.replace(new RegExp(`\\b${escapeRegex(term)}\\b`, 'gi'), ' ');
}

/** Text immediately before the term — where the framing lives. */
function precedingWindow(context: string, term: string, chars = 40): string {
  const flat = String(context).replace(/\s+/g, ' ');
  const at = flat.toLowerCase().indexOf(term.toLowerCase());
  if (at < 0) return flat.slice(-chars);
  return flat.slice(Math.max(0, at - chars), at);
}

/**
 * Which words in a sentence are worth resolving at all.
 *
 * Not every unknown word needs three lookups. This picks out terms that are
 * plausibly carrying meaning I do not have: words absent from the
 * everyday vocabulary, in a sentence that reads informally.
 *
 * Deliberately CONSERVATIVE. Resolving too eagerly turns every sentence into a
 * research task, and the latency budget on a spoken turn is already the
 * constraint that matters most.
 */
export function termsWorthResolving(sentence: string, known: (word: string) => boolean): string[] {
  const words = String(sentence ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9'\s-]/g, ' ')
    .split(/\s+/)
    .filter(Boolean);
  const informal = INFORMAL_REGISTER.test(sentence);
  const out: string[] = [];
  for (const word of words) {
    if (word.length < 2) continue;
    if (known(word)) continue;
    // In a plainly informal sentence, an unknown word is very likely slang and is
    // worth the lookup. In a formal one it is more likely a name or a typo, and
    // the encyclopedia layer will catch it if it matters.
    if (informal || POLARITY_INVERTING.has(word) || word.length > 3) out.push(word);
  }
  return [...new Set(out)];
}

/**
 * Build senses by cross-referencing the local corpus.
 *
 * The layer a document belongs to is decided by WHAT IT IS, not by what it says —
 * a Wiktionary entry is the dictionary and slang layer, a Wikipedia article is the
 * encyclopedia layer. Deciding by content would let an encyclopedia article about
 * slang be mistaken for a slang dictionary, which is the sort of category error
 * that produces a confident wrong reading.
 */
export function layerForDocument(title: string, origin: string): SenseLayer | null {
  const t = `${title} ${origin}`.toLowerCase();
  // MATCHED AGAINST THE NAMES THE DUMPS ACTUALLY HAVE.
  //
  // The canonical Wikimedia artefacts are "enwiki-latest-pages-articles.xml.bz2"
  // and "enwiktionary-latest-pages-articles.xml.bz2" — the first contains no
  // "wikipedia" anywhere in it. Matching on the pretty name would have failed on
  // the real file and silently left the encyclopedia layer empty, which reads
  // exactly like an encyclopedia that had nothing to say.
  //
  // Order carries the disambiguation: "wikt" is tested before the broader "wiki",
  // so enwiktionary lands in DICTIONARY rather than being caught as an encyclopedia.
  if (/wikt|dictionary|lexicon|wordnet|thesaurus/.test(t)) return 'DICTIONARY';
  if (/urban|slang|idiom|colloquial|vernacular/.test(t)) return 'SLANG';
  if (/wiki|encyclop|britannica|almanac/.test(t)) return 'ENCYCLOPEDIA';
  return null;
}

/**
 * Pull a term's definition out of a reference document.
 *
 * Looks for the term at the start of a line or as a heading, which is how every
 * dictionary and encyclopedia dump is laid out. A match anywhere in the body is
 * NOT accepted: the word appearing inside another entry's prose is a mention, not
 * a definition, and treating it as one would attribute a gloss the source never
 * gave.
 */
export function extractGloss(documentText: string, term: string): string | null {
  const escaped = term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const patterns = [
    new RegExp(`^\\s*(?:==+\\s*)?${escaped}\\s*(?:==+)?\\s*[:\\u2014-]\\s*(.{10,400})$`, 'im'),
    new RegExp(`^\\s*${escaped}\\s*\\n+\\s*(.{10,400})$`, 'im'),
  ];
  for (const pattern of patterns) {
    const match = pattern.exec(documentText);
    if (match?.[1]) return match[1].replace(/\s+/g, ' ').trim();
  }
  return null;
}
