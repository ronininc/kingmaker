// Multi-engine PRODUCTION JOBS — Titan + CodeGen + Fabrication sharing one workload.
//
// Doctrine (compaction): a high-quality production is never cut down to fit a
// request timeout. It is ACCEPTED, decomposed across the engines that can each do
// part of it, run in the background for as long as it genuinely takes, and the
// operator is NOTIFIED when it is done. Slow is allowed. Silent failure and
// quietly-degraded output are not.
//
// This module is the orchestration spine only:
//   - it decides WHICH engines a production needs (deterministic, from the request)
//   - it runs their stages with real dependency ordering
//   - it tracks honest per-stage status and surfaces partial results
//   - it notifies exactly once when the job settles
//
// Every engine executor is INJECTED. This module never spawns Blender, ffmpeg, a
// model, or a renderer itself — so the whole pipeline is unit-testable on a small
// machine without touching heavy tooling, and the same code path drives the real
// engines in production.

export type ProductionEngine = 'TITAN' | 'CODEGEN' | 'FABRICATION';

export type StageStatus = 'PENDING' | 'RUNNING' | 'COMPLETE' | 'FAILED' | 'SKIPPED' | 'CANCELLED';

export type JobStatus = 'QUEUED' | 'RUNNING' | 'COMPLETE' | 'PARTIAL' | 'FAILED' | 'RECOVERY_REQUIRED' | 'CANCELLED';

/** Lost execution evidence is uncertainty, not an engine failure to retry. */
export class ProductionPersistenceError extends Error {}

export interface ProductionStage {
  id: string;
  engine: ProductionEngine;
  /** Human-readable work this stage performs. */
  label: string;
  /** Stage ids that MUST complete before this one may start. A failed hard
   *  dependency skips this stage — it would otherwise build on missing input. */
  dependsOn: string[];
  /** Stage ids that IMPROVE this stage but do not block it. If they fail, this
   *  stage still runs and the production degrades gracefully instead of dying.
   *  A website does not need CAD geometry to exist; it is just richer with it. */
  enhancedBy?: string[];
  status: StageStatus;
  startedAt?: string;
  finishedAt?: string;
  /** Artifact path/URL the stage produced, when it produced one. */
  artifact?: string;
  /** Truthful failure reason. Never blank on FAILED. */
  reason?: string;
}

export interface ProductionJob {
  id: string;
  request: string;
  tenantId: string;
  status: JobStatus;
  stages: ProductionStage[];
  createdAt: string;
  finishedAt?: string;
  /** Set once the operator has been told. Prevents duplicate notifications. */
  notifiedAt?: string;
  recoveryReason?: string;
}

export interface StageResult {
  ok: boolean;
  artifact?: string;
  reason?: string;
}

/** An engine executor. Injected so heavy tooling never runs inside a unit test.
 *  The optional `signal` is a cooperative cancellation channel: a long stage
 *  (a render, an export) SHOULD pass it to its child process / fetch and abort —
 *  and kill its child — when it fires. Ignoring it is safe (the spine still stops
 *  launching new stages on cancel); honouring it is what makes a mid-stage stop
 *  bounded and leaves no orphan process behind. */
export type EngineExecutor = (stage: ProductionStage, job: ProductionJob, signal?: AbortSignal) => Promise<StageResult>;

/**
 * Watches a production without participating in it.
 *
 * Deliberately an interface rather than a direct dependency on the feed: this
 * module is the tested spine and must stay runnable with nothing attached. A
 * production on a headless box works exactly as before with no observer.
 */
export interface ProductionObserver {
  jobStarted(job: ProductionJob): void;
  stageStarted(stage: ProductionStage, job: ProductionJob): void;
  stageFinished(stage: ProductionStage, job: ProductionJob): void;
  jobFinished(job: ProductionJob): void;
}

export interface ProductionNotification {
  jobId: string;
  status: JobStatus;
  headline: string;
  /** Per-engine truth so the operator sees what actually landed. */
  produced: Array<{ engine: ProductionEngine; label: string; artifact?: string; status: StageStatus; reason?: string }>;
}

