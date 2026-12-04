import { randomUUID, createHash } from 'node:crypto';
import { appendLedger } from '../storage/ledger.js';
import { detectInjectionAttempts } from './web-page-extract.js';

export type GoogleBrowserService = 'gmail' | 'drive' | 'calendar';
export interface GoogleBrowserRequest { services: GoogleBrowserService[]; query: string }
export interface GoogleBrowserPage {
  service: GoogleBrowserService; url: string; title: string; account: string;
  state: 'READ' | 'BLOCKED'; lines: string[]; reason?: string;
}
interface Job {
  id: string; tenantId: string; userId: string; account: string;
  request: GoogleBrowserRequest; createdAt: number; claimed: boolean;
  finish: (pages: GoogleBrowserPage[]) => void;
}
const jobs = new Map<string, Job>();
const connections = new Map<string, { lastSeen: number; account: string; version: string | null }>();
const statusListeners = new Set<(tenantId: string) => void>();
export function onGoogleBrowserStatusChanged(listener: (tenantId: string) => void): () => void {
  statusListeners.add(listener);
  return () => statusListeners.delete(listener);
}
function notifyStatus(tenantId: string): void {
  for (const listener of [...statusListeners]) { try { listener(tenantId); } catch { /* observation only */ } }
}

/** An open connector request is live until it closes; otherwise only a fresh heartbeat proves connection. */
export function googleBrowserStatusDeadline(tenantId: string): number | null {
  const c = connections.get(tenantId);
  return c && !hasOpenGoogleBrowserPoll(tenantId) && Date.now() - c.lastSeen < HEARTBEAT_FRESH_MS
    ? c.lastSeen + HEARTBEAT_FRESH_MS : null;
}

