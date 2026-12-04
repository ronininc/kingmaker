// YELP FOR BUSINESS (inbox) DOM — the parsing lane for the Yelp inbound connector, mirroring the
// proven Instagram lane (instagram-web-dom.ts): pure classifiers + extractors over captured HTML, so
// the live watcher AND the fixture probes feed HTML through the SAME functions — what the fixtures
// prove is exactly what production runs. Everything fails CLOSED with a named YELP_DOM_DRIFT; a
// missing pane, zero threads, or a signed-out page is drift, never an empty success.
//
// PORTAL approach (operator's choice): the operator signs in once at https://biz.yelp.com (Yelp for
// Business) inside the governed window; the watcher reads the messages/leads inbox READ-ONLY. Yelp's
// class names are build-hashed and churn, so this parser anchors ONLY on structural, long-lived
// signals: the /messaging/<id> and /leads/<id> conversation anchors (a thread's STABLE id lives in
// its href, unlike the display name), the email login field for the signed-out state, and Yelp's
// "Unread" / "New Lead" markers for the unread signal. Exact selectors will need live tuning against
// the operator's real inbox DOM — that is surfaced as drift, never faked.

export const YELP_SELECTORS = {
  // Yelp for Business inbox — messaging conversations and lead threads live under biz.yelp.com.
  inboxUrl: 'https://biz.yelp.com/messaging',
  leadsUrl: 'https://biz.yelp.com/leads',
  // Signed-out surfaces the login form; the email field (by name or id) is a stable, unlocalized hook.
  loginEmailInput: 'input[name="email"], input[id="email"]',
  // A conversation is a link to /messaging/<id> or /leads/<id> — the href is the one stable per-thread
  // key. Yelp uses href*= (the anchor may be relative "/messaging/<id>" or absolute
  // "https://biz.yelp.com/messaging/<id>").
  threadAnchor: 'a[href*="/messaging/"], a[href*="/leads/"]',
  // The inbox list lives in a role="list" / role="grid" region (or the main content); presence
  // (signed-in, on the inbox) is the app signal.
  threadListRole: '[role="list"], [role="grid"], main',
  // Yelp renders a visually-hidden "Unread" label on unread messages and a "New Lead" badge on fresh leads.
  unreadText: 'Unread',
  // The reply composer in an open conversation (contenteditable or textarea), for the governed send.
  composer: 'div[contenteditable="true"][role="textbox"], textarea[placeholder], textarea[name="message"]',
} as const;

export interface RawYelpThreadRow {
  /** The /messaging/<id> or /leads/<id> path — the stable thread key. */
  threadPath: string | null;
  /** Display name(s) found in the row (first is the thread title — the customer/lead name). */
  title: string | null;
  /** Last-message preview text, when readable. */
  preview: string | null;
  /** The row carried Yelp's "Unread" / "New Lead" marker (or an aria "unread" label). */
  unread: boolean;
  /** A group/multi-party thread — rare on Yelp (inboxes are effectively 1:1 customer↔business). */
  isGroup: boolean;
}

export interface YelpUnreadThread {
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

// A thread anchor's href contains /messaging/<id> or /leads/<id> with a non-empty id segment. The
// bare inbox index (/messaging, /leads, or /messaging/ with nothing after) is NOT a thread.
const THREAD_HREF = /href="[^"]*\/(?:messaging|leads)\/[^/?#"'\s]+/i;

/** Pure page-state classifier over captured HTML — fixture-testable auth truth. Signed-in when the
 *  conversation anchors are present; the login form (email field) or a /login redirect is SIGNED_OUT. */
export function yelpHtmlAuthState(html: string): 'AUTHENTICATED' | 'SIGNED_OUT' | 'UNKNOWN' {
  if (THREAD_HREF.test(html)) return 'AUTHENTICATED';
  if (/name="email"/.test(html) || /id="email"/.test(html) || /\/login/.test(html)) return 'SIGNED_OUT';
  return 'UNKNOWN';
}

/** The pure boolean the live deep-check reduces to (kept separate so it is fixture-testable). */
export function yelpAuthFromFlags(flags: { loginForm: boolean; threadAnchors: boolean }): boolean {
  return flags.threadAnchors && !flags.loginForm;
}

/** DEEP authentication check on the live page. Fails closed (false) on any error. */
export async function yelpPageAuthenticated(page: unknown): Promise<boolean> {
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
      { loginEmailInput: YELP_SELECTORS.loginEmailInput, threadAnchor: YELP_SELECTORS.threadAnchor },
    );
    return yelpAuthFromFlags(flags);
  } catch {
    return false;
  }
}

