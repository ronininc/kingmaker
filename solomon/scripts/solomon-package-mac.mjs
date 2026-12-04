// `npm run package:mac` — the private macOS package (Solomon.app + dmg + zip).
//
// A fresh Mac has none of the developer-provisioned native runtimes: the wake-word
// voice runtime needs .solomon-upstreams/venv-wake, the NeMo guardrails runtime
// needs .solomon-upstreams/venv-nemo (pyinstaller), and the browser runtime needs a
// managed Playwright headless shell that only an installed Solomon has downloaded.
// run-electron-builder already bundles each of them only if staged, so they are
// OPTIONAL here: a missing one prints a WARN, is left out of the package, and is
// listed in desktop/dist/MAC_BUILD_DISCLOSURE.txt. They are REQUIRED (fail closed)
// only under SOLOMON_RELEASE_SIGNING=required or SOLOMON_REQUIRE_FULL_RUNTIME=1.
//
//   node scripts/solomon-package-mac.mjs            package
//   node scripts/solomon-package-mac.mjs --dry-run  print the plan + disclosure, change nothing

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { resolveSolomonDevAssetRoot } from './lib/solomon-dev-assets.mjs';
import { describeSpawnFailure, spawnNpmSync } from './lib/npm-command.mjs';
import { MAC_PACKAGING_PROOF_REL, findBuiltMacApp, writeMacPackagingProof } from './solomon-mac-packaging-proof.mjs';
import { resolveLocalSigning } from './solomon-mac-signing.mjs';

const defaultRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export function macPackagingFlags(env = process.env) {
  const releaseSigningMode = String(env.SOLOMON_RELEASE_SIGNING ?? 'local-unsigned').trim().toLowerCase();
  const releaseSigningRequired = releaseSigningMode === 'required';
  const requireFullRuntime = ['1', 'true', 'yes'].includes(String(env.SOLOMON_REQUIRE_FULL_RUNTIME ?? '').trim().toLowerCase());
  return {
    releaseSigningMode,
    releaseSigningRequired,
    requireFullRuntime,
    strictRuntimes: releaseSigningRequired || requireFullRuntime,
  };
}

/** Where the managed Playwright browser runtime is read from (same rule as solomon-stage-browser-runtime.mjs). */
export function browserRuntimeSource(env = process.env, homedir = os.homedir()) {
  return String(env.PLAYWRIGHT_BROWSERS_PATH ?? '').trim()
    || path.join(homedir, 'Library', 'Application Support', 'solomon-desktop', 'runtimes', 'playwright-browsers');
}

/**
 * The optional native runtimes and whether their build inputs are present. The
 * build scripts stay the authority (a runtime whose inputs look present can still
 * fail and is then omitted); this preflight only skips a step that cannot succeed.
 */
export function optionalMacRuntimePlan({ rootDir = defaultRoot, env = process.env, exists = fs.existsSync, listDir = (dir) => fs.readdirSync(dir), homedir = os.homedir(), upstreamRoot } = {}) {
  const up = upstreamRoot ?? resolveSolomonDevAssetRoot(rootDir, '.solomon-upstreams', 'SOLOMON_UPSTREAM_ROOT');
  const wakePython = path.join(up, 'venv-wake', 'bin', 'python');
  const nemoPyinstaller = path.join(up, 'venv-nemo', 'bin', 'pyinstaller');
  const nemoStandalone = String(env.SOLOMON_NEMO_STANDALONE ?? '').trim() || path.join(up, '.build-cache', 'pyinstaller-nemo', 'dist', 'solomon-guardrails');
  const browserSource = browserRuntimeSource(env, homedir);
  let browserHasShell = false;
  try { browserHasShell = exists(browserSource) && listDir(browserSource).some((name) => name.startsWith('chromium_headless_shell-')); } catch { browserHasShell = false; }
  return [
    {
      id: 'voice-runtime',
      label: 'wake-word voice runtime (wake + VAD + whisper.cpp STT + Kokoro TTS)',
      script: 'scripts/solomon-build-voice-runtime.mjs',
      outputs: ['desktop/build/voice-runtime'],
      inputsPresent: exists(wakePython),
      missingReason: `wake venv absent (${wakePython})`,
      howToGet: 'npm run provision (or create .solomon-upstreams/venv-wake and run npm run solomon:build-voice-runtime)',
    },
    {
      id: 'guardrails-runtime',
      label: 'NeMo Guardrails runtime + policies',
      script: 'scripts/solomon-build-guardrails-runtime.mjs',
      outputs: ['desktop/build/guardrails-runtime', 'desktop/build/guardrails-config'],
      inputsPresent: exists(nemoStandalone) || exists(nemoPyinstaller),
      missingReason: `pinned NeMo build environment absent (${nemoPyinstaller})`,
      howToGet: 'create the pinned .solomon-upstreams/venv-nemo build environment, then re-run npm run package:mac',
    },
    {
      id: 'playwright-browsers',
      label: 'governed browser runtime (Playwright headless shell)',
      script: 'scripts/solomon-stage-browser-runtime.mjs',
      outputs: ['desktop/build/playwright-browsers'],
      inputsPresent: browserHasShell,
      missingReason: `managed Playwright headless shell absent (${browserSource})`,
      howToGet: 'run Solomon once so it provisions its browser runtime, or set PLAYWRIGHT_BROWSERS_PATH to a directory with chromium_headless_shell-*',
    },
  ];
}

