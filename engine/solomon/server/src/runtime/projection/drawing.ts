// TECHNICAL DRAWINGS from a mesh: multi-view (front / top / right + optional isometric) in third-angle
// (US/ANSI) or first-angle (ISO) layout, hidden edges dashed, overall width / height / depth dimensions.
//
// Third angle: top view ABOVE the front view, right view to the RIGHT of it.
// First angle: top view BELOW the front view, right view to the LEFT of it.
// The isometric view takes the empty quadrant. Coordinates follow the module convention (vec.ts): +Y up,
// +Z toward the viewer for the front view; the mesh's own units are the dimension units.
//
// HIDDEN-LINE RULE (exact for CONVEX solids only):
//   An edge is VISIBLE in a view when at least one face it borders faces the viewer (face normal · direction
//   toward the viewer > 0); otherwise it is HIDDEN and drawn dashed. A face seen edge-on does not count as
//   facing the viewer. Edges between two coplanar faces are not real edges and are not drawn. After
//   classification, collinear overlapping segments are merged and a hidden segment is clipped by any visible
//   one lying on the same line, so an edge hiding exactly behind another (the back edges of a box seen from
//   the front) is not drawn twice. For a convex solid every face either faces the viewer or is wholly behind
//   the solid, so this is exact. For a NON-convex solid (an L or U section) one part can stand in front of an
//   edge of another although that edge borders a front-facing face; the rule still draws such an edge solid.
//   Fixing that needs true occlusion testing and is deliberately not attempted here.

import { ISOMETRIC_DRAWING_SCALE, isometric, projectPoint3, standardView } from './camera.js';
import { dot, length, type Mat4, type Vec2, type Vec3 } from './vec.js';
import { escapeXml, pointsAttr, svgNumber } from './svg-util.js';

export interface Mesh {
  vertices: Vec3[];
  /** Vertex indices per face, counter-clockwise when seen from OUTSIDE the solid. */
  faces: number[][];
}

/** Axis-aligned box with one corner at the origin and the opposite corner at (w, h, d). */
export function boxMesh(w: number, h: number, d: number): Mesh {
  for (const [name, v] of [['w', w], ['h', h], ['d', d]] as const) {
    if (!(Number.isFinite(v) && v > 0)) throw new RangeError(`projection: boxMesh ${name} must be a positive number`);
  }
  return {
    vertices: [[0, 0, 0], [w, 0, 0], [w, h, 0], [0, h, 0], [0, 0, d], [w, 0, d], [w, h, d], [0, h, d]],
    faces: [
      [4, 5, 6, 7], // front  +Z
      [1, 0, 3, 2], // back   -Z
      [1, 2, 6, 5], // right  +X
      [0, 4, 7, 3], // left   -X
      [3, 7, 6, 2], // top    +Y
      [0, 1, 5, 4], // bottom -Y
    ],
  };
}

/**
 * A polygon in the XY plane extruded along +Z from z = 0 (back) to z = depth (front). Wound either way;
 * it is re-wound counter-clockwise. The caps are single polygon faces, so a concave polygon gives a concave
 * (non-convex) solid — fine to draw, but outside the hidden-line rule's exact range.
 */
export function prismMesh(polygon: ReadonlyArray<Vec2>, depth: number): Mesh {
  if (polygon.length < 3) throw new RangeError('projection: prismMesh needs at least 3 polygon points');
  if (!(Number.isFinite(depth) && depth > 0)) throw new RangeError('projection: prismMesh depth must be a positive number');
  let area2 = 0;
  for (let i = 0; i < polygon.length; i++) {
    const [x1, y1] = polygon[i], [x2, y2] = polygon[(i + 1) % polygon.length];
    area2 += x1 * y2 - x2 * y1;
  }
  if (area2 === 0) throw new RangeError('projection: prismMesh polygon has zero area');
  const ring = area2 > 0 ? [...polygon] : [...polygon].reverse();
  const n = ring.length;
  const vertices: Vec3[] = [...ring.map(([x, y]): Vec3 => [x, y, 0]), ...ring.map(([x, y]): Vec3 => [x, y, depth])];
  const faces: number[][] = [
    Array.from({ length: n }, (_, i) => n + i), // front cap, CCW seen from +Z
    Array.from({ length: n }, (_, i) => n - 1 - i), // back cap, CCW seen from -Z
  ];
  for (let i = 0; i < n; i++) faces.push([i, (i + 1) % n, n + ((i + 1) % n), n + i]);
  return { vertices, faces };
}

