// FACEBOOK MESSENGER WEB (DMs) DOM — the parsing lane for the Facebook inbound connector, mirroring
// the proven Instagram lane (instagram-web-dom.ts): pure classifiers + extractors over captured HTML,
// so the live watcher AND the fixture probes feed HTML through the SAME functions — what the fixtures
// prove is exactly what production runs. Everything fails CLOSED with a named FACEBOOK_DOM_DRIFT;
// a missing pane or zero threads is drift, never an empty success.
//
// PORTAL approach (operator's choice): the operator signs in once at facebook.com/messages/ inside
// the governed window; the watcher reads the thread list READ-ONLY. Facebook's class names are
// obfuscated and churn hard, so this parser anchors ONLY on structural, long-lived signals: the
// /messages/t/<id>/ thread anchors (a thread's STABLE id lives in its href, unlike the display name),
// the email login field for the signed-out state, and Messenger's "unread" aria-label / screen-reader
// "Unread" text for the unread signal. Exact selectors will need live tuning against the operator's
// real DOM — that is surfaced as drift, never faked.

export const FACEBOOK_SELECTORS = {
  inboxUrl: 'https://www.facebook.com/messages/',
  // Signed-out surfaces the login form; its email field is a stable, unlocalized hook.
  loginEmailInput: 'input[name="email"]',
  // A Messenger thread is a link to /messages/t/<threadId>/ — the href is the one stable per-thread key.
  threadAnchor: 'a[href^="/messages/t/"]',
  // The conversation list lives in a role="grid" / role="navigation" region; presence (signed-in, on
  // the inbox) is the app signal.
  threadListRole: '[role="grid"], [role="navigation"], [role="list"]',
  // Messenger renders a visually-hidden "Unread" label / "unread" aria-label on unread threads.
  unreadText: 'Unread',
  // The message composer in an open thread (contenteditable), for the governed send.
  composer: 'div[contenteditable="true"][role="textbox"], textarea[placeholder]',
} as const;

export interface RawFacebookThreadRow {
  /** The /messages/t/<id>/ path — the stable thread key. */
  threadPath: string | null;
  /** Display name(s) found in the row (first is the thread title). */
  title: string | null;
  /** Last-message preview text, when readable. */
  preview: string | null;
  /** The row carried Messenger's "unread" aria-label / "Unread" screen-reader marker. */
  unread: boolean;
  /** A group thread (Messenger names them "X, Y and N others" or shows a group indicator). */
  isGroup: boolean;
}

export interface FacebookUnreadThread {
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

/** Pure page-state classifier over captured HTML — fixture-testable auth truth. Signed-in when the
 *  Messenger thread anchors are present; the login form (email field, a /login redirect, or the
 *  "log into facebook" prompt) is SIGNED_OUT. */
export function facebookHtmlAuthState(html: string): 'AUTHENTICATED' | 'SIGNED_OUT' | 'UNKNOWN' {
  if (/href="\/messages\/t\//.test(html)) return 'AUTHENTICATED';
  if (/name="email"/.test(html) || /\/login/.test(html) || /log into facebook/i.test(html)) return 'SIGNED_OUT';
  return 'UNKNOWN';
}

/** The pure boolean the live deep-check reduces to (kept separate so it is fixture-testable). */
export function facebookAuthFromFlags(flags: { loginForm: boolean; threadAnchors: boolean }): boolean {
  return flags.threadAnchors && !flags.loginForm;
}

/** DEEP authentication check on the live page. Fails closed (false) on any error. */
export async function facebookPageAuthenticated(page: unknown): Promise<boolean> {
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
      { loginEmailInput: FACEBOOK_SELECTORS.loginEmailInput, threadAnchor: FACEBOOK_SELECTORS.threadAnchor },
    );
    return facebookAuthFromFlags(flags);
  } catch {
    return false;
  }
}

/** READ-ONLY capture of the inbox body's outerHTML ('' when absent — caller names the drift). */
export async function readFacebookThreadListHtml(page: unknown): Promise<string> {
  const p = page as any;
  try {
    const html = await p.evaluate((sel: string) => {
      const g: any = globalThis as any;
      // Prefer the thread-list container; fall back to the whole document body so a container-class
      // churn degrades to "parse the body" rather than an empty read.
      const el = g.document.querySelector(sel) || g.document.body;
      return el ? String(el.outerHTML) : '';
    }, FACEBOOK_SELECTORS.threadListRole);
    return typeof html === 'string' ? html : '';
  } catch {
    return '';
  }
}

/**
 * PURE thread-row extraction from the inbox HTML. Splits on the /messages/t/<id>/ anchors — the one
 * stable per-thread hook — and reads each thread's title, preview and unread marker from the anchor's
 * chunk. Fails closed: no anchors is a named FACEBOOK_DOM_DRIFT, never an empty success.
 */
