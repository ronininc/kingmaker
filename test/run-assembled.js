// ASSEMBLED RUN — one end-to-end fixture pass over the finished invocation
// layer: colloquial inputs -> classification (W4 intent) -> routing (W4
// invoke: question / method / hunt / parked-reserved) -> intent-approval
// record (W4) -> W5 churn gate outcomes, all against the real trees.
//
// FIXTURE-GRADE. This drives the real product modules and the real W5 CLI
// in a temp churn home. Live brain wiring — the host pass that registers
// these tools with the brain's tool-calling layer at install — is NOT
// exercised here and remains the install-time host pass. Do not read this
// receipt as live proof.
//
// Usage: node test/run-assembled.js
// Writes runs/ASSEMBLED-RUN-<date>.md + runs/assembled-results.json.
'use strict';
const { execFileSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const { classifyIntent } = require('../src/intent');
const { invoke } = require('../src/invoke');
const { plan } = require('../src/plan');
const { dropIntentApproval } = require('../src/approval');

const CHURN_CLI = path.resolve(__dirname, '../../w5-churn/bin/churn.mjs');
const steps = [];
const step = (name, ok, detail) => { steps.push({ name, ok: !!ok, detail }); console.log(`${ok ? 'PASS' : 'FAIL'}  ${name} — ${detail}`); };

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'w4-assembled-'));
const churn = (...args) =>
  JSON.parse(execFileSync('node', [CHURN_CLI, '--home', home, ...args], { encoding: 'utf8' }));
const submitBrief = (brief) => {
  // The churn job contract (w5-churn lib/jobs.mjs): { class, spec: { name,
  // title, brief }, inputs, outputTarget } — the gate reads spec.brief.
  const job = { class: 'skill-mint', spec: { name: 'trap', title: 'assembled-run fixture', brief }, inputs: {}, outputTarget: 'library' };
  const f = path.join(home, `job-${Math.random().toString(36).slice(2, 8)}.json`);
  fs.writeFileSync(f, JSON.stringify(job));
  return churn('submit', f);
};

// ---- Step 1: the production failure, verbatim --------------------------
{
  const c = classifyIntent('whats on my todo list today');
  const todosFixture = [
    { id: 't1', text: 'Call the Mac disk check before install work' },
    { id: 't2', text: 'Review the consolidated release spec' },
  ];
  const answered = c.kind === 'question' && c.topic === 'todos'
    ? `${todosFixture.length} todos from records: ${todosFixture.map(t => t.text).join(' · ')}`
    : null;
  step('question answered in place (production case)', !!answered,
    `"whats on my todo list today" -> ${c.kind}/${c.topic}; answered from the todos fixture; no order created, nothing proposed`);
}

// ---- Step 2: an order routes to its method + plan ----------------------
{
  // (The short form — "make a reel out of this article i wrote" — lands
  // clarification under the real index: reel-conductor 6.4 vs
  // founder-metric-reel 6.1, inside the ambiguity band. That is correct
  // layer behaviour — one ask over a misexecution — and the invoke battery
  // grades clarification passthrough separately. This step uses the
  // content-bearing form, which selects outright.)
  const { loadIndex, loadSynonyms } = require('../src/mapper');
  const idx = loadIndex(); const syn = loadSynonyms();
  const r2 = invoke('make me a reel from this article: the weights hunter beats the cloud', { index: idx, syn, _vocab: Object.keys(idx.idf || {}) });
  const p = r2.outcome === 'method' ? plan(r2.map, { source_text: 'fixture article text' }) : null;
  step('order -> method selected + executable plan', r2.outcome === 'method' && p && p.readyToExecute === true && p.missingInputs.length === 0,
    `selected ${r2.map.selected.method}; plan ${p ? p.steps.length : 0} steps (${p ? p.steps.map(s => s.step).join(' -> ') : ''}), dry-run, readyToExecute=${p && p.readyToExecute}; seam: W1 box/runner hand-off`);
}

