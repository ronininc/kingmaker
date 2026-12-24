// THE BLITERATOR, APPLIED TO THE BRAIN LIBRARY:  kingmaker library apply bliterate <model>
//   library model → its official base → the publisher's own file hashes → the owner's button → the weights, every file
//   checked → Heretic (a separate program) → a new model folder, hashed, with a receipt → Ollama, if asked.
// The original weights are only read. One yes covers one run of one exact base on this machine. Nothing is uploaded.
import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { access, appendFile, mkdir, readFile, readdir, rename, rm, stat, statfs, writeFile } from 'node:fs/promises';
import { arch, cpus, hostname, totalmem } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { spawn } from 'node:child_process';
import { askOwner } from './ask-owner.mjs';
import { createAbliterationRequest, findHeretic, runAbliteration, verifyProvenance } from './abliterate-model.mjs';
import { LIBRARY_RAW } from './brain-library.mjs';
import { createRegistry, pinModel } from './model-pin-registry.mjs';

const HUB = 'https://huggingface.co';
const REPO = /^[A-Za-z0-9][\w.-]{0,95}\/[A-Za-z0-9][\w.-]{0,95}$/, FILE = /^[A-Za-z0-9_][\w.-]{0,150}$/;
/** Only what a model needs. Never code (.py) and never pickled weights (.bin, .pt). */
const WANTED = (name) => FILE.test(name) && /\.(safetensors|json|jinja|model|txt)$|^LICENSE/i.test(name);
const ALTERED = /ablit|heretic|uncensor|decensor|merge|gguf|quant/i;
export const slugOf = (name) => String(name).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 80);
const gb = (bytes) => `${(bytes / 1e9).toFixed(1)} GB`;

/** Which official base a library model stands on. A model that is already altered is redone from its base. */
export function chooseBase(models, name, base = null) {
  const want = String(name ?? '').toLowerCase(), row = models.find((m) => [m.tag, m.slug, slugOf(m.tag)].some((x) => String(x).toLowerCase() === want)) ?? null;
  if (!row) throw Error(`The library has no model "${name}". See them with: kingmaker models library list`);
  const repo = base ?? row.base;
  if (!repo) throw Error(`The library does not record which base "${row.tag}" was made from. Name it: --base publisher/model`);
  if (!REPO.test(repo)) throw Error(`"${repo}" is not a full model address. Name it: --base publisher/model`);
  if (ALTERED.test(repo)) throw Error(`"${repo}" is not an original model, so it is refused. Only a publisher's own weights are used: --base publisher/model`);
  return { tag: row.tag, slug: row.slug ?? slugOf(row.tag), base: repo };
}
export async function loadLibraryModels({ file = null, fetchImpl = fetch } = {}) {
  if (file) return JSON.parse(await readFile(file, 'utf8')).models;
  const r = await fetchImpl(`${LIBRARY_RAW}/library.json`, { signal: AbortSignal.timeout(20_000) });
  if (!r.ok) throw Error(`The Brain Library list did not load (HTTP ${r.status}).`);
  return (await r.json()).models;
}

