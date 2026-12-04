// ISOMETRIC SCENES (2.5D): floors, rooms, desks, a storefront — anything made of axis-aligned boxes —
// drawn through the isometric camera (camera.ts) with the painter's algorithm and three shaded faces per box.
//
// A box is { x, y, z } = its minimum corner and { w, h, d } = its size along X, Y (up) and Z. The viewer sits
// at +X +Y +Z looking back at the origin, so the three visible faces are the top (+Y), the left (+Z) and the
// right (+X); the X axis runs down-right on screen and the Z axis down-left. One `tile` is the on-screen
// length of one world unit along any axis (isometric DRAWING scale, so axes are full length).
//
// DRAW ORDER (back to front). Two boxes that are separated along an axis have a certain order: the one with
// the lower extent on that axis is farther away and goes first. Boxes separated one way only are ordered by
// that; boxes separated both ways (diagonal neighbours) cannot cover each other on screen and stay unrelated.
// Boxes whose volumes overlap (a rug under a desk) and everything still unordered fall back to the key
// (x + z, then y, then input order): smaller x + z is farther from the viewer, then lower before higher.
// The result is a deterministic permutation; ties never depend on the sort algorithm. Boxes that do not
// overlap in volume are the intended input — an overlap is tolerated, not resolved geometrically.

import { ISOMETRIC_DRAWING_SCALE, isometric, projectPoint3 } from './camera.js';
import type { Vec2 } from './vec.js';
import { escapeXml, pointsAttr, svgNumber } from './svg-util.js';

export interface IsoBox {
  x: number; y: number; z: number;
  w: number; h: number; d: number;
  /** '#rgb' or '#rrggbb'. Default a light grey-blue. */
  fill?: string;
  label?: string;
}

export interface IsoSceneOptions {
  boxes: ReadonlyArray<IsoBox>;
  /** On-screen px per world unit. Default 32. */
  tile?: number;
  /** Page background. Default a light '#f6f8fa'. */
  background?: string;
}

const DEFAULT_FILL = '#9fb4c7';
const SEPARATION_EPS = 1e-9;

type RGB = readonly [number, number, number];

function parseHex(fill: string): RGB {
  const m = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(fill.trim());
  if (!m) throw new RangeError(`projection: fill must be '#rgb' or '#rrggbb', got '${fill}'`);
  const h = m[1].length === 3 ? [...m[1]].map((c) => c + c).join('') : m[1];
  return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)];
}

const toHex = (c: RGB) => '#' + c.map((v) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0')).join('');
const darken = (c: RGB, k: number): RGB => [c[0] * k, c[1] * k, c[2] * k];
const lighten = (c: RGB, t: number): RGB => [c[0] + (255 - c[0]) * t, c[1] + (255 - c[1]) * t, c[2] + (255 - c[2]) * t];

/** Top lightest; the left (+Z) face a step darker than the fill; the right (+X) face the darkest. */
export function isoFaceColors(fill = DEFAULT_FILL): { top: string; left: string; right: string } {
  const base = parseHex(fill);
  return { top: toHex(lighten(base, 0.3)), left: toHex(darken(base, 0.86)), right: toHex(darken(base, 0.68)) };
}

function validateBox(b: IsoBox, i: number): void {
  for (const k of ['x', 'y', 'z', 'w', 'h', 'd'] as const) {
    if (!Number.isFinite(b[k])) throw new RangeError(`projection: box ${i} has a non-finite ${k}`);
  }
  if (!(b.w > 0 && b.h > 0 && b.d > 0)) throw new RangeError(`projection: box ${i} needs positive w, h and d`);
}

/** a is behind b when a lies wholly below b's minimum on some axis (x, z or y). */
const behind = (a: IsoBox, b: IsoBox) =>
  a.x + a.w <= b.x + SEPARATION_EPS || a.z + a.d <= b.z + SEPARATION_EPS || a.y + a.h <= b.y + SEPARATION_EPS;

/** Indices of `boxes` in back-to-front draw order. */
export function isoPaintersOrder(boxes: ReadonlyArray<IsoBox>): number[] {
  const n = boxes.length;
  const key = (i: number): [number, number, number] => [boxes[i].x + boxes[i].z, boxes[i].y, i];
  const cmp = (a: number, b: number) => {
    const ka = key(a), kb = key(b);
    return ka[0] - kb[0] || ka[1] - kb[1] || ka[2] - kb[2];
  };
  const after: number[][] = Array.from({ length: n }, () => []);
  const waiting = new Array<number>(n).fill(0);
  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      const ij = behind(boxes[i], boxes[j]), ji = behind(boxes[j], boxes[i]);
      if (ij && ji) continue; // separated both ways: diagonal neighbours, never overlapping on screen
      const [first, second] = ij ? [i, j] : ji ? [j, i] : cmp(i, j) < 0 ? [i, j] : [j, i]; // neither: volumes overlap, use the key
      after[first].push(second);
      waiting[second]++;
    }
  }
  const order: number[] = [];
  const done = new Array<boolean>(n).fill(false);
  while (order.length < n) {
    let pick = -1;
    for (let i = 0; i < n; i++) if (!done[i] && waiting[i] === 0 && (pick < 0 || cmp(i, pick) < 0)) pick = i;
    // Axis-aligned boxes should never form a cycle; if bad input makes one, break it by the key rather than hang.
    if (pick < 0) for (let i = 0; i < n; i++) if (!done[i] && (pick < 0 || cmp(i, pick) < 0)) pick = i;
    done[pick] = true;
    order.push(pick);
    for (const next of after[pick]) waiting[next]--;
  }
  return order;
}

