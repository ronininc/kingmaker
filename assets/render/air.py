# The world from high up: an open sky, a wide sea, islands with forests and beaches, snowy mountains, clouds, and a private jet.
# Everything is made from numbers: the land is folded noise, the clouds are small volumes that are lit once and then
# stand far away as pictures of themselves, which costs the renderer nothing. Sizes are metres, z is up.
# Runs after places.py, in the same space.
import numpy as np


def _drawn_out(shape, cells, rng):
    """Random numbers on a coarse grid, drawn out smoothly to a fine one. shape: points each way. cells: how many cells lie along them."""
    a = rng.random([int(math.ceil(c)) + 4 for c in cells]).astype(np.float32)
    for axis, (n, c) in enumerate(zip(shape, cells)):
        t = np.linspace(0, c, n) + 1
        i = np.minimum(np.floor(t).astype(int), a.shape[axis] - 3)
        f = (t - i).astype(np.float32)
        out = 0
        for k, w in enumerate(((1 - f) ** 3 / 6, (3 * f ** 3 - 6 * f ** 2 + 4) / 6, (-3 * f ** 3 + 3 * f ** 2 + 3 * f + 1) / 6, f ** 3 / 6)):
            out = out + np.take(a, i + k - 1, axis) * w.reshape([-1 if j == axis else 1 for j in range(a.ndim)])
        a = out
    return ((a - 0.5) * 2.4 + 0.5).clip(0, 1)


def _folded(shape, cells, rng, octaves=5, rough=0.5, kind="plain"):
    """Noise on noise, from 0 to 1. kind: 'plain', 'ridge' (sharp crests) or 'puff' (round heaps with sharp creases between them)."""
    total, much, size = 0, 0, 1.0
    for o in range(octaves):
        n = _drawn_out(shape, [c * 2 ** o for c in cells], rng)
        n = n if kind == "plain" else 1 - np.abs(2 * n - 1) if kind == "ridge" else np.abs(2 * n - 1)
        total, much, size = total + n * size, much + size, size * rough
    return total / much


def _far_air(m, far=None):
    """What is far away fades into the air in front of it, in the colour the sky has at the horizon."""
    color, reach, bend = _remember.get("air", ((0.42, 0.64, 0.88), 24000.0, 2.2))
    t = m.node_tree
    g = _Nodes(t)
    end = next(n for n in t.nodes if n.type == "OUTPUT_MATERIAL")
    old = end.inputs["Surface"].links[0].from_socket
    gone = 1 - g.math("EXPONENT", 0 - g.math("POWER", g.out(g.node("CameraData"), "View Distance") * (1.0 / (far or reach)), bend))
    mix = g.node("MixShader", {"Fac": gone})
    t.links.new(old, mix.inputs[1])
    t.links.new(g.node("Emission", {"Color": (*color, 1.0), "Strength": 1.0}).outputs[0], mix.inputs[2])
    t.links.new(mix.outputs[0], end.inputs["Surface"])
    return m


# the sky from the horizon up: (degrees up, colour), as it is near the ground and as it is high up in thin air
_SKY_LOW = ((0, (0.70, 0.86, 1.00)), (3, (0.52, 0.72, 0.95)), (10, (0.32, 0.53, 0.84)), (25, (0.17, 0.35, 0.68)), (50, (0.10, 0.24, 0.55)), (90, (0.07, 0.18, 0.46)))
_SKY_HIGH = ((0, (0.41, 0.77, 1.04)), (1, (0.21, 0.52, 0.86)), (2.2, (0.145, 0.40, 0.72)), (3.8, (0.107, 0.277, 0.552)), (7, (0.077, 0.163, 0.355)), (10, (0.061, 0.107, 0.247)),
             (16, (0.033, 0.062, 0.146)), (22, (0.020, 0.042, 0.094)), (30, (0.013, 0.030, 0.076)), (90, (0.008, 0.018, 0.053)))


def open_sky(sun=(62, 46), deep=1.0, sunlight=9.5, strength=1.0, warm="#fff1df", clear=1.0):
    """The sky as the air makes it, with its sun. sun: to the side (0 is behind the camera, more is to the right) and up, in degrees.
    deep: 0 is the pale blue one sees from the ground, 1 the dark blue high up. clear: how far one can see (1 is a fine day, 0.4 is hazy).
    Call it before sea(), island(), mountain() and clouds(): they fade into the colour it has at the horizon."""
    if scene.world is None:
        scene.world = bpy.data.worlds.new("World")
    scene.world.use_nodes = True
    tree = scene.world.node_tree
    tree.nodes.clear()
    g = _Nodes(tree)
    to = _toward(*sun)
    way = g.vector("NORMALIZE", g.out(g.node("TexCoord"), "Generated"))
    x, y, z = g.xyz(way)
    ramp = g.node("ValToRGB", {"Fac": g.math("SQRT", g.math("MAXIMUM", z, 0.0))})
    stops = sorted({d for d, _ in _SKY_LOW + _SKY_HIGH})
    of = lambda table, d: np.array([np.interp(d, [q for q, _ in table], [c[i] for _, c in table]) for i in range(3)])
    tone = lambda d: of(_SKY_LOW, d) ** (1 - deep) * of(_SKY_HIGH, d) ** deep
    e = ramp.color_ramp.elements
    e[0].position, e[0].color = 0.0, (*tone(0), 1)
    e[1].position, e[1].color = 1.0, (*tone(90), 1)
    for d in stops[1:-1]:
        q = e.new(math.sqrt(math.sin(math.radians(d))))
        q.color = (*tone(d), 1)
    c = g.out(ramp, "Color")
    near = g.math("MAXIMUM", g.vector("DOT_PRODUCT", way, tuple(to)), 0)
    c = g.vector("ADD", c, g.shade(rgb(warm)[:3], near ** 180 * 1.6 + near ** 12 * 0.10))
    c = g.blend(c, (*(tone(0) * 0.35), 1), g.step(z, 0.0, -0.10))
    shines = g.out(g.node("LightPath"), "Is Glossy Ray") * deep
    c = g.vector("ADD", c, g.shade((0.022, 0.034, 0.058), shines * g.step(z, -0.05, 0.25)))
    _around(g, tree, c, strength, None)
    _remember["air"] = (tuple(tone(0) * np.array([1.0, 0.84, 0.86])), 24000.0 * clear, 2.2)
    _remember["sunlight"] = (sun, sunlight)
    s = bpy.data.lights.new("Sun", "SUN")
    s.energy, s.angle, s.color = sunlight, math.radians(0.6), rgb(warm)[:3]
    o = bpy.data.objects.new("Sun", s)
    scene.collection.objects.link(o)
    o.rotation_euler = (-to).to_track_quat("-Z", "Y").to_euler()
    return o


