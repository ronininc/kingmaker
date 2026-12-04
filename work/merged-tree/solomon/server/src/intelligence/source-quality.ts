// SOURCE QUALITY — judging a page by what it IS, not by what it says about itself.
//
// Retrieval was returning a Stack Exchange thread about tipping and a personal
// finance question about bankruptcy for a restaurant pricing question, and
// treating them exactly like a trade publication. Keyword relevance cannot tell
// those apart: all of them contain "restaurant" and "prices".
//
// This classifies a source from its URL and title alone — cheap, deterministic,
// and done BEFORE fetching, so a bad candidate costs nothing.
//
// ── DEMOTE, DO NOT SILENTLY DROP ─────────────────────────────────────────────
//
// Every class is REPORTED rather than quietly filtered. An operator who asks a
// niche question may have nothing but forum posts available, and answering "I
// found nothing" would be worse than answering "the only sources are forum
// threads, treat them accordingly". Ranking changes what is read first; the
// receipt says what was read.
//
// ── LATERAL, NOT SELF-REPORTED ───────────────────────────────────────────────
//
// Nothing here trusts a page's own claims about itself. "Industry-leading" and
// "trusted by 10,000 operators" are marketing strings any page can print. The
// signals used are structural: what kind of site is it, is it selling the thing
// being asked about, is it a listicle built for search traffic.

export type SourceClass =
  | 'USER_FORUM'        // Q&A and discussion — real experience, no editing
  | 'SEO_LISTICLE'      // built for search traffic rather than for a reader
  | 'VENDOR'            // sells the thing the question is about
  | 'REFERENCE'         // encyclopaedic
  | 'PUBLICATION'       // trade press, editorial, institutional
  | 'OFFICIAL'          // primary/official record — govt, regulator, standards/intergovernmental body
  | 'UNKNOWN';

export interface SourceAssessment {
  sourceClass: SourceClass;
  /** Higher reads first. Deliberately coarse — five bands, not a score. */
  rank: number;
  /** Plain reason, shown to the operator so they can disagree. */
  note: string;
}

const FORUM_HOSTS = /(?:stackexchange|stackoverflow|reddit|quora|answers\.|forum\.|\.forums?\.|discourse\.|tripadvisor|yelp)/i;
const FORUM_PATHS = /\/(?:questions?|forum|thread|topic|discussion|comments)\//i;

const REFERENCE_HOSTS = /(?:wikipedia\.org|britannica\.com|investopedia\.com|\.edu$)/i;

// ── OFFICIAL / PRIMARY-RECORD SOURCES ────────────────────────────────────────
// Governments, regulators, and intergovernmental bodies are the RELEASERS OF THE
// OFFICIAL STORY. This elevates their DISPLAY WEIGHT — they anchor the evidence as
// the official record and lead the center box — because the official account of an
// event holds more value to the operator than a blog's. It deliberately does NOT
// make their claim TRUE: truth is decided by cross-source synthesis (agreement and
// contradiction across every side), never by a hostname. assessAuthority() in
// source-attribution.ts is intentionally left untouched — weight is presentation,
// not verdict. The official story is shown prominently AND cross-checked against
// all other viewpoints; where it diverges from the pattern, that divergence shows.
// Exempt from the news-demotion below (rankSources only demotes REFERENCE): a
// regulator's account of a breaking event IS the primary news, not stale reference.
const OFFICIAL_HOSTS = /(?:\.gov(?:\.[a-z]{2})?$|\.mil$|(?:^|\.)(?:who\.int|un\.org|europa\.eu|icao\.int|iso\.org|imf\.org|worldbank\.org|nato\.int|oecd\.org)$)/i;

// Listicle URLs are unusually recognisable: a number in the slug plus a superlative.
const LISTICLE = /\/(?:\d+[- ](?:best|top|ways|tips|reasons|things)|(?:best|top)[- ]\d+)/i;
const LISTICLE_TITLE = /^\s*\d+\s+(?:best|top|ways|tips|reasons|things|steps)\b/i;

/**
 * A vendor page for the SUBJECT of the question. Detected from the question's own
 * terms appearing in a product/pricing path — a payments company writing about
 * menu pricing is selling something adjacent to the answer.
 */
const VENDOR_PATHS = /\/(?:pricing|plans|product|features|solutions|demo|signup|sign-up|get-started)(?:\/|$)/i;

