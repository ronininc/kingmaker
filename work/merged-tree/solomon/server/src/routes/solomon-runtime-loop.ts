import { Router } from 'express';
import { SolomonRuntimeLoop } from '../runtime/solomon-runtime-loop.js';
import { buildProgramIntegrationGraph } from '../runtime/program-integration-graph.js';
import { getLocalSolomonEngineInstallation } from '../runtime/engine-installation.js';
import { SOLOMON_CAPABILITY_PACKAGES } from '../runtime/solomon-capability-packages.js';
import type { AvailableCapability } from '../runtime/solomon-path-planner.js';
import type { ContextObservation } from '../runtime/truth-envelope-assembler.js';
import { applyVoiceManipulation } from '../runtime/solomon-twin-manipulation.js';
import type { DigitalTwinKernel, SolomonSceneManifest } from '../../../contracts/solomon-runtime-architecture.js';
import { listDistributedWorkers } from '../runtime/distributed-worker-runtime.js';
import { requireBoundTenantIdFromRequest } from '../runtime/tenant-context.js';
import { runUniversalCodeGeneration } from '../runtime/universal-codegen-bundle.js';
import { createDistributedTitanStackAdapters } from '../runtime/titan-production-adapters.js';
import { createOpenAlephTitanAdapter } from '../runtime/openaleph-runtime.js';
import { executeDistributedJob } from '../runtime/distributed-worker-runtime.js';
import { readCappedWorkerJson } from '../runtime/worker-transport.js';
import type { ArtifactTestResult, SandboxExecutor } from '../runtime/solomon-sandbox-verification.js';
import { createSovereignExecutionProposal, executeSovereignProposal, getSovereignExecutionProposal } from '../runtime/sovereign-execution-chain.js';
import type { CodeGenBuildBundle, SolomonRunSnapshot, UserPathSelection } from '../../../contracts/solomon-runtime-architecture.js';
import { performGovernedInternetAcquisition } from '../runtime/internet-governance.js';
import { runtimeResourcesEventsRouter } from './runtime-resources-events.js';

export const solomonRuntimeLoopRouter = Router();
solomonRuntimeLoopRouter.use(runtimeResourcesEventsRouter);
const loop = new SolomonRuntimeLoop();

function requireOwnedRun(req: Parameters<typeof requireBoundTenantIdFromRequest>[0], res: Parameters<typeof requireBoundTenantIdFromRequest>[1], runId: string) {
  const tenantId = requireBoundTenantIdFromRequest(req, res, { includeBody: true, includeQuery: true, guestTenantId: 'primary' });
  const snapshot = loop.get(runId);
  if (snapshot.request.tenantId !== tenantId) throw new Error('RUN_TENANT_ACCESS_DENIED');
  return snapshot;
}

function localCapabilities(): AvailableCapability[] {
  const install = getLocalSolomonEngineInstallation();
  const ready = new Set(install.engines.filter((engine) => engine.state === 'BUNDLED_READY' || engine.state === 'MANAGED_RUNTIME_READY').map((engine) => engine.engineId));
  const capability = (capabilityId: string, label: string, engineIds: string[], purposes: string[], quality: 'STANDARD' | 'HIGH' = 'HIGH'): AvailableCapability => ({
    capabilityId, label, engineIds, available: engineIds.every((engineId) => ready.has(engineId)), local: true, quality, speed: 'BALANCED', privacy: 'LOCAL', purposes,
  });
  return [
    capability('codegen', 'Universal CodeGen', ['codegen.solomon'], ['code application scene automation simulation security']),
    capability('titan-stack', 'Titan Stack', ['titan.stack'], ['test render simulate interactive visual']),
    capability('interactive-runtime', 'Godot interactive runtime', ['spatial.godot'], ['interactive twin simulation physics telemetry']),
    capability('visual-modeling', 'Blender visual modeling', ['titan.blender'], ['model geometry animation render material']),
    capability('investigative-intelligence', 'OpenAleph investigative intelligence', ['intelligence.openaleph'], ['document ingestion entity graph cross reference search osint evidence digital twin security']),
    capability('business', 'Solomon Business package', ['core.orchestration'], ['business merchant crm storefront forecasting operations'], 'STANDARD'),
    capability('security-analysis', 'Security analysis', ['core.governance','titan.stack'], ['security attack threat hardening sandbox'], 'STANDARD'),
  ];
}

