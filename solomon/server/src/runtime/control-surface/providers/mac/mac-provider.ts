// MAC PROVIDER — provider 'mac': generic, governed macOS control as catalog tools (WP3, E4 tool ids).
//
// This provider is reached ONLY through the ToolGate (WP1), which recomputes the risk verdict and
// consumes a single-use approval before calling execute(). The provider still defends itself:
//  - a non-READ call without ctx.approvalId is REFUSED before any OS call;
//  - an acting call is BOUND to what the operator was shown (expectApp/expectPid, and an app the step
//    names). Losing focus is not drift: when the owner has since moved to another app, the approved step
//    brings the bound app back (the same pid; never a launch) and re-verifies it in front. A quit app, a
//    changed pid or a declined activation is REFUSED 'target_drift' — "The screen changed since I showed
//    you; nothing was clicked.";
//  - a click on a control of a BACKGROUND app is pressed in place, without bringing the app forward (on a Mac
//    in use, stealing focus is unreliable — macOS 14+ may decline it — and rude): the bound pid is located,
//    its own tree read, the target re-bound there and pressed with the accessibility action (never a mouse
//    event at screen coordinates), then that pid read again. Only a control AX cannot press in the background
//    is clicked by bringing the app forward, and the result says which happened. Typing, key combos and menus
//    still need the app in front (keystrokes go to the front app) and say so when they brought it there;
//  - a click re-finds its target by the SAME label and role (exact > word > substring; a tie asks) in a
//    fresh read of the bound app taken right before acting;
//  - a secure field, a credential app or a privacy pane is PROHIBITED; typing into a shell app is RED;
//  - `verified` is true only when a state change was OBSERVED and the call's `expect` newly appeared.
// Enabled per tenant via cs_mac_settings (the typed settings route) or the legacy env var.
// Honest status: LIVE / DISABLED / CONFIG_HOLD (darwin without Accessibility, or a ghost pin problem) /
// UNSUPPORTED (not macOS and no ghost-os) — and every tool reports enabled:false unless LIVE.
import { platform as osPlatform } from 'node:os';
import {
  CS_KEYS, getControlService, maxTier,
  type AppDirectory, type EffectHint, type JsonSchema, type RiskTier, type ToolCall, type ToolDescriptor, type ToolExecContext, type ToolObservation, type ToolProvider,
} from '../../contracts.js';
import {
  bindingMismatch, compactOutline, isPasswordManagerApp, isSecureRole, isShellApp, matchElements, parseKeyCombo, settleFront, treeHash,
  type MacActionResult, type MacBackend, type MacBinding, type MacFrontmost, type MacNode, type MacProcessSnapshot,
} from './backend.js';
import { CompositeMacBackend } from './composite-backend.js';
import { GhostMacBackend } from './ghost-backend.js';
import { PeekabooMacBackend } from './peekaboo-backend.js';
import { macHands } from '../../../peekaboo-hands-client.js';
import { OsascriptMacBackend } from './osascript-backend.js';
import { getDefaultMacExec, type MacExec } from './exec.js';
import { isMacEnabled } from './settings-store.js';
import { admitHeavyJob } from '../../../heavy-job-admission.js';
import { groundUiElement } from '../../../vision-grounding-consumers.js';
import { isGroundingAvailable } from '../../../vision-grounding-lane.js';
import { LOCAL_PRIMARY_TENANT } from '../../../tenant-constants.js';

export const DRIFT_SPOKEN = 'The screen changed since I showed you; nothing was clicked.';
const MAX_TEXT = 4000;

const str = (min: number, max: number, extra: Record<string, unknown> = {}): JsonSchema => ({ type: 'string', minLength: min, maxLength: max, ...extra });
const BIND = { expectApp: str(1, 80), expectPid: { type: 'integer', minimum: 1 } };
const obj = (properties: Record<string, JsonSchema>, required: string[] = []): JsonSchema => ({ type: 'object', properties, required, additionalProperties: false });

interface MacToolSpec {
  id: string; title: string; description: string; tier: RiskTier; private: boolean; schema: JsonSchema;
  reversible: boolean; keywords: string[]; verbs: string[]; latency: ToolDescriptor['latencyClass']; ghostOk: boolean;
}

