#!/usr/bin/env node
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import os from 'node:os';
import { resolveSolomonDevAssetRoot } from './lib/solomon-dev-assets.mjs';
import { resolveCad } from './lib/cad-candidates.mjs';
import { resolveSolomonMachineRuntimesDir, resolveSolomonPlaywrightBrowsersDir } from './lib/solomon-user-data.mjs';

const root = resolve(fileURLToPath(new URL('..', import.meta.url)));
const install = process.argv.includes('--install');
// --plan: print what --install would do (formulae, casks, clones, rough download size) and exit — nothing runs.
const planOnly = process.argv.includes('--plan');
// Friendly, actionable failures instead of raw Error stack traces.
function fail(message) { console.error(`[foundation] ✗ ${message}`); process.exit(1); }
// Machine-level engines live where desktop/main.mjs managedMachineRuntimeRoot() reads them (<appData>/solomon-desktop/
// runtimes, SOLOMON_MANAGED_RUNTIME_ROOT honoured, not moved by SOLOMON_USER_DATA_DIR); the browser runtime lives in the profile
// (<userData>/runtimes/playwright-browsers, SOLOMON_USER_DATA_DIR / PLAYWRIGHT_BROWSERS_PATH honoured — contract C4).
const runtimes = resolveSolomonMachineRuntimesDir();
const upstreams = resolveSolomonDevAssetRoot(root, '.solomon-upstreams', 'SOLOMON_UPSTREAM_ROOT');
/** Fetch one DimOS LFS archive (data/.lfs/<name>.tar.gz pointer) and unpack it under data/. */
async function fetchDimosLfsArchive(dimosRoot, name) {
  try {
    const pointer = readFileSync(join(dimosRoot, 'data', '.lfs', `${name}.tar.gz`), 'utf8');
    const oid = /oid sha256:([0-9a-f]{64})/.exec(pointer)?.[1];
    const size = Number(/size (\d+)/.exec(pointer)?.[1]);
    if (!oid || !size) return { ok: false, reason: 'not_an_lfs_pointer' };
    const batch = await fetch('https://github.com/dimensionalOS/dimos.git/info/lfs/objects/batch', {
      method: 'POST',
      headers: { accept: 'application/vnd.git-lfs+json', 'content-type': 'application/vnd.git-lfs+json' },
      body: JSON.stringify({ operation: 'download', transfers: ['basic'], objects: [{ oid, size }] }),
    }).then((r) => r.json());
    const href = batch?.objects?.[0]?.actions?.download?.href;
    if (!href) return { ok: false, reason: 'lfs_batch_no_href' };
    const bytes = Buffer.from(await (await fetch(href)).arrayBuffer());
    if (createHash('sha256').update(bytes).digest('hex') !== oid) return { ok: false, reason: 'checksum_mismatch' };
    const archive = join(os.tmpdir(), `dimos-${name}-${process.pid}.tar.gz`);
    writeFileSync(archive, bytes);
    const unpacked = run('tar', ['-xzf', archive, '-C', join(dimosRoot, 'data')], { visible: true });
    rmSync(archive, { force: true });
    return unpacked.ok ? { ok: true } : { ok: false, reason: 'unpack_failed' };
  } catch (error) {
    return { ok: false, reason: String(error?.message || error).slice(0, 120) };
  }
}