def sea(level=0.0, size=160000.0, color="#061826", deep="#05152b", wind=0.5, far=None, seed=1, glitter=None):
    """Open water to the horizon: swell, chop and ripples, streaks where the wind runs, white tops when it blows.
    glitter: (side, up, strength) of the light that dances on it, when that is not to be the sun of the scene."""
    n = 48
    r = np.r_[0, np.geomspace(30, size / 2, 40)]
    a = np.arange(n) * 2 * np.pi / n
    v = np.stack([np.outer(r, np.cos(a)), np.outer(r, np.sin(a)), np.full((len(r), n), float(level))], -1).reshape(-1, 3)
    i = np.arange(len(r) * n).reshape(len(r), n)
    j = np.roll(i, -1, 1)
    o = _mesh("Sea", v.tolist(), np.stack([i[:-1], i[1:], j[1:], j[:-1]], -1).reshape(-1, 4).tolist())
    m = material(deep, roughness=0.16)
    g = _Nodes(m.node_tree)
    b = next(q for q in m.node_tree.nodes if q.type == "BSDF_PRINCIPLED")
    at = g.vector("ADD", g.out(g.node("NewGeometry"), "Position"), (seed * 311.0, seed * 97.0, 0))
    x, y, _ = g.xyz(at)
    dist = g.out(g.node("CameraData"), "View Distance")
    near = g.math("DIVIDE", 1.0, 1 + dist * 0.00012)
    run = g.join(x * 0.90 + y * 0.44, (y * 0.90 - x * 0.44) * 0.38, 0.0)  # waves lie across the wind
    swell, chop, small = g.noise(run, 1 / 70, 3, 0.55, 0.3), g.noise(run, 1 / 19, 4, 0.62, 0.4), g.noise(at, 1 / 3.5, 3, 0.6)
    high = swell * 5.5 + chop * 5.0 + small * 0.5
    g.put(b.inputs["Normal"], g.out(g.node("Bump", {"Strength": near * (0.6 + 1.4 * wind), "Distance": 1.0, "Height": high}), "Normal"))
    wide, lane = g.noise(at, 1 / 1400, 4, 0.55, 0.5), g.noise(g.join(x * 0.9 + y * 0.4, (y * 0.9 - x * 0.4) * 0.10, 3.0), 1 / 170, 4, 0.62)
    c = g.blend(rgb(deep), rgb(color), g.step(wide, 0.35, 0.65) * 0.6)
    c = g.shade(c, g.line(wide, 0.3, 0.7, 0.80, 1.22) * g.line(lane, 0.3, 0.7, 0.86, 1.16) * g.line(chop, 0.3, 0.7, 0.80, 1.20))
    fleck = g.noise(run, 1 / 7, 5, 0.72)
    white = g.step(fleck, 0.735 - 0.06 * wind, 0.79 - 0.06 * wind) * g.step(lane, 0.40, 0.62) * min(1.0, wind * 1.4)
    g.put(b.inputs["Base Color"], g.blend(c, rgb("#dfe9ee"), white * 0.45))
    g.put(b.inputs["Roughness"], g.math("MINIMUM", 0.15 + dist * 0.000022, 0.36) + white * 0.4)
    b.inputs["IOR"].default_value = 1.333
    b.inputs["Specular IOR Level"].default_value = 0.30
    o.data.materials.clear()
    o.data.materials.append(_far_air(m, far))
    if glitter:
        s = bpy.data.lights.new("Glitter", "SUN")
        s.energy, s.angle, s.color = glitter[2], math.radians(1.5), (1.0, 0.95, 0.88)
        l = bpy.data.objects.new("Glitter", s)
        scene.collection.objects.link(l)
        l.rotation_euler = (-_toward(*glitter[:2])).to_track_quat("-Z", "Y").to_euler()
        l.visible_diffuse = False  # it only shines, it does not light
        only = bpy.data.collections.new("Glitter")
        only.objects.link(o)
        l.light_linking.receiver_collection = only
    return o


def _land(height, step, at, turn, look, name="Land", only=None):
    """A grid of heights as a mesh, with its steepness kept for the shader."""
    ny, nx = height.shape
    x, y = (np.arange(nx) - (nx - 1) / 2) * step, (np.arange(ny) - (ny - 1) / 2) * step
    v = np.stack([np.broadcast_to(x, height.shape), np.broadcast_to(y[:, None], height.shape), height], -1).reshape(-1, 3)
    i = np.arange(nx * ny).reshape(ny, nx)
    f = np.stack([i[:-1, :-1], i[:-1, 1:], i[1:, 1:], i[1:, :-1]], -1).reshape(-1, 4)
    f = f[((height if only is None else only).reshape(-1)[f] > -3.0).any(1)]
    me = bpy.data.meshes.new(name)
    me.vertices.add(len(v))
    me.vertices.foreach_set("co", v.astype(np.float32).ravel())
    me.loops.add(f.size)
    me.loops.foreach_set("vertex_index", f.astype(np.int32).ravel())
    me.polygons.add(len(f))
    me.polygons.foreach_set("loop_start", np.arange(0, f.size, 4, dtype=np.int32))
    me.polygons.foreach_set("use_smooth", np.ones(len(f), bool))
    me.update(calc_edges=True)
    me.materials.append(look)
    o = bpy.data.objects.new(name, me)
    scene.collection.objects.link(o)
    o.location, o.rotation_euler.z = at, math.radians(turn)
    return o


