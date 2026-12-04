// The operator's creative direction must SHAPE the design, not just ride along as evidence.
//
// The poster headline is parsed from the request alone (route-dispatch designInput) — parsing
// the six-answer brief as poster text is what produced the "VALLEY TITANS … OPERATOR CREATIVE
// DIRECTION" headline. So the direction enters the design here, as STRUCTURED choices:
//   visualTaste  → palette family + composition style ("warm, festive, papel picado" → fiesta)
//   purpose/story/mustHave → secondary lines: explicit offers ("free horchata for the first 50")
//                            and wording the operator said must appear (quoted / "must say X")
//   mustAvoid    → filters (e.g. "no fake prices" drops any currency amount from secondary lines)
// Deterministic and conservative: a taste that names no known color world returns no palette
// (the grounded/seed palette stays), and a line is only surfaced when the operator said it.

import type { PosterPalette } from './poster-design-engine.js';

export type PosterStyle = 'festive' | 'standard';

export interface PosterDirectionAnswers {
  purposeAudience?: string;
  meaningStory?: string;
  visualTaste?: string;
  mustHave?: string;
  mustAvoid?: string;
  successTest?: string;
}

export interface PosterDirectionDesign {
  /** Palette chosen from the visual-taste answer; null when the taste names no color world. */
  palette: PosterPalette | null;
  style: PosterStyle;
  /** Operator-stated offers / must-say wording, uppercased, max 2. */
  secondaryLines: string[];
  /** The taste words that selected the palette/style — evidence of WHY the design looks this way. */
  tasteTerms: string[];
}

interface TasteFamily { palette: PosterPalette; terms: string[]; festive?: boolean }

// Each family is a complete, contrast-checked scheme on a dark ground (the renderers draw light
// ink on the ground). Terms are matched as whole words/phrases against the visual-taste answer.
// Order matters on a tie: the earlier (more specific) family wins.
const TASTE_FAMILIES: TasteFamily[] = [
  {
    festive: true,
    terms: ['festive', 'fiesta', 'papel picado', 'mexican', 'hand-painted', 'bright', 'vibrant', 'colorful', 'colourful', 'celebration', 'carnival', 'saturated', 'street style', 'mercado'],
    palette: { name: 'fiesta-marigold', ground0: '#3A0A1F', ground1: '#5A0F2E', band: '#D6336C', accent: '#FFC21A', ink: '#FFF8EC', sub: '#FFD9A8',
      confetti: ['#E6397A', '#FFC21A', '#1FB5A8', '#F2672E', '#7B4BD6', '#3DAE4B'] },
  },
  {
    terms: ['warm', 'tungsten', 'cozy', 'cosy', 'earthy', 'rustic', 'amber', 'sunset', 'terracotta', 'copper', 'golden hour'],
    palette: { name: 'warm-amber', ground0: '#1C0F08', ground1: '#2B170C', band: '#8A3B12', accent: '#F2A03D', ink: '#FFF6E8', sub: '#E7C9A6' },
  },
  {
    terms: ['elegant', 'luxury', 'luxurious', 'premium', 'classy', 'refined', 'upscale', 'sophisticated', 'art deco'],
    palette: { name: 'luxe-gold', ground0: '#0D0B08', ground1: '#17130D', band: '#3A2F1E', accent: '#D4AF37', ink: '#FAF6EC', sub: '#CFC3A6' },
  },
  {
    terms: ['cool', 'calm', 'serene', 'clean', 'minimal', 'minimalist', 'ocean', 'icy', 'coastal', 'fresh'],
    palette: { name: 'cool-tide', ground0: '#0A1622', ground1: '#0F2233', band: '#1D4E6E', accent: '#7DD3FC', ink: '#FFFFFF', sub: '#A9C6DB' },
  },
  {
    terms: ['soft', 'pastel', 'sweet', 'playful', 'whimsical', 'dreamy', 'cute'],
    palette: { name: 'pastel-berry', ground0: '#24162A', ground1: '#33203B', band: '#8E5A9B', accent: '#F9B4D0', ink: '#FFFFFF', sub: '#E3C8EC' },
  },
  {
    terms: ['dark', 'moody', 'gritty', 'edgy', 'grunge', 'industrial', 'noir', 'aggressive'],
    palette: { name: 'noir-red', ground0: '#0B0B0D', ground1: '#15151A', band: '#2E2E36', accent: '#E53935', ink: '#FFFFFF', sub: '#A3A3AD' },
  },
];

const phrase = (term: string): string => term.replace(/[-\s]+/g, '[-\\s]+');

/** A negated mention ("no pastels", "not too dark") must not select that family. */
function negated(text: string, term: string): boolean {
  return new RegExp(`\\b(?:no|not|never|without|avoid)\\s+(?:\\w+\\s+){0,2}${phrase(term)}`, 'i').test(text);
}

