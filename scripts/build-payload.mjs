#!/usr/bin/env node
// Build THE Kingmaker payload: one file, kingmaker-payload.tar, holding Resources/sol-ghost whole (lib/payload.mjs
// PAYLOAD_PARTS) with payload.json, the list of every file and its SHA-256. Any builder of Kingmaker.app (the
// engine build, scripts/build-app.sh) unpacks this one file into Contents/Resources and copies nothing else of
// Kingmaker's, so it can't leave a folder behind.
//
//   node scripts/build-payload.mjs [--out <dir>]          → <dir>/kingmaker-payload.tar (+ .sha256), default dist/payload
//
// macOS resolver builds supply the admitted inputs via KINGMAKER_RESOLVER_PAYLOAD_INPUTS.
// Before it says done it unpacks its own tar into a scratch folder, checks every file against the list, and runs the
// unpacked `kingmaker version`: a payload that doesn't start is never handed on.
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { chmodSync, cpSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildManifest, checkPayload, PAYLOAD_FILE, PAYLOAD_PARTS, payloadFiles, payloadProblem } from '../lib/payload.mjs';

import { checkStudioDependencies } from './check-studio-dependencies.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
// Bind only the named first-party modules from the private Studio
// Operations source checkout. Never walk that checkout or copy its state.
function addStudioControlSources(sources, root, directory) {
  if (!directory) throw Error('Studio control source inputs not staged (KINGMAKER_STUDIO_CONTROL_INPUTS)');
  const dir = realpathSync(directory);
  const lock = JSON.parse(readFileSync(join(root,'scripts/studio-control-source-lock.json'),'utf8'));
  for (const [file, expected] of Object.entries(lock)) {
    if (!/^studio\/control\/studio-[a-z-]+\.mjs$/.test(file) || !/^[a-f0-9]{64}$/.test(expected))
      throw Error('Invalid Studio control source lock');
    const input = join(dir,file);
    if (!lstatSync(input).isFile() || realpathSync(input) !== input ||
      createHash('sha256').update(readFileSync(input)).digest('hex') !== expected)
      throw Error('Studio control source pin mismatch: '+file);
    sources.set(file,input);
  }
}
const STUDIO_TENSOR_PARTS = Object.freeze([
  ['jev-tensor-slot', 'adapterSha256'],
  ['libllama.0.dylib', 'libllamaSha256'],
]);
function addStudioTensorSources(sources, directory) {
  if (!directory) throw Error('Studio tensor release inputs are not assembled (KINGMAKER_STUDIO_TENSOR_INPUTS)');
  const dir = realpathSync(directory);
  const exact = name => {
    const path = join(dir, name);
    if (!lstatSync(path).isFile() || realpathSync(path) !== path) throw Error('Unverified studio tensor input: ' + name);
    return path;
  };
  const pinFile = exact('pins.json');
  const pins = JSON.parse(readFileSync(pinFile, 'utf8'));
  for (const [name, field] of STUDIO_TENSOR_PARTS) {
    const input = exact(name);
    const actual = createHash('sha256').update(readFileSync(input)).digest('hex');
    if (pins[field] !== actual) throw Error('Signed Studio tensor hash mismatch: ' + name);
    if (process.platform === 'darwin')
      execFileSync('/usr/bin/codesign', ['--verify','--strict', input], { stdio: 'pipe' });
    else throw Error('Studio tensor packaging requires the macOS build host');
    sources.set('bin/jev-tensors/' + name, input);
  }
  sources.set('bin/jev-tensors/pins.json', pinFile);
}
export const PAYLOAD_TAR = 'kingmaker-payload.tar';

