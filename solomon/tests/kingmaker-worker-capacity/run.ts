#!/usr/bin/env tsx
/**
 * KINGMAKER ESTIMATE — WORKER CAPACITY MEASURED, NOT ASSUMED.
 *
 * The public completion range divides the queue ahead by "available worker capacity". That number was a
 * hard-coded 1. It is now measured from the build worker's durable run records (solomon_build_worker_runs,
 * tenant-scoped): validated builds per BUSY day over a fixed window, in baseline-worker equivalents (one
 * baseline worker finishes a queued program in 0.5 day). With too little history it falls back to 1 and the
 * basis line says so — never an invented sample.
 *
 *   WC-01  no worker-run records at all → DEFAULT 1, stated as "no worker-run records exist yet … not measured"
 *   WC-02  fewer validated builds than the minimum → DEFAULT 1, stated with the count
 *   WC-03  three REAL worker runs (the actual worker, stub coder) that validated today → MEASURED 3/day = 1.5
 *          workers; the lifecycle estimate's basis shows it, and the queue term shrinks accordingly
 *   WC-04  a slow worker (3 builds over 3 busy days) → 0.5 workers: fractional capacity is honoured (not floored
 *          to 1), so the queue wait doubles against the default
 *   WC-05  idle days do not dilute: IDLE runs never count as busy days; runs outside the window and other
 *          tenants' runs are excluded
 *   WC-06  the estimate stays deterministic: recomputing from its recorded inputs gives the same range + basis
 *   WC-07  claim-and-refuse runs are not busy days: the instant no-spec BLOCKED rows the event-driven autorun writes
 *          for every GREEN entry / YELLOW approval (ACCEPTANCE_TESTS_REQUIRED, no model call) — and the other
 *          pre-build refusals — do not dilute capacity; a BLOCKED run that DID build work (EXHAUSTED) still counts
 *
 * Hermetic: temp SQLite; WC-04/05 seed backdated rows in the worker-run table (days cannot be waited out).
 */
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const root = mkdtempSync(join(tmpdir(), 'kingmaker-capacity-'));
mkdirSync(join(root, 'data', 'sqlite'), { recursive: true });
process.env.SOLOMON_RUNTIME_ROOT = root;
process.env.SOLOMON_DATA_DIR = join(root, 'data');
process.env.SOLOMON_ENV_PATH = join(root, '.env');
process.env.SOLOMON_SECURE_ROOT = join(root, 'secure');
process.env.SOLOMON_OPENDEV_DIR = join(root, 'open-dev');
process.env.SOLOMON_VAULT_DIR = join(root, 'vault');
process.env.NODE_ENV = 'test';

const TOTAL = 7;
let passed = 0;
function check(label: string, cond: boolean, detail = ''): void {
  assert.ok(cond, `FAIL ${label}${detail ? ` :: ${detail}` : ''}`);
  console.log(`PASS ${label}`);
  passed += 1;
}

const SPEC_TEXT = 'Build a small text utility: slugify(text) turns a title into a URL slug.';
const COMPONENTS = [{ id: 'slugify', name: 'slugify', purpose: 'slugify(text) lowercases and hyphenates a title', path: 'src/slugify.js', dependsOn: [], acceptance: ['slugify(" Hello World! ") is "hello-world"'] }];
const ACCEPTANCE_TESTS = [{ componentId: 'slugify', files: [{ path: 'test/slugify.test.js', content: `import test from 'node:test';\nimport assert from 'node:assert/strict';\nimport { slugify } from '../src/slugify.js';\ntest('slugify', () => { assert.equal(slugify(' Hello World! '), 'hello-world'); });\n` }] }];
const SCAFFOLD = [{ path: 'package.json', content: JSON.stringify({ name: 'slug-utils', type: 'module', scripts: { test: 'node --test' } }, null, 2) }];
const SLUGIFY = `export function slugify(text) {\n  return String(text).trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');\n}\n`;
const DAY = 86_400_000;

