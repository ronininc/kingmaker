# What moves: cloth in the wind, a net led through places it was found in one picture after the other. And what the air does to light: heat that shimmers, dust in the sun.
# Written for the shared namespace of the kit: helpers, parts, cloth and people come first.
import math

import bpy
import numpy as np


def _key_curves(what):
    """The curves that move a thing, on every Blender: since 5.0 an action keeps them in layers."""
    a = what.animation_data.action if what.animation_data else None
    if a is None:
        return []
    if hasattr(a, "fcurves"):
        return list(a.fcurves)
    return [c for layer in a.layers for strip in layer.strips for bag in strip.channelbags for c in bag.fcurves]


def _evenly(what, on=False):
    """Its keys are joined by straight lines. on: it goes on the same way before the first and after the last."""
    for c in _key_curves(what):
        for k in c.keyframe_points:
            k.interpolation = "LINEAR"
        c.extrapolation = "LINEAR" if on else "CONSTANT"


def _led_through(o, places, start=1):
    """Lets a net go through places it was found in, one in every picture. places: pictures x points x 3, metres, in the object's own frame. In between it goes on evenly, so it blurs as on film."""
    places = np.asarray(places, np.float32)
    n = len(o.data.vertices)
    if places.shape[1:] != (n, 3):
        raise ValueError("%s has %d points, the places given have %s" % (o.name, n, places.shape))
    if o.data.shape_keys:
        o.shape_key_clear()
    for i, p in enumerate(places):
        k = o.shape_key_add(name="%04d" % i, from_mix=False)
        k.data.foreach_set("co", p.ravel())
        k.interpolation = "KEY_LINEAR"
    key = o.data.shape_keys
    key.use_relative = False
    at = [k.frame for k in key.key_blocks]
    key.eval_time = at[0]
    key.keyframe_insert("eval_time", frame=start)
    key.eval_time = at[-1]
    key.keyframe_insert("eval_time", frame=start + len(places) - 1)
    _evenly(key)
    return o


def _blown(cut, points, cloth, solids, wind, seconds=2.0, fps=24, calm=5.0, rub=0.4, cling=0.0, before=0.6, fall=(0, -1.0, 0), held=None, room=0.5):
    """How a garment that hangs already moves in the wind: what each of its points goes away from its place, pictures x points x 3 (centimetres). wind: a function from _gusts().
    before: so long it has been blowing when the first picture is taken. solids: (thing, function of the picture that gives its points) as for _let_hang(): 0 is the first picture, less than 0 the time before it.
    held: function of the picture that gives the places of the points it is sewn on by, where what it hangs on moves too."""
    weave = _Weave(cut.rest, cut.faces, cloth, _stays(cut), stiff=cut.stiff)
    n, per = int(round(seconds * fps)), 4
    steps = max(1, int(round(1.0 / fps / per / weave.step)))
    lead = int(round(before * fps))
    keep = np.asarray(points, float)[weave.held].copy()
    at = lambda t: t * fps - lead  # which picture that is
    first = [(s, lambda t, w=w: w(-lead)) for s, w in solids]
    then = [(s, lambda t, w=w: w(at(t))) for s, w in solids]
    sewn = (lambda i: keep) if held is None else held
    told = (lambda t: sewn(-lead)) if len(keep) else None
    grip = getattr(cut, "grip", None)
    x = _let_hang(weave, points, first, [(1.0, 1.2, 40, 5, 12, rub), (1.2, 1.4, 20, 5, 25, rub)], room=room, fall=fall, told=told, cling=cling, grip=grip)
    film = []
    told = (lambda t: sewn(at(t))) if len(keep) else None
    if hasattr(wind, "way"):  # little of it gets behind him
        part = _in_the_lee(x, cut.faces, [_ball_tree(np.asarray(w(-lead), float), s.tri) for s, w in solids] + [_ball_tree(x, cut.faces)], wind.way)[:, None]
        open_, wind = wind, lambda t, p: open_(t, p) * part
    _let_hang(weave, x, then, [(0.0, (lead + n) / fps, (lead + n) * per, steps, calm, rub)], room=room, fall=fall, wind=wind, told=told, film=film, cling=cling, grip=grip)
    return np.array(film)[lead * per :: per][:n] - x


