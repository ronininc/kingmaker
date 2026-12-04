#!/usr/bin/env tsx
import { existsSync, mkdirSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const runtimeRoot = mkdtempSync(join(tmpdir(), 'solomon-sovereign-foundation-'));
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
  console.log('  SOLOMON SOVEREIGN FOUNDATION VALIDATION');
  console.log('============================================================\n');

  const [
    { initDb, getGovernanceStorage },
    { createTenant },
    { recordGovernedMemory, listGovernedMemory },
    { setInternetAccessEnabled, assertInternetAllowed, performGovernedInternetAcquisition, getConnectivityStatus },
    { listGhostNetworkProofEvents },
    { generateFabricationOutputs },
    { runGovernedCodeGeneration },
    { getOllamaLocalProviderStatus },
    { getRuntimePreferences },
    { createInquiryPipelineState },
  ] = await Promise.all([
    import('../../server/src/storage/db.js'),
    import('../../server/src/storage/tenants.js'),
    import('../../server/src/storage/memory.js'),
    import('../../server/src/runtime/internet-governance.js'),
    import('../../server/src/storage/network-proof.js'),
    import('../../server/src/runtime/fabrication-workflow.js'),
    import('../../server/src/runtime/codegen-core.js'),
    import('../../server/src/runtime/ollama-local-provider.js'),
    import('../../server/src/runtime/runtime-preferences.js'),
    import('../../server/src/runtime/governed-inquiry-pipeline.js'),
  ]);

  initDb();
  createTenant('primary', 'Primary Sovereign Tenant');

  const memory = recordGovernedMemory({
    tenantId: 'primary',
    userId: 'tester',
    type: 'business_memory',
    content: { note: 'Restaurant context is stored as governed memory.' },
    source: 'sovereign_foundation_test',
    confidence: 0.8,
    tags: ['test'],
  });
  const memories = listGovernedMemory({ tenantId: 'primary', type: 'business_memory' });
  check('memory records are durable and audit-linked', memories.some((entry) => entry.memoryId === memory.memoryId) && memory.auditEventId.length > 0, `memory=${memory.memoryId}`);

  setInternetAccessEnabled({ enabled: false, actor: 'sovereign-test', reason: 'internet disabled test' });
  let blocked = false;
  try {
    assertInternetAllowed('https://example.com', 'disabled internet test');
  } catch {
    blocked = true;
  }
  check('internet disabled produces no fetch permission', blocked, `blocked=${blocked}`);

  getRuntimePreferences();
  getGovernanceStorage().write('seedLegacyUnsupportedInternetMode', (db) => {
    db.prepare('UPDATE runtime_preferences SET internetMode = ? WHERE id = ?').run('ONLINE_ENABLED', 'runtime');
  });
  const preferences = getRuntimePreferences();
  const pipeline = createInquiryPipelineState('LOCAL_ONLY');
  check(
    'legacy ONLINE_ENABLED runtime preference is ignored fail-closed',
    preferences.internetMode === 'LOCAL_ONLY' && pipeline.internetMode === 'LOCAL_ONLY',
    `preference=${preferences.internetMode} pipeline=${pipeline.internetMode}`,
  );

  const blockedProof = await performGovernedInternetAcquisition({
    url: 'https://example.com',
    tenantId: 'primary',
    userId: 'tester',
    purpose: 'blocked acquisition test',
    operatorApproved: false,
  });
  const ghostEvents = listGhostNetworkProofEvents('primary', 10);
  check(
    'Ghost Protocol logs blocked outbound without claiming internet use',
    blockedProof.ok === false && blockedProof.sourceRecord === null && ghostEvents.some((event) => event.policyDecision === 'BLOCK'),
    `ok=${blockedProof.ok} events=${ghostEvents.length}`,
  );
  check('connectivity status remains local without source proof', getConnectivityStatus().internetActuallyUsed === false, `online=${getConnectivityStatus().onlineMode}`);

  const fabrication = generateFabricationOutputs({
    tenantId: 'primary',
    concept: 'A countertop modular espresso accessory with a small display and mount points.',
    type: 'MECHANICAL_PART',
    uploadedFiles: [],
    missingLabels: ['dimensions', 'materials', 'mounting points'],
    marketApproved: null,
    sessionId: 'sovereign-preview-test',
    intent: 'PLAN_ONLY',
  });
  check(
    'fabrication saves estimated preview artifact without CAD/render claim',
    fabrication.previewStatus === 'PREVIEW_ESTIMATED_3D'
      && fabrication.artifactProof.verifiedArtifactExists === false
      && fabrication.conceptPreview.previewArtifactPath !== null
      && existsSync(String(fabrication.conceptPreview.previewArtifactPath))
      && fabrication.cadStatus === 'MISSING_CAD_ENGINE'
      && fabrication.renderStatus === 'NOT_GENERATED',
    `preview=${fabrication.conceptPreview.previewArtifactPath}`,
  );

  const codegen = await runGovernedCodeGeneration({
    tenantId: 'primary',
    userId: 'tester',
    prompt: 'make the Ronin Inc operator dashboard app for online hosted node deployment with a Cloudflare deployable download page',
    projectName: 'Ronin Inc Operator Dashboard',
    promptOrigin: 'typed',
    surfaceOrigin: 'codegen',
  });
  check(
    'CodeGen creates inspectable Cloudflare-ready artifact scaffold and launchers',
    ['PARTIALLY_VALIDATED', 'TESTED'].includes(codegen.outputTruth)
      && codegen.project?.filePaths.includes('package.json')
      && codegen.project?.filePaths.includes('launch.bat')
      && codegen.project?.filePaths.includes('launch.ps1')
      && codegen.project?.filePaths.includes('launch-dev.bat')
      && codegen.project?.filePaths.includes('launch-dev.ps1')
      && codegen.project?.filePaths.includes('deploy/cloudflare-pages.md')
      && codegen.project?.filePaths.includes('.env.example')
      && codegen.proofManifestPath !== undefined
      && existsSync(codegen.proofManifestPath),
    `truth=${codegen.outputTruth} path=${codegen.project?.rootPath ?? 'missing'}`,
  );

  const ollama = await getOllamaLocalProviderStatus();
  check('Ollama status check is fail-closed and non-crashing', typeof ollama.ok === 'boolean' && ollama.endpoint.length > 0, `ok=${ollama.ok} endpoint=${ollama.endpoint}`);

  setInternetAccessEnabled({ enabled: false, actor: 'sovereign-test', reason: 'restore local-only after tests' });

  const failed = results.filter((result) => !result.pass).length;
  console.log('\n============================================================');
  console.log(`  SOVEREIGN FOUNDATION: ${results.length - failed}/${results.length} PASSED | ${failed} FAILED`);
  console.log('============================================================\n');
  if (failed > 0) process.exit(1);
}

main().catch((error) => {
  console.error('Fatal:', error);
  process.exit(1);
});
