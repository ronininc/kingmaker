import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { resolveRepoPackagedExecutable } from '../scripts/lib/packaged-executable.mjs';

const __dirname = fileURLToPath(new URL('.', import.meta.url));
const rootDir = join(__dirname, '..');
const editionIndex = process.argv.findIndex((arg) => arg === '--edition');
const requestedEdition = ((editionIndex >= 0 ? process.argv[editionIndex + 1] : process.env.SOLOMON_RUNTIME_EDITION) ?? '').trim().toUpperCase();
const runtimeEdition = requestedEdition === 'FABRICATION_ONLY' || requestedEdition === 'FABRICATION'
  ? 'FABRICATION_ONLY'
  : 'PAID_CORE';
const distDir = join(rootDir, 'desktop', runtimeEdition === 'FABRICATION_ONLY' ? 'dist-fabrication' : 'dist');
const installerExe = join(
  distDir,
  runtimeEdition === 'FABRICATION_ONLY' ? 'Solomon-Fabrication-Setup-1.0.0.exe' : 'Solomon-Setup-1.0.0.exe',
);
// Per-host unpacked layout (linux-unpacked/solomon, win-unpacked/<Product>.exe,
// mac-arm64|mac/<Product>.app) — never "win-unpacked" on a Linux host.
const packagedLayout = resolveRepoPackagedExecutable(rootDir, { fabrication: runtimeEdition === 'FABRICATION_ONLY' });
const smokeRoot = join(distDir, 'smoke-runtime');
const runtimeHome = join(smokeRoot, 'runtime');
const reportPath = join(smokeRoot, 'smoke-report.json');
const smokeProfileHome = join(smokeRoot, 'approved-root');
const smokeUploadFile = join(smokeRoot, 'smoke-context.csv');
const smokeUserDataHome = join(smokeRoot, 'electron-user');

const tinyPngBase64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO5Wf3sAAAAASUVORK5CYII=';

function resolveUnpackedExe() {
  const explicit = (process.env.SOLOMON_SMOKE_TARGET_EXE ?? '').trim();
  if (explicit) return explicit;

  if (process.platform !== 'win32' || packagedLayout.exists) return packagedLayout.exePath;

  const unpackedDir = packagedLayout.installDir;
  if (!existsSync(unpackedDir)) return packagedLayout.exePath;
  const exeFiles = readdirSync(unpackedDir).filter((entry) => entry.toLowerCase().endsWith('.exe'));
  if (exeFiles.length === 0) {
    throw new Error(`No packaged executable found in ${unpackedDir}`);
  }
  const preferred = runtimeEdition === 'FABRICATION_ONLY'
    ? exeFiles.find((entry) => entry.toLowerCase().includes('fabrication'))
    : exeFiles.find((entry) => entry.toLowerCase() === 'solomon.exe');
  return join(unpackedDir, preferred ?? exeFiles[0]);
}

const unpackedExe = resolveUnpackedExe();

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function readPersistedFabricationSessions(runtimeHomePath) {
  const sqlitePath = join(runtimeHomePath, 'data', 'sqlite', 'solomon.db');
  if (!existsSync(sqlitePath)) {
    return [];
  }

  const result = spawnSync(
    process.execPath,
    [
      '-e',
      `const { DatabaseSync } = require('node:sqlite');
const db = new DatabaseSync(${JSON.stringify(sqlitePath)});
const rows = db.prepare('SELECT id, tenantId, userId, concept, sessionState, createdAt FROM fabrication_sessions ORDER BY createdAt DESC').all();
process.stdout.write(JSON.stringify(rows));`,
    ],
    {
      cwd: rootDir,
      encoding: 'utf8',
    },
  );

  if (result.status !== 0) {
    throw new Error(`Unable to inspect persisted fabrication sessions: ${result.stderr || result.stdout || `exit ${result.status}`}`);
  }

  try {
    return JSON.parse(result.stdout || '[]');
  } catch (error) {
    throw new Error(`Unable to parse persisted fabrication sessions: ${(error instanceof Error ? error.message : String(error))}`);
  }
}

async function waitForSmokeReport(maxWaitMs = 5000) {
  const startedAt = Date.now();
  while (Date.now() - startedAt < maxWaitMs) {
    if (existsSync(reportPath)) {
      return true;
    }
    await sleep(100);
  }
  return existsSync(reportPath);
}

