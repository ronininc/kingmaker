#!/usr/bin/env tsx
/**
 * CRM ENGINES — Solomon drives the Ronin CRM's engine floor over MCP (fake CRM; no network)
 *
 * Measured 2026-09-25 against the live CRM: 7 of 12 CRM asks failed — every engine ask fell through to a
 * contact capture ("Who is the customer?"), a named contact was researched on the web, "market forecast" hit
 * the places lane, and "add Maria Lopez to the crm" lost the name. This suite pins the fixes.
 *
 *   ENG-01  parser: every engine phrasing maps to its command; "how do I underwrite…" / "build a site" /
 *           "what is a partner" are NOT engine commands
 *   ENG-02  routing: engine asks and known-contact questions route to 'crm' (before codegen/research)
 *   ENG-03  reads answer from the CRM tools (ventures, partners, acquisitions, skills, stack, signals)
 *   ENG-04  a compound read question answers BOTH parts
 *   ENG-05  underwrite: no deal named → lists candidates and asks; missing ARV → says what is needed
 *   ENG-06  underwrite: proposes (READY) and calls NOTHING until go-ahead; execute calls underwrite_deal once
 *           with the resolved id and writes an EXECUTED ledger receipt
 *   ENG-07  a CRM refusal ({ok:false}) at execute is a FAILED receipt, never "Done"
 *   ENG-08  run-autopilot / outreach pause / booking link / create partner / create blog: READY, nothing called
 *   ENG-09  an unrecognised CRM ask gets the honest capability list — not "Who is the customer?"
 *   ENG-10  "add Maria Lopez to the crm, 602-…" proposes the capture with the name
 *   ENG-11  "tell me about <known contact>" reads the CRM record
 *   ENG-12  forecast: "latest market forecast in the crm" is claimed; "weather forecast" is not
 *   ENG-13  "find the deal on Main St" searches acquisitions — never a contact named "the"
 *   ENG-14  THE MORNING ORDER: any "run my day" phrasing (incl. Robbie's own long one) is ONE run-day command → crm;
 *           proposes, calls nothing until go-ahead, then run_day once (arm_safe) and speaks what waits on him;
 *           plain inbox asks stay with the comms briefing
 *   ENG-15  comps ARV by voice: "estimate the ARV on 123 Main St" answers the county-comps proposal (no write);
 *           "confirm the ARV on 123 Main St with medium repairs" proposes, then confirm_arv once with the level
 *   ENG-16  site scan: "scan the entire site" / "scan ronininc.org" / "any broken links on X" route to crm and read
 *           the CRM's scan_site (own site = no domain); a named site without a domain is asked for, never guessed;
 *           a crawl that ran out of time never claims "nothing broken"; "scan this receipt" / "scan reddit.com for
 *           leads" / "how do I scan my site" are not site scans; nor is a file or runtime name ("audit route-dispatch.ts
 *           for bugs", "scan package.json for vulnerabilities", "audit my node.js app") or a build ("build a 404 page
 *           for my site") — those never reach the CRM crawler
 *
 * Run: node --experimental-sqlite ./server/node_modules/tsx/dist/cli.mjs tests/crm-engines/run.ts
 */
import assert from 'node:assert/strict';
import { bootstrapMetaGovernanceStorage, initMetaGovernanceTestRuntime } from '../meta-governance/setup.js';

let passed = 0;
function check(label: string, cond: boolean, detail = ''): void { assert.ok(cond, `FAIL ${label} ${detail}`); console.log(`PASS ${label}`); passed += 1; }

type Call = { tool: string; args: Record<string, unknown> };