// ── edge classification ──

export interface Segment2 { a: Vec2; b: Vec2 }

export interface ProjectedEdges {
  visible: Segment2[];
  hidden: Segment2[];
  /** Bounds of the projected vertices, in drawing units (+Y up). */
  min: Vec2;
  max: Vec2;
}

interface MeshEdge { a: Vec3; b: Vec3; faces: number[] }

function validateMesh(mesh: Mesh): void {
  if (!mesh.vertices.length || !mesh.faces.length) throw new RangeError('projection: mesh has no geometry');
  for (const f of mesh.faces) {
    if (f.length < 3) throw new RangeError('projection: a mesh face needs at least 3 vertices');
    for (const i of f) {
      if (!Number.isInteger(i) || i < 0 || i >= mesh.vertices.length) throw new RangeError(`projection: face references vertex ${i}, which does not exist`);
    }
  }
}

/** Newell's method: stable for any planar polygon, convex or not. Null for a zero-area face. */
function faceNormal(mesh: Mesh, face: number[], minArea2: number): Vec3 | null {
  let nx = 0, ny = 0, nz = 0;
  for (let i = 0; i < face.length; i++) {
    const c = mesh.vertices[face[i]], n = mesh.vertices[face[(i + 1) % face.length]];
    nx += (c[1] - n[1]) * (c[2] + n[2]);
    ny += (c[2] - n[2]) * (c[0] + n[0]);
    nz += (c[0] - n[0]) * (c[1] + n[1]);
  }
  const l = Math.hypot(nx, ny, nz);
  return l > minArea2 ? [nx / l, ny / l, nz / l] : null;
}

function meshBounds(mesh: Mesh): { min: Vec3; max: Vec3 } {
  const min: [number, number, number] = [Infinity, Infinity, Infinity], max: [number, number, number] = [-Infinity, -Infinity, -Infinity];
  for (const v of mesh.vertices) for (let k = 0; k < 3; k++) { if (v[k] < min[k]) min[k] = v[k]; if (v[k] > max[k]) max[k] = v[k]; }
  return { min, max };
}

/** Unique edges with the faces on each side, keyed by position so a mesh with duplicated vertices still pairs up. */
function collectEdges(mesh: Mesh): { edges: MeshEdge[]; normals: Array<Vec3 | null> } {
  const { min, max } = meshBounds(mesh);
  const diag = Math.hypot(max[0] - min[0], max[1] - min[1], max[2] - min[2]);
  const normals = mesh.faces.map((f) => faceNormal(mesh, f, 1e-12 * Math.max(1, diag * diag)));
  const canon = new Map<string, number>();
  const ids = mesh.vertices.map((v) => {
    const key = `${Math.round(v[0] * 1e6)},${Math.round(v[1] * 1e6)},${Math.round(v[2] * 1e6)}`;
    if (!canon.has(key)) canon.set(key, canon.size);
    return canon.get(key)!;
  });
  const byKey = new Map<string, MeshEdge>();
  mesh.faces.forEach((face, fi) => {
    for (let i = 0; i < face.length; i++) {
      const ia = face[i], ib = face[(i + 1) % face.length];
      const ca = ids[ia], cb = ids[ib];
      if (ca === cb) continue;
      const key = ca < cb ? `${ca}:${cb}` : `${cb}:${ca}`;
      let e = byKey.get(key);
      if (!e) { e = { a: mesh.vertices[ia], b: mesh.vertices[ib], faces: [] }; byKey.set(key, e); }
      if (!e.faces.includes(fi)) e.faces.push(fi);
    }
  });
  return { edges: [...byKey.values()], normals };
}

