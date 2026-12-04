# ASSET RENDER WORKER — PHOTOREAL Cycles render of a REAL downloaded 3D model (a .glb) lit by a real
# HDRI environment. This is the "car made in Blender" path: not procedural primitives, but a genuine
# imported asset under image-based lighting with a studio floor, a soft key light, a framed hero camera,
# and automotive clearcoat shading — so the output reads as a real studio photograph.
#
# Deterministic + OFFLINE: this python never touches the network. The model (.glb) and environment (.hdr)
# are passed in as local files that a governed, operator-gated acquisition step downloaded beforehand.
#
# Run:
#   blender --background --python blender_asset_render_worker.py -- \
#     --model car.glb --hdri studio.hdr --output out.png --width 1280 --height 720 --samples 128
#
# Emits one JSON line on stdout, prefixed SOLOMON_ASSET_RENDER=, e.g.
#   SOLOMON_ASSET_RENDER={"ok": true, "output": "out.png", ...}

import bpy
import sys
import json
import math
import time
import argparse
from mathutils import Vector


def log(msg):
    """Diagnostics go to stderr so stdout carries only the one machine-readable JSON line."""
    print("[asset-render] %s" % msg, file=sys.stderr, flush=True)


def enable_gltf_importer():
    """The glTF importer ships with Blender but can be disabled under a stripped profile; enable it
    defensively so `import_scene.gltf` is always present."""
    try:
        import addon_utils  # type: ignore
        addon_utils.enable("io_scene_gltf2", default_set=True, persistent=True)
    except Exception as exc:  # pragma: no cover - environment dependent
        log("gltf addon enable skipped: %s" % exc)


def clear_scene():
    """Wipe the default cube/camera/light and any stale datablocks so the render is only our asset."""
    bpy.ops.object.select_all(action="SELECT")
    bpy.ops.object.delete(use_global=False)
    for coll in (bpy.data.materials, bpy.data.meshes, bpy.data.images, bpy.data.lights, bpy.data.cameras):
        for item in tuple(coll):
            try:
                coll.remove(item)
            except Exception:
                pass


def world_bounds(objects):
    """World-space axis-aligned bounds (lo, hi) over every mesh object's 8 bbox corners with transforms
    applied — the honest footprint used for scaling, flooring, and camera framing."""
    lo = Vector((1e18, 1e18, 1e18))
    hi = Vector((-1e18, -1e18, -1e18))
    found = False
    for obj in objects:
        if obj.type != "MESH":
            continue
        for corner in obj.bound_box:
            w = obj.matrix_world @ Vector(corner)
            lo.x = min(lo.x, w.x); lo.y = min(lo.y, w.y); lo.z = min(lo.z, w.z)
            hi.x = max(hi.x, w.x); hi.y = max(hi.y, w.y); hi.z = max(hi.z, w.z)
            found = True
    if not found:
        raise RuntimeError("imported asset has no mesh geometry to frame")
    return lo, hi


def import_model(path):
    """Import the .glb (glTF importer converts Y-up glTF to Blender Z-up) and return the newly created
    objects plus the parent-less roots (the ones we rig, scale, and floor)."""
    before = set(bpy.data.objects)
    bpy.ops.import_scene.gltf(filepath=path)
    imported = [o for o in bpy.data.objects if o not in before]
    if not imported:
        raise RuntimeError("no objects imported from %s" % path)
    roots = [o for o in imported if o.parent is None]
    return imported, roots


def normalize_asset(imported, roots, target_length=4.4):
    """Rig every root under one empty, scale so the longest horizontal dimension is ~target_length metres
    (real-car scale so lighting/DOF are predictable regardless of the model's authored units), then floor
    it: centre X/Y on the origin and drop its lowest point to z=0. Returns the post-normalisation bounds."""
    bpy.context.view_layer.update()
    lo, hi = world_bounds(imported)
    span_xy = max(hi.x - lo.x, hi.y - lo.y)
    scale = (target_length / span_xy) if span_xy > 1e-6 else 1.0

    rig = bpy.data.objects.new("AssetRig", None)
    bpy.context.collection.objects.link(rig)
    rig.matrix_world.identity()
    for obj in roots:
        keep = obj.matrix_world.copy()
        obj.parent = rig
        obj.matrix_parent_inverse = rig.matrix_world.inverted()
        obj.matrix_world = keep
    rig.scale = (scale, scale, scale)
    bpy.context.view_layer.update()

    lo, hi = world_bounds(imported)
    center = (lo + hi) / 2.0
    rig.location.x -= center.x
    rig.location.y -= center.y
    # Floor the lowest point to z=0, then sink it a hair (a real tyre has a contact patch): this kills
    # any sub-pixel gap so the car reads as PLANTED on the floor, never hovering.
    rig.location.z -= lo.z + 0.008 * (target_length / 4.4)
    bpy.context.view_layer.update()
    return world_bounds(imported)