def _forest(rock="#5d5a52", green="#0f1d0d", light="#2c3f1c", sand="#cdbb92", snow=None, far=None, top=300.0, seed=1):
    """Land as it looks from above: sand at the water, forest on what is flat enough, bare rock where it is steep, snow above a line."""
    m = material(green, roughness=0.9)
    g = _Nodes(m.node_tree)
    b = next(q for q in m.node_tree.nodes if q.type == "BSDF_PRINCIPLED")
    at = g.out(g.node("TexCoord"), "Object")
    p = g.vector("ADD", at, (seed * 91.0, seed * 37.0, 0))
    _, _, z = g.xyz(at)
    flat = g.xyz(g.out(g.node("NewGeometry"), "Normal"))[2]
    big, middle, small = g.noise(p, 1 / 220, 4, 0.6), g.noise(p, 1 / 38, 4, 0.62), g.noise(p, 1 / 9, 3, 0.62)
    crowns = g.cells(p, 1 / 11, "SMOOTH_F1")
    trees = g.blend(rgb(green), rgb(light), g.step(middle * 0.6 + small * 0.4, 0.40, 0.72) * 0.55)
    trees = g.shade(trees, g.step(crowns, 0.75, 0.1, 0.55, 1.25) * g.line(big, 0.3, 0.7, 0.75, 1.2))
    layers = g.noise(g.join(*[q * w for q, w in zip(g.xyz(p), (0.012, 0.012, 0.14))]), 1.0, 5, 0.65, 0.4)
    stone = g.shade(rgb(rock)[:3], g.line(layers, 0.3, 0.7, 0.62, 1.30) * g.line(middle, 0.3, 0.7, 0.85, 1.12))
    bare = g.step(flat + (middle - 0.5) * 0.35, *((0.74, 0.58) if snow is not None else (0.62, 0.46)))
    c = g.blend(trees, stone, bare)
    if snow is not None:
        lies = g.step(z + (big - 0.5) * top * 0.35 + (middle - 0.5) * top * 0.10, snow - top * 0.04, snow + top * 0.06) * g.step(flat + (small - 0.5) * 0.12, 0.42, 0.60)
        meadow = g.step(z + (big - 0.5) * top * 0.4, snow - top * 0.28, snow - top * 0.10)
        c = g.blend(c, g.blend(stone, rgb("#7d7a68"), 0.3), meadow)
        c = g.blend(c, rgb("#eef3f8"), lies)
        g.put(b.inputs["Roughness"], g.between(0.92, 0.55, lies))
    else:
        c = g.blend(c, rgb(sand), g.step(z + (middle - 0.5) * 5.0, 6.0, 2.5) * g.step(flat, 0.80, 0.93))
    g.put(b.inputs["Base Color"], c)
    high = g.step(crowns, 0.8, 0.0) * 6.0 + small * 3.0 + middle * 6.0
    g.put(b.inputs["Normal"], g.out(g.node("Bump", {"Strength": 0.75, "Distance": 1.0, "Height": high}), "Normal"))
    b.inputs["Specular IOR Level"].default_value = 0.15
    return _far_air(m, far)


def _shallows(far):
    """Water over sand: it turns green and light towards the beach, with a white line where the waves break."""
    m = material("#1f8f97", roughness=0.18)
    t = m.node_tree
    g = _Nodes(t)
    b = next(q for q in t.nodes if q.type == "BSDF_PRINCIPLED")
    deep = g.out(g.node("Attribute", attribute_type="GEOMETRY", attribute_name="deep"), "Fac")
    at = g.out(g.node("TexCoord"), "Object")
    middle = g.noise(at, 1 / 45, 4, 0.6)
    d = deep + (middle - 0.5) * 14.0
    c = g.blend(rgb("#7fc6b4"), rgb("#12667f"), g.step(d, 2.0, 24.0))
    foam = g.step(d, 3.2, 1.2) * g.step(g.noise(at, 1 / 8, 4, 0.7), 0.36, 0.56)
    g.put(b.inputs["Base Color"], g.blend(c, rgb("#f1f6f6"), foam))
    _far_air(m, far)
    end = next(q for q in t.nodes if q.type == "OUTPUT_MATERIAL")
    clear = g.node("MixShader", {"Fac": g.math("MAXIMUM", g.step(d, 46.0, 3.0) * 0.92, foam)})
    seen = end.inputs["Surface"].links[0].from_socket
    t.links.new(g.node("BsdfTransparent").outputs[0], clear.inputs[1])
    t.links.new(seen, clear.inputs[2])
    t.links.new(clear.outputs[0], end.inputs["Surface"])
    return m


def island(location=(0, 4000, 0), long=1800.0, wide=900.0, high=170.0, turn=0.0, seed=1, points=260, kind="green", far=None, coves=1.0):
    """An island: coves and headlands, a ridge, forest, small beaches, green water round it. kind: 'green' or 'atoll' (a ring of sand around a lagoon)."""
    rng = np.random.default_rng(seed + 40)
    step = long * 1.5 / points
    ny = int(wide * 1.7 / step)
    y, x = np.meshgrid((np.arange(ny) - ny / 2) * step, (np.arange(points) - points / 2) * step, indexing="ij")
    cells = (ny * step / (long * 0.42), points * step / (long * 0.42))
    coast, folds, fine = _folded(x.shape, cells, rng, 6, 0.55), _folded(x.shape, [c * 1.6 for c in cells], rng, 6, 0.50, "ridge"), _folded(x.shape, [c * 9 for c in cells], rng, 4, 0.6)
    r = np.sqrt((x / (long / 2)) ** 2 + (y / (wide / 2)) ** 2)
    if kind == "atoll":
        a = np.arctan2(y, x)
        ring = np.exp(-((r - 0.82 - 0.10 * (coast - 0.5)) / (0.055 + 0.05 * _drawn_out((720,), (9,), rng)[((a / 6.2832 + 0.5) * 719).astype(int)])) ** 2)
        land = ring * 7.0 - 2.6 + (fine - 0.5) * 3.0
        under = (1 - r.clip(0, 1.3)) * 60
    else:
        m = 1 - r + (coast - 0.5) * (0.9 + 0.7 * coves)
        land = np.where(m > 0, (m.clip(0, 1) ** 0.85) * (0.30 + 0.95 * folds ** 1.5) * high * 1.5 + 1.5 * _ease(m, 0, 0.05) + (fine - 0.5) * 7.0 * _ease(m, 0.03, 0.2), m * 170.0)
        under = m * 90.0
    o = _land(land, step, location, turn, _forest(far=far, top=high, seed=seed), "Island")
    deep = np.where(land > 0, 0, -np.minimum(land, 0) * 0.9 if kind != "atoll" else (3.0 + (land < -1) * (r > 0.95) * (r - 0.95) * 160))
    rim = np.minimum(np.minimum(x - x.min(), x.max() - x), np.minimum(y - y.min(), y.max() - y)) / (long * 0.12)
    deep = np.maximum(deep, 60.0 * (1 - rim.clip(0, 1)))
    w = _land(np.full(land.shape, 0.4), step, location, turn, _shallows(far), "Shallows", 55.0 - deep)
    a = w.data.attributes.new("deep", "FLOAT", "POINT")
    a.data.foreach_set("value", deep.astype(np.float32).ravel())
    w.visible_shadow = False
    return o


