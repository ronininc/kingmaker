import { createHash, randomUUID, verify as verifySignature } from 'node:crypto';
import { afterGovernedCommit, getGovernanceStorage } from '../storage/db.js';
import { drainWorkerResponse } from './worker-signal-connector.js';
import { reportExternalHeavyJobs, type HeavyJobKind } from './heavy-job-admission.js';
import { HEAVY_SLOT_OCCUPANTS } from './heavy-slot-manager.js';

export type WorkerGpuKind = 'CUDA' | 'MPS' | 'ROCM' | 'NONE';
export type WorkerTrustLevel = 'LOCAL' | 'ATTESTED' | 'RESTRICTED';
export type WorkerState = 'ONLINE' | 'BUSY' | 'DRAINING' | 'OFFLINE' | 'QUARANTINED';
export type DistributedJobState = 'QUEUED' | 'ACQUIRING_MODEL' | 'RUNNING' | 'RETRY_WAIT' | 'COMPLETED' | 'FAILED' | 'INTERRUPTED';

export interface WorkerAttestationPayload {
  nodeId: string;
  issuedAt: string;
  expiresAt: string;
  runtimeHash: string;
  publicKeyPem: string;
}

export interface DistributedWorkerRegistration {
  nodeId: string;
  endpoint: string;
  platform: string;
  architecture: string;
  cpuCores: number;
  memoryGb: number;
  gpuKind: WorkerGpuKind;
  gpuMemoryGb: number;
  capabilities: string[];
  installedAdapters: string[];
  cachedModels: string[];
  maxConcurrentJobs: number;
  currentJobs: number;
  latencyMs: number;
  trustLevel: WorkerTrustLevel;
  state: WorkerState;
  runtimeHash: string;
  attestationPublicKeyPem: string;
  attestedUntil: string;
  lastSeenAt: string;
  /** The worker's mesh-secure-link identity (X25519 public key, spki DER hex) — separate from the
   *  attestation signing key. Empty when the worker never established a secure link, in which case
   *  it is never eligible for encrypted compute-task dispatch. */
  meshIdHex: string;
}

export interface DistributedJobRequest {
  tenantId: string;
  capability: string;
  adapterCandidates: string[];
  requiredModel?: string;
  minimumMemoryGb?: number;
  minimumGpuMemoryGb?: number;
  allowedGpuKinds?: WorkerGpuKind[];
  minimumTrust?: WorkerTrustLevel;
  maxAttempts?: number;
  payload: Record<string, unknown>;
}

export interface ScheduledWorkerTarget {
  nodeId: string;
  adapterId: string;
  score: number;
  reasons: string[];
  modelAcquisitionRequired: boolean;
}

export interface DistributedJobRecord {
  jobId: string;
  tenantId: string;
  capability: string;
  adapterId: string;
  nodeId: string;
  requiredModel: string | null;
  payloadHash: string;
  state: DistributedJobState;
  attempt: number;
  maxAttempts: number;
  outputJson: string | null;
  outputHash: string | null;
  error: string | null;
  createdAt: string;
  updatedAt: string;
}

const TRUST_SCORE: Record<WorkerTrustLevel, number> = { RESTRICTED: 0, ATTESTED: 1, LOCAL: 2 };
export const WORKER_HEARTBEAT_TTL_MS = 90_000;
const statusListeners = new Set<(tenantId?: string) => void>();
export function onDistributedWorkerStatusChanged(changed: (tenantId?: string) => void): () => void {
  statusListeners.add(changed);
  return () => statusListeners.delete(changed);
}
function notifyWorkerStatus(tenantId?: string): void {
  afterGovernedCommit(() => {
    for (const changed of [...statusListeners]) { try { changed(tenantId); } catch { /* observation only */ } }
  });
}
const now = () => new Date().toISOString();
const canonical = (value: unknown) => JSON.stringify(value, Object.keys(value as object).sort());
const hash = (value: unknown) => createHash('sha256').update(typeof value === 'string' ? value : JSON.stringify(value)).digest('hex');