// LONG-POLL (2026-09-28: the Chrome connector's 2 s poll was ~3,900 requests in 4 h on a swapping 8 GB Mac).
// A connector that sends `waitMs` is HELD here until a job for its tenant exists (woken at once) or the wait
// ends, so an idle connector costs ~2 requests a minute and a new read is still picked up immediately. A held
// poll also counts as a live connection, so the 15 s heartbeat window no longer needs a 2 s cadence.
export const GOOGLE_BROWSER_MAX_WAIT_MS = 25_000;
const HEARTBEAT_FRESH_MS = 15_000;
const pollWaiters = new Map<string, Set<() => void>>();
export function hasOpenGoogleBrowserPoll(tenantId: string): boolean {
  return (pollWaiters.get(tenantId)?.size ?? 0) > 0;
}
/** Wake every held poll for this tenant (a Google read or a browser-helper job was just queued). */
export function notifyGoogleBrowserWork(tenantId: string): void {
  const waiters = pollWaiters.get(tenantId);
  if (!waiters) return;
  for (const wake of [...waiters]) wake();
}
/** Hold a poll until work is queued for the tenant, the wait ends, or the caller goes away. */
export function waitForGoogleBrowserWork(tenantId: string, waitMs: number, signal?: AbortSignal): Promise<'work' | 'timeout' | 'aborted'> {
  const ms = Math.max(0, Math.min(GOOGLE_BROWSER_MAX_WAIT_MS, Math.floor(Number(waitMs) || 0)));
  if (!ms) return Promise.resolve('timeout');
  if (signal?.aborted) return Promise.resolve('aborted');
  return new Promise((resolve) => {
    let set = pollWaiters.get(tenantId);
    if (!set) { set = new Set(); pollWaiters.set(tenantId, set); }
    const waiters = set;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const finish = (why: 'work' | 'timeout' | 'aborted') => {
      if (timer) clearTimeout(timer);
      timer = null;
      waiters.delete(wake);
      if (!waiters.size && pollWaiters.get(tenantId) === waiters) pollWaiters.delete(tenantId);
      notifyStatus(tenantId);
      signal?.removeEventListener('abort', onAbort);
      resolve(why);
    };
    const wake = () => finish('work');
    const onAbort = () => finish('aborted');
    waiters.add(wake);
    notifyStatus(tenantId);
    timer = setTimeout(() => finish('timeout'), ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}
const hosts: Record<GoogleBrowserService, string> = { gmail: 'mail.google.com', drive: 'drive.google.com', calendar: 'calendar.google.com' };

// Only explicit read requests can enter this lane. No model supplies URLs, scripts,
// selectors or write commands to the extension. Quoted search terms are data.
export function parseGoogleBrowserRequest(text: string): GoogleBrowserRequest | null {
  if (/\b(send|delete|remove|move|archive|create|edit|reply|forward|change|share|grant|password|2fa|verification)\b/i.test(text)) return null;
  if (!/\b(read|check|search|find|summari[sz]e|summary|brief|show|open|connect|what'?s|what is|catch me up)\b/i.test(text)) return null;
  if (!/\b(gmail|email|inbox|drive|calendar|google workspace|google data)\b/i.test(text)) return null;
  const services: GoogleBrowserService[] = [];
  if (/\b(gmail|email|inbox)\b/i.test(text)) services.push('gmail');
  if (/\bdrive\b/i.test(text)) services.push('drive');
  if (/\bcalendar\b/i.test(text)) services.push('calendar');
  if (!services.length || /\b(all three|google workspace|google data)\b/i.test(text)) services.splice(0, services.length, 'gmail', 'drive', 'calendar');
  // Explicit quoted terms avoid accidentally searching for the entire instruction.
  const quoted = text.match(/["“]([^"”]{1,200})["”]/)?.[1] ?? '';
  if (/\b(search|find)\b/i.test(text) && !quoted) return { services, query: '__QUERY_REQUIRED__' };
  return { services, query: quoted };
}

export function googleBrowserHeartbeat(tenantId: string, account: string, version?: unknown) {
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(account) || account.length > 254) throw new Error('ACCOUNT_REQUIRED');
  connections.set(tenantId, { account: account.toLowerCase(), lastSeen: Date.now(), version: typeof version === 'string' && /^\d+\.\d+\.\d+$/.test(version) ? version : null });
  notifyStatus(tenantId);
}
export function googleBrowserStatus(tenantId: string) {
  const c = connections.get(tenantId);
  return { connected: Boolean(c && (Date.now() - c.lastSeen < HEARTBEAT_FRESH_MS || hasOpenGoogleBrowserPoll(tenantId))), account: c?.account ?? null, extensionVersion: c?.version ?? null, transport: 'signed-in-chrome', apiConnected: false, writesEnabled: false };
}
export function claimGoogleBrowserJob(tenantId: string) {
  const job = [...jobs.values()].find(j => j.tenantId === tenantId && !j.claimed);
  if (!job) return null;
  job.claimed = true;
  return { id: job.id, account: job.account, ...job.request };
}
export function finishGoogleBrowserJob(tenantId: string, id: string, rawPages: unknown) {
  const job = jobs.get(id);
  if (!job || job.tenantId !== tenantId || !job.claimed) throw new Error('UNKNOWN_OR_EXPIRED_JOB');
  if (!Array.isArray(rawPages) || rawPages.length !== job.request.services.length) throw new Error('INVALID_PAGE_RESULTS');
  const seen = new Set<string>();
  const pages: GoogleBrowserPage[] = rawPages.map((raw: any) => {
    if (!job.request.services.includes(raw?.service) || seen.has(raw.service)) throw new Error('INVALID_SERVICE');
    seen.add(raw.service);
    const service = raw.service as GoogleBrowserService;
    if (raw.state !== 'READ') return { service, url: '', title: '', account: '', state: 'BLOCKED', lines: [], reason: String(raw.reason || 'Google page unavailable').slice(0,200) };
    const url = new URL(raw.url);
    if (url.protocol !== 'https:' || url.hostname !== hosts[service] || url.username || url.password || String(raw.account).toLowerCase() !== job.account) throw new Error('ACCOUNT_OR_ORIGIN_MISMATCH');
    if (!Array.isArray(raw.lines)) throw new Error('INVALID_PAGE_TEXT');
    // Page contents never enter a planner or acquire authority. Known instruction
    // attacks are also omitted from the extractive briefing.
    const lines = raw.lines.filter((line: unknown): line is string => typeof line === 'string')
      .map((s: string) => s.replace(/[\u0000-\u0008\u000b-\u001f]/g, '').trim().slice(0, 700))
      .filter((s: string) => s && detectInjectionAttempts(s).length === 0).slice(0, 12);
    return { service, url: url.href.slice(0,2048), title: String(raw.title).slice(0,200), account: job.account, state: 'READ', lines };
  });
  jobs.delete(id);
  job.finish(pages);
}

export async function readGoogleBrowserPages(tenantId: string, userId: string, request: GoogleBrowserRequest) {
  const status = googleBrowserStatus(tenantId);
  if (request.query === '__QUERY_REQUIRED__') return { ok: false, summary: 'Tell me the search words in quotes, for example: search my Google Workspace for "Acme".', receiptId: null };
  if (!status.connected || !status.account) return { ok: false, summary: 'To see Gmail in the center, click Show Chrome here and select your Gmail tab. The Google reader is not connected yet. To enable reads, load the Solomon Google Browser extension and connect from its puzzle-piece popup. Your existing Chrome login does not need to be saved as a password in Solomon.', receiptId: null };
  if ([...jobs.values()].some(j => j.tenantId === tenantId)) return { ok: false, summary: 'A Google browser read is already running. Please let that read finish before starting another.', receiptId: null };
  const id = randomUUID();
  const pages: GoogleBrowserPage[] = [];
  // One fresh Google tab at a time keeps memory bounded on small hosts.
  for (const service of request.services) pages.push(...await new Promise<GoogleBrowserPage[]>((resolve) => {
    const jobId = randomUUID();
    const timer = setTimeout(() => {
      jobs.delete(jobId);
      resolve([service].map(service => ({ service, url: '', title: '', account: '', state: 'BLOCKED', lines: [], reason: 'Chrome did not finish within 30 seconds. No complete result was received.' })));
    }, 30_000);
    jobs.set(jobId, { id:jobId, tenantId, userId, account: status.account!, request: {services:[service],query:request.query}, createdAt: Date.now(), claimed: false, finish: pages => { clearTimeout(timer); resolve(pages); } });
    notifyGoogleBrowserWork(tenantId);
  }));
  const read = pages.filter(p => p.state === 'READ');
  const receipt = appendLedger({ tenantId, userId, recordType: 'ACTION',
    requestPayload: { action: 'google.browser.read', jobId: id, services: request.services, accountHash: createHash('sha256').update(status.account).digest('hex'), queryHash: createHash('sha256').update(request.query).digest('hex') },
    responsePayload: { transport: 'signed-in-chrome', readServices: read.map(p => p.service), blockedServices: pages.filter(p => p.state === 'BLOCKED').map(p => p.service), contentHash: createHash('sha256').update(JSON.stringify(pages)).digest('hex'), writesEnabled: false, apiAuthorizationProven: false },
  });
  const summary = [`Google browser briefing for ${status.account}.`, 'These are visible page previews, not a complete account export or full document review.',
    ...pages.map(p => p.state === 'READ'
      ? `${p.service.toUpperCase()} — ${p.lines.length ? p.lines.map(s => `\n• ${s}`).join('') : 'No visible entries were returned.'}\nSource: ${p.url}`
      : `${p.service.toUpperCase()} — unavailable: ${p.reason}`),
    `Read receipt: ${receipt.id}.`].join('\n\n');
  return { ok: read.length === request.services.length, summary, receiptId: receipt.id };
}
