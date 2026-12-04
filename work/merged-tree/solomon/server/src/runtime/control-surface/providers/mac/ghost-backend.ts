// GHOST BACKEND — ghost-os (external stdio MCP server) as a generic MacBackend (WP3). Preferred over
// osascript when configured.
//
//  - EXACT-NAME capability map: ghost_read, ghost_screenshot, ghost_focus, ghost_click, ghost_type,
//    ghost_hotkey, ghost_scroll, ghost_window, ghost_find, ghost_menu (when present), ghost_context.
//    No fuzzy "any tool whose description says click" binding; a tool the classifier marks PROHIBITED
//    is never mapped at all.
//  - Element matching is Solomon's (exact > whole-word > substring; a tie asks), then the click
//    addresses the ONE matched element by its identifier — never a server-side contains-match on a
//    label that other elements also contain (that returns UNAVAILABLE so the AX lane can press by index).
//  - Screenshots returned as MCP image content are written to getEvidenceScreenshotsDir() and served
//    as '/evidence-screenshots/<file>'; a returned file path is copied in.
//  - ONE pooled session, reused across calls; shutdown() closes it (the kill switch calls it).
//  - SOLOMON_GHOST_SHA256 pin: a mismatch is UNAVAILABLE 'binary_pin_mismatch'; no pin reports
//    'unpinned' in the status detail.
// NO BACKGROUND PRESS here. ghost-os 2.2.1's own tools/list (read 2026-10-07): ghost_click {app, query} "auto-
// focuses if needed" and "tries AX-native first (no focus), then synthetic fallback (auto-focuses)"; Solomon can
// neither turn that fallback off nor learn which path ran, and when macOS declines the activation a synthetic
// click at the element's screen point lands on whatever window is in front. ghost_press/ghost_hotkey need focus.
// So a click is only ever sent to ghost-os once its app is verified in front; pressing a control of a
// BACKGROUND app is the osascript lane's (the AX C API by pid, AX_PRESS_JS).
// ghost_read and ghost_context are parsed in the shapes the REAL ghost-os 2.2.1 returns (captured live
// 2026-10-07: tests/control-surface-mac/fixtures/ghost-os-2.2.1-calculator.json) and in the legacy shapes
// Solomon first assumed. Hotkey args are still unverified on the Mac (see docs/SOLOMON_MAC_CONTROL.md).
import {
  bindingMismatch, compactOutline, driftResult, importEvidenceFile, isSecureRole, matchElements, MAX_PASTE_CHARS, parseKeyCombo, refocusBound, saveEvidenceImage, typingRefusal,
  type MacActionResult, type MacBackend, type MacBinding, type MacEvidence, type MacFindResult, type MacFrontmost, type MacNode, type MacTarget,
} from './backend.js';
import { GhostControlSession, checkGhostBinaryPin, resolveGhostControlCommand, type GhostControlTool } from '../../../ghost-control-mcp-client.js';

export const GHOST_CAPABILITIES = Object.freeze({
  read: 'ghost_read', screenshot: 'ghost_screenshot', focus: 'ghost_focus', click: 'ghost_click', type: 'ghost_type',
  hotkey: 'ghost_hotkey', scroll: 'ghost_scroll', window: 'ghost_window', find: 'ghost_find', menu: 'ghost_menu', context: 'ghost_context',
});
export type GhostCapability = keyof typeof GHOST_CAPABILITIES;

const clean = (v: unknown, max = 240): string => String(v ?? '').replace(/[\r\n\t]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);

/** Plain text of an MCP tools/call result. */
export function ghostResultText(result: unknown): string {
  const content = (result as { content?: Array<{ type?: string; text?: string }> } | undefined)?.content;
  if (!Array.isArray(content)) return '';
  return content.filter((c) => c?.type === 'text' && typeof c.text === 'string').map((c) => c.text as string).join('\n');
}
/** First image in an MCP tools/call result. */
export function ghostResultImage(result: unknown): { data: string; mimeType: string } | null {
  const content = (result as { content?: Array<{ type?: string; data?: string; mimeType?: string }> } | undefined)?.content;
  if (!Array.isArray(content)) return null;
  const img = content.find((c) => c?.type === 'image' && typeof c.data === 'string');
  return img ? { data: String(img.data), mimeType: String(img.mimeType ?? 'image/png') } : null;
}

