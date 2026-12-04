# PLACEMENT RENDER — place a set of items (each a REAL library .glb, or a primitive box fallback) at
# given positions and render one framed daylight still. The general "here is a scene of placed objects,
# some real meshes some boxes" renderer — used to render a DIMOS spatial map with real furniture meshes.
# Deterministic, offline. Run: blender --background --factory-startup --python render_placement.py --
#   --spec scene.json --output out.png
# spec = { "items": [ {"name","position":[x,y,z],"size":[sx,sy,sz],"yaw":rad,"assetPath"?,"color"?:[r,g,b]} ] }
# An item with assetPath places that mesh (uniform-scaled so its height = size.z*2, base on the ground,
# rotated by yaw); otherwise a coloured box of half-extents `size` is placed. A failed import falls back
# to the box — never a missing object.

import bpy
import sys
import json
import math
import argparse
from mathutils import Vector


def clear_scene():
    bpy.ops.object.select_all(action="SELECT")
    bpy.ops.object.delete(use_global=False)
    for m in tuple(bpy.data.materials):
        bpy.data.materials.remove(m)


def mat(name, rgb):
    m = bpy.data.materials.new(name[:48])
    m.use_nodes = True
    b = m.node_tree.nodes.get("Principled BSDF")
    if b:
        b.inputs["Base Color"].default_value = (rgb[0], rgb[1], rgb[2], 1.0)
        b.inputs["Roughness"].default_value = 0.7
    return m


def world_bounds(obj):
    lo = Vector((1e18, 1e18, 1e18))
    hi = Vector((-1e18, -1e18, -1e18))
    for c in obj.bound_box:
        w = obj.matrix_world @ Vector(c)
        lo.x = min(lo.x, w.x); lo.y = min(lo.y, w.y); lo.z = min(lo.z, w.z)
        hi.x = max(hi.x, w.x); hi.y = max(hi.y, w.y); hi.z = max(hi.z, w.z)
    return lo, hi


def add_box(name, pos, size, rgb):
    bpy.ops.mesh.primitive_cube_add(location=(pos[0], pos[1], max(pos[2], size[2])))
    o = bpy.context.object
    o.name = name[:60]
    o.scale = (max(0.02, size[0]), max(0.02, size[1]), max(0.02, size[2]))
    o.data.materials.append(mat(name + "-mat", rgb))
    return o


def import_joined(asset_path):
    """Import a .glb and join its meshes into one object; return it (or None). Cleans up non-mesh imports
    BEFORE the join invalidates merged mesh refs."""
    before = set(bpy.data.objects)
    try:
        bpy.ops.import_scene.gltf(filepath=asset_path)
    except Exception:
        return None
    imported = [o for o in bpy.data.objects if o not in before]
    meshes = [o for o in imported if o.type == "MESH"]
    non_mesh = [o for o in imported if o.type != "MESH"]
    if not meshes:
        for o in imported:
            try: bpy.data.objects.remove(o, do_unlink=True)
            except Exception: pass
        return None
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
    return obj


def mat_from_colmajor(c):
    from mathutils import Matrix
    return Matrix((
        (c[0], c[4], c[8], c[12]),
        (c[1], c[5], c[9], c[13]),
        (c[2], c[6], c[10], c[14]),
        (c[3], c[7], c[11], c[15]),
    ))


def place_asset_matrix(asset_path, matrix):
    """Place a real mesh using a full world matrix verbatim (the 3D-Tiles recentered ENU placement)."""
    obj = import_joined(asset_path)
    if obj is None or not matrix or len(matrix) != 16:
        return obj
    obj.matrix_world = mat_from_colmajor(matrix)
    return obj


def place_asset(asset_path, pos, size, yaw):
    obj = import_joined(asset_path)
    if obj is None:
        return None
    obj.rotation_euler = (0.0, 0.0, 0.0)
    bpy.ops.object.transform_apply(location=True, rotation=True, scale=True)
    bpy.context.view_layer.update()
    dims = obj.dimensions
    target_h = max(0.1, size[2] * 2.0)
    s = target_h / max(dims.z, 1e-4)  # UNIFORM scale to target height (keeps furniture proportions)
    obj.scale = (s, s, s)
    obj.rotation_euler = (0.0, 0.0, yaw)
    bpy.context.view_layer.update()
    lo, hi = world_bounds(obj)
    obj.location.x += pos[0] - (lo.x + hi.x) / 2.0
    obj.location.y += pos[1] - (lo.y + hi.y) / 2.0
    obj.location.z += 0.0 - lo.z
    return obj


