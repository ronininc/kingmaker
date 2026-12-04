#!/usr/bin/env node
/**
 * solomon-provision-video.mjs  (npm run solomon:provision-video)
 *
 * Provisions the VIDEO lane so "make a movie of X" produces a real clip:
 *   1. Reuses the ComfyUI checkout the image provisioner set up (or sets one up).
 *   2. Installs an open video model — LTX-Video (fast, open) by default — into
 *      models/checkpoints, plus the ComfyUI-LTXVideo custom nodes the graph needs.
 *
 * HONEST about the constraint: video is the heaviest lane and needs real GPU VRAM.
 * This only INSTALLS; the lane stays honestly OFF until the model is present AND
 * ComfyUI is running, then server/src/runtime/media/video-generation.ts drives it.
 *
 * Override SOLOMON_VIDEO_MODEL_REPO / _FILE to install Wan 2.2 or another
 * licence-clear model instead — the video lane discovers whatever is installed.
 */

import { existsSync, mkdirSync, statSync } from 'node:fs';
import { spawnSync, execFileSync } from 'node:child_process';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const COMFY_ROOT = process.env.SOLOMON_COMFYUI_ROOT || join(ROOT, 'desktop', 'build', 'comfyui');
const MODELS_DIR = process.env.SOLOMON_COMFYUI_MODELS_DIR || join(COMFY_ROOT, 'models');
const SUPPORTED = ['python3.12', 'python3.11', 'python3.13', 'python3.10'];

const VIDEO_REPO = process.env.SOLOMON_VIDEO_MODEL_REPO || 'Lightricks/LTX-Video';
const VIDEO_FILE = process.env.SOLOMON_VIDEO_MODEL_FILE || 'ltx-video-2b-v0.9.5.safetensors';
const CUSTOM_NODES = [
  ['ComfyUI-LTXVideo', 'https://github.com/Lightricks/ComfyUI-LTXVideo'],
];

function log(msg) { process.stdout.write(`[provision-video] ${msg}\n`); }
function pythonVersion(bin) { try { return String(execFileSync(bin, ['-c', 'import sys;print("%d.%d"%sys.version_info[:2])'], { stdio: ['ignore', 'pipe', 'ignore'] })).trim(); } catch { return null; } }
function findPython() {
  const explicit = process.env.SOLOMON_MEDIA_BASE_PYTHON;
  if (explicit && pythonVersion(explicit)) return explicit;
  for (const name of SUPPORTED) if (pythonVersion(name)) return name;
  return pythonVersion('python3') ? 'python3' : null;
}

// pip / download helpers — every status is checked; a failure stops this lane with a clear message
// instead of ending with "DONE" (the old flow ignored pip exit codes).
function pipOrExit(venvPy, args, what) {
  const r = spawnSync(venvPy, ['-m', 'pip', ...args], { stdio: 'inherit' });
  if (r.status !== 0) {
    log(`pip install of ${what} FAILED (${r.error ? r.error.code || r.error.message : `exit ${r.status}`}) — see the output above (network? disk space? Python version?). Nothing is reported as installed; fix it and re-run.`);
    process.exit(1);
  }
}
// Gated Hugging Face repos (licence acceptance + login) fail only AFTER a long wait otherwise: check first.
const GATE_CHECK_PY = [
  'import json, sys',
  'from huggingface_hub import HfApi, get_token',
  'tok = get_token(); out = []',
  'for r in json.loads(sys.argv[1]):',
  '    try:',
  '        g = HfApi().model_info(r, token=tok).gated',
  '    except Exception as e:',
  '        out.append([r, "gated" if "Gated" in type(e).__name__ else "unchecked:" + type(e).__name__]); continue',
  '    if g and not tok: out.append([r, "gated"])',
  'print(json.dumps(out))',
].join('\n');
function stopIfGated(venvPy, repos) {
  const r = spawnSync(venvPy, ['-c', GATE_CHECK_PY, JSON.stringify([...new Set(repos)])], { encoding: 'utf8' });
  let rows = [];
  try { rows = JSON.parse(String(r.stdout || '').trim().split('\n').pop() || '[]'); } catch { rows = []; }
  for (const [repo, state] of rows.filter(([, s]) => s !== 'gated')) log(`(could not pre-check ${repo}: ${state} — continuing; the download reports its own error)`);
  const gated = rows.filter(([, s]) => s === 'gated').map(([repo]) => repo);
  if (gated.length) {
    for (const repo of gated) log(`${repo} is a GATED Hugging Face repo: open https://huggingface.co/${repo}, accept its licence, then run \`huggingface-cli login\` (or set HF_TOKEN).`);
    log('Nothing was downloaded. Re-run this after logging in, or point the SOLOMON_* repo overrides at a licence-clear open mirror.');
    process.exit(1);
  }
}
// hf_hub_download(local_dir=…) writes the file straight into the ComfyUI model dir — no second multi-GB
// copy in ~/.cache/huggingface (the old flow downloaded into the cache and then shutil.copy'd it).
function downloadInto(venvPy, repo, file, target) {
  return spawnSync(venvPy, ['-c', `from huggingface_hub import hf_hub_download; hf_hub_download(repo_id=${JSON.stringify(repo)}, filename=${JSON.stringify(file)}, local_dir=${JSON.stringify(target)})`], { stdio: 'inherit' });
}
function presentFile(path) { try { return statSync(path).size > 0; } catch { return false; } }

