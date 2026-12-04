// Minimal RGBA8 PNG codec for the OpenToonz sprite lane.
//
// Encode: the part drawings handed to OpenToonz and the packed sprite outputs.
// Decode: the frames tcomposer renders (8-bit RGBA, non-interlaced — what OpenToonz's PNG writer
// emits at 32 bpp with "Alpha Channel" on). Pure node:zlib; no native image dependency. Anything
// outside that shape (16-bit, palette, interlaced) is refused loudly rather than mis-read.

import { deflateSync, inflateSync } from 'node:zlib';
import { crc32 } from '../procedural-image.js';

const SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

export interface RgbaImage {
  width: number;
  height: number;
  /** width*height*4 bytes, straight (non-premultiplied) RGBA, row-major, top row first. */
  data: Uint8Array;
}

export function createRgbaImage(width: number, height: number): RgbaImage {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width <= 0 || height <= 0) throw new Error(`PNG_BAD_SIZE: ${width}x${height}`);
  return { width, height, data: new Uint8Array(width * height * 4) };
}

function chunk(type: string, data: Buffer): Buffer {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(data.length, 0);
  head.write(type, 4, 'ascii');
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), data])), 0);
  return Buffer.concat([head, data, crc]);
}

/** Encode straight RGBA8 as a PNG (filter 0 per scanline). Deterministic byte-for-byte. */
export function encodePngRgba(image: RgbaImage, text: Record<string, string> = {}): Buffer {
  const { width, height, data } = image;
  if (data.length !== width * height * 4) throw new Error('PNG_PIXEL_BUFFER_SIZE_MISMATCH');
  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y += 1) {
    raw[y * (stride + 1)] = 0;
    raw.set(data.subarray(y * stride, (y + 1) * stride), y * (stride + 1) + 1);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // colour type RGBA
  const texts = Object.keys(text).sort().map((k) => chunk('tEXt', Buffer.concat([
    Buffer.from(k, 'latin1'), Buffer.from([0]), Buffer.from(text[k].replace(/[^\x20-\x7e]/g, '?'), 'latin1'),
  ])));
  return Buffer.concat([SIGNATURE, chunk('IHDR', ihdr), ...texts, chunk('IDAT', deflateSync(raw, { level: 9 })), chunk('IEND', Buffer.alloc(0))]);
}

function paeth(a: number, b: number, c: number): number {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  return pb <= pc ? b : c;
}

/** Decode an 8-bit RGBA or RGB, non-interlaced PNG into straight RGBA8. Throws on any other shape. */
export function decodePngRgba(bytes: Buffer): RgbaImage {
  if (bytes.length < 8 || !bytes.subarray(0, 8).equals(SIGNATURE)) throw new Error('PNG_BAD_SIGNATURE');
  let offset = 8;
  let width = 0;
  let height = 0;
  let colorType = -1;
  const idat: Buffer[] = [];
  while (offset + 8 <= bytes.length) {
    const length = bytes.readUInt32BE(offset);
    const type = bytes.toString('ascii', offset + 4, offset + 8);
    const data = bytes.subarray(offset + 8, offset + 8 + length);
    offset += 12 + length;
    if (type === 'IHDR') {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      const bitDepth = data[8];
      colorType = data[9];
      const interlace = data[12];
      if (bitDepth !== 8) throw new Error(`PNG_UNSUPPORTED_BIT_DEPTH: ${bitDepth}`);
      if (colorType !== 6 && colorType !== 2) throw new Error(`PNG_UNSUPPORTED_COLOR_TYPE: ${colorType}`);
      if (interlace !== 0) throw new Error('PNG_INTERLACED_UNSUPPORTED');
    } else if (type === 'IDAT') {
      idat.push(Buffer.from(data));
    } else if (type === 'IEND') {
      break;
    }
  }
  if (!width || !height || colorType < 0) throw new Error('PNG_MISSING_IHDR');
  const channels = colorType === 6 ? 4 : 3;
  const stride = width * channels;
  const raw = inflateSync(Buffer.concat(idat));
  if (raw.length < (stride + 1) * height) throw new Error('PNG_TRUNCATED_IDAT');
  const pixels = new Uint8Array(stride * height);
  for (let y = 0; y < height; y += 1) {
    const filter = raw[y * (stride + 1)];
    const line = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
    const out = y * stride;
    const prev = y > 0 ? out - stride : -1;
    for (let x = 0; x < stride; x += 1) {
      const a = x >= channels ? pixels[out + x - channels] : 0;
      const b = prev >= 0 ? pixels[prev + x] : 0;
      const c = prev >= 0 && x >= channels ? pixels[prev + x - channels] : 0;
      let v = line[x];
      if (filter === 1) v += a;
      else if (filter === 2) v += b;
      else if (filter === 3) v += (a + b) >> 1;
      else if (filter === 4) v += paeth(a, b, c);
      else if (filter !== 0) throw new Error(`PNG_BAD_FILTER: ${filter}`);
      pixels[out + x] = v & 0xff;
    }
  }
  if (channels === 4) return { width, height, data: pixels };
  const rgba = new Uint8Array(width * height * 4);
  for (let i = 0, j = 0; i < pixels.length; i += 3, j += 4) {
    rgba[j] = pixels[i]; rgba[j + 1] = pixels[i + 1]; rgba[j + 2] = pixels[i + 2]; rgba[j + 3] = 255;
  }
  return { width, height, data: rgba };
}
