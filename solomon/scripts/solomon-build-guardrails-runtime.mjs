// Stage the packaged NeMo Guardrails runtime + policies into desktop/build so
// electron-builder copies them into Solomon.app (mission gate A, items 1-4).
//
//   desktop/build/guardrails-runtime/   solomon-guardrails (standalone arm64),
//                                        runtime-manifest.json, dependency-manifest.json,
//                                        checksums.json, LICENSE.nemo-guardrails,
//                                        third-party-notices/
//   desktop/build/guardrails-config/     config.yml, rails.co, prompts.yml, policies/,
//                                        colang/, evaluation/, policy-manifest.json
//
// The standalone executable is built separately by PyInstaller from the pinned
// python3.13 venv (.solomon-upstreams/venv-nemo). Data files are checksummed; the
// executable is verified by codesign (ad-hoc signing rewrites it), like the other
// packaged sidecars. Fail loudly — never silently ship an incomplete guardrail runtime.

import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolveSolomonDevAssetRoot, resolveSolomonDevFile } from './lib/solomon-dev-assets.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const UP = resolveSolomonDevAssetRoot(ROOT, '.solomon-upstreams', 'SOLOMON_UPSTREAM_ROOT');
const VENV = path.join(UP, 'venv-nemo');
// Keep the expensive standalone outside desktop/build: build-desktop-assets
// intentionally replaces that staging tree on every package build.
const GUARDRAILS_BUILD_ROOT = path.join(UP, '.build-cache', 'pyinstaller-nemo');
const STANDALONE = process.env.SOLOMON_NEMO_STANDALONE
  ? resolveSolomonDevFile(ROOT, process.env.SOLOMON_NEMO_STANDALONE, 'SOLOMON_NEMO_STANDALONE')
  : path.join(GUARDRAILS_BUILD_ROOT, 'dist', 'solomon-guardrails');
const SRC_CONFIG = path.join(ROOT, 'server', 'guardrails-config');
const OUT_RUNTIME = path.join(ROOT, 'desktop', 'build', 'guardrails-runtime');
const OUT_CONFIG = path.join(ROOT, 'desktop', 'build', 'guardrails-config');

const NEMO_VERSION = '0.23.0';
const NEMO_SHA = '1f8835a7269a76e3b2c54fe31b8ec985fe5ea453';
const WHEEL_SHA256 = '91106c9718748fd760e873dd872915c6ed15d15c80300d538c8a1f4024eff92a';

function fail(msg) { console.error(`[guardrails-build] FAIL ${msg}`); process.exit(1); }
function log(msg) { console.log(`[guardrails-build] ${msg}`); }
function sha256(file) { return createHash('sha256').update(readFileSync(file)).digest('hex'); }
function pyVersion() { const r = spawnSync(path.join(VENV, 'bin', 'python'), ['--version'], { encoding: 'utf8' }); return (r.stdout || r.stderr || '').trim(); }

function buildStandaloneIfNeeded() {
  if (existsSync(STANDALONE)) return;
  const pyinstaller = path.join(VENV, 'bin', 'pyinstaller');
  const sidecar = path.join(ROOT, 'server', 'voice-sidecar', 'nemo_guardrails_sidecar.py');
  if (!existsSync(pyinstaller)) fail(`pinned NeMo build environment missing (${pyinstaller})`);
  if (!existsSync(sidecar)) fail(`guardrails sidecar source missing (${sidecar})`);
  const buildRoot = GUARDRAILS_BUILD_ROOT;
  mkdirSync(path.join(buildRoot, 'dist'), { recursive: true });
  log('standalone absent; building the pinned NeMo sidecar with PyInstaller');
  const built = spawnSync(pyinstaller, [
    '--onefile', '--name', 'solomon-guardrails',
    '--collect-all', 'nemoguardrails',
    '--collect-all', 'fastembed',
    '--collect-all', 'onnxruntime',
    '--distpath', path.join(buildRoot, 'dist'),
    '--workpath', path.join(buildRoot, 'work'),
    '--specpath', buildRoot,
    sidecar,
  ], { cwd: ROOT, stdio: 'inherit', env: { ...process.env, NEMO_GUARDRAILS_NO_USAGE_STATS: '1', DO_NOT_TRACK: '1' } });
  if (built.status !== 0 || !existsSync(STANDALONE)) fail(`standalone guardrails build failed (${built.status ?? 'no exit status'})`);
}

