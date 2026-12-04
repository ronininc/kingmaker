// ANSWER GROUNDING RAIL — a concrete, deterministic check against hallucination.
//
// THE DEFINITION THIS ENFORCES: a hallucination is a CHECKABLE SPECIFIC asserted by the answer that
// no attached evidence supports. Not a vibe, not a confidence score — a name, a number, a date, or
// a citation that appears in the answer and appears nowhere in the sources it claims to rest on.
//
// That definition is narrow on purpose, because it is the part that can be MECHANICALLY decided.
// Vague prose ("margins are usually improved by pricing discipline") cannot be checked this way and
// is handled by the confidence ceiling instead. But the damaging failures — an invented statistic,
// a fabricated citation, a wrong year, a person who did not write the book — are all specifics, and
// specifics can be verified by lookup against the evidence corpus with no model in the loop.
//
// WHY DETERMINISTIC. Using a model to judge whether a model hallucinated reintroduces the failure it
// is meant to catch, and adds seconds to every answer. String containment over a normalised corpus
// cannot itself hallucinate: it either found the token in a source or it did not.
//
// WHAT IT DELIBERATELY DOES NOT DO. It never rewrites an answer. Silently editing text to make it
// pass would produce a fluent answer that no longer matches what any source said — a worse lie than
// the original. It reports exactly which spans are unsupported and lets the caller decide: label,
// downgrade, or withhold.

export type GroundingVerdict = 'GROUNDED' | 'PARTIALLY_GROUNDED' | 'UNGROUNDED' | 'NOT_APPLICABLE';

export interface GroundingEvidenceSource {
  label?: string;
  value?: string;
  detail?: string;
  state?: string;
}

export interface AnswerGroundingReport {
  verdict: GroundingVerdict;
  /** Specifics asserted by the answer that no source supports — the concrete hallucination list. */
  unsupportedClaims: string[];
  /** Specifics that were checked and found in the evidence. */
  supportedClaims: string[];
  checkedCount: number;
  rationale: string;
}

// Words that look like proper nouns because they open a sentence, or are structural. Checking these
// would flood the report with false positives and train the operator to ignore it.
const NON_CLAIM_TOKENS = new Set([
  'the', 'this', 'that', 'these', 'those', 'there', 'their', 'they', 'them', 'then', 'than',
  'solomon', 'source', 'sources', 'evidence', 'proof', 'answer', 'summary', 'confidence',
  'a', 'an', 'and', 'or', 'but', 'if', 'when', 'where', 'what', 'who', 'why', 'how',
  'it', 'its', 'is', 'are', 'was', 'were', 'be', 'been', 'being', 'has', 'have', 'had',
  'for', 'from', 'with', 'without', 'into', 'about', 'over', 'under', 'between',
  'no', 'not', 'none', 'any', 'all', 'each', 'every', 'some', 'most', 'more', 'less',
  'local', 'online', 'internet', 'runtime', 'governed', 'limited', 'executive', 'recommended',
  'next', 'action', 'unknowns', 'narrated', 'key', 'developments', 'validated', 'accepted',
  'rejected', 'note', 'notes', 'first', 'second', 'third', 'because', 'however', 'while',
  // Solomon's OWN answer-template vocabulary. These are section headings and scaffolding the
  // composer emits ("Evidence Coverage", "Inspect Details", "Proof IDs", "Collapsed graph"), not
  // claims about the world. Flagging them buried the real findings under chrome and would have
  // taught the operator that the hallucination rail is noise — the fastest way to make a working
  // control useless. Observed live before this list existed.
  'coverage', 'inspect', 'details', 'detail', 'collapsed', 'ids', 'urls', 'url', 'graph',
  'status', 'mode', 'band', 'reasoning', 'retrieved', 'unverified', 'verified', 'grounded',
  'ungrounded', 'partially', 'passage', 'passages', 'snippet', 'snippets', 'citation', 'citations',
  'recommendation', 'recommendations', 'caveat', 'caveats', 'assumption', 'assumptions',
  'observation', 'observations', 'finding', 'findings', 'signal', 'signals', 'candidate',
  'candidates', 'result', 'results', 'query', 'question', 'answered', 'short', 'version',
]);

