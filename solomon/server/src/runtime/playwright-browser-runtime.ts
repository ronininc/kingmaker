import { createHash } from 'node:crypto';
import { launchWithSlot } from './browser-instance-mutex.js';
import { promises as dns } from 'node:dns';
import { existsSync, mkdirSync } from 'node:fs';
import { basename, join } from 'node:path';
import { createRequire } from 'node:module';
import { classifyEvidenceScreenshotUrlSafety, isPrivateResolvedAddress, startEvidenceEgressProxy } from './evidence-screenshot-capture.js';
import { getEvidenceScreenshotsDir } from '../utils/runtime-paths.js';
import { appendLedger } from '../storage/ledger.js';
import { withEvidenceSpan } from './evidence-telemetry.js';
import { runAxeOnObservedPage } from './website-quality-runtime.js';

export interface BrowserObservationAuditReceipt {
  action: 'browser.observe';
  recordType: 'ACTION';
  ledgerRecordId: string;
  ledgerHash: string;
  tenantId: string;
  userId: string;
}

function describeUrlForAudit(raw: unknown): { origin: string | null; sha256: string | null } {
  if (typeof raw !== 'string' || raw.length === 0) return { origin: null, sha256: null };
  const sha256 = createHash('sha256').update(raw).digest('hex');
  try {
    return { origin: new URL(raw).origin, sha256 };
  } catch {
    return { origin: null, sha256 };
  }
}

function recordBrowserObservationAudit(input: {
  tenantId: string;
  userId: string;
  requestedUrl: unknown;
  response: Record<string, unknown>;
}): BrowserObservationAuditReceipt {
  const record = appendLedger({
    tenantId: input.tenantId,
    userId: input.userId,
    requestPayload: {
      action: 'browser.observe',
      requestedUrl: describeUrlForAudit(input.requestedUrl),
      operatorApproved: true,
      writesEnabled: false,
    },
    responsePayload: input.response,
    recordType: 'ACTION',
  });
  return {
    action: 'browser.observe',
    recordType: 'ACTION',
    ledgerRecordId: record.id,
    ledgerHash: record.hash,
    tenantId: input.tenantId,
    userId: input.userId,
  };
}

/**
 * Load Playwright ONLY when a browser observation is actually requested.
 *
 * This was a static `import { chromium } from 'playwright'`, which killed the packaged backend on
 * startup. Playwright cannot be bundled: playwright-core `require`s its own package.json at load
 * time, and that file does not exist inside the esbuild output — so the packaged server crashed
 * with MODULE_NOT_FOUND before serving a single request. The app window opened onto a dead backend.
 *
 * A static import also meant a dependency used by ONE optional feature was a hard startup
 * requirement for the entire runtime. Loading it lazily means a Solomon install without the managed
 * browser runtime boots normally and only fails — truthfully, and only for browser observation —
 * at the point someone asks for a page to be observed.
 */
async function loadChromium(): Promise<{ launch: (opts: Record<string, unknown>) => Promise<any> }> {
  const mod = await import('playwright');
  const chromium = (mod as { chromium?: unknown }).chromium;
  if (!chromium) throw new Error('BROWSER_RUNTIME_UNAVAILABLE');
  return chromium as { launch: (opts: Record<string, unknown>) => Promise<any> };
}

export function playwrightBrowserStatus() {
  const browserRoot = String(process.env.PLAYWRIGHT_BROWSERS_PATH ?? '').trim();
  let executableAvailable = false;
  // Playwright normally installs into its platform cache. An unset override is not a missing browser.
  // Keep this lazy and fail-soft so packaged installs without Playwright can still start.
  if (!browserRoot || existsSync(browserRoot)) {
    try {
      const chromium = createRequire(import.meta.url)('playwright').chromium;
      executableAvailable = existsSync(chromium.executablePath());
    } catch { /* optional runtime is absent */ }
  }
  return {
    state: executableAvailable ? 'AVAILABLE' : 'CONFIG_HOLD',
    engine: 'Playwright Chromium',
    browserRoot: browserRoot ? basename(browserRoot) : null,
    structuredObservation: true,
    persistentProfile: false,
    writesEnabled: false,
    reason: executableAvailable ? 'Managed isolated Chromium runtime is available.' : 'Managed Playwright browser runtime is not installed.',
  };
}

async function assertPublicHttpUrl(raw: unknown): Promise<URL> {
  const safety = classifyEvidenceScreenshotUrlSafety(raw);
  if (!safety.safe) throw new Error(`BROWSER_TARGET_${String(safety.reason ?? 'BLOCKED').toUpperCase().replace(/\s+/g, '_')}`);
  const parsed = new URL(String(raw));
  const addresses = await dns.lookup(parsed.hostname, { all: true, verbatim: true });
  if (!addresses.length || addresses.some((entry) => isPrivateResolvedAddress(entry.address, entry.family))) throw new Error('BROWSER_TARGET_RESOLVED_PRIVATE');
  return parsed;
}

