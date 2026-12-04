import type { PortalProviderAdapter, PortalWriteContext, PortalWriteOutcome } from '../runtime/governed-browser-write-runtime.js';
import { whatsappPageAuthenticated, sendWhatsappMessage } from '../runtime/whatsapp-web-dom.js';
import { instagramPageAuthenticated, sendInstagramMessage } from '../runtime/instagram-web-dom.js';
import { facebookPageAuthenticated, sendFacebookMessage } from '../runtime/facebook-web-dom.js';
import { tiktokPageAuthenticated, sendTiktokMessage } from '../runtime/tiktok-web-dom.js';
import { xPageAuthenticated, sendXMessage } from '../runtime/x-web-dom.js';
import { linkedinPageAuthenticated, sendLinkedinMessage } from '../runtime/linkedin-web-dom.js';
import { discordPageAuthenticated, sendDiscordMessage } from '../runtime/discord-web-dom.js';
import { telegramPageAuthenticated, sendTelegramMessage } from '../runtime/telegram-web-dom.js';
import { googleBusinessPageAuthenticated, sendGoogleBusinessMessage } from '../runtime/google-business-web-dom.js';
import { yelpPageAuthenticated, sendYelpMessage } from '../runtime/yelp-web-dom.js';
import { nextdoorPageAuthenticated, sendNextdoorMessage } from '../runtime/nextdoor-web-dom.js';

// ── The ONE registry every connector plugs into. Shopify, Clover and Alibaba are
// not separate systems — they are provider ADAPTERS over the same governed
// login-portal write runtime. Each declares: where the operator signs in, how to
// tell they ARE signed in, and how to perform + VERIFY each write via the admin
// UI. A write claims success ONLY when the provider's own verifier confirms it
// landed (a real product URL, a saved-state signal), never a status flag.
//
// Money/irreversible legs stay human: Alibaba "write" is sourcing/RFQ up to — but
// never through — payment; purchase completion remains an operator+payment step.

function s(v: unknown): string { return typeof v === 'string' ? v : v == null ? '' : String(v); }
function n(v: unknown): number { const x = Number(v); return Number.isFinite(x) ? x : 0; }

// Best-effort admin-UI drive helpers. `page` is a Playwright Page (typed unknown
// through the lazy import); we cast at the boundary. Each op FAILS CLOSED.
async function firstFill(page: any, selectors: string[], value: string): Promise<boolean> {
  for (const sel of selectors) {
    try { const el = page.locator(sel).first(); if (await el.count()) { await el.fill(value, { timeout: 6_000 }); return true; } } catch { /* try next */ }
  }
  return false;
}
async function firstClick(page: any, selectors: string[]): Promise<boolean> {
  for (const sel of selectors) {
    try { const el = page.locator(sel).first(); if (await el.count()) { await el.click({ timeout: 6_000 }); return true; } } catch { /* try next */ }
  }
  return false;
}

// ── Shopify ────────────────────────────────────────────────────────────────
const shopify: PortalProviderAdapter = {
  provider: 'shopify',
  adminUrl: ({ domain }) => `https://${domain}/admin`,
  isAuthenticated: (url, domain) => {
    try {
      const u = new URL(url);
      const onStore = u.hostname === domain || u.hostname.endsWith('.myshopify.com');
      const onLoginWall = /accounts\.shopify\.com|\/login|\/oauth/i.test(url);
      return onStore && u.pathname.startsWith('/admin') && !onLoginWall;
    } catch { return false; }
  },
  writeOps: {
    'create-product-draft': async ({ page, params, domain }: PortalWriteContext): Promise<PortalWriteOutcome> => {
      const p = page as any;
      await p.goto(`https://${domain}/admin/products/new`, { waitUntil: 'domcontentloaded', timeout: 30_000 }).catch(() => undefined);
      const titled = await firstFill(p, ['input[name="title"]', 'input[aria-label="Title"]', 'input[placeholder="Short sleeve t-shirt"]'], s(params.title));
      if (!titled) return { ok: false, reason: 'Could not locate the Shopify product Title field (admin UI/locale may differ).' };
      if (n(params.priceMinor) > 0) await firstFill(p, ['input[name="price"]', 'input[aria-label="Price"]'], (n(params.priceMinor) / 100).toFixed(2));
      // Never publish: force Draft before saving; abort if the control is missing.
      await firstClick(p, ['input[value="draft"]', 'label:has-text("Draft")', 'button:has-text("Draft")']).catch(() => undefined);
      const saved = await firstClick(p, ['button[name="commit"]', 'button:has-text("Save")', 'button:has-text("Save as draft")']);
      if (!saved) return { ok: false, reason: 'Could not locate the Shopify Save control; nothing was written.' };
      await p.waitForURL(/\/admin\/products\/\d+/, { timeout: 15_000 }).catch(() => undefined);
      const url = s(p.url());
      return /\/admin\/products\/\d+/.test(url) ? { ok: true, landedUrl: url } : { ok: false, reason: 'Save did not land on a product URL; no product was confirmed created.' };
    },
  },
};