def mountain(location=(0, 9000, 0), wide=6000.0, high=2600.0, snow=0.45, turn=0.0, seed=1, points=420, sharp=1.0, far=None):
    """A mountain with ridges, gullies and snow. snow: how far up its line lies, 0 to 1 (more than 1: none)."""
    rng = np.random.default_rng(seed + 7)
    step = wide / points
    y, x = np.meshgrid(np.linspace(-1, 1, points), np.linspace(-1, 1, points), indexing="ij")
    warp = [_folded(x.shape, (3, 3), rng, 3) - 0.5 for _ in range(2)]
    px, py = x + warp[0] * 0.5, y + warp[1] * 0.5
    r = np.sqrt(px ** 2 + (py * 1.15) ** 2)
    cone = (1 - r).clip(0, 1) ** (0.9 + 0.5 * sharp)
    ridges, fine = _folded(x.shape, (4, 4), rng, 7, 0.50, "ridge"), _folded(x.shape, (22, 22), rng, 5, 0.55, "ridge")
    h = cone * (0.45 + 0.75 * ridges ** 1.4) + 0.06 * cone ** 0.5 * (fine - 0.5)
    for _ in range(26):  # water has carved it: what is steep slides, what is low fills
        p = np.pad(h, 1, "edge")
        low = np.minimum.reduce([p[:-2, 1:-1], p[2:, 1:-1], p[1:-1, :-2], p[1:-1, 2:]])
        slide = ((h - low) - 1.35 * step / high * (0.7 + 0.8 * ridges)).clip(0) * 0.35
        h = h - slide
    h = h / h.max() * high - 4.0
    return _land(h, step, location, turn, _forest(snow=snow * high if snow <= 1 else None, far=far, top=high, green="#1d2c18", light="#465427", seed=seed), "Mountain")


def _cumulus(seed=1, shape=(330, 110, 160), sun=(0.5, -0.5, 0.7), flat=1.0, ragged=1.0):
    """One heap of cloud: a small volume, lit by the sun and the sky, and the picture it gives from the side. Rows from below, red green blue and how dense."""
    rng = np.random.default_rng(seed + 11)
    nx, ny, nz = shape
    one = 2.0 / nx
    x, y, z = (np.arange(nx, dtype=np.float32) * one - 1)[:, None, None], (np.arange(ny, dtype=np.float32) - ny / 2)[None, :, None] * one, (np.arange(nz, dtype=np.float32) * one)[None, None, :]
    f = np.full(shape, -1.0, np.float32)
    tall = nz * one
    for i in range(26):  # heaps on heaps, the highest near the middle
        u = rng.normal(0, 0.34)
        up = max(0.0, 1 - (u / 0.85) ** 2)
        r = rng.uniform(0.10, 0.24) * (0.45 + 0.75 * up)
        c = (float(np.clip(u, -0.85 + r, 0.85 - r)), rng.normal(0, 0.10), 0.10 + rng.uniform(0, 1) ** 1.2 * max(0.0, tall * 0.80 - r) * up * (0.75 if i > 3 else 0.35))
        d = 1 - np.sqrt((x - c[0]) ** 2 + (y - c[1]) ** 2 + ((z - c[2]) * 1.05) ** 2) / r
        f = np.maximum(f, d * min(1.0, r / 0.15))
    size = (nx * one, ny * one, nz * one)
    puffs = _folded(shape, [s * 5.0 for s in size], rng, 5, 0.56, "puff")
    wisps = _folded(shape, [s * 3.0 for s in size], rng, 4, 0.6)
    f = f + (puffs - 0.42) * 0.95 * ragged + (wisps - 0.5) * 0.35
    floor = 0.10 + 0.05 * (wisps[:, :, :1] - 0.5)
    dense = _ease(f, 0.0, 0.30) * _ease(z, floor - 0.05 * flat, floor + 0.05)
    edge = np.minimum(np.minimum(x + 1, 1 - x) * 14, (tall - z) * 14).clip(0, 1)
    dense = (dense * edge).astype(np.float32)
    # light: how much cloud lies between each place and the sun, and between it and the sky
    s = _unit(np.array(sun, float))
    thick = np.zeros(shape, np.float32)
    far = 0.0
    for k in range(15):
        step = 1.6 * 1.24 ** k
        far += step
        i, j, l = (int(round(c * far)) for c in s)
        if abs(i) >= nx or abs(j) >= ny or l >= nz:
            break
        cut = lambda n, d: (slice(max(0, -d), n - max(0, d)), slice(max(0, d), n + min(0, d)))
        (a0, b0), (a1, b1), (a2, b2) = cut(nx, i), cut(ny, j), cut(nz, l)
        thick[a0, a1, a2] += dense[b0, b1, b2] * step
    over = np.cumsum(dense[:, :, ::-1], 2)[:, :, ::-1]
    k = 0.085
    direct = 0.66 * np.exp(-k * 1.25 * thick) + 0.24 * np.exp(-k * 0.32 * thick) + 0.10 * np.exp(-k * 0.08 * thick)
    direct *= 1 - 0.55 * np.exp(-dense * 2.2 - (1 - np.exp(-k * thick)) * 3) * 0.6
    sky = 0.35 + 0.65 * np.exp(-0.035 * over)
    tau = np.cumsum(dense * 0.16, 1)
    through = np.exp(-np.concatenate([np.zeros((nx, 1, nz), np.float32), tau[:, :-1]], 1))
    w = through * (1 - np.exp(-dense * 0.16))
    full = w.sum(1)
    rgb_ = [((direct * a + sky * b) * w).sum(1) / np.maximum(full, 1e-5) for a, b in ((1.0, 0.30), (0.965, 0.38), (0.90, 0.50))]
    return np.stack([*rgb_, full], -1).transpose(1, 0, 2)


