// The sovereign worker's side of the device RAM budget report.
//
// The worker (sovereign-worker-service.ts) is a separate process on the same device as the coordinator
// (registration is device-keyed: loopback only). It admits its own Blender/Godot/LTX work through its own
// admitHeavyJob ledger, which the coordinator's ledger cannot see. This module turns the worker's admitted
// jobs into the `admittedJobsJson` field of the EXISTING signed heartbeat, so the coordinator counts them
// in its budget (distributed-worker-runtime.ts heartbeatDistributedWorker → reportExternalHeavyJobs).
//
// Kept free of the worker service's module-level side effects (listen, mkdir) so it can be proven directly.
import { sign } from 'node:crypto';
import { heavyJobAdmissionState, subscribeHeavyJobLedger, type HeavyJobAdmissionState } from '../runtime/heavy-job-admission.js';

const MAX_REPORTED_JOBS = 32;

/** The worker's OWN admitted jobs (never jobs reported into it) as the heartbeat's JSON string. */
export function workerAdmittedJobsJson(state: HeavyJobAdmissionState = heavyJobAdmissionState()): string {
  return JSON.stringify(state.admitted.slice(0, MAX_REPORTED_JOBS).map((job) => ({
    kind: job.kind,
    estimatedMb: job.estimatedMb,
    owner: String(job.owner).replace(/[^A-Za-z0-9:._-]/g, '_').slice(0, 80),
  })));
}

/** Same top-level canonical form the coordinator verifies (every value here is a string, so the key-list
 *  replacer covers every signed byte). */
function canonical(value: Record<string, unknown>): string { return JSON.stringify(value, Object.keys(value).sort()); }

export interface SignedWorkerHeartbeat { at: string; nodeId: string; runtimeHash: string; admittedJobsJson: string; signatureBase64: string }

export function buildSignedWorkerHeartbeat(input: { nodeId: string; runtimeHash: string; privateKeyPem: string; at?: string; admittedJobsJson?: string }): SignedWorkerHeartbeat {
  const payload = { at: input.at ?? new Date().toISOString(), nodeId: input.nodeId, runtimeHash: input.runtimeHash, admittedJobsJson: input.admittedJobsJson ?? workerAdmittedJobsJson() };
  return { ...payload, signatureBase64: sign(null, Buffer.from(canonical(payload)), input.privateKeyPem).toString('base64') };
}

/** Call `send` (debounced) whenever the worker's admission ledger changes, so an admitted render reaches
 *  the coordinator's budget within ~debounceMs instead of waiting for the next 30s beat. */
export function reportOnWorkerLedgerChange(send: () => void, debounceMs = 250): () => void {
  let timer: ReturnType<typeof setTimeout> | null = null;
  const unsubscribe = subscribeHeavyJobLedger(() => {
    if (timer) return;
    timer = setTimeout(() => { timer = null; try { send(); } catch { /* a failed report never breaks admission */ } }, debounceMs);
    if (typeof timer.unref === 'function') timer.unref();
  });
  return () => { if (timer) clearTimeout(timer); unsubscribe(); };
}