function fakeCrm(RoninCrm: any, opts: { underwriteOk?: boolean; scanTimeout?: boolean } = {}) {
  const calls: Call[] = [];
  const data: Record<string, unknown> = {
    list_ventures: { contacts: 294, deals_open: 3444, cash_buyers: 100, campaigns_active: 0, campaigns_client: 1, campaigns_recruit: 0, blogs_active: 0, blogs_total: 1, blog_posts: 0, blogs: [{ title: 'Ronin Field Notes', enabled: 0 }], store_products: 23, store_orders: 0, reps_active: 1, reps_total: 2, revenue_received_cents: 0 },
    acquisitions_snapshot: { enabled: true, discount_pct: 70, default_fee_cents: 1_000_000, active_buyers: 100, stages: [{ stage: 'sourced', n: 3444 }] },
    partners_snapshot: { partners: [{ name: 'Andre', kind: 'reseller', status: 'active', clicks: 3, conversions: 1, paid_cents: 0 }], referrals_by_status: [], payouts: [], programs: [{ name: 'PartnerStack', connected: 0 }] },
    list_skills: { count: 2, skills: [{ slug: 'website-build-standard', name: 'Website build standard' }, { slug: 'commerce-spine', name: 'Commerce spine' }] },
    recommend_stack: { goal: 'restaurant site', confident: true, recipe: { title: 'Restaurant site + ordering', note: 'menu, hours, ordering', stack: ['website-build-standard', 'commerce-spine', 'clover-connector'] }, buildOrder: ['Pull the real menu and hours'] },
    list_control_signals: { signals: [] },
    list_campaigns: { campaigns: [{ id: 'c1', name: 'Spring Roofers', status: 'active', campaign_kind: 'client' }] },
    list_leads: { leads: [{ id: 'k1', name: 'Iridescent Counseling', status: 'lead', created_at: 1 }, { id: 'k2', name: 'ACP Painting Scottsdale', status: 'lead', created_at: 1 }] },
    get_contact: { contact: { id: 'k1', name: 'Iridescent Counseling', status: 'lead', created_at: 1 }, deals: [], meetings: [{ id: 'm1', title: 'Intro call', status: 'proposed', starts_at: null }], activities: [] },
    run_day: { ok: true, summary: 'Ran 11 of 12 routines. Armed 7 internal daemons. Off: pipeline-autopilot. 14 new leads in the last 24h. 3 items wait on your approval.', armed: ['geocoder'], routines: [{ id: 'ebay-sync', label: 'eBay sync + suggestions', state: 'error', note: 'eBay not connected' }], awaiting_approval: { unread_replies: 2, ebay_actions: 1, pipeline_actions: 0 } },
    estimate_arv: { sqft: 1785, comps: [{ month: '02/01/2026', price: 870000, sqft: 1684, ppsf: 517 }, { month: '05/01/2026', price: 660000, sqft: 1898, ppsf: 348 }, { month: '06/01/2026', price: 615000, sqft: 1828, ppsf: 336 }], median_ppsf: 355, p75_ppsf: 371, as_is_cents: 63363200, arv_cents: 66265600, confidence: 'high', basis: 'same subdivision (PARKCREST), same property use' },
    confirm_arv: { ok: true, arv_cents: 66265600, repair_cents: 6247500 },
    run_autopilot: { ok: true }, outreach_control: { ok: true }, send_booking_link: { ok: true }, create_partner: { id: 'p1', referral_code: 'RONIN-JANE' }, create_blog: { ok: true, slug: 'desert-roofing', url: '/blog/desert-roofing' },
    scan_site: opts.scanTimeout ? { domain: 'ronininc.org', crawl: { status: 'timeout' }, render: { status: 'timeout' }, exposure: { status: 'timeout' }, need: { status: 'timeout' } } : {
      domain: 'ronininc.org', elapsed_ms: 3973, summary: '35 pages, 93 assets and 17 outbound links checked on https://ronininc.org: 2 broken.',
      crawl: { origin: 'https://ronininc.org', pages_checked: 35, assets_checked: 93, external_checked: 17, broken_pages: [],
        broken_assets: [{ url: 'https://ronininc.org/media/hero/ronin-hero-v1-4k-hevc.mp4', status: 404, from: 'https://ronininc.org/' }, { url: 'https://ronininc.org/media/hero/ronin-hero-v1-4k.mp4', status: 404, from: 'https://ronininc.org/' }],
        broken_external: [], blocked_external: [{ url: 'https://idesignstrategy.medium.com/robinhoods-ai', status: 403, from: 'https://ronininc.org/blog/journal/x' }], insecure_links: [], truncated: false, truncated_reason: null },
      render: { status: 'ok', pages_rendered: 5, truncated: false, truncated_reason: null,
        failed_requests: [{ url: 'https://ronininc.org/assets/ref/plate-9.jpg', status: 404, from: 'https://ronininc.org/menu/' }],
        page_errors: [{ page: 'https://ronininc.org/menu/', message: "Cannot read properties of null (reading 'addEventListener')" }],
        console_errors: [{ page: 'https://ronininc.org/', message: "Refused to load the script 'https://static.cloudflareinsights.com/beacon.min.js' because it violates the Content Security Policy" }],
        script_links_found: 4, script_links_checked: 2, broken_script_links: [], blocked_script_links: [] },
      exposure: { score: 0, summary: 'No obvious openings from passive checks.', findings: [] },
      need: { score: 0.08, reason: 'no website form found' },
    },
    underwrite_deal: opts.underwriteOk === false ? { ok: false, mao_cents: null, reason: 'Needs a confirmed ARV and repair estimate.' } : { ok: true, mao_cents: 16_000_000 },
  };
  const crm = new RoninCrm({
    async callTool(tool: string, args: Record<string, unknown> = {}) {
      calls.push({ tool, args });
      if (tool === 'list_acquisition_deals') {
        const all = [
          { id: 'd1', address: '123 Main St', city: 'Phoenix', state: 'AZ', stage: 'underwriting', arv_cents: 30_000_000, repair_cents: 4_000_000, mao_cents: null },
          { id: 'd2', address: '456 Oak Ave', city: 'Mesa', state: 'AZ', stage: 'sourced', arv_cents: null, repair_cents: null, mao_cents: null },
          { id: 'd3', address: '789 Pine Rd', city: 'Tempe', state: 'AZ', stage: 'sourced', arv_cents: null, repair_cents: null, mao_cents: null },
        ];
        const q = String(args.q ?? '').toLowerCase();
        const hit = q ? all.filter((d) => `${d.address} ${d.city}`.toLowerCase().includes(q)) : all;
        return { ok: true, result: { structuredContent: { total: hit.length, deals: hit } } };
      }
      if (!(tool in data)) return { ok: false, error: `unknown tool ${tool}` };
      return { ok: true, result: { structuredContent: data[tool] } };
    },
  });
  return { crm, calls, writes: () => calls.filter((c) => !/^(?:list_|get_|acquisitions_snapshot|partners_snapshot|recommend_stack|scan_site)/.test(c.tool)) };
}

