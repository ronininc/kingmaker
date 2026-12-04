import { cpSync, existsSync, mkdirSync, readFileSync, readlinkSync, readdirSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { execFileSync } from 'node:child_process';
import { INTEGRITY_FILE, buildExtensionIntegrity } from './chrome-extension-update.mjs';
import { checkExtensionVersionLock } from '../scripts/solomon-extension-version-guard.mjs';

// esbuild is loaded lazily inside main() so the pure helpers below (the native agent runtime
// gate, the libc/closure filters) can be imported by the M0 proof without the build toolchain.
async function esbuild(options) {
  const { build } = await import('esbuild');
  return build(options);
}

const __dirname = dirname(fileURLToPath(import.meta.url));
const rootDir = join(__dirname, '..');
const serverEntry = join(rootDir, 'server', 'dist', 'server', 'src', 'index.js');
const workerEntry = join(rootDir, 'server', 'dist', 'server', 'src', 'worker', 'sovereign-worker-service.js');
const appDistDir = join(rootDir, 'app', 'dist');
const brandConfigPath = join(rootDir, 'app', 'src', 'lib', 'brand-config.json');
const envTemplatePath = join(rootDir, 'server', '.env.example');
const pdfkitDataDir = join(rootDir, 'server', 'node_modules', 'pdfkit', 'js', 'data');
const pdfkitLicensePath = join(rootDir, 'server', 'node_modules', 'pdfkit', 'LICENSE');
const engineCatalogPath = join(rootDir, 'contracts', 'solomon-engine-catalog.json');
const serverNodeModules = join(rootDir, 'server', 'node_modules');

function resolveRuntimeEdition() {
  const editionIndex = process.argv.findIndex((arg) => arg === '--edition');
  const raw = editionIndex >= 0 ? process.argv[editionIndex + 1] : process.env.SOLOMON_RUNTIME_EDITION;
  const normalized = (raw ?? '').trim().toUpperCase();
  return normalized === 'FABRICATION_ONLY' || normalized === 'FABRICATION' ? 'FABRICATION_ONLY' : 'PAID_CORE';
}

function editionBrandConfig(baseBrand, runtimeEdition) {
  if (runtimeEdition !== 'FABRICATION_ONLY') {
    return baseBrand;
  }

  return {
    ...baseBrand,
    productName: 'Solomon Fabrication Edition',
    productLine: 'Solomon Fabrication Edition by Ronin Inc',
    customerRuntimeLabel: 'Fabrication Edition',
    adminRuntimeLabel: 'Fabrication Workspace',
    localCoreLabel: 'Fabrication Core',
    topNavStatusLabel: 'Governed Fabrication Runtime',
    splash: {
      title: 'Booting Fabrication Edition',
      detail: 'Preparing the governed fabrication runtime.',
      eyebrow: 'Solomon Fabrication Edition by Ronin Inc',
      footer: 'governed fabrication startup',
    },
  };
}

function readDeterministicBuildStamp() {
  const stampPath = join(rootDir, 'solomon-build.json');
  assertExists(stampPath, 'Deterministic build stamp');
  return JSON.parse(readFileSync(stampPath, 'utf8'));
}

async function exportAuthorityBootstrap(buildStamp, runtimeOutDir) {
  const runtimeEdition = resolveRuntimeEdition();
  process.env.SOLOMON_RUNTIME_ROOT = join(rootDir, 'server');
  process.env.SOLOMON_DATA_DIR = join(rootDir, 'server', 'data');
  process.env.SOLOMON_ENV_PATH = join(rootDir, 'server', '.env');
  process.env.SOLOMON_RUNTIME_EDITION = runtimeEdition;
  process.env.SOLOMON_MODE = process.env.SOLOMON_MODE ?? 'local';
  process.env.SOLOMON_RUNTIME_SURFACE = runtimeEdition === 'FABRICATION_ONLY' ? 'operator' : 'root';

  const dbModule = await import(pathToFileURL(join(rootDir, 'server', 'dist', 'server', 'src', 'storage', 'db.js')).href);
  const keysModule = await import(pathToFileURL(join(rootDir, 'server', 'dist', 'server', 'src', 'runtime', 'key-hierarchy.js')).href);

  dbModule.initDb();
  keysModule.bootstrapGovernanceKeyHierarchy();

  const keys = [
    keysModule.getGovernanceKeyRecord('root_authority/system'),
    keysModule.getGovernanceKeyRecord('operator_master_class/diagnostic'),
    keysModule.getGovernanceKeyRecord('merchant_license/solomon'),
  ].map((record) => ({
    keyId: record.id,
    keyPath: record.keyPath,
    role: record.role,
    algorithm: record.algorithm,
    purpose: record.purpose,
    publicKey: record.publicKey,
    activatedAt: record.activatedAt,
    metadata: {
      verificationOnly: true,
      packagedTrustAnchor: true,
    },
  }));

  writeFileSync(
    join(runtimeOutDir, 'authority-bootstrap.json'),
    JSON.stringify(
      {
        builtAt: buildStamp.builtAt,
        buildId: buildStamp.buildId,
        keys,
      },
      null,
      2,
    ),
    'utf8',
  );
}

function sanitizePackagedRuntime(runtimeOutDir) {
  const forbiddenRuntimePayloads = [
    join(runtimeOutDir, 'server', 'data'),
    join(runtimeOutDir, 'data'),
    join(runtimeOutDir, '.test-runtime'),
    join(runtimeOutDir, 'proofs'),
    join(runtimeOutDir, 'uploads'),
    join(runtimeOutDir, 'exports'),
    join(runtimeOutDir, 'sqlite'),
    join(runtimeOutDir, 'solomon.db'),
  ];

  for (const target of forbiddenRuntimePayloads) {
    if (existsSync(target)) {
      rmSync(target, { recursive: true, force: true });
    }
  }
}

function assertExists(path, label) {
  if (!existsSync(path)) {
    throw new Error(`${label} not found at ${path}. Run the matching build step first.`);
  }
}

// ── Host-matched runtime closure ────────────────────────────────────────────
// The C library of THIS build host on Linux ('glibc' | 'musl'); null elsewhere (no libc variants).
let cachedHostLibc;
export function hostLibc(platform = process.platform, report = undefined) {
  if (platform !== 'linux') return null;
  if (report === undefined && cachedHostLibc !== undefined) return cachedHostLibc;
  let detected = 'glibc';
  try {
    let header = report?.header;
    if (!header) {
      // Skip the report's network section (it can block on DNS); only the header is needed.
      try { if (process.report) process.report.excludeNetwork = true; } catch { /* older Node */ }
      header = process.report?.getReport?.()?.header;
    }
    detected = header?.glibcVersionRuntime ? 'glibc' : 'musl';
  } catch {
    detected = 'glibc';
  }
  if (report === undefined) cachedHostLibc = detected;
  return detected;
}

/** Does a package's npm `libc` constraint (if any) admit the host C library? */
export function packageMatchesHostLibc(manifest, libc = hostLibc()) {
  const declared = Array.isArray(manifest?.libc) ? manifest.libc : null;
  if (!declared || !libc) return true;
  return declared.includes(libc);
}

function readPackageManifest(packageName) {
  try {
    return JSON.parse(readFileSync(join(serverNodeModules, ...packageName.split('/'), 'package.json'), 'utf8'));
  } catch {
    return null;
  }
}

// Optional dependencies of a runtime package that Solomon never loads, so the closure walk must
// not follow them. @lancedb/lancedb lists its embedding-function providers as optionalDependencies;
// Solomon never uses LanceDB's embedding registry (lancedb only reaches them through lazy,
// try/catch-guarded requires), and @huggingface/transformers alone drags in onnxruntime-node
// + onnxruntime-web (~800 MB with the Linux CUDA execution provider).
export const SKIPPED_OPTIONAL_DEPENDENCIES = Object.freeze({
  '@lancedb/lancedb': Object.freeze(['@huggingface/transformers', 'openai']),
});

export function shouldFollowOptionalDependency(packageName, dependencyName) {
  return !(SKIPPED_OPTIONAL_DEPENDENCIES[packageName] ?? []).includes(dependencyName);
}

// ── Native agent runtime gate (Apple silicon, PAID_CORE) ─────────────────────
// The pinned Goose/ACP agent runtime and the local knowledge runtime (relocatable CPython +
// Docling + MediaPipe Holistic + Activepieces catalog) are installed on the build host by
// `npm run solomon:bootstrap-northstar-tools` (needs uv, Docker and a ~30-minute Swift build).
// They are demand-loaded, worker-owned dependencies acquired into a separate state root — NOT
// part of the desktop payload (run-electron-builder.mjs bundles agent-runtime/knowledge-runtime
// only when present). So their absence is a loud WARNING for a local/setup build (a fresh Mac
// must be able to run `npm run setup`), and a hard failure only for a build that must carry
// them: SOLOMON_RELEASE_SIGNING=required or SOLOMON_REQUIRE_NATIVE_AGENT_RUNTIME=true.
// SOLOMON_SKIP_NATIVE_AGENT_RUNTIME=true is still honoured (now redundant) and is IGNORED for a
// required build, so a signing-required release always keeps the strict check.
export function nativeAgentRuntimeAssets(root = rootDir) {
  const build = join(root, 'desktop', 'build');
  return [
    [join(build, 'agent-runtime', 'goose'), 'Pinned Goose/ACP runtime'],
    [join(build, 'agent-runtime', 'LICENSE.goose'), 'Goose runtime license'],
    [join(build, 'knowledge-runtime', 'python', 'bin', 'python3.12'), 'Relocatable knowledge CPython runtime'],
    [join(build, 'knowledge-runtime', 'venv', 'bin', 'docling'), 'Docling runtime'],
    [join(build, 'knowledge-runtime', 'models', 'holistic_landmarker.task'), 'MediaPipe Holistic model'],
    [join(build, 'knowledge-runtime', 'activepieces-components.json'), 'Activepieces component catalog'],
    [join(build, 'knowledge-runtime', 'northstar-tools-manifest.json'), 'North-Star tools manifest'],
  ];
}

/**
 * Pure gate: { status: 'not-applicable' | 'ok' | 'warn' | 'fail', required, missing, message }.
 * Applies only to darwin/arm64 non-Fabrication builds.
 */
export function checkNativeAgentRuntime({
  platform = process.platform,
  arch = process.arch,
  edition = 'PAID_CORE',
  env = process.env,
  root = rootDir,
} = {}) {
  if (platform !== 'darwin' || arch !== 'arm64' || edition === 'FABRICATION_ONLY') {
    return { status: 'not-applicable', required: false, missing: [], message: `native agent runtime gate applies to darwin/arm64 PAID_CORE builds only (${platform}/${arch}, ${edition})` };
  }
  const releaseSigningRequired = String(env.SOLOMON_RELEASE_SIGNING ?? '').trim().toLowerCase() === 'required';
  const explicitlyRequired = /^(1|true|yes)$/i.test(String(env.SOLOMON_REQUIRE_NATIVE_AGENT_RUNTIME ?? '').trim());
  const required = releaseSigningRequired || explicitlyRequired;
  const skipRequested = String(env.SOLOMON_SKIP_NATIVE_AGENT_RUNTIME ?? '').trim() === 'true';
  const missing = nativeAgentRuntimeAssets(root).filter(([path]) => !existsSync(path)).map(([path, label]) => ({ path, label }));
  if (missing.length === 0) {
    return { status: 'ok', required, missing, message: 'Goose/ACP + knowledge native runtime present' };
  }
  const list = missing.map(({ label, path }) => `${label} (${path})`).join('; ');
  const bootstrap = 'npm run solomon:bootstrap-northstar-tools';
  if (required) {
    const by = [releaseSigningRequired ? 'SOLOMON_RELEASE_SIGNING=required' : null, explicitlyRequired ? 'SOLOMON_REQUIRE_NATIVE_AGENT_RUNTIME=true' : null].filter(Boolean).join(' + ');
    return {
      status: 'fail',
      required,
      missing,
      message: `the Goose/ACP + knowledge native runtime is required for this build (${by}) but ${missing.length} asset(s) are missing: ${list}. Run "${bootstrap}" on the provisioned Apple-silicon build host first${skipRequested ? ' (SOLOMON_SKIP_NATIVE_AGENT_RUNTIME is ignored for a required build)' : ''}.`,
    };
  }
  return {
    status: 'warn',
    required,
    missing,
    message: `building WITHOUT the optional Goose/ACP + knowledge native runtime — ${missing.length} demand-loaded, non-bundled asset(s) absent: ${missing.map(({ label }) => label).join('; ')}. `
      + `Typed Solomon and the desktop build do not need them. To add them (large machines; needs uv, Docker and a ~30-minute Swift build): ${bootstrap}. `
      + 'A release build enforces them (SOLOMON_RELEASE_SIGNING=required or SOLOMON_REQUIRE_NATIVE_AGENT_RUNTIME=true).',
  };
}

function copyRuntimePackage(packageName, destinationNodeModules, copied = new Set(), optional = false) {
  if (copied.has(packageName)) return;
  const source = join(serverNodeModules, ...packageName.split('/'));
  // An OPTIONAL dependency may not be installed for this platform (e.g. sharp lists @img/* binaries
  // for every OS). Skip a missing optional package instead of asserting; a missing REQUIRED one still
  // fails loudly below.
  if (optional && !existsSync(join(source, 'package.json'))) return;
  // npm filters optional platform packages by os/cpu but installs EVERY libc variant, so a glibc
  // Linux host also carries the -musl bindings. An optional binding built for the other libc can
  // never load here — leave it out of the packaged closure.
  if (optional && !packageMatchesHostLibc(readPackageManifest(packageName))) return;
  copied.add(packageName);
  assertExists(join(source, 'package.json'), `Server ${packageName} runtime dependency`);
  const destination = join(destinationNodeModules, ...packageName.split('/'));
  cpSync(source, destination, { recursive: true });
  const manifest = JSON.parse(readFileSync(join(source, 'package.json'), 'utf8'));
  for (const dependency of Object.keys(manifest.dependencies ?? {})) copyRuntimePackage(dependency, destinationNodeModules, copied);
  // Follow optionalDependencies too — this is where sharp declares its native @img/* binaries. Without
  // this, build:desktop dropped them and the packaged server crashed loading sharp on every rebuild.
  // Optional features Solomon never loads (SKIPPED_OPTIONAL_DEPENDENCIES) are not followed.
  for (const dependency of Object.keys(manifest.optionalDependencies ?? {})) {
    if (shouldFollowOptionalDependency(packageName, dependency)) copyRuntimePackage(dependency, destinationNodeModules, copied, true);
  }
}

// sharp is a native libvips codec, kept external to the esbuild bundle (its
// loader require()s a platform-specific .node addon) and relocated beside the
// packaged server. sharp's JavaScript dependencies (@img/colour, detect-libc,
// semver) follow the normal `dependencies` graph, but its native addon and the
// bundled libvips are declared as platform-keyed optionalDependencies, so they
// are NOT reachable through copyRuntimePackage's dependency walk and must be
// copied explicitly. npm installs only the @img/sharp-* binaries whose os/cpu
// match the build host, so the installed set under @img is exactly the closure
// this packaged platform needs — copying those directories keeps the addon and
// its sibling libvips dylib together so the addon's relative rpath still holds.
function copySharpRuntimeClosure(destinationNodeModules) {
  const copied = new Set();
  copyRuntimePackage('sharp', destinationNodeModules, copied);

  const imgScope = join(serverNodeModules, '@img');
  const platformBinaries = existsSync(imgScope)
    ? readdirSync(imgScope, { withFileTypes: true })
        .filter((entry) => (entry.isDirectory() || entry.isSymbolicLink()) && entry.name.startsWith('sharp-'))
        .map((entry) => `@img/${entry.name}`)
        // Only the binaries for THIS host's C library (glibc vs musl) — the other variant cannot load.
        .filter((name) => packageMatchesHostLibc(readPackageManifest(name)))
    : [];
  if (!platformBinaries.some((name) => !name.includes('libvips'))) {
    throw new Error(
      `No @img/sharp native addon installed under ${imgScope} for ${process.platform}-${process.arch}. ` +
        'Run "npm install" in server/ so sharp\'s platform binary is present before packaging.',
    );
  }
  for (const packageName of platformBinaries) copyRuntimePackage(packageName, destinationNodeModules, copied);
}

// DuckDB and LanceDB ship their native addon as a platform-keyed sibling package
// (e.g. @duckdb/node-bindings-darwin-arm64 on macOS, @duckdb/node-bindings-linux-x64
// on Linux; @lancedb/lancedb-darwin-arm64 vs @lancedb/lancedb-linux-x64-gnu). npm
// installs only the siblings matching the build host's os/cpu — exactly like sharp's
// @img/* binaries — so packaging must NOT hardcode the macOS-arm64 name or a Linux
// build fails with "@duckdb/node-bindings-darwin-arm64 not found". Discover whichever
// platform binding is actually installed. npm does NOT filter by libc, so on Linux both
// a glibc and a -musl variant are present: keep only the one whose `libc` matches this
// host (falling back to the non-musl build, then to whatever is installed).
function resolveInstalledNativeBinding(scope, baseName) {
  const scopeDir = join(serverNodeModules, scope);
  if (!existsSync(scopeDir)) return [];
  const siblings = readdirSync(scopeDir, { withFileTypes: true })
    .filter((entry) => (entry.isDirectory() || entry.isSymbolicLink()) && entry.name.startsWith(`${baseName}-`))
    .map((entry) => `${scope}/${entry.name}`);
  const hostMatched = siblings.filter((name) => packageMatchesHostLibc(readPackageManifest(name)));
  if (hostMatched.length) return hostMatched;
  const nonMusl = siblings.filter((name) => !name.endsWith('-musl'));
  return nonMusl.length ? nonMusl : siblings;
}

// The platform-specific DuckDB + LanceDB native bindings installed for THIS build
// host. Used both to mark them external to the esbuild bundle and to relocate them
// beside the packaged server.
function resolvePlatformNativeBindings() {
  return [
    ...resolveInstalledNativeBinding('@duckdb', 'node-bindings'),
    ...resolveInstalledNativeBinding('@lancedb', 'lancedb'),
  ];
}

function removePackageCommandShims(root) {
  if (!existsSync(root)) return;
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    const target = join(root, entry.name);
    if (entry.name === '.bin' && entry.isDirectory()) {
      // npm command shims are development conveniences, not runtime imports.
      // Some transitive packages install them as absolute links back into the
      // developer checkout, which makes a relocated macOS application invalid.
      rmSync(target, { recursive: true, force: true });
      continue;
    }
    if (entry.isDirectory()) removePackageCommandShims(target);
  }
}

