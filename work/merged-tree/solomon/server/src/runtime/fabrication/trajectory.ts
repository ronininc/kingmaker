// Time-parameterization of a joint-space waypoint path — pure TypeScript.
//
// Two stop-at-each-waypoint, per-segment SYNCHRONIZED profiles. Within a segment every joint starts
// and stops together, so the end-effector follows the straight joint-space segment the planner
// validated (no joint "runs ahead" off the checked edge):
//
//   'trapezoidal' (default) — one shared accel time t_a; T and t_a are chosen so that for every joint
//        |Δ_j| / (T − t_a) ≤ vMax_j   and   |Δ_j| / ((T − t_a)·t_a) ≤ aMax_j.
//        Acceleration JUMPS between 0 and ±a at the phase boundaries (infinite jerk).
//
//   'scurve' — jerk-limited 7-phase profile on a normalized path parameter s ∈ [0, 1]:
//        q(t) = q0 + Δ·s(t). With V = min_j vMax_j/|Δ_j|, A = min_j aMax_j/|Δ_j|, J = min_j jMax_j/|Δ_j|,
//        s(t) is the time-optimal rest-to-rest profile under (V, A, J) (constant-jerk phases +J,0,−J,
//        cruise, −J,0,+J; shortened exactly when the distance is too short to reach V or A). Every joint
//        therefore respects |q̇_j| ≤ vMax_j, |q̈_j| ≤ aMax_j, |q⃛_j| ≤ jMax_j and acceleration is CONTINUOUS.
//
// Both are conservative (they stop at waypoints) and honest: neither is time-optimal along the whole
// path (no TOPP-RA), and each result says so.

import { canonicalSha256 } from './seeded-rng.js';

export interface TrajectoryLimits {
  vMax: number[];
  aMax: number[];
  /** Required for the 'scurve' profile. */
  jMax?: number[];
}

export interface TrajectorySample {
  t: number;
  q: number[];
  qd: number[];
  qdd: number[];
  /** Jerk — present for the 'scurve' profile. */
  qddd?: number[];
}

export interface TrajectorySegment {
  t0: number;
  duration: number;
  /** Trapezoid: the shared accel time. S-curve: the whole accel phase (2·t_j + t_c). */
  accelTime: number;
  from: number[];
  to: number[];
  /** S-curve only: constant-jerk phases of the normalized parameter s. */
  phases?: Array<{ duration: number; jerk: number }>;
}

export type TrajectoryProfile = 'synchronized-trapezoidal-stop-at-waypoints' | 'synchronized-scurve-jerk-limited-stop-at-waypoints';

export interface TrajectoryResult {
  status: 'OK' | 'INVALID_REQUEST';
  profile: TrajectoryProfile;
  duration: number;
  dt: number;
  dtAdjustedForSampleBound: boolean;
  segments: TrajectorySegment[];
  samples: TrajectorySample[];
  peakVelocity: number[];
  peakAcceleration: number[];
  /** S-curve only (the trapezoid's jerk is unbounded at its phase boundaries). */
  peakJerk?: number[];
  trajectorySha256: string | null;
  reason?: string;
  disclosure: string;
}

export const MAX_TRAJECTORY_SAMPLES = 20_000;

function segmentTiming(delta: number[], limits: TrajectoryLimits): { duration: number; accelTime: number } {
  const moving = delta.map((d, j) => ({ d: Math.abs(d), v: limits.vMax[j], a: limits.aMax[j] })).filter((entry) => entry.d > 1e-15);
  if (moving.length === 0) return { duration: 0, accelTime: 0 };
  // Per-joint minimum time for a rest-to-rest trapezoid (triangular when it never reaches vMax).
  let duration = Math.max(...moving.map(({ d, v, a }) => (d >= (v * v) / a ? d / v + v / a : 2 * Math.sqrt(d / a))));
  for (let guard = 0; guard < 4000; guard += 1) {
    let low = 0;
    let high = duration / 2;
    let feasible = true;
    for (const { d, v, a } of moving) {
      const disc = duration * duration - (4 * d) / a;
      if (disc < 0) { feasible = false; break; }
      low = Math.max(low, (duration - Math.sqrt(disc)) / 2);
      high = Math.min(high, duration - d / v);
    }
    if (feasible && low <= high * (1 + 1e-12) + 1e-15) {
      return { duration, accelTime: Math.min(Math.max(low, 1e-12), duration / 2) };
    }
    duration *= 1.005;
  }
  // Mathematically unreachable (feasibility always holds as T grows); fail loudly if it happens.
  throw new Error('TRAJECTORY_TIMING_UNRESOLVED');
}

