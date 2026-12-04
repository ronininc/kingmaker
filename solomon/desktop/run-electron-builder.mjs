import { createHash } from 'node:crypto';
import { spawnSync as nodeSpawnSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolveLocalSigning, verifySignedApp as defaultVerifySignedApp, formatVerify } from '../scripts/solomon-mac-signing.mjs';
import { verifyVoiceRuntimeChecksums } from '../scripts/lib/voice-runtime-checksums.mjs';

const defaultRootDir = join(fileURLToPath(new URL('.', import.meta.url)), '..');

// FREE self-signed local signing. When SOLOMON_SIGNING_IDENTITY names a self-signed code-signing
// certificate in the login keychain (created for free in Keychain Access — no Apple Developer
// account, no $99), the private Mac bundle is signed with that STABLE identity instead of an ad-hoc
// signature. macOS TCC persists the microphone/camera grant against a stable signature — exactly what
// ad-hoc (`--sign -`) lacks — so voice stops dropping between launches. `npm run package:mac`
// (scripts/solomon-package-mac.mjs) resolves the EXISTING "Solomon Local" identity to its pinned SHA-1
// (scripts/solomon-mac-signing.mjs) and passes it here. Called directly, this wrapper resolves the same way
// (resolveLocalSigning: SOLOMON_SIGNING_IDENTITY, else "Solomon Local"); ad-hoc only when that identity is
// missing or "-" is requested explicitly, always with a loud warning. Notarization
// still needs a paid account, but it is NOT required for local use.

const HOST_PLATFORM_FOR_TARGET = { mac: 'darwin', win: 'win32', linux: 'linux' };
const RUNNER_NAME_FOR_TARGET = { mac: 'macOS', win: 'Windows', linux: 'Linux' };
const MAC_TARGET_NAMES = new Set(['dir', 'dmg', 'zip']);
const ARCH_FLAGS = ['--x64', '--arm64', '--universal', '--ia32', '--armv7l'];

/** Parse the wrapper's argv/env into the packaging request. Pure. */
export function parseBuilderRequest(argv, env = process.env, hostPlatform = process.platform, hostArch = process.arch) {
  const editionIndex = argv.findIndex((arg) => arg === '--edition');
  const requestedEdition = ((editionIndex >= 0 ? argv[editionIndex + 1] : env.SOLOMON_RUNTIME_EDITION) ?? '').trim().toUpperCase();
  const runtimeEdition = requestedEdition === 'FABRICATION_ONLY' || requestedEdition === 'FABRICATION'
    ? 'FABRICATION_ONLY'
    : 'PAID_CORE';
  const builderArgs = argv.filter((arg, index, all) => !(arg === '--edition' || all[index - 1] === '--edition'));
  const releaseSigningMode = String(env.SOLOMON_RELEASE_SIGNING ?? 'local-unsigned').trim().toLowerCase();
  const targetPlatform = builderArgs.includes('--mac') ? 'mac'
    : builderArgs.includes('--win') ? 'win'
    : builderArgs.includes('--linux') ? 'linux'
    : (hostPlatform === 'darwin' ? 'mac' : hostPlatform === 'linux' ? 'linux' : 'win');
  // electron-builder builds for the HOST arch unless told otherwise, and names the mac
  // output dir by arch (arm64 → mac-arm64, x64 → mac, universal → mac-universal). Resolve
  // the arch actually requested so every later step points at the directory it produced.
  const explicitArch = ARCH_FLAGS.find((flag) => builderArgs.includes(flag));
  const arch = explicitArch ? explicitArch.slice(2) : hostArch;
  return {
    runtimeEdition,
    builderArgs,
    releaseSigningMode,
    releaseSigningRequired: releaseSigningMode === 'required',
    targetPlatform,
    arch,
    explicitArch: Boolean(explicitArch),
    localSigningIdentity: String(env.SOLOMON_SIGNING_IDENTITY ?? '').trim(),
  };
}

