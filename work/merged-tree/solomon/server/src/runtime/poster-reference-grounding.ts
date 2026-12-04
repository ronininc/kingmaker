// POSTER REFERENCE GROUNDING — a design of a SUBJECT must know what the subject looks like.
// "Make me a poster of Nathan Drake" used to compose a blind typographic template; now the create
// lane RESEARCHES first: licence-clean CC0 references from Wikimedia Commons (the only tier the
// runtime lets in — [[tss-clean-room-capability-replication]]: derive from references, never copy
// copyrighted art), then derives the poster's PALETTE from the reference pixels themselves (sharp,
// deterministic), so the design is grounded in the subject's real visual world. The references ride
// the output as evidence (the guts that fed the design). Fail-open + honest: no references → the
// seed palette stands and the spoken result says the design is ungrounded typography.

import sharp from 'sharp';
import { searchCommonsCC0, type CommonsAsset } from './commons-cc0-lane.js';
import { fetchPublicBytes } from './native-web-fetch.js';
import { isSportKicker, type PosterPalette } from './poster-design-engine.js';
import { logger } from '../utils/logging.js';

export interface PosterReference {
  title: string;
  pageUrl: string;
  fileUrl: string;
  licence: string;
}

export interface PosterGrounding {
  references: PosterReference[];
  /** Present only when reference pixels were actually read — never a fabricated derivation. */
  palette?: PosterPalette;
  note: string;
  /** The words actually searched, and why those words — present whenever a search was attempted. */
  query?: string;
  basis?: PosterReferenceQuery['basis'];
}

const REFERENCE_LIMIT = 3;
const SEARCH_LIMIT = 12; // a little headroom: titles that are not about the query are dropped before the cut
const GROUNDING_DEADLINE_MS = 12_000;
const PIXEL_SAMPLE = 12; // 12×12 downsample — enough for palette statistics, cheap on 8GB

function luminance(r: number, g: number, b: number): number { return 0.2126 * r + 0.7152 * g + 0.0722 * b; }
function saturation(r: number, g: number, b: number): number {
  const max = Math.max(r, g, b), min = Math.min(r, g, b);
  return max === 0 ? 0 : (max - min) / max;
}
const hex = (r: number, g: number, b: number): string =>
  `#${[r, g, b].map((v) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0')).join('')}`;

/** Derive a complete, contrast-safe PosterPalette from reference image pixels. Deterministic. */
async function paletteFromPixels(images: Uint8Array[]): Promise<PosterPalette | undefined> {
  const pixels: Array<[number, number, number]> = [];
  for (const image of images) {
    try {
      const { data } = await sharp(Buffer.from(image))
        .resize(PIXEL_SAMPLE, PIXEL_SAMPLE, { fit: 'cover' })
        .removeAlpha()
        .raw()
        .toBuffer({ resolveWithObject: true });
      for (let i = 0; i + 2 < data.length; i += 3) pixels.push([data[i], data[i + 1], data[i + 2]]);
    } catch { /* one unreadable reference never sinks the derivation */ }
  }
  if (pixels.length < 16) return undefined;

  const byLuma = [...pixels].sort((a, b) => luminance(...a) - luminance(...b));
  const bySat = [...pixels].sort((a, b) => saturation(...b) - saturation(...a));
  const avg = (list: Array<[number, number, number]>): [number, number, number] => {
    const n = Math.max(1, list.length);
    return [list.reduce((s, p) => s + p[0], 0) / n, list.reduce((s, p) => s + p[1], 0) / n, list.reduce((s, p) => s + p[2], 0) / n];
  };
  const darkest = avg(byLuma.slice(0, Math.max(4, byLuma.length >> 3)));
  const dark2 = avg(byLuma.slice(byLuma.length >> 3, byLuma.length >> 2));
  const vivid = avg(bySat.slice(0, Math.max(4, bySat.length >> 4)).filter((p) => luminance(...p) > 40));
  const mid = avg(byLuma.slice(byLuma.length >> 1, (byLuma.length >> 1) + Math.max(4, byLuma.length >> 3)));

  // Grounds stay DARK for text contrast: clamp the derived grounds down, lift the accent up.
  const clampDark = (c: [number, number, number]): [number, number, number] =>
    luminance(...c) > 70 ? [c[0] * 0.35, c[1] * 0.35, c[2] * 0.35] : c;
  const accent = luminance(...vivid) < 90 ? [Math.min(255, vivid[0] * 1.8), Math.min(255, vivid[1] * 1.8), Math.min(255, vivid[2] * 1.8)] as [number, number, number] : vivid;
  const g0 = clampDark(darkest), g1 = clampDark(dark2), band = clampDark(mid);
  return {
    name: 'reference-derived',
    ground0: hex(...g0),
    ground1: hex(...g1),
    band: hex(band[0] * 1.3, band[1] * 1.3, band[2] * 1.3),
    accent: hex(...accent),
    ink: '#FFFFFF',
    sub: '#B9C6D8',
  };
}

