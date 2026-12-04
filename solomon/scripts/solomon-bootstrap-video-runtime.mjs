#!/usr/bin/env node
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const scriptDir = dirname(fileURLToPath(import.meta.url));
const inferredRoot = resolve(scriptDir, '..');
const root = resolve(process.env.SOLOMON_VIDEO_RUNTIME_ROOT || inferredRoot);
const stateRoot = resolve(process.env.SOLOMON_WORKER_STATE_ROOT || join(root, 'data', 'worker-node'));
const profileIndex = process.argv.indexOf('--profile');
const profile = profileIndex >= 0 ? process.argv[profileIndex + 1] : 'preview';
const profiles = {
  preview: { engine: 'comfy', model: 'ltx-video-2b-quantized' },
  'final-ltx': { engine: 'ltx', model: 'ltx-video' },
  'balanced-vace': { engine: 'wan', model: 'wan-vace-1.3b' },
  'final-vace': { engine: 'wan', model: 'wan-vace-14b' },
};
const pinnedSources = {
  ltx: { name: 'ltx-video', url: 'https://github.com/Lightricks/LTX-Video.git', sha: '4b2d053057623ddd4d0a1d3e9cd28890e9ef487f' },
  comfy: { name: 'comfyui', url: 'https://github.com/Comfy-Org/ComfyUI.git', sha: '6e36e12970952bca210387c99b941c0bc5390b6f' },
  wan: { name: 'wan2.1', url: 'https://github.com/Wan-Video/Wan2.1.git', sha: '9737cba9c1c3c4d04b33fcad41c111989865d315' },
};
const comfyGguf = { name: 'ComfyUI-GGUF', url: 'https://github.com/city96/ComfyUI-GGUF.git', sha: '6ea2651e7df66d7585f6ffee804b20e92fb38b8a' };
if (!profiles[profile]) throw new Error(`Unknown profile ${profile}. Choose ${Object.keys(profiles).join(', ')}.`);

const selection = profiles[profile];
const sourceDefinition = pinnedSources[selection.engine];
const engineRoot = join(root, 'engines', sourceDefinition.name);
const runtimeRoot = resolve(process.env.SOLOMON_VIDEO_VENV_ROOT || join(stateRoot, 'runtimes'));
const venv = join(runtimeRoot, selection.engine === 'ltx' ? 'ltx-video-venv' : selection.engine === 'comfy' ? 'comfyui-venv' : 'wan-vace-venv');
const python = process.env.SOLOMON_BOOTSTRAP_PYTHON || ['/opt/homebrew/bin/python3.12', '/usr/local/bin/python3.12', '/usr/bin/python3'].find(existsSync);
if (!python) throw new Error('Python 3.10+ is required to bootstrap a local video worker.');
if (!existsSync(engineRoot)) throw new Error(`Pinned engine source is missing: ${engineRoot}`);

function run(binary, args, cwd = root, env = {}) {
  const result = spawnSync(binary, args, { cwd, env: { ...process.env, ...env }, stdio: 'inherit' });
  if (result.status !== 0) throw new Error(`Bootstrap command failed (${result.status}): ${binary} ${args.join(' ')}`);
}

function ensurePinnedSource(source, destination) {
  if (!existsSync(join(destination, '.git'))) {
    mkdirSync(dirname(destination), { recursive: true });
    run('git', ['clone', '--filter=blob:none', '--no-checkout', source.url, destination]);
  }
  run('git', ['fetch', '--filter=blob:none', 'origin', source.sha], destination);
  run('git', ['checkout', '--detach', source.sha], destination);
  const resolved = spawnSync('git', ['rev-parse', 'HEAD'], { cwd: destination, encoding: 'utf8' });
  if (resolved.status !== 0 || String(resolved.stdout).trim() !== source.sha) throw new Error(`Pinned source verification failed for ${source.name}.`);
}

mkdirSync(runtimeRoot, { recursive: true });
ensurePinnedSource(sourceDefinition, engineRoot);
if (selection.engine === 'comfy') ensurePinnedSource(comfyGguf, join(engineRoot, 'custom_nodes', comfyGguf.name));
if (!existsSync(join(venv, 'bin', 'python'))) run(python, ['-m', 'venv', venv]);
const managedPython = join(venv, 'bin', 'python');
run(managedPython, ['-m', 'pip', 'install', '--upgrade', 'pip', 'wheel', 'setuptools']);
if (selection.engine === 'ltx') {
  run(managedPython, ['-m', 'pip', 'install', '-e', `${engineRoot}[inference]`]);
} else if (selection.engine === 'comfy') {
  run(managedPython, ['-m', 'pip', 'install', '-r', join(engineRoot, 'requirements.txt'), '-r', join(engineRoot, 'custom_nodes', 'ComfyUI-GGUF', 'requirements.txt')]);
} else {
  run(managedPython, ['-m', 'pip', 'install', 'torch>=2.4.0', 'torchvision>=0.19.0', 'opencv-python>=4.9.0.80', 'diffusers>=0.31.0', 'transformers>=4.49.0', 'tokenizers>=0.20.3', 'accelerate>=1.1.1', 'tqdm', 'imageio', 'easydict', 'ftfy', 'imageio-ffmpeg', 'numpy>=1.23.5,<2']);
}

const acquirer = join(root, 'server', 'voice-sidecar', 'acquire_video_model.py');
const packagedAcquirer = join(root, 'server', 'acquire_video_model.py');
const acquireScript = existsSync(acquirer) ? acquirer : packagedAcquirer;
if (!existsSync(acquireScript)) throw new Error('Solomon video model acquirer is missing.');
const modelTarget = join(stateRoot, 'models', selection.model);
mkdirSync(modelTarget, { recursive: true });
run(managedPython, [acquireScript, '--model', selection.model, '--model-root', modelTarget], root, { HF_HOME: join(stateRoot, 'models', 'hf-cache') });
writeFileSync(join(modelTarget, '.ready'), `${new Date().toISOString()}\n`);
const receipt = { schemaVersion: 'solomon-video-bootstrap-v1', profile, model: selection.model, engineRoot, managedPython, modelTarget, completedAt: new Date().toISOString(), upgradeCompatible: true };
writeFileSync(join(modelTarget, 'bootstrap-receipt.json'), `${JSON.stringify(receipt, null, 2)}\n`);
console.log(JSON.stringify(receipt, null, 2));
