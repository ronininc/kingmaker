/**
 * Fabrication Manifold adapter — headless-reliable CAD/CSG lane.
 *
 * WHY THIS EXISTS
 * OpenSCAD is a desktop GUI application. Run headless on a host without a GL /
 * display context it can hang indefinitely (this host cannot even return from
 * `openscad --version`). Manifold (elalish/manifold, Apache-2.0) is a
 * deterministic, guaranteed-manifold CSG geometry kernel distributed for
 * JavaScript as the `manifold-3d` WebAssembly package. It runs *in-process*
 * with no subprocess, no GPU and no display, so it physically cannot hang the
 * way a headless native CAD binary does — the ideal permissive headless engine.
 *
 * DIRECTION / GOVERNANCE
 * This adapter only READS local geometry math and WRITES a mesh artifact to the
 * governed fabrication preview directory. It performs no network I/O and makes
 * no manufacturing-readiness claim. It is PREFERRED over OpenSCAD only when the
 * `manifold-3d` package is actually installed; OpenSCAD remains the fallback.
 *
 * ACTIVE: `manifold-3d` is installed, so detectManifoldAdapter() reports
 * AVAILABLE and both generateManifoldEnclosure() and the general
 * generateManifoldSpec() interpreter run the WASM kernel in-process. If the
 * package is ever removed, detection degrades truthfully to CONFIG_HOLD and the
 * engine falls back to the (bounded, health-probed) OpenSCAD lane.
 *
 * BOUNDED BY CONSTRUCTION
 * generateManifoldSpec() accepts a small, declarative CSG spec (primitives,
 * transforms, booleans, extrude/revolve). It FAILS CLOSED on any unknown op,
 * CLAMPS every dimension into a safe range, and CAPS the spec byte size
 * (64 KB, mirroring the fabrication worker's stdin bound), the operation count,
 * the tree depth, and per-node child/polygon counts — so an arbitrary or hostile
 * spec can neither DoS the kernel nor coax it into emitting non-manifold garbage.
 */
import { createRequire } from 'node:module';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { collectingArtifactReads, recordArtifactRead, existsSync as artifactExists } from './artifact-read-tracker.js';
import path from 'node:path';
import { getFabricationPreviewDir, safeTenantSegment } from '../utils/runtime-paths.js';

const nodeRequire = createRequire(import.meta.url);

export interface ManifoldAdapterStatus {
  id: 'manifold';
  label: string;
  available: boolean;
  packagePath: string | null;
  state: 'AVAILABLE' | 'CONFIG_HOLD';
  role: string;
  license: 'Apache-2.0';
  reason?: string;
}

let detectionCache: ManifoldAdapterStatus | null = null;

/** Detect whether the Apache-2.0 `manifold-3d` WASM engine is installed. Cached, never executes WASM. */
export function detectManifoldAdapter(): ManifoldAdapterStatus {
  // A live inventory must observe additions/removals, including after an earlier cached miss.
  const observing = collectingArtifactReads();
  if (observing) {
    for (const root of nodeRequire.resolve.paths('manifold-3d') ?? []) {
      recordArtifactRead(path.join(root, 'manifold-3d', 'package.json'));
      recordArtifactRead(path.join(root, 'manifold-3d', 'manifold.js'));
    }
  }
  if (detectionCache && !observing) return detectionCache;
  const base: Omit<ManifoldAdapterStatus, 'available' | 'packagePath' | 'state' | 'reason'> = {
    id: 'manifold',
    label: 'Manifold (manifold-3d WASM)',
    role: 'Headless-reliable deterministic CSG solid generation and STL export (no subprocess, no GPU/display)',
    license: 'Apache-2.0',
  };
  // Pure module resolution — does not load or run the WASM binary, so it cannot hang.
  // manifold-3d publishes an ESM-only "exports" map (no "require" condition on the bare
  // specifier), so a CJS require.resolve() of the bare specifier fails even when the
  // package is correctly installed and fully usable via dynamic import(). Try the bare
  // specifier first (older/CJS-compatible releases), then fall back to the "./manifold.js"
  // subpath, which the exports map exposes unconditionally and which is exactly what
  // generateManifoldEnclosure/generateGeometryFromPrompt actually `import()` at runtime.
  let lastError: Error | null = null;
  for (const specifier of ['manifold-3d', 'manifold-3d/manifold.js']) {
    try {
      const packagePath = nodeRequire.resolve(specifier);
      if (!artifactExists(packagePath)) throw new Error('MANIFOLD_RESOLVED_ARTIFACT_MISSING');
      detectionCache = { ...base, available: true, packagePath, state: 'AVAILABLE' };
      return detectionCache;
    } catch (error) {
      lastError = error as Error;
    }
  }
  detectionCache = {
    ...base,
    available: false,
    packagePath: null,
    state: 'CONFIG_HOLD',
    reason: `MANIFOLD_NOT_INSTALLED (run: npm install manifold-3d) — ${lastError?.message ?? 'unknown resolution error'}`.slice(0, 240),
  };
  return detectionCache;
}

