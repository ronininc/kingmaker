// STOREFRONT SPECIFICATIONS — what the operator actually asked their store to sell.
//
// The storefront generator (codegen-storefront.ts) is deterministic and good, but
// left to itself it maps a prompt to the built-in NICHE_LIBRARY and, when nothing
// matches, to a single "Featured Smart Device" fallback. So "a coffee shop called
// Ember Roasters with a menu of drinks: Espresso, Latte, Cappuccino" came out as a
// generic "Smart Tech" store — the business name, the section, and every drink were
// silently discarded. The page looked finished, so the instruction going nowhere was
// invisible. That is exactly the confident-lie failure this codebase exists to remove.
//
// This module reads the operator's own words into a Partial<StorefrontBrief> the
// generator can honour: the business name, a section derived from what they sell,
// the actual product/menu items (with their stated prices), a headline grounded in
// the business type, and a palette. It reuses the colour vocabulary from the site
// spec so the two paths agree.
//
// ── PROVENANCE IS PART OF THE OUTPUT ─────────────────────────────────────────
// Every resolved field records where it came from: SPEC (the operator said so),
// MIMIC (measured from a real fetched page — reserved; the storefront path has no
// mimic input today), or DEFAULT (nothing was said, so the library/template default
// stands). Without this, I cannot honestly answer "did you use my menu?".
//
// ── IT NEVER INVENTS A CATALOG ───────────────────────────────────────────────
// If the operator names items, they are honoured. If they describe a business but
// name nothing, the section is left honestly empty with a disclosure — I do
// not fabricate products, prices, or trust claims to fill a store.
//
// Pure and deterministic: no model, no network. It must behave identically on an 8GB
// laptop, so a specification is READ, never guessed.

import { parseColors, paletteFromColors, stripColorInstruction, type Provenance, type SitePalette } from './codegen-site-spec.js';
import type { StorefrontBrief, StorefrontNiche, StorefrontProduct } from './codegen-storefront.js';

export type StorefrontSpecField = 'siteName' | 'tagline' | 'niches' | 'palette' | 'currency';

export interface StorefrontSpec {
  /** Fields to hand the storefront generator as overrides. */
  overrides: Partial<StorefrontBrief>;
  /** Resolved palette, kept separate because styles.css is applied by post-processing. */
  palette?: Partial<SitePalette>;
  /** Where each field came from. */
  provenance: Record<StorefrontSpecField, Provenance>;
  /** Anything requested that could NOT be honoured, stated plainly. */
  unmet: string[];
}

// ── Small deterministic helpers ──────────────────────────────────────────────

function slugify(value: string): string {
  return String(value ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60) || 'section';
}

/** Title-case every word (used for derived labels the operator did not write verbatim). */
function titleCase(value: string): string {
  return value.replace(/\s+/g, ' ').trim().replace(/\b([a-z])/g, (_match, character: string) => character.toUpperCase());
}

/** Preserve the operator's own casing; only title-case when the text is all lower. */
function smartCase(value: string): string {
  const trimmed = value.replace(/\s+/g, ' ').trim();
  return /[A-Z]/.test(trimmed) ? trimmed : titleCase(trimmed);
}

function clampByte(value: number): number {
  return Math.max(0, Math.min(255, Math.round(value)));
}

function parseHex(hex: string): [number, number, number] | null {
  let value = hex.trim().replace('#', '');
  if (value.length === 3) value = value.split('').map((c) => c + c).join('');
  if (!/^[0-9a-fA-F]{6}$/.test(value)) return null;
  return [parseInt(value.slice(0, 2), 16), parseInt(value.slice(2, 4), 16), parseInt(value.slice(4, 6), 16)];
}

function toHex(rgb: [number, number, number]): string {
  return `#${rgb.map((c) => clampByte(c).toString(16).padStart(2, '0')).join('')}`;
}

/** Blend colour a toward colour b by t (0..1). Returns a untouched if either is unparseable. */
function mix(a: string, b: string, t: number): string {
  const ra = parseHex(a);
  const rb = parseHex(b);
  if (!ra || !rb) return a;
  return toHex([0, 1, 2].map((i) => ra[i]! + (rb[i]! - ra[i]!) * t) as [number, number, number]);
}

