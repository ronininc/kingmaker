// GOOGLE BUSINESS MESSAGES (Google Business Profile messaging) DOM — the parsing lane for the Google
// Business inbound connector, mirroring the proven Instagram/Facebook lanes (instagram-web-dom.ts,
// facebook-web-dom.ts): pure classifiers + extractors over captured HTML, so the live watcher AND the
// fixture probes feed HTML through the SAME functions — what the fixtures prove is exactly what
// production runs. Everything fails CLOSED with a named GOOGLE_BUSINESS_DOM_DRIFT; a missing pane or
// zero threads is drift, never an empty success.
//
// !!! HONEST NOTE — READ FIRST !!!
// Google DEPRECATED standalone Business Messages (sunset July 2024). Business messaging now surfaces
// INSIDE the Google Business Profile / Google Maps business dashboard, and MAY BE UNAVAILABLE per
// account. This is the MOST UNCERTAIN of the six social connectors — the product it targets is a
// deprecated/relocated surface, so before it can do anything it needs LIVE CONFIRMATION that a
// messaging inbox even EXISTS for the operator's Google Business account. This connector is built
// best-effort against the GBP messages surface (https://business.google.com/messages); every anchor
// below is a best-guess at an obfuscated, churning DOM and WILL need live tuning against the
// operator's real inbox — surfaced as drift, never faked.
//
// PORTAL approach: the operator signs in once at business.google.com/messages inside the governed
// window; the watcher reads the conversation list READ-ONLY. GBP's class names are obfuscated, so this
// parser anchors ONLY on structural, best-available signals: a conversation link whose href carries a
// conversation id (/messages/<conversationId>) OR a data-conversation-id attribute (the STABLE
// per-thread key, unlike the display name), the Google accounts sign-in form for the signed-out state
// (accounts.google.com / an email input / "sign in"), and an aria "unread" label / bold-badge for the
// unread signal. Exact selectors will need live tuning against the operator's real DOM — surfaced as
// drift, never faked.

export const GOOGLE_BUSINESS_SELECTORS = {
  inboxUrl: 'https://business.google.com/messages',
  // Signed-out surfaces the Google accounts sign-in form; the email/identifier field is a stable hook.
  loginEmailInput: 'input[type="email"], input[name="identifier"]',
  // A conversation is a link carrying /messages/<conversationId>, OR an element with a
  // data-conversation-id — the href/id is the one stable per-thread key.
  threadAnchor: 'a[href*="/messages/"], [data-conversation-id]',
  // The conversation list lives in a role="list" / role="grid" / role="navigation" region; presence
  // (signed-in, on the messages surface) is the app signal.
  threadListRole: '[role="list"], [role="grid"], [role="navigation"]',
  // GBP renders a visually-hidden "Unread" label / "unread" aria-label / bold badge on unread threads.
  unreadText: 'Unread',
  // The reply composer in an open conversation (contenteditable or textarea), for the governed send.
  composer: 'div[contenteditable="true"][role="textbox"], textarea',
} as const;

export interface RawGoogleBusinessThreadRow {
  /** The /messages/<conversationId> path — the stable thread key. */
  threadPath: string | null;
  /** Display name(s) found in the row (first is the thread title). */
  title: string | null;
  /** Last-message preview text, when readable. */
  preview: string | null;
  /** The row carried GBP's "unread" aria-label / "Unread" screen-reader marker / unread badge. */
  unread: boolean;
  /** A group thread (rare for business messaging — named "X, Y and N others" or a group indicator). */
  isGroup: boolean;
}

export interface GoogleBusinessUnreadThread {
  threadPath: string;
  title: string;
  preview: string;
  isGroup: boolean;
}

function decodeEntities(value: string): string {
  return value
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#0?39;/g, "'")
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&');
}

/** Detects the conversation signal (a /messages/<id> href OR a data-conversation-id) in captured HTML. */
function hasConversationSignal(html: string): boolean {
  return /href="[^"]*\/messages\/[A-Za-z0-9_-]/.test(html) || /data-conversation-id="[A-Za-z0-9_-]/.test(html);
}

/** Detects the Google accounts sign-in screen (checked only once no conversation signal is present). */
function looksSignedOut(html: string): boolean {
  return /accounts\.google\.com/i.test(html)
    || /input[^>]+type="email"/i.test(html)
    || /name="identifier"/i.test(html)
    || /sign in/i.test(html);
}

/** Pure page-state classifier over captured HTML — fixture-testable auth truth. Signed-in when the
 *  conversation anchors are present; the Google sign-in form (email/identifier field, accounts.google.com,
 *  or a "sign in" prompt) is SIGNED_OUT. Authenticated is checked FIRST, so a stray "sign in" string on
 *  a real inbox cannot flip a logged-in page to signed-out. */
