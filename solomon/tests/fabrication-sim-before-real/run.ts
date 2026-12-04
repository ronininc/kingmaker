#!/usr/bin/env tsx
// Proof: sim-before-real is wired into the LIVE fabrication interlock.
//   - a colliding trajectory fails the kinematic sim, and its receipt BLOCKS real mode (SIM_FAILED);
//   - a clean trajectory passes the sim, yet real mode still ends EXECUTION_HELD_NO_BINDING (never actuated);
//   - a missing receipt blocks real mode (SIM_BEFORE_REAL_MISSING); an edited receipt is refused (SIM_RECEIPT_INVALID);
//   - velocity / envelope / joint-limit violations are each caught;
//   - the license gate reads real package.json declarations (not hardcoded strings);
//   - the native TS robotics lane + POST /api/fabrication/robotics/plan are governed, audited, honest.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';

const runtimeRoot = mkdtempSync(join(tmpdir(), 'solomon-fabrication-sim-before-real-'));
mkdirSync(join(runtimeRoot, 'data', 'sqlite'), { recursive: true });
process.env.SOLOMON_RUNTIME_ROOT = runtimeRoot;
process.env.SOLOMON_DATA_DIR = join(runtimeRoot, 'data');
process.env.SOLOMON_SECURE_ROOT = join(runtimeRoot, 'secure');
process.env.SOLOMON_ENV_PATH = join(runtimeRoot, '.env');
process.env.NODE_ENV = 'test';

interface R { test: string; pass: boolean; detail: string }
const results: R[] = [];
const check = (test: string, pass: boolean, detail = '') => { results.push({ test, pass, detail }); console.log(`  ${pass ? 'PASS' : 'FAIL'} ${test}${detail ? ': ' + detail : ''}`); };