function assertNoAbsoluteSymlinks(root) {
  if (!existsSync(root)) return;
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    const target = join(root, entry.name);
    if (entry.isSymbolicLink()) {
      const linkTarget = readlinkSync(target);
      if (isAbsolute(linkTarget)) {
        throw new Error(`Packaged runtime contains a non-relocatable absolute symlink: ${target} -> ${linkTarget}`);
      }
      continue;
    }
    if (entry.isDirectory()) assertNoAbsoluteSymlinks(target);
  }
}

async function main() {
  const runtimeEdition = resolveRuntimeEdition();
  const buildDir = join(__dirname, 'build');
  const runtimeDirName = runtimeEdition === 'FABRICATION_ONLY' ? 'runtime-fabrication' : 'runtime';
  const distributionManifestName = runtimeEdition === 'FABRICATION_ONLY' ? 'fabrication-distribution-package.json' : 'distribution-package.json';
  assertExists(serverEntry, 'Built server entry');
  assertExists(workerEntry, 'Built sovereign worker entry');
  assertExists(appDistDir, 'Built app dist');
  assertExists(brandConfigPath, 'Brand config');
  assertExists(envTemplatePath, 'Server env template');
  assertExists(join(pdfkitDataDir, 'Helvetica.afm'), 'PDFKit Helvetica metrics');
  assertExists(join(pdfkitDataDir, 'Helvetica-Bold.afm'), 'PDFKit Helvetica Bold metrics');
  assertExists(pdfkitLicensePath, 'PDFKit license');
  // Version discipline: a changed Chrome connector must carry a newer manifest version, or installed
  // connectors would never pick it up (scripts/solomon-extension-version-guard.mjs).
  const connectorVersion = checkExtensionVersionLock();
  if (!connectorVersion.ok) throw new Error(connectorVersion.reason);
  assertExists(engineCatalogPath, 'Solomon engine catalog');
  // Apple-silicon native agent runtime: a WARNING for local/setup builds, a hard failure only for
  // a build that must carry it (see checkNativeAgentRuntime above).
  const nativeRuntime = checkNativeAgentRuntime({ edition: runtimeEdition });
  if (nativeRuntime.status === 'fail') throw new Error(nativeRuntime.message);
  if (nativeRuntime.status === 'warn') console.warn(`[desktop-build] WARNING: ${nativeRuntime.message}`);

  // ATOMIC build: everything is written into desktop/build/<runtime>.tmp-<pid>/ and only swapped
  // over desktop/build/<runtime> once every step has succeeded. A failure at any step removes the
  // staging directory and leaves the previous (last good) bundle untouched.
  removeStaleRuntimeStaging(buildDir, runtimeDirName);
  const staging = runtimeStagingPaths(buildDir, runtimeDirName, distributionManifestName);
  rmSync(staging.stagingRoot, { recursive: true, force: true });
  try {
    await buildRuntimeInto(staging.stagingRuntime, staging.stagingManifest, runtimeEdition);
    promoteStagedRuntime({
      stagingRuntime: staging.stagingRuntime,
      finalRuntime: join(buildDir, runtimeDirName),
      stagingManifest: staging.stagingManifest,
      finalManifest: join(buildDir, distributionManifestName),
    });
  } finally {
    rmSync(staging.stagingRoot, { recursive: true, force: true });
  }

  console.log(`[desktop-build] Bundled server runtime for native packaging (${runtimeEdition}).`);
  console.log('[desktop-build] Copied operator app dist for packaged startup.');
  console.log('[desktop-build] Exported packaged authority trust anchors.');
}

