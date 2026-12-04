// CORPUS-FIRST RESEARCH — ask the library before asking the world.
//
// Retrieval was measured at 1738ms, 79% of the total on a grounded answer. When
// the answer is already in a document on disk, every millisecond of that is
// waste — and worse, it is waste that consumes the one resource with a real
// external cost, which is the outbound search.
//
// So the local corpus is consulted first, and the network is asked only for what
// the library could not cover.
//
// ── WHAT THIS DOES NOT BUY ───────────────────────────────────────────────────
//
// It does not buy a discount on verification. A corpus document is used here only
// if it holds a current VERIFIED verdict — provenance established, and its monthly
// re-check not overdue. An unverified document on disk is not evidence; it is a
// file. The saving is in fetching, never in checking.
//
// ── COVERAGE FAILS TOWARD SEARCHING ──────────────────────────────────────────
//
// The judgement "the library has this covered" is the dangerous one, because
// being wrong about it produces an answer that is under-grounded while looking
// fully grounded — the operator sees citations and cannot tell that the good
// source was the one never fetched.
//
// So coverage is deliberately hard to claim: it requires MULTIPLE distinct
// documents carrying MULTIPLE of the query's substantive terms. Anything short of
// that goes to the network as well, and both sets of evidence are returned. The
// cost of an unnecessary search is 1.7 seconds; the cost of a wrongly-skipped one
// is an answer the operator acts on. Those are not close.

import type { CorpusDocument } from './local-corpus.js';
import { corpusDocuments, uploadDocuments } from './local-corpus.js';
import { queryKnowledgeAsCorpusDocuments, availableFields, profileQueryTerms } from './knowledge-index.js';
import { verifyDocument, isStale, type CorpusVerification, type VerifyOptions } from './corpus-verification.js';

export interface CorpusPassage {
  document: CorpusDocument;
  verification: CorpusVerification;
  /** The matched text, with enough either side to read it. */
  extract: string;
  /** Substantive query terms this passage carries. */
  matchedTerms: string[];
}

export type Coverage = 'FULL' | 'PARTIAL' | 'NONE';

export interface CorpusFirstResult {
  passages: CorpusPassage[];
  coverage: Coverage;
  /** TRUE when the network still has to be asked. */
  networkNeeded: boolean;
  /** Documents skipped because their verdict was missing, stale or rejected. */
  skipped: Array<{ title: string; why: string }>;
  reason: string;
  /** The question's SUBJECT terms per the installed library (rare words), when the index answered.
   *  Empty when the library could not tell subject from filler; callers then use every term. */
  subjectTerms?: string[];
}

const STOPWORDS = new Set([
  'the', 'a', 'an', 'and', 'or', 'but', 'of', 'to', 'in', 'on', 'for', 'with', 'is', 'are',
  'was', 'were', 'be', 'been', 'do', 'does', 'did', 'how', 'what', 'why', 'when', 'where',
  'should', 'would', 'could', 'can', 'my', 'our', 'we', 'i', 'it', 'this', 'that', 'about',
  // Function words that carried no subject but counted as matches: "are YOU mature ENOUGH YET ... STILL"
  // matched a Wiktionary entry on four of them, and WHO/WON turned "who won the world cup" into a hit on
  // any sports page. They also widen the FTS OR-query, which made the corpus rung itself slow.
  'you', 'your', 'who', 'whom', 'which', 'into', 'yet', 'still', 'enough', 'there', 'their', 'they',
  'them', 'has', 'have', 'had', 'will', 'just', 'any', 'some', 'from', 'than', 'then', 'its', 'his',
  'her', 'me', 'us', 'am', 'not', 'all', 'also', 'very', 'much', 'many', 'more', 'most', 'please', 'tell',
]);

/** Terms worth matching on — the ones that carry the question. */
export function substantiveTerms(query: string): string[] {
  return [...new Set(
    String(query ?? '')
      .toLowerCase()
      .replace(/[^a-z0-9\s]/g, ' ')
      .split(/\s+/)
      .filter((w) => w.length > 2 && !STOPWORDS.has(w)),
  )];
}

const EXTRACT_RADIUS = 240;

// Whole-word match with a SHORT inflectional tolerance — the same asymmetric rule
// source-attribution.ts landed in Wave 5 (tokenMatchesTerm). A query term matches a
// haystack TOKEN when they are equal, or the TOKEN is the term plus a ≤2-char
// inflection (cost→costs, ford→fords). The direction is asymmetric on purpose: only
// the haystack word may be the longer, inflected form — a shorter word never matches a
// longer term ('for'✗'ford'), and a mid-word substring never counts ('cost'✗'costumes',
// 'ford'✗'affordable'). Terms must be ≥3 chars to inflect at all. Replicated here rather
// than imported because source-attribution does not export it.
function tokenMatchesTerm(token: string, term: string): boolean {
  if (token === term) return true;
  return term.length >= 3 && token.startsWith(term) && token.length - term.length <= 2;
}

