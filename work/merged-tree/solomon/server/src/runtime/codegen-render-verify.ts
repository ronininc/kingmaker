// CODEGEN RENDER VERIFICATION — a generated page is loaded in a real Chromium, not
// just fetched over node:http.
//
// The static-site archetype's older proof was a smoke fetch: the HTML, CSS, JS and SVG
// answered 200. That says nothing about whether the page RENDERS: a script that throws
// on load, a stylesheet that 404s from a model-renamed path, or a body that paints
// nothing all pass a fetch. This module opens the generated pages in headless Chromium
// — every one of them up to a render cap (DEFAULT_RENDER_MAX_PAGES, index.html first);
// discovery still counts every page, and any beyond the cap (or in a directory too deep
// to walk) is named in the detail as NOT rendered, never silently dropped — and fails
// a page on
//   • console errors and uncaught page errors,
//   • failed requests (same-origin 4xx/5xx or network failures) — and any attempt to
//     reach OFF the preview origin, which is blocked (a generated site must be
//     self-contained) and counted. The one exception is an image from a remote origin
//     the artifact's OWN Content-Security-Policy names explicitly in img-src (a
//     reconstruction's real logo host): that request is still never fetched — a
//     transparent stand-in is served in-process, so nothing leaves the box — and it is
//     recorded as "not fetched by design", not as a failure. Its real appearance is
//     therefore unverified, and the detail says so. Wildcards and scheme-only sources
//     (`*`, `https:`) declare nothing; a non-image request to a declared origin, or an
//     image from any other origin, still fails the page,
//   • a blank body (no text and no visible image/svg/canvas/video),
// and records a sha256 of each page's screenshot as render evidence.
//
// Chromium goes through launchWithSlot (browser-instance-mutex → the shared 8GB heavy
// admission ledger). Playwright's own pinned build is tried first; when that exact
// build is not installed, an installed Chromium is discovered (PLAYWRIGHT_BROWSERS_PATH,
// the Playwright caches, system paths) and the detail says which one ran. When no
// Chromium exists at all the check is SKIPPED honestly — ChromiumUnavailableError —
// never reported as a pass.

import { createHash } from 'node:crypto';
import { existsSync, lstatSync, readdirSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, relative } from 'node:path';
import { launchWithSlot } from './browser-instance-mutex.js';

export class ChromiumUnavailableError extends Error {
  constructor(reason: string) {
    super(reason);
    this.name = 'ChromiumUnavailableError';
  }
}

export interface ChromiumLaunchInfo {
  /** 'PLAYWRIGHT_PINNED' = Playwright's own build; otherwise the resolved executable. */
  source: 'PLAYWRIGHT_PINNED' | 'ENV_OVERRIDE' | 'DISCOVERED';
  executablePath: string | null;
  version: string | null;
}

const MISSING_EXECUTABLE = /Executable doesn't exist|executable doesn't exist|Please run the following command to download new browsers|ENOENT|browserType\.launch: Failed to launch.*(?:not found|no such file)/i;

