// NEXTDOOR WEB (messages) DOM — the parsing lane for the Nextdoor inbound connector, mirroring the
// proven Instagram/Facebook lanes (instagram-web-dom.ts / facebook-web-dom.ts): pure classifiers +
// extractors over captured HTML, so the live watcher AND the fixture probes feed HTML through the
// SAME functions — what the fixtures prove is exactly what production runs. Everything fails CLOSED
// with a named NEXTDOOR_DOM_DRIFT; a missing pane or zero threads is drift, never an empty success.
//
// PORTAL approach (operator's choice): the operator signs in once at nextdoor.com inside the governed
// window; the watcher reads the message inbox (nextdoor.com/inbox) READ-ONLY. Nextdoor's class names
// are obfuscated and churn, so this parser anchors ONLY on structural, long-lived signals: the
// conversation anchors — /inbox/<id>/ (the message inbox surface) or /messages/<id>/ (the alternate
// business-messages surface); a thread's STABLE id lives in its href, unlike the display name — the
// email login field for the signed-out state, and Nextdoor's "unread" aria-label / screen-reader
// "Unread" text for the unread signal. Exact selectors will need live tuning against the operator's
// real DOM — that is surfaced as drift, never faked.
//
// LIVE-TUNING NOTES (honest DOM fragility):
//   • Anchor: a[href^="/inbox/"] with an id segment, OR a[href*="/messages/"] with an id. The bare
//     /inbox/ index (no id) is NOT a thread; a non-conversation inbox sub-page (e.g. /inbox/archived/)
//     would currently be picked up as a row — if Nextdoor exposes such sub-paths, this anchor needs
//     tightening against the operator's real inbox (surfaced as an extra row / bad title → drift).
//   • Unread: anchored on the "Unread" screen-reader text / aria-label. If Nextdoor marks unread ONLY
//     with a visual bold/badge (obfuscated class, no aria), that unread signal needs live tuning —
//     the watcher would then see zero unread rather than inventing one.
//   • Signed-out: the login form's email field / a /login redirect / a "log in to Nextdoor" prompt.

export const NEXTDOOR_SELECTORS = {
  inboxUrl: 'https://nextdoor.com/inbox/',
  // Signed-out surfaces the login form; its email field is a stable, unlocalized hook.
  loginEmailInput: 'input[name="email"]',
  // A Nextdoor conversation is a link to /inbox/<id>/ (message inbox) or /messages/<id>/ (alternate
  // business-messages surface) — the href is the one stable per-thread key.
  threadAnchor: 'a[href^="/inbox/"], a[href*="/messages/"]',
  // The inbox conversation list lives in a role="list" / role="grid" / role="navigation" region;
  // presence (signed-in, on the inbox) is the app signal.
  threadListRole: '[role="list"], [role="grid"], [role="navigation"]',
  // Nextdoor renders a visually-hidden "Unread" label / "unread" aria-label on unread conversations.
  unreadText: 'Unread',
  // The message composer in an open conversation (contenteditable/textarea), for the governed send.
  composer: 'div[contenteditable="true"][role="textbox"], textarea[placeholder]',
} as const;

export interface RawNextdoorThreadRow {
  /** The /inbox/<id>/ or /messages/<id>/ path — the stable thread key. */
  threadPath: string | null;
  /** Display name(s) found in the row (first is the thread title). */
  title: string | null;
  /** Last-message preview text, when readable. */
  preview: string | null;
  /** The row carried Nextdoor's "unread" aria-label / "Unread" screen-reader marker. */
  unread: boolean;
  /** A group / neighbor-group thread (Nextdoor names them "X, Y and N others" or shows a group indicator). */
  isGroup: boolean;
}

