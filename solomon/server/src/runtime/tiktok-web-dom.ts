// TIKTOK WEB (DMs) DOM — the parsing lane for the TikTok inbound connector, mirroring the proven
// Instagram lane (instagram-web-dom.ts): pure classifiers + extractors over captured HTML, so the
// live watcher AND the fixture probes feed HTML through the SAME functions — what the fixtures prove
// is exactly what production runs. Everything fails CLOSED with a named TIKTOK_DOM_DRIFT; a missing
// pane or zero threads is drift, never an empty success.
//
// PORTAL approach (operator's choice, 2026-09-02): the operator signs in once at
// tiktok.com/messages inside the governed window; the watcher reads the thread list READ-ONLY.
//
// FRAGILITY WARNING (read this before trusting any selector below): of the four social inbound
// lanes (WhatsApp, Instagram, Facebook, TikTok) TikTok's DM DOM is the MOST fragile. Unlike
// Instagram — where every thread carries a stable /direct/t/<id>/ href — TikTok's chat list does
// NOT expose a stable per-thread URL: opening a conversation loads it in place, it does not
// navigate to a /messages/<id> route. So there is no href to anchor on. We anchor instead on the
// most stable structural signals TikTok actually gives:
//   1. the data-e2e="chat-list-item" row marker (a semantic hook, far stabler than obfuscated
//      class names, and the thing TikTok's own e2e tests target), and
//   2. the per-thread @handle — recovered from a /@username profile link when present, else from a
//      data-e2e handle element, else a visible >@handle< token in the row.
// A @handle is an ACCEPTED, DOCUMENTED limitation as the thread key: it is stabler than a class
// name, but a user CAN change their handle (rare), and a display nickname alone (no handle) is not
// a usable key — that surfaces as drift, never a silent skip. Group chats with no single handle are
// keyed by their conversation id when TikTok exposes one, else surfaced as drift for live tuning.
// EVERY selector here will need live tuning against the operator's real inbox — that is surfaced as
// TIKTOK_DOM_DRIFT, never faked.

export const TIKTOK_SELECTORS = {
  messagesUrl: 'https://www.tiktok.com/messages',
  // Signed-out surfaces the login button / modal; these data-e2e hooks + the "log in" copy are the
  // signed-out tell (TikTok gates DMs entirely behind auth).
  loginButton: '[data-e2e="top-login-button"], [data-e2e="login-button"]',
  // A DM row: TikTok marks each conversation row with data-e2e="chat-list-item" — the one semantic,
  // long-lived per-row hook (the display name and preview live inside it).
  chatListItem: '[data-e2e="chat-list-item"]',
  // The list container (signed-in, on /messages). Prefer the data-e2e list, fall back to a role.
  chatListContainer: '[data-e2e="chat-list"], [role="list"]',
  // The per-thread @handle, when the row links to the sender's profile.
  profileLink: 'a[href^="/@"]',
  // The message composer in the open chat footer (contenteditable), for the governed send.
  composer: 'div[contenteditable="true"], textarea[placeholder]',
} as const;

export interface RawTiktokThreadRow {
  /** The stable thread key — an @handle or a user/<id> conversation id (null when unrecoverable). */
  threadPath: string | null;
  /** Display nickname found in the row (the thread title). */
  title: string | null;
  /** Last-message preview text, when readable. */
  preview: string | null;
  /** The row carried TikTok's unread marker (data-e2e unread / aria "unread" / a badge). */
  unread: boolean;
  /** A group DM (TikTok names them "X, Y and N others" or shows multiple avatars). */
  isGroup: boolean;
}

