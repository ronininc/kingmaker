// The sovereign worker's model acquisition, routed through the BoundedWorkerCache.
//
// POST /v1/models/acquire used to run the acquirer command and trust whatever it wrote. Now:
//   * A model with a SIGNED catalog entry — handed over by the coordinator (routes/distribution.ts sends
//     the entry from its own signed catalog) or present in this worker's local catalog — is acquired with
//     asDistributedAcquireModel() on this worker's BoundedWorkerCache: byte budget, LRU that never evicts
//     leased (in-use) or operator-pinned weights, and a sha256 check against the SIGNED content hash before
//     anything is admitted. The acquisition hook is governed: it only fetches a hash a verified entry
//     authorized, and only from the operator-owned artifact store on this device (manifest-verified,
//     decrypting when held).
//   * The per-model capacity gate (memory + free disk, worker-model-capacity.ts) runs FIRST, exactly as on
//     the legacy path: a node that cannot run the model never downloads its weights.
//   * The entry's signature must verify under a signer THIS worker trusts (its own keyfile key or a PEM the
//     operator exported with GET /api/artifact-store/signer and listed in SOLOMON_WORKER_TRUSTED_SIGNERS_FILE)
//     — a key carried by the entry is never used. An entry that fails is refused (409 with the
//     MODEL_CATALOG_* code), never quietly downgraded to the unsigned path.
//   * Readiness is honest. The verified artifact lands in the bounded cache, but it is `ready` only when an
//     adapter on this worker CONSUMES the signed cache path (declared with `signedArtifactConsumer`; in the
//     worker service, SOLOMON_WORKER_SIGNED_MODEL_CONSUMERS). That adapter receives the path in
//     SOLOMON_WORKER_SIGNED_MODEL_PATH (signedModelEnv below). Signed-cache state is recorded in
//     <modelRoot>/<model>/.signed-cache.json, NEVER in the legacy `.ready` marker, which means "the legacy
//     acquirer produced adapter-usable weights" and drives registration().cachedModels and the legacy
//     short-circuit.
//   * Weights are held for the JOB, not forever. A caller that will release it asks for a job lease
//     (`holdForJob: true` — routes/distribution.ts does); the acquisition then takes a cache LEASE and returns
//     its `leaseId`, the coordinator passes it to /v1/jobs/execute (jobModel) and releases it with
//     POST /v1/models/release when the job ends. That is the COORDINATOR's hold. The worker takes its OWN
//     hold for the length of the adapter run (holdJobModel(), used by /v1/jobs/execute through
//     worker-job-execute.ts) and releases it in the handler's own `finally`, so a coordinator that gives up
//     early (a dropped connection, its HTTP timeout) and releases its lease never lets another acquisition
//     evict the weights from under a job that is still running. A caller that never asks (one that cannot
//     release) never gets a lease, so it can never strand weights; because the adapter receives the signed
//     path only through a lease, such an acquisition is not `ready` (notReadyReason NO_JOB_LEASE_REQUESTED).
//     A lease nobody releases (a coordinator that died) expires after leaseTtlMs. Nothing is pinned, so once
//     no job holds them acquired models are ordinary LRU entries and a full cache evicts the oldest — before
//     and after a restart.
//   * A model with NO catalog entry keeps the legacy acquirer path, reported as `via: 'legacy-acquirer',
//     signedCatalog: false` so nobody mistakes it for a verified acquisition.
//
// Side-effect free (no listen, no mkdir at import) so the proof can mount the exact same handlers.
import type { Request, Response } from 'express';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { atomicWriteFile, fail } from '../runtime/artifact-store/core.js';
import type { ArtifactKeyProvider } from '../runtime/artifact-store/keys.js';
import { BoundedWorkerCache, asDistributedAcquireModel, artifactStoreSource, governedAcquisition, type AcquiredModelHandle, type GovernedAcquisitionHook } from '../runtime/artifact-store/worker-cache.js';
import { ModelCatalog, cacheRefForEntry, verifyModelCatalogEntry, type SignedModelCatalogEntry } from '../runtime/artifact-store/model-catalog.js';
import type { LocalArtifactStore } from '../runtime/artifact-store/local-store.js';
import type { WorkerSignal } from '../../../contracts/worker-signal.js';