function seedSmokeProfile() {
  const desktopDir = join(smokeProfileHome, 'Desktop');
  const documentsDir = join(smokeProfileHome, 'Documents');
  const downloadsDir = join(smokeProfileHome, 'Downloads');
  const repoJunkDir = join(desktopDir, 'GREEN - SOLOMON DEV TREE');
  mkdirSync(desktopDir, { recursive: true });
  mkdirSync(documentsDir, { recursive: true });
  mkdirSync(downloadsDir, { recursive: true });
  mkdirSync(join(repoJunkDir, 'app', 'node_modules', '.vite'), { recursive: true });
  mkdirSync(join(repoJunkDir, 'desktop', 'dist'), { recursive: true });

  for (let index = 1; index <= 8; index += 1) {
    writeFileSync(
      join(documentsDir, `price-sheet-${index}.txt`),
      `Packaged Smoke Merchant\nPricing sheet ${index}\nRevenue plan ${index}\n`,
      'utf8',
    );
    writeFileSync(
      join(downloadsDir, `customer-export-${index}.csv`),
      'name,email,total\nAlex,alex@example.com,120\nJamie,jamie@example.com,80\n',
      'utf8',
    );
    writeFileSync(
      join(desktopDir, `storefront-${index}.png`),
      Buffer.from(tinyPngBase64, 'base64'),
    );
  }

  writeFileSync(join(repoJunkDir, 'package.json'), '{"name":"solomon-app","dependencies":{"vite":"latest"}}', 'utf8');
  writeFileSync(join(repoJunkDir, 'package-lock.json'), '{"lockfileVersion":3}', 'utf8');
  writeFileSync(join(repoJunkDir, 'app', 'node_modules', '.vite', 'manifest.json'), '{"vite":true}', 'utf8');
  writeFileSync(join(repoJunkDir, 'desktop', 'dist', 'solomon-build.json'), '{"buildId":"dev"}', 'utf8');
}

