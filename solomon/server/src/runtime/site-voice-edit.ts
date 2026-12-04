// Voice edits WITH EXACTNESS.
//
// "make the header navy", "change the headline to 'Fresh coffee daily'", "move the
// logo left", "make the headline bigger", "hide the tagline" — each must change the
// EXACT element named and leave everything else byte-identical. The old MODIFY path
// either regenerated the whole page from the one sentence (drift) or no-op'd these.
//
// The leverage: Solomon generated this page, so its anchors are known. A style edit
// becomes one idempotent rule in an appended, labeled operator-overrides block (a
// later, equal-specificity rule wins the cascade); a text edit is a targeted
// inner-text replacement on the anchored element. Both are deterministic and
// auditable, and neither rewrites the surrounding markup.

import { parseColors } from './codegen-site-spec.js';

export type EditOp =
  | { kind: 'color'; value: string }
  | { kind: 'text'; value: string }
  | { kind: 'align'; value: 'flex-start' | 'center' | 'flex-end'; textValue: 'left' | 'center' | 'right' }
  | { kind: 'size'; factor: number; direction: 'bigger' | 'smaller' }
  | { kind: 'hide' };

export interface SiteEdit {
  targetKey: string;
  op: EditOp;
}

interface TargetDef {
  key: string;
  /** Instruction phrases that name this target, longest-first. */
  phrases: string[];
  /** A design-token override (`:root { --x: value }`) — colour targets only. */
  token?: string;
  /** A CSS selector for rule overrides. */
  selector?: string;
  /** Which property a colour edit sets on the selector. */
  colorProp?: 'background' | 'color';
  /** Anchored inner-text replacement: 3 groups (open)(inner)(close). */
  textAnchor?: RegExp;
  /** How alignment is expressed: `flex` sets justify-content on a flex container,
   * `text` sets text-align, `margin` moves a single header item (the logo) within
   * its row via auto margins. */
  align?: 'flex' | 'text' | 'margin';
  /** Base font-size expression, scaled for size edits. */
  baseFontSize?: string;
  /** Whether this element may be hidden (structural elements refuse). */
  hideable?: boolean;
  /** A substring that MUST appear in the page's HTML for this target to exist.
   * Without it the edit is refused (applied:false) rather than silently writing an
   * inert override — a page that is not this template has none of these anchors. */
  presence: string;
}

