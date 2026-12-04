#!/usr/bin/env tsx
// Deterministic proof of the pure-TS motion spine: seeded RRT-Connect + shortcutting and the
// synchronized trapezoidal time-parameterization.
//   - an obstacle that genuinely blocks the straight joint-space line is avoided;
//   - the timed trajectory ends exactly at the goal and every sample is within joint,
//     velocity and acceleration limits AND collision-free (checked per sample here);
//   - the same seed yields the same path hash; an impossible problem is reported FAILED.
import assert from 'node:assert/strict';
import {
  forwardKinematics,
  planarTwoLinkChain,
  sixDofArmChain,
  solveInverseKinematics,
  withinJointLimits,
  type KinematicChain,
} from '../../server/src/runtime/fabrication/kinematics.js';
import { planJointMotion } from '../../server/src/runtime/fabrication/motion-planner.js';
import { scurvePhases, timeParameterizePath } from '../../server/src/runtime/fabrication/trajectory.js';
import { isConfigurationClear, runSimBeforeReal, type SimEnvironment } from '../../server/src/runtime/fabrication/sim-before-real.js';
import { gravityTorques, inverseDynamics } from '../../server/src/runtime/fabrication/dynamics.js';

interface R { test: string; pass: boolean; detail: string }
const results: R[] = [];
const check = (test: string, pass: boolean, detail = '') => { results.push({ test, pass, detail }); console.log(`  ${pass ? 'PASS' : 'FAIL'} ${test}${detail ? ': ' + detail : ''}`); };

const arm = planarTwoLinkChain(1, 1);
const env: SimEnvironment = {
  envelope: { min: [-2.5, -2.5, -0.5], max: [2.5, 2.5, 0.5] },
  obstacles: [{ kind: 'sphere', id: 'post', center: [1.2, 1.2, 0], radius: 0.3 }],
};
const valid = (chain: KinematicChain) => (q: number[]) => isConfigurationClear(chain, q, env);
const limits = (chain: KinematicChain) => ({ lower: chain.joints.map((j) => j.min), upper: chain.joints.map((j) => j.max) });
const start = [0, 0];
const goal = [Math.PI / 2, 0];

// Precondition: the obstacle really blocks the straight joint-space path (else the test proves nothing).
const midway = [Math.PI / 4, 0];
check('MP-01 precondition: the straight joint-space line collides (arm at 45° hits the post)', !valid(arm)(midway) && valid(arm)(start) && valid(arm)(goal));

const plan = planJointMotion({ start, goal, ...limits(arm), isStateValid: valid(arm), seed: 11 });
check('MP-02 RRT-Connect SOLVES the blocked problem', plan.status === 'SOLVED' && plan.path.length >= 3,
  `status=${plan.status} waypoints=${plan.path.length} raw=${plan.rawWaypoints} iters=${plan.iterations} nodes=${plan.nodes}`);
const ends = plan.path.length > 0 && JSON.stringify(plan.path[0]) === JSON.stringify(start) && JSON.stringify(plan.path[plan.path.length - 1]) === JSON.stringify(goal);
check('MP-03 path starts at start and ends exactly at goal', ends);
check('MP-04 shortcutting reduced (or kept) the waypoint count', plan.path.length <= plan.rawWaypoints, `raw=${plan.rawWaypoints} final=${plan.path.length}`);

const vMax = arm.joints.map((j) => j.vMax!);
const aMax = arm.joints.map((j) => j.aMax!);
const traj = timeParameterizePath(plan.path, { vMax, aMax }, { dt: 0.005 });
const last = traj.samples[traj.samples.length - 1];
check('MP-05 trajectory ends at the goal, at rest', traj.status === 'OK'
  && last.q.every((v, i) => Math.abs(v - goal[i]) < 1e-12) && last.qd.every((v) => v === 0),
  `duration=${traj.duration.toFixed(3)}s samples=${traj.samples.length}`);