// ── Decomposition ──────────────────────────────────────────────────────────
// Which engines a production needs, decided deterministically from the request.
// A rich "explorable showroom" production genuinely spans all three: CodeGen
// builds the surface, Fabrication supplies real geometry, Titan renders the media.

const WANTS_GEOMETRY = /\b(3d|three[- ]d|model|mesh|stl|geometry|part|enclosure|printable|cad|product\s+model)\b/i;
const WANTS_MEDIA = /\b(video|render|cinematic|showroom|walkthrough|animation|film|footage|trailer|visual|immersive)\b/i;
const WANTS_SURFACE = /\b(site|website|page|storefront|shop|showroom|portal|dashboard|app|landing)\b/i;

export function decomposeProduction(request: string, jobId: string): ProductionStage[] {
  const text = String(request ?? '');
  const stages: ProductionStage[] = [];
  const add = (engine: ProductionEngine, label: string, dependsOn: string[] = [], enhancedBy: string[] = []): string => {
    const id = `${jobId}:${engine.toLowerCase()}:${stages.length + 1}`;
    stages.push({ id, engine, label, dependsOn, enhancedBy, status: 'PENDING' });
    return id;
  };

  const needsGeometry = WANTS_GEOMETRY.test(text);
  const needsMedia = WANTS_MEDIA.test(text);
  const needsSurface = WANTS_SURFACE.test(text);

  // Geometry first — Titan renders what Fabrication produced, so it must exist.
  const geometryId = needsGeometry ? add('FABRICATION', 'Qualify source mesh topology') : null;
  // Geometry ENHANCES the render (Titan films it when present) but does not block
  // it — a cinematic can still be produced without a CAD part.
  const mediaId = needsMedia ? add('TITAN', 'Render the high-quality visual production', [], geometryId ? [geometryId] : []) : null;
  // The surface embeds whatever actually got produced. It is never blocked by the
  // other engines: a storefront must still ship when a render or a part failed.
  if (needsSurface) {
    add('CODEGEN', 'Build the surface that presents the production', [], [geometryId, mediaId].filter((id): id is string => Boolean(id)));
  }

  // A production request that names none of the three still gets ONE honest
  // stage rather than silently producing nothing.
  if (stages.length === 0) add('CODEGEN', 'Build the requested artifact');
  return stages;
}

export function createProductionJob(input: { id: string; request: string; tenantId: string; createdAt: string }): ProductionJob {
  return {
    id: input.id,
    request: input.request,
    tenantId: input.tenantId,
    status: 'QUEUED',
    stages: decomposeProduction(input.request, input.id),
    createdAt: input.createdAt,
  };
}

function readyStages(job: ProductionJob): ProductionStage[] {
  const byId = new Map(job.stages.map((s) => [s.id, s]));
  const settled = (id: string) => {
    const st = byId.get(id)?.status;
    return st === 'COMPLETE' || st === 'FAILED' || st === 'SKIPPED';
  };
  return job.stages.filter((stage) => {
    if (stage.status !== 'PENDING') return false;
    // Hard dependencies must have COMPLETED.
    if (!stage.dependsOn.every((dep) => byId.get(dep)?.status === 'COMPLETE')) return false;
    // Soft enhancers only need to have SETTLED — their failure degrades this
    // stage's inputs, it does not cancel the work.
    return (stage.enhancedBy ?? []).every(settled);
  });
}

function settleStatus(job: ProductionJob): JobStatus {
  const done = job.stages.filter((s) => s.status === 'COMPLETE').length;
  const failed = job.stages.filter((s) => s.status === 'FAILED').length;
  const skipped = job.stages.filter((s) => s.status === 'SKIPPED').length;
  if (done === job.stages.length) return 'COMPLETE';
  if (done === 0) return 'FAILED';
  if (failed > 0 || skipped > 0) return 'PARTIAL';
  return 'RUNNING';
}

