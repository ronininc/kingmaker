// LOGO SPEC DESIGN — when the operator DESCRIBES the mark, draw that mark.
//
// "Make the Quik Burrito logo like the one on their restaurant wall: a round seal with a thick
// black outer ring, a mustard yellow ring inside it, and a white center with a black cartoon
// burrito character. Give me a clean SVG." used to become a logo NAMED after the whole sentence,
// with a seed palette and a monogram — the spec was ignored. This module splits such a brief
// into BRAND / DESIGN SPEC / OUTPUT FORMAT, parses the spec deterministically (shape, concentric
// rings with named colors, center fill, mascot noun), and renders it as a real seal: rings as
// stroked shapes, the brand set on the ring (text-on-path), a simple vector mascot stand-in for
// common food nouns (or a clean monogram when the noun is unknown — said honestly). The spec's
// colors win over any seed / taste / reference palette: the operator's word is the authority.
//
// Pure + deterministic: the same brief yields the same bytes, no model, no network.

import type { PosterBrief, PosterPalette } from './poster-design-engine.js';

export type SpecShape = 'round' | 'shield' | 'square';

export interface SpecColor {
  /** The color as the operator said it: "mustard yellow". */
  name: string;
  hex: string;
}

export interface SpecRing extends SpecColor {
  weight: 'thick' | 'normal' | 'thin';
}

export interface SpecMascot {
  /** The noun the operator named: "burrito", "rocket". */
  noun: string;
  /** The glyph we can actually draw for it — null when the noun is unknown (monogram stands in). */
  glyph: MascotGlyph | null;
  color?: SpecColor;
}

export interface DesignSpec {
  shape: SpecShape;
  /** The operator's own word for the shape ("seal", "badge", "shield") — used in the spoken line. */
  shapeWord: string;
  /** Outer → inner. */
  rings: SpecRing[];
  center?: SpecColor;
  mascot?: SpecMascot;
  /** The description text the spec was parsed from (evidence). */
  source: string;
}

type MascotGlyph = 'burrito' | 'taco' | 'hot dog' | 'coffee cup' | 'pizza slice' | 'donut';

// Longest-first so "mustard yellow" wins over "yellow" and "navy blue" over "blue".
const SPEC_COLORS: Array<[string, string]> = ([
  ['mustard yellow', '#E1AD01'], ['mustard', '#E1AD01'], ['golden yellow', '#FFC20E'], ['lemon yellow', '#FFF44F'],
  ['navy blue', '#1E3A8A'], ['royal blue', '#2350C8'], ['sky blue', '#5CB8E6'], ['light blue', '#8EC5F0'], ['dark blue', '#1E2F6B'],
  ['forest green', '#1F5E3A'], ['lime green', '#7ACC29'], ['dark green', '#14532D'], ['kelly green', '#2E9E44'],
  ['hot pink', '#EC4899'], ['off white', '#F5F1E6'], ['off-white', '#F5F1E6'], ['brick red', '#A63A2B'], ['dark red', '#8B1A1A'],
  ['black', '#000000'], ['white', '#FFFFFF'], ['red', '#D62828'], ['crimson', '#B91C1C'], ['maroon', '#7A1F2B'],
  ['orange', '#F77F00'], ['yellow', '#FACC15'], ['gold', '#D4A017'], ['green', '#2E9E44'], ['teal', '#14878C'],
  ['turquoise', '#30C5C0'], ['cyan', '#22D3EE'], ['blue', '#2563EB'], ['navy', '#1E3A8A'], ['purple', '#6D28D9'],
  ['violet', '#7C3AED'], ['pink', '#F472B6'], ['brown', '#6B3E1F'], ['tan', '#D2B48C'], ['beige', '#E8DCC4'],
  ['cream', '#FFF6DC'], ['gray', '#6B7280'], ['grey', '#6B7280'], ['silver', '#C0C6CE'], ['charcoal', '#2B2D31'],
] as Array<[string, string]>).sort((a, b) => b[0].length - a[0].length);

const COLOR_RE = new RegExp(`\\b(${SPEC_COLORS.map(([n]) => n.replace(/[-\s]/g, '[-\\s]')).join('|')})\\b`, 'i');
const COLOR_HEX = new Map(SPEC_COLORS.map(([n, h]) => [n.replace(/-/g, ' '), h]));