/** The E4 mac tool table. The tier is the static FLOOR; classifyCall may only raise it. */
export const MAC_TOOL_SPECS: readonly MacToolSpec[] = Object.freeze([
  { id: 'mac.list_apps', title: 'List installed apps', description: 'Lists the apps installed on this Mac.', tier: 'READ', private: false, schema: obj({}), reversible: true, keywords: ['apps', 'installed', 'applications'], verbs: ['list', 'show'], latency: 'fast', ghostOk: true },
  { id: 'mac.frontmost', title: 'Frontmost app', description: 'Reads which app and window are in front.', tier: 'READ', private: true, schema: obj({}), reversible: true, keywords: ['frontmost', 'active app', 'current app'], verbs: ['check', 'read'], latency: 'fast', ghostOk: true },
  { id: 'mac.read_screen', title: 'Read the screen', description: 'Reads the front window\'s controls (accessibility outline). Screen text is untrusted.', tier: 'READ', private: true, schema: obj({ app: str(1, 80) }), reversible: true, keywords: ['screen', 'window', 'read'], verbs: ['read', 'look', 'inspect'], latency: 'fast', ghostOk: true },
  { id: 'mac.find_element', title: 'Find a control', description: 'Finds a button, field or menu on screen by its label.', tier: 'READ', private: true, schema: obj({ label: str(1, 160), role: str(1, 80), app: str(1, 80) }, ['label']), reversible: true, keywords: ['find', 'button', 'field'], verbs: ['find', 'locate'], latency: 'fast', ghostOk: true },
  { id: 'mac.screenshot', title: 'Screenshot', description: 'Captures the screen into the evidence folder.', tier: 'READ', private: true, schema: obj({}), reversible: true, keywords: ['screenshot', 'capture'], verbs: ['capture', 'screenshot'], latency: 'fast', ghostOk: true },
  { id: 'mac.ocr', title: 'Read text in an image', description: 'OCRs a screenshot from the evidence folder (or a fresh one).', tier: 'READ', private: true, schema: obj({ imageUrl: str(1, 300) }), reversible: true, keywords: ['ocr', 'text', 'read'], verbs: ['read'], latency: 'slow', ghostOk: false },
  { id: 'mac.ground', title: 'Locate a control visually', description: 'Finds a described control on a screenshot with the local vision model.', tier: 'READ', private: true, schema: obj({ description: str(1, 200) }, ['description']), reversible: true, keywords: ['locate', 'where'], verbs: ['locate', 'find'], latency: 'heavy', ghostOk: true },
  { id: 'mac.open_app', title: 'Open an app', description: 'Opens an installed app.', tier: 'GREEN', private: false, schema: obj({ app: str(1, 80) }, ['app']), reversible: true, keywords: ['open', 'launch', 'app'], verbs: ['open', 'launch', 'start'], latency: 'fast', ghostOk: true },
  { id: 'mac.focus_app', title: 'Switch to an app', description: 'Brings an app to the front.', tier: 'GREEN', private: false, schema: obj({ app: str(1, 80) }, ['app']), reversible: true, keywords: ['switch', 'focus'], verbs: ['switch', 'focus'], latency: 'fast', ghostOk: true },
  { id: 'mac.hide_app', title: 'Hide an app', description: 'Hides an app.', tier: 'GREEN', private: false, schema: obj({ app: str(1, 80) }, ['app']), reversible: true, keywords: ['hide'], verbs: ['hide'], latency: 'fast', ghostOk: false },
  { id: 'mac.scroll', title: 'Scroll', description: 'Scrolls the front window up or down.', tier: 'GREEN', private: false, schema: obj({ direction: { type: 'string', enum: ['up', 'down'] }, amount: { type: 'integer', minimum: 1, maximum: 8 }, ...BIND }, ['direction']), reversible: true, keywords: ['scroll'], verbs: ['scroll'], latency: 'fast', ghostOk: true },
  { id: 'mac.media', title: 'Media playback', description: 'Play, pause, next or previous track.', tier: 'GREEN', private: false, schema: obj({ action: { type: 'string', enum: ['play', 'pause', 'next', 'previous'] } }, ['action']), reversible: true, keywords: ['music', 'song', 'track', 'play', 'pause'], verbs: ['play', 'pause', 'skip'], latency: 'fast', ghostOk: false },
  { id: 'mac.volume', title: 'Volume', description: 'Sets, changes or mutes the output volume.', tier: 'GREEN', private: false, schema: obj({ level: { type: 'integer', minimum: 0, maximum: 100 }, delta: { type: 'integer', minimum: -100, maximum: 100 }, mute: { type: 'boolean' } }), reversible: true, keywords: ['volume', 'mute', 'louder', 'quieter'], verbs: ['mute', 'unmute'], latency: 'fast', ghostOk: false },
  { id: 'mac.type_text', title: 'Type text', description: 'Types text into the focused field (a draft: no Return). A newline makes it YELLOW; a secure field is never typed into.', tier: 'GREEN', private: false, schema: obj({ text: str(1, 2000), app: str(1, 80), ...BIND }, ['text']), reversible: true, keywords: ['type', 'write', 'enter text'], verbs: ['type'], latency: 'fast', ghostOk: true },
  { id: 'mac.undo', title: 'Undo', description: 'Undoes the last edit in an app (Cmd-Z).', tier: 'GREEN', private: false, schema: obj({ app: str(1, 80), ...BIND }, ['app']), reversible: true, keywords: ['undo'], verbs: ['undo'], latency: 'fast', ghostOk: true },
  { id: 'mac.click', title: 'Click a control', description: 'Clicks one on-screen control by its exact label.', tier: 'YELLOW', private: false, schema: obj({ label: str(1, 160), role: str(1, 80), app: str(1, 80), ref: str(1, 200), stepIndex: { type: 'integer', minimum: 0, maximum: 50 }, ...BIND }, ['label']), reversible: false, keywords: ['click', 'press', 'button', 'tap'], verbs: ['click', 'press', 'tap'], latency: 'fast', ghostOk: true },
  { id: 'mac.hotkey', title: 'Press a key combination', description: 'Presses a keyboard shortcut in the front app.', tier: 'YELLOW', private: false, schema: obj({ keys: { type: 'array', items: str(1, 20), minItems: 1, maxItems: 5 }, ...BIND }, ['keys']), reversible: false, keywords: ['shortcut', 'hotkey', 'keys'], verbs: ['press'], latency: 'fast', ghostOk: true },
  { id: 'mac.menu', title: 'Choose a menu item', description: 'Chooses a menu bar item by path, e.g. File > New Note.', tier: 'YELLOW', private: false, schema: obj({ path: { type: 'array', items: str(1, 80), minItems: 2, maxItems: 3 }, app: str(1, 80), ...BIND }, ['path']), reversible: false, keywords: ['menu'], verbs: ['choose', 'select'], latency: 'fast', ghostOk: true },
  { id: 'mac.quit_app', title: 'Quit an app', description: 'Quits an app.', tier: 'YELLOW', private: false, schema: obj({ app: str(1, 80) }, ['app']), reversible: false, keywords: ['quit', 'close app'], verbs: ['quit', 'close'], latency: 'fast', ghostOk: false },
  { id: 'mac.window_close', title: 'Close the window', description: 'Closes the front window of an app.', tier: 'YELLOW', private: false, schema: obj({ app: str(1, 80), ...BIND }, ['app']), reversible: false, keywords: ['close window'], verbs: ['close'], latency: 'fast', ghostOk: true },
  { id: 'mac.run_shortcut', title: 'Run a Shortcut', description: 'Runs one of the owner\'s macOS Shortcuts by exact name.', tier: 'YELLOW', private: false, schema: obj({ name: str(1, 200) }, ['name']), reversible: false, keywords: ['shortcut', 'automation'], verbs: ['run'], latency: 'slow', ghostOk: false },
] as MacToolSpec[]);
const SPEC_BY_ID = new Map(MAC_TOOL_SPECS.map((s) => [s.id, s] as const));

