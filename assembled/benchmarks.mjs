// assembled/benchmarks.mjs — 8 GB-profile benchmarks for the assembled unit.
//
// Measures, on this VM (2-core, ~7.7 GiB — a HARDER seat than the 8 GB M3
// target in CPU terms; numbers are VM-grade and labelled as such):
//   - W4 method-index: file size, entry count, vocab size, load time.
//   - W4 invoke latency: route_owner_input over the real battery inputs
//     (mapper battery requests + invoke-battery utterances), index already
//     loaded — mean / p50 / p95 / max. Plus classify_intent latency over
//     the intent battery.
//   - W1 job throughput: instant single-stage jobs through the real Box
//     (sequential), plus chat summons.
//   - Memory: this process's peak RSS; and, when --joint-receipt is
//     given, the assembled joint-run process's self-reported peak RSS.
//
// Benchmarks are measurements, not verdicts: the script exits 0 unless a
// measurement itself errors. Output: JSON receipt (--out) + console table.
//
// Usage: node assembled/benchmarks.mjs [--out <path>] [--joint-receipt <path>]

import { readFileSync, statSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { performance } from 'node:perf_hooks';
import { tmpdir } from 'node:os';

import { Box, loadRegistry } from '../w1-box/src/index.mjs';

const require = createRequire(import.meta.url);
const { invoke } = require('../w4-colloquial/src/invoke.js');
const { classifyIntent } = require('../w4-colloquial/src/intent.js');
const { loadSynonyms } = require('../w4-colloquial/src/mapper.js');

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const argVal = (name, dflt) => { const i = args.indexOf(name); return i >= 0 && args[i + 1] ? args[i + 1] : dflt; };
const outPath = argVal('--out', null);
const jointReceiptPath = argVal('--joint-receipt', null);

const stats = (xs) => {
  const s = [...xs].sort((a, b) => a - b);
  const q = (p) => s[Math.min(s.length - 1, Math.floor(p * s.length))];
  return { n: s.length, meanMs: +(s.reduce((a, b) => a + b, 0) / s.length).toFixed(2), p50Ms: +q(0.5).toFixed(2), p95Ms: +q(0.95).toFixed(2), maxMs: +s[s.length - 1].toFixed(2) };
};
function peakRssKb() {
  const ru = process.resourceUsage();
  if (ru && typeof ru.maxrss === 'number' && ru.maxrss > 0) return ru.maxrss;
  try {
    const m = readFileSync('/proc/self/status', 'utf8').match(/^VmHWM:\s+(\d+)\s*kB/m);
    if (m) return Number(m[1]);
  } catch { /* noop */ }
  return null;
}

const bench = { kind: 'kingmaker.assembled/benchmarks/1', ranAt: new Date().toISOString(), machine: 'VM (2-core AMD EPYC, ~7.7 GiB RAM) — VM-grade; the 8 GB M3 acceptance numbers are the on-Mac run' };

// ---- W4 index load -------------------------------------------------------
const indexPath = join(ROOT, 'w4-colloquial', 'data', 'method-index.json');
const indexBytes = statSync(indexPath).size;
let t0 = performance.now();
const index = JSON.parse(readFileSync(indexPath, 'utf8'));
const loadMs = performance.now() - t0;
bench.w4Index = { file: 'w4-colloquial/data/method-index.json', bytes: indexBytes, entries: index.total, vocabSize: index.vocabSize, loadMs: +loadMs.toFixed(2) };

// ---- W4 invoke + classify latency ---------------------------------------
const syn = loadSynonyms();
const opts = { index, syn, _vocab: Object.keys(index.idf || {}) };
const casesOf = (f) => { const j = require(join(ROOT, 'w4-colloquial', 'test', f)); return Array.isArray(j) ? j : j.cases; };
const batteryReqs = casesOf('battery.json').map((c) => c.request);
const invokeReqs = casesOf('invoke-battery.json').map((c) => c.utterance);
const intentReqs = casesOf('intent-battery.json').map((c) => c.utterance);
for (let i = 0; i < 3; i++) invoke(batteryReqs[i % batteryReqs.length], opts); // warm-up (JIT), unmeasured
const invokeInputs = [...batteryReqs, ...invokeReqs];
const invokeTimes = invokeInputs.map((t) => { const a = performance.now(); invoke(t, opts); return performance.now() - a; });
bench.w4InvokeLatency = { inputs: `${batteryReqs.length} mapper-battery + ${invokeReqs.length} invoke-battery utterances, index resident`, ...stats(invokeTimes) };
const classifyTimes = intentReqs.map((t) => { const a = performance.now(); classifyIntent(t); return performance.now() - a; });
bench.w4ClassifyLatency = { inputs: `${intentReqs.length} intent-battery utterances`, ...stats(classifyTimes) };

// ---- W1 throughput --------------------------------------------------------
const benchState = join(tmpdir(), `km-bench-box-${Date.now()}`);
const registry = loadRegistry(join(ROOT, 'w1-box', 'registry', 'daemons.json'));
const box = new Box({ stateRoot: benchState, registry });
box.setHandler('intake', async ({ input }) => {
  const text = String(input.text ?? '');
  const words = text.trim().split(/\s+/).filter(Boolean);
  return { conclusions: [`words:${words.length}`], artifacts: [], result: { wordCount: words.length } };
});
box.setHandler('synthesis', async ({ report }) => ({ conclusions: [`consumed:${report.conclusions.length}`], result: { ok: true } }));
box.setHandler('ledger-watch', async () => ({ conclusions: [], result: {} }));
const TEXT = 'operational data stays local while conclusions travel between daemons in the box';
const N_JOBS = 120;
t0 = performance.now();
for (let i = 0; i < N_JOBS; i++) await box.submitJob({ pipelines: ['intake'], input: { text: TEXT } });
const jobsMs = performance.now() - t0;
const N_SUMMON = 30;
const s0 = performance.now();
for (let i = 0; i < N_SUMMON; i++) await box.summon('intake', { by: 'chat', message: 'bench', input: { text: TEXT } });
const summonMs = performance.now() - s0;
const N_CHAIN = 40;
const c0 = performance.now();
for (let i = 0; i < N_CHAIN; i++) await box.submitJob({ pipelines: ['intake', 'synthesis'], input: { text: TEXT } });
const chainMs = performance.now() - c0;
bench.w1Throughput = {
  instantJobs: { n: N_JOBS, totalMs: +jobsMs.toFixed(1), jobsPerSec: +(N_JOBS / (jobsMs / 1000)).toFixed(1), meanMsPerJob: +(jobsMs / N_JOBS).toFixed(2) },
  chatSummons: { n: N_SUMMON, totalMs: +summonMs.toFixed(1), meanMsPerSummon: +(summonMs / N_SUMMON).toFixed(2) },
  chainedJobs: { n: N_CHAIN, totalMs: +chainMs.toFixed(1), meanMsPerJob: +(chainMs / N_CHAIN).toFixed(2), note: 'two-stage, report-chained intake -> synthesis' },
};

// ---- Memory ---------------------------------------------------------------
bench.memory = { benchmarksProcessPeakRssKb: peakRssKb() };
if (jointReceiptPath && statSync(jointReceiptPath, { throwIfNoEntry: false })) {
  const jr = JSON.parse(readFileSync(jointReceiptPath, 'utf8'));
  bench.memory.jointRunProcessPeakRssKb = jr.memory ? jr.memory.maxrssKb : null;
  bench.memory.jointRunVerdict = jr.verdict;
}

console.log(JSON.stringify(bench, null, 2));
if (outPath) { mkdirSync(dirname(resolve(outPath)), { recursive: true }); writeFileSync(resolve(outPath), `${JSON.stringify(bench, null, 2)}\n`); console.log(`benchmarks receipt: ${outPath}`); }
