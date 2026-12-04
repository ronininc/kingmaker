// VECTORS AND MATRICES for the axis-projection core. No dependencies, no randomness.
//
// Conventions used by every module in this folder:
//   - Right-handed coordinates, +Y up, +Z toward the viewer for the front view (the viewer looks down -Z).
//   - Points are column vectors and matrices are 4x4 ROW-major arrays: m[row * 4 + col], applied as M · v.
//   - Angles are radians.
//
// "Project a vector onto an axis" has three results worth keeping apart: the scalar length along the axis
// (scalarProjection), the vector component along it (vectorProjection) and what is left over (rejection).
// projectOntoPlane is the rejection from the plane's normal: the part of v that lies in the plane.

export type Vec2 = readonly [number, number];
export type Vec3 = readonly [number, number, number];
export type Vec4 = readonly [number, number, number, number];
/** 4x4, row-major, 16 numbers. */
export type Mat4 = readonly number[];

type Writable<T> = { -readonly [K in keyof T]: T[K] };
type AnyVec = Vec2 | Vec3 | Vec4;

/** Below this a vector is treated as zero-length (axes, normals, view directions). */
export const ZERO_LENGTH = 1e-12;

export function add<T extends AnyVec>(a: T, b: T): Writable<T> {
  return (a as readonly number[]).map((x, i) => x + b[i]) as unknown as Writable<T>;
}
export function sub<T extends AnyVec>(a: T, b: T): Writable<T> {
  return (a as readonly number[]).map((x, i) => x - b[i]) as unknown as Writable<T>;
}
export function scale<T extends AnyVec>(a: T, k: number): Writable<T> {
  return (a as readonly number[]).map((x) => x * k) as unknown as Writable<T>;
}
export function dot(a: readonly number[], b: readonly number[]): number {
  let s = 0;
  for (let i = 0; i < a.length; i++) s += a[i] * b[i];
  return s;
}
export function length(a: readonly number[]): number {
  return Math.sqrt(dot(a, a));
}
export function cross(a: Vec3, b: Vec3): [number, number, number] {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
}
export function normalize(a: Vec3, what = 'vector'): [number, number, number] {
  const l = length(a);
  if (!(l > ZERO_LENGTH)) throw new RangeError(`projection: cannot normalize a zero-length ${what}`);
  return [a[0] / l, a[1] / l, a[2] / l];
}

function requireNonZero(axis: readonly number[], what: string): number {
  const l = length(axis);
  if (!(l > ZERO_LENGTH)) throw new RangeError(`projection: cannot project onto a zero-length ${what}`);
  return l;
}

/** (v · a) / |a| — signed length of v along the axis. */
export function scalarProjection(v: AnyVec, axis: AnyVec): number {
  return dot(v, axis) / requireNonZero(axis, 'axis');
}

/** ((v · a) / (a · a)) a — the component of v that runs along the axis. */
export function vectorProjection<T extends AnyVec>(v: T, axis: T): Writable<T> {
  requireNonZero(axis, 'axis');
  return scale(axis, dot(v, axis) / dot(axis, axis));
}

/** v minus its projection: the component perpendicular to the axis. */
export function rejection<T extends AnyVec>(v: T, axis: T): Writable<T> {
  return sub(v, vectorProjection(v, axis) as unknown as T);
}

/** The part of v that lies in the plane through the origin with this normal (normal component removed). */
export function projectOntoPlane<T extends AnyVec>(v: T, normal: T): Writable<T> {
  requireNonZero(normal, 'normal');
  return rejection(v, normal);
}

// ── 4x4 matrices ──

export const IDENTITY4: Mat4 = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];

export function mat4Multiply(a: Mat4, b: Mat4): number[] {
  const out = new Array<number>(16).fill(0);
  for (let r = 0; r < 4; r++) {
    for (let c = 0; c < 4; c++) {
      let s = 0;
      for (let k = 0; k < 4; k++) s += a[r * 4 + k] * b[k * 4 + c];
      out[r * 4 + c] = s;
    }
  }
  return out;
}

export function mat4Apply(m: Mat4, v: Vec4): [number, number, number, number] {
  const out: [number, number, number, number] = [0, 0, 0, 0];
  for (let r = 0; r < 4; r++) out[r] = m[r * 4] * v[0] + m[r * 4 + 1] * v[1] + m[r * 4 + 2] * v[2] + m[r * 4 + 3] * v[3];
  return out;
}

/** Apply to a 3D point (w = 1). The result keeps w so a perspective matrix can divide by it. */
export function mat4Point(m: Mat4, p: Vec3): [number, number, number, number] {
  return mat4Apply(m, [p[0], p[1], p[2], 1]);
}

export function mat4Transpose(m: Mat4): number[] {
  const out = new Array<number>(16);
  for (let r = 0; r < 4; r++) for (let c = 0; c < 4; c++) out[c * 4 + r] = m[r * 4 + c];
  return out;
}

export function translation(x: number, y: number, z: number): number[] {
  return [1, 0, 0, x, 0, 1, 0, y, 0, 0, 1, z, 0, 0, 0, 1];
}

export function scaling(x: number, y: number, z: number): number[] {
  return [x, 0, 0, 0, 0, y, 0, 0, 0, 0, z, 0, 0, 0, 0, 1];
}

/** Right-handed rotation about +X: +Y turns toward +Z. */
export function rotationX(angle: number): number[] {
  const c = Math.cos(angle), s = Math.sin(angle);
  return [1, 0, 0, 0, 0, c, -s, 0, 0, s, c, 0, 0, 0, 0, 1];
}

/** Right-handed rotation about +Y: +Z turns toward +X. */
export function rotationY(angle: number): number[] {
  const c = Math.cos(angle), s = Math.sin(angle);
  return [c, 0, s, 0, 0, 1, 0, 0, -s, 0, c, 0, 0, 0, 0, 1];
}

/** Right-handed rotation about +Z: +X turns toward +Y. */
export function rotationZ(angle: number): number[] {
  const c = Math.cos(angle), s = Math.sin(angle);
  return [c, -s, 0, 0, s, c, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
}
