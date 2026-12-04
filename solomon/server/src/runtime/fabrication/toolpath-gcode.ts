// 2.5D CAM toolpaths + G-code for the fabrication spine — pure TypeScript, deterministic.
//
//   planPocketToolpath  — pocket (zigzag scanline or validated concentric offset rings) and
//                         inside/outside profile for simple polygons (+ islands for zigzag),
//                         with multiple step-downs to full depth.
//   emitMillingGcode    — G21/G90, safe-Z retracts, plunge at feedZ, cut at feedXY; optional
//                         tolerance-bounded arc fitting (G2/G3).
//   fitArcs             — polyline → lines + circular arcs whose sampled two-sided deviation
//                         from the source polyline is ≤ the tolerance (never an unbounded fit).
//   parseGcode          — a small modal G-code interpreter (G0/G1/G2/G3/G17/G20/G21/G90/G91/G92 …)
//                         that round-trips our own output into moves + EXACT bounds (arc extremes
//                         included) so the plan can be VERIFIED (inside stock, full depth reached,
//                         no rapids below safe Z; for printers: on the bed, layer-monotonic, E total).
//   sliceStlLayers      — planar layer slicer (triangle ∩ plane → segments → closed loops).
//   planFdmPrint        — FDM print plan from the slice: N inset perimeters (holes handled by
//                         even-odd nesting), rectilinear or grid sparse infill at a density, solid
//                         top/bottom layers found per scanline against the layers above/below,
//                         overhang detection (layer-to-layer, angle threshold) → simple vertical
//                         supports, and extrusion E-values from filament/nozzle/line/layer geometry.
//   emitPrinterGcode    — FDM G-code from that plan (or the legacy perimeter-only program).
//
// HONEST SCOPE: the zigzag clearing keeps the tool centre ≥ r from every wall by exact
// line-vs-capsule interval subtraction; the offset strategy uses miter offsets that are
// validated ring-by-ring (a ring that would self-intersect or violate clearance stops the
// strategy rather than being emitted). Coverage is MEASURED on a sample grid and reported —
// sharp inside corners a round tool cannot reach show up as <100% coverage, not hidden.
// FDM: perimeters are validated miter offsets (a perimeter that cannot fit a thin wall is DROPPED
// and counted, never faked); overhangs are detected on a sample grid (area is a sampled estimate,
// reported with its grid spacing); supports are plain vertical columns — no interface layers, no
// Z/XY contact-distance tuning beyond a fixed XY gap, no tree supports, no bridging detection,
// no tool-compensation codes. Output is a SIMULATION/PLAN artifact only; nothing here talks to a machine.

import { parseStlTriangles } from '../fabrication-stl-topology.js';
import { sha256Hex } from './seeded-rng.js';

export type Point2 = [number, number];
export type Point3 = [number, number, number];

export const MAX_POLYGON_VERTICES = 4096;
export const MAX_GCODE_LINES = 400_000;

// ── 2D geometry helpers ─────────────────────────────────────────────────────────

export function polygonSignedArea(poly: Point2[]): number {
  let sum = 0;
  for (let i = 0; i < poly.length; i += 1) {
    const [x1, y1] = poly[i];
    const [x2, y2] = poly[(i + 1) % poly.length];
    sum += x1 * y2 - x2 * y1;
  }
  return sum / 2;
}

function pointSegmentDistance2(p: Point2, a: Point2, b: Point2): number {
  const abx = b[0] - a[0], aby = b[1] - a[1];
  const len2 = abx * abx + aby * aby;
  const t = len2 > 0 ? Math.min(1, Math.max(0, ((p[0] - a[0]) * abx + (p[1] - a[1]) * aby) / len2)) : 0;
  return Math.hypot(p[0] - (a[0] + abx * t), p[1] - (a[1] + aby * t));
}