async function main(): Promise<void> {
  initMetaGovernanceTestRuntime('solomon-crm-engines-');
  await bootstrapMetaGovernanceStorage();
  const { parseCrmEngineCommand } = await import('../../server/src/runtime/crm-engines.js');
  const { inferWorkflowRoute } = await import('../../server/src/runtime/governed-voice-workflow.js');
  const { planRoute } = await import('../../server/src/runtime/route-dispatch.js');
  const { RoninCrm, __setRoninCrmForTests, rememberRoninContactNames, __resetRoninContactNamesForTests } = await import('../../server/src/runtime/ronin-crm-mcp.js');
  const { classifyMarketForecastCommand } = await import('../../server/src/runtime/trading/market-forecast-command.js');
  const plan = (t: string) => planRoute('crm', { tenantId: 'primary', userId: 'owner', conversationId: `c-${Math.random()}`, transcript: t } as never) as Promise<any>;

  // ENG-01
  const kinds = (t: string) => parseCrmEngineCommand(t)?.kind ?? null;
  const expect: Array<[string, string | null]> = [
    ['run the autopilot on my crm', 'run-autopilot'], ['turn off the autopilot', 'set-autopilot'], ['underwrite the deal on 123 Main St', 'underwrite'],
    ['how are my partners doing', 'partners'], ['what ventures do I have going', 'ventures'], ['which skills should I use to build a restaurant site', 'recommend-stack'],
    ['pause the Spring Roofers campaign', 'outreach'], ['send Iridescent Counseling a booking link', 'booking-link'], ['add a deal at 55 Elm St, Mesa AZ', 'add-deal'],
    ['set arv 300k and repairs 40k on 123 Main St', 'deal-values'], ['match buyers for 123 Main St', 'disposition'], ['add a reseller partner Jane Doe, jane@acme.com', 'create-partner'],
    ['sync my partnerstack', 'sync-partners'], ['create a blog called Desert Roofing Tips about roof repair and monsoon prep', 'create-blog'], ['any control signals?', 'control-signals'],
    ['how is my acquisitions pipeline', 'acquisitions'], ['show my deals in Phoenix', 'find-deals'], ['list my campaigns', 'campaigns'],
    ['build a restaurant site', null], ['how do I underwrite a rental property', null], ['what is a partner', null], ['who are my newest leads', null],
  ];
  const wrong = expect.filter(([t, k]) => kinds(t) !== k).map(([t, k]) => `${t} → ${kinds(t)} (want ${k})`);
  check('ENG-01 parser maps every engine phrasing, and leaves general questions alone', wrong.length === 0, wrong.join(' | '));

  // ENG-02
  __resetRoninContactNamesForTests();
  rememberRoninContactNames(['Iridescent Counseling']);
  const routes = ['run the autopilot on my crm', 'underwrite the deal I have in the crm', 'how are my partners doing', 'what ventures do I have going and which skills should I use to build a restaurant site', 'tell me about Iridescent Counseling']
    .map((t) => inferWorkflowRoute(t, 'UNKNOWN'));
  check('ENG-02 engine asks and known-contact questions route to crm', routes.every((r) => r === 'crm'), JSON.stringify(routes));

  // ENG-03 / 04
  const f = fakeCrm(RoninCrm);
  __setRoninCrmForTests(f.crm);
  const reads = await Promise.all(['what ventures do I have going', 'how are my partners doing', 'how is my acquisitions pipeline', 'list the skills library', 'any control signals?'].map(plan));
  check('ENG-03 reads answer from the CRM engine tools',
    reads.every((p) => p.kind === 'ANSWER') && /3,444 open acquisition deals/.test(reads[0].spoken) && /Andre \(reseller, active\)/.test(reads[1].spoken)
    && /3,444 sourced/.test(reads[2].spoken) && /website-build-standard/.test(reads[3].spoken) && /No pending control signals/.test(reads[4].spoken),
    reads.map((p) => String(p.spoken).slice(0, 60)).join(' | '));
  const both = await plan('what ventures do I have going and which skills should I use to build a restaurant site');
  check('ENG-04 a compound question answers both parts', both.kind === 'ANSWER' && /everything the machine is running/.test(both.spoken) && /Restaurant site \+ ordering/.test(both.spoken), String(both.spoken).slice(0, 200));

  // ENG-05
  const which = await plan('underwrite the deal I have in the crm');
  const noArv = await plan('underwrite the deal on 456 Oak Ave');
  check('ENG-05 no deal named → lists and asks; missing ARV → says what is needed',
    which.kind === 'ANSWER' && /which one\?/i.test(which.spoken) && /123 Main St/.test(which.spoken)
    && noArv.kind === 'ANSWER' && /needs a confirmed ARV/.test(noArv.spoken), `${which.spoken} || ${noArv.spoken}`);

  // ENG-06
  const before = f.writes().length;
  const uw = await plan('underwrite the deal on 123 Main St');
  const noWriteYet = f.writes().length === before;
  const done = uw.kind === 'READY' ? await uw.execute() : null;
  const uwCalls = f.calls.filter((c) => c.tool === 'underwrite_deal');
  check('ENG-06 underwrite proposes, calls nothing until go-ahead, then runs once with the resolved id + receipt',
    uw.kind === 'READY' && /Say go ahead/.test(uw.spoken) && noWriteYet && done?.executed === true && uwCalls.length === 1 && uwCalls[0]!.args.deal_id === 'd1'
    && /\$160,000/.test(done!.spoken) && /Ledger receipt/.test(done!.spoken), JSON.stringify({ spoken: uw.spoken, done }));

  // ENG-07
  const f2 = fakeCrm(RoninCrm, { underwriteOk: false });
  __setRoninCrmForTests(f2.crm);
  const uw2 = await plan('underwrite the deal on 123 Main St');
  const failed = uw2.kind === 'READY' ? await uw2.execute() : null;
  check('ENG-07 a CRM refusal at execute is a failure, never "Done"', failed?.executed === false && !/^Done/.test(failed!.spoken) && /Needs a confirmed ARV/.test(failed!.spoken), JSON.stringify(failed));
  __setRoninCrmForTests(f.crm);

  // ENG-08
  const w0 = f.writes().length;
  const proposals = await Promise.all(['run the autopilot on my crm', 'pause the Spring Roofers campaign', 'send Iridescent Counseling a booking link', 'add a reseller partner Jane Doe, jane@acme.com', 'create a blog called Desert Roofing Tips about roof repair and monsoon prep'].map(plan));
  check('ENG-08 engine writes are proposed (READY) and nothing is called',
    proposals.every((p) => p.kind === 'READY' && /Say go ahead/.test(p.spoken)) && f.writes().length === w0 && /Intro call/.test(proposals[2].spoken) && /starts disabled/.test(proposals[4].spoken),
    proposals.map((p) => `${p.kind}:${String(p.spoken).slice(0, 50)}`).join(' | '));

  // ENG-09
  const vague = await plan('do the crm thing with the stuff');
  check('ENG-09 an unrecognised CRM ask gets the capability list, not "Who is the customer?"', vague.kind === 'ANSWER' && /I can handle/.test(vague.spoken) && !/Who is the customer/.test(vague.spoken), vague.spoken);

  // ENG-10
  const cap = await plan('add Maria Lopez to the crm, her number is 602-555-0142');
  check('ENG-10 "add Maria Lopez to the crm, …" proposes the capture by name', cap.kind === 'READY' && /Maria Lopez/.test(cap.spoken) && /602-555-0142/.test(cap.spoken), `${cap.kind}: ${cap.spoken ?? cap.question}`);

  // ENG-11
  const about = await plan('tell me about Iridescent Counseling');
  check('ENG-11 "tell me about <known contact>" reads the CRM record', about.kind === 'ANSWER' && /Iridescent Counseling/.test(about.spoken) && f.calls.some((c) => c.tool === 'get_contact'), about.spoken);

  // ENG-12
  check('ENG-12 forecast: market phrasing claimed without a ticker; weather/sales forecasts are not',
    classifyMarketForecastCommand("what's the latest market forecast in the crm").intent === 'FORECAST_QUERY'
    && classifyMarketForecastCommand("what's the weather forecast for Phoenix").intent !== 'FORECAST_QUERY'
    && classifyMarketForecastCommand('give me the sales forecast for Q4').intent !== 'FORECAST_QUERY');

  // ENG-13
  const findDeal = await plan('find the deal on Main St');
  check('ENG-13 "find the deal on Main St" searches acquisitions, not contacts', findDeal.kind === 'ANSWER' && /123 Main St/.test(findDeal.spoken) && !/couldn't find "the"/.test(findDeal.spoken), findDeal.spoken);

  // ENG-14
  const orders = [
    "hey Solomon I want you to handle my emails this morning and my text messages and WhatsApp and check in on my CRM and make sure everything's working well delegate leads all that stuff",
    'run my day', "let's run the business today", 'take care of my whole morning', 'handle my inbox and my leads', 'manage my workflow for the day',
  ];
  const notOrders = ['check my email', "what's in my inbox", 'how many leads do I have', 'handle my emails and texts', 'run the autopilot on my crm', 'what did I do today'];
  const parsedOrders = orders.map((o) => parseCrmEngineCommand(o)?.kind);
  const parsedNot = notOrders.map((o) => parseCrmEngineCommand(o)?.kind ?? null);
  const w14 = f.writes().length;
  const day = await plan(orders[0]!);
  const dayProposedOnly = f.writes().length === w14;
  const dayDone = day.kind === 'READY' ? await day.execute() : null;
  const dayCalls = f.calls.filter((c) => c.tool === 'run_day');
  check('ENG-14 the morning order is ONE run-day command: routed to crm, proposed, then run_day once + what waits on you',
    parsedOrders.every((k) => k === 'run-day') && parsedNot.every((k) => k !== 'run-day')
    && inferWorkflowRoute(orders[0]!, 'UNKNOWN') === 'crm'
    && day.kind === 'READY' && /run the day/.test(day.spoken) && /Say go ahead/.test(day.spoken) && dayProposedOnly
    && dayDone?.executed === true && dayCalls.length === 1 && dayCalls[0]!.args.arm_safe === true
    && /14 new leads/.test(dayDone!.spoken) && /Waiting on you: 2 unread replies, 1 ebay actions/.test(dayDone!.spoken) && /eBay not connected/.test(dayDone!.spoken) && /Ledger receipt/.test(dayDone!.spoken),
    JSON.stringify({ parsedOrders, parsedNot, spoken: day.spoken, done: dayDone?.spoken }));

  // ENG-15
  const pEst = parseCrmEngineCommand('estimate the ARV on 123 Main St');
  const pRun = parseCrmEngineCommand("what's the ARV on 123 Main St");
  const pConf = parseCrmEngineCommand('confirm the ARV on 123 Main St with medium repairs');
  const pConf2 = parseCrmEngineCommand('use the comps ARV for 123 Main St, heavy rehab');
  const w15 = f.writes().length;
  const est = await plan('estimate the ARV on 123 Main St');
  const noWrite = f.writes().filter((c) => c.tool !== 'estimate_arv').length === w15;
  const conf = await plan('confirm the ARV on 123 Main St with medium repairs');
  const beforeConfirm = f.calls.filter((c) => c.tool === 'confirm_arv').length;
  const confDone = conf.kind === 'READY' ? await conf.execute() : null;
  const confCalls = f.calls.filter((c) => c.tool === 'confirm_arv');
  check('ENG-15 comps ARV by voice: estimate answers the proposal; confirm proposes then runs confirm_arv once with the level',
    pEst?.kind === 'estimate-arv' && pRun?.kind === 'estimate-arv' && pConf?.kind === 'confirm-arv' && (pConf as any).level === 'medium' && (pConf as any).q === '123 Main St'
    && pConf2?.kind === 'confirm-arv' && (pConf2 as any).level === 'heavy'
    && est.kind === 'ANSWER' && /comps ARV \$662,656/.test(est.spoken) && /3 county sales/.test(est.spoken) && noWrite
    && conf.kind === 'READY' && /medium repairs \(\$35 per sq ft\)/.test(conf.spoken) && beforeConfirm === 0
    && confDone?.executed === true && confCalls.length === 1 && confCalls[0]!.args.repair_level === 'medium' && confCalls[0]!.args.deal_id === 'd1'
    && /ARV \$662,656 with \$62,475 of medium repairs/.test(confDone!.spoken),
    JSON.stringify({ pEst, pRun, pConf, pConf2, est: est.spoken, conf: conf.spoken, done: confDone?.spoken }));

  // ENG-16
  const scanCases: Array<[string, { domain: string | null; own: boolean } | null]> = [
    ['scan the entire site', { domain: null, own: true }], ['scan ronininc.org', { domain: 'ronininc.org', own: false }],
    ['are there any broken links on midnighttaco.com', { domain: 'midnighttaco.com', own: false }], ['check my website for errors', { domain: null, own: true }],
    ['run a site audit on https://lacarretadelily.com/menu', { domain: 'lacarretadelily.com', own: false }], ['crawl www.pineapplesdisposablesandmore.org', { domain: 'www.pineapplesdisposablesandmore.org', own: false }],
    ['scan the midnight taco site', { domain: null, own: false }], ['is my site down', { domain: null, own: true }],
    ["audit the website of Joe's Pizza", { domain: null, own: false }], ['scan the site for broken links', { domain: null, own: true }],
    ['scan this receipt', null], ['scan the room', null], ['scan reddit.com for leads', null], ['build a restaurant site', null], ['how do I scan my site', null],
    ['check my email', null], ['audit my books', null], ['what is a website', null],
    // A domain needs a real top-level domain: a file name or runtime is code to review, never a site to crawl.
    ['audit route-dispatch.ts for bugs', null], ['scan package.json for vulnerabilities', null], ['audit my node.js app', null],
    ['scan main.py for bugs', null], ['audit README.md', null], ['Solomon, build a broken links checker for my site', null],
    // A 404 PAGE to build is not a scan of the site.
    ['build a 404 page for my site', null], ['add a 404 page to the website', null],
    ['any 404s on my site', { domain: null, own: true }], ['scan acme.io', { domain: 'acme.io', own: false }],
    ['check index.html on ronininc.org for broken links', { domain: 'ronininc.org', own: false }],
  ];
  const scanWrong = scanCases.filter(([t, want]) => {
    const got = parseCrmEngineCommand(t) as any;
    return want === null ? got?.kind === 'scan-site' : !(got?.kind === 'scan-site' && got.domain === want.domain && got.own === want.own);
  }).map(([t, want]) => `${t} → ${JSON.stringify(parseCrmEngineCommand(t))} (want ${JSON.stringify(want)})`);
  const scanRoutes = ['scan the entire site', 'scan ronininc.org for broken links', 'are there any broken links on midnighttaco.com', 'check my website for errors'].map((t) => inferWorkflowRoute(t, 'UNKNOWN'));
  const notCrawled = ['audit route-dispatch.ts for bugs', 'scan package.json for vulnerabilities', 'audit my node.js app', 'build a 404 page for my site']
    .map((t) => [t, inferWorkflowRoute(t, 'UNKNOWN')] as const).filter(([, r]) => r === 'crm');
  const callsBefore = f.calls.length;
  const own = await plan('scan the entire site');
  const ownCall = f.calls.slice(callsBefore).find((c) => c.tool === 'scan_site');
  const named = await plan('scan ronininc.org');
  const namedCall = f.calls.filter((c) => c.tool === 'scan_site').at(-1);
  const scansBeforeAsk = f.calls.filter((c) => c.tool === 'scan_site').length;
  const ask = await plan('scan the midnight taco site');
  const askedOnly = f.calls.filter((c) => c.tool === 'scan_site').length === scansBeforeAsk;
  const f3 = fakeCrm(RoninCrm, { scanTimeout: true });
  __setRoninCrmForTests(f3.crm);
  const late = await plan('scan my site');
  __setRoninCrmForTests(undefined);
  check('ENG-16 site scan: phrasings parse, route to crm, read scan_site (own site = no domain), ask for an unnamed domain, and never claim clean on a timeout',
    scanWrong.length === 0 && scanRoutes.every((r) => r === 'crm') && notCrawled.length === 0
    && own.kind === 'ANSWER' && !!own.evidence && ownCall && Object.keys(ownCall.args).length === 0
    && /35 pages, 93 files and 17 outbound links/.test(own.spoken) && /2 broken: \/media\/hero\/ronin-hero-v1-4k-hevc\.mp4 \(404, on \/\)/.test(own.spoken)
    && /bot wall \(idesignstrategy\.medium\.com\)/.test(own.spoken) && /Exposure: no openings/.test(own.spoken)
    && /With JavaScript running \(5 pages\): 1 failed request: \/assets\/ref\/plate-9\.jpg \(404, on \/menu\/\)/.test(own.spoken)
    && /1 script error: "Cannot read properties of null \(reading 'addEventListener'\)" on \/menu\//.test(own.spoken) && /1 console error, first: "Refused to load the script/.test(own.spoken) && /Rebuild need: 8 of 100/.test(own.spoken) && /nothing was changed/.test(own.spoken)
    && namedCall?.args.domain === 'ronininc.org' && named.kind === 'ANSWER'
    && ask.kind === 'ANSWER' && /Which site should I scan\?/.test(ask.spoken) && askedOnly
    && late.kind === 'ANSWER' && /did not finish \(timeout\)/.test(late.spoken) && !/nothing broken/.test(late.spoken)
    && /The JavaScript pass did not finish \(timeout\)/.test(late.spoken) && !/no script problems/.test(late.spoken),
    JSON.stringify({ scanWrong, scanRoutes, notCrawled, own: own.spoken, ownArgs: ownCall?.args, named: namedCall?.args, ask: ask.spoken, late: late.spoken }));

  console.log(`\ncrm-engines: ${passed}/16 PASS`);
}

main().catch((err) => { console.error(err); process.exit(1); });
