// KINGMAKER ESTIMATE — the "estimated completion range" on public telemetry, computed from Kingmaker
// OPERATIONAL DATA, never guessed.
//
// SOLOMON_NORTH_STAR_LOCK.md (Open Dev Law): the estimate must be based on Kingmaker operational data, not
// random AI guessing. Valid basis: dependencies remaining, similar historical builds, active queue size,
// validation load, available worker/runtime capacity, risk class, capability complexity. Worker capacity is
// MEASURED from the build worker's durable run records (validated builds per busy day) once there is enough
// history, and otherwise stated as the default of 1 — the basis line says which.
//
// This module is two halves:
//   * computeKingmakerEstimate — PURE and DETERMINISTIC. Same inputs, same range, every time. Every input
//     that moved the number is listed in `basis`, so the public range can be audited line by line.
//   * gatherKingmakerEstimateInputs — reads the real build queue (tenant-scoped) for queue size,
//     validation load and similar completed builds. It never invents a sample: with no history it says so
//     and falls back to a stated complexity baseline.
// RED is never estimated: Founder Review Pending means no build, release, estimate, or commitment.

import { getGovernanceStorage } from '../storage/db.js';
import { ensureBuildProgramQueueSchema } from './build-program-queue-runtime.js';
import type { KingmakerRiskClass } from './kingmaker-risk-classifier.js';
import type { BuildWorkerReasonCode } from './kingmaker-build-worker.js';

export type CapabilityComplexity = 'LOW' | 'MEDIUM' | 'HIGH';

export interface KingmakerEstimateInputs {
  riskClass: KingmakerRiskClass;
  complexity: CapabilityComplexity;
  dependenciesRemaining: number;
  /** Durations (ms, createdAt → COMPLETE) of similar completed builds from the real queue. */
  similarHistoricalBuildDurationsMs: number[];
  /** QUEUED + IN_PROGRESS programs ahead of this one. */
  activeQueueSize: number;
  /** Programs waiting on validation (READY_FOR_REVIEW). */
  validationLoad: number;
  /**
   * Worker capacity in BASELINE-WORKER EQUIVALENTS (one baseline worker finishes a queued program in 0.5 day,
   * i.e. 2 per day). Measured from real worker-run records when there are enough (see measureWorkerCapacity);
   * otherwise the stated default of 1. May be fractional when measured; always > 0.
   */
  workerCapacity: number;
  /** How workerCapacity was obtained, so the basis line can say it. Absent → treated as a stated default. */
  workerCapacitySource?: WorkerCapacitySource;
}

/** Where the worker-capacity number came from — carried with the inputs so the estimate stays reproducible. */
export type WorkerCapacitySource =
  | {
      kind: 'MEASURED';
      /** Validated builds the worker finished (outcome COMPLETE / READY_FOR_REVIEW) inside the window. */
      completedRuns: number;
      /** Distinct UTC days in the window on which the worker did build work (not idle, not a claim-and-refuse run): its busy days. */
      activeDays: number;
      windowDays: number;
      /** Completed builds per busy day. */
      completedPerActiveDay: number;
    }
  | {
      kind: 'DEFAULT';
      completedRuns: number;
      windowDays: number;
      reasonPlain: string;
    }
  | { kind: 'SUPPLIED' };

export type KingmakerEstimate =
  | {
      estimated: true;
      lowDays: number;
      highDays: number;
      rangePlain: string;
      basis: string[];
      basisPlain: string;
      inputs: KingmakerEstimateInputs;
    }
  | {
      estimated: false;
      publicStatusPlain: 'Founder Review Pending';
      reasonPlain: string;
      basis: string[];
      basisPlain: string;
      inputs: KingmakerEstimateInputs;
    };

const DAY_MS = 86_400_000;
/** One baseline worker finishes a queued program in half a day (the stated unit of workerCapacity). */
export const BASELINE_DAYS_PER_PROGRAM = 0.5;
/** Worker-capacity measurement window and the minimum sample before a measurement replaces the default. */
export const WORKER_CAPACITY_WINDOW_DAYS = 14;
export const WORKER_CAPACITY_MIN_COMPLETED_RUNS = 3;
/**
 * Worker-run reason codes that mean the worker claimed a program and refused it BEFORE any build work (no sandbox
 * build, no coder call): nothing claimable, no BuildSpec / no operator acceptance tests (the event-driven autorun
 * writes one of these, instantly, for every GREEN entry and YELLOW approval that arrives without a spec), an
 * invalid BuildSpec, or a repo/sandbox that could not be opened. A day with only these is not a busy day.
 */
