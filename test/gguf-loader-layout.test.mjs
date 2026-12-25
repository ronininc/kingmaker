// lib/gguf-loader-layout.mjs: the joined tensors of an older Qwen 3.5 GGUF come apart, rows ordered by head can be
// put in the loader's order, and no weight changes on the way.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { cachedLibraryTags, hasPinnedLibraryWeights, materializeLibraryModel } from '../lib/brain-library-fetch.mjs';
import { readFront, relayout, rowsByHead, splitJoined } from '../lib/gguf-loader-layout.mjs';

const SCRIPT = fileURLToPath(new URL('../scripts/gguf-loader-layout.mjs', import.meta.url));
const u32 = (v) => { const b = Buffer.alloc(4); b.writeUInt32LE(v); return b; };
const u64 = (v) => { const b = Buffer.alloc(8); b.writeBigUInt64LE(BigInt(v)); return b; };
const text = (s) => Buffer.concat([u64(Buffer.byteLength(s)), Buffer.from(s, 'utf8')]);
const pad = (b, to = 32) => Buffer.concat([b, Buffer.alloc((to - (b.length % to)) % to)]);
const f32 = (values) => { const b = Buffer.alloc(values.length * 4); values.forEach((v, i) => b.writeFloatLE(v, i * 4)); return b; };
const hash = (b) => createHash('sha256').update(b).digest('hex');

const HEADS = 2, WIDE = 4, ROWS = 16; // 16 joined rows: query, key, value and gate of two heads, two rows each
/** A row whose values say where it belongs: part (0 query … 3 gate), head and number. */
const row = (part, head, n) => [part, head, n, part * 100 + head * 10 + n];
const byHead = [], byPart = [];
for (let head = 0; head < HEADS; head++) for (let part = 0; part < 4; part++) for (let n = 0; n < 2; n++) byHead.push(row(part, head, n));
for (let part = 0; part < 4; part++) for (let head = 0; head < HEADS; head++) for (let n = 0; n < 2; n++) byPart.push(row(part, head, n));
const BETA = [[1, 2, 3, 4], [5, 6, 7, 8]], ALPHA = [[-1, -2, -3, -4], [-5, -6, -7, -8]], LAST = [9, 8, 7, 6, 5, 4];

/** A small GGUF file with fields of several kinds in front of its tensors. */
function gguf(tensors, { heads = HEADS } = {}) {
  const fields = [
    [text('general.name'), u32(8), text('a small one, with an é')],
    [text('general.tags'), u32(9), u32(8), u64(2), text('one'), text('two')],
    [text('some.numbers'), u32(9), u32(4), u64(3), u32(7), u32(8), u32(9)],
    ...(heads ? [[text('qwen35.ssm.group_count'), u32(4), u32(heads)]] : []),
    [text('some.flag'), u32(7), Buffer.from([1])],
  ].map((f) => Buffer.concat(f));
  let offset = 0;
  const list = [], weights = [];
  for (const [name, dims, values] of tensors) {
    const bytes = pad(f32(values.flat()));
    list.push(Buffer.concat([text(name), u32(dims.length), ...dims.map(u64), u32(0), u64(offset)]));
    weights.push(bytes); offset += bytes.length;
  }
  return Buffer.concat([pad(Buffer.concat([Buffer.from('GGUF'), u32(3), u64(tensors.length), u64(fields.length), ...fields, ...list])), ...weights]);
}
const joined = (rows, more) => gguf([['blk.0.attn_qkv_gate.weight', [WIDE, ROWS], rows], ['blk.0.ssm_beta_alpha.weight', [WIDE, 4], [...BETA, ...ALPHA]], ['output.weight', [3, 2], LAST]], more);

/** Every tensor of a file by name, as rows of numbers. */
function read(file) {
  const all = readFileSync(file), front = readFront((p, n) => all.subarray(p, p + n)), out = {};
  for (const t of front.tensors) {
    const values = Array.from({ length: t.dims[0] * t.dims[1] }, (_, i) => all.readFloatLE(front.weights + t.offset + i * 4));
    out[t.name] = Array.from({ length: t.dims[1] }, (_, r) => values.slice(r * t.dims[0], (r + 1) * t.dims[0]));
  }
  return { tensors: out, names: front.tensors.map((t) => t.name), numbers: front.numbers, weights: all.subarray(front.weights), size: all.length, all };
}
function folder(t) { const dir = mkdtempSync(join(tmpdir(), 'km-gguf-')); t.after(() => rmSync(dir, { recursive: true, force: true })); return dir; }

