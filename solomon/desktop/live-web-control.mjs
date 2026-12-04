// LIVE-WEB CONTROL — the desktop shell's half of the governed "live-web" tool provider.
// Runs in the Electron MAIN process only. Pure enough to test in plain Node with a fake webContents.
//
// What it does: on a request from Solomon's OWN backend it reads or acts INSIDE the live web view that is
// currently on screen (the operator's CRM, Gmail, …) through that view's Chrome DevTools Protocol session
// (`view.webContents.debugger`), attached on demand and detached after every operation.
//   status    is a live view open/visible, which service, which host (no CDP)
//   snapshot  the accessibility tree as interactables: role, accessible (label-derived) name, where the name
//             came from, the value of non-sensitive fields, state, and a ref (the CDP backendNodeId)
//   click     ref | role+name → scroll into view, hit-test the centre (refuses a covered control), mouse click
//   fill      ref | role+name, text → focus, select the field's current text, Input.insertText
//   scroll    up | down (mouse wheel at the viewport centre) | ref (scroll it into view)
//   press     one whitelisted key
// Every act returns the page signals captured before and after it; the BACKEND decides whether the action
// took effect (server/src/runtime/control-surface/providers/action-verification.ts). Approval, the effect
// model and the audit trail all live in the backend (ToolGate → live-web provider); this side is the
// boundary that can never be argued with:
//   - only the ACTIVE live view, only while it is attached on screen and the window is visible; never the
//     Solomon shell window's own webContents;
//   - only an https page inside that service's allowlist (liveWebUrlAllowed); a key-handoff page is
//     off-limits entirely (not even a snapshot);
//   - a password / credit-card / one-time-code field is never read (no value) and never filled or clicked;
//   - element identity is the CDP backendNodeId: the page DOM is never mutated (no data-* stamping);
//   - a target is acted on only when it resolves UNIQUELY; several equal names → AMBIGUOUS (ask), a ref whose
//     element no longer carries the given name → NAME_MISMATCH.
// Transport: createLiveWebControlShell() listens to the backend's loopback-only, per-launch-token SSE stream
// (/api/live-web-control/shell/requests) and posts each result back. It refuses a non-loopback backend URL and
// any stream that cannot prove (HMAC of a fresh challenge with the per-launch token) it is our own backend.
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

export const LIVE_WEB_CONTROL_OPS = Object.freeze(['status', 'snapshot', 'click', 'fill', 'scroll', 'press']);
export const LIVE_WEB_ALLOWED_KEYS = Object.freeze(['Enter', 'Tab', 'Escape', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'PageUp', 'PageDown', 'Home', 'End', 'Backspace', 'Space']);
export const LIVE_WEB_INTERACTIVE_ROLES = Object.freeze(['button', 'link', 'textbox', 'searchbox', 'combobox', 'checkbox', 'radio', 'switch', 'tab', 'menuitem',
  'menuitemcheckbox', 'menuitemradio', 'option', 'slider', 'spinbutton', 'listbox', 'treeitem', 'textField', 'TextField', 'searchBox', 'ComboBox', 'PopUpButton', 'popUpButton']);
const FILL_ROLES = new Set(['textbox', 'searchbox', 'combobox', 'spinbutton']);
const ROLE_ALIASES = { textField: 'textbox', TextField: 'textbox', searchBox: 'searchbox', ComboBox: 'combobox', PopUpButton: 'combobox', popUpButton: 'combobox' };
const MAX_ITEMS = 200;
const MAX_TEXT = 2000;
export const SHELL_TOKEN_HEADER = 'x-solomon-live-web-token';
export const SHELL_CHALLENGE_HEADER = 'x-solomon-live-web-challenge';
export const SHELL_PROOF_HEADER = 'x-solomon-live-web-proof';
export const REQUESTS_PATH = '/api/live-web-control/shell/requests';
export const RESULT_PATH = '/api/live-web-control/shell/result';

// Mirrors server/src/runtime/control-surface/providers/browser/browser-provider.ts SENSITIVE_FIELD_RX.
export const SENSITIVE_NAME_RX = /\b(pass(word|code|phrase)?|pin|otp|one[- ]?time|verification code|2fa|security code|cvv|cvc|card number|credit card|expir(y|ation))\b/i;