export const WORKER_RUN_NO_BUILD_WORK_REASON_CODES: ReadonlySet<BuildWorkerReasonCode> = new Set<BuildWorkerReasonCode>([
  'NOTHING_CLAIMABLE', 'ACCEPTANCE_TESTS_REQUIRED', 'BUILD_SPEC_INVALID', 'REPO_UNAVAILABLE',
]);
const COMPLEXITY_BASELINE_DAYS: Record<CapabilityComplexity, number> = { LOW: 2, MEDIUM: 5, HIGH: 10 };

const round1 = (n: number): number => Math.round(n * 10) / 10;
const nonNegInt = (n: number): number => (Number.isFinite(n) && n > 0 ? Math.floor(n) : 0);

/** A measured capacity may be fractional (a slow worker); never zero or negative. Unset/invalid → 1. */
function positiveCapacity(n: number): number {
  if (!Number.isFinite(n) || n <= 0) return 1;
  return Math.max(0.05, Math.round(n * 100) / 100);
}

function capacityBasis(capacity: number, source: WorkerCapacitySource | undefined): string {
  if (source?.kind === 'MEASURED') {
    return `worker capacity: measured from worker-run records — ${source.completedRuns} validated build(s) over ${source.activeDays} active day(s) in the last ${source.windowDays} day(s) (${round1(source.completedPerActiveDay)}/day = ${capacity} baseline worker(s))`;
  }
  if (source?.kind === 'DEFAULT') {
    return `worker capacity: ${source.reasonPlain} — assumed ${capacity} baseline worker (default, not measured)`;
  }
  if (source?.kind === 'SUPPLIED') return `worker capacity: ${capacity} baseline worker(s) (supplied by the caller)`;
  return `worker capacity: ${capacity} baseline worker(s) (default, not measured)`;
}

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
}

export function computeKingmakerEstimate(raw: KingmakerEstimateInputs): KingmakerEstimate {
  const inputs: KingmakerEstimateInputs = {
    riskClass: raw.riskClass,
    complexity: raw.complexity,
    dependenciesRemaining: nonNegInt(raw.dependenciesRemaining),
    similarHistoricalBuildDurationsMs: (raw.similarHistoricalBuildDurationsMs ?? []).filter((d) => Number.isFinite(d) && d > 0),
    activeQueueSize: nonNegInt(raw.activeQueueSize),
    validationLoad: nonNegInt(raw.validationLoad),
    workerCapacity: positiveCapacity(raw.workerCapacity),
    ...(raw.workerCapacitySource ? { workerCapacitySource: raw.workerCapacitySource } : {}),
  };

  if (inputs.riskClass === 'RED') {
    const basis = ['risk class: RED — touched founder-level risk'];
    return {
      estimated: false,
      publicStatusPlain: 'Founder Review Pending',
      reasonPlain: 'This idea touched founder-level risk. No build, release, estimate, or commitment until reviewed.',
      basis,
      basisPlain: basis.join('; '),
      inputs,
    };
  }

  const basis: string[] = [];
  const samples = inputs.similarHistoricalBuildDurationsMs;
  let baseDays: number;
  if (samples.length > 0) {
    baseDays = Math.max(0.5, median(samples) / DAY_MS);
    basis.push(`similar historical builds: ${samples.length} completed, median ${round1(baseDays)} day(s)`);
  } else {
    baseDays = COMPLEXITY_BASELINE_DAYS[inputs.complexity];
    basis.push(`similar historical builds: none completed yet — ${inputs.complexity} complexity baseline ${baseDays} day(s)`);
  }
  basis.push(`capability complexity: ${inputs.complexity}`);

  basis.push(capacityBasis(inputs.workerCapacity, inputs.workerCapacitySource));
  const queueDays = (inputs.activeQueueSize * BASELINE_DAYS_PER_PROGRAM) / inputs.workerCapacity;
  basis.push(`active queue size: ${inputs.activeQueueSize} ahead across ${inputs.workerCapacity} worker(s) (+${round1(queueDays)} day(s))`);
  const validationDays = (inputs.validationLoad * 0.25) / inputs.workerCapacity;
  basis.push(`validation load: ${inputs.validationLoad} awaiting validation (+${round1(validationDays)} day(s))`);
  const dependencyDays = inputs.dependenciesRemaining * 1;
  basis.push(`dependencies remaining: ${inputs.dependenciesRemaining} (+${dependencyDays} day(s))`);

  const riskMultiplier = inputs.riskClass === 'YELLOW' ? 1.25 : 1;
  basis.push(`risk class: ${inputs.riskClass}${riskMultiplier !== 1 ? ` (x${riskMultiplier} for research/scope/approval)` : ''}`);

  const lowDays = round1((baseDays + queueDays + validationDays + dependencyDays) * riskMultiplier);
  // Fewer historical samples → wider band. Stated, not hidden.
  const spread = samples.length >= 3 ? 1.3 : samples.length > 0 ? 1.5 : 1.8;
  basis.push(`range spread: x${spread} (${samples.length >= 3 ? '3+ similar builds' : samples.length > 0 ? '1-2 similar builds' : 'no similar builds'})`);
  const highDays = round1(Math.max(lowDays, lowDays * spread));

  return {
    estimated: true,
    lowDays,
    highDays,
    rangePlain: `${lowDays}-${highDays} days`,
    basis,
    basisPlain: basis.join('; '),
    inputs,
  };
}