const dimos = join(upstreams, 'dimos');
const dimosPython = join(runtimes, 'dimos-venv', 'bin', 'python');
const playwrightBrowsers = resolveSolomonPlaywrightBrowsersDir();
const reportPath = join(root, 'artifacts', 'foundation', 'bootstrap-manifest.json');
const engineRoot = join(root, 'engines');
const sovereignSources = [
  { id: 'intelligence.openaleph', name: 'openaleph', url: 'https://github.com/openaleph/openaleph.git', sha: '189a0715f1f11a370db866370ba9e58b875fff6a' },
  { id: 'video.ltx', name: 'ltx-video', url: 'https://github.com/Lightricks/LTX-Video.git', sha: '4b2d053057623ddd4d0a1d3e9cd28890e9ef487f' },
  { id: 'video.cogvideox', name: 'videox-fun', url: 'https://github.com/aigc-apps/VideoX-Fun.git', sha: '248ab0ac0ebc48f0b4ae43ceb2d7ded24cc907bb' },
  { id: 'video.animatediff-controlnet', name: 'animatediff', url: 'https://github.com/guoyww/AnimateDiff.git', sha: 'e92bd5671ba62c0d774a32951453e328018b7c5b' },
  { id: 'video.animatediff-controlnet', name: 'controlnet', url: 'https://github.com/lllyasviel/ControlNet.git', sha: 'ed85cd1e25a5ed592f7d8178495b4483de0331bf' },
];
const engineCatalog = JSON.parse(readFileSync(join(root, 'contracts', 'solomon-engine-catalog.json'), 'utf8'));
const profileArg = process.argv.find((arg) => arg.startsWith('--profile='))?.split('=', 2)[1]?.trim().toUpperCase().replaceAll('-', '_');
const installProfile = profileArg === 'ADVANCED_CUSTOM' ? 'ADVANCED_CUSTOM' : 'DEFAULT_FULL';
const engineArg = process.argv.find((arg) => arg.startsWith('--engines='))?.slice('--engines='.length) ?? '';
const requestedEngineIds = new Set(engineArg.split(',').map((value) => value.trim()).filter(Boolean));
const knownEngineIds = new Set(engineCatalog.engines.map((engine) => engine.id));
const unknownEngineIds = [...requestedEngineIds].filter((id) => !knownEngineIds.has(id));
if (unknownEngineIds.length > 0) fail(`Unknown Solomon engine selection: ${unknownEngineIds.sort().join(', ')} (see contracts/solomon-engine-catalog.json)`);
const selectedEngineIds = new Set(engineCatalog.engines
  .filter((engine) => engine.required || installProfile === 'DEFAULT_FULL' || requestedEngineIds.has(engine.id))
  .map((engine) => engine.id));

function run(command, args, options = {}) {
  const result = spawnSync(command, args, {
    cwd: root, encoding: 'utf8', stdio: options.visible ? 'inherit' : 'pipe',
    timeout: options.timeoutMs ?? (options.visible ? undefined : 2_500),
    env: { ...process.env, ...(options.env ?? {}) },
  });
  return { ok: result.status === 0, status: result.status, stdout: String(result.stdout ?? '').trim(), stderr: String(result.stderr ?? '').trim() };
}

function executable(candidates) { return candidates.find(existsSync) ?? null; }
function version(command, args = ['--version']) {
  if (!command) return null;
  const result = run(command, args);
  return result.ok ? (result.stdout || result.stderr).split(/\r?\n/)[0].slice(0, 240) : null;
}
function toolVersion(name, command) {
  const args = name === 'go' ? ['version'] : name === 'adb' ? ['version'] : name === 'xcodebuild' ? ['-version'] : ['--version'];
  return version(command, args);
}

if (process.platform !== 'darwin') {
  // This bootstrap/inventory currently defines Solomon's macOS foundation only. On any
  // other host it did NOT run — report that as an honest self-skip (exit 2 = SKIP, the
  // repo convention in tests/run-all-status.ts) instead of a hard crash that the declared
  // proof matrix would otherwise count as a failure. The macOS path below is unchanged.
  console.log('SKIP foundation bootstrap/inventory: not macOS (Solomon foundation is defined for the macOS host only).');
  process.exit(2);
}
mkdirSync(runtimes, { recursive: true });

// Homebrew at its standard prefixes, else whatever `brew` is on PATH (a custom prefix — provision-all accepts that too).
function onPath(name) {
  const r = spawnSync('/bin/sh', ['-c', `command -v ${name}`], { encoding: 'utf8' });
  const found = r.status === 0 ? String(r.stdout).trim() : '';
  return found && existsSync(found) ? found : null;
}
// SOLOMON_BREW=<path> picks Homebrew explicitly; SOLOMON_BREW=none means "no Homebrew" (same contract as install.sh).
const brewOverride = (process.env.SOLOMON_BREW ?? '').trim();
const brew = brewOverride
  ? (brewOverride === 'none' ? null : brewOverride)
  : executable(['/opt/homebrew/bin/brew', '/usr/local/bin/brew']) ?? onPath('brew');
if ((install || planOnly) && !brew && !planOnly) fail('Homebrew is required for --install (compilers, cmake, Python). Install it from https://brew.sh, then re-run.');