def _at_picture(film, i, lead=14):
    """How far things have gone at some picture (or between two) of a film from _blown(). Before the first they start from where they lay at rest, so many pictures earlier."""
    if i < 0:
        t = max(0.0, 1 + i / lead)
        return film[0] * (t * t * (3 - 2 * t))
    i = min(float(i), len(film) - 1.0)
    a = min(int(i), max(len(film) - 2, 0))
    return film[a] if i == a else film[a] * (1 - (i - a)) + film[a + 1] * (i - a)


def _carried(cuts, film, times=1):
    """What the points of a coarse net do, carried to the fine net made from it. cuts: the garment's nets, from the one that moved to the one that was made up (_finer_cut each time); times: as in _made_up()."""
    out = []
    for d in film:
        for c in cuts[:-1]:
            d = _fine(d, c.faces, 1)[0]
        out.append(_fine(d, cuts[-1].faces, times)[0].astype(np.float32))
    return np.array(out)


def _going_along(points, net, faces, film):
    """How things that lie on a net move with it (cords, badges, buttons): what each point goes away from its place in every picture. film: how the net's points go away from theirs."""
    tree, who, part = _ball_tree(net, faces), [], []
    for p in np.asarray(points, float):
        at, _, i, _ = tree.find_nearest(p.tolist())
        c = np.asarray(faces[i])
        c = c[c >= 0]
        far = np.linalg.norm(net[c] - np.array(at), axis=1)
        w = 1 / np.maximum(far, 1e-3) ** 2
        w = w / w.sum()
        who.append(np.resize(c, 4))
        part.append(np.r_[w, np.zeros(4 - len(w))])
    who, part = np.array(who), np.array(part)
    return np.array([(d[who] * part[..., None]).sum(1) for d in film])


def passing(things, by, start=1):
    """Lets things pass by for as long as the clip lasts, as clouds, sea and land do beside a plane. things: one or several, by: metres a second (across, away, up) in the scene."""
    fps = bpy.context.scene.render.fps / bpy.context.scene.render.fps_base
    for o in things if isinstance(things, (list, tuple, set)) else [things]:
        at = o.location.copy()
        o.keyframe_insert("location", frame=start)
        o.location = [a + b / fps * 24 for a, b in zip(at, by)]
        o.keyframe_insert("location", frame=start + 24)
        o.location = at
        _evenly(o, on=True)


def spinning(thing, turns, axis="Y", start=1):
    """Lets a thing turn round one of its own axes for as long as the clip lasts: a fan, a wheel, a rotor. turns: how many each second, less than 0 the other way."""
    fps = bpy.context.scene.render.fps / bpy.context.scene.render.fps_base
    thing.rotation_mode = "XYZ" if thing.rotation_mode in ("QUATERNION", "AXIS_ANGLE") else thing.rotation_mode
    i = "XYZ".index(axis)
    at = thing.rotation_euler[i]
    thing.keyframe_insert("rotation_euler", index=i, frame=start)
    thing.rotation_euler[i] = at + turns * 2 * math.pi / fps * 24
    thing.keyframe_insert("rotation_euler", index=i, frame=start + 24)
    thing.rotation_euler[i] = at
    _evenly(thing, on=True)


def handheld(camera, much=1.0, seed=1):
    """A camera held by someone: it breathes, sways a little and never stands quite still. much: 1 a calm hand, 3 someone walking, 0.3 on a stabiliser."""
    s = bpy.context.scene
    rng = np.random.default_rng(seed)
    fps = s.render.fps / s.render.fps_base
    first, last = s.frame_start, s.frame_end
    waves = [(rng.uniform(0.7, 1.3) * f, rng.uniform(0, 6.28, 6), a) for f, a in ((0.25, 1.0), (0.6, 0.5), (1.4, 0.18), (3.1, 0.05))]
    camera.rotation_mode = "XYZ" if camera.rotation_mode in ("QUATERNION", "AXIS_ANGLE") else camera.rotation_mode
    at, turn = np.array(camera.location), np.array(camera.rotation_euler)
    zero = sum(a * np.sin(p) for _, p, a in waves)
    for i in range(first, last + 3, 3):
        t = (i - first) / fps
        q = sum(a * np.sin(2 * math.pi * f * t + p) for f, p, a in waves) - zero
        camera.location = at + q[:3] * 0.006 * much
        camera.rotation_euler = turn + q[3:] * math.radians(0.16) * much
        camera.keyframe_insert("location", frame=i)
        camera.keyframe_insert("rotation_euler", frame=i)
    camera.location, camera.rotation_euler = at, turn


