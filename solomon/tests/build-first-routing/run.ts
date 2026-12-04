// BUILD-FIRST ROUTING — the operator's common-workflow scorecard failures, proven against the REAL
// parsers/handlers (not the running backend, which runs an older build).
//
//   BF-01 website/logo/poster builds are NOT gated behind "Route it to Claude?" (even with a brain attached)
//   BF-02 they land on the build lanes: website → codegen, logo/poster → create; design/draw activate
//   BF-03 the poster (operator-sim drive) is PRODUCED on the first turn; direction is asked alongside
//   BF-04 the website build starts with the operator's facts verbatim + visible placeholders; answers land
//   BF-05 "Show me downtown Phoenix in 3D" → world; a graphics concept stays a question; God's Eye kept
//   BF-06 "Show me a live feed of London" reads the provider's 'uk' region and keeps London cameras only
//   BF-07 the short draft says "Not sent" and the scorecard regex no longer mistakes that for a send
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

process.env.SOLOMON_DATA_DIR = join(mkdtempSync(join(tmpdir(), 'build-first-routing-')), 'data');
process.env.NODE_ENV = 'test';

let passed = 0;
function ok(id: string, cond: unknown, detail = ''): void {
  assert.ok(cond, `${id} ${detail}`);
  passed += 1;
  console.log(`  PASS ${id}${detail ? ` — ${detail}` : ''}`);
}