/** READ-ONLY capture of the inbox body's outerHTML ('' when absent — caller names the drift). */
export async function readYelpThreadListHtml(page: unknown): Promise<string> {
  const p = page as any;
  try {
    const html = await p.evaluate((sel: string) => {
      const g: any = globalThis as any;
      // Prefer the thread-list container; fall back to the whole document body so a container-class
      // churn degrades to "parse the body" rather than an empty read.
      const el = g.document.querySelector(sel) || g.document.body;
      return el ? String(el.outerHTML) : '';
    }, YELP_SELECTORS.threadListRole);
    return typeof html === 'string' ? html : '';
  } catch {
    return '';
  }
}

/**
 * PURE thread-row extraction from the inbox HTML. Splits on the /messaging/<id> and /leads/<id>
 * anchors — the one stable per-thread hook — and reads each thread's title, preview and unread marker
 * from the anchor's chunk. Fails closed: no anchors is a named YELP_DOM_DRIFT, never an empty success.
 */
export function extractThreadRowsFromHtml(html: string): { rows: RawYelpThreadRow[]; drift: string[] } {
  if (!html || !html.trim()) {
    return { rows: [], drift: ['YELP_DOM_DRIFT: empty inbox HTML — the thread list was not captured (page still loading, signed out, or the container drifted)'] };
  }
  if (!THREAD_HREF.test(html)) {
    const signedOut = /name="email"/.test(html) || /id="email"/.test(html) || /\/login/.test(html);
    return { rows: [], drift: [signedOut
      ? 'YELP_DOM_DRIFT: no conversation anchors — the page is the signed-out login screen'
      : 'YELP_DOM_DRIFT: no /messaging/ or /leads/ conversation anchors found in the inbox HTML'] };
  }
  // Chunk by anchor: everything from one conversation anchor up to the next belongs to that thread.
  const parts = html.split(/(?=<a[^>]*href="[^"]*\/(?:messaging|leads)\/)/);
  const rows: RawYelpThreadRow[] = [];
  for (const chunk of parts) {
    const pathMatch = /href="([^"]*\/(?:messaging|leads)\/[^"]+?)"/.exec(chunk);
    if (!pathMatch) continue;
    const threadPath = normalizeThreadPath(pathMatch[1] ?? '');
    if (!threadPath.startsWith('/messaging/') && !threadPath.startsWith('/leads/')) continue; // bare index / no id
    // Names: Yelp carries the customer/lead name in a span; take the first non-empty visible span.
    const spanTexts = [...chunk.matchAll(/<span[^>]*>([^<][^<]*)<\/span>/g)]
      .map((m) => decodeEntities((m[1] ?? '').trim()))
      .filter((t) => t && t.toLowerCase() !== YELP_SELECTORS.unreadText.toLowerCase() && !/^new lead$/i.test(t));
    const title = spanTexts[0] ?? null;
    const preview = spanTexts.length >= 2 ? (spanTexts[spanTexts.length - 1] ?? null) : null;
    const unread = new RegExp(`>\\s*${YELP_SELECTORS.unreadText}\\s*<`, 'i').test(chunk)
      || />\s*New\s+Lead\s*</i.test(chunk)
      || /aria-label="[^"]*unread[^"]*"/i.test(chunk)
      || /data-unread="true"/i.test(chunk);
    const isGroup = / and \d+ others?\b/i.test(title ?? '') || /,\s+[^,]+,/.test(title ?? '');
    rows.push({ threadPath, title, preview, unread, isGroup });
  }
  if (rows.length === 0) {
    return { rows: [], drift: ['YELP_DOM_DRIFT: conversation anchors present but no rows parsed — the row markup drifted'] };
  }
  return { rows, drift: [] };
}

