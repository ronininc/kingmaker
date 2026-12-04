// CANONICAL ARTICLE — read the subject's own encyclopedia article first.
//
// A specific fact about a named thing ("how deep is the Grand Canyon", "what is the population of Tokyo",
// "how tall is the Burj Khalifa") is stated in the lead of that thing's own article. Search ranking does not
// reliably return it: Wikipedia's full-text search for "deep grand canyon" ranked the Skywalk, the Grand
// Canyon of the Yellowstone and the Grand Canyon of Greenland above "Grand Canyon", and the population
// question went to a figure search that returned generic "world population" pages that never say Tokyo.
//
// So the question's SUBJECT is resolved to an exact article title (redirects followed, disambiguation pages
// refused) and that article joins the read set first. Keyless, one small API call over the same governed
// fetcher, fails soft to null — search still runs exactly as before.
import type { FetchOutcome } from '../runtime/native-web-fetch.js';

// What the question asks ABOUT the subject, not the subject itself.
const ATTRIBUTE_WORDS = new Set([
  'population', 'height', 'length', 'depth', 'width', 'area', 'size', 'elevation', 'altitude', 'weight', 'mass',
  'age', 'capital', 'distance', 'temperature', 'speed', 'cost', 'price', 'founder', 'president', 'ceo', 'currency',
  'language', 'languages', 'tall', 'long', 'high', 'deep', 'wide', 'far', 'big', 'heavy', 'old', 'many', 'much',
  'large', 'official', 'current', 'total', 'exact', 'approximate',
]);
const FILLER = new Set(['the', 'a', 'an', 'of', 'is', 'are', 'was', 'were', 'how', 'what', 'whats', 'who', 'which', 'when',
  'where', 'does', 'do', 'did', 'in', 'on', 'at', 'for', 'to', 'people', 'live', 'lives', 'there', 'it', 's',
  // The verb of a "who won / who founded" question is the attribute, not part of the subject's title.
  'won', 'win', 'wins', 'winner', 'founded', 'invented', 'built', 'designed', 'wrote', 'discovered', 'directed', 'owns', 'leads', 'runs']);
// A superlative or ranking question has no single subject article ("the tallest mountain IN Arizona").
const RANKING = /\b(tallest|highest|largest|biggest|longest|oldest|youngest|smallest|deepest|fastest|richest|busiest|most|least|best|worst|first|last|top)\b/i;

