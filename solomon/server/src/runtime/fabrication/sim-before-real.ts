// Sim-before-real: a deterministic simulation every robot trajectory must pass before the governance
// interlock will even consider REAL_MACHINE mode.
//
// Per sample it checks: joint limits, declared velocity / acceleration / jerk limits, sample-to-sample
// continuity (no teleporting between samples), the work-envelope AABB, collision of every link —
// modelled as a capsule between consecutive DH frame origins — against AABB and sphere obstacles,
// SELF-collision between non-adjacent link capsules, and — when the chain declares its link inertials —
// the joint torques from recursive Newton–Euler inverse dynamics (gravity + Coriolis + inertia) against
// each actuator's declared tauMax. The result is a tamper-evident receipt: simReceiptSha256 is the
// SHA-256 of the canonical receipt body, so evaluateFabricationAdapterGovernance can re-derive it and
// refuse a forged or edited "passed:true".
//
// HONEST SCOPE (also carried in the receipt disclosure): rigid-body dynamics only — no friction, motor or
// gear inertia, compliance, deflection or controller-tracking error; link geometry is approximated by
// capsules. A chain WITHOUT declared inertials is simulated kinematically and the receipt says
// dynamicsModelled:false (the real-machine interlock refuses that). A passing receipt is NECESSARY, never
// SUFFICIENT, for real motion; the interlock still holds real execution (EXECUTION_HELD_NO_BINDING).
//
// CLAIMS MATCH COVERAGE: a limit class appears in receipt.checks only when EVERY sample carried the state
// it needs (qd → velocity_limits, qdd → acceleration_limits, qddd → jerk_limits). A declared limit the
// samples cannot evidence is a violation, never a silent skip: missing qd/qdd → MOTION_STATE_MISSING, and a
// chain that declares jMax with samples lacking qddd → JERK_STATE_MISSING (a trapezoid's jerk is unbounded,
// so it can never pass a jerk-limited chain).
//
// CLAIMED DERIVATIVES ARE TIED TO q. Between consecutive samples the sim checks, independently of what a
// sample claims:
//   • q ↔ qd  (every joint with aMax): |Δq − ½(qd₀+qd₁)·dt| ≤ aMax·dt²/4 — the sharp trapezoid-rule error
//     bound for a velocity whose slope is limited by aMax. Samples whose q moves while qd claims rest (or
//     vice versa) are MOTION_STATE_INCONSISTENT.
//   • |Δqd| ≤ aMax·dt and |Δqdd| ≤ jMax·dt — mean-value bounds any genuinely limited profile satisfies, so
//     a sample that declares qddd = 0 over a jumping acceleration is still caught (finite-difference
//     ACCELERATION_LIMIT / JERK_LIMIT).
//   • qd ↔ qdd (every joint with jMax): |Δqd − ½(qdd₀+qdd₁)·dt| ≤ jMax·dt²/4 (MOTION_STATE_INCONSISTENT).
// So on a jerk-bounded receipt (the only kind the real-machine interlock accepts) q, qd and qdd are
// mutually consistent to O(dt²), and RNEA runs on accelerations the motion of q actually implies. On a
// joint WITHOUT a declared jMax the claimed qdd is bounded only by aMax and by |Δqd| ≤ aMax·dt, so its
// torque is computed at the claimed qdd (such a receipt is jerkBounded:false and cannot back real motion).

import {
  forwardKinematics,
  translation,
  validateChain,
  type KinematicChain,
  type Vec3,
} from './kinematics.js';
import { canonicalSha256 } from './seeded-rng.js';
import { chainHasDynamics, inverseDynamics, STANDARD_GRAVITY } from './dynamics.js';

export interface Aabb { min: Vec3; max: Vec3 }

export type SimObstacle =
  | { kind: 'aabb'; id?: string; min: Vec3; max: Vec3 }
  | { kind: 'sphere'; id?: string; center: Vec3; radius: number };

export interface SimEnvironment {
  /** Work envelope every link capsule must stay inside. Required for a passing receipt. */
  envelope?: Aabb;
  obstacles?: SimObstacle[];
  /** Gravity in the world frame (m/s²) for the dynamics check. Default [0, 0, −9.80665]. */
  gravity?: Vec3;
}

export interface SimTrajectoryInput {
  samples: Array<{ t: number; q: number[]; qd?: number[]; qdd?: number[]; qddd?: number[] }>;
}