test('each joined pair becomes two tensors, and the weights stay byte for byte where they were', (t) => {
  const dir = folder(t), from = join(dir, 'in.gguf'), to = join(dir, 'out.gguf');
  writeFileSync(from, joined(byPart));
  const r = relayout(from, to), was = read(from), now = read(to);
  assert.equal(r.split, 2); assert.equal(r.turned, 0); assert.equal(r.tensors, 5);
  assert.deepEqual(now.names, ['blk.0.attn_qkv.weight', 'blk.0.attn_gate.weight', 'blk.0.ssm_beta.weight', 'blk.0.ssm_alpha.weight', 'output.weight']);
  assert.deepEqual(now.tensors['blk.0.attn_qkv.weight'], byPart.slice(0, 12), 'queries, keys, values');
  assert.deepEqual(now.tensors['blk.0.attn_gate.weight'], byPart.slice(12), 'the gates');
  assert.deepEqual(now.tensors['blk.0.ssm_beta.weight'], BETA); assert.deepEqual(now.tensors['blk.0.ssm_alpha.weight'], ALPHA);
  assert.deepEqual(now.tensors['output.weight'].flat(), LAST);
  assert.ok(now.weights.equals(was.weights), 'only the list of names in front changed');
  assert.equal(now.numbers['qwen35.ssm.group_count'], HEADS);
  assert.equal(r.size, now.size); assert.equal(r.sha256, hash(now.all)); assert.equal(r.weights, hash(now.weights));
});

test('--by-head puts rows that stand head by head into the loader\'s order, and loses none', (t) => {
  const dir = folder(t), from = join(dir, 'in.gguf'), to = join(dir, 'out.gguf'), good = join(dir, 'good.gguf');
  writeFileSync(from, joined(byHead)); writeFileSync(join(dir, 'in-good.gguf'), joined(byPart));
  const r = relayout(from, to, { byHead: true });
  assert.equal(r.turned, 1);
  relayout(join(dir, 'in-good.gguf'), good);
  assert.ok(readFileSync(to).equals(readFileSync(good)), 'the same file as from rows that stood right to begin with');
  relayout(from, join(dir, 'split-only.gguf'));
  assert.ok(!readFileSync(join(dir, 'split-only.gguf')).equals(readFileSync(good)), 'without it the rows stay in the wrong order');
});

