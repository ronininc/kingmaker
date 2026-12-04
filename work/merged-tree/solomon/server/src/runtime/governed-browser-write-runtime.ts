import { createHash } from 'node:crypto';
import { launchWithSlot } from './browser-instance-mutex.js';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync, unlinkSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { appendLedger } from '../storage/ledger.js';
import { getDataRoot } from '../utils/runtime-paths.js';
import { getCredentialForInjection } from '../storage/credentials-vault.js';
import { assertVaultActionAllowed } from './credential-access-gate.js';
import { detectLoginFields, type LoginFieldSnapshot } from '../connectors/login-form-detection.js';
import { importChromeCookiesForDomain, chromeSessionImportSupported, type ImportedCookie } from './chrome-session-import.js';
import { publishTurnEvent } from './turn-feed.js';
import { noteOperatorActivity } from './inbound-watcher-backoff.js';

// ── ONE governed, write-capable, login-portal browser runtime shared by EVERY
// connector (Shopify, Clover, Alibaba, and future providers). It generalizes the
// proven Shopify login-portal pattern into a single core so the connectors are
// built together and FUNCTION together.
//
// INFINITE BACKGROUND INSTANCES: a session is keyed by (provider, tenantId,
// account) — the account is the store domain/id — so MANY stores per provider run
// side by side. openLoginPortalSession is NON-BLOCKING: it launches the headed
// sign-in browser and returns immediately with AWAITING_LOGIN; a background
// watcher flips it to LIVE the moment the operator finishes signing in, so the
// operator (and Solomon) keep working while any number of logins are pending.
// Once a session is LIVE its profile persists, so writes run HEADLESS and
// CONCURRENTLY across every store — the "infinite stores in the background" path.
//
//   1. openLoginPortalSession  — headed persistent context per store; operator
//      signs in themselves (I never type the password); returns at once.
//   2. driveGovernedWrite      — reuses that store's persisted profile HEADLESSLY,
//      drives the admin UI, propose→confirm→execute + ledger audit. applied=true
//      only when the provider verifier proves the write landed. Runs concurrently.

export type PortalSessionStatus = 'LIVE' | 'AWAITING_LOGIN' | 'NONE' | 'EXPIRED' | 'BROWSER_UNAVAILABLE';

export interface PortalSessionState {
  provider: string;
  tenantId: string;
  account: string;
  status: PortalSessionStatus;
  adminUrl: string | null;
  openedAt: string | null;
  authenticatedAt: string | null;
  expiresAt: string | null;
  reason: string;
}

export type GovernedWriteStatus =
  | 'WRITE_APPLIED'
  | 'WRITE_PROPOSAL_PENDING_CONFIRMATION'
  | 'WRITE_SESSION_REQUIRED'
  | 'WRITE_BROWSER_UNAVAILABLE'
  | 'WRITE_FAILED'
  | 'WRITE_NOT_SUPPORTED';

export interface GovernedWriteResult {
  provider: string;
  account: string;
  action: string;
  status: GovernedWriteStatus;
  applied: boolean;
  landedUrl: string | null;
  reason: string;
  auditRecordId: string | null;
  auditHash: string | null;
}

export interface PortalWriteContext { page: unknown; params: Record<string, unknown>; domain: string; }
export interface PortalWriteOutcome { ok: boolean; landedUrl?: string | null; reason?: string }
export interface PortalProviderAdapter {
  provider: string;
  adminUrl(input: { domain: string }): string;
  isAuthenticated(currentUrl: string, domain: string): boolean;
  // Optional DEEP check for providers whose URL cannot distinguish signed-in from signed-out
  // (WhatsApp Web is web.whatsapp.com on both the QR screen and in the app): given the live
  // Playwright page, report whether the signed-in UI is actually present. When declared it is
  // ANDed with the URL check everywhere the runtime gates on authentication; it must be
  // read-only and fail closed (false) on any error.
  isAuthenticatedPage?: (page: unknown) => Promise<boolean>;
  writeOps: Record<string, (ctx: PortalWriteContext) => Promise<PortalWriteOutcome>>;
  // Whether this provider's authenticated session survives closing the browser
  // context and reopening the persisted profile in a FRESH (headless) context.
  // Server-rendered admins with persistent auth cookies (Shopify) do — default true.
  // Hardened financial SPAs (Clover) hold auth in memory/sessionStorage and/or
  // bot-detect headless, so a reopened context is NOT authenticated: set false, and
  // the runtime keeps the operator's authenticated context ALIVE and drives every
  // read/write through THAT living session instead of reopening cold.
  sessionPersistsToDisk?: boolean;
}

const SESSION_TTL_MS = 1000 * 60 * 60 * 12;   // a login is trusted 12h, then re-auth.
const LOGIN_WATCH_MS = 1000 * 60 * 10;         // watch a pending login up to 10 minutes (ONE timeout).
const LOGIN_EVENT_SETTLE_MS = 750;             // coalesce a burst of page events into one auth check.

function accountKey(input: { domain?: string; account?: string }): string {
  return safeKey(String(input.account || input.domain || 'default'));
}
function safeKey(s: string): string { return String(s || '').replace(/[^a-zA-Z0-9_.-]/g, '_').slice(0, 80) || 'default'; }

function portalRoot(): string {
  const dir = join(getDataRoot(), 'connector-portal-sessions');
  mkdirSync(dir, { recursive: true });
  return dir;
}
function instanceDir(provider: string, tenantId: string, account: string): string {
  const dir = join(portalRoot(), `${safeKey(provider)}__${safeKey(tenantId)}__${account}`);
  mkdirSync(dir, { recursive: true });
  return dir;
}
function profileDir(provider: string, tenantId: string, account: string): string {
  const dir = join(instanceDir(provider, tenantId, account), 'profile');
  mkdirSync(dir, { recursive: true });
  return dir;
}
function sessionFile(provider: string, tenantId: string, account: string): string {
  return join(instanceDir(provider, tenantId, account), 'session.json');
}

/**
 * The Solomon source checkout this module runs from, or null when it runs from a packaged app. A checkout
 * (fresh clone, `npm run desktop:run`'s staged desktop/build/runtime, or a tsx run) has the repo root with
 * scripts/fresh-clone-setup.mjs + server/package.json somewhere above this file; a packaged app's
 * Resources/solomon-runtime never ships that setup script. SOLOMON_PACKAGED_RUNTIME is NOT a signal here:
 * desktop/main.mjs sets it for the dev desktop backend too.
 */
