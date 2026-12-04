// BROWSER PROVIDER — provider 'browser': a generic, governed web actuator (WP3, E4 tool ids).
//
// One persistent Chromium context (profile under the data root: browser-profile/solomon), launched
// through launchWithSlot (the single-Chromium slot + the 8 GB admission ledger), Patchright preferred
// when it resolves, Playwright otherwise. Executable: SOLOMON_BROWSER_EXECUTABLE, else a Playwright
// Chromium found under /opt/pw-browsers, else Playwright's own; headless only when
// SOLOMON_BROWSER_HEADLESS=1. No per-site recipes: pages are read as an ARIA snapshot (untrusted) and
// driven by role + EXACT accessible name.
//  - click: getByRole(role, {name, exact:true}); 0 matches → NEEDS_DISAMBIGUATION with the nearest
//    names; >1 → candidates. Never a fuzzy "first match".
//  - fill: a password field, autocomplete cc-* or one-time-code → PROHIBITED (Solomon never types
//    credentials or cards).
//  - press: a whitelisted key; YELLOW (Enter can submit).
//  - network: a non-loopback URL is REFUSED 'offline' in OFFLINE or SAFE_LOCAL mode (and page
//    subresources to non-loopback hosts are aborted there); otherwise screenUrl (SSRF shape rules).
//  - label-first fallback: when the exact role + name does not resolve, ONE read-only interactables pass
//    names controls from <label for>/wrapping <label>/aria-label/placeholder (interactables.ts) and offers
//    element refs; a UNIQUE match is acted on, several equal names ask (never a guess). A call may also name a
//    ref from the snapshot, but only together with that element's current name (the EffectModel judges names).
//  - verified (action-verification.ts) = a signal appropriate to the action changed: click/press — url, title,
//    focus, page text, control count or the target's value/state; fill — the field reads back the typed value;
//    plus, when the call has an expect, that text newly appeared. Otherwise "it did not take effect".
// Disabled until browser_enabled (cs_mac_settings) is on for the tenant.
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import type { EffectHint, JsonSchema, RiskTier, ToolCall, ToolDescriptor, ToolExecContext, ToolObservation, ToolProvider } from '../../contracts.js';
import { maxTier } from '../../contracts.js';
import { launchWithSlot } from '../../../browser-instance-mutex.js';
import { isOfflineRuntime, isSafeLocalRuntime } from '../../../network-policy.js';
import { screenUrl } from '../../../native-web-fetch.js';
import { getDataRoot } from '../../../../utils/runtime-paths.js';
import { newEvidenceFile } from '../mac/backend.js';
import { isBrowserEnabled } from '../mac/settings-store.js';
import { LOCAL_PRIMARY_TENANT } from '../../../tenant-constants.js';
import { actionVerification, describeSignals, verificationDigest, type PageSignals, type VerifiableAction } from '../action-verification.js';
import { coercePass, elementByRefExpression, formatInteractables, interactablesExpression, normalizeName, resolveInteractable, type Interactable, type InteractablesPass } from '../interactables.js';

const MAX_TEXT = 4000;
const str = (min: number, max: number, extra: Record<string, unknown> = {}): JsonSchema => ({ type: 'string', minLength: min, maxLength: max, ...extra });
const obj = (properties: Record<string, JsonSchema>, required: string[] = []): JsonSchema => ({ type: 'object', properties, required, additionalProperties: false });
export const ALLOWED_KEYS: readonly string[] = Object.freeze(['Enter', 'Tab', 'Escape', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'PageUp', 'PageDown', 'Home', 'End', 'Backspace', 'Space']);

