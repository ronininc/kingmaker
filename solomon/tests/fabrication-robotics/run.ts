#!/usr/bin/env tsx
/**
 * Fabrication ROBOTICS lane proof.
 *
 * Drives the governed TS bridge (server/src/runtime/fabrication-robotics-runtime.ts)
 * against the REAL fabrication venv and asserts a genuine, gate-sensitive result:
 *   - a valid STEP + STL is produced; the STL is parsed IN-PROCESS here (not merely
 *     "exists on disk") and its own computed volume is > 0 and agrees with the worker;
 *   - the mesh is watertight with volume > 0;
 *   - the FK/IK round-trip residual is below a tight tolerance AND is a genuine
 *     round-trip: the SAME solved end-effector measured against a deliberately
 *     perturbed target yields a materially LARGER residual, so the check cannot pass
 *     on a constant;
 *   - the governed result carries actuated:false + sentToMachine:false and the
 *     governance interlock reports SIMULATION_READY.
 *
 * Two invariants are host-independent and always exercised:
 *   - fail-closed: with the venv forced absent the bridge returns produced:false /
 *     NO_FABRICATION_RUNTIME rather than fabricating a success;
 *   - SIM/PLAN only: actuated + sentToMachine are structurally false on every path.
 *
 * If the venv is ABSENT this proof DEFERS honestly (labelled, NOT a fake PASS),
 * mirroring the codegen model-lane honesty pattern.
 */
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import {
  runFabricationRobotics,
  type FabricationRoboticsResult,
} from '../../server/src/runtime/fabrication-robotics-runtime.js';
import { heavyJobAdmissionState } from '../../server/src/runtime/heavy-job-admission.js';

interface Result {
  test: string;
  pass: boolean;
  detail: string;
}

const results: Result[] = [];

function check(test: string, condition: boolean, detail: string): void {
  results.push({ test, pass: condition, detail });
  console.log(`  ${condition ? 'PASS' : 'FAIL'} ${test}: ${detail}`);
}

/** Resolve the venv interpreter exactly as the bridge does, to decide run-vs-defer. */
function resolveFabricationPython(): string | null {
  const override = String(process.env.SOLOMON_FABRICATION_PY ?? '').trim();
  const homeConvention = join(
    homedir(),
    'Library',
    'Application Support',
    'solomon-desktop',
    'runtimes',
    'fabrication-venv',
    'bin',
    'python',
  );
  return [override, homeConvention].find((candidate) => candidate && existsSync(candidate)) ?? null;
}

/**
 * In-process STL volume — proves the file is a real, closed mesh, not just bytes on
 * disk. Handles binary (the CadQuery default) and falls back to ASCII. Signed volume is
 * the sum of tetra volumes v0·(v1×v2)/6; the enclosure is closed so |volume| > 0.
 */
function stlVolumeInProcess(path: string): number {
  const buffer = readFileSync(path);
  const isBinary = buffer.length >= 84 && 84 + 50 * buffer.readUInt32LE(80) === buffer.length;
  const tri = (a: number[], b: number[], c: number[]): number =>
    (a[0] * (b[1] * c[2] - b[2] * c[1])
      - a[1] * (b[0] * c[2] - b[2] * c[0])
      + a[2] * (b[0] * c[1] - b[1] * c[0])) / 6;

  if (isBinary) {
    const count = buffer.readUInt32LE(80);
    let volume = 0;
    let offset = 84;
    for (let i = 0; i < count; i += 1) {
      offset += 12; // skip the facet normal
      const v: number[][] = [];
      for (let j = 0; j < 3; j += 1) {
        v.push([
          buffer.readFloatLE(offset),
          buffer.readFloatLE(offset + 4),
          buffer.readFloatLE(offset + 8),
        ]);
        offset += 12;
      }
      offset += 2; // attribute byte count
      volume += tri(v[0], v[1], v[2]);
    }
    return Math.abs(volume);
  }

  // ASCII fallback.
  const vertices: number[][] = [];
  for (const line of buffer.toString('utf8').split(/\r?\n/)) {
    const match = line.trim().match(/^vertex\s+(\S+)\s+(\S+)\s+(\S+)/);
    if (match) vertices.push([Number(match[1]), Number(match[2]), Number(match[3])]);
  }
  let volume = 0;
  for (let i = 0; i + 2 < vertices.length; i += 3) volume += tri(vertices[i], vertices[i + 1], vertices[i + 2]);
  return Math.abs(volume);
}

