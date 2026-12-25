import bpy, bmesh, math, random
from mathutils import Vector, Euler, Matrix, noise

scene = bpy.context.scene
if scene.world is None:
    scene.world = bpy.data.worlds.new("World")


def rgb(value, alpha=1.0):
    """'#ff8800' as the linear colour Blender wants."""
    v = value.lstrip("#")
    v = "".join(c * 2 for c in v) if len(v) == 3 else v
    parts = [int(v[i : i + 2], 16) / 255 for i in (0, 2, 4)]
    return tuple(c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4 for c in parts) + (alpha,)


def background(color, strength=1.0):
    """One flat colour behind everything, seen exactly as given."""
    w = scene.world
    if w.node_tree is None:
        w.use_nodes = True
    w["flat"] = True
    node = next((n for n in w.node_tree.nodes if n.name == "Seen"), None) or next((n for n in w.node_tree.nodes if n.type == "BACKGROUND"), None)
    if node is None:
        node = w.node_tree.nodes.new("ShaderNodeBackground")
        out = next((n for n in w.node_tree.nodes if n.type == "OUTPUT_WORLD"), None) or w.node_tree.nodes.new("ShaderNodeOutputWorld")
        w.node_tree.links.new(node.outputs[0], out.inputs[0])
    node.inputs[0].default_value = rgb(color) if isinstance(color, str) else (tuple(color) + (1.0,))[:4]
    node.inputs[1].default_value = strength
    return node


def material(color, roughness=0.5, metallic=0.0, glow=0.0, glass=0.0, obj=None):
    """A surface. glow > 0 gives off light, glass 1 lets light through. obj: put it on this object."""
    m = bpy.data.materials.new("Surface")
    if m.node_tree is None:
        m.use_nodes = True
    s = next(n for n in m.node_tree.nodes if n.type == "BSDF_PRINCIPLED")
    c = rgb(color) if isinstance(color, str) else (tuple(color) + (1.0,))[:4]

    def put(value, *names):
        for n in names:
            if n in s.inputs:
                s.inputs[n].default_value = value
                return

    put(c, "Base Color")
    put(roughness, "Roughness")
    put(metallic, "Metallic")
    put(glass, "Transmission Weight", "Transmission")
    if glow:
        put(c, "Emission Color", "Emission")
        put(glow, "Emission Strength")
    if obj is not None:
        obj.data.materials.clear()
        obj.data.materials.append(m)
    return m


def look_at(obj, point=(0, 0, 0)):
    """Turn a camera or a light towards a point."""
    obj.rotation_euler = (Vector(point) - obj.location).to_track_quat("-Z", "Y").to_euler()
    return obj


def light(kind, location, power, color="#ffffff", size=1.0, to=(0, 0, 0)):
    """A light pointed at `to`. kind: 'AREA', 'SPOT', 'POINT' (power in watts, 100 to 2000) or 'SUN' (power 1 to 5)."""
    kind = kind.upper()
    data = bpy.data.lights.new(kind.title(), kind)
    data.energy = power
    data.color = rgb(color)[:3] if isinstance(color, str) else tuple(color)[:3]
    if kind == "AREA":
        data.size = size
    elif kind == "SUN":
        data.angle = min(3.0, size * 0.02)
    else:
        data.shadow_soft_size = size
    obj = bpy.data.objects.new(kind.title(), data)
    scene.collection.objects.link(obj)
    obj.location = location
    return look_at(obj, to)


def camera(location, to=(0, 0, 0), lens=50, blur=0.0):
    """The camera, looking at a point. A smaller lens shows more. blur: how soft things nearer and farther get (0 to 1)."""
    obj = bpy.data.objects.new("Camera", bpy.data.cameras.new("Camera"))
    scene.collection.objects.link(obj)
    obj.location = location
    obj.data.lens, obj.data.clip_end = lens, 200000.0  # as far as the horizon
    if blur > 0:
        far = (Vector(to) - Vector(location)).length
        obj.data.dof.use_dof, obj.data.dof.focus_distance = True, far
        obj.data.dof.aperture_fstop = max(0.05, lens / 1000 / max(1e-6, far * 0.03 * blur))
    scene.camera = look_at(obj, to)
    return obj


def move(obj, points):
    """Moves an object along points in time: [(frame, (x, y, z)), ...], at an even speed from each one to the next."""
    for frame, place in points:
        obj.location = place
        obj.keyframe_insert("location", frame=int(frame))
    action = obj.animation_data.action
    curves = getattr(action, "fcurves", None)  # newer Blenders keep them in layers
    if curves is None:
        curves = [c for layer in action.layers for strip in layer.strips for bag in strip.channelbags for c in bag.fcurves]
    for c in curves:
        if c.data_path == "location":
            for k in c.keyframe_points:
                k.interpolation = "LINEAR"
    return obj