function pointInPolygon(p: Point2, poly: Point2[]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i, i += 1) {
    const [xi, yi] = poly[i];
    const [xj, yj] = poly[j];
    if ((yi > p[1]) !== (yj > p[1]) && p[0] < ((xj - xi) * (p[1] - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

function segmentsIntersect(a: Point2, b: Point2, c: Point2, d: Point2): boolean {
  const orient = (p: Point2, q: Point2, r: Point2) => (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]);
  const o1 = orient(a, b, c), o2 = orient(a, b, d), o3 = orient(c, d, a), o4 = orient(c, d, b);
  return ((o1 > 1e-12 && o2 < -1e-12) || (o1 < -1e-12 && o2 > 1e-12)) && ((o3 > 1e-12 && o4 < -1e-12) || (o3 < -1e-12 && o4 > 1e-12));
}

export function polygonIsSimple(poly: Point2[]): boolean {
  const n = poly.length;
  if (n < 3) return false;
  for (let i = 0; i < n; i += 1) {
    for (let j = i + 1; j < n; j += 1) {
      if (Math.abs(i - j) <= 1 || (i === 0 && j === n - 1)) continue;
      if (segmentsIntersect(poly[i], poly[(i + 1) % n], poly[j], poly[(j + 1) % n])) return false;
    }
  }
  return true;
}

interface Region { boundary: Point2[]; holes: Point2[][] }

function regionEdges(region: Region): Array<[Point2, Point2]> {
  const edges: Array<[Point2, Point2]> = [];
  for (const loop of [region.boundary, ...region.holes]) {
    for (let i = 0; i < loop.length; i += 1) edges.push([loop[i], loop[(i + 1) % loop.length]]);
  }
  return edges;
}

function insideRegion(p: Point2, region: Region): boolean {
  return pointInPolygon(p, region.boundary) && !region.holes.some((hole) => pointInPolygon(p, hole));
}

function distanceToWalls(p: Point2, edges: Array<[Point2, Point2]>): number {
  let best = Infinity;
  for (const [a, b] of edges) best = Math.min(best, pointSegmentDistance2(p, a, b));
  return best;
}

/** Interval of x on the horizontal line y where dist((x,y), segment ab) < r (capsule ∩ line; convex → one interval). */
function capsuleLineInterval(a: Point2, b: Point2, r: number, y: number): [number, number] | null {
  let lo = Infinity;
  let hi = -Infinity;
  for (const c of [a, b]) {
    const dy = y - c[1];
    if (Math.abs(dy) < r) {
      const half = Math.sqrt(r * r - dy * dy);
      lo = Math.min(lo, c[0] - half); hi = Math.max(hi, c[0] + half);
    }
  }
  // Oriented strip {p : 0 ≤ (p−a)·u ≤ L, |(p−a)·n| < r} ∩ line, via Liang–Barsky on x.
  const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
  if (len > 0) {
    const u: Point2 = [(b[0] - a[0]) / len, (b[1] - a[1]) / len];
    const nrm: Point2 = [-u[1], u[0]];
    let t0 = -Infinity;
    let t1 = Infinity;
    const clip = (coef: number, offset: number, min: number, max: number): boolean => {
      // min ≤ coef·x + offset ≤ max
      if (Math.abs(coef) < 1e-15) return offset >= min && offset <= max;
      let x0 = (min - offset) / coef;
      let x1 = (max - offset) / coef;
      if (x0 > x1) [x0, x1] = [x1, x0];
      t0 = Math.max(t0, x0); t1 = Math.min(t1, x1);
      return t0 <= t1;
    };
    const dy = y - a[1];
    if (clip(u[0], dy * u[1] - a[0] * u[0], 0, len) && clip(nrm[0], dy * nrm[1] - a[0] * nrm[0], -r, r) && t0 <= t1) {
      lo = Math.min(lo, t0); hi = Math.max(hi, t1);
    }
  }
  return lo < hi ? [lo, hi] : null;
}

/** Sorted, disjoint interval intersection. */
function intersectIntervals(a: Array<[number, number]>, b: Array<[number, number]>): Array<[number, number]> {
  const out: Array<[number, number]> = [];
  let i = 0;
  let j = 0;
  while (i < a.length && j < b.length) {
    const lo = Math.max(a[i][0], b[j][0]);
    const hi = Math.min(a[i][1], b[j][1]);
    if (hi > lo) out.push([lo, hi]);
    if (a[i][1] < b[j][1]) i += 1; else j += 1;
  }
  return out;
}

/** Even-odd spans of a set of closed loops (given as edges) on the horizontal line y. */
function crossingSpans(edges: Array<[Point2, Point2]>, y: number): Array<[number, number]> {
  const xs: number[] = [];
  for (const [a, b] of edges) {
    const [y1, y2] = [a[1], b[1]];
    if ((y1 <= y && y < y2) || (y2 <= y && y < y1)) xs.push(a[0] + ((y - y1) * (b[0] - a[0])) / (y2 - y1));
  }
  xs.sort((m, n2) => m - n2);
  const spans: Array<[number, number]> = [];
  for (let i = 0; i + 1 < xs.length; i += 2) if (xs[i + 1] > xs[i]) spans.push([xs[i], xs[i + 1]]);
  return spans;
}

function subtractIntervals(base: Array<[number, number]>, remove: Array<[number, number]>): Array<[number, number]> {
  let current = base;
  for (const [rl, rh] of remove) {
    const next: Array<[number, number]> = [];
    for (const [l, h] of current) {
      if (rh <= l || rl >= h) { next.push([l, h]); continue; }
      if (rl > l) next.push([l, rl]);
      if (rh < h) next.push([rh, h]);
    }
    current = next;
  }
  return current;
}

/** x-intervals where the tool CENTRE may sit on row y: inside the region and ≥ r from every wall. */
function allowedRowIntervals(region: Region, edges: Array<[Point2, Point2]>, r: number, y: number): Array<[number, number]> {
  return allowedRowIntervalsWhere((p) => insideRegion(p, region), edges, r, y);
}

/** Same as allowedRowIntervals, with the material test supplied (the FDM slicer uses even-odd loops). */
function allowedRowIntervalsWhere(inside: (p: Point2) => boolean, edges: Array<[Point2, Point2]>, r: number, y: number): Array<[number, number]> {
  const insideSpans = crossingSpans(edges, y);
  const forbidden: Array<[number, number]> = [];
  const effective = r * (1 - 1e-9);
  for (const [a, b] of edges) {
    const interval = capsuleLineInterval(a, b, effective, y);
    if (interval) forbidden.push(interval);
  }
  // Degenerate (zero-length) intervals are dropped: a single tangent point is not a cut.
  return subtractIntervals(insideSpans, forbidden).filter(([l, h]) => h - l > 1e-9 && inside([(l + h) / 2, y]));
}

/** Miter offset of a simple polygon; positive distance = inward for CCW input. */
function offsetPolygon(poly: Point2[], distance: number): Point2[] {
  const ccw = polygonSignedArea(poly) > 0;
  const sign = ccw ? 1 : -1;
  const n = poly.length;
  const out: Point2[] = [];
  for (let i = 0; i < n; i += 1) {
    const prev = poly[(i - 1 + n) % n];
    const cur = poly[i];
    const next = poly[(i + 1) % n];
    const e1 = [cur[0] - prev[0], cur[1] - prev[1]];
    const e2 = [next[0] - cur[0], next[1] - cur[1]];
    const l1 = Math.hypot(e1[0], e1[1]) || 1;
    const l2 = Math.hypot(e2[0], e2[1]) || 1;
    // Inward normals (left of the edge direction for CCW).
    const n1: Point2 = [(-e1[1] / l1) * sign, (e1[0] / l1) * sign];
    const n2: Point2 = [(-e2[1] / l2) * sign, (e2[0] / l2) * sign];
    const bis: Point2 = [n1[0] + n2[0], n1[1] + n2[1]];
    const bl = Math.hypot(bis[0], bis[1]);
    if (bl < 1e-12) { out.push([cur[0] + n1[0] * distance, cur[1] + n1[1] * distance]); continue; }
    const cosHalf = (bis[0] * n1[0] + bis[1] * n1[1]) / bl;
    const miter = distance / Math.max(cosHalf, 0.2); // miter limit: never extend beyond 5×distance
    out.push([cur[0] + (bis[0] / bl) * miter, cur[1] + (bis[1] / bl) * miter]);
  }
  return out;
}

/** A ring is emitted only if it is simple, keeps orientation, and every vertex/edge-midpoint clears the walls. */
function ringIsValid(ring: Point2[], original: Point2[], region: Region, edges: Array<[Point2, Point2]>, clearance: number, inward: boolean): boolean {
  if (ring.length < 3 || !polygonIsSimple(ring)) return false;
  if (Math.sign(polygonSignedArea(ring)) !== Math.sign(polygonSignedArea(original))) return false;
  if (inward && Math.abs(polygonSignedArea(ring)) >= Math.abs(polygonSignedArea(original))) return false;
  for (let i = 0; i < ring.length; i += 1) {
    const a = ring[i];
    const b = ring[(i + 1) % ring.length];
    for (const p of [a, [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2] as Point2]) {
      if (inward && !insideRegion(p, region)) return false;
      if (!inward && insideRegion(p, region)) return false;
      if (distanceToWalls(p, edges) < clearance * (1 - 1e-6) - 1e-9) return false;
    }
  }
  return true;
}

// ── Pocket / profile planning ────────────────────────────────────────────────────

export interface PocketSpec {
  /** Closed polygon (do not repeat the first vertex). Units: mm. */
  boundary: Point2[];
  /** Islands left standing (zigzag pocket only). */
  holes?: Point2[][];
  operation?: 'pocket' | 'profile-inside' | 'profile-outside';
  strategy?: 'zigzag' | 'offset';
  toolDiameter: number;
  /** Fraction of tool diameter between adjacent passes (0.05–0.95). Default 0.4. */
  stepover?: number;
  /** Total cut depth below stockTopZ (positive number). */
  depth: number;
  stepDown: number;
  safeZ: number;
  stockTopZ?: number;
  feedXY: number;
  feedZ: number;
  spindleRpm?: number;
}

export interface ToolpathPlan {
  ok: boolean;
  state: 'PLANNED' | 'INVALID_SPECIFICATION' | 'NO_CLEARABLE_AREA';
  reason?: string;
  operation: 'pocket' | 'profile-inside' | 'profile-outside';
  strategyRequested: 'zigzag' | 'offset';
  strategyUsed: 'zigzag' | 'offset' | 'profile' | 'none';
  toolRadius: number;
  levels: number[];
  /** XY polylines cut at every level (closed rings repeat their first point at the end). */
  passes: Point2[][];
  safeZ: number;
  stockTopZ: number;
  feedXY: number;
  feedZ: number;
  spindleRpm: number;
  /** Measured fraction of pocket-area sample points the tool actually sweeps (pocket only). */
  coverage: number | null;
  warnings: string[];
}

function validPoint(p: unknown): p is Point2 {
  return Array.isArray(p) && p.length === 2 && Number.isFinite(p[0]) && Number.isFinite(p[1]);
}

export function planPocketToolpath(spec: PocketSpec): ToolpathPlan {
  const operation = spec.operation ?? 'pocket';
  const strategyRequested = spec.strategy ?? 'zigzag';
  const r = Number(spec.toolDiameter) / 2;
  const stockTopZ = Number(spec.stockTopZ ?? 0);
  const base = {
    operation, strategyRequested, toolRadius: r, safeZ: Number(spec.safeZ), stockTopZ,
    feedXY: Number(spec.feedXY), feedZ: Number(spec.feedZ), spindleRpm: Number(spec.spindleRpm ?? 12000),
  };
  const reject = (reason: string): ToolpathPlan => ({
    ...base, ok: false, state: 'INVALID_SPECIFICATION', reason, strategyUsed: 'none', levels: [], passes: [], coverage: null, warnings: [],
  });
  const holes = spec.holes ?? [];
  if (!Array.isArray(spec.boundary) || spec.boundary.length < 3 || spec.boundary.length > MAX_POLYGON_VERTICES || !spec.boundary.every(validPoint)) return reject('BOUNDARY_INVALID');
  if (!holes.every((hole) => Array.isArray(hole) && hole.length >= 3 && hole.length <= MAX_POLYGON_VERTICES && hole.every(validPoint))) return reject('HOLE_INVALID');
  if (!polygonIsSimple(spec.boundary)) return reject('BOUNDARY_SELF_INTERSECTS');
  if (!(r > 0) || !(spec.depth > 0) || !(spec.stepDown > 0) || !(spec.feedXY > 0) || !(spec.feedZ > 0)) return reject('TOOL_DEPTH_OR_FEED_INVALID');
  if (!Number.isFinite(spec.safeZ) || spec.safeZ <= stockTopZ) return reject('SAFE_Z_MUST_BE_ABOVE_STOCK_TOP');
  if (spec.depth / spec.stepDown > 1000) return reject('TOO_MANY_STEP_DOWNS');
  const stepover = Math.min(0.95, Math.max(0.05, spec.stepover ?? 0.4));
  const pitch = stepover * 2 * r;

  // Step-down levels: stockTop − k·stepDown, the last exactly at full depth.
  const levels: number[] = [];
  for (let k = 1; ; k += 1) {
    const cut = Math.min(k * spec.stepDown, spec.depth);
    levels.push(Number((stockTopZ - cut).toFixed(9)));
    if (cut >= spec.depth - 1e-12) break;
  }

  const region: Region = { boundary: spec.boundary, holes };
  const edges = regionEdges(region);
  const warnings: string[] = [];
  let passes: Point2[][] = [];
  let strategyUsed: ToolpathPlan['strategyUsed'] = 'none';
  const close = (ring: Point2[]): Point2[] => [...ring, ring[0]];

  if (operation === 'profile-inside' || operation === 'profile-outside') {
    if (holes.length > 0) warnings.push('HOLES_IGNORED_FOR_PROFILE');
    const inward = operation === 'profile-inside';
    const outer: Region = { boundary: spec.boundary, holes: [] };
    const ring = offsetPolygon(spec.boundary, inward ? r : -r);
    if (!ringIsValid(ring, spec.boundary, outer, regionEdges(outer), r, inward)) {
      return { ...base, ok: false, state: 'NO_CLEARABLE_AREA', reason: 'PROFILE_OFFSET_INVALID_FOR_THIS_TOOL', strategyUsed: 'none', levels, passes: [], coverage: null, warnings };
    }
    passes = [close(ring)];
    strategyUsed = 'profile';
  } else {
    let useOffset = strategyRequested === 'offset';
    if (useOffset && holes.length > 0) { warnings.push('OFFSET_STRATEGY_UNSUPPORTED_WITH_ISLANDS_FELL_BACK_TO_ZIGZAG'); useOffset = false; }
    if (useOffset) {
      for (let k = 0; k < 2000; k += 1) {
        const ring = offsetPolygon(spec.boundary, r + k * pitch);
        if (!ringIsValid(ring, spec.boundary, region, edges, r + k * pitch, true)) break;
        passes.push(close(ring));
      }
      if (passes.length > 0) strategyUsed = 'offset';
      else { warnings.push('NO_VALID_OFFSET_RING_FELL_BACK_TO_ZIGZAG'); useOffset = false; }
    }
    if (!useOffset) {
      const ys = spec.boundary.map((p) => p[1]);
      const yMin = Math.min(...ys) + r;
      const yMax = Math.max(...ys) - r;
      if (yMax >= yMin) {
        const rows = Math.max(1, Math.ceil((yMax - yMin) / pitch - 1e-9)) + 1;
        const linkValid = (a: Point2, b: Point2): boolean => {
          const steps = Math.max(2, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / (r / 4)));
          for (let s = 0; s <= steps; s += 1) {
            const p: Point2 = [a[0] + ((b[0] - a[0]) * s) / steps, a[1] + ((b[1] - a[1]) * s) / steps];
            if (!insideRegion(p, region) && distanceToWalls(p, edges) > 1e-9) return false;
            if (distanceToWalls(p, edges) < r * (1 - 1e-6) - 1e-9) return false;
          }
          return true;
        };
        let current: Point2[] | null = null;
        let previousCount = 0;
        for (let row = 0; row < rows; row += 1) {
          const y = rows === 1 ? (yMin + yMax) / 2 : yMin + ((yMax - yMin) * row) / (rows - 1);
          const intervals = allowedRowIntervals(region, edges, r, y);
          const forward = row % 2 === 0;
          if (intervals.length === 1 && previousCount === 1 && current) {
            const [l, h] = intervals[0];
            const entry: Point2 = forward ? [l, y] : [h, y];
            const exit: Point2 = forward ? [h, y] : [l, y];
            if (linkValid(current[current.length - 1], entry)) {
              current.push(entry, exit);
              previousCount = 1;
              continue;
            }
          }
          if (current) passes.push(current);
          current = null;
          if (intervals.length === 1) {
            const [l, h] = intervals[0];
            current = forward ? [[l, y], [h, y]] : [[h, y], [l, y]];
          } else {
            for (const [l, h] of intervals) passes.push(forward ? [[l, y], [h, y]] : [[h, y], [l, y]]);
          }
          previousCount = intervals.length;
        }
        if (current) passes.push(current);
      }
      strategyUsed = passes.length > 0 ? 'zigzag' : 'none';
    }
    if (passes.length === 0) {
      return { ...base, ok: false, state: 'NO_CLEARABLE_AREA', reason: 'TOOL_TOO_LARGE_FOR_POCKET', strategyUsed: 'none', levels, passes: [], coverage: null, warnings };
    }
  }

  // Measured coverage: fraction of region sample points within r of the cut path (pocket only).
  let coverage: number | null = null;
  if (operation === 'pocket') {
    const xs = spec.boundary.map((p) => p[0]);
    const ys = spec.boundary.map((p) => p[1]);
    const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
    const grid = 48;
    let inside = 0;
    let covered = 0;
    const segs: Array<[Point2, Point2]> = [];
    for (const pass of passes) for (let i = 1; i < pass.length; i += 1) segs.push([pass[i - 1], pass[i]]);
    for (let gx = 0; gx < grid; gx += 1) {
      for (let gy = 0; gy < grid; gy += 1) {
        const p: Point2 = [x0 + ((gx + 0.5) * (x1 - x0)) / grid, y0 + ((gy + 0.5) * (y1 - y0)) / grid];
        if (!insideRegion(p, region)) continue;
        inside += 1;
        if (segs.some(([a, b]) => pointSegmentDistance2(p, a, b) <= r * (1 + 1e-6))) covered += 1;
      }
    }
    coverage = inside > 0 ? covered / inside : 0;
    if (coverage < 0.999) warnings.push(`MEASURED_COVERAGE_${(coverage * 100).toFixed(1)}PCT_ROUND_TOOL_CANNOT_REACH_EVERY_CORNER`);
  }

  return { ...base, ok: true, state: 'PLANNED', strategyUsed, levels, passes, coverage, warnings };
}

// ── G-code emission ──────────────────────────────────────────────────────────────

function n(value: number): string {
  const fixed = value.toFixed(4);
  return fixed === '-0.0000' ? '0.0000' : fixed;
}

export interface GcodeProgram {
  text: string;
  lines: string[];
  sha256: string;
}

function program(lines: string[]): GcodeProgram {
  if (lines.length > MAX_GCODE_LINES) throw new Error(`GCODE_TOO_LARGE_MAX_${MAX_GCODE_LINES}_LINES`);
  const text = `${lines.join('\n')}\n`;
  return { text, lines, sha256: sha256Hex(text) };
}

// ── Arc fitting (G2/G3) ──────────────────────────────────────────────────────────

export type PathSegment =
  | { kind: 'line'; to: Point2 }
  | { kind: 'arc'; to: Point2; center: Point2; radius: number; clockwise: boolean; /** signed sweep, rad (CCW > 0) */ sweep: number };

export interface ArcFitResult {
  start: Point2;
  segments: PathSegment[];
  arcs: number;
  lines: number;
  /** Source polyline segments replaced by arcs. */
  pointsAbsorbed: number;
  /** Largest SAMPLED two-sided deviation between any fitted arc and the source polyline it replaced. */
  maxDeviation: number;
  tolerance: number;
}

export interface ArcFitOptions {
  /** Minimum source points an arc must absorb (default 4 = three chords). */
  minPoints?: number;
  /** Arcs flatter than this radius are left as lines (default 1000 mm). */
  maxRadius?: number;
  /** Arcs tighter than this radius are left as lines (default 0.05 mm). */
  minRadius?: number;
}

function circleThrough(a: Point2, b: Point2, c: Point2): { center: Point2; radius: number } | null {
  const d = 2 * (a[0] * (b[1] - c[1]) + b[0] * (c[1] - a[1]) + c[0] * (a[1] - b[1]));
  const scale = Math.max(Math.hypot(b[0] - a[0], b[1] - a[1]), Math.hypot(c[0] - a[0], c[1] - a[1]), 1e-12);
  if (Math.abs(d) < 1e-12 * scale * scale) return null;
  const a2 = a[0] * a[0] + a[1] * a[1];
  const b2 = b[0] * b[0] + b[1] * b[1];
  const c2 = c[0] * c[0] + c[1] * c[1];
  const center: Point2 = [
    (a2 * (b[1] - c[1]) + b2 * (c[1] - a[1]) + c2 * (a[1] - b[1])) / d,
    (a2 * (c[0] - b[0]) + b2 * (a[0] - c[0]) + c2 * (b[0] - a[0])) / d,
  ];
  return { center, radius: Math.hypot(a[0] - center[0], a[1] - center[1]) };
}

/** Signed angular step from angle a0 to a1 in (-π, π]. */
function angleStep(a0: number, a1: number): number {
  let d = a1 - a0;
  while (d <= -Math.PI) d += 2 * Math.PI;
  while (d > Math.PI) d -= 2 * Math.PI;
  return d;
}

function pointOnArc(center: Point2, radius: number, angle: number): Point2 {
  return [center[0] + radius * Math.cos(angle), center[1] + radius * Math.sin(angle)];
}

/**
 * Try to replace points[i..j] with ONE arc. Returns null unless: the points turn monotonically in
 * one direction about the circle through (i, mid, j), the total sweep is < 2π, and the SAMPLED
 * two-sided deviation (source vertices + chord midpoints → circle; arc samples → source chords)
 * is ≤ tolerance.
 */
function tryArc(points: Point2[], i: number, j: number, tolerance: number, minRadius: number, maxRadius: number):
  { center: Point2; radius: number; sweep: number; deviation: number } | null {
  const circle = circleThrough(points[i], points[Math.floor((i + j) / 2)], points[j]);
  if (!circle || circle.radius > maxRadius || circle.radius < minRadius) return null;
  const { center, radius } = circle;
  const angles = [];
  for (let k = i; k <= j; k += 1) angles.push(Math.atan2(points[k][1] - center[1], points[k][0] - center[0]));
  let sweep = 0;
  let direction = 0;
  const steps: number[] = [];
  for (let k = 1; k < angles.length; k += 1) {
    const step = angleStep(angles[k - 1], angles[k]);
    if (Math.abs(step) < 1e-12) return null;
    const sign = Math.sign(step);
    if (direction === 0) direction = sign; else if (sign !== direction) return null;
    steps.push(step);
    sweep += step;
  }
  if (Math.abs(sweep) >= 2 * Math.PI - 1e-6) return null;
  let deviation = 0;
  for (let k = i; k <= j; k += 1) deviation = Math.max(deviation, Math.abs(Math.hypot(points[k][0] - center[0], points[k][1] - center[1]) - radius));
  let angle = angles[0];
  for (let k = i; k < j; k += 1) {
    const a = points[k];
    const b = points[k + 1];
    const mid: Point2 = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
    deviation = Math.max(deviation, Math.abs(Math.hypot(mid[0] - center[0], mid[1] - center[1]) - radius));
    const step = steps[k - i];
    for (const f of [0.25, 0.5, 0.75]) deviation = Math.max(deviation, pointSegmentDistance2(pointOnArc(center, radius, angle + step * f), a, b));
    angle += step;
    if (deviation > tolerance) return null;
  }
  return deviation <= tolerance ? { center, radius, sweep, deviation } : null;
}

/**
 * Greedy, deterministic arc fitting of an open polyline (a closed ring repeats its first point).
 * Every emitted arc is certified within `tolerance` of the polyline it replaces (sampled two-sided
 * deviation); anything that does not fit stays a straight line. tolerance ≤ 0 returns all lines.
 */
export function fitArcs(points: Point2[], tolerance: number, options: ArcFitOptions = {}): ArcFitResult {
  const minPoints = Math.max(3, Math.floor(options.minPoints ?? 4));
  const maxRadius = options.maxRadius ?? 1000;
  const minRadius = options.minRadius ?? 0.05;
  const segments: PathSegment[] = [];
  let arcs = 0;
  let pointsAbsorbed = 0;
  let maxDeviation = 0;
  if (points.length === 0) return { start: [0, 0], segments, arcs: 0, lines: 0, pointsAbsorbed: 0, maxDeviation: 0, tolerance };
  let i = 0;
  while (i < points.length - 1) {
    let best: { j: number; fit: NonNullable<ReturnType<typeof tryArc>> } | null = null;
    if (tolerance > 0) {
      for (let j = i + minPoints - 1; j < points.length; j += 1) {
        const fit = tryArc(points, i, j, tolerance, minRadius, maxRadius);
        if (!fit) break;
        best = { j, fit };
      }
    }
    if (best) {
      const { center, radius, sweep, deviation } = best.fit;
      segments.push({ kind: 'arc', to: points[best.j], center, radius, clockwise: sweep < 0, sweep });
      arcs += 1;
      pointsAbsorbed += best.j - i;
      maxDeviation = Math.max(maxDeviation, deviation);
      i = best.j;
    } else {
      segments.push({ kind: 'line', to: points[i + 1] });
      i += 1;
    }
  }
  return { start: points[0], segments, arcs, lines: segments.length - arcs, pointsAbsorbed, maxDeviation, tolerance };
}

function segmentLength(from: Point2, segment: PathSegment): number {
  return segment.kind === 'arc' ? Math.abs(segment.sweep) * segment.radius : Math.hypot(segment.to[0] - from[0], segment.to[1] - from[1]);
}

/** One G1/G2/G3 word string for a segment (I/J are incremental from the segment start — G91.1 default). */
function segmentWords(from: Point2, segment: PathSegment): string {
  if (segment.kind === 'line') return `G1 X${n(segment.to[0])} Y${n(segment.to[1])}`;
  return `${segment.clockwise ? 'G2' : 'G3'} X${n(segment.to[0])} Y${n(segment.to[1])} I${n(segment.center[0] - from[0])} J${n(segment.center[1] - from[1])}`;
}

export interface MillingEmitOptions {
  /**
   * Fit G2/G3 arcs within this tolerance (mm). 0 / omitted = straight G1 moves only. Must not exceed
   * maxMillingArcTolerance(toolRadius) — a larger value is REFUSED (GCODE_EMIT_REFUSED), never clamped.
   */
  arcTolerance?: number;
}

/** Coordinate resolution of emitted G-code (4 decimals) — the only rounding allowance the verifiers grant. */
export const GCODE_COORDINATE_RESOLUTION_MM = 1e-4;
/** Absolute cap on any arc-fit tolerance (mm): milling (also ≤ 10 % of the tool radius) and FDM (also ≤ 10 % of the line width). */
export const MAX_ARC_FIT_TOLERANCE_MM = 0.05;

/**
 * The largest arc-fit tolerance a milling tool of radius r may use: min(0.05 mm, 10 % of r). A fitted arc
 * may sit up to its tolerance off the validated polyline, i.e. that far INTO the ≥ r wall clearance the
 * planner proved — so the tolerance is a wall-gouge budget and is bounded like one.
 */
export function maxMillingArcTolerance(toolRadius: number): number {
  return Math.max(0, Math.min(MAX_ARC_FIT_TOLERANCE_MM, 0.1 * toolRadius));
}

/**
 * Milling G-code. With arcTolerance > 0 each validated polyline pass is arc-fitted; an arc may sit up to
 * arcFit.maxDeviation (≤ arcTolerance ≤ maxMillingArcTolerance(r)) off the validated polyline in either
 * direction, so the wall clearance the planner proved (≥ r) becomes ≥ r − arcFit.maxDeviation — reported,
 * never hidden, and independently re-checked against the walls by verifyMillingGcode(…, { wall }).
 */
export function emitMillingGcode(plan: ToolpathPlan, jobName = 'solomon-pocket', options: MillingEmitOptions = {}): GcodeProgram & { arcFit: { arcs: number; lines: number; maxDeviation: number; tolerance: number } } {
  if (!plan.ok) throw new Error(`GCODE_EMIT_REFUSED: plan not ok (${plan.reason ?? plan.state})`);
  const arcTolerance = Math.max(0, Number(options.arcTolerance ?? 0) || 0);
  const arcToleranceLimit = maxMillingArcTolerance(plan.toolRadius);
  if (arcTolerance > arcToleranceLimit * (1 + 1e-9)) {
    throw new Error(`GCODE_EMIT_REFUSED: ARC_TOLERANCE_EXCEEDS_LIMIT (${arcTolerance} mm > ${arcToleranceLimit} mm = min(${MAX_ARC_FIT_TOLERANCE_MM} mm, 10% of the ${plan.toolRadius} mm tool radius); an arc may gouge the wall by up to its tolerance)`);
  }
  const lines: string[] = [
    `; ${jobName.replace(/[\r\n]/g, ' ')} — Solomon toolpath-gcode (SIMULATION/PLAN artifact; never sent to a machine)`,
    `; operation=${plan.operation} strategy=${plan.strategyUsed} tool_d=${n(plan.toolRadius * 2)} levels=${plan.levels.length}${arcTolerance > 0 ? ` arc_tolerance=${n(arcTolerance)}` : ''}`,
    'G21 ; millimetres',
    'G90 ; absolute positioning',
    'G17 ; XY plane',
    `G0 Z${n(plan.safeZ)}`,
    `M3 S${Math.round(plan.spindleRpm)}`,
  ];
  // Fit once per pass (the XY path is identical at every level).
  const fitted = plan.passes.map((pass) => fitArcs(pass, arcTolerance));
  let arcs = 0;
  let straight = 0;
  let maxDeviation = 0;
  for (const z of plan.levels) {
    lines.push(`; level Z${n(z)}`);
    plan.passes.forEach((pass, index) => {
      if (pass.length === 0) return;
      const fit = fitted[index];
      lines.push(`G0 X${n(pass[0][0])} Y${n(pass[0][1])}`);
      lines.push(`G1 Z${n(z)} F${n(plan.feedZ)}`);
      let from = pass[0];
      for (const segment of fit.segments) {
        lines.push(`${segmentWords(from, segment)} F${n(plan.feedXY)}`);
        from = segment.to;
      }
      lines.push(`G0 Z${n(plan.safeZ)}`);
    });
  }
  for (const fit of fitted) { arcs += fit.arcs; straight += fit.lines; maxDeviation = Math.max(maxDeviation, fit.maxDeviation); }
  lines.push('M5', `G0 Z${n(plan.safeZ)}`, 'M30');
  return { ...program(lines), arcFit: { arcs, lines: straight, maxDeviation, tolerance: arcTolerance } };
}

// ── G-code parsing (round-trip verification) ─────────────────────────────────────

export interface GcodeArc {
  center: Point2;
  radius: number;
  clockwise: boolean;
  /** Signed sweep in radians (CCW > 0, CW < 0). A full circle is ±2π. */
  sweep: number;
}

export interface GcodeMove {
  line: number;
  type: 'rapid' | 'feed';
  from: Point3;
  to: Point3;
  feed: number | null;
  extrude: number | null;
  /** Present for G2/G3 (XY plane). */
  arc?: GcodeArc;
  /** Path length in mm (arc length for arcs, helical when Z also changes). */
  length: number;
}

export interface ParsedGcode {
  units: 'mm' | 'inch';
  moves: GcodeMove[];
  lineCount: number;
  errors: Array<{ line: number; text: string; reason: string }>;
  /** Exact bounds of every move, INCLUDING arc extremes (not just endpoints). */
  bounds: { min: Point3; max: Point3 } | null;
  feedBounds: { min: Point3; max: Point3 } | null;
  arcMoves: number;
}

const SUPPORTED_G = new Set([0, 1, 2, 3, 17, 18, 19, 20, 21, 28, 90, 91, 92]);
const SUPPORTED_M = new Set([2, 3, 4, 5, 30, 82, 83, 84, 104, 106, 107, 109, 140, 190]);
/** Max |r_end − r_start| accepted for an I/J arc (covers our 4-decimal output rounding). */
export const ARC_RADIUS_TOLERANCE_MM = 0.002;

function normalizeSweep(a0: number, a1: number, clockwise: boolean, full: boolean): number {
  if (full) return clockwise ? -2 * Math.PI : 2 * Math.PI;
  let d = a1 - a0;
  if (clockwise) { while (d >= 0) d -= 2 * Math.PI; while (d < -2 * Math.PI) d += 2 * Math.PI; }
  else { while (d <= 0) d += 2 * Math.PI; while (d > 2 * Math.PI) d -= 2 * Math.PI; }
  return d;
}

/** Exact axis-aligned extents of one move (arc extremes at 0/90/180/270° included). */
export function moveExtents(move: GcodeMove): { min: Point3; max: Point3 } {
  const min: Point3 = [Math.min(move.from[0], move.to[0]), Math.min(move.from[1], move.to[1]), Math.min(move.from[2], move.to[2])];
  const max: Point3 = [Math.max(move.from[0], move.to[0]), Math.max(move.from[1], move.to[1]), Math.max(move.from[2], move.to[2])];
  if (move.arc) {
    const { center, radius, sweep } = move.arc;
    const a0 = Math.atan2(move.from[1] - center[1], move.from[0] - center[0]);
    for (let k = -8; k <= 8; k += 1) {
      const theta = (k * Math.PI) / 2;
      const rel = sweep >= 0 ? theta - a0 : a0 - theta;
      if (rel > 1e-12 && rel < Math.abs(sweep) - 1e-12) {
        const p = pointOnArc(center, radius, theta);
        min[0] = Math.min(min[0], p[0]); max[0] = Math.max(max[0], p[0]);
        min[1] = Math.min(min[1], p[1]); max[1] = Math.max(max[1], p[1]);
      }
    }
  }
  return { min, max };
}

/** Points along a move (straight or arc/helix), endpoints included. For clearance sampling in proofs. */
export function sampleMove(move: GcodeMove, steps = 32): Point3[] {
  const out: Point3[] = [];
  const count = Math.max(1, Math.floor(steps));
  const a0 = move.arc ? Math.atan2(move.from[1] - move.arc.center[1], move.from[0] - move.arc.center[0]) : 0;
  for (let s = 0; s <= count; s += 1) {
    const f = s / count;
    const z = move.from[2] + (move.to[2] - move.from[2]) * f;
    if (move.arc) {
      const p = pointOnArc(move.arc.center, move.arc.radius, a0 + move.arc.sweep * f);
      out.push(s === count ? [...move.to] : [p[0], p[1], z]);
    } else {
      out.push([move.from[0] + (move.to[0] - move.from[0]) * f, move.from[1] + (move.to[1] - move.from[1]) * f, z]);
    }
  }
  return out;
}

export function parseGcode(text: string, start: Point3 = [0, 0, 0]): ParsedGcode {
  const moves: GcodeMove[] = [];
  const errors: ParsedGcode['errors'] = [];
  let units: 'mm' | 'inch' = 'mm';
  let absolute = true;
  let plane: 17 | 18 | 19 = 17;
  let motion: 0 | 1 | 2 | 3 | null = null;
  let feed: number | null = null;
  let pos: Point3 = [...start];
  let arcMoves = 0;
  const rawLines = String(text ?? '').split(/\r?\n/);
  if (rawLines.length > MAX_GCODE_LINES + 1) {
    return { units, moves, lineCount: rawLines.length, errors: [{ line: 0, text: '', reason: 'PROGRAM_TOO_LARGE' }], bounds: null, feedBounds: null, arcMoves: 0 };
  }
  rawLines.forEach((raw, index) => {
    const lineNo = index + 1;
    const code = raw.replace(/\(.*?\)/g, '').replace(/;.*$/, '').trim().toUpperCase();
    if (!code) return;
    const words = [...code.matchAll(/([A-Z])\s*([-+]?\d*\.?\d+(?:[eE][-+]?\d+)?)/g)].map((m) => ({ letter: m[1], value: Number(m[2]) }));
    if (words.length === 0) { errors.push({ line: lineNo, text: raw, reason: 'UNPARSEABLE_LINE' }); return; }
    const axes: Partial<Record<'X' | 'Y' | 'Z' | 'E' | 'I' | 'J' | 'K' | 'R', number>> = {};
    let isG92 = false;
    for (const { letter, value } of words) {
      if (letter === 'G') {
        if (!SUPPORTED_G.has(value)) { errors.push({ line: lineNo, text: raw, reason: `UNSUPPORTED_G${value}` }); continue; }
        if (value === 0 || value === 1 || value === 2 || value === 3) motion = value as 0 | 1 | 2 | 3;
        else if (value === 17 || value === 18 || value === 19) plane = value as 17 | 18 | 19;
        else if (value === 20) units = 'inch';
        else if (value === 21) units = 'mm';
        else if (value === 90) absolute = true;
        else if (value === 91) absolute = false;
        else if (value === 92) isG92 = true;
      } else if (letter === 'M') {
        if (!SUPPORTED_M.has(value)) errors.push({ line: lineNo, text: raw, reason: `UNSUPPORTED_M${value}` });
      } else if (letter === 'F') {
        feed = value;
      } else if (letter === 'X' || letter === 'Y' || letter === 'Z' || letter === 'E' || letter === 'I' || letter === 'J' || letter === 'K' || letter === 'R') {
        axes[letter] = value;
      } else if (letter !== 'S' && letter !== 'N' && letter !== 'T' && letter !== 'P') {
        errors.push({ line: lineNo, text: raw, reason: `UNSUPPORTED_WORD_${letter}` });
      }
    }
    if (isG92) return; // coordinate/extruder reset — no motion
    const hasXyz = axes.X !== undefined || axes.Y !== undefined || axes.Z !== undefined;
    if (!hasXyz && axes.E === undefined) return;
    if (motion === null) { errors.push({ line: lineNo, text: raw, reason: 'AXIS_WORD_WITHOUT_MOTION_MODE' }); return; }
    const scale = units === 'inch' ? 25.4 : 1;
    const target: Point3 = [...pos];
    (['X', 'Y', 'Z'] as const).forEach((axis, i) => {
      const value = axes[axis];
      if (value === undefined) return;
      target[i] = absolute ? value * scale : pos[i] + value * scale;
    });
    let arc: GcodeArc | undefined;
    if (motion === 2 || motion === 3) {
      if (plane !== 17) { errors.push({ line: lineNo, text: raw, reason: 'ARC_PLANE_UNSUPPORTED_ONLY_G17' }); return; }
      const clockwise = motion === 2;
      let center: Point2;
      if (axes.I !== undefined || axes.J !== undefined) {
        center = [pos[0] + (axes.I ?? 0) * scale, pos[1] + (axes.J ?? 0) * scale];
      } else if (axes.R !== undefined) {
        // R-form: centre on the perpendicular bisector; R > 0 = the shorter arc, R < 0 = the longer.
        const r = Math.abs(axes.R * scale);
        const dx = target[0] - pos[0];
        const dy = target[1] - pos[1];
        const chord = Math.hypot(dx, dy);
        if (!(chord > 0) || chord > 2 * r + ARC_RADIUS_TOLERANCE_MM) { errors.push({ line: lineNo, text: raw, reason: 'ARC_R_FORM_INVALID' }); return; }
        const h = Math.sqrt(Math.max(0, r * r - (chord / 2) ** 2));
        const side = (clockwise ? -1 : 1) * (axes.R > 0 ? 1 : -1);
        center = [pos[0] + dx / 2 - (side * h * dy) / chord, pos[1] + dy / 2 + (side * h * dx) / chord];
      } else {
        errors.push({ line: lineNo, text: raw, reason: 'ARC_WITHOUT_CENTER' });
        return;
      }
      const r0 = Math.hypot(pos[0] - center[0], pos[1] - center[1]);
      const r1 = Math.hypot(target[0] - center[0], target[1] - center[1]);
      if (!(r0 > 0) || Math.abs(r0 - r1) > ARC_RADIUS_TOLERANCE_MM) {
        errors.push({ line: lineNo, text: raw, reason: `ARC_RADIUS_MISMATCH_${Math.abs(r0 - r1).toExponential(2)}` });
        return;
      }
      const a0 = Math.atan2(pos[1] - center[1], pos[0] - center[0]);
      const a1 = Math.atan2(target[1] - center[1], target[0] - center[0]);
      const full = Math.hypot(target[0] - pos[0], target[1] - pos[1]) < 1e-9;
      arc = { center, radius: r0, clockwise, sweep: normalizeSweep(a0, a1, clockwise, full) };
      arcMoves += 1;
    }
    const planar = arc ? Math.abs(arc.sweep) * arc.radius : Math.hypot(target[0] - pos[0], target[1] - pos[1]);
    const length = Math.hypot(planar, target[2] - pos[2]);
    moves.push({ line: lineNo, type: motion === 0 ? 'rapid' : 'feed', from: pos, to: target, feed, extrude: axes.E ?? null, ...(arc ? { arc } : {}), length });
    pos = target;
  });
  const boundsOf = (list: GcodeMove[]) => {
    if (list.length === 0) return null;
    const min: Point3 = [Infinity, Infinity, Infinity];
    const max: Point3 = [-Infinity, -Infinity, -Infinity];
    for (const move of list) {
      const e = moveExtents(move);
      for (let a = 0; a < 3; a += 1) { min[a] = Math.min(min[a], e.min[a]); max[a] = Math.max(max[a], e.max[a]); }
    }
    return { min, max };
  };
  return { units, moves, lineCount: rawLines.length, errors, bounds: boundsOf(moves), feedBounds: boundsOf(moves.filter((m) => m.type === 'feed')), arcMoves };
}

export interface MillingVerification {
  passed: boolean;
  parseErrors: number;
  feedMovesWithinStock: boolean;
  reachedFullDepth: boolean;
  deepestZ: number | null;
  rapidsBelowSafeZ: number;
  feedBelowStockBottom: boolean;
  arcMoves: number;
  /** True when the part walls were supplied and every feed move was checked against them. */
  wallChecked: boolean;
  /** Smallest EXACT distance from any feed move's tool-centre path (lines and arcs) to a wall (null: not checked). */
  minWallClearance: number | null;
  /** r − tolerance: the least tool-centre clearance a feed move may have (null: not checked). */
  requiredWallClearance: number | null;
  /** Distinct XY feed moves that come closer to a wall than requiredWallClearance, or start on the wrong side of it. */
  wallViolations: number;
  issues: string[];
}

/** The part walls a milling program is verified against (the plan's own boundary/holes and tool). */
export interface MillingWallSpec {
  boundary: Point2[];
  holes?: Point2[][];
  /** pocket: tool centre inside boundary, outside holes. profile-inside: inside boundary. profile-outside: outside it. */
  operation?: 'pocket' | 'profile-inside' | 'profile-outside';
  toolRadius: number;
  /** Largest intrusion into the r clearance allowed (mm). Default maxMillingArcTolerance(r) + coordinate resolution. */
  tolerance?: number;
}

function normalizeAngle(angle: number): number {
  const turn = 2 * Math.PI;
  return ((angle % turn) + turn) % turn;
}

/** Is angle theta inside the swept range of an arc starting at a0 with signed sweep (|sweep| ≤ 2π)? */
function angleOnArc(theta: number, a0: number, sweep: number): boolean {
  if (Math.abs(sweep) >= 2 * Math.PI - 1e-12) return true;
  const rel = sweep >= 0 ? normalizeAngle(theta - a0) : normalizeAngle(a0 - theta);
  return rel <= Math.abs(sweep) + 1e-12 || rel >= 2 * Math.PI - 1e-12;
}

/** Exact 2D distance between segments ab and cd (0 when they cross or touch). */
function segmentSegmentDistance2D(a: Point2, b: Point2, c: Point2, d: Point2): number {
  if (segmentsIntersect(a, b, c, d)) return 0;
  return Math.min(pointSegmentDistance2(a, c, d), pointSegmentDistance2(b, c, d), pointSegmentDistance2(c, a, b), pointSegmentDistance2(d, a, b));
}

interface XyArc { center: Point2; radius: number; a0: number; sweep: number; from: Point2; to: Point2 }

function pointArcDistance(p: Point2, arc: XyArc): number {
  const dx = p[0] - arc.center[0];
  const dy = p[1] - arc.center[1];
  const rho = Math.hypot(dx, dy);
  const endpoints = Math.min(Math.hypot(p[0] - arc.from[0], p[1] - arc.from[1]), Math.hypot(p[0] - arc.to[0], p[1] - arc.to[1]));
  if (rho < 1e-15) return arc.radius;
  return angleOnArc(Math.atan2(dy, dx), arc.a0, arc.sweep) ? Math.min(Math.abs(rho - arc.radius), endpoints) : endpoints;
}

/**
 * Exact 2D distance between a circular arc and segment cd. The minimum is at an arc endpoint, a segment
 * endpoint, an intersection (0), or the interior critical points where the connecting vector is the
 * segment normal AND radial — the circle points centre ± R·n.
 */
function arcSegmentDistance(arc: XyArc, c: Point2, d: Point2): number {
  let best = Math.min(pointSegmentDistance2(arc.from, c, d), pointSegmentDistance2(arc.to, c, d), pointArcDistance(c, arc), pointArcDistance(d, arc));
  const ex = d[0] - c[0];
  const ey = d[1] - c[1];
  const len = Math.hypot(ex, ey);
  if (len < 1e-15) return best;
  // Line ∩ circle: |c + t·e − centre|² = R².
  const fx = c[0] - arc.center[0];
  const fy = c[1] - arc.center[1];
  const A = ex * ex + ey * ey;
  const B = 2 * (fx * ex + fy * ey);
  const C = fx * fx + fy * fy - arc.radius * arc.radius;
  const disc = B * B - 4 * A * C;
  if (disc >= 0) {
    const root = Math.sqrt(disc);
    for (const t of [(-B - root) / (2 * A), (-B + root) / (2 * A)]) {
      if (t < -1e-12 || t > 1 + 1e-12) continue;
      const x = c[0] + t * ex;
      const y = c[1] + t * ey;
      if (angleOnArc(Math.atan2(y - arc.center[1], x - arc.center[0]), arc.a0, arc.sweep)) return 0;
    }
  }
  const nx = -ey / len;
  const ny = ex / len;
  for (const sign of [1, -1]) {
    const theta = Math.atan2(sign * ny, sign * nx);
    if (!angleOnArc(theta, arc.a0, arc.sweep)) continue;
    best = Math.min(best, pointSegmentDistance2(pointOnArc(arc.center, arc.radius, theta), c, d));
  }
  return best;
}

/**
 * Verify a milling program by ROUND-TRIPPING it through parseGcode (not by trusting the plan):
 * every feed move — arcs by their exact extents, not their endpoints — stays inside the stock XY
 * bounds, the deepest cut reaches the target depth, nothing cuts below the target, and no rapid
 * moves in XY or descends while below safe Z. With `wall` (the plan's boundary/holes and tool radius)
 * every distinct XY feed path — lines AND arcs, by exact distance — must also start on the cutting side
 * of the walls and keep the tool centre ≥ r − tolerance from every wall, so an arc that bulges into the
 * part fails here even when it stays inside the stock.
 */
export function verifyMillingGcode(
  text: string,
  expect: { stockMin: Point2; stockMax: Point2; targetZ: number; safeZ: number; wall?: MillingWallSpec },
): MillingVerification {
  const parsed = parseGcode(text);
  const issues: string[] = [];
  const eps = 1e-6;
  const feeds = parsed.moves.filter((move) => move.type === 'feed');
  const within = feeds.every((move) => {
    const e = moveExtents(move);
    return e.min[0] >= expect.stockMin[0] - eps && e.max[0] <= expect.stockMax[0] + eps && e.min[1] >= expect.stockMin[1] - eps && e.max[1] <= expect.stockMax[1] + eps;
  });
  if (!within) issues.push('FEED_MOVE_OUTSIDE_STOCK');
  const deepestZ = feeds.length ? Math.min(...feeds.map((move) => move.to[2])) : null;
  const reached = deepestZ !== null && Math.abs(deepestZ - expect.targetZ) <= 1e-4;
  if (!reached) issues.push('FULL_DEPTH_NOT_REACHED');
  const tooDeep = deepestZ !== null && deepestZ < expect.targetZ - 1e-4;
  if (tooDeep) issues.push('CUT_BELOW_TARGET_DEPTH');
  let rapidsBelowSafeZ = 0;
  for (const move of parsed.moves) {
    if (move.type !== 'rapid') continue;
    const xyMotion = Math.hypot(move.to[0] - move.from[0], move.to[1] - move.from[1]) > eps;
    const lowest = Math.min(move.from[2], move.to[2]);
    const descending = move.to[2] < move.from[2] - eps;
    if ((xyMotion && lowest < expect.safeZ - eps) || (descending && move.to[2] < expect.safeZ - eps)) rapidsBelowSafeZ += 1;
  }
  if (rapidsBelowSafeZ > 0) issues.push('RAPID_BELOW_SAFE_Z');
  if (parsed.errors.length > 0) issues.push('PARSE_ERRORS');

  // Wall clearance (exact, per distinct XY path — every step-down level repeats the same XY moves).
  let minWallClearance: number | null = null;
  let requiredWallClearance: number | null = null;
  let wallViolations = 0;
  const wall = expect.wall;
  const wallChecked = Boolean(wall && Array.isArray(wall.boundary) && wall.boundary.length >= 3 && wall.toolRadius > 0);
  if (wall && wallChecked) {
    const operation = wall.operation ?? 'pocket';
    const holes = operation === 'pocket' ? (wall.holes ?? []) : [];
    const region: Region = { boundary: wall.boundary, holes };
    const edges = regionEdges(region);
    const tolerance = Number.isFinite(wall.tolerance) && (wall.tolerance as number) >= 0
      ? (wall.tolerance as number)
      : maxMillingArcTolerance(wall.toolRadius) + GCODE_COORDINATE_RESOLUTION_MM;
    requiredWallClearance = wall.toolRadius - tolerance;
    const onCuttingSide = (p: Point2): boolean => (operation === 'profile-outside' ? !pointInPolygon(p, wall.boundary) : insideRegion(p, region));
    const seen = new Set<string>();
    let outside = false;
    let gouged = false;
    for (const move of feeds) {
      const from: Point2 = [move.from[0], move.from[1]];
      const to: Point2 = [move.to[0], move.to[1]];
      const key = move.arc
        ? `A${from.join(',')}>${to.join(',')}@${move.arc.center.join(',')}:${move.arc.sweep}`
        : `L${from.join(',')}>${to.join(',')}`;
      if (seen.has(key)) continue;
      seen.add(key);
      let clearance = Infinity;
      if (move.arc) {
        const arc: XyArc = {
          center: move.arc.center, radius: move.arc.radius, sweep: move.arc.sweep, from, to,
          a0: Math.atan2(from[1] - move.arc.center[1], from[0] - move.arc.center[0]),
        };
        for (const [c, d] of edges) clearance = Math.min(clearance, arcSegmentDistance(arc, c, d));
      } else {
        for (const [c, d] of edges) clearance = Math.min(clearance, segmentSegmentDistance2D(from, to, c, d));
      }
      minWallClearance = minWallClearance === null ? clearance : Math.min(minWallClearance, clearance);
      const wrongSide = !onCuttingSide(from);
      const tooClose = clearance < requiredWallClearance;
      if (wrongSide) outside = true;
      if (tooClose) gouged = true;
      if (wrongSide || tooClose) wallViolations += 1;
    }
    if (gouged) issues.push('FEED_MOVE_GOUGES_WALL');
    if (outside) issues.push('FEED_MOVE_OUTSIDE_CUT_REGION');
  }
  return {
    passed: issues.length === 0,
    parseErrors: parsed.errors.length,
    feedMovesWithinStock: within,
    reachedFullDepth: reached,
    deepestZ,
    rapidsBelowSafeZ,
    feedBelowStockBottom: tooDeep,
    arcMoves: parsed.arcMoves,
    wallChecked,
    minWallClearance,
    requiredWallClearance,
    wallViolations,
    issues,
  };
}

// ── Planar layer slicer ─────────────────────────────────────────────────────────────────────────────────────────────────────

export interface SliceLayer {
  index: number;
  /** Slicing plane height in model coordinates. */
  planeZ: number;
  /** Nozzle height above the bed (model min Z → 0). */
  printZ: number;
  loops: Point2[][];
  openChains: number;
}

export interface SliceResult {
  ok: boolean;
  state: 'SLICED' | 'INVALID_SOURCE';
  reason?: string;
  triangles: number;
  layerHeight: number;
  layers: SliceLayer[];
  layerCount: number;
  loopCount: number;
  openChainCount: number;
  bounds: { min: Point3; max: Point3 } | null;
}

export const MAX_SLICE_TRIANGLES = 2_000_000;
export const MAX_SLICE_LAYERS = 5_000;

function removeCollinear(loop: Point2[]): Point2[] {
  const out: Point2[] = [];
  for (let i = 0; i < loop.length; i += 1) {
    const prev = loop[(i - 1 + loop.length) % loop.length];
    const cur = loop[i];
    const next = loop[(i + 1) % loop.length];
    const cross = (cur[0] - prev[0]) * (next[1] - cur[1]) - (cur[1] - prev[1]) * (next[0] - cur[0]);
    const scale = Math.hypot(cur[0] - prev[0], cur[1] - prev[1]) * Math.hypot(next[0] - cur[0], next[1] - cur[1]);
    if (Math.abs(cross) > 1e-9 * Math.max(scale, 1e-12)) out.push(cur);
  }
  return out.length >= 3 ? out : loop;
}

export function sliceStlLayers(stl: Buffer, options: { layerHeight?: number } = {}): SliceResult {
  const layerHeight = options.layerHeight ?? 0.2;
  const invalid = (reason: string): SliceResult => ({
    ok: false, state: 'INVALID_SOURCE', reason, triangles: 0, layerHeight, layers: [], layerCount: 0, loopCount: 0, openChainCount: 0, bounds: null,
  });
  if (!(layerHeight > 0)) return invalid('LAYER_HEIGHT_INVALID');
  const tris = parseStlTriangles(stl);
  if (tris.length === 0) return invalid('NO_TRIANGLES');
  if (tris.length > MAX_SLICE_TRIANGLES) return invalid('TOO_MANY_TRIANGLES');
  const min: Point3 = [Infinity, Infinity, Infinity];
  const max: Point3 = [-Infinity, -Infinity, -Infinity];
  for (const tri of tris) for (const p of tri) for (let a = 0; a < 3; a += 1) {
    if (!Number.isFinite(p[a])) return invalid('NON_FINITE_VERTEX');
    min[a] = Math.min(min[a], p[a]); max[a] = Math.max(max[a], p[a]);
  }
  const height = max[2] - min[2];
  if (!(height > 0)) return invalid('ZERO_HEIGHT_MODEL');
  const layerCount = Math.max(1, Math.ceil(height / layerHeight - 1e-9));
  if (layerCount > MAX_SLICE_LAYERS) return invalid('TOO_MANY_LAYERS');

  // Bucket triangles by the layer range they span so each plane only visits its candidates.
  const buckets: number[][] = Array.from({ length: layerCount }, () => []);
  tris.forEach((tri, t) => {
    const zLo = Math.min(tri[0][2], tri[1][2], tri[2][2]);
    const zHi = Math.max(tri[0][2], tri[1][2], tri[2][2]);
    const first = Math.max(0, Math.floor((zLo - min[2]) / layerHeight) - 1);
    const last = Math.min(layerCount - 1, Math.ceil((zHi - min[2]) / layerHeight) + 1);
    for (let k = first; k <= last; k += 1) buckets[k].push(t);
  });

  const layers: SliceLayer[] = [];
  let loopCount = 0;
  let openChainCount = 0;
  for (let k = 0; k < layerCount; k += 1) {
    const layerBottom = min[2] + k * layerHeight;
    const layerTop = Math.min(max[2], layerBottom + layerHeight);
    let planeZ = (layerBottom + layerTop) / 2;
    // Nudge the plane off any exact vertex height (degenerate touching) deterministically.
    for (let guard = 0; guard < 8 && buckets[k].some((t) => tris[t].some((p) => Math.abs(p[2] - planeZ) < 1e-9)); guard += 1) planeZ += 1e-7;
    const segments: Array<[Point2, Point2]> = [];
    for (const t of buckets[k]) {
      const tri = tris[t];
      const pts: Point2[] = [];
      for (let e = 0; e < 3; e += 1) {
        const a = tri[e];
        const b = tri[(e + 1) % 3];
        if ((a[2] < planeZ) !== (b[2] < planeZ)) {
          const s = (planeZ - a[2]) / (b[2] - a[2]);
          pts.push([a[0] + (b[0] - a[0]) * s, a[1] + (b[1] - a[1]) * s]);
        }
      }
      if (pts.length === 2) segments.push([pts[0], pts[1]]);
    }
    // Join segments into loops by matching quantized endpoints.
    const key = (p: Point2) => `${Math.round(p[0] * 1e5)},${Math.round(p[1] * 1e5)}`;
    const byPoint = new Map<string, number[]>();
    segments.forEach(([a, b], i) => {
      for (const p of [a, b]) { const list = byPoint.get(key(p)) ?? []; list.push(i); byPoint.set(key(p), list); }
    });
    const used = new Array<boolean>(segments.length).fill(false);
    const loops: Point2[][] = [];
    let openChains = 0;
    for (let i = 0; i < segments.length; i += 1) {
      if (used[i]) continue;
      used[i] = true;
      const chain: Point2[] = [segments[i][0], segments[i][1]];
      let closed = false;
      for (let guard = 0; guard <= segments.length; guard += 1) {
        const tail = chain[chain.length - 1];
        if (key(tail) === key(chain[0]) && chain.length > 3) { closed = true; chain.pop(); break; }
        const nextIndex = (byPoint.get(key(tail)) ?? []).find((s) => !used[s]);
        if (nextIndex === undefined) break;
        used[nextIndex] = true;
        const [a, b] = segments[nextIndex];
        chain.push(key(a) === key(tail) ? b : a);
      }
      if (closed && chain.length >= 3) loops.push(removeCollinear(chain));
      else openChains += 1;
    }
    loopCount += loops.length;
    openChainCount += openChains;
    layers.push({ index: k, planeZ, printZ: Number((layerTop - min[2]).toFixed(9)), loops, openChains });
  }
  return { ok: true, state: 'SLICED', triangles: tris.length, layerHeight, layers, layerCount, loopCount, openChainCount, bounds: { min, max } };
}

// ── FDM print planning: perimeters, infill, solid top/bottom, overhangs → supports, E-values ──

export interface ExtrusionModel {
  /** Cross-section of one extruded bead: (w − h)·h + π(h/2)² — the rounded-rectangle ("stadium") model. */
  beadAreaMm2: number;
  filamentAreaMm2: number;
  flowMultiplier: number;
  /** Millimetres of FILAMENT per millimetre of path: beadArea · flow / filamentArea. */
  ePerMm: number;
  model: 'stadium-rounded-rectangle';
}

/** E-value per mm of toolpath from line width, layer height, filament diameter and flow. */
export function extrusionPerMm(input: { lineWidth: number; layerHeight: number; filamentDiameter: number; flowMultiplier?: number }): ExtrusionModel {
  const w = Number(input.lineWidth);
  const h = Number(input.layerHeight);
  const d = Number(input.filamentDiameter);
  const flow = Number(input.flowMultiplier ?? 1);
  if (!(w > 0) || !(h > 0) || !(d > 0) || !(flow > 0)) throw new Error('EXTRUSION_INPUT_INVALID');
  if (w < h) throw new Error('EXTRUSION_LINE_WIDTH_BELOW_LAYER_HEIGHT');
  const beadAreaMm2 = (w - h) * h + Math.PI * (h / 2) ** 2;
  const filamentAreaMm2 = Math.PI * (d / 2) ** 2;
  return { beadAreaMm2, filamentAreaMm2, flowMultiplier: flow, ePerMm: (beadAreaMm2 * flow) / filamentAreaMm2, model: 'stadium-rounded-rectangle' };
}

export interface PrinterGcodeOptions {
  /** 'full' (default): perimeters + infill + solid top/bottom + supports. 'perimeters-only': the legacy
   *  program (nozzle on the raw slice loop, no inset) kept for callers that asked for exactly that. */
  mode?: 'full' | 'perimeters-only';
  nozzleDiameter?: number;
  /** Extrusion width. Default 1.125 × nozzle. Must be ≥ the layer height (stadium model). */
  lineWidth?: number;
  filamentDiameter?: number;
  flowMultiplier?: number;
  /** Inset perimeter shells (0–10). Default 2. */
  perimeters?: number;
  /** Sparse infill density 0–1. Default 0.2. */
  infillDensity?: number;
  infillPattern?: 'rectilinear' | 'grid';
  infillAngleDeg?: number;
  topLayers?: number;
  bottomLayers?: number;
  /** Generate vertical supports under detected overhangs. Overhangs are detected and reported either way. */
  supports?: boolean;
  /** Steepest self-supporting wall, measured FROM VERTICAL (0 < a < 90). Default 45°. */
  overhangAngleDeg?: number;
  /** Overhang/support sample-grid pitch (mm). Default 2. */
  supportSpacing?: number;
  /**
   * A support column closer than this to the part at any layer is dropped, and every support run is clipped to
   * keep its centreline this far off the walls (mm). Default = line width; minimum = line width / 2 (below
   * that the support bead would overlap the wall → INVALID_OPTIONS SUPPORT_XY_GAP_BELOW_HALF_LINE_WIDTH).
   */
  supportXYGap?: number;
  printFeed?: number;
  travelFeed?: number;
  zHop?: number;
  retractLength?: number;
  retractFeed?: number;
  retractMinTravel?: number;
  /** Fit G2/G3 arcs within this tolerance (mm). 0 / omitted = straight moves only. At most min(0.05 mm, 10 % of the line width). */
  arcTolerance?: number;
  /** XY offset applied so the part lands on the bed (default: model min XY → origin + 10mm margin). */
  bedOffset?: Point2;
}

export type FdmPathRole = 'perimeter' | 'solid-infill' | 'sparse-infill' | 'support';

export interface FdmPath {
  role: FdmPathRole;
  closed: boolean;
  /** Model coordinates (the emitter applies bedOffset). A closed path repeats its first point. */
  points: Point2[];
}

export interface FdmLayerPlan {
  index: number;
  printZ: number;
  paths: FdmPath[];
  perimeterLength: number;
  solidInfillLength: number;
  sparseInfillLength: number;
  supportLength: number;
  perimetersDropped: number;
  /** Solid (top/bottom) infill exists on this layer. */
  hasSolidInfill: boolean;
}

export interface OverhangRegion {
  layer: number;
  printZ: number;
  cells: number;
  /** Sampled estimate: cells × gridSpacing². */
  areaMm2: number;
  bbox: { min: Point2; max: Point2 };
}

export interface OverhangReport {
  gridSpacing: number;
  overhangAngleDeg: number;
  /** Horizontal step per layer a wall may make before it counts as an overhang: h · tan(angle). */
  allowanceMm: number;
  overhangCells: number;
  overhangAreaMm2: number;
  regionCount: number;
  /** First 200 regions (regionCount is the true total). */
  regions: OverhangRegion[];
  supportsEnabled: boolean;
  supportColumns: number;
  supportColumnsOnBed: number;
  supportColumnsOnModel: number;
  supportColumnsDroppedForXYGap: number;
  supportCells: number;
  disclosure: string;
}

export interface FdmPrintPlan {
  ok: boolean;
  state: 'PLANNED' | 'INVALID_SOURCE' | 'INVALID_OPTIONS';
  reason?: string;
  mode: 'full' | 'perimeters-only';
  layerHeight: number;
  options: Required<Omit<PrinterGcodeOptions, 'bedOffset' | 'mode'>>;
  extrusion: ExtrusionModel | null;
  bedOffset: Point2;
  layers: FdmLayerPlan[];
  overhangs: OverhangReport | null;
  stats: {
    perimeterPaths: number;
    perimetersDropped: number;
    solidLayers: number;
    perimeterLength: number;
    solidInfillLength: number;
    sparseInfillLength: number;
    supportLength: number;
    totalPathLength: number;
    filamentMm: number;
    filamentVolumeMm3: number;
    shortInfillSkipped: number;
    /** Merged support runs that were split or shortened because the row passes within supportXYGap of the part. */
    supportRunsClipped: number;
    /** Support pieces left shorter than one line width after clipping (not printed). */
    shortSupportSkipped: number;
  };
  warnings: string[];
  disclosure: string;
}

export const MAX_SUPPORT_GRID_CELLS = 250_000;
const FDM_DISCLOSURE = 'Planar FDM plan: validated miter-offset perimeters (a perimeter that cannot fit a thin wall is dropped and counted), '
  + 'scanline rectilinear/grid infill, solid layers wherever the next top-layers or previous bottom-layers do not cover a scanline span, '
  + 'overhangs sampled on a grid layer-to-layer, and plain vertical support columns (no interface layers, no tree/bridge logic). '
  + 'E-values use the stadium bead model. A SIMULATION/PLAN artifact; nothing is sent to a printer.';

function rotatePoint(p: Point2, theta: number): Point2 {
  const c = Math.cos(theta);
  const s = Math.sin(theta);
  return [p[0] * c - p[1] * s, p[0] * s + p[1] * c];
}

function loopsToEdges(loops: Point2[][]): Array<[Point2, Point2]> {
  const edges: Array<[Point2, Point2]> = [];
  for (const loop of loops) for (let i = 0; i < loop.length; i += 1) edges.push([loop[i], loop[(i + 1) % loop.length]]);
  return edges;
}

function evenOddInside(loops: Point2[][]): (p: Point2) => boolean {
  return (p) => {
    let count = 0;
    for (const loop of loops) if (pointInPolygon(p, loop)) count += 1;
    return count % 2 === 1;
  };
}

function inSpans(x: number, spans: Array<[number, number]>): boolean {
  for (const [l, h] of spans) if (x >= l && x <= h) return true;
  return false;
}

function polylineLength(points: Point2[]): number {
  let total = 0;
  for (let i = 1; i < points.length; i += 1) total += Math.hypot(points[i][0] - points[i - 1][0], points[i][1] - points[i - 1][1]);
  return total;
}

/** A perimeter ring is kept only if it is simple, keeps orientation, moved to the material side, and every sample clears the walls by d. */
function materialRingValid(ring: Point2[], base: Point2[], isHole: boolean, inside: (p: Point2) => boolean, edges: Array<[Point2, Point2]>, d: number): boolean {
  if (ring.length < 3 || !ring.every((p) => Number.isFinite(p[0]) && Number.isFinite(p[1])) || !polygonIsSimple(ring)) return false;
  const ringArea = polygonSignedArea(ring);
  const baseArea = polygonSignedArea(base);
  if (Math.sign(ringArea) !== Math.sign(baseArea)) return false;
  if (!isHole && Math.abs(ringArea) >= Math.abs(baseArea)) return false;
  if (isHole && Math.abs(ringArea) <= Math.abs(baseArea)) return false;
  for (let i = 0; i < ring.length; i += 1) {
    const a = ring[i];
    const b = ring[(i + 1) % ring.length];
    for (const p of [a, [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2] as Point2]) {
      if (!inside(p)) return false;
      if (distanceToWalls(p, edges) < d * (1 - 1e-6) - 1e-9) return false;
    }
  }
  return true;
}

function resolveFdmOptions(options: PrinterGcodeOptions): FdmPrintPlan['options'] {
  const nozzle = Number(options.nozzleDiameter ?? 0.4);
  return {
    nozzleDiameter: nozzle,
    lineWidth: Number(options.lineWidth ?? Number((1.125 * nozzle).toFixed(4))),
    filamentDiameter: Number(options.filamentDiameter ?? 1.75),
    flowMultiplier: Number(options.flowMultiplier ?? 1),
    perimeters: Math.floor(Number(options.perimeters ?? 2)),
    infillDensity: Number(options.infillDensity ?? 0.2),
    infillPattern: options.infillPattern === 'grid' ? 'grid' : 'rectilinear',
    infillAngleDeg: Number(options.infillAngleDeg ?? 45),
    topLayers: Math.floor(Number(options.topLayers ?? 4)),
    bottomLayers: Math.floor(Number(options.bottomLayers ?? 3)),
    supports: options.supports !== false,
    overhangAngleDeg: Number(options.overhangAngleDeg ?? 45),
    supportSpacing: Number(options.supportSpacing ?? 2),
    supportXYGap: Number(options.supportXYGap ?? options.lineWidth ?? Number((1.125 * nozzle).toFixed(4))),
    printFeed: Number(options.printFeed ?? 1800),
    travelFeed: Number(options.travelFeed ?? 6000),
    zHop: Number(options.zHop ?? 0.4),
    retractLength: Number(options.retractLength ?? 0.8),
    retractFeed: Number(options.retractFeed ?? 2400),
    retractMinTravel: Number(options.retractMinTravel ?? 2),
    arcTolerance: Math.max(0, Number(options.arcTolerance ?? 0) || 0),
  };
}

function fdmOptionProblems(o: FdmPrintPlan['options'], layerHeight: number): string[] {
  const problems: string[] = [];
  if (!(o.nozzleDiameter > 0 && o.nozzleDiameter <= 3)) problems.push('NOZZLE_DIAMETER_INVALID');
  if (!(o.lineWidth > 0 && o.lineWidth <= 5)) problems.push('LINE_WIDTH_INVALID');
  if (o.lineWidth < layerHeight) problems.push('LINE_WIDTH_BELOW_LAYER_HEIGHT');
  if (!(o.filamentDiameter > 0 && o.filamentDiameter <= 5)) problems.push('FILAMENT_DIAMETER_INVALID');
  if (!(o.flowMultiplier > 0 && o.flowMultiplier <= 3)) problems.push('FLOW_MULTIPLIER_INVALID');
  if (!(o.perimeters >= 0 && o.perimeters <= 10)) problems.push('PERIMETERS_INVALID');
  if (!(o.infillDensity >= 0 && o.infillDensity <= 1)) problems.push('INFILL_DENSITY_INVALID');
  if (!Number.isFinite(o.infillAngleDeg)) problems.push('INFILL_ANGLE_INVALID');
  if (!(o.topLayers >= 0 && o.topLayers <= 100) || !(o.bottomLayers >= 0 && o.bottomLayers <= 100)) problems.push('TOP_BOTTOM_LAYERS_INVALID');
  if (!(o.overhangAngleDeg > 0 && o.overhangAngleDeg < 90)) problems.push('OVERHANG_ANGLE_INVALID');
  if (!(o.supportSpacing > 0 && o.supportSpacing <= 50)) problems.push('SUPPORT_SPACING_INVALID');
  // A support bead is lineWidth wide: its centreline must sit ≥ lineWidth/2 off the wall or the bead fuses into
  // the part — and a clipped run then ENDS on the wall, which verifySupportClearance (rightly) rejects. A gap
  // the planner and the verifier cannot both honour is refused here, up front.
  if (!(o.supportXYGap >= 0.5 * o.lineWidth)) problems.push('SUPPORT_XY_GAP_BELOW_HALF_LINE_WIDTH');
  // Arc fitting may move a perimeter up to its tolerance off the validated loop (outward too).
  if (!(o.arcTolerance <= Math.min(MAX_ARC_FIT_TOLERANCE_MM, 0.1 * o.lineWidth) * (1 + 1e-9))) problems.push('ARC_TOLERANCE_EXCEEDS_LIMIT');
  if (![o.printFeed, o.travelFeed, o.retractFeed].every((v) => v > 0)) problems.push('FEEDS_INVALID');
  if (!(o.zHop >= 0) || !(o.retractLength >= 0) || !(o.retractMinTravel >= 0)) problems.push('TRAVEL_OPTIONS_INVALID');
  return problems;
}

/** Overhang detection on a sample grid + vertical support columns (see OverhangReport). */
function planOverhangsAndSupports(
  slice: SliceResult,
  layerEdges: Array<Array<[Point2, Point2]>>,
  o: FdmPrintPlan['options'],
  warnings: string[],
): { report: OverhangReport; supportCells: Array<Set<number>>; cols: number; x0: number; y0: number; pitch: number } {
  const bounds = slice.bounds!;
  let pitch = o.supportSpacing;
  const span = (lo: number, hi: number, p: number) => Math.max(1, Math.ceil((hi - lo) / p));
  while (span(bounds.min[0], bounds.max[0], pitch) * span(bounds.min[1], bounds.max[1], pitch) > MAX_SUPPORT_GRID_CELLS) pitch *= 1.5;
  if (pitch !== o.supportSpacing) warnings.push(`SUPPORT_GRID_COARSENED_TO_${pitch.toFixed(3)}MM_FOR_BOUNDS`);
  // Grid anchored on the model origin so cells line up layer to layer.
  const x0 = Math.floor(bounds.min[0] / pitch) * pitch;
  const y0 = Math.floor(bounds.min[1] / pitch) * pitch;
  const cols = span(x0, bounds.max[0], pitch);
  const rows = span(y0, bounds.max[1], pitch);
  const cellX = (kx: number) => x0 + (kx + 0.5) * pitch;
  const cellY = (ky: number) => y0 + (ky + 0.5) * pitch;
  const L = slice.layers.length;
  // Row spans per layer (even-odd), computed once.
  const rowSpans: Array<Array<Array<[number, number]>>> = layerEdges.map((edges) => Array.from({ length: rows }, (_, ky) => crossingSpans(edges, cellY(ky))));
  const insideCell = (layer: number, kx: number, ky: number) => layer >= 0 && layer < L && inSpans(cellX(kx), rowSpans[layer][ky]);
  const allowance = slice.layerHeight * Math.tan((o.overhangAngleDeg * Math.PI) / 180);

  const regions: OverhangRegion[] = [];
  let regionCount = 0;
  let overhangCells = 0;
  const overhangs: Array<{ layer: number; kx: number; ky: number }> = [];
  for (let i = 1; i < L; i += 1) {
    const flagged = new Set<number>();
    for (let ky = 0; ky < rows; ky += 1) {
      for (let kx = 0; kx < cols; kx += 1) {
        if (!insideCell(i, kx, ky) || insideCell(i - 1, kx, ky)) continue;
        const below = layerEdges[i - 1];
        const distance = below.length ? distanceToWalls([cellX(kx), cellY(ky)], below) : Infinity;
        if (distance > allowance) flagged.add(ky * cols + kx);
      }
    }
    overhangCells += flagged.size;
    // 4-connected regions per layer.
    const seen = new Set<number>();
    for (const start of flagged) {
      if (seen.has(start)) continue;
      regionCount += 1;
      const stack = [start];
      seen.add(start);
      let cells = 0;
      const min: Point2 = [Infinity, Infinity];
      const max: Point2 = [-Infinity, -Infinity];
      while (stack.length) {
        const id = stack.pop()!;
        const kx = id % cols;
        const ky = Math.floor(id / cols);
        cells += 1;
        overhangs.push({ layer: i, kx, ky });
        min[0] = Math.min(min[0], cellX(kx) - pitch / 2); min[1] = Math.min(min[1], cellY(ky) - pitch / 2);
        max[0] = Math.max(max[0], cellX(kx) + pitch / 2); max[1] = Math.max(max[1], cellY(ky) + pitch / 2);
        for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
          const nx = kx + dx;
          const ny = ky + dy;
          if (nx < 0 || ny < 0 || nx >= cols || ny >= rows) continue;
          const nid = ny * cols + nx;
          if (flagged.has(nid) && !seen.has(nid)) { seen.add(nid); stack.push(nid); }
        }
      }
      if (regions.length < 200) regions.push({ layer: i, printZ: slice.layers[i].printZ, cells, areaMm2: cells * pitch * pitch, bbox: { min, max } });
    }
  }

  const supportCells: Array<Set<number>> = Array.from({ length: L }, () => new Set<number>());
  let supportColumns = 0;
  let onBed = 0;
  let onModel = 0;
  let droppedForGap = 0;
  if (o.supports) {
    for (const { layer, kx, ky } of overhangs) {
      let stop = -1; // layer the column rests on (-1 = bed)
      for (let j = layer - 1; j >= 0; j -= 1) {
        if (insideCell(j, kx, ky)) { stop = j; break; }
      }
      const p: Point2 = [cellX(kx), cellY(ky)];
      let clear = true;
      for (let j = stop + 1; j <= layer - 1 && clear; j += 1) {
        if (layerEdges[j].length && distanceToWalls(p, layerEdges[j]) < o.supportXYGap) clear = false;
      }
      if (!clear) { droppedForGap += 1; continue; }
      supportColumns += 1;
      if (stop < 0) onBed += 1; else onModel += 1;
      for (let j = stop + 1; j <= layer - 1; j += 1) supportCells[j].add(ky * cols + kx);
    }
  } else if (overhangCells > 0) {
    warnings.push('OVERHANGS_DETECTED_SUPPORTS_DISABLED');
  }
  if (droppedForGap > 0) warnings.push(`SUPPORT_COLUMNS_DROPPED_FOR_XY_GAP_${droppedForGap}`);
  const supportCellCount = supportCells.reduce((sum, set) => sum + set.size, 0);
  return {
    report: {
      gridSpacing: pitch,
      overhangAngleDeg: o.overhangAngleDeg,
      allowanceMm: allowance,
      overhangCells,
      overhangAreaMm2: overhangCells * pitch * pitch,
      regionCount,
      regions,
      supportsEnabled: o.supports,
      supportColumns,
      supportColumnsOnBed: onBed,
      supportColumnsOnModel: onModel,
      supportColumnsDroppedForXYGap: droppedForGap,
      supportCells: supportCellCount,
      disclosure: `Overhangs are sampled on a ${pitch.toFixed(3)} mm grid layer-to-layer (area = cells × pitch², an estimate). Supports are vertical columns from the bed or the part below to the layer under the overhang — no interface or contact-distance tuning.`,
    },
    supportCells,
    cols,
    x0,
    y0,
    pitch,
  };
}

/** Build the full FDM print plan from a slice. Deterministic; fails closed on bad options/sources. */
export function planFdmPrint(slice: SliceResult, options: PrinterGcodeOptions = {}): FdmPrintPlan {
  const o = resolveFdmOptions(options);
  const mode = options.mode === 'perimeters-only' ? 'perimeters-only' : 'full';
  const emptyStats = { perimeterPaths: 0, perimetersDropped: 0, solidLayers: 0, perimeterLength: 0, solidInfillLength: 0, sparseInfillLength: 0, supportLength: 0, totalPathLength: 0, filamentMm: 0, filamentVolumeMm3: 0, shortInfillSkipped: 0, supportRunsClipped: 0, shortSupportSkipped: 0 };
  const bedOffset: Point2 = options.bedOffset ?? (slice.bounds ? [10 - slice.bounds.min[0], 10 - slice.bounds.min[1]] : [0, 0]);
  const fail = (state: FdmPrintPlan['state'], reason: string): FdmPrintPlan => ({
    ok: false, state, reason, mode, layerHeight: slice.layerHeight, options: o, extrusion: null, bedOffset, layers: [], overhangs: null, stats: emptyStats, warnings: [], disclosure: FDM_DISCLOSURE,
  });
  if (!slice.ok || !slice.bounds) return fail('INVALID_SOURCE', `SLICE_NOT_OK:${slice.reason ?? slice.state}`);
  const problems = fdmOptionProblems(o, slice.layerHeight);
  if (problems.length) return fail('INVALID_OPTIONS', problems.join(','));
  const extrusion = extrusionPerMm({ lineWidth: o.lineWidth, layerHeight: slice.layerHeight, filamentDiameter: o.filamentDiameter, flowMultiplier: o.flowMultiplier });
  const warnings: string[] = [];
  const w = o.lineWidth;
  const L = slice.layers.length;
  const layerLoops = slice.layers.map((layer) => layer.loops);
  const layerEdges = layerLoops.map(loopsToEdges);
  const stats = { ...emptyStats };

  if (mode === 'perimeters-only') {
    const layers: FdmLayerPlan[] = slice.layers.map((layer) => {
      const paths: FdmPath[] = layer.loops.map((loop) => ({ role: 'perimeter' as const, closed: true, points: [...loop, loop[0]] }));
      const perimeterLength = paths.reduce((s, p) => s + polylineLength(p.points), 0);
      stats.perimeterPaths += paths.length;
      stats.perimeterLength += perimeterLength;
      return { index: layer.index, printZ: layer.printZ, paths, perimeterLength, solidInfillLength: 0, sparseInfillLength: 0, supportLength: 0, perimetersDropped: 0, hasSolidInfill: false };
    });
    stats.totalPathLength = stats.perimeterLength;
    stats.filamentMm = stats.totalPathLength * extrusion.ePerMm;
    stats.filamentVolumeMm3 = stats.totalPathLength * extrusion.beadAreaMm2 * extrusion.flowMultiplier;
    warnings.push('LEGACY_PERIMETERS_ONLY_NOZZLE_ON_MODEL_BOUNDARY_NO_INSET');
    return { ok: true, state: 'PLANNED', mode, layerHeight: slice.layerHeight, options: o, extrusion, bedOffset, layers, overhangs: null, stats, warnings, disclosure: FDM_DISCLOSURE };
  }

  // Infill scanlines are computed in two rotated frames (angle, angle + 90°), for every layer.
  const baseAngle = (o.infillAngleDeg * Math.PI) / 180;
  const angles = [baseAngle, baseAngle + Math.PI / 2];
  const rotatedLoops = angles.map((theta) => layerLoops.map((loops) => loops.map((loop) => loop.map((p) => rotatePoint(p, -theta)))));
  const rotatedEdges = rotatedLoops.map((perLayer) => perLayer.map(loopsToEdges));
  const FULL: Array<[number, number]> = [[-Infinity, Infinity]];
  const coveredSpans = (a: number, i: number, y: number): Array<[number, number]> => {
    let covered = FULL;
    for (let t = 1; t <= o.topLayers; t += 1) covered = intersectIntervals(covered, i + t < L ? crossingSpans(rotatedEdges[a][i + t], y) : []);
    for (let b = 1; b <= o.bottomLayers; b += 1) covered = intersectIntervals(covered, i - b >= 0 ? crossingSpans(rotatedEdges[a][i - b], y) : []);
    return covered;
  };
  const infillClearance = o.perimeters > 0 ? o.perimeters * w + 0.25 * w : 0.5 * w;
  const support = planOverhangsAndSupports(slice, layerEdges, o, warnings);

  const layers: FdmLayerPlan[] = [];
  for (let i = 0; i < L; i += 1) {
    const loops = layerLoops[i];
    const edges = layerEdges[i];
    const inside = evenOddInside(loops);
    const paths: FdmPath[] = [];
    let perimetersDropped = 0;
    // Perimeters: shell k is the loop offset by (k + ½)·w toward the material (holes offset outward).
    const holes = loops.map((loop, li) => loops.reduce((depth, other, oj) => (oj !== li && pointInPolygon(loop[0], other) ? depth + 1 : depth), 0) % 2 === 1);
    for (let li = 0; li < loops.length; li += 1) {
      const isHole = holes[li];
      const area = polygonSignedArea(loops[li]);
      // Outer loops CCW, holes CW (print direction only; the offset side comes from isHole).
      const base = (area > 0) === !isHole ? loops[li] : [...loops[li]].reverse();
      const shells: Point2[][] = [];
      for (let k = 0; k < o.perimeters; k += 1) {
        const d = (k + 0.5) * w;
        const ring = offsetPolygon(base, isHole ? -d : d);
        if (!materialRingValid(ring, base, isHole, inside, edges, d)) { perimetersDropped += o.perimeters - k; break; }
        shells.push(ring);
      }
      // Innermost shell first, the external shell last.
      for (const ring of shells.reverse()) paths.push({ role: 'perimeter', closed: true, points: [...ring, ring[0]] });
    }
    if (perimetersDropped > 0) warnings.push(`LAYER_${i}_THIN_WALL_${perimetersDropped}_PERIMETER_SHELLS_DROPPED`);

    // Infill: solid where the scanline span is not covered by every one of the next topLayers AND
    // previous bottomLayers layers; sparse (at the density) elsewhere.
    const solidAngle = i % 2;
    const sparseAngles = o.infillPattern === 'grid' ? [0, 1] : [i % 2];
    const infillRows = (a: number, spacing: number, keep: 'solid' | 'sparse', role: FdmPathRole) => {
      const rl = rotatedLoops[a][i];
      if (rl.length === 0) return;
      const re = rotatedEdges[a][i];
      const insideRot = evenOddInside(rl);
      let yMin = Infinity;
      let yMax = -Infinity;
      for (const loop of rl) for (const p of loop) { yMin = Math.min(yMin, p[1]); yMax = Math.max(yMax, p[1]); }
      let row = 0;
      for (let k = Math.floor(yMin / spacing - 0.5); (k + 0.5) * spacing <= yMax; k += 1) {
        const y = (k + 0.5) * spacing;
        if (y < yMin) continue;
        const allowed = allowedRowIntervalsWhere(insideRot, re, infillClearance, y);
        if (allowed.length === 0) continue;
        const covered = coveredSpans(a, i, y);
        const kept = keep === 'solid' ? subtractIntervals(allowed, covered) : intersectIntervals(allowed, covered);
        const forward = row % 2 === 0;
        row += 1;
        for (const [l, h] of forward ? kept : [...kept].reverse()) {
          if (h - l < 1e-6) continue; // float sliver between identical neighbour layers — not a region
          if (h - l < w) { stats.shortInfillSkipped += 1; continue; }
          const pts: Point2[] = forward ? [[l, y], [h, y]] : [[h, y], [l, y]];
          paths.push({ role, closed: false, points: pts.map((p) => rotatePoint(p, angles[a])) });
        }
      }
    };
    infillRows(solidAngle, w, 'solid', 'solid-infill');
    if (o.infillDensity > 0) {
      const spacing = ((o.infillPattern === 'grid' ? 2 : 1) * w) / o.infillDensity;
      for (const a of sparseAngles) infillRows(a, spacing, 'sparse', 'sparse-infill');
    }

    // Supports: vertical columns, merged into one line per run of adjacent cells in a grid row. A run
    // joins cell CENTRES, so the segment between two centres can cross part material the centres never
    // saw (a rib thinner than the grid pitch). Every run is therefore clipped against THIS layer's part:
    // the even-odd material spans on the row plus each wall's supportXYGap capsule are removed, so a
    // support centreline never enters the part nor comes closer than the XY gap.
    const cells = support.supportCells[i];
    const gap = o.supportXYGap;
    const partOnRow = (y: number): Array<[number, number]> => {
      const out = crossingSpans(edges, y);
      if (gap > 0) {
        for (const [a, b] of edges) {
          const interval = capsuleLineInterval(a, b, gap, y);
          if (interval) out.push(interval);
        }
      }
      return out;
    };
    if (cells.size > 0) {
      const byRow = new Map<number, number[]>();
      for (const id of cells) {
        const ky = Math.floor(id / support.cols);
        const list = byRow.get(ky) ?? [];
        list.push(id % support.cols);
        byRow.set(ky, list);
      }
      let row = 0;
      for (const ky of [...byRow.keys()].sort((a, b) => a - b)) {
        const xs = byRow.get(ky)!.sort((a, b) => a - b);
        const y = support.y0 + (ky + 0.5) * support.pitch;
        const runs: Array<[number, number]> = [];
        for (const kx of xs) {
          const last = runs[runs.length - 1];
          if (last && kx === last[1] + 1) last[1] = kx; else runs.push([kx, kx]);
        }
        const forward = row % 2 === 0;
        row += 1;
        for (const [a, b] of forward ? runs : [...runs].reverse()) {
          const xa = support.x0 + (a + 0.5) * support.pitch;
          const xb = support.x0 + (b + 0.5) * support.pitch;
          // A single-cell run gets a short dash, clamped to the part's XY bounds (never outside the footprint).
          const [l, h] = a === b
            ? [Math.max(xa - support.pitch / 4, slice.bounds.min[0]), Math.min(xa + support.pitch / 4, slice.bounds.max[0])]
            : [xa, xb];
          const pieces = subtractIntervals([[l, h]], partOnRow(y));
          if (pieces.length !== 1 || pieces[0][0] !== l || pieces[0][1] !== h) stats.supportRunsClipped += 1;
          for (const [pl, ph] of forward ? pieces : [...pieces].reverse()) {
            if (ph - pl < w) { stats.shortSupportSkipped += 1; continue; }
            paths.push({ role: 'support', closed: false, points: forward ? [[pl, y], [ph, y]] : [[ph, y], [pl, y]] });
          }
        }
      }
    }

    const length = (role: FdmPathRole) => paths.filter((p) => p.role === role).reduce((s, p) => s + polylineLength(p.points), 0);
    const layerPlan: FdmLayerPlan = {
      index: slice.layers[i].index,
      printZ: slice.layers[i].printZ,
      paths,
      perimeterLength: length('perimeter'),
      solidInfillLength: length('solid-infill'),
      sparseInfillLength: length('sparse-infill'),
      supportLength: length('support'),
      perimetersDropped,
      hasSolidInfill: paths.some((p) => p.role === 'solid-infill'),
    };
    stats.perimeterPaths += paths.filter((p) => p.role === 'perimeter').length;
    stats.perimetersDropped += perimetersDropped;
    stats.perimeterLength += layerPlan.perimeterLength;
    stats.solidInfillLength += layerPlan.solidInfillLength;
    stats.sparseInfillLength += layerPlan.sparseInfillLength;
    stats.supportLength += layerPlan.supportLength;
    if (layerPlan.hasSolidInfill) stats.solidLayers += 1;
    layers.push(layerPlan);
  }
  if (stats.supportRunsClipped > 0) warnings.push(`SUPPORT_RUNS_CLIPPED_AT_PART_${stats.supportRunsClipped}`);
  stats.totalPathLength = stats.perimeterLength + stats.solidInfillLength + stats.sparseInfillLength + stats.supportLength;
  stats.filamentMm = stats.totalPathLength * extrusion.ePerMm;
  stats.filamentVolumeMm3 = stats.totalPathLength * extrusion.beadAreaMm2 * extrusion.flowMultiplier;
  return { ok: true, state: 'PLANNED', mode, layerHeight: slice.layerHeight, options: o, extrusion, bedOffset, layers, overhangs: support.report, stats, warnings, disclosure: FDM_DISCLOSURE };
}

export interface SupportClearanceViolation {
  layer: number;
  kind: 'SUPPORT_CROSSES_PART_WALL' | 'SUPPORT_INSIDE_PART' | 'SUPPORT_WITHIN_XY_GAP';
  from: Point2;
  to: Point2;
  clearance: number;
}

export interface SupportClearanceVerification {
  passed: boolean;
  supportSegmentsChecked: number;
  /** Smallest centreline distance from any support segment to any part wall on its layer (null: no supports). */
  minClearance: number | null;
  requiredGap: number;
  violationCount: number;
  /** First 50 violations (violationCount is the true total). */
  violations: SupportClearanceViolation[];
}

function segmentsTouch(a: Point2, b: Point2, c: Point2, d: Point2): boolean {
  const orient = (p: Point2, q: Point2, r: Point2) => (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]);
  const onSegment = (p: Point2, q: Point2, r: Point2) => Math.min(p[0], q[0]) - 1e-12 <= r[0] && r[0] <= Math.max(p[0], q[0]) + 1e-12
    && Math.min(p[1], q[1]) - 1e-12 <= r[1] && r[1] <= Math.max(p[1], q[1]) + 1e-12;
  const d1 = orient(c, d, a);
  const d2 = orient(c, d, b);
  const d3 = orient(a, b, c);
  const d4 = orient(a, b, d);
  if (((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0))) return true;
  return (d1 === 0 && onSegment(c, d, a)) || (d2 === 0 && onSegment(c, d, b)) || (d3 === 0 && onSegment(a, b, c)) || (d4 === 0 && onSegment(a, b, d));
}