export function buildPayload({ root = ROOT, out = join(ROOT, 'dist', 'payload'),
  resolverInputs = process.env.KINGMAKER_RESOLVER_PAYLOAD_INPUTS, tensorInputs = process.env.KINGMAKER_STUDIO_TENSOR_INPUTS, controlInputs = process.env.KINGMAKER_STUDIO_CONTROL_INPUTS, requireStudioStack = false } = {}) {
  if (requireStudioStack) {
    const report = checkStudioDependencies(root);
    if (!report.ok) throw new Error('Studio stack missing: ' + report.results.filter(r => !r.ok).map(r => r.id).join(', '));
  }
  const sources = new Map(payloadFiles(root).map(file => [file, join(root, file)]));
  if (requireStudioStack) {
    addStudioControlSources(sources, root, controlInputs);
    addStudioTensorSources(sources, tensorInputs);
  }
  if (resolverInputs) {
    const lock = JSON.parse(readFileSync(join(ROOT, 'scripts/macos-resolver-payload-lock.json'), 'utf8'));
    for (const [file, expected] of Object.entries(lock)) {
      const input = join(resolverInputs, file);
      const actual = createHash('sha256').update(readFileSync(input)).digest('hex');
      if (actual !== expected) throw new Error(`resolver payload input hash mismatch: ${file}`);
      sources.set(file, input);
    }
    const daemon = 'native/mesh-sentinel/daemon.mjs';
    sources.set(daemon, join(root, daemon));
  }
  const files = [...sources.keys()].sort();
  rmSync(out, { recursive: true, force: true });
  const stage = join(out, 'stage', 'sol-ghost');
  for (const f of files) { mkdirSync(dirname(join(stage, f)), { recursive: true }); cpSync(sources.get(f), join(stage, f), { preserveTimestamps: true, verbatimSymlinks: true });
    // Staging explicitly requires executable entry points. Git can preserve a
    // shebang file as0644, so normalize only the private output copy.
    const target=join(stage,f);if(f==='bin/kingmaker'||readFileSync(target).subarray(0,2).toString()==='#!')chmodSync(target,0o755);
  }
  writeFileSync(join(stage, PAYLOAD_FILE), buildManifest(stage, { files }));
  const tar = join(out, PAYLOAD_TAR);
  execFileSync('tar', ['-cf', tar, '-C', join(out, 'stage'), 'sol-ghost'], { env: { ...process.env, COPYFILE_DISABLE: '1' } });
  rmSync(join(out, 'stage'), { recursive: true, force: true });
  const sha = createHash('sha256').update(readFileSync(tar)).digest('hex');
  writeFileSync(`${tar}.sha256`, `${sha}  ${PAYLOAD_TAR}\n`);
  const proof = provePayload(tar);
  return { tar, sha256: sha, files: files.length + 1, version: proof.version };
}

/** Unpack a payload tar into scratch, check every file, and run its `kingmaker version`. Throws on anything short. */
export function provePayload(tar) {
  const scratch = mkdtempSync(join(tmpdir(), 'km-payload-proof-'));
  try {
    execFileSync('tar', ['-xf', tar, '-C', scratch]);
    const dir = join(scratch, 'sol-ghost');
    const r = checkPayload(dir, { deep: true });
    if (!r.ok || !r.listed) throw new Error(payloadProblem(r) || 'the payload carries no file list');
    const version = execFileSync(process.execPath, [join(dir, 'lib', 'kingmaker.mjs'), 'version'], { encoding: 'utf8', env: { ...process.env, KINGMAKER_ADDONS: 'off' } }).trim();
    if (version !== r.version) throw new Error(`the unpacked Kingmaker says ${version || 'nothing'}, the list says ${r.version}`);
    return { version, files: r.checked };
  } finally { rmSync(scratch, { recursive: true, force: true }); }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const i = process.argv.indexOf('--out');
  const r = buildPayload({ ...(i > 0 ? { out: resolve(process.argv[i + 1]) } : {}), requireStudioStack: process.argv.includes('--require-studio-stack') });
  console.log(`✓ ${r.tar}: Kingmaker ${r.version}, ${r.files} files (${PAYLOAD_PARTS.join(', ')}), sha256 ${r.sha256.slice(0, 16)}…; unpacked, checked and started.`);
  console.log(`  Builders: tar -xf ${PAYLOAD_TAR} -C <Kingmaker.app>/Contents/Resources   (then sign the app)`);
}