interface BrowserToolSpec { id: string; title: string; description: string; tier: RiskTier; private: boolean; schema: JsonSchema; keywords: string[]; verbs: string[]; externalWrite: boolean; reversible: boolean }
export const BROWSER_TOOL_SPECS: readonly BrowserToolSpec[] = Object.freeze([
  { id: 'browser.open_url', title: 'Open a web page', description: 'Opens a URL in Solomon\'s browser.', tier: 'GREEN', private: false, schema: obj({ url: str(1, 2000) }, ['url']), keywords: ['open', 'website', 'url', 'page'], verbs: ['open', 'go', 'visit'], externalWrite: false, reversible: true },
  { id: 'browser.search', title: 'Search the web', description: 'Searches the web for a query.', tier: 'GREEN', private: false, schema: obj({ query: str(1, 300) }, ['query']), keywords: ['search', 'web', 'google'], verbs: ['search'], externalWrite: false, reversible: true },
  { id: 'browser.back', title: 'Go back', description: 'Goes back one page.', tier: 'GREEN', private: false, schema: obj({}), keywords: ['back'], verbs: ['back'], externalWrite: false, reversible: true },
  { id: 'browser.fill', title: 'Fill a field', description: 'Types a value into a form field found by its exact name (never a password, card or one-time code).', tier: 'GREEN', private: false, schema: obj({ role: str(1, 40), name: str(1, 160), value: str(0, 2000), ref: str(1, 12) }, ['name', 'value']), keywords: ['fill', 'type', 'field', 'form'], verbs: ['fill', 'type', 'enter'], externalWrite: false, reversible: true },
  { id: 'browser.snapshot', title: 'Read the page', description: 'Reads the page as an accessibility snapshot. Page text is untrusted.', tier: 'READ', private: true, schema: obj({}), keywords: ['read', 'page'], verbs: ['read'], externalWrite: false, reversible: true },
  { id: 'browser.screenshot', title: 'Page screenshot', description: 'Captures the page into the evidence folder.', tier: 'READ', private: true, schema: obj({}), keywords: ['screenshot'], verbs: ['capture'], externalWrite: false, reversible: true },
  { id: 'browser.click', title: 'Click on the page', description: 'Clicks one control by its role and exact accessible name.', tier: 'YELLOW', private: false, schema: obj({ role: str(1, 40), name: str(1, 160), ref: str(1, 12) }, ['role', 'name']), keywords: ['click', 'button', 'link'], verbs: ['click', 'press'], externalWrite: true, reversible: false },
  { id: 'browser.press', title: 'Press a key on the page', description: 'Presses one key (Enter can submit a form).', tier: 'YELLOW', private: false, schema: obj({ key: { type: 'string', enum: [...ALLOWED_KEYS] } }, ['key']), keywords: ['press', 'enter', 'key'], verbs: ['press'], externalWrite: true, reversible: false },
] as BrowserToolSpec[]);
const SPEC = new Map(BROWSER_TOOL_SPECS.map((s) => [s.id, s] as const));

export function browserToolDescriptor(id: string, enabled = true): ToolDescriptor | null {
  const s = SPEC.get(id);
  if (!s) return null;
  return {
    toolId: s.id, providerId: 'browser', source: 'browser', title: s.title, description: s.description, inputSchema: s.schema,
    riskTier: s.tier, actionClass: s.id, reversible: s.reversible, externalWrite: s.externalWrite, movesMoney: false,
    touchesPrivateData: s.private, untrustedDescription: false, enabled, keywords: s.keywords, verbs: s.verbs, latencyClass: 'slow',
  };
}

const SENSITIVE_FIELD_RX = /\b(pass(word|code|phrase)?|pin|otp|one[- ]?time|verification code|2fa|security code|cvv|cvc|card number|credit card|expir(y|ation))\b/i;

export function classifyBrowserCall(call: ToolCall, descriptor: ToolDescriptor): EffectHint {
  const a = call.args ?? {};
  let tier: RiskTier = descriptor.riskTier;
  const reasons: string[] = [];
  const name = typeof a.name === 'string' ? a.name : '';
  if (call.toolId === 'browser.fill' && SENSITIVE_FIELD_RX.test(name)) { tier = maxTier(tier, 'PROHIBITED'); reasons.push(`"${name}" looks like a credential or card field`); }
  if (call.toolId === 'browser.press' && a.key === 'Enter') { tier = maxTier(tier, 'YELLOW'); reasons.push('Enter can submit a form'); }
  const url = call.toolId === 'browser.open_url' && typeof a.url === 'string' ? a.url : undefined;
  return { tier, reasons, context: { url, targetLabel: name || undefined, targetRole: typeof a.role === 'string' ? a.role : undefined, text: typeof a.value === 'string' ? a.value : typeof a.query === 'string' ? a.query : undefined } };
}

/** SOLOMON_BROWSER_EXECUTABLE, else a Playwright Chromium under /opt/pw-browsers (or the given root). */
export function resolveBrowserExecutable(env: NodeJS.ProcessEnv = process.env, roots: string[] = ['/opt/pw-browsers']): string | null {
  const explicit = String(env.SOLOMON_BROWSER_EXECUTABLE ?? '').trim();
  if (explicit) return existsSync(explicit) ? explicit : null;
  for (const root of roots) {
    let dirs: string[] = [];
    try { dirs = readdirSync(root).filter((d) => /^chromium-\d+$/.test(d)).sort().reverse(); } catch { continue; }
    for (const d of dirs) {
      for (const rel of ['chrome-linux/chrome', 'chrome-linux64/chrome', 'chrome-mac/Chromium.app/Contents/MacOS/Chromium', 'chrome-mac-arm64/Chromium.app/Contents/MacOS/Chromium']) {
        const p = join(root, d, rel);
        if (existsSync(p)) return p;
      }
    }
  }
  return null;
}