def enforce_car_paint(imported):
    """Automotive shading pass: on every imported material, guarantee a real clearcoat over the body paint
    and clean glass. The CarConcept glTF already carries KHR_materials_clearcoat / transmission, which the
    importer maps to the Principled BSDF's Coat + Transmission — here we make sure the coat actually reads
    (glossy lacquer over colour) and glass stays crisp, without disturbing the authored base colours.
    Returns how many materials were touched."""
    touched = 0
    seen = set()
    for obj in imported:
        if obj.type != "MESH":
            continue
        for slot in obj.material_slots:
            mat = slot.material
            if not mat or mat.name in seen or not mat.use_nodes:
                continue
            seen.add(mat.name)
            bsdf = next((n for n in mat.node_tree.nodes if n.type == "BSDF_PRINCIPLED"), None)
            if not bsdf:
                continue
            name = mat.name.lower()
            def setin(key, value):
                if key in bsdf.inputs and not bsdf.inputs[key].is_linked:
                    bsdf.inputs[key].default_value = value
            is_glass = any(k in name for k in ("glass", "windshield", "window", "windscreen"))
            is_paint = "paint" in name or "body" in name or "car" in name
            transmission = bsdf.inputs["Transmission Weight"].default_value if "Transmission Weight" in bsdf.inputs else 0.0
            if is_glass or transmission > 0.5:
                setin("Roughness", 0.02)
                setin("Transmission Weight", 1.0)
                setin("IOR", 1.45)
                setin("Coat Weight", 1.0)
                setin("Coat Roughness", 0.02)
            elif is_paint or bsdf.inputs["Metallic"].default_value > 0.35:
                # Lacquered automotive body: glossy clearcoat over a slightly-flake metallic base.
                setin("Coat Weight", 1.0)
                setin("Coat Roughness", 0.03)
                cur_rough = bsdf.inputs["Roughness"].default_value
                setin("Roughness", min(max(cur_rough, 0.12), 0.30))
            touched += 1
    return touched


def set_hdri_world(hdri_path, strength=1.0):
    """WORLD = image-based lighting: Environment Texture(.hdr) -> Background -> World Output. This is what
    gives the car real studio reflections and soft, directional fill — the core of the photoreal look."""
    world = bpy.data.worlds.new("StudioHDRI")
    bpy.context.scene.world = world
    world.use_nodes = True
    nt = world.node_tree
    nt.nodes.clear()
    tex_coord = nt.nodes.new("ShaderNodeTexCoord")
    mapping = nt.nodes.new("ShaderNodeMapping")
    env = nt.nodes.new("ShaderNodeTexEnvironment")
    bg = nt.nodes.new("ShaderNodeBackground")
    out = nt.nodes.new("ShaderNodeOutputWorld")
    env.image = bpy.data.images.load(hdri_path, check_existing=True)
    # Rotate the studio so its brightest softbox rakes across the car's front three-quarter.
    mapping.inputs["Rotation"].default_value = (0.0, 0.0, math.radians(95.0))
    bg.inputs["Strength"].default_value = strength
    nt.links.new(tex_coord.outputs["Generated"], mapping.inputs["Vector"])
    nt.links.new(mapping.outputs["Vector"], env.inputs["Vector"])
    nt.links.new(env.outputs["Color"], bg.inputs["Color"])
    nt.links.new(bg.outputs["Background"], out.inputs["Surface"])


def add_studio_floor(bounds, radius):
    """A large, dark, semi-gloss showroom floor at z=0. The GROUNDING cue that kills the "floating car":
    a dark polished floor mirrors the car directly beneath it, so the reflection reads as contact — the
    look of a McLaren studio shot. Deep charcoal + low roughness = a soft vertical reflection under the
    tyres, not a washed-out white sweep that hides where the rubber meets the ground."""
    lo, hi = bounds
    center = (lo + hi) / 2.0
    bpy.ops.mesh.primitive_plane_add(size=radius * 50.0, location=(center.x, center.y, 0.0))
    floor = bpy.context.object
    floor.name = "StudioFloor"
    mat = bpy.data.materials.new("StudioFloor")
    mat.use_nodes = True
    bsdf = mat.node_tree.nodes.get("Principled BSDF")
    if bsdf:
        bsdf.inputs["Base Color"].default_value = (0.045, 0.048, 0.055, 1.0)
        bsdf.inputs["Roughness"].default_value = 0.16
        bsdf.inputs["Metallic"].default_value = 0.0
        if "Specular IOR Level" in bsdf.inputs:
            bsdf.inputs["Specular IOR Level"].default_value = 0.7
    floor.data.materials.append(mat)
    return floor