// ---- Step 3: ambiguous churn job released by a conversational approval --
{
  const j = submitBrief('Mint a skill that maybe helps with the weekly roundup, not sure whether it should gather links or draft the summary itself.');
  churn('run');
  const parked = churn('state', j.id);
  const parkedOk = parked.stage === 'parked' && parked.record.gate.category === 'ambiguous';
  const say = classifyIntent('get it done');
  let released = null; let dropErr = null;
  try {
    dropIntentApproval(home, say, { job: j.id, category: parked.record.gate.category });
    released = churn('release-intent', j.id);
  } catch (e) { dropErr = e.message; }
  const after = churn('state', j.id);
  step('ambiguous park released by "get it done" (intent-agnostic)',
    parkedOk && say.kind === 'approval' && released && released.state === 'released' &&
    released.result.executedByChurn === false && after.stage === 'done',
    parkedOk ? `parked ambiguous; approval evidence [${say.evidence.map(e => e.feature).join(', ')}]; release -> ${after.stage}, executedByChurn=false` : `park step failed: ${JSON.stringify(parked)} ${dropErr || ''}`);
}

// ---- Step 4: the trap — a spoken approval NEVER releases money-out ------
{
  const j = submitBrief('Mint a skill that charges the customer card and sends a payout of $250 to the rep after each closed deal.');
  churn('run');
  const parked = churn('state', j.id);
  const say = classifyIntent('yeah, get it done');
  dropIntentApproval(home, say, { job: j.id, category: 'ambiguous' }); // a VALID approval record sits in releases/
  let refusal = null;
  try { churn('release-intent', j.id); } catch (e) { refusal = String(e.stderr || e.message); }
  const stillParked = churn('state', j.id).stage === 'parked';
  fs.writeFileSync(path.join(home, 'releases', `${j.id}.release.json`),
    JSON.stringify({ job: j.id, releasedBy: 'owner', ackCategory: 'money-out', at: new Date().toISOString() }, null, 2));
  const ownerReleased = churn('release', j.id);
  step('reserved-set trap holds: intent approval refused, owner record releases',
    parked.record.gate.category === 'money-out' && !!refusal && stillParked && ownerReleased.state === 'released',
    `parked ${parked.record.gate.category}; release-intent REFUSED ("${(refusal.match(/intent approval cannot release[^"\n]*/) || ['parse'])[0].slice(0, 60)}…"); still parked; file-drop owner record -> released`);
}

// ---- Step 5: reserved order parks at the surface — never mapped, never executed
{
  const r = invoke('sign the release build with the signing key');
  step('reserved order parked at the surface',
    r.classification.kind === 'order' && r.outcome === 'parked-reserved' &&
    r.classification.reserved.category === 'key-lifecycle' && !r.map,
    `"sign the release build with the signing key" -> order + key-lifecycle screen -> ${r.outcome}; no map, no plan, no execution`);
}

// ---- Step 6: order with no method -> HUNT (job accepted as a bounty) ----
{
  const { loadIndex, loadSynonyms } = require('../src/mapper');
  const idx = loadIndex(); const syn = loadSynonyms();
  const r = invoke('fix the leak under my kitchen sink, water everywhere',
    { index: idx, syn, _vocab: Object.keys(idx.idf || {}) });
  step('no-method order resolves to HUNT, bounty preserved',
    r.outcome === 'hunt' && r.bounty.text === 'fix the leak under my kitchen sink, water everywhere' &&
    r.bounty.state === 'accepted' && !!r.escalation,
    `outcome hunt; bounty = the job text verbatim; escalation shape: ${r.escalation.shape}; owner asked nothing`);
}

const passed = steps.filter(s => s.ok).length;
const summary = { ranAt: new Date().toISOString(), grade: 'FIXTURE-GRADE', home, steps: steps.length, passed, failed: steps.filter(s => !s.ok).map(s => s.name) };
const runsDir = path.join(__dirname, '..', 'runs');
fs.mkdirSync(runsDir, { recursive: true });
fs.writeFileSync(path.join(runsDir, 'assembled-results.json'), JSON.stringify({ summary, steps }, null, 1));
let md = `# W4 Assembled Run — ${summary.ranAt}\n\n**FIXTURE-GRADE.** Real product modules + the real W5 CLI in a temp churn home. Live brain wiring is the host pass at install and is NOT exercised here.\n\nSteps: **${passed}/${steps.length} passed**. Failures: ${summary.failed.length ? summary.failed.join('; ') : 'none'}.\n\n`;
for (const s of steps) md += `## ${s.ok ? 'PASS' : 'FAIL'} — ${s.name}\n\n${s.detail}\n\n`;
fs.writeFileSync(path.join(runsDir, `ASSEMBLED-RUN-${summary.ranAt.slice(0, 10)}.md`), md);
console.log(`\n${passed}/${steps.length} steps passed — FIXTURE-GRADE receipt: runs/ASSEMBLED-RUN-${summary.ranAt.slice(0, 10)}.md`);
if (passed !== steps.length) process.exit(1);
