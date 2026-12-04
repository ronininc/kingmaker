import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const root = process.cwd();
const args = new Set(process.argv.slice(2));
const releaseNameArg = process.argv.find((arg) => arg.startsWith('--release-name='));
const releaseName = releaseNameArg?.split('=').slice(1).join('=') || `SOLOMON_DEV_NEXT_${new Date().toISOString().replace(/[:.]/g, '-')}`;
const releaseRoot = path.resolve('C:/Users/robbi/Desktop/SOLOMON_RELEASES');
const releasePath = path.join(releaseRoot, releaseName);
const stagingPath = path.join(root, '.test-runtime', 'promotion-staging', releaseName);
const blocked = [];
const allowManualProof = args.has('--allow-manual-proof');
const requireSignedRelease = args.has('--require-signed-release');

if (!root.includes('SOLOMON_DEV_NEXT')) blocked.push('current path is not inside SOLOMON_DEV_NEXT');
if (!args.has('--execute')) blocked.push('missing --execute explicit promotion approval');
if (fs.existsSync(releasePath)) blocked.push(`release folder already exists: ${releasePath}`);
if (fs.existsSync(stagingPath)) blocked.push(`promotion staging folder already exists: ${stagingPath}`);
if (!fs.existsSync(releaseRoot)) blocked.push(`release root is unavailable: ${releaseRoot}`);

if (blocked.length > 0) {
  console.log('BLOCKED: release promotion not executed.');
  for (const item of blocked) console.log(`- ${item}`);
  console.log('required explicit command: npm run solomon:promote-release -- --execute --release-name=<new-folder-name>');
  process.exit(1);
}

function run(command, commandArgs) {
  const result = spawnSync(command, commandArgs, {
    cwd: root,
    stdio: 'inherit',
    shell: process.platform === 'win32',
  });
  if (result.status !== 0) {
    throw new Error(`${command} ${commandArgs.join(' ')} failed with status ${result.status}`);
  }
}

function runCapture(command, commandArgs) {
  const result = spawnSync(command, commandArgs, {
    cwd: root,
    encoding: 'utf8',
    shell: process.platform === 'win32',
  });
  if (result.stdout) process.stdout.write(result.stdout);
  if (result.stderr) process.stderr.write(result.stderr);
  if (result.status !== 0) {
    throw new Error(`${command} ${commandArgs.join(' ')} failed with status ${result.status}`);
  }
  return `${result.stdout ?? ''}\n${result.stderr ?? ''}`;
}

function evaluateSmokeGate(output) {
  const gateBlockers = [];
  const manualProofBlockers = [];

  if (/\b(?:FAIL|FAILED|BLOCKED|MISSING)\b/i.test(output)) {
    gateBlockers.push('packaged smoke output contains deterministic failure markers');
  }
  if (/\bMANUAL_REQUIRED\b/i.test(output)) {
    manualProofBlockers.push('packaged smoke output contains MANUAL_REQUIRED');
  }
  if (/\bUNKNOWN\b/i.test(output)) {
    manualProofBlockers.push('packaged smoke output contains UNKNOWN');
  }

  const explicitlyFalse = /fallbackTriggered\s+remains\s+false:\s*PASS\b/i.test(output)
    || /fallbackTriggered\s*[:=]\s*false\b/i.test(output);
  if (!explicitlyFalse) {
    manualProofBlockers.push('packaged smoke output does not explicitly prove fallbackTriggered:false');
  }

  return { gateBlockers, manualProofBlockers, explicitlyFalse };
}

