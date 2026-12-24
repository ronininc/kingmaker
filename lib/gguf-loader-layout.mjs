// lib/gguf-loader-layout.mjs — give an older Qwen 3.5 GGUF the tensor layout today's loaders read. A Brain Library
// model whose published file needs this says so (`weights.loader`), and Kingmaker does it right after the download
// (lib/brain-library-fetch.mjs); for a file of your own: node scripts/gguf-loader-layout.mjs <in.gguf> <out.gguf>.
//
// The first Open Jev builds keep two pairs of tensors joined in every recurrent block, the way their converter wrote
// them. Ollama from 0.34.4 (llama.cpp b11081) wants the four apart: "tensor 'blk.0.ssm_beta.weight' not found".
//
//   attn_qkv_gate.weight   (n, 4n)  →  attn_qkv.weight (n, 3n)  +  attn_gate.weight (n, n)
//   ssm_beta_alpha.weight  (n, 2g)  →  ssm_beta.weight (n, g)   +  ssm_alpha.weight (n, g)
//
// Each pair lies row after row, so pulling them apart is a new list of names at the front of the file. On the stock
// build (3fd8cc38…) that gives, byte for byte, the repaired stock build (5725104e…).
//
// `byHead` (--by-head) is for a file whose attn_qkv_gate rows still stand the way the training checkpoint has them: query, key,
// value and gate of head 0, then those of head 1, and so on. The loader reads all queries, then all keys, all values,
// all gates; a file in the other order loads and then answers with noise. The first abliterated Open Jev (6245cd3c…) is
// such a file. The rows are only moved: none is changed or requantized, and every row read is found again in the result.
import { createHash } from 'node:crypto';
import { closeSync, fstatSync, openSync, readSync, writeSync } from 'node:fs';

const WIDTH = { 0: 1, 1: 1, 2: 2, 3: 2, 4: 4, 5: 4, 6: 4, 7: 1, 10: 8, 11: 8, 12: 8 };
/** How many values and bytes one block of each tensor type holds (ggml), for the types these files use. */
const BLOCK = { 0: [1, 4], 1: [1, 2], 8: [32, 34], 12: [256, 144], 14: [256, 210], 30: [1, 2] };
const STEP = 1 << 24;
const PARTS = 4; // query, key, value, gate

/** Pure: the front of a GGUF file from a reader `at(position, length)`: its fields as bytes, its tensors, where the weights start. */
export function readFront(at) {
  let p = 0;
  const take = (n) => { const b = at(p, n); if (b.length !== n) throw new Error('gguf: the file ends inside its header'); p += n; return b; };
  const u32 = () => take(4).readUInt32LE(), u64 = () => Number(take(8).readBigUInt64LE()), text = () => take(u64()).toString('utf8');
  if (take(4).toString('latin1') !== 'GGUF') throw new Error('gguf: not a GGUF file');
  const version = u32(), count = u64(), fields = u64(), from = p, numbers = {};
  const over = () => { const n = u64(); p += n; };
  for (let i = 0; i < fields; i++) {
    const name = text(), t = u32();
    if (t === 4) numbers[name] = u32();
    else if (t === 8) over();
    else if (t === 9) { const kind = u32(), n = u64(); if (kind === 8) for (let k = 0; k < n; k++) over(); else p += n * WIDTH[kind]; }
    else if (WIDTH[t]) p += WIDTH[t];
    else throw new Error(`gguf: unknown field type ${t}`);
  }
  const to = p, align = numbers['general.alignment'] ?? 32, tensors = [];
  for (let i = 0; i < count; i++) {
    const name = text(), dims = Array.from({ length: u32() }, () => u64());
    tensors.push({ name, dims, type: u32(), offset: u64() });
  }
  return { version, fields, numbers, meta: [from, to], align, tensors, weights: Math.ceil(p / align) * align };
}

const JOINED = /^(blk\.\d+\.)(attn_qkv_gate|ssm_beta_alpha)\.weight$/;
const rowBytes = (t) => { const b = BLOCK[t.type]; if (!b || t.dims[0] % b[0]) throw new Error(`gguf: ${t.name} has a type this tool doesn't know (${t.type})`); return (t.dims[0] / b[0]) * b[1]; };

/** Pure: the list of tensors in the new layout. Rows stay where they are, so each second half starts where the first ends. */
export function splitJoined(tensors) {
  return tensors.flatMap((t) => {
    const cut = JOINED.exec(t.name);
    if (!cut) return [t];
    const four = cut[2] === 'attn_qkv_gate', [wide, rows] = t.dims, first = four ? (rows / PARTS) * (PARTS - 1) : rows / 2;
    if (t.dims.length !== 2 || !Number.isInteger(first)) throw new Error(`gguf: ${t.name} can't be split (${t.dims.join(' × ')})`);
    const [a, b] = four ? ['attn_qkv', 'attn_gate'] : ['ssm_beta', 'ssm_alpha'];
    return [{ ...t, name: `${cut[1]}${a}.weight`, dims: [wide, first] }, { ...t, name: `${cut[1]}${b}.weight`, dims: [wide, rows - first], offset: t.offset + first * rowBytes(t) }];
  });
}