let limitViolations = 0;
let collisions = 0;
let continuity = 0;
traj.samples.forEach((s, k) => {
  if (!withinJointLimits(arm, s.q)) limitViolations += 1;
  s.qd.forEach((v, j) => { if (Math.abs(v) > vMax[j] * (1 + 1e-9)) limitViolations += 1; });
  s.qdd.forEach((a, j) => { if (Math.abs(a) > aMax[j] * (1 + 1e-9)) limitViolations += 1; });
  if (!isConfigurationClear(arm, s.q, env)) collisions += 1;
  if (k > 0) s.q.forEach((v, j) => { if (Math.abs(v - traj.samples[k - 1].q[j]) > vMax[j] * (s.t - traj.samples[k - 1].t) + 1e-12) continuity += 1; });
});
check('MP-06 every sample is within joint position, velocity and acceleration limits', limitViolations === 0, `violations=${limitViolations}`);
check('MP-07 every sampled configuration is collision-free (obstacle avoided along the TIMED path)', collisions === 0, `collidingSamples=${collisions}`);
check('MP-08 no sample-to-sample jump exceeds vMax·dt (continuous)', continuity === 0);
check('MP-09 at least one joint actually reaches its velocity or acceleration limit (profile is limit-driven, not arbitrary)',
  traj.peakVelocity.some((v, j) => v > 0.999 * vMax[j]) || traj.peakAcceleration.some((a, j) => a > 0.999 * aMax[j]),
  `peakV=${traj.peakVelocity.map((v) => v.toFixed(3))} peakA=${traj.peakAcceleration.map((a) => a.toFixed(3))}`);

// Elbow must bend to get around the post: the path cannot be the straight (elbow ~0) sweep.
const maxElbow = Math.max(...plan.path.map((q) => Math.abs(q[1])));
check('MP-10 the avoiding path bends the elbow (geometric evidence it went around the post)', maxElbow > 0.3, `max|q2|=${maxElbow.toFixed(3)}`);

// ── Determinism ──────────────────────────────────────────────────────────────────
const again = planJointMotion({ start, goal, ...limits(arm), isStateValid: valid(arm), seed: 11 });
check('MP-11 same seed ⇒ identical path hash', again.pathSha256 === plan.pathSha256 && plan.pathSha256 !== null, String(plan.pathSha256).slice(0, 16));
const other = planJointMotion({ start, goal, ...limits(arm), isStateValid: valid(arm), seed: 12 });
check('MP-12 a different seed still solves (and is independently re-validated)', other.status === 'SOLVED', `hash=${String(other.pathSha256).slice(0, 16)}`);
const trajAgain = timeParameterizePath(again.path, { vMax, aMax }, { dt: 0.005 });
check('MP-13 trajectory hash is deterministic', trajAgain.trajectorySha256 === traj.trajectorySha256);

// ── Honest failure ───────────────────────────────────────────────────────────────
const stiff: KinematicChain = {
  name: 'stiff-elbow',
  joints: [
    { ...arm.joints[0], min: -0.5, max: 2 },
    { ...arm.joints[1], min: -0.1, max: 0.1 },
  ],
};
const impossible = planJointMotion({ start, goal, ...limits(stiff), isStateValid: valid(stiff), seed: 3, maxIterations: 400 });
check('MP-14 an impossible problem (elbow cannot fold, post blocks every sweep) is FAILED, never a fake path',
  impossible.status === 'FAILED' && impossible.solved === false && impossible.path.length === 0 && impossible.pathSha256 === null,
  `status=${impossible.status} reason=${impossible.reason}`);
const badGoal = planJointMotion({ start, goal: midway, ...limits(arm), isStateValid: valid(arm), seed: 3 });
check('MP-15 a colliding goal is INVALID_GOAL', badGoal.status === 'INVALID_GOAL');