def clip(seconds=None, fps=None, blur=0.5):
    """The scene becomes a moving picture. seconds, fps: left out, it is as long and as quick as was asked for (FRAMES, FPS). blur: which part of the time between two pictures the shutter stays open
    (0.5 as in the cinema, 0.2 crisp, 0 none). Call it before anything is set moving."""
    s = bpy.context.scene
    if fps:
        s.render.fps, s.render.fps_base = int(fps), 1.0
    if seconds:
        s.frame_start, s.frame_end = 1, max(1, int(round(seconds * s.render.fps / s.render.fps_base)))
    s.frame_set(s.frame_start)
    s.render.use_motion_blur = blur > 0
    s.render.motion_blur_shutter = max(blur, 0.01)
    if hasattr(s.render, "motion_blur_position"):
        s.render.motion_blur_position = "CENTER"
    s["clip"] = True
    return s.frame_end - s.frame_start + 1


def _picture_times():
    """The seconds at which this scene's pictures are taken, and the number of the first: one for a still, all of them once clip() was called."""
    s = bpy.context.scene
    if not s.get("clip") and globals().get("FRAMES", 1) <= 1:
        return np.zeros(1), 1
    return np.arange(s.frame_end - s.frame_start + 1) * s.render.fps_base / s.render.fps, s.frame_start


# ---- small things in the air ----

_ADRIFT = {  # fall: metres a second (less than 0: they rise). big: metres. sway: how far to and fro, beat: how often a second, tumble: turns a second. lets: how much light comes through
    "dust": dict(count=900, fall=0.01, big=(0.0006, 0.0018), sway=0.04, beat=0.3, tumble=0.2, colors=("#fff3da",), glow=0.0, lets=0.6, leaf=False),
    "pollen": dict(count=500, fall=0.02, big=(0.0012, 0.003), sway=0.08, beat=0.4, tumble=0.2, colors=("#fff2c0", "#ffe9a6"), glow=0.0, lets=0.7, leaf=False),
    "snow": dict(count=1600, fall=0.9, big=(0.003, 0.008), sway=0.08, beat=0.5, tumble=0.4, colors=("#ffffff",), glow=0.0, lets=0.5, leaf=False),
    "ash": dict(count=400, fall=0.25, big=(0.004, 0.012), sway=0.12, beat=0.6, tumble=0.6, colors=("#8d8a86", "#5c5a58", "#b9b5af"), glow=0.0, lets=0.1, leaf=True),
    "embers": dict(count=220, fall=-0.7, big=(0.0015, 0.004), sway=0.15, beat=0.9, tumble=0.5, colors=("#ff8a2a", "#ffb347", "#ff5a1f"), glow=28.0, lets=0.0, leaf=False),
    "leaves": dict(count=46, fall=1.0, big=(0.045, 0.085), sway=0.22, beat=0.9, tumble=0.7, colors=("#c77a1e", "#a3521a", "#d9a441", "#7c6a24", "#8c3b1c"), glow=0.0, lets=0.45, leaf=True),
    "petals": dict(count=160, fall=0.7, big=(0.012, 0.02), sway=0.16, beat=1.0, tumble=0.9, colors=("#f6c9d4", "#fbe3e8", "#f2aebf"), glow=0.0, lets=0.6, leaf=True),
}


def _leaf_net(rows=6):
    """One leaf of length 1: pointed at both ends, folded a little along its middle and rolled at its tip."""
    y = np.linspace(0, 1, rows + 1)
    half = 0.30 * np.sin(np.pi * y ** 0.8) ** 0.9 * (1 - 0.25 * y)
    curl = 0.16 * (y - 0.4) ** 2
    v = np.concatenate([np.stack([side * half, y - 0.5, curl + abs(side) * half * 0.35], 1) for side in (-1, 0, 1)])
    n = rows + 1
    f = [(a * n + i, (a + 1) * n + i, (a + 1) * n + i + 1, a * n + i + 1) for a in (0, 1) for i in range(rows)]
    return v, np.array(f)


def _speck():
    """The smallest solid that still looks round: eight sides."""
    v = np.array([(1, 0, 0), (-1, 0, 0), (0, 1, 0), (0, -1, 0), (0, 0, 1), (0, 0, -1)], float) * 0.5
    f = np.array([(0, 2, 4, -1), (2, 1, 4, -1), (1, 3, 4, -1), (3, 0, 4, -1), (2, 0, 5, -1), (1, 2, 5, -1), (3, 1, 5, -1), (0, 3, 5, -1)])
    return v, f