/** Machine-readable recommendation embedded in OpenSCAD failure responses so the honest degrade path is actionable. */
export function manifoldRecommendation() {
  const detection = detectManifoldAdapter();
  return {
    engine: 'manifold-3d',
    upstream: 'elalish/manifold',
    license: 'Apache-2.0' as const,
    runtime: 'in-process WebAssembly (no subprocess, no GPU/display — cannot hang headlessly)',
    installCommand: 'npm install manifold-3d',
    rationale:
      'Deterministic, guaranteed-manifold CSG kernel that renders headless in Node via WASM. Unlike OpenSCAD it needs no GL/display context, so it fails-fast rather than hanging on headless hosts. STEP/BREP still belongs to FreeCAD/CadQuery; this is the STL/solid lane.',
    available: detection.available,
    state: detection.state,
    ...(detection.reason ? { reason: detection.reason } : {}),
  };
}

function boundedMm(value: unknown, name: string, min: number, max: number): number {
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed < min || parsed > max) throw new Error(`${name} must be between ${min} and ${max} millimeters`);
  return Math.round(parsed * 1000) / 1000;
}

function sha256(file: string): string { return `sha256:${createHash('sha256').update(readFileSync(file)).digest('hex')}`; }

export interface ManifoldMeshLike {
  numProp?: number;
  numVert?: number;
  vertProperties: ArrayLike<number>;
  triVerts: ArrayLike<number>;
}

/** Largest finite magnitude representable as an IEEE-754 32-bit float. STL vertex coords are Float32. */
const FLOAT32_MAX = 3.4028234663852886e38;

/**
 * Guard the DERIVED mesh coordinates before an STL is written. Input dimensions are
 * clamped, but cumulative transforms (e.g. nested `scale` up to SCALE_MAX per level,
 * SPEC_MAX_DEPTH deep) can push a vertex past the Float32 range or to a non-finite
 * value. writeBinaryStl's writeFloatLE would silently coerce those to ±Infinity/NaN,
 * yet the result would still be reported watertight:true. Reject the build instead so
 * no infinity-bearing STL is ever emitted. Throws a plain Error (a genuine build
 * failure, mapped to FAILED by callers), NOT a SpecRejectedError.
 */
export function assertFiniteMeshCoords(mesh: ManifoldMeshLike): void {
  const verts = mesh.vertProperties;
  const stride = mesh.numProp && mesh.numProp >= 3
    ? mesh.numProp
    : (mesh.numVert ? Math.max(3, Math.floor(verts.length / mesh.numVert)) : 3);
  const vertCount = mesh.numVert ?? Math.floor(verts.length / stride);
  for (let v = 0; v < vertCount; v += 1) {
    for (let axis = 0; axis < 3; axis += 1) {
      const coord = Number(verts[v * stride + axis]);
      if (!Number.isFinite(coord) || Math.abs(coord) > FLOAT32_MAX) {
        throw new Error('MANIFOLD_COORD_OUT_OF_RANGE');
      }
    }
  }
}

/** Write a real binary STL from a Manifold mesh. Computes per-triangle facet normals. */
export function writeBinaryStl(filePath: string, mesh: ManifoldMeshLike): number {
  const verts = mesh.vertProperties;
  const tris = mesh.triVerts;
  const triCount = Math.floor(tris.length / 3);
  const stride = mesh.numProp && mesh.numProp >= 3
    ? mesh.numProp
    : (mesh.numVert ? Math.max(3, Math.floor(verts.length / mesh.numVert)) : 3);
  const px = (v: number, axis: number): number => Number(verts[v * stride + axis]);
  const buffer = Buffer.alloc(84 + triCount * 50);
  buffer.write('Solomon Manifold CSG — manifold-3d Apache-2.0 headless STL'.padEnd(80).slice(0, 80), 0, 80, 'ascii');
  buffer.writeUInt32LE(triCount, 80);
  let offset = 84;
  for (let t = 0; t < triCount; t += 1) {
    const a = Number(tris[t * 3]); const b = Number(tris[t * 3 + 1]); const c = Number(tris[t * 3 + 2]);
    const ax = px(a, 0); const ay = px(a, 1); const az = px(a, 2);
    const bx = px(b, 0); const by = px(b, 1); const bz = px(b, 2);
    const cx = px(c, 0); const cy = px(c, 1); const cz = px(c, 2);
    // Facet normal = normalize((b-a) x (c-a))
    const ux = bx - ax; const uy = by - ay; const uz = bz - az;
    const vx = cx - ax; const vy = cy - ay; const vz = cz - az;
    let nx = uy * vz - uz * vy; let ny = uz * vx - ux * vz; let nz = ux * vy - uy * vx;
    const len = Math.hypot(nx, ny, nz);
    if (len > 0) { nx /= len; ny /= len; nz /= len; } else { nx = 0; ny = 0; nz = 0; }
    buffer.writeFloatLE(nx, offset); buffer.writeFloatLE(ny, offset + 4); buffer.writeFloatLE(nz, offset + 8);
    buffer.writeFloatLE(ax, offset + 12); buffer.writeFloatLE(ay, offset + 16); buffer.writeFloatLE(az, offset + 20);
    buffer.writeFloatLE(bx, offset + 24); buffer.writeFloatLE(by, offset + 28); buffer.writeFloatLE(bz, offset + 32);
    buffer.writeFloatLE(cx, offset + 36); buffer.writeFloatLE(cy, offset + 40); buffer.writeFloatLE(cz, offset + 44);
    buffer.writeUInt16LE(0, offset + 48);
    offset += 50;
  }
  writeFileSync(filePath, buffer);
  return triCount;
}