export type SimViolationKind =
  | 'INVALID_INPUT'
  | 'LIMIT_UNDECLARED'
  | 'ENVELOPE_UNDECLARED'
  | 'NON_FINITE'
  | 'TIME_NOT_MONOTONIC'
  | 'JOINT_LIMIT'
  | 'VELOCITY_LIMIT'
  | 'ACCELERATION_LIMIT'
  | 'JERK_LIMIT'
  | 'TORQUE_LIMIT'
  | 'DYNAMICS_STATE_MISSING'
  | 'MOTION_STATE_MISSING'
  | 'JERK_STATE_MISSING'
  | 'MOTION_STATE_INCONSISTENT'
  | 'CONTINUITY'
  | 'ENVELOPE'
  | 'COLLISION'
  | 'SELF_COLLISION';

export interface SimViolation {
  kind: SimViolationKind;
  sampleIndex: number;
  t: number | null;
  joint?: number;
  link?: number;
  /** SELF_COLLISION: the other link capsule. */
  otherLink?: number;
  obstacle?: string;
  value?: number;
  limit?: number;
  detail: string;
}

export interface SimBeforeRealReceipt {
  schema: 'solomon.sim-before-real.v1';
  engine: 'solomon-kinodynamic-sim-v2';
  chainSha256: string;
  trajectorySha256: string;
  environmentSha256: string;
  samplesChecked: number;
  checks: string[];
  /** True only when every link declared an inertial and torques were computed by RNEA per sample. */
  dynamicsModelled: boolean;
  /** Peak |τ| per joint over the trajectory (null when dynamics were not modelled). */
  peakTorque: number[] | null;
  /** max_j peak|τ_j| / tauMax_j (null when not modelled or a limit is undeclared). */
  peakTorqueUtilization: number | null;
  /** Non-adjacent link-capsule pairs checked for self-collision at every sample. */
  selfCollisionPairs: number;
  passed: boolean;
  violationCount: number;
  /** True total per violation kind (not capped). */
  violationsByKind: Partial<Record<SimViolationKind, number>>;
  /**
   * The first MAX_RECORDED_VIOLATIONS violations, plus the first occurrence of every other kind (so one
   * noisy kind cannot hide the evidence of another). violationCount / violationsByKind are the true totals.
   */
  violations: SimViolation[];
  disclosure: string;
  simReceiptSha256: string;
}

export const MAX_SIM_SAMPLES = 20_000;
export const MAX_SIM_OBSTACLES = 256;
const MAX_RECORDED_VIOLATIONS = 50;
const SIM_CHECKS_BASE = [
  'joint_limits',
  'sample_continuity',
  'work_envelope_aabb',
  'capsule_link_collision_vs_aabb_and_sphere',
  'self_collision_non_adjacent_link_capsules',
];
const SIM_DISCLOSURE_LIMITS = 'Velocity/acceleration/jerk limits are checked only where every sample carries that state (checks lists exactly what was covered), '
  + 'and cross-checked between samples: q against qd (trapezoid-rule bound aMax·dt²/4), qd against qdd where jMax is declared (jMax·dt²/4), and the finite differences '
  + '|Δqd| ≤ aMax·dt, |Δqdd| ≤ jMax·dt. Without a declared jMax the claimed qdd is bounded only by aMax and |Δqd| ≤ aMax·dt, so torques use the claimed qdd. '
  + 'Limits are verified AT the samples, not between them. ';
const SIM_DISCLOSURE_DYNAMICS = 'Kinodynamic simulation: joint torques from recursive Newton–Euler inverse dynamics (rigid links, declared masses/COM/inertia, gravity, Coriolis) '
  + 'are checked against each actuator tauMax. No friction, motor/gear inertia, compliance, deflection or tracking error. ' + SIM_DISCLOSURE_LIMITS + 'Links are approximated by capsules '
  + 'between consecutive DH frame origins (self-collision: non-adjacent pairs). A passing receipt is necessary, not sufficient, for real motion.';
const SIM_DISCLOSURE_KINEMATIC = 'Kinematic simulation only: this chain declares no link inertials, so NO torque/dynamics check ran (dynamicsModelled:false). ' + SIM_DISCLOSURE_LIMITS
  + 'Links are approximated by capsules between consecutive DH frame origins (self-collision: non-adjacent pairs). A passing receipt is necessary, not sufficient, for real motion.';

// ── Geometry ─────────────────────────────────────────────────────────────────────

