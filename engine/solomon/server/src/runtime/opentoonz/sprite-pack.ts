// SPRITE PACK — turns tcomposer's supersampled frames into game-ready pixel art.
//
//   pixelateFrame   each supersample×supersample block → one art pixel: transparent unless at least half
//                   the block is opaque, otherwise the block's most frequent opaque colour snapped to the
//                   archetype palette (so the sprite only ever contains its own palette).
//   packSpriteSheet frames laid out on a fixed grid (no padding, no trimming — a plain cell grid any
//                   engine can slice), plus TexturePacker-style JSON (frames hash + animation tag + meta).
// Pure: buffers in, buffers out.

import { createRgbaImage, type RgbaImage } from './png-rgba.js';

type Rgb = [number, number, number];

function nearest(palette: Rgb[], r: number, g: number, b: number): Rgb {
  let best = palette[0];
  let bestD = Infinity;
  for (const p of palette) {
    const d = (p[0] - r) ** 2 + (p[1] - g) ** 2 + (p[2] - b) ** 2;
    if (d < bestD) { bestD = d; best = p; }
  }
  return best;
}

export function pixelateFrame(frame: RgbaImage, factor: number, palette: Rgb[]): RgbaImage {
  if (!Number.isInteger(factor) || factor < 1) throw new Error(`PIXELATE_BAD_FACTOR: ${factor}`);
  if (frame.width % factor !== 0 || frame.height % factor !== 0) throw new Error(`PIXELATE_SIZE_NOT_DIVISIBLE: ${frame.width}x${frame.height} by ${factor}`);
  if (!palette.length) throw new Error('PIXELATE_EMPTY_PALETTE');
  const out = createRgbaImage(frame.width / factor, frame.height / factor);
  const half = (factor * factor) / 2;
  for (let by = 0; by < out.height; by += 1) {
    for (let bx = 0; bx < out.width; bx += 1) {
      const counts = new Map<number, number>();
      let opaque = 0;
      for (let y = 0; y < factor; y += 1) {
        for (let x = 0; x < factor; x += 1) {
          const i = ((by * factor + y) * frame.width + (bx * factor + x)) * 4;
          if (frame.data[i + 3] < 128) continue;
          opaque += 1;
          const key = (frame.data[i] << 16) | (frame.data[i + 1] << 8) | frame.data[i + 2];
          counts.set(key, (counts.get(key) ?? 0) + 1);
        }
      }
      if (opaque < half) continue;
      let modeKey = 0;
      let modeCount = -1;
      for (const [key, count] of counts) if (count > modeCount || (count === modeCount && key < modeKey)) { modeKey = key; modeCount = count; }
      const [r, g, b] = nearest(palette, (modeKey >> 16) & 0xff, (modeKey >> 8) & 0xff, modeKey & 0xff);
      out.data.set([r, g, b, 255], (by * out.width + bx) * 4);
    }
  }
  return out;
}

/** Count of opaque pixels — a rendered frame with none is an empty render, never a sprite. */
export function opaquePixelCount(image: RgbaImage): number {
  let n = 0;
  for (let i = 3; i < image.data.length; i += 4) if (image.data[i] >= 128) n += 1;
  return n;
}

export interface SheetLayout { columns: number; rows: number; cell: number; width: number; height: number }

export function sheetLayout(frameCount: number, cell: number): SheetLayout {
  const columns = Math.min(frameCount, Math.ceil(Math.sqrt(frameCount)));
  const rows = Math.ceil(frameCount / columns);
  return { columns, rows, cell, width: columns * cell, height: rows * cell };
}

export interface SpriteSheetMeta {
  frameNames: string[];
  animation: string;
  fps: number;
  imageName: string;
  app: string;
  provenance: Record<string, unknown>;
}

export interface PackedSheet {
  sheet: RgbaImage;
  layout: SheetLayout;
  json: Record<string, unknown>;
}

export function packSpriteSheet(frames: RgbaImage[], meta: SpriteSheetMeta): PackedSheet {
  if (!frames.length) throw new Error('PACK_NO_FRAMES');
  if (meta.frameNames.length !== frames.length) throw new Error('PACK_NAME_COUNT_MISMATCH');
  const cell = frames[0].width;
  if (frames.some((f) => f.width !== cell || f.height !== cell)) throw new Error('PACK_FRAMES_NOT_SQUARE_CELLS');
  const layout = sheetLayout(frames.length, cell);
  const sheet = createRgbaImage(layout.width, layout.height);
  const durationMs = Math.round(1000 / meta.fps);
  const framesJson: Record<string, unknown> = {};
  frames.forEach((frame, index) => {
    const col = index % layout.columns;
    const row = Math.floor(index / layout.columns);
    const ox = col * cell;
    const oy = row * cell;
    for (let y = 0; y < cell; y += 1) {
      sheet.data.set(frame.data.subarray(y * cell * 4, (y + 1) * cell * 4), ((oy + y) * layout.width + ox) * 4);
    }
    framesJson[meta.frameNames[index]] = {
      frame: { x: ox, y: oy, w: cell, h: cell },
      rotated: false,
      trimmed: false,
      spriteSourceSize: { x: 0, y: 0, w: cell, h: cell },
      sourceSize: { w: cell, h: cell },
      duration: durationMs,
    };
  });
  const json = {
    frames: framesJson,
    animations: { [meta.animation]: [...meta.frameNames] },
    meta: {
      app: meta.app,
      image: meta.imageName,
      format: 'RGBA8888',
      size: { w: layout.width, h: layout.height },
      scale: '1',
      grid: { columns: layout.columns, rows: layout.rows, cell },
      frameTags: [{ name: meta.animation, from: 0, to: frames.length - 1, direction: 'forward' }],
      fps: meta.fps,
      loop: true,
      provenance: meta.provenance,
    },
  };
  return { sheet, layout, json };
}