// ── Atomic staging + promotion ───────────────────────────────────────────────
function processAlive(pid) {
  try { process.kill(pid, 0); return true; } catch (error) { return error?.code === 'EPERM'; }
}

/** The staging layout: <build>/<runtime>.tmp-<pid>/{<runtime>/, <distribution manifest>}. */
export function runtimeStagingPaths(buildDir, runtimeDirName, distributionManifestName, pid = process.pid) {
  const stagingRoot = join(buildDir, `${runtimeDirName}.tmp-${pid}`);
  return {
    stagingRoot,
    // The runtime keeps its final directory NAME inside the staging root, so the distribution
    // manifest's portable relative paths (runtimeRoot, catalogPath, ...) are already correct.
    stagingRuntime: join(stagingRoot, runtimeDirName),
    stagingManifest: join(stagingRoot, distributionManifestName),
  };
}

/** Remove staging/backup directories left behind by a build that was killed (dead pid). */
export function removeStaleRuntimeStaging(buildDir, runtimeDirName, { isAlive = processAlive } = {}) {
  if (!existsSync(buildDir)) return [];
  const escaped = runtimeDirName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const pattern = new RegExp(`^${escaped}\\.(tmp|old)-(\\d+)$`);
  const removed = [];
  for (const name of readdirSync(buildDir)) {
    const match = pattern.exec(name);
    if (!match) continue;
    const pid = Number(match[2]);
    if (pid !== process.pid && isAlive(pid)) continue;
    rmSync(join(buildDir, name), { recursive: true, force: true });
    removed.push(name);
  }
  return removed;
}

