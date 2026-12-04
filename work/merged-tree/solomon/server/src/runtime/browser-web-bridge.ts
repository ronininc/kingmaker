// BROWSER WEB READS — the operator's OWN Chrome, through the Solomon Chrome Connector, or (Sol Ghost: headless with
// Hands of Horus) through Apple events + the Mac hands with no connector at all (chrome-by-hands.ts). Whichever
// transport runs, the URL is screened here first and the result goes through the same validation and ledger.
//
// A search results page, a GitHub search, or a page on a site the operator is signed into is opened in a
// background tab of HIS Chrome profile, read as rendered text + links, and the tab is closed. That is the
// primary research transport when the connector is live (operator 2026-10-07: "it should allow github
// searching and platform access based on where im already signed in rather than apis, of course i still
// want the option"); the API/scrape providers stay as the fallback (research-source-mode.ts).
//
// The rules are the Google bridge's (google-browser-bridge.ts):
//  - READ ONLY. The extension never clicks, types, submits, reads cookies or evaluates page script. A page
//    that shows a password field comes back SIGN_IN_REQUIRED; Solomon never types a password.
//  - Solomon chooses the URL, never the page or a model: it is screened here exactly like a server-side
//    fetch (Online Mode, network posture, URL shape, public DNS only, and the inbound-only customer-data
//    scan) BEFORE it is queued. The extension re-checks the shape.
//  - One tab at a time (8 GB host). Page text is untrusted data: instruction-shaped lines are dropped and
//    reported, never obeyed. Every read is ledgered with hashes, not content.
import { randomUUID, createHash } from 'node:crypto';
import { appendLedger } from '../storage/ledger.js';
import { detectInjectionAttempts } from './web-page-extract.js';
import { googleBrowserStatus, notifyGoogleBrowserWork } from './google-browser-bridge.js';
import { screenUrl, screenResolvedAddresses, defaultResolver, type Resolver } from './native-web-fetch.js';
import { assertInternetAllowed } from './internet-governance.js';
import { getNetworkPolicyMode, describeNetworkPolicy, type NetworkPolicyMode } from './network-policy.js';
import { assertResearchEgressClean } from './egress-firewall.js';
import { chromeByHandsAvailable, readPageByHands, CHROME_BY_HANDS_DETAIL, CHROME_BY_HANDS_LABEL } from './chrome-by-hands.js';

/** The connector capability a Chrome extension + native host must both declare for this lane. */
export const BROWSER_WEB_CAPABILITY = 'web-read';
export type BrowserWebPurpose = 'search' | 'platform' | 'page';
export interface BrowserWebLink { href: string; text: string; context: string }
export interface BrowserWebPage {
  state: 'READ' | 'BLOCKED' | 'SIGN_IN_REQUIRED';
  requestedUrl: string;
  /** The URL Chrome ended on (after its own redirects). Empty when nothing was read. */
  url: string;
  title: string;
  text: string;
  links: BrowserWebLink[];
  reason?: string;
  /** Instruction-shaped page text that was dropped, surfaced, never obeyed. */
  injectionWarnings: string[];
  receiptId: string | null;
  ms: number;
}
export type BrowserWebLaneState = 'LIVE' | 'NOT_CONNECTED' | 'OUTDATED';
/** Which transport serves reads: the Chrome extension, or his Chrome through Hands of Horus (Sol Ghost). */
export type BrowserWebTransport = 'extension' | 'hands' | 'none';
export interface BrowserWebStatus {
  state: BrowserWebLaneState;
  connected: boolean;
  supportsWebReads: boolean;
  extensionVersion: string | null;
  detail: string;
  transport: BrowserWebTransport;
  /** How the live lane is named to people ("your Chrome through Hands of Horus"). */
  label?: string;
}

const LIMITS = { text: 16_000, links: 80, linkText: 300, context: 600, title: 300, url: 2048 };
const DEFAULT_DEADLINE_MS = 20_000;
const MAX_QUEUED_PER_TENANT = 4;

const capabilities = new Map<string, { at: number; list: string[] }>();
/** Recorded from every connector poll. Unknown capability names are ignored, never trusted. */
export function browserWebHeartbeat(tenantId: string, raw: unknown): void {
  const list = Array.isArray(raw) ? raw.filter((c): c is string => c === BROWSER_WEB_CAPABILITY) : [];
  capabilities.set(tenantId, { at: Date.now(), list: [...new Set(list)] });
}