function main() {
  const base = findPython();
  if (!base) { log('No suitable Python (3.10–3.13) found. Install one and re-run.'); process.exit(2); }
  log(`Using base interpreter: ${base} (Python ${pythonVersion(base)})`);

  if (!existsSync(join(COMFY_ROOT, 'main.py'))) {
    log('ComfyUI is not set up yet — run `npm run solomon:provision-image` first (it installs ComfyUI + its venv), then re-run this.');
    process.exit(2);
  }
  const venvPy = join(COMFY_ROOT, 'venv', 'bin', 'python');
  if (!existsSync(venvPy)) { log('ComfyUI venv missing — run `npm run solomon:provision-image` first.'); process.exit(2); }

  // Ensure the download helper is present.
  pipOrExit(venvPy, ['install', 'huggingface_hub'], 'huggingface_hub');

  // 1. Custom nodes for the LTX video graph
  const nodesDir = join(COMFY_ROOT, 'custom_nodes');
  mkdirSync(nodesDir, { recursive: true });
  for (const [name, url] of CUSTOM_NODES) {
    const dest = join(nodesDir, name);
    if (existsSync(dest)) { log(`Custom node present: ${name}`); continue; }
    log(`Cloning custom node ${name} …`);
    const clone = spawnSync('git', ['clone', '--depth', '1', url, dest], { stdio: 'inherit' });
    if (clone.status !== 0) { log(`Clone of ${name} failed — install it via ComfyUI-Manager instead.`); }
    else {
      const req = join(dest, 'requirements.txt');
      if (existsSync(req)) pipOrExit(venvPy, ['install', '-r', req], `the ${name} custom-node requirements`);
    }
  }

  // 2. Video model → models/checkpoints
  const target = join(MODELS_DIR, 'checkpoints');
  mkdirSync(target, { recursive: true });
  if (presentFile(join(target, VIDEO_FILE))) {
    log(`Already present: checkpoints/${VIDEO_FILE}`);
  } else {
    stopIfGated(venvPy, [VIDEO_REPO]);
    log(`Downloading ${VIDEO_FILE} from ${VIDEO_REPO} → models/checkpoints (multi-GB, stored once — no cache copy) …`);
    const dl = downloadInto(venvPy, VIDEO_REPO, VIDEO_FILE, target);
    if (dl.status !== 0) { log(`Download of ${VIDEO_FILE} FAILED. If gated, \`huggingface-cli login\`, or override SOLOMON_VIDEO_MODEL_REPO/_FILE to an open mirror.`); process.exit(1); }
  }

  log('DONE. Video lane model installed.');
  log('Start (or restart) ComfyUI so it loads the custom nodes:');
  log(`  cd ${COMFY_ROOT} && ./venv/bin/python main.py --listen 127.0.0.1 --port 8188`);
  log('The video lane then discovers the installed model automatically.');
}

main();
