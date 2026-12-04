import { Router, type Request, type Response } from 'express';
import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { Readable } from 'node:stream';
import {
  createClientSafeBackup,
  exportDiagnosticsBundle,
  getGlobalVersionStatus,
  installOrAttachNodeForClient,
  listBackupSummaries,
  listClientConfigurations,
  listDistributionPackages,
  listDistributionValidationHistory,
  listLocalUsage,
  listRegisteredInstances,
  recordLocalUsage,
  registerLocalInstance,
  restoreClientSafeBackup,
  upsertClientConfiguration,
  validateDeployment,
} from '../runtime/distribution-layer.js';
import { getAuthenticatedSession } from '../runtime/account-auth.js';
import { normalizeDeterministicError } from '../utils/deterministic-errors.js';
import { normalizeTenantId } from '../runtime/tenant-context.js';
import {
  approveRecoveryObjectives,
  getRecoveryQualificationStatus,
  revokeRecoveryObjectives,
  runRecoveryQualificationDrill,
  type RecoveryEnvironment,
} from '../runtime/operational-recovery.js';
import {
  getSolomonEngineCatalog,
  getLocalSolomonEngineInstallation,
  getLocalAvailableEngineIds,
  resolveSolomonEngineInstallation,
  type SolomonInstallProfile,
  type SolomonPlatform,
} from '../runtime/engine-installation.js';
import { drainWorkerResponse } from '../runtime/worker-signal-connector.js';
import { getDefaultModelCatalog, type SignedModelCatalogEntry } from '../runtime/artifact-store/index.js';
import { logger } from '../utils/logging.js';
import { readCappedWorkerJson } from '../runtime/worker-transport.js';
import { WORKER_EXECUTE_HTTP_TIMEOUT_MS } from '../worker/worker-job-execute.js';
import {
  executeDistributedJob,
  heartbeatDistributedWorker,
  listDistributedJobs,
  listDistributedWorkers,
  registerDistributedWorker,
  recoverDistributedWorkers,
  scheduleDistributedJob,
  type DistributedJobRequest,
} from '../runtime/distributed-worker-runtime.js';
import {
  resolveCapabilityRoute,
  TIER_WEIGHT_BUDGET,
  type CapabilityRequest,
  type DeviceTier,
} from '../runtime/device-tier-capability-router.js';

export const distributionRouter = Router();

distributionRouter.get('/workers', (_req: Request, res: Response) => {
  try { return res.json({ ok: true, data: listDistributedWorkers() }); }
  catch (error) { const normalized = normalizeDeterministicError(error); return res.status(normalized.httpStatus).json({ ok: false, error: normalized.code, message: normalized.message }); }
});

distributionRouter.post('/workers/register', (req: Request, res: Response) => {
  try { return res.json({ ok: true, data: registerDistributedWorker(req.body) }); }
  catch (error) { const normalized = normalizeDeterministicError(error); return res.status(normalized.httpStatus).json({ ok: false, error: normalized.code, message: normalized.message }); }
});

distributionRouter.post('/workers/heartbeat', (req: Request, res: Response) => {
  try { return res.json({ ok: true, data: heartbeatDistributedWorker(req.body) }); }
  catch (error) { const normalized = normalizeDeterministicError(error); return res.status(normalized.httpStatus).json({ ok: false, error: normalized.code, message: normalized.message }); }
});

distributionRouter.post('/workers/recover', (_req: Request, res: Response) => {
  try { return res.json({ ok: true, data: recoverDistributedWorkers() }); }
  catch (error) { const normalized = normalizeDeterministicError(error); return res.status(normalized.httpStatus).json({ ok: false, error: normalized.code, message: normalized.message }); }
});

distributionRouter.post('/workers/schedule', (req: Request, res: Response) => {
  try { return res.json({ ok: true, data: scheduleDistributedJob(req.body as DistributedJobRequest) }); }
  catch (error) { const normalized = normalizeDeterministicError(error); return res.status(normalized.httpStatus).json({ ok: false, error: normalized.code, message: normalized.message }); }
});

