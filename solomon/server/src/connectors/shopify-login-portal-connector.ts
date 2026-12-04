import { createHash } from 'node:crypto';
import { launchWithSlot } from '../runtime/browser-instance-mutex.js';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { getDataRoot } from '../utils/runtime-paths.js';
import { playwrightBrowserStatus } from '../runtime/playwright-browser-runtime.js';

/**
 * Governed Shopify WRITE lane via a LOGIN-PORTAL / browser session.
 *
 * Operator requirement: the PRIMARY Shopify write mechanism is a governed browser
 * session with full admin write access. The operator logs into THEIR OWN Shopify
 * admin ONCE through a governed headed browser, Solomon persists that authenticated
 * browser profile, and thereafter DRIVES the admin UI to draft the product. The
 * Admin GraphQL adapter (adapters/shopify-live-adapter.ts) is kept only as an
 * OPTIONAL fallback for when a sealed API token happens to exist.
 *
 * Doctrine held here:
 *  - Solomon NEVER types the operator's password. The operator signs in themselves
 *    inside the headed portal; Solomon only waits until the browser reaches an
 *    authenticated admin URL, then persists the profile.
 *  - Every consequential write is gated UPSTREAM by propose -> operator login/consent
 *    + operatorConfirmed -> execute (see the route). This module never self-approves.
 *  - The write FAILS CLOSED. A draft is claimed only when the browser lands on a real
 *    product admin URL exposing the new numeric product id — never on a status flag.
 *  - The new-product admin defaults to ACTIVE, so the status is explicitly set to
 *    Draft BEFORE saving; if that control cannot be confirmed, the save is aborted
 *    rather than risk an unintended live publish.
 *
 * This lane cannot run without the managed Playwright runtime (PLAYWRIGHT_BROWSERS_PATH)
 * and a real operator login; in both of those cases it returns an honest
 * SESSION_REQUIRED / BROWSER_UNAVAILABLE result and no write is performed.
 */

const SESSION_TTL_MS = 12 * 60 * 60 * 1000;
const DEFAULT_LOGIN_WAIT_MS = 180_000;

export type LoginPortalSessionStatus = 'LIVE' | 'NONE' | 'EXPIRED' | 'BROWSER_UNAVAILABLE';

export interface LoginPortalSessionState {
  status: LoginPortalSessionStatus;
  tenantId: string;
  domain: string | null;
  profileReady: boolean;
  verifiedAt: string | null;
  expiresAt: string | null;
  reason: string;
}

export interface ShopifyLoginPortalDraft {
  title: string;
  descriptionHtml?: string;
  vendor?: string;
  productType?: string;
  /** Decimal major-unit string, e.g. "19.99". */
  priceMajor: string;
}

export type LoginPortalWriteStatus =
  | 'EXECUTED'
  | 'SESSION_REQUIRED'
  | 'BROWSER_UNAVAILABLE'
  | 'WRITE_FAILED';

export interface LoginPortalWriteResult {
  ok: boolean;
  status: LoginPortalWriteStatus;
  productId: string | null;
  productAdminUrl: string | null;
  domain: string | null;
  externalActionTaken: boolean;
  reason: string;
}

interface SessionDescriptor {
  domain: string;
  verifiedAt: string;
  expiresAt: string;
}

function sanitizeTenant(tenantId: string): string {
  return createHash('sha256').update(String(tenantId)).digest('hex').slice(0, 24);
}

function portalDir(tenantId: string): string {
  return join(getDataRoot(), 'shopify-login-portal', sanitizeTenant(tenantId));
}
function profileDir(tenantId: string): string {
  return join(portalDir(tenantId), 'chromium-profile');
}
function descriptorPath(tenantId: string): string {
  return join(portalDir(tenantId), 'session.json');
}

function readDescriptor(tenantId: string): SessionDescriptor | null {
  try {
    const parsed = JSON.parse(readFileSync(descriptorPath(tenantId), 'utf8')) as Partial<SessionDescriptor>;
    if (!parsed || typeof parsed.domain !== 'string' || typeof parsed.verifiedAt !== 'string' || typeof parsed.expiresAt !== 'string') return null;
    return { domain: parsed.domain, verifiedAt: parsed.verifiedAt, expiresAt: parsed.expiresAt };
  } catch {
    return null;
  }
}

