import assert from 'node:assert/strict';
import { readFileSync, readdirSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// End-to-end: build a site BY VOICE, then EDIT it by voice — with no artifact id
// volunteered by the client. The server must remember the site it just produced
// and route the follow-up edit to it as a CodeGen MODIFY, where the exact-edit
// engine applies one anchored change. Network-free (template lane, no model).
process.env.NODE_ENV = 'test';
const RT = mkdtempSync(join(tmpdir(), 'voice-edit-live-'));
process.env.SOLOMON_RUNTIME_ROOT = RT;
process.env.SOLOMON_DATA_DIR = join(RT, 'data');
process.env.SOLOMON_ENV_PATH = join(RT, '.env');
process.env.SOLOMON_SECURE_ROOT = join(RT, 'secure');
// This suite proves the build → edit memory on SYNCHRONOUS turns (turn 1's build is asserted in-line).
// A ~2.8 s site build would otherwise be acknowledged and finished in the background (answer fast,
// deliver later — tests/background-tasks covers that path), so pin the synchronous turn here.
process.env.SOLOMON_ASYNC_HEAVY_LANES = '0';

const START = '/* solomon-operator-overrides:start */';
const END = '/* solomon-operator-overrides:end */';
const stripOverrides = (css: string) => {
  const s = css.indexOf(START), e = css.indexOf(END);
  return (s === -1 ? css : css.slice(0, s) + css.slice(e + END.length)).replace(/\s+$/, '');
};

async function main() {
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
  tenants.createTenant('primary', 'Live edit tenant');
  conv.__resetGovernedConversationState(); pi.__resetPendingIntents();
  const turn = conv.runGovernedConversationTurn;

  // ── the active-site tracker (tenant-scoped) ──
  pi.rememberActiveArtifact('primary', 'c-x', 'art-1');
  assert.equal(pi.getActiveArtifact('primary', 'c-x'), 'art-1', 'remembers the active site');
  assert.equal(pi.getActiveArtifact('primary', 'nope'), null, 'unknown conversation -> null');
  assert.equal(pi.getActiveArtifact('other-tenant', 'c-x'), null, 'a different tenant cannot read it (tenant-scoped key)');
  let clk = 0; pi.__setPendingIntentClock(() => clk); pi.rememberActiveArtifact('primary', 'c-y', 'art-2');
  clk = 61 * 60 * 1000; assert.equal(pi.getActiveArtifact('primary', 'c-y'), null, 'active site ages out after its TTL');
  pi.__resetPendingIntents();

  const tenantId = 'primary', userId = 'op', conversationId = 'live-1';
  const projDir = join(RT, 'data', 'codegen-projects', 'primary');
  const files = () => {
    const id = readdirSync(projDir)[0];
    const r = join(projDir, id);
    return { html: readFileSync(join(r, 'index.html'), 'utf8'), css: readFileSync(join(r, 'styles.css'), 'utf8') };
  };

  // ── TURN 1: build a site by voice ──
  const t1 = await turn({ tenantId, userId, mode: 'voice', conversationId, requestId: 'r1',
    transcript: 'build a premium portfolio website for a design studio' });
  assert.equal(t1.workflowRoute, 'codegen', 'build routed to codegen');
  assert.equal(t1.dispatchExecuted, true, 'the build executed');
  assert.ok(typeof t1.dispatchArtifactId === 'string' && t1.dispatchArtifactId.startsWith('sol_art_'), 'produced a substrate artifact');
  const before = files();
  assert.match(before.html, /id="hero-title"/, 'built the premium template');

  // ── TURN 2: edit by voice — NO activeArtifactId in the input; server finds it ──
  const t2 = await turn({ tenantId, userId, mode: 'voice', conversationId, requestId: 'r2',
    transcript: 'make the header navy' });
  assert.equal(t2.workflowRoute, 'codegen', 'the edit routed to codegen via server memory');
  assert.equal(t2.dispatchExecuted, true, 'the edit executed on command');
  const after1 = files();
  assert.match(after1.css, /\.site-header\{[^}]*background:#0a1f44/, 'header navy landed on the LIVE site');
  assert.equal(after1.html, before.html, 'index.html byte-identical after a style edit');
  assert.equal(stripOverrides(after1.css), stripOverrides(before.css), 'css identical outside the overrides block');

  // ── TURN 3: a second voice edit; the first must survive ──
  const t3 = await turn({ tenantId, userId, mode: 'voice', conversationId, requestId: 'r3',
    transcript: "change the headline to 'Fresh coffee daily'" });
  assert.equal(t3.dispatchExecuted, true, 'the second edit executed');
  const after2 = files();
  assert.match(after2.html, /Fresh coffee daily/, 'headline text changed on the live site');
  assert.match(after2.css, /background:#0a1f44/, 'the earlier header edit survived the second edit');
  assert.equal((after2.html.match(/<h1[\s>]/gi) || []).length, 1, 'still exactly one h1');

  // ── GUARD: a non-edit follow-up is not hijacked to the edit lane ──
  const t4 = await turn({ tenantId, userId, mode: 'voice', conversationId, requestId: 'r4', transcript: 'what time is it' });
  assert.notEqual(t4.workflowRoute, 'codegen', 'a non-edit follow-up is not stolen by the edit lane');

  // ── ADVERSARIAL FIXES at the live turn ──
  // #3: a natural 3-word edit applies (no dangling "give me a spec").
  const before3 = files();
  const t5 = await turn({ tenantId, userId, mode: 'voice', conversationId, requestId: 'r5', transcript: 'hide the tagline' });
  assert.equal(t5.dispatchExecuted, true, 'a 3-word edit executes against the live site');
  assert.match(files().css, /\.eyebrow\{[^}]*display:none/, 'the tagline was hidden');
  assert.equal(files().html, before3.html, 'still byte-identical html for a style edit');

  // #1: a QUESTION that parses as an edit must NOT mutate the site.
  const beforeQ = files();
  const tq = await turn({ tenantId, userId, mode: 'voice', conversationId, requestId: 'rq', transcript: 'should the headline be bigger?' });
  assert.notEqual(tq.workflowRoute, 'codegen', 'a question is not routed to the edit lane');
  assert.equal(files().css, beforeQ.css, 'the question changed nothing');

  // #2: an edit whose subject is a competing domain is not stolen into a site mutation.
  const beforeC = files();
  const tc = await turn({ tenantId, userId, mode: 'voice', conversationId, requestId: 'rc', transcript: 'hide the contact from my crm' });
  assert.notEqual(tc.workflowRoute, 'codegen', 'a CRM instruction is not stolen by the edit lane');
  assert.equal(files().css, beforeC.css, 'the CRM instruction changed nothing on the site');

  // #2 (Codex 3742677493): a NON-static CodeGen output (a node CLI) must NOT be remembered as the
  // editable live site — otherwise a later imperative edit would MODIFY the wrong artifact. The
  // build runs in its OWN conversation so the earlier static site cannot mask the result.
  const cliConv = 'cli-1';
  const tcli = await turn({ tenantId, userId, mode: 'voice', conversationId: cliConv, requestId: 'rcli',
    transcript: 'build a command-line tool to rename files in bulk' });
  assert.equal(tcli.workflowRoute, 'codegen', 'the CLI build routed to codegen');
  assert.equal(tcli.dispatchExecuted, true, 'the CLI build executed');
  assert.equal(pi.getActiveArtifact('primary', cliConv, userId), null, 'a node CLI is NOT remembered as the editable live site (projectType gate)');

  console.log('voice-edit live end-to-end: all checks PASS');
}

main().catch((error) => { console.error(error); process.exit(1); });
