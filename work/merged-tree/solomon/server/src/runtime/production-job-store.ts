import { DatabaseSync } from 'node:sqlite';
import { chmodSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID, createHash } from 'node:crypto';
import { getSqliteDir } from '../utils/runtime-paths.js';
import { runProductionJob, buildNotification, ProductionPersistenceError, type ProductionNotification, type ProductionJob, type ProductionEngine, type EngineExecutor, type ProductionObserver, type ProductionStage, type StageResult, type JobStatus } from './production-jobs.js';
import { witnessProductionArtifact, type ArtifactWitness } from './production-artifact-witness.js';
import { withSelfRepair, createLedger, buildRepairReport, type RepairLedger, type RepairPolicy, type RepairEvent } from './engine-self-repair.js';
import { waitForInteractiveQuiet } from './interactive-lane.js';
import { emitWorkflowAlbumChange } from './workflow-registry.js';

const processOwner = randomUUID();
let handle: DatabaseSync | undefined;
function db(): DatabaseSync {
  if (!handle) {
    const dir = join(getSqliteDir(), 'nodes');
    mkdirSync(dir, { recursive: true });
    const file = join(dir, 'production-jobs.db');
    const connection = new DatabaseSync(file);
    chmodSync(file, 0o600);
    connection.exec('PRAGMA busy_timeout=5000; PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL;');
    connection.exec(`CREATE TABLE IF NOT EXISTS jobs (
      tenant TEXT NOT NULL, id TEXT NOT NULL, owner TEXT, value TEXT NOT NULL,
      PRIMARY KEY (tenant,id)
    );`);
    connection.exec(`CREATE TABLE IF NOT EXISTS stage_receipts (
      tenant TEXT NOT NULL, job TEXT NOT NULL, stage TEXT NOT NULL, value TEXT NOT NULL,
      PRIMARY KEY (tenant,job,stage)
    );`);
    connection.exec(`CREATE TABLE IF NOT EXISTS production_history (
      sequence INTEGER PRIMARY KEY AUTOINCREMENT, tenant TEXT NOT NULL, job TEXT NOT NULL, value TEXT NOT NULL
    ); CREATE INDEX IF NOT EXISTS production_history_job ON production_history(tenant,job,sequence);
    CREATE TABLE IF NOT EXISTS production_notifications (
      sequence INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT UNIQUE NOT NULL, tenant TEXT NOT NULL,
      job TEXT NOT NULL, value TEXT NOT NULL, created_at TEXT NOT NULL, acknowledged_at TEXT
    ); CREATE INDEX IF NOT EXISTS production_notifications_tenant ON production_notifications(tenant,sequence);`);
    // Durable operator cancellation intent. Kept out of the owner-guarded `jobs.value`
    // so a cancel can be recorded regardless of who (if anyone) owns the run, and so it
    // survives a restart: a QUEUED job carrying a request settles CANCELLED, never runs.
    connection.exec(`CREATE TABLE IF NOT EXISTS cancel_requests (
      tenant TEXT NOT NULL, id TEXT NOT NULL, requested_at TEXT NOT NULL, PRIMARY KEY (tenant,id)
    );`);
    handle = connection;
  }
  return handle;
}

/** In-process cancellation controllers for jobs THIS runtime is executing, keyed by
 * (tenant,id). A cancel aborts the controller so the running spine stops at its next
 * boundary and hands the signal to each executor; a job owned by another process is
 * not reachable here — its durable cancel_request is honoured when it reconciles. */