async function observePublicPageInternal(input: { url: unknown; tenantId: string; userId: string; timeoutMs?: unknown }, telemetry: { traceId:string|null; spanId:string|null; state:string }) {
  const status = playwrightBrowserStatus();
  if (status.state !== 'AVAILABLE') {
    const unavailable = { ok: false, ...status };
    return {
      ...unavailable,
      auditReceipt: recordBrowserObservationAudit({
        tenantId: input.tenantId,
        userId: input.userId,
        requestedUrl: input.url,
        response: { state: status.state, observed: false, reason: status.reason },
      }),
    };
  }
  const url = await assertPublicHttpUrl(input.url);
  const timeoutMs = Math.max(2_000, Math.min(Number(input.timeoutMs) || 12_000, 20_000));
  const chromium = await loadChromium();
  // Validate every network destination, including redirects and subresources. A check after
  // navigation is too late to prevent a hostile public page from reaching a private service.
  const proxy = await startEvidenceEgressProxy();
  let browser: any;
  try {
    browser = await launchWithSlot(() => chromium.launch({ headless: true,
      proxy: { server: `http://127.0.0.1:${proxy.port}` }, args: ['--proxy-bypass-list=<-loopback>'],
    }));
    const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, acceptDownloads: false, serviceWorkers: 'block' });
    await context.route('**/*', (route: any) => ['GET', 'HEAD'].includes(route.request().method()) ? route.continue() : route.abort());
    if (context.routeWebSocket) await context.routeWebSocket('**/*', (socket: any) => socket.close());
    const page = await context.newPage();
    await page.goto(url.toString(), { waitUntil: 'domcontentloaded', timeout: timeoutMs });
    const finalUrl = new URL(page.url());
    await assertPublicHttpUrl(finalUrl.toString());
    const title = (await page.title()).slice(0, 300);
    const text = (await page.locator('body').innerText({ timeout: 3000 }).catch(() => '')).replace(/\s+/g, ' ').trim().slice(0, 24_000);
    const accessibility = await runAxeOnObservedPage(page);
    // Structurally typed rather than `Element`: the lazy `import('playwright')` returns `any` so
    // these callbacks no longer inherit Playwright's types, and the server tsconfig has no DOM lib.
    // Only the two members actually used are declared — the callback body runs in the page.
    type LinkNode = { textContent: string | null; getAttribute(name: string): string | null };
    const links = await page.locator('a[href]').evaluateAll((nodes: LinkNode[]) => nodes.slice(0, 80).map((node: LinkNode) => ({
      label: (node.textContent ?? '').replace(/\s+/g, ' ').trim().slice(0, 160),
      href: String(node.getAttribute('href') ?? ''),
    })).filter((entry: { href: string }) => entry.href));
    const hash = createHash('sha256').update(`${input.tenantId}|${finalUrl}|${Date.now()}`).digest('hex').slice(0, 20);
    const dir = getEvidenceScreenshotsDir(); mkdirSync(dir, { recursive: true });
    const screenshotPath = join(dir, `playwright-${hash}.png`);
    await page.screenshot({ path: screenshotPath, fullPage: true, animations: 'disabled' });
    await context.close();
    const observation = {
      ok: true, state: 'OBSERVED', engine: 'Playwright Chromium', requestedUrl: url.toString(), finalUrl: finalUrl.toString(),
      title, text, links, screenshotPath, previewUrl: `/evidence-screenshots/${encodeURIComponent(basename(screenshotPath))}`,
      observedAt: new Date().toISOString(), persistentProfile: false, writesPerformed: false, accessibility, telemetry,
    };
    return {
      ...observation,
      auditReceipt: recordBrowserObservationAudit({
        tenantId: input.tenantId,
        userId: input.userId,
        requestedUrl: url.toString(),
        response: {
          state: observation.state,
          observed: true,
          finalUrl: describeUrlForAudit(observation.finalUrl),
          observedAt: observation.observedAt,
          writesPerformed: observation.writesPerformed,
        },
      }),
    };
  } finally {
    try { if (browser) await browser.close(); } finally { proxy.close(); }
  }
}

export async function observePublicPage(input: { url: unknown; tenantId: string; userId: string; timeoutMs?: unknown }) {
  return withEvidenceSpan({tenantId:input.tenantId,name:'browser.observe_public_page',engine:'evidence',attributes:{'browser.operation':'observe','website.url_hash':createHash('sha256').update(String(input.url??'')).digest('hex')}},
    (telemetry)=>observePublicPageInternal(input,telemetry));
}