// Words that mark text as a VISUAL SPEC (not part of a name, not a poster tagline).
const SPEC_VOCAB = /\b(?:seal|badge|roundel|circle|circular|round|coin|medallion|stamp|shield|square|rings?|border|outline|rim|center|centre|middle|background|mascot|character|cartoon)\b/i;

const MASCOT_NOUNS: Array<[RegExp, MascotGlyph]> = [
  [/\bburritos?\b/i, 'burrito'],
  [/\btacos?\b/i, 'taco'],
  [/\bhot\s*-?\s*dogs?\b/i, 'hot dog'],
  [/\b(?:coffee\s+cups?|coffee\s+mugs?|mugs?|latte|cups?\s+of\s+coffee|coffee)\b/i, 'coffee cup'],
  [/\bpizza(?:\s+slice)?s?\b|\bslice\s+of\s+pizza\b/i, 'pizza slice'],
  [/\b(?:donuts?|doughnuts?)\b/i, 'donut'],
];

function colorOf(text: string): SpecColor | undefined {
  const m = COLOR_RE.exec(text);
  if (!m) return undefined;
  const name = m[1].toLowerCase().replace(/-/g, ' ');
  const hex = COLOR_HEX.get(name);
  return hex ? { name, hex } : undefined;
}

/** True when the text carries visual-spec vocabulary (shape / ring / color / center / mascot). */
export function looksLikeVisualSpec(text: string): boolean {
  return SPEC_VOCAB.test(text) || COLOR_RE.test(text);
}

// Connectors that introduce a description after the brand: "<Brand> logo like …", "… with …",
// "… that has …", "…: …", "…, a round badge …".
const SPEC_CONNECTOR = /(?:\s*:\s*|\s*,\s*|\s+(?:like|with|that\s+ha(?:s|ve)|which\s+ha(?:s|ve)|having|featuring)\s+)/gi;

/**
 * Split "<head><connector><description>" where the description is a visual spec. Returns null
 * when no connector introduces spec vocabulary, so every other phrasing parses exactly as before.
 */
export function splitBrandSpec(rest: string): { head: string; spec: string } | null {
  SPEC_CONNECTOR.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = SPEC_CONNECTOR.exec(rest))) {
    const head = rest.slice(0, m.index).replace(/[\s,;:]+$/g, '').trim();
    const spec = rest.slice(m.index + m[0].length).trim();
    if (head && spec && looksLikeVisualSpec(spec)) return { head, spec };
    if (m[0].length === 0) SPEC_CONNECTOR.lastIndex += 1;
  }
  return null;
}

/** A description that STARTS with a connector ("like the one on their wall: …") → the description. */
export function leadingSpec(rest: string): string | null {
  const m = /^(?:[:,]\s*|(?:like|with|that\s+ha(?:s|ve)|which\s+ha(?:s|ve)|having|featuring)\s+)(.+)$/i.exec(rest.trim());
  return m && looksLikeVisualSpec(m[1]) ? m[1].trim() : null;
}

// Trailing OUTPUT FORMAT instructions: "Give me a clean SVG", ", as a PNG", "export it in svg format".
const FORMAT_GIVE = /(?:^|[.!?;,]\s*|\s+(?:and\s+)?)(?:please\s+)?(?:give|send|hand|get)\s+(?:it\s+to\s+)?me\s+(?:it\s+)?(?:as\s+|in\s+)?(?:an?\s+)?(?:(?:clean|crisp|scalable|vector|simple|high[-\s]?res(?:olution)?|transparent)\s+)*(svg|png|jpe?g|pdf)\b[^.!?]*[.!?]?\s*$/i;
const FORMAT_AS = /\s*[,.;]?\s+(?:(?:and\s+)?(?:export(?:ed)?|saved?|deliver(?:ed)?|output|make)\s+)?(?:it\s+)?(?:as|in)\s+(?:an?\s+)?(?:(?:clean|crisp|scalable|vector|high[-\s]?res(?:olution)?|transparent)\s+)*(svg|png|jpe?g|pdf)(?:\s+(?:file|format|version))?\s*(?:please)?\s*[.!?]?\s*$/i;

