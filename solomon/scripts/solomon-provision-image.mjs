#!/usr/bin/env node
/**
 * solomon-provision-image.mjs  (npm run solomon:provision-image)
 *
 * Provisions the IMAGE lane so "make an image of X" produces a real PNG:
 *   1. A local ComfyUI checkout + its Python venv (the diffusion runtime).
 *   2. The Apache-2.0 FLUX.1-schnell weight set, placed in the ComfyUI model dirs
 *      ComfyUI expects: models/unet, models/clip, models/vae.
 *
 * HONEST about the constraint: these are multi-GB downloads and diffusion needs a
 * real GPU. This script only INSTALLS — it never fakes readiness. The lane stays
 * honestly OFF until the weights are here AND ComfyUI is running; then
 * server/src/runtime/media/image-generation.ts drives it.
 *
 * Licence: FLUX.1-schnell is Apache-2.0 (commercial-safe). To use a different
 * licence-clear model (e.g. a FLUX.2 schnell release), override the repo/file env
 * vars below — the image lane reads whatever filenames are installed, never hardcoded.
 */

import { existsSync, mkdirSync, statSync } from 'node:fs';
import { spawnSync, execFileSync } from 'node:child_process';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const COMFY_ROOT = process.env.SOLOMON_COMFYUI_ROOT || join(ROOT, 'desktop', 'build', 'comfyui');
const MODELS_DIR = process.env.SOLOMON_COMFYUI_MODELS_DIR || join(COMFY_ROOT, 'models');
const SUPPORTED = ['python3.12', 'python3.11', 'python3.13', 'python3.10'];

// Each entry: [huggingface repo id, file in repo, ComfyUI subdir]. Override any via env.
const WEIGHTS = [
  [process.env.SOLOMON_FLUX_DIFFUSION_REPO || 'black-forest-labs/FLUX.1-schnell', process.env.SOLOMON_FLUX_DIFFUSION_FILE || 'flux1-schnell.safetensors', 'unet'],
  [process.env.SOLOMON_FLUX_CLIP_REPO || 'comfyanonymous/flux_text_encoders', 'clip_l.safetensors', 'clip'],
  [process.env.SOLOMON_FLUX_T5_REPO || 'comfyanonymous/flux_text_encoders', 't5xxl_fp8_e4m3fn.safetensors', 'clip'],
  [process.env.SOLOMON_FLUX_VAE_REPO || 'black-forest-labs/FLUX.1-schnell', 'ae.safetensors', 'vae'],
];

function log(msg) { process.stdout.write(`[provision-image] ${msg}\n`); }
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

  // 1. ComfyUI checkout
  if (!existsSync(join(COMFY_ROOT, 'main.py'))) {
    mkdirSync(dirname(COMFY_ROOT), { recursive: true });
    log(`Cloning ComfyUI into ${COMFY_ROOT} …`);
    const clone = spawnSync('git', ['clone', '--depth', '1', 'https://github.com/comfyanonymous/ComfyUI', COMFY_ROOT], { stdio: 'inherit' });
    if (clone.status !== 0) { log('git clone of ComfyUI failed.'); process.exit(1); }
  } else {
    log('ComfyUI checkout already present — reusing.');
  }

  // 2. venv + deps
  const venv = join(COMFY_ROOT, 'venv');
  const venvPy = join(venv, 'bin', 'python');
  if (!existsSync(venvPy)) {
    log('Creating ComfyUI venv …');
    if (spawnSync(base, ['-m', 'venv', venv], { stdio: 'inherit' }).status !== 0) { log('venv creation failed.'); process.exit(1); }
  }
  log('Upgrading pip + installing ComfyUI requirements + huggingface_hub (this is large) …');
  pipOrExit(venvPy, ['install', '--upgrade', 'pip', 'wheel'], 'pip + wheel');
  pipOrExit(venvPy, ['install', '-r', join(COMFY_ROOT, 'requirements.txt'), 'huggingface_hub'], 'the ComfyUI requirements');

  const missing = WEIGHTS.filter(([, file, sub]) => !presentFile(join(MODELS_DIR, sub, file)));
  if (missing.length) stopIfGated(venvPy, missing.map(([repo]) => repo));

  // 3. Weights → the exact dirs ComfyUI + the image lane expect
  for (const [repo, file, sub] of WEIGHTS) {
    const target = join(MODELS_DIR, sub);
    mkdirSync(target, { recursive: true });
    if (presentFile(join(target, file))) { log(`Already present: ${sub}/${file}`); continue; }
    log(`Downloading ${file} from ${repo} → models/${sub} (multi-GB, stored once — no cache copy) …`);
    const dl = downloadInto(venvPy, repo, file, target);
    if (dl.status !== 0) { log(`Download of ${file} FAILED. If the repo is gated, run \`huggingface-cli login\` first, or override SOLOMON_FLUX_* to a licence-clear open mirror.`); process.exit(1); }
  }

  log('DONE. Image lane weights installed.');
  log('Start ComfyUI, then the lane is live:');
  log(`  cd ${COMFY_ROOT} && ./venv/bin/python main.py --listen 127.0.0.1 --port 8188`);
  log('Env (set for the desktop app so the lane finds it):');
  log(`  SOLOMON_COMFYUI_ENDPOINT=http://127.0.0.1:8188`);
  log(`  SOLOMON_COMFYUI_MODELS_DIR=${MODELS_DIR}`);
}

main();