const runningControllers = new Map<string, AbortController>();
const controllerKey = (tenantId: string, id: string): string => JSON.stringify([tenantId, id]);
function hasCancelRequest(tenantId: string, id: string): boolean {
  return Boolean(db().prepare('SELECT 1 FROM cancel_requests WHERE tenant=? AND id=?').get(tenantId, id));
}
function transaction<T>(operation: () => T, tenantId?: string): T {
  const connection = db(); connection.exec('BEGIN IMMEDIATE');
  try { const result = operation(); connection.exec('COMMIT'); if (tenantId) emitWorkflowAlbumChange(tenantId); return result; }
  catch (error) { connection.exec('ROLLBACK'); throw error; }
}
function pageBounds(after: number, limit: number): void {
  if (!Number.isSafeInteger(after) || after < 0 || !Number.isSafeInteger(limit) || limit < 1 || limit > 100) throw new Error('Invalid history page.');
}
type Row = { value: string; owner: string | null };
function view(row: Row): ProductionJob {
  const job = JSON.parse(row.value) as ProductionJob;
  // A foreign owner may still be alive. Never steal its claim or infer that an
  // external effect failed just because this process cannot observe completion.
  if (job.status === 'RUNNING' && row.owner !== processOwner) {
    job.status = 'RECOVERY_REQUIRED';
    job.recoveryReason = 'Execution belongs to another runtime instance. Inspect its receipts and artifacts before retrying any unfinished stage.';
  }
  return job;
}

/** Persist intent before acknowledging acceptance. Reusing an id cannot replace saved work. */
export function saveQueuedProductionJob(job: ProductionJob, origin: { source: 'http-production' | 'engine-knot' | 'source-runtime'; sessionId?: string } = { source: 'source-runtime' }): void {
  if (job.status !== 'QUEUED') throw new Error('Only a new queued production can be accepted.');
  transaction(() => {
    db().prepare('INSERT INTO jobs (tenant,id,owner,value) VALUES (?,?,NULL,?)').run(job.tenantId, job.id, JSON.stringify(job));
    db().prepare('INSERT INTO production_history (tenant,job,value) VALUES (?,?,?)').run(job.tenantId, job.id,
      JSON.stringify({ kind: 'ACCEPTED', origin, requestDigest: requestDigest(job), at: job.createdAt, authority: 'Request provenance only; not a reusable permission grant.' }));
  }, job.tenantId);
}
export function getSavedProductionJob(tenantId: string, id: string): ProductionJob | undefined {
  const row = db().prepare('SELECT value,owner FROM jobs WHERE tenant=? AND id=?').get(tenantId, id) as Row | undefined;
  return row ? view(row) : undefined;
}
export function listSavedProductionJobs(tenantId: string): ProductionJob[] {
  return (db().prepare('SELECT value,owner FROM jobs WHERE tenant=?').all(tenantId) as Row[])
    .map(view).sort((a,b) => b.createdAt.localeCompare(a.createdAt));
}

export function getSavedProductionRepair(tenantId: string, id: string) {
  const row = db().prepare('SELECT value FROM production_history WHERE tenant=? AND job=? ORDER BY sequence DESC LIMIT 1').get(tenantId, id) as {value: string} | undefined;
  const ledger = row ? (JSON.parse(row.value) as {ledger?: RepairLedger}).ledger : undefined;
  if (!ledger) return null;
  const report = buildRepairReport(ledger);
  const job = getSavedProductionJob(tenantId, id);
  if (!job || !['COMPLETE', 'PARTIAL', 'FAILED'].includes(job.status)) {
    return { ...report, clean: false, headline: 'Execution is unfinished or needs reconciliation. Saved attempts do not establish completion.' };
  }
  return report;
}
export function getSavedProductionHistory(tenantId: string, id: string, after = 0, limit = 100) {
  pageBounds(after, limit);
  if (!getSavedProductionJob(tenantId, id)) return undefined;
  return (db().prepare('SELECT sequence,value FROM production_history WHERE tenant=? AND job=? AND sequence>? ORDER BY sequence LIMIT ?')
    .all(tenantId, id, after, limit) as Array<{sequence: number; value: string}>).map(row => ({sequence: row.sequence, ...JSON.parse(row.value)}));
}

