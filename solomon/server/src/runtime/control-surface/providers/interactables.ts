// INTERACTABLES — label-first element naming and element refs for the governed browser provider.
//
// When a click/fill by exact role + accessible name does not resolve, the provider runs ONE read-only
// pass over the page (INTERACTABLES_EXPR) that lists every visible control with a name taken, in order,
// from aria-labelledby, aria-label, its <label for>/wrapping <label>, a button caption or image alt, its
// visible text, title, then placeholder / name / id — never from a field's typed value. Each control gets
// a positional ref ('e1', 'e2', …). Nothing is written to the page: no data-* stamping, no attribute or
// style change; a ref is re-resolved by re-running the same pass, and an action through a ref is refused
// unless that element's name still matches the name the caller (and the EffectModel) saw.
//
// resolveInteractable() is the pure decision: a UNIQUE match only. Several equally-named controls are
// AMBIGUOUS (the caller asks which one; nothing is guessed); none is MISSING (the nearest names are offered).
// Password, card and one-time-code fields are flagged `sensitive`; their values are never read.
//
// Portions adapted from auto-browser, Copyright (c) 2026 JAI Studios, MIT License
// (controller/app/browser_scripts.py: _ELEMENT_NAMING_JS, INTERACTABLES_SCRIPT).

export interface Interactable {
  ref: string;
  role: string;
  name: string;
  tag: string;
  inputType: string | null;
  autocomplete: string | null;
  sensitive: boolean;
  /** Only for non-sensitive fields. */
  value: string | null;
  disabled: boolean;
  /** checked / pressed / selected / expanded, as a string, when the control has one. */
  state: string | null;
}

export interface InteractablesPass { items: Interactable[]; focusedRef: string | null }

/** Roles a fill may target. */
export const FILL_ROLES: ReadonlySet<string> = new Set(['textbox', 'searchbox', 'combobox', 'spinbutton']);

/** Field-name words that mark a credential / card / one-time-code field (mirrors browser-provider's rule). */
export const SENSITIVE_NAME_RX = /\b(pass(word|code|phrase)?|pin|otp|one[- ]?time|verification code|2fa|security code|cvv|cvc|card number|credit card|expir(y|ation))\b/i;

/** type=password, autocomplete cc-* / one-time-code / current-password / new-password, or a credential-like name. */
export function isSensitiveField(f: { inputType?: string | null; autocomplete?: string | null; name?: string | null }): boolean {
  const type = String(f.inputType ?? '').toLowerCase();
  const ac = String(f.autocomplete ?? '').toLowerCase();
  if (type === 'password') return true;
  if (/(^|\s)cc-/.test(ac) || /one-time-code|current-password|new-password/.test(ac)) return true;
  return SENSITIVE_NAME_RX.test(String(f.name ?? ''));
}