function writeDescriptor(tenantId: string, descriptor: SessionDescriptor): void {
  mkdirSync(portalDir(tenantId), { recursive: true });
  writeFileSync(descriptorPath(tenantId), JSON.stringify(descriptor, null, 2));
}

function expireDescriptor(tenantId: string): void {
  const current = readDescriptor(tenantId);
  if (!current) return;
  try {
    writeDescriptor(tenantId, { ...current, expiresAt: new Date(0).toISOString() });
  } catch {
    /* best-effort expiry only */
  }
}

/** Read-only session probe. Never launches a browser and never performs a write. */
export function shopifyLoginPortalSessionState(tenantId: string): LoginPortalSessionState {
  const browser = playwrightBrowserStatus();
  const descriptor = readDescriptor(tenantId);
  const profileReady = existsSync(profileDir(tenantId));

  if (!descriptor || !profileReady) {
    return {
      status: browser.state === 'AVAILABLE' ? 'NONE' : 'BROWSER_UNAVAILABLE',
      tenantId,
      domain: descriptor?.domain ?? null,
      profileReady,
      verifiedAt: descriptor?.verifiedAt ?? null,
      expiresAt: descriptor?.expiresAt ?? null,
      reason: browser.state === 'AVAILABLE'
        ? 'No governed Shopify admin login session has been established for this tenant. Open the login portal and sign in once.'
        : `The managed browser runtime is unavailable (${browser.reason}); the login-portal write lane cannot run until it is installed.`,
    };
  }

  if (Date.parse(descriptor.expiresAt) <= Date.now()) {
    return {
      status: 'EXPIRED',
      tenantId,
      domain: descriptor.domain,
      profileReady,
      verifiedAt: descriptor.verifiedAt,
      expiresAt: descriptor.expiresAt,
      reason: 'The governed Shopify admin login session has expired. Re-open the login portal and sign in again.',
    };
  }

  if (browser.state !== 'AVAILABLE') {
    return {
      status: 'BROWSER_UNAVAILABLE',
      tenantId,
      domain: descriptor.domain,
      profileReady,
      verifiedAt: descriptor.verifiedAt,
      expiresAt: descriptor.expiresAt,
      reason: `The managed browser runtime is unavailable (${browser.reason}).`,
    };
  }

  return {
    status: 'LIVE',
    tenantId,
    domain: descriptor.domain,
    profileReady,
    verifiedAt: descriptor.verifiedAt,
    expiresAt: descriptor.expiresAt,
    reason: 'A governed Shopify admin login session is live for this tenant.',
  };
}

/**
 * Lazily load Playwright, mirroring playwright-browser-runtime.ts. A static import
 * would kill the packaged backend on startup (playwright-core requires its own
 * package.json, absent from the esbuild output), so this optional lane loads it only
 * when an actual browser session is requested.
 */
async function loadChromium(): Promise<any> {
  const mod = await import('playwright');
  const chromium = (mod as { chromium?: unknown }).chromium;
  if (!chromium) throw new Error('BROWSER_RUNTIME_UNAVAILABLE');
  return chromium;
}

function isAuthenticatedAdminUrl(rawUrl: string, domain: string): boolean {
  try {
    const url = new URL(rawUrl);
    const host = url.hostname.toLowerCase();
    const path = url.pathname.toLowerCase();
    if (host === 'accounts.shopify.com') return false;
    if (/\/(?:login|auth|store-login|password|lookup)\b/.test(path)) return false;
    const adminHost = host === 'admin.shopify.com' || host === domain.toLowerCase() || host.endsWith('.myshopify.com');
    return adminHost && /\/(?:admin|store)\b/.test(path);
  } catch {
    return false;
  }
}

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Open the governed headed browser so the OPERATOR can sign into their Shopify admin.
 * I never type the password; it waits until the browser reaches an
 * authenticated admin URL and then persists the profile + a bounded session
 * descriptor. Fails closed (no session recorded) if the runtime is unavailable or the
 * operator does not complete sign-in in time.
 */