/**
 * INDEPENDENT check of a plan's supports against the SLICE (not the planner's own clipping): every support
 * segment on layer i must not intersect any wall of layer i, must not lie inside the part (even-odd), and
 * must keep its centreline ≥ supportXYGap from every wall. Uses exact segment/segment tests, not the
 * scanline arithmetic the planner used.
 */
export function verifySupportClearance(slice: SliceResult, plan: FdmPrintPlan): SupportClearanceVerification {
  const requiredGap = plan.options?.supportXYGap ?? 0;
  const violations: SupportClearanceViolation[] = [];
  let violationCount = 0;
  let checked = 0;
  let minClearance: number | null = null;
  const tol = (value: number) => value * (1 - 1e-6) - 1e-9;
  plan.layers.forEach((layer, i) => {
    const loops = slice.layers[i]?.loops ?? [];
    const edges = loopsToEdges(loops);
    const inside = evenOddInside(loops);
    for (const path of layer.paths) {
      if (path.role !== 'support') continue;
      for (let k = 1; k < path.points.length; k += 1) {
        const a = path.points[k - 1];
        const b = path.points[k];
        checked += 1;
        let clearance = Infinity;
        let crosses = false;
        for (const [c, d] of edges) {
          if (segmentsTouch(a, b, c, d)) { crosses = true; clearance = 0; break; }
          // (pointSegmentDistance2 returns the distance itself, not its square.)
          clearance = Math.min(clearance, pointSegmentDistance2(a, c, d), pointSegmentDistance2(b, c, d), pointSegmentDistance2(c, a, b), pointSegmentDistance2(d, a, b));
        }
        const mid: Point2 = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
        const kind: SupportClearanceViolation['kind'] | null = crosses
          ? 'SUPPORT_CROSSES_PART_WALL'
          : inside(a) || inside(b) || inside(mid)
            ? 'SUPPORT_INSIDE_PART'
            : clearance < tol(requiredGap) ? 'SUPPORT_WITHIN_XY_GAP' : null;
        if (Number.isFinite(clearance)) minClearance = minClearance === null ? clearance : Math.min(minClearance, clearance);
        if (kind) {
          violationCount += 1;
          if (violations.length < 50) violations.push({ layer: i, kind, from: a, to: b, clearance: Number.isFinite(clearance) ? clearance : -1 });
        }
      }
    }
  });
  return { passed: violationCount === 0, supportSegmentsChecked: checked, minClearance, requiredGap, violationCount, violations };
}