/**
 * Swap a fully built staging runtime over the live one. The previous bundle is moved aside first
 * (a directory rename cannot replace a non-empty directory on Windows) and restored if the swap
 * fails, so a failed promotion never leaves desktop/build/<runtime> missing.
 */
export function promoteStagedRuntime({ stagingRuntime, finalRuntime, stagingManifest = null, finalManifest = null, pid = process.pid }) {
  if (!existsSync(stagingRuntime)) throw new Error(`staged runtime missing: ${stagingRuntime}`);
  const backup = `${finalRuntime}.old-${pid}`;
  rmSync(backup, { recursive: true, force: true });
  const hadPrevious = existsSync(finalRuntime);
  if (hadPrevious) renameSync(finalRuntime, backup);
  let promoted = false;
  try {
    renameSync(stagingRuntime, finalRuntime);
    promoted = true;
    if (stagingManifest && finalManifest && existsSync(stagingManifest)) renameSync(stagingManifest, finalManifest);
  } catch (error) {
    if (promoted) renameSync(finalRuntime, stagingRuntime);
    if (hadPrevious) renameSync(backup, finalRuntime);
    throw error;
  }
  // A locked file (Windows) may keep the old bundle around; the next build's
  // removeStaleRuntimeStaging() clears it.
  try { rmSync(backup, { recursive: true, force: true }); } catch { /* cleared by the next build */ }
}