/** Installed Chromium executables, best first (headless shells before full builds, newest revision first). Pure over the filesystem. */
export function discoverChromiumExecutables(env: NodeJS.ProcessEnv = process.env): string[] {
  const roots = [
    String(env.PLAYWRIGHT_BROWSERS_PATH ?? '').trim(),
    '/opt/pw-browsers',
    join(homedir(), '.cache', 'ms-playwright'),
    join(homedir(), 'Library', 'Caches', 'ms-playwright'),
  ].filter((root, index, all) => root && root !== '0' && all.indexOf(root) === index);
  const found: Array<{ path: string; rank: number; revision: number }> = [];
  const shellBins = ['chrome-linux/headless_shell', 'chrome-headless-shell-linux64/chrome-headless-shell', 'chrome-headless-shell-mac-arm64/chrome-headless-shell', 'chrome-headless-shell-mac-x64/chrome-headless-shell'];
  const fullBins = ['chrome-linux/chrome', 'chrome-linux64/chrome', 'chrome-mac/Chromium.app/Contents/MacOS/Chromium', 'chrome-mac-arm64/Chromium.app/Contents/MacOS/Chromium', 'chrome-mac/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing', 'chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing'];
  for (const root of roots) {
    let entries: string[] = [];
    try { entries = readdirSync(root); } catch { continue; }
    for (const name of entries) {
      const match = /^(chromium_headless_shell|chromium)-(\d+)$/.exec(name);
      if (!match) continue;
      const shell = match[1] === 'chromium_headless_shell';
      for (const bin of shell ? shellBins : fullBins) {
        const path = join(root, name, bin);
        if (existsSync(path)) found.push({ path, rank: shell ? 0 : 1, revision: Number(match[2]) });
      }
    }
  }
  found.sort((a, b) => (a.rank - b.rank) || (b.revision - a.revision));
  const system = ['/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/google-chrome', '/Applications/Chromium.app/Contents/MacOS/Chromium', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome']
    .filter((path) => existsSync(path));
  return [...new Set([...found.map((entry) => entry.path), ...system])];
}

/**
 * Launch a headless Chromium for verification under the browser admission door.
 * Throws ChromiumUnavailableError when no Chromium is installed (the caller SKIPS);
 * any other launch failure propagates (the caller FAILS the check).
 */
export async function launchVerificationChromium(opts: { owner?: string; env?: NodeJS.ProcessEnv; args?: string[] } = {}): Promise<{ browser: any; launch: ChromiumLaunchInfo }> {
  const env = opts.env ?? process.env;
  let playwright: any;
  try {
    playwright = await import('playwright');
  } catch (error) {
    throw new ChromiumUnavailableError(`Playwright is not installed (${error instanceof Error ? error.message : String(error)})`);
  }
  const args = opts.args ?? ['--disable-gpu', '--disable-background-networking'];
  const override = String(env.SOLOMON_CHROMIUM_EXECUTABLE ?? env.PLAYWRIGHT_CHROMIUM_BIN ?? '').trim();
  let launch: ChromiumLaunchInfo = { source: 'PLAYWRIGHT_PINNED', executablePath: null, version: null };
  const browser = await launchWithSlot<any>(async () => {
    if (override) {
      if (!existsSync(override)) throw new ChromiumUnavailableError(`SOLOMON_CHROMIUM_EXECUTABLE points at ${override}, which does not exist`);
      launch = { source: 'ENV_OVERRIDE', executablePath: override, version: null };
      return playwright.chromium.launch({ headless: true, executablePath: override, args });
    }
    try {
      return await playwright.chromium.launch({ headless: true, args });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (!MISSING_EXECUTABLE.test(message)) throw error;
      // Playwright's pinned build is not installed here; try what IS installed.
      const candidates = discoverChromiumExecutables(env);
      let lastError: unknown = null;
      for (const executablePath of candidates) {
        try {
          const opened = await playwright.chromium.launch({ headless: true, executablePath, args });
          launch = { source: 'DISCOVERED', executablePath, version: null };
          return opened;
        } catch (fallbackError) {
          lastError = fallbackError;
        }
      }
      if (!candidates.length) throw new ChromiumUnavailableError(`no Chromium is installed (Playwright's pinned build is missing and none was found under PLAYWRIGHT_BROWSERS_PATH, the Playwright caches or system paths)`);
      throw lastError instanceof Error ? lastError : new Error(String(lastError));
    }
  }, { owner: opts.owner ?? 'codegen-render-verify' });
  try { launch.version = typeof browser.version === 'function' ? String(browser.version()) : null; } catch { launch.version = null; }
  return { browser, launch };
}

/** How many pages one render check loads (each is a fresh Chromium context + screenshot). */
export const DEFAULT_RENDER_MAX_PAGES = 12;
/** How deep discovery walks. A deeper directory is not searched — and is disclosed, not ignored. */
export const DEFAULT_DISCOVERY_MAX_DEPTH = 8;
/** Hard bound on pages discovery records (a pathological tree cannot balloon the walk). */
const DISCOVERY_MAX_PAGES = 2_000;

export interface GeneratedPageDiscovery {
  /** The pages to render: index.html first, then the rest in path order, at most `maxPages`. */
  pages: string[];
  /** Every generated page discovery found (rendered or not). */
  found: number;
  /** Found pages beyond the render cap — NOT rendered. */
  notRendered: string[];
  /** Directories deeper than the walk goes — any page inside them is unknown, and was NOT rendered. */
  unexplored: string[];
  /** True when discovery itself stopped at its hard page bound (more pages may exist). */
  discoveryTruncated: boolean;
  maxPages: number;
}

function isSymlink(path: string): boolean {
  try { return lstatSync(path).isSymbolicLink(); } catch { return true; }
}

/** Every generated HTML page under `rootPath`, excluding tooling and the fetched original — with what the render cap leaves out. */
export function discoverGeneratedPages(rootPath: string, opts: { maxPages?: number; maxDepth?: number } = {}): GeneratedPageDiscovery {
  const maxPages = Math.max(1, Math.floor(opts.maxPages ?? DEFAULT_RENDER_MAX_PAGES));
  const maxDepth = Math.max(0, Math.floor(opts.maxDepth ?? DEFAULT_DISCOVERY_MAX_DEPTH));
  const found: string[] = [];
  const unexplored: string[] = [];
  let discoveryTruncated = false;
  const skip = new Set(['node_modules', 'tools', 'deploy', '.git', '.solomon']);
  const visit = (directory: string, depth: number): void => {
    let entries: string[] = [];
    try { entries = readdirSync(directory).sort(); } catch { return; }
    for (const name of entries) {
      if (found.length >= DISCOVERY_MAX_PAGES) { discoveryTruncated = true; return; }
      const absolute = join(directory, name);
      let stat;
      try { stat = statSync(absolute); } catch { continue; }
      if (stat.isDirectory()) {
        // A symlinked directory is not part of the generated tree (and could point anywhere on the host).
        if (skip.has(name) || name.startsWith('.') || isSymlink(absolute)) continue;
        if (depth + 1 > maxDepth) { unexplored.push(relative(rootPath, absolute).split('\\').join('/')); continue; }
        visit(absolute, depth + 1);
        continue;
      }
      // `_original.html` is the fetched third-party source shown in a sandboxed iframe, not a generated page.
      if (/\.html?$/i.test(name) && name !== '_original.html') found.push(relative(rootPath, absolute).split('\\').join('/'));
    }
  };
  visit(rootPath, 0);
  // index.html first: it is the page the operator opens.
  const ordered = found.sort((a, b) => (a === 'index.html' ? -1 : b === 'index.html' ? 1 : a.localeCompare(b)));
  return { pages: ordered.slice(0, maxPages), found: ordered.length, notRendered: ordered.slice(maxPages), unexplored, discoveryTruncated, maxPages };
}

/** The pages a render check loads (capped). Use discoverGeneratedPages to learn what the cap left out. */
export function listGeneratedPages(rootPath: string, maxPages = DEFAULT_RENDER_MAX_PAGES): string[] {
  return discoverGeneratedPages(rootPath, { maxPages }).pages;
}

/** One line on what a render check did NOT cover, or '' when it covered every generated page. */
export function describeUnrenderedPages(discovery: Pick<GeneratedPageDiscovery, 'notRendered' | 'unexplored' | 'discoveryTruncated' | 'maxPages'>): string {
  const parts: string[] = [];
  if (discovery.notRendered.length) {
    parts.push(`${discovery.notRendered.length} page(s) beyond the ${discovery.maxPages}-page render cap were NOT rendered (${discovery.notRendered.slice(0, 6).join(', ')}${discovery.notRendered.length > 6 ? ', …' : ''})`);
  }
  if (discovery.unexplored.length) {
    parts.push(`${discovery.unexplored.length} director${discovery.unexplored.length === 1 ? 'y was' : 'ies were'} too deep to search, so any page inside was NOT rendered (${discovery.unexplored.slice(0, 4).join(', ')}${discovery.unexplored.length > 4 ? ', …' : ''})`);
  }
  if (discovery.discoveryTruncated) parts.push('page discovery stopped at its hard bound, so more pages may exist that were NOT rendered');
  return parts.join('; ');
}

/** What the page painted: text length, visible media, visible elements. Runs in the page. */
const PAINT_PROBE = `(() => {
  const body = document.body;
  if (!body) return { text: 0, media: 0, elements: 0 };
  const visible = (element) => {
    const rect = element.getBoundingClientRect();
    const style = getComputedStyle(element);
    return rect.width > 0 && rect.height > 0 && style.visibility !== 'hidden' && style.display !== 'none' && Number(style.opacity) > 0;
  };
  const all = Array.from(body.querySelectorAll('*'));
  return {
    text: (body.innerText || '').trim().length,
    media: all.filter((element) => /^(?:img|svg|canvas|video|picture)$/i.test(element.tagName) && visible(element)).length,
    elements: all.filter(visible).length,
  };
})()`;

/**
 * The explicit remote http(s) origins a Content-Security-Policy's img-src declares.
 * Only a full scheme://host[:port] source counts: 'self', data:, scheme-only sources
 * (`https:`), `*` and wildcard hosts (`*.cdn.example`) declare no specific origin.
 */
export function declaredImageOriginsFromCsp(csp: string | null | undefined): string[] {
  const directive = String(csp ?? '').split(';').map((part) => part.trim().split(/\s+/)).find((tokens) => tokens[0]?.toLowerCase() === 'img-src');
  if (!directive) return [];
  const origins: string[] = [];
  for (const token of directive.slice(1)) {
    if (token.includes('*') || token.startsWith("'") || !/^https?:\/\/[^/]/i.test(token)) continue;
    try {
      const url = new URL(token);
      if (!/^https?:$/.test(url.protocol) || url.username || url.password) continue;
      if (!origins.includes(url.origin)) origins.push(url.origin);
    } catch { /* not a source expression we understand: declares nothing */ }
  }
  return origins;
}

/** A 1×1 transparent PNG: the in-process stand-in for a declared remote image (never fetched). */
const TRANSPARENT_PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');

async function pageImageOrigins(url: string): Promise<string[]> {
  try {
    const response = await fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(5_000) });
    const csp = response.headers.get('content-security-policy');
    await response.arrayBuffer().catch(() => undefined);
    return declaredImageOriginsFromCsp(csp);
  } catch {
    return []; // unknown ⇒ nothing is declared ⇒ every off-origin request still fails
  }
}

