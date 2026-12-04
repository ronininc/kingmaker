import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const root = process.cwd();
const healthTarget = process.env.SOLOMON_HEALTH_URL ?? 'http://127.0.0.1:3001/api/health';
const reportOnly = process.argv.includes('--report-only') || process.env.SOLOMON_READINESS_REPORT_ONLY === '1';
const targetProfileArg = process.argv.find((arg) => arg.startsWith('--profile='))?.split('=')[1];
const targetProfile = (targetProfileArg || process.env.SOLOMON_READINESS_TARGET_PROFILE || 'public-release').trim();
const forcedReleaseBlockers = (process.env.SOLOMON_READINESS_FORCE_BLOCKERS ?? '')
  .split(',')
  .map((value) => value.trim())
  .filter(Boolean);
const requiredCapabilities = [
  'BUSINESS_SCALING',
  'ENGINEERING_EXECUTION',
  'GENERAL_IDEA_TO_EXECUTION',
  'FABRICATION_CORE',
  'CODE_GENERATION_CORE',
  'CONNECTOR_MANAGEMENT',
  'AUDIT_REPLAY',
  'RELEASE_MANAGEMENT',
  'TECHNOLOGICAL_SOVEREIGNTY',
  'ENGINEERING_ORCHESTRATION',
  'ORGANIZATIONAL_AMPLIFICATION',
  'HUMAN_CAPABILITY_EXPANSION',
  'SESSION_HISTORY',
  'ASK_SOLOMON',
  'MULTI_MODAL_CONTEXT',
  'RELEASE_VALIDATION',
  'INFRASTRUCTURE_SURVIVABILITY',
];

function read(relativePath) {
  return fs.readFileSync(path.join(root, relativePath), 'utf8');
}

function exists(relativePath) {
  return fs.existsSync(path.join(root, relativePath));
}

function countMatches(text, pattern) {
  return [...text.matchAll(pattern)].length;
}

function gitOutput(args) {
  try {
    return execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
  } catch {
    return '';
  }
}