/** electron-builder's unpacked output dir name (getArchSuffix: x64 is the unsuffixed default). */
export function unpackedDirFor(targetPlatform, arch) {
  const suffix = !arch || arch === 'x64' ? '' : `-${arch}`;
  if (targetPlatform === 'mac') return `mac${suffix}`;
  return `${targetPlatform}${suffix}-unpacked`;
}

/**
 * Cross-OS packaging guard. build-desktop-assets copies the HOST's native addons
 * (duckdb, lancedb, sharp) into the runtime that ships in the package, so a Windows
 * installer built on a Mac carries darwin-arm64 binaries and cannot start. Returns an
 * error message, or null when the build may proceed.
 */
export function crossBuildRefusal(targetPlatform, hostPlatform, env = process.env) {
  const required = HOST_PLATFORM_FOR_TARGET[targetPlatform];
  if (!required || required === hostPlatform) return null;
  if (String(env.SOLOMON_ALLOW_CROSS_BUILD ?? '').trim() === '1') return null;
  const runner = RUNNER_NAME_FOR_TARGET[targetPlatform];
  return [
    `CROSS_BUILD_REFUSED: build ${runner} packages on a ${runner} runner (this host is ${hostPlatform}).`,
    `desktop/build/runtime carries this host's native addons (@duckdb/node-bindings, @lancedb/lancedb, sharp), so a ${runner} package built here would ship ${hostPlatform} binaries that cannot load on ${runner}.`,
    'Set SOLOMON_ALLOW_CROSS_BUILD=1 only if you have staged the target platform\'s native addons yourself.',
  ].join('\n');
}