// Approximate download sizes (GB) for the plan / disk estimate — casks and model repos dominate.
const CASK_GB = { blender: 1.0, 'openscad@snapshot': 0.1, freecad: 1.2 };
const SOURCE_GB = { openaleph: 0.3, 'ltx-video': 0.1, 'videox-fun': 0.1, animatediff: 0.1, controlnet: 0.1 };

if (install || planOnly) {
  // The DEFAULT_FULL profile keeps the complete toolchain. An ADVANCED_CUSTOM selection (what
  // `npm run provision` passes, scoped to the RAM-selected bundles) installs only a minimal base plus
  // what the selected engines need — an 8 GB Mac provisioning voice does not get rust/go/podman/casks.
  const formulae = new Set(installProfile === 'DEFAULT_FULL'
    ? ['cmake', 'ninja', 'rust', 'go', 'python@3.12', 'uv', 'podman', 'android-platform-tools', 'tesseract', 'sox', 'portaudio', 'jq', 'wget']
    : ['cmake', 'jq']);
  const formulaeByEngine = {
    // voice: whisper.cpp (cmake), the venv recipes (Python 3.12 + 3.13 for venv-pipecat, via uv), mic I/O.
    'voice.local': ['cmake', 'python@3.12', 'python@3.13', 'uv', 'portaudio', 'sox'],
    'guardrails.nemo': ['python@3.13', 'uv'],
    'reasoning.ollama': ['ollama'],
    'spatial.godot': ['godot'],
    'spatial.open3d': ['python@3.12', 'uv'],
    'spatial.dimos': ['python@3.12', 'uv'],
    'titan.ffmpeg': ['ffmpeg'],
  };
  // OpenSCAD, FreeCAD and Blender are macOS CASKS, not formulae — `brew install openscad`
  // pulls the deprecated Intel 2021.01 that FAILS Gatekeeper (empty bundle, cannot launch).
  // OpenSCAD must be the notarized arm64 snapshot. Install these via `brew install --cask`.
  const caskByEngine = {
    'titan.blender': ['blender'],
    'fabrication.openscad': ['openscad@snapshot'],
    'fabrication.freecad': ['freecad'],
  };
  const casks = new Set();
  for (const engineId of selectedEngineIds) {
    for (const formula of formulaeByEngine[engineId] ?? []) formulae.add(formula);
    for (const cask of caskByEngine[engineId] ?? []) casks.add(cask);
  }
  // Never touch what the operator already has: skip installed formulae/casks, and stop Homebrew from
  // upgrading installed formulae or their dependents as a side effect of installing new ones.
  const listed = (kind) => {
    if (!brew) return new Set();
    const r = run(brew, ['list', kind, '-1'], { timeoutMs: 60_000 });
    return new Set(r.ok ? r.stdout.split(/\r?\n/).map((l) => l.trim()).filter(Boolean) : []);
  };
  const haveFormulae = listed('--formula');
  const haveCasks = listed('--cask');
  const missingFormulae = [...formulae].filter((f) => !haveFormulae.has(f) && !haveFormulae.has(f.split('/').pop())).sort();
  const missingCasks = [...casks].filter((c) => !haveCasks.has(c)).sort();
  const clones = sovereignSources.filter((entry) => selectedEngineIds.has(entry.id)).map((entry) => entry.name);
  const estimateGb = missingCasks.reduce((sum, c) => sum + (CASK_GB[c] ?? 0.5), 0)
    + clones.reduce((sum, c) => sum + (SOURCE_GB[c] ?? 0.2), 0)
    + missingFormulae.length * 0.15
    + (selectedEngineIds.has('spatial.dimos') ? 4 : 0);
  console.log(`[foundation] profile ${installProfile}: ${selectedEngineIds.size} engine(s) selected`);
  console.log(`[foundation] formulae to install: ${missingFormulae.join(', ') || '(none — all present)'}${haveFormulae.size ? '   (already installed formulae are left as they are)' : ''}`);
  console.log(`[foundation] casks to install:    ${missingCasks.join(', ') || '(none)'}`);
  console.log(`[foundation] source clones:       ${clones.join(', ') || '(none)'}${selectedEngineIds.has('spatial.dimos') ? ' + DimOS (+ its Python environment)' : ''}`);
  console.log(`[foundation] estimated download:  ~${estimateGb.toFixed(1)} GB`);
  // HOMEBREW_NO_INSTALL_UPGRADE only protects the formulae NAMED on the command line: Homebrew still upgrades an
  // installed-but-outdated DEPENDENCY of a new formula (python, openssl, icu4c…), which can break the operator's
  // other tools. Name those up front and upgrade them only with explicit consent (M12).
  const upgradeConsent = process.env.SOLOMON_BREW_ALLOW_UPGRADE === '1';
  let wouldUpgrade = [];
  if (brew && missingFormulae.length > 0) {
    const deps = run(brew, ['deps', '--union', '--formula', ...missingFormulae], { timeoutMs: 180_000 });
    const outdated = run(brew, ['outdated', '--formula', '--quiet'], { timeoutMs: 180_000 });
    if (!deps.ok || !outdated.ok) {
      const why = `could not check which installed Homebrew formulae installing ${missingFormulae.join(' ')} would upgrade (\`brew ${!deps.ok ? 'deps' : 'outdated'}\` failed: ${(!deps.ok ? deps : outdated).stderr.split(/\r?\n/)[0] || 'no output'})`;
      if (planOnly) console.log(`[foundation] ⚠ ${why}`);
      else if (!upgradeConsent) fail(`${why}. Nothing was installed. Re-run when Homebrew works, or allow Homebrew to upgrade what it needs: SOLOMON_BREW_ALLOW_UPGRADE=1 npm run provision`);
    } else {
      const bare = (name) => name.split('/').pop();
      const needed = new Set(deps.stdout.split(/\s+/).filter(Boolean).map(bare));
      wouldUpgrade = [...new Set(outdated.stdout.split(/\s+/).filter(Boolean).map(bare))].filter((f) => needed.has(f)).sort();
    }
  }
  if (wouldUpgrade.length > 0) console.log(`[foundation] installed formulae Homebrew would UPGRADE as dependencies: ${wouldUpgrade.join(', ')}${upgradeConsent ? '   (allowed: SOLOMON_BREW_ALLOW_UPGRADE=1)' : '   (needs your consent: SOLOMON_BREW_ALLOW_UPGRADE=1)'}`);
  if (planOnly) process.exit(0);
  if (wouldUpgrade.length > 0 && !upgradeConsent) {
    fail(`installing ${missingFormulae.join(' ')} would make Homebrew upgrade formulae you already have: ${wouldUpgrade.join(', ')}. Nothing was installed. `
      + `Upgrade them yourself (brew upgrade ${wouldUpgrade.join(' ')}) or allow it for this run: SOLOMON_BREW_ALLOW_UPGRADE=1 npm run provision`);
  }
  const brewEnv = { HOMEBREW_NO_INSTALL_UPGRADE: '1', HOMEBREW_NO_INSTALLED_DEPENDENTS_CHECK: '1' };
  if (missingFormulae.length > 0) {
    const installed = run(brew, ['install', ...missingFormulae], { visible: true, env: brewEnv });
    if (!installed.ok) fail(`Homebrew could not install: ${missingFormulae.join(' ')} (output above). Fix that, then re-run npm run provision.`);
  }
  if (missingCasks.length > 0) {
    const installedCasks = run(brew, ['install', '--cask', ...missingCasks], { visible: true, env: brewEnv });
    if (!installedCasks.ok) fail(`Homebrew could not install the cask(s): ${missingCasks.join(' ')} (output above). Fix that, then re-run.`);
  }
  if (selectedEngineIds.has('spatial.dimos') && !existsSync(dimos)) {
    mkdirSync(upstreams, { recursive: true });
    const cloned = run('git', ['clone', 'https://github.com/dimensionalOS/dimos.git', dimos], { visible: true });
    if (!cloned.ok) fail('DimOS clone failed (network?) — re-run when github.com is reachable.');
  }
  const uv = executable(['/opt/homebrew/bin/uv', '/usr/local/bin/uv']);
  if (selectedEngineIds.has('spatial.dimos') && !uv) fail('uv is not installed (brew install uv), which DimOS needs.');
  if (selectedEngineIds.has('spatial.dimos') && !existsSync(dimosPython)) {
    const venv = run(uv, ['venv', '--python', '3.12', join(runtimes, 'dimos-venv')], { visible: true });
    if (!venv.ok) fail('DimOS Python 3.12 environment creation failed (output above).');
  }
  if (selectedEngineIds.has('spatial.dimos')) {
    const dimosInstall = run(uv, ['pip', 'install', '--python', dimosPython, '-e', `${dimos}[all,mapping,scene,dds,unitree-dds]`, 'mediapipe==0.10.31'], { visible: true });
    if (!dimosInstall.ok) fail('DimOS managed runtime installation failed (output above).');
    const mpDir = join(runtimes, 'dimos-venv', 'share', 'mediapipe'); mkdirSync(mpDir, { recursive: true });
    const mpModels = [
      ['face_landmarker.task','https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task','64184e229b263107bc2b804c6625db1341ff2bb731874b0bcc2fe6544e0bc9ff'],
      ['hand_landmarker.task','https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task','fbc2a30080c3c557093b5ddfc334698132eb341044ccee322ccf8bcf3607cde1'],
    ];
    for (const [name,url,sha] of mpModels) {
      const target=join(mpDir,name); let valid=existsSync(target) && createHash('sha256').update(readFileSync(target)).digest('hex')===sha;
      if (!valid) { const bytes=Buffer.from(await (await fetch(url)).arrayBuffer()); valid=createHash('sha256').update(bytes).digest('hex')===sha; if(valid) writeFileSync(target,bytes,{mode:0o600}); }
      if (!valid) fail(`MediaPipe ${name} checksum failed.`);
    }
  }
  // DimOS's YOLO pose weights (camera gaze for the addressee check) live in its Git LFS store.
  // Without git-lfs its get_data() cannot pull them, so fetch the archive its pointer names
  // straight from the LFS batch API, verify the pointer's SHA-256, and unpack it where get_data()
  // looks. Ultralytics weights are AGPL-3.0: they stay in DimOS's managed tree, arm's-length.
  if (selectedEngineIds.has('spatial.dimos') && !existsSync(join(dimos, 'data', 'models_yolo', 'yolo11n-pose.pt'))) {
    const fetched = await fetchDimosLfsArchive(dimos, 'models_yolo');
    if (!fetched.ok) console.warn(`[foundation] DimOS pose weights not fetched (${fetched.reason}); camera gaze stays unavailable until they are.`);
    else console.log('[foundation] DimOS pose weights (models_yolo) fetched and verified');
  }
  if (selectedEngineIds.has('browser.playwright')) {
    mkdirSync(playwrightBrowsers, { recursive: true });
    const browserInstall = run('npx', ['playwright', 'install', '--only-shell', 'chromium'], { visible: true, env: { PLAYWRIGHT_BROWSERS_PATH: playwrightBrowsers } });
    if (!browserInstall.ok) fail('Pinned Playwright Chromium installation failed (network?) — retry: npm --prefix server exec -- playwright install chromium');
  }
  mkdirSync(engineRoot, { recursive: true });
  for (const source of sovereignSources.filter((entry) => selectedEngineIds.has(entry.id))) {
    const destination = join(engineRoot, source.name);
    if (!existsSync(join(destination, '.git'))) {
      const cloned = run('git', ['clone', '--filter=blob:none', source.url, destination], { visible: true });
      if (!cloned.ok) fail(`${source.name} clone failed (network?) — re-run when github.com is reachable.`);
      const checkedOut = run('git', ['-C', destination, 'checkout', '--detach', source.sha], { visible: true });
      if (!checkedOut.ok) fail(`${source.name} pinned checkout ${source.sha.slice(0, 10)} failed.`);
    }
  }
  const ollama = executable(['/opt/homebrew/bin/ollama', '/usr/local/bin/ollama', '/Applications/Ollama.app/Contents/Resources/ollama']);
  if (selectedEngineIds.has('reasoning.ollama') && ollama) {
    const embedding = run(ollama, ['pull', 'nomic-embed-text'], { visible: true });
    if (!embedding.ok) fail('The local nomic-embed-text knowledge model failed to download (is Ollama running?).');
  }
  if (selectedEngineIds.has('intelligence.openaleph') && process.argv.includes('--start-services')) {
    const started = run('bash', [join(engineRoot, 'openaleph', 'bootstrap-solomon.sh')], { visible: true });
    if (!started.ok) fail('OpenAleph local services failed to bootstrap (output above).');
  }
}