function tokenSetMatchesTerm(tokens: Set<string>, term: string): boolean {
  if (tokens.has(term)) return true;
  for (const token of tokens) if (tokenMatchesTerm(token, term)) return true;
  return false;
}

/** TRUE when the document's title carries at least one of the question's terms (same word-boundary rule). */
function isTitleAnchored(title: string, terms: string[]): boolean {
  const tokens = new Set(String(title ?? '').toLowerCase().split(/[^a-z0-9]+/).filter(Boolean));
  return terms.some((t) => tokenSetMatchesTerm(tokens, t));
}

/** Pull the best-matching window out of a document. */
function extractAround(text: string, terms: string[]): { extract: string; matched: string[] } | null {
  const flat = String(text ?? '').replace(/\s+/g, ' ');
  const lower = flat.toLowerCase();
  // Find the earliest TOKEN-BOUNDARY hit for each term. A bare indexOf() counted a term
  // present inside a longer unrelated word ('cost' inside 'costumes', 'ford' inside
  // 'affordable'), which then fed a false FULL coverage and wrongly suppressed the network
  // lookup. Walk the haystack's word tokens and record the first one that matches each term.
  const firstAt = new Map<string, number>();
  const tokenRe = /[a-z0-9]+/g;
  let m: RegExpExecArray | null;
  while ((m = tokenRe.exec(lower)) !== null) {
    const token = m[0];
    for (const term of terms) {
      if (!firstAt.has(term) && tokenMatchesTerm(token, term)) firstAt.set(term, m.index);
    }
  }
  const positions = [...firstAt.entries()].map(([term, at]) => ({ term, at }));
  if (positions.length === 0) return null;

  // Anchor on the earliest hit, then report every term present in the window (by the same
  // token-boundary rule) — a window carrying three of the query's terms is far stronger
  // evidence than one carrying a single common word.
  const anchor = positions.sort((a, b) => a.at - b.at)[0]!;
  const start = Math.max(0, anchor.at - EXTRACT_RADIUS);
  const extract = flat.slice(start, anchor.at + EXTRACT_RADIUS);
  const windowTokens = new Set(extract.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean));
  return { extract, matched: terms.filter((t) => tokenSetMatchesTerm(windowTokens, t)) };
}

export interface CorpusFirstInput {
  query: string;
  tenantId: string;
  env?: NodeJS.ProcessEnv;
  /** Test seam. */
  documents?: CorpusDocument[];
  verifyOptions?: VerifyOptions;
  now?: () => number;
}

/**
 * Search the verified local library.
 *
 * Verification runs here, but only ever once per document per month — the ledger
 * short-circuits it. A thousand-document library costs a thousand checks the
 * first time and nothing on subsequent queries.
 */
