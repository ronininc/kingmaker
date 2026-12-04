import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  addCheck,
  assertInsideWorkspace,
  exists,
  finalizeProof,
  makeReport,
  mtimeMs,
  readJson,
  root,
} from './solomon-pass5-proof-utils.mjs';

const report = makeReport('CUSTOMER_RUNTIME_PROOF_FAILED');

function sha256(value) {
  return createHash('sha256').update(value).digest('hex');
}

function installSilently(installerPath, installDir, runtimeHome, runtimeDataDir, secureRoot, logPath) {
  const result = spawnSync(installerPath, ['/S', '/currentuser', `/LOG=${logPath}`, `/D=${installDir}`], {
    cwd: root,
    encoding: 'utf8',
    timeout: 600000,
    windowsHide: true,
    env: {
      ...process.env,
      SOLOMON_DESKTOP_RUNTIME_HOME: runtimeHome,
      SOLOMON_RUNTIME_ROOT: runtimeHome,
      SOLOMON_RUNTIME_DATA_DIR: runtimeDataDir,
      SOLOMON_DATA_DIR: runtimeDataDir,
      SOLOMON_SECURE_ROOT: secureRoot,
      SOLOMON_KEYS_ROOT: join(secureRoot, 'keys'),
    },
  });
  return {
    status: result.status,
    signal: result.signal,
    stdout: result.stdout,
    stderr: result.stderr,
  };
}

try {
  const installerRelative = 'desktop/dist/Solomon-Setup-1.0.0.exe';
  const unpackedRelative = 'desktop/dist/win-unpacked/Solomon.exe';
  const cleanInstall = readJson('.test-runtime/proofs/clean-install-report.json');
  const deployment = readJson('.test-runtime/proofs/deployment-runtime-proof.json');
  const smoke = readJson('desktop/dist/smoke-runtime/smoke-report.json');
  const buildIdentity = readJson('solomon-build.json');

  addCheck(report, 'installer and unpacked runtime exist', exists(installerRelative) && exists(unpackedRelative), `${installerRelative} and ${unpackedRelative}`);
  const sourceMaxMtime = Math.max(
    mtimeMs('package.json'),
    mtimeMs('app/src/lib/api.ts'),
    mtimeMs('tests/flagship/run.ts'),
    mtimeMs('server/src/runtime/autonomous-repair-loop.ts'),
    mtimeMs('server/src/runtime/soak-stability-framework.ts'),
    mtimeMs('server/src/runtime/fabrication-execution-adapters.ts'),
  );
  addCheck(
    report,
    'packaged artifacts are newer than scoped pass5 sources',
    mtimeMs(installerRelative) + 2000 >= sourceMaxMtime && mtimeMs(unpackedRelative) + 2000 >= sourceMaxMtime,
    'package:test must rebuild the installer after scoped pass5 source changes',
  );

  addCheck(report, 'clean install proof passed', cleanInstall.status === 'CLEAN_INSTALL_PASS', `status=${cleanInstall.status}`);
  addCheck(report, 'deployment runtime proof passed', deployment.status === 'DEPLOYMENT_RUNTIME_PROOF_PASS', `status=${deployment.status}`);
  addCheck(report, 'packaged smoke passed', smoke.ok === true && smoke.packaged === true, `ok=${smoke.ok} packaged=${smoke.packaged}`);
  addCheck(report, 'build identity is packaged', buildIdentity.runtimeMode === 'packaged' && buildIdentity.sourceRef !== 'dev', `runtimeMode=${buildIdentity.runtimeMode} sourceRef=${buildIdentity.sourceRef}`);

  const health = deployment.checks?.find((check) => check.name === 'health')?.health?.body?.data ?? smoke.checks?.health?.data;
  addCheck(
    report,
    'operator status remains truthful',
    health?.systemMode === 'SAFE_MODE'
      && health?.externalConnectorReady === false
      && health?.publicSaasReady === false
      && health?.signedReleaseReady === false,
    `systemMode=${health?.systemMode} external=${health?.externalConnectorReady} publicSaas=${health?.publicSaasReady}`,
  );
  addCheck(
    report,
    'online acquisition path is abstracted and blocked without proof',
    Boolean(health?.onlineRuntimeValidation)
      && ['BLOCKED', 'PROVED'].includes(health.onlineRuntimeValidation.proofState)
      && health.onlineRuntimeValidation.connectivity?.internetActuallyUsed === false,
    `proofState=${health?.onlineRuntimeValidation?.proofState} internetUsed=${health?.onlineRuntimeValidation?.connectivity?.internetActuallyUsed}`,
  );

  const validationRoot = join(root, '.test-runtime', 'customer-runtime-validation', new Date().toISOString().replace(/[:.]/g, '-'));
  const installDir = join(validationRoot, 'Solomon');
  const runtimeHome = join(validationRoot, 'runtime');
  const runtimeDataDir = join(runtimeHome, 'data');
  const secureRoot = join(validationRoot, 'secure');
  const markerPath = join(runtimeDataDir, 'customer-preservation-marker.json');
  const installerPath = join(root, installerRelative);
  for (const candidate of [validationRoot, installDir, runtimeHome, runtimeDataDir, secureRoot, markerPath]) assertInsideWorkspace(candidate);
  rmSync(validationRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 250 });
  mkdirSync(runtimeDataDir, { recursive: true });
  mkdirSync(secureRoot, { recursive: true });

  const firstInstall = installSilently(installerPath, installDir, runtimeHome, runtimeDataDir, secureRoot, join(validationRoot, 'first-install.log'));
  const marker = JSON.stringify({ customerId: 'pass5-customer', preservedAt: new Date().toISOString(), data: 'local customer runtime state' });
  writeFileSync(markerPath, marker, 'utf8');
  const markerHash = sha256(marker);
  const secondInstall = installSilently(installerPath, installDir, runtimeHome, runtimeDataDir, secureRoot, join(validationRoot, 'upgrade-install.log'));
  const markerAfter = existsSync(markerPath) ? readFileSync(markerPath, 'utf8') : '';
  addCheck(
    report,
    'upgrade reinstall preserves local customer data',
    firstInstall.status === 0
      && secondInstall.status === 0
      && existsSync(join(installDir, 'Solomon.exe'))
      && sha256(markerAfter) === markerHash,
    `first=${firstInstall.status} second=${secondInstall.status} markerPreserved=${sha256(markerAfter) === markerHash}`,
    { upgradeValidationRoot: validationRoot },
  );
} catch (error) {
  report.blockers.push(error instanceof Error ? error.message : String(error));
}

finalizeProof(
  'customer-runtime-proof.json',
  report,
  'CUSTOMER_RUNTIME_PROOF_PASS',
  'CUSTOMER_RUNTIME_PROOF_FAILED',
);