const tools = {
  node: executable(['/opt/homebrew/bin/node', '/usr/local/bin/node', process.execPath]),
  python312: executable(['/opt/homebrew/bin/python3.12', '/usr/local/bin/python3.12']),
  uv: executable(['/opt/homebrew/bin/uv', '/usr/local/bin/uv']),
  ninja: executable(['/opt/homebrew/bin/ninja', '/usr/local/bin/ninja']),
  go: executable(['/opt/homebrew/bin/go', '/usr/local/bin/go']),
  godot: executable(['/opt/homebrew/bin/godot', '/Applications/Godot.app/Contents/MacOS/Godot']),
  blender: resolveCad('blender'),
  freecad: resolveCad('freecad'),
  openscad: resolveCad('openscad'),
  playwrightChromium: executable([
    join(playwrightBrowsers, 'chromium_headless_shell-1228', 'chrome-headless-shell-mac-arm64', 'chrome-headless-shell'),
  ]),
  adb: executable(['/opt/homebrew/bin/adb', '/usr/local/bin/adb']),
  podman: executable(['/opt/homebrew/bin/podman', '/usr/local/bin/podman']),
  docker: executable(['/usr/local/bin/docker', '/opt/homebrew/bin/docker', '/Applications/Docker.app/Contents/Resources/bin/docker']),
  xcodebuild: executable(['/Applications/Xcode.app/Contents/Developer/usr/bin/xcodebuild']),
};
let dimosSha = null;
if (existsSync(join(dimos, '.git'))) {
  const result = run('git', ['-C', dimos, 'rev-parse', 'HEAD']);
  dimosSha = result.ok ? result.stdout : null;
}
const sovereignSourceInventory = sovereignSources.map((source) => {
  const destination = join(engineRoot, source.name);
  const revision = existsSync(join(destination, '.git')) ? run('git', ['-C', destination, 'rev-parse', 'HEAD']) : { ok: false, stdout: '' };
  return { ...source, path: destination, present: existsSync(join(destination, '.git')), installedSha: revision.ok ? revision.stdout : null, pinned: revision.ok && revision.stdout === source.sha };
});
const priorPackage = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
const report = {
  schemaVersion: 'solomon-foundation-bootstrap-v1', generatedAt: new Date().toISOString(), mode: install ? 'install-and-inventory' : 'inventory-only',
  engineInstallation: {
    profile: installProfile,
    defaultProfile: engineCatalog.defaultProfile,
    selectedEngineIds: [...selectedEngineIds].sort(),
    requiredEngineIds: engineCatalog.engines.filter((engine) => engine.required).map((engine) => engine.id).sort(),
    advancedSelectionRequested: installProfile === 'ADVANCED_CUSTOM',
  },
  managedRuntimeRoot: runtimes, upstreamRoot: upstreams,
  tools: Object.fromEntries(Object.entries(tools).map(([name, command]) => [name, { present: Boolean(command), command, version: toolVersion(name, command) }])),
  runtimes: {
    dimos: { present: existsSync(join(runtimes, 'dimos-venv', 'bin', 'dimos')), sourcePresent: existsSync(dimos), pinnedSha: dimosSha, python: dimosPython },
    playwright: { present: existsSync(playwrightBrowsers), browserRoot: playwrightBrowsers, npmVersion: priorPackage.dependencies?.playwright ?? null },
    sovereignSources: sovereignSourceInventory,
  },
  manual: {
    fullXcode: tools.xcodebuild ? 'present' : 'interactive App Store/admin installation required',
    macosPermissions: 'Microphone, Accessibility, Screen Recording, and Automation require operator approval in System Settings.',
    signing: 'Developer ID identity, hardened-runtime signing, and notarization credentials require release-owner configuration.',
  },
};
mkdirSync(join(root, 'artifacts', 'foundation'), { recursive: true });
writeFileSync(reportPath, `${JSON.stringify(report, null, 2)}\n`);
console.log(`[foundation] ${install ? 'bootstrap completed' : 'inventory recorded'}: ${reportPath}`);
if (!install) console.log('[foundation] use --install to reconcile the full default profile, or --install --profile=advanced-custom --engines=id,id for a technical custom installation; protected macOS grants remain manual.');