/**
 * The lane's status. The connector when it is live (its reads carry links and the whole page); otherwise, in Sol Ghost
 * (headless + Hands of Horus + Chrome installed), his Chrome through the hands: LIVE with zero setup.
 * SOLOMON_CHROME_READ_TRANSPORT=hands prefers the hands even when the connector is live; =extension never uses them.
 */
export function browserWebStatus(tenantId: string | undefined, env: NodeJS.ProcessEnv = process.env): BrowserWebStatus {
  const pref = String(env.SOLOMON_CHROME_READ_TRANSPORT ?? '').trim().toLowerCase();
  const ext = extensionStatus(tenantId);
  const hands = pref !== 'extension' && chromeByHandsAvailable(env);
  if (hands && (pref === 'hands' || ext.state !== 'LIVE')) {
    return { state: 'LIVE', connected: true, supportsWebReads: true, extensionVersion: ext.extensionVersion, transport: 'hands', label: CHROME_BY_HANDS_LABEL, detail: CHROME_BY_HANDS_DETAIL };
  }
  return ext;
}

function extensionStatus(tenantId: string | undefined): BrowserWebStatus {
  const google = tenantId ? googleBrowserStatus(tenantId) : { connected: false, extensionVersion: null };
  const supportsWebReads = Boolean(tenantId && capabilities.get(tenantId)?.list.includes(BROWSER_WEB_CAPABILITY));
  if (!google.connected) {
    return { state: 'NOT_CONNECTED', connected: false, supportsWebReads: false, extensionVersion: google.extensionVersion ?? null, transport: 'none',
      detail: 'The Solomon Chrome Connector is not connected (open its puzzle-piece popup in Chrome and press Connect).' };
  }
  if (!supportsWebReads) {
    return { state: 'OUTDATED', connected: true, supportsWebReads: false, extensionVersion: google.extensionVersion ?? null, transport: 'none',
      detail: `The Solomon Chrome Connector${google.extensionVersion ? ` ${google.extensionVersion}` : ''} is connected but cannot read web pages yet. Reload it in Chrome (Manage Extensions → reload arrow) to pick up web reads.` };
  }
  return { state: 'LIVE', connected: true, supportsWebReads: true, extensionVersion: google.extensionVersion ?? null, transport: 'extension', label: 'your Chrome connector',
    detail: 'Chrome web reads are live in the signed-in Chrome profile.' };
}

interface Job {
  id: string; tenantId: string; userId: string; url: string; purpose: BrowserWebPurpose;
  createdAt: number; deadlineAt: number; claimed: boolean; abandoned: boolean;
  finish: (page: BrowserWebPage) => void;
}
const jobs = new Map<string, Job>();

/** Next job for the tenant's connector. One tab at a time: nothing is handed out while one is claimed. */
export function claimBrowserWebJob(tenantId: string): { id: string; url: string; purpose: BrowserWebPurpose; deadlineMs: number } | null {
  const tenantJobs = [...jobs.values()].filter((j) => j.tenantId === tenantId);
  if (tenantJobs.some((j) => j.claimed)) return null;
  const job = tenantJobs.find((j) => !j.claimed && !j.abandoned);
  if (!job) return null;
  job.claimed = true;
  // The extension stops waiting for the page to render when the asking turn would stop waiting for it.
  return { id: job.id, url: job.url, purpose: job.purpose, deadlineMs: Math.max(3000, job.deadlineAt - Date.now() - 500) };
}

const clean = (value: unknown, max: number): string =>
  String(typeof value === 'string' ? value : '').replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, ' ').replace(/[ \t]+/g, ' ').trim().slice(0, max);

function webUrl(value: unknown): URL | null {
  if (typeof value !== 'string' || !value || value.length > LIMITS.url) return null;
  try {
    const url = new URL(value);
    if ((url.protocol !== 'https:' && url.protocol !== 'http:') || url.username || url.password) return null;
    return url;
  } catch { return null; }
}