export interface LegacyAcquireResult { model: string; acquired: boolean; ready: boolean }

export interface WorkerModelAcquisitionResult {
  model: string;
  /** True when bytes were fetched by this call (false on a verified cache hit / legacy short-circuit). */
  acquired: boolean;
  /** An adapter on this worker can run the model from what was acquired. */
  ready: boolean;
  via: 'bounded-worker-cache' | 'legacy-acquirer';
  signedCatalog: boolean;
  contentHash?: string;
  signerKeyId?: string;
  cachePath?: string;
  /** Signed path: the verified artifact is in the bounded cache. */
  cached?: boolean;
  /** Signed path: whether an adapter here reads the signed cache path. Without one, `ready` is false. */
  adapterConsumesSignedArtifact?: boolean;
  /** Signed + ready: the job lease holding the weights. Pass to /v1/jobs/execute; release when the job ends. */
  leaseId?: string;
  leaseExpiresAt?: string;
  /** Signed but not ready: why (no adapter here reads the signed path, or the caller asked for no job lease). */
  notReadyReason?: 'NO_ADAPTER_CONSUMES_SIGNED_ARTIFACT' | 'NO_JOB_LEASE_REQUESTED';
}

/** What a job lease holds (never the bytes — the cache path and its signed identity). */
export interface HeldModelLease {
  leaseId: string;
  model: string;
  /** The tenant whose store holds the weights (the cache key's tenant). */
  tenantId: string;
  /** The tenant whose JOB acquired the lease; only that tenant's execute may use it. */
  jobTenantId: string | null;
  contentHash: string;
  cachePath: string;
  expiresAt: string;
}

export interface WorkerModelAcquisitionAuditEvent {
  model: string;
  tenantId: string | null;
  via: string;
  allowed: boolean;
  code?: string;
  contentHash?: string;
  event?: 'acquire' | 'lease-released' | 'lease-expired' | 'job-hold' | 'job-hold-released' | 'job-hold-refused';
  leaseId?: string;
}

export interface WorkerModelAcquisitionOptions {
  /** Directory of the worker's model markers (`<modelRoot>/<model>/.ready`, `.signed-cache.json`). */
  modelRoot: string;
  cacheDir: string;
  budgetBytes: number;
  /** Keys this worker verifies catalog entries AND store manifests with (trusts the operator signer). */
  keys: ArtifactKeyProvider;
  /** The operator-owned artifact store on this device the cache acquires from. */
  store: LocalArtifactStore;
  /** Optional worker-local signed catalog (in addition to entries the coordinator hands over). */
  catalog?: ModelCatalog | null;
  /** The pre-existing acquirer path, for models without a catalog entry. */
  legacyAcquire: (model: string) => Promise<LegacyAcquireResult>;
  /** The per-model memory/disk gate (worker-model-capacity.ts). Runs before the signed path fetches anything. */
  capacityCheck?: (model: string) => void | Promise<void>;
  /** Whether an adapter on this worker consumes the signed cache path for `model`. Default: none does. */
  signedArtifactConsumer?: (model: string) => boolean;
  /** How long an unreleased job lease holds its weights (default 6 h; a released lease ends at once). */
  leaseTtlMs?: number;
  audit?: (event: WorkerModelAcquisitionAuditEvent) => void;
  /** Injectable fetch for proofs; defaults to the operator store source. */
  fetchSource?: GovernedAcquisitionHook;
}

export const DEFAULT_MODEL_LEASE_TTL_MS = 6 * 60 * 60_000;
const MAX_TIMER_MS = 2_147_483_647;

function safeSegment(value: string): string { return String(value).replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 100); }

/** The signed-cache marker path for a model (never the legacy `.ready`). */
export function signedCacheMarkerPath(modelRoot: string, model: string): string {
  return join(modelRoot, safeSegment(model), '.signed-cache.json');
}

/** Environment a consuming adapter reads the leased, verified weights from. Empty without a lease. */
export function signedModelEnv(lease: HeldModelLease | null): Record<string, string> {
  if (!lease) return {};
  return { SOLOMON_WORKER_SIGNED_MODEL: lease.model, SOLOMON_WORKER_SIGNED_MODEL_PATH: lease.cachePath, SOLOMON_WORKER_SIGNED_MODEL_SHA256: lease.contentHash };
}