function evaluateReadinessGate(output) {
  const gateBlockers = [];
  const blockerPatterns = [
    { pattern: /^GOVERNANCE_STORAGE_PARTIAL\b/im, reason: 'readiness reports GOVERNANCE_STORAGE_PARTIAL' },
    { pattern: /^AUDIT_CHAIN_UNVERIFIED\b/im, reason: 'readiness reports AUDIT_CHAIN_UNVERIFIED' },
    { pattern: /^MERKLE_BLOCKED\b/im, reason: 'readiness reports MERKLE_BLOCKED' },
    { pattern: /^AUDIT_INTEGRITY_PARTIAL\b/im, reason: 'readiness reports AUDIT_INTEGRITY_PARTIAL' },
    { pattern: /^AUDIT_INTEGRITY_[^\n]*MERKLE_UNIMPLEMENTED\b/im, reason: 'readiness reports audit Merkle proof unimplemented' },
    { pattern: /^SECURITY_BLOCKED\b/im, reason: 'readiness reports SECURITY_BLOCKED' },
    { pattern: /^CLEAN_INSTALL_UNPROVEN\b/im, reason: 'readiness reports CLEAN_INSTALL_UNPROVEN' },
    { pattern: /^REAL_APPROVED_INTERNET_FETCH_UNPROVEN\b/im, reason: 'readiness reports REAL_APPROVED_INTERNET_FETCH_UNPROVEN' },
    { pattern: /^INTERNET_UNPROVEN\b/im, reason: 'readiness reports INTERNET_UNPROVEN' },
    { pattern: /^UI_VISUAL_QA_UNPROVEN\b/im, reason: 'readiness reports UI_VISUAL_QA_UNPROVEN' },
    { pattern: /^DEPLOYMENT_RUNTIME_PROOF_UNPROVEN\b/im, reason: 'readiness reports DEPLOYMENT_RUNTIME_PROOF_UNPROVEN' },
    { pattern: /^DEPLOYMENT_RUNTIME_PROOF_PARTIAL\b/im, reason: 'readiness reports DEPLOYMENT_RUNTIME_PROOF_PARTIAL' },
    { pattern: /^MANUAL_REQUIRED\b/im, reason: 'readiness output contains MANUAL_REQUIRED status' },
    { pattern: /^UNKNOWN\b/im, reason: 'readiness output contains UNKNOWN status' },
    { pattern: /^FAILED\b/im, reason: 'readiness output contains FAILED status' },
    { pattern: /^BLOCKED\b/im, reason: 'readiness output contains BLOCKED status' },
    { pattern: /^RELEASE_GATE_HOLD\b/im, reason: 'readiness reports RELEASE_GATE_HOLD' },
  ];

  for (const { pattern, reason } of blockerPatterns) {
    if (pattern.test(output)) gateBlockers.push(reason);
  }

  if (/fallbackTriggered\s*[:=]\s*true\b/i.test(output)) {
    gateBlockers.push('readiness output contains fallbackTriggered:true');
  }

  return gateBlockers;
}

function readProof(relativePath) {
  const proofPath = path.join(root, relativePath);
  if (!fs.existsSync(proofPath)) return null;
  try {
    return JSON.parse(fs.readFileSync(proofPath, 'utf8'));
  } catch {
    return null;
  }
}

function findInstaller() {
  const candidates = [
    path.join(root, 'desktop', 'dist', 'Solomon-Setup-1.0.0.exe'),
    path.join(root, 'desktop', 'dist-fabrication', 'Solomon-Fabrication-Setup-1.0.0.exe'),
  ];
  for (const candidate of candidates) {
    if (fs.existsSync(candidate) && fs.statSync(candidate).isFile() && fs.statSync(candidate).size > 0) {
      return candidate;
    }
  }
  return null;
}

function writeArtifact(filePath, content) {
  fs.writeFileSync(filePath, content.endsWith('\n') ? content : `${content}\n`);
}

run('npm', ['run', 'build:server']);
run('npm', ['run', 'build:app']);
run('npm', ['run', 'build:desktop']);
run('npm', ['run', 'solomon:loopback-exposure-proof']);
run('npm', ['run', 'solomon:signing-readiness-proof']);
run('npm', ['run', 'solomon:public-saas-readiness-proof']);
const validationLog = [
  `promotion started: ${new Date().toISOString()}`,
  `source path: ${root}`,
  `release path: ${releasePath}`,
];
const signingProof = readProof('.test-runtime/proofs/signing-readiness-proof.json');
const publicSaasProof = readProof('.test-runtime/proofs/public-saas-readiness-proof.json');
const loopbackProof = readProof('.test-runtime/proofs/loopback-exposure-proof.json');
if (requireSignedRelease && signingProof?.signedReleaseReady !== true) {
  console.log('BLOCKED: signed release promotion not executed.');
  console.log('- SIGNED_RELEASE_READY_FALSE');
  console.log('required proof: npm run solomon:signing-readiness-proof -- --require-signed-release');
  process.exit(1);
}
validationLog.push('signing/public-saas/loopback proofs completed');
const readinessOutput = runCapture('npm', ['run', 'solomon:readiness']);
validationLog.push('readiness completed');
const readinessGateBlockers = evaluateReadinessGate(readinessOutput);
if (readinessGateBlockers.length > 0) {
  console.log('BLOCKED: release promotion not executed.');
  for (const item of readinessGateBlockers) console.log(`- ${item}`);
  process.exit(1);
}
const smokeOutput = runCapture('npm', ['run', 'solomon:smoke:packaged']);
validationLog.push('packaged smoke completed');
const smokeGate = evaluateSmokeGate(smokeOutput);

