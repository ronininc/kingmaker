# A modern city: wide roads that bend, steel rails, palms, fences with razor wire, towers of billboards, houses of two hundred
# metres and bridges between them. boulevard() at the end sets it all together. Runs after places.py, in the same space.


def _many(p, at, size, look, tint=None, open_back=False):
    """A great many plain boxes at once, for the small parts of big things: at and size are lists of (x, y, z). tint: one per box."""
    at, half = np.asarray(at, float).reshape(-1, 3), np.asarray(size, float).reshape(-1, 3) / 2
    if not len(at):
        return p
    half = np.broadcast_to(half, at.shape)
    sign = np.array([(-1, -1, -1), (1, -1, -1), (1, 1, -1), (-1, 1, -1), (-1, -1, 1), (1, -1, 1), (1, 1, 1), (-1, 1, 1)], float)
    v = (at[:, None] + half[:, None] * sign[None]).reshape(-1, 3)
    f = [(0, 1, 5, 4), (1, 2, 6, 5), (3, 0, 4, 7), (4, 5, 6, 7), (0, 3, 2, 1)] + ([] if open_back else [(2, 3, 7, 6)])
    f = (np.arange(len(at))[:, None, None] * 8 + np.array(f)[None]).reshape(-1, 4)
    if tint is not None:
        tint = np.asarray(tint, float)
        tint = np.repeat(np.broadcast_to(tint if tint.ndim == 0 else tint.reshape(len(at), -1), (len(at), 3)), 8, 0)
    p.add(v, f, look, tint=tint)
    return p


def _leafy(color="#7d8f3a", through=0.45):
    """A leaf: light shines through it, and its skin is a little glossy."""
    m = material(color, roughness=0.45)
    g = _Nodes(m.node_tree)
    s = next(n for n in m.node_tree.nodes if n.type == "BSDF_PRINCIPLED")
    end = next(n for n in m.node_tree.nodes if n.type == "OUTPUT_MATERIAL")
    at = g.out(g.node("TexCoord"), "Object")
    c = g.vector("MULTIPLY", g.shade(rgb(color)[:3], g.line(g.noise(at, 5.0, 3), 0.3, 0.7, 0.72, 1.25)), g.vector("ADD", g.stored("tint"), (1.0, 1.0, 1.0)))
    g.put(s.inputs["Base Color"], c)
    glow = g.node("BsdfTranslucent", {"Color": g.vector("MULTIPLY", c, (1.35, 1.45, 0.75))})
    mix = m.node_tree.nodes.new("ShaderNodeMixShader")
    mix.inputs[0].default_value = through
    m.node_tree.links.new(s.outputs[0], mix.inputs[1])
    m.node_tree.links.new(glow.outputs[0], mix.inputs[2])
    m.node_tree.links.new(mix.outputs[0], end.inputs["Surface"])
    m["plain"] = True
    return m


@_part("safety rail", "railing", "guard rail", "street railing", "pedestrian barrier")
def _safety_rail(p, wide=3.9, high=1.08, color="#e0701c", worn=0.6):
    """A steel railing that keeps people off the road: two bent bars in one another, with cut corners, bolted to the ground."""
    luck, look = p.chance, "paint " + color
    w = wide / 2

    def bow(half, top, cut, y=0.0):
        return np.array([(-half, y, 0.0), (-half, y, top - cut), (-half + cut, y, top), (half - cut, y, top), (half, y, top - cut), (half, y, 0.0)])

    def bar(half, top, cut, broad):
        q = _dense(_corner_cut(bow(half, top, cut), 0.022), 0.05)
        d = np.gradient(q, axis=0)
        d /= np.linalg.norm(d, axis=1, keepdims=True)
        across = np.cross(d, (0, 1, 0))
        dent = 0.006 * _wild(q, 1.7, 2, luck.randrange(99))[:, None] * (0, 1, 0)
        _strap(p, q + dent, across, broad, 0.050, look, 0.007)
        for s in (-1, 1):  # raised edges on both faces, so a groove runs between them
            for e in (-1, 1):
                _strap(p, q + dent + across * s * (broad / 2 - 0.009) + (0, e * 0.028, 0), across, 0.018, 0.010, look, 0.003)
    bar(w, high, 0.17, 0.078)
    bar(w - 0.150, high - 0.150, 0.115, 0.066)
    for s in (-1, 1):
        x = s * (w - 0.075)
        for z in (0.36, 0.40 * high):
            p.box((x, 0, z), (0.10, 0.030, 0.050), "dark", edge=0.004)
        p.box((x, 0, 0.008), (0.30, 0.17, 0.016), "dark", edge=0.004)
        for q, z in ((s * w, 0.36), (s * (w - 0.150), 0.40 * high)):
            for e in (-1, 1):
                p.round([(0.017, 0), (0.017, 0.006), (0.010, 0.010), (0, 0.010)], (q, e * 0.030, z), "steel", (90 if e < 0 else -90, 0, 0), 8, False)
        p.bolts([(x + a, b, 0.016) for a in (-0.12, 0.12) for b in (-0.055, 0.055)], 0.011, "steel", (0, 0, 0))
    if luck.random() < 0.7:
        x = luck.uniform(-0.3, 0.3) * wide
        p.here((x, -0.0345, high - 0.001), (0, 0, 0))
        _letters(p, "%03d" % luck.randrange(999), (0, 0, 0), 0.034, "sign #2a1c12", "heavy", 0.2, thick=0.0006)
        p.back()


def _corner_cut(line, r=0.02):
    """A line whose corners are a little round."""
    q = [np.array(k, float) for k in line]
    out = [q[0]]
    for a, b, c in zip(q, q[1:], q[2:]):
        one, two = (a - b) / np.linalg.norm(a - b), (c - b) / np.linalg.norm(c - b)
        s, e = b + one * r, b + two * r
        out += [s, (s + 2 * b + e) / 4, e]
    return np.array(out + [q[-1]])


def _painted_kerbs(p, x, side, y0, y1, top, luck, tones=("#1c5c9c", "#1c5c9c", "#1c5c9c", "#c98a20"), long=1.75, wide=0.34, foot=0.52):
    """Kerb stones with thick coloured paint, and flat ones at their foot where the water runs. side: 1 when the pavement is at
    larger x."""
    y = y0
    while y < y1 - 0.05:
        l = min(long * luck.uniform(0.92, 1.08), y1 - y)
        a, b = luck.choice(tones[:3]), luck.choice(tones)
        t = luck.uniform(-0.010, 0.008)
        q = lambda x0, x1: ((2 * x + side * (x0 + x1)) / 2, abs(x1 - x0))
        c, w = q(0.0, wide)
        p.box((c, y + l / 2, top / 2 + t), (w, l - 0.016, top + 0.02), "paint " + a, (0, luck.gauss(0, 0.6), luck.gauss(0, 0.15)), 0.022)
        c, w = q(-foot, -0.008)
        p.box((c, y + l / 2, 0.036 + t * 0.4), (w, l - 0.016, 0.075), "paint " + b, (0, side * -1.6 + luck.gauss(0, 0.4), 0), 0.012)
        y += l


@_part("kerb drain", "kerb ramp", "street drain", "long drain")
def _kerb_drain(p, wide=2.9, high=0.24):
    """A steel piece in the kerb where the road drains: a slanting front of black plates in a rusty frame, and a grate at its foot.
    It looks towards -y."""
    luck, n = p.chance, max(2, round(wide / 0.70))
    frame, lean = "paint #b9b4a8", 0.20
    rust = "paint #94603f"
    p.add(np.array([(-wide / 2, 0.02, 0), (wide / 2, 0.02, 0), (wide / 2, lean, high), (-wide / 2, lean, high)]), [(0, 1, 2, 3)], "black")
    for z, y, h in ((0.022, 0.012, 0.045), (high - 0.010, lean - 0.005, 0.050)):
        p.box((0, y, z), (wide, 0.055, h), rust, (0, 0, 0), 0.006)
    t = math.degrees(math.atan2(high, lean))
    for i in range(n + 1):
        x = -wide / 2 + wide * i / n
        w = 0.085 if i in (0, n) else 0.050
        p.box((x + (0.03 if i == 0 else -0.03 if i == n else 0), lean / 2 - 0.006, high / 2), (w, math.hypot(high, lean), 0.030), frame if i in (0, n) else rust, (t, 0, 0), 0.006)
    for i in range(n):
        x, w = -wide / 2 + wide * (i + 0.5) / n, wide / n - 0.07
        p.box((x, lean / 2 + 0.006, high / 2), (w, math.hypot(high, lean) - 0.075, 0.016), "rubber #1c1d1e", (t, 0, 0), 0.006)
        for s in (-1, 1):
            p.bolts([(x + s * (w / 2 - 0.03), lean * k + 0.006 - 0.008, high * k) for k in (0.25, 0.75)], 0.008, "steel", (90 - (90 - t), 0, 0))
    p.box((0, lean / 2 + 0.07, high - 0.005), (wide, 0.16, 0.016), frame, edge=0.004)
    p.box((0, -0.145, 0.004), (wide + 0.1, 0.30, 0.012), "black", None, 0.001)
    for y in (-0.285, -0.005):
        p.box((0, y, 0.012), (wide + 0.1, 0.03, 0.022), rust, edge=0.004)
    k = int(wide / 0.045)
    _many(p, [(-wide / 2 + (i + 0.5) * wide / k, -0.145, 0.013) for i in range(k)], (0.016, 0.26, 0.014), "steel")
    for i in range(n + 1):
        p.box((-wide / 2 + wide * i / n, -0.145, 0.015), (0.05, 0.27, 0.018), rust, edge=0.003)
    _bits(p, [(luck.uniform(-0.5, 0.5) * wide, luck.uniform(-0.28, 0.0), 0.024) for _ in range(14)], luck, 0.6)


@_part("concrete barrier", "jersey barrier", "concrete block", "low wall")
def _concrete_barrier(p, wide=2.3, high=0.82, words=None, stripes=False):
    """A cast concrete piece that keeps cars out, with chipped edges, lifting loops and a stencil on it. stripes: painted in red
    and white."""
    luck, seed = p.chance, p.chance.randrange(99)
    line = [(0.30, 0.0), (0.30, 0.09), (0.265, 0.12), (0.150, 0.34), (0.105, high - 0.03), (0.085, high)]
    out = np.array(line + [(-y, z) for y, z in line[::-1]])
    n, m = max(8, int(wide / 0.09)), len(out)
    x = np.linspace(-wide / 2, wide / 2, n + 1)
    v = np.stack([np.repeat(x, m), np.tile(out[:, 0], n + 1), np.tile(out[:, 1], n + 1)], 1)
    chip = np.clip(_wild(v, 4.5, 3, seed) - 0.18, 0, 1) * (np.abs(np.tile(out[:, 1], n + 1) - high) < 0.05)
    v[:, 2] -= chip * 0.10
    v[:, 1] *= 1 - chip * 0.6
    v += 0.004 * _wild(v, 7.0, 2, seed + 1)[:, None]
    i, j = (k.ravel() for k in np.meshgrid(np.arange(n), np.arange(m - 1), indexing="ij"))
    f = np.stack([i * m + j, (i + 1) * m + j, (i + 1) * m + j + 1, i * m + j + 1], 1)
    p.add(v, (f[:, ::-1], np.array([np.arange(m)]), np.array([np.arange(m)[::-1] + n * m])), "concrete #8d8a83", False, soot=np.clip(0.45 - v[:, 2] * 0.7, 0, 0.5) + 0.25 * np.clip(_wild(v * (3, 3, 0.6), 2.0, 3, seed + 2), 0, 1))
    for s in (-1, 1):
        p.tube([(s * wide * 0.3, 0.03, high - 0.02), (s * wide * 0.3, 0.03, high + 0.06), (s * wide * 0.3, -0.03, high + 0.06), (s * wide * 0.3, -0.03, high - 0.02)], 0.010, "rust", 6)
    t = math.degrees(math.atan2(0.045, high - 0.37))
    for turn in (0, 180):
        p.here((0, 0, 0), (0, 0, turn)).here((0, -0.1275, (high + 0.34) / 2), (-t, 0, 0))
        if stripes:
            for k in range(int(wide / 0.34)):
                p.box((-wide / 2 + 0.25 + k * 0.34, -0.004, 0), (0.17, 0.004, high - 0.42), "paint #a33124", (0, 0, 0), 0.001)
        else:
            _letters(p, words or luck.choice(["NO STOPPING", "CITY WORKS 12", "KEEP CLEAR", "SECTOR 4"]), (0, -0.0035, 0), 0.14, "sign #4c4a46", "heavy", wide * 0.7)
        p.back().back()


@_part("spiked fence", "steel fence", "bar fence", "black fence")
def _spiked_fence(p, wide=3.0, high=1.9, step=0.115):
    """A fence of black steel bars whose tops bend outwards to a point. It is bent towards -y."""
    n = int(wide / step)
    for i in range(n + 1):
        x = -wide / 2 + i * wide / n
        p.tube([(x, 0, 0.05), (x, 0, high - 0.34), (x, -0.045, high - 0.17), (x, -0.17, high)], [0.011, 0.011, 0.010, 0.003], "dark", 6)
    for z in (0.16, high * 0.48, high - 0.42):
        p.box((0, 0.012, z), (wide, 0.012, 0.045), "dark", edge=0.002)
    for s in (-1, 1):
        p.box((s * wide / 2, 0.02, high / 2), (0.07, 0.07, high), "dark", edge=0.008).box((s * wide / 2, 0.02, 0.01), (0.18, 0.18, 0.02), "dark", edge=0.004)


def _razor(p, line, r=0.24, turns=9, luck=None):
    """Razor wire: a coil along a line, with small blades on it. turns: how many per metre."""
    q = np.array(line, float)
    long = np.linalg.norm(np.diff(q, axis=0), axis=1).sum()
    m = int(long * turns * 14)
    path = _evenly(q, m)
    d = np.gradient(path, axis=0)
    d /= np.linalg.norm(d, axis=1, keepdims=True)
    a = np.cross(d, (0, 0, 1.0))
    a /= np.linalg.norm(a, axis=1, keepdims=True)
    b = np.cross(a, d)
    t = np.arange(m + 1) * math.tau / 14
    k = r * (1 + 0.16 * _wild(path, 1.3, 3, 5))
    coil = path + a * (k * np.cos(t))[:, None] + b * (k * np.sin(t))[:, None] + 0.03 * _wild(path, 2.1, 2, 7)[:, None] * b
    p.tube(coil, 0.0065, "zinc", 4)
    way = np.gradient(coil, axis=0)
    way /= np.linalg.norm(way, axis=1, keepdims=True)
    spin = np.random.default_rng(4).random(len(coil)) * math.tau
    side = np.cross(way, d)
    side /= np.maximum(np.linalg.norm(side, axis=1, keepdims=True), 1e-6)
    out = np.cos(spin)[:, None] * side + np.sin(spin)[:, None] * np.cross(way, side)
    blade = np.stack([coil - way * 0.030, coil + out * 0.016, coil + way * 0.030, coil - out * 0.016], 1)
    p.add(blade.reshape(-1, 3), np.arange(len(coil) * 4).reshape(-1, 4), "steel #b9bcbd")
    return p


@_part("wire fence", "razor wire fence", "security fence", "tall fence")
def _wire_fence(p, wide=5.2, high=5.6, slats=True):
    """A high fence: steel posts, thin steel slats that caught the light and got bent, a net of wire, and rolls of razor wire on
    top."""
    luck, bays = p.chance, max(1, round(wide / 2.6))
    bay = wide / bays
    for i in range(bays + 1):
        x = -wide / 2 + i * bay
        p.box((x, 0, high / 2), (0.10, 0.12, high), "paint #4a4d50", edge=0.012).box((x, 0, 0.02), (0.30, 0.30, 0.04), "steel", edge=0.006)
        p.box((x, 0.10, high * 0.35), (0.045, 0.06, high * 0.7), "paint #4a4d50", edge=0.004)
        for s in (-1, 1):  # the arms that carry the wire
            p.rod((x, 0, high - 0.03), (x, s * 0.26, high + 0.30), 0.018, "paint #4a4d50", 6)
    z = 0.45
    while slats and z < high - 0.25:
        for i in range(bays):
            if luck.random() < 0.90:
                x0, bow = -wide / 2 + i * bay, luck.gauss(0, 0.012)
                line = np.array([(x0 + bay * t, -0.045 + bow * math.sin(math.pi * t), z + luck.gauss(0, 0.004) + 0.03 * bow * t) for t in np.linspace(0, 1, 7)])
                _strap(p, line, (0, 0.80, 0.60), 0.095, 0.006, luck.choice(["steel #a9acad", "steel #a9acad", "zinc", "paint #c8c8c2"]), 0.002)
        z += luck.choice([0.30, 0.34, 0.38])
    n = int(wide / 0.16)  # the net behind the slats
    for s in (-1, 1):
        for i in range(-int(high / 0.16), n):
            x0, x1 = -wide / 2 + i * 0.16, -wide / 2 + i * 0.16 + high
            a, b = max(x0, -wide / 2), min(x1, wide / 2)
            if b - a > 0.05:
                za, zb = a - x0, b - x0
                q = [(a, 0.05, za), (b, 0.05, zb)] if s > 0 else [(-a, 0.05, za), (-b, 0.05, zb)]
                p.rod(q[0], q[1], 0.0026, "zinc", 3)
    p.rod((-wide / 2, 0, high - 0.05), (wide / 2, 0, high - 0.05), 0.022, "paint #4a4d50", 8)
    _razor(p, [(-wide / 2, 0, high + 0.20), (wide / 2, 0, high + 0.20)], 0.27, 7)
    _razor(p, [(-wide / 2, -0.30, high + 0.06), (wide / 2, -0.30, high + 0.06)], 0.17, 8)