async function main(): Promise<void> {
  console.log('\n=== KINGMAKER WORKER CAPACITY ===');
  const { initDb, getGovernanceStorage } = await import('../../server/src/storage/db.js');
  const { createTenant } = await import('../../server/src/storage/tenants.js');
  const est = await import('../../server/src/runtime/kingmaker-estimate.js');
  const lj = await import('../../server/src/runtime/kingmaker-lifecycle-join.js');
  const bw = await import('../../server/src/runtime/kingmaker-build-worker.js');
  await initDb();
  for (const t of ['tenant-cap-empty', 'tenant-cap-few', 'tenant-cap-real', 'tenant-cap-slow', 'tenant-cap-other', 'tenant-cap-noise', 'tenant-cap-worked']) createTenant(t, t, 'standard');

  // WC-01 — before the worker has ever run in this process the run table does not even exist.
  const none = est.measureWorkerCapacity({ tenantId: 'tenant-cap-empty' });
  const noneEstimate = est.computeKingmakerEstimate(est.gatherKingmakerEstimateInputs({ tenantId: 'tenant-cap-empty', riskClass: 'GREEN', complexity: 'LOW', dependenciesRemaining: 0 }));
  check('WC-01 no worker-run records → capacity 1 (DEFAULT), and the basis says it was not measured',
    none.workerCapacity === 1 && none.source.kind === 'DEFAULT' && noneEstimate.estimated
      && noneEstimate.basis.some((b) => /worker capacity: no worker-run records exist yet — assumed 1 baseline worker \(default, not measured\)/.test(b)),
    JSON.stringify({ none, basis: noneEstimate.basis }));

  bw.ensureBuildWorkerSchema();
  const seed = (tenantId: string, outcome: string, at: Date, reasonCode = 'SEEDED') => getGovernanceStorage().write('seed', (db) => {
    db.prepare('INSERT INTO solomon_build_worker_runs (runId, tenantId, workerId, programId, outcome, reasonCode, reason, resultJson, createdAt) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(`seed-${Math.random().toString(36).slice(2)}`, tenantId, 'kingmaker-build-worker', 'p', outcome, reasonCode, 'seeded', '{}', at.toISOString());
  });

  // WC-02
  const now = new Date();
  seed('tenant-cap-few', 'COMPLETE', now);
  seed('tenant-cap-few', 'COMPLETE', new Date(now.getTime() - DAY));
  seed('tenant-cap-few', 'BLOCKED', now);
  const few = est.measureWorkerCapacity({ tenantId: 'tenant-cap-few', now });
  check('WC-02 fewer validated builds than the minimum (2 < 3) → DEFAULT 1, stated with the count — a thin sample is not a measurement',
    few.workerCapacity === 1 && few.source.kind === 'DEFAULT' && few.source.completedRuns === 2 && /only 2 validated build/.test(few.source.kind === 'DEFAULT' ? few.source.reasonPlain : ''),
    JSON.stringify(few));

  // WC-03 — three REAL worker runs, today.
  const TR = 'tenant-cap-real';
  const generate = async () => ({ files: [{ path: 'src/slugify.js', content: SLUGIFY }], provenance: { modelGenerated: true, providerId: 'stub-coder', note: 'capacity suite stub' } });
  for (let i = 1; i <= 3; i += 1) {
    const entered = lj.enterKingmakerLifecycle({ tenantId: TR, title: `Slug ${i}`, requestPlain: SPEC_TEXT, requesterUserId: 'operator-amy' });
    assert.ok(bw.attachBuildSpec({ tenantId: TR, programId: entered.program!.programId, spec: { spec: SPEC_TEXT, scaffold: SCAFFOLD, components: COMPONENTS, acceptanceTests: ACCEPTANCE_TESTS, maxAttemptsPerComponent: 1 }, attachedBy: 'operator-amy' }).ok);
    const run = await bw.runKingmakerBuildWorkerOnce({ tenantId: TR, workerId: 'kingmaker-build-worker', deps: { generate: generate as never, decompositionModel: null } });
    assert.equal(run.outcome, 'COMPLETE', `${run.reasonCode}: ${run.reason}`);
  }
  const measured = est.measureWorkerCapacity({ tenantId: TR });
  // Two programs queued AHEAD of the one being estimated, so the queue term is visible.
  lj.enterKingmakerLifecycle({ tenantId: TR, title: 'Ahead 1', requestPlain: SPEC_TEXT, requesterUserId: 'operator-amy' });
  lj.enterKingmakerLifecycle({ tenantId: TR, title: 'Ahead 2', requestPlain: SPEC_TEXT, requesterUserId: 'operator-amy' });
  const next = lj.enterKingmakerLifecycle({ tenantId: TR, title: 'Next', requestPlain: SPEC_TEXT, requesterUserId: 'operator-amy' });
  const e3 = next.estimate;
  // The three runs finish seconds apart; only a run straddling UTC midnight could spread them over 2 busy days,
  // so the expectation is derived from the measured busy days rather than assuming one.
  const busy = measured.source.kind === 'MEASURED' ? measured.source.activeDays : 0;
  const expected = Math.round((3 / Math.max(1, busy)) * 0.5 * 100) / 100;
  check('WC-03 three REAL validated worker runs today → MEASURED 3/busy day = 1.5 baseline workers; the lifecycle estimate states it and divides the queue by it',
    measured.source.kind === 'MEASURED' && measured.source.completedRuns === 3 && (busy === 1 || busy === 2) && measured.workerCapacity === expected
      && e3.estimated && e3.inputs.workerCapacity === expected && e3.inputs.workerCapacitySource?.kind === 'MEASURED'
      && e3.basis.some((b) => new RegExp(`worker capacity: measured from worker-run records — 3 validated build\\(s\\) over ${busy} active day`).test(b))
      && e3.basis.some((b) => new RegExp(`active queue size: 2 ahead across ${expected} worker\\(s\\)`).test(b))
      && (busy !== 1 || e3.basis.some((b) => /\(\+0\.7 day\(s\)\)/.test(b))),
    JSON.stringify({ measured, basis: e3.basis }));

  // WC-04 — a slow worker: 3 validated builds over 3 busy days.
  const TS = 'tenant-cap-slow';
  for (let d = 0; d < 3; d += 1) seed(TS, 'COMPLETE', new Date(now.getTime() - d * DAY));
  const slow = est.measureWorkerCapacity({ tenantId: TS, now });
  const slowInputs = { riskClass: 'GREEN' as const, complexity: 'LOW' as const, dependenciesRemaining: 0, similarHistoricalBuildDurationsMs: [], activeQueueSize: 2, validationLoad: 0 };
  const slowEst = est.computeKingmakerEstimate({ ...slowInputs, workerCapacity: slow.workerCapacity, workerCapacitySource: slow.source });
  const defaultEst = est.computeKingmakerEstimate({ ...slowInputs, workerCapacity: 1 });
  check('WC-04 a slow worker (3 builds over 3 busy days) measures 0.5 workers — fractional capacity is honoured, so the queue wait doubles against the default',
    slow.workerCapacity === 0.5 && slow.source.kind === 'MEASURED' && slowEst.estimated && defaultEst.estimated
      && slowEst.basis.some((b) => /2 ahead across 0\.5 worker\(s\) \(\+2 day\(s\)\)/.test(b)) && defaultEst.basis.some((b) => /2 ahead across 1 worker\(s\) \(\+1 day\(s\)\)/.test(b))
      && slowEst.lowDays > defaultEst.lowDays,
    JSON.stringify({ slow, slowBasis: slowEst.estimated ? slowEst.basis : null }));

  // WC-05 — idle days, the window, and other tenants.
  const TO = 'tenant-cap-other';
  for (let i = 0; i < 3; i += 1) seed(TO, 'COMPLETE', now);
  for (let d = 1; d <= 9; d += 1) seed(TO, 'IDLE', new Date(now.getTime() - d * DAY));
  for (let i = 0; i < 20; i += 1) seed(TO, 'COMPLETE', new Date(now.getTime() - 30 * DAY));
  const other = est.measureWorkerCapacity({ tenantId: TO, now });
  const slowAgain = est.measureWorkerCapacity({ tenantId: TS, now });
  check('WC-05 IDLE runs never count as busy days (a quiet queue is not a slow worker); runs older than the 14-day window and other tenants\' runs are excluded',
    other.source.kind === 'MEASURED' && other.source.completedRuns === 3 && other.source.activeDays === 1 && other.workerCapacity === 1.5
      && slowAgain.workerCapacity === 0.5 && slowAgain.source.kind === 'MEASURED' && slowAgain.source.completedRuns === 3,
    JSON.stringify({ other, slowAgain }));

  // WC-06
  const again = est.computeKingmakerEstimate(e3.inputs);
  check('WC-06 deterministic: recomputing the recorded inputs (including how capacity was obtained) gives the same range and basis',
    JSON.stringify(again) === JSON.stringify(e3));

  // WC-07 — claim-and-refuse runs are not build work.
  const TN = 'tenant-cap-noise';
  for (let i = 0; i < 3; i += 1) seed(TN, 'COMPLETE', now, 'VALIDATED');
  const clean = est.measureWorkerCapacity({ tenantId: TN, now });
  // Five earlier days on which requests were only ENTERED: the autorun claimed each and refused it at once.
  for (let d = 1; d <= 5; d += 1) {
    seed(TN, 'BLOCKED', new Date(now.getTime() - d * DAY), 'ACCEPTANCE_TESTS_REQUIRED');
    seed(TN, 'BLOCKED', new Date(now.getTime() - d * DAY), 'ACCEPTANCE_TESTS_REQUIRED');
  }
  seed(TN, 'BLOCKED', new Date(now.getTime() - 6 * DAY), 'BUILD_SPEC_INVALID');
  seed(TN, 'BLOCKED', new Date(now.getTime() - 7 * DAY), 'REPO_UNAVAILABLE');
  const noisy = est.measureWorkerCapacity({ tenantId: TN, now });
  const TW = 'tenant-cap-worked';
  for (let i = 0; i < 3; i += 1) seed(TW, 'COMPLETE', now, 'VALIDATED');
  seed(TW, 'BLOCKED', new Date(now.getTime() - DAY), 'EXHAUSTED');
  const worked = est.measureWorkerCapacity({ tenantId: TW, now });
  check('WC-07 instant claim-and-refuse runs (no-spec ACCEPTANCE_TESTS_REQUIRED, BUILD_SPEC_INVALID, REPO_UNAVAILABLE) are not busy days: 3 builds today stay 1.5 workers; a BLOCKED run that DID build work (EXHAUSTED) still counts as a busy day',
    clean.workerCapacity === 1.5 && noisy.workerCapacity === 1.5 && noisy.source.kind === 'MEASURED' && noisy.source.activeDays === 1
      && worked.source.kind === 'MEASURED' && worked.source.activeDays === 2 && worked.workerCapacity === 0.75,
    JSON.stringify({ clean, noisy, worked }));

  console.log(`\nkingmaker-worker-capacity ${passed}/${TOTAL}`);
  rmSync(root, { recursive: true, force: true });
  if (passed !== TOTAL) process.exit(1);
}

main().catch((error) => { console.error(error); process.exit(1); });