export interface SavedProductionNotice { sequence: number; id: string; jobId: string; createdAt: string; notification: ProductionNotification }
/** Pull delivery is at-least-once until explicit acknowledgement. Stable IDs permit client deduplication. */
export function listProductionNotifications(tenantId: string, after = 0, limit = 100): SavedProductionNotice[] {
  pageBounds(after, limit);
  return (db().prepare('SELECT sequence,id,job,value,created_at FROM production_notifications WHERE tenant=? AND acknowledged_at IS NULL AND sequence>? ORDER BY sequence LIMIT ?')
    .all(tenantId, after, limit) as Array<{sequence: number; id: string; job: string; value: string; created_at: string}>)
    .map(row => ({sequence: row.sequence, id: row.id, jobId: row.job, createdAt: row.created_at, notification: JSON.parse(row.value)}));
}
export function acknowledgeProductionNotification(tenantId: string, id: string): boolean {
  return db().prepare('UPDATE production_notifications SET acknowledged_at=COALESCE(acknowledged_at,?) WHERE tenant=? AND id=?')
    .run(new Date().toISOString(), tenantId, id).changes === 1;
}
function enqueueNotification(job: ProductionJob): void {
  if (!['COMPLETE', 'PARTIAL', 'FAILED', 'RECOVERY_REQUIRED', 'CANCELLED'].includes(job.status)) return;
  const id = digest([job.tenantId, job.id, job.status]);
  db().prepare('INSERT OR IGNORE INTO production_notifications (id,tenant,job,value,created_at) VALUES (?,?,?,?,?)')
    .run(id, job.tenantId, job.id, JSON.stringify(buildNotification(job)), new Date().toISOString());
}

type StageReceipt = {
  stageId: string; engine: ProductionEngine; requestDigest: string; stageDigest: string;
  result: StageResult; artifact: ArtifactWitness | null; recordedAt: string;
};
const digest = (value: unknown): string => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const requestDigest = (job: ProductionJob): string => digest([job.tenantId, job.id, job.request, job.createdAt]);
const stageDigest = (stage: ProductionStage): string => digest([stage.id, stage.engine, stage.label, stage.dependsOn, stage.enhancedBy ?? []]);

interface StageReconciliation {
  verifiedStages: string[];
  issues: Array<{ stageId: string; reason: string }>;
  /** PENDING stages that never started and hold no receipt: safe to run later. */
  resumableStageIds: string[];
  /** Stages that started, or claim a terminal status, without a durable receipt:
   *  their external effect is unconfirmed and must never be replayed. */
  uncertainStageIds: string[];
}

function loadStageReceipts(tenantId: string, id: string): Map<string, StageReceipt> {
  const rows = db().prepare('SELECT value FROM stage_receipts WHERE tenant=? AND job=?').all(tenantId, id) as Array<{ value: string }>;
  return new Map(rows.map(row => { const r = JSON.parse(row.value) as StageReceipt; return [r.stageId, r]; }));
}

/** Apply immutable engine receipts to a job's stages in place and classify every
 * stage the receipts do not cover. Shared by read-only reconciliation and by the
 * resume path so both judge artifact identity and unconfirmed effects with one rule.
 * A receipt written by an engine before a crash still requires this reconciliation;
 * its absence from the store is uncertainty, never proof that the effect failed. */
