import { execFileSync, spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import {
  findAvailableLoopbackPort,
  launchPackagedRuntime,
  readCurrentPackagedRuntime,
  requestJson,
  root,
  sleep,
  stopPackagedRuntime,
  writeJsonProof,
} from './solomon-packaged-runtime-utils.mjs';

const PASS_STATUS = 'LOCAL_FLAGSHIP_PILOT_PROOF_PASS';
const FAIL_STATUS = 'LOCAL_FLAGSHIP_PILOT_PROOF_FAILED';
const reportRelativePath = path.join('.test-runtime', 'proofs', 'local-flagship-pilot-proof.json');
const skipBuild = process.argv.includes('--skip-build');
const reuseFreshBuild = process.argv.includes('--reuse-fresh-build');
const skipPrerequisites = skipBuild || reuseFreshBuild;
const tenantId = 'primary';
const runId = `local-flagship-pilot-${Date.now()}`;
const username = `pilot-root-${Date.now()}`;
const pilotRootEmail = `${username}@local.invalid`;
const password = `LocalPilot-${Date.now()}-Aa1!`;
const internetTarget = process.env.SOLOMON_PILOT_INTERNET_TARGET || 'https://www.rfc-editor.org/rfc/rfc9110.txt';

const report = {
  status: FAIL_STATUS,
  startedAt: new Date().toISOString(),
  completedAt: null,
  qualificationMode: reuseFreshBuild ? 'FRESH_BUILD_REUSE_STRICT' : skipBuild ? 'EXISTING_ARTIFACT_DIAGNOSTIC' : 'FRESH_BUILD_STRICT',
  localPilotReady: false,
  publicReleaseReady: false,
  productionFinancialLoadReady: false,
  checks: [],
  prerequisiteCommands: [],
  blockers: [],
  qualifiedArtifact: null,
  restartProof: null,
  manualChecksRequired: [
    'Observe microphone permission, speech recognition, barge-in, and speaker playback on the operator hardware.',
    'Configure and validate each live connector credential before allowing that connector to act.',
    'Keep real payment writes disabled until processor certification, approved recovery objectives, external PCI scope validation, and operational load evidence are complete.',
  ],
  truthfulScope: {
    proven: [
      'Fresh local macOS artifact build',
      'Loopback-only packaged runtime startup',
      'Legitimate ROOT bootstrap and onboarding',
      'Self-hosted local-model generation',
      'Governed native public-web retrieval with source proof',
      'Governed conversation response with evidence, runtime trace, and tamper-evident audit receipt',
      'Persistent evaluated session, account, onboarding state, and valid audit chain across restart',
    ],
    notClaimed: [
      'Signed or notarized customer distribution',
      'Public SaaS readiness',
      'Production financial-write readiness',
      'Hardware-observed voice quality',
      'Configured external provider or connector credentials',
    ],
  },
};

function responseData(response) {
  return response?.body?.data ?? response?.body ?? null;
}

function addCheck(name, passed, details = {}) {
  report.checks.push({ name, status: passed ? 'PASS' : 'FAIL', passed, ...details });
  if (!passed) report.blockers.push(`${name}: ${details.blocker || 'failed'}`);
  return passed;
}

function runPrerequisite(name, command, args) {
  const startedAt = new Date().toISOString();
  const result = spawnSync(command, args, {
    cwd: root,
    env: process.env,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  });
  const output = `${result.stdout ?? ''}\n${result.stderr ?? ''}`;
  if (result.stdout) process.stdout.write(result.stdout);
  if (result.stderr) process.stderr.write(result.stderr);
  const passed = result.status === 0 && !result.error;
  report.prerequisiteCommands.push({
    name,
    command: [command, ...args].join(' '),
    status: passed ? 'PASS' : 'FAIL',
    startedAt,
    completedAt: new Date().toISOString(),
    exitCode: result.status,
    evidenceSummary: output.split(/\r?\n/).filter(Boolean).slice(-4).join(' | ').slice(0, 2000),
  });
  if (!passed) {
    throw new Error(`${name} failed with exit ${String(result.status)}${result.error ? `: ${result.error.message}` : ''}`);
  }
}

function readProof(fileName, expectedStatus) {
  const proofPath = path.join(root, '.test-runtime', 'proofs', fileName);
  if (!existsSync(proofPath)) throw new Error(`Required proof is missing: ${proofPath}`);
  const proof = JSON.parse(readFileSync(proofPath, 'utf8'));
  if (proof.status !== expectedStatus && proof.ok !== true) {
    throw new Error(`${fileName} is not passing: ${proof.status ?? 'UNKNOWN'}`);
  }
  return { proofPath, proof };
}

function stageReleaseProofs(runtimeHome) {
  const proofNames = [
    'clean-install-report.json',
    'deployment-runtime-proof.json',
    'data-leakage-proof.json',
    'primary-constant-audit.json',
    'loopback-exposure-proof.json',
  ];
  const target = path.join(runtimeHome, '.test-runtime', 'proofs');
  mkdirSync(target, { recursive: true });
  for (const fileName of proofNames) {
    const source = path.join(root, '.test-runtime', 'proofs', fileName);
    if (!existsSync(source)) throw new Error(`Required local release proof is missing: ${source}`);
    cpSync(source, path.join(target, fileName));
  }
  return proofNames;
}

async function requireOk(baseUrl, pathname, token, init = {}) {
  const response = await requestJson(baseUrl, pathname, {
    ...init,
    headers: {
      'x-tenant-id': tenantId,
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...(init.headers ?? {}),
    },
  });
  if (!response.ok || response.body?.ok === false) {
    throw new Error(`${pathname} returned ${response.status}: ${response.text?.slice(0, 800) || JSON.stringify(response.body)}`);
  }
  return response;
}

async function bootstrapAndOnboard(baseUrl) {
  const status = responseData(await requireOk(baseUrl, '/api/auth/status', null));
  let token = null;
  let role = status?.account?.role ?? null;
  let mode = 'SOVEREIGN_LOOPBACK_ROOT';
  if (status?.bootstrapRequired === true) {
    const boot = responseData(await requireOk(baseUrl, '/api/auth/bootstrap', null, {
      method: 'POST',
      body: { username, email: pilotRootEmail, password },
    }));
    token = boot?.sessionToken ?? null;
    role = boot?.account?.role ?? null;
    mode = 'EXPLICIT_ROOT_BOOTSTRAP';
    if (typeof token !== 'string' || token.length < 20 || role !== 'ROOT') {
      throw new Error('ROOT bootstrap did not return a valid signed session.');
    }
  } else if (!(status?.authenticated === true && role === 'ROOT' && status?.account?.email === pilotRootEmail)) {
    throw new Error('Fresh isolated pilot runtime did not prove a run-bound sovereign loopback ROOT identity.');
  }
  await requireOk(baseUrl, '/api/onboarding/install', token, { method: 'POST' });
  await requireOk(baseUrl, '/api/onboarding/accept-terms', token, { method: 'POST' });
  const complete = responseData(await requireOk(baseUrl, '/api/onboarding/complete', token, {
    method: 'POST',
    body: { mode: 'local-only', startupPath: 'manual' },
  }));
  if (complete?.state?.currentPhase !== 'fully_activated' || complete?.state?.locked !== false) {
    throw new Error('Supported onboarding flow did not reach fully_activated/unlocked.');
  }
  return { token, role, mode, currentPhase: complete.state.currentPhase };
}

async function loginAfterRestart(baseUrl) {
  const status = responseData(await requireOk(baseUrl, '/api/auth/status', null));
  if (status?.bootstrapRequired !== false) throw new Error('ROOT account did not persist across restart.');
  if (status?.authenticated === true && status?.account?.role === 'ROOT' && status?.account?.email === pilotRootEmail) {
    return null;
  }
  const login = responseData(await requireOk(baseUrl, '/api/auth/login', null, {
    method: 'POST',
    body: { login: username, password },
  }));
  if (typeof login?.sessionToken !== 'string' || login?.account?.role !== 'ROOT') {
    throw new Error('Persisted ROOT credentials did not produce a valid session after restart.');
  }
  return login.sessionToken;
}

function sourceProofReady(data) {
  const source = data?.proof?.sourceRecord ?? data?.sourceRecord ?? null;
  return Boolean(
    data?.gateway?.validated === true
      && data?.gateway?.extractionState === 'SOURCE_EXTRACTED'
      && source?.extractionStatus === 'SOURCE_EXTRACTED'
      && Number(source?.statusCode) >= 200
      && Number(source?.statusCode) < 400
      && Number(source?.contentLength) > 0
      && source?.networkProofId
      && (source?.auditHash || source?.auditEventId),
  );
}

async function runLiveQualification() {
  const port = await findAvailableLoopbackPort();
  const packaged = readCurrentPackagedRuntime();
  const stagedProofs = stageReleaseProofs(packaged.runtimeHome);
  const electronProfile = path.join(packaged.runtimeHome, 'electron-profile');
  let runtime = null;
  let token = null;
  const evaluationSessionId = `${runId}-evaluation`;
  let buildIdentity = null;

  const launch = () => launchPackagedRuntime({
    port,
    failIfAlreadyRunning: true,
    runtimeSource: 'current-package',
    timeoutMs: 180000,
    args: [`--user-data-dir=${electronProfile}`],
    env: {
      SOLOMON_DATA_LEAKAGE_PROOF_PATH: path.join(root, '.test-runtime', 'proofs', 'data-leakage-proof.json'),
      SOLOMON_PRIMARY_OWNER_EMAIL: pilotRootEmail,
    },
  });

  try {
    runtime = await launch();
    const baseUrl = runtime.baseUrl;
    const health = responseData(runtime.health);
    addCheck('packaged loopback runtime health', runtime.health?.body?.ok === true && health?.runtimeEdition === 'PAID_CORE', {
      baseUrl,
      runtimeEdition: health?.runtimeEdition,
      bindHost: '127.0.0.1',
      blocker: 'Packaged PAID_CORE runtime did not return ok:true on loopback.',
    });

    const build = responseData(await requireOk(baseUrl, '/api/runtime-build-info', null));
    const gitHead = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim();
    const sourceRef = String(build?.gitCommit ?? build?.buildIdentity?.sourceRef ?? '');
    buildIdentity = { buildId: build?.buildId, sourceRef, gitHead, runtimeMode: build?.runtimeMode };
    addCheck('fresh packaged build identity', build?.runtimeMode === 'packaged' && Boolean(build?.buildId) && sourceRef.length >= 7 && gitHead.startsWith(sourceRef), {
      ...buildIdentity,
      blocker: 'Packaged build identity is absent, not packaged, or does not match the checked-out source commit.',
    });

    const auth = await bootstrapAndOnboard(baseUrl);
    token = auth.token;
    addCheck('legitimate ROOT bootstrap and onboarding', auth.role === 'ROOT' && auth.currentPhase === 'fully_activated', {
      role: auth.role,
      mode: auth.mode,
      currentPhase: auth.currentPhase,
      sessionTokenReturned: true,
      secretRecorded: false,
      blocker: 'ROOT bootstrap/onboarding did not reach fully activated.',
    });

    const ollamaStatus = responseData(await requireOk(baseUrl, '/api/connectivity/ollama/status', token, { timeoutMs: 8000 }));
    const ollamaGeneration = responseData(await requireOk(baseUrl, '/api/connectivity/ollama/test', token, {
      method: 'POST',
      timeoutMs: 35000,
      body: {
        model: ollamaStatus?.selectedModel,
        prompt: 'Return exactly SOLOMON_LOCAL_FLAGSHIP_REAL and nothing else.',
        timeoutMs: 30000,
      },
    }));
    const generatedText = String(ollamaGeneration?.result?.response ?? '');
    addCheck('self-hosted local-model generation', ollamaStatus?.ok === true && ollamaGeneration?.result?.ok === true && generatedText.includes('SOLOMON_LOCAL_FLAGSHIP_REAL'), {
      providerLane: ollamaStatus?.providerLane,
      model: ollamaGeneration?.result?.model ?? ollamaStatus?.selectedModel,
      responseMatched: generatedText.includes('SOLOMON_LOCAL_FLAGSHIP_REAL'),
      secretRecorded: false,
      blocker: 'A real installed Ollama model did not generate the requested proof response.',
    });

    const retrieval = responseData(await requireOk(baseUrl, '/api/connectivity/gateway-health', token, {
      method: 'POST',
      timeoutMs: 25000,
      body: { tenantId, userId: runId, url: internetTarget, operatorApproved: true, timeoutMs: 15000 },
    }));
    addCheck('governed native internet retrieval', sourceProofReady(retrieval), {
      target: internetTarget,
      proofId: retrieval?.gateway?.proofId ?? null,
      extractionState: retrieval?.gateway?.extractionState ?? null,
      blocker: 'Approved native retrieval did not return a complete extracted source proof.',
    });

    const conversation = responseData(await requireOk(baseUrl, '/api/conversation/turn', token, {
      method: 'POST',
      timeoutMs: 35000,
      body: {
        tenantId,
        userId: runId,
        mode: 'text',
        userText: 'Give me a concise, cautious next-step plan for validating this local Solomon pilot. Do not claim that any external action was taken.',
      },
    }));
    const conversationPassed = typeof conversation?.solomonResponse === 'string'
      && conversation.solomonResponse.trim().length > 20
      && typeof conversation?.auditHash === 'string'
      && conversation.auditHash.length >= 32
      && conversation?.groundedResponsePacket
      && Array.isArray(conversation?.runtimeTrace?.events)
      && conversation.runtimeTrace.events.length > 0
      && conversation?.conversationResult?.disposition !== 'BLOCKED';
    addCheck('governed flagship conversation loop', conversationPassed, {
      conversationId: conversation?.conversationId ?? null,
      auditHash: conversation?.auditHash ?? null,
      evidencePacketId: conversation?.groundedResponsePacket?.packetId ?? null,
      runtimeTraceEvents: Array.isArray(conversation?.runtimeTrace?.events) ? conversation.runtimeTrace.events.length : 0,
      disposition: conversation?.conversationResult?.disposition ?? null,
      blocker: 'Conversation did not return substantive text plus evidence, runtime trace, and a tamper-evident audit receipt.',
    });

    const evaluation = responseData(await requireOk(baseUrl, '/api/evaluate', token, {
      method: 'POST',
      timeoutMs: 35000,
      body: {
        tenantId,
        userId: runId,
        sessionId: evaluationSessionId,
        surfaceOrigin: 'chat',
        query: 'I am starting a local software pilot tomorrow. What should I validate first, what evidence is missing, and what should stop the pilot?',
      },
    }));
    const sessionHistoryId = evaluation?.sessionHistory?.id;
    addCheck('persistent governed evaluation', Boolean(sessionHistoryId && evaluation?.auditHash && evaluation?.fallbackTriggered === false), {
      sessionHistoryId: sessionHistoryId ?? null,
      auditHash: evaluation?.auditHash ?? null,
      traceId: evaluation?.traceId ?? null,
      fallbackTriggered: evaluation?.fallbackTriggered,
      blocker: 'Evaluation did not produce a persistent session, audit hash, and non-fallback governed result.',
    });

    const beforeHistory = responseData(await requireOk(baseUrl, `/api/session-history?tenantId=${tenantId}&userId=${encodeURIComponent(runId)}&limit=20`, token));
    const beforeRecord = beforeHistory?.records?.find((record) => record.id === sessionHistoryId || record.sessionId === evaluationSessionId);
    const beforeStatus = responseData(await requireOk(baseUrl, `/api/operator-status?tenantId=${tenantId}`, token, { timeoutMs: 15000 }));
    addCheck('pre-restart audit and readback', Boolean(beforeRecord && beforeStatus?.auditHealth === 'AUDIT_HEALTH_PASS'), {
      sessionFound: Boolean(beforeRecord),
      auditHealth: beforeStatus?.auditHealth ?? null,
      localCustomerReleaseReady: beforeStatus?.localCustomerReleaseReady === true,
      blocker: 'The new session was not readable or the audit chain was not healthy before restart.',
    });

    const firstStop = await stopPackagedRuntime(runtime);
    runtime = null;
    await sleep(1200);
    const firstStopPassed = firstStop?.stopped === true;
    addCheck('complete packaged runtime process-tree stop', firstStopPassed, {
      stopped: firstStop?.stopped === true,
      forced: firstStop?.forced === true,
      blocker: 'The first packaged runtime process tree did not stop completely.',
    });
    if (!firstStopPassed) throw new Error('Cannot attempt persistence proof after an unclean first stop.');

    runtime = await launch();
    const restartedBaseUrl = runtime.baseUrl;
    token = await loginAfterRestart(restartedBaseUrl);
    const onboarding = responseData(await requireOk(restartedBaseUrl, '/api/onboarding/status', token));
    const history = responseData(await requireOk(restartedBaseUrl, `/api/session-history?tenantId=${tenantId}&userId=${encodeURIComponent(runId)}&limit=20`, token));
    const persisted = history?.records?.find((record) => record.id === sessionHistoryId || record.sessionId === evaluationSessionId);
    const operatorStatus = responseData(await requireOk(restartedBaseUrl, `/api/operator-status?tenantId=${tenantId}`, token, { timeoutMs: 15000 }));
    const restartedBuild = responseData(await requireOk(restartedBaseUrl, '/api/runtime-build-info', token));
    const restartPassed = Boolean(
      onboarding?.state?.currentPhase === 'fully_activated'
        && onboarding?.state?.locked === false
        && persisted
        && operatorStatus?.auditHealth === 'AUDIT_HEALTH_PASS'
        && restartedBuild?.buildId === buildIdentity?.buildId,
    );
    report.restartProof = {
      accountPersisted: true,
      onboardingPhase: onboarding?.state?.currentPhase ?? null,
      sessionPersisted: Boolean(persisted),
      sessionHistoryId: persisted?.id ?? null,
      auditHealth: operatorStatus?.auditHealth ?? null,
      buildIdStable: restartedBuild?.buildId === buildIdentity?.buildId,
    };
    addCheck('restart persistence and integrity', restartPassed, {
      ...report.restartProof,
      blocker: 'Account, onboarding, session, audit integrity, or build identity did not survive restart.',
    });

    addCheck('local release posture remains truthful', operatorStatus?.localCustomerReleaseReady === true
      && operatorStatus?.signedReleaseReady === false
      && operatorStatus?.publicSaasReady === false, {
      localCustomerReleaseReady: operatorStatus?.localCustomerReleaseReady,
      signedReleaseReady: operatorStatus?.signedReleaseReady,
      publicSaasReady: operatorStatus?.publicSaasReady,
      blocker: 'Runtime did not expose the expected local-ready / unsigned / not-public release posture.',
    });

    report.qualifiedArtifact = {
      platform: process.platform,
      executablePath: packaged.exePath,
      applicationPath: packaged.installDir,
      buildId: buildIdentity?.buildId ?? null,
      sourceRef: buildIdentity?.sourceRef ?? null,
      runtimeMode: buildIdentity?.runtimeMode ?? null,
      stagedReleaseProofs: stagedProofs,
      isolatedRuntimeHome: packaged.runtimeHome,
      operatorDataTouched: false,
    };
  } finally {
    if (runtime) {
      try {
        const finalStop = await stopPackagedRuntime(runtime);
        if (finalStop?.stopped !== true) report.blockers.push('final runtime cleanup did not stop the complete process tree');
      } catch (error) {
        report.blockers.push(`final runtime cleanup: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
  }
}

try {
  if (reuseFreshBuild) {
    const packaged = readCurrentPackagedRuntime();
    const artifactAgeMs = Date.now() - statSync(packaged.installDir).mtimeMs;
    if (!Number.isFinite(artifactAgeMs) || artifactAgeMs < 0 || artifactAgeMs > 2 * 60 * 60 * 1000) {
      throw new Error('The packaged artifact is not fresh enough for strict reuse; run without --reuse-fresh-build.');
    }
    report.prerequisiteCommands.push({
      name: 'fresh macOS local package reuse',
      command: 'prebuilt in this qualification session',
      status: 'PASS',
      artifactAgeMs,
      applicationPath: packaged.installDir,
    });
  }
  if (!skipPrerequisites) {
    runPrerequisite('fresh macOS local package', 'npm', ['run', 'package:mac']);
    runPrerequisite('fresh clean-install validation', 'npm', ['run', 'solomon:validate:clean-install']);
    runPrerequisite('card and customer-data leakage proof', 'npm', ['run', 'solomon:data-leakage-proof']);
    runPrerequisite('unsafe primary-tenant constant audit', 'npm', ['run', 'solomon:primary-constant-audit']);
    runPrerequisite('loopback exposure proof', 'npm', ['run', 'solomon:loopback-exposure-proof']);
    runPrerequisite('packaged deployment runtime proof', 'npm', ['run', 'solomon:deployment-runtime-proof']);
  }

  readProof('clean-install-report.json', 'CLEAN_INSTALL_PASS');
  readProof('deployment-runtime-proof.json', 'DEPLOYMENT_RUNTIME_PROOF_PASS');
  readProof('data-leakage-proof.json', 'DATA_LEAKAGE_PROOF_PASS');
  readProof('primary-constant-audit.json', 'PRIMARY_CONSTANT_AUDIT_PASS');
  readProof('loopback-exposure-proof.json', 'LOOPBACK_EXPOSURE_PASS');
  await runLiveQualification();
} catch (error) {
  report.blockers.push(error instanceof Error ? error.message : String(error));
}

report.completedAt = new Date().toISOString();
const allChecksPassed = report.checks.length >= 10 && report.checks.every((check) => check.passed === true);
const strict = report.qualificationMode === 'FRESH_BUILD_STRICT' || report.qualificationMode === 'FRESH_BUILD_REUSE_STRICT';
report.localPilotReady = strict && allChecksPassed && report.blockers.length === 0;
report.status = report.localPilotReady ? PASS_STATUS : skipBuild && allChecksPassed && report.blockers.length === 0
  ? 'LOCAL_FLAGSHIP_PILOT_DIAGNOSTIC_PASS'
  : FAIL_STATUS;
writeJsonProof(reportRelativePath, report);

console.log(JSON.stringify({
  status: report.status,
  localPilotReady: report.localPilotReady,
  checksPassed: report.checks.filter((check) => check.passed).length,
  checksTotal: report.checks.length,
  reportPath: reportRelativePath,
  blockers: report.blockers,
  manualChecksRequired: report.manualChecksRequired,
}, null, 2));

if (report.status !== PASS_STATUS && !(skipBuild && report.status === 'LOCAL_FLAGSHIP_PILOT_DIAGNOSTIC_PASS')) process.exit(1);