// ── 6-DOF: IK goal → plan → timed trajectory reaches the Cartesian target ────────
const six = sixDofArmChain();
const sixEnv: SimEnvironment = { envelope: { min: [-1.3, -1.3, -1.3], max: [1.3, 1.3, 1.3] }, obstacles: [{ kind: 'aabb', id: 'table', min: [-1.3, -1.3, -1.3], max: [1.3, 1.3, -0.35] }] };
const sixStart = [0, -1.2, 1.2, -1.57, -1.57, 0];
const target = { position: [0.35, 0.3, 0.25] as [number, number, number] };
const ik = solveInverseKinematics(six, target, { initial: sixStart, seed: 5 });
const sixPlan = planJointMotion({
  start: sixStart, goal: ik.q, lower: six.joints.map((j) => j.min), upper: six.joints.map((j) => j.max),
  isStateValid: (q) => isConfigurationClear(six, q, sixEnv), seed: 5,
});
const sixTraj = timeParameterizePath(sixPlan.path, { vMax: six.joints.map((j) => j.vMax!), aMax: six.joints.map((j) => j.aMax!) });
const endPos = forwardKinematics(six, sixTraj.samples[sixTraj.samples.length - 1].q).position;
const goalErr = Math.hypot(endPos[0] - target.position[0], endPos[1] - target.position[1], endPos[2] - target.position[2]);
check('MP-16 6-DOF: IK goal → RRT-Connect → trajectory reaches the Cartesian target', ik.converged && sixPlan.solved && goalErr < 1e-5,
  `ik=${ik.status} plan=${sixPlan.status} err=${goalErr.toExponential(2)} duration=${sixTraj.duration.toFixed(2)}s`);
check('MP-17 6-DOF trajectory stays clear of the table on every sample',
  sixTraj.samples.every((s) => isConfigurationClear(six, s.q, sixEnv)), `samples=${sixTraj.samples.length}`);

// ── Jerk-limited S-curve option ─────────────────────────────────────────────────
const jMax = arm.joints.map((j) => j.jMax!);
const scurve = timeParameterizePath(plan.path, { vMax, aMax, jMax }, { dt: 0.001, profile: 'scurve' });
const trapFine = timeParameterizePath(plan.path, { vMax, aMax }, { dt: 0.001 });
const sLast = scurve.samples[scurve.samples.length - 1];
check('MP-18 the S-curve trajectory ends exactly at the goal, at rest (q̇ = q̈ = q⃛ = 0)',
  scurve.status === 'OK' && scurve.profile === 'synchronized-scurve-jerk-limited-stop-at-waypoints'
    && sLast.q.every((v, i) => Math.abs(v - goal[i]) < 1e-12) && [...sLast.qd, ...sLast.qdd, ...(sLast.qddd ?? [1])].every((v) => v === 0),
  `duration=${scurve.duration.toFixed(3)}s segments=${scurve.segments.length}`);
// Independent of the analytic derivatives: finite differences of the SAMPLED positions.
const fd = (samples: typeof scurve.samples) => {
  const peakV = [0, 0];
  const peakA = [0, 0];
  const peakJ = [0, 0];
  for (let k = 3; k < samples.length; k += 1) {
    const h = samples[k].t - samples[k - 1].t;
    if (Math.abs(h - 0.001) > 1e-9 || Math.abs(samples[k - 1].t - samples[k - 2].t - h) > 1e-9 || Math.abs(samples[k - 2].t - samples[k - 3].t - h) > 1e-9) continue;
    for (let j = 0; j < 2; j += 1) {
      const [q0, q1, q2, q3] = [samples[k - 3].q[j], samples[k - 2].q[j], samples[k - 1].q[j], samples[k].q[j]];
      peakV[j] = Math.max(peakV[j], Math.abs(q3 - q2) / h);
      peakA[j] = Math.max(peakA[j], Math.abs(q3 - 2 * q2 + q1) / (h * h));
      peakJ[j] = Math.max(peakJ[j], Math.abs(q3 - 3 * q2 + 3 * q1 - q0) / (h * h * h));
    }
  }
  return { peakV, peakA, peakJ };
};
const sFd = fd(scurve.samples);
const tFd = fd(trapFine.samples);
check('MP-19 finite differences of the sampled S-curve stay within vMax, aMax and jMax on every joint (1% discretisation slack)',
  sFd.peakV.every((v, j) => v <= vMax[j] * 1.01) && sFd.peakA.every((a, j) => a <= aMax[j] * 1.01) && sFd.peakJ.every((x, j) => x <= jMax[j] * 1.01)
    && (scurve.peakJerk ?? []).every((x, j) => x <= jMax[j] * (1 + 1e-9)),
  `fdV=${sFd.peakV.map((v) => v.toFixed(3))} fdA=${sFd.peakA.map((v) => v.toFixed(3))} fdJ=${sFd.peakJ.map((v) => v.toFixed(2))} jMax=${jMax}`);
