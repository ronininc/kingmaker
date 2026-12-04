// X (Twitter DMs) WEB DOM — the parsing lane for the X inbound connector, mirroring the proven
// Instagram lane (instagram-web-dom.ts): pure classifiers + extractors over captured HTML, so the
// live watcher AND the fixture probes feed HTML through the SAME functions — what the fixtures prove
// is exactly what production runs. Everything fails CLOSED with a named X_DOM_DRIFT; a missing pane
// or zero threads is drift, never an empty success.
//
// PORTAL approach (operator's choice): the operator signs in once at x.com/messages inside the
// governed window; the watcher reads the conversation list READ-ONLY. X's class names are obfuscated
// and churn, so this parser anchors ONLY on structural, long-lived signals: the /messages/<id>
// conversation anchors (a conversation's STABLE id — a numeric-dash pair like 123-456 for a 1:1, or a
// numeric group id — lives in its href, unlike the display name), the login username field for the
// signed-out state, and X's screen-reader "Unread" label / aria-label for the unread signal. Exact
// selectors will need live tuning against the operator's real DOM — that is surfaced as drift, never
// faked.

export const X_SELECTORS = {
  inboxUrl: 'https://x.com/messages',
  // Signed-out surfaces the login flow; its username field (name="text") is the stable hook X uses on
  // the /i/flow/login screen. We also treat a /login or /i/flow/login redirect as signed-out.
  loginUsernameInput: 'input[name="text"]',
  // A DM conversation is a link to /messages/<conversationId> — the href is the one stable per-thread
  // key. The id is numeric (a `<uid>-<uid>` dash pair for 1:1, or a numeric group id), which lets us
  // tell real conversations apart from routes like /messages/compose or /messages/requests.
  threadAnchor: 'a[href^="/messages/"]',
  // The conversation list lives inside the messages timeline region; presence (signed-in, on
  // /messages) is the app signal. Falls back to the document body when the container class churns.
  threadListRole: '[data-testid="DmScrollerContainer"], section[role="region"][aria-label], [role="region"]',
  // X marks a row's unread state with an aria-label containing "Unread" and/or a screen-reader label;
  // the row itself often carries data-testid="conversation".
  unreadText: 'Unread',
  conversationRowTestId: 'conversation',
  // The DM composer in an open conversation, for the governed send.
  composer: 'div[data-testid="dmComposerTextInput"], div[contenteditable="true"][role="textbox"]',
} as const;

export interface RawXThreadRow {
  /** The /messages/<id> path — the stable thread key. */
  threadPath: string | null;
  /** Display name(s) found in the row (first is the conversation title). */
  title: string | null;
  /** Last-message preview text, when readable. */
  preview: string | null;
  /** The row carried X's "Unread" marker (screen-reader text or aria-label). */
  unread: boolean;
  /** A group DM (X names them with multiple participants, e.g. "Alice, Bob and 2 others"). */
  isGroup: boolean;
}

