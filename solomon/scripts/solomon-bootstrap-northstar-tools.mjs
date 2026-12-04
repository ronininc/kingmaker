#!/usr/bin/env node
// Idempotent, pinned bootstrap for the local North-Star helpers introduced in
// the Evidence/Voice pass. Heavy tools are installed on disk and demand-loaded;
// none becomes another microphone owner, orchestrator, or authority plane.
//
// Ollama models are RAM-tier aware (M10): each model names the smallest tier it fits, using the same
// thresholds as `npm run setup` / `npm run provision` (scripts/lib/solomon-ram-tiers.mjs). A model over
// this machine's tier is skipped with a message naming it, the tier and the override
// (SOLOMON_NORTHSTAR_FORCE_MODELS=1 pulls every model).
//   --plan         print what this machine would get (models pulled / skipped, platform) and exit 0;
//                  installs nothing, runs on any platform
//   --verify-only  check an existing install (skipped models are not required)

import { createHash } from 'node:crypto';
import { chmodSync, copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, readdirSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { spawnSync } from 'node:child_process';
import { detectRamGb } from './lib/solomon-ram-tiers.mjs';
import { northstarModelPlan } from './lib/solomon-northstar-plan.mjs';

const root = resolve(import.meta.dirname, '..');
const upstreamRoot = join(root, '.solomon-upstreams');
const voiceRoot = join(root, 'desktop', 'build', 'voice-runtime');
const agentRoot = join(root, 'desktop', 'build', 'agent-runtime');
const knowledgeRoot = join(root, 'desktop', 'build', 'knowledge-runtime');
const venv = join(knowledgeRoot, 'venv');
const verifyOnly = process.argv.includes('--verify-only');
const planOnly = process.argv.includes('--plan');
const modelPlan = northstarModelPlan(detectRamGb());
const platformSupported = process.platform === 'darwin' && process.arch === 'arm64';

const repositories = [
  ['fluid-audio', 'https://github.com/FluidInference/FluidAudio.git', '5390df9752c8fc583596018360c5fd70d6fa6c75'],
  ['goose', 'https://github.com/block/goose.git', '20bb609c68f98c856b7fcc473fd1bf140b0406f0'],
  ['docling', 'https://github.com/docling-project/docling.git', 'bbdc862be38c5a5c8d023ccdf2c6be5005cfbe4f'],
  ['searxng', 'https://github.com/searxng/searxng.git', '8892414dc38dd57728b7f62f33152ea80e3b305f'],
  ['archivebox', 'https://github.com/ArchiveBox/ArchiveBox.git', '7afd0e6cf73387bc17736fd4a1f0393ae410a0b8'],
  ['activepieces', 'https://github.com/activepieces/activepieces.git', '07d9184432f3378f646deefdc5b9c1c5dc96c8e7'],
  ['river', 'https://github.com/online-ml/river.git', 'f5a1db99765b8660d86a3f424acc68409d8f3e45'],
  ['dspy', 'https://github.com/stanfordnlp/dspy.git', 'c69136b29aca4c00ca6da7667f7b80783188980e'],
];

const goose = {
  version: '1.45.0',
  url: 'https://github.com/aaif-goose/goose/releases/download/v1.45.0/goose-aarch64-apple-darwin.tar.bz2',
  sha256: '3a1b41197ff670c36b0b6285f41ccd949966ee037933f38c5e11c9356799ce58',
};
const mediaPipe = {
  url: 'https://storage.googleapis.com/mediapipe-models/holistic_landmarker/holistic_landmarker/float16/1/holistic_landmarker.task',
  sha256: 'e2dab61191e2dcd0a15f943d8e3ed1dce13c82dfa597b9dd39f562975a50c3f8',
};
const images = [
  'searxng/searxng@sha256:ec536bcd1e83577aad4cc07f7ecb9a30858a9a905d2d57c8796abc83f872a036',
  'archivebox/archivebox@sha256:1a5a37331091d9df865ead2b9c231aa5a892fc26fe0422ce6140d9e2d9532327',
];

function run(command, args, options = {}) {
  const result = spawnSync(command, args, { cwd: options.cwd ?? root, encoding: 'utf8', timeout: options.timeout ?? 20 * 60_000, stdio: options.stdio ?? 'pipe' });
  if (result.status !== 0) throw new Error(`${command} ${args.join(' ')} failed: ${String(result.stderr || result.stdout || '').trim().slice(-1200)}`);
  return String(result.stdout || '').trim();
}
function sha256(path) { return createHash('sha256').update(readFileSync(path)).digest('hex'); }
function requirePresent(path, label) { if (!existsSync(path)) throw new Error(`${label} is missing at ${path}`); }
function absoluteSymlinks(path) {
  if (!existsSync(path)) return [];
  const found=[];
  for (const entry of readdirSync(path,{withFileTypes:true})) {
    const candidate=join(path,entry.name);
    if(entry.isSymbolicLink()){const target=readlinkSync(candidate);if(isAbsolute(target))found.push({path:candidate,target});}
    else if(entry.isDirectory())found.push(...absoluteSymlinks(candidate));
  }
  return found;
}

function acquireRepository(name, url, commit) {
  const target = join(upstreamRoot, name);
  if (!existsSync(join(target, '.git'))) {
    if (verifyOnly) throw new Error(`${name} source is not installed`);
    mkdirSync(target, { recursive: true });
    run('git', ['init', '--quiet'], { cwd: target });
    run('git', ['remote', 'add', 'origin', url], { cwd: target });
    run('git', ['fetch', '--depth', '1', 'origin', commit], { cwd: target });
    run('git', ['checkout', '--quiet', '--detach', 'FETCH_HEAD'], { cwd: target });
  }
  const actual = run('git', ['rev-parse', 'HEAD'], { cwd: target });
  if (actual !== commit) throw new Error(`${name} is at ${actual}; expected pinned ${commit}. Refusing to overwrite an existing source tree.`);
  return { name, url, commit };
}

function acquireGoose(tempRoot) {
  const executable = join(agentRoot, 'goose');
  if (existsSync(executable) && run(executable, ['--version']).includes(goose.version)) {
    const license = join(upstreamRoot, 'goose', 'LICENSE');
    if (!verifyOnly && existsSync(license)) copyFileSync(license, join(agentRoot, 'LICENSE.goose'));
    if (verifyOnly) requirePresent(join(agentRoot, 'LICENSE.goose'), 'Goose license');
    return;
  }
  if (verifyOnly) throw new Error('pinned Goose runtime is not installed');
  const archive = join(tempRoot, basename(goose.url));
  run('curl', ['-fL', '--retry', '3', '--output', archive, goose.url]);
  if (sha256(archive) !== goose.sha256) throw new Error('Goose archive checksum mismatch');
  const entries = run('tar', ['-tjf', archive]).split('\n').filter(Boolean);
  if (entries.some((entry) => entry.startsWith('/') || entry.split('/').includes('..'))) throw new Error('Goose archive contains an unsafe path');
  const unpacked = join(tempRoot, 'goose'); mkdirSync(unpacked, { recursive: true });
  run('tar', ['-xjf', archive, '-C', unpacked]);
  const findExecutable = (path) => {
    for (const name of readdirSync(path)) {
      const candidate = join(path, name); const stat = statSync(candidate);
      if (stat.isDirectory()) { const nested = findExecutable(candidate); if (nested) return nested; }
      else if (name === 'goose') return candidate;
    }
    return null;
  };
  const source = findExecutable(unpacked); if (!source) throw new Error('Goose executable missing from verified archive');
  mkdirSync(agentRoot, { recursive: true }); copyFileSync(source, executable); chmodSync(executable, 0o755);
  const license = join(upstreamRoot, 'goose', 'LICENSE'); if (existsSync(license)) copyFileSync(license, join(agentRoot, 'LICENSE.goose'));
}

function acquireKnowledgeRuntime(tempRoot) {
  const python = join(venv, 'bin', 'python');
  const required = [['docling','2.117.0'],['river','0.25.0'],['dspy','3.2.1'],['mediapipe','1.0.0']];
  let installed = false;
  if (existsSync(python)) {
    const expression = `import importlib.metadata as m; assert ${JSON.stringify(required)} == [[n,m.version(n)] for n,_ in ${JSON.stringify(required)}]`;
    installed = spawnSync(python, ['-c', expression], { encoding:'utf8' }).status === 0;
  }
  if (!installed) {
    if (verifyOnly) throw new Error('pinned local knowledge Python runtime is incomplete');
    const uv = run('sh', ['-c', 'command -v uv']);
    requirePresent(uv, 'uv');
    if (!existsSync(python)) run('uv', ['venv', '--python', '3.12', venv]);
    run('uv', ['pip', 'install', '--python', python, ...required.map(([name,version]) => `${name}==${version}`)]);
  }
  // uv correctly relocates console scripts, but its venv interpreter is still
  // an absolute symlink into the installing user's cache. Bundle the standalone
  // base interpreter and make the venv link/home relative so a private-group Mac
  // does not need Robbie's filesystem—or a separate Python product.
  const bundledPython = join(knowledgeRoot, 'python');
  const bundledExecutable = join(bundledPython, 'bin', 'python3.12');
  const pythonLink = join(venv, 'bin', 'python');
  const configPath = join(venv, 'pyvenv.cfg');
  if (verifyOnly) {
    requirePresent(bundledExecutable, 'bundled CPython');
    const linkTarget = readFileSync(configPath, 'utf8');
    if (!linkTarget.includes('home = ../python/bin')) throw new Error('knowledge venv still contains a machine-bound Python home');
    const machineLinks=[...absoluteSymlinks(bundledPython),...absoluteSymlinks(venv)];
    if(machineLinks.length) throw new Error(`knowledge runtime contains machine-bound symlink ${machineLinks[0].path} -> ${machineLinks[0].target}`);
  } else {
    let basePythonRoot=dirname(dirname(realpathSync(pythonLink)));
    if(basePythonRoot===bundledPython||absoluteSymlinks(bundledPython).length){
      const discovered=run('uv',['python','find','3.12']);
      basePythonRoot=dirname(dirname(realpathSync(discovered)));
    }
    if (!existsSync(bundledExecutable)||absoluteSymlinks(bundledPython).length) {
      rmSync(bundledPython,{recursive:true,force:true});
      cpSync(basePythonRoot, bundledPython, { recursive:true, dereference:true });
      // uv's standalone distribution contains absolute convenience symlinks.
      // Their targets are inside the same base tree, so rewrite them relative
      // to the bundled copy instead of leaking the installer account path.
      for(const item of absoluteSymlinks(bundledPython)){
        if(!item.target.startsWith(`${basePythonRoot}${sep}`)) throw new Error(`bundled Python symlink escapes its source root: ${item.target}`);
        const destination=join(bundledPython,item.target.slice(basePythonRoot.length+1));
        rmSync(item.path,{force:true}); symlinkSync(relative(dirname(item.path),destination),item.path);
      }
    }
    rmSync(pythonLink, { force:true });
    symlinkSync('../../python/bin/python3.12', pythonLink);
    writeFileSync(configPath, readFileSync(configPath, 'utf8').replace(/^home = .*$/m, 'home = ../python/bin'));
  }
  const doclingModels = join(knowledgeRoot, 'models', 'docling');
  if (!existsSync(join(doclingModels, 'docling-project--docling-layout-heron', 'model.safetensors'))) {
    if (verifyOnly) throw new Error('Docling offline models are missing');
    mkdirSync(doclingModels, { recursive: true });
    run(join(venv, 'bin', 'docling-tools'), ['models', 'download', '-o', doclingModels, 'layout', 'tableformer'], { timeout: 30 * 60_000 });
  }
  const holistic = join(knowledgeRoot, 'models', 'holistic_landmarker.task');
  if (!existsSync(holistic) || sha256(holistic) !== mediaPipe.sha256) {
    if (verifyOnly) throw new Error('verified MediaPipe Holistic model is missing');
    mkdirSync(dirname(holistic), { recursive: true });
    const downloaded = join(tempRoot, 'holistic_landmarker.task');
    run('curl', ['-fL', '--retry', '3', '--output', downloaded, mediaPipe.url]);
    if (sha256(downloaded) !== mediaPipe.sha256) throw new Error('MediaPipe model checksum mismatch');
    copyFileSync(downloaded, holistic);
  }
}

function activepiecesCatalog() {
  const piecesRoot = join(upstreamRoot, 'activepieces', 'packages', 'pieces');
  const packages = [];
  const walk = (path, depth = 0) => {
    if (depth > 6) return;
    for (const name of readdirSync(path)) {
      const candidate = join(path, name); const stat = statSync(candidate);
      if (stat.isDirectory()) walk(candidate, depth + 1);
      else if (name === 'package.json') {
        try {
          const value = JSON.parse(readFileSync(candidate, 'utf8'));
          if (String(value.name || '').startsWith('@activepieces/piece-')) packages.push({ id:String(value.name).replace('@activepieces/piece-',''), name:value.name, version:String(value.version || 'source') });
        } catch { /* invalid upstream package is excluded */ }
      }
    }
  };
  walk(piecesRoot);
  packages.sort((left,right) => left.id.localeCompare(right.id));
  const catalogPath=join(knowledgeRoot, 'activepieces-components.json');
  if (verifyOnly) {
    requirePresent(catalogPath,'packaged Activepieces component catalog');
    const installed=JSON.parse(readFileSync(catalogPath,'utf8'));
    if(installed.sourceCommit!==repositories.find(([name])=>name==='activepieces')[2]||installed.components?.length!==packages.length) throw new Error('packaged Activepieces catalog does not match the pinned source');
  } else writeFileSync(catalogPath, JSON.stringify({ sourceCommit:repositories.find(([name]) => name === 'activepieces')[2], executionAuthority:'SOLOMON_CONNECTOR_ORCHESTRATOR', components:packages }, null, 2));
  return packages.length;
}

function acquireFluidAudio() {
  const source = join(upstreamRoot, 'fluid-audio');
  const executable = join(source, '.build', 'release', 'fluidaudiocli');
  if (!existsSync(executable)) {
    if (verifyOnly) throw new Error('FluidAudio release binary is missing');
    run('swift', ['build', '-c', 'release', '--product', 'fluidaudiocli'], { cwd:source, timeout:30*60_000, stdio:'inherit' });
  }
  const model = join(process.env.HOME || '', 'Library', 'Application Support', 'FluidAudio', 'Models', 'parakeet-tdt-ctc-110m');
  if (!existsSync(join(model, 'config.json'))) {
    if (verifyOnly) throw new Error('FluidAudio Parakeet TDT-CTC-110M model is missing');
    const probe = join(knowledgeRoot, 'fluid-model-probe.wav');
    const header = Buffer.alloc(44 + 16_000 * 2); header.write('RIFF'); header.writeUInt32LE(header.length - 8, 4); header.write('WAVEfmt ', 8); header.writeUInt32LE(16, 16); header.writeUInt16LE(1, 20); header.writeUInt16LE(1, 22); header.writeUInt32LE(16_000, 24); header.writeUInt32LE(32_000, 28); header.writeUInt16LE(2, 32); header.writeUInt16LE(16, 34); header.write('data', 36); header.writeUInt32LE(32_000, 40); writeFileSync(probe, header);
    run(executable, ['transcribe', probe, '--model-version', 'tdt-ctc-110m', '--output-json', `${probe}.json`], { timeout:20*60_000 });
  }
  if (!verifyOnly) run(process.execPath, [join(root, 'scripts', 'solomon-build-voice-runtime.mjs')], { timeout:30*60_000, stdio:'inherit' });
  requirePresent(join(voiceRoot, 'stt', 'fluidaudiocli'), 'packaged FluidAudio executable');
  requirePresent(join(voiceRoot, 'models', 'fluid-audio', 'parakeet-tdt-ctc-110m', 'config.json'), 'packaged FluidAudio model');
}

function acquireModelsAndServices() {
  for (const skip of modelPlan.skipped) console.warn(`[northstar] ${skip.message}`);
  for (const note of modelPlan.notes) console.log(`[northstar] ${note}`);
  for (const model of modelPlan.pull) {
    const present = spawnSync('ollama', ['show', model], { encoding:'utf8' }).status === 0;
    if (!present) { if (verifyOnly) throw new Error(`${model} is missing`); run('ollama', ['pull', model], { timeout:30*60_000, stdio:'inherit' }); }
  }
  // SearXNG et al. are demand-loaded RUNTIME services (a private meta-search backend),
  // NOT packaged build assets — the desktop build never bundles a container image. A down
  // Docker daemon must therefore NOT abort build-asset generation (the Activepieces catalog
  // + manifest that follow). Provision the images when Docker is up; otherwise warn and skip
  // so the runtime-complete BUILD still proceeds. `verifyOnly` stays strict.
  const dockerDaemonUp = spawnSync('docker', ['info'], { encoding:'utf8' }).status === 0;
  for (const image of images) {
    if (!dockerDaemonUp) {
      if (verifyOnly) throw new Error(`${image} is missing (Docker daemon unavailable)`);
      console.warn(`[northstar] Docker daemon unavailable — skipping runtime-service image ${image}. Start Docker to provision the live search service; build assets continue without it.`);
      continue;
    }
    const present = spawnSync('docker', ['image', 'inspect', image], { encoding:'utf8' }).status === 0;
    if (!present) { if (verifyOnly) throw new Error(`${image} is missing`); run('docker', ['pull', image], { timeout:30*60_000, stdio:'inherit' }); }
  }
}

if (planOnly) {
  console.log(`North-Star tools plan (nothing is installed) · ${modelPlan.ramGb} GB RAM · ${modelPlan.tier} tier${modelPlan.forced ? ' · SOLOMON_NORTHSTAR_FORCE_MODELS=1' : ''}`);
  console.log(`  platform: ${process.platform}/${process.arch}${platformSupported ? '' : ' — NOT SUPPORTED: the real run refuses (it is pinned for macOS arm64)'}`);
  console.log(`  pull models: ${modelPlan.pull.join(', ') || '(none)'}`);
  for (const skip of modelPlan.skipped) console.log(`  ${skip.message}`);
  for (const note of modelPlan.notes) console.log(`  note: ${note}`);
  console.log(`  pinned sources: ${repositories.map(([name]) => name).join(', ')}`);
  console.log(`  runtime images (only when Docker is running): ${images.length}`);
  console.log(`NORTHSTAR_PLAN_JSON ${JSON.stringify({ ...modelPlan, platform: `${process.platform}/${process.arch}`, platformSupported })}`);
  process.exit(0);
}
if (!platformSupported) throw new Error('This bootstrap profile is pinned for the private Apple-silicon build. Add a platform profile rather than mixing binaries.');
mkdirSync(upstreamRoot, { recursive:true }); mkdirSync(agentRoot, { recursive:true }); mkdirSync(knowledgeRoot, { recursive:true });
const tempRoot = mkdtempSync(join(tmpdir(), 'solomon-northstar-bootstrap-'));
try {
  const sources = repositories.map(([name,url,commit]) => acquireRepository(name,url,commit));
  acquireGoose(tempRoot);
  acquireKnowledgeRuntime(tempRoot);
  acquireFluidAudio();
  acquireModelsAndServices();
  const componentCount = activepiecesCatalog();
  const manifest = { version:1, platform:'darwin-arm64', installedAt:new Date().toISOString(), sources, goose, mediaPipe, images, models:{ ramGb:modelPlan.ramGb, tier:modelPlan.tier, forced:modelPlan.forced, pulled:modelPlan.pull, skipped:modelPlan.skipped.map(({model,minTier}) => ({model,minTier})) }, activepiecesComponents:componentCount, demandLoaded:true };
  if (verifyOnly) requirePresent(join(knowledgeRoot, 'northstar-tools-manifest.json'), 'North-Star tools manifest');
  else writeFileSync(join(knowledgeRoot, 'northstar-tools-manifest.json'), JSON.stringify(manifest, null, 2));
  console.log(`NORTHSTAR_TOOLS_${verifyOnly ? 'VERIFY' : 'BOOTSTRAP'}_PASS · ${sources.length} pinned sources · ${componentCount} connector components · models ${modelPlan.pull.join(', ')}${modelPlan.skipped.length ? ` (skipped for the ${modelPlan.tier} tier: ${modelPlan.skipped.map((s) => s.model).join(', ')})` : ''} · demand-loaded`);
} finally {
  // This path was created by mkdtemp above and contains download/extraction
  // scratch only; installed runtimes live outside it.
  rmSync(tempRoot, { recursive:true, force:true });
}
