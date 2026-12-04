// TELEGRAM WEB (Telegram Web A) DOM — the parsing lane for the Telegram inbound connector, mirroring
// the proven Instagram/Facebook lanes (instagram-web-dom.ts, facebook-web-dom.ts): pure classifiers +
// extractors over captured HTML, so the live watcher AND the fixture probes feed HTML through the SAME
// functions — what the fixtures prove is exactly what production runs. Everything fails CLOSED with a
// named TELEGRAM_DOM_DRIFT; a missing pane or zero chats is drift, never an empty success.
//
// PORTAL approach (operator's choice): the operator signs in once at https://web.telegram.org/a/
// (Telegram Web A) inside the governed window; the watcher reads the chat list READ-ONLY. Telegram Web
// A's class names are churny and it has NO plain per-thread href (a chat is selected by putting the
// peer id in the URL hash, #<peerId>). So this parser anchors ONLY on the STABLE per-chat key: a
// chat-list item's data-peer-id / data-chat-id attribute (Telegram Web A stamps the peer id there), or
// an href="#<peerId>" — the peer id is stabler than any obfuscated class name. Signed-out is the QR /
// phone login screen (a QR canvas, a phone input, or the "log in to telegram" prompt); unread is a
// chat's unread badge (a `.unread` / badge element carrying the count, or an aria "unread" label);
// group/channel chats carry a NEGATIVE peer id (Telegram's stable structural distinction from a 1:1).
// Telegram Web A's DOM is fragile — the exact selectors will need live tuning against the operator's
// real inbox, and that is surfaced as drift, never faked.

export const TELEGRAM_SELECTORS = {
  portalUrl: 'https://web.telegram.org/a/',
  // Signed-out surfaces the QR/phone login. The QR canvas + a tel input are stable, unlocalized hooks.
  loginSignal: '.qr-container canvas, canvas.qr-canvas, input[type="tel"], input[name="phone"]',
  // A chat-list item carries the peer id in data-peer-id (Telegram Web A). data-chat-id and an
  // href="#<peerId>" are fallbacks — the peer id is the one stable per-chat key (there is no plain href).
  chatItemPeer: '[data-peer-id], [data-chat-id], a[href^="#"]',
  // The chat list lives in the left column; presence (signed-in, on the app) is the app signal.
  chatListRole: '.chat-list, #LeftColumn, [role="list"]',
  // Telegram renders the unread count in a badge element; the unread class is the marker.
  unreadText: 'unread',
  // The message composer in an open chat (contenteditable), for the governed send.
  composer: 'div.message-input-field[contenteditable="true"], div#editable-message-text[contenteditable="true"], div[contenteditable="true"]',
} as const;

export interface RawTelegramThreadRow {
  /** The #<peerId> hash key — the stable per-chat key (Telegram has no plain thread href). */
  threadPath: string | null;
  /** Display name(s) found in the row (first is the chat title). */
  title: string | null;
  /** Last-message preview text, when readable. */
  preview: string | null;
  /** The row carried Telegram's unread badge (a `.unread` / badge count or an aria "unread" label). */
  unread: boolean;
  /** A group/channel chat — Telegram gives these a NEGATIVE peer id (its stable structural distinction). */
  isGroup: boolean;
}

export interface TelegramUnreadThread {
  threadPath: string;
  title: string;
  preview: string;
  isGroup: boolean;
}

/** A chat-list anchor is present: a data-peer-id / data-chat-id attribute, or a NON-empty #<peerId> href. */
const CHAT_ANCHOR_RE = /data-peer-id="|data-chat-id="|href="#[\w@-]/;

function decodeEntities(value: string): string {
  return value
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#0?39;/g, "'")
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&');
}

/** Pure signed-out classifier: the QR-code / phone login surfaces (fixture-testable). */
function looksSignedOut(html: string): boolean {
  return /log ?in to telegram/i.test(html)
    || /sign in to telegram/i.test(html)
    || /log in by phone/i.test(html)
    || /qr-?code|qr-outer|qr-container/i.test(html)
    || /(?:name|id)="(?:phone|sign-in-phone-number)"/i.test(html)
    || /<input[^>]*type="tel"/i.test(html);
}

/** Pure page-state classifier over captured HTML — fixture-testable auth truth. Signed-in when the
 *  chat-list peer anchors are present; the QR / phone login screen is SIGNED_OUT. */
