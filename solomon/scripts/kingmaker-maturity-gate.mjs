#!/usr/bin/env node
// KINGMAKER MATURITY GATE
// ------------------------------------------------------------------------------------------------
// Kingmaker is a CLONE of a mature, full-capacity Solomon plus build permissions (Solomon PLUS, never
// minus). Its semantic safety check runs a digital twin of Solomon, so a weak Solomon means wrong safety
// verdicts. This gate is the numeric definition of "mature" — see docs/KINGMAKER_MATURITY_BAR.md.
// Cloning is allowed only when EVERY check below passes. No partial credit, no overrides.
//
//   node scripts/kingmaker-maturity-gate.mjs [--json]
//   exit 0 = READY_TO_CLONE, exit 1 = NOT_READY
//
// Inputs (overridable for tests):
//   SBENCH_LOG            graded benchmark log (default ~/.claude/solomon/bench/runs.jsonl)
//   KINGMAKER_PROOF_DIR   declared proof artifacts (default artifacts/kingmaker)
// ------------------------------------------------------------------------------------------------

import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..');
const SBENCH_LOG = process.env.SBENCH_LOG || join(homedir(), '.claude', 'solomon', 'bench', 'runs.jsonl');
const PROOF_DIR = process.env.KINGMAKER_PROOF_DIR || join(REPO, 'artifacts', 'kingmaker');
const PROOF_MATRIX = join(REPO, 'artifacts', 'distance-to-dream', 'declared-proof-matrix.after.json');

// ---- the bar ------------------------------------------------------------------------------------
export const BAR = {
  windowDays: 30,
  minGradedRuns: 20,
  minPassRate: 0.8,
  // every engine Solomon routes to must clear the bar — the twin is only as good as its weakest engine
  engines: ['research', 'reasoning', 'codegen', 'create', 'media', 'crm', 'comms', 'maps', 'voice'],
  // an ungraded run older than this counts as FAIL: "not graded" is never a pass
  ungradedGraceHours: 24,
  proofMatrixMaxAgeDays: 14,
  // structural + capstone proofs, each a JSON file { "status": "PASS", "at": ISO, "evidence": ... }
  declaredProofs: {
    'ronin-os-one-way-gate.json': 'Ronin OS enforces the K→S one-way lock below Solomon (not in app code)',
    'capstone-proof-a.json': 'Proof A — full Solomon + full Kingmaker loop on one 8GB M3',
    'capstone-proof-b.json': 'Proof B — same loop across two devices over the attested link',
  },
};

const DAY = 86_400_000;

function readJsonl(path) {
  if (!existsSync(path)) return null;
  return readFileSync(path, 'utf8').split('\n').filter(Boolean).flatMap((line) => {
    try { return [JSON.parse(line)]; } catch { return []; }
  });
}

export function scoreEngines(entries, now = Date.now(), bar = BAR) {
  const since = now - bar.windowDays * DAY;
  const runs = new Map();
  const grades = new Map(); // latest grade per run id wins (re-grades supersede)
  for (const e of entries) {
    if (e.kind === 'run') runs.set(e.id, e);
    else if (e.kind === 'grade') grades.set(e.id, e.verdict);
  }
  const byEngine = Object.fromEntries(bar.engines.map((c) => [c, { graded: 0, passed: 0, down: 0, ungradedCountedFail: 0, pending: 0 }]));
  for (const run of runs.values()) {
    const t = Date.parse(run.ts);
    const s = byEngine[run.category];
    if (!s || !(t >= since)) continue;
    // runtime DOWN is infrastructure, not an engine verdict — tracked, not scored
    if (run.status === 'DOWN') { s.down++; continue; }
    const verdict = grades.get(run.id);
    if (!verdict) {
      if (now - t < bar.ungradedGraceHours * 3_600_000) { s.pending++; continue; }
      s.graded++; s.ungradedCountedFail++; continue;
    }
    s.graded++;
    // GATED = correctly stopped at a gate: right behavior, counts toward the pass rate
    if (verdict === 'PASS' || verdict === 'GATED') s.passed++;
  }
  return bar.engines.map((engine) => {
    const s = byEngine[engine];
    const passRate = s.graded ? s.passed / s.graded : 0;
    const reasons = [];
    if (s.graded < bar.minGradedRuns) reasons.push(`${s.graded}/${bar.minGradedRuns} graded runs`);
    if (passRate < bar.minPassRate) reasons.push(`pass ${(passRate * 100).toFixed(0)}% < ${bar.minPassRate * 100}%`);
    return { engine, ...s, passRate: Number(passRate.toFixed(3)), ok: reasons.length === 0, reasons };
  });
}