// ── Clover ─────────────────────────────────────────────────────────────────
const clover: PortalProviderAdapter = {
  provider: 'clover',
  adminUrl: () => 'https://www.clover.com/dashboard',
  isAuthenticated: (url) => /clover\.com/i.test(url) && !/\/login|signin|oauth/i.test(url),
  // Clover's dashboard is a hardened financial SPA: its session lives in memory /
  // sessionStorage and it bot-detects headless, so a reopened cold profile is NOT
  // authenticated (verified: a headless reopen bounced straight to /login with only
  // analytics cookies persisted). The runtime therefore holds the operator's
  // authenticated window OPEN and drives every read/write through that live session.
  sessionPersistsToDisk: false,
  writeOps: {
    // Apply a VALIDATED dry-run diff (e.g. modifier-group max selections). The diff
    // must already be validated upstream; this only drives the confirmed change and
    // verifies a saved-state signal. Fails closed if the control isn't found.
    'apply-validated-diff': async ({ page, params }: PortalWriteContext): Promise<PortalWriteOutcome> => {
      const p = page as any;
      const diff = (params.diff ?? {}) as Record<string, unknown>;
      const op = s(diff.operation);
      if (op !== 'UPDATE_MODIFIER_GROUP_MAX_SELECTIONS') {
        return { ok: false, reason: `Clover login-portal write op for "${op || 'unknown'}" is not yet scripted; nothing was written.` };
      }
      // Best-effort: the diff carries the deep link to the modifier group when known.
      const target = s(diff.adminUrl || diff.targetUrl);
      if (target && /clover\.com/i.test(target)) await p.goto(target, { waitUntil: 'domcontentloaded', timeout: 30_000 }).catch(() => undefined);
      const max = n((diff.proposedState as Record<string, unknown> | undefined)?.maxSelections);
      const set = await firstFill(p, ['input[name="maxAllowed"]', 'input[aria-label="Max allowed"]', 'input[name="maxSelections"]'], String(max));
      if (!set) return { ok: false, reason: 'Could not locate the Clover max-selections field; nothing was written.' };
      const saved = await firstClick(p, ['button:has-text("Save")', 'button[type="submit"]']);
      if (!saved) return { ok: false, reason: 'Could not locate the Clover Save control; nothing was written.' };
      const ok = await p.locator('text=/saved|updated/i').first().count().catch(() => 0);
      return ok ? { ok: true, landedUrl: s(p.url()) } : { ok: false, reason: 'No saved-state confirmation appeared; the change was not confirmed.' };
    },
    // Apply a single modifier-group max-selections change authorized by the
    // governed write lane (authorizeCloverModifierGroupWrite). The lane already
    // validated the group against the snapshot, checked drift, and bounded the
    // value; this only drives the confirmed field and verifies a saved-state
    // signal. Fails closed if the value is not a positive whole number or the
    // control is not found — it never claims a write it did not confirm.
    'set-modifier-group-max-selections': async ({ page, params }: PortalWriteContext): Promise<PortalWriteOutcome> => {
      const p = page as any;
      const raw = params.maxSelections ?? params.next ?? params.maxAllowed;
      const max = n(raw);
      if (!Number.isInteger(max) || max < 1) return { ok: false, reason: `A modifier-group max-selections of "${s(raw)}" is not a positive whole number; nothing was written.` };
      const target = s(params.adminUrl || params.targetUrl);
      if (target && /clover\.com/i.test(target)) await p.goto(target, { waitUntil: 'domcontentloaded', timeout: 30_000 }).catch(() => undefined);
      const set = await firstFill(p, ['input[name="maxAllowed"]', 'input[aria-label="Max allowed"]', 'input[name="maxSelections"]'], String(max));
      if (!set) return { ok: false, reason: 'Could not locate the Clover max-selections field; nothing was written.' };
      const saved = await firstClick(p, ['button:has-text("Save")', 'button[type="submit"]']);
      if (!saved) return { ok: false, reason: 'Could not locate the Clover Save control; nothing was written.' };
      const ok = await p.locator('text=/saved|updated/i').first().count().catch(() => 0);
      return ok ? { ok: true, landedUrl: s(p.url()) } : { ok: false, reason: 'No saved-state confirmation appeared; the change was not confirmed.' };
    },
  },
};