// ──────────────────────────────────────────────────────────────────────────────
// Bounded spec → CSG interpreter
// ──────────────────────────────────────────────────────────────────────────────

/** A single node in the declarative CSG spec. Every accepted op is enumerated here. */
export type Vec3Spec = [number, number, number];
export type Vec2Spec = [number, number];
export type FabricationSpecNode =
  | { op: 'cube'; size: Vec3Spec | number; center?: boolean }
  | { op: 'sphere'; radius: number; segments?: number }
  | { op: 'cylinder'; height: number; radius: number; radiusTop?: number; segments?: number; center?: boolean }
  | { op: 'translate'; offset: Vec3Spec; shape: FabricationSpecNode }
  | { op: 'rotate'; degrees: Vec3Spec; shape: FabricationSpecNode }
  | { op: 'scale'; factor: Vec3Spec | number; shape: FabricationSpecNode }
  | { op: 'union'; shapes: FabricationSpecNode[] }
  | { op: 'subtract'; shapes: FabricationSpecNode[] }
  | { op: 'intersect'; shapes: FabricationSpecNode[] }
  | { op: 'extrude'; polygon: Vec2Spec[]; height: number; center?: boolean }
  | { op: 'revolve'; polygon: Vec2Spec[]; segments?: number; degrees?: number };

/** The set of ops the interpreter will build. Anything else FAILS CLOSED. */
const KNOWN_OPS = new Set<string>([
  'cube', 'sphere', 'cylinder',
  'translate', 'rotate', 'scale',
  'union', 'subtract', 'intersect',
  'extrude', 'revolve',
]);

// Safety bounds. These CAP resource use so an arbitrary spec cannot DoS the kernel.
const SPEC_MAX_BYTES = 64_000;     // serialized-spec cap — mirrors the fabrication worker's stdin bound
const SPEC_MAX_OPS = 512;          // total node count across the whole tree
const SPEC_MAX_DEPTH = 64;         // recursion depth
const SPEC_MAX_CHILDREN = 64;      // children of a single boolean node
const SPEC_MAX_POLY_POINTS = 512;  // vertices in an extrude/revolve profile
// Aggregate tessellation budget. Node count alone does NOT bound kernel work: a spec can stay under
// SPEC_MAX_OPS while packing hundreds of spheres at SEG_MAX (each ~O(seg^2) triangles) combined
// through nested booleans, monopolizing the synchronous render. This caps the ESTIMATED total
// triangle count across all primitives (computed from CLAMPED args, pre-kernel).
const MAX_AGGREGATE_TRIANGLES = 2_000_000;
// Dimensional clamps (millimeters / degrees / unitless).
const DIM_MIN = 0.001;
const DIM_MAX = 2000;
const COORD_ABS_MAX = 100_000;     // translate offsets may be negative but are bounded
const ROT_ABS_MAX = 100_000;       // rotation in degrees
const SCALE_MIN = 1e-4;
const SCALE_MAX = 10_000;
const SEG_MIN = 8;
const SEG_MAX = 256;
const SEG_DEFAULT = 32;
const DEG_MIN = 1;
const DEG_MAX = 360;

/** Thrown for a spec the interpreter refuses to build. Distinguished from a genuine kernel error so callers report REJECTED, not FAILED. */
export class SpecRejectedError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = 'SpecRejectedError';
    this.code = code;
  }
}

