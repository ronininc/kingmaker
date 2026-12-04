import { spawn } from 'node:child_process';

// ── PUBLIC MEDIA PROBE (yt-dlp) ──────────────────────────────────────────────────
//
// The operator's own Google search for their client returned a Facebook post and an Instagram
// page first. Solomon could not read either: those hosts are login-walled JavaScript shells, so
// the governed HTML fetch gets a sign-in screen, and the pages where a small local business
// actually lives are structurally invisible to it. Their own site-media-fetch workflow already
// solves this with yt-dlp against PUBLIC endpoints, and Solomon had the socket for it —
// `fetchChannelMedia` in the lead engine — declared and left empty, so every run logged
// "Media tool (yt-dlp) not configured — skipped" and moved on.
//
// This fills it, permanently, rather than leaving it as something the operator invokes by hand.
//
// What this is NOT: it is not a way into anything private. yt-dlp is run WITHOUT credentials,
// cookies or a netrc, so it sees exactly what a logged-out visitor sees and nothing more. A page
// that requires a login simply fails, and failing is the correct outcome — the alternative would
// be Solomon holding a session on the operator's behalf, which is the connector lane's job and
// is gated there for good reasons.
//
// Bounded on purpose: a flat metadata dump (never a download), a hard timeout, a capped result
// count, and stdout read into a bounded buffer. A research turn has a deadline and a subprocess
// that streams video into memory would blow both it and the 8 GB box.

/** Hosts whose public pages are readable this way but not by an HTML fetch. */
const MEDIA_HOSTS = /(?:^|\.)(?:youtube\.com|youtu\.be|facebook\.com|fb\.watch|instagram\.com|tiktok\.com|x\.com|twitter\.com|vimeo\.com|dailymotion\.com|twitch\.tv|soundcloud\.com)$/i;

export interface PublicMediaItem {
  title: string;
  url: string;
  uploader?: string;
  description?: string;
}

export interface PublicMediaResult {
  ok: boolean;
  /** Entries yt-dlp could see without any credential. */
  items: PublicMediaItem[];
  count: number;
  /** Honest reason when nothing came back — never dressed as an empty success. */
  reason: string;
}

export interface PublicMediaProbeOptions {
  timeoutMs?: number;
  maxItems?: number;
  /** Injected in tests so the contract is provable without the binary or the network. */
  runner?: (args: string[], timeoutMs: number) => Promise<{ code: number; stdout: string; stderr: string }>;
  /** Injected in tests so a shortener can be followed without a real redirect. */
  redirectProbe?: RedirectProbe;
}

export const DEFAULT_PROBE_TIMEOUT_MS = 12_000;
export const DEFAULT_MAX_ITEMS = 10;
const MAX_STDOUT_BYTES = 2_000_000;

/** Is this a host whose public content yt-dlp can read but an HTML fetch cannot? */
export function isPublicMediaHost(url: string): boolean {
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
    return MEDIA_HOSTS.test(parsed.hostname.replace(/^www\./, ''));
  } catch { return false; }
}

