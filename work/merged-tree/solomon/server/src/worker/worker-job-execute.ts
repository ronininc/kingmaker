// The sovereign worker's POST /v1/jobs/execute, factored out of sovereign-worker-service.ts so the proof mounts
// the exact handler the worker runs (as it already does for /v1/models/acquire and /v1/models/release).
//
// What the handler owns, in order: worker auth, "is this adapter executable here", the tenant the job runs for,
// the signed-model lease the job names, the run directory, the adapter run, and the response envelope. The
// adapter run itself (Titan/Blender/Godot/LTX/WAN processes) is injected by the service as `runAdapter`.
//
// Signed weights are held by the WORKER for the whole adapter run. The lease a job names belongs to the
// coordinator, which releases it when ITS view of the job ends — and that can be before the worker's run ends
// (a dropped connection, the coordinator's HTTP timeout). So before the adapter starts, the handler takes the
// worker's own hold (holdJobModel: an independent cache lease, re-verified against the signed hash) and ends
// it in its own `finally`. The coordinator's release then ends only the coordinator's hold, and no other
// acquisition can evict the weights while this run is using them.
//
// Also here: the worker's job-runtime bound. The coordinator (routes/distribution.ts) sizes its execute
// request's header/body timeouts from WORKER_JOB_MAX_RUNTIME_MS so it never gives up on a job the worker is
// still legitimately running (Node's fetch default of 300 s would, against a 50-minute video pass).
//
// Side-effect free (no listen, no mkdir at import).
import type { Request, Response } from 'express';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { DEFAULT_BACKGROUND_WAIT_MS } from '../runtime/heavy-job-admission.js';
import type { HeldModelLease, WorkerModelAcquisition } from './worker-model-acquisition.js';

/** Kill timeout of one neural video pass (the adapter process) in sovereign-worker-service.ts's runVideo. */
export const WORKER_VIDEO_PASS_TIMEOUT_MS = 50 * 60_000;
/** The bounded correction budget: runVideo runs at most this many passes. */
export const WORKER_VIDEO_MAX_PASSES = 2;
/** video-quality-verifier.ts runs at most three sequential stages (probe output, probe source, then the
 *  parallel scene/temporal/similarity group), each under its 180 s execFile timeout. */
export const WORKER_VIDEO_VERIFY_MAX_MS = 3 * 180_000;
/** video-delivery-upscaler.ts: two encodes (1080p fallback, then 4K), each under its 30-minute timeout. */
export const WORKER_DELIVERY_ENCODES = 2;
export const WORKER_DELIVERY_ENCODE_TIMEOUT_MS = 30 * 60_000;

/**
 * The longest a single /v1/jobs/execute can legitimately run on a worker: the video lane is the longest
 * (Titan/Blender/Godot are bounded at a few minutes). Each pass and each delivery encode is an admitted heavy
 * job that may first wait out the background admission deadline, then runs under its own kill timeout, then
 * is verified. ≈ 256 minutes with today's constants.
 */
export const WORKER_JOB_MAX_RUNTIME_MS =
  WORKER_VIDEO_MAX_PASSES * (DEFAULT_BACKGROUND_WAIT_MS + WORKER_VIDEO_PASS_TIMEOUT_MS + WORKER_VIDEO_VERIFY_MAX_MS)
  + WORKER_DELIVERY_ENCODES * (DEFAULT_BACKGROUND_WAIT_MS + WORKER_DELIVERY_ENCODE_TIMEOUT_MS + WORKER_VIDEO_VERIFY_MAX_MS);

/** What the coordinator waits for an execute's response headers and body: the job bound plus a margin. */
export const WORKER_EXECUTE_HTTP_TIMEOUT_MS = WORKER_JOB_MAX_RUNTIME_MS + 10 * 60_000;

export interface WorkerAdapterRun {
  adapterId: string;
  /** Path-safe tenant segment (the run directory's). */
  tenantId: string;
  payload: Record<string, unknown>;
  runDir: string;
  /** The signed weights this run holds (worker's own hold), or null when the job named no lease. */
  signedModel: HeldModelLease | null;
}

export interface WorkerJobExecuteDeps {
  authorized: (req: Request) => boolean;
  availableAdapters: () => readonly string[];
  models: Pick<WorkerModelAcquisition, 'holdJobModel'>;
  artifactRoot: string;
  nodeId: string;
  runtimeHash: string;
  runAdapter: (run: WorkerAdapterRun) => Promise<Record<string, unknown>>;
}

function safeSegment(value: unknown): string { return String(value ?? 'job').replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 100); }

/** The /v1/jobs/execute handler, shared by the worker service and its proof. */
export function workerJobExecuteHandler(deps: WorkerJobExecuteDeps) {
  return async (req: Request, res: Response): Promise<Response> => {
    if (!deps.authorized(req)) return res.status(401).json({ ok: false, error: 'WORKER_AUTH_REQUIRED' });
    const adapterId = String(req.body?.adapterId ?? '');
    if (!deps.availableAdapters().includes(adapterId)) return res.status(409).json({ ok: false, error: 'ADAPTER_NOT_EXECUTABLE_ON_NODE', adapterId });
    const suppliedTenantId = String(req.body?.tenantId ?? req.body?.payload?.proposal?.task?.tenantId ?? '').trim();
    if (!suppliedTenantId) return res.status(400).json({ ok: false, error: 'TENANT_ID_REQUIRED' });
    const tenantId = safeSegment(suppliedTenantId);
    // A job that acquired signed weights names its lease; an unknown/expired lease, or one acquired for another
    // tenant's job, is refused (never silently run without the weights it was promised). A known lease is
    // turned into the worker's own hold for the whole run.
    const jobModel = await deps.models.holdJobModel(req.body?.modelLeaseId, suppliedTenantId);
    if (!jobModel.ok) return res.status(409).json({ ok: false, error: jobModel.error, ...(jobModel.code ? { code: jobModel.code } : {}), adapterId });
    try {
      const runId = safeSegment(req.body?.runId ?? req.body?.payload?.proposal?.task?.taskId ?? `run-${Date.now()}`);
      const runDir = join(deps.artifactRoot, tenantId, runId, `${adapterId.toLowerCase()}-${Date.now()}`);
      mkdirSync(runDir, { recursive: true });
      const payload = (req.body?.payload ?? {}) as Record<string, unknown>;
      const output = await deps.runAdapter({ adapterId, tenantId, payload, runDir, signedModel: jobModel.lease });
      return res.json({ ...output, workerReceipt: { nodeId: deps.nodeId, runtimeHash: deps.runtimeHash, adapterId, completedAt: new Date().toISOString(), networkUsed: false } });
    } catch (error) {
      return res.status(500).json({ ok: false, error: error instanceof Error ? error.message : 'WORKER_EXECUTION_FAILED', adapterId });
    } finally {
      // The worker's hold ends with the adapter run — never earlier, whatever the coordinator did meanwhile.
      jobModel.release();
    }
  };
}