// WHAT TO SEARCH FOR. A local business's name is usually an ordinary phrase — "Sweet Spot" pulled an iris photo
// ("…a sweet spot to hang out"), the Trifid Nebula and a basil leaf-spot disease shot — while the trade the operator
// named ("a bakery called Sweet Spot") is exactly the visual world the design should borrow. So the descriptor leads
// whenever the request says what the business IS, and the brand is searched only when it does not. A sport is the
// exception: a team is its own visual identity, and a generic photo of the sport carries some OTHER team's colours,
// so "the Valley Titans arena football team" is searched by its name.

/** Who the design is for, as the brief parsed it (poster-design-engine `parsePosterBrief`). */
export interface PosterReferenceTarget {
  subject: string;
  kicker?: string;
  descriptor?: string;
}

export interface PosterReferenceQuery {
  /** The words searched on Commons. */
  query: string;
  /** 'descriptor' = the trade the operator named ("bakery"); 'brand' = the name itself. */
  basis: 'descriptor' | 'brand';
}

export function posterReferenceQuery(target: string | PosterReferenceTarget): PosterReferenceQuery {
  const { subject, kicker = '', descriptor } = typeof target === 'string' ? { subject: target } : target;
  const trade = (descriptor ?? kicker).trim().toLowerCase();
  if (trade && !isSportKicker(trade)) return { query: trade, basis: 'descriptor' };
  return { query: subject.trim(), basis: 'brand' };
}

// RELEVANCE. Commons search also matches descriptions and categories — how "Sweet Spot" reached a nebula — but the
// title is what the image is OF. A reference whose title shares no meaningful word with the query is not a
// reference; a brand of two or more words must have two of them in the title, or "Valley Titans" grounds on any titan.
const TITLE_NOISE = new Set(['the', 'and', 'for', 'with', 'from', 'los', 'las', 'del', 'file', 'jpg', 'jpeg', 'png', 'tif', 'tiff', 'webp']);
function stem(word: string): string {
  if (word.length > 4 && word.endsWith('ies')) return `${word.slice(0, -3)}y`;
  if (word.length > 4 && /(?:ch|sh|[sxz])es$/.test(word)) return word.slice(0, -2);
  if (word.length > 3 && word.endsWith('s') && !word.endsWith('ss')) return word.slice(0, -1);
  return word;
}
function meaningfulStems(text: string): string[] {
  const words = text.toLowerCase().replace(/^file:/, '').replace(/\.[a-z0-9]{2,5}$/, '').split(/[^a-z0-9]+/);
  return [...new Set(words.filter((word) => word.length >= 3 && !TITLE_NOISE.has(word)).map(stem))];
}
function sharedTerms(title: string, terms: string[]): number {
  const words = meaningfulStems(title);
  const compact = title.toLowerCase().replace(/[^a-z0-9]+/g, ''); // "Barber shop" is still a barbershop
  return terms.filter((term) => words.includes(term) || (term.length >= 6 && compact.includes(term))).length;
}

export interface PosterGroundingDeps {
  search?: typeof searchCommonsCC0;
  fetchBytes?: typeof fetchPublicBytes;
  /** One deadline over the search AND the downloads. */
  deadlineMs?: number;
}

/**
 * Gather CC0 references for the design and derive a grounded palette. Bounded (one search, at most two downloads,
 * one deadline over all of it), fail-open, zero copyrighted material — Commons' unrestricted tier only. A bare
 * string is a brand with nothing known about what it is.
 */