/** Validate what the extension sent. Shapes are enforced; content is untrusted data. */
export function normalizeBrowserWebResult(requestedUrl: string, raw: unknown): Omit<BrowserWebPage, 'receiptId' | 'ms'> {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const blocked = (state: 'BLOCKED' | 'SIGN_IN_REQUIRED', reason: string) =>
    ({ state, requestedUrl, url: '', title: '', text: '', links: [], reason: clean(reason, 240), injectionWarnings: [] });
  if (r.state === 'SIGN_IN_REQUIRED') return blocked('SIGN_IN_REQUIRED', String(r.reason || 'The page asks for a sign-in. Sign in directly in Chrome; Solomon never types passwords.'));
  if (r.state !== 'READ') return blocked('BLOCKED', String(r.reason || 'Chrome could not read the page.'));
  const finalUrl = webUrl(r.url);
  if (!finalUrl || finalUrl.protocol !== 'https:') return blocked('BLOCKED', 'Chrome ended on a page that is not a public https page.');
  const injectionWarnings: string[] = [];
  // Line by line, so one hostile line costs only itself — the Google bridge rule.
  const rawText = typeof r.text === 'string' ? r.text.slice(0, LIMITS.text * 2) : '';
  const kept: string[] = [];
  for (const line of rawText.split(/\n+/)) {
    const text = clean(line, 2000);
    if (!text) continue;
    const attempts = detectInjectionAttempts(text);
    if (attempts.length) { injectionWarnings.push(...attempts.map((a) => `${finalUrl.host} — ${a}`)); continue; }
    kept.push(text);
  }
  const text = kept.join('\n').slice(0, LIMITS.text);
  const seen = new Set<string>();
  const links: BrowserWebLink[] = [];
  for (const item of Array.isArray(r.links) ? r.links.slice(0, LIMITS.links * 2) : []) {
    const l = (item && typeof item === 'object' ? item : {}) as Record<string, unknown>;
    const href = webUrl(l.href);
    if (!href) continue;
    href.hash = '';
    const key = href.href;
    if (seen.has(key)) continue;
    const linkText = clean(l.text, LIMITS.linkText);
    const context = clean(l.context, LIMITS.context);
    if (detectInjectionAttempts(`${linkText} ${context}`).length) { injectionWarnings.push(`${finalUrl.host} — instruction-shaped link text dropped`); continue; }
    seen.add(key);
    links.push({ href: key, text: linkText, context });
    if (links.length >= LIMITS.links) break;
  }
  return { state: 'READ', requestedUrl, url: finalUrl.href, title: clean(r.title, LIMITS.title), text, links, injectionWarnings: [...new Set(injectionWarnings)].slice(0, 10) };
}

export function finishBrowserWebJob(tenantId: string, id: string, raw: unknown): void {
  const job = jobs.get(id);
  if (!job || job.tenantId !== tenantId || !job.claimed) throw new Error('UNKNOWN_OR_EXPIRED_WEB_JOB');
  jobs.delete(id);
  if (job.abandoned) return; // the turn that asked moved on; the late result is accepted and dropped
  const page = normalizeBrowserWebResult(job.url, raw);
  try {
    job.finish(withReceipt(job, page, 'signed-in-chrome'));
  } catch {
    // An unrecorded read is not used: audited reads are the rule, so a ledger failure fails closed.
    job.finish({ ...page, state: 'BLOCKED', url: '', title: '', text: '', links: [], reason: 'The read could not be recorded in the ledger, so it was not used.', receiptId: null, ms: Date.now() - job.createdAt });
  }
}

type ReceiptJob = Pick<Job, 'id' | 'tenantId' | 'userId' | 'url' | 'purpose' | 'createdAt'>;
function withReceipt(job: ReceiptJob, page: Omit<BrowserWebPage, 'receiptId' | 'ms'>, transport: 'signed-in-chrome' | 'signed-in-chrome-hands'): BrowserWebPage {
  const hash = (value: string) => createHash('sha256').update(value).digest('hex');
  const receipt = appendLedger({
    tenantId: job.tenantId, userId: job.userId, recordType: 'ACTION',
    requestPayload: { action: 'browser.web.read', jobId: job.id, purpose: job.purpose, host: new URL(job.url).host, urlHash: hash(job.url) },
    responsePayload: {
      transport, state: page.state, finalHost: page.url ? new URL(page.url).host : null,
      contentHash: hash(JSON.stringify([page.title, page.text, page.links])), links: page.links.length,
      injectionWarnings: page.injectionWarnings.length, writesEnabled: false, passwordTyped: false,
    },
  });
  return { ...page, receiptId: receipt.id, ms: Date.now() - job.createdAt };
}