/** Same normalisation as matchElements (NFKC, case-folded, whitespace collapsed). */
const addrNorm = (s: string | undefined | null): string => String(s ?? '').normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim();

/**
 * The ghost_click `query` that addresses exactly ONE element, or null when ghost-os cannot address it
 * uniquely. An identifier is used only when no other element carries the same identifier (real apps
 * repeat AXIdentifiers across rows/toolbars and auto-generate them; a shared id would press whichever
 * element ghost-os resolves first). ghost_click resolves a query as an exact identifier first, so a
 * unique id is unambiguous even when another label contains it (M1c: id "send" beside "Send Later");
 * that exact-id-first behaviour must be re-verified on the Mac. Otherwise the label is used only when no
 * other element's label contains it (a label query is a contains-match, so "Send" would otherwise press
 * "Send Later") and no other element's IDENTIFIER equals it (ghost_click would resolve the exact id
 * first and press that element instead). Comparisons use matchElements' NFKC/case/whitespace folding.
 */
export function ghostAddressFor(node: MacNode, nodes: MacNode[]): string | null {
  // `node` must be one of `nodes` (the matched element of this very observation); anything else is not
  // provably unique against the tree, so it is not addressable.
  if (!nodes.includes(node)) return null;
  const others = nodes.filter((n) => n !== node);
  const id = addrNorm(node.identifier);
  if (id && !others.some((n) => addrNorm(n.identifier) === id)) return node.identifier!;
  const want = addrNorm(node.label);
  if (!want) return null;
  // ghost_click tries an EXACT identifier before any label, so a label query equal to ANY other
  // element's identifier presses that element (id-less "Send" beside a "Delete All" with id "send",
  // which a caller's role filter may have hidden from matchElements). Refuse it.
  if (others.some((n) => addrNorm(n.identifier) === want)) return null;
  // A label query is a contains-match; ghost-os may fold the description into the label, so check both.
  if (others.some((n) => addrNorm(n.label).includes(want) || addrNorm(n.description).includes(want))) return null;
  return node.label;
}

/**
 * How a tree was written. 'outline' is the real ghost-os 2.2.1 ghost_read: one `[role] Label` line per
 * control and the bare text of everything else, with NO ids, values, focus or subroles. 'json' and
 * 'legacy' (`AXButton "Label" [id=..] value=".." focused secure`) are the shapes first assumed; they
 * mark focus and secure fields themselves.
 */
export type GhostTreeFormat = 'outline' | 'json' | 'legacy';

// AX roles by their bare lower-case name, so `[button]` and `[textfield]` resolve; a spaced tag
// (`[text field]`, `[pop up button]`) resolves the same way. Live ghost-os 2.2.1 was only seen writing
// `[button]`, so both spellings are accepted. Role descriptions that are not their role's name are mapped
// explicitly; anything else becomes AX + its words (an unknown role still never becomes a button).
const AX_ROLES = ['AXButton', 'AXCheckBox', 'AXRadioButton', 'AXPopUpButton', 'AXMenuButton', 'AXComboBox', 'AXTextField', 'AXSecureTextField', 'AXTextArea', 'AXStaticText', 'AXLink', 'AXImage', 'AXSlider', 'AXIncrementor', 'AXSwitch', 'AXTabGroup', 'AXMenuItem', 'AXMenuBarItem', 'AXMenuBar', 'AXMenu', 'AXList', 'AXTable', 'AXOutline', 'AXRow', 'AXColumn', 'AXCell', 'AXGroup', 'AXScrollArea', 'AXToolbar', 'AXWindow', 'AXSheet', 'AXWebArea', 'AXHeading', 'AXDisclosureTriangle', 'AXColorWell', 'AXDateField', 'AXProgressIndicator', 'AXBusyIndicator', 'AXSplitGroup', 'AXSplitter', 'AXScrollBar', 'AXPopover'];
const ROLE_BY_NAME = new Map(AX_ROLES.map((r) => [r.slice(2).toLowerCase(), r]));
const ROLE_DESCRIPTIONS: Record<string, string> = { text: 'AXStaticText', 'text entry area': 'AXTextArea', 'search text field': 'AXTextField', 'secure text field': 'AXSecureTextField', stepper: 'AXIncrementor' };