def _cloud_look(k, sun, power, far, **how):
    key = ("cloud", k, tuple(np.round(sun, 2)), round(power, 2), far, tuple(sorted(how.items())))
    color, reach, bend = _remember.get("air", ((0.42, 0.64, 0.88), 24000.0, 2.2))
    if key not in _remember:
        a = _cumulus(k, sun=sun, **how)
        im = bpy.data.images.new("cloud", a.shape[1], a.shape[0], alpha=True, float_buffer=True)
        im.alpha_mode = "STRAIGHT"
        im.colorspace_settings.name = "Non-Color"
        im.pixels.foreach_set(a.astype(np.float32).ravel())
        im.pack()
        m = bpy.data.materials.new("cloud")
        m.use_nodes = True
        t = m.node_tree
        t.nodes.remove(t.nodes["Principled BSDF"])
        g = _Nodes(t)
        tex = t.nodes.new("ShaderNodeTexImage")
        tex.image, tex.extension, tex.interpolation = im, "CLIP", "Cubic"
        t.links.new(g.out(g.node("TexCoord"), "UV").out, tex.inputs["Vector"])
        glow = g.node("Emission", {"Strength": power})
        t.links.new(tex.outputs["Color"], glow.inputs["Color"])
        air = g.node("Emission", {"Color": (*[q * 1.05 for q in color], 1.0), "Strength": 1.0})
        gone = g.node("MixShader", {"Fac": 1 - g.math("EXPONENT", 0 - g.math("POWER", g.out(g.node("CameraData"), "View Distance") * (1.0 / (far or reach * 1.9)), 1.6))})
        t.links.new(glow.outputs[0], gone.inputs[1])
        t.links.new(air.outputs[0], gone.inputs[2])
        mix = g.node("MixShader")
        t.links.new(tex.outputs["Alpha"], mix.inputs[0])
        t.links.new(g.node("BsdfTransparent").outputs[0], mix.inputs[1])
        t.links.new(gone.outputs[0], mix.inputs[2])
        t.links.new(mix.outputs[0], next(n for n in t.nodes if n.type == "OUTPUT_MATERIAL").inputs["Surface"])
        m.cycles.emission_sampling = "NONE"
        _remember[key] = (m, a.shape[1] / a.shape[0])
    return _remember[key]


def clouds(count=220, near=5200.0, far=60000.0, level=-450.0, size=(150, 620), side=32.0, seen_from=(0, 0, 0), sun=None, seed=1, kinds=5, power=None, air=None, ahead=0.0):
    """Heaps of cloud, all at one level as they are on a fine day. near, far: how far off. size: how wide, from and to. side: how many degrees to each side of the view.
    ahead: which way the view goes, degrees to the left of straight on. The sun is that of open_sky(), which comes first."""
    rng = np.random.default_rng(seed + 3)
    at, much = _remember.get("sunlight", ((62, 46), 9.5))
    to = np.array(_toward(*(sun or at)))
    power = power or much * 0.19
    m = math.radians(ahead)
    lit = (float(to @ np.array([math.cos(m), math.sin(m), 0])), float(to @ np.array([-math.sin(m), math.cos(m), 0])), float(to[2]))  # as the view sees the sun
    out = []
    shapes = [dict(), dict(shape=(360, 100, 110)), dict(ragged=1.35), dict(shape=(400, 90, 90), ragged=1.2), dict(shape=(280, 110, 180), ragged=1.1)]
    for i in range(count):
        t = rng.random()
        d = (near ** -0.35 + (far ** -0.35 - near ** -0.35) * t) ** (-1 / 0.35)
        a = math.radians(rng.uniform(-side, side) + ahead)
        k = int(rng.integers(kinds))
        ahead_ = np.array([-math.sin(a), math.cos(a), 0])
        right = np.array([math.cos(a), math.sin(a), 0])
        m, wide = _cloud_look(k + seed * 10, lit, power, air, **shapes[k % len(shapes)])
        w = size[0] * (size[1] / size[0]) ** rng.random() * (1 + 1.6 * _ease(d, near, far * 0.6))
        h = w / wide
        c = np.array(seen_from, float) + ahead_ * d
        z = level + rng.normal(0, 40)
        s = 1 if rng.random() < 0.5 or abs(lit[0]) > 0.35 else -1
        grow = rng.uniform(0.75, 1.25)
        v = [c + right * w * q + np.array([0, 0, z - c[2] + h * r * grow]) for q, r in ((-0.5, -0.1), (0.5, -0.1), (0.5, 0.9), (-0.5, 0.9))]
        me = bpy.data.meshes.new("Cloud")
        me.from_pydata([tuple(q) for q in v], [], [(0, 1, 2, 3)])
        uv = me.uv_layers.new(name="UVMap")
        for l, q in zip(uv.data, ((0, 0), (1, 0), (1, 1), (0, 1)) if s > 0 else ((1, 0), (0, 0), (0, 1), (1, 1))):
            l.uv = q
        me.materials.append(m)
        o = bpy.data.objects.new("Cloud", me)
        scene.collection.objects.link(o)
        o.visible_shadow = o.visible_diffuse = o.visible_glossy = False
        o["air"] = True
        out.append(o)
    scene.cycles.transparent_max_bounces = max(scene.cycles.transparent_max_bounces, 64)
    return out


# ---- a private jet ----

