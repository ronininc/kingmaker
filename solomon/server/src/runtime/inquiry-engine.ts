// INQUIRY ENGINE — answering a question about a pane, while the pane keeps working.
//
// branchInquiry() opened a second screen and proved it could do so without
// disturbing the first. That was the structure. This is the part that actually
// finds something out.
//
// ── MOST QUESTIONS ABOUT A PANE ARE ABOUT THE PANE ───────────────────────────
//
// "Where did that number come from?" is not a research question. The answer is
// already on screen — it is the pane's own frames, its sources, the provenance
// each card carries. Reaching for a search there would be slow, would return
// something worse than the truth Solomon already holds, and would push the
// operator's context at a search engine to answer a question about their own
// project.
//
// So an inquiry is classified before it is run, and the local answer is strongly
// preferred. Only a question that genuinely reaches past what is on the wall
// goes outward.
//
// ── AND THE ONE THAT GOES OUTWARD CARRIES NOTHING OF THEIRS ──────────────────
//
// This is the sharpest edge in the whole surface, sharper than the ambient
// trigger, and worth being explicit about.
//
// The PROJECT pane holds the operator's business name, their hours, what they
// sell, their phone number. A question asked while looking at it — "is this
// normal?", "should mine be higher?" — arrives with that context sitting right
// there, and the naive implementation passes the question through to a search
// verbatim. That would put their trading position into a query string in order
// to ask something that could have been asked generically.
//
// So the outbound query is REBUILT from the question's generic terms rather than
// forwarded, every figure and possessive is stripped, and leaksOperatorData is
// asserted against in tests rather than trusted. Same rule as everywhere else
// here: pull information in, never push their data out.
//
// ── AN INQUIRY THAT FINDS NOTHING SAYS SO ────────────────────────────────────
//
// It does not guess, and it does not fill the gap with something plausible. A
// pane that settles FAILED with "I could not find out" is worth more than one
// that settles DONE with an invention, because the operator is going to act on
// what it says.

import { pushFrame, settlePane, getPane, type EvidencePane } from './evidence-feed.js';
import { researchCorpusFirst, substantiveTerms, type CorpusPassage } from './corpus-first-research.js';
import { retrieveViaLocalBoundary } from './safe-local-retrieval.js';

export type InquiryRoute = 'ABOUT_THIS_PANE' | 'NEEDS_LOOKUP';

export interface InquiryClassification {
  route: InquiryRoute;
  /** Why it went this way, for the frame the operator reads. */
  reason: string;
}

/**
 * Questions whose answer is the pane itself — provenance, method, what was used.
 *
 * These are the common case by a wide margin. An operator looking at a wall of
 * live work asks "where did that come from" far more often than they ask a
 * question about the world.
 *
 * NARROWED after an earlier version matched bare English question shapes. It had
 * `\bwhy (?:did|are|is|does)\b`, so "why is the sky blue" was classified as a
 * question about the pane and answered by reciting the pane's contents —
 * confidently, with grounded set true. The clauses now require the question to
 * actually refer to Solomon's work: to YOU, to a SOURCE, or to where something
 * CAME FROM.
 */
const ABOUT_THE_WORK =
  /\b(?:where|which|what)\s+(?:did|does|do|is|are|was|were)\b[^?]*\b(?:from|source|sources|come|came|cite[d]?|use[d]?|read|found|based)\b|\b(?:did|do|does|are|is)\s+you\b|\b(?:you|your)\s+(?:found|find|read|used?|cited?|got|get|said|say|have)\b|\bwhy\s+(?:did|do|are|is)\s+(?:you|that|this|it)\b|\bhow\s+(?:did|do)\s+you\b|\b(?:the|that|this|which|what)\s+(?:\w+\s+){0,2}?sources?\b|\bshow me\b|\bwhat do (?:you|we) have\b/i;