// The template's real anchors (see codegen-premium-static-site.ts). Order within
// `phrases` is longest-first; TARGETS is scanned so more specific keys win.
const PREMIUM = 'data-premium-static-site';
const TARGETS: TargetDef[] = [
  { key: 'accent', phrases: ['accent color', 'accent colour', 'primary color', 'primary colour', 'highlight color', 'highlight colour', 'accent', 'highlight'], token: '--accent', presence: PREMIUM },
  { key: 'background', phrases: ['page background', 'background color', 'background colour', 'background'], token: '--bg', presence: PREMIUM },
  { key: 'text color', phrases: ['text color', 'text colour', 'font color', 'font colour', 'body text'], token: '--ink', presence: PREMIUM },
  { key: 'headline', phrases: ['headline', 'hero heading', 'main heading', 'hero title', 'title'], selector: '.hero h1', colorProp: 'color',
    textAnchor: /(<h1\b[^>]*\bid="hero-title"[^>]*>)([\s\S]*?)(<\/h1>)/i, align: 'text', baseFontSize: 'clamp(4rem,9.5vw,9rem)', hideable: false, presence: 'id="hero-title"' },
  // Hero-scoped: the premium template uses `.eyebrow` for BOTH the hero tagline AND the contact-section
  // kicker, so an unscoped `.eyebrow` override (hide/resize/recolour) also changed unrelated contact copy.
  { key: 'tagline', phrases: ['tagline', 'eyebrow', 'kicker', 'subtitle', 'sub heading', 'subheading'], selector: '.hero .eyebrow', colorProp: 'color',
    textAnchor: /(<p class="eyebrow"[^>]*>)([\s\S]*?)(<\/p>)/i, align: 'text', baseFontSize: '.68rem', hideable: true, presence: 'class="eyebrow"' },
  // "contact button" (compound) outranks the "contact" section so it hits the CTA.
  { key: 'button', phrases: ['contact button', 'call to action', 'cta button', 'primary button', 'action button', 'button', 'cta'], selector: '.button-primary', colorProp: 'background',
    textAnchor: /(<a class="button button-primary"[^>]*>)([\s\S]*?)(<span aria-hidden="true">)/i, hideable: true, presence: 'button-primary' },
  // "header background" is a compound so it recolours the header, not the whole page.
  { key: 'header', phrases: ['navigation bar', 'header background', 'navigation', 'navbar', 'nav bar', 'top bar', 'menu bar', 'header', 'nav'], selector: '.site-header', colorProp: 'background', align: 'flex', hideable: false, presence: 'class="site-header"' },
  // The logo is `.brand` — NOT `.site-header`; scoping here keeps a logo edit from
  // recolouring/hiding the entire nav bar.
  // "move the logo left/right/centre" is a documented exact edit. `.brand` is a
  // single flex item in `.site-header`; auto margins reposition it within the header
  // row (left = default/pinned, right = pushed over, centre = centred) without
  // touching the nav. `align:'margin'` selects that layout-aware operation.
  { key: 'logo', phrases: ['logo', 'brand mark', 'brand', 'mark'], selector: '.brand', colorProp: 'color', align: 'margin', hideable: true, presence: 'class="brand"' },
  { key: 'contact', phrases: ['contact section', 'contact'], selector: '.contact', colorProp: 'background', hideable: true, presence: 'class="contact"' },
];

const HIDE_RE = /\b(?:hide|remove|delete|drop|take\s+out|get\s+rid\s+of)\b/i;
const BIGGER_RE = /\b(?:bigger|larger|large|huge|grow|increase|enlarge|scale\s+up)\b/i;
const SMALLER_RE = /\b(?:smaller|tinier|tiny|shrink|reduce|decrease|scale\s+down)\b/i;
const LEFT_RE = /\b(?:left|left[- ]aligned?|to\s+the\s+left)\b/i;
const RIGHT_RE = /\b(?:right|right[- ]aligned?|to\s+the\s+right)\b/i;
const CENTER_RE = /\b(?:cent[er]{2}ed?|cent[er]{2}|middle|centred?)\b/i;
const TEXT_LEAD_RE = /\b(?:to say|to read|say|read|to|into)\b\s+/i;

const REGION_QUALIFIER = /\b(?:hero|header|footer|nav|sidebar|section)\s+$/i;
const DOC_TITLE_QUALIFIER = /\b(?:page|browser|tab|meta|document|window|seo|site)\s+$/i;

/** Does `phrase` name `def` in `text`, accounting for qualifiers that change the
 * meaning: a region word before a global token ("hero background") is NOT the
 * page token, and "page/browser/tab title" is NOT the hero headline. */
function phraseNames(def: TargetDef, phrase: string, text: string): boolean {
  const re = new RegExp(`\\b${phrase.replace(/\s+/g, '\\s+')}\\b`, 'i');
  const m = re.exec(text);
  if (!m) return false;
  const before = text.slice(0, m.index);
  if (def.token && REGION_QUALIFIER.test(before)) return false; // "hero background" ≠ page --bg
  if (phrase === 'title' && DOC_TITLE_QUALIFIER.test(before)) return false; // page title ≠ headline
  return true;
}

function findTarget(text: string): TargetDef | null {
  let best: { def: TargetDef; phrase: string } | null = null;
  for (const def of TARGETS) {
    for (const phrase of def.phrases) {
      if (phraseNames(def, phrase, text) && (!best || phrase.length > best.phrase.length)) best = { def, phrase };
    }
  }
  return best?.def ?? null;
}

