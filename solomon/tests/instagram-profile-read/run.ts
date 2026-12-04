// READING A BUSINESS'S INSTAGRAM THROUGH THE OPERATOR'S OWN PORTAL.
//
// Instagram has hardened logged-out extraction — yt-dlp on a public profile returns "Unable to
// extract data" (measured 2026-09-23) and the governed HTML fetch gets a sign-in shell. So the
// one host where a small local business most reliably posts is the one Solomon could not read,
// and it is exactly where the operator's own Google search found their client.
//
// Signed in through the portal the operator already opened once, the page simply renders. These
// checks pin the three properties that make that safe to call from a research turn: it is
// READ-ONLY, it NEVER opens a login by itself, and it is HONEST when it cannot read — because
// confident emptiness dressed as an answer is the failure this whole thread has been about.

import {
  extractInstagramProfileFromHtml, parseInstagramOgDescription, instagramProfileUrl,
} from '../../server/src/runtime/instagram-web-dom.js';
import { readInstagramProfile } from '../../server/src/runtime/instagram-profile-read.js';

let pass = 0;
let planned = 0;
function check(id: string, ok: boolean, detail: string): void {
  planned++;
  console.log(`  ${ok ? 'PASS' : 'FAIL'} ${id} ${detail}`);
  if (ok) pass++;
}

const PROFILE_HTML = `<!doctype html><html><head>
<meta property="og:title" content="Valley Titans (@valleytitans) &#039; Instagram photos and videos" />
<meta property="og:description" content="1,284 Followers, 312 Following, 96 Posts - Valley Titans (@valleytitans) on Instagram: &quot;Mesa arena football. Home games at the Mesa Convention Center.&quot;" />
</head><body>
<script>{"category_name":"Sports Team","external_url":"https://valleytitans.com"}</script>
<img alt="Valley Titans profile picture" src="x"/>
<img alt="Photo by Valley Titans on September 20, 2026. Team huddle before kickoff in Mesa." src="a"/>
<img alt="Photo by Valley Titans: new team alert, welcome to the league." src="b"/>
</body></html>`;

const SIGNED_OUT_HTML = `<!doctype html><html><body><form><input name="username" /><input name="password" /></form></body></html>`;

const liveSession: any = () => ({ provider: 'instagram', tenantId: 't', account: 'default', status: 'LIVE', adminUrl: null, openedAt: null, authenticatedAt: null, expiresAt: null });
const noSession: any = () => ({ provider: 'instagram', tenantId: 't', account: 'default', status: 'SIGNED_OUT', adminUrl: null, openedAt: null, authenticatedAt: null, expiresAt: null });