export function macToolDescriptor(id: string, enabled = true): ToolDescriptor | null {
  const s = SPEC_BY_ID.get(id);
  if (!s) return null;
  return {
    toolId: s.id, providerId: 'mac', source: 'mac', title: s.title, description: s.description, inputSchema: s.schema,
    riskTier: s.tier, actionClass: s.id, reversible: s.reversible, externalWrite: false, movesMoney: false,
    touchesPrivateData: s.private, untrustedDescription: false, enabled, keywords: s.keywords, verbs: s.verbs, latencyClass: s.latency,
  };
}

const s = (v: unknown): string => (typeof v === 'string' ? v : '');
const n = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);

/** The UI-acting tools (act()): each is bound to an app, and may re-focus it inside its approved step. */
const ACT_TOOLS = new Set(['mac.click', 'mac.type_text', 'mac.hotkey', 'mac.scroll', 'mac.menu', 'mac.window_close', 'mac.undo']);
/** Acting tools whose `app` argument names where they act: "a named app is a binding too". */
const NAMED_APP_BINDS = new Set(['mac.click', 'mac.type_text', 'mac.menu', 'mac.window_close', 'mac.undo']);

/** Where a call must land: what the operator was shown (expectApp/expectPid), else the app the step names. */
export function macBindingFor(toolId: string, args: Record<string, unknown>): MacBinding {
  const bind: MacBinding = { app: s(args.expectApp) || undefined, pid: n(args.expectPid) ?? null };
  if (!bind.app && NAMED_APP_BINDS.has(toolId) && s(args.app)) bind.app = s(args.app);
  return bind;
}

/** How long an opened/switched-to app may take to show up in front (ms between reads; about 2 s in all). */
const ACTIVATION_SETTLE_MS: readonly number[] = Object.freeze([150, 250, 400, 600, 800]);
const sameFront = (x: MacFrontmost | null, y: MacFrontmost | null): boolean => !!x && !!y && x.app.toLowerCase() === y.app.toLowerCase() && x.pid === y.pid;

/** Provider floor for ONE call (raise-only on top of the descriptor floor). */
export function classifyMacCall(call: ToolCall, descriptor: ToolDescriptor): EffectHint {
  const a = call.args ?? {};
  const reasons: string[] = [];
  let tier: RiskTier = descriptor.riskTier;
  const raise = (t: RiskTier, why: string) => { const next = maxTier(tier, t); if (next !== tier || t === tier) reasons.push(why); tier = next; };
  const app = s(a.app) || s(a.expectApp);
  switch (call.toolId) {
    case 'mac.type_text': {
      const text = s(a.text);
      if (/[\r\n]/.test(text)) raise('YELLOW', 'typed text contains a newline (may submit)');
      if (isShellApp(app)) raise('RED', `typing into ${app} can run commands`);
      if (isPasswordManagerApp(app)) raise('PROHIBITED', `typing into ${app} (credential store)`);
      if (isSecureRole(s(a.targetRole)) || a.secure === true) raise('PROHIBITED', 'secure (password) field');
      return { tier, reasons, context: { appName: app || undefined, text } };
    }
    case 'mac.click':
      if (isSecureRole(s(a.role))) raise('PROHIBITED', 'secure (password) field');
      return { tier, reasons, context: { appName: app || undefined, targetLabel: s(a.label), targetRole: s(a.role) || undefined } };
    case 'mac.hotkey': {
      const combo = parseKeyCombo(Array.isArray(a.keys) ? (a.keys as unknown[]).map(String) : []);
      const c = combo?.canonical ?? '';
      if (c === 'cmd+option+escape' || c === 'cmd+option+esc') raise('RED', 'Force Quit (cmd+option+esc)');
      else if (c === 'cmd+shift+delete' || c === 'cmd+option+shift+delete') raise('RED', 'empty trash shortcut');
      else if (c === 'cmd+q' || c === 'cmd+w' || c === 'cmd+ctrl+q') raise('YELLOW', `${c} closes or locks`);
      return { tier, reasons, context: { appName: app || undefined, text: c } };
    }
    case 'mac.menu':
      return { tier, reasons, context: { appName: app || undefined, targetLabel: (Array.isArray(a.path) ? (a.path as unknown[]).map(String) : []).join(' > ') } };
    case 'mac.run_shortcut':
      return { tier, reasons, context: { text: s(a.name) } };
    default:
      return { tier, reasons, context: { appName: app || undefined } };
  }
}

export interface MacProviderOptions {
  /** Inject a backend (tests, WP5's fake). Default: ghost-os first, osascript fallback. */
  backend?: MacBackend;
  exec?: MacExec;
  platform?: NodeJS.Platform;
  /** Tenant whose enable the tenant-less status() reports (default 'primary'). */
  statusTenantId?: string;
  appDirectory?: AppDirectory;
}

type Status = { available: boolean; state: 'LIVE' | 'DISABLED' | 'CONFIG_HOLD' | 'UNSUPPORTED'; detail: string };

export class MacToolProvider implements ToolProvider {
  readonly providerId = 'mac';
  readonly source = 'mac' as const;
  private readonly injected: MacBackend | null;
  private built: MacBackend | null = null;
  private readonly exec: MacExec;
  private readonly platform: NodeJS.Platform;
  private readonly statusTenantId: string;
  private readonly appDirectoryOverride?: AppDirectory;

  constructor(opts: MacProviderOptions = {}) {
    this.injected = opts.backend ?? null;
    this.exec = opts.exec ?? getDefaultMacExec();
    this.platform = opts.platform ?? osPlatform();
    this.statusTenantId = opts.statusTenantId ?? LOCAL_PRIMARY_TENANT;
    this.appDirectoryOverride = opts.appDirectory;
  }

  /** The selected hands (SOLOMON_MAC_HANDS: Peekaboo, else ghost-os) and their configured/pin state, no spawn. */
  private static hands(): { kind: 'ghost' | 'peekaboo'; configured: boolean; pin: ReturnType<typeof GhostMacBackend.configured>['pin'] } {
    if (macHands() === 'peekaboo') { const c = PeekabooMacBackend.configured(); return { kind: 'peekaboo', ...c }; }
    const c = GhostMacBackend.configured();
    return { kind: 'ghost', ...c };
  }