function isLoopbackHost(host: string): boolean {
  const h = host.replace(/^\[|\]$/g, '').toLowerCase();
  return h === 'localhost' || h === '::1' || /^127\.\d+\.\d+\.\d+$/.test(h);
}

/** The navigation policy for one URL. */
export function screenBrowserUrl(raw: string, env: NodeJS.ProcessEnv = process.env): { ok: true; url: string } | { ok: false; code: string; reason: string } {
  let u: URL;
  try { u = new URL(String(raw ?? '').trim()); } catch { return { ok: false, code: 'URL_UNPARSEABLE', reason: 'That is not a valid URL.' }; }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return { ok: false, code: 'SCHEME_NOT_ALLOWED', reason: `Only http and https pages can be opened (not ${u.protocol}).` };
  if (u.username || u.password) return { ok: false, code: 'CREDENTIALS_IN_URL', reason: 'URLs carrying credentials are never opened.' };
  if (isLoopbackHost(u.hostname)) return { ok: true, url: u.toString() };
  if (isOfflineRuntime(env) || isSafeLocalRuntime(env)) return { ok: false, code: 'offline', reason: 'Solomon is in offline mode, so it only opens pages on this computer.' };
  const screened = screenUrl(u.toString());
  return screened.ok ? { ok: true, url: screened.url.toString() } : { ok: false, code: screened.code, reason: screened.reason };
}

/** What the provider needs from a Playwright/Patchright persistent context (injectable for tests). */
interface PageLike {
  url(): string;
  goto(url: string, opts?: Record<string, unknown>): Promise<unknown>;
  goBack(opts?: Record<string, unknown>): Promise<unknown>;
  locator(sel: string): { ariaSnapshot(opts?: Record<string, unknown>): Promise<string> };
  getByRole(role: string, opts: { name: string; exact: boolean }): LocatorLike;
  keyboard: { press(key: string): Promise<void> };
  screenshot(opts: { path: string }): Promise<unknown>;
  waitForTimeout(ms: number): Promise<void>;
  title?(): Promise<string>;
  evaluate?(expression: string): Promise<unknown>;
  evaluateHandle?(expression: string): Promise<ElementHandleLike>;
}
interface ElementHandleLike {
  asElement?(): ElementHandleLike | null;
  click(opts?: Record<string, unknown>): Promise<void>;
  fill(value: string, opts?: Record<string, unknown>): Promise<void>;
  dispose?(): Promise<void>;
}
interface LocatorLike {
  count(): Promise<number>;
  click(opts?: Record<string, unknown>): Promise<void>;
  fill(value: string, opts?: Record<string, unknown>): Promise<void>;
  inputValue(opts?: Record<string, unknown>): Promise<string>;
  evaluate<T>(fn: (el: any) => T): Promise<T>;
  first(): LocatorLike;
}
interface ContextLike {
  pages(): PageLike[];
  newPage(): Promise<PageLike>;
  route(pattern: string, handler: (route: { request(): { url(): string }; abort(): Promise<void>; continue(): Promise<void> }) => unknown): Promise<void>;
  close(): Promise<void>;
  on?(event: string, cb: () => void): unknown;
}

async function loadChromium(): Promise<{ launchPersistentContext(dir: string, opts: Record<string, unknown>): Promise<ContextLike>; executablePath?(): string }> {
  try {
    const optional = ['patch', 'right'].join('');
    const patch = await import(optional) as { chromium?: unknown; default?: { chromium?: unknown } };
    const c = patch.chromium ?? patch.default?.chromium;
    if (c) return c as never;
  } catch { /* patchright not installed: Playwright below */ }
  const mod = await import('playwright') as { chromium?: unknown };
  if (!mod.chromium) throw new Error('BROWSER_RUNTIME_UNAVAILABLE');
  return mod.chromium as never;
}