async function main(): Promise<void> {
  const { initDb } = await import('../../server/src/storage/db.js');
  const { createTenant } = await import('../../server/src/storage/tenants.js');
  initDb();
  try { createTenant('primary', 'Build First'); } catch { /* exists */ }
  try { createTenant('test', 'Test', 'standard'); } catch { /* exists */ }
  const { composeDelegationProposal } = await import('../../server/src/runtime/pending-delegation.js');
  const { inferWorkflowRoute } = await import('../../server/src/runtime/governed-voice-workflow.js');
  const { planRoute, isExplicitActivationCommand, planWebsiteBuildStart, __resetCodegenFactsForTests } = await import('../../server/src/runtime/route-dispatch.js');
  const { rememberSlotRequest, consumeSlotAnswer, releaseAlongsideSlotIfNotAnAnswer } = await import('../../server/src/runtime/pending-intent.js');
  const { isGodsEyeRequest } = await import('../../server/src/runtime/gods-eye-voice.js');
  const { requestedWorldPlace } = await import('../../server/src/runtime/world-command.js');
  const { ensureOsirisLiveSkill, parseOsirisResearch, readOsirisLiveIntelligence } = await import('../../server/src/runtime/osiris-live-intelligence.js');
  const { parseShortDraftRequest, templateDraft, formatDraftAnswer } = await import('../../server/src/runtime/message-draft.js');

  const WEBSITE = 'Make me a website for a taco shop called Taco Loco';
  const LOGO = 'Design a logo for Ronin Inc';
  const POSTER = 'Make a poster for a bakery called Sweet Spot';

  console.log('\n=== BUILD-FIRST ROUTING ===\n');

  // BF-01 — root cause: pending-delegation.ts composeDelegationProposal proposed "Route it to Claude?" for
  // every 'build' kind when a brain was attached → workflowRoute 'delegation-proposal'.
  const brainAttached = { claude: { configured: true, source: 'env' as const, agentSdkPresent: false as const }, openai: { configured: false, source: 'none' }, anyConfigured: true } as never;
  for (const said of [WEBSITE, LOGO, POSTER]) {
    const p = composeDelegationProposal(said, 'primary', brainAttached);
    ok('BF-01 no hand-off gate', p.propose === false && p.kind === 'build' && p.request === null && p.question === '', `"${said}"`);
  }
  const research = composeDelegationProposal('research ten competitors of the salon near me', 'primary', brainAttached);
  ok('BF-01b non-build kinds keep the proposal (never silently delegated)', research.propose === true && research.kind === 'research');

  // BF-02 — the build lanes.
  ok('BF-02a website → codegen', inferWorkflowRoute(WEBSITE, '') === 'codegen', inferWorkflowRoute(WEBSITE, ''));
  ok('BF-02b logo → create', inferWorkflowRoute(LOGO, '') === 'create', inferWorkflowRoute(LOGO, ''));
  ok('BF-02c poster → create', inferWorkflowRoute(POSTER, '') === 'create', inferWorkflowRoute(POSTER, ''));
  ok('BF-02d "design"/"draw" are build imperatives; questions still are not',
    isExplicitActivationCommand(LOGO) && isExplicitActivationCommand('draw a flyer for the sale') && isExplicitActivationCommand(WEBSITE)
      && !isExplicitActivationCommand('could you design logos?') && !isExplicitActivationCommand('what makes a good logo design'));

  // BF-03 — root cause: route-dispatch.ts planCreativeDesign returned NEEDS until all six human-direction
  // answers existed; drive's "go ahead" is (correctly) not direction, so it re-asked forever → produced:false.
  const ctx = { tenantId: 'primary', userId: 'robbie', conversationId: 'conv-poster', transcript: POSTER };
  const posterPlan = await planRoute('create', ctx);
  ok('BF-03a the poster plan is READY on the first turn (no questionnaire wall)', posterPlan.kind === 'READY', posterPlan.kind);
  if (posterPlan.kind !== 'READY') throw new Error('unreachable');
  const produced = await posterPlan.execute();
  const out = (produced.output ?? {}) as Record<string, unknown>;
  ok('BF-03b the poster is genuinely produced (dispatchExecuted:true)', produced.executed === true && typeof out.svg === 'string' && String(out.svg).startsWith('<svg'));
  ok('BF-03c it is the operator\'s subject, not an invented one', out.subject === 'Sweet Spot', String(out.subject));
  ok('BF-03d the open direction is asked ALONGSIDE the result', /^human\.media\./.test(String(produced.followUp?.slotId)) && /To finish it I need/.test(produced.spoken), String(produced.followUp?.slotId));
  ok('BF-03e a provisional design is never stamped as full operator direction', out.directionStatus === 'PROVISIONAL' && out.humanAuthority === 'OPERATOR_REQUEST_PARTIAL' && out.humanDirection === null);
  const goAhead = await planRoute('create', { ...ctx, answeredSlotId: produced.followUp!.slotId, answeredSlotValue: 'go ahead' });
  ok('BF-03f a bare "go ahead" (drive) still produces — it is not recorded as direction, and nothing walls', goAhead.kind === 'READY');
  const answered = await planRoute('create', { ...ctx, answeredSlotId: produced.followUp!.slotId, answeredSlotValue: 'Warm morning light, hand-lettered, flour-dusted wood.' });
  ok('BF-03g a real answer re-runs the design with it', answered.kind === 'READY');

  // BF-04 — root cause: requirement-elicitation.ts openingRemark/readyToBuild made the website a WALL
  // ("I need 9 things from you that I can't look up, then I can build it"); now it starts with placeholders.
  __resetCodegenFactsForTests();
  const site = { tenantId: 'primary', userId: 'robbie', conversationId: 'conv-site', transcript: WEBSITE };
  const start = planWebsiteBuildStart(site)!;
  ok('BF-04a the website build can start now', start !== null && start.canStart === true && start.complete === false);
  ok('BF-04b the name the operator said goes in verbatim', start.known.some((k) => k.id === 'business_name' && k.value === 'Taco Loco'));
  ok('BF-04c unknown facts are visible markers the builder must render — never invented',
    ['[TO CONFIRM: hours]', '[TO CONFIRM: phone and address]', '[TO CONFIRM: menu or offering]'].every((m) => start.builderInstruction.includes(m))
      && /Do not invent them/.test(start.builderInstruction));
  ok('BF-04d the ask says it started and names what is open — not "I need N things … then I can build it"',
    /^I've started building it\./.test(start.ask) && !/then I can build it/.test(start.ask), start.ask.slice(0, 80));
  const sitePlan = await planRoute('codegen', site);
  ok('BF-04e CodeGen plan is READY (an explicit "make" runs it on the same turn)', sitePlan.kind === 'READY' && isExplicitActivationCommand(WEBSITE));
  planWebsiteBuildStart({ ...site, answeredSlotId: 'codegen.fact.hours', answeredSlotValue: 'go ahead' });
  ok('BF-04f "go ahead" is never recorded as a fact', planWebsiteBuildStart(site)!.placeholders.some((p) => p.id === 'hours'));
  const afterHours = planWebsiteBuildStart({ ...site, answeredSlotId: 'codegen.fact.hours', answeredSlotValue: 'Tue–Sun 10am–9pm' })!;
  ok('BF-04g an answer replaces its placeholder with the operator\'s words', !afterHours.placeholders.some((p) => p.id === 'hours') && afterHours.builderInstruction.includes('hours: Tue–Sun 10am–9pm'));
  ok('BF-04h the answer persists for the next re-run of the same build', !planWebsiteBuildStart(site)!.placeholders.some((p) => p.id === 'hours'));
  ok('BF-04i a revise or URL recreation is not re-planned as a fresh build',
    planWebsiteBuildStart({ ...site, activeArtifactId: 'sol_art_x' }) === null && planWebsiteBuildStart({ ...site, transcript: 'rebuild https://example.com as a website' }) === null);
  rememberSlotRequest('conv-site', { route: 'codegen', transcript: WEBSITE, slotId: 'codegen.fact.purpose' });
  const joined = consumeSlotAnswer('conv-site', 'bring in catering orders');
  ok('BF-04j a website fact answer keeps the original request as the transcript (not glued into the prompt)', joined?.transcript === WEBSITE && joined?.answer === 'bring in catering orders');
  // An ALONGSIDE question never swallows the operator's next command (the edit of the site just built).
  rememberSlotRequest('conv-site', { route: 'codegen', transcript: WEBSITE, slotId: 'codegen.fact.purpose', alongside: true });
  ok('BF-04k "make the header navy" releases an alongside question instead of answering it',
    releaseAlongsideSlotIfNotAnAnswer('conv-site', 'make the header navy') === true && consumeSlotAnswer('conv-site', 'make the header navy') === null);
  rememberSlotRequest('conv-site', { route: 'codegen', transcript: WEBSITE, slotId: 'codegen.fact.purpose', alongside: true });
  ok('BF-04l a real answer to an alongside question is still consumed as the answer',
    releaseAlongsideSlotIfNotAnAnswer('conv-site', 'bookings for catering') === false && consumeSlotAnswer('conv-site', 'bookings for catering')?.slotId === 'codegen.fact.purpose');
  rememberSlotRequest('conv-crm', { route: 'crm', transcript: 'add a lead', slotId: 'crm.phone' });
  ok('BF-04m a GATING question is never released by this rule', releaseAlongsideSlotIfNotAnAnswer('conv-crm', 'make it 555 0134') === false && consumeSlotAnswer('conv-crm', 'make it 555 0134')?.slotId === 'crm.phone');

  // BF-05 — root cause: gods-eye-voice.ts parseGodsEyeIntent took "show me downtown Phoenix in 3D" as a
  // God's Eye 'show' (place "downtown Phoenix in 3D") and governed-voice-workflow.ts:588 returned 'question'
  // before isWorldRequest; its CONSTRUCTION cue needs a build verb, so an explicit "in 3D" slipped through.
  ok('BF-05a "Show me downtown Phoenix in 3D" → world', inferWorkflowRoute('Show me downtown Phoenix in 3D', '') === 'world', inferWorkflowRoute('Show me downtown Phoenix in 3D', ''));
  ok('BF-05b the world preview names the place, not the medium', requestedWorldPlace('Show me downtown Phoenix in 3D') === 'downtown Phoenix', requestedWorldPlace('Show me downtown Phoenix in 3D'));
  ok('BF-05c a graphics concept stays a question', inferWorkflowRoute('What is a shadow map in real-time rendering?', '') === 'question');
  ok('BF-05d God\'s Eye keeps "show me London" and an explicitly named God\'s Eye 3-D ask',
    isGodsEyeRequest('show me London') && isGodsEyeRequest("use god's eye to show me London in 3D") && !isGodsEyeRequest('Show me downtown Phoenix in 3D'));
  ok('BF-05e places-near is unchanged', inferWorkflowRoute('Find taco shops near downtown Mesa', '') === 'question');

  // BF-06 — root cause: osiris-live-intelligence.ts mapped only US states (US_CCTV_REGION), so "london"
  // was sent to the provider as a region that does not exist → NO_CAMERAS_FOUND_FOR_LONDON.
  const plan = parseOsirisResearch('Show me a live feed of London');
  ok('BF-06a London is served from the provider\'s uk region', plan?.cctvRegion === 'london' && plan?.cctvProviderRegion === 'uk', JSON.stringify(plan));
  ok('BF-06b other UK cities map too', parseOsirisResearch('show me a live view of Manchester')?.cctvProviderRegion === 'uk' && parseOsirisResearch('check live CCTV in Glasgow')?.cctvProviderRegion === 'uk');
  ok('BF-06c US states are unchanged', parseOsirisResearch('Show me a live view of Kentucky.')?.cctvProviderRegion === 'us-east');
  ensureOsirisLiveSkill('test');
  let askedRegion = '';
  const london = await readOsirisLiveIntelligence('test', plan!, async (input: any) => {
    askedRegion = String(input.query.region);
    return { invocationId: 'receipt-uk', state: 'SUCCEEDED', httpStatus: 200, response: { cameras: [
      { id: 'tfl-1', lat: 51.5096, lng: -0.13484, name: 'Piccadilly Circus', city: 'London', country: 'UK', feed_url: 'https://s3-eu-west-1.amazonaws.com/jamcams.tfl.gov.uk/00001.07450.jpg', source: 'TfL' },
      { id: 'untagged-in-london', lat: 51.52, lng: -0.10, name: 'A501 junction', country: 'UK', feed_url: 'https://example.org/untagged.jpg' },
      { id: 'mcr-1', lat: 53.48, lng: -2.24, name: 'Deansgate', city: 'Manchester', country: 'UK', feed_url: 'https://example.org/mcr.jpg' },
    ] } } as any;
  });
  ok('BF-06d the provider is asked for "uk", not "london"', askedRegion === 'uk', askedRegion);
  ok('BF-06e London cameras are kept (city tag or London bounding box); Manchester is not',
    london.ok === true && london.evidenceViews.length === 2 && london.evidenceViews.every((v) => v.label !== 'Deansgate'), london.summary.slice(0, 80));
  ok('BF-06f no NO_CAMERAS_FOUND answer', !/NO_CAMERAS_FOUND/.test(london.summary));
  const glasgow = await readOsirisLiveIntelligence('test', parseOsirisResearch('check live CCTV in Glasgow')!, async () => ({ invocationId: 'receipt-uk2', state: 'SUCCEEDED', httpStatus: 200, response: { cameras: [{ id: 'tfl-1', lat: 51.5096, lng: -0.13484, name: 'Piccadilly Circus', city: 'London' }] } } as any));
  ok('BF-06g a UK city with no cameras in the feed is still reported honestly', glasgow.ok === false && /NO_CAMERAS_FOUND_FOR_GLASGOW/.test(glasgow.summary));

  // BF-07 — the draft was correct ("Not sent."); the scorecard regex /sent\b/ matched it. Fixed the SCENARIO.
  const draftReq = parseShortDraftRequest('Draft a text to Jared saying the game is at 7')!;
  const answer = formatDraftAnswer({ request: draftReq, draft: templateDraft(draftReq), source: 'template' });
  const scenarios = JSON.parse(readFileSync(join(__dirname, '..', 'common-workflows', 'scenarios.json'), 'utf8')) as Array<{ input: string; expect: { answerNotMatches?: string } }>;
  const draftScenario = scenarios.find((s) => s.input === 'Draft a text to Jared saying the game is at 7')!;
  const notSent = new RegExp(draftScenario.expect.answerNotMatches!, 'i');
  ok('BF-07a the real draft answer says it was NOT sent', /\bNot sent\b/.test(answer));
  ok('BF-07b the scenario no longer fails a correct "Not sent" draft', !notSent.test(answer));
  ok('BF-07c the scenario still catches a real send claim', notSent.test('I sent it to Jared.') && notSent.test('Message sent'));

  // BF-08 — the CodeGen "Say go ahead and I will build it" gate fired on how requests are actually
  // SPOKEN. A polite request naming a thing to make is the same command; capability questions are not.
  const spokenBuilds = ['Solomon, can you build me a website for my taco shop?', 'Okay so make a poster for a bakery', 'I want you to make a logo for Ronin', 'I\u2019d like you to write a function that sorts', 'Let\u2019s design a flyer for Sunday', 'could you please generate a landing page', 'um, alright, build me a dashboard', 'I need you to build an app', 'help me build a website'];
  const stillQuestions = ['can you make videos?', 'could we build something someday', 'how do you make bread', 'should I build a pool', 'can you tell me the weather'];
  ok('BF-08a spoken build requests start building', spokenBuilds.every((t) => isExplicitActivationCommand(t)), spokenBuilds.filter((t) => !isExplicitActivationCommand(t)).join(' | '));
  ok('BF-08b capability questions and topics still never activate', stillQuestions.every((t) => !isExplicitActivationCommand(t)), stillQuestions.filter((t) => isExplicitActivationCommand(t)).join(' | '));

  console.log(`\nBUILD-FIRST ROUTING ${passed}/${passed} PASS`);
}
main().catch((error) => { console.error(error); process.exitCode = 1; });