def _painted_metal(name, color, rough=0.22, metal=0.0, coat=1.0, across=(), along=(), rivets=True, bands=(), soil=0.5, spec=0.5):
    """The skin of an aircraft: paint or bare polished metal, thin joints between its sheets, rows of flush rivets beside them.
    It reads "flat", metres on the skin itself. across, along: where joints run. bands: (from, to, colour) stripes along it."""
    m = material(color, roughness=rough, metallic=metal)
    g = _Nodes(m.node_tree)
    b = next(q for q in m.node_tree.nodes if q.type == "BSDF_PRINCIPLED")
    u, v, _ = g.xyz(g.stored("flat"))
    p = g.join(u, v, 0.0)
    big, small = g.noise(p, 1.3, 4, 0.6), g.noise(p, 26.0, 3, 0.6)
    c = g.shade(rgb(color)[:3], g.line(big, 0.3, 0.7, 0.93, 1.03))
    for a, z, tone in bands:
        c = g.blend(c, rgb(tone), g.step(v, a - 0.0015, a + 0.0015) * g.step(v, z + 0.0015, z - 0.0015))
    joint, dots = None, None
    for q, other, at in [(u, v, i) for i in across] + [(v, u, i) for i in along]:
        far = g.math("ABSOLUTE", q - at)
        line = g.step(far, 0.0022, 0.0008)
        joint = line if joint is None else g.math("MAXIMUM", joint, line)
        if rivets:
            beat = (g.math("FRACT", other / 0.028) - 0.5) * 0.028
            ring = g.math("SQRT", beat * beat + (far - 0.016) * (far - 0.016))
            dot = g.step(ring, 0.0030, 0.0022)
            dots = dot if dots is None else g.math("MAXIMUM", dots, dot)
    high = small * 0.00004 + g.noise(p, 3.2, 2, 0.5) * 0.0016
    if joint is not None:
        run = g.noise(g.join(u * 0.7, v * 9.0, 0.0), 1.0, 4, 0.6)
        c = g.shade(c, 1 - joint * 0.72)
        c = g.blend(c, rgb("#6b675f"), g.step(run, 0.52, 0.80) * 0.10 * soil)
        high = high - joint * 0.0012
    if dots is not None:
        c = g.shade(c, 1 - dots * (0.16 if metal < 0.5 else 0.25))
        high = high - dots * 0.0002
    g.put(b.inputs["Base Color"], c)
    scratch = g.noise(g.join(u * 0.8, v * 60.0, 3.0), 1.0, 3, 0.7) if metal > 0.5 else small
    g.put(b.inputs["Roughness"], g.line(scratch, 0.3, 0.7, rough * 0.75, rough * 1.35))
    g.put(b.inputs["Normal"], g.out(g.node("Bump", {"Strength": 0.6, "Distance": 1.0, "Height": high}), "Normal"))
    b.inputs["Coat Weight"].default_value, b.inputs["Coat Roughness"].default_value = coat, 0.03
    b.inputs["Specular IOR Level"].default_value = spec
    return m


def _plated(name, v, f, flat, looks, which=None):
    """A mesh with its own measure on it, and one or more skins."""
    me = bpy.data.meshes.new(name)
    me.from_pydata(np.asarray(v, float).reshape(-1, 3).tolist(), [], [[int(i) for i in q] for q in f])
    me.polygons.foreach_set("use_smooth", np.ones(len(f), bool))
    a = me.attributes.new("flat", "FLOAT_VECTOR", "POINT")
    q = np.zeros((len(me.vertices), 3), np.float32)
    q[:, :2] = np.asarray(flat, float).reshape(-1, 2)
    a.data.foreach_set("vector", q.ravel())
    for l in looks:
        me.materials.append(l)
    if which is not None:
        me.polygons.foreach_set("material_index", np.asarray(which, np.int32))
    o = bpy.data.objects.new(name, me)
    scene.collection.objects.link(o)
    return o


def _grid_faces(m, n, shut=False):
    i = np.arange(m * n).reshape(m, n)
    j = np.roll(i, -1, 1) if shut else i[:, 1:]
    i = i if shut else i[:, :-1]
    return np.stack([i[:-1], j[:-1], j[1:], i[1:]], -1).reshape(-1, 4)


def _wing_skin(root, tip, thick=0.12, camber=0.018):
    """The surface of a wing between two stations: (x, y of its front edge, z, how deep, how much it is turned up).
    Gives a function: how far along it (0 to 1), how far round its front edge as a share of its depth (below is less than 0) and how far off the skin -> the place."""
    k = (1 - np.cos(np.linspace(0, np.pi, 200))) / 2
    half = 5 * thick * (0.2969 * np.sqrt(k) - 0.126 * k - 0.3516 * k ** 2 + 0.2843 * k ** 3 - 0.1036 * k ** 4)
    mid = np.where(k < 0.4, camber / 0.16 * (0.8 * k - k ** 2), camber / 0.36 * (0.2 + 0.8 * k - k ** 2)) if camber else k * 0
    line = np.concatenate([np.stack([k, mid - half], 1)[::-1], np.stack([k, mid + half], 1)[1:]])  # from the back, below, round the front, to the back, above
    s = np.r_[0, np.cumsum(np.linalg.norm(np.diff(line, axis=0), axis=1))]
    s = s - s[199]
    way = np.gradient(line, s, axis=0)
    out = np.stack([-way[:, 1], way[:, 0]], 1)
    out[~np.isfinite(out)] = 0

    def at(t, q, off=0.0):
        t, q = np.broadcast_arrays(np.asarray(t, float), np.asarray(q, float))
        x, y, z, deep, up = (a + (b - a) * t for a, b in zip(root, tip))
        q = np.clip(q, s[0], s[-1])
        c = [np.interp(q, s, line[:, i]) * deep + np.interp(q, s, out[:, i]) * off for i in (0, 1)]
        a = np.radians(up)
        return np.stack([x, y + c[0] * np.cos(a) + c[1] * np.sin(a), z - c[0] * np.sin(a) + c[1] * np.cos(a)], -1)
    at.ends = (s[0], s[-1])
    at.deep = lambda t: root[3] + (tip[3] - root[3]) * t
    return at


def _wing(name, skin, looks, band=0.095, under=0.12, n=46, flip=False):
    """A wing as a mesh. Its front edge, `band` of its depth above and `under` below, is of the second look: bare metal."""
    t = np.linspace(0, 1, n)
    q = np.concatenate([np.linspace(skin.ends[0], -under, 30)[:-1], np.linspace(-under, band, 33)[:-1], np.linspace(band, skin.ends[1], 44)])
    v = skin(t[:, None], q[None])
    flat = np.stack([np.broadcast_to(v[:, :1, 0], v.shape[:2]), q[None] * skin.deep(t)[:, None]], -1)
    f = _grid_faces(n, len(q))
    m = q[(f % len(q))].mean(1)
    return _plated(name, v, f if not flip else f[:, ::-1], flat, looks, ((m > -under) & (m < band)).astype(int))