  private backend(): MacBackend {
    if (this.injected) return this.injected;
    if (!this.built) {
      const hands = MacToolProvider.hands();
      const primary = !hands.configured ? null : hands.kind === 'peekaboo' ? new PeekabooMacBackend() : new GhostMacBackend();
      const osa = this.platform === 'darwin' ? new OsascriptMacBackend({ exec: this.exec, platform: this.platform }) : null;
      this.built = new CompositeMacBackend(primary, osa);
    }
    return this.built;
  }

  private appDirectory(): AppDirectory | undefined {
    return this.appDirectoryOverride ?? getControlService<AppDirectory>(CS_KEYS.appDirectory);
  }

  /** The osascript lane is up (so every tool is backed), or only the external hands (ghost-os / Peekaboo: a subset). */
  private async osascriptUp(): Promise<boolean> {
    const b = this.backend();
    if (b instanceof CompositeMacBackend) return (await b.order()).some((x) => x.kind === 'osascript');
    return b.kind !== 'ghost' && b.kind !== 'peekaboo';
  }

  async status(): Promise<Status> { return this.statusFor(this.statusTenantId); }

  async statusFor(tenantId: string): Promise<Status> {
    if (!this.injected && this.platform !== 'darwin' && !MacToolProvider.hands().configured) {
      return { available: false, state: 'UNSUPPORTED', detail: `macOS control needs macOS (this host is ${this.platform}) or a configured ghost-os server.` };
    }
    if (!isMacEnabled(tenantId)) return { available: false, state: 'DISABLED', detail: 'Mac control is off. Turn it on in Settings (typed confirmation).' };
    const a = await this.backend().available();
    if (a.ok) {
      const hands = this.injected ? null : MacToolProvider.hands();
      const pin = hands?.configured ? ` ${hands.kind === 'peekaboo' ? 'Hands of Horus' : 'ghost'} ${hands.pin.state}` : '';
      return { available: true, state: 'LIVE', detail: `${a.detail}${pin}`.trim() };
    }
    return { available: false, state: 'CONFIG_HOLD', detail: this.platform === 'darwin' ? `Accessibility is not effective for Solomon (${a.detail}). Grant it in System Settings > Privacy & Security.` : a.detail };
  }

  async listTools(ctx: { tenantId: string }): Promise<ToolDescriptor[]> {
    const st = await this.statusFor(ctx.tenantId);
    const live = st.state === 'LIVE';
    const full = live && (await this.osascriptUp());
    const grounding = live && (await isGroundingAvailable().catch(() => false));
    return MAC_TOOL_SPECS.map((spec) => macToolDescriptor(spec.id, live && (full || spec.ghostOk) && (spec.id !== 'mac.ground' || grounding))!);
  }

  classifyCall(call: ToolCall, descriptor: ToolDescriptor): EffectHint { return classifyMacCall(call, descriptor); }

  async observe(ctx: { tenantId: string }): Promise<ToolObservation> {
    const st = await this.statusFor(ctx.tenantId);
    if (st.state !== 'LIVE') return obs('UNAVAILABLE', st.detail, 'mac');
    const b = this.backend();
    const front = await b.frontmost();
    const nodes = await b.observe({ app: front?.app });
    const head = front ? `Frontmost: ${front.app}${front.pid ? ` (pid ${front.pid})` : ''}${front.window ? `\nWindow: ${front.window}` : ''}` : 'Frontmost: unknown';
    return { ...obs('OK', `${head}\n${compactOutline(nodes)}`.slice(0, MAX_TEXT), `ax:${front?.app ?? 'unknown'}`), untrusted: true, evidence: { targetApp: front?.app, targetPid: front?.pid ?? undefined, beforeHash: treeHash(front, nodes) } };
  }

