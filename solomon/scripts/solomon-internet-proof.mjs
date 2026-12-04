import fs from 'node:fs';
import path from 'node:path';
import {
  findAvailableLoopbackPort,
  launchPackagedRuntime,
  probeHealth,
  stopPackagedRuntime,
} from './solomon-packaged-runtime-utils.mjs';

const root = process.cwd();
const explicitBaseUrl = (process.env.SOLOMON_BASE_URL || '').trim().replace(/\/+$/, '');
const configuredPort = (process.env.SOLOMON_INTERNET_PROOF_PORT || '').trim();
const requestedPort = configuredPort ? Number(configuredPort) : await findAvailableLoopbackPort();
if (!Number.isInteger(requestedPort) || requestedPort < 1024 || requestedPort > 65535) {
  throw new Error('SOLOMON_INTERNET_PROOF_PORT must be an integer from 1024 through 65535.');
}
let baseUrl = explicitBaseUrl || `http://127.0.0.1:${requestedPort}`;
let rootSessionToken = (process.env.SOLOMON_ROOT_SESSION_TOKEN || '').trim() || null;
const safeTestUrl = process.env.SOLOMON_SAFE_TEST_URL || 'https://www.rfc-editor.org/rfc/rfc9110.txt';
const approved = process.argv.includes('--approved') || process.env.SOLOMON_APPROVE_INTERNET_PROOF === '1';
const proofDir = path.join(root, '.test-runtime', 'proofs');
const proofPath = path.join(proofDir, 'internet-fetch-proof.json');

function assertInsideWorkspace(targetPath) {
  const resolvedRoot = path.resolve(root);
  const resolvedTarget = path.resolve(targetPath);
  if (!resolvedTarget.startsWith(resolvedRoot + path.sep)) {
    throw new Error(`Refusing to write proof outside workspace: ${resolvedTarget}`);
  }
}

function writeProof(report) {
  fs.mkdirSync(proofDir, { recursive: true });
  assertInsideWorkspace(proofPath);
  fs.writeFileSync(proofPath, `${JSON.stringify(report, null, 2)}\n`);
}

async function requestJson(pathname, init = {}) {
  const response = await fetch(`${baseUrl}${pathname}`, {
    ...init,
    headers: {
      'content-type': 'application/json',
      'x-tenant-id': 'primary',
      ...(rootSessionToken ? { authorization: `Bearer ${rootSessionToken}` } : {}),
      ...(init.headers || {}),
    },
  });
  const text = await response.text();
  let body = null;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    body = { raw: text };
  }
  return { ok: response.ok, status: response.status, body };
}

function responseData(response) {
  return response?.body?.data ?? response?.body;
}

function connectivityState(response) {
  const data = responseData(response);
  return data?.status ?? data;
}

async function establishRootProofSession() {
  const authStatus = await requestJson('/api/auth/status');
  if (!authStatus.ok || authStatus.body?.ok === false) {
    throw new Error(`Auth status failed before internet proof (${authStatus.status}).`);
  }
  const authData = responseData(authStatus);

  if (rootSessionToken) {
    if (authData?.authenticated !== true || authData?.account?.role !== 'ROOT') {
      throw new Error('SOLOMON_ROOT_SESSION_TOKEN did not authenticate a ROOT account.');
    }
    return { authenticated: true, accountRole: 'ROOT', source: 'operator-token', secretRecorded: false };
  }

  if (authData?.bootstrapRequired !== true) {
    throw new Error('Runtime is already bootstrapped; provide SOLOMON_ROOT_SESSION_TOKEN instead of guessing credentials.');
  }
  const runId = `${Date.now()}-${process.pid}`;
  const bootstrap = await requestJson('/api/auth/bootstrap', {
    method: 'POST',
    body: JSON.stringify({
      username: 'internet-proof-root',
      email: 'internet-proof-root@example.com',
      password: `InternetProof-${runId}-Aa1!`,
    }),
  });
  const bootstrapData = responseData(bootstrap);
  const token = bootstrapData?.sessionToken;
  if (!bootstrap.ok || typeof token !== 'string' || token.length < 20 || bootstrapData?.account?.role !== 'ROOT') {
    throw new Error(`Fresh proof runtime did not bootstrap a valid ROOT session (${bootstrap.status}).`);
  }
  rootSessionToken = token;
  return { authenticated: true, accountRole: 'ROOT', source: 'isolated-bootstrap', secretRecorded: false };
}