def _fans(p, spots, look, luck, long=(0.75, 1.15), stalk=(0.6, 1.0), blades=26, droop=0.5, spread=250, thin=1.0):
    """Leaves of a fan palm: at the end of a stalk many folded blades spread like a hand, and their tips hang. spots: the foot of
    each leaf, which way it goes, and how much it is tinted. thin: how broad a blade is, 1 when they touch at their middle."""
    verts, faces, tints, n = [], [], [], 0
    rng = np.random.default_rng(luck.randrange(9999))
    steps = np.array([0.0, 0.22, 0.45, 0.68, 0.86, 1.0])
    broad = np.array([0.35, 0.9, 1.0, 0.72, 0.36, 0.04])
    for at, way, tint in spots:
        at, way = np.array(at, float), np.array(way, float)
        way /= np.linalg.norm(way)
        s, l = rng.uniform(*stalk), rng.uniform(*long)
        bend = np.array([0, 0, -1.0]) * 0.20 * s
        hub = at + way * s + bend
        p.tube([at, at + way * s * 0.5 + bend * 0.2, hub], [0.016, 0.011, 0.008], "leaf #7c8038", 5)
        ahead = way + bend * 0.8 / s
        ahead /= np.linalg.norm(ahead)
        right = np.cross(ahead, (0, 0, 1.0))
        right /= max(np.linalg.norm(right), 1e-6)
        up = np.cross(right, ahead)
        a = np.radians(np.linspace(-spread / 2, spread / 2, blades) + rng.normal(0, 2.5, blades))
        d = np.cos(a)[:, None] * ahead + np.sin(a)[:, None] * right + 0.10 * up * np.cos(a)[:, None]
        side = np.cross(d, up)
        size = l * (0.72 + 0.28 * np.cos(a * 0.62)) * rng.uniform(0.85, 1.08, blades)
        w = 1.35 * math.pi * spread / 360 / blades * l * 0.55 * thin
        fall = droop * rng.uniform(0.6, 1.4, blades)
        q = hub + d[:, None] * (size[:, None] * steps[None])[..., None] + np.array([0, 0, -1.0]) * (size[:, None] * fall[:, None] * np.clip(steps - 0.35, 0, 1)[None] ** 1.7)[..., None]
        half = side[:, None] * (w * broad)[None, :, None]
        v = np.stack([q - half, q + up * (w * 0.55 * broad)[None, :, None] * -1.0, q + half], 2)
        m = len(steps)
        b, k = (z.ravel() for z in np.meshgrid(np.arange(blades), np.arange(m - 1), indexing="ij"))
        for e in (0, 1):
            i = n + (b * m + k) * 3 + e
            faces.append(np.stack([i, i + 1, i + 4, i + 3], 1))
        verts.append(v.reshape(-1, 3))
        shade_ = np.broadcast_to(np.asarray(tint, float), (blades * m * 3, 3)) + (rng.normal(0, 0.10, blades)[:, None] * np.ones((1, m * 3))).reshape(-1, 1)
        dry = np.tile(np.repeat(np.clip((steps - 0.75) / 0.25, 0, 1), 3), blades)[:, None] * rng.uniform(0, 0.8) * np.array([0.9, 0.25, -0.35])
        tints.append(shade_ + dry)
        n += len(v.reshape(-1, 3))
    p.add(np.concatenate(verts), np.concatenate(faces), look, True, tint=np.concatenate(tints))
    return p


@_part("palm", "palm tree", "fan palm", "tall palm")
def _palm(p, high=13.0, thick=0.26, skirt=0.35, leaves=46, bend=0.35):
    """A fan palm: a thin trunk with rings below, rough with the stumps of old leaves above (skirt: over which share of it), dry
    leaves that hang under a round crown."""
    luck, seed = p.chance, p.chance.randrange(99)
    n, m = max(20, int(high / 0.16)), 22
    way = luck.uniform(0, 6.28)
    core = lambda z: np.stack([bend * (z / high) ** 2 * math.cos(way) * high * 0.08, bend * (z / high) ** 2 * math.sin(way) * high * 0.08, z], -1)
    z = np.linspace(0, high, n + 1)
    c = core(z)
    a = np.arange(m) * math.tau / m
    r = thick * (0.62 + 0.55 * np.exp(-z / 0.55) + 0.16 * np.exp(-z / 4.0))
    ring = 0.012 * np.abs(np.sin(z * 19 + 0.8 * np.sin(z * 2.3)))
    v = np.stack([c[:, None, 0] + (r - ring)[:, None] * np.cos(a)[None], c[:, None, 1] + (r - ring)[:, None] * np.sin(a)[None], np.repeat(z[:, None], m, 1)], -1).reshape(-1, 3)
    v[:, :2] += 0.014 * _wild(v, 6.0, 3, seed)[:, None]
    i, j = (k.ravel() for k in np.meshgrid(np.arange(n), np.arange(m), indexing="ij"))
    p.add(v, np.stack([i * m + j, i * m + (j + 1) % m, (i + 1) * m + (j + 1) % m, (i + 1) * m + j], 1), "wood #8a7358", True, tint=0.30 * _wild(v * (3, 3, 1), 3.0, 3, seed + 1) - 0.12)
    # stumps of old leaves: short stiff blades that point up and out, one row over the other
    z0 = high * (1 - skirt)
    count = int((high - z0) * 95)
    rng = np.random.default_rng(seed)
    h = z0 + (high - z0) * np.sort(rng.random(count)) ** 0.9
    t = np.arange(count) * 2.39996 + rng.normal(0, 0.25, count)
    out = np.stack([np.cos(t), np.sin(t), 0 * t], 1)
    side = np.stack([-np.sin(t), np.cos(t), 0 * t], 1)
    foot = core(h) + out * (thick * 0.60)
    k = thick / 0.26
    l, w, tilt = rng.uniform(0.08, 0.17, count) * k, rng.uniform(0.026, 0.060, count) * k, rng.uniform(0.15, 1.0, count)
    along = out * np.sin(tilt)[:, None] + np.array([0, 0, 1.0]) * np.cos(tilt)[:, None] + side * rng.normal(0, 0.25, count)[:, None]
    tip, mid_ = foot + along * l[:, None], foot + along * l[:, None] * 0.55 - np.array([0, 0, 0.015])
    q = np.stack([foot - side * w[:, None], foot + side * w[:, None], mid_ - side * w[:, None] * 0.8, mid_ + side * w[:, None] * 0.8, tip - side * w[:, None] * 0.35, tip + side * w[:, None] * 0.35], 1)
    i = np.arange(count)[:, None] * 6
    p.add(q.reshape(-1, 3), np.concatenate([i + [0, 1, 3, 2], i + [2, 3, 5, 4]]), "wood #80603f", False, tint=np.repeat(rng.normal(0.0, 0.25, count)[:, None], 6, 0) * (1, 0.9, 0.8))
    m2 = int(count * 0.8)  # loose fibres
    k = rng.integers(0, count, m2)
    a0 = foot[k] + rng.normal(0, 0.05, (m2, 3))
    b0 = a0 + out[k] * rng.uniform(0.05, 0.20, m2)[:, None] + np.array([0, 0, 1.0]) * rng.uniform(-0.28, 0.14, m2)[:, None]
    s0 = side[k] * 0.004
    p.add(np.stack([a0 - s0, a0 + s0, b0], 1).reshape(-1, 3), np.arange(m2 * 3).reshape(-1, 3), "wood #7d6242")
    top = core(np.array([high]))[0]
    green, dead = [], []
    for k in range(leaves):
        f = (k + 0.5) / leaves
        lift = math.radians(82 - 118 * f)
        t = k * 2.39996 + luck.gauss(0, 0.15)
        d = (math.cos(t) * math.cos(lift), math.sin(t) * math.cos(lift), math.sin(lift))
        tone = np.array([0.10, 0.06, -0.05]) * (1 - f) + np.array([0.25, 0.02, -0.25]) * max(0, f - 0.6) * 2 + luck.gauss(0, 0.08)
        green.append((top + np.array(d) * 0.10 - (0, 0, 0.25 * f), d, tone))
    for k in range(int(leaves * 0.6)):
        t, lift = k * 2.39996, math.radians(-luck.uniform(52, 82))
        d = (math.cos(t) * math.cos(lift), math.sin(t) * math.cos(lift), math.sin(lift))
        dead.append((top + np.array([d[0], d[1], 0]) * 0.14 - (0, 0, luck.uniform(0.25, 1.1)), d, np.zeros(3) + luck.gauss(0, 0.15)))
    _fans(p, green, "leaf #828a45", luck, blades=28, thin=0.62)
    _fans(p, dead, "leaf #9a7c4a", luck, (0.6, 0.95), (0.35, 0.7), 18, 0.35, 150)


@_part("palm bush", "low palm", "palmetto", "yucca")
def _palm_bush(p, high=2.4, leaves=20):
    """A low palm: long stalks come out of the ground on all sides, each with a wide open hand of thin pale leaves."""
    luck, spots = p.chance, []
    for k in range(leaves):
        f = (k + 0.5) / leaves
        lift, t = math.radians(84 - 66 * f + luck.gauss(0, 5)), k * 2.39996 + luck.gauss(0, 0.3)
        d = (math.cos(t) * math.cos(lift), math.sin(t) * math.cos(lift), math.sin(lift))
        spots.append(((luck.gauss(0, 0.14), luck.gauss(0, 0.14), luck.uniform(0.0, 0.18) * high), d, np.array([0.34, 0.26, 0.05]) * luck.uniform(-0.6, 1.1)))
    _fans(p, spots, "leaf #b3ad74", luck, (high * 0.36, high * 0.50), (high * 0.34, high * 0.62), 24, 0.60, 215, 0.42)
    for k in range(7):
        t = luck.uniform(0, 6.28)
        p.tube([(0.12 * math.cos(t), 0.12 * math.sin(t), 0), (0.2 * math.cos(t), 0.2 * math.sin(t), high * luck.uniform(0.12, 0.28))], [0.09, 0.06], "wood #6b4f33", 9)


class _Canvas:
    """A picture that is painted by code: soft shapes on a net of points, x from 0 to `long`, z from 0 to 1. put() hangs it up."""

    def __init__(self, long=3.0, fine=90, top="#e8a13a", foot="#d8431f"):
        self.long, self.n, self.m = long, int(long * fine), fine
        x, z = np.meshgrid(np.linspace(0, long, self.n + 1), np.linspace(0, 1, self.m + 1))
        self.x, self.z = x.ravel(), z.ravel()
        a, b = np.array(rgb(top)[:3]), np.array(rgb(foot)[:3])
        self.c = b + (a - b) * self.z[:, None]
        self.e = 1.1 / fine

    def lay(self, on, color, more=0.0):
        on = np.clip(on, 0, 1)[:, None]
        self.c = self.c * (1 - on) + (np.array(rgb(color)[:3]) * (1 + np.asarray(more).reshape(-1, 1))) * on
        return self

    def edge(self, d, soft=None):
        return np.clip(0.5 - d / (soft or self.e), 0, 1)

    def disc(self, x, z, r, color, soft=None, tall=1.0, lit=0.0):
        """lit: how much rounder it looks: lighter at its upper left."""
        dx, dz = (self.x - x) / r, (self.z - z) / (r * tall)
        return self.lay(self.edge((np.hypot(dx, dz) - 1) * r, soft), color, lit * (-dx * 0.6 + dz * 0.8))

    def ring(self, x, z, r, wide, color):
        return self.lay(self.edge(np.abs(np.hypot(self.x - x, self.z - z) - r) - wide / 2), color)

    def shape(self, points, color, soft=None, lit=0.0):
        q = np.array(points, float)
        a, b = q, np.roll(q, -1, 0)
        s = np.stack([self.x, self.z], 1)
        far = np.full(len(s), 1e9)
        for (x0, z0), (x1, z1) in zip(a, b):
            d = np.array([x1 - x0, z1 - z0])
            t = np.clip(((s[:, 0] - x0) * d[0] + (s[:, 1] - z0) * d[1]) / max(d @ d, 1e-9), 0, 1)
            far = np.minimum(far, np.hypot(s[:, 0] - x0 - t * d[0], s[:, 1] - z0 - t * d[1]))
        far = np.where(_within(s, q), -far, far)
        return self.lay(self.edge(far, soft), color, lit * np.clip(-far / 0.08, 0, 1))

    def line(self, points, wide, color):
        q, s = np.array(points, float), np.stack([self.x, self.z], 1)
        far = np.full(len(s), 1e9)
        for (x0, z0), (x1, z1) in zip(q, q[1:]):
            d = np.array([x1 - x0, z1 - z0])
            t = np.clip(((s[:, 0] - x0) * d[0] + (s[:, 1] - z0) * d[1]) / max(d @ d, 1e-9), 0, 1)
            far = np.minimum(far, np.hypot(s[:, 0] - x0 - t * d[0], s[:, 1] - z0 - t * d[1]))
        return self.lay(self.edge(far - wide / 2), color)

    def haze(self, x, z, r, color, much=1.0):
        return self.lay(np.exp(-((self.x - x) ** 2 + (self.z - z) ** 2) / r ** 2) * much, color)

    def put(self, p, high, at=(0, 0, 0), look="print"):
        """Hangs it up, `high` metres tall, its middle at `at`, looking towards -y."""
        k = self.n + 1
        i = (np.arange(self.m)[:, None] * k + np.arange(self.n)).ravel()
        v = np.stack([(self.x - self.long / 2) * high + at[0], np.zeros(len(self.x)) + at[1], (self.z - 0.5) * high + at[2]], 1)
        if look == "print" and look not in _looks:
            _looks[look] = _print_look()
        p.add(v, np.stack([i, i + 1, i + k + 1, i + k], 1), look, tint=self.c - 1)
        return self


def _print_look(power=0.35):
    """Print on a lit board: the colours on its points, a little light of its own, and a clear smooth front."""
    m = material("#ffffff", roughness=0.35)
    g = _Nodes(m.node_tree)
    s = next(n for n in m.node_tree.nodes if n.type == "BSDF_PRINCIPLED").inputs
    c = g.vector("ADD", g.stored("tint"), (1.0, 1.0, 1.0))
    c = g.shade(c, g.line(g.noise(g.out(g.node("TexCoord"), "Object"), 0.8, 4, 0.65), 0.3, 0.7, 0.82, 1.04))
    g.put(s["Base Color"], c)
    g.put(s["Emission Color"], c)
    s["Emission Strength"].default_value = power
    m["plain"] = True
    return m


_BOARDS = ["noodles", "club", "razor", "loan", "scent", "trip", "shoes", "watch", "tea"]


