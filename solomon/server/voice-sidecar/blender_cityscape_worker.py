#!/usr/bin/env python3
"""Solomon CINEMATIC SCENE worker — procedural cityscapes at a cinematic quality bar.

The game-asset worker makes single hero props on a studio floor. This worker makes the thing the
reference boards actually show: a dense, atmospheric SCENE — a skyline of many varied buildings, lit
windows, wet reflective streets, volumetric haze and god-rays, a dramatic hero camera, and a filmic
grade with bloom. It is fully procedural (no texture files, no downloaded assets) and offline-safe.

Why EEVEE, not Cycles: for one hero prop, path-traced Cycles wins on reflection accuracy. For a scene
of 60-100 buildings + volumetrics on an 8GB Mac, EEVEE Next rasterizes in seconds where Cycles would
thrash for minutes — and neon-window BLOOM via the compositor Glare node is the biggest cinematic
lever, and it is a cheap post effect either way.

CLI:
  blender --background --python blender_cityscape_worker.py -- \
      --style neon_night --params '{"seed":7,"grid":9}' \
      --output out.png --width 1600 --height 900 --samples 64
"""

import argparse
import json
import math
import random
import sys
from pathlib import Path

import bpy
import mathutils

RNG = random.Random(7)


# ---------------------------------------------------------------------------
# Scene reset
# ---------------------------------------------------------------------------

def reset_scene() -> None:
    bpy.ops.object.select_all(action="SELECT")
    bpy.ops.object.delete(use_global=False)
    for block in (bpy.data.meshes, bpy.data.materials, bpy.data.lights,
                  bpy.data.cameras, bpy.data.worlds, bpy.data.images):
        for item in list(block):
            try:
                block.remove(item)
            except Exception:
                pass


# ---------------------------------------------------------------------------
# Geometry helpers
# ---------------------------------------------------------------------------

def add_box(name, size, location):
    bpy.ops.mesh.primitive_cube_add(size=1.0, location=location)
    obj = bpy.context.object
    obj.name = name
    obj.scale = (max(size[0], 1e-3), max(size[1], 1e-3), max(size[2], 1e-3))
    # apply scale so Object texture coords are in real METERS -> world-consistent window size on
    # every building regardless of height, and a 3D checker grids all faces correctly.
    bpy.ops.object.transform_apply(location=False, rotation=False, scale=True)
    return obj


def add_cyl(name, radius, depth, location, verts=10):
    bpy.ops.mesh.primitive_cylinder_add(vertices=verts, radius=max(radius, 1e-3),
                                         depth=max(depth, 1e-3), location=location)
    obj = bpy.context.object
    obj.name = name
    return obj


# ---------------------------------------------------------------------------
# Materials — dark reflective facades with emissive window grids
# ---------------------------------------------------------------------------

