// The Bliterator applied to a library model. Heretic is a stand-in program here; its answers copy the real 2.1.0.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { bliterate, chooseBase, cmdApply, madeHere, officialManifest, parseBliterateArgs } from '../lib/bliterate.mjs';
import { hereticArgs, hereticEnv } from '../lib/abliterate-model.mjs';

const MODELS = [{ tag: 'q:4b', slug: 'q-4b', base: 'Pub/Q-4B' }, { tag: 'loose:9b', base: 'Q-9B' }, { tag: 'stock:4b', base: null }, { tag: 'odd:1b', base: 'someone/Q-1B-abliterated' }];
const WAS = { ...process.env };
const sha = (b) => createHash('sha256').update(b).digest('hex'), git = (b) => createHash('sha1').update(`blob ${b.length}\0`).update(b).digest('hex');
const STANDIN = `#!${process.execPath}
import { writeFileSync, mkdirSync, appendFileSync } from 'node:fs'; import { join, dirname } from 'node:path';
const a = process.argv.slice(2), v = (n) => a[a.indexOf(n) + 1], here = dirname(process.argv[1]);
console.log('LOGO  v' + (process.env.STANDIN_VERSION || '2.1.0')); if (!a.length) process.exit(0);
appendFileSync(join(here, 'ran.jsonl'), JSON.stringify({ a, cwd: process.cwd(), env: Object.keys(process.env) }) + '\\n');
const how = process.env.STANDIN_HOW || 'save', out = v('--save-directory');
if (how === 'crash') { console.error('out of memory'); process.exit(1); }
if (how === 'hang') { console.log('Running trial 1'); process.on('SIGINT', () => process.exit(0)); setInterval(() => {}, 1000); }
else if (how !== 'nothing') { mkdirSync(out, { recursive: true }); writeFileSync(join(out, 'config.json'), '{}'); writeFileSync(join(out, 'model.safetensors'), how === 'same' ? 'WEIGHTS' : 'CHANGED');
  if (how === 'half') writeFileSync(join(out, 'model.safetensors.index.json'), JSON.stringify({ weight_map: { x: 'model-2.safetensors' } })); }
`;
function setup(t, { files = { 'config.json': '{"a":1}', 'model.safetensors': 'WEIGHTS', 'tokenizer.json': '{}', 'evil.py': 'x', 'old.bin': 'x' }, serve = {}, env = {}, answer = 'yes' } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'km-bl-')); t.after(() => rmSync(dir, { recursive: true, force: true })); const bin = join(dir, 'heretic.mjs'); writeFileSync(bin, STANDIN); chmodSync(bin, 0o755);
  const siblings = Object.entries(files).map(([rfilename, text]) => { const b = Buffer.from(text); return /safetensors$|bin$/.test(rfilename) ? { rfilename, size: b.length, blobId: 'x', lfs: { sha256: sha(b), size: b.length } } : { rfilename, size: b.length, blobId: git(b) }; });
  const urls = [], asked = [], text = { out: '', err: '' };
  const fetchImpl = async (u) => { u = String(u); urls.push(u); if (u.endsWith('/library.json')) return Response.json({ models: MODELS }); if (u.includes('/api/models/')) return Response.json({ id: 'Pub/Q-4B', sha: 'c'.repeat(40), cardData: { license: 'apache-2.0' }, siblings, ...serve.api }); const n = u.split('/').pop(); return new Response(serve[n] ?? files[n]); };
  for (const [k, v] of Object.entries({ KINGMAKER_HERETIC: bin, ...env })) { process.env[k] = v; t.after(() => { if (WAS[k] === undefined) delete process.env[k]; else process.env[k] = WAS[k]; }); }
  const deps = { state: dir, fetchImpl, ask: async (q) => { asked.push(q); return { ok: answer === 'yes', answer, by: 'button' }; }, out: (l) => { text.out += `${l}\n`; }, note: (l) => { text.err += `${l}\n`; }, write: () => {}, here: { name: 'studio', cpu: 'M', memory: 64e9 } };
  const ran = () => (existsSync(join(dir, 'ran.jsonl')) ? readFileSync(join(dir, 'ran.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l)) : []);
  return { dir, urls, asked, text, ran, run: (args = [], more = {}) => bliterate({ ...parseBliterateArgs(['q:4b', ...args]), ...deps, ...more }), root: join(dir, 'bliterator'), models: () => (existsSync(join(dir, 'bliterator', 'models')) ? readdirSync(join(dir, 'bliterator', 'models')) : []) };
}

test('a library model leads to its original weights, never to an altered or guessed one', () => {
  assert.equal(chooseBase(MODELS, 'Q-4b').base, 'Pub/Q-4B'); assert.equal(chooseBase(MODELS, 'stock:4b', 'Pub/S').base, 'Pub/S');
  for (const [name, why] of [['nope', /no model/], ['stock:4b', /does not record/], ['loose:9b', /not a full/], ['odd:1b', /not an original/]]) assert.throws(() => chooseBase(MODELS, name), why);
  assert.throws(() => chooseBase(MODELS, 'q:4b', '../x/y'), /not a full/);
});
test('one yes: checked weights in, a hashed new model and a receipt out, and the listing shows it', async (t) => {
  const s = setup(t, { env: { HERETIC_MODEL_ACTION: 'upload', HF_TOKEN: 'hf_secret', SOME_API_KEY: 'k' } }); assert.equal(await s.run(), 0);
  assert.equal(s.asked.length, 1); assert.match(s.asked[0].body, /removes the model's built-in refusals[\s\S]*Pub\/Q-4B, version cccccccccccc, licence apache-2.0[\s\S]*studio/); assert.ok(s.asked[0].body.length < 2400);
  const [made] = s.models(), dir = join(s.root, 'models', made), receipt = JSON.parse(readFileSync(join(dir, 'kingmaker-receipt.json'), 'utf8'));
  assert.equal(receipt.files.find((f) => f.name === 'model.safetensors').hash, sha('CHANGED')); assert.equal(receipt.pin.sha256, receipt.outputSha256); assert.equal(receipt.pin.abliterated, true); assert.equal(receipt.approved.by, 'button');
  const [{ a, env, cwd }] = s.ran(); assert.equal(a[a.indexOf('--model-action') + 1], 'save'); assert.ok(!a.join(' ').includes('upload')); assert.ok(!env.some((k) => /^HERETIC_|TOKEN$|API_KEY/.test(k) && k !== 'HF_HUB_DISABLE_IMPLICIT_TOKEN') && cwd.startsWith(s.root));
  assert.ok(!s.urls.some((u) => /evil\.py|old\.bin/.test(u))); assert.equal((await madeHere(s.dir))[0].base, 'Pub/Q-4B');
  assert.ok(!readFileSync(join(s.root, 'audit.jsonl'), 'utf8').includes('hf_secret')); await assert.rejects(s.run(), /already there/);
});
test('no yes, no run: No, silence and no screen all leave nothing downloaded and nothing started', async (t) => {
  for (const answer of ['no', 'timeout', 'unanswerable']) { const s = setup(t, { answer }); assert.equal(await s.run(), 1); assert.deepEqual(s.ran(), []); assert.ok(!s.urls.some((u) => u.includes('/resolve/'))); assert.match(s.text.err, /thing was run|nothing was run/i); }
});
test('altered weights are refused before Heretic starts', async (t) => {
  const s = setup(t, { serve: { 'model.safetensors': 'WEIGHTZ' } }); await assert.rejects(s.run(), /damaged or altered/); assert.deepEqual(s.ran(), []);
  const own = join(s.dir, 'own'); mkdirSync(own); writeFileSync(join(own, 'config.json'), '{"a":1}'); writeFileSync(join(own, 'tokenizer.json'), '{}'); writeFileSync(join(own, 'model.safetensors'), 'WEIGHTZ');
  await assert.rejects(s.run(['--weights', own]), /not the publisher's file/); writeFileSync(join(own, 'model.safetensors'), 'WEIGHTS'); writeFileSync(join(own, 'pytorch_model.bin'), 'x');
  await assert.rejects(s.run(['--weights', own]), /does not list/); assert.deepEqual(s.ran(), []); rmSync(join(own, 'pytorch_model.bin')); assert.equal(await s.run(['--weights', own]), 0); assert.equal(readFileSync(join(own, 'model.safetensors'), 'utf8'), 'WEIGHTS');
});
test('a publisher list that moved or has no hashes is refused', async () => {
  const at = (d) => officialManifest('Pub/Q', { fetchImpl: async () => Response.json(d) }), ok = { id: 'Pub/Q', sha: 'c'.repeat(40), siblings: [{ rfilename: 'config.json', size: 1, blobId: 'a'.repeat(40) }, { rfilename: 'm.safetensors', size: 1, lfs: { size: 1, sha256: 'b'.repeat(64) } }] };
  assert.equal((await at(ok)).files.length, 2); await assert.rejects(at({ ...ok, id: 'Else/Q' }), /now points at/); await assert.rejects(at({ ...ok, siblings: ok.siblings.slice(0, 1) }), /no safetensors/); await assert.rejects(at({ ...ok, siblings: [ok.siblings[0], { rfilename: 'm.safetensors', size: 1, blobId: 'a'.repeat(40) }] }), /no safetensors/);
});
test('a run that saves nothing, half a model or an unchanged one is a failure, and leaves no model', async (t) => {
  for (const [how, why] of [['nothing', /saved no usable/], ['half', /model-2.safetensors is missing/], ['same', /unchanged/], ['crash', /exited code 1: [\s\S]*out of memory/]]) { const s = setup(t, { env: { STANDIN_HOW: how } }); await assert.rejects(s.run(), why); assert.deepEqual(s.models(), []); assert.deepEqual(await madeHere(s.dir), []); }
});
test('stopping leaves no model, and carrying on needs the same settings', async (t) => {
  const s = setup(t, { env: { STANDIN_HOW: 'hang' } }), stop = new AbortController(); assert.equal(await s.run([], { signal: stop.signal, write: (d) => { if (/trial/.test(d)) stop.abort(); } }), 130); assert.deepEqual(s.models(), []);
  process.env.STANDIN_HOW = 'save'; await assert.rejects(s.run(['--resume', '--trials', '7']), /no stopped run/); assert.equal(await s.run(['--resume']), 0); const last = s.ran().at(-1).a; assert.equal(last[last.indexOf('--checkpoint-action') + 1], 'continue'); assert.match(s.asked.at(-1).body, /carrying on/);
});
test('Ollama is checked before the question, never overwritten, and gets the new model by name', async (t) => {
  const s = setup(t), had = process.env.PATH, fake = join(s.dir, 'ollama'); t.after(() => { process.env.PATH = had; }); process.env.PATH = `${s.dir}:${had}`;
  writeFileSync(fake, `#!${process.execPath}\nconst a = process.argv.slice(2); if (a[0] === 'list') console.log('NAME ID\\nmine/q:latest abc'); else require('node:fs').writeFileSync(${JSON.stringify(join(s.dir, 'created'))}, JSON.stringify([a, process.cwd()]));\n`); chmodSync(fake, 0o755);
  await assert.rejects(s.run(['--ollama', 'mine/q']), /already has mine\/q:latest/); assert.equal(s.asked.length, 0); assert.equal(await s.run(['--ollama', 'mine/new:4b']), 0);
  const [a, cwd] = JSON.parse(readFileSync(join(s.dir, 'created'), 'utf8')); assert.deepEqual(a.slice(0, 2), ['create', 'mine/new:4b']); assert.match(cwd, /-bliterated$/); assert.match(s.asked[0].body, /added to Ollama as mine\/new:4b/); assert.equal((await madeHere(s.dir))[0].tag, 'mine/new:4b');
});
test('settings changed after the yes are not used; another Heretic version is refused', async (t) => {
  const s = setup(t), file = join(s.dir, 'c.toml'); writeFileSync(file, 'a=1'); await assert.rejects(s.run(['--config', file], { ask: async () => { writeFileSync(file, 'a=2'); return { ok: true, answer: 'yes', by: 'button' }; } }), /changed after/); assert.deepEqual(s.ran(), []);
  process.env.STANDIN_VERSION = '1.4.0'; t.after(() => { delete process.env.STANDIN_VERSION; }); await assert.rejects(s.run(), /speaks Heretic 2/);
});
test('options are checked, and an engine that is not here says so', async () => {
  for (const bad of [[], ['a', 'b'], ['a', '--trials', '0'], ['a', '--upload'], ['a', '--out'], ['a', '--ollama', '-x y']]) assert.throws(() => parseBliterateArgs(bad));
  assert.equal(await cmdApply(['distill'], { state: '/x' }), 1); assert.equal(await cmdApply(['other'], { state: '/x' }), 2);
  assert.ok(!('HERETIC_X' in hereticEnv(null, { HERETIC_X: '1', PATH: 'p' }))); assert.equal(hereticArgs({ baseWeightsPath: 'b', outputPath: 'o', checkpointDir: 'c' }).filter((x) => x === 'upload').length, 0);
});
