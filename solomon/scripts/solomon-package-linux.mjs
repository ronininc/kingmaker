// `npm run package:linux` — the private Linux x64 package (AppImage + deb), in the same order as package:mac.
//
// The Mac packager (scripts/solomon-package-mac.mjs) is the reference: clean compile → package:prep →
// optional native runtimes (bundled only when staged, each omission disclosed) → foundation capability
// manifest → electron-builder → a disclosure file next to the artifacts. This does the same for Linux and
// adds the headless-server pieces (resources/linux: solomon-server, the systemd units, install-server.sh).
//
// Optional runtimes on Linux:
//   voice-runtime        whisper.cpp (Vulkan + CPU backends) + the pinned STT/VAD models
//                        (scripts/solomon-build-voice-runtime-linux.mjs). The wake spotter, Kokoro TTS bundle,
//                        FluidAudio/Parakeet and the ANE voice are macOS builds and are not part of it.
//   playwright-browsers  the governed browser runtime (chromium headless shell), when one is installed here.
//   guardrails-runtime   NOT built on Linux: its PyInstaller recipe is macOS-only today (disclosed).
//   agent/knowledge      NOT built on Linux: solomon:bootstrap-northstar-tools is macOS-only (disclosed).
// A missing one is a WARN and is listed in desktop/dist/LINUX_BUILD_DISCLOSURE.txt; under
// SOLOMON_REQUIRE_FULL_RUNTIME=1 a missing *buildable* runtime fails the package instead.
//
//   node scripts/solomon-package-linux.mjs            package (AppImage + deb + linux-unpacked)
//   node scripts/solomon-package-linux.mjs --dry-run  print the plan + disclosure, change nothing
//   SOLOMON_LINUX_TARGET="dir"                        unpacked app only (fast proof builds)

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { resolveSolomonDevAssetRoot } from './lib/solomon-dev-assets.mjs';
import { describeSpawnFailure, spawnNpmSync } from './lib/npm-command.mjs';
import { freeGbAt, stageOptionalMacRuntimes } from './solomon-package-mac.mjs';

const defaultRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/** Where an installed Solomon keeps its managed browser runtime on Linux (Electron userData = ~/.config/solomon-desktop). */
export function linuxBrowserRuntimeSource(env = process.env, homedir = os.homedir()) {
  const explicit = String(env.PLAYWRIGHT_BROWSERS_PATH ?? '').trim();
  if (explicit) return explicit;
  const config = String(env.XDG_CONFIG_HOME ?? '').trim() || path.join(homedir, '.config');
  const managed = path.join(config, 'solomon-desktop', 'runtimes', 'playwright-browsers');
  const playwrightCache = path.join(String(env.XDG_CACHE_HOME ?? '').trim() || path.join(homedir, '.cache'), 'ms-playwright');
  return fs.existsSync(managed) ? managed : playwrightCache;
}

