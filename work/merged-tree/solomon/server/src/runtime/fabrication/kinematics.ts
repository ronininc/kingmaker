// Pure-TypeScript serial-chain kinematics for the fabrication → robotics spine.
//
// Standard (distal) Denavit–Hartenberg chains with revolute or prismatic joints and hard
// joint limits; forward kinematics; the 6×n geometric Jacobian; and a damped-least-squares
// (Levenberg–Marquardt adaptive damping) inverse-kinematics solver with deterministic,
// seeded restarts. No Python, no native deps, no network — this replaces the venv-only
// Pinocchio/IKPy lane for the plan/simulate path on an 8GB machine.
//
// HONESTY CONTRACT: the IK solver never claims a solution it did not reach. Every result
// carries the measured position + orientation residual and an explicit status:
//   CONVERGED     — residual is within tolerance (the solution is real, re-checked by FK);
//   UNREACHABLE   — did not converge AND the target lies beyond the chain's provable reach bound;
//   NOT_CONVERGED — did not converge although the target may be reachable (limits/local minima).

import { createSeededRng } from './seeded-rng.js';

export type Vec3 = [number, number, number];
/** Row-major 4×4 homogeneous transform. */
export type Mat4 = number[];
/** Row-major 3×3 rotation. */
export type Mat3 = number[];

export type JointType = 'revolute' | 'prismatic';

/**
 * One standard-DH joint: T_i = Rz(theta) · Tz(d) · Tx(a) · Rx(alpha).
 * For a revolute joint q is added to `theta`; for a prismatic joint q is added to `d`.
 */
export interface DhJoint {
  name?: string;
  type: JointType;
  a: number;
  alpha: number;
  d: number;
  theta: number;
  /** Hard joint limits (rad for revolute, length units for prismatic). */
  min: number;
  max: number;
  /** Optional per-joint velocity / acceleration limits (used by trajectory + sim). */
  vMax?: number;
  aMax?: number;
  /** Collision capsule radius of the link that FOLLOWS this joint (length units). */
  linkRadius?: number;
  /** Optional jerk limit (rad/s³ or units/s³) — enforced by the S-curve profile and the sim. */
  jMax?: number;
  /** Optional actuator limit: N·m (revolute) or N (prismatic). Checked by the sim against RNEA torques. */
  tauMax?: number;
  /** Link inertial for the link that FOLLOWS this joint (see dynamics.ts): mass in kg … */
  mass?: number;
  /** … centre of mass in the link's own DH frame i (chain length units) … */
  com?: Vec3;
  /** … and the 3×3 row-major inertia about the COM, in frame i, kg·m². */
  inertia?: number[];
}

export interface KinematicChain {
  name: string;
  joints: DhJoint[];
  /** Optional base transform (world ← frame 0). Identity when omitted. */
  base?: Mat4;
  /** Optional tool transform (frame n ← tool). Identity when omitted. */
  tool?: Mat4;
  units?: 'm' | 'mm';
  /** Optional point-mass payload at the tool point (com offset in the tool frame, chain units). */
  payload?: { mass: number; com?: Vec3 };
  /**
   * Link-capsule pairs exempt from the self-collision check (e.g. gripper fingers that are MEANT to
   * touch). Indices are capsule link numbers (1..n, n+1 = tool segment). Adjacent links are always exempt.
   */
  allowedCollisionPairs?: Array<[number, number]>;
}

/** Bounded so an adversarial spec cannot make FK/IK/planning unbounded on an 8GB box. */
export const MAX_CHAIN_JOINTS = 16;

