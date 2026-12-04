// A "make a poster" command must PRODUCE a poster — not research how to make one.
//
// This engine is deterministic on purpose. The local model on an 8GB box is
// qwen3:1.7b; asked for "a poster" it emits a wall of prose, not a designed
// artifact. So the visual is composed here in code — parsed brief -> real SVG —
// which yields a genuinely designed, reality-passing poster every time with no
// model gamble and no external fonts (offline/CSP safe). A photoreal RASTER
// poster is a different tier (diffusion/FLUX) that is hardware-gated on this box;
// that path is surfaced as a prompt-to-enable by the route, never silently
// substituted with web research.

import { createHash } from 'node:crypto';
import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { getGeneratedMediaDir } from '../utils/runtime-paths.js';
import {
  extractOutputFormat, leadingSpec, parseDesignSpec, renderSpecEmblemSvg, specPalette, splitBrandSpec,
  type DesignSpec,
} from './logo-spec-design.js';

export interface PosterBrief {
  /** The subject the poster is FOR, title-cased: "Valley Titans". */
  subject: string;
  /** subject broken into <=2 display lines, uppercased: ["VALLEY","TITANS"]. */
  titleLines: string[];
  /** Detected domain/sport/kind for the kicker, uppercased: "ARENA FOOTBALL" ("" if none). */
  kicker: string;
  /** What the subject IS in the operator's own words, lower-case: "bakery", "taco truck". Absent when the
   *  request never says — the brand name alone is then all there is to go on. */
  descriptor?: string;
  /** Normalized location for the sub-line: "Phoenix, AZ" ("" if none). */
  location: string;
  /** 1-3 letter monogram from the subject initials: "VT". */
  monogram: string;
  /** Chosen palette (deterministic from the subject). */
  palette: PosterPalette;
  /** What kind of artifact was asked for: "poster" | "flyer" | "logo" | ... */
  kind: string;
  /** Operator-stated lines beneath the headline (offers, must-say wording) — never parsed from the brief text. */
  secondaryLines?: string[];
  /** Composition style chosen from the operator's visual taste ('festive' = papel picado + confetti). */
  style?: 'festive' | 'standard';
  /** The operator's own visual description of the mark (shape, rings, center, mascot) — rendered as stated. */
  spec?: DesignSpec;
  /** Output format the operator asked for ("svg", "png") — absent when unstated. */
  format?: string;
}

export interface PosterPalette {
  name: string;
  ground0: string; // gradient top
  ground1: string; // gradient bottom
  band: string;    // large diagonal energy band
  accent: string;  // the one bold pop
  ink: string;     // primary text on ground
  sub: string;     // secondary text on ground
  /** Multi-color set for festive ornaments (papel picado flags, confetti). */
  confetti?: string[];
}

// Six strong, hand-tuned sports/brand poster palettes. Each is a complete,
// contrast-checked scheme — dark ground, one bold accent, a legible ink. The
// subject name deterministically selects one, so the same request always yields
// the same look (replayable) while different subjects get visual variety.
const PALETTES: PosterPalette[] = [
  { name: 'midnight-gold', ground0: '#0B1120', ground1: '#111C33', band: '#1E3A5F', accent: '#F5C518', ink: '#FFFFFF', sub: '#9FB3C8' },
  { name: 'crimson-bone',  ground0: '#1A0A0C', ground1: '#2A0E12', band: '#7A121B', accent: '#F4E3C1', ink: '#FFFFFF', sub: '#E9B9BC' },
  { name: 'forest-lime',   ground0: '#08140F', ground1: '#0E2117', band: '#14532D', accent: '#B6F03C', ink: '#FFFFFF', sub: '#9FCBAE' },
  { name: 'violet-cyan',   ground0: '#120A24', ground1: '#1C0F3A', band: '#4C1D95', accent: '#22D3EE', ink: '#FFFFFF', sub: '#C4B5FD' },
  { name: 'ember-slate',   ground0: '#141210', ground1: '#22190F', band: '#7C2D12', accent: '#FB923C', ink: '#FFFFFF', sub: '#D6C4B0' },
  { name: 'steel-red',     ground0: '#0C0E12', ground1: '#161A22', band: '#334155', accent: '#EF4444', ink: '#FFFFFF', sub: '#9CA3AF' },
];

// Sport / domain words worth calling out in the kicker. Longest-first so
// "arena football" wins over "football".
const SPORT_KICKER_TERMS = [
  'arena football', 'american football', 'flag football', 'football', 'basketball', 'baseball',
  'softball', 'soccer', 'ice hockey', 'field hockey', 'hockey', 'rugby', 'volleyball', 'lacrosse',
  'cricket', 'wrestling', 'boxing', 'mma', 'track and field', 'track', 'swimming', 'cycling',
  'esports', 'gaming', 'golf', 'tennis', 'skate', 'skateboarding', 'surf', 'surfing',
];
const KICKER_TERMS = [
  ...SPORT_KICKER_TERMS,
  'grand opening', 'live music', 'concert', 'festival', 'happy hour', 'food truck',
  'coffee', 'bakery', 'barbershop', 'car wash', 'fitness', 'yoga', 'crossfit',
];

/** A sport kicker names what a TEAM plays, not a trade with a look of its own (poster-reference-grounding). */
export function isSportKicker(kicker: string): boolean {
  return SPORT_KICKER_TERMS.includes(kicker.trim().toLowerCase());
}