def _facade_material(name, glow_rgb, glow_strength, rows, cols, seed):
    """Dark glassy facade with an emissive window grid. Windows are the SMALL bright panes; wide dark
    frames separate them (thick brick mortar). Fed by UV coordinates — the cube's per-face unwrap — so
    the grid reads correctly on every vertical facade instead of smearing into vertical stripes. A
    smooth large-scale noise varies window brightness floor-to-floor (no hard on/off speckle). Per-
    building glow tint gives a skyline of warm, cyan, amber and magenta towers together."""
    mat = bpy.data.materials.new(name)
    mat.use_nodes = True
    nt = mat.node_tree
    nt.nodes.clear()
    out = nt.nodes.new("ShaderNodeOutputMaterial")
    bsdf = nt.nodes.new("ShaderNodeBsdfPrincipled")
    bsdf.inputs["Base Color"].default_value = (0.012, 0.015, 0.022, 1.0)
    bsdf.inputs["Metallic"].default_value = 0.75
    bsdf.inputs["Roughness"].default_value = 0.16

    coord = nt.nodes.new("ShaderNodeTexCoord")
    # Two fine checkers offset from each other, multiplied, carve small window panes out of a wide dark
    # frame (a single 50/50 checker has no frame). Object coords are in metres (scale applied), so a
    # window is ~1.5 m on every building. Works on all faces because a 3D checker grids each plane.
    win_m = 1.5
    mapping = nt.nodes.new("ShaderNodeMapping")
    mapping.inputs["Scale"].default_value = (1.0 / win_m, 1.0 / win_m, 1.0 / (win_m * 1.15))
    nt.links.new(coord.outputs["Object"], mapping.inputs["Vector"])

    ck = nt.nodes.new("ShaderNodeTexChecker")
    ck.inputs["Color1"].default_value = (1.0, 1.0, 1.0, 1.0)
    ck.inputs["Color2"].default_value = (0.0, 0.0, 0.0, 1.0)
    ck.inputs["Scale"].default_value = 1.0
    nt.links.new(mapping.outputs["Vector"], ck.inputs["Vector"])

    off = nt.nodes.new("ShaderNodeMapping")
    off.inputs["Location"].default_value = (win_m * 0.5, win_m * 0.5, 0.0)
    off.inputs["Scale"].default_value = (1.0 / (win_m * 2.0), 1.0 / (win_m * 2.0), 1.0 / (win_m * 2.3))
    nt.links.new(coord.outputs["Object"], off.inputs["Vector"])
    ck2 = nt.nodes.new("ShaderNodeTexChecker")
    ck2.inputs["Color1"].default_value = (1.0, 1.0, 1.0, 1.0)
    ck2.inputs["Color2"].default_value = (0.0, 0.0, 0.0, 1.0)
    ck2.inputs["Scale"].default_value = 1.0
    nt.links.new(off.outputs["Vector"], ck2.inputs["Vector"])

    grid = nt.nodes.new("ShaderNodeMath")
    grid.operation = "MULTIPLY"
    nt.links.new(ck.outputs["Fac"], grid.inputs[0])
    nt.links.new(ck2.outputs["Fac"], grid.inputs[1])

    # smooth floor-to-floor brightness variation (0.15..1.0), no hard threshold -> no speckle
    noise = nt.nodes.new("ShaderNodeTexNoise")
    noise.inputs["Scale"].default_value = 0.22
    nt.links.new(coord.outputs["Object"], noise.inputs["Vector"])
    var = nt.nodes.new("ShaderNodeMapRange")
    var.inputs["To Min"].default_value = 0.15
    var.inputs["To Max"].default_value = 1.0
    nt.links.new(noise.outputs["Fac"], var.inputs["Value"])

    mask = nt.nodes.new("ShaderNodeMath")
    mask.operation = "MULTIPLY"
    nt.links.new(grid.outputs["Value"], mask.inputs[0])
    nt.links.new(var.outputs["Result"], mask.inputs[1])

    strength = nt.nodes.new("ShaderNodeMath")
    strength.operation = "MULTIPLY"
    strength.inputs[1].default_value = glow_strength
    nt.links.new(mask.outputs["Value"], strength.inputs[0])

    if "Emission Color" in bsdf.inputs:
        bsdf.inputs["Emission Color"].default_value = (glow_rgb[0], glow_rgb[1], glow_rgb[2], 1.0)
        nt.links.new(strength.outputs["Value"], bsdf.inputs["Emission Strength"])
    nt.links.new(bsdf.outputs["BSDF"], out.inputs["Surface"])
    return mat


def _solid_material(name, rgb, metallic, roughness, emission=None, emission_strength=0.0):
    mat = bpy.data.materials.new(name)
    mat.use_nodes = True
    bsdf = mat.node_tree.nodes.get("Principled BSDF")
    bsdf.inputs["Base Color"].default_value = (rgb[0], rgb[1], rgb[2], 1.0)
    bsdf.inputs["Metallic"].default_value = metallic
    bsdf.inputs["Roughness"].default_value = roughness
    if emission is not None and "Emission Color" in bsdf.inputs:
        bsdf.inputs["Emission Color"].default_value = (emission[0], emission[1], emission[2], 1.0)
        bsdf.inputs["Emission Strength"].default_value = emission_strength
    return mat


def assign(obj, mat):
    obj.data.materials.clear()
    obj.data.materials.append(mat)


# ---------------------------------------------------------------------------
# City builder
# ---------------------------------------------------------------------------

WINDOW_PALETTE = [
    ((1.0, 0.85, 0.55), 1.0),   # warm tungsten (most common)
    ((1.0, 0.82, 0.5), 1.0),
    ((0.55, 0.85, 1.0), 0.9),   # cool office
    ((0.2, 0.9, 1.0), 0.8),     # cyan neon
    ((1.0, 0.4, 0.8), 0.7),     # magenta neon
    ((1.0, 0.6, 0.2), 0.8),     # amber
]