const QUOTE_RE = /["“'‘]([^"”'’]{1,120})["”'’]/;

/** A quoted replacement string, if one is present. */
function extractQuoted(instruction: string): string | null {
  const m = QUOTE_RE.exec(instruction);
  return m ? m[1].trim() : null;
}

// The next chained edit clause in a composed instruction, e.g. the "and add a case
// studies section" in "change the headline to Fresh Coffee and add a case studies
// section". An unquoted replacement stops here so the following command is not
// folded into the replacement text. Quoted replacements are handled separately and
// are never trimmed by this.
const NEXT_EDIT_CLAUSE = /\s+(?:,\s*)?\b(?:and|then|also|plus)\b\s+(?:add|adds?|make|makes?|change|changes?|set|sets?|remove|removes?|delete|deletes?|hide|hides?|move|moves?|align|centre|center|update|updates?|insert|inserts?|include|includes?|put|puts?|give|gives?|turn|turns?|shift|shifts?|rename|renames?)\b/i;

/** An unquoted replacement string — the tail after "to/say/read", bounded at the
 * next chained edit clause so a composed instruction does not swallow the following
 * command into the replacement value. */
function extractTrailing(instruction: string): string | null {
  const lead = TEXT_LEAD_RE.exec(instruction);
  if (!lead) return null;
  let tail = instruction.slice(lead.index + lead[0].length).trim().replace(/[.?!]+$/, '');
  const boundary = NEXT_EDIT_CLAUSE.exec(tail);
  if (boundary) tail = tail.slice(0, boundary.index).trim();
  return tail.length ? tail.slice(0, 120) : null;
}

// Intensity/shade qualifiers that modify a colour word without being colours
// themselves. "dark blue" must read as a colour edit, not the literal words — the
// parsed colour phrase is treated as a whole, so a lone modifier alongside a colour
// still counts as colour-only.
const COLOR_MODIFIERS = new Set([
  'dark', 'darker', 'light', 'lighter', 'bright', 'brighter', 'pale', 'deep',
  'muted', 'soft', 'vivid', 'dull', 'rich', 'warm', 'cool', 'neon', 'pastel',
  'medium', 'very',
]);

/** True when a string is nothing but colour words/hex plus optional shade
 * modifiers ("navy", "dark blue", "very deep red") — used to read "change the
 * headline to dark blue" as a colour, not as literal replacement text. */