function evaluateTrapezoid(segment: TrajectorySegment, tau: number): { q: number[]; qd: number[]; qdd: number[] } {
  const { duration: T, accelTime: ta, from, to } = segment;
  if (T <= 0) return { q: [...to], qd: to.map(() => 0), qdd: to.map(() => 0) };
  const cruise = T - ta;
  const q: number[] = [];
  const qd: number[] = [];
  const qdd: number[] = [];
  for (let j = 0; j < from.length; j += 1) {
    const delta = to[j] - from[j];
    const v = delta / cruise;
    const a = v / ta;
    if (tau <= ta) {
      q.push(from[j] + 0.5 * a * tau * tau); qd.push(a * tau); qdd.push(a);
    } else if (tau <= T - ta) {
      q.push(from[j] + 0.5 * a * ta * ta + v * (tau - ta)); qd.push(v); qdd.push(0);
    } else {
      const rem = Math.max(0, T - tau);
      q.push(to[j] - 0.5 * a * rem * rem); qd.push(a * rem); qdd.push(-a);
    }
  }
  return { q, qd, qdd };
}

// ── S-curve (jerk-limited) on a normalized parameter ─────────────────────────────

/** Distance covered while accelerating 0 → v under (A, J), and the phase times. */
function accelPhase(v: number, A: number, J: number): { tj: number; tc: number; distance: number } {
  if (v <= 0) return { tj: 0, tc: 0, distance: 0 };
  // Reaching A needs v ≥ A²/J; otherwise the acceleration peaks at √(vJ) with no constant-accel phase.
  const tj = v * J >= A * A ? A / J : Math.sqrt(v / J);
  const tc = v * J >= A * A ? v / A - A / J : 0;
  // The velocity curve is point-symmetric about its midpoint, so the mean velocity is v/2.
  return { tj, tc, distance: (v * (2 * tj + tc)) / 2 };
}

/** Time-optimal rest-to-rest constant-jerk phases for distance D under (V, A, J). */
export function scurvePhases(D: number, V: number, A: number, J: number): Array<{ duration: number; jerk: number }> {
  if (!(D > 0)) return [];
  let v = V;
  if (2 * accelPhase(V, A, J).distance > D) {
    // Cannot reach V: bisection on the peak velocity (distance is strictly increasing in v).
    let lo = 0;
    let hi = V;
    for (let k = 0; k < 200; k += 1) {
      const mid = (lo + hi) / 2;
      if (2 * accelPhase(mid, A, J).distance > D) hi = mid; else lo = mid;
    }
    v = lo;
  }
  const { tj, tc, distance } = accelPhase(v, A, J);
  const cruise = Math.max(0, (D - 2 * distance) / v);
  return [
    { duration: tj, jerk: J }, { duration: tc, jerk: 0 }, { duration: tj, jerk: -J },
    { duration: cruise, jerk: 0 },
    { duration: tj, jerk: -J }, { duration: tc, jerk: 0 }, { duration: tj, jerk: J },
  ].filter((phase) => phase.duration > 0);
}