export interface TiktokUnreadThread {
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
 *  DM chat-list rows are present; the login button / "log in to tiktok" copy is SIGNED_OUT. */
export function tiktokHtmlAuthState(html: string): 'AUTHENTICATED' | 'SIGNED_OUT' | 'UNKNOWN' {
  if (/data-e2e="chat-list-item"/.test(html)) return 'AUTHENTICATED';
  if (/data-e2e="(?:top-)?login-button"/.test(html) || /log in to tiktok/i.test(html) || /\/login\b/.test(html)) return 'SIGNED_OUT';
  return 'UNKNOWN';
}

/** The pure boolean the live deep-check reduces to (kept separate so it is fixture-testable). */
export function tiktokAuthFromFlags(flags: { loginButton: boolean; chatListItems: boolean }): boolean {
  return flags.chatListItems && !flags.loginButton;
}

/** DEEP authentication check on the live page. Fails closed (false) on any error. */
export async function tiktokPageAuthenticated(page: unknown): Promise<boolean> {
  const p = page as any;
  try {
    const flags = await p.evaluate(
      (sel: { loginButton: string; chatListItem: string }) => {
        const g: any = globalThis as any;
        return {
          loginButton: Boolean(g.document.querySelector(sel.loginButton)),
          chatListItems: Boolean(g.document.querySelector(sel.chatListItem)),
        };
      },
      { loginButton: TIKTOK_SELECTORS.loginButton, chatListItem: TIKTOK_SELECTORS.chatListItem },
    );
    return tiktokAuthFromFlags(flags);
  } catch {
    return false;
  }
}

/** READ-ONLY capture of the chat-list container's outerHTML ('' when absent — caller names drift). */
export async function readTiktokThreadListHtml(page: unknown): Promise<string> {
  const p = page as any;
  try {
    const html = await p.evaluate((sel: string) => {
      const g: any = globalThis as any;
      // Prefer the chat-list container; fall back to the whole document body so a container-class
      // churn degrades to "parse the body" rather than an empty read.
      const el = g.document.querySelector(sel) || g.document.body;
      return el ? String(el.outerHTML) : '';
    }, TIKTOK_SELECTORS.chatListContainer);
    return typeof html === 'string' ? html : '';
  } catch {
    return '';
  }
}

/**
 * PURE per-thread key recovery from a single row chunk, in order of stability:
 *   1. a /@username profile link (the strongest signal TikTok gives) → "@username"
 *   2. an explicit data-e2e handle element (unique-id / user-unique-id / handle) → "@username"
 *   3. a conversation/user id (data-conversation-id / user/<id> / uid=<id>) → "user/<id>"
 *   4. a bare >@handle< token inside a tag boundary (last resort) → "@username"
 * Returns null when none is found — an unread thread with no key is DRIFT, not a silent skip.
 */
function recoverThreadKey(chunk: string): string | null {
  const href = /href="\/@([A-Za-z0-9._]+)"/.exec(chunk);
  if (href) return `@${href[1]!.toLowerCase()}`;
  const dataHandle = /data-e2e="[^"]*(?:unique-id|user-unique|handle)[^"]*"[^>]*>@?([A-Za-z0-9._]+)/.exec(chunk);
  if (dataHandle) return `@${dataHandle[1]!.toLowerCase()}`;
  const convId = /data-conversation-id="([A-Za-z0-9:_-]+)"/.exec(chunk) || /(?:user\/|uid=)(\d{4,})/.exec(chunk);
  if (convId) return `user/${convId[1]}`;
  const token = />@([A-Za-z0-9._]+)</.exec(chunk);
  if (token) return `@${token[1]!.toLowerCase()}`;
  return null;
}

/**
 * PURE thread-row extraction from the chat-list HTML. Splits on the data-e2e="chat-list-item" row
 * markers — the one semantic per-thread hook — and reads each row's key, title, preview and unread
 * marker from the row's chunk. Fails closed: no rows is a named TIKTOK_DOM_DRIFT, never an empty
 * success.
 */
export function extractThreadRowsFromHtml(html: string): { rows: RawTiktokThreadRow[]; drift: string[] } {
  if (!html || !html.trim()) {
    return { rows: [], drift: ['TIKTOK_DOM_DRIFT: empty chat-list HTML — the thread list was not captured (page still loading, signed out, or the container drifted)'] };
  }
  if (!/data-e2e="chat-list-item"/.test(html)) {
    const signedOut = /data-e2e="(?:top-)?login-button"/.test(html) || /log in to tiktok/i.test(html) || /\/login\b/.test(html);
    return { rows: [], drift: [signedOut
      ? 'TIKTOK_DOM_DRIFT: no chat-list rows — the page is the signed-out login screen'
      : 'TIKTOK_DOM_DRIFT: no data-e2e="chat-list-item" rows found in the chat-list HTML (TikTok\'s most-fragile DOM — this selector likely drifted and needs live tuning)'] };
  }
  // Chunk by row marker: everything from one chat-list-item marker up to the next belongs to that
  // row. The exact-quote anchor (…chat-list-item") deliberately does NOT match sub-markers like
  // data-e2e="chat-list-item-unread", so nested unread hooks never over-split the list.
  const parts = html.split(/(?=<[^>]*data-e2e="chat-list-item")/);
  const rows: RawTiktokThreadRow[] = [];
  for (const chunk of parts) {
    if (!/data-e2e="chat-list-item"/.test(chunk)) continue; // pre-first-anchor preamble
    const threadPath = recoverThreadKey(chunk);
    // Names: take visible span texts; first non-unread is the display nickname (title), last is the
    // preview. Drop the literal "Unread" screen-reader token if present.
    const spanTexts = [...chunk.matchAll(/<span[^>]*>([^<][^<]*)<\/span>/g)]
      .map((m) => decodeEntities((m[1] ?? '').trim()))
      .filter((t) => t && t.toLowerCase() !== 'unread');
    const title = spanTexts[0] ?? null;
    const preview = spanTexts.length >= 2 ? (spanTexts[spanTexts.length - 1] ?? null) : null;
    const unread = /data-e2e="[^"]*unread[^"]*"/i.test(chunk)
      || /aria-label="[^"]*unread[^"]*"/i.test(chunk)
      || />\s*Unread\s*</i.test(chunk);
    const isGroup = / and \d+ others?\b/i.test(title ?? '') || /,\s+[^,]+,/.test(title ?? '');
    rows.push({ threadPath, title, preview, unread, isGroup });
  }
  if (rows.length === 0) {
    return { rows: [], drift: ['TIKTOK_DOM_DRIFT: chat-list-item markers present but no rows parsed — the row markup drifted'] };
  }
  return { rows, drift: [] };
}

/**
 * Normalize a TikTok thread key to its stable canonical form. Because TikTok has no /direct/t/<id>/
 * style href, the key is a normalized @handle or a user/<id> conversation id. Accepts a raw handle
 * ("@user", "user", "/@user", "https://www.tiktok.com/@user"), a user/<id> form, or a bare id, and
 * returns the canonical key. An UNRECOGNIZED string is returned UNCHANGED (so the send guard can
 * reject it) — this function never invents an @handle out of arbitrary text.
 */
export function normalizeThreadPath(href: string): string {
  const raw = String(href || '').trim();
  const at = /(?:^|\/)@([A-Za-z0-9._]+)/.exec(raw);
  if (at) return `@${at[1]!.toLowerCase()}`;
  const user = /(?:^|\/)user\/(\d+)/.exec(raw) || /^uid=(\d+)$/.exec(raw);
  if (user) return `user/${user[1]}`;
  if (/^\d{4,}$/.test(raw)) return `user/${raw}`;
  return raw;
}

/** A recognizable TikTok thread key: an @handle or a user/<id> conversation id. */
export function isTiktokThreadKey(value: string): boolean {
  return /^@[A-Za-z0-9._]+$/.test(value) || /^user\/\d+$/.test(value);
}

/**
 * PURE normalization: keep only UNREAD threads, carry the stable thread key + title + preview. An
 * unread thread with no recoverable @handle/user-id, or no readable title, is DRIFT, not a silent
 * skip.
 */
export function parseUnreadThreads(rows: RawTiktokThreadRow[]): { threads: TiktokUnreadThread[]; drift: string[] } {
  const threads: TiktokUnreadThread[] = [];
  const drift: string[] = [];
  for (const row of rows) {
    if (!row.unread) continue; // read thread — not the watcher's business
    if (!row.threadPath) { drift.push(`TIKTOK_DOM_DRIFT: an unread thread ("${row.title ?? '?'}") has no recoverable @handle or user id — TikTok exposed no stable key for this row`); continue; }
    if (!row.title) { drift.push(`TIKTOK_DOM_DRIFT: unread thread ${row.threadPath} has no readable nickname`); continue; }
    threads.push({ threadPath: normalizeThreadPath(row.threadPath), title: row.title, preview: (row.preview ?? '').trim(), isGroup: row.isGroup });
  }
  return { threads, drift };
}

/**
 * THE GOVERNED SEND — open the DM with a sender by their stable @handle/user-id and post ONE message.
 * Only ever called through driveGovernedWrite, i.e. behind the operator's explicit release; ok:true
 * only after the composer accepted the text and it appears sent. Fails closed with named drift on
 * every miss.
 *
 * NOTE: TikTok has NO per-thread URL to goto (see the fragility warning at the top), so the send
 * cannot deep-link a thread the way Instagram does. It opens /messages, finds the chat-list row that
 * matches the handle, clicks it, then types into the footer composer. The row-match + composer
 * selectors are the LEAST stable part of this lane and WILL need live tuning against the real DOM.
 */
export async function sendTiktokMessage(page: unknown, threadPath: string, message: string): Promise<{ ok: boolean; landedUrl?: string | null; reason?: string }> {
  const p = page as any;
  const key = normalizeThreadPath(threadPath);
  if (!isTiktokThreadKey(key)) return { ok: false, reason: `TIKTOK_SEND_DRIFT: refusing to send — "${threadPath}" is not a recognizable @handle or user/<id> thread key` };
  if (!message.trim()) return { ok: false, reason: 'TIKTOK_SEND_DRIFT: refusing to send an empty message' };
  try {
    await p.goto(TIKTOK_SELECTORS.messagesUrl, { waitUntil: 'domcontentloaded', timeout: 30_000 });
    // Find the conversation row for this handle and open it. The handle (without the @) is the
    // human-visible token TikTok renders in the row; match on it, then fall back to the row list.
    const handle = key.startsWith('@') ? key.slice(1) : key;
    let row = p.locator(`${TIKTOK_SELECTORS.chatListItem}:has-text("${cssTextValue(handle)}")`).first();
    if (!(await row.count().catch(() => 0))) {
      // Fallback: a profile link to /@handle inside the list.
      row = p.locator(`${TIKTOK_SELECTORS.chatListContainer} a[href="/@${cssTextValue(handle)}"]`).first();
    }
    if (!(await row.count().catch(() => 0))) return { ok: false, reason: `TIKTOK_SEND_DRIFT: no chat-list row matched "${key}" — the row markup drifted or that thread is not in view` };
    await row.click({ timeout: 6_000 });
    const composer = p.locator(TIKTOK_SELECTORS.composer).first();
    if (!(await composer.count())) return { ok: false, reason: 'TIKTOK_SEND_DRIFT: message composer not found in the open chat footer' };
    await composer.click({ timeout: 6_000 });
    await composer.fill(message, { timeout: 6_000 });
    await p.keyboard.press('Enter');
    // Verify the text now appears in the thread (the sent bubble). Fails closed if not seen.
    const seen = await p.locator(`text=${cssTextValue(message.slice(0, 40))}`).first().count().catch(() => 0);
    if (!seen) return { ok: false, reason: 'TIKTOK_SEND_DRIFT: sent text did not appear in the thread — treat as NOT sent' };
    const landedUrl = await p.url?.().catch(() => null) ?? null;
    return { ok: true, landedUrl };
  } catch (error) {
    return { ok: false, reason: `TIKTOK_SEND_DRIFT: ${error instanceof Error ? error.message : String(error)}` };
  }
}

function cssTextValue(value: string): string {
  return value.replace(/"/g, '\\"');
}