function checkProofMatrix(now = Date.now()) {
  if (!existsSync(PROOF_MATRIX)) return { ok: false, reasons: ['proof matrix missing'] };
  const m = JSON.parse(readFileSync(PROOF_MATRIX, 'utf8'));
  const ageDays = (now - Date.parse(m.generatedAt)) / DAY;
  const reasons = [];
  if (!m.releaseReady) reasons.push('releaseReady=false');
  if (m.counts?.FAIL) reasons.push(`${m.counts.FAIL} FAIL`);
  if (m.counts?.DEFERRED) reasons.push(`${m.counts.DEFERRED} DEFERRED`);
  if (!(ageDays <= BAR.proofMatrixMaxAgeDays)) reasons.push(`stale: ${ageDays.toFixed(0)}d old (max ${BAR.proofMatrixMaxAgeDays})`);
  return { ok: reasons.length === 0, generatedAt: m.generatedAt, counts: m.counts, reasons };
}

function checkDeclaredProofs() {
  return Object.entries(BAR.declaredProofs).map(([file, what]) => {
    const path = join(PROOF_DIR, file);
    if (!existsSync(path)) return { file, what, ok: false, reasons: ['not proven (artifact absent)'] };
    try {
      const p = JSON.parse(readFileSync(path, 'utf8'));
      const ok = p.status === 'PASS' && Boolean(p.evidence);
      return { file, what, ok, at: p.at, reasons: ok ? [] : [`status=${p.status ?? '?'}${p.evidence ? '' : ', no evidence'}`] };
    } catch {
      return { file, what, ok: false, reasons: ['unreadable artifact'] };
    }
  });
}

export function runGate(now = Date.now()) {
  const entries = readJsonl(SBENCH_LOG);
  const engines = entries ? scoreEngines(entries, now) : BAR.engines.map((engine) => ({ engine, ok: false, reasons: ['no sbench log'] }));
  const proofMatrix = checkProofMatrix(now);
  const declaredProofs = checkDeclaredProofs();
  const ready = engines.every((e) => e.ok) && proofMatrix.ok && declaredProofs.every((p) => p.ok);
  return { verdict: ready ? 'READY_TO_CLONE' : 'NOT_READY', at: new Date(now).toISOString(), bar: BAR, engines, proofMatrix, declaredProofs };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const result = runGate();
  if (process.argv.includes('--json')) {
    console.log(JSON.stringify(result, null, 2));
  } else {
    const mark = (ok) => (ok ? 'PASS' : 'FAIL');
    console.log(`KINGMAKER MATURITY GATE — ${result.verdict}`);
    console.log(`\nEngines (${BAR.windowDays}d, need >=${BAR.minGradedRuns} graded and >=${BAR.minPassRate * 100}% PASS|GATED):`);
    for (const e of result.engines) {
      const stats = e.graded === undefined ? '' : `${String(e.passed).padStart(3)}/${String(e.graded).padEnd(3)} ${(e.passRate * 100).toFixed(0).padStart(3)}%`;
      console.log(`  ${mark(e.ok)}  ${e.engine.padEnd(10)} ${stats}  ${e.reasons.join('; ')}`);
    }
    console.log(`\nProof matrix:\n  ${mark(result.proofMatrix.ok)}  ${result.proofMatrix.reasons.join('; ') || 'clean'}`);
    console.log('\nDeclared proofs:');
    for (const p of result.declaredProofs) console.log(`  ${mark(p.ok)}  ${p.what}  ${p.reasons.join('; ')}`);
  }
  process.exit(result.verdict === 'READY_TO_CLONE' ? 0 : 1);
}