export function solomonSourceCheckoutRoot(startDir: string = dirname(fileURLToPath(import.meta.url))): string | null {
  let dir = startDir;
  for (let i = 0; i < 12; i += 1) {
    if (existsSync(join(dir, 'scripts', 'fresh-clone-setup.mjs')) && existsSync(join(dir, 'server', 'package.json'))) return dir;
    const parent = dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return null;
}

/**
 * The exact, runnable instruction for installing the pinned browser runtime. A source checkout runs
 * the repo's own pinned Playwright CLI (a bare `playwright` is not on PATH on a fresh machine) INTO the
 * directory this backend reads (PLAYWRIGHT_BROWSERS_PATH — the desktop backend points it at
 * <userData>/runtimes/playwright-browsers; without it the CLI would fill ~/.cache/ms-playwright and the
 * app would still report CONFIG_HOLD).
 *
 * A packaged app has no remedy it can run itself: scripts/solomon-stage-browser-runtime.mjs bundles ONLY the
 * Chromium headless shell (the full Chromium app is excluded — Gatekeeper-incompatible), while the governed
 * login portals open a HEADED browser for the operator's one-time sign-in, which needs the full build.
 * Reinstalling ships the same headless-only runtime, so the message says so and names the path that does
 * work (a source checkout, where `npm run setup` installs the full pinned Chromium).
 */
export const PACKAGED_BROWSER_REMEDY = 'governed login portals need the full Chromium browser, which the packaged Solomon app does not include '
  + '(it bundles only the Chromium headless shell, and reinstalling or updating the app does not add it) — to use login portals, '
  + 'run Solomon from a source checkout: `npm run setup` installs the pinned Chromium, then `npm run desktop:run`';
export function browserRuntimeInstallInstruction(
  env: NodeJS.ProcessEnv = process.env,
  opts: { checkoutRoot?: string | null; platform?: NodeJS.Platform } = {},
): string {
  const root = opts.checkoutRoot !== undefined ? opts.checkoutRoot : solomonSourceCheckoutRoot();
  if (!root) return PACKAGED_BROWSER_REMEDY;
  const install = 'npm --prefix server exec -- playwright install chromium';
  const browsersPath = String(env.PLAYWRIGHT_BROWSERS_PATH ?? '').trim();
  const command = !browsersPath ? install
    : (opts.platform ?? process.platform) === 'win32'
      ? `$env:PLAYWRIGHT_BROWSERS_PATH="${browsersPath}"; ${install}   (PowerShell)`
      : `PLAYWRIGHT_BROWSERS_PATH="${browsersPath}" ${install}`;
  return `from the Solomon folder (${root}) run: ${command}`;
}

type ExecutablePathProvider = () => string | null;
function pinnedChromiumExecutablePath(specifier: 'playwright' | 'patchright'): string | null {
  try {
    const chromium = createRequire(import.meta.url)(specifier)?.chromium;
    const path = typeof chromium?.executablePath === 'function' ? String(chromium.executablePath()) : '';
    return path || null;
  } catch { return null; }
}
const defaultExecutablePathProviders: ExecutablePathProvider[] = [
  () => pinnedChromiumExecutablePath('playwright'),
  // Patchright is preferred by loadChromium() when installed; its own pinned build counts too.
  () => pinnedChromiumExecutablePath(['patch', 'right'].join('') as 'patchright'),
];
let _executablePathProviders: ExecutablePathProvider[] = defaultExecutablePathProviders;
/** Test seam: swap the pinned-executable resolvers (null restores the real Playwright/Patchright lookup). */
export function __setBrowserExecutablePathProvidersForTests(providers: ExecutablePathProvider[] | null): void {
  _executablePathProviders = providers ?? defaultExecutablePathProviders;
}

/**
 * REVISION-EXACT: the runtime counts as installed only when the executable of the Chromium build the
 * installed Playwright (or Patchright) is pinned to exists (honouring PLAYWRIGHT_BROWSERS_PATH, which
 * executablePath() already resolves). A cache holding some OTHER revision (e.g. chromium-1194 from
 * another project) is NOT an install — launching would fail. An injected test chromium is, by
 * construction, the runtime.
 */
export function browserRuntimeInstalled(): boolean {
  if (_chromiumOverride) return true;
  for (const provider of _executablePathProviders) {
    try {
      const executable = provider();
      if (executable && existsSync(executable)) return true;
    } catch { /* next */ }
  }
  return false;
}

export function governedBrowserWriteStatus() {
  const installed = browserRuntimeInstalled();
  return {
    engine: 'Playwright Chromium (governed login-portal)',
    browserState: installed ? 'AVAILABLE' : 'CONFIG_HOLD',
    writeCapable: installed,
    loginPortalPrimary: true,
    apiFallbackOptional: true,
    concurrentInstances: pending.size,
    reason: installed
      ? 'Governed login-portal write runtime is available. Each store becomes write-ready once the operator signs in once through its portal; any number run in the background.'
      : `Managed browser runtime is not installed — ${browserRuntimeInstallInstruction()}. Login-portal writes fail closed until then; no API is required.`,
  };
}

// Test seams for the portal browser loader. An injected chromium wins FIRST (the
// keep-alive / governed-portal proofs use it); the module resolver can also be swapped
// so a proof exercises the patchright-preferred / playwright-fallback path with neither
// package installed. Both default to the real runtime behaviour.
let _chromiumOverride: any = null;
type BrowserModuleResolver = (specifier: 'patchright' | 'playwright') => Promise<any>;
const defaultBrowserModuleResolver: BrowserModuleResolver = (specifier) => {
  if (specifier === 'patchright') {
    // Assemble the specifier at runtime so this OPTIONAL dep is never statically
    // resolved by tsc or pulled into the esbuild bundle: it need not be installed
    // to typecheck or package, and a missing patchright simply throws here so the
    // caller falls back to Playwright.
    const optional = ['patch', 'right'].join('');
    return import(optional);
  }
  return import('playwright');
};
let _resolveBrowserModule: BrowserModuleResolver = defaultBrowserModuleResolver;
export function __setPortalChromiumForTests(chromium: any): void { _chromiumOverride = chromium; }
export function __setPortalBrowserModuleResolverForTests(resolver: BrowserModuleResolver | null): void {
  _resolveBrowserModule = resolver ?? defaultBrowserModuleResolver;
}
export function __resetPortalRuntimeForTests(): void { _chromiumOverride = null; _resolveBrowserModule = defaultBrowserModuleResolver; for (const record of pending.values()) { record.stopWatch?.(); try { void record.context.close(); } catch { /* fixture teardown */ } } pending.clear(); closeAllLivePortalContexts(); invalidSessions.clear(); }

export async function loadChromium(): Promise<any> {
  if (_chromiumOverride) return _chromiumOverride; // injected fake chromium wins first
  // PREFER Patchright — an Apache-2.0 drop-in Playwright-Chromium fork that closes
  // the automation leaks Cloudflare's bot-detection fingerprints (Runtime.enable,
  // navigator.webdriver, isolated execution context) — so the operator's OWN
  // consented headless logins stop bouncing to /login on Clover & Shopify. Falls
  // back to plain Playwright when patchright is absent (the operator runs `npm i`
  // + `npx patchright install chromium` once). Reliability only: NO CAPTCHA-solving,
  // proxy-rotation, or fingerprint-impersonation is added here.
  try {
    const patch = await _resolveBrowserModule('patchright');
    const patchChromium = (patch as { chromium?: unknown }).chromium
      ?? (patch as { default?: { chromium?: unknown } }).default?.chromium;
    if (patchChromium) return patchChromium;
  } catch { /* patchright not installed — fall back to Playwright below */ }
  const mod = await _resolveBrowserModule('playwright');
  const chromium = (mod as { chromium?: unknown }).chromium;
  if (!chromium) throw new Error('BROWSER_RUNTIME_UNAVAILABLE');
  return chromium;
}

// In-memory registry of login-portal instances currently AWAITING_LOGIN. LIVE
// sessions are persisted to disk (session.json + the browser profile), so they
// survive restarts and don't need to sit in memory. This map only holds the open
// headed contexts + watchers for logins still in progress — any number at once.
interface PendingInstance { provider: string; tenantId: string; account: string; adminUrl: string; openedAt: string; context: any; stopWatch: (() => void) | null; persistsToDisk: boolean; }
const pending = new Map<string, PendingInstance>();

// LIVING authenticated contexts. After the operator signs in we DON'T tear the
// context down — hardened SPAs lose their session when reopened cold — we keep it
// here and drive every governed read/write through this same authenticated window.
// Keyed by instanceId; one per (provider, tenantId, account).
interface LivePortalContext { provider: string; tenantId: string; account: string; adminUrl: string; context: any; authenticatedAt: string; expiresAt: string; persistsToDisk: boolean; busy: boolean; detachClose?: () => void; }
const liveContexts = new Map<string, LivePortalContext>();
const invalidSessions = new Set<string>();

function holdLiveContext(record: LivePortalContext): void {
  const id = instanceId(record.provider, record.tenantId, record.account);
  liveContexts.get(id)?.detachClose?.();
  invalidSessions.delete(id);
  liveContexts.set(id, record);
  const onClose = () => {
    if (liveContexts.get(id) !== record) return;
    liveContexts.delete(id); record.detachClose?.();
    publishConnectorPortalEvent({ ...record, status: 'ABANDONED', reason: 'closed' });
  };
  record.context?.on?.('close', onClose);
  record.detachClose = () => { (record.context?.off ?? record.context?.removeListener)?.call(record.context, 'close', onClose); };
  publishConnectorPortalEvent({ ...record, status: 'LIVE' });
}

/** A verified authentication failure invalidates the disk marker too, not just its window. */
function invalidatePortalSession(provider: string, tenantId: string, account: string): void {
  const id = instanceId(provider, tenantId, account);
  invalidSessions.add(id);
  try { unlinkSync(sessionFile(provider, tenantId, account)); } catch { /* in-process fail-closed guard remains */ }
  const live = liveContexts.get(id);
  if (live) { liveContexts.delete(id); live.detachClose?.(); }
  publishConnectorPortalEvent({ provider, tenantId, account, status: 'ABANDONED', reason: 'session_stale' });
}

function instanceId(provider: string, tenantId: string, account: string): string { return `${safeKey(provider)}:${safeKey(tenantId)}:${account}`; }

/** URL check + the adapter's optional deep page check. `patienceMs` keeps retrying while an
 *  SPA hydrates (WhatsApp Web takes seconds after domcontentloaded before the chat list
 *  exists). URL-only providers are unaffected: their single synchronous check runs once. */
async function adapterAuthed(page: any, adapter: PortalProviderAdapter, domain: string, patienceMs = 0): Promise<boolean> {
  const deadline = Date.now() + patienceMs;
  for (;;) {
    let authed = adapter.isAuthenticated(String(page.url()), domain);
    if (authed && adapter.isAuthenticatedPage) authed = await adapter.isAuthenticatedPage(page).then(Boolean).catch(() => false);
    if (authed) return true;
    if (Date.now() >= deadline) return false;
    await page.waitForTimeout?.(1500);
  }
}

/** The living authenticated context for a store, or null (also reaps it if the TTL passed). */
function getLiveContext(provider: string, tenantId: string, account: string): LivePortalContext | null {
  const id = instanceId(provider, tenantId, account);
  const lc = liveContexts.get(id);
  if (!lc) return null;
  if (Date.parse(lc.expiresAt) <= Date.now()) { liveContexts.delete(id); lc.detachClose?.(); try { void lc.context.close(); } catch { /* ignore */ } publishConnectorPortalEvent({ ...lc, status: 'ABANDONED', reason: 'expired' }); return null; }
  return lc;
}

/** Best-effort teardown of every living portal window (process shutdown). */
export function closeAllLivePortalContexts(): void {
  for (const lc of liveContexts.values()) { try { void lc.context.close(); } catch { /* ignore */ } }
  liveContexts.clear();
}
let livePortalExitHookInstalled = false;
function installLivePortalExitHook(): void {
  if (livePortalExitHookInstalled) return;
  livePortalExitHookInstalled = true;
  try { process.once('exit', () => closeAllLivePortalContexts()); } catch { /* ignore */ }
}

function readSession(provider: string, tenantId: string, account: string): { adminUrl: string; openedAt: string; authenticatedAt: string; expiresAt: string; persistsToDisk?: boolean } | null {
  if (invalidSessions.has(instanceId(provider, tenantId, account))) return null;
  try {
    const v = JSON.parse(readFileSync(sessionFile(provider, tenantId, account), 'utf8'));
    if (v && typeof v.authenticatedAt === 'string' && typeof v.expiresAt === 'string') return v;
  } catch { /* none */ }
  return null;
}

export function loginPortalSessionState(provider: string, tenantId: string, account: string): PortalSessionState {
  const base = { provider, tenantId, account, adminUrl: null as string | null, openedAt: null as string | null, authenticatedAt: null as string | null, expiresAt: null as string | null };
  if (!browserRuntimeInstalled()) return { ...base, status: 'BROWSER_UNAVAILABLE', reason: 'Managed browser runtime is not installed, so no governed login session can exist yet.' };
  const p = pending.get(instanceId(provider, tenantId, account));
  if (p) return { ...base, adminUrl: p.adminUrl, openedAt: p.openedAt, status: 'AWAITING_LOGIN', reason: `A sign-in browser is open for ${provider}/${account}; complete sign-in to make it live. Other work continues meanwhile.` };
  // A LIVING authenticated context is the strongest, reuse-proven form of LIVE.
  const live = getLiveContext(provider, tenantId, account);
  if (live) return { ...base, adminUrl: live.adminUrl, openedAt: null, authenticatedAt: live.authenticatedAt, expiresAt: live.expiresAt, status: 'LIVE', reason: `A governed ${provider} admin session is live for ${account} (authenticated window held open for reuse).` };
  const s = readSession(provider, tenantId, account);
  if (!s) return { ...base, status: 'NONE', reason: `No governed ${provider} login session for ${account}. Open the login portal and sign in once.` };
  if (Date.parse(s.expiresAt) <= Date.now()) return { ...base, adminUrl: s.adminUrl, openedAt: s.openedAt, authenticatedAt: s.authenticatedAt, expiresAt: s.expiresAt, status: 'EXPIRED', reason: `The governed ${provider} login session for ${account} expired. Re-open the portal and sign in again.` };
  // Session file present + unexpired, but no living context. For providers whose
  // auth does NOT survive a cold reopen, that file is NOT a reusable session — do
  // not claim LIVE off a stale marker (that was the old fake-green). Only providers
  // that persist to disk are trusted LIVE from the file alone.
  if (s.persistsToDisk === false) return { ...base, adminUrl: s.adminUrl, openedAt: s.openedAt, authenticatedAt: s.authenticatedAt, expiresAt: s.expiresAt, status: 'NONE', reason: `The ${provider} session for ${account} is context-bound and its authenticated window is no longer open (e.g. after a restart). Re-open the portal and sign in once — it stays live for reuse.` };
  return { ...base, adminUrl: s.adminUrl, openedAt: s.openedAt, authenticatedAt: s.authenticatedAt, expiresAt: s.expiresAt, status: 'LIVE', reason: `A governed ${provider} admin login session is live for ${account}.` };
}

/** Every store instance for a tenant, across every provider — the whole background fleet. */
export function listLoginPortalSessions(tenantId: string, adapters: PortalProviderAdapter[]): PortalSessionState[] {
  const out: PortalSessionState[] = [];
  const seen = new Set<string>();
  // Pending (in-memory) first.
  for (const p of pending.values()) {
    if (p.tenantId !== tenantId) continue;
    out.push(loginPortalSessionState(p.provider, tenantId, p.account));
    seen.add(instanceId(p.provider, tenantId, p.account));
  }
  // Then persisted sessions on disk.
  try {
    for (const entry of readdirSync(portalRoot())) {
      const [prov, ten, ...acc] = entry.split('__');
      const account = acc.join('__');
      if (ten !== safeKey(tenantId) || !account) continue;
      if (!adapters.some((a) => safeKey(a.provider) === prov)) continue;
      const id = instanceId(prov, tenantId, account);
      if (seen.has(id)) continue;
      seen.add(id);
      out.push(loginPortalSessionState(prov, tenantId, account));
    }
  } catch { /* no sessions dir yet */ }
  return out;
}

function audit(input: { tenantId: string; userId: string; provider: string; account: string; action: string; response: Record<string, unknown> }) {
  const record = appendLedger({
    tenantId: input.tenantId,
    userId: input.userId,
    requestPayload: { action: `connector.portal.${input.provider}.${input.action}`, account: input.account, operatorApproved: true, loginPortalPrimary: true },
    responsePayload: input.response,
    recordType: 'ACTION',
  });
  return { auditRecordId: record.id, auditHash: record.hash };
}

function hostFromUrl(u: string): string {
  try { return new URL(u).hostname; } catch { return ''; }
}

/**
 * IMPORT-SESSION-ONCE ([[tss-login-portal-connector-doctrine]]). Snapshot the operator's EXISTING
 * Chrome logins for this provider's domain(s) into the just-launched Solomon profile, so the portal
 * comes up already authenticated instead of asking the operator to sign in again. Best-effort and
 * FAIL-OPEN to the manual login: any failure (unsupported OS, keychain denied, stale/no cookies)
 * just leaves the operator to sign in normally — nothing is ever blocked or thrown. Cookie VALUES
 * are never logged or audited; only counts and reasons. Returns an audit-safe summary.
 */
async function importOperatorChromeSession(context: any, hosts: string[], profile?: string): Promise<{ supported: boolean; imported: number; injected: number; domains: string[]; reason: string }> {
  if (!chromeSessionImportSupported()) return { supported: false, imported: 0, injected: 0, domains: [], reason: 'unsupported_platform' };
  const seen = new Set<string>();
  const merged: ImportedCookie[] = [];
  const domains: string[] = [];
  const reasons: string[] = [];
  for (const host of hosts) {
    if (!host) continue;
    const result = importChromeCookiesForDomain(host, { profile });
    if (domains.indexOf(result.domainScope) === -1) domains.push(result.domainScope);
    if (!result.ok) { reasons.push(`${result.domainScope}:${result.reason}`); continue; }
    for (const cookie of result.cookies) {
      const dedupeKey = `${cookie.name}␟${cookie.domain}␟${cookie.path}`;
      if (seen.has(dedupeKey)) continue;
      seen.add(dedupeKey);
      merged.push(cookie);
    }
  }
  if (merged.length === 0) return { supported: true, imported: 0, injected: 0, domains, reason: reasons[0] ?? 'no_cookies' };
  // Playwright rejects SameSite=None without Secure; drop such cookies to Lax so one bad entry never
  // fails the whole batch. Then inject batch-first, falling back to per-cookie so a single rejected
  // cookie can't lose the rest of a live session.
  const sanitized = merged.map((c) => (c.sameSite === 'None' && !c.secure ? { ...c, sameSite: 'Lax' as const } : c));
  let injected = 0;
  try {
    await context.addCookies(sanitized);
    injected = sanitized.length;
  } catch {
    for (const cookie of sanitized) {
      try { await context.addCookies([cookie]); injected += 1; } catch { /* skip the one Playwright rejects */ }
    }
  }
  return { supported: true, imported: merged.length, injected, domains, reason: injected ? 'imported' : 'inject_failed' };
}

/**
 * NON-BLOCKING: open the governed login portal for one store. Launches a HEADED
 * persistent-context browser at the provider admin and returns IMMEDIATELY with
 * AWAITING_LOGIN. A background watcher flips the session to LIVE the moment the
 * operator finishes signing in — so the operator and Solomon keep working, and
 * any number of stores can be opening at once. I never handle the password.
 */
export async function openLoginPortalSession(input: { provider: string; adapter: PortalProviderAdapter; domain: string; account?: string; tenantId: string; userId: string; operatorConfirmed?: boolean; importChromeSession?: boolean; chromeProfile?: string }): Promise<PortalSessionState> {
  const { provider, adapter, domain, tenantId } = input;
  const account = accountKey({ domain, account: input.account });
  const base = { provider, tenantId, account, authenticatedAt: null as string | null, expiresAt: null as string | null };
  if (input.operatorConfirmed !== true) return { ...base, status: 'NONE', adminUrl: null, openedAt: null, reason: 'Opening a governed login portal is operator-gated: pass operatorConfirmed:true.' };
  if (!browserRuntimeInstalled()) return { ...base, status: 'BROWSER_UNAVAILABLE', adminUrl: null, openedAt: null, reason: `Managed browser runtime is not installed — ${browserRuntimeInstallInstruction()}.` };
  const id = instanceId(provider, tenantId, account);
  const existing = pending.get(id);
  if (existing) return { ...base, status: 'AWAITING_LOGIN', adminUrl: existing.adminUrl, openedAt: existing.openedAt, reason: `A sign-in browser is already open for ${provider}/${account}.` };
  const live = loginPortalSessionState(provider, tenantId, account);
  if (live.status === 'LIVE') return live;

  const adminUrl = adapter.adminUrl({ domain });
  const openedAt = new Date().toISOString();
  let context: any;
  try {
    const chromium = await loadChromium();
    context = await launchWithSlot(() => chromium.launchPersistentContext(profileDir(provider, tenantId, account), { headless: false, viewport: { width: 1440, height: 1000 }, acceptDownloads: false }), { liveContext: true, owner: 'connector-portal' });
  } catch (error) {
    return { ...base, status: 'BROWSER_UNAVAILABLE', adminUrl, openedAt, reason: `Login portal could not open (needs a display/GUI session): ${(error as Error).message}` };
  }
  const record: PendingInstance = { provider, tenantId, account, adminUrl, openedAt, context, stopWatch: null, persistsToDisk: adapter.sessionPersistsToDisk !== false };
  pending.set(id, record);
  installLivePortalExitHook();
  audit({ tenantId, userId: input.userId, provider, account, action: 'open', response: { status: 'AWAITING_LOGIN' } });
  publishConnectorPortalEvent({ provider, tenantId, account, status: 'AWAITING_LOGIN' });

  // IMPORT-SESSION-ONCE. When the operator opted to reuse their real Chrome logins, snapshot this
  // provider's cookies from their live Chrome into THIS profile before the portal navigates — so a
  // valid session is recognized on the first auth poll and the operator is never asked to sign in
  // again. Fail-open: on any failure the manual sign-in below simply proceeds. Never logs values.
  if (input.importChromeSession === true) {
    try {
      const hosts = [hostFromUrl(adminUrl), String(domain || '')].filter(Boolean);
      const summary = await importOperatorChromeSession(context, hosts, input.chromeProfile);
      audit({ tenantId, userId: input.userId, provider, account, action: 'session_import', response: { supported: summary.supported, cookiesImported: summary.imported, cookiesInjected: summary.injected, domains: summary.domains, reason: summary.reason } });
    } catch { /* fail-open to manual sign-in */ }
  }

  // Navigate + watch for authentication entirely in the background.
  void (async () => {
    try {
      const page = context.pages()[0] ?? await context.newPage();
      await page.goto(adminUrl, { waitUntil: 'domcontentloaded', timeout: 30_000 }).catch(() => undefined);
      // EVENTS, NOT POLLING: the auth check runs when the page actually changes (navigation, load, a
      // network response — an SPA login finishes with an XHR), never on a clock. The 10-minute cap is
      // one timeout; closing the sign-in window abandons immediately instead of waiting it out.
      record.stopWatch = watchLoginByPageEvents({
        page,
        context,
        isAuthed: () => adapterAuthed(page, adapter, domain),
        onAuthed: () => finishLogin(id, record, input.userId),
        onAbandon: (reason) => abandonLogin(id, record, input.userId, reason),
        capMs: LOGIN_WATCH_MS,
      });
    } catch { await abandonLogin(id, record, input.userId, 'nav_error'); }
  })();

  return { ...base, status: 'AWAITING_LOGIN', adminUrl, openedAt, reason: `Sign-in browser opened for ${provider}/${account}. Complete sign-in; it becomes live automatically. Keep working meanwhile.` };
}

/**
 * Watch a pending sign-in through Playwright page EVENTS. `framenavigated` (main frame, including
 * same-document pushState routes), `load` and `response` each schedule ONE coalesced auth check;
 * a burst of events inside settleMs collapses into a single check, and a check already running
 * re-runs once afterward rather than stacking. `capMs` is a single timeout. A closed page or
 * context abandons at once. Returns a detach that removes every listener and the timers.
 */
export function watchLoginByPageEvents(input: {
  page: any;
  context?: any;
  isAuthed: () => Promise<boolean>;
  onAuthed: () => Promise<void> | void;
  onAbandon: (reason: string) => Promise<void> | void;
  capMs: number;
  settleMs?: number;
}): () => void {
  const { page, context } = input;
  const settleMs = Math.max(0, input.settleMs ?? LOGIN_EVENT_SETTLE_MS);
  let done = false;
  let checking = false;
  let recheck = false;
  let settle: ReturnType<typeof setTimeout> | null = null;
  const off = (target: any, event: string, fn: (...args: any[]) => void) => { try { (target?.off ?? target?.removeListener)?.call(target, event, fn); } catch { /* target gone */ } };
  const detach = () => {
    if (settle) { clearTimeout(settle); settle = null; }
    clearTimeout(cap);
    off(page, 'framenavigated', onFrameNavigated);
    off(page, 'load', onPageEvent);
    off(page, 'response', onPageEvent);
    off(page, 'close', onClosed);
    off(context, 'close', onClosed);
  };
  const settleOnce = async (fn: () => Promise<void> | void) => {
    if (done) return;
    done = true;
    detach();
    try { await fn(); } catch { /* the record's own teardown owns failures */ }
  };
  const check = async (): Promise<void> => {
    if (done) return;
    if (checking) { recheck = true; return; }
    checking = true;
    let authed = false;
    try { authed = await input.isAuthed(); }
    catch { checking = false; await settleOnce(() => input.onAbandon('error')); return; }
    checking = false;
    if (authed) { await settleOnce(() => input.onAuthed()); return; }
    if (recheck && !done) { recheck = false; await check(); }
  };
  const schedule = () => {
    if (done || settle) return; // one pending check absorbs the whole burst
    settle = setTimeout(() => { settle = null; void check(); }, settleMs);
  };
  function onPageEvent() { schedule(); }
  function onFrameNavigated(frame: any) {
    let main: any = null;
    try { main = typeof page?.mainFrame === 'function' ? page.mainFrame() : null; } catch { main = null; }
    if (!main || !frame || frame === main) schedule();
  }
  function onClosed() { void settleOnce(() => input.onAbandon('closed')); }
  const cap = setTimeout(() => { void settleOnce(() => input.onAbandon('timeout')); }, Math.max(1, input.capMs));
  (cap as { unref?: () => void }).unref?.();
  page?.on?.('framenavigated', onFrameNavigated);
  page?.on?.('load', onPageEvent);
  page?.on?.('response', onPageEvent);
  page?.on?.('close', onClosed);
  context?.on?.('close', onClosed);
  void check(); // the page may already be authenticated (imported Chrome session)
  return () => { done = true; detach(); };
}

/** A login finished or was abandoned: tell the tenant's live feed so the portal panel updates now. */
export function publishConnectorPortalEvent(input: { provider: string; tenantId: string; account: string; status: 'AWAITING_LOGIN' | 'LIVE' | 'ABANDONED'; reason?: string }): void {
  const phase = input.status === 'LIVE' ? 'executed' : input.status === 'ABANDONED' ? 'failed' : 'executing';
  const detail = input.status === 'LIVE'
    ? `${input.provider}/${input.account} sign-in finished — session is live`
    : input.status === 'ABANDONED'
      ? `${input.provider}/${input.account} sign-in abandoned (${input.reason ?? 'unknown'})`
      : `${input.provider}/${input.account} sign-in window open — awaiting operator login`;
  try {
    publishTurnEvent(`connector-portal:${input.provider}:${input.account}`, phase, detail, {
      engine: null,
      tenantId: input.tenantId,
      meta: { kind: 'connector-portal', provider: input.provider, account: input.account, status: input.status, ...(input.reason ? { reason: input.reason } : {}) },
    });
  } catch { /* observation never breaks the login */ }
}

async function finishLogin(id: string, record: PendingInstance, userId: string) {
  if (record.stopWatch) { record.stopWatch(); record.stopWatch = null; }
  const authenticatedAt = new Date().toISOString();
  const expiresAt = new Date(Date.now() + SESSION_TTL_MS).toISOString();
  try { writeFileSync(sessionFile(record.provider, record.tenantId, record.account), JSON.stringify({ provider: record.provider, tenantId: record.tenantId, account: record.account, adminUrl: record.adminUrl, openedAt: record.openedAt, authenticatedAt, expiresAt, persistsToDisk: record.persistsToDisk }, null, 2)); } catch { /* ignore */ }
  // KEEP THE AUTHENTICATED CONTEXT ALIVE. Closing it and reopening the profile cold
  // loses the session on hardened SPAs (Clover holds auth in memory/sessionStorage
  // and bot-detects headless), which is why a reopened profile bounced to /login.
  // Reusing THIS living, operator-authenticated window is the reliable governed path
  // — and it matches the evidence doctrine: writes happen in a real, visible window.
  pending.delete(id);
  holdLiveContext({ provider: record.provider, tenantId: record.tenantId, account: record.account, adminUrl: record.adminUrl, context: record.context, authenticatedAt, expiresAt, persistsToDisk: record.persistsToDisk, busy: false });
  audit({ tenantId: record.tenantId, userId, provider: record.provider, account: record.account, action: 'login_complete', response: { status: 'LIVE', expiresAt, heldOpenForReuse: true } });
  noteOperatorActivity(); // a fresh sign-in: the inbound watchers return to base cadence
}
async function abandonLogin(id: string, record: PendingInstance, userId: string, reason: string) {
  if (record.stopWatch) { record.stopWatch(); record.stopWatch = null; }
  if (pending.get(id) !== record) return; // already finished or abandoned
  try { await record.context.close(); } catch { /* ignore */ }
  pending.delete(id);
  audit({ tenantId: record.tenantId, userId, provider: record.provider, account: record.account, action: 'login_abandoned', response: { status: 'AWAITING_LOGIN', reason } });
  publishConnectorPortalEvent({ provider: record.provider, tenantId: record.tenantId, account: record.account, status: 'ABANDONED', reason });
}

/**
 * Perform a governed WRITE through a store's persisted login. propose→confirm→
 * execute. Reuses the store's profile HEADLESSLY so many stores write concurrently
 * in the background. applied=true only when the provider verifier proves it landed.
 */
export async function driveGovernedWrite(input: { provider: string; adapter: PortalProviderAdapter; action: string; params: Record<string, unknown>; domain: string; account?: string; tenantId: string; userId: string; operatorConfirmed?: boolean; timeoutMs?: number }): Promise<GovernedWriteResult> {
  const { provider, adapter, action, tenantId } = input;
  const account = accountKey({ domain: input.domain, account: input.account });
  const base = { provider, account, action, applied: false, landedUrl: null as string | null, auditRecordId: null as string | null, auditHash: null as string | null };
  const op = adapter.writeOps[action];
  if (!op) return { ...base, status: 'WRITE_NOT_SUPPORTED', reason: `Provider ${provider} has no governed write op "${action}".` };
  if (input.operatorConfirmed !== true) return { ...base, status: 'WRITE_PROPOSAL_PENDING_CONFIRMATION', reason: `Proposed ${provider}/${account} write "${action}". Consequential — confirm (operatorConfirmed:true / vocal consent) to execute through the login-portal session.` };

  const session = loginPortalSessionState(provider, tenantId, account);
  if (session.status === 'BROWSER_UNAVAILABLE') { const a = audit({ tenantId, userId: input.userId, provider, account, action, response: { status: 'WRITE_BROWSER_UNAVAILABLE', applied: false } }); return { ...base, ...a, status: 'WRITE_BROWSER_UNAVAILABLE', reason: session.reason }; }
  if (session.status !== 'LIVE') { const a = audit({ tenantId, userId: input.userId, provider, account, action, response: { status: 'WRITE_SESSION_REQUIRED', applied: false, sessionStatus: session.status } }); return { ...base, ...a, status: 'WRITE_SESSION_REQUIRED', reason: `No live ${provider} login session for ${account}. Open the portal and sign in once, then confirm the write.` }; }

  const timeoutMs = Math.max(10_000, Math.min(Number(input.timeoutMs) || 45_000, 120_000));

  // Prefer the LIVING authenticated context (the reliable path for every provider,
  // and the ONLY working path for context-bound ones like Clover). Fall back to a
  // cold headless reopen only for providers whose auth persists to disk.
  const liveCtx = getLiveContext(provider, tenantId, account);
  if (!liveCtx && adapter.sessionPersistsToDisk === false) {
    const a = audit({ tenantId, userId: input.userId, provider, account, action, response: { status: 'WRITE_SESSION_REQUIRED', applied: false, reason: 'no_living_context' } });
    return { ...base, ...a, status: 'WRITE_SESSION_REQUIRED', reason: `The ${provider}/${account} session is context-bound and no authenticated window is open. Re-open the portal and sign in once (it stays live), then confirm the write.` };
  }
  if (liveCtx?.busy) return { ...base, status: 'WRITE_FAILED', reason: `Another governed write is in progress for ${provider}/${account}; retry in a moment.` };
  if (liveCtx) liveCtx.busy = true;

  let coldContext: any = null;
  try {
    // The persisted profile carries cf_clearance, which Cloudflare binds to IP+UA+TLS —
    // so it only passes when reused from the SAME egress + browser build that earned it.
    const context = liveCtx ? liveCtx.context : (coldContext = await (await loadChromium()).launchPersistentContext(profileDir(provider, tenantId, account), { headless: true, viewport: { width: 1440, height: 1000 }, acceptDownloads: false }));
    const page = context.pages()[0] ?? await context.newPage();
    page.setDefaultTimeout?.(timeoutMs);
    await page.goto(adapter.adminUrl({ domain: input.domain }), { waitUntil: 'domcontentloaded', timeout: 30_000 }).catch(() => undefined);
    if (!(await adapterAuthed(page, adapter, input.domain, adapter.isAuthenticatedPage ? 20_000 : 0))) {
      invalidatePortalSession(provider, tenantId, account);
      if (liveCtx) { try { await liveCtx.context.close(); } catch { /* ignore */ } } // the living session went stale — drop it so status stops claiming LIVE
      const a = audit({ tenantId, userId: input.userId, provider, account, action, response: { status: 'WRITE_SESSION_REQUIRED', applied: false, reason: 'session_stale' } });
      return { ...base, ...a, status: 'WRITE_SESSION_REQUIRED', reason: `The ${provider}/${account} login session is no longer authenticated. Re-open the portal.` };
    }
    const outcome = await op({ page, params: input.params, domain: input.domain });
    const applied = outcome.ok === true && Boolean(outcome.landedUrl);
    const a = audit({ tenantId, userId: input.userId, provider, account, action, response: { status: applied ? 'WRITE_APPLIED' : 'WRITE_FAILED', applied, landedUrl: outcome.landedUrl ?? null } });
    return { ...base, ...a, applied, landedUrl: outcome.landedUrl ?? null, status: applied ? 'WRITE_APPLIED' : 'WRITE_FAILED', reason: applied ? `${provider}/${account} ${action} landed.` : (outcome.reason ?? 'The write did not land; nothing was claimed.') };
  } catch (error) {
    const a = audit({ tenantId, userId: input.userId, provider, account, action, response: { status: 'WRITE_FAILED', applied: false, error: (error as Error).message } });
    return { ...base, ...a, status: 'WRITE_FAILED', reason: `Governed write failed: ${(error as Error).message}` };
  } finally {
    if (liveCtx) liveCtx.busy = false;                       // keep the living window OPEN for reuse
    if (coldContext) { try { await coldContext.close(); } catch { /* ignore */ } } // cold reopen: tear down
  }
}

export interface GovernedReadResult<T> {
  provider: string;
  account: string;
  ok: boolean;
  status: 'READ_OK' | 'READ_SESSION_REQUIRED' | 'READ_BROWSER_UNAVAILABLE' | 'READ_FAILED';
  data: T | null;
  landedUrl: string | null;
  reason: string;
}

function hostOf(u: string): string { try { return new URL(u).host.toLowerCase(); } catch { return ''; } }
function registrableSuffix(host: string): string { const p = host.split('.').filter(Boolean); return p.slice(-2).join('.'); }

/**
 * READ (never mutate) through a store's governed login session. Reuses the LIVING
 * authenticated context — the same reliable path writes use — so grounding sees the
 * operator's REAL data (menu, inventory, modifier groups) with no cold reopen. The
 * `read(page)` callback must navigate + scrape ONLY; it must not click anything that
 * mutates. Navigation is fenced to the provider's own registrable domain.
 */
export async function readThroughGovernedSession<T>(input: {
  provider: string; adapter: PortalProviderAdapter; url?: string; domain?: string; account?: string;
  tenantId: string; userId?: string; timeoutMs?: number; read: (page: any) => Promise<T>;
}): Promise<GovernedReadResult<T>> {
  const { provider, adapter, tenantId } = input;
  const domain = String(input.domain ?? '');
  const account = accountKey({ domain, account: input.account });
  const base = { provider, account, ok: false, data: null as T | null, landedUrl: null as string | null };
  if (!browserRuntimeInstalled()) return { ...base, status: 'READ_BROWSER_UNAVAILABLE', reason: 'Managed browser runtime is not installed.' };

  const liveCtx = getLiveContext(provider, tenantId, account);
  if (liveCtx?.busy) return { ...base, status: 'READ_FAILED', reason: `A governed operation is in progress for ${provider}/${account}; retry in a moment.` };
  // No living context: context-bound providers (Clover) cannot be read cold; disk-
  // persistent providers (Shopify) may cold-reopen, but only against a valid on-disk
  // session — reads mirror the write lane exactly.
  if (!liveCtx) {
    if (adapter.sessionPersistsToDisk === false) return { ...base, status: 'READ_SESSION_REQUIRED', reason: `The ${provider}/${account} session is context-bound and no authenticated window is open. Re-open the portal and sign in once — it stays live for reuse.` };
    const disk = loginPortalSessionState(provider, tenantId, account);
    if (disk.status !== 'LIVE') return { ...base, status: 'READ_SESSION_REQUIRED', reason: disk.reason || `No live ${provider} session for ${account}. Open the portal and sign in once.` };
  }

  // Fence navigation to the provider's own site — never drive an authenticated
  // session to an arbitrary host.
  const adminHost = hostOf(adapter.adminUrl({ domain }));
  let target = adapter.adminUrl({ domain });
  if (input.url && /^https?:\/\//i.test(input.url)) {
    if (registrableSuffix(hostOf(input.url)) !== registrableSuffix(adminHost)) return { ...base, status: 'READ_FAILED', reason: `Refused: read URL ${hostOf(input.url)} is off the ${provider} site (${adminHost}); a governed session is never driven off-site.` };
    target = input.url;
  }

  if (liveCtx) liveCtx.busy = true;
  const timeoutMs = Math.max(10_000, Math.min(Number(input.timeoutMs) || 45_000, 120_000));
  let coldContext: any = null;
  try {
    const context = liveCtx ? liveCtx.context : (coldContext = await (await loadChromium()).launchPersistentContext(profileDir(provider, tenantId, account), { headless: true, viewport: { width: 1440, height: 1000 }, acceptDownloads: false }));
    const page = context.pages()[0] ?? await context.newPage();
    page.setDefaultTimeout?.(timeoutMs);
    await page.goto(target, { waitUntil: 'domcontentloaded', timeout: 30_000 }).catch(() => undefined);
    if (!(await adapterAuthed(page, adapter, domain, adapter.isAuthenticatedPage ? 20_000 : 0))) {
      invalidatePortalSession(provider, tenantId, account);
      if (liveCtx) { try { await liveCtx.context.close(); } catch { /* ignore */ } }
      return { ...base, status: 'READ_SESSION_REQUIRED', reason: `The ${provider}/${account} session is no longer authenticated. Re-open the portal.` };
    }
    const data = await input.read(page);
    audit({ tenantId, userId: input.userId ?? 'operator', provider, account, action: 'read', response: { status: 'READ_OK', landedUrl: String(page.url()) } });
    return { ...base, ok: true, status: 'READ_OK', data, landedUrl: String(page.url()), reason: `Read ${provider}/${account} through the governed session.` };
  } catch (error) {
    return { ...base, status: 'READ_FAILED', reason: `Governed read failed: ${(error as Error).message}` };
  } finally {
    if (liveCtx) liveCtx.busy = false;
    if (coldContext) { try { await coldContext.close(); } catch { /* ignore */ } }
  }
}

/**
 * Make sure a LIVING authenticated context exists for a store — the warm path polling
 * channels need. If none is held but the provider's auth PERSISTS TO DISK (WhatsApp Web
 * keeps it in IndexedDB inside the persistent-context profile), the persisted profile is
 * reopened ONCE (headless), deep-auth-verified with SPA patience, and PROMOTED into
 * liveContexts so every later read/write reuses it instead of cold-reopening each time.
 * Context-bound providers (sessionPersistsToDisk:false) are never reopened cold — that was
 * the old fake-green — they honestly require the operator to sign in again.
 */
export async function ensureLivePortalContext(input: { provider: string; adapter: PortalProviderAdapter; domain?: string; account?: string; tenantId: string; headless?: boolean }): Promise<{ ok: boolean; status: 'LIVE' | 'SESSION_REQUIRED' | 'BROWSER_UNAVAILABLE' | 'FAILED'; reason: string }> {
  const { provider, adapter, tenantId } = input;
  const domain = String(input.domain ?? '');
  const account = accountKey({ domain, account: input.account });
  if (getLiveContext(provider, tenantId, account)) return { ok: true, status: 'LIVE', reason: `A living authenticated ${provider} context is already held for ${account}.` };
  if (!browserRuntimeInstalled()) return { ok: false, status: 'BROWSER_UNAVAILABLE', reason: `Managed browser runtime is not installed — ${browserRuntimeInstallInstruction()}.` };
  if (adapter.sessionPersistsToDisk === false) return { ok: false, status: 'SESSION_REQUIRED', reason: `The ${provider}/${account} session is context-bound and no authenticated window is open. Open the portal and sign in once — it stays live for reuse.` };
  const disk = readSession(provider, tenantId, account);
  if (!disk || Date.parse(disk.expiresAt) <= Date.now()) return { ok: false, status: 'SESSION_REQUIRED', reason: `No unexpired on-disk ${provider} session for ${account}. Open the portal and sign in once.` };
  let context: any = null;
  try {
    const chromium = await loadChromium();
    context = await launchWithSlot(() => chromium.launchPersistentContext(profileDir(provider, tenantId, account), { headless: input.headless !== false, viewport: { width: 1440, height: 1000 }, acceptDownloads: false }), { liveContext: true, owner: 'connector-portal' });
    const page = context.pages()[0] ?? await context.newPage();
    await page.goto(adapter.adminUrl({ domain }), { waitUntil: 'domcontentloaded', timeout: 45_000 }).catch(() => undefined);
    if (!(await adapterAuthed(page, adapter, domain, adapter.isAuthenticatedPage ? 25_000 : 0))) {
      invalidatePortalSession(provider, tenantId, account);
      try { await context.close(); } catch { /* ignore */ }
      return { ok: false, status: 'FAILED', reason: `The persisted ${provider}/${account} profile did not reopen authenticated (the signed-in UI never appeared). Open the portal and sign in once — the window then stays live.` };
    }
    // Only disk-persistent providers reach here (context-bound ones returned SESSION_REQUIRED above).
    holdLiveContext({ provider, tenantId, account, adminUrl: adapter.adminUrl({ domain }), context, authenticatedAt: new Date().toISOString(), expiresAt: disk.expiresAt, persistsToDisk: true, busy: false });
    installLivePortalExitHook();
    return { ok: true, status: 'LIVE', reason: `Reopened the persisted ${provider}/${account} profile and holding it live for reuse.` };
  } catch (error) {
    try { await context?.close(); } catch { /* ignore */ }
    return { ok: false, status: 'FAILED', reason: `Could not reopen the ${provider}/${account} profile: ${(error as Error).message}` };
  }
}

/**
 * SPA-friendly repeated READ through the LIVING context (establishing it via
 * ensureLivePortalContext when needed): unlike readThroughGovernedSession it does NOT
 * re-goto when the page is already on the provider's site, so a 30s polling watcher
 * (WhatsApp inbound) rides the hydrated app instead of reloading it every poll.
 * Navigation stays fenced to the provider's registrable domain; the read callback must
 * scrape ONLY. No per-poll ledger append — a polling read every 30s would flood the audit
 * ledger; the watcher's own comms-ledger events are the audit trail of what was seen.
 */
export async function readThroughLivePortalPage<T>(input: {
  provider: string; adapter: PortalProviderAdapter; domain?: string; account?: string;
  tenantId: string; timeoutMs?: number; read: (page: any) => Promise<T>;
}): Promise<GovernedReadResult<T>> {
  const { provider, adapter, tenantId } = input;
  const domain = String(input.domain ?? '');
  const account = accountKey({ domain, account: input.account });
  const base = { provider, account, ok: false, data: null as T | null, landedUrl: null as string | null };
  const ensure = await ensureLivePortalContext({ provider, adapter, domain, account, tenantId });
  if (!ensure.ok) return { ...base, status: ensure.status === 'BROWSER_UNAVAILABLE' ? 'READ_BROWSER_UNAVAILABLE' : 'READ_SESSION_REQUIRED', reason: ensure.reason };
  const liveCtx = getLiveContext(provider, tenantId, account);
  if (!liveCtx) return { ...base, status: 'READ_SESSION_REQUIRED', reason: `The ${provider}/${account} living context vanished between ensure and read; re-open the portal.` };
  if (liveCtx.busy) return { ...base, status: 'READ_FAILED', reason: `A governed operation is in progress for ${provider}/${account}; retry in a moment.` };
  liveCtx.busy = true;
  try {
    const page = liveCtx.context.pages()[0] ?? await liveCtx.context.newPage();
    page.setDefaultTimeout?.(Math.max(10_000, Math.min(Number(input.timeoutMs) || 45_000, 120_000)));
    const adminUrl = adapter.adminUrl({ domain });
    // Fence: only navigate when the held page is OFF the provider's site.
    if (registrableSuffix(hostOf(String(page.url()))) !== registrableSuffix(hostOf(adminUrl))) {
      await page.goto(adminUrl, { waitUntil: 'domcontentloaded', timeout: 30_000 }).catch(() => undefined);
    }
    if (!(await adapterAuthed(page, adapter, domain, adapter.isAuthenticatedPage ? 15_000 : 0))) {
      invalidatePortalSession(provider, tenantId, account);
      try { await liveCtx.context.close(); } catch { /* ignore */ }
      return { ...base, status: 'READ_SESSION_REQUIRED', reason: `The ${provider}/${account} session is no longer authenticated. Re-open the portal.` };
    }
    const data = await input.read(page);
    return { ...base, ok: true, status: 'READ_OK', data, landedUrl: String(page.url()), reason: `Read ${provider}/${account} through the living governed session.` };
  } catch (error) {
    return { ...base, status: 'READ_FAILED', reason: `Governed live read failed: ${(error as Error).message}` };
  } finally {
    liveCtx.busy = false;
  }
}

// ── GENERIC ANY-SITE ADAPTER + VAULT CREDENTIAL LOGIN ────────────────────────────
// For services beyond the bespoke money-mover adapters (Clover/Shopify): a generic
// adapter driven by the credential's login URL, plus a login lane that fills a stored
// vault credential into the detected form — behind the credential-access gate, and
// reusing the keep-alive session model. The plaintext secret flows vault -> page.fill
// ONLY; it is never returned, logged, or egressed.

/** A generic portal adapter for an arbitrary service, keyed off its login URL. */
export function makeGenericAdapter(service: string, loginUrl: string): PortalProviderAdapter {
  const suffix = registrableSuffix(hostOf(loginUrl));
  return {
    provider: 'generic',
    adminUrl: () => loginUrl,
    isAuthenticated: (url: string) => {
      const h = hostOf(url);
      if (!h) return false;
      const onSite = suffix ? registrableSuffix(h) === suffix : true;
      return onSite && !/login|sign[-_ ]?in|sso|oauth|\/auth|challenge|verify|passport|two[-_ ]?factor|\bmfa\b|\botp\b/i.test(url);
    },
    writeOps: {},
    sessionPersistsToDisk: false, // treat generic sites as context-bound (safest: hold the window alive)
  };
}

const GENERIC_USER_SELECTORS = ['input[type="email"]', 'input[autocomplete="username"]', 'input[name*="email" i]', 'input[name*="user" i]', 'input[name*="login" i]', 'input[id*="email" i]', 'input[id*="user" i]', 'input[type="text"]'];
const GENERIC_PASS_SELECTORS = ['input[type="password"]', 'input[autocomplete="current-password"]', 'input[name*="pass" i]', 'input[id*="pass" i]'];
const GENERIC_ADVANCE_SELECTORS = ['button:has-text("Continue")', 'button:has-text("Next")', 'button:has-text("Log in")', 'button:has-text("Sign in")', 'button[type="submit"]', 'input[type="submit"]'];
const GENERIC_SUBMIT_SELECTORS = ['button:has-text("Log in")', 'button:has-text("Sign in")', 'button:has-text("Continue")', 'button[type="submit"]', 'input[type="submit"]'];

async function fillFirstField(page: any, selectors: string[], value: string): Promise<boolean> {
  for (const sel of selectors) {
    try { const loc = page.locator(sel).first(); if (await loc.count().catch(() => 0)) { await loc.fill(value); return true; } } catch { /* next */ }
  }
  return false;
}
async function clickFirstControl(page: any, selectors: string[]): Promise<boolean> {
  for (const sel of selectors) {
    try { const loc = page.locator(sel).first(); if (await loc.count().catch(() => 0)) { await loc.click(); return true; } } catch { /* next */ }
  }
  return false;
}
// Snapshot the page's inputs (attributes only — no values) so the generic form-detection
// cascade can locate username/password/OTP fields on an arbitrary site.
async function snapshotLoginFields(page: any): Promise<LoginFieldSnapshot[]> {
  return page.evaluate(() => {
    const g: any = globalThis as any; // this callback runs in the BROWSER; reach DOM via globalThis so server-side tsc (no DOM lib) is happy
    const vis = (el: any) => { const r = el.getBoundingClientRect(); const s = g.getComputedStyle(el); return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.display !== 'none'; };
    return Array.from(g.document.querySelectorAll('input')).slice(0, 60).map((el: any) => ({
      type: el.getAttribute('type') || 'text',
      name: el.getAttribute('name') || undefined,
      id: el.getAttribute('id') || undefined,
      autocomplete: el.getAttribute('autocomplete') || undefined,
      placeholder: el.getAttribute('placeholder') || undefined,
      ariaLabel: el.getAttribute('aria-label') || undefined,
      inputmode: el.getAttribute('inputmode') || undefined,
      maxlength: el.getAttribute('maxlength') ? Number(el.getAttribute('maxlength')) : undefined,
      visible: vis(el),
    }));
  });
}

async function hasVisiblePassword(page: any): Promise<boolean> {
  for (const sel of GENERIC_PASS_SELECTORS) {
    try { if (await page.locator(sel).first().count().catch(() => 0)) return true; } catch { /* next */ }
  }
  return false;
}

export interface VaultLoginResult {
  status: 'LIVE' | 'LOGIN_FAILED' | 'GATE_DENIED' | 'BROWSER_UNAVAILABLE' | 'NO_CREDENTIAL';
  reason: string;
  landedUrl: string | null;
  service: string;
  account: string;
}

/**
 * Governed auto-login to an arbitrary service using a VAULT-stored credential. Order:
 *   gate (approval + determinism proof, per-action vocal confirm) → pull credential →
 *   fill the detected login form → verify authenticated → hold the session alive.
 * The plaintext secret is only ever passed to page.fill; it is NEVER returned or logged.
 */
export async function loginWithVaultCredential(input: {
  service: string; account?: string; loginUrl?: string;
  tenantId: string; userId: string;
  actionConfirmed: boolean; approvalId?: string; timeoutMs?: number;
}): Promise<VaultLoginResult> {
  const provider = 'generic';
  const account = safeKey(input.account ? `${input.service}:${input.account}` : input.service);
  const base = { service: input.service, account, landedUrl: null as string | null };

  // 1. GATE — refuses without the operator's vocal confirmation / required approval.
  try {
    assertVaultActionAllowed({ tenantId: input.tenantId, userId: input.userId, service: input.service, action: 'login', actionConfirmed: input.actionConfirmed, approvalId: input.approvalId });
  } catch (e) { return { ...base, status: 'GATE_DENIED', reason: (e as Error).message }; }

  if (!browserRuntimeInstalled()) return { ...base, status: 'BROWSER_UNAVAILABLE', reason: 'Managed browser runtime is not installed.' };

  // 2. Already signed in? Reuse the living session.
  const existing = getLiveContext(provider, input.tenantId, account);
  if (existing) return { ...base, status: 'LIVE', reason: `Already signed in to ${input.service}.`, landedUrl: existing.adminUrl };

  // 3. Pull the credential — plaintext lives only in this scope, flows to page.fill only.
  let cred: { username: string; secret: string; loginUrl: string };
  try {
    const c = getCredentialForInjection({ service: input.service, account: input.account, actorId: input.userId, purpose: `governed login ${input.service}`, approvalId: input.approvalId });
    cred = { username: c.username, secret: c.secret, loginUrl: c.loginUrl };
  } catch (e) { return { ...base, status: 'NO_CREDENTIAL', reason: (e as Error).message }; }

  const loginUrl = input.loginUrl && /^https?:\/\//i.test(input.loginUrl) ? input.loginUrl : cred.loginUrl;
  if (!loginUrl || !/^https?:\/\//i.test(loginUrl)) return { ...base, status: 'LOGIN_FAILED', reason: 'No login URL for this service; store one with the credential.' };
  const adapter = makeGenericAdapter(input.service, loginUrl);
  const timeoutMs = Math.max(10_000, Math.min(Number(input.timeoutMs) || 45_000, 120_000));

  let context: any = null;
  try {
    context = await (await loadChromium()).launchPersistentContext(profileDir(provider, input.tenantId, account), { headless: false, viewport: { width: 1440, height: 1000 }, acceptDownloads: false });
    const page = context.pages()[0] ?? await context.newPage();
    page.setDefaultTimeout?.(timeoutMs);
    await page.goto(loginUrl, { waitUntil: 'domcontentloaded', timeout: 30_000 }).catch(() => undefined);
    await page.waitForTimeout?.(1500);

    // Prefer the generic FORM-DETECTION cascade (autocomplete → ARIA → Chromium heuristics)
    // so arbitrary sites resolve without hand-written selectors — the detected selectors are
    // tried FIRST, with the fixed lists as fallback. Detection reads attributes only.
    const detected = detectLoginFields(await snapshotLoginFields(page).catch(() => [] as LoginFieldSnapshot[]));
    const userSelectors = detected.confidence >= 0.7 && detected.usernameSelector ? [detected.usernameSelector, ...GENERIC_USER_SELECTORS] : GENERIC_USER_SELECTORS;
    const passSelectors = detected.passwordSelector ? [detected.passwordSelector, ...GENERIC_PASS_SELECTORS] : GENERIC_PASS_SELECTORS;

    const filledUser = await fillFirstField(page, userSelectors, cred.username);
    if (detected.twoStep || !(await hasVisiblePassword(page))) { await clickFirstControl(page, GENERIC_ADVANCE_SELECTORS); await page.waitForTimeout?.(2000); } // two-step forms
    const filledPass = await fillFirstField(page, passSelectors, cred.secret); // SECRET → page.fill ONLY
    if (!filledUser || !filledPass) {
      try { await context.close(); } catch { /* ignore */ }
      return { ...base, status: 'LOGIN_FAILED', reason: 'Could not locate the login fields on this site; nothing was submitted.' };
    }
    await clickFirstControl(page, GENERIC_SUBMIT_SELECTORS);
    await page.waitForTimeout?.(3000);

    const landed = String(page.url());
    const authed = adapter.isAuthenticated(landed, '') && !(await hasVisiblePassword(page));
    if (!authed) {
      try { await context.close(); } catch { /* ignore */ }
      try { audit({ tenantId: input.tenantId, userId: input.userId, provider, account, action: 'vault_login', response: { status: 'LOGIN_FAILED', landedUrl: landed } }); } catch { /* audit best-effort */ }
      return { ...base, status: 'LOGIN_FAILED', reason: 'Sign-in did not reach an authenticated page.', landedUrl: landed };
    }

    // Hold the authenticated context alive (keep-alive) — same as the operator-login path.
    const now = Date.now();
    const authenticatedAt = new Date(now).toISOString();
    const expiresAt = new Date(now + SESSION_TTL_MS).toISOString();
    holdLiveContext({ provider, tenantId: input.tenantId, account, adminUrl: loginUrl, context, authenticatedAt, expiresAt, persistsToDisk: false, busy: false });
    installLivePortalExitHook();
    try { writeFileSync(sessionFile(provider, input.tenantId, account), JSON.stringify({ provider, tenantId: input.tenantId, account, adminUrl: loginUrl, openedAt: authenticatedAt, authenticatedAt, expiresAt, persistsToDisk: false }, null, 2)); } catch { /* ignore */ }
    try { audit({ tenantId: input.tenantId, userId: input.userId, provider, account, action: 'vault_login', response: { status: 'LIVE', landedUrl: landed } }); } catch { /* audit best-effort */ } // NO secret
    return { ...base, status: 'LIVE', reason: `Signed in to ${input.service} and holding the session.`, landedUrl: landed };
  } catch (error) {
    try { await context?.close(); } catch { /* ignore */ }
    return { ...base, status: 'LOGIN_FAILED', reason: `Login failed: ${(error as Error).message}` };
  }
}

export function sha256(s: string): string { return createHash('sha256').update(s).digest('hex'); }