/** The electron-builder config the wrapper writes. Pure apart from existsSync. */
export function buildElectronBuilderConfig({ packageJson, request, rootDir, env = process.env, hostPlatform = process.platform, exists = existsSync }) {
  const { runtimeEdition, releaseSigningRequired } = request;
  return {
    ...packageJson.build,
    appId: runtimeEdition === 'FABRICATION_ONLY' ? 'com.ronin.solomon.fabrication' : packageJson.build.appId,
    // package.json names a GitHub repository (deb metadata needs homepage). Without an explicit
    // publish config electron-builder would infer a GitHub provider from it and write
    // app-update.yml into the app; Solomon ships its own signed runtime-update manifest instead.
    publish: packageJson.build.publish ?? null,
    productName: runtimeEdition === 'FABRICATION_ONLY' ? 'Solomon Fabrication' : packageJson.build.productName,
    extraResources: [
      { from: 'extensions/solomon-google-browser', to: 'chrome-connector/extensions/solomon-google-browser' },
      { from: 'desktop/chrome-native-host.mjs', to: 'chrome-connector/desktop/chrome-native-host.mjs' },
      {
        from: runtimeEdition === 'FABRICATION_ONLY' ? 'desktop/build/runtime-fabrication' : 'desktop/build/runtime',
        to: 'solomon-runtime',
      },
      // Pinned Goose/ACP agent runtime + local knowledge runtime (relocatable
      // CPython + Docling + MediaPipe Holistic + Activepieces catalog). Installed by
      // `npm run solomon:bootstrap-northstar-tools` on the provisioned Apple-silicon
      // host; NOT producible on a hosted macOS CI runner (needs uv/ollama/Docker + a
      // ~30-min Swift build). Bundled only when staged — the same bundle-if-present
      // guard as voice-runtime — so a build without the native runtime (e.g. a fresh
      // Mac or hosted CI) still succeeds and ships without it, while a host that has run
      // the bootstrap produces a runtime-complete artifact. Destinations match the
      // packaged resolver in desktop/main.mjs (process.resourcesPath/{agent,knowledge}-runtime).
      ...(exists(join(rootDir, 'desktop', 'build', 'agent-runtime'))
        ? [{ from: 'desktop/build/agent-runtime', to: 'agent-runtime' }]
        : []),
      ...(exists(join(rootDir, 'desktop', 'build', 'knowledge-runtime'))
        ? [{ from: 'desktop/build/knowledge-runtime', to: 'knowledge-runtime' }]
        : []),
      // Packaged voice runtime (wake + Silero VAD + whisper.cpp STT + Kokoro TTS).
      // Only bundled when staged (scripts/solomon-build-voice-runtime.mjs); guarded
      // so a voice-less build does not fail on a missing source path. Without this
      // the packaged app ships with NO voice runtime (the exact regression this
      // override previously caused by dropping the package.json extraResources entry).
      ...(exists(join(rootDir, 'desktop', 'build', 'voice-runtime'))
        ? [{ from: 'desktop/build/voice-runtime', to: 'voice-runtime' }]
        : []),
      // Packaged NeMo Guardrails runtime + policies (mission gate A). Only bundled when
      // staged (scripts/solomon-build-guardrails-runtime.mjs); the sidecar resolves from
      // process.resourcesPath in packaged mode — never the dev venv.
      ...(exists(join(rootDir, 'desktop', 'build', 'guardrails-runtime'))
        ? [{ from: 'desktop/build/guardrails-runtime', to: 'guardrails-runtime' }]
        : []),
      ...(exists(join(rootDir, 'desktop', 'build', 'guardrails-config'))
        ? [{ from: 'desktop/build/guardrails-config', to: 'guardrails-config' }]
        : []),
      ...(exists(join(rootDir, 'desktop', 'build', 'foundation-capabilities.json'))
        ? [
          { from: 'desktop/build/foundation-capabilities.json', to: 'foundation-capabilities.json' },
          { from: 'desktop/build/foundation-capabilities.json.sha256', to: 'foundation-capabilities.json.sha256' },
        ]
        : []),
      ...(exists(join(rootDir, 'desktop', 'build', 'playwright-browsers'))
        ? [{ from: 'desktop/build/playwright-browsers', to: 'playwright-browsers' }]
        : []),
    ],
    directories: {
      ...packageJson.build.directories,
      // Supervised testing often keeps the known-good package running while the
      // next candidate is assembled. Permit an explicit workspace-local sibling
      // output; assertInsideDesktop still rejects any cleanup target outside the
      // desktop tree before builder deletion occurs.
      output: String(env.SOLOMON_PACKAGE_OUTPUT || '').trim()
        || (runtimeEdition === 'FABRICATION_ONLY' ? 'desktop/dist-fabrication' : 'desktop/dist'),
    },
    nsis: {
      ...packageJson.build.nsis,
      artifactName: runtimeEdition === 'FABRICATION_ONLY'
        ? 'Solomon-Fabrication-Setup-${version}.${ext}'
        : packageJson.build.nsis.artifactName,
    },
    win: {
      ...packageJson.build.win,
      // Resource editing (icon, version strings, product name via resedit) must run for
      // every build made on a Windows host — otherwise Solomon.exe and its Start-menu /
      // desktop shortcuts keep Electron's icon and metadata. Code SIGNING stays tied to
      // release mode: a local build edits resources but signs nothing (signExecutable:false).
      signAndEditExecutable: releaseSigningRequired || hostPlatform === 'win32',
      ...(releaseSigningRequired ? {} : { signExecutable: false }),
      verifyUpdateCodeSignature: releaseSigningRequired,
    },
    mac: {
      ...packageJson.build.mac,
      // Private builds are ad-hoc signed by the controlled afterPack hook. This
      // avoids electron-osx-sign attempting to classify multi-gigabyte local
      // model assets before it reaches codesign. Public releases still use the
      // configured Developer ID identity and notarization flow.
      identity: releaseSigningRequired ? undefined : null,
      notarize: releaseSigningRequired,
    },
  };
}

/**
 * The PRIVATE (local-unsigned) macOS packaging order. electron-builder builds only the
 * `dir` target; the wrapper then refreshes the manifests inside the .app, signs +
 * verifies it, and only THEN produces dmg/zip from the signed bundle — so what a user
 * installs from the dmg/zip carries the same signature, entitlements and manifest as
 * the dir app. (Building dmg/zip inside the electron-builder call packed an unsigned,
 * pre-manifest copy.)
 */