function rgba(hex: string, alpha: number): string {
  const c = parseHex(hex);
  if (!c) return hex;
  return `rgba(${c[0]},${c[1]},${c[2]},${alpha})`;
}

// ── Business name ────────────────────────────────────────────────────────────
// A name run ends at the first word that clearly belongs to the rest of the brief,
// so "called Ember Roasters with a menu" yields "Ember Roasters", not the sentence.

const NAME_STOP = new Set([
  'with', 'that', 'featuring', 'offering', 'offers', 'offer', 'selling', 'sells', 'sell', 'serving',
  'serves', 'serve', 'stocking', 'stocks', 'which', 'where', 'and', 'plus', 'using', 'in', 'on', 'to',
  'a', 'an', 'the', 'having', 'has', 'have', 'include', 'includes', 'including', 'menu', 'menus',
  'drinks', 'drink', 'beverages', 'products', 'product', 'items', 'item', 'catalog', 'catalogue',
  'hero', 'section', 'sections', 'page', 'pages', 'cta', 'tone', 'color', 'colour', 'colors', 'colours',
  'store', 'storefront', 'shop', 'site', 'website', 'for', 'of', 'selection', 'lineup',
]);

function cleanName(raw: string): string {
  const words = raw.replace(/["'“”]/g, '').split(/\s+/).filter(Boolean);
  const collected: string[] = [];
  for (const word of words) {
    const key = word.toLowerCase().replace(/[^a-z0-9&]/g, '');
    if (collected.length > 0 && NAME_STOP.has(key)) break;
    collected.push(word);
    if (collected.length >= 5) break;
  }
  return collected.join(' ').replace(/[.,;:]+$/, '').trim();
}

function parseBusinessName(text: string): string | undefined {
  const called = text.match(/\b(?:called|named)\s+(["'“]?[A-Za-z0-9][^.,;\n]{1,58})/i);
  if (called?.[1]) {
    const name = cleanName(called[1]);
    if (name.length >= 2) return name;
  }
  return undefined;
}

// ── Business type → section/headline grounding ───────────────────────────────
// A deliberately literal vocabulary. Guessing "cozy neighbourhood coffee experience"
// from loose prose would be inventing a specification rather than reading one.

const BUSINESS_TYPES = [
  'coffee shop', 'coffee house', 'coffeehouse', 'coffee bar', 'espresso bar', 'tea house', 'tea shop',
  'bubble tea shop', 'boba shop', 'juice bar', 'smoothie bar', 'ice cream shop', 'ice cream parlor',
  'ice cream parlour', 'bakery', 'bakeshop', 'patisserie', 'cafe', 'café', 'bistro', 'brasserie',
  'restaurant', 'pizzeria', 'pizza shop', 'taqueria', 'taco shop', 'burger joint', 'sandwich shop',
  'delicatessen', 'deli', 'diner', 'steakhouse', 'sushi bar', 'ramen shop', 'noodle shop', 'food truck',
  'gastropub', 'brewpub', 'brewery', 'winery', 'wine bar', 'distillery', 'cocktail bar', 'pub', 'bar',
  'bookstore', 'book shop', 'bookshop', 'boutique', 'clothing store', 'apparel store', 'fashion boutique',
  'shoe store', 'jewelry store', 'jewellery store', 'jeweler', 'florist', 'flower shop', 'gift shop',
  'toy store', 'pet store', 'pet shop', 'hardware store', 'bike shop', 'record store', 'music store',
  'electronics store', 'furniture store', 'home goods store', 'grocery store', 'grocer', 'farmers market',
  'convenience store', 'liquor store', 'vape shop', 'thrift store', 'antique shop', 'art gallery',
  'barber shop', 'barbershop', 'hair salon', 'nail salon', 'beauty salon', 'salon', 'day spa', 'spa',
  'massage studio', 'tattoo studio', 'tattoo parlor', 'fitness studio', 'yoga studio', 'pilates studio',
  'crossfit gym', 'dance studio', 'martial arts studio', 'gym', 'pet grooming', 'dog grooming',
  'car wash', 'photography studio', 'print shop',
].sort((a, b) => b.length - a.length);

function parseBusinessType(text: string): string | undefined {
  const lower = text.toLowerCase();
  for (const type of BUSINESS_TYPES) {
    const pattern = new RegExp(`\\b${type.replace(/[-\s]/g, '[-\\s]')}\\b`, 'i');
    if (pattern.test(lower)) return type;
  }
  return undefined;
}

/** What to title the products section for a given business type. */
function categoryFromBusinessType(businessType?: string): string | undefined {
  if (!businessType) return undefined;
  if (/coffee|espresso|tea|caf|bakery|bakeshop|patisserie|bistro|brasserie|restaurant|pizzeria|pizza|taco|taqueria|burger|sandwich|deli|diner|steak|sushi|ramen|noodle|food\s*truck|bar|pub|gastropub|brew|winery|wine|distillery|cocktail|juice|smoothie|ice\s*cream|bubble\s*tea|boba/i.test(businessType)) {
    return 'Menu';
  }
  if (/salon|barber|spa|massage|tattoo|gym|fitness|yoga|pilates|crossfit|dance|martial|grooming|car\s*wash|photography|studio/i.test(businessType)) {
    return 'Services';
  }
  return 'Products';
}

// ── Tagline / headline ───────────────────────────────────────────────────────

function parseTagline(text: string): string | undefined {
  const match = text.match(/\b(?:tagline|slogan|headline)\s*(?:should\s+(?:be|say)|reads?|says?|:|=)?\s*["'“]([^"'”]{2,80})["'”]/i);
  return match?.[1]?.trim() || undefined;
}

// ── Currency ─────────────────────────────────────────────────────────────────

function detectCurrency(text: string): { code: string; provenance: Provenance } {
  if (/£|\bgbp\b|\bpounds?\b/i.test(text)) return { code: 'GBP', provenance: 'SPEC' };
  if (/€|\beur\b|\beuros?\b/i.test(text)) return { code: 'EUR', provenance: 'SPEC' };
  if (/\$|\busd\b|\bdollars?\b/i.test(text)) return { code: 'USD', provenance: 'SPEC' };
  return { code: 'USD', provenance: 'DEFAULT' };
}

// ── Product / menu items ─────────────────────────────────────────────────────

const LIST_INTRO = /\b(menus?|catalogue|catalog|selection|lineup|line-?up|products?|items?|drinks?|beverages?|dishes|plates|services?|offerings?)\b(?:\s+of\s+([a-z][a-z\s&-]{1,28}?))?\s*:\s*/i;

const SELL_INTRO = /\b(?:sell(?:s|ing)?|serves?|serving|offer(?:s|ing)?|stock(?:s|ing)?|feature(?:s|ing)?|carry|carrying)\s+(?:the\s+)?(?:following\s+)?(?:drinks?|beverages?|dishes|products?|items?|menu(?:\s+items?)?)?\s*(?:like|such\s+as|including|:|-)?\s*/i;

/** Cut a captured list at the first sentence break or the next specification keyword. */
function cutList(segment: string): string {
  const terminator = segment.search(/[.;\n](?!\d)|\bin\s+(?:the\s+)?colou?rs?\b|\bpalette\b|\btagline\b|\bslogan\b|\bpages?\b|\bsections?\b|\btone\b|\bfonts?\b/i);
  return (terminator >= 0 ? segment.slice(0, terminator) : segment).trim();
}

// Well-known compound names of the form "X and Y" that are ONE product, so a final
// conjunction split must not tear them. Deliberately small and literal — this honours
// the project doctrine that "fish and chips is one dish" without preventing an
// ordinary "A, B and C" menu list from separating on its final "and".
const COMPOUND_AND = new Set([
  'fish and chips', 'surf and turf', 'bacon and eggs', 'peanut butter and jelly', 'mac and cheese',
  'macaroni and cheese', 'bangers and mash', 'chips and salsa', 'chips and guacamole', 'milk and cookies',
  'bread and butter', 'salt and pepper', 'sweet and sour', 'rice and beans', 'gin and tonic', 'rum and coke',
  'cream and sugar', 'biscuits and gravy', 'cookies and cream', 'spaghetti and meatballs', 'ham and cheese',
  'burger and fries', 'sausage and mash', 'strawberries and cream',
]);

/** The chunk with any trailing price removed, lowercased and whitespace-collapsed. */
function compoundKey(chunk: string): string {
  return chunk
    .replace(/[-–—(:]?\s*(?:\$|£|€)?\s*\d{1,5}(?:\.\d{1,2})?\s*(?:dollars?|pounds?|euros?|usd|gbp|eur)?\s*\)?\s*$/i, '')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

/**
 * Split a list into items. Commas/semicolons/slashes/newlines always separate.
 * A final " and "/" & " is only split when the list already used commas AND the last
 * chunk holds exactly one conjunction AND that chunk is not a known compound dish —
 * so "A, B and C" separates while "…, Fish and Chips" stays one item.
 */
function splitItems(list: string): string[] {
  const hasComma = /[,;]/.test(list);
  let parts = list.split(/\s*(?:,|;|\/|\n|•|\|)\s*/).map((s) => s.trim()).filter(Boolean);
  if (hasComma && parts.length > 0) {
    const last = parts[parts.length - 1]!;
    if (!COMPOUND_AND.has(compoundKey(last))) {
      const andSplit = last.split(/\s+(?:and|&)\s+/i).map((s) => s.trim()).filter(Boolean);
      if (andSplit.length === 2) parts = [...parts.slice(0, -1), ...andSplit];
    }
  }
  return parts;
}

/** Read one item: its name and, when the operator stated one, its price in minor units. */
function parseItem(raw: string): { name: string; priceMinor?: number } | null {
  let part = raw.replace(/^(?:like|such\s+as|including|the)\s+/i, '').replace(/\s+etc\.?$/i, '').trim();
  if (!part) return null;

  let priceMinor: number | undefined;
  const priceMatch = part.match(/[-–—(:]?\s*(?:\$|£|€)?\s*(\d{1,5}(?:\.\d{1,2})?)\s*(?:dollars?|pounds?|euros?|usd|gbp|eur)?\s*\)?\s*$/i);
  if (priceMatch && priceMatch.index !== undefined && /[a-z]/i.test(part.slice(0, priceMatch.index))) {
    const value = parseFloat(priceMatch[1]!);
    if (Number.isFinite(value)) {
      priceMinor = Math.round(value * 100);
      part = part.slice(0, priceMatch.index).replace(/[-–—(:\s$£€]+$/, '').trim();
    }
  }

  if (!/[a-z]/i.test(part) || part.length < 1 || part.length > 60) return null;
  if (/^(?:etc|more|and\s+more|others?)$/i.test(part)) return null;
  if (/^\d+\s+\w+$/.test(part)) return null; // a bare count like "6 drinks" is not an item

  return priceMinor === undefined ? { name: smartCase(part) } : { name: smartCase(part), priceMinor };
}

interface ParsedItemList {
  products: Array<{ name: string; priceMinor?: number }>;
  category?: string;
  missingPriceCount: number;
}

function parseItemList(text: string): ParsedItemList | null {
  let listRaw: string | undefined;
  let category: string | undefined;

  const intro = LIST_INTRO.exec(text);
  if (intro) {
    category = intro[2]?.trim();
    listRaw = cutList(text.slice(intro.index + intro[0].length));
  } else {
    const sell = SELL_INTRO.exec(text);
    if (sell) {
      const rest = cutList(text.slice(sell.index + sell[0].length));
      // Only treat it as a list when it is comma-delimited, so a "sells great coffee"
      // prose sentence is not scraped into a fake single product.
      if (/,/.test(rest)) listRaw = rest;
    }
  }
  if (!listRaw) return null;

  const products: Array<{ name: string; priceMinor?: number }> = [];
  let missingPriceCount = 0;
  for (const part of splitItems(listRaw)) {
    const item = parseItem(part);
    if (item) {
      products.push(item);
      if (item.priceMinor === undefined) missingPriceCount += 1;
    }
    if (products.length >= 24) break;
  }
  if (products.length === 0) return null;
  return { products, category, missingPriceCount };
}

// ── Assemble the spec ────────────────────────────────────────────────────────

export function parseStorefrontSpec(_projectName: string, prompt: string): StorefrontSpec {
  const text = String(prompt ?? '');
  const overrides: Partial<StorefrontBrief> = {};
  const provenance: Record<StorefrontSpecField, Provenance> = {
    siteName: 'DEFAULT', tagline: 'DEFAULT', niches: 'DEFAULT', palette: 'DEFAULT', currency: 'DEFAULT',
  };
  const unmet: string[] = [];
  let palette: Partial<SitePalette> | undefined;

  const name = parseBusinessName(text);
  if (name) {
    overrides.siteName = name;
    provenance.siteName = 'SPEC';
  }

  const businessType = parseBusinessType(text);

  const currency = detectCurrency(text);
  if (currency.provenance === 'SPEC') {
    overrides.currency = currency.code;
    provenance.currency = 'SPEC';
  }
  const currencyCode = overrides.currency ?? 'USD';

  // Parse items from a copy with any colour INSTRUCTION removed, so "in navy and
  // cream" sets the palette without leaking into the last product's name.
  const listResult = parseItemList(stripColorInstruction(text));
  let nicheTitle: string | undefined;
  let nicheProducts: Array<{ name: string; priceMinor?: number }> = [];

  if (listResult && listResult.products.length > 0) {
    nicheProducts = listResult.products;
    nicheTitle = titleCase(listResult.category ?? categoryFromBusinessType(businessType) ?? 'Menu');
    provenance.niches = 'SPEC';
    if (listResult.missingPriceCount > 0) {
      unmet.push(`${listResult.missingPriceCount} item(s) were listed without a price. Each shows a placeholder ${currencyCode === 'USD' ? '$0.00' : '0.00'} marked "indicative" until you set real prices — I do not invent prices.`);
    }
  } else if (businessType || listResult?.category) {
    // The business was described but nothing was named. An honest empty section is
    // correct here; the generic "Smart Tech" fallback would be a fabricated catalog.
    nicheTitle = titleCase(listResult?.category ?? categoryFromBusinessType(businessType) ?? 'Menu');
    provenance.niches = 'SPEC';
    unmet.push(`A ${businessType ?? 'catalog'} was described but no products or menu items were named, so the "${nicheTitle}" section is empty. I do not invent products, prices, or trust claims to fill a store.`);
  }

  if (nicheTitle !== undefined) {
    const sectionSlug = slugify(nicheTitle);
    const products: StorefrontProduct[] = nicheProducts.map((item, index) => ({
      id: `${sectionSlug}-${slugify(item.name) || `item-${index + 1}`}`.slice(0, 60),
      name: item.name,
      // The operator's stated price when they gave one, else a clearly indicative 0.
      priceMinor: typeof item.priceMinor === 'number' ? item.priceMinor : 0,
      currency: currencyCode,
      // I have not checked these against a supplier feed or live market, so they
      // render as "indicative" and the storefront's disclosure banner stays truthful.
      priceVerified: false,
    }));
    const intro = businessType
      ? `${titleCase(businessType)}${overrides.siteName ? ` — ${overrides.siteName}` : ''}.`
      : `${nicheTitle}.`;
    overrides.niches = [{
      slug: sectionSlug,
      title: nicheTitle,
      navLabel: nicheTitle,
      intro,
      products,
    } satisfies StorefrontNiche];
  }

  const tagline = parseTagline(text);
  if (tagline) {
    overrides.tagline = tagline;
    provenance.tagline = 'SPEC';
  } else if (businessType) {
    overrides.tagline = titleCase(businessType);
    provenance.tagline = 'SPEC';
  } else if (listResult?.category) {
    overrides.tagline = titleCase(listResult.category);
    provenance.tagline = 'SPEC';
  }

  const colors = parseColors(text);
  if (colors.length > 0) {
    const resolved = paletteFromColors(colors);
    if (resolved && (resolved.bg || resolved.ink || resolved.accent)) {
      palette = resolved;
      provenance.palette = 'SPEC';
      if (colors.length === 1) {
        unmet.push(`Only one colour was specified (${colors[0]}); it is used as the storefront accent. Name a background and a text colour to set the full scheme.`);
      }
    }
  }

  return { overrides, ...(palette ? { palette } : {}), provenance, unmet };
}

// ── Operator-facing account + output application ─────────────────────────────

const PROVENANCE_LABEL: Record<Provenance, string> = {
  SPEC: 'as you specified',
  MIMIC: 'measured from a reference site',
  DEFAULT: 'template/library default (you did not specify one)',
};

/** The honest, human-readable account of what was honoured — including when it was not. */
export function describeStorefrontSpec(spec: StorefrontSpec): string {
  const lines: string[] = [];
  const { overrides, provenance } = spec;
  if (overrides.siteName) lines.push(`Business name: ${overrides.siteName} — ${PROVENANCE_LABEL[provenance.siteName]}`);
  if (overrides.tagline) lines.push(`Headline: ${overrides.tagline} — ${PROVENANCE_LABEL[provenance.tagline]}`);
  if (overrides.niches && overrides.niches[0]) {
    const niche = overrides.niches[0];
    const count = niche.products.length;
    lines.push(`Section: ${niche.title} (${count} item${count === 1 ? '' : 's'}) — ${PROVENANCE_LABEL[provenance.niches]}`);
    if (count > 0) lines.push(`Items: ${niche.products.map((product) => product.name).join(', ')} — ${PROVENANCE_LABEL[provenance.niches]}`);
  }
  if (spec.palette) lines.push(`Palette: ${Object.values(spec.palette).join(' ')} — ${PROVENANCE_LABEL[provenance.palette]}`);
  if (overrides.currency) lines.push(`Currency: ${overrides.currency} — ${PROVENANCE_LABEL[provenance.currency]}`);
  if (lines.length === 0) lines.push('Nothing storefront-specific was specified; the catalog uses template/library defaults.');
  for (const item of spec.unmet) lines.push(`NOT HONOURED — ${item}`);
  return lines.join('\n');
}

/**
 * Fold the specification account into the generated catalog/storefront.json. The
 * brief itself is left intact; a single `specification` key carries provenance so
 * I can answer "did you use my menu/colours?" from the artifact alone.
 */
export function augmentStorefrontJson(json: string, spec: StorefrontSpec): string {
  let brief: Record<string, unknown>;
  try {
    brief = JSON.parse(json) as Record<string, unknown>;
  } catch {
    return json;
  }
  brief.specification = {
    provenance: spec.provenance,
    ...(spec.palette ? { palette: spec.palette } : {}),
    unmet: spec.unmet,
    honoured: describeStorefrontSpec(spec),
    note: 'Provenance: SPEC = you stated it; MIMIC = measured from a reference site; DEFAULT = not specified, so a template/library default was used.',
  };
  return `${JSON.stringify(brief, null, 2)}\n`;
}

/**
 * Apply the operator's palette to the generated storefront stylesheet by appending a
 * final :root override. The generator's CSS is untouched; a later rule of equal
 * specificity wins, so only the tokens we have real values for change.
 */
export function applyStorefrontPaletteCss(css: string, palette: Partial<SitePalette>): string {
  const decls: string[] = [];
  const { bg, ink, accent } = palette;
  if (bg && ink) {
    decls.push(`--bg:${bg}`, `--bg1:${mix(bg, ink, 0.04)}`, `--bg2:${mix(bg, ink, 0.07)}`, `--bg3:${mix(bg, ink, 0.11)}`);
    decls.push(`--ink:${ink}`, `--ink-dim:${mix(ink, bg, 0.38)}`, `--ink-faint:${mix(ink, bg, 0.62)}`);
    decls.push(`--line:${rgba(ink, 0.14)}`, `--line-soft:${rgba(ink, 0.07)}`);
  } else if (bg) {
    decls.push(`--bg:${bg}`);
  } else if (ink) {
    decls.push(`--ink:${ink}`);
  }
  if (accent) {
    decls.push(`--accent:${accent}`, `--accent-bright:${mix(accent, ink ?? '#ffffff', 0.35)}`, `--accent-glow:${rgba(accent, 0.4)}`);
  }
  if (decls.length === 0) return css;
  return `${css}\n/* Palette applied from the operator's storefront specification (SPEC provenance); a later :root of equal specificity wins. */\n:root{${decls.join(';')}}\n`;
}