const accelJump = (samples: typeof scurve.samples) => Math.max(...samples.slice(1).flatMap((sm, k) => sm.qdd.map((a, j) => Math.abs(a - samples[k].qdd[j]))));
check('MP-20 acceleration is CONTINUOUS on the S-curve (no step larger than jMax·dt) while the trapezoid steps by its full aMax; the jerk costs time',
  accelJump(scurve.samples) <= Math.max(...jMax) * 0.001 * (1 + 1e-6) + 1e-12 && tFd.peakJ.some((x, j) => x > jMax[j] * 10) && accelJump(trapFine.samples) >= 0.99 * Math.min(...aMax)
    && scurve.duration > trapFine.duration && scurve.duration < 2 * trapFine.duration,
  `sJump=${accelJump(scurve.samples).toExponential(2)} trapJump=${accelJump(trapFine.samples).toFixed(3)} T=${trapFine.duration.toFixed(3)}→${scurve.duration.toFixed(3)}s`);
// The 7-phase profile integrates EXACTLY to the distance in all three regimes.
const integrate = (phases: Array<{ duration: number; jerk: number }>) => { let p = 0, v = 0, a = 0; for (const { duration: h, jerk } of phases) { p += v * h + (a * h * h) / 2 + (jerk * h ** 3) / 6; v += a * h + (jerk * h * h) / 2; a += jerk * h; } return { p, v, a }; };
const regimes = [scurvePhases(10, 2, 4, 40), scurvePhases(0.05, 2, 4, 40), scurvePhases(10, 2, 4, 5)];
check('MP-21 scurvePhases is exact: full 7-phase, "never reaches V or A" (short move) and "jerk-bound" regimes each end at distance D, at rest',
  regimes.every((ph, i) => { const r = integrate(ph); return Math.abs(r.p - [10, 0.05, 10][i]) < 1e-9 && Math.abs(r.v) < 1e-9 && Math.abs(r.a) < 1e-9; })
    && regimes[0].length === 7 && regimes[1].length < 7,
  regimes.map((ph) => `${ph.length} phases`).join(', '));
const scurveReceipt = runSimBeforeReal(arm, scurve, env);
check('MP-22 the timed S-curve passes sim-before-real with the JERK limits and RNEA torque limits checked',
  scurveReceipt.passed && scurveReceipt.checks.includes('jerk_limits') && scurveReceipt.checks.includes('joint_torque_limits_rnea') && scurveReceipt.dynamicsModelled,
  `violations=${scurveReceipt.violationCount} utilization=${scurveReceipt.peakTorqueUtilization?.toFixed(3)}`);
const tooJerky = runSimBeforeReal({ ...arm, joints: arm.joints.map((j) => ({ ...j, jMax: 5 })) }, scurve, env);
check('MP-23 the same S-curve against a 5 rad/s³ declared jerk limit trips JERK_LIMIT (the sim reads the samples, not the planner\'s word)',
  !tooJerky.passed && tooJerky.violations.some((v) => v.kind === 'JERK_LIMIT'));
