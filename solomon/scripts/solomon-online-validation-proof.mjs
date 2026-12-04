import path from 'node:path';
import {
  findAvailableLoopbackPort,
  launchPackagedRuntime,
  requestJson,
  stopPackagedRuntime,
  writeJsonProof,
} from './solomon-packaged-runtime-utils.mjs';

const reportRelativePath = path.join('.test-runtime', 'proofs', 'online-validation-proof.json');
const tenantId = 'primary';
const userId = 'online-validation-proof';
const runId = `online-validation-${Date.now()}`;
const targetUrl = process.env.SOLOMON_ONLINE_VALIDATION_TARGET_URL || 'https://www.rfc-editor.org/rfc/rfc9110.txt';
const configuredPort = (process.env.SOLOMON_ONLINE_VALIDATION_PORT || '').trim();
const requestedPort = configuredPort ? Number(configuredPort) : await findAvailableLoopbackPort();
let rootSessionToken = null;

if (!Number.isInteger(requestedPort) || requestedPort < 1024 || requestedPort > 65535) {
  throw new Error('SOLOMON_ONLINE_VALIDATION_PORT must be an integer from 1024 through 65535.');
}

function responseData(response) {
  return response.body?.data ?? response.body;
}

function acquisitionSource(acquireBody) {
  return acquireBody?.proof?.sourceRecord ?? acquireBody?.sourceRecord ?? null;
}

function sourceProofReady(source) {
  return Boolean(
    source
      && source.extractionStatus === 'SOURCE_EXTRACTED'
      && Number(source.statusCode) >= 200
      && Number(source.statusCode) < 400
      && Number(source.contentLength) > 0
      && source.networkProofId
      && source.auditHash
  );
}

async function requireOk(baseUrl, pathname, init = {}) {
  const response = await requestJson(baseUrl, pathname, {
    ...init,
    headers: {
      'x-tenant-id': tenantId,
      ...(rootSessionToken ? { authorization: `Bearer ${rootSessionToken}` } : {}),
      ...(init.headers ?? {}),
    },
  });
  if (!response.ok || response.body?.ok === false) {
    throw new Error(`${pathname} returned ${response.status}: ${response.text?.slice(0, 800) || JSON.stringify(response.body)}`);
  }
  return response;
}

async function establishRootProofSession(baseUrl) {
  const authStatus = await requireOk(baseUrl, '/api/auth/status');
  const authData = responseData(authStatus);
  if (authData?.bootstrapRequired === true) {
    // Fresh runtime demands an explicit ROOT bootstrap — provide it.
    const bootstrap = await requireOk(baseUrl, '/api/auth/bootstrap', {
      method: 'POST',
      body: {
        username: 'online-validation-proof-root',
        email: 'online-validation-proof-root@example.com',
        password: `OnlineValidation-${runId}-Aa1!`,
      },
    });
    const bootstrapData = responseData(bootstrap);
    const token = bootstrapData?.sessionToken;
    if (typeof token !== 'string' || token.length < 20 || bootstrapData?.account?.role !== 'ROOT') {
      throw new Error('Packaged proof runtime did not return a valid ROOT session token.');
    }
    rootSessionToken = token;
    return {
      passed: true,
      mode: 'EXPLICIT_ROOT_BOOTSTRAP',
      bootstrapRequired: true,
      authenticated: bootstrapData.authenticated === true,
      accountRole: bootstrapData.account.role,
      sessionTokenReturned: true,
      secretRecorded: false,
    };
  }

  // Sovereign local-owner flagship build: the loopback machine owner is admitted as an
  // audited ROOT identity WITHOUT a password prompt (the SaaS password wall is intentionally
  // removed for the local owner — see the clean-install proof's identical dual-path). Accept it
  // only when the sovereign fences are visible: the request is authenticated and the role is ROOT.
  // Loopback requests then carry no bearer token (rootSessionToken stays null); the server
  // auto-admits localhost as the audited ROOT owner.
  const sovereignRootValid = authData?.authenticated === true && authData?.account?.role === 'ROOT';
  if (!sovereignRootValid) {
    throw new Error('Fresh packaged proof runtime neither required ROOT bootstrap nor proved its isolated sovereign loopback ROOT identity.');
  }
  return {
    passed: true,
    mode: 'SOVEREIGN_LOOPBACK_ROOT',
    bootstrapRequired: false,
    authenticated: true,
    accountRole: authData.account.role,
    sessionTokenReturned: false,
    secretRecorded: false,
  };
}