if (process.platform !== 'darwin') { log('SKIP: not macOS'); process.exit(0); }
buildStandaloneIfNeeded();

// Fresh staging dirs.
for (const d of [OUT_RUNTIME, OUT_CONFIG]) { rmSync(d, { recursive: true, force: true }); mkdirSync(d, { recursive: true }); }
mkdirSync(path.join(OUT_RUNTIME, 'third-party-notices'), { recursive: true });
mkdirSync(path.join(OUT_CONFIG, 'policies'), { recursive: true });
mkdirSync(path.join(OUT_CONFIG, 'colang'), { recursive: true });
mkdirSync(path.join(OUT_CONFIG, 'evaluation'), { recursive: true });

// 1) Executable.
const exeOut = path.join(OUT_RUNTIME, 'solomon-guardrails');
copyFileSync(STANDALONE, exeOut);
spawnSync('chmod', ['755', exeOut]);
const exeArch = (spawnSync('lipo', ['-archs', exeOut], { encoding: 'utf8' }).stdout || spawnSync('file', [exeOut], { encoding: 'utf8' }).stdout || '').trim();
const exeSize = statSync(exeOut).size;
log(`staged executable (${(exeSize / 1e6).toFixed(0)} MB, arch: ${exeArch})`);

// 2) Config + policies + colang + evaluation.
const configFiles = ['config.yml', 'rails.co', 'prompts.yml'];
for (const f of configFiles) { if (!existsSync(path.join(SRC_CONFIG, f))) fail(`missing config ${f}`); copyFileSync(path.join(SRC_CONFIG, f), path.join(OUT_CONFIG, f)); }
const copyTree = (srcDir, dstDir) => { if (!existsSync(srcDir)) return; for (const name of readdirSync(srcDir)) { const s = path.join(srcDir, name); if (statSync(s).isDirectory()) { mkdirSync(path.join(dstDir, name), { recursive: true }); copyTree(s, path.join(dstDir, name)); } else { copyFileSync(s, path.join(dstDir, name)); } } };
copyTree(path.join(SRC_CONFIG, 'policies'), path.join(OUT_CONFIG, 'policies'));
copyTree(path.join(SRC_CONFIG, 'colang'), path.join(OUT_CONFIG, 'colang'));
copyTree(path.join(SRC_CONFIG, 'evaluation'), path.join(OUT_CONFIG, 'evaluation'));

// 3) Licenses / notices.
const distInfo = path.join(VENV, 'lib', 'python3.13', 'site-packages', `nemoguardrails-${NEMO_VERSION}.dist-info`);
const licSrc = path.join(distInfo, 'LICENSE-Apache-2.0.txt');
if (existsSync(licSrc)) copyFileSync(licSrc, path.join(OUT_RUNTIME, 'LICENSE.nemo-guardrails'));
else writeFileSync(path.join(OUT_RUNTIME, 'LICENSE.nemo-guardrails'), 'NeMo Guardrails — Apache-2.0 (see https://github.com/NVIDIA-NeMo/Guardrails/blob/v0.23.0/LICENSE.md)\n');

// 4) Dependency manifest (pip freeze — audit record; the onefile embeds these).
const freeze = spawnSync(path.join(VENV, 'bin', 'pip'), ['freeze'], { encoding: 'utf8' }).stdout || '';
const deps = freeze.split('\n').map((l) => l.trim()).filter(Boolean);
// Third-party notices (non-empty so it survives packaging). Summarize embedded deps + licenses.
writeFileSync(path.join(OUT_RUNTIME, 'third-party-notices', 'NOTICES.txt'),
  [`Solomon packaged NeMo Guardrails — third-party notices`,
    `NeMo Guardrails ${NEMO_VERSION} (Apache-2.0) — https://github.com/NVIDIA-NeMo/Guardrails/tree/v${NEMO_VERSION}`,
    `Bundled via PyInstaller onefile; the following Python distributions are embedded (see dependency-manifest.json for exact pins):`,
    ...deps.map((d) => `  - ${d}`),
    ``, `Each distribution remains under its own upstream license. No weights or models are bundled; the reasoner (Ollama) is an external local dependency contacted only over loopback.`,
  ].join('\n'));