// Login-walled, JS-only social hosts render almost NO text to an identity-encoded server-side fetch, yet
// they cost a full page-read slot and are slow — instagram.com/buhduhbuhduh and youtube.com burned the
// reach-out budget for zero usable content. Bury them below every real text source (rank 0 sorts last) so
// the read budget fills with fetchable articles first. They are not dropped, so a genuinely video-first
// answer can still fall back to them via the snippet path.
const HEAVY_JS_HOSTS = /(?:^|\.)(?:instagram\.com|facebook\.com|tiktok\.com|youtube\.com|youtu\.be|x\.com|twitter\.com|threads\.net|pinterest\.com)$/i;

export function assessSource(input: { url: string; title?: string }): SourceAssessment {
  const url = String(input.url ?? '');
  const title = String(input.title ?? '');
  let host = '';
  let path = '';
  try {
    const parsed = new URL(url);
    host = parsed.hostname.toLowerCase();
    path = parsed.pathname.toLowerCase();
  } catch {
    return { sourceClass: 'UNKNOWN', rank: 1, note: 'The URL could not be parsed, so nothing is known about this source.' };
  }

  if (HEAVY_JS_HOSTS.test(host)) {
    return { sourceClass: 'VENDOR', rank: 0, note: 'A login-walled or JS-only social host that yields little readable text to a server-side fetch — read last so real articles fill the budget first.' };
  }
  if (OFFICIAL_HOSTS.test(host)) {
    return { sourceClass: 'OFFICIAL', rank: 5, note: 'An official or primary-record source (government, regulator, or intergovernmental body) — the official account. It anchors the evidence and leads, but its claims are cross-checked against every other source, never taken as true on authority alone.' };
  }
  if (REFERENCE_HOSTS.test(host)) {
    return { sourceClass: 'REFERENCE', rank: 4, note: 'Reference or institutional source.' };
  }
  if (FORUM_HOSTS.test(host) || FORUM_PATHS.test(path)) {
    return {
      sourceClass: 'USER_FORUM',
      rank: 1,
      note: 'A forum or Q&A thread — individual experience, not edited or checked. Useful as an anecdote, weak as a general figure.',
    };
  }
  if (LISTICLE.test(path) || LISTICLE_TITLE.test(title)) {
    return {
      sourceClass: 'SEO_LISTICLE',
      rank: 2,
      note: 'A numbered listicle, which is written to rank in search rather than to inform. Treat its figures with suspicion.',
    };
  }
  if (VENDOR_PATHS.test(path)) {
    return {
      sourceClass: 'VENDOR',
      rank: 2,
      note: 'A vendor product or pricing page — it has something to sell in this answer.',
    };
  }
  return { sourceClass: 'PUBLICATION', rank: 3, note: 'Editorial or trade content.' };
}

/**
 * Order candidates best-first WITHOUT dropping any. Stable within a rank, so the
 * provider's own ordering still carries information.
 */
export function rankSources<T extends { url: string; title?: string }>(hits: T[], opts?: { demoteReference?: boolean }): T[] {
  return hits
    .map((hit, index) => {
      const assessed = assessSource(hit);
      // On a news/recency query, a stale encyclopedic REFERENCE (rank 4) must not bury live editorial
      // coverage — demote it below PUBLICATION (3) so today's news wins. Default off (unchanged).
      const rank = (opts?.demoteReference && assessed.sourceClass === 'REFERENCE') ? 2 : assessed.rank;
      return { hit, index, rank };
    })
    .sort((a, b) => b.rank - a.rank || a.index - b.index)
    .map((entry) => entry.hit);
}

/**
 * The operator-facing summary of what the evidence is actually made of. Silence
 * about a weak source mix is the failure this exists to prevent.
 */
export function describeSourceMix(hits: Array<{ url: string; title?: string }>): string {
  if (hits.length === 0) return '';
  const counts = new Map<SourceClass, number>();
  for (const hit of hits) {
    const { sourceClass } = assessSource(hit);
    counts.set(sourceClass, (counts.get(sourceClass) ?? 0) + 1);
  }
  const weak = (counts.get('USER_FORUM') ?? 0) + (counts.get('SEO_LISTICLE') ?? 0) + (counts.get('VENDOR') ?? 0);
  if (weak === 0) return '';
  const parts: string[] = [];
  const forum = counts.get('USER_FORUM') ?? 0;
  const listicle = counts.get('SEO_LISTICLE') ?? 0;
  const vendor = counts.get('VENDOR') ?? 0;
  if (forum > 0) parts.push(`${forum} forum or Q&A thread(s)`);
  if (listicle > 0) parts.push(`${listicle} search-optimised listicle(s)`);
  if (vendor > 0) parts.push(`${vendor} vendor page(s) with something to sell`);
  return `${weak} of ${hits.length} source(s) are weak: ${parts.join(', ')}.`;
}