function isObject(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

/** Finite + clamp into [min, max]. Non-finite input FAILS CLOSED (garbage is never silently coerced to 0). */
function clampFinite(value: unknown, name: string, min: number, max: number): number {
  const n = Number(value);
  if (!Number.isFinite(n)) throw new SpecRejectedError('NON_FINITE_VALUE', `${name} must be a finite number`);
  return Math.min(max, Math.max(min, n));
}

function clampDim(value: unknown, name: string): number { return clampFinite(value, name, DIM_MIN, DIM_MAX); }
function clampCoord(value: unknown, name: string): number { return clampFinite(value, name, -COORD_ABS_MAX, COORD_ABS_MAX); }
function clampRot(value: unknown, name: string): number { return clampFinite(value, name, -ROT_ABS_MAX, ROT_ABS_MAX); }
function clampScaleComponent(value: unknown, name: string): number { return clampFinite(value, name, SCALE_MIN, SCALE_MAX); }
function clampSegments(value: unknown): number {
  if (value === undefined || value === null) return SEG_DEFAULT;
  return Math.round(clampFinite(value, 'segments', SEG_MIN, SEG_MAX));
}
function clampDegrees(value: unknown): number {
  if (value === undefined || value === null) return DEG_MAX;
  return clampFinite(value, 'degrees', DEG_MIN, DEG_MAX);
}

/** Read a Vec3 of dimensions from a number (uniform) or a [x,y,z] triple. */
function readDimVec3(value: unknown, name: string): [number, number, number] {
  if (typeof value === 'number') { const d = clampDim(value, name); return [d, d, d]; }
  if (Array.isArray(value) && value.length === 3) {
    return [clampDim(value[0], `${name}.x`), clampDim(value[1], `${name}.y`), clampDim(value[2], `${name}.z`)];
  }
  throw new SpecRejectedError('BAD_VECTOR', `${name} must be a number or a [x,y,z] triple`);
}

function readCoordVec3(value: unknown, name: string): [number, number, number] {
  if (Array.isArray(value) && value.length === 3) {
    return [clampCoord(value[0], `${name}.x`), clampCoord(value[1], `${name}.y`), clampCoord(value[2], `${name}.z`)];
  }
  throw new SpecRejectedError('BAD_VECTOR', `${name} must be a [x,y,z] triple`);
}

function readRotVec3(value: unknown, name: string): [number, number, number] {
  if (Array.isArray(value) && value.length === 3) {
    return [clampRot(value[0], `${name}.x`), clampRot(value[1], `${name}.y`), clampRot(value[2], `${name}.z`)];
  }
  throw new SpecRejectedError('BAD_VECTOR', `${name} must be a [x,y,z] triple of degrees`);
}

function readScaleVec3(value: unknown, name: string): [number, number, number] {
  if (typeof value === 'number') { const s = clampScaleComponent(value, name); return [s, s, s]; }
  if (Array.isArray(value) && value.length === 3) {
    return [clampScaleComponent(value[0], `${name}.x`), clampScaleComponent(value[1], `${name}.y`), clampScaleComponent(value[2], `${name}.z`)];
  }
  throw new SpecRejectedError('BAD_VECTOR', `${name} must be a positive number or a [x,y,z] triple`);
}

/** Read + clamp a 2D profile for extrude/revolve. Caps the vertex count and requires a real ring. */
function readPolygon(value: unknown, name: string): Array<[number, number]> {
  if (!Array.isArray(value) || value.length < 3) throw new SpecRejectedError('BAD_POLYGON', `${name} must have at least 3 points`);
  if (value.length > SPEC_MAX_POLY_POINTS) throw new SpecRejectedError('POLYGON_TOO_LARGE', `${name} exceeds ${SPEC_MAX_POLY_POINTS} points`);
  return value.map((point, i) => {
    if (!Array.isArray(point) || point.length !== 2) throw new SpecRejectedError('BAD_POLYGON', `${name}[${i}] must be a [x,y] pair`);
    return [clampCoord(point[0], `${name}[${i}].x`), clampCoord(point[1], `${name}[${i}].y`)] as [number, number];
  });
}

/**
 * Pre-flight, kernel-free validation: enforce the op allow-list, node count, tree
 * depth, and per-node child bounds. Runs BEFORE any WASM allocation so a hostile
 * spec is rejected without touching the geometry kernel. Returns the op count.
 */
function assertSpecEnvelope(root: unknown): { root: FabricationSpecNode; opCount: number } {
  let serialized: string;
  try { serialized = JSON.stringify(root); } catch { throw new SpecRejectedError('SPEC_UNSERIALIZABLE', 'spec is not JSON-serializable'); }
  if (!serialized || serialized === 'null' || serialized === 'undefined') throw new SpecRejectedError('SPEC_EMPTY', 'spec is empty');
  if (serialized.length > SPEC_MAX_BYTES) throw new SpecRejectedError('SPEC_TOO_LARGE', `spec exceeds the ${SPEC_MAX_BYTES}-byte cap`);

  const counter = { n: 0 };
  let triangleCost = 0;
  // Mirror clampSegments EXACTLY: a provided value clamps to [SEG_MIN, SEG_MAX]; an OMITTED value
  // renders at SEG_DEFAULT (not SEG_MAX), so an ordinary default-resolution spec is not over-charged
  // and falsely rejected. A hostile `segments` value still cannot inflate the estimate past SEG_MAX.
  const segEstimate = (n: Record<string, unknown>): number => {
    const raw = (n as { segments?: unknown }).segments;
    if (raw === undefined || raw === null) return SEG_DEFAULT;
    const s = Number(raw);
    return Number.isFinite(s) && s > 0 ? Math.round(Math.min(Math.max(s, SEG_MIN), SEG_MAX)) : SEG_DEFAULT;
  };
  const walk = (node: unknown, depth: number): void => {
    if (depth > SPEC_MAX_DEPTH) throw new SpecRejectedError('SPEC_DEPTH_EXCEEDED', `spec nesting exceeds depth ${SPEC_MAX_DEPTH}`);
    if (!isObject(node)) throw new SpecRejectedError('BAD_NODE', 'each spec node must be an object');
    const op = node.op;
    if (typeof op !== 'string' || !KNOWN_OPS.has(op)) throw new SpecRejectedError('UNKNOWN_OP', `unknown or missing op: ${JSON.stringify(op)}`);
    counter.n += 1;
    if (counter.n > SPEC_MAX_OPS) throw new SpecRejectedError('SPEC_OPS_EXCEEDED', `spec exceeds the ${SPEC_MAX_OPS}-operation cap`);
    if (op === 'translate' || op === 'rotate' || op === 'scale') {
      walk(node.shape, depth + 1);
    } else if (op === 'union' || op === 'subtract' || op === 'intersect') {
      const shapes = node.shapes;
      if (!Array.isArray(shapes) || shapes.length < 1) throw new SpecRejectedError('EMPTY_BOOLEAN', `${op} requires at least one shape`);
      if (shapes.length > SPEC_MAX_CHILDREN) throw new SpecRejectedError('TOO_MANY_CHILDREN', `${op} exceeds ${SPEC_MAX_CHILDREN} children`);
      for (const child of shapes) walk(child, depth + 1);
    } else {
      // Leaf primitive — accumulate its ESTIMATED tessellation cost so the whole spec is held to an
      // aggregate triangle budget, not just a node count (a sphere is ~O(seg^2), so many sub-cap
      // spheres can still overwhelm the synchronous kernel).
      if (op === 'sphere') triangleCost += segEstimate(node) * segEstimate(node);
      else if (op === 'cylinder') triangleCost += 4 * segEstimate(node);
      else if (op === 'cube') triangleCost += 12;
      else if (op === 'extrude' || op === 'revolve') {
        const poly = Array.isArray((node as { polygon?: unknown }).polygon) ? (node as { polygon: unknown[] }).polygon.length : SPEC_MAX_POLY_POINTS;
        const clampedPoly = Math.min(Math.max(poly, 3), SPEC_MAX_POLY_POINTS);
        triangleCost += (op === 'revolve' ? segEstimate(node) : 2) * clampedPoly;
      }
      if (triangleCost > MAX_AGGREGATE_TRIANGLES) {
        throw new SpecRejectedError('SPEC_COMPLEXITY_EXCEEDED', `spec exceeds the ${MAX_AGGREGATE_TRIANGLES.toLocaleString()}-triangle aggregate complexity budget`);
      }
    }
  };
  walk(root, 0);
  return { root: root as FabricationSpecNode, opCount: counter.n };
}

/** Minimal structural view of the manifold-3d instance surface the interpreter uses. */
interface ManifoldInstance {
  translate(v: [number, number, number]): ManifoldInstance;
  rotate(v: [number, number, number]): ManifoldInstance;
  scale(v: [number, number, number]): ManifoldInstance;
  add(other: ManifoldInstance): ManifoldInstance;
  subtract(other: ManifoldInstance): ManifoldInstance;
  intersect(other: ManifoldInstance): ManifoldInstance;
  getMesh(): ManifoldMeshLike;
  volume(): number;
  surfaceArea(): number;
  genus(): number;
  numTri(): number;
  isEmpty(): boolean;
  status(): string;
  delete?(): void;
}
interface ManifoldStatic {
  cube(size: [number, number, number] | number, center?: boolean): ManifoldInstance;
  sphere(radius: number, segments?: number): ManifoldInstance;
  cylinder(height: number, radiusLow: number, radiusHigh?: number, circularSegments?: number, center?: boolean): ManifoldInstance;
  extrude(polygons: Array<Array<[number, number]>>, height: number): ManifoldInstance;
  revolve(polygons: Array<Array<[number, number]>>, circularSegments?: number, revolveDegrees?: number): ManifoldInstance;
}
interface ManifoldToplevelLike { setup(): void; Manifold: ManifoldStatic }

/** Load + initialise the WASM toplevel. Kept as a variable specifier so TypeScript does not hard-require the optional package at compile time. */
async function loadManifoldToplevel(): Promise<ManifoldToplevelLike> {
  const specifier = 'manifold-3d';
  const mod = (await import(specifier)) as { default: () => Promise<ManifoldToplevelLike> };
  const top = await mod.default();
  top.setup();
  return top;
}

/**
 * Recursively build a Manifold from a validated spec node. Every intermediate
 * manifold is pushed onto `disposables` so the caller can free the WASM memory
 * (manifold instances are NOT garbage-collected). Dimensions are clamped here;
 * the op allow-list was already enforced by assertSpecEnvelope.
 */
function buildManifold(node: FabricationSpecNode, M: ManifoldStatic, disposables: ManifoldInstance[], depth: number): ManifoldInstance {
  if (depth > SPEC_MAX_DEPTH) throw new SpecRejectedError('SPEC_DEPTH_EXCEEDED', `spec nesting exceeds depth ${SPEC_MAX_DEPTH}`);
  const track = (m: ManifoldInstance): ManifoldInstance => { disposables.push(m); return m; };

  switch (node.op) {
    case 'cube': {
      const size = readDimVec3((node as { size: unknown }).size, 'cube.size');
      return track(M.cube(size, (node as { center?: boolean }).center === true));
    }
    case 'sphere': {
      const radius = clampDim((node as { radius: unknown }).radius, 'sphere.radius');
      return track(M.sphere(radius, clampSegments((node as { segments?: unknown }).segments)));
    }
    case 'cylinder': {
      const height = clampDim((node as { height: unknown }).height, 'cylinder.height');
      const radius = clampDim((node as { radius: unknown }).radius, 'cylinder.radius');
      const rawTop = (node as { radiusTop?: unknown }).radiusTop;
      const radiusTop = rawTop === undefined || rawTop === null ? radius : clampDim(rawTop, 'cylinder.radiusTop');
      const segments = clampSegments((node as { segments?: unknown }).segments);
      return track(M.cylinder(height, radius, radiusTop, segments, (node as { center?: boolean }).center === true));
    }
    case 'translate': {
      const child = buildManifold((node as { shape: FabricationSpecNode }).shape, M, disposables, depth + 1);
      const offset = readCoordVec3((node as { offset: unknown }).offset, 'translate.offset');
      return track(child.translate(offset));
    }
    case 'rotate': {
      const child = buildManifold((node as { shape: FabricationSpecNode }).shape, M, disposables, depth + 1);
      const degrees = readRotVec3((node as { degrees: unknown }).degrees, 'rotate.degrees');
      return track(child.rotate(degrees));
    }
    case 'scale': {
      const child = buildManifold((node as { shape: FabricationSpecNode }).shape, M, disposables, depth + 1);
      const factor = readScaleVec3((node as { factor: unknown }).factor, 'scale.factor');
      return track(child.scale(factor));
    }
    case 'union':
    case 'subtract':
    case 'intersect': {
      const shapes = (node as { shapes: FabricationSpecNode[] }).shapes;
      if (!Array.isArray(shapes) || shapes.length < 1) throw new SpecRejectedError('EMPTY_BOOLEAN', `${node.op} requires at least one shape`);
      let acc = buildManifold(shapes[0], M, disposables, depth + 1);
      for (let i = 1; i < shapes.length; i += 1) {
        const next = buildManifold(shapes[i], M, disposables, depth + 1);
        const combined = node.op === 'union' ? acc.add(next) : node.op === 'subtract' ? acc.subtract(next) : acc.intersect(next);
        acc = track(combined);
      }
      return acc;
    }
    case 'extrude': {
      const polygon = readPolygon((node as { polygon: unknown }).polygon, 'extrude.polygon');
      const height = clampDim((node as { height: unknown }).height, 'extrude.height');
      const solid = track(M.extrude([polygon], height)); // Manifold wants Polygons (a list of rings), not one ring
      if ((node as { center?: boolean }).center === true) return track(solid.translate([0, 0, -height / 2]));
      return solid;
    }
    case 'revolve': {
      const polygon = readPolygon((node as { polygon: unknown }).polygon, 'revolve.polygon');
      const segments = clampSegments((node as { segments?: unknown }).segments);
      const degrees = clampDegrees((node as { degrees?: unknown }).degrees);
      return track(M.revolve([polygon], segments, degrees)); // Polygons = list of rings, not one ring
    }
    default: {
      // Unreachable: assertSpecEnvelope already rejected unknown ops. Defence in depth.
      throw new SpecRejectedError('UNKNOWN_OP', `unknown op: ${JSON.stringify((node as { op?: unknown }).op)}`);
    }
  }
}

interface SpecMeshMetrics {
  triangles: number;
  vertices: number;
  volume: number;
  surfaceArea: number;
  genus: number;
  status: string;
  watertight: boolean;
  opCount: number;
}

/**
 * Validate → build → mesh → write. Throws SpecRejectedError for a spec the
 * interpreter refuses (fail-closed), or a plain Error for a genuine kernel/IO
 * failure. Only returns after a real STL with >0 triangles exists on disk.
 */
async function renderSpecToStl(specRoot: unknown, stlPath: string): Promise<SpecMeshMetrics> {
  const { root, opCount } = assertSpecEnvelope(specRoot);
  const top = await loadManifoldToplevel();
  const disposables: ManifoldInstance[] = [];
  try {
    const solid = buildManifold(root, top.Manifold, disposables, 0);
    // manifold-3d@3.5.x returns the STRING 'NoError'; also accept the numeric enum success value (0)
    // so a version whose status() yields the ManifoldError enum instead of a string is read correctly.
    const rawStatus = solid.status() as unknown;
    const status = rawStatus === 0 ? 'NoError' : String(rawStatus);
    if (status !== 'NoError') throw new Error(`MANIFOLD_STATUS_${status}`);
    if (solid.isEmpty() || solid.numTri() < 1) throw new Error('MANIFOLD_EMPTY_MESH');

    const mesh = solid.getMesh();
    if (!mesh || !mesh.triVerts || mesh.triVerts.length < 3) throw new Error('MANIFOLD_EMPTY_MESH');
    // Reject before write: an out-of-Float32-range or non-finite coordinate would be emitted as
    // ±Infinity/NaN by writeFloatLE while still being reported watertight. Fail CLOSED instead.
    assertFiniteMeshCoords(mesh);
    const triangles = writeBinaryStl(stlPath, mesh);
    if (!existsSync(stlPath) || statSync(stlPath).size < 134 || triangles < 1) throw new Error('MANIFOLD_STL_NOT_WRITTEN');

    const vertices = mesh.numVert ?? Math.floor(mesh.vertProperties.length / (mesh.numProp && mesh.numProp >= 3 ? mesh.numProp : 3));
    return {
      triangles,
      vertices,
      volume: solid.volume(),
      surfaceArea: solid.surfaceArea(),
      genus: solid.genus(),
      status,
      // Manifold guarantees a 2-manifold (watertight) result when status is NoError and the mesh is non-empty.
      watertight: status === 'NoError' && triangles > 0,
      opCount,
    };
  } finally {
    for (const item of disposables.reverse()) {
      try { item?.delete?.(); } catch { /* best-effort WASM disposal */ }
    }
  }
}

// The collision-safe path segment now lives in runtime-paths (the single source of truth shared by every
// fabrication write lane AND the import validator). Re-exported here so existing importers stay valid.
export { safeTenantSegment };

export interface ManifoldSpecInput {
  tenantId: string;
  artifactId: string;
  /** A FabricationSpecNode, or an envelope `{ root: FabricationSpecNode }`. Untrusted — bounded + fail-closed on build. */
  spec: unknown;
}

/**
 * General bounded spec → CSG entry point. Interprets a small declarative spec of
 * primitives, transforms, booleans, and extrude/revolve into a guaranteed-manifold
 * mesh, entirely in-process via Manifold WASM. Fails CLOSED: an unknown op, an
 * over-cap spec, or non-finite dimensions return ok:false (REJECTED) without ever
 * claiming a render; a genuine kernel error returns ok:false (FAILED). Only claims
 * success after a real STL with >0 triangles exists on disk. manufacturingReady:false.
 */
export async function generateManifoldSpec(input: ManifoldSpecInput): Promise<Record<string, unknown>> {
  const detection = detectManifoldAdapter();
  if (!detection.available) {
    return { ok: false, state: 'CONFIG_HOLD', reason: detection.reason ?? 'MANIFOLD_NOT_INSTALLED', adapter: detection };
  }

  const root = isObject(input.spec) && 'root' in input.spec && !('op' in input.spec)
    ? (input.spec as { root: unknown }).root
    : input.spec;

  const safeTenant = safeTenantSegment(input.tenantId, 'default', 80);
  const safeArtifact = safeTenantSegment(input.artifactId, 'spec', 100);
  const out = path.join(getFabricationPreviewDir(), safeTenant, safeArtifact, 'cad');
  mkdirSync(out, { recursive: true });
  const stl = path.join(out, 'model.stl');

  try {
    const metrics = await renderSpecToStl(root, stl);
    return {
      ok: true,
      state: 'PREVIEW_CAD_GENERATED',
      backend: 'manifold-wasm-spec-v1',
      engine: 'manifold-3d',
      license: 'Apache-2.0',
      units: 'millimeters',
      operations: metrics.opCount,
      meshMetrics: {
        vertices: metrics.vertices,
        triangles: metrics.triangles,
        volume: metrics.volume,
        surfaceArea: metrics.surfaceArea,
        genus: metrics.genus,
        watertight: metrics.watertight,
        manifold: true,
      },
      artifacts: [{ kind: 'STL_MESH', path: stl, hash: sha256(stl) }],
      manufacturingReady: false,
      disclosure:
        'Real deterministic CSG mesh generated in-process by a bounded Manifold (Apache-2.0) spec interpreter — no subprocess, GPU, or display (headless-safe). The spec is op-allow-listed, dimension-clamped, and size/op/depth-capped. Manufacturing readiness still requires tolerances, material, process, fastener, load, and human engineering validation.',
      adapter: detection,
    };
  } catch (error) {
    if (error instanceof SpecRejectedError) {
      // Bounded fail-closed: the spec was refused before/at build. Never a render claim.
      return { ok: false, state: 'REJECTED', reason: `${error.code}: ${error.message}`.slice(0, 300), adapter: detection };
    }
    // Genuine kernel/IO failure. Fail CLOSED — caller degrades to the OpenSCAD lane.
    return { ok: false, state: 'FAILED', reason: `MANIFOLD_RENDER_ERROR: ${(error as Error).message}`.slice(0, 500), adapter: detection };
  }
}

export interface ManifoldEnclosureInput {
  tenantId: string;
  artifactId: string;
  widthMm: unknown;
  depthMm: unknown;
  heightMm: unknown;
  wallMm: unknown;
}

/**
 * Generate a bounded hollow enclosure (outer box minus an inner box offset by the
 * wall thickness) entirely in-process via Manifold WASM — so it never hangs
 * headlessly. This is now expressed AS a CSG spec and rendered through the same
 * bounded interpreter as generateManifoldSpec (no hardcoded kernel calls). Fails
 * CLOSED: any WASM/render error returns ok:false so the caller degrades to OpenSCAD.
 * Only claims success after a real STL artifact with >0 triangles exists on disk.
 */
export async function generateManifoldEnclosure(input: ManifoldEnclosureInput): Promise<Record<string, unknown>> {
  const detection = detectManifoldAdapter();
  if (!detection.available) {
    return { ok: false, state: 'CONFIG_HOLD', reason: detection.reason ?? 'MANIFOLD_NOT_INSTALLED', adapter: detection };
  }
  // Dimension validation throws on invalid input (route maps that to 400 INVALID_SPECIFICATION) — intentional, not caught.
  const width = boundedMm(input.widthMm, 'width', 5, 2000);
  const depth = boundedMm(input.depthMm, 'depth', 5, 2000);
  const height = boundedMm(input.heightMm, 'height', 5, 2000);
  const wall = boundedMm(input.wallMm, 'wall thickness', 0.4, Math.min(width, depth, height) / 3);

  const safeTenant = safeTenantSegment(input.tenantId, 'default', 80);
  const safeArtifact = safeTenantSegment(input.artifactId, 'enclosure', 100);
  const out = path.join(getFabricationPreviewDir(), safeTenant, safeArtifact, 'cad');
  mkdirSync(out, { recursive: true });
  const stl = path.join(out, 'enclosure.stl');

  // Outer box minus an inner box offset up by the wall thickness — identical geometry to the
  // previous hardcoded cube.subtract(cube), now declared as a spec the interpreter builds.
  const enclosureSpec: FabricationSpecNode = {
    op: 'subtract',
    shapes: [
      { op: 'cube', size: [width, depth, height], center: true },
      { op: 'translate', offset: [0, 0, wall], shape: { op: 'cube', size: [width - wall * 2, depth - wall * 2, height], center: true } },
    ],
  };

  try {
    const metrics = await renderSpecToStl(enclosureSpec, stl);
    return {
      ok: true,
      // No PNG: headless Manifold produces geometry, not a rasterised image (that would need a GL renderer).
      state: 'PREVIEW_CAD_GENERATED',
      backend: 'manifold-wasm-enclosure-v1',
      engine: 'manifold-3d',
      license: 'Apache-2.0',
      units: 'millimeters',
      dimensions: { width, depth, height, wall },
      meshMetrics: {
        vertices: metrics.vertices,
        triangles: metrics.triangles,
        volume: metrics.volume,
        surfaceArea: metrics.surfaceArea,
        genus: metrics.genus,
        watertight: metrics.watertight,
        manifold: true,
      },
      artifacts: [{ kind: 'STL_MESH', path: stl, hash: sha256(stl) }],
      manufacturingReady: false,
      disclosure:
        'Real deterministic CSG mesh generated in-process by Manifold (Apache-2.0) with no subprocess, GPU, or display — headless-safe. Manufacturing readiness still requires tolerances, material, process, fastener, load, and human engineering validation.',
      adapter: detection,
    };
  } catch (error) {
    if (error instanceof SpecRejectedError) {
      return { ok: false, state: 'FAILED', reason: `MANIFOLD_SPEC_REJECTED ${error.code}: ${error.message}`.slice(0, 300), adapter: detection };
    }
    // Fail CLOSED — never claim a render that did not happen. Caller degrades to the OpenSCAD lane.
    return { ok: false, state: 'FAILED', reason: `MANIFOLD_RENDER_ERROR: ${(error as Error).message}`.slice(0, 500), adapter: detection };
  }
}