def _adrift_look(colors, glow, lets):
    m = bpy.data.materials.new("adrift")
    m.use_nodes = True
    g = _Nodes(m.node_tree)
    b, end = m.node_tree.nodes["Principled BSDF"], m.node_tree.nodes["Material Output"]
    who, bright, _ = g.xyz(g.stored("chance"))
    c = rgb(colors[0])
    for i, q in enumerate(colors[1:], 1):
        c = g.blend(c, rgb(q), g.math("GREATER_THAN", who, i / len(colors)))
    c = g.shade(c, g.line(bright, 0, 1, 0.7, 1.2))
    g.put(b.inputs["Base Color"], c)
    b.inputs["Roughness"].default_value = 0.6
    if glow:
        g.put(b.inputs["Emission Color"], c)
        g.put(b.inputs["Emission Strength"], g.line(bright, 0, 1, glow * 0.3, glow))
    if lets:
        thin = g.node("BsdfTranslucent", {"Color": c})
        mix = g.node("MixShader")
        mix.inputs[0].default_value = lets
        m.node_tree.links.new(b.outputs[0], mix.inputs[1])
        m.node_tree.links.new(thin.outputs[0], mix.inputs[2])
        m.node_tree.links.new(mix.outputs[0], end.inputs["Surface"])
    return m


def adrift(what="dust", around=(0, 0, 1.5), size=(5, 5, 3), wind=(0.4, 0.1, 0.0), count=None, big=1.0, color=None, floor=None, seed=1):
    """Small things that drift through the air: "dust", "pollen", "snow", "ash", "embers", "leaves", "petals". They fill a box round a place (metres) and go with the wind (metres a second).
    In a still they hang where they are, in a clip (after clip()) they drift, fall, sway and tumble. floor: the height at which they stay lying. big: larger or smaller than usual."""
    k = _ADRIFT[what]
    rng = np.random.default_rng(seed)
    n = int(k["count"] if count is None else count)
    room, mid = np.asarray(size, float), np.asarray(around, float)
    t, start = _picture_times()
    go = np.asarray(wind, float) * rng.uniform(0.75, 1.2, (n, 1)) + np.array([0, 0, -1.0]) * k["fall"] * rng.uniform(0.7, 1.3, (n, 1))
    at0 = rng.uniform(0, 1, (n, 3)) * room
    phase, beat = rng.uniform(0, 6.28, (2, n)), 2 * math.pi * k["beat"] * rng.uniform(0.7, 1.4, n)
    side = _spun(rng.uniform(0, 6.28, n))
    at = at0[None] + go[None] * t[:, None, None]
    swing = np.sin(beat * t[:, None] + phase[0])
    at = at + side[None] * (k["sway"] * swing)[..., None]
    at[..., 2] += 0.25 * k["sway"] * np.cos(2 * (beat * t[:, None] + phase[0]))  # a leaf rises where it turns back
    inside = np.mod(at, room)
    edge = np.minimum(inside, room - inside) / (0.14 * room)
    here = np.prod(np.clip(edge, 0, 1) ** 0.5, -1) if len(t) > 1 else np.ones((1, n))  # it is gone before it comes in again on the other side
    p = inside - room / 2 + mid
    axis = rng.normal(size=(n, 3))
    axis /= np.linalg.norm(axis, axis=1, keepdims=True)
    angle = phase[1] + 2 * math.pi * k["tumble"] * rng.uniform(0.4, 1.5, n) * t[:, None] + 0.9 * swing
    turn = _turned(axis, angle)
    sizes = here * rng.uniform(*k["big"], n) * big
    if floor is not None:
        low = p[..., 2] < floor + 0.004
        p[..., 2] = np.where(low, floor + 0.004, p[..., 2])
        flat = _turned(np.repeat([[0, 0, 1.0]], n, 0), phase[1][None].repeat(len(t), 0))
        turn = np.where(low[..., None, None], flat, turn)
    v, f = _leaf_net() if k["leaf"] else _speck()
    colors = k["colors"] if color is None else (color,) if isinstance(color, str) else tuple(color)
    net = lambda i: (np.einsum("nij,kj->nki", turn[i], v) * sizes[i][:, None, None] + p[i][:, None]).reshape(-1, 3)
    faces = np.where(f[None] >= 0, f[None] + np.arange(n)[:, None, None] * len(v), -1).reshape(-1, 4)
    o = _as_object(what, net(0), faces, _adrift_look(colors, k["glow"], k["lets"]))
    _keep(o, "chance", np.repeat(rng.random((n, 3)), len(v), 0))
    if len(t) > 1:
        _led_through(o, np.array([net(i) for i in range(len(t))]), start)
    return o