/** A per-joint derivative array that is present for every joint (finiteness is checked per sample). */
function fullState(values: unknown, dof: number): values is number[] {
  return Array.isArray(values) && values.length === dof;
}

function pointAabbDistance(p: Vec3, box: { min: Vec3; max: Vec3 }): number {
  let sum = 0;
  for (let a = 0; a < 3; a += 1) {
    const d = p[a] < box.min[a] ? box.min[a] - p[a] : p[a] > box.max[a] ? p[a] - box.max[a] : 0;
    sum += d * d;
  }
  return Math.sqrt(sum);
}

function lerp3(a: Vec3, b: Vec3, t: number): Vec3 {
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
}

/** Exact-to-tolerance segment↔AABB distance: dist(P(t), box) is convex in t, so ternary search converges. */
export function segmentAabbDistance(a: Vec3, b: Vec3, box: { min: Vec3; max: Vec3 }): number {
  let lo = 0;
  let hi = 1;
  for (let i = 0; i < 80; i += 1) {
    const m1 = lo + (hi - lo) / 3;
    const m2 = hi - (hi - lo) / 3;
    if (pointAabbDistance(lerp3(a, b, m1), box) <= pointAabbDistance(lerp3(a, b, m2), box)) hi = m2; else lo = m1;
  }
  return Math.min(pointAabbDistance(lerp3(a, b, (lo + hi) / 2), box), pointAabbDistance(a, box), pointAabbDistance(b, box));
}

export function segmentPointDistance(a: Vec3, b: Vec3, p: Vec3): number {
  const ab: Vec3 = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
  const len2 = ab[0] ** 2 + ab[1] ** 2 + ab[2] ** 2;
  const t = len2 > 0 ? Math.min(1, Math.max(0, ((p[0] - a[0]) * ab[0] + (p[1] - a[1]) * ab[1] + (p[2] - a[2]) * ab[2]) / len2)) : 0;
  const c = lerp3(a, b, t);
  return Math.hypot(p[0] - c[0], p[1] - c[1], p[2] - c[2]);
}

/** Closest distance between segments p1q1 and p2q2 (Ericson, Real-Time Collision Detection §5.1.9). */
export function segmentSegmentDistance(p1: Vec3, q1: Vec3, p2: Vec3, q2: Vec3): number {
  const d1: Vec3 = [q1[0] - p1[0], q1[1] - p1[1], q1[2] - p1[2]];
  const d2: Vec3 = [q2[0] - p2[0], q2[1] - p2[1], q2[2] - p2[2]];
  const r: Vec3 = [p1[0] - p2[0], p1[1] - p2[1], p1[2] - p2[2]];
  const dot = (u: Vec3, v: Vec3) => u[0] * v[0] + u[1] * v[1] + u[2] * v[2];
  const a = dot(d1, d1);
  const e = dot(d2, d2);
  const f = dot(d2, r);
  const clamp = (x: number) => Math.min(1, Math.max(0, x));
  let s = 0;
  let t = 0;
  if (a <= 1e-18 && e <= 1e-18) {
    s = 0; t = 0;
  } else if (a <= 1e-18) {
    t = clamp(f / e);
  } else {
    const c = dot(d1, r);
    if (e <= 1e-18) {
      s = clamp(-c / a);
    } else {
      const b = dot(d1, d2);
      const denom = a * e - b * b;
      s = denom > 1e-18 ? clamp((b * f - c * e) / denom) : 0;
      t = (b * s + f) / e;
      if (t < 0) { t = 0; s = clamp(-c / a); } else if (t > 1) { t = 1; s = clamp((b - c) / a); }
    }
  }
  const c1 = lerp3(p1, q1, s);
  const c2 = lerp3(p2, q2, t);
  return Math.hypot(c1[0] - c2[0], c1[1] - c2[1], c1[2] - c2[2]);
}

export interface LinkCapsule { link: number; a: Vec3; b: Vec3; radius: number }

/**
 * Link-capsule pairs checked for self-collision: every pair at least two links apart, EXCEPT pairs joined
 * only through zero-length links (they share a point by construction — adjacent in effect) and pairs the
 * chain explicitly allows (allowedCollisionPairs).
 */