function isColorOnly(s: string): boolean {
  if (parseColors(s).length === 0) return false;
  return s.replace(/[^a-z0-9#\s]/gi, '').trim().split(/\s+/)
    .every((w) => !w || parseColors(w).length > 0 || COLOR_MODIFIERS.has(w.toLowerCase()));
}

/** Scale every rem/px/vw/em number in a size expression by `factor` (2 dp). */
function scaleFontSize(expr: string, factor: number): string {
  return expr.replace(/(\d*\.?\d+)(rem|px|vw|em)/gi, (_m, n: string, unit: string) =>
    `${Math.round(parseFloat(n) * factor * 100) / 100}${unit}`);
}

/**
 * Parse a spoken instruction into ONE targeted edit, or null if it names no known
 * target / no supported operation. Deterministic and side-effect free.
 */
export function parseSiteEdit(instruction: string): SiteEdit | null {
  const text = String(instruction ?? '');
  const quoted = extractQuoted(text);
  // BOTH target and op detection run on the text with any quoted region blanked out.
  // A word like "middle" or "blue" INSIDE a quoted replacement never triggers
  // align/colour, and — critically — the NAME of another editable target inside the
  // replacement ("change the button to 'Read the headline'") cannot steal target
  // selection from the element actually being edited. Colour parsing below still
  // reads the FULL text, so a quoted colour on a non-text target still applies.
  const scan = quoted ? text.replace(QUOTE_RE, ' ') : text;
  const target = findTarget(scan);
  if (!target) return null;

  // HIDE wins — an explicit "hide X" is unambiguous.
  if (HIDE_RE.test(scan)) {
    return target.hideable ? { targetKey: target.key, op: { kind: 'hide' } } : null;
  }

  // A QUOTED string on a text-bearing target is an explicit, literal text edit —
  // it beats align/size, so "set the headline to 'Meet in the middle'" is not
  // mistaken for a centre command.
  if (quoted && target.textAnchor) {
    return { targetKey: target.key, op: { kind: 'text', value: quoted } };
  }

  // SIZE.
  if ((BIGGER_RE.test(scan) || SMALLER_RE.test(scan)) && target.baseFontSize) {
    const bigger = BIGGER_RE.test(scan);
    return { targetKey: target.key, op: { kind: 'size', factor: bigger ? 1.18 : 0.84, direction: bigger ? 'bigger' : 'smaller' } };
  }

  // ALIGN (needs a "move/align/center" cue, not just the bare word "left" in copy).
  const alignCue = /\b(?:move|align|centre|center|shift|push|pull|position)\b/i.test(scan) || CENTER_RE.test(scan);
  if (alignCue && target.align) {
    if (CENTER_RE.test(scan)) return { targetKey: target.key, op: { kind: 'align', value: 'center', textValue: 'center' } };
    if (LEFT_RE.test(scan)) return { targetKey: target.key, op: { kind: 'align', value: 'flex-start', textValue: 'left' } };
    if (RIGHT_RE.test(scan)) return { targetKey: target.key, op: { kind: 'align', value: 'flex-end', textValue: 'right' } };
  }

  // UNQUOTED trailing text ("change the headline to Fresh Coffee") — but a value
  // that is only a colour is a colour edit, not the literal word.
  const trailing = target.textAnchor ? extractTrailing(scan) : null;
  if (trailing && !isColorOnly(trailing)) {
    return { targetKey: target.key, op: { kind: 'text', value: trailing } };
  }

  // COLOR — parsed from the FULL text, so a quoted colour on a non-text target
  // ("change the accent to 'blue'") still applies.
  const colors = parseColors(text);
  if (colors.length > 0 && (target.token || (target.selector && target.colorProp))) {
    return { targetKey: target.key, op: { kind: 'color', value: pickDestinationColor(text, colors) } };
  }

  return null;
}

/**
 * For a from→to instruction ("change the header from red to blue"), the DESTINATION is the colour
 * after `to`/`into` — not parseColors' first result (it returns normalised values in name-length order,
 * so the longer source name can come first). Re-parse the substring after the last `to`/`into` and take
 * its first colour; fall back to the first parsed colour when there is no such delimiter (single-colour
 * edits like "make the header navy").
 */
function pickDestinationColor(text: string, colors: string[]): string {
  if (colors.length <= 1) return colors[0]!;
  const delimiter = /\b(?:to|into)\b/gi;
  let lastDelimiterEnd = -1;
  let m: RegExpExecArray | null;
  while ((m = delimiter.exec(text))) lastDelimiterEnd = m.index + m[0].length;
  if (lastDelimiterEnd >= 0) {
    const afterColors = parseColors(text.slice(lastDelimiterEnd));
    if (afterColors.length > 0) return afterColors[0]!;
  }
  return colors[0]!;
}

/** True when the instruction is an exact targeted edit this engine can apply. */
export function recognizeSiteEdit(instruction: string): boolean {
  return parseSiteEdit(instruction) !== null;
}

// A question or a musing that happens to name an anchor ("should the headline be
// bigger?", "is the header navy", "the tagline could be smaller") must NOT be
// treated as a command — a live edit self-applies, so an opinion would mutate the
// site unbidden. These reject the interrogative/subjunctive shapes; a bare
// imperative ("make the header navy", "change the headline to X") passes.
const QUESTION_LEAD = /^(?:hey\s+solomon[,\s]+)?(?:what|why|how|when|where|who|which|is|are|was|were|do|does|did|can|could|would|should|shall|may|might|will|won'?t|maybe|perhaps|i\s+wonder|wondering|let'?s\s+see)\b/i;
const SUBJUNCTIVE = /\b(?:should|could|would|might|ought\s+to|maybe|perhaps)\s+(?:be|it|the|we|i|you|look|become)\b/i;
// A NEGATED command is the operator telling Solomon NOT to act — "don't make the
// headline bigger", "do not delete the tagline". Without this it would parse as the
// positive edit and self-apply the very thing the operator forbade. Checked with the
// quoted region blanked so a legitimate quoted replacement ("set the headline to
// 'Do not enter'") is not mistaken for a negation.
const NEGATED_COMMAND = /\b(?:do\s+not|don'?t|does\s+not|doesn'?t|never|no\s+need\s+to|rather\s+not|not\s+to)\b/i;

/**
 * True only for an IMPERATIVE targeted edit — a command, not a question, a musing,
 * or a NEGATED instruction. This is the gate for self-applying a live edit: it must
 * be something the operator told Solomon to do, not something they wondered aloud or
 * explicitly told it not to do.
 */
export function isImperativeSiteEdit(instruction: string): boolean {
  const text = String(instruction ?? '').trim();
  if (!text || text.endsWith('?')) return false;
  if (QUESTION_LEAD.test(text) || SUBJUNCTIVE.test(text)) return false;
  if (NEGATED_COMMAND.test(text.replace(QUOTE_RE, ' '))) return false;
  return recognizeSiteEdit(text);
}

// ── Applying an edit ─────────────────────────────────────────────────────────

const OVERRIDES_START = '/* solomon-operator-overrides:start */';
const OVERRIDES_END = '/* solomon-operator-overrides:end */';

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c] ?? c));
}

