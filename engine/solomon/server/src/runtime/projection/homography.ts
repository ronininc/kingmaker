// PROJECTION MAPPING / CORNER PIN: the 3x3 homography that carries one quadrilateral onto another, and the
// CSS matrix3d() that applies it to an HTML element — what a projector needs to land a video or graphic
// exactly on a wall, a building facade or a booth panel.
//
// Matrices are 3x3 row-major, acting on (x, y, 1) with a divide by the third component. Quads are listed
// in order around the shape: top-left, top-right, bottom-right, bottom-left of the element they came from.

import type { Vec2 } from './vec.js';
import { escapeXml, svgNumber } from './svg-util.js';

export type Mat3 = readonly number[];
export type Quad = readonly [Vec2, Vec2, Vec2, Vec2];

const SINGULAR = 1e-12;

export function mat3Multiply(a: Mat3, b: Mat3): number[] {
  const out = new Array<number>(9).fill(0);
  for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) {
    out[r * 3 + c] = a[r * 3] * b[c] + a[r * 3 + 1] * b[3 + c] + a[r * 3 + 2] * b[6 + c];
  }
  return out;
}

/** Centroid-and-scale normalisation (mean distance √2) so pixel-sized coordinates don't wreck the 8x8 solve. */
function normalization(q: Quad, what: string): { t: number[]; tInv: number[]; pts: Vec2[] } {
  const cx = q.reduce((s, p) => s + p[0], 0) / 4, cy = q.reduce((s, p) => s + p[1], 0) / 4;
  const mean = q.reduce((s, p) => s + Math.hypot(p[0] - cx, p[1] - cy), 0) / 4;
  if (!(mean > SINGULAR)) throw new RangeError(`projection: ${what} quad has no area (all four points coincide)`);
  const s = Math.SQRT2 / mean;
  const pts = q.map((p): Vec2 => [(p[0] - cx) * s, (p[1] - cy) * s]);
  // Any three corners on one line makes the quad a triangle or a segment: no unique homography.
  for (let i = 0; i < 4; i++) for (let j = i + 1; j < 4; j++) for (let k = j + 1; k < 4; k++) {
    const area2 = (pts[j][0] - pts[i][0]) * (pts[k][1] - pts[i][1]) - (pts[j][1] - pts[i][1]) * (pts[k][0] - pts[i][0]);
    if (Math.abs(area2) < 1e-9) throw new RangeError(`projection: ${what} quad is degenerate (three corners are collinear)`);
  }
  return { t: [s, 0, -s * cx, 0, s, -s * cy, 0, 0, 1], tInv: [1 / s, 0, cx, 0, 1 / s, cy, 0, 0, 1], pts };
}

/** Solve A x = b (n x n) in place by Gaussian elimination with partial pivoting. */
function solveLinear(a: number[][], b: number[]): number[] {
  const n = b.length;
  for (let col = 0; col < n; col++) {
    let pivot = col;
    for (let r = col + 1; r < n; r++) if (Math.abs(a[r][col]) > Math.abs(a[pivot][col])) pivot = r;
    if (Math.abs(a[pivot][col]) < SINGULAR) throw new RangeError('projection: homography system is singular (degenerate corner points)');
    [a[col], a[pivot]] = [a[pivot], a[col]];
    [b[col], b[pivot]] = [b[pivot], b[col]];
    for (let r = col + 1; r < n; r++) {
      const f = a[r][col] / a[col][col];
      if (f === 0) continue;
      for (let c = col; c < n; c++) a[r][c] -= f * a[col][c];
      b[r] -= f * b[col];
    }
  }
  const x = new Array<number>(n).fill(0);
  for (let r = n - 1; r >= 0; r--) {
    let s = b[r];
    for (let c = r + 1; c < n; c++) s -= a[r][c] * x[c];
    x[r] = s / a[r][r];
  }
  return x;
}

/**
 * Direct linear transform from four point pairs, h33 = 1: for each (x, y) → (u, v)
 *   h11 x + h12 y + h13 − u (h31 x + h32 y) = u
 *   h21 x + h22 y + h23 − v (h31 x + h32 y) = v
 * gives the 8x8 system for the other eight entries. Throws if either quad is degenerate.
 */
