#!/usr/bin/env node
// DEVICE-ADAPTIVE FULL PROVISION — bring up EVERY part of Solomon on a fresh machine, scaled to the
// hardware it's on.  `npm run provision` (or `./install.sh --full`).
//
// A clone carries the code + the tracked recipe (docs/provisioning/*), but NOT the OSS source trees,
// Python venvs, and model weights that the voice/media/geo engines build from. This orchestrates the
// EXISTING provisioners in order and clones the pinned upstream repos from the tracked inventory —
// choosing WHICH engine bundles to provision by the machine's RAM, so the same command gives a bigger
// machine a more powerful Solomon. Every step is honest: a failure is reported and the run continues;
// nothing is faked. The heavy fetch/build runs on THIS machine and is validated here, not upstream.
//
// REPAIRABLE + IDEMPOTENT: a re-run re-checks everything instead of trusting that a directory exists —
//   • a repo counts as done only when `git rev-parse HEAD` equals the pinned SHA (else fetch + checkout,
//     or re-clone when the checkout is corrupt);
//   • a venv counts as done only when its completion marker (.solomon-recipe.sha256 = sha256 of the
//     recipe + interpreter version, written AFTER pip succeeded) matches; otherwise it is rebuilt;
//   • whisper.cpp is rebuilt when build/bin/whisper-cli is missing or was built from another commit
//     (build/.solomon-built-sha, written after a successful build);
//   • a marked venv is re-verified: every pin at its version, every RECORDed file still on disk.
//
// Exit codes:  0 every selected step provisioned and base setup READY
//              4 base setup READY but one or more bundle steps did not provision (PARTIAL — see report)
//              3 base setup built but NOT READY (no local model — setup's own NOT READY block)
//              1 base setup failed, or a precondition (disk space, inventory) is missing
// Env: SOLOMON_PROVISION_BUNDLES=voice,media   override the RAM-based bundle choice
//      SOLOMON_VOICE_BUNDLE=lean|full          which voice bundle (default: lean under 12 GB of RAM, full otherwise —
//                                              see VOICE_LEAN below)
//      SOLOMON_PROVISION_DRY_RUN=1             print the plan (every command) and exit 0 — nothing runs
//      SOLOMON_PROVISION_SKIP_SETUP=1          bundles only, no base setup at the end (install.sh's voice step)
//      SOLOMON_VENV_BASE_PYTHON=/path/python   interpreter for every venv (else uv / Homebrew / PATH)
//      SOLOMON_MIN_FREE_GB=<n>                 disk floor (default: what REMAINS — the estimated size of the repos,
//                                              venvs, builds and model files not yet present, plus what the base setup
//                                              that runs last will download (npm run setup -- --print-disk-need), + 2 GB;
//                                              30 GB minimum on a first run = no SOLOMON_PROVISION_ONLY and none of the
//                                              selected bundles' repos/venvs/builds/models on disk yet — with the lean
//                                              voice bundle, what it needs + 5 GB for macOS swap instead; no check when
//                                              nothing remains; 0 disables)
//      SOLOMON_UPSTREAM_ROOT                   where sources + venvs go; SOLOMON_MODEL_ROOT where model files go.
//                                              Default: the SAME root the voice build and the foundation discover
//                                              (scripts/lib/solomon-dev-assets.mjs — an existing .solomon-upstreams /
//                                              .solomon-models in the primary checkout or a parent dir, else
//                                              <repo>/.solomon-*), so provisioning and discovery always agree; both
//                                              roots are printed and passed to every child step.
//      SOLOMON_PROVISION_ONLY=whisper.cpp,venv-wake   re-check/repair only these items of the selected bundles
//                                              (repo dirs, venv names, 'voice-models', 'voice-runtime', 'foundation')

import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, mkdirSync, rmSync, writeFileSync, statfsSync, statSync } from 'node:fs';
import { cpus, platform, arch } from 'node:os';
import { join, delimiter } from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolveSolomonDevAssetRoot } from './lib/solomon-dev-assets.mjs';
import { bundlesForRam, detectRamGb } from './lib/solomon-ram-tiers.mjs';

// fileURLToPath (not URL.pathname): pathname keeps %20 for spaces and yields "/C:/…" on Windows.
const REPO = fileURLToPath(new URL('..', import.meta.url));
// Same discovery the voice build / foundation / packager use (M20): provision writes where they read.
const UP = resolveSolomonDevAssetRoot(REPO, '.solomon-upstreams', 'SOLOMON_UPSTREAM_ROOT');
const MODEL_ROOT = resolveSolomonDevAssetRoot(REPO, '.solomon-models', 'SOLOMON_MODEL_ROOT');
const outsideRepo = (p) => !p.startsWith(join(REPO, '.solomon-'));
const INVENTORY = join(REPO, 'docs', 'provisioning', 'upstream-inventory.json');
const CATALOG = join(REPO, 'contracts', 'solomon-engine-catalog.json');
const REQS = join(REPO, 'docs', 'provisioning', 'venv-requirements');
const DRY_RUN = process.env.SOLOMON_PROVISION_DRY_RUN === '1';
// SOLOMON_PROVISION_SKIP_SETUP=1: provision the selected bundles only — no base setup at the end (and none sized in
// the disk preflight). install.sh uses it for the voice bundle, after (or instead of re-running) its own base setup.
const SKIP_SETUP = process.env.SOLOMON_PROVISION_SKIP_SETUP === '1';
const ONLY = new Set(String(process.env.SOLOMON_PROVISION_ONLY || '').split(',').map((s) => s.trim()).filter(Boolean));
const want = (item) => ONLY.size === 0 || ONLY.has(item);
const EXIT = { OK: 0, FAILED: 1, NOT_READY: 3, PARTIAL: 4 };
const steps = [];