export function googleBusinessHtmlAuthState(html: string): 'AUTHENTICATED' | 'SIGNED_OUT' | 'UNKNOWN' {
  if (hasConversationSignal(html)) return 'AUTHENTICATED';
  if (looksSignedOut(html)) return 'SIGNED_OUT';
  return 'UNKNOWN';
}

/** The pure boolean the live deep-check reduces to (kept separate so it is fixture-testable). */
export function googleBusinessAuthFromFlags(flags: { loginForm: boolean; threadAnchors: boolean }): boolean {
  return flags.threadAnchors && !flags.loginForm;
}

/** DEEP authentication check on the live page. Fails closed (false) on any error. */
export async function googleBusinessPageAuthenticated(page: unknown): Promise<boolean> {
  const p = page as any;
  try {
    const flags = await p.evaluate(
      (sel: { loginEmailInput: string; threadAnchor: string }) => {
        const g: any = globalThis as any;
        return {
          loginForm: Boolean(g.document.querySelector(sel.loginEmailInput)),
          threadAnchors: Boolean(g.document.querySelector(sel.threadAnchor)),
        };
      },
      { loginEmailInput: GOOGLE_BUSINESS_SELECTORS.loginEmailInput, threadAnchor: GOOGLE_BUSINESS_SELECTORS.threadAnchor },
    );
    return googleBusinessAuthFromFlags(flags);
  } catch {
    return false;
  }
}

/** READ-ONLY capture of the conversation-list body's outerHTML ('' when absent — caller names the drift). */
export async function readGoogleBusinessThreadListHtml(page: unknown): Promise<string> {
  const p = page as any;
  try {
    const html = await p.evaluate((sel: string) => {
      const g: any = globalThis as any;
      // Prefer the conversation-list container; fall back to the whole document body so a container-class
      // churn degrades to "parse the body" rather than an empty read.
      const el = g.document.querySelector(sel) || g.document.body;
      return el ? String(el.outerHTML) : '';
    }, GOOGLE_BUSINESS_SELECTORS.threadListRole);
    return typeof html === 'string' ? html : '';
  } catch {
    return '';
  }
}

/**
 * PURE thread-row extraction from the inbox HTML. Splits on each conversation anchor — an element that
 * carries a /messages/<id> href OR a data-conversation-id, the one stable per-thread hook — and reads
 * each thread's title, preview and unread marker from that chunk. Fails closed: no conversation anchors
 * is a named GOOGLE_BUSINESS_DOM_DRIFT, never an empty success.
 */