/** Text of desktop/dist/MAC_BUILD_DISCLOSURE.txt. Pure. */
export function buildMacDisclosure({ generatedAt = new Date().toISOString(), releaseSigningRequired, localSigningIdentity = '', localSigningName = '', arch = process.arch, omitted = [], included = [], pending = false }) {
  const unpackedDir = arch === 'x64' ? 'mac' : `mac-${arch}`;
  const signingState = releaseSigningRequired
    ? 'SIGNING_AND_NOTARIZATION_REQUIRED'
    : localSigningIdentity ? 'SELF_SIGNED_NOT_NOTARIZED' : 'AD_HOC_SIGNED_NOT_NOTARIZED';
  const lines = [
    'Solomon macOS build disclosure',
    `generatedAt=${generatedAt}`,
    `signingState=${signingState}`,
    releaseSigningRequired
      ? 'Electron Builder must sign and notarize; packaging fails closed if the platform cannot do both.'
      : localSigningIdentity
        ? `This private artifact is signed with the local self-signed identity "${localSigningName || localSigningIdentity}"${localSigningName && localSigningName !== localSigningIdentity ? ` (${localSigningIdentity})` : ''}; its designated requirement is certificate-based, so macOS permission grants persist across rebuilds. It is not notarized and is not a public-distribution build.`
        : 'This private artifact uses the free local ad-hoc signature (no "Solomon Local" code-signing identity was found). It is not notarized and is not a public-distribution build.',
    'Do not claim Mac notarization unless the artifact log proves signing and notarization succeeded.',
    '',
  ];
  if (pending) {
    lines.push('packagingState=IN_PROGRESS (rewritten when packaging finishes)', '');
  }
  lines.push(`includedOptionalRuntimes=${included.join(',') || 'none'}`);
  lines.push(`omittedOptionalRuntimes=${omitted.map((entry) => entry.id).join(',') || 'none'}`);
  for (const entry of omitted) {
    lines.push(`  - ${entry.id}: NOT BUNDLED — ${entry.reason}. To include it: ${entry.howToGet}.`);
  }
  if (omitted.length > 0) {
    lines.push('The app installs and runs without these; the features that need them report themselves unavailable instead of pretending to work.');
  }
  lines.push(
    '',
    'WHAT TO INSTALL',
    `  The signed app is desktop/dist/${unpackedDir}/Solomon.app. The .dmg and .zip next to it are created FROM that signed app, so they carry the same signature and entitlements.`,
    `  Install on this Mac:  ditto "desktop/dist/${unpackedDir}/Solomon.app" /Applications/Solomon.app   (or open the .dmg and drag Solomon to Applications)`,
    '',
    'GATEKEEPER / QUARANTINE (this build is not notarized)',
    '  On the Mac that built it, the app opens normally (no quarantine attribute is set on locally built files).',
    '  If you copy it to ANOTHER Mac (AirDrop, download, USB), macOS quarantines it and may say "Solomon is damaged" or "cannot be opened because Apple cannot check it for malicious software". Either:',
    '    1. Try to open Solomon once, then System Settings > Privacy & Security > "Open Anyway" (for "Solomon"), and confirm; or',
    '    2. In Terminal:  xattr -dr com.apple.quarantine /Applications/Solomon.app',
    '  Only do this for a build you made yourself or received from someone you trust. Microphone/camera permission is remembered per signing identity; an ad-hoc signature changes on every rebuild, so macOS may ask again after each rebuild (package:mac signs with the stable "Solomon Local" identity automatically whenever it is in the keychain; create it once with: npm run solomon:mac-selfsigned-identity).',
    '',
  );
  return lines.join('\n');
}

