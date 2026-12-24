# Runs one scene script written by a model, then renders it. Inside a sandbox: no network, no writes outside its folder.
# The size, frames and quality are set here, after the script, so a script cannot change what is measured.
import json, os, random, sys, traceback

job = json.load(open(sys.argv[-1]))


def stop(text):
    print("KM_ERROR\n" + text, flush=True)
    os._exit(1)


try:
    import bpy
except Exception as e:
    stop("Blender's Python is not usable here: %s" % e)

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


space = {"__name__": "__main__", "WIDTH": job["width"], "HEIGHT": job["height"], "FRAMES": job["length"], "FPS": job["fps"]}
helpers = os.path.join(os.path.dirname(os.path.abspath(__file__)), "helpers.py")
exec(compile(open(helpers, encoding="utf-8").read(), "helpers.py", "exec"), space)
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

if any(i.source in {"FILE", "SEQUENCE", "MOVIE"} for i in bpy.data.images):
    stop("The scene loads a picture. Everything must be made by code.")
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
c.max_bounces = min(c.max_bounces, 8)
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


def where():
    """Where each object shows in the picture (parts of its width and height, from the top left), and how far one unit goes there."""
    from bpy_extras.object_utils import world_to_camera_view

    cam, out, graph = scene.camera, [], bpy.context.evaluated_depsgraph_get()
    right = cam.matrix_world.to_quaternion() @ space["Vector"]((1, 0, 0))
    for o in scene.objects:
        if o.type not in {"MESH", "CURVE", "FONT", "SURFACE", "META"} or o.hide_render:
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


shown = []
for n, frame in enumerate(job["frames"]):
    scene.frame_set(frame)
    if len(job["frames"]) <= 5:
        try:
            shown.append(where())
        except Exception:
            shown.append([])
    r.filepath = os.path.join(job["out"], "f%05d.png" % n)
    try:
        bpy.ops.render.render(write_still=True)
    except Exception as e:
        stop("The render stopped: %s" % e)
    if not os.path.exists(r.filepath):
        stop("No picture came out of the render.")
if job.get("blend"):
    bpy.ops.wm.save_as_mainfile(filepath=job["blend"], check_existing=False)
print("KM_OK " + json.dumps({"objects": len(scene.objects), "lights": len([o for o in scene.objects if o.type == "LIGHT"]), "moving": bool(bpy.data.actions), "shown": shown}), flush=True)
os._exit(0)
