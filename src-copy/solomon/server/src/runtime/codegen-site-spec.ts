// SITE SPECIFICATIONS — what the operator actually asked for, carried through to
// the generated site.
//
// The premium generator is deterministic and produces a good site, but it is
// ARCHETYPE-driven: it maps the prompt to one of five buckets and then uses a
// hardcoded palette, a fixed six-section list, and one of two call-to-action
// strings. Every "technology" site therefore comes out the same teal regardless
// of what was asked for. "Build these sites with THESE specifications" was being
// silently discarded, which is the worst kind of failure — the output looks
// finished, so nobody notices the instruction went nowhere.
//
// This module turns two things into an explicit spec the generator must honour:
//
//   1. What the OPERATOR stated — colours, fonts, sections, pages, tone, CTA.
//   2. What a MIMICKED service actually looks like — a SiteProfile produced by
//      web-page-extract from a page Solomon genuinely fetched.
//
// ── PROVENANCE IS PART OF THE OUTPUT ─────────────────────────────────────────
//
// Every resolved field records where it came from: SPEC (the operator said so),
// MIMIC (measured from a real fetched page), or DEFAULT (nothing was said, so the
// archetype default stands). Without this, I cannot honestly answer "did
// you use my colours?" — and a generator that quietly substitutes its own taste
// while reporting success is exactly the confident lie this codebase exists to
// avoid.
//
// All deterministic. No model is involved in reading a specification, and it must
// stay that way: this has to behave identically on an 8GB laptop.

import type { SiteProfile } from './web-page-extract.js';

export type Provenance = 'SPEC' | 'MIMIC' | 'DEFAULT';

export interface SitePalette {
  bg: string;
  surface: string;
  ink: string;
  muted: string;
  accent: string;
  accent2: string;
}

export interface SitePage {
  slug: string;
  title: string;
}

export interface SiteSpec {
  /** Colours the operator named, or measured from a mimicked site. */
  palette?: Partial<SitePalette>;
  fontFamilies?: string[];
  /** Ordered section names for the main page. */
  sections?: string[];
  primaryAction?: string;
  tone?: string[];
  /** Additional pages beyond the home page. */
  pages?: SitePage[];
  /** The real business/site name, measured from a mimicked site's title. */
  brandName?: string;
  /** The site's real headline/tagline, measured — never invented. */
  heroHeadline?: string;
  /** Absolute URL of the site's real logo, referenced (not re-drawn). */
  logoUrl?: string;
  /** Where each field came from. Keyed by field name. */
  provenance: Partial<Record<keyof Omit<SiteSpec, 'provenance'>, Provenance>>;
  /** Anything requested that could NOT be honoured, stated plainly. */
  unmet: string[];
}

export function emptySpec(): SiteSpec {
  return { provenance: {}, unmet: [] };
}

// ── Colour vocabulary ────────────────────────────────────────────────────────
// Named colours an operator plausibly uses in a brief. Deliberately small and
// literal: guessing at "warm autumnal energy" would be inventing a specification
// rather than reading one.

const NAMED_COLORS: Record<string, string> = {
  black: '#000000', white: '#ffffff', navy: '#0a1f44', blue: '#1a73e8', 'royal blue': '#1a3fd4',
  'sky blue': '#4db8ff', teal: '#0f9b8e', green: '#1f9d55', 'forest green': '#0b5d3b',
  gold: '#c8a24a', amber: '#f0a500', orange: '#ff7a45', red: '#d64545', crimson: '#a01c3a',
  maroon: '#6b1f2e', purple: '#6b46c1', violet: '#7c5cff', magenta: '#c4308f', pink: '#f0a6ca',
  grey: '#6b7280', gray: '#6b7280', charcoal: '#1f2328', silver: '#c0c4cc', cream: '#f5efe3',
  beige: '#e8ddc8', bronze: '#a97142', copper: '#b87333', 'off-white': '#f7f5f0',
  // Spoken "lime" means the yellow-green of the fruit, not CSS `lime` (#00ff00).
  yellow: '#f5c518', lime: '#bfdc36', 'lime green': '#9bcf35', chartreuse: '#a8d62a',
  'yellow green': '#9acd32', 'yellow-green': '#9acd32', 'yellowish green': '#a6cf3a',
  olive: '#6b7a2a', mint: '#8fd6b4', turquoise: '#2bbbad', coral: '#ff6f61',
};