// The trapezoid of MP-20 (acceleration steps → unbounded jerk) on this jMax-declaring arm: the sim must NOT pass
// it, must not claim 'jerk_limits', and the finite-difference jerk it records exceeds jMax.
const trapReceipt = runSimBeforeReal(arm, trapFine, env);
const trapFdJerk = Math.max(0, ...trapReceipt.violations.filter((v) => v.kind === 'JERK_LIMIT').map((v) => Math.abs(v.value ?? 0)));
check('MP-23b the trapezoid FAILS sim-before-real on the jMax-declaring arm (JERK_STATE_MISSING + finite-difference JERK_LIMIT) and never claims jerk_limits',
  !trapReceipt.passed && !trapReceipt.checks.includes('jerk_limits') && trapReceipt.violations.some((v) => v.kind === 'JERK_STATE_MISSING') && trapFdJerk > Math.max(...jMax),
  `violations=${trapReceipt.violationCount} fdJerk=${trapFdJerk.toFixed(1)} jMax=${jMax}`);

// Gravity-torque closed form for a 2-link arm, evaluated ALONG the timed S-curve: the same arm stood up in a
// vertical plane (gravity −y), RNEA at every sample vs M(q)q̈ + C(q,q̇)q̇ + G(q).
const [l1, l2] = [1, 1];
const [m1, m2] = [arm.joints[0].mass!, arm.joints[1].mass!];
const [lc1, lc2] = [l1 / 2, l2 / 2];
const [I1, I2] = [arm.joints[0].inertia![8], arm.joints[1].inertia![8]];
const g = 9.81;
let closedErr = 0;
let gravityOnlyErr = 0;
for (const smp of scurve.samples) {
  const [q1, q2] = smp.q;
  const c2 = Math.cos(q2);
  const h = m2 * l1 * lc2 * Math.sin(q2);
  const G1 = (m1 * lc1 + m2 * l1) * g * Math.cos(q1) + m2 * lc2 * g * Math.cos(q1 + q2);
  const G2 = m2 * lc2 * g * Math.cos(q1 + q2);
  const M11 = m1 * lc1 * lc1 + m2 * (l1 * l1 + lc2 * lc2 + 2 * l1 * lc2 * c2) + I1 + I2;
  const M12 = m2 * (lc2 * lc2 + l1 * lc2 * c2) + I2;
  const M22 = m2 * lc2 * lc2 + I2;
  const [a1, a2] = smp.qdd;
  const [w1, w2] = smp.qd;
  const tau = inverseDynamics(arm, smp.q, smp.qd, smp.qdd, { gravity: [0, -g, 0] });
  closedErr = Math.max(closedErr, Math.abs(tau[0] - (M11 * a1 + M12 * a2 - h * w2 * w2 - 2 * h * w1 * w2 + G1)), Math.abs(tau[1] - (M12 * a1 + M22 * a2 + h * w1 * w1 + G2)));
  const tg = gravityTorques(arm, smp.q, { gravity: [0, -g, 0] });
  gravityOnlyErr = Math.max(gravityOnlyErr, Math.abs(tg[0] - G1), Math.abs(tg[1] - G2));
}
check('MP-24 along every S-curve sample, RNEA torques of the (vertical-plane) 2-link arm match the closed-form gravity torques and full M q̈ + C q̇ + G',
  closedErr < 1e-9 && gravityOnlyErr < 1e-9, `samples=${scurve.samples.length} maxErr=${closedErr.toExponential(2)} gravityErr=${gravityOnlyErr.toExponential(2)}`);

const failed = results.filter((r) => !r.pass);
console.log(`\n${results.length - failed.length}/${results.length} checks passed.`);
assert.equal(failed.length, 0, `fabrication motion planning checks failed: ${failed.map((r) => r.test).join('; ')}`);
console.log('FABRICATION_MOTION_PLANNING_PASS\n');
