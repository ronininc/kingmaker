import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmdirSync, rmSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { homedir, tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';

const __dirname = fileURLToPath(new URL('.', import.meta.url));
const rootDir = join(__dirname, '..');
const distDir = join(rootDir, 'desktop', 'dist');
const packagedDir = join(distDir, 'win-unpacked');
const packageJson = JSON.parse(readFileSync(join(rootDir, 'package.json'), 'utf8'));
// Same name electron-builder produces from build.nsis.artifactName (Solomon-Setup-${version}.${ext}).
const installerExe = join(distDir, `Solomon-Setup-${packageJson.version}.exe`);

// The silent NSIS install below creates the CURRENT user's shortcuts (createDesktopShortcut +
// createStartMenuShortcut, menuCategory "Solomon"). Resolve where they land for whoever runs this,
// back them up, and put everything back afterwards.
function windowsDesktopDir() {
  const probe = spawnSync('powershell', ['-NoProfile', '-Command', "[Environment]::GetFolderPath('Desktop')"], { encoding: 'utf8' });
  const out = probe.status === 0 ? String(probe.stdout).trim() : '';
  return out || join(homedir(), 'Desktop');
}
function shortcutPathsForCurrentUser() {
  const shortcutName = `${packageJson.build?.nsis?.shortcutName ?? 'Solomon'}.lnk`;
  const menuCategory = packageJson.build?.nsis?.menuCategory;
  const programs = join(process.env.APPDATA ?? join(homedir(), 'AppData', 'Roaming'), 'Microsoft', 'Windows', 'Start Menu', 'Programs');
  const paths = [join(windowsDesktopDir(), shortcutName), join(programs, shortcutName)];
  if (typeof menuCategory === 'string' && menuCategory) paths.push(join(programs, menuCategory, shortcutName));
  else if (menuCategory === true) paths.push(join(programs, packageJson.build?.productName ?? 'Solomon', shortcutName));
  return [...new Set(paths)];
}

// Every failure THROWS (never process.exit inside main): process.exit skips `finally`, and the finally below is
// what removes the shortcuts and the temp install dir the silent NSIS install created.
class ParityFailure extends Error {}
function fail(message, details = []) {
  throw new ParityFailure([message, ...details].join('\n'));
}

function hashFile(filePath) {
  return createHash('sha256').update(readFileSync(filePath)).digest('hex');
}

function listEntries(basePath, prefix = '') {
  const stats = statSync(basePath);
  if (stats.isFile()) {
    return [{ rel: prefix, hash: hashFile(basePath) }];
  }

  const entries = readdirSync(basePath, { withFileTypes: true })
    .sort((left, right) => left.name.localeCompare(right.name));
  const results = [];
  for (const entry of entries) {
    const fullPath = join(basePath, entry.name);
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) {
      results.push(...listEntries(fullPath, rel));
    } else {
      results.push({ rel, hash: hashFile(fullPath) });
    }
  }
  return results;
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

function paritySnapshot(basePath) {
  return listEntries(basePath)
    .filter((entry) => entry.rel !== 'Uninstall Solomon.exe')
    .sort((left, right) => left.rel.localeCompare(right.rel));
}

function makeInstallDir() {
  const target = join(tmpdir(), `solomon-install-compare-${Date.now()}`);
  mkdirSync(target, { recursive: true });
  return target;
}

function installToTemp(installerPath, target) {
  const result = spawnSync(installerPath, ['/S', `/D=${target}`], {
    stdio: 'inherit',
  });
  if (result.status !== 0) {
    fail(`Installer exited with ${result.status ?? result.error?.message ?? 1}`);
  }
}

function captureShortcutBackups(shortcutPaths) {
  return shortcutPaths.map((shortcutPath) => ({
    path: shortcutPath,
    existed: existsSync(shortcutPath),
    dirExisted: existsSync(dirname(shortcutPath)),
    content: existsSync(shortcutPath) ? readFileSync(shortcutPath) : null,
  }));
}

function restoreShortcuts(backups) {
  for (const backup of backups) {
    if (existsSync(backup.path)) {
      unlinkSync(backup.path);
    }
    if (backup.existed && backup.content) {
      writeFileSync(backup.path, backup.content);
    } else if (!backup.dirExisted) {
      // e.g. Start Menu\Programs\Solomon created by the test install: remove it again when empty.
      try { rmdirSync(dirname(backup.path)); } catch {}
    }
  }
}

function runSmokeAgainstInstalled(targetExe) {
  const result = spawnSync(process.execPath, [join(rootDir, 'desktop', 'run-packaged-smoke.mjs')], {
    cwd: rootDir,
    stdio: 'inherit',
    env: {
      ...process.env,
      SOLOMON_SMOKE_TARGET_EXE: targetExe,
      SOLOMON_SMOKE_SKIP_INSTALLER_CHECK: '1',
    },
  });
  if (result.status !== 0) {
    fail(`Installed-runtime smoke exited with ${result.status ?? 1}`);
  }
}

function main() {
  if (!existsSync(packagedDir)) {
    fail(`Packaged runtime missing at ${packagedDir}`);
  }
  if (!existsSync(installerExe)) {
    fail(`Installer missing at ${installerExe}`);
  }

  if (process.platform !== 'win32') {
    fail('This check installs the Windows NSIS package and must run on Windows.');
  }
  const shortcutBackups = captureShortcutBackups(shortcutPathsForCurrentUser());
  const installDir = makeInstallDir();

  try {
    installToTemp(installerExe, installDir);
    const before = paritySnapshot(installDir);
    const packaged = paritySnapshot(packagedDir);
    const installDiff = compareSnapshots(packaged, before);
    if (installDiff.length > 0) {
      fail('Installer payload differs from win-unpacked.', installDiff.slice(0, 40).map((diff) => JSON.stringify(diff)));
    }

    runSmokeAgainstInstalled(join(installDir, 'Solomon.exe'));

    const after = paritySnapshot(installDir);
    const runtimeMutation = compareSnapshots(before, after);
    if (runtimeMutation.length > 0) {
      fail('Installed runtime mutated its own install tree after launch.', runtimeMutation.slice(0, 40).map((diff) => JSON.stringify(diff)));
    }

    console.log(`[parity] Installed payload matches win-unpacked across ${before.length} hashed files, and launch left the install tree unchanged.`);
  } finally {
    try { restoreShortcuts(shortcutBackups); } catch (e) { console.error(`[parity] Could not restore shortcuts: ${e.message}`); }
    try { rmSync(installDir, { recursive: true, force: true }); } catch (e) { console.error(`[parity] Could not remove ${installDir}: ${e.message}`); }
  }
}

try {
  main();
} catch (e) {
  if (!(e instanceof ParityFailure)) throw e;
  console.error(`[parity] ${e.message}`);
  process.exitCode = 1;
}