/**
 * Model acquisition through the worker's BoundedWorkerCache. The coordinator resolves `model` in its SIGNED
 * model catalog (<dataRoot>/artifact-store/model-catalog.json, verified with the operator's sealed signing
 * key) and hands the signed entry to the worker, whose /v1/models/acquire runs asDistributedAcquireModel()
 * on its bounded cache against that signed content hash (worker-model-acquisition.ts). A tampered entry
 * fails HERE (MODEL_CATALOG_SIGNATURE_INVALID) before anything is sent. A model with no entry keeps the
 * legacy unsigned worker path unless SOLOMON_REQUIRE_SIGNED_MODEL_CATALOG=1, which refuses it.
 */
export function resolveSignedModelEntry(model: string): SignedModelCatalogEntry | null {
  const signed = getDefaultModelCatalog().lookup(model);
  if (!signed && process.env.SOLOMON_REQUIRE_SIGNED_MODEL_CATALOG === '1') {
    throw new Error(`MODEL_NOT_IN_SIGNED_CATALOG:${model}`);
  }
  return signed;
}

interface HeldWorkerModelLease { endpoint: string; nodeId: string; model: string; leaseId: string }

/** End a job's hold on signed weights on the worker (best-effort: an unreleased lease expires on the worker). */
async function releaseWorkerModelLease(lease: HeldWorkerModelLease, tenantId: string): Promise<void> {
  let released: boolean | null = null;
  try {
    const response = await fetch(`${lease.endpoint}/v1/models/release`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ leaseId: lease.leaseId }) });
    const body = await readCappedWorkerJson(response) as Record<string, unknown> | null;
    released = response.ok ? body?.released === true : null;
  } catch {
    released = null;
  }
  logger.audit('distribution', 'Worker model lease released', { tenantId, nodeId: lease.nodeId, model: lease.model, leaseId: lease.leaseId, released });
}

/**
 * How long the coordinator waits on a worker execute. Node's global fetch gives up after 300 s without response
 * headers — far shorter than a worker video job (a 50-minute pass, up to two, plus delivery) — and a coordinator
 * that gave up early FAILED the job and released its model lease while the worker was still running it. The
 * default is the worker's own job bound plus a margin (WORKER_EXECUTE_HTTP_TIMEOUT_MS);
 * SOLOMON_WORKER_EXECUTE_TIMEOUT_MS overrides it for an operator running longer adapters. (The worker also holds
 * signed weights for the whole run on its own — worker-job-execute.ts — so even an early give-up can no longer
 * pull weights from under a job.)
 */
export function workerExecuteTimeoutMs(): number {
  const override = Number(process.env.SOLOMON_WORKER_EXECUTE_TIMEOUT_MS);
  return Number.isFinite(override) && override > 0 ? Math.floor(override) : WORKER_EXECUTE_HTTP_TIMEOUT_MS;
}

const NULL_BODY_STATUSES = new Set([101, 204, 205, 304]);

/**
 * POST a job to a worker's /v1/jobs/execute over node:http(s), which (unlike the global fetch) lets the wait be
 * sized: the socket may sit idle — the worker running the job before it sends headers, or pausing mid-body —
 * for up to workerExecuteTimeoutMs(), then the request fails with WORKER_EXECUTE_TIMEOUT. The response comes
 * back as a standard Response so it is read through the same size-capped reader as every worker seam.
 */
function postWorkerExecute(url: string, payload: unknown): Promise<globalThis.Response> {
  const body = JSON.stringify(payload);
  const timeoutMs = workerExecuteTimeoutMs();
  return new Promise((resolve, reject) => {
    const target = new URL(url);
    const send = target.protocol === 'https:' ? httpsRequest : httpRequest;
    const req = send(target, { method: 'POST', headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body) } }, (res) => {
      try {
        const headers = new Headers();
        for (const [name, value] of Object.entries(res.headers)) if (value !== undefined) headers.set(name, Array.isArray(value) ? value.join(', ') : String(value));
        const status = res.statusCode ?? 502;
        if (NULL_BODY_STATUSES.has(status)) { res.resume(); resolve(new globalThis.Response(null, { status, headers })); return; }
        resolve(new globalThis.Response(Readable.toWeb(res) as unknown as ReadableStream<Uint8Array>, { status, headers }));
      } catch (error) {
        res.destroy();
        reject(error);
      }
    });
    req.setTimeout(timeoutMs, () => req.destroy(new Error(`WORKER_EXECUTE_TIMEOUT:${timeoutMs}ms`)));
    req.on('error', reject);
    req.end(body);
  });
}