async function applyStageReceipts(job: ProductionJob, receipts: Map<string, StageReceipt>): Promise<StageReconciliation> {
  const issues: Array<{ stageId: string; reason: string }> = [];
  const verifiedStages: string[] = [];
  const resumableStageIds: string[] = [];
  const uncertainStageIds: string[] = [];
  for (const stage of job.stages) {
    const receipt = receipts.get(stage.id);
    // Old completed jobs lacking receipts remain visible but cannot be promoted
    // to verified output merely because the original path still exists.
    if (!receipt) {
      if (stage.status === 'SKIPPED') continue;
      // A never-started PENDING stage produced nothing and is safe to run. Anything
      // that already started — or claims a terminal status — without a receipt has an
      // effect this runtime cannot confirm; it is uncertainty, not a stage to retry.
      const started = stage.status !== 'PENDING' || Boolean(stage.startedAt);
      if (started) {
        uncertainStageIds.push(stage.id);
        issues.push({ stageId: stage.id, reason: 'A stage started without a durable engine result receipt; its effect is unconfirmed and must not be replayed.' });
      } else {
        resumableStageIds.push(stage.id);
        issues.push({ stageId: stage.id, reason: 'No durable engine result receipt; the stage is not reconciled.' });
      }
      continue;
    }
    if (receipt.requestDigest !== requestDigest(job) || receipt.stageDigest !== stageDigest(stage) || receipt.engine !== stage.engine) {
      issues.push({ stageId: stage.id, reason: 'Receipt does not match the saved request and stage definition.' });
      continue;
    }
    if (receipt.result.ok) {
      const expected = receipt.artifact;
      const actual = await witnessProductionArtifact(receipt.result.artifact);
      if (!expected?.verified || !actual.verified || expected.sha256 !== actual.sha256
        || expected.realPath !== actual.realPath || expected.bytes !== actual.bytes) {
        issues.push({ stageId: stage.id, reason: !actual.verified ? actual.reason : !expected?.verified ? expected?.reason ?? 'No saved artifact witness.' : 'Artifact digest or resolved path changed since the engine result.' });
        // An unverified/tampered artifact cannot be displayed as recovered success.
        stage.status = 'FAILED'; delete stage.artifact;
        stage.reason = issues[issues.length - 1].reason;
        continue;
      }
      stage.status = 'COMPLETE'; stage.artifact = receipt.result.artifact; delete stage.reason;
    } else {
      stage.status = 'FAILED'; delete stage.artifact;
      stage.reason = receipt.result.reason?.trim() || 'Engine recorded failure without a reason.';
    }
    stage.finishedAt = receipt.recordedAt;
    verifiedStages.push(stage.id);
  }
  return { verifiedStages, issues, resumableStageIds, uncertainStageIds };
}

/** Settle a reconciled job's overall status from its stages. Any outstanding issue
 * keeps it RECOVERY_REQUIRED; no engine is restarted here. */
function settleReconciledStatus(job: ProductionJob, issues: Array<{ stageId: string; reason: string }>): void {
  if (issues.length) {
    job.status = 'RECOVERY_REQUIRED';
    job.recoveryReason = 'Some stage results remain uncertain or their artifacts failed verification. No engine was restarted.';
  } else {
    const complete = job.stages.filter(stage => stage.status === 'COMPLETE').length;
    job.status = complete === job.stages.length ? 'COMPLETE' : complete ? 'PARTIAL' : 'FAILED';
    job.finishedAt ??= job.stages.map(stage => stage.finishedAt ?? '').sort().at(-1);
    delete job.recoveryReason;
  }
}

/** Read-only reconciliation: immutable engine receipts recover completed stages.
 * It never steals a running owner's claim or starts remaining stages. The returned
 * `resumableStageIds`/`uncertainStageIds` let a caller decide whether unfinished work
 * can safely continue without inspecting free-text issue reasons. */
export async function reconcileSavedProductionJob(tenantId: string, id: string): Promise<{
  job: ProductionJob; verifiedStages: string[]; issues: Array<{ stageId: string; reason: string }>;
  resumableStageIds: string[]; uncertainStageIds: string[];
} | undefined> {
  const job = getSavedProductionJob(tenantId, id);
  if (!job) return undefined;
  const { verifiedStages, issues, resumableStageIds, uncertainStageIds } = await applyStageReceipts(job, loadStageReceipts(tenantId, id));
  settleReconciledStatus(job, issues);
  return { job, verifiedStages, issues, resumableStageIds, uncertainStageIds };
}

