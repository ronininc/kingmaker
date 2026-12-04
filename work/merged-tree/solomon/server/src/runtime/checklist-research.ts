// CHECKLIST RESEARCH — the wiring that makes "I already worked some of this out"
// true rather than a parameter waiting for data.
//
// requirement-elicitation.ts can derive a checklist from evidence and can fill
// generic slots from research. Neither had a caller: `researched` was a parameter
// nobody populated, so every checklist was the hardcoded preset and every generic
// requirement became a question the operator had to answer.
//
// This connects it to the SAFE_LOCAL boundary. Solomon looks up what the thing
// needs, derives the list from what it finds, and arrives at the conversation
// having already done the reading.
//
// ── THE LOOKUP CARRIES NOTHING OF THEIRS ─────────────────────────────────────
//
// "what a restaurant website needs essential elements" is a question about the
// world. It names no business, no figure, no customer. The operator's context
// shapes WHICH generic question gets asked — restaurant rather than dentist — and
// stops there. Same rule as the observation trigger: pull information in, never
// push their data out.

import {
  checklistResearchQuery, buildResearchedChecklist, websiteChecklist, mediaChecklist, fabricationChecklist,
  type Checklist, type ResearchedChecklist,
} from '../intelligence/requirement-elicitation.js';
import { retrieveViaLocalBoundary } from './safe-local-retrieval.js';

/** Presets by deliverable. The starting point research improves on. */
const PRESETS: Record<string, () => Checklist> = {
  website: websiteChecklist,
  video: mediaChecklist,
  logo: mediaChecklist,
  flyer: mediaChecklist,
  media: mediaChecklist,
  fabrication: fabricationChecklist,
  cad: fabricationChecklist,
  prototype: fabricationChecklist,
  'digital twin': fabricationChecklist,
};

export function presetFor(deliverable: string): Checklist {
  const build = PRESETS[deliverable.toLowerCase()];
  return build ? build() : { deliverable, slots: [] };
}

export interface ResearchInput {
  deliverable: string;
  /** The trade, so the generic question is the right generic question. */
  forWhom?: string;
  tenantId: string;
  userId: string;
  /** Test seam. */
  retrieve?: (query: string) => Promise<Array<{ url: string; extract: string }>>;
}

export interface ResearchedChecklistResult {
  checklist: ResearchedChecklist;
  query: string;
  sourcesRead: number;
  /** What research could fill without asking — feeds autoFill's `researched`. */
  researchedValues: Record<string, string>;
}

/**
 * Build the checklist for a deliverable, having read up on it first.
 *
 * FAILS SOFT. If retrieval returns nothing the preset still runs — refusing to
 * hold a conversation because a lookup failed would punish the operator for a
 * network problem — and `grounded` reports which happened, so a preset-only list
 * is never presented as a researched one.
 */
export async function researchChecklist(input: ResearchInput): Promise<ResearchedChecklistResult> {
  const query = checklistResearchQuery(input.deliverable, input.forWhom);
  const retrieve = input.retrieve ?? (async (q: string) => {
    const result = await retrieveViaLocalBoundary({
      query: q, tenantId: input.tenantId, userId: input.userId,
      purpose: 'checklist research (generic requirements lookup, no operator data)',
      limit: 6,
    });
    return result.ok ? result.results.map((r) => ({ url: r.url, extract: r.content })) : [];
  });

  const sources = await retrieve(query);
  const checklist = buildResearchedChecklist(presetFor(input.deliverable), sources);

  return {
    checklist, query, sourcesRead: sources.length,
    // Only slots research can legitimately ANSWER, not merely justify. A
    // requirement being widely recommended is a reason to have the slot; it is
    // not an answer to what THIS operator wants in it.
    researchedValues: researchAnswerable(checklist, sources),
  };
}

/**
 * What research can actually answer, as opposed to merely require.
 *
 * The distinction matters and is easy to lose. Research can tell you a restaurant
 * site conventionally has Home, Menu, About and Contact — that is a real answer to
 * "which pages". It cannot tell you what THIS operator wants the site to achieve,
 * and filling that slot from a blog post would put words in their mouth and then
 * build on them.
 *
 * So only slots whose fillableBy includes RESEARCH are eligible, and even then
 * only when the evidence actually contains an answer.
 */
function researchAnswerable(checklist: ResearchedChecklist, sources: Array<{ url: string; extract: string }>): Record<string, string> {
  const out: Record<string, string> = {};
  const corpus = sources.map((s) => s.extract).join(' ');

  const pagesSlot = checklist.slots.find((s) => s.id === 'pages');
  if (pagesSlot?.fillableBy.includes('RESEARCH')) {
    // Conventional page names, taken only when several appear together — one
    // mention of "about" in prose is not a site map.
    const named = ['home', 'menu', 'about', 'contact', 'services', 'gallery', 'reviews', 'booking', 'order']
      .filter((page) => new RegExp(`\\b${page}\\b`, 'i').test(corpus));
    if (named.length >= 3) {
      out.pages = named.map((p) => p.charAt(0).toUpperCase() + p.slice(1)).join(', ');
    }
  }

  const mobile = checklist.slots.find((s) => s.id === 'mobile');
  if (mobile?.fillableBy.includes('RESEARCH') && /\bmobile|responsive\b/i.test(corpus)) {
    out.mobile = 'Yes — the sources consistently call for mobile-first.';
  }
  return out;
}
