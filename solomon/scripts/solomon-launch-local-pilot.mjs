import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { readCurrentPackagedRuntime, root } from './solomon-packaged-runtime-utils.mjs';
import { launchExactPackagedRuntime } from './solomon-pilot-launch-runtime.mjs';

const dryRun = process.argv.includes('--dry-run');
const proofPath = path.join(root, '.test-runtime', 'proofs', 'local-flagship-pilot-proof.json');

function fail(message) {
  console.error(`LOCAL_FLAGSHIP_PILOT_LAUNCH_BLOCKED: ${message}`);
  process.exit(1);
}

if (!existsSync(proofPath)) fail('Qualification proof is missing. Run npm run solomon:pilot:qualify first.');
const proof = JSON.parse(readFileSync(proofPath, 'utf8'));
if (proof.status !== 'LOCAL_FLAGSHIP_PILOT_PROOF_PASS' || proof.localPilotReady !== true) {
  fail(`Qualification proof is not passing (${proof.status ?? 'UNKNOWN'}).`);
}

const packaged = readCurrentPackagedRuntime();
const stampPath = process.platform === 'darwin'
  ? path.join(packaged.installDir, 'Contents', 'Resources', 'solomon-runtime', 'solomon-build.json')
  : path.join(packaged.installDir, 'resources', 'solomon-runtime', 'solomon-build.json');
if (!existsSync(stampPath)) fail(`Packaged build stamp is missing: ${stampPath}`);
const stamp = JSON.parse(readFileSync(stampPath, 'utf8'));
if (!proof.qualifiedArtifact?.buildId || proof.qualifiedArtifact.buildId !== stamp.buildId) {
  fail('The packaged artifact changed after qualification. Re-run npm run solomon:pilot:qualify.');
}

console.log(JSON.stringify({
  status: 'LOCAL_FLAGSHIP_PILOT_LAUNCH_READY',
  applicationPath: packaged.installDir,
  buildId: stamp.buildId,
  sourceRef: stamp.sourceRef,
  scope: 'loopback-only local flagship pilot',
  signing: 'unsigned/unnotarized local-test artifact',
  operatorDataPath: 'platform-managed Solomon userData/runtime',
}, null, 2));

if (!dryRun) {
  try {
    const launch = await launchExactPackagedRuntime({ packaged, stamp, cwd: root });
    console.log(JSON.stringify({
      status: 'LOCAL_FLAGSHIP_PILOT_LAUNCHED',
      buildId: launch.runtime.buildId,
      sourceRef: launch.runtime.sourceRef,
      window: launch.window,
    }, null, 2));
  } catch (error) {
    fail(error instanceof Error ? error.message : String(error));
  }
}
