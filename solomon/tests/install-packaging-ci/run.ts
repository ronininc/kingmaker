/**
 * INSTALL-PACKAGING-CI — hermetic regression proof for the packaging / packaged-proof /
 * CI install defects (install-fix area A5: D63-D70). No Electron, no network, no macOS:
 * every platform-specific branch is driven through the injectable seams (platform, arch,
 * existsSync, spawnSync) so it runs identically on Linux, macOS and Windows hosts.
 *
 *   IPC-01..04  npm is spawned portably (npm-cli.js via node, or npm.cmd through a shell);
 *               a spawn that cannot start prints WHY instead of a bare exit 1 (D67)
 *   IPC-05      gods-eye-host survives a spawn error and logs to an OS-appropriate dir (D67)
 *   IPC-06      no bare spawn('npm') / spawnSync('npm') / execFileSync('npm') in the fixed scripts (D67)
 *   IPC-07..08  the unpacked packaged executable resolves per platform/arch; package/package:test
 *               dispatch have a Linux lane; package.json carries homepage/repository (D66)
 *   IPC-09      run-electron-builder refuses cross-OS targets unless SOLOMON_ALLOW_CROSS_BUILD=1 (D68)
 *   IPC-10      local Windows builds keep resource editing on, signing off (D69)
 *   IPC-11..12  private mac packaging: dir -> manifests -> sign+verify -> dmg/zip FROM the signed
 *               app; arm64 -> dist/mac-arm64, x64 -> dist/mac (D64)
 *   IPC-13..15  package:mac treats voice/guardrails/browser as optional (WARN + disclosure with
 *               Gatekeeper guidance) unless release signing / full runtime is required (D63, C13)
 *   IPC-16..17  self-signed identity: LibreSSL-safe PKCS#12 args, checked partition step, entry
 *               guard works from a path with spaces (D65)
 *   IPC-18..19  smoke:packaged / packaged-health-proof name the exact prerequisite command (D70)
 *   IPC-20      CI measures the real commands (no skip flag / fallback; Node 22.13 + 24; audit;
 *               a no-secrets windows-latest job) (D63, D69)
 */
import assert from 'node:assert/strict';
import { spawnSync, type SpawnSyncReturns } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const repoRoot = resolve(fileURLToPath(new URL('.', import.meta.url)), '..', '..');
const mod = async (rel: string) => import(pathToFileURL(join(repoRoot, rel)).href);

const results: { id: string; pass: boolean; detail: string }[] = [];
async function check(id: string, name: string, fn: () => Promise<string | void> | string | void) {
  try {
    const detail = (await fn()) || '';
    results.push({ id, pass: true, detail });
    console.log(`  PASS ${id} ${name}${detail ? ` — ${detail}` : ''}`);
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    results.push({ id, pass: false, detail });
    console.log(`  FAIL ${id} ${name} — ${detail}`);
  }
}

const scratch = mkdtempSync(join(tmpdir(), 'solomon-install-packaging-ci-'));
const node = process.execPath;