export interface FdmGcodeProgram extends GcodeProgram {
  plan: FdmPrintPlan;
  /** Filament actually commanded on extruding moves (sum of positive E with XY motion), as emitted. */
  extrudedFilamentMm: number;
  arcFit: { arcs: number; lines: number; maxDeviation: number };
}

/** Emit FDM G-code from a plan: M83 relative E, retract + z-hop on long travels, optional arcs. */
export function emitFdmGcode(plan: FdmPrintPlan): FdmGcodeProgram {
  if (!plan.ok || !plan.extrusion) throw new Error(`GCODE_EMIT_REFUSED: print plan not ok (${plan.reason ?? plan.state})`);
  const o = plan.options;
  const ePerMm = plan.extrusion.ePerMm;
  const [ox, oy] = plan.bedOffset;
  const header = plan.mode === 'perimeters-only'
    ? '; Solomon planar slicer — perimeters only (SIMULATION/PLAN artifact; never sent to a machine)'
    : `; Solomon FDM slicer — perimeters=${o.perimeters} infill=${o.infillDensity} ${o.infillPattern} top=${o.topLayers} bottom=${o.bottomLayers} supports=${o.supports} (SIMULATION/PLAN artifact; never sent to a machine)`;
  const lines: string[] = [
    header,
    `; layers=${plan.layers.length} layer_height=${n(plan.layerHeight)} line_width=${n(o.lineWidth)} nozzle=${n(o.nozzleDiameter)} filament=${n(o.filamentDiameter)}`,
    `; extrusion model=${plan.extrusion.model} bead_area=${plan.extrusion.beadAreaMm2.toFixed(6)} e_per_mm=${ePerMm.toFixed(6)}${o.arcTolerance > 0 ? ` arc_tolerance=${n(o.arcTolerance)}` : ''}`,
    'G21 ; millimetres',
    'G90 ; absolute positioning',
    'M83 ; relative extrusion',
    'G92 E0',
  ];
  let extruded = 0;
  let arcs = 0;
  let straight = 0;
  let maxDeviation = 0;
  let pos: Point2 | null = null;
  for (const layer of plan.layers) {
    lines.push(`; layer ${layer.index} Z${n(layer.printZ)}`);
    if (plan.mode === 'perimeters-only') {
      // Legacy program shape: hop, travel, drop, then the loop — kept byte-compatible in structure.
      for (const path of layer.paths) {
        const pts = path.points.map(([x, y]) => [x + ox, y + oy] as Point2);
        lines.push(`G0 Z${n(layer.printZ + o.zHop)} F${n(o.travelFeed)}`);
        lines.push(`G0 X${n(pts[0][0])} Y${n(pts[0][1])}`);
        lines.push(`G1 Z${n(layer.printZ)} F${n(o.travelFeed)}`);
        for (let i = 1; i < pts.length; i += 1) {
          const e = Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]) * ePerMm;
          extruded += Number(e.toFixed(5));
          straight += 1;
          lines.push(`G1 X${n(pts[i][0])} Y${n(pts[i][1])} E${e.toFixed(5)} F${n(o.printFeed)}`);
        }
      }
      continue;
    }
    lines.push(`G0 Z${n(layer.printZ + o.zHop)} F${n(o.travelFeed)}`);
    let hopped = true;
    for (const path of layer.paths) {
      const pts = path.points.map(([x, y]) => [x + ox, y + oy] as Point2);
      if (pts.length < 2) continue;
      const travel = pos ? Math.hypot(pts[0][0] - pos[0], pts[0][1] - pos[1]) : Infinity;
      const retract = o.retractLength > 0 && travel > o.retractMinTravel;
      if (retract) lines.push(`G1 E${(-o.retractLength).toFixed(5)} F${n(o.retractFeed)}`);
      if (retract && !hopped) { lines.push(`G0 Z${n(layer.printZ + o.zHop)} F${n(o.travelFeed)}`); hopped = true; }
      lines.push(`G0 X${n(pts[0][0])} Y${n(pts[0][1])} F${n(o.travelFeed)}`);
      if (hopped) { lines.push(`G1 Z${n(layer.printZ)} F${n(o.travelFeed)}`); hopped = false; }
      if (retract) lines.push(`G1 E${o.retractLength.toFixed(5)} F${n(o.retractFeed)}`);
      const fit = fitArcs(pts, o.arcTolerance);
      arcs += fit.arcs;
      straight += fit.lines;
      maxDeviation = Math.max(maxDeviation, fit.maxDeviation);
      let from = pts[0];
      for (const segment of fit.segments) {
        const e = segmentLength(from, segment) * ePerMm;
        extruded += Number(e.toFixed(5));
        lines.push(`${segmentWords(from, segment)} E${e.toFixed(5)} F${n(o.printFeed)}`);
        from = segment.to;
      }
      pos = from;
    }
  }
  const topZ = plan.layers.length ? plan.layers[plan.layers.length - 1].printZ : 0;
  lines.push(`G0 Z${n(topZ + 5)}`, 'M104 S0', 'M140 S0');
  return { ...program(lines), plan, extrudedFilamentMm: extruded, arcFit: { arcs, lines: straight, maxDeviation } };
}