/** Spawn yt-dlp with a hard timeout and a bounded stdout buffer. Never throws. */
const spawnRunner = (args: string[], timeoutMs: number): Promise<{ code: number; stdout: string; stderr: string }> =>
  new Promise((resolve) => {
    let stdout = '';
    let stderr = '';
    let settled = false;
    const done = (code: number) => { if (!settled) { settled = true; resolve({ code, stdout, stderr }); } };
    let child: ReturnType<typeof spawn>;
    try {
      child = spawn('yt-dlp', args, { stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (error) {
      resolve({ code: -1, stdout: '', stderr: (error as Error)?.message ?? 'spawn failed' });
      return;
    }
    const timer = setTimeout(() => { try { child.kill('SIGKILL'); } catch { /* already gone */ } done(-2); }, timeoutMs);
    child.stdout?.on('data', (chunk) => {
      if (stdout.length < MAX_STDOUT_BYTES) stdout += String(chunk);
      else { try { child.kill('SIGKILL'); } catch { /* already gone */ } }
    });
    child.stderr?.on('data', (chunk) => { if (stderr.length < 20_000) stderr += String(chunk); });
    child.on('error', (error) => { clearTimeout(timer); stderr += String(error?.message ?? error); done(-1); });
    child.on('close', (code) => { clearTimeout(timer); done(typeof code === 'number' ? code : -1); });
  });

/** Parse yt-dlp's newline-delimited JSON into the fields a research turn can use. */
export function parsePublicMediaDump(stdout: string, maxItems: number): PublicMediaItem[] {
  const items: PublicMediaItem[] = [];
  for (const line of String(stdout ?? '').split('\n')) {
    const trimmed = line.trim();
    if (!trimmed.startsWith('{')) continue;
    try {
      const row = JSON.parse(trimmed) as Record<string, unknown>;
      const url = String(row.webpage_url ?? row.url ?? '').trim();
      const title = String(row.title ?? row.fulltitle ?? '').trim();
      if (!url && !title) continue;
      items.push({
        title: title || url,
        url,
        uploader: typeof row.uploader === 'string' ? row.uploader : undefined,
        description: typeof row.description === 'string' ? row.description.slice(0, 600) : undefined,
      });
      if (items.length >= maxItems) break;
    } catch { /* a non-JSON progress line is not an error */ }
  }
  return items;
}

/**
 * Read what a logged-out visitor can see at a public media URL.
 *
 * `--flat-playlist --dump-json` asks for metadata only, so nothing is downloaded. No cookies,
 * no netrc, no credentials of any kind: what comes back is public or nothing comes back.
 */
export async function probePublicMedia(url: string, options: PublicMediaProbeOptions = {}): Promise<PublicMediaResult> {
  if (!isPublicMediaHost(url)) {
    return { ok: false, items: [], count: 0, reason: 'not a public media host — the ordinary governed fetch owns this URL' };
  }
  // A Facebook PAGE has nothing to extract, and saying so plainly is more use than spending a
  // subprocess and a timeout to be told "Unsupported URL". The operator's own Google result was
  // a POST, which is readable — so the distinction is the difference between reading the source
  // that answered their question and reporting a dead end.
  const facebook = readFacebookUrl(url);
  if (facebook.kind === 'PAGE_ONLY') {
    return { ok: false, items: [], count: 0, reason: facebook.reason };
  }

  // A shortener carries no id of its own. The post it points at is readable, so the only thing
  // between Solomon and that source is one redirect — follow it, screening every hop, and probe
  // what it actually lands on. An unresolved shortener is reported as such rather than guessed.
  let target = url;
  if (facebook.kind === 'SHORTENER') {
    const resolved = await resolveMediaShortlink(url, { probe: options.redirectProbe });
    if (!resolved.ok) return { ok: false, items: [], count: 0, reason: resolved.reason };
    target = resolved.url;
    if (readFacebookUrl(target).kind === 'PAGE_ONLY') {
      return { ok: false, items: [], count: 0, reason: `the link resolved to a Facebook page rather than a post (${target})` };
    }
  }

  const timeoutMs = Math.max(1_000, options.timeoutMs ?? DEFAULT_PROBE_TIMEOUT_MS);
  const maxItems = Math.max(1, options.maxItems ?? DEFAULT_MAX_ITEMS);
  const run = options.runner ?? spawnRunner;

  const args = [
    '--flat-playlist', '--dump-json',
    '--no-warnings', '--ignore-errors',
    '--no-download',
    // Explicitly refuse every credential path, so this can only ever see public material.
    '--no-cookies', '--no-cookies-from-browser', '--netrc-location', '/dev/null',
    '--playlist-end', String(maxItems),
    '--socket-timeout', String(Math.ceil(timeoutMs / 1000)),
    target,
  ];

  const { code, stdout, stderr } = await run(args, timeoutMs);
  const items = parsePublicMediaDump(stdout, maxItems);
  if (items.length) return { ok: true, items, count: items.length, reason: 'public metadata read without any credential' };
  if (code === -2) return { ok: false, items: [], count: 0, reason: `timed out after ${timeoutMs}ms` };
  if (code === -1) return { ok: false, items: [], count: 0, reason: `yt-dlp unavailable: ${stderr.slice(0, 200) || 'not installed'}` };
  const login = /login|sign in|private|not available|rate.?limit/i.test(stderr);
  return {
    ok: false, items: [], count: 0,
    reason: login
      ? 'the host served a login wall — nothing here is public, so nothing was read'
      : `no public entries (${stderr.slice(0, 160) || `exit ${code}`})`,
  };
}

// ── FACEBOOK URL SHAPES ──────────────────────────────────────────────────────────
//
// A bare Facebook PAGE is not extractable; a specific POST is. That distinction decides
// whether Solomon can read the source that answered the operator's own Google search, which was
// `facebook.com › photos › new-team-alert-...` — a post, not a page.
//
// The map below is MEASURED against the installed yt-dlp (2026.08.30), not assumed: each shape
// was probed with a dummy id, and "Unsupported URL" means the shape itself is not parsed, while
// any other error means the shape is recognised and only the id was fake.
//
//   recognised   /<page>/videos/<id>   /watch/?v=<id>        /<page>/posts/<id>
//                /photos/<slug>/<id>   /reel/<id>            /permalink.php?story_fbid=&id=
//                /story.php?story_fbid=&id=
//   not parsed   /<page>  (bare page)  /<page>/videos (index) /<page>/photos/<id>
//                /photo/?fbid=         /share/p/<id>          fb.watch/<id>
//
// The last two are shorteners: they carry no id of their own and resolve to a canonical URL,
// so they are reported as resolvable rather than lumped in with a page that genuinely has
// nothing to extract. Telling those apart is the difference between "give me the post link"
// and "this link needs following first".

const FB_EXTRACTABLE: readonly RegExp[] = [
  /^\/[^/]+\/videos\/[0-9]+/i,
  /^\/watch\/?$/i,                    // with ?v=
  /^\/[^/]+\/posts\/[0-9A-Za-z]+/i,
  /^\/photos\/[^/]+\/[0-9]+/i,
  /^\/reel\/[0-9]+/i,
  /^\/permalink\.php$/i,
  /^\/story\.php$/i,
];

const FB_SHORTENER: readonly RegExp[] = [/^\/share\/[a-z]\/[^/]+/i];

export type FacebookUrlKind = 'EXTRACTABLE' | 'SHORTENER' | 'PAGE_ONLY' | 'NOT_FACEBOOK';

export interface FacebookUrlReading {
  kind: FacebookUrlKind;
  /** What to tell the operator when nothing can be read from this link. */
  reason: string;
}

/** Classify a Facebook URL by whether a public post can actually be read from it. */
export function readFacebookUrl(url: string): FacebookUrlReading {
  let parsed: URL;
  try { parsed = new URL(url); } catch { return { kind: 'NOT_FACEBOOK', reason: 'not a url' }; }
  const host = parsed.hostname.replace(/^www\./, '').toLowerCase();
  if (host === 'fb.watch') {
    return { kind: 'SHORTENER', reason: 'an fb.watch link carries no id of its own — it has to be followed to its canonical post first' };
  }
  if (host !== 'facebook.com' && host !== 'm.facebook.com' && host !== 'web.facebook.com') {
    return { kind: 'NOT_FACEBOOK', reason: 'not a facebook url' };
  }
  const path = parsed.pathname.replace(/\/+$/, '') || '/';
  if (FB_SHORTENER.some((re) => re.test(path))) {
    return { kind: 'SHORTENER', reason: 'a share link carries no id of its own — it has to be followed to its canonical post first' };
  }
  // /watch needs its v= parameter to be a post rather than the watch index.
  if (/^\/watch\/?$/i.test(path) && !parsed.searchParams.get('v')) {
    return { kind: 'PAGE_ONLY', reason: 'the watch index is not a post' };
  }
  if ((/^\/permalink\.php$/i.test(path) || /^\/story\.php$/i.test(path)) && !parsed.searchParams.get('story_fbid')) {
    return { kind: 'PAGE_ONLY', reason: 'a permalink without a story id is not a post' };
  }
  if (FB_EXTRACTABLE.some((re) => re.test(path))) {
    return { kind: 'EXTRACTABLE', reason: 'a specific post — readable without a login' };
  }
  return {
    kind: 'PAGE_ONLY',
    reason: 'this is a Facebook page, not a post. A page needs a login to read, but a specific post link (a /posts/, /videos/, /photos/ or /reel/ url) can be read without one',
  };
}

/**
 * Choose the URL most likely to yield a public read.
 *
 * Research hands back whatever the search returned — page urls, profile urls, post urls, all
 * mixed. Preferring an extractable post over a bare page is the whole difference between
 * reading the source that answered the operator's question and reporting that nothing could be
 * read. Order is otherwise preserved, so a better-ranked post still wins over a worse one.
 */
export function preferReadableMediaUrl(urls: readonly string[]): string | null {
  const candidates = urls.filter((url) => isPublicMediaHost(url));
  if (!candidates.length) return null;
  const facebook = candidates.filter((url) => readFacebookUrl(url).kind !== 'NOT_FACEBOOK');
  const extractable = facebook.find((url) => readFacebookUrl(url).kind === 'EXTRACTABLE');
  if (extractable) return extractable;
  // A non-Facebook media host (YouTube, TikTok) is readable as-is.
  const other = candidates.find((url) => readFacebookUrl(url).kind === 'NOT_FACEBOOK');
  if (other) return other;
  const shortener = facebook.find((url) => readFacebookUrl(url).kind === 'SHORTENER');
  return shortener ?? candidates[0] ?? null;
}

// ── FOLLOWING A SHORTENER TO THE POST IT POINTS AT ───────────────────────────────
//
// fb.watch/<id> and facebook.com/share/p/<id> carry no id of their own: they are redirects to
// a canonical post. yt-dlp refuses them ("Unsupported URL"), and the post they point at is
// perfectly readable — so the only thing standing between Solomon and that source is one
// redirect it never followed.
//
// Followed deliberately rather than by handing `redirect: 'follow'` to the fetcher: every hop
// is checked before it is taken. A shortener is an OPEN REDIRECT by nature — whoever controls
// the link controls where it lands — so a chain that leaves the media hosts is refused rather
// than followed somewhere Solomon was never asked to go. Bounded hops, a bounded timeout, no
// credentials, and HEAD-then-GET so a redirect costs no body.

/** Hosts a shortener chain is allowed to land on. Anywhere else, the chain is abandoned. */
// The shorteners themselves belong here: a chain legitimately hops shortener -> shortener, and
// omitting them made a redirect BACK to fb.watch read as "off-platform", which masked the loop
// check behind it. The loop and hop bounds are what stop a circular chain, not the host list.
const SHORTENER_DESTINATION_OK = /(?:^|\.)(?:facebook\.com|fb\.watch|youtube\.com|youtu\.be|tiktok\.com|instagram\.com|vimeo\.com|twitch\.tv|x\.com|twitter\.com)$/i;

export const MAX_SHORTENER_HOPS = 5;

export interface ShortlinkResolution {
  ok: boolean;
  /** The canonical URL, or the original when it could not be resolved. */
  url: string;
  hops: number;
  reason: string;
}

export type RedirectProbe = (url: string, timeoutMs: number) => Promise<{ status: number; location: string | null }>;

const governedRedirectProbe: RedirectProbe = async (url, timeoutMs) => {
  const { governedFetch } = await import('./internet-governance.js');
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    // HEAD first: a redirect has no body worth downloading. `manual` keeps each hop visible so
    // it can be screened before it is taken.
    const response = await governedFetch(url, {
      method: 'HEAD', redirect: 'manual', signal: controller.signal,
    }, 'public-media-shortlink') as { status?: number; headers?: { get(name: string): string | null }; url?: string };
    const status = Number(response?.status ?? 0);
    const location = response?.headers?.get?.('location') ?? null;
    // Some hosts answer a HEAD with 200 and resolve client-side; the final url is then whatever
    // the fetcher settled on.
    if (!location && response?.url && response.url !== url) return { status: 302, location: response.url };
    return { status, location };
  } finally { clearTimeout(timer); }
};

/**
 * Walk a shortener to the post it points at.
 *
 * Returns the original URL untouched on any refusal — an unresolved shortener is not an error,
 * it is simply a link Solomon could not open, and saying so beats guessing a destination.
 */
export async function resolveMediaShortlink(
  url: string,
  options: { probe?: RedirectProbe; maxHops?: number; timeoutMs?: number } = {},
): Promise<ShortlinkResolution> {
  const start = readFacebookUrl(url);
  if (start.kind !== 'SHORTENER') {
    return { ok: false, url, hops: 0, reason: 'not a shortener — nothing to follow' };
  }
  const probe = options.probe ?? governedRedirectProbe;
  const maxHops = Math.max(1, Math.min(options.maxHops ?? MAX_SHORTENER_HOPS, MAX_SHORTENER_HOPS));
  const timeoutMs = Math.max(1_000, options.timeoutMs ?? 6_000);

  let current = url;
  const seen = new Set<string>([current]);
  for (let hop = 1; hop <= maxHops; hop++) {
    let result: { status: number; location: string | null };
    try { result = await probe(current, timeoutMs); }
    catch (error) { return { ok: false, url, hops: hop - 1, reason: `could not follow the link: ${(error as Error)?.message ?? 'unknown error'}` }; }

    if (!result.location || result.status < 300 || result.status >= 400) {
      // No further redirect. If we have actually moved somewhere readable, that is the answer.
      const settled = readFacebookUrl(current);
      if (current !== url && settled.kind === 'EXTRACTABLE') {
        return { ok: true, url: current, hops: hop - 1, reason: 'followed the link to its post' };
      }
      return { ok: false, url, hops: hop - 1, reason: 'the link did not resolve to a readable post' };
    }

    let next: string;
    try { next = new URL(result.location, current).toString(); }
    catch { return { ok: false, url, hops: hop, reason: 'the link redirected somewhere unreadable' }; }

    let host: string;
    try { host = new URL(next).hostname.replace(/^www\./, ''); }
    catch { return { ok: false, url, hops: hop, reason: 'the link redirected somewhere unreadable' }; }

    // A shortener is an open redirect by nature. Leaving the media hosts means the chain is no
    // longer going where Solomon was asked to look, so it is abandoned rather than followed.
    if (!SHORTENER_DESTINATION_OK.test(host)) {
      return { ok: false, url, hops: hop, reason: `the link redirects off-platform (${host}) — not followed` };
    }
    if (seen.has(next)) return { ok: false, url, hops: hop, reason: 'the link redirects in a loop' };
    seen.add(next);
    current = next;

    const reading = readFacebookUrl(current);
    if (reading.kind === 'EXTRACTABLE' || reading.kind === 'NOT_FACEBOOK') {
      return { ok: true, url: current, hops: hop, reason: 'followed the link to its post' };
    }
  }
  return { ok: false, url, hops: maxHops, reason: `still redirecting after ${maxHops} hops — abandoned` };
}