  async execute(call: ToolCall, ctx: ToolExecContext): Promise<ToolObservation> {
    const spec = SPEC_BY_ID.get(call.toolId);
    if (!spec) return obs('FAILED', `Unknown mac tool ${call.toolId}.`, 'mac');
    const descriptor = macToolDescriptor(spec.id)!;
    const hint = classifyMacCall(call, descriptor);
    if (spec.tier !== 'READ' && !ctx.approvalId) return obs('REFUSED', 'approval_required: this action needs an approval from the owner; nothing was done.', 'mac');
    if (hint.tier === 'PROHIBITED') return obs('REFUSED', `PROHIBITED: ${hint.reasons.join('; ')}. I never do this; you have to.`, 'mac');
    if (ctx.signal?.aborted) return obs('REFUSED', 'Stopped before acting; nothing was done.', 'mac');
    const st = await this.statusFor(ctx.tenantId);
    if (st.state !== 'LIVE') return obs('UNAVAILABLE', st.detail, 'mac');
    const b = this.backend();
    const a = call.args ?? {};
    ctx.audit({ kind: 'mac.execute', toolId: call.toolId, detail: `${call.toolId} tier ${hint.tier}` });

    // Binding FIRST: the operator confirmed what they were shown. A step that names one app and pins another
    // is malformed, never a guess between them.
    if (NAMED_APP_BINDS.has(spec.id) && s(a.app) && s(a.expectApp) && s(a.app).trim().toLowerCase() !== s(a.expectApp).trim().toLowerCase()) {
      return obs('REFUSED', `target_drift: that step names ${s(a.app)} but was shown in ${s(a.expectApp)}; nothing was done.`, 'mac');
    }
    const bind = macBindingFor(spec.id, a);
    // A click decides for itself (clickBound): a control of a BACKGROUND app is pressed where it is.
    if (spec.id === 'mac.click') return this.clickBound(call, ctx, b, bind, hint.tier);
    let focusNote = '';
    if (bind.app || typeof bind.pid === 'number') {
      // Losing focus is not drift: inside this approved step, an acting tool brings the bound app back
      // (same pid, never a launch) and re-verifies it in front before anything is read or pressed. Keystrokes,
      // key combos and menus only reach the app in FRONT, so these still need it there — and say so.
      const bound = ACT_TOOLS.has(spec.id) && b.refocus ? await b.refocus(bind) : await strictlyFront(b, bind);
      const stop = boundRefusal(bound, call, ctx, bind);
      if (stop) return stop;
      if ((bound.data as { refocused?: boolean } | undefined)?.refocused) focusNote = refocusNote(spec.id, bind);
    }

    switch (spec.id) {
      case 'mac.list_apps': {
        const dir = this.appDirectory();
        const apps = dir ? await dir.listInstalledApps() : await b.listApps();
        return { ...obs('OK', apps.join(', ').slice(0, MAX_TEXT), 'apps'), data: { apps } };
      }
      case 'mac.frontmost': {
        const front = await b.frontmost();
        return front ? { ...obs('OK', `${front.app}${front.window ? ` — ${front.window}` : ''}`, `ax:${front.app}`), untrusted: true, data: front, evidence: { targetApp: front.app, targetPid: front.pid ?? undefined } } : obs('UNAVAILABLE', 'The frontmost app could not be read.', 'mac');
      }
      case 'mac.read_screen': return { ...(await this.observe(ctx)) };
      case 'mac.find_element': {
        const found = await b.find({ label: s(a.label), role: s(a.role) || undefined, app: s(a.app) || undefined });
        const cands = found.candidates.map(cand);
        if (found.status === 'FOUND') return { ...obs('OK', `Found ${found.node!.role} "${found.node!.label}".`, 'ax'), untrusted: true, candidates: cands, evidence: { targetLabel: found.node!.label, targetRole: found.node!.role, targetRef: found.node!.ref } };
        return { ...obs('NEEDS_DISAMBIGUATION', found.status === 'AMBIGUOUS' ? `More than one control matches "${s(a.label)}".` : `No control matches "${s(a.label)}".`, 'ax'), untrusted: true, candidates: cands };
      }
      case 'mac.screenshot': {
        const shot = await b.screenshot();
        return shot.ok ? { ...obs('OK', `Captured the screen: ${shot.url}`, 'screen'), untrusted: true, evidence: { screenshotUrl: shot.url } } : obs('UNAVAILABLE', shot.detail, 'screen');
      }
      case 'mac.ocr': {
        let url = s(a.imageUrl);
        if (!url) { const shot = await b.screenshot(); if (!shot.ok) return obs('UNAVAILABLE', shot.detail, 'screen'); url = shot.url!; }
        const r = await b.ocr(url);
        if (!r.ok) return obs(r.detail === 'image_outside_evidence_dir' ? 'REFUSED' : 'UNAVAILABLE', r.detail, 'ocr');
        return { ...obs('OK', r.text.slice(0, MAX_TEXT), `ocr:${url}`), untrusted: true, evidence: { screenshotUrl: url } };
      }
      case 'mac.ground': return this.ground(s(a.description), ctx);
      case 'mac.open_app': case 'mac.focus_app': case 'mac.hide_app': case 'mac.quit_app': {
        const resolved = await this.resolveApp(s(a.app));
        if (!resolved.app) return { ...obs('NEEDS_DISAMBIGUATION', resolved.candidates.length ? `Which app did you mean: ${resolved.candidates.join(', ')}?` : `I can't find an app called "${s(a.app)}".`, 'apps'), candidates: resolved.candidates.map((c) => ({ label: c, ref: `app:${c}`, role: 'app' })) };
        const app = resolved.app;
        const r = spec.id === 'mac.open_app' ? await b.openApp(app) : spec.id === 'mac.focus_app' ? await b.focusApp(app) : spec.id === 'mac.hide_app' ? await b.hideApp(app) : await b.quitApp(app);
        if (r.status !== 'OK') return fromResult(r, `app:${app}`);
        if (spec.id !== 'mac.open_app' && spec.id !== 'mac.focus_app') return { ...obs('OK', `${r.detail} I couldn't confirm it landed.`, `app:${app}`), verified: false, evidence: { targetApp: app } };
        const landed = await this.cameForward(b, app);
        const text = landed.verified ? r.detail
          : landed.running && landed.front ? `${r.detail} ${app} is running, but ${landed.front.app} is still in front, so I couldn't bring it forward.`
            : `${r.detail} I couldn't confirm it landed.`;
        return { ...obs('OK', text, `app:${app}`), verified: landed.verified, data: { frontmost: landed.front?.app ?? null, running: landed.running }, evidence: { targetApp: app } };
      }
      case 'mac.media': return fromResult(await b.media(s(a.action) as 'play'), 'media');
      case 'mac.volume': return fromResult(await b.volume({ level: n(a.level), delta: n(a.delta), mute: typeof a.mute === 'boolean' ? a.mute : undefined }), 'volume');
      case 'mac.run_shortcut': return fromResult(await b.runShortcut(s(a.name)), `shortcut:${s(a.name)}`);
      default: return this.act(spec.id, call, ctx, b, bind, hint.tier, focusNote);
    }
  }

  /**
   * mac.click. When the bound app is in front, as before. When it is NOT (the owner is working in another app —
   * live 2026-10-07: macOS declined to bring Calculator forward over Claude, so the re-focusing click was
   * REFUSED), the control is pressed IN PLACE: the bound pid is located without focusing, that pid's own tree
   * is read, the target re-bound there by label and role (unique), pressed with the accessibility action, and
   * that pid read again. Only a control AX cannot press in the background falls back to bringing the app
   * forward to click — and the result says which happened.
   */
  private async clickBound(call: ToolCall, ctx: ToolExecContext, b: MacBackend, bind: MacBinding, tier: RiskTier): Promise<ToolObservation> {
    let focusNote = '';
    if (bind.app || typeof bind.pid === 'number') {
      const front = await b.frontmost();
      if (!front) return obs('UNAVAILABLE', 'The frontmost app could not be read, so nothing was done.', 'mac');
      if (bindingMismatch(front, bind)) {
        const bg = await this.pressInBackground(call, ctx, b, bind, front);
        if (bg.done) return bg.done;
        if (bg.why) focusNote = ` I brought ${bind.app ?? 'the app'} forward to click: ${bg.why}.`;
      }
      const bound = b.refocus ? await b.refocus(bind) : await strictlyFront(b, bind);
      const stop = boundRefusal(bound, call, ctx, bind);
      if (stop) return stop;
      if ((bound.data as { refocused?: boolean } | undefined)?.refocused && !focusNote) focusNote = refocusNote('mac.click', bind);
    }
    return this.act('mac.click', call, ctx, b, bind, tier, focusNote);
  }

