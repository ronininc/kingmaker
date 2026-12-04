// LINKEDIN MESSAGING WEB (DMs) DOM — the parsing lane for the LinkedIn inbound connector, mirroring
// the proven Instagram/Facebook lanes (instagram-web-dom.ts, facebook-web-dom.ts): pure classifiers +
// extractors over captured HTML, so the live watcher AND the fixture probes feed HTML through the
// SAME functions — what the fixtures prove is exactly what production runs. Everything fails CLOSED
// with a named LINKEDIN_DOM_DRIFT; a missing pane or zero threads is drift, never an empty success.
//
// PORTAL approach (operator's choice): the operator signs in once at linkedin.com/messaging/ inside
// the governed window; the watcher reads the thread list READ-ONLY. LinkedIn's class names are
// hashed/obfuscated and churn, so this parser anchors ONLY on structural, long-lived signals: the
// /messaging/thread/<id>/ thread anchors (a thread's STABLE id lives in its href, unlike the display
// name), the session_key login field for the signed-out state, and LinkedIn's "unread" aria-label /
// screen-reader "Unread" text for the unread signal. Exact selectors will need live tuning against the
// operator's real DOM — that is surfaced as drift, never faked.

export const LINKEDIN_SELECTORS = {
  inboxUrl: 'https://www.linkedin.com/messaging/',
  // Signed-out surfaces the login form; its session_key field is a stable, unlocalized hook.
  loginSessionInput: 'input[name="session_key"]',
  // A messaging thread is a link to /messaging/thread/<threadId>/ — the href is the one stable per-thread key.
  threadAnchor: 'a[href^="/messaging/thread/"]',
  // The conversation list lives in the .msg-conversations-container / a role="list" region; presence
  // (signed-in, on the inbox) is the app signal.
  threadListRole: '[role="list"], .msg-conversations-container, main',
  // LinkedIn renders a visually-hidden "Unread" label / "unread" aria-label on unread conversations.
  unreadText: 'Unread',
  // The message composer in an open thread (contenteditable), for the governed send.
  composer: 'div[contenteditable="true"][role="textbox"], div.msg-form__contenteditable',
} as const;

export interface RawLinkedinThreadRow {
  /** The /messaging/thread/<id>/ path — the stable thread key. */
  threadPath: string | null;
  /** Display name(s) found in the row (first is the thread title). */
  title: string | null;
  /** Last-message preview text, when readable. */
  preview: string | null;
  /** The row carried LinkedIn's "unread" aria-label / "Unread" screen-reader marker. */
  unread: boolean;
  /** A group thread (LinkedIn names group messages with multiple participants). */
  isGroup: boolean;
}

