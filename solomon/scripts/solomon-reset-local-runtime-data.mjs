import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { probeHealth, requestJson, root, writeJsonProof } from './solomon-packaged-runtime-utils.mjs';

const startedAt = new Date().toISOString();
const reportRelativePath = path.join('.test-runtime', 'proofs', 'reset-local-runtime-data.json');

function safeInsideRoot(candidate) {
  const resolvedRoot = path.resolve(root);
  const resolved = path.resolve(candidate);
  if (!resolved.startsWith(resolvedRoot + path.sep) && resolved !== resolvedRoot) {
    throw new Error(`Refusing to reset path outside workspace: ${resolved}`);
  }
  return resolved;
}

function rmDir(candidate) {
  const resolved = safeInsideRoot(candidate);
  fs.rmSync(resolved, { recursive: true, force: true });
  return resolved;
}

function mkdir(candidate) {
  const resolved = safeInsideRoot(candidate);
  fs.mkdirSync(resolved, { recursive: true });
  return resolved;
}

function readJsonIfExists(candidate) {
  if (!fs.existsSync(candidate)) return null;
  try {
    return JSON.parse(fs.readFileSync(candidate, 'utf8'));
  } catch {
    return null;
  }
}

function sha256Text(value) {
  return createHash('sha256').update(value).digest('hex').toUpperCase();
}

async function resetRunningRuntimeIfPresent(report) {
  const health = await probeHealth('http://127.0.0.1:3001');
  if (!health) {
    report.runningRuntimeReset = { attempted: false, reason: 'NO_RUNTIME_ON_3001' };
    return;
  }
  const reset = await requestJson('http://127.0.0.1:3001', '/api/runtime-build-info/reset-local-runtime-data', {
    method: 'POST',
    timeoutMs: 30000,
    body: {
      confirmation: 'RESET_LOCAL_RUNTIME_DATA',
      actorId: 'solomon-reset-local-runtime-data-cli',
    },
  });
  report.runningRuntimeReset = {
    attempted: true,
    ok: reset.ok && reset.body?.ok !== false,
    status: reset.status,
    bodyStatus: reset.body?.data?.status ?? reset.body?.status ?? null,
    auditEventId: reset.body?.data?.auditProof?.eventId ?? null,
  };
  if (!report.runningRuntimeReset.ok) {
    const staleRuntimeEndpointMissing = reset.status === 404
      || /Cannot POST \/api\/runtime-build-info\/reset-local-runtime-data/i.test(reset.text ?? '');
    if (staleRuntimeEndpointMissing) {
      report.runningRuntimeReset = {
        ...report.runningRuntimeReset,
        ok: false,
        skipped: true,
        reason: 'STALE_RUNTIME_RESET_ENDPOINT_MISSING',
      };
      return;
    }
    throw new Error(`Running runtime reset failed: ${reset.text?.slice(0, 500) ?? reset.status}`);
  }
}

async function main() {
  const report = {
    status: 'LOCAL_RUNTIME_DATA_RESET_FAILED',
    startedAt,
    completedAt: null,
    deletedPaths: [],
    recreatedPaths: [],
    runningRuntimeReset: null,
    cleanInstallRuntimeReset: null,
    resetScopeHash: null,
  };

  await resetRunningRuntimeIfPresent(report);

  const cleanReportPath = path.join(root, '.test-runtime', 'proofs', 'clean-install-report.json');
  const cleanReport = readJsonIfExists(cleanReportPath);
  if (cleanReport?.runtimeDataDir && typeof cleanReport.runtimeDataDir === 'string') {
    report.deletedPaths.push(rmDir(cleanReport.runtimeDataDir));
    report.recreatedPaths.push(mkdir(cleanReport.runtimeDataDir));
    report.cleanInstallRuntimeReset = {
      attempted: true,
      runtimeDataDir: cleanReport.runtimeDataDir,
    };
  } else {
    report.cleanInstallRuntimeReset = {
      attempted: false,
      reason: 'NO_CLEAN_INSTALL_REPORT',
    };
  }

  for (const rel of [
    'data/sqlite',
    'data/uploads',
    'data/exports',
    'data/codegen-projects',
    'data/fabrication-previews',
    'server/data/sqlite',
    'server/data/uploads',
    'server/data/exports',
    'server/data/codegen-projects',
    'server/data/fabrication-previews',
    '.test-runtime/clean-install',
    '.test-runtime/ci',
  ]) {
    report.deletedPaths.push(rmDir(path.join(root, rel)));
  }

  for (const rel of [
    'data/sqlite',
    'data/uploads',
    'data/exports',
    'server/data/sqlite',
    'server/data/uploads',
    'server/data/exports',
    '.test-runtime/proofs',
  ]) {
    report.recreatedPaths.push(mkdir(path.join(root, rel)));
  }

  report.resetScopeHash = sha256Text(JSON.stringify({
    deletedPaths: report.deletedPaths,
    recreatedPaths: report.recreatedPaths,
    runningRuntimeReset: report.runningRuntimeReset,
    cleanInstallRuntimeReset: report.cleanInstallRuntimeReset,
  }));
  report.status = 'LOCAL_RUNTIME_DATA_RESET_PASS';
  report.completedAt = new Date().toISOString();
  const proofPath = writeJsonProof(reportRelativePath, report);
  console.log(`LOCAL_RUNTIME_DATA_RESET_PASS: ${proofPath}`);
}

main().catch((error) => {
  const report = {
    status: 'LOCAL_RUNTIME_DATA_RESET_FAILED',
    startedAt,
    completedAt: new Date().toISOString(),
    blocker: error instanceof Error ? error.message : String(error),
  };
  writeJsonProof(reportRelativePath, report);
  console.error(`LOCAL_RUNTIME_DATA_RESET_FAILED: ${report.blocker}`);
  process.exit(1);
});
