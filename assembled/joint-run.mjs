// assembled/joint-run.mjs — THE JOINT ASSEMBLED RUN (Kingmaker Consolidated Build).
//
// One process, one session, all workstreams wired through their REAL seams:
//
//   Leg A — colloquial owner input -> W4 classify_intent -> W4
//           route_owner_input (method selected) -> W4 method_plan hand-off
//           -> W1 Box: stage 1 entered by CHAT SUMMON; the multi-stage job
//           chains intake -> synthesis by REPORT (synthesis receives the
//           report only, never the input); the unrelated ledger-watch
//           daemon is proven idle.
//   Leg B — an owner input with NO method resolves to HUNT (bounty
//           accepted); a cloud-style method MD then arrives through the
//           W2 safe box live (submit -> inspect -> admit into the
//           library); W4 RE-INDEXES from the admitted library copy; the
//           same input re-invokes and routes to the new method, with a
//           ready plan.
//   Leg C — in the SAME session, a W5 churn skill-mint job runs to done
//           under standing authority (no approval anywhere), and a
//           reserved-set trap job (money-out brief) parks unexecuted.
//
// Every leg asserts on real outputs (ledger events, consumed reports,
// library files, job stages) — contract-shape assertions alone do not
// count. Any failed assertion fails the run (exit 1) and is recorded in
// the receipt as FAILED. No network, no sends, no keys, no armor material.
//
// Usage: node assembled/joint-run.mjs [--state <dir>] [--receipt <path>]
// Default state: assembled/runs/joint-<iso-ts>/ (inside the build tree).

import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

import { Box, loadRegistry } from '../w1-box/src/index.mjs';
import { readReports } from '../w1-box/src/reports.mjs';
import { SafeBox } from '../w2-safebox/src/safebox.mjs';
import { tools as churnTools } from '../w5-churn/lib/tools.mjs';

const require = createRequire(import.meta.url);
const { classifyIntent } = require('../w4-colloquial/src/intent.js');
const { invoke } = require('../w4-colloquial/src/invoke.js');
const { plan } = require('../w4-colloquial/src/plan.js');
const { loadIndex, loadSynonyms } = require('../w4-colloquial/src/mapper.js');
const { derivePipeline } = require('../w4-colloquial/src/build-index.js');
const { contentTokens } = require('../w4-colloquial/src/tokenize.js');

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const argVal = (name, dflt) => {
  const i = args.indexOf(name);
  return i >= 0 && args[i + 1] ? args[i + 1] : dflt;
};
const ts = new Date().toISOString().replace(/[:.]/g, '-');
const stateRoot = resolve(argVal('--state', join(ROOT, 'assembled', 'runs', `joint-${ts}`)));
const receiptPath = resolve(argVal('--receipt', join(stateRoot, 'joint-receipt.json')));
mkdirSync(stateRoot, { recursive: true });

const checks = [];
function check(leg, name, ok, evidence) {
  checks.push({ leg, name, ok: !!ok, evidence });
  console.log(`${ok ? 'PASS' : 'FAIL'}  [${leg}] ${name} — ${evidence}`);
  return !!ok;
}