export function selfCollisionPairs(chain: KinematicChain): Array<[number, number]> {
  const n = chain.joints.length;
  const capsuleCount = n + (chain.tool ? 1 : 0);
  const zeroLength = (link: number): boolean => {
    if (link === n + 1) return chain.tool ? Math.hypot(chain.tool[3], chain.tool[7], chain.tool[11]) < 1e-12 : true;
    const joint = chain.joints[link - 1];
    return joint.type === 'revolute' && Math.abs(joint.a) < 1e-12 && Math.abs(joint.d) < 1e-12;
  };
  const allowed = new Set((chain.allowedCollisionPairs ?? []).map(([x, y]) => `${Math.min(x, y)}:${Math.max(x, y)}`));
  const pairs: Array<[number, number]> = [];
  for (let i = 1; i <= capsuleCount; i += 1) {
    for (let j = i + 2; j <= capsuleCount; j += 1) {
      let between = true;
      for (let k = i + 1; k < j; k += 1) if (!zeroLength(k)) { between = false; break; }
      if (between) continue;
      if (allowed.has(`${i}:${j}`)) continue;
      pairs.push([i, j]);
    }
  }
  return pairs;
}

/** Capsules for every link: frame(i-1) origin → frame(i) origin, plus the tool segment. */
export function linkCapsules(chain: KinematicChain, q: number[]): LinkCapsule[] {
  const fk = forwardKinematics(chain, q);
  const capsules: LinkCapsule[] = [];
  for (let i = 1; i < fk.frames.length; i += 1) {
    capsules.push({ link: i, a: translation(fk.frames[i - 1]), b: translation(fk.frames[i]), radius: chain.joints[i - 1].linkRadius ?? 0 });
  }
  if (chain.tool) {
    capsules.push({ link: fk.frames.length, a: translation(fk.frames[fk.frames.length - 1]), b: fk.position, radius: chain.joints[chain.joints.length - 1].linkRadius ?? 0 });
  }
  return capsules;
}

export interface ConfigurationContact { kind: 'ENVELOPE' | 'COLLISION' | 'SELF_COLLISION'; link: number; otherLink?: number; obstacle?: string; clearance: number }

/** All envelope / obstacle / self-collision contacts for one configuration (used by sim AND as the planner's validity check). */
export function configurationContacts(chain: KinematicChain, q: number[], environment: SimEnvironment, firstOnly = false): ConfigurationContact[] {
  const contacts: ConfigurationContact[] = [];
  const obstacles = (environment.obstacles ?? []).slice(0, MAX_SIM_OBSTACLES);
  const capsules = linkCapsules(chain, q);
  for (const [i, j] of selfCollisionPairs(chain)) {
    const a = capsules.find((c) => c.link === i);
    const b = capsules.find((c) => c.link === j);
    if (!a || !b) continue;
    const clearance = segmentSegmentDistance(a.a, a.b, b.a, b.b) - a.radius - b.radius;
    if (clearance < 0) {
      contacts.push({ kind: 'SELF_COLLISION', link: i, otherLink: j, clearance });
      if (firstOnly) return contacts;
    }
  }
  for (const capsule of capsules) {
    if (environment.envelope) {
      const { min, max } = environment.envelope;
      const r = capsule.radius;
      let worst = Infinity;
      for (const p of [capsule.a, capsule.b]) {
        for (let axis = 0; axis < 3; axis += 1) worst = Math.min(worst, p[axis] - r - min[axis], max[axis] - (p[axis] + r));
      }
      if (worst < -1e-9) {
        contacts.push({ kind: 'ENVELOPE', link: capsule.link, clearance: worst });
        if (firstOnly) return contacts;
      }
    }
    obstacles.forEach((obstacle, index) => {
      if (firstOnly && contacts.length > 0) return;
      const id = obstacle.id ?? `${obstacle.kind}-${index}`;
      const clearance = obstacle.kind === 'aabb'
        ? segmentAabbDistance(capsule.a, capsule.b, obstacle) - capsule.radius
        : segmentPointDistance(capsule.a, capsule.b, obstacle.center) - capsule.radius - obstacle.radius;
      if (clearance < 0) contacts.push({ kind: 'COLLISION', link: capsule.link, obstacle: id, clearance });
    });
    if (firstOnly && contacts.length > 0) return contacts;
  }
  return contacts;
}

export function isConfigurationClear(chain: KinematicChain, q: number[], environment: SimEnvironment): boolean {
  return configurationContacts(chain, q, environment, true).length === 0;
}

// ── Simulation ───────────────────────────────────────────────────────────────────

/**
 * The receipt's trajectorySha256 for a sample list — exported so the interlock can check that the trajectory
 * a REAL_MACHINE job would execute is exactly the one the receipt simulated.
 */
