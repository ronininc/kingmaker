// ENTITY + INTENT → THE DEEPEST USEFUL PAGE, IN ONE COMMAND.
//
// Live 2026-10-09 (Kingmaker, headless): "Mia, can you pull up the latest Patrick Bet David episode on youtube.com?"
// opened patrickbetdavid.com (a "No posts found" page) and read its body aloud; "hey Mia, open Patrick Bet-David in my
// Chrome browser" got a connector answer. The operator: one command, the whole method group fires from the intent the
// words carry — he should not have to command each step.
//
// Shape: an open verb (open / pull up / bring up / play / put on / show me) + an ENTITY (a person, a show, a business)
// + optional INTENT words (latest episode / newest video / their menu / their store / book a table) + an optional
// DESTINATION ("on youtube.com", "on YouTube"). A destination named in the words wins. Resolution is keyless and public:
//   latest video → YouTube's public results page sorted by upload date, the newest upload from a channel that IS the
//                  entity (its name, or its initials: "PBD Podcast" for Patrick Bet David) → /watch?v=…
//   official / menu / store / book → a no-key web search for the entity (+ the intent words), the first result that is
//                  the entity's own presence (its name in the host or title), never a directory or a namesake.
// Nothing here reads a page body aloud: the answer is one line naming what opened. Nothing found → one honest line;
// never a "connect your Google/YouTube account" demand. Opening a page needs no approval; the caller still screens it.
import type { FetchOutcome } from './native-web-fetch.js';
import type { SearchHit } from '../intelligence/grounded-answer.js';

export type EntityIntent = 'latest_video' | 'official' | 'menu' | 'store' | 'book';
export interface EntityOpenAsk { entity: string; intent: EntityIntent; destination: 'youtube' | null }

export interface EntityOpenDeps {
  fetchPage: (url: string) => Promise<FetchOutcome>;
  search: (query: string) => Promise<SearchHit[]>;
}

export type EntityOpenResult =
  | { kind: 'open'; url: string; spoken: string; title: string }
  | { kind: 'miss'; spoken: string };

