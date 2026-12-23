// Still and film projects are separate scopes: a still approval cannot turn into
// a film. Outputs are measured from their own bytes, never from the renderer's word.
import { closeSync, constants, fstatSync, openSync, readFileSync } from 'node:fs';
import { sha256 } from './owner-gate.mjs';

export const FILM_SCOPES = Object.freeze({
  still: Object.freeze({ kinds: Object.freeze(['png']), maxFiles: 1, maxFrames: 1, maxBytes: 32 * 1024 * 1024 }),
  film: Object.freeze({ kinds: Object.freeze(['mp4']), maxFiles: 24, maxFrames: 24 * 60 * 10, maxBytes: 512 * 1024 * 1024 }),
});
function png(bytes) {
  if (bytes.length < 45 || bytes.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a' || bytes.toString('latin1', 12, 16) !== 'IHDR' ||
      bytes.toString('latin1', bytes.length - 8, bytes.length - 4) !== 'IEND') throw Error('OUTPUT_NOT_A_COMPLETE_PNG');
  return { kind: 'png', width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20), frames: 1 };
}
function boxes(bytes, from, to) {
  const out = [];
  for (let at = from; at + 8 <= to;) {
    let size = bytes.readUInt32BE(at), head = 8;
    if (size === 1 && at + 16 <= to) { size = Number(bytes.readBigUInt64BE(at + 8)); head = 16; } else if (size === 0) size = to - at;
    if (size < head || at + size > to) throw Error('OUTPUT_NOT_A_COMPLETE_MP4');
    out.push({ type: bytes.toString('latin1', at + 4, at + 8), start: at + head, end: at + size }); at += size;
  }
  return out;
}
function mp4(bytes) {
  const top = boxes(bytes, 0, bytes.length), one = (list, type) => list.find(b => b.type === type), into = b => boxes(bytes, b.start, b.end);
  if (top[0]?.type !== 'ftyp' || !one(top, 'moov') || !one(top, 'mdat')) throw Error('OUTPUT_NOT_A_COMPLETE_MP4');
  for (const trak of into(one(top, 'moov')).filter(b => b.type === 'trak')) {
    const parts = into(trak), mdia = into(one(parts, 'mdia')), hdlr = one(mdia, 'hdlr');
    if (bytes.toString('latin1', hdlr.start + 8, hdlr.start + 12) !== 'vide') continue;
    const tkhd = one(parts, 'tkhd'), mdhd = one(mdia, 'mdhd'), long = bytes[mdhd.start] === 1;
    const scale = bytes.readUInt32BE(mdhd.start + (long ? 20 : 12)), span = long ? Number(bytes.readBigUInt64BE(mdhd.start + 24)) : bytes.readUInt32BE(mdhd.start + 16);
    const stsz = one(into(one(into(one(mdia, 'minf')), 'stbl')), 'stsz');
    return { kind: 'mp4', width: bytes.readUInt32BE(tkhd.end - 8) >>> 16, height: bytes.readUInt32BE(tkhd.end - 4) >>> 16,
      frames: bytes.readUInt32BE(stsz.start + 8), seconds: Math.round(span / scale * 1000) / 1000 };
  }
  throw Error('OUTPUT_HAS_NO_VIDEO');
}
export function measureOutput(path, maxBytes = FILM_SCOPES.film.maxBytes) {
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const st = fstatSync(fd);
    if (!st.isFile() || !st.size || st.size > maxBytes) throw Error('OUTPUT_OUT_OF_BOUNDS');
    const bytes = readFileSync(fd);
    return { ...(bytes[0] === 0x89 ? png(bytes) : mp4(bytes)), bytes: bytes.length, sha256: sha256(bytes) };
  } finally { closeSync(fd); }
}
export function measureProject(scopeName, paths) {
  const scope = Object.hasOwn(FILM_SCOPES, scopeName) ? FILM_SCOPES[scopeName] : null;
  if (!scope || !Array.isArray(paths) || !paths.length || paths.length > scope.maxFiles) throw Error('FILM_SCOPE_REFUSED');
  const outputs = paths.map(path => measureOutput(path, scope.maxBytes));
  if (outputs.some(o => !scope.kinds.includes(o.kind)) || outputs.reduce((n, o) => n + o.frames, 0) > scope.maxFrames) throw Error('FILM_SCOPE_REFUSED');
  return { schema: 'kingmaker.film-measurement/1', scope: scopeName, outputs, qualityCertified: false };
}