def build_city(grid: int, seed: int):
    RNG.seed(seed)
    cell = 8.0
    gap = 0.22           # fraction of cell left as street
    span = grid * cell
    origin = -span / 2 + cell / 2

    # wet reflective street
    ground = add_box("Street", (span * 2.2, span * 2.2, 0.2), (0, 0, -0.1))
    assign(ground, _solid_material("WetAsphalt", (0.006, 0.008, 0.012), 0.5, 0.09))

    # a handful of shared window materials keeps the skyline varied but cheap
    facades = []
    for i, (rgb, mul) in enumerate(WINDOW_PALETTE):
        facades.append(_facade_material(f"Facade{i}", rgb, 2.6 * mul, rows=14, cols=5, seed=seed + i))
    rooftop = _solid_material("Rooftop", (0.02, 0.02, 0.025), 0.6, 0.5)
    antenna = _solid_material("Antenna", (0.03, 0.03, 0.035), 0.8, 0.4)
    beacon = _solid_material("Beacon", (0.05, 0.0, 0.0), 0.0, 0.4, emission=(1.0, 0.1, 0.1), emission_strength=8.0)

    parts = []
    tall_towers = 0
    for ix in range(grid):
        for iy in range(grid):
            if RNG.random() < 0.12:      # plazas / holes in the grid
                continue
            cx = origin + ix * cell
            cy = origin + iy * cell
            # street jitter + footprint inside the cell
            fw = cell * (1.0 - gap) * RNG.uniform(0.72, 0.98)
            fd = cell * (1.0 - gap) * RNG.uniform(0.72, 0.98)
            # power-law heights: mostly mid-rise, a few dramatic towers
            r = RNG.random()
            if r > 0.93 and tall_towers < grid:
                h = RNG.uniform(46, 78); tall_towers += 1
            elif r > 0.7:
                h = RNG.uniform(22, 40)
            else:
                h = RNG.uniform(8, 20)

            fac = RNG.choice(facades)
            # stepped setbacks for the taller ones -> real skyline silhouette
            tiers = 1 if h < 24 else RNG.randint(2, 3)
            base_h = h
            z = 0.0
            w, d = fw, fd
            for t in range(tiers):
                seg = base_h / tiers
                b = add_box(f"B{ix}_{iy}_{t}", (w, d, seg), (cx, cy, z + seg / 2))
                assign(b, fac)
                parts.append(b)
                z += seg
                w *= RNG.uniform(0.72, 0.88)
                d *= RNG.uniform(0.72, 0.88)
            # rooftop cap + greebles
            cap = add_box(f"cap{ix}_{iy}", (w * 1.02, d * 1.02, 0.6), (cx, cy, z + 0.3))
            assign(cap, rooftop); parts.append(cap)
            for _ in range(RNG.randint(1, 3)):
                gx = cx + RNG.uniform(-w * 0.3, w * 0.3)
                gy = cy + RNG.uniform(-d * 0.3, d * 0.3)
                gh = RNG.uniform(0.6, 2.4)
                g = add_box(f"gr{ix}_{iy}", (RNG.uniform(0.3, 0.9), RNG.uniform(0.3, 0.9), gh),
                            (gx, gy, z + gh / 2))
                assign(g, rooftop); parts.append(g)
            # aircraft-warning beacon on the tallest towers
            if h > 46:
                mast = add_cyl(f"mast{ix}_{iy}", 0.12, 3.0, (cx, cy, z + 1.5), verts=6)
                assign(mast, antenna); parts.append(mast)
                bcn = add_cyl(f"bcn{ix}_{iy}", 0.28, 0.28, (cx, cy, z + 3.0), verts=8)
                assign(bcn, beacon); parts.append(bcn)

    # street-level neon strips scattered along the canyons for ground glow
    for _ in range(grid * 3):
        nx = RNG.uniform(-span / 2, span / 2)
        ny = RNG.uniform(-span / 2, span / 2)
        rgb = RNG.choice([(0.2, 0.9, 1.0), (1.0, 0.3, 0.7), (1.0, 0.6, 0.15)])
        strip = add_box("neon", (RNG.uniform(1.2, 3.0), 0.12, 0.5),
                        (nx, ny, RNG.uniform(2.0, 7.0)))
        strip.rotation_euler = (0, 0, RNG.uniform(0, 3.14))
        assign(strip, _solid_material("neonMat", (0.02, 0.02, 0.02), 0.0, 0.4,
                                      emission=rgb, emission_strength=9.0))
        parts.append(strip)

    return span


# ---------------------------------------------------------------------------
# World, atmosphere, camera, render
# ---------------------------------------------------------------------------

