import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = fileURLToPath(new URL('.', import.meta.url));
const rootDir = join(__dirname, '..');
const distDir = join(rootDir, 'desktop', 'dist');
const runtimeBuildDir = join(rootDir, 'desktop', 'build', 'runtime');
const rootBuildStamp = join(rootDir, 'solomon-build.json');
const packagedRuntimeDir = join(distDir, 'win-unpacked');

function fail(message) {
  console.error(`[determinism] ${message}`);
  process.exit(1);
}

function hashFile(filePath) {
  return createHash('sha256').update(readFileSync(filePath)).digest('hex');
}

async function listSnapshotEntries(basePath, prefix = '') {
  if (!existsSync(basePath)) {
    fail(`Required path missing: ${basePath}`);
  }
  const stats = statSync(basePath);
  if (stats.isFile()) {
    return [{ rel: prefix || relative(rootDir, basePath).replace(/\\/g, '/'), hash: await hashFile(basePath) }];
  }

  const entries = readdirSync(basePath, { withFileTypes: true })
    .sort((left, right) => left.name.localeCompare(right.name));
  const results = [];
  for (const entry of entries) {
    const fullPath = join(basePath, entry.name);
    const rel = prefix ? `${prefix}/${entry.name}` : relative(rootDir, fullPath).replace(/\\/g, '/');
    if (entry.isDirectory()) {
      results.push(...(await listSnapshotEntries(fullPath, rel)));
    } else {
      results.push({ rel, hash: await hashFile(fullPath) });
    }
  }
  return results;
}

async function captureSnapshot() {
  return [
    ...(await listSnapshotEntries(distDir, 'desktop/dist')).filter((entry) => !entry.rel.startsWith('desktop/dist/smoke-runtime/')),
    ...(await listSnapshotEntries(runtimeBuildDir, 'desktop/build/runtime')),
    ...(await listSnapshotEntries(rootBuildStamp, 'solomon-build.json')),
  ]
    .sort((left, right) => left.rel.localeCompare(right.rel));
}

function compareSnapshots(before, after) {
  const left = new Map(before.map((entry) => [entry.rel, entry.hash]));
  const right = new Map(after.map((entry) => [entry.rel, entry.hash]));
  const keys = [...new Set([...left.keys(), ...right.keys()])].sort();
  const differences = [];
  for (const key of keys) {
    const a = left.get(key);
    const b = right.get(key);
    if (a !== b) {
      differences.push({ path: key, before: a ?? null, after: b ?? null });
    }
  }
  return differences;
}

function runPackageWin() {
  const result = process.platform === 'win32'
    ? spawnSync('cmd.exe', ['/d', '/s', '/c', 'npm run package:win'], {
        cwd: rootDir,
        stdio: 'inherit',
      })
    : spawnSync('npm', ['run', 'package:win'], {
        cwd: rootDir,
        stdio: 'inherit',
      });
  if (result.error) {
    fail(`package:win could not start: ${result.error.message}`);
  }
  if (result.status !== 0) {
    fail(`npm run package:win exited with ${result.status ?? 1}`);
  }
}

function stopPackagedRuntime() {
  const stopServer = spawnSync(process.execPath, [join(rootDir, 'server', 'scripts', 'stop-runtime.mjs')], {
    cwd: rootDir,
    stdio: 'inherit',
  });
  if (stopServer.error) {
    fail(`stop-runtime could not start: ${stopServer.error.message}`);
  }
  if (stopServer.status !== 0) {
    fail(`stop-runtime exited with ${stopServer.status ?? 1}`);
  }

  if (process.platform !== 'win32') {
    return;
  }

  const normalizedPackagedDir = packagedRuntimeDir.replace(/\\/g, '\\\\');
  const shutdownScript = [
    `$target = '${normalizedPackagedDir}'`,
    "$pids = Get-CimInstance Win32_Process | Where-Object { ($_.Name -eq 'Solomon.exe' -or $_.Name -eq 'electron.exe') -and $_.ExecutablePath -and $_.ExecutablePath -like ($target + '*') } | Select-Object -ExpandProperty ProcessId",
    "if ($pids) { taskkill /F /T @($pids | ForEach-Object { '/PID'; $_ }) | Out-Null }",
  ].join('; ');
  const shutdown = spawnSync('powershell', ['-NoProfile', '-Command', shutdownScript], {
    cwd: rootDir,
    stdio: 'inherit',
  });
  if (shutdown.error) {
    fail(`Packaged runtime shutdown could not start: ${shutdown.error.message}`);
  }
  if (shutdown.status !== 0) {
    fail(`Packaged runtime shutdown exited with ${shutdown.status ?? 1}`);
  }
}

async function main() {
  if (process.platform !== 'win32') {
    console.log('SKIP: Windows installer determinism requires a Windows packaging environment.');
    process.exit(0);
  }
  stopPackagedRuntime();
  runPackageWin();
  const baseline = await captureSnapshot();
  stopPackagedRuntime();
  runPackageWin();
  const replay = await captureSnapshot();
  const differences = compareSnapshots(baseline, replay);
  if (differences.length > 0) {
    console.error('[determinism] Artifact drift detected between identical package builds.');
    for (const diff of differences.slice(0, 40)) {
      console.error(JSON.stringify(diff));
    }
    process.exit(1);
  }

  console.log(`[determinism] Deterministic package build verified across ${baseline.length} hashed artifacts.`);
}

main().catch((error) => {
  fail(error instanceof Error ? error.message : String(error));
});