test('where each row comes from: every row once, one run per head and part', () => {
  const from = rowsByHead(ROWS, HEADS);
  assert.deepEqual(from, [0, 1, 8, 9, 2, 3, 10, 11, 4, 5, 12, 13, 6, 7, 14, 15]);
  assert.deepEqual([...rowsByHead(8192, 16)].sort((a, b) => a - b), Array.from({ length: 8192 }, (_, i) => i));
  assert.throws(() => rowsByHead(18, 4), /don't fall into/);
});

test('nothing to do, or nothing it can do safely: no file is written', (t) => {
  const dir = folder(t), to = join(dir, 'out.gguf'), put = (name, bytes) => { writeFileSync(join(dir, name), bytes); return join(dir, name); };
  const split = put('split.gguf', gguf([['blk.0.attn_qkv.weight', [WIDE, 12], byPart.slice(0, 12)], ['output.weight', [3, 2], LAST]]));
  assert.equal(relayout(split, to).split, 0); assert.ok(!existsSync(to), 'already in the layout');
  assert.throws(() => relayout(put('no-heads.gguf', joined(byHead, { heads: 0 })), to, { byHead: true }), /how many heads/);
  assert.throws(() => relayout(put('text.gguf', Buffer.from('hello, not a model')), to), /not a GGUF/);
  assert.throws(() => relayout(put('short.gguf', joined(byPart).subarray(0, 60)), to), /ends inside its header/);
  assert.ok(!existsSync(to));
  assert.throws(() => splitJoined([{ name: 'blk.0.ssm_beta_alpha.weight', dims: [4, 3], type: 0, offset: 0 }]), /can't be split/);
  const kept = put('kept.gguf', Buffer.from('mine'));
  assert.throws(() => relayout(put('in.gguf', joined(byPart)), kept), /EEXIST/); assert.equal(readFileSync(kept, 'utf8'), 'mine', 'never over a file that is there');
});

test('the command says what it did, and how to call it', (t) => {
  const dir = folder(t), from = join(dir, 'in.gguf'), to = join(dir, 'out.gguf');
  writeFileSync(from, joined(byHead));
  const said = execFileSync(process.execPath, [SCRIPT, from, to, '--by-head'], { encoding: 'utf8' });
  assert.match(said, /2 pairs split, the rows of 1 put in the loader's order: 5 tensors/);
  assert.ok(said.includes(hash(readFileSync(to))));
  assert.match(execFileSync(process.execPath, [SCRIPT, to, join(dir, 'again.gguf')], { encoding: 'utf8' }), /Nothing to split/);
  assert.throws(() => execFileSync(process.execPath, [SCRIPT], { encoding: 'utf8', stdio: 'pipe' }), /usage:/);
});

/** The library with one model in two parts whose rows stand head by head, and how often each of its files was asked for. */
function release() {
  const whole = joined(byHead), parts = [whole.subarray(0, 300), whole.subarray(300)], names = ['jev.gguf.part-000', 'jev.gguf.part-001', 'Modelfile'], asked = [];
  const files = [...parts, Buffer.from('FROM ./jev.gguf\nTEMPLATE {{ .Prompt }}\n')];
  const fetchImpl = async (url) => {
    const path = new URL(url).pathname, id = Number(/\/assets\/(\d+)$/.exec(path)?.[1] ?? 0); asked.push(path);
    if (/\/tags\/model-jev$/.test(path)) return new Response(JSON.stringify({ assets: names.map((name, i) => ({ id: i + 1, name })) }), { headers: { 'content-type': 'application/json' } });
    return files[id - 1] ? new Response(files[id - 1], { headers: { 'content-type': 'application/octet-stream' } }) : new Response('', { status: 404 });
  };
  const weights = { release: 'model-jev', gguf: 'jev.gguf', sha256: hash(whole), size: whole.length, modelfile: 'Modelfile', parts: parts.map((b, i) => ({ name: names[i], size: b.length, sha256: hash(b) })) };
  return { model: { tag: 'open-jev:abliterated', slug: 'open-jev-abliterated', weights }, fetchImpl, asked };
}

test('a library model that needs it is put in the loader\'s layout right after the download, and that file is what Ollama gets', async (t) => {
  const root = folder(t), dir = join(root, 'models', 'library', 'open-jev-abliterated'), { model, fetchImpl, asked } = release(), right = join(root, 'right.gguf');
  writeFileSync(join(root, 'rows-right.gguf'), joined(byPart)); const good = relayout(join(root, 'rows-right.gguf'), right);
  const jev = { ...model, weights: { ...model.weights, loader: { gguf: 'jev.loader.gguf', sha256: good.sha256, size: good.size, byHead: true } } }, made = [];
  assert.ok(hasPinnedLibraryWeights(jev));
  const run = (bin, args) => { made.push(args); assert.ok(readFileSync(args[3], 'utf8').startsWith(`FROM ${JSON.stringify(join(dir, 'jev.loader.gguf'))}\nTEMPLATE`)); return { status: 0 }; };
  const got = await materializeLibraryModel(jev, { dir, create: true, run, fetchImpl });
  assert.equal(got.gguf, join(dir, 'jev.loader.gguf')); assert.equal(got.sha256, good.sha256); assert.equal(got.created, true); assert.deepEqual(made[0].slice(0, 2), ['create', 'open-jev:abliterated']);
  assert.ok(readFileSync(got.gguf).equals(readFileSync(right)), 'every row where the loader looks for it');
  assert.deepEqual(readdirSync(dir).filter((f) => !f.endsWith('.sha256')).sort(), ['Modelfile', 'jev.loader.gguf'], 'the published file is not kept beside it');
  assert.deepEqual(await cachedLibraryTags(root, [jev]), ['open-jev:abliterated']);
  const before = asked.length; await materializeLibraryModel(jev, { dir, offline: true, fetchImpl }); assert.equal(asked.length, before, 'the second time nothing is downloaded');
});

test('a file that doesn\'t come out as the library says is not kept, and not given to Ollama', async (t) => {
  const root = folder(t), dir = join(root, 'jev'), { model, fetchImpl } = release(), loader = { gguf: 'jev.loader.gguf', sha256: 'a'.repeat(64), size: 10, byHead: true };
  const run = () => assert.fail('nothing to give');
  await assert.rejects(materializeLibraryModel({ ...model, weights: { ...model.weights, loader } }, { dir, create: true, run, fetchImpl }), /loader's file SHA-256 [0-9a-f]{12} did not match aaaaaaaaaaaa/);
  assert.ok(!readdirSync(dir).some((f) => /loader|partial/.test(f)));
  for (const bad of [{ ...loader, gguf: '../out.gguf' }, { ...loader, gguf: 'jev.gguf' }, { ...loader, gguf: 'JEV.gguf' }, { ...loader, sha256: 'short' }, { ...loader, size: 0 }, { ...loader, byHead: undefined }, null]) {
    const wrong = { ...model, weights: { ...model.weights, loader: bad } };
    assert.equal(hasPinnedLibraryWeights(wrong), false); await assert.rejects(materializeLibraryModel(wrong, { dir, fetchImpl }), /invalid loader file/);
  }
});