/** Strip trailing format instructions off a transcript and report the requested format. */
export function extractOutputFormat(transcript: string): { text: string; format?: string } {
  let text = String(transcript ?? '').trim();
  let format: string | undefined;
  for (let i = 0; i < 3; i += 1) {
    const m = FORMAT_GIVE.exec(text) ?? FORMAT_AS.exec(text);
    if (!m) break;
    format = format ?? m[1].toLowerCase().replace('jpeg', 'jpg');
    text = text.slice(0, m.index).trim();
  }
  return { text, format };
}

/** Parse a visual description into a structured spec. Null when nothing visual is stated. */
export function parseDesignSpec(description: string): DesignSpec | null {
  const source = String(description ?? '').trim();
  if (!source || !looksLikeVisualSpec(source)) return null;
  const lower = source.toLowerCase();

  let shape: SpecShape = 'round';
  let shapeWord = '';
  const shapeMatch = /\b(seal|badge|roundel|circle|circular|round|coin|medallion|stamp|shield|crest|square)\b/i.exec(lower);
  if (shapeMatch) {
    shapeWord = shapeMatch[1];
    if (/shield|crest/.test(shapeWord)) shape = 'shield';
    else if (shapeWord === 'square') shape = 'square';
    // Prefer the noun over the adjective: "a round seal" → "seal".
    const noun = /\b(seal|badge|roundel|coin|medallion|stamp|shield|crest)\b/i.exec(lower);
    if (noun) shapeWord = noun[1];
    else if (shapeWord === 'circular' || shapeWord === 'circle') shapeWord = 'round';
  }

  const clauses = lower.split(/\s*[,;:]\s*|\s+(?:and|with|plus)\s+/).map((c) => c.trim()).filter(Boolean);
  const rings: Array<SpecRing & { order: number }> = [];
  let center: SpecColor | undefined;
  let mascot: SpecMascot | undefined;
  const loose: SpecColor[] = [];

  clauses.forEach((clause, index) => {
    const color = colorOf(clause);
    const glyph = MASCOT_NOUNS.find(([re]) => re.test(clause));
    const mascotWord = /\b(?:mascot|character|figure)\b/.test(clause);
    if (/\b(?:rings?|border|band|outline|rim)\b/.test(clause) && !glyph) {
      if (!color) return;
      const weight: SpecRing['weight'] = /\b(?:thick|heavy|wide|bold|fat|big)\b/.test(clause) ? 'thick' : /\b(?:thin|fine|narrow|hairline)\b/.test(clause) ? 'thin' : 'normal';
      const order = /\b(?:outer|outside|outermost)\b/.test(clause) ? -1 : /\b(?:inner|inside|innermost)\b/.test(clause) ? 1000 + index : index;
      rings.push({ ...color, weight, order });
    } else if (glyph || mascotWord) {
      if (mascot) return;
      if (glyph) {
        mascot = { noun: glyph[1], glyph: glyph[1], color };
      } else {
        const named = /([a-z-]+)\s+(?:mascot|character|figure)\b/.exec(clause)?.[1] ?? '';
        const noun = /^(?:cartoon|cute|little|small|big|simple|funny|happy|smiling|a|an|the)$/.test(named) || COLOR_RE.test(named) ? '' : named;
        mascot = { noun: noun || 'character', glyph: null, color };
      }
    } else if (/\b(?:center|centre|middle|inner\s+circle|background|field|inside)\b/.test(clause) && color) {
      center = center ?? color;
    } else if (color) {
      loose.push(color);
    }
  });

  // Colors stated without a part ("a red and white badge") fill the ring first, then the center.
  const orderedRings: SpecRing[] = rings.sort((a, b) => a.order - b.order).map(({ order: _o, ...ring }) => ring);
  if (orderedRings.length === 0 && loose.length) orderedRings.push({ ...loose.shift()!, weight: 'thick' });
  if (!center && loose.length) center = loose.shift();

  if (!shapeWord && orderedRings.length === 0 && !center && !mascot) return null;
  return { shape, shapeWord: shapeWord || (shape === 'round' ? 'round' : shape), rings: orderedRings, center, mascot, source };
}