distributionRouter.post('/workers/execute', async (req: Request, res: Response) => {
  try {
    const request = req.body as DistributedJobRequest;
    // A signed acquisition holds the weights on the worker for THIS job only: the lease it returns rides on
    // every execute attempt and is released when the coordinator's view of the job ends (success, failure or
    // refusal). That ends only the coordinator's hold: the worker holds the weights itself for as long as its
    // adapter run lasts (worker-job-execute.ts), so an execute this side gave up on keeps its weights.
    const held: { lease: HeldWorkerModelLease | null } = { lease: null };
    let data: Awaited<ReturnType<typeof executeDistributedJob>>;
    try {
      data = await executeDistributedJob(request, {
        // A signed model is re-verified and leased for every job, even when the worker reports it cached.
        mustAcquireModel: (model) => resolveSignedModelEntry(model) !== null,
        acquireModel: async (worker, model) => {
          const catalogEntry = resolveSignedModelEntry(model);
          const response = await fetch(`${worker.endpoint}/v1/models/acquire`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ model, tenantId: request.tenantId, ...(catalogEntry ? { catalogEntry, holdForJob: true } : {}) }) });
          // Agnostic connector: drain any sanitized worker signals off the response, then fail closed.
          const body = drainWorkerResponse(await readCappedWorkerJson(response), { source: 'worker-acquire', nodeId: worker.nodeId }) as Record<string, unknown> | null;
          if (!response.ok) throw new Error(`WORKER_MODEL_ACQUISITION_HTTP_${response.status}${body?.code ? `:${String(body.code)}` : ''}`);
          if (catalogEntry) {
            // A signed entry must come back as a verified bounded-cache acquisition of exactly that hash.
            if (body?.via !== 'bounded-worker-cache' || body?.contentHash !== catalogEntry.entry.contentHash) {
              throw new Error('WORKER_MODEL_ACQUISITION_UNVERIFIED');
            }
            if (typeof body.leaseId === 'string' && body.leaseId) held.lease = { endpoint: worker.endpoint, nodeId: worker.nodeId, model, leaseId: body.leaseId };
            // Verified + cached is not the same as runnable: no adapter on the worker reads the signed cache
            // path for this model, so the job is refused rather than quietly run on unsigned weights.
            if (body.ready !== true) throw new Error(`WORKER_MODEL_NOT_ADAPTER_READY:${model}${body.notReadyReason ? `:${String(body.notReadyReason)}` : ''}`);
            if (!held.lease) throw new Error('WORKER_MODEL_LEASE_MISSING');
          }
          logger.audit('distribution', 'Worker model acquisition', { tenantId: request.tenantId, nodeId: worker.nodeId, model, via: body?.via ?? null, signedCatalog: Boolean(catalogEntry), contentHash: catalogEntry?.entry.contentHash ?? null, leaseId: held.lease?.leaseId ?? null });
        },
        execute: async (worker, adapterId, payload) => {
          // The wait is sized to the worker's job bound (workerExecuteTimeoutMs), not the global fetch's 300 s.
          const response = await postWorkerExecute(`${worker.endpoint}/v1/jobs/execute`, { adapterId, tenantId: request.tenantId, payload, ...(held.lease ? { modelLeaseId: held.lease.leaseId } : {}) });
          const body = await readCappedWorkerJson(response);
          // Carry the structured body on failure so the coordinator drains any sanitized signals off
          // a FAILED execute response (agnostic connector: signals ride success OR failure).
          if (!response.ok) { const err = new Error(`WORKER_EXECUTION_HTTP_${response.status}`) as Error & { body?: unknown }; err.body = body; throw err; }
          return body;
        },
      });
    } finally {
      if (held.lease) await releaseWorkerModelLease(held.lease, String(request?.tenantId ?? ''));
    }
    return res.status(data.state === 'COMPLETED' ? 200 : 502).json({ ok: data.state === 'COMPLETED', data });
  } catch (error) { const normalized = normalizeDeterministicError(error); return res.status(normalized.httpStatus).json({ ok: false, error: normalized.code, message: normalized.message }); }
});

