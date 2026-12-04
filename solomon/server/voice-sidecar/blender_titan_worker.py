#!/usr/bin/env python3
"""Bounded Blender worker for Solomon's locally owned Titan media lane.

This file is executed by Blender, never imported into the server process.  It
accepts only a small declarative scene schema and cannot execute caller code.
Network access is neither requested nor used.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import math
import os
import shutil
import subprocess
import sys
from pathlib import Path

import bpy
import mathutils


MAX_OBJECTS = 64
# The geo_city preset builds ONE lightweight prism per real OSM footprint (no per-object bpy.ops),
# so it carries a much higher ceiling than the generic MAX_OBJECTS primitive path — a real downtown
# view is hundreds of footprints, and capping at 64 is what made the first render look empty.
GEO_CITY_MAX_BUILDINGS = 4000
# One minute at the worker's fixed 24fps clock. Ordinary requests still default to short previews;
# this ceiling exists for the isolated authored-cinematic lane and remains strictly bounded.
MAX_FRAMES = 1440
# A texture bake is O(resolution^2) of GPU/CPU work per object; cap it so a
# scene-graph the caller controls can never ask for an unbounded bake. 4K is the
# ceiling the round-trip's re-bake pass targets.
MAX_BAKE_RESOLUTION = 4096
MAX_BAKE_SAMPLES = 256


def bounded_number(value, fallback: float, low: float, high: float) -> float:
    try:
        parsed = float(value)
    except (TypeError, ValueError):
        parsed = fallback
    return min(high, max(low, parsed))


def bounded_vector(value, fallback, low: float, high: float):
    source = value if isinstance(value, list) else fallback
    return tuple(bounded_number(source[index] if index < len(source) else fallback[index], fallback[index], low, high) for index in range(3))


def material(name: str, color, *, metallic=0.18, roughness=0.28, emission=None, emission_strength=0.0):
    mat = bpy.data.materials.new(name=name[:48])
    rgb = bounded_vector(color, [0.12, 0.55, 0.82], 0.0, 1.0)
    mat.diffuse_color = (*rgb, 1.0)
    mat.metallic = bounded_number(metallic, 0.18, 0.0, 1.0)
    mat.roughness = bounded_number(roughness, 0.28, 0.02, 1.0)
    mat.use_nodes = True
    shader = mat.node_tree.nodes.get("Principled BSDF") if mat.node_tree else None
    if shader:
        shader.inputs["Base Color"].default_value = (*rgb, 1.0)
        shader.inputs["Metallic"].default_value = mat.metallic
        shader.inputs["Roughness"].default_value = mat.roughness
        if emission is not None:
            glow = bounded_vector(emission, rgb, 0.0, 1.0)
            emission_input = shader.inputs.get("Emission Color") or shader.inputs.get("Emission")
            if emission_input:
                emission_input.default_value = (*glow, 1.0)
            strength_input = shader.inputs.get("Emission Strength")
            if strength_input:
                strength_input.default_value = bounded_number(emission_strength, 0.0, 0.0, 50.0)
    return mat


def add_primitive(kind, name, location, scale, mat, rotation=(0.0, 0.0, 0.0), vertices=48):
    if kind == "sphere":
        bpy.ops.mesh.primitive_uv_sphere_add(segments=vertices, ring_count=max(12, vertices // 2), location=location, rotation=rotation)
    elif kind == "cylinder":
        bpy.ops.mesh.primitive_cylinder_add(vertices=vertices, location=location, rotation=rotation)
    elif kind == "cone":
        bpy.ops.mesh.primitive_cone_add(vertices=vertices, location=location, rotation=rotation)
    elif kind == "torus":
        bpy.ops.mesh.primitive_torus_add(major_radius=1.0, minor_radius=0.12, major_segments=vertices, minor_segments=12, location=location, rotation=rotation)
    else:
        bpy.ops.mesh.primitive_cube_add(location=location, rotation=rotation)
    obj = bpy.context.object
    obj.name = name[:64]
    obj.scale = scale
    obj.data.materials.append(mat)
    if hasattr(obj.data, "polygons") and kind not in ("cube",):
        for polygon in obj.data.polygons:
            polygon.use_smooth = True
    if kind != "torus":
        bevel = obj.modifiers.new(name="Titan production bevel", type="BEVEL")
        bevel.width = min(scale) * 0.08
        bevel.segments = 3
    return obj


def point_at(obj, target):
    direction = mathutils.Vector(target) - obj.location
    obj.rotation_euler = direction.to_track_quat("-Z", "Y").to_euler()


def action_fcurves(obj):
    """Return keyframe curves across Blender's legacy and 4.4+/5.x layered Action APIs."""
    animation = getattr(obj, "animation_data", None)
    action = getattr(animation, "action", None)
    if action is None:
        return []
    legacy = getattr(action, "fcurves", None)
    if legacy is not None:
        return list(legacy)
    curves = []
    for layer in getattr(action, "layers", []):
        for strip in getattr(layer, "strips", []):
            for channelbag in getattr(strip, "channelbags", []):
                curves.extend(list(getattr(channelbag, "fcurves", [])))
    return curves


def build_noir_detective_scene(spec, frames: int):
    """Create a bounded authored procedural noir scene without caller code/assets."""
    revision = str(spec.get("revision", "base")).lower()
    warmer_clue = "amber" in revision or "warm" in revision
    closer_camera = "close" in revision or "focus" in revision

    asphalt = material("Wet asphalt", [0.018, 0.025, 0.04], metallic=0.55, roughness=0.12)
    coat = material("Detective charcoal coat", [0.025, 0.035, 0.055], metallic=0.05, roughness=0.38)
    skin = material("Detective face", [0.28, 0.16, 0.11], metallic=0.0, roughness=0.52)
    black = material("Noir black", [0.006, 0.008, 0.012], metallic=0.12, roughness=0.22)
    steel = material("Rain steel", [0.12, 0.18, 0.24], metallic=0.62, roughness=0.16)
    clue_color = [1.0, 0.2, 0.025] if warmer_clue else [0.96, 0.62, 0.04]
    clue = material("Evidence amber", clue_color, metallic=0.08, roughness=0.3, emission=clue_color, emission_strength=2.2)
    cyan = material("Cold city neon", [0.01, 0.35, 0.72], metallic=0.15, roughness=0.2, emission=[0.0, 0.42, 1.0], emission_strength=4.0)
    magenta = material("Distant magenta neon", [0.55, 0.015, 0.15], metallic=0.1, roughness=0.22, emission=[1.0, 0.015, 0.18], emission_strength=3.4)

    bpy.ops.mesh.primitive_plane_add(size=90, location=(0, 0, 0))
    bpy.context.object.name = "Rain-polished crime scene street"
    bpy.context.object.data.materials.append(asphalt)

    # Layered city canyon, deliberately asymmetric so the low camera reads as authored.
    building_count = 0
    for side in (-1, 1):
        for index in range(6):
            x = side * (7.5 + (index % 2) * 1.7)
            y = -15 + index * 6.0
            height = 8.0 + ((index * 7 + (1 if side > 0 else 3)) % 9)
            if "lower" in revision and side > 0 and index == 3:
                height *= 0.55
            facade = material(f"Facade {side} {index}", [0.018 + index * 0.004, 0.025, 0.045 + index * 0.006], metallic=0.2, roughness=0.42)
            add_primitive("cube", f"City building {side} {index}", (x, y, height / 2), (3.2, 2.5, height / 2), facade)
            sign_mat = cyan if (index + side) % 2 else magenta
            add_primitive("cube", f"Neon sign {side} {index}", (x - side * 3.24, y, 3.5 + index * 0.7), (0.04, 1.1, 0.18), sign_mat)
            building_count += 2

    # Detective: readable fedora, tilted head, long coat, legs, and upward gaze.
    add_primitive("cone", "Detective trench coat", (0.35, 0.5, 2.65), (1.05, 0.68, 2.0), coat)
    add_primitive("sphere", "Detective head looking skyward", (0.3, 0.42, 5.0), (0.52, 0.48, 0.62), skin, rotation=(math.radians(-24), 0, 0))
    add_primitive("cylinder", "Fedora crown", (0.30, 0.65, 5.58), (0.62, 0.57, 0.26), black, rotation=(math.radians(-15), 0, 0))
    add_primitive("cylinder", "Fedora brim", (0.30, 0.60, 5.42), (1.02, 0.82, 0.07), black, rotation=(math.radians(-15), 0, 0))
    add_primitive("cylinder", "Detective left leg", (-0.25, 0.42, 1.0), (0.27, 0.31, 1.35), black, rotation=(0, math.radians(-4), 0))
    add_primitive("cylinder", "Detective right leg", (0.65, 0.40, 1.0), (0.27, 0.31, 1.35), black, rotation=(0, math.radians(5), 0))
    add_primitive("cylinder", "Detective raised arm", (-0.72, 0.28, 3.35), (0.23, 0.23, 1.35), coat, rotation=(0, math.radians(-22), math.radians(-8)))

    # Abstract non-graphic victim silhouette and evidence markers.
    add_primitive("sphere", "Victim silhouette head", (3.15, 1.8, 0.22), (0.38, 0.38, 0.2), black)
    add_primitive("cube", "Victim silhouette body", (2.0, 1.72, 0.16), (1.15, 0.34, 0.12), black, rotation=(0, 0, math.radians(11)))
    for idx, pos in enumerate(((1.1, -0.55, 0.28), (2.7, 0.72, 0.28), (-1.35, 1.42, 0.28)), 1):
        add_primitive("cone", f"Evidence marker {idx}", pos, (0.28, 0.28, 0.34), clue)

    # Street lamp and practical light.
    add_primitive("cylinder", "Street lamp pole", (-4.6, 2.8, 3.5), (0.11, 0.11, 3.5), steel)
    add_primitive("sphere", "Street lamp glass", (-4.6, 2.8, 7.05), (0.5, 0.5, 0.65), clue)
    bpy.ops.object.light_add(type="AREA", location=(-4.2, 2.1, 6.5))
    lamp = bpy.context.object
    lamp.name = "Street lamp practical"
    lamp.data.energy = 1050
    lamp.data.color = tuple(clue_color)
    lamp.data.shape = "DISK"
    lamp.data.size = 3.5
    point_at(lamp, (0.5, 0.5, 1.0))

    # Rain streaks are geometry, so they appear in stills and survive GLB export.
    for index in range(96):
        x = ((index * 37) % 101) / 5.0 - 10.0
        y = ((index * 53) % 97) / 4.0 - 12.0
        z = 1.0 + ((index * 29) % 83) / 6.0
        length = 0.35 + (index % 5) * 0.11
        add_primitive("cylinder", f"Rain streak {index + 1}", (x, y, z), (0.012, 0.012, length), steel, rotation=(math.radians(-12), math.radians(4), 0), vertices=8)

    for index, (x, y, sx, sy) in enumerate(((-1.5, -0.7, 2.2, 0.8), (3.4, -2.0, 1.3, 0.55), (-4.0, 1.4, 1.0, 0.45))):
        add_primitive("cylinder", f"Reflective puddle {index + 1}", (x, y, 0.025), (sx, sy, 0.018), steel)

    bpy.ops.object.light_add(type="AREA", location=(1.2, -3.0, 9.5))
    key = bpy.context.object
    key.name = "Cold moon key"
    key.data.energy = 1800
    key.data.color = (0.12, 0.34, 1.0)
    key.data.shape = "DISK"
    key.data.size = 8.0
    point_at(key, (0.2, 0.5, 2.6))
    bpy.ops.object.light_add(type="AREA", location=(5.5, -1.0, 4.5))
    rim = bpy.context.object
    rim.name = "Neon rim"
    rim.data.energy = 1250
    rim.data.color = (0.95, 0.025, 0.22)
    rim.data.size = 5.0
    point_at(rim, (0.3, 0.5, 3.0))

    # A "close" voice revision tightens the composition without clipping the fedora/body.
    # The former -7.8 position put the camera inside the foreground figure and produced an
    # unusable abstract crop, which the visual qualification caught.
    camera_location = (0.0, -11.8, 3.25) if not closer_camera else (2.8, -12.4, 4.65)
    bpy.ops.object.camera_add(location=camera_location)
    camera = bpy.context.object
    camera.name = "Noir low-angle camera"
    bpy.context.scene.camera = camera
    point_at(camera, (0.25, 0.7, 4.1))
    camera.data.lens = 50 if not closer_camera else 58
    camera.data.dof.use_dof = True
    camera.data.dof.focus_object = bpy.data.objects.get("Detective head looking skyward")
    camera.data.dof.aperture_fstop = 2.8
    return building_count + 111


