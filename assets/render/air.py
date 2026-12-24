# The world from high up: an open sky, a wide sea, islands with forests and beaches, snowy mountains, clouds, and a private jet.
# Everything is made from numbers: the land is folded noise, the clouds are small volumes that are lit once and then
# stand far away as pictures of themselves, which costs the renderer nothing. Sizes are metres, z is up.
# Runs after places.py and people.py, in the same space.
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
    """What is far away fades into the air in front of it: first into blue, which air scatters most, in the end into the colour the sky has at the horizon."""
    color, reach, bend = _remember.get("air", ((0.42, 0.64, 0.88), 24000.0, 2.2))
    t = m.node_tree
    g = _Nodes(t)
    end = next(n for n in t.nodes if n.type == "OUTPUT_MATERIAL")
    old = end.inputs["Surface"].links[0].from_socket
    d = g.out(g.node("CameraData"), "View Distance") * (1.0 / (far or reach))
    red, green, blue = (1 - g.math("EXPONENT", 0 - g.math("POWER", d * k, bend)) for k in (0.88, 1.0, 1.24))
    mix = g.node("MixShader", {"Fac": blue})
    t.links.new(old, mix.inputs[1])
    whole = blue + 1e-5
    e = g.node("Emission", {"Strength": 1.0})
    g.put(e.inputs["Color"], g.join(red / whole * color[0], green / whole * color[1], blue / whole * color[2]))
    t.links.new(e.outputs[0], mix.inputs[2])
    t.links.new(mix.outputs[0], end.inputs["Surface"])
    m.cycles.emission_sampling = "NONE"
    return m


# the sky from the horizon up: (degrees up, colour), as it is near the ground and as it is high up in thin air
_SKY_LOW = ((0, (0.70, 0.86, 1.00)), (3, (0.52, 0.72, 0.95)), (10, (0.32, 0.53, 0.84)), (25, (0.17, 0.35, 0.68)), (50, (0.10, 0.24, 0.55)), (90, (0.07, 0.18, 0.46)))
_SKY_HIGH = ((0, (0.41, 0.77, 1.04)), (1, (0.21, 0.52, 0.86)), (2.2, (0.145, 0.40, 0.72)), (3.8, (0.107, 0.277, 0.552)), (7, (0.077, 0.163, 0.355)), (10, (0.061, 0.107, 0.247)),
             (16, (0.033, 0.062, 0.146)), (22, (0.020, 0.042, 0.094)), (30, (0.013, 0.030, 0.076)), (90, (0.008, 0.018, 0.053)))