/** Parse a comma-separated model list (SOLOMON_WORKER_SIGNED_MODEL_CONSUMERS). */
export function parseSignedModelConsumers(raw: string | undefined): Set<string> {
  return new Set(String(raw ?? '').split(',').map((item) => item.trim()).filter((item) => /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(item)));
}

/** Trust every public-key PEM in the operator's trusted-signers file (SOLOMON_WORKER_TRUSTED_SIGNERS_FILE).
 *  Returns how many were trusted; a missing file trusts nothing. */
export function loadTrustedSignersFile(keys: ArtifactKeyProvider, path: string): number {
  if (!path || !existsSync(path)) return 0;
  const pems = readFileSync(path, 'utf8').match(/-----BEGIN PUBLIC KEY-----[\s\S]+?-----END PUBLIC KEY-----/g) ?? [];
  for (const pem of pems) keys.trustSigner(pem);
  return pems.length;
}

export function createWorkerModelAcquisition(options: WorkerModelAcquisitionOptions) {
  // The hashes a verified entry has authorized, for the governed hook's authorize() — nothing else is fetched.
  const authorized = new Set<string>();
  const cache = new BoundedWorkerCache({
    dir: options.cacheDir,
    budgetBytes: options.budgetBytes,
    acquire: governedAcquisition({
      authorize: (request) => authorized.has(`${request.tenantId}/${request.contentHash}`)
        ? { allowed: true }
        : { allowed: false, reason: 'no verified catalog entry authorizes this content hash' },
      fetch: options.fetchSource ?? artifactStoreSource(options.store),
    }),
  });
  const leaseTtlMs = Math.max(1, Math.min(MAX_TIMER_MS, Number(options.leaseTtlMs) || DEFAULT_MODEL_LEASE_TTL_MS));
  const held = new Map<string, { info: HeldModelLease; handle: AcquiredModelHandle; timer: ReturnType<typeof setTimeout> }>();

  function endLease(leaseId: string, event: 'lease-released' | 'lease-expired'): boolean {
    const entry = held.get(leaseId);
    if (!entry) return false;
    held.delete(leaseId);
    clearTimeout(entry.timer);
    entry.handle.release();
    options.audit?.({ model: entry.info.model, tenantId: entry.info.jobTenantId, via: 'bounded-worker-cache', allowed: true, contentHash: entry.info.contentHash, event, leaseId });
    return true;
  }

  function holdLease(model: string, jobTenantId: string | null, handle: AcquiredModelHandle): HeldModelLease {
    const leaseId = randomUUID();
    const info: HeldModelLease = { leaseId, model, tenantId: handle.ref.tenantId, jobTenantId, contentHash: handle.ref.contentHash, cachePath: handle.path, expiresAt: new Date(Date.now() + leaseTtlMs).toISOString() };
    const timer = setTimeout(() => { endLease(leaseId, 'lease-expired'); }, leaseTtlMs);
    timer.unref?.();
    held.set(leaseId, { info, handle, timer });
    return info;
  }

  async function acquire(input: { model: string; tenantId?: string | null; catalogEntry?: unknown; holdForJob?: boolean }): Promise<WorkerModelAcquisitionResult> {
    const model = String(input.model ?? '').trim();
    if (!model) fail('MODEL_REQUIRED', 'a model id is required');
    const tenantId = input.tenantId ? String(input.tenantId).trim() || null : null;
    let signed: SignedModelCatalogEntry | null = null;
    try {
      if (input.catalogEntry !== undefined && input.catalogEntry !== null) {
        signed = verifyModelCatalogEntry(input.catalogEntry, options.keys);
        if (signed.entry.model !== model) fail('MODEL_CATALOG_MODEL_MISMATCH', `catalog entry is for ${signed.entry.model}, not ${model}`);
      } else if (options.catalog) {
        signed = options.catalog.lookup(model);
      }
    } catch (error) {
      options.audit?.({ model, tenantId, via: 'bounded-worker-cache', allowed: false, code: (error as { code?: string }).code, event: 'acquire' });
      throw error;
    }

    if (!signed) {
      const legacy = await options.legacyAcquire(model);
      options.audit?.({ model, tenantId, via: 'legacy-acquirer', allowed: true, event: 'acquire' });
      return { ...legacy, via: 'legacy-acquirer', signedCatalog: false };
    }

    const ref = cacheRefForEntry(signed);
    // The same per-model memory/disk gate the legacy acquirer applies — before anything is fetched.
    try {
      await options.capacityCheck?.(model);
    } catch (error) {
      options.audit?.({ model, tenantId, via: 'bounded-worker-cache', allowed: false, code: (error as { code?: string }).code ?? 'MODEL_CAPACITY_REJECTED', contentHash: ref.contentHash, event: 'acquire' });
      throw error;
    }
    const consumes = options.signedArtifactConsumer?.(model) === true;
    const wasCached = cache.has(ref);
    const authKey = `${ref.tenantId}/${ref.contentHash}`;
    authorized.add(authKey);
    let handle: AcquiredModelHandle;
    try {
      handle = await asDistributedAcquireModel(cache, (m) => (m === model ? ref : null))(null, model);
    } catch (error) {
      options.audit?.({ model, tenantId, via: 'bounded-worker-cache', allowed: false, code: (error as { code?: string }).code, contentHash: ref.contentHash, event: 'acquire' });
      throw error;
    } finally {
      authorized.delete(authKey);
    }
    // Only a job that can actually use the weights, for a caller that will release them, holds them;
    // otherwise they stay an ordinary LRU entry.
    const lease = consumes && input.holdForJob === true ? holdLease(model, tenantId, handle) : null;
    const notReadyReason = !consumes ? 'NO_ADAPTER_CONSUMES_SIGNED_ARTIFACT' as const : !lease ? 'NO_JOB_LEASE_REQUESTED' as const : null;
    if (!lease) handle.release();
    try {
      mkdirSync(join(options.modelRoot, safeSegment(model)), { recursive: true });
      atomicWriteFile(signedCacheMarkerPath(options.modelRoot, model), `${JSON.stringify({ at: new Date().toISOString(), via: 'bounded-worker-cache', contentHash: ref.contentHash, sizeBytes: ref.sizeBytes ?? null, signerKeyId: signed.entry.signerKeyId, cachePath: handle.path, adapterConsumesSignedArtifact: consumes })}\n`, 0o600);
    } catch (error) {
      if (lease) endLease(lease.leaseId, 'lease-released');
      throw error;
    }
    options.audit?.({ model, tenantId, via: 'bounded-worker-cache', allowed: true, contentHash: ref.contentHash, event: 'acquire', ...(lease ? { leaseId: lease.leaseId } : {}) });
    return {
      model,
      acquired: !wasCached,
      ready: lease !== null,
      via: 'bounded-worker-cache',
      signedCatalog: true,
      cached: true,
      adapterConsumesSignedArtifact: consumes,
      contentHash: ref.contentHash,
      signerKeyId: signed.entry.signerKeyId,
      cachePath: handle.path,
      ...(lease ? { leaseId: lease.leaseId, leaseExpiresAt: lease.expiresAt } : {}),
      ...(notReadyReason ? { notReadyReason } : {}),
    };
  }

  /** End a job lease (idempotent: false when it is unknown, already released or expired). */
  function releaseLease(leaseId: string): boolean { return endLease(String(leaseId ?? ''), 'lease-released'); }

  /** The live lease a /v1/jobs/execute request names. No lease id → no signed model; an unknown lease, or one
   *  acquired for another tenant's job, is refused. */
  function jobModel(leaseId: unknown, jobTenantId?: string | null): { ok: true; lease: HeldModelLease | null } | { ok: false; error: 'MODEL_LEASE_UNKNOWN' | 'MODEL_LEASE_TENANT_MISMATCH' } {
    if (leaseId === undefined || leaseId === null || leaseId === '') return { ok: true, lease: null };
    const entry = held.get(String(leaseId));
    if (!entry) return { ok: false, error: 'MODEL_LEASE_UNKNOWN' };
    if (entry.info.jobTenantId !== null && entry.info.jobTenantId !== String(jobTenantId ?? '').trim()) return { ok: false, error: 'MODEL_LEASE_TENANT_MISMATCH' };
    return { ok: true, lease: entry.info };
  }

  function heldLeases(): HeldModelLease[] { return [...held.values()].map((entry) => entry.info); }

  /**
   * The worker's OWN hold on a job's signed weights for the length of the adapter run. Resolves the lease an
   * execute names (jobModel: unknown / other tenant → refused) and, in the same tick, takes an independent
   * cache lease on the weights (re-verified against the signed hash before the adapter sees the path). The
   * caller MUST call release() when the adapter run ends (worker-job-execute.ts does it in `finally`).
   * Because this hold is the worker's, the coordinator's /v1/models/release (or the lease's TTL expiry) ends
   * only the coordinator's hold: the weights stay un-evictable until the running job is done.
   */
  async function holdJobModel(leaseId: unknown, jobTenantId?: string | null): Promise<
    | { ok: true; lease: HeldModelLease | null; release: () => void }
    | { ok: false; error: 'MODEL_LEASE_UNKNOWN' | 'MODEL_LEASE_TENANT_MISMATCH' | 'MODEL_LEASE_HOLD_FAILED'; code?: string }
  > {
    const resolved = jobModel(leaseId, jobTenantId);
    if (!resolved.ok) return resolved;
    if (!resolved.lease) return { ok: true, lease: null, release: () => {} };
    const info = resolved.lease;
    const entry = held.get(info.leaseId)!;
    const tenantId = jobTenantId ? String(jobTenantId).trim() || null : null;
    let hold: { path: string; release: () => void };
    try {
      // cache.lease() counts the hold synchronously (before its first await), while the coordinator's lease
      // is still live — so there is no window in which the entry is evictable.
      hold = await cache.lease(entry.handle.ref);
    } catch (error) {
      const code = (error as { code?: string }).code ?? 'MODEL_LEASE_HOLD_FAILED';
      options.audit?.({ model: info.model, tenantId, via: 'bounded-worker-cache', allowed: false, code, contentHash: info.contentHash, event: 'job-hold-refused', leaseId: info.leaseId });
      return { ok: false, error: 'MODEL_LEASE_HOLD_FAILED', code };
    }
    options.audit?.({ model: info.model, tenantId, via: 'bounded-worker-cache', allowed: true, contentHash: info.contentHash, event: 'job-hold', leaseId: info.leaseId });
    let released = false;
    return {
      ok: true,
      lease: { ...info, cachePath: hold.path },
      release: () => {
        if (released) return;
        released = true;
        hold.release();
        options.audit?.({ model: info.model, tenantId, via: 'bounded-worker-cache', allowed: true, contentHash: info.contentHash, event: 'job-hold-released', leaseId: info.leaseId });
      },
    };
  }

  return { acquire, cache, releaseLease, jobModel, holdJobModel, heldLeases };
}

