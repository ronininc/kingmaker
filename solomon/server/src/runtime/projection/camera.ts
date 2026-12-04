// CAMERAS: orthographic / perspective projection matrices, lookAt, and the technical-drawing presets
// (axonometric and oblique) as view matrices.
//
// Two spaces, kept apart on purpose:
//   - VIEW space (lookAt, the presets below): x right, y up, z toward the viewer. The camera looks down -Z,
//     so a point is NEARER the viewer the LARGER its z. Orthographic drawing views read x,y straight off it.
//   - NDC (orthographic(), perspective(); OpenGL convention): x,y,z in [-1, 1], near plane = -1, far plane = +1,
//     so there depth grows with distance.
// projectPoint3 returns whichever the matrix produces — it does not flip the sign for you.
//
// Axonometric presets are pure rotations (yaw about the vertical axis, then pitch about the horizontal one);
// feed them to an orthographic matrix or read x,y directly. Oblique presets are shears of view space: the
// front face (the XY plane) keeps its true shape and the depth axis recedes at an angle.

import {
  cross, dot, mat4Multiply, mat4Point, normalize, rotationX, rotationY, ZERO_LENGTH,
  type Mat4, type Vec3,
} from './vec.js';

export function orthographic(left: number, right: number, bottom: number, top: number, near: number, far: number): number[] {
  if (right === left || top === bottom || far === near) throw new RangeError('projection: orthographic volume has zero extent');
  return [
    2 / (right - left), 0, 0, -(right + left) / (right - left),
    0, 2 / (top - bottom), 0, -(top + bottom) / (top - bottom),
    0, 0, -2 / (far - near), -(far + near) / (far - near),
    0, 0, 0, 1,
  ];
}

export function perspective(fovYRad: number, aspect: number, near: number, far: number): number[] {
  if (!(fovYRad > 0 && fovYRad < Math.PI)) throw new RangeError('projection: perspective fov must be in (0, π) radians');
  if (!(aspect > 0)) throw new RangeError('projection: perspective aspect must be positive');
  if (!(near > 0 && far > near)) throw new RangeError('projection: perspective needs 0 < near < far');
  const f = 1 / Math.tan(fovYRad / 2);
  return [
    f / aspect, 0, 0, 0,
    0, f, 0, 0,
    0, 0, (far + near) / (near - far), (2 * far * near) / (near - far),
    0, 0, -1, 0,
  ];
}

/**
 * The rotation that turns world axes into view axes for a camera looking from `from` toward the origin:
 * view z = direction to the viewer, view x = right, view y = up. No translation — drawings only need
 * direction, and lookAt() adds the translation when a camera position matters.
 */
export function viewRotation(from: Vec3, up: Vec3 = [0, 1, 0]): number[] {
  const z = normalize(from, 'view direction');
  const xRaw = cross(up, z);
  if (!(Math.hypot(...xRaw) > ZERO_LENGTH)) throw new RangeError('projection: up vector is parallel to the view direction');
  const x = normalize(xRaw);
  const y = cross(z, x);
  return [x[0], x[1], x[2], 0, y[0], y[1], y[2], 0, z[0], z[1], z[2], 0, 0, 0, 0, 1];
}

export function lookAt(eye: Vec3, target: Vec3, up: Vec3 = [0, 1, 0]): number[] {
  const rot = viewRotation([eye[0] - target[0], eye[1] - target[1], eye[2] - target[2]], up);
  const x: Vec3 = [rot[0], rot[1], rot[2]], y: Vec3 = [rot[4], rot[5], rot[6]], z: Vec3 = [rot[8], rot[9], rot[10]];
  rot[3] = -dot(x, eye);
  rot[7] = -dot(y, eye);
  rot[11] = -dot(z, eye);
  return rot;
}

export type StandardView = 'front' | 'back' | 'left' | 'right' | 'top' | 'bottom';

const STANDARD_VIEWS: Record<StandardView, { from: Vec3; up: Vec3 }> = {
  front: { from: [0, 0, 1], up: [0, 1, 0] },
  back: { from: [0, 0, -1], up: [0, 1, 0] },
  right: { from: [1, 0, 0], up: [0, 1, 0] },
  left: { from: [-1, 0, 0], up: [0, 1, 0] },
  // Looking down, the part's back edge is at the top of the page; looking up, its front edge is.
  top: { from: [0, 1, 0], up: [0, 0, -1] },
  bottom: { from: [0, -1, 0], up: [0, 0, 1] },
};

/** The six orthographic drawing views as view rotations (x,y of the result is the drawing). */
export function standardView(name: StandardView): number[] {
  const v = STANDARD_VIEWS[name];
  return viewRotation(v.from, v.up);
}

// ── axonometric ──

/** arctan(1/√2) ≈ 35.264°: the pitch at which all three axes foreshorten equally. */
export const ISOMETRIC_PITCH = Math.atan(1 / Math.SQRT2);

/**
 * Isometric projection draws each unit axis 0.816 long; isometric DRAWINGS (what draftsmen and game art use)
 * scale that back up so every axis is full length. Multiply x,y of an isometric() result by this for the latter.
 */
export const ISOMETRIC_DRAWING_SCALE = Math.sqrt(1.5);

/**
 * General axonometric view. `yaw` swings the camera from the front toward the +X side, `pitch` raises it above
 * the horizon: yaw = pitch = 0 is the front view. Unequal foreshortening on all three axes = trimetric.
 */
export function trimetric(yaw: number, pitch: number): number[] {
  return mat4Multiply(rotationX(pitch), rotationY(-yaw));
}

/** 45° yaw, then the arctan(1/√2) pitch: the three unit axes land equal in length, 120° apart on screen. */
export function isometric(): number[] {
  return trimetric(Math.PI / 4, ISOMETRIC_PITCH);
}

/** 45° yaw leaves the X and Z axes foreshortened equally; `angle` is the pitch and sets how much Y differs. */
export function dimetric(angle: number): number[] {
  return trimetric(Math.PI / 4, angle);
}

// ── oblique ──

/**
 * Oblique shear: the XY plane is drawn true; the receding axis (-Z, away from the viewer) is drawn at
 * `angle` above horizontal with length `recede` per unit of depth. Depth keeps its view-space meaning.
 */
export function oblique(recede: number, angle = Math.PI / 4): number[] {
  return [
    1, 0, -recede * Math.cos(angle), 0,
    0, 1, -recede * Math.sin(angle), 0,
    0, 0, 1, 0,
    0, 0, 0, 1,
  ];
}

/** Cavalier: receding axis at full scale. */
export function cavalier(angle = Math.PI / 4): number[] {
  return oblique(1, angle);
}

/** Cabinet: receding axis at half scale, which reads as less distorted. */
export function cabinet(angle = Math.PI / 4): number[] {
  return oblique(0.5, angle);
}

// ── projecting points ──

export interface Projected {
  x: number;
  y: number;
  /** z after the matrix (and the perspective divide, if any). See the header for which way "near" points. */
  depth: number;
}

export function projectPoint3(matrix: Mat4, p: Vec3): Projected {
  const [x, y, z, w] = mat4Point(matrix, p);
  if (w === 1) return { x, y, depth: z }; // affine matrices (rotations, shears, orthographic) are exactly w = 1
  if (!(w > ZERO_LENGTH)) throw new RangeError('projection: point is on or behind the camera plane');
  return { x: x / w, y: y / w, depth: z / w };
}