def open_sky(sun=(62, 46), deep=1.0, sunlight=9.5, strength=1.0, warm="#fff1df", clear=1.0, fill=1.0, turn=0.0):
    """The sky as the air makes it, with its sun. sun: to the side (0 is behind the camera, more is to the right) and up, in degrees.
    deep: 0 is the pale blue one sees from the ground, 1 the dark blue high up. clear: how far one can see (1 is a fine day, 0.4 is hazy).
    fill: how much of the sky's own light gets into the shadows (1 as it is, 0.5 for the hard light of a photo taken against it).
    turn: how much darker and bluer it gets on the side away from the sun (1 as through a filter before the lens).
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
    if turn:
        side = Vector((to[0], to[1], 0)).normalized()
        away = g.math("MAXIMUM", 0.16 - g.vector("DOT_PRODUCT", way, tuple(side)) * 0.5, 0.0) * turn
        c = g.vector("MULTIPLY", c, g.join(*[g.math("EXPONENT", away * -k) for k in (2.0, 1.5, 1.08)]))
    c = g.blend(c, (*(tone(0) * 0.35), 1), g.step(z, 0.0, -0.10))
    shines = g.out(g.node("LightPath"), "Is Glossy Ray") * deep
    c = g.vector("ADD", c, g.shade((0.022, 0.034, 0.058), shines * g.step(z, -0.05, 0.25)))
    if fill != 1:
        ray = g.node("LightPath")
        c = g.shade(c, fill + (1 - fill) * g.math("MAXIMUM", g.out(ray, "Is Camera Ray"), g.out(ray, "Is Glossy Ray")))
    _around(g, tree, c, strength, None)
    _remember["air"] = (tuple(tone(0) * np.array([1.0, 0.84, 0.86])), 24000.0 * clear, 2.2)
    _remember["sunlight"] = (sun, sunlight)
    _remember["sky"] = (tuple(tone(20) + np.array([0.022, 0.034, 0.058]) * deep), fill)  # what lies half up, for water that mirrors it
    s = bpy.data.lights.new("Sun", "SUN")
    s.energy, s.angle, s.color = sunlight, math.radians(0.6), rgb(warm)[:3]
    o = bpy.data.objects.new("Sun", s)
    scene.collection.objects.link(o)
    o.rotation_euler = (-to).to_track_quat("-Z", "Y").to_euler()
    return o


def sea(level=0.0, size=160000.0, color="#061826", deep="#05152b", wind=0.5, far=None, seed=1, glitter=None, shine=(0.45, 0.05), slicks=(), tones=None):
    """Open water to the horizon: swell, chop and ripples, streaks where the wind runs, white tops when it blows. From high up it is smooth and deep blue,
    lighter where one looks along it, and glitters only where it throws the sun at the camera.
    glitter: (side, up, strength) of the light that dances on it, when that is not to be the sun of the scene; a fourth number says how rough the water is that carries it (0.08 to 0.2).
    shine: how much of the sky it mirrors, near and far off. slicks: (x, y, x, y, width) smooth tracks that do not glitter, as currents and ships leave them; a sixth number says how much is missing (0.7), below 0 it is a rough patch that glitters more.
    tones: (how far off, colour) pairs: what the water looks like from there, with the air in front of it, when a photo tells; without it that is worked out."""
    n = 48
    r = np.r_[0, np.geomspace(30, size / 2, 40)]
    a = np.arange(n) * 2 * np.pi / n
    v = np.stack([np.outer(r, np.cos(a)), np.outer(r, np.sin(a)), np.full((len(r), n), float(level))], -1).reshape(-1, 3)
    i = np.arange(len(r) * n).reshape(len(r), n)
    j = np.roll(i, -1, 1)
    o = _mesh("Sea", v.tolist(), np.stack([i[:-1], i[1:], j[1:], j[:-1]], -1).reshape(-1, 4).tolist())
    m = material(deep, roughness=0.16)
    t = m.node_tree
    g = _Nodes(t)
    b = next(q for q in t.nodes if q.type == "BSDF_PRINCIPLED")
    place = g.out(g.node("NewGeometry"), "Position")
    at = g.vector("ADD", place, (seed * 311.0, seed * 97.0, 0))
    x, y, _ = g.xyz(at)
    dist = g.out(g.node("CameraData"), "View Distance")
    near = g.math("DIVIDE", 1.0, 1 + dist * 0.00012) * g.step(dist, 1500.0, 300.0)
    run = g.join(x * 0.90 + y * 0.44, (y * 0.90 - x * 0.44) * 0.38, 0.0)  # waves lie across the wind
    swell, chop, small = g.noise(run, 1 / 70, 3, 0.55, 0.3), g.noise(run, 1 / 19, 4, 0.62, 0.4), g.noise(at, 1 / 3.5, 3, 0.6)
    high = swell * 5.5 + chop * 5.0 + small * 0.5
    g.put(b.inputs["Normal"], g.out(g.node("Bump", {"Strength": near * (0.6 + 1.4 * wind), "Distance": 1.0, "Height": high}), "Normal"))
    wide, lane = g.noise(at, 1 / 1400, 4, 0.55, 0.5), g.noise(g.join(x * 0.9 + y * 0.4, (y * 0.9 - x * 0.4) * 0.10, 3.0), 1 / 170, 4, 0.62)
    body = g.blend(rgb(deep), rgb(color), g.step(wide, 0.35, 0.65) * 0.6)
    c = g.shade(body, g.line(wide, 0.3, 0.7, 0.80, 1.22) * g.line(lane, 0.3, 0.7, 0.86, 1.16) * g.line(chop, 0.3, 0.7, 0.80, 1.20))
    fleck = g.noise(run, 1 / 7, 5, 0.72)
    white = g.step(fleck, 0.735 - 0.06 * wind, 0.79 - 0.06 * wind) * g.step(lane, 0.40, 0.62) * min(1.0, wind * 1.4)
    g.put(b.inputs["Base Color"], g.blend(c, rgb("#dfe9ee"), white * 0.45))
    g.put(b.inputs["Roughness"], g.math("MINIMUM", 0.15 + dist * 0.000022, 0.36) + white * 0.4)
    b.inputs["IOR"].default_value = 1.333
    much = g.step(dist, 2500.0, 11000.0, *shine)  # far off the backs of the waves hide most of what shines
    g.put(b.inputs["Specular IOR Level"], much)
    # from far off no wave can be told from the next: what they do together is worked out, not drawn
    sun, power = _remember.get("sunlight", ((62, 46), 9.5))
    sky, fill = _remember.get("sky", ((0.045, 0.085, 0.17), 1.0))
    ray = g.node("LightPath")
    day = power * max(0.03, math.sin(math.radians(sun[1]))) / math.pi
    back = g.out(g.node("NewGeometry"), "Incoming")
    mirror = 0.02 + 0.98 * (1 - g.math("ABSOLUTE", g.xyz(back)[2])) ** 5
    tone = g.vector("ADD", g.shade(body, day * g.line(wide, 0.3, 0.7, 0.95, 1.05)), g.shade(sky, g.math("MINIMUM", mirror, 0.45) * much * 2.0))
    if tones:
        near_, far_ = tones[0][0], tones[-1][0]
        ramp = g.node("ValToRGB", {"Fac": g.math("LOGARITHM", dist / near_, math.e) / math.log(far_ / near_)})
        e = ramp.color_ramp.elements
        e[0].position, e[0].color, e[1].position, e[1].color = 0.0, (*tones[0][1], 1), 1.0, (*tones[-1][1], 1)
        for d, c in tones[1:-1]:
            q = e.new(math.log(d / near_) / math.log(far_ / near_))
            q.color = (*c, 1)
        tone = g.shade(g.out(ramp, "Color"), g.line(wide, 0.3, 0.7, 0.97, 1.03))
    side, up, strong, rough = (*(glitter or (*sun, power * 10.0)), 0.07 + 0.08 * wind)[:4]
    half = g.xyz(g.vector("NORMALIZE", g.vector("ADD", back, tuple(_toward(side, up)))))[2]
    lean = (1 - half * half) / g.math("MAXIMUM", half * half, 1e-4)  # how steep the waves must stand to throw the sun at us
    lies, soft = g.math("EXPONENT", lean * (-0.5 / rough ** 2)) * (strong / 64.0), g.math("EXPONENT", lean * -14.0) * (strong / 1660.0)
    calm, rough_ = 1.0, 1.0
    for x0, y0, x1, y1, w, *less in slicks:
        px, py, _ = g.xyz(place)
        dx, dy = x1 - x0, y1 - y0
        s = g.math("MINIMUM", g.math("MAXIMUM", ((px - x0) * dx + (py - y0) * dy) / (dx * dx + dy * dy), 0.0), 1.0)
        ox, oy = px - x0 - s * dx, py - y0 - s * dy
        off = g.math("SQRT", ox * ox + oy * oy) + (g.noise(at, 1 / 60, 3, 0.6) - 0.5) * (w * 1.6)
        less = less[0] if less else 0.70
        if less > 0:
            calm = g.math("MINIMUM", 1 - g.step(off, w * 0.85, w * 0.15) * less, calm)
        else:
            rough_ = rough_ * (1 - g.step(off, w * 0.85, w * 0.15) * less)
    if slicks:
        lies, soft = lies * (calm * rough_), soft * (calm * rough_)
    crest = g.join(x * 0.79 - y * 0.62, (y * 0.79 + x * 0.62) * 0.20, seed * 2.0)  # short crests: no light between them, never too much on them
    dance = g.math("EXPONENT", (g.noise(crest, 1 / 4.4, 3, 0.70, 0.3) - 0.5) * g.math("MINIMUM", (2950.0 / dist) ** 0.8, 1.2) * 38.0)
    dance = dance / (0.92 + dance * 0.40)
    drawn = g.noise(g.join((x + y * 0.12) * 0.24, y - x * 0.12, seed * 4.0), 1 / 110, 3, 0.62, 0.4)  # far off one crest is less than a grain of the picture: what stays are the long streaks the wind draws
    dance = g.between(dance, g.line(drawn, 0.3, 0.7, 0.45, 1.45), g.step(dist, 3300.0, 5400.0))
    swells = g.noise(g.join(x * 0.81 + y * 0.59, (y * 0.81 - x * 0.59) * 0.30, seed * 3.0), 1 / 75, 1.5, 0.5)  # and the long swell that carries them
    lit = lies * dance + soft * g.between(1.0, dance, g.step(soft, 0.007, 0.022))
    lit = lit * g.line(swells, 0.3, 0.7, 0.80, 1.20)
    lit = lit / (1 + lit * 0.06)
    tone = g.vector("ADD", tone, g.shade((0.92, 1.01, 1.04), lit * g.out(ray, "Is Camera Ray")))
    if fill != 1:
        tone = g.shade(tone, fill + (1 - fill) * g.math("MAXIMUM", g.out(ray, "Is Camera Ray"), g.out(ray, "Is Glossy Ray")))
    whole = g.node("MixShader", {"Fac": g.math("MAXIMUM", g.step(dist, 500.0, 1500.0), 1 - g.out(ray, "Is Camera Ray"))})
    end = next(q for q in t.nodes if q.type == "OUTPUT_MATERIAL")
    t.links.new(b.outputs[0], whole.inputs[1])
    t.links.new(g.node("Emission", {"Color": tone, "Strength": 1.0}).outputs[0], whole.inputs[2])
    t.links.new(whole.outputs[0], end.inputs["Surface"])
    m.cycles.emission_sampling = "NONE"
    o.data.materials.clear()
    o.data.materials.append(m if tones else _far_air(m, far))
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


def _forest(rock="#5d5a52", green="#0f1d0d", light="#2c3f1c", sand="#cdbb92", snow=None, far=None, top=300.0, seed=1, sandy=1.0):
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
        beach = g.step(z + (middle - 0.5) * 5.0, 6.0, 2.5) * g.step(flat, 0.80, 0.93)
        if sandy < 1:  # sand gathers in few places, the rest of the shore is rock and trees
            beach = beach * g.step(g.noise(p, 1 / 330, 2, 0.5), 0.90 - 0.68 * sandy, 0.98 - 0.68 * sandy)
        c = g.blend(c, rgb(sand), beach)
    g.put(b.inputs["Base Color"], c)
    high = g.step(crowns, 0.8, 0.0) * 6.0 + small * 3.0 + middle * 6.0
    g.put(b.inputs["Normal"], g.out(g.node("Bump", {"Strength": 0.75, "Distance": 1.0, "Height": high}), "Normal"))
    b.inputs["Specular IOR Level"].default_value = 0.15
    return _far_air(m, far)


def _shallows(far, surf=0.3, green=1.0, given=False):
    """Water over sand: it turns green and light towards the beach, with a white line where the waves break (surf: how much of it)."""
    m = material("#1f8f97", roughness=0.18)
    t = m.node_tree
    g = _Nodes(t)
    b = next(q for q in t.nodes if q.type == "BSDF_PRINCIPLED")
    deep = g.out(g.node("Attribute", attribute_type="GEOMETRY", attribute_name="deep"), "Fac")
    at = g.out(g.node("TexCoord"), "Object")
    middle = g.noise(at, 1 / 45, 4, 0.6)
    d = deep + (middle - 0.5) * 14.0
    c = g.blend(rgb("#7fc6b4"), rgb("#12667f"), g.step(d, 2.0, 24.0))
    open_ = g.step(g.noise(at, 1 / 260, 3, 0.55), 0.40, 0.62)  # some shores lie open to the waves, some are sheltered
    foam = g.step(d - open_ * (surf * 16.0), 3.2, 1.0) * g.step(g.noise(at, 1 / 8, 5, 0.72) + open_ * surf * 0.12, 0.36, 0.56) * min(1.0, surf * 8)
    if given:  # its waves were put by hand: torn lines of foam, and water full of air behind them
        open_ = g.out(g.node("Attribute", attribute_type="GEOMETRY", attribute_name="open"), "Fac")
        reach = open_ * g.line(g.noise(at, 1 / 85, 3, 0.62), 0.36, 0.64, 0.0, surf * 24.0)
        whole = g.math("MINIMUM", open_, 1.5)
        torn = g.noise(at, 1 / 30, 4, 0.68) + whole * 0.12
        foam = g.step(d - reach, 6.0, 0.0) * g.step(torn, 0.50, 0.74)
        foam = g.math("MAXIMUM", foam, g.step(d - reach * 2.0, 26.0, 0.0) * whole * g.step(torn, 0.3, 0.7, 0.06, 0.34))
    c = g.blend(c, rgb("#f1f6f6"), foam)
    g.put(b.inputs["Base Color"], c)
    if given:  # from far off it is lit like the open sea round it, no shadow falls on it
        sun, power = _remember.get("sunlight", ((62, 46), 9.5))
        end = next(q for q in t.nodes if q.type == "OUTPUT_MATERIAL")
        away = g.node("MixShader", {"Fac": g.step(g.out(g.node("CameraData"), "View Distance"), 500.0, 1500.0)})
        t.links.new(b.outputs[0], away.inputs[1])
        t.links.new(g.node("Emission", {"Color": c, "Strength": power * max(0.03, math.sin(math.radians(sun[1]))) / math.pi}).outputs[0], away.inputs[2])
        t.links.new(away.outputs[0], end.inputs["Surface"])
    _far_air(m, far)
    end = next(q for q in t.nodes if q.type == "OUTPUT_MATERIAL")
    clear = g.node("MixShader", {"Fac": g.math("MAXIMUM", g.step(d, 46.0, 3.0) * (0.92 * green), foam)})
    seen = end.inputs["Surface"].links[0].from_socket
    t.links.new(g.node("BsdfTransparent").outputs[0], clear.inputs[1])
    t.links.new(seen, clear.inputs[2])
    t.links.new(clear.outputs[0], end.inputs["Surface"])
    return m


def island(location=(0, 4000, 0), long=1800.0, wide=900.0, high=170.0, turn=0.0, seed=1, points=260, kind="green", far=None, coves=1.0, shore=None, surf=0.3, green=1.0, sandy=1.0, breaks=None, peaks=1.0, leaves=("#0f1d0d", "#2c3f1c"), ribs=0.0, hills=None):
    """An island: coves and headlands, a ridge, forest, small beaches, green water round it. kind: 'green' or 'atoll' (a ring of sand around a lagoon).
    shore: its own outline as points (metres east and north of location), from a map or a photo, in place of long and wide. surf: how much the waves break
    on it, green: how clear the shallow water is, sandy: how much of its shore is beach. breaks: (x, y, how wide, how much) the places where waves break, in the measure of shore; without it they are strewn.
    peaks: 1 for steep hills, towards 0 for a long low back. leaves: the forest in shade and in light, and a third colour for its bare rock. ribs: how deep the small gullies run that rain has cut into its slopes.
    hills: (x, y, how wide, how high) where its hills stand, in the measure of shore; without it they are strewn."""
    rng = np.random.default_rng(seed + 40)
    if shore is not None:
        shore = np.asarray(shore, float)
        mid = (shore.min(0) + shore.max(0)) / 2
        breaks = [(a - mid[0], b - mid[1], w, *more) for a, b, w, *more in breaks] if breaks else None
        hills = [(a - mid[0], b - mid[1], w, h) for a, b, w, h in hills] if hills else None
        shore = shore - mid
        location = (location[0] + mid[0], location[1] + mid[1], location[2])
        long, wide = np.ptp(shore, axis=0)
        long, wide = max(long, wide * 0.6), max(wide, long * 0.35)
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
        if shore is not None:  # how far from the outline, inside more than 0
            a, d = shore, np.roll(shore, -1, 0) - shore
            q = np.stack([x, y], -1).reshape(-1, 1, 2)
            t = (((q - a) * d).sum(-1) / np.maximum((d * d).sum(-1), 1e-9)).clip(0, 1)
            off = np.linalg.norm(q - a - d * t[..., None], axis=-1).min(1)
            up = (a[:, 1] > q[..., 1]) != (np.roll(a[:, 1], -1) > q[..., 1])
            cross = a[:, 0] + (q[..., 1] - a[:, 1]) * d[:, 0] / np.where(np.abs(d[:, 1]) < 1e-9, 1e-9, d[:, 1])
            in_ = (up & (q[..., 0] < cross)).sum(1) % 2 == 1
            m = (np.where(in_, off, -off) / (0.30 * min(long, wide))).reshape(x.shape) + (coast - 0.5) * 0.16 * coves + (fine - 0.5) * 0.05
        land = np.where(m > 0, (m.clip(0, 1) ** 0.85) * ((0.30 + 0.95 * folds ** 1.5) * peaks + (0.62 + 0.40 * folds) * (1 - peaks)) * high * 1.5 + 1.5 * _ease(m, 0, 0.05) + (fine - 0.5) * 7.0 * _ease(m, 0.03, 0.2), m * 170.0)
        if hills:
            near = np.stack([np.exp(-((x - p) ** 2 + (y - q) ** 2) / (w * w)) for p, q, w, _ in hills])
            whole = near.sum(0)
            tall = np.tensordot([h for *_, h in hills], near, 1) / np.maximum(whole, 1e-9) * whole.clip(0, 1)
            land = np.where(m > 0, _ease(m, 0, 0.22) * tall * (0.80 + 0.40 * folds) + (2.0 + (fine - 0.5) * 7.0) * _ease(m, 0.0, 0.1), land)
        if ribs:
            land = np.where(m > 0, land * (1 - ribs * 0.6 * (1 - _folded(x.shape, [c * 5.0 for c in cells], rng, 4, 0.55, "ridge"))), land)
        under = m * 90.0
    o = _land(land, step, location, turn, _forest(*leaves[2:], green=leaves[0], light=leaves[1], far=far, top=high, seed=seed, sandy=sandy), "Island")
    deep = np.where(land > 0, 0, -np.minimum(land, 0) * 0.9 if kind != "atoll" else (3.0 + (land < -1) * (r > 0.95) * (r - 0.95) * 160))
    rim = np.minimum(np.minimum(x - x.min(), x.max() - x), np.minimum(y - y.min(), y.max() - y)) / (long * 0.12)
    deep = np.maximum(deep, 60.0 * (1 - rim.clip(0, 1)))
    w = _land(np.full(land.shape, 0.4), step, location, turn, _shallows(far, surf, green, bool(breaks)), "Shallows", 55.0 - deep)
    a = w.data.attributes.new("deep", "FLOAT", "POINT")
    a.data.foreach_set("value", deep.astype(np.float32).ravel())
    if breaks:
        a = w.data.attributes.new("open", "FLOAT", "POINT")
        a.data.foreach_set("value", sum(np.exp(-((x - p) ** 2 + (y - q) ** 2) / (r * r)) * (more[0] if more else 1.0) for p, q, r, *more in breaks).clip(0, 4).astype(np.float32).ravel())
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


def _cumulus(seed=1, shape=(330, 110, 160), sun=(0.5, -0.5, 0.7), flat=1.0, ragged=1.0, soft=0.0, shade=1.0, fine=0.0, melt=0.0):
    """One heap of cloud: a small volume, lit by the sun and the sky, and the picture it gives from the side. Rows from below, red green blue and how dense. fine: 1 breaks the round heaps up into many small flat ones, pointed on top, thin below, white where the sun is and grey away from it. melt: how far its outline dissolves, in parts of its width (0.05: as through much hazy air); the crumbs at its sides go."""
    rng = np.random.default_rng(seed + 11)
    nx, ny, nz = shape
    one = 2.0 / nx
    x, y, z = (np.arange(nx, dtype=np.float32) * one - 1)[:, None, None], (np.arange(ny, dtype=np.float32) - ny / 2)[None, :, None] * one, (np.arange(nz, dtype=np.float32) * one)[None, None, :]
    f = np.full(shape, -1.0, np.float32)
    tall = nz * one
    for i in range(26 + int(34 * fine)):  # heaps on heaps, the highest near the middle
        u = rng.normal(0, 0.34 + 0.12 * fine)
        up = max(0.0, 1 - (u / 0.85) ** 2) ** (1 + 1.6 * fine)
        r = rng.uniform(0.10, 0.24) * (0.45 + 0.75 * up) * (1 - fine * (0.55 - 0.25 * up))
        c = (float(np.clip(u, -0.85 + r, 0.85 - r)), rng.normal(0, 0.10), 0.10 + rng.uniform(0, 1) ** 1.2 * max(0.0, tall * 0.80 - r) * up * (0.75 if i > 3 else 0.35))
        firm = min(1.0, r / 0.15)
        w = tuple(slice(max(0, int((q - r * (1 + 1 / firm)) / one)), max(0, int((q + r * (1 + 1 / firm)) / one) + 2)) for q in (c[0] + 1, c[1] + ny * one / 2, c[2]))  # only where it reaches
        d = 1 - np.sqrt((x[w[0]] - c[0]) ** 2 + (y[:, w[1]] - c[1]) ** 2 + ((z[:, :, w[2]] - c[2]) * (1.05 + 0.75 * fine)) ** 2) / r
        f[w] = np.maximum(f[w], d * firm)
    size = (nx * one, ny * one, nz * one)
    puffs = _folded(shape, [s * (5.0 + 3.0 * fine) for s in size], rng, 5, 0.56 + 0.06 * fine, "puff")
    wisps = _folded(shape, [s * 3.0 for s in size], rng, 4, 0.6)
    f = f + (puffs - 0.42) * (0.95 + 0.75 * fine) * ragged * (1 - 0.40 * soft) + (wisps - 0.5) * (0.35 + 0.55 * soft + 0.5 * fine)
    floor = 0.10 + 0.05 * (wisps[:, :, :1] - 0.5)
    dense = _ease(f, -0.12 * soft, 0.30 + 0.35 * soft) * _ease(z, floor - (0.05 + 0.10 * soft) * flat, floor + 0.05 + 0.10 * soft + 0.30 * fine)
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
    k = 0.085 * (1 - 0.35 * soft) * (1 + 4 * fine)
    direct = 0.66 * np.exp(-k * 1.25 * thick) + 0.24 * np.exp(-k * 0.32 * thick) + 0.10 * np.exp(-k * 0.08 * thick)
    direct *= 1 - 0.55 * np.exp(-dense * 2.2 - (1 - np.exp(-k * thick)) * 3) * 0.6
    sky = 0.35 + 0.65 * np.exp(-0.035 * over)
    tau = np.cumsum(dense * 0.16, 1)
    through = np.exp(-np.concatenate([np.zeros((nx, 1, nz), np.float32), tau[:, :-1]], 1))
    w = through * (1 - np.exp(-dense * 0.16))
    full = w.sum(1)
    rgb_ = [((direct * a + sky * b) * w).sum(1) / np.maximum(full, 1e-5) for a, b in ((1.0, 0.30 + 0.02 * fine), (0.965, 0.38 - 0.012 * fine), (0.90, 0.50 - 0.05 * fine))]
    if shade != 1:
        deep = (sum(rgb_) / 4.05).clip(1e-3, 1) ** (shade - 1)
        rgb_ = [c * deep for c in rgb_]
    if melt:
        bells = lambda s: [q / q.sum(1, keepdims=True) for q in (np.exp(-0.5 * ((np.arange(n)[:, None] - np.arange(n)) / (s * nx * k)) ** 2) for n, k in ((nx, 1.4), (nz, 0.8)))]
        a, b = bells(melt)
        thin = a @ full @ b.T
        rgb_ = [(a @ (c * full) @ b.T) / np.maximum(thin, 1e-5) for c in rgb_]
        a, b = bells(melt * 2)
        full = thin * _ease(a @ full @ b.T, 0.12, 0.50) * np.clip(np.arange(nz) * one * 16, 0, 1)
    return np.stack([*rgb_, full], -1).transpose(1, 0, 2)


def _cloud_look(k, sun, power, far, thin=0.0, **how):
    """The material of one kind of heap, how wide it is for its height, and where in its picture it lies."""
    pic = ("cloud", k, tuple(np.round(sun, 2)), tuple(sorted(how.items())))
    key = str((pic, round(power, 2), far, thin))
    color, reach, bend = _remember.get("air", ((0.42, 0.64, 0.88), 24000.0, 2.2))
    if pic not in _remember:  # only numbers are remembered: they outlast the scene, pictures and materials do not
        a = _cumulus(k, sun=sun, **how).astype(np.float32)
        solid = a[..., 3] > 0.35
        u, v = np.flatnonzero(solid.any(0)) / a.shape[1], np.flatnonzero(solid.any(1)) / a.shape[0]
        _remember[pic] = (a, a.shape[1] / a.shape[0], (u[0], u[-1], v[0], v[-1]))
    a, wide, box = _remember[pic]
    m = next((q for q in bpy.data.materials if q.get("look") == key), None)
    if m is None:
        im = next((q for q in bpy.data.images if q.get("look") == str(pic)), None)  # one picture serves for every light and haze
        if im is None:
            im = bpy.data.images.new("cloud", a.shape[1], a.shape[0], alpha=True, float_buffer=True)
            im.alpha_mode = "STRAIGHT"
            im.colorspace_settings.name = "Non-Color"
            im.pixels.foreach_set(a.ravel())
            im.pack()
            im["look"] = str(pic)
        m = bpy.data.materials.new("cloud")
        m["look"] = key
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
        g.put(mix.inputs[0], _Value(g, tex.outputs["Alpha"]) * (1 - thin))
        t.links.new(g.node("BsdfTransparent").outputs[0], mix.inputs[1])
        t.links.new(gone.outputs[0], mix.inputs[2])
        t.links.new(mix.outputs[0], next(n for n in t.nodes if n.type == "OUTPUT_MATERIAL").inputs["Surface"])
        m.cycles.emission_sampling = "NONE"
    return m, wide, box


def _cloud_bank(seen_from, far, level, side, ahead, seed, power, much):
    """A layer of cloud so far off that only its soft upper edge and some streaks of it can be told apart."""
    n, r = 24, far * 1.02
    a = np.radians(np.linspace(-side - 4, side + 4, n + 1) + ahead)
    low, high = seen_from[2] - r * math.tan(math.radians(2.6)), seen_from[2] + r * math.tan(math.radians(1.1))
    v = [(seen_from[0] - math.sin(q) * r, seen_from[1] + math.cos(q) * r, z) for z in (low, high) for q in a]
    me = bpy.data.meshes.new("Cloud bank")
    me.from_pydata(v, [], [(i, i + 1, i + n + 2, i + n + 1) for i in range(n)])
    uv = me.uv_layers.new(name="UVMap")
    for l in me.loops:
        i = l.vertex_index
        uv.data[l.index].uv = ((i % (n + 1)) / n, i // (n + 1))
    m = bpy.data.materials.new("cloud bank")
    m.use_nodes = True
    t = m.node_tree
    t.nodes.remove(t.nodes["Principled BSDF"])
    g = _Nodes(t)
    u, h, _ = g.xyz(g.out(g.node("TexCoord"), "UV"))
    wide = g.noise(g.join(u * 7.0 + seed * 3.7, h * 1.3, 0.0), 1.0, 5, 0.60, 0.4)
    fine = g.noise(g.join(u * 46.0, h * 9.0, seed * 1.7), 1.0, 5, 0.62, 0.5)
    top = 0.70 + (wide - 0.5) * 0.55 + (fine - 0.5) * 0.10  # where it ends above
    thick = g.step(top - h, 0.0, 0.16) * g.step(h, 0.02, 0.45) * g.step(wide * 0.75 + fine * 0.25, 0.30, 0.62)
    color = _remember.get("air", ((0.42, 0.64, 0.88), 24000.0, 2.2))[0]
    light = g.step(h, 0.35, 0.75) * 0.65 + fine * 0.35
    c = g.blend((*[0.55 * q + 0.10 * power for q in color], 1), (*[0.22 * q + k * power * 0.44 for q, k in zip(color, (1.0, 0.97, 0.93))], 1), light)
    glow = g.node("Emission", {"Color": c, "Strength": 1.0})
    mix = g.node("MixShader", {"Fac": thick * min(1.0, much)})
    t.links.new(g.node("BsdfTransparent").outputs[0], mix.inputs[1])
    t.links.new(glow.outputs[0], mix.inputs[2])
    t.links.new(mix.outputs[0], next(q for q in t.nodes if q.type == "OUTPUT_MATERIAL").inputs["Surface"])
    m.cycles.emission_sampling = "NONE"
    me.materials.append(m)
    o = bpy.data.objects.new("Cloud bank", me)
    scene.collection.objects.link(o)
    o.visible_shadow = o.visible_diffuse = o.visible_glossy = False
    o["air"] = True
    return o


def _cloud_at(c, across, low, high, look, s=1):
    """One heap as a picture that stands upright: its middle, its width as a way, the height of its foot, how high, and s = -1 for its mirror image."""
    me = bpy.data.meshes.new("Cloud")
    me.from_pydata([(*(c + across * q)[:2], low + high * r) for q, r in ((-0.5, 0), (0.5, 0), (0.5, 1), (-0.5, 1))], [], [(0, 1, 2, 3)])
    uv = me.uv_layers.new(name="UVMap")
    for l, q in zip(uv.data, ((0, 0), (1, 0), (1, 1), (0, 1)) if s > 0 else ((1, 0), (0, 0), (0, 1), (1, 1))):
        l.uv = q
    me.materials.append(look)
    o = bpy.data.objects.new("Cloud", me)
    scene.collection.objects.link(o)
    o.visible_shadow = o.visible_diffuse = o.visible_glossy = False
    o["air"] = True
    return o


def clouds(count=220, near=5200.0, far=60000.0, level=-450.0, size=(150, 620), side=32.0, seen_from=(0, 0, 0), sun=None, seed=1, kinds=5, power=None, air=None, ahead=0.0, gather=0.0, bank=0.0, soft=0.0, places=(), shade=1.0, thin=0.0, fine=0.0, melt=0.0):
    """Heaps of cloud, all at one level as they are on a fine day. near, far: how far off. size: how wide, from and to. side: how many degrees to each side of the view.
    ahead: which way the view goes, degrees to the left of straight on. gather: 0 strewn evenly, 1 drawn together in rows with clear water between them.
    bank: a soft white layer in the distance, along the horizon (0 none, 1 thick). soft: 0 firm heaps, 1 loose ones with torn edges, as in hazy air. The sun is that of open_sky(), which comes first.
    places: (x, y, how wide, how high, kind) heaps put by hand besides the strewn ones, metres east and north of where they are seen from; kinds 1, 3, 6 and 8 are long and low.
    shade: more than 1 makes their shaded sides darker. thin: 0 dense, 0.5 so thin that one sees half through them. fine: 0 big round heaps, 1 flat pointed ones of many small pieces; these want more power (10 or so) and shade 3 to 4.
    melt: how far their outlines dissolve in the air, in parts of their width (0.05 for far ones)."""
    rng = np.random.default_rng(seed + 3)
    at, much = _remember.get("sunlight", ((62, 46), 9.5))
    to = np.array(_toward(*(sun or at)))
    power = power or much * 0.19
    m = math.radians(ahead)
    lit = (float(to @ np.array([math.cos(m), math.sin(m), 0])), float(to @ np.array([-math.sin(m), math.cos(m), 0])), float(to[2]))  # as the view sees the sun
    out = []
    shapes = [dict(), dict(shape=(360, 100, 110)), dict(ragged=1.35), dict(shape=(400, 90, 90), ragged=1.2), dict(shape=(280, 110, 180), ragged=1.1)]
    how = {**(dict(soft=soft) if soft else {}), **(dict(shade=shade) if shade != 1 else {}), **(dict(fine=fine) if fine else {}), **(dict(melt=melt) if melt else {}), "thin": thin}
    if bank:
        out.append(_cloud_bank(seen_from, far, level, side, ahead, seed, power, bank))
    rows = _drawn_out((200, 200), (9, 15), rng)
    for i in range(count):
        for _ in range(12):
            t, u = rng.random(2)
            if rng.random() >= gather * (1 - _ease(rows[int(u * 199), int(t * 199)], 0.42, 0.62)):
                break
        d = (near ** -0.35 + (far ** -0.35 - near ** -0.35) * t) ** (-1 / 0.35)
        a = math.radians(-side + 2 * side * u + ahead)
        k = int(rng.integers(kinds))
        ahead_ = np.array([-math.sin(a), math.cos(a), 0])
        right = np.array([math.cos(a), math.sin(a), 0])
        m, wide, _ = _cloud_look(k + seed * 10, lit, power, air, **shapes[k % len(shapes)], **how)
        w = size[0] * (size[1] / size[0]) ** rng.random() * (1 + 1.6 * _ease(d, near, far * 0.6))
        h = w / wide
        c = np.array(seen_from, float) + ahead_ * d
        z = level + rng.normal(0, 40)
        s = 1 if rng.random() < 0.5 or abs(lit[0]) > 0.35 else -1
        out.append(_cloud_at(c, right * w, z - h * 0.1, h * rng.uniform(0.75, 1.25), m, s))
    for x, y, wide, high, k in places:
        c = np.array(seen_from, float) + (x, y, 0)
        to_ = _unit(np.array([x, y, 0.0]))
        right = np.array([to_[1], -to_[0], 0.0])
        m, _, (u0, u1, v0, v1) = _cloud_look(k + seed * 10, lit, power, air, **shapes[k % len(shapes)], **how)
        w, h = wide / (u1 - u0), high / (v1 - v0)
        out.append(_cloud_at(c - right * w * ((u0 + u1) / 2 - 0.5), right * w, level - h * v0, h, m))
    scene.cycles.transparent_max_bounces = max(scene.cycles.transparent_max_bounces, 64)
    return out


# ---- a private jet ----

def _painted_metal(name, color, rough=0.22, metal=0.0, coat=1.0, across=(), along=(), rivets=True, bands=(), soil=0.5, spec=0.5, rings=(), dull=None, waves=1.0):
    """The skin of an aircraft: paint or bare polished metal, thin joints between its sheets, rows of flush rivets beside them.
    It reads "flat", metres on the skin itself. across, along: where joints run. bands: (from, to, colour) stripes along it. rings: (u, v, half wide, half high) rivets round a lamp or a hatch.
    dull: (from, to, how much) paint gets greyer towards the belly, where dust and oil run. waves: how much the sheets bulge between their ribs."""
    m = material(color, roughness=rough, metallic=metal)
    g = _Nodes(m.node_tree)
    b = next(q for q in m.node_tree.nodes if q.type == "BSDF_PRINCIPLED")
    u, v, _ = g.xyz(g.stored("flat"))
    p = g.join(u, v, 0.0)
    big, small = g.noise(p, 1.3, 4, 0.6), g.noise(p, 26.0, 3, 0.6)
    c = g.shade(rgb(color)[:3], g.line(big, 0.3, 0.7, 0.96, 1.02))
    for a, z, tone in bands:
        c = g.blend(c, rgb(tone), g.step(v, a - 0.0015, a + 0.0015) * g.step(v, z + 0.0015, z - 0.0015))
    joint, dots = None, None
    beat = 0.013 if metal > 0.5 else 0.028  # from rivet to rivet
    for q, other, at in [(u, v, i) for i in across] + [(v, u, i) for i in along]:
        far = g.math("ABSOLUTE", q - at)
        line = g.step(far, 0.0022, 0.0008)
        joint = line if joint is None else g.math("MAXIMUM", joint, line)
        if rivets:
            pace = (g.math("FRACT", other / beat) - 0.5) * beat
            ring = g.math("SQRT", pace * pace + (far - 0.008 if metal > 0.5 else far - 0.016) ** 2)
            dot = g.step(ring, 0.0030, 0.0020)
            dots = dot if dots is None else g.math("MAXIMUM", dots, dot)
    for x, y, w, h in rings:
        n = max(8, round(math.pi * (w + h) / 0.0135))
        dx, dy = (u - x) / w, (v - y) / h
        r = g.math("SQRT", dx * dx + dy * dy)
        pace = (g.math("FRACT", g.math("ARCTAN2", dy, dx) * (n / 2 / math.pi)) - 0.5) * (math.pi * (w + h) / n)
        off = (r - 1) * ((w + h) / 2)
        dot = g.step(g.math("SQRT", pace * pace + off * off), 0.0030, 0.0020)
        dots = dot if dots is None else g.math("MAXIMUM", dots, dot)
    high = small * 0.000008 + g.noise(p, 3.2, 2, 0.5) * (0.0016 * waves)
    if joint is not None:
        run = g.noise(g.join(u * 0.7, v * 9.0, 0.0), 1.0, 4, 0.6)
        c = g.shade(c, 1 - joint * 0.72)
        c = g.blend(c, rgb("#6b675f"), g.step(run, 0.52, 0.80) * 0.10 * soil)
        high = high - joint * 0.0012
    if dull:
        c = g.shade(c, g.step(v + (big - 0.5) * 0.10, dull[0], dull[1], 1.0, 1 - dull[2]))
    if dots is not None:
        c = g.shade(c, 1 - dots * (0.16 if metal < 0.5 else 0.45))
        high = high - dots * 0.0002
    g.put(b.inputs["Base Color"], c)
    if metal > 0.5:  # long fine scratches from polishing, and hazy patches between them
        scratch = g.noise(g.join(u * 0.8, v * 60.0, 3.0), 1.0, 3, 0.7)
        hazy = g.noise(g.join(u * 1.7, v * 14.0, 9.0), 1.0, 4, 0.65, 0.4)
        g.put(b.inputs["Roughness"], g.line(scratch, 0.3, 0.7, rough * 0.75, rough * 1.35) + g.step(hazy, 0.45, 0.75) * rough * 0.9)
    else:
        g.put(b.inputs["Roughness"], g.line(small, 0.3, 0.7, rough * 0.75, rough * 1.35))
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


def _from_net(net, u, v):
    """How high a soft sheet lies that hangs on a net of numbers. u, v: 0 to 1, over its rows and along them."""
    net = np.asarray(net, float)

    def near(x, n):
        q = np.clip(x, 0, 1) * (n - 3)
        i = np.minimum(np.floor(q).astype(int), n - 4)
        t = q - i
        return i, ((1 - t) ** 3 / 6, (3 * t ** 3 - 6 * t ** 2 + 4) / 6, (-3 * t ** 3 + 3 * t ** 2 + 3 * t + 1) / 6, t ** 3 / 6)
    (i, a), (j, b) = near(u, net.shape[0]), near(v, net.shape[1])
    return sum(a[m] * b[n] * net[i + m, j + n] for m in range(4) for n in range(4))


def _wing_skin(root, tip, thick=0.12, camber=0.018, nose=None):
    """The surface of a wing between two stations: (x, y of its front edge, z, how deep, how much it is turned up). nose: how round its front edge is, the radius as a share of its depth.
    thick and nose may be pairs, at the root and at the tip. Gives a function: how far along it (0 to 1), how far round its front edge as a share of its depth (below is less than 0) and how far off the skin -> the place."""
    k = (1 - np.cos(np.linspace(0, np.pi, 200))) / 2
    most = 0.34  # thickest a third of the way back, thin and slanting at the end
    rows = [[most, most ** 2, most ** 3, most ** 4], [1, 2 * most, 3 * most ** 2, 4 * most ** 3], [1, 1, 1, 1], [1, 2, 3, 4]]
    pair = lambda q: q if isinstance(q, tuple) else (q, q)
    forms = []
    for h, r in zip(pair(thick), pair(nose)):
        a = math.sqrt(2 * (r or 1.1 * h ** 2))
        c = np.linalg.solve(np.array(rows, float), np.array([h / 2 - a * math.sqrt(most), -a / 2 / math.sqrt(most), 0.0012 - a, -0.13 - a / 2]))
        half = a * np.sqrt(k) + c[0] * k + c[1] * k ** 2 + c[2] * k ** 3 + c[3] * k ** 4
        mid = np.where(k < 0.4, camber / 0.16 * (0.8 * k - k ** 2), camber / 0.36 * (0.2 + 0.8 * k - k ** 2)) if camber else k * 0
        line = np.concatenate([np.stack([k, mid - half], 1)[::-1], np.stack([k, mid + half], 1)[1:]])  # from the back, below, round the front, to the back, above
        s = np.r_[0, np.cumsum(np.linalg.norm(np.diff(line, axis=0), axis=1))]
        s = s - s[199]
        way = np.gradient(line, s, axis=0)
        out = np.stack([-way[:, 1], way[:, 0]], 1)
        out[~np.isfinite(out)] = 0
        forms.append((s, line, out))

    def at(t, q, off=0.0):
        t, q = np.broadcast_arrays(np.asarray(t, float), np.asarray(q, float))
        x, y, z, deep, up = (a + (b - a) * t for a, b in zip(root, tip))
        c = [sum(w * (np.interp(q, s, line[:, i]) * deep + np.interp(q, s, out[:, i]) * off) for w, (s, line, out) in zip((1 - t, t), forms)) for i in (0, 1)]
        a = np.radians(up)
        return np.stack([x, y + c[0] * np.cos(a) + c[1] * np.sin(a), z - c[0] * np.sin(a) + c[1] * np.cos(a)], -1)
    at.ends = (max(s[0] for s, _, _ in forms), min(s[-1] for s, _, _ in forms))
    at.deep = lambda t: root[3] + (tip[3] - root[3]) * t
    return at


def _two_skins(first, then, where):
    """Two parts of a wing as one skin: `first` up to `where` of its length, `then` from there on."""
    part = lambda t: (np.clip(np.asarray(t, float) / where, 0, 1), np.clip((np.asarray(t, float) - where) / (1 - where), 0, 1), np.asarray(t, float) < where)

    def at(t, q, off=0.0):
        t, q = np.broadcast_arrays(np.asarray(t, float), np.asarray(q, float))
        a, b, near = part(t)
        return np.where(near[..., None], first(a, q, off), then(b, q, off))
    at.ends = (max(first.ends[0], then.ends[0]), min(first.ends[1], then.ends[1]))
    at.deep = lambda t: np.where(part(t)[2], first.deep(part(t)[0]), then.deep(part(t)[1]))
    return at


def _wing(name, skin, looks, band=0.095, under=0.12, n=46, flip=False, start=0.0):
    """A wing as a mesh. Its front edge, `band` of its depth above and `under` below, is of the second look: bare metal. Both may change along it: numbers or functions of 0 to 1.
    start: from where on it is made, when its root is hidden."""
    t = np.linspace(start, 1, n)
    up, low = (np.broadcast_to(q(t) if callable(q) else float(q), (n,))[:, None] for q in (band, under))
    k = lambda a, b, m: a + (b - a) * np.linspace(0, 1, m)[None]
    q = np.concatenate([k(skin.ends[0], -low, 30)[:, :-1], k(-low, 0 * low, 28)[:, :-1], k(0 * up, up, 40)[:, :-1], k(up, skin.ends[1], 44)], 1)
    v = skin(t[:, None], q)
    flat = np.stack([np.broadcast_to(v[:, :1, 0], v.shape[:2]), q * skin.deep(t)[:, None]], -1)
    f = _grid_faces(n, q.shape[1])
    m = (f[:, 0] % q.shape[1])
    return _plated(name, v, f if not flip else f[:, ::-1], flat, looks, ((m >= 29) & (m < 29 + 27 + 39)).astype(int))


def _porthole(name, skin, a, b, glass, ring, wide=0.026, high=0.010, square=0.8, k=1):
    """A window that follows a round skin: a raised ring with a groove, and the glass in it, which knows its own measure. skin(u, v, off) gives the place."""
    t = np.arange(72) * 2 * np.pi / 72
    form = lambda grow: (np.sign(np.cos(t)) * np.abs(np.cos(t)) ** square * (a + grow), np.sign(np.sin(t)) * np.abs(np.sin(t)) ** square * (b + grow))
    rows = [(wide, -0.004), (wide * 0.97, high * 0.5), (wide * 0.86, high), (wide * 0.46, high), (wide * 0.40, high * 0.1), (wide * 0.32, high * 0.1), (wide * 0.27, high * 0.8), (wide * 0.06, high * 0.6), (0.0, -high * 0.2)]
    q = np.concatenate([skin(*form(grow), off) for grow, off in rows])
    f = _grid_faces(len(rows), 72, True)
    out = [_plated(name + " ring", q, f if k > 0 else f[:, ::-1], np.zeros((len(q), 2)), [ring])]
    u, w = form(0.002)
    steps = (0.25, 0.5, 0.75, 1.0)
    q = np.concatenate([skin(np.zeros(1), np.zeros(1), high * 0.45)] + [skin(u * m, w * m, high * (0.45 - 0.2 * m)) for m in steps])
    own = np.concatenate([np.zeros((1, 2))] + [np.stack([u * m, w * m], -1) for m in steps])
    f = [[0, 1 + (i + 1) % 72, 1 + i] for i in range(72)] + [[1 + 72 * r + i, 1 + 72 * r + (i + 1) % 72, 73 + 72 * r + (i + 1) % 72, 73 + 72 * r + i] for r in range(3) for i in range(72)]
    out.append(_plated(name + " glass", q, f if k > 0 else [g[::-1] for g in f], own, [glass]))
    return out


def _seal(name, place, line, wide, high, look, shut=False):
    """A flat strip along a line on a skin: a sealed joint, the rim of a hatch. place(points, off) gives the place, line: the points in the skin's own numbers."""
    line = np.asarray(line, float)
    p = place(line, 0.0)
    n = place(line, 0.002) - p
    way = np.roll(p, -1, 0) - np.roll(p, 1, 0) if shut else np.gradient(p, axis=0)
    side = np.cross(way, n)
    side, n = (q / np.maximum(np.linalg.norm(q, axis=1, keepdims=True), 1e-12) for q in (side, n))
    w = np.broadcast_to(np.asarray(wide, float), (len(p),))[:, None]
    v = np.stack([p + side * w * a + n * high * b for a, b in ((-0.5, -0.6), (-0.42, 0.55), (-0.2, 1.0), (0.2, 1.0), (0.42, 0.55), (0.5, -0.6))], 1)
    f = _grid_faces(len(p), 6)
    if shut:
        i = np.arange(5) + (len(p) - 1) * 6
        f = np.concatenate([f, np.stack([i, i + 1, i + 1 - (len(p) - 1) * 6, i - (len(p) - 1) * 6], 1)])
    return _plated(name, v, f, np.zeros((v.shape[0] * 6, 2)), [look])