/** Exact state (s, ṡ, s̈, s⃛) of a constant-jerk phase sequence at time t. */
function evaluatePhases(phases: Array<{ duration: number; jerk: number }>, t: number): [number, number, number, number] {
  let p = 0;
  let v = 0;
  let a = 0;
  let remaining = Math.max(0, t);
  for (const { duration, jerk } of phases) {
    if (remaining <= duration) {
      const h = remaining;
      return [p + v * h + (a * h * h) / 2 + (jerk * h * h * h) / 6, v + a * h + (jerk * h * h) / 2, a + jerk * h, jerk];
    }
    p += v * duration + (a * duration * duration) / 2 + (jerk * duration ** 3) / 6;
    v += a * duration + (jerk * duration * duration) / 2;
    a += jerk * duration;
    remaining -= duration;
  }
  return [p, v, a, 0];
}

function scurveSegment(from: number[], to: number[], limits: TrajectoryLimits, t0: number): TrajectorySegment | null {
  const delta = to.map((value, j) => value - from[j]);
  const moving = delta.map((d, j) => ({ d: Math.abs(d), j })).filter((entry) => entry.d > 1e-15);
  if (moving.length === 0) return null;
  const V = Math.min(...moving.map(({ d, j }) => limits.vMax[j] / d));
  const A = Math.min(...moving.map(({ d, j }) => limits.aMax[j] / d));
  const J = Math.min(...moving.map(({ d, j }) => limits.jMax![j] / d));
  const phases = scurvePhases(1, V, A, J);
  const duration = phases.reduce((sum, phase) => sum + phase.duration, 0);
  const accelTime = phases.slice(0, 3).reduce((sum, phase) => sum + phase.duration, 0);
  return { t0, duration, accelTime, from: [...from], to: [...to], phases };
}

function evaluateScurve(segment: TrajectorySegment, tau: number): { q: number[]; qd: number[]; qdd: number[]; qddd: number[] } {
  const [s, sd, sdd, sddd] = evaluatePhases(segment.phases ?? [], Math.min(tau, segment.duration));
  const at = tau >= segment.duration;
  return {
    q: segment.from.map((value, j) => (at ? segment.to[j] : value + (segment.to[j] - value) * s)),
    qd: segment.from.map((value, j) => (at ? 0 : (segment.to[j] - value) * sd)),
    qdd: segment.from.map((value, j) => (at ? 0 : (segment.to[j] - value) * sdd)),
    qddd: segment.from.map((value, j) => (at ? 0 : (segment.to[j] - value) * sddd)),
  };
}