/** type=password, autocomplete cc-* / one-time-code / current-password / new-password, or a credential-like name. */
export function isSensitiveField({ inputType, autocomplete, name } = {}) {
  const type = String(inputType ?? '').toLowerCase();
  const ac = String(autocomplete ?? '').toLowerCase();
  if (type === 'password') return true;
  if (/(^|\s)cc-/.test(ac) || /one-time-code|current-password|new-password/.test(ac)) return true;
  return SENSITIVE_NAME_RX.test(String(name ?? ''));
}

export function normalizeName(value) {
  return String(value ?? '').normalize('NFKC').toLowerCase().replace(/[“”"‘’]/g, '').replace(/\s+/g, ' ').trim().replace(/[\s:*]+$/g, '').replace(/^[\s*]+/, '').trim();
}

function attrMap(list) {
  const out = {};
  if (Array.isArray(list)) for (let i = 0; i + 1 < list.length; i += 2) out[String(list[i]).toLowerCase()] = String(list[i + 1]);
  return out;
}
const axValue = (v) => (v && typeof v === 'object' && 'value' in v ? v.value : undefined);
function axProps(node) {
  const out = {};
  for (const p of Array.isArray(node?.properties) ? node.properties : []) out[String(p?.name)] = axValue(p?.value);
  return out;
}
/** Where an accessible name came from (label, aria-label, placeholder, contents, title …), when CDP says. */
function nameSource(name) {
  const sources = Array.isArray(name?.sources) ? name.sources : [];
  for (const s of sources) {
    if (s?.superseded || !s?.value || axValue(s.value) === undefined || axValue(s.value) === '') continue;
    if (s.type === 'relatedElement' && (s.nativeSource === 'label' || s.nativeSource === 'labelfor' || s.nativeSource === 'labelwrapped')) return 'label';
    if (s.type === 'relatedElement' && s.attribute === 'aria-labelledby') return 'aria-labelledby';
    if (s.type === 'attribute') return String(s.attribute || 'attribute');
    if (s.type === 'placeholder') return 'placeholder';
    if (s.type === 'contents') return 'contents';
    if (s.type) return String(s.type);
  }
  return null;
}
function textHash(text) {
  let h = 0x811c9dc5;
  const s = String(text ?? '');
  for (let i = 0; i < s.length; i += 1) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
  return h.toString(16).padStart(8, '0') + ':' + s.length;
}

/**
 * Accessibility tree (+ each control's DOM attributes) → interactables. Pure.
 * @param {Array<object>} axNodes          Accessibility.getFullAXTree().nodes
 * @param {Map<number, {nodeName?: string, attributes?: string[]}>} domByBackendId  DOM.describeNode results
 */
export function summarizeAxTree(axNodes, domByBackendId = new Map()) {
  const nodes = Array.isArray(axNodes) ? axNodes : [];
  const items = [];
  const headings = [];
  const text = [];
  let focusedRef = null;
  for (const node of nodes) {
    if (!node || node.ignored) continue;
    const rawRole = String(axValue(node.role) ?? '');
    const props = axProps(node);
    const name = String(axValue(node.name) ?? '').replace(/\s+/g, ' ').trim();
    if (rawRole === 'StaticText' && name) text.push(name);
    if (rawRole === 'heading' && name && headings.length < 20) headings.push(name.slice(0, 120));
    const editable = typeof props.editable === 'string' && props.editable !== '' && props.focusable === true;
    const role = ROLE_ALIASES[rawRole] ?? (LIVE_WEB_INTERACTIVE_ROLES.includes(rawRole) ? rawRole : editable ? 'textbox' : null);
    const backendNodeId = Number(node.backendDOMNodeId);
    if (!role || !Number.isInteger(backendNodeId) || backendNodeId <= 0) continue;
    if (items.length >= MAX_ITEMS) continue;
    const dom = domByBackendId.get(backendNodeId) ?? {};
    const attrs = attrMap(dom.attributes);
    const tag = String(dom.nodeName ?? '').toLowerCase();
    if (tag === 'input' && String(attrs.type ?? '').toLowerCase() === 'hidden') continue;
    // Label-first: Chromium's accessible name already follows aria-labelledby > aria-label > <label for> /
    // wrapping <label> > title > placeholder. When it is empty, fall back to the attributes (never the value).
    let finalName = name;
    let from = name ? nameSource(node.name) : null;
    if (!finalName) {
      for (const key of ['aria-label', 'placeholder', 'title', 'name', 'id']) {
        const v = String(attrs[key] ?? '').replace(/\s+/g, ' ').trim();
        if (v) { finalName = v; from = key; break; }
      }
    }
    const inputType = attrs.type ?? null;
    const autocomplete = attrs.autocomplete ?? null;
    const sensitive = isSensitiveField({ inputType, autocomplete, name: finalName })
      || isSensitiveField({ name: `${attrs.name ?? ''} ${attrs.id ?? ''} ${attrs.placeholder ?? ''}`.replace(/[_-]+/g, ' ') });
    const isField = FILL_ROLES.has(role);
    const rawValue = axValue(node.value);
    const value = !sensitive && isField && rawValue != null ? String(rawValue).slice(0, 200) : null;
    let state = null;
    for (const k of ['checked', 'pressed', 'selected', 'expanded']) if (props[k] !== undefined && props[k] !== '') { state = `${k}:${String(props[k])}`; break; }
    const ref = `n${backendNodeId}`;
    if (props.focused === true) focusedRef = ref;
    items.push({
      ref, backendNodeId, role, name: finalName.slice(0, 160), nameFrom: from, tag, inputType, autocomplete, sensitive, value,
      disabled: props.disabled === true, readonly: props.readonly === true, state,
    });
  }
  return { items, headings, focusedRef, textHash: textHash(text.join('\n')), count: items.length };
}

function nearest(items, name) {
  const want = normalizeName(name);
  if (!want) return [];
  const words = want.split(' ').filter((w) => w.length > 1);
  return items.map((it) => {
    const n = normalizeName(it.name);
    const score = !n ? 0 : n.includes(want) || want.includes(n) ? 2 : n.split(' ').some((w) => words.includes(w)) ? 1 : 0;
    return { it, score };
  }).filter((x) => x.score > 0).sort((a, b) => b.score - a.score).slice(0, 5).map((x) => x.it);
}

/** Unique resolution only: { kind: 'unique'|'ambiguous'|'missing'|'mismatch' }. Pure. */
export function resolveTarget(items, query = {}, mode = 'any') {
  const list = Array.isArray(items) ? items : [];
  const name = String(query.name ?? '');
  const role = String(query.role ?? '').toLowerCase().trim();
  const fits = (it) => (mode === 'fill' ? FILL_ROLES.has(it.role) && (!role || role === 'textbox' || it.role === role) : !role || it.role === role);
  if (query.ref) {
    const item = list.find((it) => it.ref === query.ref);
    if (!item) return { kind: 'missing', nearest: nearest(list, name) };
    if (name && normalizeName(item.name) !== normalizeName(name)) return { kind: 'mismatch', item };
    if (mode === 'fill' && !FILL_ROLES.has(item.role)) return { kind: 'mismatch', item };
    return { kind: 'unique', item };
  }
  const want = normalizeName(name);
  if (!want) return { kind: 'missing', nearest: [] };
  const pool = list.filter(fits);
  const exact = pool.filter((it) => normalizeName(it.name) === want);
  if (exact.length === 1) return { kind: 'unique', item: exact[0] };
  if (exact.length > 1) return { kind: 'ambiguous', candidates: exact.slice(0, 8) };
  return { kind: 'missing', nearest: nearest(pool.length ? pool : list, name) };
}

/** May Solomon read or act in this live view right now? Pure. */
export function liveWebControlTarget({ active, shellContents, visible, urlAllowed }) {
  const contents = active?.view?.webContents ?? null;
  if (!active || !contents || (typeof contents.isDestroyed === 'function' && contents.isDestroyed())) return { ok: false, reason: 'NOTHING_OPEN' };
  if (active.service?.keyHandoff === true) return { ok: false, reason: 'KEY_PAGE_OFF_LIMITS' };
  if (!shellContents || contents === shellContents || (contents.id != null && contents.id === shellContents.id)) return { ok: false, reason: 'SHELL_WINDOW_REFUSED' };
  if (!visible) return { ok: false, reason: 'NOT_VISIBLE' };
  let url = '';
  try { url = String(contents.getURL() ?? ''); } catch { url = ''; }
  let parsed = null;
  try { parsed = new URL(url); } catch { parsed = null; }
  if (!parsed || (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') || typeof urlAllowed !== 'function' || !urlAllowed(active.service, url)) {
    return { ok: false, reason: 'OFF_ALLOWLIST', service: active.service?.id ?? null };
  }
  return { ok: true, contents, service: active.service, url, host: parsed.hostname };
}

const KEY_DEFS = Object.freeze({
  Enter: { key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, text: '\r' },
  Tab: { key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 },
  Escape: { key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 },
  ArrowUp: { key: 'ArrowUp', code: 'ArrowUp', windowsVirtualKeyCode: 38 },
  ArrowDown: { key: 'ArrowDown', code: 'ArrowDown', windowsVirtualKeyCode: 40 },
  ArrowLeft: { key: 'ArrowLeft', code: 'ArrowLeft', windowsVirtualKeyCode: 37 },
  ArrowRight: { key: 'ArrowRight', code: 'ArrowRight', windowsVirtualKeyCode: 39 },
  PageUp: { key: 'PageUp', code: 'PageUp', windowsVirtualKeyCode: 33 },
  PageDown: { key: 'PageDown', code: 'PageDown', windowsVirtualKeyCode: 34 },
  Home: { key: 'Home', code: 'Home', windowsVirtualKeyCode: 36 },
  End: { key: 'End', code: 'End', windowsVirtualKeyCode: 35 },
  Backspace: { key: 'Backspace', code: 'Backspace', windowsVirtualKeyCode: 8 },
  Space: { key: ' ', code: 'Space', windowsVirtualKeyCode: 32, text: ' ' },
});

// Read-only page functions (Runtime.callFunctionOn on the resolved node). Neither writes the DOM.
const HIT_TEST_FN = 'function(x, y) { const h = document.elementFromPoint(x, y); return !!h && (h === this || this.contains(h) || (h.shadowRoot && h.shadowRoot.contains(this))); }';
const SELECT_CONTENTS_FN = 'function() { if (typeof this.select === "function") { this.select(); return "select"; } if (this.isContentEditable) { const r = document.createRange(); r.selectNodeContents(this); const s = window.getSelection(); s.removeAllRanges(); s.addRange(r); return "range"; } return "none"; }';

const clampText = (v, n) => String(v ?? '').slice(0, n);

/**
 * @param {object} deps
 * @param {() => ({service: object, view: {webContents: object}} | null)} deps.getActive   the ACTIVE live view entry
 * @param {() => object|null} deps.getShellContents      the Solomon shell window's own webContents (never driven)
 * @param {(entry: object) => boolean} deps.isVisible    the entry is attached on screen in a visible window
 * @param {(service: object, url: string) => boolean} deps.urlAllowed  liveWebUrlAllowed
 * @param {(ms: number) => Promise<void>} [deps.sleep]
 * @param {(tag: string, data: object) => void} [deps.log]  never receives page text or typed text
 */
export function createLiveWebController(deps) {
  const sleep = deps.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
  const log = deps.log ?? (() => {});
  const settleMs = Number.isFinite(deps.settleMs) ? deps.settleMs : 300;
  let chain = Promise.resolve();

  function target() {
    let active = null;
    try { active = deps.getActive() ?? null; } catch { active = null; }
    let visible = false;
    try { visible = !!active && deps.isVisible(active) === true; } catch { visible = false; }
    let shellContents = null;
    try { shellContents = deps.getShellContents() ?? null; } catch { shellContents = null; }
    return liveWebControlTarget({ active, shellContents, visible, urlAllowed: deps.urlAllowed });
  }

  function status() {
    let active = null;
    try { active = deps.getActive() ?? null; } catch { active = null; }
    const t = target();
    if (!active) return { ok: true, open: false, visible: false, service: null, label: null, host: null, keyPage: false, controllable: false, reason: 'NOTHING_OPEN' };
    if (active.service?.keyHandoff === true) return { ok: true, open: true, visible: false, service: null, label: null, host: null, keyPage: true, controllable: false, reason: 'KEY_PAGE_OFF_LIMITS' };
    return { ok: true, open: t.reason !== 'NOTHING_OPEN', visible: t.ok || t.reason === 'OFF_ALLOWLIST', service: active.service?.id ?? null, label: active.service?.label ?? null, host: t.ok ? t.host : null, keyPage: false, controllable: t.ok === true, reason: t.ok ? null : t.reason };
  }

  async function withDebugger(contents, fn) {
    const dbg = contents.debugger;
    if (!dbg || typeof dbg.sendCommand !== 'function') return { ok: false, reason: 'CDP_UNAVAILABLE' };
    let attachedHere = false;
    try {
      if (!dbg.isAttached()) { dbg.attach('1.3'); attachedHere = true; }
    } catch (error) {
      log('[live-web-control]', { event: 'attach_failed', reason: String(error?.message ?? error).slice(0, 80) });
      return { ok: false, reason: 'CDP_ATTACH_FAILED' };
    }
    const send = (method, params = {}) => dbg.sendCommand(method, params);
    try { return await fn(send); } finally {
      if (attachedHere) { try { dbg.detach(); } catch { /* already detached */ } }
    }
  }

  async function readPage(send) {
    const tree = await send('Accessibility.getFullAXTree', {});
    const nodes = Array.isArray(tree?.nodes) ? tree.nodes : [];
    const dom = new Map();
    let described = 0;
    for (const node of nodes) {
      if (!node || node.ignored || described >= MAX_ITEMS * 2) continue;
      const role = String(axValue(node.role) ?? '');
      const props = axProps(node);
      const interactive = LIVE_WEB_INTERACTIVE_ROLES.includes(role) || (typeof props.editable === 'string' && props.editable !== '');
      const id = Number(node.backendDOMNodeId);
      if (!interactive || !Number.isInteger(id) || id <= 0 || dom.has(id)) continue;
      described += 1;
      try {
        const r = await send('DOM.describeNode', { backendNodeId: id, depth: 0 });
        dom.set(id, { nodeName: r?.node?.nodeName, attributes: r?.node?.attributes });
      } catch { dom.set(id, {}); }
    }
    return summarizeAxTree(nodes, dom);
  }

  async function signals(send, contents, backendNodeId) {
    const page = await readPage(send);
    let scrollY = null;
    try {
      const m = await send('Page.getLayoutMetrics', {});
      const v = m?.cssVisualViewport ?? m?.visualViewport ?? m?.cssLayoutViewport ?? m?.layoutViewport;
      scrollY = Number.isFinite(Number(v?.pageY)) ? Number(v.pageY) : null;
    } catch { scrollY = null; }
    let url = null; let title = null;
    try { url = String(contents.getURL()); } catch { url = null; }
    try { title = String(contents.getTitle()); } catch { title = null; }
    const focusedItem = page.focusedRef ? page.items.find((it) => it.ref === page.focusedRef) : null;
    let targetSignals = null;
    if (backendNodeId) {
      const it = page.items.find((x) => x.backendNodeId === backendNodeId);
      targetSignals = it ? { present: true, value: it.sensitive ? null : it.value, state: it.state } : { present: false };
    }
    return {
      page,
      signals: { url, title, focused: focusedItem ? `${focusedItem.ref}:${focusedItem.role}:${focusedItem.name}` : null, textHash: page.textHash, interactableCount: page.count, scrollY, target: targetSignals },
    };
  }

  function publicItem(it) {
    return { ref: it.ref, role: it.role, name: it.name, nameFrom: it.nameFrom, value: it.sensitive ? null : it.value, sensitive: it.sensitive, disabled: it.disabled, state: it.state };
  }
  function resolutionFailure(r) {
    if (r.kind === 'ambiguous') return { ok: false, reason: 'AMBIGUOUS', candidates: r.candidates.map(publicItem) };
    if (r.kind === 'mismatch') return { ok: false, reason: 'NAME_MISMATCH', found: publicItem(r.item) };
    return { ok: false, reason: 'NOT_FOUND', candidates: (r.nearest ?? []).map(publicItem) };
  }

  async function act(op, args, t) {
    return withDebugger(t.contents, async (send) => {
      const ctx = { service: t.service.id, label: t.service.label, host: t.host };
      if (op === 'snapshot') {
        const { page, signals: s } = await signals(send, t.contents, null);
        return { ok: true, op, ...ctx, url: s.url, title: s.title, items: page.items.map(publicItem), headings: page.headings, focusedRef: page.focusedRef, textHash: page.textHash, count: page.count, signals: s };
      }
      if (op === 'press') {
        const key = String(args?.key ?? '');
        const def = KEY_DEFS[key];
        if (!LIVE_WEB_ALLOWED_KEYS.includes(key) || !def) return { ok: false, reason: 'KEY_NOT_ALLOWED' };
        const before = await signals(send, t.contents, null);
        // Pressing into a focused secret field could submit or alter it; refuse while one has the focus.
        const focused = before.page.focusedRef ? before.page.items.find((it) => it.ref === before.page.focusedRef) : null;
        if (focused?.sensitive) return { ok: false, reason: 'SENSITIVE_FIELD', field: publicItem(focused) };
        await send('Input.dispatchKeyEvent', { type: def.text ? 'keyDown' : 'rawKeyDown', key: def.key, code: def.code, windowsVirtualKeyCode: def.windowsVirtualKeyCode, nativeVirtualKeyCode: def.windowsVirtualKeyCode, ...(def.text ? { text: def.text, unmodifiedText: def.text } : {}) });
        await send('Input.dispatchKeyEvent', { type: 'keyUp', key: def.key, code: def.code, windowsVirtualKeyCode: def.windowsVirtualKeyCode, nativeVirtualKeyCode: def.windowsVirtualKeyCode });
        await sleep(settleMs);
        const after = await signals(send, t.contents, null);
        return { ok: true, op, ...ctx, key, before: before.signals, after: after.signals };
      }
      if (op === 'scroll') {
        const direction = String(args?.direction ?? '').toLowerCase();
        const hasTarget = typeof args?.ref === 'string' || typeof args?.name === 'string';
        if (!hasTarget && direction !== 'up' && direction !== 'down') return { ok: false, reason: 'BAD_ARGS' };
        const before = await signals(send, t.contents, null);
        if (hasTarget) {
          const r = resolveTarget(before.page.items, { ref: args.ref, name: args.name, role: args.role });
          if (r.kind !== 'unique') return resolutionFailure(r);
          await send('DOM.scrollIntoViewIfNeeded', { backendNodeId: r.item.backendNodeId });
          await sleep(settleMs);
          const after = await signals(send, t.contents, r.item.backendNodeId);
          return { ok: true, op, ...ctx, target: publicItem(r.item), before: before.signals, after: after.signals };
        }
        const m = await send('Page.getLayoutMetrics', {});
        const vp = m?.cssVisualViewport ?? m?.visualViewport ?? m?.cssLayoutViewport ?? m?.layoutViewport ?? {};
        const w = Number(vp.clientWidth) || 800; const h = Number(vp.clientHeight) || 600;
        await send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: Math.round(w / 2), y: Math.round(h / 2), deltaX: 0, deltaY: Math.round((direction === 'down' ? 1 : -1) * h * 0.8) });
        await sleep(settleMs);
        const after = await signals(send, t.contents, null);
        return { ok: true, op, ...ctx, direction, before: before.signals, after: after.signals };
      }
      // click / fill
      const mode = op === 'fill' ? 'fill' : 'click';
      const first = await readPage(send);
      const r = resolveTarget(first.items, { ref: args?.ref, role: args?.role, name: args?.name }, mode);
      if (r.kind !== 'unique') return resolutionFailure(r);
      const item = r.item;
      if (item.sensitive) return { ok: false, reason: 'SENSITIVE_FIELD', field: publicItem(item) };
      if (item.disabled) return { ok: false, reason: 'DISABLED', found: publicItem(item) };
      if (op === 'fill') {
        if (item.readonly) return { ok: false, reason: 'READ_ONLY', found: publicItem(item) };
        if (item.tag === 'select') return { ok: false, reason: 'NOT_A_TEXT_FIELD', found: publicItem(item) };
      }
      const before = await signals(send, t.contents, item.backendNodeId);
      try { await send('DOM.scrollIntoViewIfNeeded', { backendNodeId: item.backendNodeId }); } catch { /* already in view / not scrollable */ }
      const resolved = await send('DOM.resolveNode', { backendNodeId: item.backendNodeId });
      const objectId = resolved?.object?.objectId;
      if (!objectId) return { ok: false, reason: 'NOT_FOUND', candidates: [] };
      try {
        if (op === 'click') {
          const quads = await send('DOM.getContentQuads', { backendNodeId: item.backendNodeId });
          const q = Array.isArray(quads?.quads) ? quads.quads.find((x) => Array.isArray(x) && x.length >= 8) : null;
          if (!q) return { ok: false, reason: 'NOT_CLICKABLE', found: publicItem(item) };
          const x = (q[0] + q[2] + q[4] + q[6]) / 4;
          const y = (q[1] + q[3] + q[5] + q[7]) / 4;
          const hit = await send('Runtime.callFunctionOn', { objectId, functionDeclaration: HIT_TEST_FN, arguments: [{ value: x }, { value: y }], returnByValue: true });
          if (hit?.result?.value !== true) return { ok: false, reason: 'OCCLUDED', found: publicItem(item) };
          await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
          await send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', buttons: 1, clickCount: 1 });
          await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', buttons: 0, clickCount: 1 });
        } else {
          const text = clampText(args?.text, MAX_TEXT);
          await send('DOM.focus', { backendNodeId: item.backendNodeId });
          await send('Runtime.callFunctionOn', { objectId, functionDeclaration: SELECT_CONTENTS_FN, returnByValue: true });
          if (text) await send('Input.insertText', { text });
          else {
            await send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'Backspace', code: 'Backspace', windowsVirtualKeyCode: 8 });
            await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Backspace', code: 'Backspace', windowsVirtualKeyCode: 8 });
          }
        }
      } finally {
        try { await send('Runtime.releaseObject', { objectId }); } catch { /* gone */ }
      }
      await sleep(settleMs);
      const after = await signals(send, t.contents, item.backendNodeId);
      log('[live-web-control]', { event: op, service: t.service.id, role: item.role });
      return { ok: true, op, ...ctx, target: publicItem(item), before: before.signals, after: after.signals };
    });
  }

  async function handleNow(opValue, args) {
    const op = String(opValue ?? '');
    if (!LIVE_WEB_CONTROL_OPS.includes(op)) return { ok: false, reason: 'UNSUPPORTED_OP' };
    if (op === 'status') return status();
    const a = args && typeof args === 'object' && !Array.isArray(args) ? args : {};
    if (typeof a.name === 'string' && a.name.length > 160) return { ok: false, reason: 'BAD_ARGS' };
    if (typeof a.text === 'string' && a.text.length > MAX_TEXT) return { ok: false, reason: 'BAD_ARGS' };
    if (op === 'fill' && typeof a.name === 'string' && isSensitiveField({ name: a.name })) return { ok: false, reason: 'SENSITIVE_FIELD', field: { name: a.name } };
    if ((op === 'click' || op === 'fill') && !(typeof a.ref === 'string' && a.ref) && !(typeof a.name === 'string' && a.name.trim())) return { ok: false, reason: 'BAD_ARGS' };
    const t = target();
    if (!t.ok) return { ok: false, reason: t.reason };
    if (typeof a.service === 'string' && a.service && a.service !== t.service.id) return { ok: false, reason: 'SERVICE_NOT_ACTIVE', active: t.service.id, activeLabel: t.service.label };
    try {
      return await act(op, a, t);
    } catch (error) {
      log('[live-web-control]', { event: 'op_failed', op, reason: String(error?.message ?? error).slice(0, 80) });
      return { ok: false, reason: 'CDP_ERROR' };
    }
  }

  /** One operation at a time (a click never interleaves with a fill). */
  function handle(op, args) {
    const run = chain.then(() => handleNow(op, args), () => handleNow(op, args));
    chain = run.then(() => undefined, () => undefined);
    return run;
  }

  return { handle, status, target };
}