function isCoplanarSeam(edge: MeshEdge, normals: Array<Vec3 | null>): boolean {
  const ns = edge.faces.map((f) => normals[f]).filter((n): n is Vec3 => n !== null);
  if (ns.length < 2) return false;
  for (let i = 0; i < ns.length; i++) for (let j = i + 1; j < ns.length; j++) if (dot(ns[i], ns[j]) < 1 - 1e-9) return false;
  return true;
}

const dist = (a: Vec2, b: Vec2) => Math.hypot(b[0] - a[0], b[1] - a[1]);
const lerp2 = (a: Vec2, b: Vec2, t: number): Vec2 => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
/** Position of p along the line a→b as a fraction of |ab| (0 at a, 1 at b). */
const along = (p: Vec2, a: Vec2, b: Vec2) => ((p[0] - a[0]) * (b[0] - a[0]) + (p[1] - a[1]) * (b[1] - a[1])) / (dist(a, b) ** 2);
/** Perpendicular distance from p to the infinite line through a and b. */
const offLine = (p: Vec2, a: Vec2, b: Vec2) => Math.abs((b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0])) / dist(a, b);

function unionIfOverlapping(s: Segment2, t: Segment2, tol: number): Segment2 | null {
  if (offLine(t.a, s.a, s.b) > tol || offLine(t.b, s.a, s.b) > tol) return null;
  const t0 = along(t.a, s.a, s.b), t1 = along(t.b, s.a, s.b);
  const lo = Math.min(t0, t1), hi = Math.max(t0, t1), slack = tol / dist(s.a, s.b);
  if (hi < -slack || lo > 1 + slack) return null;
  return { a: lerp2(s.a, s.b, Math.min(0, lo)), b: lerp2(s.a, s.b, Math.max(1, hi)) };
}

/** Drop zero-length segments and fuse any that lie on one line and touch or overlap. */
function mergeCollinear(segs: Segment2[], tol: number): Segment2[] {
  const out = segs.filter((s) => dist(s.a, s.b) > tol).map((s) => ({ a: s.a, b: s.b }));
  let merged = true;
  while (merged) {
    merged = false;
    for (let i = 0; i < out.length; i++) {
      for (let j = i + 1; j < out.length;) {
        const u = unionIfOverlapping(out[i], out[j], tol);
        if (u) { out[i] = u; out.splice(j, 1); merged = true; } else j++;
      }
    }
  }
  return out;
}

/** The parts of `seg` not lying under any collinear segment in `cover`. */
function subtractCovered(seg: Segment2, cover: Segment2[], tol: number): Segment2[] {
  const len = dist(seg.a, seg.b);
  let pieces: Array<[number, number]> = [[0, 1]];
  for (const c of cover) {
    if (offLine(c.a, seg.a, seg.b) > tol || offLine(c.b, seg.a, seg.b) > tol) continue;
    const t0 = along(c.a, seg.a, seg.b), t1 = along(c.b, seg.a, seg.b);
    const lo = Math.min(t0, t1), hi = Math.max(t0, t1);
    pieces = pieces.flatMap(([a, b]): Array<[number, number]> => {
      if (hi <= a || lo >= b) return [[a, b]];
      const rest: Array<[number, number]> = [];
      if (lo > a) rest.push([a, lo]);
      if (hi < b) rest.push([hi, b]);
      return rest;
    });
  }
  return pieces.filter(([a, b]) => (b - a) * len > tol).map(([a, b]) => ({ a: lerp2(seg.a, seg.b, a), b: lerp2(seg.a, seg.b, b) }));
}

/**
 * Project a mesh through a view ROTATION (camera.ts: standardView / isometric / trimetric) and classify its
 * edges visible or hidden by the rule in the module header. `unitScale` multiplies the drawing coordinates.
 */