export interface PageRenderResult {
  page: string;
  ok: boolean;
  status: number | null;
  consoleErrors: string[];
  pageErrors: string[];
  failedRequests: string[];
  blockedExternal: string[];
  /** Images from a remote origin the page's own CSP img-src declares: stood in, NOT fetched, not a failure. */
  declaredRemoteNotFetched: string[];
  bodyTextLength: number;
  visibleMedia: number;
  visibleElements: number;
  screenshotSha256: string | null;
  screenshotBytes: number;
  problems: string[];
}

export interface RenderVerification {
  ok: boolean;
  pages: PageRenderResult[];
  detail: string;
  /** What the check did NOT render ('' when it rendered every generated page it was told about). */
  unrendered: string;
}

/**
 * Load each page from `baseUrl` in its own isolated context and judge the render.
 * Off-origin requests are aborted and counted (except an image from a remote origin the
 * page's own CSP img-src declares: stood in, never fetched, recorded as not fetched);
 * service workers and downloads are off.
 */
export async function verifyRenderedPages(input: {
  browser: any;
  baseUrl: string;
  pages: string[];
  viewport?: { width: number; height: number };
  timeoutMs?: number;
  launch?: ChromiumLaunchInfo;
  /** What discovery found beyond `pages`. Without it the detail cannot claim `pages` is every generated page, so it does not. */
  discovery?: Pick<GeneratedPageDiscovery, 'found' | 'notRendered' | 'unexplored' | 'discoveryTruncated' | 'maxPages'>;
}): Promise<RenderVerification> {
  const origin = new URL(input.baseUrl).origin;
  const results: PageRenderResult[] = [];
  for (const page of input.pages) {
    const result: PageRenderResult = {
      page, ok: false, status: null, consoleErrors: [], pageErrors: [], failedRequests: [], blockedExternal: [], declaredRemoteNotFetched: [],
      bodyTextLength: 0, visibleMedia: 0, visibleElements: 0, screenshotSha256: null, screenshotBytes: 0, problems: [],
    };
    // What this page's own CSP declares as remote image origins (read from the preview server, loopback).
    const declaredImages = new Set((await pageImageOrigins(`${origin}/${page}`)).filter((declared) => declared !== origin));
    const context = await input.browser.newContext({ viewport: input.viewport ?? { width: 1280, height: 800 }, acceptDownloads: false, serviceWorkers: 'block' });
    try {
      await context.route('**/*', (route: any) => {
        const request = route.request();
        const url = request.url();
        let requestOrigin = '';
        try { requestOrigin = new URL(url).origin; } catch { /* data:, about: */ }
        if (requestOrigin === origin || /^(?:data|blob|about):/i.test(url)) return route.continue();
        if (declaredImages.has(requestOrigin) && request.resourceType() === 'image') {
          // Declared by the artifact, but still never fetched: stood in, in-process.
          if (result.declaredRemoteNotFetched.length < 20) result.declaredRemoteNotFetched.push(url.slice(0, 200));
          return route.fulfill({ status: 200, contentType: 'image/png', body: TRANSPARENT_PNG, headers: { 'access-control-allow-origin': '*', 'cache-control': 'no-store' } });
        }
        if (result.blockedExternal.length < 20) result.blockedExternal.push(url.slice(0, 200));
        return route.abort('blockedbyclient');
      });
      const tab = await context.newPage();
      tab.on('console', (message: any) => {
        if (message.type() === 'error' && result.consoleErrors.length < 20) result.consoleErrors.push(String(message.text()).slice(0, 300));
      });
      tab.on('pageerror', (error: any) => {
        if (result.pageErrors.length < 20) result.pageErrors.push(String(error?.message ?? error).slice(0, 300));
      });
      // One entry per failing URL: a 4xx/5xx stylesheet also surfaces as an aborted request.
      const httpFailed = new Set<string>();
      tab.on('requestfailed', (request: any) => {
        const url = String(request.url());
        if (result.blockedExternal.includes(url.slice(0, 200)) || httpFailed.has(url)) return; // already counted
        if (result.failedRequests.length < 20) result.failedRequests.push(`${url.slice(0, 200)} (${request.failure()?.errorText ?? 'failed'})`);
      });
      tab.on('response', (response: any) => {
        if (response.status() < 400) return;
        httpFailed.add(String(response.url()));
        if (result.failedRequests.length < 20) result.failedRequests.push(`${String(response.url()).slice(0, 200)} (HTTP ${response.status()})`);
      });
      const response = await tab.goto(`${origin}/${page}`, { waitUntil: 'load', timeout: input.timeoutMs ?? 15_000 });
      result.status = response?.status() ?? null;
      await tab.waitForLoadState('networkidle', { timeout: 3_000 }).catch(() => undefined);
      // A string, not a function: the server compiles without the DOM lib.
      const painted = await tab.evaluate(PAINT_PROBE) as { text: number; media: number; elements: number };
      result.bodyTextLength = painted.text;
      result.visibleMedia = painted.media;
      result.visibleElements = painted.elements;
      const shot: Buffer = await tab.screenshot({ type: 'png', fullPage: false });
      result.screenshotBytes = shot.length;
      result.screenshotSha256 = createHash('sha256').update(shot).digest('hex');
    } catch (error) {
      result.problems.push(`the page did not load: ${error instanceof Error ? error.message.split('\n')[0] : String(error)}`.slice(0, 300));
    } finally {
      await context.close().catch(() => undefined);
    }
    if (result.status !== null && (result.status < 200 || result.status >= 400)) result.problems.push(`HTTP ${result.status}`);
    if (result.consoleErrors.length) result.problems.push(`${result.consoleErrors.length} console error(s): ${result.consoleErrors.slice(0, 3).join(' | ')}`);
    if (result.pageErrors.length) result.problems.push(`${result.pageErrors.length} uncaught page error(s): ${result.pageErrors.slice(0, 3).join(' | ')}`);
    if (result.failedRequests.length) result.problems.push(`${result.failedRequests.length} failed request(s): ${result.failedRequests.slice(0, 3).join(' | ')}`);
    if (result.blockedExternal.length) result.problems.push(`${result.blockedExternal.length} off-origin request(s) blocked (a generated site must be self-contained): ${result.blockedExternal.slice(0, 3).join(' | ')}`);
    if (result.screenshotSha256 && result.bodyTextLength === 0 && result.visibleMedia === 0) result.problems.push('blank body: no text and no visible image/svg/canvas/video');
    result.ok = result.problems.length === 0 && result.screenshotSha256 !== null;
    results.push(result);
  }
  const ok = results.length > 0 && results.every((result) => result.ok);
  const browserNote = input.launch
    ? `${input.launch.source === 'PLAYWRIGHT_PINNED' ? 'Playwright\'s pinned Chromium' : `Chromium at ${input.launch.executablePath} (${input.launch.source === 'DISCOVERED' ? 'discovered: Playwright\'s pinned build is not installed' : 'operator override'})`}${input.launch.version ? ` v${input.launch.version}` : ''}`
    : 'headless Chromium';
  const notFetched = (result: PageRenderResult): string => result.declaredRemoteNotFetched.length
    ? `; ${result.declaredRemoteNotFetched.length} remote image(s) its own CSP img-src declares were not fetched by design (stood in in-process, zero egress; their real appearance is unverified): ${result.declaredRemoteNotFetched.slice(0, 3).join(' | ')}`
    : '';
  const perPage = results.map((result) => result.ok
    ? `${result.page} rendered (${result.bodyTextLength} chars text, ${result.visibleElements} visible elements, screenshot sha256:${result.screenshotSha256!.slice(0, 16)}${notFetched(result)})`
    : `${result.page} FAILED: ${result.problems.join('; ')}${notFetched(result)}`);
  // Coverage LEADS the detail (callers bound its length): what was rendered, of how many found.
  const unrendered = input.discovery ? describeUnrenderedPages(input.discovery) : '';
  const coverage = !input.discovery
    ? `${results.length} page(s)`
    : unrendered
      ? `${results.length} of ${input.discovery.found} generated page(s) — ${unrendered} —`
      : `${results.length} page(s) (every generated page)`;
  return {
    ok,
    pages: results,
    unrendered,
    detail: results.length === 0
      ? `No generated HTML page was found to render.${unrendered ? ` ${unrendered}.` : ''}`
      : `${ok ? 'Rendered' : 'Render check failed for'} ${coverage} in ${browserNote} with zero-tolerance for console errors, failed or off-origin requests and blank bodies: ${perPage.join('; ')}.`,
  };
}