// stamp-build.mjs (packaged mode) also drops a copy of the stamp into desktop/build/runtime — the
// LIVE bundle, which an in-progress build must not touch until it is promoted. Restore that file
// (or its absence) exactly as it was; this build writes its own copy into the staging runtime.
function runStampBuild() {
  const liveRuntime = join(rootDir, 'desktop', 'build', 'runtime');
  const liveStamp = join(liveRuntime, 'solomon-build.json');
  const liveRuntimeExisted = existsSync(liveRuntime);
  const previousStamp = existsSync(liveStamp) ? readFileSync(liveStamp) : null;
  try {
    execFileSync(process.execPath, [join(rootDir, 'scripts', 'stamp-build.mjs'), 'packaged'], {
      stdio: 'inherit',
      cwd: rootDir,
    });
  } finally {
    if (previousStamp) writeFileSync(liveStamp, previousStamp);
    else if (!liveRuntimeExisted) rmSync(liveRuntime, { recursive: true, force: true });
    else rmSync(liveStamp, { force: true });
  }
}

async function buildRuntimeInto(runtimeOutDir, distributionManifestPath, runtimeEdition) {
  const platformNativeBindings = resolvePlatformNativeBindings();
  mkdirSync(join(runtimeOutDir, 'server'), { recursive: true });
  mkdirSync(join(runtimeOutDir, 'app'), { recursive: true });
  mkdirSync(join(runtimeOutDir, 'templates'), { recursive: true });

  // Server-owned static assets read from disk at runtime (the CRM wall's committed offline
  // OSM basemap). The bundled server resolves them beside index.mjs (crm-wall-basemap.ts),
  // so they must travel with it — without this copy the packaged wall has no geography.
  const serverAssetsDir = join(rootDir, 'server', 'assets');
  if (existsSync(serverAssetsDir)) cpSync(serverAssetsDir, join(runtimeOutDir, 'server', 'assets'), { recursive: true });

  await esbuild({
    entryPoints: [serverEntry],
    outfile: join(runtimeOutDir, 'server', 'index.mjs'),
    bundle: true,
    format: 'esm',
    platform: 'node',
    target: 'node22',
    minify: true,
    legalComments: 'none',
    sourcemap: false,
    // fsevents is an optional native Playwright watcher. Keep its native module
    // outside esbuild and relocate the exact installed package beside the bundle.
    // playwright/playwright-core CANNOT be bundled: playwright-core require()s its own package.json
    // at load time, and that file does not exist inside the esbuild output — bundling it crashed the
    // packaged backend at startup with MODULE_NOT_FOUND. It is loaded lazily (see
    // playwright-browser-runtime.ts) so marking it external leaves an import that only resolves if
    // browser observation is actually used, instead of a hard startup dependency for the whole server.
    external: [
      'fsevents', 'playwright', 'playwright-core',
      '@duckdb/node-api', '@duckdb/node-bindings',
      '@lancedb/lancedb', 'apache-arrow', 'reflect-metadata',
      ...platformNativeBindings,
      // sharp is a native libvips addon; its platform-specific .node binary cannot
      // be bundled. Keep it external and relocate its native closure below.
      'sharp',
      // manifold-3d ships a WebAssembly binary (manifold.wasm) that esbuild cannot inline; it is
      // loaded lazily via require.resolve('manifold-3d/manifold.js') + dynamic import('manifold-3d')
      // in fabrication-manifold.ts. Keep the package (and its condition-free subpath) external so the
      // .wasm is not bundled, then relocate the installed package beside the bundle (see below).
      'manifold-3d', 'manifold-3d/manifold.js',
    ],
    banner: {
      // ESM bundle shim: the bundled server pulls in CJS-style deps (the TypeScript
      // compiler, PDFKit) that reference require/__filename/__dirname. In an ESM
      // bundle those globals do not exist, so define them at module scope or the
      // packaged backend throws `__filename is not defined` on boot.
      js: "import { createRequire as __solomonCreateRequire } from 'node:module'; import { fileURLToPath as __solomonFileURLToPath } from 'node:url'; import { dirname as __solomonDirname } from 'node:path'; const require = __solomonCreateRequire(import.meta.url); const __filename = __solomonFileURLToPath(import.meta.url); const __dirname = __solomonDirname(__filename);",
    },
  });

  await esbuild({
    entryPoints: [workerEntry],
    outfile: join(runtimeOutDir, 'server', 'worker.mjs'),
    bundle: true,
    format: 'esm',
    platform: 'node',
    target: 'node22',
    minify: true,
    legalComments: 'none',
    sourcemap: false,
    external: [
      'fsevents', 'playwright', 'playwright-core',
      '@duckdb/node-api', '@duckdb/node-bindings',
      '@lancedb/lancedb', 'apache-arrow', 'reflect-metadata',
      ...platformNativeBindings,
      'sharp',
      // See index.mjs esbuild above: manifold-3d carries a .wasm binary and is loaded lazily,
      // so it stays external here too and is relocated beside the bundle below.
      'manifold-3d', 'manifold-3d/manifold.js',
    ],
    banner: {
      js: "import { createRequire as __solomonCreateRequire } from 'node:module'; import { fileURLToPath as __solomonFileURLToPath } from 'node:url'; import { dirname as __solomonDirname } from 'node:path'; const require = __solomonCreateRequire(import.meta.url); const __filename = __solomonFileURLToPath(import.meta.url); const __dirname = __solomonDirname(__filename);",
    },
  });

  // These packages are intentionally external to the esbuild bundle because Playwright
  // resolves package metadata and browser assets relative to its own installation. Relocate
  // the server-owned runtime dependencies beside index.mjs so the lazy import resolves in a
  // packaged install as well as a developer checkout.
  for (const packageName of ['playwright', 'playwright-core']) {
    const source = join(rootDir, 'server', 'node_modules', packageName);
    assertExists(source, `Server ${packageName} runtime dependency`);
    cpSync(source, join(runtimeOutDir, 'server', 'node_modules', packageName), { recursive: true });
  }

  // LanceDB and DuckDB are native local-first stores. Keep their platform
  // binaries outside esbuild and relocate this build host's platform binding
  // (resolveInstalledNativeBinding, above) plus the deterministic JavaScript
  // dependencies beside the packaged server.
  const nativeRuntimePackages = [
    '@duckdb/node-api', '@duckdb/node-bindings',
    '@lancedb/lancedb', 'apache-arrow', 'reflect-metadata',
    ...platformNativeBindings,
  ];
  const copiedNativePackages = new Set();
  for (const packageName of nativeRuntimePackages) copyRuntimePackage(packageName, join(runtimeOutDir, 'server', 'node_modules'), copiedNativePackages);

  // manifold-3d is the Apache-2.0 in-process WASM CSG kernel used by fabrication-manifold.ts. It is
  // external to the esbuild bundle (above) because it ships manifold.wasm and is loaded lazily via
  // require.resolve('manifold-3d/manifold.js'). Relocate the WHOLE installed package — the recursive
  // copyRuntimePackage helper carries manifold.wasm and manifold-3d's own dependencies with it — into
  // the same node_modules the runtime require.resolve expects. Marked optional (like sharp's @img/*
  // binaries) so a build host without it installed does not hard-fail the build; when present, it ships.
  copyRuntimePackage('manifold-3d', join(runtimeOutDir, 'server', 'node_modules'), copiedNativePackages, true);

  const fseventsSource = join(rootDir, 'server', 'node_modules', 'fsevents');
  if (existsSync(fseventsSource)) cpSync(fseventsSource, join(runtimeOutDir, 'server', 'node_modules', 'fsevents'), { recursive: true });

  // sharp's native closure (addon + libvips + JS deps) so `import sharp` resolves
  // from the bundled runtime instead of crashing the backend on boot.
  copySharpRuntimeClosure(join(runtimeOutDir, 'server', 'node_modules'));

  removePackageCommandShims(join(runtimeOutDir, 'server', 'node_modules'));
  assertNoAbsoluteSymlinks(join(runtimeOutDir, 'server', 'node_modules'));

  cpSync(appDistDir, join(runtimeOutDir, 'app', 'dist'), { recursive: true });
  // The Godot project is part of the product runtime, not a developer-checkout
  // assumption. The executable remains an explicit host dependency, but the
  // validated project, scripts, and toolchain contract relocate with Solomon.
  const godotProject = join(rootDir, 'godot', 'solomon-twin-renderer');
  const godotContracts = join(rootDir, 'contracts', 'godot-twin-renderer');
  assertExists(join(godotProject, 'project.godot'), 'Godot Twin Renderer project');
  assertExists(join(godotContracts, 'toolchain.json'), 'Godot toolchain contract');
  cpSync(godotProject, join(runtimeOutDir, 'godot', 'solomon-twin-renderer'), { recursive: true });
  cpSync(godotContracts, join(runtimeOutDir, 'contracts', 'godot-twin-renderer'), { recursive: true });
  cpSync(engineCatalogPath, join(runtimeOutDir, 'contracts', 'solomon-engine-catalog.json'));
  // Curated, source-backed specialist corpus. These are real Solomon runbooks
  // and installed upstream engine documents, not generated placeholder prose.
  // They remain plain files in the package and are indexed into each engine's
  // tenant-isolated LanceDB/DuckDB shard on first startup.
  const expertiseDocuments = {
    conductor: ['docs/TRUTH_BOUNDARIES.md'],
    evidence: ['docs/EVIDENCE_SOURCE_BACKED_ANSWERS.md'],
    codegen: ['docs/CODEGEN_FLAGSHIP_RUNBOOK.md'],
    titan: ['docs/TITAN_VIDEO_ENGINE_RUNBOOK.md'],
    fabrication: ['docs/FABRICATION_FLAGSHIP_RUNBOOK.md'],
    godot: ['docs/adr/ADR-0001-godot-twin-renderer.md'],
    openaleph: ['docs/OPENALEPH_ENGINE_RUNBOOK.md'],
    sandbox: ['docs/SANDBOX_ENGINE_RUNBOOK.md'],
    'digital-twin': ['docs/DIGITAL_TWIN_ENGINE.md', 'docs/PROJECT_TWIN_FLAGSHIP_RUNBOOK.md'],
  };
  for (const [engineId, documents] of Object.entries(expertiseDocuments)) for (const relativePath of documents) {
    const source = join(rootDir, relativePath);
    assertExists(source, `Engine expertise document ${relativePath}`);
    const destination = join(runtimeOutDir, 'knowledge-foundation', engineId, relativePath.replaceAll('/', '__'));
    mkdirSync(dirname(destination), { recursive:true });
    cpSync(source, destination);
  }
  // The Open3D Python package remains a managed host runtime like Blender and
  // FreeCAD. Ship Solomon's bounded worker beside the bundled server so the
  // packaged runtime never depends on a developer-checkout source path.
  const open3dWorker = join(rootDir, 'server', 'voice-sidecar', 'open3d_spatial_worker.py');
  assertExists(open3dWorker, 'Open3D spatial worker');
  cpSync(open3dWorker, join(runtimeOutDir, 'server', 'open3d_spatial_worker.py'));
  const blenderTitanWorker = join(rootDir, 'server', 'voice-sidecar', 'blender_titan_worker.py');
  assertExists(blenderTitanWorker, 'Blender Titan worker');
  cpSync(blenderTitanWorker, join(runtimeOutDir, 'server', 'blender_titan_worker.py'));
  // The authored-scene runner: executes a model-written Blender script inside the macOS sandbox (blender-authoring-lane.ts).
  const blenderAuthoredRunner = join(rootDir, 'server', 'voice-sidecar', 'blender_authored_runner.py');
  assertExists(blenderAuthoredRunner, 'Blender authored-scene runner');
  cpSync(blenderAuthoredRunner, join(runtimeOutDir, 'server', 'blender_authored_runner.py'));
  // Studio projects drive Blender headless through the game-asset worker (studio-project/recipes.ts finds it
  // beside the bundled server). Without it the packaged app's Blender step fails with "worker not on this machine".
  const blenderGameAssetWorker = join(rootDir, 'server', 'voice-sidecar', 'blender_game_asset_worker.py');
  assertExists(blenderGameAssetWorker, 'Blender game-asset worker');
  cpSync(blenderGameAssetWorker, join(runtimeOutDir, 'server', 'blender_game_asset_worker.py'));
  // DimOS was installed but its MCP/skill bridges were omitted from the app,
  // leaving the packaged runtime to report DIMOS_MCP_UNAVAILABLE while the UI
  // misleadingly displayed "DIMOS registered".
  for (const bridgeName of ['dimos_mcp_server.py', 'dimos_skills.py', 'dimos_gaze.py']) {
    const source = join(rootDir, 'server', 'voice-sidecar', bridgeName);
    assertExists(source, `DimOS bridge ${bridgeName}`);
    cpSync(source, join(runtimeOutDir, 'server', bridgeName));
  }
  for (const workerName of ['ltx_video_worker.py', 'comfy_ltx_worker.py', 'wan_vace_worker.py', 'acquire_video_model.py']) {
    const source = join(rootDir, 'server', 'voice-sidecar', workerName);
    assertExists(source, `Sovereign video worker ${workerName}`);
    cpSync(source, join(runtimeOutDir, 'server', workerName));
  }
  for (const workerName of ['mediapipe_task_context.py', 'river_routing_worker.py']) {
    const source = join(rootDir, 'server', 'voice-sidecar', workerName);
    assertExists(source, `Local knowledge worker ${workerName}`);
    cpSync(source, join(runtimeOutDir, 'server', workerName));
  }
  // Heavy upstream inference repositories and model weights are managed worker
  // dependencies, not generated repository artifacts and not desktop payload.
  // The packaged bootstrap script acquires exact pinned revisions into the
  // worker-owned state root when the operator explicitly installs a profile.
  const brandConfig = editionBrandConfig(JSON.parse(readFileSync(brandConfigPath, 'utf8')), runtimeEdition);
  writeFileSync(join(runtimeOutDir, 'brand-config.json'), JSON.stringify(brandConfig, null, 2), 'utf8');
  cpSync(envTemplatePath, join(runtimeOutDir, 'templates', '.env.example'));
  mkdirSync(join(runtimeOutDir, 'scripts'), { recursive: true });
  cpSync(join(rootDir, 'scripts', 'solomon-bootstrap-video-runtime.mjs'), join(runtimeOutDir, 'scripts', 'solomon-bootstrap-video-runtime.mjs'));
  cpSync(join(rootDir, 'scripts', 'solomon-bootstrap-sovereign-services.mjs'), join(runtimeOutDir, 'scripts', 'solomon-bootstrap-sovereign-services.mjs'));
  // Knowledge-library provisioning chain (the consent-gated ~24 GB "pack" download). ensureKnowledgeBase()
  // in main.mjs spawns these from runtimeBundleRoot()/scripts; the field contract drives routing + the
  // presence gate, so it relocates with them (knowledge-index.ts / knowledge-provision.mjs resolve it there).
  cpSync(join(rootDir, 'scripts', 'solomon-bootstrap-corpus.mjs'), join(runtimeOutDir, 'scripts', 'solomon-bootstrap-corpus.mjs'));
  cpSync(join(rootDir, 'scripts', 'solomon-extract-knowledge.mjs'), join(runtimeOutDir, 'scripts', 'solomon-extract-knowledge.mjs'));
  cpSync(join(rootDir, 'scripts', 'solomon-index-knowledge.mjs'), join(runtimeOutDir, 'scripts', 'solomon-index-knowledge.mjs'));
  // Seeded fields (knowledge-provision.mjs SEEDED_FIELDS): the seed script resolves its payload at
  // scripts/../knowledge-seeds/<field>, so both ship together or the seed stage fails in the packaged app.
  cpSync(join(rootDir, 'scripts', 'seed-agentic-engineering-corpus.mjs'), join(runtimeOutDir, 'scripts', 'seed-agentic-engineering-corpus.mjs'));
  cpSync(join(rootDir, 'knowledge-seeds', 'agentic-engineering'), join(runtimeOutDir, 'knowledge-seeds', 'agentic-engineering'), { recursive: true });
  cpSync(join(rootDir, 'contracts', 'knowledge-fields.json'), join(runtimeOutDir, 'contracts', 'knowledge-fields.json'));
  // First-run node installer script steps (installer/nodes.json → desktop/node-installer.mjs runs them from
  // runtimeBundleRoot()/scripts). gods-eye-setup resolves its patch at scripts/../tools/gods-eye/, so both ship.
  cpSync(join(rootDir, 'scripts', 'gods-eye-setup.mjs'), join(runtimeOutDir, 'scripts', 'gods-eye-setup.mjs'));
  // gods-eye-setup invokes npm through this shared, cross-platform helper. Keep the relative scripts/lib
  // path intact in the packaged runtime or first use fails before it can inspect/update the checkout.
  mkdirSync(join(runtimeOutDir, 'scripts', 'lib'), { recursive: true });
  cpSync(join(rootDir, 'scripts', 'lib', 'npm-command.mjs'), join(runtimeOutDir, 'scripts', 'lib', 'npm-command.mjs'));
  cpSync(join(rootDir, 'tools', 'gods-eye', 'solomon-gods-eye.patch'), join(runtimeOutDir, 'tools', 'gods-eye', 'solomon-gods-eye.patch'));
  cpSync(join(rootDir, 'scripts', 'solomon-searxng-native-setup.mjs'), join(runtimeOutDir, 'scripts', 'solomon-searxng-native-setup.mjs'));

  // Write build stamp — must run before exportAuthorityBootstrap so the stamp
  // is available when the bundled server reads solomon-build.json at startup.
  runStampBuild();
  const buildStamp = readDeterministicBuildStamp();
  writeFileSync(join(runtimeOutDir, 'solomon-build.json'), JSON.stringify(buildStamp, null, 2), 'utf8');

  await exportAuthorityBootstrap(buildStamp, runtimeOutDir);
  sanitizePackagedRuntime(runtimeOutDir);
  // PDFKit is bundled into server/index.mjs, and its standard-font loader resolves
  // AFM/ICC assets relative to that bundle as server/data/*. Keep customer runtime
  // data out of the package, then restore only PDFKit's immutable allowlisted data.
  cpSync(pdfkitDataDir, join(runtimeOutDir, 'server', 'data'), { recursive: true });
  cpSync(pdfkitLicensePath, join(runtimeOutDir, 'server', 'PDFKIT-LICENSE'));
  // Chrome connector fingerprint, inside the runtime payload: the runtime update manifest generated below
  // pins its tree hash, and the packaged app checks the bundled connector against both before it refreshes
  // the folder Chrome loaded (desktop/chrome-extension-update.mjs).
  mkdirSync(join(runtimeOutDir, 'chrome-connector'), { recursive: true });
  writeFileSync(
    join(runtimeOutDir, 'chrome-connector', INTEGRITY_FILE),
    `${JSON.stringify(buildExtensionIntegrity({ extensionDir: join(rootDir, 'extensions', 'solomon-google-browser'), nativeHostPath: join(rootDir, 'desktop', 'chrome-native-host.mjs') }), null, 2)}\n`,
    'utf8',
  );

  writeFileSync(
    join(runtimeOutDir, 'runtime-manifest.json'),
    JSON.stringify(
      {
        builtAt: buildStamp.builtAt,
        buildId: buildStamp.buildId,
        serverEntry: 'server/index.mjs',
        frontendDist: 'app/dist',
        runtimeEdition,
        displayName: brandConfig.productName,
        defaultRuntimeSurface: runtimeEdition === 'FABRICATION_ONLY' ? 'operator' : 'merchant',
        engineInstallation: {
          catalog: 'contracts/solomon-engine-catalog.json',
          defaultProfile: runtimeEdition === 'FABRICATION_ONLY' ? 'ADVANCED_CUSTOM' : 'DEFAULT_FULL',
          ownershipModel: 'SOLOMON_OWNED_CAPABILITIES_WITH_MANAGED_DEPENDENCIES',
          advancedSelectionAvailable: true,
          hardwareDegradationMustBeExplicit: true,
        },
        bundledCapabilities: {
          sovereignWorker: 'server/worker.mjs',
          godotRendererProject: 'godot/solomon-twin-renderer',
          godotToolchainContract: 'contracts/godot-twin-renderer/toolchain.json',
          open3dSpatialWorker: 'server/open3d_spatial_worker.py',
          blenderTitanWorker: 'server/blender_titan_worker.py',
          blenderAuthoredRunner: 'server/blender_authored_runner.py',
          blenderGameAssetWorker: 'server/blender_game_asset_worker.py',
          ltxVideoWorker: 'server/ltx_video_worker.py',
          comfyLtxWorker: 'server/comfy_ltx_worker.py',
          wanVaceWorker: 'server/wan_vace_worker.py',
          videoModelAcquirer: 'server/acquire_video_model.py',
          mediaPipeTaskContext: 'server/mediapipe_task_context.py',
          riverRoutingChallenger: 'server/river_routing_worker.py',
          videoEngineSources: 'managed-by-video-runtime-bootstrap',
          videoRuntimeBootstrap: 'scripts/solomon-bootstrap-video-runtime.mjs',
          playwrightServerRuntime: 'server/index.mjs',
          lanceDbRuntime: 'server/node_modules/@lancedb/lancedb',
          duckDbRuntime: 'server/node_modules/@duckdb/node-api',
          sharpImageCodec: 'server/node_modules/sharp',
          pdfCertificateFontMetrics: 'server/data/Helvetica.afm',
        },
      },
      null,
      2,
    ),
    'utf8',
  );

  execFileSync(process.execPath, [join(__dirname, 'generate-runtime-update-manifest.mjs'), runtimeOutDir], {
    stdio: 'inherit',
    cwd: rootDir,
  });
  execFileSync(process.execPath, [join(__dirname, 'generate-distribution-package-manifest.mjs'), runtimeOutDir, distributionManifestPath], {
    stdio: 'inherit',
    cwd: rootDir,
  });
}

function isMainModule() {
  if (!process.argv[1]) return false;
  try {
    return realpathSync(fileURLToPath(import.meta.url)) === realpathSync(resolve(process.argv[1]));
  } catch {
    return false;
  }
}

if (isMainModule()) {
  main().catch((error) => {
    console.error('[desktop-build] Failed:', error);
    process.exit(1);
  });
}
