import { getNetworkPolicyMode } from './network-policy.js';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, watch as fsWatch, type FSWatcher } from 'node:fs';
import { homedir, platform, tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { spawn } from 'node:child_process';
import { lookup as dnsLookup } from 'node:dns/promises';
import { isIP, connect as netConnect } from 'node:net';
import type { Socket } from 'node:net';
import { request as httpsRequest, Agent as HttpsAgent } from 'node:https';
import { createServer as createHttpServer, request as httpRequest, Agent as HttpAgent } from 'node:http';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { getEvidenceScreenshotsDir, getEvidenceScreenshotWorkDir } from '../utils/runtime-paths.js';
import { headlessGpuFlags } from './headless-chrome-gpu.js';
import { tryRunAdmittedHeavyJob, describeHeavyRefusal } from './heavy-job-admission.js';
import { HEAVY_JOB_RAM_ESTIMATES_MB } from './heavy-slot-manager.js';
import { isFetchableAddress } from './native-web-fetch.js';
import { pinnedLookupFor } from './pinned-http.js';

import { discoverChromiumExecutables } from './codegen-render-verify.js';
export type EvidenceScreenshotStatus = 'CAPTURED' | 'FAILED' | 'UNSUPPORTED' | 'NOT_CAPTURED';
export type EvidenceScreenshotFailureReason =
  | 'timeout'
  | 'navigation failed'
  | 'blocked'
  | 'page unverified'
  | 'unsupported'
  | 'non-http'
  | 'capture disabled'
  /** The network posture is not STANDARD (offline / safe-local): the page was deliberately not opened. */
  | 'network off'
  | 'unknown';

export interface EvidenceScreenshotMetadata {
  screenshotStatus: EvidenceScreenshotStatus;
  screenshotPath?: string;
  screenshotUrl?: string;
  previewUrl?: string;
  screenshotFailureReason?: EvidenceScreenshotFailureReason;
  screenshotCapturedAt?: string;
  screenshotCaptureEngine?: string;
  // Dimensions of the PNG that was actually written, never the requested size.
  // null means the produced file could not be measured — an honest "unknown"
  // that a consumer can distinguish from a real reading.
  screenshotWidth?: number | null;
  screenshotHeight?: number | null;
  screenshotFileSizeBytes?: number;
}

export interface EvidenceScreenshotCaptureBudget {
  maxCaptures: number;
  globalDeadlineMs: number;
  attempted: number;
}

export interface EvidenceScreenshotCaptureOptions {
  tenantId: string;
  proofId?: string;
  timeoutMs?: number;
  width?: number;
  height?: number;
  maxFileSizeBytes?: number;
  budget?: EvidenceScreenshotCaptureBudget;
  browserPath?: string | null;
}

export interface EvidenceScreenshotUrlSafety {
  safe: boolean;
  reason?: EvidenceScreenshotFailureReason;
}

const DEFAULT_WIDTH = 1366;
const DEFAULT_HEIGHT = 1800;
const DEFAULT_TIMEOUT_MS = 8000;
const DEFAULT_GLOBAL_TIMEOUT_MS = 20_000;
const DEFAULT_MAX_CAPTURES = 5;
const DEFAULT_MAX_FILE_BYTES = 5 * 1024 * 1024;

function envNumber(name: string, fallback: number, min: number, max: number): number {
  const parsed = Number(process.env[name]);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.max(min, Math.min(max, parsed));
}

export function createEvidenceScreenshotCaptureBudget(input: Partial<Pick<EvidenceScreenshotCaptureBudget, 'maxCaptures'>> & { globalTimeoutMs?: number } = {}): EvidenceScreenshotCaptureBudget {
  const maxCaptures = Math.max(0, Math.min(input.maxCaptures ?? envNumber('SOLOMON_EVIDENCE_SCREENSHOT_LIMIT', DEFAULT_MAX_CAPTURES, 0, 10), 10));
  // The env override applies only when the CALLER did not set a budget — the old form ran every
  // caller-supplied budget through the env clamp (max 20s), silently strangling the background
  // lane's 45s-per-capture budget whenever the env var was set. The clamp ceiling also rises to
  // 10 minutes so a legitimate multi-capture batch fits.
  const globalTimeoutMs = input.globalTimeoutMs
    ?? envNumber('SOLOMON_EVIDENCE_SCREENSHOT_GLOBAL_TIMEOUT_MS', DEFAULT_GLOBAL_TIMEOUT_MS, 500, 600_000);
  return {
    maxCaptures,
    globalDeadlineMs: Date.now() + globalTimeoutMs,
    attempted: 0,
  };
}

function disabledMetadata(reason: EvidenceScreenshotFailureReason): EvidenceScreenshotMetadata {
  return { screenshotStatus: 'NOT_CAPTURED', screenshotFailureReason: reason };
}

function unsupportedMetadata(reason: EvidenceScreenshotFailureReason): EvidenceScreenshotMetadata {
  return { screenshotStatus: 'UNSUPPORTED', screenshotFailureReason: reason };
}

function failedMetadata(reason: EvidenceScreenshotFailureReason): EvidenceScreenshotMetadata {
  return { screenshotStatus: 'FAILED', screenshotFailureReason: reason };
}

// Strip the brackets URL.hostname keeps around IPv6 literals ([::1]) and any
// zone index, so the shared literal-IP classifier can parse the bare address.
function bareIpLiteral(host: string): string {
  return String(host ?? '').trim().replace(/^\[|\]$/g, '').split('%')[0]!;
}

// True if a DNS-resolved address is anything other than a genuinely global,
// public-unicast destination — loopback, link-local, private, cloud-metadata,
// CGNAT (100.64/10), reserved/benchmark (198.18/15, TEST-NET, 240/4), multicast,
// and every non-global IPv6 form (unique-local, 6to4/Teredo/NAT64 transition
// ranges, IPv4-mapped/compatible). Used to validate the ACTUAL address a
// hostname resolves to before connecting, so a public-looking hostname that
// resolves to an internal IP is rejected (SSRF).
//
// This delegates to native-web-fetch's classifyAddress/isFetchableAddress — the
// single complete address classifier — so the screenshot/archivebox/playwright
// egress guards can never diverge from the web-fetch guard again (the old
// hand-rolled check missed CGNAT, reserved, multicast, and most IPv6 ranges and
// accepted e.g. 100.64.0.1 / 198.18.0.1). `family` is advisory only; the
// classifier detects the version from the literal itself. Fail-closed: a
// non-IP, empty, or unclassifiable input is treated as private.
export function isPrivateResolvedAddress(address: string, _family?: number): boolean {
  const host = bareIpLiteral(address);
  if (!host) return true;
  return !isFetchableAddress(host);
}

export function classifyEvidenceScreenshotUrlSafety(rawUrl: unknown): EvidenceScreenshotUrlSafety {
  if (typeof rawUrl !== 'string' || rawUrl.trim().length === 0) {
    return { safe: false, reason: 'unsupported' };
  }
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    return { safe: false, reason: 'unsupported' };
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { safe: false, reason: 'non-http' };
  }

  const host = parsed.hostname.replace(/^www\./i, '').toLowerCase();
  // An IP-literal host is blocked unless it classifies as a genuinely public
  // address (same complete classifier as the resolved-address guard, so a
  // literal 100.64.0.1 / 198.18.0.1 / ::ffff:127.0.0.1 is rejected here too).
  const literal = bareIpLiteral(host);
  if (
    host === 'localhost'
    || host.endsWith('.localhost')
    || host.endsWith('.local')
    || host.endsWith('.lan')
    || host.endsWith('.internal')
    || (isIP(literal) !== 0 && !isFetchableAddress(literal))
  ) {
    return { safe: false, reason: 'blocked' };
  }

  return { safe: true };
}