function parseWorker(row: Record<string, unknown>): DistributedWorkerRegistration {
  return {
    nodeId: String(row.nodeId), endpoint: String(row.endpoint), platform: String(row.platform), architecture: String(row.architecture),
    cpuCores: Number(row.cpuCores), memoryGb: Number(row.memoryGb), gpuKind: String(row.gpuKind) as WorkerGpuKind,
    gpuMemoryGb: Number(row.gpuMemoryGb), capabilities: JSON.parse(String(row.capabilitiesJson)),
    installedAdapters: JSON.parse(String(row.installedAdaptersJson)), cachedModels: JSON.parse(String(row.cachedModelsJson)),
    maxConcurrentJobs: Number(row.maxConcurrentJobs), currentJobs: Number(row.currentJobs), latencyMs: Number(row.latencyMs),
    trustLevel: String(row.trustLevel) as WorkerTrustLevel, state: String(row.state) as WorkerState,
    runtimeHash: String(row.runtimeHash), attestationPublicKeyPem: String(row.attestationPublicKeyPem ?? ''), attestedUntil: String(row.attestedUntil), lastSeenAt: String(row.lastSeenAt),
    meshIdHex: String(row.meshIdHex ?? ''),
  };
}

export function initDistributedWorkerRuntime(): void {
  getGovernanceStorage().write('distributedWorker.init', (db) => {
    db.exec(`
    CREATE TABLE IF NOT EXISTS distributed_compute_workers (
      nodeId TEXT PRIMARY KEY, endpoint TEXT NOT NULL, platform TEXT NOT NULL, architecture TEXT NOT NULL,
      cpuCores INTEGER NOT NULL, memoryGb REAL NOT NULL, gpuKind TEXT NOT NULL, gpuMemoryGb REAL NOT NULL,
      capabilitiesJson TEXT NOT NULL, installedAdaptersJson TEXT NOT NULL, cachedModelsJson TEXT NOT NULL,
      maxConcurrentJobs INTEGER NOT NULL, currentJobs INTEGER NOT NULL, latencyMs REAL NOT NULL,
      trustLevel TEXT NOT NULL, state TEXT NOT NULL, runtimeHash TEXT NOT NULL, attestationPublicKeyPem TEXT NOT NULL DEFAULT '', attestedUntil TEXT NOT NULL, lastSeenAt TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS distributed_compute_jobs (
      jobId TEXT PRIMARY KEY, tenantId TEXT NOT NULL, capability TEXT NOT NULL, adapterId TEXT NOT NULL,
      nodeId TEXT NOT NULL, requiredModel TEXT, payloadHash TEXT NOT NULL, state TEXT NOT NULL,
      attempt INTEGER NOT NULL, maxAttempts INTEGER NOT NULL, outputJson TEXT, outputHash TEXT, error TEXT,
      createdAt TEXT NOT NULL, updatedAt TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_compute_jobs_tenant_state ON distributed_compute_jobs(tenantId, state, updatedAt);
    `);
    const columns = db.prepare('PRAGMA table_info(distributed_compute_workers)').all() as Array<{ name: string }>;
    if (!columns.some((entry) => entry.name === 'attestationPublicKeyPem')) db.exec("ALTER TABLE distributed_compute_workers ADD COLUMN attestationPublicKeyPem TEXT NOT NULL DEFAULT ''");
    if (!columns.some((entry) => entry.name === 'meshIdHex')) db.exec("ALTER TABLE distributed_compute_workers ADD COLUMN meshIdHex TEXT NOT NULL DEFAULT ''");
  });
}

