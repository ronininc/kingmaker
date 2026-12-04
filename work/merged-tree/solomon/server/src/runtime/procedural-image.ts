// PROCEDURAL IMAGE — a seeded, deterministic prompt → PNG composer. NOT generative.
//
// This exists so Titan's generative_image kind has an HONEST fallback when no permissive, hash-pinned
// diffusion weight is present on the box (the 8GB M3 default). It does not read the prompt's MEANING:
// the prompt is hashed into a seed that picks a palette, a gradient direction, a value-noise field and a
// handful of soft shapes. The same (prompt, width, height, seed) always yields byte-identical PNG output.
//
// Honesty is carried IN the artefact, not only in the API response: the PNG carries tEXt chunks naming
// the engine `procedural-deterministic` and stating it is not a generative-model output, so the file
// cannot be passed off as a diffusion render once it leaves the result object.
//
// Pure TypeScript: zlib (node built-in) deflate, a table CRC-32, IHDR/IDAT/tEXt/IEND chunks. No GPU,
// no weights, no network.

import { createHash } from 'node:crypto';
import { deflateSync } from 'node:zlib';

export const PROCEDURAL_IMAGE_ENGINE = 'procedural-deterministic' as const;
export const PROCEDURAL_IMAGE_DISCLOSURE = 'Procedural deterministic composition (palette/gradient/noise/shapes seeded from the prompt hash). NOT a generative-model output; the prompt meaning is not depicted.';

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

export function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i += 1) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type: string, data: Buffer): Buffer {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(data.length, 0);
  head.write(type, 4, 'ascii');
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), data])), 0);
  return Buffer.concat([head, data, crc]);
}

function textChunk(keyword: string, text: string): Buffer {
  // tEXt is Latin-1; keep it ASCII so it round-trips exactly.
  const safe = text.replace(/[^\x20-\x7e]/g, '?');
  return chunk('tEXt', Buffer.concat([Buffer.from(keyword, 'latin1'), Buffer.from([0]), Buffer.from(safe, 'latin1')]));
}

/** Encode raw RGB8 pixels as a PNG (filter 0 per scanline). */
export function encodePngRgb(width: number, height: number, rgb: Uint8Array, text: Record<string, string> = {}): Buffer {
  if (rgb.length !== width * height * 3) throw new Error('PNG_PIXEL_BUFFER_SIZE_MISMATCH');
  const stride = width * 3;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y += 1) {
    raw[y * (stride + 1)] = 0;
    raw.set(rgb.subarray(y * stride, (y + 1) * stride), y * (stride + 1) + 1);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // colour type RGB
  ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  const texts = Object.keys(text).sort().map((k) => textChunk(k, text[k]));
  return Buffer.concat([PNG_SIGNATURE, chunk('IHDR', ihdr), ...texts, chunk('IDAT', deflateSync(raw, { level: 9 })), chunk('IEND', Buffer.alloc(0))]);
}

/** mulberry32 — tiny seeded PRNG; deterministic across platforms (pure 32-bit integer math). */
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

type Rgb = [number, number, number];

function hslToRgb(h: number, s: number, l: number): Rgb {
  const k = (n: number) => (n + h / 30) % 12;
  const a = s * Math.min(l, 1 - l);
  const f = (n: number) => l - a * Math.max(-1, Math.min(k(n) - 3, Math.min(9 - k(n), 1)));
  return [Math.round(f(0) * 255), Math.round(f(8) * 255), Math.round(f(4) * 255)];
}

export interface ProceduralImageRequest {
  prompt: string;
  width: number;
  height: number;
  /** Optional extra seed; the prompt hash is always mixed in. */
  seed?: number;
}

export interface ProceduralImageResult {
  png: Buffer;
  sha256: string;
  width: number;
  height: number;
  seed: number;
  palette: string[];
  renderEngine: typeof PROCEDURAL_IMAGE_ENGINE;
  generative: false;
  disclosure: string;
}

const MAX_SIDE = 2048;