export function liveWebShellProof(token, challenge) {
  return createHmac('sha256', String(token)).update(`live-web-control:${String(challenge)}`).digest('hex');
}

export function isLoopbackBackendUrl(value) {
  try {
    const u = new URL(String(value));
    const host = u.hostname.replace(/^\[|\]$/g, '').toLowerCase();
    return u.protocol === 'http:' && (host === '127.0.0.1' || host === 'localhost' || host === '::1') && !u.username && !u.password;
  } catch { return false; }
}

/**
 * The transport: an SSE subscription to OUR backend (loopback only, per-launch token), with a challenge the
 * backend must answer with HMAC(token, challenge) before a single request is acted on.
 * @param {object} deps
 * @param {string} deps.backendUrl
 * @param {string} deps.token        per-launch SOLOMON_LIVE_WEB_CONTROL_TOKEN
 * @param {{ handle(op: string, args: object): Promise<object> }} deps.controller
 * @param {typeof fetch} [deps.fetchImpl]
 */
export function createLiveWebControlShell(deps) {
  const fetchImpl = deps.fetchImpl ?? fetch;
  const log = deps.log ?? (() => {});
  const sleep = deps.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
  const makeChallenge = deps.makeChallenge ?? (() => randomBytes(16).toString('hex'));
  let controller = null;
  let stopped = true;

  async function postResult(requestId, result) {
    try {
      await fetchImpl(`${deps.backendUrl}${RESULT_PATH}`, {
        method: 'POST', headers: { 'content-type': 'application/json', [SHELL_TOKEN_HEADER]: deps.token },
        body: JSON.stringify({ requestId, result }), signal: AbortSignal.timeout(15_000),
      });
    } catch (error) { log('[live-web-control]', { event: 'result_post_failed', reason: String(error?.message ?? error).slice(0, 80) }); }
  }

  async function handleRequest(req) {
    if (!req || typeof req !== 'object' || typeof req.requestId !== 'string' || !/^[A-Za-z0-9_-]{8,80}$/.test(req.requestId)) return null;
    let result;
    try { result = await deps.controller.handle(req.op, req.args ?? {}); } catch { result = { ok: false, reason: 'DESKTOP_ERROR' }; }
    await postResult(req.requestId, result);
    return result;
  }

  function parseEvents(buffer, onEvent) {
    let rest = buffer;
    let index;
    while ((index = rest.indexOf('\n\n')) >= 0) {
      const block = rest.slice(0, index);
      rest = rest.slice(index + 2);
      const data = block.split('\n').filter((line) => line.startsWith('data:')).map((line) => line.slice(5).trimStart()).join('\n');
      if (!data) continue;
      try { onEvent(JSON.parse(data)); } catch { /* malformed event: skip */ }
    }
    return rest;
  }

  /** True only when the stream's proof header is HMAC(token, our fresh challenge). */
  function proofValid(response, challenge) {
    const presented = String(response?.headers?.get?.(SHELL_PROOF_HEADER) ?? '');
    const expected = liveWebShellProof(deps.token, challenge);
    return presented.length === expected.length && timingSafeEqual(Buffer.from(presented), Buffer.from(expected));
  }

  async function listenOnce() {
    controller = new AbortController();
    const challenge = makeChallenge();
    const response = await fetchImpl(`${deps.backendUrl}${REQUESTS_PATH}`, { headers: { [SHELL_TOKEN_HEADER]: deps.token, [SHELL_CHALLENGE_HEADER]: challenge, accept: 'text/event-stream' }, signal: controller.signal });
    if (!response.ok || !response.body) throw new Error(`LIVE_WEB_STREAM_${response.status}`);
    if (!proofValid(response, challenge)) { try { controller.abort(); } catch { /* */ } throw new Error('LIVE_WEB_PROOF_INVALID'); }
    log('[live-web-control]', { event: 'stream_connected' });
    const decoder = new TextDecoder();
    let buffer = '';
    for await (const chunk of response.body) {
      buffer = parseEvents(buffer + decoder.decode(chunk, { stream: true }), (req) => { void handleRequest(req); });
    }
  }

  async function run() {
    let backoff = 1_000;
    while (!stopped) {
      try { await listenOnce(); backoff = 1_000; } catch (error) {
        if (stopped) break;
        log('[live-web-control]', { event: 'stream_retry', reason: String(error?.message ?? error).slice(0, 80), backoffMs: backoff });
      }
      if (!stopped) { await sleep(backoff); backoff = Math.min(backoff * 2, 30_000); }
    }
  }

  return {
    start() {
      if (!stopped) return true;
      if (!isLoopbackBackendUrl(deps.backendUrl) || String(deps.token ?? '').length < 32) { log('[live-web-control]', { event: 'refused_start', reason: 'non_loopback_or_no_token' }); return false; }
      stopped = false; void run(); return true;
    },
    stop() { stopped = true; try { controller?.abort(); } catch { /* ignore */ } },
    handleRequest,
    proofValid,
    listenOnce,
  };
}