/** The AX role for a ghost-os outline tag: 'button' → 'AXButton', 'text field' → 'AXTextField'. */
export function ghostRole(tag: string): string {
  const t = clean(tag, 80).toLowerCase();
  if (ROLE_DESCRIPTIONS[t]) return ROLE_DESCRIPTIONS[t];
  const words = t.replace(/^ax(?=[a-z])/, '').split(/[\s_-]+/).filter(Boolean);
  return ROLE_BY_NAME.get(words.join('')) ?? (words.length ? `AX${words.map((w) => w[0].toUpperCase() + w.slice(1)).join('')}` : 'AXUnknown');
}

const OUTLINE_CONTROL = /^\s*\[([A-Za-z][A-Za-z _-]*)\][ \t]?(.*)$/;
const LEGACY_LINE = /^\s*([A-Za-z][\w:-]*)\s+"([^"]*)"(.*)$/;

/**
 * The ghost-os 2.2.1 outline: `[button] Seven` is a control; every other line is static text (the
 * Calculator display `\u200e5`, the window title, group names). Static text is kept as a VALUE with no
 * label, the way the AX lane reads it: it shows up in what was observed (so a press that changes the
 * display is verified) but is never a click target. No line carries an id, so refs are positional.
 */
function parseOutline(content: string): MacNode[] {
  const nodes: MacNode[] = [];
  for (const line of content.split('\n')) {
    if (!line.trim()) continue;
    const m = line.match(OUTLINE_CONTROL);
    const role = m ? ghostRole(m[1]) : 'AXStaticText';
    nodes.push(m
      ? toNode({ role, label: m[2], focused: false, secure: role === 'AXSecureTextField' }, nodes.length)
      : toNode({ role, value: line, focused: false, secure: false }, nodes.length));
  }
  return nodes;
}

/** Parse a ghost accessibility tree (ghost-os 2.2.1's JSON envelope, JSON, or text) into nodes + the window title. */
export function parseGhostTree(text: string): { window: string; nodes: MacNode[]; format: GhostTreeFormat } {
  const raw = String(text ?? '').trim();
  if (raw.startsWith('{') || raw.startsWith('[')) {
    try {
      const json = JSON.parse(raw) as Record<string, unknown> | Array<Record<string, unknown>>;
      // ghost-os 2.2.1: {"data":{"content":"<outline>","item_count":N},"success":true}
      const data = !Array.isArray(json) && json.data && typeof json.data === 'object' && !Array.isArray(json.data) ? json.data as Record<string, unknown> : null;
      if (data && typeof data.content === 'string') return { window: clean(data.window), nodes: parseOutline(data.content), format: 'outline' };
      const body = (data ?? json) as { window?: string; elements?: Array<Record<string, unknown>> } | Array<Record<string, unknown>>;
      const list = Array.isArray(body) ? body : (Array.isArray(body.elements) ? body.elements : []);
      const nodes = list.map((e, i) => toNode({ id: e.id ?? e.identifier, role: e.role, label: e.label ?? e.title ?? e.name, description: e.description, value: e.value, focused: e.focused === true, secure: e.secure === true || e.role === 'AXSecureTextField' || e.subrole === 'AXSecureTextField' }, i));
      return { window: Array.isArray(body) ? '' : clean(body.window), nodes: uniqueRefs(nodes), format: 'json' };
    } catch { /* fall through to text */ }
  }
  const lines = raw.split('\n');
  if (lines.some((l) => OUTLINE_CONTROL.test(l)) && !lines.some((l) => LEGACY_LINE.test(l))) return { window: '', nodes: parseOutline(raw), format: 'outline' };
  let window = '';
  const nodes: MacNode[] = [];
  lines.forEach((line) => {
    const m = line.match(LEGACY_LINE);
    if (!m) return;
    const [, role, label, rest] = m;
    if (role.toLowerCase() === 'window') { window = clean(label); return; }
    const id = (rest.match(/\[id=([^\]]+)\]/) ?? [])[1];
    const value = (rest.match(/value="([^"]*)"/) ?? [])[1];
    nodes.push(toNode({ id, role, label, value, focused: /\bfocused\b/.test(rest), secure: /\bsecure\b/.test(rest) || role === 'AXSecureTextField' }, nodes.length));
  });
  return { window, nodes: uniqueRefs(nodes), format: 'legacy' };
}

/**
 * A ref must name ONE element: an identifier two or more elements share (repeated rows/toolbars,
 * auto-generated ids) cannot be the ref, or a ref pin / ref lookup would resolve "Send" to whichever
 * "dup" comes first ("Send Later"). Those elements get their positional ref, like id-less ones; their
 * `identifier` is kept so ghostAddressFor can see the duplicate and refuse it as an address.
 */
