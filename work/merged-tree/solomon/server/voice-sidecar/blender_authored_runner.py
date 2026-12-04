"""Solomon's AUTHORED Blender runner — executes ONE model-written scene script, inside the sandbox.

The lane (server/src/runtime/blender-authoring-lane.ts) asks a model to write a Blender script from the operator's
own Blender skills, copies this runner + the script into a job folder OUTSIDE the home folder, and starts Blender
under macOS sandbox-exec: no network, no reads of the home folder (keys, vault, code), writes only to the job folder,
and an empty environment. That sandbox is the real boundary. This runner adds two more layers in front of it:

  1. CHECK — the script is parsed (never run) and refused if it imports anything outside the scene modules, touches
     dunder/private attributes, calls open/exec/eval/getattr/…, or reaches file, preference, script, handler or
     render/export operators (the runner does the rendering and saving itself).
  2. RUN — it executes with a stripped builtins table and an import hook that only admits the same modules.

Then the runner (trusted code) frames a camera and lights if the script made none, renders one still, saves the
.blend and exports a .glb into the job folder, and prints exactly one line: SOLOMON_BLENDER_RESULT {json}.

Usage: blender --factory-startup --background --python-exit-code 1 --python blender_authored_runner.py --
         --script <scene.py> --out <dir> [--width 1280] [--height 720] [--samples 32]
"""
import ast
import builtins
import json
import math
import sys
import traceback

import bpy
from mathutils import Vector

ALLOWED_MODULES = {"bpy", "bmesh", "mathutils", "math", "random", "colorsys", "itertools", "functools"}
BANNED_CALLS = {
    "open", "exec", "eval", "compile", "__import__", "getattr", "setattr", "delattr", "globals", "locals", "vars",
    "input", "breakpoint", "exit", "quit", "memoryview", "help", "dir", "type", "super",
}
BANNED_PREFIXES = (
    "bpy.ops.wm", "bpy.ops.script", "bpy.ops.preferences", "bpy.ops.extensions", "bpy.ops.file", "bpy.ops.text",
    "bpy.ops.export_", "bpy.ops.import_", "bpy.ops.render", "bpy.ops.image", "bpy.ops.sound", "bpy.ops.screen",
    "bpy.ops.outliner", "bpy.ops.ui", "bpy.app.handlers", "bpy.app.timers", "bpy.app.driver_namespace", "bpy.utils",
    "bpy.data.libraries", "bpy.data.texts", "bpy.path", "bpy.context.preferences", "bpy.context.window_manager",
)


def emit(**result):
    print("SOLOMON_BLENDER_RESULT " + json.dumps(result), flush=True)


def dotted(node):
    parts = []
    while isinstance(node, ast.Attribute):
        parts.append(node.attr)
        node = node.value
    if isinstance(node, ast.Name):
        parts.append(node.id)
        return ".".join(reversed(parts))
    return None


def check_script(source):
    """Every reason this script may not run (empty = allowed)."""
    try:
        tree = ast.parse(source)
    except SyntaxError as error:
        return [f"syntax error line {error.lineno}: {error.msg}"]
    problems = []
    for node in ast.walk(tree):
        if isinstance(node, ast.Import):
            for alias in node.names:
                if alias.name.split(".")[0] not in ALLOWED_MODULES:
                    problems.append(f"line {node.lineno}: import {alias.name} is not allowed")
        elif isinstance(node, ast.ImportFrom):
            if (node.module or "").split(".")[0] not in ALLOWED_MODULES or node.level:
                problems.append(f"line {node.lineno}: from {node.module} import is not allowed")
        elif isinstance(node, ast.Name) and node.id.startswith("__"):
            problems.append(f"line {node.lineno}: {node.id} is not allowed")
        elif isinstance(node, ast.Attribute):
            if node.attr.startswith("_"):
                problems.append(f"line {node.lineno}: private attribute .{node.attr} is not allowed")
            name = dotted(node)
            if name and any(name == p or name.startswith(p + ".") or (p.endswith("_") and name.startswith(p)) for p in BANNED_PREFIXES):
                problems.append(f"line {node.lineno}: {name} is not allowed (the runner renders and saves)")
        elif isinstance(node, ast.Call) and isinstance(node.func, ast.Name) and node.func.id in BANNED_CALLS:
            problems.append(f"line {node.lineno}: {node.func.id}() is not allowed")
        elif isinstance(node, (ast.Global, ast.Nonlocal)):
            problems.append(f"line {node.lineno}: global/nonlocal is not allowed")
    return sorted(set(problems))[:12]


def guarded_import(name, globals=None, locals=None, fromlist=(), level=0):
    if level or name.split(".")[0] not in ALLOWED_MODULES:
        raise ImportError(f"import {name} is not allowed in an authored scene")
    return builtins.__import__(name, globals, locals, fromlist, level)


def safe_builtins():
    table = {k: v for k, v in vars(builtins).items() if k not in BANNED_CALLS and not k.startswith("_")}
    table["__import__"] = guarded_import
    table["__build_class__"] = builtins.__build_class__
    table["__name__"] = "authored_scene"
    return table


def clear_scene():
    for obj in list(bpy.data.objects):
        bpy.data.objects.remove(obj, do_unlink=True)