// Device-tier capability route PLANNING — does this capability fit THIS device? LOCAL, DEGRADE to a lighter
// variant that fits, or BLOCKED (never run over-budget). Read-only: it runs nothing. Device-keyed — there is
// no peer offload (the compute mesh and /workers/dispatch-compute were removed, 2026-09-25).
distributionRouter.post('/workers/capability-route', (req: Request, res: Response) => {
  try {
    const body = (req.body ?? {}) as { request?: Partial<CapabilityRequest>; tier?: string };
    const capabilityId = typeof body.request?.capabilityId === 'string' ? body.request.capabilityId.trim() : '';
    const weight = body.request?.weight;
    if (!capabilityId || typeof weight !== 'number' || !Number.isFinite(weight) || weight < 0) {
      return res.status(400).json({ ok: false, error: 'INVALID_CAPABILITY_REQUEST', message: 'request {capabilityId, weight>=0} is required.' });
    }
    const tier = typeof body.tier === 'string' ? body.tier.trim().toUpperCase() : '';
    if (!(tier in TIER_WEIGHT_BUDGET)) {
      return res.status(400).json({ ok: false, error: 'INVALID_DEVICE_TIER', message: `tier must be one of ${Object.keys(TIER_WEIGHT_BUDGET).join(', ')}.` });
    }
    const request: CapabilityRequest = { capabilityId, weight };
    if (typeof body.request?.degradedWeight === 'number' && Number.isFinite(body.request.degradedWeight)) {
      request.degradedWeight = body.request.degradedWeight;
    }
    const decision = resolveCapabilityRoute(request, tier as DeviceTier);
    return res.json({ ok: true, data: decision });
  } catch (error) {
    const normalized = normalizeDeterministicError(error);
    return res.status(normalized.httpStatus).json({ ok: false, error: normalized.code, message: normalized.message });
  }
});

distributionRouter.get('/workers/jobs/:tenantId', (req: Request, res: Response) => {
  try { return res.json({ ok: true, data: listDistributedJobs(normalizeTenantId(req.params.tenantId)) }); }
  catch (error) { const normalized = normalizeDeterministicError(error); return res.status(normalized.httpStatus).json({ ok: false, error: normalized.code, message: normalized.message }); }
});

distributionRouter.get('/engine-catalog', (_req: Request, res: Response) => {
  try {
    return res.json({ ok: true, data: getSolomonEngineCatalog() });
  } catch (error) {
    const normalized = normalizeDeterministicError(error);
    return res.status(normalized.httpStatus).json({ ok: false, error: normalized.code, message: normalized.message });
  }
});

distributionRouter.get('/engine-installation/status', (_req: Request, res: Response) => {
  try {
    return res.json({ ok: true, data: getLocalSolomonEngineInstallation() });
  } catch (error) {
    const normalized = normalizeDeterministicError(error);
    return res.status(normalized.httpStatus).json({ ok: false, error: normalized.code, message: normalized.message });
  }
});