export function projectMesh(mesh: Mesh, viewMatrix: Mat4, unitScale = 1): ProjectedEdges {
  validateMesh(mesh);
  const toViewer: Vec3 = [viewMatrix[8], viewMatrix[9], viewMatrix[10]];
  const proj = (p: Vec3): Vec2 => { const q = projectPoint3(viewMatrix, p); return [q.x * unitScale, q.y * unitScale]; };
  const pts = mesh.vertices.map(proj);
  const min: [number, number] = [Math.min(...pts.map((p) => p[0])), Math.min(...pts.map((p) => p[1]))];
  const max: [number, number] = [Math.max(...pts.map((p) => p[0])), Math.max(...pts.map((p) => p[1]))];
  const tol = Math.max(1e-12, 1e-9 * Math.hypot(max[0] - min[0], max[1] - min[1]));
  const { edges, normals } = collectEdges(mesh);
  const visible: Segment2[] = [], hidden: Segment2[] = [];
  for (const e of edges) {
    if (isCoplanarSeam(e, normals)) continue;
    const facing = e.faces.some((f) => { const n = normals[f]; return n !== null && dot(n, toViewer) > 1e-9; });
    (facing ? visible : hidden).push({ a: proj(e.a), b: proj(e.b) });
  }
  const solid = mergeCollinear(visible, tol);
  const dashed = mergeCollinear(hidden, tol).flatMap((h) => subtractCovered(h, solid, tol));
  return { visible: solid, hidden: dashed, min, max };
}

export type DrawingView = 'front' | 'top' | 'right' | 'iso';

function viewSetup(view: DrawingView): { matrix: number[]; unitScale: number } {
  return view === 'iso' ? { matrix: isometric(), unitScale: ISOMETRIC_DRAWING_SCALE } : { matrix: standardView(view), unitScale: 1 };
}

/** projectMesh for one of the drawing views. The isometric view is drawn at full axis length. */
export function projectMeshView(mesh: Mesh, view: DrawingView): ProjectedEdges {
  const { matrix, unitScale } = viewSetup(view);
  return projectMesh(mesh, matrix, unitScale);
}

// ── SVG ──

export interface MultiviewOptions {
  angle: 'third' | 'first';
  /** Default front, top, right. Add 'iso' for the isometric view. Order does not matter; position is by name. */
  views?: ReadonlyArray<DrawingView>;
  /** Pixels per mesh unit. Default: the largest overall dimension is drawn 180 px long. */
  scale?: number;
  /** Overall width / height / depth dimension lines. Default true. */
  dimensions?: boolean;
  title?: string;
  /** Unit suffix on dimension labels. Default 'mm' (CadQuery output is millimetres). */
  units?: string;
}

const INK = '#111827', HIDDEN_INK = '#6b7280', DIM_INK = '#1f3a5f';
const FONT = 'Helvetica, Arial, sans-serif';
const GAP = 64, DIM_OFFSET = 24, TITLE_W = 330, TITLE_H = 66, FRAME = 14;

const GRID: Record<'third' | 'first', Record<DrawingView, readonly [number, number]>> = {
  third: { top: [0, 0], iso: [1, 0], front: [0, 1], right: [1, 1] },
  first: { right: [0, 0], front: [1, 0], iso: [0, 1], top: [1, 1] },
};

const VIEW_NAMES: Record<DrawingView, string> = { front: 'FRONT', top: 'TOP', right: 'RIGHT', iso: 'ISOMETRIC' };

interface Placed { view: DrawingView; x: number; y: number; w: number; h: number; edges: ProjectedEdges }

function arrowhead(tipX: number, tipY: number, dirX: number, dirY: number): string {
  // dir points from the tip back along the dimension line.
  const L = 7, half = 2.4, px = -dirY, py = dirX;
  const pts: Array<[number, number]> = [[tipX, tipY], [tipX + dirX * L + px * half, tipY + dirY * L + py * half], [tipX + dirX * L - px * half, tipY + dirY * L - py * half]];
  return `<polygon class="dim-arrow" points="${pointsAttr(pts)}" fill="${DIM_INK}"/>`;
}

const ln = (cls: string, x1: number, y1: number, x2: number, y2: number, extra = '') =>
  `<line class="${cls}" x1="${svgNumber(x1)}" y1="${svgNumber(y1)}" x2="${svgNumber(x2)}" y2="${svgNumber(y2)}"${extra}/>`;