export function isometricSceneSvg(opts: IsoSceneOptions): string {
  const tile = opts.tile ?? 32;
  if (!(Number.isFinite(tile) && tile > 0)) throw new RangeError('projection: tile must be a positive number');
  const boxes = opts.boxes;
  boxes.forEach(validateBox);

  const view = isometric();
  const k = tile * ISOMETRIC_DRAWING_SCALE;
  const screen = (x: number, y: number, z: number): Vec2 => { const q = projectPoint3(view, [x, y, z]); return [q.x * k, -q.y * k]; };

  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const b of boxes) {
    for (const x of [b.x, b.x + b.w]) for (const y of [b.y, b.y + b.h]) for (const z of [b.z, b.z + b.d]) {
      const [sx, sy] = screen(x, y, z);
      minX = Math.min(minX, sx); maxX = Math.max(maxX, sx); minY = Math.min(minY, sy); maxY = Math.max(maxY, sy);
    }
  }
  if (!boxes.length) { minX = minY = 0; maxX = maxY = tile; }
  const pad = tile;
  const ox = pad - minX, oy = pad - minY;
  const width = maxX - minX + 2 * pad, height = maxY - minY + 2 * pad;
  const at = (x: number, y: number, z: number): [number, number] => { const [sx, sy] = screen(x, y, z); return [sx + ox, sy + oy]; };

  const out: string[] = [];
  out.push(`<svg xmlns="http://www.w3.org/2000/svg" width="${svgNumber(width)}" height="${svgNumber(height)}" viewBox="0 0 ${svgNumber(width)} ${svgNumber(height)}">`);
  out.push(`<rect class="background" x="0" y="0" width="${svgNumber(width)}" height="${svgNumber(height)}" fill="${escapeXml(opts.background ?? '#f6f8fa')}"/>`);
  out.push(`<g class="iso-scene" data-tile="${svgNumber(tile)}" stroke-linejoin="round">`);
  const order = isoPaintersOrder(boxes);
  order.forEach((index, drawn) => {
    const b = boxes[index];
    const c = isoFaceColors(b.fill);
    const { x, y, z, w, h, d } = b;
    const top = pointsAttr([at(x, y + h, z), at(x + w, y + h, z), at(x + w, y + h, z + d), at(x, y + h, z + d)]);
    const left = pointsAttr([at(x, y, z + d), at(x + w, y, z + d), at(x + w, y + h, z + d), at(x, y + h, z + d)]);
    const right = pointsAttr([at(x + w, y, z), at(x + w, y, z + d), at(x + w, y + h, z + d), at(x + w, y + h, z)]);
    const edge = 'stroke="#1f2933" stroke-opacity="0.5" stroke-width="0.8"';
    out.push(`<g class="box" data-index="${index}" data-order="${drawn}">`
      + `<polygon class="face-left" points="${left}" fill="${c.left}" ${edge}/>`
      + `<polygon class="face-right" points="${right}" fill="${c.right}" ${edge}/>`
      + `<polygon class="face-top" points="${top}" fill="${c.top}" ${edge}/>`);
    out.push('</g>');
  });
  // Labels go on top of the whole scene so furniture drawn later never hides a room's name.
  const labelled = order.filter((i) => boxes[i].label);
  if (labelled.length) {
    out.push(`<g class="labels" font-size="${svgNumber(Math.max(8, tile * 0.34))}" font-family="Helvetica, Arial, sans-serif" text-anchor="middle" dominant-baseline="middle" fill="#1b2733" stroke="#ffffff" stroke-width="2.4" stroke-opacity="0.85" paint-order="stroke">`);
    for (const index of labelled) {
      const b = boxes[index];
      const [lx, ly] = at(b.x + b.w / 2, b.y + b.h, b.z + b.d / 2);
      out.push(`<text class="label" data-index="${index}" x="${svgNumber(lx)}" y="${svgNumber(ly)}">${escapeXml(b.label!)}</text>`);
    }
    out.push('</g>');
  }
  out.push('</g>');
  out.push('</svg>');
  return out.join('\n');
}