export function homographyFrom4(srcQuad: Quad, dstQuad: Quad): number[] {
  const src = normalization(srcQuad, 'source'), dst = normalization(dstQuad, 'destination');
  const a: number[][] = [], b: number[] = [];
  for (let i = 0; i < 4; i++) {
    const [x, y] = src.pts[i], [u, v] = dst.pts[i];
    a.push([x, y, 1, 0, 0, 0, -u * x, -u * y]); b.push(u);
    a.push([0, 0, 0, x, y, 1, -v * x, -v * y]); b.push(v);
  }
  const h = solveLinear(a, b);
  const normalized = [h[0], h[1], h[2], h[3], h[4], h[5], h[6], h[7], 1];
  const H = mat3Multiply(dst.tInv, mat3Multiply(normalized, src.t));
  if (!(Math.abs(H[8]) > SINGULAR)) throw new RangeError('projection: homography sends the origin to infinity (degenerate corner points)');
  return H.map((v) => v / H[8]);
}

export function applyHomography(H: Mat3, p: Vec2): Vec2 {
  const w = H[6] * p[0] + H[7] * p[1] + H[8];
  if (!(Math.abs(w) > SINGULAR)) throw new RangeError('projection: point maps to infinity under this homography');
  return [(H[0] * p[0] + H[1] * p[1] + H[2]) / w, (H[3] * p[0] + H[4] * p[1] + H[5]) / w];
}

export function invertHomography(H: Mat3): number[] {
  const [a, b, c, d, e, f, g, h, i] = H;
  const adj = [e * i - f * h, c * h - b * i, b * f - c * e, f * g - d * i, a * i - c * g, c * d - a * f, d * h - e * g, b * g - a * h, a * e - b * d];
  const det = a * adj[0] + b * adj[3] + c * adj[6];
  const mag = Math.max(...H.map(Math.abs));
  if (!(Math.abs(det) > 1e-15 * mag ** 3)) throw new RangeError('projection: homography is singular and cannot be inverted');
  // The exact inverse, not rescaled to h33 = 1: that would make H · H⁻¹ a multiple of the identity instead of the identity.
  return adj.map((v) => v / det);
}

/** 12 significant digits, no fixed decimal cap: perspective terms of a real wall are around 1e-4 and 3 decimals would erase them. */
function cssNumber(n: number): string {
  if (!Number.isFinite(n)) throw new RangeError(`projection: refusing to write a non-finite number (${n}) into CSS`);
  const r = Number(n.toPrecision(12));
  return String(r === 0 ? 0 : r);
}

/**
 * The CSS matrix3d(...) for a homography H taking an element's own pixel coordinates (transform-origin 0 0,
 * z = 0) to page coordinates. The 4x4 is H with an identity z row/column; CSS lists it COLUMN-major.
 */
export function cssMatrix3d(H: Mat3): string {
  const n = Math.abs(H[8]) > SINGULAR ? H.map((v) => v / H[8]) : H;
  const m = [
    n[0], n[3], 0, n[6],
    n[1], n[4], 0, n[7],
    0, 0, 1, 0,
    n[2], n[5], 0, n[8],
  ];
  return `matrix3d(${m.map(cssNumber).join(', ')})`;
}

export interface ProjectionMapOptions {
  /** Where the content's top-left, top-right, bottom-right, bottom-left corners must land, in page pixels. */
  surfaceQuad: Quad;
  contentWidth: number;
  contentHeight: number;
  /** HTML placed inside the pinned element. Inserted as-is: pass markup you trust (a <video>, a <canvas>, a <div>). */
  contentHtml: string;
  title?: string;
}

/** A self-contained page: black background, the content element corner-pinned onto the quad. */
export function projectionMapHtml(opts: ProjectionMapOptions): string {
  const { contentWidth: w, contentHeight: h } = opts;
  if (!(Number.isFinite(w) && w > 0 && Number.isFinite(h) && h > 0)) throw new RangeError('projection: content width and height must be positive numbers');
  const H = homographyFrom4([[0, 0], [w, 0], [w, h], [0, h]], opts.surfaceQuad);
  const quad = opts.surfaceQuad.map((p) => `${svgNumber(p[0])},${svgNumber(p[1])}`).join(' ');
  return [
    '<!doctype html>',
    '<html lang="en">',
    '<head>',
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    `<title>${escapeXml(opts.title ?? 'Projection map')}</title>`,
    '<style>',
    'html, body { margin: 0; width: 100%; height: 100%; background: #000; overflow: hidden; }',
    `#surface { position: absolute; left: 0; top: 0; width: ${svgNumber(w)}px; height: ${svgNumber(h)}px; transform-origin: 0 0; transform: ${cssMatrix3d(H)}; }`,
    '</style>',
    '</head>',
    '<body>',
    `<div id="surface" data-quad="${quad}">`,
    opts.contentHtml,
    '</div>',
    '</body>',
    '</html>',
    '',
  ].join('\n');
}