// The screenshot browser is Solomon's OWN headless Chromium (the Playwright build it ships), never the operator's
// Google Chrome app when one is installed: a second, headless instance of his Chrome became the instance macOS
// hands `open -a "Google Chrome"` links to, and Sol Ghost's source tabs vanished into it (live 2026-10-07). Playwright
// builds first (headless shells before full builds), the system browsers only when none is installed.
function candidateBrowserPaths(): string[] {
  const explicit = (process.env.SOLOMON_EVIDENCE_SCREENSHOT_BROWSER ?? process.env.SOLOMON_SCREENSHOT_CHROMIUM_PATH ?? '').trim();
  const candidates = explicit ? [explicit] : [];
  candidates.push(...discoverChromiumExecutables().filter((path) => !/\/Applications\/(?:Google Chrome|Microsoft Edge|Chromium)\.app\//.test(path) && !path.startsWith('/usr/bin/')));
  if (platform() === 'win32') {
    const programFiles = process.env.ProgramFiles || 'C:\\Program Files';
    const programFilesX86 = process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)';
    const localAppData = process.env.LOCALAPPDATA || join(homedir(), 'AppData', 'Local');
    candidates.push(
      join(programFiles, 'Google', 'Chrome', 'Application', 'chrome.exe'),
      join(programFilesX86, 'Google', 'Chrome', 'Application', 'chrome.exe'),
      join(localAppData, 'Google', 'Chrome', 'Application', 'chrome.exe'),
      join(programFilesX86, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
      join(programFiles, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
    );
  } else if (platform() === 'darwin') {
    candidates.push(
      '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
      '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
    );
  } else {
    candidates.push('/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/microsoft-edge');
  }
  return candidates.filter((candidate, index, all) => Boolean(candidate) && all.indexOf(candidate) === index);
}

export function resolveEvidenceScreenshotBrowserPath(override?: string | null): string | null {
  if (override === null) return null;
  const candidates = override ? [override] : candidateBrowserPaths();
  return candidates.find((candidate) => existsSync(candidate)) ?? null;
}

function safeFilename(input: string): string {
  return input.toLowerCase().replace(/[^a-z0-9.-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 80) || 'source';
}

function screenshotFileFor(url: string, proofId?: string): string {
  const parsed = new URL(url);
  const host = safeFilename(parsed.hostname.replace(/^www\./i, ''));
  const hash = createHash('sha256').update(`${proofId ?? ''}|${url}`).digest('hex').slice(0, 16);
  return join(getEvidenceScreenshotsDir(), `${host}-${hash}.png`);
}

export function publicScreenshotUrl(filePath: string): string {
  return `/evidence-screenshots/${encodeURIComponent(basename(filePath))}`;
}

// Exported so other producers (Titan media) verify a rendered PNG through the
// SAME disk check rather than reimplementing it: existence, non-zero size, size
// ceiling, and real PNG magic bytes. A second copy of this logic is how a
// producer starts reporting success for a file it never confirmed.
export function capturedPngStats(filePath: string, maxFileSizeBytes: number): { size: number } | { reason: EvidenceScreenshotFailureReason } | null {
  if (!existsSync(filePath)) return null;
  const stats = statSync(filePath);
  if (stats.size <= 0) return { reason: 'unknown' };
  if (stats.size > maxFileSizeBytes) {
    rmSync(filePath, { force: true });
    return { reason: 'blocked' };
  }

  const bytes = readFileSync(filePath);
  const signature = bytes.subarray(0, 8);
  const isPng = signature.length === 8
    && signature[0] === 0x89
    && signature[1] === 0x50
    && signature[2] === 0x4e
    && signature[3] === 0x47
    && signature[4] === 0x0d
    && signature[5] === 0x0a
    && signature[6] === 0x1a
    && signature[7] === 0x0a;
  // COMPLETE PNG ONLY: the file-watcher SIGKILLs the never-exiting browser as soon as the file size
  // stabilizes — a kill racing a final flush could leave a truncated PNG that the signature check
  // alone would accept and publish as a "captured page". A real PNG ENDS with the IEND chunk
  // (…0x49 0x45 0x4E 0x44 0xAE 0x42 0x60 0x82); anything else is an incomplete write → failed,
  // and the evidence box honestly keeps its text fallback.
  const tail = bytes.subarray(Math.max(0, bytes.length - 8));
  const hasIend = tail.length === 8
    && tail[0] === 0x49 && tail[1] === 0x45 && tail[2] === 0x4e && tail[3] === 0x44
    && tail[4] === 0xae && tail[5] === 0x42 && tail[6] === 0x60 && tail[7] === 0x82;
  if (!isPng || !hasIend) {
    rmSync(filePath, { force: true });
    return { reason: 'unknown' };
  }

  return { size: stats.size };
}

/**
 * Read the true pixel dimensions out of a PNG's IHDR chunk.
 *
 * The requested --window-size is an INPUT; the browser may clamp, scale, or
 * ignore it. Reporting the request as the artifact's dimensions would be a
 * status field describing what we asked for rather than what exists on disk,
 * so the numbers we publish are parsed from the produced bytes.
 *
 * Exported so the Titan media producer measures its renders through the SAME
 * parser. Two copies would be free to drift, and a drifted second reader is how
 * one producer starts publishing dimensions the other would call wrong.
 */
export function readPngDimensions(bytes: Buffer): { width: number; height: number } | null {
  // 8-byte signature, 4-byte chunk length, 4-byte "IHDR", then width/height as big-endian uint32.
  if (bytes.length < 24 || bytes.toString('ascii', 12, 16) !== 'IHDR') return null;
  const width = bytes.readUInt32BE(16);
  const height = bytes.readUInt32BE(20);
  if (width <= 0 || height <= 0) return null;
  return { width, height };
}

// A file that cannot be read or parsed yields null. Falling back to the
// requested size here would republish the input as if it were a measurement —
// precisely the failure this capture path exists to avoid.
function measureCapturedPng(filePath: string): { width: number; height: number } | null {
  try {
    return readPngDimensions(readFileSync(filePath));
  } catch {
    return null;
  }
}

// Takes no width/height: the requested dimensions are deliberately not in scope
// here, so they cannot be mistaken for the captured ones.
function capturedMetadata(params: {
  filePath: string;
  browserPath: string;
  size: number;
}): EvidenceScreenshotMetadata {
  const measured = measureCapturedPng(params.filePath);
  return {
    screenshotStatus: 'CAPTURED',
    screenshotPath: resolve(params.filePath),
    screenshotUrl: publicScreenshotUrl(params.filePath),
    previewUrl: publicScreenshotUrl(params.filePath),
    screenshotCapturedAt: new Date().toISOString(),
    screenshotCaptureEngine: basename(params.browserPath),
    screenshotWidth: measured ? measured.width : null,
    screenshotHeight: measured ? measured.height : null,
    screenshotFileSizeBytes: params.size,
  };
}

export function classifyEvidenceScreenshotProcessFailure(timedOut: boolean, code: number | null, stderr: string): EvidenceScreenshotFailureReason {
  if (timedOut) return 'timeout';
  if (code === 0) return 'unknown';
  if (/timeout|timed\s*out/i.test(stderr)) return 'timeout';
  if (/ERR_NAME_NOT_RESOLVED|ERR_CONNECTION|ERR_FAILED|ERR_ABORTED|ERR_TIMED_OUT|navigation/i.test(stderr)) return 'navigation failed';
  if (/denied|blocked|forbidden|certificate|ssl|captcha/i.test(stderr)) return 'blocked';
  return 'unknown';
}

// Exported for reuse by the Titan media producer. Headless Chrome frequently
// writes --screenshot and then never exits, so callers must treat `timedOut` as
// inconclusive and let the on-disk check decide, not as failure.
//
// `watchFilePath` closes the cost of that never-exiting Chrome: WATCH (fs.watch, no stat loop) the
// screenshot's directory and, once the file exists with a STABLE size — no further write event for
// FILE_SETTLE_MS after the last one — kill the browser and resolve. The existing timeoutMs (≤20 s
// from the callers) stays the ONE cap. The settle is a debounce on write events, not a poll —
// the capture costs page-load time instead of ALWAYS burning the full timeout. Measured on the 8GB
// host: example.com 25.7s → ~5s. Without the watcher every capture exhausted the shared budget, so
// captures 2..5 of a turn were starved before they began — the root of months of text-only
// evidence boxes.
//
// When the args include --dump-dom, the DOM arrives on stdout INDEPENDENTLY of the screenshot file —
// Chrome can finish writing the PNG before it has flushed the DOM. Killing on "PNG stable" alone then
// hands the caller an empty/truncated DOM, and capturedPageFailure() rejects a good capture as
// 'page unverified' (or judges a half page). So with a DOM dump the watcher kills only once the PNG is
// stable AND the dump has closed (`</html>` at the end of the stream). If the DOM never completes, the
// capture runs to its timeout and the caller decides from whatever stdout holds — never from a kill
// that raced the dump.
//
// Every capture is a 'browser' job in the shared 8GB budget (heavy-job-admission.ts). It does NOT take
// the single-Chromium lock (captures of one turn legitimately overlap and each is short-lived); it is
// counted, co-runs while the budget fits, and serializes behind the heavy slot when it does not. A
// refusal comes back as a non-zero capture with the reason — never a silently skipped screenshot.
export async function runBrowserCapture(browserPath: string, args: string[], timeoutMs: number, watchFilePath?: string): Promise<{ code: number | null; stderr: string; stdout: string; timedOut: boolean; domComplete: boolean }> {
  const admitted = await tryRunAdmittedHeavyJob(
    { kind: 'browser', estimatedMb: HEAVY_JOB_RAM_ESTIMATES_MB.browser, owner: 'evidence-screenshot-capture', takeBrowserLock: false, waitDeadlineMs: timeoutMs, maxHoldMs: timeoutMs + 60_000 },
    () => spawnBrowserCapture(browserPath, args, timeoutMs, watchFilePath),
  );
  if (!admitted.ok) return { code: null, stderr: `heavy-job admission refused: ${describeHeavyRefusal(admitted.refusal)}`, stdout: '', timedOut: false, domComplete: false };
  return admitted.value;
}

function spawnBrowserCapture(browserPath: string, args: string[], timeoutMs: number, watchFilePath?: string): Promise<{ code: number | null; stderr: string; stdout: string; timedOut: boolean; domComplete: boolean }> {
  return new Promise((resolvePromise) => {
    const child = spawn(browserPath, args, {
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stderr = '';
    let stdout = '';
    const expectsDom = args.includes('--dump-dom');
    // Tracked on the RAW stream tail, so a DOM larger than the 2 MB stdout cap still registers as closed.
    let stdoutTail = '';
    let domComplete = false;
    child.stdout?.on('data', (chunk) => {
      const text = String(chunk);
      stdout += text.slice(0, Math.max(0, 2_000_000 - stdout.length));
      stdoutTail = (stdoutTail + text).slice(-64);
      domComplete = /<\/html>\s*$/i.test(stdoutTail);
    });
    let done = false;
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      if (!child.killed) child.kill('SIGKILL');
    }, timeoutMs);
    const fileWatcher = watchFilePath
      ? watchCaptureFileSettled(watchFilePath, () => !done && (!expectsDom || domComplete), () => {
        // Written and stable (and, with --dump-dom, the DOM fully dumped) — the browser is done working.
        if (!child.killed) child.kill('SIGKILL');
        // 'close' fires from the kill and resolves with the file already in place.
      })
      : null;
    // The DOM can finish AFTER the PNG settled: re-evaluate on that stdout event too.
    if (fileWatcher && expectsDom) child.stdout?.on('data', () => { if (domComplete) fileWatcher.poke(); });

    child.stderr?.on('data', (chunk) => {
      stderr += String(chunk).slice(0, 2000);
    });

    child.on('error', (error) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      fileWatcher?.close();
      resolvePromise({ code: 1, stderr: error.message, stdout, timedOut, domComplete });
    });

    child.on('close', (code) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      fileWatcher?.close();
      resolvePromise({ code, stderr, stdout, timedOut, domComplete });
    });
  });
}

/** Quiet time after the last write event before a non-empty file counts as finished. */
export const FILE_SETTLE_MS = 350;

/**
 * Event-driven "file written and stable" detector. fs.watch on the file's DIRECTORY (the file does not
 * exist yet when the browser starts), filtered to its basename; every write/rename event restarts a
 * short settle debounce, and when it expires the file must be non-empty with the size unchanged since
 * the event and `ready()` true (e.g. the DOM dump closed) — then `onSettled` fires once. `poke()`
 * re-arms the settle from another event source (stdout finishing the DOM). If the directory cannot be
 * watched, it degrades to nothing: the caller's single timeout still bounds the capture.
 */
export function watchCaptureFileSettled(filePath: string, ready: () => boolean, onSettled: () => void, settleMs = FILE_SETTLE_MS): { poke(): void; close(): void } {
  const name = basename(filePath);
  let closed = false;
  let settle: ReturnType<typeof setTimeout> | null = null;
  let watcher: FSWatcher | null = null;
  const sizeNow = (): number => { try { return statSync(filePath).size; } catch { return -1; } };
  const close = () => {
    closed = true;
    if (settle) { clearTimeout(settle); settle = null; }
    try { watcher?.close(); } catch { /* already closed */ }
    watcher = null;
  };
  const arm = () => {
    if (closed) return;
    if (settle) clearTimeout(settle);
    const sizeAtEvent = sizeNow();
    settle = setTimeout(() => {
      settle = null;
      if (closed) return;
      const size = sizeNow();
      if (size > 0 && size === sizeAtEvent && ready()) { close(); onSettled(); }
    }, settleMs);
  };
  try {
    watcher = fsWatch(dirname(filePath), { persistent: false }, (_event, changed) => {
      if (changed == null || String(changed) === name) arm();
    });
    watcher.on('error', () => { try { watcher?.close(); } catch { /* ignore */ } watcher = null; });
  } catch {
    watcher = null; // unwatchable directory: the caller's timeout is the only bound, exactly as before a file appears
  }
  if (sizeNow() > 0) arm(); // already on disk before the watch attached
  return { poke: arm, close };
}

/** A PNG proves pixels exist, not that the publisher's article loaded. */
export function capturedPageFailure(html: string): EvidenceScreenshotFailureReason | null {
  if (!/<body\b/i.test(html)) return 'page unverified';
  const text = html.replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1>/gi, ' ').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
  const title = /<title\b[^>]*>([\s\S]*?)<\/title>/i.exec(html)?.[1]?.trim() ?? '';
  if (/^(?:just a moment[.!…]*|access denied|attention required!?\s*\|?\s*cloudflare|robot or human\??)$/i.test(title)
    || (/performing security verification|verify (?:that )?you are (?:not a bot|human)|checking your browser/i.test(text.slice(0, 5000))
      && /challenge-platform|cf-chl-|challenges\.cloudflare\.com|protect against malicious bots/i.test(html))) return 'blocked';
  return null;
}

// SSRF guard for the browser screenshot path (audit #21/A3). A string hostname check is NOT enough:
// Chrome resolves DNS and follows redirects itself, so a public-looking host can DNS-rebind to a
// private address, or a page can 302 to one (169.254.169.254, 127.0.0.1, RFC1918). We resolve EVERY
// hop and reject any private resolved address, then hand Chrome only the final validated URL. Fail closed.
const MAX_EVIDENCE_REDIRECTS = 4;
// Injectable resolver shape so the egress-proxy validator can be unit-tested without real DNS.
export type AllAddressLookup = (hostname: string, options: { all: true }) => Promise<Array<{ address: string; family: number }>>;

// The single target-validation decision shared by the pre-navigation guard AND the egress proxy below:
// resolve a hostname (or accept an IP literal) and, if EVERY resolved address is public unicast, return the
// FIRST as the address to connect/pin to. null = unresolvable, empty, or ANY loopback/private/link-local/
// unique-local/metadata address (fail-closed). Reuses the SSRF classifier (isPrivateResolvedAddress) so
// there is exactly ONE definition of "private" across the precheck, the browser pin, and the proxy.
// Exported so the proxy's per-request guard can be unit-tested by injecting `lookupFn`.
// Per-capture DNS results cache + a hard per-lookup deadline. WHY (measured on the 8GB host):
// a real page bursts DOZENS of parallel CONNECTs through the egress proxy; each one awaited a
// dns.lookup that runs on libuv's 4-thread pool, and ONE slow resolver (ad/analytics hosts with
// multi-second timeouts) backed the whole queue up — Chrome+proxy stalled forever while curl
// (one lookup) sailed through in 1s. A bounded lookup REFUSES the slow host's tunnel (fail-closed
// for that subresource — the page renders without it) instead of wedging the page. The cache is
// tiny + TTL'd so repeated CONNECTs to the same CDN host cost one lookup.
const EGRESS_LOOKUP_TIMEOUT_MS = 2_000;
const EGRESS_LOOKUP_CACHE_TTL_MS = 60_000;
const egressLookupCache = new Map<string, { at: number; value: { address: string; family: number } | null }>();

/**
 * The only two points where the SSRF guard touches the network: DNS resolution and the pinned, headers-only
 * precheck request. Production always uses the live resolver and pinnedPrecheckRequest. A test may replace
 * THESE EDGES ONLY — never the posture gate, the budget, the private-address classifier applied to whatever
 * the lookup returns, the redirect walk, the egress proxy or the browser handling — so the capture path is
 * provable on a host with no network, deterministically, instead of depending on a live public site.
 */
export interface EvidenceScreenshotNetworkEdges {
  lookup: AllAddressLookup;
  precheck: (urlStr: string, pinnedAddress: string, pinnedFamily: number, timeoutMs: number) => Promise<{ status: number; location: string | null }>;
}
const LIVE_NETWORK_EDGES: EvidenceScreenshotNetworkEdges = {
  lookup: (hostname, options) => dnsLookup(hostname, options),
  precheck: (urlStr, pinnedAddress, pinnedFamily, timeoutMs) => pinnedPrecheckRequest(urlStr, pinnedAddress, pinnedFamily, timeoutMs),
};
let networkEdges: EvidenceScreenshotNetworkEdges = LIVE_NETWORK_EDGES;

/** TEST ONLY: replace the DNS / precheck network edges (see EvidenceScreenshotNetworkEdges). Null restores
 *  the live network. The egress DNS cache is cleared either way, so no answer crosses the switch. */
export function __setEvidenceScreenshotNetworkForTests(edges: Partial<EvidenceScreenshotNetworkEdges> | null): void {
  networkEdges = edges ? { ...LIVE_NETWORK_EDGES, ...edges } : LIVE_NETWORK_EDGES;
  egressLookupCache.clear();
}

export async function resolveEgressTargetAddress(
  hostname: string,
  lookupFn: AllAddressLookup = (h, o) => networkEdges.lookup(h, o),
): Promise<{ address: string; family: number } | null> {
  const bare = String(hostname ?? '').replace(/^\[|\]$/g, '').trim();
  if (!bare) return null;
  const literalFamily = isIP(bare);
  if (literalFamily !== 0) {
    // IP literal: no DNS, classify directly. A private/metadata literal is refused.
    return isPrivateResolvedAddress(bare, literalFamily) ? null : { address: bare, family: literalFamily };
  }
  const cached = egressLookupCache.get(bare);
  if (cached && Date.now() - cached.at < EGRESS_LOOKUP_CACHE_TTL_MS) return cached.value;
  try {
    const addresses = await Promise.race([
      lookupFn(bare, { all: true }),
      new Promise<never>((_, rejectLookup) => setTimeout(() => rejectLookup(new Error('egress lookup timeout')), EGRESS_LOOKUP_TIMEOUT_MS)),
    ]);
    const value = !addresses.length || addresses.some((a) => isPrivateResolvedAddress(a.address, a.family))
      ? null
      : { address: addresses[0].address, family: addresses[0].family };
    if (egressLookupCache.size > 512) egressLookupCache.clear();
    egressLookupCache.set(bare, { at: Date.now(), value });
    return value;
  } catch {
    // Timeout or resolver failure: refuse THIS host's tunnel (fail-closed), but do NOT cache the
    // refusal for long — a transient stall should not blacklist a good host for the next capture.
    if (egressLookupCache.size > 512) egressLookupCache.clear();
    egressLookupCache.set(bare, { at: Date.now() - (EGRESS_LOOKUP_CACHE_TTL_MS - 5_000), value: null });
    return null;
  }
}

// Resolve the host and, if EVERY address is public, return the FIRST — the address to pin the browser to
// so the hostname is not re-resolved into a rebound private IP after this check. null = unresolvable or any
// private address (fail-closed). Delegates to resolveEgressTargetAddress so "private" has one definition.
async function firstPublicResolvedAddress(urlStr: string): Promise<{ address: string; family: number } | null> {
  let hostname: string;
  try { hostname = new URL(urlStr).hostname; } catch { return null; }
  return resolveEgressTargetAddress(hostname);
}
// A precheck request that connects ONLY to the address the guard already validated. guardEvidenceScreenshotUrl
// resolves each hop and confirms every address is public; the request must then reach THAT address rather than
// re-resolve the hostname — a rebind between the check and an ordinary fetch() would otherwise let the precheck
// GET land on loopback / link-local metadata / private space (pinning Chrome afterwards does not protect this
// request). Same resolve-then-pin mechanism native-web-fetch uses: a fresh, unpooled agent whose lookup returns
// only the validated IP, with the hostname kept for TLS SNI + cert identity. Headers-only — the body is
// destroyed unread; the precheck needs just the status and any redirect Location. Bounded by a hard timer so a
// source that accepts then stalls cannot hold the inline answer past the capture budget (fail-closed on abort).
export function pinnedPrecheckRequest(
  urlStr: string,
  pinnedAddress: string,
  pinnedFamily: number,
  timeoutMs: number,
): Promise<{ status: number; location: string | null }> {
  return new Promise((resolvePromise, reject) => {
    let url: URL;
    try { url = new URL(urlStr); } catch { reject(new Error('bad_url')); return; }
    // The shared pinned lookup: only the validated address, answered asynchronously so an immediate
    // connect failure (EAFNOSUPPORT dialling IPv6 on an IPv6-less network, ENETUNREACH) rejects this
    // precheck instead of escaping as an uncaught socket error that kills the server.
    const pinnedLookup = pinnedLookupFor({ address: pinnedAddress, family: pinnedFamily });
    const isHttps = url.protocol === 'https:';
    const agent = isHttps ? new HttpsAgent({ keepAlive: false, maxSockets: 1 }) : new HttpAgent({ keepAlive: false, maxSockets: 1 });
    const requestFn = isHttps ? httpsRequest : httpRequest;
    let settled = false;
    let hardTimer: ReturnType<typeof setTimeout> | undefined;
    const finish = (fn: () => void): void => {
      if (settled) return;
      settled = true;
      if (hardTimer) clearTimeout(hardTimer);
      fn();
    };
    const client = requestFn(
      url,
      {
        method: 'GET',
        lookup: pinnedLookup,
        agent,
        // TLS identity is checked against the real hostname, never the pinned IP.
        servername: url.hostname,
        rejectUnauthorized: true,
        timeout: timeoutMs,
        headers: { 'user-agent': 'SolomonEvidence/1.0 governed-precheck' },
      } as never,
      (res) => {
        const status = res.statusCode ?? 0;
        const loc = res.headers.location;
        const location = Array.isArray(loc) ? (loc[0] ?? null) : (loc ?? null);
        res.destroy(); // headers carry everything the precheck needs; never download the body
        finish(() => resolvePromise({ status, location }));
      },
    );
    client.on('timeout', () => client.destroy(new Error(`precheck timed out after ${timeoutMs}ms`)));
    client.on('error', (err) => finish(() => reject(err instanceof Error ? err : new Error('precheck error'))));
    hardTimer = setTimeout(() => client.destroy(new Error(`precheck exceeded ${timeoutMs}ms`)), timeoutMs);
    client.end();
  });
}

/**
 * Validate a URL for the browser screenshot path: string classify + per-hop DNS validation across the
 * redirect chain, returning the final validated URL (the only one safe to screenshot). Fail closed.
 * Exported so every screenshot caller shares ONE guard rather than re-implementing (or skipping) it.
 */
export async function guardEvidenceScreenshotUrl(url: string, deadlineMs?: number): Promise<{ ok: true; finalUrl: string; pinnedAddress: string; pinnedFamily: number } | { ok: false; reason: string }> {
  const safety = classifyEvidenceScreenshotUrlSafety(url);
  if (!safety.safe) return { ok: false, reason: safety.reason ?? 'blocked' };
  let current = url;
  for (let hop = 0; hop <= MAX_EVIDENCE_REDIRECTS; hop += 1) {
    const hopSafety = classifyEvidenceScreenshotUrlSafety(current);
    if (!hopSafety.safe) return { ok: false, reason: hopSafety.reason ?? 'blocked' };
    // Resolve ONCE and keep the validated address — the same address the browser is pinned to below, so
    // the hostname is never re-resolved into a rebound private IP after this check.
    const pinned = await firstPublicResolvedAddress(current);
    if (!pinned) return { ok: false, reason: 'private_resolved_address' };
    let probe: { status: number; location: string | null };
    try {
      // Bound EVERY precheck request by the capture deadline: a source that accepts the connection then
      // stalls before headers must not hold the inline answer for the HTTP client's long default timeout,
      // well past the advertised capture budget. An abort surfaces as precheck_failed -> blocked (fail-closed).
      // Crucially, this connects to `pinned.address` (the address just validated), NOT a fresh resolution of
      // the hostname — closing the DNS-rebinding window between validation and the precheck request itself.
      const perRequestMs = Math.max(1, (deadlineMs ?? (Date.now() + DEFAULT_TIMEOUT_MS)) - Date.now());
      probe = await networkEdges.precheck(current, pinned.address, pinned.family, perRequestMs);
    } catch (error) {
      return { ok: false, reason: `precheck_failed:${error instanceof Error ? error.message : 'error'}` };
    }
    if (probe.status >= 300 && probe.status < 400) {
      const location = probe.location;
      if (!location) return { ok: true, finalUrl: current, pinnedAddress: pinned.address, pinnedFamily: pinned.family };
      let next: string;
      try { next = new URL(location, current).toString(); } catch { return { ok: false, reason: 'blocked' }; }
      current = next;
      continue;
    }
    return { ok: true, finalUrl: current, pinnedAddress: pinned.address, pinnedFamily: pinned.family };
  }
  return { ok: false, reason: 'too_many_redirects' };
}

export interface EvidenceEgressProxy {
  port: number;
  close(): void;
}

// Refuse one CONNECT tunnel with a 403 before any bytes flow upstream.
function refuseEgressConnect(clientSocket: Socket): void {
  try { clientSocket.write('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n'); } catch { /* client already gone */ }
  try { clientSocket.destroy(); } catch { /* already gone */ }
}

// Forward one plain-HTTP request through the proxy AFTER validating the destination. Chrome sends the
// absolute-form URL (http://host/path) to a forward proxy, so the target host is read from req.url. The
// upstream socket connects to the VALIDATED IP (not a re-resolution of the hostname), closing the rebinding
// window; the Host header is preserved for virtual hosts.
async function handleEgressHttpRequest(clientReq: IncomingMessage, clientRes: ServerResponse): Promise<void> {
  const refuse = (code: number): void => {
    try { if (!clientRes.headersSent) clientRes.writeHead(code); clientRes.end(); } catch { /* client gone */ }
  };
  try {
    let target: URL;
    try { target = new URL(clientReq.url ?? ''); } catch { refuse(400); return; }
    if (target.protocol !== 'http:') { refuse(400); return; }
    const pinned = await resolveEgressTargetAddress(target.hostname);
    if (!pinned) { refuse(403); return; } // private/metadata/unresolvable target — fail closed
    const upstream = httpRequest(
      {
        host: pinned.address,
        port: Number(target.port) || 80,
        path: `${target.pathname}${target.search}`,
        method: clientReq.method,
        headers: clientReq.headers,
      },
      (upstreamRes) => {
        try {
          clientRes.writeHead(upstreamRes.statusCode ?? 502, upstreamRes.headers);
        } catch { /* headers already sent */ }
        upstreamRes.pipe(clientRes);
      },
    );
    // Bound the plain-HTTP lane like the CONNECT lane: a stalling upstream costs 5s, not the OS default.
    upstream.setTimeout(5_000, () => { try { upstream.destroy(); } catch { /* gone */ } });
    upstream.on('error', () => refuse(502));
    clientReq.pipe(upstream);
  } catch {
    refuse(500);
  }
}

// Establish one CONNECT tunnel AFTER validating the destination. The tunnel is opaque (Chrome performs the
// TLS handshake end-to-end through it, so SNI/cert identity still bind to the real hostname), so validation
// happens here — once — for the whole session's redirects, subresources, and IP-literal navigations. The
// upstream socket connects to the VALIDATED IP so the destination cannot be rebound after the check.
async function handleEgressConnect(req: IncomingMessage, clientSocket: Socket, head: Buffer, sockets: Set<Socket>): Promise<void> {
  try {
    const rawTarget = req.url ?? '';
    const lastColon = rawTarget.lastIndexOf(':');
    const rawHost = lastColon > -1 ? rawTarget.slice(0, lastColon) : rawTarget;
    const port = lastColon > -1 ? Number(rawTarget.slice(lastColon + 1)) : 443;
    if (!Number.isInteger(port) || port <= 0 || port > 65535) { refuseEgressConnect(clientSocket); return; }
    const pinned = await resolveEgressTargetAddress(rawHost);
    if (!pinned) { refuseEgressConnect(clientSocket); return; } // private/metadata/unresolvable — fail closed
    const upstream = netConnect(port, pinned.address, () => {
      upstream.setTimeout(0); // connected — the tunnel itself is unbounded (Chrome owns its lifetime)
      try {
        clientSocket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
        if (head && head.length) upstream.write(head);
        upstream.pipe(clientSocket);
        clientSocket.pipe(upstream);
      } catch { try { upstream.destroy(); } catch { /* gone */ } }
    });
    // Bound the DIAL: a host that resolves but never accepts (firewalled ad endpoint) must cost this
    // one tunnel 5s, not wedge it for the OS's ~75s connect timeout. Tell Chrome the tunnel died (502)
    // instead of silently vanishing, so it can fail that subresource fast.
    upstream.setTimeout(5_000, () => {
      refuseEgressConnect(clientSocket);
      try { upstream.destroy(); } catch { /* gone */ }
    });
    sockets.add(upstream);
    upstream.on('close', () => sockets.delete(upstream));
    upstream.on('error', () => { try { clientSocket.destroy(); } catch { /* gone */ } });
    clientSocket.on('error', () => { try { upstream.destroy(); } catch { /* gone */ } });
  } catch {
    refuseEgressConnect(clientSocket);
  }
}

// A local egress-filtering forward proxy that ALL headless-Chrome traffic is routed through
// (--proxy-server=127.0.0.1:<port>), so every outbound request — the target, any redirect, every
// subresource, and IP-literal navigations — is validated in ONE place. The single --host-resolver-rules pin
// only constrains the target hostname; a redirect/subresource/IP-literal under a different host would
// otherwise reach loopback / RFC1918 / link-local metadata (169.254.169.254) unconstrained. Each HTTP
// request and each CONNECT is refused when its destination resolves into private space (reusing the SSRF
// classifier via resolveEgressTargetAddress). Bound to 127.0.0.1 on an ephemeral port; tear down with
// close() when the capture finishes or times out. Defense-in-depth ALONGSIDE the pre-navigation precheck.
export function startEvidenceEgressProxy(): Promise<EvidenceEgressProxy> {
  return new Promise((resolvePromise, reject) => {
    const sockets = new Set<Socket>();
    const server = createHttpServer();

    server.on('request', (clientReq, clientRes) => { void handleEgressHttpRequest(clientReq, clientRes); });
    server.on('connect', (req, clientSocket, head) => {
      // node types the 'connect' socket as Duplex; at runtime it is always a net.Socket (the TCP conn).
      const sock = clientSocket as Socket;
      sockets.add(sock);
      sock.on('close', () => sockets.delete(sock));
      // CRASH GUARD: handleEgressConnect awaits DNS validation BEFORE it attaches its own error
      // handler — a client socket erroring in that window (Chrome aborting a tunnel mid-setup) was
      // an unhandled 'error' that took the WHOLE server process down.
      sock.on('error', () => { try { sock.destroy(); } catch { /* gone */ } });
      void handleEgressConnect(req, sock, head, sockets);
    });
    server.on('error', reject);

    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      const port = address && typeof address === 'object' ? address.port : 0;
      resolvePromise({
        port,
        close: () => {
          for (const socket of sockets) { try { socket.destroy(); } catch { /* already gone */ } }
          sockets.clear();
          try { server.close(); } catch { /* already closed */ }
        },
      });
    });
  });
}