/** Parse the overrides block into selector → (prop → value), preserving order. */
function readOverrides(css: string): Map<string, Map<string, string>> {
  const map = new Map<string, Map<string, string>>();
  const start = css.indexOf(OVERRIDES_START);
  const end = css.indexOf(OVERRIDES_END);
  if (start === -1 || end === -1 || end < start) return map;
  const block = css.slice(start + OVERRIDES_START.length, end);
  const ruleRe = /([^{}]+)\{([^{}]*)\}/g;
  let m: RegExpExecArray | null;
  while ((m = ruleRe.exec(block))) {
    const selector = m[1].trim();
    const decls = map.get(selector) ?? new Map<string, string>();
    for (const decl of m[2].split(';')) {
      const i = decl.indexOf(':');
      if (i === -1) continue;
      const prop = decl.slice(0, i).trim();
      const value = decl.slice(i + 1).trim();
      if (prop && value) decls.set(prop, value);
    }
    map.set(selector, decls);
  }
  return map;
}

function writeOverrides(css: string, map: Map<string, Map<string, string>>): string {
  const rules = [...map.entries()]
    .filter(([, decls]) => decls.size > 0)
    .map(([selector, decls]) => `${selector}{${[...decls.entries()].map(([p, v]) => `${p}:${v}`).join(';')}}`)
    .join('\n');
  const block = `${OVERRIDES_START}\n${rules}\n${OVERRIDES_END}`;
  const start = css.indexOf(OVERRIDES_START);
  const end = css.indexOf(OVERRIDES_END);
  if (start !== -1 && end !== -1 && end >= start) {
    return css.slice(0, start) + block + css.slice(end + OVERRIDES_END.length);
  }
  // First edit: append additively without touching a single prior byte, so the
  // "css identical outside the overrides block" invariant holds to the byte.
  return `${css}${css.endsWith('\n') ? '' : '\n'}\n${block}\n`;
}

/** Set one declaration on one selector in the overrides block (idempotent). */
function upsertRule(css: string, selector: string, prop: string, value: string): string {
  const map = readOverrides(css);
  const decls = map.get(selector) ?? new Map<string, string>();
  decls.set(prop, value);
  map.set(selector, decls);
  return writeOverrides(css, map);
}