def setup_world(style: str):
    world = bpy.data.worlds.new("Sky")
    bpy.context.scene.world = world
    world.use_nodes = True
    nt = world.node_tree
    nt.nodes.clear()
    out = nt.nodes.new("ShaderNodeOutputWorld")
    bg = nt.nodes.new("ShaderNodeBackground")
    if style == "dusk":
        top, horizon, strength = (0.05, 0.09, 0.2), (0.9, 0.45, 0.2), 0.6
    else:  # neon_night
        top, horizon, strength = (0.006, 0.01, 0.03), (0.12, 0.06, 0.18), 0.35
    grad = nt.nodes.new("ShaderNodeTexGradient")
    grad.gradient_type = "LINEAR"
    ramp = nt.nodes.new("ShaderNodeValToRGB")
    ramp.color_ramp.elements[0].color = (horizon[0], horizon[1], horizon[2], 1.0)
    ramp.color_ramp.elements[1].color = (top[0], top[1], top[2], 1.0)
    tex = nt.nodes.new("ShaderNodeTexCoord")
    sep = nt.nodes.new("ShaderNodeSeparateXYZ")
    nt.links.new(tex.outputs["Generated"], sep.inputs["Vector"])
    nt.links.new(sep.outputs["Z"], grad.inputs["Vector"])
    nt.links.new(grad.outputs["Color"], ramp.inputs["Fac"])
    nt.links.new(ramp.outputs["Color"], bg.inputs["Color"])
    bg.inputs["Strength"].default_value = strength
    nt.links.new(bg.outputs["Background"], out.inputs["Surface"])


def setup_atmosphere(span: float, style: str):
    """A big Principled Volume dome gives the haze that makes light beams read (god-rays) and fades far
    towers into depth — the single biggest 'cinematic' cue after bloom."""
    bpy.ops.mesh.primitive_cube_add(size=1.0, location=(0, 0, span * 0.35))
    dome = bpy.context.object
    dome.name = "Atmosphere"
    dome.scale = (span * 2.4, span * 2.4, span * 0.9)
    mat = bpy.data.materials.new("Haze")
    mat.use_nodes = True
    nt = mat.node_tree
    nt.nodes.clear()
    out = nt.nodes.new("ShaderNodeOutputMaterial")
    vol = nt.nodes.new("ShaderNodeVolumePrincipled")
    dens = 0.0022 if style == "neon_night" else 0.0016
    vol.inputs["Density"].default_value = dens
    if "Color" in vol.inputs:
        vol.inputs["Color"].default_value = (0.32, 0.4, 0.6, 1.0) if style == "neon_night" else (0.8, 0.6, 0.45, 1.0)
    nt.links.new(vol.outputs["Volume"], out.inputs["Volume"])
    dome.data.materials.append(mat)


def setup_key_light(span: float, style: str):
    bpy.ops.object.light_add(type="SUN", location=(span * 0.5, -span * 0.6, span * 0.7))
    sun = bpy.context.object
    if style == "dusk":
        sun.data.energy = 3.2
        sun.data.color = (1.0, 0.55, 0.3)
        sun.data.angle = math.radians(2.0)
    else:
        sun.data.energy = 0.6
        sun.data.color = (0.5, 0.65, 1.0)   # cool moonlight
        sun.data.angle = math.radians(3.0)
    direction = mathutils.Vector((0, 0, 0)) - sun.location
    sun.rotation_euler = direction.to_track_quat("-Z", "Y").to_euler()


def setup_camera(span: float):
    # elevated 3/4 hero looking ACROSS the skyline: high and pulled back so the towers read as a
    # silhouette against the sky with haze between camera and city (atmospheric perspective + god-rays).
    loc = mathutils.Vector((span * 0.98, -span * 1.18, span * 0.5))
    bpy.ops.object.camera_add(location=loc)
    cam = bpy.context.object
    cam.data.lens = 40
    bpy.context.scene.camera = cam
    tgt = bpy.data.objects.new("CamTarget", None)
    bpy.context.collection.objects.link(tgt)
    tgt.location = mathutils.Vector((0, 0, span * 0.2))
    con = cam.constraints.new(type="TRACK_TO")
    con.target = tgt
    con.track_axis = "TRACK_NEGATIVE_Z"
    con.up_axis = "UP_Y"
    return cam