/** A spec is "full" when it describes the mark itself — reference-image search adds nothing. */
export function isFullSpec(spec: DesignSpec | undefined): boolean {
  return Boolean(spec && (spec.rings.length > 0 || spec.center || spec.mascot));
}

/** The spec's own colors as a palette — they override seed / taste / reference palettes. */
export function specPalette(spec: DesignSpec, fallback: PosterPalette): PosterPalette {
  const ring0 = spec.rings[0]?.hex;
  const ring1 = spec.rings[1]?.hex ?? ring0;
  return {
    name: 'operator-spec',
    ground0: spec.center?.hex ?? fallback.ground0,
    ground1: spec.center?.hex ?? fallback.ground1,
    band: ring0 ?? fallback.band,
    accent: ring1 ?? fallback.accent,
    ink: spec.mascot?.color?.hex ?? (ring0 ?? fallback.ink),
    sub: fallback.sub,
  };
}

/** Spoken summary: "black outer ring, mustard yellow ring, white center, burrito mascot". */
export function describeSpec(spec: DesignSpec): string {
  const parts: string[] = spec.rings.map((ring, i) => `${ring.weight === 'thick' ? 'thick ' : ''}${ring.name}${spec.rings.length > 1 && i === 0 ? ' outer' : ''} ring`);
  if (spec.center) parts.push(`${spec.center.name} center`);
  if (spec.mascot) parts.push(spec.mascot.glyph ? `${spec.mascot.noun} mascot` : `monogram in place of the ${spec.mascot.noun}`);
  return parts.join(', ');
}

/** Honest note about the mascot: a stand-in, never passed off as the real artwork. */
export function mascotNote(spec: DesignSpec, monogram: string): string {
  if (!spec.mascot) return '';
  if (spec.mascot.glyph) return ` The ${spec.mascot.noun} mascot is a simple vector stand-in, not a trace of their artwork — swap in the real drawing for an exact match.`;
  return ` I don't have a drawn ${spec.mascot.noun} mascot, so the center carries a clean ${monogram} monogram as a stand-in.`;
}

// ── RENDER ──────────────────────────────────────────────────────────────────
const S = 800;
const CX = 400;
const CY = 400;
const OUTER = 372;
const DISPLAY_FONT = "'Arial Black','Helvetica Neue',Impact,'Franklin Gothic Heavy',sans-serif";

function xmlEscape(value: string): string {
  return value.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c] ?? c));
}

function isLight(hex: string): boolean {
  const n = parseInt(hex.replace('#', ''), 16);
  const r = (n >> 16) & 255, g = (n >> 8) & 255, b = n & 255;
  return 0.2126 * r + 0.7152 * g + 0.0722 * b > 150;
}

const RING_WIDTH: Record<SpecRing['weight'], number> = { thick: 68, normal: 40, thin: 16 };

/** One shape outline at "radius" r (half-extent) — circle, rounded square, or shield. */
function shapeEl(shape: SpecShape, r: number, attrs: string): string {
  if (shape === 'square') return `<rect x="${CX - r}" y="${CY - r}" width="${r * 2}" height="${r * 2}" rx="${Math.round(r * 0.12)}" ${attrs}/>`;
  if (shape === 'shield') {
    const top = CY - r, bottom = CY + r, w = r * 0.9;
    return `<path d="M${CX - w},${top} L${CX + w},${top} L${CX + w},${(top + r * 0.9).toFixed(1)} Q${CX + w},${(bottom - r * 0.35).toFixed(1)} ${CX},${bottom} Q${CX - w},${(bottom - r * 0.35).toFixed(1)} ${CX - w},${(top + r * 0.9).toFixed(1)} Z" ${attrs}/>`;
  }
  return `<circle cx="${CX}" cy="${CY}" r="${r}" ${attrs}/>`;
}

// Half-extent of each drawn glyph (its farthest point from the origin) — sizes it to the center.
const GLYPH_EXTENT: Record<MascotGlyph, number> = { burrito: 135, taco: 118, 'hot dog': 122, 'coffee cup': 148, 'pizza slice': 118, donut: 108 };