export function identity4(): Mat4 {
  return [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
}

export function multiply4(a: Mat4, b: Mat4): Mat4 {
  const out = new Array<number>(16).fill(0);
  for (let r = 0; r < 4; r += 1) {
    for (let c = 0; c < 4; c += 1) {
      let sum = 0;
      for (let k = 0; k < 4; k += 1) sum += a[r * 4 + k] * b[k * 4 + c];
      out[r * 4 + c] = sum;
    }
  }
  return out;
}

export function translation(m: Mat4): Vec3 {
  return [m[3], m[7], m[11]];
}

export function rotationOf(m: Mat4): Mat3 {
  return [m[0], m[1], m[2], m[4], m[5], m[6], m[8], m[9], m[10]];
}

/** The standard-DH link transform for joint parameters (theta, d, a, alpha). */
export function dhTransform(theta: number, d: number, a: number, alpha: number): Mat4 {
  const ct = Math.cos(theta), st = Math.sin(theta), ca = Math.cos(alpha), sa = Math.sin(alpha);
  return [
    ct, -st * ca, st * sa, a * ct,
    st, ct * ca, -ct * sa, a * st,
    0, sa, ca, d,
    0, 0, 0, 1,
  ];
}

export function validateChain(chain: KinematicChain): string[] {
  const problems: string[] = [];
  if (!chain || !Array.isArray(chain.joints) || chain.joints.length === 0) return ['CHAIN_HAS_NO_JOINTS'];
  if (chain.joints.length > MAX_CHAIN_JOINTS) problems.push(`CHAIN_TOO_LONG_MAX_${MAX_CHAIN_JOINTS}`);
  chain.joints.forEach((joint, index) => {
    if (joint.type !== 'revolute' && joint.type !== 'prismatic') problems.push(`JOINT_${index}_TYPE_INVALID`);
    for (const key of ['a', 'alpha', 'd', 'theta', 'min', 'max'] as const) {
      if (!Number.isFinite(joint[key])) problems.push(`JOINT_${index}_${key.toUpperCase()}_NOT_FINITE`);
    }
    if (joint.min > joint.max) problems.push(`JOINT_${index}_LIMITS_INVERTED`);
    if (joint.vMax !== undefined && !(joint.vMax > 0)) problems.push(`JOINT_${index}_VMAX_INVALID`);
    if (joint.aMax !== undefined && !(joint.aMax > 0)) problems.push(`JOINT_${index}_AMAX_INVALID`);
    if (joint.linkRadius !== undefined && !(joint.linkRadius >= 0)) problems.push(`JOINT_${index}_LINK_RADIUS_INVALID`);
    if (joint.jMax !== undefined && !(joint.jMax > 0)) problems.push(`JOINT_${index}_JMAX_INVALID`);
    if (joint.tauMax !== undefined && !(joint.tauMax > 0)) problems.push(`JOINT_${index}_TAUMAX_INVALID`);
    if (joint.mass !== undefined && !(Number.isFinite(joint.mass) && joint.mass >= 0)) problems.push(`JOINT_${index}_MASS_INVALID`);
    if (joint.com !== undefined && !(Array.isArray(joint.com) && joint.com.length === 3 && joint.com.every(Number.isFinite))) problems.push(`JOINT_${index}_COM_INVALID`);
    if (joint.inertia !== undefined && !(Array.isArray(joint.inertia) && joint.inertia.length === 9 && joint.inertia.every(Number.isFinite))) problems.push(`JOINT_${index}_INERTIA_INVALID`);
  });
  if (chain.payload !== undefined && !(chain.payload && Number.isFinite(chain.payload.mass) && chain.payload.mass >= 0)) problems.push('PAYLOAD_INVALID');
  if (chain.allowedCollisionPairs !== undefined) {
    const links = chain.joints.length + 1;
    if (!Array.isArray(chain.allowedCollisionPairs) || chain.allowedCollisionPairs.length > 256
      || !chain.allowedCollisionPairs.every((pair) => Array.isArray(pair) && pair.length === 2 && pair.every((k) => Number.isInteger(k) && k >= 1 && k <= links))) {
      problems.push('ALLOWED_COLLISION_PAIRS_INVALID');
    }
  }
  for (const [label, m] of [['BASE', chain.base], ['TOOL', chain.tool]] as const) {
    if (m !== undefined && (!Array.isArray(m) || m.length !== 16 || !m.every(Number.isFinite))) problems.push(`${label}_TRANSFORM_INVALID`);
  }
  return problems;
}

export function withinJointLimits(chain: KinematicChain, q: number[], tolerance = 1e-9): boolean {
  return q.length === chain.joints.length
    && chain.joints.every((joint, i) => Number.isFinite(q[i]) && q[i] >= joint.min - tolerance && q[i] <= joint.max + tolerance);
}

export function clampToLimits(chain: KinematicChain, q: number[]): number[] {
  return chain.joints.map((joint, i) => Math.min(joint.max, Math.max(joint.min, q[i])));
}

export interface ForwardKinematicsResult {
  /** frames[0] = base (world ← frame 0); frames[i] = world ← frame i after joint i. */
  frames: Mat4[];
  /** world ← tool. */
  endEffector: Mat4;
  position: Vec3;
  rotation: Mat3;
}

export function forwardKinematics(chain: KinematicChain, q: number[]): ForwardKinematicsResult {
  if (q.length !== chain.joints.length) throw new Error(`FK_DOF_MISMATCH: chain has ${chain.joints.length} joints, q has ${q.length}`);
  const frames: Mat4[] = [chain.base ? [...chain.base] : identity4()];
  let current = frames[0];
  chain.joints.forEach((joint, i) => {
    const theta = joint.type === 'revolute' ? joint.theta + q[i] : joint.theta;
    const d = joint.type === 'prismatic' ? joint.d + q[i] : joint.d;
    current = multiply4(current, dhTransform(theta, d, joint.a, joint.alpha));
    frames.push(current);
  });
  const endEffector = chain.tool ? multiply4(current, chain.tool) : current;
  return { frames, endEffector, position: translation(endEffector), rotation: rotationOf(endEffector) };
}

function cross(a: Vec3, b: Vec3): Vec3 {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
}

/**
 * Geometric Jacobian (6 × n, rows = [vx vy vz wx wy wz]) at the tool point. Joint i moves
 * about / along z_{i-1} (the z axis of the frame BEFORE it, per standard DH).
 */
export function geometricJacobian(chain: KinematicChain, q: number[]): number[][] {
  const fk = forwardKinematics(chain, q);
  const pe = fk.position;
  const jac: number[][] = Array.from({ length: 6 }, () => new Array<number>(chain.joints.length).fill(0));
  chain.joints.forEach((joint, i) => {
    const frame = fk.frames[i];
    const z: Vec3 = [frame[2], frame[6], frame[10]];
    const p = translation(frame);
    if (joint.type === 'revolute') {
      const v = cross(z, [pe[0] - p[0], pe[1] - p[1], pe[2] - p[2]]);
      jac[0][i] = v[0]; jac[1][i] = v[1]; jac[2][i] = v[2];
      jac[3][i] = z[0]; jac[4][i] = z[1]; jac[5][i] = z[2];
    } else {
      jac[0][i] = z[0]; jac[1][i] = z[1]; jac[2][i] = z[2];
    }
  });
  return jac;
}

/** Solve A x = b by Gaussian elimination with partial pivoting (A is small + square). */
export function solveLinear(aIn: number[][], bIn: number[]): number[] | null {
  const n = bIn.length;
  const a = aIn.map((row) => [...row]);
  const b = [...bIn];
  for (let col = 0; col < n; col += 1) {
    let pivot = col;
    for (let r = col + 1; r < n; r += 1) if (Math.abs(a[r][col]) > Math.abs(a[pivot][col])) pivot = r;
    if (Math.abs(a[pivot][col]) < 1e-14) return null;
    [a[col], a[pivot]] = [a[pivot], a[col]];
    [b[col], b[pivot]] = [b[pivot], b[col]];
    for (let r = col + 1; r < n; r += 1) {
      const factor = a[r][col] / a[col][col];
      if (factor === 0) continue;
      for (let c = col; c < n; c += 1) a[r][c] -= factor * a[col][c];
      b[r] -= factor * b[col];
    }
  }
  const x = new Array<number>(n).fill(0);
  for (let r = n - 1; r >= 0; r -= 1) {
    let sum = b[r];
    for (let c = r + 1; c < n; c += 1) sum -= a[r][c] * x[c];
    x[r] = sum / a[r][r];
  }
  return x;
}

/**
 * Provable upper bound on how far the tool point can be from the base origin:
 * Σ|a_i| + max|d_i| (over the prismatic range) + |tool offset| (triangle inequality).
 */
export function maxReachBound(chain: KinematicChain): number {
  let reach = 0;
  for (const joint of chain.joints) {
    reach += Math.abs(joint.a);
    reach += joint.type === 'prismatic'
      ? Math.max(Math.abs(joint.d + joint.min), Math.abs(joint.d + joint.max))
      : Math.abs(joint.d);
  }
  if (chain.tool) reach += Math.hypot(chain.tool[3], chain.tool[7], chain.tool[11]);
  return reach;
}

export interface IkTarget {
  position: Vec3;
  /** Optional row-major 3×3 target orientation. Position-only IK when omitted. */
  rotation?: Mat3;
}

export interface IkOptions {
  initial?: number[];
  maxIterations?: number;
  restarts?: number;
  seed?: number;
  positionTolerance?: number;
  orientationTolerance?: number;
}

export type IkStatus = 'CONVERGED' | 'NOT_CONVERGED' | 'UNREACHABLE';

export interface IkResult {
  status: IkStatus;
  converged: boolean;
  q: number[];
  positionResidual: number;
  orientationResidual: number;
  iterations: number;
  restartsUsed: number;
  withinLimits: boolean;
  reachBound: number;
  targetDistanceFromBase: number;
  disclosure: string;
}

/** Orientation error (axis-angle-like) taking current → desired: ½ Σ c_k × d_k. */
function orientationError(current: Mat3, desired: Mat3): Vec3 {
  let e: Vec3 = [0, 0, 0];
  for (let col = 0; col < 3; col += 1) {
    const c: Vec3 = [current[col], current[3 + col], current[6 + col]];
    const d: Vec3 = [desired[col], desired[3 + col], desired[6 + col]];
    const x = cross(c, d);
    e = [e[0] + 0.5 * x[0], e[1] + 0.5 * x[1], e[2] + 0.5 * x[2]];
  }
  return e;
}

/** Rotation-angle distance between two rotations (radians), robust to the cross-product blind spot at π. */
export function rotationAngleBetween(a: Mat3, b: Mat3): number {
  // trace(Aᵀ B) = 1 + 2 cos θ
  let trace = 0;
  for (let r = 0; r < 3; r += 1) for (let c = 0; c < 3; c += 1) trace += a[r * 3 + c] * b[r * 3 + c];
  return Math.acos(Math.min(1, Math.max(-1, (trace - 1) / 2)));
}

interface ErrorState { e: number[]; pos: number; ori: number; norm: number }

function poseError(chain: KinematicChain, q: number[], target: IkTarget, weight: number): ErrorState {
  const fk = forwardKinematics(chain, q);
  const ep: Vec3 = [target.position[0] - fk.position[0], target.position[1] - fk.position[1], target.position[2] - fk.position[2]];
  const pos = Math.hypot(ep[0], ep[1], ep[2]);
  if (!target.rotation) return { e: ep, pos, ori: 0, norm: pos };
  const eo = orientationError(fk.rotation, target.rotation);
  const ori = rotationAngleBetween(fk.rotation, target.rotation);
  const e = [ep[0], ep[1], ep[2], weight * eo[0], weight * eo[1], weight * eo[2]];
  return { e, pos, ori, norm: Math.hypot(pos, weight * ori) };
}

/**
 * Damped-least-squares IK: Δq = Jᵀ (J Jᵀ + λ² I)⁻¹ e, with Levenberg–Marquardt adaptive λ,
 * a per-step joint-motion clamp, hard joint-limit clamping, and deterministic seeded restarts.
 */
export function solveInverseKinematics(chain: KinematicChain, target: IkTarget, options: IkOptions = {}): IkResult {
  const n = chain.joints.length;
  const reachBound = maxReachBound(chain);
  const base = chain.base ? translation(chain.base) : [0, 0, 0];
  const targetDistanceFromBase = Math.hypot(target.position[0] - base[0], target.position[1] - base[1], target.position[2] - base[2]);
  const scale = Math.max(reachBound, 1e-6);
  const posTol = options.positionTolerance ?? Math.max(1e-9, 1e-6 * scale);
  const oriTol = options.orientationTolerance ?? 1e-5;
  const maxIterations = Math.min(Math.max(1, Math.floor(options.maxIterations ?? 400)), 5000);
  const restarts = Math.min(Math.max(0, Math.floor(options.restarts ?? 12)), 64);
  const rng = createSeededRng(options.seed ?? 1);
  // Weight orientation error into length units so position and orientation are commensurate.
  const weight = scale;
  const rows = target.rotation ? 6 : 3;

  const midpoint = chain.joints.map((joint) => (joint.min + joint.max) / 2);
  let best: { q: number[]; err: ErrorState } | null = null;
  let totalIterations = 0;
  let restartsUsed = 0;

  for (let attempt = 0; attempt <= restarts; attempt += 1) {
    let q = attempt === 0
      ? clampToLimits(chain, options.initial && options.initial.length === n ? options.initial : midpoint)
      : chain.joints.map((joint) => joint.min + rng() * (joint.max - joint.min));
    restartsUsed = attempt;
    let err = poseError(chain, q, target, weight);
    let lambda = 0.1 * scale;
    for (let iter = 0; iter < maxIterations; iter += 1) {
      totalIterations += 1;
      if (err.pos <= posTol && err.ori <= oriTol) break;
      const jFull = geometricJacobian(chain, q);
      const jac = jFull.slice(0, rows).map((row, r) => (r >= 3 ? row.map((value) => value * weight) : row));
      // A = J Jᵀ + λ² I  (rows × rows)
      const a: number[][] = Array.from({ length: rows }, (_, r) => Array.from({ length: rows }, (_, c) => {
        let sum = 0;
        for (let k = 0; k < n; k += 1) sum += jac[r][k] * jac[c][k];
        return r === c ? sum + lambda * lambda : sum;
      }));
      const y = solveLinear(a, err.e.slice(0, rows));
      if (!y) { lambda *= 4; continue; }
      let dq = Array.from({ length: n }, (_, k) => {
        let sum = 0;
        for (let r = 0; r < rows; r += 1) sum += jac[r][k] * y[r];
        return sum;
      });
      const maxStep = Math.max(...dq.map(Math.abs));
      if (maxStep > 0.5) dq = dq.map((value) => (value * 0.5) / maxStep);
      const candidate = clampToLimits(chain, q.map((value, k) => value + dq[k]));
      const candidateErr = poseError(chain, candidate, target, weight);
      if (candidateErr.norm < err.norm) {
        q = candidate;
        err = candidateErr;
        lambda = Math.max(lambda * 0.4, 1e-9);
      } else {
        lambda = Math.min(lambda * 3, 1e6 * scale);
        if (lambda >= 1e6 * scale) break; // stalled (local minimum / joint limit)
      }
    }
    if (!best || err.norm < best.err.norm) best = { q, err };
    if (err.pos <= posTol && err.ori <= oriTol) break;
  }

  const final = best as { q: number[]; err: ErrorState };
  // Re-check the answer by an independent FK evaluation — the status rests on this, not on the loop.
  const recheck = poseError(chain, final.q, target, weight);
  const converged = recheck.pos <= posTol && recheck.ori <= oriTol;
  const beyondReach = targetDistanceFromBase > reachBound + posTol;
  const status: IkStatus = converged ? 'CONVERGED' : beyondReach ? 'UNREACHABLE' : 'NOT_CONVERGED';
  return {
    status,
    converged,
    q: final.q,
    positionResidual: recheck.pos,
    orientationResidual: recheck.ori,
    iterations: totalIterations,
    restartsUsed,
    withinLimits: withinJointLimits(chain, final.q),
    reachBound,
    targetDistanceFromBase,
    disclosure: converged
      ? 'IK converged; the residual was re-measured by an independent FK evaluation.'
      : beyondReach
        ? `Target is ${targetDistanceFromBase.toFixed(6)} from the base but the chain's provable reach bound is ${reachBound.toFixed(6)}; no solution exists. The best-effort q is reported with its true residual, NOT as a solution.`
        : 'IK did not converge within the iteration/restart budget (joint limits or local minima). The best-effort q is reported with its true residual, NOT as a solution.',
  };
}

// ── Reference chains ─────────────────────────────────────────────────────────────

/** Uniform rod along the DH x axis of its own frame: COM at −l/2 (the frame sits at the link's END), I about the COM. */
function rodLinkInertial(mass: number, length: number, radius: number): { mass: number; com: Vec3; inertia: number[] } {
  const ixx = 0.5 * mass * radius * radius;
  const iyy = (mass * (3 * radius * radius + length * length)) / 12;
  return { mass, com: [-length / 2, 0, 0], inertia: [ixx, 0, 0, 0, iyy, 0, 0, 0, iyy] };
}

/**
 * Planar 2R arm in the XY plane: closed-form FK x = l1 c1 + l2 c12, y = l1 s1 + l2 s12.
 * Links are 1 kg uniform rods (r = 2 cm) with a 40 N·m actuator limit, so the sim can check torques.
 */
export function planarTwoLinkChain(l1 = 1, l2 = 1): KinematicChain {
  return {
    name: 'planar-2r',
    units: 'm',
    joints: [
      { name: 'shoulder', type: 'revolute', a: l1, alpha: 0, d: 0, theta: 0, min: -Math.PI, max: Math.PI, vMax: 2, aMax: 4, jMax: 40, linkRadius: 0.02, tauMax: 40, ...rodLinkInertial(1, l1, 0.02) },
      { name: 'elbow', type: 'revolute', a: l2, alpha: 0, d: 0, theta: 0, min: -Math.PI, max: Math.PI, vMax: 2, aMax: 4, jMax: 40, linkRadius: 0.02, tauMax: 40, ...rodLinkInertial(1, l2, 0.02) },
    ],
  };
}

/**
 * A UR5-class 6-DOF arm (standard DH, metres). Limits narrowed to ±2π like the real arm.
 * Link masses and centres of mass follow the UR5 DH dynamics table Universal Robots publishes;
 * actuator limits are the UR5 150/150/150/28/28/28 N·m. The inertia tensors are UNIFORM-CYLINDER
 * APPROXIMATIONS (UR does not publish them in DH frames) — adequate for a torque-limit screen, not
 * for model-based control.
 */
export function sixDofArmChain(): KinematicChain {
  const h = Math.PI / 2;
  const lim = 2 * Math.PI;
  const cylZ = (m: number, l: number, r: number): number[] => { const izz = 0.5 * m * r * r; const ixx = (m * (3 * r * r + l * l)) / 12; return [ixx, 0, 0, 0, ixx, 0, 0, 0, izz]; };
  const cylX = (m: number, l: number, r: number): number[] => { const ixx = 0.5 * m * r * r; const iyy = (m * (3 * r * r + l * l)) / 12; return [ixx, 0, 0, 0, iyy, 0, 0, 0, iyy]; };
  const joint = (name: string, a: number, alpha: number, d: number, vMax: number, aMax: number, linkRadius: number,
    tauMax: number, mass: number, com: Vec3, inertia: number[]): DhJoint => ({
    name, type: 'revolute', a, alpha, d, theta: 0, min: -lim, max: lim, vMax, aMax, jMax: aMax * 10, linkRadius, tauMax, mass, com, inertia,
  });
  return {
    name: 'six-dof-arm',
    units: 'm',
    joints: [
      joint('shoulder_pan', 0, h, 0.089159, 3.15, 6, 0.06, 150, 3.7, [0, -0.02561, 0.00193], cylZ(3.7, 0.089, 0.06)),
      joint('shoulder_lift', -0.425, 0, 0, 3.15, 6, 0.05, 150, 8.393, [0.2125, 0, 0.11336], cylX(8.393, 0.425, 0.05)),
      joint('elbow', -0.39225, 0, 0, 3.15, 6, 0.04, 150, 2.275, [0.15, 0, 0.0265], cylX(2.275, 0.392, 0.04)),
      joint('wrist_1', 0, h, 0.10915, 3.2, 8, 0.035, 28, 1.219, [0, -0.0018, 0.01634], cylZ(1.219, 0.109, 0.035)),
      joint('wrist_2', 0, -h, 0.09465, 3.2, 8, 0.035, 28, 1.219, [0, 0.0018, 0.01634], cylZ(1.219, 0.095, 0.035)),
      joint('wrist_3', 0, 0, 0.0823, 3.2, 8, 0.03, 28, 0.1879, [0, 0, -0.001159], cylZ(0.1879, 0.082, 0.03)),
    ],
  };
}