export function renderProceduralImagePng(request: ProceduralImageRequest): ProceduralImageResult {
  const prompt = String(request.prompt ?? '').trim();
  if (!prompt) throw new Error('PROCEDURAL_IMAGE_PROMPT_REQUIRED');
  const width = Math.max(1, Math.min(MAX_SIDE, Math.floor(Number(request.width) || 0)));
  const height = Math.max(1, Math.min(MAX_SIDE, Math.floor(Number(request.height) || 0)));
  const promptHash = createHash('sha256').update(prompt).digest();
  const seed = (promptHash.readUInt32BE(0) ^ (Math.floor(Number(request.seed) || 0) >>> 0)) >>> 0;
  const rand = mulberry32(seed);

  // Palette: an analogous/complementary spread around a hue chosen from the prompt hash.
  const baseHue = (promptHash.readUInt16BE(4) / 65535) * 360;
  const spread = 20 + rand() * 140;
  const palette: Rgb[] = [0, 1, 2, 3].map((i) => hslToRgb((baseHue + i * spread) % 360, 0.45 + rand() * 0.4, 0.2 + i * 0.15 + rand() * 0.08));

  // Gradient direction + value-noise lattice.
  const angle = rand() * Math.PI * 2;
  const gx = Math.cos(angle);
  const gy = Math.sin(angle);
  const cell = Math.max(8, Math.round(Math.min(width, height) / (4 + Math.floor(rand() * 6))));
  const lw = Math.ceil(width / cell) + 2;
  const lh = Math.ceil(height / cell) + 2;
  const lattice = new Float32Array(lw * lh);
  for (let i = 0; i < lattice.length; i += 1) lattice[i] = rand();
  const noiseAmp = 0.12 + rand() * 0.18;

  // Soft shapes: circles and axis-aligned rounded rects, alpha-blended.
  const shapeCount = 3 + Math.floor(rand() * 4);
  const shapes = Array.from({ length: shapeCount }, () => ({
    kind: rand() < 0.6 ? 'circle' as const : 'rect' as const,
    cx: rand() * width, cy: rand() * height,
    r: (0.08 + rand() * 0.25) * Math.min(width, height),
    hw: (0.05 + rand() * 0.25) * width, hh: (0.05 + rand() * 0.25) * height,
    color: palette[1 + Math.floor(rand() * 3)],
    alpha: 0.25 + rand() * 0.45,
  }));

  const rgb = new Uint8Array(width * height * 3);
  const smooth = (t: number) => t * t * (3 - 2 * t);
  const diag = Math.abs(gx) * width + Math.abs(gy) * height || 1;
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      // gradient position 0..1
      let t = ((x - width / 2) * gx + (y - height / 2) * gy) / diag + 0.5;
      // bilinear value noise
      const fx = x / cell; const fy = y / cell;
      const ix = Math.floor(fx); const iy = Math.floor(fy);
      const tx = smooth(fx - ix); const ty = smooth(fy - iy);
      const n00 = lattice[iy * lw + ix]; const n10 = lattice[iy * lw + ix + 1];
      const n01 = lattice[(iy + 1) * lw + ix]; const n11 = lattice[(iy + 1) * lw + ix + 1];
      const n = (n00 * (1 - tx) + n10 * tx) * (1 - ty) + (n01 * (1 - tx) + n11 * tx) * ty;
      t = Math.max(0, Math.min(1, t + (n - 0.5) * noiseAmp * 2));
      const a = palette[0]; const b = palette[3];
      let r = a[0] + (b[0] - a[0]) * t;
      let g = a[1] + (b[1] - a[1]) * t;
      let bl = a[2] + (b[2] - a[2]) * t;
      for (const s of shapes) {
        let inside = 0;
        if (s.kind === 'circle') {
          const d = Math.hypot(x - s.cx, y - s.cy);
          inside = d < s.r ? Math.min(1, (s.r - d) / (s.r * 0.25)) : 0;
        } else {
          const dx = s.hw - Math.abs(x - s.cx); const dy = s.hh - Math.abs(y - s.cy);
          inside = dx > 0 && dy > 0 ? Math.min(1, Math.min(dx, dy) / 12) : 0;
        }
        if (inside > 0) {
          const k = s.alpha * inside;
          r += (s.color[0] - r) * k; g += (s.color[1] - g) * k; bl += (s.color[2] - bl) * k;
        }
      }
      const o = (y * width + x) * 3;
      rgb[o] = Math.round(Math.max(0, Math.min(255, r)));
      rgb[o + 1] = Math.round(Math.max(0, Math.min(255, g)));
      rgb[o + 2] = Math.round(Math.max(0, Math.min(255, bl)));
    }
  }

  const png = encodePngRgb(width, height, rgb, {
    Software: `solomon ${PROCEDURAL_IMAGE_ENGINE}`,
    Description: PROCEDURAL_IMAGE_DISCLOSURE,
    Comment: `prompt-sha256=${promptHash.toString('hex')} seed=${seed}`,
  });
  const hex = (c: Rgb) => `#${c.map((v) => v.toString(16).padStart(2, '0')).join('')}`;
  return {
    png, sha256: createHash('sha256').update(png).digest('hex'), width, height, seed,
    palette: palette.map(hex), renderEngine: PROCEDURAL_IMAGE_ENGINE, generative: false, disclosure: PROCEDURAL_IMAGE_DISCLOSURE,
  };
}