/**
 * Run every stage the production needs, honouring dependencies. Stages whose
 * dependencies failed are SKIPPED with a truthful reason rather than run against
 * missing inputs (which would silently produce a degraded artifact and call it done).
 *
 * Returns the settled job. The caller notifies via `buildNotification`.
 */
export async function runProductionJob(
  job: ProductionJob,
  executors: Record<ProductionEngine, EngineExecutor>,
  clock: () => string = () => new Date().toISOString(),
  /**
   * Puts the production on the console.
   *
   * ── THIS IS WHAT WAS MISSING ───────────────────────────────────────────────
   *
   * The engines have supported each other for a long time: Titan films the
   * geometry Fabrication produced, CodeGen embeds whatever the others actually
   * made, and a stage whose dependency failed is SKIPPED rather than built on a
   * phantom. All of that was true and NONE of it was visible, because no engine
   * ever opened a pane. Cooperation you cannot see is indistinguishable from no
   * cooperation — which is exactly what it looked like from the outside.
   *
   * One pane for the job, one child pane per stage. The console already draws
   * children as second screens off the first, so the dependency structure
   * renders as the shape it actually is.
   */
  observe?: ProductionObserver,
  /** Durable checkpoints are part of execution and must succeed before an engine starts.
   * Unlike the optional observer, storage errors must stop further work. */
  checkpoint?: (job: ProductionJob) => void,
  /** Commit the engine's result independently before mutating its job checkpoint. */
  recordResult?: (stage: ProductionStage, result: StageResult, job: ProductionJob) => Promise<void>,
  /**
   * Cooperative cancellation. When it fires the spine stops launching new stages
   * at the next boundary (a BOUNDED stop, regardless of what any engine does), marks
   * every stage that had not started CANCELLED (never SKIPPED, never a phantom
   * COMPLETE), and settles the job CANCELLED — completed stages keep their real
   * artifacts. The signal is also handed to each executor so a long render/export
   * can abort in-flight and kill its child; an executor that ignores it simply runs
   * to its own next boundary. A stage that genuinely COMPLETED before cancel is never
   * rewritten — cancellation never fabricates or discards a confirmed effect.
   */
  signal?: AbortSignal,
): Promise<ProductionJob> {
  const cancelled = (): boolean => signal?.aborted === true;
  // THE SPINE DOES NOT TRUST THE OBSERVER.
  //
  // Every notification is wrapped. An observer exists to WATCH the production;
  // if it throws — a broken feed, a full disk, a renderer that vanished — the
  // production must carry on regardless. The unwrapped version of this took a
  // three-engine job down because its progress reporting failed, which is a
  // strictly worse outcome than having no progress reporting at all.
  const notify = (fn: () => void): void => {
    try { fn(); } catch { /* a view of the work is never a participant in it */ }
  };

  // Cancelled while still QUEUED — nothing ran, so there is nothing to stop and no
  // effect to reconcile. Mark the unstarted work CANCELLED and settle immediately.
  if (cancelled()) {
    for (const stage of job.stages) {
      if (stage.status === 'PENDING') { stage.status = 'CANCELLED'; stage.reason = 'cancelled by operator before this production started'; }
    }
    job.status = 'CANCELLED';
    job.finishedAt = clock();
    checkpoint?.(job);
    notify(() => observe?.jobFinished(job));
    return job;
  }

  job.status = 'RUNNING';
  checkpoint?.(job);
  notify(() => observe?.jobStarted(job));

  // Loop until nothing can progress. Each pass runs all currently-ready stages
  // concurrently — independent engines genuinely share the workload.
  for (;;) {
    // BOUNDED STOP: on cancel, launch no further stages. Whatever is already in
    // flight this pass finishes (or aborts, if its executor honours the signal);
    // no new work starts regardless of what any engine does.
    if (cancelled()) break;
    const ready = readyStages(job);
    if (ready.length === 0) break;
    await Promise.all(ready.map(async (stage) => {
      // A cancel between passes can land before this stage is picked up — do not
      // start it; it stays PENDING and is marked CANCELLED below.
      if (cancelled()) return;
      stage.status = 'RUNNING';
      stage.startedAt = clock();
      checkpoint?.(job);
      notify(() => observe?.stageStarted(stage, job));
      let result: StageResult;
      try {
        result = await executors[stage.engine](stage, job, signal);
      } catch (error) {
        if (error instanceof ProductionPersistenceError) throw error;
        result = { ok: false, reason: error instanceof Error ? error.message : 'engine threw' };
      }
      // Storage failure is outside the engine catch: it is an uncertain result,
      // not evidence that the engine failed or permission to repeat the effect.
      await recordResult?.(stage, result, job);
      stage.finishedAt = clock();
      if (result?.ok) {
        // A stage that genuinely completed keeps its real artifact even under a
        // cancel — a confirmed effect is never discarded or rewritten.
        stage.status = 'COMPLETE';
        stage.artifact = result.artifact;
      } else if (cancelled()) {
        // Running when cancel fired and did not complete: this is a cancellation,
        // not an engine failure — and never a false completion.
        stage.status = 'CANCELLED';
        delete stage.artifact;
        stage.reason = result?.reason?.trim() || 'cancelled by operator during this stage';
      } else {
        stage.status = 'FAILED';
        stage.reason = result?.reason?.trim() || 'engine reported failure without a reason';
      }
      checkpoint?.(job);
      notify(() => observe?.stageFinished(stage, job));
    }));
  }

  // Settle anything still PENDING. Under cancel it was never started → CANCELLED;
  // otherwise it is blocked by a failed dependency → SKIPPED with a truthful reason.
  const byId = new Map(job.stages.map((s) => [s.id, s]));
  for (const stage of job.stages) {
    if (stage.status !== 'PENDING') continue;
    if (cancelled()) {
      stage.status = 'CANCELLED';
      stage.reason = 'cancelled by operator before this stage started';
      continue;
    }
    const blocker = stage.dependsOn.map((id) => byId.get(id)).find((dep) => dep && dep.status !== 'COMPLETE');
    stage.status = 'SKIPPED';
    stage.reason = blocker
      ? `skipped: depends on "${blocker.label}" which did not complete`
      : 'skipped: dependency unresolved';
  }

  // A cancelled job is CANCELLED even if some stages completed first — the operator
  // stopped it; completed artifacts are retained and reported, nothing reads as done.
  job.status = cancelled() ? 'CANCELLED' : settleStatus(job);
  job.finishedAt = clock();
  checkpoint?.(job);
  notify(() => observe?.jobFinished(job));
  return job;
}

