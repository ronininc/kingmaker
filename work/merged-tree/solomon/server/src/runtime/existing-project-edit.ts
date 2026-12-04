// EDIT AN EXISTING PROJECT — "retheme the Quik Burrito website", "recolor Don José's site".
//
// WHY THIS EXISTS
// CodeGen had exactly two targets: a site Solomon itself generated (activeArtifactId → revise
// in place) or a brand-new scaffold. A request that NAMES a project that already exists on
// disk had nowhere to go, so "Retheme the Quik Burrito website: black + lime…" became a fresh
// 21-file template titled "Make Retheme the Quik Burrito" and the real site was never read
// (bench run sb-muis47il-7i2t). This module is the missing third target:
//
//   1. RESOLVE — the project registry is the directory itself: every folder under the
//      project roots (default ~/Projects/clients) is a project; its aliases come from the
//      folder slug, its README H1 and its <title>. Nothing is hard-coded per client.
//   2. PROPOSE — a deterministic, reviewable diff against the project's real entry file.
//      Colour/theme edits are computed from the file's own `:root` design tokens.
//   3. APPLY — only on confirmation (the plan is `confirmFirst`), after a backup copy is
//      written outside the project folder so the write is reversible.
//
// TRUTH BOUNDARY: an edit this engine cannot compute deterministically (e.g. "add a
// testimonials section") is reported as exactly that — the project is found, nothing is
// scaffolded, nothing is written.

import { existsSync, readFileSync, readdirSync, statSync, mkdirSync, writeFileSync, copyFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, join, relative, resolve } from 'node:path';
import { parseColors, luminance } from './codegen-site-spec.js';

// ── Project resolution ──────────────────────────────────────────────────────

export interface ExistingProject {
  slug: string;
  /** Human name (README H1 / <title> / slug), for the spoken line. */
  name: string;
  dir: string;
  /** The editable entry file (absolute). */
  entryFile: string;
  /** Which alias in the request matched. */
  matchedAlias: string;
}

/** Project roots, colon-separated. Overridable so tests and other installs never read the operator's folders. */
export function projectRoots(env: NodeJS.ProcessEnv = process.env): string[] {
  const raw = env.SOLOMON_PROJECT_ROOTS ?? join(homedir(), 'Projects', 'clients');
  return raw.split(':').map((p) => p.trim()).filter(Boolean).map((p) => resolve(p));
}

// Source entry files, most-specific first. `dist/` is build output — never the edit target.
const ENTRY_CANDIDATES = ['index.html', 'public/index.html', 'src/index.html', 'site/index.html'];

// Words that name the SURFACE, not the project — "the site", "portal", "team board".
// An alias made only of these would match every request, so it is never an alias.
const GENERIC_ALIAS_WORDS = new Set([
  'the', 'a', 'an', 'and', 'of', 'site', 'website', 'web', 'page', 'portal', 'app', 'store', 'shop',
  'board', 'team', 'home', 'landing', 'official', 'az', 'llc', 'inc', 'co', 'company', 'new',
]);

function normalize(text: string): string {
  return ` ${String(text ?? '')
    .normalize('NFD').replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/['’]s\b/g, '')          // "Lupita's" → "lupita"
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()} `;
}

function isUsableAlias(alias: string): boolean {
  const words = alias.trim().split(/\s+/).filter(Boolean);
  if (!words.length || alias.trim().length < 4) return false;
  return words.some((w) => !GENERIC_ALIAS_WORDS.has(w));
}

/** Leading name of a heading/title: "Quik Burrito — Website" → "Quik Burrito". */
function leadingName(text: string): string {
  return String(text ?? '').split(/\s[—–|·:-]\s|\s[—–|·]|[—–|·]\s/)[0]!.trim();
}

function readHead(file: string, bytes = 64 * 1024): string {
  try { return readFileSync(file, 'utf8').slice(0, bytes); } catch { return ''; }
}

interface IndexedProject { slug: string; name: string; dir: string; entryFile: string; aliases: string[] }

let cache: { key: string; at: number; projects: IndexedProject[] } | null = null;
const CACHE_MS = 30_000;

/** Index every project under the roots. Cached briefly — the router calls this per turn. */
export function indexProjects(roots: string[] = projectRoots()): IndexedProject[] {
  const key = roots.join(':');
  if (cache && cache.key === key && Date.now() - cache.at < CACHE_MS) return cache.projects;
  const projects: IndexedProject[] = [];
  for (const root of roots) {
    let entries: string[] = [];
    try { entries = readdirSync(root); } catch { continue; }
    for (const slug of entries) {
      if (slug.startsWith('_') || slug.startsWith('.')) continue;   // _shared, _templates
      const dir = join(root, slug);
      try { if (!statSync(dir).isDirectory()) continue; } catch { continue; }
      const entry = ENTRY_CANDIDATES.map((c) => join(dir, c)).find((f) => existsSync(f));
      if (!entry) continue;
      const aliases = new Set<string>();
      const slugName = slug.replace(/[-_]+/g, ' ').replace(/\b(?:site|website)$/, '').trim();
      aliases.add(normalize(slugName).trim());
      const readme = readHead(join(dir, 'README.md'), 4096);
      const h1 = /^#\s+(.+)$/m.exec(readme)?.[1];
      if (h1) aliases.add(normalize(leadingName(h1)).trim());
      const title = /<title[^>]*>([^<]+)<\/title>/i.exec(readHead(entry))?.[1];
      if (title) aliases.add(normalize(leadingName(title)).trim());
      const usable = [...aliases].filter(isUsableAlias);
      if (!usable.length) continue;
      const name = (h1 && leadingName(h1)) || (title && leadingName(title)) || slugName;
      projects.push({ slug, name, dir, entryFile: entry, aliases: usable });
    }
  }
  cache = { key, at: Date.now(), projects };
  return projects;
}

export function __resetProjectIndexCache(): void { cache = null; }