async function productionExecutionDependencies() {
  let sandboxTests: ArtifactTestResult[] = [];
  const generate = async (snapshot: SolomonRunSnapshot, selection: UserPathSelection, extraInstructions: string[] = []): Promise<CodeGenBuildBundle> => (await runUniversalCodeGeneration({
    runId: snapshot.request.runId,
    tenantId: snapshot.request.tenantId,
    userId: snapshot.request.userId,
    objective: snapshot.request.objective,
    selection: { ...selection, customInstructions: [...selection.customInstructions, ...extraInstructions] },
    truthConstraints: [
      ...(snapshot.truthEnvelope?.assumptions.map((entry) => `ASSUMPTION${entry.confirmed ? '_CONFIRMED' : ''}: ${entry.statement}`) ?? []),
      ...(snapshot.truthEnvelope?.unknowns.map((entry) => `UNKNOWN${entry.blocking ? '_BLOCKING' : ''}: ${entry.question}`) ?? []),
      ...(snapshot.truthEnvelope?.conflicts.map((entry) => `CONFLICT: ${entry.summary}`) ?? []),
    ],
  })).bundle;
  const sandboxExecutor: SandboxExecutor = async (request) => {
    const job = await executeDistributedJob({ tenantId: loop.get(request.runId).request.tenantId, capability: 'security-sandbox', adapterCandidates: ['HARDENED_CONTAINER','CLOUDFLARE_SANDBOX'], minimumTrust: 'ATTESTED', payload: { request, network: 'DENY', destroyAfterRun: true }, maxAttempts: 2 }, {
      acquireModel: async () => undefined,
      execute: async (worker, adapterId, payload) => {
        const response = await fetch(`${worker.endpoint}/v1/jobs/execute`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ adapterId, tenantId: loop.get(request.runId).request.tenantId, payload }) });
        const body = await readCappedWorkerJson(response);
        // Carry the body on failure so the coordinator drains any sanitized worker signals (agnostic connector).
        if (!response.ok) { const err = new Error(`SANDBOX_WORKER_HTTP_${response.status}`) as Error & { body?: unknown }; err.body = body; throw err; }
        return body;
      },
    });
    if (job.state !== 'COMPLETED' || !job.outputJson) return { status: 'FAILED', outputArtifacts: [], observations: [], elapsedMs: 0, reason: job.error ?? job.state };
    const output = JSON.parse(job.outputJson) as { status?: string; artifacts?: CodeGenBuildBundle['sourceArtifacts']; observations?: string[]; tests?: ArtifactTestResult[]; elapsedMs?: number };
    sandboxTests = Array.isArray(output.tests) ? output.tests : [];
    return { status: output.status === 'PASSED' ? 'PASSED' : 'FAILED', outputArtifacts: Array.isArray(output.artifacts) ? output.artifacts : [], observations: Array.isArray(output.observations) ? output.observations : [], elapsedMs: Number(output.elapsedMs ?? 0), reason: output.status === 'PASSED' ? undefined : 'HARDENED_SANDBOX_DID_NOT_PASS' };
  };
  return {
    generateBundle: (snapshot: SolomonRunSnapshot, selection: UserPathSelection) => generate(snapshot, selection),
    reviseBundle: (snapshot: SolomonRunSnapshot, _bundle: CodeGenBuildBundle, feedback: string[], pass: number) => generate(snapshot, snapshot.selection!, [`Revision pass ${pass}: ${feedback.join('; ')}`]),
    maxBuildPasses: 3,
    titanAdapters: [...createDistributedTitanStackAdapters(), await createOpenAlephTitanAdapter()],
    sandboxExecutor,
    tests: async (snapshot: SolomonRunSnapshot) => {
      const required = snapshot.truthEnvelope?.requiredVerification ?? [];
      return required.map((testId) => sandboxTests.find((entry) => entry.testId === testId) ?? { testId, kind: 'TRUTH_BOUNDARY' as const, required: true, passed: false, evidenceIds: [], detail: 'No evidence-bearing result returned by the hardened sandbox worker.' });
    },
  };
}

solomonRuntimeLoopRouter.get('/architecture', (_req, res) => {
  res.json({ ok: true, data: { graph: buildProgramIntegrationGraph(), capabilityPackages: SOLOMON_CAPABILITY_PACKAGES, installation: getLocalSolomonEngineInstallation() } });
});

solomonRuntimeLoopRouter.get('/status', (_req, res) => {
  const workers = listDistributedWorkers();
  const installation = getLocalSolomonEngineInstallation();
  res.json({ ok: true, data: {
    activeWorkers: workers.filter((entry) => entry.state === 'ONLINE' || entry.state === 'BUSY').length,
    activeJobs: workers.reduce((total, entry) => total + entry.currentJobs, 0),
    readyEngines: installation.engines.filter((entry) => entry.state === 'BUNDLED_READY' || entry.state === 'MANAGED_RUNTIME_READY').length,
    observedAt: new Date().toISOString(),
  } });
});