export function telegramHtmlAuthState(html: string): 'AUTHENTICATED' | 'SIGNED_OUT' | 'UNKNOWN' {
  if (CHAT_ANCHOR_RE.test(html)) return 'AUTHENTICATED';
  if (looksSignedOut(html)) return 'SIGNED_OUT';
  return 'UNKNOWN';
}

/** The pure boolean the live deep-check reduces to (kept separate so it is fixture-testable). */
export function telegramAuthFromFlags(flags: { loginForm: boolean; threadAnchors: boolean }): boolean {
  return flags.threadAnchors && !flags.loginForm;
}

/** DEEP authentication check on the live page. Fails closed (false) on any error. */
export async function telegramPageAuthenticated(page: unknown): Promise<boolean> {
  const p = page as any;
  try {
    const flags = await p.evaluate(
      (sel: { loginSignal: string; chatItemPeer: string }) => {
        const g: any = globalThis as any;
        return {
          loginForm: Boolean(g.document.querySelector(sel.loginSignal)),
          threadAnchors: Boolean(g.document.querySelector(sel.chatItemPeer)),
        };
      },
      { loginSignal: TELEGRAM_SELECTORS.loginSignal, chatItemPeer: TELEGRAM_SELECTORS.chatItemPeer },
    );
    return telegramAuthFromFlags(flags);
  } catch {
    return false;
  }
}

/** READ-ONLY capture of the chat-list container's outerHTML ('' when absent — caller names the drift). */
export async function readTelegramThreadListHtml(page: unknown): Promise<string> {
  const p = page as any;
  try {
    const html = await p.evaluate((sel: string) => {
      const g: any = globalThis as any;
      // Prefer the chat-list container; fall back to the whole document body so a container-class
      // churn degrades to "parse the body" rather than an empty read.
      const el = g.document.querySelector(sel) || g.document.body;
      return el ? String(el.outerHTML) : '';
    }, TELEGRAM_SELECTORS.chatListRole);
    return typeof html === 'string' ? html : '';
  } catch {
    return '';
  }
}

/**
 * PURE thread-row extraction from the chat-list HTML. Splits on the chat-item anchors — the peer-id
 * carriers (data-peer-id / data-chat-id / href="#<peerId>"), the one stable per-chat hook — and reads
 * each chat's title, preview and unread marker from the item's chunk. Fails closed: no anchors is a
 * named TELEGRAM_DOM_DRIFT, never an empty success.
 */
export function extractThreadRowsFromHtml(html: string): { rows: RawTelegramThreadRow[]; drift: string[] } {
  if (!html || !html.trim()) {
    return { rows: [], drift: ['TELEGRAM_DOM_DRIFT: empty chat-list HTML — the chat list was not captured (page still loading, signed out, or the container drifted)'] };
  }
  if (!CHAT_ANCHOR_RE.test(html)) {
    const signedOut = looksSignedOut(html);
    return { rows: [], drift: [signedOut
      ? 'TELEGRAM_DOM_DRIFT: no Telegram chat anchors — the page is the signed-out login screen'
      : 'TELEGRAM_DOM_DRIFT: no data-peer-id / #<peerId> chat anchors found in the chat-list HTML'] };
  }
  // Chunk by anchor: everything from one peer-id carrier up to the next belongs to that chat.
  const parts = html.split(/(?=<[a-zA-Z][^>]*(?:data-peer-id="|data-chat-id="|href="#[\w@-]))/);
  const rows: RawTelegramThreadRow[] = [];
  for (const chunk of parts) {
    const idMatch = /data-peer-id="([^"]+)"/.exec(chunk)
      || /data-chat-id="([^"]+)"/.exec(chunk)
      || /href="#([\w@-][^"]*)"/.exec(chunk);
    if (!idMatch) continue;
    const rawPeer = (idMatch[1] ?? '').trim();
    if (!rawPeer) continue;
    const threadPath = normalizeThreadPath(rawPeer.startsWith('#') ? rawPeer : `#${rawPeer}`);
    // Names: Telegram carries the chat name + preview in spans; drop the unread/badge count spans so
    // the badge digit is not mistaken for the title or preview. Take the first visible span as title.
    const spanTexts = [...chunk.matchAll(/<span([^>]*)>([^<][^<]*)<\/span>/g)]
      .filter((m) => !/(unread|badge)/i.test(m[1] ?? ''))
      .map((m) => decodeEntities((m[2] ?? '').trim()))
      .filter((t) => t.length > 0);
    const title = spanTexts[0] ?? null;
    const preview = spanTexts.length >= 2 ? (spanTexts[spanTexts.length - 1] ?? null) : null;
    const unread = /class="[^"]*\bunread\b[^"]*"/i.test(chunk)
      || /aria-label="[^"]*unread[^"]*"/i.test(chunk)
      || /<[a-z]+[^>]*class="[^"]*\bbadge\b[^"]*"[^>]*>\s*\d+\s*</i.test(chunk);
    // Group/channel: Telegram gives these a NEGATIVE peer id (stable), or the title lists "and N others".
    const isGroup = /^#?-/.test(threadPath) || / and \d+ others?\b/i.test(title ?? '');
    rows.push({ threadPath, title, preview, unread, isGroup });
  }
  if (rows.length === 0) {
    return { rows: [], drift: ['TELEGRAM_DOM_DRIFT: peer-id anchors present but no rows parsed — the row markup drifted'] };
  }
  return { rows, drift: [] };
}