/** The existing project a request names, or null. The longest matching alias wins. */
export function resolveExistingProject(text: string, roots: string[] = projectRoots()): ExistingProject | null {
  const haystack = normalize(text);
  let best: { p: IndexedProject; alias: string } | null = null;
  for (const p of indexProjects(roots)) {
    for (const alias of p.aliases) {
      if (haystack.includes(` ${alias} `) && (!best || alias.length > best.alias.length)) best = { p, alias };
    }
  }
  if (!best) return null;
  return { slug: best.p.slug, name: best.p.name, dir: best.p.dir, entryFile: best.p.entryFile, matchedAlias: best.alias };
}

// A MODIFY verb — the request changes something that exists. "make/build/create" are
// deliberately absent: "build a site for Quik Burrito" is a fresh build.
const EDIT_VERB = /\b(?:re-?theme|re-?colou?r|re-?style|re-?brand|re-?skin|update|change|fix|tweak|adjust|edit|modify|swap|replace|drop|remove|refresh|polish|darken|lighten|restyle|rework|add\s+(?:an?\s+|the\s+|some\s+)?[\w\s-]{0,40}?\b(?:to|on|in)\b)/i;
const NEW_BUILD = /\b(?:new|from\s+scratch|another)\s+(?:web\s*)?(?:site|website|page|app|landing)\b/i;

// The request must be ABOUT the site/code — a client name + an edit verb alone is also how
// CRM actions read ("update the Quik Burrito deal stage to won"), and those belong to the
// operator's records, not to their website.
const SURFACE_CUE = /\b(?:web\s*site|website|site|web\s*page|webpage|page|home\s*page|homepage|landing|storefront|front\s*end|css|styles?(?:heet)?|theme|palette|colou?rs?|tokens?|fonts?|typography|layout|header|footer|hero|nav(?:bar|igation)?|section|button|banner|logo|html|markup)\b|:root/i;

/** True when the request modifies a named, existing project. */
export function isExistingProjectEditRequest(text: string, roots: string[] = projectRoots()): boolean {
  const t = String(text ?? '');
  if (!EDIT_VERB.test(t) || NEW_BUILD.test(t) || t.trim().endsWith('?')) return false;
  if (!SURFACE_CUE.test(t)) return false;
  return resolveExistingProject(t, roots) !== null;
}

// ── Colour maths ────────────────────────────────────────────────────────────

type RGB = [number, number, number];
interface HSL { h: number; s: number; l: number }

function hexToRgb(hex: string): RGB | null {
  const m = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(hex.trim());
  if (!m) return null;
  const v = m[1]!.length === 3 ? m[1]!.split('').map((c) => c + c).join('') : m[1]!;
  return [0, 2, 4].map((i) => parseInt(v.slice(i, i + 2), 16)) as RGB;
}
function rgbToHex([r, g, b]: RGB, upper: boolean): string {
  const hex = `#${[r, g, b].map((c) => Math.round(Math.max(0, Math.min(255, c))).toString(16).padStart(2, '0')).join('')}`;
  return upper ? hex.toUpperCase() : hex;
}
function rgbToHsl([r, g, b]: RGB): HSL {
  const [R, G, B] = [r / 255, g / 255, b / 255];
  const max = Math.max(R, G, B); const min = Math.min(R, G, B);
  const l = (max + min) / 2; const d = max - min;
  if (d === 0) return { h: 0, s: 0, l };
  const s = d / (1 - Math.abs(2 * l - 1));
  let h = max === R ? ((G - B) / d) % 6 : max === G ? (B - R) / d + 2 : (R - G) / d + 4;
  h *= 60; if (h < 0) h += 360;
  return { h, s, l };
}
function hslToRgb({ h, s, l }: HSL): RGB {
  const c = (1 - Math.abs(2 * l - 1)) * Math.min(1, Math.max(0, s));
  const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
  const m = l - c / 2;
  const [r, g, b] = h < 60 ? [c, x, 0] : h < 120 ? [x, c, 0] : h < 180 ? [0, c, x] : h < 240 ? [0, x, c] : h < 300 ? [x, 0, c] : [c, 0, x];
  return [(r + m) * 255, (g + m) * 255, (b + m) * 255];
}
/** Chroma (max−min channel, 0..1): how colourful, independent of the HSL-saturation blow-up near white. */
function chroma([r, g, b]: RGB): number { return (Math.max(r, g, b) - Math.min(r, g, b)) / 255; }
/** WCAG contrast ratio between two hex colours (1..21). */
function contrast(a: string, b: string): number {
  const [x, y] = [luminance(a), luminance(b)].sort((p, q) => q - p);
  return (x! + 0.05) / (y! + 0.05);
}
function hueDistance(a: number, b: number): number { const d = Math.abs(a - b) % 360; return d > 180 ? 360 - d : d; }
function nearlySame(a: RGB, b: RGB): boolean { return a.every((c, i) => Math.abs(c - b[i]!) <= 6); }
function average(colors: RGB[]): RGB {
  return [0, 1, 2].map((i) => colors.reduce((s, c) => s + c[i]!, 0) / colors.length) as RGB;
}
const clamp01 = (n: number) => Math.max(0, Math.min(1, n));
const CHROMATIC = 0.18;       // chroma at/above this is a brand/accent colour, below is a neutral
const SAME_FAMILY_DEG = 30;   // hue distance within which two colours are "the same colour"

// ── Theme instruction parsing ───────────────────────────────────────────────

export interface ThemeRequest {
  /** Requested brand colours, one per phrase ("a lime yellowish green" is ONE colour). */
  brand: Array<{ phrase: string; hex: string }>;
  /** Colours to keep but only on a scope ("keep red only on the online ordering button"). */
  keep: Array<{ phrase: string; hex: string; scope: string }>;
  /** Colours explicitly dropped. */
  drop: Array<{ phrase: string; hex: string }>;
  /** "drop … other/extra colours" — every off-palette chromatic token is remapped. */
  dropExtras: boolean;
}

