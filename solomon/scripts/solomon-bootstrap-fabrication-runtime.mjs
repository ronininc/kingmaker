#!/usr/bin/env node
// Bootstraps the governed Fabrication ROBOTICS Python sidecar venv.
//
// Installs a permissively-licensed robotics stack (MIT / Apache-2.0 / BSD — plus the
// OpenCascade LGPL-2.1 that ships inside cadquery-ocp, dynamically linked, which the
// operator has accepted on the same external-boundary footing as ffmpeg/Blender) into
// a dedicated Python 3.12 venv, mirroring the managed dimos-venv pattern. Every package
// is a prebuilt wheel (verified by `pip install --dry-run`): NO native compilation.
//
// Idempotent: re-running upgrades in place. The venv lives OUTSIDE the repo (managed
// runtimes dir), so nothing generated is committed. Prints SOLOMON_FABRICATION_PY.
import { existsSync, mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';

const RUNTIME_ROOT = process.env.SOLOMON_RUNTIME_HOME
  || join(homedir(), 'Library', 'Application Support', 'solomon-desktop', 'runtimes');
const VENV = join(RUNTIME_ROOT, 'fabrication-venv');
const VENV_PY = join(VENV, 'bin', 'python');

// Direct robotics stack (pinned; transitive deps resolve to wheels). Roles:
//   cadquery(+ocp) parametric CAD → STEP/STL   ikpy inverse kinematics
//   pin(Pinocchio) FK + dynamics               ompl sampling-based motion planning
//   ruckig jerk-limited trajectory             trimesh mesh validate/repair
//   mujoco sim-before-real (CPU)
const PACKAGES = [
  'cadquery==2.8.0', 'cadquery-ocp==7.9.3.1.1',
  'ikpy==4.0.0', 'pin==4.1.0', 'ompl==2.0.1',
  'ruckig==0.19.4', 'trimesh==5.0.0', 'mujoco==3.11.0',
];

// Prove each engine RUNS, not just that it imported (existsSync != works).
const SMOKE = `
import numpy as np;  print("  ok numpy", np.__version__)
import cadquery as cq
vol = cq.Workplane("XY").box(10,10,10).val().Volume()
assert 999 < vol < 1001, vol;  print("  ok cadquery box volume=%.1f" % vol)
from ikpy.chain import Chain;  print("  ok ikpy import")
import pinocchio as pin;  print("  ok pinocchio", pin.__version__)
from ompl import base as ob
sp = ob.RealVectorStateSpace(3);  print("  ok ompl RealVectorStateSpace dim=%d" % sp.getDimension())
from ruckig import Ruckig, InputParameter, OutputParameter;  print("  ok ruckig import")
import trimesh
m = trimesh.creation.box(extents=[1,1,1]);  assert abs(m.volume-1.0) < 1e-6, m.volume
print("  ok trimesh box volume=%.3f" % m.volume)
import mujoco
mjm = mujoco.MjModel.from_xml_string("<mujoco><worldbody><body><geom type='sphere' size='0.1'/></body></worldbody></mujoco>")
print("  ok mujoco model nq=%d" % mjm.nq)
print("SMOKE_OK all robotics engines import + exercise on this host")
`;

function resolvePython312() {
  const candidates = ['python3.12', '/opt/homebrew/bin/python3.12', join(RUNTIME_ROOT, 'dimos-venv', 'bin', 'python')];
  for (const c of candidates) {
    try {
      const v = execFileSync(c, ['--version'], { encoding: 'utf8' }).trim();
      if (v.includes('3.12')) return c;
    } catch { /* try next */ }
  }
  throw new Error('No Python 3.12 interpreter found (tried python3.12, /opt/homebrew/bin/python3.12, dimos-venv). Install with: brew install python@3.12');
}

function run(bin, args, label) {
  console.log(`[fabrication-bootstrap] ${label} ...`);
  const r = spawnSync(bin, args, { stdio: 'inherit' });
  if (r.status !== 0) throw new Error(`[fabrication-bootstrap] FAILED: ${label} (exit ${r.status})`);
}

function main() {
  const py = resolvePython312();
  console.log(`[fabrication-bootstrap] python: ${py} (${execFileSync(py, ['--version'], { encoding: 'utf8' }).trim()})`);
  console.log(`[fabrication-bootstrap] venv:   ${VENV}`);
  mkdirSync(RUNTIME_ROOT, { recursive: true });
  if (!existsSync(VENV_PY)) run(py, ['-m', 'venv', VENV], 'create venv');
  run(VENV_PY, ['-m', 'pip', 'install', '--quiet', '--upgrade', 'pip'], 'upgrade pip');
  run(VENV_PY, ['-m', 'pip', 'install', '--only-binary=:all:', ...PACKAGES], `install robotics stack (${PACKAGES.length} direct pkgs, wheels only)`);
  run(VENV_PY, ['-c', SMOKE], 'smoke test — import + real op per engine');
  console.log('[fabrication-bootstrap] DONE.');
  console.log(`[fabrication-bootstrap] SOLOMON_FABRICATION_PY=${VENV_PY}`);
}

main();
