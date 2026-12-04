// INSTAGRAM WEB (DMs) DOM — the parsing lane for the Instagram inbound connector, mirroring the
// proven WhatsApp lane (whatsapp-web-dom.ts): pure classifiers + extractors over captured HTML, so
// the live watcher AND the fixture probes feed HTML through the SAME functions — what the fixtures
// prove is exactly what production runs. Everything fails CLOSED with a named INSTAGRAM_DOM_DRIFT;
// a missing pane or zero threads is drift, never an empty success.
//
// PORTAL approach (operator's choice, 2026-09-02): the operator signs in once at
// instagram.com/direct/inbox/ inside the governed window; the watcher reads the thread list
// READ-ONLY. Instagram's class names are obfuscated and churn, so this parser anchors ONLY on
// structural, long-lived signals: the /direct/t/<id>/ thread anchors (a thread's STABLE id lives in
// its href, unlike the display name), the login form for the signed-out state, and Instagram's
// screen-reader "Unread" label for the unread signal. Exact selectors will need live tuning against
// the operator's real DOM — that is surfaced as drift, never faked.

export const INSTAGRAM_SELECTORS = {
  inboxUrl: 'https://www.instagram.com/direct/inbox/',
  // Signed-out surfaces the login form; its username field is a stable, unlocalized hook.
  loginUsernameInput: 'input[name="username"]',
  // A DM thread is a link to /direct/t/<threadId>/ — the href is the one stable per-thread key.
  threadAnchor: 'a[href^="/direct/t/"]',
  // The thread list lives in a role="list" / role="grid"; presence (signed-in, on the inbox) is the app signal.
  threadListRole: '[role="list"], [role="grid"]',
  // Instagram renders a visually-hidden "Unread" label on unread threads for screen readers.
  unreadText: 'Unread',
  // The message composer in an open thread (contenteditable), for the governed send.
  composer: 'div[contenteditable="true"][role="textbox"], textarea[placeholder]',
} as const;

export interface RawInstagramThreadRow {
  /** The /direct/t/<id>/ path — the stable thread key. */
  threadPath: string | null;
  /** Display name(s) found in the row (first is the thread title). */
  title: string | null;
  /** Last-message preview text, when readable. */
  preview: string | null;
  /** The row carried Instagram's "Unread" screen-reader marker. */
  unread: boolean;
  /** A group DM (Instagram names them "X, Y and N others" or shows multiple avatars). */
  isGroup: boolean;
}

export interface InstagramUnreadThread {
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
    .replace(/&apos;/g, "'")
    // Instagram's embedded profile JSON escapes non-ASCII as \uXXXX; the profile lane reads that
    // JSON directly, so the same decoder has to handle it.
    .replace(/\\u([0-9a-fA-F]{4})/g, (_, code) => String.fromCharCode(parseInt(code, 16)))
    .replace(/&amp;/g, '&');
}

/** Pure page-state classifier over captured HTML — fixture-testable auth truth. Signed-in when the
 *  DM thread anchors are present; the login form (or a /accounts/login redirect) is SIGNED_OUT. */
