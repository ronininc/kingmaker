import path from 'node:path';
import {
  launchPackagedRuntime,
  requestJson,
  stopPackagedRuntime,
  writeJsonProof,
} from './solomon-packaged-runtime-utils.mjs';

const reportRelativePath = path.join('.test-runtime', 'proofs', 'live-internet-validation.json');
const runId = `live-internet-${Date.now()}`;
const tenantId = 'primary';
const userId = `live-internet-validation-${runId}`;
const requestedProofPort = Number(process.env.SOLOMON_PROOF_PORT ?? 3001);
if (!Number.isInteger(requestedProofPort) || requestedProofPort < 1024 || requestedProofPort > 65535) {
  throw new Error('SOLOMON_PROOF_PORT must be an integer from 1024 through 65535.');
}
let rootSessionToken = null;

const successTargets = [
  {
    name: 'iana-public-documentation',
    url: 'https://www.iana.org/help/example-domains',
    query: 'Use this public documentation page and summarize only what it contains: https://www.iana.org/help/example-domains',
  },
  {
    name: 'stable-public-documentation',
    url: 'https://www.rfc-editor.org/rfc/rfc9110.txt',
    query: 'Use this stable public documentation page to summarize what HTTP semantics are: https://www.rfc-editor.org/rfc/rfc9110.txt',
  },
];

const unavailableTarget = {
  name: 'unavailable-url-fail-closed',
  url: 'https://solomon-unavailable.invalid/',
  query: 'Use this unavailable source and report what it says: https://solomon-unavailable.invalid/',
};

function responseData(response) {
  return response.body?.data ?? response.body;
}

function normalizeUrl(value) {
  try {
    const parsed = new URL(String(value));
    parsed.hash = '';
    return parsed.toString().replace(/\/+$/, '/');
  } catch {
    return String(value || '').trim();
  }
}

function host(value) {
  try {
    return new URL(String(value)).hostname.toLowerCase();
  } catch {
    return '';
  }
}

function sourceIsGatewayOnly(source) {
  const url = String(source?.url || source?.fetchedUrl || '');
  const sample = String(source?.extractedTextSample || '');
  try {
    if (/\/api\/acquire\/?$/i.test(new URL(url).pathname)) return true;
  } catch {
    // fall through to sample checks
  }
  return sample.includes('"roninGateway":true') || sample.includes('RONININC_GATEWAY_PROOF_V1');
}

function isDisallowedPlaceholder(value) {
  const sourceHost = host(value);
  return sourceHost === 'example.com'
    || sourceHost === 'www.example.com'
    || sourceHost === 'example.org'
    || sourceHost === 'www.example.org'
    || sourceHost === 'example.net'
    || sourceHost === 'www.example.net'
    || sourceHost === 'example'
    || sourceHost.endsWith('.example');
}

function extractSourceRecord(acquireBody) {
  const proof = acquireBody?.proof ?? acquireBody;
  return proof?.sourceRecord ?? proof?.source ?? null;
}

function findMaterialForTarget(materials, targetUrl) {
  const target = normalizeUrl(targetUrl);
  return (Array.isArray(materials) ? materials : []).find((material) => {
    const url = normalizeUrl(material?.url);
    const fetchedUrl = normalizeUrl(material?.fetchedUrl);
    return url === target || fetchedUrl === target || host(url) === host(target);
  });
}

function screenshotMetadataHonest(materials) {
  return (Array.isArray(materials) ? materials : []).every((material) => {
    const status = String(material?.screenshotStatus || '');
    if (!/^(CAPTURED|NOT_CAPTURED|FAILED|UNSUPPORTED)$/.test(status)) return false;
    if (status === 'CAPTURED') {
      return Boolean(material?.previewUrl || material?.screenshotUrl) && Boolean(material?.screenshotPath);
    }
    if (status === 'FAILED' || status === 'UNSUPPORTED') {
      return typeof material?.screenshotFailureReason === 'string' && material.screenshotFailureReason.length > 0;
    }
    return true;
  });
}

function screenshotStats(materials) {
  const stats = { CAPTURED: 0, NOT_CAPTURED: 0, FAILED: 0, UNSUPPORTED: 0 };
  for (const material of Array.isArray(materials) ? materials : []) {
    const status = String(material?.screenshotStatus || 'NOT_CAPTURED').toUpperCase();
    if (status in stats) stats[status] += 1;
  }
  return stats;
}

