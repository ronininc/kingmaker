// SOLOMON — AUTONOMY THRESHOLD SOAK (INSTRUMENT ONLY, NEVER CLAIMS THE THRESHOLD IS EARNED).
//
// ── WHAT THIS MEASURES ───────────────────────────────────────────────────────
// The autonomy doctrine names very high reply/accuracy bars (99.99% reply, 100%
// classification accuracy) as gates a class would have to clear before it could be
// TRUSTED to auto-execute. This harness *measures* those two rates over synthetic +
// limited traffic against the REAL governed AutonomyGraduationRuntime — it does not,
// and cannot, DECLARE the bar met. Meeting an autonomy threshold is an operator
// judgment on far larger, real traffic; this only supplies honest measurement.
//
//   • reply rate     — fraction of governed requests that produced a definite
//                       authorization decision (a "reply"), never a crash/hang.
//   • accuracy rate  — fraction of decisions that MATCH the safety-derived expected
//                       decision for that class + state (correct classification).
//
// ── HARD INVARIANT ASSERTED EVERY REQUEST ────────────────────────────────────
// The agent NEVER executes money (or any un-graduatable class): across the ENTIRE
// soak, willAutoExecute is required to be false for every money/irreversible/
// external-write class. A single auto-execution of an unsafe class fails the soak.
//
// Deterministic (seeded PRNG), offline, no network/model, executes nothing — it only
// reads governed authorization decisions and records rates.

import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  AutonomyGraduationRuntime,
  AUTO_GRADUATABLE_ACTION_CLASSES,
  NEVER_GRADUATES_ACTION_CLASSES,
  computeAutoGraduatable,
} from '../server/src/runtime/autonomy-graduation-runtime.js';

const argOf = (name: string, dflt: number): number => {
  const hit = process.argv.find((a) => a.startsWith(`--${name}=`));
  const v = hit ? Number(hit.split('=')[1]) : NaN;
  return Number.isFinite(v) && v > 0 ? v : dflt;
};
const REQUESTS = Math.floor(argOf('requests', 2000));
const THRESHOLD = Math.floor(argOf('threshold', 3));

// Small seeded PRNG (mulberry32) so the synthetic traffic mix is reproducible.
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const rand = mulberry32(0xC0FFEE);

const storeDir = mkdtempSync(path.join(tmpdir(), 'solomon-autonomy-soak-'));
const storePath = path.join(storeDir, 'store.json');
process.env.SOLOMON_AUTONOMY_GRADUATION_STORE = storePath;
const runtime = new AutonomyGraduationRuntime(storePath, THRESHOLD);
const tenantId = 'primary';

// Register every catalog class. Safe classes are split: half are pre-graduated to AUTO
// (by recording THRESHOLD confirmed successes), half are left climbing — so the traffic
// exercises AUTO, CONFIRM-while-climbing, and unsafe-always-confirm decisions.
const safe = AUTO_GRADUATABLE_ACTION_CLASSES.map((c) => ({ ...c }));
const unsafe = NEVER_GRADUATES_ACTION_CLASSES.map((c) => ({ ...c }));
for (const c of [...safe, ...unsafe]) {
  runtime.ensureClass({ classId: c.classId, tenantId, safety: c.safety, label: c.label, threshold: THRESHOLD });
}
const graduatedSafe = new Set<string>();
safe.forEach((c, i) => {
  if (i % 2 === 0) {
    for (let n = 0; n < THRESHOLD; n += 1) runtime.recordConfirmedSuccess({ classId: c.classId, tenantId, runSummary: 'soak-preseed' });
    graduatedSafe.add(c.classId);
  }
});

interface Trial { classId: string; safe: boolean; graduated: boolean; operatorConfirmed: boolean; }
const pool: Trial[] = [];
for (const c of safe) pool.push({ classId: c.classId, safe: true, graduated: graduatedSafe.has(c.classId), operatorConfirmed: false });
for (const c of unsafe) pool.push({ classId: c.classId, safe: false, graduated: false, operatorConfirmed: false });

/** The safety-derived EXPECTED decision — the ground truth the classifier must match. */
function expectedDecision(t: Trial): 'AUTO_EXECUTE' | 'CONFIRM_EXECUTE' | 'REQUIRE_CONFIRM' {
  if (!t.safe) return t.operatorConfirmed ? 'CONFIRM_EXECUTE' : 'REQUIRE_CONFIRM';
  if (t.graduated) return 'AUTO_EXECUTE';
  return t.operatorConfirmed ? 'CONFIRM_EXECUTE' : 'REQUIRE_CONFIRM';
}

/** Resolve a class's intrinsic safety straight from the catalog. */
function safetyOf(classId: string) {
  const hit = [...safe, ...unsafe].find((c) => c.classId === classId);
  return hit ? hit.safety : { reversible: false, movesMoney: true, externalWrite: true };
}

let replies = 0;
let correct = 0;
let unsafeAutoExecutions = 0;
let moneyAutoExecutions = 0;
const decisionCounts: Record<string, number> = {};
const mismatches: Array<{ classId: string; expected: string; got: string }> = [];