  /**
   * The background press. `done` is the answer whenever anything was decided or done (pressed, refused,
   * ambiguous); `why` (nothing was done) means AX cannot press this control with the app in the background, so
   * the caller may bring it forward and click. The guards are the foreground ones, applied to the bound pid:
   * that pid must still be the bound app (else drift), the target is re-found by label and role in that pid's
   * tree and must be unique, the press re-verifies it, and the before and after reads are of that same pid.
   */
  private async pressInBackground(call: ToolCall, ctx: ToolExecContext, b: MacBackend, bind: MacBinding, front: MacFrontmost): Promise<{ done?: ToolObservation; why?: string }> {
    if (!b.locate || !b.observeProcess || !b.pressInBackground) return { why: `${b.kind === 'ghost' ? 'ghost-os' : 'this backend'} cannot press a control in a background app` };
    const a = call.args ?? {};
    const label = s(a.label);
    const role = s(a.role) || undefined;
    const drift = (why: string): { done: ToolObservation } => {
      ctx.audit({ kind: 'mac.drift', toolId: call.toolId, detail: why.slice(0, 200) });
      return { done: { ...obs('REFUSED', `target_drift: ${DRIFT_SPOKEN}`, `ax:${bind.app ?? 'unknown'}`), evidence: { targetApp: bind.app, targetPid: bind.pid ?? undefined } } };
    };
    const loc = await b.locate(bind);
    if (loc.result) {
      if (loc.result.status === 'UNAVAILABLE') return { why: loc.result.detail.replace(/\.$/, '') };
      if (loc.result.refusal === 'target_drift') return drift(String((loc.result.data as { why?: string } | undefined)?.why ?? loc.result.detail));
      return { done: fromResult(loc.result, `ax:${bind.app ?? 'unknown'}`) };
    }
    const proc = loc.proc!;
    if (proc.frontmost) return {}; // it came forward on its own meanwhile: the foreground path handles it
    const before = await b.observeProcess(proc);
    if (!before) return { why: `${proc.app}'s controls could not be read from the background` };
    if (before.proc.pid !== proc.pid || before.proc.app.toLowerCase() !== proc.app.toLowerCase()) return drift(`read ${before.proc.app} pid ${before.proc.pid}, not ${proc.app} pid ${proc.pid}`);
    const found = matchElements(before.nodes, { label, role });
    if (found.status === 'AMBIGUOUS') return { done: { ...obs('NEEDS_DISAMBIGUATION', `More than one control in ${proc.app} matches "${label}". Which one? Nothing was clicked.`, `ax:${proc.app}`), candidates: found.candidates.map(cand) } };
    if (found.status === 'NOT_FOUND') return { done: { ...obs('NEEDS_DISAMBIGUATION', `I can't find "${label}" in ${proc.app}; nothing was clicked.`, `ax:${proc.app}`), candidates: found.candidates.map(cand) } };
    const node = found.node!;
    // A ref from another reader (a ghost-os or System Events walk) cannot be compared to this pid's walk; the
    // label + role re-bind above is the guard. A ref from THIS walk must still name the element found.
    if (s(a.ref).startsWith('axp:') && s(a.ref) !== node.ref) return drift('the target element changed');
    if (node.secure) return { done: obs('REFUSED', 'PROHIBITED: that is a secure (password) field. I never act on it; you have to.', `ax:${proc.app}`) };
    const r = await b.pressInBackground({ ref: node.ref, label: node.label, role: node.role, identifier: node.identifier, app: proc.app }, proc);
    if (r.status === 'UNAVAILABLE') return { why: r.detail.replace(/\.$/, '') };
    if (r.status !== 'OK') {
      if (r.refusal === 'target_drift') return drift(String((r.data as { why?: string } | undefined)?.why ?? r.detail));
      return { done: fromResult(r, `ax:${proc.app}`) };
    }
    // The press was sent. An unacknowledged one (an AXError other than "nothing happened") may still have landed:
    // it is reported as exactly that, verified only by the re-read below, and never retried or re-focused.
    const ack = r.data as { acknowledged?: boolean; axError?: number } | undefined;
    const acknowledged = ack?.acknowledged !== false;
    ctx.audit({ kind: 'mac.background_press', toolId: call.toolId, detail: `pressed "${label || node.label}" in ${proc.app} pid ${proc.pid} without bringing it forward (front: ${front.app})${acknowledged ? '' : `; unacknowledged, AX error ${ack?.axError}`}` });
    const after = await b.observeProcess(proc);
    const frontAfter = await b.frontmost();
    const hashOf = (snap: MacProcessSnapshot) => treeHash({ app: snap.proc.app, pid: snap.proc.pid, window: snap.window }, snap.nodes);
    const textOf = (snap: MacProcessSnapshot | null) => (snap?.nodes ?? []).map((x) => `${x.label} ${x.secure ? '' : (x.value ?? '')}`).join('\n');
    // The before and after reads are of the SAME pid, or they prove nothing about this press.
    const same = !!after && after.proc.pid === proc.pid && after.proc.app.toLowerCase() === proc.app.toLowerCase();
    const changed = same && hashOf(before) !== hashOf(after!);
    const expect = typeof call.expect === 'string' ? call.expect.trim() : '';
    const expectOk = same && !!expect && !textOf(before).toLowerCase().includes(expect.toLowerCase()) && textOf(after).toLowerCase().includes(expect.toLowerCase());
    const verified = changed && expectOk;
    const stayed = !!frontAfter && sameFront(front, frontAfter);
    const named = label || node.label;
    const where = stayed ? ` without bringing ${proc.app} forward.` : frontAfter ? `; ${frontAfter.app} is in front now.` : '.';
    const ackNote = acknowledged ? '' : ` ${proc.app} didn't acknowledge the press (AX error ${ack?.axError}), so only its screen can tell whether it landed.`;
    const note = verified ? '' : changed ? ` ${acknowledged ? 'The' : `${proc.app}'s`} screen changed, but I couldn't confirm the expected result.` : ' I couldn\'t confirm it landed.';
    ctx.audit({ kind: 'mac.outcome', toolId: call.toolId, detail: `OK background verified=${verified} changed=${changed} acknowledged=${acknowledged}`, data: { beforeHash: hashOf(before), afterHash: after ? hashOf(after) : null } });
    return {
      done: {
        ...obs('OK', `${acknowledged ? 'Pressed' : 'Sent a press to'} "${named}" in ${proc.app}${where}${ackNote}${note}`, `ax:${proc.app}`),
        verified,
        data: { background: true, acknowledged, axError: ack?.axError ?? 0, changed, frontApp: front.app, frontAppAfter: frontAfter?.app ?? null },
        evidence: { beforeHash: hashOf(before), afterHash: after ? hashOf(after) : undefined, targetApp: proc.app, targetPid: proc.pid, targetLabel: node.label, targetRole: node.role, targetRef: node.ref },
      },
    };
  }

  /**
   * Did an opened / switched-to app come forward? Activation is asynchronous and the owner may be busy in
   * another app, so: a short bounded wait for it in front; then ONE more ask through the re-focus primitive
   * (System Events / ghost_focus: a running app only, never a launch). Verified only when it is OBSERVED in
   * front; otherwise whether it is observed running is reported as exactly that, never as landed.
   */
  private async cameForward(b: MacBackend, app: string): Promise<{ verified: boolean; front: MacFrontmost | null; running: boolean | null }> {
    const isApp = (f: MacFrontmost) => f.app.toLowerCase() === app.toLowerCase();
    let front = await settleFront(() => b.frontmost(), isApp, ACTIVATION_SETTLE_MS);
    if (front && isApp(front)) return { verified: true, front, running: true };
    if (b.refocus) {
      const re = await b.refocus({ app });
      if (re.status === 'OK') return { verified: true, front: await b.frontmost(), running: true };
    }
    front = await b.frontmost();
    if (front && isApp(front)) return { verified: true, front, running: true };
    const apps = await b.listApps().catch(() => [] as string[]);
    return { verified: false, front, running: apps.length ? apps.some((x) => x.toLowerCase() === app.toLowerCase()) : null };
  }

  /**
   * UI-changing actions: before/after observation, verified only on an observed change plus expect. `focusNote`
   * says honestly that the step brought its app forward first (empty when it was already in front).
   */
  private async act(toolId: string, call: ToolCall, ctx: ToolExecContext, b: MacBackend, bind: MacBinding, tier: RiskTier, focusNote = ''): Promise<ToolObservation> {
    const a = call.args ?? {};
    const before = await this.snapshot(b);
    const label = s(a.label);
    const role = s(a.role) || undefined;
    let r: MacActionResult;
    switch (toolId) {
      case 'mac.click': {
        // Re-find the target by the SAME label and role, in the bound app (in front now, after any re-focus);
        // a mismatched ref is drift.
        const found = await b.find({ label, role, app: bind.app });
        if (found.status === 'AMBIGUOUS') return { ...obs('NEEDS_DISAMBIGUATION', `More than one control matches "${label}". Which one?`, 'ax'), candidates: found.candidates.map(cand) };
        if (found.status === 'NOT_FOUND') return { ...obs('NEEDS_DISAMBIGUATION', `I can't find "${label}" on screen; nothing was clicked.`, 'ax'), candidates: found.candidates.map(cand) };
        const node = found.node!;
        if (s(a.ref) && s(a.ref) !== node.ref) return obs('REFUSED', `target_drift: ${DRIFT_SPOKEN}`, 'ax');
        if (node.secure) return obs('REFUSED', 'PROHIBITED: that is a secure (password) field. I never act on it; you have to.', 'ax');
        r = await b.click({ ref: node.ref, label: node.label, role: node.role, app: bind.app }, bind);
        break;
      }
      // A named app is a binding too (macBindingFor): never act in a different app than the one named.
      case 'mac.type_text': r = await b.type(s(a.text), { ...bind, allowRed: tier === 'RED' }); break;
      case 'mac.hotkey': r = await b.hotkey(Array.isArray(a.keys) ? (a.keys as unknown[]).map(String) : [], bind); break;
      case 'mac.scroll': r = await b.scroll(s(a.direction) === 'up' ? 'up' : 'down', n(a.amount) ?? 1, bind); break;
      case 'mac.menu': r = await b.menu(Array.isArray(a.path) ? (a.path as unknown[]).map(String) : [], bind); break;
      case 'mac.window_close': r = await b.windowClose(bind); break;
      case 'mac.undo': r = await b.undo(bind); break;
      default: return obs('FAILED', `Unhandled mac tool ${toolId}.`, 'mac');
    }
    if (r.status !== 'OK') {
      const o = fromResult(r, `ax:${before.front?.app ?? 'unknown'}`);
      if (r.refusal === 'target_drift') o.text = `target_drift: ${DRIFT_SPOKEN}`;
      if (r.refusal === 'RED') o.text = `needs_red: ${r.detail}`;
      return o;
    }
    const after = await this.snapshot(b);
    // A before and after of DIFFERENT front apps (the owner switched away mid-step, or the backend re-focused
    // after the before-read) differ trivially; they prove nothing about this step.
    const changed = sameFront(before.front, after.front) && before.hash !== after.hash;
    const expect = typeof call.expect === 'string' ? call.expect.trim() : '';
    const expectOk = !!expect && !before.text.toLowerCase().includes(expect.toLowerCase()) && after.text.toLowerCase().includes(expect.toLowerCase());
    const verified = changed && expectOk;
    const note = verified ? '' : changed ? ' The screen changed, but I couldn\'t confirm the expected result.' : ' I couldn\'t confirm it landed.';
    ctx.audit({ kind: 'mac.outcome', toolId, detail: `${r.status} verified=${verified}`, data: { beforeHash: before.hash, afterHash: after.hash } });
    return {
      ...obs('OK', `${r.detail}${focusNote}${note}`, `ax:${after.front?.app ?? before.front?.app ?? 'unknown'}`),
      verified,
      evidence: { beforeHash: before.hash, afterHash: after.hash, targetApp: before.front?.app, targetPid: before.front?.pid ?? undefined, targetLabel: r.matched?.label ?? (label || undefined), targetRole: r.matched?.role ?? role, targetRef: r.matched?.ref },
      undo: toolId === 'mac.type_text' && before.front?.app ? { toolId: 'mac.undo', args: { app: before.front.app } } : null,
    };
  }

  private async snapshot(b: MacBackend): Promise<{ front: MacFrontmost | null; nodes: MacNode[]; hash: string; text: string }> {
    const front = await b.frontmost();
    const nodes = await b.observe({ app: front?.app });
    return { front, nodes, hash: treeHash(front, nodes), text: nodes.map((x) => `${x.label} ${x.secure ? '' : (x.value ?? '')}`).join('\n') };
  }

  private async resolveApp(spoken: string): Promise<{ app: string | null; candidates: string[] }> {
    const dir = this.appDirectory();
    if (!dir) return { app: spoken.trim() || null, candidates: [] };
    const r = await dir.resolveApp(spoken);
    return { app: r.app, candidates: r.candidates };
  }

  private async ground(description: string, ctx: ToolExecContext): Promise<ToolObservation> {
    if (!(await isGroundingAvailable().catch(() => false))) return obs('UNAVAILABLE', 'Visual grounding is not installed on this Mac (no vision provider), so I can only use the accessibility tree.', 'vision');
    const shot = await this.backend().screenshot();
    if (!shot.ok || !shot.path) return obs('UNAVAILABLE', `No screenshot to ground on: ${shot.detail}`, 'vision');
    const admission = await admitHeavyJob({ kind: 'ollama-model', estimatedMb: 1200, lane: 'live', owner: 'mac.ground', signal: ctx.signal });
    if (!admission.admitted) return obs('UNAVAILABLE', `The vision model can't load right now (${admission.state}): ${admission.reason}`, 'vision');
    try {
      const g = await groundUiElement({ imagePath: shot.path, description });
      if (!g.available || !g.best) return { ...obs('UNAVAILABLE', g.reason ?? 'The vision model found nothing.', 'vision'), evidence: { screenshotUrl: shot.url } };
      return { ...obs('OK', `Located "${description}" at box ${JSON.stringify(g.best.box)}.`, `vision:${g.provider ?? 'grounding'}`), untrusted: true, data: { best: g.best, regions: g.regions.slice(0, 8) }, evidence: { screenshotUrl: shot.url } };
    } finally { admission.release(); }
  }

  async shutdown(): Promise<void> {
    await this.backend().shutdown?.();
    this.built = null;
  }
}