// ── Disk preflight (D6). Measured on an 8 GB M3 (2026-09): the unpacked Solomon.app alone is ~0.8 GB, and the
//    default dmg + zip release pair adds ~7 GB more (each is a full compressed copy of the app plus builder
//    scratch). package:prep rebuilds server/app/desktop staging first (~1.5 GB). The need is checked BEFORE anything
//    is built, on the disk holding desktop/dist; SOLOMON_MIN_FREE_GB=<GB> overrides it (0 disables), exactly as it
//    does for install.sh / npm run setup.
export const MAC_PACKAGE_DISK_GB = Object.freeze({ base: 3, dmg: 4, zip: 4 });

/** GB free on the filesystem holding `dir` (walks up to an existing parent), or null when unknown. */
export function freeGbAt(dir) {
  let probe = path.resolve(dir);
  while (!fs.existsSync(probe) && path.dirname(probe) !== probe) probe = path.dirname(probe);
  try { const s = fs.statfsSync(probe); return (Number(s.bavail) * Number(s.bsize)) / (1024 ** 3); } catch { return null; }
}

/** GB `npm run package:mac` needs for these electron-builder targets ('dir' = the unpacked app only). Pure. */
export function macPackageDiskNeedGb(targets, env = process.env) {
  const raw = String(env.SOLOMON_MIN_FREE_GB ?? '').trim();
  if (raw !== '') {
    const floor = Number(raw);
    if (!/^([0-9]+(\.[0-9]*)?|\.[0-9]+)$/.test(raw) || !Number.isFinite(floor)) return { error: `SOLOMON_MIN_FREE_GB must be a number of GB (for example 20 or 2.5; 0 disables the check) — got '${raw}'.` };
    return { need: floor, why: 'the SOLOMON_MIN_FREE_GB floor' };
  }
  let need = MAC_PACKAGE_DISK_GB.base;
  const parts = ['unpacked Solomon.app + build staging'];
  for (const target of targets) {
    if (target === 'dmg' || target === 'zip') { need += MAC_PACKAGE_DISK_GB[target]; parts.push(`.${target}`); }
  }
  return { need, why: parts.join(' + ') };
}

/** null when there is room; otherwise the refusal text (names the need, the target, and the smaller `dir` build). */
export function macPackageDiskProblem({ targets, env = process.env, distDir, freeGb = freeGbAt }) {
  const sized = macPackageDiskNeedGb(targets, env);
  if (sized.error) return sized.error;
  if (!(sized.need > 0)) return null;
  const free = freeGb(distDir);
  if (free === null || free >= sized.need) return null;
  const onlyDir = targets.length === 1 && targets[0] === 'dir';
  return [
    `Only ${free.toFixed(1)} GB free on the disk holding ${distDir}; packaging targets "${targets.join(' ')}" (${sized.why}) needs about ${sized.need} GB. Nothing was built.`,
    onlyDir
      ? 'Free up space (empty the Trash, remove old desktop/dist builds), then re-run.'
      : `Free up space, or build only the app you install (no dmg/zip, ~${MAC_PACKAGE_DISK_GB.base} GB):  SOLOMON_MAC_TARGET=dir npm run package:mac`,
    'To override the check: SOLOMON_MIN_FREE_GB=<GB> npm run package:mac',
  ].join('\n');
}

function spawnFailed(result) {
  return Boolean(result?.error) || result?.status !== 0;
}

/**
 * Build/stage each optional runtime. Non-strict: a missing input or a failed build is
 * a WARN and the runtime's staging output is removed so a stale copy can never be
 * bundled. Strict: the first missing/failed runtime is a failure.
 */