/**
 * Normalize a conversation href to a stable key: keep just the /messaging/<id> or /leads/<id> path
 * (drop the domain, query and hash). Anchors on the segment DIRECTLY after messaging/leads — if Yelp
 * ever nests it (e.g. /messaging/conversations/<id>), this needs live tuning, surfaced as drift.
 */
export function normalizeThreadPath(href: string): string {
  const m = /\/(messaging|leads)\/([^/?#"'\s]+)/.exec(href);
  return m ? `/${m[1]}/${m[2]}` : href;
}

/**
 * PURE normalization: keep only UNREAD threads, carry the stable thread path + title + preview. A
 * thread with an unread marker but no readable title is DRIFT, not a silent skip.
 */
export function parseUnreadThreads(rows: RawYelpThreadRow[]): { threads: YelpUnreadThread[]; drift: string[] } {
  const threads: YelpUnreadThread[] = [];
  const drift: string[] = [];
  for (const row of rows) {
    if (!row.unread) continue; // read thread — not the watcher's business
    if (!row.threadPath) { drift.push('YELP_DOM_DRIFT: an unread thread has no /messaging/ or /leads/ path'); continue; }
    if (!row.title) { drift.push(`YELP_DOM_DRIFT: unread thread ${row.threadPath} has no readable title span`); continue; }
    threads.push({ threadPath: row.threadPath, title: row.title, preview: (row.preview ?? '').trim(), isGroup: row.isGroup });
  }
  return { threads, drift };
}

/**
 * THE GOVERNED SEND — open a Yelp conversation by its stable path and post ONE reply. Only ever
 * called through driveGovernedWrite, i.e. behind the operator's explicit release; ok:true only after
 * the composer accepted the text and it appears sent. Fails closed with named drift on every miss.
 * NOTE: the exact composer/verify selectors will need live tuning against Yelp's real inbox DOM.
 */
export async function sendYelpMessage(page: unknown, threadPath: string, message: string): Promise<{ ok: boolean; landedUrl?: string | null; reason?: string }> {
  const p = page as any;
  const path = normalizeThreadPath(threadPath);
  if (!path.startsWith('/messaging/') && !path.startsWith('/leads/')) return { ok: false, reason: `YELP_SEND_DRIFT: refusing to send — "${threadPath}" is not a Yelp /messaging/ or /leads/ conversation path` };
  if (!message.trim()) return { ok: false, reason: 'YELP_SEND_DRIFT: refusing to send an empty message' };
  try {
    await p.goto(`https://biz.yelp.com${path}`, { waitUntil: 'domcontentloaded', timeout: 30_000 });
    const composer = p.locator(YELP_SELECTORS.composer).first();
    if (!(await composer.count())) return { ok: false, reason: 'YELP_SEND_DRIFT: reply composer not found in the open conversation' };
    await composer.click({ timeout: 6_000 });
    await composer.fill(message, { timeout: 6_000 });
    await p.keyboard.press('Enter');
    // Verify the text now appears in the thread (the sent bubble). Fails closed if not seen.
    const seen = await p.locator(`text=${cssTextValue(message.slice(0, 40))}`).first().count().catch(() => 0);
    if (!seen) return { ok: false, reason: 'YELP_SEND_DRIFT: sent text did not appear in the conversation — treat as NOT sent' };
    const landedUrl = await p.url?.().catch(() => null) ?? null;
    return { ok: true, landedUrl };
  } catch (error) {
    return { ok: false, reason: `YELP_SEND_DRIFT: ${error instanceof Error ? error.message : String(error)}` };
  }
}

function cssTextValue(value: string): string {
  return value.replace(/"/g, '\\"');
}
