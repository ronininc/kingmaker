import { createHash } from 'node:crypto';

const limit = 4 * 1024 * 1024;
const reject = () => { throw Error('MESH_MEDIA_STRUCTURE_REFUSED'); };

function boxes(bytes, start = 0, end = bytes.length) {
  const result = [];
  for (let offset = start; offset < end;) {
    if (end - offset < 8 || result.length >= 4096) reject();
    let size = bytes.readUInt32BE(offset);
    const type = bytes.toString('latin1', offset + 4, offset + 8);
    let header = 8;
    if (size === 1) {
      if (end - offset < 16) reject();
      const large = bytes.readBigUInt64BE(offset + 8);
      if (large > BigInt(end - offset)) reject();
      size = Number(large);
      header = 16;
    }
    if (size === 0) size = end - offset;
    if (size < header || size > end - offset) reject();
    result.push({ type, start: offset + header, end: offset + size });
    offset += size;
  }
  return result;
}

const children = (bytes, box) => boxes(bytes, box.start, box.end);
function one(list, type) {
  const matched = list.filter(box => box.type === type);
  if (matched.length !== 1) reject();
  return matched[0];
}

// Structural admission only. The leashed decoder remains the content decoder.
export function inspectMp4Av1(bytes, declaredType) {
  if (!Buffer.isBuffer(bytes) || bytes.length < 16 || bytes.length > limit ||
      declaredType?.split(';', 1)[0].trim().toLowerCase() !== 'video/mp4') reject();
  const top = boxes(bytes);
  const fileType = one(top, 'ftyp');
  if (top[0] !== fileType || fileType.end - fileType.start < 8 ||
      (fileType.end - fileType.start) % 4 !== 0 ||
      !top.some(box => box.type === 'mdat' && box.end > box.start)) reject();
  const tracks = children(bytes, one(top, 'moov')).filter(box => box.type === 'trak');
  if (!tracks.length || tracks.length > 32) reject();
  let videoTracks = 0;
  for (const track of tracks) {
    const media = children(bytes, one(children(bytes, track), 'mdia'));
    const handler = one(media, 'hdlr');
    if (handler.end - handler.start < 12) reject();
    if (bytes.toString('ascii', handler.start + 8, handler.start + 12) !== 'vide') continue;
    videoTracks++;
    const tables = children(bytes, one(children(bytes, one(media, 'minf')), 'stbl'));
    const descriptions = one(tables, 'stsd');
    if (descriptions.end - descriptions.start < 8) reject();
    const entries = boxes(bytes, descriptions.start + 8, descriptions.end);
    if (bytes.readUInt32BE(descriptions.start + 4) !== entries.length || entries.length !== 1 ||
        entries[0].type !== 'av01' || entries[0].end - entries[0].start < 78) reject();
    const visual = entries[0];
    const fields = boxes(bytes, visual.start + 78, visual.end);
    const config = one(fields, 'av1C');
    if (config.end - config.start < 4 || bytes[config.start] !== 0x81) reject();
  }
  if (videoTracks !== 1) reject();
  return { bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex'),
    container: 'mp4', codec: 'av1' };
}