export function tastePalette(visualTaste: string): { palette: PosterPalette | null; style: PosterStyle; terms: string[] } {
  const text = String(visualTaste ?? '');
  let best: { family: TasteFamily; hits: string[] } | null = null;
  for (const family of TASTE_FAMILIES) {
    const hits = family.terms.filter((term) => new RegExp(`(?<![\\w-])${phrase(term)}(?![\\w-])`, 'i').test(text) && !negated(text, term));
    if (hits.length > 0 && (!best || hits.length > best.hits.length)) best = { family, hits };
  }
  if (!best) return { palette: null, style: 'standard', terms: [] };
  return { palette: best.family.palette, style: best.family.festive ? 'festive' : 'standard', terms: best.hits };
}

// An OFFER is a concrete promise to the audience — only clauses the operator actually said.
const OFFER_MARKER = /(?<![\w-])free(?![\w-])|\d{1,3}\s*%\s*off\b|\bhalf[\s-]+off\b|\bbogo\b|\bbuy\s+one,?\s+get\s+one\b|\btwo\s+for\s+one\b|\b2\s*(?:for|x)\s*1\b|\bgiveaway\b|\braffle\b|\bdoor\s+prizes?\b/i;
const LEADING_CONNECTIVE = /^(?:and|with|plus|also|there\s+will\s+be|there'?s|we\s+have|giving\s+away|featuring|including)\s+/i;
const CURRENCY_AMOUNT = /[$€£]\s?\d|\b\d+(?:\.\d+)?\s*(?:dollars?|bucks|usd)\b/i;

function clauses(text: string): string[] {
  return String(text ?? '')
    .split(/[.;!?\n]|,(?!\d)|\s[—–-]\s/)
    .map((part) => part.replace(/\s+/g, ' ').trim())
    .filter(Boolean);
}

function offerLines(text: string): string[] {
  const out: string[] = [];
  for (const clause of clauses(text)) {
    const at = clause.search(OFFER_MARKER);
    if (at < 0) continue;
    // Start the line at the offer itself, dropping any lead-in the clause carried.
    let line = clause.slice(at).replace(LEADING_CONNECTIVE, '').trim();
    if (line.length > 48) line = line.slice(0, 48).replace(/\s+\S*$/, '');
    if (line.length >= 4) out.push(line);
  }
  return out;
}

// Wording the operator said MUST appear: a double-quoted phrase, or "must say/read/include X".
function mustSayLines(mustHave: string): string[] {
  const text = String(mustHave ?? '');
  const out: string[] = [];
  for (const m of text.matchAll(/["“”]([^"“”]{2,48})["“”]/g)) out.push(m[1].trim());
  for (const m of text.matchAll(/\b(?:must|should|has\s+to|needs?\s+to)\s+(?:say|read|include|show|mention|feature)\s+([^,.;]{2,48})/gi)) {
    out.push(m[1].replace(/^(?:that|the\s+words?)\s+/i, '').replace(/["“”]/g, '').trim());
  }
  return out;
}

function tokens(value: string): string[] {
  return String(value).toLowerCase().replace(/[^a-z0-9%\s]/g, ' ').split(/\s+/).filter((t) => t.length > 1);
}

/**
 * Derive the design choices from the operator's direction answers (complete OR partial — a
 * provisional design still honors what has been said). `alreadyOnPoster` is the text the poster
 * already carries (headline, kicker, location) so a line that only repeats it is skipped.
 */
export function directionDesign(answers: PosterDirectionAnswers, alreadyOnPoster: string): PosterDirectionDesign {
  const { palette, style, terms } = tastePalette(answers.visualTaste ?? '');
  const avoidPrices = /\bprices?\b|\bpricing\b|\bcosts?\b/i.test(answers.mustAvoid ?? '');
  const present = new Set(tokens(alreadyOnPoster));
  const candidates = [
    ...mustSayLines(answers.mustHave ?? ''),
    ...offerLines([answers.purposeAudience, answers.meaningStory, answers.mustHave].filter(Boolean).join('. ')),
  ];
  const seen = new Set<string>();
  const secondaryLines: string[] = [];
  for (const raw of candidates) {
    const line = raw.replace(/\s+/g, ' ').trim();
    const key = line.toLowerCase();
    if (!line || seen.has(key)) continue;
    seen.add(key);
    if (avoidPrices && CURRENCY_AMOUNT.test(line)) continue;
    const toks = tokens(line);
    if (toks.length > 0 && toks.every((t) => present.has(t))) continue; // already on the poster
    secondaryLines.push(line.toUpperCase());
    if (secondaryLines.length === 2) break;
  }
  return { palette, style, secondaryLines, tasteTerms: terms };
}