// Entity/kind words to strip off the subject name so "valley titans arena
// football team" resolves its NAME to "valley titans".
const ENTITY_NOISE = [
  'arena football team', 'football team', 'basketball team', 'baseball team',
  'team', 'club', 'league', 'squad', 'crew', 'academy', 'association', 'organization',
  'company', 'brand', 'restaurant', 'cafe', 'coffee shop', 'bar', 'grill', 'gym',
  'studio', 'shop', 'store', 'event', 'tournament', 'championship',
];

// Common US-place abbreviations that show up in spoken briefs. Deterministic,
// conservative — only expands things that are unambiguous.
const CITY_ABBR: Record<string, string> = {
  phx: 'Phoenix', vegas: 'Las Vegas', la: 'Los Angeles', nyc: 'New York',
  sf: 'San Francisco', philly: 'Philadelphia', atl: 'Atlanta', chi: 'Chicago',
  nola: 'New Orleans', dtw: 'Detroit', dc: 'Washington',
};
const STATE_CODES = new Set([
  'al','ak','az','ar','ca','co','ct','de','fl','ga','hi','id','il','in','ia','ks','ky','la','me','md',
  'ma','mi','mn','ms','mo','mt','ne','nv','nh','nj','nm','ny','nc','nd','oh','ok','or','pa','ri','sc',
  'sd','tn','tx','ut','vt','va','wa','wv','wi','wy',
]);

const KIND_WORDS = [
  'poster', 'flyer', 'flier', 'banner', 'sign', 'signage', 'billboard', 'cover',
  'thumbnail', 'wallpaper', 'mockup', 'logo', 'badge', 'emblem', 'crest', 'graphic',
  'artwork', 'art', 'design', 'advertisement', 'advert', 'ad', 'handbill', 'leaflet',
];

// LAYOUT FAMILY per kind. A logo is not a poster and must not be rendered as one:
// each family has its own composition and aspect ratio, so the produced artifact
// actually matches the kind the operator asked for rather than a portrait poster
// merely relabeled. A kind outside these sets falls to the portrait poster, which
// is the right shape for a poster/flyer/handbill/sign/advert/cover.
const EMBLEM_KINDS = new Set(['logo', 'badge', 'emblem', 'crest']);
const BANNER_KINDS = new Set(['banner', 'billboard', 'wallpaper', 'thumbnail']);

/** The layout family a kind renders as: a mark (logo/badge…), a landscape banner, or a portrait poster. */
export function posterLayoutFamily(kind: string): 'emblem' | 'banner' | 'poster' {
  return EMBLEM_KINDS.has(kind) ? 'emblem' : BANNER_KINDS.has(kind) ? 'banner' : 'poster';
}

function titleCase(value: string): string {
  return value.replace(/\b([a-z])([a-z'’-]*)/gi, (_m, a: string, b: string) => a.toUpperCase() + b.toLowerCase());
}

function xmlEscape(value: string): string {
  return value.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c] ?? c));
}

/** Strip the command shell ("make me a poster for a the ...") and return the payload. `prefix` is
 *  whatever preceded the kind word ("the Quik Burrito logo" → "quik burrito"). */
function stripCommand(transcript: string): { kind: string; rest: string; prefix: string } {
  let text = String(transcript || '').trim().toLowerCase();
  text = text.replace(/^(?:hey\s+)?solomon[,\s]+/i, '').replace(/[.?!]+$/g, '').trim();
  text = text.replace(/^(?:please\s+|can\s+you\s+|could\s+you\s+|i\s+(?:want|need)\s+(?:you\s+to\s+)?)/i, '').trim();
  text = text.replace(/^(?:make|create|design|generate|build|produce|draw|whip\s+up|put\s+together|give\s+me|get\s+me|do)\b/i, '').trim();
  text = text.replace(/^(?:me\s+)?(?:a|an|the|some)\b/i, '').trim();

  let kind = 'poster';
  const kindMatch = new RegExp(`\\b(${KIND_WORDS.join('|')})\\b`, 'i').exec(text);
  if (kindMatch) kind = kindMatch[1].toLowerCase();
  const prefix = kindMatch ? text.slice(0, kindMatch.index).trim() : '';
  // Drop the kind word and any leading connective ("poster for", "logo of").
  let rest = text.replace(new RegExp(`^.*?\\b(?:${KIND_WORDS.join('|')})\\b`, 'i'), '').trim();
  rest = rest.replace(/^(?:for|of|about|promoting|advertising|featuring)\b/i, '').trim();
  rest = rest.replace(/^(?:a|an|the|my|our|some)\b/i, '').trim();
  rest = rest.replace(/^(?:a|an|the|my|our)\b/i, '').trim(); // "for a the ..." — a second article
  return { kind, rest, prefix };
}

// Style adjectives that ride in front of the kind word but are not part of a brand ("a clean logo").
const PREFIX_STYLE_NOISE = /\b(?:new|clean|simple|vector|svg|png|minimal|minimalist)\b/gi;

/**
 * BRAND / SPEC split. Handles "<Brand> logo like/with/that has/: <description>" (the brand rides
 * BEFORE the kind word: "the Quik Burrito logo like the one on their wall: a round seal …") and
 * "a logo for <Brand> with/that has/: <description>". Returns the head the name is parsed from and
 * the spec text; when no visual description is present it returns the payload untouched, so every
 * other phrasing parses exactly as before.
 */