export function planPrivateMacPackaging({ builderArgs, arch }) {
  const requested = builderArgs.filter((arg) => MAC_TARGET_NAMES.has(arg));
  const targets = requested.length > 0 ? requested : ['dir', 'dmg', 'zip'];
  const passthrough = builderArgs.filter((arg) => !MAC_TARGET_NAMES.has(arg) && !ARCH_FLAGS.includes(arg) && arg !== '--mac');
  return {
    builderArgs: ['--mac', 'dir', `--${arch}`, ...passthrough],
    unpackedDir: unpackedDirFor('mac', arch),
    steps: [
      'electron-builder-dir',
      'runtime-update-manifest',
      'distribution-manifest',
      'sign-and-verify',
      ...(targets.includes('dmg') ? ['dmg-from-signed-app'] : []),
      ...(targets.includes('zip') ? ['zip-from-signed-app'] : []),
    ],
  };
}

export function macArtifactNames(productName, version, arch) {
  const archPart = !arch || arch === 'x64' ? '' : `-${arch}`;
  return {
    dmg: `${productName}-${version}${archPart}.dmg`,
    zip: `${productName}-${version}${archPart}-mac.zip`,
  };
}

function assertInsideDesktop(rootDir, target) {
  const resolvedTarget = resolve(target).toLowerCase();
  const desktopRoot = `${resolve(rootDir, 'desktop').toLowerCase()}${sep}`;
  if (!resolvedTarget.startsWith(desktopRoot)) {
    throw new Error(`Refusing to clean non-desktop packaging path: ${target}`);
  }
}

function sha256File(path) {
  return createHash('sha256').update(readFileSync(path)).digest('hex');
}

class WrapperExit extends Error {
  constructor(status, message) {
    super(message ?? `exit ${status}`);
    this.status = status;
  }
}

/**
 * Run the packaging wrapper. `spawnSync` is the single injectable process seam (the
 * electron-builder CLI, the manifest scripts, codesign, hdiutil, ditto, pgrep all go
 * through it), so the call order is unit-testable on any host.
 * @returns {number} exit status
 */