export interface NextdoorUnreadThread {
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

/** Matches a Nextdoor conversation href (with a real id segment after /inbox/ or /messages/) — the
 *  bare /inbox/ index (no id) is deliberately NOT matched. */
const THREAD_HREF = /href="\/(?:inbox|messages)\/[^"/][^"]*"/;

/** Pure page-state classifier over captured HTML — fixture-testable auth truth. Signed-in when the
 *  conversation anchors are present; the login form (email field, a /login redirect, or the
 *  "log in to Nextdoor" prompt) is SIGNED_OUT. */
export function nextdoorHtmlAuthState(html: string): 'AUTHENTICATED' | 'SIGNED_OUT' | 'UNKNOWN' {
  if (THREAD_HREF.test(html)) return 'AUTHENTICATED';
  if (/name="email"/.test(html) || /\/login/.test(html) || /log in to nextdoor/i.test(html)) return 'SIGNED_OUT';
  return 'UNKNOWN';
}

/** The pure boolean the live deep-check reduces to (kept separate so it is fixture-testable). */
export function nextdoorAuthFromFlags(flags: { loginForm: boolean; threadAnchors: boolean }): boolean {
  return flags.threadAnchors && !flags.loginForm;
}

/** DEEP authentication check on the live page. Fails closed (false) on any error. */
export async function nextdoorPageAuthenticated(page: unknown): Promise<boolean> {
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
      { loginEmailInput: NEXTDOOR_SELECTORS.loginEmailInput, threadAnchor: NEXTDOOR_SELECTORS.threadAnchor },
    );
    return nextdoorAuthFromFlags(flags);
  } catch {
    return false;
  }
}

/** READ-ONLY capture of the inbox body's outerHTML ('' when absent — caller names the drift). */
export async function readNextdoorThreadListHtml(page: unknown): Promise<string> {
  const p = page as any;
  try {
    const html = await p.evaluate((sel: string) => {
      const g: any = globalThis as any;
      // Prefer the conversation-list container; fall back to the whole document body so a
      // container-class churn degrades to "parse the body" rather than an empty read.
      const el = g.document.querySelector(sel) || g.document.body;
      return el ? String(el.outerHTML) : '';
    }, NEXTDOOR_SELECTORS.threadListRole);
    return typeof html === 'string' ? html : '';
  } catch {
    return '';
  }
}

/**
 * PURE thread-row extraction from the inbox HTML. Splits on the /inbox/<id>/ or /messages/<id>/
 * anchors — the one stable per-thread hook — and reads each thread's title, preview and unread
 * marker from the anchor's chunk. Fails closed: no anchors is a named NEXTDOOR_DOM_DRIFT, never an
 * empty success.
 */
export function extractThreadRowsFromHtml(html: string): { rows: RawNextdoorThreadRow[]; drift: string[] } {
  if (!html || !html.trim()) {
    return { rows: [], drift: ['NEXTDOOR_DOM_DRIFT: empty inbox HTML — the thread list was not captured (page still loading, signed out, or the container drifted)'] };
  }
  if (!THREAD_HREF.test(html)) {
    const signedOut = /name="email"/.test(html) || /\/login/.test(html) || /log in to nextdoor/i.test(html);
    return { rows: [], drift: [signedOut
      ? 'NEXTDOOR_DOM_DRIFT: no conversation anchors — the page is the signed-out login screen'
      : 'NEXTDOOR_DOM_DRIFT: no /inbox/ or /messages/ conversation anchors found in the inbox HTML'] };
  }
  // Chunk by anchor: everything from one /inbox/ or /messages/ anchor up to the next belongs to that thread.
  const parts = html.split(/(?=<a[^>]*href="\/(?:inbox|messages)\/[^"/])/);
  const rows: RawNextdoorThreadRow[] = [];
  for (const chunk of parts) {
    const pathMatch = /href="(\/(?:inbox|messages)\/[^"/][^"]*?)"/.exec(chunk);
    if (!pathMatch) continue;
    const threadPath = normalizeThreadPath(pathMatch[1] ?? '');
    // Names: Nextdoor carries the thread name in a span; take the first non-empty visible span.
    const spanTexts = [...chunk.matchAll(/<span[^>]*>([^<][^<]*)<\/span>/g)]
      .map((m) => decodeEntities((m[1] ?? '').trim()))
      .filter((t) => t && t.toLowerCase() !== NEXTDOOR_SELECTORS.unreadText.toLowerCase());
    const title = spanTexts[0] ?? null;
    const preview = spanTexts.length >= 2 ? (spanTexts[spanTexts.length - 1] ?? null) : null;
    const unread = new RegExp(`>\\s*${NEXTDOOR_SELECTORS.unreadText}\\s*<`, 'i').test(chunk)
      || /aria-label="[^"]*unread[^"]*"/i.test(chunk);
    const isGroup = / and \d+ others?\b/i.test(title ?? '') || /,\s+[^,]+,/.test(title ?? '');
    rows.push({ threadPath, title, preview, unread, isGroup });
  }
  if (rows.length === 0) {
    return { rows: [], drift: ['NEXTDOOR_DOM_DRIFT: conversation anchors present but no rows parsed — the row markup drifted'] };
  }
  return { rows, drift: [] };
}

