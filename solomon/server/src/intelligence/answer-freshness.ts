// FRESHEST FIGURE, QUOTED ONCE — "What's the current population of Phoenix?" should lead with the
// newest official estimate, and never quote the same sentence twice.
//
// Measured 2026-09-23 (sbench research runs): the answer led with "an estimated population of 1.7
// million people as of July 2024" — rounded and a vintage behind the Census Bureau's July 2025
// estimate (1,665,481) — and quoted that sentence TWICE, from two sites that syndicate the same copy.
// A later run grounded on Wikipedia prose that never states the figure (it lives in the infobox) and
// quoted "Phoenix has the largest urban Native American population in Arizona." instead.
//
// Three reorder-only / query-only levers — none admits a passage the existing gates rejected:
//   1. A "current figure" question with no official source in the first pass gets ONE extra search for
//      the official estimate, so a statistics agency's page is at least a candidate.
//   2. The newest-dated passage is retained and leads (after OFFICIAL, which still anchors).
//   3. Identical sentences from different sources collapse to one quote; every source stays listed.

const CURRENT_CUE = /\b(?:current(?:ly)?|latest|most\s+recent|newest|now|today|this\s+year|as\s+of|up[- ]to[- ]date)\b/i;
const FIGURE_NOUN = /\b(?:population|residents|unemployment|inflation|interest\s+rate|mortgage\s+rate|minimum\s+wage|median|average|gdp|price|cost|rate|number\s+of|how\s+many|how\s+much)\b/i;
const QUESTION_LEAD = /^\s*(?:what(?:'s|\s+is|\s+are)?|how\s+(?:many|much|big|large)|tell\s+me|give\s+me)\b/i;

/** A question asking for a figure that changes over time, where the newest official number is the answer. */
export function isCurrentFigureQuestion(question: string): boolean {
  const q = String(question || '');
  return QUESTION_LEAD.test(q) && FIGURE_NOUN.test(q) && (CURRENT_CUE.test(q) || /\b(?:population|unemployment|inflation|minimum\s+wage)\b/i.test(q));
}

/** The one extra query for a current figure whose first pass found no official source. */
export function officialFigureQuery(compiledQuery: string): string {
  return `${compiledQuery} official estimate`;
}

/** The latest year a passage speaks about (1900..next year), or null — "as of July 2024" → 2024. */
export function passageYear(text: string, now: Date = new Date()): number | null {
  const max = now.getUTCFullYear() + 1;
  const years = (String(text || '').match(/\b(?:19|20)\d{2}\b/g) ?? []).map(Number).filter((y) => y >= 1900 && y <= max);
  return years.length ? Math.max(...years) : null;
}

const normalize = (t: string) => String(t || '').toLowerCase().replace(/[^a-z0-9%$]+/g, ' ').replace(/\s+/g, ' ').trim();

/** Collapse passages whose text is the same sentence (syndicated copy) — first one wins. */
export function collapseDuplicatePassages<T extends { text: string }>(passages: T[]): T[] {
  const seen = new Set<string>();
  return passages.filter((p) => {
    const key = normalize(p.text);
    if (!key || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/**
 * For a current-figure question, make sure the NEWEST dated passage survives the cap and leads.
 * `kept` is the capped set, `pool` everything that cleared the gates. Reorder/swap only among passages
 * that already cleared the gates — nothing new is admitted.
 */
export function freshestFirst<T extends { text: string }>(kept: T[], pool: T[], now: Date = new Date()): T[] {
  const dated = pool.map((p) => ({ p, y: passageYear(p.text, now) })).filter((x): x is { p: T; y: number } => x.y !== null);
  if (dated.length === 0) return kept;
  const newestYear = Math.max(...dated.map((x) => x.y));
  const newest = dated.filter((x) => x.y === newestYear).map((x) => x.p);
  let result = [...kept];
  const keptHasNewest = result.some((p) => newest.includes(p));
  if (!keptHasNewest && result.length > 0) result = [...result.slice(0, -1), newest[0]!]; // swap in, never grow the set
  return [...result.filter((p) => newest.includes(p)), ...result.filter((p) => !newest.includes(p))];
}