distributionRouter.post('/engine-installation/plan', (req: Request, res: Response) => {
  try {
    const body = (req.body ?? {}) as {
      profile?: SolomonInstallProfile;
      selectedEngineIds?: string[];
      device?: {
        platform?: SolomonPlatform;
        architecture?: string;
        memoryGb?: number;
        gpuAvailable?: boolean | null;
      };
    };
    return res.json({
      ok: true,
      data: resolveSolomonEngineInstallation({
        profile: body.profile,
        selectedEngineIds: Array.isArray(body.selectedEngineIds)
          ? body.selectedEngineIds.filter((id): id is string => typeof id === 'string')
          : undefined,
        device: body.device,
        availableEngineIds: getLocalAvailableEngineIds(),
      }),
    });
  } catch (error) {
    const normalized = normalizeDeterministicError(error);
    return res.status(normalized.httpStatus).json({ ok: false, error: normalized.code, message: normalized.message });
  }
});

distributionRouter.get('/packages', (_req: Request, res: Response) => {
  try {
    return res.json({ ok: true, data: listDistributionPackages() });
  } catch (error) {
    const normalized = normalizeDeterministicError(error);
    return res.status(normalized.httpStatus).json({ ok: false, error: normalized.code, message: normalized.message });
  }
});

distributionRouter.get('/versions', (_req: Request, res: Response) => {
  try {
    return res.json({ ok: true, data: getGlobalVersionStatus() });
  } catch (error) {
    const normalized = normalizeDeterministicError(error);
    return res.status(normalized.httpStatus).json({ ok: false, error: normalized.code, message: normalized.message });
  }
});

distributionRouter.get('/client-configs', (_req: Request, res: Response) => {
  try {
    return res.json({ ok: true, data: listClientConfigurations() });
  } catch (error) {
    const normalized = normalizeDeterministicError(error);
    return res.status(normalized.httpStatus).json({ ok: false, error: normalized.code, message: normalized.message });
  }
});

distributionRouter.post('/client-configs', (req: Request, res: Response) => {
  try {
    const body = (req.body ?? {}) as {
      clientId?: string;
      displayName?: string;
      tenantId?: string;
      integrations?: Record<string, unknown>;
      settings?: Record<string, unknown>;
      attachedNodeIds?: string[];
    };
    if (!body.clientId?.trim() || !body.displayName?.trim() || !body.tenantId?.trim()) {
      return res.status(400).json({ ok: false, error: 'INVALID_CLIENT_CONFIG', message: 'clientId, displayName, and tenantId are required.' });
    }
    return res.json({
      ok: true,
      data: upsertClientConfiguration({
        clientId: body.clientId.trim(),
        displayName: body.displayName.trim(),
        tenantId: body.tenantId.trim(),
        integrations: body.integrations,
        settings: body.settings,
        attachedNodeIds: body.attachedNodeIds,
      }),
    });
  } catch (error) {
    const normalized = normalizeDeterministicError(error);
    return res.status(normalized.httpStatus).json({ ok: false, error: normalized.code, message: normalized.message });
  }
});

distributionRouter.get('/instances', (_req: Request, res: Response) => {
  try {
    return res.json({ ok: true, data: listRegisteredInstances() });
  } catch (error) {
    const normalized = normalizeDeterministicError(error);
    return res.status(normalized.httpStatus).json({ ok: false, error: normalized.code, message: normalized.message });
  }
});

distributionRouter.post('/instances/register', async (req: Request, res: Response) => {
  try {
    const clientId = typeof req.body?.clientId === 'string' && req.body.clientId.trim().length > 0 ? req.body.clientId.trim() : 'primary-client';
    return res.json({ ok: true, data: await registerLocalInstance(clientId) });
  } catch (error) {
    const normalized = normalizeDeterministicError(error);
    return res.status(normalized.httpStatus).json({ ok: false, error: normalized.code, message: normalized.message });
  }
});

distributionRouter.post('/diagnostics/export', async (_req: Request, res: Response) => {
  try {
    const session = getAuthenticatedSession(res);
    const clientId = typeof _req.body?.clientId === 'string' && _req.body.clientId.trim().length > 0 ? _req.body.clientId.trim() : session.account.defaultTenantId;
    return res.json({ ok: true, data: await exportDiagnosticsBundle({ clientId, requestedBy: session.account.id }) });
  } catch (error) {
    const normalized = normalizeDeterministicError(error);
    return res.status(normalized.httpStatus).json({ ok: false, error: normalized.code, message: normalized.message });
  }
});