def _advert(p, wide, high, luck, kind=None, y=0.0):
    """A printed advert for something that does not exist, in the middle of the place given, looking towards -y."""
    kind, l = kind or luck.choice(_BOARDS), wide / high
    t = lambda words, x, z, size, color, style="heavy", w=None, align=0, slant=False: _letters(p, words, ((x - l / 2) * high, y - 0.006, (z - 0.5) * high), size * high, "sign " + color, style, (w or l) * high, thick=0.0, align=align)
    c = None
    if kind == "noodles":  # a bowl from above, on dark wood
        c = _Canvas(l, 90, "#2a1510", "#170c0a")
        for i in range(7):
            c.lay(np.abs(np.mod(c.z * 7 + i * 0.1, 1) - 0.5) < 0.03, "#0c0605")
        c.disc(l * 0.36, 0.42, 0.62, "#120d0c", 0.10).disc(l * 0.36, 0.46, 0.55, "#d9d2c2", lit=0.10).disc(l * 0.36, 0.46, 0.49, "#a8351c", lit=0.12).disc(l * 0.36, 0.46, 0.455, "#c9781f", lit=0.16)
        for i in range(34):  # noodles
            a, r = i * 2.4, 0.05 + 0.34 * (i / 34) ** 0.6
            q = [(l * 0.36 + r * math.cos(a + k * 0.35) + 0.02 * math.sin(k + i), 0.44 + r * math.sin(a + k * 0.35)) for k in range(6)]
            c.line(q, 0.030, "#8f5a14").line(q, 0.018, "#f0c868" if i % 3 else "#e2b04c")
        for x, z in ((0.26, 0.62), (0.47, 0.60)):
            c.disc(l * 0.36 + (x - 0.36) * 1.6, z, 0.135, "#f3ece0", lit=0.1, tall=0.8).disc(l * 0.36 + (x - 0.36) * 1.6, z, 0.075, "#e8861c", lit=0.25, tall=0.85)
        for i in range(26):
            a = i * 2.4
            c.disc(l * 0.36 + 0.36 * math.cos(a) * (0.4 + i / 45), 0.30 + 0.14 * math.sin(a), 0.020, ["#4f9a35", "#86c04a", "#2f6b22"][i % 3])
        for i in range(4):
            c.disc(l * 0.36 - 0.24 + i * 0.12, 0.26 - 0.03 * (i % 2), 0.075, "#8f3a22", lit=0.3, tall=0.7).disc(l * 0.36 - 0.25 + i * 0.12, 0.27 - 0.03 * (i % 2), 0.045, "#c4694a", tall=0.6)
        c.put(p, high, (0, y, 0))
        t(luck.choice(["HOT BOWL", "SLURP", "BIG RAMEN"]), l * 0.80, 0.66, 0.24, "#f3e6c8", w=l * 0.38)
        t("from 5 to 5", l * 0.80, 0.44, 0.10, "#f0a53a", "slant", l * 0.34)
        t("99", l * 0.83, 0.20, 0.22, "#e84a2a", w=l * 0.2)
    elif kind == "club":  # evening light, and two people who are only a shadow
        c = _Canvas(l, 90, "#f2a51c", "#b8330e")
        c.haze(l * 0.62, 0.95, 0.8, "#ffd873", 0.9).haze(l * 0.95, 0.2, 0.5, "#5a1230", 0.8)
        for x, k, s in ((0.62, 1.0, 1), (0.74, 0.92, -1)):
            q = [(0.0, -0.1), (0.02, 0.30 * k), (0.10, 0.42 * k), (0.24, 0.47 * k), (0.265, 0.55 * k), (0.225, 0.66 * k), (0.25, 0.80 * k), (0.33, 0.86 * k), (0.41, 0.80 * k), (0.43, 0.66 * k), (0.385, 0.55 * k), (0.41, 0.47 * k), (0.54, 0.40 * k), (0.60, 0.25 * k), (0.62, -0.1)]
            c.shape([(l * x + s * (a - 0.3) * 0.95, b) for a, b in q], "#241030" if s > 0 else "#38123a", 0.02, 0.5)
        c.put(p, high, (0, y, 0))
        t(luck.choice(["Velour", "Amber", "Nocturne"]), l * 0.19, 0.66, 0.30, "#4a1a78", "script", l * 0.32)
        t("SLOW DOWN.  STAY LATE.", l * 0.48, 0.32, 0.085, "#fff2dc", "narrow", l * 0.52)
    elif kind == "razor":  # a machine on a clear ground, and a round mirror
        c = _Canvas(l, 90, "#0d7f96", "#0a5670")
        c.haze(l * 0.32, 0.55, 0.55, "#35b6c4", 0.7)
        a, b = np.array([l * 0.20, 0.20]), np.array([l * 0.47, 0.74])
        d = (b - a) / np.linalg.norm(b - a)
        n = np.array([-d[1], d[0]])
        body = lambda u, w: tuple(a + (b - a) * u + n * w)
        c.shape([body(0.0, 0.05), body(0.1, 0.085), body(0.45, 0.075), body(0.62, 0.045), body(0.62, -0.045), body(0.45, -0.075), body(0.1, -0.085), body(0.0, -0.05)], "#dfe9ea", lit=0.25)
        c.shape([body(0.10, 0.045), body(0.36, 0.040), body(0.36, -0.040), body(0.10, -0.045)], "#1a8f9c", lit=0.3).disc(*body(0.24, 0.0), 0.030, "#f2f6f4").shape([body(0.62, 0.030), body(0.90, 0.022), body(0.90, -0.022), body(0.62, -0.030)], "#b9c6c8")
        c.shape([body(0.88, 0.085), body(1.02, 0.085), body(1.02, -0.085), body(0.88, -0.085)], "#f2f5f4", lit=0.2)
        c.disc(l * 0.77, 0.50, 0.46, "#e9efec").disc(l * 0.77, 0.50, 0.42, "#86a8ae", lit=0.2)
        c.shape([(l * 0.77 - 0.30, 0.12), (l * 0.77 - 0.13, 0.30), (l * 0.77 - 0.115, 0.46), (l * 0.77 - 0.16, 0.62), (l * 0.77 - 0.11, 0.79), (l * 0.77 + 0.04, 0.85), (l * 0.77 + 0.17, 0.76), (l * 0.77 + 0.18, 0.56), (l * 0.77 + 0.12, 0.42), (l * 0.77 + 0.13, 0.28), (l * 0.77 + 0.30, 0.13)], "#c98f6a", 0.012, 0.25)
        c.shape([(l * 0.77 - 0.17, 0.60), (l * 0.77 - 0.12, 0.82), (l * 0.77 + 0.05, 0.90), (l * 0.77 + 0.21, 0.80), (l * 0.77 + 0.20, 0.55), (l * 0.77 + 0.13, 0.71), (l * 0.77 - 0.03, 0.75)], "#2a1a14", 0.012)
        c.shape([(l * 0.77 - 0.12, 0.40), (l * 0.77 + 0.13, 0.42), (l * 0.77 + 0.10, 0.31), (l * 0.77 - 0.01, 0.26), (l * 0.77 - 0.11, 0.31)], "#f4f4ef", 0.02)
        c.put(p, high, (0, y, 0))
        t("SMOOTHER", 0.10, 0.86, 0.105, "#eef6f4", "heavy", l * 0.40, -1)
        t("BY MONDAY", 0.10, 0.72, 0.105, "#eef6f4", "heavy", l * 0.40, -1)
        t("GLIDE 9", 0.10, 0.60, 0.060, "#f0c13a", "heavy", l * 0.30, -1)
    elif kind == "loan":  # a red car over a road
        c = _Canvas(l, 90, "#0b6f86", "#04323f")
        c.haze(l * 0.55, 0.62, 0.6, "#2fb3bd", 0.8).lay(c.edge(c.z - 0.24), "#0a1a20").lay(np.abs(c.z - 0.235) < 0.006, "#6fd0d2")
        q = [(0.10, 0.22), (0.12, 0.36), (0.30, 0.42), (0.62, 0.45), (0.86, 0.63), (1.28, 0.655), (1.62, 0.47), (1.88, 0.44), (1.97, 0.34), (1.95, 0.22)]
        k = l * 0.80 / 2.05
        c.shape([(l * 0.10 + x * k, z) for x, z in q], "#b3201c", lit=0.6)
        c.shape([(l * 0.10 + x * k, z) for x, z in ((0.74, 0.465), (0.90, 0.60), (1.24, 0.62), (1.45, 0.48))], "#0c2026", lit=1.5)
        for x in (0.46, 1.60):
            c.disc(l * 0.10 + x * k, 0.235, 0.115, "#0a0c0e").disc(l * 0.10 + x * k, 0.235, 0.070, "#aab4b8", lit=0.4).disc(l * 0.10 + x * k, 0.235, 0.022, "#1a1c1e")
        c.line([(l * 0.10 + 0.14 * k, 0.375), (l * 0.10 + 0.34 * k, 0.40)], 0.020, "#fff0d0").line([(l * 0.10 + 0.4 * k, 0.33), (l * 0.10 + 1.8 * k, 0.345)], 0.008, "#ff8a7a")
        c.put(p, high, (0, y, 0))
        t("YOU ALREADY DRIVE IT.", l * 0.5, 0.86, 0.105, "#eef7f4", "slant", l * 0.86)
    elif kind == "scent":
        c = _Canvas(l, 90, "#e9c9b8", "#c98a86")
        c.haze(l * 0.30, 0.6, 0.5, "#fff0e2", 0.9)
        x = l * 0.30
        c.disc(x + 0.05, 0.10, 0.26, "#8f5a5c", 0.12, 0.22).shape([(x - 0.17, 0.12), (x - 0.19, 0.56), (x - 0.10, 0.66), (x + 0.10, 0.66), (x + 0.19, 0.56), (x + 0.17, 0.12)], "#b5565e", lit=0.5).shape([(x - 0.14, 0.15), (x - 0.155, 0.42), (x + 0.155, 0.42), (x + 0.14, 0.15)], "#e08a7a", lit=0.4)
        c.shape([(x - 0.06, 0.66), (x - 0.06, 0.74), (x + 0.06, 0.74), (x + 0.06, 0.66)], "#c9a45a", lit=0.5).shape([(x - 0.085, 0.74), (x - 0.085, 0.90), (x + 0.085, 0.90), (x + 0.085, 0.74)], "#2a1a20", lit=0.8)
        c.put(p, high, (0, y, 0))
        t(luck.choice(["Mira", "Osmia", "Lune Noire"]), l * 0.70, 0.60, 0.26, "#5a1f2c", "thin", l * 0.48)
        t("EAU DE NUIT", l * 0.70, 0.36, 0.070, "#5a1f2c", "narrow", l * 0.4)
    elif kind == "trip":  # the sun over the sea
        c = _Canvas(l, 90, "#e9683a", "#f6c65c")
        c.disc(l * 0.68, 0.46, 0.26, "#fff0b0")
        c.lay(c.edge(c.z - 0.36), "#1c4f6c").lay((c.z < 0.36) * (np.abs(c.x - l * 0.68) < 0.05 + (0.36 - c.z) * 0.5) * (np.sin(c.z * 120 + 2 * np.sin(c.x * 30)) > 0.1), "#f2c27a")
        c.shape([(0, 0.36), (l * 0.10, 0.50), (l * 0.18, 0.46), (l * 0.30, 0.64), (l * 0.38, 0.52), (l * 0.50, 0.36)], "#5a2f4a", lit=0.3)
        c.put(p, high, (0, y, 0))
        t("SOUTH", l * 0.30, 0.78, 0.22, "#fff4dc", "heavy", l * 0.5)
        t("9 HOURS FROM HERE", l * 0.30, 0.13, 0.080, "#fff4dc", "narrow", l * 0.5)
    elif kind == "shoes":
        c = _Canvas(l, 90, "#e8e4da", "#cfc8b8")
        c.disc(l * 0.60, 0.45, 0.42, "#e23a2a")
        q = [(0.0, 0.10), (0.0, 0.18), (0.05, 0.42), (0.20, 0.50), (0.32, 0.46), (0.50, 0.30), (0.78, 0.24), (0.86, 0.16), (0.84, 0.10)]
        c.shape([(l * 0.60 - 0.46 + x * 1.05, z + 0.14) for x, z in q], "#1c1e24", lit=0.8).shape([(l * 0.60 - 0.48 + x * 1.09, z) for x, z in ((0.0, 0.19), (0.0, 0.26), (0.85, 0.26), (0.88, 0.19))], "#f4f1e8")
        c.line([(l * 0.60 - 0.35, 0.33), (l * 0.60 - 0.12, 0.36), (l * 0.60 + 0.12, 0.47)], 0.035, "#f4f1e8")
        for i in range(4):
            c.line([(l * 0.60 - 0.12 + i * 0.055, 0.58 - i * 0.045), (l * 0.60 - 0.04 + i * 0.055, 0.60 - i * 0.045)], 0.014, "#f4f1e8")
        c.put(p, high, (0, y, 0))
        t("RUN", l * 0.16, 0.62, 0.34, "#1c1e24", "heavy", l * 0.28)
        t("ANYWAY", l * 0.16, 0.30, 0.13, "#e23a2a", "heavy", l * 0.28)
    elif kind == "watch":
        c = _Canvas(l, 90, "#15181d", "#07080a")
        x = l * 0.74
        c.haze(x, 0.5, 0.6, "#2f4a5c", 0.8).shape([(x - 0.17, -0.1), (x - 0.13, 0.22), (x - 0.13, 0.78), (x - 0.17, 1.1), (x + 0.17, 1.1), (x + 0.13, 0.78), (x + 0.13, 0.22), (x + 0.17, -0.1)], "#6b3a22", lit=0.4)
        c.disc(x, 0.5, 0.33, "#b9b4a8", lit=0.4).disc(x, 0.5, 0.285, "#10202c", lit=0.6)
        for i in range(12):
            a = i * math.tau / 12
            c.line([(x + 0.22 * math.sin(a), 0.5 + 0.22 * math.cos(a)), (x + 0.26 * math.sin(a), 0.5 + 0.26 * math.cos(a))], 0.014, "#e8dfc8")
        c.line([(x, 0.5), (x - 0.10, 0.62)], 0.020, "#e8dfc8").line([(x, 0.5), (x + 0.13, 0.66)], 0.013, "#e8dfc8").disc(x, 0.5, 0.018, "#d8a13a")
        c.put(p, high, (0, y, 0))
        t("TIME IS", l * 0.28, 0.66, 0.17, "#e8dfc8", "roman", l * 0.44)
        t("NOT MONEY", l * 0.28, 0.42, 0.17, "#e8dfc8", "roman", l * 0.44)
        t("HALLER 1911", l * 0.28, 0.16, 0.06, "#c79a4a", "narrow", l * 0.4)
    else:  # tea
        c = _Canvas(l, 90, "#a9c46a", "#5f8f3a")
        for i in range(9):
            a = i * 0.7
            c.shape([(l * 0.78 + 0.05 * math.cos(a), 0.45 + 0.05 * math.sin(a)), (l * 0.78 + 0.30 * math.cos(a + 0.25), 0.45 + 0.30 * math.sin(a + 0.25)), (l * 0.78 + 0.46 * math.cos(a), 0.45 + 0.46 * math.sin(a)), (l * 0.78 + 0.30 * math.cos(a - 0.25), 0.45 + 0.30 * math.sin(a - 0.25))], ["#3f6f22", "#4f8a2c", "#79a83c"][i % 3], lit=0.5)
        c.disc(l * 0.78, 0.40, 0.21, "#efe9d8", lit=0.2).disc(l * 0.78, 0.40, 0.165, "#b5852a", lit=0.4)
        c.put(p, high, (0, y, 0))
        p.text("お茶", ((0.30 - 0.5) * l * high, y - 0.006, 0.10 * high), 0.36 * high, "sign #fbf7e6", 0.002, wide=l * high * 0.46)
        t("cold. green. now.", l * 0.30, 0.22, 0.085, "#24401a", "slant", l * 0.46)
    return kind


@_part("billboard", "ad board", "advertising board", "hoarding")
def _billboard(p, wide=6.0, high=2.1, advert=None, legs=0.0, second=None):
    """A big printed board in a steel box with lamps under it. advert: noodles, club, razor, loan, scent, trip, shoes, watch or
    tea. legs: stands on posts this high. second: a smaller board under it with this advert. The board's foot is at z = 0 without
    legs."""
    luck, z = p.chance, legs + (high * 0.62 if second else 0.0) + high / 2
    p.box((0, 0.16, z), (wide + 0.26, 0.34, high + 0.26), "paint #232a34", edge=0.03).frame((0, -0.02, z), (wide + 0.24, high + 0.24), 0.10, 0.10, "paint #2a2140")
    p.box((0, -0.020, z), (wide + 0.02, 0.012, high + 0.02), "plastic #c9c6bb", edge=0.002)
    p.here((0, 0, z))
    _advert(p, wide, high, luck, advert, -0.030)
    p.back()
    p.box((0, -0.05, z - high / 2 - 0.22), (wide + 0.5, 0.75, 0.16), "paint #4b5a68", edge=0.02)
    for i in range(int(wide / 1.5)):
        x = -wide / 2 + (i + 0.5) * wide / int(wide / 1.5)
        p.box((x, -0.36, z - high / 2 - 0.10), (0.34, 0.14, 0.10), "dark", (28, 0, 0), 0.012)
    if second:
        q = z - high / 2 - high * 0.31 - 0.18
        p.box((0, 0.14, q), (wide * 0.92, 0.28, high * 0.52), "paint #1c2027", edge=0.02).here((0, 0, q))
        _advert(p, wide * 0.88, high * 0.46, luck, second, -0.008)
        p.back()
    if legs:
        for s in (-1, 1):
            p.box((s * wide * 0.38, 0.30, z / 2), (0.24, 0.24, z), "paint #232a34", edge=0.02).box((s * wide * 0.38, 0.30, 0.03), (0.6, 0.6, 0.06), "steel", edge=0.01)


@_part("billboard tower", "advertising tower", "ad tower", "tower of billboards")
def _billboard_tower(p, levels=3, first=7.4, step=5.0, wide=6.2, adverts=None):
    """A thick steel column with a printed board on every level, each on a shelf that braces hold, and a blue pipe mast beside it
    with arms, a dish and boxes. The boards look towards -y, narrow ones to the right."""
    luck, high, ochre, blue = p.chance, first + step * levels + 3.0, "paint #a8621a", "paint #23456f"
    r = 0.95
    ring = [(r, -r * 0.55), (r, r * 0.55), (r * 0.55, r), (-r * 0.55, r), (-r, r * 0.55), (-r, -r * 0.55), (-r * 0.55, -r), (r * 0.55, -r)]
    v = np.array([(x, y, z) for z in (0.0, high) for x, y in ring])
    p.add(v, [(k, (k + 1) % 8, (k + 1) % 8 + 8, k + 8) for k in range(8)] + [tuple(range(8, 16))], ochre)
    for z in np.arange(1.2, high, 2.45):  # plates welded over each other, with bolts
        for k in (6, 0):
            a, b = np.array(ring[k]), np.array(ring[(k + 1) % 8])
            n = np.array([b[1] - a[1], a[0] - b[0]]) / np.linalg.norm(b - a)
            m, turn = (a + b) / 2 + n * 0.012, math.degrees(math.atan2(b[1] - a[1], b[0] - a[0]))
            p.here((m[0], m[1], z), (0, 0, turn)).box((0, 0, 0), (np.linalg.norm(b - a) * 0.94, 0.024, 0.20), ochre, edge=0.006)
            p.bolts([(x, -0.014, e) for x in np.linspace(-0.42, 0.42, 6) * np.linalg.norm(b - a) for e in (-0.06, 0.06)], 0.020)
            p.back()
    p.box((-0.34, -r - 0.05, high / 2), (0.13, 0.10, high), blue, edge=0.02).box((0.30, -r - 0.03, high / 2), (0.26, 0.05, high), "paint #6b3f12", edge=0.01)
    adverts = adverts or luck.sample(_BOARDS, min(levels, len(_BOARDS)))
    for i in range(levels):
        z = first + i * step
        lean = luck.uniform(-4, 4)
        p.here((-1.0, -r - 1.05, z), (0, 0, lean))
        _KIT["billboard"](p, wide, wide / 3.05, adverts[i % len(adverts)])
        p.back()
        p.here((wide / 2 - 0.35, -0.6, z), (0, 0, 78))
        _KIT["billboard"](p, 2.4, wide / 3.05, luck.choice(_BOARDS))
        p.back()
        for s in (-1, 1):  # braces from the column out to the shelf
            for x, d in ((s * 1.9 - 0.6, -1.5), (s * 2.6 - 0.6, -1.3)):
                p.tube([(s * 0.75, -0.8, z - 1.75), (x, d, z - 0.36)], 0.11, ochre, 4)
            q = np.array([(s * 0.9, -0.9, z - 1.5), (s * 2.7 - 0.6, -1.7, z - 0.32), (s * 0.9, -1.7, z - 0.32)])
            p.add(np.vstack([q, q + (0, 0.05, 0)]), [(0, 1, 2), (5, 4, 3), (0, 3, 4, 1), (1, 4, 5, 2), (2, 5, 3, 0)], "paint #7a4714")
        p.box((-0.6, -0.95, z - 0.40), (wide + 0.8, 1.7, 0.16), "paint #3d4a57", edge=0.02)
        _many(p, [(-0.6 - wide / 2 + (k + 0.5) * 0.45, -1.80, z - 0.42) for k in range(int(wide / 0.45))], (0.20, 0.06, 0.10), "dark")
    x = wide / 2 + 1.2  # the mast
    p.round([(0.19, 0), (0.19, high + 6)], (x, 0.2, 0), blue, None, 18)
    for z in np.arange(2.6, high + 5, 3.1):
        p.round([(0.23, -0.09), (0.23, 0.09)], (x, 0.2, z), blue, None, 18)
    for i in range(levels):
        z = first + i * step - 0.62 + step * 0.5
        p.box((x / 2 + 0.3, 0.2, z), (x - 0.6, 0.30, 0.34), blue, edge=0.03).round([(0.32, -0.22), (0.32, 0.22), (0.20, 0.24)], (x, 0.2, z), blue, None, 18)
        p.tube(_hang((x - 0.2, 0.0, z - 0.1), (1.0, -0.9, z - 1.2), 0.5), 0.03, "rubber", 6)
    p.box((x + 0.05, -0.15, first - 1.0), (0.85, 0.45, 0.75), "paint #2c4a3f", edge=0.03)
    p.here((x + 0.5, -0.5, first - 0.3), (0, 0, 40), 1.4)
    _KIT["satellite dish"](p)
    p.back()
    p.box((0, 0, 0.35), (3.2, 3.2, 0.7), "concrete", edge=0.05)


@_part("storage tank", "big tank", "gas tank on the ground", "round tank")
def _storage_tank(p, radius=2.5, high=3.6, strap="#23456f"):
    """A big round tank of dull steel with a flat dome, held by painted straps, with a ladder, pipes and a valve."""
    luck = p.chance
    line = [(radius, 0.35), (radius, high - 0.35), (radius * 0.97, high - 0.12), (radius * 0.86, high + 0.14), (radius * 0.60, high + 0.36), (radius * 0.30, high + 0.46), (0, high + 0.49)]
    p.round([(0, 0.35)] + line, (0, 0, 0), "steel #8d9093", None, 72)
    for z in np.arange(1.0, high - 0.3, 0.85):
        p.hoop((0, 0, z), radius + 0.002, 0.012, "steel #6f7275", "z", 72, 5)
    p.round([(radius + 0.004, high * 0.52), (radius + 0.05, high * 0.52), (radius + 0.05, high * 0.52 + 0.24), (radius + 0.004, high * 0.52 + 0.24)], (0, 0, 0), "paint " + strap, None, 72, open=True)
    for k in range(6):
        a = k * math.tau / 6 + 0.3
        c, s = math.cos(a), math.sin(a)
        q = [(c * (r + 0.05), s * (r + 0.05), z) for r, z in [(radius, 0.1)] + line[:-1]]
        _strap(p, q, (-s, c, 0), 0.26, 0.05, "paint " + strap, 0.01)
        p.box((c * (radius + 0.16), s * (radius + 0.16), 0.24), (0.5, 0.36, 0.48), "concrete", (0, 0, math.degrees(a)), 0.03)
    p.round([(0.42, high + 0.40), (0.42, high + 0.62), (0.36, high + 0.66), (0, high + 0.66)], (0, 0, 0), "paint " + strap, None, 28)
    for s in (-1, 1):
        p.rod((s * 0.22, -radius - 0.16, 0.1), (s * 0.22, -radius - 0.16, high + 0.5), 0.022, "zinc")
    _many(p, [(0, -radius - 0.16, z) for z in np.arange(0.3, high + 0.4, 0.29)], (0.44, 0.03, 0.03), "zinc")
    p.bent([(radius * 0.6, -radius * 0.9, 0.0), (radius * 0.6, -radius * 0.9, 0.75), (radius * 0.6, -radius * 0.70, 0.75)], 0.10, "rust", 14, 0.18).hoop((radius * 0.6, -radius * 0.9 - 0.14, 0.45), 0.16, 0.016, "paint #a33124", "y", 24, 6)


