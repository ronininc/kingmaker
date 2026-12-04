// DISCORD WEB (Direct Messages) DOM — the parsing lane for the Discord inbound connector, mirroring
// the proven Instagram lane (instagram-web-dom.ts): pure classifiers + extractors over captured HTML,
// so the live watcher AND the fixture probes feed HTML through the SAME functions — what the fixtures
// prove is exactly what production runs. Everything fails CLOSED with a named DISCORD_DOM_DRIFT;
// a missing pane or zero threads is drift, never an empty success.
//
// PORTAL approach (operator's choice): the operator signs in once at discord.com/channels/@me inside
// the governed window; the watcher reads the DM list READ-ONLY. Discord web is a HEAVY, aggressively
// obfuscated React SPA — class names are hashed and churn constantly — so this parser anchors ONLY on
// structural, long-lived signals: the /channels/@me/<channelId> DM anchors (a DM's STABLE channel id
// lives in its href, never in the display name), the email login field for the signed-out state, and
// Discord's "unread" aria-label / screen-reader "Unread" text for the unread signal. The exact
// selectors WILL need live tuning against the operator's real DOM — that is surfaced as drift, never
// faked. Note: the bare /channels/@me (Friends) link is NOT a DM — anchors are required to carry a
// numeric channel id, which is why the id regexes below all demand a leading \d.

export const DISCORD_SELECTORS = {
  inboxUrl: 'https://discord.com/channels/@me',
  // Signed-out surfaces the login form; its email field is a stable, unlocalized hook.
  loginEmailInput: 'input[name="email"]',
  // A DM is a link to /channels/@me/<channelId> — the href is the one stable per-thread key. The
  // Friends home is the bare /channels/@me (no id), so a real DM anchor always has a digit after it.
  threadAnchor: 'a[href^="/channels/@me/"]',
  // The DM list lives in a role="list" / role="tree" region; presence (signed-in, on the DM home) is
  // the app signal.
  threadListRole: '[role="list"], [role="tree"], [role="navigation"]',
  // Discord marks unread DMs with an aria-label containing "unread"/"unreads" or a visually-hidden
  // "Unread" label; a mention pill shows a count. We anchor on the aria-label + the "Unread" text node.
  unreadText: 'Unread',
  // The message composer in an open DM (Slate contenteditable), for the governed send.
  composer: 'div[role="textbox"][contenteditable="true"], div[data-slate-editor="true"]',
} as const;

export interface RawDiscordThreadRow {
  /** The /channels/@me/<id> path — the stable thread key. */
  threadPath: string | null;
  /** Display name(s) found in the row (first is the DM title). */
  title: string | null;
  /** Last-message preview text, when readable. */
  preview: string | null;
  /** The row carried Discord's "unread" aria-label / "Unread" screen-reader marker. */
  unread: boolean;
  /** A group DM (multiple recipients — Discord names them "X, Y and N others" or "A, B, C"). */
  isGroup: boolean;
}

export interface DiscordUnreadThread {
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
 *  DM channel anchors (with a numeric id) are present; the login form (email field, a /login redirect,
 *  or a "log in" prompt) is SIGNED_OUT. */
export function discordHtmlAuthState(html: string): 'AUTHENTICATED' | 'SIGNED_OUT' | 'UNKNOWN' {
  if (/href="\/channels\/@me\/\d/.test(html)) return 'AUTHENTICATED';
  if (/name="email"/.test(html) || /\/login/.test(html) || /log in/i.test(html)) return 'SIGNED_OUT';
  return 'UNKNOWN';
}

/** The pure boolean the live deep-check reduces to (kept separate so it is fixture-testable). */
export function discordAuthFromFlags(flags: { loginForm: boolean; threadAnchors: boolean }): boolean {
  return flags.threadAnchors && !flags.loginForm;
}

/** DEEP authentication check on the live page. Fails closed (false) on any error. */
export async function discordPageAuthenticated(page: unknown): Promise<boolean> {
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
      { loginEmailInput: DISCORD_SELECTORS.loginEmailInput, threadAnchor: DISCORD_SELECTORS.threadAnchor },
    );
    return discordAuthFromFlags(flags);
  } catch {
    return false;
  }
}

/** READ-ONLY capture of the DM list body's outerHTML ('' when absent — caller names the drift). */
export async function readDiscordThreadListHtml(page: unknown): Promise<string> {
  const p = page as any;
  try {
    const html = await p.evaluate((sel: string) => {
      const g: any = globalThis as any;
      // Prefer the DM-list container; fall back to the whole document body so a container-class churn
      // degrades to "parse the body" rather than an empty read.
      const el = g.document.querySelector(sel) || g.document.body;
      return el ? String(el.outerHTML) : '';
    }, DISCORD_SELECTORS.threadListRole);
    return typeof html === 'string' ? html : '';
  } catch {
    return '';
  }
}

/**
 * PURE thread-row extraction from the DM-list HTML. Splits on the /channels/@me/<id> anchors — the one
 * stable per-thread hook — and reads each DM's title, preview and unread marker from the anchor's
 * chunk. The leading \d in the anchor pattern excludes the bare /channels/@me Friends link. Fails
 * closed: no anchors is a named DISCORD_DOM_DRIFT, never an empty success.
 */