export function simTrajectorySha256(samples: SimTrajectoryInput['samples']): string {
  return canonicalSha256((Array.isArray(samples) ? samples : []).map((sample) => ({
    t: sample.t, q: sample.q, qd: sample.qd ?? null, qdd: sample.qdd ?? null, ...(sample.qddd ? { qddd: sample.qddd } : {}),
  })));
}

export function runSimBeforeReal(chain: KinematicChain, trajectory: SimTrajectoryInput, environment: SimEnvironment): SimBeforeRealReceipt {
  const violations: SimViolation[] = [];
  let violationCount = 0;
  const violationsByKind: Partial<Record<SimViolationKind, number>> = {};
  const record = (violation: SimViolation) => {
    violationCount += 1;
    const seen = violationsByKind[violation.kind] ?? 0;
    violationsByKind[violation.kind] = seen + 1;
    if (violations.length < MAX_RECORDED_VIOLATIONS || seen === 0) violations.push(violation);
  };
  const samples = Array.isArray(trajectory?.samples) ? trajectory.samples : [];
  const dof = chain?.joints?.length ?? 0;
  const chainProblems = validateChain(chain);
  let samplesChecked = 0;
  const dynamicsModelled = chainProblems.length === 0 && chainHasDynamics(chain);
  const gravity: Vec3 = environment?.gravity ?? STANDARD_GRAVITY;
  const peakTorque = new Array<number>(dof).fill(0);
  const jerkDeclared = chainProblems.length === 0 && chain.joints.some((joint) => joint.jMax !== undefined);
  const jerkDeclaredOnEveryJoint = jerkDeclared && chain.joints.every((joint) => joint.jMax !== undefined);
  let velocityCovered = false;
  let accelerationCovered = false;
  let jerkCovered = false;

  if (chainProblems.length > 0) {
    record({ kind: 'INVALID_INPUT', sampleIndex: -1, t: null, detail: `chain invalid: ${chainProblems.join(',')}` });
  } else if (samples.length === 0) {
    record({ kind: 'INVALID_INPUT', sampleIndex: -1, t: null, detail: 'trajectory has no samples' });
  } else if (samples.length > MAX_SIM_SAMPLES) {
    record({ kind: 'INVALID_INPUT', sampleIndex: -1, t: null, detail: `trajectory exceeds ${MAX_SIM_SAMPLES} samples` });
  } else if ((environment?.obstacles?.length ?? 0) > MAX_SIM_OBSTACLES) {
    record({ kind: 'INVALID_INPUT', sampleIndex: -1, t: null, detail: `environment exceeds ${MAX_SIM_OBSTACLES} obstacles` });
  } else {
    chain.joints.forEach((joint, j) => {
      if (!(joint.vMax && joint.vMax > 0) || !(joint.aMax && joint.aMax > 0)) {
        record({ kind: 'LIMIT_UNDECLARED', sampleIndex: -1, t: null, joint: j, detail: `joint ${j} has no declared vMax/aMax; a real-machine receipt requires them` });
      }
      if (dynamicsModelled && !(joint.tauMax && joint.tauMax > 0)) {
        record({ kind: 'LIMIT_UNDECLARED', sampleIndex: -1, t: null, joint: j, detail: `joint ${j} declares link dynamics but no tauMax; its torque cannot be checked` });
      }
    });
    if (!environment?.envelope) {
      record({ kind: 'ENVELOPE_UNDECLARED', sampleIndex: -1, t: null, detail: 'no work envelope declared; work_envelope_verified cannot be established' });
    }
    // Coverage: a declared limit is only verified if EVERY sample carries the state it constrains.
    const lacking = (key: 'qd' | 'qdd' | 'qddd'): number[] => {
      const missing: number[] = [];
      samples.forEach((sample, k) => { if (!fullState(sample?.[key], dof)) missing.push(k); });
      return missing;
    };
    const lackingQd = lacking('qd');
    const lackingQdd = lacking('qdd');
    const lackingQddd = lacking('qddd');
    velocityCovered = lackingQd.length === 0;
    accelerationCovered = lackingQdd.length === 0;
    if (!velocityCovered || !accelerationCovered) {
      const first = Math.min(lackingQd[0] ?? Infinity, lackingQdd[0] ?? Infinity);
      record({ kind: 'MOTION_STATE_MISSING', sampleIndex: first, t: Number.isFinite(samples[first]?.t) ? samples[first].t : null,
        detail: `${lackingQd.length} of ${samples.length} samples carry no qd and ${lackingQdd.length} carry no qdd; the declared vMax/aMax cannot be verified on them` });
    }
    if (jerkDeclared) {
      jerkCovered = lackingQddd.length === 0;
      if (!jerkCovered) {
        record({ kind: 'JERK_STATE_MISSING', sampleIndex: lackingQddd[0], t: Number.isFinite(samples[lackingQddd[0]]?.t) ? samples[lackingQddd[0]].t : null,
          detail: `the chain declares jMax but ${lackingQddd.length} of ${samples.length} samples carry no qddd (e.g. a trapezoidal profile, whose jerk is unbounded); jerk limits cannot be verified — use a jerk-limited (S-curve) trajectory` });
      }
    }
    for (let k = 0; k < samples.length; k += 1) {
      const sample = samples[k];
      samplesChecked += 1;
      const values = [sample.t, ...(sample.q ?? []), ...(sample.qd ?? []), ...(sample.qdd ?? []), ...(sample.qddd ?? [])];
      if (!Array.isArray(sample.q) || sample.q.length !== dof || !values.every(Number.isFinite)) {
        record({ kind: 'NON_FINITE', sampleIndex: k, t: Number.isFinite(sample.t) ? sample.t : null, detail: 'sample has wrong DOF or non-finite values' });
        continue;
      }
      const previous = k > 0 ? samples[k - 1] : null;
      const dt = previous ? sample.t - previous.t : 0;
      if (previous && !(dt > 0)) record({ kind: 'TIME_NOT_MONOTONIC', sampleIndex: k, t: sample.t, detail: `dt=${dt}` });
      chain.joints.forEach((joint, j) => {
        const q = sample.q[j];
        if (q < joint.min - 1e-9 || q > joint.max + 1e-9) {
          record({ kind: 'JOINT_LIMIT', sampleIndex: k, t: sample.t, joint: j, value: q, limit: q < joint.min ? joint.min : joint.max, detail: `q[${j}] outside [${joint.min}, ${joint.max}]` });
        }
        if (joint.vMax && sample.qd && Math.abs(sample.qd[j]) > joint.vMax * (1 + 1e-6) + 1e-12) {
          record({ kind: 'VELOCITY_LIMIT', sampleIndex: k, t: sample.t, joint: j, value: sample.qd[j], limit: joint.vMax, detail: `|qd[${j}]| exceeds vMax` });
        }
        if (joint.aMax && sample.qdd && Math.abs(sample.qdd[j]) > joint.aMax * (1 + 1e-6) + 1e-12) {
          record({ kind: 'ACCELERATION_LIMIT', sampleIndex: k, t: sample.t, joint: j, value: sample.qdd[j], limit: joint.aMax, detail: `|qdd[${j}]| exceeds aMax` });
        }
        if (joint.jMax && sample.qddd && Math.abs(sample.qddd[j]) > joint.jMax * (1 + 1e-6) + 1e-12) {
          record({ kind: 'JERK_LIMIT', sampleIndex: k, t: sample.t, joint: j, value: sample.qddd[j], limit: joint.jMax, detail: `|qddd[${j}]| exceeds jMax` });
        }
        // Finite-difference cross-checks (mean-value bounds): whatever a sample CLAIMS for qdd/qddd, the
        // change of the next-lower derivative between samples cannot exceed limit·dt.
        if (previous && dt > 0) {
          // State consistency (see CLAIMED DERIVATIVES ARE TIED TO q): the claimed velocities must integrate
          // to the observed Δq, and — where jerk is limited — the claimed accelerations to the observed Δqd.
          // Bound: the sharp trapezoid-rule error for an integrand whose slope is limited (L·dt²/4).
          if (joint.aMax && Array.isArray(previous.q) && fullState(previous.qd, dof) && fullState(sample.qd, dof)) {
            const residual = Math.abs((q - previous.q[j]) - 0.5 * (previous.qd![j] + sample.qd![j]) * dt);
            const allowed = (joint.aMax * dt * dt) / 4 * (1 + 1e-6) + 1e-9 * Math.max(1, Math.abs(q), Math.abs(previous.q[j]));
            if (residual > allowed) {
              record({ kind: 'MOTION_STATE_INCONSISTENT', sampleIndex: k, t: sample.t, joint: j, value: residual, limit: allowed,
                detail: `q[${j}] moved ${(q - previous.q[j]).toFixed(6)} in dt=${dt} but the claimed qd integrates to ${(0.5 * (previous.qd![j] + sample.qd![j]) * dt).toFixed(6)} (|residual| ${residual.toExponential(3)} > aMax·dt²/4)` });
            }
          }
          if (joint.jMax && fullState(previous.qd, dof) && fullState(sample.qd, dof) && fullState(previous.qdd, dof) && fullState(sample.qdd, dof)) {
            const residual = Math.abs((sample.qd![j] - previous.qd![j]) - 0.5 * (previous.qdd![j] + sample.qdd![j]) * dt);
            const allowed = (joint.jMax * dt * dt) / 4 * (1 + 1e-6) + 1e-9 * Math.max(1, joint.vMax ?? 1);
            if (residual > allowed) {
              record({ kind: 'MOTION_STATE_INCONSISTENT', sampleIndex: k, t: sample.t, joint: j, value: residual, limit: allowed,
                detail: `qd[${j}] changed ${(sample.qd![j] - previous.qd![j]).toFixed(6)} in dt=${dt} but the claimed qdd integrates to ${(0.5 * (previous.qdd![j] + sample.qdd![j]) * dt).toFixed(6)} (|residual| ${residual.toExponential(3)} > jMax·dt²/4)` });
            }
          }
          if (joint.aMax && fullState(previous.qd, dof) && fullState(sample.qd, dof)) {
            const change = Math.abs(sample.qd![j] - previous.qd![j]);
            const allowed = joint.aMax * dt * (1 + 1e-6) + 1e-9 * Math.max(1, joint.vMax ?? 1);
            if (change > allowed) {
              record({ kind: 'ACCELERATION_LIMIT', sampleIndex: k, t: sample.t, joint: j, value: change / dt, limit: joint.aMax, detail: `finite-difference |Δqd[${j}]|/dt = ${(change / dt).toFixed(4)} exceeds aMax` });
            }
          }
          if (joint.jMax && fullState(previous.qdd, dof) && fullState(sample.qdd, dof)) {
            const change = Math.abs(sample.qdd![j] - previous.qdd![j]);
            const allowed = joint.jMax * dt * (1 + 1e-6) + 1e-9 * Math.max(1, joint.aMax ?? 1);
            if (change > allowed) {
              record({ kind: 'JERK_LIMIT', sampleIndex: k, t: sample.t, joint: j, value: change / dt, limit: joint.jMax, detail: `finite-difference |Δqdd[${j}]|/dt = ${(change / dt).toFixed(4)} exceeds jMax` });
            }
          }
        }
        // Continuity: no joint may move further between samples than vMax·dt allows.
        if (previous && dt > 0 && joint.vMax && Array.isArray(previous.q)) {
          const step = Math.abs(q - previous.q[j]);
          const allowed = joint.vMax * dt * (1 + 1e-6) + 1e-9;
          if (step > allowed) {
            record({ kind: 'CONTINUITY', sampleIndex: k, t: sample.t, joint: j, value: step, limit: allowed, detail: `joint ${j} jumped ${step} in dt=${dt}` });
          }
        }
      });
      // Dynamics: RNEA torques at this state vs each actuator limit.
      if (dynamicsModelled) {
        if (!Array.isArray(sample.qd) || !Array.isArray(sample.qdd) || sample.qd.length !== dof || sample.qdd.length !== dof) {
          record({ kind: 'DYNAMICS_STATE_MISSING', sampleIndex: k, t: sample.t, detail: 'sample has no qd/qdd, so its joint torques cannot be computed' });
        } else {
          const tau = inverseDynamics(chain, sample.q, sample.qd, sample.qdd, { gravity });
          tau.forEach((value, j) => {
            peakTorque[j] = Math.max(peakTorque[j], Math.abs(value));
            const limit = chain.joints[j].tauMax;
            if (limit && Math.abs(value) > limit * (1 + 1e-9)) {
              record({ kind: 'TORQUE_LIMIT', sampleIndex: k, t: sample.t, joint: j, value, limit, detail: `|tau[${j}]| = ${Math.abs(value).toFixed(4)} exceeds tauMax ${limit}` });
            }
          });
        }
      }
      for (const contact of configurationContacts(chain, sample.q, environment ?? {})) {
        record({
          kind: contact.kind,
          sampleIndex: k,
          t: sample.t,
          link: contact.link,
          ...(contact.otherLink !== undefined ? { otherLink: contact.otherLink } : {}),
          ...(contact.obstacle ? { obstacle: contact.obstacle } : {}),
          value: contact.clearance,
          limit: 0,
          detail: contact.kind === 'ENVELOPE'
            ? `link ${contact.link} leaves the work envelope by ${(-contact.clearance).toFixed(6)}`
            : contact.kind === 'SELF_COLLISION'
              ? `link ${contact.link} intersects link ${contact.otherLink} by ${(-contact.clearance).toFixed(6)}`
              : `link ${contact.link} penetrates ${contact.obstacle} by ${(-contact.clearance).toFixed(6)}`,
        });
      }
    }
  }

  const torqueLimitsDeclared = dynamicsModelled && chain.joints.every((joint) => joint.tauMax && joint.tauMax > 0);
  const body: Omit<SimBeforeRealReceipt, 'simReceiptSha256'> = {
    schema: 'solomon.sim-before-real.v1',
    engine: 'solomon-kinodynamic-sim-v2',
    chainSha256: canonicalSha256(chain ?? null),
    trajectorySha256: simTrajectorySha256(samples),
    environmentSha256: canonicalSha256(environment ?? null),
    samplesChecked,
    // Only what every sample actually evidenced (see CLAIMS MATCH COVERAGE above).
    checks: [
      ...SIM_CHECKS_BASE,
      ...(velocityCovered ? ['velocity_limits'] : []),
      ...(accelerationCovered ? ['acceleration_limits'] : []),
      // 'jerk_limits' means EVERY joint's jerk was bounded; a chain declaring jMax on only some joints says so.
      ...(jerkDeclared && jerkCovered ? [jerkDeclaredOnEveryJoint ? 'jerk_limits' : 'jerk_limits_declared_joints_only'] : []),
      ...(dynamicsModelled ? ['joint_torque_limits_rnea'] : []),
    ],
    dynamicsModelled,
    peakTorque: dynamicsModelled ? peakTorque : null,
    peakTorqueUtilization: torqueLimitsDeclared ? Math.max(...peakTorque.map((value, j) => value / (chain.joints[j].tauMax as number))) : null,
    selfCollisionPairs: chainProblems.length === 0 ? selfCollisionPairs(chain).length : 0,
    passed: violationCount === 0,
    violationCount,
    violationsByKind,
    violations,
    disclosure: dynamicsModelled ? SIM_DISCLOSURE_DYNAMICS : SIM_DISCLOSURE_KINEMATIC,
  };
  return { ...body, simReceiptSha256: canonicalSha256(body) };
}

