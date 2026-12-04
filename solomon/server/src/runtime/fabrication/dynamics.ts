// Rigid-body inverse dynamics for standard-DH serial chains — recursive Newton–Euler (RNEA).
//
// Given q, q̇, q̈ it returns the joint torques (revolute, N·m) / forces (prismatic, N) a rigid chain
// needs, including gravity, Coriolis/centrifugal and inertial terms. Everything is computed in the
// WORLD frame from the forward-kinematics frames, so the recursion is exactly the textbook one:
//
//   forward  (i = 1..n):  ω_i  = ω_{i−1} + q̇_i z_{i−1}                         (revolute; ω_i = ω_{i−1} for prismatic)
//                         ω̇_i  = ω̇_{i−1} + q̈_i z_{i−1} + q̇_i ω_{i−1} × z_{i−1}  (revolute; ω̇_i = ω̇_{i−1} for prismatic)
//                         a_i  = a_{i−1} + ω̇_i × r_i + ω_i × (ω_i × r_i)         r_i = o_i − o_{i−1}
//                                 (+ q̈_i z_{i−1} + 2 q̇_i ω_i × z_{i−1} for prismatic)
//                         a_ci = a_i + ω̇_i × s_i + ω_i × (ω_i × s_i)             s_i = c_i − o_i
//            with a_0 = −g (gravity folded in as a base acceleration).
//   backward (i = n..1):  f_i = f_{i+1} + m_i a_ci
//                         n_i = n_{i+1} + (c_i − o_{i−1}) × m_i a_ci + r_i × f_{i+1} + I_i ω̇_i + ω_i × (I_i ω_i)
//                         τ_i = n_i · z_{i−1} (revolute)   |   f_i · z_{i−1} (prismatic)
//
// Link inertials are declared on the DhJoint that PRECEDES the link: mass (kg), com (chain length
// units, in the link's own DH frame i) and inertia (kg·m², 3×3 about the COM, in frame i). Lengths in
// a 'mm' chain are converted to metres, so torques are always SI. An optional point-mass payload sits
// at the tool point (tool frame).
//
// HONEST SCOPE: rigid links only — no joint friction, motor/gear inertia (reflected rotor inertia),
// transmission compliance, link flexibility or contact forces. A chain without declared inertials is
// reported as NOT modelled; nothing is assumed.

import { forwardKinematics, translation, type KinematicChain, type Mat3, type Vec3 } from './kinematics.js';

export const STANDARD_GRAVITY: Vec3 = [0, 0, -9.80665];

export interface DynamicsOptions {
  /** Gravity in the world frame, m/s². Default [0, 0, −9.80665]. */
  gravity?: Vec3;
}

type V = Vec3;
const add = (a: V, b: V): V => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const sub = (a: V, b: V): V => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const scale = (a: V, s: number): V => [a[0] * s, a[1] * s, a[2] * s];
const dot = (a: V, b: V): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: V, b: V): V => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const mat3Vec = (m: Mat3, v: V): V => [m[0] * v[0] + m[1] * v[1] + m[2] * v[2], m[3] * v[0] + m[4] * v[1] + m[5] * v[2], m[6] * v[0] + m[7] * v[1] + m[8] * v[2]];

/** R I Rᵀ (inertia expressed in a rotated frame). */
function rotateInertia(r: Mat3, inertia: Mat3): Mat3 {
  const out = new Array<number>(9).fill(0);
  for (let i = 0; i < 3; i += 1) {
    for (let j = 0; j < 3; j += 1) {
      let sum = 0;
      for (let k = 0; k < 3; k += 1) for (let l = 0; l < 3; l += 1) sum += r[i * 3 + k] * inertia[k * 3 + l] * r[j * 3 + l];
      out[i * 3 + j] = sum;
    }
  }
  return out;
}

function lengthScale(chain: KinematicChain): number {
  return chain.units === 'mm' ? 1e-3 : 1;
}

