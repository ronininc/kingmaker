# ASSET AUTHORING — Blender-authored base meshes for the render asset library.
#
# Builds a real, composed base mesh for one `--kind` and exports it as a .glb. These are the parts the
# construction lane LAYERS together ("as-we-go") — authored once, reused per turn, so nothing is
# generated on the fly. Deterministic, offline, no external assets. Runs headless: `blender --background
# --factory-startup --python asset_authoring.py -- --kind <kind> --output <path.glb>`.

import bpy
import sys
import math
import argparse


def clear_scene():
    bpy.ops.object.select_all(action="SELECT")
    bpy.ops.object.delete(use_global=False)
    for block in tuple(bpy.data.materials):
        bpy.data.materials.remove(block)


def mat(name, rgb, metallic=0.0, roughness=0.6, emission=None, emission_strength=0.0):
    m = bpy.data.materials.new(name[:48])
    m.use_nodes = True
    bsdf = m.node_tree.nodes.get("Principled BSDF") if m.node_tree else None
    if bsdf:
        bsdf.inputs["Base Color"].default_value = (rgb[0], rgb[1], rgb[2], 1.0)
        bsdf.inputs["Metallic"].default_value = metallic
        bsdf.inputs["Roughness"].default_value = roughness
        if emission is not None:
            ei = bsdf.inputs.get("Emission Color") or bsdf.inputs.get("Emission")
            if ei:
                ei.default_value = (emission[0], emission[1], emission[2], 1.0)
            si = bsdf.inputs.get("Emission Strength")
            if si:
                si.default_value = emission_strength
    return m


def box(name, loc, scale, material):
    bpy.ops.mesh.primitive_cube_add(location=loc)
    o = bpy.context.object
    o.name = name
    o.scale = scale
    o.data.materials.append(material)
    return o


def cyl(name, loc, radius, depth, material, verts=24):
    bpy.ops.mesh.primitive_cylinder_add(vertices=verts, radius=radius, depth=depth, location=loc)
    o = bpy.context.object
    o.name = name
    o.data.materials.append(material)
    return o


def sphere(name, loc, scale, material):
    bpy.ops.mesh.primitive_uv_sphere_add(segments=20, ring_count=12, location=loc)
    o = bpy.context.object
    o.name = name
    o.scale = scale
    o.data.materials.append(material)
    for p in o.data.polygons:
        p.use_smooth = True
    return o


def build_tree_broadleaf():
    cyl("Trunk", (0, 0, 1.5), 0.22, 3.0, mat("Bark", [0.28, 0.18, 0.10], roughness=0.92))
    leaves = mat("Leaves", [0.15, 0.40, 0.14], roughness=0.85)
    sphere("Canopy", (0, 0, 4.6), (2.4, 2.4, 2.7), leaves)
    sphere("Canopy2", (1.1, 0.4, 4.0), (1.4, 1.4, 1.5), leaves)
    sphere("Canopy3", (-1.0, -0.5, 4.2), (1.5, 1.5, 1.6), leaves)


def build_streetlight():
    steel = mat("Steel", [0.32, 0.34, 0.37], metallic=0.7, roughness=0.35)
    cyl("Pole", (0, 0, 4.4), 0.14, 8.8, steel)
    box("Arm", (0.7, 0, 8.6), (0.7, 0.08, 0.08), steel)
    box("Lamp", (1.35, 0, 8.5), (0.22, 0.16, 0.1), mat("Lamp", [1.0, 0.95, 0.75], roughness=0.2, emission=[1.0, 0.93, 0.72], emission_strength=3.0))


def build_sedan():
    body = mat("Car body", [0.12, 0.22, 0.5], metallic=0.5, roughness=0.28)
    glass = mat("Car glass", [0.2, 0.28, 0.32], metallic=0.4, roughness=0.1)
    tire = mat("Tire", [0.03, 0.03, 0.035], roughness=0.9)
    box("Body", (0, 0, 0.55), (0.9, 2.3, 0.35), body)
    box("Cabin", (0, -0.1, 1.05), (0.78, 1.1, 0.35), glass)
    for wx, wy in [(0.9, 1.5), (-0.9, 1.5), (0.9, -1.5), (-0.9, -1.5)]:
        cyl("Wheel", (wx, wy, 0.35), 0.34, 0.25, tire, verts=18)
        bpy.context.object.rotation_euler = (0, math.radians(90), 0)


