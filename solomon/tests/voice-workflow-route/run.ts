#!/usr/bin/env tsx
// WHICH ENGINE A SPOKEN REQUEST REACHES.
//
// inferWorkflowRoute had a route that could not be reached by its own name. The
// fabrication branch listed `fabricat` and `manufactur` as stems inside
// `\b(...)\b`, and a trailing \b after a truncated stem can never match: it
// demands a word boundary between the "t" of "fabricat" and the "e" of
// "fabricate". So "fabricate an enclosure" fell through every branch to
// 'unknown', and the operator was asked to "clarify whether this is a decision,
// CRM action, CodeGen artifact, Fabrication plan..." — for a request that said
// fabricate. The route was reachable only through its incidental vocabulary
// (render, cad, cnc), never through the word that names it.
//
// Nothing tested this, which is why it survived: the incidental words worked, so
// the route looked alive. These cases pin the route by NAME, so a stem that
// stops matching is a failure and not a silent fallthrough to 'unknown'.

import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// (WP5) A request that names a project reads the build-program queue, so this suite needs an
// isolated database. The data dir is pinned BEFORE any storage module is imported.
process.env.SOLOMON_DATA_DIR = join(mkdtempSync(join(tmpdir(), 'solomon-vwr-')), 'data');
type Workflow = typeof import('../../server/src/runtime/governed-voice-workflow.js');
let processGovernedVoiceWorkflow: Workflow['processGovernedVoiceWorkflow'];

const routeOf = (transcript: string): string =>
  processGovernedVoiceWorkflow({ tenantId: 'primary', userId: 'operator', transcript, mode: 'voice' }).workflowRoute;