export async function researchCorpusFirst(input: CorpusFirstInput): Promise<CorpusFirstResult> {
  const env = input.env ?? process.env;
  const now = input.now?.() ?? Date.now();
  const terms = substantiveTerms(input.query);
  // Prefer the FTS index when the knowledge library is provisioned. It is a SUPERSET of the raw-file walk
  // (it holds the extracted text of those same files PLUS the multi-GB dumps the walk skips), and it returns
  // just the bounded top-K chunks the question routes to — so retrieval stays O(top-K) instead of scanning
  // thousands of on-disk files per query. Only when there is no index do we fall back to the raw walk.
  let docs: CorpusDocument[];
  let fromIndex = false;
  if (input.documents) {
    docs = input.documents;
  } else {
    const indexed = queryKnowledgeAsCorpusDocuments({ query: input.query, env, limit: 40 });
    if (indexed.length) {
      docs = [...uploadDocuments(input.tenantId), ...indexed];
      fromIndex = true;
    } else if (availableFields(env).length === 0) {
      // No index is installed at all — fall back to the raw-file walk.
      docs = corpusDocuments(input.tenantId, env);
    } else {
      // An index EXISTS but this query routed to zero chunks. That is a genuine
      // miss, not an empty library: dumping the whole raw corpus here would make
      // every zero-hit lookup treat unrelated files as the answer basis. Use only
      // the tenant's own uploads (and reach out to the network for the rest).
      docs = uploadDocuments(input.tenantId);
    }
  }

  const passages: CorpusPassage[] = [];
  const skipped: Array<{ title: string; why: string }> = [];

  for (const document of docs) {
    const hit = extractAround(document.text, terms);
    // Verify only what actually matches. Checking a library's worth of documents
    // that have nothing to do with the question would move the cost this module
    // exists to remove rather than removing it.
    if (!hit) continue;

    const verification = await verifyDocument(document, { env, now: () => now, ...input.verifyOptions });
    if (verification.verdict !== 'VERIFIED') {
      skipped.push({ title: document.title, why: verification.reason });
      continue;
    }
    if (isStale(verification, now)) {
      // Belt and braces: verifyDocument refreshes a stale verdict, so this should
      // not trigger. It is here because using stale evidence is exactly the
      // failure the monthly window exists to prevent, and a guard that never
      // fires is cheaper than finding out it was needed.
      skipped.push({ title: document.title, why: 'Its monthly re-check is overdue.' });
      continue;
    }
    // An article's title is part of what it says: a "Golden ratio" chunk is about the golden ratio even when
    // its extract window only repeats "ratio".
    const titleTokens = new Set(String(document.title ?? '').toLowerCase().split(/[^a-z0-9]+/).filter(Boolean));
    const matchedTerms = terms.filter((t) => hit.matched.includes(t) || tokenSetMatchesTerm(titleTokens, t));
    passages.push({ document, verification, extract: hit.extract, matchedTerms });
  }

  // A passage whose document TITLE names the question's subject is on topic; one that merely mentions the
  // words somewhere in its body usually is not ("Eucalyptus regnans" for the tallest mountain in Arizona).
  // Title-anchored passages lead, so the answer is written from them first.
  const anchored = (p: CorpusPassage) => isTitleAnchored(p.document.title, terms);
  passages.sort((a, b) => Number(anchored(b)) - Number(anchored(a)) || b.matchedTerms.length - a.matchedTerms.length);

  // The bar for skipping the network. A passage is STRONG only when it carries most of the question —
  // at least 75% of its substantive terms, never fewer than two. "Any two terms" let "tallest mountain"
  // stand in for "tallest mountain in ARIZONA", and two words out of ten stand in for the whole question.
  // The library separates the question's SUBJECT from its filler. "What happens to Hector at the end of the
  // Iliad" demanded three of {happens, hector, end, iliad}, so a passage about Hector in the Iliad was not
  // strong unless it also said "happens" and "end". When the library names at least two subject terms, the
  // bar counts those; otherwise it counts every term exactly as before.
  const subjectTerms = fromIndex ? profileQueryTerms(input.query, env).subject : [];
  const barTerms = subjectTerms.length >= 2 ? subjectTerms : terms;
  const strongAt = Math.max(2, Math.ceil(barTerms.length * 0.75));
  const barHits = (p: CorpusPassage) => p.matchedTerms.filter((t) => barTerms.includes(t)).length;
  const strong = passages.filter((p) => barHits(p) >= strongAt);
  // Count ARTICLES, not dumps: every encyclopedia chunk shares one sourceId (the whole simplewiki dump), so
  // keying on sourceId alone let three chunks of three unrelated articles pass as "one source hit hard".
  const articleKey = (p: CorpusPassage) => `${p.document.sourceId}␟${p.document.title}`;
  const distinct = new Set(strong.map(articleKey)).size;
  const chunksPerArticle = new Map<string, number>();
  for (const p of strong) chunksPerArticle.set(articleKey(p), (chunksPerArticle.get(articleKey(p)) ?? 0) + 1);
  const oneArticleHitHard = [...chunksPerArticle.values()].some((n) => n >= 3);
  // FULL (→ no web reach-out) on ≥2 distinct strong articles, OR one article the query lands in hard (≥3
  // strong chunks) — e.g. the encyclopedia's "golden ratio" article. Anything short of that stays PARTIAL
  // and still reaches out.
  // The reference LIBRARY (index chunks, sourceId `corpus:…`) is millions of articles, where a body that
  // mentions every term in passing is common — two FRUS diplomatic volumes "cover" the Eiffel Tower's
  // height. So when the library is what would settle the question, a strong passage must also be
  // title-anchored. A tenant's own documents are few and chosen, and their titles are labels ("Produce",
  // "Market"), so the body-term bar alone stands for them.
  const isLibrary = (p: CorpusPassage) => p.document.sourceId.startsWith('corpus:');
  // Most shards carry no chunk titles, so title-anchoring could never pass for them and those fields could
  // never answer. An untitled library passage stands in for a title only when it carries EVERY subject
  // term (at least two): body mentions of one subject word are exactly the FRUS-covers-the-Eiffel-Tower
  // failure the title rule exists to stop.
  const subjectAnchored = (p: CorpusPassage) => p.document.untitled === true && subjectTerms.length >= 2
    && subjectTerms.every((t) => p.matchedTerms.includes(t));
  const onTopic = strong.some((p) => !isLibrary(p) || anchored(p) || subjectAnchored(p));
  const coverage: Coverage = onTopic && (distinct >= 2 || oneArticleHitHard) ? 'FULL' : passages.length > 0 ? 'PARTIAL' : 'NONE';

  return {
    passages,
    coverage,
    subjectTerms,
    networkNeeded: coverage !== 'FULL',
    skipped,
    reason: coverage === 'FULL'
      ? `Answered from ${distinct} verified document(s) in your source area — no lookup needed.`
      : coverage === 'PARTIAL'
        ? `Your source area has ${passages.length} relevant passage(s) but not enough to stand alone, so I am searching as well.`
        : docs.length === 0
          ? 'Nothing in the source area yet, so this goes to search.'
          : 'Nothing in the source area matched, so this goes to search.',
  };
}
