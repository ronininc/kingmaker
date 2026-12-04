#!/usr/bin/env python3
"""Bounded STL import, inspection, revision, render, and export worker.

The worker accepts only a local STL path and numeric transforms. It does not
execute content from the model, load scripts, or use the network.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import math
import sys
from pathlib import Path

import bmesh
import bpy
import mathutils


def bounded_number(value, fallback: float, low: float, high: float) -> float:
    try:
        parsed = float(value)
    except (TypeError, ValueError):
        parsed = fallback
    return min(high, max(low, parsed))


def bounded_vector(value, fallback, low: float, high: float):
    source = value if isinstance(value, list) else fallback
    return tuple(
        bounded_number(source[index] if index < len(source) else fallback[index], fallback[index], low, high)
        for index in range(3)
    )


def sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def point_at(obj, target):
    direction = mathutils.Vector(target) - obj.location
    obj.rotation_euler = direction.to_track_quat("-Z", "Y").to_euler()


def mesh_metrics(obj):
    mesh = obj.data
    mesh.calc_loop_triangles()
    bm = bmesh.new()
    bm.from_mesh(mesh)
    boundary_edges = sum(1 for edge in bm.edges if edge.is_boundary)
    non_manifold_edges = sum(1 for edge in bm.edges if not edge.is_manifold)
    volume = abs(bm.calc_volume(signed=True)) if non_manifold_edges == 0 else None
    bm.free()
    corners = [obj.matrix_world @ mathutils.Vector(corner) for corner in obj.bound_box]
    minimum = [min(corner[index] for corner in corners) for index in range(3)]
    maximum = [max(corner[index] for corner in corners) for index in range(3)]
    dimensions = [maximum[index] - minimum[index] for index in range(3)]
    return {
        "vertices": len(mesh.vertices),
        "edges": len(mesh.edges),
        "triangles": len(mesh.loop_triangles),
        "boundaryEdges": boundary_edges,
        "nonManifoldEdges": non_manifold_edges,
        "manifold": non_manifold_edges == 0,
        "volumeCubicUnits": round(volume, 6) if volume is not None else None,
        "bounds": {
            "minimum": [round(value, 6) for value in minimum],
            "maximum": [round(value, 6) for value in maximum],
            "dimensions": [round(value, 6) for value in dimensions],
        },
    }


def visual_material():
    mat = bpy.data.materials.new("Solomon fabrication inspection material")
    mat.diffuse_color = (0.06, 0.48, 0.9, 1.0)
    mat.metallic = 0.28
    mat.roughness = 0.3
    mat.use_nodes = True
    shader = mat.node_tree.nodes.get("Principled BSDF") if mat.node_tree else None
    if shader:
        shader.inputs["Base Color"].default_value = (0.035, 0.42, 0.88, 1.0)
        shader.inputs["Metallic"].default_value = 0.3
        shader.inputs["Roughness"].default_value = 0.28
    return mat


def render_preview(obj, output: Path):
    metrics = mesh_metrics(obj)
    dims = metrics["bounds"]["dimensions"]
    extent = max(max(dims), 0.01)
    center = obj.matrix_world @ mathutils.Vector(obj.bound_box[0])
    corners = [obj.matrix_world @ mathutils.Vector(corner) for corner in obj.bound_box]
    center = sum(corners, mathutils.Vector()) / 8.0

    bpy.ops.mesh.primitive_plane_add(size=extent * 5.5, location=(center.x, center.y, metrics["bounds"]["minimum"][2] - extent * 0.015))
    ground = bpy.context.object
    ground.name = "Fabrication inspection ground"
    ground_mat = bpy.data.materials.new("Fabrication ground")
    ground_mat.diffuse_color = (0.012, 0.018, 0.03, 1.0)
    ground_mat.metallic = 0.3
    ground_mat.roughness = 0.18
    ground.data.materials.append(ground_mat)

    bpy.ops.object.light_add(type="AREA", location=(center.x + extent * 1.4, center.y - extent * 1.6, center.z + extent * 2.0))
    key = bpy.context.object
    key.data.energy = 3500 + extent * 140
    key.data.shape = "DISK"
    key.data.size = extent * 0.72
    key.data.color = (0.2, 0.55, 1.0)
    point_at(key, center)
    bpy.ops.object.light_add(type="AREA", location=(center.x - extent * 1.5, center.y + extent * 0.8, center.z + extent * 1.1))
    fill = bpy.context.object
    fill.data.energy = 2400 + extent * 90
    fill.data.size = extent * 0.65
    fill.data.color = (1.0, 0.25, 0.08)
    point_at(fill, center)
    bpy.ops.object.light_add(type="SUN", location=(center.x, center.y, center.z + extent * 2.0))
    sun = bpy.context.object
    sun.data.energy = 2.0
    sun.data.color = (0.3, 0.48, 1.0)
    sun.rotation_euler = (math.radians(28), math.radians(-18), math.radians(24))

    bpy.ops.object.camera_add(location=(center.x + extent * 1.65, center.y - extent * 2.05, center.z + extent * 1.35))
    camera = bpy.context.object
    point_at(camera, center)
    camera.data.lens = 58
    bpy.context.scene.camera = camera

    world = bpy.context.scene.world or bpy.data.worlds.new("Fabrication world")
    bpy.context.scene.world = world
    world.color = (0.003, 0.007, 0.018)
    scene = bpy.context.scene
    scene.render.engine = "BLENDER_EEVEE"
    scene.render.resolution_x = 960
    scene.render.resolution_y = 720
    scene.render.resolution_percentage = 100
    scene.render.image_settings.file_format = "PNG"
    scene.render.filepath = str(output)
    try:
        scene.view_settings.look = "AgX - Medium High Contrast"
    except TypeError:
        pass
    bpy.ops.render.render(write_still=True)
    bpy.data.objects.remove(ground, do_unlink=True)
    bpy.data.objects.remove(key, do_unlink=True)
    bpy.data.objects.remove(fill, do_unlink=True)
    bpy.data.objects.remove(sun, do_unlink=True)
    bpy.data.objects.remove(camera, do_unlink=True)


def main():
    argv = sys.argv[sys.argv.index("--") + 1 :] if "--" in sys.argv else []
    parser = argparse.ArgumentParser()
    parser.add_argument("--request", required=True)
    args = parser.parse_args(argv)
    payload = json.loads(Path(args.request).read_text(encoding="utf-8"))
    source = Path(str(payload.get("source", ""))).resolve()
    output_dir = Path(str(payload.get("outputDir", ""))).resolve()
    if source.suffix.lower() != ".stl" or not source.is_file():
        raise ValueError("SOURCE_MUST_BE_EXISTING_STL")
    if source.stat().st_size > 128 * 1024 * 1024:
        raise ValueError("SOURCE_STL_TOO_LARGE")
    output_dir.mkdir(parents=True, exist_ok=True)

    bpy.ops.object.select_all(action="SELECT")
    bpy.ops.object.delete(use_global=False)
    bpy.ops.wm.stl_import(filepath=str(source))
    imported = [obj for obj in bpy.context.selected_objects if obj.type == "MESH"]
    if not imported:
        raise ValueError("STL_IMPORT_PRODUCED_NO_MESH")
    if len(imported) > 1:
        bpy.context.view_layer.objects.active = imported[0]
        for obj in imported:
            obj.select_set(True)
        bpy.ops.object.join()
    obj = bpy.context.view_layer.objects.active or imported[0]
    obj.name = "Solomon imported fabrication model"
    obj.data.materials.append(visual_material())

    before = mesh_metrics(obj)
    before_preview = output_dir / "before.png"
    render_preview(obj, before_preview)

    transform = payload.get("transform") if isinstance(payload.get("transform"), dict) else {}
    scale = bounded_vector(transform.get("scale"), [1.0, 1.0, 1.0], 0.05, 20.0)
    rotate = bounded_vector(transform.get("rotateDegrees"), [0.0, 0.0, 0.0], -360.0, 360.0)
    translate = bounded_vector(transform.get("translate"), [0.0, 0.0, 0.0], -10000.0, 10000.0)
    obj.scale = scale
    obj.rotation_euler = tuple(math.radians(value) for value in rotate)
    obj.location = translate
    bpy.context.view_layer.objects.active = obj
    obj.select_set(True)
    # Blender 4.0's C++ STL importer leaves the imported mesh datablock with TWO users, and
    # transform_apply refuses multi-user data ("Cannot apply to a multi user"). Give the object
    # its own single-user copy first; the geometry is identical (the metrics below re-measure it).
    if obj.data.users > 1:
        obj.data = obj.data.copy()
    bpy.ops.object.transform_apply(location=True, rotation=True, scale=True)

    after = mesh_metrics(obj)
    after_preview = output_dir / "after.png"
    render_preview(obj, after_preview)
    modified = output_dir / "modified.stl"
    bpy.context.view_layer.objects.active = obj
    obj.select_set(True)
    # The native C++ exporter (wm.stl_export) landed in Blender 4.1; 4.0 and earlier ship only the
    # bundled io_mesh_stl add-on (export_mesh.stl). Use whichever this Blender actually has.
    # (bpy.ops.wm.<name> resolves lazily for ANY name, so hasattr() cannot tell; dir() lists real ops.)
    if "stl_export" in dir(bpy.ops.wm):
        bpy.ops.wm.stl_export(filepath=str(modified), export_selected_objects=True, ascii_format=False)
    else:
        bpy.ops.export_mesh.stl(filepath=str(modified), use_selection=True, ascii=False)
    if not modified.is_file() or modified.stat().st_size == 0:
        raise ValueError("STL_EXPORT_FAILED")

    print(json.dumps({
        "ok": True,
        "source": str(source),
        "sourceSha256": sha256(source),
        "before": before,
        "after": after,
        "transform": {"scale": scale, "rotateDegrees": rotate, "translate": translate},
        "artifacts": {
            "beforePreview": str(before_preview),
            "beforePreviewSha256": sha256(before_preview),
            "afterPreview": str(after_preview),
            "afterPreviewSha256": sha256(after_preview),
            "modifiedStl": str(modified),
            "modifiedStlSha256": sha256(modified),
        },
        "networkUsed": False,
    }))


if __name__ == "__main__":
    try:
        main()
    except Exception as error:
        print(json.dumps({"ok": False, "error": str(error)[:500], "networkUsed": False}))
        raise