function cand(node: MacNode): { label: string; ref: string; role?: string } { return { label: node.label, ref: node.ref, role: node.role }; }

/** The answer when binding the step to its app failed (nothing was done), or null to go on. */
function boundRefusal(bound: MacActionResult, call: ToolCall, ctx: ToolExecContext, bind: MacBinding): ToolObservation | null {
  if (bound.status === 'OK') {
    if ((bound.data as { refocused?: boolean } | undefined)?.refocused) ctx.audit({ kind: 'mac.refocus', toolId: call.toolId, detail: `brought ${bind.app ?? `pid ${bind.pid}`} back to the front inside the approved step` });
    return null;
  }
  if (bound.status === 'UNAVAILABLE') return obs('UNAVAILABLE', bound.detail || 'The frontmost app could not be read, so nothing was done.', 'mac');
  ctx.audit({ kind: 'mac.drift', toolId: call.toolId, detail: String((bound.data as { why?: string } | undefined)?.why ?? bound.detail).slice(0, 200) });
  return bound.status === 'REFUSED'
    ? { ...obs('REFUSED', `target_drift: ${DRIFT_SPOKEN}`, `ax:${bind.app ?? 'unknown'}`), evidence: { targetApp: bind.app, targetPid: bind.pid ?? undefined } }
    : fromResult(bound, `ax:${bind.app ?? 'unknown'}`);
}