# how far the fairing round the wings' roots stands out of the round hull, in millimetres. rows: from the front to the back, closer together where it begins; along a row: from the hull's side down and round below
_FAIRING = (
    (-1, 0, 0, 1, 0, 0, 0, 0, 2, 5, 6, 7, 7, 7, 7),
    (-3, 0, 1, 1, -3, 2, 3, -3, 4, 10, 12, 12, 12, 12, 12),
    (-4, 1, 0, -3, -3, 32, 30, -5, 8, 18, 18, 16, 16, 16, 16),
    (0, 7, -9, 20, 51, 156, 124, -14, 15, 27, 24, 20, 20, 20, 20),
    (9, 12, -30, 122, 211, 409, 334, -60, 4, 27, 27, 24, 23, 23, 23),
    (14, 15, -42, 202, 305, 457, 528, -46, -22, 13, 23, 27, 27, 27, 27),
    (14, 18, -40, 159, 337, 477, 586, 161, 56, 35, 29, 30, 32, 31, 31),
    (12, 15, -35, 144, 379, 462, 537, 331, 177, 93, 48, 34, 37, 37, 37),
    (11, 14, -33, 150, 415, 425, 467, 387, 258, 147, 69, 39, 44, 45, 45),
    (12, 14, -34, 143, 435, 448, 470, 423, 308, 184, 88, 48, 55, 55, 54),
    (9, 11, -28, 126, 420, 477, 480, 440, 328, 200, 98, 57, 65, 64, 59),
    (3, 8, -17, 79, 333, 513, 544, 447, 309, 182, 85, 43, 51, 50, 46),
    (-2, 5, -9, -2, 113, 290, 372, 296, 196, 112, 46, 10, 11, 14, 17),
    (-8, 0, 5, -7, -34, -47, -20, -6, -1, 3, 2, -1, -1, -2, -1),
    (-8, 3, 13, -6, -88, -204, -262, -249, -193, -124, -67, -30, -14, -12, -13),
)