const WAKE_RX = /^(?:(?:hey|ok(?:ay)?|yo)\s+)?(?:(?:solomon|ghost|sol|mia|[a-z][\w'-]{1,20}),\s+|(?:solomon|ghost|sol)\s+)/i;
const POLITE_RX = /^(?:(?:please|can you|could you|would you|will you|go ahead and|i want you to|i need you to)\s+)+/i;
const VERB_RX = /^(open(?:\s+up)?|pull\s+up|bring\s+up|play|put\s+on|show\s+me|find\s+and\s+open|go\s+to|take\s+me\s+to)\s+(.+)$/i;
// "play" / "put on" / "show me" carry an entity only with a media intent or a destination ("play some jazz" is not one).
const MEDIA_ONLY_VERB_RX = /^(?:play|put\s+on|show\s+me)$/i;
// Solomon's own surfaces and lanes: never an entity to search for.
const LANE_NOUN_RX = /^(?:weather|news|maps?|settings|calendar|inbox|e-?mail|mail|crm|notes|messages|whatsapp|music|photos|files|finder|terminal|camera|timer|alarm|clock|the\s+\w+\s+app|.*\bapp)$/i;
const CHROME_TAIL_RX = /\s+(?:in|on|with)\s+(?:my\s+|the\s+)?(?:google\s+)?(?:chrome|browser)(?:\s+browser)?$/i;
const YOUTUBE_DEST_RX = /\s+(?:on|in|from|at)\s+(?:the\s+)?(?:youtube(?:\s*\.\s*com|\s+dot\s+com)?|you\s+tube)$/i;
const RECENCY_RX = /\b(?:latest|newest|most\s+recent|last|recent|new)\b/i;
const MEDIA_RX = /\b(?:episodes?|eps?|videos?|uploads?|podcasts?|shows?|vlogs?|interviews?)\b/i;
const INTENT_WORDS: Array<[EntityIntent, RegExp]> = [
  ['menu', /\b(?:menu|food menu)\b/i],
  ['store', /\b(?:store|shop|merch|online store)\b/i],
  ['book', /\b(?:book(?:\s+a)?\s+(?:table|reservation|appointment)|reservations?|booking)\b/i],
];
// Words that are never the entity itself.
const FILLER_RX = /\b(?:the|a|an|their|his|her|its|official|website|site|page|channel|account|profile|for\s+me|please|latest|newest|most\s+recent|last|recent|new|episodes?|eps?|videos?|uploads?|podcasts?|vlogs?|interviews?|menu|food|store|shop|merch|online|book|table|reservations?|booking|appointment|of|from|by|on|to)\b/gi;

export function stripAddress(text: string): string {
  return String(text ?? '').replace(/[’]/g, "'").trim().replace(WAKE_RX, '').replace(POLITE_RX, '').replace(/[\s.!?]+$/, '').trim();
}

/** Recognise "open <entity> [intent] [on youtube]". Pure. Null when there is no entity (or it is a web address). */
export function parseEntityOpenAsk(raw: string): EntityOpenAsk | null {
  const text = stripAddress(raw).replace(/\s+dot\s+com\b/gi, '.com');
  const verb = VERB_RX.exec(text);
  if (!verb) return null;
  // "open (my) Chrome and go to …" is the browser opener's.
  if (/^(?:(?:my|the|a|an|web)\s+)*(?:google\s+|web\s+)?(?:chrome|browser|safari|firefox)\b/i.test(verb[2]!)) return null;
  let rest = verb[2]!.replace(CHROME_TAIL_RX, '').trim();
  let destination: EntityOpenAsk['destination'] = null;
  if (YOUTUBE_DEST_RX.test(rest)) { destination = 'youtube'; rest = rest.replace(YOUTUBE_DEST_RX, '').trim(); }
  rest = rest.replace(CHROME_TAIL_RX, '').trim();
  // A web address anywhere ("open youtube.com and Chrome") or a bare destination is the plain opener's.
  if (/\b[\w-]+\.(?:com|org|net|io|ai|dev|app|co|tv|me|us)\b/i.test(rest)) return null;
  // A bare web address or a bare destination is the plain opener's ("open youtube.com").
  if (!rest || /^(?:https?:\/\/)?[\w-]+(?:\.[\w-]+)+(?:\/\S*)?$/i.test(rest) || /^(?:youtube|you tube|chrome|google|my\s+\w+)$/i.test(rest)) return null;
  let intent: EntityIntent = 'official';
  if (RECENCY_RX.test(rest) && MEDIA_RX.test(rest)) intent = 'latest_video';
  else for (const [k, rx] of INTENT_WORDS) if (rx.test(rest)) { intent = k; break; }
  if (destination === 'youtube' && intent === 'official' && MEDIA_RX.test(rest)) intent = 'latest_video';
  const entity = rest.replace(/'s\b/gi, '').replace(FILLER_RX, ' ').replace(/[^\p{L}\p{N}\s&'-]+/gu, ' ').replace(/\s+/g, ' ').trim();
  const words = entity.split(' ').filter(Boolean);
  if (!words.length || words.length > 6 || !words.some((w) => w.length >= 2)) return null;
  // An app/service phrase ("my notes", "settings") belongs to other lanes.
  if (/^(?:me|it|that|this|them|him|her|up|something|anything)$/i.test(entity)) return null;
  if (MEDIA_ONLY_VERB_RX.test(verb[1]!) && intent !== 'latest_video' && !destination) return null;
  if (LANE_NOUN_RX.test(entity)) return null;
  // A one-word, lowercase official ask ("open settings") is too thin to search for; a name or a phrase is not.
  if (intent === 'official' && !destination && words.length < 2 && !/[A-Z]/.test(entity)) return null;
  if (intent === 'latest_video' && !destination) destination = 'youtube';
  return { entity, intent, destination };
}

const norm = (s: string): string => s.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
const squash = (s: string): string => s.toLowerCase().replace(/[^a-z0-9]+/g, '');

/** Does this channel / host / title name the entity — every word, the squashed name, or its initials? */
export function namesEntity(text: string, entity: string): boolean {
  const hay = ` ${norm(text)} `;
  const words = norm(entity).split(' ').filter(Boolean);
  if (!words.length) return false;
  if (words.every((w) => hay.includes(` ${w} `))) return true;
  const sq = squash(entity);
  if (sq.length >= 4 && squash(text).includes(sq)) return true;
  if (words.length >= 2) {
    const initials = words.map((w) => w[0]).join('');
    if (initials.length >= 2 && hay.includes(` ${initials} `)) return true;
  }
  return false;
}

interface YoutubeVideo { videoId: string; title: string; channel: string }

/** Videos on a YouTube public results page (ytInitialData), in page order. Pure; [] when the page shape is unknown. */
export function parseYoutubeResults(html: string): YoutubeVideo[] {
  const m = /ytInitialData\s*=\s*(\{[\s\S]*?\});\s*(?:<\/script>|window\[|var\s)/.exec(html);
  if (!m) return [];
  let data: unknown;
  try { data = JSON.parse(m[1]!); } catch { return []; }
  const out: YoutubeVideo[] = [];
  const runs = (v: unknown): string => {
    const o = v as { runs?: Array<{ text?: string }>; simpleText?: string } | undefined;
    return o?.simpleText ?? (o?.runs ?? []).map((r) => r.text ?? '').join('');
  };
  const walk = (node: unknown, depth: number): void => {
    if (!node || typeof node !== 'object' || depth > 40 || out.length >= 40) return;
    if (Array.isArray(node)) { for (const n of node) walk(n, depth + 1); return; }
    const rec = node as Record<string, unknown>;
    const vr = rec.videoRenderer as Record<string, unknown> | undefined;
    if (vr && typeof vr.videoId === 'string') {
      out.push({ videoId: vr.videoId, title: runs(vr.title), channel: runs(vr.ownerText) || runs(vr.longBylineText) });
      return;
    }
    for (const v of Object.values(rec)) walk(v, depth + 1);
  };
  walk(data, 0);
  return out;
}

const YT_BY_DATE = 'CAI%253D';

async function latestOnYoutube(ask: EntityOpenAsk, deps: EntityOpenDeps): Promise<EntityOpenResult> {
  const url = `https://www.youtube.com/results?search_query=${encodeURIComponent(ask.entity)}&sp=${YT_BY_DATE}`;
  let videos: YoutubeVideo[] = [];
  try {
    const page = await deps.fetchPage(url);
    if (page.ok) videos = parseYoutubeResults(page.body);
  } catch { videos = []; }
  // Newest-first already (upload-date sort): the first upload from a channel that IS the entity.
  const hit = videos.find((v) => namesEntity(v.channel, ask.entity));
  if (!hit) return { kind: 'miss', spoken: `I searched YouTube for ${ask.entity} and didn't find a recent episode from them, so nothing was opened.` };
  const title = hit.title.trim() || 'the newest upload';
  return { kind: 'open', url: `https://www.youtube.com/watch?v=${hit.videoId}`, title, spoken: `Opening ${hit.channel}'s newest episode on YouTube: ${title}.` };
}

const DIRECTORY_HOST_RX = /(?:^|\.)(?:wikipedia\.org|wikidata\.org|imdb\.com|linkedin\.com|crunchbase\.com|yelp\.com|tripadvisor\.[a-z.]+|google\.[a-z.]+|bing\.com|duckduckgo\.com|reddit\.com|quora\.com|amazon\.[a-z.]+)$/i;
const INTENT_QUERY: Record<Exclude<EntityIntent, 'latest_video'>, string> = { official: 'official site', menu: 'menu', store: 'official store', book: 'reservations' };
const INTENT_SPOKEN: Record<Exclude<EntityIntent, 'latest_video'>, string> = { official: '', menu: ' menu', store: ' store', book: ' booking page' };

async function officialPresence(ask: EntityOpenAsk, deps: EntityOpenDeps): Promise<EntityOpenResult> {
  const intent = ask.intent as Exclude<EntityIntent, 'latest_video'>;
  let hits: SearchHit[] = [];
  try { hits = await deps.search(`${ask.entity} ${INTENT_QUERY[intent]}`); } catch { hits = []; }
  const own = hits.find((h) => {
    let host = '';
    try { host = new URL(h.url).hostname.replace(/^www\./i, ''); } catch { return false; }
    if (DIRECTORY_HOST_RX.test(host)) return false;
    return namesEntity(host.replace(/\.[a-z]{2,}$/i, ''), ask.entity) || namesEntity(h.title, ask.entity);
  });
  if (!own) return { kind: 'miss', spoken: `I searched for ${ask.entity}${INTENT_SPOKEN[intent]} and didn't find their own page, so nothing was opened.` };
  let where = own.url;
  try { const u = new URL(own.url); where = `${u.hostname.replace(/^www\./i, '')}${u.pathname.replace(/\/+$/, '').length <= 30 ? u.pathname.replace(/\/+$/, '') : ''}`; } catch { /* keep the url */ }
  return { kind: 'open', url: own.url, title: own.title, spoken: `Opening ${ask.entity}'s${INTENT_SPOKEN[intent]} page, ${where}.` };
}

/** Resolve the ask to one page. Never throws. */
export async function resolveEntityOpen(ask: EntityOpenAsk, deps: EntityOpenDeps): Promise<EntityOpenResult> {
  if (ask.intent === 'latest_video' && ask.destination === 'youtube') return latestOnYoutube(ask, deps);
  if (ask.destination === 'youtube') {
    // "open Patrick Bet-David on YouTube": his channel, by the same upload search (the newest upload's channel).
    const r = await latestOnYoutube({ ...ask, intent: 'latest_video' }, deps);
    return r;
  }
  return officialPresence(ask, deps);
}

export async function defaultEntityOpenDeps(): Promise<EntityOpenDeps> {
  const { fetchPublicPage } = await import('./native-web-fetch.js');
  const { searchWeb } = await import('../intelligence/grounded-answer.js');
  return {
    fetchPage: (url) => fetchPublicPage(url, { reason: 'the operator asked to open this in Chrome' }),
    search: async (q) => (await searchWeb(q)).hits,
  };
}