export function stageOptionalMacRuntimes({ rootDir = defaultRoot, env = process.env, plan, strict, runScript, warn = (line) => console.warn(line), info = (line) => console.log(line) }) {
  const included = [];
  const omitted = [];
  for (const runtime of plan) {
    let reason = null;
    if (!runtime.inputsPresent) {
      reason = runtime.missingReason;
    } else {
      const result = runScript(runtime.script, env);
      if (spawnFailed(result)) reason = `${runtime.script} failed (${describeSpawnFailure(result, runtime.id)})`;
    }
    if (reason === null) {
      included.push(runtime.id);
      info(`[package:mac] staged ${runtime.id}`);
      continue;
    }
    if (strict) {
      return { ok: false, included, omitted, failure: `${runtime.id} is required for this build (SOLOMON_RELEASE_SIGNING=required or SOLOMON_REQUIRE_FULL_RUNTIME=1) but ${reason}. ${runtime.howToGet}.` };
    }
    for (const output of runtime.outputs) fs.rmSync(path.join(rootDir, output), { recursive: true, force: true });
    omitted.push({ id: runtime.id, reason, howToGet: runtime.howToGet });
    warn(`WARN [package:mac] ${runtime.label} not bundled: ${reason}. The package is built without it (listed in MAC_BUILD_DISCLOSURE.txt). To include it: ${runtime.howToGet}.`);
  }
  return { ok: true, included, omitted };
}

function signingSecretsPresent(env) {
  return Boolean(env.APPLE_ID && env.APPLE_APP_SPECIFIC_PASSWORD && env.APPLE_TEAM_ID && env.CSC_LINK && env.CSC_KEY_PASSWORD);
}