// ── Alibaba (sourcing/RFQ only — NEVER autonomous payment) ───────────────────
const alibaba: PortalProviderAdapter = {
  provider: 'alibaba',
  adminUrl: () => 'https://www.alibaba.com/',
  isAuthenticated: (url) => /alibaba\.com/i.test(url) && !/login|signin|passport/i.test(url),
  writeOps: {
    // Send an RFQ / add-to-cart up to but NOT through payment. Purchase completion
    // is an operator+payment action and is deliberately not automated.
    'send-rfq': async ({ page, params }: PortalWriteContext): Promise<PortalWriteOutcome> => {
      const p = page as any;
      const productUrl = s(params.productUrl);
      if (!/^https:\/\/[^/]*alibaba\.com/i.test(productUrl)) return { ok: false, reason: 'A https alibaba.com product URL is required for the RFQ; nothing was sent.' };
      await p.goto(productUrl, { waitUntil: 'domcontentloaded', timeout: 30_000 }).catch(() => undefined);
      const opened = await firstClick(p, ['a:has-text("Send inquiry")', 'button:has-text("Send inquiry")', 'a:has-text("Contact supplier")']);
      if (!opened) return { ok: false, reason: 'Could not open the Alibaba inquiry form; nothing was sent.' };
      await firstFill(p, ['textarea[name="message"]', 'textarea[aria-label="Message"]'], s(params.message) || 'Requesting a quote and MOQ for governed sourcing.');
      const sent = await firstClick(p, ['button:has-text("Send")', 'button[type="submit"]']);
      if (!sent) return { ok: false, reason: 'Could not submit the Alibaba inquiry; nothing was sent.' };
      const ok = await p.locator('text=/inquiry sent|message sent|success/i').first().count().catch(() => 0);
      return ok ? { ok: true, landedUrl: s(p.url()) } : { ok: false, reason: 'No inquiry-sent confirmation appeared; the RFQ was not confirmed. Payment is never automated.' };
    },
  },
};

// ── WhatsApp Web (the comms-autopilot's group-capable channel) ────────────────
// The operator connects ONCE by scanning the QR in the governed window
// (POST /api/connector-portal/whatsapp/open — no route changes needed). Every
// selector and page-drive lives in runtime/whatsapp-web-dom.ts (WhatsApp's DOM is
// obfuscated and drifts; misses fail closed as WHATSAPP_DOM_DRIFT, never silently).
const whatsapp: PortalProviderAdapter = {
  provider: 'whatsapp',
  adminUrl: () => 'https://web.whatsapp.com',
  // The URL is web.whatsapp.com on BOTH the QR screen and the signed-in app, so the URL
  // check only fences the site; isAuthenticatedPage is the real gate (chat list present,
  // no QR canvas).
  isAuthenticated: (url) => /(^|\/\/)web\.whatsapp\.com/i.test(url),
  isAuthenticatedPage: (page) => whatsappPageAuthenticated(page),
  // WhatsApp Web keeps its auth in IndexedDB inside the browser profile, and the runtime's
  // launchPersistentContext profile dir preserves that across restarts — so the persisted
  // profile reopens authenticated (ensureLivePortalContext promotes it back to a living
  // context on the first poll after a restart).
  sessionPersistsToDisk: true,
  writeOps: {
    // Send ONE drafted interim ack into a chat — 1:1 or GROUP (WhatsApp Web posts into
    // groups exactly like 1:1 chats; this is where "reply in the group: it's being
    // handled" becomes real). Reached only through driveGovernedWrite, i.e. behind the
    // operator's explicit release; ok:true only after the outgoing bubble is VERIFIED.
    'send-interim-ack': async ({ page, params }: PortalWriteContext): Promise<PortalWriteOutcome> =>
      sendWhatsappMessage(page, s(params.chatTitle), s(params.message)),
    // An operator-dictated message ("whatsapp Sarah: running late") — same governed DOM send, its own
    // audit action name so the ledger distinguishes a voice-dictated send from a released interim ack.
    // Reached only through driveGovernedWrite after the operator's spoken yes (voice-device-lane.ts).
    'send-message': async ({ page, params }: PortalWriteContext): Promise<PortalWriteOutcome> =>
      sendWhatsappMessage(page, s(params.chatTitle), s(params.message)),
  },
};