/** Normalise for containment comparison: lowercase, collapse punctuation/whitespace. */
function normalise(text: string): string {
  return String(text || '')
    .toLowerCase()
    .replace(/[‐-―]/g, '-')   // unicode dashes → hyphen
    .replace(/[^a-z0-9%$.\-\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Numbers as written vary (1,000 vs 1000 vs 1 000). Compare on digits alone. */
function digitsOnly(text: string): string {
  return String(text || '').replace(/[^0-9]/g, '');
}

/**
 * Pull the CHECKABLE SPECIFICS out of an answer.
 *
 * Sentence-initial capitals are skipped — "The" opening a sentence is not a claim about the world.
 * A capitalised word mid-sentence, a year, a percentage, a money figure, or a domain IS.
 */
export function extractCheckableClaims(answer: string): string[] {
  const text = String(answer || '');
  if (!text.trim()) return [];
  const claims = new Set<string>();

  // Numbers that carry meaning: years, percentages, money, and multi-digit quantities.
  for (const m of text.matchAll(/\b\d{1,3}(?:,\d{3})+(?:\.\d+)?\b|\b\d+(?:\.\d+)?%|\$\s?\d[\d,.]*|\b(?:1[0-9]{3}|20[0-9]{2})\b|\b\d{2,}(?:\.\d+)?\b/g)) {
    const raw = m[0].trim();
    if (digitsOnly(raw).length >= 2) claims.add(raw);
  }

  // Domains / URLs presented as citations.
  for (const m of text.matchAll(/\b(?:https?:\/\/)?(?:[a-z0-9-]+\.)+[a-z]{2,}(?:\/[^\s)]*)?/gi)) {
    const raw = m[0].trim();
    if (/\.[a-z]{2,}/i.test(raw) && !/^\d+\.\d+$/.test(raw)) claims.add(raw);
  }

  // Proper nouns, skipping the first token of each sentence.
  for (const sentence of text.split(/(?<=[.!?])\s+/)) {
    const words = sentence.trim().split(/\s+/);
    for (let i = 1; i < words.length; i += 1) {
      const word = words[i].replace(/^[^A-Za-z0-9]+|[^A-Za-z0-9]+$/g, '');
      if (word.length < 3) continue;
      if (!/^[A-Z][a-zA-Z'’-]+$/.test(word)) continue;
      if (NON_CLAIM_TOKENS.has(word.toLowerCase())) continue;
      if (isFunctionContraction(word)) continue;
      claims.add(word);
    }
  }

  return [...claims];
}

// CONTRACTIONS ARE NOT CLAIMS. "I'll", "It's", "Here's", "We're" are capitalised mid-sentence only
// because English capitalises "I" and they follow a comma or conjunction — they name nothing.
// Observed live: a correct spoken answer was withheld with unsupported:["I'll"]. Only contractions of
// pronouns/function words are exempt; a possessive proper noun ("Tesla's") stays a checkable claim.
const CONTRACTION_BASES = new Set([
  'i', 'you', 'we', 'they', 'he', 'she', 'it', 'that', 'this', 'there', 'here', 'what', 'who',
  'where', 'when', 'why', 'how', 'let', 'everything', 'nothing', 'something',
  'someone', 'everyone', 'nobody', 'somebody', 'today', 'now',
]);
const CONTRACTION_SUFFIX = /^(.+?)['’](ll|m|ve|d|re|s|t)$/i;
function isFunctionContraction(word: string): boolean {
  const lower = word.toLowerCase().replace(/’/g, "'");
  if (/n't$/.test(lower)) return true; // Don't, Can't, Won't, Isn't — negations never name anything
  const m = CONTRACTION_SUFFIX.exec(lower);
  return !!m && CONTRACTION_BASES.has(m[1]);
}

/** Flatten every source into one searchable corpus. */
function buildCorpus(sources: GroundingEvidenceSource[]): { text: string; digits: string } {
  const joined = sources
    .map((s) => `${s?.label ?? ''} ${s?.value ?? ''} ${s?.detail ?? ''}`)
    .join(' ');
  return { text: normalise(joined), digits: digitsOnly(joined) };
}

/**
 * The MEANINGFUL words the answer itself uses — the candidate context that has to reappear beside a
 * specific in the source for that specific to count as grounded. Drawn from the WHOLE answer (not a
 * tight window around the claim) so a legitimate paraphrase — where the answer's own qualifier sits a
 * few words away from the specific, e.g. "the novel Dune was published in 1965" — is not rejected
 * merely because the immediate ±neighbour ("published") is not the word the source used ("novel").
 * Structural/stopword tokens and very short words are dropped so the shared word actually carries
 * meaning; claim tokens are kept, because one specific co-occurring with another IS grounding context
 * (a clock reading grounds "09" through the "MST" beside it in the source).
 */
function answerSupportTokens(answer: string): Set<string> {
  const support = new Set<string>();
  for (const raw of normalise(answer).split(' ')) {
    const word = cleanToken(raw);
    if (word.length < 3 || NON_CLAIM_TOKENS.has(word)) continue;
    support.add(word);
  }
  return support;
}

/**
 * Trim leading/trailing punctuation from a normalised token while keeping INTERNAL dots/hyphens.
 * `normalise` deliberately preserves `.` (domains, decimals), which also leaves a sentence-final
 * period stuck to the last word ("herbert." at the end of a sentence). Anchoring is token-exact, so
 * without this trim "Herbert" (the extracted claim) would never match the corpus token "herbert."
 * and a correctly-grounded name would read as unsupported. Domains ("en.wikipedia.org") and decimals
 * ("20.5") keep their inner dots and are unaffected.
 */
function cleanToken(token: string): string {
  return token.replace(/^[^a-z0-9]+|[^a-z0-9]+$/g, '');
}

/**
 * Two context words MATCH for the co-occurrence test when they are the same word OR share a
 * long-enough leading stem. This tolerates ordinary morphological paraphrase — the source writes
 * "earnings"/"investors"/"announcement", the answer writes "earning"/"investment"/"announced" —
 * WITHOUT loosening into unrelated words: the shared prefix must be at least STEM_MIN characters AND
 * cover all but the last few characters of the shorter word, so "raised" never matches "employees"
 * and a number reused in a different context stays unsupported.
 */
const STEM_MIN = 4;
function neighbourMatches(a: string, b: string): boolean {
  if (a === b) return true;
  if (a.length < STEM_MIN || b.length < STEM_MIN) return false;
  let common = 0;
  const max = Math.min(a.length, b.length);
  while (common < max && a[common] === b[common]) common += 1;
  return common >= STEM_MIN && common >= max - 3;
}

/**
 * PHRASE-LEVEL SUPPORT (anti stray-token). A checkable specific is grounded only when, at some point
 * where the SOURCE states that specific, the source's own local context contains a MEANINGFUL word
 * the ANSWER also uses. Presence alone is never enough: a lone proper noun, number, or domain that
 * merely sits in the corpus ("Picsart" in a citation URL, "3864" in an unrelated table) has no shared
 * context and stays unsupported, and a number reused in a different context ("130 employees" in the
 * source vs "130 million raised" in the answer) is rejected because the source's neighbours
 * ("employees") are not the answer's ("million", "raised").
 *
 * The corpus window is generous and either-order, so a genuine multi-word grounded claim still passes
 * when the source states the same fact with different filler words between the two tokens. The match
 * is stem-tolerant (see neighbourMatches) so a paraphrase that only changes a word's inflection still
 * grounds. Numeric specifics anchor on DIGITS (formatting varies: "2,400,000" ↔ "2400000").
 */
function specificSharesAnswerContext(
  normalisedClaim: string,
  claimDigits: string,
  answerSupport: Set<string>,
  corpusSentences: string[][],
  windowSize = 10,
): boolean {
  if (answerSupport.size === 0) return false;
  const numeric = claimDigits.length >= 2;
  // The context window is SENTENCE-SCOPED: it never reaches across a sentence boundary. A flat,
  // punctuation-blind token window let an anchor in one sentence ("...42 engineers.") borrow the
  // answer's neighbours from the NEXT sentence ("Device costs increased..."), certifying a fabricated
  // "The device costs 42 dollars." Confining the anchor and its ±window to the SAME sentence closes that.
  for (const tokens of corpusSentences) {
    for (let i = 0; i < tokens.length; i += 1) {
      const token = tokens[i];
      const isAnchor = numeric ? digitsOnly(token) === claimDigits : token === normalisedClaim;
      if (!isAnchor) continue;
      const lo = Math.max(0, i - windowSize);
      const hi = Math.min(tokens.length - 1, i + windowSize);
      for (let j = lo; j <= hi; j += 1) {
        if (j === i) continue;
        const candidate = tokens[j];
        // The anchor word itself never grounds a claim (that would be presence, not phrase support).
        if (candidate === token) continue;
        for (const support of answerSupport) {
          if (neighbourMatches(candidate, support)) return true;
        }
      }
    }
  }
  return false;
}

/**
 * Verify that every checkable specific in `answer` is supported by `sources`.
 *
 * Only sources the runtime actually PROVED are admissible: an UNVERIFIED entry is something the
 * model asserted, so letting it ground a claim would let a hallucination cite itself.
 */
// Solomon's own engines and surfaces. Naming them ("opening Ronin Atlas") reports what Solomon is doing,
// not a fact about the world, so no source could ever back them. Claims are single words, so the two-word
// name "Ronin Atlas" is listed as its words; "God's Eye" is its former name.
const SELF_NAMES = /^(?:solomon|ronin|atlas|god'?s|eye|god's eye|osiris|titan|codegen|kokoro|fabrication|evidence|album|kingmaker|sanctum|conductor|orb)$/i;
// Solomon's OWN controls and surfaces, named so the operator can find them: "enroll your voice in
// Settings", "press Confirm on the screen", "Use Confirm at Solomon's console", "Vito's is in the CRM".
// A pointer to a place in Solomon is not a fact about the world, and no retrieved source could ever
// contain it. Observed live 2026-10-06 23:34-23:36Z: the owner-required refusal was withheld three
// times with unsupported:["Settings"] and the operator heard nothing. Only the bare surface word is
// exempt; any other specific in the same sentence ("Vito's") is still checked.
const SELF_SURFACES = /^(?:settings|console|dashboard|board|wall|confirm|crm|crms)$/i;
/** Self-name test tolerant of curly apostrophes ("God’s") and possessives ("Solomon's", "Titan's"). */
function isSelfName(claim: string, extraSelfNames: ReadonlySet<string> = new Set()): boolean {
  const c = claim.trim().replace(/’/g, "'");
  const bare = c.replace(/'s$/i, '');
  return SELF_NAMES.test(c) || SELF_NAMES.test(bare)
    || SELF_SURFACES.test(c) || SELF_SURFACES.test(bare)
    || extraSelfNames.has(c.toLowerCase()) || extraSelfNames.has(bare.toLowerCase());
}

export function verifyAnswerGrounding(
  answer: string,
  sources: GroundingEvidenceSource[] | null | undefined,
  // selfNames: the assistant's CURRENT name (the custom wake word, or a CRM's leased name such as
  // "Mia") — saying its own name is self-reference, exactly like the built-in SELF_NAMES. Each entry
  // is matched as one whole word, so a multi-word name contributes its words, never a substring.
  context: { operatorText?: string | null; selfNames?: readonly string[] | null } = {},
): AnswerGroundingReport {
  const extraSelfNames = new Set(
    (Array.isArray(context.selfNames) ? context.selfNames : [])
      .flatMap((name) => String(name ?? '').replace(/’/g, "'").split(/\s+/))
      .map((word) => word.replace(/^[^A-Za-z0-9]+|[^A-Za-z0-9']+$/g, '').toLowerCase())
      .filter((word) => word.length >= 2),
  );
  // A specific the OPERATOR said ("scan Big Ben") is echoed, not invented: repeating the request back
  // is not a claim a source must support. Only exact echoes of their words are exempt.
  // Word-boundary compare: normalise() keeps '.', so the transcript's closing period ("Show me London." →
  // "london.") made the operator's own word look unsupported and withheld the reply (2026-09-28).
  const operator = normalise(String(context.operatorText ?? '')).replace(/[.$%]+(?=\s|$)/g, '');
  const operatorDigits = digitsOnly(String(context.operatorText ?? ''));
  const echoed = (claim: string): boolean => {
    if (isSelfName(claim, extraSelfNames)) return true;
    const d = digitsOnly(claim);
    if (d.length >= 2) return operatorDigits.includes(d);
    const n = normalise(claim).replace(/[.$%]+(?=\s|$)/g, '');
    return n.length > 0 && operator.length > 0 && ` ${operator} `.includes(` ${n} `);
  };
  const claims = extractCheckableClaims(answer).filter((claim) => !echoed(claim));
  if (claims.length === 0) {
    return {
      verdict: 'NOT_APPLICABLE',
      unsupportedClaims: [],
      supportedClaims: [],
      checkedCount: 0,
      rationale: 'The answer asserts no checkable specifics — nothing here can be verified or refuted by lookup.',
    };
  }

  const proven = (Array.isArray(sources) ? sources : [])
    .filter((s) => s?.state === 'LOCAL_PROVEN' || s?.state === 'ONLINE_PROVEN');

  if (proven.length === 0) {
    return {
      verdict: 'UNGROUNDED',
      unsupportedClaims: claims,
      supportedClaims: [],
      checkedCount: claims.length,
      rationale: `The answer asserts ${claims.length} specific${claims.length === 1 ? '' : 's'} with no verified source behind any of them.`,
    };
  }

  const corpus = buildCorpus(proven);
  // Group the source tokens BY SENTENCE so phrase-support cannot cross a sentence boundary. Split on a
  // period followed by whitespace (a real sentence break); a decimal like "3.5" has no following space,
  // so numeric anchors stay intact. `normalise` keeps '.', so these boundaries survive into corpus.text.
  const corpusSentences = corpus.text
    .split(/\.\s+/)
    .map((sentence) => sentence.split(' ').map(cleanToken).filter(Boolean))
    .filter((tokens) => tokens.length > 0);
  const answerSupport = answerSupportTokens(answer);
  const supported: string[] = [];
  const unsupported: string[] = [];

  for (const claim of claims) {
    const normalisedClaim = normalise(claim);
    const claimDigits = digitsOnly(claim);
    // PRESENCE: a numeric claim matches on digits (formatting varies); a textual claim on substring.
    const present = claimDigits.length >= 2
      ? corpus.digits.includes(claimDigits)
      : normalisedClaim.length > 0 && corpus.text.includes(normalisedClaim);
    // PHRASE-LEVEL SUPPORT: presence alone is NOT grounding — the specific must appear in the source
    // beside a meaningful word the answer also uses (stem-tolerant, so paraphrase passes). This keeps
    // the stray-token / reused-number holes closed while no longer rejecting a correct paraphrase.
    const found = present
      && specificSharesAnswerContext(normalisedClaim, claimDigits, answerSupport, corpusSentences);
    (found ? supported : unsupported).push(claim);
  }

  if (unsupported.length === 0) {
    return {
      verdict: 'GROUNDED',
      unsupportedClaims: [],
      supportedClaims: supported,
      checkedCount: claims.length,
      rationale: `All ${claims.length} checkable specific${claims.length === 1 ? '' : 's'} appear in the verified sources.`,
    };
  }

  return {
    verdict: supported.length > 0 ? 'PARTIALLY_GROUNDED' : 'UNGROUNDED',
    unsupportedClaims: unsupported,
    supportedClaims: supported,
    checkedCount: claims.length,
    rationale: `${unsupported.length} of ${claims.length} specifics are not present in any verified source: ${unsupported.slice(0, 6).join(', ')}${unsupported.length > 6 ? '…' : ''}.`,
  };
}

/**
 * The DISCLOSURE an answer must carry when it asserts specifics nothing backs.
 *
 * Appended rather than substituted: the operator still sees what Solomon produced, plus exactly
 * which parts are unsupported. Hiding the answer would remove the very thing they need to judge.
 */
export function groundingDisclosure(report: AnswerGroundingReport): string | null {
  if (report.verdict === 'GROUNDED' || report.verdict === 'NOT_APPLICABLE') return null;
  const named = report.unsupportedClaims.slice(0, 6).join(', ');
  const more = report.unsupportedClaims.length > 6 ? ` (+${report.unsupportedClaims.length - 6} more)` : '';
  return `UNVERIFIED DETAIL — no source Solomon retrieved contains: ${named}${more}. `
    + 'Treat these specifics as unconfirmed; they are the parts of this answer most likely to be wrong.';
}