export type WorkerModelAcquisition = ReturnType<typeof createWorkerModelAcquisition>;

/** The /v1/models/acquire handler, shared by the worker service and its proof. */
export function workerModelAcquireHandler(acquire: ReturnType<typeof createWorkerModelAcquisition>['acquire'], authorized: (req: Request) => boolean) {
  return async (req: Request, res: Response): Promise<Response> => {
    if (!authorized(req)) return res.status(401).json({ ok: false, error: 'WORKER_AUTH_REQUIRED' });
    try {
      return res.json({ ok: true, ...(await acquire({ model: String(req.body?.model ?? ''), tenantId: req.body?.tenantId ?? null, catalogEntry: req.body?.catalogEntry, holdForJob: req.body?.holdForJob === true })), signals: [] });
    } catch (error) {
      return res.status(409).json({
        ok: false,
        error: error instanceof Error ? error.message : 'MODEL_ACQUISITION_FAILED',
        code: (error as { code?: string }).code ?? null,
        signals: (error as { workerSignals?: WorkerSignal[] })?.workerSignals ?? [],
      });
    }
  };
}

/** The /v1/models/release handler: the coordinator ends a job's lease when the job finishes. */
export function workerModelReleaseHandler(releaseLease: ReturnType<typeof createWorkerModelAcquisition>['releaseLease'], authorized: (req: Request) => boolean) {
  return (req: Request, res: Response): Response => {
    if (!authorized(req)) return res.status(401).json({ ok: false, error: 'WORKER_AUTH_REQUIRED' });
    const leaseId = String(req.body?.leaseId ?? '').trim();
    if (!leaseId) return res.status(400).json({ ok: false, error: 'MODEL_LEASE_ID_REQUIRED' });
    return res.json({ ok: true, released: releaseLease(leaseId) });
  };
}