def add_key_light(bounds, radius):
    """A big soft area key above the front three-quarter to add a crisp specular sweep along the bodywork,
    complementing (not fighting) the HDRI fill. Large size => soft, wraparound highlight."""
    lo, hi = bounds
    center = (lo + hi) / 2.0
    bpy.ops.object.light_add(type="AREA", location=(center.x + radius * 1.4, center.y - radius * 1.7, hi.z + radius * 2.2))
    key = bpy.context.object
    key.name = "KeyLight"
    # A big-but-not-huge softbox: soft enough for a smooth specular sweep on the paint, tight enough that
    # its shadow grounds the car instead of smearing into a floaty blob.
    key.data.size = max(2.2, radius * 1.8)
    key.data.energy = max(500.0, radius * radius * 95.0)
    key.data.color = (1.0, 0.98, 0.95)
    # Aim the key at the car centre.
    con = key.constraints.new(type="TRACK_TO")
    target = bpy.data.objects.new("KeyTarget", None)
    target.location = (center.x, center.y, center.z)
    bpy.context.collection.objects.link(target)
    con.target = target
    con.track_axis = "TRACK_NEGATIVE_Z"
    con.up_axis = "UP_Y"
    return key


NOSE_DIRS = {"-y": (0.0, -1.0), "+y": (0.0, 1.0), "-x": (-1.0, 0.0), "+x": (1.0, 0.0)}


def frame_hero_camera(bounds, lens=46.0, nose="-y", azimuth_deg=35.0, elevation=0.55, dist_scale=2.35):
    """A hero 3/4-FRONT camera. `nose` is the axis the car's front points down (CarConcept's nose is -Y),
    so the camera is placed on the nose side and orbited `azimuth_deg` around the car to catch the front
    three-quarter — headlights + windshield + flank. Low-and-close for a heroic stance, aimed just above
    the sills, with subtle DOF. Returns (camera, target, radius)."""
    lo, hi = bounds
    center = (lo + hi) / 2.0
    dims = hi - lo
    radius = max(dims.length / 2.0, 0.5)

    nx, ny = NOSE_DIRS.get(nose.lower(), NOSE_DIRS["-y"])
    a = math.radians(azimuth_deg)
    # Rotate the nose direction around Z by the azimuth to get the camera's ground bearing from centre.
    bx = nx * math.cos(a) - ny * math.sin(a)
    by = nx * math.sin(a) + ny * math.cos(a)
    dist = radius * dist_scale
    cam_loc = (center.x + bx * dist, center.y + by * dist, lo.z + dims.z * elevation)

    target = bpy.data.objects.new("CamTarget", None)
    target.location = (center.x, center.y, lo.z + dims.z * 0.40)
    bpy.context.collection.objects.link(target)

    bpy.ops.object.camera_add(location=cam_loc)
    cam = bpy.context.object
    cam.name = "HeroCamera"
    bpy.context.scene.camera = cam
    cam.data.lens = lens
    cam.data.clip_end = max(1000.0, dist * 20)
    con = cam.constraints.new(type="TRACK_TO")
    con.target = target
    con.track_axis = "TRACK_NEGATIVE_Z"
    con.up_axis = "UP_Y"

    # Subtle DOF focused on the car centre.
    cam.data.dof.use_dof = True
    cam.data.dof.focus_object = target
    cam.data.dof.aperture_fstop = 6.3
    return cam, target, radius


def select_cycles_device(scene):
    """Prefer the Apple Metal GPU (fast on the M3) but fall back to CPU so the render always completes."""
    try:
        prefs = bpy.context.preferences.addons.get("cycles")
        if prefs:
            cprefs = prefs.preferences
            for dev_type in ("METAL", "OPTIX", "CUDA", "HIP", "ONEAPI"):
                try:
                    cprefs.compute_device_type = dev_type
                except Exception:
                    continue
                devices = cprefs.get_devices_for_type(dev_type) if hasattr(cprefs, "get_devices_for_type") else []
                if not devices:
                    try:
                        cprefs.refresh_devices()
                    except Exception:
                        pass
                    devices = cprefs.get_devices_for_type(dev_type) if hasattr(cprefs, "get_devices_for_type") else []
                if devices:
                    for d in devices:
                        d.use = True
                    scene.cycles.device = "GPU"
                    return "GPU:%s" % dev_type
    except Exception as exc:
        log("gpu selection failed: %s" % exc)
    scene.cycles.device = "CPU"
    return "CPU"