function dimText(x: number, y: number, label: string, rotate: boolean): string {
  const t = rotate ? ` transform="rotate(-90 ${svgNumber(x)} ${svgNumber(y)})"` : '';
  return `<text class="dim-label" x="${svgNumber(x)}" y="${svgNumber(y)}" text-anchor="middle" font-size="11" font-family="${FONT}" fill="${DIM_INK}"${t}>${escapeXml(label)}</text>`;
}

/** Horizontal dimension under a view: extension lines drop from its bottom corners to a line `DIM_OFFSET` below. */
function horizontalDim(axis: string, value: number, x1: number, x2: number, yBase: number, units: string): string {
  const y = yBase + DIM_OFFSET;
  return `<g class="dim" data-axis="${axis}" data-value="${svgNumber(value)}">`
    + ln('dim-ext', x1, yBase + 3, x1, y + 5) + ln('dim-ext', x2, yBase + 3, x2, y + 5) + ln('dim-line', x1, y, x2, y)
    + arrowhead(x1, y, 1, 0) + arrowhead(x2, y, -1, 0)
    + dimText((x1 + x2) / 2, y - 5, `${svgNumber(value)} ${units}`.trim(), false) + '</g>';
}

/** Vertical dimension beside a view, on its left or right side. */
function verticalDim(axis: string, value: number, y1: number, y2: number, xBase: number, side: 'left' | 'right', units: string): string {
  const sign = side === 'left' ? -1 : 1;
  const x = xBase + sign * DIM_OFFSET;
  const labelX = side === 'left' ? x - 5 : x + 13; // rotated text grows to the left of its baseline
  return `<g class="dim" data-axis="${axis}" data-value="${svgNumber(value)}">`
    + ln('dim-ext', xBase + sign * 3, y1, x + sign * 5, y1) + ln('dim-ext', xBase + sign * 3, y2, x + sign * 5, y2) + ln('dim-line', x, y1, x, y2)
    + arrowhead(x, y1, 0, 1) + arrowhead(x, y2, 0, -1)
    + dimText(labelX, (y1 + y2) / 2, `${svgNumber(value)} ${units}`.trim(), true) + '</g>';
}