const q = (s) => (/^[\w@%+=:,./-]+$/.test(String(s)) ? String(s) : `"${String(s).replace(/(["\\$`])/g, '\\$1')}"`);
const show = (cmd, args) => [cmd, ...args].map(q).join(' ');

/** Run one step (no shell: paths with spaces need no quoting). Returns true on success. */
function run(label, cmd, args = [], { optional = true, cwd = REPO, env } = {}) {
  process.stdout.write(`\n▶ ${label}\n  $ ${show(cmd, args)}${cwd !== REPO ? `   (in ${cwd})` : ''}\n`);
  if (DRY_RUN) { steps.push({ label, ok: true, detail: 'dry run — not executed' }); return true; }
  const r = spawnSync(cmd, args, { cwd, stdio: 'inherit', env: env ? { ...process.env, ...env } : process.env, shell: process.platform === 'win32' && /\.(cmd|bat)$/i.test(cmd) });
  if (!r.error && r.status === 0) { steps.push({ label, ok: true }); return true; }
  const detail = r.error
    ? `could not start ${cmd} (${r.error.code || 'error'}${r.error.path ? ` ${r.error.path}` : ''}): ${r.error.message}`
    : r.signal ? `stopped by signal ${r.signal}` : `exited with code ${r.status}`;
  steps.push({ label, ok: false, optional, detail });
  if (!optional) { console.error(`\n✗ ${label} FAILED (required) — ${detail}`); report(); process.exit(EXIT.FAILED); }
  console.warn(`  (reported, continuing: ${label} — ${detail})`);
  return false;
}
function capture(cmd, args, opts = {}) {
  const r = spawnSync(cmd, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], ...opts });
  return { ok: !r.error && r.status === 0, out: String(r.stdout || '').trim(), err: String(r.stderr || '').trim() };
}
function onPath(name) {
  const exts = process.platform === 'win32' ? ['.exe', '.cmd', ''] : [''];
  for (const dir of String(process.env.PATH || '').split(delimiter).filter(Boolean)) {
    for (const ext of exts) { const p = join(dir, name + ext); if (existsSync(p)) return p; }
  }
  return null;
}
function report() {
  console.log('\n════════════════════════════════════════════════════════');
  console.log(`PROVISION REPORT${DRY_RUN ? ' (DRY RUN — nothing was executed)' : ''}`);
  for (const s of steps) console.log(`  ${s.ok ? '✓' : '•'} ${s.label}${s.detail ? ` — ${s.detail}` : ''}`);
  console.log('════════════════════════════════════════════════════════');
}

// ── Engine bundles → the upstream repos + venvs + builds each needs, and the engine-catalog ids the macOS
//    Homebrew foundation installs for them (so an 8 GB Mac gets the voice toolchain, NOT every cask).
const VOICE_FULL = {
  repos: ['whisper.cpp', 'kokoro', 'sherpa-onnx', 'faster-whisper', 'WhisperLive', 'fluid-audio', 'pipecat', 'espeak-ng', 'piper1-gpl', 'livekit-agents', 'cli-anything'],
  venvs: ['venv-wake', 'venv-kokoro-onnx', 'venv-fasterwhisper', 'venv-kokoro', 'venv-pipecat', 'venv-cli-anything'],
};
// THE LEAN VOICE BUNDLE (machines under 12 GB, i.e. the 8 GB floor; SOLOMON_VOICE_BUNDLE=lean|full overrides): only
// what the desktop's voice runtime is built from (scripts/solomon-build-voice-runtime.mjs) — the desktop then runs
// the staged runtime, never these sources:
//   whisper.cpp       speech-to-text (whisper-server / whisper-cli)
//   fluid-audio       the Kokoro-on-Neural-Engine reply voice (desktop/native/kokoro-ane-server builds against it)
//   sherpa-onnx       its licence text ships in the runtime (the wake spotter's sherpa_onnx comes from venv-wake)
//   kokoro            its licence text ships in the runtime
//   venv-wake         the wake-word spotter and speaker-ID executables (the voice build fails without it)
//   venv-kokoro-onnx  the CPU Kokoro the packaged runtime still requires (SOLOMON_FORCE_KOKORO=1 and the fallback)
//   cli-anything + venv-cli-anything   not voice, but SETUP.md promises it on every full installation (the
//                     ROOT-authorized CLI-Anything hub workflow), so it stays
// Left out, because no macOS code path runs them: venv-kokoro (PyTorch Kokoro, ~5 GB: a server lane with no Mac
// caller; the server falls back to the system voice), venv-fasterwhisper (the server's last STT fallback, whose
// weights are never provisioned), venv-pipecat (only checked for presence), and the faster-whisper, WhisperLive,
// pipecat, espeak-ng, piper1-gpl and livekit-agents sources. About 7 GB of venvs and 2 GB of sources by the size
// table below. SOLOMON_PROVISION_ONLY may still name any full-bundle item: an explicit repair is honoured.
const VOICE_LEAN = {
  repos: ['whisper.cpp', 'fluid-audio', 'sherpa-onnx', 'kokoro', 'cli-anything'],
  venvs: ['venv-wake', 'venv-kokoro-onnx', 'venv-cli-anything'],
};
function voiceBundleVariant(env = process.env, ram = detectRamGb()) {
  const v = String(env.SOLOMON_VOICE_BUNDLE ?? '').trim().toLowerCase();
  if (v === 'lean' || v === 'full') return v;
  return ram < 12 ? 'lean' : 'full';
}
const VOICE_VARIANT = voiceBundleVariant();
const voiceLists = VOICE_VARIANT === 'full' ? VOICE_FULL : {
  repos: [...VOICE_LEAN.repos, ...VOICE_FULL.repos.filter((r) => !VOICE_LEAN.repos.includes(r) && ONLY.has(r))],
  venvs: [...VOICE_LEAN.venvs, ...VOICE_FULL.venvs.filter((v) => !VOICE_LEAN.venvs.includes(v) && ONLY.has(v))],
};
const BUNDLES = {
  voice: { repos: voiceLists.repos, venvs: voiceLists.venvs, engines: ['voice.local'] },
  media: { repos: ['the-well'], venvs: [], engines: ['titan.ffmpeg', 'titan.comfyui', 'video.ltx', 'video.animatediff-controlnet', 'video.cogvideox', 'video.wan-vace'] },
  geo:   { repos: ['QGIS', 'geodot-plugin', 'geopandas', 'laspy', 'shapely'], venvs: ['venv-cadquery'],
           engines: ['spatial.open3d', 'spatial.godot', 'fabrication.openscad', 'fabrication.freecad', 'fabrication.manifold', 'titan.blender'] },
  agent: { repos: ['autogen', 'crewai', 'dspy', 'langgraph', 'goose', 'dimos', 'ten-framework', 'activepieces', 'archivebox', 'docling', 'searxng', 'river', 'ollama-docs', 'xstate'],
           venvs: ['venv-dimos', 'venv-nemo'], engines: ['spatial.dimos', 'guardrails.nemo', 'intelligence.openaleph'] },
};