export function extractThreadRowsFromHtml(html: string): { rows: RawFacebookThreadRow[]; drift: string[] } {
  if (!html || !html.trim()) {
    return { rows: [], drift: ['FACEBOOK_DOM_DRIFT: empty inbox HTML — the thread list was not captured (page still loading, signed out, or the container drifted)'] };
  }
  if (!/href="\/messages\/t\//.test(html)) {
    const signedOut = /name="email"/.test(html) || /\/login/.test(html) || /log into facebook/i.test(html);
    return { rows: [], drift: [signedOut
      ? 'FACEBOOK_DOM_DRIFT: no Messenger thread anchors — the page is the signed-out login screen'
      : 'FACEBOOK_DOM_DRIFT: no /messages/t/ thread anchors found in the inbox HTML'] };
  }
  // Chunk by anchor: everything from one /messages/t/ anchor up to the next belongs to that thread.
  const parts = html.split(/(?=<a[^>]*href="\/messages\/t\/)/);
  const rows: RawFacebookThreadRow[] = [];
  for (const chunk of parts) {
    const pathMatch = /href="(\/messages\/t\/[^"]+?)"/.exec(chunk);
    if (!pathMatch) continue;
    const threadPath = normalizeThreadPath(pathMatch[1] ?? '');
    // Names: Messenger carries the thread name in a span; take the first non-empty visible span.
    const spanTexts = [...chunk.matchAll(/<span[^>]*>([^<][^<]*)<\/span>/g)]
      .map((m) => decodeEntities((m[1] ?? '').trim()))
      .filter((t) => t && t.toLowerCase() !== FACEBOOK_SELECTORS.unreadText.toLowerCase());
    const title = spanTexts[0] ?? null;
    const preview = spanTexts.length >= 2 ? (spanTexts[spanTexts.length - 1] ?? null) : null;
    const unread = new RegExp(`>\\s*${FACEBOOK_SELECTORS.unreadText}\\s*<`, 'i').test(chunk)
      || /aria-label="[^"]*unread[^"]*"/i.test(chunk);
    const isGroup = / and \d+ others?\b/i.test(title ?? '') || /,\s+[^,]+,/.test(title ?? '');
    rows.push({ threadPath, title, preview, unread, isGroup });
  }
  if (rows.length === 0) {
    return { rows: [], drift: ['FACEBOOK_DOM_DRIFT: /messages/t/ anchors present but no rows parsed — the row markup drifted'] };
  }
  return { rows, drift: [] };
}

/** Normalize a thread href to a stable key: keep just the /messages/t/<id>/ path (drop query/hash). */
export function normalizeThreadPath(href: string): string {
  const m = /\/messages\/t\/([^/?#"']+)/.exec(href);
  return m ? `/messages/t/${m[1]}/` : href;
}

/**
 * PURE normalization: keep only UNREAD threads, carry the stable thread path + title + preview. A
 * thread with an unread marker but no readable title is DRIFT, not a silent skip.
 */
export function parseUnreadThreads(rows: RawFacebookThreadRow[]): { threads: FacebookUnreadThread[]; drift: string[] } {
  const threads: FacebookUnreadThread[] = [];
  const drift: string[] = [];
  for (const row of rows) {
    if (!row.unread) continue; // read thread — not the watcher's business
    if (!row.threadPath) { drift.push('FACEBOOK_DOM_DRIFT: an unread thread has no /messages/t/ path'); continue; }
    if (!row.title) { drift.push(`FACEBOOK_DOM_DRIFT: unread thread ${row.threadPath} has no readable title span`); continue; }
    threads.push({ threadPath: row.threadPath, title: row.title, preview: (row.preview ?? '').trim(), isGroup: row.isGroup });
  }
  return { threads, drift };
}

/**
 * THE GOVERNED SEND — open a Messenger thread by its stable path and post ONE message. Only ever
 * called through driveGovernedWrite, i.e. behind the operator's explicit release; ok:true only after
 * the composer accepted the text and it appears sent. Fails closed with named drift on every miss.
 * NOTE: the exact composer/verify selectors will need live tuning against Messenger's real DOM.
 */
export async function sendFacebookMessage(page: unknown, threadPath: string, message: string): Promise<{ ok: boolean; landedUrl?: string | null; reason?: string }> {
  const p = page as any;
  const path = normalizeThreadPath(threadPath);
  if (!path.startsWith('/messages/t/')) return { ok: false, reason: `FACEBOOK_SEND_DRIFT: refusing to send — "${threadPath}" is not a /messages/t/ thread path` };
  if (!message.trim()) return { ok: false, reason: 'FACEBOOK_SEND_DRIFT: refusing to send an empty message' };
  try {
    await p.goto(`https://www.facebook.com${path}`, { waitUntil: 'domcontentloaded', timeout: 30_000 });
    const composer = p.locator(FACEBOOK_SELECTORS.composer).first();
    if (!(await composer.count())) return { ok: false, reason: 'FACEBOOK_SEND_DRIFT: message composer not found in the open thread' };
    await composer.click({ timeout: 6_000 });
    await composer.fill(message, { timeout: 6_000 });
    await p.keyboard.press('Enter');
    // Verify the text now appears in the thread (the sent bubble). Fails closed if not seen.
    const seen = await p.locator(`text=${cssTextValue(message.slice(0, 40))}`).first().count().catch(() => 0);
    if (!seen) return { ok: false, reason: 'FACEBOOK_SEND_DRIFT: sent text did not appear in the thread — treat as NOT sent' };
    const landedUrl = await p.url?.().catch(() => null) ?? null;
    return { ok: true, landedUrl };
  } catch (error) {
    return { ok: false, reason: `FACEBOOK_SEND_DRIFT: ${error instanceof Error ? error.message : String(error)}` };
  }
}

function cssTextValue(value: string): string {
  return value.replace(/"/g, '\\"');
}