def main():
    argv = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
    parser = argparse.ArgumentParser()
    parser.add_argument("--spec", required=True)
    parser.add_argument("--output", required=True)
    parser.add_argument("--res", type=int, default=1600)
    args = parser.parse_args(argv)

    with open(args.spec, "r") as f:
        spec = json.load(f)
    items = spec.get("items", []) if isinstance(spec, dict) else []

    clear_scene()
    real = 0
    box = 0
    for it in items:
        pos = it.get("position", [0, 0, 0])
        size = it.get("size", [0.5, 0.5, 0.5])
        yaw = float(it.get("yaw", 0.0))
        name = str(it.get("name", "item"))
        color = it.get("color", [0.66, 0.66, 0.68])
        placed = None
        if it.get("assetPath") and it.get("matrix"):
            placed = place_asset_matrix(it["assetPath"], it["matrix"])
        elif it.get("assetPath"):
            placed = place_asset(it["assetPath"], pos, size, yaw)
        if placed is None:
            add_box(name, pos, size, color)
            box += 1
        else:
            real += 1
    print("SOLOMON_PLACEMENT real=%d box=%d" % (real, box))

    # Frame the whole scene.
    lo = Vector((1e18, 1e18, 1e18)); hi = Vector((-1e18, -1e18, -1e18))
    for o in bpy.data.objects:
        if o.type != "MESH":
            continue
        l, h = world_bounds(o)
        lo.x = min(lo.x, l.x); lo.y = min(lo.y, l.y); lo.z = min(lo.z, l.z)
        hi.x = max(hi.x, h.x); hi.y = max(hi.y, h.y); hi.z = max(hi.z, h.z)
    if lo.x > hi.x:
        lo = Vector((-1, -1, 0)); hi = Vector((1, 1, 1))
    center = (lo + hi) / 2.0
    radius = max((hi - lo).length / 2.0, 1.0)

    world = bpy.context.scene.world or bpy.data.worlds.new("W")
    bpy.context.scene.world = world
    world.use_nodes = True
    bg = world.node_tree.nodes.get("Background")
    if bg:
        bg.inputs["Color"].default_value = (0.42, 0.52, 0.66, 1.0)
        bg.inputs["Strength"].default_value = 0.55

    bpy.ops.mesh.primitive_plane_add(size=radius * 2.4, location=(center.x, center.y, 0.0))
    bpy.context.object.data.materials.append(mat("Floor", [0.52, 0.50, 0.47]))

    bpy.ops.object.light_add(type="SUN", location=(center.x + radius, center.y - radius, center.z + radius * 3))
    bpy.context.object.data.energy = 3.0
    bpy.context.object.rotation_euler = (math.radians(50), math.radians(10), math.radians(40))
    bpy.ops.object.light_add(type="AREA", location=(center.x - radius, center.y + radius, center.z + radius * 2))
    fill = bpy.context.object
    fill.data.energy = max(120.0, radius * radius * 6.0)
    fill.data.size = max(4.0, radius * 2)
    fill.data.color = (0.80, 0.86, 1.0)

    target = bpy.data.objects.new("Target", None)
    target.location = center
    bpy.context.collection.objects.link(target)
    dist = radius * 1.7
    bpy.ops.object.camera_add(location=(center.x + dist * 0.7, center.y - dist, center.z + dist * 0.6))
    cam = bpy.context.object
    bpy.context.scene.camera = cam
    cam.data.lens = 44
    cam.data.clip_end = max(1000.0, dist * 8)
    con = cam.constraints.new(type="TRACK_TO")
    con.target = target
    con.track_axis = "TRACK_NEGATIVE_Z"
    con.up_axis = "UP_Y"

    scene = bpy.context.scene
    scene.render.resolution_x = args.res
    scene.render.resolution_y = int(args.res * 0.62)
    scene.render.filepath = args.output
    bpy.ops.render.render(write_still=True)
    print("SOLOMON_PLACEMENT_OUT=%s" % args.output)


main()