def jet(location=(0, 0, 0), turn=0, color="#eceded", stripe="#13213f", second="#8b8c8d", below=None, mirror=1.0):
    """A private jet in flight, 20 metres long, looking towards -y. Its origin is the middle of its cabin, where the wings start.
    below: another colour for everything under its stripe. mirror: how bright the sky is that its bare metal mirrors. What it gives knows where one can sit on its left wing, with the legs over the front edge: thing["seat"], in the measure of the thing."""
    root = bpy.data.objects.new("Jet", None)
    scene.collection.objects.link(root)
    made = []
    smooth = lambda q, k: np.convolve(np.pad(q, k, "edge"), np.ones(2 * k + 1) / (2 * k + 1), "valid")
    # the hull: rings along its length. it is a little higher than wide where one can stand
    ys = np.concatenate([np.linspace(-8.0, -4.6, 44)[:-1], np.linspace(-4.6, 4.4, 60)[:-1], np.linspace(4.4, 12.2, 60)])
    half = smooth(np.interp(ys, [-8.0, -7.9, -7.6, -7.0, -6.1, -4.8, 4.4, 6.6, 9.4, 11.4, 12.2], [0.02, 0.17, 0.36, 0.62, 0.88, 1.05, 1.05, 0.93, 0.62, 0.30, 0.10]), 3)
    over = smooth(np.interp(ys, [-8.0, -7.9, -7.6, -7.0, -6.1, -4.8, -1.5, 0.5, 2.5, 4.5, 6.6, 9.4, 11.4, 12.2], [0.02, 0.17, 0.37, 0.65, 0.92, 1.10, 1.155, 1.140, 1.061, 0.981, 0.91, 0.62, 0.30, 0.10]), 3)
    zc = smooth(np.interp(ys, [-8.0, -6.1, -4.5, 4.4, 6.6, 9.4, 11.4, 12.2], [-0.40, -0.12, 0, 0, 0.06, 0.38, 0.65, 0.78]), 5)

    def hull(y, a, off=0.0):
        """The place on the hull: how far back, the angle from its top, how far off its skin."""
        y, a, off = np.broadcast_arrays(np.asarray(y, float), np.asarray(a, float), np.asarray(off, float))
        w, h, c = (np.interp(y, ys, q) for q in (half, over, zc))
        h = np.where(np.cos(a) > 0, h, w)
        n = np.stack([np.sin(a) / w, 0 * y, np.cos(a) / h], -1)
        return np.stack([np.sin(a) * w, y, np.cos(a) * h + c], -1) + n / np.linalg.norm(n, axis=-1, keepdims=True) * off[..., None]
    n = 160
    a = np.arange(n) * 2 * np.pi / n
    side = np.where(a > np.pi, 2 * np.pi - a, a)
    v = hull(ys[:, None], a[None])
    flat = np.stack([np.broadcast_to(ys[:, None], (len(ys), n)), np.broadcast_to(side[None] * 1.05, (len(ys), n))], -1)
    lines = [(1.803, 1.834, second), (1.859, 1.918, stripe), (1.947, 2.000, second)] + ([(2.000, 9.0, below)] if below else [])
    paint = _painted_metal("hull", color, rough=0.45, coat=0.25, spec=0.0, across=[-4.4, -2.0, 3.55, 5.2], along=[0.62], rivets=False, bands=lines, dull=(1.25, 2.05, 0.30), waves=0.5)
    made.append(_plated("Hull", v, _grid_faces(len(ys), n, True), flat, [paint]))
    # the fairing, where the wings go through: it swells out of the hull in front of them and covers their roots
    s, t = np.meshgrid(np.linspace(0, 1, 120), np.linspace(0, 1, 130), indexing="ij")
    own = lambda s, t: (np.sinh(-1.3311 + 4.8708 * s) * 0.28 - 0.42, np.sinh(-1.1925 + 3.8101 * t) * 0.42 + math.radians(74))  # how far back, and the angle round an axis of its own

    def fairing(s, t, off=0.0, flush=True):
        y, a = own(s, t)
        c = 0.45 * np.sin(a) - 0.75 * np.cos(a)
        out = _from_net(_FAIRING, s, t) / 1000 - 0.003
        r = np.sqrt(c * c + 1.05 ** 2 - 0.45 ** 2 - 0.75 ** 2) - c + (np.maximum(out, 0) if flush else out)
        p = np.stack([0.45 + np.sin(a) * r, y, np.cos(a) * r - 0.75], -1)
        if np.ndim(off) == 0 and off == 0:
            return p, out
        e = 1e-3
        n = np.cross(fairing(s, t + e)[0] - fairing(s, t - e)[0], fairing(s + e, t)[0] - fairing(s - e, t)[0])
        return p + n / np.maximum(np.linalg.norm(n, axis=-1, keepdims=True), 1e-12) * off, out
    v, out = fairing(s, t, flush=False)
    f = _grid_faces(*s.shape)
    f = f[(out.reshape(-1)[f] > -0.0025).any(1)]
    v[..., 0] = np.maximum(v[..., 0], 0)
    flat = np.stack([v[..., 1], np.arctan2(v[..., 0], v[..., 2]) * 1.05], -1)
    for k in (1, -1):
        made.append(_plated("Fairing", v * np.array([k, 1, 1]), f if k < 0 else f[:, ::-1], flat, [paint]))
    rubber = material("#17181a", roughness=0.55)
    # windows: dark glass in rims of grey metal, a little longer than high
    glass, ring = material("#0b1015", roughness=0.02), material("#84878c", metallic=0.9, roughness=0.34)
    glass.node_tree.nodes["Principled BSDF"].inputs["Specular IOR Level"].default_value = 1.0
    glass.node_tree.nodes["Principled BSDF"].inputs["Coat Weight"].default_value = 1.0
    glass.node_tree.nodes["Principled BSDF"].inputs["Coat Roughness"].default_value = 0.0
    for k in (1, -1):
        for w in range(8):
            y0 = -3.66 + 1.06 * w
            ang = math.acos(0.285 / float(np.interp(y0, ys, over)))
            on = lambda u, q, off, y0=y0, k=k, ang=ang: hull(y0 + np.asarray(u), ang + np.asarray(q) / 1.05, off) * np.array([k, 1, 1])
            made += _porthole("Window", on, 0.220, 0.161, glass, ring, wide=0.027, high=0.008, square=0.95, k=k)
    # wings
    top = _painted_metal("wing", color, rough=0.45, coat=0.15, spec=0.0, across=[3.2, 4.1, 5.0, 5.9], along=[0.86, 1.62], rivets=False, soil=0.8, waves=0.5)
    lamp_at = (1.307, 0.0117, 0.0533, 0.0547)  # the landing light in each front edge: where, half its width and half its height
    bare = _painted_metal("edge", "#dcdde0", rough=0.075, metal=1.0, coat=0.0, across=[1.402, 2.62, 4.1, 5.6], rivets=True, rings=[(*lamp_at[:2], lamp_at[2] + 0.018, lamp_at[3] + 0.018)])
    long, bend = 6.9 - 0.62, (2.75 - 0.62) / (6.9 - 0.62)
    wing = [_two_skins(_wing_skin((k * 0.62, -0.8371, -0.5983, 2.518, 0.094), (k * 2.75, 0.7368, -0.5750, 1.914, 0.458), (0.1284, 0.0896), 0.0098, (0.0334, 0.0094)),
                       _wing_skin((k * 2.75, 0.7368, -0.5750, 1.914, 0.458), (k * 6.9, 3.8032, -0.4300, 0.74, 1.0), (0.0896, 0.085), 0.0098, (0.0094, 0.008)), bend) for k in (1, -1)]
    edge = lambda t: np.interp(t, [0, bend, 1], [0.1418, 0.1184, 0.10])
    made += [_wing("Wing", w, [top, bare], edge, n=90, flip=k < 0, start=0.081) for k, w in zip((1, -1), wing)]
    q = np.concatenate([np.linspace(-0.16, 0.16, 90), np.linspace(0.17, 0.9, 60)])  # where they come out of the fairing: a dark gap round the front, a seal further back
    for k, w in zip((1, -1), wing):
        at = 1.205
        for _ in range(4):
            at = 1.204 + 0.036 * np.clip((w((at - 0.62) / long, q)[:, 1] + 0.11) / 1.15, -0.2, 1.6)
        made.append(_seal("Wing seal", lambda p, off, w=w: w((p[:, 0] - 0.62) / long, p[:, 1], off), np.stack([np.broadcast_to(at, q.shape), q], 1), np.interp(q, [0.10, 0.14], [0.006, 0.011]), 0.0025, rubber))
    # the tail: a fin that stands a little above the plane on top of it. its top is round. one looks along the plane on it from below: what shines there would hide that it lies in the shade
    tail = _painted_metal("tail", color, rough=0.6, coat=0.0, spec=0.05, rivets=False, waves=0.5)
    cap = [(h, y, 0, end - y, 0) for h, y, end in ((1.62, 9.20, 11.38), (1.72, 9.27, 11.40), (1.80, 9.36, 11.42), (1.86, 9.51, 11.43), (1.91, 9.75, 11.42), (1.95, 9.99, 11.40), (1.98, 10.25, 11.30), (1.998, 10.58, 11.05))]
    rounded = _wing_skin(cap[0], cap[1], 0.030, 0)
    for i, (a, b) in enumerate(zip(cap[1:], cap[2:])):
        rounded = _two_skins(rounded, _wing_skin(a, b, 0.030, 0), (i + 1) / (i + 2))
    for name_, skin in (("Fin", _wing_skin((0.0, 7.535, 0, 3.131, 0), (1.62, 9.215, 0, 1.203, 0), 0.057, 0)), ("Fin cap", rounded)):
        o = _wing(name_, skin, [top, bare], band=0.02, under=0.02, n=40)
        o.rotation_euler.y, o.location.z = math.radians(-90), 0.62
        made.append(o)
    for k in (1, -1):
        made.append(_wing("Tailplane", _wing_skin((0.0, 9.621, 2.20, 1.925, 0), (k * 2.57, 11.327, 2.20, 0.719, 0), 0.094, 0), [tail, bare], band=0.012, under=0.0005, n=24, flip=k < 0))
    for y0, z0, high in ((7.70, 0.98, 0.21), (-5.6, 0.92, 0.20)):  # aerials
        o = _wing("Aerial", _wing_skin((0.0, y0, 0, 0.26, 0), (high, y0 + 0.14, 0, 0.13, 0), 0.09, 0), [top, top], n=6)
        o.rotation_euler.y, o.location.z = math.radians(-90), z0
        made.append(o)
    # engines on short pylons
    chrome, dark, blade = _painted_metal("lip", "#e3e4e7", rough=0.09, metal=1.0, coat=0.0, rivets=False), material("#050506", roughness=0.6), material("#6d7178", metallic=0.45, roughness=0.42)
    white = _painted_metal("nacelle", color, rough=0.48, coat=0.03, spec=0.05, across=(0.20, 0.92), along=(), rivets=False)
    strut = _painted_metal("strut", "#5b6066", rough=0.30, across=(), along=(), rivets=False)
    turn_ = lambda line, look, name_, n=128: made.append(_revolved(name_, line, look, n))
    for k in (1, -1):
        eng = bpy.data.objects.new("Engine", None)
        scene.collection.objects.link(eng)
        eng.location, eng.rotation_euler, eng.parent = (k * 1.825, 3.45, 0.326), (math.radians(-3.0), 0, k * math.radians(1.2)), root
        eng.scale = (0.94,) * 3
        first = len(made)
        turn_([(0.291, 0.20), (0.285, 0.15), (0.284, 0.10), (0.288, 0.060), (0.295, 0.030), (0.305, 0.012), (0.318, 0.003), (0.330, 0.003), (0.342, 0.010), (0.353, 0.024), (0.362, 0.046), (0.368, 0.070)], chrome, "Lip")
        turn_([(0.366, 0.069), (0.369, 0.071), (0.384, 0.105), (0.400, 0.16), (0.418, 0.26), (0.434, 0.40), (0.444, 0.60), (0.443, 0.80), (0.428, 1.05), (0.385, 1.45), (0.320, 1.90), (0.300, 1.90), (0.300, 1.60)], white, "Nacelle")
        for q in made[-1].data.vertices:  # it hangs a little lower behind the lip, where its gears are
            q.co.z -= 0.042 * min(1.0, max(0.0, (q.co.y - 0.10) / 0.50)) * min(1.0, max(0.0, (1.9 - q.co.y) / 0.8))
        turn_([(0.291, 0.20), (0.290, 0.26), (0.294, 0.46)], material("#46494d", roughness=0.35, metallic=0.6), "Duct")
        turn_([(0.294, 0.31), (0.001, 0.31)], dark, "Back")
        turn_([(0.0, 0.02), (0.020, 0.028), (0.047, 0.058), (0.078, 0.12), (0.096, 0.19), (0.098, 0.28)], material("#35373b", metallic=0.35, roughness=0.50), "Spinner", 48)
        fan = _fan(0.094, 0.288, 24, blade)
        fan.location.y = 0.04
        made.append(fan)
        turn_([(0.24, 1.66), (0.22, 1.99), (0.175, 2.19), (0.165, 2.19), (0.19, 1.74)], material("#7d7468", metallic=1.0, roughness=0.35), "Pipe")
        for o in made[first:]:
            o.parent = eng
        made.append(_wing("Pylon", _wing_skin((0.0, 3.85, 0.17, 1.60, 0), (k * 1.50, 3.85, 0.17, 1.60, 0), 0.13, 0), [strut, strut], n=8, flip=k < 0))
    # a landing light in each front edge: a round bowl behind smoked glass
    smoked = _landing_glass()
    for k, w in zip((1, -1), wing):
        on = lambda u, q, off, w=w: w((lamp_at[0] - 0.62 + np.asarray(u)) / long, (lamp_at[1] + np.asarray(q)) / float(w.deep((lamp_at[0] - 0.62) / long)), off)
        made += _porthole("Landing light", on, lamp_at[2], lamp_at[3], smoked, rubber, wide=0.005, high=0.0015, square=1.0, k=k)
    for o in made:
        if o.parent is None:
            o.parent = root
    root.location, root.rotation_euler.z = location, math.radians(turn)
    root["seat"] = tuple(float(q) for q in wing[0]((1.56 - 0.62) / long, 0.0829))
    if mirror:
        _bright_haze(root, made, mirror)
    return root