function uniqueRefs(nodes: MacNode[]): MacNode[] {
  const count = new Map<string, number>();
  for (const n of nodes) if (n.identifier) count.set(n.identifier.toLowerCase(), (count.get(n.identifier.toLowerCase()) ?? 0) + 1);
  return nodes.map((n, i) => (n.identifier && (count.get(n.identifier.toLowerCase()) ?? 0) > 1 ? { ...n, ref: `ghost:#${i}` } : n));
}

function toNode(e: { id?: unknown; role?: unknown; label?: unknown; description?: unknown; value?: unknown; focused: boolean; secure: boolean }, index: number): MacNode {
  const id = clean(e.id, 120);
  return {
    ref: id ? `ghost:${id}` : `ghost:#${index}`,
    role: clean(e.role, 80) || 'AXUnknown',
    label: clean(e.label) || clean(e.description),
    description: clean(e.description) || undefined,
    value: e.secure ? null : (clean(e.value, 200) || null),
    focused: e.focused,
    secure: e.secure,
    identifier: id || undefined,
  };
}

/** The frontmost app as ghost-os reports it, and whether that report can rule a secure focused field in or out. */
export interface GhostFrontmost extends MacFrontmost { focusSecureKnown: boolean }

// A password field is role AXTextField with subrole AXSecureTextField (AppKit and browsers alike), and
// ghost-os 2.2.1 reports a focused element's role but no subrole. A focused text field, or a focus ghost
// could not identify, may therefore be secure, and only the AX lane (which reads the subrole) can tell.
const SECURE_UNPROVABLE_ROLES = new Set(['', 'AXUnknown', 'AXTextField']);

function focusOf(f: unknown): Pick<GhostFrontmost, 'focusedRole' | 'focusedSecure' | 'focusSecureKnown'> {
  if (!f || typeof f !== 'object') return { focusedSecure: false, focusSecureKnown: false };
  const e = f as Record<string, unknown>;
  const role = clean(e.role, 80);
  const focusedSecure = isSecureRole(role, clean(e.subrole, 80));
  return { focusedRole: role || 'AXUnknown', focusedSecure, focusSecureKnown: focusedSecure || typeof e.subrole === 'string' || !SECURE_UNPROVABLE_ROLES.has(role) };
}

/**
 * Parse ghost_context output: ghost-os 2.2.1's {"context":{app,window},"data":{app,pid,window,
 * focused_element:{name,role},...},"success":true}, a bare JSON {app,pid,window}, or
 * 'app: X pid: N window: W' text. Only the 2.2.1 shape names the focused element.
 */