/** Problems with the declared dynamics (empty = every joint declares a usable link inertial). */
export function dynamicsProblems(chain: KinematicChain): string[] {
  const problems: string[] = [];
  chain.joints.forEach((joint, i) => {
    if (joint.mass === undefined) { problems.push(`JOINT_${i}_LINK_MASS_UNDECLARED`); return; }
    if (!(Number.isFinite(joint.mass) && joint.mass >= 0)) problems.push(`JOINT_${i}_LINK_MASS_INVALID`);
    if (joint.com !== undefined && !(Array.isArray(joint.com) && joint.com.length === 3 && joint.com.every(Number.isFinite))) problems.push(`JOINT_${i}_COM_INVALID`);
    if (joint.inertia !== undefined) {
      const m = joint.inertia;
      if (!(Array.isArray(m) && m.length === 9 && m.every(Number.isFinite))) problems.push(`JOINT_${i}_INERTIA_INVALID`);
      else if (Math.abs(m[1] - m[3]) > 1e-9 || Math.abs(m[2] - m[6]) > 1e-9 || Math.abs(m[5] - m[7]) > 1e-9 || m[0] < 0 || m[4] < 0 || m[8] < 0) problems.push(`JOINT_${i}_INERTIA_NOT_SYMMETRIC_PSD_DIAGONAL`);
    }
  });
  if (chain.payload !== undefined) {
    if (!(Number.isFinite(chain.payload.mass) && chain.payload.mass >= 0)) problems.push('PAYLOAD_MASS_INVALID');
    if (chain.payload.com !== undefined && !(Array.isArray(chain.payload.com) && chain.payload.com.length === 3 && chain.payload.com.every(Number.isFinite))) problems.push('PAYLOAD_COM_INVALID');
  }
  return problems;
}

/** True when every link declares an inertial, so RNEA torques are meaningful. */
export function chainHasDynamics(chain: KinematicChain): boolean {
  return Array.isArray(chain?.joints) && chain.joints.length > 0 && dynamicsProblems(chain).length === 0;
}

/**
 * Recursive Newton–Euler inverse dynamics: τ = M(q) q̈ + C(q, q̇) q̇ + G(q). Throws if the chain
 * does not declare its dynamics (never guesses a mass).
 */