export function timeParameterizePath(
  path: number[][],
  limits: TrajectoryLimits,
  options: { dt?: number; maxSamples?: number; profile?: 'trapezoidal' | 'scurve' } = {},
): TrajectoryResult {
  const scurve = options.profile === 'scurve';
  const base = scurve
    ? {
      profile: 'synchronized-scurve-jerk-limited-stop-at-waypoints' as const,
      disclosure: 'Synchronized jerk-limited S-curve (7 constant-jerk phases on a normalized path parameter) that stops at every waypoint; velocity, acceleration and jerk limited per joint; acceleration is continuous. Not time-optimal along the whole path.',
    }
    : {
      profile: 'synchronized-trapezoidal-stop-at-waypoints' as const,
      disclosure: 'Synchronized trapezoidal profile that stops at every waypoint; velocity/acceleration limited per joint. Not time-optimal and not jerk-limited.',
    };
  const invalid = (reason: string): TrajectoryResult => ({
    ...base, status: 'INVALID_REQUEST', duration: 0, dt: 0, dtAdjustedForSampleBound: false, segments: [], samples: [],
    peakVelocity: [], peakAcceleration: [], trajectorySha256: null, reason,
  });
  if (!Array.isArray(path) || path.length < 1) return invalid('EMPTY_PATH');
  const dof = path[0].length;
  if (dof === 0 || !path.every((q) => q.length === dof && q.every(Number.isFinite))) return invalid('PATH_DOF_OR_VALUE_INVALID');
  if (limits.vMax.length !== dof || limits.aMax.length !== dof) return invalid('LIMITS_DOF_MISMATCH');
  if (![...limits.vMax, ...limits.aMax].every((value) => Number.isFinite(value) && value > 0)) return invalid('LIMITS_MUST_BE_POSITIVE');
  if (scurve) {
    if (!Array.isArray(limits.jMax) || limits.jMax.length !== dof) return invalid('SCURVE_REQUIRES_JMAX_PER_JOINT');
    if (!limits.jMax.every((value) => Number.isFinite(value) && value > 0)) return invalid('LIMITS_MUST_BE_POSITIVE');
  }

  const segments: TrajectorySegment[] = [];
  let t0 = 0;
  for (let k = 1; k < path.length; k += 1) {
    if (scurve) {
      const segment = scurveSegment(path[k - 1], path[k], limits, t0);
      if (!segment || segment.duration <= 0) continue;
      segments.push(segment);
      t0 += segment.duration;
    } else {
      const delta = path[k].map((value, j) => value - path[k - 1][j]);
      const timing = segmentTiming(delta, limits);
      if (timing.duration <= 0) continue;
      segments.push({ t0, duration: timing.duration, accelTime: timing.accelTime, from: [...path[k - 1]], to: [...path[k]] });
      t0 += timing.duration;
    }
  }
  const duration = t0;
  const maxSamples = Math.min(Math.max(2, Math.floor(options.maxSamples ?? MAX_TRAJECTORY_SAMPLES)), MAX_TRAJECTORY_SAMPLES);
  let dt = Math.max(1e-4, options.dt ?? 0.01);
  let dtAdjustedForSampleBound = false;
  if (duration / dt + 2 > maxSamples) {
    dt = duration / (maxSamples - 2);
    dtAdjustedForSampleBound = true;
  }

  const samples: TrajectorySample[] = [];
  const peakVelocity = new Array<number>(dof).fill(0);
  const peakAcceleration = new Array<number>(dof).fill(0);
  const peakJerk = new Array<number>(dof).fill(0);
  const zeros = () => new Array<number>(dof).fill(0);
  const at = (t: number): TrajectorySample => {
    if (segments.length === 0) return { t, q: [...path[path.length - 1]], qd: zeros(), qdd: zeros(), ...(scurve ? { qddd: zeros() } : {}) };
    let index = segments.length - 1;
    for (let s = 0; s < segments.length; s += 1) {
      if (t < segments[s].t0 + segments[s].duration) { index = s; break; }
    }
    const segment = segments[index];
    const tau = Math.min(segment.duration, Math.max(0, t - segment.t0));
    return { t, ...(scurve ? evaluateScurve(segment, tau) : evaluateTrapezoid(segment, tau)) };
  };
  const steps = Math.floor(duration / dt + 1e-9);
  for (let k = 0; k <= steps; k += 1) samples.push(at(k * dt));
  if (samples[samples.length - 1].t < duration - 1e-12) samples.push(at(duration));
  // The final sample is exactly the goal, at rest.
  const last = samples[samples.length - 1];
  last.q = [...path[path.length - 1]];
  last.qd = zeros();
  last.qdd = zeros();
  if (scurve) last.qddd = zeros();
  for (const sample of samples) {
    for (let j = 0; j < dof; j += 1) {
      peakVelocity[j] = Math.max(peakVelocity[j], Math.abs(sample.qd[j]));
      peakAcceleration[j] = Math.max(peakAcceleration[j], Math.abs(sample.qdd[j]));
      if (sample.qddd) peakJerk[j] = Math.max(peakJerk[j], Math.abs(sample.qddd[j]));
    }
  }
  return {
    ...base,
    status: 'OK',
    duration,
    dt,
    dtAdjustedForSampleBound,
    segments,
    samples,
    peakVelocity,
    peakAcceleration,
    ...(scurve ? { peakJerk } : {}),
    trajectorySha256: canonicalSha256(samples),
  };
}