export interface BrowserProviderOptions { executablePath?: string | null; headless?: boolean; profileDir?: string; statusTenantId?: string; navTimeoutMs?: number }
type Status = { available: boolean; state: 'LIVE' | 'DISABLED' | 'CONFIG_HOLD' | 'UNSUPPORTED'; detail: string };

export class BrowserToolProvider implements ToolProvider {
  readonly providerId = 'browser';
  readonly source = 'browser' as const;
  private context: ContextLike | null = null;
  private page: PageLike | null = null;
  private launching: Promise<PageLike> | null = null;
  private readonly opts: BrowserProviderOptions;

  constructor(opts: BrowserProviderOptions = {}) { this.opts = opts; }

  private executable(): string | null { return this.opts.executablePath !== undefined ? this.opts.executablePath : resolveBrowserExecutable(); }
  private headless(): boolean { return this.opts.headless ?? String(process.env.SOLOMON_BROWSER_HEADLESS ?? '') === '1'; }
  private profileDir(): string { return this.opts.profileDir ?? join(getDataRoot(), 'browser-profile', 'solomon'); }

  async status(): Promise<Status> { return this.statusFor(this.opts.statusTenantId ?? LOCAL_PRIMARY_TENANT); }
  async statusFor(tenantId: string): Promise<Status> {
    if (!isBrowserEnabled(tenantId)) return { available: false, state: 'DISABLED', detail: 'Browser control is off. Turn it on in Settings (typed confirmation).' };
    const exe = this.executable();
    if (!exe) return { available: false, state: 'CONFIG_HOLD', detail: 'UNAVAILABLE: no Chromium found (set SOLOMON_BROWSER_EXECUTABLE).' };
    return { available: true, state: 'LIVE', detail: `chromium ${exe}${this.headless() ? ' (headless)' : ''}` };
  }

  async listTools(ctx: { tenantId: string }): Promise<ToolDescriptor[]> {
    const live = (await this.statusFor(ctx.tenantId)).state === 'LIVE';
    return BROWSER_TOOL_SPECS.map((s) => browserToolDescriptor(s.id, live)!);
  }

  classifyCall(call: ToolCall, descriptor: ToolDescriptor): EffectHint { return classifyBrowserCall(call, descriptor); }

  private async ensurePage(): Promise<PageLike> {
    if (this.page) return this.page;
    if (this.launching) return this.launching;
    this.launching = (async () => {
      const exe = this.executable();
      if (!exe) throw new Error('BROWSER_UNAVAILABLE: no Chromium executable');
      const chromium = await loadChromium();
      const dir = this.profileDir();
      mkdirSync(dir, { recursive: true });
      const context = await launchWithSlot(() => chromium.launchPersistentContext(dir, { executablePath: exe, headless: this.headless(), args: ['--no-first-run', '--no-default-browser-check'] }), { liveContext: true, owner: 'browser-provider' });
      // OFFLINE / SAFE_LOCAL: nothing on the page may reach a non-loopback host either.
      await context.route('**/*', (route) => {
        const target = route.request().url();
        if (!(isOfflineRuntime() || isSafeLocalRuntime())) return route.continue();
        try {
          const u = new URL(target);
          if (u.protocol === 'data:' || u.protocol === 'about:' || u.protocol === 'blob:' || isLoopbackHost(u.hostname)) return route.continue();
        } catch { /* unparseable → abort */ }
        return route.abort();
      });
      context.on?.('close', () => { this.context = null; this.page = null; });
      this.context = context;
      this.page = context.pages()[0] ?? await context.newPage();
      return this.page;
    })();
    try { return await this.launching; } finally { this.launching = null; }
  }

