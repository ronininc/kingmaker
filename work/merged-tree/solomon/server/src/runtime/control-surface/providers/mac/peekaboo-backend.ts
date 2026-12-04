// PEEKABOO BACKEND — Peekaboo (external stdio MCP server, SOLOMON_MAC_HANDS=peekaboo) as a generic MacBackend, in
// place of ghost-os. Governance (tiers, approvals, drift, verify) stays in the mac provider and the authority spine;
// this file only performs primitives, with the shared refusals every backend applies (backend.ts).
//
//  - EXACT-NAME capability map over the advertised tools: inspect_ui, image, click, type, paste, press, scroll, menu,
//    window, app, verify_state, permissions. `agent`, `analyze`, `browser` and `clipboard` are never mapped or called
//    (PEEKABOO_NEVER), so a planner can never reach them: the planner only ever sees the mac.* tool table.
//  - Element matching is Solomon's (matchElements: exact > whole word > substring; a tie asks). Every action re-reads
//    the bound process FRESH (Peekaboo stales a snapshot after one mutation) and addresses the ONE matched element by
//    its id in that snapshot, with the pid as a consistency check — never a server-side text query.
//  - BACKGROUND by nature: Peekaboo 4.9's MCP authority delivers clicks/keys/text to an exact process in place and can
//    neither focus nor cold-launch an app. So pressInBackground/locate/observeProcess are native here; refocus only
//    confirms the bound app is already in front (UNAVAILABLE otherwise, so the osascript lane brings it forward);
//    openApp/focusApp are UNAVAILABLE (LaunchServices / System Events do them), exactly as for ghost-os.
//  - EXTERNAL BROWSER FENCE: no click, keystroke, menu, scroll or window action in Chrome/Safari/…: REFUSED, final
//    (the composite never retries a REFUSED on another backend). The web opens in Solomon's own browser. Sol Ghost
//    (headless + Hands of Horus) is the one exception, for the operator's own Google Chrome only
//    (operator-chrome-fence.ts): a click or typed text there is a governed step at the broker's tier like any app,
//    with Chrome's own refusals on top (password page, chrome:// pages, address bar, browser UI, chords/menus/windows).
//  - Secure fields and credential apps: a secure node is never clicked; typing goes only into a focused field whose
//    secure-ness Peekaboo proves (role description / subrole); otherwise UNAVAILABLE (the AX lane decides).
//  - Accessibility not granted to Peekaboo → available() is false ('accessibility_not_granted'): honest UNAVAILABLE.
//  - SOLOMON_PEEKABOO_SHA256 pins the launch binary (mismatch → UNAVAILABLE 'binary_pin_mismatch').
import {
  bindingMismatch, compactOutline, driftResult, importEvidenceFile, matchElements, MAX_PASTE_CHARS, saveEvidenceImage, typingRefusal,
  type MacActionResult, type MacBackend, type MacBinding, type MacEvidence, type MacFindResult, type MacFrontmost, type MacNode, type MacProcess, type MacProcessSnapshot, type MacTarget,
} from './backend.js';
import { ghostResultImage } from './ghost-backend.js';
import { checkGhostBinaryPin, type GhostControlSession, type GhostControlTool } from '../../../ghost-control-mcp-client.js';
import {
  PEEKABOO_NEVER, PeekabooControlSession, parsePeekabooApps, parsePeekabooTree, peekabooChord, peekabooConfigured, peekabooMeta, peekabooOutcome,
  peekabooSecureKnown, peekabooText, resolvePeekabooCommand, sameAppName, stripBidi, type PeekabooTree,
} from '../../../peekaboo-hands-client.js';
import { isExternalBrowserApp } from '../../../mac-control-intent.js';
import { chromeDriveRefusal, isOperatorChromeApp, operatorChromeDriveEnabled, type ChromeDriveKind } from '../../../operator-chrome-fence.js';

