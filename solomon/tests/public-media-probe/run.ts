// SOLOMON CAN READ THE PAGES ITS CLIENTS ACTUALLY LIVE ON.
//
// The operator's own Google search for their client returned a Facebook post first ("if you
// are in the mesa area") and an Instagram page third. Solomon could read neither: both are
// login-walled JavaScript shells, so the governed HTML fetch gets a sign-in screen. Their own
// site-media-fetch workflow already solved this with yt-dlp against PUBLIC endpoints, and
// Solomon had the socket for it — `fetchChannelMedia` — declared and left empty, so every lead
// run logged "Media tool (yt-dlp) not configured — skipped".
//
// It is attached by default now. These checks pin what that attachment may and may not do:
// public metadata only, never a download, never a credential, and an honest reason when a host
// refuses — a login wall must read as a login wall, not as "no results".

import {
  isPublicMediaHost, parsePublicMediaDump, probePublicMedia,
  DEFAULT_PROBE_TIMEOUT_MS, readFacebookUrl, preferReadableMediaUrl,
  resolveMediaShortlink, MAX_SHORTENER_HOPS,
} from '../../server/src/runtime/public-media-probe.js';

let pass = 0;
let planned = 0;
function check(id: string, ok: boolean, detail: string): void {
  planned++;
  console.log(`  ${ok ? 'PASS' : 'FAIL'} ${id} ${detail}`);
  if (ok) pass++;
}