distributionRouter.get('/backups', (_req: Request, res: Response) => {
  try {
    return res.json({ ok: true, data: listBackupSummaries() });
  } catch (error) {
    const normalized = normalizeDeterministicError(error);
    return res.status(normalized.httpStatus).json({ ok: false, error: normalized.code, message: normalized.message });
  }
});

distributionRouter.post('/backup', (req: Request, res: Response) => {
  try {
    const clientId = typeof req.body?.clientId === 'string' && req.body.clientId.trim().length > 0 ? req.body.clientId.trim() : 'primary-client';
    const backupType = req.body?.backupType === 'MIGRATION' ? 'MIGRATION' : 'FULL_SYSTEM';
    return res.json({ ok: true, data: createClientSafeBackup({ clientId, backupType }) });
  } catch (error) {
    const normalized = normalizeDeterministicError(error);
    return res.status(normalized.httpStatus).json({ ok: false, error: normalized.code, message: normalized.message });
  }
});

distributionRouter.post('/restore/:backupId', (req: Request, res: Response) => {
  try {
    return res.json({
      ok: true,
      data: restoreClientSafeBackup({
        backupId: req.params.backupId,
        restoreTargetName: typeof req.body?.restoreTargetName === 'string' ? req.body.restoreTargetName : undefined,
      }),
    });
  } catch (error) {
    const normalized = normalizeDeterministicError(error);
    return res.status(normalized.httpStatus).json({ ok: false, error: normalized.code, message: normalized.message });
  }
});

distributionRouter.post('/recovery/objectives', (req: Request, res: Response) => {
  try {
    const session = getAuthenticatedSession(res);
    return res.json({
      ok: true,
      data: approveRecoveryObjectives({
        tenantId: normalizeTenantId(req.body?.tenantId ?? session.account.defaultTenantId),
        clientId: String(req.body?.clientId ?? ''),
        environment: String(req.body?.environment ?? '') as RecoveryEnvironment,
        rpoSeconds: Number(req.body?.rpoSeconds),
        rtoSeconds: Number(req.body?.rtoSeconds),
        approvedBy: session.account.id,
        authorityRole: session.account.role,
        rationale: String(req.body?.rationale ?? ''),
        expiresAt: String(req.body?.expiresAt ?? ''),
      }),
    });
  } catch (error) {
    const normalized = normalizeDeterministicError(error);
    return res.status(normalized.httpStatus).json({ ok: false, error: normalized.code, message: normalized.message });
  }
});

distributionRouter.post('/recovery/objectives/:policyId/revoke', (req: Request, res: Response) => {
  try {
    const session = getAuthenticatedSession(res);
    return res.json({
      ok: true,
      data: revokeRecoveryObjectives({
        policyId: req.params.policyId,
        tenantId: normalizeTenantId(req.body?.tenantId ?? session.account.defaultTenantId),
        revokedBy: session.account.id,
        authorityRole: session.account.role,
        rationale: String(req.body?.rationale ?? ''),
      }),
    });
  } catch (error) {
    const normalized = normalizeDeterministicError(error);
    return res.status(normalized.httpStatus).json({ ok: false, error: normalized.code, message: normalized.message });
  }
});

distributionRouter.post('/recovery/drills', (req: Request, res: Response) => {
  try {
    const session = getAuthenticatedSession(res);
    return res.json({
      ok: true,
      data: runRecoveryQualificationDrill({
        tenantId: normalizeTenantId(req.body?.tenantId ?? session.account.defaultTenantId),
        clientId: String(req.body?.clientId ?? ''),
        environment: String(req.body?.environment ?? '') as RecoveryEnvironment,
        backupId: String(req.body?.backupId ?? ''),
        requestedBy: session.account.id,
        authorityRole: session.account.role,
      }),
    });
  } catch (error) {
    const normalized = normalizeDeterministicError(error);
    return res.status(normalized.httpStatus).json({ ok: false, error: normalized.code, message: normalized.message });
  }
});