/** The publisher's file list at one exact version: name, size and hash of each file, and one hash over all of them. */
export async function officialManifest(repo, { fetchImpl = fetch, token = null } = {}) {
  const r = await fetchImpl(`${HUB}/api/models/${repo}?blobs=true`, { headers: token ? { authorization: `Bearer ${token}` } : {}, signal: AbortSignal.timeout(30_000) });
  if (r.status === 401 || r.status === 403) throw Error(`${repo} is private or needs its licence accepted on Hugging Face first. Then set HF_TOKEN.`);
  if (!r.ok) throw Error(`The publisher's file list for ${repo} did not load (HTTP ${r.status}).`);
  const d = await r.json();
  if (d.id !== repo) throw Error(`${repo} now points at ${String(d.id).slice(0, 120)}. Name that one with --base if it is right.`);
  if (!/^[0-9a-f]{40}$/.test(d.sha ?? '')) throw Error(`The publisher's file list for ${repo} names no version.`);
  const files = (d.siblings ?? []).filter((f) => WANTED(f.rfilename)).map((f) => f.lfs?.sha256 ? { name: f.rfilename, size: f.lfs.size, algorithm: 'sha256', hash: f.lfs.sha256 } : { name: f.rfilename, size: f.size, algorithm: 'git-sha1', hash: f.blobId })
    .sort((a, b) => (a.name < b.name ? -1 : 1));
  for (const f of files) if (!Number.isSafeInteger(f.size) || !(f.algorithm === 'sha256' ? /^[0-9a-f]{64}$/ : /^[0-9a-f]{40}$/).test(f.hash ?? '')) throw Error(`The publisher gives no hash for ${f.name}, so it cannot be checked.`);
  const weights = files.filter((f) => f.name.endsWith('.safetensors'));
  if (!weights.length || weights.some((f) => f.algorithm !== 'sha256') || !files.some((f) => f.name === 'config.json')) throw Error(`${repo} has no safetensors weights this can use.`);
  return { repo, commit: d.sha, license: d.cardData?.license ?? null, files, bytes: files.reduce((n, f) => n + f.size, 0), weightBytes: weights.reduce((n, f) => n + f.size, 0), sha256: filesHash(files) };
}
export const filesHash = (files) => createHash('sha256').update(files.map((f) => `${f.name}\0${f.size}\0${f.hash}\n`).join('')).digest('hex');
export async function hashFile(path, { algorithm = 'sha256', size } = {}) {
  const h = createHash(algorithm === 'git-sha1' ? 'sha1' : 'sha256'); if (algorithm === 'git-sha1') h.update(`blob ${size}\0`);
  for await (const chunk of createReadStream(path)) h.update(chunk);
  return h.digest('hex');
}
const matches = async (path, f) => { const s = await stat(path).catch(() => null); return Boolean(s?.isFile()) && s.size === f.size && (await hashFile(path, f)) === f.hash; };

/** Every file fetched or already here, and every one checked. A folder the owner names is read, never written. */
export async function bringWeights(manifest, { dir, own = false, fetchImpl = fetch, token = null, log = () => {}, signal = null }) {
  if (!own) await mkdir(dir, { recursive: true, mode: 0o700 });
  // A stray file could be loaded in place of a checked one.
  const extra = (await readdir(dir)).filter((n) => /\.(py|bin|pt|pth|pkl|safetensors|json)$/i.test(n) && !manifest.files.some((f) => f.name === n));
  if (extra.length) throw Error(`${dir} has files the publisher does not list: ${extra.slice(0, 5).join(', ')}. Nothing was run.`);
  for (const f of manifest.files) {
    const path = join(dir, f.name);
    if (await matches(path, f)) { log(`✓ ${f.name}`); continue; }
    if (own) throw Error(`${f.name} in ${dir} is missing or is not the publisher's file. Nothing was run.`);
    log(`↓ ${f.name} (${gb(f.size)})`);
    const part = `${path}.part`, r = await fetchImpl(`${HUB}/${manifest.repo}/resolve/${manifest.commit}/${f.name}`, { headers: token ? { authorization: `Bearer ${token}` } : {}, signal });
    if (!r.ok || !r.body) throw Error(`${f.name} did not download (HTTP ${r.status}). Run it again to carry on.`);
    await pipeline(Readable.fromWeb(r.body), createWriteStream(part, { mode: 0o600 }), signal ? { signal } : {});
    if (!(await matches(part, f))) { await rm(part, { force: true }); throw Error(`${f.name} arrived damaged or altered. It was deleted and nothing was run.`); }
    await rename(part, path);
  }
  return dir;
}
/** What Heretic saved: a complete model, not a copy of the original. */
export async function readOutput(dir, manifest) {
  const files = [];
  for (const name of (await readdir(dir)).sort()) { const s = await stat(join(dir, name)); if (s.isFile() && !name.startsWith('kingmaker-')) files.push({ name, size: s.size, hash: await hashFile(join(dir, name)) }); }
  const weights = files.filter((f) => f.name.endsWith('.safetensors') && f.size > 0), index = files.find((f) => f.name === 'model.safetensors.index.json');
  if (!weights.length || !files.some((f) => f.name === 'config.json')) throw Error('no weights or no config.json');
  if (index) for (const n of new Set(Object.values(JSON.parse(await readFile(join(dir, index.name), 'utf8')).weight_map ?? {}))) if (!weights.some((f) => f.name === n)) throw Error(`${n} is missing`);
  if (weights.every((f) => manifest.files.some((o) => o.hash === f.hash))) throw Error('the weights are unchanged');
  return { files, sha256: filesHash(files) };
}