solomonRuntimeLoopRouter.post('/runs', async (req, res) => {
  try {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const objective = String(body.objective ?? '').trim();
    if (!objective) return res.status(400).json({ ok: false, error: 'OBJECTIVE_REQUIRED' });
    const observations = Array.isArray(body.observations) ? body.observations as ContextObservation[] : [];
    const tenantId = requireBoundTenantIdFromRequest(req, res, { includeBody: true, guestTenantId: 'primary' });
    const internetResearch = body.requestInternet === true && body.internetApproved === true ? async (query: string) => {
      const result = await performGovernedInternetAcquisition({
        url: `https://html.duckduckgo.com/html/?q=${encodeURIComponent(query)}`,
        tenantId,
        userId: String(body.userId ?? 'operator'),
        purpose: `Truth Envelope research for run ${String(body.runId ?? 'new')}`,
        operatorApproved: true,
        targetAcceptedEvidence: 5,
      });
      return (result.sourceRecords ?? (result.sourceRecord ? [result.sourceRecord] : []))
        .filter((source) => source.extractionStatus === 'SOURCE_EXTRACTED')
        .map((source) => ({ sourceId: source.url, statement: source.extractedTextSample, claimKey: `internet:${source.url}`, confidence: .78 }));
    } : undefined;
    const snapshot = await loop.beginGrounded({
      runId: typeof body.runId === 'string' ? body.runId : undefined,
      conversationId: String(body.conversationId ?? `conversation-${Date.now()}`), tenantId, userId: String(body.userId ?? 'operator'),
      objective, inputMode: ['VOICE','TEXT','CAMERA','UPLOAD','TELEMETRY','CONNECTOR'].includes(String(body.inputMode)) ? body.inputMode as never : 'TEXT',
      observations,
      assumptions: Array.isArray(body.assumptions) ? body.assumptions as never : [],
      unknowns: Array.isArray(body.unknowns) ? body.unknowns as never : [],
      requiredVerification: Array.isArray(body.requiredVerification) ? body.requiredVerification.map(String) : ['functional','truth-boundary'],
      capabilities: localCapabilities(),
      requestInternet: body.requestInternet === true,
      internetResearch,
    });
    return res.status(201).json({ ok: true, data: snapshot });
  } catch (error) {
    return res.status(400).json({ ok: false, error: error instanceof Error ? error.message : 'RUN_CREATE_FAILED' });
  }
});

solomonRuntimeLoopRouter.get('/runs/:runId', (req, res) => {
  try { return res.json({ ok: true, data: requireOwnedRun(req, res, req.params.runId) }); }
  catch (error) { return res.status(404).json({ ok: false, error: error instanceof Error ? error.message : 'RUN_NOT_FOUND' }); }
});

solomonRuntimeLoopRouter.post('/runs/:runId/selection', (req, res) => {
  try {
    requireOwnedRun(req, res, req.params.runId);
    const body = (req.body ?? {}) as Record<string, unknown>;
    const proposalId = String(body.proposalId ?? '').trim();
    if (!proposalId) return res.status(400).json({ ok: false, error: 'PROPOSAL_ID_REQUIRED' });
    const snapshot = loop.selectPath({
      runId: req.params.runId, proposalId,
      selectedCapabilityIds: Array.isArray(body.selectedCapabilityIds) ? body.selectedCapabilityIds.map(String) : undefined,
      rejectedCapabilityIds: Array.isArray(body.rejectedCapabilityIds) ? body.rejectedCapabilityIds.map(String) : undefined,
      parameterOverrides: body.parameterOverrides && typeof body.parameterOverrides === 'object' ? body.parameterOverrides as Record<string, unknown> : undefined,
      customInstructions: Array.isArray(body.customInstructions) ? body.customInstructions.map(String) : undefined,
      approved: body.approved === true,
    });
    return res.json({ ok: true, data: snapshot });
  } catch (error) {
    return res.status(400).json({ ok: false, error: error instanceof Error ? error.message : 'SELECTION_FAILED' });
  }
});