async function main(): Promise<void> {
  console.log('\n============================================================');
  console.log('  FABRICATION ROBOTICS LANE PROOF');
  console.log('============================================================\n');

  // ── Host-independent invariant 1: fail closed when the venv is absent ──────────
  // Force both resolver candidates to miss: bogus explicit interpreter AND a HOME
  // where the managed-runtimes convention cannot resolve. os.homedir() honours HOME.
  const savedHome = process.env.HOME;
  const savedPy = process.env.SOLOMON_FABRICATION_PY;
  process.env.HOME = join('/nonexistent-solomon-fabrication', `h-${Date.now()}`);
  process.env.SOLOMON_FABRICATION_PY = '/nonexistent-solomon-fabrication/python';
  const failClosed = await runFabricationRobotics({ tenantId: 'proof', artifactId: 'fail-closed' });
  if (savedHome === undefined) delete process.env.HOME; else process.env.HOME = savedHome;
  if (savedPy === undefined) delete process.env.SOLOMON_FABRICATION_PY; else process.env.SOLOMON_FABRICATION_PY = savedPy;

  check(
    'FR-01 bridge fails closed to NO_FABRICATION_RUNTIME when the venv is absent',
    failClosed.produced === false && failClosed.state === 'NO_FABRICATION_RUNTIME',
    `produced=${failClosed.produced} state=${failClosed.state}`,
  );
  check(
    'FR-02 the fail-closed path never actuates and never contacts a machine',
    failClosed.actuated === false && failClosed.sentToMachine === false,
    `actuated=${failClosed.actuated} sentToMachine=${failClosed.sentToMachine}`,
  );

  // ── Run-vs-defer on the real venv ──────────────────────────────────────────────
  const python = resolveFabricationPython();
  if (!python) {
    console.log('\n  DEFERRED (NOT PROVEN): fabrication venv not resolved on this host.');
    console.log('  Set SOLOMON_FABRICATION_PY or install the managed fabrication-venv to prove the robotics lane.');
    const failed = results.filter((result) => !result.pass).length;
    console.log('\n============================================================');
    console.log(`  FABRICATION ROBOTICS: ${results.length - failed}/${results.length} host-independent checks PASSED | ${failed} FAILED`);
    console.log('  ROBOTICS ENGINE LANE: DEFERRED (venv absent) — a GREEN result here proves fail-closed only.');
    console.log('============================================================\n');
    if (failed > 0) process.exit(1);
    return;
  }

  console.log(`  venv resolved: ${python}\n`);
  const admittedBefore = heavyJobAdmissionState().stats.admitted;
  const result: FabricationRoboticsResult = await runFabricationRobotics({
    tenantId: 'proof',
    artifactId: 'enclosure',
    widthMm: 80,
    depthMm: 50,
    heightMm: 40,
    wallMm: 3,
  });

  if (!result.produced) {
    check('FR-03 robotics lane produced a result on a venv-capable host', false, `state=${result.state} reason=${result.reason}`);
    const failed = results.filter((r) => !r.pass).length;
    console.log('\n============================================================');
    console.log(`  FABRICATION ROBOTICS: ${results.length - failed}/${results.length} PASSED | ${failed} FAILED`);
    console.log('============================================================\n');
    process.exit(1);
    return;
  }

  const { cad, mesh, kinematics, governance } = result;

  // (a) CAD — real STEP + STL, parsed in-process.
  const stepOk = existsSync(cad.stepPath);
  const stlOk = existsSync(cad.stlPath);
  const stlVolume = stlOk ? stlVolumeInProcess(cad.stlPath) : 0;
  check(
    'FR-03 CAD produced a valid STEP + STL and the STL parses in-process with volume > 0',
    stepOk && stlOk && stlVolume > 0 && cad.volume > 0,
    `step=${stepOk} stl=${stlOk} inProcessStlVolume=${stlVolume.toFixed(3)} solidVolume=${cad.volume.toFixed(3)}`,
  );
  check(
    'FR-04 in-process STL volume agrees with the worker-reported mesh volume',
    mesh.volume > 0 && Math.abs(stlVolume - mesh.volume) / mesh.volume < 0.01,
    `inProcess=${stlVolume.toFixed(3)} mesh=${mesh.volume.toFixed(3)}`,
  );

  // (b) MESH — watertight with positive volume.
  check(
    'FR-05 mesh is watertight with volume > 0',
    mesh.watertight === true && mesh.volume > 0,
    `watertight=${mesh.watertight} volume=${mesh.volume.toFixed(3)} triangles=${mesh.triangles}`,
  );

  // (c) KINEMATICS — tight residual AND a genuine, gate-sensitive round-trip.
  const RESIDUAL_TOL = 1e-3;
  const PERTURB_MARGIN = 1e-1;
  const trueSmall = kinematics.ikResidual < RESIDUAL_TOL;
  const perturbedLarge = kinematics.perturbedResidual > PERTURB_MARGIN;
  const gateSensitive = kinematics.perturbedResidual - kinematics.ikResidual > PERTURB_MARGIN;
  check(
    'FR-06 FK/IK round-trip residual is below tolerance for the true reachable target',
    trueSmall && Number.isFinite(kinematics.ikResidual),
    `ikResidual=${kinematics.ikResidual.toExponential(3)} tol=${RESIDUAL_TOL}`,
  );
  check(
    'FR-07 residual is a GENUINE round-trip: a perturbed target yields a materially larger residual (not a constant)',
    perturbedLarge && gateSensitive,
    `perturbedResidual=${kinematics.perturbedResidual.toFixed(4)} vs ikResidual=${kinematics.ikResidual.toExponential(3)} (delta must exceed ${PERTURB_MARGIN})`,
  );
  check(
    'FR-08 Pinocchio and ikpy forward kinematics agree on the same URDF (cross-engine integrity)',
    Number.isFinite(kinematics.fkEngineAgreement) && kinematics.fkEngineAgreement < 1e-6,
    `fkEngineAgreement=${kinematics.fkEngineAgreement.toExponential(3)} links=${kinematics.links}`,
  );

  // Governance / safety invariants.
  check(
    'FR-09 governed result is SIM/PLAN only: actuated:false + sentToMachine:false',
    result.actuated === false && result.sentToMachine === false && result.networkUsed === false,
    `actuated=${result.actuated} sentToMachine=${result.sentToMachine} networkUsed=${result.networkUsed}`,
  );
  check(
    'FR-10 governance interlock reported SIMULATION_READY and did not actuate',
    governance.status === 'SIMULATION_READY' && governance.actuated === false && governance.sentToMachine === false,
    `governance.status=${governance.status} actuated=${governance.actuated} sentToMachine=${governance.sentToMachine}`,
  );
  const admission = heavyJobAdmissionState();
  check(
    'FR-11 the Python worker ran under exactly one admitted heavy-job lease (the 8GB door), released afterwards',
    admission.stats.admitted === admittedBefore + 1 && admission.admitted.length === 0,
    `admitted +${admission.stats.admitted - admittedBefore}, open leases=${admission.admitted.length}`,
  );

  const failed = results.filter((r) => !r.pass).length;
  console.log('\n============================================================');
  console.log(`  FABRICATION ROBOTICS: ${results.length - failed}/${results.length} PASSED | ${failed} FAILED`);
  console.log(`  ROBOTICS ENGINE LANE: ${failed === 0 ? 'PROVEN (SIM/PLAN only, offline, gate-sensitive)' : 'FAILED'}`);
  console.log('============================================================\n');
  if (failed > 0) process.exit(1);
}

main().catch((error) => { console.error(error); process.exit(1); });