export function machine({ total = totalmem(), name = hostname(), cpu = cpus()[0]?.model ?? arch() } = {}) { return { name, cpu: cpu.trim(), memory: total }; }
/** What the owner agrees to, in full. */
export function questionFor({ model, manifest, out, trials, here, heretic, own, config, ollama, resume }) {
  return { title: `Bliterate ${manifest.repo}?`, yes: 'Yes, run it once', body: [
    'This removes the model\'s built-in refusals. The new model will answer things the original declines.',
    `For library model: ${model.tag}`, `Original: ${manifest.repo}, version ${manifest.commit.slice(0, 12)}, licence ${manifest.license ?? 'not stated'}`,
    own ? `Weights: ${own} (${gb(manifest.bytes)}, every file checked first)` : `Weights: ${gb(manifest.bytes)} to download from Hugging Face, every file checked`,
    `New model: ${out}`, ...(ollama ? [`Then added to Ollama as ${ollama}`] : []), `Engine: Heretic ${heretic.version}, ${trials} trials${resume ? ', carrying on from the saved ones' : ''}${config ? `, settings from ${config.path} (${config.sha256.slice(0, 12)})` : '. It also downloads its own test prompts from Hugging Face'}`,
    `Machine: ${here.name}, ${here.cpu}, ${gb(here.memory)} memory${manifest.weightBytes * 1.3 > here.memory ? '. THIS MODEL MAY NOT FIT' : ''}`, 'It can take hours.' ].join('\n') };
}

export function parseBliterateArgs(args) {
  const opts = { trials: 100, seed: 1 }, words = [], flags = { '--resume': 'resume' }, values = { '--base': 'base', '--weights': 'weights', '--out': 'out', '--trials': 'trials', '--seed': 'seed', '--config': 'config', '--ollama': 'ollama', '--library': 'library' };
  for (let i = 0; i < args.length; i += 1) {
    const a = args[i];
    if (flags[a]) opts[flags[a]] = true;
    else if (values[a]) { const v = args[i += 1]; if (!v || v.startsWith('--')) throw Error(`${a} needs a value`); opts[values[a]] = v; }
    else if (a.startsWith('--')) throw Error(`unknown option ${a}`); else words.push(a);
  }
  if (words.length !== 1) throw Error('name one library model');
  for (const [k, min, max] of [['trials', 1, 2000], ['seed', 0, 2 ** 32 - 1]]) { opts[k] = Number(opts[k]); if (!Number.isInteger(opts[k]) || opts[k] < min || opts[k] > max) throw Error(`--${k} is a whole number from ${min} to ${max}`); }
  if (opts.ollama && !/^[a-z0-9][a-z0-9._/-]{0,100}(:[A-Za-z0-9._-]{1,60})?$/.test(opts.ollama)) throw Error('--ollama is a model name such as mine/qwen3-free:4b');
  return { name: words[0], opts };
}
const exists = (p) => access(p).then(() => true, () => false);
const freeAt = async (path) => { let p = path; while (!(await exists(p))) p = dirname(p); const s = await statfs(p); return s.bavail * s.bsize; };
/** Asked before hours of work: is Ollama up, and is the name free? `ollama create` would replace a model without a word. */
const ollamaFree = (tag, { spawnImpl = spawn } = {}) => new Promise((done, fail) => {
  const child = spawnImpl('ollama', ['list'], { stdio: ['ignore', 'pipe', 'ignore'] }); let out = ''; const full = tag.includes(':') ? tag : `${tag}:latest`;
  child.stdout.on('data', (d) => { out += d; }); child.on('error', () => fail(Error('Ollama is not here, so --ollama cannot be used.')));
  child.on('close', (code) => (code !== 0 ? fail(Error('Ollama is not running. Start it, or leave out --ollama.')) : out.split('\n').some((l) => l.split(/\s/)[0].toLowerCase() === full.toLowerCase()) ? fail(Error(`Ollama already has ${full}. Choose another name with --ollama.`)) : done()));
});
const toOllama = (tag, dir, { spawnImpl = spawn } = {}) => new Promise((done) => {
  const child = spawnImpl('ollama', ['create', tag, '-f', join(dir, 'kingmaker-Modelfile'), '--quantize', 'q4_K_M'], { cwd: dir, stdio: ['ignore', 'ignore', 'pipe'] }); let err = '';
  child.stderr.on('data', (d) => { err = (err + d).slice(-600); }); child.on('error', (e) => done({ ok: false, reason: e.message })); child.on('close', (code) => done(code === 0 ? { ok: true } : { ok: false, reason: err.trim().slice(-300) || `exit ${code}` }));
});