/** Case-, space- and decoration-insensitive name ("Email *", "email:" and "Email" are the same name). */
export function normalizeName(value: unknown): string {
  return String(value ?? '').normalize('NFKC').toLowerCase().replace(/[“”"‘’]/g, '').replace(/\s+/g, ' ').trim().replace(/[\s:*]+$/g, '').replace(/^[\s*]+/, '').trim();
}

export type Resolution =
  | { kind: 'unique'; item: Interactable }
  | { kind: 'ambiguous'; candidates: Interactable[] }
  | { kind: 'missing'; nearest: Interactable[] }
  | { kind: 'mismatch'; item: Interactable };

function roleFits(item: Interactable, role: string | null | undefined, mode: 'click' | 'fill' | 'any'): boolean {
  const want = String(role ?? '').toLowerCase().trim();
  if (mode === 'fill') return FILL_ROLES.has(item.role) && (!want || want === 'textbox' || item.role === want);
  return !want || item.role === want;
}

function nearestNames(items: Interactable[], name: string): Interactable[] {
  const want = normalizeName(name);
  if (!want) return [];
  const wantWords = want.split(' ').filter((w) => w.length > 1);
  return items
    .map((it) => {
      const n = normalizeName(it.name);
      const score = !n ? 0 : n.includes(want) || want.includes(n) ? 2 : n.split(' ').some((w) => wantWords.includes(w)) ? 1 : 0;
      return { it, score };
    })
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, 5)
    .map((x) => x.it);
}

/** Resolve one control: by ref (its name must still match `name`) or by role + name. UNIQUE only. */
export function resolveInteractable(items: readonly Interactable[], query: { ref?: string | null; role?: string | null; name?: string | null }, mode: 'click' | 'fill' | 'any' = 'any'): Resolution {
  const list = [...items];
  const name = String(query.name ?? '');
  if (query.ref) {
    const item = list.find((it) => it.ref === query.ref);
    if (!item) return { kind: 'missing', nearest: nearestNames(list, name) };
    if (name && normalizeName(item.name) !== normalizeName(name)) return { kind: 'mismatch', item };
    if (!roleFits(item, mode === 'fill' ? null : query.role, mode)) return { kind: 'mismatch', item };
    return { kind: 'unique', item };
  }
  const want = normalizeName(name);
  if (!want) return { kind: 'missing', nearest: [] };
  const pool = list.filter((it) => roleFits(it, query.role, mode));
  const exact = pool.filter((it) => normalizeName(it.name) === want);
  if (exact.length === 1) return { kind: 'unique', item: exact[0]! };
  if (exact.length > 1) return { kind: 'ambiguous', candidates: exact.slice(0, 8) };
  return { kind: 'missing', nearest: nearestNames(pool.length ? pool : list, name) };
}

/** A compact, bounded listing of the refs for the planner ("[e3] textbox "Subject" = "Lunch?""). Untrusted text. */
export function formatInteractables(items: readonly Interactable[], maxChars = 1200): string {
  const lines: string[] = [];
  let used = 0;
  for (const it of items) {
    const value = it.sensitive ? ' (protected)' : it.value ? ` = "${it.value.slice(0, 60)}"` : '';
    const state = it.state ? ` [${it.state}]` : '';
    const line = `[${it.ref}] ${it.role} "${it.name.slice(0, 80)}"${value}${state}${it.disabled ? ' (disabled)' : ''}`;
    if (used + line.length + 1 > maxChars) break;
    lines.push(line); used += line.length + 1;
  }
  return lines.join('\n');
}

// ── The in-page pass (a plain JS string: evaluated as-is, never transpiled, never mutates the page) ──────
const PAGE_FN = String.raw`(opts) => {
  function abClean(value) { return String(value || '').replace(/\s+/g, ' ').trim(); }
  function abLabelText(label) {
    const clone = label.cloneNode(true);
    clone.querySelectorAll('input, select, textarea, button').forEach((node) => node.remove());
    return abClean(clone.textContent);
  }
  function abName(el) {
    const tag = el.tagName.toLowerCase();
    const type = (el.getAttribute('type') || '').toLowerCase();
    const labelledBy = (el.getAttribute('aria-labelledby') || '').split(/\s+/).filter(Boolean)
      .map((id) => document.getElementById(id)).filter(Boolean)
      .map((node) => abClean(node.innerText || node.textContent)).filter(Boolean).join(' ');
    if (labelledBy) return labelledBy;
    const aria = abClean(el.getAttribute('aria-label'));
    if (aria) return aria;
    if (el.labels && el.labels.length) {
      const fromLabels = Array.from(el.labels).map(abLabelText).filter(Boolean).join(' ');
      if (fromLabels) return fromLabels;
    }
    if (tag === 'input' && ['button', 'submit', 'reset'].includes(type)) {
      const caption = abClean(el.value);
      if (caption) return caption;
    }
    if (tag === 'img' || (tag === 'input' && type === 'image')) {
      const alt = abClean(el.getAttribute('alt'));
      if (alt) return alt;
    }
    const explicitRole = abClean(el.getAttribute('role')).split(' ')[0];
    const isField = tag === 'input' || tag === 'textarea' || tag === 'select' || el.isContentEditable
      || ['textbox', 'searchbox', 'combobox', 'spinbutton', 'slider'].includes(explicitRole);
    if (!isField) {
      const text = abClean(el.innerText);
      if (text) return text;
      const image = el.querySelector ? el.querySelector('img[alt]') : null;
      const alt = image ? abClean(image.getAttribute('alt')) : '';
      if (alt) return alt;
    }
    return abClean(el.getAttribute('title') || el.getAttribute('placeholder') || el.getAttribute('name') || el.id || '');
  }
  function abRole(el) {
    const explicit = abClean(el.getAttribute('role')).split(' ')[0];
    if (explicit) return explicit;
    const tag = el.tagName.toLowerCase();
    const type = (el.getAttribute('type') || 'text').toLowerCase();
    if (tag === 'a') return el.hasAttribute('href') ? 'link' : 'generic';
    if (tag === 'button' || tag === 'summary') return 'button';
    if (tag === 'textarea') return 'textbox';
    if (tag === 'select') return el.multiple || el.size > 1 ? 'listbox' : 'combobox';
    if (tag === 'input') {
      if (['button', 'submit', 'reset', 'image'].includes(type)) return 'button';
      if (type === 'checkbox') return 'checkbox';
      if (type === 'radio') return 'radio';
      if (type === 'range') return 'slider';
      if (type === 'number') return 'spinbutton';
      if (type === 'search') return 'searchbox';
      if (type === 'file') return 'file';
      return 'textbox';
    }
    if (el.isContentEditable) return 'textbox';
    return tag;
  }
  function abState(el) {
    const aria = el.getAttribute('aria-checked') || el.getAttribute('aria-pressed') || el.getAttribute('aria-selected') || el.getAttribute('aria-expanded');
    if (aria) return aria;
    const type = (el.getAttribute('type') || '').toLowerCase();
    if (el.tagName.toLowerCase() === 'input' && (type === 'checkbox' || type === 'radio')) return el.checked ? 'checked' : 'unchecked';
    return null;
  }
  function isVisible(el) {
    const rect = el.getBoundingClientRect();
    const style = window.getComputedStyle(el);
    return rect.width > 0 && rect.height > 0 && style.visibility !== 'hidden' && style.display !== 'none';
  }
  function sensitive(el, name) {
    const type = (el.getAttribute('type') || '').toLowerCase();
    const ac = (el.getAttribute('autocomplete') || '').toLowerCase();
    if (type === 'password') return true;
    if (/(^|\s)cc-/.test(ac) || /one-time-code|current-password|new-password/.test(ac)) return true;
    return /\b(pass(word|code|phrase)?|pin|otp|one[- ]?time|verification code|2fa|security code|cvv|cvc|card number|credit card|expir(y|ation))\b/i.test(name);
  }
  const selector = ['a', 'button', 'input', 'textarea', 'select', 'summary', '[role="button"]', '[role="link"]', '[role="textbox"]',
    '[role="searchbox"]', '[role="combobox"]', '[role="checkbox"]', '[role="radio"]', '[role="switch"]', '[role="tab"]', '[role="menuitem"]',
    '[role="option"]', '[role="slider"]', '[contenteditable="true"]', '[tabindex]'].join(',');
  const limit = Math.max(1, Math.min(Number(opts && opts.limit) || 200, 400));
  const els = [];
  for (const el of document.querySelectorAll(selector)) {
    if (el.tagName.toLowerCase() === 'input' && (el.getAttribute('type') || '').toLowerCase() === 'hidden') continue;
    if (!isVisible(el) || el.closest('[aria-hidden="true"]')) continue;
    els.push(el);
    if (els.length >= limit) break;
  }
  if (opts && typeof opts.pick === 'number') return els[opts.pick] || null;
  const items = els.map((el, i) => {
    const name = abName(el).slice(0, 160);
    const role = abRole(el);
    const isSensitive = sensitive(el, name);
    const tag = el.tagName.toLowerCase();
    const isField = tag === 'input' || tag === 'textarea' || tag === 'select' || el.isContentEditable;
    let value = null;
    if (!isSensitive && isField) value = String(el.isContentEditable ? (el.innerText || '') : (el.value == null ? '' : el.value)).slice(0, 200);
    return {
      ref: 'e' + (i + 1), role, name, tag,
      inputType: el.getAttribute('type'), autocomplete: el.getAttribute('autocomplete'),
      sensitive: isSensitive, value, disabled: Boolean(el.disabled || el.getAttribute('aria-disabled') === 'true'), state: abState(el),
    };
  });
  const focusedIndex = els.indexOf(document.activeElement);
  return { items, focusedRef: focusedIndex >= 0 ? 'e' + (focusedIndex + 1) : null };
}`;

/** Expression for page.evaluate(): the interactables pass (read-only). */
export function interactablesExpression(limit = 200): string { return `(${PAGE_FN})(${JSON.stringify({ limit })})`; }

/** Expression for page.evaluateHandle(): the element behind ref 'eN' from the SAME pass, or null. */
export function elementByRefExpression(ref: string, limit = 200): string | null {
  const m = /^e(\d{1,4})$/.exec(String(ref ?? ''));
  if (!m) return null;
  return `(${PAGE_FN})(${JSON.stringify({ limit, pick: Number(m[1]) - 1 })})`;
}

/** Coerce whatever the page returned into a well-formed pass (the page is untrusted). */
export function coercePass(raw: unknown): InteractablesPass {
  const r = (raw && typeof raw === 'object' ? raw : {}) as { items?: unknown; focusedRef?: unknown };
  const items = Array.isArray(r.items) ? r.items : [];
  const out: Interactable[] = [];
  for (const x of items.slice(0, 400)) {
    if (!x || typeof x !== 'object') continue;
    const o = x as Record<string, unknown>;
    const str = (v: unknown, n: number) => (typeof v === 'string' ? v.slice(0, n) : null);
    const name = str(o.name, 160) ?? '';
    const inputType = str(o.inputType, 40);
    const autocomplete = str(o.autocomplete, 80);
    const sensitive = o.sensitive === true || isSensitiveField({ inputType, autocomplete, name });
    out.push({
      ref: str(o.ref, 12) ?? '', role: str(o.role, 40) ?? 'generic', name, tag: str(o.tag, 20) ?? '',
      inputType, autocomplete, sensitive, value: sensitive ? null : str(o.value, 200), disabled: o.disabled === true, state: str(o.state, 20),
    });
  }
  return { items: out.filter((it) => /^e\d+$/.test(it.ref)), focusedRef: typeof r.focusedRef === 'string' ? r.focusedRef : null };
}