// Simple cartoon mascots, drawn in a ~220×220 box around (0,0): line art in `ink` over `paper`.
function mascotSvg(glyph: MascotGlyph, ink: string, paper: string): string {
  const face = (x: number, y: number, s = 1) => `<ellipse cx="${x - 16 * s}" cy="${y}" rx="${7 * s}" ry="${10 * s}" fill="${ink}"/><ellipse cx="${x + 16 * s}" cy="${y}" rx="${7 * s}" ry="${10 * s}" fill="${ink}"/><circle cx="${x - 14 * s}" cy="${y - 4 * s}" r="${2.5 * s}" fill="${paper}"/><circle cx="${x + 18 * s}" cy="${y - 4 * s}" r="${2.5 * s}" fill="${paper}"/><path d="M${x - 16 * s},${y + 18 * s} Q${x},${y + 32 * s} ${x + 16 * s},${y + 18 * s}" fill="none" stroke="${ink}" stroke-width="${5 * s}" stroke-linecap="round"/>`;
  const line = `fill="${paper}" stroke="${ink}" stroke-width="7" stroke-linejoin="round"`;
  const limbs = (y: number) => `<path d="M-30,${y} l-12,44 m54,-44 l12,44" fill="none" stroke="${ink}" stroke-width="8" stroke-linecap="round"/><ellipse cx="-46" cy="${y + 48}" rx="16" ry="8" fill="${ink}"/><ellipse cx="46" cy="${y + 48}" rx="16" ry="8" fill="${ink}"/>`;
  switch (glyph) {
    case 'burrito':
      return `${limbs(38)}
    <g transform="rotate(-18)">
      <rect x="-100" y="-46" width="200" height="92" rx="46" ${line}/>
      <path d="M-40,-44 Q-26,0 -40,44 M-8,-46 Q6,0 -8,46" fill="none" stroke="${ink}" stroke-width="5" stroke-linecap="round" opacity="0.85"/>
      <ellipse cx="86" cy="0" rx="20" ry="40" fill="${ink}"/>
      <circle cx="82" cy="-14" r="4" fill="${paper}"/><circle cx="92" cy="6" r="4" fill="${paper}"/><circle cx="80" cy="18" r="3.5" fill="${paper}"/>
      ${face(34, -6)}
    </g>
    <path d="M-86,-8 q-34,-10 -40,-44 M86,8 q34,6 42,-26" fill="none" stroke="${ink}" stroke-width="8" stroke-linecap="round"/>`;
    case 'taco':
      return `${limbs(44)}
    <path d="M-108,44 A108,108 0 0 1 108,44 Z" ${line}/>
    ${[-80, -48, -16, 16, 48, 80].map((x, i) => `<circle cx="${x}" cy="${-52 + Math.abs(x) * 0.55}" r="${i % 2 ? 16 : 20}" fill="${ink}"/>`).join('')}
    ${face(0, 10)}`;
    case 'hot dog':
      return `${limbs(34)}
    <rect x="-118" y="-16" width="236" height="32" rx="16" fill="${ink}"/>
    <rect x="-100" y="-38" width="200" height="76" rx="38" ${line}/>
    <path d="M-80,-44 q10,-12 20,0 t20,0 t20,0 t20,0 t20,0 t20,0 t20,0 t20,0" fill="none" stroke="${ink}" stroke-width="5" stroke-linecap="round"/>
    ${face(0, 0)}`;
    case 'coffee cup':
      return `<path d="M-30,-104 q-14,-18 0,-36 M0,-104 q-14,-18 0,-36 M30,-104 q-14,-18 0,-36" fill="none" stroke="${ink}" stroke-width="6" stroke-linecap="round"/>
    <path d="M78,-40 a40,40 0 0 1 0,80" fill="none" stroke="${ink}" stroke-width="12"/>
    <path d="M-86,-88 L86,-88 L66,92 Q0,106 -66,92 Z" ${line}/>
    <rect x="-92" y="-98" width="184" height="18" rx="8" fill="${ink}"/>
    ${face(0, 0)}`;
    case 'pizza slice':
      return `<path d="M-96,-78 Q0,-112 96,-78 L0,108 Z" ${line}/>
    <path d="M-96,-78 Q0,-112 96,-78" fill="none" stroke="${ink}" stroke-width="18" stroke-linecap="round"/>
    <circle cx="-38" cy="-40" r="12" fill="${ink}"/><circle cx="36" cy="-48" r="12" fill="${ink}"/><circle cx="4" cy="62" r="9" fill="${ink}"/>
    ${face(0, 4, 0.9)}`;
    case 'donut':
      return `<circle cx="0" cy="0" r="104" ${line}/>
    <path d="M-92,-20 Q-80,-96 0,-100 Q80,-96 92,-20 Q60,10 30,-12 Q0,10 -30,-12 Q-60,10 -92,-20 Z" fill="${ink}"/>
    <circle cx="0" cy="-58" r="24" ${line}/>
    ${face(0, 42, 0.9)}`;
  }
}