def _porthole(name, skin, a, b, glass, ring, wide=0.026, high=0.010, square=0.8, k=1):
    """A window that follows a round skin: a raised ring with a groove, and the glass in it. skin(u, v, off) gives the place."""
    t = np.arange(56) * 2 * np.pi / 56
    form = lambda grow: (np.sign(np.cos(t)) * np.abs(np.cos(t)) ** square * (a + grow), np.sign(np.sin(t)) * np.abs(np.sin(t)) ** square * (b + grow))
    rows = [(wide, -0.004), (wide * 0.94, high * 0.7), (wide * 0.80, high), (wide * 0.52, high), (wide * 0.44, high * 0.55), (wide * 0.36, high * 0.9), (wide * 0.10, high * 0.8), (0.0, high * 0.2)]
    q = np.concatenate([skin(*form(grow), off) for grow, off in rows])
    f = _grid_faces(len(rows), 56, True)
    out = [_plated(name + " ring", q, f if k > 0 else f[:, ::-1], np.zeros((len(q), 2)), [ring])]
    u, w = form(0.002)
    q = np.concatenate([skin(np.zeros(1), np.zeros(1), high * 0.45)] + [skin(u * m, w * m, high * (0.45 - 0.2 * m)) for m in (0.25, 0.5, 0.75, 1.0)])
    f = [[0, 1 + (i + 1) % 56, 1 + i] for i in range(56)] + [[1 + 56 * r + i, 1 + 56 * r + (i + 1) % 56, 57 + 56 * r + (i + 1) % 56, 57 + 56 * r + i] for r in range(3) for i in range(56)]
    out.append(_plated(name + " glass", q, f if k > 0 else [g[::-1] for g in f], np.zeros((len(q), 2)), [glass]))
    return out


def jet(location=(0, 0, 0), turn=0, color="#eceded", stripe="#13213f", second="#8b8c8d"):
    """A private jet in flight, 20 metres long, looking towards -y. Its origin is the middle of its cabin, where the wings start.
    What it gives knows where one can sit on its left wing, with the legs over the front edge: thing["seat"], in the measure of the thing."""
    root = bpy.data.objects.new("Jet", None)
    scene.collection.objects.link(root)
    made = []
    smooth = lambda q, k: np.convolve(np.pad(q, k, "edge"), np.ones(2 * k + 1) / (2 * k + 1), "valid")
    # the hull: rings along its length
    ys = np.concatenate([np.linspace(-8.0, -4.6, 44)[:-1], np.linspace(-4.6, 4.4, 60)[:-1], np.linspace(4.4, 12.2, 60)])
    r = smooth(np.interp(ys, [-8.0, -7.9, -7.6, -7.0, -6.1, -4.8, 4.4, 6.6, 9.4, 11.4, 12.2], [0.02, 0.17, 0.36, 0.62, 0.88, 1.05, 1.05, 0.90, 0.54, 0.24, 0.10]), 3)
    zc = smooth(np.interp(ys, [-8.0, -6.1, -4.5, 4.4, 12.2], [-0.40, -0.12, 0, 0, 0.78]), 5)
    n = 160
    a = np.arange(n) * 2 * np.pi / n
    v = np.stack([np.sin(a)[None] * r[:, None], np.broadcast_to(ys[:, None], (len(ys), n)), np.cos(a)[None] * r[:, None] + zc[:, None]], -1)
    side = np.where(a > np.pi, 2 * np.pi - a, a)
    flat = np.stack([np.broadcast_to(ys[:, None], (len(ys), n)), np.broadcast_to(side[None] * 1.05, (len(ys), n))], -1)
    skin = _painted_metal("hull", color, rough=0.30, coat=0.12, spec=0.30, across=[-4.4, -2.0, 0.79, 3.55, 5.2], along=[0.62, 2.2], bands=[(1.672, 1.702, second), (1.724, 1.814, stripe), (1.836, 1.878, second)])
    made.append(_plated("Hull", v, _grid_faces(len(ys), n, True), flat, [skin]))
    # windows
    glass, ring = material("#05080c", roughness=0.02), material("#c3c6c8", metallic=1.0, roughness=0.16)
    glass.node_tree.nodes["Principled BSDF"].inputs["Specular IOR Level"].default_value = 1.0
    glass.node_tree.nodes["Principled BSDF"].inputs["Coat Weight"].default_value = 1.0
    ang = math.acos(0.36 / 1.05)
    for k in (1, -1):
        for w in range(8):
            y0 = -3.35 + w * 0.92
            on = lambda u, q, off, y0=y0, k=k: np.stack(np.broadcast_arrays(k * np.sin(ang + np.asarray(q) / 1.05) * (1.05 + off), y0 + np.asarray(u), np.cos(ang + np.asarray(q) / 1.05) * (1.05 + off)), -1)
            made += _porthole("Window", on, 0.130, 0.172, glass, ring, k=k)
    # the belly, where the wings go through
    y = np.linspace(-1, 1, 60)
    g = (1 - np.abs(y) ** 2.6).clip(1e-6) ** (1 / 2.6)
    t = np.arange(96) * 2 * np.pi / 96
    c, d = (np.sign(f(t)) * np.abs(f(t)) ** (2 / 2.6) for f in (np.cos, np.sin))
    v = np.stack([1.16 * g[:, None] * c[None], np.broadcast_to(0.95 + 3.5 * y[:, None], (60, 96)), -0.55 + 0.64 * g[:, None] * d[None]], -1)
    made.append(_plated("Belly", v, _grid_faces(60, 96, True)[:, ::-1], np.stack([v[..., 1], v[..., 2]], -1), [_painted_metal("belly", color, across=[-1.3, -0.42, 2.5], along=[-0.98])]))
    # wings
    top = _painted_metal("wing", color, across=[1.42, 2.30, 3.2, 4.1, 5.0, 5.9], along=[0.32, 0.86, 1.62], soil=0.8)
    bare = _painted_metal("edge", "#dfe1e3", rough=0.19, metal=0.94, coat=0.0, across=[1.52, 2.62, 4.1, 5.6], rivets=True)
    wing = [_wing_skin((k * 0.62, -0.62, -0.66, 2.55, 1.5), (k * 6.9, 2.75, -0.30, 1.10, 0.0), 0.115) for k in (1, -1)]
    made += [_wing("Wing", wing[0], [top, bare]), _wing("Wing", wing[1], [top, bare], flip=True)]
    # the tail: a fin, and a plane on top of it
    fin = _wing("Fin", _wing_skin((0.0, 7.0, 0, 3.2, 0), (2.35, 9.7, 0, 1.75, 0), 0.10, 0), [top, bare], band=0.04, under=0.04, n=24)
    fin.rotation_euler.y, fin.location.z = math.radians(-90), 0.62
    made.append(fin)
    for k in (1, -1):
        made.append(_wing("Tailplane", _wing_skin((0.0, 9.7, 2.92, 1.55, 0), (k * 2.6, 10.6, 2.92, 0.85, 0), 0.10, 0), [top, bare], band=0.05, under=0.05, n=16, flip=k < 0))
    for y0, x0 in ((2.5, 0.0), (5.0, 0.0)):  # aerials
        o = _wing("Aerial", _wing_skin((0.0, y0, 0, 0.26, 0), (0.24, y0 + 0.16, 0, 0.13, 0), 0.09, 0), [top, top], n=6)
        o.rotation_euler.y, o.location.z = math.radians(-90), 1.0
        made.append(o)
    # engines on short pylons
    chrome, dark, blade, white = material("#e3e5e7", metallic=1.0, roughness=0.07), material("#0e0f11", roughness=0.5), material("#a3a6aa", metallic=0.45, roughness=0.36), _painted_metal("nacelle", "#dfe1e2", rough=0.18, metal=0.55, across=(), along=(), rivets=False)
    turn_ = lambda line, look, name_, n=112: made.append(_revolved(name_, line, look, n))
    for k in (1, -1):
        eng = bpy.data.objects.new("Engine", None)
        scene.collection.objects.link(eng)
        eng.location, eng.parent = (k * 1.86, 3.45, 0.42), root
        first = len(made)
        R = 0.41
        turn_([(R * 0.80, 0.16), (R * 0.795, 0.09), (R * 0.81, 0.035), (R * 0.85, 0.004), (R * 0.895, 0.0), (R * 0.94, 0.012), (R * 0.985, 0.06), (R * 1.01, 0.13)], chrome, "Lip")
        turn_([(R * 1.01, 0.13), (R * 1.012, 0.134), (R * 1.03, 0.30), (R * 1.04, 0.6), (R * 1.0, 1.05), (R * 0.88, 1.5), (R * 0.74, 1.86), (R * 0.70, 1.86), (R * 0.70, 1.6)], white, "Nacelle")
        turn_([(R * 0.80, 0.16), (R * 0.79, 0.22), (R * 0.80, 0.42)], material("#8d9195", roughness=0.35, metallic=0.5), "Duct")
        turn_([(R * 0.80, 0.27), (0.001, 0.27)], dark, "Back")
        turn_([(0.0, -0.02), (R * 0.05, -0.012), (R * 0.12, 0.018), (R * 0.20, 0.08), (R * 0.245, 0.15), (R * 0.25, 0.24)], material("#33363a", metallic=0.6, roughness=0.30), "Spinner", 48)
        made.append(_fan(R * 0.24, R * 0.785, 24, blade))
        turn_([(R * 0.56, 1.62), (R * 0.52, 1.95), (R * 0.42, 2.15), (R * 0.40, 2.15), (R * 0.46, 1.7)], material("#7d7468", metallic=1.0, roughness=0.35), "Pipe")
        for o in made[first:]:
            o.parent = eng
        made.append(_wing("Pylon", _wing_skin((0.0, 3.95, 0.40, 1.35, 0), (k * 1.60, 3.80, 0.40, 1.55, 0), 0.13, 0), [white, white], n=8, flip=k < 0))
    # a landing light in each front edge
    lamp = material("#0b0d10", roughness=0.03)
    lamp.node_tree.nodes["Principled BSDF"].inputs["Coat Weight"].default_value = 1.0
    long = 6.9 - 0.62
    for k, w in zip((1, -1), wing):
        on = lambda u, q, off, w=w: w((1.30 - 0.62 + np.asarray(u)) / long, -0.012 + np.asarray(q) / w.deep(0.1), off)
        made += _porthole("Landing light", on, 0.066, 0.048, lamp, bare if False else ring, wide=0.020, high=0.005, square=1.0, k=k)
        made += _porthole("Bulb", lambda u, q, off, on=on: on(np.asarray(u) + 0.004, q, np.asarray(off) + 0.0016), 0.026, 0.021, material("#b9bdc0", metallic=1.0, roughness=0.10), ring, wide=0.004, high=0.001, square=1.0, k=k)
    for o in made:
        if o.parent is None:
            o.parent = root
    root.location, root.rotation_euler.z = location, math.radians(turn)
    root["seat"] = tuple(float(q) for q in wing[0]((1.56 - 0.62) / long, 0.075))
    return root