/**
 * Questions that reach past the wall to the world.
 *
 * ALSO NARROWED. It used to match the bare words `average`, `market`, `standard`,
 * `industry` and `normal` anywhere in the sentence — which is the ordinary
 * vocabulary of a provenance question. "What was the average you found?" and
 * "which market report did you use?" were sent to the network: slow, pointless,
 * and carrying pane-derived terms outward to answer something already on screen.
 *
 * Now it requires a COMPARATIVE OR NORMATIVE FRAME, not a topic word.
 */
const ABOUT_THE_WORLD =
  /\b(?:is|are|was|were)\s+(?:that|this|it|mine|ours|they|these|those)\s+(?:\w+\s+){0,2}?(?:typical|normal|standard|usual|high|low|good|bad|reasonable|common|average|right|fair)\b|\bwhat(?:'s| is| are)\s+(?:the\s+)?(?:typical|normal|usual|standard|average|going rate|market rate)\b|\b(?:industry|market)\s+(?:standard|average|rate|norm)\b|\bbest practice\b|\bcompared?\s+(?:to|with)\b|\bwhat do (?:others|other|most|competitors|people|everyone)\b|\bhow do (?:others|we|i) compare\b|\bfor the industry\b|\b(?:typical|normal|usual|common)\s+for\b|\beveryone else\b/i;

/**
 * An unambiguous reference to Solomon's own work.
 *
 * This is what breaks the tie, rather than the order the two patterns are tested
 * in. "Is that the standard source?" matches the world frame on "is that … the
 * standard", but the word SOURCE settles it: they are asking about this pane, and
 * sending that outward would answer a question nobody asked.
 */
const EXPLICIT_WORK_REFERENCE = /\b(?:source|sources|citation|cited|you|your|pane|screen|the extract|that quote)\b/i;

export function classifyInquiry(question: string, pane: EvidencePane): InquiryClassification {
  const q = String(question ?? '').trim();
  if (!q) return { route: 'ABOUT_THIS_PANE', reason: 'Nothing was asked.' };

  const world = ABOUT_THE_WORLD.test(q);
  const work = ABOUT_THE_WORK.test(q);

  // An explicit reference to Solomon's own work wins even against a world frame.
  if (work && (EXPLICIT_WORK_REFERENCE.test(q) || !world)) {
    return { route: 'ABOUT_THIS_PANE', reason: 'This is about the work itself, which I can answer from what is here.' };
  }
  // Otherwise a comparative question goes outward. "Is that typical?" refers to
  // the pane grammatically, but answering it from the pane would just restate the
  // number being asked about.
  if (world) {
    return { route: 'NEEDS_LOOKUP', reason: 'This asks how it compares to the wider picture, which is not on the pane.' };
  }
  // A pane with sources can usually answer an ambiguous question from them, and
  // the local answer costs nothing and leaks nothing. Preferring it is the safe
  // default; the operator can always ask again more pointedly.
  return sourcesOn(pane).length > 0
    ? { route: 'ABOUT_THIS_PANE', reason: 'I have sources on this pane, so I looked there first.' }
    : { route: 'NEEDS_LOOKUP', reason: 'Nothing on the pane answers this, so I looked it up.' };
}

export interface PaneSource { url: string; title?: string; extract?: string }

/**
 * Sources a pane has accumulated, from any frame that carried them.
 *
 * DE-DUPLICATED BY URL, because a pane legitimately attaches the same source list
 * to more than one frame — runInquiry itself does, once when it finishes reading
 * and once on the answer. Without this, every inquiry that went to the network
 * reported exactly twice the sources it had, and answerFromPane turned that
 * inflated number into a sentence said to the operator: "that came from 6
 * sources" when there were three. A count stated to someone acting on it has to
 * be the real count.
 */
export function sourcesOn(pane: EvidencePane): PaneSource[] {
  const byUrl = new Map<string, PaneSource>();
  for (const frame of pane?.frames ?? []) {
    const raw = frame.detail?.sources;
    if (!Array.isArray(raw)) continue;
    for (const entry of raw) {
      const source = entry as Record<string, unknown>;
      const url = String(source?.url ?? '').trim();
      if (!url) continue;
      const extract = String(source?.extract ?? source?.content ?? '').trim() || undefined;
      const existing = byUrl.get(url);
      // Keep the richest copy: a later frame may carry a fuller extract than the
      // one attached when the source was first seen.
      if (!existing || (extract && extract.length > (existing.extract?.length ?? 0))) {
        byUrl.set(url, { url, title: String(source?.title ?? '').trim() || existing?.title, extract: extract ?? existing?.extract });
      }
    }
  }
  return [...byUrl.values()];
}

/**
 * Answer from what the pane already holds.
 *
 * Reports the pane's own history: what it did, what it used, and — where the
 * frames carried them — the sources behind it. This is a RECOUNTING, not a
 * synthesis, which is why it cannot be wrong in the way a generated answer can.
 */
export function answerFromPane(pane: EvidencePane, question: string): { answer: string; sources: PaneSource[]; grounded: boolean } {
  const sources = sourcesOn(pane);
  const evidence = [...(pane.frames ?? [])].reverse().find((f) => f.detail?.evidence)?.detail?.evidence as
    | { cards?: Array<{ label: string; value: string; sourceLabel: string }> }
    | undefined;

  if (evidence?.cards?.length) {
    // A PROJECT pane answers from its own cards, each of which already carries
    // where its value came from — which IS the provenance question, answered.
    const known = evidence.cards.filter((c) => c.value);
    const terms = substantiveTerms(question);
    const relevant = terms.length > 0
      ? known.filter((c) => terms.some((t) => `${c.label} ${c.value}`.toLowerCase().includes(t)))
      : known;

    if (relevant.length > 0) {
      return {
        answer: relevant.slice(0, 4).map((c) => `${c.label}: ${c.value} — ${c.sourceLabel}.`).join(' '),
        sources: [],
        grounded: true,
      };
    }

    // NO CARD MATCHED. The earlier version discarded the empty filter result and
    // returned EVERY card instead, with grounded set true and the pane settling
    // DONE — so asking about something the project does not cover produced a
    // confident dump of unrelated values, and the honest admission below was
    // unreachable for any project with a single filled card.
    //
    // Listing what IS held is still useful; claiming it answers the question is
    // not. The two are separated here rather than conflated.
    if (terms.length > 0 && known.length > 0) {
      return {
        answer: `Nothing on this build covers that. What I do have is: ${known.slice(0, 4).map((c) => c.label.toLowerCase()).join(', ')}.`,
        sources: [],
        grounded: false,
      };
    }

    // No terms to filter on — the question was too vague to aim at a card, so
    // showing the state of the build is a fair reading of it.
    if (known.length > 0) {
      return {
        answer: known.slice(0, 4).map((c) => `${c.label}: ${c.value} — ${c.sourceLabel}.`).join(' '),
        sources: [],
        grounded: true,
      };
    }
  }

  if (sources.length > 0) {
    const listed = sources.slice(0, 4).map((s) => s.title || s.url).join(', ');
    return {
      answer: `That came from ${sources.length} source${sources.length === 1 ? '' : 's'}: ${listed}.`,
      sources: sources.slice(0, 4),
      grounded: true,
    };
  }

  const last = pane.frames?.at(-1)?.text;
  return {
    answer: last
      ? `All I have on this pane is what it has done so far — the last step was: ${last}. Nothing on it records a source for that.`
      : 'That pane has not recorded anything I can answer from yet.',
    sources: [],
    // NOT grounded. This is an admission, and it must not be counted as an answer.
    grounded: false,
  };
}

/** Terms that must never leave, regardless of how the question was phrased. */
const POSSESSIVE = /\b(?:my|our|mine|ours|we|us|i)\b/gi;
const FIGURE = /(?:\$|usd\s*|£|€)\s*\d[\d.,]*|\b\d[\d.,]*\s*(?:%|percent|dollars?|usd)\b|\b\d[\d.,]*\b/gi;

/**
 * ── SPELLED-OUT FIGURES ARE STILL FIGURES ────────────────────────────────────
 *
 * Every alternative in FIGURE requires an ASCII digit, and leaksOperatorData
 * tested /\d/. So "is forty-one dollars a case high" carried the operator's price
 * out of the machine in words, and the last-ditch check reported the query clean
 * because it contained no digit character.
 *
 * This is a VOICE-FIRST surface. An operator speaking a price is the primary
 * input path, and speech-to-text writes numbers as words as often as not — so
 * the digit-only defence was blind on exactly the channel it most needed to
 * cover.
 *
 * Matching is deliberately restricted to QUANTITIES rather than every number
 * word. "One of the sources" and "the second one" are ordinary speech, and
 * stripping every "one" would gut the query. A number word counts only when it
 * is part of a multi-word number, carries a magnitude, or is attached to money,
 * a percentage or a unit of sale.
 */
const NUMBER_WORD =
  '(?:zero|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|thirty|forty|fourty|fifty|sixty|seventy|eighty|ninety)';
const MAGNITUDE = '(?:hundred|thousand|million|billion|grand|dozen)';
const MONEY_UNIT =
  '(?:dollars?|bucks?|quid|pounds?|euros?|cents?|pence|percent|per ?cent|k\\b|a case|per case|a unit|per unit|an hour|per hour|a pound|per pound|a kilo|per kilo)';

const SPELLED_QUANTITY = new RegExp(
  [
    // two or more number words, hyphenated or spaced: "forty-one", "twenty five"
    `\\b${NUMBER_WORD}(?:[\\s-]+(?:and[\\s-]+)?(?:${NUMBER_WORD}|${MAGNITUDE}))+\\b`,
    // any number word carrying a magnitude: "five thousand", "a dozen"
    `\\b(?:${NUMBER_WORD}|a|an)[\\s-]+${MAGNITUDE}\\b`,
    // a number word attached to money, a percentage or a unit of sale
    `\\b${NUMBER_WORD}[\\s-]+${MONEY_UNIT}`,
    `\\b${MAGNITUDE}[\\s-]+${MONEY_UNIT}`,
  ].join('|'),
  'gi',
);

/**
 * Rebuild the question as something safe to send.
 *
 * REBUILT, not forwarded. Stripping is applied to the terms that survive rather
 * than editing the operator's sentence, because an edited sentence keeps its
 * shape — "is $47 a case high for my supplier" minus the figure is still a
 * sentence about their supplier arrangement, and it is the shape that carries
 * the position, not only the number.
 */
export function sanitizeInquiryQuery(question: string, subject?: string): string {
  // SPELLED QUANTITIES FIRST. Stripping digits before words would leave
  // "forty-one dollars" untouched, and removing the money word first would leave
  // a bare "forty-one" that no later pass recognises as a figure.
  const strip = (value: string) => String(value ?? '')
    .replace(SPELLED_QUANTITY, ' ')
    .replace(FIGURE, ' ')
    .replace(POSSESSIVE, ' ');

  const terms = substantiveTerms(strip(question)).filter((t) => !/^\d+$/.test(t));
  const subjectTerms = subject ? substantiveTerms(strip(subject)) : [];
  // The subject supplies context the question may omit ("is that typical?" says
  // nothing about tomatoes), capped so the query stays a question rather than
  // becoming a fingerprint of the operator's screen.
  const merged = [...new Set([...terms, ...subjectTerms])].slice(0, 6);
  return merged.join(' ').trim();
}

/**
 * Does this query still carry anything of the operator's?
 *
 * Asserted in tests rather than trusted. A leak would not announce itself, and
 * this is the one string in the module that crosses the boundary.
 */
export function leaksOperatorData(query: string): string[] {
  const leaks: string[] = [];
  // A FIGURE, not any digit character.
  //
  // This used to be /\d/ on the ALREADY-SANITISED query, which is the failure
  // this codebase has now produced three times: a gate re-deriving its answer
  // from its own correct output and reading that as a fault. FIGURE only strips
  // digit runs at word boundaries, so a digit inside a word survives on purpose —
  // and "co2 emissions", "mp4 encoding", "3d render", "h2o" then tripped the
  // check and refused a lookup carrying nothing of the operator's at all.
  //
  // From the outside that is indistinguishable from a working gate: it says the
  // query contained their data, it did not, and the operator is told a privacy
  // rule stopped a search that was always safe.
  if (/(?:^|\s)\d[\d.,]*(?:\s|$)/.test(query)) leaks.push('a numeric value');
  if (/[$£€]/.test(query)) leaks.push('a currency amount');
  if (SPELLED_QUANTITY.test(query)) leaks.push('a figure written in words');
  // SPELLED_QUANTITY is a /g/ regex and .test advances lastIndex — a shared
  // stateful regex silently alternating between true and false across calls is
  // its own class of bug, and this one guards egress.
  SPELLED_QUANTITY.lastIndex = 0;
  if (/\b(?:my|our|mine|ours|we|us)\b/i.test(query)) leaks.push('a possessive');
  return leaks;
}

export interface InquiryResult {
  paneId: string;
  route: InquiryRoute;
  answer: string;
  grounded: boolean;
  sources: PaneSource[];
  /** What actually left the machine, so it is inspectable rather than implied. */
  outboundQuery?: string;
  status: 'DONE' | 'FAILED';
}

export interface RunInquiryInput {
  paneId: string;
  parentPaneId: string;
  question: string;
  tenantId: string;
  userId: string;
  env?: NodeJS.ProcessEnv;
  /** Test seam. */
  retrieve?: (query: string) => Promise<Array<{ url: string; title?: string; content: string }>>;
  now?: () => number;
}

/**
 * Run an inquiry to completion on its own pane.
 *
 * NEVER touches the parent. It reads the parent's frames to know what is being
 * asked about and writes exclusively to its own pane — the same discipline
 * branchInquiry() enforces at the structural level, held here where the work
 * actually happens and where it would be easiest to lose.
 *
 * Every exit settles the pane. A pane left RUNNING forever is indistinguishable
 * on screen from work still in progress, which would make an inquiry that
 * crashed look like one that is thinking.
 */
export async function runInquiry(input: RunInquiryInput): Promise<InquiryResult> {
  const { paneId, parentPaneId, question } = input;
  const parent = getPane(parentPaneId);

  if (!parent) {
    const answer = 'The pane this was about is no longer on the wall, so there is nothing to look into.';
    pushFrame(paneId, answer);
    settlePane(paneId, 'FAILED', answer);
    return { paneId, route: 'ABOUT_THIS_PANE', answer, grounded: false, sources: [], status: 'FAILED' };
  }

  try {
    const classification = classifyInquiry(question, parent);
    pushFrame(paneId, classification.reason);

    if (classification.route === 'ABOUT_THIS_PANE') {
      const local = answerFromPane(parent, question);
      pushFrame(paneId, local.answer, local.sources.length > 0 ? { sources: local.sources } : undefined);
      // An honest "I do not have that" is a FAILED inquiry, not a DONE one. It
      // did not answer the question, and a green pane saying so would be the
      // fake-success signal this runtime keeps finding in itself.
      settlePane(paneId, local.grounded ? 'DONE' : 'FAILED', local.grounded ? undefined : 'Nothing on the pane answered it.');
      return { paneId, route: 'ABOUT_THIS_PANE', answer: local.answer, grounded: local.grounded, sources: local.sources, status: local.grounded ? 'DONE' : 'FAILED' };
    }

    const outboundQuery = sanitizeInquiryQuery(question, parent.title);
    if (!outboundQuery) {
      const answer = 'I could not turn that into a question I can safely look up without carrying your details into it.';
      pushFrame(paneId, answer);
      settlePane(paneId, 'FAILED', answer);
      return { paneId, route: 'NEEDS_LOOKUP', answer, grounded: false, sources: [], status: 'FAILED' };
    }

    // BELT AND BRACES. sanitizeInquiryQuery is tested, but a leak here is
    // unrecoverable — the query is already gone — so it is checked again at the
    // moment of use rather than trusted from a unit test.
    const leaks = leaksOperatorData(outboundQuery);
    if (leaks.length > 0) {
      const answer = `I stopped before looking that up: the query still carried ${leaks.join(' and ')}, and I will not send that out.`;
      pushFrame(paneId, answer);
      settlePane(paneId, 'FAILED', answer);
      return { paneId, route: 'NEEDS_LOOKUP', answer, grounded: false, sources: [], outboundQuery, status: 'FAILED' };
    }

    // THE LIBRARY FIRST. Same rule as every other lookup: if it is already on
    // the machine, verified, there is no reason to reach out.
    pushFrame(paneId, `Checking your source area for: ${outboundQuery}`, { outboundQuery });
    const local = await researchCorpusFirst({
      query: outboundQuery, tenantId: input.tenantId, env: input.env, now: input.now,
    });
    pushFrame(paneId, local.reason);

    const found: PaneSource[] = local.passages.map((p: CorpusPassage) => ({
      url: p.document.path ?? p.document.sourceId,
      title: p.document.title,
      extract: p.extract,
    }));

    if (local.networkNeeded) {
      pushFrame(paneId, `Searching: ${outboundQuery}`, { outboundQuery });
      const retrieve = input.retrieve ?? (async (q: string) => {
        const result = await retrieveViaLocalBoundary({
          query: q, tenantId: input.tenantId, userId: input.userId,
          purpose: 'operator inquiry about evidence on the console (generic lookup, no operator data)',
          limit: 6, env: input.env,
        });
        return result.ok ? result.results.map((r) => ({ url: r.url, title: r.title, content: r.content })) : [];
      });
      const hits = await retrieve(outboundQuery);
      for (const hit of hits) {
        if (hit?.url && hit?.content) found.push({ url: hit.url, title: hit.title, extract: hit.content });
      }
      pushFrame(paneId, `Read ${hits.length} result${hits.length === 1 ? '' : 's'}.`, { sources: found });
    }

    if (found.length === 0) {
      const answer = 'I looked and could not find anything solid enough to tell you. I would rather say that than guess.';
      pushFrame(paneId, answer);
      settlePane(paneId, 'FAILED', answer);
      return { paneId, route: 'NEEDS_LOOKUP', answer, grounded: false, sources: [], outboundQuery, status: 'FAILED' };
    }

    // REPORTED, NOT SYNTHESISED. The strongest extract is quoted and attributed
    // rather than blended into a claim of Solomon's own — a synthesis across
    // snippets is exactly where a confident wrong answer comes from, and the
    // operator can read the source and judge for themselves.
    // RANKED BY RELEVANCE, NOT BY LENGTH.
    //
    // This sorted on extract.length and took the longest. Length is not a proxy
    // for relevance — it is close to a proxy for boilerplate, because the longest
    // block on a page is usually navigation, terms of service or a footer. The
    // longest blob available was quoted verbatim, attributed by name, and
    // returned DONE with grounded true.
    const queryTerms = substantiveTerms(outboundQuery);
    const scored = found
      .filter((s) => s.extract)
      .map((s) => ({ source: s, score: relevance(s.extract!, queryTerms) }))
      .sort((a, b) => b.score - a.score || b.source.extract!.length - a.source.extract!.length);

    // A source carrying NONE of the question's terms is not an answer to it.
    // Quoting one anyway is how a confident irrelevant answer gets produced out
    // of machinery that is otherwise working correctly.
    const best = scored[0]?.score ? scored[0].source : undefined;

    // COUNTED, NOT CORROBORATED. An earlier draft of this line said "N sources
    // agreed" — which the code does not establish and never checked. It counts.
    // Saying "agreed" would have been a claim of corroboration invented at the
    // point of phrasing, which is the cardinal sin here and is exactly how a
    // confident wrong answer gets built out of correct machinery.
    const answer = best
      ? `From ${best.title || best.url}: ${quoteAround(best.extract!, queryTerms, 240)}${found.length > 1 ? ` I found ${found.length} sources in total and have not checked whether they agree — they are on the pane.` : ''}`
      : `I found ${found.length} source${found.length === 1 ? '' : 's'}, but none of them actually address what you asked. They are on the pane if you want to look.`;

    pushFrame(paneId, answer, { sources: found.slice(0, 6) });
    settlePane(paneId, best ? 'DONE' : 'FAILED', best ? undefined : 'Sources carried no usable text.');
    return { paneId, route: 'NEEDS_LOOKUP', answer, grounded: Boolean(best), sources: found.slice(0, 6), outboundQuery, status: best ? 'DONE' : 'FAILED' };
  } catch (error) {
    // A failed inquiry must never take down the work it was asked about, and must
    // never leave its own pane spinning.
    const answer = `That inquiry did not complete: ${error instanceof Error ? error.message : 'unknown error'}.`;
    pushFrame(paneId, answer);
    settlePane(paneId, 'FAILED', answer);
    return { paneId, route: 'NEEDS_LOOKUP', answer, grounded: false, sources: [], status: 'FAILED' };
  }
}

/** How many of the question's terms this text actually carries. */
function relevance(extract: string, terms: string[]): number {
  if (terms.length === 0) return 0;
  const body = String(extract).toLowerCase();
  return terms.filter((t) => body.includes(t)).length;
}

/**
 * Quote the part of an extract that CONTAINS the match.
 *
 * ── THE BUG THIS REPLACES ────────────────────────────────────────────────────
 *
 * The old code called trimToSentence(extract, 240), which returns the FIRST 240
 * characters. Corpus extracts are built by extractAround as a 480-character
 * window centred on the matched term — so whenever the match sits at least 240
 * characters into the document, the term is at index 240 of the extract and the
 * first 240 characters are, by construction, exactly the text BEFORE it.
 *
 * The quoted sentence — the whole of what the operator reads as the answer,
 * attributed by name and returned with grounded true — could therefore contain
 * none of what was asked about. It was not a weak answer; it was the wrong half
 * of the right page, presented confidently.
 *
 * So the window is centred on the earliest matched term and then trimmed back to
 * sentence boundaries, rather than taken from the start.
 */
function quoteAround(extract: string, terms: string[], max: number): string {
  const flat = String(extract).replace(/\s+/g, ' ').trim();
  if (flat.length <= max) return flat;

  const lower = flat.toLowerCase();
  const hits = terms.map((t) => lower.indexOf(t)).filter((i) => i >= 0);
  const anchor = hits.length > 0 ? Math.min(...hits) : 0;

  // Start at the beginning of the SENTENCE CONTAINING the match, not at a
  // boundary before the window. Backing off to the previous full stop and then
  // trimming to the last full stop inside the window can drop the match out of
  // both ends — which is how the first attempt at this fix still quoted the lead
  // paragraph of a document whose answer was 400 characters further in.
  const preceding = flat.slice(0, anchor).lastIndexOf('. ');
  let start = preceding >= 0 ? preceding + 2 : 0;
  // If the match sits deep inside one very long sentence, fall back to a window
  // rather than starting a quote hundreds of characters before the point.
  if (anchor - start > max * 0.5) start = Math.max(0, anchor - Math.floor(max / 4));

  const slice = flat.slice(start, start + max);
  const anchorInSlice = anchor - start;
  const stop = Math.max(slice.lastIndexOf('. '), slice.lastIndexOf('! '), slice.lastIndexOf('? '));
  // Trim to a sentence end ONLY if that still leaves the match inside the quote.
  const body = stop > anchorInSlice && stop > max * 0.4 ? slice.slice(0, stop + 1) : `${slice.trimEnd()}…`;
  return start > 0 ? `…${body}` : body;
}
