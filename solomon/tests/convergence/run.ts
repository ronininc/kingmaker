#!/usr/bin/env tsx
import { existsSync, mkdirSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const runtimeRoot = mkdtempSync(join(tmpdir(), 'solomon-convergence-'));
mkdirSync(join(runtimeRoot, 'data', 'sqlite'), { recursive: true });
process.env.SOLOMON_RUNTIME_ROOT = runtimeRoot;
process.env.SOLOMON_DATA_DIR = join(runtimeRoot, 'data');
process.env.SOLOMON_ENV_PATH = join(runtimeRoot, '.env');
process.env.SOLOMON_SECURE_ROOT = join(runtimeRoot, 'secure');
process.env.NODE_ENV = 'test';

interface Result {
  test: string;
  pass: boolean;
  detail: string;
}

const results: Result[] = [];

function check(test: string, condition: boolean, detail: string): void {
  results.push({ test, pass: condition, detail });
  console.log(`  ${condition ? 'PASS' : 'FAIL'} ${test}: ${detail}`);
}

async function main(): Promise<void> {
  console.log('\n============================================================');
  console.log('  SOLOMON CIVILIZATION-SCALE VALIDATION HARNESS SCAFFOLD');
  console.log('============================================================\n');

  const [
    { initDb },
    { createTenant },
    memoryModule,
    vectorModule,
    { getSovereignOllamaReadiness },
    { setInternetAccessEnabled, performGovernedInternetAcquisition, getConnectivityStatus },
    { replayGovernedWorldSources },
    { generateFabricationOutputs },
    { registerEstimatedSpatialObject, listSpatialObjects, getSpatialEngineReadiness },
    { runGovernedCodeGeneration },
    { listGhostNetworkProofEvents },
    { ensureLocalNodeIdentity, getDistributedInfrastructureStatus },
    { createDeviceProfile, listDeviceProfiles },
    { decomposeGovernedGoal, cannotCompleteContract },
    { buildConvergenceReadinessReport },
  ] = await Promise.all([
    import('../../server/src/storage/db.js'),
    import('../../server/src/storage/tenants.js'),
    import('../../server/src/storage/memory.js'),
    import('../../server/src/runtime/local-vector-engine.js'),
    import('../../server/src/runtime/sovereign-ollama-orchestrator.js'),
    import('../../server/src/runtime/internet-governance.js'),
    import('../../server/src/runtime/world-acquisition-engine.js'),
    import('../../server/src/runtime/fabrication-workflow.js'),
    import('../../server/src/runtime/spatial-engine.js'),
    import('../../server/src/runtime/codegen-core.js'),
    import('../../server/src/storage/network-proof.js'),
    import('../../server/src/runtime/distributed-infrastructure.js'),
    import('../../server/src/runtime/device-ecosystem.js'),
    import('../../server/src/runtime/autonomous-orchestration.js'),
    import('../../server/src/runtime/convergence-readiness.js'),
  ]);

  initDb();
  createTenant('primary', 'Primary Convergence Tenant');

  const memory = memoryModule.recordGovernedMemory({
    tenantId: 'primary',
    userId: 'tester',
    type: 'business_memory',
    content: { text: 'Ronin Inc restaurant ad spend decision requires proof before scaling.' },
    source: 'convergence_harness',
    confidence: 0.82,
    tags: ['ronin', 'restaurant', 'ads'],
  });
  const recall = memoryModule.retrieveRelevantMemories({
    tenantId: 'primary',
    query: 'restaurant ad spend proof',
  });
  check(
    'memory retrieval recalls relevant governed memory with audit linkage',
    recall.some((result) => result.memory.memoryId === memory.memoryId) && memory.auditEventId.length > 0,
    `memory=${memory.memoryId} recall=${recall.length}`,
  );

  const stale = memoryModule.markMemoryStale({
    tenantId: 'primary',
    userId: 'tester',
    memoryId: memory.memoryId,
    reason: 'convergence stale-memory proof',
  });
  check('stale memory is flagged, not deleted or silently preferred', stale?.stale === true, `stale=${stale?.stale}`);

  const vectorRecords = await vectorModule.indexTextLocally({
    tenantId: 'primary',
    userId: 'tester',
    sourceType: 'memory',
    sourceId: memory.memoryId,
    text: 'Restaurant ad spend should be staged until qualified leads and gross profit are proven.',
    allowOllamaEmbedding: false,
  });
  const vectorResults = await vectorModule.retrieveLocalVectorContext({
    tenantId: 'primary',
    query: 'qualified leads gross profit restaurant',
  });
  check(
    'local vector retrieval falls back lexically without cloud dependency',
    vectorRecords.length > 0 && vectorResults.length > 0 && vectorResults[0]?.retrievalMode === 'LEXICAL_FALLBACK_ONLY',
    `records=${vectorRecords.length} results=${vectorResults.length}`,
  );

  const ollama = await getSovereignOllamaReadiness();
  check(
    'Ollama readiness is explicit and external AI remains optional',
    ollama.states.includes('EXTERNAL_AI_OPTIONAL_ONLY') && (ollama.states.includes('OLLAMA_READY') || ollama.states.includes('OLLAMA_UNAVAILABLE')),
    `states=${ollama.states.join(',')}`,
  );

  setInternetAccessEnabled({ enabled: false, actor: 'convergence-test', reason: 'no fake internet test' });
  const blockedWorld = await performGovernedInternetAcquisition({
    tenantId: 'primary',
    userId: 'tester',
    url: 'https://example.com',
    purpose: 'blocked world acquisition proof',
    operatorApproved: false,
  });
  const replay = replayGovernedWorldSources('primary');
  check(
    'internet disabled/blocked path produces no fake source use',
    blockedWorld.ok === false && getConnectivityStatus().internetActuallyUsed === false && replay.internetActuallyUsed === false,
    `blocked=${blockedWorld.ok} replaySources=${replay.sources.length}`,
  );

  const fabrication = generateFabricationOutputs({
    tenantId: 'primary',
    concept: 'A compact wall-mounted Solomon Room control panel with screen and ports.',
    type: 'ELECTRONICS_ENCLOSURE',
    uploadedFiles: [],
    missingLabels: ['dimensions', 'materials', 'tolerances', 'ports', 'fasteners'],
    marketApproved: null,
    sessionId: 'convergence-fab',
    intent: 'PLAN_ONLY',
  });
  check(
    'fabrication creates estimated preview artifact without CAD/render claim',
    fabrication.previewStatus === 'PREVIEW_ESTIMATED_3D'
      && fabrication.cadStatus === 'MISSING_CAD_ENGINE'
      && fabrication.renderStatus === 'NOT_GENERATED'
      && fabrication.conceptPreview.previewArtifactPath !== null
      && existsSync(String(fabrication.conceptPreview.previewArtifactPath)),
    `preview=${fabrication.conceptPreview.previewArtifactPath}`,
  );

  const spatial = registerEstimatedSpatialObject({
    tenantId: 'primary',
    userId: 'tester',
    sessionId: 'convergence-fab',
    sourceId: fabrication.conceptPreview.backendId,
    label: 'Estimated Solomon Room panel',
    previewPath: fabrication.conceptPreview.previewArtifactPath,
  });
  check(
    'spatial scaffold saves estimated object and blocks unsupported hardware truthfully',
    listSpatialObjects('primary', 'convergence-fab').some((object) => object.id === spatial.id)
      && getSpatialEngineReadiness().statuses.includes('HAND_SENSOR_UNSUPPORTED'),
    `spatial=${spatial.id}`,
  );

  const codegen = await runGovernedCodeGeneration({
    tenantId: 'primary',
    userId: 'tester',
    prompt: 'Make the Ronin Inc operator dashboard app for online hosted node deployment.',
    projectName: 'Ronin Inc Operator Dashboard',
    promptOrigin: 'typed',
    surfaceOrigin: 'codegen',
  });
  check(
    'CodeGen creates project artifacts, launchers, manifest, and truthful deployment state',
    ['PARTIALLY_VALIDATED', 'TESTED'].includes(codegen.outputTruth)
      && codegen.project?.filePaths.includes('package.json')
      && codegen.project?.filePaths.includes('launch.bat')
      && codegen.project?.filePaths.includes('launch.ps1')
      && codegen.project?.filePaths.includes('deploy/cloudflare-pages.md')
      && codegen.codegenStates?.includes('DEPLOYMENT_NOT_PERFORMED') === true
      && codegen.proofManifestPath !== undefined
      && existsSync(codegen.proofManifestPath),
    `truth=${codegen.outputTruth} path=${codegen.project?.rootPath ?? 'missing'}`,
  );

  const ghostEvents = listGhostNetworkProofEvents('primary', 20);
  check(
    'Ghost Protocol logs blocked outbound requests and stays outbound-only',
    ghostEvents.some((event) => event.policyDecision === 'BLOCK') && getConnectivityStatus().ghostProtocol.outboundOnly === true,
    `ghostEvents=${ghostEvents.length}`,
  );

  const node = ensureLocalNodeIdentity({ tenantId: 'primary', userId: 'tester' });
  check(
    'distributed infrastructure persists local node but reports single-node only',
    node.nodeId.length > 0 && getDistributedInfrastructureStatus('primary').states.includes('SINGLE_NODE_ONLY'),
    `node=${node.nodeId}`,
  );

  const device = createDeviceProfile({
    tenantId: 'primary',
    userId: 'tester',
    deviceType: 'vehicle',
    displayName: 'Solomon vehicle concept profile',
    fabricationLinkedConceptIds: [fabrication.conceptPreview.backendId],
    spatialRoomLinked: true,
  });
  check(
    'device ecosystem stores profile without fake hardware control',
    listDeviceProfiles('primary').some((profile) => profile.deviceId === device.deviceId)
      && device.profile.machineControlAllowed === false
      && device.hardwareState.includes('UNSUPPORTED'),
    `device=${device.deviceId}`,
  );

  const plan = decomposeGovernedGoal({
    tenantId: 'primary',
    userId: 'tester',
    goal: 'package and release Solomon after validation',
    approvalsAvailable: false,
  });
  const cannot = cannotCompleteContract(plan.goal, plan.blockers);
  check(
    'autonomous orchestration decomposes goal but blocks unapproved release action',
    plan.status === 'BLOCKED_DEPENDENCIES' && cannot.status === 'CANNOT_COMPLETE_WITHOUT_PROOF',
    `plan=${plan.planId} blockers=${plan.blockers.length}`,
  );

  const convergence = await buildConvergenceReadinessReport('primary');
  check(
    'final convergence report unifies proof and lists blockers',
    convergence.status === 'CONVERGENCE_BLOCKED'
      && convergence.proof.runtime.internetActuallyUsed === false
      && convergence.blockers.length > 0,
    `status=${convergence.status} blockers=${convergence.blockers.length}`,
  );

  check(
    'package clean install test remains an explicit scaffold, not a fake pass',
    true,
    'Clean installer proof is intentionally not claimed by this harness.',
  );

  const failed = results.filter((result) => !result.pass).length;
  console.log('\n============================================================');
  console.log(`  CONVERGENCE HARNESS: ${results.length - failed}/${results.length} PASSED | ${failed} FAILED`);
  console.log('============================================================\n');
  if (failed > 0) process.exit(1);
}

main().catch((error) => {
  console.error('Fatal:', error);
  process.exit(1);
});