def build_tower_glass():
    glass = mat("Curtain wall", [0.42, 0.55, 0.66], metallic=0.6, roughness=0.1)
    concrete = mat("Podium", [0.5, 0.5, 0.5], roughness=0.7)
    box("Podium", (0, 0, 4.0), (9, 9, 4.0), concrete)
    box("Body", (0, 0, 32.0), (6.5, 6.5, 24.0), glass)
    box("Crown", (0, 0, 57.5), (4.0, 4.0, 2.0), glass)


def build_lowrise():
    box("Block", (0, 0, 4.0), (9, 9, 4.0), mat("Concrete", [0.7, 0.69, 0.65], roughness=0.72))


def build_midrise():
    concrete = mat("Concrete", [0.7, 0.69, 0.65], roughness=0.72)
    box("Podium", (0, 0, 2.5), (12, 9, 2.5), concrete)
    box("Body", (0, 0, 13.5), (10, 8, 9.0), mat("Facade", [0.62, 0.62, 0.6], roughness=0.6))


def build_house_gable():
    brick = mat("Brick", [0.55, 0.34, 0.28], roughness=0.88)
    roof = mat("Roof tile", [0.32, 0.20, 0.16], roughness=0.8)
    box("Walls", (0, 0, 2.0), (4.5, 6.0, 2.0), brick)
    # gable roof = a rotated box "prism" across the ridge
    bpy.ops.mesh.primitive_cube_add(location=(0, 0, 5.0))
    r = bpy.context.object
    r.name = "Gable roof"
    r.scale = (0.1, 6.2, 3.2)
    r.rotation_euler = (0, math.radians(45), 0)
    r.data.materials.append(roof)
    box("Roof body", (0, 0, 4.4), (4.6, 6.0, 0.15), roof)


def build_warehouse():
    shell = mat("Metal siding", [0.52, 0.55, 0.58], metallic=0.45, roughness=0.4)
    box("Shell", (0, 0, 5.0), (20, 30, 5.0), shell)
    box("Roof", (0, 0, 10.2), (20.4, 30.4, 0.3), mat("Roof", [0.4, 0.42, 0.45], metallic=0.3, roughness=0.5))


def _car(body_rgb, length, height, cabin):
    body = mat("Body", body_rgb, metallic=0.5, roughness=0.3)
    glass = mat("Glass", [0.2, 0.28, 0.32], metallic=0.4, roughness=0.1)
    tire = mat("Tire", [0.03, 0.03, 0.035], roughness=0.9)
    box("Body", (0, 0, height / 2 + 0.35), (0.9 * cabin, length / 2, height / 2), body)
    box("Cabin", (0, -0.1, height + 0.35), (0.8 * cabin, length / 3, height / 2.4), glass)
    for wy in (length / 2 - 0.8, -(length / 2 - 0.8)):
        for wx in (0.9 * cabin, -0.9 * cabin):
            cyl("Wheel", (wx, wy, 0.35), 0.34, 0.25, tire, verts=16)
            bpy.context.object.rotation_euler = (0, math.radians(90), 0)


def build_sedan_v2():
    _car([0.12, 0.22, 0.5], 4.6, 0.7, 1.0)


def build_bus():
    body = mat("Bus body", [0.55, 0.5, 0.15], metallic=0.35, roughness=0.4)
    glass = mat("Glass", [0.2, 0.28, 0.32], metallic=0.4, roughness=0.1)
    tire = mat("Tire", [0.03, 0.03, 0.035], roughness=0.9)
    box("Body", (0, 0, 1.8), (1.25, 6.0, 1.4), body)
    box("Windows", (0, 0, 2.6), (1.28, 5.6, 0.5), glass)
    for wy in (4.2, -4.2):
        for wx in (1.2, -1.2):
            cyl("Wheel", (wx, wy, 0.4), 0.4, 0.3, tire, verts=16)
            bpy.context.object.rotation_euler = (0, math.radians(90), 0)