// Approximate Arial Black cap advances (em units) — enough to space glyphs evenly around a ring.
function glyphAdvance(ch: string): number {
  if (ch === ' ') return 0.34;
  if (/[IJ1.'’·]/.test(ch)) return 0.42;
  if (/[MW]/.test(ch)) return 1.0;
  return 0.8;
}

/**
 * Text on a circular path, one glyph per <text>, each placed and rotated along the arc. Portable to
 * every SVG renderer (browsers, librsvg/sharp thumbnails, design tools) — textPath is not.
 * 'top' reads left→right over the top with glyphs pointing outward; 'bottom' reads left→right
 * under the bottom with glyphs pointing inward, so both are upright.
 */
function arcGlyphs(text: string, radius: number, size: number, side: 'top' | 'bottom'): string {
  const tracking = size * 0.08;
  const chars = [...text];
  const advances = chars.map((ch) => glyphAdvance(ch) * size + tracking);
  const total = advances.reduce((a, b) => a + b, 0) - tracking;
  let run = 0;
  return chars.map((ch, i) => {
    const along = run + advances[i] / 2 - total / 2;
    run += advances[i];
    if (ch === ' ') return '';
    const delta = along / radius; // radians along the arc
    const theta = side === 'top' ? -Math.PI / 2 + delta : Math.PI / 2 - delta;
    const x = CX + radius * Math.cos(theta);
    const y = CY + radius * Math.sin(theta);
    const rot = (theta * 180) / Math.PI + (side === 'top' ? 90 : -90);
    return `<text x="${x.toFixed(1)}" y="${y.toFixed(1)}" text-anchor="middle" transform="rotate(${rot.toFixed(2)} ${x.toFixed(1)} ${y.toFixed(1)})">${xmlEscape(ch)}</text>`;
  }).filter(Boolean).join('');
}

/**
 * Render the operator's described mark. Round: concentric stroked rings, the brand on the widest
 * ring as text-on-path (top arc), descriptor/location on the bottom arc, mascot in the center.
 * Shield/square: nested stroked outlines, brand set straight beneath the mascot.
 */
export function renderSpecEmblemSvg(brief: PosterBrief & { spec: DesignSpec }): string {
  const spec = brief.spec;
  const p = brief.palette;
  const rings = spec.rings.length ? spec.rings : [{ name: 'accent', hex: p.accent, weight: 'thick' as const }];
  const centerHex = spec.center?.hex ?? (spec.rings.length ? '#FFFFFF' : p.ground0);
  const inkHex = spec.mascot?.color?.hex ?? (isLight(centerHex) ? '#111111' : '#FFFFFF');
  const nameUpper = brief.subject.toUpperCase();
  const lower = [brief.kicker, brief.location ? brief.location.toUpperCase() : ''].filter(Boolean).join(' · ');

  // Lay the rings out outer → inner; each is a stroked outline centred on its band.
  let edge = OUTER;
  const bands = rings.map((ring) => {
    const width = RING_WIDTH[ring.weight];
    const band = { ...ring, width, mid: edge - width / 2, outer: edge };
    edge -= width;
    return band;
  });
  const centerR = edge;
  // Each ring is its shape filled at the ring's OUTER edge, layered outer → inner, so every shape
  // (circle, rounded square, shield) nests without corner gaps; the next ring / the center covers
  // the inside, leaving exactly the ring's band visible.
  const ringEls = bands.map((band) => shapeEl(spec.shape, band.outer, `fill="${band.hex}" stroke="${band.hex}" stroke-width="2" data-ring="${xmlEscape(band.name)}"`)).join('\n  ');

  // Brand ring = the widest band (outermost wins a tie) — wide enough to carry type.
  const textBand = [...bands].sort((a, b) => b.width - a.width)[0];
  const onRing = spec.shape === 'round' && textBand && textBand.width >= 36;
  const textHex = textBand && isLight(textBand.hex) ? '#111111' : '#FFFFFF';
  let textEls = '';
  let mascotScale = (centerR * 0.8) / (spec.mascot?.glyph ? GLYPH_EXTENT[spec.mascot.glyph] : 120);
  let mascotY = CY;
  if (onRing) {
    const size = Math.min(Math.round(textBand.width * 0.6), Math.floor((Math.PI * textBand.mid * 0.9) / (Math.max(nameUpper.length, 1) * 0.82)));
    const lowerSize = Math.round(size * 0.62);
    const dot = Math.round(textBand.width * 0.12);
    textEls = `<g id="brand-ring" data-text="${xmlEscape(nameUpper)}" font-family="${DISPLAY_FONT}" font-weight="900" font-size="${size}" fill="${textHex}">
    ${arcGlyphs(nameUpper, textBand.mid - size * 0.36, size, 'top')}
  </g>
  ${lower
    ? `<g id="ring-lower" data-text="${xmlEscape(lower)}" font-family="${DISPLAY_FONT}" font-weight="900" font-size="${lowerSize}" fill="${textHex}">
    ${arcGlyphs(lower, textBand.mid + lowerSize * 0.36, lowerSize, 'bottom')}
  </g>`
    : `<circle cx="${CX}" cy="${CY + textBand.mid}" r="${dot}" fill="${textHex}"/>`}
  <circle cx="${CX - textBand.mid}" cy="${CY}" r="${dot}" fill="${textHex}"/>
  <circle cx="${CX + textBand.mid}" cy="${CY}" r="${dot}" fill="${textHex}"/>`;
  } else {
    // No ring wide enough (or a non-round shape): the brand sits straight beneath the mascot.
    const size = Math.min(64, Math.floor((centerR * 1.6) / (Math.max(nameUpper.length, 1) * 0.8)));
    textEls = `<text x="${CX}" y="${Math.round(CY + centerR * 0.62)}" text-anchor="middle" font-family="${DISPLAY_FONT}" font-weight="900" font-size="${size}" fill="${inkHex}">${xmlEscape(nameUpper)}</text>`;
    mascotScale *= 0.72;
    mascotY = CY - centerR * 0.14;
  }

  const monoSize = Math.round((centerR * 1.1) / Math.max(brief.monogram.length, 1) * 1.3);
  const centerMark = spec.mascot?.glyph
    ? `<g id="mascot" data-mascot="${xmlEscape(spec.mascot.glyph)}" data-stand-in="true" transform="translate(${CX} ${Math.round(mascotY)}) scale(${mascotScale.toFixed(3)})">
    ${mascotSvg(spec.mascot.glyph, inkHex, centerHex)}
  </g>`
    : `<g id="monogram"${spec.mascot ? ` data-mascot-requested="${xmlEscape(spec.mascot.noun)}"` : ''}><text x="${CX}" y="${Math.round(mascotY + monoSize * 0.35)}" text-anchor="middle" font-family="${DISPLAY_FONT}" font-weight="900" font-size="${Math.round(monoSize * (onRing ? 1 : 0.72))}" fill="${inkHex}">${xmlEscape(brief.monogram)}</text></g>`;

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${S}" height="${S}" viewBox="0 0 ${S} ${S}" role="img" aria-label="${xmlEscape(brief.subject)} ${xmlEscape(spec.shapeWord)} ${xmlEscape(brief.kind)}">
  <!-- operator spec: ${xmlEscape(describeSpec(spec) || spec.shapeWord)} -->
  <!-- rings, outer → inner -->
  ${ringEls}
  <!-- center -->
  ${shapeEl(spec.shape, centerR, `fill="${centerHex}" data-center="true"`)}
  ${textEls}
  ${centerMark}
</svg>`;
}