const HEX_PATTERN = /#(?:[0-9a-f]{6}|[0-9a-f]{3})\b/gi;

function expandHex(hex: string): string {
  const value = hex.toLowerCase();
  if (value.length === 4) return `#${value[1]}${value[1]}${value[2]}${value[2]}${value[3]}${value[3]}`;
  return value;
}

/** Relative luminance, for deciding whether a colour reads as light or dark. */
export function luminance(hex: string): number {
  const value = expandHex(hex).replace('#', '');
  const [r, g, b] = [0, 2, 4].map((i) => parseInt(value.slice(i, i + 2), 16) / 255);
  const channel = (c: number) => (c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4));
  return 0.2126 * channel(r!) + 0.7152 * channel(g!) + 0.0722 * channel(b!);
}

/**
 * Turn a list of colours into a full palette. The DARKEST becomes the background
 * and the LIGHTEST the ink, so text stays readable no matter what order the
 * operator listed them in — a spec-honouring generator that produces an
 * unreadable page has not honoured anything.
 */
export function paletteFromColors(colors: string[]): Partial<SitePalette> | undefined {
  const unique = [...new Set(colors.map(expandHex))];
  if (unique.length === 0) return undefined;
  const sorted = [...unique].sort((a, b) => luminance(a) - luminance(b));
  const darkest = sorted[0]!;
  const lightest = sorted[sorted.length - 1]!;
  // The most saturated mid-tone makes the best accent; fall back sensibly.
  const middle = sorted.length > 2 ? sorted[Math.floor(sorted.length / 2)]! : lightest;

  if (unique.length === 1) {
    // One colour is an accent instruction, not a whole scheme. Say so rather than
    // inventing four more and calling them the operator's choice.
    return { accent: darkest };
  }
  // The accent must be a THIRD colour. With only two, setting accent to the ink
  // makes every accented element vanish into the body text — so leave the accent
  // to the template rather than emit a palette that cannot be read.
  const accent = unique.find((c) => c !== darkest && c !== lightest);
  return {
    bg: darkest,
    ink: lightest,
    ...(accent ? { accent } : {}),
    ...(sorted.length > 3 ? { accent2: sorted[sorted.length - 2]! } : {}),
  };
}

/** Extract colours the operator explicitly named, hex or word. */
export function parseColors(prompt: string): string[] {
  const text = String(prompt ?? '');
  const found: string[] = [];
  for (const match of text.match(HEX_PATTERN) ?? []) found.push(expandHex(match));
  // Longest names first so "royal blue" is not eaten by "blue".
  const names = Object.keys(NAMED_COLORS).sort((a, b) => b.length - a.length);
  const consumed: Array<[number, number]> = [];
  for (const name of names) {
    const pattern = new RegExp(`\\b${name.replace(/[-\s]/g, '[-\\s]')}\\b`, 'gi');
    let m: RegExpExecArray | null;
    while ((m = pattern.exec(text))) {
      const start = m.index;
      const end = start + m[0].length;
      if (consumed.some(([s, e]) => start < e && end > s)) continue;
      consumed.push([start, end]);
      found.push(NAMED_COLORS[name]!);
    }
  }
  return [...new Set(found)];
}

// ── Sections and pages ───────────────────────────────────────────────────────

const SECTION_VOCABULARY = [
  'hero', 'about', 'services', 'capabilities', 'features', 'pricing', 'products',
  'portfolio', 'work', 'case studies', 'process', 'team', 'testimonials',
  'reviews', 'faq', 'blog', 'contact', 'gallery', 'principles', 'downloads',
];

/**
 * Read requested sections. Only names from a known vocabulary are accepted —
 * inventing sections from loose prose would be fabricating a specification.
 */
export function parseSections(prompt: string): string[] {
  const text = String(prompt ?? '').toLowerCase();
  const listMatch = /\b(?:sections?|include|with)\s*:?\s*([^.]+)/i.exec(text);
  const scope = listMatch?.[1] ?? text;
  const found: string[] = [];
  for (const section of SECTION_VOCABULARY) {
    const pattern = new RegExp(`\\b${section.replace(/\s/g, '\\s+')}\\b`, 'i');
    if (pattern.test(scope)) found.push(section);
  }
  // Preserve the order they appear in the request, not the vocabulary order.
  return found.sort((a, b) => scope.indexOf(a) - scope.indexOf(b));
}