distributionRouter.get('/recovery/status', (req: Request, res: Response) => {
  try {
    const session = getAuthenticatedSession(res);
    return res.json({
      ok: true,
      data: getRecoveryQualificationStatus({
        tenantId: normalizeTenantId(req.query.tenantId ?? session.account.defaultTenantId),
        clientId: String(req.query.clientId ?? ''),
        environment: String(req.query.environment ?? '') as RecoveryEnvironment,
      }),
    });
  } catch (error) {
    const normalized = normalizeDeterministicError(error);
    return res.status(normalized.httpStatus).json({ ok: false, error: normalized.code, message: normalized.message });
  }
});

distributionRouter.post('/validate', async (req: Request, res: Response) => {
  try {
    const scope = typeof req.body?.scope === 'string' && req.body.scope.trim().length > 0 ? req.body.scope.trim() : 'local-runtime';
    const scopeKey = typeof req.body?.scopeKey === 'string' && req.body.scopeKey.trim().length > 0 ? req.body.scopeKey.trim() : 'current';
    return res.json({ ok: true, data: await validateDeployment(scope, scopeKey) });
  } catch (error) {
    const normalized = normalizeDeterministicError(error);
    return res.status(normalized.httpStatus).json({ ok: false, error: normalized.code, message: normalized.message });
  }
});

distributionRouter.get('/validation-history', (_req: Request, res: Response) => {
  try {
    return res.json({ ok: true, data: listDistributionValidationHistory() });
  } catch (error) {
    const normalized = normalizeDeterministicError(error);
    return res.status(normalized.httpStatus).json({ ok: false, error: normalized.code, message: normalized.message });
  }
});

distributionRouter.post('/usage', (req: Request, res: Response) => {
  try {
    const body = (req.body ?? {}) as {
      tenantId?: string;
      clientId?: string;
      featureKey?: string;
      eventType?: string;
      outcome?: 'SUCCESS' | 'BLOCKED' | 'ERROR';
      payload?: Record<string, unknown>;
    };
    if (!body.featureKey?.trim() || !body.eventType?.trim() || !body.outcome) {
      return res.status(400).json({ ok: false, error: 'INVALID_USAGE_EVENT', message: 'featureKey, eventType, and outcome are required.' });
    }
    return res.json({
      ok: true,
      data: recordLocalUsage({
        tenantId: normalizeTenantId(body.tenantId),
        clientId: body.clientId?.trim() || 'primary-client',
        featureKey: body.featureKey.trim(),
        eventType: body.eventType.trim(),
        outcome: body.outcome,
        payload: body.payload,
      }),
    });
  } catch (error) {
    const normalized = normalizeDeterministicError(error);
    return res.status(normalized.httpStatus).json({ ok: false, error: normalized.code, message: normalized.message });
  }
});

distributionRouter.get('/usage', (_req: Request, res: Response) => {
  try {
    return res.json({ ok: true, data: listLocalUsage() });
  } catch (error) {
    const normalized = normalizeDeterministicError(error);
    return res.status(normalized.httpStatus).json({ ok: false, error: normalized.code, message: normalized.message });
  }
});

distributionRouter.post('/node/attach', async (req: Request, res: Response) => {
  try {
    const session = getAuthenticatedSession(res);
    const body = (req.body ?? {}) as { clientId?: string; tenantId?: string; manifestPath?: string; downloadUrl?: string };
    if (!body.clientId?.trim()) {
      return res.status(400).json({ ok: false, error: 'INVALID_CLIENT_ID', message: 'clientId is required.' });
    }
    return res.json({
      ok: true,
      data: await installOrAttachNodeForClient({
        clientId: body.clientId.trim(),
        tenantId: body.tenantId?.trim() || session.account.defaultTenantId,
        userId: session.account.id,
        role: session.account.role,
        manifestPath: body.manifestPath,
        downloadUrl: body.downloadUrl,
      }),
    });
  } catch (error) {
    const normalized = normalizeDeterministicError(error);
    return res.status(normalized.httpStatus).json({ ok: false, error: normalized.code, message: normalized.message });
  }
});