type RunOptions = {
  repairPolicy?: Partial<RepairPolicy>;
  /** Background/queued dispatch: yield to the interactive control plane (voice/MCP/live
   *  turn) before claiming the heavy slot, so a queued build fills the gaps between the
   *  operator's interactive ops instead of thrashing the 8GB box alongside them. Bounded
   *  by interactiveMaxHoldMs so a parked build still runs during a long busy stretch. */
  yieldToInteractive?: boolean;
  interactiveMaxHoldMs?: number;
};

/** The execution harness for a job THIS process already owns (owner=processOwner, its
 * RUNNING intent persisted). Checkpoints precede effects, each engine result commits to
 * its own receipt before the job mutation, and a lost checkpoint stops further work
 * rather than guessing. runProductionJob only runs PENDING stages, so a job whose
 * completed stages were already reconciled from receipts is advanced, never replayed. */
async function executeClaimedJob(
  job: ProductionJob,
  executors: Record<ProductionEngine, EngineExecutor>,
  clock: () => string,
  observer: ProductionObserver | undefined,
  options: RunOptions,
  signal?: AbortSignal,
): Promise<ProductionJob> {
  const tenantId = job.tenantId, id = job.id;
  const checkpoint = (current: ProductionJob): void => {
    if (current.tenantId !== tenantId || current.id !== id) throw new Error('Production identity changed during execution.');
    transaction(() => {
      const changed = db().prepare('UPDATE jobs SET value=? WHERE tenant=? AND id=? AND owner=?')
        .run(JSON.stringify(current), tenantId, id, processOwner).changes;
      if (changed !== 1) throw new Error('Production ownership changed; execution stopped before further work.');
      enqueueNotification(current);
    }, tenantId);
  };
  const recordResult = async (stage: ProductionStage, result: StageResult): Promise<void> => {
    const normalized: StageResult = result?.ok ? { ok: true, artifact: result.artifact } : { ok: false, reason: result?.reason?.trim() || 'Engine reported failure without a reason.' };
    const receipt: StageReceipt = { stageId: stage.id, engine: stage.engine, requestDigest: requestDigest(job), stageDigest: stageDigest(stage),
      result: normalized, artifact: normalized.ok ? await witnessProductionArtifact(normalized.artifact) : null, recordedAt: clock() };
    const recorded = db().prepare(`INSERT INTO stage_receipts (tenant,job,stage,value)
      SELECT ?,?,?,? WHERE EXISTS (SELECT 1 FROM jobs WHERE tenant=? AND id=? AND owner=?)`)
      .run(tenantId, id, stage.id, JSON.stringify(receipt), tenantId, id, processOwner).changes;
    if (recorded !== 1) throw new Error('Production ownership changed before the result receipt could be committed.');
  };
  const ledger = createLedger();
  const recordAttempt = (event: RepairEvent, currentLedger: RepairLedger): void => {
    try {
      const changed = db().prepare(`INSERT INTO production_history (tenant,job,value)
        SELECT ?,?,? WHERE EXISTS (SELECT 1 FROM jobs WHERE tenant=? AND id=? AND owner=?)`)
        .run(tenantId, id, JSON.stringify({ ...event, requestDigest: requestDigest(job), at: clock(), ledger: currentLedger }), tenantId, id, processOwner).changes;
      if (changed !== 1) throw new Error('Production ownership changed before attempt history could be committed.');
    } catch (error) { throw new ProductionPersistenceError(error instanceof Error ? error.message : String(error)); }
  };
  // Preserve the caller's retry policy: engine-knot previously made one attempt;
  // the HTTP route explicitly opts into the existing bounded repair policy.
  const policy = options.repairPolicy ?? { maxAttempts: 1, maxUnknownAttempts: 1, circuitThreshold: Infinity, baseBackoffMs: 0 };
  const journaled = Object.fromEntries(Object.entries(executors).map(([engine, executor]) =>
    [engine, withSelfRepair(executor, ledger, policy, recordAttempt)])) as Record<ProductionEngine, EngineExecutor>;
  try { return await runProductionJob(job, journaled, clock, observer, checkpoint, recordResult, signal); }
  catch (error) {
    job.status = 'RECOVERY_REQUIRED';
    job.recoveryReason = `Execution/checkpoint interrupted: ${error instanceof Error ? error.message : String(error)}. Check saved artifacts before retrying.`;
    // Preserve the previous RUNNING checkpoint if the disk itself is unavailable.
    try { checkpoint(job); } catch { /* the caller still receives the original failure */ }
    throw error;
  }
}

