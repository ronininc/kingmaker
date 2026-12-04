#!/usr/bin/env python3
"""Bounded Open3D worker for Solomon's observation-only spatial engine.

The worker accepts exactly one JSON request on stdin and writes exactly one JSON
response on stdout. It has no connector, network, credential, or hardware code.
Open3D is used only to derive geometry facts from caller-supplied points or a
server-validated local artifact.
"""

from __future__ import annotations

import hashlib
import json
import math
import os
import sys
from pathlib import Path
from typing import Any

import numpy as np
import open3d as o3d


MAX_POINTS = 50_000
MAX_CLUSTERS = 64


def fail(code: str, detail: str = "") -> dict[str, Any]:
    return {
        "ok": False,
        "error": code,
        "detail": detail[:240],
        "engine": {"name": "Open3D", "version": o3d.__version__},
        "physicalActionPerformed": False,
        "networkUsed": False,
    }


def bounded_number(value: Any, default: float, minimum: float, maximum: float) -> float:
    try:
        parsed = float(value)
    except (TypeError, ValueError):
        return default
    if not math.isfinite(parsed):
        return default
    return max(minimum, min(maximum, parsed))


def normalized_points(raw: Any) -> np.ndarray:
    if not isinstance(raw, list) or not raw:
        raise ValueError("OPEN3D_POINTS_REQUIRED")
    if len(raw) > MAX_POINTS:
        raise ValueError("OPEN3D_POINT_LIMIT_EXCEEDED")
    rows: list[list[float]] = []
    for index, value in enumerate(raw):
        if not isinstance(value, (list, tuple)) or len(value) < 3:
            raise ValueError(f"OPEN3D_POINT_INVALID:{index}")
        try:
            row = [float(value[0]), float(value[1]), float(value[2])]
        except (TypeError, ValueError) as error:
            raise ValueError(f"OPEN3D_POINT_INVALID:{index}") from error
        if not all(math.isfinite(component) and abs(component) <= 100_000 for component in row):
            raise ValueError(f"OPEN3D_POINT_OUT_OF_BOUNDS:{index}")
        rows.append(row)
    return np.asarray(rows, dtype=np.float64)


def digest_points(points: np.ndarray) -> str:
    stable = np.round(points, decimals=6).astype("<f8", copy=False)
    return hashlib.sha256(stable.tobytes(order="C")).hexdigest()


def vec(values: np.ndarray) -> dict[str, float]:
    return {"x": round(float(values[0]), 6), "y": round(float(values[1]), 6), "z": round(float(values[2]), 6)}


def geometry_record(points: np.ndarray, identifier: str, label: str, source_digest: str) -> dict[str, Any]:
    cloud = o3d.geometry.PointCloud(o3d.utility.Vector3dVector(points))
    bounds = cloud.get_axis_aligned_bounding_box()
    center = bounds.get_center()
    extent = bounds.get_extent()
    return {
        "id": identifier,
        "kind": "spatial-cluster",
        "label": label,
        "position": vec(center),
        "extent": vec(extent),
        "pointCount": int(len(points)),
        "sourceDigest": source_digest,
    }