if (smokeGate.gateBlockers.length > 0 || (!allowManualProof && smokeGate.manualProofBlockers.length > 0)) {
  console.log('BLOCKED: release promotion not executed.');
  for (const item of smokeGate.gateBlockers) console.log(`- ${item}`);
  for (const item of smokeGate.manualProofBlockers) console.log(`- ${item}`);
  if (smokeGate.manualProofBlockers.length > 0) {
    console.log('override requires explicit flag: --allow-manual-proof');
  }
  process.exit(1);
}

if (allowManualProof && smokeGate.manualProofBlockers.length > 0) {
  console.log('WARNING: --allow-manual-proof supplied; continuing despite manual proof blockers:');
  for (const item of smokeGate.manualProofBlockers) console.log(`- ${item}`);
}

if (args.has('--package-win')) {
  run('npm', ['run', 'package:win']);
  validationLog.push('package:win completed');
}

const installerPath = findInstaller();
if (!installerPath) {
  console.log('BLOCKED: release promotion not executed.');
  console.log('- installer artifact missing: expected desktop/dist/Solomon-Setup-1.0.0.exe or desktop/dist-fabrication/Solomon-Fabrication-Setup-1.0.0.exe');
  process.exit(1);
}
validationLog.push(`installer selected: ${installerPath}`);

const localCustomerReleaseReady = readinessGateBlockers.length === 0
  && smokeGate.gateBlockers.length === 0
  && loopbackProof?.loopbackOnly === true
  && Boolean(installerPath);

const manifest = {
  promotedAt: new Date().toISOString(),
  sourcePath: root,
  releasePath,
  stagingPath,
  packageWinInvoked: args.has('--package-win'),
  manualProofAllowed: allowManualProof,
  requireSignedRelease,
  localUnsignedTestArtifact: signingProof?.signedReleaseReady !== true,
  localCustomerReleaseReady,
  signedReleaseReady: signingProof?.signedReleaseReady === true,
  publicSaasReady: publicSaasProof?.publicSaasReady === true,
  loopbackOnly: loopbackProof?.loopbackOnly === true,
  signingStatus: signingProof?.status ?? 'MISSING',
  publicSaasStatus: publicSaasProof?.status ?? 'MISSING',
  loopbackExposureStatus: loopbackProof?.status ?? 'MISSING',
  smokeGate,
  artifacts: [
    path.basename(installerPath),
    'promotion-manifest.json',
    'readiness-proof.txt',
    'smoke-proof.txt',
    'validation-log.txt',
  ],
  safety: 'Created only after build/readiness/smoke/signing-boundary commands completed, packaged smoke output was gated, installer/proof artifacts were staged, and target folder did not exist. Unsigned artifacts are local test artifacts unless --require-signed-release is used with a passing signing proof.',
};

fs.mkdirSync(path.dirname(stagingPath), { recursive: true });
fs.mkdirSync(stagingPath, { recursive: false });
fs.copyFileSync(installerPath, path.join(stagingPath, path.basename(installerPath)));
writeArtifact(path.join(stagingPath, 'promotion-manifest.json'), JSON.stringify(manifest, null, 2));
writeArtifact(path.join(stagingPath, 'readiness-proof.txt'), readinessOutput);
writeArtifact(path.join(stagingPath, 'smoke-proof.txt'), smokeOutput);
writeArtifact(path.join(stagingPath, 'validation-log.txt'), validationLog.join('\n'));

for (const artifactName of manifest.artifacts) {
  const artifactPath = path.join(stagingPath, artifactName);
  if (!fs.existsSync(artifactPath) || fs.statSync(artifactPath).size <= 0) {
    console.log('BLOCKED: release promotion not executed.');
    console.log(`- staged proof artifact missing or empty: ${artifactPath}`);
    process.exit(1);
  }
}

fs.mkdirSync(releasePath, { recursive: false });
for (const artifactName of manifest.artifacts) {
  fs.copyFileSync(path.join(stagingPath, artifactName), path.join(releasePath, artifactName));
}
console.log(`final release path: ${releasePath}`);