/**
 * Read the real tenant build queue for the operational half of the estimate basis. "Similar" historical
 * builds are COMPLETE programs from the same lifecycle source family (e.g. `kingmaker_lifecycle:`).
 */
export function gatherKingmakerEstimateInputs(input: {
  tenantId: string;
  riskClass: KingmakerRiskClass;
  complexity: CapabilityComplexity;
  dependenciesRemaining: number;
  similarSourcePrefix?: string;
  workerCapacity?: number;
  /** Exclude this program from queue counts (the item being estimated). */
  excludeProgramId?: string;
  /** Clock for the worker-capacity window (tests). */
  now?: Date;
}): KingmakerEstimateInputs {
  const tenantId = (input.tenantId ?? '').trim();
  if (!tenantId) throw new Error('FAIL_CLOSED: tenantId is required to gather a Kingmaker estimate basis.');
  ensureBuildProgramQueueSchema();
  const prefix = input.similarSourcePrefix ?? 'kingmaker_lifecycle:';
  const exclude = input.excludeProgramId ?? '';
  const rows = getGovernanceStorage().read('gatherKingmakerEstimateInputs', (db) => db.prepare(`
    SELECT programId, status, source, createdAt, updatedAt FROM solomon_build_programs WHERE tenantId = ?
  `).all(tenantId) as Array<{ programId: string; status: string; source: string; createdAt: string; updatedAt: string }>);
  const others = rows.filter((row) => row.programId !== exclude);
  return {
    riskClass: input.riskClass,
    complexity: input.complexity,
    dependenciesRemaining: input.dependenciesRemaining,
    similarHistoricalBuildDurationsMs: others
      .filter((row) => row.status === 'COMPLETE' && String(row.source).startsWith(prefix))
      .map((row) => Date.parse(row.updatedAt) - Date.parse(row.createdAt))
      .filter((ms) => Number.isFinite(ms) && ms > 0),
    activeQueueSize: others.filter((row) => row.status === 'QUEUED' || row.status === 'IN_PROGRESS').length,
    validationLoad: others.filter((row) => row.status === 'READY_FOR_REVIEW').length,
    ...(input.workerCapacity !== undefined
      ? { workerCapacity: input.workerCapacity, workerCapacitySource: { kind: 'SUPPLIED' } as WorkerCapacitySource }
      : (() => { const measured = measureWorkerCapacity({ tenantId, now: input.now }); return { workerCapacity: measured.workerCapacity, workerCapacitySource: measured.source }; })()),
  };
}

