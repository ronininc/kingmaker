// FOUR-DIMENSIONAL PROJECTION: the tesseract (hypercube), rotation in any of the six coordinate planes,
// 4D → 3D by perspective or orthographic, then the 3D camera (camera.ts) → 2D.
//
// Same idea one dimension up: a 3D cube drawn on paper is a projection that discards a coordinate, and so is
// a tesseract in 3D. Perspective here puts the 4D eye on the w axis at w = −wDistance looking toward +w, so a
// larger w is farther from the eye and drawn smaller (the "inner cube" of the familiar picture is w = +1).
// Rotations in the planes that include w (xw, yw, zw) are what turn the inner cube through the outer one.
//
// Frames are fitted to the canvas from the tesseract's circumradius, not from the frame's own outline, so an
// animation's scale does not wobble from frame to frame.

import { ISOMETRIC_DRAWING_SCALE, isometric, lookAt, perspective, projectPoint3 } from './camera.js';
import { IDENTITY4, mat4Apply, mat4Multiply, type Mat4, type Vec3, type Vec4 } from './vec.js';
import { svgNumber } from './svg-util.js';

export type Plane4 = 'xy' | 'xz' | 'xw' | 'yz' | 'yw' | 'zw';

const PLANE_AXES: Record<Plane4, readonly [number, number]> = { xy: [0, 1], xz: [0, 2], xw: [0, 3], yz: [1, 2], yw: [1, 3], zw: [2, 3] };

export interface Tesseract {
  /** 16 vertices (±1)^4. Vertex i has x = bit 0, y = bit 1, z = bit 2, w = bit 3 of i (set = +1, clear = −1). */
  vertices: Vec4[];
  /** 32 edges: index pairs (i < j) whose vertices differ in exactly one coordinate. */
  edges: Array<[number, number]>;
}

export function tesseract(): Tesseract {
  const vertices = Array.from({ length: 16 }, (_, i): Vec4 => [i & 1 ? 1 : -1, i & 2 ? 1 : -1, i & 4 ? 1 : -1, i & 8 ? 1 : -1]);
  const edges: Array<[number, number]> = [];
  for (let i = 0; i < 16; i++) for (let j = i + 1; j < 16; j++) {
    const diff = i ^ j;
    if ((diff & (diff - 1)) === 0) edges.push([i, j]); // exactly one differing bit
  }
  return { vertices, edges };
}

/** 4x4 rotation in one coordinate plane, e.g. 'xw' turns +x toward +w. Compose with mat4Multiply. */
export function rotate4(plane: Plane4, angle: number): number[] {
  const axes = PLANE_AXES[plane];
  if (!axes) throw new RangeError(`projection: unknown rotation plane '${plane}'`);
  const [i, j] = axes;
  const m = [...IDENTITY4];
  const c = Math.cos(angle), s = Math.sin(angle);
  m[i * 4 + i] = c; m[i * 4 + j] = -s;
  m[j * 4 + i] = s; m[j * 4 + j] = c;
  return m;
}

export type Projection4 = { mode: 'perspective'; wDistance: number } | { mode: 'orthographic' };

export function project4to3(p: Vec4, projection: Projection4): Vec3 {
  if (projection.mode === 'orthographic') return [p[0], p[1], p[2]];
  if (!(Number.isFinite(projection.wDistance) && projection.wDistance > 0)) throw new RangeError('projection: wDistance must be a positive number');
  const denom = projection.wDistance + p[3];
  if (!(denom > 1e-9)) throw new RangeError('projection: point is at or behind the 4D eye (w ≤ −wDistance)');
  const k = projection.wDistance / denom;
  return [p[0] * k, p[1] * k, p[2] * k];
}