async function main(): Promise<void> {
  const { planarTwoLinkChain } = await import('../../server/src/runtime/fabrication/kinematics.js');
  const { timeParameterizePath } = await import('../../server/src/runtime/fabrication/trajectory.js');
  const { runSimBeforeReal, verifySimReceipt } = await import('../../server/src/runtime/fabrication/sim-before-real.js');
  const { dispatchFabricationAdapterAction, evaluateFabricationAdapterGovernance, __setFabricationLicenseScopeProviderForTests } = await import('../../server/src/runtime/fabrication-execution-adapters.js');
  const { evaluateLicenseScope, spdxExpressionAllowed, verifyLicenseScopeReport, evaluateFabricationToolchainLicenseScope } = await import('../../server/src/runtime/fabrication/license-gate.js');
  const { inverseDynamics, gravityTorques, massMatrix } = await import('../../server/src/runtime/fabrication/dynamics.js');
  const { createSeededRng, canonicalSha256 } = await import('../../server/src/runtime/fabrication/seeded-rng.js');

  // A hermetic, fully permissive package tree: the license report the real-machine gate needs,
  // independent of whatever this host's node_modules contain.
  const pkg = (root: string, name: string, manifest: Record<string, unknown>) => {
    mkdirSync(join(root, 'node_modules', ...name.split('/')), { recursive: true });
    writeFileSync(join(root, 'node_modules', ...name.split('/'), 'package.json'), JSON.stringify({ name, version: '1.0.0', ...manifest }));
  };
  const permissiveRoot = mkdtempSync(join(tmpdir(), 'solomon-license-permissive-'));
  pkg(permissiveRoot, 'fab-kernel', { license: 'Apache-2.0', dependencies: { 'geom-core': '^1' } });
  pkg(permissiveRoot, 'geom-core', { license: 'MIT' });
  const verifiedLicense = evaluateLicenseScope(['fab-kernel'], { searchRoots: [permissiveRoot] });
  const { runFabricationRoboticsNative } = await import('../../server/src/runtime/fabrication-robotics-runtime.js');

  const arm = planarTwoLinkChain(1, 1);
  const env = {
    envelope: { min: [-2.5, -2.5, -0.5] as [number, number, number], max: [2.5, 2.5, 0.5] as [number, number, number] },
    obstacles: [{ kind: 'sphere' as const, id: 'post', center: [1.2, 1.2, 0] as [number, number, number], radius: 0.3 }],
  };
  const limits = { vMax: arm.joints.map((j) => j.vMax!), aMax: arm.joints.map((j) => j.aMax!) };
  // planar-2r declares jMax on both joints, so its limit-respecting trajectory is the jerk-limited S-curve.
  const jerkLimits = { ...limits, jMax: arm.joints.map((j) => j.jMax!) };
  // A robot adapter declares the kinematic chain it IS (review round 2): a receipt is evidence only for that chain.
  const trusted = {
    adapterId: 'sbr-robot', kind: 'ROBOTIC_SYSTEM' as const, label: 'Trusted robot', capabilities: ['move'],
    simulationOnly: false, machineEndpoint: 'robot.cell.internal', safetyProofId: 'safety-case-1', trustLevel: 'SAFETY_VERIFIED' as const,
    robotChainSha256: canonicalSha256(arm),
  };

  // ── Colliding trajectory: straight sweep through the post ───────────────────────
  const colliding = timeParameterizePath([[0, 0], [Math.PI / 2, 0]], limits, { dt: 0.01 });
  const badReceipt = runSimBeforeReal(arm, colliding, env);
  check('SBR-01 a trajectory sweeping through an obstacle FAILS the sim with COLLISION violations',
    badReceipt.passed === false && badReceipt.violations.some((v) => v.kind === 'COLLISION' && v.obstacle === 'post'),
    `violations=${badReceipt.violationCount}`);
  const blockedByFail = dispatchFabricationAdapterAction(trusted, { mode: 'REAL_MACHINE', operatorConfirmed: true, simReceipt: badReceipt });
  check('SBR-02 real mode with a FAILING receipt is EXECUTION_BLOCKED (SIM_FAILED), nothing sent',
    blockedByFail.status === 'EXECUTION_BLOCKED' && blockedByFail.blockers.includes('SIM_FAILED') && blockedByFail.actuated === false && blockedByFail.sentToMachine === false && blockedByFail.simulation === null,
    blockedByFail.blockers.join(','));

  // ── Clean trajectory: the planner's collision-free path around the post ────────
  // (A hand-drawn "fold the elbow" path was tried first and the sim correctly caught the
  // forearm clipping the post while folding — so the clean case uses the validated planner path.)
  const { planJointMotion } = await import('../../server/src/runtime/fabrication/motion-planner.js');
  const { isConfigurationClear } = await import('../../server/src/runtime/fabrication/sim-before-real.js');
  const cleanPlan = planJointMotion({
    start: [0, 0], goal: [Math.PI / 2, 0], lower: arm.joints.map((j) => j.min), upper: arm.joints.map((j) => j.max),
    isStateValid: (q) => isConfigurationClear(arm, q, env), seed: 11,
  });
  const clean = timeParameterizePath(cleanPlan.path, jerkLimits, { dt: 0.01, profile: 'scurve' });
  const goodReceipt = runSimBeforeReal(arm, clean, env);
  check('SBR-03 a clean, limit-respecting (jerk-limited S-curve), envelope-contained trajectory PASSES the sim with velocity, acceleration AND jerk checked on every sample',
    goodReceipt.passed === true && goodReceipt.violationCount === 0 && goodReceipt.samplesChecked === clean.samples.length
      && ['velocity_limits', 'acceleration_limits', 'jerk_limits'].every((c) => goodReceipt.checks.includes(c)) && verifySimReceipt(goodReceipt).jerkBounded === true,
    `samples=${goodReceipt.samplesChecked} sha=${goodReceipt.simReceiptSha256.slice(0, 16)}`);
  // The SAME collision-free path on a trapezoid: its acceleration steps between 0 and ±a (unbounded jerk) and
  // it carries no qddd. It must NOT pass a chain that declares jMax, and must not claim 'jerk_limits'.
  const trapezoid = timeParameterizePath(cleanPlan.path, limits, { dt: 0.01 });
  const trapReceipt = runSimBeforeReal(arm, trapezoid, env);
  const trapKinds = new Set(trapReceipt.violations.map((v) => v.kind));
  const fdJerks = trapReceipt.violations.filter((v) => v.kind === 'JERK_LIMIT' && /finite-difference/.test(v.detail));
  const peakFdJerk = Math.max(0, ...fdJerks.map((v) => Math.abs(v.value ?? 0)));
  check('SBR-03b a TRAPEZOID on the jMax-declaring planar-2r FAILS the sim (JERK_STATE_MISSING + finite-difference JERK_LIMIT) and does NOT claim jerk_limits',
    trapReceipt.passed === false && trapKinds.has('JERK_STATE_MISSING') && fdJerks.length > 0 && peakFdJerk > arm.joints[0].jMax!
      && !trapReceipt.checks.includes('jerk_limits') && verifySimReceipt(trapReceipt).passed === false && verifySimReceipt(trapReceipt).jerkBounded === false,
    `kinds=${[...trapKinds].join(',')} fdJerkViolations=${trapReceipt.violations.filter((v) => v.kind === 'JERK_LIMIT').length}(recorded) peakFdJerk=${peakFdJerk.toFixed(1)} = ${(peakFdJerk / arm.joints[0].jMax!).toFixed(1)}× jMax ${arm.joints[0].jMax}`);
  const byKindTotal = Object.values(trapReceipt.violationsByKind).reduce((sum, count) => sum + (count ?? 0), 0);
  check('SBR-03g the receipt carries TRUE per-kind totals (uncapped; they sum to violationCount) and keeps the first violation of every kind',
    byKindTotal === trapReceipt.violationCount && Object.keys(trapReceipt.violationsByKind).every((kind) => trapKinds.has(kind as never)),
    JSON.stringify(trapReceipt.violationsByKind));
  const trapBlocked = dispatchFabricationAdapterAction(trusted, { mode: 'REAL_MACHINE', operatorConfirmed: true, simReceipt: trapReceipt, licenseScope: verifiedLicense });
  check('SBR-03c the trapezoid receipt BLOCKS real mode (SIM_FAILED), nothing sent',
    trapBlocked.status === 'EXECUTION_BLOCKED' && trapBlocked.blockers.includes('SIM_FAILED') && trapBlocked.actuated === false, trapBlocked.blockers.join(','));
  const tightJerk = runSimBeforeReal({ ...arm, joints: arm.joints.map((j) => ({ ...j, jMax: 1 })) }, trapezoid, env);
  check('SBR-03d jMax = 1 on every joint: the trapezoid records JERK_LIMIT violations (the limit is read, never skipped)',
    !tightJerk.passed && tightJerk.violations.filter((v) => v.kind === 'JERK_LIMIT').length > 0, `jerkViolations=${tightJerk.violations.filter((v) => v.kind === 'JERK_LIMIT').length}`);
  // A trajectory that CLAIMS zero jerk over a jumping acceleration is caught by the finite-difference cross-check.
  const lyingJerk = { samples: trapezoid.samples.map((sample) => ({ ...sample, qddd: sample.q.map(() => 0) })) };
  const lyingReceipt = runSimBeforeReal(arm, lyingJerk, env);
  check('SBR-03e samples that declare qddd = 0 over a stepping acceleration still FAIL (finite-difference JERK_LIMIT); the claim is not trusted',
    !lyingReceipt.passed && !lyingReceipt.violations.some((v) => v.kind === 'JERK_STATE_MISSING') && lyingReceipt.violations.some((v) => v.kind === 'JERK_LIMIT' && /finite-difference/.test(v.detail)),
    `violations=${lyingReceipt.violationCount}`);
  // A chain that declares NO jerk limit: the trapezoid passes, honestly without 'jerk_limits', and real mode
  // still refuses it (SIM_JERK_NOT_BOUNDED) — a real machine needs a jerk-bounded receipt.
  const noJerkArm = { ...arm, joints: arm.joints.map(({ jMax: _j, ...rest }) => rest) };
  const noJerkReceipt = runSimBeforeReal(noJerkArm, trapezoid, env);
  const noJerkDecision = evaluateFabricationAdapterGovernance({ ...trusted, robotChainSha256: canonicalSha256(noJerkArm) }, { mode: 'REAL_MACHINE', operatorConfirmed: true, simReceipt: noJerkReceipt, licenseScope: verifiedLicense });
  const partialJerkArm = { ...arm, joints: [arm.joints[0], (({ jMax: _j, ...rest }) => rest)(arm.joints[1])] };
  const partialReceipt = runSimBeforeReal(partialJerkArm, clean, env);
  const partialDecision = evaluateFabricationAdapterGovernance({ ...trusted, robotChainSha256: canonicalSha256(partialJerkArm) }, { mode: 'REAL_MACHINE', operatorConfirmed: true, simReceipt: partialReceipt, licenseScope: verifiedLicense });
  check('SBR-03h jMax declared on only ONE joint: the S-curve passes but the receipt says jerk_limits_declared_joints_only (not jerk_limits), and real mode blocks it (SIM_JERK_NOT_BOUNDED)',
    partialReceipt.passed && partialReceipt.checks.includes('jerk_limits_declared_joints_only') && !partialReceipt.checks.includes('jerk_limits')
      && partialDecision.blockers.includes('SIM_JERK_NOT_BOUNDED') && partialDecision.blockers.length === 1,
    `${partialReceipt.checks.filter((c) => /jerk/.test(c)).join(',')} blockers=${partialDecision.blockers.join(',')}`);
  check('SBR-03f with no jMax declared the trapezoid passes WITHOUT claiming jerk_limits, and real mode blocks it (SIM_JERK_NOT_BOUNDED)',
    noJerkReceipt.passed && !noJerkReceipt.checks.includes('jerk_limits') && noJerkDecision.blockers.includes('SIM_JERK_NOT_BOUNDED') && noJerkDecision.blockers.length === 1,
    noJerkDecision.blockers.join(','));
  const held = dispatchFabricationAdapterAction(trusted, { mode: 'REAL_MACHINE', operatorConfirmed: true, simReceipt: goodReceipt, licenseScope: verifiedLicense });
  check('SBR-04 a passing (dynamics-modelled) receipt + verified license on a fully trusted adapter still ends EXECUTION_HELD_NO_BINDING (never actuated)',
    held.status === 'EXECUTION_HELD_NO_BINDING' && held.actuated === false && held.sentToMachine === false && held.blockers.includes('NO_PHYSICAL_MACHINE_BINDING'),
    held.status);

  const missing = dispatchFabricationAdapterAction(trusted, { mode: 'REAL_MACHINE', operatorConfirmed: true });
  check('SBR-05 a missing receipt BLOCKS real mode (SIM_BEFORE_REAL_MISSING)',
    missing.status === 'EXECUTION_BLOCKED' && missing.blockers.includes('SIM_BEFORE_REAL_MISSING'), missing.blockers.join(','));

  const forged = { ...badReceipt, passed: true, violationCount: 0, violations: [] };
  const forgedDecision = evaluateFabricationAdapterGovernance(trusted, { mode: 'REAL_MACHINE', operatorConfirmed: true, simReceipt: forged });
  check('SBR-06 an edited "passed:true" receipt is refused (hash re-derived → SIM_RECEIPT_INVALID)',
    forgedDecision.status === 'EXECUTION_BLOCKED' && forgedDecision.blockers.includes('SIM_RECEIPT_INVALID') && verifySimReceipt(forged).reason === 'SIM_RECEIPT_HASH_MISMATCH',
    forgedDecision.blockers.join(','));

  const simOnly = dispatchFabricationAdapterAction({ ...trusted, simulationOnly: true, trustLevel: 'LAB_SIMULATION' }, { mode: 'SIMULATION', operatorConfirmed: false });
  check('SBR-07 SIMULATION mode needs no receipt (existing callers unaffected) and still never actuates',
    simOnly.status === 'SIMULATION_READY' && simOnly.simulation?.sentToMachine === false && simOnly.simulation?.planSource === 'STUB_NO_GEOMETRY');

  check('SBR-08 receipts are deterministic (same input ⇒ same simReceiptSha256)',
    runSimBeforeReal(arm, clean, env).simReceiptSha256 === goodReceipt.simReceiptSha256);

  // ── Each limit class is caught ─────────────────────────────────────────────────
  // (Built on the limit-driven trapezoid, which reaches vMax — the S-curve on these short segments does not.)
  const fast = { samples: trapezoid.samples.map((s) => ({ ...s, t: s.t / 3, qd: s.qd.map((v) => v * 3), qdd: s.qdd.map((a) => a * 9) })) };
  const fastReceipt = runSimBeforeReal(arm, fast, env);
  const kinds = new Set(fastReceipt.violations.map((v) => v.kind));
  check('SBR-09 a 3× time-compressed trajectory trips VELOCITY_LIMIT, ACCELERATION_LIMIT and CONTINUITY',
    !fastReceipt.passed && kinds.has('VELOCITY_LIMIT') && kinds.has('ACCELERATION_LIMIT') && kinds.has('CONTINUITY'), [...kinds].join(','));
  const tight = runSimBeforeReal(arm, clean, { ...env, envelope: { min: [-2.5, -2.5, -0.5], max: [1.5, 2.5, 0.5] } });
  check('SBR-10 a link leaving the work envelope trips ENVELOPE', !tight.passed && tight.violations.some((v) => v.kind === 'ENVELOPE'));
  const overLimit = runSimBeforeReal({ ...arm, joints: [arm.joints[0], { ...arm.joints[1], max: 1.5 }] }, clean, env);
  check('SBR-11 a sample beyond a joint limit trips JOINT_LIMIT', !overLimit.passed && overLimit.violations.some((v) => v.kind === 'JOINT_LIMIT' && v.joint === 1));
  const noEnvelope = runSimBeforeReal(arm, clean, { obstacles: env.obstacles });
  check('SBR-12 an undeclared work envelope cannot pass (ENVELOPE_UNDECLARED)', !noEnvelope.passed && noEnvelope.violations.some((v) => v.kind === 'ENVELOPE_UNDECLARED'));

  // ── Claimed derivatives are tied to q (review round 2) ─────────────────────────
  // q[0] jumps from rest to 1.9 rad/s and back while EVERY sample claims qd = qdd = qddd = 0. The motion q
  // implies needs ~190 rad/s² (aMax 4) and, by RNEA, ~507 N·m at the shoulder (tauMax 40). Before the fix
  // this receipt PASSED claiming velocity/acceleration/jerk/torque checks (only |Δq| ≤ vMax·dt tied q to anything).
  const lyingStateSamples: Array<{ t: number; q: number[]; qd: number[]; qdd: number[]; qddd: number[] }> = [];
  for (let k = 0, q0 = 0; k < 25; k += 1) {
    if (k >= 5 && k < 15) q0 += 1.9 * 0.01;
    lyingStateSamples.push({ t: k * 0.01, q: [q0, 0], qd: [0, 0], qdd: [0, 0], qddd: [0, 0] });
  }
  const lyingState = runSimBeforeReal(arm, { samples: lyingStateSamples }, env);
  const lyingStateHits = lyingState.violations.filter((v) => v.kind === 'MOTION_STATE_INCONSISTENT');
  const impliedTau = inverseDynamics(arm, [0, 0], [0, 0], [190, 0]);
  check('SBR-13 q moving while every sample claims qd = qdd = qddd = 0 FAILS: MOTION_STATE_INCONSISTENT on joint 0 for exactly the 10 intervals in which q moved; verifySimReceipt passed:false',
    !lyingState.passed && lyingStateHits.every((v) => v.joint === 0) && lyingStateHits.map((v) => v.sampleIndex).join(',') === [5, 6, 7, 8, 9, 10, 11, 12, 13, 14].join(',')
      && verifySimReceipt(lyingState).passed === false && impliedTau[0] > arm.joints[0].tauMax!,
    `violations=${lyingState.violationCount} byKind=${JSON.stringify(lyingState.violationsByKind)} (implied τ0 at 190 rad/s² = ${impliedTau[0].toFixed(1)} N·m vs tauMax ${arm.joints[0].tauMax})`);
  // Honest velocities, lying accelerations: the clean S-curve with every qdd/qddd claimed 0. Nothing but the
  // qd ↔ qdd bound can see it (|Δqdd| = 0, |qdd| = 0 ≤ aMax), and RNEA would otherwise run at qdd = 0.
  const zeroAccelClaim = { samples: clean.samples.map((sample) => ({ ...sample, qdd: sample.qdd.map(() => 0), qddd: sample.q.map(() => 0) })) };
  const zeroAccel = runSimBeforeReal(arm, zeroAccelClaim, env);
  check('SBR-14 genuine q/qd with every qdd claimed 0 FAILS on the jerk-limited chain (qd ↔ qdd MOTION_STATE_INCONSISTENT); torques are never computed on an acceleration q does not imply',
    !zeroAccel.passed && Object.keys(zeroAccel.violationsByKind).length === 1 && (zeroAccel.violationsByKind.MOTION_STATE_INCONSISTENT ?? 0) > 0
      && zeroAccel.violations.some((v) => v.kind === 'MOTION_STATE_INCONSISTENT' && /claimed qdd integrates/.test(v.detail)),
    JSON.stringify(zeroAccel.violationsByKind));
  // The bound is the SHARP trapezoid-rule error (L·dt²/4), not a false-positive generator: genuine profiles at
  // coarse and fine sampling pass untouched.
  const consistencyRuns = [0.002, 0.05].map((dtCase) => ({
    dt: dtCase,
    scurve: runSimBeforeReal(arm, timeParameterizePath(cleanPlan.path, jerkLimits, { dt: dtCase, profile: 'scurve' }), env),
    trapezoid: runSimBeforeReal(noJerkArm, timeParameterizePath(cleanPlan.path, limits, { dt: dtCase }), env),
  }));
  check('SBR-15 genuine S-curve (jMax chain) and trapezoid (no-jMax chain) trajectories at dt = 0.002 and 0.05 raise NO MOTION_STATE_INCONSISTENT and pass',
    consistencyRuns.every((run) => run.scurve.passed && run.trapezoid.passed && !run.scurve.violationsByKind.MOTION_STATE_INCONSISTENT && !run.trapezoid.violationsByKind.MOTION_STATE_INCONSISTENT),
    consistencyRuns.map((run) => `dt=${run.dt}: scurve ${run.scurve.passed}/${run.scurve.samplesChecked} trap ${run.trapezoid.passed}/${run.trapezoid.samplesChecked}`).join('; '));

  // ── License gate backs license_scope_verified ──────────────────────────────────
  const manifoldDirect = evaluateLicenseScope(['manifold-3d'], { transitive: false });
  check('LIC-01 manifold-3d is read from its installed package.json as Apache-2.0 → ALLOWED, but a DIRECT-ONLY audit can never verify the scope',
    manifoldDirect.dependencies[0].declared === 'Apache-2.0' && manifoldDirect.dependencies[0].status === 'ALLOWED'
      && manifoldDirect.license_scope_verified === false && manifoldDirect.blockers.includes('LICENSE_TRANSITIVE_NOT_AUDITED')
      && verifyLicenseScopeReport(manifoldDirect).reason === 'LICENSE_TRANSITIVE_NOT_AUDITED',
    JSON.stringify(manifoldDirect.dependencies[0]));
  const fakeRoot = mkdtempSync(join(tmpdir(), 'solomon-license-gate-'));
  mkdirSync(join(fakeRoot, 'node_modules', 'copyleft-lib'), { recursive: true });
  writeFileSync(join(fakeRoot, 'node_modules', 'copyleft-lib', 'package.json'), JSON.stringify({ name: 'copyleft-lib', version: '1.0.0', license: 'GPL-3.0-only' }));
  mkdirSync(join(fakeRoot, 'node_modules', 'dual-lib'), { recursive: true });
  writeFileSync(join(fakeRoot, 'node_modules', 'dual-lib', 'package.json'), JSON.stringify({ name: 'dual-lib', version: '2.0.0', license: '(MIT OR GPL-3.0)' }));
  const mixed = evaluateLicenseScope(['copyleft-lib', 'dual-lib', 'not-installed-lib'], { searchRoots: [fakeRoot] });
  const byName = Object.fromEntries(mixed.dependencies.map((d) => [d.name, d.status]));
  check('LIC-02 GPL → DENIED, (MIT OR GPL) → ALLOWED, absent package → NOT_FOUND; scope NOT verified',
    byName['copyleft-lib'] === 'DENIED' && byName['dual-lib'] === 'ALLOWED' && byName['not-installed-lib'] === 'NOT_FOUND' && mixed.license_scope_verified === false,
    JSON.stringify(byName));
  check('LIC-03 SPDX AND requires every term', spdxExpressionAllowed('MIT AND GPL-3.0') === false && spdxExpressionAllowed('Apache-2.0 AND BSD-3-Clause') === true);
  const licenseBlocked = evaluateFabricationAdapterGovernance(trusted, { mode: 'REAL_MACHINE', operatorConfirmed: true, simReceipt: goodReceipt, licenseScope: mixed });
  check('LIC-04 an unverified license scope blocks real mode (LICENSE_SCOPE_UNVERIFIED)',
    licenseBlocked.status === 'EXECUTION_BLOCKED' && licenseBlocked.blockers.includes('LICENSE_SCOPE_UNVERIFIED'));
  const noLicense = evaluateFabricationAdapterGovernance(trusted, { mode: 'REAL_MACHINE', operatorConfirmed: true, simReceipt: goodReceipt });
  check('LIC-05 the license report is REQUIRED for real mode (was optional): omitting it blocks with LICENSE_SCOPE_MISSING',
    noLicense.status === 'EXECUTION_BLOCKED' && noLicense.blockers.includes('LICENSE_SCOPE_MISSING') && noLicense.blockers.length === 1, noLicense.blockers.join(','));

  // Transitive walk over a hermetic tree: fab-tool → mid-lib → deep-lgpl (LGPL), plus optional/peer/missing edges,
  // a nested node_modules that SHADOWS a hoisted copy (Node resolution), and a dependency cycle.
  const treeRoot = mkdtempSync(join(tmpdir(), 'solomon-license-tree-'));
  pkg(treeRoot, 'fab-tool', { license: 'MIT', dependencies: { 'mid-lib': '^1', 'shadowed-lib': '^2' }, optionalDependencies: { 'absent-optional': '^1' }, peerDependencies: { 'absent-peer': '^1' } });
  pkg(treeRoot, 'mid-lib', { license: 'ISC', dependencies: { 'deep-lgpl': '^1', 'cycle-a': '^1' } });
  pkg(treeRoot, 'deep-lgpl', { license: 'LGPL-3.0-or-later' });
  pkg(treeRoot, 'cycle-a', { license: 'MIT', dependencies: { 'cycle-b': '^1' } });
  pkg(treeRoot, 'cycle-b', { license: 'MIT', dependencies: { 'cycle-a': '^1' } });
  pkg(treeRoot, 'shadowed-lib', { license: 'GPL-3.0-only' }); // hoisted v1 — NOT what fab-tool resolves
  pkg(join(treeRoot, 'node_modules', 'fab-tool'), 'shadowed-lib', { license: 'BSD-3-Clause', version: '2.0.0' });
  const tree = evaluateLicenseScope(['fab-tool'], { searchRoots: [treeRoot] });
  const entry = (name: string) => tree.transitive.find((t) => t.name === name);
  check('LIC-06 the transitive walk finds an LGPL package two levels down and names its chain; the direct package alone was MIT',
    tree.dependencies[0].status === 'ALLOWED' && entry('deep-lgpl')?.status === 'DENIED' && tree.license_scope_verified === false
      && tree.blockers.some((b) => b.startsWith('LICENSE_DENIED:fab-tool>mid-lib>deep-lgpl')), tree.blockers.join(' | '));
  check('LIC-07 Node resolution: fab-tool\'s nested shadowed-lib (BSD) is the one audited, not the hoisted GPL copy; the cycle terminates',
    entry('shadowed-lib')?.declared === 'BSD-3-Clause' && entry('shadowed-lib')?.status === 'ALLOWED' && entry('cycle-a')?.status === 'ALLOWED' && entry('cycle-b')?.status === 'ALLOWED'
      && tree.transitive.filter((t) => t.name === 'cycle-a').length === 1,
    JSON.stringify(tree.transitive.map((t) => `${t.via.join('>')}:${t.status}`)));
  check('LIC-08 an absent OPTIONAL or PEER dependency is reported but does not block (it is not shipped)',
    entry('absent-optional')?.status === 'NOT_FOUND' && entry('absent-optional')?.blocking === false && entry('absent-peer')?.blocking === false
      && !tree.blockers.some((b) => /absent-/.test(b)));
  pkg(treeRoot, 'needs-missing', { license: 'MIT', dependencies: { 'never-installed': '^1' } });
  const missingRequired = evaluateLicenseScope(['needs-missing'], { searchRoots: [treeRoot] });
  check('LIC-09 a REQUIRED dependency that is not installed blocks (NOT_FOUND is never assumed permissive)',
    missingRequired.license_scope_verified === false && missingRequired.blockers.some((b) => b.startsWith('LICENSE_NOT_FOUND:needs-missing>never-installed')), missingRequired.blockers.join(','));
  const forgedLicense = { ...tree, license_scope_verified: true, blockers: [] };
  const forgedLicenseDecision = evaluateFabricationAdapterGovernance(trusted, { mode: 'REAL_MACHINE', operatorConfirmed: true, simReceipt: goodReceipt, licenseScope: forgedLicense });
  check('LIC-10 an edited "verified" license report is refused (hash re-derived → LICENSE_SCOPE_INVALID)',
    verifyLicenseScopeReport(forgedLicense).reason === 'LICENSE_REPORT_HASH_MISMATCH' && forgedLicenseDecision.blockers.includes('LICENSE_SCOPE_INVALID'), forgedLicenseDecision.blockers.join(','));
  const directOnlyDecision = evaluateFabricationAdapterGovernance(trusted, { mode: 'REAL_MACHINE', operatorConfirmed: true, simReceipt: goodReceipt, licenseScope: evaluateLicenseScope(['fab-kernel'], { searchRoots: [permissiveRoot], transitive: false }) });
  check('LIC-11 a direct-only (non-transitive) report cannot satisfy real mode (LICENSE_TRANSITIVE_NOT_AUDITED)', directOnlyDecision.blockers.includes('LICENSE_TRANSITIVE_NOT_AUDITED'), directOnlyDecision.blockers.join(','));
  // The REAL toolchain tree on this host: the walk must genuinely read manifold-3d's installed manifest.
  const realToolchain = evaluateFabricationToolchainLicenseScope();
  const manifoldManifest = JSON.parse(readFileSync(realToolchain.dependencies[0].packageJsonPath!, 'utf8')) as { dependencies?: Record<string, string> };
  const declaredDirect = Object.keys(manifoldManifest.dependencies ?? {});
  const walkedDirect = realToolchain.transitive.filter((t) => t.via.length === 2).map((t) => t.name);
  const honestVerdict = realToolchain.license_scope_verified === (realToolchain.transitive.every((t) => !t.blocking || t.status === 'ALLOWED') && realToolchain.dependencies.every((d) => d.status === 'ALLOWED'));
  check('LIC-12 the REAL fabrication toolchain audit walks every dependency manifold-3d declares (and below), and its verdict matches its entries',
    declaredDirect.length > 0 && declaredDirect.every((name) => walkedDirect.includes(name)) && realToolchain.transitiveAudited && honestVerdict,
    `packages=${realToolchain.transitive.length + 1} verified=${realToolchain.license_scope_verified} blockers=${realToolchain.blockers.slice(0, 3).join(' | ') || 'none'}`);

  // ── Dynamics: recursive Newton–Euler vs closed forms ───────────────────────────
  // A 2-link arm moving in a VERTICAL plane: DH joints about z, gravity along −y (in the plane).
  const l1 = 1.0, l2 = 0.8, m1 = 2.0, m2 = 1.5, r = 0.03;
  const lc1 = l1 / 2, lc2 = l2 / 2;
  const rodIzz = (m: number, l: number) => (m * (3 * r * r + l * l)) / 12;
  const I1 = rodIzz(m1, l1), I2 = rodIzz(m2, l2);
  const rod = (m: number, l: number) => ({ mass: m, com: [-l / 2, 0, 0] as [number, number, number], inertia: [0.5 * m * r * r, 0, 0, 0, rodIzz(m, l), 0, 0, 0, rodIzz(m, l)] });
  const vertical = {
    name: 'vertical-2r', units: 'm' as const,
    joints: [
      { name: 'shoulder', type: 'revolute' as const, a: l1, alpha: 0, d: 0, theta: 0, min: -Math.PI, max: Math.PI, vMax: 3, aMax: 6, jMax: 60, linkRadius: r, tauMax: 60, ...rod(m1, l1) },
      { name: 'elbow', type: 'revolute' as const, a: l2, alpha: 0, d: 0, theta: 0, min: -Math.PI, max: Math.PI, vMax: 3, aMax: 6, jMax: 60, linkRadius: r, tauMax: 20, ...rod(m2, l2) },
    ],
  };
  const g = 9.81;
  const gravityY: [number, number, number] = [0, -g, 0];
  const closedGravity = (q: number[]) => [
    (m1 * lc1 + m2 * l1) * g * Math.cos(q[0]) + m2 * lc2 * g * Math.cos(q[0] + q[1]),
    m2 * lc2 * g * Math.cos(q[0] + q[1]),
  ];
  const closedFull = (q: number[], qd: number[], qdd: number[]) => {
    const c2 = Math.cos(q[1]);
    const h = m2 * l1 * lc2 * Math.sin(q[1]);
    const M11 = m1 * lc1 * lc1 + m2 * (l1 * l1 + lc2 * lc2 + 2 * l1 * lc2 * c2) + I1 + I2;
    const M12 = m2 * (lc2 * lc2 + l1 * lc2 * c2) + I2;
    const M22 = m2 * lc2 * lc2 + I2;
    const G = closedGravity(q);
    return [
      M11 * qdd[0] + M12 * qdd[1] - h * qd[1] * qd[1] - 2 * h * qd[0] * qd[1] + G[0],
      M12 * qdd[0] + M22 * qdd[1] + h * qd[0] * qd[0] + G[1],
    ];
  };
  const rng = createSeededRng(2026);
  let gravityErr = 0;
  let fullErr = 0;
  for (let k = 0; k < 200; k += 1) {
    const q = [(rng() * 2 - 1) * Math.PI, (rng() * 2 - 1) * Math.PI];
    const qd = [(rng() * 2 - 1) * 3, (rng() * 2 - 1) * 3];
    const qdd = [(rng() * 2 - 1) * 6, (rng() * 2 - 1) * 6];
    const tg = gravityTorques(vertical, q, { gravity: gravityY });
    const cg = closedGravity(q);
    gravityErr = Math.max(gravityErr, Math.abs(tg[0] - cg[0]), Math.abs(tg[1] - cg[1]));
    const tf = inverseDynamics(vertical, q, qd, qdd, { gravity: gravityY });
    const cf = closedFull(q, qd, qdd);
    fullErr = Math.max(fullErr, Math.abs(tf[0] - cf[0]), Math.abs(tf[1] - cf[1]));
  }
  check('DYN-01 RNEA gravity torques equal the 2-link closed form τ1=(m1·lc1+m2·l1)g·cos q1 + m2·lc2·g·cos(q1+q2), τ2=m2·lc2·g·cos(q1+q2) at 200 seeded configurations',
    gravityErr < 1e-9, `maxError=${gravityErr.toExponential(2)} N·m`);
  check('DYN-02 full RNEA torques equal the closed form M(q)q̈ + C(q,q̇)q̇ + G(q) (inertia, Coriolis, centrifugal) at 200 seeded states',
    fullErr < 1e-9, `maxError=${fullErr.toExponential(2)} N·m`);
  const { sixDofArmChain } = await import('../../server/src/runtime/fabrication/kinematics.js');
  const ur = sixDofArmChain();
  let spd = true;
  let symmetryErr = 0;
  for (let k = 0; k < 20; k += 1) {
    const q = ur.joints.map(() => (rng() * 2 - 1) * Math.PI);
    const M = massMatrix(ur, q);
    for (let i = 0; i < 6; i += 1) for (let j = 0; j < 6; j += 1) symmetryErr = Math.max(symmetryErr, Math.abs(M[i][j] - M[j][i]));
    // Cholesky succeeds ⇔ symmetric positive definite.
    const L = M.map((row) => row.map(() => 0));
    for (let i = 0; i < 6 && spd; i += 1) {
      for (let j = 0; j <= i; j += 1) {
        let sum = M[i][j];
        for (let k2 = 0; k2 < j; k2 += 1) sum -= L[i][k2] * L[j][k2];
        if (i === j) { if (sum <= 0) { spd = false; break; } L[i][i] = Math.sqrt(sum); } else L[i][j] = sum / L[j][j];
      }
    }
  }
  check('DYN-03 the 6-DOF (UR5-class) mass matrix from RNEA is symmetric positive-definite at 20 seeded configurations', spd && symmetryErr < 1e-9, `symmetryErr=${symmetryErr.toExponential(2)}`);

  // Torque limits in the sim: holding the vertical arm out horizontally needs τ2 = m2·lc2·g ≈ 5.9 N·m.
  // A static hold: at rest, so velocity, acceleration AND jerk are all zero (vertical-2r declares jMax).
  const holdOut = { samples: [{ t: 0, q: [0, 0], qd: [0, 0], qdd: [0, 0], qddd: [0, 0] }, { t: 0.1, q: [0, 0], qd: [0, 0], qdd: [0, 0], qddd: [0, 0] }] };
  const wideEnv = { envelope: { min: [-3, -3, -1] as [number, number, number], max: [3, 3, 1] as [number, number, number] }, gravity: gravityY };
  const holds = runSimBeforeReal(vertical, holdOut, wideEnv);
  const weakElbow = { ...vertical, joints: [vertical.joints[0], { ...vertical.joints[1], tauMax: 5 }] };
  const sags = runSimBeforeReal(weakElbow, holdOut, wideEnv);
  const torqueViolation = sags.violations.find((v) => v.kind === 'TORQUE_LIMIT');
  check('DYN-04 the sim checks joint torques: a 5 N·m elbow cannot hold the arm out (needs m2·lc2·g ≈ 5.886 N·m) → TORQUE_LIMIT; the 20 N·m elbow passes',
    holds.passed && holds.dynamicsModelled && holds.checks.includes('joint_torque_limits_rnea') && Math.abs((holds.peakTorque?.[1] ?? 0) - m2 * lc2 * g) < 1e-9
      && !sags.passed && torqueViolation?.joint === 1 && Math.abs(Math.abs(torqueViolation?.value ?? 0) - m2 * lc2 * g) < 1e-9,
    `peakτ=${holds.peakTorque?.map((v) => v.toFixed(3))} violation=${torqueViolation?.detail}`);
  const payloadArm = { ...vertical, payload: { mass: 3 } };
  const payloadHold = runSimBeforeReal(payloadArm, holdOut, wideEnv);
  const expectedElbowWithPayload = (m2 * lc2 + 3 * l2) * g;
  check('DYN-05 a 3 kg payload at the tool raises the elbow hold torque to (m2·lc2 + 3·l2)·g ≈ 29.4 N·m > 20 → TORQUE_LIMIT',
    !payloadHold.passed && Math.abs((payloadHold.peakTorque?.[1] ?? 0) - expectedElbowWithPayload) < 1e-9 && payloadHold.violations.some((v) => v.kind === 'TORQUE_LIMIT' && v.joint === 1),
    `peakτ2=${payloadHold.peakTorque?.[1]?.toFixed(4)} expected=${expectedElbowWithPayload.toFixed(4)}`);
  const kinematicOnly = { ...vertical, joints: vertical.joints.map(({ mass: _m, com: _c, inertia: _i, ...rest }) => rest) };
  const kinReceipt = runSimBeforeReal(kinematicOnly, holdOut, wideEnv);
  const kinDecision = evaluateFabricationAdapterGovernance(trusted, { mode: 'REAL_MACHINE', operatorConfirmed: true, simReceipt: kinReceipt, licenseScope: verifiedLicense });
  check('DYN-06 a chain with no link inertials is honestly dynamicsModelled:false (no torque check claimed) and real mode refuses it (SIM_DYNAMICS_NOT_MODELLED)',
    kinReceipt.passed && kinReceipt.dynamicsModelled === false && kinReceipt.peakTorque === null && !kinReceipt.checks.includes('joint_torque_limits_rnea')
      && /NO torque/.test(kinReceipt.disclosure) && kinDecision.blockers.includes('SIM_DYNAMICS_NOT_MODELLED'),
    kinDecision.blockers.join(','));
  const noState = runSimBeforeReal(vertical, { samples: [{ t: 0, q: [0, 0] }] }, wideEnv);
  const noStateKinds = new Set(noState.violations.map((v) => v.kind));
  check('DYN-07 samples with no qd/qdd/qddd cannot pass (DYNAMICS_STATE_MISSING, MOTION_STATE_MISSING, JERK_STATE_MISSING) and claim no velocity/acceleration/jerk check',
    !noState.passed && ['DYNAMICS_STATE_MISSING', 'MOTION_STATE_MISSING', 'JERK_STATE_MISSING'].every((k) => noStateKinds.has(k as never))
      && !['velocity_limits', 'acceleration_limits', 'jerk_limits'].some((c) => noState.checks.includes(c)),
    [...noStateKinds].join(','));

  // ── Self-collision between non-adjacent link capsules ──────────────────────────
  const threeLink = {
    name: 'planar-3r', units: 'm' as const,
    joints: [0, 1, 2].map((i) => ({ name: `j${i + 1}`, type: 'revolute' as const, a: 1, alpha: 0, d: 0, theta: 0, min: -Math.PI, max: Math.PI, vMax: 2, aMax: 4, linkRadius: 0.05 })),
  };
  const selfEnv = { envelope: { min: [-4, -4, -1] as [number, number, number], max: [4, 4, 1] as [number, number, number] } };
  const folded = runSimBeforeReal(threeLink, { samples: [{ t: 0, q: [0, 3.0, 3.0], qd: [0, 0, 0], qdd: [0, 0, 0] }] }, selfEnv);
  const straight = runSimBeforeReal(threeLink, { samples: [{ t: 0, q: [0, 0.5, 0.5], qd: [0, 0, 0], qdd: [0, 0, 0] }] }, selfEnv);
  const selfHit = folded.violations.find((v) => v.kind === 'SELF_COLLISION');
  check('SC-01 folding link 3 back across link 1 is a SELF_COLLISION (non-adjacent capsules 1↔3); an open pose passes with 1 pair checked',
    !folded.passed && selfHit?.link === 1 && selfHit?.otherLink === 3 && straight.passed && straight.selfCollisionPairs === 1, selfHit?.detail ?? 'none');
  const { selfCollisionPairs } = await import('../../server/src/runtime/fabrication/sim-before-real.js');
  check('SC-02 the planner validity check (isConfigurationClear) rejects the self-colliding pose, so RRT-Connect cannot route through it',
    !isConfigurationClear(threeLink, [0, 3.0, 3.0], selfEnv) && isConfigurationClear(threeLink, [0, 0.5, 0.5], selfEnv));
  const sphericalWrist = { ...threeLink, joints: [threeLink.joints[0], { ...threeLink.joints[1], a: 0 }, threeLink.joints[2]] };
  const allowedPair = { ...threeLink, allowedCollisionPairs: [[1, 3]] as Array<[number, number]> };
  check('SC-03 links joined only through a zero-length link share a point by construction and are exempt; allowedCollisionPairs is honoured',
    selfCollisionPairs(sphericalWrist).length === 0 && selfCollisionPairs(allowedPair).length === 0 && selfCollisionPairs(threeLink).length === 1);
  const urClean = runSimBeforeReal(ur, { samples: [{ t: 0, q: [0, -1.2, 1.2, -1.57, -1.57, 0], qd: [0, 0, 0, 0, 0, 0], qdd: [0, 0, 0, 0, 0, 0], qddd: [0, 0, 0, 0, 0, 0] }] },
    { envelope: { min: [-1.3, -1.3, -1.3], max: [1.3, 1.3, 1.3] } });
  check('SC-04 the 6-DOF arm in a working pose passes self-collision with every non-adjacent pair checked, and holds itself up within the UR5 torque limits',
    urClean.passed && urClean.selfCollisionPairs === 10 && urClean.dynamicsModelled && (urClean.peakTorqueUtilization ?? 1) < 1,
    `pairs=${urClean.selfCollisionPairs} utilization=${urClean.peakTorqueUtilization?.toFixed(3)} peakτ=${urClean.peakTorque?.map((v) => v.toFixed(2))}`);

  // ── A receipt is evidence for ONE machine (review round 2) ──────────────────────
  // Before: any passing robot receipt satisfied the REAL_MACHINE sim gate of ANY adapter — a CNC or a printer
  // reached EXECUTION_HELD_NO_BINDING on a 1-sample planar-2r receipt at rest. Now a mill/printer is judged by
  // its OWN verified job program, and a robot receipt must match the robot's declared chain (and trajectory).
  const cncTrusted = {
    adapterId: 'sbr-cnc', kind: 'CNC' as const, label: 'Trusted CNC', capabilities: ['mill'], simulationOnly: false,
    machineEndpoint: 'cnc.cell.internal', safetyProofId: 'safety-case-cnc', trustLevel: 'SAFETY_VERIFIED' as const,
  };
  const restReceipt = runSimBeforeReal(arm, { samples: [{ t: 0, q: [0, 0], qd: [0, 0], qdd: [0, 0], qddd: [0, 0] }] }, env);
  const cncWithRobotReceipt = dispatchFabricationAdapterAction(cncTrusted, { mode: 'REAL_MACHINE', operatorConfirmed: true, simReceipt: restReceipt, licenseScope: verifiedLicense });
  check('BIND-01 (reviewer probe) a passing 1-sample planar-2r ROBOT receipt on a trusted CNC is EXECUTION_BLOCKED (SIM_RECEIPT_WRONG_ADAPTER_KIND + MACHINE_PROGRAM_MISSING), not held-as-ready',
    restReceipt.passed && cncWithRobotReceipt.status === 'EXECUTION_BLOCKED' && cncWithRobotReceipt.actuated === false
      && cncWithRobotReceipt.blockers.join(',') === 'SIM_RECEIPT_WRONG_ADAPTER_KIND,MACHINE_PROGRAM_MISSING',
    `${cncWithRobotReceipt.status} blockers=${cncWithRobotReceipt.blockers.join(',')}`);
  const pocketJob = {
    type: 'cnc-pocket' as const, jobName: 'sbr-pocket', stock: { min: [0, 0] as [number, number], max: [40, 30] as [number, number] },
    spec: { boundary: [[0, 0], [40, 0], [40, 30], [0, 30]] as Array<[number, number]>, operation: 'pocket' as const, strategy: 'zigzag' as const, toolDiameter: 6, stepover: 0.4, depth: 5, stepDown: 1.5, safeZ: 5, stockTopZ: 0, feedXY: 800, feedZ: 200 },
  };
  const cncHeld = dispatchFabricationAdapterAction(cncTrusted, { mode: 'REAL_MACHINE', operatorConfirmed: true, licenseScope: verifiedLicense, job: pocketJob });
  const cncDryRun = dispatchFabricationAdapterAction(cncTrusted, { mode: 'SIMULATION', operatorConfirmed: false, job: pocketJob });
  check('BIND-02 a CNC\'s REAL_MACHINE dry run is ITS OWN program: a verifiable pocket job (no robot receipt) reaches HELD, never actuated, and governance.machineProgram is the hash of exactly the program the SIMULATION dry run emits',
    cncHeld.status === 'EXECUTION_HELD_NO_BINDING' && cncHeld.actuated === false && cncHeld.sentToMachine === false
      && cncHeld.governance.machineProgram?.verified === true && cncHeld.governance.machineProgram.commandPlanSha256 === cncDryRun.simulation?.commandPlanSha256
      && cncDryRun.simulation?.gcodeVerification?.wallChecked === true,
    `${cncHeld.status} program=${cncHeld.governance.machineProgram?.commandPlanSha256?.slice(0, 16)} dryRun=${cncDryRun.simulation?.commandPlanSha256?.slice(0, 16)}`);
  const cncBadProgram = dispatchFabricationAdapterAction(cncTrusted, { mode: 'REAL_MACHINE', operatorConfirmed: true, licenseScope: verifiedLicense, job: { ...pocketJob, arcTolerance: 30 } });
  const cncRobotJob = dispatchFabricationAdapterAction(cncTrusted, { mode: 'REAL_MACHINE', operatorConfirmed: true, licenseScope: verifiedLicense, job: { type: 'robot-trajectory', samples: clean.samples } });
  check('BIND-03 an unverifiable CNC program (arc tolerance 30 mm) is MACHINE_PROGRAM_UNVERIFIED with the emitter\'s reason; a robot trajectory job on a CNC is JOB_KIND_MISMATCH',
    cncBadProgram.status === 'EXECUTION_BLOCKED' && cncBadProgram.blockers.join(',') === 'MACHINE_PROGRAM_UNVERIFIED' && /ARC_TOLERANCE_EXCEEDS_LIMIT/.test(cncBadProgram.governance.machineProgram?.reason ?? '')
      && cncRobotJob.status === 'EXECUTION_BLOCKED' && cncRobotJob.blockers.join(',') === 'JOB_KIND_MISMATCH',
    `bad=${cncBadProgram.blockers.join(',')}:${cncBadProgram.governance.machineProgram?.reason?.slice(0, 60)} robotJob=${cncRobotJob.blockers.join(',')}`);
  const chainUndeclared = evaluateFabricationAdapterGovernance({ ...trusted, robotChainSha256: null }, { mode: 'REAL_MACHINE', operatorConfirmed: true, simReceipt: goodReceipt, licenseScope: verifiedLicense });
  const otherArm = evaluateFabricationAdapterGovernance({ ...trusted, robotChainSha256: canonicalSha256(ur) }, { mode: 'REAL_MACHINE', operatorConfirmed: true, simReceipt: goodReceipt, licenseScope: verifiedLicense });
  check('BIND-04 a robot adapter must declare its chain (ROBOT_CHAIN_UNDECLARED), and a planar-2r receipt on an adapter that IS the 6-DOF arm is refused (SIM_RECEIPT_CHAIN_MISMATCH)',
    chainUndeclared.blockers.join(',') === 'ROBOT_CHAIN_UNDECLARED' && otherArm.blockers.join(',') === 'SIM_RECEIPT_CHAIN_MISMATCH',
    `undeclared=${chainUndeclared.blockers.join(',')} otherArm=${otherArm.blockers.join(',')}`);
  const sameTrajectory = dispatchFabricationAdapterAction(trusted, { mode: 'REAL_MACHINE', operatorConfirmed: true, simReceipt: goodReceipt, licenseScope: verifiedLicense, job: { type: 'robot-trajectory', samples: clean.samples } });
  const otherTrajectory = evaluateFabricationAdapterGovernance(trusted, { mode: 'REAL_MACHINE', operatorConfirmed: true, simReceipt: goodReceipt, licenseScope: verifiedLicense, job: { type: 'robot-trajectory', samples: [{ t: 0, q: [0, 0], qd: [0, 0], qdd: [0, 0], qddd: [0, 0] }] } });
  check('BIND-05 a robot trajectory job must be EXACTLY the trajectory the receipt simulated: the receipt\'s own S-curve → HELD (never actuated); any other trajectory → SIM_RECEIPT_TRAJECTORY_MISMATCH',
    sameTrajectory.status === 'EXECUTION_HELD_NO_BINDING' && sameTrajectory.actuated === false && otherTrajectory.blockers.join(',') === 'SIM_RECEIPT_TRAJECTORY_MISMATCH',
    `same=${sameTrajectory.status} other=${otherTrajectory.blockers.join(',')}`);

  // ── Native TS robotics lane ─────────────────────────────────────────────────────
  const native = runFabricationRoboticsNative({
    tenantId: 'sbr-tenant', artifactId: 'native-arm', chain: 'six-dof-arm',
    start: [0, -1.2, 1.2, -1.57, -1.57, 0], goal: { position: [0.35, 0.3, 0.25] },
    environment: { envelope: { min: [-1.3, -1.3, -1.3], max: [1.3, 1.3, 1.3] }, obstacles: [{ kind: 'aabb', id: 'table', min: [-1.3, -1.3, -1.3], max: [1.3, 1.3, -0.35] }] },
    seed: 5,
  });
  check('NAT-01 native lane PLANS a 6-DOF move: IK converged, path solved, sim passed (jerk-limited S-curve by DEFAULT for this jMax-declaring chain, jerk checked), URDF emitted',
    native.produced && native.state === 'PLANNED' && native.ik?.converged === true && native.plan?.solved === true && native.sim?.passed === true && (native.urdf?.movableJointCount ?? 0) === 6
      && native.trajectory?.profile === 'synchronized-scurve-jerk-limited-stop-at-waypoints' && native.sim?.checks.includes('jerk_limits') === true,
    `${native.state} ${native.reason ?? ''} profile=${native.trajectory?.profile}`);
  const cmd = native.governance?.simulation;
  check('NAT-02 the governed dry-run plan is a REAL hashed joint trajectory (planSource GEOMETRY), not the stub',
    native.governance?.status === 'SIMULATION_READY' && cmd?.planSource === 'GEOMETRY' && /^[0-9a-f]{64}$/.test(cmd?.commandPlanSha256 ?? '')
      && (cmd?.commandPlan.length ?? 0) === (native.trajectory?.samples.length ?? -1) + 1,
    `lines=${cmd?.commandPlan.length}`);
  const artifactsOk = ['robot.urdf', 'trajectory.json', 'sim-before-real.json', 'command-plan.txt'].every((name) => {
    const entry = native.artifacts[name];
    return entry && existsSync(entry.path) && entry.sha256.length === 64;
  });
  check('NAT-03 URDF / trajectory / sim receipt / command plan persisted with sha256', artifactsOk && native.outDir?.startsWith(runtimeRoot) === true, native.outDir ?? 'none');
  const persistedReceipt = JSON.parse(readFileSync(native.artifacts['sim-before-real.json'].path, 'utf8'));
  check('NAT-04 the persisted sim receipt re-verifies from disk', verifySimReceipt(persistedReceipt).passed === true);
  check('NAT-05 native lane invariants: actuated:false, sentToMachine:false, networkUsed:false, license scope verified (no third-party deps)',
    native.actuated === false && native.sentToMachine === false && native.networkUsed === false && native.licenseScope.license_scope_verified === true && native.licenseScope.dependencies.length === 0);
  const unreachable = runFabricationRoboticsNative({ chain: 'six-dof-arm', goal: { position: [3, 0, 0] }, persist: false });
  check('NAT-06 an unreachable Cartesian goal is IK_UNREACHABLE, produced:false — no path, no trajectory, no receipt',
    unreachable.produced === false && unreachable.state === 'IK_UNREACHABLE' && unreachable.plan === null && unreachable.sim === null, unreachable.reason ?? '');
  const again = runFabricationRoboticsNative({
    tenantId: 'sbr-tenant', artifactId: 'native-arm', chain: 'six-dof-arm',
    start: [0, -1.2, 1.2, -1.57, -1.57, 0], goal: { position: [0.35, 0.3, 0.25] },
    environment: { envelope: { min: [-1.3, -1.3, -1.3], max: [1.3, 1.3, 1.3] }, obstacles: [{ kind: 'aabb', id: 'table', min: [-1.3, -1.3, -1.3], max: [1.3, 1.3, -0.35] }] },
    seed: 5, persist: false,
  });
  check('NAT-07 native lane is deterministic (same spec+seed ⇒ same receiptSha256)', again.receiptSha256 === native.receiptSha256, native.receiptSha256.slice(0, 16));
  check('NAT-08 the native 6-DOF receipt is kinodynamic: RNEA torques checked against the UR5 limits and self-collision pairs checked',
    native.sim?.dynamicsModelled === true && native.sim.checks.includes('joint_torque_limits_rnea') && native.sim.selfCollisionPairs === 10 && (native.sim.peakTorqueUtilization ?? 1) < 1,
    `utilization=${native.sim?.peakTorqueUtilization?.toFixed(3)} peakτ=${native.sim?.peakTorque?.map((v) => v.toFixed(1))}`);
  const nativeScurve = runFabricationRoboticsNative({
    tenantId: 'sbr-tenant', artifactId: 'native-arm-scurve', chain: 'six-dof-arm', profile: 'scurve',
    start: [0, -1.2, 1.2, -1.57, -1.57, 0], goal: { position: [0.35, 0.3, 0.25] },
    environment: { envelope: { min: [-1.3, -1.3, -1.3], max: [1.3, 1.3, 1.3] }, obstacles: [{ kind: 'aabb', id: 'table', min: [-1.3, -1.3, -1.3], max: [1.3, 1.3, -0.35] }] },
    seed: 5, persist: false,
  });
  check('NAT-09 the native lane plans with the jerk-limited S-curve on request (profile scurve → jerk limits checked by the sim)',
    nativeScurve.state === 'PLANNED' && nativeScurve.trajectory?.profile === 'synchronized-scurve-jerk-limited-stop-at-waypoints' && nativeScurve.sim?.checks.includes('jerk_limits') === true,
    `${nativeScurve.state} ${nativeScurve.reason ?? ''}`);
  const nativeTrap = runFabricationRoboticsNative({
    tenantId: 'sbr-tenant', artifactId: 'native-arm-trap', chain: 'six-dof-arm', profile: 'trapezoidal',
    start: [0, -1.2, 1.2, -1.57, -1.57, 0], goal: { position: [0.35, 0.3, 0.25] },
    environment: { envelope: { min: [-1.3, -1.3, -1.3], max: [1.3, 1.3, 1.3] }, obstacles: [{ kind: 'aabb', id: 'table', min: [-1.3, -1.3, -1.3], max: [1.3, 1.3, -0.35] }] },
    seed: 5, persist: false,
  });
  const nativeTrapKinds = new Set(nativeTrap.sim?.violations.map((v) => v.kind) ?? []);
  check('NAT-10 an explicit TRAPEZOID on the jMax-declaring 6-DOF arm is an honest SIM_FAILED (JERK_STATE_MISSING + JERK_LIMIT), produced:false, no jerk claim',
    nativeTrap.produced === false && nativeTrap.state === 'SIM_FAILED' && nativeTrap.sim?.passed === false && nativeTrapKinds.has('JERK_STATE_MISSING') && nativeTrapKinds.has('JERK_LIMIT')
      && nativeTrap.sim?.checks.includes('jerk_limits') === false && nativeTrap.urdf === null,
    `${nativeTrap.state} kinds=${[...nativeTrapKinds].join(',')}`);

  // ── HTTP: the routes are live, governed and audited ────────────────────────────
  const express = (await import('../../server/node_modules/express/index.js')).default;
  const [{ initDb }, { createTenant }, { fabricationRouter }] = await Promise.all([
    import('../../server/src/storage/db.js'),
    import('../../server/src/storage/tenants.js'),
    import('../../server/src/routes/fabrication.js'),
  ]);
  initDb();
  createTenant('primary', 'Sim-before-real proof tenant');
  createTenant('other-tenant', 'Second tenant (receipt isolation)');
  const { getLedgerRecordByHash } = await import('../../server/src/storage/ledger.js');
  const { __resetIssuedSimReceiptsForTests } = await import('../../server/src/runtime/fabrication/sim-receipt-registry.js');
  const app = express();
  app.use(express.json({ limit: '10mb' }));
  app.use('/api/fabrication', fabricationRouter);
  const server = await new Promise<import('node:http').Server>((resolveServer) => { const s = app.listen(0, () => resolveServer(s)); });
  const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const post = async (route: string, body: Record<string, unknown>, tenant = 'primary') => {
    const response = await fetch(`${baseUrl}/api/fabrication${route}`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-tenant-id': tenant }, body: JSON.stringify(body) });
    return { status: response.status, body: (await response.json()) as any };
  };
  try {
    const planned = await post('/robotics/plan', { chain: 'planar-2r', start: [0, 0], goal: { q: [Math.PI / 2, 0] }, environment: env, seed: 11, adapterId: 'sbr-robot' });
    check('HTTP-01 POST /robotics/plan → 200 PLANNED around the obstacle (S-curve by default for planar-2r, jerk checked), audited, never actuated',
      planned.status === 200 && planned.body?.data?.state === 'PLANNED' && planned.body?.data?.sim?.passed === true
        && planned.body?.data?.trajectory?.profile === 'synchronized-scurve-jerk-limited-stop-at-waypoints' && planned.body?.data?.sim?.checks?.includes('jerk_limits') === true
        && typeof planned.body?.data?.auditHash === 'string' && planned.body?.data?.actuated === false && planned.body?.data?.sentToMachine === false,
      `status=${planned.status} state=${planned.body?.data?.state} profile=${planned.body?.data?.trajectory?.profile}`);
    const unreachableHttp = await post('/robotics/plan', { chain: 'planar-2r', goal: { position: [5, 0, 0] } });
    check('HTTP-02 an unreachable goal over HTTP → 409 IK_UNREACHABLE (honest, not a fake plan)',
      unreachableHttp.status === 409 && unreachableHttp.body?.data?.state === 'IK_UNREACHABLE' && unreachableHttp.body?.ok === false,
      `status=${unreachableHttp.status}`);
    const plannedChainSha256: string = planned.body?.data?.chain?.chainSha256;
    const trustedBody = { adapterId: 'sbr-robot', kind: 'ROBOTIC_SYSTEM', capabilities: ['move'], simulationOnly: false, machineEndpoint: 'robot.cell.internal', safetyProofId: 'safety-case-1', trustLevel: 'SAFETY_VERIFIED', robotChainSha256: plannedChainSha256 };
    const realNoReceipt = await post('/adapter/dispatch', { mode: 'REAL_MACHINE', operatorConfirmed: true, hardwareState: 'READY', adapter: trustedBody });
    check('HTTP-03 adapter/dispatch REAL_MACHINE without a receipt → 403 EXECUTION_BLOCKED (SIM_BEFORE_REAL_MISSING)',
      realNoReceipt.status === 403 && realNoReceipt.body?.data?.dispatch?.status === 'EXECUTION_BLOCKED'
        && realNoReceipt.body?.data?.dispatch?.blockers?.includes('SIM_BEFORE_REAL_MISSING'), `status=${realNoReceipt.status}`);
    // The route computes the license report SERVER-SIDE. With a verified (hermetic) toolchain tree the
    // receipt from /robotics/plan reaches HELD — never actuated.
    __setFabricationLicenseScopeProviderForTests(() => verifiedLicense);
    const realWithReceipt = await post('/adapter/dispatch', { mode: 'REAL_MACHINE', operatorConfirmed: true, hardwareState: 'READY', adapter: trustedBody, simReceipt: planned.body?.data?.sim });
    check('HTTP-04 with the receipt from /robotics/plan (JSON round-trip) and a verified server-side license report → EXECUTION_HELD_NO_BINDING, actuated:false',
      realWithReceipt.body?.data?.dispatch?.status === 'EXECUTION_HELD_NO_BINDING' && realWithReceipt.body?.data?.dispatch?.actuated === false
        && realWithReceipt.body?.data?.licenseScope?.reportSha256 === verifiedLicense.reportSha256,
      `status=${realWithReceipt.status} dispatch=${realWithReceipt.body?.data?.dispatch?.status}`);
    // With the REAL toolchain tree, the route judges by whatever this host actually has installed —
    // and a client-supplied "verified" report in the body is ignored.
    __setFabricationLicenseScopeProviderForTests(null);
    const realTree = evaluateFabricationToolchainLicenseScope();
    const realLicense = await post('/adapter/dispatch', { mode: 'REAL_MACHINE', operatorConfirmed: true, hardwareState: 'READY', adapter: trustedBody, simReceipt: planned.body?.data?.sim, licenseScope: verifiedLicense });
    const realDispatch = realLicense.body?.data?.dispatch;
    const consistent = realTree.license_scope_verified
      ? realDispatch?.status === 'EXECUTION_HELD_NO_BINDING'
      : realDispatch?.status === 'EXECUTION_BLOCKED' && realDispatch?.blockers?.includes('LICENSE_SCOPE_UNVERIFIED');
    check('HTTP-05 the route ignores a client-supplied license report and judges the REAL installed toolchain tree (same reportSha256), blocking if anything in it is not allowlisted',
      realLicense.body?.data?.licenseScope?.reportSha256 === realTree.reportSha256 && consistent && realDispatch?.actuated === false,
      `realVerified=${realTree.license_scope_verified} dispatch=${realDispatch?.status} blockers=${(realDispatch?.blockers ?? []).join(',')} tree=${realTree.blockers.slice(0, 2).join(' | ')}`);

    // ── Sim receipts are bound SERVER-SIDE: a body receipt is never trusted ─────
    __setFabricationLicenseScopeProviderForTests(() => verifiedLicense);
    const dispatchReal = (simFields: Record<string, unknown>, tenant = 'primary') => post('/adapter/dispatch', { mode: 'REAL_MACHINE', operatorConfirmed: true, hardwareState: 'READY', adapter: trustedBody, ...simFields }, tenant);
    // (a) A failing, kinematic-only receipt edited to passed/dynamicsModelled/jerk-checked, hash RECOMPUTED:
    //     verifySimReceipt alone accepts it (the hash is not a signature) — the route must not.
    const kinematicArm = { ...arm, joints: arm.joints.map(({ mass: _m, com: _c, inertia: _i, ...rest }) => rest) };
    const { simReceiptSha256: _drop, ...failingBody } = runSimBeforeReal(kinematicArm, { samples: [{ t: 0, q: [9, 9] }] }, {});
    const forgedBody = { ...failingBody, passed: true, violations: [], violationCount: 0, dynamicsModelled: true, checks: [...failingBody.checks, 'velocity_limits', 'acceleration_limits', 'jerk_limits', 'joint_torque_limits_rnea'] };
    const forgedReceipt = { ...forgedBody, simReceiptSha256: canonicalSha256(forgedBody) };
    const forgedVerifies = verifySimReceipt(forgedReceipt);
    const forgedHttp = await dispatchReal({ simReceipt: forgedReceipt });
    check('HTTP-06 a client-FORGED receipt (edited + re-hashed, so verifySimReceipt alone accepts it) is refused over HTTP: 403 SIM_RECEIPT_NOT_SERVER_ISSUED, never HELD',
      forgedVerifies.valid && forgedVerifies.passed && forgedVerifies.dynamicsModelled
        && forgedHttp.status === 403 && forgedHttp.body?.data?.dispatch?.status === 'EXECUTION_BLOCKED'
        && forgedHttp.body?.data?.dispatch?.blockers?.includes('SIM_RECEIPT_NOT_SERVER_ISSUED') && forgedHttp.body?.data?.dispatch?.actuated === false,
      `status=${forgedHttp.status} blockers=${(forgedHttp.body?.data?.dispatch?.blockers ?? []).join(',')}`);
    const forgedAudit = getLedgerRecordByHash(forgedHttp.body?.data?.auditHash ?? '', 'primary');
    const forgedAuditRequest = forgedAudit ? JSON.parse(forgedAudit.requestPayload) : null;
    check('HTTP-07 the refusal is audited with the receipt hash the client named and binding NOT_SERVER_ISSUED',
      forgedAuditRequest?.simReceiptBinding === 'NOT_SERVER_ISSUED' && forgedAuditRequest?.simReceiptSha256 === forgedReceipt.simReceiptSha256,
      JSON.stringify({ binding: forgedAuditRequest?.simReceiptBinding }));
    // (b) A GENUINE passing receipt computed off-server (in-process here, different envelope) was never issued by this server.
    const offServerReceipt = runSimBeforeReal(arm, clean, { ...env, envelope: { min: [-2.6, -2.6, -0.6], max: [2.6, 2.6, 0.6] } });
    const offServer = await dispatchReal({ simReceipt: offServerReceipt });
    check('HTTP-08 even a genuine passing receipt the server never issued is refused (SIM_RECEIPT_NOT_SERVER_ISSUED)',
      offServerReceipt.passed && verifySimReceipt(offServerReceipt).jerkBounded
        && offServer.status === 403 && offServer.body?.data?.dispatch?.blockers?.includes('SIM_RECEIPT_NOT_SERVER_ISSUED'), (offServer.body?.data?.dispatch?.blockers ?? []).join(','));
    // (c) Tenant scoping: primary's issued receipt cannot be redeemed by another tenant.
    const crossTenant = await dispatchReal({ simReceiptSha256: planned.body?.data?.sim?.simReceiptSha256 }, 'other-tenant');
    const byHash = await dispatchReal({ simReceiptSha256: planned.body?.data?.sim?.simReceiptSha256 });
    check('HTTP-09 a receipt issued to one tenant is NOT redeemable by another (403 SIM_RECEIPT_NOT_SERVER_ISSUED), while its own tenant can name it by hash alone (HELD)',
      crossTenant.status === 403 && crossTenant.body?.data?.dispatch?.blockers?.includes('SIM_RECEIPT_NOT_SERVER_ISSUED')
        && byHash.body?.data?.dispatch?.status === 'EXECUTION_HELD_NO_BINDING' && byHash.body?.data?.dispatch?.actuated === false,
      `cross=${crossTenant.status}:${(crossTenant.body?.data?.dispatch?.blockers ?? []).join(',')} own=${byHash.body?.data?.dispatch?.status}`);
    // (d) The server judges ITS stored copy: a server-issued FAILING receipt edited to passed:true (same hash) stays failed.
    const trapPlanned = await post('/robotics/plan', { chain: 'planar-2r', start: [0, 0], goal: { q: [Math.PI / 2, 0] }, environment: env, seed: 11, profile: 'trapezoidal' });
    const editedIssued = { ...trapPlanned.body?.data?.sim, passed: true, violations: [], violationCount: 0 };
    const editedHttp = await dispatchReal({ simReceipt: editedIssued });
    check('HTTP-10 an explicit trapezoid over HTTP is an honest 409 SIM_FAILED; its issued receipt, edited in the body to passed:true, is judged by the SERVER copy → SIM_FAILED',
      trapPlanned.status === 409 && trapPlanned.body?.data?.state === 'SIM_FAILED' && (trapPlanned.body?.data?.sim?.violations ?? []).some((v: { kind: string }) => v.kind === 'JERK_STATE_MISSING')
        && editedHttp.status === 403 && editedHttp.body?.data?.dispatch?.blockers?.includes('SIM_FAILED') && !editedHttp.body?.data?.dispatch?.blockers?.includes('SIM_RECEIPT_INVALID'),
      `plan=${trapPlanned.status}:${trapPlanned.body?.data?.state} dispatch=${(editedHttp.body?.data?.dispatch?.blockers ?? []).join(',')}`);
    // (e) Durable: the persisted registry survives a process-level reset (restart) of the in-memory map.
    __resetIssuedSimReceiptsForTests();
    const afterRestart = await dispatchReal({ simReceiptSha256: planned.body?.data?.sim?.simReceiptSha256 });
    check('HTTP-11 issued receipts persist per tenant: after the in-memory registry is cleared, the stored receipt still resolves (HELD)',
      afterRestart.body?.data?.dispatch?.status === 'EXECUTION_HELD_NO_BINDING', afterRestart.body?.data?.dispatch?.status ?? `status=${afterRestart.status}`);
    const traversal = await dispatchReal({ simReceiptSha256: '../../etc/passwd' });
    check('HTTP-12 a non-hex receipt name never reaches the filesystem: 403 SIM_RECEIPT_NOT_SERVER_ISSUED',
      traversal.status === 403 && traversal.body?.data?.dispatch?.blockers?.includes('SIM_RECEIPT_NOT_SERVER_ISSUED'));

    // (f) Review round 2 — a server-issued receipt is evidence only for the adapter it was planned FOR, and only
    //     for the chain that adapter declares. (A different goal, so this receipt's hash differs from `planned`.)
    const otherMotion = { chain: 'planar-2r', start: [0, 0], goal: { q: [Math.PI / 3, 0.2] }, environment: env, seed: 11 };
    const unboundPlan = await post('/robotics/plan', otherMotion);
    const unboundSha: string = unboundPlan.body?.data?.sim?.simReceiptSha256;
    const unboundDispatch = await dispatchReal({ simReceiptSha256: unboundSha });
    const forOther = await post('/robotics/plan', { ...otherMotion, adapterId: 'other-robot' });
    const stillUnbound = await dispatchReal({ simReceiptSha256: unboundSha });
    check('HTTP-13 a receipt planned for NO adapter, then for "other-robot", cannot back REAL_MACHINE on sbr-robot (403 SIM_RECEIPT_NOT_ISSUED_FOR_ADAPTER, the only blocker)',
      unboundPlan.status === 200 && unboundSha !== planned.body?.data?.sim?.simReceiptSha256
        && unboundDispatch.status === 403 && (unboundDispatch.body?.data?.dispatch?.blockers ?? []).join(',') === 'SIM_RECEIPT_NOT_ISSUED_FOR_ADAPTER'
        && forOther.body?.data?.sim?.simReceiptSha256 === unboundSha && (forOther.body?.data?.simReceiptIssuedForAdapterIds ?? []).join(',') === 'other-robot'
        && (stillUnbound.body?.data?.dispatch?.blockers ?? []).join(',') === 'SIM_RECEIPT_NOT_ISSUED_FOR_ADAPTER',
      `unbound=${unboundDispatch.status}:${(unboundDispatch.body?.data?.dispatch?.blockers ?? []).join(',')} afterOther=${(stillUnbound.body?.data?.dispatch?.blockers ?? []).join(',')}`);
    const forSbr = await post('/robotics/plan', { ...otherMotion, adapterId: 'sbr-robot' });
    __resetIssuedSimReceiptsForTests();
    const boundNow = await dispatchReal({ simReceiptSha256: unboundSha });
    const boundAudit = getLedgerRecordByHash(boundNow.body?.data?.auditHash ?? '', 'primary');
    check('HTTP-14 re-planning the same motion FOR sbr-robot adds the binding (both adapters kept, persisted across a registry reset) → HELD, audited with the binding',
      (forSbr.body?.data?.simReceiptIssuedForAdapterIds ?? []).join(',') === 'other-robot,sbr-robot'
        && boundNow.body?.data?.dispatch?.status === 'EXECUTION_HELD_NO_BINDING' && boundNow.body?.data?.dispatch?.actuated === false
        && JSON.parse(boundAudit?.requestPayload ?? '{}').simReceiptIssuedForAdapter === true,
      `adapters=${(forSbr.body?.data?.simReceiptIssuedForAdapterIds ?? []).join(',')} dispatch=${boundNow.body?.data?.dispatch?.status}`);
    const wrongChain = await post('/adapter/dispatch', { mode: 'REAL_MACHINE', operatorConfirmed: true, hardwareState: 'READY', adapter: { ...trustedBody, robotChainSha256: canonicalSha256(ur) }, simReceiptSha256: planned.body?.data?.sim?.simReceiptSha256 });
    const noChain = await post('/adapter/dispatch', { mode: 'REAL_MACHINE', operatorConfirmed: true, hardwareState: 'READY', adapter: { ...trustedBody, robotChainSha256: 'not-a-digest' }, simReceiptSha256: planned.body?.data?.sim?.simReceiptSha256 });
    check('HTTP-15 over HTTP a robot adapter declaring ANOTHER chain is refused (SIM_RECEIPT_CHAIN_MISMATCH) and a malformed/undeclared chain is ROBOT_CHAIN_UNDECLARED',
      wrongChain.status === 403 && (wrongChain.body?.data?.dispatch?.blockers ?? []).join(',') === 'SIM_RECEIPT_CHAIN_MISMATCH'
        && noChain.status === 403 && (noChain.body?.data?.dispatch?.blockers ?? []).join(',') === 'ROBOT_CHAIN_UNDECLARED',
      `wrong=${(wrongChain.body?.data?.dispatch?.blockers ?? []).join(',')} none=${(noChain.body?.data?.dispatch?.blockers ?? []).join(',')}`);
    const cncBody = { adapterId: 'sbr-cnc', kind: 'CNC', capabilities: ['mill'], simulationOnly: false, machineEndpoint: 'cnc.cell.internal', safetyProofId: 'safety-case-cnc', trustLevel: 'SAFETY_VERIFIED' };
    const cncRobotReceipt = await post('/adapter/dispatch', { mode: 'REAL_MACHINE', operatorConfirmed: true, hardwareState: 'READY', adapter: cncBody, simReceiptSha256: planned.body?.data?.sim?.simReceiptSha256 });
    const cncProgram = await post('/adapter/dispatch', { mode: 'REAL_MACHINE', operatorConfirmed: true, hardwareState: 'READY', adapter: cncBody, job: { type: 'cnc-pocket', spec: pocketJob.spec, stock: pocketJob.stock } });
    const cncAudit = getLedgerRecordByHash(cncProgram.body?.data?.auditHash ?? '', 'primary');
    check('HTTP-16 over HTTP a CNC is judged by ITS OWN program: a server-issued ROBOT receipt → 403 SIM_RECEIPT_WRONG_ADAPTER_KIND + MACHINE_PROGRAM_MISSING; a verifiable pocket job → HELD, never actuated, program hash audited',
      cncRobotReceipt.status === 403 && (cncRobotReceipt.body?.data?.dispatch?.blockers ?? []).join(',') === 'SIM_RECEIPT_WRONG_ADAPTER_KIND,MACHINE_PROGRAM_MISSING'
        && cncProgram.body?.data?.dispatch?.status === 'EXECUTION_HELD_NO_BINDING' && cncProgram.body?.data?.dispatch?.actuated === false
        && /^[0-9a-f]{64}$/.test(JSON.parse(String(cncAudit?.responsePayload ?? '{}')).machineProgramSha256 ?? ''),
      `robotReceipt=${(cncRobotReceipt.body?.data?.dispatch?.blockers ?? []).join(',')} program=${cncProgram.body?.data?.dispatch?.status}`);
    __setFabricationLicenseScopeProviderForTests(null);
  } finally {
    server.close();
  }

  const failed = results.filter((r) => !r.pass);
  console.log(`\n${results.length - failed.length}/${results.length} checks passed.`);
  assert.equal(failed.length, 0, `fabrication sim-before-real checks failed: ${failed.map((r) => r.test).join('; ')}`);
  console.log('FABRICATION_SIM_BEFORE_REAL_PASS\n');
}

main().catch((error) => { console.error(error); process.exitCode = 1; });
