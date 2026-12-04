import type { ArtifactReference, TitanStackMember } from '../../../contracts/solomon-runtime-architecture.js';
import { executeDistributedJob, listDistributedWorkers } from './distributed-worker-runtime.js';
import type { TitanStackAdapter, TitanStackMemberResult } from './titan-stack-coordinator.js';
import { drainWorkerResponse } from './worker-signal-connector.js';
import { readCappedWorkerJson } from './worker-transport.js';

const CONFIG: Record<Exclude<TitanStackMember, 'OPENALEPH'>, { capability: string; adapters: string[]; model?: string }> = {
  TITAN: { capability: 'titan-render', adapters: ['TITAN'] },
  BLENDER: { capability: 'blender-render', adapters: ['BLENDER'] },
  GODOT: { capability: 'godot-runtime', adapters: ['GODOT'] },
};

function parseResult(member: TitanStackMember, outputJson: string | null): TitanStackMemberResult {
  if (!outputJson) return { member, status: 'FAILED', artifacts: [], observations: [], suggestions: [], reason: 'WORKER_RETURNED_NO_OUTPUT' };
  const output = JSON.parse(outputJson) as { artifacts?: ArtifactReference[]; observations?: string[]; suggestions?: string[] };
  const artifacts = Array.isArray(output.artifacts) ? output.artifacts : [];
  if (!artifacts.length) return { member, status: 'FAILED', artifacts: [], observations: output.observations ?? [], suggestions: output.suggestions ?? [], reason: 'WORKER_RETURNED_NO_ARTIFACT_RECEIPTS' };
  return { member, status: 'PRODUCED', artifacts, observations: output.observations ?? [], suggestions: output.suggestions ?? [] };
}

export function createDistributedTitanStackAdapter(member: Exclude<TitanStackMember, 'OPENALEPH'>): TitanStackAdapter {
  const config = CONFIG[member];
  const capable = () => listDistributedWorkers().filter((worker) => worker.capabilities.includes(config.capability) && worker.installedAdapters.some((adapter) => config.adapters.includes(adapter)));
  return {
    status: () => ({ member, available: capable().length > 0, capabilities: [config.capability], reason: capable().length ? `${capable().length} attested distributed worker(s) available.` : `No attested ${config.capability} worker is registered.` }),
    execute: async ({ stackRun, bundle, upstream }) => {
      if (!bundle.tenantId) return { member, status: 'FAILED', artifacts: [], observations: [], suggestions: [], reason: 'TENANT_BOUND_BUILD_BUNDLE_REQUIRED' };
      const job = await executeDistributedJob({ tenantId: bundle.tenantId, capability: config.capability, adapterCandidates: config.adapters, requiredModel: config.model, payload: { stackRun, bundle, upstream }, maxAttempts: 3 }, {
        acquireModel: async (worker, model) => {
          const response = await fetch(`${worker.endpoint}/v1/models/acquire`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ model, runId: stackRun.runId }) });
          // Agnostic connector: drain any sanitized worker signals off the response (success OR the
          // fail-closed body) and let the router forward them. This seam knows nothing about what a
          // signal means. Then fail closed on a non-OK acquire.
          drainWorkerResponse(await readCappedWorkerJson(response), { source: 'worker-acquire', nodeId: worker.nodeId });
          if (!response.ok) throw new Error(`MODEL_ACQUISITION_HTTP_${response.status}`);
        },
        execute: async (worker, adapterId, payload) => {
          const response = await fetch(`${worker.endpoint}/v1/jobs/execute`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ adapterId, tenantId: bundle.tenantId, runId: stackRun.runId, payload }) });
          const body = await readCappedWorkerJson(response);
          // Carry the structured body on failure so the coordinator drains any sanitized signals off
          // a FAILED execute response (agnostic connector: signals ride success OR failure).
          if (!response.ok) { const err = new Error(`TITAN_WORKER_HTTP_${response.status}`) as Error & { body?: unknown }; err.body = body; throw err; }
          return body;
        },
      });
      return job.state === 'COMPLETED' ? parseResult(member, job.outputJson) : { member, status: 'FAILED', artifacts: [], observations: [], suggestions: [], reason: job.error ?? job.state };
    },
  };
}

export function createDistributedTitanStackAdapters(): TitanStackAdapter[] {
  return [createDistributedTitanStackAdapter('TITAN'), createDistributedTitanStackAdapter('BLENDER'), createDistributedTitanStackAdapter('GODOT')];
}