export function extractThreadRowsFromHtml(html: string): { rows: RawDiscordThreadRow[]; drift: string[] } {
  if (!html || !html.trim()) {
    return { rows: [], drift: ['DISCORD_DOM_DRIFT: empty DM-list HTML — the thread list was not captured (page still loading, signed out, or the container drifted)'] };
  }
  if (!/href="\/channels\/@me\/\d/.test(html)) {
    const signedOut = /name="email"/.test(html) || /\/login/.test(html) || /log in/i.test(html);
    return { rows: [], drift: [signedOut
      ? 'DISCORD_DOM_DRIFT: no DM channel anchors — the page is the signed-out login screen'
      : 'DISCORD_DOM_DRIFT: no /channels/@me/<id> DM anchors found in the list HTML'] };
  }
  // Chunk by anchor: everything from one /channels/@me/<id> anchor up to the next belongs to that DM.
  const parts = html.split(/(?=<a[^>]*href="\/channels\/@me\/\d)/);
  const rows: RawDiscordThreadRow[] = [];
  for (const chunk of parts) {
    const pathMatch = /href="(\/channels\/@me\/\d[^"]*?)"/.exec(chunk);
    if (!pathMatch) continue;
    const threadPath = normalizeThreadPath(pathMatch[1] ?? '');
    // Names: Discord carries the DM name in a span; take the first non-empty visible span.
    const spanTexts = [...chunk.matchAll(/<span[^>]*>([^<][^<]*)<\/span>/g)]
      .map((m) => decodeEntities((m[1] ?? '').trim()))
      .filter((t) => t && t.toLowerCase() !== DISCORD_SELECTORS.unreadText.toLowerCase());
    const title = spanTexts[0] ?? null;
    const preview = spanTexts.length >= 2 ? (spanTexts[spanTexts.length - 1] ?? null) : null;
    const unread = new RegExp(`>\\s*${DISCORD_SELECTORS.unreadText}\\s*<`, 'i').test(chunk)
      || /aria-label="[^"]*unread[^"]*"/i.test(chunk);
    const isGroup = / and \d+ others?\b/i.test(title ?? '') || /,\s+[^,]+,/.test(title ?? '');
    rows.push({ threadPath, title, preview, unread, isGroup });
  }
  if (rows.length === 0) {
    return { rows: [], drift: ['DISCORD_DOM_DRIFT: /channels/@me/<id> anchors present but no rows parsed — the row markup drifted'] };
  }
  return { rows, drift: [] };
}

/** Normalize a DM href to a stable key: keep just the /channels/@me/<id> path (drop query/hash and any
 *  trailing message segment). Discord DM paths carry NO trailing slash. */
export function normalizeThreadPath(href: string): string {
  const m = /\/channels\/@me\/(\d+)/.exec(href);
  return m ? `/channels/@me/${m[1]}` : href;
}

/**
 * PURE normalization: keep only UNREAD DMs, carry the stable thread path + title + preview. A DM with
 * an unread marker but no readable title is DRIFT, not a silent skip.
 */
export function parseUnreadThreads(rows: RawDiscordThreadRow[]): { threads: DiscordUnreadThread[]; drift: string[] } {
  const threads: DiscordUnreadThread[] = [];
  const drift: string[] = [];
  for (const row of rows) {
    if (!row.unread) continue; // read DM — not the watcher's business
    if (!row.threadPath) { drift.push('DISCORD_DOM_DRIFT: an unread DM has no /channels/@me/<id> path'); continue; }
    if (!row.title) { drift.push(`DISCORD_DOM_DRIFT: unread DM ${row.threadPath} has no readable title span`); continue; }
    threads.push({ threadPath: row.threadPath, title: row.title, preview: (row.preview ?? '').trim(), isGroup: row.isGroup });
  }
  return { threads, drift };
}

/**
 * THE GOVERNED SEND — open a DM by its stable path and post ONE message. Only ever called through
 * driveGovernedWrite, i.e. behind the operator's explicit release; ok:true only after the composer
 * accepted the text and it appears sent. Fails closed with named drift on every miss.
 * NOTE: the exact composer/verify selectors WILL need live tuning against Discord's real DOM.
 */
export async function sendDiscordMessage(page: unknown, threadPath: string, message: string): Promise<{ ok: boolean; landedUrl?: string | null; reason?: string }> {
  const p = page as any;
  const path = normalizeThreadPath(threadPath);
  if (!path.startsWith('/channels/@me/')) return { ok: false, reason: `DISCORD_SEND_DRIFT: refusing to send — "${threadPath}" is not a /channels/@me/ thread path` };
  if (!message.trim()) return { ok: false, reason: 'DISCORD_SEND_DRIFT: refusing to send an empty message' };
  try {
    await p.goto(`https://discord.com${path}`, { waitUntil: 'domcontentloaded', timeout: 30_000 });
    const composer = p.locator(DISCORD_SELECTORS.composer).first();
    if (!(await composer.count())) return { ok: false, reason: 'DISCORD_SEND_DRIFT: message composer not found in the open DM' };
    await composer.click({ timeout: 6_000 });
    await composer.fill(message, { timeout: 6_000 });
    await p.keyboard.press('Enter');
    // Verify the text now appears in the thread (the sent bubble). Fails closed if not seen.
    const seen = await p.locator(`text=${cssTextValue(message.slice(0, 40))}`).first().count().catch(() => 0);
    if (!seen) return { ok: false, reason: 'DISCORD_SEND_DRIFT: sent text did not appear in the DM — treat as NOT sent' };
    const landedUrl = await p.url?.().catch(() => null) ?? null;
    return { ok: true, landedUrl };
  } catch (error) {
    return { ok: false, reason: `DISCORD_SEND_DRIFT: ${error instanceof Error ? error.message : String(error)}` };
  }
}

function cssTextValue(value: string): string {
  return value.replace(/"/g, '\\"');
}