const startedAt = new Date().toISOString();
const report = {
  status: 'INTERNET_UNPROVEN',
  baseUrl,
  requestedPort,
  isolatedRuntime: !explicitBaseUrl,
  safeTestUrl,
  approved,
  startedAt,
  completedAt: null,
  disabledModeCheck: null,
  approvedFetch: null,
  finalLocalOnlyRestore: null,
  rootSessionProof: null,
  blocker: null,
};
let launchedRuntime = null;

try {
  if (!explicitBaseUrl) {
    launchedRuntime = await launchPackagedRuntime({
      port: requestedPort,
      failIfAlreadyRunning: true,
      runtimeSource: 'current-package',
    });
    baseUrl = launchedRuntime.baseUrl;
    report.baseUrl = baseUrl;
  } else if (!await probeHealth(baseUrl)) {
    throw new Error(`No runtime responded at ${baseUrl}; set SOLOMON_BASE_URL or run packaged runtime.`);
  }

  report.rootSessionProof = await establishRootProofSession();

  const disabled = await requestJson('/api/connectivity/disable', {
    method: 'POST',
    body: JSON.stringify({
      actor: 'solomon-internet-proof',
      reason: 'Fail-closed disabled-mode proof before approved internet fetch.',
    }),
  });
  report.disabledModeCheck = disabled.body;

  const disabledState = connectivityState(disabled);
  if (!disabled.ok || disabledState?.internetAccessEnabled === true || disabledState?.internetActuallyUsed === true) {
    throw new Error('Internet disabled check failed or claimed internetActuallyUsed:true.');
  }

  if (!approved) {
    report.blocker = 'Explicit approval missing. Rerun with --approved or SOLOMON_APPROVE_INTERNET_PROOF=1.';
    report.completedAt = new Date().toISOString();
    writeProof(report);
    console.log('INTERNET_UNPROVEN: explicit approval missing; no outbound fetch attempted.');
    process.exitCode = 1;
  } else {

    const acquired = await requestJson('/api/connectivity/acquire', {
      method: 'POST',
      body: JSON.stringify({
        url: safeTestUrl,
        operatorApproved: true,
        tenantId: 'primary',
        userId: 'solomon-internet-proof',
        purpose: 'release-blocker approved internet fetch proof',
        timeoutMs: 10000,
      }),
    });
    report.approvedFetch = acquired.body;

    const acquisition = acquired.body?.proof ?? acquired.body;
    const source = acquisition?.sourceRecord;
    const sourceExtracted = source?.extractionStatus === 'SOURCE_EXTRACTED';
    const sourceProofReady = Boolean(
      acquired.ok &&
      acquisition?.ok === true &&
      sourceExtracted &&
      source?.url &&
      source?.timestamp &&
      Number(source?.statusCode) >= 200 &&
      Number(source?.statusCode) < 400 &&
      Number(source?.contentLength) > 0 &&
      source?.auditHash
    );

    const restored = await requestJson('/api/connectivity/disable', {
      method: 'POST',
      body: JSON.stringify({
        actor: 'solomon-internet-proof',
        reason: 'Restore LOCAL_ONLY posture after approved proof fetch.',
      }),
    });
    report.finalLocalOnlyRestore = restored.body;

    if (!sourceProofReady) {
      throw new Error('Approved fetch did not produce complete SOURCE_EXTRACTED source proof.');
    }

    const restoredState = connectivityState(restored);
    if (restoredState?.internetAccessEnabled === true || restoredState?.internetActuallyUsed === true || restoredState?.onlineConnectorValidated === true) {
      throw new Error('LOCAL_ONLY restore failed after internet proof.');
    }

    report.status = 'INTERNET_READY';
    report.completedAt = new Date().toISOString();
    writeProof(report);
    console.log(`INTERNET_READY: ${source.url} status=${source.statusCode} contentLength=${source.contentLength} auditHash=${source.auditHash}`);
  }
} catch (error) {
  report.status = 'INTERNET_UNPROVEN';
  report.blocker = error instanceof Error ? error.message : String(error);
  report.completedAt = new Date().toISOString();
  writeProof(report);
  console.log(`INTERNET_UNPROVEN: ${report.blocker}`);
  process.exitCode = 1;
} finally {
  if (launchedRuntime) {
    await stopPackagedRuntime(launchedRuntime).catch(() => null);
  }
}
