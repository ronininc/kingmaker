import fs from 'node:fs';
import path from 'node:path';
import {
  launchPackagedRuntime,
  requestJson,
  root,
  stopPackagedRuntime,
  writeJsonProof,
} from './solomon-packaged-runtime-utils.mjs';
import { resolveRepoPackagedExecutable } from './lib/packaged-executable.mjs';

// Which packaged Solomon to check: the clean-install copy when its proof exists
// (npm run solomon:validate:clean-install), else the current unpacked package this
// host built. With neither, say exactly which command produces one.
function selectPackagedHealthSource(rootDir = root) {
  if (fs.existsSync(path.join(rootDir, '.test-runtime', 'proofs', 'clean-install-report.json'))) {
    return { runtimeSource: 'clean-install', prerequisite: null };
  }
  const packaged = resolveRepoPackagedExecutable(rootDir);
  if (packaged.exists) return { runtimeSource: 'current-package', prerequisite: null, exePath: packaged.exePath };
  return {
    runtimeSource: null,
    prerequisite: `No packaged Solomon to check. Build one first: \`${packaged.packageHint}\` (produces ${packaged.exePath}), then re-run \`npm run solomon:packaged-health-proof\`. To check an installed copy instead, run \`npm run solomon:validate:clean-install\` first.`,
  };
}

const reportRelativePath = '.test-runtime/proofs/packaged-health-proof.json';
const port = Number(process.env.SOLOMON_PACKAGED_HEALTH_PORT ?? process.env.PORT ?? 3001);

function responseData(response) {
  return response?.body?.data ?? response?.body ?? null;
}

function statusOf(response) {
  return {
    ok: response?.ok === true,
    status: response?.status ?? 0,
    data: responseData(response),
  };
}

let runtime = null;
let report = {
  status: 'PACKAGED_HEALTH_PROOF_FAILED',
  startedAt: new Date().toISOString(),
  completedAt: null,
  transport: 'HTTP_LOOPBACK',
  port,
  baseUrl: `http://127.0.0.1:${port}`,
  healthPath: '/api/health',
  ipcHealthPath: null,
  checks: [],
  blocker: null,
};

const source = selectPackagedHealthSource();
report.runtimeSource = source.runtimeSource;
try {
  if (!source.runtimeSource) {
    console.error(`PREREQUISITE: ${source.prerequisite}`);
    throw new Error(source.prerequisite);
  }
  runtime = await launchPackagedRuntime({ port, failIfAlreadyRunning: false, runtimeSource: source.runtimeSource, timeoutMs: 150_000 });
  const baseUrl = runtime.baseUrl;
  report.baseUrl = baseUrl;

  const health = statusOf(runtime.health);
  // Cold first calls on a freshly launched package legitimately take several seconds
  // (runtime-build-info measured ~9 s on a cold Linux package); use realistic timeouts.
  const buildInfo = statusOf(await requestJson(baseUrl, '/api/runtime-build-info', { timeoutMs: 45_000 }));
  const connectivity = statusOf(await requestJson(baseUrl, '/api/connectivity/status?tenantId=primary', { timeoutMs: 45_000 }));

  report.checks = [
    {
      name: 'backend health endpoint',
      path: '/api/health',
      passed: Boolean(health.ok && health.data?.ok !== false && health.data?.runtimeEdition),
      runtimeEdition: health.data?.runtimeEdition,
      runtimeSurface: health.data?.runtimeSurface,
      systemMode: health.data?.systemMode,
      internetMode: health.data?.internetMode,
    },
    {
      name: 'runtime build info endpoint',
      path: '/api/runtime-build-info',
      passed: buildInfo.ok && buildInfo.data?.runtimeMode === 'packaged' && Boolean(buildInfo.data?.buildId),
      buildId: buildInfo.data?.buildId,
      runtimeMode: buildInfo.data?.runtimeMode,
      runtimeBundlePath: buildInfo.data?.runtimeBundlePath,
      appDataPath: buildInfo.data?.appDataPath,
    },
    {
      name: 'gateway truth status endpoint',
      path: '/api/connectivity/status?tenantId=primary',
      passed: connectivity.ok
        && typeof connectivity.data?.internetEnabled === 'boolean'
        && typeof connectivity.data?.internetActuallyUsed === 'boolean',
      gatewayUrl: connectivity.data?.gatewayUrl,
      gatewayValidated: connectivity.data?.gatewayValidated,
      gatewayExtractionState: connectivity.data?.gatewayExtractionState,
      internetEnabled: connectivity.data?.internetEnabled,
      internetActuallyUsed: connectivity.data?.internetActuallyUsed,
    },
  ];

  const failed = report.checks.filter((check) => !check.passed);
  report.status = failed.length === 0 ? 'PACKAGED_HEALTH_PROOF_PASS' : 'PACKAGED_HEALTH_PROOF_FAILED';
  report.blocker = failed.length === 0 ? null : `failed checks: ${failed.map((check) => check.name).join(', ')}`;
  report.settingsTruth = {
    backendHealthSource: '/api/health',
    packagedBackendHealthUrl: `${baseUrl}/api/health`,
    gatewayTruthSource: '/api/connectivity/status',
    gatewayRefreshAction: 'POST /api/connectivity/gateway-health',
    disclosure: 'Settings displays backend health from /api/health and gateway truth from governed connectivity status. Refresh Gateway Health performs a guarded source-proof acquisition.',
  };
} catch (error) {
  report.blocker = error instanceof Error ? error.message : String(error);
} finally {
  try {
    report.stopProof = runtime ? await stopPackagedRuntime(runtime) : null;
  } catch (stopError) {
    report.stopProof = { stopped: false, error: stopError instanceof Error ? stopError.message : String(stopError) };
    if (report.status === 'PACKAGED_HEALTH_PROOF_PASS') {
      report.status = 'PACKAGED_HEALTH_PROOF_FAILED';
      report.blocker = 'packaged runtime health passed but runtime did not stop cleanly';
    }
  }
  report.completedAt = new Date().toISOString();
  writeJsonProof(reportRelativePath, report);
  console.log(JSON.stringify({
    status: report.status,
    baseUrl: report.baseUrl,
    healthPath: report.healthPath,
    reportPath: reportRelativePath,
    blocker: report.blocker,
  }, null, 2));
  if (report.status !== 'PACKAGED_HEALTH_PROOF_PASS') process.exit(1);
}