writeFileSync(path.join(OUT_RUNTIME, 'dependency-manifest.json'), JSON.stringify({
  packagedBy: 'PyInstaller onefile (standalone arm64)', python: pyVersion(),
  nemoguardrails: NEMO_VERSION, upstreamSha: NEMO_SHA, wheelSha256: WHEEL_SHA256, license: 'Apache-2.0',
  dependencyCount: deps.length, dependencies: deps,
}, null, 2));

// 5) Policy manifest (item 2) — digests + enabled stages + modes + model profile.
const policies = JSON.parse(readFileSync(path.join(OUT_CONFIG, 'policies', 'rail-policies.json'), 'utf8'));
const configDigests = {};
for (const rel of ['config.yml', 'rails.co', 'prompts.yml', 'policies/rail-policies.json', 'evaluation/qualification-thresholds.json']) {
  const abs = path.join(OUT_CONFIG, rel);
  if (existsSync(abs)) configDigests[rel] = `sha256:${sha256(abs)}`;
}
const policyManifest = {
  policyVersion: policies.policyVersion, schemaVersion: policies.schemaVersion,
  deterministicPolicyVersion: policies.deterministicPolicyVersion,
  enabledStages: Object.keys(policies.stages),
  modePerStage: Object.fromEntries(Object.entries(policies.stages).map(([k, v]) => [k, { deterministic: v.deterministicMode, semantic: v.semanticMode }])),
  modelProfileId: 'guardrail-ollama-unbenchmarked-v1',
  allowedOllamaOrigins: policies.modelProfile.allowedOrigins,
  telemetryState: 'DISABLED', contentCaptureState: 'DISABLED',
  packageVersion: NEMO_VERSION, upstreamSha: NEMO_SHA,
  buildTimestamp: process.env.SOLOMON_BUILD_TIMESTAMP || 'unset',
  fileDigests: configDigests,
};
writeFileSync(path.join(OUT_CONFIG, 'policy-manifest.json'), JSON.stringify(policyManifest, null, 2));

// 6) Runtime manifest (item 4 handshake source of truth).
writeFileSync(path.join(OUT_RUNTIME, 'runtime-manifest.json'), JSON.stringify({
  runtime: 'nemo-guardrails-standalone', strategy: 'PYINSTALLER_ONEFILE',
  nemoVersion: NEMO_VERSION, upstreamSha: NEMO_SHA, python: pyVersion(),
  executable: 'solomon-guardrails', executableArch: exeArch, executableSizeBytes: exeSize,
  executableSha256: sha256(exeOut), engine: 'LLMRails', license: 'Apache-2.0',
  policyVersion: policies.policyVersion, telemetry: 'DISABLED', contentCapture: 'DISABLED',
}, null, 2));

// 7) Checksums for DATA files only (executable verified by codesign after ad-hoc sign).
const checksums = {};
const walk = (dir, base) => { for (const name of readdirSync(dir)) { const abs = path.join(dir, name); const rel = path.join(base, name); if (statSync(abs).isDirectory()) walk(abs, rel); else if (name !== 'checksums.json' && name !== 'runtime-manifest.json') checksums[rel] = sha256(abs); } };
walk(OUT_CONFIG, '');
writeFileSync(path.join(OUT_RUNTIME, 'checksums.json'), JSON.stringify(checksums, null, 2));

log(`staged config (${Object.keys(checksums).length} checksummed files) + policy-manifest + runtime-manifest`);
log(`DONE → ${path.relative(ROOT, OUT_RUNTIME)} + ${path.relative(ROOT, OUT_CONFIG)}`);