/** The optional runtimes and whether their inputs are present (the build scripts stay the authority). */
export function optionalLinuxRuntimePlan({ rootDir = defaultRoot, env = process.env, exists = fs.existsSync, listDir = (dir) => fs.readdirSync(dir), homedir = os.homedir(), upstreamRoot, modelRoot } = {}) {
  const up = upstreamRoot ?? resolveSolomonDevAssetRoot(rootDir, '.solomon-upstreams', 'SOLOMON_UPSTREAM_ROOT');
  const models = modelRoot ?? resolveSolomonDevAssetRoot(rootDir, '.solomon-models', 'SOLOMON_MODEL_ROOT');
  const whisperRoot = String(env.SOLOMON_WHISPERCPP_ROOT ?? '').trim() || path.join(up, 'whisper.cpp');
  const whisperSource = exists(path.join(whisperRoot, 'CMakeLists.txt'));
  const sttModel = exists(path.join(models, 'whisper-cpp', 'ggml-base.bin')) || exists(path.join(models, 'whisper-cpp', 'ggml-tiny.en.bin'));
  const vadModel = exists(path.join(models, 'whisper-cpp', 'ggml-silero-v5.1.2.bin'));
  const browserSource = linuxBrowserRuntimeSource(env, homedir);
  let browserHasShell = false;
  try { browserHasShell = exists(browserSource) && listDir(browserSource).some((name) => name.startsWith('chromium_headless_shell-')); } catch { browserHasShell = false; }
  return [
    {
      id: 'voice-runtime',
      label: 'voice runtime (whisper.cpp STT with Vulkan + CPU backends, Silero VAD)',
      script: 'scripts/solomon-build-voice-runtime-linux.mjs',
      outputs: ['desktop/build/voice-runtime'],
      inputsPresent: whisperSource && sttModel && vadModel,
      missingReason: !whisperSource ? `the pinned whisper.cpp source is not at ${whisperRoot}` : 'the whisper STT or Silero VAD model is not provisioned',
      howToGet: 'node scripts/solomon-build-voice-runtime-linux.mjs --fetch (clones the pinned whisper.cpp, fetches the pinned models, builds)',
      buildable: true,
    },
    {
      id: 'playwright-browsers',
      label: 'governed browser runtime (Playwright headless shell)',
      script: 'scripts/solomon-stage-browser-runtime.mjs',
      outputs: ['desktop/build/playwright-browsers'],
      inputsPresent: browserHasShell,
      missingReason: `no chromium_headless_shell-* in ${browserSource}`,
      howToGet: 'npx --prefix server playwright install chromium-headless-shell (or set PLAYWRIGHT_BROWSERS_PATH)',
      env: { PLAYWRIGHT_BROWSERS_PATH: browserSource },
      buildable: true,
    },
    {
      id: 'guardrails-runtime',
      label: 'NeMo Guardrails runtime + policies',
      script: null,
      outputs: ['desktop/build/guardrails-runtime', 'desktop/build/guardrails-config'],
      inputsPresent: false,
      missingReason: 'its PyInstaller build (scripts/solomon-build-guardrails-runtime.mjs) is macOS-only; the semantic shadow sidecar reports itself unavailable',
      howToGet: 'port scripts/solomon-build-guardrails-runtime.mjs to Linux (not done)',
      buildable: false,
    },
    {
      id: 'agent-runtime',
      label: 'Goose agent runtime + knowledge runtime',
      script: null,
      outputs: ['desktop/build/agent-runtime', 'desktop/build/knowledge-runtime'],
      inputsPresent: false,
      missingReason: 'solomon:bootstrap-northstar-tools pins macOS (aarch64-apple-darwin) builds; those lanes report themselves unavailable',
      howToGet: 'add a Linux profile to scripts/solomon-bootstrap-northstar-tools.mjs (not done)',
      buildable: false,
    },
  ];
}

/** Text of desktop/dist/LINUX_BUILD_DISCLOSURE.txt. Pure. */
export function buildLinuxDisclosure({ generatedAt = new Date().toISOString(), arch = 'x64', targets = [], omitted = [], included = [], pending = false }) {
  const lines = [
    'Solomon Linux build disclosure',
    `generatedAt=${generatedAt}`,
    `arch=${arch}`,
    `targets=${targets.join(',')}`,
    'signingState=UNSIGNED (Linux packages are not code-signed; the runtime bundle carries its own update manifest)',
    '',
  ];
  if (pending) lines.push('packagingState=IN_PROGRESS (rewritten when packaging finishes)', '');
  lines.push(`includedOptionalRuntimes=${included.join(',') || 'none'}`);
  lines.push(`omittedOptionalRuntimes=${omitted.map((entry) => entry.id).join(',') || 'none'}`);
  for (const entry of omitted) lines.push(`  - ${entry.id}: NOT BUNDLED — ${entry.reason}. To include it: ${entry.howToGet}.`);
  if (omitted.length) lines.push('The app installs and runs without these; the features that need them report themselves unavailable instead of pretending to work.');
  lines.push(
    '',
    'WHAT TO INSTALL',
    '  Debian/Ubuntu:  sudo apt install ./desktop/dist/solomon-desktop_<version>_amd64.deb   (installs to /opt/Solomon)',
    '  Other distros:  the AppImage (needs FUSE 2: libfuse2t64 on Ubuntu 24.04), or --appimage-extract-and-run',
    '',
    'HEADLESS SERVER (no window, systemd, start at boot)',
    '  sudo /opt/Solomon/resources/linux/install-server.sh --profile strix-halo-64gb --ollama-dropin',
    '  then: systemctl status solomon; journalctl -u solomon -f; curl http://127.0.0.1:3001/api/health',
    '  See docs/LINUX_HEADLESS_SERVER.md.',
    '',
  );
  return lines.join('\n');
}

export const LINUX_PACKAGE_DISK_GB = Object.freeze({ base: 3, AppImage: 1.5, deb: 1 });

export function linuxPackageDiskProblem({ targets, env = process.env, distDir, freeGb = freeGbAt }) {
  const raw = String(env.SOLOMON_MIN_FREE_GB ?? '').trim();
  const need = raw ? Number(raw) : targets.reduce((sum, t) => sum + (LINUX_PACKAGE_DISK_GB[t] ?? 0), LINUX_PACKAGE_DISK_GB.base);
  if (!Number.isFinite(need) || need <= 0) return null;
  const free = freeGb(distDir);
  if (free === null || free >= need) return null;
  return `only ${free.toFixed(1)} GB free on the disk holding ${distDir}; packaging ${targets.join('+')} needs about ${need} GB (set SOLOMON_MIN_FREE_GB to override)`;
}

