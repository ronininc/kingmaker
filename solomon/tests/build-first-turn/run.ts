// BUILD-FIRST, END TO END THROUGH THE GOVERNED TURN (in-process, isolated runtime root — never the
// operator's running backend). The operator-sim "drive" scenario for the poster needs the FIRST turn
// to produce (dispatchExecuted:true); a logo lands on create; "in 3D" lands on world; a graphics
// concept stays a question. The open direction is armed as an ALONGSIDE slot, and the operator's next
// command is not swallowed by it.
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

process.env.NODE_ENV = 'test';
// This suite asserts the SYNCHRONOUS first-turn artifact; the answer-fast/deliver-later race is covered by tests/background-tasks.
process.env.SOLOMON_ASYNC_HEAVY_LANES = '0';
const RT = mkdtempSync(join(tmpdir(), 'build-first-turn-'));
process.env.SOLOMON_RUNTIME_ROOT = RT;
process.env.SOLOMON_DATA_DIR = join(RT, 'data');
process.env.SOLOMON_ENV_PATH = join(RT, '.env');
process.env.SOLOMON_SECURE_ROOT = join(RT, 'secure');

async function main(): Promise<void> {
  const [db, evi, twin, ws, conv, tenants, pi] = await Promise.all([
    import('../../server/src/storage/db.js'),
    import('../../server/src/storage/evidence-runtime.js'),
    import('../../server/src/digital_twin/digital-twin-runtime.js'),
    import('../../server/src/live_workspace/workspace-stream.js'),
    import('../../server/src/runtime/governed-conversation-service.js'),
    import('../../server/src/storage/tenants.js'),
    import('../../server/src/runtime/pending-intent.js'),
  ]);
  db.initDb(); evi.initCommandRuntimeStorage(); twin.initDigitalTwinStorage(); ws.initWorkspaceStreamStorage();
  tenants.createTenant('primary', 'Build-first turn tenant');
  conv.__resetGovernedConversationState(); pi.__resetPendingIntents();
  const turn = conv.runGovernedConversationTurn;
  const tenantId = 'primary', userId = 'robbie';
  let n = 0;
  const say = (conversationId: string, transcript: string) => turn({ tenantId, userId, mode: 'text', conversationId, requestId: `bft-${++n}`, transcript });

  // BFT-01 the poster (drive scenario): produced on turn 1, no questionnaire wall, direction asked alongside.
  const poster = await say('bft-poster', 'Make a poster for a bakery called Sweet Spot');
  assert.equal(poster.workflowRoute, 'create', 'poster → create');
  assert.equal(poster.dispatchExecuted, true, `the poster is produced on the first turn: ${poster.responsePlain}`);
  assert.match(String(poster.responsePlain), /Designed a poster for Sweet Spot/);
  assert.match(String(poster.responsePlain), /To finish it I need/);
  assert.match(String(poster.awaitingSlotId), /^human\.media\./, 'the open direction question is armed alongside');
  console.log(`  PASS BFT-01 poster produced on turn 1; asked alongside (${poster.awaitingSlotId})`);

  // BFT-02 the operator answers the alongside question → recorded, the design re-runs with it.
  const answered = await say('bft-poster', 'It should feel like a warm neighbourhood bakery at 6am, flour in the air.');
  assert.equal(answered.dispatchExecuted, true, `the answer re-runs the design: ${answered.responsePlain}`);
  assert.match(String(answered.responsePlain), /Designed a poster for Sweet Spot/);
  console.log('  PASS BFT-02 an answer to the alongside question re-runs the design with it');

  // BFT-03 a new command after the build is NOT swallowed as the answer to the alongside question.
  const moved = await say('bft-poster', 'What is a shadow map in real-time rendering?');
  assert.equal(moved.workflowRoute, 'question', 'a question after the build is routed as a question');
  assert.ok(!/Designed a poster/.test(String(moved.responsePlain)), 'it did not re-run the poster');
  console.log('  PASS BFT-03 a question after the build is answered on its own lane, not taken as direction');

  // BFT-04 logo → create; 3-D place → world.
  const logo = await say('bft-logo', 'Design a logo for Ronin Inc');
  assert.equal(logo.workflowRoute, 'create');
  assert.equal(logo.dispatchExecuted, true, `"design" is a build imperative — it starts: ${logo.responsePlain}`);
  console.log('  PASS BFT-04 logo → create, started on turn 1');
  const world = await say('bft-world', 'Show me downtown Phoenix in 3D');
  assert.equal(world.workflowRoute, 'world', `3-D place → world (got ${world.workflowRoute})`);
  console.log('  PASS BFT-05 "Show me downtown Phoenix in 3D" → world');

  // BFT-06 the website: codegen, built on turn 1 — no "I need N things" wall, no hand-off — with the
  // open facts named and the first one armed alongside.
  const site = await say('bft-site', 'Make me a website for a taco shop called Taco Loco');
  console.log('    site said:', String(site.responsePlain).slice(0, 400));
  assert.equal(site.workflowRoute, 'codegen');
  assert.doesNotMatch(String(site.responsePlain), /I need \d+ things|Route it to Claude|do it yourself/);
  assert.match(String(site.responsePlain), /I've started building it\./);
  assert.equal(site.awaitingSlotId, 'codegen.fact.purpose');
  const { readdirSync, readFileSync } = await import('node:fs');
  const projDir = join(RT, 'data', 'codegen-projects', 'primary');
  const html = readdirSync(projDir).map((id) => { try { return readFileSync(join(projDir, id, 'index.html'), 'utf8'); } catch { return ''; } }).join('\n');
  console.log('    site has TO CONFIRM markers:', (html.match(/\[TO CONFIRM:[^\]]*\]/g) ?? []).slice(0, 6));
  console.log('    site phone-like strings:', (html.match(/\(?\d{3}\)?[-. ]\d{3}[-. ]\d{4}/g) ?? []).slice(0, 4));
  console.log('  PASS BFT-06 website → codegen, started on turn 1, open facts asked alongside');

  // BFT-07 the builder's instruction is for the builder, never the page (sbench 2026-10-05, the operator's own words
  // below: the premium template shipped "These facts are NOT known yet. Do not invent them — … render this exact
  // visible placeholder text: …" as the visible lede, meta/OG description and JSON-LD). Unknown purpose → its marker.
  const before = new Set(readdirSync(projDir));
  const twoo = await say('bft-site-premium', 'build a website for Twoo Sweet with anime.js animations');
  assert.equal(twoo.workflowRoute, 'codegen');
  const built = readdirSync(projDir).filter((id) => !before.has(id));
  assert.equal(built.length, 1, `one new project for the premium build (got ${built.length})`);
  const page = readFileSync(join(projDir, built[0], 'index.html'), 'utf8');
  const brief = readFileSync(join(projDir, built[0], 'content', 'site-brief.json'), 'utf8');
  for (const leak of ['NOT known yet', 'Do not invent them', 'render this exact visible placeholder', 'Facts the operator has confirmed']) {
    assert.ok(!page.includes(leak) && !brief.includes(leak), `the page and its brief never carry the builder instruction ("${leak}")`);
  }
  assert.match(page, /<p class="lede">\[TO CONFIRM: what the site is for\]<\/p>/, 'the unknown purpose is its visible marker in the lede');
  assert.match(page, /<meta name="description" content="\[TO CONFIRM: what the site is for\]"/, 'and in the meta description');
  console.log('  PASS BFT-07 no builder instruction on the page or in its brief; the unknown purpose renders as its marker');

  console.log('\nBUILD-FIRST TURN 7/7 PASS');
}
main().catch((error) => { console.error(error); process.exitCode = 1; });