async function main(): Promise<void> {
  const { initDb } = await import('../../server/src/storage/db.js');
  initDb();
  ({ processGovernedVoiceWorkflow } = await import('../../server/src/runtime/governed-voice-workflow.js'));
  let passed = 0;

  // VWR-01: THE BUG. Fabrication reached by its own name, in the forms people
  // inflect it into.
  for (const said of [
    'fabricate an enclosure for the sensor',
    'fabrication run for the brackets',
    'we fabricated the wrong revision',
    'manufacture a part',
    'manufacturing line for the brackets',
  ]) {
    assert.equal(routeOf(said), 'fabrication', `did not reach fabrication: ${said}`);
  }
  console.log('PASS VWR-01 fabrication is reachable by its own name, not only by render/cad/cnc');
  passed += 1;

  // VWR-02: The incidental vocabulary that was carrying the route alone still
  // carries it. A stem fix must not cost the whole-word alternatives.
  for (const said of ['cad model', 'cnc the bracket', 'weld the frame', 'check the bom', 'the pcb layout']) {
    assert.equal(routeOf(said), 'fabrication', `lost an existing fabrication word: ${said}`);
  }
  console.log('PASS VWR-02 the whole-word fabrication vocabulary is unchanged');
  passed += 1;

  // VWR-03: THE ROUTE COLLISION. Showcase is checked BEFORE fabrication on
  // purpose, because fabrication owns "render" and would otherwise turn every
  // "render my sunday roast" into a manufacturing plan. Widening the fabrication
  // stems must not move that boundary.
  for (const said of ['render my sunday roast', 'show off my sunday roast', 'film my fish and chips']) {
    assert.equal(routeOf(said), 'showcase', `fabrication swallowed a showcase request: ${said}`);
  }
  console.log('PASS VWR-03 the showcase lane still wins the words it shares with fabrication');
  passed += 1;

  for (const said of [
    "make a commercial of what you're currently capable of",
    'create a commercial about your current capabilities',
  ]) {
    assert.equal(routeOf(said), 'showcase', `capability commercial missed the media engine: ${said}`);
  }
  console.log('PASS VWR-03B capability commercials route to showcase before the question lane');

  // VWR-04: `\w*` extends the stem forward only. A word that merely CONTAINS the
  // stem is not a fabrication request, because the leading \b still has to hold.
  for (const said of ['prefabricated housing costs too much']) {
    assert.notEqual(routeOf(said), 'fabrication', `matched mid-word: ${said}`);
  }
  console.log('PASS VWR-04 a stem match still requires a word boundary in front of it');
  passed += 1;

  // VWR-05: The neighbouring routes are untouched. This is the regression the
  // widened stems could plausibly cause, so it is measured rather than assumed.
  for (const [said, want] of [
    ['what is 2 plus 2', 'question'],
    ['should i raise prices', 'decision'],
    ['build a website for the shop', 'codegen'],
    ['add a lead to the crm', 'crm'],
    ['look up the latest news', 'research'],
  ] as Array<[string, string]>) {
    assert.equal(routeOf(said), want, `route moved: ${said}`);
  }
  console.log('PASS VWR-05 question, decision, codegen, crm and research routes are unchanged');
  passed += 1;

  // VWR-06: A BUILD request with qualifiers between the verb and the surface noun still
  // reaches CodeGen. The old pattern required the noun IMMEDIATELY after "build a", so
  // "build a running NIC dashboard" fell through to the research/answer lane — Solomon
  // researched the topic instead of building a first draft. This is that exact defect,
  // pinned so minimal natural phrasing can never silently stop producing an artifact.
  for (const said of [
    'build a running NIC dashboard',
    'create a real-time sales dashboard',
    'make me an internal admin portal',
    'spin up a CLI tool for log parsing',
    'stand up a status monitor for the fleet',
  ]) {
    assert.equal(routeOf(said), 'codegen', `qualified build request missed CodeGen: ${said}`);
  }
  // ...and the co-occurrence rule must NOT steal a neighbouring lane's own nouns.
  for (const [said, want] of [
    ['make an appointment with my dentist', 'crm'],
    ['create a new lead for Acme', 'crm'],
    ['what is the tallest mountain in Japan', 'question'],
  ] as Array<[string, string]>) {
    assert.equal(routeOf(said), want, `build co-occurrence over-captured: ${said}`);
  }
  console.log('PASS VWR-06 qualified build requests reach CodeGen without stealing CRM/question');
  passed += 1;

  assert.equal(routeOf('Please render a hyper realistic football in Blender as a local capability test.'), 'create');
  assert.equal(routeOf("Since you can't generate the video, generate a still image."), 'create');
  console.log('PASS VWR-07 Blender is treated as a renderer, not a geographic place');
  passed += 1;

  // VWR-08: THE BUG. Another business's PUBLIC web presence is web research, not the operator's
  // connector. Both utterances are the real turns that failed (2026-09-28): the connector nouns
  // ("clover", "menu") took them and answered "I can run clover readOrders" / "Which connected
  // service should I use?". The same shape with any other provider behaves the same way.
  for (const said of [
    "find Quik Burrito's Clover online ordering links for the Anthem location at 3434 W Anthem Way and the North Phoenix location at 3131 E Thunderbird Rd",
    'pull the full menu (categories, item names, descriptions) from quikburritoscottsdale.cloveronline.com',
    "what are Joe's Pizza's hours and menu",
    'read the menu at https://example-taqueria.com/menu',
    "find Acme Coffee's Stripe checkout page",
    "look up Blue Door Salon's Square booking link",
  ]) {
    assert.equal(routeOf(said), 'research', `third-party web lookup was not researched: ${said}`);
  }
  console.log("PASS VWR-08 another business's public page is researched, whatever provider it names");
  passed += 1;

  // VWR-09: The operator's OWN accounts still reach the connector. Ownership (my/our), an email
  // address, and the bare connector nouns keep their lane; the fix must not take these.
  for (const said of [
    'show my clover orders',
    'pull my menu from clover',
    'read my inbox',
    'check our clover sales today',
    "what's on the clover menu",
    'email bob@acme.com the menu',
  ]) {
    assert.equal(routeOf(said), 'connector', `operator's own connector request moved: ${said}`);
  }
  console.log("PASS VWR-09 the operator's own connected accounts still reach the connector");
  passed += 1;

  // VWR-10 (WP5): a laptop IMPERATIVE is a task, never an informational lookup. It routes to
  // 'unknown' — the route the control-surface agent claims — even when it says "current",
  // "today" or "update", words the research rule keys on.
  for (const said of [
    'close the current tab',
    'organize my downloads folder by file type',
    'text Sarah that I will be late',
    "rename all the screenshots on my desktop with today's date",
    'can you open Safari for me',
    'remind me to call mom tomorrow at 6pm',
  ]) {
    assert.equal(routeOf(said), 'unknown', `imperative left the task route: ${said}`);
  }
  console.log('PASS VWR-10 laptop imperatives route to unknown, never question/research');
  passed += 1;

  // VWR-11 (WP5): "open …" alone is not a project request; naming the project still is.
  assert.notEqual(routeOf('open Notes and create a note called groceries'), 'project');
  assert.equal(routeOf('open my project called Solomon Site'), 'project');
  console.log('PASS VWR-11 LOAD_PROJECT needs the noun project/program/workspace/repo');
  passed += 1;

  // VWR-12 (WP5): only a TOPIC falls to the question lane. A reply to a proposal and a declarative
  // are not questions; an information-seeking declarative still is.
  for (const [said, want] of [
    ['yes, go ahead', 'unknown'],
    ['I want a pizza', 'unknown'],
    ['my goal this quarter is to ship the beta', 'unknown'],
    ['the history of the transistor radio', 'question'],
    ["I'm looking for a good Italian restaurant recipe", 'question'],
  ] as Array<[string, string]>) {
    assert.equal(routeOf(said), want, `fallback moved: ${said}`);
  }
  console.log('PASS VWR-12 the substantive fallback answers topics, not replies or declaratives');
  passed += 1;

  // VWR-13 (WP5): the routing notice is written before anything runs, so it never says "started".
  const notice = processGovernedVoiceWorkflow({ tenantId: 'primary', userId: 'operator', transcript: 'open my project called Solomon Site', mode: 'voice' }).responsePlain;
  assert.ok(!/\bstarted\b/i.test(notice), `routing notice claims work started: ${notice}`);
  const chat = processGovernedVoiceWorkflow({ tenantId: 'primary', userId: 'operator', transcript: "let's just talk for a minute", mode: 'voice' }).responsePlain;
  assert.ok(!/\bstarted\b/i.test(chat), `routing notice claims work started: ${chat}`);
  console.log('PASS VWR-13 no routing notice claims work started');
  passed += 1;

  // VWR-14: A REQUEST TO MAKE AN AD IS A CREATE, WHATEVER ITS SUBJECT. "Make a commercial for Solomon, our
  // governed engine — … use only what's on <site>" carries a self-name, a capability noun ("engine") and a
  // "what" ("what's on"); the self-assessment detector took it and answered with a connector on/off list
  // (reproduced 2026-10-01). Subjects vary on purpose — the fix must not know any of these names.
  for (const said of [
    "Make a 30-second cinematic commercial for Solomon, our governed engine — same look as the Ronin ad. Use only what's on ronininc.org/solomon.",
    "Make a 30-second cinematic 9:16 video ad for Ronin Inc — dark, premium, industrial. Concept: Stop renting your operation. Build the machine. Use only what's on ronininc.org.",
    'make a commercial showing what solomon can do',
    'make an ad for Acme Plumbing',
    'create a promo for the Orosolu CRM',
    'produce a commercial about your engines and connectors',
    'Solomon, can you make a commercial about yourself',
    'make a promo video for Solomon showing what is broken with the release gate',
  ]) {
    assert.equal(routeOf(said), 'showcase', `create request captured by another lane: ${said} -> ${routeOf(said)}`);
  }
  console.log('PASS VWR-14 make/create/produce an ad/commercial/promo for <subject> → showcase, including when the subject is Solomon');
  passed += 1;

  // VWR-15: …and the other direction. Genuine self-questions stay introspection; production words in a
  // QUESTION about Solomon ("what kind of videos can you make?") do not turn it into a render.
  for (const said of [
    'which of your connectors are on?',
    'what connectors are on?',
    'what can you do?',
    'are you healthy?',
    'which engines are running?',
    'list your tools',
    'what engines do you have?',
    "what's broken with your build",
    'why is the release gate blocked?',
    'make a list of your tools',
  ]) {
    assert.equal(routeOf(said), 'introspection', `self-question lost introspection: ${said} -> ${routeOf(said)}`);
  }
  assert.notEqual(routeOf('what kind of videos can you make?'), 'showcase');
  // Still-image ads and promo codes are not rendered showcases.
  assert.notEqual(routeOf('make an ad poster for Acme Plumbing'), 'showcase');
  assert.notEqual(routeOf('create a promo code for the spring sale'), 'showcase');
  console.log('PASS VWR-15 genuine self-questions still route to introspection; still ads and promo codes are not showcases');
  passed += 1;

  // VWR-16 (live 2026-10-03): A REMARK ASKS FOR NOTHING. "I just watched a reel about tacos, it was hilarious"
  // reached 'unknown' as a declarative, spoke "No lane handled that yet" and filed a capability gap. An
  // experience, a reaction or an opinion is conversation — on the regex router and the full governed
  // workflow, whatever incidental word it carries ("today" is not a news query; "finished" is not a
  // completion check; "reel" is not a render).
  const { inferWorkflowRoute, inferWorkflowRouteDetailed, isRemark } = await import('../../server/src/runtime/governed-voice-workflow.js');
  for (const said of [
    'I just watched a reel about tacos, it was hilarious',
    'that game last night was wild',
    'I went to the gym today and it felt great',
    'we had tacos at the new spot yesterday, they were amazing',
    'my brother loves tacos',
    'I finished the movie, it was great',
    'haha that reel was so funny',
    'you did a great job on that',
    "that's hilarious",
    "I'm going to Phoenix tomorrow",
  ]) {
    assert.equal(routeOf(said), 'conversation', `remark left the conversation route: ${said}`);
    assert.deepEqual(inferWorkflowRouteDetailed(said, 'UNKNOWN'), { route: 'conversation', reason: 'remark' }, `regex router: ${said}`);
  }
  // ...and a statement that DOES ask for something is not a remark: a want / need / goal / plan, an
  // instruction or a question in a later clause, a directive or complaint aimed at Solomon. These keep
  // the routes they had (an unservable one stays 'unknown', where it is a real capability gap).
  for (const [said, want] of [
    ['I want a pizza', 'unknown'],
    ["I'd love a pizza", 'unknown'],
    ['we need more customers', 'unknown'],
    ['my goal this quarter is to ship the beta', 'unknown'],
    ["I'm going to call Bob tomorrow", 'unknown'],
    ['we plan to launch next week', 'unknown'],
    ['it should be blue', 'unknown'],
    ["you can't make videos", 'unknown'],
    ['book me a flight to Denver', 'unknown'],
    ['I just watched a reel where a guy makes tacos, can you do that', 'unknown'],
    ["you're not hearing me", 'introspection'],
    ['I wonder what happened to the market today', 'research'],
    ['make a reel of the tacos', 'showcase'],
  ] as Array<[string, string]>) {
    assert.equal(isRemark(said), false, `a request read as a remark: ${said}`);
    assert.equal(routeOf(said), want, `request moved: ${said}`);
  }
  for (const said of ['I watched a reel about tacos, make me one like it', 'I loved that reel, find me more like it']) {
    assert.equal(isRemark(said), false, `an instruction clause read as a remark: ${said}`);
    assert.notEqual(inferWorkflowRoute(said, 'UNKNOWN'), 'conversation', `instruction routed to conversation: ${said}`);
  }
  console.log('PASS VWR-16 a remark routes to conversation; a want, need, goal, instruction or question does not');
  passed += 1;

  // VWR-17: the semantic planner may rescue a regex give-up, but a remark is a RECOGNITION, not a give-up:
  // a confident "showcase" from the 0.6b planner must not turn a story about a reel into a render.
  const remark = 'I just watched a reel about tacos, it was hilarious';
  const planned = processGovernedVoiceWorkflow({ tenantId: 'primary', userId: 'operator', transcript: remark, mode: 'voice', semanticRoute: 'showcase', semanticConfidence: 0.95 });
  assert.equal(planned.workflowRoute, 'conversation', 'the planner re-routed a remark');
  const rescued = processGovernedVoiceWorkflow({ tenantId: 'primary', userId: 'operator', transcript: 'I want a pizza', mode: 'voice', semanticRoute: 'connector', semanticConfidence: 0.95 });
  assert.equal(rescued.workflowRoute, 'connector', 'a declarative request can still be rescued by a confident plan');
  console.log('PASS VWR-17 a confident plan cannot re-route a remark, and still rescues a declarative request');
  passed += 1;

  console.log(`\nvoice-workflow-route ${passed}/17`);
  if (passed !== 17) { console.error('INCOMPLETE'); process.exit(1); }
}

main().catch((e) => { console.error(e); process.exit(1); });