export function parseGhostContext(text: string): GhostFrontmost | null {
  const raw = String(text ?? '').trim();
  try {
    const j = JSON.parse(raw) as Record<string, unknown>;
    const obj = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : {});
    const data = obj(j.data);
    const ctx = obj(j.context);
    const app = clean(data.app ?? ctx.app ?? j.app ?? j.application ?? j.frontmost);
    const pid = Number(data.pid ?? j.pid);
    const focused = data.focused_element ?? j.focused_element;
    if (app) return { app, pid: Number.isFinite(pid) && pid > 0 ? pid : null, window: clean(data.window ?? ctx.window ?? j.window), ...(focused === undefined ? { focusSecureKnown: false } : focusOf(focused)) };
  } catch { /* text */ }
  const app = clean((raw.match(/app(?:lication)?\s*[:=]\s*"?([^"\n]+?)"?(?:\s+pid|\s*$|\n)/i) ?? [])[1]);
  const pid = Number((raw.match(/pid\s*[:=]\s*(\d+)/i) ?? [])[1]);
  return app ? { app, pid: Number.isFinite(pid) && pid > 0 ? pid : null, window: clean((raw.match(/window\s*[:=]\s*"?([^"\n]+)"?/i) ?? [])[1]), focusSecureKnown: false } : null;
}

export interface GhostBackendOptions {
  /** Create a session (default: new GhostControlSession() from SOLOMON_GHOST_MCP_CMD). */
  sessionFactory?: () => GhostControlSession;
  /** Use an externally owned, already-created session (not closed by shutdown()). */
  session?: GhostControlSession;
}

export class GhostMacBackend implements MacBackend {
  readonly kind = 'ghost' as const;
  private session: GhostControlSession | null;
  private readonly owned: boolean;
  private readonly factory: () => GhostControlSession;
  private tools: GhostControlTool[] | null = null;
  private lastError: string | null = null;

  constructor(opts: GhostBackendOptions = {}) {
    this.factory = opts.sessionFactory ?? (() => new GhostControlSession());
    this.session = opts.session ?? null;
    this.owned = !opts.session;
  }

  /** The configured launch + pin state, without spawning anything. */
  static configured(): { configured: boolean; pin: ReturnType<typeof checkGhostBinaryPin> } {
    const launch = resolveGhostControlCommand();
    return { configured: launch !== null, pin: checkGhostBinaryPin(launch) };
  }

  private async ensure(): Promise<GhostControlSession | null> {
    if (!this.session) this.session = this.factory();
    if (!this.session.available) { this.lastError = 'not_configured'; return null; }
    const ok = await this.session.start();
    if (!ok) { this.lastError = this.session.lastError ?? 'handshake_failed'; if (this.owned) { await this.session.close(); this.session = null; } return null; }
    if (!this.tools) this.tools = await this.session.listTools();
    return this.session;
  }

  /** The exact-name capability map over the server's advertised tools (PROHIBITED tools never mapped). */
  async capabilities(): Promise<Partial<Record<GhostCapability, string>>> {
    if (!(await this.ensure())) return {};
    const names = new Set((this.tools ?? []).filter((t) => t.role !== 'PROHIBITED').map((t) => t.name));
    const map: Partial<Record<GhostCapability, string>> = {};
    for (const [cap, name] of Object.entries(GHOST_CAPABILITIES) as Array<[GhostCapability, string]>) if (names.has(name)) map[cap] = name;
    return map;
  }

  private async call(cap: GhostCapability, args: Record<string, unknown>): Promise<{ ok: boolean; result?: unknown; error?: string; missing?: boolean }> {
    const caps = await this.capabilities();
    const name = caps[cap];
    if (!name) return { ok: false, missing: true, error: this.lastError ?? `ghost-os exposes no ${GHOST_CAPABILITIES[cap]}` };
    return this.session!.call(name, args);
  }

  async available(): Promise<{ ok: boolean; detail: string }> {
    const { configured, pin } = GhostMacBackend.configured();
    if (!configured) return { ok: false, detail: 'ghost_not_configured' };
    if (pin.state === 'mismatch') return { ok: false, detail: 'binary_pin_mismatch' };
    if (pin.state === 'unreadable') return { ok: false, detail: pin.detail };
    if (!(await this.ensure())) return { ok: false, detail: this.lastError ?? 'ghost_unavailable' };
    return { ok: true, detail: pin.state === 'pinned' ? 'ghost-os live (pinned)' : 'ghost-os live (unpinned)' };
  }

  async frontmost(): Promise<GhostFrontmost | null> {
    const r = await this.call('context', {});
    if (!r.ok) return null;
    const front = parseGhostContext(ghostResultText(r.result));
    if (!front) return null;
    // ghost-os 2.2.1's context names the window and the focused element; its tree carries neither, so
    // reading it (8–60 s on an 8 GB Mac) would add nothing.
    if (front.focusedRole !== undefined) return front;
    const tree = await this.readTree(front.app);
    const focused = tree.nodes.find((n) => n.focused);
    // The json and legacy trees flag focus and secure fields themselves; an outline flags neither.
    return { ...front, window: front.window || tree.window, focusedRole: focused?.role, focusedSecure: focused?.secure === true, focusSecureKnown: tree.format !== 'outline' };
  }

  private async readTree(app?: string): Promise<{ window: string; nodes: MacNode[]; format: GhostTreeFormat }> {
    const r = await this.call('read', app ? { app } : {});
    return r.ok ? parseGhostTree(ghostResultText(r.result)) : { window: '', nodes: [], format: 'legacy' };
  }

  async observe(opts: { app?: string } = {}): Promise<MacNode[]> { return (await this.readTree(opts.app)).nodes; }

  async find(query: { label: string; role?: string; app?: string }): Promise<MacFindResult> {
    return matchElements(await this.observe({ app: query.app }), query);
  }

  async listApps(): Promise<string[]> { return []; }

  async screenshot(): Promise<MacEvidence> {
    const r = await this.call('screenshot', {});
    if (!r.ok) return { ok: false, detail: r.error ?? 'screenshot_failed' };
    const img = ghostResultImage(r.result);
    if (img) { const saved = saveEvidenceImage('ghost-screen', img.data, img.mimeType); return { ok: true, path: saved.path, url: saved.url, detail: 'captured' }; }
    const imported = importEvidenceFile('ghost-screen', ghostResultText(r.result).trim());
    return imported ? { ok: true, path: imported.path, url: imported.url, detail: 'captured' } : { ok: false, detail: 'ghost-os returned no image' };
  }

  async ocr(): Promise<{ ok: boolean; text: string; detail: string }> { return { ok: false, text: '', detail: 'unavailable_in_ghost' }; }

  /** The front app from ghost_context alone (no tree read: the 8–60 s read is not needed to tell app and pid). */
  private async contextFront(): Promise<GhostFrontmost | null> {
    const r = await this.call('context', {});
    return r.ok ? parseGhostContext(ghostResultText(r.result)) : null;
  }

  /**
   * ghost's re-focus primitive. ghost_focus takes an app NAME and only focuses a running app (it answers
   * "Application 'X' not found" for a closed one, so it never launches). The pid is proven before anything is
   * brought forward: ghost_context {app} names the running instance's pid, and one other than the pinned pid
   * (quit and relaunched) is refused. Whatever ghost_focus does, refocusBound then re-reads the front and
   * requires the bound app AND pid there.
   */
  private async focusBound(bind: MacBinding): Promise<{ refuse?: string; unavailable?: string } | null> {
    const app = clean(bind.app, 80);
    if (!app) return { unavailable: 'ghost-os focuses an app by name, and no app name is bound' };
    const caps = await this.capabilities();
    if (!caps.focus) return { unavailable: 'ghost-os exposes no ghost_focus' };
    if (typeof bind.pid === 'number' && caps.context) {
      const r = await this.call('context', { app });
      if (!r.ok) return { refuse: `${app} is not running: ${r.error ?? 'ghost_context failed'}` };
      const running = parseGhostContext(ghostResultText(r.result));
      // A context naming another app (a server that ignores `app`) proves nothing either way; the re-read decides.
      if (running && running.app.toLowerCase() === app.toLowerCase() && running.pid !== null && running.pid !== bind.pid) return { refuse: `${app} is now pid ${running.pid}, not ${bind.pid}` };
    }
    const r = await this.call('focus', { app });
    return r.ok ? null : { refuse: `${app} could not be brought forward: ${r.error ?? 'ghost_focus failed'}` };
  }

  async refocus(bind: MacBinding): Promise<MacActionResult> {
    const b = await refocusBound(bind, { front: () => this.contextFront(), focus: (x) => this.focusBound(x) });
    if (b.result) return b.result;
    return { status: 'OK', detail: b.refocused ? `Brought ${b.front!.app} back to the front.` : `${b.front!.app} is in front.`, data: { refocused: b.refocused === true } };
  }

  /**
   * Every acting step is bound to the app the owner was shown. When the owner has since moved to another app,
   * that app is brought back (same pid) and re-verified in front first; a quit app, a new pid or a declined
   * activation is drift. Returns the full front (focus and secure-field facts) of the bound app.
   */
  private async bound(bind: MacBinding): Promise<{ front?: GhostFrontmost; result?: MacActionResult }> {
    let refocused = false;
    if (bind.app || typeof bind.pid === 'number') {
      const r = await this.refocus(bind);
      if (r.status !== 'OK') return { result: r };
      refocused = (r.data as { refocused?: boolean } | undefined)?.refocused === true;
    }
    const front = await this.frontmost();
    // UNAVAILABLE promises ghost performed nothing; after a re-focus it did, so that is drift instead.
    if (!front) return { result: refocused ? driftResult('the frontmost app could not be read after the re-focus') : { status: 'UNAVAILABLE', detail: 'ghost-os cannot report the frontmost app.' } };
    const drift = bindingMismatch(front, bind);
    return drift ? { result: driftResult(drift) } : { front };
  }

  async click(target: MacTarget, bind: MacBinding): Promise<MacActionResult> {
    // A named target app is a binding too: the tree read and the click below go to the FRONT app, so it
    // must be the named one (live 2026-10-07: an unbound click read Claude's tree for Calculator's ref).
    const b = await this.bound({ ...bind, app: bind.app ?? (clean(target.app, 80) || undefined) });
    if (b.result) return b.result;
    // Re-read the bound app's tree NOW (after any re-focus) and re-bind the target by ref, label and role.
    const tree = await this.readTree(b.front!.app);
    const nodes = tree.nodes;
    let node: MacNode | undefined;
    if (target.ref && target.ref.startsWith('ghost:')) {
      const byRef = nodes.filter((n) => n.ref === target.ref);
      node = byRef.length === 1 ? byRef[0] : undefined;
      // An id-less element's ref is its POSITION in the tree, and this is a fresh read: if anything was
      // added or removed above it since the find, that index holds another element. Press it only if it
      // is still the element that was found (same label, same role).
      if (node && target.ref.startsWith('ghost:#')) {
        const want = addrNorm(target.label);
        if (!want || (addrNorm(node.label) !== want && addrNorm(node.description) !== want) || (target.role && addrNorm(node.role) !== addrNorm(target.role))) node = undefined;
      }
      if (!node) return { status: 'REFUSED', refusal: 'target_drift', detail: 'The screen changed since I showed you; nothing was clicked.' };
    } else {
      const found = matchElements(nodes, { label: target.label ?? '', role: target.role });
      if (found.status === 'AMBIGUOUS') return { status: 'NEEDS_DISAMBIGUATION', detail: `More than one control matches "${target.label}". Which one?`, candidates: found.candidates };
      if (found.status === 'NOT_FOUND') return { status: 'NEEDS_DISAMBIGUATION', detail: `I can't find "${target.label}" on screen.`, candidates: found.candidates };
      node = found.node!;
    }
    if (node.secure) return { status: 'REFUSED', refusal: 'PROHIBITED', detail: 'That is a secure (password) field. I never act on it; you have to.' };
    // The outline names a field's role but never its subrole, so a text field there may be a password field.
    if (tree.format === 'outline' && SECURE_UNPROVABLE_ROLES.has(node.role)) return { status: 'UNAVAILABLE', detail: `ghost-os cannot tell whether "${node.label}" is a password field; using the accessibility lane instead.` };
    const query = ghostAddressFor(node, nodes);
    if (!query) return { status: 'UNAVAILABLE', detail: `ghost-os can only address "${node.label}" by a label other controls share; using the accessibility lane instead.` };
    const r = await this.call('click', { app: b.front!.app, query });
    return r.ok ? { status: 'OK', detail: `Clicked "${node.label}" in ${b.front!.app}.`, matched: node } : r.missing ? { status: 'UNAVAILABLE', detail: r.error ?? '' } : { status: 'FAILED', detail: `ghost-os click failed: ${r.error ?? 'unknown'}` };
  }

  async type(text: string, bind: MacBinding & { allowRed?: boolean }): Promise<MacActionResult> {
    const value = String(text ?? '').replace(/\u0000/g, '');
    if (!value.trim()) return { status: 'FAILED', detail: 'Nothing to type.' };
    if (value.length > MAX_PASTE_CHARS) return { status: 'REFUSED', refusal: 'too_long', detail: `That is ${value.length} characters; I type at most ${MAX_PASTE_CHARS} at a time.` };
    const b = await this.bound(bind);
    if (b.result) return b.result;
    const refusal = typingRefusal(b.front!, { allowRed: bind.allowRed });
    if (refusal) return refusal;
    if (!b.front!.focusSecureKnown) return { status: 'UNAVAILABLE', detail: 'ghost-os cannot tell whether the focused field is a password field; using the accessibility lane instead.' };
    const r = await this.call('type', { app: b.front!.app, text: value });
    return r.ok ? { status: 'OK', detail: `Typed ${value.length} characters into ${b.front!.app}.` } : r.missing ? { status: 'UNAVAILABLE', detail: r.error ?? '' } : { status: 'FAILED', detail: `ghost-os typing failed: ${r.error ?? 'unknown'}` };
  }

  async hotkey(keys: string[], bind: MacBinding): Promise<MacActionResult> {
    const combo = parseKeyCombo(keys);
    if (!combo) return { status: 'FAILED', detail: `I can't parse the key combination ${JSON.stringify(keys)}.` };
    const b = await this.bound(bind);
    if (b.result) return b.result;
    const r = await this.call('hotkey', { app: b.front!.app, keys: combo.canonical.split('+') });
    return r.ok ? { status: 'OK', detail: `Pressed ${combo.canonical} in ${b.front!.app}.` } : r.missing ? { status: 'UNAVAILABLE', detail: r.error ?? '' } : { status: 'FAILED', detail: `ghost-os hotkey failed: ${r.error ?? 'unknown'}` };
  }

  async scroll(direction: 'up' | 'down', amount: number, bind: MacBinding): Promise<MacActionResult> {
    const b = await this.bound(bind);
    if (b.result) return b.result;
    const n = Math.max(1, Math.min(8, Math.round(Number(amount) || 1)));
    const r = await this.call('scroll', { app: b.front!.app, direction, amount: n });
    return r.ok ? { status: 'OK', detail: `Scrolled ${direction} ${n}.` } : r.missing ? { status: 'UNAVAILABLE', detail: r.error ?? '' } : { status: 'FAILED', detail: `ghost-os scroll failed: ${r.error ?? 'unknown'}` };
  }

  // ghost-os can only FOCUS an app that is already running: ghost_focus on a closed app answers
  // "Application 'X' not found" (live, ghost-os 2.2.1, 2026-10-07). Answering that as FAILED stopped the
  // composite cold — FAILED is final there — so "open Calculator" failed for every app not yet running.
  // Launching is LaunchServices' job: UNAVAILABLE hands it to the osascript backend's `open -a`, which
  // launches or focuses, and ghost performed nothing.
  async openApp(): Promise<MacActionResult> { return { status: 'UNAVAILABLE', detail: 'launching an app is not a ghost-os primitive' }; }
  async focusApp(app: string): Promise<MacActionResult> {
    const a = clean(app, 80);
    if (!a) return { status: 'FAILED', detail: 'Which app?' };
    const r = await this.call('focus', { app: a });
    return r.ok ? { status: 'OK', detail: `Switched to ${a}.` } : r.missing ? { status: 'UNAVAILABLE', detail: r.error ?? '' } : { status: 'FAILED', detail: `ghost-os could not focus ${a}: ${r.error ?? 'unknown'}` };
  }
  async quitApp(): Promise<MacActionResult> { return { status: 'UNAVAILABLE', detail: 'quit is not a ghost-os primitive' }; }
  async hideApp(): Promise<MacActionResult> { return { status: 'UNAVAILABLE', detail: 'hide is not a ghost-os primitive' }; }

  async menu(path: string[], bind: MacBinding): Promise<MacActionResult> {
    const parts = (Array.isArray(path) ? path : []).map((p) => clean(p, 80)).filter(Boolean);
    if (parts.length < 2) return { status: 'FAILED', detail: 'A menu path needs at least 2 parts.' };
    const caps = await this.capabilities();
    if (!caps.menu) return { status: 'UNAVAILABLE', detail: 'ghost-os exposes no menu tool' };
    const b = await this.bound(bind);
    if (b.result) return b.result;
    const r = await this.call('menu', { app: b.front!.app, path: parts });
    return r.ok ? { status: 'OK', detail: `Chose ${parts.join(' > ')} in ${b.front!.app}.` } : { status: 'FAILED', detail: `ghost-os menu failed: ${r.error ?? 'unknown'}` };
  }

  async windowClose(bind: MacBinding): Promise<MacActionResult> {
    const b = await this.bound(bind);
    if (b.result) return b.result;
    const r = await this.call('window', { app: b.front!.app, action: 'close' });
    return r.ok ? { status: 'OK', detail: `Closed the front ${b.front!.app} window.` } : r.missing ? { status: 'UNAVAILABLE', detail: r.error ?? '' } : { status: 'FAILED', detail: `ghost-os window close failed: ${r.error ?? 'unknown'}` };
  }

  async media(): Promise<MacActionResult> { return { status: 'UNAVAILABLE', detail: 'media is not a ghost-os primitive' }; }
  async volume(): Promise<MacActionResult> { return { status: 'UNAVAILABLE', detail: 'volume is not a ghost-os primitive' }; }
  async undo(bind: MacBinding): Promise<MacActionResult> { return this.hotkey(['cmd', 'z'], bind); }
  async listShortcuts(): Promise<{ ok: boolean; names: string[]; detail: string }> { return { ok: false, names: [], detail: 'unavailable_in_ghost' }; }
  async runShortcut(): Promise<MacActionResult> { return { status: 'UNAVAILABLE', detail: 'Shortcuts are not a ghost-os primitive' }; }

  async shutdown(): Promise<void> {
    const s = this.session;
    this.tools = null;
    if (s && this.owned) { this.session = null; await s.close(); }
  }

  static outline(nodes: MacNode[]): string { return compactOutline(nodes); }
}