/** Claim exactly once, checkpoint before effects and after results, and never replay
 * an ambiguous running stage. A receipt written by an engine before a crash still
 * requires reconciliation; its absence from this store is not proof of failure. */
export async function runSavedProductionJob(
  tenantId: string, id: string,
  executors: Record<ProductionEngine, EngineExecutor>,
  clock: () => string = () => new Date().toISOString(),
  observer?: ProductionObserver,
  options: RunOptions = {},
): Promise<ProductionJob> {
  const row = db().prepare('SELECT value,owner FROM jobs WHERE tenant=? AND id=?').get(tenantId, id) as Row | undefined;
  if (!row) throw new Error('Saved production not found for this tenant.');
  const job = JSON.parse(row.value) as ProductionJob;
  if (job.status !== 'QUEUED' || row.owner !== null) return view(row);
  // Cancelled before it ever ran: settle CANCELLED without claiming an engine.
  if (hasCancelRequest(tenantId, id)) return settleQueuedCancelled(tenantId, id, row.value, job, clock());
  job.status = 'RUNNING';
  const claimed = db().prepare('UPDATE jobs SET owner=?,value=? WHERE tenant=? AND id=? AND owner IS NULL AND value=?')
    .run(processOwner, JSON.stringify(job), tenantId, id, row.value).changes === 1;
  if (!claimed) return getSavedProductionJob(tenantId, id)!;
  emitWorkflowAlbumChange(tenantId);
  const controller = new AbortController();
  runningControllers.set(controllerKey(tenantId, id), controller);
  // A cancel that raced in between the claim and here: honour it immediately.
  if (hasCancelRequest(tenantId, id)) controller.abort();
  try {
    // Background dispatch yields to the interactive control plane before touching an
    // engine, so a queued build never spins up in tandem with the operator's voice/MCP.
    if (options.yieldToInteractive && !controller.signal.aborted) {
      await waitForInteractiveQuiet({ maxHoldMs: options.interactiveMaxHoldMs, signal: controller.signal });
    }
    return await executeClaimedJob(job, executors, clock, observer, options, controller.signal);
  }
  finally { runningControllers.delete(controllerKey(tenantId, id)); }
}

/** Continue an interrupted production as far as it can go SAFELY. Reconcile every
 * stage from immutable receipts, run only stages that never started, and refuse to
 * touch any stage whose effect this runtime cannot confirm. A started-but-unreceipted
 * stage blocks resume — it is reconciled by hand, never replayed.
 *
 * Ownership is re-claimed atomically against the exact (owner,value) observed. A
 * still-live original owner always checkpoints a stage to RUNNING before executing it,
 * so it either surfaces here as an uncertain stage (blocking resume) or moves the row's
 * value out from under this claim (aborting it). Either way a stage cannot run twice. */