export function extractThreadRowsFromHtml(html: string): { rows: RawGoogleBusinessThreadRow[]; drift: string[] } {
  if (!html || !html.trim()) {
    return { rows: [], drift: ['GOOGLE_BUSINESS_DOM_DRIFT: empty inbox HTML — the conversation list was not captured (page still loading, signed out, or the container drifted)'] };
  }
  if (!hasConversationSignal(html)) {
    const signedOut = looksSignedOut(html);
    return { rows: [], drift: [signedOut
      ? 'GOOGLE_BUSINESS_DOM_DRIFT: no conversation anchors — the page is the signed-out Google sign-in screen'
      : 'GOOGLE_BUSINESS_DOM_DRIFT: no /messages/ conversation anchors (or data-conversation-id) found in the inbox HTML — the messages surface may be unavailable for this account (Business Messages was deprecated July 2024)'] };
  }
  // Chunk by anchor: everything from one conversation element (a /messages/ href or a data-conversation-id)
  // up to the next belongs to that thread.
  const parts = html.split(/(?=<[a-zA-Z]+[^>]*(?:href="[^"]*\/messages\/[A-Za-z0-9_-]|data-conversation-id="[A-Za-z0-9_-]))/);
  const rows: RawGoogleBusinessThreadRow[] = [];
  for (const chunk of parts) {
    const hrefMatch = /href="([^"]*\/messages\/[A-Za-z0-9_-][^"]*)"/.exec(chunk);
    const dataIdMatch = /data-conversation-id="([A-Za-z0-9_-]+)"/.exec(chunk);
    let threadPath: string | null = null;
    if (hrefMatch) threadPath = normalizeThreadPath(hrefMatch[1] ?? '');
    else if (dataIdMatch) threadPath = `/messages/${dataIdMatch[1]}`;
    if (!threadPath) continue;
    // Names: GBP carries the thread name in a span; take the first non-empty visible span.
    const spanTexts = [...chunk.matchAll(/<span[^>]*>([^<][^<]*)<\/span>/g)]
      .map((m) => decodeEntities((m[1] ?? '').trim()))
      .filter((t) => t && t.toLowerCase() !== GOOGLE_BUSINESS_SELECTORS.unreadText.toLowerCase());
    const title = spanTexts[0] ?? null;
    const preview = spanTexts.length >= 2 ? (spanTexts[spanTexts.length - 1] ?? null) : null;
    const unread = new RegExp(`>\\s*${GOOGLE_BUSINESS_SELECTORS.unreadText}\\s*<`, 'i').test(chunk)
      || /aria-label="[^"]*unread[^"]*"/i.test(chunk)
      || /data-unread="true"/i.test(chunk);
    const isGroup = / and \d+ others?\b/i.test(title ?? '') || /,\s+[^,]+,/.test(title ?? '');
    rows.push({ threadPath, title, preview, unread, isGroup });
  }
  if (rows.length === 0) {
    return { rows: [], drift: ['GOOGLE_BUSINESS_DOM_DRIFT: conversation anchors present but no rows parsed — the row markup drifted'] };
  }
  return { rows, drift: [] };
}

/** Normalize a conversation href to a stable key: keep just the /messages/<conversationId> path
 *  (drop the host, query and hash). Returns the input unchanged when no /messages/<id> is present, so
 *  the send guard can reject a non-conversation string. */
export function normalizeThreadPath(href: string): string {
  const m = /\/messages\/([A-Za-z0-9_-]+)/.exec(href);
  return m ? `/messages/${m[1]}` : href;
}

/**
 * PURE normalization: keep only UNREAD threads, carry the stable thread path + title + preview. A
 * thread with an unread marker but no readable title is DRIFT, not a silent skip.
 */
export function parseUnreadThreads(rows: RawGoogleBusinessThreadRow[]): { threads: GoogleBusinessUnreadThread[]; drift: string[] } {
  const threads: GoogleBusinessUnreadThread[] = [];
  const drift: string[] = [];
  for (const row of rows) {
    if (!row.unread) continue; // read thread — not the watcher's business
    if (!row.threadPath) { drift.push('GOOGLE_BUSINESS_DOM_DRIFT: an unread thread has no /messages/ conversation path'); continue; }
    if (!row.title) { drift.push(`GOOGLE_BUSINESS_DOM_DRIFT: unread thread ${row.threadPath} has no readable title span`); continue; }
    threads.push({ threadPath: row.threadPath, title: row.title, preview: (row.preview ?? '').trim(), isGroup: row.isGroup });
  }
  return { threads, drift };
}

/**
 * THE GOVERNED SEND — open a conversation by its stable path and post ONE message. Only ever called
 * through driveGovernedWrite, i.e. behind the operator's explicit release; ok:true only after the
 * composer accepted the text and it appears sent. Fails closed with named drift on every miss.
 * NOTE: the exact composer/verify selectors will need live tuning against GBP's real DOM — and this
 * whole send path assumes the account actually HAS a live messaging inbox (deprecated product).
 */
export async function sendGoogleBusinessMessage(page: unknown, threadPath: string, message: string): Promise<{ ok: boolean; landedUrl?: string | null; reason?: string }> {
  const p = page as any;
  const path = normalizeThreadPath(threadPath);
  if (!path.startsWith('/messages/')) return { ok: false, reason: `GOOGLE_BUSINESS_SEND_DRIFT: refusing to send — "${threadPath}" is not a /messages/ conversation path` };
  if (!message.trim()) return { ok: false, reason: 'GOOGLE_BUSINESS_SEND_DRIFT: refusing to send an empty message' };
  try {
    await p.goto(`https://business.google.com${path}`, { waitUntil: 'domcontentloaded', timeout: 30_000 });
    const composer = p.locator(GOOGLE_BUSINESS_SELECTORS.composer).first();
    if (!(await composer.count())) return { ok: false, reason: 'GOOGLE_BUSINESS_SEND_DRIFT: reply composer not found in the open conversation' };
    await composer.click({ timeout: 6_000 });
    await composer.fill(message, { timeout: 6_000 });
    await p.keyboard.press('Enter');
    // Verify the text now appears in the thread (the sent bubble). Fails closed if not seen.
    const seen = await p.locator(`text=${cssTextValue(message.slice(0, 40))}`).first().count().catch(() => 0);
    if (!seen) return { ok: false, reason: 'GOOGLE_BUSINESS_SEND_DRIFT: sent text did not appear in the conversation — treat as NOT sent' };
    const landedUrl = await p.url?.().catch(() => null) ?? null;
    return { ok: true, landedUrl };
  } catch (error) {
    return { ok: false, reason: `GOOGLE_BUSINESS_SEND_DRIFT: ${error instanceof Error ? error.message : String(error)}` };
  }
}

function cssTextValue(value: string): string {
  return value.replace(/"/g, '\\"');
}