def augment_points(request: dict[str, Any]) -> dict[str, Any]:
    points = normalized_points(request.get("points"))
    input_count = int(points.shape[0])
    voxel_size = bounded_number(request.get("voxelSize"), 0.025, 0.0001, 100.0)
    cluster_eps = bounded_number(request.get("clusterEps"), max(voxel_size * 4, 0.1), 0.0001, 1_000.0)
    min_points = int(bounded_number(request.get("minClusterPoints"), 4, 2, 1_000))

    cloud = o3d.geometry.PointCloud(o3d.utility.Vector3dVector(points))
    if voxel_size > 0:
        cloud = cloud.voxel_down_sample(voxel_size)
    derived = np.asarray(cloud.points)
    if derived.shape[0] == 0:
        raise ValueError("OPEN3D_DOWNSAMPLE_EMPTY")

    labels = np.asarray(cloud.cluster_dbscan(eps=cluster_eps, min_points=min_points, print_progress=False), dtype=np.int32)
    usable = sorted(int(value) for value in np.unique(labels) if value >= 0)[:MAX_CLUSTERS]
    if not usable:
        usable = [0]
        labels = np.zeros(derived.shape[0], dtype=np.int32)

    source_digest = digest_points(points)
    objects = []
    for output_index, label_id in enumerate(usable):
        cluster = derived[labels == label_id]
        if cluster.shape[0] == 0:
            continue
        objects.append(geometry_record(
            cluster,
            f"open3d-{source_digest[:12]}-{output_index + 1}",
            f"Observed cluster {output_index + 1}",
            source_digest,
        ))

    overall = geometry_record(derived, "open3d-scene-bounds", "Scene bounds", source_digest)
    return {
        "ok": True,
        "operation": "augment_points",
        "engine": {"name": "Open3D", "version": o3d.__version__},
        "inputPointCount": input_count,
        "derivedPointCount": int(derived.shape[0]),
        "sourceDigest": source_digest,
        "voxelSize": voxel_size,
        "clusterEps": cluster_eps,
        "objects": objects,
        "sceneBounds": overall,
        "authority": "DERIVED_OBSERVATION",
        "physicalActionPerformed": False,
        "networkUsed": False,
    }


def inspect_artifact(request: dict[str, Any]) -> dict[str, Any]:
    path = Path(str(request.get("artifactPath", ""))).resolve(strict=True)
    if not path.is_file():
        raise ValueError("OPEN3D_ARTIFACT_FILE_REQUIRED")
    suffix = path.suffix.lower()
    cloud = o3d.io.read_point_cloud(str(path))
    if cloud.has_points():
        points = np.asarray(cloud.points)
        geometry_kind = "point-cloud"
        triangle_count = 0
    else:
        mesh = o3d.io.read_triangle_mesh(str(path), enable_post_processing=False)
        if not mesh.has_vertices():
            raise ValueError("OPEN3D_ARTIFACT_GEOMETRY_UNREADABLE")
        points = np.asarray(mesh.vertices)
        geometry_kind = "triangle-mesh"
        triangle_count = len(mesh.triangles)
    if len(points) > 5_000_000:
        raise ValueError("OPEN3D_ARTIFACT_VERTEX_LIMIT_EXCEEDED")
    source_digest = hashlib.sha256(path.read_bytes()).hexdigest()
    record = geometry_record(points, f"open3d-artifact-{source_digest[:12]}", path.stem[:120] or "Spatial artifact", source_digest)
    return {
        "ok": True,
        "operation": "inspect_artifact",
        "engine": {"name": "Open3D", "version": o3d.__version__},
        "format": suffix.lstrip("."),
        "geometryKind": geometry_kind,
        "vertexCount": int(len(points)),
        "triangleCount": int(triangle_count),
        "sourceDigest": source_digest,
        "objects": [record],
        "authority": "DERIVED_OBSERVATION",
        "physicalActionPerformed": False,
        "networkUsed": False,
    }


def main() -> int:
    try:
        request = json.load(sys.stdin)
        if not isinstance(request, dict):
            raise ValueError("OPEN3D_REQUEST_OBJECT_REQUIRED")
        operation = request.get("operation")
        if operation == "health":
            result = {
                "ok": True,
                "operation": "health",
                "engine": {"name": "Open3D", "version": o3d.__version__},
                "capabilities": ["point-cloud", "triangle-mesh", "voxel-downsample", "dbscan-clustering", "bounds"],
                "physicalActionPerformed": False,
                "networkUsed": False,
            }
        elif operation == "augment_points":
            result = augment_points(request)
        elif operation == "inspect_artifact":
            result = inspect_artifact(request)
        else:
            result = fail("OPEN3D_OPERATION_UNSUPPORTED", str(operation))
    except Exception as error:  # fail closed across native/Python library errors
        result = fail(str(error) or type(error).__name__)
    sys.stdout.write(json.dumps(result, separators=(",", ":"), sort_keys=True))
    sys.stdout.write("\n")
    return 0 if result.get("ok") else 2


if __name__ == "__main__":
    raise SystemExit(main())