def _spun(a):
    return np.stack([np.cos(a), np.sin(a), np.zeros_like(a)], -1)


def _turned(axis, angle):
    """Turns about an axis each: angle (pictures x things) gives pictures x things x 3 x 3."""
    x, y, z = axis.T
    K = np.zeros((len(axis), 3, 3))
    K[:, 0, 1], K[:, 0, 2], K[:, 1, 0], K[:, 1, 2], K[:, 2, 0], K[:, 2, 1] = -z, y, z, -x, -y, x
    s, c = np.sin(angle)[..., None, None], np.cos(angle)[..., None, None]
    return np.eye(3) + s * K + (1 - c) * (K @ K)


# ---- hot air ----

def shimmer(location=(0, 0, 1), to=None, long=6.0, high=2.0, strength=1.0, speed=1.5, up=False, seed=1):
    """Hot air: behind an engine, over a fire or a road in the sun. What lies behind it trembles. An upright sheet of it, seen from its broad side: location is where it begins, to is the way it streams
    (a place farther on); without one it stands along x. long, high: metres. up: it rises instead, as over a fire. In a clip the trembling moves on."""
    at = np.asarray(location, float)
    a = np.array([1.0, 0, 0]) if to is None else np.asarray(to, float) - at
    a = a / np.linalg.norm(a)
    b = np.array([0, 0, 1.0])
    out = np.cross(a, b)
    out /= np.linalg.norm(out)
    b = np.cross(out, a)
    v, f = [], []
    for side, thick in ((1, 0.004), (-1, -0.004)):  # in through one skin and out through the other: only the trembling is left
        i = len(v)
        v += [at + a * x + b * y + out * thick for x, y in ((0, -high / 2), (long, -high / 2), (long, high / 2), (0, high / 2))]
        f.append([i, i + 1, i + 2, i + 3][::side])
    flat = [(0, 0), (1, 0), (1, 1), (0, 1)] * 2
    m = bpy.data.materials.new("hot air")
    m.use_nodes = True
    g = _Nodes(m.node_tree)
    m.node_tree.nodes.remove(m.node_tree.nodes["Principled BSDF"])
    x, y, front = g.xyz(g.stored("flat"))
    go = g.node("Value")
    t = _Value(g, go.outputs[0])
    X, Y = x * long, y * high
    way = g.join(X * 1.4, Y * 1.4 - t, seed * 3.7) if up else g.join(X * 1.4 - t, Y * 2.2, seed * 3.7 + t * 0.35)
    high_ = g.noise(way, 1.6, 3, 0.55)
    fade = g.step(x, 0.0, 0.08) * g.step(x, 1.0, 0.45) * g.step(y, 0.0, 0.3) * g.step(y, 1.0, 0.7) if not up else g.step(y, 0.0, 0.1) * g.step(y, 1.0, 0.35) * g.step(x, 0.0, 0.25) * g.step(x, 1.0, 0.75)
    bump = g.node("Bump", {"Strength": 1.0, "Distance": 0.22 * strength, "Height": high_ * fade * front})
    glass = g.node("BsdfRefraction", {"Color": (1, 1, 1, 1), "Roughness": 0.0, "IOR": 1.05})
    m.node_tree.links.new(bump.outputs[0], glass.inputs["Normal"])
    m.node_tree.links.new(glass.outputs[0], m.node_tree.nodes["Material Output"].inputs["Surface"])
    o = _as_object("Hot air", np.array(v), np.array(f), m, soft=False)
    _keep(o, "flat", np.concatenate([np.array(flat, float), np.repeat([[1.0], [0.0]], 4, 0)], 1))
    for k in ("visible_shadow", "visible_diffuse", "visible_glossy", "visible_volume_scatter"):
        setattr(o, k, False)
    times, start = _picture_times()
    if len(times) > 1:
        q = go.outputs[0]
        for i, w in ((start, 0.0), (start + 24, speed * 24 * times[1])):
            q.default_value = w
            q.keyframe_insert("default_value", frame=i)
        _evenly(m.node_tree, on=True)
    return o