solomonRuntimeLoopRouter.post('/runs/:runId/authorization-proposals', (req, res) => {
  try {
    const snapshot = requireOwnedRun(req, res, req.params.runId);
    if (snapshot.phase !== 'GOVERNING' || !snapshot.selection) throw new Error('GOVERNED_SELECTION_REQUIRED');
    const receiptIds = snapshot.truthEnvelope?.contextReceiptIds ?? [];
    const proposal = createSovereignExecutionProposal({
      tenantId: snapshot.request.tenantId,
      operatorId: snapshot.request.userId,
      engineId: 'solomon-universal-runtime',
      intent: snapshot.request.objective,
      evidenceReceiptIds: receiptIds.length ? receiptIds : [snapshot.truthEnvelope?.envelopeId ?? `run:${snapshot.request.runId}`],
      policyDecision: req.body?.governanceApproved === true ? 'ALLOW' : 'DENY',
      policyReceiptId: String(req.body?.policyReceiptId ?? ''),
      recommendation: `Execute selected path ${snapshot.selection.proposalId} through CodeGen, Titan, hardened sandbox, verification, and evidence feedback.`,
      parameters: { runId: snapshot.request.runId, selection: snapshot.selection },
    });
    return res.status(201).json({ ok: true, data: proposal });
  } catch (error) { return res.status(400).json({ ok: false, error: error instanceof Error ? error.message : 'AUTHORIZATION_PROPOSAL_FAILED' }); }
});

solomonRuntimeLoopRouter.post('/runs/:runId/authorization-proposals/:proposalId/execute', async (req, res) => {
  try {
    const snapshot = requireOwnedRun(req, res, req.params.runId);
    const proposal = getSovereignExecutionProposal(snapshot.request.tenantId, req.params.proposalId);
    if (!proposal || proposal.engineId !== 'solomon-universal-runtime' || String(proposal.parameters.runId) !== req.params.runId) return res.status(404).json({ ok: false, error: 'AUTHORIZATION_PROPOSAL_NOT_FOUND' });
    const execution = await executeSovereignProposal(proposal, { signatureBase64: String(req.body?.signatureBase64 ?? ''), publicKeyPem: String(req.body?.publicKeyPem ?? ''), authorizationReceiptId: String(req.body?.authorizationReceiptId ?? '') }, async () => {
      const completed = await loop.executeSelected(req.params.runId, await productionExecutionDependencies());
      return completed as unknown as Record<string, unknown>;
    });
    return res.status(execution.status === 'COMPLETED' ? 200 : 403).json({ ok: execution.status === 'COMPLETED', data: execution });
  } catch (error) { return res.status(400).json({ ok: false, error: error instanceof Error ? error.message : 'AUTHORIZED_EXECUTION_FAILED' }); }
});

solomonRuntimeLoopRouter.post('/runs/:runId/revisions', (req, res) => {
  try {
    requireOwnedRun(req, res, req.params.runId);
    const body = (req.body ?? {}) as Record<string, unknown>;
    const requestedChanges = Array.isArray(body.requestedChanges) ? body.requestedChanges.map(String) : [];
    return res.json({ ok: true, data: loop.requestRevision(req.params.runId, requestedChanges, localCapabilities()) });
  } catch (error) {
    return res.status(400).json({ ok: false, error: error instanceof Error ? error.message : 'REVISION_FAILED' });
  }
});

solomonRuntimeLoopRouter.post('/runs/:runId/manipulations', (req, res) => {
  try {
    requireOwnedRun(req, res, req.params.runId);
    const body = (req.body ?? {}) as Record<string, unknown>;
    const result = applyVoiceManipulation({
      request: {
        runId: req.params.runId,
        utterance: String(body.utterance ?? ''),
        entityReference: String(body.entityReference ?? ''),
        propertyId: String(body.propertyId ?? ''),
        value: body.value,
        actorId: String(body.actorId ?? 'operator'),
      },
      scene: body.scene as SolomonSceneManifest,
      twin: body.twin as DigitalTwinKernel,
    });
    const runtime = loop.requestRevision(req.params.runId, [result.evidenceSummary], localCapabilities());
    return res.json({ ok: true, data: { manipulation: result, runtime } });
  } catch (error) {
    return res.status(400).json({ ok: false, error: error instanceof Error ? error.message : 'MANIPULATION_FAILED' });
  }
});

solomonRuntimeLoopRouter.post('/runs/:runId/complete', (req, res) => {
  try { requireOwnedRun(req, res, req.params.runId); return res.json({ ok: true, data: loop.complete(req.params.runId) }); }
  catch (error) { return res.status(400).json({ ok: false, error: error instanceof Error ? error.message : 'COMPLETION_FAILED' }); }
});