function npmAuditSummary(args) {
  let output = '';
  try {
    const command = process.platform === 'win32' ? 'cmd.exe' : 'npm';
    const commandArgs = process.platform === 'win32'
      ? ['/c', 'npm', ...args, 'audit', '--json']
      : [...args, 'audit', '--json'];
    output = execFileSync(command, commandArgs, {
      cwd: root,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  } catch (error) {
    output = String(error.stdout ?? '');
  }
  try {
    const parsed = JSON.parse(output);
    return parsed.metadata?.vulnerabilities ?? { total: 0, moderate: 0, high: 0, critical: 0 };
  } catch {
    return { total: 1, moderate: 0, high: 1, critical: 0 };
  }
}

function readProof(relativePath, passStatus) {
  const proofPath = path.join(root, relativePath);
  if (!fs.existsSync(proofPath)) {
    return { present: false, pass: false, status: 'MISSING', path: proofPath, blocker: 'proof file missing' };
  }
  try {
    const parsed = JSON.parse(fs.readFileSync(proofPath, 'utf8'));
    return {
      present: true,
      pass: parsed.status === passStatus,
      status: parsed.status ?? 'UNKNOWN',
      path: proofPath,
      blocker: parsed.blocker ?? parsed.proofGap ?? '',
    };
  } catch (error) {
    return { present: true, pass: false, status: 'UNKNOWN', path: proofPath, blocker: `proof unreadable: ${error.message}` };
  }
}

function readJsonProof(relativePath) {
  const proofPath = path.join(root, relativePath);
  if (!fs.existsSync(proofPath)) {
    return { present: false, status: 'MISSING', path: proofPath, parsed: null, blocker: 'proof file missing' };
  }
  try {
    const parsed = JSON.parse(fs.readFileSync(proofPath, 'utf8'));
    return {
      present: true,
      status: parsed.status ?? 'UNKNOWN',
      path: proofPath,
      parsed,
      blocker: parsed.blocker ?? (Array.isArray(parsed.blockers) ? parsed.blockers.join('; ') : ''),
    };
  } catch (error) {
    return { present: true, status: 'UNKNOWN', path: proofPath, parsed: null, blocker: `proof unreadable: ${error.message}` };
  }
}

async function fetchJson(url) {
  return new Promise((resolve) => {
    const request = http.get(url, { timeout: 900 }, (response) => {
      const chunks = [];
      response.on('data', (chunk) => chunks.push(chunk));
      response.on('end', () => {
        try {
          resolve({ ok: true, status: response.statusCode, body: JSON.parse(Buffer.concat(chunks).toString('utf8')) });
        } catch {
          resolve({ ok: false, status: response.statusCode, body: null });
        }
      });
    });
    request.on('timeout', () => request.destroy(new Error('timeout')));
    request.on('error', (error) => resolve({ ok: false, status: 0, error: error.message }));
  });
}

const buildIdentityPath = path.join(root, 'solomon-build.json');
const buildIdentity = fs.existsSync(buildIdentityPath)
  ? JSON.parse(fs.readFileSync(buildIdentityPath, 'utf8'))
  : { buildId: 'unknown', runtimeMode: 'unknown' };

const taxonomySource = read('server/src/runtime/capability-taxonomy.ts');
const contractsLoaded = [
  'governed_business_decision',
  'engineering_execution_plan',
  'ask_solomon_response',
  'session_history_record',
  'image_reference_response',
  'packaged_smoke_result',
].every((id) => taxonomySource.includes(id));
const taxonomyLoaded = requiredCapabilities.every((id) => taxonomySource.includes(`'${id}'`));

const indexSource = read('server/src/index.ts');
const evaluateSource = read('server/src/routes/evaluate.ts');
const ledgerSource = read('server/src/storage/ledger.ts');
const governanceStorageSource = exists('server/src/storage/governance-storage.ts') ? read('server/src/storage/governance-storage.ts') : '';
const appApiSource = read('app/src/lib/api.ts');
const askSource = exists('app/src/components/AskSolomonGlobal.tsx') ? read('app/src/components/AskSolomonGlobal.tsx') : '';
const uploadSource = read('server/src/routes/uploads.ts');
const dbSource = read('server/src/storage/db.ts');
const memoryRouteSource = exists('server/src/routes/memory.ts') ? read('server/src/routes/memory.ts') : '';
const knowledgeSource = exists('server/src/runtime/knowledge-engine.ts') ? read('server/src/runtime/knowledge-engine.ts') : '';
const knowledgeRouteSource = exists('server/src/routes/knowledge.ts') ? read('server/src/routes/knowledge.ts') : '';
const continuityRouteSource = exists('server/src/routes/continuity.ts') ? read('server/src/routes/continuity.ts') : '';
const internetSource = read('server/src/runtime/internet-governance.ts');
const networkProofSource = exists('server/src/storage/network-proof.ts') ? read('server/src/storage/network-proof.ts') : '';
const vectorSource = exists('server/src/runtime/local-vector-engine.ts') ? read('server/src/runtime/local-vector-engine.ts') : '';
const ollamaOrchestratorSource = exists('server/src/runtime/sovereign-ollama-orchestrator.ts') ? read('server/src/runtime/sovereign-ollama-orchestrator.ts') : '';
const worldAcquisitionSource = exists('server/src/runtime/world-acquisition-engine.ts') ? read('server/src/runtime/world-acquisition-engine.ts') : '';
const fabricationPreviewSource = read('server/src/runtime/fabrication-preview-engine.ts');
const fabricationWorkflowSource = read('server/src/runtime/fabrication-workflow.ts');
const spatialSource = exists('server/src/runtime/spatial-engine.ts') ? read('server/src/runtime/spatial-engine.ts') : '';
const distributedSource = exists('server/src/runtime/distributed-infrastructure.ts') ? read('server/src/runtime/distributed-infrastructure.ts') : '';
const deviceSource = exists('server/src/runtime/device-ecosystem.ts') ? read('server/src/runtime/device-ecosystem.ts') : '';
const orchestrationSource = exists('server/src/runtime/autonomous-orchestration.ts') ? read('server/src/runtime/autonomous-orchestration.ts') : '';
const convergenceSource = exists('server/src/runtime/convergence-readiness.ts') ? read('server/src/runtime/convergence-readiness.ts') : '';
const convergenceHarnessSource = exists('tests/convergence/run.ts') ? read('tests/convergence/run.ts') : '';
const rootPackage = JSON.parse(read('package.json'));
const gitStatus = gitOutput(['status', '--short', '--ignored']);
const stagedNames = gitOutput(['diff', '--cached', '--name-only']);
const trackedNames = gitOutput(['ls-files']);
const generatedStagedPattern = /(^|\/)(node_modules|dist|build|\.test-runtime|data|server\/data|CUSTOMER_DEPLOY|SOLOMON_BACKUP|diagnostics|phase\d*_clean_install)|\.exe$|\.db$|\.sqlite$|\.env$/m;
const generatedTrackedPattern = /(^|\/)(node_modules|app\/dist\/|server\/dist\/|desktop\/dist\/|desktop\/build\/|\.test-runtime|data\/|server\/data\/)|\.exe$|\.db$|\.sqlite$|\.bak\d*$|\.BACKUP-|(^|\/)\.env$/m;
const secretTrackedPattern = /(^|\/)\.env$|API_KEY\s*=|SECRET\s*=|PRIVATE_KEY\s*=/m;

const directEvaluatePosts = countMatches(indexSource, /app\.post\(\s*['"`]\/api\/evaluate['"`]/g);
const routerEvaluatePosts = countMatches(evaluateSource, /evaluateRouter\.post\(\s*['"`]\/['"`]/g);
const health = await fetchJson(healthTarget);
const repoHygienePass = exists('.gitignore') && !generatedStagedPattern.test(stagedNames);
const sourceGovernancePass = repoHygienePass && !generatedTrackedPattern.test(trackedNames) && !secretTrackedPattern.test(trackedNames);
const memoryReady = dbSource.includes('governed_memory') && indexSource.includes('/api/memory') && memoryRouteSource.includes('recordGovernedMemory');
const memoryGraphReady = dbSource.includes('governed_memory_entities') && memoryRouteSource.includes('/retrieve') && memoryRouteSource.includes('/stale');
const phase2KnowledgeReady = knowledgeSource.includes('searchKnowledge')
  && knowledgeSource.includes('recordKnowledgeFromFile')
  && knowledgeRouteSource.includes('/search')
  && indexSource.includes('/api/knowledge');
const phase2ContinuityReady = continuityRouteSource.includes('projectStateRouter')
  && continuityRouteSource.includes('decisionLineageRouter')
  && indexSource.includes('/api/project-state')
  && indexSource.includes('/api/decision-lineage');
const internetReady = internetSource.includes('performGovernedInternetAcquisition') && networkProofSource.includes('internet_source_records');
const worldAcquisitionReady = worldAcquisitionSource.includes('acquireGovernedWorldContext') && worldAcquisitionSource.includes('replayGovernedWorldSources');
const vectorReady = vectorSource.includes('LEXICAL_FALLBACK_ONLY') && dbSource.includes('local_vector_index');
const ollamaReady = ollamaOrchestratorSource.includes('EXTERNAL_AI_OPTIONAL_ONLY') && ollamaOrchestratorSource.includes('qwen2.5-coder:7b');
const ghostReady = internetSource.includes('Watchdog Ghost Protocol') && networkProofSource.includes('ghost_network_events');
const fabricationPreviewReady = fabricationWorkflowSource.includes('estimated-concept-preview.svg')
  && fabricationPreviewSource.includes('Estimated concept preview only. Not CAD. Not manufacturing-ready.');
const spatialReady = spatialSource.includes('SPATIAL_SCAFFOLD_READY') && spatialSource.includes('HAND_SENSOR_UNSUPPORTED');
const distributedReady = distributedSource.includes('SINGLE_NODE_ONLY') && distributedSource.includes('NODE_SYNC_UNPROVEN');
const deviceReady = deviceSource.includes('machineControlAllowed: false') && deviceSource.includes('PROFILE_ONLY');
const orchestrationReady = orchestrationSource.includes('CANNOT_COMPLETE_WITHOUT_PROOF') && orchestrationSource.includes('approval');
const convergenceReady = convergenceSource.includes('CONVERGENCE_BLOCKED') && convergenceSource.includes('UnifiedProofObject');
const validationHarnessReady = convergenceHarnessSource.includes('no fake source use') && convergenceHarnessSource.includes('package clean install test remains an explicit scaffold');
const manifestScriptsReady = ['solomon:manifest:source', 'solomon:manifest:dependencies', 'solomon:manifest:artifacts']
  .every((script) => rootPackage.scripts?.[script]);
const dependencyRiskRegisterReady = exists('docs/security/dependency-risk-register.json');
const cleanInstallProof = readProof('.test-runtime/proofs/clean-install-report.json', 'CLEAN_INSTALL_PASS');
const cleanInstallJsonProof = readJsonProof('.test-runtime/proofs/clean-install-report.json');
const internetFetchProof = readProof('.test-runtime/proofs/internet-fetch-proof.json', 'INTERNET_READY');
const uiVisualQaProof = readProof('.test-runtime/proofs/ui-visual-qa-report.json', 'UI_VISUAL_QA_PASS');
const auditIntegrityProof = readProof('.test-runtime/proofs/audit-integrity-proof.json', 'AUDIT_INTEGRITY_PASS');
const deploymentRuntimeProof = readProof('.test-runtime/proofs/deployment-runtime-proof.json', 'DEPLOYMENT_RUNTIME_PROOF_PASS');
const dataLeakageProof = readProof('.test-runtime/proofs/data-leakage-proof.json', 'DATA_LEAKAGE_PROOF_PASS');
const primaryConstantAuditProof = readProof('.test-runtime/proofs/primary-constant-audit.json', 'PRIMARY_CONSTANT_AUDIT_PASS');
const signingReadinessProof = readJsonProof('.test-runtime/proofs/signing-readiness-proof.json');
const publicSaasReadinessProof = readJsonProof('.test-runtime/proofs/public-saas-readiness-proof.json');
const loopbackExposureProof = readJsonProof('.test-runtime/proofs/loopback-exposure-proof.json');
const localFlagshipPilotProof = readJsonProof('.test-runtime/proofs/local-flagship-pilot-proof.json');
const onlineValidationProof = readJsonProof('.test-runtime/proofs/online-validation-proof.json');
const codegenRunnableProof = readJsonProof('.test-runtime/proofs/codegen-runnable-proof.json');
// Scanning codegen-core's own source text for filenames proved only that the file MENTIONS them —
// never that an artifact was generated. The runnable proof is the only real result for this verdict.
const codegenArtifactReady = codegenRunnableProof.status === 'CODEGEN_RUNNABLE_PROOF_PASS';
const fabricationBoundaryProof = readJsonProof('.test-runtime/proofs/fabrication-execution-boundary-proof.json');
const nodeGenerationProof = readJsonProof('.test-runtime/proofs/node-generation-governance-proof.json');
const cleanInstallAcceptance = cleanInstallJsonProof.parsed?.checks?.acceptance ?? {};
const noDataNativeInternetReady = cleanInstallProof.pass && cleanInstallAcceptance.nativeInternetQuestion === true;
const noDataCustomerValueReady = cleanInstallProof.pass
  && cleanInstallAcceptance.concreteDecision === true
  && noDataNativeInternetReady;
const nativeInternetRetrievalLane = internetFetchProof.pass && noDataNativeInternetReady ? 'PASS' : 'FAIL';
const localGovernedReasoningLane = cleanInstallProof.pass && cleanInstallAcceptance.concreteDecision === true ? 'PASS' : 'FAIL';
const externalProviderReasoningLane = onlineValidationProof.parsed?.proofLanes?.externalProviderReasoning === 'PASS'
  ? 'PASS'
  : 'CONFIG_HOLD';
const signedReleaseReady = signingReadinessProof.parsed?.signedReleaseReady === true
  && signingReadinessProof.status === 'SIGNED_RELEASE_READY';
const publicSaasReady = publicSaasReadinessProof.parsed?.publicSaasReady === true
  && publicSaasReadinessProof.status === 'PUBLIC_SAAS_READY';
const publicSaasBlockers = Array.isArray(publicSaasReadinessProof.parsed?.blockers)
  ? publicSaasReadinessProof.parsed.blockers.map((item) => String(item))
  : [];
const loopbackExposureReady = loopbackExposureProof.parsed?.loopbackOnly === true
  && loopbackExposureProof.status === 'LOOPBACK_EXPOSURE_PASS';
const localCustomerReleaseReady = cleanInstallProof.pass
  && noDataNativeInternetReady
  && deploymentRuntimeProof.pass
  && dataLeakageProof.pass
  && primaryConstantAuditProof.pass
  && loopbackExposureReady;
const localFlagshipPilotReady = localFlagshipPilotProof.status === 'LOCAL_FLAGSHIP_PILOT_PROOF_PASS'
  && localFlagshipPilotProof.parsed?.localPilotReady === true
  && Array.isArray(localFlagshipPilotProof.parsed?.checks)
  && localFlagshipPilotProof.parsed.checks.length >= 11
  && localFlagshipPilotProof.parsed.checks.every((check) => check?.status === 'PASS' && check?.passed === true)
  && localFlagshipPilotProof.parsed?.qualifiedArtifact?.buildId === buildIdentity.buildId;
const serverAudit = npmAuditSummary(['--prefix', 'server']);
const appAudit = npmAuditSummary(['--prefix', 'app']);
const rootAudit = npmAuditSummary([]);
const auditTotals = {
  total: Number(serverAudit.total ?? 0) + Number(appAudit.total ?? 0) + Number(rootAudit.total ?? 0),
  moderate: Number(serverAudit.moderate ?? 0) + Number(appAudit.moderate ?? 0) + Number(rootAudit.moderate ?? 0),
  high: Number(serverAudit.high ?? 0) + Number(appAudit.high ?? 0) + Number(rootAudit.high ?? 0),
  critical: Number(serverAudit.critical ?? 0) + Number(appAudit.critical ?? 0) + Number(rootAudit.critical ?? 0),
};
const securityState = auditTotals.critical > 0 || auditTotals.high > 0
  ? 'SECURITY_BLOCKED'
  : (auditTotals.moderate > 0 ? 'SECURITY_RISK_REGISTERED' : 'SECURITY_ACCEPTED');
const storageScan = scanStorageGovernance();
const hashChainReady = ledgerSource.includes('previousHash') && ledgerSource.includes('verifyTenantChain') && ledgerSource.includes('chainedHash');
const governedMutationWrapperReady = governanceStorageSource.includes('withGovernedMutation')
  && dbSource.includes('governed_mutation_events')
  && dbSource.includes('withGovernedMutation');
const merkleReady = dbSource.includes('governed_merkle_state')
  && dbSource.includes('computeMerkleRootFromLeaves')
  && dbSource.includes('verifyAuditChain')
  && auditIntegrityProof.pass;
const auditIntegrityReady = hashChainReady && governedMutationWrapperReady && merkleReady && auditIntegrityProof.pass;
const releaseGateClassifications = {
  SECURITY_BLOCKED: 'TRUE_FAILURE',
  AUDIT_INTEGRITY_PARTIAL: 'CONTROLLED_VALIDATION_BLOCKER',
  CLEAN_INSTALL_UNPROVEN: 'CONTROLLED_VALIDATION_BLOCKER',
  NO_DATA_NATIVE_INTERNET_UNPROVEN: 'OPERATOR_APPROVAL_REQUIRED',
  REAL_APPROVED_INTERNET_FETCH_UNPROVEN: 'OPERATOR_APPROVAL_REQUIRED',
  UI_VISUAL_QA_UNPROVEN: 'SCRIPT_OR_ARTIFACT_MISSING',
  DEPLOYMENT_RUNTIME_PROOF_UNPROVEN: 'CONTROLLED_VALIDATION_BLOCKER',
  DATA_LEAKAGE_PROOF_UNPROVEN: 'CONTROLLED_VALIDATION_BLOCKER',
  PRIMARY_CONSTANT_AUDIT_UNPROVEN: 'CONTROLLED_VALIDATION_BLOCKER',
  SIGNING_READINESS_PROOF_MISSING: 'PUBLIC_RELEASE_HOLD',
  SIGNED_RELEASE_NOT_READY: 'PUBLIC_RELEASE_HOLD',
  PUBLIC_SAAS_READINESS_PROOF_MISSING: 'PUBLIC_RELEASE_HOLD',
  PUBLIC_SAAS_NOT_READY: 'PUBLIC_RELEASE_HOLD',
  LOOPBACK_EXPOSURE_UNPROVEN: 'CONTROLLED_VALIDATION_BLOCKER',
  LOCAL_FLAGSHIP_PILOT_UNPROVEN: 'CONTROLLED_VALIDATION_BLOCKER',
};

const activeReleaseBlockers = [
  securityState === 'SECURITY_BLOCKED' ? 'SECURITY_BLOCKED' : null,
  auditIntegrityReady ? null : 'AUDIT_INTEGRITY_PARTIAL',
  cleanInstallProof.pass ? null : 'CLEAN_INSTALL_UNPROVEN',
  noDataNativeInternetReady ? null : 'NO_DATA_NATIVE_INTERNET_UNPROVEN',
  internetFetchProof.pass ? null : 'REAL_APPROVED_INTERNET_FETCH_UNPROVEN',
  uiVisualQaProof.pass ? null : 'UI_VISUAL_QA_UNPROVEN',
  deploymentRuntimeProof.pass ? null : 'DEPLOYMENT_RUNTIME_PROOF_UNPROVEN',
  dataLeakageProof.pass ? null : 'DATA_LEAKAGE_PROOF_UNPROVEN',
  primaryConstantAuditProof.pass ? null : 'PRIMARY_CONSTANT_AUDIT_UNPROVEN',
  signedReleaseReady
    ? null
    : signingReadinessProof.present
      ? 'SIGNED_RELEASE_NOT_READY'
      : 'SIGNING_READINESS_PROOF_MISSING',
  publicSaasReady
    ? null
    : publicSaasReadinessProof.present
      ? 'PUBLIC_SAAS_NOT_READY'
      : 'PUBLIC_SAAS_READINESS_PROOF_MISSING',
  loopbackExposureReady ? null : 'LOOPBACK_EXPOSURE_UNPROVEN',
  localFlagshipPilotReady ? null : 'LOCAL_FLAGSHIP_PILOT_UNPROVEN',
  ...forcedReleaseBlockers,
].filter(Boolean);

function classifyReleaseBlocker(blocker) {
  return releaseGateClassifications[blocker] ?? 'TRUE_FAILURE';
}

const targetRelevantReleaseBlockers = targetProfile === 'controlled-validation'
  ? activeReleaseBlockers.filter((blocker) => ['CONTROLLED_VALIDATION_BLOCKER', 'TRUE_FAILURE'].includes(classifyReleaseBlocker(blocker)))
  : activeReleaseBlockers;
const releaseGateClassificationSummary = activeReleaseBlockers
  .map((blocker) => `${blocker}:${classifyReleaseBlocker(blocker)}`)
  .join(', ');

const lines = [
  `build identity: ${buildIdentity.buildId ?? 'unknown'} (${buildIdentity.runtimeMode ?? 'unknown'})`,
  `readiness target profile: ${targetProfile}`,
  `health endpoint target: ${healthTarget}`,
  `health endpoint status: ${health.ok && health.body?.ok === true ? 'ok:true' : 'not running or unavailable'}`,
  `capability taxonomy loaded: ${taxonomyLoaded ? 'PASS' : 'FAIL'}`,
  `output contracts loaded: ${contractsLoaded ? 'PASS' : 'FAIL'}`,
  `Ask Solomon route status: ${askSource.includes('/api/evaluate') || appApiSource.includes('/evaluate') ? 'canonical /api/evaluate' : 'MISSING'}`,
  `session history route status: ${indexSource.includes('/api/session-history') && exists('server/src/routes/session-history.ts') ? 'PASS' : 'MISSING'}`,
  `image reference support status: ${taxonomySource.includes('IMAGE_CATALOGED_ONLY') && uploadSource.includes('multer') ? 'catalog-only supported' : 'MISSING'}`,
  `local-only status: ${taxonomySource.includes('LOCAL_ONLY') && read('server/src/runtime/system-state.ts').includes('LOCAL_ONLY') ? 'PASS' : 'MISSING'}`,
  `merchant scale contract status: ${evaluateSource.includes('GOVERNED_INSTITUTIONAL_DECISION') && evaluateSource.includes('fallbackTriggered: false') ? 'PASS' : 'FAIL'}`,
  `duplicate /api/evaluate scan: app.post=${directEvaluatePosts}, router.post=${routerEvaluatePosts}`,
  `REPO_HYGIENE_${repoHygienePass ? 'PASS' : 'FAIL'}: ${repoHygienePass ? 'generated artifacts are not staged' : 'generated artifacts may be staged'}`,
  `SOURCE_GOVERNANCE_${sourceGovernancePass ? 'PASS' : 'FAIL'}: ${sourceGovernancePass ? 'tracked files exclude generated junk and obvious secret files' : 'tracked generated or secret-like files need review'}`,
  `MANIFEST_SCRIPTS_${manifestScriptsReady ? 'READY' : 'NOT_READY'}: source/dependency/artifact manifest scripts ${manifestScriptsReady ? 'present' : 'missing'}`,
  `GOVERNANCE_STORAGE_${storageScan.status}: ${storageScan.message}`,
  `AUDIT_CHAIN_${auditIntegrityProof.pass ? 'VERIFIED' : 'UNVERIFIED'}: ${auditIntegrityProof.status}${auditIntegrityProof.blocker ? ` - ${auditIntegrityProof.blocker}` : ''}`,
  `${merkleReady ? 'MERKLE_PASS' : 'MERKLE_BLOCKED'}: ${merkleReady ? 'deterministic Merkle root proof verified by audit-integrity proof' : 'Merkle proof missing or audit-integrity proof has not passed'}`,
  `${auditIntegrityReady ? 'AUDIT_INTEGRITY_PASS' : 'AUDIT_INTEGRITY_PARTIAL'}: ${hashChainReady ? 'ledger previousHash/new hash verification present' : 'ledger hash-chain proof missing'}; ${governedMutationWrapperReady ? 'universal governed mutation wrapper present' : 'universal governed mutation wrapper missing'}; ${auditIntegrityProof.pass ? 'tamper proof passed' : 'tamper proof missing or failed'}`,
  `MEMORY_${memoryReady ? 'READY' : 'NOT_READY'}: governed memory storage ${memoryReady ? 'schema and route present' : 'missing schema or route'}`,
  `MEMORY_GRAPH_${memoryGraphReady ? 'SCAFFOLDED' : 'NOT_READY'}: entity, relationship, stale/conflict retrieval ${memoryGraphReady ? 'present' : 'missing'}`,
  `PHASE2_KNOWLEDGE_${phase2KnowledgeReady ? 'READY' : 'NOT_READY'}: upload/source/memory normalization and /api/knowledge search ${phase2KnowledgeReady ? 'present' : 'missing'}`,
  `PHASE2_CONTINUITY_${phase2ContinuityReady ? 'SCAFFOLD_READY' : 'NOT_READY'}: /api/project-state and /api/decision-lineage ${phase2ContinuityReady ? 'present' : 'missing'}`,
  `VECTOR_${vectorReady ? 'LEXICAL_FALLBACK_ONLY' : 'VECTOR_UNAVAILABLE'}: local vector table and fallback retrieval ${vectorReady ? 'present' : 'missing'}`,
  `OLLAMA_${ollamaReady ? 'SCAFFOLD_READY' : 'NOT_READY'}: local model orchestration ${ollamaReady ? 'declares sovereign defaults and optional external providers' : 'missing'}`,
  `INTERNET_${internetReady ? 'READY' : 'NOT_READY'}: governed source acquisition ${internetReady ? 'records real source proof' : 'missing source proof path'}`,
  `WORLD_ACQUISITION_${worldAcquisitionReady ? 'READY' : 'NOT_READY'}: source pack/replay scaffold ${worldAcquisitionReady ? 'present' : 'missing'}`,
  `FABRICATION_PREVIEW_${fabricationPreviewReady ? 'READY/NOT_CAD' : 'NOT_READY'}: estimated preview artifact path ${fabricationPreviewReady ? 'present, CAD/render withheld' : 'missing'}`,
  `SPATIAL_ENGINE_${spatialReady ? 'SCAFFOLD_READY' : 'NOT_READY'}: ${spatialReady ? 'estimated object registry present; unsupported hardware blocked' : 'missing'}`,
  `CODEGEN_ARTIFACT_${codegenArtifactReady ? 'READY/PARTIAL' : 'UNPROVEN'}: artifact generation ${codegenArtifactReady ? 'produced launchers, proof, and deploy scaffold in a real run; deployment not performed' : `unproven - codegen runnable proof is ${codegenRunnableProof.status}`}`,
  `NATIVE_INTERNET_RETRIEVAL_${nativeInternetRetrievalLane}: approved direct public web retrieval and fresh no-data evaluate source attachment ${nativeInternetRetrievalLane === 'PASS' ? 'passed' : 'need rerun/fix'}`,
  `LOCAL_GOVERNED_REASONING_${localGovernedReasoningLane}: no-provider governed answer path ${localGovernedReasoningLane === 'PASS' ? 'passed' : 'unproven'}`,
  `NO_DATA_CUSTOMER_VALUE_${noDataCustomerValueReady ? 'PASS' : 'UNPROVEN'}: clean install decision plus native source-backed general question ${noDataCustomerValueReady ? 'passed' : 'missing from proof'}`,
  `EXTERNAL_PROVIDER_REASONING_${externalProviderReasoningLane}: ${externalProviderReasoningLane === 'PASS' ? 'provider keys/unlock proven' : 'OpenAI/Anthropic keys absent or provider lane disabled; configuration hold only'}`,
  `${onlineValidationProof.status === 'ONLINE_VALIDATION_PROOF_PASS' ? 'ONLINE_VALIDATION_PROOF_PASS' : 'ONLINE_VALIDATION_PROOF_UNPROVEN'}: native/local lanes are separate from provider config; ${onlineValidationProof.status}${onlineValidationProof.blocker ? ` - ${onlineValidationProof.blocker}` : ''}`,
  `${codegenRunnableProof.status === 'CODEGEN_RUNNABLE_PROOF_PASS' ? 'CODEGEN_RUNNABLE_PROOF_PASS' : 'CODEGEN_RUNNABLE_PROOF_UNPROVEN'}: ${codegenRunnableProof.status}${codegenRunnableProof.blocker ? ` - ${codegenRunnableProof.blocker}` : ''}`,
  `${fabricationBoundaryProof.status === 'FABRICATION_EXECUTION_BOUNDARY_PROOF_PASS' ? 'FABRICATION_EXECUTION_BOUNDARY_PROOF_PASS' : 'FABRICATION_EXECUTION_BOUNDARY_PROOF_UNPROVEN'}: ${fabricationBoundaryProof.status}${fabricationBoundaryProof.blocker ? ` - ${fabricationBoundaryProof.blocker}` : ''}`,
  `${nodeGenerationProof.status === 'NODE_GENERATION_GOVERNANCE_PROOF_PASS' ? 'NODE_GENERATION_GOVERNANCE_PROOF_PASS' : 'NODE_GENERATION_GOVERNANCE_PROOF_UNPROVEN'}: ${nodeGenerationProof.status}${nodeGenerationProof.blocker ? ` - ${nodeGenerationProof.blocker}` : ''}`,
  `GHOST_PROTOCOL_${ghostReady ? 'OUTBOUND_ONLY' : 'NOT_READY'}: ${ghostReady ? 'privacy egress proof scaffold present; no inbound/attack capability' : 'missing named outbound-only policy scaffold'}`,
  `${internetFetchProof.pass ? 'REAL_APPROVED_INTERNET_FETCH_PROVEN' : 'REAL_APPROVED_INTERNET_FETCH_UNPROVEN'}: ${internetFetchProof.status}${internetFetchProof.blocker ? ` - ${internetFetchProof.blocker}` : ''}`,
  `DISTRIBUTED_INFRASTRUCTURE_${distributedReady ? 'SCAFFOLD_READY' : 'NOT_READY'}: ${distributedReady ? 'single-node truth and node-sync blocked states present' : 'missing'}`,
  `AUTONOMOUS_ORCHESTRATION_${orchestrationReady ? 'SCAFFOLD_READY' : 'NOT_READY'}: ${orchestrationReady ? 'planner blocks unapproved execution and exposes cannot-complete contract' : 'missing'}`,
  `VEHICLE_DEVICE_ECOSYSTEM_${deviceReady ? 'SCAFFOLD_READY' : 'NOT_READY'}: ${deviceReady ? 'profile-only hardware model present; no machine control claim' : 'missing'}`,
  `FINAL_CONVERGENCE_${convergenceReady ? 'BLOCKER_REPORT_READY' : 'NOT_READY'}: ${convergenceReady ? 'unified proof report lists blockers' : 'missing'}`,
  `VALIDATION_HARNESS_${validationHarnessReady ? 'SCAFFOLD_READY' : 'NOT_READY'}: ${validationHarnessReady ? 'convergence harness covers fake-internet/CAD/deployment guardrails' : 'missing'}`,
  `${securityState}: server/app/root npm audit totals high=${auditTotals.high}, critical=${auditTotals.critical}, moderate=${auditTotals.moderate}; dependency risk register ${dependencyRiskRegisterReady ? 'present' : 'missing'}`,
  `${cleanInstallProof.pass ? 'CLEAN_INSTALL_PASS' : 'CLEAN_INSTALL_UNPROVEN'}: ${cleanInstallProof.status}${cleanInstallProof.blocker ? ` - ${cleanInstallProof.blocker}` : ''}; nativeInternetQuestion=${cleanInstallAcceptance.nativeInternetQuestion === true ? 'PASS' : 'UNPROVEN'}`,
  `${uiVisualQaProof.pass ? 'UI_VISUAL_QA_PASS' : 'UI_VISUAL_QA_UNPROVEN'}: ${uiVisualQaProof.status}${uiVisualQaProof.blocker ? ` - ${uiVisualQaProof.blocker}` : ''}`,
  `${deploymentRuntimeProof.pass ? 'DEPLOYMENT_RUNTIME_PROOF_PASS' : 'DEPLOYMENT_RUNTIME_PROOF_UNPROVEN'}: ${deploymentRuntimeProof.status}${deploymentRuntimeProof.blocker ? ` - ${deploymentRuntimeProof.blocker}` : ''}`,
  `${dataLeakageProof.pass ? 'DATA_LEAKAGE_PROOF_PASS' : 'DATA_LEAKAGE_PROOF_UNPROVEN'}: ${dataLeakageProof.status}${dataLeakageProof.blocker ? ` - ${dataLeakageProof.blocker}` : ''}`,
  `${primaryConstantAuditProof.pass ? 'PRIMARY_CONSTANT_AUDIT_PASS' : 'PRIMARY_CONSTANT_AUDIT_UNPROVEN'}: ${primaryConstantAuditProof.status}${primaryConstantAuditProof.blocker ? ` - ${primaryConstantAuditProof.blocker}` : ''}`,
  `${loopbackExposureReady ? 'LOOPBACK_EXPOSURE_PASS' : 'LOOPBACK_EXPOSURE_UNPROVEN'}: ${loopbackExposureProof.status}${loopbackExposureProof.blocker ? ` - ${loopbackExposureProof.blocker}` : ''}`,
  `${localCustomerReleaseReady ? 'LOCAL_CUSTOMER_RELEASE_READY' : 'LOCAL_CUSTOMER_RELEASE_BLOCKED'}: package/runtime proofs ${localCustomerReleaseReady ? 'passed for loopback-only local customer runtime' : 'are incomplete or not loopback-only'}`,
  `${localFlagshipPilotReady ? 'LOCAL_FLAGSHIP_PILOT_READY' : 'LOCAL_FLAGSHIP_PILOT_UNPROVEN'}: ${localFlagshipPilotProof.status}; ${localFlagshipPilotReady ? `${localFlagshipPilotProof.parsed.checks.length}/${localFlagshipPilotProof.parsed.checks.length} live packaged pilot checks passed on build ${localFlagshipPilotProof.parsed.qualifiedArtifact.buildId}` : localFlagshipPilotProof.blocker || 'strict live pilot proof is missing, stale, or incomplete'}`,
  `${signedReleaseReady ? 'SIGNED_RELEASE_READY' : 'SIGNED_RELEASE_READY_FALSE'}: ${signingReadinessProof.status}${signingReadinessProof.blocker ? ` - ${signingReadinessProof.blocker}` : ''}`,
  `${publicSaasReady ? 'PUBLIC_SAAS_READY' : 'PUBLIC_SAAS_READY_FALSE'}: ${publicSaasReadinessProof.status}${publicSaasReadinessProof.blocker ? ` - ${publicSaasReadinessProof.blocker}` : ''}`,
  `${dataLeakageProof.pass && primaryConstantAuditProof.pass ? 'CONTROLLED_MULTI_BUSINESS_PILOT_GATE_PASS' : 'CONTROLLED_MULTI_BUSINESS_PILOT_GATE_HOLD'}: controlled pilot requires tenant isolation tests, leakage proof, zero unsafe primary fallbacks, sanitized packaging, CRM/output/source/upload tests`,
  `${publicSaasReady ? 'PUBLIC_SAAS_READINESS_TRUE' : 'PUBLIC_SAAS_READINESS_FALSE'}: ${publicSaasReady
    ? 'public SaaS proof passed'
    : `remaining proof blockers: ${publicSaasBlockers.join(', ') || 'PUBLIC_SAAS_READINESS_PROOF_MISSING'}`}`,
  `RELEASE_GATE_CLASSIFICATION_SUMMARY: ${releaseGateClassificationSummary || 'none'}`,
  `${targetRelevantReleaseBlockers.length > 0 ? 'RELEASE_GATE_HOLD' : 'RELEASE_GATE_READY'}: ${targetRelevantReleaseBlockers.length > 0 ? `target=${targetProfile}; active blockers: ${targetRelevantReleaseBlockers.join(', ')}` : `target=${targetProfile}; all target-relevant readiness gates passed; promotion still requires explicit operator command.`}`,
  reportOnly
    ? 'READINESS_REPORT_ONLY: release blockers are reported without failing the process because --report-only was explicitly requested.'
    : targetRelevantReleaseBlockers.length > 0
      ? 'READINESS_ENFORCING_EXIT: RELEASE_GATE_HOLD exits nonzero for CI and release automation.'
      : 'READINESS_ENFORCING_EXIT: RELEASE_GATE_READY exits zero; promotion still requires explicit operator command.',
  'frozen release safety warning: this script is read-only and does not touch SOLOMON_RELEASES or frozen release artifacts.',
];

for (const line of lines) console.log(line);

if (
  !taxonomyLoaded
  || !contractsLoaded
  || directEvaluatePosts > 0
  || routerEvaluatePosts !== 1
  || (targetRelevantReleaseBlockers.length > 0 && !reportOnly)
) {
  process.exitCode = 1;
}

function walkTs(dir) {
  const out = [];
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...walkTs(full));
      continue;
    }
    if (entry.isFile() && entry.name.endsWith('.ts')) out.push(full);
  }
  return out;
}

function scanStorageGovernance() {
  try {
    const output = execFileSync('node', ['scripts/solomon-storage-governance-scan.mjs'], {
      cwd: root,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const result = JSON.parse(output);
    const unauthorizedCount = result.unauthorizedDirectMutationFiles?.length ?? 0;
    const readOnlyCount = result.readOnlyLegacyDbFiles?.length ?? 0;
    const governedCount = result.governedMutationFiles?.length ?? 0;
    if (result.status === 'GOVERNANCE_STORAGE_PASS') {
      return {
        status: 'PASS',
        message: `zero unauthorized direct mutation paths; ${governedCount} governed mutation files and ${readOnlyCount} read-only legacy getDb files classified`,
      };
    }
    return {
      status: 'PARTIAL',
      message: `${unauthorizedCount} unauthorized direct mutation paths remain: ${(result.unauthorizedDirectMutationFiles ?? []).join(', ')}`,
    };
  } catch (error) {
    return {
      status: 'PARTIAL',
      message: `storage governance scan failed closed: ${(error).message}`,
    };
  }
}