export async function resumeSavedProductionJob(
  tenantId: string, id: string,
  executors: Record<ProductionEngine, EngineExecutor>,
  clock: () => string = () => new Date().toISOString(),
  observer?: ProductionObserver,
  options: RunOptions = {},
): Promise<{ job: ProductionJob; resumedStages: string[]; blocked: { uncertainStageIds: string[]; reason: string } | null } | undefined> {
  const row = db().prepare('SELECT value,owner FROM jobs WHERE tenant=? AND id=?').get(tenantId, id) as Row | undefined;
  if (!row) return undefined;
  const reconciled = JSON.parse(row.value) as ProductionJob;
  // An already-settled production is never re-run; resume is idempotent.
  if (reconciled.status === 'COMPLETE' || reconciled.status === 'PARTIAL' || reconciled.status === 'FAILED') {
    return { job: view(row), resumedStages: [], blocked: null };
  }
  // Operator cancelled: never resume. Settle the unstarted work CANCELLED against the
  // exact observed row — a still-live owner would have moved the value first, so this
  // claim fails and defers to it rather than racing.
  if (hasCancelRequest(tenantId, id)) {
    for (const s of reconciled.stages) if (s.status === 'PENDING') { s.status = 'CANCELLED'; s.reason = 'cancelled by operator before resume'; }
    reconciled.status = 'CANCELLED';
    reconciled.finishedAt = clock();
    const done = transaction(() => {
      const changed = db().prepare('UPDATE jobs SET owner=?,value=? WHERE tenant=? AND id=? AND owner IS ? AND value=?')
        .run(processOwner, JSON.stringify(reconciled), tenantId, id, row.owner, row.value).changes === 1;
      if (changed) {
        db().prepare('INSERT INTO production_history (tenant,job,value) VALUES (?,?,?)').run(tenantId, id,
          JSON.stringify({ kind: 'CANCELLED', requestDigest: requestDigest(reconciled), at: clock(), authority: 'Operator cancellation of an interrupted production; not a permission grant.' }));
        enqueueNotification(reconciled);
      }
      return changed;
    });
    if (done) emitWorkflowAlbumChange(tenantId);
    return { job: done ? reconciled : getSavedProductionJob(tenantId, id)!, resumedStages: [], blocked: null };
  }
  const { issues, resumableStageIds, uncertainStageIds } = await applyStageReceipts(reconciled, loadStageReceipts(tenantId, id));
  if (uncertainStageIds.length) {
    settleReconciledStatus(reconciled, issues);
    const reason = 'A stage started without a confirmed result. Its effect must be reconciled by hand before this production can continue; no engine was restarted.';
    reconciled.recoveryReason = reason;
    return { job: reconciled, resumedStages: [], blocked: { uncertainStageIds, reason } };
  }
  if (!resumableStageIds.length) {
    // Nothing uncertain and nothing left to start: the receipts already settle it.
    settleReconciledStatus(reconciled, issues);
    return { job: reconciled, resumedStages: [], blocked: null };
  }
  // Re-claim against the exact observed row so a live owner cannot be overtaken, and
  // record the continuation before any effect. A crashed owner never touches the row
  // again, so this claim succeeds; a live one would have changed value first.
  reconciled.status = 'RUNNING';
  const nextValue = JSON.stringify(reconciled);
  const claimed = transaction(() => {
    const changed = db().prepare('UPDATE jobs SET owner=?,value=? WHERE tenant=? AND id=? AND owner IS ? AND value=?')
      .run(processOwner, nextValue, tenantId, id, row.owner, row.value).changes === 1;
    if (changed) {
      db().prepare('INSERT INTO production_history (tenant,job,value) VALUES (?,?,?)').run(tenantId, id,
        JSON.stringify({ kind: 'RESUMED', requestDigest: requestDigest(reconciled), resumedStages: resumableStageIds, at: clock(),
          authority: 'Continuation of saved intent; not a new permission grant.' }));
    }
    return changed;
  });
  if (!claimed) {
    const current = getSavedProductionJob(tenantId, id)!;
    return { job: current, resumedStages: [], blocked: { uncertainStageIds: [], reason: 'Another runtime advanced this production before resume could claim it; re-check recovery.' } };
  }
  emitWorkflowAlbumChange(tenantId);
  const controller = new AbortController();
  runningControllers.set(controllerKey(tenantId, id), controller);
  if (hasCancelRequest(tenantId, id)) controller.abort();
  try {
    if (options.yieldToInteractive && !controller.signal.aborted) {
      await waitForInteractiveQuiet({ maxHoldMs: options.interactiveMaxHoldMs, signal: controller.signal });
    }
    const settled = await executeClaimedJob(reconciled, executors, clock, observer, options, controller.signal);
    return { job: settled, resumedStages: resumableStageIds, blocked: null };
  } finally { runningControllers.delete(controllerKey(tenantId, id)); }
}