function splitSubjectAndSpec(prefix: string, rest: string): { head: string; specText: string } {
  const brandPrefix = prefix
    .replace(/^.*\b(?:make|create|design|generate|build|produce|draw|redo|recreate|remake|give\s+me|get\s+me|do)\b\s*/i, '')
    .replace(/^(?:me\s+)?(?:a|an|the|some|our|my|their|his|her)\b\s*/i, '')
    .replace(PREFIX_STYLE_NOISE, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (brandPrefix && !/^(?:for|of|about|promoting|advertising)\b/i.test(rest)) {
    const lead = rest ? leadingSpec(rest) : null;
    if (!rest || lead) return { head: brandPrefix, specText: lead ?? '' };
  }
  const split = splitBrandSpec(rest);
  return split ? { head: split.head, specText: split.spec } : { head: rest, specText: '' };
}

function extractLocation(rest: string): { location: string; rest: string } {
  // "in phoenix az", "in phx az", "in phoenix, arizona"
  const m = /\bin\s+([a-z][a-z.\s,'-]{1,40})$/i.exec(rest);
  if (!m) return { location: '', rest };
  const raw = m[1].replace(/[.,]/g, ' ').replace(/\s+/g, ' ').trim();
  const tokens = raw.split(' ').filter(Boolean);
  const parts: string[] = [];
  let state = '';
  for (const tok of tokens) {
    if (STATE_CODES.has(tok)) { state = tok.toUpperCase(); continue; }
    parts.push(CITY_ABBR[tok] ?? titleCase(tok));
  }
  const city = parts.join(' ').trim();
  const location = [city, state].filter(Boolean).join(', ');
  return { location, rest: rest.slice(0, m.index).trim() };
}

function extractKicker(rest: string): { kicker: string; rest: string } {
  for (const term of KICKER_TERMS) {
    const re = new RegExp(`\\b${term.replace(/\s+/g, '\\s+')}\\b`, 'i');
    if (re.test(rest)) {
      return { kicker: term.toUpperCase(), rest: rest.replace(re, ' ').replace(/\s+/g, ' ').trim() };
    }
  }
  return { kicker: '', rest };
}

function stripEntityNoise(rest: string): string {
  let out = ` ${rest} `;
  for (const noise of ENTITY_NOISE) {
    out = out.replace(new RegExp(`\\s${noise.replace(/\s+/g, '\\s+')}\\s`, 'ig'), ' ');
  }
  return out.replace(/\s+/g, ' ').trim();
}

function splitTitleLines(subject: string): string[] {
  const words = subject.toUpperCase().split(/\s+/).filter(Boolean);
  if (words.length <= 1) return words;
  if (words.length === 2) return words;
  // 3+ words: balance into two lines by character length.
  const mid = Math.ceil(words.length / 2);
  return [words.slice(0, mid).join(' '), words.slice(mid).join(' ')];
}

function pickPalette(seed: string): PosterPalette {
  const h = createHash('sha256').update(seed.toLowerCase()).digest();
  return PALETTES[h[0] % PALETTES.length];
}

// An EXPLICIT name marker names the subject outright: "a taco shop called Midnight
// Taco", "a bakery named Sweet Spot", or a quoted "Midnight Taco". Without this, the
// generic extractor keeps the descriptor and marker word ("taco shop called ...") and
// title-cases the whole thing into "Taco Called Midnight Taco" — a wrongly-named
// artifact. High precision: it fires ONLY when a marker/quote is present, and returns
// null otherwise so the existing extraction is completely unchanged for every other
// phrasing. Location is already stripped upstream, so the name runs to the end (minus a
// trailing "that/which/serving ..." clause).
function extractExplicitName(rest: string): string | null {
  // Double quotes only — a straight/curly apostrophe (Vito's, let's) must never be read
  // as a name delimiter, so single quotes are deliberately excluded here.
  const quoted = /["“”]([^"“”]{2,60})["“”]/.exec(rest);
  if (quoted) return quoted[1].trim() || null;
  const marker = /\b(?:called|named|by\s+the\s+name\s+of|go(?:es)?\s+by)\s+(.+)$/i.exec(rest);
  if (marker) {
    const name = marker[1]
      .replace(/\s+(?:that|which|who|where|serving|specializing|located|near)\b.*$/i, '')
      .replace(/[.?!,;:]+$/g, '')
      .trim();
    return name || null;
  }
  return null;
}

// An APPOSITIVE names the subject too: "El Sol Tacos, a taco truck" — the name comes before the comma and
// the ", a/an/the <descriptor>" after it describes it. The descriptor feeds the kicker, never the name.
function splitAppositive(rest: string): { name: string; descriptor: string } | null {
  const m = /^(.+?),\s*(?:a|an|the|una?|el|la)\s+(.+)$/i.exec(rest);
  if (!m || m[1].trim().split(/\s+/).length > 6) return null;
  return { name: m[1].trim(), descriptor: m[2].replace(/[.?!,;:]+$/g, '').trim() };
}

// WHAT IT IS, in the operator's words: the kicker when one was detected, else the phrase that described the name
// ("taco truck named El Sol" → "taco truck"). Determiners, possessives ("my cousin's") and filler adjectives are
// not the trade; a phrase longer than three words, or one made only of generic entity words ("my business called
// X"), describes nothing a reference search could use.
const DESCRIPTOR_FILLER = /^(?:a|an|the|my|our|your|his|her|their|this|that|un|una|el|la|new|brand-new|little|local|small|family|owned|family-owned)$/;
const GENERIC_DESCRIPTOR = /^(?:business|company|brand|place|spot|thing|team|club|league|squad|crew|group|event|shop|store|organization|org|startup|project|page)$/;
function describedAs(kicker: string, phrase: string): string | undefined {
  if (kicker) return kicker.toLowerCase();
  const words = phrase.split(/["“”]/)[0].toLowerCase().replace(/[^a-z0-9'’\s-]+/g, ' ').split(/\s+/)
    .filter((word) => word && !DESCRIPTOR_FILLER.test(word) && !/['’]s$/.test(word));
  if (words.length === 0 || words.length > 3 || words.every((word) => GENERIC_DESCRIPTOR.test(word))) return undefined;
  return words.join(' ');
}

// Leading articles are not initials: "El Sol Tacos" → "ST", not "EST" (which reads as "established").
const MONOGRAM_ARTICLES = /^(?:the|el|la|los|las|le|les|il|lo|der|die|das|de|a|an)$/i;
const MONOGRAM_RESERVED = new Set(['EST', 'INC', 'LLC', 'LTD', 'CO', 'ETC', 'ASS', 'KKK']);
function monogramOf(subject: string): string {
  const words = subject.split(/\s+/).filter(Boolean);
  const content = words.length > 1 && MONOGRAM_ARTICLES.test(words[0]) ? words.slice(1) : words;
  let mono = content.slice(0, 3).map((w) => w[0]?.toUpperCase() ?? '').join('');
  if (MONOGRAM_RESERVED.has(mono)) mono = mono.slice(0, 2);
  return mono || subject.slice(0, 2).toUpperCase();
}

export function parsePosterBrief(transcript: string): PosterBrief {
  // Trailing output-format instructions ("Give me a clean SVG.") are delivery, never the name.
  const { text: request, format } = extractOutputFormat(transcript);
  const { kind, rest: payload, prefix } = stripCommand(request);
  // The visual description is split off BEFORE any name parsing, so a spec sentence can never
  // become the brand ("Designed a logo for Like The One On Their Wall: A Round Seal …").
  const { head: afterCommand, specText } = splitSubjectAndSpec(prefix, payload);
  const spec = specText ? parseDesignSpec(specText) : null;
  const { location, rest: afterLoc } = extractLocation(afterCommand.replace(/[\s,;:]+$/g, ''));
  // An explicit "called/named X" (or quoted) name IS the subject. When absent this is
  // null and `subjectSource` is exactly `afterLoc`, so every other phrasing is unchanged.
  const explicitName = extractExplicitName(afterLoc);
  const appositive = explicitName ? null : splitAppositive(afterLoc);
  const subjectSource = explicitName ?? appositive?.name ?? afterLoc;
  const extracted = extractKicker(subjectSource);
  const { rest: afterKicker } = extracted;
  // The appositive's descriptor ("taco truck") is the kicker when the name itself carries none.
  const descriptorKicker = appositive && appositive.descriptor.split(/\s+/).length <= 3 ? appositive.descriptor.toUpperCase() : '';
  // "a bakery called Sweet Spot": the words before the name marker say WHAT it is — the kicker — never the name.
  const markedDescriptor = explicitName ? (afterLoc.split(/\b(?:called|named|by\s+the\s+name\s+of|go(?:es)?\s+by)\b/i)[0] ?? '') : '';
  const kicker = extracted.kicker
    || (appositive ? (extractKicker(appositive.descriptor).kicker || descriptorKicker) : '')
    || (markedDescriptor ? extractKicker(markedDescriptor).kicker : '');
  const cleaned = stripEntityNoise(afterKicker);

  // When the kicker term was the entire subject ("a poster for coffee",
  // "a bakery", "live music"), removing it leaves no subject text. Retain the
  // pre-kicker phrase so the subject is the word the operator supplied rather
  // than "Untitled"; the kicker still renders separately above the headline.
  const preKicker = stripEntityNoise(subjectSource);
  const subjectRaw = cleaned || preKicker || afterKicker || 'Untitled';
  const subject = titleCase(subjectRaw).trim() || 'Untitled';
  const titleLines = splitTitleLines(subject);
  const monogram = monogramOf(subject);
  const descriptor = describedAs(kicker, appositive?.descriptor ?? markedDescriptor);

  return {
    subject, titleLines, kicker, location, monogram, palette: pickPalette(subject), kind,
    ...(descriptor ? { descriptor } : {}),
    ...(spec ? { spec } : {}),
    ...(format ? { format } : {}),
  };
}

// Approximate glyph advance for a heavy condensed sans, uppercase. Used to size
// the headline so the longest line fills the frame without overflowing it.
const CHAR_ADVANCE = 0.60;

function fitFontSize(line: string, maxWidth: number, cap: number): number {
  const len = Math.max(line.length, 1);
  return Math.min(cap, Math.floor(maxWidth / (len * CHAR_ADVANCE)));
}

const W = 1080;
const H = 1440;
const DISPLAY_FONT = "'Arial Black','Helvetica Neue',Impact,'Franklin Gothic Heavy',sans-serif";
const LABEL_FONT = "'Helvetica Neue',Arial,'Segoe UI',sans-serif";

// FESTIVE ornaments: a papel picado string across the top (swallow-tail flags with cut-outs) and
// deterministic confetti kept clear of the headline zone. Seeded from the subject so the same
// request always yields the same bytes.
function renderFestiveOrnaments(seed: string, colors: string[], ground: string, margin: number, inner: number): string {
  const flags = 9;
  const gap = 8;
  const fw = (inner - 40 - gap * (flags - 1)) / flags;
  const top = margin + 22;
  const fh = 128;
  const parts: string[] = [`<path d="M${margin + 8},${top} Q${W / 2},${top + 26} ${W - margin - 8},${top}" fill="none" stroke="${colors[1 % colors.length]}" stroke-width="3" opacity="0.9"/>`];
  for (let i = 0; i < flags; i++) {
    const x = margin + 20 + i * (fw + gap);
    const sag = Math.round(Math.sin((i / (flags - 1)) * Math.PI) * 18);
    const y = top + sag;
    const c = colors[i % colors.length];
    const n = fw / 4;
    const tail = Array.from({ length: 4 }, (_, k) => `${x + fw - k * n},${y + fh} ${x + fw - k * n - n / 2},${y + fh - 16}`).join(' ');
    parts.push(`<polygon points="${x},${y} ${x + fw},${y} ${tail} ${x},${y + fh}" fill="${c}" transform="rotate(${i % 2 ? 2 : -2} ${x + fw / 2} ${y})"/>`);
    // Cut-outs: a diamond and two small holes in ground color — the punched-paper look.
    const cx = x + fw / 2, cy = y + fh * 0.45;
    parts.push(`<polygon points="${cx},${cy - 22} ${cx + 16},${cy} ${cx},${cy + 22} ${cx - 16},${cy}" fill="${ground}"/>`);
    parts.push(`<circle cx="${cx - fw * 0.28}" cy="${cy}" r="6" fill="${ground}"/><circle cx="${cx + fw * 0.28}" cy="${cy}" r="6" fill="${ground}"/>`);
  }
  const h = createHash('sha256').update(`confetti:${seed.toLowerCase()}`).digest();
  // Two bands clear of the headline: under the kicker, and above the bottom bar.
  const zones: Array<[number, number]> = [[300, 420], [1120, 1236]];
  for (let i = 0; i < 28; i++) {
    const [z0, z1] = zones[i % 2];
    const x = margin + 24 + (h[i % 32] / 255) * (inner - 48);
    const y = z0 + (h[(i + 7) % 32] / 255) * (z1 - z0);
    const c = colors[i % colors.length];
    const rot = Math.round((h[(i + 13) % 32] / 255) * 180);
    parts.push(i % 3 === 0
      ? `<circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="7" fill="${c}"/>`
      : `<rect x="${(x - 11).toFixed(1)}" y="${(y - 4).toFixed(1)}" width="22" height="8" rx="2" fill="${c}" transform="rotate(${rot} ${x.toFixed(1)} ${y.toFixed(1)})"/>`);
  }
  return `<!-- festive: papel picado + confetti (from the operator's visual taste) -->\n  ${parts.join('\n  ')}`;
}

export function renderPosterSvg(brief: PosterBrief): string {
  const p = brief.palette;
  const margin = 56;
  const inner = W - margin * 2;

  const titleLines = brief.titleLines.length ? brief.titleLines : [brief.subject.toUpperCase()];
  const longest = titleLines.reduce((a, b) => (a.length >= b.length ? a : b), '');
  // A festive headline is tilted; tilting a full-width line pushes its ends past the frame, so it
  // fits a narrower budget (and heavy display faces run wider than the advance estimate).
  const titleSize = fitFontSize(longest, brief.style === 'festive' ? inner - 140 : inner, 208);
  const lineHeight = Math.round(titleSize * 1.02);
  const titleBlockH = lineHeight * titleLines.length;
  // Vertically center the headline block a touch above middle.
  const titleTop = Math.round(H * 0.46 - titleBlockH / 2);

  const kicker = brief.kicker || brief.kind.toUpperCase();
  const monogram = xmlEscape(brief.monogram);

  const titleTspans = titleLines.map((raw, i) => {
    const y = titleTop + lineHeight * (i + 1) - Math.round(titleSize * 0.22);
    const fill = i === titleLines.length - 1 && titleLines.length > 1 ? p.accent : p.ink;
    return `<text x="${W / 2}" y="${y}" text-anchor="middle" font-family="${DISPLAY_FONT}" font-weight="900" font-size="${titleSize}" letter-spacing="-2" fill="${fill}">${xmlEscape(raw)}</text>`;
  }).join('\n    ');

  const bottomBarY = H - 176;
  const barLabelLeft = xmlEscape(kicker);
  const barLabelRight = xmlEscape(brief.location || brief.subject.toUpperCase());

  const festive = brief.style === 'festive';
  const colors = p.confetti?.length ? p.confetti : [p.accent, p.band, p.sub];
  // Festive: the papel picado string owns the top of the frame, so the kicker drops beneath it.
  const kickerY = festive ? 262 : 150;
  // Secondary lines (operator offers / must-say wording) ride accent ribbons under the location.
  const secondary = (brief.secondaryLines ?? []).filter(Boolean).slice(0, 2);
  const secondaryTop = titleTop + titleBlockH + (brief.location ? 160 : 70);
  const secondarySvg = secondary.map((line, i) => {
    const size = Math.min(46, Math.floor((inner - 120) / (Math.max(line.length, 1) * 0.66)));
    const width = Math.min(inner - 40, Math.round(line.length * size * 0.66 + 90));
    const y = secondaryTop + i * 100;
    const fill = i === 0 ? p.accent : p.band;
    const ink = i === 0 ? p.ground0 : p.ink;
    return `<rect x="${W / 2 - width / 2}" y="${y}" width="${width}" height="80" rx="6" fill="${fill}"/>
  <text x="${W / 2}" y="${y + 40 + Math.round(size * 0.36)}" text-anchor="middle" font-family="${LABEL_FONT}" font-weight="900" font-size="${size}" letter-spacing="2" fill="${ink}">${xmlEscape(line)}</text>`;
  }).join('\n  ');
  // The corner wedge would collide with a second ribbon; festive swaps it for confetti.
  const showWedge = !festive && secondary.length < 2;
  const festiveSvg = festive ? renderFestiveOrnaments(brief.subject, colors, p.ground0, margin, inner) : '';

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" role="img" aria-label="${xmlEscape(brief.subject)} poster">
  <defs>
    <linearGradient id="ground" x1="0" y1="0" x2="0.35" y2="1">
      <stop offset="0" stop-color="${p.ground0}"/>
      <stop offset="1" stop-color="${p.ground1}"/>
    </linearGradient>
    <linearGradient id="bandgrad" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="${p.band}" stop-opacity="0.9"/>
      <stop offset="1" stop-color="${p.band}" stop-opacity="0.25"/>
    </linearGradient>
    <filter id="soft" x="-20%" y="-20%" width="140%" height="140%">
      <feDropShadow dx="0" dy="10" stdDeviation="18" flood-color="#000000" flood-opacity="0.45"/>
    </filter>
  </defs>

  <!-- ground -->
  <rect width="${W}" height="${H}" fill="url(#ground)"/>

  <!-- diagonal energy band (single, spanning the ground for dynamism) -->
  <polygon points="-120,${H * 0.34} ${W * 0.55},-160 ${W + 160},${H * 0.12} ${W + 160},${H * 0.40} ${W * 0.30},${H * 0.92} -120,${H * 0.72}" fill="url(#bandgrad)"/>
  ${showWedge ? `<!-- crisp accent wedge, lower-left corner — pop without crossing the headline -->
  <polygon points="${margin},${H - margin} ${margin},${H * 0.72} ${W * 0.30},${H - margin}" fill="${p.accent}" opacity="0.9"/>` : ''}
  ${festiveSvg}

  <!-- ghosted monogram watermark -->
  <text x="${W / 2}" y="${H * 0.60}" text-anchor="middle" font-family="${DISPLAY_FONT}" font-weight="900" font-size="760" fill="${p.ink}" opacity="0.05" letter-spacing="-20">${monogram}</text>

  <!-- inset frame -->
  <rect x="${margin}" y="${margin}" width="${inner}" height="${H - margin * 2}" fill="none" stroke="${p.accent}" stroke-opacity="0.55" stroke-width="3"/>

  <!-- kicker -->
  <g>
    <line x1="${margin + 40}" y1="${kickerY}" x2="${W / 2 - 24 - kicker.length * 9}" y2="${kickerY}" stroke="${p.accent}" stroke-width="2" stroke-opacity="0.8"/>
    <line x1="${W / 2 + 24 + kicker.length * 9}" y1="${kickerY}" x2="${W - margin - 40}" y2="${kickerY}" stroke="${p.accent}" stroke-width="2" stroke-opacity="0.8"/>
    <text x="${W / 2}" y="${kickerY + 10}" text-anchor="middle" font-family="${LABEL_FONT}" font-weight="700" font-size="34" letter-spacing="10" fill="${p.accent}">${barLabelLeft}</text>
  </g>

  <!-- headline -->
  <g filter="url(#soft)"${festive ? ` transform="rotate(-3 ${W / 2} ${titleTop + titleBlockH / 2})"` : ''}>
    ${titleTspans}
  </g>

  <!-- accent underline slab, centered beneath the headline -->
  <rect x="${W / 2 - 200}" y="${titleTop + titleBlockH + 20}" width="400" height="14" rx="2" fill="${p.accent}"/>

  <!-- location sub-line -->
  ${brief.location ? `<text x="${W / 2}" y="${titleTop + titleBlockH + 108}" text-anchor="middle" font-family="${LABEL_FONT}" font-weight="600" font-size="42" letter-spacing="8" fill="${p.ink}" opacity="0.9">${xmlEscape(brief.location.toUpperCase())}</text>` : ''}

  ${secondarySvg ? `<!-- operator direction: offers / must-say lines -->
  ${secondarySvg}` : ''}

  <!-- bottom bar -->
  <rect x="${margin}" y="${bottomBarY}" width="${inner}" height="96" fill="${p.accent}"/>
  <text x="${margin + 34}" y="${bottomBarY + 62}" text-anchor="start" font-family="${LABEL_FONT}" font-weight="800" font-size="34" letter-spacing="4" fill="${p.ground0}">${barLabelLeft}</text>
  <text x="${W - margin - 34}" y="${bottomBarY + 62}" text-anchor="end" font-family="${LABEL_FONT}" font-weight="800" font-size="34" letter-spacing="4" fill="${p.ground0}">${barLabelRight}</text>
</svg>`;
}

// ── EMBLEM (logo / badge / emblem / crest) ───────────────────────────────────
// A compact, centered mark on a square frame — a monogram roundel with the name on
// a slab beneath. This is a genuinely logo-shaped artifact, not a portrait poster.
const EMBLEM_SIZE = 800;

export function renderEmblemSvg(brief: PosterBrief): string {
  const p = brief.palette;
  const S = EMBLEM_SIZE;
  const cx = S / 2;
  const cy = Math.round(S * 0.44);
  const r = Math.round(S * 0.30);
  const monogram = xmlEscape(brief.monogram);
  // A mark never labels itself "LOGO": the kicker is the business's own descriptor or its city, else nothing.
  const kicker = xmlEscape(brief.kicker || (brief.location ? brief.location.toUpperCase() : ''));
  const nameUpper = brief.subject.toUpperCase();
  // The slab is set in the heavy display face (Arial Black, ~0.8em per capital), not the condensed advance.
  const nameSize = Math.min(76, Math.floor((S - 220) / (Math.max(nameUpper.length, 1) * 0.8)));
  const monoSize = Math.round(r * 1.35 / Math.max(brief.monogram.length, 1) * 1.4);

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${S}" height="${S}" viewBox="0 0 ${S} ${S}" role="img" aria-label="${xmlEscape(brief.subject)} ${xmlEscape(brief.kind)}">
  <defs>
    <linearGradient id="ground" x1="0" y1="0" x2="0.35" y2="1">
      <stop offset="0" stop-color="${p.ground0}"/>
      <stop offset="1" stop-color="${p.ground1}"/>
    </linearGradient>
    <filter id="soft" x="-20%" y="-20%" width="140%" height="140%">
      <feDropShadow dx="0" dy="8" stdDeviation="14" flood-color="#000000" flood-opacity="0.45"/>
    </filter>
  </defs>

  <!-- rounded ground -->
  <rect width="${S}" height="${S}" rx="56" fill="url(#ground)"/>

  <!-- roundel -->
  <circle cx="${cx}" cy="${cy}" r="${r + 18}" fill="none" stroke="${p.accent}" stroke-width="6" stroke-opacity="0.85"/>
  <circle cx="${cx}" cy="${cy}" r="${r}" fill="${p.band}"/>
  <circle cx="${cx}" cy="${cy}" r="${r}" fill="none" stroke="${p.accent}" stroke-width="3" stroke-opacity="0.6"/>

  <!-- monogram -->
  <g filter="url(#soft)">
    <text x="${cx}" y="${cy + Math.round(monoSize * 0.34)}" text-anchor="middle" font-family="${DISPLAY_FONT}" font-weight="900" font-size="${monoSize}" letter-spacing="-4" fill="${p.ink}">${monogram}</text>
  </g>

  <!-- kicker -->
  <text x="${cx}" y="${Math.round(S * 0.08) + 24}" text-anchor="middle" font-family="${LABEL_FONT}" font-weight="700" font-size="30" letter-spacing="9" fill="${p.accent}">${kicker}</text>

  <!-- name slab -->
  <rect x="80" y="${S - 190}" width="${S - 160}" height="104" rx="10" fill="${p.accent}"/>
  <text x="${cx}" y="${S - 122}" text-anchor="middle" font-family="${DISPLAY_FONT}" font-weight="900" font-size="${nameSize}" letter-spacing="0" fill="${p.ground0}">${xmlEscape(nameUpper)}</text>
</svg>`;
}

// ── BANNER (banner / billboard / wallpaper / thumbnail) ───────────────────────
// A wide, landscape composition — the headline reads left-to-right across the
// frame with the accent block on the right, the shape a banner/thumbnail needs.
const BANNER_W = 1600;
const BANNER_H = 600;

export function renderBannerSvg(brief: PosterBrief): string {
  const p = brief.palette;
  const W2 = BANNER_W;
  const H2 = BANNER_H;
  const margin = 56;
  const monogram = xmlEscape(brief.monogram);
  const kicker = xmlEscape(brief.kicker || brief.kind.toUpperCase());
  const nameUpper = brief.subject.toUpperCase();
  const nameSize = fitFontSize(nameUpper, Math.round(W2 * 0.62), 132);

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W2}" height="${H2}" viewBox="0 0 ${W2} ${H2}" role="img" aria-label="${xmlEscape(brief.subject)} ${xmlEscape(brief.kind)}">
  <defs>
    <linearGradient id="ground" x1="0" y1="0" x2="1" y2="0.6">
      <stop offset="0" stop-color="${p.ground0}"/>
      <stop offset="1" stop-color="${p.ground1}"/>
    </linearGradient>
    <linearGradient id="bandgrad" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="${p.band}" stop-opacity="0.9"/>
      <stop offset="1" stop-color="${p.band}" stop-opacity="0.2"/>
    </linearGradient>
    <filter id="soft" x="-20%" y="-20%" width="140%" height="140%">
      <feDropShadow dx="0" dy="8" stdDeviation="14" flood-color="#000000" flood-opacity="0.45"/>
    </filter>
  </defs>

  <!-- ground -->
  <rect width="${W2}" height="${H2}" fill="url(#ground)"/>
  <!-- diagonal band -->
  <polygon points="${W2 * 0.55},-40 ${W2 + 60},-40 ${W2 + 60},${H2 + 40} ${W2 * 0.72},${H2 + 40}" fill="url(#bandgrad)"/>
  <!-- right accent slab -->
  <rect x="${W2 - 26}" y="0" width="26" height="${H2}" fill="${p.accent}"/>

  <!-- ghosted monogram watermark, right -->
  <text x="${W2 * 0.82}" y="${H2 * 0.78}" text-anchor="middle" font-family="${DISPLAY_FONT}" font-weight="900" font-size="440" fill="${p.ink}" opacity="0.06" letter-spacing="-16">${monogram}</text>

  <!-- inset frame -->
  <rect x="${margin}" y="${margin}" width="${W2 - margin * 2}" height="${H2 - margin * 2}" fill="none" stroke="${p.accent}" stroke-opacity="0.5" stroke-width="3"/>

  <!-- kicker -->
  <text x="${margin + 34}" y="${margin + 70}" text-anchor="start" font-family="${LABEL_FONT}" font-weight="700" font-size="32" letter-spacing="10" fill="${p.accent}">${kicker}</text>

  <!-- headline -->
  <g filter="url(#soft)">
    <text x="${margin + 30}" y="${Math.round(H2 * 0.60)}" text-anchor="start" font-family="${DISPLAY_FONT}" font-weight="900" font-size="${nameSize}" letter-spacing="-3" fill="${p.ink}">${xmlEscape(nameUpper)}</text>
  </g>
  <rect x="${margin + 34}" y="${Math.round(H2 * 0.66)}" width="360" height="12" rx="2" fill="${p.accent}"/>

  ${brief.location ? `<text x="${margin + 34}" y="${Math.round(H2 * 0.82)}" text-anchor="start" font-family="${LABEL_FONT}" font-weight="600" font-size="36" letter-spacing="6" fill="${p.ink}" opacity="0.9">${xmlEscape(brief.location.toUpperCase())}</text>` : ''}
</svg>`;
}

// Select the composition that matches the requested kind. A poster-family kind
// (the default) keeps the portrait poster; a logo/badge gets the square emblem; a
// banner/billboard/wallpaper/thumbnail gets the landscape banner.
/** True when the brief is an emblem-family kind carrying the operator's own visual description. */
export function rendersFromSpec(brief: PosterBrief): brief is PosterBrief & { spec: DesignSpec } {
  return Boolean(brief.spec) && EMBLEM_KINDS.has(brief.kind);
}

export function renderDesignSvg(brief: PosterBrief): string {
  // An operator-described mark (round seal / shield / square, named ring colors, mascot) is drawn as
  // described; the house emblem is only for a logo nobody described.
  if (rendersFromSpec(brief)) return renderSpecEmblemSvg(brief);
  if (EMBLEM_KINDS.has(brief.kind)) return renderEmblemSvg(brief);
  if (BANNER_KINDS.has(brief.kind)) return renderBannerSvg(brief);
  return renderPosterSvg(brief);
}

export interface GeneratedPoster {
  brief: PosterBrief;
  svg: string;
  /** sha256 of the SVG bytes — a stable content proof. */
  contentHash: string;
  /** Absolute path to the written .svg file (real artifact the operator can open). */
  svgPath: string;
  /** Absolute path to an .html wrapper that renders the poster full-bleed. */
  htmlPath: string;
  fileStem: string;
  /** The same bytes were already on disk: this request reproduced an earlier design, nothing new was drawn. */
  existedBefore: boolean;
}

export interface PosterBriefOverrides {
  /** Reference-derived palette (poster-reference-grounding): the design is grounded in the
   *  subject's real visual world instead of a seed-picked house scheme. */
  palette?: PosterPalette;
  /** An explicit color the operator asked for — overrides the accent, their word wins. */
  accentOverride?: string;
  /** Operator-stated secondary lines (offers / must-say wording) from the creative direction. */
  secondaryLines?: string[];
  /** Composition style from the operator's visual taste. */
  style?: 'festive' | 'standard';
}

/** The brief a design is drawn from: the parsed request with the grounding/direction overrides applied in the one
 *  order every renderer shares (the vector engine here, the Blender poster lane). */
export function resolvePosterBrief(transcript: string, overrides: PosterBriefOverrides = {}): PosterBrief {
  const brief = parsePosterBrief(transcript);
  if (overrides.palette) brief.palette = overrides.palette;
  if (overrides.accentOverride) brief.palette = { ...brief.palette, accent: overrides.accentOverride };
  if (overrides.secondaryLines?.length) brief.secondaryLines = overrides.secondaryLines;
  if (overrides.style) brief.style = overrides.style;
  // The operator's stated colors outrank every other palette source (seed, references, taste).
  if (rendersFromSpec(brief)) brief.palette = specPalette(brief.spec, brief.palette);
  return brief;
}

function slugify(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 48) || 'poster';
}

/**
 * Parse a spoken brief, compose the SVG, and write real files. Deterministic:
 * the same transcript yields the same bytes (the file stem is content-hashed,
 * not clock-stamped), so a poster is replayable and never invents a fact the
 * operator did not say.
 */
export function generatePoster(params: { tenantId: string; transcript: string } & PosterBriefOverrides): GeneratedPoster {
  const brief = resolvePosterBrief(params.transcript, params);
  const svg = renderDesignSvg(brief);
  const contentHash = createHash('sha256').update(svg).digest('hex');
  const fileStem = `${slugify(brief.subject)}-${brief.kind}-${contentHash.slice(0, 10)}`;

  const dir = getGeneratedMediaDir();
  const svgPath = join(dir, `${fileStem}.svg`);
  const htmlPath = join(dir, `${fileStem}.html`);
  const existedBefore = existsSync(svgPath);
  writeFileSync(svgPath, svg, 'utf8');
  writeFileSync(htmlPath, `<!doctype html><html><head><meta charset="utf-8"><title>${xmlEscape(brief.subject)} — ${xmlEscape(brief.kind)}</title><style>html,body{margin:0;height:100%;background:#0a0a0a;display:grid;place-items:center}svg{max-width:96vw;max-height:96vh;height:auto;box-shadow:0 30px 80px rgba(0,0,0,.6)}</style></head><body>${svg}</body></html>`, 'utf8');

  return { brief, svg, contentHash, svgPath, htmlPath, fileStem, existedBefore };
}