export function main({ argv = process.argv.slice(2), env = process.env, rootDir = defaultRoot, platform = process.platform, arch = process.arch, freeGb = freeGbAt, resolveSigning = resolveLocalSigning } = {}) {
  const dryRun = argv.includes('--dry-run');
  const distDir = path.join(rootDir, 'desktop', 'dist');
  const disclosurePath = path.join(distDir, 'MAC_BUILD_DISCLOSURE.txt');

  if (platform !== 'darwin') {
    console.error('MAC_BUILD_REQUIRES_MACOS_OR_GITHUB_ACTIONS');
    console.error(`A signed Solomon.app, .dmg, or .zip can only be produced on macOS (this host is ${platform}). Use npm run package on this host, or a macOS runner.`);
    return 1;
  }
  const flags = macPackagingFlags(env);
  if (!['local-unsigned', 'required'].includes(flags.releaseSigningMode)) {
    console.error('SOLOMON_RELEASE_SIGNING must be local-unsigned or required.');
    return 1;
  }
  const macArch = String(env.SOLOMON_MAC_ARCH ?? '').trim() || arch;
  // Private builds sign with the EXISTING stable identity "Solomon Local" (resolved to its pinned SHA-1 by
  // scripts/solomon-mac-signing.mjs; SOLOMON_SIGNING_IDENTITY overrides, "-" forces ad-hoc) so macOS keeps the
  // Accessibility / Screen Recording / Microphone / Camera grants across rebuilds. Missing → ad-hoc + LOUD warning.
  const localSigning = flags.releaseSigningRequired ? null : resolveSigning({ env });
  for (const warning of localSigning?.warnings ?? []) console.warn(warning);
  const localSigningIdentity = localSigning?.mode === 'identity' ? String(localSigning.hash) : '';
  const localSigningName = localSigning?.mode === 'identity' ? String(localSigning.name ?? '') : '';
  const plan = optionalMacRuntimePlan({ rootDir, env });
  const macTargets = (env.SOLOMON_MAC_TARGET || 'dmg zip').trim().split(/\s+/).filter(Boolean);
  const diskProblem = macPackageDiskProblem({ targets: macTargets, env, distDir, freeGb });

  if (dryRun) {
    console.log(`[package:mac] DRY RUN — arch=${macArch} targets=${macTargets.join(',')} signing=${flags.releaseSigningMode}${flags.requireFullRuntime ? ' requireFullRuntime' : ''}`);
    const sized = macPackageDiskNeedGb(macTargets, env);
    const free = freeGb(distDir);
    console.log(`[package:mac] disk: ${sized.error ? sized.error : `needs about ${sized.need} GB (${sized.why})`}; ${free === null ? 'free space unknown' : `${free.toFixed(1)} GB free`} on the disk holding ${distDir}`);
    console.log('[package:mac] plan: package:prep -> optional runtimes -> foundation manifest -> electron-builder dir -> manifests -> sign+verify -> dmg/zip from the signed app');
    const omitted = [];
    const included = [];
    let failure = null;
    if (flags.releaseSigningRequired && !signingSecretsPresent(env)) failure = 'Required macOS signing/notarization credentials are missing.';
    if (diskProblem) failure ??= diskProblem;
    for (const runtime of plan) {
      if (runtime.inputsPresent) {
        included.push(runtime.id);
        console.log(`OK   [package:mac] ${runtime.id}: inputs present (${runtime.script} will build it)`);
      } else if (flags.strictRuntimes) {
        failure ??= `${runtime.id} is required but ${runtime.missingReason}. ${runtime.howToGet}.`;
        console.error(`FAIL [package:mac] ${runtime.id}: ${runtime.missingReason} (required under SOLOMON_RELEASE_SIGNING=required / SOLOMON_REQUIRE_FULL_RUNTIME=1)`);
      } else {
        omitted.push({ id: runtime.id, reason: runtime.missingReason, howToGet: runtime.howToGet });
        console.warn(`WARN [package:mac] ${runtime.id}: ${runtime.missingReason} — would be built without it. To include it: ${runtime.howToGet}.`);
      }
    }
    console.log('--- MAC_BUILD_DISCLOSURE.txt (planned) ---');
    console.log(buildMacDisclosure({ releaseSigningRequired: flags.releaseSigningRequired, localSigningIdentity, localSigningName, arch: macArch, omitted, included }));
    if (failure) {
      console.error(`FAIL_CLOSED: ${failure}`);
      return 1;
    }
    return 0;
  }

  if (flags.releaseSigningRequired && !signingSecretsPresent(env)) {
    console.error('FAIL_CLOSED: Required macOS signing/notarization credentials are missing.');
    return 1;
  }
  // Before ANY build step (and before the disclosure is written into desktop/dist): refuse with nothing built.
  if (diskProblem) {
    console.error(`FAIL_CLOSED: ${diskProblem}`);
    return 1;
  }
  const childEnv = {
    ...env,
    // run-electron-builder signs with exactly this hash (unset → ad-hoc); a hash never makes codesign ambiguous.
    ...(localSigningIdentity ? { SOLOMON_SIGNING_IDENTITY: localSigningIdentity } : {}),
    CSC_IDENTITY_AUTO_DISCOVERY: flags.releaseSigningRequired
      ? (env.CSC_IDENTITY_AUTO_DISCOVERY ?? 'true')
      : 'false',
    SOLOMON_RELEASE_SIGNING: flags.releaseSigningMode,
    SOLOMON_MAC_SIGNING_STATE: flags.releaseSigningRequired
      ? 'SIGNING_AND_NOTARIZATION_REQUIRED'
      : localSigningIdentity ? 'SELF_SIGNED_NOT_NOTARIZED' : 'AD_HOC_SIGNED_NOT_NOTARIZED',
  };
  const runScript = (script, scriptEnv = childEnv) => spawnSync(process.execPath, [path.join(rootDir, script)], { cwd: rootDir, stdio: 'inherit', env: scriptEnv });
  let included = [];
  let omitted = [];
  const writeDisclosure = (pending) => {
    fs.mkdirSync(distDir, { recursive: true });
    fs.writeFileSync(disclosurePath, buildMacDisclosure({ releaseSigningRequired: flags.releaseSigningRequired, localSigningIdentity, localSigningName, arch: macArch, omitted, included, pending }), 'utf8');
  };
  writeDisclosure(true);

  if (env.SOLOMON_SKIP_PACKAGE_PREP !== 'true') {
    // Force a CLEAN compile before packaging. A stale incremental .tsbuildinfo can make tsc SKIP a
    // newly-added/merged source file, so it never lands in server/dist and esbuild then silently drops
    // it from the packaged bundle — a capability that works in dev fail-closes in the package (this is
    // exactly how render-mesh-local vanished, 2026-08-19). Deleting the build cache guarantees a full
    // emit. The reality gate (npm run solomon:reality-gate) also DETECTS this class after the fact.
    spawnSync('find', ['server', 'app', 'desktop', '-name', '*.tsbuildinfo', '-delete'], { cwd: rootDir, stdio: 'ignore', shell: false });

    const build = spawnNpmSync(['run', 'package:prep'], { cwd: rootDir, stdio: 'inherit', env: childEnv });
    const buildFailure = describeSpawnFailure(build, 'npm run package:prep');
    if (buildFailure) {
      console.error(`[package:mac] ${buildFailure}`);
      return typeof build.status === 'number' && build.status !== 0 ? build.status : 1;
    }

    // Rebuild optional/native resources from the canonical dev asset cache on
    // every package. Never reuse an unexplained stale staging directory: a runtime
    // that cannot be rebuilt here has its staging output removed, not bundled stale.
    const staged = stageOptionalMacRuntimes({ rootDir, env: childEnv, plan, strict: flags.strictRuntimes, runScript });
    included = staged.included;
    omitted = staged.omitted;
    writeDisclosure(true);
    if (!staged.ok) {
      console.error(`FAIL_CLOSED: ${staged.failure}`);
      return 1;
    }
  } else {
    // Prep skipped: whatever is already staged is what run-electron-builder bundles.
    for (const runtime of plan) {
      if (fs.existsSync(path.join(rootDir, runtime.outputs[0]))) included.push(runtime.id);
      else omitted.push({ id: runtime.id, reason: 'not staged (SOLOMON_SKIP_PACKAGE_PREP=true)', howToGet: runtime.howToGet });
    }
  }

  const capabilities = runScript('scripts/solomon-foundation-capability-manifest.mjs');
  const capabilityFailure = describeSpawnFailure(capabilities, 'foundation capability manifest');
  if (capabilityFailure) {
    console.error(`[package:mac] ${capabilityFailure}`);
    return 1;
  }

  // Release builds produce dmg+zip (the default). A proof/dev build can request the unpacked
  // app only (SOLOMON_MAC_TARGET="dir") — it produces the same signed Solomon.app the runtime
  // proofs launch, without the ~8 GB of zip+dmg release artifacts, so the packaged proof cluster
  // fits on a constrained disk. The arch is explicit so the output directory is predictable
  // (arm64 → desktop/dist/mac-arm64, x64 → desktop/dist/mac).
  const packaged = spawnSync(process.execPath, [path.join(rootDir, 'desktop', 'run-electron-builder.mjs'), '--mac', ...macTargets, `--${macArch}`], {
    cwd: rootDir,
    stdio: 'inherit',
    env: childEnv,
  });
  // The builder deliberately cleans desktop/dist before packaging; restore the
  // adjacent truth disclosure after that cleanup so release artifacts never lose it.
  writeDisclosure(false);
  const packagedFailure = describeSpawnFailure(packaged, 'desktop/run-electron-builder.mjs');
  if (packagedFailure) {
    console.error(`[package:mac] ${packagedFailure}`);
    return typeof packaged.status === 'number' && packaged.status !== 0 ? packaged.status : 1;
  }
  if (omitted.length > 0) {
    console.warn(`WARN [package:mac] packaged WITHOUT: ${omitted.map((entry) => entry.id).join(', ')} (see ${path.relative(rootDir, disclosurePath)})`);
  }
  // The packaging proof MIC-24..26 read, taken from the app just built and signed (D15). A proof that cannot be
  // read is reported, not faked, and does not fail a package that built.
  const proof = writeMacPackagingProof({ appPath: findBuiltMacApp({ rootDir, arch: macArch }), outDir: path.join(rootDir, MAC_PACKAGING_PROOF_REL) });
  if (proof.ok) console.log(`[package:mac] packaging proof written to ${MAC_PACKAGING_PROOF_REL} from ${proof.proof.app}`);
  else console.warn(`WARN [package:mac] packaging proof NOT written: ${proof.reason}. Re-run after fixing it: npm run solomon:mac-packaging-proof`);
  return 0;
}

function invokedDirectly() {
  if (!process.argv[1]) return false;
  try {
    return fs.realpathSync(fileURLToPath(import.meta.url)) === fs.realpathSync(path.resolve(process.argv[1]));
  } catch {
    return false;
  }
}

if (invokedDirectly()) {
  process.exit(main());
}