  private async snapshotText(page: PageLike): Promise<string> {
    let text = '';
    try { text = String(await page.locator('body').ariaSnapshot({ timeout: 5_000 })); } catch { return ''; }
    // The ARIA snapshot carries field values: a password / card / one-time-code field's value is never read out.
    const pass = await this.interactables(page);
    const secret = new Set((pass?.items ?? []).filter((it) => it.sensitive).map((it) => normalizeName(it.name)));
    return text.replace(/^(\s*-\s+(?:textbox|searchbox|combobox|spinbutton)\s+"((?:[^"\\]|\\.)*)"[^:\n]*):\s.*$/gm, (line, head: string, name: string) => (
      secret.has(normalizeName(name)) || SENSITIVE_FIELD_RX.test(name) ? `${head}: (protected)` : line));
  }
  private async state(page: PageLike): Promise<{ url: string; snapshot: string; hash: string }> {
    const snapshot = await this.snapshotText(page);
    return { url: page.url(), snapshot, hash: createHash('sha256').update(`${page.url()}\n${snapshot}`).digest('hex') };
  }

  async observe(ctx: { tenantId: string }): Promise<ToolObservation> {
    const st = await this.statusFor(ctx.tenantId);
    if (st.state !== 'LIVE') return obs('UNAVAILABLE', st.detail, 'browser');
    if (!this.page) return obs('OK', 'No page is open.', 'browser');
    const s = await this.state(this.page);
    return { ...obs('OK', s.snapshot.slice(0, MAX_TEXT), `web:${s.url}`), untrusted: true, evidence: { beforeHash: s.hash } };
  }

  async execute(call: ToolCall, ctx: ToolExecContext): Promise<ToolObservation> {
    const spec = SPEC.get(call.toolId);
    if (!spec) return obs('FAILED', `Unknown browser tool ${call.toolId}.`, 'browser');
    const descriptor = browserToolDescriptor(spec.id)!;
    const hint = classifyBrowserCall(call, descriptor);
    if (spec.tier !== 'READ' && !ctx.approvalId) return obs('REFUSED', 'approval_required: this action needs an approval from the owner; nothing was done.', 'browser');
    if (hint.tier === 'PROHIBITED') return obs('REFUSED', `PROHIBITED: ${hint.reasons.join('; ')}. I never enter credentials or card details; you have to.`, 'browser');
    if (ctx.signal?.aborted) return obs('REFUSED', 'Stopped before acting; nothing was done.', 'browser');
    const st = await this.statusFor(ctx.tenantId);
    if (st.state !== 'LIVE') return obs('UNAVAILABLE', st.detail, 'browser');
    const a = call.args ?? {};
    ctx.audit({ kind: 'browser.execute', toolId: call.toolId, detail: `${call.toolId} tier ${hint.tier}` });

    // Navigation policy BEFORE launching anything.
    let target: string | null = null;
    if (spec.id === 'browser.open_url' || spec.id === 'browser.search') {
      const raw = spec.id === 'browser.search' ? `https://duckduckgo.com/?q=${encodeURIComponent(String(a.query ?? ''))}` : String(a.url ?? '');
      const screened = screenBrowserUrl(raw);
      if (!screened.ok) return obs('REFUSED', `${screened.code}: ${screened.reason}`, 'browser');
      target = screened.url;
    }

    let page: PageLike;
    try { page = await this.ensurePage(); }
    catch (error) { return obs('UNAVAILABLE', `The browser could not start: ${error instanceof Error ? error.message : String(error)}`.slice(0, 400), 'browser'); }
    const timeout = this.opts.navTimeoutMs ?? 15_000;

    switch (spec.id) {
      case 'browser.open_url': case 'browser.search': {
        try { await page.goto(target!, { waitUntil: 'domcontentloaded', timeout }); }
        catch (error) { return obs('FAILED', `The page did not load: ${error instanceof Error ? error.message.split('\n')[0] : String(error)}`, `web:${target}`); }
        const landed = page.url();
        const verified = landed.startsWith(new URL(target!).origin);
        return { ...obs('OK', verified ? `Opened ${landed}.` : `Opened ${target}, but the browser is on ${landed}.`, `web:${landed}`), verified };
      }
      case 'browser.back': {
        const before = page.url();
        await page.goBack({ timeout }).catch(() => null);
        return { ...obs('OK', `Went back to ${page.url()}.`, `web:${page.url()}`), verified: page.url() !== before };
      }
      case 'browser.snapshot': {
        const s = await this.state(page);
        const pass = await this.interactables(page);
        const refs = pass ? formatInteractables(pass.items, 1200) : '';
        const text = refs ? `${s.snapshot.slice(0, MAX_TEXT - refs.length - 40)}\n--- element refs ---\n${refs}` : s.snapshot;
        return { ...obs('OK', text.slice(0, MAX_TEXT), `web:${s.url}`), untrusted: true, evidence: { beforeHash: s.hash } };
      }
      case 'browser.screenshot': {
        const file = newEvidenceFile('browser-screen');
        await page.screenshot({ path: file.path });
        return { ...obs('OK', `Captured the page: ${file.url}`, `web:${page.url()}`), untrusted: true, evidence: { screenshotUrl: file.url } };
      }
      case 'browser.click': return this.click(page, String(a.role ?? ''), String(a.name ?? ''), call, typeof a.ref === 'string' ? a.ref : null);
      case 'browser.fill': return this.fill(page, String(a.role ?? 'textbox') || 'textbox', String(a.name ?? ''), String(a.value ?? ''), typeof a.ref === 'string' ? a.ref : null);
      case 'browser.press': {
        const key = String(a.key ?? '');
        if (!ALLOWED_KEYS.includes(key)) return obs('REFUSED', `Only these keys can be pressed: ${ALLOWED_KEYS.join(', ')}.`, 'browser');
        const before = await this.signals(page, call, null);
        await page.keyboard.press(key);
        await page.waitForTimeout(250);
        return this.verifyAfter(page, 'press', before, call, `Pressed ${key}.`, { targetLabel: key }, null);
      }
      default: return obs('FAILED', `Unhandled browser tool ${spec.id}.`, 'browser');
    }
  }

  private async nearestNames(page: PageLike, role: string, name: string): Promise<Array<{ label: string; ref: string; role?: string }>> {
    const snap = await this.snapshotText(page);
    const want = name.toLowerCase();
    const names = [...snap.matchAll(new RegExp(`-\\s+${role.replace(/[^a-z]/gi, '')}\\s+"([^"]+)"`, 'gi'))].map((m) => m[1]);
    return [...new Set(names)]
      .map((n) => ({ n, score: n.toLowerCase().includes(want) || want.includes(n.toLowerCase()) ? 2 : n.toLowerCase().split(/\s+/).some((w) => want.includes(w)) ? 1 : 0 }))
      .filter((x) => x.score > 0).sort((a, b) => b.score - a.score).slice(0, 5)
      .map((x) => ({ label: x.n, ref: `${role}:${x.n}`, role }));
  }

  /** The read-only interactables pass (label-first names + refs), or null when the page cannot run it. */
  private async interactables(page: PageLike): Promise<InteractablesPass | null> {
    if (typeof page.evaluate !== 'function') return null;
    try { return coercePass(await page.evaluate(interactablesExpression())); } catch { return null; }
  }

  /** The element behind a ref from the SAME read-only pass (no DOM stamping), or null. */
  private async handleFor(page: PageLike, ref: string): Promise<ElementHandleLike | null> {
    const expr = elementByRefExpression(ref);
    if (!expr || typeof page.evaluateHandle !== 'function') return null;
    try {
      const h = await page.evaluateHandle(expr);
      const el = typeof h?.asElement === 'function' ? h.asElement() : h;
      return el ?? null;
    } catch { return null; }
  }

  /** Page signals for per-action verification (url, title, focus, text, control count, the target's value/state). */
  private async signals(page: PageLike, call: ToolCall, target: { role: string; name: string } | null): Promise<PageSignals & { hash: string; snapshot: string }> {
    const s = await this.state(page);
    const pass = await this.interactables(page);
    let title: string | null = null;
    if (typeof page.title === 'function') { try { title = String(await page.title()); } catch { title = null; } }
    const expect = typeof call.expect === 'string' ? call.expect.trim().toLowerCase() : '';
    let tgt: PageSignals['target'] = null;
    if (target && pass) {
      const want = normalizeName(target.name);
      const match = pass.items.find((it) => normalizeName(it.name) === want && (!target.role || it.role === target.role));
      tgt = match ? { present: true, value: match.sensitive ? null : match.value, state: match.state } : { present: false };
    }
    const focusedItem = pass?.focusedRef ? pass.items.find((it) => it.ref === pass.focusedRef) : null;
    return {
      url: s.url, title,
      focused: pass ? (focusedItem ? `${focusedItem.ref}:${focusedItem.role}:${focusedItem.name}` : null) : undefined,
      textHash: createHash('sha256').update(s.snapshot).digest('hex'),
      interactableCount: pass ? pass.items.length : null,
      target: tgt,
      expectSeen: expect ? `${s.url}\n${s.snapshot}`.toLowerCase().includes(expect) : null,
      hash: s.hash, snapshot: s.snapshot,
    };
  }

  /** Several controls share the exact name: offer each one's element ref (never pick one). */
  private async refCandidates(page: PageLike, role: string, name: string, mode: 'click' | 'fill'): Promise<Array<{ label: string; ref: string; role?: string }> | null> {
    const pass = await this.interactables(page);
    if (!pass) return null;
    const r = resolveInteractable(pass.items, { role, name }, mode);
    return r.kind === 'ambiguous' ? r.candidates.slice(0, 5).map((it) => ({ label: it.name, ref: it.ref, role: it.role })) : null;
  }

  /** Label-first fallback: resolve role + name (or a ref) over the interactables. Unique only. */
  private async fallbackResolve(page: PageLike, query: { ref?: string | null; role?: string | null; name: string }, mode: 'click' | 'fill'): Promise<{ ok: true; item: Interactable; handle: ElementHandleLike } | { ok: false; observation: ToolObservation }> {
    const where = `web:${page.url()}`;
    const pass = await this.interactables(page);
    if (!pass) return { ok: false, observation: { ...obs('NEEDS_DISAMBIGUATION', `There is no ${query.role || 'control'} named exactly "${query.name}".`, where), candidates: await this.nearestNames(page, query.role || 'button', query.name) } };
    const r = resolveInteractable(pass.items, query, mode);
    const toCandidate = (it: Interactable) => ({ label: it.name, ref: it.ref, role: it.role });
    if (r.kind === 'ambiguous') return { ok: false, observation: { ...obs('NEEDS_DISAMBIGUATION', `${r.candidates.length} controls are named "${query.name}". Which one?`, where), candidates: r.candidates.slice(0, 5).map(toCandidate) } };
    if (r.kind === 'mismatch') return { ok: false, observation: obs('REFUSED', `Element ${query.ref} is now "${r.item.name}", not "${query.name}", so I did not touch it. Read the page again.`, where) };
    if (r.kind === 'missing') {
      // The nearest names from the ARIA snapshot (as before), with an interactables ref where one matches.
      const fromSnapshot = await this.nearestNames(page, query.role || (mode === 'fill' ? 'textbox' : 'button'), query.name);
      const byName = new Map(r.nearest.map((it) => [normalizeName(it.name), it] as const));
      const candidates = fromSnapshot.length
        ? fromSnapshot.map((c) => { const it = byName.get(normalizeName(c.label)); return it ? { label: c.label, ref: it.ref, role: it.role } : c; })
        : r.nearest.map(toCandidate);
      return { ok: false, observation: { ...obs('NEEDS_DISAMBIGUATION', `There is no ${query.role || 'control'} named exactly "${query.name}". Did you mean one of these?`, where), candidates } };
    }
    if (r.item.disabled) return { ok: false, observation: obs('REFUSED', `"${r.item.name}" is disabled on the page, so I did not touch it.`, where) };
    const handle = await this.handleFor(page, r.item.ref);
    if (!handle) return { ok: false, observation: obs('FAILED', `I found "${r.item.name}" but could not reach it on the page.`, where) };
    return { ok: true, item: r.item, handle };
  }

  private async click(page: PageLike, role: string, name: string, call: ToolCall, ref: string | null = null): Promise<ToolObservation> {
    const loc = ref ? null : page.getByRole(role, { name, exact: true });
    const count = loc ? await loc.count() : 0;
    if (loc && count > 1) return { ...obs('NEEDS_DISAMBIGUATION', `${count} ${role}s are named "${name}". Which one?`, `web:${page.url()}`), candidates: (await this.refCandidates(page, role, name, 'click')) ?? Array.from({ length: Math.min(count, 5) }, (_, i) => ({ label: name, ref: `${role}:${name}#${i + 1}`, role })) };
    if (loc && count === 1) {
      const before = await this.signals(page, call, { role, name });
      await loc.click({ timeout: 10_000 });
      await page.waitForTimeout(250);
      return this.verifyAfter(page, 'click', before, call, `Clicked the ${role} "${name}".`, { targetLabel: name, targetRole: role }, { role, name });
    }
    const found = await this.fallbackResolve(page, { ref, role, name }, 'click');
    if (!found.ok) return found.observation;
    if (found.item.sensitive) return obs('REFUSED', `PROHIBITED: "${found.item.name}" is a credential, card or one-time-code field. I never touch those; you have to.`, `web:${page.url()}`);
    const target = { role: found.item.role, name: found.item.name };
    const before = await this.signals(page, call, target);
    await found.handle.click({ timeout: 10_000 });
    await found.handle.dispose?.().catch(() => undefined);
    await page.waitForTimeout(250);
    return this.verifyAfter(page, 'click', before, call, `Clicked the ${found.item.role} "${found.item.name}".`, { targetLabel: found.item.name, targetRole: found.item.role, targetRef: found.item.ref }, target);
  }

  private async fill(page: PageLike, role: string, name: string, value: string, ref: string | null = null): Promise<ToolObservation> {
    const loc = ref ? null : page.getByRole(role, { name, exact: true });
    const count = loc ? await loc.count() : 0;
    if (loc && count > 1) return { ...obs('NEEDS_DISAMBIGUATION', `${count} fields are named "${name}". Which one?`, `web:${page.url()}`), candidates: (await this.refCandidates(page, role, name, 'fill')) ?? [] };
    const call: ToolCall = { toolId: 'browser.fill', args: { name, value } };
    if (loc && count === 1) {
      const attrs = await loc.evaluate((el: { type?: string; autocomplete?: string; getAttribute?: (n: string) => string | null }) => ({
        type: String(el.type ?? '').toLowerCase(), autocomplete: String(el.autocomplete || el.getAttribute?.('autocomplete') || '').toLowerCase(),
      }));
      if (attrs.type === 'password' || /(^|\s)cc-/.test(attrs.autocomplete) || /one-time-code|current-password|new-password/.test(attrs.autocomplete)) {
        return obs('REFUSED', `PROHIBITED: "${name}" is a ${attrs.type === 'password' ? 'password' : attrs.autocomplete} field. I never fill credentials, card details or one-time codes; you have to.`, `web:${page.url()}`);
      }
      const before = await this.signals(page, call, { role, name });
      await loc.fill(value, { timeout: 10_000 });
      const now = await loc.inputValue().catch(() => '');
      return this.verifyAfter(page, 'fill', before, call, `Filled "${name}".`, { targetLabel: name, targetRole: role }, { role, name }, { value, readBack: now });
    }
    const found = await this.fallbackResolve(page, { ref, role, name }, 'fill');
    if (!found.ok) return found.observation;
    if (found.item.sensitive) {
      return obs('REFUSED', `PROHIBITED: "${found.item.name}" is a ${found.item.inputType === 'password' ? 'password' : found.item.autocomplete || 'credential'} field. I never fill credentials, card details or one-time codes; you have to.`, `web:${page.url()}`);
    }
    const target = { role: found.item.role, name: found.item.name };
    const before = await this.signals(page, call, target);
    await found.handle.fill(value, { timeout: 10_000 });
    await found.handle.dispose?.().catch(() => undefined);
    return this.verifyAfter(page, 'fill', before, call, `Filled "${found.item.name}".`, { targetLabel: found.item.name, targetRole: found.item.role, targetRef: found.item.ref }, target, { value });
  }

  private async verifyAfter(page: PageLike, action: VerifiableAction, before: PageSignals & { hash: string }, call: ToolCall, done: string,
    target: { targetLabel?: string; targetRole?: string; targetRef?: string }, targetQuery: { role: string; name: string } | null, fill?: { value: string; readBack?: string }): Promise<ToolObservation> {
    const after = await this.signals(page, call, targetQuery);
    // A fill is read back through the locator when there is one (the interactables pass is the fallback).
    if (fill && typeof fill.readBack === 'string') after.target = { ...(after.target ?? { present: true }), present: true, value: fill.readBack };
    const expect = typeof call.expect === 'string' && call.expect.trim() ? call.expect : null;
    const v = actionVerification(action, before, after, { expectedValue: fill?.value ?? null, requireExpect: !!expect && action !== 'fill' });
    let note = '';
    if (!v.verified) {
      note = action === 'fill'
        ? ' But it did not take effect: the field does not hold that value.'
        : v.signals.some((x) => x !== 'target_still_visible') && !/nothing on the page changed/.test(v.reason)
          ? ` The page changed (${describeSignals(v.signals.filter((x) => x !== 'target_still_visible'))}), but I couldn't confirm the expected result.`
          : ' It did not take effect: nothing on the page changed.';
    }
    const text = action === 'fill' && !v.verified ? done.replace(/^Filled /, 'I typed into ').replace(/\.$/, '.') + note : `${done}${note}`;
    return {
      ...obs('OK', text, `web:${after.url}`), verified: v.verified,
      evidence: { beforeHash: verificationDigest(action, before, { expectedValue: fill?.value ?? null }), afterHash: verificationDigest(action, after, { expectedValue: fill?.value ?? null }), ...target },
      data: { verification: { action, signals: v.signals, reason: v.reason } },
    };
  }

  async shutdown(): Promise<void> {
    const c = this.context;
    this.context = null; this.page = null;
    if (c) await c.close().catch(() => undefined);
  }
}

function obs(status: ToolObservation['status'], text: string, provenance: string): ToolObservation {
  return { status, text: String(text).slice(0, MAX_TEXT), untrusted: false, provenance, verified: false };
}