export interface EditResult {
  html: string;
  css: string;
  applied: boolean;
  summary: string;
  reason?: string;
}

/**
 * Apply a parsed edit to the page's html + css. Style edits touch only the appended
 * overrides block; text edits touch only the anchored element. The rest is
 * byte-identical.
 */
export function applySiteEdit(html: string, css: string, edit: SiteEdit): EditResult {
  const target = TARGETS.find((t) => t.key === edit.targetKey);
  if (!target) return { html, css, applied: false, summary: '', reason: `unknown target ${edit.targetKey}` };
  // The target must actually exist on THIS page. Without this, a style edit against
  // a page that is not our template would write an inert override for a selector
  // that isn't there and report success — the drift the engine exists to prevent.
  if (!html.includes(target.presence)) {
    return { html, css, applied: false, summary: '', reason: `no ${target.key} on this page` };
  }
  const op = edit.op;

  if (op.kind === 'text') {
    if (!target.textAnchor) return { html, css, applied: false, summary: '', reason: `${target.key} has no editable text` };
    if (!target.textAnchor.test(html)) return { html, css, applied: false, summary: '', reason: `could not locate the ${target.key} element` };
    const nextHtml = html.replace(target.textAnchor, (_m, open: string, _inner: string, close: string) => `${open}${escapeHtml(op.value)}${close}`);
    return { html: nextHtml, css, applied: true, summary: `${target.key} text → "${op.value}"` };
  }

  if (op.kind === 'color') {
    if (target.token) return { html, css: upsertRule(css, ':root', target.token, op.value), applied: true, summary: `${target.key} → ${op.value}` };
    if (target.selector && target.colorProp) return { html, css: upsertRule(css, target.selector, target.colorProp, op.value), applied: true, summary: `${target.key} ${target.colorProp} → ${op.value}` };
    return { html, css, applied: false, summary: '', reason: `${target.key} cannot take a colour` };
  }

  if (op.kind === 'align') {
    if (target.align === 'flex' && target.selector) return { html, css: upsertRule(css, target.selector, 'justify-content', op.value), applied: true, summary: `${target.key} → ${op.textValue}` };
    if (target.align === 'text' && target.selector) return { html, css: upsertRule(css, target.selector, 'text-align', op.textValue), applied: true, summary: `${target.key} → ${op.textValue}` };
    // A single header item is repositioned with auto margins: left pins it (default),
    // right pushes it to the far edge, centre centres it — the nav stays put.
    if (target.align === 'margin' && target.selector) {
      const margin = op.textValue === 'right' ? '0 0 0 auto' : op.textValue === 'center' ? '0 auto' : '0 auto 0 0';
      return { html, css: upsertRule(css, target.selector, 'margin', margin), applied: true, summary: `${target.key} → ${op.textValue}` };
    }
    return { html, css, applied: false, summary: '', reason: `${target.key} cannot be aligned` };
  }

  if (op.kind === 'size') {
    if (!target.baseFontSize || !target.selector) return { html, css, applied: false, summary: '', reason: `${target.key} size is not adjustable` };
    return { html, css: upsertRule(css, target.selector, 'font-size', scaleFontSize(target.baseFontSize, op.factor)), applied: true, summary: `${target.key} → ${op.direction}` };
  }

  // hide
  if (!target.hideable || !target.selector) return { html, css, applied: false, summary: '', reason: `${target.key} cannot be hidden` };
  return { html, css: upsertRule(css, target.selector, 'display', 'none'), applied: true, summary: `${target.key} hidden` };
}

/** Parse + apply in one step. `applied:false` means the instruction was not a
 * recognized targeted edit (the caller falls back to its prior behavior). */
export function editSite(html: string, css: string, instruction: string): EditResult {
  const edit = parseSiteEdit(instruction);
  if (!edit) return { html, css, applied: false, summary: '', reason: 'not a recognized targeted edit' };
  return applySiteEdit(html, css, edit);
}