const TONE_WORDS = [
  'minimal', 'luxury', 'premium', 'playful', 'bold', 'elegant', 'technical',
  'friendly', 'serious', 'modern', 'classic', 'warm', 'clean', 'dramatic',
];

// A page list ends at a sentence break OR at the next specification keyword.
// Without the lookahead this ran past the list and swallowed the rest of the
// brief — "pages: home, pricing and contact, minimal and elegant, cta: ..." was
// read as six pages including "Minimal" and "Cta".
const PAGE_PATTERN = /\bpages?\s*:?\s*([a-z0-9,\s/&-]+?)(?=\s*,?\s*\b(?:cta|call\s+to\s+action|tone|sections?|colou?rs?|fonts?|typefaces?)\b|[.;!?]|$)/i;

export function parsePages(prompt: string): SitePage[] {
  const match = PAGE_PATTERN.exec(String(prompt ?? ''));
  if (!match?.[1]) return [];
  return match[1]
    .split(/[,/]|\band\b/i)
    .map((part) => part.trim())
    .filter((part) => part.length > 1 && part.length < 40 && /[a-z]/i.test(part))
    // Tone words describe the site, they are not pages of it.
    .filter((part) => !TONE_WORDS.includes(part.toLowerCase()))
    .slice(0, 12)
    .map((title) => ({
      slug: title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, ''),
      title: title.replace(/\b\w/g, (c) => c.toUpperCase()),
    }))
    .filter((page) => page.slug.length > 0);
}

export function parseTone(prompt: string): string[] {
  const text = String(prompt ?? '').toLowerCase();
  return TONE_WORDS.filter((word) => new RegExp(`\\b${word}\\b`).test(text));
}

const CTA_PATTERN = /\b(?:call to action|cta|button)\s*(?:should\s+(?:be|say)|reads?|says?|:)?\s*["'“]([^"'”]{2,40})["'”]/i;

export function parseCallToAction(prompt: string): string | undefined {
  const match = CTA_PATTERN.exec(String(prompt ?? ''));
  return match?.[1]?.trim() || undefined;
}

// ── Building a spec ──────────────────────────────────────────────────────────

/** Read every specification the operator stated in their own words. */
export function parseSiteSpec(prompt: string): SiteSpec {
  const spec = emptySpec();
  const text = String(prompt ?? '');

  const colors = parseColors(text);
  if (colors.length > 0) {
    const palette = paletteFromColors(colors);
    if (palette) {
      spec.palette = palette;
      spec.provenance.palette = 'SPEC';
      if (colors.length === 1) {
        spec.unmet.push(`Only one colour (${colors[0]}) was specified, so it is used as the accent; the background and text colours come from the template default.`);
      } else if (spec.palette.accent === undefined) {
        spec.unmet.push('Two colours were specified, so they set the background and the text. The accent colour comes from the template default — name a third colour to set it.');
      }
    }
  }

  const sections = parseSections(text);
  if (sections.length > 0) {
    spec.sections = sections;
    spec.provenance.sections = 'SPEC';
  }

  const pages = parsePages(text);
  if (pages.length > 0) {
    spec.pages = pages;
    spec.provenance.pages = 'SPEC';
  }

  const tone = parseTone(text);
  if (tone.length > 0) {
    spec.tone = tone;
    spec.provenance.tone = 'SPEC';
  }

  const cta = parseCallToAction(text);
  if (cta) {
    spec.primaryAction = cta;
    spec.provenance.primaryAction = 'SPEC';
  }

  return spec;
}

/**
 * Build a spec from a site Solomon actually fetched and profiled. This is the
 * "mimic this service" path — the values are MEASURED, not recalled by a model.
 */
/** The brand name, lifted from a page title like "Valley Titans — Arena Football".
 * Takes the segment before the first separator; a title that is all tagline and no
 * separator is left whole rather than truncated at a guess. */
function brandNameFromTitle(title: string): string | undefined {
  const cleaned = String(title ?? '').replace(/\s+/g, ' ').trim();
  if (!cleaned) return undefined;
  const head = cleaned.split(/\s+[|–—·:-]\s+/)[0]?.trim() || cleaned;
  return head.slice(0, 60) || undefined;
}