export function multiviewSvg(mesh: Mesh, opts: MultiviewOptions): string {
  validateMesh(mesh);
  const angle = opts.angle;
  if (angle !== 'third' && angle !== 'first') throw new RangeError("projection: angle must be 'third' or 'first'");
  const wanted = [...new Set<DrawingView>(opts.views ?? ['front', 'top', 'right'])];
  for (const v of wanted) if (!(v in VIEW_NAMES)) throw new RangeError(`projection: unknown drawing view '${v}'`);
  const withDims = opts.dimensions ?? true;
  const units = opts.units ?? 'mm';

  const { min, max } = meshBounds(mesh);
  const W = max[0] - min[0], H = max[1] - min[1], D = max[2] - min[2];
  const biggest = Math.max(W, H, D);
  if (!(biggest > 0)) throw new RangeError('projection: mesh has no extent');
  const scale = opts.scale ?? 180 / biggest;
  if (!(Number.isFinite(scale) && scale > 0)) throw new RangeError('projection: scale must be a positive number');

  const grid = GRID[angle];
  const items = wanted.map((view) => {
    const edges = projectMeshView(mesh, view);
    return { view, col: grid[view][0], row: grid[view][1], w: (edges.max[0] - edges.min[0]) * scale, h: (edges.max[1] - edges.min[1]) * scale, edges };
  });

  const colW = [0, 1].map((c) => Math.max(0, ...items.filter((i) => i.col === c).map((i) => i.w)));
  const rowH = [0, 1].map((r) => Math.max(0, ...items.filter((i) => i.row === r).map((i) => i.h)));
  const marginX = withDims ? 64 : 24, marginTop = 42, marginBottom = withDims ? 58 : 24;
  const colX = [marginX, marginX + (colW[0] > 0 ? colW[0] + GAP : 0)];
  const rowY = [marginTop, marginTop + (rowH[0] > 0 ? rowH[0] + GAP : 0)];
  const contentW = colW[0] + colW[1] + (colW[0] > 0 && colW[1] > 0 ? GAP : 0);
  const contentH = rowH[0] + rowH[1] + (rowH[0] > 0 && rowH[1] > 0 ? GAP : 0);

  const placed: Placed[] = items.map((i) => ({
    view: i.view,
    // Row 0 sits against the row below it, row 1 against the row above; in first angle column 0 is the one next to column 1.
    x: colX[i.col] + (angle === 'first' && i.col === 0 ? colW[0] - i.w : 0),
    y: i.row === 0 ? rowY[0] + rowH[0] - i.h : rowY[1],
    w: i.w, h: i.h, edges: i.edges,
  }));
  const at = (v: DrawingView) => placed.find((p) => p.view === v);

  const sheetW = Math.max(marginX * 2 + contentW, TITLE_W + 2 * FRAME + 8);
  const sheetH = marginTop + contentH + marginBottom + TITLE_H + 16;
  const out: string[] = [];
  out.push(`<svg xmlns="http://www.w3.org/2000/svg" width="${svgNumber(sheetW)}" height="${svgNumber(sheetH)}" viewBox="0 0 ${svgNumber(sheetW)} ${svgNumber(sheetH)}" font-family="${FONT}">`);
  out.push(`<rect class="sheet" x="0" y="0" width="${svgNumber(sheetW)}" height="${svgNumber(sheetH)}" fill="#ffffff"/>`);
  out.push(`<rect class="frame" x="${FRAME / 2}" y="${FRAME / 2}" width="${svgNumber(sheetW - FRAME)}" height="${svgNumber(sheetH - FRAME)}" fill="none" stroke="${INK}" stroke-width="1.5"/>`);

  for (const p of placed) {
    const px = (x: number) => p.x + (x - p.edges.min[0]) * scale;
    const py = (y: number) => p.y + (p.edges.max[1] - y) * scale;
    const seg = (cls: string, s: Segment2) => ln(cls, px(s.a[0]), py(s.a[1]), px(s.b[0]), py(s.b[1]));
    out.push(`<g class="view" data-view="${p.view}" data-x="${svgNumber(p.x)}" data-y="${svgNumber(p.y)}" data-width="${svgNumber(p.w)}" data-height="${svgNumber(p.h)}">`);
    out.push(`<text class="view-label" x="${svgNumber(p.x)}" y="${svgNumber(p.y - 9)}" font-size="11" font-weight="bold" letter-spacing="1" fill="${INK}">${VIEW_NAMES[p.view]}</text>`);
    // Isometric drawings conventionally omit hidden lines.
    if (p.view !== 'iso') out.push(`<g class="edges-hidden" fill="none" stroke="${HIDDEN_INK}" stroke-width="1" stroke-dasharray="6 4">${p.edges.hidden.map((s) => seg('edge hidden', s)).join('')}</g>`);
    out.push(`<g class="edges-visible" fill="none" stroke="${INK}" stroke-width="1.6" stroke-linecap="round">${p.edges.visible.map((s) => seg('edge visible', s)).join('')}</g>`);
    out.push('</g>');
  }

  if (withDims) {
    // Away from the front view, so a dimension never lands in the gap between two views.
    const outer: Record<DrawingView, 'left' | 'right'> = angle === 'third'
      ? { front: 'left', top: 'left', right: 'right', iso: 'right' }
      : { front: 'right', top: 'right', right: 'left', iso: 'left' };
    const dims: string[] = [];
    const wHost = at('front') ?? at('top');
    if (wHost) dims.push(horizontalDim('width', W, wHost.x, wHost.x + wHost.w, wHost.y + wHost.h, units));
    const hHost = at('front') ?? at('right');
    if (hHost) {
      const side = outer[hHost.view];
      dims.push(verticalDim('height', H, hHost.y, hHost.y + hHost.h, side === 'left' ? hHost.x : hHost.x + hHost.w, side, units));
    }
    const dTop = at('top'), dRight = at('right');
    if (dTop) {
      const side = outer.top;
      dims.push(verticalDim('depth', D, dTop.y, dTop.y + dTop.h, side === 'left' ? dTop.x : dTop.x + dTop.w, side, units));
    } else if (dRight) {
      dims.push(horizontalDim('depth', D, dRight.x, dRight.x + dRight.w, dRight.y + dRight.h, units));
    }
    out.push(`<g class="dimensions" stroke="${DIM_INK}" stroke-width="0.8" fill="none">${dims.join('')}</g>`);
  }

  const tx = sheetW - FRAME - TITLE_W, ty = sheetH - FRAME - TITLE_H;
  const projection = angle === 'third' ? 'THIRD-ANGLE PROJECTION' : 'FIRST-ANGLE PROJECTION';
  out.push(`<g class="title-block">`
    + `<rect x="${svgNumber(tx)}" y="${svgNumber(ty)}" width="${TITLE_W}" height="${TITLE_H}" fill="#ffffff" stroke="${INK}" stroke-width="1.2"/>`
    + `<text class="title" x="${svgNumber(tx + 10)}" y="${svgNumber(ty + 21)}" font-size="14" font-weight="bold" fill="${INK}">${escapeXml(opts.title ?? 'Untitled part')}</text>`
    + `<text class="projection" x="${svgNumber(tx + 10)}" y="${svgNumber(ty + 38)}" font-size="10" letter-spacing="0.5" fill="${INK}">${projection}</text>`
    + `<text class="size" x="${svgNumber(tx + 10)}" y="${svgNumber(ty + 55)}" font-size="10" fill="${INK}">SCALE ${svgNumber(scale)} px/${escapeXml(units)}   |   ${svgNumber(W)} x ${svgNumber(H)} x ${svgNumber(D)} ${escapeXml(units)}</text>`
    + `</g>`);
  out.push('</svg>');
  return out.join('\n');
}