async function main(): Promise<void> {
  console.log('\n=== INSTAGRAM PROFILE READ ===\n');

  // ── Parsing the surfaces that outlive a redesign ────────────────────────────
  const parsed = extractInstagramProfileFromHtml(PROFILE_HTML, 'valleytitans');
  check('IPR-01', parsed.facts?.displayName === 'Valley Titans',
    `the display name comes from og:title (${parsed.facts?.displayName})`);
  check('IPR-02', /Mesa arena football/.test(String(parsed.facts?.bio)),
    `the bio is the business's own words (${String(parsed.facts?.bio).slice(0, 50)})`);
  check('IPR-03', parsed.facts?.category === 'Sports Team' && parsed.facts?.website === 'https://valleytitans.com',
    `category and site are read (${parsed.facts?.category}, ${parsed.facts?.website})`);
  check('IPR-04', parsed.facts?.followers === '1,284' && parsed.facts?.postCount === '96',
    `counts survive (${parsed.facts?.followers} followers, ${parsed.facts?.postCount} posts)`);
  check('IPR-05', parsed.facts?.recentPostText.length === 2
    && parsed.facts.recentPostText.every((text) => !/profile picture/i.test(text)),
    `post captions are kept and the avatar is not (${parsed.facts?.recentPostText.length})`);
  check('IPR-06', /new team alert/i.test(parsed.facts?.recentPostText.join(' ') ?? ''),
    'the "new team alert" post — the one the operator found on Google — is captured');

  const og = parseInstagramOgDescription('12.3K Followers, 45 Following, 1,002 Posts - X (@x) on Instagram: "hello"');
  check('IPR-07', og.followers === '12.3K' && og.postCount === '1,002' && og.bio === 'hello',
    'abbreviated and comma-grouped counts both parse');
  check('IPR-08', parseInstagramOgDescription(null).followers === null,
    'a missing description yields nulls, never invented values');

  // ── Fail closed ─────────────────────────────────────────────────────────────
  check('IPR-09', extractInstagramProfileFromHtml('', 'x').facts === null
    && extractInstagramProfileFromHtml('', 'x').drift.length > 0,
    'empty html is drift, never an empty success');
  const signedOut = extractInstagramProfileFromHtml(SIGNED_OUT_HTML, 'x');
  check('IPR-10', signedOut.facts === null && signedOut.drift.some((d) => d.startsWith('INSTAGRAM_SIGNED_OUT')),
    'a login form is recognised as signed-out, not parsed as a profile');
  const noSignal = extractInstagramProfileFromHtml('<html><body><p>nothing</p></body></html>', 'x');
  check('IPR-11', noSignal.facts === null && noSignal.drift.some((d) => d.includes('DRIFT')),
    'a rendered page with no profile signal is named drift');

  check('IPR-12', instagramProfileUrl('@valleytitans') === 'https://www.instagram.com/valleytitans/',
    'the handle is normalised into a profile url');

  // ── NEVER opens a login by itself ───────────────────────────────────────────
  let readCalled = false;
  const noSessionResult = await readInstagramProfile(
    { tenantId: 't', handle: 'valleytitans' },
    { sessionState: noSession, readPage: (async () => { readCalled = true; return { ok: true, data: PROFILE_HTML }; }) as any, adapter: {} },
  );
  check('IPR-13', noSessionResult.status === 'SESSION_REQUIRED' && readCalled === false,
    'with no live session nothing is opened and no page is touched');
  check('IPR-14', /signed in to the Instagram portal/i.test(noSessionResult.reason)
    && /will not sign in for you/i.test(noSessionResult.reason),
    'it says the operator must sign in, and that Solomon will not do it for them');

  // ── READ-ONLY: the read receives a page and only takes its html ─────────────
  const actions: string[] = [];
  const fakePage = {
    goto: async (target: string) => { actions.push(`goto:${target}`); },
    content: async () => { actions.push('content'); return PROFILE_HTML; },
    click: async () => { actions.push('click'); },
    fill: async () => { actions.push('fill'); },
  };
  const live = await readInstagramProfile(
    { tenantId: 't', handle: 'valleytitans' },
    {
      sessionState: liveSession,
      readPage: (async (args: any) => ({ ok: true, data: await args.read(fakePage) })) as any,
      adapter: {},
    },
  );
  check('IPR-15', live.status === 'READ' && live.facts?.displayName === 'Valley Titans',
    `a live session reads the profile (${live.status})`);
  check('IPR-16', actions.includes('goto:https://www.instagram.com/valleytitans/') && actions.includes('content')
    && !actions.includes('click') && !actions.includes('fill'),
    `only navigate + read html — nothing typed or clicked (${actions.join(', ')})`);
  check('IPR-17', /read through your signed-in Instagram portal/i.test(live.reason)
    && /Mesa arena football/.test(live.reason),
    'the answer says where it came from and carries the real facts');

  // ── Honest when the session dies mid-read ──────────────────────────────────
  const expired = await readInstagramProfile(
    { tenantId: 't', handle: 'valleytitans' },
    { sessionState: liveSession, readPage: (async () => ({ ok: true, data: SIGNED_OUT_HTML })) as any, adapter: {} },
  );
  check('IPR-18', expired.status === 'SESSION_REQUIRED' && /sign in again/i.test(expired.reason),
    'a session that lapsed between check and read is reported, not parsed as empty');

  const failed = await readInstagramProfile(
    { tenantId: 't', handle: 'valleytitans' },
    { sessionState: liveSession, readPage: (async () => ({ ok: false, status: 'READ_FAILED', reason: 'browser gone' })) as any, adapter: {} },
  );
  check('IPR-19', failed.status === 'READ_FAILED' && /browser gone/.test(failed.reason),
    'a failed read carries the portal\'s own reason');

  const threw = await readInstagramProfile(
    { tenantId: 't', handle: 'valleytitans' },
    { sessionState: liveSession, readPage: (async () => { throw new Error('page crashed'); }) as any, adapter: {} },
  );
  check('IPR-20', threw.status === 'READ_FAILED' && /page crashed/.test(threw.reason),
    'a thrown error never escapes into the turn');

  console.log(`\n=== INSTAGRAM PROFILE READ: ${pass}/${planned} passed ===\n`);
  if (pass !== planned) { console.error(`INCOMPLETE: ${pass}/${planned}`); process.exit(1); }
}

main().catch((e) => { console.error(e); process.exit(1); });