function hasCapturedScreenshot(materials) {
  return (Array.isArray(materials) ? materials : []).some((material) => (
    material?.screenshotStatus === 'CAPTURED'
    && Boolean(material?.previewUrl || material?.screenshotUrl)
    && Boolean(material?.screenshotPath)
  ));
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
    throw new Error(`${pathname} returned ${response.status}: ${response.text?.slice(0, 600) || JSON.stringify(response.body)}`);
  }
  return response;
}

async function establishRootProofSession(baseUrl) {
  const credentials = {
    username: 'live-internet-proof-root',
    email: 'live-internet-proof-root@example.com',
    password: `LiveInternetProof-${runId}-Aa1!`,
  };
  const authStatus = await requireOk(baseUrl, '/api/auth/status');
  const authData = responseData(authStatus);
  if (authData?.bootstrapRequired === true) {
    // Fresh runtime demands an explicit ROOT bootstrap — provide it.
    const bootstrap = await requireOk(baseUrl, '/api/auth/bootstrap', {
      method: 'POST',
      body: credentials,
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
  // Sovereign local-owner flagship build: the loopback machine owner is admitted as an audited
  // ROOT identity without a password prompt — the same dual-path the clean-install proof accepts.
  // Loopback requests carry no bearer token; the server auto-admits localhost as the ROOT owner.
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

async function disableInternet(baseUrl, reason) {
  const response = await requireOk(baseUrl, '/api/connectivity/disable', {
    method: 'POST',
    body: { tenantId, actor: userId, reason },
  });
  const data = responseData(response);
  if (data?.action !== 'ONLINE_ACCESS_DISABLED' || data?.status?.internetAccessEnabled === true) {
    throw new Error('Connectivity disable request returned without proving permission OFF.');
  }
  return data;
}

async function validateHealthConnectivityTruth(baseUrl, expectedMode) {
  const [healthResponse, connectivityResponse] = await Promise.all([
    requireOk(baseUrl, '/api/health'),
    requireOk(baseUrl, '/api/connectivity/status'),
  ]);
  const health = responseData(healthResponse);
  const connectivity = responseData(connectivityResponse);
  const validationConnectivity = health?.onlineRuntimeValidation?.connectivity;
  const passed = Boolean(
    health?.internetMode === expectedMode
      && health?.nativeInternetMode === expectedMode
      && health?.nativeInternet?.runtimeMode === expectedMode
      && connectivity?.runtimeMode === expectedMode
      && validationConnectivity?.runtimeMode === expectedMode
      && health?.onlinePermission === (connectivity?.internetAccessEnabled ? 'ON' : 'OFF')
      && health?.connectorStatus === connectivity?.connectorStatus
      && health?.nativeInternet?.connectorStatus === connectivity?.connectorStatus
      && validationConnectivity?.connectorStatus === connectivity?.connectorStatus
      && health?.nativeInternet?.internetActuallyUsed === connectivity?.internetActuallyUsed
      && validationConnectivity?.internetActuallyUsed === connectivity?.internetActuallyUsed
      && health?.nativeInternet?.truthConsistent === true,
  );
  return {
    passed,
    expectedMode,
    healthInternetMode: health?.internetMode ?? null,
    healthPolicyMode: health?.internetPolicyMode ?? null,
    healthPermission: health?.onlinePermission ?? null,
    healthConnectorStatus: health?.connectorStatus ?? null,
    connectivityRuntimeMode: connectivity?.runtimeMode ?? null,
    connectivityPermission: connectivity?.internetAccessEnabled === true ? 'ON' : 'OFF',
    connectivityConnectorStatus: connectivity?.connectorStatus ?? null,
    proofState: health?.onlineRuntimeValidation?.proofState ?? null,
    truthConsistent: health?.nativeInternet?.truthConsistent === true,
    blocker: passed ? undefined : 'Health and connectivity returned contradictory native internet truth.',
  };
}

async function validateAcquireTarget(baseUrl, target) {
  const response = await requireOk(baseUrl, '/api/connectivity/acquire', {
    method: 'POST',
    timeoutMs: 25000,
    body: {
      tenantId,
      userId,
      url: target.url,
      purpose: `live internet validation target ${target.name}`,
      operatorApproved: true,
      timeoutMs: 15000,
    },
  });

  const data = responseData(response);
  const source = extractSourceRecord(data);
  const passed = Boolean(
    source
      && source.extractionStatus === 'SOURCE_EXTRACTED'
      && Number(source.contentLength) > 0
      && Number(source.statusCode) >= 200
      && Number(source.statusCode) < 400
      && source.networkProofId
      && source.auditHash
      && !sourceIsGatewayOnly(source)
      && !isDisallowedPlaceholder(source.url),
  );

  return {
    passed,
    name: target.name,
    targetUrl: target.url,
    fetchedUrl: source?.url ?? null,
    statusCode: source?.statusCode ?? null,
    contentLength: source?.contentLength ?? null,
    extractionState: source?.extractionStatus ?? null,
    proofId: source?.networkProofId ?? source?.id ?? null,
    sourceHash: source?.auditHash ?? null,
    timestamp: source?.timestamp ?? null,
    gatewayOnly: source ? sourceIsGatewayOnly(source) : null,
    placeholderFallback: source ? isDisallowedPlaceholder(source.url) : null,
    blocker: passed ? undefined : 'Target acquisition did not produce real SOURCE_EXTRACTED target proof.',
  };
}

async function validateEvaluateSynthesis(baseUrl, target) {
  const response = await requireOk(baseUrl, '/api/evaluate', {
    method: 'POST',
    timeoutMs: 30000,
    body: {
      tenantId,
      userId,
      sessionId: `${runId}-${target.name}`,
      query: target.query,
      structuredInputs: {
        requireExternalRetrieval: true,
        sourceUrl: target.url,
      },
      tags: ['governed-internet-validation'],
    },
  });
  const data = responseData(response);
  const answer = String(data?.answer ?? '');
  const material = findMaterialForTarget(data?.sourceMaterials ?? data?.sourcesUsed, target.url);
  const passed = Boolean(
    data?.internetUsed === true
      && material
      && material.url
      && material.fetchedUrl
      && material.proofId
      && material.sourceHash
      && material.timestamp
      && material.extractionState === 'SOURCE_EXTRACTED'
      && /Executive Summary/i.test(answer)
      && /Narrated Summary/i.test(answer)
      && /Evidence Summary/i.test(answer)
      && !/Internet-backed decision synthesis/i.test(answer)
      && !/Business Growth Framework|generic business/i.test(answer)
      && !isDisallowedPlaceholder(material.url)
      && !isDisallowedPlaceholder(material.fetchedUrl),
  );

  return {
    passed,
    internetUsed: data?.internetUsed === true,
    sourceMaterialsCount: Array.isArray(data?.sourceMaterials) ? data.sourceMaterials.length : 0,
    material: material ?? null,
    answerPreview: answer.slice(0, 1000),
    blocker: passed ? undefined : 'Evaluate response did not synthesize extracted content with complete source attribution.',
  };
}

async function validateUnavailableTarget(baseUrl) {
  const acquire = await requestJson(baseUrl, '/api/connectivity/acquire', {
    method: 'POST',
    timeoutMs: 20000,
    body: {
      tenantId,
      userId,
      url: unavailableTarget.url,
      purpose: 'live internet validation unavailable target',
      operatorApproved: true,
      timeoutMs: 8000,
    },
  });

  const evaluation = await requireOk(baseUrl, '/api/evaluate', {
    method: 'POST',
    timeoutMs: 30000,
    body: {
      tenantId,
      userId,
      sessionId: `${runId}-unavailable`,
      query: unavailableTarget.query,
      tags: ['governed-internet-validation'],
    },
  });

  const data = responseData(evaluation);
  const answer = String(data?.answer ?? '');
  const passed = acquire.ok === false
    && data?.internetUsed !== true
    && /INTERNET_UNAVAILABLE|No external sources used|LIMITED EVIDENCE/i.test(answer)
    && (!Array.isArray(data?.sourceMaterials) || data.sourceMaterials.length === 0);

  return {
    passed,
    acquireStatus: acquire.status,
    acquireOk: acquire.ok,
    internetUsed: data?.internetUsed === true,
    sourceMaterialsCount: Array.isArray(data?.sourceMaterials) ? data.sourceMaterials.length : 0,
    answerPreview: answer.slice(0, 800),
    blocker: passed ? undefined : 'Unavailable target did not fail closed cleanly.',
  };
}

async function validateAiThisMonthPrompt(baseUrl) {
  const response = await requireOk(baseUrl, '/api/evaluate', {
    method: 'POST',
    timeoutMs: 35000,
    body: {
      tenantId,
      userId,
      sessionId: `${runId}-ai-this-month`,
      query: 'What happened in AI this month?',
      tags: ['governed-internet-validation'],
    },
  });
  const data = responseData(response);
  const answer = String(data?.answer ?? '');
  const materials = Array.isArray(data?.sourceMaterials) ? data.sourceMaterials : [];
  const passed = Boolean(
    data?.internetUsed === true
      && materials.length > 0
      && materials.every((material) => material.url && material.proofId && material.sourceHash && material.timestamp)
      && /Executive Summary/i.test(answer)
      && /Narrated Summary/i.test(answer)
      && /Evidence Summary/i.test(answer)
      && !/Internet-backed decision synthesis/i.test(answer)
      && !/Business Growth Framework|generic business/i.test(answer)
      && materials.every((material) => !isDisallowedPlaceholder(material.url) && !isDisallowedPlaceholder(material.fetchedUrl))
      && screenshotMetadataHonest(materials)
      && hasCapturedScreenshot(materials),
  );

  return {
    passed,
    internetUsed: data?.internetUsed === true,
    sourceMaterials: materials,
    screenshotStats: screenshotStats(materials),
    answerPreview: answer.slice(0, 3000),
    blocker: passed ? undefined : 'AI-this-month prompt did not use real governed sources with at least one captured screenshot.',
  };
}

async function validateReleaseDecisionPrompt(baseUrl) {
  const response = await requireOk(baseUrl, '/api/evaluate', {
    method: 'POST',
    timeoutMs: 35000,
    body: {
      tenantId,
      userId,
      sessionId: `${runId}-release-decision`,
      query: 'Should I release Solomon now? Use the internet.',
      tags: ['governed-internet-validation'],
    },
  });
  const data = responseData(response);
  const answer = String(data?.answer ?? '');
  const materials = Array.isArray(data?.sourceMaterials) ? data.sourceMaterials : [];
  const passed = Boolean(
    data?.internetUsed === true
      && materials.length > 0
      && materials.every((material) => material.url && material.proofId && material.sourceHash && material.timestamp)
      && /Executive Summary/i.test(answer)
      && /Narrated Summary/i.test(answer)
      && /Evidence Summary/i.test(answer)
      && !/Internet-backed decision synthesis/i.test(answer)
      && /controlled Windows customer-test|controlled Windows customer/i.test(answer)
      && !/Business Growth Framework|generic business|generic governance template/i.test(answer)
      && materials.every((material) => !isDisallowedPlaceholder(material.url) && !isDisallowedPlaceholder(material.fetchedUrl))
      && screenshotMetadataHonest(materials),
  );

  return {
    passed,
    internetUsed: data?.internetUsed === true,
    sourceMaterials: materials,
    screenshotStats: screenshotStats(materials),
    answerPreview: answer.slice(0, 3000),
    blocker: passed ? undefined : 'Release decision prompt did not use real governed internet-backed synthesis.',
  };
}

async function validateSourcesQuestion(baseUrl) {
  const response = await requireOk(baseUrl, '/api/evaluate', {
    method: 'POST',
    timeoutMs: 20000,
    body: {
      tenantId,
      userId,
      sessionId: `${runId}-sources-used`,
      query: 'What sources were used?',
      tags: ['governed-internet-validation'],
    },
  });
  const data = responseData(response);
  const answer = String(data?.answer ?? '');
  const materials = Array.isArray(data?.sourceMaterials) ? data.sourceMaterials : [];
  const passed = materials.length > 0
    && materials.every((material) => material.url && material.proofId && material.sourceHash && material.timestamp)
    && screenshotMetadataHonest(materials)
    && /source/i.test(answer);

  return {
    passed,
    sourceMaterials: materials,
    screenshotStats: screenshotStats(materials),
    answerPreview: answer.slice(0, 1000),
    blocker: passed ? undefined : 'Source attribution question did not return exact source materials.',
  };
}

async function run() {
  let runtime = null;
  const report = {
    status: 'LIVE_INTERNET_VALIDATION_FAILED',
    startedAt: new Date().toISOString(),
    completedAt: null,
    baseUrl: null,
    checks: [],
    blockers: [],
    stopProof: null,
  };

  async function check(name, fn) {
    const startedAt = new Date().toISOString();
    try {
      const details = await fn();
      const passed = details?.passed === true;
      report.checks.push({
        name,
        startedAt,
        completedAt: new Date().toISOString(),
        ...details,
        status: passed ? 'PASS' : 'FAIL',
      });
      if (!passed) report.blockers.push(`${name}: ${details?.blocker || 'failed'}`);
      return details;
    } catch (error) {
      const blocker = error instanceof Error ? error.message : String(error);
      report.checks.push({
        name,
        startedAt,
        completedAt: new Date().toISOString(),
        passed: false,
        status: 'FAIL',
        blocker,
      });
      report.blockers.push(`${name}: ${blocker}`);
      return { passed: false, blocker };
    }
  }

  try {
    runtime = await launchPackagedRuntime({
      runtimeSource: 'current-package',
      failIfAlreadyRunning: true,
      timeoutMs: 70000,
      port: requestedProofPort,
    });
    report.baseUrl = runtime.baseUrl;
    const baseUrl = runtime.baseUrl;

    await check('health', async () => ({
      passed: runtime.health?.body?.ok === true,
      health: runtime.health?.body ?? null,
      blocker: runtime.health?.body?.ok === true ? undefined : 'Installed runtime did not return ok:true health.',
    }));
    const authProof = await check('root proof session', async () => establishRootProofSession(baseUrl));
    if (authProof?.passed !== true) {
      throw new Error('ROOT proof session could not be established; protected live checks were not attempted.');
    }

    await check('local-only baseline', async () => {
      await disableInternet(baseUrl, 'live internet validation local-only baseline');
      const status = await requireOk(baseUrl, '/api/connectivity/status');
      const data = responseData(status);
      const passed = data?.runtimeMode === 'LOCAL_ONLY' && data?.internetActuallyUsed !== true;
      return {
        passed,
        runtimeMode: data?.runtimeMode,
        internetActuallyUsed: data?.internetActuallyUsed,
        blocker: passed ? undefined : 'Baseline did not return LOCAL_ONLY with internetActuallyUsed:false.',
      };
    });
    await check('local-only health/connectivity truth', async () => validateHealthConnectivityTruth(baseUrl, 'LOCAL_ONLY'));

    for (const target of successTargets) {
      await check(`acquire ${target.name}`, async () => validateAcquireTarget(baseUrl, target));
      await check(`synthesize ${target.name}`, async () => validateEvaluateSynthesis(baseUrl, target));
    }
    await check('governed-online health/connectivity truth', async () => validateHealthConnectivityTruth(baseUrl, 'GOVERNED_ONLINE'));

    await check(unavailableTarget.name, async () => validateUnavailableTarget(baseUrl));
    await check('installed AI this month prompt', async () => validateAiThisMonthPrompt(baseUrl));
    await check('installed release decision internet prompt', async () => validateReleaseDecisionPrompt(baseUrl));
    await check('installed source attribution prompt', async () => validateSourcesQuestion(baseUrl));

    await check('restore local-only', async () => {
      await disableInternet(baseUrl, 'live internet validation final cleanup');
      const status = await requireOk(baseUrl, '/api/connectivity/status');
      const data = responseData(status);
      const passed = data?.runtimeMode === 'LOCAL_ONLY' && data?.internetActuallyUsed !== true;
      return {
        passed,
        runtimeMode: data?.runtimeMode,
        internetActuallyUsed: data?.internetActuallyUsed,
        blocker: passed ? undefined : 'Final cleanup left runtime in online/source-used state.',
      };
    });
    await check('restored local-only health/connectivity truth', async () => validateHealthConnectivityTruth(baseUrl, 'LOCAL_ONLY'));

    report.status = report.blockers.length === 0
      ? 'LIVE_INTERNET_VALIDATION_PASS'
      : 'LIVE_INTERNET_VALIDATION_FAILED';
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

  if (report.status !== 'LIVE_INTERNET_VALIDATION_PASS') {
    console.error(`${report.status}: ${report.blockers.join('; ')}`);
    process.exit(1);
  }

  console.log(`${report.status}: ${report.checks.length} checks passed; report=.test-runtime/proofs/live-internet-validation.json`);
}

await run();