export interface SimReceiptVerification {
  valid: boolean;
  passed: boolean;
  /** Torques were computed and checked (required by the real-machine interlock). */
  dynamicsModelled: boolean;
  /** Every joint declared jMax and EVERY sample's jerk was checked (required by the real-machine interlock). */
  jerkBounded: boolean;
  reason: 'OK' | 'SIM_RECEIPT_MALFORMED' | 'SIM_RECEIPT_HASH_MISMATCH' | 'SIM_FAILED';
}

/** Re-derive the receipt hash (tamper evidence) and check it genuinely passed. */
export function verifySimReceipt(receipt: unknown): SimReceiptVerification {
  const candidate = receipt as Partial<SimBeforeRealReceipt> | null;
  if (!candidate || typeof candidate !== 'object' || candidate.schema !== 'solomon.sim-before-real.v1'
    || typeof candidate.simReceiptSha256 !== 'string' || typeof candidate.passed !== 'boolean'
    || !Array.isArray(candidate.violations) || typeof candidate.violationCount !== 'number') {
    return { valid: false, passed: false, dynamicsModelled: false, jerkBounded: false, reason: 'SIM_RECEIPT_MALFORMED' };
  }
  const { simReceiptSha256, ...body } = candidate as SimBeforeRealReceipt;
  if (canonicalSha256(body) !== simReceiptSha256) return { valid: false, passed: false, dynamicsModelled: false, jerkBounded: false, reason: 'SIM_RECEIPT_HASH_MISMATCH' };
  const passed = candidate.passed === true && candidate.violationCount === 0 && candidate.violations.length === 0 && (candidate.samplesChecked ?? 0) > 0;
  const dynamicsModelled = candidate.dynamicsModelled === true && Array.isArray(candidate.checks) && candidate.checks.includes('joint_torque_limits_rnea');
  const jerkBounded = Array.isArray(candidate.checks) && candidate.checks.includes('jerk_limits');
  return { valid: true, passed, dynamicsModelled, jerkBounded, reason: passed ? 'OK' : 'SIM_FAILED' };
}