export async function gatherPosterReferences(target: string | PosterReferenceTarget, deps: PosterGroundingDeps = {}): Promise<PosterGrounding> {
  const { query, basis } = posterReferenceQuery(target);
  const subject = typeof target === 'string' ? target : target.subject;
  if (!query || /^untitled$/i.test(query)) {
    return { references: [], note: 'Nothing named to look up, so the design is typographic, not visually grounded.' };
  }
  const search = deps.search ?? searchCommonsCC0;
  const fetchBytes = deps.fetchBytes ?? fetchPublicBytes;
  const deadlineMs = deps.deadlineMs ?? GROUNDING_DEADLINE_MS;
  const deadline = new AbortController();
  const timer = setTimeout(() => deadline.abort(new Error(`reference research passed its ${deadlineMs} ms deadline`)), deadlineMs);
  const signal = deadline.signal;
  try {
    const found = await search(query, { limit: SEARCH_LIMIT, signal });
    const licensed: CommonsAsset[] = (found.assets ?? [])
      .filter((asset) => asset.unrestrictedTierEligible && /^image\//.test(asset.mime) && asset.fileUrl);
    if (licensed.length === 0) {
      return { references: [], query, basis, note: found.ok ? `Commons has no unrestricted CC0 image of "${query}" — the design is typographic, not visually grounded.` : found.reason };
    }
    const terms = meaningfulStems(query);
    const need = basis === 'brand' ? Math.min(2, terms.length) : Math.min(1, terms.length);
    // The closest titles lead: for "taco truck" a taco truck beats the ice-cream truck Commons also matched.
    const eligible = licensed
      .map((asset) => ({ asset, shared: sharedTerms(asset.title, terms) }))
      .filter(({ shared }) => shared >= need)
      .sort((a, b) => b.shared - a.shared)
      .map(({ asset }) => asset)
      .slice(0, REFERENCE_LIMIT);
    if (eligible.length === 0) {
      logger.info('poster-grounding', `rejected every CC0 result for "${query}" (${basis}) — no title is about it`, {
        subject, rejected: licensed.map((asset) => asset.title),
      });
      return { references: [], query, basis, note: `Commons returned ${licensed.length} CC0 image(s) for "${query}", none of them actually of it — the design is typographic, not visually grounded.` };
    }
    const images: Uint8Array[] = [];
    for (const asset of eligible.slice(0, 2)) {
      try {
        const fetched = await fetchBytes(asset.fileUrl, { reason: `CC0 poster reference for "${query}"`, maxBytes: 6_000_000, signal });
        if (fetched.ok && fetched.bytes && !fetched.truncated) images.push(fetched.bytes);
      } catch { /* one failed download never sinks the grounding */ }
    }
    const palette = await paletteFromPixels(images);
    logger.info('poster-grounding', `grounded "${subject}" on ${eligible.length} CC0 reference(s) for "${query}" (${basis})`, {
      palette: palette?.name ?? 'seed (pixels unreadable)',
      references: eligible.map((asset) => asset.pageUrl),
      rejected: licensed.filter((asset) => !eligible.includes(asset)).map((asset) => asset.title),
    });
    return {
      references: eligible.map((asset) => ({ title: asset.title, pageUrl: asset.pageUrl, fileUrl: asset.fileUrl, licence: asset.licenceShortName || asset.licence })),
      palette,
      query,
      basis,
      note: palette
        ? `Palette derived from ${images.length} CC0 reference image(s) of "${query}".`
        : `${eligible.length} CC0 reference(s) found for "${query}"; pixels unreadable, seed palette kept.`,
    };
  } catch (error) {
    return { references: [], query, basis, note: `Reference research unavailable (${error instanceof Error ? error.message : 'error'}); the design is typographic only.` };
  } finally {
    clearTimeout(timer);
  }
}

/** An explicit color ALTERATION in the transcript overrides the accent — the operator's word wins. */
const COLOR_WORDS: Record<string, string> = {
  red: '#EF4444', crimson: '#DC2626', blue: '#3B82F6', navy: '#1E3A8A', green: '#22C55E',
  gold: '#F5C518', yellow: '#FACC15', purple: '#8B5CF6', violet: '#7C3AED', orange: '#FB923C',
  pink: '#EC4899', teal: '#14B8A6', cyan: '#22D3EE', white: '#F8FAFC', silver: '#CBD5E1',
};
export function accentOverrideFromTranscript(transcript: string): string | null {
  const match = /\b(?:make it |in |with )?(red|crimson|blue|navy|green|gold|yellow|purple|violet|orange|pink|teal|cyan|white|silver)\b/i.exec(transcript);
  return match ? COLOR_WORDS[match[1].toLowerCase()] ?? null : null;
}