async function main(): Promise<void> {
  console.log('\n=== PUBLIC MEDIA PROBE ===\n');

  // ── The hosts that matter, including the ones from the operator's search ────
  for (const url of [
    'https://facebook.com/valleytitans',
    'https://www.instagram.com/titans-arena-football',
    'https://www.youtube.com/@someclient',
    'https://tiktok.com/@shop',
    'https://x.com/team',
  ]) {
    check('PMP-01', isPublicMediaHost(url) === true, `readable host: ${url}`);
  }

  // ── And the ones the ordinary governed fetch should keep ───────────────────
  for (const url of ['https://valleytitans.com', 'https://abc15.com/news', 'https://en.wikipedia.org/wiki/X']) {
    check('PMP-02', isPublicMediaHost(url) === false, `ordinary fetch keeps: ${url}`);
  }
  check('PMP-03', isPublicMediaHost('file:///etc/passwd') === false && isPublicMediaHost('not a url') === false,
    'a non-http scheme or junk is never probed');

  // ── NO CREDENTIALS, EVER. This is the line that keeps the probe honest: it may ──
  // ── only ever see what a logged-out visitor sees.                              ──
  // A POST url, because a page is now refused before yt-dlp is ever spawned (PMP-18).
  let captured: string[] = [];
  await probePublicMedia('https://www.facebook.com/photos/new-team-alert/987654321', {
    runner: async (args) => { captured = args; return { code: 0, stdout: '', stderr: '' }; },
  });
  check('PMP-04', captured.includes('--no-cookies') && captured.includes('--no-cookies-from-browser'),
    'cookies are refused explicitly — no browser session is ever borrowed');
  check('PMP-05', captured.includes('--netrc-location') && captured.includes('/dev/null'),
    'stored credentials are pointed at nothing');
  check('PMP-06', captured.includes('--flat-playlist') && captured.includes('--dump-json') && captured.includes('--no-download'),
    'metadata only — nothing is ever downloaded onto an 8 GB box');

  // ── Parsing the real shape yt-dlp emits ────────────────────────────────────
  const dump = [
    '[info] some progress line that is not json',
    JSON.stringify({ title: 'New Team Alert: welcome the Valley Titans', webpage_url: 'https://facebook.com/valleytitans/posts/1', uploader: 'Valley Titans', description: 'If you are in the Mesa area, message us.' }),
    JSON.stringify({ title: 'Game highlights', url: 'https://facebook.com/valleytitans/posts/2' }),
    '{ broken json',
  ].join('\n');
  const parsed = parsePublicMediaDump(dump, 10);
  check('PMP-07', parsed.length === 2, `two real entries parsed, progress and broken lines ignored (${parsed.length})`);
  check('PMP-08', /Mesa/.test(String(parsed[0].description)) && parsed[0].uploader === 'Valley Titans',
    'the fields a research turn needs survive — including the Mesa line the operator saw on Google');
  check('PMP-09', parsePublicMediaDump(dump, 1).length === 1, 'the result count is capped');

  // ── Honest failure: a login wall must not read as "nothing there" ──────────
  const walled = await probePublicMedia('https://instagram.com/private', {
    runner: async () => ({ code: 1, stdout: '', stderr: 'ERROR: Requested content is not available, login required' }),
  });
  check('PMP-10', walled.ok === false && /login wall/i.test(walled.reason),
    `a login wall says so (${walled.reason})`);

  const missing = await probePublicMedia('https://youtube.com/@x', {
    runner: async () => ({ code: -1, stdout: '', stderr: 'spawn yt-dlp ENOENT' }),
  });
  check('PMP-11', missing.ok === false && /unavailable/i.test(missing.reason),
    `a missing binary degrades honestly rather than pretending (${missing.reason})`);

  const timedOut = await probePublicMedia('https://youtube.com/@x', {
    runner: async () => ({ code: -2, stdout: '', stderr: '' }),
  });
  check('PMP-12', timedOut.ok === false && /timed out/i.test(timedOut.reason),
    'a slow host is bounded and says so, so a research deadline cannot be held hostage');

  const good = await probePublicMedia('https://www.facebook.com/photos/new-team-alert/987654321', {
    runner: async () => ({ code: 0, stdout: dump, stderr: '' }),
  });
  check('PMP-13', good.ok === true && good.count === 2 && /without any credential/i.test(good.reason),
    'a real public read reports what it is');

  check('PMP-14', DEFAULT_PROBE_TIMEOUT_MS <= 15_000, `the default timeout fits inside a turn (${DEFAULT_PROBE_TIMEOUT_MS}ms)`);

  // ── The seam is actually filled now ────────────────────────────────────────
  const { defaultChannelMediaFetch } = await import('../../server/src/apps/leadengine/enrichment.js');
  check('PMP-15', typeof defaultChannelMediaFetch === 'function',
    'the lead engine no longer has an empty media seam to log "not configured" about');

  // ── FACEBOOK: A PAGE IS NOT A POST ──────────────────────────────────────────
  // MEASURED against the installed yt-dlp (2026.08.30) by probing each shape with a dummy id:
  // "Unsupported URL" means the SHAPE is not parsed; any other error means the shape is
  // recognised and only the id was fake. The operator's own Google result was
  // `facebook.com › photos › new-team-alert-...` — the /photos/<slug>/<id> shape below.
  for (const [url, kind] of [
    ['https://www.facebook.com/nasa/videos/1234567890', 'EXTRACTABLE'],
    ['https://www.facebook.com/watch/?v=1234567890', 'EXTRACTABLE'],
    ['https://www.facebook.com/nasa/posts/1234567890', 'EXTRACTABLE'],
    ['https://www.facebook.com/photos/new-team-alert/1234567890', 'EXTRACTABLE'],
    ['https://www.facebook.com/reel/1234567890', 'EXTRACTABLE'],
    ['https://www.facebook.com/permalink.php?story_fbid=123&id=456', 'EXTRACTABLE'],
    ['https://www.facebook.com/nasa', 'PAGE_ONLY'],
    ['https://www.facebook.com/nasa/videos', 'PAGE_ONLY'],
    ['https://www.facebook.com/watch/', 'PAGE_ONLY'],
    ['https://fb.watch/abc123/', 'SHORTENER'],
    ['https://www.facebook.com/share/p/abc123/', 'SHORTENER'],
    ['https://www.youtube.com/@NASA', 'NOT_FACEBOOK'],
  ] as const) {
    const reading = readFacebookUrl(url);
    check('PMP-16', reading.kind === kind, `${kind.padEnd(12)} ${url} (got ${reading.kind})`);
  }

  // A page must say what would work, not just fail.
  const pageReason = readFacebookUrl('https://www.facebook.com/valleytitans').reason;
  check('PMP-17', /page, not a post/i.test(pageReason) && /\/posts\/|posts/i.test(pageReason),
    `a page url explains what kind of link WOULD be readable (${pageReason.slice(0, 80)}...)`);

  // And it must not burn a subprocess and a timeout to find that out.
  let spawned = false;
  const pageProbe = await probePublicMedia('https://www.facebook.com/valleytitans', {
    runner: async () => { spawned = true; return { code: 1, stdout: '', stderr: 'Unsupported URL' }; },
  });
  check('PMP-18', spawned === false && pageProbe.ok === false && /page, not a post/i.test(pageProbe.reason),
    'a page url is refused before yt-dlp is ever spawned');

  // The extractable post DOES reach the probe.
  let postSpawned = false;
  await probePublicMedia('https://www.facebook.com/photos/new-team-alert/1234567890', {
    runner: async () => { postSpawned = true; return { code: 0, stdout: '', stderr: '' }; },
  });
  check('PMP-19', postSpawned === true, 'a specific post url is actually probed');

  // ── Choosing between what the search returned ───────────────────────────────
  // Research hands back page urls and post urls mixed together; preferring the post is the
  // difference between reading the source that answered the question and reporting nothing.
  check('PMP-20', preferReadableMediaUrl([
    'https://www.facebook.com/valleytitans',
    'https://www.facebook.com/photos/new-team-alert-lets-welcome/987654321',
  ]) === 'https://www.facebook.com/photos/new-team-alert-lets-welcome/987654321',
    'the post outranks the page');

  check('PMP-21', preferReadableMediaUrl(['https://valleytitans.com', 'https://abc15.com']) === null,
    'nothing to probe when no media host is present — the ordinary fetch keeps those');

  check('PMP-22', preferReadableMediaUrl([
    'https://www.facebook.com/valleytitans',
    'https://www.youtube.com/@valleytitans',
  ]) === 'https://www.youtube.com/@valleytitans',
    'a readable YouTube channel beats an unreadable Facebook page');

  // ── FOLLOWING A SHORTENER TO THE POST ───────────────────────────────────────
  // fb.watch and /share/p/ carry no id; the post they point at is readable. One redirect is
  // the only thing that stood between Solomon and that source. Every hop is screened, because
  // a shortener is an open redirect by nature — whoever owns the link owns where it lands.
  const POST = 'https://www.facebook.com/photos/new-team-alert/987654321';

  const hopTo = (map: Record<string, string>): any =>
    async (url: string) => (map[url] ? { status: 302, location: map[url] } : { status: 200, location: null });

  const oneHop = await resolveMediaShortlink('https://fb.watch/abc123/', {
    probe: hopTo({ 'https://fb.watch/abc123/': POST }),
  });
  check('PMP-23', oneHop.ok === true && oneHop.url === POST && oneHop.hops === 1,
    `fb.watch resolves to the post it points at (${oneHop.url})`);

  const shareHop = await resolveMediaShortlink('https://www.facebook.com/share/p/abc123/', {
    probe: hopTo({ 'https://www.facebook.com/share/p/abc123/': POST }),
  });
  check('PMP-24', shareHop.ok === true && shareHop.url === POST,
    'a /share/p/ link resolves the same way');

  const twoHops = await resolveMediaShortlink('https://fb.watch/abc123/', {
    probe: hopTo({
      'https://fb.watch/abc123/': 'https://www.facebook.com/share/p/xyz/',
      'https://www.facebook.com/share/p/xyz/': POST,
    }),
  });
  check('PMP-25', twoHops.ok === true && twoHops.url === POST && twoHops.hops === 2,
    'a chain of shorteners is followed to the end');

  // ── The screening that makes following safe ─────────────────────────────────
  const offPlatform = await resolveMediaShortlink('https://fb.watch/abc123/', {
    probe: hopTo({ 'https://fb.watch/abc123/': 'https://totally-unrelated.example.com/x' }),
  });
  check('PMP-26', offPlatform.ok === false && /off-platform/i.test(offPlatform.reason)
    && offPlatform.url === 'https://fb.watch/abc123/',
    `a chain leaving the media hosts is refused, not followed (${offPlatform.reason})`);

  const looped = await resolveMediaShortlink('https://fb.watch/abc123/', {
    probe: hopTo({
      'https://fb.watch/abc123/': 'https://www.facebook.com/share/p/xyz/',
      'https://www.facebook.com/share/p/xyz/': 'https://fb.watch/abc123/',
    }),
  });
  check('PMP-27', looped.ok === false && /loop/i.test(looped.reason),
    'a redirect loop is detected rather than followed forever');

  const endless = await resolveMediaShortlink('https://fb.watch/a0/', {
    probe: async (url: string) => ({ status: 302, location: `https://www.facebook.com/share/p/${Math.random().toString(36).slice(2)}/` }),
  });
  check('PMP-28', endless.ok === false && endless.hops === MAX_SHORTENER_HOPS && /abandoned/i.test(endless.reason),
    `an endless chain is bounded at ${MAX_SHORTENER_HOPS} hops`);

  const toPage = await resolveMediaShortlink('https://fb.watch/abc123/', {
    probe: hopTo({ 'https://fb.watch/abc123/': 'https://www.facebook.com/valleytitans' }),
  });
  check('PMP-29', toPage.ok === false, 'a shortener that lands on a PAGE is still not readable');

  const notShort = await resolveMediaShortlink(POST, { probe: hopTo({}) });
  check('PMP-30', notShort.ok === false && /not a shortener/i.test(notShort.reason),
    'a direct post url is not put through the follower');

  // ── End to end: the shortener is probed as the post it resolves to ──────────
  let probedUrl = '';
  const followed = await probePublicMedia('https://fb.watch/abc123/', {
    redirectProbe: hopTo({ 'https://fb.watch/abc123/': POST }),
    runner: async (args) => {
      probedUrl = args[args.length - 1];
      return { code: 0, stdout: JSON.stringify({ title: 'New Team Alert: welcome the Valley Titans', webpage_url: POST }), stderr: '' };
    },
  });
  check('PMP-31', probedUrl === POST,
    `the shortener is probed as the POST it resolves to, not as itself (${probedUrl})`);
  check('PMP-32', followed.ok === true && /Valley Titans/.test(followed.items[0]?.title ?? ''),
    'and the post is actually read');

  const unresolvable = await probePublicMedia('https://fb.watch/abc123/', {
    redirectProbe: hopTo({ 'https://fb.watch/abc123/': 'https://elsewhere.example.com/x' }),
    runner: async () => { throw new Error('must not be spawned'); },
  });
  check('PMP-33', unresolvable.ok === false && /off-platform/i.test(unresolvable.reason),
    'an unresolvable shortener never reaches yt-dlp and says why');

  console.log(`\n=== PUBLIC MEDIA PROBE: ${pass}/${planned} passed ===\n`);
  if (pass !== planned) { console.error(`INCOMPLETE: ${pass}/${planned}`); process.exit(1); }
}

main().catch((e) => { console.error(e); process.exit(1); });