// Bounded eviction so the PERSISTENT evidence-screenshots dir cannot grow without limit (#21 adds
// multi-MB PNGs every grounded turn on an 8GB/constrained-disk box, and nothing else prunes it). Keep
// the newest MAX_EVIDENCE_SCREENSHOTS .png files; delete older ones by mtime. Best-effort + cheap (one
// readdir), never throws into the capture path, and only touches screenshot PNGs (not titan renders).
const MAX_EVIDENCE_SCREENSHOTS = 400;
// Titan renders (video .mp4 / 3D .glb, up to ~96MB each) share this dir and were previously NEVER evicted
// — the cap only counted .png, and the early-return skipped everything else. Bound them by TOTAL BYTES
// (evict oldest first). Exported so a producer can also prune right after writing a large render.
export function evictOldEvidenceScreenshots(dir: string): void {
  const maxMediaBytes = envNumber('SOLOMON_EVIDENCE_MEDIA_MAX_BYTES', 2 * 1024 * 1024 * 1024, 1, Number.MAX_SAFE_INTEGER);
  try {
    const entries = readdirSync(dir);
    // PNG screenshots — count cap (each is small). slice() past the cap is [] when under, so this no-ops.
    const pngs = entries.filter((f) => f.endsWith('.png'))
      .map((f) => { const p = join(dir, f); try { return { p, m: statSync(p).mtimeMs }; } catch { return { p, m: 0 }; } })
      .sort((a, b) => b.m - a.m);
    for (const { p } of pngs.slice(MAX_EVIDENCE_SCREENSHOTS)) { try { rmSync(p, { force: true }); } catch { /* already gone */ } }
    // Titan media (.mp4/.glb) — total-size cap, evict OLDEST first until under budget.
    const media = entries.filter((f) => f.endsWith('.mp4') || f.endsWith('.glb'))
      .map((f) => { const p = join(dir, f); try { const st = statSync(p); return { p, m: st.mtimeMs, s: st.size }; } catch { return { p, m: 0, s: 0 }; } })
      .sort((a, b) => a.m - b.m); // oldest first
    let total = media.reduce((sum, x) => sum + x.s, 0);
    for (const x of media) {
      if (total <= maxMediaBytes) break;
      try { rmSync(x.p, { force: true }); total -= x.s; } catch { /* already gone */ }
    }
  } catch { /* dir missing or unreadable — nothing to evict */ }
}