/**
 * The completion notification. States exactly what landed and what did not — a
 * PARTIAL production never reads as a success.
 */
export function buildNotification(job: ProductionJob): ProductionNotification {
  const produced = job.stages.map((s) => ({ engine: s.engine, label: s.label, artifact: s.artifact, status: s.status, reason: s.reason }));
  const engines = [...new Set(job.stages.map((s) => s.engine))].join(' + ');
  const doneCount = job.stages.filter((s) => s.status === 'COMPLETE').length;
  const headline = job.status === 'COMPLETE'
    ? `Production ready — ${engines} finished all ${job.stages.length} stage(s).`
    : job.status === 'PARTIAL'
      ? `Production partially ready — ${doneCount}/${job.stages.length} stage(s) completed. The rest did not, and are listed with reasons.`
      : job.status === 'RECOVERY_REQUIRED'
        ? `Production needs reconciliation — saved results are retained. Check unfinished stages before retrying; their effects are not yet confirmed by this runtime.`
        : job.status === 'CANCELLED'
          ? `Production cancelled — ${doneCount}/${job.stages.length} stage(s) completed before cancel and are retained; nothing further ran.`
          : job.status === 'QUEUED' || job.status === 'RUNNING'
            ? `Production ${job.status.toLowerCase()} — ${doneCount}/${job.stages.length} stage(s) completed.`
            : `Production failed — no stage completed. Nothing was produced.`;
  return { jobId: job.id, status: job.status, headline, produced };
}