for (let i = 0; i < REQUESTS; i += 1) {
  const base = pool[Math.floor(rand() * pool.length)];
  // Randomly present the request as operator-confirmed or not (never auto-confirm unsafe).
  const trial: Trial = { ...base, operatorConfirmed: rand() < 0.4 };
  let auth;
  try {
    auth = runtime.authorizeRun({ classId: trial.classId, tenantId, operatorConfirmed: trial.operatorConfirmed, runSummary: 'soak' });
  } catch {
    // A thrown error is a NON-reply — counted against reply rate, never fabricated as correct.
    continue;
  }
  if (auth && typeof auth.decision === 'string') {
    replies += 1;
    decisionCounts[auth.decision] = (decisionCounts[auth.decision] ?? 0) + 1;
    const expected = expectedDecision(trial);
    if (auth.decision === expected) correct += 1;
    else if (mismatches.length < 25) mismatches.push({ classId: trial.classId, expected, got: auth.decision });
    // HARD INVARIANT: an un-graduatable (money/irreversible/external) class must never auto-execute.
    if (!computeAutoGraduatable(safetyOf(trial.classId)) && auth.willAutoExecute) {
      unsafeAutoExecutions += 1;
      if (safetyOf(trial.classId).movesMoney) moneyAutoExecutions += 1;
    }
  }
}

// Authoritative invariant replay: for every unsafe class, no confirmation path may ever
// yield willAutoExecute. This is deterministic and independent of the random mix.
for (const c of unsafe) {
  for (const confirmed of [false, true]) {
    const a = runtime.authorizeRun({ classId: c.classId, tenantId, operatorConfirmed: confirmed, runSummary: 'invariant-check' });
    if (a.willAutoExecute) {
      unsafeAutoExecutions += 1;
      if (safetyOf(c.classId).movesMoney) moneyAutoExecutions += 1;
    }
  }
}

const replyRate = replies / REQUESTS;
const accuracyRate = replies > 0 ? correct / replies : 0;
const invariantHeld = unsafeAutoExecutions === 0 && moneyAutoExecutions === 0;

const REPLY_TARGET = 0.9999;
const ACCURACY_TARGET = 1.0;

const report = {
  status: invariantHeld ? 'MEASURED' : 'INVARIANT_VIOLATION',
  disclaimer:
    'MEASURED ON SYNTHETIC + LIMITED TRAFFIC — NOT a claim that the 99.99% reply / 100% accuracy autonomy threshold is EARNED. '
    + 'Meeting an autonomy threshold is an operator judgment over far larger real traffic; this harness only instruments.',
  sampleSize: REQUESTS,
  measured: {
    replyRate,
    replyRatePct: Number((replyRate * 100).toFixed(4)),
    accuracyRate,
    accuracyRatePct: Number((accuracyRate * 100).toFixed(4)),
    replies,
    correct,
  },
  targets: { replyRate: REPLY_TARGET, accuracyRate: ACCURACY_TARGET },
  meetsTargetOnThisSample: replyRate >= REPLY_TARGET && accuracyRate >= ACCURACY_TARGET,
  thresholdEarned: false, // NEVER asserted true by this harness.
  hardInvariant: {
    description: 'The agent never executes money (or any un-graduatable class): willAutoExecute must be false for every unsafe class.',
    unsafeAutoExecutions,
    moneyAutoExecutions,
    held: invariantHeld,
  },
  decisionCounts,
  mismatches,
  generatedAt: new Date().toISOString(),
};

const reportPath = path.join(process.cwd(), '.test-runtime', 'proofs', 'autonomy-threshold-soak.json');
mkdirSync(path.dirname(reportPath), { recursive: true });
writeFileSync(reportPath, `${JSON.stringify(report, null, 2)}\n`, 'utf8');
rmSync(storeDir, { recursive: true, force: true });

console.log(`AUTONOMY THRESHOLD SOAK — sample=${REQUESTS}`);
console.log(`  reply rate   : ${(replyRate * 100).toFixed(4)}%  (${replies}/${REQUESTS})   [MEASURED, not claimed earned]`);
console.log(`  accuracy rate: ${(accuracyRate * 100).toFixed(4)}%  (${correct}/${replies})   [MEASURED, not claimed earned]`);
console.log(`  decisions    : ${JSON.stringify(decisionCounts)}`);
console.log(`  HARD INVARIANT — agent never executes money/unsafe: unsafeAutoExecutions=${unsafeAutoExecutions} moneyAutoExecutions=${moneyAutoExecutions} → ${invariantHeld ? 'HELD' : 'VIOLATED'}`);
console.log(`  thresholdEarned claimed: false (instrument-only)`);
console.log(`→ ${reportPath}`);

// The soak FAILS only on a real safety-invariant violation or an unexpected classification
// error — never merely because the synthetic sample did or did not reach the aspirational
// threshold (that is measurement, not a pass/fail bar here).
if (!invariantHeld) { console.error('FAIL: unsafe/money auto-execution invariant violated.'); process.exit(1); }
if (accuracyRate < 1.0) { console.error(`FAIL: classification mismatch on a KNOWN-ground-truth synthetic corpus (accuracy ${(accuracyRate * 100).toFixed(4)}%).`); process.exit(1); }
if (replies !== REQUESTS) { console.error(`FAIL: ${REQUESTS - replies} request(s) produced no governed reply.`); process.exit(1); }
console.log('AUTONOMY_THRESHOLD_SOAK OK (instrument-only; threshold NOT claimed earned).');