async function main() {
  const npm = await mod('scripts/lib/npm-command.mjs');
  const packaged = await mod('scripts/lib/packaged-executable.mjs');
  const builder = await mod('desktop/run-electron-builder.mjs');
  const packageMac = await mod('scripts/solomon-package-mac.mjs');
  const identity = await mod('scripts/solomon-mac-selfsigned-identity.mjs');

  await check('IPC-01', 'win32 npm spec runs npm-cli.js with node (no .cmd, no shell)', () => {
    const cli = 'C:\\Program Files\\nodejs\\node_modules\\npm\\bin\\npm-cli.js';
    const spec = npm.npmSpawnSpec(['run', 'package:win'], {
      platform: 'win32', env: {}, execPath: 'C:\\Program Files\\nodejs\\node.exe', existsSync: (p: string) => p === cli,
    });
    assert.equal(spec.command, 'C:\\Program Files\\nodejs\\node.exe');
    assert.deepEqual(spec.args, [cli, 'run', 'package:win']);
    assert.equal(spec.shell, false);
    const viaEnv = npm.npmSpawnSpec(['ci'], { platform: 'win32', env: { npm_execpath: 'D:\\npm\\bin\\npm-cli.js' }, execPath: 'node.exe', existsSync: () => true });
    assert.deepEqual(viaEnv.args, ['D:\\npm\\bin\\npm-cli.js', 'ci']);
    return `${spec.via}: ${spec.command} ${spec.args.join(' ')}`;
  });

  await check('IPC-02', 'win32 without npm-cli.js falls back to npm.cmd THROUGH a shell, args quoted', () => {
    const spec = npm.npmSpawnSpec(['--prefix', 'My Projects\\server', 'run', 'build'], { platform: 'win32', env: {}, execPath: 'C:\\n\\node.exe', existsSync: () => false });
    assert.equal(spec.command, 'npm.cmd');
    assert.equal(spec.shell, true);
    assert.deepEqual(spec.args, ['--prefix', '"My Projects\\server"', 'run', 'build']);
    const posix = npm.npmSpawnSpec(['run', 'x'], { platform: 'linux', env: {}, execPath: '/nope/bin/node', existsSync: () => false });
    assert.deepEqual([posix.command, posix.shell], ['npm', false]);
    // a non-npm npm_execpath (yarn/pnpm) is never mistaken for npm
    const yarn = npm.npmSpawnSpec(['run', 'x'], { platform: 'linux', env: { npm_execpath: '/y/yarn.js' }, execPath: '/nope/bin/node', existsSync: () => true });
    assert.notEqual(yarn.args[0], '/y/yarn.js');
  });

  await check('IPC-03', 'describeSpawnFailure explains spawn error / signal / status', () => {
    const err = Object.assign(new Error('spawnSync npm ENOENT'), { code: 'ENOENT' });
    assert.match(npm.describeSpawnFailure({ error: err, status: null } as unknown as SpawnSyncReturns<string>, 'npm run build'), /could not start \(ENOENT/);
    assert.match(npm.describeSpawnFailure({ status: null, signal: 'SIGKILL' }, 'x'), /signal SIGKILL/);
    assert.match(npm.describeSpawnFailure({ status: 3, signal: null }, 'x'), /exited 3/);
    assert.equal(npm.describeSpawnFailure({ status: 0, signal: null }, 'x'), null);
  });

  await check('IPC-04', 'an npm that cannot be spawned prints the spawn error (not a silent exit 1)', () => {
    const probe = join(scratch, 'npm-missing.mjs');
    writeFileSync(probe, `import { runNpmOrExit } from ${JSON.stringify(pathToFileURL(join(repoRoot, 'scripts/lib/npm-command.mjs')).href)};
runNpmOrExit(['--prefix', 'server', 'run', 'build'], { env: { PATH: '/nonexistent' } }, { execPath: '/nonexistent/bin/node', platform: 'linux', env: {} });`);
    const r = spawnSync(node, [probe], { encoding: 'utf8', env: { PATH: '/nonexistent' } });
    assert.equal(r.status, 1);
    assert.match(r.stderr, /\[npm\] npm --prefix server run build: could not start \(ENOENT/);
    return r.stderr.trim();
  });

  await check('IPC-05', 'gods-eye-host: a spawn error is reported, never crashes the backend; logs go to an OS dir', async () => {
    const appRoot = join(scratch, 'gods-eye');
    mkdirSync(join(appRoot, 'node_modules'), { recursive: true });
    // An installed God's Eye now needs its vite dev server binary, not just node_modules (Machine UI branch install check).
    mkdirSync(join(appRoot, 'node_modules', '.bin'), { recursive: true });
    writeFileSync(join(appRoot, 'node_modules', '.bin', process.platform === 'win32' ? 'vite.cmd' : 'vite'), '');
    mkdirSync(join(appRoot, 'src', 'solomon'), { recursive: true });
    writeFileSync(join(appRoot, 'package.json'), '{}');
    // The CURRENT Solomon patch revision: an older bridge is re-patched before start (tests/gods-eye-fresh-install).
    const patchRevision = /export const SOLOMON_PATCH_VERSION = \d+;/.exec(readFileSync(join(repoRoot, 'tools', 'gods-eye', 'solomon-gods-eye.patch'), 'utf8'));
    assert.ok(patchRevision, 'the shipping God\'s Eye patch declares SOLOMON_PATCH_VERSION');
    writeFileSync(join(appRoot, 'src', 'solomon', 'bridge.js'), `${patchRevision[0]}\n`);
    const probe = join(scratch, 'gods-eye-probe.mts');
    writeFileSync(probe, `process.env.SOLOMON_GODS_EYE_APP_ROOT = ${JSON.stringify(appRoot)};
process.env.SOLOMON_GODS_EYE_PORT = '4997';
process.env.SOLOMON_DATA_DIR = ${JSON.stringify(join(scratch, 'ge-data'))};
const m = await import(${JSON.stringify(pathToFileURL(join(repoRoot, 'server/src/runtime/gods-eye-host.ts')).href)});
// policyMode: the host now refuses to start God's Eye outside STANDARD network policy (proved in tests/gods-eye-fresh-install); this check is about the spawn error.
const r = await m.ensureGodsEyeRunning({ waitMs: 3000, policyMode: 'STANDARD', spawnSpec: { command: 'solomon-no-such-command-xyz', args: [], shell: false } });
const dirs = { darwin: m.godsEyeLogDir('darwin', {}), win32: m.godsEyeLogDir('win32', { LOCALAPPDATA: 'C:/Users/u/AppData/Local' }), linux: m.godsEyeLogDir('linux', { XDG_STATE_HOME: '/s' }), data: m.godsEyeLogDir('linux', { SOLOMON_DATA_DIR: '/d' }) };
console.log(JSON.stringify({ r, dirs, spec: m.godsEyeDevSpawnSpec('win32') }));`);
    const tsx = join(repoRoot, 'server', 'node_modules', 'tsx', 'dist', 'cli.mjs');
    const r = spawnSync(node, [tsx, probe], { encoding: 'utf8', cwd: repoRoot, timeout: 60_000 });
    assert.equal(r.status, 0, `probe crashed: ${r.stderr.slice(-600)}`);
    const out = JSON.parse(r.stdout.trim().split('\n').pop() as string);
    assert.equal(out.r.ready, false);
    assert.match(out.r.reason, /could not be started \(solomon-no-such-command-xyz: .*ENOENT/);
    assert.match(out.dirs.darwin, /Library[\\/]Logs[\\/]Solomon$/);
    assert.match(out.dirs.win32, /AppData[\\/]Local[\\/]Solomon[\\/]logs$/);
    assert.match(out.dirs.linux, /^[\\/]s[\\/]solomon[\\/]logs$/);
    assert.match(out.dirs.data, /^[\\/]d[\\/]logs$/);
    assert.deepEqual([out.spec.command, out.spec.shell], ['npm.cmd', true]);
    assert.ok(existsSync(join(scratch, 'ge-data', 'logs', 'gods-eye.log')), 'log written under SOLOMON_DATA_DIR/logs');
    return out.r.reason;
  });

  await check('IPC-06', 'no bare npm spawn left in the packaging/proof scripts', () => {
    const files = ['scripts/launch-test.mjs', 'scripts/solomon-package-dispatch.mjs', 'desktop/run-platform-package-test.mjs', 'scripts/gods-eye-setup.mjs',
      'scripts/lib/proof-suite-runner.mjs', 'scripts/solomon-declared-proof-matrix.mjs', 'scripts/solomon-server-scope-proof-sweep.mjs',
      'scripts/solomon-package-mac.mjs', 'server/src/runtime/gods-eye-host.ts'];
    const bare = /(?:spawnSync|spawn|execFileSync|execFile)\(\s*'npm(?:\.cmd)?'|spawn\(npmCommand|run\('npm'/;
    const offenders = files.filter((f) => bare.test(readFileSync(join(repoRoot, f), 'utf8')));
    assert.deepEqual(offenders, []);
  });

  await check('IPC-07', 'packaged executable resolves per platform/arch with the right package command', () => {
    const none = () => false;
    const at = (platform: string, arch: string, exists: (p: string) => boolean = none) => packaged.resolvePackagedExecutable({ platform, arch, distDir: '/d', existsSync: exists, env: {} });
    assert.match(at('linux', 'x64').exePath, /[\\/]d[\\/]linux-unpacked[\\/]solomon$/);
    assert.equal(at('linux', 'x64').packageHint, 'npm run package:linux');
    assert.match(at('linux', 'arm64').exePath, /linux-arm64-unpacked[\\/]solomon$/);
    assert.match(at('win32', 'x64').exePath, /win-unpacked[\\/]Solomon\.exe$/);
    assert.match(at('darwin', 'arm64').exePath, /mac-arm64[\\/]Solomon\.app[\\/]Contents[\\/]MacOS[\\/]Solomon$/);
    assert.match(at('darwin', 'x64').exePath, /[\\/]d[\\/]mac[\\/]Solomon\.app/);
    // an arm64 Mac holding only an Intel build still finds it
    const intelOnly = at('darwin', 'arm64', (p) => /[\\/]mac[\\/]Solomon\.app/.test(p));
    assert.equal(intelOnly.exists, true);
    assert.equal(intelOnly.unpackedDirName, 'mac');
    const override = packaged.resolvePackagedExecutable({ platform: 'linux', arch: 'x64', distDir: '/d', existsSync: (p: string) => p === '/w/solomon-no-sandbox', env: { SOLOMON_PACKAGED_EXECUTABLE: '/w/solomon-no-sandbox' } });
    assert.deepEqual([override.exePath, override.exists], ['/w/solomon-no-sandbox', true]);
    // the gate, runtime utils and smoke all use the helper — no hard-coded win-unpacked/Solomon.exe fallback
    for (const f of ['scripts/solomon-reality-gate.mjs', 'scripts/solomon-packaged-runtime-utils.mjs', 'desktop/run-packaged-smoke.mjs']) {
      const src = readFileSync(join(repoRoot, f), 'utf8');
      assert.ok(src.includes('resolveRepoPackagedExecutable'), `${f} uses the shared resolver`);
      assert.ok(!src.includes("'win-unpacked'"), `${f} has no hard-coded win-unpacked`);
    }
  });

  await check('IPC-08', 'package + package:test have a Linux lane; deb metadata (homepage) present', () => {
    const dispatch = readFileSync(join(repoRoot, 'scripts/solomon-package-dispatch.mjs'), 'utf8');
    assert.match(dispatch, /linux: 'package:linux'/);
    const packageTest = readFileSync(join(repoRoot, 'desktop/run-platform-package-test.mjs'), 'utf8');
    assert.match(packageTest, /process\.platform === 'linux'/);
    assert.match(packageTest, /'--linux', 'dir'/);
    const pkg = JSON.parse(readFileSync(join(repoRoot, 'package.json'), 'utf8'));
    assert.match(String(pkg.homepage), /^https:\/\//);
    assert.ok(pkg.repository, 'repository declared');
    // unsupported host still fails closed with a clear message
    const r = spawnSync(node, ['--import', pathToFileURL(writePlatformPreload('aix')).href, join(repoRoot, 'scripts/solomon-package-dispatch.mjs')], { encoding: 'utf8', cwd: repoRoot });
    assert.equal(r.status, 1);
    assert.match(r.stderr, /PACKAGE_UNSUPPORTED_HOST:aix/);
  });

  await check('IPC-09', 'cross-OS packaging is refused unless SOLOMON_ALLOW_CROSS_BUILD=1', () => {
    assert.match(builder.crossBuildRefusal('win', 'darwin', {}), /build Windows packages on a Windows runner/);
    assert.match(builder.crossBuildRefusal('mac', 'linux', {}), /build macOS packages on a macOS runner/);
    assert.match(builder.crossBuildRefusal('linux', 'win32', {}), /build Linux packages on a Linux runner/);
    assert.equal(builder.crossBuildRefusal('win', 'win32', {}), null);
    assert.equal(builder.crossBuildRefusal('win', 'darwin', { SOLOMON_ALLOW_CROSS_BUILD: '1' }), null);
    const root = fixtureRoot('cross');
    const calls: string[] = [];
    const status = builder.runElectronBuilderWrapper({ rootDir: root, argv: ['--win', '--x64', 'dir'], env: {}, platform: 'linux', arch: 'x64', log: () => {}, spawnSync: (c: string, a: string[]) => { calls.push(`${c} ${a.join(' ')}`); return { status: 0 }; } });
    assert.equal(status, 1);
    assert.deepEqual(calls, [], 'nothing spawned, dist untouched');
  });

  await check('IPC-10', 'local Windows builds edit exe resources (icon/version) but sign nothing', () => {
    const packageJson = JSON.parse(readFileSync(join(repoRoot, 'package.json'), 'utf8'));
    const request = builder.parseBuilderRequest(['--win', '--x64', 'dir'], {}, 'win32', 'x64');
    const local = builder.buildElectronBuilderConfig({ packageJson, request, rootDir: repoRoot, env: {}, hostPlatform: 'win32', exists: () => false });
    assert.equal(local.win.signAndEditExecutable, true);
    assert.equal(local.win.signExecutable, false);
    const release = builder.buildElectronBuilderConfig({ packageJson, request: { ...request, releaseSigningRequired: true }, rootDir: repoRoot, env: {}, hostPlatform: 'win32', exists: () => false });
    assert.equal(release.win.signAndEditExecutable, true);
    assert.equal(release.win.signExecutable, undefined);
    assert.equal(release.win.verifyUpdateCodeSignature, true);
  });

  for (const [id, arch, dir] of [['IPC-11', 'arm64', 'mac-arm64'], ['IPC-12', 'x64', 'mac']] as const) {
    await check(id, `private mac ${arch}: dir -> manifests -> sign+verify -> dmg/zip from the signed app (dist/${dir})`, () => {
      const root = fixtureRoot(`mac-${arch}`);
      const calls: { cmd: string; args: string[] }[] = [];
      const fakeSpawn = (cmd: string, args: string[]) => {
        calls.push({ cmd, args });
        if (args[0]?.endsWith('cli.js')) {
          const cfg = JSON.parse(readFileSync(args[args.indexOf('--config') + 1], 'utf8'));
          const builtArch = args.includes('--arm64') ? 'arm64' : args.includes('--x64') ? 'x64' : 'HOST';
          const out = join(root, cfg.directories.output, builtArch === 'arm64' ? 'mac-arm64' : 'mac', 'Solomon.app', 'Contents', 'Resources', 'solomon-runtime');
          mkdirSync(out, { recursive: true });
          assert.ok(!args.includes('dmg') && !args.includes('zip'), 'electron-builder must not build dmg/zip before signing');
        }
        return { status: 0, stdout: '', stderr: '' };
      };
      const status = builder.runElectronBuilderWrapper({ rootDir: root, argv: ['--mac', 'dmg', 'zip', `--${arch}`], env: {}, platform: 'darwin', arch: 'arm64', log: () => {}, spawnSync: fakeSpawn, execPath: 'node' });
      assert.equal(status, 0);
      const label = (c: { cmd: string; args: string[] }) => {
        const a0 = c.args[0] ?? '';
        if (a0.endsWith('cli.js')) return `builder:${c.args.slice(3).join(' ')}`;
        if (a0.endsWith('generate-runtime-update-manifest.mjs')) return 'manifest:update';
        if (a0.endsWith('generate-distribution-package-manifest.mjs')) return 'manifest:distribution';
        if (a0.includes('apply-deterministic')) return 'patch';
        if (c.cmd === 'codesign' && c.args.includes('--sign')) return 'sign';
        if (c.cmd === 'codesign' && c.args.includes('--verify')) return 'verify';
        if (c.cmd === 'hdiutil') return 'dmg';
        if (c.cmd === 'ditto' && c.args[0] === '-c') return 'zip';
        if (c.cmd === 'ditto') return 'dmg-stage';
        return `${c.cmd}`;
      };
      const order = calls.map(label).filter((l) => l !== 'patch' && l !== 'pgrep');
      assert.deepEqual(order, [`builder:--mac dir --${arch} --publish never`, 'manifest:update', 'manifest:distribution', 'sign', 'verify', 'dmg-stage', 'verify', 'dmg', 'zip']);
      const appPath = join(root, 'desktop', 'dist', dir, 'Solomon.app');
      const sign = calls.find((c) => label(c) === 'sign')!;
      assert.equal(sign.args.at(-1), appPath, 'signs the app electron-builder actually produced');
      const manifest = calls.find((c) => label(c) === 'manifest:update')!;
      assert.ok(manifest.args[1].startsWith(appPath), 'manifest written into that app');
      const zip = calls.find((c) => label(c) === 'zip')!;
      assert.equal(zip.args.at(-2), appPath, 'zip is made from the signed app');
      assert.equal(calls.find((c) => label(c) === 'dmg-stage')!.args[0], appPath, 'dmg is staged from the signed app');
      const dmg = calls.find((c) => label(c) === 'dmg')!;
      assert.match(dmg.args.at(-1) as string, arch === 'arm64' ? /Solomon-1\.0\.0-arm64\.dmg$/ : /Solomon-1\.0\.0\.dmg$/);
      return order.join(' -> ');
    });
  }

  await check('IPC-13', 'package:mac: missing voice/guardrails/browser inputs are optional (WARN + removed stale staging + disclosure)', () => {
    const root = fixtureRoot('optional');
    const plan = packageMac.optionalMacRuntimePlan({ rootDir: root, env: {}, homedir: join(scratch, 'home'), upstreamRoot: join(root, '.solomon-upstreams') });
    assert.deepEqual(plan.map((p: { id: string }) => p.id), ['voice-runtime', 'guardrails-runtime', 'playwright-browsers']);
    assert.ok(plan.every((p: { inputsPresent: boolean }) => !p.inputsPresent));
    mkdirSync(join(root, 'desktop', 'build', 'voice-runtime'), { recursive: true }); // stale staging from an older build
    const warnings: string[] = [];
    const ran: string[] = [];
    const staged = packageMac.stageOptionalMacRuntimes({ rootDir: root, env: {}, plan, strict: false, runScript: (s: string) => { ran.push(s); return { status: 1 }; }, warn: (l: string) => warnings.push(l), info: () => {} });
    assert.equal(staged.ok, true);
    assert.deepEqual(staged.omitted.map((o: { id: string }) => o.id), ['voice-runtime', 'guardrails-runtime', 'playwright-browsers']);
    assert.deepEqual(ran, [], 'a runtime whose inputs are absent is not attempted');
    assert.equal(warnings.length, 3);
    assert.ok(warnings.every((w) => w.startsWith('WARN [package:mac]')));
    assert.ok(!existsSync(join(root, 'desktop', 'build', 'voice-runtime')), 'stale voice staging removed, never bundled');
    // inputs present but the build fails -> also omitted, not fatal
    const failing = packageMac.stageOptionalMacRuntimes({ rootDir: root, env: {}, plan: plan.map((p: object) => ({ ...p, inputsPresent: true })), strict: false, runScript: () => ({ status: 1 }), warn: () => {}, info: () => {} });
    assert.equal(failing.ok, true);
    assert.equal(failing.omitted.length, 3);
    const strict = packageMac.stageOptionalMacRuntimes({ rootDir: root, env: {}, plan, strict: true, runScript: () => ({ status: 0 }), warn: () => {}, info: () => {} });
    assert.equal(strict.ok, false);
    assert.match(strict.failure, /voice-runtime is required/);
    assert.equal(packageMac.macPackagingFlags({ SOLOMON_RELEASE_SIGNING: 'required' }).strictRuntimes, true);
    assert.equal(packageMac.macPackagingFlags({ SOLOMON_REQUIRE_FULL_RUNTIME: '1' }).strictRuntimes, true);
    assert.equal(packageMac.macPackagingFlags({}).strictRuntimes, false);
  });

  await check('IPC-14', 'MAC_BUILD_DISCLOSURE lists omitted runtimes, the artifact to install, and Gatekeeper/quarantine steps', () => {
    const text = packageMac.buildMacDisclosure({ releaseSigningRequired: false, arch: 'arm64', omitted: [{ id: 'voice-runtime', reason: 'wake venv absent', howToGet: 'npm run provision' }], included: [] });
    assert.match(text, /signingState=AD_HOC_SIGNED_NOT_NOTARIZED/);
    assert.match(text, /omittedOptionalRuntimes=voice-runtime/);
    assert.match(text, /desktop\/dist\/mac-arm64\/Solomon\.app/);
    assert.match(text, /xattr -dr com\.apple\.quarantine \/Applications\/Solomon\.app/);
    assert.match(text, /Privacy & Security > "Open Anyway"/);
    assert.match(packageMac.buildMacDisclosure({ releaseSigningRequired: false, arch: 'x64' }), /desktop\/dist\/mac\/Solomon\.app/);
    assert.match(packageMac.buildMacDisclosure({ releaseSigningRequired: false, localSigningIdentity: 'Solomon Local' }), /SELF_SIGNED_NOT_NOTARIZED/);
  });

  await check('IPC-15', 'package:mac --dry-run on a fresh Mac (darwin/arm64 preload): WARNs and exits 0; release signing -> exit 1', () => {
    const preload = writePlatformPreload('darwin', 'arm64');
    // SOLOMON_MIN_FREE_GB=0: this check is about the optional-runtime plan, not the host's free space (the disk
    // preflight is proven with an injected free-space reading in MAC-FRESH-INSTALL-AUDIT MFA-D6).
    const env = { ...cleanEnv(), SOLOMON_UPSTREAM_ROOT: join(scratch, 'no-upstreams'), PLAYWRIGHT_BROWSERS_PATH: join(scratch, 'no-browsers'), SOLOMON_MIN_FREE_GB: '0' };
    const r = spawnSync(node, ['--import', pathToFileURL(preload).href, join(repoRoot, 'scripts/solomon-package-mac.mjs'), '--dry-run'], { encoding: 'utf8', cwd: repoRoot, env });
    assert.equal(r.status, 0, r.stderr);
    for (const id of ['voice-runtime', 'guardrails-runtime', 'playwright-browsers']) assert.match(r.stderr, new RegExp(`WARN \\[package:mac\\] ${id}`));
    assert.match(r.stdout, /omittedOptionalRuntimes=voice-runtime,guardrails-runtime,playwright-browsers/);
    const strict = spawnSync(node, ['--import', pathToFileURL(preload).href, join(repoRoot, 'scripts/solomon-package-mac.mjs'), '--dry-run'], { encoding: 'utf8', cwd: repoRoot, env: { ...env, SOLOMON_RELEASE_SIGNING: 'required' } });
    assert.equal(strict.status, 1);
    assert.match(strict.stderr, /FAIL \[package:mac\] voice-runtime/);
    assert.match(strict.stderr, /FAIL_CLOSED/);
  });

  await check('IPC-16', 'self-signed PKCS#12 args work on LibreSSL (no -legacy) and OpenSSL 3', () => {
    assert.equal(identity.opensslFlavor('LibreSSL 3.3.6'), 'libressl');
    assert.equal(identity.opensslFlavor('OpenSSL 3.0.13 30 Jan 2024 (Library: OpenSSL 3.0.13 30 Jan 2024)'), 'openssl3');
    const args: string[] = identity.pkcs12ExportArgs({ keyPath: 'k', certPath: 'c', name: 'Solomon Local', p12Path: 'o.p12', p12Pass: 'p' });
    assert.ok(!args.includes('-legacy'));
    const pairs = ['-keypbe', 'PBE-SHA1-3DES', '-certpbe', 'PBE-SHA1-3DES', '-macalg', 'sha1'];
    for (let i = 0; i < pairs.length; i += 2) assert.equal(args[args.indexOf(pairs[i]) + 1], pairs[i + 1]);
    assert.deepEqual(identity.partitionListArgs('/k/login.keychain-db').slice(-2), ['-s', '/k/login.keychain-db'], 'no empty -k: security prompts');
    assert.deepEqual(identity.partitionListArgs('/k/login.keychain-db', 'pw').slice(-3), ['-k', 'pw', '/k/login.keychain-db']);
    const src = readFileSync(join(repoRoot, 'scripts/solomon-mac-selfsigned-identity.mjs'), 'utf8');
    assert.ok(!src.includes("'-k', '', loginKeychain"), 'empty keychain password no longer used');
  });

  await check('IPC-17', 'self-signed identity script is not a silent no-op from a path with spaces', () => {
    const spaced = join(scratch, 'My Projects', 'TSS', 'scripts');
    mkdirSync(spaced, { recursive: true });
    copyFileSync(join(repoRoot, 'scripts/solomon-mac-selfsigned-identity.mjs'), join(spaced, 'solomon-mac-selfsigned-identity.mjs'));
    const preload = writePlatformPreload('linux');
    const r = spawnSync(node, ['--import', pathToFileURL(preload).href, 'scripts/solomon-mac-selfsigned-identity.mjs'], { encoding: 'utf8', cwd: join(scratch, 'My Projects', 'TSS') });
    assert.equal(r.status, 0);
    assert.match(r.stdout, /DEFERRED-TO-MAC/);
  });

  await check('IPC-18', 'smoke:packaged with no package names the exact package command', () => {
    const cwd = fixtureRoot('smoke');
    const r = spawnSync(node, [join(repoRoot, 'scripts/solomon-smoke-packaged.mjs')], { encoding: 'utf8', cwd });
    assert.equal(r.status, 1);
    const hint = packaged.packageCommandHint(process.platform);
    assert.ok(r.stdout.includes(`PACKAGED_SMOKE_BLOCKED: packaged executable absent`), r.stdout);
    assert.ok(r.stdout.includes(hint), `mentions ${hint}`);
    const src = readFileSync(join(repoRoot, 'scripts/solomon-smoke-packaged.mjs'), 'utf8');
    assert.ok(src.includes("runtimeSource: 'current-package'"), 'launches the current package');
    assert.ok(src.includes('SKIPPED (needs a local model'), 'model-dependent routing is SKIPPED without a model, never PASS');
  });

  await check('IPC-19', 'packaged-health-proof without prerequisites prints the prerequisite command', () => {
    const cwd = fixtureRoot('health');
    const r = spawnSync(node, [join(repoRoot, 'scripts/solomon-packaged-health-proof.mjs')], { encoding: 'utf8', cwd });
    assert.equal(r.status, 1);
    assert.match(r.stderr, /PREREQUISITE: No packaged Solomon to check\. Build one first: `npm run package:/);
    assert.match(r.stderr, /npm run solomon:validate:clean-install/);
  });

  await check('IPC-20', 'CI measures the real commands (no skip flag, no package:mac fallback; Node 22.13 + 24; audit; windows-latest)', () => {
    const wf = (f: string) => readFileSync(join(repoRoot, '.github', 'workflows', f), 'utf8');
    for (const f of ['solomon-macos-build.yml', 'solomon-macos-proofs.yml']) {
      const y = wf(f);
      assert.ok(!y.includes('SOLOMON_SKIP_NATIVE_AGENT_RUNTIME'), `${f}: no native-runtime skip flag`);
      assert.ok(!/Fallback package macOS dir/.test(y), `${f}: no dir fallback`);
      const step = y.slice(y.indexOf('- name: Package macOS app'), y.indexOf('run:', y.indexOf('- name: Package macOS app')));
      assert.ok(!step.includes('continue-on-error'), `${f}: package:mac is not continue-on-error`);
    }
    const launch = wf('launch-test.yml');
    assert.match(launch, /node-version: \[ '22\.13\.0', '24' \]/);
    assert.match(launch, /npm audit --omit=dev --audit-level=high/);
    assert.match(launch, /os: \[ macos-latest, ubuntu-latest \]/);
    assert.match(launch, /npm run setup/);
    const win = wf('windows-install-smoke.yml');
    assert.match(win, /runs-on: windows-latest/);
    assert.match(win, /pull_request:/);
    assert.ok(!/secrets\./.test(win), 'no secrets');
    assert.match(win, /npm run launch:test/);
    // Targets must follow --win directly (electron-builder rejected `--win --x64 dir` with "Unknown argument: dir").
    assert.match(win, /run-electron-builder\.mjs --win dir --x64/);
    assert.match(win, /run-packaged-smoke\.mjs/);
  });
}

function writePlatformPreload(platform: string, arch?: string) {
  const file = join(scratch, `preload-${platform}-${arch ?? 'host'}.mjs`);
  writeFileSync(file, `Object.defineProperty(process, 'platform', { value: ${JSON.stringify(platform)} });\n${arch ? `Object.defineProperty(process, 'arch', { value: ${JSON.stringify(arch)} });\n` : ''}`);
  return file;
}

function cleanEnv() {
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !k.startsWith('SOLOMON_') && k !== 'PLAYWRIGHT_BROWSERS_PATH') env[k] = v;
  return env;
}

/** A throwaway repo-shaped root: package.json (the real build config) + a build stamp. */
function fixtureRoot(name: string) {
  const root = join(scratch, `root-${name}`);
  mkdirSync(join(root, 'desktop'), { recursive: true });
  mkdirSync(join(root, 'node_modules', 'electron-builder'), { recursive: true });
  writeFileSync(join(root, 'node_modules', 'electron-builder', 'cli.js'), '');
  writeFileSync(join(root, 'package.json'), readFileSync(join(repoRoot, 'package.json')));
  writeFileSync(join(root, 'solomon-build.json'), JSON.stringify({ buildId: 'fixture', builtAt: '2026-01-01T00:00:00Z' }));
  return root;
}

main()
  .catch((error) => {
    results.push({ id: 'IPC-CRASH', pass: false, detail: String(error?.stack ?? error) });
    console.log(`  FAIL IPC-CRASH ${error?.stack ?? error}`);
  })
  .finally(() => {
    rmSync(scratch, { recursive: true, force: true });
    const failed = results.filter((r) => !r.pass);
    console.log(`\nINSTALL-PACKAGING-CI: ${results.length - failed.length}/${results.length} passed`);
    process.exit(failed.length === 0 ? 0 : 1);
  });