export function instagramHtmlAuthState(html: string): 'AUTHENTICATED' | 'SIGNED_OUT' | 'UNKNOWN' {
  if (/href="\/direct\/t\//.test(html)) return 'AUTHENTICATED';
  if (/name="username"/.test(html) || /\/accounts\/login/.test(html)) return 'SIGNED_OUT';
  return 'UNKNOWN';
}

/** The pure boolean the live deep-check reduces to (kept separate so it is fixture-testable). */
export function instagramAuthFromFlags(flags: { loginForm: boolean; threadAnchors: boolean }): boolean {
  return flags.threadAnchors && !flags.loginForm;
}

/** DEEP authentication check on the live page. Fails closed (false) on any error. */
export async function instagramPageAuthenticated(page: unknown): Promise<boolean> {
  const p = page as any;
  try {
    const flags = await p.evaluate(
      (sel: { loginUsernameInput: string; threadAnchor: string }) => {
        const g: any = globalThis as any;
        return {
          loginForm: Boolean(g.document.querySelector(sel.loginUsernameInput)),
          threadAnchors: Boolean(g.document.querySelector(sel.threadAnchor)),
        };
      },
      { loginUsernameInput: INSTAGRAM_SELECTORS.loginUsernameInput, threadAnchor: INSTAGRAM_SELECTORS.threadAnchor },
    );
    return instagramAuthFromFlags(flags);
  } catch {
    return false;
  }
}

/** READ-ONLY capture of the inbox body's outerHTML ('' when absent — caller names the drift). */
export async function readInstagramThreadListHtml(page: unknown): Promise<string> {
  const p = page as any;
  try {
    const html = await p.evaluate((sel: string) => {
      const g: any = globalThis as any;
      // Prefer the thread-list container; fall back to the whole document body so a container-class
      // churn degrades to "parse the body" rather than an empty read.
      const el = g.document.querySelector(sel) || g.document.body;
      return el ? String(el.outerHTML) : '';
    }, INSTAGRAM_SELECTORS.threadListRole);
    return typeof html === 'string' ? html : '';
  } catch {
    return '';
  }
}

/**
 * PURE thread-row extraction from the inbox HTML. Splits on the /direct/t/<id>/ anchors — the one
 * stable per-thread hook — and reads each thread's title, preview and unread marker from the anchor's
 * chunk. Fails closed: no anchors is a named INSTAGRAM_DOM_DRIFT, never an empty success.
 */
export function extractThreadRowsFromHtml(html: string): { rows: RawInstagramThreadRow[]; drift: string[] } {
  if (!html || !html.trim()) {
    return { rows: [], drift: ['INSTAGRAM_DOM_DRIFT: empty inbox HTML — the thread list was not captured (page still loading, signed out, or the container drifted)'] };
  }
  if (!/href="\/direct\/t\//.test(html)) {
    const signedOut = /name="username"/.test(html) || /\/accounts\/login/.test(html);
    return { rows: [], drift: [signedOut
      ? 'INSTAGRAM_DOM_DRIFT: no DM thread anchors — the page is the signed-out login screen'
      : 'INSTAGRAM_DOM_DRIFT: no /direct/t/ thread anchors found in the inbox HTML'] };
  }
  // Chunk by anchor: everything from one /direct/t/ anchor up to the next belongs to that thread.
  const parts = html.split(/(?=<a[^>]*href="\/direct\/t\/)/);
  const rows: RawInstagramThreadRow[] = [];
  for (const chunk of parts) {
    const pathMatch = /href="(\/direct\/t\/[^"]+?)"/.exec(chunk);
    if (!pathMatch) continue;
    const threadPath = normalizeThreadPath(pathMatch[1] ?? '');
    // Names: Instagram carries the thread name in a span; take the first non-empty visible span.
    const spanTexts = [...chunk.matchAll(/<span[^>]*>([^<][^<]*)<\/span>/g)]
      .map((m) => decodeEntities((m[1] ?? '').trim()))
      .filter((t) => t && t.toLowerCase() !== INSTAGRAM_SELECTORS.unreadText.toLowerCase());
    const title = spanTexts[0] ?? null;
    const preview = spanTexts.length >= 2 ? (spanTexts[spanTexts.length - 1] ?? null) : null;
    const unread = new RegExp(`>\\s*${INSTAGRAM_SELECTORS.unreadText}\\s*<`, 'i').test(chunk)
      || /aria-label="[^"]*unread[^"]*"/i.test(chunk);
    const isGroup = / and \d+ others?\b/i.test(title ?? '') || /,\s+[^,]+,/.test(title ?? '');
    rows.push({ threadPath, title, preview, unread, isGroup });
  }
  if (rows.length === 0) {
    return { rows: [], drift: ['INSTAGRAM_DOM_DRIFT: /direct/t/ anchors present but no rows parsed — the row markup drifted'] };
  }
  return { rows, drift: [] };
}

/** Normalize a thread href to a stable key: keep just the /direct/t/<id>/ path (drop query/hash). */
export function normalizeThreadPath(href: string): string {
  const m = /\/direct\/t\/([^/?#"']+)/.exec(href);
  return m ? `/direct/t/${m[1]}/` : href;
}

/**
 * PURE normalization: keep only UNREAD threads, carry the stable thread path + title + preview. A
 * thread with an unread marker but no readable title is DRIFT, not a silent skip.
 */
export function parseUnreadThreads(rows: RawInstagramThreadRow[]): { threads: InstagramUnreadThread[]; drift: string[] } {
  const threads: InstagramUnreadThread[] = [];
  const drift: string[] = [];
  for (const row of rows) {
    if (!row.unread) continue; // read thread — not the watcher's business
    if (!row.threadPath) { drift.push('INSTAGRAM_DOM_DRIFT: an unread thread has no /direct/t/ path'); continue; }
    if (!row.title) { drift.push(`INSTAGRAM_DOM_DRIFT: unread thread ${row.threadPath} has no readable title span`); continue; }
    threads.push({ threadPath: row.threadPath, title: row.title, preview: (row.preview ?? '').trim(), isGroup: row.isGroup });
  }
  return { threads, drift };
}

/**
 * THE GOVERNED SEND — open a DM thread by its stable path and post ONE message. Only ever called
 * through driveGovernedWrite, i.e. behind the operator's explicit release; ok:true only after the
 * composer accepted the text and it appears sent. Fails closed with named drift on every miss.
 * NOTE: the exact composer/verify selectors will need live tuning against Instagram's real DOM.
 */
export async function sendInstagramMessage(page: unknown, threadPath: string, message: string): Promise<{ ok: boolean; landedUrl?: string | null; reason?: string }> {
  const p = page as any;
  const path = normalizeThreadPath(threadPath);
  if (!path.startsWith('/direct/t/')) return { ok: false, reason: `INSTAGRAM_SEND_DRIFT: refusing to send — "${threadPath}" is not a /direct/t/ thread path` };
  if (!message.trim()) return { ok: false, reason: 'INSTAGRAM_SEND_DRIFT: refusing to send an empty message' };
  try {
    await p.goto(`https://www.instagram.com${path}`, { waitUntil: 'domcontentloaded', timeout: 30_000 });
    const composer = p.locator(INSTAGRAM_SELECTORS.composer).first();
    if (!(await composer.count())) return { ok: false, reason: 'INSTAGRAM_SEND_DRIFT: message composer not found in the open thread' };
    await composer.click({ timeout: 6_000 });
    await composer.fill(message, { timeout: 6_000 });
    await p.keyboard.press('Enter');
    // Verify the text now appears in the thread (the sent bubble). Fails closed if not seen.
    const seen = await p.locator(`text=${cssTextValue(message.slice(0, 40))}`).first().count().catch(() => 0);
    if (!seen) return { ok: false, reason: 'INSTAGRAM_SEND_DRIFT: sent text did not appear in the thread — treat as NOT sent' };
    const landedUrl = await p.url?.().catch(() => null) ?? null;
    return { ok: true, landedUrl };
  } catch (error) {
    return { ok: false, reason: `INSTAGRAM_SEND_DRIFT: ${error instanceof Error ? error.message : String(error)}` };
  }
}

function cssTextValue(value: string): string {
  return value.replace(/"/g, '\\"');
}

// ── PUBLIC PROFILE READ (research, not DMs) ──────────────────────────────────────
//
// The DM lane above answers "who messaged me". This answers a different question: "what does
// this business's own Instagram say about them" — the one that matters when Solomon is asked
// about a client and the public-media probe cannot help, because Instagram has hardened
// logged-out extraction (yt-dlp on a public profile: "Unable to extract data", measured
// 2026-09-23).
//
// Signed in through the operator's own governed portal, the same page renders and can simply be
// READ. That is why this exists here rather than as another scraper: the session, the fencing
// and the operator's one-time consent are already built and proven for the DM lane, and this
// reuses all three rather than opening a second way in.
//
// Parsed from structural signals only, for the same reason the DM parser is: Instagram's class
// names are obfuscated and churn weekly. The og: meta tags and the embedded profile JSON are the
// long-lived surfaces — they are what Instagram itself publishes for link previews, so they
// outlive any visual redesign. Everything fails CLOSED with a named drift; an empty profile is
// drift, never an empty success.

export interface InstagramProfileFacts {
  handle: string;
  displayName: string | null;
  bio: string | null;
  category: string | null;
  website: string | null;
  followers: string | null;
  postCount: string | null;
  /** Captions/alt text from the grid, in page order — what the business actually posts about. */
  recentPostText: string[];
}

export interface InstagramProfileRead {
  facts: InstagramProfileFacts | null;
  drift: string[];
}

function metaContent(html: string, property: string): string | null {
  const pattern = new RegExp(`<meta[^>]+(?:property|name)=["']${property}["'][^>]*content=["']([^"']*)["']`, 'i');
  const alt = new RegExp(`<meta[^>]+content=["']([^"']*)["'][^>]*(?:property|name)=["']${property}["']`, 'i');
  const hit = pattern.exec(html) ?? alt.exec(html);
  const value = hit?.[1]?.trim();
  return value ? decodeEntities(value) : null;
}

/**
 * Instagram's og:description carries the counts and the bio in one line, e.g.
 * "1,234 Followers, 56 Following, 78 Posts - Valley Titans (@valleytitans) on Instagram: "Mesa arena football""
 * Parsed defensively: a missing part is simply null rather than a wrong value.
 */
export function parseInstagramOgDescription(description: string | null): { followers: string | null; postCount: string | null; bio: string | null } {
  if (!description) return { followers: null, postCount: null, bio: null };
  const followers = /([\d.,KMkm]+)\s+Followers/i.exec(description)?.[1] ?? null;
  const postCount = /([\d.,KMkm]+)\s+Posts/i.exec(description)?.[1] ?? null;
  const bioMatch = /on Instagram:\s*["“](.+?)["”]\s*$/is.exec(description.trim());
  return { followers, postCount, bio: bioMatch?.[1]?.trim() ?? null };
}

/** Pull the profile facts out of captured profile HTML. Fails CLOSED with named drift. */
export function extractInstagramProfileFromHtml(html: string, handle: string): InstagramProfileRead {
  const drift: string[] = [];
  const source = String(html ?? '');
  if (!source.trim()) return { facts: null, drift: ['INSTAGRAM_DOM_DRIFT: empty profile html'] };

  if (new RegExp(INSTAGRAM_SELECTORS.loginUsernameInput.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i').test(source)
    || /name=["']username["']/i.test(source)) {
    return { facts: null, drift: ['INSTAGRAM_SIGNED_OUT: the portal session is not authenticated for this read'] };
  }

  const ogTitle = metaContent(source, 'og:title');
  const ogDescription = metaContent(source, 'og:description');
  const { followers, postCount, bio } = parseInstagramOgDescription(ogDescription);

  // og:title is "Valley Titans (@valleytitans) • Instagram photos and videos"
  const displayName = ogTitle ? (/^(.+?)\s*\(@/.exec(ogTitle)?.[1]?.trim() ?? (ogTitle.split('•')[0].trim() || null)) : null;
  const category = /"category_name"\s*:\s*"([^"]+)"/i.exec(source)?.[1]
    ?? /"business_category_name"\s*:\s*"([^"]+)"/i.exec(source)?.[1] ?? null;
  const website = /"external_url"\s*:\s*"([^"]+)"/i.exec(source)?.[1] ?? null;

  // Grid alt text is the accessible description Instagram writes for each post.
  const recentPostText: string[] = [];
  const altPattern = /<img[^>]+alt=["']([^"']{8,300})["']/gi;
  for (let hit = altPattern.exec(source); hit && recentPostText.length < 12; hit = altPattern.exec(source)) {
    const text = decodeEntities(hit[1]).trim();
    if (!text || /profile picture/i.test(text)) continue;
    recentPostText.push(text);
  }

  if (!displayName && !bio && !recentPostText.length) {
    drift.push('INSTAGRAM_DOM_DRIFT: no profile signal (og tags and grid alt text both absent)');
    return { facts: null, drift };
  }
  if (!ogTitle) drift.push('INSTAGRAM_DOM_DRIFT: og:title missing — display name unresolved');
  if (!ogDescription) drift.push('INSTAGRAM_DOM_DRIFT: og:description missing — counts and bio unresolved');

  return {
    facts: {
      handle: handle.replace(/^@/, ''),
      displayName,
      bio,
      category: category ? decodeEntities(category) : null,
      website: website ? decodeEntities(website) : null,
      followers,
      postCount,
      recentPostText,
    },
    drift,
  };
}

/** The profile URL for a handle, normalised. */
export function instagramProfileUrl(handle: string): string {
  return `https://www.instagram.com/${String(handle ?? '').replace(/^@/, '').replace(/[^A-Za-z0-9._]/g, '')}/`;
}