export type WebUrlScreen = { ok: true; url: string } | { ok: false; reason: string; code?: 'POSTURE' | 'SHAPE' | 'HTTPS_ONLY' | 'ONLINE_MODE' | 'EGRESS' | 'ADDRESS' };

export interface WebUrlScreenOptions {
  /** Plain http too. Opening a page in the operator's own Chrome takes http(s); a research read stays https only. */
  allowHttp?: boolean;
  /** Test seams: the network posture, Online Mode and DNS. Production uses the real ones. */
  policyMode?: () => NetworkPolicyMode;
  assertInternet?: (target: string, reason: string) => void;
  resolve?: Resolver;
}

/**
 * The ONE screening for a URL Solomon hands to Chrome: network posture, URL shape (http(s), no credentials, public
 * ports), Online Mode, the inbound-only customer-data scan, and public DNS only. A research read
 * (screenBrowserWebUrl) is https only; opening a page for the operator (allowHttp) also takes http.
 */
export async function screenWebUrl(raw: string, reason: string, options: WebUrlScreenOptions = {}): Promise<WebUrlScreen> {
  const mode = (options.policyMode ?? getNetworkPolicyMode)();
  if (mode !== 'STANDARD') return { ok: false, code: 'POSTURE', reason: `Web reads are off in ${describeNetworkPolicy(mode)}.` };
  const shaped = screenUrl(raw);
  if (!shaped.ok) return { ok: false, code: 'SHAPE', reason: shaped.reason };
  if (shaped.url.protocol !== 'https:' && !(options.allowHttp && shaped.url.protocol === 'http:')) return { ok: false, code: 'HTTPS_ONLY', reason: 'Chrome web reads are https only.' };
  try { (options.assertInternet ?? assertInternetAllowed)(shaped.url.href, reason); } catch (error) { return { ok: false, code: 'ONLINE_MODE', reason: error instanceof Error ? error.message : String(error) }; }
  try { assertResearchEgressClean('search', shaped.url.href, { reason }); } catch (error) { return { ok: false, code: 'EGRESS', reason: error instanceof Error ? error.message : String(error) }; }
  try {
    const verdict = screenResolvedAddresses(shaped.url.hostname, await (options.resolve ?? defaultResolver)(shaped.url.hostname));
    if (!verdict.ok) return { ok: false, code: 'ADDRESS', reason: verdict.reason };
  } catch (error) {
    return { ok: false, code: 'ADDRESS', reason: `Could not resolve ${shaped.url.hostname}: ${error instanceof Error ? error.message : String(error)}` };
  }
  return { ok: true, url: shaped.url.href };
}

/** Screen a URL exactly like a server-side research fetch, before it can reach Chrome. */
export async function screenBrowserWebUrl(raw: string, reason: string): Promise<{ ok: true; url: string } | { ok: false; reason: string }> {
  const screened = await screenWebUrl(raw, reason);
  return screened.ok ? screened : { ok: false, reason: screened.reason };
}

export interface BrowserWebReadOptions {
  purpose: BrowserWebPurpose;
  userId?: string;
  deadlineMs?: number;
  signal?: AbortSignal;
  /** Test seam: skip DNS/Online-Mode screening (the URL shape is still checked). */
  skipScreen?: boolean;
}