export function runElectronBuilderWrapper(options = {}) {
  const rootDir = options.rootDir ?? defaultRootDir;
  const env = options.env ?? process.env;
  const hostPlatform = options.platform ?? process.platform;
  const hostArch = options.arch ?? process.arch;
  const spawn = options.spawnSync ?? nodeSpawnSync;
  const execPath = options.execPath ?? process.execPath;
  const log = options.log ?? ((line) => console.log(line));
  // Stable-signature proof (designated requirement must be certificate-based, not a cdhash). Injectable
  // like spawnSync; it shells out to codesign itself and is deferred off macOS.
  const verifySignedApp = options.verifySignedApp ?? defaultVerifySignedApp;
  // Which local identity signs a private mac build. Injectable like verifySignedApp (it reads the keychain).
  const resolveSigning = options.resolveSigning ?? ((signingEnv) => resolveLocalSigning({ env: signingEnv }));
  const request = parseBuilderRequest(options.argv ?? process.argv.slice(2), env, hostPlatform, hostArch);
  const { runtimeEdition, releaseSigningMode, releaseSigningRequired, targetPlatform } = request;

  if (!['local-unsigned', 'required'].includes(releaseSigningMode)) {
    throw new Error('SOLOMON_RELEASE_SIGNING must be local-unsigned or required.');
  }
  const windowsSigningCredentialsPresent = Boolean(
    (env.WIN_CSC_LINK || env.CSC_LINK)
    && (env.WIN_CSC_KEY_PASSWORD || env.CSC_KEY_PASSWORD),
  );
  const macSigningCredentialsPresent = Boolean(
    env.APPLE_ID
    && env.APPLE_APP_SPECIFIC_PASSWORD
    && env.APPLE_TEAM_ID
    && env.CSC_LINK
    && env.CSC_KEY_PASSWORD,
  );
  if (releaseSigningRequired && targetPlatform === 'win' && !windowsSigningCredentialsPresent) {
    throw new Error('FAIL_CLOSED: Required Windows release signing credentials are missing.');
  }
  if (releaseSigningRequired && targetPlatform === 'mac' && !macSigningCredentialsPresent) {
    throw new Error('FAIL_CLOSED: Required macOS signing/notarization credentials are missing.');
  }
  const refusal = crossBuildRefusal(targetPlatform, hostPlatform, env);
  if (refusal) {
    console.error(refusal);
    return 1;
  }

  const privateMac = targetPlatform === 'mac' && !releaseSigningRequired;
  const macPlan = privateMac ? planPrivateMacPackaging(request) : null;
  // Release mac builds keep electron-builder's own sign/notarize flow; an explicit arch
  // keeps the output directory predictable there too.
  const builderArgs = macPlan
    ? [...macPlan.builderArgs]
    : (targetPlatform === 'mac' && !request.explicitArch ? [...request.builderArgs, `--${request.arch}`] : [...request.builderArgs]);
  const unpackedDir = unpackedDirFor(targetPlatform, request.arch);
  // package.json declares a GitHub repository (the deb target requires homepage metadata);
  // never let electron-builder infer a publish step from it — packaging only builds.
  if (!builderArgs.includes('--publish') && !builderArgs.includes('-p')) builderArgs.push('--publish', 'never');

  const deterministicTempRoot = join(rootDir, 'desktop', 'build', 'deterministic-temp');
  const stageLogPath = join(rootDir, 'desktop', 'build', 'package-stage-log.jsonl');
  const packageJson = JSON.parse(readFileSync(join(rootDir, 'package.json'), 'utf8'));
  const buildStamp = JSON.parse(readFileSync(join(rootDir, 'solomon-build.json'), 'utf8'));
  const buildConfig = buildElectronBuilderConfig({ packageJson, request, rootDir, env, hostPlatform });
  const editionTempRoot = join(deterministicTempRoot, runtimeEdition.toLowerCase());
  const tempConfigPath = join(deterministicTempRoot, `electron-builder-${runtimeEdition.toLowerCase()}.json`);
  const distRoot = resolve(rootDir, buildConfig.directories.output);
  const productName = buildConfig.productName;
  const macAppPath = join(distRoot, unpackedDir, `${productName}.app`);

  mkdirSync(join(rootDir, 'desktop', 'build'), { recursive: true });
  writeFileSync(stageLogPath, '', 'utf8');

  function stage(name, meta = {}) {
    const entry = { ts: new Date().toISOString(), stage: name, ...meta };
    appendFileSync(stageLogPath, `${JSON.stringify(entry)}\n`, 'utf8');
    log(`[package-stage] ${entry.ts} ${name}`);
  }

  function runChecked(label, command, args, spawnOptions = {}) {
    stage(`${label}-start`, { command, args });
    const result = spawn(command, args, { cwd: rootDir, stdio: 'inherit', ...spawnOptions });
    if (result.error) {
      stage(`${label}-error`, { error: result.error.message });
      throw result.error;
    }
    stage(`${label}-complete`, { status: result.status ?? 1 });
    if ((result.status ?? 1) !== 0) throw new WrapperExit(result.status ?? 1, `${label} failed (exit ${result.status ?? 'null'})`);
    return result;
  }

  function runNodeScript(label, args, scriptEnv) {
    return runChecked(label, execPath, args, { env: scriptEnv });
  }

  function cleanDistRoot() {
    assertInsideDesktop(rootDir, distRoot);
    stage('clean-dist-start', { distRoot });
    rmSync(distRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 250 });
    mkdirSync(distRoot, { recursive: true });
    stage('clean-dist-complete', { distRoot });
  }

  function assertPackagedAppNotRunning() {
    // Cleaning dist while this exact workspace's packaged app is running can leave
    // Electron holding deleted bundle files and turn a successful build attempt into
    // a non-launchable `.tmp` directory. Fail before touching the known-good app.
    // Windows has no pgrep, so the pgrep probe only guards the POSIX targets (mac +
    // linux); win relies on electron-builder's own in-use detection.
    const executable = targetPlatform === 'mac'
      ? join(macAppPath, 'Contents', 'MacOS', productName)
      : targetPlatform === 'linux'
        ? join(distRoot, unpackedDir, buildConfig.linux?.executableName ?? productName)
        : join(distRoot, unpackedDir, `${productName}.exe`);
    if ((targetPlatform !== 'mac' && targetPlatform !== 'linux') || !existsSync(executable)) return;
    const probe = spawn('pgrep', ['-f', executable], { encoding: 'utf8' });
    if ((probe.status ?? 1) === 0 && String(probe.stdout || '').trim()) {
      throw new Error(`PACKAGING_BLOCKED: close the running workspace app before rebuilding: ${executable}`);
    }
  }

  function signAndVerifyPrivateMacBundle() {
    // Default to the EXISTING stable identity ("Solomon Local", pinned hash), not ad-hoc: an ad-hoc cdhash
    // changes on every rebuild and macOS forgets the TCC grants. Ad-hoc only when it is missing (warned).
    const signing = resolveSigning(env);
    for (const warning of signing?.warnings ?? []) log(warning);
    const localSigningIdentity = signing?.mode === 'identity' ? String(signing.hash) : '';
    stage('private-mac-signing-resolved', { mode: signing?.mode ?? 'adhoc', requested: signing?.requested ?? null, hash: signing?.hash ?? null });
    const entitlementsPath = join(rootDir, 'desktop', 'entitlements.mac.plist');
    // STABLE self-signed identity path: when SOLOMON_SIGNING_IDENTITY names a persistent
    // self-signed identity (e.g. "Solomon Local" from scripts/solomon-mac-selfsigned-identity.mjs),
    // delegate to the inside-out signer so the WHOLE closure (native .node, dylibs,
    // frameworks, helper apps, outer app) is sealed with the SAME stable identity and the
    // mic + camera entitlements — which is what lets macOS TCC persist the grant across
    // rebuilds. Ad-hoc (identity unset) keeps the deprecated single `--deep` behavior.
    const selfSignedSigner = join(rootDir, 'scripts', 'solomon-mac-selfsigned-sign.mjs');
    if (localSigningIdentity && existsSync(selfSignedSigner)) {
      const signMode = `stable self-signed identity "${localSigningIdentity}" (inside-out)`;
      stage('private-mac-final-sign-start', { appPath: macAppPath, signMode });
      runChecked('private-mac-selfsigned-sign', execPath, [selfSignedSigner], {
        env: { ...env, SOLOMON_MAC_APP: macAppPath, SOLOMON_MAC_ENTITLEMENTS: entitlementsPath, SOLOMON_SIGNING_IDENTITY: localSigningIdentity },
      });
    } else {
      const signIdentity = localSigningIdentity || '-';
      const signMode = localSigningIdentity ? `self-signed identity "${localSigningIdentity}"` : 'ad-hoc';
      stage('private-mac-final-sign-start', { appPath: macAppPath, signMode });
      runChecked('private-mac-codesign', 'codesign', [
        '--force', '--deep', '--sign', signIdentity, '--timestamp=none',
        '--options', 'runtime', '--entitlements', entitlementsPath, macAppPath,
      ]);
    }
    runChecked('private-mac-verify', 'codesign', ['--verify', '--deep', '--strict', '--verbose=2', macAppPath]);
    stage('private-mac-final-sign-complete', { appPath: macAppPath });
    // Signing rewrites every Mach-O it seals. desktop/main.mjs refuses to arm voice when a file listed
    // in voice-runtime/checksums.json differs, so a signed binary left in that list silently kills voice
    // on the operator's Mac. Check the SIGNED bundle here and fail the package instead.
    const packagedVoiceRuntime = join(macAppPath, 'Contents', 'Resources', 'voice-runtime');
    if (existsSync(join(packagedVoiceRuntime, 'checksums.json'))) {
      const voice = verifyVoiceRuntimeChecksums(packagedVoiceRuntime);
      stage('private-mac-voice-runtime-verified', { ok: voice.ok, checked: voice.checked, problems: voice.problems.slice(0, 10) });
      if (!voice.ok) throw new Error(`Signed app's voice runtime fails its own checksums, so voice would never arm (${voice.problems.slice(0, 5).join(', ')}). Re-stage it: node scripts/lib/voice-runtime-checksums.mjs write desktop/build/voice-runtime`);
    }
    if (localSigningIdentity) {
      // Proof: a stable identity must yield a certificate-based designated requirement
      // (identifier + certificate leaf), or macOS TCC grants still break on every rebuild.
      const proof = verifySignedApp(macAppPath);
      log(formatVerify(proof));
      stage('private-mac-signature-verified', { ok: proof.ok === true, deferred: proof.deferred === true, designatedRequirement: proof.designatedRequirement ?? null });
      if (!proof.ok && !proof.deferred) throw new Error(`Signed app failed the stable-signature check (see above): ${macAppPath}`);
    }
  }

  function dmgFromSignedApp(dmgPath) {
    // ditto preserves the code signature, xattrs and symlinks of the signed bundle.
    const staging = join(distRoot, `.dmg-staging-${request.arch}`);
    assertInsideDesktop(rootDir, staging);
    rmSync(staging, { recursive: true, force: true });
    mkdirSync(staging, { recursive: true });
    try {
      const stagedApp = join(staging, `${productName}.app`);
      runChecked('dmg-stage-signed-app', 'ditto', [macAppPath, stagedApp]);
      runChecked('dmg-verify-staged-signature', 'codesign', ['--verify', '--deep', '--strict', stagedApp]);
      try { symlinkSync('/Applications', join(staging, 'Applications')); } catch { /* drag target is a convenience */ }
      runChecked('dmg-create', 'hdiutil', ['create', '-volname', productName, '-srcfolder', staging, '-ov', '-format', 'UDZO', dmgPath]);
    } finally {
      rmSync(staging, { recursive: true, force: true });
    }
    stage('dmg-created', { dmgPath, fromApp: macAppPath });
  }

  function zipFromSignedApp(zipPath) {
    runChecked('zip-create', 'ditto', ['-c', '-k', '--sequesterRsrc', '--keepParent', macAppPath, zipPath]);
    stage('zip-created', { zipPath, fromApp: macAppPath });
  }

  try {
    stage('electron-builder-wrapper-start', { runtimeEdition, builderArgs, buildId: buildStamp.buildId, releaseSigningMode, targetPlatform, arch: request.arch, unpackedDir });
    mkdirSync(deterministicTempRoot, { recursive: true });
    rmSync(editionTempRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 250 });
    mkdirSync(editionTempRoot, { recursive: true });
    writeFileSync(tempConfigPath, JSON.stringify(buildConfig, null, 2), 'utf8');
    stage('config-written', { tempConfigPath, distRoot });
    assertPackagedAppNotRunning();
    cleanDistRoot();

    runNodeScript('builder-temp-patch', [join(rootDir, 'scripts', 'apply-deterministic-builder-patch.mjs')], env);
    runNodeScript('nsis-patch', [join(rootDir, 'scripts', 'apply-deterministic-nsis-patch.mjs')], env);

    const builderEnv = {
      ...env,
      SOLOMON_RELEASE_SIGNING: releaseSigningMode,
      SOLOMON_RUNTIME_EDITION: runtimeEdition,
      APP_BUILDER_TMP_DIR: editionTempRoot,
      APP_BUILDER_DETERMINISTIC_TEMP: 'true',
      APP_BUILDER_DETERMINISTIC_TOKEN: 'solomon-build',
      SOLOMON_DETERMINISTIC_MTIME_MS: `${Date.parse(buildStamp.builtAt)}`,
      SOLOMON_SKIP_NSIS_SIGN: releaseSigningRequired ? 'false' : 'true',
      TMP_DIR_MANAGER_ENSURE_REMOVED_ON_EXIT: 'false',
    };
    const builderCli = join(rootDir, 'node_modules', 'electron-builder', 'cli.js');
    if (!existsSync(builderCli)) {
      throw new Error(`electron-builder CLI not found at ${builderCli}`);
    }

    stage('electron-builder-start', { builderCli, builderArgs });
    const result = spawn(execPath, [builderCli, '--config', tempConfigPath, ...builderArgs], {
      cwd: rootDir,
      stdio: 'inherit',
      env: builderEnv,
    });
    if (result.error) {
      stage('electron-builder-error', { error: result.error.message });
      throw result.error;
    }
    stage('electron-builder-complete', { status: result.status ?? 1 });
    if ((result.status ?? 1) !== 0) return result.status ?? 1;

    const runtimeRoot = targetPlatform === 'mac'
      ? join(macAppPath, 'Contents', 'Resources', 'solomon-runtime')
      : join(distRoot, unpackedDir, 'resources', 'solomon-runtime');
    if (!existsSync(runtimeRoot)) {
      stage('unpacked-runtime-missing', { runtimeRoot });
      throw new Error(`Electron Builder completed without producing ${runtimeRoot} (expected unpacked dir ${unpackedDir} for arch ${request.arch}).`);
    }

    if (targetPlatform === 'win' && builderArgs.includes('nsis')) {
      const installerName = runtimeEdition === 'FABRICATION_ONLY'
        ? `Solomon-Fabrication-Setup-${packageJson.version}.exe`
        : `Solomon-Setup-${packageJson.version}.exe`;
      const installerPath = join(distRoot, installerName);
      if (!existsSync(installerPath)) {
        stage('installer-missing', { installerPath });
        throw new Error(`Electron Builder completed without producing ${installerPath}`);
      }
      stage('installer-created', { installerPath, sha256: sha256File(installerPath) });
    }

    runNodeScript('runtime-update-manifest', [join(rootDir, 'desktop', 'generate-runtime-update-manifest.mjs'), runtimeRoot, join(distRoot, 'solomon-update-manifest.json')], builderEnv);
    runNodeScript('distribution-manifest', [
      join(rootDir, 'desktop', 'generate-distribution-package-manifest.mjs'),
      runtimeRoot,
      join(distRoot, 'solomon-distribution-package.json'),
      runtimeEdition === 'FABRICATION_ONLY' ? 'fabrication_edition' : 'standalone_runtime',
    ], builderEnv);

    if (macPlan && String(env.SOLOMON_DEFER_MAC_SIGN ?? '').trim() === '1') {
      // scripts/solomon-package-mac-signed.mjs owns sign → verify → DMG itself. A dmg/zip made
      // here would carry unsigned bytes, so none is produced while signing is deferred.
      stage('private-mac-final-sign-deferred', { appPath: macAppPath, skipped: macPlan.steps.filter((step) => step.endsWith('-from-signed-app')) });
    } else if (macPlan) {
      // runtime-update-manifest deliberately refreshes a file inside the app after
      // electron-builder returns. Seal the final bytes, not the pre-manifest app —
      // and only then derive the installable dmg/zip from that signed app.
      signAndVerifyPrivateMacBundle();
      const names = macArtifactNames(productName, packageJson.version, request.arch);
      if (macPlan.steps.includes('dmg-from-signed-app')) dmgFromSignedApp(join(distRoot, names.dmg));
      if (macPlan.steps.includes('zip-from-signed-app')) zipFromSignedApp(join(distRoot, names.zip));
    }

    const builderDebugPath = join(distRoot, 'builder-debug.yml');
    if (existsSync(builderDebugPath)) {
      rmSync(builderDebugPath, { force: true });
    }
    stage('electron-builder-wrapper-complete', { status: 0 });
    return 0;
  } catch (error) {
    if (error instanceof WrapperExit) {
      console.error(`[package] ${error.message}`);
      return error.status || 1;
    }
    throw error;
  }
}

function invokedDirectly() {
  if (!process.argv[1]) return false;
  try {
    return realpathSync(fileURLToPath(import.meta.url)) === realpathSync(resolve(process.argv[1]));
  } catch {
    return false;
  }
}

if (invokedDirectly()) {
  process.exit(runElectronBuilderWrapper());
}