@_part("light bar", "modern street light", "highway light", "t light")
def _light_bar(p, high=6.2, arm=4.6, color="#e0701c", both=True, power=0):
    """A dark steel post with one or two long flat arms in a bright colour, whose undersides are lamps. The arms run along x."""
    p.box((0, 0, high / 2), (0.24, 0.30, high), "paint #22262b", edge=0.03).box((0, 0, 0.45), (0.44, 0.50, 0.9), "paint #22262b", edge=0.05).box((0, 0, 0.03), (0.75, 0.75, 0.06), "steel", edge=0.01)
    p.box((0, -0.17, 1.55), (0.20, 0.04, 0.42), "steel #5d6266", edge=0.008)
    for s in (-1, 1) if both else (-1,):
        z = high + 0.10
        ends = [(s * 0.10, z + 0.02), (s * arm, z + arm * 0.10)]
        turn = math.degrees(math.atan2(ends[1][1] - ends[0][1], abs(ends[1][0] - ends[0][0]))) * -s
        c = ((ends[0][0] + ends[1][0]) / 2, 0, (ends[0][1] + ends[1][1]) / 2)
        p.box(c, (arm, 0.36, 0.24), "paint " + color, (0, turn, 0), 0.04).box((c[0], 0, c[2] - 0.125), (arm * 0.94, 0.15, 0.02), "glow #fff1d6 %g" % (6 if power else 1.4), (0, turn, 0), 0.004)
        _many(p, [(s * (0.3 + k * 0.24), 0, z - 0.115 + (0.3 + k * 0.24) * 0.10) for k in range(int((arm - 0.4) / 0.24))], (0.02, 0.17, 0.035), "dark")
        p.box((s * arm, 0, ends[1][1]), (0.10, 0.39, 0.27), "paint " + color, (0, turn, 0), 0.03)
        p.tube([(s * 0.1, 0, high * 0.86), (s * arm * 0.30, 0, z + arm * 0.02)], 0.035, "paint #22262b", 6)
        if power:
            p.lamp((s * arm * 0.55, 0, z - 0.15), power, "#fff1d6", arm * 0.8, 0.25, (s * arm * 0.55, 0, 0))


@_part("flood lamp", "square street light", "flood light", "post with a flood light")
def _flood_lamp(p, high=6.0, color="#e0701c", lit=2.0, head=0.62):
    """A thin dark post with one square lamp head of many small lamps, tilted to the ground in front of it."""
    p.box((0, 0, high / 2), (0.15, 0.15, high), "paint #1d2024", edge=0.02).box((0, 0, 0.35), (0.30, 0.30, 0.7), "paint #1d2024", edge=0.03)
    p.here((0, -0.18, high + 0.18), (26, 0, 0), head / 0.62)
    p.box((0, 0.05, 0), (0.62, 0.20, 0.78), "paint " + color, edge=0.04).box((0, 0.20, 0.0), (0.34, 0.14, 0.44), "paint " + color, edge=0.03)
    for i in range(4):
        for j in range(3):
            p.box((-0.165 + j * 0.165, -0.055, -0.24 + i * 0.16), (0.145, 0.02, 0.14), "glow #f3f6f4 %g" % lit, edge=0.006)
    p.back().box((0, -0.05, high + 0.02), (0.20, 0.34, 0.16), "paint " + color, edge=0.03)


@_part("locker", "street cabinet", "portable cabin", "toilet cabin", "phone booth")
def _locker(p, wide=1.25, high=2.35, color="#c4301f", deep=1.2):
    """A cabin on the pavement: a pale metal frame with rounded corners, a coloured door panel, vents, a lock and a small roof."""
    luck, pale = p.chance, "paint #dcddd7"
    p.box((0, deep / 2, high / 2 + 0.06), (wide, deep, high - 0.12), pale, edge=0.05).box((0, deep / 2, 0.05), (wide - 0.08, deep - 0.08, 0.10), "dark", edge=0.01).box((0, deep / 2, high + 0.03), (wide - 0.12, deep - 0.1, 0.10), "paint #6d7072", edge=0.03)
    p.box((0, -0.008, high * 0.36), (wide - 0.26, 0.03, high * 0.50), "paint " + color, edge=0.012).box((0, -0.006, high * 0.79), (wide - 0.26, 0.026, high * 0.27), "paint #a9aaa6", edge=0.012)
    for i in range(6):
        p.box((0, -0.022, high * 0.70 + i * 0.045), (wide * 0.42, 0.012, 0.014), "black", (30, 0, 0), 0.002)
    p.box((wide * 0.31, -0.035, high * 0.47), (0.05, 0.04, 0.20), "steel", edge=0.01).box((-wide * 0.18, -0.026, high * 0.50), (0.16, 0.012, 0.22), "sign #d9d4c4", edge=0.004)
    _letters(p, luck.choice(["WC 24", "POWER", "CITY 7", "DATA"]), (-wide * 0.18, -0.0335, high * 0.52), 0.05, "sign #2a2c30", "heavy", 0.13)
    _letters(p, luck.choice(["PRESS TO OPEN", "OUT OF ORDER", "1 COIN"]), (0, -0.0245, high * 0.20), 0.055, "sign #e0dacb", "narrow", wide * 0.5)
    for s in (-1, 1):
        p.box((s * (wide / 2 - 0.05), -0.004, high / 2 + 0.06), (0.05, 0.03, high - 0.2), "paint #8b8d8a", edge=0.01)
        p.bolts([(s * (wide / 2 - 0.05), -0.020, z) for z in (0.25, high - 0.12)], 0.010)


def _city_look(color="#5b6670", rough=0.75):
    """A wall of a very big house: painted concrete and metal, streaked by rain, no fine dirt, as it is seen from far away."""
    m = material(color, roughness=rough)
    g = _Nodes(m.node_tree)
    s = next(n for n in m.node_tree.nodes if n.type == "BSDF_PRINCIPLED").inputs
    at = g.out(g.node("TexCoord"), "Object")
    x, y, z = g.xyz(at)
    streak = g.noise(g.join(x * 0.9, y * 0.9, z * 0.05), 1.0, 4, 0.62)
    big, fine = g.noise(at, 0.06, 4, 0.6), g.noise(at, 0.8, 4, 0.6)
    c = g.vector("MULTIPLY", rgb(color)[:3], g.vector("ADD", g.stored("tint"), (1.0, 1.0, 1.0)))
    g.put(s["Base Color"], g.shade(c, g.line(streak, 0.3, 0.7, 0.70, 1.14) * g.line(big, 0.3, 0.7, 0.86, 1.12) * g.line(fine, 0.3, 0.7, 0.90, 1.08)))
    s["Specular IOR Level"].default_value = 0.35
    m["plain"] = True
    return m


def _far_panes(power=1.0):
    """Many windows in one: dark glass that mirrors the sky, and light behind some of them (the mark 'shine'), broken up by what
    stands in the rooms."""
    m = material("#0e1a22", roughness=0.12)
    g = _Nodes(m.node_tree)
    s = next(n for n in m.node_tree.nodes if n.type == "BSDF_PRINCIPLED").inputs
    at = g.out(g.node("TexCoord"), "Object")
    lamp = g.line(g.noise(at, 1.6, 3, 0.7), 0.32, 0.68, 0.25, 1.35)
    g.put(s["Base Color"], g.vector("MULTIPLY", rgb("#0e1a22")[:3], g.vector("ADD", g.stored("tint"), (1.0, 1.0, 1.0))))
    g.put(s["Emission Color"], g.stored("shine"))
    g.put(s["Emission Strength"], lamp * power)
    m.cycles.emission_sampling = "NONE"
    s["Specular IOR Level"].default_value = 0.55
    m["plain"] = True
    return m


def _city(p, tone):
    """The look of a big wall in one tone, made when it is first asked for."""
    name = "wall of the city " + tone
    if name not in _looks:
        _looks[name] = _city_look(tone)
    if "far panes" not in _looks:
        _looks["far panes"] = _far_panes()
    return name