def add_object(item, index: int):
    """Ingest one scene-graph node into a real Blender object.

    The node schema is the SAME compact shape Solomon's spatial scene graph and
    CodeGen geometry emit: kind, position, scale, rotation, name, and material
    fields (color/metallic/roughness/emissive).  Everything is bounded, so a
    caller-supplied graph can never drive Blender out of range.
    """
    kind = str(item.get("kind", "cube")).lower()
    location = bounded_vector(item.get("position"), [float(index % 6) * 2.2 - 5.5, float(index // 6) * 2.2 - 1.0, 1.0], -50.0, 50.0)
    scale = bounded_vector(item.get("scale"), [1.0, 1.0, 1.0], 0.05, 10.0)
    rotation = tuple(math.radians(a) for a in bounded_vector(item.get("rotationDeg"), [0.0, 0.0, 0.0], -360.0, 360.0))
    if kind == "sphere":
        bpy.ops.mesh.primitive_uv_sphere_add(segments=24, ring_count=12, location=location, rotation=rotation)
    elif kind == "cylinder":
        bpy.ops.mesh.primitive_cylinder_add(vertices=32, location=location, rotation=rotation)
    elif kind == "cone":
        bpy.ops.mesh.primitive_cone_add(vertices=32, location=location, rotation=rotation)
    elif kind == "torus":
        bpy.ops.mesh.primitive_torus_add(major_radius=1.0, minor_radius=0.28, location=location, rotation=rotation)
    else:
        bpy.ops.mesh.primitive_cube_add(location=location, rotation=rotation)
    obj = bpy.context.object
    obj.name = str(item.get("name", f"Titan object {index + 1}"))[:64]
    obj.scale = scale
    emissive = item.get("emissive")
    obj.data.materials.append(material(
        f"Titan material {index + 1}",
        item.get("color"),
        metallic=item.get("metallic", 0.18),
        roughness=item.get("roughness", 0.28),
        emission=item.get("color") if emissive else None,
        emission_strength=bounded_number(item.get("emissionStrength"), 2.0, 0.0, 50.0) if emissive else 0.0,
    ))
    if hasattr(obj.data, "polygons") and kind != "cube":
        for polygon in obj.data.polygons:
            polygon.use_smooth = True
    bevel = obj.modifiers.new(name="Titan production bevel", type="BEVEL")
    bevel.width = 0.06
    bevel.segments = 3
    return obj


def add_prism(name, footprint, height, mat):
    """Extrude a real 2-D footprint polygon into a solid prism (bottom ring at z=0, top at z=height),
    the construction-first primitive for a real building — its TRUE silhouette, not a bounding box.
    Built with from_pydata (no per-object bpy.ops) so hundreds render cheaply on 8 GB, with outward
    normals recalculated so daylight shading reads correctly."""
    pts = [(float(p[0]), float(p[1])) for p in footprint if isinstance(p, (list, tuple)) and len(p) >= 2]
    ring = []
    for p in pts:
        if not ring or abs(ring[-1][0] - p[0]) > 1e-6 or abs(ring[-1][1] - p[1]) > 1e-6:
            ring.append(p)
    if len(ring) >= 2 and abs(ring[0][0] - ring[-1][0]) < 1e-6 and abs(ring[0][1] - ring[-1][1]) < 1e-6:
        ring.pop()
    n = len(ring)
    if n < 3:
        return None
    h = max(0.05, float(height))
    verts = [(x, y, 0.0) for (x, y) in ring] + [(x, y, h) for (x, y) in ring]
    faces = [tuple(range(n - 1, -1, -1)), tuple(range(n, 2 * n))]
    for i in range(n):
        j = (i + 1) % n
        faces.append((i, j, n + j, n + i))
    mesh = bpy.data.meshes.new(name[:60])
    mesh.from_pydata(verts, [], faces)
    mesh.validate(clean_customdata=False)
    import bmesh
    bm = bmesh.new()
    bm.from_mesh(mesh)
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    bm.to_mesh(mesh)
    bm.free()
    mesh.update()
    obj = bpy.data.objects.new(name[:60], mesh)
    bpy.context.collection.objects.link(obj)
    obj.data.materials.append(mat)
    return obj


def add_roads(name, roads, z, mat):
    """Render the WHOLE street network as ONE merged flat-ribbon mesh: every road kept at full
    geometry (quality), a single object + material (low compute). Each segment becomes a width-offset
    quad on the ground; winding yields an upward normal so daylight reads it correctly."""
    verts = []
    faces = []
    for r in roads:
        if not isinstance(r, dict):
            continue
        poly = r.get("polyline")
        if not isinstance(poly, list) or len(poly) < 2:
            continue
        half = max(0.03, float(bounded_number(r.get("widthUnits"), 0.1, 0.03, 20.0)) / 2.0)
        pts = [(float(p[0]), float(p[1])) for p in poly if isinstance(p, (list, tuple)) and len(p) >= 2]
        for i in range(len(pts) - 1):
            x0, y0 = pts[i]
            x1, y1 = pts[i + 1]
            dx = x1 - x0
            dy = y1 - y0
            length = math.hypot(dx, dy)
            if length < 1e-6:
                continue
            nx = -dy / length * half
            ny = dx / length * half
            base = len(verts)
            verts.append((x0 + nx, y0 + ny, z))
            verts.append((x0 - nx, y0 - ny, z))
            verts.append((x1 - nx, y1 - ny, z))
            verts.append((x1 + nx, y1 + ny, z))
            faces.append((base, base + 1, base + 2, base + 3))
    if not faces:
        return 0
    mesh = bpy.data.meshes.new(name[:60])
    mesh.from_pydata(verts, [], faces)
    mesh.update()
    obj = bpy.data.objects.new(name[:60], mesh)
    bpy.context.collection.objects.link(obj)
    obj.data.materials.append(mat)
    return len(faces)


# ── REAL LIBRARY MESH PLACEMENT ───────────────────────────────────────────────────────────────────
# A prism gives a footprint's TRUE silhouette but no architectural detail. When a building carries an
# `assetPath` (assigned by render-asset-placement from Solomon's acquired/authored library), place that
# real mesh instead. Each UNIQUE path is imported ONCE and joined to a single mesh datablock; every
# building that uses it becomes a shared-data INSTANCE (one import + one mesh in memory, N cheap
# instances) — the construction-first "lower compute, same quality" move. The instance is fitted to the
# footprint bbox (x,y) and the building's real height (z) and set base-on-ground. Fail-safe: any import
# or geometry problem returns None and the caller falls back to the prism (never a missing building).

_ASSET_TEMPLATE_CACHE = {}  # path -> (mesh_datablock | None, (dx, dy, dz) | None, (cx0, cy0, minz0) | None)


def _footprint_bbox(footprint):
    xs = [float(p[0]) for p in footprint if isinstance(p, (list, tuple)) and len(p) >= 2]
    ys = [float(p[1]) for p in footprint if isinstance(p, (list, tuple)) and len(p) >= 2]
    if len(xs) < 2:
        return None
    return (min(xs), min(ys), max(xs), max(ys))


def _load_asset_template(path):
    """Import a .glb ONCE, join to a single mesh datablock, and return (mesh, (dx,dy,dz), (cx0,cy0,minz0))
    where the dims + local bbox anchor let each instance be fitted and grounded without rotation. Cached;
    a failure caches (None, None, None) so a bad path is never retried per building."""
    if path in _ASSET_TEMPLATE_CACHE:
        return _ASSET_TEMPLATE_CACHE[path]
    result = (None, None, None)
    try:
        src = Path(path).resolve()
        if src.exists():
            before = set(bpy.data.objects)
            bpy.ops.import_scene.gltf(filepath=str(src))
            imported = [o for o in bpy.data.objects if o not in before]
            meshes = [o for o in imported if o.type == "MESH"]
            if meshes:
                bpy.ops.object.select_all(action="DESELECT")
                for o in meshes:
                    o.select_set(True)
                bpy.context.view_layer.objects.active = meshes[0]
                if len(meshes) > 1:
                    bpy.ops.object.join()
                obj = bpy.context.view_layer.objects.active
                obj.rotation_euler = (0.0, 0.0, 0.0)
                bpy.ops.object.transform_apply(location=True, rotation=True, scale=True)
                bpy.context.view_layer.update()
                dm = obj.dimensions
                dims = (max(1e-4, dm.x), max(1e-4, dm.y), max(1e-4, dm.z))
                bb = [tuple(c) for c in obj.bound_box]  # local == world (transforms applied)
                lx = [c[0] for c in bb]; ly = [c[1] for c in bb]; lz = [c[2] for c in bb]
                anchor = ((min(lx) + max(lx)) / 2.0, (min(ly) + max(ly)) / 2.0, min(lz))
                mesh = obj.data
                mesh.use_fake_user = True  # keep the datablock alive after the template object is removed
                result = (mesh, dims, anchor)
            for o in list(imported):  # remove template + any imported empties/lights; instances re-use data
                try:
                    bpy.data.objects.remove(o, do_unlink=True)
                except Exception:
                    pass
    except Exception:
        result = (None, None, None)
    _ASSET_TEMPLATE_CACHE[path] = result
    return result


def add_asset_building(name, asset_path, footprint, height):
    """Place a real library mesh on a footprint as a shared-data instance — fitted to the footprint bbox
    (x,y) and real height (z), base on the ground plane. Returns the object, or None to fall back to a
    prism. Non-uniform fit: the detail mesh stretches to fill the plot and hit the true height (an honest
    approximation — the skyline height and plot are exact; the mesh's own proportions bend to match)."""
    mesh, dims, anchor = _load_asset_template(asset_path)
    if mesh is None:
        return None
    bbox = _footprint_bbox(footprint)
    if bbox is None:
        return None
    minx, miny, maxx, maxy = bbox
    w = max(0.5, maxx - minx)
    d = max(0.5, maxy - miny)
    h = max(0.1, float(height))
    sx = w / dims[0]; sy = d / dims[1]; sz = h / dims[2]
    obj = bpy.data.objects.new(name[:60], mesh)  # shares mesh data with the template (low memory)
    bpy.context.collection.objects.link(obj)
    obj.scale = (sx, sy, sz)
    # Center the (scaled) mesh on the footprint bbox center and drop its base to z=0 using the anchor.
    cx = (minx + maxx) / 2.0; cy = (miny + maxy) / 2.0
    obj.location = (cx - sx * anchor[0], cy - sy * anchor[1], -sz * anchor[2])
    return obj


def _mat_from_colmajor(c):
    from mathutils import Matrix
    return Matrix((
        (c[0], c[4], c[8], c[12]),
        (c[1], c[5], c[9], c[13]),
        (c[2], c[6], c[10], c[14]),
        (c[3], c[7], c[11], c[15]),
    ))


def place_tile(asset_path, matrix):
    """Place a streamed 3D-Tiles mesh (a .glb) by its recentered world matrix — co-registered in the same
    real-metre frame as the OSM footprints. Returns (obj, translation) or (None, None)."""
    try:
        src = Path(asset_path).resolve()
        if not src.exists():
            return None, None
        before = set(bpy.data.objects)
        bpy.ops.import_scene.gltf(filepath=str(src))
        imported = [o for o in bpy.data.objects if o not in before]
        meshes = [o for o in imported if o.type == "MESH"]
        non_mesh = [o for o in imported if o.type != "MESH"]
        if not meshes:
            for o in imported:
                try: bpy.data.objects.remove(o, do_unlink=True)
                except Exception: pass
            return None, None
        bpy.ops.object.select_all(action="DESELECT")
        for o in meshes:
            o.select_set(True)
        bpy.context.view_layer.objects.active = meshes[0]
        if len(meshes) > 1:
            bpy.ops.object.join()
        obj = bpy.context.view_layer.objects.active
        for o in non_mesh:
            try: bpy.data.objects.remove(o, do_unlink=True)
            except Exception: pass
        if isinstance(matrix, (list, tuple)) and len(matrix) == 16:
            obj.matrix_world = _mat_from_colmajor(matrix)
        return obj, (obj.matrix_world.translation.x, obj.matrix_world.translation.y)
    except Exception:
        return None, None


def build_geo_city_scene(spec, frames: int):
    """Construction-first render of a REAL place: place a real library mesh (or extrude a prism fallback)
    on each OSM footprint at its real height, lay a ground plane, light it as daylight, and frame an
    aerial establishing camera on the WHOLE city (deep focus) so it reads as a place, not scattered boxes.
    An optional `tiles` list (streamed 3D-Tiles .glb + recentered world matrix) is placed in the SAME
    real-metre frame, so real photogrammetry sits alongside the constructed footprints."""
    buildings = spec.get("buildings") if isinstance(spec, dict) else None
    if not isinstance(buildings, list):
        buildings = []

    # Daytime sky (overrides the dark default world set before the preset dispatch).
    world = bpy.context.scene.world or bpy.data.worlds.new("Geo city world")
    bpy.context.scene.world = world
    world.use_nodes = True
    bg = world.node_tree.nodes.get("Background") if world.node_tree else None
    if bg:
        bg.inputs["Color"].default_value = (0.45, 0.57, 0.74, 1.0)
        bg.inputs["Strength"].default_value = 1.1

    minx = miny = 1.0e9
    maxx = maxy = -1.0e9
    maxh = 0.1
    built = 0
    for index, b in enumerate(buildings[:GEO_CITY_MAX_BUILDINGS]):
        if not isinstance(b, dict):
            continue
        footprint = b.get("footprint")
        if not isinstance(footprint, list):
            continue
        height = bounded_number(b.get("height"), 1.0, 0.05, 200.0)
        # Prefer a REAL library mesh (its own materials + detail) fitted to this footprint; the prism is
        # the honest fallback when no asset is assigned or its import fails — never a missing building.
        obj = None
        asset_path = b.get("assetPath")
        if isinstance(asset_path, str) and asset_path:
            obj = add_asset_building("Building %d" % index, asset_path, footprint, height)
        if obj is None:
            # Per-building PBR material (glass towers metallic+smooth, concrete/brick matte) so the prism
            # city still reads with real material variety rather than one white clay.
            mat = material(
                "Facade %d" % index,
                b.get("color"),
                metallic=bounded_number(b.get("metallic"), 0.05, 0.0, 1.0),
                roughness=bounded_number(b.get("roughness"), 0.62, 0.02, 1.0),
            )
            obj = add_prism("Building %d" % index, footprint, height, mat)
        if obj is None:
            continue
        built += 1
        maxh = max(maxh, height)
        for p in footprint:
            if isinstance(p, (list, tuple)) and len(p) >= 2:
                minx = min(minx, float(p[0])); maxx = max(maxx, float(p[0]))
                miny = min(miny, float(p[1])); maxy = max(maxy, float(p[1]))

    # Streamed 3D-Tiles meshes (real photogrammetry), placed in the SAME real-metre frame by their
    # recentered world matrix — co-registered with the footprints. Each extends the framing bounds.
    tiles = spec.get("tiles") if isinstance(spec, dict) else None
    placed_tiles = 0
    if isinstance(tiles, list):
        for tindex, t in enumerate(tiles[:GEO_CITY_MAX_BUILDINGS]):
            if not isinstance(t, dict):
                continue
            obj, tr = place_tile(t.get("assetPath"), t.get("matrix"))
            if obj is None:
                continue
            placed_tiles += 1
            if tr is not None:
                minx = min(minx, tr[0]); maxx = max(maxx, tr[0])
                miny = min(miny, tr[1]); maxy = max(maxy, tr[1])

    if built == 0 and placed_tiles == 0:
        minx = miny = -10.0
        maxx = maxy = 10.0
    elif not (minx < maxx):
        minx -= 20.0; maxx += 20.0; miny -= 20.0; maxy += 20.0

    cx = (minx + maxx) / 2.0
    cy = (miny + maxy) / 2.0
    extent = max(maxx - minx, maxy - miny, 4.0) / 2.0

    bpy.ops.mesh.primitive_plane_add(size=extent * 2.6, location=(cx, cy, 0.0))
    ground = bpy.context.object
    ground.name = "Geo city ground"
    # Mid warm-concrete ground so the dark asphalt street ribbons read as a street grid against it.
    ground.data.materials.append(material("Geo ground", [0.30, 0.29, 0.26], metallic=0.0, roughness=0.95))

    # Streets: the whole network as one dark asphalt ribbon mesh, laid just above the ground plane.
    roads = spec.get("roads") if isinstance(spec, dict) else None
    if isinstance(roads, list) and roads:
        add_roads("Geo city streets", roads, 0.03, material("Geo asphalt", [0.06, 0.06, 0.07], metallic=0.0, roughness=0.9))

    # Daylight sun (readable height shadows) + a soft sky-toned fill.
    bpy.ops.object.light_add(type="SUN", location=(cx + extent, cy - extent, extent * 2.0 + maxh))
    sun = bpy.context.object
    sun.data.energy = 4.2
    sun.data.angle = math.radians(1.5)
    sun.rotation_euler = (math.radians(52), math.radians(8), math.radians(35))
    bpy.ops.object.light_add(type="AREA", location=(cx - extent, cy + extent, extent + maxh + 4.0))
    fill = bpy.context.object
    fill.data.energy = max(400.0, extent * extent * 5.0)
    fill.data.size = max(4.0, extent)
    fill.data.color = (0.72, 0.82, 1.0)

    # Aerial 3/4 establishing camera, framed to the whole city. Deep focus (no DOF): the far towers
    # must stay sharp, unlike the generic cinematic camera that blurred everything past the focus plane.
    target = bpy.data.objects.new("Geo city target", None)
    target.location = (cx, cy, maxh * 0.35)
    bpy.context.collection.objects.link(target)
    dist = extent * 2.7 + maxh
    bpy.ops.object.camera_add(location=(cx + dist * 0.55, cy - dist * 0.85, dist * 0.7 + maxh))
    camera = bpy.context.object
    bpy.context.scene.camera = camera
    camera.data.lens = 30
    camera.data.clip_end = max(1000.0, dist * 6.0)
    camera.data.dof.use_dof = False
    constraint = camera.constraints.new(type="TRACK_TO")
    constraint.target = target
    constraint.track_axis = "TRACK_NEGATIVE_Z"
    constraint.up_axis = "UP_Y"
    return built


def _football_materials():
    """The football's pebbled leather (noise-bumped), painted white and deep seam materials."""
    leather = material("Pebbled brown leather", [0.20, 0.05, 0.02], metallic=0.0, roughness=0.52)
    shader = leather.node_tree.nodes.get("Principled BSDF") if leather.node_tree else None
    if shader and leather.node_tree:
        noise = leather.node_tree.nodes.new("ShaderNodeTexNoise")
        noise.inputs["Scale"].default_value = 96.0
        noise.inputs["Detail"].default_value = 4.0
        noise.inputs["Roughness"].default_value = 0.75
        bump = leather.node_tree.nodes.new("ShaderNodeBump")
        bump.inputs["Strength"].default_value = 0.32
        bump.inputs["Distance"].default_value = 0.04
        leather.node_tree.links.new(noise.outputs["Fac"], bump.inputs["Height"])
        leather.node_tree.links.new(bump.outputs["Normal"], shader.inputs["Normal"])
    white = material("Painted white leather", [0.86, 0.83, 0.74], metallic=0.0, roughness=0.4)
    dark = material("Deep seam", [0.02, 0.01, 0.005], metallic=0.0, roughness=0.65)
    return leather, white, dark


def _football_body(leather, white, dark, center=(0.0, 0.0, 1.21), s=1.0):
    """A regulation prolate spheroid (~1.7:1) with end bands, a crown seam that follows the surface and
    eight cross-laces seated ON the crown. center/s place and scale it; the product preset uses the
    defaults (ball resting on the floor at the origin). Returns (objects, lace count)."""
    import bmesh

    cx, cy, cz = center
    # Reference proportions: half-length a, mid radius r -> 2a / 2r = 1.71 (regulation-like).
    a = 2.05 * s
    r = 1.20 * s
    made = []
    bpy.ops.mesh.primitive_uv_sphere_add(segments=128, ring_count=72, location=(cx, cy, cz))
    ball = bpy.context.object
    ball.name = "Regulation football"
    # Scale the unit sphere into a true prolate spheroid on the mesh (baked, so surface
    # positions can be computed analytically for seating the seam and laces).
    bm = bmesh.new()
    bm.from_mesh(ball.data)
    for v in bm.verts:
        v.co.x *= a
        v.co.y *= r
        v.co.z *= r
    bm.to_mesh(ball.data)
    bm.free()
    ball.data.materials.append(leather)
    for polygon in ball.data.polygons:
        polygon.use_smooth = True
    bevel = ball.modifiers.new(name="Leather edge softness", type="BEVEL")
    bevel.width = 0.02 * s
    bevel.segments = 3
    made.append(ball)

    def crown_z(x):
        # Height of the top crown (y = 0) of the ellipsoid at length-position x (relative to the centre).
        t = max(0.0, 1.0 - (x / a) ** 2)
        return cz + r * math.sqrt(t)

    # Painted end bands, each sized to the ball's cross-section radius at its station.
    for bx in (-1.16 * s, 1.16 * s):
        rad = r * math.sqrt(max(0.05, 1.0 - (bx / a) ** 2))
        bpy.ops.mesh.primitive_torus_add(major_radius=rad, minor_radius=0.05 * s, major_segments=96, minor_segments=16,
                                         location=(cx + bx, cy, cz), rotation=(0.0, math.radians(90), 0.0))
        band = bpy.context.object
        band.name = "White end band"
        band.data.materials.append(white)
        made.append(band)

    # Crown seam: a thin dark ribbon that FOLLOWS the crown curvature (the seam the
    # laces bridge), built as a seated quad strip rather than a floating bar.
    seam_verts = []
    seam_faces = []
    seam_half = 0.05 * s
    steps = 26
    for i in range(steps + 1):
        sx = -0.66 * s + i * (1.32 * s / steps)
        sz = crown_z(sx) + 0.006 * s
        base = len(seam_verts)
        seam_verts.append((cx + sx, cy - seam_half, sz))
        seam_verts.append((cx + sx, cy + seam_half, sz))
        if i > 0:
            seam_faces.append((base - 2, base - 1, base + 1, base))
    seam_mesh = bpy.data.meshes.new("Crown seam")
    seam_mesh.from_pydata(seam_verts, [], seam_faces)
    seam_mesh.update()
    seam = bpy.data.objects.new("Raised crown seam", seam_mesh)
    bpy.context.collection.objects.link(seam)
    seam.data.materials.append(dark)
    made.append(seam)

    # Eight white cross-laces, each seated ON the crown and slightly proud, crossing
    # the seam perpendicular to the long axis — the classic lace pattern.
    laces = 0
    for i in range(8):
        lx = -0.56 * s + i * (1.12 * s / 7.0)
        lz = crown_z(lx) + 0.022 * s
        bpy.ops.mesh.primitive_cylinder_add(vertices=24, radius=0.028 * s, depth=0.17 * s,
                                            location=(cx + lx, cy, lz), rotation=(math.radians(90), 0.0, 0.0))
        lace = bpy.context.object
        lace.name = "Lace %02d" % (i + 1)
        lace.data.materials.append(white)
        for p in lace.data.polygons:
            p.use_smooth = True
        lb = lace.modifiers.new("Lace round", "BEVEL")
        lb.width = 0.013 * s
        lb.segments = 3
        laces += 1
        made.append(lace)
    return made, laces


def build_football_product_scene(spec, frames: int):
    """Bounded local product still: a regulation prolate spheroid (~1.7:1) with a
    pebbled-leather grain, painted end bands, a crown seam that follows the surface,
    and eight white cross-laces seated ON the curved crown (not floating), lit as a
    studio hero.

    Geometry, leather grain, seams, laces, lighting, and camera are authored in
    Blender. No diffusion model, downloaded asset, or network source is involved.
    """
    leather, white, dark = _football_materials()
    floor_mat = material("Studio charcoal", [0.02, 0.024, 0.032], metallic=0.1, roughness=0.28)
    r = 1.20
    ball_z = r + 0.01
    _made, laces = _football_body(leather, white, dark, center=(0.0, 0.0, ball_z))

    bpy.ops.mesh.primitive_plane_add(size=40, location=(0.0, 0.0, 0.0))
    floor = bpy.context.object
    floor.name = "Product studio floor"
    floor.data.materials.append(floor_mat)

    world = bpy.context.scene.world
    bg = world.node_tree.nodes.get("Background") if world and world.node_tree else None
    if bg:
        bg.inputs["Color"].default_value = (0.02, 0.026, 0.038, 1.0)
        bg.inputs["Strength"].default_value = 0.55
    try:
        bpy.context.scene.eevee.use_raytracing = True
    except Exception:
        pass

    # Studio lighting: warm soft KEY front-left, cool FILL right, cool RIM behind,
    # and a broad overhead softbox for a clean leather highlight.
    for location, energy, size, color in (
        ((-5.0, -4.5, 6.5), 1800.0, 4.5, (1.0, 0.86, 0.7)),
        ((5.2, -1.5, 4.2), 900.0, 4.0, (0.72, 0.82, 1.0)),
        ((-0.5, 5.5, 6.0), 1600.0, 3.5, (0.85, 0.92, 1.0)),
        ((0.0, -1.0, 8.5), 1300.0, 6.0, (1.0, 0.97, 0.92)),
    ):
        bpy.ops.object.light_add(type="AREA", location=location)
        light = bpy.context.object
        light.data.energy = energy
        light.data.size = size
        light.data.color = color
        point_at(light, (0.0, 0.0, ball_z))

    target = bpy.data.objects.new("Football focus", None)
    target.location = (0.0, 0.0, ball_z + 0.05)
    bpy.context.collection.objects.link(target)
    # Hero 3/4 view from slightly above so the laced crown faces the camera, whole ball framed.
    bpy.ops.object.camera_add(location=(3.4, -6.6, 4.7))
    camera = bpy.context.object
    bpy.context.scene.camera = camera
    point_at(camera, target.location)
    camera.data.lens = 56
    camera.data.dof.use_dof = True
    camera.data.dof.focus_object = target
    camera.data.dof.aperture_fstop = 5.0
    return 4 + laces


# ── HARD-SURFACE VEHICLE HELPERS ────────────────────────────────────────────────────────────────
# Reference-first car modeling. The body and cabin are LOFTED from ordered cross-section stations at
# real proportions (≈4.6 m × 1.95 m × 1.40 m, wheelbase ≈2.9 m, wheels r≈0.37 m). Lofting authors the
# silhouette — long hood → raked windshield → distinct narrower cabin → sloped tail — instead of
# stacking ellipsoids. A supporting bevel plus a subdivision surface keeps curvature crisp; wheel
# arches are boolean-cut so each wheel seats in a real well touching the ground.


def _superellipse_ring(x, half_w, z_bot, z_top, segments=24, squareness=0.5):
    """One closed cross-section ring (Y-Z plane at position x) as ordered verts. A superellipse yields
    a rounded-rectangle car section — flat-ish sides/roof, rounded corners — that lofts and subsurfs
    cleanly. `squareness` is the exponent (≈0.5 rounded rectangle, →1 pure ellipse)."""
    cz = 0.5 * (z_bot + z_top)
    hh = 0.5 * (z_top - z_bot)
    ring = []
    for i in range(segments):
        t = 2.0 * math.pi * (i / segments)
        c = math.cos(t)
        s = math.sin(t)
        y = half_w * math.copysign(abs(c) ** squareness, c)
        z = hh * math.copysign(abs(s) ** squareness, s)
        ring.append((x, y, cz + z))
    return ring


def _loft_solid(name, stations, mat, segments=24, squareness=0.5):
    """Loft a closed solid from ordered (x, half_w, z_bot, z_top) stations: consecutive rings bridged
    with quads (subsurf-friendly), both ends capped, normals recalculated outward. Returns the object
    with the material assigned and smooth shading flagged (modifiers are added by the caller)."""
    import bmesh
    rings = [_superellipse_ring(s[0], s[1], s[2], s[3], segments, squareness) for s in stations]
    verts = []
    for ring in rings:
        verts.extend(ring)
    faces = []
    n = len(rings)
    for k in range(n - 1):
        a = k * segments
        b = (k + 1) * segments
        for i in range(segments):
            j = (i + 1) % segments
            faces.append((a + i, a + j, b + j, b + i))
    faces.append(tuple(range(segments - 1, -1, -1)))                 # rear cap
    faces.append(tuple(range((n - 1) * segments, n * segments)))     # front cap
    mesh = bpy.data.meshes.new(name[:60])
    mesh.from_pydata(verts, [], faces)
    mesh.validate(clean_customdata=False)
    bm = bmesh.new()
    bm.from_mesh(mesh)
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    bm.to_mesh(mesh)
    bm.free()
    mesh.update()
    obj = bpy.data.objects.new(name[:60], mesh)
    bpy.context.collection.objects.link(obj)
    obj.data.materials.append(mat)
    for poly in obj.data.polygons:
        poly.use_smooth = True
    return obj


def _shade_smooth_auto(obj, angle_deg=40.0):
    """Smooth-shade an object and (where the operator exists) apply auto-smooth so subsurf curvature
    stays soft while genuinely sharp creases keep their edge."""
    bpy.ops.object.select_all(action="DESELECT")
    obj.select_set(True)
    bpy.context.view_layer.objects.active = obj
    try:
        bpy.ops.object.shade_smooth()
    except Exception:
        pass
    try:
        bpy.ops.object.shade_auto_smooth(angle=math.radians(angle_deg))
    except Exception:
        pass


def _arch_cutter(name, axles, y_track, radius, half_len, z_center):
    """One mesh holding a wheel-arch cutter cylinder (axis along Y) over each of the four wheels, for a
    single boolean DIFFERENCE that carves recessed wells into the lower body (never through its
    centre). Returned object is hidden from render but still drives the boolean modifier."""
    import bmesh
    bm = bmesh.new()
    seg = 28
    for ax in axles:
        for sy in (y_track, -y_track):
            ring0 = []
            ring1 = []
            for i in range(seg):
                t = 2.0 * math.pi * (i / seg)
                cx = ax + radius * math.cos(t)
                cz = z_center + radius * math.sin(t)
                ring0.append(bm.verts.new((cx, sy - half_len, cz)))
                ring1.append(bm.verts.new((cx, sy + half_len, cz)))
            for i in range(seg):
                j = (i + 1) % seg
                bm.faces.new((ring0[i], ring0[j], ring1[j], ring1[i]))
            bm.faces.new(tuple(reversed(ring0)))
            bm.faces.new(ring1)
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    mesh = bpy.data.meshes.new(name[:60])
    bm.to_mesh(mesh)
    bm.free()
    obj = bpy.data.objects.new(name[:60], mesh)
    bpy.context.collection.objects.link(obj)
    obj.hide_render = True
    return obj


def _add_wheel(x, y, radius, width, tire_mat, rim_mat, hub_mat):
    """A seated wheel: matte tire with rounded shoulders, a chrome barrel seen through the tire, an
    outboard face plate, a hub, and a five-spoke alloy star. Centre at z=radius so it touches ground.
    Returns the number of objects created."""
    built = 0
    sign = 1.0 if y >= 0 else -1.0
    cz = radius
    bpy.ops.mesh.primitive_cylinder_add(vertices=64, radius=radius, depth=width, location=(x, y, cz), rotation=(math.radians(90), 0.0, 0.0))
    tire = bpy.context.object
    tire.name = "Performance tire"
    tire.data.materials.append(tire_mat)
    for p in tire.data.polygons:
        p.use_smooth = True
    shoulder = tire.modifiers.new("Tire shoulder", "BEVEL")
    shoulder.width = min(0.1, width * 0.42)
    shoulder.segments = 4
    shoulder.limit_method = "ANGLE"
    shoulder.angle_limit = math.radians(34)
    built += 1
    bpy.ops.mesh.primitive_cylinder_add(vertices=48, radius=radius * 0.64, depth=width * 0.96, location=(x, y, cz), rotation=(math.radians(90), 0.0, 0.0))
    barrel = bpy.context.object
    barrel.name = "Rim barrel"
    barrel.data.materials.append(rim_mat)
    for p in barrel.data.polygons:
        p.use_smooth = True
    built += 1
    face_y = y + sign * (width * 0.5 - 0.02)
    bpy.ops.mesh.primitive_cylinder_add(vertices=48, radius=radius * 0.64, depth=0.03, location=(x, face_y, cz), rotation=(math.radians(90), 0.0, 0.0))
    face = bpy.context.object
    face.name = "Rim face"
    face.data.materials.append(rim_mat)
    for p in face.data.polygons:
        p.use_smooth = True
    built += 1
    bpy.ops.mesh.primitive_cylinder_add(vertices=20, radius=radius * 0.15, depth=0.06, location=(x, face_y + sign * 0.02, cz), rotation=(math.radians(90), 0.0, 0.0))
    hub = bpy.context.object
    hub.name = "Wheel hub"
    hub.data.materials.append(hub_mat)
    for p in hub.data.polygons:
        p.use_smooth = True
    built += 1
    for k in range(5):
        ang = math.radians(72.0 * k + 18.0)
        r_mid = radius * 0.40
        sx = x + r_mid * math.cos(ang)
        sz = cz + r_mid * math.sin(ang)
        bpy.ops.mesh.primitive_cube_add(location=(sx, face_y, sz), rotation=(0.0, -ang, 0.0))
        spoke = bpy.context.object
        spoke.name = "Alloy spoke"
        spoke.scale = (radius * 0.33, 0.03, 0.055)
        spoke.data.materials.append(rim_mat)
        built += 1
    return built


def build_luxury_car_product_scene(spec, frames: int):
    """Reference-first hard-surface luxury car. Masses are blocked at real proportions and lofted into
    a recognizable silhouette (long hood, raked windshield, a distinct narrower cabin, sloped tail);
    wheels seat in boolean-cut arches touching the floor; PBR paint / smoked glass / rubber / chrome;
    studio three-point + softbox lighting; a hero 3/4-front camera with floor reflection and DOF."""
    paint = material("Midnight metallic clearcoat", [0.02, 0.05, 0.12], metallic=0.9, roughness=0.17)
    glass = material("Smoked glass", [0.022, 0.04, 0.065], metallic=0.0, roughness=0.05)
    tire = material("Performance tire", [0.009, 0.01, 0.012], metallic=0.0, roughness=0.72)
    chrome = material("Machined alloy", [0.62, 0.64, 0.68], metallic=0.96, roughness=0.11)
    hub_mat = material("Alloy hub", [0.5, 0.52, 0.56], metallic=0.95, roughness=0.16)
    red = material("Tail light", [0.5, 0.006, 0.01], metallic=0.2, roughness=0.2, emission=[1.0, 0.0, 0.02], emission_strength=3.0)
    head = material("Headlight", [0.8, 0.86, 0.98], metallic=0.2, roughness=0.08, emission=[0.7, 0.82, 1.0], emission_strength=0.6)
    grille_mat = material("Dark grille", [0.01, 0.011, 0.013], metallic=0.35, roughness=0.5)
    floor_mat = material("Reflective studio road", [0.02, 0.024, 0.03], metallic=0.5, roughness=0.18)

    built = 0
    y_track = 0.86
    wheel_r = 0.37
    wheel_w = 0.26
    front_axle = 1.45
    rear_axle = -1.45

    # LOWER BODY — lofted stations (rear -> front). z_top traces the silhouette: the tail rises to a
    # beltline that peaks mid-car, dips over the hood, crowns again as the front fender, then falls to
    # the nose. The axle stations bulge wide (fenders) so an arch can be cut with a lip above the tyre.
    body_stations = [
        (-2.30, 0.60, 0.34, 0.70),
        (-2.00, 0.84, 0.26, 0.86),
        (rear_axle, 0.98, 0.20, 0.95),   # rear fender bulge
        (-0.85, 0.95, 0.22, 0.96),
        (-0.10, 0.97, 0.22, 0.97),       # beltline peak
        (0.60, 0.95, 0.24, 0.92),        # cowl / windshield base
        (1.10, 0.92, 0.26, 0.84),        # hood dip
        (front_axle, 0.98, 0.24, 0.90),  # front fender bulge
        (2.02, 0.86, 0.30, 0.72),        # nose
        (2.30, 0.62, 0.36, 0.64),
    ]
    body = _loft_solid("Car body", body_stations, paint, segments=24, squareness=0.5)
    bevel = body.modifiers.new("Body support bevel", "BEVEL")
    bevel.width = 0.012
    bevel.segments = 2
    bevel.limit_method = "ANGLE"
    bevel.angle_limit = math.radians(26)
    subsurf = body.modifiers.new("Body subsurf", "SUBSURF")
    subsurf.levels = 2
    subsurf.render_levels = 2
    cutter = _arch_cutter("Arch cutters", (front_axle, rear_axle), y_track, 0.48, 0.34, 0.34)
    boolean = body.modifiers.new("Wheel arches", "BOOLEAN")
    boolean.operation = "DIFFERENCE"
    boolean.solver = "EXACT"
    boolean.object = cutter
    _shade_smooth_auto(body, 40.0)
    built += 1

    # GREENHOUSE / CABIN — a distinct, narrower, raised glass mass: a low windshield leading edge
    # rising to the roof, then a sloped rear window. Its base overlaps the beltline so it grows out of
    # the body rather than floating above it.
    cabin_stations = [
        (-1.55, 0.82, 0.90, 0.98),   # rear window base (longer fastback tail)
        (-1.12, 0.78, 0.92, 1.19),   # C-pillar rising
        (-0.55, 0.75, 0.93, 1.30),   # roof rear
        (0.00, 0.75, 0.93, 1.32),    # roof peak (lower, sleeker)
        (0.45, 0.76, 0.92, 1.21),    # A-pillar top
        (0.72, 0.82, 0.90, 1.00),    # windshield base
    ]
    cabin = _loft_solid("Car greenhouse", cabin_stations, glass, segments=22, squareness=0.62)
    # A car greenhouse is not an all-glass bubble: glass in the windows, painted roof + frame. Slot 0 =
    # glass (from the loft), slot 1 = paint. Classify by face NORMAL so the near-horizontal top becomes
    # the painted roof while the raked windshield / side / rear windows stay glass whatever their height.
    cabin.data.materials.append(paint)
    for poly in cabin.data.polygons:
        cz = sum(cabin.data.vertices[i].co.z for i in poly.vertices) / len(poly.vertices)
        roof = poly.normal.z > 0.86 and cz > 1.16
        frame = cz < 0.98
        if roof or frame:
            poly.material_index = 1
    csub = cabin.modifiers.new("Cabin subsurf", "SUBSURF")
    csub.levels = 2
    csub.render_levels = 2
    _shade_smooth_auto(cabin, 40.0)
    built += 1

    # WHEELS seated in the arches (centre at z=radius -> tyre touches the floor).
    for ax in (front_axle, rear_axle):
        for sy in (y_track, -y_track):
            built += _add_wheel(ax, sy, wheel_r, wheel_w, tire, chrome, hub_mat)

    # FRONT — recessed grille/intake, slim headlight bars tucked onto the nose, lower splitter.
    add_primitive("cube", "Front grille", (2.13, 0.0, 0.5), (0.05, 0.42, 0.11), grille_mat)
    built += 1
    for hy in (0.58, -0.58):
        add_primitive("cube", "Headlight", (1.9, hy, 0.68), (0.06, 0.2, 0.045), head, rotation=(0.0, math.radians(18), 0.0))
        built += 1
    add_primitive("cube", "Front splitter", (2.2, 0.0, 0.33), (0.08, 0.62, 0.02), grille_mat)
    built += 1

    # REAR — full-width tail light bar.
    add_primitive("cube", "Tail light bar", (-2.28, 0.0, 0.78), (0.04, 0.6, 0.06), red)
    built += 1

    # FLOOR — large reflective studio road.
    bpy.ops.mesh.primitive_plane_add(size=44, location=(0.0, 0.0, 0.0))
    floor = bpy.context.object
    floor.name = "Studio road"
    floor.data.materials.append(floor_mat)

    # Studio environment so the metallic clearcoat has something to reflect.
    world = bpy.context.scene.world
    bg = world.node_tree.nodes.get("Background") if world and world.node_tree else None
    if bg:
        bg.inputs["Color"].default_value = (0.05, 0.055, 0.07, 1.0)
        bg.inputs["Strength"].default_value = 1.0
    try:
        bpy.context.scene.eevee.use_raytracing = True
    except Exception:
        pass

    # Studio lighting: large soft KEY front-left, dimmer cool FILL front-right, cool RIM behind for
    # roof/edge separation, and a long overhead softbox for the signature highlight running the body.
    for location, energy, size, color, aim in (
        ((-5.5, -6.0, 6.5), 2600.0, 6.0, (1.0, 0.95, 0.88), (0.0, 0.0, 0.8)),
        ((6.5, -4.0, 3.6), 1000.0, 5.0, (0.78, 0.86, 1.0), (0.0, 0.0, 0.7)),
        ((-3.0, 7.0, 6.0), 3000.0, 4.5, (0.9, 0.95, 1.0), (0.0, 0.0, 1.15)),
        ((0.6, -1.0, 9.0), 1600.0, 9.0, (1.0, 0.98, 0.95), (0.0, 0.0, 0.9)),
    ):
        bpy.ops.object.light_add(type="AREA", location=location)
        light = bpy.context.object
        light.data.energy = energy
        light.data.size = size
        light.data.color = color
        point_at(light, aim)

    # Hero 3/4-front camera, slightly low, whole car framed with floor reflection and subtle DOF.
    target = bpy.data.objects.new("Car focus", None)
    target.location = (0.15, 0.0, 0.72)
    bpy.context.collection.objects.link(target)
    bpy.ops.object.camera_add(location=(6.0, -7.0, 2.2))
    camera = bpy.context.object
    bpy.context.scene.camera = camera
    point_at(camera, target.location)
    camera.data.lens = 50
    camera.data.dof.use_dof = True
    camera.data.dof.focus_object = target
    camera.data.dof.aperture_fstop = 6.3
    return built


def _hero_path_position(trajectory, frame):
    """Piecewise-linear path sampling for camera placement. Blender's hero F-curves are smoothed
    separately; this deterministic sampler only decides where a shot begins/ends."""
    if not trajectory:
        return mathutils.Vector((0.0, 0.0, 1.4))
    if frame <= int(trajectory[0].get("frame", 1)):
        return mathutils.Vector(bounded_vector(trajectory[0].get("position"), [0, 0, 1.4], -2000, 2000))
    for index in range(1, len(trajectory)):
        right = trajectory[index]
        right_frame = int(bounded_number(right.get("frame"), MAX_FRAMES, 1, MAX_FRAMES))
        if frame <= right_frame:
            left = trajectory[index - 1]
            left_frame = int(bounded_number(left.get("frame"), 1, 1, MAX_FRAMES))
            a = mathutils.Vector(bounded_vector(left.get("position"), [0, 0, 1.4], -2000, 2000))
            b = mathutils.Vector(bounded_vector(right.get("position"), [0, 0, 1.4], -2000, 2000))
            t = (frame - left_frame) / max(1, right_frame - left_frame)
            return a.lerp(b, max(0.0, min(1.0, t)))
    return mathutils.Vector(bounded_vector(trajectory[-1].get("position"), [0, 0, 1.4], -2000, 2000))


def _camera_offset(mode, distance):
    d = bounded_number(distance, 9.0, 2.0, 40.0)
    if mode == "aerial":
        return mathutils.Vector((-d * 0.7, -d * 0.35, d * 0.8))
    if mode == "close":
        return mathutils.Vector((d * 0.35, -d * 0.75, d * 0.2))
    if mode == "orbit":
        return mathutils.Vector((d * 0.8, -d * 0.45, d * 0.35))
    return mathutils.Vector((0.0, -d, d * 0.32))


def verify_cinematic_manifest(spec):
    """Verify the immutable bundle before accepting the extended cinematic envelope.

    The manifest must live under a cinematic-productions subtree, match the supplied SHA-256, and
    carry exactly the choreography the worker received. Asset entries are checked for containment and
    content identity even though this first proof uses the procedural qualification character.
    """
    raw_path = str(spec.get("productionManifestPath", "")).strip()
    expected = str(spec.get("productionManifestSha256", "")).strip().lower()
    if len(expected) != 64 or any(c not in "0123456789abcdef" for c in expected):
        raise RuntimeError("CINEMATIC_MANIFEST_DIGEST_REQUIRED")
    manifest_path = Path(raw_path).resolve()
    if manifest_path.name != "manifest.json" or "cinematic-productions" not in manifest_path.parts:
        raise RuntimeError("CINEMATIC_MANIFEST_PATH_REJECTED")
    if not manifest_path.is_file() or manifest_path.stat().st_size > 2_000_000:
        raise RuntimeError("CINEMATIC_MANIFEST_MISSING_OR_OVERSIZE")
    raw = manifest_path.read_bytes()
    if hashlib.sha256(raw).hexdigest() != expected:
        raise RuntimeError("CINEMATIC_MANIFEST_DIGEST_MISMATCH")
    manifest = json.loads(raw.decode("utf-8"))
    plan = manifest.get("plan") if isinstance(manifest, dict) else None
    if not isinstance(plan, dict):
        raise RuntimeError("CINEMATIC_MANIFEST_PLAN_MISSING")
    for key in ("trajectory", "shots", "cape", "city"):
        if plan.get(key) != spec.get(key):
            raise RuntimeError("CINEMATIC_MANIFEST_PLAN_MISMATCH_%s" % key.upper())
    assets_root = (manifest_path.parent / "assets").resolve()
    for asset in manifest.get("assets", []):
        if not isinstance(asset, dict):
            raise RuntimeError("CINEMATIC_ASSET_ENTRY_INVALID")
        path = Path(str(asset.get("path", ""))).resolve()
        try:
            path.relative_to(assets_root)
        except ValueError:
            raise RuntimeError("CINEMATIC_ASSET_PATH_ESCAPE")
        if not path.is_file() or hashlib.sha256(path.read_bytes()).hexdigest() != str(asset.get("sha256", "")):
            raise RuntimeError("CINEMATIC_ASSET_DIGEST_MISMATCH")
    return manifest


def build_hero_traversal_scene(spec, frames: int):
    """Original, IP-neutral vertical hero-flight proof.

    The caller supplies only bounded declarative trajectory/camera/city values. No Python, drivers,
    expressions, external paths, or network resources enter this worker. Geometry is intentionally
    stylized until a sealed asset has passed the separate rig/retarget qualification gate.
    """
    verify_cinematic_manifest(spec)
    trajectory = spec.get("trajectory") if isinstance(spec.get("trajectory"), list) else []
    if len(trajectory) < 2:
        trajectory = [
            {"frame": 1, "position": [0, 0, 1.4], "move": "launch"},
            {"frame": frames, "position": [0, 42, 8], "move": "flight"},
        ]
    trajectory = trajectory[:64]
    city_spec = spec.get("city") if isinstance(spec.get("city"), dict) else {}
    cape_spec = spec.get("cape") if isinstance(spec.get("cape"), dict) else {}
    shots = spec.get("shots") if isinstance(spec.get("shots"), list) else []

    sky = bpy.context.scene.world or bpy.data.worlds.new("Traversal sky")
    bpy.context.scene.world = sky
    sky.use_nodes = True
    bg = sky.node_tree.nodes.get("Background") if sky.node_tree else None
    if bg:
        bg.inputs["Color"].default_value = (0.12, 0.28, 0.58, 1.0)
        bg.inputs["Strength"].default_value = 0.72

    road_mat = material("Asphalt", [0.025, 0.032, 0.045], metallic=0.18, roughness=0.48)
    glass_mat = material("City glass", [0.055, 0.16, 0.3], metallic=0.52, roughness=0.18)
    concrete_mat = material("City stone", [0.22, 0.24, 0.28], metallic=0.08, roughness=0.58)
    hero_mat = material("Original hero suit", [0.025, 0.035, 0.055], metallic=0.38, roughness=0.22)
    accent_mat = material("Hero gold", [0.95, 0.52, 0.035], metallic=0.42, roughness=0.2, emission=[1.0, 0.24, 0.01], emission_strength=0.35)
    cape_mat = material("Hero cape", [0.98, 0.58, 0.025], metallic=0.05, roughness=0.34)
    traffic_mat = material("Traffic", [0.16, 0.02, 0.025], metallic=0.55, roughness=0.24)

    bpy.ops.mesh.primitive_plane_add(size=500, location=(0, 45, 0))
    ground = bpy.context.object
    ground.name = "Traversal city ground"
    ground.data.materials.append(road_mat)

    # Shared mesh datablocks make a dense background cheap: one actual cube mesh per facade family,
    # N instances with independent transforms. The layout is deterministic from the explicit seed.
    seed = int(bounded_number(city_spec.get("seed"), 1701, -1000000, 1000000))
    block_count = int(bounded_number(city_spec.get("blocks"), 48, 4, 256))
    templates = []
    for family, mat in enumerate((glass_mat, concrete_mat, glass_mat)):
        bpy.ops.mesh.primitive_cube_add(size=2, location=(0, 0, -1000 - family))
        template = bpy.context.object
        template.name = "Building family %d template" % family
        template.data.materials.append(mat)
        template.hide_render = True
        templates.append(template)
    built = 1
    for index in range(block_count):
        side = -1 if index % 2 == 0 else 1
        row = index // 2
        jitter = ((seed * 31 + index * 67) % 101) / 101.0
        width = 5.0 + ((seed + index * 7) % 9)
        depth = 5.0 + ((seed + index * 11) % 8)
        height = 12.0 + ((seed + index * 17) % 44)
        obj = templates[index % len(templates)].copy()
        obj.data = templates[index % len(templates)].data
        obj.hide_render = False
        obj.name = "Instanced city block %03d" % index
        obj.location = (side * (15.0 + width * 0.55 + jitter * 8.0), row * 4.6 - 8.0, height / 2.0)
        obj.scale = (width / 2.0, depth / 2.0, height / 2.0)
        bpy.context.collection.objects.link(obj)
        built += 1

    # Moving traffic is lightweight shared geometry with deterministic staggered loops.
    bpy.ops.mesh.primitive_cube_add(size=2, location=(0, 0, -1100))
    car_template = bpy.context.object
    car_template.name = "Traffic template"
    car_template.scale = (0.8, 1.8, 0.45)
    car_template.data.materials.append(traffic_mat)
    car_template.hide_render = True
    traffic_count = int(bounded_number(city_spec.get("traffic"), 12, 0, 128))
    for index in range(traffic_count):
        car = car_template.copy(); car.data = car_template.data; car.hide_render = False
        car.name = "Traffic car %03d" % index
        lane = -4.2 if index % 2 == 0 else 4.2
        start_y = -20.0 + (index * 13) % 95
        car.location = (lane, start_y, 0.48)
        bpy.context.collection.objects.link(car)
        car.keyframe_insert(data_path="location", frame=1)
        car.location.y += 45.0 if index % 2 == 0 else -45.0
        car.keyframe_insert(data_path="location", frame=frames)
        for curve in action_fcurves(car):
            for point in curve.keyframe_points: point.interpolation = "LINEAR"
        built += 1

    # A parented stylized hero gives the trajectory one authoritative transform. It will be replaced
    # by a sealed rig only after skeleton/animation qualification; the choreography stays identical.
    hero = bpy.data.objects.new("Hero trajectory root", None)
    bpy.context.collection.objects.link(hero)
    torso = add_primitive("cylinder", "Hero torso", (0, 0, 0), (0.48, 0.38, 0.92), hero_mat)
    torso.parent = hero; torso.location = (0, 0, 0.25)
    head = add_primitive("sphere", "Hero head", (0, 0, 0), (0.34, 0.32, 0.38), accent_mat)
    head.parent = hero; head.location = (0, 0, 1.42)
    for side in (-1, 1):
        arm = add_primitive("cylinder", "Hero arm %d" % side, (0, 0, 0), (0.16, 0.16, 0.82), hero_mat, rotation=(math.radians(86), 0, math.radians(side * 10)))
        arm.parent = hero; arm.location = (side * 0.55, -0.35, 0.45)
        leg = add_primitive("cylinder", "Hero leg %d" % side, (0, 0, 0), (0.19, 0.19, 0.9), hero_mat, rotation=(math.radians(18), 0, math.radians(side * 5)))
        leg.parent = hero; leg.location = (side * 0.22, -0.35, -1.15)
        built += 2
    built += 3
    for key in trajectory:
        frame = int(bounded_number(key.get("frame"), 1, 1, frames))
        hero.location = bounded_vector(key.get("position"), [0, 0, 1.4], -2000, 2000)
        hero.rotation_euler = (
            math.radians(bounded_number(key.get("pitchDeg"), 0, -89, 89)),
            math.radians(bounded_number(key.get("rollDeg"), 0, -89, 89)), 0,
        )
        hero.keyframe_insert(data_path="location", frame=frame)
        hero.keyframe_insert(data_path="rotation_euler", frame=frame)
    if hero.animation_data and hero.animation_data.action:
        for curve in action_fcurves(hero):
            for point in curve.keyframe_points: point.interpolation = "BEZIER"

    # Real cloth modifier, pinned shoulder edge, collision body, wind and deterministic cache range.
    # It remains a bounded simulation: 9x13 vertices, quality <=12, <=1440 frames.
    if cape_spec.get("enabled", True):
        cols, rows = 9, 13
        verts = []
        faces = []
        for row in range(rows):
            t = row / (rows - 1)
            for col in range(cols):
                x = (col / (cols - 1) - 0.5) * (1.25 + t * 1.25)
                verts.append((x, -0.28 - t * 2.7, 0.95 - t * 0.55))
        for row in range(rows - 1):
            for col in range(cols - 1):
                a = row * cols + col
                faces.append((a, a + 1, a + 1 + cols, a + cols))
        mesh = bpy.data.meshes.new("Cape cloth mesh")
        mesh.from_pydata(verts, [], faces); mesh.update()
        cape = bpy.data.objects.new("Simulated hero cape", mesh)
        bpy.context.collection.objects.link(cape); cape.parent = hero
        cape.data.materials.append(cape_mat)
        pins = cape.vertex_groups.new(name="shoulder_pins")
        pins.add(list(range(cols)), 1.0, "REPLACE")
        cloth = cape.modifiers.new("Bounded cape cloth", "CLOTH")
        cloth.settings.quality = int(bounded_number(cape_spec.get("quality"), 5, 1, 12))
        cloth.settings.vertex_group_mass = pins.name
        cloth.settings.tension_stiffness = 18.0
        cloth.settings.compression_stiffness = 18.0
        cloth.settings.shear_stiffness = 8.0
        cloth.point_cache.frame_start = 1; cloth.point_cache.frame_end = frames
        solidify = cape.modifiers.new("Cape thickness", "SOLIDIFY"); solidify.thickness = 0.018
        collision = torso.modifiers.new("Hero cape collision", "COLLISION")
        bpy.ops.object.effector_add(type="WIND", location=(0, -1.8, 0.7), rotation=(math.radians(90), 0, 0))
        wind = bpy.context.object; wind.name = "Cape flight wind"; wind.parent = hero
        wind.field.strength = bounded_number(cape_spec.get("windStrength"), 8, 0, 50)
        built += 2

    # One camera per shot plus timeline markers gives true cuts. Every camera follows the same hero
    # target but owns its lens and path, so shot revision cannot corrupt a shared camera curve.
    valid_shots = shots[:24] if shots else [{"startFrame": 1, "endFrame": frames, "mode": "pursuit"}]
    for index, shot in enumerate(valid_shots):
        start = int(bounded_number(shot.get("startFrame"), 1, 1, frames))
        end = int(bounded_number(shot.get("endFrame"), frames, start, frames))
        mode = str(shot.get("mode", "pursuit")).lower()
        distance = bounded_number(shot.get("distance"), 9, 2, 40)
        offset = _camera_offset(mode, distance)
        bpy.ops.object.camera_add(location=_hero_path_position(trajectory, start) + offset)
        camera = bpy.context.object; camera.name = "Traversal shot %02d %s" % (index + 1, mode)
        camera.data.lens = bounded_number(shot.get("lensMm"), 38, 18, 120)
        constraint = camera.constraints.new(type="TRACK_TO"); constraint.target = hero
        constraint.track_axis = "TRACK_NEGATIVE_Z"; constraint.up_axis = "UP_Y"
        camera.keyframe_insert(data_path="location", frame=start)
        end_offset = offset.copy()
        if mode == "orbit": end_offset.x *= -1
        camera.location = _hero_path_position(trajectory, end) + end_offset
        camera.keyframe_insert(data_path="location", frame=end)
        marker = bpy.context.scene.timeline_markers.new("Shot %02d" % (index + 1), frame=start)
        marker.camera = camera
        if index == 0: bpy.context.scene.camera = camera
        built += 1

    bpy.ops.object.light_add(type="SUN", location=(20, -20, 80))
    sun = bpy.context.object; sun.name = "Traversal sun"; sun.data.energy = 3.2
    sun.rotation_euler = (math.radians(28), math.radians(-18), math.radians(24))
    bpy.ops.object.light_add(type="AREA", location=(0, 25, 42))
    fill = bpy.context.object; fill.name = "Sky fill"; fill.data.energy = 1800; fill.data.size = 28
    point_at(fill, (0, 35, 8))
    return built + 2


# ── POSTER STUDIO ───────────────────────────────────────────────────────────────────────────────────
# A designed poster rendered in Blender: extruded, bevelled type and a hero prop on a plinth in a seamless
# studio sweep. The look (light rig, lens, framing margin, backdrop finish, HDRI, engine, samples, grade)
# arrives in spec, chosen server-side from the operator's Blender skills (poster-skill-direction.ts), and
# every value is bounded here. Type is drawn from an ALLOWLISTED system font (the caller only names a
# style); the HDRI must already sit in Solomon's CC0 cache. Nothing is fetched and no caller code runs.

POSTER_FONTS = {
    "display_sans": (
        "/System/Library/Fonts/Supplemental/Arial Black.ttf",
        "/System/Library/Fonts/Supplemental/Impact.ttf",
        "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf",
    ),
    "serif_bold": (
        "/System/Library/Fonts/Supplemental/Georgia Bold.ttf",
        "/System/Library/Fonts/Supplemental/Rockwell.ttc",
        "/usr/share/fonts/truetype/dejavu/DejaVuSerif-Bold.ttf",
    ),
    "label_sans": (
        "/System/Library/Fonts/Supplemental/Futura.ttc",
        "/System/Library/Fonts/Avenir Next.ttc",
        "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf",
    ),
}
POSTER_HDRI_ROOT = os.path.join(os.path.expanduser("~"), ".solomon", "hdri-cache")
POSTER_HDRI_MAX_BYTES = 96 * 1024 * 1024
POSTER_HEROES = ("medallion", "donut", "football")
_poster_font_cache = {}


def _srgb_to_linear(c: float) -> float:
    return c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4


def _hex_rgb(value, fallback):
    """'#RRGGBB' (sRGB, as the poster palettes are written) -> a linear RGB tuple for a material."""
    text = str(value or "").strip()
    if len(text) == 7 and text.startswith("#"):
        try:
            return tuple(_srgb_to_linear(int(text[i:i + 2], 16) / 255.0) for i in (1, 3, 5))
        except ValueError:
            pass
    return fallback


def _kelvin_rgb(kelvin) -> tuple:
    """Approximate black-body colour (Tanner Helland's fit), normalised so the brightest channel is 1."""
    k = bounded_number(kelvin, 5500.0, 1000.0, 12000.0) / 100.0
    if k <= 66:
        r = 255.0
        g = 99.4708025861 * math.log(k) - 161.1195681661
        b = 0.0 if k <= 19 else 138.5177312231 * math.log(k - 10) - 305.0447927307
    else:
        r = 329.698727446 * ((k - 60) ** -0.1332047592)
        g = 288.1221695283 * ((k - 60) ** -0.0755148492)
        b = 255.0
    rgb = [min(255.0, max(0.0, v)) / 255.0 for v in (r, g, b)]
    peak = max(rgb) or 1.0
    return tuple(v / peak for v in rgb)


def _poster_line(value, limit: int = 40) -> str:
    text = "".join(ch for ch in str(value or "") if ch.isprintable()).strip()
    return text[:limit]


def _poster_font(style: str):
    style = style if style in POSTER_FONTS else "display_sans"
    if style in _poster_font_cache:
        return _poster_font_cache[style]
    font = None
    for path in POSTER_FONTS[style]:
        if os.path.isfile(path):
            try:
                font = bpy.data.fonts.load(path, check_existing=True)
                break
            except Exception:
                continue
    _poster_font_cache[style] = font  # None -> Blender's built-in font
    return font


def _poster_material(name, rgb, *, metallic=0.0, roughness=0.4, coat=0.0, emission=None, emission_strength=0.0):
    mat = material(name, list(rgb), metallic=metallic, roughness=roughness, emission=list(emission) if emission else None, emission_strength=emission_strength)
    shader = mat.node_tree.nodes.get("Principled BSDF") if mat.node_tree else None
    if shader and coat > 0:
        coat_input = shader.inputs.get("Coat Weight") or shader.inputs.get("Clearcoat")
        if coat_input:
            coat_input.default_value = bounded_number(coat, 0.0, 0.0, 1.0)
    return mat


def _poster_text(name, body, font, size, mat, location, *, tilt_deg=0.0, extrude=0.05, bevel=0.01, spacing=1.0, max_width=None):
    """One line of type as a real glyph curve, standing upright and turned to face the camera's elevation."""
    curve = bpy.data.curves.new(name=name[:60], type="FONT")
    curve.body = body
    if font is not None:
        curve.font = font
    curve.size = size
    curve.extrude = extrude
    curve.bevel_depth = bevel
    curve.bevel_resolution = 3
    curve.align_x = "CENTER"
    curve.align_y = "CENTER"
    curve.space_character = spacing
    obj = bpy.data.objects.new(name[:60], curve)
    bpy.context.collection.objects.link(obj)
    obj.data.materials.append(mat)
    # Local +Z (the glyph face) turned to -Y and lifted by the camera elevation, so the type reads square-on.
    obj.rotation_euler = (math.radians(90.0 - tilt_deg), 0.0, 0.0)
    obj.location = location
    bpy.context.view_layer.update()
    width = obj.dimensions.x
    if max_width and width > max_width > 0:
        k = max_width / width
        obj.scale = (k, k, k)
        bpy.context.view_layer.update()
    return obj


def _gradient_sweep_material(name, low_rgb, high_rgb, roughness, z_top=9.0):
    """The sweep's studio falloff: its colour darkens with height, so the wall never reads as flat paint."""
    mat = _poster_material(name, low_rgb, roughness=roughness)
    tree = mat.node_tree
    shader = tree.nodes.get("Principled BSDF") if tree else None
    if not shader:
        return mat
    coords = tree.nodes.new("ShaderNodeTexCoord")
    split = tree.nodes.new("ShaderNodeSeparateXYZ")
    ramp = tree.nodes.new("ShaderNodeMapRange")
    ramp.inputs["From Min"].default_value = 0.4
    ramp.inputs["From Max"].default_value = z_top
    mix = tree.nodes.new("ShaderNodeMix")
    mix.data_type = "RGBA"
    mix.inputs["A"].default_value = (*low_rgb, 1.0)
    mix.inputs["B"].default_value = (*high_rgb, 1.0)
    tree.links.new(coords.outputs["Object"], split.inputs["Vector"])
    tree.links.new(split.outputs["Z"], ramp.inputs["Value"])
    tree.links.new(ramp.outputs["Result"], mix.inputs["Factor"])
    tree.links.new(mix.outputs["Result"], shader.inputs["Base Color"])
    return mat


def _poster_sweep(mat, *, width=40.0, y_wall=4.0, bend=2.6, height=16.0):
    """A seamless cyclorama: floor that curves into the back wall, so the backdrop never shows an edge."""
    y0 = y_wall - bend
    profile = [(-14.0, 0.0)]
    steps = 16
    for i in range(steps + 1):
        u = (math.pi / 2.0) * i / steps
        profile.append((y0 + bend * math.sin(u), bend - bend * math.cos(u)))
    profile.append((y_wall, height))
    verts = []
    faces = []
    for index, (y, z) in enumerate(profile):
        verts.append((-width / 2.0, y, z))
        verts.append((width / 2.0, y, z))
        if index > 0:
            base = index * 2
            faces.append((base - 2, base - 1, base + 1, base))
    mesh = bpy.data.meshes.new("Poster sweep")
    mesh.from_pydata(verts, [], faces)
    mesh.update()
    for polygon in mesh.polygons:
        polygon.use_smooth = True
    sweep = bpy.data.objects.new("Seamless studio sweep", mesh)
    bpy.context.collection.objects.link(sweep)
    sweep.data.materials.append(mat)
    return sweep


def _group_under(name, objects, location, rotation_deg):
    pivot = bpy.data.objects.new(name, None)
    bpy.context.collection.objects.link(pivot)
    for obj in objects:
        obj.parent = pivot
    pivot.location = location
    pivot.rotation_euler = tuple(math.radians(a) for a in rotation_deg)
    bpy.context.view_layer.update()
    return pivot


def _hero_donut(size, icing_rgb, sprinkle_rgbs, seed):
    """A glazed ring doughnut: dough torus, a wavy-edged icing shell and seated sprinkles (Blender's classic)."""
    import bmesh
    import random

    rng = random.Random(seed)
    R = size * 0.5 * 0.66
    r = size * 0.5 * 0.34
    dough_mat = _poster_material("Baked dough", (0.42, 0.17, 0.05), roughness=0.62)
    shader = dough_mat.node_tree.nodes.get("Principled BSDF") if dough_mat.node_tree else None
    if shader and dough_mat.node_tree:
        noise = dough_mat.node_tree.nodes.new("ShaderNodeTexNoise")
        noise.inputs["Scale"].default_value = 40.0
        noise.inputs["Detail"].default_value = 6.0
        bump = dough_mat.node_tree.nodes.new("ShaderNodeBump")
        bump.inputs["Strength"].default_value = 0.25
        dough_mat.node_tree.links.new(noise.outputs["Fac"], bump.inputs["Height"])
        dough_mat.node_tree.links.new(bump.outputs["Normal"], shader.inputs["Normal"])
    icing_mat = _poster_material("Glossy icing", icing_rgb, roughness=0.18, coat=0.6)

    bpy.ops.mesh.primitive_torus_add(major_radius=R, minor_radius=r, major_segments=96, minor_segments=48, location=(0.0, 0.0, 0.0))
    dough = bpy.context.object
    dough.name = "Doughnut"
    bm = bmesh.new()
    bm.from_mesh(dough.data)
    for v in bm.verts:
        v.co.z *= 0.86
    bm.to_mesh(dough.data)
    bm.free()
    dough.data.materials.append(dough_mat)
    for polygon in dough.data.polygons:
        polygon.use_smooth = True

    phase = rng.uniform(0.0, math.tau)

    def edge(phi):
        return r * (0.05 + 0.16 * math.sin(5.0 * phi + phase) + 0.07 * math.sin(11.0 * phi + 2.0 * phase))

    icing = dough.copy()
    icing.data = dough.data.copy()
    icing.name = "Icing"
    bpy.context.collection.objects.link(icing)
    bm = bmesh.new()
    bm.from_mesh(icing.data)
    drop = [v for v in bm.verts if v.co.z < edge(math.atan2(v.co.y, v.co.x))]
    bmesh.ops.delete(bm, geom=drop, context="VERTS")
    for v in bm.verts:
        v.co *= 1.02
    bm.to_mesh(icing.data)
    bm.free()
    icing.data.materials.clear()
    icing.data.materials.append(icing_mat)
    solidify = icing.modifiers.new("Icing thickness", "SOLIDIFY")
    solidify.thickness = size * 0.022
    solidify.offset = 1.0
    for obj in (dough, icing):
        sub = obj.modifiers.new("Smooth", "SUBSURF")
        sub.levels = 1
        sub.render_levels = 2

    made = [dough, icing]
    sprinkle_mats = [_poster_material("Sprinkle %d" % i, rgb, roughness=0.35) for i, rgb in enumerate(sprinkle_rgbs[:5])]
    placed = 0
    for _ in range(400):
        if placed >= 70:
            break
        phi = rng.uniform(0.0, math.tau)
        t = rng.uniform(0.15, math.pi - 0.15)
        z = r * math.sin(t) * 0.86
        if z < edge(phi) + r * 0.12:
            continue
        ring = R + r * math.cos(t)
        normal = mathutils.Vector((math.cos(t) * math.cos(phi), math.cos(t) * math.sin(phi), math.sin(t))).normalized()
        point = mathutils.Vector((ring * math.cos(phi), ring * math.sin(phi), z)) * 1.02 + normal * (size * 0.03)
        bpy.ops.mesh.primitive_cylinder_add(vertices=8, radius=size * 0.009, depth=size * 0.05, location=point)
        sprinkle = bpy.context.object
        sprinkle.name = "Sprinkle %02d" % (placed + 1)
        tangent = normal.cross(mathutils.Vector((rng.uniform(-1, 1), rng.uniform(-1, 1), rng.uniform(-1, 1)))).normalized()
        if tangent.length < 0.5:
            tangent = normal.orthogonal().normalized()
        sprinkle.rotation_euler = tangent.to_track_quat("Z", "Y").to_euler()
        sprinkle.data.materials.append(sprinkle_mats[placed % len(sprinkle_mats)])
        bevel = sprinkle.modifiers.new("Round", "BEVEL")
        bevel.width = size * 0.004
        bevel.segments = 2
        made.append(sprinkle)
        placed += 1
    return made, size * 0.5 * 0.86 * 0.68


def _hero_medallion(size, monogram, font, face_rgb, rim_rgb, mark_rgb):
    """A struck medallion carrying the subject's monogram: the universal hero when no prop fits the request."""
    face = _poster_material("Medallion face", face_rgb, metallic=0.25, roughness=0.32, coat=0.4)
    rim = _poster_material("Medallion rim", rim_rgb, metallic=0.9, roughness=0.22)
    mark = _poster_material("Monogram", mark_rgb, metallic=0.85, roughness=0.2)
    radius = size * 0.5
    bpy.ops.mesh.primitive_cylinder_add(vertices=128, radius=radius * 0.94, depth=size * 0.12, location=(0.0, 0.0, 0.0), rotation=(math.radians(90.0), 0.0, 0.0))
    disc = bpy.context.object
    disc.name = "Medallion"
    disc.data.materials.append(face)
    bevel = disc.modifiers.new("Struck edge", "BEVEL")
    bevel.width = size * 0.012
    bevel.segments = 4
    bpy.ops.mesh.primitive_torus_add(major_radius=radius * 0.94, minor_radius=size * 0.045, major_segments=128, minor_segments=24, location=(0.0, 0.0, 0.0), rotation=(math.radians(90.0), 0.0, 0.0))
    ring = bpy.context.object
    ring.name = "Medallion rim"
    ring.data.materials.append(rim)
    for obj in (disc, ring):
        for polygon in obj.data.polygons:
            polygon.use_smooth = True
    letters = _poster_text("Monogram", monogram or "?", font, size * 0.46, mark, (0.0, -size * 0.07, 0.0), extrude=size * 0.03, bevel=size * 0.008, max_width=size * 0.72)
    return [disc, ring, letters], radius


def _hero_football(size):
    leather, white, dark = _football_materials()
    s = size / 4.1
    made, _laces = _football_body(leather, white, dark, center=(0.0, 0.0, 0.0), s=s)
    return made, 1.2 * s


def _poster_light(name, location, target, energy, size, rgb, shape="RECTANGLE"):
    bpy.ops.object.light_add(type="AREA", location=location)
    light = bpy.context.object
    light.name = name
    light.data.energy = energy
    light.data.shape = shape
    light.data.size = size
    if shape == "RECTANGLE":
        light.data.size_y = size * 0.7
    light.data.color = rgb
    point_at(light, target)
    return light


def _orbit(target, distance, azimuth_deg, elevation_deg):
    az = math.radians(azimuth_deg)
    el = math.radians(elevation_deg)
    return (target[0] + distance * math.cos(el) * math.sin(az),
            target[1] - distance * math.cos(el) * math.cos(az),
            target[2] + distance * math.sin(el))


def _poster_world(world_spec, ground_rgb):
    """Real captured light from the CC0 HDRI cache when the skills asked for it; the camera still sees the sweep."""
    world = bpy.context.scene.world
    nodes = world.node_tree.nodes
    links = world.node_tree.links
    nodes.clear()
    out = nodes.new("ShaderNodeOutputWorld")
    lit = nodes.new("ShaderNodeBackground")
    lit.inputs["Strength"].default_value = bounded_number(world_spec.get("strength"), 0.6, 0.0, 4.0)
    lit.inputs["Color"].default_value = (*ground_rgb, 1.0)
    used = None
    candidate = str(world_spec.get("hdriPath") or "")
    if candidate:
        try:
            real = os.path.realpath(candidate)
            root = os.path.realpath(POSTER_HDRI_ROOT)
            if (real.startswith(root + os.sep) and real.lower().endswith((".hdr", ".exr"))
                    and os.path.isfile(real) and 0 < os.path.getsize(real) <= POSTER_HDRI_MAX_BYTES):
                env = nodes.new("ShaderNodeTexEnvironment")
                env.image = bpy.data.images.load(real, check_existing=True)
                mapping = nodes.new("ShaderNodeMapping")
                coords = nodes.new("ShaderNodeTexCoord")
                mapping.inputs["Rotation"].default_value[2] = math.radians(bounded_number(world_spec.get("rotationDeg"), 0.0, -360.0, 360.0))
                links.new(coords.outputs["Generated"], mapping.inputs["Vector"])
                links.new(mapping.outputs["Vector"], env.inputs["Vector"])
                links.new(env.outputs["Color"], lit.inputs["Color"])
                used = os.path.basename(real)
        except Exception as error:
            print("POSTER_HDRI_SKIPPED: %s" % str(error)[:160], file=sys.stderr)
    if world_spec.get("hideBackground", True):
        # Lighting skill: "hide the HDRI in the background when using a solid colour" — camera rays see the ground colour.
        solid = nodes.new("ShaderNodeBackground")
        solid.inputs["Color"].default_value = (*ground_rgb, 1.0)
        solid.inputs["Strength"].default_value = 1.0
        path = nodes.new("ShaderNodeLightPath")
        mix = nodes.new("ShaderNodeMixShader")
        links.new(path.outputs["Is Camera Ray"], mix.inputs["Fac"])
        links.new(lit.outputs["Background"], mix.inputs[1])
        links.new(solid.outputs["Background"], mix.inputs[2])
        links.new(mix.outputs["Shader"], out.inputs["Surface"])
    else:
        links.new(lit.outputs["Background"], out.inputs["Surface"])
    return used


def _bounds(objects):
    bpy.context.view_layer.update()
    lo = [1e9, 1e9, 1e9]
    hi = [-1e9, -1e9, -1e9]
    for obj in objects:
        for corner in obj.bound_box:
            world = obj.matrix_world @ mathutils.Vector(corner)
            for axis in range(3):
                lo[axis] = min(lo[axis], world[axis])
                hi[axis] = max(hi[axis], world[axis])
    return lo, hi


POSTER_REPORT = {}


def build_poster_studio_scene(spec, frames: int):
    """The poster preset: type + hero + plinth in a seamless sweep, lit and framed by the skill directives."""
    POSTER_REPORT.clear()
    palette = spec.get("palette") if isinstance(spec.get("palette"), dict) else {}
    ground = _hex_rgb(palette.get("ground"), (0.02, 0.03, 0.05))
    ground_deep = _hex_rgb(palette.get("groundDeep"), ground)
    band = _hex_rgb(palette.get("band"), (0.05, 0.12, 0.25))
    accent = _hex_rgb(palette.get("accent"), (0.9, 0.6, 0.05))
    ink = _hex_rgb(palette.get("ink"), (0.95, 0.95, 0.95))
    sub = _hex_rgb(palette.get("sub"), (0.6, 0.65, 0.7))
    confetti = [_hex_rgb(c, accent) for c in (palette.get("confetti") or []) if isinstance(c, str)][:5]
    lighting = spec.get("lighting") if isinstance(spec.get("lighting"), dict) else {}
    camera_spec = spec.get("camera") if isinstance(spec.get("camera"), dict) else {}
    backdrop = spec.get("backdrop") if isinstance(spec.get("backdrop"), dict) else {}
    world_spec = spec.get("world") if isinstance(spec.get("world"), dict) else {}
    seed = int(bounded_number(spec.get("variation"), 0, 0, 1_000_000))

    elevation = bounded_number(camera_spec.get("elevationDeg"), 8.0, 0.0, 25.0)
    azimuth = bounded_number(camera_spec.get("azimuthDeg"), 0.0, -25.0, 25.0)
    title_font = _poster_font(str(spec.get("titleFont", "display_sans")))
    label_font = _poster_font("label_sans")

    headline_mat = _poster_material("Headline", accent, metallic=bounded_number(spec.get("headlineMetallic"), 0.0, 0.0, 1.0), roughness=0.28, coat=0.5)
    ink_mat = _poster_material("Ink", ink, roughness=0.45)
    sub_mat = _poster_material("Sub ink", sub, roughness=0.5)
    sweep_mat = _gradient_sweep_material("Sweep", ground, tuple(c * 0.28 for c in ground_deep), bounded_number(backdrop.get("roughness"), 0.9, 0.05, 1.0))
    plinth_mat = _poster_material("Plinth", band, roughness=0.35, coat=0.3)
    trim_mat = _poster_material("Plinth trim", accent, metallic=0.85, roughness=0.25)

    sweep = _poster_sweep(sweep_mat)

    # Hero on its plinth. Hero size is the composition's yardstick D (studio-shot skill: everything scales from D).
    hero_kind = str(spec.get("hero", "medallion")).lower()
    hero_kind = hero_kind if hero_kind in POSTER_HEROES else "medallion"
    D = 1.9
    plinth_h = 0.34
    bpy.ops.mesh.primitive_cylinder_add(vertices=96, radius=D * 0.52, depth=plinth_h, location=(0.0, 0.0, plinth_h / 2.0))
    plinth = bpy.context.object
    plinth.name = "Plinth"
    plinth.data.materials.append(plinth_mat)
    pb = plinth.modifiers.new("Plinth edge", "BEVEL")
    pb.width = 0.02
    pb.segments = 3
    bpy.ops.mesh.primitive_torus_add(major_radius=D * 0.52, minor_radius=0.018, major_segments=96, minor_segments=12, location=(0.0, 0.0, plinth_h))
    trim = bpy.context.object
    trim.name = "Plinth trim"
    trim.data.materials.append(trim_mat)
    for obj in (plinth, trim):
        for polygon in obj.data.polygons:
            polygon.use_smooth = True

    jitter = ((seed * 37) % 31) - 15  # -15..15 degrees of hero turn per variation
    if hero_kind == "donut":
        made, _half = _hero_donut(D, accent, confetti or [ink, sub, band, accent], seed)
        hero = _group_under("Hero doughnut", made, (0.0, 0.0, 0.0), (38.0, 0.0, jitter))
        float_gap = 0.16
    elif hero_kind == "football":
        made, _half = _hero_football(D * 1.25)
        hero = _group_under("Hero football", made, (0.0, 0.0, 0.0), (0.0, -8.0, 22.0 + jitter))
        float_gap = 0.0
    else:
        made, _half = _hero_medallion(D, _poster_line(spec.get("monogram"), 3), title_font, band, accent, accent)
        hero = _group_under("Hero medallion", made, (0.0, 0.0, 0.0), (-elevation, 0.0, jitter * 0.4))
        float_gap = 0.04
    # Seat the hero by its real bounds: resting on (or floating just above) the plinth, never sunk into it.
    hero_lo, hero_hi = _bounds(made)
    hero.location = (-(hero_lo[0] + hero_hi[0]) / 2.0, -(hero_lo[1] + hero_hi[1]) / 2.0, plinth_h + float_gap - hero_lo[2])
    hero_lo, hero_hi = _bounds(made)
    hero_top = hero_hi[2]

    # Type: kicker, headline lines, footer. The headline sits a little BEHIND the hero (magazine-cover depth).
    width_cap = 3.4
    title_lines = [_poster_line(line, 24) for line in (spec.get("titleLines") or []) if _poster_line(line, 24)][:3]
    if not title_lines:
        title_lines = [_poster_line(spec.get("title"), 24) or "UNTITLED"]
    type_objects = []
    z = hero_top + 0.42
    line_gap = 0.86
    for index, line in enumerate(reversed(title_lines)):
        obj = _poster_text("Headline %d" % (len(title_lines) - index), line, title_font, 0.95, headline_mat, (0.0, 0.7, z), tilt_deg=elevation, extrude=0.09, bevel=0.016, max_width=width_cap)
        type_objects.append(obj)
        z += max(line_gap * obj.scale[2], 0.62)
    kicker = _poster_line(spec.get("kicker"), 32)
    if kicker:
        type_objects.append(_poster_text("Kicker", kicker.upper(), label_font, 0.24, ink_mat, (0.0, 0.7, z + 0.02), tilt_deg=elevation, extrude=0.02, bevel=0.004, spacing=1.35, max_width=width_cap * 0.8))
    footer_lines = [_poster_line(spec.get("location"), 40)] + [_poster_line(line, 48) for line in (spec.get("secondary") or [])[:2]]
    footer_lines = [line for line in footer_lines if line]
    fz = 0.16
    for index, line in enumerate(reversed(footer_lines)):
        type_objects.append(_poster_text("Footer %d" % index, line.upper() if index == len(footer_lines) - 1 else line, label_font, 0.2, sub_mat, (0.0, -1.35, fz), tilt_deg=elevation, extrude=0.015, bevel=0.003, spacing=1.2, max_width=width_cap * 0.9))
        fz += 0.3

    # Camera: the skill's lens + margin, framed on the whole composition (studio-shot skill step 5).
    scene = bpy.context.scene
    width = int(scene.render.resolution_x) or 1080
    height = int(scene.render.resolution_y) or 1440
    lens = bounded_number(camera_spec.get("lensMm"), 85.0, 24.0, 135.0)
    margin = bounded_number(camera_spec.get("margin"), 1.2, 1.0, 1.6)
    lo, hi = _bounds(type_objects + made + [plinth])
    center = ((lo[0] + hi[0]) / 2.0, 0.0, (lo[2] + hi[2]) / 2.0)
    span_w = (hi[0] - lo[0]) * margin
    span_h = (hi[2] - lo[2]) * margin
    long_side = 36.0
    if height >= width:
        vfov = 2.0 * math.atan((long_side / 2.0) / lens)
        hfov = 2.0 * math.atan((long_side / 2.0) * (width / height) / lens)
    else:
        hfov = 2.0 * math.atan((long_side / 2.0) / lens)
        vfov = 2.0 * math.atan((long_side / 2.0) * (height / width) / lens)
    distance = max((span_h / 2.0) / math.tan(vfov / 2.0), (span_w / 2.0) / math.tan(hfov / 2.0)) + 1.2
    bpy.ops.object.camera_add(location=_orbit(center, distance, azimuth, elevation))
    camera = bpy.context.object
    scene.camera = camera
    camera.data.lens = lens
    camera.data.sensor_width = long_side
    point_at(camera, center)
    focus = bpy.data.objects.new("Poster focus", None)
    focus.location = (0.0, 0.0, (hero_lo[2] + hero_hi[2]) / 2.0)
    bpy.context.collection.objects.link(focus)
    camera.data.dof.use_dof = True
    camera.data.dof.focus_object = focus
    camera.data.dof.aperture_fstop = bounded_number(camera_spec.get("fstop"), 11.0, 2.0, 22.0)

    # Light rig straight from the directives (lighting + studio-shot skills): key / fill / rim / accent, sized from
    # the hero's D and aimed at it (studio-shot: "everything below scales from those dimensions").
    reach = max(span_h, span_w)
    hero_center = ((hero_lo[0] + hero_hi[0]) / 2.0, 0.0, (hero_lo[2] + hero_hi[2]) / 2.0)
    key_throw = D * 3.0
    # The skills' energies are for a studio throw of a few metres; at 3×D this rig sits in that range, so the
    # skill's watts are used as given (calibrated by eye on this preset: 800 W reads as a clean product key).
    key_energy = bounded_number(lighting.get("keyEnergy"), 800.0, 50.0, 5000.0)
    fill_ratio = bounded_number(lighting.get("fillRatio"), 0.5, 0.05, 1.0)
    rim_ratio = bounded_number(lighting.get("rimRatio"), 1.0, 0.1, 3.0)
    key = _poster_light("LGT_Key_Main", _orbit(hero_center, key_throw, bounded_number(lighting.get("keyAzimuthDeg"), -45.0, -90.0, 90.0), bounded_number(lighting.get("keyElevationDeg"), 45.0, 5.0, 85.0)), hero_center, key_energy, D * bounded_number(lighting.get("keySizeFactor"), 1.0, 0.2, 3.0), _kelvin_rgb(lighting.get("keyKelvin", 3200)))
    fill = _poster_light("LGT_Fill_Soft", _orbit(hero_center, key_throw, bounded_number(lighting.get("fillAzimuthDeg"), 45.0, -90.0, 90.0), bounded_number(lighting.get("fillElevationDeg"), 20.0, 0.0, 85.0)), hero_center, key_energy * fill_ratio, D * bounded_number(lighting.get("fillSizeFactor"), 1.5, 0.2, 4.0), _kelvin_rgb(lighting.get("fillKelvin", 5500)))
    rim = _poster_light("LGT_Rim_Back", (0.0, 2.6, hero_top + D), hero_center, key_energy * rim_ratio * 0.6, D * 0.8, _kelvin_rgb(lighting.get("rimKelvin", 8000)))
    # The type sits above the hero, outside the key's cone: a soft top light keeps it legible without flattening the hero.
    type_light = _poster_light("LGT_Type_Top", (0.0, -3.0, hi[2] + 1.0), (0.0, 0.7, (hero_top + hi[2]) / 2.0), key_energy * 0.22, reach * 0.5, _kelvin_rgb(lighting.get("fillKelvin", 5500)))
    accent_light = None
    if lighting.get("accentGlow", True):
        # A pool of the palette's band colour on the wall behind the hero (lighting skill: Accent step).
        accent_light = _poster_light("LGT_Accent_Backdrop", (0.0, 0.9, hero_top), (0.0, 4.0, hero_top + 0.4), key_energy * bounded_number(lighting.get("accentRatio"), 0.18, 0.0, 1.0), reach * 0.18, tuple(min(1.0, c * 1.6 + 0.12) for c in band), shape="DISK")

    used_hdri = _poster_world(world_spec, ground_deep)
    POSTER_REPORT.update({
        "hero": hero_kind,
        "font": getattr(title_font, "name", "Blender built-in"),
        "hdri": used_hdri,
        "lensMm": lens,
        "margin": margin,
        "cameraDistance": round(distance, 3),
        "lights": [l.name for l in (key, fill, rim, type_light, accent_light) if l is not None],
        "typeLines": len(type_objects),
    })
    return len(made) + len(type_objects) + 3


def build_scene(spec, frames: int):
    bpy.ops.object.select_all(action="SELECT")
    bpy.ops.object.delete(use_global=False)
    for block in tuple(bpy.data.materials):
        bpy.data.materials.remove(block)

    world = bpy.context.scene.world or bpy.data.worlds.new("Titan world")
    bpy.context.scene.world = world
    world.color = (0.004, 0.012, 0.028)
    world.use_nodes = True
    background = world.node_tree.nodes.get("Background") if world.node_tree else None
    if background:
        background.inputs["Color"].default_value = (0.004, 0.012, 0.028, 1.0)
        background.inputs["Strength"].default_value = 0.22

    if isinstance(spec, dict) and str(spec.get("preset", "")).lower() == "noir_detective_rain":
        return build_noir_detective_scene(spec, frames)

    if isinstance(spec, dict) and str(spec.get("preset", "")).lower() == "geo_city":
        return build_geo_city_scene(spec, frames)

    if isinstance(spec, dict) and str(spec.get("preset", "")).lower() == "football_product":
        return build_football_product_scene(spec, frames)

    if isinstance(spec, dict) and str(spec.get("preset", "")).lower() == "luxury_car_product":
        return build_luxury_car_product_scene(spec, frames)

    if isinstance(spec, dict) and str(spec.get("preset", "")).lower() == "hero_traversal":
        return build_hero_traversal_scene(spec, frames)

    if isinstance(spec, dict) and str(spec.get("preset", "")).lower() == "poster_studio":
        return build_poster_studio_scene(spec, frames)

    items = spec.get("objects") if isinstance(spec, dict) else None
    if not isinstance(items, list) or not items:
        beats = spec.get("beats", []) if isinstance(spec, dict) else []
        count = min(8, max(3, len(beats) if isinstance(beats, list) else 3))
        items = [
            {
                "kind": ("cube", "sphere", "cylinder")[index % 3],
                "name": str(beats[index])[:64] if index < len(beats) else f"Scene beat {index + 1}",
                "position": [index * 2.0 - (count - 1), math.sin(index * 1.7) * 1.6, 0.8 + (index % 2) * 0.5],
                "color": [0.08 + index * 0.04, 0.42 + (index % 2) * 0.2, 0.9 - index * 0.05],
            }
            for index in range(count)
        ]

    objects = [add_object(item if isinstance(item, dict) else {}, index) for index, item in enumerate(items[:MAX_OBJECTS])]
    for index, obj in enumerate(objects):
        obj.rotation_euler = (0.0, 0.0, 0.0)
        obj.keyframe_insert(data_path="rotation_euler", frame=1)
        obj.rotation_euler = (0.1 * (index % 3), 0.2, math.tau)
        obj.keyframe_insert(data_path="rotation_euler", frame=frames)

    bpy.ops.mesh.primitive_plane_add(size=120, location=(0, 0, 0))
    ground = bpy.context.object
    ground.name = "Titan stage"
    ground.data.materials.append(material("Titan stage material", [0.025, 0.055, 0.09]))

    bpy.ops.object.light_add(type="AREA", location=(2, -4, 9))
    key = bpy.context.object
    key.data.energy = 1500
    key.data.shape = "DISK"
    key.data.size = 7
    bpy.ops.object.light_add(type="AREA", location=(-7, 3, 5))
    fill = bpy.context.object
    fill.data.energy = 900
    fill.data.color = (0.12, 0.55, 1.0)
    fill.data.size = 6
    bpy.ops.object.light_add(type="AREA", location=(1, 8, 7))
    rim = bpy.context.object
    rim.data.energy = 1100
    rim.data.color = (0.35, 0.18, 1.0)
    rim.data.size = 5

    bpy.ops.object.camera_add(location=(13, -17, 11), rotation=(math.radians(66), 0, math.radians(38)))
    camera = bpy.context.object
    bpy.context.scene.camera = camera
    constraint = camera.constraints.new(type="TRACK_TO")
    target = bpy.data.objects.new("Titan camera target", None)
    target.location = (0, 0, 1.4)
    bpy.context.collection.objects.link(target)
    constraint.target = target
    constraint.track_axis = "TRACK_NEGATIVE_Z"
    constraint.up_axis = "UP_Y"
    camera.data.lens = 52
    camera.data.dof.use_dof = True
    camera.data.dof.focus_object = target
    camera.data.dof.aperture_fstop = 5.6

    camera.location = (13, -17, 11)
    camera.keyframe_insert(data_path="location", frame=1)
    camera.location = (-13, -17, 9)
    camera.keyframe_insert(data_path="location", frame=frames)
    return len(objects)


def _mesh_objects():
    return [obj for obj in bpy.context.scene.objects if obj.type == "MESH" and obj.data is not None]


def ensure_uv(obj) -> bool:
    """Guarantee the mesh has a UV layout so a texture can be baked onto it.

    A freshly added primitive already carries a UV map, but imported glTF meshes
    may not.  Smart-project only when the mesh has none, and only ever touches
    that one object.
    """
    if obj.type != "MESH" or obj.data is None:
        return False
    if len(obj.data.uv_layers) > 0:
        return True
    bpy.ops.object.select_all(action="DESELECT")
    obj.select_set(True)
    bpy.context.view_layer.objects.active = obj
    bpy.ops.object.mode_set(mode="EDIT")
    bpy.ops.mesh.select_all(action="SELECT")
    bpy.ops.uv.smart_project(angle_limit=math.radians(66.0), island_margin=0.02)
    bpy.ops.object.mode_set(mode="OBJECT")
    return len(obj.data.uv_layers) > 0


def _prepare_bake_target(obj, resolution: int):
    """Add an Image Texture node (the bake destination) to every material on obj.

    Blender bakes into the ACTIVE image node of the active material; the node is
    later wired into Base Color so the glTF exporter embeds the baked result.
    """
    image = bpy.data.images.new(name=("bake_" + obj.name)[:60], width=resolution, height=resolution, alpha=False)
    targets = []
    for slot in obj.material_slots:
        mat = slot.material
        if mat is None:
            continue
        if not mat.use_nodes:
            mat.use_nodes = True
        nodes = mat.node_tree.nodes
        tex = nodes.new("ShaderNodeTexImage")
        tex.image = image
        tex.select = True
        nodes.active = tex
        targets.append((mat, tex))
    return image, targets


def _wire_baked_texture(mat, tex) -> None:
    tree = mat.node_tree
    if tree is None:
        return
    shader = tree.nodes.get("Principled BSDF")
    if shader is None:
        return
    base_color = shader.inputs.get("Base Color")
    if base_color is not None:
        tree.links.new(tex.outputs["Color"], base_color)


def _select_cycles_device(scene) -> str:
    """Use a GPU compute device when one exists, else CPU. Never fails the bake."""
    try:
        addon = bpy.context.preferences.addons.get("cycles")
        if addon is not None:
            cprefs = addon.preferences
            for compute in ("METAL", "OPTIX", "CUDA", "HIP", "ONEAPI"):
                try:
                    cprefs.compute_device_type = compute
                    cprefs.get_devices()
                    if any(getattr(dev, "use", False) for dev in cprefs.devices):
                        scene.cycles.device = "GPU"
                        return "GPU:" + compute
                except Exception:
                    continue
    except Exception:
        pass
    scene.cycles.device = "CPU"
    return "CPU"


def bake_scene(bake_type: str, resolution: int, samples: int) -> int:
    """Real Cycles bake of every mesh in the scene into a packed texture.

    Returns the number of objects that were successfully baked.  DIFFUSE-color is
    the default because it is deterministic and needs no scene lighting; COMBINED
    bakes full lighting when the caller asks for it.
    """
    resolution = int(min(MAX_BAKE_RESOLUTION, max(64, resolution)))
    samples = int(min(MAX_BAKE_SAMPLES, max(1, samples)))
    bake_type = "COMBINED" if str(bake_type).upper() == "COMBINED" else "DIFFUSE"

    scene = bpy.context.scene
    scene.render.engine = "CYCLES"
    device = _select_cycles_device(scene)
    scene.cycles.samples = samples
    try:
        scene.cycles.use_denoising = True
    except Exception:
        pass
    bake = scene.render.bake
    bake.use_selected_to_active = False
    if bake_type == "DIFFUSE":
        bake.use_pass_direct = False
        bake.use_pass_indirect = False
        bake.use_pass_color = True
    print("TITAN_BAKE type=%s resolution=%d samples=%d device=%s" % (bake_type, resolution, samples, device), file=sys.stderr)

    baked = 0
    for obj in _mesh_objects()[:MAX_OBJECTS]:
        if not obj.data.materials:
            obj.data.materials.append(material("Bake base %d" % baked, [0.5, 0.52, 0.58]))
        if not ensure_uv(obj):
            continue
        image, targets = _prepare_bake_target(obj, resolution)
        if not targets:
            continue
        bpy.ops.object.select_all(action="DESELECT")
        obj.select_set(True)
        bpy.context.view_layer.objects.active = obj
        try:
            bpy.ops.object.bake(type=bake_type)
        except RuntimeError as error:
            print("TITAN_BAKE_SKIP %s: %s" % (obj.name, str(error)[:160]), file=sys.stderr)
            continue
        for mat, tex in targets:
            _wire_baked_texture(mat, tex)
        try:
            image.pack()
        except Exception:
            pass
        baked += 1
    return baked


def import_glb_scene(path: str):
    """Import a .glb into a cleared scene and return the imported mesh objects."""
    source = Path(path).resolve()
    if not source.exists():
        raise RuntimeError("REBAKE_INPUT_MISSING: %s" % source)
    bpy.ops.object.select_all(action="SELECT")
    bpy.ops.object.delete(use_global=False)
    before = set(bpy.data.objects)
    bpy.ops.import_scene.gltf(filepath=str(source))
    imported = [obj for obj in bpy.data.objects if obj not in before]
    return imported


def export_glb(output: Path) -> None:
    output.parent.mkdir(parents=True, exist_ok=True)
    bpy.ops.export_scene.gltf(filepath=str(output), export_format="GLB", export_animations=False, export_image_format="AUTO")


def render_rebake(input_glb, output: Path, bake_type: str, resolution: int, samples: int) -> int:
    """Re-bake pass: ingest an assembled .glb (e.g. from Godot), bake high-res
    shading onto it, and export the re-baked .glb. Never builds a procedural
    scene — it works only from the geometry it was handed."""
    if not input_glb:
        raise RuntimeError("REBAKE_REQUIRES_INPUT_GLB")
    imported = import_glb_scene(str(input_glb))
    mesh_count = len([o for o in imported if o.type == "MESH"])
    if mesh_count == 0:
        raise RuntimeError("REBAKE_INPUT_HAS_NO_MESH")
    # COMBINED needs light; add a neutral key so a lighting bake is not black.
    if str(bake_type).upper() == "COMBINED":
        bpy.ops.object.light_add(type="SUN", location=(6, -6, 10))
        bpy.context.object.data.energy = 4.0
    baked = bake_scene(bake_type, resolution, samples)
    # Zero re-baked objects means the re-bake produced nothing — fail honestly.
    if baked <= 0:
        raise RuntimeError("REBAKE_PRODUCED_ZERO_BAKES")
    export_glb(output)
    return baked


def video_encoder_args(ffmpeg: str) -> list:
    """Encode on the media engine when the machine has one.

    Apple silicon has dedicated encode silicon, and VideoToolbox reaches it.
    Measured here on 6s of 1080p30: libx264 cost 14.25s of CPU, h264_videotoolbox
    1.60s — the same job for a ninth of the CPU. On a machine the operator is
    trying to work on WHILE it renders, that is the difference between a usable
    laptop and an unusable one.

    h264 rather than hevc deliberately: these are storefront and marketing videos
    that must play everywhere, and HEVC in an mp4 still has real playback gaps.
    HEVC would be a smaller file that some customer cannot watch.

    Falls back to libx264 when there is no hardware encoder, because a slow video
    beats no video — but the caller can see which happened from the log line.
    """
    try:
        probe = subprocess.run(
            [ffmpeg, "-hide_banner", "-encoders"],
            stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
            text=True, timeout=15, check=False,
        )
        if "h264_videotoolbox" in probe.stdout:
            # VideoToolbox ignores -crf; -b:v is how quality is requested. 12M is
            # visually clean for 1080p product footage.
            print("TITAN_ENCODER=h264_videotoolbox (media engine)", file=sys.stderr)
            return ["-c:v", "h264_videotoolbox", "-b:v", "12M"]
    except Exception:
        pass
    print("TITAN_ENCODER=libx264 (software, ~9x the CPU)", file=sys.stderr)
    return ["-c:v", "libx264", "-preset", "medium", "-crf", "16"]


RENDER_REPORT = {}


def _setup_compositor(scene, *, threshold=0.8, size=0.5, strength=1.0, balance=None) -> str:
    """Fog-glow glare (+ an optional lift/gamma/gain grade) on both compositor APIs: 4.x scene.node_tree and
    5.x scene.compositing_node_group (a node group with a Group Output). Never fatal: returns what attached."""
    tree = None
    legacy = False
    try:
        scene.use_nodes = True
        tree = scene.node_tree
        legacy = tree is not None
    except Exception:
        tree = None
    try:
        if tree is None:
            tree = bpy.data.node_groups.new("Titan compositor", "CompositorNodeTree")
            tree.interface.new_socket(name="Image", in_out="OUTPUT", socket_type="NodeSocketColor")
            scene.compositing_node_group = tree
        tree.nodes.clear()
        layers = tree.nodes.new("CompositorNodeRLayers")
        glare = tree.nodes.new("CompositorNodeGlare")
        if legacy:
            glare.glare_type = "FOG_GLOW"
            glare.quality = "HIGH"
            glare.threshold = threshold
            glare.size = int(round(6 + 3 * size))
        else:
            glare.inputs["Type"].default_value = "Fog Glow"
            glare.inputs["Quality"].default_value = "High"
            glare.inputs["Threshold"].default_value = threshold
            glare.inputs["Size"].default_value = size
            glare.inputs["Strength"].default_value = strength
        tree.links.new(layers.outputs["Image"], glare.inputs["Image"])
        last = glare.outputs["Image"]
        graded = False
        if balance:
            grade = tree.nodes.new("CompositorNodeColorBalance")
            for key, legacy_attr, socket_id in (("lift", "lift", "Color Lift"), ("gamma", "gamma", "Color Gamma"), ("gain", "gain", "Color Gain")):
                rgb = bounded_vector(balance.get(key), [1.0, 1.0, 1.0], 0.5, 1.5)
                if legacy:
                    setattr(grade, legacy_attr, rgb)
                else:
                    target = next((i for i in grade.inputs if i.identifier == socket_id), None)
                    if target is not None:
                        target.default_value = (*rgb, 1.0)
            tree.links.new(last, grade.inputs["Image"])
            last = grade.outputs["Image"]
            graded = True
        if legacy:
            out = tree.nodes.new("CompositorNodeComposite")
            tree.links.new(last, out.inputs["Image"])
        else:
            out = tree.nodes.new("NodeGroupOutput")
            tree.links.new(last, out.inputs[0])
        return ("glare+grade" if graded else "glare") + (" (4.x)" if legacy else " (5.x)")
    except Exception as error:
        print("TITAN_COMPOSITOR_SKIPPED: %s" % str(error)[:160], file=sys.stderr)
        return "skipped"


def render(spec, kind: str, output: Path, width: int, height: int, frames: int, input_glb=None, bake_type="DIFFUSE", bake_resolution=1024, bake_samples=16):
    scene = bpy.context.scene
    # The re-bake pass ingests an already-assembled .glb and must NOT build a new
    # procedural scene, so it is handled before build_scene.
    if kind == "rebake":
        output.parent.mkdir(parents=True, exist_ok=True)
        return render_rebake(input_glb, output, bake_type, bake_resolution, bake_samples)

    # Resolution first: the poster preset frames its camera from the output aspect.
    scene.render.resolution_x = width
    scene.render.resolution_y = height
    scene.render.resolution_percentage = 100
    object_count = build_scene(spec, frames)
    poster = isinstance(spec, dict) and str(spec.get("preset", "")).lower() == "poster_studio"
    render_spec = spec.get("render") if poster and isinstance(spec.get("render"), dict) else {}
    grade_spec = spec.get("grade") if poster and isinstance(spec.get("grade"), dict) else {}
    # Blender 5.x exposes the current Eevee engine as BLENDER_EEVEE. Only the poster preset may ask for Cycles
    # (its studio-shot skill renders the final in Cycles); every other preset keeps its proven Eevee path.
    scene.render.engine = "BLENDER_EEVEE"
    RENDER_REPORT["engine"] = "BLENDER_EEVEE"
    if kind == "image" and str(render_spec.get("engine", "")).upper() == "CYCLES":
        try:
            scene.render.engine = "CYCLES"
            scene.cycles.samples = int(bounded_number(render_spec.get("samples"), 64, 8, 1024))
            scene.cycles.use_denoising = bool(render_spec.get("denoise", True))
            scene.cycles.max_bounces = 8
            RENDER_REPORT["engine"] = "CYCLES"
            RENDER_REPORT["device"] = _select_cycles_device(scene)
            RENDER_REPORT["samples"] = scene.cycles.samples
        except Exception as cycles_error:
            scene.render.engine = "BLENDER_EEVEE"
            RENDER_REPORT["engine"] = "BLENDER_EEVEE"
            RENDER_REPORT["cyclesRefused"] = str(cycles_error)[:160]
    elif kind == "image" and render_spec:
        try:
            scene.eevee.taa_render_samples = int(bounded_number(render_spec.get("samples"), 64, 8, 1024))
            RENDER_REPORT["samples"] = scene.eevee.taa_render_samples
        except Exception:
            pass
    scene.render.film_transparent = False
    scene.render.image_settings.file_format = "PNG"
    scene.render.image_settings.color_mode = "RGBA"
    scene.render.image_settings.color_depth = "8"
    scene.render.use_file_extension = True
    scene.render.filepath = str(output)
    # Filmic AgX plus subtle bloom/glare in the compositor gives practical
    # lights a cinematic response while remaining deterministic and local.
    # (On Blender 5.x scene.node_tree is gone, so this glare silently never ran
    # until _setup_compositor learned the 5.x node-group API.)
    glare_spec = grade_spec.get("glare") if isinstance(grade_spec.get("glare"), dict) else {}
    RENDER_REPORT["compositor"] = _setup_compositor(
        scene,
        threshold=bounded_number(glare_spec.get("threshold"), 0.8, 0.0, 10.0),
        size=bounded_number(glare_spec.get("size"), 0.5, 0.0, 1.0),
        strength=bounded_number(glare_spec.get("strength"), 1.0, 0.0, 1.0),
        balance=grade_spec.get("balance") if isinstance(grade_spec.get("balance"), dict) else None,
    )
    look = str(grade_spec.get("look") or "AgX - Medium High Contrast")
    for candidate in (look, "AgX - Medium High Contrast"):
        try:
            scene.view_settings.look = candidate
            RENDER_REPORT["look"] = candidate
            break
        except TypeError:
            continue
    exposure = grade_spec.get("exposure")
    if exposure is not None:
        scene.view_settings.exposure = bounded_number(exposure, 0.0, -3.0, 3.0)

    output.parent.mkdir(parents=True, exist_ok=True)
    if kind == "image":
        scene.render.filepath = str(output)
        bpy.ops.render.render(write_still=True)
    elif kind == "3d_model":
        scene.render.filepath = str(output.with_suffix(".png"))
        bpy.ops.render.render(write_still=True)
        bpy.ops.wm.save_as_mainfile(filepath=str(output.with_suffix(".blend")), check_existing=False)
        bpy.ops.export_scene.gltf(filepath=str(output), export_format="GLB", export_animations=True)
    elif kind == "baked_glb":
        # Preview still first (EEVEE, cheap), then a REAL Cycles texture bake, then
        # export the baked GLB. The bake — not the primitive geometry — is what
        # makes this the first half of the Blender->Godot render round-trip. The
        # preview is a best-effort nicety: an EEVEE preview can fail on a headless
        # box without a GPU context, and that must NOT abort the bake, which is the
        # actual deliverable and runs on Cycles (CPU-capable).
        try:
            scene.render.filepath = str(output.with_suffix(".png"))
            bpy.ops.render.render(write_still=True)
        except Exception as preview_error:
            print("TITAN_BAKED_PREVIEW_SKIP: %s" % str(preview_error)[:160], file=sys.stderr)
        baked = bake_scene(bake_type, bake_resolution, bake_samples)
        print("TITAN_BAKED_OBJECTS=%d" % baked, file=sys.stderr)
        # A GLB with zero baked objects is not a baked asset — fail honestly rather
        # than exporting an unbaked container and reporting ok.
        if baked <= 0:
            raise RuntimeError("BAKED_GLB_PRODUCED_ZERO_BAKES")
        export_glb(output)
        # Report the ACTUAL number of baked objects, not the scene object count.
        object_count = baked
    elif kind == "video":
        scene.frame_start = 1
        scene.frame_end = frames
        scene.render.fps = 24
        frames_dir = output.parent / f".{output.stem}-frames"
        shutil.rmtree(frames_dir, ignore_errors=True)
        frames_dir.mkdir(parents=True, exist_ok=True)
        scene.render.image_settings.file_format = "PNG"
        # Blender's PNG compression default (15%, i.e. libpng level ~1) is left
        # ALONE deliberately. Dropping it to 0 was tried and measured here on 96
        # frames of 1080p: it saves 1.2s of CPU (4.35s -> 3.16s) and costs 599MB
        # of frames on disk instead of 23MB. On a 30s render that is ~4.5GB of
        # temporary churn on a laptop with 8GB of RAM, to save about a second.
        # Level 9 is the genuinely bad choice (21.2s CPU for 20.5MB) but nothing
        # here selects it.
        scene.render.filepath = str(frames_dir / "frame-")
        bpy.ops.render.render(animation=True)
        ffmpeg = shutil.which("ffmpeg")
        if not ffmpeg:
            raise RuntimeError("FFMPEG_NOT_AVAILABLE")
        encoded = subprocess.run(
            [ffmpeg, "-hide_banner", "-loglevel", "error", "-y", "-framerate", "24", "-i", str(frames_dir / "frame-%04d.png"), *video_encoder_args(ffmpeg), "-pix_fmt", "yuv420p", "-movflags", "+faststart", str(output)],
            stdin=subprocess.DEVNULL,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
            timeout=60,
            check=False,
        )
        shutil.rmtree(frames_dir, ignore_errors=True)
        if encoded.returncode != 0 or not output.exists():
            raise RuntimeError(f"FFMPEG_FAILED: {encoded.stderr[:300]}")
    else:
        raise ValueError(f"unsupported worker kind: {kind}")
    return object_count


def main():
    argv = sys.argv[sys.argv.index("--") + 1 :] if "--" in sys.argv else []
    parser = argparse.ArgumentParser()
    parser.add_argument("--request", required=True)
    parser.add_argument("--output", required=True)
    parser.add_argument("--kind", choices=("image", "video", "3d_model", "baked_glb", "rebake"), required=True)
    args = parser.parse_args(argv)
    request_path = Path(args.request).resolve()
    output_path = Path(args.output).resolve()
    payload = json.loads(request_path.read_text(encoding="utf-8"))
    width = int(bounded_number(payload.get("width"), 1280, 320, 3840))
    height = int(bounded_number(payload.get("height"), 720, 180, 2160))
    frames = int(bounded_number(payload.get("frames"), 24, 8, MAX_FRAMES))
    bake_type = str(payload.get("bakeType", "DIFFUSE"))
    bake_resolution = int(bounded_number(payload.get("bakeResolution"), 1024, 64, MAX_BAKE_RESOLUTION))
    bake_samples = int(bounded_number(payload.get("bakeSamples"), 16, 1, MAX_BAKE_SAMPLES))
    input_glb = payload.get("inputGlb")
    count = render(payload.get("scene", {}), args.kind, output_path, width, height, frames, input_glb=input_glb, bake_type=bake_type, bake_resolution=bake_resolution, bake_samples=bake_samples)
    print(json.dumps({"ok": True, "kind": args.kind, "output": str(output_path), "objectCount": count, "bakedObjects": count if args.kind in ("baked_glb", "rebake") else None, "width": width, "height": height, "frames": frames, "bakeResolution": bake_resolution, "networkUsed": False, "render": RENDER_REPORT, **({"poster": POSTER_REPORT} if POSTER_REPORT else {})}))


if __name__ == "__main__":
    try:
        main()
    except Exception as error:
        print(json.dumps({"ok": False, "error": str(error)[:500], "networkUsed": False}))
        raise