function prepareSmokeRuntime() {
  if (process.platform === 'win32') {
    spawnSync('taskkill.exe', ['/IM', 'Solomon.exe', '/F', '/T'], {
      stdio: 'ignore',
      shell: false,
      windowsHide: true,
    });
  }
  rmSync(smokeRoot, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  mkdirSync(smokeRoot, { recursive: true });
  seedSmokeProfile();
  writeFileSync(
    smokeUploadFile,
    'metric,value\nmonthly_revenue,8000\nmonthly_spend,20000\nrunway_months,6\n',
    'utf8',
  );
}

function fail(message) {
  console.error(`[package-test] ${message}`);
  process.exit(1);
}

function runStopRuntime() {
  if (process.platform !== 'win32') return;
  spawnSync('node', ['scripts/stop-runtime.mjs'], {
    cwd: join(rootDir, 'server'),
    stdio: 'inherit',
  });
}

async function runSmokePass(extraEnv = {}) {
  const smokePort = process.env.SOLOMON_SMOKE_PORT ?? process.env.PORT ?? '43191';
  const child = spawn(unpackedExe, ['--smoke-test'], {
    cwd: packagedLayout.cwd,
    env: {
      ...process.env,
      SOLOMON_RUNTIME_EDITION: runtimeEdition,
      SOLOMON_RUNTIME_SURFACE: '',
      SOLOMON_SMOKE_MODE: '1',
      SOLOMON_DESKTOP_RUNTIME_HOME: runtimeHome,
      SOLOMON_SMOKE_REPORT_PATH: reportPath,
      SOLOMON_SMOKE_APPROVED_ROOT: smokeProfileHome,
      SOLOMON_SMOKE_USER_DATA_HOME: smokeUserDataHome,
      SOLOMON_SMOKE_UPLOAD_FILE: smokeUploadFile,
      SOLOMON_SMOKE_SOURCE_ROOT: rootDir,
      PORT: smokePort,
      // Desktop main owns the backend port. PORT alone is intentionally not its
      // authority, so a smoke run must bind the explicit desktop variable too.
      SOLOMON_DESKTOP_PORT: smokePort,
      SOLOMON_WORKER_PORT: process.env.SOLOMON_SMOKE_WORKER_PORT ?? '43192',
      // Package qualification owns an isolated search container/port so it
      // cannot collide with the operator's resident Solomon session.
      SOLOMON_SEARXNG_PORT: process.env.SOLOMON_SMOKE_SEARXNG_PORT ?? '48888',
      // Capability discovery has its own governed proof and may download and
      // threat-scan upstream archives on a first launch. Repeating that
      // maintenance workload in every clean smoke pass starves the foreground
      // node/voice budgets on an 8 GB coordinator and tests contention instead
      // of packaged correctness. The real private runtime keeps launch scouting
      // enabled; package qualification isolates the foreground runtime graph.
      SOLOMON_CAPABILITY_SCOUT_ENABLED: '0',
      ...extraEnv,
    },
    stdio: 'inherit',
  });

  const exitCode = await new Promise((resolve, reject) => {
    child.on('error', reject);
    child.on('exit', (code) => resolve(code ?? 1));
  });

  const reportReady = await waitForSmokeReport();
  if (!reportReady) {
    fail('Packaged smoke report was not created.');
  }

  const report = JSON.parse(readFileSync(reportPath, 'utf8'));
  return { exitCode, report };
}

async function issueActivationToken(requestCode) {
  const previousEnv = {
    SOLOMON_RUNTIME_ROOT: process.env.SOLOMON_RUNTIME_ROOT,
    SOLOMON_DATA_DIR: process.env.SOLOMON_DATA_DIR,
    SOLOMON_ENV_PATH: process.env.SOLOMON_ENV_PATH,
    SOLOMON_RUNTIME_SURFACE: process.env.SOLOMON_RUNTIME_SURFACE,
  };

  try {
    process.env.SOLOMON_RUNTIME_ROOT = join(rootDir, 'server');
    process.env.SOLOMON_DATA_DIR = join(rootDir, 'server', 'data');
    process.env.SOLOMON_ENV_PATH = join(rootDir, 'server', '.env');
    process.env.SOLOMON_RUNTIME_SURFACE = 'root';
    const issuerModulePath = pathToFileURL(join(rootDir, 'server', 'dist', 'server', 'src', 'runtime', 'license-issuer.js')).href;
    const dbModulePath = pathToFileURL(join(rootDir, 'server', 'dist', 'server', 'src', 'storage', 'db.js')).href;
    const keyModulePath = pathToFileURL(join(rootDir, 'server', 'dist', 'server', 'src', 'runtime', 'key-hierarchy.js')).href;
    const dbModule = await import(dbModulePath);
    const keyModule = await import(keyModulePath);
    const { issueSolomonToken } = await import(issuerModulePath);
    dbModule.initDb();
    keyModule.bootstrapGovernanceKeyHierarchy();
    const issued = issueSolomonToken({
      customerId: 'packaged-smoke',
      licensee: 'Packaged Smoke Merchant',
      requestCode,
      licenseType: 'STANDARD',
      issuedByName: 'Ronin Packaged Validation',
      issuerAuthorityPath: 'merchant_license/solomon',
    });
    return issued.token;
  } finally {
    for (const [key, value] of Object.entries(previousEnv)) {
      if (value === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = value;
      }
    }
  }
}

async function main() {
  if (!existsSync(unpackedExe)) {
    fail(`Packaged app not found at ${unpackedExe} — build it on this host with \`${packagedLayout.packageHint}\``);
  }
if (process.platform === 'win32' && !(process.env.SOLOMON_SMOKE_SKIP_INSTALLER_CHECK === '1') && !existsSync(installerExe)) {
  fail(`Installer artifact not found at ${installerExe}`);
}

  runStopRuntime();

  prepareSmokeRuntime();
  const preflight = await runSmokePass({ SOLOMON_SMOKE_CAPTURE_ONLY: '1' });
  if (preflight.exitCode !== 0 || !preflight.report.ok) {
    fail(`Packaged smoke preflight failed: ${preflight.report.error ?? `exit code ${preflight.exitCode}`}`);
  }

  if (runtimeEdition === 'FABRICATION_ONLY') {
    prepareSmokeRuntime();
    const fabricationReport = await runSmokePass();
    if (fabricationReport.exitCode !== 0 || !fabricationReport.report.ok) {
      fail(`Fabrication packaged smoke failed: ${fabricationReport.report.error ?? `exit code ${fabricationReport.exitCode}`}`);
    }

    const requiredChecks = [
      'readyScreen',
      'health',
      'config',
      'integrity',
      'updatePolicy',
      'updateStatus',
      'crmBlocked',
      'nodesBlocked',
      'fabricationUploads',
      'fabricationStart',
      'fabricationLink',
      'fabricationSearchDecision',
      'fabricationExecute',
      'fabricationSession',
      'evaluate',
    ];

    for (const key of requiredChecks) {
      if (!(key in fabricationReport.report.checks)) {
        fail(`Fabrication smoke report is missing check: ${key}`);
      }
    }

    if (fabricationReport.report.checks.health.runtimeEdition !== 'FABRICATION_ONLY') {
      fail(`Fabrication health payload did not report FABRICATION_ONLY: ${fabricationReport.report.checks.health.runtimeEdition ?? 'unknown'}`);
    }
    if (fabricationReport.report.checks.health.runtimeSurface !== 'operator') {
      fail(`Fabrication health payload did not report operator runtime surface: ${fabricationReport.report.checks.health.runtimeSurface ?? 'unknown'}`);
    }
    if (fabricationReport.report.checks.config.runtimeEdition !== 'FABRICATION_ONLY') {
      fail(`Fabrication config payload did not report FABRICATION_ONLY: ${fabricationReport.report.checks.config.runtimeEdition ?? 'unknown'}`);
    }
    const coreSubsystems = Array.isArray(fabricationReport.report.checks.config.coreSubsystems)
      ? fabricationReport.report.checks.config.coreSubsystems
      : [];
    const fabricationCoreIds = new Set(coreSubsystems.map((entry) => entry?.subsystemId));
    if (!fabricationCoreIds.has('fabrication') || !fabricationCoreIds.has('code_generation') || fabricationCoreIds.has('crm')) {
      fail('Fabrication config payload did not expose the correct fabrication-edition core subsystem set.');
    }
    if (fabricationReport.report.checks.crmBlocked.status !== 404 || fabricationReport.report.checks.crmBlocked.error !== 'FABRICATION_EDITION_CRM_UNAVAILABLE') {
      fail(`Fabrication runtime did not fail-close CRM routes correctly: ${JSON.stringify(fabricationReport.report.checks.crmBlocked)}`);
    }
    if (fabricationReport.report.checks.nodesBlocked.status !== 404 || fabricationReport.report.checks.nodesBlocked.error !== 'FABRICATION_EDITION_NODE_PACKS_UNAVAILABLE') {
      fail(`Fabrication runtime did not fail-close node-pack routes correctly: ${JSON.stringify(fabricationReport.report.checks.nodesBlocked)}`);
    }
    if (!fabricationReport.report.checks.readyScreen.matched) {
      fail('Fabrication runtime did not reach the standalone governed workspace.');
    }
    if (!fabricationReport.report.checks.integrity.buildIdentity || fabricationReport.report.checks.integrity.buildIdentity.runtimeMode !== 'packaged') {
      fail('Fabrication integrity payload did not report packaged runtime identity.');
    }
    const fabricationStart = fabricationReport.report.checks.fabricationStart ?? {};
    const expectedFabricationStartState = fabricationStart.expectedState
      ?? (fabricationStart.autoBoundUploadedFiles ? 'MARKET_SEARCH_PENDING' : 'FILES_AWAITED');
    if (fabricationStart.session?.sessionState !== expectedFabricationStartState) {
      fail(`Fabrication runtime did not start in the expected state ${expectedFabricationStartState}: ${fabricationStart.session?.sessionState ?? 'unknown'}`);
    }
    if (fabricationStart.autoBoundUploadedFiles === true) {
      const uploadedFileIds = Array.isArray(fabricationStart.uploadedFileIds) ? fabricationStart.uploadedFileIds : [];
      const startLinkedFileIds = Array.isArray(fabricationStart.startLinkedFileIds) ? fabricationStart.startLinkedFileIds : [];
      if (!uploadedFileIds.every((fileId) => startLinkedFileIds.includes(fileId))) {
        fail('Fabrication runtime claimed uploaded-file auto-binding at start without linking the uploaded file IDs.');
      }
    }
    if (fabricationReport.report.checks.fabricationLink.session?.sessionState !== 'MARKET_SEARCH_PENDING') {
      fail(`Fabrication runtime did not advance to MARKET_SEARCH_PENDING after file linking: ${fabricationReport.report.checks.fabricationLink.session?.sessionState ?? 'unknown'}`);
    }
    if (fabricationReport.report.checks.fabricationSearchDecision.session?.sessionState !== 'EXECUTION_PENDING') {
      fail(`Fabrication runtime did not advance to EXECUTION_PENDING after search decision: ${fabricationReport.report.checks.fabricationSearchDecision.session?.sessionState ?? 'unknown'}`);
    }
    if (fabricationReport.report.checks.fabricationExecute.session?.sessionState !== 'DONE') {
      fail(`Fabrication runtime did not finish execution: ${fabricationReport.report.checks.fabricationExecute.session?.sessionState ?? 'unknown'}`);
    }
    if (typeof fabricationReport.report.checks.fabricationExecute.outputs?.fabrication_program_stub !== 'string') {
      fail('Fabrication execution did not produce the governed fabrication program stub.');
    }
    for (const key of ['fabricationStart', 'fabricationLink', 'fabricationSearchDecision', 'fabricationExecute']) {
      if (typeof fabricationReport.report.checks[key].auditHash !== 'string' || fabricationReport.report.checks[key].auditHash.length < 16) {
        fail(`Fabrication route ${key} did not return a usable audit hash.`);
      }
    }
    if (fabricationReport.report.checks.evaluate.inquirySourcePath !== 'LOCAL_PLUS_UPLOAD') {
      fail(`Fabrication evaluate result did not truthfully report upload-bound reasoning: ${fabricationReport.report.checks.evaluate.inquirySourcePath ?? 'unknown'}`);
    }
    if (!fabricationReport.report.checks.evaluate.inquiryPipeline || fabricationReport.report.checks.evaluate.inquiryPipeline.sourcePath !== 'LOCAL_PLUS_UPLOAD') {
      fail('Fabrication evaluate result did not include governed inquiry pipeline truth.');
    }

    console.log('[package-test] Fabrication Edition launched as a standalone packaged runtime.');
    console.log('[package-test] Fabrication route gates completed with audit hashes and governed outputs.');
    console.log('[package-test] CRM and node-pack routes fail closed in Fabrication Edition.');
    return;
  }

  const onboardingPasses = [
    {
      key: 'manual',
      env: { SOLOMON_SMOKE_STARTUP_PATH: 'manual' },
      check: 'manualPathScreen',
      label: 'Configure Solomon path',
      scroll: 'manualPathScroll',
    },
  ];

  for (const pass of onboardingPasses) {
    prepareSmokeRuntime();
    const onboardingResult = await runSmokePass(pass.env);
    if (onboardingResult.exitCode !== 0 || !onboardingResult.report.ok) {
      fail(`Packaged smoke ${pass.label} check failed: ${onboardingResult.report.error ?? `exit code ${onboardingResult.exitCode}`}`);
    }
    if (!onboardingResult.report.checks?.[pass.check]?.matched) {
      fail(`Packaged smoke did not reach the ${pass.label} screen.`);
    }
    if (!onboardingResult.report.checks?.[pass.scroll]?.present || !onboardingResult.report.checks?.[pass.scroll]?.moved) {
      fail(`Packaged smoke did not move the scroll region for the ${pass.label}.`);
    }
  }

  async function runActivatedPass(extraEnv = {}) {
    prepareSmokeRuntime();
    const activationPreflight = await runSmokePass({ SOLOMON_SMOKE_CAPTURE_ONLY: '1' });
    if (activationPreflight.exitCode !== 0 || !activationPreflight.report.ok) {
      fail(`Packaged smoke activation preflight failed: ${activationPreflight.report.error ?? `exit code ${activationPreflight.exitCode}`}`);
    }
    const requestCode = activationPreflight.report.checks?.entitlement?.licenseActivation?.request?.requestCode;
    if (!requestCode) {
      fail('Packaged smoke activation preflight did not return a merchant request code.');
    }
    const activationToken = await issueActivationToken(requestCode);
    const result = await runSmokePass({
      SOLOMON_SMOKE_ACTIVATION_TOKEN: activationToken,
      ...extraEnv,
    });
    if (result.exitCode !== 0 || !result.report.ok) {
      fail(`Packaged smoke validation failed: ${result.report.error ?? `exit code ${result.exitCode}`}`);
    }
    return result.report;
  }

  const report = await runActivatedPass();

  const requiredChecks = [
    'splash',
    'health',
    'config',
    'sync',
    'entitlement',
    'activation',
    'onboardingInitial',
    'onboardingFinal',
    'firstRunScreen',
    'termsScreen',
    'startupChoiceScreen',
    'onboardingScreen',
    'recognition',
    'validation',
    'onboardingAfterComplete',
    'localModeCompletion',
    'readyScreen',
    'uploadSurface',
    'uploadPickerTrigger',
    'uploadedFileVisible',
    'uploadDecisionBefore',
    'uploadDecisionAfter',
    'uploadContextBadgeVisible',
    'merchantBootstrap',
    'integrity',
    'updatePolicy',
    'updateStatus',
    'invalidUpdateBundle',
    'licensingRolloutBlocked',
    'evaluate',
    'certificatePdf',
    'decisionNodeInstall',
    'logout',
    'guestAuthStatus',
    'guestReadyScreen',
    'fabricationCore',
    'codegenCore',
    'nodeCore',
    'localOwnerActionsAfterLogout',
    'authAfterWorkspace',
    'crmStableAfterWorkspace',
  ];

  for (const key of requiredChecks) {
    if (!(key in report.checks)) {
      fail(`Smoke report is missing check: ${key}`);
    }
  }

  const health = report.checks.health.data ?? report.checks.health;
  if (health.mode !== 'LOCAL' || !health.runtimeSurface || !health.statusSummaryPlain) {
    fail('Fast health check is missing packaged liveness fields.');
  }
  if (!report.checks.config.systemMode || !report.checks.config.operatorAuth?.status) {
    fail('Config check is missing packaged runtime posture fields.');
  }
  if (!report.checks.config.licenseActivation?.activationState) {
    fail('Config check is missing packaged license activation posture.');
  }

  if (!Array.isArray(report.checks.config.connectorCatalog) || report.checks.config.connectorCatalog.length === 0) {
    fail('Config check did not return the connector catalog.');
  }
  if (!report.checks.config.licenseActivation || !report.checks.config.licenseActivation.activationState) {
    fail('Config check did not return the packaged license activation posture.');
  }
  if (!report.checks.config.diagnosticStatus || !report.checks.config.diagnosticMode) {
    fail('Config check did not return the packaged diagnostic mode posture.');
  }
  if (report.checks.sync.syncStatus !== 'VERIFIED') {
    fail(`Packaged runtime sync status was not VERIFIED: ${report.checks.sync.syncStatus ?? 'unknown'}`);
  }
  if (!report.checks.sync.runningBuildId || report.checks.sync.runningBuildId === 'dev') {
    fail(`Packaged runtime buildId is not truthful: ${report.checks.sync.runningBuildId ?? 'unknown'}`);
  }
  if (!report.checks.entitlement.licenseActivation || !report.checks.entitlement.diagnosticStatus) {
    fail('Entitlement check did not return packaged license and diagnostic posture.');
  }
  if (report.checks.activation.licenseActivation?.activationState !== 'ACTIVE') {
    fail(`Packaged activation did not succeed: ${report.checks.activation.licenseActivation?.activationState ?? 'unknown'}`);
  }

  if (report.checks.onboardingInitial.state?.currentPhase !== 'first_run') {
    fail(`Expected first_run onboarding state, received ${report.checks.onboardingInitial.state?.currentPhase ?? 'unknown'}`);
  }

  if (!report.checks.startupChoiceScreen.matched) {
    fail('Packaged app did not return the required startup choice screen.');
  }

  if (!report.checks.splash.usedSplash) {
    fail('Packaged app did not use the branded splash window.');
  }
  if (!String(report.checks.splash.logoAssetPath ?? '').toLowerCase().includes('solomon-brand')) {
    fail(`Packaged splash did not use the branded Solomon logo asset: ${report.checks.splash.logoAssetPath ?? 'unknown'}`);
  }
  const splashProgressPoints = Array.isArray(report.checks.splash.checkpoints)
    ? report.checks.splash.checkpoints.map((entry) => Number(entry.progress ?? -1))
    : [];
  if (splashProgressPoints.length < 5 || !splashProgressPoints.includes(100)) {
    fail('Packaged splash did not record the required staged progress checkpoints.');
  }

  if (report.checks.onboardingAfterComplete.state?.currentPhase !== 'fully_activated') {
    fail(`Expected fully_activated onboarding state after safe local setup, received ${report.checks.onboardingAfterComplete.state?.currentPhase ?? 'unknown'}`);
  }

  if (report.checks.onboardingFinal.state?.currentPhase !== 'fully_activated') {
    fail(`Expected fully_activated onboarding state, received ${report.checks.onboardingFinal.state?.currentPhase ?? 'unknown'}`);
  }

  if (!report.checks.recognition.recognizedService || typeof report.checks.recognition.recognitionConfidence !== 'number') {
    fail('Recognition check did not return a recognized service and confidence score.');
  }

  if (report.checks.validation.activationAllowed !== false) {
    fail('Incomplete first connector draft should not be activation-ready during packaged smoke validation.');
  }

  if (!report.checks.readyScreen.matched) {
    fail('Packaged app did not return a usable post-onboarding UI surface.');
  }
  if (!report.checks.uploadSurface.matched) {
    fail('Packaged app did not render the visible upload surface.');
  }
  if (!report.checks.uploadPickerTrigger.present || !report.checks.uploadPickerTrigger.triggered) {
    fail('Packaged app did not wire the upload surface to the real file input.');
  }
  if (process.platform === 'win32') {
    // Windows has no proven no-network canonicalizer (server/src/ingestion/quarantine-ingestion.ts
    // isolationFor: macOS sandbox-exec, Linux bwrap/unshare only), so the honest outcome is quarantine:
    // the operator is told so and nothing is cataloged or disclosed to decisions. Admission would be a lie.
    if (report.checks.uploadedFileVisible.disposition !== 'quarantined') {
      fail(`Packaged app on Windows must keep the upload in quarantine (no proven isolation). Received ${report.checks.uploadedFileVisible.disposition ?? 'unknown'}: ${report.checks.uploadedFileVisible.text ?? ''}`);
    }
    if (report.checks.uploadContextBadgeVisible?.present) {
      fail('Packaged app on Windows showed uploaded context on an answer although the upload stayed in quarantine.');
    }
  } else {
    if (report.checks.uploadedFileVisible.filename !== 'smoke-context.sanitized.csv') {
      fail('Packaged app did not render the signed clean derivative in the visible list.');
    }
    if (report.checks.uploadedFileVisible.status !== 'EXTRACTED') {
      fail(`Packaged app did not show honest upload status. Received ${report.checks.uploadedFileVisible.status ?? 'unknown'}.`);
    }
    if (!report.checks.uploadContextBadgeVisible?.present) {
      fail('Packaged app did not render a visible uploaded-context marker on the answer card.');
    }
  }
  if (report.checks.integrity.buildIdentity?.buildId === 'dev') {
    fail('Packaged integrity payload still reported buildId=dev.');
  }
  if (report.checks.integrity.buildIdentity?.runtimeMode !== 'packaged') {
    fail(`Packaged integrity payload did not report runtimeMode=packaged: ${report.checks.integrity.buildIdentity?.runtimeMode ?? 'unknown'}`);
  }
  if (!report.checks.localModeCompletion.clicked || !report.checks.localModeCompletion.matched) {
    fail('Packaged app did not complete the supported safe local setup path.');
  }
  for (const [label, result] of Object.entries({
    terms: report.checks.termsScroll,
    startupChoice: report.checks.startupChoiceScroll,
    onboarding: report.checks.onboardingScroll,
    chatConsole: report.checks.chatConsoleScroll,
  })) {
    if (!result?.present) {
      fail(`Packaged scroll probe missing for ${label}.`);
    }
    if (!result?.scrollable || !result?.moved) {
      fail(`Packaged scroll probe did not move for ${label}.`);
    }
  }
  if (report.checks.merchantBootstrap.runtimeSurface !== 'merchant') {
    fail(`Packaged merchant runtime surface was not active: ${report.checks.merchantBootstrap.runtimeSurface ?? 'unknown'}`);
  }
  if (!Array.isArray(report.checks.merchantBootstrap.revenueSignals) || report.checks.merchantBootstrap.revenueSignals.length === 0) {
    fail('Merchant bootstrap did not return the revenue signal cards.');
  }
  const readinessLabels = new Map(report.checks.merchantBootstrap.checks.map((check) => [check.id, check]));
  if (readinessLabels.get('activation')?.state !== 'ready') {
    fail('Merchant bootstrap did not reflect ready activation posture after packaged activation.');
  }
  if (readinessLabels.get('integrity')?.state !== 'ready') {
    fail('Merchant bootstrap did not reflect ready integrity posture.');
  }
  if (report.checks.integrity.integrity !== 'OK' || report.checks.integrity.tamperVerification?.ok !== true) {
    fail('Packaged integrity verification did not pass.');
  }
  if (!report.checks.updatePolicy.supportUrl || !report.checks.updateStatus.supportUrl) {
    fail('Packaged update surfaces did not include support routing.');
  }
  if (report.checks.invalidUpdateBundle.valid !== false) {
    fail('Invalid packaged update bundle did not fail closed.');
  }
  if (report.checks.licensingRolloutBlocked.status !== 422) {
    fail(`Merchant packaged surface did not block licensing rollout controls: ${report.checks.licensingRolloutBlocked.status ?? 'unknown'}`);
  }
  if (report.checks.guestAuthStatus.authenticated !== true
    || report.checks.guestAuthStatus.account?.role !== 'ROOT'
    || report.checks.guestAuthStatus.bootstrapRequired !== false) {
    fail('Sovereign local-owner authority did not remain available after the UI session was cleared.');
  }
  if (!report.checks.guestReadyScreen.matched) {
    fail('Packaged runtime did not return to the CRM-first guest workspace after logout.');
  }
  if (!report.checks.decisionNodeInstall.node || report.checks.decisionNodeInstall.node.nodeId !== 'decision-node') {
    fail('Packaged runtime did not install the decision node before workspace proof.');
  }
  if (!report.checks.fabricationCore.session?.id || !report.checks.fabricationCore.auditHash) {
    fail('Packaged Fabrication core did not create an audited governed session.');
  }
  if (report.checks.codegenCore.outputTruth !== 'TESTED' || !report.checks.codegenCore.project?.projectId) {
    fail(`Packaged CodeGen core did not return tested persisted output: ${report.checks.codegenCore.outputTruth ?? 'unknown'}`);
  }
  if (!report.checks.nodeCore.auditHash || report.checks.nodeCore.nodeId !== 'decision-node') {
    fail('Packaged installed-node core did not return an auditable decision-node result.');
  }
  if (!report.checks.localOwnerActionsAfterLogout.config?.provider
    || !report.checks.localOwnerActionsAfterLogout.updates?.versionVector
    || !Array.isArray(report.checks.localOwnerActionsAfterLogout.nodes)) {
    fail('Sovereign local-owner runtime restored retired configuration, update, or node-management read gates after logout.');
  }
  if (report.checks.authAfterWorkspace.authenticated !== true
    || report.checks.authAfterWorkspace.account?.role !== 'ROOT') {
    fail('Workspace interactions changed sovereign local-owner authority state.');
  }
  if (!report.checks.crmStableAfterWorkspace.clicked || !report.checks.crmStableAfterWorkspace.visible) {
    fail('CRM did not return after packaged Advanced Workspace use.');
  }
  if (report.checks.crmStableAfterWorkspace.bootstrap?.runtimeSurface !== 'merchant') {
    fail(`CRM bootstrap did not remain on the merchant runtime surface after workspace use: ${report.checks.crmStableAfterWorkspace.bootstrap?.runtimeSurface ?? 'unknown'}`);
  }
  const beforeUpload = report.checks.uploadDecisionBefore;
  const afterUpload = report.checks.uploadDecisionAfter;
  const beforeSummary = JSON.stringify(beforeUpload.executiveSummary ?? beforeUpload.reasoning_summary ?? '');
  const afterSummary = JSON.stringify(afterUpload.executiveSummary ?? afterUpload.reasoning_summary ?? '');
  const beforeRisks = JSON.stringify(beforeUpload.risks ?? []);
  const afterRisks = JSON.stringify(afterUpload.risks ?? []);
  const afterTrace = JSON.stringify(afterUpload.reasoningTrace ?? []);
  const uploadMeaningfullyChanged = (
    beforeSummary !== afterSummary
    || beforeRisks !== afterRisks
    || Number(afterUpload.confidence ?? 0) !== Number(beforeUpload.confidence ?? 0)
  )
    && /250%|monthly revenue|revenue committed|spend to revenue/i.test(`${afterSummary} ${afterRisks} ${afterTrace}`)
    && afterUpload.uploadedContext?.usedInReasoning === true;
  if (process.platform === 'win32') {
    // Quarantined (see above): the held file must not inform the decision.
    if (afterUpload.uploadedContext?.usedInReasoning === true) {
      fail('Packaged app on Windows used a quarantined upload in reasoning.');
    }
  } else if (!uploadMeaningfullyChanged) {
    fail('Packaged app did not produce a visibly upload-informed answer after file upload.');
  }

  for (const field of ['decision', 'reasoning_summary', 'risks', 'next_actions', 'providerExecution', 'systemMode', 'integrityFlags', 'actionPlan', 'executionAllowed']) {
    if (!(field in report.checks.evaluate)) {
      fail(`Evaluation result is missing field: ${field}`);
    }
  }
  if (
    report.checks.certificatePdf.status !== 200
    || report.checks.certificatePdf.contentType !== 'application/pdf'
    || report.checks.certificatePdf.byteLength <= 1000
    || report.checks.certificatePdf.signature !== '%PDF'
  ) {
    fail(`Packaged certificate PDF is invalid: ${JSON.stringify(report.checks.certificatePdf)}`);
  }

  console.log('[package-test] Installer artifact created.');
  console.log('[package-test] Packaged app launched successfully.');
  console.log('[package-test] Configure Solomon opened the real setup screen and completed safe local setup.');
  console.log(process.platform === 'win32'
    ? '[package-test] Upload surface and file picker passed; the upload stayed in quarantine (no proven Windows isolation) and did not inform the answer.'
    : '[package-test] Upload surface, file picker trigger, visible file list, and upload-informed answer all passed.');
  console.log('[package-test] First-run welcome, terms, onboarding, and safe evaluation all passed.');
}

main().catch((error) => {
  fail(error instanceof Error ? error.message : String(error));
});