export interface HypercubeOptions {
  /** Applied in order: the first entry is the first rotation. */
  rotations: ReadonlyArray<{ plane: Plane4; angle: number }>;
  /** 4D eye distance, must exceed the tesseract's circumradius 2. Default 3. */
  wDistance?: number;
  /** Default 'isometric'. */
  camera?: 'isometric' | 'perspective';
  /** Edge opacity and width fall off with w-depth (near = bold). Default true. */
  depthCue?: boolean;
  /** Canvas side in px. Default 400. */
  size?: number;
  /** px per projected unit; default fits the canvas from the circumradius. */
  scale?: number;
  stroke?: string;
}

const MARGIN = 28;

/** SVG inner content (one <g>) for a size x size canvas; wrap it yourself or use hypercubeSvg. */
export function hypercubeInner(opts: HypercubeOptions): string {
  const size = opts.size ?? 400;
  const wDistance = opts.wDistance ?? 3;
  if (!(wDistance > 2)) throw new RangeError('projection: hypercube wDistance must exceed 2 so no vertex reaches the 4D eye');
  const cue = opts.depthCue ?? true;
  const stroke = opts.stroke ?? '#2bb7da';

  let rot: Mat4 = IDENTITY4;
  for (const r of opts.rotations) rot = mat4Multiply(rotate4(r.plane, r.angle), rot);
  const { vertices, edges } = tesseract();
  const rotated = vertices.map((v) => mat4Apply(rot, v));
  const p3 = rotated.map((v) => project4to3(v, { mode: 'perspective', wDistance }));

  // Largest possible radius of a projected vertex: max over w of √(4 − w²)·d/(d + w) = 2d/√(d² − 4).
  const reach = (2 * wDistance) / Math.sqrt(wDistance * wDistance - 4);

  let to2: (p: Vec3) => [number, number];
  let bound: number;
  if ((opts.camera ?? 'isometric') === 'isometric') {
    const view = isometric();
    to2 = (p) => { const q = projectPoint3(view, p); return [q.x * ISOMETRIC_DRAWING_SCALE, q.y * ISOMETRIC_DRAWING_SCALE]; };
    bound = reach; // an isometric drawing never makes a point longer than its 3D distance from the centre
  } else {
    const eye = Math.max(4, 3 * reach);
    const mvp = mat4Multiply(perspective((40 * Math.PI) / 180, 1, 0.1, 100 * eye), lookAt([0, 0, eye], [0, 0, 0], [0, 1, 0]));
    to2 = (p) => { const q = projectPoint3(mvp, p); return [q.x, q.y]; };
    bound = (1 / Math.tan((20 * Math.PI) / 180)) * reach / (eye - reach);
  }
  const k = opts.scale ?? (size / 2 - MARGIN) / bound;
  const pts = p3.map((p) => { const [x, y] = to2(p); return [size / 2 + x * k, size / 2 - y * k] as const; });

  const lines = edges.map(([a, b], index) => {
    const t = cue ? Math.min(1, Math.max(0, ((rotated[a][3] + rotated[b][3]) / 2 + 2) / 4)) : 0; // 0 = nearest the 4D eye
    return { a, b, index, t };
  }).sort((l, m) => m.t - l.t || l.index - m.index); // far first, so near edges paint over them
  const body = lines.map(({ a, b, t }) => {
    const style = cue ? ` stroke-opacity="${svgNumber(1 - 0.75 * t)}" stroke-width="${svgNumber(2.6 - 1.8 * t)}"` : ' stroke-width="1.6"';
    return `<line class="edge" x1="${svgNumber(pts[a][0])}" y1="${svgNumber(pts[a][1])}" x2="${svgNumber(pts[b][0])}" y2="${svgNumber(pts[b][1])}"${style}/>`;
  }).join('');
  return `<g class="hypercube" fill="none" stroke="${stroke}" stroke-linecap="round">${body}</g>`;
}

export function hypercubeSvg(opts: HypercubeOptions): string {
  const size = opts.size ?? 400;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${svgNumber(size)}" height="${svgNumber(size)}" viewBox="0 0 ${svgNumber(size)} ${svgNumber(size)}">${hypercubeInner(opts)}</svg>`;
}