/** The named subject of a specific-fact question, title-cased, or null when there is not one clear subject. */
export function subjectOfQuestion(question: string): string | null {
  const q = String(question ?? '').trim();
  if (!q || RANKING.test(q)) return null;
  const words = q.replace(/[’']/g, '').replace(/[?.!,]/g, ' ').split(/\s+/).filter(Boolean);
  const kept = words.filter((w) => !FILLER.has(w.toLowerCase()) && !ATTRIBUTE_WORDS.has(w.toLowerCase()));
  if (kept.length === 0 || kept.length > 5) return null;
  return kept.map((w) => (/^[a-z]/.test(w) ? w[0]!.toUpperCase() + w.slice(1) : w)).join(' ');
}

// Attributes that are articles in their own right when joined to the subject: "Speed of light", "Capital of
// Japan", "President of France". The bare subject ("Light") is the wrong article for those (live, 2026-10-18).
const PHRASE_ATTRIBUTES = 'population|height|length|depth|area|elevation|capital|speed|currency|language|president|ceo|founder|history|economy|climate|geography|flag|anthem|mayor|governor';

/** An attribute as the first word of a title: "CEO", "Speed". */
function titleWord(word: string): string {
  const w = word.toLowerCase();
  return w.length <= 3 ? w.toUpperCase() : `${w[0]!.toUpperCase()}${w.slice(1)}`;
}

/** "the speed of light" → "Speed of light": the attribute-of-subject phrase, tried as an article title before the
 *  bare subject. Null when the question has no "<attribute> of <subject>" phrase. */
export function attributeArticleOf(question: string): string | null {
  const q = String(question ?? '').trim().replace(/[?.!]+$/, '');
  // "what language do they speak in Brazil" → "Language of Brazil" (a redirect to "Languages of Brazil"). A phrase
  // with no article ("Currency of Japan") costs nothing: the lookup is the same single call, and the bare subject wins.
  const uses = q.match(new RegExp(`\\bwhat\\s+(${PHRASE_ATTRIBUTES})\\s+(?:does|do|is|are)\\s+(?:(?:they|people|you)\\s+(?:speak|use)\\s+in\\s+(?:the\\s+)?([A-Za-z][A-Za-z' -]{1,40})|(?:the\\s+)?([A-Za-z][A-Za-z' -]{1,40}?)\\s+(?:use|speak|have))$`, 'i'));
  if (uses) {
    const subject = (uses[2] ?? uses[3] ?? '').trim();
    if (subject && subject.split(/\s+/).length <= 4) return `${titleWord(uses[1]!)} of ${subject}`;
  }
  const m = q.match(new RegExp(`\\b(${PHRASE_ATTRIBUTES})\\s+of\\s+(?:the\\s+)?([A-Za-z][A-Za-z' -]{1,40})$`, 'i'));
  if (!m) return null;
  const subject = m[2]!.trim();
  if (subject.split(/\s+/).length > 4) return null;
  return `${titleWord(m[1]!)} of ${subject}`;
}

/** The subject and its shorter variants, most specific first: a trailing verb or attribute the word lists
 *  do not know ("when did the Berlin Wall FALL" → "Berlin Wall Fall") must not lose the article. */
export function subjectCandidates(subject: string): string[] {
  const words = subject.split(/\s+/).filter(Boolean);
  const out = [words.join(' ')];
  if (words.length >= 2) out.push(words.slice(0, -1).join(' '), words.slice(1).join(' '));
  if (words.length >= 3) out.push(words.slice(0, -2).join(' '));
  return [...new Set(out.filter(Boolean))];
}

export interface CanonicalArticle {
  url: string;
  title: string;
  /** Resolved from the attribute phrase ("Capital of Canada" → "Ottawa"): the page names the answer even though
   *  its title shares no word with the question. */
  viaAttribute?: boolean;
  /** With an attribute article, the subject's own article too: "Capital of Japan" is about where the capital has
   *  been and what law says; "Japan" states plainly that the capital city is Tokyo. Both are read. */
  alsoRead?: CanonicalArticle;
}

/**
 * Resolve a subject to its Wikipedia article: exact title, redirects followed ("2022 World Cup" → "2022 FIFA
 * World Cup"), missing pages and disambiguation pages refused. Never throws.
 */
export async function findCanonicalArticle(
  subject: string,
  get: (url: string) => Promise<FetchOutcome>,
  /** A more specific title to try first ("Speed of light" before "Light"); see attributeArticleOf. */
  first?: string | null,
): Promise<CanonicalArticle | null> {
  try {
    // ONE call for the subject and its shorter variants; the most specific that resolves wins.
    const candidates = [...new Set([...(first ? [first] : []), ...subjectCandidates(subject)])];
    const r = await get(
      `https://en.wikipedia.org/w/api.php?action=query&titles=${encodeURIComponent(candidates.join('|'))}&redirects=1&prop=pageprops&ppprop=disambiguation&format=json`,
    );
    if (!r.ok) return null;
    type Page = { title?: string; missing?: string; invalid?: string; pageprops?: Record<string, unknown> };
    const parsed = JSON.parse(r.body) as { query?: { pages?: Record<string, Page>; normalized?: Array<{ from: string; to: string }>; redirects?: Array<{ from: string; to: string }> } };
    const pages = Object.values(parsed.query?.pages ?? {});
    const follow = (title: string): string => {
      let t = title;
      for (const n of parsed.query?.normalized ?? []) if (n.from === t) t = n.to;
      for (const d of parsed.query?.redirects ?? []) if (d.from === t) t = d.to;
      return t;
    };
    const resolve = (candidate: string): CanonicalArticle | null => {
      const page = pages.find((p) => p.title === follow(candidate));
      if (!page || 'missing' in page || 'invalid' in page || !page.title) return null;
      if (page.pageprops && 'disambiguation' in page.pageprops) return null;
      return { title: page.title, url: `https://en.wikipedia.org/wiki/${encodeURIComponent(page.title.replace(/\s+/g, '_'))}` };
    };
    const own = subjectCandidates(subject).filter((c) => c !== first).map(resolve).find(Boolean) ?? null;
    const attribute = first ? resolve(first) : null;
    if (attribute) return { ...attribute, viaAttribute: true, ...(own && own.title !== attribute.title ? { alsoRead: own } : {}) };
    return own;
  } catch {
    return null;
  }
}
