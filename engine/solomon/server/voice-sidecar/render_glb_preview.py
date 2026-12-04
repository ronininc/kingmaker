# GLB PREVIEW — import a single .glb and render one framed daylight still. Used to visually confirm that
# a mesh (e.g. one extracted from a 3D-Tiles b3dm) is real, renderable geometry. Deterministic, offline.
# Run: blender --background --factory-startup --python render_glb_preview.py -- --input x.glb --output y.png

import bpy
import sys
import math
import argparse
from mathutils import Vector


def main():
    argv = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
    parser = argparse.ArgumentParser()
    parser.add_argument("--input", required=True, action="append", help="glb path; repeatable to compose several")
    parser.add_argument("--output", required=True)
    parser.add_argument("--res", type=int, default=1200)
    args = parser.parse_args(argv)

    bpy.ops.object.select_all(action="SELECT")
    bpy.ops.object.delete(use_global=False)
    for m in tuple(bpy.data.materials):
        bpy.data.materials.remove(m)

    before = set(bpy.data.objects)
    for path in args.input:
        bpy.ops.import_scene.gltf(filepath=path)
    meshes = [o for o in bpy.data.objects if o not in before and o.type == "MESH"]
    if not meshes:
        raise RuntimeError("no mesh imported from %s" % ", ".join(args.input))

    # World bounds of everything imported → center + radius, to frame the camera.
    lo = Vector((1e18, 1e18, 1e18))
    hi = Vector((-1e18, -1e18, -1e18))
    for o in meshes:
        for corner in o.bound_box:
            w = o.matrix_world @ Vector(corner)
            lo.x = min(lo.x, w.x); lo.y = min(lo.y, w.y); lo.z = min(lo.z, w.z)
            hi.x = max(hi.x, w.x); hi.y = max(hi.y, w.y); hi.z = max(hi.z, w.z)
    center = (lo + hi) / 2.0
    radius = max((hi - lo).length / 2.0, 0.5)

    # Daytime world.
    world = bpy.context.scene.world or bpy.data.worlds.new("Preview world")
    bpy.context.scene.world = world
    world.use_nodes = True
    bg = world.node_tree.nodes.get("Background")
    if bg:
        bg.inputs["Color"].default_value = (0.46, 0.58, 0.74, 1.0)
        bg.inputs["Strength"].default_value = 1.1

    # Sun + soft fill.
    bpy.ops.object.light_add(type="SUN", location=(center.x + radius, center.y - radius, center.z + radius * 3))
    bpy.context.object.data.energy = 4.5
    bpy.context.object.rotation_euler = (math.radians(52), math.radians(8), math.radians(35))
    bpy.ops.object.light_add(type="AREA", location=(center.x - radius, center.y + radius, center.z + radius * 2))
    fill = bpy.context.object
    fill.data.energy = max(400.0, radius * radius * 40.0)
    fill.data.size = max(3.0, radius * 2)
    fill.data.color = (0.72, 0.82, 1.0)

    # 3/4 camera framed on the bounds.
    target = bpy.data.objects.new("Preview target", None)
    target.location = center
    bpy.context.collection.objects.link(target)
    dist = radius * 3.2
    bpy.ops.object.camera_add(location=(center.x + dist * 0.7, center.y - dist, center.z + dist * 0.55))
    cam = bpy.context.object
    bpy.context.scene.camera = cam
    cam.data.lens = 42
    cam.data.clip_end = max(1000.0, dist * 8)
    con = cam.constraints.new(type="TRACK_TO")
    con.target = target
    con.track_axis = "TRACK_NEGATIVE_Z"
    con.up_axis = "UP_Y"

    scene = bpy.context.scene
    scene.render.resolution_x = args.res
    scene.render.resolution_y = int(args.res * 0.66)
    scene.render.filepath = args.output
    bpy.ops.render.render(write_still=True)
    print("SOLOMON_GLB_PREVIEW=%s" % args.output)


main()