/** Normalize a chat reference to a stable key: keep just the #<peerId> hash (drop query/hash junk). A
 *  bare peer id (e.g. from a data-peer-id attribute) is promoted to its #<peerId> hash form. */
export function normalizeThreadPath(href: string): string {
  const m = /#(@?-?\d+|@[\w\d_]+)/.exec(href);
  if (m) return `#${m[1]}`;
  const bare = /^(@?-?\d+|@[\w\d_]+)$/.exec(href.trim());
  if (bare) return `#${bare[1]}`;
  return href;
}

/**
 * PURE normalization: keep only UNREAD chats, carry the stable #<peerId> key + title + preview. A chat
 * with an unread marker but no readable title is DRIFT, not a silent skip.
 */
export function parseUnreadThreads(rows: RawTelegramThreadRow[]): { threads: TelegramUnreadThread[]; drift: string[] } {
  const threads: TelegramUnreadThread[] = [];
  const drift: string[] = [];
  for (const row of rows) {
    if (!row.unread) continue; // read chat — not the watcher's business
    if (!row.threadPath) { drift.push('TELEGRAM_DOM_DRIFT: an unread chat has no #<peerId> key'); continue; }
    if (!row.title) { drift.push(`TELEGRAM_DOM_DRIFT: unread chat ${row.threadPath} has no readable title span`); continue; }
    threads.push({ threadPath: row.threadPath, title: row.title, preview: (row.preview ?? '').trim(), isGroup: row.isGroup });
  }
  return { threads, drift };
}

/**
 * THE GOVERNED SEND — open a Telegram chat by its stable #<peerId> key and post ONE message. Only ever
 * called through driveGovernedWrite, i.e. behind the operator's explicit release; ok:true only after
 * the composer accepted the text and it appears sent. Fails closed with named drift on every miss.
 * NOTE: the exact composer/verify selectors will need live tuning against Telegram Web A's real DOM.
 */
export async function sendTelegramMessage(page: unknown, threadKey: string, message: string): Promise<{ ok: boolean; landedUrl?: string | null; reason?: string }> {
  const p = page as any;
  const path = normalizeThreadPath(threadKey);
  if (!path.startsWith('#')) return { ok: false, reason: `TELEGRAM_SEND_DRIFT: refusing to send — "${threadKey}" is not a #<peerId> chat key` };
  if (!message.trim()) return { ok: false, reason: 'TELEGRAM_SEND_DRIFT: refusing to send an empty message' };
  try {
    await p.goto(`https://web.telegram.org/a/${path}`, { waitUntil: 'domcontentloaded', timeout: 30_000 });
    const composer = p.locator(TELEGRAM_SELECTORS.composer).first();
    if (!(await composer.count())) return { ok: false, reason: 'TELEGRAM_SEND_DRIFT: message composer not found in the open chat' };
    await composer.click({ timeout: 6_000 });
    await composer.fill(message, { timeout: 6_000 });
    await p.keyboard.press('Enter');
    // Verify the text now appears in the chat (the sent bubble). Fails closed if not seen.
    const seen = await p.locator(`text=${cssTextValue(message.slice(0, 40))}`).first().count().catch(() => 0);
    if (!seen) return { ok: false, reason: 'TELEGRAM_SEND_DRIFT: sent text did not appear in the chat — treat as NOT sent' };
    const landedUrl = await p.url?.().catch(() => null) ?? null;
    return { ok: true, landedUrl };
  } catch (error) {
    return { ok: false, reason: `TELEGRAM_SEND_DRIFT: ${error instanceof Error ? error.message : String(error)}` };
  }
}

function cssTextValue(value: string): string {
  return value.replace(/"/g, '\\"');
}