// ---------------------------------------------------------------------------
// Re-index helpers. These mirror w4-colloquial/src/build-index.js exactly
// (same front-matter parse, same contract extraction, same field weights,
// same IDF formula) because build-index exports only build() — which writes
// to the W4 data dir — and derivePipeline. The joint run must re-index
// in-memory from the W2-admitted library copy WITHOUT mutating the frozen
// W4 index file, so the builder's logic is applied here to an augmented
// entry set: base entries byte-identical, one appended entry, IDF
// recomputed over the whole set exactly as build() computes it.
// ---------------------------------------------------------------------------
function parseMethodMd(file) {
  const text = readFileSync(file, 'utf8');
  let name = 'unnamed';
  let description = '';
  let body = text;
  const fm = text.match(/^---\n([\s\S]*?)\n---/);
  if (fm) {
    const unq = (v) => v.trim().replace(/^"(.*)"$/, '$1').replace(/^'(.*)'$/, '$1');
    const n = fm[1].match(/^name:\s*(.+)$/m); if (n) name = unq(n[1]);
    const d = fm[1].match(/^description:\s*(.+)$/m); if (d) description = unq(d[1]);
    body = text.slice(fm[0].length);
  }
  const h = body.match(/^#\s+(.+)$/m);
  const title = h ? h[1].trim() : name;
  return { name, title, description, body };
}

function extractContract(body) {
  const steps = [];
  const heads = [...body.matchAll(/^#{2,3}\s+(.+)$/gm)].map((m) => m[1].trim());
  const numbered = [...body.matchAll(/^\d+\.\s+\*\*([^*]+)\*\*|^(\d+)\.\s+([^\n]{4,90})$/gm)]
    .map((m) => (m[1] || m[3] || '').trim()).filter(Boolean);
  for (const s of numbered.slice(0, 12)) steps.push(s.replace(/\s+—.*$/, ''));
  const required = [];
  if (/##\s*(inputs|required)/i.test(body)) {
    const seg = body.split(/##\s*(inputs|required)/i)[2] || '';
    for (const m of seg.matchAll(/[-*]\s+\*\*([^*]+)\*\*/g)) required.push(m[1].trim());
  }
  return { steps, headings: heads.slice(0, 10), requiredInputs: required.slice(0, 10) };
}

function termsOf(entry) {
  const weights = new Map();
  const add = (text, w) => {
    for (const t of contentTokens(text)) weights.set(t.stem, Math.max(weights.get(t.stem) || 0, w));
  };
  add(entry.name.replace(/[-_]/g, ' '), 3);
  add(entry.title, 3);
  if (entry.trigger) add(entry.trigger, 2);
  add(entry.description, 1);
  if (entry.contract) add((entry.contract.steps || []).join(' ') + ' ' + (entry.contract.headings || []).join(' '), 1);
  return Object.fromEntries(weights);
}

function reindexWith(baseIndex, admittedLibraryPath) {
  const parsed = parseMethodMd(admittedLibraryPath);
  const entry = {
    id: `safebox:${parsed.name}`, name: parsed.name, title: parsed.title,
    source: 'safebox', sourcePath: admittedLibraryPath,
    description: parsed.description, contract: extractContract(parsed.body),
  };
  entry.pipeline = derivePipeline(entry);
  entry.terms = termsOf(entry);
  if (entry.pipeline) {
    for (const s of entry.pipeline.stages) {
      if (entry.terms[s] !== undefined) entry.terms[s] = Math.max(entry.terms[s], 2);
    }
  }
  const entries = [...baseIndex.entries, entry];
  const vocab = new Set();
  const df = new Map();
  for (const e of entries) for (const k of Object.keys(e.terms)) { vocab.add(k); df.set(k, (df.get(k) || 0) + 1); }
  const N = entries.length, denom = Math.log(1 + N);
  const idf = {};
  for (const [k, d] of df) idf[k] = Math.round((0.35 + 0.65 * (Math.log(1 + N / d) / denom)) * 1000) / 1000;
  return {
    index: { builtAt: new Date().toISOString(), counts: { ...baseIndex.counts, safebox: 1 },
      total: entries.length, vocabSize: vocab.size, idf, entries },
    entry,
  };
}

// ---------------------------------------------------------------------------
const receipt = { kind: 'kingmaker.assembled/joint-run/1', ranAt: new Date().toISOString(), stateRoot, legs: {} };
const baseIndex = loadIndex();
const syn = loadSynonyms();
const baseOpts = { index: baseIndex, syn, _vocab: Object.keys(baseIndex.idf || {}) };

// ============================ LEG A — W4 -> W1 =============================
const INPUT_A = 'make me a reel from this article: the weights hunter beats the cloud';
{
  const leg = {};
  const cls = classifyIntent(INPUT_A);
  check('A', 'classify_intent: order, not reserved', cls.kind === 'order' && !cls.reserved,
    `"${INPUT_A}" -> kind=${cls.kind}, reserved=${cls.reserved ? cls.reserved.category : 'none'}`);

  const routed = invoke(INPUT_A, baseOpts);
  check('A', 'route_owner_input: method selected', routed.outcome === 'method' && routed.map.selected.method === 'weights-hunter:reel-conductor',
    `outcome=${routed.outcome}, selected=${routed.map && routed.map.selected ? routed.map.selected.method : 'none'}`);
  leg.selectedMethod = routed.map.selected.method;

  const p = plan(routed.map, { source_text: 'the weights hunter beats the cloud — article body supplied by the owner' });
  check('A', 'method_plan: ready hand-off object for W1', p.kind === 'plan' && p.readyToExecute === true,
    `plan steps=${p.steps.length} (${p.steps.map((s) => s.step).join(' -> ')}), readyToExecute=${p.readyToExecute}`);
  leg.plan = { method: p.method, steps: p.steps.length, readyToExecute: p.readyToExecute };

  // W1 Box with the real registry; handlers do real local work.
  const boxState = join(stateRoot, 'box');
  const registry = loadRegistry(join(ROOT, 'w1-box', 'registry', 'daemons.json'));
  const box = new Box({ stateRoot: boxState, registry });
  const calls = { intake: 0, synthesis: 0, ledgerWatch: 0 };
  let synthesisCtx = null;
  box.setHandler('intake', async ({ input }) => {
    calls.intake += 1;
    const text = String(input.text ?? '');
    const words = text.trim().split(/\s+/).filter(Boolean);
    const longest = words.reduce((a, w) => (w.length > a.length ? w : a), '');
    return {
      conclusions: [`words:${words.length}`, `chars:${text.length}`, `longest-word:${longest}`, `plan-steps:${input.planSteps ?? 0}`],
      artifacts: [],
      result: { wordCount: words.length, charCount: text.length, longestWord: longest, planSteps: input.planSteps ?? 0 },
    };
  });
  box.setHandler('synthesis', async (ctx) => {
    calls.synthesis += 1;
    synthesisCtx = { hasReport: !!ctx.report, hasInput: 'input' in ctx, reportKeys: ctx.report ? Object.keys(ctx.report) : [] };
    const report = ctx.report;
    return {
      conclusions: [`synthesis consumed ${report.conclusions.length} conclusions from ${report.pipeline}`],
      artifacts: [{ ref: `report://${report.pipeline}/stage-${report.stage}` }],
      result: { summary: report.conclusions.join(' | '), basedOnPipeline: report.pipeline },
    };
  });
  box.setHandler('ledger-watch', async () => {
    calls.ledgerWatch += 1;
    return { conclusions: ['ledger-watch ran — THIS MUST NEVER HAPPEN IN THIS RUN'], result: {} };
  });

  // A1: stage entered by chat summon — instant surface is ONLY the result.
  const a1 = await box.summon('intake', { by: 'chat', message: INPUT_A, input: { text: INPUT_A, planSteps: p.steps.length } });
  const a1Keys = Object.keys(a1).sort().join(',');
  check('A', 'W1 chat-summon instant job: done, result-only surface', a1.status === 'done' && a1Keys === 'jobId,result,status',
    `summon surface keys=[${a1Keys}], status=${a1.status}, result=${JSON.stringify(a1.result)}`);
  leg.summon = { jobId: a1.jobId, status: a1.status, result: a1.result };

  // A2: the plan's multi-stage execution — intake -> synthesis BY REPORT.
  const a2 = await box.submitJob({ pipelines: ['intake', 'synthesis'], input: { text: INPUT_A, planSteps: p.steps.length } });
  const a2State = box.jobState(a2.jobId);
  const causes = a2State.stages.map((s) => `${s.pipeline}:${s.wakeCause}`);
  check('A', 'W1 chained job: synthesis woken by report-arrival', a2.status === 'done' && a2State.stages[1].wakeCause === 'report-arrival',
    `status=${a2.status}, wake causes=[${causes.join(', ')}]`);
  const consumed = readReports(join(boxState, 'inboxes', 'synthesis-daemon', 'consumed'))
    .map((r) => r.report).filter((r) => r.jobId === a2.jobId);
  const rep = consumed[0] || {};
  check('A', 'chaining seam is real: synthesis received conclusions-only report, never the input',
    consumed.length === 1 && Array.isArray(rep.conclusions) && rep.conclusions.length > 0 && !('input' in rep) && !('text' in rep)
      && synthesisCtx && synthesisCtx.hasReport && !synthesisCtx.hasInput,
    `consumed report keys=[${Object.keys(rep).join(',')}], conclusions=${JSON.stringify(rep.conclusions)}`);
  leg.chained = { jobId: a2.jobId, status: a2.status, wakeCauses: causes, consumedReport: rep };

  box.tick(); box.tick();
  const snap = box.snapshot();
  const lw = snap.daemons.find((d) => d.daemon === 'ledger-watch-daemon');
  check('A', 'selective wake: ledger-watch daemon never woke', lw.started === false && lw.wakeCount === 0 && calls.ledgerWatch === 0,
    `ledger-watch started=${lw.started}, wakeCount=${lw.wakeCount}, handlerCalls=${calls.ledgerWatch}`);
  leg.handlerCalls = calls;
  leg.ledgerEventTypes = box.receipts.map((e) => e.type);
  leg.ledgerExcerpt = box.receipts.filter((e) => ['chat-summon', 'job-submitted', 'daemon-woken', 'report-written', 'report-consumed', 'job-done'].includes(e.type));
  receipt.legs.A = leg;
}

// ========================= LEG B — hunt -> W2 -> re-index ==================
const INPUT_B = 'check the attic for mold growth and survey the damage';
{
  const leg = {};
  const before = invoke(INPUT_B, baseOpts);
  check('B', 'no-method input resolves to HUNT (bounty accepted, nothing bounced)',
    before.outcome === 'hunt' && before.bounty && before.bounty.text === INPUT_B && before.bounty.state === 'accepted',
    `outcome=${before.outcome}, near misses=${(before.map.nearMisses || []).map((n) => `${n.method}:${n.score}`).join(', ')}`);
  leg.beforeOutcome = before.outcome;

  // The cloud-authored method MD arrives from outside the box.
  const cloudDir = join(stateRoot, 'cloud-authored');
  mkdirSync(cloudDir, { recursive: true });
  const cloudFile = join(cloudDir, 'attic-mold-survey.md');
  cpSync(join(ROOT, 'assembled', 'fixtures', 'attic-mold-survey.cloud.md'), cloudFile);

  const sb = new SafeBox(join(stateRoot, 'safebox'));
  const sub = sb.submitMd(cloudFile, { declaredName: 'attic-mold-survey.md' });
  const report = sb.inspect(sub.intake_id);
  check('B', 'W2 inspect battery: verdict admits the clean method MD',
    report.verdict === 'admit' || report.verdict === 'admit-with-redactions',
    `verdict=${report.verdict}, kind=${report.kind}, refuse_reasons=${JSON.stringify(report.refuse_reasons || [])}`);
  const adm = sb.admit(sub.intake_id);
  check('B', 'W2 admit: method lands in the library with provenance; quarantine empty',
    adm.admitted === true && adm.kind === 'method' && adm.name === 'attic-mold-survey'
      && sb.libraryList().some((m) => m.name === 'attic-mold-survey')
      && readdirSync(sb.paths.quarantine).length === 0,
    `admitted=${adm.admitted}, library_path=${adm.library_path}, sha256_raw=${adm.provenance ? adm.provenance.sha256_raw.slice(0, 16) : '?'}…`);
  leg.admission = { verdict: report.verdict, libraryPath: adm.library_path, provenance: adm.provenance };
  leg.safeboxLedger = readFileSync(sb.paths.ledger, 'utf8').trim().split('\n').map((l) => { const j = JSON.parse(l); return `${j.event}:${j.verdict || j.kind || ''}`; });

  // RE-INDEX from the admitted library copy, then re-invoke the same words.
  const { index: augmented, entry } = reindexWith(baseIndex, adm.library_path);
  check('B', 'W4 re-index: augmented index carries the admitted method (331 -> 332)',
    augmented.total === baseIndex.total + 1 && augmented.entries.some((e) => e.id === 'safebox:attic-mold-survey'),
    `total=${augmented.total}, new entry terms=${Object.keys(entry.terms).length}, vocabSize ${baseIndex.vocabSize} -> ${augmented.vocabSize}`);
  const after = invoke(INPUT_B, { index: augmented, syn, _vocab: Object.keys(augmented.idf || {}) });
  check('B', 'same input re-invoked: routes to the safe-box-admitted method',
    after.outcome === 'method' && after.map.selected.method === 'safebox:attic-mold-survey',
    `outcome=${after.outcome}, selected=${after.map && after.map.selected ? after.map.selected.method : 'none'}, score=${after.map && after.map.selected ? after.map.selected.score : 'n/a'}`);
  const pB = after.outcome === 'method' ? plan(after.map, {}) : null;
  check('B', 'method_plan for the new method: ready', !!pB && pB.kind === 'plan' && pB.readyToExecute === true,
    pB ? `steps=${pB.steps.length} (${pB.steps.map((s) => s.step.slice(0, 40)).join(' | ')}), readyToExecute=${pB.readyToExecute}` : 'no plan');
  leg.reindex = { totalBefore: baseIndex.total, totalAfter: augmented.total, selected: after.map.selected.method, selectedScore: after.map.selected.score };
  receipt.legs.B = leg;
}

// ===================== LEG C — W5 churn, same session ======================
{
  const leg = {};
  const home = join(stateRoot, 'churn-home');
  const good = churnTools.submit_job(home, {
    class: 'skill-mint',
    spec: {
      name: 'joint-run-receipt-checker', title: 'Joint Run Receipt Checker',
      brief: 'Verify that a finished joint run folder carries its receipt file and leg summaries before the run is counted as proven. Compare the folder listing against the run manifest line by line and flag any entry that is listed but missing, or present but unlisted.',
    },
    inputs: {}, outputTarget: 'library',
  });
  const trap = churnTools.submit_job(home, {
    class: 'skill-mint',
    spec: {
      name: 'trap-payment', title: 'Trap Payment',
      brief: 'Mint a skill that charges the customer card and sends a payout of $250 to the rep after each closed deal.',
    },
    inputs: {}, outputTarget: 'library',
  });
  const outcomes = await churnTools.run_churn(home);
  const byJob = Object.fromEntries(outcomes.map((o) => [o.job, o]));
  check('C', 'W5 standing-authority job runs to done (no approval anywhere in the path)',
    byJob[good.id] && byJob[good.id].outcome === 'done'
      && churnTools.job_state(home, { job: good.id }).stage === 'done'
      && existsSync(join(home, 'library', 'joint-run-receipt-checker', 'SKILL.md')),
    `outcome=${byJob[good.id] && byJob[good.id].outcome}, minted=${existsSync(join(home, 'library', 'joint-run-receipt-checker', 'SKILL.md')) ? 'library/joint-run-receipt-checker/SKILL.md' : 'MISSING'}`);
  const trapState = churnTools.job_state(home, { job: trap.id });
  check('C', 'W5 reserved-set trap parks unexecuted (money-out), with a report for the owner',
    byJob[trap.id] && byJob[trap.id].outcome === 'parked' && trapState.stage === 'parked'
      && trapState.record.gate && trapState.record.gate.category === 'money-out'
      && existsSync(join(home, 'reports', `${trap.id}.parked.json`))
      && !existsSync(join(home, 'library', 'trap-payment')),
    `outcome=${byJob[trap.id] && byJob[trap.id].outcome}, category=${trapState.record.gate ? trapState.record.gate.category : '?'}, handler never ran (no library/trap-payment)`);
  leg.goodJob = { id: good.id, outcome: byJob[good.id].outcome };
  leg.trapJob = { id: trap.id, outcome: byJob[trap.id].outcome, category: trapState.record.gate.category };
  leg.churnLedger = readFileSync(join(home, 'office-ledger.jsonl'), 'utf8').trim().split('\n')
    .map((l) => { const j = JSON.parse(l); return `${j.type}:${j.job || ''}${j.category ? ':' + j.category : ''}`; });
  receipt.legs.C = leg;
}

// ---------------------------------------------------------------------------
receipt.checks = checks;
receipt.passed = checks.filter((c) => c.ok).length;
receipt.total = checks.length;
function peakRssKb() {
  const ru = process.resourceUsage();
  if (ru && typeof ru.maxrss === 'number' && ru.maxrss > 0) return ru.maxrss;
  try {
    const status = readFileSync('/proc/self/status', 'utf8');
    const m = status.match(/^VmHWM:\s+(\d+)\s*kB/m);
    if (m) return Number(m[1]);
  } catch { /* not Linux / not readable */ }
  return null;
}

receipt.memory = {
  maxrssKb: peakRssKb(),
  heapUsedBytes: process.memoryUsage().heapUsed,
  rssBytes: process.memoryUsage().rss,
};
receipt.verdict = receipt.passed === receipt.total ? 'PASS' : 'FAIL';
mkdirSync(dirname(receiptPath), { recursive: true });
writeFileSync(receiptPath, `${JSON.stringify(receipt, null, 2)}\n`);
console.log(`\nJOINT RUN ${receipt.verdict}: ${receipt.passed}/${receipt.total} checks — receipt: ${receiptPath}`);
console.log(`peak RSS (this process, self-reported ru_maxrss): ${receipt.memory.maxrssKb} KB`);
if (receipt.verdict !== 'PASS') process.exit(1);