export interface XUnreadThread {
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
 *  /messages/<id> conversation anchors are present; the login username field (or a /i/flow/login or
 *  /login redirect, or the "sign in to X" prompt) is SIGNED_OUT. Authenticated is checked FIRST so a
 *  page that has both (rare) reads as signed-in. */
export function xHtmlAuthState(html: string): 'AUTHENTICATED' | 'SIGNED_OUT' | 'UNKNOWN' {
  if (/href="\/messages\/\d/.test(html)) return 'AUTHENTICATED';
  if (/name="text"/.test(html) || /\/i\/flow\/login/.test(html) || /\/login\b/.test(html) || /sign in to x/i.test(html)) return 'SIGNED_OUT';
  return 'UNKNOWN';
}

/** The pure boolean the live deep-check reduces to (kept separate so it is fixture-testable). */
export function xAuthFromFlags(flags: { loginForm: boolean; threadAnchors: boolean }): boolean {
  return flags.threadAnchors && !flags.loginForm;
}

/** DEEP authentication check on the live page. Fails closed (false) on any error. */
export async function xPageAuthenticated(page: unknown): Promise<boolean> {
  const p = page as any;
  try {
    const flags = await p.evaluate(
      (sel: { loginUsernameInput: string; threadAnchor: string }) => {
        const g: any = globalThis as any;
        // A real conversation anchor has a digit right after /messages/ (routes like /messages/compose
        // do not) — filter to those so compose/requests routes are not mistaken for a live inbox.
        const anchors = Array.from(g.document.querySelectorAll(sel.threadAnchor)) as any[];
        const hasConversation = anchors.some((a) => /\/messages\/\d/.test(String(a.getAttribute('href') || '')));
        return {
          loginForm: Boolean(g.document.querySelector(sel.loginUsernameInput)),
          threadAnchors: hasConversation,
        };
      },
      { loginUsernameInput: X_SELECTORS.loginUsernameInput, threadAnchor: X_SELECTORS.threadAnchor },
    );
    return xAuthFromFlags(flags);
  } catch {
    return false;
  }
}

/** READ-ONLY capture of the messages column's outerHTML ('' when absent — caller names the drift). */
export async function readXThreadListHtml(page: unknown): Promise<string> {
  const p = page as any;
  try {
    const html = await p.evaluate((sel: string) => {
      const g: any = globalThis as any;
      // Prefer the conversation-list container; fall back to the whole document body so a
      // container-class churn degrades to "parse the body" rather than an empty read.
      const el = g.document.querySelector(sel) || g.document.body;
      return el ? String(el.outerHTML) : '';
    }, X_SELECTORS.threadListRole);
    return typeof html === 'string' ? html : '';
  } catch {
    return '';
  }
}

/**
 * PURE thread-row extraction from the messages HTML. Splits on the /messages/<id> conversation
 * anchors — the one stable per-thread hook — and reads each conversation's title, preview and unread
 * marker from the anchor's chunk. Fails closed: no anchors is a named X_DOM_DRIFT, never an empty
 * success.
 */
export function extractXThreadRowsFromHtml(html: string): { rows: RawXThreadRow[]; drift: string[] } {
  if (!html || !html.trim()) {
    return { rows: [], drift: ['X_DOM_DRIFT: empty messages HTML — the conversation list was not captured (page still loading, signed out, or the container drifted)'] };
  }
  if (!/href="\/messages\/\d/.test(html)) {
    const signedOut = /name="text"/.test(html) || /\/i\/flow\/login/.test(html) || /\/login\b/.test(html) || /sign in to x/i.test(html);
    return { rows: [], drift: [signedOut
      ? 'X_DOM_DRIFT: no DM conversation anchors — the page is the signed-out login screen'
      : 'X_DOM_DRIFT: no /messages/<id> conversation anchors found in the messages HTML'] };
  }
  // Chunk by anchor: everything from one /messages/<id> anchor up to the next belongs to that
  // conversation. The digit after /messages/ excludes routes like /messages/compose.
  const parts = html.split(/(?=<a[^>]*href="\/messages\/\d)/);
  const rows: RawXThreadRow[] = [];
  for (const chunk of parts) {
    const pathMatch = /href="(\/messages\/\d[^"]*)"/.exec(chunk);
    if (!pathMatch) continue;
    const threadPath = normalizeThreadPath(pathMatch[1] ?? '');
    if (!/^\/messages\/\d/.test(threadPath)) continue; // defensive — only real conversation ids
    // Names: X carries the display name in a span; take the first non-empty visible span that is not
    // the "Unread" screen-reader marker.
    const spanTexts = [...chunk.matchAll(/<span[^>]*>([^<][^<]*)<\/span>/g)]
      .map((m) => decodeEntities((m[1] ?? '').trim()))
      .filter((t) => t && t.toLowerCase() !== X_SELECTORS.unreadText.toLowerCase());
    const title = spanTexts[0] ?? null;
    const preview = spanTexts.length >= 2 ? (spanTexts[spanTexts.length - 1] ?? null) : null;
    const unread = new RegExp(`>\\s*${X_SELECTORS.unreadText}\\s*<`, 'i').test(chunk)
      || /aria-label="[^"]*unread[^"]*"/i.test(chunk);
    const isGroup = / and \d+ others?\b/i.test(title ?? '')
      || /&\s*\d+\s+others?/i.test(title ?? '')
      || /,\s+[^,]+,/.test(title ?? '');
    rows.push({ threadPath, title, preview, unread, isGroup });
  }
  if (rows.length === 0) {
    return { rows: [], drift: ['X_DOM_DRIFT: /messages/<id> anchors present but no rows parsed — the row markup drifted'] };
  }
  return { rows, drift: [] };
}

/** Normalize a conversation href to a stable key: keep just the /messages/<id> path (drop query/hash
 *  and any trailing segment). The id is numeric with optional dashes (a `<uid>-<uid>` 1:1 pair or a
 *  numeric group id), so routes like /messages/compose never normalize to a conversation key. */
export function normalizeThreadPath(href: string): string {
  const m = /\/messages\/(\d[\d-]*)/.exec(href);
  return m ? `/messages/${m[1]}` : href;
}

/**
 * PURE normalization: keep only UNREAD conversations, carry the stable thread path + title + preview.
 * A conversation with an unread marker but no readable title is DRIFT, not a silent skip.
 */
export function parseUnreadThreads(rows: RawXThreadRow[]): { threads: XUnreadThread[]; drift: string[] } {
  const threads: XUnreadThread[] = [];
  const drift: string[] = [];
  for (const row of rows) {
    if (!row.unread) continue; // read conversation — not the watcher's business
    if (!row.threadPath) { drift.push('X_DOM_DRIFT: an unread conversation has no /messages/ path'); continue; }
    if (!row.title) { drift.push(`X_DOM_DRIFT: unread conversation ${row.threadPath} has no readable title span`); continue; }
    threads.push({ threadPath: row.threadPath, title: row.title, preview: (row.preview ?? '').trim(), isGroup: row.isGroup });
  }
  return { threads, drift };
}

/**
 * THE GOVERNED SEND — open a DM conversation by its stable path and post ONE message. Only ever called
 * through driveGovernedWrite, i.e. behind the operator's explicit release; ok:true only after the
 * composer accepted the text and it appears sent. Fails closed with named drift on every miss.
 * NOTE: the exact composer/verify selectors will need live tuning against X's real DOM.
 */
export async function sendXMessage(page: unknown, threadPath: string, message: string): Promise<{ ok: boolean; landedUrl?: string | null; reason?: string }> {
  const p = page as any;
  const path = normalizeThreadPath(threadPath);
  // Guard on the full conversation-id shape, not just the /messages/ prefix, so routes like
  // /messages/compose or a bare non-thread id are refused WITHOUT touching a page.
  if (!/^\/messages\/\d[\d-]*$/.test(path)) return { ok: false, reason: `X_SEND_DRIFT: refusing to send — "${threadPath}" is not a /messages/<id> thread path` };
  if (!message.trim()) return { ok: false, reason: 'X_SEND_DRIFT: refusing to send an empty message' };
  try {
    await p.goto(`https://x.com${path}`, { waitUntil: 'domcontentloaded', timeout: 30_000 });
    const composer = p.locator(X_SELECTORS.composer).first();
    if (!(await composer.count())) return { ok: false, reason: 'X_SEND_DRIFT: DM composer not found in the open conversation' };
    await composer.click({ timeout: 6_000 });
    await composer.fill(message, { timeout: 6_000 });
    await p.keyboard.press('Enter');
    // Verify the text now appears in the conversation (the sent bubble). Fails closed if not seen.
    const seen = await p.locator(`text=${cssTextValue(message.slice(0, 40))}`).first().count().catch(() => 0);
    if (!seen) return { ok: false, reason: 'X_SEND_DRIFT: sent text did not appear in the conversation — treat as NOT sent' };
    const landedUrl = await p.url?.().catch(() => null) ?? null;
    return { ok: true, landedUrl };
  } catch (error) {
    return { ok: false, reason: `X_SEND_DRIFT: ${error instanceof Error ? error.message : String(error)}` };
  }
}

function cssTextValue(value: string): string {
  return value.replace(/"/g, '\\"');
}