/** Normalize a thread href to a stable key: keep just the /inbox/<id>/ or /messages/<id>/ path
 *  (drop query/hash), preserving which surface it came from so the send re-opens the right URL. */
export function normalizeThreadPath(href: string): string {
  const m = /\/(inbox|messages)\/([^/?#"']+)/.exec(href);
  return m ? `/${m[1]}/${m[2]}/` : href;
}

/**
 * PURE normalization: keep only UNREAD threads, carry the stable thread path + title + preview. A
 * thread with an unread marker but no readable title is DRIFT, not a silent skip.
 */
export function parseUnreadThreads(rows: RawNextdoorThreadRow[]): { threads: NextdoorUnreadThread[]; drift: string[] } {
  const threads: NextdoorUnreadThread[] = [];
  const drift: string[] = [];
  for (const row of rows) {
    if (!row.unread) continue; // read thread — not the watcher's business
    if (!row.threadPath) { drift.push('NEXTDOOR_DOM_DRIFT: an unread thread has no /inbox/ or /messages/ path'); continue; }
    if (!row.title) { drift.push(`NEXTDOOR_DOM_DRIFT: unread thread ${row.threadPath} has no readable title span`); continue; }
    threads.push({ threadPath: row.threadPath, title: row.title, preview: (row.preview ?? '').trim(), isGroup: row.isGroup });
  }
  return { threads, drift };
}

/**
 * THE GOVERNED SEND — open a Nextdoor conversation by its stable path and post ONE message. Only ever
 * called through driveGovernedWrite, i.e. behind the operator's explicit release; ok:true only after
 * the composer accepted the text and it appears sent. Fails closed with named drift on every miss.
 * NOTE: the exact composer/verify selectors will need live tuning against Nextdoor's real DOM.
 */
export async function sendNextdoorMessage(page: unknown, threadPath: string, message: string): Promise<{ ok: boolean; landedUrl?: string | null; reason?: string }> {
  const p = page as any;
  const path = normalizeThreadPath(threadPath);
  if (!(path.startsWith('/inbox/') || path.startsWith('/messages/'))) return { ok: false, reason: `NEXTDOOR_SEND_DRIFT: refusing to send — "${threadPath}" is not a Nextdoor conversation path (/inbox/ or /messages/)` };
  if (!message.trim()) return { ok: false, reason: 'NEXTDOOR_SEND_DRIFT: refusing to send an empty message' };
  try {
    await p.goto(`https://nextdoor.com${path}`, { waitUntil: 'domcontentloaded', timeout: 30_000 });
    const composer = p.locator(NEXTDOOR_SELECTORS.composer).first();
    if (!(await composer.count())) return { ok: false, reason: 'NEXTDOOR_SEND_DRIFT: message composer not found in the open conversation' };
    await composer.click({ timeout: 6_000 });
    await composer.fill(message, { timeout: 6_000 });
    await p.keyboard.press('Enter');
    // Verify the text now appears in the thread (the sent bubble). Fails closed if not seen.
    const seen = await p.locator(`text=${cssTextValue(message.slice(0, 40))}`).first().count().catch(() => 0);
    if (!seen) return { ok: false, reason: 'NEXTDOOR_SEND_DRIFT: sent text did not appear in the conversation — treat as NOT sent' };
    const landedUrl = await p.url?.().catch(() => null) ?? null;
    return { ok: true, landedUrl };
  } catch (error) {
    return { ok: false, reason: `NEXTDOOR_SEND_DRIFT: ${error instanceof Error ? error.message : String(error)}` };
  }
}

function cssTextValue(value: string): string {
  return value.replace(/"/g, '\\"');
}