export function verifyWorkerAttestation(payload: WorkerAttestationPayload, signatureBase64: string, clock = new Date()): boolean {
  if (!payload.nodeId.trim() || !payload.runtimeHash.trim() || Date.parse(payload.expiresAt) <= clock.getTime()) return false;
  if (Date.parse(payload.issuedAt) > clock.getTime() + 60_000) return false;
  try { return verifySignature(null, Buffer.from(canonical(payload)), payload.publicKeyPem, Buffer.from(signatureBase64, 'base64')); }
  catch { return false; }
}

export function registerDistributedWorker(input: Omit<DistributedWorkerRegistration, 'trustLevel' | 'state' | 'attestationPublicKeyPem' | 'attestedUntil' | 'lastSeenAt' | 'meshIdHex'> & {
  attestation: WorkerAttestationPayload; signatureBase64: string; local?: boolean; meshIdHex?: string;
}): DistributedWorkerRegistration {
  if (input.attestation.nodeId !== input.nodeId || input.attestation.runtimeHash !== input.runtimeHash) throw new Error('WORKER_ATTESTATION_SUBJECT_MISMATCH');
  if (!verifyWorkerAttestation(input.attestation, input.signatureBase64)) throw new Error('WORKER_ATTESTATION_INVALID');
  if (!/^https?:\/\/(127\.0\.0\.1|localhost|\[[0-9a-f:]+\]|[a-z0-9.-]+)(:\d+)?$/i.test(input.endpoint)) throw new Error('WORKER_ENDPOINT_INVALID');
  const localEndpoint = /^https?:\/\/(127\.0\.0\.1|localhost|\[::1\])(?::\d+)?$/i.test(input.endpoint);
  // DEVICE-KEYED (operator doctrine, 2026-09-25): Solomon uses only the compute of the device it is installed
  // on. A worker is a separate process on THIS machine (a loopback endpoint) or it is not a worker at all —
  // another device never registers to take this device's jobs. (The attested-remote-worker path, its pinned
  // trust anchors and its TLS rule were removed with the compute mesh.)
  if (!localEndpoint || !input.local) throw new Error('DEVICE_KEYED_NO_REMOTE_WORKERS');
  const record: DistributedWorkerRegistration = {
    ...input, capabilities: [...new Set(input.capabilities)].sort(), installedAdapters: [...new Set(input.installedAdapters)].sort(),
    cachedModels: [...new Set(input.cachedModels)].sort(), currentJobs: 0, trustLevel: input.local ? 'LOCAL' : 'ATTESTED', state: 'ONLINE',
    attestationPublicKeyPem: input.attestation.publicKeyPem, attestedUntil: input.attestation.expiresAt, lastSeenAt: now(),
    meshIdHex: input.meshIdHex ?? '',
  };
  getGovernanceStorage().write('distributedWorker.register', (db) => db.prepare(`INSERT OR REPLACE INTO distributed_compute_workers
    (nodeId,endpoint,platform,architecture,cpuCores,memoryGb,gpuKind,gpuMemoryGb,capabilitiesJson,installedAdaptersJson,cachedModelsJson,maxConcurrentJobs,currentJobs,latencyMs,trustLevel,state,runtimeHash,attestationPublicKeyPem,attestedUntil,lastSeenAt,meshIdHex)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(record.nodeId,record.endpoint,record.platform,record.architecture,record.cpuCores,record.memoryGb,record.gpuKind,record.gpuMemoryGb,JSON.stringify(record.capabilities),JSON.stringify(record.installedAdapters),JSON.stringify(record.cachedModels),record.maxConcurrentJobs,record.currentJobs,record.latencyMs,record.trustLevel,record.state,record.runtimeHash,record.attestationPublicKeyPem,record.attestedUntil,record.lastSeenAt,record.meshIdHex));
  notifyWorkerStatus();
  return record;
}

// ── Worker RAM budget report (8 GB leftover: "the worker service keeps its own ledger") ─────────────
// The sovereign worker is a separate process on THIS device (device-keyed: registration refuses anything
// that is not loopback), so its admitted heavy jobs spend the same 8 GB this process budgets. It admits
// its own work through its own admitHeavyJob ledger; it reports that ledger here on the EXISTING signed
// heartbeat (field `admittedJobsJson`, a JSON string so the worker's top-level canonical signature covers
// every byte), immediately on every ledger change plus every 30s. The coordinator counts the reported jobs
// in every plan (reportExternalHeavyJobs) until the next report replaces them, or until the TTL below
// expires them (a crashed worker can never hold budget forever). A heartbeat WITHOUT the field (an older
// worker) is accepted exactly as before and leaves any existing report untouched.
export const WORKER_BUDGET_REPORT_TTL_MS = 90_000;
const MAX_REPORTED_JOBS = 32;
const MAX_REPORT_BYTES = 16_384;
const KNOWN_KINDS = new Set<string>(HEAVY_SLOT_OCCUPANTS as readonly string[]);

export interface WorkerReportedJob { kind: HeavyJobKind; estimatedMb: number; owner: string }

/** Parse + validate a worker's admitted-jobs report. Throws WORKER_BUDGET_REPORT_INVALID on anything malformed. */
export function parseWorkerBudgetReport(raw: string): WorkerReportedJob[] {
  if (typeof raw !== 'string' || raw.length > MAX_REPORT_BYTES) throw new Error('WORKER_BUDGET_REPORT_INVALID');
  let parsed: unknown;
  try { parsed = JSON.parse(raw); } catch { throw new Error('WORKER_BUDGET_REPORT_INVALID'); }
  if (!Array.isArray(parsed) || parsed.length > MAX_REPORTED_JOBS) throw new Error('WORKER_BUDGET_REPORT_INVALID');
  return parsed.map((entry) => {
    const job = (entry ?? {}) as Record<string, unknown>;
    const kind = String(job.kind ?? '');
    const estimatedMb = Number(job.estimatedMb);
    if (!KNOWN_KINDS.has(kind) || !Number.isFinite(estimatedMb) || estimatedMb < 0 || estimatedMb > 65_536) throw new Error('WORKER_BUDGET_REPORT_INVALID');
    return { kind: kind as HeavyJobKind, estimatedMb: Math.round(estimatedMb), owner: String(job.owner ?? kind).replace(/[^A-Za-z0-9:._-]/g, '_').slice(0, 80) };
  });
}

export function heartbeatDistributedWorker(input: { nodeId: string; runtimeHash: string; at: string; signatureBase64: string; admittedJobsJson?: string }): DistributedWorkerRegistration {
  const worker = listDistributedWorkers().find((entry) => entry.nodeId === input.nodeId);
  const timestamp = Date.parse(input.at);
  if (!worker || worker.runtimeHash !== input.runtimeHash || !Number.isFinite(timestamp) || Date.now() - timestamp > 60_000 || timestamp > Date.now() + 10_000) throw new Error('WORKER_HEARTBEAT_INVALID');
  const reported = input.admittedJobsJson !== undefined;
  const payload = reported
    ? canonical({ at: input.at, nodeId: input.nodeId, runtimeHash: input.runtimeHash, admittedJobsJson: input.admittedJobsJson })
    : canonical({ at: input.at, nodeId: input.nodeId, runtimeHash: input.runtimeHash });
  if (!verifySignature(null, Buffer.from(payload), worker.attestationPublicKeyPem, Buffer.from(input.signatureBase64, 'base64'))) throw new Error('WORKER_HEARTBEAT_SIGNATURE_INVALID');
  // Validate BEFORE touching the budget: a malformed report changes nothing.
  const jobs = reported ? parseWorkerBudgetReport(String(input.admittedJobsJson)) : null;
  getGovernanceStorage().write('distributedWorker.heartbeat', (db) => db.prepare("UPDATE distributed_compute_workers SET lastSeenAt = ?, state = CASE WHEN currentJobs > 0 THEN 'BUSY' ELSE 'ONLINE' END WHERE nodeId = ?").run(now(), input.nodeId));
  if (jobs) reportExternalHeavyJobs(`worker:${input.nodeId}`, jobs, WORKER_BUDGET_REPORT_TTL_MS);
  notifyWorkerStatus();
  return listDistributedWorkers().find((entry) => entry.nodeId === input.nodeId)!;
}

export function recoverDistributedWorkers(staleAfterMs = WORKER_HEARTBEAT_TTL_MS): { offlineWorkers: number; interruptedJobs: number } {
  const cutoff = new Date(Date.now() - staleAfterMs).toISOString();
  const result = getGovernanceStorage().transaction('distributedWorker.recover', (db) => {
    const goingOffline = (db.prepare("SELECT nodeId FROM distributed_compute_workers WHERE lastSeenAt < ? AND state IN ('ONLINE','BUSY')").all(cutoff) as Array<{ nodeId: string }>).map((row) => String(row.nodeId));
    const offlineWorkers = Number(db.prepare("UPDATE distributed_compute_workers SET state = 'OFFLINE', currentJobs = 0 WHERE lastSeenAt < ? AND state IN ('ONLINE','BUSY')").run(cutoff).changes);
    const interruptedJobs = Number(db.prepare("UPDATE distributed_compute_jobs SET state = 'INTERRUPTED', error = 'WORKER_HEARTBEAT_EXPIRED', updatedAt = ? WHERE state IN ('RUNNING','ACQUIRING_MODEL') AND nodeId IN (SELECT nodeId FROM distributed_compute_workers WHERE state = 'OFFLINE')").run(now()).changes);
    return { offlineWorkers, interruptedJobs, goingOffline };
  });
  // An offline worker's reported jobs leave the budget now (not only when their TTL lapses).
  for (const nodeId of result.goingOffline) reportExternalHeavyJobs(`worker:${nodeId}`, []);
  if (result.offlineWorkers || result.interruptedJobs) notifyWorkerStatus();
  return { offlineWorkers: result.offlineWorkers, interruptedJobs: result.interruptedJobs };
}

export function listDistributedWorkers(): DistributedWorkerRegistration[] {
  return getGovernanceStorage().read('distributedWorker.list', (db) => (db.prepare('SELECT * FROM distributed_compute_workers ORDER BY nodeId').all() as unknown as Record<string, unknown>[]).map(parseWorker));
}

/** Minimal observation facts: never read job payloads, outputs or worker transport credentials. */
export function readDistributedResourceFacts(tenantId: string) {
  return getGovernanceStorage().read('distributedWorker.resourceFacts', (db) => ({
    workers: db.prepare("SELECT nodeId, state, lastSeenAt, attestedUntil FROM distributed_compute_workers WHERE state IN ('ONLINE','BUSY')")
      .all() as unknown as Array<{ nodeId: string; state: string; lastSeenAt: string; attestedUntil: string }>,
    jobs: db.prepare("SELECT nodeId, COUNT(*) AS count FROM distributed_compute_jobs WHERE tenantId = ? AND state IN ('RUNNING','ACQUIRING_MODEL') GROUP BY nodeId")
      .all(tenantId) as unknown as Array<{ nodeId: string; count: number }>,
  }));
}

export function scheduleDistributedJob(request: DistributedJobRequest, workers = listDistributedWorkers()): ScheduledWorkerTarget {
  const minimumTrust = TRUST_SCORE[request.minimumTrust ?? 'ATTESTED'];
  const candidates = workers.flatMap((worker) => request.adapterCandidates.map((adapterId) => {
    const reasons: string[] = [];
    const online = worker.state === 'ONLINE' || worker.state === 'BUSY';
    const capacity = worker.currentJobs < worker.maxConcurrentJobs;
    const attested = Date.parse(worker.attestedUntil) > Date.now() && TRUST_SCORE[worker.trustLevel] >= minimumTrust;
    const capability = worker.capabilities.includes(request.capability);
    const adapter = worker.installedAdapters.includes(adapterId);
    const memory = worker.memoryGb >= (request.minimumMemoryGb ?? 0) && worker.gpuMemoryGb >= (request.minimumGpuMemoryGb ?? 0);
    const gpu = !request.allowedGpuKinds?.length || request.allowedGpuKinds.includes(worker.gpuKind);
    if (online) reasons.push('online'); if (capacity) reasons.push('capacity'); if (attested) reasons.push('attested');
    if (capability) reasons.push('capability-match'); if (adapter) reasons.push('adapter-installed'); if (memory) reasons.push('memory-fit'); if (gpu) reasons.push('gpu-fit');
    const eligible = online && capacity && attested && capability && adapter && memory && gpu;
    const modelAcquisitionRequired = Boolean(request.requiredModel && !worker.cachedModels.includes(request.requiredModel));
    const score = (worker.trustLevel === 'LOCAL' ? 40 : 25) + (modelAcquisitionRequired ? 0 : 25) + Math.max(0, 20 - worker.latencyMs / 10) + Math.max(0, 15 - worker.currentJobs * 5);
    return { nodeId: worker.nodeId, adapterId, score, reasons, eligible, modelAcquisitionRequired };
  })).sort((a,b) => b.score - a.score || a.nodeId.localeCompare(b.nodeId) || a.adapterId.localeCompare(b.adapterId));
  const selected = candidates.find((entry) => entry.eligible);
  if (!selected) throw new Error('NO_ATTESTED_CAPABLE_WORKER');
  return selected;
}

function persistJob(job: DistributedJobRecord): void {
  getGovernanceStorage().write('distributedWorker.persistJob', (db) => db.prepare(`INSERT OR REPLACE INTO distributed_compute_jobs
    (jobId,tenantId,capability,adapterId,nodeId,requiredModel,payloadHash,state,attempt,maxAttempts,outputJson,outputHash,error,createdAt,updatedAt)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(job.jobId,job.tenantId,job.capability,job.adapterId,job.nodeId,job.requiredModel,job.payloadHash,job.state,job.attempt,job.maxAttempts,job.outputJson,job.outputHash,job.error,job.createdAt,job.updatedAt));
  notifyWorkerStatus(job.tenantId);
}

function reserveWorker(nodeId: string): void {
  const changes = getGovernanceStorage().write('distributedWorker.reserve', (db) => db.prepare("UPDATE distributed_compute_workers SET currentJobs = currentJobs + 1, state = 'BUSY' WHERE nodeId = ? AND state IN ('ONLINE','BUSY') AND currentJobs < maxConcurrentJobs").run(nodeId).changes);
  if (!changes) throw new Error('WORKER_CAPACITY_CHANGED');
  notifyWorkerStatus();
}

function releaseWorker(nodeId: string): void {
  getGovernanceStorage().write('distributedWorker.release', (db) => db.prepare("UPDATE distributed_compute_workers SET currentJobs = MAX(0,currentJobs - 1), state = CASE WHEN currentJobs <= 1 THEN 'ONLINE' ELSE 'BUSY' END WHERE nodeId = ?").run(nodeId));
  notifyWorkerStatus();
}

function recordCachedModel(nodeId: string, model: string): void {
  const worker = listDistributedWorkers().find((entry) => entry.nodeId === nodeId);
  if (!worker) return;
  const models = [...new Set([...worker.cachedModels, model])].sort();
  getGovernanceStorage().write('distributedWorker.cacheModel', (db) => db.prepare('UPDATE distributed_compute_workers SET cachedModelsJson = ? WHERE nodeId = ?').run(JSON.stringify(models), nodeId));
  notifyWorkerStatus();
}

export async function executeDistributedJob(request: DistributedJobRequest, dependencies: {
  acquireModel: (node: DistributedWorkerRegistration, model: string) => Promise<void>;
  execute: (node: DistributedWorkerRegistration, adapterId: string, payload: Record<string, unknown>) => Promise<Record<string, unknown>>;
  /** Run the ACQUIRING_MODEL step even when the worker already reports the model cached. A signed-catalog
   *  model is re-verified and leased onto the worker for every job (its weights are held only for the job),
   *  so a cached flag must never skip it. May throw to refuse the job (e.g. a signed catalog is required). */
  mustAcquireModel?: (model: string) => boolean;
}): Promise<DistributedJobRecord> {
  const target = scheduleDistributedJob(request);
  const worker = listDistributedWorkers().find((entry) => entry.nodeId === target.nodeId);
  if (!worker) throw new Error('SCHEDULED_WORKER_DISAPPEARED');
  reserveWorker(worker.nodeId);
  const createdAt = now();
  let job: DistributedJobRecord = { jobId: `job-${randomUUID()}`, tenantId: request.tenantId, capability: request.capability, adapterId: target.adapterId, nodeId: target.nodeId, requiredModel: request.requiredModel ?? null, payloadHash: hash(request.payload), state: 'QUEUED', attempt: 0, maxAttempts: Math.max(1, Math.min(request.maxAttempts ?? 3, 5)), outputJson: null, outputHash: null, error: null, createdAt, updatedAt: createdAt };
  persistJob(job);
  try {
    if (request.requiredModel && (target.modelAcquisitionRequired || dependencies.mustAcquireModel?.(request.requiredModel))) {
      job = { ...job, state: 'ACQUIRING_MODEL', updatedAt: now() }; persistJob(job);
      await dependencies.acquireModel(worker, request.requiredModel);
      recordCachedModel(worker.nodeId, request.requiredModel);
    }
    while (job.attempt < job.maxAttempts) {
      job = { ...job, state: 'RUNNING', attempt: job.attempt + 1, updatedAt: now() }; persistJob(job);
      try {
        // Agnostic connector — the single choke point every worker /v1/jobs/execute response flows
        // through. Drains any sanitized WorkerSignal[] off the envelope and routes each to its sink;
        // returns the body unchanged. Future worker-side signal classes ride this for free.
        const output = drainWorkerResponse(await dependencies.execute(worker, target.adapterId, request.payload), { source: 'worker-execute', nodeId: worker.nodeId });
        const outputJson = JSON.stringify(output);
        job = { ...job, state: 'COMPLETED', outputJson, outputHash: hash(outputJson), error: null, updatedAt: now() }; persistJob(job);
        return job;
      } catch (error) {
        // Agnostic connector, failure path: a worker may attach sanitized signals to a FAILED execute
        // response too (e.g. a drift class detected mid-job). Execute seams carry the parsed body on
        // the thrown error, so drain it here — signals ride success OR failure and are never dropped,
        // mirroring how the acquire seams drain their fail-closed body. Safe on undefined (no-op).
        drainWorkerResponse((error as { body?: unknown })?.body, { source: 'worker-execute', nodeId: worker.nodeId });
        const message = error instanceof Error ? error.message : 'WORKER_EXECUTION_FAILED';
        job = { ...job, state: job.attempt < job.maxAttempts ? 'RETRY_WAIT' : 'FAILED', error: message, updatedAt: now() }; persistJob(job);
        if (job.state === 'FAILED') return job;
      }
    }
    return job;
  } catch (error) {
    const message = error instanceof Error ? error.message : 'WORKER_EXECUTION_FAILED';
    job = { ...job, state: 'FAILED', error: message, updatedAt: now() }; persistJob(job);
    return job;
  } finally {
    releaseWorker(worker.nodeId);
  }
}

export function listDistributedJobs(tenantId: string): DistributedJobRecord[] {
  return getGovernanceStorage().read('distributedWorker.jobs', (db) => db.prepare('SELECT * FROM distributed_compute_jobs WHERE tenantId = ? ORDER BY createdAt DESC').all(tenantId) as unknown as DistributedJobRecord[]);
}