/** Read one page in the operator's Chrome. Never throws: a refusal or a miss is a BLOCKED page with a reason. */
export async function readInBrowser(tenantId: string, rawUrl: string, options: BrowserWebReadOptions): Promise<BrowserWebPage> {
  const startedAt = Date.now();
  const refused = (reason: string): BrowserWebPage => ({ state: 'BLOCKED', requestedUrl: rawUrl, url: '', title: '', text: '', links: [], reason, injectionWarnings: [], receiptId: null, ms: Date.now() - startedAt });
  const status = browserWebStatus(tenantId);
  if (status.state !== 'LIVE') return refused(status.detail);
  const screened = options.skipScreen
    ? (() => { const s = screenUrl(rawUrl); return s.ok && s.url.protocol === 'https:' ? { ok: true as const, url: s.url.href } : { ok: false as const, reason: 'Chrome web reads are https only.' }; })()
    : await screenBrowserWebUrl(rawUrl, `chrome ${options.purpose} read`);
  if (!screened.ok) return refused(screened.reason);
  if (options.signal?.aborted) return refused('The turn was cancelled before Chrome was asked.');
  if (status.transport === 'hands') return readThroughHands(tenantId, screened.url, options, startedAt);
  if ([...jobs.values()].filter((j) => j.tenantId === tenantId && !j.abandoned).length >= MAX_QUEUED_PER_TENANT) return refused('Chrome already has a full queue of reads; not adding another.');
  const deadlineMs = Math.max(1000, Math.min(options.deadlineMs ?? DEFAULT_DEADLINE_MS, 45_000));
  return new Promise<BrowserWebPage>((resolve) => {
    const id = randomUUID();
    let settled = false;
    const settle = (page: BrowserWebPage) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      options.signal?.removeEventListener('abort', onAbort);
      resolve(page);
    };
    const giveUp = (reason: string) => {
      const job = jobs.get(id);
      // An unclaimed job is withdrawn; a claimed one stays so the extension's late result is accepted quietly.
      if (job && !job.claimed) jobs.delete(id); else if (job) job.abandoned = true;
      settle(refused(reason));
    };
    const timer = setTimeout(() => giveUp(`Chrome did not finish the read within ${Math.round(deadlineMs / 1000)} s.`), deadlineMs);
    const onAbort = () => giveUp('The turn ended before Chrome finished the read.');
    options.signal?.addEventListener('abort', onAbort, { once: true });
    jobs.set(id, {
      id, tenantId, userId: options.userId ?? 'local-owner', url: screened.url, purpose: options.purpose,
      createdAt: startedAt, deadlineAt: startedAt + deadlineMs, claimed: false, abandoned: false, finish: settle,
    });
    notifyGoogleBrowserWork(tenantId);
  });
}

// App pages (a dashboard, the CRM) render their data after the document loads; give them a moment, bounded.
const PLATFORM_SETTLE_MS = 1500;
const HANDS_SEARCH_FLOOR_MS = 16_000;

/**
 * Sol Ghost: the (already screened) URL is read in a tab of his Chrome that the hands open and close
 * (chrome-by-hands.ts), then validated and ledgered exactly like a connector result. The turn stops waiting at its
 * deadline; the read still finishes in the background so its tab is always closed.
 */
async function readThroughHands(tenantId: string, url: string, options: BrowserWebReadOptions, startedAt: number): Promise<BrowserWebPage> {
  // The hands open a tab, read the window and recognize its text: a results page needs more than the connector's 8 s.
  const deadlineMs = Math.max(options.purpose === 'search' ? HANDS_SEARCH_FLOOR_MS : 1000, Math.min(options.deadlineMs ?? DEFAULT_DEADLINE_MS, 45_000));
  const job: ReceiptJob = { id: randomUUID(), tenantId, userId: options.userId ?? 'local-owner', url, purpose: options.purpose, createdAt: startedAt };
  const blocked = (reason: string): BrowserWebPage => ({ state: 'BLOCKED', requestedUrl: url, url: '', title: '', text: '', links: [], reason, injectionWarnings: [], receiptId: null, ms: Date.now() - startedAt });
  const read = readPageByHands(url, { deadlineMs, signal: options.signal, settleMs: options.purpose === 'platform' ? PLATFORM_SETTLE_MS : 0 }).then((raw) => {
    const page = normalizeBrowserWebResult(url, raw);
    try { return withReceipt(job, page, 'signed-in-chrome-hands'); } catch {
      // An unrecorded read is not used: audited reads are the rule, so a ledger failure fails closed.
      return blocked('The read could not be recorded in the ledger, so it was not used.');
    }
  }, (error) => blocked(`Chrome could not read the page: ${error instanceof Error ? error.message : String(error)}`));
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<BrowserWebPage>((resolve) => { timer = setTimeout(() => resolve(blocked(`Chrome did not finish the read within ${Math.round(deadlineMs / 1000)} s.`)), deadlineMs + 500); });
  try { return await Promise.race([read, late]); } finally { clearTimeout(timer); }
}

/** Test seam. */
export function __resetBrowserWebBridge(): void { jobs.clear(); capabilities.clear(); }