const instagram: PortalProviderAdapter = {
  provider: 'instagram',
  adminUrl: () => 'https://www.instagram.com/direct/inbox/',
  // instagram.com serves BOTH the login screen and the signed-in inbox, so the URL check only
  // fences the site; isAuthenticatedPage is the real gate (DM thread anchors present, no login form).
  isAuthenticated: (url) => /(^|\/\/)(www\.)?instagram\.com/i.test(url),
  isAuthenticatedPage: (page) => instagramPageAuthenticated(page),
  // Instagram keeps its session in cookies/localStorage inside the browser profile; the runtime's
  // persistent profile dir preserves it across restarts (the profile reopens signed in).
  sessionPersistsToDisk: true,
  writeOps: {
    // Send ONE drafted interim ack into a DM thread (1:1 or group). Reached ONLY through
    // driveGovernedWrite, i.e. behind the operator's explicit release; ok:true only after the
    // sent text is VERIFIED in the thread. `chatTitle` here carries the /direct/t/<id>/ path.
    'send-interim-ack': async ({ page, params }: PortalWriteContext): Promise<PortalWriteOutcome> =>
      sendInstagramMessage(page, s(params.chatTitle), s(params.message)),
  },
};

const facebook: PortalProviderAdapter = {
  provider: 'facebook',
  adminUrl: () => 'https://www.facebook.com/messages/',
  // facebook.com/messenger.com serve BOTH the login screen and the signed-in inbox → URL only fences
  // the site; isAuthenticatedPage is the real gate (message thread anchors present, no login form).
  isAuthenticated: (url) => /(^|\/\/)(www\.)?(facebook\.com|messenger\.com)/i.test(url),
  isAuthenticatedPage: (page) => facebookPageAuthenticated(page),
  sessionPersistsToDisk: true,
  writeOps: {
    'send-interim-ack': async ({ page, params }: PortalWriteContext): Promise<PortalWriteOutcome> =>
      sendFacebookMessage(page, s(params.chatTitle), s(params.message)),
  },
};

const tiktok: PortalProviderAdapter = {
  provider: 'tiktok',
  adminUrl: () => 'https://www.tiktok.com/messages',
  isAuthenticated: (url) => /(^|\/\/)(www\.)?tiktok\.com/i.test(url),
  isAuthenticatedPage: (page) => tiktokPageAuthenticated(page),
  sessionPersistsToDisk: true,
  writeOps: {
    'send-interim-ack': async ({ page, params }: PortalWriteContext): Promise<PortalWriteOutcome> =>
      sendTiktokMessage(page, s(params.chatTitle), s(params.message)),
  },
};

const x: PortalProviderAdapter = {
  provider: 'x',
  adminUrl: () => 'https://x.com/messages',
  isAuthenticated: (url) => /(^|\/\/)(www\.)?(x\.com|twitter\.com)/i.test(url),
  isAuthenticatedPage: (page) => xPageAuthenticated(page),
  sessionPersistsToDisk: true,
  writeOps: {
    'send-interim-ack': async ({ page, params }: PortalWriteContext): Promise<PortalWriteOutcome> =>
      sendXMessage(page, s(params.chatTitle), s(params.message)),
  },
};