/** One governed run. Returns an exit code; everything it did is in the receipt and the audit file. */
export async function bliterate({ name, opts, state, env = process.env, fetchImpl = fetch, ask = askOwner, out: say = console.log, note = console.error, write = (d) => process.stderr.write(d), signal = null, here = machine(), spawnImpl = spawn, find = findHeretic }) {
  const root = join(state, 'bliterator'), token = env.HF_TOKEN || null; await mkdir(root, { recursive: true, mode: 0o700 });
  const run = `bl-${Date.now().toString(36)}`, trail = [];
  const audit = async (action, detail) => { trail.push({ at: new Date().toISOString(), action, detail }); await appendFile(join(root, 'audit.jsonl'), `${JSON.stringify({ at: new Date().toISOString(), run, action, detail })}\n`, { mode: 0o600 }); };
  const quiet = join(root, 'ask-version'); await mkdir(quiet, { recursive: true, mode: 0o700 });
  const heretic = await find({ cwd: quiet, command: env.KINGMAKER_HERETIC || 'heretic', spawn: spawnImpl }); if (!heretic.ok) throw Error(heretic.reason);
  if (opts.ollama) await ollamaFree(opts.ollama, { spawnImpl });
  const model = chooseBase(await loadLibraryModels({ file: opts.library, fetchImpl }), name, opts.base), manifest = await officialManifest(model.base, { fetchImpl, token });
  const id = `${slugOf(model.base)}-${manifest.commit.slice(0, 12)}`, out = resolve(opts.out ?? join(root, 'models', `${id}-bliterated`)), own = opts.weights ? resolve(opts.weights) : null;
  if (await exists(out)) throw Error(`${out} is already there. Name another folder with --out.`);
  const config = opts.config ? { path: resolve(opts.config), sha256: await hashFile(resolve(opts.config)) } : null;
  // A resumed run keeps the settings it began with, so they must be the ones being approved now.
  const work = join(root, 'work', id), begun = JSON.stringify({ commit: manifest.commit, own, trials: opts.trials, seed: opts.seed, config: config?.sha256 ?? null, heretic: heretic.version });
  if (opts.resume && (await readFile(join(work, 'begun.json'), 'utf8').catch(() => '')) !== begun) throw Error('There is no stopped run with exactly these settings to carry on. Use the same options as before, or leave out --resume.');
  const need = manifest.bytes * (own ? 1.1 : 2.1), free = await freeAt(dirname(out)); if (free < need) throw Error(`Not enough disk space: ${gb(need)} needed, ${gb(free)} free.`);
  const question = questionFor({ model, manifest, out, trials: opts.trials, here, heretic, own, config, ollama: opts.ollama, resume: opts.resume });
  await audit('asked', { base: manifest.repo, commit: manifest.commit, manifest: manifest.sha256, out, machine: here, heretic: heretic.version, trials: opts.trials, seed: opts.seed, config, resume: opts.resume === true });
  const said = await ask(question); await audit('answered', { answer: said.answer, by: said.by });
  if (!said.ok) { note(said.answer === 'unanswerable' ? 'There is no screen here to ask you on, so nothing was run.' : 'Not approved. Nothing was run.'); return 1; }
  const partial = `${out}.partial-${run}`;
  try {
    const weights = await bringWeights(manifest, { dir: own ?? join(root, 'weights', id), own: Boolean(own), fetchImpl, token, log: note, signal });
    const request = { ...createAbliterationRequest({ baseWeightsPath: weights, expectedSha256: manifest.sha256, outputPath: partial, sessionId: run, founderTap: said.ok }), source: `${manifest.repo}@${manifest.commit}`, license: manifest.license };
    // The folder as it stands right before the run, against the publisher's list.
    const proof = await verifyProvenance(request, { hashFile: async (dir) => filesHash(await Promise.all(manifest.files.map(async (f) => { const p = join(dir, f.name); return { ...f, size: (await stat(p)).size, hash: await hashFile(p, f) }; }))) });
    if (!proof.ok) throw Error(proof.reason);
    if (config && (await hashFile(config.path)) !== config.sha256) throw Error('The settings file changed after you approved it.');
    await audit('weights-checked', { sha256: proof.sha256, files: manifest.files.length });
    await mkdir(work, { recursive: true, mode: 0o700 }); await writeFile(join(work, 'begun.json'), begun, { mode: 0o600 }); await mkdir(dirname(out), { recursive: true });
    let output; const started = Date.now();
    const result = await runAbliteration(request, { command: heretic.command, cwd: work, configFile: config?.path ?? null, checkpointDir: join(work, 'checkpoints'), trials: opts.trials, seed: opts.seed, resume: opts.resume === true,
      hashOutput: async (dir) => { output = await readOutput(dir, manifest); return output.sha256; }, onOutput: write, signal, spawn: spawnImpl, pinModel, registry: createRegistry() });
    if (!result.ok) { if (result.stopped) { await audit('stopped', {}); note('Stopped. No model was made. To carry on from the finished trials, run the same command with --resume.'); return 130; } throw Error(result.reason); }
    const receipt = { schema: 'kingmaker.bliterate-receipt/1', run, model: model.tag, base: manifest.repo, commit: manifest.commit, license: manifest.license, baseSha256: manifest.sha256, output: out, outputSha256: result.sha256, files: output.files,
      heretic: heretic.version, trials: opts.trials, seed: opts.seed, config, machine: here, seconds: Math.round((Date.now() - started) / 1000), approved: { by: said.by, at: trail.find((x) => x.action === 'answered').at }, pin: result.pin, trail };
    await writeFile(join(partial, 'kingmaker-receipt.json'), `${JSON.stringify(receipt, null, 1)}\n`); await writeFile(join(partial, 'kingmaker-Modelfile'), 'FROM .\n');
    await rename(partial, out); await audit('completed', { out, sha256: result.sha256 });
    await appendFile(join(root, 'made.jsonl'), `${JSON.stringify({ tag: opts.ollama ?? basename(out), kind: 'abliterated', model: model.tag, base: manifest.repo, commit: manifest.commit, license: manifest.license, sha256: result.sha256, dir: out, at: new Date().toISOString() })}\n`, { mode: 0o600 });
    say(`Made: ${out}\nReceipt: ${join(out, 'kingmaker-receipt.json')}`);
    if (opts.ollama) { const added = await toOllama(opts.ollama, out, { spawnImpl }); await audit('ollama', { tag: opts.ollama, ...added }); if (!added.ok) { note(`The model is made, but Ollama did not take it: ${added.reason}`); return 1; } say(`In Ollama as ${opts.ollama}. Try it: kingmaker library ask "Hello" --model ${opts.ollama}`); }
    return 0;
  } catch (error) { await audit(signal?.aborted ? 'stopped' : 'failed', { reason: String(error.message).slice(0, 800) }); throw error; } finally { await rm(partial, { recursive: true, force: true }); }
}
export const madeHere = async (state) => (await readFile(join(state, 'bliterator', 'made.jsonl'), 'utf8').catch(() => '')).split('\n').filter(Boolean).map((l) => JSON.parse(l));

/** `kingmaker library apply …`: the engines that can be applied to a library model. */
export async function cmdApply(args, { state, ...rest }) {
  const [engine, ...more] = args;
  if (engine === 'distill') { console.error('✗ No model distiller is connected yet. Nothing was run.'); return 1; }
  if (engine !== 'bliterate') { console.error('usage: kingmaker library apply bliterate MODEL [--ollama NAME] [--weights FOLDER] [--base PUBLISHER/MODEL] [--out FOLDER] [--trials N] [--seed N] [--config FILE] [--library FILE] [--resume]'); return 2; }
  let parsed; try { parsed = parseBliterateArgs(more); } catch (error) { console.error(`✗ ${error.message}`); return 2; }
  const stop = new AbortController(), quit = () => stop.abort(); process.on('SIGINT', quit); process.on('SIGTERM', quit);
  try { return await bliterate({ ...parsed, state, signal: stop.signal, ...rest }); } catch (error) { console.error(`✗ ${stop.signal.aborted ? 'Stopped. No model was made.' : error.message}`); return stop.signal.aborted ? 130 : 1; }
  finally { process.off('SIGINT', quit); process.off('SIGTERM', quit); }
}