/** Settle a QUEUED, unclaimed job CANCELLED without running any engine. Guarded on the
 * exact (owner IS NULL, value) observed so a concurrent claim is never clobbered; if the
 * guard fails, a run has taken the job and its aborted signal will cancel it instead. */
function settleQueuedCancelled(tenantId: string, id: string, expectedValue: string, job: ProductionJob, at: string): ProductionJob {
  for (const stage of job.stages) if (stage.status === 'PENDING') { stage.status = 'CANCELLED'; stage.reason = 'cancelled by operator before this production started'; }
  job.status = 'CANCELLED';
  job.finishedAt = at;
  const settled = transaction(() => {
    const changed = db().prepare('UPDATE jobs SET value=? WHERE tenant=? AND id=? AND owner IS NULL AND value=?')
      .run(JSON.stringify(job), tenantId, id, expectedValue).changes === 1;
    if (changed) {
      db().prepare('INSERT INTO production_history (tenant,job,value) VALUES (?,?,?)').run(tenantId, id,
        JSON.stringify({ kind: 'CANCELLED', requestDigest: requestDigest(job), at, authority: 'Operator cancellation of a queued production; not a permission grant.' }));
      enqueueNotification(job);
    }
    return changed;
  });
  if (settled) emitWorkflowAlbumChange(tenantId);
  return settled ? job : getSavedProductionJob(tenantId, id)!;
}

/** Cancel a production. Records durable operator intent (idempotent, survives restart),
 * aborts an in-process run so the spine stops at its next boundary and hands the signal
 * to each executor, and settles a not-yet-started QUEUED job CANCELLED immediately. A job
 * running under another runtime is reached only by the durable request it honours on
 * reconciliation — never by stealing its claim. Terminal jobs are an idempotent no-op. */
export function cancelSavedProductionJob(tenantId: string, id: string, clock: () => string = () => new Date().toISOString()):
  { found: boolean; status: JobStatus | null; job?: ProductionJob } {
  const row = db().prepare('SELECT value,owner FROM jobs WHERE tenant=? AND id=?').get(tenantId, id) as Row | undefined;
  if (!row) return { found: false, status: null };
  const at = clock();
  transaction(() => {
    db().prepare('INSERT OR IGNORE INTO cancel_requests (tenant,id,requested_at) VALUES (?,?,?)').run(tenantId, id, at);
    db().prepare('INSERT INTO production_history (tenant,job,value) VALUES (?,?,?)').run(tenantId, id,
      JSON.stringify({ kind: 'CANCEL_REQUESTED', at, authority: 'Operator cancellation; not a permission grant.' }));
  });
  // Reach a run in THIS process: abort so the spine stops at its next boundary.
  runningControllers.get(controllerKey(tenantId, id))?.abort();
  const job = JSON.parse(row.value) as ProductionJob;
  // Terminal already — nothing to stop.
  if (['COMPLETE', 'PARTIAL', 'FAILED', 'CANCELLED'].includes(job.status)) return { found: true, status: job.status, job: view(row) };
  // Not yet claimed — settle it CANCELLED now (nothing is executing).
  if (job.status === 'QUEUED' && row.owner === null) {
    const cancelled = settleQueuedCancelled(tenantId, id, row.value, job, at);
    return { found: true, status: cancelled.status, job: cancelled };
  }
  // RUNNING: this process was aborted above and will settle CANCELLED asynchronously;
  // a foreign owner honours the durable request when it reconciles.
  const current = view(row);
  return { found: true, status: current.status, job: current };
}