def scene_bounds():
    """The bounds the camera frames: the subject, not the floor. A flat object (a ground plane or floor, height under
    2% of its width) is left out unless it is all there is."""
    def corners(obj):
        return [obj.matrix_world @ Vector(c) for c in obj.bound_box]

    def flat(pts):
        size = [max(p[i] for p in pts) - min(p[i] for p in pts) for i in range(3)]
        return size[2] < 0.02 * max(size[0], size[1], 1e-6)

    shapes = [corners(o) for o in bpy.context.scene.objects if o.type in {"MESH", "CURVE", "SURFACE", "META", "FONT"}]
    subject = [p for pts in shapes if not flat(pts) for p in pts]
    points = subject or [p for pts in shapes for p in pts]
    if not points:
        return (0.0, 0.0, 0.0), 2.0
    lo = [min(p[i] for p in points) for i in range(3)]
    hi = [max(p[i] for p in points) for i in range(3)]
    center = tuple((lo[i] + hi[i]) / 2 for i in range(3))
    radius = max(0.5, max(hi[i] - lo[i] for i in range(3)) / 2)
    return center, radius


def ensure_camera_and_light():
    scene = bpy.context.scene
    center, radius = scene_bounds()
    added = []
    if scene.camera is None:
        cams = [o for o in scene.objects if o.type == "CAMERA"]
        if cams:
            scene.camera = cams[0]
        else:
            cam = bpy.data.objects.new("SolomonCamera", bpy.data.cameras.new("SolomonCamera"))
            scene.collection.objects.link(cam)
            distance = radius * 4.2
            cam.location = (center[0] + distance * 0.8, center[1] - distance, center[2] + distance * 0.55)
            target = bpy.data.objects.new("SolomonTarget", None)
            target.location = center
            scene.collection.objects.link(target)
            track = cam.constraints.new(type="TRACK_TO")
            track.target = target
            track.track_axis = "TRACK_NEGATIVE_Z"
            track.up_axis = "UP_Y"
            scene.camera = cam
            added.append("camera")
    if not any(o.type == "LIGHT" for o in scene.objects):
        sun = bpy.data.objects.new("SolomonKey", bpy.data.lights.new("SolomonKey", type="SUN"))
        sun.data.energy = 3.0
        sun.rotation_euler = (math.radians(50), 0, math.radians(35))
        scene.collection.objects.link(sun)
        added.append("light")
    if scene.world is None:
        scene.world = bpy.data.worlds.new("SolomonWorld")
    return added


def pick_engine(requested):
    available = {item.identifier for item in bpy.types.RenderSettings.bl_rna.properties["engine"].enum_items}
    for engine in (requested, "BLENDER_EEVEE_NEXT", "BLENDER_EEVEE", "CYCLES", "BLENDER_WORKBENCH"):
        if engine and engine in available:
            return engine
    return "BLENDER_WORKBENCH"


def main():
    argv = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
    args = {argv[i].lstrip("-"): argv[i + 1] for i in range(0, len(argv) - 1, 2)}
    out = args["out"]
    with builtins.open(args["script"], "r", encoding="utf-8") as handle:
        source = handle.read()

    problems = check_script(source)
    if problems:
        emit(ok=False, stage="check", error="; ".join(problems))
        return 3

    clear_scene()
    namespace = {"__builtins__": safe_builtins(), "__name__": "authored_scene"}
    try:
        exec(compile(source, "authored_scene.py", "exec"), namespace)
        # The script may already call build_scene() at top level; never build the scene twice.
        called = any(isinstance(n, ast.Expr) and isinstance(n.value, ast.Call) and isinstance(n.value.func, ast.Name)
                     and n.value.func.id == "build_scene" for n in ast.parse(source).body)
        if callable(namespace.get("build_scene")) and not called:
            namespace["build_scene"]()
    except Exception:
        emit(ok=False, stage="run", error=traceback.format_exc(limit=6)[-3000:])
        return 4

    scene = bpy.context.scene
    added = ensure_camera_and_light()
    scene.render.engine = pick_engine(scene.render.engine)
    scene.render.resolution_x = int(args.get("width", 1280))
    scene.render.resolution_y = int(args.get("height", 720))
    scene.render.resolution_percentage = 100
    samples = max(1, min(int(args.get("samples", 32)), 128))
    if scene.render.engine == "CYCLES":
        scene.cycles.samples = min(scene.cycles.samples, samples)
    elif hasattr(scene, "eevee") and hasattr(scene.eevee, "taa_render_samples"):
        scene.eevee.taa_render_samples = min(scene.eevee.taa_render_samples, samples)
    scene.render.image_settings.file_format = "PNG"
    scene.render.filepath = f"{out}/render.png"
    try:
        bpy.ops.render.render(write_still=True)
    except Exception:
        emit(ok=False, stage="render", error=traceback.format_exc(limit=4)[-2000:])
        return 5
    bpy.ops.wm.save_as_mainfile(filepath=f"{out}/scene.blend")
    glb = True
    try:
        bpy.ops.export_scene.gltf(filepath=f"{out}/scene.glb", export_format="GLB")
    except Exception:
        glb = False
    meshes = sum(1 for o in scene.objects if o.type == "MESH")
    emit(ok=True, stage="done", engine=scene.render.engine, objects=len(scene.objects), meshes=meshes, added=added, glb=glb)
    return 0


if __name__ == "__main__":
    try:
        code = main()
    except Exception:
        emit(ok=False, stage="runner", error=traceback.format_exc(limit=4)[-2000:])
        code = 6
    sys.exit(code)