// bundlesForRam (the RAM → bundle tiers) lives in ./lib/solomon-ram-tiers.mjs with setup's modelsForRam.

// ── Per-recipe Python: the "# python: X.Y" header of docs/provisioning/venv-requirements/<venv>.txt.
function recipePythonVersion(text) { return /^#\s*python:\s*(3\.\d+)/m.exec(text)?.[1] ?? null; }
function pythonVersionOf(bin) {
  const r = capture(bin, ['-c', 'import sys;print("%d.%d.%d"%sys.version_info[:3])']);
  return r.ok ? r.out : null;
}
/** Pick how to create a venv for Python `want` (X.Y): explicit override, uv, Homebrew, PATH. */
function pickInterpreter(want) {
  const explicit = String(process.env.SOLOMON_VENV_BASE_PYTHON || '').trim();
  if (explicit) {
    const v = pythonVersionOf(explicit);
    return v ? { kind: 'python', bin: explicit, version: v, note: v.startsWith(`${want}.`) ? '' : `SOLOMON_VENV_BASE_PYTHON is ${v}, recipe wants ${want}` } : null;
  }
  const uv = onPath('uv') || ['/opt/homebrew/bin/uv', '/usr/local/bin/uv'].find(existsSync);
  const candidates = [`/opt/homebrew/bin/python${want}`, `/usr/local/bin/python${want}`, onPath(`python${want}`)].filter(Boolean);
  for (const c of candidates) {
    if (!existsSync(c)) continue;
    const v = pythonVersionOf(c);
    if (v && v.startsWith(`${want}.`)) return { kind: 'python', bin: c, version: v, note: '' };
  }
  if (uv) return { kind: 'uv', bin: uv, version: want, note: '' };
  return null;
}
function venvPython(dest) { return process.platform === 'win32' ? join(dest, 'Scripts', 'python.exe') : join(dest, 'bin', 'python'); }
const MARKER = '.solomon-recipe.sha256';
const WHISPER_BUILT_MARKER = '.solomon-built-sha'; // see buildWhisperCpp()
// A venv whose marker matches can still have been damaged afterwards (site-packages deleted, a package
// removed). Verify every pin in the recipe is installed at that version AND that its recorded files are
// still on disk before trusting it.
const VERIFY_PINS_PY = [
  'import csv, os, re, sys, importlib.metadata as md',
  'bad = []',
  'norm = lambda v: re.sub(r"(\\.0+)+$", "", v.strip().lower().lstrip("v"))',
  'for raw in open(sys.argv[1], encoding="utf-8"):',
  '    m = re.match(r"^([A-Za-z0-9_.\\-]+)\\s*(?:==\\s*([^\\s;]+)|@)", raw.strip())',
  '    if not m or raw.lstrip().startswith("#"): continue',
  '    name, want = m.group(1), m.group(2)',
  '    try:',
  '        have = md.version(name)',
  '    except md.PackageNotFoundError:',
  '        bad.append(name + " missing"); continue',
  '    if want and norm(have) != norm(want): bad.append(f"{name} {have} != {want}"); continue',
  // The dist-info alone proves nothing: a deleted package dir (site-packages/numpy) leaves it behind.
  // Every file the install RECORDed (bytecode caches aside) must still be on disk. RECORD is read directly:
  // Distribution.files silently DROPS missing files on Python 3.12+, so it cannot detect this.
  '    dist = md.distribution(name)',
  '    record = dist.read_text("RECORD") or ""',
  '    paths = [row[0] for row in csv.reader(record.splitlines()) if row and row[0]]',
  '    gone = [p for p in paths if not p.endswith(".pyc") and "__pycache__" not in p and not os.path.exists(str(dist.locate_file(p)))]',
  '    if gone: bad.append(f"{name}: {len(gone)} installed file(s) missing, e.g. {gone[0]}")',
  'print("; ".join(bad[:5]) + (f" (+{len(bad) - 5} more)" if len(bad) > 5 else ""))',
  'sys.exit(1 if bad else 0)',
].join('\n');
function venvPinsProblem(dest, reqFile) {
  const r = capture(venvPython(dest), ['-c', VERIFY_PINS_PY, reqFile]);
  if (r.ok) return null;
  return r.out || r.err.split('\n').pop() || 'the venv interpreter does not run';
}

function freeGb(dir) { try { const s = statfsSync(dir); return (Number(s.bavail) * Number(s.bsize)) / (1024 ** 3); } catch { return null; } }

// ══════════════════════════════════════════════════════════════════════════════════════════════════
const ramGb = detectRamGb();
const isMac = platform() === 'darwin';
const isMacArm = isMac && arch() === 'arm64';
const selected = (process.env.SOLOMON_PROVISION_BUNDLES || '').split(',').map((s) => s.trim()).filter(Boolean);
const unknownBundles = selected.filter((b) => !BUNDLES[b]);
if (unknownBundles.length) { console.error(`Unknown bundle(s) in SOLOMON_PROVISION_BUNDLES: ${unknownBundles.join(', ')} — valid: ${Object.keys(BUNDLES).join(', ')}`); process.exit(EXIT.FAILED); }
const wanted = selected.length ? selected : bundlesForRam(ramGb);
console.log(`\nSolomon full provision${DRY_RUN ? ' — DRY RUN (nothing is installed)' : ''}`);
console.log(`REPO: ${REPO}\nUpstream root: ${UP}${outsideRepo(UP) && !process.env.SOLOMON_UPSTREAM_ROOT ? '   (an existing root outside this checkout — shared with it; set SOLOMON_UPSTREAM_ROOT to use another)' : ''}\nModel root:    ${MODEL_ROOT}${outsideRepo(MODEL_ROOT) && !process.env.SOLOMON_MODEL_ROOT ? '   (an existing root outside this checkout — shared with it; set SOLOMON_MODEL_ROOT to use another)' : ''}`);
console.log(`Device: ${ramGb}GB RAM · ${cpus().length} cores · ${platform()}/${arch()}`);
console.log(`Provisioning bundles for this machine: [${wanted.join(', ')}]  (override: SOLOMON_PROVISION_BUNDLES)`);
if (wanted.includes('voice')) console.log(`Voice bundle: ${VOICE_VARIANT}${VOICE_VARIANT === 'lean' ? ' — only what the voice runtime is built from' : ''}  (override: SOLOMON_VOICE_BUNDLE=lean|full)`);
if (ONLY.size) console.log(`Only these items (SOLOMON_PROVISION_ONLY): ${[...ONLY].join(', ')}`);
if (!isMacArm) console.warn('NOTE: the packaged voice/media runtime BUILDS are macOS-arm64 today; on this platform sources/venvs/whisper.cpp are provisioned but those packaged runtimes stay in HOLD.');

if (!existsSync(INVENTORY)) { console.error(`Missing ${INVENTORY} — the tracked upstream inventory is part of the repo; re-clone or restore it (git checkout -- docs/provisioning).`); process.exit(EXIT.FAILED); }
const inventory = JSON.parse(readFileSync(INVENTORY, 'utf8'));
const repoByDir = new Map(inventory.repos.map((r) => [r.dir, r]));

// Disk preflight, sized to the work that REMAINS (a re-run to repair one venv must not demand the space of a
// fresh --full). Rough per-item download+build sizes; an item that already looks done (repo at its pinned SHA,
// marked venv, whisper.cpp built from its source, model file present) counts 0 here — the steps below still
// VERIFY it and repair it if it is damaged. A first run keeps the 30 GB floor: no SOLOMON_PROVISION_ONLY (a
// targeted repair is never a first run) and nothing of the selected bundles on disk yet — the Homebrew foundation
// does not count (a Mac that already has cmake is still on its first provision). The base setup runs LAST, after
// provision has used its space, so its own download (asked from setup itself) is part of this estimate.
const REPO_GB = { QGIS: 1.5, activepieces: 1.0, 'ten-framework': 0.8, autogen: 0.5 };
const VENV_GB = { 'venv-kokoro': 5, 'venv-dimos': 2, 'venv-cadquery': 1.5, 'venv-nemo': 1.5, 'venv-fasterwhisper': 1, 'venv-pipecat': 1, 'venv-kokoro-onnx': 0.8, 'venv-cli-anything': 0.5, 'venv-wake': 0.3 };
const MEDIA_GB = { comfyui: 5, 'flux1-schnell.safetensors': 23.8, 'clip_l.safetensors': 0.25, 't5xxl_fp8_e4m3fn.safetensors': 4.9, 'ae.safetensors': 0.35, 'ltx-video-2b-v0.9.5.safetensors': 6.3 };
function remainingWork() {
  const items = [];
  let total = 0;
  let present = 0; // selected-bundle items with anything on disk (the foundation and base setup excluded)
  const add = (label, gb, done, onDisk = done) => { total += 1; if (onDisk) present += 1; if (!done) items.push({ label, gb }); };
  const nonEmpty = (p) => { try { return statSync(p).size > 0; } catch { return false; } };
  if (isMac && want('foundation')) add('Homebrew foundation (cmake, Python, uv…)', 3, Boolean(onPath('cmake') || ['/opt/homebrew/bin/cmake', '/usr/local/bin/cmake'].find(existsSync)), false);
  for (const b of wanted) {
    const bundle = BUNDLES[b];
    for (const dir of bundle.repos) {
      if (!want(dir)) continue;
      const meta = repoByDir.get(dir);
      const dest = join(UP, dir);
      const head = existsSync(join(dest, '.git')) ? capture('git', ['-C', dest, 'rev-parse', 'HEAD']) : null;
      add(`repo ${dir}`, REPO_GB[dir] ?? 0.3, Boolean(meta && head?.ok && head.out === meta.sha), existsSync(dest));
    }
    for (const venv of bundle.venvs) {
      if (!want(venv)) continue;
      const dest = join(UP, venv);
      add(`venv ${venv}`, VENV_GB[venv] ?? 1.5, existsSync(venvPython(dest)) && existsSync(join(dest, MARKER)), existsSync(dest));
    }
    if (b === 'voice' && want('whisper.cpp')) {
      const src = join(UP, 'whisper.cpp');
      const marker = join(src, 'build', WHISPER_BUILT_MARKER);
      const head = existsSync(join(src, '.git')) ? capture('git', ['-C', src, 'rev-parse', 'HEAD']) : null;
      add('whisper.cpp build', 0.5, Boolean(head?.ok && existsSync(join(src, 'build', 'bin', process.platform === 'win32' ? 'whisper-cli.exe' : 'whisper-cli')) && existsSync(marker) && readFileSync(marker, 'utf8').trim() === head.out), existsSync(join(src, 'build')));
    }
    if (b === 'voice' && want('voice-models')) {
      let models = [];
      try { models = JSON.parse(readFileSync(join(REPO, 'docs', 'provisioning', 'voice-models.json'), 'utf8')).models ?? []; } catch { /* the provisioner reports a missing manifest itself */ }
      const modelRoot = MODEL_ROOT;
      for (const m of models) {
        const dest = join(m.root === 'upstream' ? UP : modelRoot, ...String(m.dest).split('/'));
        add(`voice model ${m.id}`, Math.max(0.05, Number(m.size ?? 2e8) / 1e9), m.archive ? existsSync(dest) : nonEmpty(dest), existsSync(dest));
      }
    }
    if (b === 'media' && ONLY.size === 0) {
      const comfy = process.env.SOLOMON_COMFYUI_ROOT || join(REPO, 'desktop', 'build', 'comfyui');
      const mdir = process.env.SOLOMON_COMFYUI_MODELS_DIR || join(comfy, 'models');
      add('ComfyUI + its venv', MEDIA_GB.comfyui, existsSync(join(comfy, 'main.py')), existsSync(comfy));
      for (const [file, sub] of [['flux1-schnell.safetensors', 'unet'], ['clip_l.safetensors', 'clip'], ['t5xxl_fp8_e4m3fn.safetensors', 'clip'], ['ae.safetensors', 'vae'], ['ltx-video-2b-v0.9.5.safetensors', 'checkpoints']]) {
        add(`media weight ${file}`, MEDIA_GB[file], nonEmpty(join(mdir, sub, file)), existsSync(join(mdir, sub, file)));
      }
    }
  }
  const fresh = ONLY.size === 0 && present === 0 && items.length > 0;
  // What a LEAN run leaves on disk from an earlier full one: unused on this machine, never deleted here.
  const reclaimable = !wanted.includes('voice') || VOICE_VARIANT !== 'lean' ? [] : [
    ...VOICE_FULL.repos.filter((r) => !BUNDLES.voice.repos.includes(r)).map((r) => ({ path: join(UP, r), gb: REPO_GB[r] ?? 0.3 })),
    ...VOICE_FULL.venvs.filter((v) => !BUNDLES.voice.venvs.includes(v)).map((v) => ({ path: join(UP, v), gb: VENV_GB[v] ?? 1.5 })),
  ].filter((r) => existsSync(r.path));
  // The base setup (step 3) runs whatever SOLOMON_PROVISION_ONLY says. Ask setup itself what it would download
  // here (sized by its own preflight: a first setup ≥ 15 GB; a built repo only the missing tier models).
  const setupNeed = SKIP_SETUP ? null : capture(process.execPath, [join(REPO, 'scripts', 'fresh-clone-setup.mjs'), '--print-disk-need']);
  let setup = SKIP_SETUP ? { built: true, missing: [], gb: 0 } : null;
  try { if (setupNeed) setup = JSON.parse(setupNeed.out.split('\n').pop()); } catch { /* setup could not answer — sized below */ }
  if (!setup || !Number.isFinite(Number(setup.gb))) {
    // Setup missing or refusing (e.g. Node too old — it would refuse the real run too): size a first setup by the
    // same rule it uses when nothing is built, so the estimate never silently drops the base setup.
    const built = ['node_modules', join('server', 'node_modules'), join('app', 'node_modules'), join('server', 'dist'), join('app', 'dist'), join('desktop', 'build')].every((rel) => existsSync(join(REPO, rel)));
    setup = { built, missing: [], gb: built ? 0 : 15 };
  }
  const setupGb = Math.max(0, Number(setup.gb));
  const setupWhat = setupGb <= 0 ? '' : setup.built ? `base setup pulls ${setup.missing.join(', ')} ~${setupGb} GB` : `first base setup (dependencies, builds, browser runtime, local models) ~${setupGb} GB`;
  const gb = items.reduce((sum, i) => sum + i.gb, 0) + setupGb;
  return { items, total, gb, fresh, setupWhat, reclaimable };
}
// A first run normally keeps a 30 GB floor. The lean voice bundle exists for the 8 GB Mac, where that floor refused
// installs that fit: it asks for what it will actually write (+2 GB) plus room for macOS swap, which shares the disk.
const LEAN_SWAP_HEADROOM_GB = 5;
{
  const raw = String(process.env.SOLOMON_MIN_FREE_GB ?? '').trim();
  const work = remainingWork();
  const need = raw !== '' && Number.isFinite(Number(raw)) ? Number(raw)
    : work.gb <= 0 ? 0
      : work.fresh ? (wanted.length === 1 && wanted[0] === 'voice' && VOICE_VARIANT === 'lean' ? Math.ceil(work.gb + 2) + LEAN_SWAP_HEADROOM_GB : Math.max(30, Math.ceil(work.gb + 2)))
        : Math.ceil(work.gb + 2);
  const what = `${work.items.length === 0 ? 'nothing left to download (every selected item is present; each is still verified below)'
    : `${work.items.length} of ${work.total} item(s) to provision${work.fresh ? ' (first run)' : ''}: ${work.items.slice(0, 6).map((i) => i.label).join(', ')}${work.items.length > 6 ? `, +${work.items.length - 6} more` : ''}`}${work.setupWhat ? `; then the ${work.setupWhat}` : ''}`;
  console.log(`Disk preflight: ${what} — need ${need <= 0 ? 'no free-space check' : `about ${need} GB`}${raw !== '' ? ' (SOLOMON_MIN_FREE_GB)' : ''}`);
  if (work.reclaimable.length) {
    const gb = work.reclaimable.reduce((sum, r) => sum + r.gb, 0);
    console.log(`Not used by the lean voice bundle (left in place; about ${gb.toFixed(1)} GB you can delete to free space):\n${work.reclaimable.map((r) => `  ${r.path}`).join('\n')}`);
  }
  const free = need > 0 ? freeGb(existsSync(UP) ? UP : REPO) : null;
  if (need > 0 && free !== null && free < need) {
    const msg = `Only ${free.toFixed(1)} GB free where ${UP} lives; provisioning what remains needs about ${need} GB. Free up space, or override: SOLOMON_MIN_FREE_GB=<GB> npm run provision`;
    if (DRY_RUN) console.warn(`\n(dry run) WOULD STOP: ${msg}`);
    else { console.error(`\n✗ ${msg}`); process.exit(EXIT.FAILED); }
  }
}
if (!DRY_RUN) mkdirSync(UP, { recursive: true });

// 1) Homebrew foundation, scoped to the selected bundles (never the whole catalog on an 8 GB Mac).
if (isMac && want('foundation')) {
  const catalog = JSON.parse(readFileSync(CATALOG, 'utf8'));
  const byId = new Map(catalog.engines.map((e) => [e.id, e]));
  const engineIds = [...new Set(wanted.flatMap((b) => BUNDLES[b].engines))]
    .filter((id) => byId.has(id))
    .filter((id) => (byId.get(id).platforms ?? []).includes('darwin'))
    .filter((id) => Number(byId.get(id).minimumMemoryGb ?? 0) <= ramGb);
  // SOLOMON_BREW=<path> picks Homebrew explicitly; SOLOMON_BREW=none means "no Homebrew" (same contract as install.sh).
  const brewOverride = String(process.env.SOLOMON_BREW ?? '').trim();
  const brew = brewOverride
    ? (brewOverride === 'none' ? null : brewOverride)
    : ['/opt/homebrew/bin/brew', '/usr/local/bin/brew'].find(existsSync) || onPath('brew');
  if (!brew && DRY_RUN) console.warn('\n(dry run) Homebrew is not installed here — a real run would stop this step and ask for it (https://brew.sh).');
  if (!brew && !DRY_RUN) {
    steps.push({ label: 'Homebrew foundation packages', ok: false, optional: true, detail: 'Homebrew is not installed — --full on macOS needs it (cmake, Python 3.12/3.13, uv). Install from https://brew.sh, then re-run npm run provision' });
    console.warn('\n• Homebrew is not installed — skipping the foundation step (install it from https://brew.sh, then re-run).');
  } else {
    run(`Homebrew foundation packages for [${wanted.join(', ')}]`, process.execPath,
      [join(REPO, 'scripts', 'solomon-bootstrap-foundation.mjs'), '--install', '--profile=advanced-custom', `--engines=${engineIds.join(',')}`]);
  }
}

// 2) Per selected bundle: pinned upstream repos, then venvs from the recipes, then builds.
function ensureRepo(b, dir) {
  const meta = repoByDir.get(dir);
  if (!meta || !meta.repo || !meta.sha) { steps.push({ label: `[${b}] ${dir}`, ok: false, optional: true, detail: 'not in docs/provisioning/upstream-inventory.json' }); return false; }
  const dest = join(UP, dir);
  const short = String(meta.sha).slice(0, 10);
  if (!DRY_RUN && existsSync(join(dest, '.git'))) {
    const head = capture('git', ['-C', dest, 'rev-parse', 'HEAD']);
    if (head.ok && head.out === meta.sha) {
      const dirty = capture('git', ['-C', dest, 'status', '--porcelain', '--untracked-files=no']);
      if (dirty.ok && !dirty.out) { steps.push({ label: `[${b}] ${dir} @ ${short}`, ok: true, detail: 'already at the pinned SHA' }); return true; }
    }
    // Wrong commit, dirty tracked files, or a corrupt/half-finished clone: re-pin, else re-clone.
    console.log(`\n  ${dir}: ${head.ok ? `HEAD ${head.out.slice(0, 10)} ≠ pinned ${short} (or modified)` : 'checkout is not a valid git repo'} — re-pinning`);
    if (head.ok
      && run(`[${b}] fetch ${dir} @ ${short}`, 'git', ['-C', dest, 'fetch', '--quiet', '--filter=blob:none', 'origin', meta.sha])
      && run(`[${b}] pin ${dir} to ${short}`, 'git', ['-C', dest, 'checkout', '--quiet', '--force', '--detach', meta.sha])) return true;
    rmSync(dest, { recursive: true, force: true });
  } else if (!DRY_RUN && existsSync(dest)) {
    rmSync(dest, { recursive: true, force: true }); // an interrupted clone (no .git) — start over
  }
  if (!run(`[${b}] clone ${dir} @ ${short}`, 'git', ['clone', '--quiet', '--filter=blob:none', '--no-checkout', meta.repo, dest])) return false;
  if (DRY_RUN) return run(`[${b}] pin ${dir} to ${short}`, 'git', ['-C', dest, 'checkout', '--quiet', '--detach', meta.sha]);
  // The pinned commit may not be on a branch the clone fetched (e.g. a tag-only commit): fetch it by SHA.
  if (!capture('git', ['-C', dest, 'cat-file', '-e', `${meta.sha}^{commit}`]).ok) {
    run(`[${b}] fetch pinned commit ${short}`, 'git', ['-C', dest, 'fetch', '--quiet', '--filter=blob:none', 'origin', meta.sha]);
  }
  return run(`[${b}] pin ${dir} to ${short}`, 'git', ['-C', dest, 'checkout', '--quiet', '--detach', meta.sha]);
}

function ensureVenv(b, venv) {
  const reqFile = join(REQS, `${venv}.txt`);
  const dest = join(UP, venv);
  if (!existsSync(reqFile)) { steps.push({ label: `[${b}] ${venv}`, ok: false, optional: true, detail: `no recipe (${venv}.txt) — engine runs in HOLD until provisioned` }); return false; }
  const recipe = readFileSync(reqFile, 'utf8');
  const want = recipePythonVersion(recipe) || '3.12';
  const interp = pickInterpreter(want);
  if (!interp) {
    steps.push({ label: `[${b}] ${venv}`, ok: false, optional: true, detail: `needs Python ${want} — install it (macOS: brew install python@${want} uv; Linux: your distro's python${want} + python${want}-venv, or uv) or set SOLOMON_VENV_BASE_PYTHON` });
    return false;
  }
  if (interp.note) console.warn(`  (${venv}: ${interp.note})`);
  const expected = createHash('sha256').update(recipe).update(`\npython=${interp.kind === 'uv' ? `uv:${want}` : interp.version}\n`).digest('hex');
  const markerPath = join(dest, MARKER);
  let damaged = null;
  if (!DRY_RUN && existsSync(venvPython(dest)) && existsSync(markerPath) && readFileSync(markerPath, 'utf8').trim() === expected) {
    damaged = venvPinsProblem(dest, reqFile);
    if (!damaged) {
      steps.push({ label: `[${b}] ${venv} (Python ${want})`, ok: true, detail: 'already built from this recipe (every pin verified)' });
      return true;
    }
  }
  if (!DRY_RUN && existsSync(dest)) {
    const why = damaged ? `installed packages do not match the recipe (${damaged})`
      : existsSync(markerPath) ? 'recipe or interpreter changed' : 'no completion marker (a previous pip install failed or was interrupted)';
    console.log(`\n  ${venv}: ${why} — rebuilding from scratch`);
    rmSync(dest, { recursive: true, force: true });
  }
  const created = interp.kind === 'uv'
    ? run(`[${b}] create ${venv} (uv, Python ${want})`, interp.bin, ['venv', '--seed', '--python', want, dest])
    : run(`[${b}] create ${venv} (${interp.bin}, Python ${interp.version})`, interp.bin, ['-m', 'venv', dest]);
  if (!created) return false;
  const ok = run(`[${b}] pip install ${venv} recipe`, DRY_RUN ? join(dest, 'bin', 'python') : venvPython(dest), ['-m', 'pip', 'install', '--disable-pip-version-check', '-r', reqFile]);
  if (ok && !DRY_RUN) writeFileSync(markerPath, `${expected}\n`); // written ONLY after pip succeeded
  return ok;
}

// whisper.cpp's build dir survives a re-pin (untracked), so "the binaries exist" says nothing about WHICH
// source they came from. A marker written after a successful build records the commit they were built
// from; binaries without it, or from another commit, are rebuilt (solomon-build-voice-runtime.mjs records
// the source HEAD as the binary's upstreamSha, so a stale binary would misstate its provenance).
function buildWhisperCpp(b) {
  const src = join(UP, 'whisper.cpp');
  const build = join(src, 'build');
  const cli = join(build, 'bin', process.platform === 'win32' ? 'whisper-cli.exe' : 'whisper-cli');
  const server = join(build, 'bin', process.platform === 'win32' ? 'whisper-server.exe' : 'whisper-server');
  const markerPath = join(build, WHISPER_BUILT_MARKER);
  const head = DRY_RUN ? null : capture('git', ['-C', src, 'rev-parse', 'HEAD']);
  const srcSha = head?.ok ? head.out : null;
  if (!DRY_RUN && existsSync(cli) && existsSync(server)) {
    const builtSha = existsSync(markerPath) ? readFileSync(markerPath, 'utf8').trim() : '';
    if (srcSha && builtSha === srcSha) { steps.push({ label: `[${b}] build whisper.cpp`, ok: true, detail: `already built from ${srcSha.slice(0, 10)} (${cli})` }); return true; }
    console.log(`\n  whisper.cpp: the binaries were built from ${builtSha ? builtSha.slice(0, 10) : 'an unrecorded commit'}, the source is ${srcSha ? srcSha.slice(0, 10) : 'not a git checkout'} — rebuilding`);
    // A failed rebuild must not leave the stale binaries looking current.
    for (const f of [cli, server, markerPath]) rmSync(f, { force: true });
  }
  if (!DRY_RUN && !existsSync(join(src, 'CMakeLists.txt'))) { steps.push({ label: `[${b}] build whisper.cpp`, ok: false, optional: true, detail: 'source not provisioned (clone step failed above)' }); return false; }
  const cmake = onPath('cmake') || ['/opt/homebrew/bin/cmake', '/usr/local/bin/cmake'].find(existsSync);
  if (!cmake && !DRY_RUN) {
    steps.push({ label: `[${b}] build whisper.cpp`, ok: false, optional: true, detail: `cmake is not installed — ${isMac ? 'brew install cmake' : 'install cmake (e.g. sudo apt install cmake build-essential)'}, then re-run npm run provision` });
    return false;
  }
  const jobs = String(Math.max(1, Math.min(cpus().length, 8)));
  const ok = run(`[${b}] configure whisper.cpp (cmake)`, cmake || 'cmake', ['-S', src, '-B', build, '-DCMAKE_BUILD_TYPE=Release', '-DWHISPER_BUILD_TESTS=OFF', '-DWHISPER_BUILD_EXAMPLES=ON'])
    && run(`[${b}] build whisper.cpp → build/bin/whisper-cli + whisper-server`, cmake || 'cmake', ['--build', build, '--config', 'Release', '-j', jobs, '--target', 'whisper-cli', 'whisper-server']);
  if (ok && !DRY_RUN && srcSha && existsSync(cli) && existsSync(server)) writeFileSync(markerPath, `${srcSha}\n`); // ONLY after a successful build
  return ok;
}

for (const b of wanted) {
  const bundle = BUNDLES[b];
  for (const dir of bundle.repos) if (want(dir)) ensureRepo(b, dir);
  for (const venv of bundle.venvs) if (want(venv)) ensureVenv(b, venv);
  if (b === 'voice') {
    if (want('whisper.cpp')) buildWhisperCpp(b);
    if (want('voice-models')) run(`[${b}] voice/speech model files`, process.execPath, [join(REPO, 'scripts', 'solomon-provision-voice-models.mjs')], { env: { SOLOMON_UPSTREAM_ROOT: UP, SOLOMON_MODEL_ROOT: MODEL_ROOT } });
    if (!want('voice-runtime')) { /* not requested */ } else if (isMacArm) run(`[${b}] build the packaged voice runtime`, process.execPath, [join(REPO, 'scripts', 'solomon-build-voice-runtime.mjs')], { env: { SOLOMON_UPSTREAM_ROOT: UP, SOLOMON_MODEL_ROOT: MODEL_ROOT } });
    else steps.push({ label: `[${b}] packaged voice runtime`, ok: true, detail: `HOLD — the packaged voice runtime builds on macOS arm64 only (this is ${platform()}/${arch()}); typed Solomon is unaffected` });
  }
  if (b === 'media' && ONLY.size === 0) {
    run(`[${b}] image lane (ComfyUI + FLUX weights)`, process.execPath, [join(REPO, 'scripts', 'solomon-provision-image.mjs')]);
    run(`[${b}] video lane (LTX nodes + model)`, process.execPath, [join(REPO, 'scripts', 'solomon-provision-video.mjs')]);
  }
}
const bundleFailures = steps.filter((s) => !s.ok);

// 3) Device-adaptive base setup last (dependencies + build + local models that fit + embeddings).
const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';
let setupCode = 0;
if (SKIP_SETUP) {
  report();
  if (DRY_RUN) { console.log('\nDry run complete — nothing was installed (base setup skipped: SOLOMON_PROVISION_SKIP_SETUP=1).\n'); process.exit(EXIT.OK); }
  if (bundleFailures.length) console.warn(`\n${bundleFailures.length} provisioning step(s) did not complete (• above). Re-run after fixing them — finished steps are verified and skipped.`);
  else console.log(`\nProvisioned [${wanted.join(', ')}] (base setup skipped: SOLOMON_PROVISION_SKIP_SETUP=1).\n`);
  process.exit(bundleFailures.length ? EXIT.PARTIAL : EXIT.OK);
}
process.stdout.write(`\n▶ Device-adaptive base setup\n  $ ${npm} run setup\n`);
if (DRY_RUN) {
  steps.push({ label: 'Device-adaptive base setup', ok: true, detail: 'dry run — not executed' });
} else {
  const r = spawnSync(npm, ['run', 'setup'], { cwd: REPO, stdio: 'inherit', shell: process.platform === 'win32' });
  setupCode = r.error ? 1 : (r.status ?? 1);
  steps.push({ label: 'Device-adaptive base setup', ok: setupCode === 0, detail: setupCode === 0 ? '' : setupCode === 3 ? 'built, but NOT READY — no local model (see the NOT READY block above)' : `failed (exit ${setupCode}${r.error ? `, ${r.error.code}` : ''})` });
}

report();
if (DRY_RUN) { console.log('\nDry run complete — nothing was installed.\n'); process.exit(EXIT.OK); }
if (setupCode !== 0 && setupCode !== 3) { console.error('\nBase setup FAILED — the error is above; fix it and re-run npm run provision.\n'); process.exit(EXIT.FAILED); }
if (bundleFailures.length) console.warn(`\n${bundleFailures.length} provisioning step(s) did not complete (• above). Re-run npm run provision after fixing them — finished steps are verified and skipped.`);
if (setupCode === 3) { console.log('\nNOT READY — install/start Ollama, then: npm run setup -- --models-only\n'); process.exit(EXIT.NOT_READY); }
// The launch command comes from setup, so it carries an endpoint setup took from OLLAMA_HOST (the app reads
// only SOLOMON_OLLAMA_ENDPOINT — a bare command would check localhost:11434).
const launch = capture(process.execPath, [join(REPO, 'scripts', 'fresh-clone-setup.mjs'), '--print-launch-command']);
console.log(`\nLaunch:  ${launch.ok && launch.out ? launch.out : 'npm run desktop:run'}   (first run: the "Get Solomon Ready" screen walks you through permissions — SETUP.md#first-run)`);
console.log(`Provisioned for a ${ramGb}GB machine. Upgrade the hardware and re-run \`npm run provision\` — Solomon scales up automatically.\n`);
process.exit(bundleFailures.length ? EXIT.PARTIAL : EXIT.OK);