export function main({ argv = process.argv.slice(2), env = process.env, rootDir = defaultRoot, platform = process.platform, arch = process.arch, freeGb = freeGbAt } = {}) {
  const dryRun = argv.includes('--dry-run');
  const distDir = path.join(rootDir, 'desktop', 'dist');
  const disclosurePath = path.join(distDir, 'LINUX_BUILD_DISCLOSURE.txt');
  if (platform !== 'linux') {
    console.error('LINUX_BUILD_REQUIRES_LINUX');
    console.error(`The Linux package carries the build host's native addons (duckdb, lancedb, sharp), so it is built on Linux (this host is ${platform}). Use a Linux machine, VM or container.`);
    return 1;
  }
  const linuxArch = String(env.SOLOMON_LINUX_ARCH ?? '').trim() || arch;
  const targets = (env.SOLOMON_LINUX_TARGET || 'AppImage deb').trim().split(/\s+/).filter(Boolean);
  const strict = ['1', 'true', 'yes'].includes(String(env.SOLOMON_REQUIRE_FULL_RUNTIME ?? '').trim().toLowerCase());
  const plan = optionalLinuxRuntimePlan({ rootDir, env });
  const diskProblem = linuxPackageDiskProblem({ targets, env, distDir, freeGb });

  if (dryRun) {
    console.log(`[package:linux] DRY RUN — arch=${linuxArch} targets=${targets.join(',')}${strict ? ' requireFullRuntime' : ''}`);
    console.log('[package:linux] plan: package:prep -> optional runtimes -> foundation manifest -> electron-builder (dir + targets) -> manifests -> disclosure');
    const included = [];
    const omitted = [];
    let failure = diskProblem;
    for (const runtime of plan) {
      if (runtime.inputsPresent) { included.push(runtime.id); console.log(`OK   [package:linux] ${runtime.id}: inputs present (${runtime.script} will build it)`); continue; }
      if (strict && runtime.buildable) failure ??= `${runtime.id} is required but ${runtime.missingReason}. ${runtime.howToGet}.`;
      omitted.push({ id: runtime.id, reason: runtime.missingReason, howToGet: runtime.howToGet });
      console.warn(`WARN [package:linux] ${runtime.id}: ${runtime.missingReason} — would be built without it.`);
    }
    console.log('--- LINUX_BUILD_DISCLOSURE.txt (planned) ---');
    console.log(buildLinuxDisclosure({ arch: linuxArch, targets, omitted, included }));
    if (failure) { console.error(`FAIL_CLOSED: ${failure}`); return 1; }
    return 0;
  }
  if (diskProblem) { console.error(`FAIL_CLOSED: ${diskProblem}`); return 1; }

  let included = [];
  let omitted = [];
  const writeDisclosure = (pending) => {
    fs.mkdirSync(distDir, { recursive: true });
    fs.writeFileSync(disclosurePath, buildLinuxDisclosure({ arch: linuxArch, targets, omitted, included, pending }), 'utf8');
  };
  writeDisclosure(true);
  const childEnv = { ...env, SOLOMON_RELEASE_SIGNING: env.SOLOMON_RELEASE_SIGNING || 'local-unsigned' };
  const runScript = (script, scriptEnv = childEnv) => {
    const runtime = plan.find((entry) => entry.script === script);
    return spawnSync(process.execPath, [path.join(rootDir, script)], { cwd: rootDir, stdio: 'inherit', env: { ...scriptEnv, ...(runtime?.env ?? {}) } });
  };

  if (env.SOLOMON_SKIP_PACKAGE_PREP !== 'true') {
    // Clean compile, exactly as package:mac does (a stale .tsbuildinfo drops newly merged server files).
    spawnSync('find', ['server', 'app', 'desktop', '-name', '*.tsbuildinfo', '-delete'], { cwd: rootDir, stdio: 'ignore', shell: false });
    const build = spawnNpmSync(['run', 'package:prep'], { cwd: rootDir, stdio: 'inherit', env: childEnv });
    const buildFailure = describeSpawnFailure(build, 'npm run package:prep');
    if (buildFailure) { console.error(`[package:linux] ${buildFailure}`); return typeof build.status === 'number' && build.status !== 0 ? build.status : 1; }

    const buildable = plan.filter((runtime) => runtime.buildable);
    const relabel = (line) => String(line).replaceAll('[package:mac]', '[package:linux]').replaceAll('MAC_BUILD_DISCLOSURE', 'LINUX_BUILD_DISCLOSURE');
    const staged = stageOptionalMacRuntimes({ rootDir, env: childEnv, plan: buildable, strict, runScript, info: (line) => console.log(relabel(line)), warn: (line) => console.warn(relabel(line)) });
    included = staged.included.filter((id) => {
      // A build script that exits 0 without producing its output (e.g. a SKIP) is an omission, not an inclusion.
      const runtime = buildable.find((entry) => entry.id === id);
      const present = runtime.outputs.every((output) => fs.existsSync(path.join(rootDir, output)));
      if (!present) omitted.push({ id, reason: `${runtime.script} finished without producing ${runtime.outputs.join(', ')}`, howToGet: runtime.howToGet });
      return present;
    });
    omitted = [...staged.omitted, ...omitted];
    if (!staged.ok) { writeDisclosure(true); console.error(`FAIL_CLOSED: ${staged.failure}`); return 1; }
  } else {
    for (const runtime of plan.filter((entry) => entry.buildable)) {
      if (runtime.outputs.every((output) => fs.existsSync(path.join(rootDir, output)))) included.push(runtime.id);
      else omitted.push({ id: runtime.id, reason: 'not staged (SOLOMON_SKIP_PACKAGE_PREP=true)', howToGet: runtime.howToGet });
    }
  }
  for (const runtime of plan.filter((entry) => !entry.buildable)) {
    for (const output of runtime.outputs) fs.rmSync(path.join(rootDir, output), { recursive: true, force: true });
    omitted.push({ id: runtime.id, reason: runtime.missingReason, howToGet: runtime.howToGet });
  }
  writeDisclosure(true);

  const capabilities = runScript('scripts/solomon-foundation-capability-manifest.mjs');
  const capabilityFailure = describeSpawnFailure(capabilities, 'foundation capability manifest');
  if (capabilityFailure) { console.error(`[package:linux] ${capabilityFailure}`); return 1; }

  // electron-builder always produces linux-unpacked; "dir" alone skips the AppImage/deb.
  const builderTargets = targets.filter((t) => t !== 'dir');
  const packaged = spawnSync(process.execPath, [path.join(rootDir, 'desktop', 'run-electron-builder.mjs'), '--linux', ...(builderTargets.length ? builderTargets : ['dir']), `--${linuxArch}`], { cwd: rootDir, stdio: 'inherit', env: childEnv });
  // The builder cleans desktop/dist first; restore the disclosure afterwards so it ships next to the artifacts.
  writeDisclosure(false);
  const packagedFailure = describeSpawnFailure(packaged, 'desktop/run-electron-builder.mjs');
  if (packagedFailure) { console.error(`[package:linux] ${packagedFailure}`); return typeof packaged.status === 'number' && packaged.status !== 0 ? packaged.status : 1; }

  const version = JSON.parse(fs.readFileSync(path.join(rootDir, 'package.json'), 'utf8')).version;
  const debArch = linuxArch === 'x64' ? 'amd64' : linuxArch;
  const expected = {
    AppImage: path.join(distDir, `Solomon-${version}${linuxArch === 'x64' ? '' : `-${linuxArch}`}.AppImage`),
    deb: path.join(distDir, `solomon-desktop_${version}_${debArch}.deb`),
  };
  const missing = builderTargets.filter((t) => expected[t] && !fs.existsSync(expected[t]));
  if (missing.length) { console.error(`[package:linux] electron-builder finished without ${missing.map((t) => expected[t]).join(', ')}`); return 1; }
  const unpacked = path.join(distDir, linuxArch === 'x64' ? 'linux-unpacked' : `linux-${linuxArch}-unpacked`);
  const launcher = path.join(unpacked, 'resources', 'linux', 'solomon-server');
  if (!fs.existsSync(launcher)) { console.error(`[package:linux] the package has no headless launcher at ${launcher}`); return 1; }
  if (omitted.length) console.warn(`WARN [package:linux] packaged WITHOUT: ${omitted.map((entry) => entry.id).join(', ')} (see ${path.relative(rootDir, disclosurePath)})`);
  for (const t of builderTargets) if (expected[t]) console.log(`[package:linux] ${t}: ${path.relative(rootDir, expected[t])} (${(fs.statSync(expected[t]).size / 1024 ** 2).toFixed(0)} MiB)`);
  return 0;
}

function invokedDirectly() {
  if (!process.argv[1]) return false;
  try { return fs.realpathSync(fileURLToPath(import.meta.url)) === fs.realpathSync(path.resolve(process.argv[1])); } catch { return false; }
}

if (invokedDirectly()) process.exit(main());