export interface LinkedinUnreadThread {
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
 *  messaging thread anchors are present; the login form (session_key field, a /uas/login or /login
 *  redirect, or a "sign in" prompt) is SIGNED_OUT. */
export function linkedinHtmlAuthState(html: string): 'AUTHENTICATED' | 'SIGNED_OUT' | 'UNKNOWN' {
  if (/href="\/messaging\/thread\//.test(html)) return 'AUTHENTICATED';
  if (/name="session_key"/.test(html) || /\/uas\/login/.test(html) || /\/login\b/.test(html) || /sign in/i.test(html)) return 'SIGNED_OUT';
  return 'UNKNOWN';
}

/** The pure boolean the live deep-check reduces to (kept separate so it is fixture-testable). */
export function linkedinAuthFromFlags(flags: { loginForm: boolean; threadAnchors: boolean }): boolean {
  return flags.threadAnchors && !flags.loginForm;
}

/** DEEP authentication check on the live page. Fails closed (false) on any error. */
export async function linkedinPageAuthenticated(page: unknown): Promise<boolean> {
  const p = page as any;
  try {
    const flags = await p.evaluate(
      (sel: { loginSessionInput: string; threadAnchor: string }) => {
        const g: any = globalThis as any;
        return {
          loginForm: Boolean(g.document.querySelector(sel.loginSessionInput)),
          threadAnchors: Boolean(g.document.querySelector(sel.threadAnchor)),
        };
      },
      { loginSessionInput: LINKEDIN_SELECTORS.loginSessionInput, threadAnchor: LINKEDIN_SELECTORS.threadAnchor },
    );
    return linkedinAuthFromFlags(flags);
  } catch {
    return false;
  }
}

/** READ-ONLY capture of the inbox body's outerHTML ('' when absent — caller names the drift). */
export async function readLinkedinThreadListHtml(page: unknown): Promise<string> {
  const p = page as any;
  try {
    const html = await p.evaluate((sel: string) => {
      const g: any = globalThis as any;
      // Prefer the thread-list container; fall back to the whole document body so a container-class
      // churn degrades to "parse the body" rather than an empty read.
      const el = g.document.querySelector(sel) || g.document.body;
      return el ? String(el.outerHTML) : '';
    }, LINKEDIN_SELECTORS.threadListRole);
    return typeof html === 'string' ? html : '';
  } catch {
    return '';
  }
}

/**
 * PURE thread-row extraction from the inbox HTML. Splits on the /messaging/thread/<id>/ anchors — the
 * one stable per-thread hook — and reads each thread's title, preview and unread marker from the
 * anchor's chunk. Fails closed: no anchors is a named LINKEDIN_DOM_DRIFT, never an empty success.
 */
export function extractThreadRowsFromHtml(html: string): { rows: RawLinkedinThreadRow[]; drift: string[] } {
  if (!html || !html.trim()) {
    return { rows: [], drift: ['LINKEDIN_DOM_DRIFT: empty inbox HTML — the thread list was not captured (page still loading, signed out, or the container drifted)'] };
  }
  if (!/href="\/messaging\/thread\//.test(html)) {
    const signedOut = /name="session_key"/.test(html) || /\/uas\/login/.test(html) || /\/login\b/.test(html) || /sign in/i.test(html);
    return { rows: [], drift: [signedOut
      ? 'LINKEDIN_DOM_DRIFT: no messaging thread anchors — the page is the signed-out login screen'
      : 'LINKEDIN_DOM_DRIFT: no /messaging/thread/ thread anchors found in the inbox HTML'] };
  }
  // Chunk by anchor: everything from one /messaging/thread/ anchor up to the next belongs to that thread.
  const parts = html.split(/(?=<a[^>]*href="\/messaging\/thread\/)/);
  const rows: RawLinkedinThreadRow[] = [];
  for (const chunk of parts) {
    const pathMatch = /href="(\/messaging\/thread\/[^"]+?)"/.exec(chunk);
    if (!pathMatch) continue;
    const threadPath = normalizeThreadPath(pathMatch[1] ?? '');
    // Names: LinkedIn carries the thread name in a span; take the first non-empty visible span.
    const spanTexts = [...chunk.matchAll(/<span[^>]*>([^<][^<]*)<\/span>/g)]
      .map((m) => decodeEntities((m[1] ?? '').trim()))
      .filter((t) => t && t.toLowerCase() !== LINKEDIN_SELECTORS.unreadText.toLowerCase());
    const title = spanTexts[0] ?? null;
    const preview = spanTexts.length >= 2 ? (spanTexts[spanTexts.length - 1] ?? null) : null;
    // Unread signal: LinkedIn exposes either an aria-label containing "unread", a bold/notification
    // indicator, or a screen-reader "Unread" text. The bold indicator is a hashed class and will need
    // live tuning; the aria-label + screen-reader text are the stable hooks anchored here.
    const unread = new RegExp(`>\\s*${LINKEDIN_SELECTORS.unreadText}\\s*<`, 'i').test(chunk)
      || /aria-label="[^"]*unread[^"]*"/i.test(chunk);
    const isGroup = / and \d+ others?\b/i.test(title ?? '') || /,\s+[^,]+,/.test(title ?? '');
    rows.push({ threadPath, title, preview, unread, isGroup });
  }
  if (rows.length === 0) {
    return { rows: [], drift: ['LINKEDIN_DOM_DRIFT: /messaging/thread/ anchors present but no rows parsed — the row markup drifted'] };
  }
  return { rows, drift: [] };
}

/** Normalize a thread href to a stable key: keep just the /messaging/thread/<id>/ path (drop query/hash). */
export function normalizeThreadPath(href: string): string {
  const m = /\/messaging\/thread\/([^/?#"']+)/.exec(href);
  return m ? `/messaging/thread/${m[1]}/` : href;
}

/**
 * PURE normalization: keep only UNREAD threads, carry the stable thread path + title + preview. A
 * thread with an unread marker but no readable title is DRIFT, not a silent skip.
 */
export function parseUnreadThreads(rows: RawLinkedinThreadRow[]): { threads: LinkedinUnreadThread[]; drift: string[] } {
  const threads: LinkedinUnreadThread[] = [];
  const drift: string[] = [];
  for (const row of rows) {
    if (!row.unread) continue; // read thread — not the watcher's business
    if (!row.threadPath) { drift.push('LINKEDIN_DOM_DRIFT: an unread thread has no /messaging/thread/ path'); continue; }
    if (!row.title) { drift.push(`LINKEDIN_DOM_DRIFT: unread thread ${row.threadPath} has no readable title span`); continue; }
    threads.push({ threadPath: row.threadPath, title: row.title, preview: (row.preview ?? '').trim(), isGroup: row.isGroup });
  }
  return { threads, drift };
}

/**
 * THE GOVERNED SEND — open a messaging thread by its stable path and post ONE message. Only ever
 * called through driveGovernedWrite, i.e. behind the operator's explicit release; ok:true only after
 * the composer accepted the text and it appears sent. Fails closed with named drift on every miss.
 * NOTE: the exact composer/verify selectors will need live tuning against LinkedIn's real DOM.
 */
export async function sendLinkedinMessage(page: unknown, threadPath: string, message: string): Promise<{ ok: boolean; landedUrl?: string | null; reason?: string }> {
  const p = page as any;
  const path = normalizeThreadPath(threadPath);
  if (!path.startsWith('/messaging/thread/')) return { ok: false, reason: `LINKEDIN_SEND_DRIFT: refusing to send — "${threadPath}" is not a /messaging/thread/ thread path` };
  if (!message.trim()) return { ok: false, reason: 'LINKEDIN_SEND_DRIFT: refusing to send an empty message' };
  try {
    await p.goto(`https://www.linkedin.com${path}`, { waitUntil: 'domcontentloaded', timeout: 30_000 });
    const composer = p.locator(LINKEDIN_SELECTORS.composer).first();
    if (!(await composer.count())) return { ok: false, reason: 'LINKEDIN_SEND_DRIFT: message composer not found in the open thread' };
    await composer.click({ timeout: 6_000 });
    await composer.fill(message, { timeout: 6_000 });
    await p.keyboard.press('Enter');
    // Verify the text now appears in the thread (the sent bubble). Fails closed if not seen.
    const seen = await p.locator(`text=${cssTextValue(message.slice(0, 40))}`).first().count().catch(() => 0);
    if (!seen) return { ok: false, reason: 'LINKEDIN_SEND_DRIFT: sent text did not appear in the thread — treat as NOT sent' };
    const landedUrl = await p.url?.().catch(() => null) ?? null;
    return { ok: true, landedUrl };
  } catch (error) {
    return { ok: false, reason: `LINKEDIN_SEND_DRIFT: ${error instanceof Error ? error.message : String(error)}` };
  }
}

function cssTextValue(value: string): string {
  return value.replace(/"/g, '\\"');
}