export const PEEKABOO_CAPABILITIES = Object.freeze({
  inspect: 'inspect_ui', image: 'image', click: 'click', type: 'type', paste: 'paste', press: 'press', scroll: 'scroll',
  menu: 'menu', window: 'window', app: 'app', verify: 'verify_state', permissions: 'permissions',
});
export type PeekabooCapability = keyof typeof PEEKABOO_CAPABILITIES;

const clean = (v: unknown, max = 240): string => stripBidi(v).replace(/[\r\n\t]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
const addrNorm = (s: string | undefined | null): string => stripBidi(s).normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim();
const SCROLLABLE = ['AXScrollArea', 'AXWebArea', 'AXTable', 'AXOutline', 'AXList', 'AXTextArea'];

/** The frontmost app as Peekaboo reports it, and whether its focused field can be proven secure or not. */
export interface PeekabooFrontmost extends MacFrontmost { focusSecureKnown: boolean; focusedRef?: string }

export interface PeekabooBackendOptions {
  /** Create a session (default: new PeekabooControlSession() from SOLOMON_PEEKABOO_MCP_CMD). */
  sessionFactory?: () => GhostControlSession;
  /** Use an externally owned session (not closed by shutdown()). */
  session?: GhostControlSession;
}

export class PeekabooMacBackend implements MacBackend {
  readonly kind = 'peekaboo' as const;
  private session: GhostControlSession | null;
  private readonly owned: boolean;
  private readonly factory: () => GhostControlSession;
  private tools: GhostControlTool[] | null = null;
  private lastError: string | null = null;
  private permission: { accessibility: boolean; screenRecording: boolean } | null = null;

  constructor(opts: PeekabooBackendOptions = {}) {
    this.factory = opts.sessionFactory ?? (() => new PeekabooControlSession());
    this.session = opts.session ?? null;
    this.owned = !opts.session;
  }

  /** Selected + installed, and the pin state of the launch binary — without spawning anything. */
  static configured(env: NodeJS.ProcessEnv = process.env): { configured: boolean; pin: ReturnType<typeof checkGhostBinaryPin> } {
    return { configured: peekabooConfigured(env), pin: checkGhostBinaryPin(resolvePeekabooCommand(env), env, 'SOLOMON_PEEKABOO_SHA256') };
  }

  private async ensure(): Promise<GhostControlSession | null> {
    if (!this.session) this.session = this.factory();
    if (!this.session.available) { this.lastError = 'not_configured'; return null; }
    const ok = await this.session.start();
    if (!ok) { this.lastError = this.session.lastError ?? 'handshake_failed'; if (this.owned) { await this.session.close(); this.session = null; } return null; }
    if (!this.tools) this.tools = await this.session.listTools();
    return this.session;
  }

  /** The exact-name capability map (PROHIBITED tools and agent/analyze/browser/clipboard never mapped). */
  async capabilities(): Promise<Partial<Record<PeekabooCapability, string>>> {
    if (!(await this.ensure())) return {};
    const names = new Set((this.tools ?? []).filter((t) => t.role !== 'PROHIBITED' && !PEEKABOO_NEVER.has(t.name)).map((t) => t.name));
    const map: Partial<Record<PeekabooCapability, string>> = {};
    for (const [cap, name] of Object.entries(PEEKABOO_CAPABILITIES) as Array<[PeekabooCapability, string]>) if (names.has(name)) map[cap] = name;
    return map;
  }

  private async call(cap: PeekabooCapability, args: Record<string, unknown>): Promise<{ ok: boolean; result?: unknown; error?: string; missing?: boolean }> {
    const caps = await this.capabilities();
    const name = caps[cap];
    if (!name) return { ok: false, missing: true, error: this.lastError ?? `Hands of Horus exposes no ${PEEKABOO_CAPABILITIES[cap]}` };
    return this.session!.call(name, args);
  }

  /** A mutating call's result as a MacActionResult: dispatched = OK; nothing dispatched = UNAVAILABLE (nothing done). */
  private async act(cap: PeekabooCapability, args: Record<string, unknown>, ok: string, what: string): Promise<MacActionResult> {
    const r = await this.call(cap, args);
    if (r.missing) return { status: 'UNAVAILABLE', detail: r.error ?? '' };
    const o = peekabooOutcome(r);
    if (o.outcome === 'confirmed' || o.outcome === 'dispatched') return { status: 'OK', detail: ok, data: { peekaboo: o.outcome } };
    if (o.outcome === 'not_dispatched') return { status: 'UNAVAILABLE', detail: `Hands of Horus did not ${what}: ${o.detail || 'refused'}` };
    return { status: 'FAILED', detail: `Hands of Horus ${what} failed after it may have started: ${o.detail || 'unknown'}` };
  }

  async available(): Promise<{ ok: boolean; detail: string }> {
    const { configured, pin } = PeekabooMacBackend.configured();
    if (!configured) return { ok: false, detail: 'hands_of_horus_not_configured' };
    if (pin.state === 'mismatch') return { ok: false, detail: 'binary_pin_mismatch' };
    if (pin.state === 'unreadable') return { ok: false, detail: pin.detail };
    return this.liveAvailability(pin.state === 'pinned');
  }

  /** Session up + Accessibility granted to Peekaboo (its permissions tool); the configured() gate is the caller's. */
  async liveAvailability(pinned = false): Promise<{ ok: boolean; detail: string }> {
    if (!(await this.ensure())) return { ok: false, detail: this.lastError ?? 'hands_of_horus_unavailable' };
    if (!this.permission) {
      const r = await this.call('permissions', {});
      const meta = peekabooMeta(r.result);
      if (r.ok && typeof meta.accessibility === 'boolean') this.permission = { accessibility: meta.accessibility, screenRecording: meta.screen_recording === true };
    }
    if (this.permission && !this.permission.accessibility) return { ok: false, detail: 'accessibility_not_granted' };
    const screen = this.permission && !this.permission.screenRecording ? ', no screen recording' : '';
    return { ok: true, detail: `Hands of Horus live (${pinned ? 'pinned' : 'unpinned'}${screen})` };
  }

  // ── Reads ────────────────────────────────────────────────────────────────────────────────────────

  private async inspect(appTarget: string, fresh = true): Promise<PeekabooTree | null> {
    const r = await this.call('inspect', { app_target: appTarget, include_elements: true, ...(fresh ? { fresh: true } : {}) });
    return r.ok ? parsePeekabooTree(r.result) : null;
  }

  private frontOf(tree: PeekabooTree): PeekabooFrontmost {
    const focused = tree.nodes.filter((n) => n.focused);
    const f = focused.length === 1 ? focused[0] : undefined;
    const raw = f ? tree.raw.get(f.ref) : undefined;
    return {
      app: tree.app, pid: tree.pid, window: tree.window,
      focusedRole: f?.role, focusedSecure: f?.secure === true,
      focusSecureKnown: !!raw && peekabooSecureKnown(raw), focusedRef: f?.ref,
    };
  }

  async frontmost(): Promise<PeekabooFrontmost | null> {
    const tree = await this.inspect('frontmost');
    return tree && tree.app ? this.frontOf(tree) : null;
  }

  async observe(opts: { app?: string } = {}): Promise<MacNode[]> {
    return (await this.inspect(clean(opts.app, 80) || 'frontmost'))?.nodes ?? [];
  }

  async find(query: { label: string; role?: string; app?: string }): Promise<MacFindResult> {
    return matchElements(await this.observe({ app: query.app }), query);
  }

  private async runningApps(): Promise<Array<{ name: string; pid: number; active: boolean }>> {
    const r = await this.call('app', { action: 'list' });
    return r.ok ? parsePeekabooApps(peekabooText(r.result)) : [];
  }

  async listApps(): Promise<string[]> { return [...new Set((await this.runningApps()).map((a) => clean(a.name, 80)).filter(Boolean))]; }

  async screenshot(): Promise<MacEvidence> {
    const r = await this.call('image', { app_target: 'frontmost', format: 'data' });
    if (!r.ok) return { ok: false, detail: r.error ?? (peekabooText(r.result) || 'screenshot_failed').slice(0, 200) };
    const img = ghostResultImage(r.result);
    if (img) { const saved = saveEvidenceImage('peekaboo-screen', img.data, img.mimeType); return { ok: true, path: saved.path, url: saved.url, detail: 'captured' }; }
    const path = (peekabooText(r.result).match(/(\/[^\s"']+\.(?:png|jpe?g))/i) ?? [])[1] ?? '';
    const imported = importEvidenceFile('peekaboo-screen', path);
    return imported ? { ok: true, path: imported.path, url: imported.url, detail: 'captured' } : { ok: false, detail: 'Hands of Horus returned no image' };
  }

  async ocr(): Promise<{ ok: boolean; text: string; detail: string }> { return { ok: false, text: '', detail: 'unavailable_in_peekaboo' }; }

  // ── Binding ──────────────────────────────────────────────────────────────────────────────────────

  /** Peekaboo cannot bring an app forward. OK when the bound app (same pid) is already in front; UNAVAILABLE otherwise. */
  async refocus(bind: MacBinding): Promise<MacActionResult> {
    const front = await this.frontmost();
    if (!front) return { status: 'UNAVAILABLE', detail: 'The frontmost app could not be read, so nothing was done.' };
    if (!bindingMismatch(front, bind)) return { status: 'OK', detail: `${front.app} is in front.`, data: { refocused: false } };
    return { status: 'UNAVAILABLE', detail: 'Hands of Horus acts in the background and cannot bring an app forward' };
  }

  /** The acting step's target: the bound app must be the front app (the provider brought it there). */
  private async bound(bind: MacBinding): Promise<{ front?: PeekabooFrontmost; chrome?: boolean; result?: MacActionResult }> {
    const front = await this.frontmost();
    if (!front) return { result: { status: 'UNAVAILABLE', detail: 'Hands of Horus cannot report the frontmost app.' } };
    const drift = bindingMismatch(front, bind);
    if (drift) return { result: driftResult(drift) };
    if (isExternalBrowserApp(front.app)) {
      if (!this.operatorChrome(front.app)) return { result: this.browserRefusal(front.app) };
      return { front, chrome: true };
    }
    return { front };
  }

  /** Sol Ghost acting in the operator's own Google Chrome (every other browser, and the window app, stay fenced). */
  private operatorChrome(app: string): boolean { return operatorChromeDriveEnabled() && isOperatorChromeApp(app); }

  private chromeRefusal(nodes: MacNode[], kind: ChromeDriveKind, target?: MacNode | null): MacActionResult | null {
    const why = chromeDriveRefusal({ nodes, kind, target });
    return why ? { status: 'REFUSED', refusal: 'PROHIBITED', detail: why } : null;
  }

  private browserRefusal(app: string): MacActionResult {
    return { status: 'REFUSED', refusal: 'PROHIBITED', detail: `I don't click or type in outside web browsers (${app}); the web opens in Solomon's own browser.` };
  }

  /** A fresh read of one pid, which must still be that pid (and app). */
  private async processTree(pid: number, app?: string): Promise<{ tree?: PeekabooTree; result?: MacActionResult }> {
    const tree = await this.inspect(`PID:${pid}`);
    if (!tree) return { result: driftResult(`pid ${pid} could not be read`) };
    if (tree.pid !== null && tree.pid !== pid) return { result: driftResult(`read pid ${tree.pid}, not ${pid}`) };
    if (app && tree.app && !sameAppName(tree.app, app)) return { result: driftResult(`pid ${pid} is ${tree.app}, not ${app}`) };
    if (!tree.snapshot) return { result: { status: 'UNAVAILABLE', detail: 'Hands of Horus returned no snapshot to act against.' } };
    return { tree };
  }

  /**
   * Re-bind a target in a FRESH tree: a ref from this backend must still name an element with the same label and
   * role (ids are snapshot positions); otherwise the label + role must match exactly one element.
   */
  private rebind(tree: PeekabooTree, target: MacTarget): { node?: MacNode; result?: MacActionResult } {
    if (target.ref && target.ref.startsWith('pkb:')) {
      const node = tree.nodes.find((n) => n.ref === target.ref);
      const want = addrNorm(target.label);
      if (!node || (want && addrNorm(node.label) !== want && addrNorm(node.description) !== want) || (target.role && addrNorm(node.role) !== addrNorm(target.role))) {
        return { result: { status: 'REFUSED', refusal: 'target_drift', detail: 'The screen changed since I showed you; nothing was clicked.' } };
      }
      return { node };
    }
    const found = matchElements(tree.nodes, { label: target.label ?? '', role: target.role });
    if (found.status === 'AMBIGUOUS') return { result: { status: 'NEEDS_DISAMBIGUATION', detail: `More than one control matches "${target.label}". Which one?`, candidates: found.candidates } };
    if (found.status === 'NOT_FOUND') return { result: { status: 'NEEDS_DISAMBIGUATION', detail: `I can't find "${target.label}" on screen.`, candidates: found.candidates } };
    return { node: found.node };
  }

  private async clickIn(tree: PeekabooTree, target: MacTarget, pid: number, where: string, chrome = false): Promise<MacActionResult> {
    const b = this.rebind(tree, target);
    if (b.result) return b.result;
    const node = b.node!;
    if (node.secure) return { status: 'REFUSED', refusal: 'PROHIBITED', detail: 'That is a secure (password) field. I never act on it; you have to.' };
    if (chrome) { const refused = this.chromeRefusal(tree.nodes, 'click', node); if (refused) return refused; }
    const raw = tree.raw.get(node.ref)!;
    const r = await this.act('click', { on: raw.id, snapshot: tree.snapshot, pid }, `Clicked "${node.label}" in ${where}.`, `click "${node.label}"`);
    return r.status === 'OK' ? { ...r, matched: node } : r;
  }

  // ── Actions ──────────────────────────────────────────────────────────────────────────────────────

  async click(target: MacTarget, bind: MacBinding): Promise<MacActionResult> {
    const b = await this.bound({ ...bind, app: bind.app ?? (clean(target.app, 80) || undefined) });
    if (b.result) return b.result;
    if (b.front!.pid === null) return { status: 'UNAVAILABLE', detail: 'Hands of Horus did not report the front app\'s pid.' };
    const p = await this.processTree(b.front!.pid, b.front!.app);
    if (p.result) return p.result;
    return this.clickIn(p.tree!, target, b.front!.pid, b.front!.app, b.chrome === true);
  }

  async type(text: string, bind: MacBinding & { allowRed?: boolean }): Promise<MacActionResult> {
    const value = String(text ?? '').replace(/\u0000/g, '');
    if (!value.trim()) return { status: 'FAILED', detail: 'Nothing to type.' };
    if (value.length > MAX_PASTE_CHARS) return { status: 'REFUSED', refusal: 'too_long', detail: `That is ${value.length} characters; I type at most ${MAX_PASTE_CHARS} at a time.` };
    const b = await this.bound(bind);
    if (b.result) return b.result;
    const refusal = typingRefusal(b.front!, { allowRed: bind.allowRed });
    if (refusal) return refusal;
    if (b.front!.pid === null) return { status: 'UNAVAILABLE', detail: 'Hands of Horus did not report the front app\'s pid.' };
    const p = await this.processTree(b.front!.pid, b.front!.app);
    if (p.result) return p.result;
    // The focus is read again in the very snapshot the keystrokes are pinned to.
    const front = this.frontOf(p.tree!);
    if (front.focusedSecure) return { status: 'REFUSED', refusal: 'PROHIBITED', detail: 'The focused field is a secure (password) field. I never type into it; you have to.' };
    if (!front.focusedRef || !front.focusSecureKnown) return { status: 'UNAVAILABLE', detail: 'Hands of Horus cannot tell which field has focus, or whether it is a password field; using the accessibility lane instead.' };
    if (b.chrome) { const refused = this.chromeRefusal(p.tree!.nodes, 'type', p.tree!.nodes.find((n) => n.ref === front.focusedRef)); if (refused) return refused; }
    const raw = p.tree!.raw.get(front.focusedRef)!;
    return this.act('type', { snapshot: p.tree!.snapshot, on: raw.id, text: value }, `Typed ${value.length} characters into ${b.front!.app}.`, 'type');
  }

  async hotkey(keys: string[], bind: MacBinding): Promise<MacActionResult> {
    const chord = peekabooChord(keys);
    if (!chord) return { status: 'FAILED', detail: `I can't parse the key combination ${JSON.stringify(keys)}.` };
    const b = await this.bound(bind);
    if (b.result) return b.result;
    if (b.chrome) return this.chromeRefusal([], 'hotkey')!;
    if (b.front!.pid === null) return { status: 'UNAVAILABLE', detail: 'Hands of Horus did not report the front app\'s pid.' };
    const p = await this.processTree(b.front!.pid, b.front!.app);
    if (p.result) return p.result;
    return this.act('press', { keys: [chord], snapshot: p.tree!.snapshot }, `Pressed ${chord} in ${b.front!.app}.`, `press ${chord}`);
  }

  async scroll(direction: 'up' | 'down', amount: number, bind: MacBinding): Promise<MacActionResult> {
    const b = await this.bound(bind);
    if (b.result) return b.result;
    if (b.front!.pid === null) return { status: 'UNAVAILABLE', detail: 'Hands of Horus did not report the front app\'s pid.' };
    const p = await this.processTree(b.front!.pid, b.front!.app);
    if (p.result) return p.result;
    const area = p.tree!.nodes.find((n) => SCROLLABLE.includes(n.role));
    if (!area) return { status: 'UNAVAILABLE', detail: 'Hands of Horus found nothing scrollable in the front window.' };
    const n = Math.max(1, Math.min(8, Math.round(Number(amount) || 1)));
    return this.act('scroll', { direction, amount: n, on: p.tree!.raw.get(area.ref)!.id, snapshot: p.tree!.snapshot }, `Scrolled ${direction} ${n}.`, 'scroll');
  }

  async openApp(): Promise<MacActionResult> { return { status: 'UNAVAILABLE', detail: 'Hands of Horus cannot cold-launch an app (background-only authority)' }; }
  async focusApp(): Promise<MacActionResult> { return { status: 'UNAVAILABLE', detail: 'Hands of Horus cannot bring an app forward (background-only authority)' }; }

  async quitApp(app: string): Promise<MacActionResult> {
    const a = clean(app, 80);
    if (!a) return { status: 'FAILED', detail: 'Which app?' };
    return this.act('app', { action: 'quit', name: a, force: false }, `Asked ${a} to quit.`, `quit ${a}`);
  }

  async hideApp(app: string): Promise<MacActionResult> {
    const a = clean(app, 80);
    if (!a) return { status: 'FAILED', detail: 'Which app?' };
    return this.act('app', { action: 'hide', name: a }, `Hid ${a}.`, `hide ${a}`);
  }

  async menu(path: string[], bind: MacBinding): Promise<MacActionResult> {
    const parts = (Array.isArray(path) ? path : []).map((p) => clean(p, 80)).filter(Boolean);
    if (parts.length < 2) return { status: 'FAILED', detail: 'A menu path needs at least 2 parts.' };
    const caps = await this.capabilities();
    if (!caps.menu) return { status: 'UNAVAILABLE', detail: 'Hands of Horus exposes no menu tool' };
    const b = await this.bound(bind);
    if (b.result) return b.result;
    if (b.chrome) return this.chromeRefusal([], 'menu')!;
    const app = b.front!.pid !== null ? `PID:${b.front!.pid}` : b.front!.app;
    return this.act('menu', { action: 'click', app, path: parts.join(' > ') }, `Chose ${parts.join(' > ')} in ${b.front!.app}.`, `choose ${parts.join(' > ')}`);
  }

  async windowClose(bind: MacBinding): Promise<MacActionResult> {
    const b = await this.bound(bind);
    if (b.result) return b.result;
    if (b.chrome) return this.chromeRefusal([], 'window')!;
    const app = b.front!.pid !== null ? `PID:${b.front!.pid}` : b.front!.app;
    return this.act('window', { action: 'close', app, ...(b.front!.window ? { title: b.front!.window } : {}) }, `Closed the front ${b.front!.app} window.`, 'close the window');
  }

  // ── Background (native to Peekaboo) ─────────────────────────────────────────────────────────────

  async locate(bind: MacBinding): Promise<{ proc?: MacProcess; result?: MacActionResult }> {
    const apps = await this.runningApps();
    if (!apps.length) return { result: { status: 'UNAVAILABLE', detail: 'Hands of Horus could not list the running apps.' } };
    let hit: { name: string; pid: number } | undefined;
    if (typeof bind.pid === 'number') {
      hit = apps.find((a) => a.pid === bind.pid);
      if (!hit) return { result: driftResult(`${bind.app ?? 'the app'} (pid ${bind.pid}) is no longer running`) };
      if (bind.app && !sameAppName(hit.name, bind.app)) return { result: driftResult(`pid ${bind.pid} is ${hit.name}, not ${bind.app}`) };
    } else {
      const named = apps.filter((a) => sameAppName(a.name, bind.app));
      if (!named.length) return { result: driftResult(`${bind.app ?? 'the app'} is not running`) };
      if (named.length > 1) return { result: { status: 'UNAVAILABLE', detail: `more than one ${bind.app} is running` } };
      hit = named[0];
    }
    const front = await this.frontmost();
    return { proc: { app: clean(hit.name, 80), pid: hit.pid, frontmost: !!front && front.pid === hit.pid } };
  }

  async observeProcess(proc: MacProcess): Promise<MacProcessSnapshot | null> {
    const tree = await this.inspect(`PID:${proc.pid}`);
    if (!tree) return null;
    return { proc: { app: tree.app || proc.app, pid: tree.pid ?? proc.pid, frontmost: proc.frontmost }, window: tree.window, nodes: tree.nodes };
  }

  async pressInBackground(target: MacTarget, proc: MacProcess): Promise<MacActionResult> {
    const chrome = isExternalBrowserApp(proc.app);
    if (chrome && !this.operatorChrome(proc.app)) return this.browserRefusal(proc.app);
    const p = await this.processTree(proc.pid, proc.app);
    if (p.result) return p.result;
    const r = await this.clickIn(p.tree!, target, proc.pid, proc.app, chrome);
    // Peekaboo accepted the delivery (confirmed or dispatched-unverified): acknowledged. Whether it landed is the
    // provider's re-read of this same pid, never Peekaboo's word.
    return r.status === 'OK' ? { ...r, data: { acknowledged: true, peekaboo: (r.data as { peekaboo?: string } | undefined)?.peekaboo } } : r;
  }

  async media(): Promise<MacActionResult> { return { status: 'UNAVAILABLE', detail: 'media is not a Hands of Horus primitive' }; }
  async volume(): Promise<MacActionResult> { return { status: 'UNAVAILABLE', detail: 'volume is not a Hands of Horus primitive' }; }
  async undo(bind: MacBinding): Promise<MacActionResult> { return this.hotkey(['cmd', 'z'], bind); }
  async listShortcuts(): Promise<{ ok: boolean; names: string[]; detail: string }> { return { ok: false, names: [], detail: 'unavailable_in_peekaboo' }; }
  async runShortcut(): Promise<MacActionResult> { return { status: 'UNAVAILABLE', detail: 'Shortcuts are not a Hands of Horus primitive' }; }

  async shutdown(): Promise<void> {
    const s = this.session;
    this.tools = null;
    this.permission = null;
    if (s && this.owned) { this.session = null; await s.close(); }
  }

  static outline(nodes: MacNode[]): string { return compactOutline(nodes); }
}