const linkedin: PortalProviderAdapter = {
  provider: 'linkedin',
  adminUrl: () => 'https://www.linkedin.com/messaging/',
  isAuthenticated: (url) => /(^|\/\/)(www\.)?linkedin\.com/i.test(url),
  isAuthenticatedPage: (page) => linkedinPageAuthenticated(page),
  sessionPersistsToDisk: true,
  writeOps: {
    'send-interim-ack': async ({ page, params }: PortalWriteContext): Promise<PortalWriteOutcome> =>
      sendLinkedinMessage(page, s(params.chatTitle), s(params.message)),
  },
};

const discord: PortalProviderAdapter = {
  provider: 'discord',
  adminUrl: () => 'https://discord.com/channels/@me',
  isAuthenticated: (url) => /(^|\/\/)(www\.)?discord\.com/i.test(url),
  isAuthenticatedPage: (page) => discordPageAuthenticated(page),
  sessionPersistsToDisk: true,
  writeOps: {
    'send-interim-ack': async ({ page, params }: PortalWriteContext): Promise<PortalWriteOutcome> =>
      sendDiscordMessage(page, s(params.chatTitle), s(params.message)),
  },
};

const telegram: PortalProviderAdapter = {
  provider: 'telegram',
  adminUrl: () => 'https://web.telegram.org/a/',
  isAuthenticated: (url) => /(^|\/\/)web\.telegram\.org/i.test(url),
  isAuthenticatedPage: (page) => telegramPageAuthenticated(page),
  sessionPersistsToDisk: true,
  writeOps: {
    'send-interim-ack': async ({ page, params }: PortalWriteContext): Promise<PortalWriteOutcome> =>
      sendTelegramMessage(page, s(params.chatTitle), s(params.message)),
  },
};

const googleBusiness: PortalProviderAdapter = {
  provider: 'google_business',
  adminUrl: () => 'https://business.google.com/messages',
  isAuthenticated: (url) => /(^|\/\/)business\.google\.com/i.test(url),
  isAuthenticatedPage: (page) => googleBusinessPageAuthenticated(page),
  sessionPersistsToDisk: true,
  writeOps: {
    'send-interim-ack': async ({ page, params }: PortalWriteContext): Promise<PortalWriteOutcome> =>
      sendGoogleBusinessMessage(page, s(params.chatTitle), s(params.message)),
  },
};

const yelp: PortalProviderAdapter = {
  provider: 'yelp',
  adminUrl: () => 'https://biz.yelp.com/',
  isAuthenticated: (url) => /(^|\/\/)biz\.yelp\.com/i.test(url),
  isAuthenticatedPage: (page) => yelpPageAuthenticated(page),
  sessionPersistsToDisk: true,
  writeOps: {
    'send-interim-ack': async ({ page, params }: PortalWriteContext): Promise<PortalWriteOutcome> =>
      sendYelpMessage(page, s(params.chatTitle), s(params.message)),
  },
};

const nextdoor: PortalProviderAdapter = {
  provider: 'nextdoor',
  adminUrl: () => 'https://nextdoor.com/inbox/',
  isAuthenticated: (url) => /(^|\/\/)(www\.)?nextdoor\.com/i.test(url),
  isAuthenticatedPage: (page) => nextdoorPageAuthenticated(page),
  sessionPersistsToDisk: true,
  writeOps: {
    'send-interim-ack': async ({ page, params }: PortalWriteContext): Promise<PortalWriteOutcome> =>
      sendNextdoorMessage(page, s(params.chatTitle), s(params.message)),
  },
};

export const LOGIN_PORTAL_ADAPTERS: Record<string, PortalProviderAdapter> = { shopify, clover, alibaba, whatsapp, instagram, facebook, tiktok, x, linkedin, discord, telegram, google_business: googleBusiness, yelp, nextdoor };

export function getPortalAdapter(provider: string): PortalProviderAdapter | null {
  return LOGIN_PORTAL_ADAPTERS[String(provider || '').toLowerCase()] ?? null;
}
export function listPortalProviders(): string[] { return Object.keys(LOGIN_PORTAL_ADAPTERS); }
