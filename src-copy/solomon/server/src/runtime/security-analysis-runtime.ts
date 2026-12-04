import { createHash } from 'node:crypto';
import { analyzeSuspectCode } from './twin-execution-sandbox.js';
import { executeDistributedJob } from './distributed-worker-runtime.js';
import { readCappedWorkerJson } from './worker-transport.js';
import { createSovereignExecutionProposal, executeSovereignProposal, getSovereignExecutionProposal } from './sovereign-execution-chain.js';

export interface SecurityAnalysisResult {
  sourceHash: string;
  staticAnalysis: ReturnType<typeof analyzeSuspectCode>;
  sandboxStatus: 'NOT_RUN' | 'COMPLETED' | 'FAILED' | 'DENIED';
  attemptedOperations: string[];
  detections: string[];
  evidenceIds: string[];
  trustPromotion: 'DENIED' | 'QUARANTINED' | 'VERIFIED_SAFE';
  executionAuditHead?: string;
  reason: string;
}

export function prepareHardenedSecurityAnalysis(input: { tenantId: string; operatorId: string; source: string; evidenceReceiptIds: string[]; policyReceiptId: string; governanceApproved: boolean }) {
  const sourceHash = createHash('sha256').update(input.source).digest('hex');
  const staticAnalysis = analyzeSuspectCode(input.source);
  const proposal = createSovereignExecutionProposal({ tenantId: input.tenantId, operatorId: input.operatorId, engineId: 'security-sandbox', intent: 'Analyze untrusted code in a hardened isolated worker', evidenceReceiptIds: input.evidenceReceiptIds, policyDecision: input.governanceApproved ? 'ALLOW' : 'DENY', policyReceiptId: input.policyReceiptId, recommendation: 'Execute only inside a disposable, network-denied, attested sandbox.', parameters: { sourceHash, networkMode: 'DENY', writableRoots: ['/workspace'], retainSource: false } });
  return { sourceHash, staticAnalysis, proposal };
}

export async function analyzeInHardenedSandbox(input: {
  tenantId: string; proposalId: string; source: string;
  authorization: { signatureBase64: string; publicKeyPem: string; authorizationReceiptId: string };
}, workerCall?: (endpoint: string, body: Record<string, unknown>) => Promise<Record<string, unknown>>): Promise<SecurityAnalysisResult> {
  const sourceHash = createHash('sha256').update(input.source).digest('hex');
  const staticAnalysis = analyzeSuspectCode(input.source);
  const proposal = getSovereignExecutionProposal(input.tenantId,input.proposalId);
  if (!proposal || proposal.engineId !== 'security-sandbox') throw new Error('SECURITY_ANALYSIS_PROPOSAL_NOT_FOUND');
  if (proposal.parameters.sourceHash !== sourceHash) throw new Error('SECURITY_ANALYSIS_SOURCE_CHANGED_AFTER_AUTHORIZATION');
  const execution = await executeSovereignProposal(proposal, input.authorization, async () => {
    const job = await executeDistributedJob({ tenantId: input.tenantId, capability: 'security-sandbox', adapterCandidates: ['HARDENED_CONTAINER','CLOUDFLARE_SANDBOX'], payload: { source: input.source, sourceHash, networkMode: 'DENY', destroyAfterRun: true }, maxAttempts: 2, minimumTrust: 'ATTESTED' }, {
      acquireModel: async () => undefined,
      execute: async (worker, adapterId, payload) => {
        const call = workerCall ?? (async (endpoint: string, body: Record<string, unknown>) => { const response = await fetch(endpoint, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }); const parsed = await readCappedWorkerJson(response); if (!response.ok) { const err = new Error(`SECURITY_WORKER_HTTP_${response.status}`) as Error & { body?: unknown }; err.body = parsed; throw err; } return parsed; });
        return call(`${worker.endpoint}/v1/jobs/execute`, { adapterId, tenantId: input.tenantId, payload });
      },
    });
    if (job.state !== 'COMPLETED' || !job.outputJson) throw new Error(job.error ?? 'SECURITY_SANDBOX_JOB_FAILED');
    return JSON.parse(job.outputJson) as Record<string, unknown>;
  });
  if (execution.status !== 'COMPLETED' || !execution.output) return { sourceHash, staticAnalysis, sandboxStatus: execution.status === 'DENIED' ? 'DENIED' : 'FAILED', attemptedOperations: [], detections: staticAnalysis.markers.map((entry) => entry.id), evidenceIds: proposal.evidenceReceiptIds, trustPromotion: 'DENIED', executionAuditHead: execution.auditHead, reason: execution.error ?? 'Sandbox execution did not complete.' };
  const attemptedOperations = Array.isArray(execution.output.attemptedOperations) ? execution.output.attemptedOperations.map(String) : [];
  const detections = Array.isArray(execution.output.detections) ? execution.output.detections.map(String) : [];
  const evidenceIds = Array.isArray(execution.output.evidenceIds) ? execution.output.evidenceIds.map(String) : [];
  const testsPassed = execution.output.testsPassed === true;
  const artifactHashMatches = execution.output.sourceHash === sourceHash;
  const safe = !staticAnalysis.malicious && attemptedOperations.length === 0 && detections.length === 0 && testsPassed && artifactHashMatches && evidenceIds.length > 0;
  return { sourceHash, staticAnalysis, sandboxStatus: 'COMPLETED', attemptedOperations, detections, evidenceIds: [...new Set([...proposal.evidenceReceiptIds,...evidenceIds])], trustPromotion: safe ? 'VERIFIED_SAFE' : 'QUARANTINED', executionAuditHead: execution.auditHead, reason: safe ? 'Static and isolated behavioral analysis passed with evidence.' : 'Artifact remains quarantined because one or more security proofs failed.' };
}
