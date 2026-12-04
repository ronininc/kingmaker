import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { describeSpawnFailure, runNpmOrExit } from '../scripts/lib/npm-command.mjs';
import { macPackagingFlags, optionalMacRuntimePlan, stageOptionalMacRuntimes } from '../scripts/solomon-package-mac.mjs';

// `npm run package:test` — build the unpacked package for THIS host and run the
// packaged smoke against it. npm is spawned portably (npm.cmd on Windows), and every
// failing step says why instead of a bare exit code.

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function run(command, args, env = process.env) {
  const result = spawnSync(command, args, {
    cwd: rootDir,
    env,
    stdio: 'inherit',
    shell: false,
  });
  const failure = describeSpawnFailure(result, `${path.basename(command)} ${args.join(' ')}`);
  if (failure) {
    console.error(`[package:test] ${failure}`);
    process.exit(typeof result.status === 'number' && result.status !== 0 ? result.status : 1);
  }
}

// `--edition fabrication` routes the fabrication packaging lane through the same
// host-aware branch so the fabrication package test never hardwires the Windows
// path on a Mac. Default (no edition) is the standard PAID_CORE lane.
const editionIndex = process.argv.indexOf('--edition');
const requestedEdition = ((editionIndex >= 0 ? process.argv[editionIndex + 1] : '') ?? '').trim().toLowerCase();
const isFabrication = requestedEdition === 'fabrication' || requestedEdition === 'fabrication_only';
const editionArgs = isFabrication ? ['--edition', 'fabrication'] : [];
const smokeEnv = {
  ...process.env,
  SOLOMON_SMOKE_SKIP_INSTALLER_CHECK: '1',
  SOLOMON_SMOKE_PORT: process.env.SOLOMON_SMOKE_PORT ?? '43191',
};

if (process.platform === 'win32') {
  runNpmOrExit(['run', isFabrication ? 'package:win:fabrication' : 'package:win'], { cwd: rootDir });
  run(process.execPath, ['desktop/run-packaged-smoke.mjs', ...editionArgs]);
} else if (process.platform === 'darwin') {
  runNpmOrExit(['run', isFabrication ? 'package:prep:fabrication' : 'package:prep'], { cwd: rootDir });
  // Voice, guardrails and browser runtimes are optional (bundle-if-present) unless
  // SOLOMON_RELEASE_SIGNING=required or SOLOMON_REQUIRE_FULL_RUNTIME=1 — a fresh Mac
  // has none of their developer-provisioned inputs.
  const flags = macPackagingFlags(process.env);
  const staged = stageOptionalMacRuntimes({
    rootDir,
    env: process.env,
    plan: optionalMacRuntimePlan({ rootDir, env: process.env }),
    strict: flags.strictRuntimes,
    runScript: (script, env) => spawnSync(process.execPath, [path.join(rootDir, script)], { cwd: rootDir, stdio: 'inherit', env }),
  });
  if (!staged.ok) {
    console.error(`FAIL_CLOSED: ${staged.failure}`);
    process.exit(1);
  }
  run(process.execPath, ['scripts/solomon-foundation-capability-manifest.mjs']);
  run(process.execPath, ['desktop/run-electron-builder.mjs', '--mac', 'dir', `--${process.arch}`, ...editionArgs]);
  run(process.execPath, ['desktop/run-packaged-smoke.mjs', ...editionArgs], smokeEnv);
} else if (process.platform === 'linux') {
  runNpmOrExit(['run', isFabrication ? 'package:prep:fabrication' : 'package:prep'], { cwd: rootDir });
  run(process.execPath, ['desktop/run-electron-builder.mjs', '--linux', 'dir', ...editionArgs]);
  run(process.execPath, ['desktop/run-packaged-smoke.mjs', ...editionArgs], smokeEnv);
} else {
  console.error(`PACKAGE_TEST_UNSUPPORTED_HOST:${process.platform} — package:test runs on macOS, Windows and Linux.`);
  process.exit(1);
}
