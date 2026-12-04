// LATEST-EPISODE QUESTIONS — "what happened in PBD's latest podcast episode", "what did Lex Fridman talk
// about on his newest episode", "summarize the latest episode of the Diary of a CEO".
//
// Live 2026-10-05 21:26Z: "what happend in PBDs latest podcast episode" compiled to the search
// "happend PBDs latest podcast episode 2026" with the relevance terms happend / pbds / podcast / episode
// (and "latest" in the off-topic gate). The typo and the possessive match nothing a page says — the show
// is "PBD Podcast", never "PBDs" — and "latest" is a WHEN word no episode page repeats, so even a page
// about the right show covered two of five terms (40%) and all three pages read were thrown out as
// off-topic. The question has a fixed shape: a SHOW (or its host) and "the newest episode". The show name
// is normalised (possessive, acronym plural, leading article), the search targets the show's episode
// listing, and the show's own podcast feed is read for the newest episode.
//
// Pure parse + one keyless directory read (Apple's public podcast search/lookup API, which serves the
// show's own RSS feed). Like the model registry (model-registry-source.ts), every passage restates a
// field the feed returned — nothing is estimated, and a show the directory does not hold yields nothing.

import type { FetchOutcome } from '../runtime/native-web-fetch.js';

export interface LatestEpisodeAsk {
  /** The show or its host, as the operator named it, normalised: "PBD", "Patrick Bet David". */
  show: string;
  /** The medium the operator named, when they named one. */
  medium: 'podcast' | 'video' | null;
  /** The search sent for it: the show plus what its episode listing says. */
  query: string;
  /** Relevance terms: the show's words plus the medium/episode nouns a page about it carries. */
  terms: string[];
}

const RECENCY = String.raw`(?:latest|newest|most\s+recent|last|recent|new)`;
// Spoken and typed variants of "episode": plurals, the common transpositions, and "ep".
const EPISODE = String.raw`(?:episodes?|epsiodes?|episdoes?|episods?|epis?odes?|eps?)`;
const MEDIUM = String.raw`(?:podcast|pod|show|youtube|video)`;
// "<show>'s latest [podcast] episode" / "<show>'s latest podcast".
const OWNER_FORM = new RegExp(String.raw`^(.*?)\s+${RECENCY}\s+(?:(${MEDIUM})\s+)?(?:${MEDIUM}\s+)?(?:${EPISODE}|(podcast))\b`, 'i');
// "the latest [podcast] episode of/from/on/by <show>".
const OF_FORM = new RegExp(String.raw`\b${RECENCY}\s+(?:(${MEDIUM})\s+)?(?:${MEDIUM}\s+)?${EPISODE}\s+(?:of|from|on|by)\s+(.+)$`, 'i');
// "what did <host> talk about on his latest episode".
const HOST_FORM = /\b(?:did|does|has|have|is|was)\s+(.+?)\s+(?:talk(?:ing|ed)?|say(?:ing)?|said|discuss(?:ing|ed)?|cover(?:ing|ed)?|share(?:d)?|reveal(?:ed)?|announce(?:d)?|mention(?:ed)?|go(?:ing)?\s+over|went\s+over|get\s+into|got\s+into)\b/i;

// Words that frame the question, never part of a show's name. Walking back from the possessive, the
// show ends at the first of these ("what happend IN | PBDs").
const FRAME = new Set([
  'in', 'on', 'from', 'of', 'about', 'at', 'during', 'for', 'with', 'to', 'into', 'by',
  'what', 'whats', "what's", 'which', 'who', 'how', 'why', 'when', 'where',
  'happened', 'happend', 'hapened', 'happned', 'happen', 'happening', 'went', 'go', 'goes', 'going',
  'did', 'does', 'do', 'was', 'were', 'is', 'are', 'be', 'been', 'has', 'have', 'had',
  'talk', 'talked', 'say', 'said', 'discuss', 'discussed', 'cover', 'covered', 'mention', 'mentioned',
  'tell', 'me', 'us', 'find', 'out', 'look', 'up', 'search', 'research', 'check', 'and', 'use', 'using',
  'summarize', 'summarise', 'recap', 'give', 'show', 'watch', 'listen', 'catch', 'please', 'can', 'you', 'could',
  'hey', 'solomon', 'ok', 'okay', 'so', 'now', 'just', 'quick', 'quickly',
]);
// A possessive pronoun is not a show; "my"/"your"/"our" are the operator's own or Solomon's.
const PRONOUN = /^(?:his|her|their|its|my|your|our|this|that|the|a|an)$/i;
const OPERATOR_OWN = /^(?:my|your|our|ur)$/i;
const TERM_STOP = new Set(['the', 'a', 'an', 'of', 'and', 'with', 'show', 'pod']);