/**
 * Inner SVG content (no <svg> wrapper) for one wireframe view, centered in a width x height box. Scale and
 * centering come from the mesh's bounding sphere, not the projected outline, so the picture does not
 * jump as the camera orbits — which is what holographic frames and light-field quilts need.
 */
export function meshWireframeInner(mesh: Mesh, viewMatrix: Mat4, opts: {
  width: number; height: number; stroke?: string; strokeWidth?: number; showHidden?: boolean; unitScale?: number;
}): string {
  validateMesh(mesh);
  const { min, max } = meshBounds(mesh);
  const c: Vec3 = [(min[0] + max[0]) / 2, (min[1] + max[1]) / 2, (min[2] + max[2]) / 2];
  const radius = Math.max(...mesh.vertices.map((v) => length([v[0] - c[0], v[1] - c[1], v[2] - c[2]])));
  if (!(radius > 0)) throw new RangeError('projection: mesh has no extent');
  const k = (0.8 * Math.min(opts.width, opts.height)) / (2 * radius);
  const unit = opts.unitScale ?? 1;
  const edges = projectMesh(mesh, viewMatrix, unit);
  const centre = projectPoint3(viewMatrix, c);
  const px = (x: number) => opts.width / 2 + (x - centre.x * unit) * k;
  const py = (y: number) => opts.height / 2 - (y - centre.y * unit) * k;
  const stroke = opts.stroke ?? INK, sw = opts.strokeWidth ?? 1.6;
  const seg = (cls: string, s: Segment2) => ln(cls, px(s.a[0]), py(s.a[1]), px(s.b[0]), py(s.b[1]));
  const hidden = opts.showHidden === false ? '' : `<g class="edges-hidden" fill="none" stroke="${stroke}" stroke-opacity="0.45" stroke-width="${svgNumber(sw * 0.6)}" stroke-dasharray="5 4">${edges.hidden.map((s) => seg('edge hidden', s)).join('')}</g>`;
  return `${hidden}<g class="edges-visible" fill="none" stroke="${stroke}" stroke-width="${svgNumber(sw)}" stroke-linecap="round">${edges.visible.map((s) => seg('edge visible', s)).join('')}</g>`;
}