export function specFromProfile(profile: SiteProfile): SiteSpec {
  const spec = emptySpec();

  const brandName = brandNameFromTitle(profile.page.title);
  if (brandName) {
    spec.brandName = brandName;
    spec.provenance.brandName = 'MIMIC';
  }

  // The real headline: the page's own visible <h1>, else its meta description as a
  // fallback. Measured, never invented — if the page states neither, the template
  // headline stands. The H1 is what the source shows as its title; the description
  // is a search snippet, so preferring it would place SEO prose where the page's
  // actual headline belongs and misrepresent the source.
  const firstH1 = profile.page.headings.find((h) => h.level === 1)?.text?.trim();
  const headline = (firstH1 || profile.page.description?.trim() || '').slice(0, 120);
  if (headline) {
    spec.heroHeadline = headline;
    spec.provenance.heroHeadline = 'MIMIC';
  }

  if (profile.design.logoUrl) {
    spec.logoUrl = profile.design.logoUrl;
    spec.provenance.logoUrl = 'MIMIC';
  }

  const colors = profile.design.colors.map((c) => c.value);
  if (colors.length >= 2) {
    const palette = paletteFromColors(colors.slice(0, 5));
    if (palette) {
      spec.palette = palette;
      spec.provenance.palette = 'MIMIC';
    }
  } else {
    // Honest: the page's styling lives in a stylesheet this read did not fetch.
    spec.unmet.push('The reference site defines its colours in external stylesheets, which were not fetched, so its palette could not be measured.');
  }

  if (profile.design.fontFamilies.length > 0) {
    spec.fontFamilies = profile.design.fontFamilies;
    spec.provenance.fontFamilies = 'MIMIC';
  } else {
    spec.unmet.push('The reference site defines its typography in external stylesheets, so its fonts could not be measured.');
  }

  // Section structure, derived from what the page actually contains.
  const sections: string[] = [];
  if (profile.design.hasHero) sections.push('hero');
  for (const heading of profile.page.headings.filter((h) => h.level === 2).slice(0, 6)) {
    const matched = SECTION_VOCABULARY.find((s) => new RegExp(`\\b${s.replace(/\s/g, '\\s+')}\\b`, 'i').test(heading.text));
    if (matched && !sections.includes(matched)) sections.push(matched);
  }
  if (profile.design.hasFooter && !sections.includes('contact')) sections.push('contact');
  if (sections.length > 1) {
    spec.sections = sections;
    spec.provenance.sections = 'MIMIC';
  }

  if (profile.design.ctaLabels.length > 0) {
    spec.primaryAction = profile.design.ctaLabels[0];
    spec.provenance.primaryAction = 'MIMIC';
  }

  // Anything the read itself could not see is carried forward, not dropped.
  for (const limit of profile.limits) spec.unmet.push(limit);

  return spec;
}

/**
 * Merge specs. The OPERATOR always wins over a mimicked site — "copy this but in
 * our colours" must land on our colours.
 */
export function mergeSpecs(mimic: SiteSpec, operator: SiteSpec): SiteSpec {
  const merged = emptySpec();
  const fields = ['palette', 'fontFamilies', 'sections', 'primaryAction', 'tone', 'pages', 'brandName', 'heroHeadline', 'logoUrl'] as const;
  for (const field of fields) {
    const fromOperator = operator[field];
    const fromMimic = mimic[field];
    if (fromOperator !== undefined) {
      (merged as unknown as Record<string, unknown>)[field] = fromOperator;
      merged.provenance[field] = operator.provenance[field] ?? 'SPEC';
    } else if (fromMimic !== undefined) {
      (merged as unknown as Record<string, unknown>)[field] = fromMimic;
      merged.provenance[field] = mimic.provenance[field] ?? 'MIMIC';
    }
  }
  merged.unmet = [...new Set([...mimic.unmet, ...operator.unmet])];
  return merged;
}

/**
 * The operator-facing account of what was honoured. Solomon must be able to
 * answer "did you use my colours?" truthfully, including when the answer is no.
 */