export async function captureEvidenceScreenshot(url: string, options: EvidenceScreenshotCaptureOptions): Promise<EvidenceScreenshotMetadata> {
  if (process.env.SOLOMON_EVIDENCE_SCREENSHOTS === '0') return disabledMetadata('capture disabled');

  // NETWORK POSTURE, before any I/O. A screenshot is real egress — DNS, a precheck request, and headless
  // Chrome loading the page — so it obeys the same rule as every other outbound call
  // (assertOutboundChannelAllowed): only STANDARD may leave the machine. Without this, a turn that
  // surfaced CACHED sources with the internet OFF would still open those pages. The SSRF guard below
  // decides WHERE a capture may go; this decides WHETHER anything may go at all.
  const posture = getNetworkPolicyMode();
  if (posture !== 'STANDARD') return disabledMetadata('network off');

  // BUDGET FIRST, before any network I/O: an exhausted budget must short-circuit here — running the
  // guard's DNS + precheck anyway both wasted the tarpit cost and misreported the failure as 'blocked'
  // instead of the honest 'timeout'/'capture disabled'.
  const budget = options.budget;
  if (budget) {
    if (budget.attempted >= budget.maxCaptures) return disabledMetadata('capture disabled');
    const remaining = budget.globalDeadlineMs - Date.now();
    if (remaining < 500) return failedMetadata('timeout');
    budget.attempted += 1;
  }

  // SSRF guard runs BEFORE anything touches the browser: resolves the redirect chain with per-hop DNS
  // validation and returns the final validated URL, which is the only one we let Chrome navigate to.
  // Bounded by BOTH the global budget AND this capture's own timeout — the global-only bound let one
  // tarpit source consume the entire turn's budget inside the guard, starving every later capture.
  const perCaptureDeadline = Date.now() + Math.min(options.timeoutMs ?? DEFAULT_TIMEOUT_MS, 8000);
  const guard = await guardEvidenceScreenshotUrl(url, Math.min(options.budget?.globalDeadlineMs ?? Number.MAX_SAFE_INTEGER, perCaptureDeadline));
  if (!guard.ok) {
    // Any SSRF-block reason (private_resolved_address, too_many_redirects, precheck_failed, blocked)
    // collapses to the 'blocked' failure; only a non-http scheme is reported as unsupported.
    return guard.reason === 'non-http' ? unsupportedMetadata('non-http') : failedMetadata('blocked');
  }
  const targetUrl = guard.finalUrl;
  // Pin headless Chrome to the exact IP guardEvidenceScreenshotUrl validated, so Chrome does NOT resolve
  // the hostname itself — an attacker who rebinds DNS after the precheck cannot point the browser at an
  // internal address. A literal-IP host cannot be rebound and needs no MAP. (The header-only precheck fetch
  // above still uses Node's default resolver — a narrower residual TOCTOU that fails closed per hop;
  // pinning that socket is a follow-up.)
  const targetHost = (() => { try { return new URL(targetUrl).hostname; } catch { return ''; } })();
  const bareTargetHost = targetHost.replace(/^\[|\]$/g, '');
  const hostResolverArgs = targetHost && isIP(bareTargetHost) === 0
    ? [`--host-resolver-rules=MAP ${targetHost} ${guard.pinnedFamily === 6 ? `[${guard.pinnedAddress}]` : guard.pinnedAddress}`]
    : [];

  // (budget consumed above, before the guard's network I/O)
  const browserPath = resolveEvidenceScreenshotBrowserPath(options.browserPath);
  if (!browserPath) return unsupportedMetadata('unsupported');

  const width = Math.max(640, Math.min(options.width ?? DEFAULT_WIDTH, 1600));
  const height = Math.max(720, Math.min(options.height ?? DEFAULT_HEIGHT, 2200));
  const maxFileSizeBytes = Math.max(256_000, Math.min(options.maxFileSizeBytes ?? DEFAULT_MAX_FILE_BYTES, 12 * 1024 * 1024));
  // Ceiling raised 8s → 60s: measured on the 8GB host, a real page through the egress proxy needs
  // ~25-40s wall time (cold Chrome launch + load + rasterize) — every capture timed out under the old
  // 8s cap, so every evidence box silently fell back to text — the "boilerplate on a blue background"
  // failure. The SYNC lane stays fast via its 20s global budget; the BACKGROUND lane (off the turn's
  // critical path) passes the generous per-capture timeout this ceiling now admits.
  const timeoutMs = Math.max(1000, Math.min(options.timeoutMs ?? DEFAULT_TIMEOUT_MS, 60_000));
  const remainingBudget = budget ? Math.max(500, budget.globalDeadlineMs - Date.now()) : timeoutMs;
  const effectiveTimeoutMs = Math.min(timeoutMs, remainingBudget);
  const filePath = screenshotFileFor(url, options.proofId);
  mkdirSync(getEvidenceScreenshotsDir(), { recursive: true });
  evictOldEvidenceScreenshots(getEvidenceScreenshotsDir());
  rmSync(filePath, { force: true });
  const profileDir = join(getEvidenceScreenshotWorkDir(), `profile-${createHash('sha1').update(`${url}|${Date.now()}`).digest('hex').slice(0, 10)}`);
  mkdirSync(profileDir, { recursive: true });

  // Route ALL of Chrome's traffic through a local egress-filtering proxy so EVERY outbound request/CONNECT
  // (redirects, subresources, IP literals under any host — not just the pinned target) is validated. The
  // single --host-resolver-rules pin is not a session-wide egress boundary; the proxy is. (Synchronous
  // arg-building follows; the proxy is torn down in the finally below.)
  const egressProxy = await startEvidenceEgressProxy();

  const args = [
    '--headless=new',
    // GPU deliberately NOT disabled — see headless-chrome-gpu.ts. The flag does
    // not pick a slower renderer, it removes WebGL2 entirely.
    ...headlessGpuFlags().flags,
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-extensions',
    '--disable-sync',
    '--hide-scrollbars',
    '--mute-audio',
    '--disable-background-networking',
    // DNS-rebinding defense: Chrome connects to the pre-validated IP, never re-resolving the hostname.
    ...hostResolverArgs,
    // Egress boundary: force every request/CONNECT through the local validating proxy. --proxy-bypass-list
    // with <-loopback> removes Chrome's implicit loopback bypass so even IP-literal/localhost targets are
    // routed through (and therefore validated by) the proxy rather than dialed directly.
    `--proxy-server=127.0.0.1:${egressProxy.port}`,
    '--proxy-bypass-list=<-loopback>',
    `--user-data-dir=${profileDir}`,
    `--window-size=${width},${height}`,
    // Chrome-side page deadline: a heavy page that hasn't finished loading is screenshotted AS
    // RENDERED when this expires, instead of the whole capture dying with nothing. A partial real
    // page in the evidence box beats a text fallback every time. Headroom is ~15s because on the
    // 8GB host RASTERIZING a large page after the deadline takes ~10s itself — a 5s headroom left
    // the shot mid-write when the process timeout fired.
    `--timeout=${Math.max(3000, effectiveTimeoutMs - 15_000)}`,
    `--screenshot=${filePath}`,
    '--dump-dom',
    targetUrl,
  ];

  try {
    const result = await runBrowserCapture(browserPath, args, effectiveTimeoutMs, filePath);
    const processFailureReason = classifyEvidenceScreenshotProcessFailure(result.timedOut, result.code, result.stderr);
    const captured = capturedPngStats(filePath, maxFileSizeBytes);
    if (captured && 'size' in captured && (result.code === 0 || result.timedOut || processFailureReason === 'unknown')) {
      const pageFailure = capturedPageFailure(result.stdout);
      if (pageFailure) return failedMetadata(pageFailure);
      return capturedMetadata({ filePath, browserPath, size: captured.size });
    }
    if (captured && 'reason' in captured) {
      return failedMetadata(captured.reason);
    }
    return failedMetadata(processFailureReason);
  } finally {
    try {
      egressProxy.close();
    } catch {
      // Non-fatal: the proxy binds only to loopback and dies with the process anyway.
    }
    try {
      rmSync(profileDir || tmpdir(), { recursive: true, force: true });
    } catch {
      // Non-fatal cleanup failure; the capture result remains governed by file metadata above.
    }
  }
}

export function attachEvidenceScreenshotMetadata(sample: string, metadata: EvidenceScreenshotMetadata): string {
  const base = (() => {
    try {
      const parsed = JSON.parse(sample || '{}') as Record<string, unknown>;
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : { contentSummary: sample };
    } catch {
      return { contentSummary: sample };
    }
  })();
  return JSON.stringify({
    ...base,
    ...metadata,
  });
}