def _wall(p, kind, w, h, luck, tone="#566370", lit=0.35, storey=1.9, bay=1.9, trim="#e09a48", warm="#e8d79a"):
    """One wall of a big house, w wide and h high, its foot in the middle of the place given, looking towards -y.
    kind: windows, fins, ribs, plates, bands, truss or plain, or several beside each other: [("plates", 0.2), ("windows", 0.8)].
    lit: the share of rooms with light."""
    if not isinstance(kind, str):
        whole, x = sum(k[1] for k in kind), -w / 2
        for one, share in kind:
            much = share / whole * w
            p.here((x + much / 2, 0, 0))
            _wall(p, one, much, h, luck, tone, lit, storey, bay, trim, warm)
            p.back()
            x += much
        return p
    rng = np.random.default_rng(luck.randrange(99999))
    body, edge = _city(p, tone), _city(p, trim)
    if w < 0.8 or kind == "plain":
        return _many(p, [(0, 0.15, h / 2)], (w, 0.3, h), body)

    def panes(x, z, pw, ph, y, share=lit):
        """Windows as single sheets, some with light behind."""
        n = len(x)
        v = np.stack([np.stack([x + a * pw / 2, np.full(n, y), z + b * ph / 2], 1) for a, b in ((-1, -1), (1, -1), (1, 1), (-1, 1))], 1).reshape(-1, 3)
        floor = np.round(z / storey).astype(int)
        busy = rng.random(floor.max() + 2)[floor]
        on = rng.random(n) < share * (0.35 + 1.3 * busy)
        c = np.array(rgb(warm)[:3]) * rng.uniform(0.30, 0.72, n)[:, None] * np.where(rng.random(n)[:, None] < 0.18, [0.75, 1.05, 1.35], [1.0, 1.0, 1.0]) * on[:, None]
        c = c + np.array([0.026, 0.050, 0.066]) * rng.uniform(0.5, 1.4, n)[:, None]  # the sky stands in every pane
        p.add(v, np.arange(n * 4).reshape(-1, 4), "far panes", shine=np.repeat(c, 4, 0), tint=np.repeat(rng.normal(0, 0.35, n)[:, None] * np.ones(3), 4, 0))
    m = max(1, round(h / storey))
    sh = h / m
    level = (np.arange(m) + 0.5) * sh
    p.add(np.array([(-w / 2, 0.75, 0), (w / 2, 0.75, 0), (w / 2, 0.75, h), (-w / 2, 0.75, h)]), [(0, 1, 2, 3)], "black")
    if kind == "windows":
        n = max(1, round(w / bay))
        bw = w / n
        at = -w / 2 + (np.arange(n) + 0.5) * bw
        x, z = (k.ravel() for k in np.meshgrid(at, level))
        t = min(0.62, 0.20 * sh)
        panes(x, z, bw - 0.14, sh - t - 0.04, 0.38)
        line = np.arange(m + 1) * sh
        _many(p, np.stack([0 * line, 0 * line + 0.22, line], 1), (w, 0.56, t), body, rng.normal(0, 0.05, m + 1)[:, None])
        _many(p, np.stack([0 * level, 0 * level + 0.30, level - sh * 0.16], 1), (w, 0.10, min(0.09, 0.035 * sh)), body)
        post = -w / 2 + np.arange(n + 1) * bw
        _many(p, np.stack([post, 0 * post + 0.24, 0 * post + h / 2], 1), (0.14, 0.44, h), body)
        strong = post[:: max(3, n // 3)]
        _many(p, np.stack([strong, 0 * strong + 0.10, 0 * strong + h / 2], 1), (0.42, 0.62, h), body, -0.10)
        k = int(n * m * 0.05)
        i, j = rng.integers(0, n, k), rng.integers(0, m, k)
        _many(p, np.stack([at[i], 0 * i - 0.10, level[j] - sh * 0.36], 1), (bw * 0.6, 0.45, min(0.62, 0.35 * sh)), body, rng.normal(0.05, 0.15, k)[:, None])
    elif kind == "fins":
        line = np.arange(m + 1) * sh
        x = -w / 2 + (np.arange(max(1, round(w / 2.2))) + 0.5) * w / max(1, round(w / 2.2))
        gx, gz = (k.ravel() for k in np.meshgrid(x, level))
        panes(gx, gz + 0.25, w / len(x) - 0.10, sh - 1.45, 0.52)
        _many(p, np.stack([0 * line, 0 * line - 0.35, line], 1), (w + 0.7, 1.75, 0.34), body, rng.normal(0.04, 0.05, m + 1)[:, None])
        _many(p, np.stack([0 * level, 0 * level + 0.20, level - sh * 0.32], 1), (w, 0.60, sh * 0.30), body, -0.12)
        post = -w / 2 + np.arange(len(x) + 1) * w / len(x)
        _many(p, np.stack([post, 0 * post + 0.46, 0 * post + h / 2], 1), (0.12, 0.2, h), body, -0.25)
    elif kind == "bands":
        x = -w / 2 + (np.arange(max(1, round(w / 1.1))) + 0.5) * w / max(1, round(w / 1.1))
        gx, gz = (k.ravel() for k in np.meshgrid(x, level))
        panes(gx, gz + 0.1, w / len(x) - 0.07, sh * 0.42, 0.16)
        line = np.arange(m + 1) * sh
        _many(p, np.stack([0 * line, 0 * line + 0.10, line], 1), (w, 0.50, sh * 0.56), body, rng.normal(0, 0.06, m + 1)[:, None])
        _many(p, np.stack([0 * line, 0 * line - 0.20, line + sh * 0.27], 1), (w, 0.18, 0.12), body, 0.12)
    elif kind == "ribs":
        n = max(2, round(w / 0.95))
        x = -w / 2 + (np.arange(n) + 0.5) * w / n
        _many(p, [(0, 0.45, h / 2)], (w, 0.3, h), body, -0.25)
        _many(p, np.stack([x, 0 * x + 0.05, 0 * x + h / 2], 1), (w / n * 0.42, 0.62, h), body, rng.normal(0.03, 0.05, n)[:, None])
        line = np.arange(0, h, storey * 3)
        _many(p, np.stack([0 * line, 0 * line + 0.18, line], 1), (w, 0.5, 0.25), body, -0.1)
    elif kind == "plates":
        n = max(1, round(w / 3.3))
        x, z = (k.ravel() for k in np.meshgrid(-w / 2 + (np.arange(n) + 0.5) * w / n, level))
        k = len(x)
        _many(p, np.stack([x, 0.18 + rng.uniform(-0.04, 0.04, k), z], 1), (w / n - 0.07, 0.36, sh - 0.07), body, rng.normal(0, 0.055, k)[:, None])
        i = rng.integers(0, k, max(1, k // 9))
        _many(p, np.stack([x[i], 0 * i - 0.05, z[i]], 1), (0.9, 0.35, 0.55), body, -0.3)
    elif kind == "truss":
        n = max(1, round(w / (h * 1.15)))
        _many(p, [(0, 0.55, h / 2)], (w, 0.4, h), body, -0.35)
        for i in range(n):
            x0, x1 = -w / 2 + i * w / n, -w / 2 + (i + 1) * w / n
            for a, b in (((x0, 0), ((x0 + x1) / 2, h)), (((x0 + x1) / 2, h), (x1, 0))):
                c, l = ((a[0] + b[0]) / 2, -0.10, (a[1] + b[1]) / 2), math.hypot(b[0] - a[0], b[1] - a[1])
                p.box(c, (l, 0.75, max(0.5, h * 0.13)), edge, (0, -math.degrees(math.atan2(b[1] - a[1], b[0] - a[0])), 0), 0.03)
        for z in (0.0, h):
            _many(p, [(0, -0.05, z)], (w + 0.3, 0.95, max(0.5, h * 0.13)), edge)
        for i in range(n + 1):
            _many(p, [(-w / 2 + i * w / n, -0.02, h / 2)], (0.75, 0.85, h), edge)
    return p


def _ring_of(p, outline, z0, z1, kinds, luck, **said):
    """Walls all around an outline (x, y), seen from above and turning left, from z0 to z1. kinds: one kind, or one per side."""
    n = len(outline)
    for k in range(n):
        a, b = np.array(outline[k], float), np.array(outline[(k + 1) % n], float)
        d = b - a
        l = float(np.hypot(*d))
        kind = kinds if isinstance(kinds, str) else kinds[k % len(kinds)]
        if kind is None or l < 0.2:
            continue
        p.here(((a[0] + b[0]) / 2, (a[1] + b[1]) / 2, z0), (0, 0, math.degrees(math.atan2(d[1], d[0]))))
        _wall(p, kind, l, z1 - z0, luck, **said)
        p.back()
    return p


def _lid_of(p, outline, z, look, thick=0.6, over=0.0, tint=None):
    """A flat slab over an outline. over: how far it stands out."""
    q = np.array(outline, float)
    c = q.mean(0)
    q = c + (q - c) * (1 + over / np.maximum(np.linalg.norm(q - c, axis=1), 0.1))[:, None]
    n = len(q)
    v = np.concatenate([np.column_stack([q, np.full(n, z)]), np.column_stack([q, np.full(n, z + thick)])])
    p.add(v, [(k, (k + 1) % n, (k + 1) % n + n, k + n) for k in range(n)] + [tuple(range(n, 2 * n)), tuple(range(n))[::-1]], look, tint=None if tint is None else np.full(2 * n, tint))
    return p


def _cut_box(wide, deep, cut):
    """The outline of a box whose corners are cut off, turning left, its front side first."""
    w, d = wide / 2, deep / 2
    return [(-w + cut, -d), (w - cut, -d), (w, -d + cut), (w, d - cut), (w - cut, d), (-w + cut, d), (-w, d - cut), (-w, -d + cut)]


def _girder(p, a, b, w, h, look, tint=None):
    """A straight box beam from a to b, w wide and h high, for things of many metres."""
    a, b = np.array(a, float), np.array(b, float)
    d = b - a
    l = np.linalg.norm(d)
    d /= l
    side = np.cross(d, (0, 0, 1.0)) if abs(d[2]) < 0.95 else np.array([1.0, 0, 0])
    side /= np.linalg.norm(side)
    up = np.cross(side, d)
    v = np.array([c + side * i * w / 2 + up * j * h / 2 for c in (a, b) for i, j in ((-1, -1), (1, -1), (1, 1), (-1, 1))])
    p.add(v, [(0, 1, 5, 4), (1, 2, 6, 5), (2, 3, 7, 6), (3, 0, 4, 7), (3, 2, 1, 0), (4, 5, 6, 7)], look, tint=None if tint is None else np.full(8, tint))
    return p


def _roof_things(p, wide, deep, z, luck, look, count=9):
    """What stands on a roof: boxes, tanks, pipes, thin masts."""
    for _ in range(count):
        s = np.array([luck.uniform(0.8, 0.16 * wide + 1), luck.uniform(0.8, 0.16 * deep + 1), luck.uniform(0.7, 3.2)])
        _many(p, [(luck.uniform(-0.38, 0.38) * wide, luck.uniform(-0.38, 0.38) * deep, z + s[2] / 2)], s, look, luck.uniform(-0.25, 0.1))
    for _ in range(3):
        x, y, h = luck.uniform(-0.35, 0.35) * wide, luck.uniform(-0.35, 0.35) * deep, luck.uniform(4, 13)
        _many(p, [(x, y, z + h / 2)] + [(x, y, z + h * k) for k in (0.55, 0.75, 0.9)], [(0.16, 0.16, h)] + [(1.2 * (1 - k * 0.5), 0.06, 0.06) for k in (0.55, 0.75, 0.9)], look, -0.3)


def _tower_cut(p, w, h, luck, tone, trim, lit, warm):
    """Cut corners, a grid of windows in a frame of plates, and a waist of beams in a bright colour."""
    said, edge, body = dict(tone=tone, trim=trim, lit=lit, warm=warm), _city(p, trim), _city(p, tone)
    a, b, c = h * luck.uniform(0.63, 0.66), h * 0.062, h * 0.92
    low, mid, up = _cut_box(w * 1.14, w * 1.14, w * 0.25), _cut_box(w * 0.88, w * 0.88, w * 0.20), _cut_box(w, w, w * 0.215)
    grid = [("plates", 0.13), ("windows", 0.74), ("plates", 0.13)]
    _ring_of(p, low, 0, a, [grid, "plates"], luck, storey=1.45, **said)
    _lid_of(p, low, a - 0.6, body, 1.3, 0.5, 0.06)
    _ring_of(p, mid, a, a + b, ["truss", "plain"], luck, tone=tone, trim=trim)
    _lid_of(p, up, a + b - 0.5, body, 1.1, 0.7, 0.04)
    _ring_of(p, up, a + b, c, [grid, "plates"], luck, storey=1.45, **said)
    for z, t in ((a + b + 1.4, 0.9), (c - 0.9, 1.2)):  # thin bright lines under and over the grid
        for side in range(4):
            p.here((0, 0, 0), (0, 0, side * 90))
            _many(p, [(0, -w / 2 - 0.12, z)], (w * 0.57, 0.7, t), edge)
            _many(p, [((k - 5.5) * w * 0.57 / 12, -w / 2 - 0.20, z - 0.1) for k in range(12)], (0.10, 0.7, t * 1.5), body, -0.2)
            p.back()
    if luck.random() < 0.6:  # a ladder of bright bars around one corner
        k = luck.choice([0, 1])
        x = w / 2 - w * 0.1075
        m = int((c - a - b) * 0.55 / 1.9)
        for i in range(m):
            z = c - 3 - i * 1.9
            _girder(p, ((-1) ** k * (w / 2 - w * 0.30), -w / 2 - 0.15, z), ((-1) ** k * (w / 2 - w * 0.205), -w / 2 - 0.15, z), 0.5, 0.55, edge)
            _girder(p, ((-1) ** k * (w / 2 - w * 0.215), -w / 2 - 0.12, z), ((-1) ** k * (w / 2 + 0.12), -w / 2 + w * 0.215, z), 0.5, 0.55, edge)
    _ring_of(p, _cut_box(w * 1.02, w * 1.02, w * 0.22), c, h * 0.955, "plates", luck, tone=tone)
    for side in range(4):  # slots in the crown
        p.here((0, 0, 0), (0, 0, side * 90))
        _many(p, [((k - 3) * w * 0.075, -w * 0.51 - 0.06, h * 0.93) for k in range(7)], (w * 0.05, 0.3, h * 0.012), "black")
        p.back()
    _lid_of(p, _cut_box(w * 1.02, w * 1.02, w * 0.22), h * 0.955, body, 0.8, 0.35, 0.08)
    top = _cut_box(w * 0.80, w * 0.80, w * 0.24)
    _ring_of(p, top, h * 0.955 + 0.8, h, "plates", luck, tone=tone)
    _lid_of(p, top, h - 0.3, body, 0.6, 0.2)
    _roof_things(p, w * 0.6, w * 0.6, h + 0.3, luck, body)
    return a, b, c


def _tower_stack(p, w, h, luck, tone, trim, lit, warm, words="Q9", mark="#d8b21a"):
    """Boxes stacked with thick dark ledges between them, a cross of beams on each front with a plate that says who lives there."""
    said, edge, body = dict(tone=tone, trim=trim, lit=lit, warm=warm), _city(p, trim), _city(p, tone)
    n = max(2, round(h / 14.4))
    m, d = h / n, w * 1.7
    for i in range(n):
        z = i * m
        o = [(-w / 2, -d / 2), (w / 2, -d / 2), (w / 2, d / 2), (-w / 2, d / 2)]
        strip = [("plain", 0.05), ("windows", 0.12), ("plain", 0.06), ("windows", 0.22), ("plain", 0.05), ("plates", 0.12), ("windows", 0.20), ("plain", 0.06), ("windows", 0.12)]
        _ring_of(p, o, z + 1.1, z + m - 1.1, [[("plain", 0.07), ("windows", 0.86), ("plain", 0.07)], strip, "windows", strip], luck, **said)
        cut = [(-w / 2 - 1.1, -d / 2 - 0.6), (w / 2 + 0.2, -d / 2 - 0.6), (w / 2 + 1.5, -d / 2 + 1.4), (w / 2 + 1.5, d / 2 + 0.8), (-w / 2 - 1.1, d / 2 + 0.8)]
        _lid_of(p, cut, z + m - 1.2, body, 2.2, 0.0, -0.45)
        _lid_of(p, cut, z + m + 1.0, body, 0.35, 0.04, -0.15)
        _many(p, [(w / 2 + 1.55, -d / 2 + 2.6 + k * 1.9, z + m - 0.1) for k in range(int(d / 1.9) - 1)], (0.25, 1.0, 1.3), body, -0.25)
        for s in (-1, 1):  # the cross, and the frame of the front
            _many(p, [(s * (w / 2 - 0.4), -d / 2 - 0.35, z + m / 2)], (1.1, 0.9, m - 1.6), body, -0.10)
            for t in (-1, 1):
                _girder(p, (s * (w / 2 - 0.7), -d / 2 - 0.55, z + m / 2 + t * (m / 2 - 1.5)), (s * w * 0.17, -d / 2 - 0.55, z + m / 2 + t * m * 0.12), 0.7, 0.75, body, 0.02)
        plate = [(-1, -0.55), (-0.62, -1), (0.62, -1), (1, -0.55), (1, 0.55), (0.62, 1), (-0.62, 1), (-1, 0.55)]
        p.plate([(x * w * 0.20, y * m * 0.155) for x, y in plate], (0, -d / 2 - 0.95, z + m / 2), 0.5, body)
        p.box((0, -d / 2 - 1.25, z + m / 2), (w * 0.27, 0.12, m * 0.155), "paint #20262c", edge=0.02)
        _letters(p, words, (0, -d / 2 - 1.33, z + m / 2), m * 0.150, "glow %s 0.9" % mark, "heavy", w * 0.27, thick=0.12)
        for _ in range(5):
            s = luck.choice([-1, 1])
            _many(p, [(s * (w / 2 + 0.5), luck.uniform(-0.4, 0.4) * d, z + luck.uniform(2, m - 3))], (0.9, luck.uniform(1, 2.6), luck.uniform(0.8, 2.0)), body, luck.uniform(-0.3, 0.1))
    _roof_things(p, w, d, h + 1.3, luck, body, 12)


def _tower_crown(p, w, h, luck, tone, trim, lit, warm, words=None):
    """Eight-sided and dark: a shaft with a narrow strip of windows, slanting posts in a bright colour that carry a broad collar."""
    said, edge, body = dict(tone=tone, trim=trim, lit=lit, warm=warm), _city(p, trim), _city(p, tone)
    eight = lambda k: _cut_box(w * k, w * k, w * k * 0.293)
    levels = [(0.0, 0.17, 1.30, "windows"), (0.17, 0.20, 1.36, "plates"), (0.20, 0.235, 1.26, "bands"), (0.235, 0.41, 0.84, [("plain", 0.20), ("bands", 0.60), ("plain", 0.20)]), (0.50, 0.585, 1.28, "bands"), (0.585, 0.80, 0.96, [("plain", 0.18), ("windows", 0.64), ("plain", 0.18)]), (0.86, 0.95, 1.22, "bands")]
    for a, b, k, kind in levels:
        _ring_of(p, eight(k), a * h, b * h, kind if isinstance(kind, str) else [kind], luck, storey=1.35, **said)
        _lid_of(p, eight(k), a * h - 0.4, body, 0.9, 0.35, -0.12)
        _lid_of(p, eight(k), b * h - 0.3, body, 0.9, 0.45, 0.04)
    for a, b, k0, k1 in ((0.41, 0.50, 0.84, 1.26), (0.80, 0.86, 0.96, 1.20)):  # the slanting posts
        _ring_of(p, eight(k0 * 0.92), a * h, b * h + 0.5, "plain", luck, tone=tone)
        inner, outer = np.array(eight(k0)), np.array(eight(k1))
        for i in range(8):
            q, r = inner[i], outer[i]
            _girder(p, (*q * 1.02, a * h - 1.5), (*r * 0.97, b * h - 0.2), 1.0, 1.2, edge)
            n = (i + 1) % 8
            mid = (outer[i] + outer[n]) / 2 * 0.97
            _girder(p, (*q * 1.02, a * h + 0.4), (*mid, b * h - 0.3), 0.18, 0.18, body)
            _girder(p, (*outer[i] * 0.98, b * h - 0.1), (*outer[n] * 0.98, b * h - 0.1), 1.1, 0.8, edge)
            _girder(p, (*inner[i] * 1.03, a * h - 0.6), (*inner[n] * 1.03, a * h - 0.6), 0.7, 0.6, edge, -0.3)
    for i in range(8):  # posts that run down along the shaft
        q = np.array(eight(0.84))[i] * 1.03
        _girder(p, (*q, 0.235 * h), (*q, 0.41 * h), 0.9, 0.9, edge, -0.45)
    _roof_things(p, w * 0.7, w * 0.7, h * 0.955, luck, body, 14)
    if words:
        p.here((0, -w * 0.645, h * 0.555))
        _letters(p, words, (0, -0.5, 0), w * 0.10, "glow #e9eee8 1.6", "thin", w * 0.52, thick=0.15)
        p.back()


def _tower_terraces(p, w, h, luck, tone, trim, lit, warm):
    """Long floors like blades, each a little different, with thin rows of windows between them, and one bright line that comes
    down over the front."""
    said, edge, body = dict(tone=tone, trim=trim, lit=lit, warm=warm), _city(p, trim), _city(p, tone)
    n, d = max(3, round(h / 2.7)), w * 0.5
    s = h / n
    for i in range(n):
        x0, x1 = -w / 2 - luck.uniform(0, 1.0), w / 2 + 1.6 * math.sin(i * 1.7) + luck.uniform(0, 1.2)
        point = x1 + 2.6
        o = [(x0, -d / 2 - luck.uniform(0.0, 0.7)), (x1, -d / 2 - 0.4), (point, -d / 2 + 3.4), (x1 + 0.6, d / 2), (x0, d / 2)]
        _lid_of(p, o, i * s + s * 0.45, body, s * 0.42, 0.0, luck.gauss(0.05, 0.05))
        _lid_of(p, o, i * s + s * 0.87, body, 0.20, 0.03, 0.16)
        p.here(((x0 + x1) / 2, -d / 2 + 0.55, i * s))
        _wall(p, "windows", x1 - x0 - 1.0, s, luck, storey=s, bay=1.3, **{**said, "lit": lit * luck.uniform(0.4, 1.3)})
        p.back()
        p.here((w / 2 + 1.2, -d / 2 + 4.2, i * s), (0, 0, 58))
        _wall(p, "windows", 7.0, s, luck, storey=s, bay=1.3, **said)
        p.back()
        for _ in range(2):
            _many(p, [(luck.uniform(x0 + 1, x1 - 1), -d / 2 - 0.5, i * s + s * 0.35)], (luck.uniform(0.8, 3.0), 0.7, 0.5), body, luck.uniform(-0.3, 0.1))
    z = h * 0.86  # the line
    for a, b in (((-w * 0.44, z), (-w * 0.22, z)), ((-w * 0.22, z), (w * 0.44, h * 0.28))):
        _girder(p, (a[0], -d / 2 - 1.5, a[1]), (b[0], -d / 2 - 1.5, b[1]), 1.3, 1.5, body, -0.05)
        _girder(p, (a[0], -d / 2 - 2.2, a[1] + 0.35), (b[0], -d / 2 - 2.2, b[1] + 0.35), 0.25, 0.42, edge, 0.5)
    _lid_of(p, [(-w / 2, -d / 2), (w / 2, -d / 2), (w / 2 + 2, -d / 2 + 3), (w / 2, d / 2), (-w / 2, d / 2)], h, body, 0.5, 0.0)
    _roof_things(p, w * 0.8, d * 0.8, h + 0.5, luck, body, 14)


def _tower_ribs(p, w, h, luck, tone, trim, lit, warm):
    """Narrow, with ribs from its foot to its head and a few strips of glass."""
    said, body = dict(tone=tone, trim=trim, lit=lit, warm=warm), _city(p, tone)
    o = _cut_box(w, w * 0.8, w * 0.10)
    _ring_of(p, o, 0, h, [[("ribs", 0.34), ("windows", 0.14), ("ribs", 0.52)], "plain"], luck, **said)
    _lid_of(p, o, h - 0.5, body, 1.2, 0.5)
    _roof_things(p, w * 0.8, w * 0.6, h + 0.7, luck, body)


def _tower_hall(p, w, h, luck, tone, trim, lit, warm, words=None):
    """A broad house with huge windows of many panes in a coloured frame, and blades of the same colour over them."""
    said, body, frame = dict(tone=tone, trim=trim, lit=lit, warm=warm), _city(p, tone), _city(p, trim)
    d, a, n = w * 0.6, h * 0.42, 6
    for k in (0, 180):
        p.here((0, 0, 0), (0, 0, k)).here((0, -d / 2, 0))
        z0, bay = h * 0.055, w / 3
        for i in range(3):
            x = -w / 2 + (i + 0.5) * bay
            p.here((x, 0.4, z0))
            _wall(p, "windows", bay * 0.74, a - z0 - 1.2, luck, storey=1.05, bay=0.85, **{**said, "lit": min(1, lit * 1.7)})
            p.back()
            for s in (-1, 1):
                _many(p, [(x + s * bay * 0.40, -0.2, (z0 + a) / 2)], (0.35, 0.8, a - z0), body, -0.2)
        for i in range(4):
            _many(p, [(-w / 2 + i * bay, -0.35, a / 2)], (bay * 0.22, 1.5, a), frame, luck.gauss(0, 0.04))
        _many(p, [(0, -0.45, a + 0.3), (0, -0.45, z0 * 0.5)], [(w + bay * 0.22, 1.7, 1.9), (w + bay * 0.22, 1.7, z0)], frame)
        s = (h - a - 1.2) / n
        for i in range(n):
            z = a + 1.2 + i * s
            off = luck.uniform(-0.5, 0.5)
            p.here((0, 0.9, z))
            _wall(p, "windows", w, s, luck, storey=s, bay=1.4, **{**said, "lit": lit * 0.8})
            p.back()
            _many(p, [(off, -0.35, z + s * 0.72), (off, -0.45, z + s * 0.86)], [(w + 1.6, 2.6, s * 0.26), (w + 1.7, 2.7, 0.12)], frame, luck.gauss(0, 0.05))
        p.back().back()
    for s in (-1, 1):
        _many(p, [(s * w / 2, 0, h / 2)], (1.0, d, h), body)
    _many(p, [(0, 0, h)], (w, d, 0.8), body)
    _roof_things(p, w * 0.8, d * 0.8, h + 0.4, luck, body, 14)
    if words:
        _roof_sign_at(p, words, (w * 0.02, -d / 2 - 1.6, a + 0.6), w * 0.52, luck, "#ff3a26", "leaf")


def _tower_gate(p, w, h, luck, tone, trim, lit, warm):
    """Two broad legs with a house laid across them, so far away that it is mostly air."""
    said, body = dict(tone=tone, trim=trim, lit=lit * 0.3, warm=warm), _city(p, tone)
    leg, d = w * 0.17, w * 0.28
    for s in (-1, 1):
        o = [(s * (w / 2 - leg / 2) + x, y) for x, y in _cut_box(leg, d, leg * 0.12)]
        _ring_of(p, o, 0, h * 0.80, [[("ribs", 0.3), ("windows", 0.4), ("ribs", 0.3)], "plain"], luck, storey=4.5, **said)
        _many(p, [(s * (w / 2 - leg / 2) + k * leg * 0.36, -d / 2 - 0.8, h * 0.4) for k in (-1, 1)], (leg * 0.10, 2.0, h * 0.8), body, 0.10)
    o = [(-w * 0.58, -d * 0.62), (w * 0.52, -d * 0.62), (w * 0.60, -d * 0.40), (w * 0.60, d * 0.6), (-w * 0.58, d * 0.6)]
    _ring_of(p, o, h * 0.76, h * 0.93, "bands", luck, storey=4.5, **said)
    _lid_of(p, o, h * 0.745, body, 1.2, 1.0, -0.2)
    _lid_of(p, o, h * 0.93, body, 1.4, 1.5, 0.1)
    _many(p, [(-w * 0.5 + (k + 0.5) * w / 14, -d * 0.62 - 1.0, h * 0.76) for k in range(14)], (w * 0.02, 1.6, h * 0.05), body, -0.15)
    _many(p, [(-w * 0.2, 0, h * 0.97), (w * 0.25, 0, h * 0.95)], [(w * 0.4, d * 0.8, h * 0.08), (w * 0.2, d * 0.7, h * 0.05)], body)
    _roof_things(p, w * 0.9, d * 0.8, h * 1.0, luck, body, 10)


def _tower_blocks(p, w, h, luck, tone, trim, lit, warm):
    """Boxes pushed into one another, some hanging out, as if every ten years somebody had built on."""
    said, body, edge = dict(tone=tone, trim=trim, lit=lit, warm=warm), _city(p, tone), _city(p, trim)
    z, k = 0.0, 0
    while z < h:
        b = min(luck.uniform(0.10, 0.22) * h, h - z + 1)
        ww, dd = w * luck.uniform(0.55, 1.05), w * luck.uniform(0.5, 0.9)
        x, y = luck.uniform(-0.22, 0.22) * w, luck.uniform(-0.12, 0.12) * w
        kind = luck.choice(["windows", "bands", "bands", "ribs", [("plates", 0.3), ("windows", 0.7)], [("windows", 0.45), ("ribs", 0.55)], "fins"])
        o = [(x - ww / 2, y - dd / 2), (x + ww / 2, y - dd / 2), (x + ww / 2, y + dd / 2), (x - ww / 2, y + dd / 2)]
        _ring_of(p, o, z, z + b, [kind, luck.choice(["windows", "bands", "plates"]), "plates", luck.choice(["bands", "plates"])], luck, **{**said, "lit": lit * luck.uniform(0.3, 1.2)})
        _lid_of(p, o, z + b - 0.4, body, 0.9, 0.5, luck.uniform(-0.15, 0.15))
        _lid_of(p, o, z - 0.2, body, 0.7, 0.2, -0.2)
        if luck.random() < 0.35:
            _many(p, [(x, y - dd / 2 - 0.4, z + b - 1.0)], (ww * 0.9, 0.5, 0.9), edge)
        if luck.random() < 0.6:  # a box that hangs out
            q = (luck.uniform(3, 6), luck.uniform(2, 4), luck.uniform(3, 6))
            c = (x + luck.uniform(-0.35, 0.35) * ww, y - dd / 2 - q[1] / 2 + 0.3, z + b * 0.5)
            _many(p, [c], q, body, luck.uniform(-0.25, 0.1))
            p.here((c[0], c[1] - q[1] / 2 - 0.15, c[2] - q[2] / 2))
            _wall(p, luck.choice(["bands", "windows"]), q[0], q[2], luck, **said)
            p.back()
        z += b
        k += 1
    _roof_things(p, w * 0.7, w * 0.6, h, luck, body, 12)


_TOWERS = {"cut": _tower_cut, "stack": _tower_stack, "crown": _tower_crown, "terraces": _tower_terraces, "ribs": _tower_ribs, "hall": _tower_hall, "gate": _tower_gate, "blocks": _tower_blocks}


@_part("mega tower", "huge tower", "city tower", "giant skyscraper", "megastructure", "big house")
def _mega_tower(p, kind=None, wide=18.0, high=110.0, tone=None, trim="#e09a48", lit=0.5, warm="#cfd0a8", words=None):
    """A house of a hundred metres, seen from far away. kind: cut (cut corners, grids of windows, bright beams), stack (boxes with
    ledges and a sign on each), crown (eight-sided with a collar on slanting posts), terraces (long floors like blades), ribs, hall
    (huge windows in a coloured frame), gate (two legs and a house across) or blocks (boxes pushed into one another). It looks
    towards -y. tone, trim: colours of the walls and of the beams. lit: how many windows have light."""
    luck = p.chance
    kind = kind or luck.choice(["cut", "crown", "blocks", "blocks", "ribs"])
    tone = tone or luck.choice(["#4d5a68", "#46525f", "#525b66", "#3e4a56"])
    more = {"words": words} if words and kind in ("stack", "crown", "hall") else {}
    _TOWERS[kind](p, wide, high, luck, tone, trim, lit, warm, **more)


def _firm_mark(p, kind, at, r, look, thick=0.12):
    """A sign without words, for a firm that does not exist: crane, leaf, comet, wave, moon or cup, about r in radius."""
    x, y, z = at
    ring = lambda R, w: p.hoop((x, y, z), R, w, look, "y", 56, 8)
    flat = lambda q, s=1.0: p.plate([(x + a * r * s, z + b * r * s) for a, b in q], (0, y, 0), thick, look)
    if kind == "crane":  # a folded paper bird in a ring
        ring(r, r * 0.075)
        flat([(-0.74, 0.05), (-0.10, 0.02), (-0.34, 0.60)])
        flat([(0.02, 0.0), (0.72, 0.16), (0.26, 0.66)])
        flat([(-0.16, -0.06), (0.16, -0.06), (0.0, -0.62)])
        flat([(0.30, -0.04), (0.78, 0.05), (0.42, -0.24)])
    elif kind == "leaf":
        q = []
        for k in range(7):
            a = math.radians(-60 + k * 50)
            q += [(math.sin(a - 0.24) * 0.42, math.cos(a - 0.24) * 0.42), (math.sin(a) * (1.0 if k % 2 == 0 else 0.8), math.cos(a) * (1.0 if k % 2 == 0 else 0.8)), (math.sin(a + 0.24) * 0.42, math.cos(a + 0.24) * 0.42)]
        for k in range(7):
            a, b, c = q[k * 3: k * 3 + 3]
            flat([(0, -0.1), a, b, c])
        flat([(-0.05, -0.1), (0.05, -0.1), (0.10, -0.95), (0.0, -0.95)])
    elif kind == "comet":  # a ball that flies around and leaves its way behind it
        t = np.linspace(-0.5, 4.35, 60)
        q = np.stack([x + r * 1.7 * np.cos(t) * np.cos(0.55) - r * 0.55 * np.sin(t) * np.sin(0.55), np.full(60, y), z + r * 1.7 * np.cos(t) * np.sin(0.55) + r * 0.55 * np.sin(t) * np.cos(0.55)], 1)
        p.tube(q, [r * (0.012 + 0.050 * (k / 59) ** 1.3) for k in range(60)], look, 8)
        c = q[-1]
        p.round([(0.0, -r * 0.13), (r * 0.09, -r * 0.09), (r * 0.13, 0), (r * 0.09, r * 0.09), (0, r * 0.13)], tuple(c), look, None, 20)
        p.tube([tuple(q[0]), (q[0][0] + r * 0.25, y, q[0][2] + r * 0.75), (q[0][0] - r * 0.60, y, q[0][2] + r * 0.05)], r * 0.035, look, 8)
    elif kind == "wave":
        ring(r, r * 0.07)
        for k in range(3):
            t = np.linspace(-0.9, 0.9, 24)
            w = np.sqrt(np.maximum(0, 1 - (0.35 - k * 0.35) ** 2)) * 0.92
            p.tube([(x + a * w * r, y, z + r * (0.35 - k * 0.35 + 0.10 * math.sin(a * 7 + k))) for a in t], r * 0.06, look, 8)
    elif kind == "moon":
        q = [(math.cos(a), math.sin(a)) for a in np.linspace(0.75, 5.53, 30)]
        flat(q + [(0.32 + 0.72 * math.cos(a), 0.72 * math.sin(a)) for a in np.linspace(5.25, 1.03, 24)])
    else:  # cup
        flat([(-0.62, 0.45), (0.62, 0.45), (0.42, -0.60), (-0.42, -0.60)])
        p.tube([(x + r * a, y, z + r * b) for a, b in ((0.58, 0.28), (0.98, 0.20), (0.92, -0.18), (0.50, -0.22))], r * 0.07, look, 8)
    return p


def _roof_sign_at(p, words, at, wide, luck, color="#ff3a26", emblem=None, power=4.0, small=None, style="heavy"):
    """Letters of light that stand on thin steel, with an emblem over them. at: the middle of the foot of the letters. Words after
    a line break stand under the others."""
    x, y, z = at
    lines = words.split("\n")
    n = max(4, len(lines[0]))
    high = min(wide / n * (1.35 if style == "heavy" else 1.12), wide * 0.24)
    look, thick = "glow %s %g" % (color, power), max(0.10, high * 0.08)
    foot = z + (len(lines) - 1) * high * 1.02
    for k, line in enumerate(lines):
        h, w = (high, wide) if k == 0 else (high * 0.84, wide * min(1.0, len(line) / n * 0.95))
        c = foot + high / 2 - k * high * 1.02
        _letters(p, line, (x, y, c), h, look, style, w, thick=thick)
        _letters(p, line, (x, y + thick + 0.04, c), h * 1.03, "dark", style, w * 1.02, thick=0.05)
    for k in (0.12, 0.88):
        _many(p, [(x, y + 0.30, foot + high * k)], (wide * 1.04, 0.06, 0.06), "dark")
    for k in range(5):
        _many(p, [(x + (k / 4 - 0.5) * wide, y + 0.34, foot + high * 0.4)], (0.06, 0.06, high * 1.6), "dark")
    if small:
        _many(p, [(x, y - 0.02, z - high * 0.34)], (wide * 0.62, 0.10, high * 0.34), "glow %s %g" % (color, power * 0.5))
        _letters(p, small, (x, y - 0.09, z - high * 0.34), high * 0.20, "sign #fff4ea", "narrow", wide * 0.56, thick=0.02)
    if emblem == "orbit":  # a line that flies around the words, with a paper plane at its side and a ball at its end
        c, h = foot + high / 2, high
        q = np.array([(-0.06, 0.78), (0.10, 0.92), (0.28, 0.80), (0.45, 0.42), (0.545, -0.10), (0.50, -0.66), (0.36, -1.16), (0.27, -1.42)]) * (wide, h) + (x, c)
        q = _bend_through(q, 9)
        p.tube([(a, y - 0.05, b) for a, b in q], [high * (0.020 + 0.036 * k / (len(q) - 1)) for k in range(len(q))], look, 8)
        p.round([(0, -high * 0.15), (high * 0.106, -high * 0.106), (high * 0.15, 0), (high * 0.106, high * 0.106), (0, high * 0.15)], (q[-1][0], y - 0.05, q[-1][1]), look, None, 20)
        plane = np.array([(0.37, 0.50), (0.66, 1.62), (0.545, 0.05), (0.47, 0.34), (0.66, 1.62)]) * (wide, h) + (x, c)
        p.tube(_dense([(a, y - 0.05, b) for a, b in plane], 0.3), high * 0.045, look, 8)
        for k in (0.30, 0.50):
            _many(p, [(x + wide * k, y + 0.3, c + h * 0.2)], (0.10, 0.10, h * 2.2), "dark")
    elif emblem:
        r = wide * 0.17
        side = wide * 0.24 if emblem == "comet" else 0.0
        _firm_mark(p, emblem, (x + side, y, foot + high * 1.25 + r * (0.55 if emblem == "comet" else 1.0)), r, look, thick)
        for s in (-1, 1):
            _many(p, [(x + side + s * r * 0.6, y + 0.3, foot + high + r * 0.6)], (0.08, 0.08, r * 1.6), "dark")
    return p


@_part("roof sign", "big neon sign", "giant letters", "sign on a roof", "company sign")
def _roof_sign(p, words="TSURUGAMI", wide=14.0, color="#ff4a3a", emblem=None, small=None, power=4.0, board=None, style="heavy"):
    """Huge letters of light on a steel frame, for the roof or the front of a big house. emblem: crane, leaf, comet, wave, moon,
    cup or orbit (a line around the words). small: a line under it. board: colour of a dark board behind it. Its foot is at z = 0; it looks towards -y."""
    luck = p.chance
    foot = 0.0
    if board:
        lines = words.split("\n")
        high = min(wide / max(4, len(lines[0])) * (1.35 if style == "heavy" else 1.12), wide * 0.24)
        p.box((0, 0.75, high * (0.62 + 0.90 * (len(lines) - 1))), (wide * 1.10, 0.7, high * 1.75), "paint " + board, edge=0.08)
        foot = high * 0.16
    _roof_sign_at(p, words, (0, 0, foot), wide, luck, color, emblem, power, small, style)


@_part("sky bridge", "covered bridge", "bridge between houses", "skywalk")
def _sky_bridge(p, long=60.0, wide=10.0, high=7.5, drop=0.0, tone="#39434e"):
    """A covered bridge from house to house, seen from below: dark plates with ribs across, seams of light, walls of thin bars
    with glass behind them. It runs along y from y = 0; drop: how many metres lower its far end is. Its floor is at z = 0."""
    luck, body, under, pale = p.chance, _city(p, tone), _city(p, "#6e675b"), _city(p, "#8d9499")
    n = max(3, round(long / 7.5))
    b = long / n
    z = lambda y: -drop * y / long
    lean = -math.degrees(math.atan2(drop, long))
    for i in range(n):
        y0, y1 = i * b, (i + 1) * b
        cut = 1.6  # the underside is a flat trough: its edges rise
        q = [(-wide / 2, 0.9), (-wide / 2 + cut, 0.0), (wide / 2 - cut, 0.0), (wide / 2, 0.9)]
        v = np.array([(x, y, z(y) + h) for y in (y0 + 0.16, y1 - 0.16) for x, h in q])
        p.add(v, [(0, 1, 5, 4), (1, 2, 6, 5), (2, 3, 7, 6)], under, tint=np.full(8, luck.gauss(-0.12, 0.10)))
        for y, w, t in ((y0, 0.34, 0.30), (y0 + b * 0.5, 0.10, 0.12)):
            for (xa, ha), (xb, hb) in zip(q, q[1:]):
                _girder(p, (xa, y, z(y) + ha - 0.05), (xb, y, z(y) + hb - 0.05), w, t, pale)
        for _ in range(3):  # hatches and pipes
            x, y = luck.uniform(-0.3, 0.3) * wide, luck.uniform(y0 + 1, y1 - 1)
            p.box((x, y, z(y) - 0.06), (luck.uniform(0.6, 1.8), luck.uniform(0.6, 1.8), 0.12), body, (lean, 0, 0), 0.02)
        if luck.random() < 0.5:
            y = (y0 + y1) / 2
            p.box((luck.choice([-1, 1]) * wide * 0.2, y, z(y) - 0.05), (0.25, b * 0.5, 0.06), "glow #e8f2ff 2", (lean, 0, 0), 0.01)
        for s in (-1, 1):  # walls
            x = s * wide / 2
            m = max(4, round(b / 0.62))
            ys = y0 + (np.arange(m) + 0.5) * b / m
            _many(p, np.stack([np.full(m, x + s * 0.10), ys, np.array([z(y) for y in ys]) + 0.9 + high * 0.46], 1), (0.20, 0.10, high * 0.92), pale, 0.15)
            _girder(p, (x, y0, z(y0) + 0.9), (x, y1, z(y1) + 0.9), 0.5, 0.45, body, 0.1)
            _girder(p, (x, y0, z(y0) + high), (x, y1, z(y1) + high), 0.6, 0.6, body, 0.1)
            _girder(p, (x, y0, z(y0) + high * 0.55), (x, y1, z(y1) + high * 0.55), 0.35, 0.3, body)
            for h0, h1, on in ((1.2, high * 0.50, 0.55), (high * 0.60, high - 0.35, 0.35)):
                k = 4
                for j in range(k):
                    a, c = y0 + j * b / k + 0.08, y0 + (j + 1) * b / k - 0.08
                    w4 = np.array([(x, a, z(a) + h0), (x, c, z(c) + h0), (x, c, z(c) + h1), (x, a, z(a) + h1)])
                    tone_ = np.array(rgb(luck.choice(["#9fe0de", "#d6ead8", "#7fc4d2"]))[:3]) * (1.7 if luck.random() < on else 0.45)
                    _city(p, tone)
                    p.add(w4, [(0, 1, 2, 3)] if s > 0 else [(3, 2, 1, 0)], "far panes", shine=np.tile(tone_, (4, 1)))
            _girder(p, (x + s * 0.18, y0, z(y0) + 1.0), (x + s * 0.18, y1, z(y1) + high - 0.4), 0.18, 0.18, body)
    v = np.array([(x, y, z(y) + high + 0.3) for y in (0, long) for x in (-wide / 2, wide / 2)])
    p.add(v, [(0, 1, 3, 2)], body)


# Daylight -------------------------------------------------------------------------------------------------------------------
def sunny_day(sun=(161, 42), power=1.0, fill=1.0, sheen=1.0):
    """A clear day for a big place outside: a sky from deep blue to pale at the horizon, a hard warm sun and dark shadows.
    sun: where it stands, in degrees: to the side (0 is behind the camera, 180 in front of it) and up. fill: how much light the
    sky gives into the shadows. sheen: how bright the sky overhead is for lacquer and glass, which mirror it along their folds.
    It takes the place of surroundings() and of the light."""
    to, tree = _toward(*sun), scene.world.node_tree
    if tree is None:
        scene.world.use_nodes = True
        tree = scene.world.node_tree
    _behind(tree)
    g = _Nodes(tree)
    way = g.vector("NORMALIZE", g.out(g.node("TexCoord"), "Generated"))
    z = g.xyz(way)[2]
    c = g.blend((0.075, 0.18, 0.34, 1), (0.143, 0.296, 0.439, 1), g.line(z, 0.95, 0.60, 0, 1))
    c = g.blend(c, (0.263, 0.540, 0.670, 1), g.line(z, 0.60, 0.38, 0, 1))
    c = g.blend(c, (0.820, 1.160, 1.080, 1), g.line(z, 0.40, 0.10, 0, 1))
    near = g.math("MAXIMUM", g.vector("DOT_PRODUCT", way, tuple(to)), 0)
    c = g.vector("ADD", c, g.shade((1.0, 0.90, 0.74), near ** 1200 * 60 + near ** 14 * 0.30))
    c = g.blend(c, (0.36, 0.31, 0.25, 1), g.step(z, 0.0, -0.04))
    ray = g.node("LightPath")
    seen = g.math("MAXIMUM", g.out(ray, "Is Camera Ray"), g.out(ray, "Is Glossy Ray"))
    grey = g.vector("DOT_PRODUCT", c, (0.30, 0.55, 0.15))
    even = g.vector("MULTIPLY", g.join(grey, grey, grey), (0.66 * fill, 0.70 * fill, 0.72 * fill))  # a street gets less blue than the open sky has
    c = g.blend(g.vector("ADD", g.shade(even, 0.72), g.shade(c, 0.22 * fill)), c, seen)
    around = g.node("Background", {"Color": c, "Strength": 1.0})
    around.name = "Around"
    tree.links.new(around.outputs[0], g.node("OutputWorld").inputs[0])
    if sheen:  # seen by shiny things only: it lights nothing
        high = light("sun", tuple(_toward(179, 65) * 60), 3.2 * sheen, "#eefaff", 13, (0, 0, 0))
        high.name = "Sheen"
        high.visible_diffuse = high.visible_volume_scatter = False
    return light("sun", tuple(to * 60), 8.8 * power, "#ffeed7", 0.6, (0, 0, 0))


# The air between the houses, and the whole place -----------------------------------------------------------------------------
def far_haze(clear=620.0, color="#86bcd2", bright="#dfe3da", sun=(161, 42), start=12.0):
    """Air over great distances, without the noise and the time that haze() takes: the farther a thing is, the more it takes on the
    colour of the air, and towards the sun the air is brighter. clear: at how many metres half of a thing is gone in it. sun: as in
    surroundings(). Say it after everything else stands. A thing with obj["clear air"] = 0.7 keeps 70 percent of its colours."""
    to = tuple(_toward(*sun))
    for m in bpy.data.materials:
        if m.node_tree is None or m.name.startswith(("Haze", "Steam", "halo", "rain", "Dots Stroke")):
            continue
        t = m.node_tree
        end = next((n for n in t.nodes if n.type == "OUTPUT_MATERIAL"), None)
        if end is None or not end.inputs["Surface"].links:
            continue
        old = t.nodes.get("Far air")
        if old is not None:
            t.links.new(old.inputs[1].links[0].from_socket, end.inputs["Surface"])
            t.nodes.remove(old)
        g = _Nodes(t)
        far = g.out(g.node("CameraData"), "View Distance")
        keep = g.out(g.node("Attribute", attribute_type="OBJECT", attribute_name="clear air"), "Fac")
        gone = 1 - g.math("POWER", 0.5, g.math("MAXIMUM", far - start, 0.0) / clear * (1 - keep))
        see = g.math("MULTIPLY", gone, g.out(g.node("LightPath"), "Is Camera Ray"))
        near = g.math("MAXIMUM", g.vector("DOT_PRODUCT", g.out(g.node("NewGeometry"), "Incoming"), (-to[0], -to[1], -to[2])), 0.0)
        air = g.node("Emission", {"Color": g.blend(rgb(color), rgb(bright), g.math("POWER", near, 4.0) * 0.9), "Strength": 1.0})
        mix = t.nodes.new("ShaderNodeMixShader")
        mix.name = "Far air"
        g.put(mix.inputs[0], see)
        t.links.new(end.inputs["Surface"].links[0].from_socket, mix.inputs[1])
        t.links.new(air.outputs[0], mix.inputs[2])
        t.links.new(mix.outputs[0], end.inputs["Surface"])


def _strip(p, x0, x1, y0, y1, z, look, luck, long=2.0, gap=0.0, thick=0.010):
    """A painted band along y in pieces, so that it can follow a bend."""
    n = max(1, round((y1 - y0) / long))
    l = (y1 - y0) / n
    for i in range(n):
        p.box(((x0 + x1) / 2, y0 + (i + 0.5) * l, z), (x1 - x0, l - gap + 0.002, thick), look, None, 0.001)


def _flat_ground(p, x, y, top, look, crown=0.0, lie=None, tint=None):
    """A net of points: x and y are its lines. tint: says for x and y how much lighter or darker the ground is there."""
    gx, gy = np.meshgrid(x, y)
    n, m = len(x), len(y)
    if lie is None:
        z, low, track = np.full(gx.size, top) + 0.004 * _wild(np.stack([gx.ravel(), gy.ravel()], 1), 0.5, 2, 5), np.full(gx.size, -5.0), np.zeros(gx.size)
    else:
        z, low, track = lie(gx.ravel(), gy.ravel())
    i = (np.arange(m - 1)[:, None] * n + np.arange(n - 1)).ravel()
    p.add(np.stack([gx.ravel(), gy.ravel(), z], 1), np.stack([i, i + 1, i + n + 1, i + n], 1), look, True, tint=None if tint is None else tint(gx.ravel(), gy.ravel()), pool=low, track=track)


def _kerb_ring(p, outline, tones, top, luck, wide=0.32):
    """Painted kerb stones around a place, and a dark floor within. outline: (x, y) turning left."""
    ring = np.array(_dense(_rounded(np.array(outline, float), 0.7, 6), 0.5, True))
    n = len(ring)
    for a, b in zip(range(0, n, 3), list(range(3, n, 3)) + [n]):
        for k in range(a, min(b, n)):
            q, r = ring[k], ring[(k + 1) % n]
            d = r - q
            l = math.hypot(*d)
            t = math.degrees(math.atan2(d[1], d[0]))
            c = (q + r) / 2 + np.array([-d[1], d[0]]) / max(l, 1e-6) * wide / 2
            p.box((c[0], c[1], top / 2 + 0.01), (l + 0.012, wide, top + 0.02), "paint " + tones[(a // 3) % len(tones)], (0, 0, t), 0.018)
            c = (q + r) / 2 - np.array([-d[1], d[0]]) / max(l, 1e-6) * 0.17
            p.box((c[0], c[1], 0.045), (l + 0.012, 0.34, 0.05), "paint " + tones[(a // 3) % len(tones)], (0, 0, t), 0.010)
    c = ring.mean(0)
    inner = c + (ring - c) * (1 - wide * 0.9 / np.maximum(np.linalg.norm(ring - c, axis=1), 0.5))[:, None]
    v = np.vstack([np.column_stack([inner, np.full(n, top)]), [[*c, top]]])
    p.add(v, [(k, (k + 1) % n, n) for k in range(n)], "concrete #4d4c4a")


@_part("flat carton", "cardboard sheet", "flattened box")
def _flat_carton(p, wide=1.5, long=1.1):
    """A big carton that somebody took apart: lying open on the ground with its flaps, creased, curled at one end, with tape and
    print."""
    luck, seed = p.chance, p.chance.randrange(99)
    paper = "paper #c79762"
    n, m = 34, 22

    def piece(x0, x1, y0, y1, lift, turn, look=paper, z=0.004):
        u, v = np.meshgrid(np.linspace(0, 1, n), np.linspace(0, 1, m))
        x, y = x0 + (x1 - x0) * u.ravel(), y0 + (y1 - y0) * v.ravel()
        h = z + 0.010 * np.clip(_wild(np.stack([x, y], 1), 2.2, 3, seed) + 0.25, 0, 1) + lift * np.clip(np.abs(v.ravel() * 2 - 1) - 0.55, 0, 1) ** 1.6 * (np.sign(v.ravel() - 0.5) == np.sign(turn))
        h += 0.004 * np.exp(-((x - x0 - (x1 - x0) * 0.5) / 0.012) ** 2)
        i = (np.arange(m - 1)[:, None] * n + np.arange(n - 1)).ravel()
        f = np.stack([i, i + 1, i + n + 1, i + n], 1)
        q = np.stack([x, y, h], 1)
        p.add(np.vstack([q, q - (0, 0, 0.004)]), (f, f[:, ::-1] + n * m), look, True, tint=np.tile(0.10 * _wild(q, 3.0, 3, seed + 1) - 0.22 * np.clip(_wild(q, 1.3, 2, seed + 3) - 0.2, 0, 1), 2)[:, None] * np.ones(3))
    piece(-wide / 2, wide / 2, -long * 0.22, long * 0.22, 0.0, 1)
    for k in range(4):
        x0 = -wide / 2 + k * wide / 4 + 0.008
        for s in (-1, 1):
            if luck.random() < 0.9:
                piece(x0, x0 + wide / 4 - 0.016, s * long * 0.225, s * long * luck.uniform(0.40, 0.5), luck.uniform(0.0, 0.10), 1, z=0.006)
    p.box((wide * 0.1, 0.0, 0.0165), (0.055, long * 0.40, 0.0012), "gloss #b98d55", (0, 0, 2), 0.0004)
    p.here((-wide * 0.18, -0.02, 0.019), (-90, 0, luck.uniform(-3, 3)))
    _letters(p, luck.choice(["THIS SIDE UP", "PARTS 40 KG", "KEEP DRY"]), (0, 0, 0), 0.06, "sign #4a2c18", "heavy", wide * 0.36, thick=0.0006)
    p.back()


@_part("striped block", "road block", "traffic block", "bollard block")
def _striped_block(p, high=1.05):
    """A square concrete block at the head of a traffic island, painted in red and white, with a yellow foot."""
    w = 0.62
    p.box((0, 0, 0.06), (w + 0.34, w + 0.34, 0.12), "paint #b98a22", edge=0.03)
    for i in range(4):
        a, b = 0.12 + i * (high - 0.12) / 4, 0.12 + (i + 1) * (high - 0.12) / 4
        k = 1 - 0.10 * i
        p.box((0, 0, (a + b) / 2), (w * k, w * k, b - a + 0.004), "paint " + ("#a8362a" if i % 2 == 0 else "#d9d2c4"), edge=0.022)
    p.box((0, 0, high + 0.02), (w * 0.55, w * 0.55, 0.05), "steel #5d6266", edge=0.01).round([(0.10, 0), (0.10, 0.07), (0.06, 0.12), (0, 0.13)], (0, 0, high + 0.04), "glow #ffb13a 1.5", None, 20)


@_part("planter", "concrete planter", "flower bed")
def _planter(p, wide=2.6, deep=1.8, high=0.62):
    """A bed of cast concrete with earth in it."""
    w, d, t = wide / 2, deep / 2, 0.13
    for c, s in (((0, -d + t / 2, high / 2), (wide, t, high)), ((0, d - t / 2, high / 2), (wide, t, high)), ((-w + t / 2, 0, high / 2), (t, deep, high)), ((w - t / 2, 0, high / 2), (t, deep, high))):
        p.box(c, s, "concrete #9a948a", edge=0.02)
    q = np.stack([k.ravel() for k in np.meshgrid(np.linspace(-w + t, w - t, 18), np.linspace(-d + t, d - t, 14))], 1)
    z = high - 0.10 + 0.05 * _wild(q, 2.5, 3, 4)
    i = (np.arange(13)[:, None] * 18 + np.arange(17)).ravel()
    p.add(np.column_stack([q, z]), np.stack([i, i + 1, i + 19, i + 18], 1), "clay #4a3a2a", True)
    _bits(p, [(p.chance.uniform(-w + t, w - t), p.chance.uniform(-d + t, d - t), high - 0.07) for _ in range(30)], p.chance, 0.8)


@_part("snack machine", "food machine", "candy machine", "sweets machine")
def _snack_machine(p, color="#6e2019"):
    """A heavy machine in one dark colour with a small lit window full of packets, yellow warnings, a keypad and a flap."""
    luck, w, d, h = p.chance, 1.05, 0.90, 2.02
    p.box((0, 0, h / 2 + 0.05), (w, d, h), "paint " + color, edge=0.022).box((0, 0, 0.03), (w - 0.08, d - 0.08, 0.06), "black")
    f = -d / 2
    p.box((0.12, f - 0.004, 1.34), (0.70, 0.02, 0.92), "black", edge=0.01).frame((0.12, f - 0.016, 1.34), (0.72, 0.94), 0.03, 0.03, "paint #2a0c0b")
    for k, z in enumerate((0.99, 1.30, 1.60)):
        p.box((0.12, f - 0.010, z - 0.035), (0.66, 0.02, 0.018), "steel").box((0.12, f - 0.004, z + 0.255), (0.64, 0.012, 0.012), "glow #ffe3c0 5")
        for i in range(6):
            tone = luck.choice(["#ff6a5a", "#ffd24a", "#f4efe4", "#6ad0c8", "#ff8ab0", "#8fd05a"])
            p.box((-0.13 + i * 0.10, f - 0.018, z + 0.080), (0.078, 0.02, luck.uniform(0.13, 0.19)), "glow %s 0.35" % tone, (0, luck.gauss(0, 4), 0), 0.008)
    p.box((-0.39, f - 0.010, 1.46), (0.16, 0.012, 0.13), "sign #c99a1c", edge=0.003).box((-0.39, f - 0.010, 1.25), (0.16, 0.012, 0.09), "sign #c99a1c", edge=0.003)
    p.plate([(-0.05, -0.04), (0.05, -0.04), (0, 0.045)], (-0.39, f - 0.018, 1.46), 0.003, "sign #1c1712")
    _letters(p, "HOT", (-0.39, f - 0.0175, 1.25), 0.045, "sign #1c1712", "heavy", 0.13, thick=0.001)
    p.box((-0.39, f - 0.014, 0.98), (0.15, 0.02, 0.24), "plastic #1d1e20", edge=0.006)
    for i in range(12):
        p.box((-0.43 + i % 3 * 0.04, f - 0.027, 1.05 - i // 3 * 0.045), (0.028, 0.010, 0.030), "plastic #8d8f90", edge=0.004)
    p.box((0, f - 0.006, 0.66), (0.90, 0.014, 0.045), "glow #ff7a2a 1.3", edge=0.004).box((0.10, f - 0.012, 0.36), (0.62, 0.03, 0.24), "black", edge=0.012).box((0.10, f - 0.030, 0.40), (0.56, 0.012, 0.15), "plastic #2a2b2d", (-6, 0, 0), 0.006)
    _letters(p, luck.choice(["NIBBLES", "HOT PIES", "CRUNCHO", "NOODLE BOX"]), (0.0, f - 0.0035, 1.92), 0.10, "glow #ffcf6a 1.6", "heavy", 0.8, thick=0.004)
    for s in (-1, 1):  # sides: a seam, vents
        p.box((s * (w / 2 + 0.001), 0.1, h / 2), (0.006, 0.012, h - 0.2), "black")
        for i in range(6):
            p.box((s * (w / 2 + 0.002), 0.25, 0.4 + i * 0.05), (0.008, 0.28, 0.016), "black", edge=0.002)


@_part("game machine", "arcade machine", "arcade cabinet", "prize machine")
def _game_machine(p, color="#1c3f6e"):
    """A machine to play at, standing outside: a striped orange sign, a big bright picture of a capsule, a panel with buttons."""
    luck, w, d, h = p.chance, 0.95, 0.85, 2.05
    p.box((0, 0, h / 2 + 0.03), (w, d, h), "paint " + color, edge=0.02)
    f = -d / 2
    p.box((0, f - 0.05, 1.86), (w, 0.14, 0.32), "paint #d8d4c8", (-10, 0, 0), 0.02)
    p.here((0, f - 0.125, 1.86), (-10, 0, 0))
    for k in range(7):
        p.box((-0.36 + k * 0.12, 0, 0), (0.05, 0.012, 0.25), "glow #ff7a1c 1.4", (0, 24, 0), 0.004)
    p.back()
    p.box((0, f - 0.012, 1.25), (w - 0.10, 0.03, 0.82), "glow #bfe3ea 0.9", edge=0.008)
    p.here((0.0, f - 0.034, 1.25), (0, 34, 0))  # the capsule
    p.box((0, 0, 0.12), (0.26, 0.012, 0.26), "glow #ff3a2a 1.3", edge=0.05).box((0, 0, -0.12), (0.26, 0.012, 0.26), "glow #f6f2ea 1.2", edge=0.05).box((0, -0.008, 0), (0.29, 0.010, 0.04), "sign #20242a")
    p.back()
    p.box((0, f - 0.10, 0.74), (w - 0.04, 0.24, 0.10), "paint #20242a", (18, 0, 0), 0.02)
    for i, c in enumerate(("#ff4a3a", "#ffd23a", "#4ad0ff", "#6aff8a")):
        p.round([(0.03, 0), (0.03, 0.02), (0.022, 0.028), (0, 0.030)], (-0.24 + i * 0.13, f - 0.13, 0.80), "glow %s 1.6" % c, (18, 0, 0), 14)
    p.box((0, f - 0.008, 0.36), (0.56, 0.02, 0.34), "paint #d8d4c8", edge=0.01).box((0, f - 0.02, 0.30), (0.34, 0.02, 0.16), "black", edge=0.008)


@_part("lit panels", "coloured light panel", "holo sign", "light board")
def _lit_panels(p, wide=14.0, high=11.0, words="NK", power=1.6):
    """A thin frame with a picture made of coloured light on the front of a big house: cut-off letters, stripes and a wedge."""
    w, h = wide, high
    for z in (0, h * 0.42, h):
        _many(p, [(0, 0, z)], (w, 0.25, 0.22), "dark")
    for x in (-w / 2, 0, w / 2):
        _many(p, [(x, 0, h / 2)], (0.2, 0.25, h), "dark")
    _letters(p, words, (-w * 0.02, -0.2, h * 0.83), h * 0.34, "glow #ff8a4a %g" % power, "heavy", w * 0.86, thick=0.12)
    for z, k, c in ((0.60, 0.05, "#e8d9c4"), (0.52, 0.06, "#ff8a4a"), (0.36, 0.05, "#e8d9c4"), (0.29, 0.05, "#d8464a")):
        _many(p, [(0, -0.2, h * z)], (w * 0.92, 0.1, h * k), "glow %s %g" % (c, power * 0.8))
    p.plate([(-w * 0.42, h * 0.24), (w * 0.42, h * 0.24), (0, h * 0.02)], (0, -0.2, 0), 0.1, "glow #ff5a5a %g" % (power * 0.8))
    p.plate([(-w * 0.46, h * 0.18), (-w * 0.06, h * 0.02), (-w * 0.46, h * 0.02)], (0, -0.2, 0), 0.1, "glow #5a7ad8 %g" % (power * 0.6))


@_part("light cactus", "glowing cactus", "green light figure")
def _light_cactus(p, high=5.5, color="#6fe08a", power=2.2):
    """A cactus of green light, the kind of thing that stands on a roof to be seen."""
    look, r = "glow %s %g" % (color, power), high * 0.085
    p.tube([(0, 0, 0), (0, 0, high * 0.5), (0, 0, high)], [r, r * 1.1, r * 0.55], look, 14)
    for s, a, b in ((-1, 0.36, 0.72), (1, 0.48, 0.86)):
        p.bent([(0, 0, high * a), (s * high * 0.22, 0, high * a), (s * high * 0.22, 0, high * b)], r * 0.72, look, 12, high * 0.07)
    _many(p, [(0, 0, -0.15)], (high * 0.5, high * 0.3, 0.3), "dark")


def boulevard(long=76.0, bend=84.0, seed=1, people=6, cars=4, city=True, walker=None, air=1.0, sun=(161, 42), day=True, towers=True):
    """A wide road in the sun in a city of giants. It begins at the camera's feet and bends to the right: painted kerbs, steel rails,
    a walk with palms, fences with razor wire, a tower of billboards, a traffic island, cars, and houses of a hundred metres with a
    bridge between them. Stand at (0, 0, 1.6), look along +y and use a wide lens (14 to 24). It brings its own sun and sky; day=False
    leaves the light to you. air: how hazy it is, 0 to 3; sun: where it stands, as in sunny_day(). people: how many walk there;
    walker: see walkers(). city: with the houses behind. A wedge car at (0.05, 5.3, 0), turned by -32, makes a good hero."""
    luck, out, turn0 = random.Random(seed * 71 + 5), [], -26.0
    o0, spin = Vector((-0.12, 1.62, 0)), Matrix.Rotation(math.radians(turn0), 3, "Z")
    at = lambda u, y, z=0.0: tuple(o0 + spin @ Vector(_bowed((u, y, z), bend)))
    way = lambda y: turn0 - math.degrees(y / bend)

    def spot(x, y, z=0.0):
        """A place measured beside the usual bend, moved to where it is beside this one."""
        q = spin.transposed() @ (Vector((x, y, 0)) - o0)
        return at(84.0 - math.hypot(84.0 - q.x, q.y), math.atan2(q.y, 84.0 - q.x) * 84.0, z)

    def add(name, x, y, z=0.0, turn=0.0, size=1.0, **said):
        o = put(name, spot(x, y, z), turn, size, seed=said.pop("seed", luck.randrange(3)), **said)
        out.append(o)
        return o
    # the ground: asphalt, painted stones, the walk
    p, y0, y1, top = _Parts(seed), -16.0, long - 16.0, 0.17
    left, right, second, far = -4.42, 4.2, 7.05, 13.0
    _looks["boulevard road"] = _asphalt("#625853", 0.0, [("#efe9dc", left, 0.13, 1, 0, 0, 0), ("#f4f0e6", 0.0, 0.17, 2.8, 3.0, 0, 0), ("#dba53a", right, 0.13, 1, 0, 0, 0), ("#dba53a", second, 0.13, 1, 0, 0, 0), ("#efe9dc", far - 0.55, 0.13, 1, 0, 0, 0)], seed, 0.0, 0.22, True, 0.72)
    _looks["boulevard walk"] = _asphalt("#6a6a6b", 0.0, [], seed + 3, 0.0, 0.35, True, 0.5)
    if "tar" not in _looks:
        _looks["tar"], _looks["still water"] = _tar_look(), _still_water()
    lie = _Lie(long, 27.4, 0.0, seed, None, 0.8, 0.02)
    lie.wheels = [-2.95, -1.42, 1.05, 2.55, 9.3, 10.9]
    lie.skids = [(luck.choice(lie.wheels) + luck.uniform(-0.3, 0.3), luck.uniform(-4, 30), luck.uniform(2.5, 7.0), luck.uniform(-0.06, 0.06)) for _ in range(9)]
    rows = y0 + (y1 - y0) * np.linspace(0, 1, 430) ** 1.0
    _flat_ground(p, np.concatenate([np.arange(-5.03, 4.6, 0.085), np.arange(4.7, 13.3, 0.17)]), rows, 0.0, "boulevard road", lie=lie)
    for y in (16.65, 37.0):  # a pale joint across the road
        _strip(p, 0.75, 3.95, y - 0.26, y + 0.26, 0.024, "concrete #b0a697", luck)
    _mended_far = [(-1.9, 13.0), (1.9, 21.0), (9.8, 9.0)]
    for a, b in _mended_far:  # a few dark lines of tar
        _tar(p, lie, [(a, b), (a + 0.05, b + 2.2), (a + luck.uniform(-0.3, 0.3), b + 5.0), (a + luck.uniform(-0.5, 0.5), b + 8.0)], 0.035, luck)
    drain = (0.65, 2.90)
    for a, b in ((y0, drain[0] - 0.02), (drain[1] + 0.02, y1)):
        _painted_kerbs(p, -5.07, -1, a, b, top, luck)
    _painted_kerbs(p, far, 1, y0, y1, top, luck)
    _paved(p, -6.95, -5.42, y0, y1, top, luck, "flags", None, seed, 0.0, 0.45, "#b3aa98")
    _flat_ground(p, np.arange(-11.0, -6.9, 0.16), np.arange(y0, y1, 0.3), top, "boulevard walk")
    for y in np.arange(y0 + 2.0, y1, 4.6):  # wide joints across the walk
        p.box((-8.97, y, top + 0.004), (4.0, 0.10, 0.010), "concrete #8d8578", None, 0.001)
    _paved(p, -17.6, -11.02, y0, y1, top, luck, "flags", None, seed + 1, 0.0, 0.35, "#b0a794")
    _strip(p, -11.75, -11.25, y0, y1, top + 0.006, "paint #cfc9bb", luck)
    _strip(p, -14.0, -12.1, y0, y1, top + 0.006, "paint #1f62a0", luck)
    _paved(p, far + 0.36, far + 9.0, y0, y1, top, luck, "flags", None, seed + 2, 0.0, 0.3, "#a59c8b")
    _kerb_ring(p, [(5.5, 16.2), (6.3, 16.7), (6.75, 18.6), (6.8, 24.0), (6.8, y1 - 2), (4.55, y1 - 2), (4.5, 24.0), (4.5, 20.0), (4.85, 17.2)], ["#1c5c9c", "#1c5c9c", "#2a6cab"], top, luck)
    _bits(p, [(luck.uniform(-4.9, 13.0), luck.uniform(-1, 30), 0.03) for _ in range(150)] + [(luck.uniform(-17, -5.4), luck.uniform(-2, 24), top + 0.004) for _ in range(120)] + [(luck.gauss(-4.6, 0.12), luck.uniform(-3, 24), 0.075) for _ in range(120)], luck, 0.3)
    p.bow(bend)
    out.append(_on_its_feet(p.done("Boulevard"), tuple(o0), turn0))
    q = _Parts(seed)
    q.box((0, 260, -0.06), (1500, 1200, 0.1), "concrete #6d675e", edge=0.01)
    out.append(_on_its_feet(q.done("Ground"), (0, 0, 0)))
    # along the road
    put_at = lambda name, u, y, z, t, **said: out.append(put(name, at(u, y, z), way(y) + t, seed=said.pop("seed", luck.randrange(3)), **said))
    put_at("kerb drain", -5.07, sum(drain) / 2, 0.03, 90, wide=drain[1] - drain[0])
    for y in [-5.43, -1.15, 3.13] + [9.70 + 4.28 * k for k in range(int((long - 30) / 4.28))]:  # with a gap where people cross
        put_at("safety rail", -6.16, y, top, 90)
    add("flat carton", -3.45, 3.12, 0.03, 8, seed=0)
    add("papers", -2.45, 2.60, 0.03, 30, wide=0.35, count=2, cartons=0, soaked=0.05)
    add("papers", -3.05, 3.95, 0.03, 70, 0.55, wide=0.05, count=1, cartons=0, soaked=0.05)
    add("papers", 4.44, 5.55, 0.03, 15, 0.65, wide=0.10, count=2, cartons=0, soaked=0.05)
    add("light bar", 16.4, 16.5, top, -48.5)
    add("light bar", 30.1, 28.3, top, -48)
    add("striped block", 15.3, 14.9, top, -45)
    # left of the walk
    add("flood lamp", -11.1, 9.2, top, 40, head=0.44)
    add("flood lamp", -4.7, 18.0, top, -120)
    add("flood lamp", 12.5, 36.0, top, -110)
    add("palm", -9.0, 18.0, top, 0, high=21.5, thick=0.38, skirt=0.58, leaves=52, seed=0)
    add("planter", -8.7, 17.9, top, 46, wide=3.6)
    add("palm bush", -8.0, 17.4, top + 0.45, 0, seed=0, high=3.1)
    add("palm bush", -9.3, 17.0, top + 0.45, 70, seed=1, high=2.7)
    add("palm bush", -6.7, 18.2, top + 0.45, 160, seed=2, high=2.4)
    add("palm", 11.9, 32.3, top, 0, 1.25, high=10.1, thick=0.25, skirt=0.12, seed=1)
    add("palm bush", 10.4, 31.8, top, 20, 0.9, seed=2)
    add("palm bush", 13.4, 33.4, top, 90, seed=0)
    add("palm", 32.2, 37.0, top, 0, 1.25, high=10.2, thick=0.25, skirt=0.12, seed=2)
    add("spiked fence", -13.35, 14.1, top + 0.42, 19, wide=3.07, high=2.05)
    add("spiked fence", -16.3, 13.1, top + 0.42, 19, wide=3.07, high=2.05)
    add("spiked fence", -12.05, 15.95, top + 0.42, 96, wide=2.72, high=2.05)
    add("spiked fence", -12.3, 18.7, top + 0.42, 96, wide=2.72, high=2.05)
    for x, y, t in ((-12.35, 13.75, 20), (-14.7, 12.9, 20), (-11.0, 16.6, 60), (-4.6, 21.6, 47), (-2.9, 23.4, 46), (4.0, 29.5, 42), (5.8, 31.1, 40)):
        add("concrete barrier", x, y, top, t)
    for k in range(4):
        add("wire fence", -11.7 + 14.8 * (k + 0.5) / 4, 20.4 + 15.6 * (k + 0.5) / 4, top, 46.5, wide=5.36, high=5.6)
    for k in range(6):
        add("wire fence", 5.9 + 24.9 * (k + 0.5) / 6, 41.8 + 24.2 * (k + 0.5) / 6, top, 44.2, wide=5.78, high=4.2)
    for k, (kind, size) in enumerate((("snack machine", 1.18), ("snack machine", 1.14), ("game machine", 1.12))):
        add(kind, -5.75 + k * 1.28, 19.3 + k * 0.86, top, 34, size, seed=k)
    for k in range(4):
        add("locker", -1.9 + k * 1.0 + (0.7 if k == 3 else 0), 24.6 + k * 0.95 + (0.6 if k == 3 else 0), top, 40, 1.12)
    add("billboard tower", -27.6, 29.0, 0, 31, first=9.3, step=6.0, adverts=["razor", "club", "noodles"])
    for x, y, z, r, h in ((-27.2, 24.8, 2.45, 2.45, 3.4), (-27.4, 32.2, 3.3, 1.5, 2.5), (-22.6, 33.5, 2.9, 1.3, 2.4)):
        out.append(put("storage tank", spot(x, y, z), 20, radius=r, high=h))
    q = _Parts(seed)  # what the tanks stand on
    for x in (-30.0, -26.9, -23.6):
        for y in (22.4, 26.8):
            _girder(q, (x, y, 0), (x, y, 2.2), 0.35, 0.35, "paint #3b2a28")
            _girder(q, (x, y, 0.3), (x + 2.9, y, 2.1), 0.20, 0.20, "paint #7a3a26")
    q.box((-26.8, 24.6, 2.28), (8.4, 6.2, 0.32), "paint #2f3338", edge=0.02).box((-26.8, 21.44, 2.24), (8.4, 0.10, 0.44), "paint #a8571d", edge=0.02)
    q.box((-25.6, 32.4, 1.55), (9.6, 5.0, 3.1), "paint #3a3a40", edge=0.05).box((-22.0, 29.8, 2.9), (4.2, 1.2, 1.5), "paint #5a2f2a", edge=0.05)
    q.box((-16.7, 26.0, 2.75), (1.9, 1.6, 0.9), "paint #6a2c26", edge=0.05)  # rusty beams on a rack, further back
    for k in range(4):
        _girder(q, (-17.6 + k * 0.75, 26.3, 2.4), (-14.2 + k * 0.7, 27.3, 0.3), 0.30, 0.30, "paint #6a2c26")
        q.tube([(-22.0 + k * 0.5, 27.6, 0.4), (-22.0 + k * 0.5, 27.6, 3.2 + 0.2 * k), (-19.5 + k * 0.5, 28.6, 3.6 + 0.2 * k)], 0.13, luck.choice(["paint #8d9093", "copper", "paint #7a7f82"]), 10)
    for i in range(14):  # cases, pumps and pipes that fill the yard
        x, y = luck.uniform(-24.0, -13.5), luck.uniform(20.0, 25.0)
        h = luck.uniform(0.6, 1.7)
        q.box((x, y, h / 2 + 0.17), (luck.uniform(0.6, 1.8), luck.uniform(0.6, 1.4), h), "paint " + luck.choice(["#3b4046", "#2c3a42", "#5a4434", "#4a4d50", "#6b3f1f"]), (0, 0, luck.uniform(0, 90)), 0.03)
    q.box((-14.9, 14.6, 0.38), (6.2, 0.30, 0.44), "concrete #6f6d69", (0, 0, 19), 0.02).box((-12.18, 17.3, 0.38), (5.6, 0.30, 0.44), "concrete #6f6d69", (0, 0, 96), 0.02)
    out.append(_on_its_feet(q.done("Platform")))
    # right
    add("billboard", 22.2, 19.6, 0, -104, legs=4.25, wide=4.5, high=1.6, advert="loan", second="trip")
    add("billboard", 22.5, 44.0, 0, -16, legs=1.0, wide=4.6, high=2.7, advert="scent")
    add("billboard", 40.0, 54.0, 0, -32, legs=0.9, wide=5.6, high=2.6, advert="tea")
    for k in range(5):
        add("locker", 38.0 + k * 1.35, 47.0 - k * 0.6, top, -30, 1.1)
    q = _Parts(seed + 4)
    q.here((34.0, 23.5, 0), (0, 0, -46))
    q.box((0, 0, 4.05), (17, 8.5, 0.42), "paint #22272e", edge=0.04).box((0, -4.2, 3.86), (17, 0.10, 0.62), "paint #2f3a44", edge=0.02).box((0, 4.0, 2.0), (17, 0.25, 4.0), "paint #1c2025")
    for k in range(6):
        q.box((-8.0 + k * 3.2, -3.9, 2.0), (0.24, 0.24, 4.0), "paint #20252b", edge=0.02).box((-6.4 + k * 3.2, 3.8, 1.6), (2.5, 0.12, 2.3), luck.choice(["glow #ffd9a0 0.5", "glow #9fd8e0 0.4", "paint #2b2320", "paint #30343a"]), edge=0.01)
        q.box((-7.0 + k * 3.0, 1.2, 0.6), (1.9, 0.8, 1.2), "paint " + luck.choice(["#3a2a24", "#28323a", "#4a2a20"]), edge=0.03)
    q.box((-5.8, -2.4, 1.75), (0.75, 0.08, 1.05), "glow #7fd0f0 1.6", edge=0.02).back()
    q.here((55, 77, 3.0), (0, 0, -34)).box((0, 2.5, 4.0), (17, 6.0, 8.0), "paint #55626c", (-26, 0, 0), 0.1)
    for k in range(10):
        _girder(q, (-8.4 + k * 1.75, -2.9, 0.0), (-6.6 + k * 1.75, 0.9, 7.8), 0.55, 0.5, "paint #dfe3e2")
    q.back()
    out.append(_on_its_feet(q.done("Dark roof")))
    for x, y in ((25.0, 22.5), (26.3, 21.6), (27.6, 20.7)):
        add("snack machine", x, y, top, -52, 1.2)
    if cars > 0:
        for i, (name, x, y, t, said) in enumerate((("box van", 4.9, 14.1, -36, dict(color="#efece3")), ("wedge car", 10.4, 20.5, -41, dict(color="#c9c5ba", stripe="#a9a69c", wheels=("#1c1c1e", "#2a2b2e"), words="", picture=False, trim="#8a8c8c")), ("box van", 17.6, 27.4, -47, dict(color="#5a1c22")), ("box van", 23.7, 30.8, -52, dict(color="#1b1f25")))):
            if i < cars:
                add(name, x, y, 0.035, t, lights=True, power=3, **(dict(bright=5, size=0.88) if name == "box van" else {}), **said)
    if city:
        out += _city_of_giants(luck, towers)
    if people:
        lane = [((-6.65, 7.0), 118), ((-8.6, 9.8), 130), ((-8.0, 12.6), 160), ((-3.2, 14.0), -20), ((-0.9, 21.0), 150), ((0.6, 22.0), 100), ((2.2, 23.6), 130), ((-6.8, 14.4), -30), ((7.0, 28.5), 150), ((23.0, 23.5), 60)]
        out += walkers([(spot(x, y, top), t) for (x, y), t in lane[:people]], walker, seed)
    if day:
        sunny_day(sun)
    if air > 0:
        far_haze(620.0 / air, sun=sun)
    return out


def _city_of_giants(luck, towers=True):
    """The houses behind boulevard(), each where the eye wants it, seen from (0, 0, 1.6)."""
    out = []

    def tower(kind, x, y, w, h, turn=0.0, z=0.0, clear=0.0, **said):
        o = put("mega tower", (x, y, z), turn, seed=luck.randrange(3), kind=kind, wide=w, high=h, **said)
        o["clear air"] = clear
        out.append(o)

    def sign(name, x, y, z, turn=0.0, clear=0.2, **said):
        o = put(name, (x, y, z), turn, seed=0, **said)
        o["clear air"] = clear
        o.visible_glossy = False  # its colour would stand in every lid of a car
        out.append(o)
    if towers:
        tower("stack", -41.5, 106, 13, 115, tone="#5b6875", lit=0.6, words="Q9")
        tower("terraces", -26.5, 88, 33, 29, tone="#8c9dad", lit=0.25)
        tower("cut", -30.2, 161, 21, 124, tone="#5d6a7c", lit=0.85)
        tower("cut", -7.9, 162, 21.5, 127, tone="#5a6779", lit=0.85)
        tower("cut", 14.9, 160, 21.5, 128, tone="#566375", lit=0.85)
        tower("cut", 38.5, 172, 19, 132, tone="#46525f", lit=0.4)
        tower("ribs", 9.5, 98, 15, 36, tone="#6f8288", lit=0.45)
        tower("hall", 26.4, 78, 24, 23.5, z=7.0, tone="#4a4a4c", trim="#dc8f62", lit=0.8, words="MOMIJI")
        tower("blocks", 70, 128, 22, 88, tone="#30485a", lit=0.45, clear=0.3)
        tower("blocks", 107, 172, 36, 180, -28, tone="#2c4354", lit=0.5, clear=0.3)
        tower("ribs", 78, 121, 17, 46, -30, tone="#35525c", lit=0.4, clear=0.3)
        tower("blocks", 92, 122, 21, 66, -20, tone="#283c4a", lit=0.4, clear=0.4)
        tower("crown", 83, 95, 15.6, 113, -40, tone="#2b4252", trim="#d98a55", lit=0.6, clear=0.3, words="LUMENA")
        tower("crown", 117, 104, 16.2, 121, -47, tone="#263a49", trim="#d98a55", lit=0.55, clear=0.35)
        tower("blocks", 141, 100, 26, 125, -50, tone="#20313d", lit=0.3, clear=0.4)
        tower("terraces", 80, 88, 34, 22, -38, tone="#34495a", lit=0.5, clear=0.3)
        tower("ribs", 64, 96, 15, 12, -30, tone="#9aa7ad", lit=0.2, clear=0.2)
        tower("gate", -195, 246, 140, 92, 12, tone="#5a7484")
        tower("blocks", -548, 700, 40, 190, tone="#6b8494", clear=-2.5)
        tower("blocks", -330, 620, 60, 120, tone="#6b8494", clear=-2.0)
        q = _Parts(3)
        q.box((26.4, 78, 3.5), (25, 15, 7), _city(q, "#55504c"), edge=0.05)
        out.append(_on_its_feet(q.done("Plinth")))
        o = put("sky bridge", (47.3, 10, 85), -2.6, seed=0, long=152, wide=24.5, high=21.0, drop=32.4)
        o.visible_shadow = False  # it hangs far over the frame, and the road under it wants its sun
        o["clear air"] = 0.35
        out.append(o)
    sign("roof sign", -20.0, 146, 76.5, words="TSURUGAMI", wide=31, color="#ff3f3a", emblem="crane", power=1.7)
    sign("roof sign", 7.7, 66, 23.4, words="SKYLARK\nAIR", wide=13.4, color="#e6fbf4", emblem="orbit", power=2.6, board="#143038", style="block")
    sign("light cactus", 8.0, 66.5, 30.6, high=4.4)
    sign("lit panels", -32, 148, 55.7, wide=15.5, high=12.0)
    sign("roof sign", 60.6, 100, 37.5, -20, words="VIA NORTE", wide=9.5, color="#e8efe9", emblem="moon", power=1.4)
    sign("roof sign", 68.6, 75, 16.0, -40, words="TAMARIND STUDIOS", wide=16.5, color="#ffe6ad", power=1.8, board="#1d2a33")
    q = _Parts(5)
    for x, a, b in ((8.75, 8.6, 22.9), (10.1, 7.4, 22.9), (11.5, 11.8, 22.9)):  # poles of light under the white sign
        q.box((x, 66.4, (a + b) / 2), (0.26, 0.26, b - a), "glow #eafaf5 2.4", edge=0.04)
    for i, c in enumerate("NAMIKO"):
        _letters(q, c, (-6.3, 148, 62 - i * 3.1), 2.3, "glow #3f78ff 2.0", "heavy", 3.2, thick=0.2)
    q.box((-6.3, 148.6, 54), (4.0, 0.4, 20), "paint #10141c", edge=0.05)
    q.box((36, 148, 89.5), (5.6, 0.5, 15), "paint #14161c", edge=0.05)
    for i, (w, c) in enumerate((("SILK", "#f2d9d0"), ("BOREAL", "#ff7a9a"), ("KINO 9", "#ff4a3a"), ("CORE", "#ff4a3a"), ("O", "#ff6a4a"))):
        _letters(q, w, (36, 147.6, 95 - i * 2.8), 1.5, "glow %s 1.6" % c, "heavy", 4.6, thick=0.1)
    q.hoop((-22.0, 18.0, 13.6), 0.42, 0.045, "glow #ff3a30 7", "y", 40, 8)
    out.append(_on_its_feet(q.done("Lights of the city")))
    return out