async function run() {
  let runtime = null;
  const report = {
    status: 'ONLINE_VALIDATION_PROOF_FAILED',
    startedAt: new Date().toISOString(),
    completedAt: null,
    baseUrl: null,
    requestedPort,
    targetUrl,
    checks: [],
    blockers: [],
    proofLanes: {},
    providerReadiness: null,
    ollamaReadiness: null,
    stopProof: null,
  };

  async function check(name, fn) {
    const startedAt = new Date().toISOString();
    try {
      const details = await fn();
      const passed = details?.passed === true;
      const nonBlockingHold = details?.status === 'CONFIG_HOLD';
      report.checks.push({
        name,
        status: nonBlockingHold ? 'CONFIG_HOLD' : passed ? 'PASS' : 'FAIL',
        startedAt,
        completedAt: new Date().toISOString(),
        ...details,
      });
      if (!passed && !nonBlockingHold) report.blockers.push(`${name}: ${details?.blocker || 'failed'}`);
      return details;
    } catch (error) {
      const blocker = error instanceof Error ? error.message : String(error);
      report.checks.push({
        name,
        status: 'FAIL',
        passed: false,
        startedAt,
        completedAt: new Date().toISOString(),
        blocker,
      });
      report.blockers.push(`${name}: ${blocker}`);
      return { passed: false, blocker };
    }
  }

  try {
    runtime = await launchPackagedRuntime({
      port: requestedPort,
      failIfAlreadyRunning: true,
      runtimeSource: 'current-package',
      timeoutMs: 70000,
    });
    report.baseUrl = runtime.baseUrl;
    const baseUrl = runtime.baseUrl;

    await check('packaged runtime health', async () => ({
      passed: runtime.health?.body?.ok === true,
      health: runtime.health?.body ?? null,
      blocker: runtime.health?.body?.ok === true ? undefined : 'Packaged runtime did not return ok:true health.',
    }));

    await check('isolated ROOT proof session', async () => establishRootProofSession(baseUrl));

    await check('fail-closed local baseline', async () => {
      await requestJson(baseUrl, '/api/connectivity/disable', {
        method: 'POST',
        body: { actor: userId, reason: 'online validation proof baseline' },
      });
      const status = await requireOk(baseUrl, `/api/connectivity/status?tenantId=${encodeURIComponent(tenantId)}`);
      const data = responseData(status);
      const passed = data?.internetActuallyUsed !== true
        && data?.onlineConnectorValidated !== true
        && data?.runtimeMode === 'LOCAL_ONLY';
      return {
        passed,
        runtimeMode: data?.runtimeMode,
        internetActuallyUsed: data?.internetActuallyUsed,
        onlineConnectorValidated: data?.onlineConnectorValidated,
        internetValidated: data?.internetValidated === true,
        blocker: passed ? undefined : 'Baseline did not fail closed to LOCAL_ONLY.',
      };
    });

    await check('local governed reasoning', async () => {
      const evaluation = await requireOk(baseUrl, '/api/evaluate', {
        method: 'POST',
        timeoutMs: 30000,
        body: {
          tenantId,
          userId,
          sessionId: 'online-validation-local-governed-reasoning',
          query: 'A restaurant has monthly revenue of $16,000 and wants to spend $2,000 on ads next month. Should it do that? Return a governed recommendation without using external AI providers.',
        },
      });
      const data = responseData(evaluation);
      const passed = data?.fallbackTriggered === false
        && typeof data?.auditHash === 'string'
        && data?.internetUsed !== true
        && /CONDITIONS|APPROVED|BLOCKED|ESCALATED/i.test(String(data?.verdict ?? data?.answer ?? ''));
      report.proofLanes.localGovernedReasoning = passed ? 'PASS' : 'FAIL';
      return {
        passed,
        verdict: data?.verdict,
        confidence: data?.confidence,
        auditHash: data?.auditHash,
        internetUsed: data?.internetUsed,
        providerUsed: data?.providerUsed,
        blocker: passed ? undefined : 'Local governed reasoning did not produce an audited no-provider recommendation.',
      };
    });

    await check('external provider reasoning', async () => {
      const providers = await requireOk(baseUrl, '/api/connectivity/providers');
      const readiness = providers.body?.readiness;
      report.providerReadiness = readiness ?? null;
      const passed = readiness?.externalProviderUnlocked === true;
      report.proofLanes.externalProviderReasoning = passed ? 'PASS' : 'CONFIG_HOLD';
      return {
        passed,
        status: passed ? 'PASS' : 'CONFIG_HOLD',
        readiness,
        blocker: passed ? undefined : 'Provider key is absent or external provider lane is disabled; this is a configuration hold only.',
      };
    });

    await check('operator enables online mode', async () => {
      // Fresh runtime is fail-closed (hardened posture); the operator turns Online Mode ON —
      // a governed enable that only succeeds with real source proof — before native retrieval is
      // exercised. The earlier disabled-state checks already proved the fail-closed default.
      const toggled = await requireOk(baseUrl, '/api/connectivity/toggle', {
        method: 'POST',
        timeoutMs: 25000,
        body: { enabled: true, operatorApproved: true, actor: userId, reason: 'Online validation — operator enables Online Mode.' },
      });
      const data = responseData(toggled);
      const passed = toggled.ok === true
        && (data?.action === 'ONLINE_ACCESS_ENABLED_WITH_SOURCE_PROOF' || data?.status?.enabled === true || data?.enabled === true);
      return { passed, action: data?.action, blocker: passed ? undefined : 'Governed enable did not confirm online access with source proof.' };
    });

    await check('native internet retrieval', async () => {
      const acquired = await requireOk(baseUrl, '/api/connectivity/gateway-health', {
        method: 'POST',
        timeoutMs: 25000,
        body: {
          tenantId,
          userId,
          url: targetUrl,
          operatorApproved: true,
          timeoutMs: 15000,
        },
      });
      const data = responseData(acquired);
      const source = acquisitionSource(data);
      const passed = data?.gateway?.validated === true
        && data?.gateway?.extractionState === 'SOURCE_EXTRACTED'
        && sourceProofReady(source);
      return {
        passed,
        gateway: data?.gateway ?? null,
        sourceRecord: source,
        proofLane: 'Native Internet Retrieval',
        blocker: passed ? undefined : 'Native retrieval did not return a complete SOURCE_EXTRACTED acquisition proof.',
      };
    });
    report.proofLanes.nativeInternetRetrieval = report.checks.find((entry) => entry.name === 'native internet retrieval')?.passed === true ? 'PASS' : 'FAIL';

    await check('operator status proof truth', async () => {
      const status = await requireOk(baseUrl, `/api/operator-status?tenantId=${encodeURIComponent(tenantId)}`, { timeoutMs: 10000 });
      const online = status.body?.data?.onlineRuntimeValidation;
      const providerExpected = report.providerReadiness?.externalProviderUnlocked === true;
      const passed = online?.internetValidated === true
        && online?.connectorReady === true
        && online?.proofLanes?.nativeInternetRetrieval?.state === 'PASS'
        && online?.proofLanes?.localGovernedReasoning?.state === 'PASS'
        && online?.proofLanes?.externalProviderReasoning?.state === (providerExpected ? 'PASS' : 'CONFIG_HOLD')
        && online?.statusFlags?.internet === 'INTERNET_VALIDATED'
        && online?.statusFlags?.connector === 'CONNECTOR_READY'
        && online?.statusFlags?.provider === (providerExpected ? 'PROVIDER_READY' : 'PROVIDER_KEY_MISSING_OR_DISABLED');
      return {
        passed,
        onlineRuntimeValidation: online ?? null,
        expectedProviderReady: providerExpected,
        blocker: passed ? undefined : 'Operator status did not expose separated native/local/provider proof-lane truth.',
      };
    });

    await check('ollama readiness truth', async () => {
      const status = await requestJson(baseUrl, '/api/connectivity/ollama/status', { timeoutMs: 5000 });
      const data = responseData(status);
      report.ollamaReadiness = data ?? null;
      const operatorStatus = await requireOk(baseUrl, `/api/operator-status?tenantId=${encodeURIComponent(tenantId)}`, { timeoutMs: 10000 });
      const online = operatorStatus.body?.data?.onlineRuntimeValidation;
      const passed = online?.ollamaReady === true
        ? data?.ok === true && Number(data?.modelCount) > 0
        : data?.ok !== true;
      return {
        passed,
        ollamaEndpoint: data?.endpoint ?? null,
        ollamaReady: online?.ollamaReady === true,
        ollamaStatus: data ?? null,
        blocker: passed ? undefined : 'OLLAMA_READY did not match a real Ollama status probe.',
      };
    });

    report.status = report.blockers.length === 0
      ? 'ONLINE_VALIDATION_PROOF_PASS'
      : 'ONLINE_VALIDATION_PROOF_FAILED';
  } catch (error) {
    report.blockers.push(error instanceof Error ? error.message : String(error));
  } finally {
    if (runtime) {
      report.stopProof = await stopPackagedRuntime(runtime).catch((error) => ({
        stopped: false,
        blocker: error instanceof Error ? error.message : String(error),
      }));
    }
    report.completedAt = new Date().toISOString();
    writeJsonProof(reportRelativePath, report);
  }

  if (report.status !== 'ONLINE_VALIDATION_PROOF_PASS') {
    console.error(`${report.status}: ${report.blockers.join('; ')}`);
    process.exit(1);
  }

  console.log(`${report.status}: report=${reportRelativePath}`);
}

await run();