/**
 * Worker capacity MEASURED from the durable worker-run records (kingmaker-build-worker's
 * solomon_build_worker_runs, tenant-scoped): validated builds finished per BUSY day inside a fixed window,
 * converted to baseline-worker equivalents (a baseline worker finishes 1 / BASELINE_DAYS_PER_PROGRAM programs
 * a day). Busy days — days with real build work, not calendar days — are the denominator, so a quiet week with an
 * empty queue (or a day of instant claim-and-refuse runs for spec-less entries) does not
 * read as a slow worker. With fewer than WORKER_CAPACITY_MIN_COMPLETED_RUNS validated builds in the window
 * (or no run table yet) it says so and falls back to the stated default of 1 — never an invented sample.
 */
export function measureWorkerCapacity(input: { tenantId: string; now?: Date; windowDays?: number; minCompletedRuns?: number }): { workerCapacity: number; source: WorkerCapacitySource } {
  const tenantId = (input.tenantId ?? '').trim();
  if (!tenantId) throw new Error('FAIL_CLOSED: tenantId is required to measure worker capacity.');
  const windowDays = Math.max(1, Math.floor(input.windowDays ?? WORKER_CAPACITY_WINDOW_DAYS));
  const minCompleted = Math.max(1, Math.floor(input.minCompletedRuns ?? WORKER_CAPACITY_MIN_COMPLETED_RUNS));
  const nowMs = (input.now ?? new Date()).getTime();
  const sinceIso = new Date(nowMs - windowDays * DAY_MS).toISOString();
  const rows = getGovernanceStorage().read('measureWorkerCapacity', (db) => {
    const table = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'solomon_build_worker_runs'").get();
    if (!table) return null;
    return db.prepare('SELECT outcome, reasonCode, createdAt FROM solomon_build_worker_runs WHERE tenantId = ? AND createdAt >= ?').all(tenantId, sinceIso) as Array<{ outcome: string; reasonCode: string; createdAt: string }>;
  });
  const fallback = (completedRuns: number, reasonPlain: string) => ({ workerCapacity: 1, source: { kind: 'DEFAULT', completedRuns, windowDays, reasonPlain } as WorkerCapacitySource });
  if (rows === null) return fallback(0, 'no worker-run records exist yet');
  const inWindow = rows.filter((row) => Date.parse(row.createdAt) <= nowMs);
  const completed = inWindow.filter((row) => row.outcome === 'COMPLETE' || row.outcome === 'READY_FOR_REVIEW');
  if (completed.length < minCompleted) {
    return fallback(completed.length, `only ${completed.length} validated build(s) in the last ${windowDays} day(s) (need ${minCompleted} to measure)`);
  }
  // A busy day is one on which the worker did BUILD WORK: idle runs and claim-and-refuse runs (no spec, invalid
  // spec, repo unavailable — refused in milliseconds with no coder call) never make a day busy, or merely entering
  // requests would read as a slow worker.
  const didBuildWork = (row: { outcome: string; reasonCode: string }): boolean =>
    row.outcome !== 'IDLE' && !WORKER_RUN_NO_BUILD_WORK_REASON_CODES.has(row.reasonCode as BuildWorkerReasonCode);
  const activeDays = new Set(inWindow.filter(didBuildWork).map((row) => row.createdAt.slice(0, 10))).size || 1;
  const completedPerActiveDay = completed.length / activeDays;
  const workerCapacity = positiveCapacity(completedPerActiveDay * BASELINE_DAYS_PER_PROGRAM);
  return { workerCapacity, source: { kind: 'MEASURED', completedRuns: completed.length, activeDays, windowDays, completedPerActiveDay } };
}

/** Deterministic complexity from the request itself (length + integration markers). Stated in the basis. */
export function inferCapabilityComplexity(requestPlain: string): CapabilityComplexity {
  const text = String(requestPlain ?? '').toLowerCase();
  const markers = ['integration', 'connector', 'realtime', 'real-time', 'sync', 'hardware', 'model', 'pipeline', 'multi'].filter((m) => text.includes(m)).length;
  if (markers >= 2 || text.length > 600) return 'HIGH';
  if (markers === 1 || text.length > 200) return 'MEDIUM';
  return 'LOW';
}