/** Slice → plan → G-code. mode 'perimeters-only' reproduces the legacy perimeter program. */
export function emitPrinterGcode(slice: SliceResult, options: PrinterGcodeOptions = {}): FdmGcodeProgram {
  if (!slice.ok || !slice.bounds) throw new Error(`GCODE_EMIT_REFUSED: slice not ok (${slice.reason ?? slice.state})`);
  const plan = planFdmPrint(slice, options);
  if (!plan.ok) throw new Error(`GCODE_EMIT_REFUSED: ${plan.state}: ${plan.reason ?? ''}`);
  return emitFdmGcode(plan);
}

export interface PrinterVerification {
  passed: boolean;
  parseErrors: number;
  extrudingMoves: number;
  extrusionWithinBed: boolean;
  layerMonotonic: boolean;
  maxExtrudeZ: number | null;
  /** Sum of positive E on moves with XY motion (filament mm). */
  filamentMm: number;
  /** Sum of every E word (retractions cancel their un-retractions ⇒ ≈ filamentMm). */
  netE: number;
  /** Every extruding move's E / path-length matches ePerMm (when supplied). */
  eRatioConsistent: boolean | null;
  arcMoves: number;
  issues: string[];
}

/** Verify a printer program by round-tripping it through parseGcode (arcs by their exact extents). */
export function verifyPrinterGcode(
  text: string,
  expect: { bedMin: Point2; bedMax: Point2; maxZ: number; ePerMm?: number },
): PrinterVerification {
  const parsed = parseGcode(text);
  const issues: string[] = [];
  const eps = 1e-6;
  const extruding = parsed.moves.filter((m) => m.type === 'feed' && (m.extrude ?? 0) > 0 && m.length > 1e-9);
  const within = extruding.every((m) => {
    const e = moveExtents(m);
    return e.min[0] >= expect.bedMin[0] - eps && e.max[0] <= expect.bedMax[0] + eps && e.min[1] >= expect.bedMin[1] - eps && e.max[1] <= expect.bedMax[1] + eps && e.max[2] <= expect.maxZ + eps;
  });
  if (!within) issues.push('EXTRUSION_OUTSIDE_BED_OR_ABOVE_MAX_Z');
  let monotonic = true;
  let lastZ = -Infinity;
  for (const m of extruding) {
    if (m.to[2] < lastZ - eps || Math.abs(m.from[2] - m.to[2]) > eps) monotonic = false;
    lastZ = Math.max(lastZ, m.to[2]);
  }
  if (!monotonic) issues.push('EXTRUSION_NOT_LAYER_MONOTONIC');
  const filamentMm = extruding.reduce((s, m) => s + (m.extrude ?? 0), 0);
  const netE = parsed.moves.reduce((s, m) => s + (m.extrude ?? 0), 0);
  let eRatioConsistent: boolean | null = null;
  if (expect.ePerMm !== undefined) {
    eRatioConsistent = extruding.every((m) => Math.abs((m.extrude ?? 0) - m.length * expect.ePerMm!) <= 1e-5 + 5e-4 * expect.ePerMm! + 1e-6 * m.length);
    if (!eRatioConsistent) issues.push('E_VALUE_NOT_PROPORTIONAL_TO_PATH_LENGTH');
  }
  if (parsed.errors.length) issues.push('PARSE_ERRORS');
  if (extruding.length === 0) issues.push('NO_EXTRUSION');
  return {
    passed: issues.length === 0,
    parseErrors: parsed.errors.length,
    extrudingMoves: extruding.length,
    extrusionWithinBed: within,
    layerMonotonic: monotonic,
    maxExtrudeZ: extruding.length ? Math.max(...extruding.map((m) => m.to[2])) : null,
    filamentMm,
    netE,
    eRatioConsistent,
    arcMoves: parsed.arcMoves,
    issues,
  };
}