export function describeSpec(spec: SiteSpec): string {
  const lines: string[] = [];
  const label: Record<Provenance, string> = {
    SPEC: 'as you specified',
    MIMIC: 'measured from the reference site',
    DEFAULT: 'template default (you did not specify one)',
  };
  const describe = (field: keyof SiteSpec, human: string, value: unknown) => {
    const source = spec.provenance[field as keyof SiteSpec['provenance']] ?? 'DEFAULT';
    const rendered = Array.isArray(value) ? value.join(', ')
      : value && typeof value === 'object' ? Object.values(value).join(' ')
        : String(value ?? '');
    lines.push(`${human}: ${rendered || '(none)'} — ${label[source]}`);
  };
  if (spec.palette) describe('palette', 'Colours', spec.palette);
  if (spec.fontFamilies) describe('fontFamilies', 'Typefaces', spec.fontFamilies);
  if (spec.sections) describe('sections', 'Sections', spec.sections);
  if (spec.primaryAction) describe('primaryAction', 'Call to action', spec.primaryAction);
  if (spec.pages) describe('pages', 'Pages', spec.pages.map((p) => p.title));
  if (spec.tone) describe('tone', 'Tone', spec.tone);
  if (lines.length === 0) lines.push('Nothing was specified, so the whole site uses template defaults.');
  for (const unmet of spec.unmet) lines.push(`NOT HONOURED — ${unmet}`);
  return lines.join('\n');
}

/**
 * Remove ONLY a colour INSTRUCTION phrase — "in navy and cream", "using #0a1f44",
 * "with teal and gold" — leaving standalone colour words that are part of a name
 * ("Navy Blazer", "Cream Soda") untouched. The storefront item parser uses this to
 * stop a palette instruction from being swallowed into a product name when the
 * operator wrote "in navy and cream" without the literal word "colours".
 */
export function stripColorInstruction(prompt: string): string {
  const colorNames = Object.keys(NAMED_COLORS).sort((a, b) => b.length - a.length)
    .map((name) => name.replace(/[-\s]/g, '[-\\s]')).join('|');
  const token = `(?:${colorNames}|#(?:[0-9a-f]{6}|[0-9a-f]{3}))`;
  return String(prompt ?? '')
    .replace(new RegExp(`\\b(?:in|using|with)\\s+${token}(?:\\s*(?:,|and|&)\\s*${token})*`, 'gi'), ' ')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

/**
 * Remove the specification directives from a brief so the remainder can be used
 * as page COPY.
 *
 * Found by looking at a generated site: the lede read
 *   "A premium technology platform site in navy and cream, pages: home, pricing
 *    and contact, minimal and elegant, cta: \"Talk to us\"."
 * The instruction was being printed as the site's own marketing copy. The
 * directives have already been consumed into the spec by this point, so leaving
 * them in the visible text is pure leakage — and no markup assertion catches it,
 * because the markup is perfectly valid.
 */
export function stripSpecDirectives(prompt: string): string {
  let text = String(prompt ?? '');

  // Whole clauses that exist only to instruct.
  text = text.replace(/\b(?:cta|call\s+to\s+action)\s*(?:should\s+(?:be|say)|reads?|says?|:)?\s*["'“][^"'”]*["'”]/gi, ' ');
  text = text.replace(/\bpages?\s*:?\s*[a-z0-9,\s/&-]+?(?=\s*,?\s*\b(?:cta|call\s+to\s+action|tone|sections?|colou?rs?|fonts?)\b|[.;!?]|$)/gi, ' ');
  text = text.replace(/\bsections?\s*:?\s*[a-z0-9,\s/&-]+?(?=\s*,?\s*\b(?:cta|call\s+to\s+action|tone|pages?|colou?rs?|fonts?)\b|[.;!?]|$)/gi, ' ');

  // Colour instructions, named or hex.
  const colorNames = Object.keys(NAMED_COLORS).sort((a, b) => b.length - a.length)
    .map((n) => n.replace(/[-\s]/g, '[-\\s]')).join('|');
  text = text.replace(new RegExp(`\\b(?:in|using|with)\\s+(?:${colorNames})(?:\\s*(?:,|and)\\s*(?:${colorNames}))*`, 'gi'), ' ');
  text = text.replace(new RegExp(`\\b(?:${colorNames})\\b`, 'gi'), ' ');
  text = text.replace(HEX_PATTERN, ' ');

  // Bare tone adjectives, once their meaning is captured in the spec.
  text = text.replace(new RegExp(`\\b(?:${TONE_WORDS.join('|')})\\b`, 'gi'), ' ');

  return text
    .replace(/\s*,\s*(?=,)/g, '')
    .replace(/\s{2,}/g, ' ')
    .replace(/\s+([,.;:])/g, '$1')
    .replace(/(?:^|\s)(?:and|,)\s*(?=[.,;]|$)/gi, '')
    .replace(/^[\s,;.]+|[\s,;]+$/g, '')
    .trim();
}
