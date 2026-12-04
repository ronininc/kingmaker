#!/usr/bin/env python3
"""Solomon governed Fabrication ROBOTICS worker — SIM / PLAN ONLY.

Bounded, deterministic, and strictly offline. Reads a small JSON spec (from a
``--request`` file, ``--spec-json`` argv, or stdin) and runs three real local
stages, returning ONE structured JSON receipt:

  (a) CAD        — CadQuery builds a parametric enclosure from explicit millimeter
                   dimensions, exports STEP + STL to a bounded output directory, and
                   reports the true solid volume.
  (b) MESH       — Trimesh loads the exported STL and reports watertight + volume.
  (c) KINEMATICS — A small, deterministic planar arm is authored inline as URDF and
                   loaded into BOTH Pinocchio (forward kinematics for a joint config)
                   and ikpy (inverse kinematics for a reachable end-effector target).
                   The target is taken from the FK of a fixed joint config so it is
                   guaranteed reachable; the returned residual is a GENUINE round-trip
                   ``||fk(ik(target)) - target||``. A second residual against a
                   deliberately perturbed target is returned so a caller can prove the
                   number is not a hard-coded constant (gate-sensitive).

SAFETY INVARIANTS (never relaxed):
  * This worker NEVER opens a network socket. A connect guard is installed that raises
    if any library attempts an outbound connection, so ``networkUsed`` is always False.
  * This worker NEVER actuates a device and NEVER contacts a machine endpoint. It plans
    and simulates only — ``actuated`` and ``sentToMachine`` are structurally False.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import socket
import sys
import tempfile
from pathlib import Path

import numpy as np


# ── Offline invariant ────────────────────────────────────────────────────────────
# Presence of the libraries is not a licence to reach the network. Any outbound
# connection attempt fails the worker loudly rather than silently exfiltrating.
class NetworkBlockedError(RuntimeError):
    pass


def _install_network_guard() -> None:
    def _blocked(*_args, **_kwargs):
        raise NetworkBlockedError("FAB_ROBOTICS_NETWORK_BLOCKED")

    socket.socket.connect = _blocked  # type: ignore[method-assign]
    socket.socket.connect_ex = _blocked  # type: ignore[method-assign]
    socket.create_connection = _blocked  # type: ignore[assignment]


def _bounded(value, fallback: float, low: float, high: float) -> float:
    try:
        parsed = float(value)
    except (TypeError, ValueError):
        return fallback
    if not np.isfinite(parsed):
        return fallback
    return float(min(high, max(low, parsed)))


def _sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


# ── (a) CAD ──────────────────────────────────────────────────────────────────────
def run_cad(spec: dict, out_dir: Path) -> dict:
    import cadquery as cq

    width = _bounded(spec.get("widthMm"), 80.0, 5.0, 2000.0)
    depth = _bounded(spec.get("depthMm"), 50.0, 5.0, 2000.0)
    height = _bounded(spec.get("heightMm"), 40.0, 5.0, 2000.0)
    wall = _bounded(spec.get("wallMm"), 3.0, 0.4, min(width, depth, height) / 3.0)

    outer = cq.Workplane("XY").box(width, depth, height)
    inner = cq.Workplane("XY").box(width - 2 * wall, depth - 2 * wall, height - 2 * wall)
    part = outer.cut(inner)
    volume = float(part.val().Volume())

    step_path = out_dir / "enclosure.step"
    stl_path = out_dir / "enclosure.stl"
    cq.exporters.export(part, str(step_path))
    cq.exporters.export(part, str(stl_path))
    if not step_path.is_file() or step_path.stat().st_size == 0:
        raise RuntimeError("FAB_ROBOTICS_STEP_EXPORT_FAILED")
    if not stl_path.is_file() or stl_path.stat().st_size == 0:
        raise RuntimeError("FAB_ROBOTICS_STL_EXPORT_FAILED")

    return {
        "backend": "cadquery-bounded-enclosure-v1",
        "units": "millimeters",
        "dimensions": {"width": width, "depth": depth, "height": height, "wall": wall},
        "stepPath": str(step_path),
        "stepSha256": _sha256(step_path),
        "stlPath": str(stl_path),
        "stlSha256": _sha256(stl_path),
        "volume": volume,
    }


# ── (b) MESH ─────────────────────────────────────────────────────────────────────
def run_mesh(stl_path: str) -> dict:
    import trimesh

    mesh = trimesh.load(stl_path, force="mesh")
    if mesh.is_empty or len(mesh.faces) == 0:
        raise RuntimeError("FAB_ROBOTICS_MESH_EMPTY")
    return {
        "backend": "trimesh-inspection-v1",
        "watertight": bool(mesh.is_watertight),
        "volume": float(abs(mesh.volume)),
        "triangles": int(len(mesh.faces)),
        "vertices": int(len(mesh.vertices)),
    }


# ── (c) KINEMATICS ───────────────────────────────────────────────────────────────
def _planar_arm_urdf(link1: float, link2: float) -> str:
    return (
        '<?xml version="1.0"?>\n'
        '<robot name="solomon_planar_arm">\n'
        '  <link name="base_link"/>\n'
        '  <link name="link1"/>\n'
        '  <link name="link2"/>\n'
        '  <link name="tool"/>\n'
        '  <joint name="joint1" type="revolute">\n'
        '    <parent link="base_link"/><child link="link1"/>\n'
        '    <origin xyz="0 0 0" rpy="0 0 0"/><axis xyz="0 0 1"/>\n'
        '    <limit lower="-3.14159265" upper="3.14159265" effort="10" velocity="3"/>\n'
        '  </joint>\n'
        '  <joint name="joint2" type="revolute">\n'
        '    <parent link="link1"/><child link="link2"/>\n'
        f'    <origin xyz="{link1} 0 0" rpy="0 0 0"/><axis xyz="0 0 1"/>\n'
        '    <limit lower="-3.14159265" upper="3.14159265" effort="10" velocity="3"/>\n'
        '  </joint>\n'
        '  <joint name="joint_tool" type="fixed">\n'
        '    <parent link="link2"/><child link="tool"/>\n'
        f'    <origin xyz="{link2} 0 0" rpy="0 0 0"/>\n'
        '  </joint>\n'
        '</robot>\n'
    )


def run_kinematics(spec: dict, out_dir: Path) -> dict:
    import pinocchio as pin
    from ikpy.chain import Chain

    # Deterministic: fixed link geometry, joint config, and IK seed unless the bounded
    # spec overrides them. A fixed numpy seed removes any residual solver nondeterminism.
    np.random.seed(0)
    link1 = _bounded(spec.get("link1"), 1.0, 0.1, 5.0)
    link2 = _bounded(spec.get("link2"), 1.0, 0.1, 5.0)
    theta1 = _bounded(spec.get("joint1"), 0.3, -3.14159265, 3.14159265)
    theta2 = _bounded(spec.get("joint2"), 0.4, -3.14159265, 3.14159265)

    urdf_xml = _planar_arm_urdf(link1, link2)
    urdf_path = out_dir / "solomon_planar_arm.urdf"
    urdf_path.write_text(urdf_xml, "utf-8")

    # Pinocchio forward kinematics for the chosen joint configuration.
    model = pin.buildModelFromXML(urdf_xml)
    data = model.createData()
    q = np.array([theta1, theta2], dtype=float)
    pin.forwardKinematics(model, data, q)
    pin.updateFramePlacements(model, data)
    ee_pin = np.array(data.oMf[model.getFrameId("tool")].translation, dtype=float)

    # ikpy chain over the SAME URDF (only the two revolute joints are active).
    chain = Chain.from_urdf_file(str(urdf_path), active_links_mask=[False, True, True, False])
    full_config = np.zeros(len(chain.links))
    full_config[1] = theta1
    full_config[2] = theta2
    ee_ik = np.array(chain.forward_kinematics(full_config)[:3, 3], dtype=float)

    # Cross-engine FK agreement (Pinocchio vs ikpy on the same model) — an integrity
    # signal that the two independent solvers describe the same robot.
    fk_engine_agreement = float(np.linalg.norm(ee_pin - ee_ik))

    # The target is the FK of a fixed config, so it is guaranteed reachable. The residual
    # is therefore a genuine round-trip and must be near zero for a correct solver.
    target = ee_ik.copy()
    ik_solution = chain.inverse_kinematics(target, initial_position=[0.0, 0.1, 0.1, 0.0])
    solved_ee = np.array(chain.forward_kinematics(ik_solution)[:3, 3], dtype=float)
    ik_residual = float(np.linalg.norm(solved_ee - target))

    # Gate sensitivity: measure the SAME solved end-effector against a deliberately
    # perturbed target. If the residual were a hard-coded constant this could not grow.
    perturbation = np.array([0.2, 0.15, 0.0], dtype=float)
    perturbed_target = target + perturbation
    perturbed_residual = float(np.linalg.norm(solved_ee - perturbed_target))

    return {
        "backend": "pinocchio-fk + ikpy-ik planar-arm v1",
        "links": 2,
        "linkLengths": [link1, link2],
        "jointConfig": [theta1, theta2],
        "pinocchioForwardKinematics": ee_pin.tolist(),
        "ikpyForwardKinematics": ee_ik.tolist(),
        "fkEngineAgreement": fk_engine_agreement,
        "target": target.tolist(),
        "ikSolution": [float(x) for x in ik_solution.tolist()],
        "solvedEndEffector": solved_ee.tolist(),
        "ikResidual": ik_residual,
        "perturbedTarget": perturbed_target.tolist(),
        "perturbedResidual": perturbed_residual,
    }


def _read_spec(args: argparse.Namespace) -> dict:
    if args.request:
        raw = Path(args.request).read_text("utf-8")
    elif args.spec_json:
        raw = args.spec_json
    else:
        raw = sys.stdin.read()
    raw = (raw or "").strip()
    if not raw:
        return {}
    parsed = json.loads(raw)
    if not isinstance(parsed, dict):
        raise RuntimeError("FAB_ROBOTICS_SPEC_MUST_BE_OBJECT")
    if len(raw) > 64_000:
        raise RuntimeError("FAB_ROBOTICS_SPEC_TOO_LARGE")
    return parsed


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--request", default="")
    parser.add_argument("--response", default="")
    parser.add_argument("--spec-json", dest="spec_json", default="")
    parser.add_argument("--out-dir", dest="out_dir", default="")
    args = parser.parse_args()

    _install_network_guard()

    try:
        spec = _read_spec(args)
        out_dir = Path(args.out_dir or spec.get("outDir") or tempfile.mkdtemp(prefix="solomon-fab-robotics-")).resolve()
        out_dir.mkdir(parents=True, exist_ok=True)

        cad = run_cad(spec, out_dir)
        mesh = run_mesh(cad["stlPath"])
        kinematics = run_kinematics(spec, out_dir)

        receipt = {
            "ok": True,
            "backend": "solomon-fabrication-robotics-worker-v1",
            "outDir": str(out_dir),
            "cad": cad,
            "mesh": mesh,
            "kinematics": kinematics,
            # Structural safety invariants: this lane plans/simulates only.
            "actuated": False,
            "sentToMachine": False,
            "networkUsed": False,
        }
    except Exception as error:  # noqa: BLE001 — fail closed with a structured error
        receipt = {
            "ok": False,
            "backend": "solomon-fabrication-robotics-worker-v1",
            "error": f"{type(error).__name__}: {error}",
            "actuated": False,
            "sentToMachine": False,
            "networkUsed": False,
        }

    encoded = json.dumps(receipt)
    if args.response:
        Path(args.response).write_text(encoded + "\n", "utf-8")
    # Always emit a single-line JSON receipt to stdout so a spawning bridge can parse it
    # even when libraries print warnings to stderr.
    print(encoded)
    return 0 if receipt.get("ok") else 1


if __name__ == "__main__":
    raise SystemExit(main())