export function inverseDynamics(chain: KinematicChain, q: number[], qd: number[], qdd: number[], options: DynamicsOptions = {}): number[] {
  const problems = dynamicsProblems(chain);
  if (problems.length > 0) throw new Error(`DYNAMICS_UNDECLARED: ${problems.join(',')}`);
  const n = chain.joints.length;
  if (q.length !== n || qd.length !== n || qdd.length !== n) throw new Error('DYNAMICS_DOF_MISMATCH');
  const s = lengthScale(chain);
  const gravity = options.gravity ?? STANDARD_GRAVITY;
  const fk = forwardKinematics(chain, q);
  const origin = (i: number): V => scale(translation(fk.frames[i]), s);
  const zAxis = (i: number): V => [fk.frames[i][2], fk.frames[i][6], fk.frames[i][10]];
  const rotation = (i: number): Mat3 => [fk.frames[i][0], fk.frames[i][1], fk.frames[i][2], fk.frames[i][4], fk.frames[i][5], fk.frames[i][6], fk.frames[i][8], fk.frames[i][9], fk.frames[i][10]];

  // Forward recursion.
  const omega: V[] = [[0, 0, 0]];
  const omegaDot: V[] = [[0, 0, 0]];
  const acc: V[] = [scale(gravity, -1)];
  const comWorld: V[] = [[0, 0, 0]];
  const comAcc: V[] = [[0, 0, 0]];
  for (let i = 1; i <= n; i += 1) {
    const joint = chain.joints[i - 1];
    const z = zAxis(i - 1);
    const r = sub(origin(i), origin(i - 1));
    let w: V;
    let wd: V;
    let a: V;
    if (joint.type === 'revolute') {
      w = add(omega[i - 1], scale(z, qd[i - 1]));
      wd = add(add(omegaDot[i - 1], scale(z, qdd[i - 1])), scale(cross(omega[i - 1], z), qd[i - 1]));
      a = add(add(acc[i - 1], cross(wd, r)), cross(w, cross(w, r)));
    } else {
      w = omega[i - 1];
      wd = omegaDot[i - 1];
      const zs = scale(z, s); // prismatic rates are in chain length units per second
      a = add(add(add(acc[i - 1], cross(wd, r)), cross(w, cross(w, r))), add(scale(zs, qdd[i - 1]), scale(cross(w, zs), 2 * qd[i - 1])));
    }
    const com = joint.com ? scale(joint.com, s) : ([0, 0, 0] as V);
    const c = add(origin(i), mat3Vec(rotation(i), com));
    const sOff = sub(c, origin(i));
    omega.push(w);
    omegaDot.push(wd);
    acc.push(a);
    comWorld.push(c);
    comAcc.push(add(add(a, cross(wd, sOff)), cross(w, cross(w, sOff))));
  }

  // Backward recursion.
  const tau = new Array<number>(n).fill(0);
  let fNext: V = [0, 0, 0];
  let nNext: V = [0, 0, 0];
  // Payload: a point mass rigidly attached to the last link at the tool point (+ its COM offset).
  if (chain.payload && chain.payload.mass > 0) {
    const last = n;
    const toolT = fk.endEffector;
    const toolR: Mat3 = [toolT[0], toolT[1], toolT[2], toolT[4], toolT[5], toolT[6], toolT[8], toolT[9], toolT[10]];
    const p = add(scale(translation(toolT), s), mat3Vec(toolR, scale(chain.payload.com ?? [0, 0, 0], s)));
    const off = sub(p, origin(last));
    const ap = add(add(acc[last], cross(omegaDot[last], off)), cross(omega[last], cross(omega[last], off)));
    const fp = scale(ap, chain.payload.mass);
    // Expressed as the wrench the payload applies at o_n (force fp, moment off × fp about o_n).
    fNext = fp;
    nNext = cross(off, fp);
  }
  for (let i = n; i >= 1; i -= 1) {
    const joint = chain.joints[i - 1];
    const m = joint.mass ?? 0;
    const inertia = rotateInertia(rotation(i), joint.inertia ?? [0, 0, 0, 0, 0, 0, 0, 0, 0]);
    const F = scale(comAcc[i], m);
    const f = add(fNext, F);
    const r = sub(origin(i), origin(i - 1));
    const cRel = sub(comWorld[i], origin(i - 1));
    const Iw = mat3Vec(inertia, omega[i]);
    const nI = add(add(add(add(nNext, cross(cRel, F)), cross(r, fNext)), mat3Vec(inertia, omegaDot[i])), cross(omega[i], Iw));
    const z = zAxis(i - 1);
    // Revolute: N·m about the joint axis. Prismatic: the physical axial force in N (also in 'mm' chains).
    tau[i - 1] = joint.type === 'revolute' ? dot(nI, z) : dot(f, z);
    fNext = f;
    nNext = nI;
  }
  return tau;
}

/** Gravity torques G(q) (q̇ = q̈ = 0). */
export function gravityTorques(chain: KinematicChain, q: number[], options: DynamicsOptions = {}): number[] {
  const zeros = q.map(() => 0);
  return inverseDynamics(chain, q, zeros, zeros, options);
}

/** Joint-space mass matrix M(q), column j = RNEA with q̈ = e_j, q̇ = 0, g = 0. */
export function massMatrix(chain: KinematicChain, q: number[]): number[][] {
  const n = q.length;
  const zeros = q.map(() => 0);
  const columns = Array.from({ length: n }, (_, j) => inverseDynamics(chain, q, zeros, zeros.map((_, k) => (k === j ? 1 : 0)), { gravity: [0, 0, 0] }));
  return Array.from({ length: n }, (_, r) => Array.from({ length: n }, (_, c) => columns[c][r]));
}