def _landing_glass():
    """Smoked glass with the bowl of a lamp in it, painted: it reads "flat", metres from its middle."""
    m = material("#0c0e10", roughness=0.05)
    g = _Nodes(m.node_tree)
    b = next(q for q in m.node_tree.nodes if q.type == "BSDF_PRINCIPLED")
    u, v, _ = g.xyz(g.stored("flat"))
    x, y = (u - 0.004) / 0.030, v / 0.046  # the bowl, a little to one side
    r = g.math("SQRT", x * x + y * y)
    bowl = g.step(r, 1.0, 0.90)
    rim = g.step(g.math("ABSOLUTE", r - 0.94), 0.10, 0.02)
    grey = g.line(y, -0.9, 0.9, 0.03, 0.14) * bowl * g.line(x, -1.0, 1.0, 0.7, 1.15) + rim * 0.09 + 0.024
    g.put(b.inputs["Base Color"], g.join(grey * 0.92, grey, grey * 1.02))
    b.inputs["Coat Weight"].default_value, b.inputs["Coat Roughness"].default_value = 1.0, 0.0
    b.inputs["Specular IOR Level"].default_value = 0.7
    return m


def _bright_haze(root, things, much=1.0):
    """What bare metal mirrors high up in the sun: thin haze and cloud, bright near the horizon, dim overhead. Only these things see it, and only as a mirror does; the sky itself shines through it."""
    n, r = 96, 90.0
    tilt = [-1.5, 0.0, 1.5, 4.0, 9.0, 18.0, 30.0, 45.0, 60.0, 75.0, 89.5]
    v = [(math.cos(2 * math.pi * i / n) * r * math.cos(math.radians(q)), math.sin(2 * math.pi * i / n) * r * math.cos(math.radians(q)), r * math.sin(math.radians(q))) for q in tilt for i in range(n)]
    me = bpy.data.meshes.new("Bright haze")
    me.from_pydata(v, [], [(n * j + i, n * j + (i + 1) % n, n * (j + 1) + (i + 1) % n, n * (j + 1) + i) for j in range(len(tilt) - 1) for i in range(n)])
    m = bpy.data.materials.new("bright haze")
    m.use_nodes = True
    t = m.node_tree
    t.nodes.remove(t.nodes["Principled BSDF"])
    g = _Nodes(t)
    way = g.vector("NORMALIZE", g.out(g.node("TexCoord"), "Object"))
    x, y, z = g.xyz(way)
    up = g.math("ARCSINE", z) * (180 / math.pi)
    side = g.math("ARCTAN2", x, y) * (180 / math.pi)
    puffs = g.noise(g.join(side * 0.10, up * 0.30, 0.0), 1.0, 5, 0.6, 0.6)
    strips = g.noise(g.join(side * 0.035, up * 0.55, 4.0), 1.0, 4, 0.6, 0.3)
    up = up + (puffs - 0.5) * 9.0
    ramp = g.node("ValToRGB", {"Fac": g.math("MAXIMUM", up, 0.0) / 90.0})
    e = ramp.color_ramp.elements
    stops = [(0.0, (2.6, 2.6, 2.6)), (1.6, (2.1, 2.1, 2.15)), (3.0, (0.42, 0.50, 0.66)), (12.0, (0.50, 0.58, 0.76)), (17.0, (1.45, 1.42, 1.40)), (27.0, (1.15, 1.16, 1.22)), (38.0, (0.52, 0.55, 0.66)), (45.0, (0.075, 0.050, 0.045)), (90.0, (0.055, 0.030, 0.020))]
    most = 2.6
    e[0].position, e[0].color = 0.0, (*[q / most for q in stops[0][1]], 1)
    e[1].position, e[1].color = 1.0, (*[q / most for q in stops[-1][1]], 1)
    for d, c in stops[1:-1]:
        q = e.new(d / 90.0)
        q.color = (*[w / most for w in c], 1)
    glow = g.node("Emission", {"Color": g.out(ramp, "Color"), "Strength": g.line(strips, 0.3, 0.7, 0.55, 1.35) * g.step(z, -0.012, 0.004) * (most * much)})
    add = g.node("AddShader")
    t.links.new(glow.outputs[0], add.inputs[0])
    t.links.new(g.node("BsdfTransparent").outputs[0], add.inputs[1])
    t.links.new(add.outputs[0], next(q for q in t.nodes if q.type == "OUTPUT_MATERIAL").inputs["Surface"])
    m.cycles.emission_sampling = "NONE"
    me.materials.append(m)
    o = bpy.data.objects.new("Bright haze", me)
    scene.collection.objects.link(o)
    o.parent = root
    o.visible_camera = o.visible_diffuse = o.visible_shadow = o.visible_transmission = o.visible_volume_scatter = False
    o["air"] = True
    seen = bpy.data.collections.new("Bright haze")
    for q in things:
        if q.type == "MESH" and q.name.startswith(("Wing", "Fin", "Tailplane", "Lip", "Window ring", "Landing light")):
            seen.objects.link(q)
    o.light_linking.receiver_collection = seen
    return o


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