/** "PBD's" → "PBD", "Bet David's" → "Bet David", "PBDs" → "PBD", "pbds" → "pbd". */
function dePossessive(word: string): string {
  const w = word.replace(/[’]/g, "'");
  if (/'s$/i.test(w)) return w.slice(0, -2);
  if (/s'$/i.test(w)) return w.slice(0, -1);
  // An acronym's plural is a spoken possessive: "PBDs latest" means PBD's.
  if (/^[A-Z]{2,6}s$/.test(w)) return w.slice(0, -1);
  // Lowercase speech loses the capitals: a short all-consonant token ending in s is the same acronym.
  if (/^[b-df-hj-np-tv-z]{2,5}s$/i.test(w)) return w.slice(0, -1);
  return w;
}

/** The show's name, and whether the name itself said "podcast" ("the PBD Podcast's latest episode"). */
function tidyShow(raw: string): { show: string; namedPodcast: boolean } {
  let words = String(raw ?? '').replace(/["“”]/g, ' ').replace(/[?.!,;:]+/g, ' ').split(/\s+/).filter(Boolean).map(dePossessive);
  while (words.length && /^(?:the|a|an)$/i.test(words[0]!)) words = words.slice(1);
  // The medium is carried separately, so a trailing "Podcast"/"Show" leaves the name.
  let namedPodcast = false;
  while (words.length > 1 && /^(?:podcast|pod|show|channel)$/i.test(words[words.length - 1]!)) {
    namedPodcast ||= /^pod(?:cast)?$/i.test(words[words.length - 1]!);
    words = words.slice(0, -1);
  }
  return { show: words.join(' ').trim(), namedPodcast };
}

/** The show named by the words before "latest episode": the trailing run after the question's frame. */
function showBefore(prefix: string): string | null {
  const words = String(prefix ?? '').trim().split(/\s+/).filter(Boolean);
  const run: string[] = [];
  for (let i = words.length - 1; i >= 0; i -= 1) {
    const bare = words[i]!.toLowerCase().replace(/[^a-z0-9'’]/g, '');
    if (!bare || FRAME.has(bare)) break;
    run.unshift(words[i]!);
    if (run.length >= 6) break;
  }
  return run.length ? run.join(' ') : null;
}

function mediumOf(word: string | undefined, podcastNoun: string | undefined): LatestEpisodeAsk['medium'] {
  const w = String(word ?? podcastNoun ?? '').toLowerCase();
  if (/^(?:podcast|pod)$/.test(w)) return 'podcast';
  if (/^(?:youtube|video)$/.test(w)) return 'video';
  return null;
}

function build(showRaw: string | null, medium: LatestEpisodeAsk['medium']): LatestEpisodeAsk | null {
  if (!showRaw) return null;
  const firstWord = showRaw.trim().split(/\s+/)[0] ?? '';
  if (OPERATOR_OWN.test(firstWord)) return null;
  const tidy = tidyShow(showRaw);
  const show = tidy.show;
  if (tidy.namedPodcast && !medium) medium = 'podcast';
  const words = show.split(/\s+/).filter(Boolean);
  if (!words.length || words.length > 6 || words.every((w) => PRONOUN.test(w))) return null;
  if (!words.some((w) => w.replace(/[^a-z0-9]/gi, '').length >= 2)) return null;
  // The episode listing is where the newest episode is named: the show's podcast or its channel.
  const query = medium === 'video' ? `${show} latest episode youtube` : medium === 'podcast' ? `${show} podcast latest episode` : `${show} latest episode`;
  const terms = [...new Set([
    ...show.toLowerCase().split(/[^a-z0-9]+/).filter((t) => t.length > 1 && !TERM_STOP.has(t)),
    ...(medium === 'podcast' ? ['podcast'] : []),
    'episode',
  ])];
  return { show, medium, query, terms };
}

/** Recognise a "latest episode of <show>" question; null when there is none. Pure. */
export function parseLatestEpisodeAsk(question: string): LatestEpisodeAsk | null {
  const text = String(question ?? '').replace(/[’]/g, "'").replace(/\s+/g, ' ').trim().replace(/[?.!]+$/, '');
  if (!text || text.length > 300) return null;
  const of = OF_FORM.exec(text);
  if (of) return build(of[2]!.replace(/\b(?:about|and|please|for me)\b.*$/i, '').trim(), mediumOf(of[1], undefined));
  const owner = OWNER_FORM.exec(text);
  if (!owner) return null;
  const medium = mediumOf(owner[2], owner[3]);
  const before = owner[1]!.trim();
  const last = before.split(/\s+/).pop() ?? '';
  // "on his latest episode": the show is the host the sentence is about.
  if (/^(?:his|her|their|its)$/i.test(last)) {
    const host = HOST_FORM.exec(before);
    return host ? build(showBefore(host[1]!) ?? host[1]!, medium) : null;
  }
  return build(showBefore(before), medium);
}

export interface EpisodePassage { text: string; url: string; title: string }

type Fetcher = (url: string) => Promise<FetchOutcome>;

async function getJson(fetcher: Fetcher, url: string): Promise<{ results?: Array<Record<string, unknown>> } | null> {
  try {
    const page = await fetcher(url);
    if (!page.ok) return null;
    return JSON.parse(page.body) as { results?: Array<Record<string, unknown>> };
  } catch {
    return null;
  }
}

const str = (value: unknown): string => (typeof value === 'string' ? value : '');
const norm = (value: string): string => value.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

const ITUNES = 'https://itunes.apple.com';

/**
 * The newest episode from the show's own podcast feed, via Apple's keyless podcast directory: one search
 * for the show, one lookup of its newest episodes. The show must actually be named by the directory entry
 * (its title or its host) — a namesake is never read as the answer. Never throws; [] when not found.
 */
export async function fetchLatestEpisodePassages(ask: LatestEpisodeAsk, fetcher: Fetcher): Promise<EpisodePassage[]> {
  const term = /\bpodcast\b/i.test(ask.show) ? ask.show : `${ask.show} podcast`;
  const found = await getJson(fetcher, `${ITUNES}/search?media=podcast&entity=podcast&limit=5&term=${encodeURIComponent(term)}`);
  const showWords = norm(ask.show).split(' ').filter(Boolean);
  const named = (found?.results ?? [])
    .map((r) => {
      const hay = ` ${norm(`${str(r.collectionName)} ${str(r.artistName)}`)} `;
      return { r, covered: showWords.filter((w) => hay.includes(` ${w} `)).length };
    })
    .filter((x) => typeof x.r.collectionId === 'number' && x.covered === showWords.length);
  const podcast = named[0]?.r;
  if (!podcast) return [];
  const listed = await getJson(fetcher, `${ITUNES}/lookup?id=${podcast.collectionId as number}&media=podcast&entity=podcastEpisode&limit=5`);
  const episodes = (listed?.results ?? [])
    .filter((r) => str(r.wrapperType) === 'podcastEpisode' || str(r.kind) === 'podcast-episode')
    .filter((r) => str(r.trackName) && Number.isFinite(Date.parse(str(r.releaseDate))))
    .sort((a, b) => Date.parse(str(b.releaseDate)) - Date.parse(str(a.releaseDate)));
  const newest = episodes[0];
  if (!newest) return [];
  const showName = str(podcast.collectionName) || ask.show;
  const host = str(podcast.artistName);
  const released = str(newest.releaseDate).slice(0, 10);
  const about = str(newest.description || newest.shortDescription)
    .replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 600);
  const feed = /\bpodcast\b/i.test(showName) ? `${showName} feed` : `${showName} podcast feed`;
  const text = `The newest episode in the ${feed}${host ? ` (${host})` : ''}, released ${released}, is "${str(newest.trackName)}".`
    + (about ? ` The episode description says: ${about}` : '');
  const url = str(newest.trackViewUrl) || str(podcast.collectionViewUrl) || str(podcast.feedUrl);
  if (!/^https?:\/\//i.test(url)) return [];
  return [{ text, url, title: `${showName} — ${str(newest.trackName)}` }];
}