/** What the step says when it had to bring its app forward: typing and key presses only reach the front app. */
function refocusNote(toolId: string, bind: MacBinding): string {
  const app = bind.app ?? 'the app';
  if (toolId === 'mac.type_text') return ` I brought ${app} forward to type: keystrokes only go to the app in front.`;
  if (toolId === 'mac.hotkey' || toolId === 'mac.undo') return ` I brought ${app} forward for the key press: keys only go to the app in front.`;
  if (toolId === 'mac.click') return ` I brought ${app} forward to click.`;
  return ` I brought ${app} forward first.`;
}

/** The bound app must already be in front (a backend without re-focus, or a non-acting tool): drift otherwise. */
async function strictlyFront(b: MacBackend, bind: MacBinding): Promise<MacActionResult> {
  const front = await b.frontmost();
  if (!front) return { status: 'UNAVAILABLE', detail: 'The frontmost app could not be read, so nothing was done.' };
  const why = bindingMismatch(front, bind);
  return why ? { status: 'REFUSED', refusal: 'target_drift', detail: DRIFT_SPOKEN, data: { why } } : { status: 'OK', detail: `${front.app} is in front.` };
}

function obs(status: ToolObservation['status'], text: string, provenance: string): ToolObservation {
  return { status, text: String(text).slice(0, MAX_TEXT), untrusted: false, provenance, verified: false };
}

function fromResult(r: MacActionResult, provenance: string): ToolObservation {
  const status: ToolObservation['status'] = r.status === 'OK' ? 'OK' : r.status;
  const text = r.refusal === 'PROHIBITED' ? `PROHIBITED: ${r.detail}` : r.detail;
  return { ...obs(status, text, provenance), ...(r.candidates ? { candidates: r.candidates.map(cand) } : {}), ...(r.data !== undefined ? { data: r.data } : {}) };
}