export async function openShopifyLoginPortal(input: { tenantId: string; domain: string; waitMs?: number }): Promise<LoginPortalSessionState> {
  const browser = playwrightBrowserStatus();
  if (browser.state !== 'AVAILABLE') {
    return {
      status: 'BROWSER_UNAVAILABLE',
      tenantId: input.tenantId,
      domain: input.domain,
      profileReady: existsSync(profileDir(input.tenantId)),
      verifiedAt: null,
      expiresAt: null,
      reason: `The managed browser runtime is unavailable (${browser.reason}). Install the Playwright browser runtime before opening the Shopify login portal.`,
    };
  }

  const waitMs = Math.max(30_000, Math.min(Number(input.waitMs) || DEFAULT_LOGIN_WAIT_MS, 600_000));
  const deadline = Date.now() + waitMs;
  mkdirSync(profileDir(input.tenantId), { recursive: true });
  const chromium = await loadChromium();
  let context: any;
  try {
    context = await launchWithSlot(() => chromium.launchPersistentContext(profileDir(input.tenantId), {
      headless: false,
      viewport: { width: 1280, height: 900 },
      acceptDownloads: false,
    }));
    const page = context.pages()[0] ?? await context.newPage();
    await page.goto(`https://${input.domain}/admin`, { waitUntil: 'domcontentloaded', timeout: 30_000 }).catch(() => undefined);

    let authenticated = false;
    while (Date.now() < deadline) {
      if (isAuthenticatedAdminUrl(page.url(), input.domain)) {
        authenticated = true;
        break;
      }
      await wait(2_000);
    }

    if (!authenticated) {
      return {
        status: 'NONE',
        tenantId: input.tenantId,
        domain: input.domain,
        profileReady: true,
        verifiedAt: null,
        expiresAt: null,
        reason: 'The operator did not complete Shopify admin sign-in within the allotted time. No session was recorded.',
      };
    }

    const now = new Date();
    writeDescriptor(input.tenantId, {
      domain: input.domain,
      verifiedAt: now.toISOString(),
      expiresAt: new Date(now.getTime() + SESSION_TTL_MS).toISOString(),
    });
    return shopifyLoginPortalSessionState(input.tenantId);
  } catch (error) {
    return {
      status: 'BROWSER_UNAVAILABLE',
      tenantId: input.tenantId,
      domain: input.domain,
      profileReady: existsSync(profileDir(input.tenantId)),
      verifiedAt: null,
      expiresAt: null,
      reason: `Could not open the governed Shopify login portal: ${error instanceof Error ? error.message : String(error)}`,
    };
  } finally {
    try {
      if (context) await context.close();
    } catch {
      /* ignore */
    }
  }
}

async function fillFirst(page: any, selectors: string[], value: string): Promise<boolean> {
  for (const selector of selectors) {
    try {
      const locator = page.locator(selector).first();
      await locator.waitFor({ state: 'visible', timeout: 4_000 });
      await locator.fill(value, { timeout: 4_000 });
      return true;
    } catch {
      /* try the next candidate selector */
    }
  }
  return false;
}

/**
 * Explicitly set the new product's status to Draft. Returns false if no status
 * control could be confirmed, so the caller can abort BEFORE saving rather than
 * risk publishing a live product (the new-product admin defaults to Active).
 */
async function setProductStatusDraft(page: any): Promise<boolean> {
  for (const selector of ['select[name="status"]', 'select[aria-label="Status"]', 'select#status']) {
    try {
      const select = page.locator(selector).first();
      await select.waitFor({ state: 'visible', timeout: 3_000 });
      try {
        await select.selectOption({ label: 'Draft' });
      } catch {
        await select.selectOption('draft');
      }
      return true;
    } catch {
      /* try the next candidate */
    }
  }
  try {
    const byLabel = page.getByLabel('Status', { exact: false }).first();
    await byLabel.waitFor({ state: 'visible', timeout: 3_000 });
    await byLabel.selectOption({ label: 'Draft' });
    return true;
  } catch {
    return false;
  }
}

/**
 * Draft a product by driving the operator's live, authenticated Shopify admin
 * session. Fails closed unless the resulting URL proves a product was created.
 */
