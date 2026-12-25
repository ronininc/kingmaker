# Runs a scene script written by a model, then renders it. Inside a sandbox: no network, no writes outside its folder.
# The size, frames and quality are set here, after the script, so a script cannot change what is measured.
# With a job file it makes that one and ends. With --stay it goes on: one job on each line that comes in, for many small tries.
import json, os, random, sys, traceback

HERE = os.path.dirname(os.path.abspath(__file__))
try:
    import bpy
except Exception as e:
    print("KM_ERROR\nBlender's Python is not usable here: %s" % e, flush=True)
    os._exit(1)


class Stop(Exception):
    pass


def stop(text):
    raise Stop(text)


HELPERS = [compile(open(os.path.join(HERE, name), encoding="utf-8").read(), name, "exec") for name in json.load(open(os.path.join(HERE, "kit.json"), encoding="utf-8"))]


REMEMBER = {}  # what was worked out from the files on the shelf, while this Blender stays open


def make(job):
    """One scene, from its script to its pictures. Gives back what it holds and where each thing shows."""
    bpy.ops.wm.read_factory_settings(use_empty=True)
    scene = bpy.context.scene
    if scene.world is None:
        scene.world = bpy.data.worlds.new("World")
    scene.view_settings.view_transform = "Standard"  # so a colour in the script is the colour in the picture
    scene.render.resolution_x, scene.render.resolution_y = job["width"], job["height"]
    scene.render.resolution_percentage = 100
    scene.render.fps = job["fps"]
    scene.frame_start, scene.frame_end = 1, job["length"]
    random.seed(1)

    space = {"__name__": "__main__", "WIDTH": job["width"], "HEIGHT": job["height"], "FRAMES": job["length"], "FPS": job["fps"], "_remember": REMEMBER, "_PEOPLE_FOLDER": os.path.join(HERE, "..", "people")}
    for part in HELPERS:
        exec(part, space)
    space["SHELF"].update(job.get("shelf") or {})
    plain = tuple(scene.world.color)
    source = open(job["script"], encoding="utf-8").read()
    try:
        exec(compile(source, "scene.py", "exec"), space)
    except BaseException as e:
        lines, where = source.split("\n"), []
        if isinstance(e, SyntaxError):
            where.append("  line %s: %s" % (e.lineno, (e.text or "").strip()))
        for f in traceback.extract_tb(e.__traceback__):
            if f.filename == "scene.py":
                where.append("  line %d: %s" % (f.lineno, lines[f.lineno - 1].strip()))
        stop("scene.py stopped:\n%s\n%s: %s" % ("\n".join(where[-4:]), type(e).__name__, e))

    skins = os.path.realpath(os.path.join(HERE, "..", "people")) + os.sep  # the kit's own people bring their photographs of skin
    if any(i.source in {"FILE", "SEQUENCE", "MOVIE"} and i.name not in space["_from_shelf"] and not os.path.realpath(bpy.path.abspath(i.filepath)).startswith(skins) for i in bpy.data.images):
        stop("The scene opens a picture by itself. It may use only what is on the shelf, by its name, and what it makes by code.")
    scene = bpy.context.scene
    # scene.world.color does nothing in newer Blenders, where the world is always nodes. A script that sets it means it.
    if scene.world and tuple(scene.world.color) != plain and scene.world.node_tree:
        b = next((n for n in scene.world.node_tree.nodes if n.type == "BACKGROUND"), None)
        if b and not b.inputs[0].is_linked and max(b.inputs[0].default_value[:3]) - min(b.inputs[0].default_value[:3]) < 1e-6 and abs(b.inputs[0].default_value[0] - 0.05) < 0.002:
            b.inputs[0].default_value = tuple(scene.world.color) + (1.0,)
    cams = [o for o in scene.objects if o.type == "CAMERA"]
    if scene.camera is None and cams:
        scene.camera = cams[0]
    if scene.camera is None:
        stop("There is no camera in the scene. Add one, point it at the subject and set scene.camera.")
    scene.camera.data.clip_end = max(scene.camera.data.clip_end, scene.get("far", 0))  # a city reaches farther than a new camera sees
    if not any(o.type in {"MESH", "CURVE", "FONT", "SURFACE", "META", "VOLUME", "CURVES", "POINTCLOUD"} for o in scene.objects):
        stop("There is nothing in the scene to see.")

    def lit():
        """Is there anything that gives off light: a lamp, a glowing surface, or a bright or built-up background?"""
        if any(o.type == "LIGHT" and o.data.energy > 0 for o in scene.objects):
            return True
        for m in bpy.data.materials:
            for n in m.node_tree.nodes if m.node_tree else []:
                strength = n.inputs.get("Emission Strength")
                if n.type == "EMISSION" or strength and (strength.is_linked or strength.default_value > 0):
                    return True
        for n in scene.world.node_tree.nodes if scene.world and scene.world.node_tree else []:
            if n.type == "BACKGROUND" and (n.inputs[0].is_linked or n.inputs[1].is_linked or max(n.inputs[0].default_value[:3]) * n.inputs[1].default_value > 0.15):
                return True
        return False

    if not lit():
        stop("There is no light in the scene, so everything is black. Add one: light('AREA', (-4, -5, 7), 800, size=3)")

    r = scene.render
    r.engine = "CYCLES"
    r.resolution_x, r.resolution_y, r.resolution_percentage = job["width"], job["height"], 100
    r.film_transparent = False
    r.use_border = False
    r.image_settings.file_format = "PNG"
    r.image_settings.color_mode = "RGB"
    c = scene.cycles
    c.samples = job["samples"]
    c.use_denoising = False
    if job["denoise"]:
        try:
            c.use_denoising = True
            c.denoiser = "OPENIMAGEDENOISE"
        except Exception:
            c.use_denoising = False
    c.max_bounces = min(c.max_bounces, 8 if job.get("pieces", 1) == 1 else 4)
    c.dicing_rate = job.get("pieces", 1)  # how many pixels wide the polygons of a layered object are
    # Small tries: a rough map of where the light behind everything comes from, and glowing cracks are not each a lamp. Half the time.
    small = job.get("pieces", 1) > 1
    if scene.world and hasattr(scene.world, "cycles"):
        scene.world.cycles.sampling_method, scene.world.cycles.sample_map_resolution = "MANUAL", 64 if small else 512
    for m in bpy.data.materials if small else ():
        m.cycles.emission_sampling = "NONE"
    # Fog and fire: much faster, nearly the same look. Newer Blenders only.
    for name, value in (("volume_biased", True), ("volume_max_steps", 128)):
        if hasattr(c, name):
            setattr(c, name, value)
    if hasattr(r, "compositor_device") and not job.get("gpu"):
        r.compositor_device = "CPU"  # on the graphics chip it ends the whole program where there is none
    c.device = "CPU"
    if job.get("gpu"):
        try:
            prefs = bpy.context.preferences.addons["cycles"].preferences
            for kind in ("METAL", "OPTIX", "CUDA", "HIP"):
                try:
                    prefs.compute_device_type = kind
                    prefs.get_devices()
                except Exception:
                    continue
                if any(d.type == kind for d in prefs.devices):
                    for d in prefs.devices:
                        d.use = d.type == kind
                    c.device = "GPU"
                    break
        except Exception:
            pass

    def there(o):
        """Air, rain and the cards that keep light off are in the scene, but no thing that one sees or judges."""
        return not o.get("air") and o.visible_camera

    def where():
        """Where each object shows in the picture (parts of its width and height, from the top left), and how far one unit goes there."""
        from bpy_extras.object_utils import world_to_camera_view

        cam, out, graph = scene.camera, [], bpy.context.evaluated_depsgraph_get()
        right = cam.matrix_world.to_quaternion() @ space["Vector"]((1, 0, 0))
        for o in scene.objects:
            if o.type not in {"MESH", "CURVE", "FONT", "SURFACE", "META"} or o.hide_render and not o.get("drawn") or not there(o):
                continue
            e = o.evaluated_get(graph)
            spots = [e.matrix_world @ space["Vector"](c) for c in e.bound_box]
            seen = [world_to_camera_view(scene, cam, p) for p in spots]
            if any(p.z <= 0 for p in seen):
                continue  # around or behind the camera, like a floor
            x0, x1 = min(p.x for p in seen), max(p.x for p in seen)
            y0, y1 = 1 - max(p.y for p in seen), 1 - min(p.y for p in seen)
            middle = sum(spots, space["Vector"]()) / 8
            a = world_to_camera_view(scene, cam, middle)
            b = world_to_camera_view(scene, cam, middle + right)
            out.append({"name": o.name, "x": (x0 + x1) / 2, "y": (y0 + y1) / 2, "w": x1 - x0, "h": y1 - y0, "unit": b.x - a.x, "right": [round(v, 2) for v in right]})
        return sorted(out, key=lambda k: -k["w"] * k["h"])[:40]

    def made(name):
        """How many layers of detail a thing has. Copies have those of the first one. Leaves, grass and models come with theirs,
        and glass, mirrors and things that glow are meant to be plain."""
        o, stacks = scene.objects.get(name), space.get("_stacks", {})
        if o is None or name in stacks:
            return len(getattr(stacks.get(name), "kinds", []))
        for s in stacks.values():
            if s.kinds and any(x.data == o.data for x in (scene.objects.get(k) for k, v in stacks.items() if v is s) if x):
                return len(s.kinds)
        if o.type != "MESH":
            return 0
        if o.data.get("kit"):  # it came out of the kit with everything on it
            return max(3, int(o.data["kit"]))
        if o.data.get("model") or "tone" in o.data.attributes:
            return 3
        for m in o.data.materials:
            for n in m.node_tree.nodes if m and m.node_tree else []:
                if n.type == "EMISSION" or n.type == "TEX_NOISE":
                    return 1
                if n.type == "BSDF_PRINCIPLED":
                    v = lambda key: n.inputs[key].default_value if key in n.inputs else 0
                    if v("Roughness") < 0.12 or v("Metallic") > 0.5 or v("Transmission Weight") > 0.3 or (v("Emission Strength") > 0 and max(v("Emission Color")[:3]) > 0.05):
                        return 1
        return 0

    def seen_by(across, down):
        """What the camera meets in each part of the picture: one number for each, and the names they stand for."""
        cam, graph, names, cells, far = scene.camera, bpy.context.evaluated_depsgraph_get(), [], [], {}
        Vector = space["Vector"]
        a, b, d, c = (cam.matrix_world @ v for v in cam.data.view_frame(scene=scene))  # top right, bottom right, bottom left, top left
        eye = cam.matrix_world.translation
        for j in range(down):
            for i in range(across):
                u, v = (i + 0.5) / across, (j + 0.5) / down
                spot = (c + (a - c) * u) * (1 - v) + (d + (b - d) * u) * v
                if cam.data.type == "ORTHO":
                    at, way = spot, cam.matrix_world.to_quaternion() @ Vector((0, 0, -1))
                else:
                    at, way = eye, (spot - eye).normalized()
                hit = scene.ray_cast(graph, at, way)
                for _ in range(12):
                    if not hit[0] or there(hit[4]):
                        break
                    hit = scene.ray_cast(graph, hit[1] + way * max(1e-4, (hit[1] - eye).length * 1e-5), way)
                if not hit[0]:
                    cells.append(-1)
                    continue
                if hit[4].name not in names:
                    names.append(hit[4].name)
                cells.append(names.index(hit[4].name))
                far.setdefault(hit[4].name, []).append((hit[1] - eye).length)
        called = {}
        for k, v in space.items():
            if isinstance(v, bpy.types.Object) and not k.startswith("_"):
                called.setdefault(v.name, k)
        # How wide one unit is there, as a part of the picture's width.
        units = [1 / cam.data.ortho_scale if cam.data.type == "ORTHO" else cam.data.lens / cam.data.sensor_width / max(1e-6, sorted(far[n])[len(far[n]) // 2]) for n in names]
        return {"names": names, "units": units, "called": [called.get(n) for n in names], "cells": cells, "layers": [made(n) for n in names],
                "spans": [space["_span"](scene.objects[n]) if n in scene.objects and scene.objects[n].type == "MESH" else None for n in names]}

    shown, maps = [], []
    for n, frame in enumerate(job["frames"]):
        scene.frame_set(frame)
        if len(job["frames"]) <= 5:
            try:
                shown.append(where())
            except Exception:
                shown.append([])
            if job.get("map"):
                try:
                    maps.append(seen_by(*job["map"]))
                except Exception:
                    maps.append(None)
        space["_share"]()
        r.filepath = os.path.join(job["out"], "f%05d.png" % n)
        try:
            bpy.ops.render.render(write_still=True)
        except Exception as e:
            stop("The render stopped: %s" % e)
        if not os.path.exists(r.filepath):
            stop("No picture came out of the render.")
    if job.get("blend"):
        try:
            bpy.ops.file.pack_all()  # its pictures go along inside the file
        except Exception:
            pass
        bpy.ops.wm.save_as_mainfile(filepath=job["blend"], check_existing=False)
    return {"objects": len(scene.objects), "lights": len([o for o in scene.objects if o.type == "LIGHT"]), "moving": bool(bpy.data.actions), "shown": shown, "maps": maps}


if sys.argv[-1] == "--stay":
    for line in sys.stdin:
        try:
            print("KM_OK " + json.dumps(make(json.loads(line))), flush=True)
        except Stop as e:
            print("KM_ERROR\n%s" % e, flush=True)
        except Exception as e:
            print("KM_ERROR\n%s: %s" % (type(e).__name__, e), flush=True)
        print("KM_END", flush=True)
else:
    try:
        print("KM_OK " + json.dumps(make(json.load(open(sys.argv[-1])))), flush=True)
    except Stop as e:
        print("KM_ERROR\n%s" % e, flush=True)
        os._exit(1)
os._exit(0)