const KEEP_SCOPED = /\b(?:keep(?:ing)?\s+(?:the\s+)?)?([a-z#][\w#\s-]{0,30}?)\s+(?:only|just|solely)\s+(?:on|for|in|as)\s+(?:the\s+)?([^.,;:\n]+)/i;
const DROP_CLAUSE = /\b(?:drop|remove|lose|ditch|get\s+rid\s+of|no\s+more|without)\b([^.;:\n]*)/gi;
const EXTRAS = /\b(?:other|extra|remaining|rest\s+of\s+the|additional)\b[^.;:\n]*\bcolou?rs?\b/i;

function phraseColor(phrase: string): string | null {
  const found = parseColors(phrase).map(hexToRgb).filter((c): c is RGB => Boolean(c));
  return found.length ? rgbToHex(average(found), false) : null;
}

/** Parse a retheme/recolour instruction. Returns null when it names no colours at all. */
export function parseThemeRequest(instruction: string, blankAlias?: string): ThemeRequest | null {
  let text = String(instruction ?? '');
  // A project named "Red Robin" must not become a colour request.
  if (blankAlias) text = text.replace(new RegExp(blankAlias.split(/\s+/).join('[^a-z0-9]+'), 'ig'), ' ');
  const keep: ThemeRequest['keep'] = [];
  const keepMatch = KEEP_SCOPED.exec(text);
  if (keepMatch) {
    const hex = phraseColor(keepMatch[1]!);
    if (hex) {
      keep.push({ phrase: keepMatch[1]!.trim(), hex, scope: keepMatch[2]!.trim() });
      text = text.replace(keepMatch[0], ' ');
    }
  }
  const drop: ThemeRequest['drop'] = [];
  let dropExtras = false;
  for (const m of [...text.matchAll(DROP_CLAUSE)]) {
    const span = m[1] ?? '';
    if (EXTRAS.test(span)) dropExtras = true;
    for (const part of span.split(/\band\b|,|\/|&/)) {
      const hex = phraseColor(part);
      if (hex) drop.push({ phrase: part.trim(), hex });
    }
    text = text.replace(m[0], ' ');
  }
  const brand: ThemeRequest['brand'] = [];
  for (const part of text.split(/\band\b|,|\/|\+|&|\bplus\b|\bwith\b|[.;:\n]/i)) {
    const hex = phraseColor(part);
    if (hex && !brand.some((b) => b.hex === hex)) brand.push({ phrase: part.replace(/\b(?:blend|use|a|an|the|as|brand|colou?rs?|palette|retheme|make|it)\b/gi, ' ').replace(/\s+/g, ' ').trim(), hex });
  }
  if (!brand.length && !keep.length && !drop.length) return null;
  return { brand, keep, drop, dropExtras };
}

// ── :root token model ───────────────────────────────────────────────────────

interface TokenDecl {
  name: string;
  value: string;
  /** Absolute offsets of the value inside the file. */
  valueStart: number;
  valueEnd: number;
  /** Absolute offsets of a same-line trailing comment, if any. */
  commentStart: number | null;
  commentEnd: number | null;
}

interface RootBlock { start: number; end: number; bodyStart: number; tokens: TokenDecl[] }

function findRootBlock(source: string): RootBlock | null {
  const m = /:root\s*\{/.exec(source);
  if (!m) return null;
  const bodyStart = m.index + m[0].length;
  const close = source.indexOf('}', bodyStart);
  if (close === -1) return null;
  const body = source.slice(bodyStart, close);
  const tokens: TokenDecl[] = [];
  const re = /(--[\w-]+)\s*:\s*([^;{}]+?)\s*;/g;
  let d: RegExpExecArray | null;
  while ((d = re.exec(body))) {
    const valueStart = bodyStart + d.index + d[0].indexOf(d[2]!, d[1]!.length);
    const valueEnd = valueStart + d[2]!.length;
    const after = source.slice(bodyStart + d.index + d[0].length, close);
    const c = /^[ \t]*(\/\*[^\n]*?\*\/)/.exec(after);
    const commentStart = c ? bodyStart + d.index + d[0].length + c[0].indexOf(c[1]!) : null;
    tokens.push({ name: d[1]!, value: d[2]!.trim(), valueStart, valueEnd, commentStart, commentEnd: c && commentStart !== null ? commentStart + c[1]!.length : null });
  }
  return { start: m.index, end: close + 1, bodyStart, tokens };
}

// ── The theme plan ──────────────────────────────────────────────────────────

export interface TokenChange { token: string; from: string; to: string; reason: string }
export interface RuleChange { selector: string; from: string; to: string; reason: string }

export interface ThemeEditPlan {
  applicable: boolean;
  reason?: string;
  request: ThemeRequest | null;
  tokenChanges: TokenChange[];
  ruleChanges: RuleChange[];
  /** Tokens already on-palette / deliberately kept, for the spoken summary. */
  unchanged: Array<{ token: string; value: string; note: string }>;
  /** The proposed :root block, verbatim, ready to paste. */
  proposedRoot: string;
  /** Proposed full file text. */
  nextSource: string;
  warnings: string[];
}

const SCOPE_STOP = new Set(['the', 'a', 'an', 'on', 'for', 'in', 'only', 'just', 'button', 'buttons', 'btn', 'link', 'links', 'cta', 'section', 'element', 'elements', 'area', 'our', 'their', 'its']);
function scopeStems(scope: string): string[] {
  return scope.toLowerCase().split(/[^a-z0-9]+/).filter((w) => w && !SCOPE_STOP.has(w))
    .map((w) => w.replace(/(?:ing|ings|s)$/, '')).filter((w) => w.length >= 3);
}

/**
 * Compute a retheme against the file's own `:root` tokens. Pure: never touches disk.
 * Token values are replaced in place (comments updated), rules outside the keep-scope stop
 * using a scoped colour, and — when the scoped elements have no dedicated rule — one
 * scoped rule is appended at the end of the style block so it wins the cascade.
 */
export function planThemeEdit(source: string, instruction: string, blankAlias?: string): ThemeEditPlan {
  const empty = (reason: string, request: ThemeRequest | null = null): ThemeEditPlan => ({ applicable: false, reason, request, tokenChanges: [], ruleChanges: [], unchanged: [], proposedRoot: '', nextSource: source, warnings: [] });
  const request = parseThemeRequest(instruction, blankAlias);
  if (!request) return empty('the request names no colours');
  const root = findRootBlock(source);
  if (!root) return empty('the file has no :root design tokens to retheme', request);

  // Match the file's hex casing: per token when replacing, by majority for new tokens.
  const rootText = source.slice(root.bodyStart, root.end);
  const upper = (rootText.match(/#[0-9a-f]*[A-F][0-9A-F]*\b/g)?.length ?? 0) >= (rootText.match(/#[0-9A-F]*[a-f][0-9a-f]*\b/g)?.length ?? 0);
  const isUpper = (v: string) => /[A-F]/.test(v) || (!/[a-f]/.test(v) && upper);
  const brandRgb = request.brand.map((b) => ({ ...b, rgb: hexToRgb(b.hex)! }));
  const brandChromatic = brandRgb.filter((b) => chroma(b.rgb) >= CHROMATIC);
  const brandDark = brandRgb.filter((b) => chroma(b.rgb) < CHROMATIC && rgbToHsl(b.rgb).l < 0.25)[0];
  const keepRgb = request.keep.map((k) => ({ ...k, rgb: hexToRgb(k.hex)! }));
  const dropRgb = request.drop.map((d) => ({ ...d, rgb: hexToRgb(d.hex)! }));
  const castHue = brandChromatic[0] ? rgbToHsl(brandChromatic[0].rgb).h : null;

  const hexTokens = root.tokens.map((t) => ({ t, rgb: hexToRgb(t.value) })).filter((x): x is { t: TokenDecl; rgb: RGB } => Boolean(x.rgb));
  const newValue = new Map<string, { value: string; reason: string }>();
  const unchanged: ThemeEditPlan['unchanged'] = [];
  const keptTokens = new Set<string>();

  // Neutral lightness shift toward a requested dark ("black"): the darkest neutral lands on
  // the requested dark (floored at 5% so body ink is never pure #000), lighter neutrals move
  // proportionally less, and anything past 60% lightness is untouched.
  const neutrals = hexTokens.filter((x) => chroma(x.rgb) < CHROMATIC);
  const darkestNeutral = neutrals.map((x) => rgbToHsl(x.rgb).l).sort((a, b) => a - b)[0];
  const darkTarget = brandDark ? Math.max(rgbToHsl(brandDark.rgb).l, 0.05) : null;

  // Chromatic families: tokens whose hue is within SAME_FAMILY_DEG of an earlier token share
  // that token as their anchor, so a remap keeps each sibling's lightness offset.
  const anchors: Array<{ h: number; l: number }> = [];
  const anchorOf = (hsl: HSL) => {
    const found = anchors.find((a) => hueDistance(a.h, hsl.h) <= SAME_FAMILY_DEG);
    if (found) return found;
    const a = { h: hsl.h, l: hsl.l }; anchors.push(a); return a;
  };

  for (const { t, rgb } of hexTokens) {
    const hsl = rgbToHsl(rgb);
    const c = chroma(rgb);
    if (c >= CHROMATIC) {
      const anchor = anchorOf(hsl);
      // Family members are judged by their ANCHOR's hue, so --orange-soft follows --orange.
      const kept = keepRgb.find((k) => hueDistance(rgbToHsl(k.rgb).h, anchor.h) <= SAME_FAMILY_DEG);
      if (kept) { keptTokens.add(t.name); unchanged.push({ token: t.name, value: t.value, note: `kept — reserved for ${kept.scope}` }); continue; }
      // An EXPLICITLY dropped colour beats a merely-nearby brand colour: "gold, drop the orange"
      // must remap orange even though orange and gold are neighbours on the wheel.
      const nearestHue = (list: Array<{ rgb: RGB }>) => Math.min(...list.map((x) => hueDistance(rgbToHsl(x.rgb).h, anchor.h)), 999);
      const dropDist = nearestHue(dropRgb);
      const brandDist = nearestHue(brandChromatic);
      const dropped = dropDist <= SAME_FAMILY_DEG && dropDist < brandDist;
      if (!dropped && brandDist <= SAME_FAMILY_DEG) { unchanged.push({ token: t.name, value: t.value, note: 'already on-palette' }); continue; }
      if (!(dropped || request.dropExtras)) { unchanged.push({ token: t.name, value: t.value, note: 'off-palette, left as-is (not asked to drop it)' }); continue; }
      const target = brandChromatic.length
        ? brandChromatic.slice().sort((a, b) => hueDistance(rgbToHsl(a.rgb).h, anchor.h) - hueDistance(rgbToHsl(b.rgb).h, anchor.h))[0]!
        : null;
      if (!target) {
        const grey = hslToRgb({ h: 0, s: 0, l: hsl.l });
        newValue.set(t.name, { value: rgbToHex(grey, isUpper(t.value)), reason: 'dropped colour → neutral (no brand accent requested)' });
        continue;
      }
      const tHsl = rgbToHsl(target.rgb);
      const next = hslToRgb({ h: tHsl.h, s: tHsl.s, l: clamp01(tHsl.l + (hsl.l - anchor.l)) });
      newValue.set(t.name, { value: rgbToHex(next, isUpper(t.value)), reason: `was off-palette → brand ${target.phrase || target.hex}` });
      continue;
    }
    // Neutral: re-tint toward the brand hue (faint cast), shift darks toward the requested dark.
    let l = hsl.l;
    if (darkTarget !== null && darkestNeutral !== undefined && hsl.l < 0.6 && darkestNeutral > darkTarget) {
      const span = Math.max(0.6 - darkestNeutral, 0.01);
      l = clamp01(hsl.l - (darkestNeutral - darkTarget) * (1 - (hsl.l - darkestNeutral) / span));
    }
    let h = hsl.h;
    let cap = c;
    if (castHue !== null && c >= 0.02 && hueDistance(hsl.h, castHue) > 20) { h = castHue; cap = Math.min(c, hsl.l < 0.5 ? 0.03 : 0.05); }
    const s = cap / Math.max(1 - Math.abs(2 * l - 1), 0.01);
    const next = hslToRgb({ h, s: clamp01(s), l });
    if (nearlySame(next, rgb)) { unchanged.push({ token: t.name, value: t.value, note: 'neutral, already fits' }); continue; }
    newValue.set(t.name, { value: rgbToHex(next, isUpper(t.value)), reason: l < 0.5 ? 'neutral dark → toward the brand black' : 'neutral → faint brand cast' });
  }

  // rgba()/rgb() tokens derived from a changed colour follow it (alpha preserved).
  for (const t of root.tokens) {
    const m = /rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/i.exec(t.value);
    if (!m) continue;
    const rgb: RGB = [Number(m[1]), Number(m[2]), Number(m[3])];
    const src = hexTokens.find((x) => nearlySame(x.rgb, rgb) && newValue.has(x.t.name));
    if (!src) continue;
    const to = hexToRgb(newValue.get(src.t.name)!.value)!.map(Math.round);
    newValue.set(t.name, { value: t.value.replace(/rgba?\(\s*\d+\s*,\s*\d+\s*,\s*\d+/gi, (whole) => whole.replace(/\d+\s*,\s*\d+\s*,\s*\d+/, to.join(','))), reason: `follows ${src.t.name}` });
  }

  // The token the brand accent lives in after the change (for re-pointing scoped uses).
  const finalHex = (name: string) => newValue.get(name)?.value ?? root.tokens.find((t) => t.name === name)?.value ?? '';
  const brandTokenFor = (l: number): string | null => {
    if (!brandChromatic[0]) return null;
    const bh = rgbToHsl(brandChromatic[0].rgb).h;
    const cands = hexTokens.filter(({ t }) => !keptTokens.has(t.name)).map(({ t }) => ({ t, rgb: hexToRgb(finalHex(t.name))! }))
      .filter((x) => chroma(x.rgb) >= CHROMATIC && hueDistance(rgbToHsl(x.rgb).h, bh) <= SAME_FAMILY_DEG);
    cands.sort((a, b) => Math.abs(rgbToHsl(a.rgb).l - l) - Math.abs(rgbToHsl(b.rgb).l - l));
    return cands[0]?.t.name ?? null;
  };

  const warnings: string[] = [];
  const insertTokens = new Map<string, { value: string; reason: string }>();
  // The kept family's lightest shade is its base; a darker kept shade (a hover "-deep")
  // must land on an equally darker brand shade, not collapse onto the base.
  const keptBaseL = Math.max(...[...keptTokens].map((k) => rgbToHsl(hexToRgb(finalHex(k)) ?? [0, 0, 0]).l), 0);
  const brandTokenName = (l: number): string | null => {
    const found = brandTokenFor(keptBaseL || l);
    if (!found) {
      if (!brandChromatic[0]) return null;
      if (!insertTokens.has('--brand')) insertTokens.set('--brand', { value: rgbToHex(brandChromatic[0].rgb, upper), reason: 'requested brand accent had no token' });
      return '--brand';
    }
    const offset = keptTokens.size ? l - keptBaseL : 0;
    if (Math.abs(offset) <= 0.05) return found;
    const baseHsl = rgbToHsl(hexToRgb(finalHex(found)) ?? hexToRgb(insertTokens.get(found)?.value ?? '#000')!);
    const name = `${found}-${offset < 0 ? 'deep' : 'soft'}`;
    if (root.tokens.some((t) => t.name === name)) return name;
    if (!insertTokens.has(name)) insertTokens.set(name, { value: rgbToHex(hslToRgb({ ...baseHsl, l: clamp01(baseHsl.l + offset) }), upper), reason: `${offset < 0 ? 'darker' : 'lighter'} shade of ${found}, for the states the scoped colour used to cover` });
    return name;
  };

  const tokenHex = (name: string): string => insertTokens.get(name)?.value ?? finalHex(name);
  const brandInkToken = (): string | null => {
    const base = brandTokenName(keptBaseL);
    if (!base) return null;
    const hsl = rgbToHsl(hexToRgb(tokenHex(base)) ?? [0, 0, 0]);
    if (hsl.l <= 0.45) return base;
    const root0 = base.replace(/-(?:deep|soft)$/, '');
    const name = `${root0}-ink`;
    if (root.tokens.some((t) => t.name === name)) return name;
    if (!insertTokens.has(name)) insertTokens.set(name, { value: rgbToHex(hslToRgb({ ...hsl, s: Math.min(1, hsl.s), l: 0.24 }), upper), reason: `${root0} for TEXT on light backgrounds (AA contrast)` });
    return name;
  };

  // Alias tokens (`--orange: var(--red)`) that spread a scoped colour are re-pointed.
  for (const t of root.tokens) {
    const m = /^var\(\s*(--[\w-]+)\s*\)$/.exec(t.value);
    if (!m || !keptTokens.has(m[1]!)) continue;
    const keptL = rgbToHsl(hexToRgb(finalHex(m[1]!)) ?? [0, 0, 0]).l;
    const to = brandTokenName(keptL);
    if (to) newValue.set(t.name, { value: `var(${to})`, reason: `alias no longer spreads the scoped ${m[1]}` });
  }

  // ── Rewrite the :root body ──
  let next = source;
  const tokenChanges: TokenChange[] = [];
  const edits = root.tokens.filter((t) => newValue.has(t.name) && newValue.get(t.name)!.value !== t.value)
    .sort((a, b) => b.valueStart - a.valueStart);
  for (const t of edits) {
    const nv = newValue.get(t.name)!;
    if (t.commentStart !== null && t.commentEnd !== null) next = next.slice(0, t.commentStart) + `/* ${nv.reason} */` + next.slice(t.commentEnd);
    next = next.slice(0, t.valueStart) + nv.value + next.slice(t.valueEnd);
    tokenChanges.unshift({ token: t.name, from: t.value, to: nv.value, reason: nv.reason });
  }
  let rootNow = findRootBlock(next)!;
  const ruleChanges: RuleChange[] = [];

  // ── Hard-coded tints of ANY changed colour follow it: `rgba(36,28,23,.04)` is --ink at 4%,
  //    `rgba(234,131,34,.3)` is a dropped --orange at 30% — a token-only diff would leave them. ──
  {
    const follow = hexTokens.filter(({ t }) => newValue.has(t.name))
      .map(({ t, rgb }) => ({ name: t.name, from: rgb.join(','), to: hexToRgb(newValue.get(t.name)!.value)!.map(Math.round).join(',') }));
    if (follow.length) {
      const styleEnd = next.indexOf('</style>', rootNow.end);
      const cssEnd = styleEnd === -1 ? next.length : styleEnd;
      let css = next.slice(rootNow.end, cssEnd);
      for (const f of follow) {
        const re = new RegExp(`rgba?\\(\\s*${f.from.split(',').join('\\s*,\\s*')}\\s*,`, 'g');
        const hits = css.match(re)?.length ?? 0;
        if (!hits) continue;
        css = css.replace(re, (m) => `${m.startsWith('rgba') ? 'rgba' : 'rgb'}(${f.to},`);
        ruleChanges.push({ selector: `${hits} rgba() tint${hits === 1 ? '' : 's'}`, from: `rgba(${f.from},…)`, to: `rgba(${f.to},…)`, reason: `follows ${f.name}` });
      }
      next = next.slice(0, rootNow.end) + css + next.slice(cssEnd);
    }
  }

  // ── Rules outside :root that use a scoped (kept) token outside its scope ──
  const scope = request.keep[0]?.scope ?? '';
  const stems = scopeStems(scope);
  if (keptTokens.size && stems.length) {
    const styleEnd = next.indexOf('</style>', rootNow.end);
    const cssEnd = styleEnd === -1 ? next.length : styleEnd;
    const before = next.slice(0, rootNow.end);
    let css = next.slice(rootNow.end, cssEnd);
    const after = next.slice(cssEnd);
    // The scope's ELEMENTS, from the markup: data-attributes / ids / classes on links and
    // buttons that carry a scope word ("order" → [data-order], .ol-order). Coverage is judged
    // against these, not by selector wording — `.order-pop li` mentions "order" but is not
    // the order button.
    const attrs = new Set<string>();
    for (const m of next.matchAll(/<(?:a|button)\b[^>]*>/gi)) {
      for (const a of m[0].matchAll(/\s(data-[\w-]+|id|class)(?:="([^"]*)")?/gi)) {
        const [, name, value = ''] = a;
        if (name!.startsWith('data-') && stems.some((s) => name!.toLowerCase().includes(s))) attrs.add(`[${name}]`);
        else if (name === 'id' && stems.some((s) => value.toLowerCase().includes(s))) attrs.add(`#${value}`);
        else if (name === 'class') value.split(/\s+/).filter((cl) => cl && stems.some((s) => cl.toLowerCase().includes(s))).forEach((cl) => attrs.add(`.${cl}`));
      }
    }
    const inScope = (sel: string) => stems.some((s) => sel.toLowerCase().includes(s));
    const targetsScopeElements = (sel: string) => [...attrs].some((a) => sel.includes(a.replace(/\]$/, '')));
    const darkestInk = neutrals.slice().sort((a, b) => rgbToHsl(hexToRgb(finalHex(a.t.name))!).l - rgbToHsl(hexToRgb(finalHex(b.t.name))!).l)[0]?.t.name;
    let scopeHasRule = false;
    css = css.replace(/([^{}@]+)\{([^{}]*)\}/g, (whole, selRaw: string, decls: string) => {
      const sel = selRaw.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/\s+/g, ' ').trim();
      const uses = [...keptTokens].filter((k) => new RegExp(`var\\(\\s*${k}\\s*\\)`).test(decls));
      const tinted = [...keptTokens].some((k) => { const c = hexToRgb(finalHex(k)); return c ? new RegExp(`rgba?\\(\\s*${c.join('\\s*,\\s*')}\\s*,`).test(decls) : false; });
      if (!uses.length && !tinted) return whole;
      if (inScope(sel)) { if (targetsScopeElements(sel)) scopeHasRule = true; return whole; }
      let newFill: string | null = null;
      const parts = decls.split(';').map((d) => {
        const i = d.indexOf(':');
        if (i === -1) return d;
        const prop = d.slice(0, i).trim().toLowerCase();
        let value = d.slice(i + 1);
        for (const k of uses) {
          const re = new RegExp(`var\\(\\s*${k}\\s*\\)`, 'g');
          if (!re.test(value)) continue;
          const keptL = rgbToHsl(hexToRgb(finalHex(k)) ?? [0, 0, 0]).l;
          // TEXT in the brand colour needs a shade that reads on a light page (AA);
          // fills/borders take the brand shade matching the kept shade.
          const to = prop === 'color' ? brandInkToken() : brandTokenName(keptL);
          if (!to) continue;
          value = value.replace(re, `var(${to})`);
          if (/^background/.test(prop) && hexToRgb(tokenHex(to))) newFill = tokenHex(to);
        }
        // A hard-coded tint of a kept colour (`rgba(178,30,40,.1)`) outside the scope follows the brand too.
        for (const k of keptTokens) {
          const krgb = hexToRgb(finalHex(k));
          const brand = brandTokenName(keptBaseL);
          const brgb = brand ? hexToRgb(tokenHex(brand)) : null;
          if (!krgb || !brgb) continue;
          value = value.replace(new RegExp(`rgba?\\(\\s*${krgb.join('\\s*,\\s*')}\\s*,`, 'g'), `rgba(${brgb.map(Math.round).join(',')},`);
        }
        return `${d.slice(0, i + 1)}${value}`;
      });
      // Literal text that no longer reads on the new brand fill (cream on lime) → the darkest
      // ink token, when that clearly reads better. WCAG ratio, not guesswork about "light".
      let nd = parts.join(';');
      if (newFill && darkestInk) {
        const fill = newFill;
        nd = nd.replace(/((?:^|;)\s*color\s*:\s*)(#[0-9a-f]{3}(?:[0-9a-f]{3})?\b|white)/i, (whole, lead: string, lit: string) => {
          const text = lit.toLowerCase() === 'white' ? '#ffffff' : lit;
          const ink = tokenHex(darkestInk);
          return hexToRgb(text) && contrast(text, fill) < 3 && contrast(ink, fill) > contrast(text, fill) ? `${lead}var(${darkestInk})` : whole;
        });
      }
      if (nd === decls) return whole;
      ruleChanges.push({ selector: sel.slice(0, 90), from: decls.trim().slice(0, 120), to: nd.trim().slice(0, 120), reason: `scoped colour only on ${scope}` });
      return whole.replace(decls, nd);
    });
    // The scoped elements lost their colour (it came from a shared class) → add one scoped rule.
    if (!scopeHasRule) {
      const selector = [...attrs].slice(0, 6).join(',');
      const keptSorted = [...keptTokens].sort((a, b) => rgbToHsl(hexToRgb(finalHex(a))!).l - rgbToHsl(hexToRgb(finalHex(b))!).l);
      const base = keptSorted[keptSorted.length - 1]!; const deep = keptSorted[0]!;
      if (selector) {
        const hoverSel = [...attrs].slice(0, 6).map((s) => `${s}:hover`).join(',');
        const rule = `\n/* ${scope}: the only place ${base} appears */\n${selector}{background:var(${base});border-color:var(${base});color:#fff}\n${hoverSel}{background:var(${deep});border-color:var(${deep});color:#fff}\n`;
        css = css.replace(/\s*$/, (ws) => rule + (ws.includes('\n') ? ws : '\n'));
        ruleChanges.push({ selector, from: '(none)', to: `background:var(${base})`, reason: `keeps ${base} on ${scope} (its shared class was re-pointed)` });
      } else {
        warnings.push(`could not find an element matching "${scope}" to keep ${base} on — review the order buttons by hand`);
      }
    }
    next = before + css + after;
  }

  // New tokens (a derived brand shade, or --brand when none existed) go at the end of :root.
  if (insertTokens.size) {
    rootNow = findRootBlock(next)!;
    const indent = /\n([ \t]+)--/.exec(next.slice(rootNow.bodyStart, rootNow.end))?.[1] ?? '  ';
    const at = rootNow.end - 1;
    const lineStart = next.lastIndexOf('\n', at - 1);
    const insertAt = /^\s*$/.test(next.slice(lineStart + 1, at)) ? lineStart : at;
    const lines = [...insertTokens.entries()].map(([n, v]) => `\n${indent}${n}:${v.value}; /* ${v.reason} */`).join('');
    next = next.slice(0, insertAt) + lines + next.slice(insertAt);
    for (const [n, v] of insertTokens) tokenChanges.push({ token: n, from: '(new)', to: v.value, reason: v.reason });
  }
  rootNow = findRootBlock(next)!;
  const proposedRoot = next.slice(rootNow.start, rootNow.end);
  return { applicable: true, request, tokenChanges, ruleChanges, unchanged, proposedRoot, nextSource: next, warnings };
}

// ── Unified diff (small LCS, line based) ────────────────────────────────────

export function unifiedDiff(a: string, b: string, file: string, context = 2): string {
  if (a === b) return '';
  const A = a.split('\n'); const B = b.split('\n');
  let pre = 0; while (pre < A.length && pre < B.length && A[pre] === B[pre]) pre += 1;
  let suf = 0; while (suf < A.length - pre && suf < B.length - pre && A[A.length - 1 - suf] === B[B.length - 1 - suf]) suf += 1;
  const a2 = A.slice(pre, A.length - suf); const b2 = B.slice(pre, B.length - suf);
  const n = a2.length; const m = b2.length;
  const ops: Array<{ k: ' ' | '-' | '+'; line: string }> = [];
  if (n * m > 25_000_000) { a2.forEach((l) => ops.push({ k: '-', line: l })); b2.forEach((l) => ops.push({ k: '+', line: l })); }
  else {
    const dp = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
    for (let i = n - 1; i >= 0; i -= 1) for (let j = m - 1; j >= 0; j -= 1) dp[i]![j] = a2[i] === b2[j] ? dp[i + 1]![j + 1]! + 1 : Math.max(dp[i + 1]![j]!, dp[i]![j + 1]!);
    let i = 0; let j = 0;
    while (i < n && j < m) {
      if (a2[i] === b2[j]) { ops.push({ k: ' ', line: a2[i]! }); i += 1; j += 1; }
      else if (dp[i + 1]![j]! >= dp[i]![j + 1]!) { ops.push({ k: '-', line: a2[i]! }); i += 1; }
      else { ops.push({ k: '+', line: b2[j]! }); j += 1; }
    }
    while (i < n) ops.push({ k: '-', line: a2[i++]! });
    while (j < m) ops.push({ k: '+', line: b2[j++]! });
  }
  const all = [...A.slice(Math.max(0, pre - context), pre).map((line) => ({ k: ' ' as const, line })), ...ops, ...A.slice(A.length - suf, A.length - suf + context).map((line) => ({ k: ' ' as const, line }))];
  const startA = Math.max(0, pre - context);
  const out = [`--- a/${file}`, `+++ b/${file}`];
  // Split into hunks around changed lines.
  let idx = 0; let lineA = startA; let lineB = startA;
  while (idx < all.length) {
    while (idx < all.length && all[idx]!.k === ' ') { idx += 1; lineA += 1; lineB += 1; }
    if (idx >= all.length) break;
    let hs = Math.max(0, idx - context); let ha = lineA - (idx - hs); let hb = lineB - (idx - hs);
    let he = idx; let quiet = 0;
    while (he < all.length && quiet <= context * 2) { quiet = all[he]!.k === ' ' ? quiet + 1 : 0; he += 1; }
    he = Math.min(all.length, he - Math.max(0, quiet - context));
    const hunk = all.slice(hs, he);
    const ca = hunk.filter((o) => o.k !== '+').length; const cb = hunk.filter((o) => o.k !== '-').length;
    out.push(`@@ -${ha + 1},${ca} +${hb + 1},${cb} @@`);
    for (const o of hunk) out.push(`${o.k}${o.line.length > 240 ? `${o.line.slice(0, 240)}…` : o.line}`);
    for (let k = idx; k < he; k += 1) { if (all[k]!.k !== '+') lineA += 1; if (all[k]!.k !== '-') lineB += 1; }
    idx = he; void hs;
  }
  return out.join('\n');
}

// ── Proposal + confirmed apply ──────────────────────────────────────────────

export type ExistingEditKind = 'theme' | 'unsupported';

export interface ExistingProjectProposal {
  project: ExistingProject;
  kind: ExistingEditKind;
  /** Entry file path relative to the project dir. */
  file: string;
  plan: ThemeEditPlan | null;
  diff: string;
  /** Hash of the file the diff was computed against — apply refuses if it changed since. */
  baseHash: string;
  spoken: string;
}

function hash(text: string): string {
  let h = 2166136261;
  for (let i = 0; i < text.length; i += 1) { h ^= text.charCodeAt(i); h = Math.imul(h, 16777619); }
  return (h >>> 0).toString(16).padStart(8, '0');
}

const THEME_CUE = /\b(?:re-?theme|re-?colou?r|re-?brand|re-?skin|palette|colou?rs?|tokens?|:root)\b/i;

export function proposeExistingProjectEdit(instruction: string, roots: string[] = projectRoots()): ExistingProjectProposal | null {
  const project = resolveExistingProject(instruction, roots);
  if (!project) return null;
  const source = readFileSync(project.entryFile, 'utf8');
  const file = relative(project.dir, project.entryFile);
  const baseHash = hash(source);
  const where = `${basename(project.dir)}/${file}`;
  const plan = THEME_CUE.test(instruction) || parseColors(instruction.replace(new RegExp(project.matchedAlias.split(/\s+/).join('[^a-z0-9]+'), 'ig'), ' ')).length
    ? planThemeEdit(source, instruction, project.matchedAlias) : null;

  if (!plan || !plan.applicable) {
    const why = plan?.reason ? ` (${plan.reason})` : '';
    return {
      project, kind: 'unsupported', file, plan, diff: '', baseHash,
      spoken: `I found ${project.name}'s existing site at ${where}. I did not build a new site. I can propose exact diffs for colour and theme changes against its real files; this edit is not one I can compute deterministically yet${why}, so nothing was changed.`,
    };
  }
  const diff = unifiedDiff(source, plan.nextSource, where);
  const tokenLines = plan.tokenChanges.map((c) => `${c.token}: ${c.from} → ${c.to} (${c.reason})`);
  const keptLines = plan.unchanged.filter((u) => /kept|on-palette/.test(u.note)).map((u) => `${u.token}: ${u.value} (${u.note})`);
  const summary = plan.tokenChanges.length || plan.ruleChanges.length
    ? `Proposed retheme of ${project.name}'s real site (${where}) — ${plan.tokenChanges.length} token change${plan.tokenChanges.length === 1 ? '' : 's'}, ${plan.ruleChanges.length} rule change${plan.ruleChanges.length === 1 ? '' : 's'}. Nothing is written until you say go ahead; a backup is taken first.`
    : `${project.name}'s real site (${where}) already matches that palette — no token changes needed. Nothing was written.`;
  const spoken = [
    summary,
    tokenLines.length ? `Token changes:\n${tokenLines.join('\n')}` : '',
    keptLines.length ? `Kept:\n${keptLines.join('\n')}` : '',
    plan.ruleChanges.length ? `Rule changes:\n${plan.ruleChanges.map((r) => `${r.selector} — ${r.reason}`).join('\n')}` : '',
    plan.warnings.length ? `Check:\n${plan.warnings.join('\n')}` : '',
    `Proposed :root:\n${plan.proposedRoot}`,
    diff ? `Diff:\n${diff}` : '',
  ].filter(Boolean).join('\n\n');
  return { project, kind: 'theme', file, plan, diff, baseHash, spoken };
}

export function projectEditBackupDir(env: NodeJS.ProcessEnv = process.env): string {
  return env.SOLOMON_PROJECT_EDIT_BACKUP_DIR ? resolve(env.SOLOMON_PROJECT_EDIT_BACKUP_DIR) : resolve(process.cwd(), 'data', 'project-edit-backups');
}

export interface ApplyResult { applied: boolean; reason?: string; backupPath?: string; file?: string }

/**
 * Write a confirmed proposal. Refuses when the file changed since the proposal was computed
 * (the operator approved a diff against THAT text), and backs the original up OUTSIDE the
 * project folder first so a deploy-by-folder never ships the backup.
 */
export function applyExistingProjectEdit(proposal: ExistingProjectProposal, env: NodeJS.ProcessEnv = process.env): ApplyResult {
  if (proposal.kind !== 'theme' || !proposal.plan || !proposal.diff) return { applied: false, reason: 'no change to apply' };
  const current = readFileSync(proposal.project.entryFile, 'utf8');
  if (hash(current) !== proposal.baseHash) return { applied: false, reason: `${proposal.file} changed since the diff was proposed — re-run the request to get a fresh diff` };
  const dir = join(projectEditBackupDir(env), proposal.project.slug);
  mkdirSync(dir, { recursive: true });
  const backupPath = join(dir, `${new Date().toISOString().replace(/[:.]/g, '-')}-${basename(proposal.file)}`);
  copyFileSync(proposal.project.entryFile, backupPath);
  writeFileSync(proposal.project.entryFile, proposal.plan.nextSource, 'utf8');
  return { applied: true, backupPath, file: proposal.project.entryFile };
}