def build_truck():
    cab = mat("Cab", [0.4, 0.12, 0.12], metallic=0.4, roughness=0.35)
    boxmat = mat("Box", [0.8, 0.8, 0.82], roughness=0.6)
    tire = mat("Tire", [0.03, 0.03, 0.035], roughness=0.9)
    box("Cab", (0, 3.0, 1.5), (1.25, 1.0, 1.2), cab)
    box("Cargo", (0, -0.8, 1.9), (1.25, 3.0, 1.6), boxmat)
    for wy in (3.0, -2.0, -3.2):
        for wx in (1.2, -1.2):
            cyl("Wheel", (wx, wy, 0.45), 0.45, 0.3, tire, verts=16)
            bpy.context.object.rotation_euler = (0, math.radians(90), 0)


def _humanoid(skin_rgb, torso_rgb):
    skin = mat("Skin", skin_rgb, roughness=0.6)
    cloth = mat("Cloth", torso_rgb, roughness=0.7)
    cyl("Torso", (0, 0, 1.1), 0.22, 0.7, cloth)
    sphere("Head", (0, 0, 1.62), (0.16, 0.16, 0.19), skin)
    for lx in (0.13, -0.13):
        cyl("Leg", (lx, 0, 0.4), 0.09, 0.8, mat("Trousers", [0.15, 0.16, 0.2], roughness=0.75))
        cyl("Arm", (lx + (0.18 if lx > 0 else -0.18), 0, 1.15), 0.06, 0.6, cloth)


def build_humanoid():
    _humanoid([0.75, 0.58, 0.48], [0.2, 0.3, 0.42])


def build_worker():
    _humanoid([0.72, 0.55, 0.45], [0.95, 0.72, 0.05])  # hi-vis vest


def build_tree_conifer():
    cyl("Trunk", (0, 0, 1.0), 0.18, 2.0, mat("Bark", [0.28, 0.18, 0.10], roughness=0.92))
    green = mat("Needles", [0.12, 0.34, 0.16], roughness=0.85)
    for z, r in [(3.0, 1.8), (4.6, 1.3), (5.9, 0.8)]:
        bpy.ops.mesh.primitive_cone_add(vertices=20, radius1=r, depth=2.2, location=(0, 0, z))
        bpy.context.object.data.materials.append(green)


def build_bench():
    wood = mat("Wood", [0.42, 0.28, 0.16], roughness=0.8)
    metal = mat("Metal", [0.25, 0.26, 0.28], metallic=0.6, roughness=0.4)
    box("Seat", (0, 0, 0.45), (0.28, 0.9, 0.04), wood)
    box("Back", (0, 0.26, 0.72), (0.05, 0.9, 0.28), wood)
    for lx in (0.7, -0.7):
        box("Leg", (0, lx, 0.22), (0.24, 0.04, 0.22), metal)


BUILDERS = {
    "tree-broadleaf": build_tree_broadleaf,
    "tree-conifer": build_tree_conifer,
    "streetlight": build_streetlight,
    "bench": build_bench,
    "sedan": build_sedan,
    "bus": build_bus,
    "truck": build_truck,
    "tower-glass": build_tower_glass,
    "lowrise": build_lowrise,
    "midrise": build_midrise,
    "house-gable": build_house_gable,
    "warehouse": build_warehouse,
    "humanoid": build_humanoid,
    "worker": build_worker,
}


def main():
    argv = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
    parser = argparse.ArgumentParser()
    parser.add_argument("--kind", required=True, choices=sorted(BUILDERS.keys()))
    parser.add_argument("--output", required=True)
    args = parser.parse_args(argv)

    clear_scene()
    BUILDERS[args.kind]()
    bpy.ops.export_scene.gltf(filepath=args.output, export_format="GLB", export_animations=False, export_yup=True)
    print("SOLOMON_ASSET_AUTHORED=%s" % args.kind)


main()