def set_view_transform(scene):
    """AgX (the modern filmic look) tames the studio's bright softboxes into film-like highlight rolloff;
    fall back through Filmic to Standard on older colour-management configs."""
    for vt in ("AgX", "Filmic", "Standard"):
        try:
            scene.view_settings.view_transform = vt
            return vt
        except Exception:
            continue
    return "Standard"


def main():
    argv = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
    parser = argparse.ArgumentParser(description="Photoreal Cycles render of a real .glb under an HDRI.")
    parser.add_argument("--model", required=True, help="path to the .glb model to render")
    parser.add_argument("--hdri", required=True, help="path to the .hdr studio environment")
    parser.add_argument("--output", required=True, help="path to write the rendered .png")
    parser.add_argument("--width", type=int, default=1280)
    parser.add_argument("--height", type=int, default=720)
    parser.add_argument("--samples", type=int, default=128)
    parser.add_argument("--hdri-strength", type=float, default=1.0)
    parser.add_argument("--lens", type=float, default=46.0)
    parser.add_argument("--nose", default="-y", choices=["-y", "+y", "-x", "+x"], help="axis the car's front points down")
    parser.add_argument("--azimuth-deg", type=float, default=35.0, help="camera orbit off dead-front (3/4)")
    parser.add_argument("--elevation", type=float, default=0.55, help="camera height as a fraction of the car's height")
    parser.add_argument("--dist-scale", type=float, default=2.35, help="camera distance as a multiple of the bounding radius")
    args = parser.parse_args(argv)

    started = time.time()
    enable_gltf_importer()
    clear_scene()

    imported, roots = import_model(args.model)
    mesh_count = sum(1 for o in imported if o.type == "MESH")
    bounds = normalize_asset(imported, roots)
    materials_touched = enforce_car_paint(imported)

    lo, hi = bounds
    dims = hi - lo
    radius = max(dims.length / 2.0, 0.5)

    set_hdri_world(args.hdri, strength=args.hdri_strength)
    add_studio_floor(bounds, radius)
    add_key_light(bounds, radius)
    cam, target, radius = frame_hero_camera(
        bounds, lens=args.lens, nose=args.nose, azimuth_deg=args.azimuth_deg,
        elevation=args.elevation, dist_scale=args.dist_scale,
    )

    scene = bpy.context.scene
    scene.render.engine = "CYCLES"
    scene.cycles.samples = max(1, args.samples)
    scene.cycles.use_denoising = True
    scene.cycles.use_adaptive_sampling = True
    device = select_cycles_device(scene)
    view_transform = set_view_transform(scene)
    try:
        scene.view_settings.look = "AgX - Medium High Contrast"
    except Exception:
        pass

    scene.render.resolution_x = args.width
    scene.render.resolution_y = args.height
    scene.render.resolution_percentage = 100
    scene.render.image_settings.file_format = "PNG"
    scene.render.image_settings.color_mode = "RGBA"
    scene.render.film_transparent = False
    scene.render.filepath = args.output

    bpy.ops.render.render(write_still=True)

    result = {
        "ok": True,
        "output": args.output,
        "model": args.model,
        "hdri": args.hdri,
        "width": args.width,
        "height": args.height,
        "samples": args.samples,
        "engine": "CYCLES",
        "device": device,
        "view_transform": view_transform,
        "mesh_objects": mesh_count,
        "materials_shaded": materials_touched,
        "model_dims_m": [round(dims.x, 3), round(dims.y, 3), round(dims.z, 3)],
        "camera_lens_mm": cam.data.lens,
        "camera_nose": args.nose,
        "camera_azimuth_deg": args.azimuth_deg,
        "render_seconds": round(time.time() - started, 2),
    }
    print("SOLOMON_ASSET_RENDER=%s" % json.dumps(result), flush=True)


if __name__ == "__main__":
    try:
        main()
    except Exception as exc:  # surface a machine-readable failure on stdout, full trace on stderr
        import traceback
        traceback.print_exc()
        print("SOLOMON_ASSET_RENDER=%s" % json.dumps({"ok": False, "error": str(exc)}), flush=True)
        sys.exit(1)