def _revolved(name, line, look, n=96):
    """A round thing that lies along y, turned from its outline: (how far from the middle, how far back)."""
    a = np.arange(n) * 2 * np.pi / n
    v = np.array([[(r * math.cos(t), y, r * math.sin(t)) for t in a] for r, y in line])
    flat = np.array([[(y, t * 0.4) for t in a] for r, y in line])
    return _plated(name, v, _grid_faces(len(line), n, True)[:, ::-1], flat, [look])


def _fan(low, high, count, look):
    """The first row of blades: wide, bent, twisted from root to tip."""
    v, f = [], []
    t = np.linspace(0, 1, 9)
    c = np.linspace(-1, 1, 7)
    for i in range(count):
        q = i * 2 * math.pi / count
        for back in (0.0, 0.006):
            r = low + (high - low) * t[:, None]
            tilt = np.radians(28 + 34 * t[:, None])
            wide = (0.034 + 0.022 * t[:, None]) * c[None] * (1 - 0.10 * (t[:, None] > 0.95))
            bow = 0.10 * t[:, None] ** 2 - 0.05 * t[:, None]
            x = wide * np.sin(tilt) + bow * 0.5
            y = 0.15 + wide * np.cos(tilt) + back + 0.012 * (1 - c[None] ** 2)
            r = r + 0 * x
            p = np.stack([r * math.cos(q) - x * math.sin(q), y, r * math.sin(q) + x * math.cos(q)], -1)
            k = len(v) * 63
            v.append(p.reshape(-1, 3))
            g = _grid_faces(9, 7) + k
            f.append(g if back else g[:, ::-1])
    v = np.concatenate(v)
    return _plated("Fan", v, np.concatenate(f), np.zeros((len(v), 2)), [look])