/** Pure: where each row of the loader's order (all queries, all keys, all values, all gates) stands in a file ordered by head. */
export function rowsByHead(rows, heads) {
  const each = rows / heads / PARTS;
  if (!Number.isInteger(each)) throw new Error(`gguf: ${rows} rows don't fall into ${heads} heads of ${PARTS} parts`);
  return Array.from({ length: rows }, (_, r) => { const block = Math.floor(r / each), part = Math.floor(block / heads), head = block % heads; return (head * PARTS + part) * each + (r % each); });
}

/** Pure: the bytes in front of the weights for this list of tensors, filled up to the file's alignment. */
export function writeFront(front, metaBytes, tensors) {
  const n64 = (v) => { const b = Buffer.alloc(8); b.writeBigUInt64LE(BigInt(v)); return b; }, n32 = (v) => { const b = Buffer.alloc(4); b.writeUInt32LE(v); return b; };
  const bytes = Buffer.concat([Buffer.from('GGUF', 'latin1'), n32(front.version), n64(tensors.length), n64(front.fields), metaBytes,
    ...tensors.flatMap((t) => { const name = Buffer.from(t.name, 'utf8'); return [n64(name.length), name, n32(t.dims.length), ...t.dims.map(n64), n32(t.type), n64(t.offset)]; })]);
  return Buffer.concat([bytes, Buffer.alloc((front.align - (bytes.length % front.align)) % front.align)]);
}

const rowsOf = (bytes, wide) => { const all = []; for (let i = 0; i < bytes.length; i += wide) all.push(createHash('sha256').update(bytes.subarray(i, i + wide)).digest('hex')); return all.sort().join(); };

/** Read `from`, write it to `to` in the new layout. Returns the sizes and SHA-256s of what was written. */
export function relayout(from, to, { byHead = false } = {}) {
  const fd = openSync(from, 'r'), size = fstatSync(fd).size;
  const at = (p, n) => { const b = Buffer.alloc(Math.max(0, Math.min(n, size - p))); let got = 0; while (got < b.length) { const r = readSync(fd, b, got, b.length - got, p + got); if (!r) break; got += r; } return b.subarray(0, got); };
  let out = null;
  try {
    const front = readFront(at), tensors = splitJoined(front.tensors), split = tensors.length - front.tensors.length;
    if (!split) return { split: 0, size };
    const heads = Object.entries(front.numbers).find(([k]) => k.endsWith('.ssm.group_count'))?.[1];
    if (byHead && !heads) throw new Error('gguf: the file doesn\'t say how many heads its recurrent blocks have');
    const turned = byHead ? front.tensors.filter((t) => /attn_qkv_gate/.test(t.name)).sort((a, b) => a.offset - b.offset) : [];
    const head = writeFront(front, at(front.meta[0], front.meta[1] - front.meta[0]), tensors);
    out = openSync(to, 'wx');
    const whole = createHash('sha256'), put = createHash('sha256');
    const write = (b, weights = true) => { for (let n = 0; n < b.length;) n += writeSync(out, b, n); whole.update(b); if (weights) put.update(b); };
    write(head, false);
    let p = front.weights;
    const copyTo = (end) => { for (; p < end; p += STEP) { const b = at(p, Math.min(STEP, end - p)); write(b); if (b.length < STEP) { p = end; break; } } };
    for (const t of turned) {
      const wide = rowBytes(t), bytes = t.dims[1] * wide; copyTo(front.weights + t.offset);
      const was = at(p, bytes), now = Buffer.alloc(bytes);
      rowsByHead(t.dims[1], heads).forEach((r, i) => was.copy(now, i * wide, r * wide, (r + 1) * wide));
      if (rowsOf(was, wide) !== rowsOf(now, wide)) throw new Error(`gguf: rows of ${t.name} went missing`);
      write(now); p += bytes;
    }
    copyTo(size);
    closeSync(out); out = null;
    // The weights as they stand in the new file, read back from the disk.
    const check = openSync(to, 'r'), back = createHash('sha256'), b = Buffer.alloc(STEP);
    let length = head.length;
    try { for (let n; (n = readSync(check, b, 0, STEP, length)); length += n) back.update(b.subarray(0, n)); } finally { closeSync(check); }
    const weights = put.digest('hex');
    if (back.digest('hex') !== weights || length !== head.length + size - front.weights) throw new Error('gguf: the new file doesn\'t hold what was written to it');
    return { split, turned: turned.length, tensors: tensors.length, size: length, sha256: whole.digest('hex'), weights };
  } finally { closeSync(fd); if (out !== null) closeSync(out); }
}