export async function draftProductViaShopifyLoginPortal(input: { tenantId: string; draft: ShopifyLoginPortalDraft; timeoutMs?: number }): Promise<LoginPortalWriteResult> {
  const state = shopifyLoginPortalSessionState(input.tenantId);
  if (state.status === 'BROWSER_UNAVAILABLE') {
    return { ok: false, status: 'BROWSER_UNAVAILABLE', productId: null, productAdminUrl: null, domain: state.domain, externalActionTaken: false, reason: state.reason };
  }
  if (state.status !== 'LIVE' || !state.domain) {
    return { ok: false, status: 'SESSION_REQUIRED', productId: null, productAdminUrl: null, domain: state.domain, externalActionTaken: false, reason: state.reason };
  }

  const domain = state.domain;
  const timeoutMs = Math.max(10_000, Math.min(Number(input.timeoutMs) || 45_000, 120_000));
  const chromium = await loadChromium();
  let context: any;
  let externalActionTaken = false;
  try {
    context = await launchWithSlot(() => chromium.launchPersistentContext(profileDir(input.tenantId), {
      headless: true,
      viewport: { width: 1280, height: 900 },
      acceptDownloads: false,
    }));
    const page = context.pages()[0] ?? await context.newPage();
    await page.goto(`https://${domain}/admin/products/new`, { waitUntil: 'domcontentloaded', timeout: timeoutMs });

    if (!isAuthenticatedAdminUrl(page.url(), domain)) {
      expireDescriptor(input.tenantId);
      return { ok: false, status: 'SESSION_REQUIRED', productId: null, productAdminUrl: null, domain, externalActionTaken: false, reason: 'The persisted Shopify admin session is no longer authenticated. Re-open the login portal and sign in again.' };
    }

    const titleFilled = await fillFirst(page, [
      'input[name="title"]',
      'input#title',
      'input[aria-label="Title"]',
      'input[placeholder="Short sleeve t-shirt"]',
    ], input.draft.title);
    if (!titleFilled) {
      return { ok: false, status: 'WRITE_FAILED', productId: null, productAdminUrl: null, domain, externalActionTaken: false, reason: 'Could not locate the Shopify product Title field; no product was created.' };
    }

    await fillFirst(page, ['input[name="price"]', 'input[aria-label="Price"]', 'input#price'], input.draft.priceMajor);

    // Draft-only: confirm the status control can be set to Draft BEFORE any save.
    const statusSet = await setProductStatusDraft(page);
    if (!statusSet) {
      return { ok: false, status: 'WRITE_FAILED', productId: null, productAdminUrl: null, domain, externalActionTaken: false, reason: 'Could not confirm the Shopify Status control could be set to Draft; the product was not saved, to avoid an unintended live publish.' };
    }

    // From the Save click onward a mutation may reach Shopify.
    externalActionTaken = true;
    let saved = false;
    for (const selector of ['button:has-text("Save")', 'button[aria-label="Save"]', '[data-testid="save-button"]']) {
      try {
        const button = page.locator(selector).first();
        await button.waitFor({ state: 'visible', timeout: 4_000 });
        await button.click({ timeout: 4_000 });
        saved = true;
        break;
      } catch {
        /* try the next candidate */
      }
    }
    if (!saved) {
      return { ok: false, status: 'WRITE_FAILED', productId: null, productAdminUrl: null, domain, externalActionTaken, reason: 'Could not activate the Shopify Save control; product creation was not confirmed.' };
    }

    // SUCCESS IS PROVEN BY THE RESULTING URL, never a status flag: Shopify redirects a
    // saved new product to /admin/products/<numericId>.
    try {
      await page.waitForURL(/\/products\/\d+(?:[/?#].*)?$/, { timeout: timeoutMs });
    } catch {
      /* validated by the id check below */
    }
    const match = /\/products\/(\d+)/.exec(page.url());
    if (!match) {
      return { ok: false, status: 'WRITE_FAILED', productId: null, productAdminUrl: null, domain, externalActionTaken, reason: 'Shopify did not redirect to a created product URL, so no draft creation is claimed.' };
    }

    return {
      ok: true,
      status: 'EXECUTED',
      productId: match[1] ?? null,
      productAdminUrl: page.url(),
      domain,
      externalActionTaken: true,
      reason: 'Shopify admin created the draft product through the governed login-portal session.',
    };
  } catch (error) {
    return { ok: false, status: 'WRITE_FAILED', productId: null, productAdminUrl: null, domain, externalActionTaken, reason: `Login-portal draft creation failed: ${error instanceof Error ? error.message : String(error)}` };
  } finally {
    try {
      if (context) await context.close();
    } catch {
      /* ignore */
    }
  }
}