def configure_render(width, height, samples):
    scene = bpy.context.scene
    engine = None
    for eng in ("BLENDER_EEVEE_NEXT", "BLENDER_EEVEE", "CYCLES"):
        try:
            scene.render.engine = eng
            engine = eng
            break
        except (TypeError, ValueError):
            continue
    scene.render.resolution_x = width
    scene.render.resolution_y = height
    scene.render.resolution_percentage = 100
    scene.render.image_settings.file_format = "PNG"
    scene.render.film_transparent = False

    if engine and engine.startswith("BLENDER_EEVEE"):
        ee = scene.eevee
        for attr, val in (("taa_render_samples", samples), ("use_raytracing", True),
                          ("use_volumetric_shadows", True), ("volumetric_end", span_hint[0] * 3.0),
                          ("volumetric_samples", 64)):
            try:
                setattr(ee, attr, val)
            except Exception:
                pass
    else:
        try:
            scene.cycles.samples = samples
            scene.cycles.use_denoising = True
            scene.cycles.device = "CPU"
        except Exception:
            pass

    # filmic grade
    scene.view_settings.view_transform = "AgX"
    for look in ("AgX - High Contrast", "AgX - Medium High Contrast", "High Contrast", "None"):
        try:
            scene.view_settings.look = look
            break
        except TypeError:
            continue

    # compositor bloom — the cinematic multiplier on all those lit windows. Best-effort across the
    # 4.x (scene.node_tree) and 5.x (scene.compositing_node_group) compositor APIs; never fatal, since
    # the volumetric haze already scatters neon into a glow if bloom can't attach.
    _setup_bloom(scene)
    return engine


def _setup_bloom(scene) -> bool:
    cnt = None
    try:
        scene.use_nodes = True
        cnt = scene.node_tree
    except Exception:
        cnt = None
    if cnt is None:
        try:
            ng = bpy.data.node_groups.new("Compositor", "CompositorNodeTree")
            scene.compositing_node_group = ng
            cnt = ng
        except Exception:
            return False
    try:
        cnt.nodes.clear()
        rl = cnt.nodes.new("CompositorNodeRLayers")
        glare = cnt.nodes.new("CompositorNodeGlare")
        glare.glare_type = "FOG_GLOW"
        try:
            glare.quality = "MEDIUM"
        except TypeError:
            pass
        glare.threshold = 0.7
        if hasattr(glare, "size"):
            glare.size = 8
        if hasattr(glare, "mix"):
            glare.mix = 0.05
        comp = cnt.nodes.new("CompositorNodeComposite")
        cnt.links.new(rl.outputs["Image"], glare.inputs["Image"])
        cnt.links.new(glare.outputs["Image"], comp.inputs["Image"])
        return True
    except Exception:
        return False


span_hint = [200.0]  # filled by main() so configure_render can size volumetrics


def main() -> None:
    argv = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
    parser = argparse.ArgumentParser(description="Solomon cinematic cityscape worker")
    parser.add_argument("--style", default="neon_night", choices=["neon_night", "dusk"])
    parser.add_argument("--params", default="{}")
    parser.add_argument("--output", required=True)
    parser.add_argument("--width", type=int, default=1600)
    parser.add_argument("--height", type=int, default=900)
    parser.add_argument("--samples", type=int, default=64)
    args = parser.parse_args(argv)

    try:
        params = json.loads(args.params) if args.params else {}
        if not isinstance(params, dict):
            params = {}
    except json.JSONDecodeError:
        params = {}
    seed = int(params.get("seed", 7))
    grid = max(4, min(14, int(params.get("grid", 9))))

    output = Path(args.output).resolve()
    output.parent.mkdir(parents=True, exist_ok=True)

    reset_scene()
    span = build_city(grid, seed)
    span_hint[0] = span
    setup_world(args.style)
    setup_atmosphere(span, args.style)
    setup_key_light(span, args.style)
    setup_camera(span)
    engine = configure_render(args.width, args.height, args.samples)

    bpy.context.scene.render.filepath = str(output)
    bpy.ops.render.render(write_still=True)

    print(json.dumps({
        "ok": True,
        "scene": "cityscape",
        "style": args.style,
        "seed": seed,
        "grid": grid,
        "buildings_span": round(span, 2),
        "artifacts": {"png": str(output)},
        "render": {"engine": engine, "samples": args.samples, "width": args.width, "height": args.height},
        "networkUsed": False,
    }))


if __name__ == "__main__":
    try:
        main()
    except Exception as error:  # noqa: BLE001
        print(json.dumps({"ok": False, "error": str(error)[:500], "networkUsed": False}))
        raise
