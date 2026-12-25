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


def _leafy(color="#7d8f3a", through=0.45, cloth=False):
    """A leaf: light shines through it, and its skin is a little glossy. cloth: thin cloth instead, even in its colour and dull."""
    m = material(color, roughness=0.55)
    g = _Nodes(m.node_tree)
    s = next(n for n in m.node_tree.nodes if n.type == "BSDF_PRINCIPLED")
    s.inputs["Specular IOR Level"].default_value = 0.3
    end = next(n for n in m.node_tree.nodes if n.type == "OUTPUT_MATERIAL")
    at = g.out(g.node("TexCoord"), "Object")
    c = g.vector("MULTIPLY", g.shade(rgb(color)[:3], g.line(g.noise(at, 5.0, 3), 0.3, 0.7, 0.96 if cloth else 0.72, 1.04 if cloth else 1.25)), g.vector("ADD", g.stored("tint"), (1.0, 1.0, 1.0)))
    g.put(s.inputs["Base Color"], c)
    if cloth:
        s.inputs["Roughness"].default_value, s.inputs["Specular IOR Level"].default_value = 0.95, 0.0
    glow = g.node("BsdfTranslucent", {"Color": c if cloth else g.vector("MULTIPLY", c, (1.22, 1.28, 0.80))})
    mix = m.node_tree.nodes.new("ShaderNodeMixShader")
    mix.inputs[0].default_value = through
    m.node_tree.links.new(s.outputs[0], mix.inputs[1])
    m.node_tree.links.new(glow.outputs[0], mix.inputs[2])
    m.node_tree.links.new(mix.outputs[0], end.inputs["Surface"])
    m["plain"] = True
    return m


@_part("safety rail", "railing", "guard rail", "street railing", "pedestrian barrier")
def _safety_rail(p, wide=3.9, high=0.95, color="#d97f45", worn=0.6):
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
    bar(w, high, 0.19, 0.078)
    bar(w - 0.112, high - 0.145, 0.125, 0.066)
    for s in (-1, 1):
        x = s * (w - 0.056)
        p.box((x, 0, 0.40 * high), (0.08, 0.030, 0.060), "dark", edge=0.004)
        p.box((x, 0, 0.008), (0.26, 0.17, 0.016), "dark", edge=0.004)
        for q, z in ((s * w, 0.38 * high), (s * (w - 0.112), 0.38 * high), (s * w, 0.05), (s * (w - 0.112), 0.05)):
            for e in (-1, 1):
                p.round([(0.017, 0), (0.017, 0.006), (0.010, 0.010), (0, 0.010)], (q, e * 0.026, z), "paint #8a4a22", (90 if e < 0 else -90, 0, 0), 8, False)
        p.bolts([(x + a, b, 0.016) for a in (-0.11, 0.11) for b in (-0.055, 0.055)], 0.011, "steel", (0, 0, 0))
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


def _painted_kerbs(p, x, side, y0, y1, top, luck, tones=("#246f9b", "#1f6a97", "#2c769f", "#c98f38"), long=1.75, wide=0.34, foot=0.52, plates=()):
    """Kerb stones with thick coloured paint, and flat ones at their foot where the water runs. side: 1 when the pavement is at
    larger x. plates: from where to where a raised stone in the last tone lies on the flat ones, [(from, to), ...]."""
    q = lambda a, b: ((2 * x + side * (a + b)) / 2, abs(b - a))
    y = y0
    while y < y1 - 0.05:
        l = min(long * luck.uniform(0.92, 1.08), y1 - y)
        t = luck.uniform(-0.010, 0.008)
        c, w = q(0.0, wide)
        p.box((c, y + l / 2, top / 2 + t), (w, l - 0.014, top + 0.02), "paint " + luck.choice(tones[:3]), (0, luck.gauss(0, 0.6), luck.gauss(0, 0.15)), min(0.022, wide * 0.12))
        c, w = q(-foot, -0.008)
        p.box((c, y + l / 2, 0.028 + t * 0.4), (w, l - 0.014, 0.075), "paint " + luck.choice(tones[:3]), (0, side * -1.6 + luck.gauss(0, 0.4), 0), 0.012)
        y += l
    for a, b in plates:
        a, b = max(a, y0), min(b, y1)
        if b - a > 0.2:
            c, w = q(-foot * 0.72, -foot * 0.10)
            p.box((c, (a + b) / 2, 0.095), (w, b - a - 0.012, 0.085), "paint " + tones[3], (0, side * -1.2, 0), 0.014)


@_part("kerb drain", "kerb ramp", "street drain", "long drain")
def _kerb_drain(p, wide=2.9, high=0.20, lean=0.15, grate=0.40):
    """A steel piece in the kerb where the road drains: a slanting front of black plates in a rusty frame, and a grate at its foot.
    It looks towards -y."""
    luck, n = p.chance, max(2, round(wide / 0.50))
    frame, rust = "paint #ebe4d4", "paint #94603f"
    p.add(np.array([(-wide / 2, 0.02, 0), (wide / 2, 0.02, 0), (wide / 2, lean, high), (-wide / 2, lean, high)]), [(0, 1, 2, 3)], "black")
    p.box((0, 0.012, 0.022), (wide, 0.055, 0.045), rust, (0, 0, 0), 0.006).box((0, lean - 0.005, high - 0.006), (wide, 0.050, 0.034), frame, (0, 0, 0), 0.006)
    t = math.degrees(math.atan2(high, lean))
    for i in range(n + 1):
        x = -wide / 2 + wide * i / n
        w = 0.085 if i in (0, n) else 0.050
        p.box((x + (0.03 if i == 0 else -0.03 if i == n else 0), lean / 2 - 0.006, high / 2), (w, math.hypot(high, lean), 0.030), frame if i in (0, n) or luck.random() < 0.4 else rust, (t, 0, 0), 0.006)
    for i in range(n):
        x, w = -wide / 2 + wide * (i + 0.5) / n, wide / n - 0.07
        p.box((x, lean / 2 + 0.006, high / 2), (w, math.hypot(high, lean) - 0.075, 0.016), "rubber #161718", (t, 0, 0), 0.006)
        for s in (-1, 1):
            p.bolts([(x + s * (w / 2 - 0.03), lean * k + 0.006 - 0.008, high * k) for k in (0.25, 0.75)], 0.008, "steel", (90 - (90 - t), 0, 0))
    p.box((0, lean + 0.045, high - 0.004), (wide, 0.05, 0.016), frame, edge=0.004)
    g = -grate / 2
    p.box((0, g, 0.004), (wide + 0.1, grate, 0.012), "black", None, 0.001)
    for y in (-grate + 0.015, -0.005):
        p.box((0, y, 0.012), (wide + 0.1, 0.03, 0.022), rust, edge=0.004)
    p.box((0, g, 0.012), (wide + 0.08, grate - 0.05, 0.010), "paint #3b3a38", edge=0.002)
    for e in (-1, 1):  # its ends are plain rusty plates
        p.box((e * (wide / 2 + 0.03), g, 0.016), (0.17, grate, 0.020), rust, edge=0.003)
    rows = max(3, int(grate / 0.075))
    for i in range(n):  # long slots in rows
        for j in range(rows):
            _many(p, [(-wide / 2 + wide * (i + 0.5) / n + e * wide / n * 0.23, g + (j - (rows - 1) / 2) * (grate - 0.10) / rows, 0.0165) for e in (-1, 1)], (wide / n * 0.40, 0.024, 0.004), "black")
        p.box((-wide / 2 + wide * i / n, g, 0.015), (0.022, grate - 0.04, 0.012), rust, edge=0.003)
    for _ in range(int(wide * 14)):  # where the paint came off, rust looks out
        k, x = luck.random(), luck.uniform(-0.5, 0.5) * wide
        w = luck.uniform(0.02, 0.10)
        if k < 0.45:
            p.box((x, lean + luck.uniform(-0.02, 0.05), high + 0.012), (w, luck.uniform(0.01, 0.05), 0.002), rust, (0, 0, luck.uniform(-20, 20)), 0.0008)
        elif k < 0.8:
            p.box((luck.choice([-1, 1]) * (wide / 2 - 0.03) + luck.uniform(-0.03, 0.03), lean * 0.5 - 0.024 + luck.uniform(-0.05, 0.05) * lean, high * 0.5 + luck.uniform(-0.45, 0.45) * high), (0.03, luck.uniform(0.02, 0.07), 0.002), rust, (t, 0, luck.uniform(-20, 20)), 0.0008)
    _bits(p, [(luck.uniform(-0.5, 0.5) * wide, luck.uniform(-grate, 0.0), 0.024) for _ in range(14)], luck, 0.6)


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


def _razor(p, line, r=0.24, turns=9, luck=None, thick=0.0065, look="zinc", wild=0.0, blade_=1.0):
    """Razor wire: a coil along a line, with small blades on it. turns: how many per metre. wild: 1 is a tangle, 0 a neat coil.
    blade_: how big its blades are."""
    q = np.array(line, float)
    long = np.linalg.norm(np.diff(q, axis=0), axis=1).sum()
    m = int(long * turns * 14)
    path = _even_places(q, m)
    d = np.gradient(path, axis=0)
    d /= np.linalg.norm(d, axis=1, keepdims=True)
    a = np.cross(d, (0, 0, 1.0))
    a /= np.linalg.norm(a, axis=1, keepdims=True)
    b = np.cross(a, d)
    t = np.arange(m + 1) * math.tau / 14
    t = t + wild * 2.6 * _wild(path, 1.9, 3, int(turns * 7 + 3))
    k = r * (1 + 0.16 * _wild(path, 1.3, 3, 5) + wild * 0.55 * _wild(path, 4.0, 2, int(turns * 5)))
    coil = path + a * (k * np.cos(t))[:, None] + b * (k * np.sin(t))[:, None] + 0.03 * _wild(path, 2.1, 2, 7)[:, None] * b + wild * 0.12 * _wild(path, 5.0, 2, int(turns * 3))[:, None] * d
    p.tube(coil, thick, look, 4)
    way = np.gradient(coil, axis=0)
    way /= np.linalg.norm(way, axis=1, keepdims=True)
    spin = np.random.default_rng(4).random(len(coil)) * math.tau
    side = np.cross(way, d)
    side /= np.maximum(np.linalg.norm(side, axis=1, keepdims=True), 1e-6)
    out = np.cos(spin)[:, None] * side + np.sin(spin)[:, None] * np.cross(way, side)
    blade = np.stack([coil - way * 0.030 * blade_, coil + out * 0.016 * blade_, coil + way * 0.030 * blade_, coil - out * 0.016 * blade_], 1)
    p.add(blade.reshape(-1, 3), np.arange(len(coil) * 4).reshape(-1, 4), "steel #b9bcbd")
    return p


@_part("wire fence", "razor wire fence", "security fence", "tall fence")
def _wire_fence(p, wide=5.2, high=5.6, slats=True):
    """A high fence: steel posts in pairs, rows of short steel plates on wires that sag and glitter in the sun, a net of wire, and
    thick rolls of razor wire on top."""
    luck, bays = p.chance, max(1, round(wide / 2.6))
    rng = np.random.default_rng(luck.randrange(9999))
    bay = wide / bays
    for i in range(bays + 1):
        x = -wide / 2 + i * bay
        for s in (-1, 1):
            p.box((x + s * 0.14, 0, high / 2), (0.085, 0.11, high), "paint #4a4d50", edge=0.012)
            p.rod((x + s * 0.14, 0, high - 0.03), (x + s * 0.14, -0.32, high + 0.42), 0.022, "paint #4a4d50", 6).rod((x + s * 0.14, 0, high - 0.03), (x + s * 0.14, 0.30, high + 0.42), 0.022, "paint #4a4d50", 6)
        p.box((x, 0, 0.02), (0.55, 0.30, 0.04), "steel", edge=0.006)
        for z in (high * 0.25, high * 0.5, high * 0.75):
            p.box((x, 0, z), (0.30, 0.04, 0.06), "paint #4a4d50", edge=0.006)
    rows = max(2, int((high - 0.5) / 0.55))
    for k in range(rows if slats else 0):
        z = 0.45 + k * (high - 0.75) / (rows - 1)
        for i in range(bays):
            n, x0, sag = int(bay / 0.21), -wide / 2 + i * bay, luck.uniform(0.03, 0.13)
            t = (np.arange(n) + 0.5) / n
            low = lambda t: z - sag * 4 * t * (1 - t)
            for e in (-0.035, 0.035):
                p.tube([(x0 + bay * q, -0.05, low(q) + e) for q in np.linspace(0, 1, 8)], 0.0045, "zinc", 4)
            keep = rng.random(n) > 0.04
            q = t[keep]
            a = rng.normal(0.74, 0.25, len(q))  # each a little bent, so that some catch the sun and others do not
            c = np.stack([x0 + bay * q, np.full(len(q), -0.055), low(q)], 1)
            l, u = np.stack([rng.uniform(0.078, 0.104, len(q)), 0 * q, 0 * q], 1), np.stack([0 * q, np.sin(a), np.cos(a)], 1) * 0.066
            v = np.stack([c - l - u, c + l - u, c + l + u, c - l + u], 1).reshape(-1, 3)
            f = np.arange(len(q) * 4).reshape(-1, 4)
            p.add(np.vstack([v, v + (0, 0.004, 0)]), np.vstack([f, f[:, ::-1] + len(v)]), "steel #d2d4d2" if (k + i) % 4 == 0 else "paint #e6e5dc", tint=np.tile(np.repeat(rng.normal(0.10, 0.18, len(q))[:, None], 4, 0), (2, 1)) * np.ones(3))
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
    _razor(p, [(-wide / 2, 0, high + 0.24), (wide / 2, 0, high + 0.24)], 0.27, 5, None, 0.009, "dark", 1.0, 1.7)
    _razor(p, [(-wide / 2, -0.22, high + 0.22), (wide / 2, -0.22, high + 0.22)], 0.24, 6, None, 0.008, "steel #c3c5c4", 1.0, 1.7)


def _fans(p, spots, look, luck, long=(0.75, 1.15), stalk=(0.6, 1.0), blades=26, droop=0.5, spread=250, thin=1.0, tips=0.0, stem=1.0):
    """Leaves of a fan palm: at the end of a stalk many folded blades spread like a hand, and their tips hang. spots: the foot of
    each leaf, which way it goes, how much it is tinted and, if you like, how much more than droop it hangs. thin: how broad a
    blade is, 1 when they touch at their middle. tips: how much paler and dry their ends are. stem: how thick its stalk is."""
    verts, faces, tints, n = [], [], [], 0
    rng = np.random.default_rng(luck.randrange(9999))
    steps = np.array([0.0, 0.22, 0.45, 0.68, 0.86, 1.0])
    broad = np.array([0.35, 0.9, 1.0, 0.72, 0.36, 0.04])
    for at, way, tint, *hang in spots:
        at, way = np.array(at, float), np.array(way, float)
        way /= np.linalg.norm(way)
        s, l = rng.uniform(*stalk), rng.uniform(*long)
        bend = np.array([0, 0, -1.0]) * 0.20 * s
        hub = at + way * s + bend
        p.tube([at, at + way * s * 0.5 + bend * 0.2, hub], [0.018 * stem, 0.013 * stem, 0.009 * stem], "leaf #a09a4c 0.1", 5)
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
        fall = droop * (hang[0] if hang else 1.0) * rng.uniform(0.6, 1.4, blades)
        size = size * np.where(rng.random(blades) < 0.12, 0.6, 1.0)  # some broke off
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
        pale = np.tile(np.repeat(np.clip((steps - 0.35) / 0.65, 0, 1), 3), blades)[:, None] * tips * rng.uniform(0.2, 1.0) * np.array([1.05, 0.85, 0.75])
        tints.append(shade_ + dry + pale)
        n += len(v.reshape(-1, 3))
    p.add(np.concatenate(verts), np.concatenate(faces), look, True, tint=np.concatenate(tints))
    return p


@_part("palm", "palm tree", "fan palm", "tall palm")
def _palm(p, high=13.0, thick=0.26, skirt=0.35, leaves=36, bend=0.35):
    """A fan palm: a thin trunk with rings below, rough with the stumps of old leaves above (skirt: over which share of it), dry
    leaves that hang under a round crown."""
    luck, seed = p.chance, p.chance.randrange(99)
    n, m = max(20, int(high / 0.042)), 40
    way = luck.uniform(0, 6.28)
    core = lambda z: np.stack([bend * (z / high) ** 2 * math.cos(way) * high * 0.08, bend * (z / high) ** 2 * math.sin(way) * high * 0.08, z], -1)
    z = np.linspace(0, high, n + 1)
    c = core(z)
    a = np.arange(m) * math.tau / m
    r = thick * (0.62 + 0.55 * np.exp(-z / 0.55) + 0.16 * np.exp(-z / 4.0))
    ring = 0.007 * np.abs(np.sin(z * 19 + 0.8 * np.sin(z * 2.3))) ** 3 + np.random.default_rng(seed).uniform(0, 0.005, n + 1)
    v = np.stack([c[:, None, 0] + (r - ring)[:, None] * np.cos(a)[None], c[:, None, 1] + (r - ring)[:, None] * np.sin(a)[None], np.repeat(z[:, None], m, 1)], -1).reshape(-1, 3)
    v[:, :2] += 0.014 * _wild(v, 6.0, 3, seed)[:, None]
    i, j = (k.ravel() for k in np.meshgrid(np.arange(n), np.arange(m), indexing="ij"))
    p.add(v, np.stack([i * m + j, i * m + (j + 1) % m, (i + 1) * m + (j + 1) % m, (i + 1) * m + j], 1), "wood #a8937a", False, tint=0.22 * _wild(v * (3, 3, 1), 3.0, 3, seed + 1) + 0.42 * _wild(v * (16 / thick * 0.26, 16 / thick * 0.26, 5), 1.0, 2, seed + 2) - 0.25 * np.repeat(ring / 0.012, m) + 0.02)
    # stumps of old leaves: short stiff blades that point up and out, one row over the other
    z0 = high * (1 - skirt)
    count = int((high - z0) * 95)
    rng = np.random.default_rng(seed)
    h = z0 + (high - z0) * np.sort(rng.random(count)) ** 0.9
    t = np.arange(count) * 2.39996 + rng.normal(0, 0.25, count)
    out = np.stack([np.cos(t), np.sin(t), 0 * t], 1)
    side = np.stack([-np.sin(t), np.cos(t), 0 * t], 1)
    foot = core(h) + out * (thick * 0.60)
    k = k_fur = thick / 0.26
    l, w, tilt = rng.uniform(0.05, 0.13, count) * k, rng.uniform(0.018, 0.045, count) * k, rng.uniform(0.10, 0.85, count)
    along = out * np.sin(tilt)[:, None] + np.array([0, 0, 1.0]) * np.cos(tilt)[:, None] + side * rng.normal(0, 0.25, count)[:, None]
    tip, mid_ = foot + along * l[:, None], foot + along * l[:, None] * 0.55 - np.array([0, 0, 0.015])
    q = np.stack([foot - side * w[:, None], foot + side * w[:, None], mid_ - side * w[:, None] * 0.8, mid_ + side * w[:, None] * 0.8, tip - side * w[:, None] * 0.35, tip + side * w[:, None] * 0.35], 1)
    i = np.arange(count)[:, None] * 6
    p.add(q.reshape(-1, 3), np.concatenate([i + [0, 1, 3, 2], i + [2, 3, 5, 4]]), "wood #8d7452", False, tint=np.repeat(rng.normal(0.0, 0.28, count)[:, None], 6, 0) * (1, 0.95, 0.9))
    m2 = int(count * 6.5)  # loose fibres, a fur of them: they lean out of the bark and most of them hang
    k = rng.integers(0, count, m2)
    a0 = foot[k] + rng.normal(0, 0.05, (m2, 3))
    c0 = a0 + out[k] * (rng.uniform(0.05, 0.13, m2) * k_fur)[:, None] + side[k] * rng.normal(0, 0.03, m2)[:, None] + np.array([0, 0, 1.0]) * rng.uniform(-0.05, 0.08, m2)[:, None]
    b0 = c0 + out[k] * rng.uniform(0.0, 0.05, m2)[:, None] + side[k] * rng.normal(0, 0.05, m2)[:, None] + np.array([0, 0, 1.0]) * rng.uniform(-0.24, 0.03, m2)[:, None]
    s0 = side[k] * 0.0045
    i = np.arange(m2)[:, None] * 5
    p.add(np.stack([a0 - s0, a0 + s0, c0 - s0 * 0.8, c0 + s0 * 0.8, b0], 1).reshape(-1, 3), (np.concatenate([i + [0, 1, 3, 2]]), np.concatenate([i + [2, 3, 4]])), "wood #b0966a", tint=np.repeat(rng.normal(0.0, 0.30, m2)[:, None], 5, 0) * (1, 0.96, 0.9))
    top = core(np.array([high]))[0]
    green, dead = [], []
    for k in range(leaves):
        f = (k + 0.5) / leaves
        lift = math.asin(math.sin(math.radians(80)) * (1 - f) - math.sin(math.radians(26)) * f) + luck.gauss(0, 0.10)
        t = k * 2.39996 + luck.gauss(0, 0.22)
        d = (math.cos(t) * math.cos(lift), math.sin(t) * math.cos(lift), math.sin(lift))
        tone = np.array([0.10, 0.06, -0.05]) * (1 - f) + np.array([0.25, 0.02, -0.25]) * max(0, f - 0.6) * 2 + luck.gauss(0, 0.08)
        green.append((top + np.array(d) * 0.10 - (0, 0, 0.35 * f), d, tone, 0.45 + 1.0 * f))
    for k in range(int(leaves * 2.0)):  # the skirt of dry ones, narrower towards its foot
        t, f = k * 2.39996, (k + 0.5) / (leaves * 2.0)
        lift = math.radians(-luck.uniform(66, 78) - 10 * f)
        d = (math.cos(t) * math.cos(lift), math.sin(t) * math.cos(lift), math.sin(lift))
        dead.append((top + np.array([d[0], d[1], 0]) * 0.14 - (0, 0, 0.10 + 1.75 * f), d, np.array([0.05, 0, -0.05]) - 0.30 * f + luck.gauss(0, 0.15)))
    _fans(p, green, "leaf #a19f70 0.20", luck, (0.95, 1.40), (0.65, 1.15), 26, 0.85, 175, 0.70, 0.9)
    _fans(p, dead, "leaf #9a8562 0.10", luck, (0.70, 1.15), (0.30, 0.65), 16, 0.55, 95, 0.6)


@_part("palm bush", "low palm", "palmetto", "yucca")
def _palm_bush(p, high=3.2, leaves=11):
    """A low palm: long thin stalks come out of the ground on all sides, each with an open hand of narrow pale leaves, so few that
    you see through them."""
    luck, spots = p.chance, []
    for k in range(leaves):
        f = (k + 0.5) / leaves
        lift, t = math.radians(80 - 46 * f + luck.gauss(0, 7)), k * 2.39996 + luck.gauss(0, 0.35)
        d = (math.cos(t) * math.cos(lift), math.sin(t) * math.cos(lift), math.sin(lift))
        spots.append(((luck.gauss(0, 0.12), luck.gauss(0, 0.12), luck.uniform(0.0, 0.12) * high), d, np.array([0.20, 0.13, 0.0]) * luck.uniform(-1.6, 1.0), luck.uniform(0.5, 1.3)))
    _fans(p, spots, "leaf #a9a478 0.20", luck, (high * 0.30, high * 0.40), (high * 0.42, high * 0.72), 26, 0.95, 230, 0.27, 0.9, 1.5)
    dry = []
    for k in range(4):  # old ones that broke and hang
        t, lift = luck.uniform(0, 6.28), math.radians(luck.uniform(-25, 15))
        dry.append(((luck.gauss(0, 0.1), luck.gauss(0, 0.1), 0.22 * high), (math.cos(t) * math.cos(lift), math.sin(t) * math.cos(lift), math.sin(lift)), np.zeros(3) + luck.gauss(0, 0.1)))
    _fans(p, dry, "leaf #94805a 0.12", luck, (high * 0.25, high * 0.36), (high * 0.25, high * 0.40), 18, 0.9, 170, 0.25)
    for k in range(7):
        t = luck.uniform(0, 6.28)
        p.tube([(0.12 * math.cos(t), 0.12 * math.sin(t), 0), (0.2 * math.cos(t), 0.2 * math.sin(t), high * luck.uniform(0.12, 0.28))], [0.07, 0.045], "wood #6b5a40", 9)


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

    def form(self, balls, color, sun=(-0.50, 0.62, 0.60), dark=0.22, shine=0.0, melt=0.03, soft=None, light="#fff4e2", hard=26, cast=0.0, square=2):
        """A round body with light and shade on it, as in a photograph, out of balls that melt into each other: [(x, z, radius, how
        much taller, turned by, how far in front), ...]. sun: from the right, from above, from the front. dark: how light its shade is.
        shine: how much it glosses. cast: how dark the soft shadow is that it throws on what lies behind it. square: 2 for balls, 6 for
        boxes with round corners."""
        high, out = np.full(len(self.x), -9.0), np.full(len(self.x), 9.0)
        for x, z, r, tall, turn, front in balls:
            c, s = math.cos(math.radians(turn)), math.sin(math.radians(turn))
            u, w = ((self.x - x) * c + (self.z - z) * s) / r, ((self.z - z) * c - (self.x - x) * s) / (r * tall)
            d, thin = (np.abs(u) ** square + np.abs(w) ** square) ** (1 / square), r * min(1.0, tall)
            one = front + thin * np.where(d < 1, np.maximum(1 - d ** square, 0) ** (1 / square), 2.5 * (1 - d))
            k = np.clip(0.5 + 0.5 * (one - high) / melt, 0, 1)
            high = high * (1 - k) + one * k + melt * k * (1 - k)
            out = np.minimum(out, (d - 1) * thin)
        if cast:
            for x, z, r, tall, turn, front in balls:
                q = np.hypot(self.x - x + sun[0] * r * 0.45, (self.z - z + sun[1] * r * 0.45) / tall) / r
                self.c = self.c * (1 - cast * np.clip(1.35 - q, 0, 0.7)[:, None] / 0.7 * (0.6 if len(balls) > 3 else 1.0))
        a, b = np.gradient(high.reshape(self.m + 1, self.n + 1), 1 / self.m)
        n = np.stack([-np.clip(b, -4, 4).ravel(), -np.clip(a, -4, 4).ravel(), np.ones(len(self.x))], 1)
        n /= np.linalg.norm(n, axis=1, keepdims=True)
        to = np.array(sun, float) / np.linalg.norm(sun)
        half = to + (0, 0, 1)
        lit, gloss = np.maximum(n @ to, 0), np.maximum(n @ (half / np.linalg.norm(half)), 0) ** hard * shine
        own = np.array(rgb(color)[:3]) if isinstance(color, str) else np.asarray(color)
        c = own * (dark * (0.75 + 0.35 * n[:, 1]) + 1.05 * lit)[:, None] * np.array(rgb(light)[:3]) + np.array(rgb(light)[:3]) * gloss[:, None]
        on = self.edge(out, soft)[:, None]
        self.c = self.c * (1 - on) + c * on
        return self

    def photo(self, name, x, z, wide, turn=(8, 0, 40), sun=(-0.45, -0.60, 0.66), sky="#9fd4e0", glow=1.0, shadow=0.8, **said):
        """A real picture of a part of the kit: its middle at x, z, and `wide` across. turn: how it is turned, in degrees; its front
        looks at the reader with (0, 0, 0). sky: what its paint mirrors. said: what put() would be told about the part."""
        q = _Parts(11)
        _KIT[_wanted(name)](q, **said)
        spin, looks = np.array(Euler([math.radians(a) for a in turn]).to_matrix()), []
        v = np.concatenate(q.verts)
        floor, v = v[:, 2].min(), v @ spin.T
        for look in q.names:  # what each side is made of: its colour, how much it mirrors, its own light
            word, tone = look.split()[0], next((t for t in look.split() if t.startswith("#")), {"glass": "#0a1014", "rubber": "#17181a", "chrome": "#b8bcc0", "black": "#050506", "dark": "#08090a"}.get(look.split()[0], "#4a4c50"))
            looks.append((*rgb(tone)[:3], {"carpaint": 0.42, "glass": 0.22, "chrome": 0.75, "steel": 0.35, "gloss": 0.35}.get(word, 0.08), 2.5 if word in ("glow", "sign", "neon") else 0.0))
        looks, f = np.array(looks), [(np.concatenate([a[:, (0, k, k + 1)] for k in range(1, a.shape[1] - 1)]), what) for a, what, _ in q.faces]
        of = np.concatenate([np.full(len(t), what) for t, what in f])
        t = v[np.concatenate([t for t, _ in f])]
        lo, hi = v.min(0), v.max(0)
        big = wide / (hi[0] - lo[0])
        side = np.cross(t[:, 1] - t[:, 0], t[:, 2] - t[:, 0])
        size = np.abs(side[:, 1]) / 2  # as it is seen from in front
        side /= np.maximum(np.linalg.norm(side, axis=1), 1e-12)[:, None]
        side *= np.where(side[:, 1] > 0, -1, 1)[:, None]  # towards the reader
        fine, rng = 2, np.random.default_rng(3)  # two points a line, then the mean of them
        many = np.ceil(size * (big * self.m * fine) ** 2 * 7 + 0.35).astype(int)
        i = np.repeat(np.arange(len(t)), many)
        a, b = rng.random(len(i)), rng.random(len(i))
        a, b = np.where(a + b > 1, 1 - a, a), np.where(a + b > 1, 1 - b, b)
        at = t[i, 0] + (t[i, 1] - t[i, 0]) * a[:, None] + (t[i, 2] - t[i, 0]) * b[:, None]
        w, h, to = (self.n + 1) * fine, (self.m + 1) * fine, np.array(sun, float) / np.linalg.norm(sun)

        def cells(at):  # which small square of the canvas each point falls on
            px = np.floor(((at[:, 0] - (lo[0] + hi[0]) / 2) * big + x) * self.m * fine + fine / 2).astype(int)
            pz = np.floor(((at[:, 2] - (lo[2] + hi[2]) / 2) * big + z) * self.m * fine + fine / 2).astype(int)
            on = (px >= 0) & (px < w) & (pz >= 0) & (pz < h)
            return on, (pz * w + px)[on]
        if shadow:  # what the sun throws on the ground: every point slides down along the light
            own, down = at @ spin, to @ spin
            dark = np.zeros(h * w)
            dark[cells((own - down * ((own[:, 2:] - floor) / max(down[2], 0.2))) @ spin.T)[1]] = 1.0
            dark = dark.reshape(h, w)
            for a, b in ((0, 1), (1, 0)) * 3:  # with a soft edge
                more = np.pad(dark, 2, "edge")
                dark = sum(more[2 + k * a : 2 + k * a + h, 2 + k * b : 2 + k * b + w] for k in range(-2, 3)) / 5
            self.c = self.c * (1 - shadow * dark.reshape(h // fine, fine, w // fine, fine).mean((1, 3)).reshape(-1, 1))
        on, cell = cells(at)
        i, at = i[on], at[on]
        order = np.lexsort((at[:, 1], cell))
        first = order[np.concatenate([[True], np.diff(cell[order]) != 0])] if len(order) else order
        i, cell = i[first], cell[first]
        n, l = side[i], looks[of[i]]
        back = np.stack([-2 * n[:, 1] * n[:, 0], 1 - 2 * n[:, 1] ** 2, -2 * n[:, 1] * n[:, 2]], 1)  # where a look from in front goes on
        above, c0 = np.array(rgb(sky)[:3]), l[:, :3]
        mirror = np.where(back[:, 2:] > 0.04, above * (0.45 + 0.9 * np.clip(back[:, 2:], 0, 1)), np.array([0.03, 0.035, 0.04])) + np.maximum(back @ to, 0)[:, None] ** 60 * 5
        c = c0 * (np.maximum(n @ to, 0) * 1.15 + 0.22 * (0.6 + 0.5 * n[:, 2]))[:, None] + mirror * (l[:, 3] * (0.35 + 0.65 * (1 + n[:, 1]) ** 2))[:, None] + c0 * l[:, 4:] * glow
        full, much = np.zeros((h * w, 3)), np.zeros(h * w)
        full[cell], much[cell] = c, 1.0
        full, much = (q.reshape(h // fine, fine, w // fine, fine, -1).sum((1, 3)).reshape(len(self.x), -1) for q in (full, much))
        self.c = self.c * (1 - much / fine ** 2) + full / fine ** 2
        return self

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
_prints = {}  # pictures that took a while, by how long they are


def _advert(p, wide, high, luck, kind=None, y=0.0):
    """A printed advert for something that does not exist, in the middle of the place given, looking towards -y."""
    kind, l = kind or luck.choice(_BOARDS), wide / high
    t = lambda words, x, z, size, color, style="heavy", w=None, align=0, slant=False: _letters(p, words, ((x - l / 2) * high, y - 0.006, (z - 0.5) * high), size * high, "sign " + color, style, (w or l) * high, thick=0.0, align=align)
    c = None
    if kind == "noodles":  # a bowl from above, on dark wood
        c, x = _Canvas(l, 90, "#2a1610", "#170c08"), l * 0.36
        for i in range(7):
            c.lay(np.abs(np.mod(c.z * 7 + i * 0.1, 1) - 0.5) < 0.03, "#0c0605")
        c.haze(x + 0.12, 0.36, 0.62, "#000000", 0.75).form([(x, 0.47, 0.60, 1, 0, 0)], "#d8d0be", dark=0.30, shine=0.25).disc(x, 0.48, 0.52, "#5d2a16", 0.03).disc(x, 0.47, 0.50, "#b9581c", 0.03).haze(x - 0.18, 0.62, 0.26, "#e89a3c", 0.7)
        for i in range(46):  # noodles
            a, r = i * 2.4, 0.05 + 0.36 * (i / 46) ** 0.6
            q = [(x + r * math.cos(a + k * 0.35) + 0.02 * math.sin(k + i), 0.45 + r * math.sin(a + k * 0.35)) for k in range(6)]
            c.line([(u + 0.008, w - 0.014) for u, w in q], 0.030, "#6b340c").line(q, 0.022, "#e2ac48" if i % 3 else "#cf9434").line([(u - 0.004, w + 0.006) for u, w in q], 0.008, "#ffe6a4")
        for u, w in ((-0.235, 0.53), (-0.06, 0.72)):  # two halves of egg, slices of meat on the other side, or the bowl has a face
            c.form([(x + u, w, 0.135, 0.8, 0, 0)], "#efe6d6", dark=0.35, shine=0.25, cast=0.5).form([(x + u + 0.01, w - 0.005, 0.078, 0.85, 0, 0)], "#ee8a18", dark=0.4, shine=0.7)
        for i in range(4):
            u, w = x + 0.21 + 0.06 * math.sin(i * 1.05), 0.70 - 0.105 * i
            c.form([(u, w, 0.105, 0.62, 12, 0)], "#8a3a22", dark=0.25, shine=0.35, cast=0.6).disc(u - 0.01, w + 0.012, 0.060, "#d58a6c", 0.05, 0.5).disc(u + 0.02, w, 0.022, "#f0c4a6", 0.03, 0.6)
        for i in range(34):
            a = i * 2.4
            c.form([(x - 0.05 + 0.25 * math.cos(a) * (0.4 + i / 50), 0.29 + 0.15 * math.sin(a), 0.026, 0.7, 40 * i, 0)], ["#4f9a35", "#86c04a", "#2f6b22"][i % 3], dark=0.35, shine=0.3, cast=0.35)
        for i, (u, w, r) in enumerate(((-0.30, 0.86, 0.22), (0.02, 0.98, 0.26), (0.24, 0.80, 0.16))):  # steam
            c.haze(x + u, w, r, "#d8cfc4", 0.16)
        for u in (0.045, 0.085):  # sticks laid over the rim
            c.line([(x + 0.30 + u, 1.05), (x + 0.62 + u, -0.05)], 0.030, "#1c0a06").line([(x + 0.292 + u, 1.05), (x + 0.612 + u, -0.05)], 0.010, "#8a3a20")
        c.put(p, high, (0, y, 0))
        t(luck.choice(["HOT BOWL", "SLURP", "BIG RAMEN"]), l * 0.785, 0.66, 0.24, "#f3e6c8", w=l * 0.345)
        t("from 5 to 5", l * 0.80, 0.44, 0.10, "#f0a53a", "slant", l * 0.34)
        t("99", l * 0.83, 0.20, 0.22, "#e84a2a", w=l * 0.2)
    elif kind == "club":  # evening light, and one who leans into it
        c = _Canvas(l, 90, "#e8a03a", "#b5491a")
        c.haze(l * 0.86, 0.9, 0.9, "#ffd9a0", 0.9).haze(l * 0.04, 0.0, 0.7, "#5a1420", 0.85).haze(l * 0.40, 0.75, 0.5, "#ffc55e", 0.6)
        # a man's head from the side against the light, bent a little, with the light around his edges
        face = [(-0.72, -0.12), (-0.46, 0.08), (-0.22, 0.17), (-0.07, 0.235), (-0.035, 0.30), (-0.05, 0.345), (-0.12, 0.355), (-0.165, 0.372), (-0.186, 0.405), (-0.176, 0.435), (-0.191, 0.455), (-0.180, 0.472), (-0.198, 0.490), (-0.186, 0.515), (-0.216, 0.530), (-0.246, 0.548), (-0.216, 0.60), (-0.188, 0.645), (-0.200, 0.675), (-0.196, 0.74),
                (-0.170, 0.81), (-0.11, 0.875), (-0.02, 0.915), (0.08, 0.915), (0.17, 0.875), (0.225, 0.80), (0.235, 0.70), (0.21, 0.60), (0.168, 0.53), (0.16, 0.45), (0.19, 0.37), (0.32, 0.29), (0.56, 0.22), (0.86, 0.04), (0.94, -0.12)]
        hair = [(-0.188, 0.765), (-0.215, 0.84), (-0.15, 0.93), (-0.03, 0.975), (0.10, 0.968), (0.21, 0.91), (0.268, 0.80), (0.265, 0.68), (0.23, 0.57), (0.172, 0.515), (0.135, 0.56), (0.105, 0.63), (0.060, 0.660), (0.035, 0.63), (0.015, 0.54), (-0.012, 0.60), (-0.005, 0.70), (-0.06, 0.765), (-0.12, 0.775)]

        def bent(ring):
            q = np.array(ring) - (0.06, 0.36)
            a = 0.24 * np.clip(q[:, 1] / 0.15, 0, 1)
            return [(l * 0.62 + 1.16 * (0.06 + u * math.cos(b) - w * math.sin(b)), 1.16 * (0.36 + u * math.sin(b) + w * math.cos(b)) - 0.10) for (u, w), b in zip(q, a)]
        c.haze(l * 0.62, 0.62, 0.5, "#ffd488", 0.7).shape(bent(face), "#a04e46", 0.014, -0.70).shape(bent(hair), "#5e2c34", 0.020, -0.72)
        for u, w in bent([(0.064, 0.585)]):
            c.form([(u, w, 0.030, 1.6, 20, 0)], "#6b3038", (0.7, 0.4, 0.4), 0.2, melt=0.01)
        c.haze(l * 0.60, -0.05, 0.42, "#2a0f2c", 0.7)
        c.put(p, high, (0, y, 0))
        t(luck.choice(["Velour", "Amber", "Nocturne"]), l * 0.19, 0.66, 0.30, "#4a1a78", "script", l * 0.32)
        t("SLOW DOWN.  STAY LATE.", l * 0.48, 0.32, 0.085, "#fff2dc", "narrow", l * 0.52)
    elif kind == "razor":  # a machine on a clear ground, and a face in a round mirror
        c = _Canvas(l, 90, "#0d7f96", "#0a5670")
        c.haze(l * 0.32, 0.55, 0.55, "#35b6c4", 0.7)
        a, b = np.array([l * 0.17, 0.16]), np.array([l * 0.45, 0.66])
        d = (b - a) / np.linalg.norm(b - a)
        lean, way = math.degrees(math.atan2(-d[0], d[1])), lambda u: tuple(a + (b - a) * u)
        c.haze(l * 0.33, 0.26, 0.30, "#04303c", 0.6)
        c.form([(*way(0.05), 0.075, 1, lean, 0), (*way(0.24), 0.078, 2.3, lean, 0), (*way(0.50), 0.050, 2.6, lean, 0)], "#dfe9ea", dark=0.30, shine=0.5).form([(*way(0.76), 0.022, 5.5, lean, 0)], "#a9b6b8", dark=0.25, shine=0.8)
        c.form([(*way(0.24), 0.034, 2.2, lean, 0.09)], "#178a98", dark=0.3, shine=0.4).disc(*way(0.36), 0.015, "#f2f6f4").form([(*way(0.99), 0.095, 0.42, lean, 0)], "#f4f7f6", dark=0.35, shine=0.3)
        x = l * 0.775
        c.disc(x + 0.02, 0.44, 0.60, "#06323e", 0.12).disc(x, 0.47, 0.585, "#e6eeec").disc(x, 0.47, 0.54, "#9dbcc4").haze(x - 0.34, 0.80, 0.42, "#dcecf0", 0.9).haze(x + 0.42, 0.2, 0.4, "#5d7f8a", 0.7)
        inside, before = c.edge(np.hypot(c.x - x, c.z - 0.47) - 0.54)[:, None], c.c.copy()
        skin = "#c98e6c"
        c.form([(x + 0.05, 0.60, 0.33, 1.05, 8, -0.35), (x + 0.25, 0.42, 0.17, 1.6, 12, -0.30), (x - 0.17, 0.62, 0.15, 1.2, -14, -0.30)], "#2a1712", dark=0.25, shine=0.14, hard=10)  # hair
        c.form([(x - 0.12, -0.10, 0.62, 0.42, -8, -0.3), (x + 0.02, 0.14, 0.13, 1.3, 6, -0.2)], "#e8e4dc", dark=0.4).form([(x + 0.03, 0.14, 0.115, 1.5, 6, -0.12)], skin, dark=0.22)
        c.form([(x - 0.005, 0.53, 0.225, 1.28, 6, 0.0), (x - 0.02, 0.36, 0.13, 0.85, 4, 0.03), (x - 0.09, 0.46, 0.085, 0.9, 0, 0.13), (x + 0.10, 0.47, 0.09, 0.9, 0, 0.10), (x - 0.045, 0.70, 0.17, 0.6, 6, 0.06)], skin, dark=0.24, shine=0.10, melt=0.06, hard=9)
        c.form([(x - 0.045, 0.505, 0.026, 2.6, -5, 0.215), (x - 0.055, 0.445, 0.036, 0.75, 0, 0.215)], "#d79a78", dark=0.35, shine=0.22, soft=0.03, cast=0.12, hard=12)  # nose
        for u, w in ((-0.125, 0.575), (0.060, 0.590)):  # eyes under their brows
            c.haze(x + u, w + 0.005, 0.062, "#7a4634", 0.55).form([(x + u, w - 0.004, 0.042, 0.42, 4, 0)], "#efe8e0", dark=0.5).disc(x + u + 0.004, w - 0.002, 0.017, "#2a1a14").disc(x + u - 0.002, w + 0.005, 0.005, "#ffffff")
            c.line([(x + u - 0.047, w + 0.004), (x + u - 0.01, w + 0.022), (x + u + 0.045, w + 0.010)], 0.011, "#1c0f0c").line([(x + u - 0.055, w + 0.050), (x + u, w + 0.072), (x + u + 0.055, w + 0.055)], 0.018, "#38211a")
        c.form([(x + 0.02, 0.775, 0.26, 0.42, 10, 0.12), (x + 0.20, 0.64, 0.085, 1.9, 10, 0.10)], "#2a1712", dark=0.25, shine=0.20, hard=12)
        c.form([(x - 0.04, 0.345, 0.062, 0.42, 4, 0)], "#a8433e", dark=0.4, shine=0.35)
        c.form([(x + 0.10, 0.20, 0.075, 1.5, -58, 0.2), (x + 0.045, 0.27, 0.030, 2.0, -64, 0.24), (x + 0.055, 0.215, 0.030, 2.1, -66, 0.24), (x + 0.075, 0.16, 0.028, 2.0, -68, 0.24)], skin, dark=0.26, shine=0.12, melt=0.012, cast=0.35)  # a hand
        c.form([(x - 0.03, 0.265, 0.045, 3.3, -76, 0.3), (x - 0.19, 0.315, 0.075, 0.62, 14, 0.32)], "#15181b", dark=0.35, shine=0.7, cast=0.35)
        c.c = before * (1 - inside) + c.c * inside
        c.put(p, high, (0, y, 0))
        t("SMOOTHER", 0.10, 0.86, 0.105, "#eef6f4", "heavy", l * 0.40, -1)
        t("BY MONDAY", 0.10, 0.72, 0.105, "#eef6f4", "heavy", l * 0.40, -1)
        t("GLIDE 9", 0.10, 0.60, 0.060, "#f0c13a", "heavy", l * 0.30, -1)
    elif kind == "loan":  # a red car in front of a dark one
        c = _prints.get(round(l, 2))
        if c is None:  # kept, for several boards and leaflets show it
            c = _prints[round(l, 2)] = _Canvas(l, 90, "#0e8496", "#06505e").haze(l * 0.45, 0.60, 0.8, "#4cc6cc", 0.8)
            c.lay(c.edge(c.z - 0.36, 0.12), "#0f4a55").haze(l * 0.40, 0.12, 0.5, "#2f8a94", 0.6)
            c.photo("wedge car", l * 0.80, 0.46, l * 0.42, (9, 0, 38), color="#15181b", stripe="#1c2024", wheels=("#0c0c0d", "#1a1b1c"), words="", picture=False, trim="#1c1e20", seats="#141414", lights=False, dust=0.6)
            c.photo("wedge car", l * 0.36, 0.38, l * 0.60, (9, 0, 52), color="#c4201a", stripe="#8a1410", wheels=("#141516", "#8f979b"), words="", picture=False, trim="#1c1e20", seats="#1a1a1a", lights=False, dust=0.0)
        c.put(p, high, (0, y, 0))
        t("YOU ALREADY DRIVE IT.", l * 0.5, 0.88, 0.105, "#eef7f4", "slant", l * 0.86)
    elif kind == "cash":  # money, fast and dear
        c = _Canvas(l, 90, "#0d0e10", "#07080a")
        c.haze(l * 0.25, 0.5, 0.5, "#3a1412", 0.6)
        c.put(p, high, (0, y, 0))
        t("QUICK COIN", l * 0.27, 0.76, 0.24, "#e2352a", "slant", l * 0.46)
        t("IN YOUR HAND IN 40 SECONDS", l * 0.27, 0.52, 0.085, "#d9b23a", "narrow", l * 0.46)
        t("NOW", l * 0.12, 0.26, 0.15, "#f2efe6", "heavy", l * 0.14)
        t("= LATER X 3", l * 0.33, 0.26, 0.13, "#f2efe6", "narrow", l * 0.26)
        t("AS LOW AS", l * 0.80, 0.86, 0.15, "#e8b92e", "heavy", l * 0.30)
        t("29.8%", l * 0.77, 0.44, 0.46, "#f6f4ee", "slant", l * 0.42)
        t("A WEEK", l * 0.90, 0.12, 0.11, "#e8b92e", "heavy", l * 0.16)
    elif kind == "scent":  # a flask in the half dark
        c, x = _Canvas(l, 90, "#4d565b", "#22282c"), l * 0.30
        c.haze(x, 0.55, 0.42, "#a8b0ae", 0.8).lay(c.edge(c.z - 0.14, 0.05), "#14181b").haze(x + 0.05, 0.10, 0.22, "#6b3a34", 0.8)
        c.form([(x, 0.37, 0.215, 1.18, 0, 0)], "#6b2a30", dark=0.35, shine=0.25, cast=0.4, square=7).form([(x, 0.335, 0.165, 1.12, 0, 0)], "#a8434a", dark=0.5, shine=0.2, square=6)  # glass, and what is in it
        c.haze(x + 0.05, 0.27, 0.09, "#f0a07c", 0.8).line([(x - 0.175, 0.17), (x - 0.175, 0.58)], 0.016, "#f2d9d0").line([(x + 0.188, 0.17), (x + 0.188, 0.56)], 0.008, "#d8a8a0")
        c.form([(x, 0.655, 0.060, 0.8, 0, 0)], "#c9a45a", dark=0.3, shine=0.9, square=4).form([(x, 0.80, 0.100, 1.05, 0, 0)], "#15161a", dark=0.5, shine=0.5, square=6).line([(x - 0.07, 0.72), (x - 0.07, 0.88)], 0.014, "#8d9296")
        c.put(p, high, (0, y, 0))
        t(luck.choice(["Mira", "Osmara", "Brume Basse"]), l * 0.70, 0.60, 0.26, "#e6e3da", "thin", l * 0.48)
        t("EAU DE NUIT", l * 0.70, 0.36, 0.070, "#c8c4ba", "narrow", l * 0.4)
    elif kind == "trip":  # the sun over the sea
        c = _Canvas(l, 90, "#e9683a", "#f6c65c")
        x = l * 0.68
        c.haze(x, 0.46, 0.55, "#ffe08a", 0.9)
        for i in range(16):  # long clouds
            u, w = (i * 0.618) % 1 * l, 0.50 + 0.47 * ((i * 0.381) % 1)
            c.lay(np.exp(-((c.x - u) / (0.16 * l)) ** 2 - ((c.z - w) / 0.022) ** 2) * 0.55, "#b8433a" if i % 3 else "#ffd9a0")
        c.disc(x, 0.44, 0.20, "#fff6cc", 0.02).lay(c.edge(c.z - 0.36), "#1c4f6c").lay((c.z < 0.36) * np.clip(1 - (0.36 - c.z) / 0.5, 0, 1) * 0.6, "#c9694a")
        c.lay((c.z < 0.36) * np.exp(-((c.x - x) / (0.07 + (0.36 - c.z) * 0.55)) ** 2) * np.clip(0.5 + 1.6 * np.sin(c.z * 150 + 3 * np.sin(c.x * 23) + 2 * np.sin(c.x * 61)), 0, 1), "#ffdf9a").haze(x, 0.36, 0.06, "#fff0c0", 0.8)
        c.shape([(0, 0.36), (l * 0.10, 0.50), (l * 0.18, 0.46), (l * 0.30, 0.64), (l * 0.38, 0.52), (l * 0.50, 0.36)], "#5a2f4a", lit=0.3)
        c.put(p, high, (0, y, 0))
        t("SOUTH", l * 0.30, 0.78, 0.22, "#fff4dc", "heavy", l * 0.5)
        t("9 HOURS FROM HERE", l * 0.30, 0.13, 0.080, "#fff4dc", "narrow", l * 0.5)
    elif kind == "shoes":
        c = _Canvas(l, 90, "#e8e4da", "#cfc8b8")
        x = l * 0.60
        c.disc(x, 0.47, 0.43, "#d8341f").haze(x - 0.15, 0.62, 0.35, "#f06a48", 0.8).haze(x + 0.05, 0.13, 0.42, "#2a1410", 0.55)
        c.form([(x + 0.025, 0.175, 0.455, 0.125, 0, 0)], "#f4f1e8", dark=0.45, shine=0.1, square=5)
        c.form([(x - 0.27, 0.37, 0.165, 1.12, -8, 0), (x - 0.10, 0.36, 0.20, 0.72, -28, 0.02), (x + 0.12, 0.28, 0.24, 0.42, -16, 0.02), (x + 0.33, 0.235, 0.155, 0.52, -6, 0.0), (x - 0.25, 0.49, 0.125, 0.55, -12, 0.0)], "#23262e", dark=0.35, shine=0.30, melt=0.07, hard=14)
        c.form([(x - 0.235, 0.545, 0.095, 0.30, -14, 0)], "#0b0c0f", dark=0.4).line([(x - 0.36, 0.27), (x - 0.12, 0.29), (x + 0.10, 0.40)], 0.040, "#f4f1e8").line([(x + 0.24, 0.235), (x + 0.44, 0.215)], 0.012, "#e8452a")
        for i in range(5):
            u, w = x - 0.115 + i * 0.062, 0.475 - i * 0.036
            c.line([(u, w), (u + 0.055, w + 0.018)], 0.022, "#0d0e12").line([(u, w + 0.006), (u + 0.055, w + 0.024)], 0.012, "#f4f1e8")
        c.put(p, high, (0, y, 0))
        t("RUN", l * 0.16, 0.62, 0.34, "#1c1e24", "heavy", l * 0.28)
        t("ANYWAY", l * 0.16, 0.30, 0.13, "#e23a2a", "heavy", l * 0.28)
    elif kind == "watch":
        c = _Canvas(l, 90, "#15181d", "#07080a")
        x = l * 0.74
        c.haze(x, 0.5, 0.7, "#2f4a5c", 0.8).form([(x, 0.92, 0.155, 1.9, 0, 0), (x, 0.08, 0.155, 1.9, 0, 0)], "#6b3a22", dark=0.35, shine=0.15, square=5, cast=0.3)
        for i in range(9):  # stitches
            c.line([(x - 0.125, 0.01 + i * 0.022 + (0.80 if i > 4 else 0)), (x - 0.125, 0.021 + i * 0.022 + (0.80 if i > 4 else 0))], 0.008, "#d8b07a").line([(x + 0.125, 0.01 + i * 0.022 + (0.80 if i > 4 else 0)), (x + 0.125, 0.021 + i * 0.022 + (0.80 if i > 4 else 0))], 0.008, "#d8b07a")
        c.form([(x, 0.5, 0.345, 1, 0, 0)], "#c4beb0", dark=0.25, shine=0.9, hard=18, cast=0.4).form([(x + 0.355, 0.5, 0.032, 1.3, 0, 0)], "#c4beb0", dark=0.3, shine=0.8, square=4).disc(x, 0.5, 0.292, "#5a564c").disc(x, 0.5, 0.282, "#0d1b26", lit=0.9)
        c.haze(x - 0.11, 0.64, 0.14, "#6f94a8", 0.35)
        for i in range(12):
            a = i * math.tau / 12
            c.line([(x + 0.22 * math.sin(a), 0.5 + 0.22 * math.cos(a)), (x + 0.26 * math.sin(a), 0.5 + 0.26 * math.cos(a))], 0.014, "#e8dfc8")
        c.line([(x, 0.5), (x - 0.10, 0.62)], 0.020, "#e8dfc8").line([(x, 0.5), (x + 0.13, 0.66)], 0.013, "#e8dfc8").disc(x, 0.5, 0.018, "#d8a13a")
        c.put(p, high, (0, y, 0))
        t("TIME IS", l * 0.28, 0.66, 0.17, "#e8dfc8", "roman", l * 0.44)
        t("NOT MONEY", l * 0.28, 0.42, 0.17, "#e8dfc8", "roman", l * 0.44)
        t("SINCE 1911", l * 0.28, 0.16, 0.06, "#c79a4a", "narrow", l * 0.4)
    else:  # tea
        c, x = _Canvas(l, 90, "#2f8f8a", "#0f4a52"), l * 0.76
        c.haze(x, 0.55, 0.6, "#8fd6c4", 0.75)
        for i in range(13):  # leaves around a cup
            a = i * 0.483 + 0.2
            c.form([(x + 0.30 * math.cos(a), 0.44 + 0.30 * math.sin(a), 0.075, 2.3, math.degrees(a) - 90, 0)], ["#3f7f2a", "#5a9a34", "#2f6a30"][i % 3], dark=0.25, shine=0.35, cast=0.3, hard=14)
        c.haze(x + 0.05, 0.36, 0.30, "#04202a", 0.5).form([(x, 0.42, 0.25, 0.92, 0, 0)], "#ece6d6", dark=0.32, shine=0.4).disc(x, 0.47, 0.195, "#7a5a1c", 0.02, 0.80).disc(x + 0.005, 0.455, 0.185, "#b98a2c", 0.03, 0.78).haze(x - 0.07, 0.53, 0.06, "#f8e6a8", 0.7)
        c.put(p, high, (0, y, 0))
        p.text("お茶", ((0.30 - 0.5) * l * high, y - 0.006, 0.10 * high), 0.36 * high, "sign #fbf7e6", 0.002, wide=l * high * 0.46)
        t("cold. green. now.", l * 0.30, 0.22, 0.085, "#dff0dc", "slant", l * 0.46)
    return kind


@_part("ad board", "advertising board", "hoarding", "printed billboard")
def _billboard(p, wide=6.0, high=2.1, advert=None, legs=0.0, second=None):
    """A big printed board in a steel box with lamps under it. advert: noodles, club, razor, loan, cash, scent, trip, shoes,
    watch or tea. legs: stands on posts this high. second: a smaller board under it with this advert. The board's foot is at z = 0 without
    legs."""
    luck, z = p.chance, legs + (high * 0.62 if second else 0.0) + high / 2
    p.box((0, 0.17, z), (wide + 0.10, 0.34, high + 0.10), "paint #232a34", edge=0.03)
    r = min(0.16, high * 0.09)  # a round frame with round corners
    ring = _rounded([(-wide / 2 - 0.05, z - high / 2 - 0.05), (wide / 2 + 0.05, z - high / 2 - 0.05), (wide / 2 + 0.05, z + high / 2 + 0.05), (-wide / 2 - 0.05, z + high / 2 + 0.05)], r, 6)
    p.tube([(a, -0.02, b) for a, b in ring], 0.075, "paint #372443", 10, True).tube([(a, 0.30, b) for a, b in ring], 0.085, "paint #2b2036", 8, True)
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
    luck, high, ochre, blue = p.chance, first + step * levels + 3.0, "paint #7d5522", "paint #1f4263"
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
    p.box((-0.34, -r - 0.05, high / 2), (0.13, 0.10, high), blue, edge=0.02).box((0.30, -r - 0.03, high / 2), (0.26, 0.05, high), "paint #54391a", edge=0.01)
    adverts = adverts or luck.sample(_BOARDS, min(levels, len(_BOARDS)))
    for i in range(levels):
        z = first + i * step
        lean = luck.uniform(-4, 4)
        p.here((-1.0, -r - 1.05, z), (0, 0, lean))
        _billboard(p, wide, wide / 3.05, adverts[i % len(adverts)])
        p.back()
        k = wide / 3.05  # the closed end of the box
        p.here((wide / 2 - 0.62, -1.05, z), (0, 0, lean)).box((0, 0.10, k / 2), (0.72, 0.95, k * 0.98), "paint #34205a", edge=0.10).box((0.05, -0.385, k / 2), (0.40, 0.03, k * 0.80), "gloss #2a1650", edge=0.02)
        p.box((-0.26, -0.40, k / 2), (0.035, 0.03, k * 0.86), "glow #9a5ae0 0.9", edge=0.008).box((0.0, 0.1, -0.10), (0.9, 1.2, 0.14), "paint #5a3520", edge=0.03).back()
        for s in (-1, 1):  # braces from the column out to the shelf
            for x, d in ((s * 1.9 - 0.6, -1.5), (s * 2.6 - 0.6, -1.3)):
                p.tube([(s * 0.75, -0.8, z - 1.75), (x, d, z - 0.36)], 0.11, ochre, 4)
            q = np.array([(s * 0.9, -0.9, z - 1.5), (s * 2.7 - 0.6, -1.7, z - 0.32), (s * 0.9, -1.7, z - 0.32)])
            p.add(np.vstack([q, q + (0, 0.05, 0)]), [(0, 1, 2), (5, 4, 3), (0, 3, 4, 1), (1, 4, 5, 2), (2, 5, 3, 0)], "paint #5e3c18")
        p.box((-0.6, -0.95, z - 0.40), (wide + 0.8, 1.7, 0.16), "paint #3d4a57", edge=0.02)
        _many(p, [(-0.6 - wide / 2 + (k + 0.5) * 0.45, -1.80, z - 0.42) for k in range(int(wide / 0.45))], (0.20, 0.06, 0.10), "dark")
    x = wide / 2 + 0.25  # the mast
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
def _storage_tank(p, radius=2.5, high=3.6, strap="#23456f", color="#b9bab4"):
    """A big round tank in pale paint with a flat dome, held by painted straps, with a ladder, pipes and a valve."""
    luck = p.chance
    line = [(radius, 0.35), (radius, high - 0.35), (radius * 0.97, high - 0.12), (radius * 0.86, high + 0.14), (radius * 0.60, high + 0.36), (radius * 0.30, high + 0.46), (0, high + 0.49)]
    p.round([(0, 0.35)] + line[:1] + [(radius, high * 0.3)], (0, 0, 0), "paint #6b4a35", None, 72, open=True).round([(radius + 0.003, high * 0.3)] + line[1:], (0, 0, 0), "paint " + color, None, 72)
    for z in np.arange(1.0, high - 0.3, 0.85):
        p.hoop((0, 0, z), radius + 0.002, 0.012, "paint #8d8e89", "z", 72, 5)
    p.round([(radius + 0.004, high * 0.52), (radius + 0.05, high * 0.52), (radius + 0.05, high * 0.52 + 0.24), (radius + 0.004, high * 0.52 + 0.24)], (0, 0, 0), "paint " + strap, None, 72, open=True)
    for k in range(6):
        a = k * math.tau / 6 + 0.3
        c, s = math.cos(a), math.sin(a)
        q = [(c * (r + 0.05), s * (r + 0.05), z) for r, z in [(radius, 0.1)] + line[:-1]]
        _strap(p, q, (-s, c, 0), 0.30, 0.13, "paint " + strap, 0.02)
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
    kind: windows, grid (low broad panes between thick bars), flush (glass without depth), fins, ribs, plates, bands, truss or plain, or several beside each other: [("plates", 0.2), ("windows", 0.8)].
    lit: the share of rooms with light."""
    if not isinstance(kind, str):
        whole, x = sum(k[1] for k in kind), -w / 2
        for one, share, *more in kind:  # a third thing says what is different there: ("windows", 0.2, dict(lit=0.9))
            much = share / whole * w
            p.here((x + much / 2, 0, 0))
            _wall(p, one, much, h, luck, **{**dict(tone=tone, lit=lit, storey=storey, bay=bay, trim=trim, warm=warm), **(more[0] if more else {})})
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
        on = rng.random(n) < share + (busy - 0.5) * 2.6 * share * (1 - share)
        c = np.array(rgb(warm)[:3]) * rng.uniform(0.16, 0.54, n)[:, None] * np.where(rng.random(n)[:, None] < 0.10, [0.75, 1.05, 1.35], [1.0, 1.0, 1.0]) * on[:, None]
        c = c + np.array([0.036, 0.068, 0.080]) * rng.uniform(0.5, 1.4, n)[:, None]  # the sky stands in every pane
        p.add(v, np.arange(n * 4).reshape(-1, 4), "far panes", shine=np.repeat(c, 4, 0) * np.tile([0.72, 0.72, 1.28, 1.28], n)[:, None], tint=np.repeat(rng.normal(0, 0.35, n)[:, None] * np.ones(3), 4, 0))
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
    elif kind == "grid":
        n = max(1, round(w / bay))
        bw = w / n
        at = -w / 2 + (np.arange(n) + 0.5) * bw
        x, z = (k.ravel() for k in np.meshgrid(at, level))
        for s in (-1, 1):  # each pane in two halves, one of them often behind a blind
            panes(x + s * bw * 0.225, z + sh * 0.06, bw * 0.43, sh * 0.56, 0.42)
        line, post = np.arange(m + 1) * sh, -w / 2 + np.arange(n + 1) * bw
        _many(p, np.stack([0 * line, 0 * line + 0.24, line], 1), (w, 0.62, sh * 0.34), body, rng.normal(0.02, 0.05, m + 1)[:, None])
        _many(p, np.stack([0 * line, 0 * line - 0.12, line + sh * 0.12], 1), (w, 0.14, 0.09), body, 0.16)
        _many(p, np.stack([post, 0 * post + 0.22, 0 * post + h / 2], 1), (0.26, 0.56, h), body, 0.05)
        thin = post[1:-1:2]
        _many(p, np.stack([thin, 0 * thin - 0.12, 0 * thin + h / 2], 1), (0.12, 0.16, h), edge, -0.15)
        k = int(n * m * 0.30)  # boxes that cool, under the panes
        i, j = rng.integers(0, n, k), rng.integers(0, m, k)
        _many(p, np.stack([at[i] + rng.choice([-0.2, 0.2], k) * bw, 0 * i - 0.22, level[j] - sh * 0.36], 1), (bw * 0.42, 0.50, sh * 0.34), body, rng.normal(-0.30, 0.12, k)[:, None])
    elif kind == "flush":  # a skin of glass without depth, so that it can be seen from the side
        n = max(1, round(w / bay))
        bw = w / n
        at = -w / 2 + (np.arange(n) + 0.5) * bw
        x, z = (k.ravel() for k in np.meshgrid(at, level))
        _many(p, [(0, 0.22, h / 2)], (w, 0.3, h), body, -0.2)
        panes(x, z, bw * 0.90, sh * 0.80, 0.03)
        post = -w / 2 + np.arange(n + 1) * bw
        _many(p, np.stack([post, 0 * post + 0.03, 0 * post + h / 2], 1), (0.12, 0.12, h), body, 0.05)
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
        each = bay * 0.58
        x = -w / 2 + (np.arange(max(1, round(w / each))) + 0.5) * w / max(1, round(w / each))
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
        n = max(1, round(w / (h * 1.9)))
        _many(p, [(0, 0.55, h / 2)], (w, 0.4, h), body, -0.45)
        for i in range(n):
            x0, x1 = -w / 2 + i * w / n, -w / 2 + (i + 1) * w / n
            for a, b in (((x0, 0), ((x0 + x1) / 2, h)), (((x0 + x1) / 2, h), (x1, 0))):
                c, l = ((a[0] + b[0]) / 2, -0.10, (a[1] + b[1]) / 2), math.hypot(b[0] - a[0], b[1] - a[1])
                p.box(c, (l, 0.60, max(0.36, h * 0.085)), edge, (0, -math.degrees(math.atan2(b[1] - a[1], b[0] - a[0])), 0), 0.03)
        for z in (0.0, h):
            _many(p, [(0, -0.05, z)], (w + 0.3, 0.95, max(0.32, h * 0.07)), edge)
        for i in range(n + 1):
            _many(p, [(-w / 2 + i * w / n, -0.02, h / 2)], (0.60, 0.80, h), edge)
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
    """Cut corners, a broad field of low windows on each front, a thin bright gallery under the head and a deep open waist with
    beams in a bright colour."""
    said, edge, body = dict(tone=tone, trim=trim, lit=lit, warm=warm, storey=1.42, bay=2.7), _city(p, trim), _city(p, tone)
    a, b, c = h * luck.uniform(0.598, 0.612), h * 0.053, h * 0.925
    low, mid, up = _cut_box(w * 1.05, w * 1.05, w * 0.145), _cut_box(w * 0.90, w * 0.90, w * 0.12), _cut_box(w, w, w * 0.14)
    grid = [("plates", 0.03), ("grid", 0.94), ("plates", 0.03)]
    slot = [("plates", 0.05), ("grid", 0.36), ("plates", 0.03), ("ribs", 0.12, dict(tone="#26313c")), ("plates", 0.03), ("grid", 0.36), ("plates", 0.05)]
    _ring_of(p, low, 0, a * 0.87, [luck.choice([grid, slot]), "plates"], luck, **said)
    _ring_of(p, low, a * 0.87, a, "plates", luck, tone=tone)
    _lid_of(p, low, a - 0.4, body, 0.7, 0.3, 0.06)
    _ring_of(p, mid, a, a + b, ["truss", "plain"], luck, tone=tone, trim=trim)
    for q in mid:  # a post at every edge, and the frame of the cut corners
        _girder(p, (*(np.array(q) * 1.03), a), (*(np.array(q) * 1.03), a + b), 0.5, 0.5, edge)
    for i in range(1, 8, 2):
        for z in (a + 0.3, a + b - 0.5):
            _girder(p, (*(np.array(mid[i]) * 1.03), z), (*(np.array(mid[(i + 1) % 8]) * 1.03), z), 0.4, 0.4, edge)
    _lid_of(p, up, a + b - 0.3, body, 0.6, 0.3, 0.04)
    _ring_of(p, up, a + b, c - 1.6, [grid, "plates"], luck, **said)
    q = _cut_box(w * 1.03, w * 1.03, w * 0.145)  # the gallery: two thin beams with posts, all around
    _ring_of(p, up, c - 1.6, c, "plain", luck, tone="#2b333c")
    for z, t in ((c - 1.6, 0.42), (c - 0.25, 0.55)):
        _lid_of(p, q, z, edge, t, 0.0)
    for i in range(8):
        u, v = np.array(q[i]), np.array(q[(i + 1) % 8])
        n = max(2, int(np.hypot(*(v - u)) / 1.9))
        for k in range(n):
            x, y = u + (v - u) * (k + 0.5) / n
            _many(p, [(x * 0.99, y * 0.99, c - 0.9)], (0.16, 0.16, 1.2), body, -0.2)
    _lid_of(p, _cut_box(w * 1.0, w * 1.0, w * 0.14), a + b + 0.35, edge, 0.32, 0.12, -0.1)  # a thin line under the field
    _ring_of(p, _cut_box(w * 1.02, w * 1.02, w * 0.16), c, h * 0.965, "plates", luck, tone=tone)
    for side in range(4):  # slots in the head
        p.here((0, 0, 0), (0, 0, side * 90))
        _many(p, [((k - 3) * w * 0.085, -w * 0.51 - 0.06, h * 0.952) for k in range(7)], (w * 0.06, 0.3, h * 0.008), "black")
        p.back()
        p.here((0, 0, 0), (0, 0, side * 90 + 45))
        _many(p, [((k - 1) * w * 0.05, -w * 0.605, h * 0.945) for k in range(3)], (w * 0.035, 0.4, h * 0.016), "black")
        p.back()
    _lid_of(p, _cut_box(w * 1.02, w * 1.02, w * 0.16), h * 0.965, body, 0.8, 0.35, 0.08)
    top = _cut_box(w * 0.80, w * 0.80, w * 0.20)
    _ring_of(p, top, h * 0.965 + 0.8, h, "plates", luck, tone=tone)
    _lid_of(p, top, h - 0.3, body, 0.6, 0.2)
    _roof_things(p, w * 0.6, w * 0.6, h + 0.3, luck, body)


def _tower_stack(p, w, h, luck, tone, trim, lit, warm, words="Q9", mark="#d8b21a"):
    """Boxes stacked with thick dark ledges between them, a cross of beams on each front with a plate that says who lives there."""
    said, edge, body = dict(tone=tone, trim=trim, lit=lit, warm=warm), _city(p, trim), _city(p, tone)
    n = max(2, round(h / 15.6))
    m, d = h / n, w * 2.1
    white, gold = dict(warm="#aebdca", lit=0.92, storey=1.5, bay=3.2), dict(warm="#b87a42", lit=0.8, storey=2.6, bay=1.6)
    for i in range(n):
        z = i * m
        o = [(-w / 2, -d / 2), (w / 2, -d / 2), (w / 2, d / 2), (-w / 2, d / 2)]
        strip = [("plain", 0.08), ("flush", 0.07, gold), ("plain", 0.07), ("flush", 0.06, gold), ("plates", 0.06), ("flush", 0.12, white), ("plain", 0.09), ("flush", 0.06, gold), ("plain", 0.05), ("flush", 0.14, white), ("plain", 0.20)]
        _ring_of(p, o, z + 1.1, z + m - 1.1, [[("plain", 0.05), ("bands", 0.90, dict(storey=1.02, bay=2.4)), ("plain", 0.05)], strip, "windows", strip], luck, **said)
        cut = [(-w / 2 - 1.1, -d / 2 - 0.6), (w / 2 + 0.2, -d / 2 - 0.6), (w / 2 + 1.5, -d / 2 + 1.4), (w / 2 + 1.5, d / 2 + 0.8), (-w / 2 - 1.1, d / 2 + 0.8)]
        _lid_of(p, cut, z + m - 0.9, body, 1.5, 0.0, -0.40)
        _lid_of(p, cut, z + m + 0.6, body, 0.30, 0.04, -0.10)
        _many(p, [(w / 2 + 1.55, -d / 2 + 2.6 + k * 1.9, z + m - 0.1) for k in range(int(d / 1.9) - 1)], (0.25, 1.0, 1.3), body, -0.25)
        for s in (-1, 1):  # the cross, and the frame of the front
            _many(p, [(s * (w / 2 - 0.3), -d / 2 - 0.30, z + m / 2)], (0.7, 0.7, m - 1.6), body, -0.05)
            for t in (-1, 1):
                _girder(p, (s * (w / 2 - 0.7), -d / 2 - 0.55, z + m / 2 + t * (m / 2 - 1.5)), (s * w * 0.17, -d / 2 - 0.55, z + m / 2 + t * m * 0.12), 0.42, 0.50, body, 0.10)
        plate = [(-1, -0.55), (-0.62, -1), (0.62, -1), (1, -0.55), (1, 0.55), (0.62, 1), (-0.62, 1), (-1, 0.55)]
        p.plate([(x * w * 0.20, y * m * 0.155) for x, y in plate], (0, -d / 2 - 0.95, z + m / 2), 0.5, body)
        _letters(p, words, (0, -d / 2 - 1.33, z + m / 2), m * 0.165, "glow %s 0.55" % mark, "heavy", w * 0.29, thick=0.12, room=0.06)
        for _ in range(5):
            s = luck.choice([-1, 1])
            _many(p, [(s * (w / 2 + 0.5), luck.uniform(-0.4, 0.4) * d, z + luck.uniform(2, m - 3))], (0.9, luck.uniform(1, 2.6), luck.uniform(0.8, 2.0)), body, luck.uniform(-0.3, 0.1))
    _roof_things(p, w, d, h + 1.3, luck, body, 12)


def _tower_crown(p, w, h, luck, tone, trim, lit, warm, words=None):
    """Eight-sided and dark: a shaft with a narrow strip of windows, slanting posts in a bright colour that carry a broad collar."""
    said, edge, body = dict(tone=tone, trim=trim, lit=lit, warm=warm), _city(p, trim), _city(p, tone)
    eight = lambda k: _cut_box(w * k, w * k, w * k * 0.225)
    shaft = [[("plain", 0.22), ("bands", 0.56), ("plain", 0.22)], "plates", [("plain", 0.12), ("bands", 0.76), ("plain", 0.12)], "plates"]
    levels = [(0.0, 0.17, 1.30, "windows"), (0.17, 0.20, 1.36, "plates"), (0.20, 0.235, 1.26, "bands"), (0.235, 0.440, 0.84, shaft), (0.500, 0.524, 1.27, "windows"), (0.524, 0.562, 1.29, "plates"), (0.562, 0.586, 1.27, "windows"), (0.586, 0.820, 0.96, shaft), (0.875, 0.96, 1.22, "windows")]
    for a, b, k, kind in levels:
        _ring_of(p, eight(k), a * h, b * h, kind, luck, storey=1.35, **said)
        _lid_of(p, eight(k), a * h - 0.4, body, 0.9, 0.35, -0.12)
        _lid_of(p, eight(k), b * h - 0.3, body, 0.9, 0.45, 0.04)
    for a, b, k0, k1 in ((0.440, 0.500, 0.84, 1.26), (0.820, 0.875, 0.96, 1.20)):  # the slanting posts
        _ring_of(p, eight(k0 * 0.92), a * h, b * h + 0.5, "plain", luck, tone=tone)
        inner, outer = np.array(eight(k0)), np.array(eight(k1))
        for i in range(8):
            q, r = inner[i], outer[i]
            _girder(p, (*q * 1.02, a * h - 1.5), (*r * 0.97, b * h - 0.2), 1.0, 1.2, edge)
            n = (i + 1) % 8
            mid = (outer[i] + outer[n]) / 2 * 0.97
            _girder(p, (*q * 1.02, a * h + 0.4), (*mid, b * h - 0.3), 0.18, 0.18, body)
            _girder(p, (*outer[i] * 1.03, b * h + 0.1), (*outer[n] * 1.03, b * h + 0.1), 1.0, 1.5, edge, 0.10)
            _girder(p, (*inner[i] * 1.03, a * h - 0.6), (*inner[n] * 1.03, a * h - 0.6), 0.7, 0.6, edge, -0.3)
    for i in range(8):  # posts that run down along the shaft
        q = np.array(eight(0.84))[i] * 1.03
        _girder(p, (*q, 0.235 * h), (*q, 0.440 * h), 0.8, 0.8, edge, -0.35)
        _girder(p, (*(q * 0.96 / 0.84), 0.586 * h), (*(q * 0.96 / 0.84), 0.820 * h), 0.7, 0.7, edge, -0.40)
    _roof_things(p, w * 0.7, w * 0.7, h * 0.965, luck, body, 14)
    if words:
        p.here((0, -w * 0.655, h * 0.543))
        _letters(p, words, (0, -0.5, 0), w * 0.10, "glow #e9eee8 1.3", "thin", w * 0.50, thick=0.15, room=0.12)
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


def _great_window(p, w, h, nx, nz, luck, color="#dcd9a6", power=0.78):
    """One huge window of many panes with light behind it: each pane is dark at its foot and brighter above. Its back is y = 0.4."""
    rng = np.random.default_rng(luck.randrange(9999))
    x, z = (k.ravel() for k in np.meshgrid(np.arange(nx) * w / nx - w / 2, np.arange(nz) * h / nz))
    n, dx, dz = nx * nz, w / nx, h / nz
    tone = np.array(rgb(color)[:3]) * rng.uniform(0.7, 1.2, (n, 1)) * np.where(rng.random((n, 1)) < 0.25, [0.80, 1.0, 1.02], [1.0, 1.0, 1.0]) * power
    for a, b, k in ((0.0, 0.20, 0.22), (0.20, 0.52, 0.80), (0.52, 0.60, 0.45), (0.60, 1.0, 1.0)):
        v = np.stack([np.stack([x + e * dx, 0 * x + 0.36, z + (b if f else a) * dz], 1) for e, f in ((0, 0), (1, 0), (1, 1), (0, 1))], 1).reshape(-1, 3)
        p.add(v, np.arange(n * 4).reshape(-1, 4), "far panes", shine=np.repeat(tone * k * rng.uniform(0.8, 1.15, (n, 1)), 4, 0))
    bars = _city(p, "#26303a")
    _many(p, [(k * dx - w / 2, 0.30, h / 2) for k in range(nx + 1)], (0.085, 0.14, h), bars)
    _many(p, [(0, 0.30, k * dz) for k in range(nz + 1)], (w, 0.14, 0.085), bars)
    _many(p, [(0, 0.27, k * dz) for k in range(0, nz + 1, 3)], (w, 0.2, 0.16), bars)


def _tower_hall(p, w, h, luck, tone, trim, lit, warm, words=None):
    """A broad house with huge windows of many panes in a coloured frame, and blades of the same colour over them."""
    said, body, frame = dict(tone=tone, trim=trim, lit=lit, warm=warm), _city(p, tone), _city(p, trim)
    d, a, n = w * 0.6, h * 0.42, 5
    for k in (0, 180):
        p.here((0, 0, 0), (0, 0, k)).here((0, -d / 2, 0))
        z0, bay = h * 0.055, w / 3
        for i in range(3):
            x = -w / 2 + (i + 0.5) * bay
            p.here((x, 0.4, z0))
            _great_window(p, bay * 0.76, a - z0 - 0.6, 8, 10, luck)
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
            _wall(p, "windows", w, s, luck, storey=s, bay=2.3, **{**said, "lit": 0.86, "warm": "#7c7a5c"})
            _many(p, [(0, 0.30, s * 0.22), (0, 0.30, s * 0.62)], (w, 0.3, s * 0.30), body, -0.1)  # leaves a narrow row of panes
            p.back()
            if i:  # the lowest storey has no blade, only a dark shelf
                _many(p, [(off, -0.35, z + s * 0.72), (off, -0.45, z + s * 0.84)], [(w + 1.6, 2.6, s * 0.24), (w + 1.7, 2.7, 0.12)], frame, luck.gauss(-0.06, 0.05))
            else:
                _many(p, [(0, 0.1, z + s * 0.86)], (w, 1.6, s * 0.20), body, -0.1)
        p.back().back()
    for s in (-1, 1):
        _many(p, [(s * w / 2, 0, h / 2)], (1.0, d, h), body)
    _many(p, [(0, 0, h)], (w, d, 0.8), body)
    _roof_things(p, w * 0.8, d * 0.8, h + 0.4, luck, body, 14)
    if words:
        _roof_sign_at(p, words, (-w * 0.17, -d / 2 - 1.6, a + 0.2), w * 0.36, luck, "#e8231c", "leaf", 1.5, room=0.10)


def _tower_gate(p, w, h, luck, tone, trim, lit, warm):
    """Two broad legs with a long house laid across them and a second one on top of that, so far away that it is mostly air."""
    said, body = dict(tone=tone, trim=trim, lit=lit * 0.12, warm=warm, storey=2.6, bay=2.2), _city(p, tone)
    leg, d, dark = w * 0.37, w * 0.30, dict(tone="#38505f")
    strips = [("ribs", 0.10), ("windows", 0.12), ("ribs", 0.12, dark), ("plates", 0.08), ("windows", 0.18), ("ribs", 0.10, dark), ("plates", 0.10), ("windows", 0.12), ("ribs", 0.08)]
    for s in (-1, 1):
        x = s * (w / 2 - leg / 2)
        _ring_of(p, [(x + a, b - d * 0.36) for a, b in _cut_box(leg, d * 0.28, leg * 0.05)], 0, h * 0.67, [strips, "plates"], luck, **said)
        _many(p, [(x + k * leg, -d / 2 - 0.9, h * 0.335) for k in (-0.47, -0.16, 0.17, 0.47)], (leg * 0.045, 2.2, h * 0.67), body, 0.10)
        _many(p, [(x, -d / 2 - 0.6, h * k) for k in (0.13, 0.29, 0.46)], (leg, 1.5, 1.6), body, -0.1)
    o = [(-w * 0.62, -d * 0.60), (w * 0.64, -d * 0.60), (w * 0.68, -d * 0.40), (w * 0.68, d * 0.6), (-w * 0.62, d * 0.6)]
    _ring_of(p, o, h * 0.655, h * 0.79, [[("plates", 0.16), ("bands", 0.30), ("plates", 0.06), ("windows", 0.24), ("bands", 0.24)], "plates"], luck, **said)
    _lid_of(p, o, h * 0.645, body, 1.2, 0.8, -0.25)
    _lid_of(p, o, h * 0.79, body, 1.2, 1.2, 0.1)
    _many(p, [(-w * 0.58 + (k + 0.5) * w * 1.2 / 18, -d * 0.60 - 0.9, h * 0.66) for k in range(18)], (w * 0.012, 1.6, h * 0.04), body, -0.15)
    o = [(-w * 0.64, -d * 0.50), (w * 0.10, -d * 0.50), (w * 0.14, -d * 0.30), (w * 0.14, d * 0.5), (-w * 0.64, d * 0.5)]
    _ring_of(p, o, h * 0.80, h * 0.955, [[("bands", 0.35), ("plates", 0.10), ("bands", 0.55)], "plates"], luck, **said)
    _lid_of(p, o, h * 0.955, body, 1.2, 1.2, 0.12)
    _many(p, [(-w * 0.40, 0, h * 0.985), (w * 0.02, 0, h * 0.972), (w * 0.42, 0, h * 0.82)], [(w * 0.30, d * 0.6, h * 0.05), (w * 0.12, d * 0.5, h * 0.03), (w * 0.26, d * 0.6, h * 0.05)], body)
    _roof_things(p, w * 0.9, d * 0.8, h * 0.97, luck, body, 10)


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


def _sign_high(words, wide, style, room):
    """How high letters are that fill a sign without touching each other."""
    return min(wide / _strokes(words.split("\n")[0], style, None, room)[1] * 1.15, wide * 0.24)


def _glow_cloud(p, at, wide, high, color="#ff5a4a", power=0.10):
    """The light of a sign in the air around it: a sheet that only adds light, most in its middle and none at its edges."""
    look = "halo cloud " + color
    if look not in _looks:
        m = material(color, roughness=1.0)
        m.name = look
        t = m.node_tree
        g = _Nodes(t)
        x, y = _mark(g, "across"), _mark(g, "up")
        soft = g.math("POWER", g.math("MAXIMUM", 1 - x * x, 0.0), 1.6) * g.math("POWER", g.math("MAXIMUM", 1 - y * y, 0.0), 1.6)
        way = g.node("LightPath")
        both = t.nodes.new("ShaderNodeAddShader")
        t.links.new(g.node("BsdfTransparent").outputs[0], both.inputs[0])
        t.links.new(g.node("Emission", {"Color": rgb(color), "Strength": soft * _mark(g, "power") * g.math("MAXIMUM", g.out(way, "Is Camera Ray"), g.out(way, "Is Glossy Ray"))}).outputs[0], both.inputs[1])
        t.links.new(both.outputs[0], next(n for n in t.nodes if n.type == "OUTPUT_MATERIAL").inputs["Surface"])
        m.cycles.emission_sampling = "NONE"
        m["plain"] = True
        _looks[look] = m
    a, b = (k.ravel() for k in np.meshgrid(np.linspace(-1, 1, 3), np.linspace(-1, 1, 3)))
    i = np.array([0, 1, 3, 4])
    p.add(np.stack([at[0] + a * wide / 2, 0 * a + at[1], at[2] + b * high / 2], 1), np.stack([i, i + 1, i + 4, i + 3], 1), look, across=a, up=b, power=np.full(9, float(power)))
    return p


def _roof_sign_at(p, words, at, wide, luck, color="#ff3a26", emblem=None, power=4.0, small=None, style="heavy", room=0.08, cloud=0.10):
    """Letters of light that stand on thin steel, with an emblem over them. at: the middle of the foot of the letters. Words after
    a line break stand under the others. room: space between the letters, as a share of their height."""
    x, y, z = at
    lines = words.split("\n")
    n = max(4, len(lines[0]))
    high = _sign_high(words, wide, style, room)
    look, thick, step = "glow %s %g" % (color, power), max(0.10, high * 0.08), high * (1.02 if style == "heavy" else 1.30)
    foot = z + (len(lines) - 1) * step
    for k, line in enumerate(lines):
        h, w = (high, wide) if k == 0 else (high * 0.84, wide * min(1.0, len(line) / n * 0.95))
        c = foot + high / 2 - k * step
        _letters(p, line, (x, y, c), h, look, style, w, thick=thick, room=room)
        _letters(p, line, (x, y + thick + 0.04, c), h * 1.03, "dark", style, w * 1.02, thick=0.05, room=room)
    if cloud:
        _glow_cloud(p, (x, y - high * 0.6, foot + high * (0.7 if emblem else 0.4)), wide * 1.7, high * (5.5 if emblem else 3.6) + (len(lines) - 1) * step, color, cloud)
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
        p.tube([(a, y - 0.05, b) for a, b in q], [high * (0.034 + 0.046 * k / (len(q) - 1)) for k in range(len(q))], look, 8)
        p.round([(0, -high * 0.15), (high * 0.106, -high * 0.106), (high * 0.15, 0), (high * 0.106, high * 0.106), (0, high * 0.15)], (q[-1][0], y - 0.05, q[-1][1]), look, None, 20)
        plane = np.array([(0.37, 0.50), (0.66, 1.62), (0.545, 0.05), (0.47, 0.34), (0.66, 1.62)]) * (wide, h) + (x, c)
        p.tube(_dense([(a, y - 0.05, b) for a, b in plane], 0.3), high * 0.062, look, 8)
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
def _roof_sign(p, words="TSURUGAMI", wide=14.0, color="#ff4a3a", emblem=None, small=None, power=4.0, board=None, style="heavy", room=0.08, cloud=0.10):
    """Huge letters of light on a steel frame, for the roof or the front of a big house. emblem: crane, leaf, comet, wave, moon,
    cup or orbit (a line around the words). small: a line under it. room: space between the letters. board: colour of a dark board behind it. cloud:
    how much its light glows in the air. Its foot is at z = 0; it looks towards -y."""
    luck = p.chance
    foot = 0.0
    if board:
        lines = words.split("\n")
        high = _sign_high(words, wide, style, room)
        p.box((0, 0.75, high * (0.66 + (1.02 if style == "heavy" else 1.30) * (len(lines) - 1))), (wide * 1.12, 0.7, high * 1.62), "glow %s 0.75" % board, edge=0.08)
        foot = high * 0.16
    _roof_sign_at(p, words, (0, 0, foot), wide, luck, color, emblem, power, small, style, room, cloud)


@_part("sky bridge", "covered bridge", "bridge between houses", "skywalk")
def _sky_bridge(p, long=60.0, wide=10.0, high=7.5, drop=0.0, tone="#39434e"):
    """A covered bridge from house to house, seen from below: great plates with cut corners, each in a pale rim, with deep dark gaps
    between them, and walls of dark glass behind long thin lines of light. It runs along y from y = 0; drop: how many metres lower
    its far end is. Its floor is at z = 0."""
    luck, body, under, pale = p.chance, _city(p, tone), _city(p, "#8f8a85"), _city(p, "#b08f7a")
    rng = np.random.default_rng(luck.randrange(9999))
    n = max(3, round(long / (wide * 0.52)))
    b = long / n
    z = lambda y: -drop * y / long
    lean, t = -math.degrees(math.atan2(drop, long)), max(0.10, wide * 0.022)
    for i in range(n):
        y0, y1 = i * b, (i + 1) * b
        q = [(-wide / 2, high * 0.10), (-wide / 2 + wide * 0.05, high * 0.05), (wide / 2 - wide * 0.05, high * 0.05), (wide / 2, high * 0.10)]
        v = np.array([(x, y, z(y) + h) for y in (y0, y1) for x, h in q])  # the dark trough above the plates
        p.add(v, [(0, 1, 5, 4), (1, 2, 6, 5), (2, 3, 7, 6)], body, tint=np.full(8, -0.55))
        ring = np.array(_cut_box(wide * 0.90, b * 0.86, b * 0.20)) + (0, (y0 + y1) / 2)
        foot, head = [(x, y, z(y) - t) for x, y in ring], [(x * 1.03, y, z(y) + high * 0.05) for x, y in ring]
        tone_ = luck.gauss(0.0, 0.07)
        p.add(np.array(foot + head), [tuple(range(8))[::-1]] + [(k, (k + 1) % 8, (k + 1) % 8 + 8, k + 8) for k in range(8)], under, tint=np.full(16, tone_))
        inner = np.array(_cut_box(wide * 0.84, b * 0.72, b * 0.17)) + (0, (y0 + y1) / 2)
        for k in range(8):  # its rim, and a thinner line within
            a, c = ring[k], ring[(k + 1) % 8]
            _girder(p, (*a, z(a[1]) - t * 1.1), (*c, z(c[1]) - t * 1.1), t * 0.42, t * 0.6, pale, 0.05)
            a, c = inner[k], inner[(k + 1) % 8]
            _girder(p, (*a, z(a[1]) - t * 1.05), (*c, z(c[1]) - t * 1.05), t * 0.28, t * 0.3, body, -0.1)
        for x in (-0.21, 0.21):  # seams between its sheets
            _girder(p, (x * wide, y0 + b * 0.14, z(y0 + b * 0.14) - t * 1.02), (x * wide, y1 - b * 0.14, z(y1 - b * 0.14) - t * 1.02), t * 0.16, t * 0.2, body, -0.2)
        for _ in range(3):  # hatches
            x, y = luck.uniform(-0.3, 0.3) * wide, luck.uniform(y0 + b * 0.25, y1 - b * 0.25)
            p.box((x, y, z(y) - t * 1.1), (wide * luck.uniform(0.03, 0.08), wide * luck.uniform(0.03, 0.08), t * 0.4), body, (lean, 0, 0), 0.01)
        for x in (-0.12, 0.05, 0.16):  # pipes that show in the gaps
            _girder(p, (x * wide, y0 - b * 0.08, z(y0 - b * 0.08) + 0.0), (x * wide, y0 + b * 0.08, z(y0 + b * 0.08) + 0.0), t * 0.5, t * 0.5, pale, -0.2)
        for s in (-1, 1):  # the walls
            x = s * wide / 2
            _girder(p, (x, y0, z(y0) + high * 0.10), (x, y1, z(y1) + high * 0.10), t * 2.2, t * 2.0, body, 0.1)
            _girder(p, (x, y0, z(y0) + high), (x, y1, z(y1) + high), t * 2.4, t * 2.4, body, 0.1)
            _girder(p, (x + s * t * 0.4, y0, z(y0) + high * 0.10), (x + s * t * 0.4, y0, z(y0) + high), t * 0.7, t * 0.9, body, -0.1)
            _city(p, tone)
            pane = np.array([(x, y0, z(y0) + high * 0.14), (x, y1, z(y1) + high * 0.14), (x, y1, z(y1) + high * 0.97), (x, y0, z(y0) + high * 0.97)])
            p.add(pane, [(0, 1, 2, 3)] if s > 0 else [(3, 2, 1, 0)], "far panes", shine=np.tile(np.array([0.05, 0.13, 0.17]), (4, 1)))
            rows, far = 15, i / max(1, n - 1)
            for k in range(rows):
                h0 = high * (0.16 + 0.78 * (k + 0.5) / rows)
                if luck.random() < 0.12:
                    continue
                warm = min(1.0, max(0.0, 1.3 * far - 0.10 - k / rows * 0.9))
                c = (np.array([0.62, 0.86, 1.0]) * (1 - warm) + np.array([1.0, 0.60, 0.34]) * warm) * luck.uniform(0.45, 1.25)
                w2 = high * 0.011
                a, e = y0 + b * luck.uniform(0.0, 0.06), y1 - b * luck.uniform(0.0, 0.06)
                line = np.array([(x + s * t, a, z(a) + h0 - w2), (x + s * t, e, z(e) + h0 - w2), (x + s * t, e, z(e) + h0 + w2), (x + s * t, a, z(a) + h0 + w2)])
                p.add(line, [(0, 1, 2, 3)] if s > 0 else [(3, 2, 1, 0)], "far panes", shine=np.tile(c, (4, 1)))
    v = np.array([(x, y, z(y) + high + 0.3) for y in (0, long) for x in (-wide / 2, wide / 2)])
    p.add(v, [(0, 1, 3, 2)], body)


# Daylight -------------------------------------------------------------------------------------------------------------------
def sunny_day(sun=(154, 65), power=1.0, fill=1.0, sheen=0.0):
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
    return light("sun", tuple(to * 60), 6.8 * power, "#ffeed7", 0.6, (0, 0, 0))


def _dazzle_to_the_eye(scene_, *_):
    """Just before a picture is taken: glare lies in the lens and not in the street, so each one comes close to the camera, on the
    line to its lamp, and goes out when something stands before the lamp."""
    cam = scene_.camera
    if cam is None:
        return
    eye, turn, graph, d = cam.matrix_world.translation.copy(), cam.matrix_world.to_euler(), bpy.context.evaluated_depsgraph_get(), cam.data
    for o in [o for o in scene_.objects if "dazzle" in o]:
        *at, size = o["dazzle"]
        way = Vector(at) - eye
        far, start, free = way.length, eye.copy(), True
        for _ in range(16):
            left = (Vector(at) - start).length - 0.3
            hit, spot, _n, face, thing, _m = scene_.ray_cast(graph, start, way / far, distance=left) if left > 0 else (False,) * 6
            if not hit:
                break
            looks = thing.data.materials if thing.type == "MESH" else ()
            look = looks[min(len(looks) - 1, thing.data.polygons[face].material_index)] if len(looks) and face < len(thing.data.polygons) else None
            if "dazzle" not in thing and not (look and look.name.split()[0].lower() in ("glass", "halo", "rain", "haze", "steam")):
                free = False
                break
            start = spot + way / far * 0.002
        near = far * 0.9 if d.type == "ORTHO" else min(far * 0.9, d.dof.focus_distance if d.dof.use_dof else max(0.4, d.clip_start * 3))
        o.hide_render, o.location, o.rotation_euler, o.scale = not free, eye + way * (near / far), turn, (size * (1 if d.type == "ORTHO" else near / far),) * 3


def dazzle(at, size=1.5, power=1.0, color="#ffedcf"):
    """The sun caught in a lamp, a pane or chrome, or a headlamp that looks straight at us: far too bright, with a white core and a
    tall soft glow, as a lens draws it. at: where it shines. size: how far its glow reaches there, in metres. It lies over the
    picture wherever the camera stands, and it is gone where something hides that spot."""
    look = "halo dazzle " + color
    if look not in _looks:
        m = material(color, roughness=1.0)
        m.name = look
        t = m.node_tree
        g = _Nodes(t)
        x, y = _mark(g, "across"), _mark(g, "up")
        r = x * x + y * y * 0.21
        glow = g.math("EXPONENT", r / -0.0054) * 20 + g.math("EXPONENT", g.math("SQRT", r) / -0.107) * 3.2
        glow = glow * g.step(x * x + y * y, 1.0, 0.4) * _mark(g, "power") * g.out(g.node("LightPath"), "Is Camera Ray")
        both = t.nodes.new("ShaderNodeAddShader")
        t.links.new(g.node("BsdfTransparent").outputs[0], both.inputs[0])
        t.links.new(g.node("Emission", {"Color": rgb(color), "Strength": glow}).outputs[0], both.inputs[1])
        t.links.new(both.outputs[0], next(n for n in t.nodes if n.type == "OUTPUT_MATERIAL").inputs["Surface"])
        m.cycles.emission_sampling = "NONE"
        m["plain"] = True
        _looks[look] = m
    p = _Parts(0)
    p.add([(-1, -1, 0), (1, -1, 0), (1, 1, 0), (-1, 1, 0)], [(0, 1, 2, 3)], look, across=np.array([-1.0, 1, 1, -1]), up=np.array([-1.0, -1, 1, 1]), power=np.full(4, float(power)))
    o = _on_its_feet(p.done("Dazzle"), tuple(at), 0, size)
    o["dazzle"] = (*map(float, at), float(size))
    o.visible_diffuse = o.visible_glossy = o.visible_transmission = o.visible_shadow = False  # for the eye only: it lights nothing
    if not any(f.__name__ == "_dazzle_to_the_eye" for f in bpy.app.handlers.render_pre):
        bpy.app.handlers.render_pre.append(_dazzle_to_the_eye)
    return o


# The air between the houses, and the whole place -----------------------------------------------------------------------------
def far_haze(clear=620.0, color="#8cb6d4", bright="#dbe2df", sun=(154, 65), start=12.0, low=1.0):
    """Air over great distances, without the noise and the time that haze() takes: the farther a thing is, the more it takes on the
    colour of the air, and towards the sun the air is brighter. clear: at how many metres half of a thing is gone in it. sun: as in
    surroundings(). low: how much more of it lies near the ground, in the first 25 metres. Say it after everything else stands. A
    thing with obj["clear air"] = 0.7 keeps 70 percent of its colours. A colour may also be three numbers, which can be more than 1."""
    to = tuple(_toward(*sun))
    color, bright = (rgb(c) if isinstance(c, str) else (*c[:3], 1.0) for c in (color, bright))
    for m in bpy.data.materials:
        if m.node_tree is None or m.name.startswith(("Haze", "Steam", "halo", "rain", "Dots Stroke")):
            continue
        t = m.node_tree
        end = next((n for n in t.nodes if n.type == "OUTPUT_MATERIAL"), None)
        if end is None or not end.inputs["Surface"].links:
            continue
        old = t.nodes.get("Far air")
        if old is not None:
            t.links.new(old.inputs[1].links[0].from_socket, old.outputs[0].links[0].to_socket)
            t.nodes.remove(old)
        hole = end.inputs["Surface"]
        cut = hole.links[0].from_node
        if cut.type == "MIX_SHADER" and (m.name.startswith("glass ") or any(l.from_node.type == "BSDF_TRANSPARENT" for l in cut.inputs[1].links)):
            hole = cut.inputs[2]  # what lies behind a pane, or behind foam and mist, has its own air
        g = _Nodes(t)
        far = g.out(g.node("CameraData"), "View Distance")
        keep = g.out(g.node("Attribute", attribute_type="OBJECT", attribute_name="clear air"), "Fac")
        high = g.math("MAXIMUM", g.xyz(g.out(g.node("NewGeometry"), "Position"))[2], 0.5) / 25
        thick = (1 - g.math("EXPONENT", high * -1)) / high * low + 1  # all the air on the way up to this spot
        gone = 1 - g.math("POWER", 0.5, g.math("MAXIMUM", far - start, 0.0) / clear * thick * (1 - keep))
        see = g.math("MULTIPLY", gone, g.out(g.node("LightPath"), "Is Camera Ray"))
        near = g.math("MAXIMUM", g.vector("DOT_PRODUCT", g.out(g.node("NewGeometry"), "Incoming"), (-to[0], -to[1], -to[2])), 0.0)
        air = g.node("Emission", {"Color": g.blend(color, bright, g.math("POWER", near, 4.0) * 0.9), "Strength": 1.0})
        mix = t.nodes.new("ShaderNodeMixShader")
        mix.name = "Far air"
        g.put(mix.inputs[0], see)
        t.links.new(hole.links[0].from_socket, mix.inputs[1])
        t.links.new(air.outputs[0], mix.inputs[2])
        t.links.new(mix.outputs[0], hole)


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


def _floor_in(p, outline, z, look, step=0.25, cols=10, tint=None):
    """A floor within an outline (x, y), built in rows along y, so that it can follow a bend. tint: says for x, y and how far a spot
    is from the left and right edge how its colour changes."""
    q = np.array(outline, float)
    a, b = q, np.roll(q, -1, 0)
    y = np.concatenate([np.linspace(q[:, 1].min() + 1e-4, q[:, 1].max() - 1e-4, max(3, int(np.ptp(q[:, 1]) / step)))])
    left, right = np.full(len(y), 1e9), np.full(len(y), -1e9)
    for (x0, y0), (x1, y1) in zip(a, b):
        if abs(y1 - y0) > 1e-9:
            t = (y - y0) / (y1 - y0)
            on = (t >= 0) & (t <= 1)
            x = x0 + (x1 - x0) * t
            left, right = np.where(on, np.minimum(left, x), left), np.where(on, np.maximum(right, x), right)
    k = np.linspace(0, 1, cols + 1)
    x = left[:, None] + (right - left)[:, None] * k[None]
    v = np.stack([x.ravel(), np.repeat(y, cols + 1), np.full(x.size, z)], 1)
    i = (np.arange(len(y) - 1)[:, None] * (cols + 1) + np.arange(cols)).ravel()
    far = np.minimum(x - left[:, None], right[:, None] - x).ravel()
    p.add(v, np.stack([i, i + 1, i + cols + 2, i + cols + 1], 1), look, True, tint=None if tint is None else tint(v[:, 0], v[:, 1], far))
    return p


def _kerb_ring(p, outline, tones, top, luck, wide=0.32, skirt=None, floor="concrete #9b9284", r=0.7):
    """Painted kerb stones around a place, and its floor. outline: (x, y) turning left. skirt: the outline of a painted band on the
    road around it, worn grey where wheels run over it. r: how round the corners are."""
    ring = np.array(_dense(_rounded(np.array(outline, float), r, 6), 0.5, True))
    n = len(ring)
    for a, b in zip(range(0, n, 3), list(range(3, n, 3)) + [n]):
        look, tone = "paint " + tones[(a // 3) % len(tones)], luck.gauss(0, 0.06)
        for k in range(a, min(b, n)):
            q, e = ring[k], ring[(k + 1) % n]
            d = e - q
            l = math.hypot(*d)
            t = math.degrees(math.atan2(d[1], d[0]))
            c = (q + e) / 2 + np.array([-d[1], d[0]]) / max(l, 1e-6) * wide / 2
            p.box((c[0], c[1], top / 2 + 0.01), (l + 0.012, wide, top + 0.02), look, (0, 0, t), 0.022)
            if skirt is None:
                c = (q + e) / 2 - np.array([-d[1], d[0]]) / max(l, 1e-6) * 0.17
                p.box((c[0], c[1], 0.045), (l + 0.012, 0.34, 0.05), look, (0, 0, t), 0.010)
    _floor_in(p, ring, top - 0.004, floor, 0.4, 4)
    if skirt is not None:
        line = np.array(_dense(_rounded(np.array(skirt, float), 0.9, 8), 0.25, True))
        seed = luck.randrange(99)

        def worn(x, y, far):
            grey = np.clip(np.clip((far - 0.10) / 0.22, 0, 1) * (0.75 + 0.5 * _wild(np.stack([x, y * 0.5], 1), 1.6, 3, seed)), 0, 1)
            return grey[:, None] * np.array([0.95, 0.10, -0.22]) + 0.10 * _wild(np.stack([x, y], 1), 5.0, 2, seed + 1)[:, None]
        _floor_in(p, line, 0.026, "paint " + tones[0], 0.12, 26, worn)
        for k in range(len(line)):  # its raised rim
            q, e = line[k], line[(k + 1) % len(line)]
            d = e - q
            l = math.hypot(*d)
            p.box(((q[0] + e[0]) / 2, (q[1] + e[1]) / 2, 0.022), (l + 0.02, 0.055, 0.044), "paint " + tones[-1], (0, 0, math.degrees(math.atan2(d[1], d[0]))), 0.012)


def _carton_board(p, corners, z, luck, paper="paper #f0c08c", lift=0.05, wave=0.024):
    """A sheet of corrugated board on the ground. corners: four places (x, y) in a round; its waves run from the first two to the
    last two. The edge between those two is torn open, so that the waves show there as teeth."""
    seed = luck.randrange(99)
    a, b, c, d = (np.array(k, float) for k in corners)
    long, across = (np.linalg.norm(d - a) + np.linalg.norm(c - b)) / 2, (np.linalg.norm(b - a) + np.linalg.norm(c - d)) / 2
    n, m = int(across / wave * 8), max(24, int(long / 0.014))
    u, v = (k.ravel() for k in np.meshgrid(np.linspace(0, 1, n + 1), np.linspace(0, 1, m + 1)))
    q = (a * (1 - u)[:, None] + b * u[:, None]) * (1 - v)[:, None] + (d * (1 - u)[:, None] + c * u[:, None]) * v[:, None]
    waves = np.sin(u * across / wave * math.tau)
    left = (1 - v) * long + 0.05 * _wild(q, 7.0, 3, seed)
    bare = np.clip((0.15 - left) / 0.07, 0, 1)  # here its upper sheet is gone
    rib = waves * (0.0007 + 0.0032 * bare)
    along = ((d - a) + (c - b)) / np.linalg.norm((d - a) + (c - b))
    q = q + along * (0.010 * waves * np.clip((v - 0.965) / 0.035, 0, 1) + 0.006 * _wild(q, 9.0, 3, seed + 1) * np.abs(v * 2 - 1) ** 9)[:, None]
    fold = np.exp(-((v - 0.42) * long / 0.010) ** 2)
    up = 0.004 + rib + 0.012 * np.clip(_wild(q, 2.2, 3, seed + 2) + 0.1, 0, 1) + lift * np.clip(v * 2 - 1.1, 0, 1) ** 1.6 * np.clip(u * 1.3 - 0.2, 0, 1) - 0.003 * fold - 0.002 * bare
    top = np.column_stack([q, z + up])
    stain = np.clip(_wild(q, 2.4, 3, seed + 3) - 0.12, 0, 1)
    tone = 0.10 * _wild(q, 6.0, 3, seed + 4) - 0.55 * stain - 0.30 * fold + bare * (0.16 * waves - 0.10) - 0.05 * np.abs(_wild(q * (1, 9), 5.0, 2, seed + 5))
    i = (np.arange(m)[:, None] * (n + 1) + np.arange(n)).ravel()
    f, k = np.stack([i, i + 1, i + n + 2, i + n + 1], 1), len(top)
    f = f if (b - a)[0] * (d - a)[1] - (b - a)[1] * (d - a)[0] > 0 else f[:, ::-1]
    rim = np.concatenate([np.arange(n + 1), np.arange(1, m + 1) * (n + 1) + n, m * (n + 1) + np.arange(n - 1, -1, -1), np.arange(m - 1, 0, -1) * (n + 1)])
    e = np.roll(rim, -1)
    p.add(np.vstack([top, top - (0, 0, 0.005)]), (f, f[:, ::-1] + k, np.stack([rim, rim + k, e + k, e], 1), np.stack([rim, e, e + k, rim + k], 1)), paper, False, tint=np.tile(tone, 2)[:, None] * (1, 1.04, 1.12))
    return p


@_part("flat carton", "cardboard sheet", "flattened box")
def _flat_carton(p, wide=1.5):
    """A big carton that somebody took apart: two sheets of corrugated board, one over the other, torn open at one edge, stained,
    with a strip of tape and print."""
    luck, k = p.chance, wide / 1.5
    corner = lambda *q: [(x * k + luck.uniform(-0.02, 0.02), y * k + luck.uniform(-0.02, 0.02)) for x, y in q]
    _carton_board(p, corner((-0.86, -0.20), (-0.68, 0.26), (-0.03, 0.43), (0.11, 0.0)), 0.0, luck, lift=0.03)
    _carton_board(p, corner((-0.30, -0.60), (-0.10, 0.06), (0.69, -0.18), (0.52, -0.82)), 0.024, luck, lift=0.05)
    p.box((0.06 * k, -0.30 * k, 0.042), (0.05, 0.42 * k, 0.0010), "gloss #c39a62", (0, 0, 70), 0.0004)
    p.here((0.16 * k, -0.42 * k, 0.041), (-90, 0, -17))
    _letters(p, luck.choice(["THIS SIDE UP", "PARTS 40 KG", "KEEP DRY"]), (0, 0, 0), 0.050, "sign #7a4a2a", "heavy", 0.32 * k, thick=0.0006)
    p.back()


@_part("flyer", "leaflet", "magazine", "printed sheet on the ground")
def _dropped_print(p, wide=0.26, advert=None, pages=1):
    """A printed sheet somebody dropped, lying on its back. advert: as for a billboard. pages: how thick, 12 for a magazine."""
    luck, high = p.chance, wide * 0.68
    p.box((0, 0, 0.002 + pages * 0.0004), (wide * 1.04, high * 1.06, 0.002 + pages * 0.0008), "paper #ddd6c6", edge=0.0008)
    p.here((0, 0, 0.0036 + pages * 0.0008), (-90, 0, 0))
    _advert(p, wide, high, luck, advert)
    p.back()


@_part("green bottle", "bottle on the ground", "empty bottle")
def _green_bottle(p, high=0.29, color="#2f7a34"):
    """An empty bottle that lies on its side, with a torn label."""
    luck, r = p.chance, high * 0.125
    line = [(0, 0.004), (r * 0.8, 0.0), (r, 0.012), (r, high * 0.56), (r * 0.86, high * 0.66), (r * 0.42, high * 0.77), (r * 0.36, high * 0.95), (r * 0.44, high * 0.955), (r * 0.44, high * 0.99), (r * 0.34, high)]
    p.round(line, (0, 0, r), "gloss " + color, (90, 0, luck.uniform(-20, 20)), 26, open=True)
    p.round([(r * 1.012, high * 0.20), (r * 1.012, high * 0.40)], (0, 0, r), "paper #7f8f4c", (90, 0, 0), 26, open=True)


@_part("paper tray", "food tray", "box of chips", "dropped food")
def _paper_tray(p, wide=0.22):
    """A paper boat for food, red and white, with a few chips left in it and a crumpled napkin."""
    luck, w, d, h = p.chance, wide / 2, wide * 0.30, wide * 0.20
    a, b = [(-w * 0.8, -d * 0.7), (w * 0.8, -d * 0.7), (w * 0.8, d * 0.7), (-w * 0.8, d * 0.7)], [(-w, -d), (w, -d), (w, d), (-w, d)]
    v = np.array([(x, y, 0.004) for x, y in a] + [(x, y, h) for x, y in b])
    p.add(v, [(0, 1, 2, 3)], "paper #d8c9a8")
    for k in range(4):  # flanks in stripes
        m, e = 7, (k + 1) % 4
        t = np.linspace(0, 1, m + 1)
        for i in range(m):
            q = np.array([v[k] + (v[e] - v[k]) * t[i], v[k] + (v[e] - v[k]) * t[i + 1], v[k + 4] + (v[e + 4] - v[k + 4]) * t[i + 1], v[k + 4] + (v[e + 4] - v[k + 4]) * t[i]])
            p.add(np.vstack([q, q * (0.985, 0.985, 1)]), [(0, 1, 2, 3), (7, 6, 5, 4)], "paper #b8301f" if i % 2 == 0 else "paper #ece6d8")
    for _ in range(9):
        p.box((luck.uniform(-0.6, 0.6) * w, luck.uniform(-0.5, 0.5) * d, luck.uniform(0.012, h * 0.8)), (0.055, 0.009, 0.009), "paint #d9a23c", (luck.uniform(-20, 20), luck.uniform(-20, 20), luck.uniform(0, 180)), 0.001)
    f = luck.uniform(0, 6)
    p.here((w * 1.5, d * 0.4, 0.002), (0, 0, 30)).sheet(lambda u, v: ((u - 0.5) * 0.15, (v - 0.5) * 0.13, 0.004 + 0.022 * np.abs(np.sin(u * 7 + f) * np.cos(v * 6 + f))), 14, 14, "paper #e6e0d4").back()


@_part("striped block", "road block", "traffic block", "bollard block")
def _striped_block(p, high=1.0, wide=0.44, foot=0.78):
    """A concrete block at the head of a traffic island: a grey foot that runs out like a skirt, on it a square head in bands of red
    and white, chipped at its edges."""
    luck, k = p.chance, high * 0.52
    line = [(foot / 2, 0.0), (foot / 2, 0.07), (foot / 2 * 0.86, 0.13), (wide / 2 * 1.22, k * 0.55), (wide / 2 * 1.02, k * 0.92), (wide / 2 * 0.98, k)]
    for (a, z0), (b, z1) in zip(line, line[1:]):  # four flanks, each in cells so that the concrete can be uneven
        n = 10
        t = np.linspace(-1, 1, n + 1)
        for side in range(4):
            c, s = [(1, 0), (0, 1), (-1, 0), (0, -1)][side]
            v = np.array([(x * w, -w, z) for w, z in ((a, z0), (b, z1)) for x in t])
            v[:, 1:2] += 0.006 * _wild(v + side * 3, 7.0, 3, 5)[:, None]
            v = np.stack([v[:, 0] * c - v[:, 1] * s, v[:, 0] * s + v[:, 1] * c, v[:, 2]], 1)
            p.add(v, [(i, i + 1, i + n + 2, i + n + 1) for i in range(n)], "concrete #77766f", tint=np.full((len(v), 3), -0.10 * (z0 < 0.1)))
    m = 3
    for i in range(m):
        a, b = k + i * (high - 0.05 - k) / m, k + (i + 1) * (high - 0.05 - k) / m
        p.box((0, 0, (a + b) / 2), (wide * (0.98 - 0.01 * i), wide * (0.98 - 0.01 * i), b - a + 0.003), "paint " + ("#a2341d" if i % 2 == 0 else "#cfc9bd"), edge=0.016)
    p.box((0, 0, high - 0.02), (wide * 0.975, wide * 0.975, 0.065), "concrete #c2bbae", edge=0.022)
    for _ in range(9):  # chips, where the concrete shows
        s, x, z = luck.choice([-1, 1]), luck.uniform(-0.46, 0.46) * wide, luck.uniform(k, high - 0.08)
        at, size = ((s * wide * 0.485, x, z), (0.012, luck.uniform(0.02, 0.07), luck.uniform(0.015, 0.05))) if luck.random() < 0.4 else ((x, -wide * 0.486, z), (luck.uniform(0.02, 0.08), 0.012, luck.uniform(0.015, 0.05)))
        p.box(at, size, "concrete #a8a196", (0, 0, 0), 0.004)


@_part("concrete planter", "plant bed", "raised bed")
def _planter(p, wide=2.6, deep=1.8, high=0.62, plants=True):
    """A bed of cast concrete with earth and low plants in it. plants: False leaves the earth bare."""
    w, d, t = wide / 2, deep / 2, 0.13
    for c, s in (((0, -d + t / 2, high / 2), (wide, t, high)), ((0, d - t / 2, high / 2), (wide, t, high)), ((-w + t / 2, 0, high / 2), (t, deep, high)), ((w - t / 2, 0, high / 2), (t, deep, high))):
        p.box(c, s, "concrete #9a948a", edge=0.02)
    q = np.stack([k.ravel() for k in np.meshgrid(np.linspace(-w + t, w - t, 18), np.linspace(-d + t, d - t, 14))], 1)
    z = high - 0.10 + 0.05 * _wild(q, 2.5, 3, 4)
    i = (np.arange(13)[:, None] * 18 + np.arange(17)).ravel()
    p.add(np.column_stack([q, z]), np.stack([i, i + 1, i + 19, i + 18], 1), "clay #4a3a2a", True)
    _bits(p, [(p.chance.uniform(-w + t, w - t), p.chance.uniform(-d + t, d - t), high - 0.07) for _ in range(30)], p.chance, 0.8)
    if plants:
        p.here((p.chance.uniform(-0.2, 0.2) * wide, 0, high - 0.12), (0, 0, p.chance.uniform(0, 360)))
        _palm_bush(p, min(2.4, wide * 0.75), 9)
        p.back()
        for _ in range(max(3, round(wide * deep * 1.6))):
            _bush(p, (p.chance.uniform(-w + 0.35, w - 0.35), p.chance.uniform(-d + 0.32, d - 0.32), high - 0.24), p.chance.uniform(0.45, 0.85), False, 60)


@_part("snack machine", "food machine", "candy machine", "sweets machine")
def _snack_machine(p, color="#6e2019", lit=1.0):
    """A heavy machine in one dark colour with a small lit window full of packets, yellow warnings, a keypad and a flap. lit: how
    bright it is."""
    luck, w, d, h = p.chance, 1.05, 0.90, 2.02
    p.box((0, 0, h / 2 + 0.05), (w, d, h), "paint " + color, edge=0.022).box((0, 0, 0.03), (w - 0.08, d - 0.08, 0.06), "black")
    f = -d / 2
    p.box((0.12, f - 0.004, 1.34), (0.70, 0.02, 0.92), "black", edge=0.01).frame((0.12, f - 0.016, 1.34), (0.72, 0.94), 0.03, 0.03, "paint #2a0c0b")
    for k, z in enumerate((0.99, 1.30, 1.60)):
        p.box((0.12, f - 0.010, z - 0.035), (0.66, 0.02, 0.018), "steel").box((0.12, f - 0.004, z + 0.255), (0.64, 0.012, 0.012), "glow #ffe3c0 %g" % (5 * lit))
        for i in range(6):
            tone = luck.choice(["#ff6a5a", "#ffd24a", "#f4efe4", "#6ad0c8", "#ff8ab0", "#8fd05a"])
            p.box((-0.13 + i * 0.10, f - 0.018, z + 0.080), (0.078, 0.02, luck.uniform(0.13, 0.19)), "glow %s %g" % (tone, 0.35 * lit), (0, luck.gauss(0, 4), 0), 0.008)
    p.box((-0.39, f - 0.010, 1.46), (0.16, 0.012, 0.13), "sign #c99a1c", edge=0.003).box((-0.39, f - 0.010, 1.25), (0.16, 0.012, 0.09), "sign #c99a1c", edge=0.003)
    p.plate([(-0.05, -0.04), (0.05, -0.04), (0, 0.045)], (-0.39, f - 0.018, 1.46), 0.003, "sign #1c1712")
    _letters(p, "HOT", (-0.39, f - 0.0175, 1.25), 0.045, "sign #1c1712", "heavy", 0.13, thick=0.001)
    p.box((-0.39, f - 0.014, 0.98), (0.15, 0.02, 0.24), "plastic #1d1e20", edge=0.006)
    for i in range(12):
        p.box((-0.43 + i % 3 * 0.04, f - 0.027, 1.05 - i // 3 * 0.045), (0.028, 0.010, 0.030), "plastic #8d8f90", edge=0.004)
    p.box((0, f - 0.006, 0.66), (0.90, 0.014, 0.045), "glow #ff7a2a %g" % (1.3 * lit), edge=0.004).box((0.10, f - 0.012, 0.36), (0.62, 0.03, 0.24), "black", edge=0.012).box((0.10, f - 0.030, 0.40), (0.56, 0.012, 0.15), "plastic #2a2b2d", (-6, 0, 0), 0.006)
    _letters(p, luck.choice(["NIBBLES", "HOT PIES", "CRISPY BITS", "HOT NOODLES"]), (0.0, f - 0.0035, 1.955), 0.10, "glow #ffcf6a %g" % (1.6 * lit), "heavy", 0.8, thick=0.004)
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


def boulevard(long=76.0, bend=84.0, seed=1, people=6, cars=4, city=True, walker=None, air=1.0, sun=(154, 65), day=True, towers=True):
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
    p, y0, y1, top, high = _Parts(seed), -16.0, long - 16.0, 0.17, 0.27  # the walk on the left lies higher than the rest
    left, right, second, far = -4.31, 4.2, 7.05, 13.0
    _looks["boulevard road"] = _asphalt("#6d6862", 0.0, [("#efe9dc", left, 0.13, 1, 0, 0, 0), ("#f4f0e6", 0.0, 0.17, 2.8, 3.0, 0, 0), ("#dba53a", right, 0.13, 1, 0, 0, 0), ("#dba53a", second, 0.13, 1, 0, 0, 0), ("#efe9dc", far - 0.55, 0.13, 1, 0, 0, 0)], seed, 0.0, 0.22, True, 0.72, 0.3)
    _looks["boulevard walk"] = _asphalt("#565c60", 0.0, [], seed + 3, 0.0, 0.35, True, 0.5)
    if "tar" not in _looks:
        _looks["tar"], _looks["still water"] = _tar_look(), _still_water()
    lie = _Lie(long, 27.4, 0.0, seed, None, 0.8, 0.02)
    lie.wheels = [-2.95, -1.42, 1.05, 2.55, 9.3, 10.9]
    lie.skids = [(luck.choice(lie.wheels) + luck.uniform(-0.3, 0.3), luck.uniform(-4, 30), luck.uniform(2.5, 7.0), luck.uniform(-0.06, 0.06)) for _ in range(9)]
    rows = y0 + (y1 - y0) * np.linspace(0, 1, 430)
    drift = lambda x, y: 0.10 * _wild(np.stack([x * 1.6, y * 0.12], 1), 1.0, 3, seed + 9)
    fresh = lambda x, y, x0, x1, y0, y1: 0.42 * (np.clip(np.minimum(x - x0, x1 - x) / 0.05, 0, 1) * np.clip(np.minimum(y - y0, y1 - y) / 0.12, 0, 1))  # a mended piece

    def lanes(x, y):  # oil in the middle of each lane, bright where wheels polish it; far away the inner lane looks paler, the outer one hardly
        far = np.clip((y - 4) / 8, 0, 1)
        t = np.interp(x + 0.10 * np.sin(y * 0.31), [-5.0, -4.4, -3.4, -3.0, -2.6, -2.2, -1.9, -1.2, -0.6, 0.3, 0.65, 1.0, 1.3, 1.7, 2.0, 2.3, 2.6, 3.1, 3.6, 4.1, 4.9, 5.6, 6.8, 9.0, 13.0],
            [-0.44, -0.48, -0.54, -0.70, -0.49, -0.55, -0.52, -0.12, 0.0, 0.10, 0.0, -0.06, -0.34, -0.28, -0.18, -0.26, -0.48, -0.62, -0.56, -0.50, -0.55, -0.50, -0.36, -0.2, 0.0])
        t = t + np.clip((-2.4 - x) / 0.6, 0, 1) * np.interp(y, [0, 0.5, 0.9, 1.3], [-0.28, -0.10, 0.08, 0.17]) + 0.38 * np.exp(-((x - 0.15) / 0.7) ** 2) * np.clip((y - 3) / 3, 0, 1) * np.clip((18 - y) / 7, 0, 1)
        far = far * np.interp(x, [2.0, 2.9, 4.0, 4.8, 6.5, 13.0], [1.0, 0.55, 0.60, 0.0, 0.0, 0.4])
        t = t * (1 - 0.45 * far) + 0.52 * far + drift(x, y) + fresh(x, y, 0.68, 3.85, 15.5, 17.5) * 0.6 + fresh(x, y, 1.9, 3.8, 28.0, 31.4) * 0.6
        return t[:, None] * np.where(t[:, None] < 0, [1.0, 0.99, 0.90], [1.0, 1.0, 1.0])
    _flat_ground(p, np.concatenate([np.arange(-5.03, 4.6, 0.085), np.arange(4.7, 13.3, 0.17)]), rows, 0.0, "boulevard road", lie=lie, tint=lanes)
    p.box((2.95, 19.45, 0.030), (2.9, 0.13, 0.008), "dark", (0, 0, -6), 0.001)  # a joint filled with tar
    _mended_far = [(-1.9, 13.0), (1.9, 21.0), (9.8, 9.0)]
    for a, b in _mended_far:  # a few dark lines of tar
        _tar(p, lie, [(a, b), (a + 0.05, b + 2.2), (a + luck.uniform(-0.3, 0.3), b + 5.0), (a + luck.uniform(-0.5, 0.5), b + 8.0)], 0.035, luck)
    drain = (0.50, 2.50)
    for a, b in ((y0, drain[0] - 0.02), (drain[1] + 0.02, y1)):
        _painted_kerbs(p, -4.87, -1, a, b, high, luck, long=1.36, wide=0.13, foot=0.47, plates=[(-1.22, 0.14), (2.9, 4.3)] + [(y, y + 1.36) for y in np.arange(9.0, y1, 6.8)])
    _painted_kerbs(p, far, 1, y0, y1, top, luck)
    y = y0  # behind the kerb: big slabs, a smooth dark walk, a pale band, slabs again, a blue band
    p.box((-5.44, (drain[0] + drain[1]) / 2, high / 2), (0.86, drain[1] - drain[0] + 0.2, high - 0.012), "concrete #8e8676", edge=0.004)
    while y < y1:
        l = 1.36 * luck.uniform(0.96, 1.04)
        for x0, x1, tones in ((-5.85, -5.02, ("#a79c8a", "#a0968a", "#aea290")), (-10.28, -9.42, ("#9d9384", "#a59a8a", "#968d80"))):
            p.box(((x0 + x1) / 2, y + l / 2, high / 2 + luck.uniform(-0.003, 0.003)), (x1 - x0 - 0.014, l - 0.014, high), "concrete " + luck.choice(tones), (luck.gauss(0, 0.15), luck.gauss(0, 0.2), 0), 0.006)
        p.box((-7.07, y, high + 0.003), (2.42, 0.013, 0.008), "dark", None, 0.001)
        y += l
    p.box((-5.858, (y0 + y1) / 2, high - 0.02), (0.018, 0.01, 0.01), "dark")
    _flat_ground(p, np.arange(-8.32, -5.80, 0.14), np.arange(y0, y1, 0.3), high, "boulevard walk")
    _paved(p, -17.6, -12.0, y0, y1, high, luck, "flags", None, seed + 1, 0.0, 0.35, "#b0a794")
    _strip(p, -9.40, -8.30, y0, y1, high + 0.002, "concrete #d6cfbd", luck, 1.36, 0.008)
    _strip(p, -12.0, -10.28, y0, y1, high + 0.002, "paint #2a689f", luck, 1.36, 0.006)
    for k in range(int((y1 - y0) / 11)):  # white arrows for those who walk
        y = 1.05 + 11 * k
        p.box((-6.42, y - 0.05, high + 0.006), (0.62, 0.11, 0.006), "paint #cfc9ba", (0, 0, 12), 0.001)
        p.plate([(0.0, -0.20), (0.42, 0.0), (0.0, 0.20)], (-6.10, y + 0.02, high + 0.004), 0.006, "paint #cfc9ba", (-90, 0, 12))
    _paved(p, far + 0.36, far + 9.0, y0, y1, top, luck, "flags", None, seed + 2, 0.0, 0.3, "#a59c8b")
    _kerb_ring(p, [(4.92, 17.4), (6.18, 17.5), (6.24, 24.0), (6.24, y1 - 2), (4.78, y1 - 2), (4.90, 24.0)], ["#2f6f9f", "#2a6896", "#4a90c2"], top, luck, 0.24, [(4.42, 18.0), (4.85, 16.3), (6.55, 17.0), (6.90, 18.7), (6.90, y1 - 1.4), (4.42, y1 - 1.4)], r=0.25)
    _bits(p, [(luck.uniform(-4.9, 13.0), luck.uniform(-1, 30), 0.03) for _ in range(150)] + [(luck.uniform(-17, -5.1), luck.uniform(-2, 24), high + 0.004) for _ in range(120)] + [(luck.gauss(-4.6, 0.12), luck.uniform(-3, 24), 0.075) for _ in range(120)], luck, 0.3)
    for u, y in ((-0.82, 7.8), (-0.71, 9.0), (-0.68, 5.75), (3.3, 12.6)):  # what a tyre left when somebody braked
        for k in range(4):
            for i in range(4):
                p.box((u + k * 0.052, y + (i + 0.5) * 0.24, 0.0345), (0.020 + 0.006 * (k % 2), 0.242, 0.0015), "rubber #2c2723", None, 0.0004)
    for _ in range(60):  # chewing gum and drops of oil
        r = luck.uniform(0.012, 0.035)
        p.round([(r, 0), (r * 0.9, 0.0015), (0, 0.002)], (luck.uniform(-4.2, 4.0), luck.uniform(1.0, 16), 0.031), "dark", None, 9)
    p.bow(bend)
    out.append(_on_its_feet(p.done("Boulevard"), tuple(o0), turn0))
    # the road behind the camera, coarser and with dice of its own: for whoever turns round, never in a mirror
    p, y_, back = _Parts(seed + 1), -92.0, random.Random(seed)
    _flat_ground(p, np.concatenate([np.arange(-5.03, 4.6, 0.17), np.arange(4.7, 13.3, 0.34)]), np.append(np.arange(y_, y0, 0.5), y0), 0.0, "boulevard road", lie=lie, tint=lanes)
    _flat_ground(p, np.arange(-8.32, -5.80, 0.28), np.append(np.arange(y_, y0, 0.6), y0), high, "boulevard walk")
    _painted_kerbs(p, -4.87, -1, y_, y0, high, back, long=1.36, wide=0.13, foot=0.47)
    _painted_kerbs(p, far, 1, y_, y0, top, back)
    _paved(p, -17.6, -12.0, y_, y0, high, back, "flags", None, seed + 3, 0.0, 0.35, "#b0a794")
    _paved(p, far + 0.36, far + 9.0, y_, y0, top, back, "flags", None, seed + 4, 0.0, 0.3, "#a59c8b")
    for x0, x1, look in ((-5.85, -5.02, "concrete #a79c8a"), (-9.40, -8.30, "concrete #d6cfbd"), (-10.28, -9.42, "concrete #9d9384"), (-12.0, -10.28, "paint #2a689f")):
        _strip(p, x0, x1, y_, y0, high + 0.002, look, back, 1.36, 0.008)
    p.bow(bend)
    rear = [_on_its_feet(p.done("Boulevard behind"), tuple(o0), turn0)]
    behind = lambda name, u, y, z, t, size=1.0, **said: rear.append(put(name, at(u, y, z), way(y) + t, size, **said))
    for k in range(15):
        behind("safety rail", -6.16, -20.0 - 4.28 * k, high, 90, seed=k % 3, wide=3.9)
    for k in range(12):
        behind("wire fence", -18.2, -19.0 - 5.9 * k, high, 90, seed=k % 3, wide=5.78, high=5.5)
        behind("wire fence", far + 9.4, -19.0 - 6.6 * k, top, -90, seed=k % 3, wide=5.78, high=5.5)
    for k in range(5):
        behind("palm", -14.5, -25.0 - 15.5 * k, high, 40 * k, 1.25, seed=1, high=10.1, thick=0.24, skirt=0.90)
        behind("palm", far + 5.0, -21.0 - 15.5 * k, top, 70 * k, 1.25, seed=2, high=10.2, thick=0.24, skirt=0.90)
        behind("palm bush", -14.0, -27.5 - 15.5 * k, high, 90 * k, 0.8, seed=2)
        behind("flood lamp", -11.0, -32.0 - 15.5 * k, high, 90, seed=k % 3)
    for k in range(4):
        behind("snack machine", -16.6, -36.0 - 1.35 * k, high, 90, 1.2, seed=k % 3, lit=0.04)
        behind("locker", far + 7.8, -33.0 - 1.75 * k, top, -90, 1.34, seed=k % 3, color="#8a2f24")
    for o in rear:
        for one in (o, *o.children_recursive):
            one.visible_glossy = False
    out += rear
    q = _Parts(seed)
    q.box((0, 260, -0.06), (1500, 1200, 0.1), "concrete #6d675e", edge=0.01)
    out.append(_on_its_feet(q.done("Ground"), (0, 0, 0)))
    # along the road
    put_at = lambda name, u, y, z, t, **said: out.append(put(name, at(u, y, z), way(y) + t, seed=said.pop("seed", luck.randrange(3)), **said))
    put_at("kerb drain", -4.80, sum(drain) / 2, 0.03, 90, wide=drain[1] - drain[0])
    for u, y in [(-5.06, -5.70), (-5.06, -1.42), (-5.09, 2.55)] + [(-6.16, 9.70 + 4.28 * k) for k in range(int((long - 30) / 4.28))]:  # with a gap where people cross
        put_at("safety rail", u, y, high, 90, wide=3.25 if y == 2.55 else 3.9)
    put_at("flat carton", -3.80, 0.0, 0.032, 0, seed=0)
    put_at("green bottle", -3.885, -0.17, 0.085, 58, color="#1f4a27")
    put_at("flyer", -3.61, 0.835, 0.034, 62, wide=0.20, advert="trip")
    put_at("flyer", -3.12, -0.34, 0.034, 40, wide=0.30, advert="loan", pages=14)
    add("paper tray", 4.34, 5.66, 0.032, 12)
    add("flyer", -7.9, 6.2, high + 0.004, 160, wide=0.24, advert="trip")
    add("light bar", 16.4, 16.5, top, -48.5)
    add("light bar", 30.1, 28.3, top, -48)
    add("striped block", 14.88, 14.92, top, -25)
    add("striped block", 20.7, 21.4, top, -35)
    for x, y in ((26.3, 26.0), (28.2, 24.3), (30.1, 22.6)):
        add("concrete barrier", x, y, top, -42, stripes=True)
    # left of the walk
    add("flood lamp", -11.1, 9.2, high, 40, head=0.36, lit=0.85)
    add("flood lamp", -4.7, 18.0, high, -120)
    add("flood lamp", 12.5, 36.0, high, -110)
    add("palm", -9.25, 18.0, high, 0, high=21.5, thick=0.41, skirt=0.58, leaves=46, seed=0)
    add("concrete planter", -8.7, 17.9, high, 46, wide=3.6, plants=False)
    add("palm bush", -8.1, 17.5, high + 0.42, 0, seed=0, high=4.3, leaves=12)
    add("palm bush", -9.3, 17.2, high + 0.42, 70, seed=1, high=3.3, leaves=7)
    add("palm bush", -6.9, 18.3, high + 0.42, 160, seed=2, high=3.5, leaves=9)
    add("palm", 11.9, 32.3, high, 0, 1.25, high=10.1, thick=0.24, skirt=0.90, seed=1)
    add("palm bush", 10.4, 31.8, high, 20, 0.8, seed=2)
    add("palm bush", 13.4, 33.4, high, 90, 0.8, seed=0)
    for x, y, t in ((38.4, 45.6, 0), (40.4, 44.6, 80), (42.3, 43.2, 200)):  # green ones in the shade
        add("palm bush", x, y, high, t, high=2.9, leaves=20, seed=t % 3)
    add("palm", 32.2, 37.0, high, 0, 1.25, high=10.2, thick=0.24, skirt=0.90, seed=2)
    add("spiked fence", -13.35, 14.1, high + 0.42, 19, wide=3.07, high=2.05)
    add("spiked fence", -16.3, 13.1, high + 0.42, 19, wide=3.07, high=2.05)
    add("spiked fence", -12.05, 15.95, high + 0.42, 96, wide=2.72, high=2.05)
    add("spiked fence", -12.3, 18.7, high + 0.42, 96, wide=2.72, high=2.05)
    for x, y, t in ((-12.35, 13.75, 20), (-14.7, 12.9, 20), (-11.0, 16.6, 60), (-4.6, 21.6, 47), (-2.9, 23.4, 46), (4.0, 29.5, 42), (5.8, 31.1, 40)):
        add("concrete barrier", x, y, high, t)
    for k in range(4):
        add("wire fence", -11.7 + 14.8 * (k + 0.5) / 4, 20.4 + 15.6 * (k + 0.5) / 4, high, 46.5, wide=5.36, high=5.6)
    for k in range(6):
        add("wire fence", 5.9 + 24.9 * (k + 0.5) / 6, 41.8 + 24.2 * (k + 0.5) / 6, high, 44.2, wide=5.78, high=5.5)
    for k in range(4):
        add("spiked fence", 4.2 + 2.36 * k, 38.6 + 1.5 * k, high, 32.5, wide=2.8, high=2.3)
    for k, (kind, size) in enumerate((("snack machine", 1.18), ("snack machine", 1.14), ("game machine", 1.12))):
        add(kind, -5.75 + k * 1.28, 19.3 + k * 0.86, high, 34, size, seed=k, **(dict(lit=0.12) if k < 2 else {}))
    for k in range(4):
        add("locker", -1.9 + k * 1.0 + (0.7 if k == 3 else 0), 24.6 + k * 0.95 + (0.6 if k == 3 else 0), high, 40, 1.12)
    add("billboard tower", -27.6, 29.0, 0, 31, first=9.3, step=6.0, adverts=["razor", "club", "noodles"])
    for x, y, z, r, h, c in ((-27.2, 24.8, 2.45, 2.45, 3.4, "#2f3436"), (-27.4, 32.2, 3.3, 1.5, 2.5, "#666a69")):
        out.append(put("storage tank", spot(x, y, z), 20, radius=r, high=h, color=c))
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
    for k in range(3):  # fat old pipes beside the second tank
        q.bent([(-26.4 + 0.62 * k, 30.4, 5.5 - 0.35 * k), (-25.2 + 0.62 * k, 30.2, 5.5 - 0.35 * k), (-25.2 + 0.62 * k, 30.0, 2.2)], 0.24, "paint #6d5f56", 16, 0.5)
    q.box((-33.0, 37.5, 1.75), (34, 0.4, 3.5), "paint #2a2f30", edge=0.02).box((-33.0, 37.2, 3.3), (34, 0.2, 0.3), "paint #7a4a20", edge=0.02)
    for i in range(14):  # cases, pumps and pipes that fill the yard
        x, y = luck.uniform(-24.0, -13.5), luck.uniform(20.0, 25.0)
        h = luck.uniform(0.6, 1.7)
        q.box((x, y, h / 2 + 0.17), (luck.uniform(0.6, 1.8), luck.uniform(0.6, 1.4), h), "paint " + luck.choice(["#3b4046", "#2c3a42", "#5a4434", "#4a4d50", "#6b3f1f"]), (0, 0, luck.uniform(0, 90)), 0.03)
    q.box((-33.95, 26.0, 21.5), (1.25, 0.95, 26.0), "paint #161b20", edge=0.05).box((-33.4, 25.6, 14.75), (1.5, 1.1, 1.7), "paint #2f3a42", (0, 0, 14), 0.10)
    for z0, x1, z1 in ((22.3, -28.6, 20.6), (14.9, -28.2, 13.5)):
        _girder(q, (-34.0, 26.2, z0), (x1, 28.6, z1), 0.42, 0.50, "paint #27363f")
    q.box((-14.9, 14.6, 0.38), (6.2, 0.30, 0.44), "concrete #6f6d69", (0, 0, 19), 0.02).box((-12.18, 17.3, 0.38), (5.6, 0.30, 0.44), "concrete #6f6d69", (0, 0, 96), 0.02)
    out.append(_on_its_feet(q.done("Platform")))
    # right
    add("ad board", 22.2, 19.6, 0, -104, legs=4.25, wide=4.5, high=1.6, advert="loan", second="cash")
    add("ad board", 22.5, 44.0, 0, -16, legs=1.0, wide=4.6, high=2.7, advert="scent")
    add("ad board", 40.0, 54.0, 0, -32, legs=2.0, wide=5.6, high=2.6, advert="tea")
    for k in range(6):
        add("locker", 37.4 + k * 1.72, 52.4 - k * 0.98, top, -34, 1.34, color="#8a2f24")
    if cars > 0:
        add("wedge car", 37.6, 40.6, 0.035, -78, color="#17191c", stripe="#22262b", wheels=("#1c1c1e", "#2a2b2e"), words="", picture=False, trim="#3a3c3e", lights=False)
    q = _Parts(seed + 4)
    q.here((34.0, 23.5, 0), (0, 0, -46))
    q.box((0, 0, 4.05), (17, 8.5, 0.42), "paint #22272e", edge=0.04).box((0, -4.2, 3.86), (17, 0.10, 0.62), "paint #2f3a44", edge=0.02).box((0, 4.0, 2.0), (17, 0.25, 4.0), "paint #1c2025")
    for k in range(6):
        q.box((-8.0 + k * 3.2, -3.9, 2.0), (0.24, 0.24, 4.0), "paint #20252b", edge=0.02).box((-6.4 + k * 3.2, 3.8, 1.6), (2.5, 0.12, 2.3), luck.choice(["paint #3a2b22", "glow #6a5a3c 0.25", "paint #2b2320", "paint #30343a"]), edge=0.01)
        q.box((-7.0 + k * 3.0, 1.2, 0.6), (1.9, 0.8, 1.2), "paint " + luck.choice(["#3a2a24", "#28323a", "#4a2a20"]), edge=0.03)
    q.box((-5.8, -2.4, 1.75), (0.75, 0.08, 1.05), "glow #7fd0f0 1.6", edge=0.02).back()
    q.here((53.2, 73.5, 2.8), (0, 0, -36)).box((0, 2.5, 4.2), (12.6, 5.5, 8.4), "paint #4f5f6b", (-24, 0, 0), 0.1)
    for k in range(7):
        _girder(q, (-5.4 + k * 1.95, -2.5, 0.0), (-8.2 + k * 1.95, 1.3, 8.2), 0.95, 0.45, "paint #dfe3e2")
    q.back().here((61.5, 69.5, 0.6), (0, 0, -42))
    _wall(q, "plates", 14.5, 9.4, luck, tone="#84929b", storey=2.3)
    _girder(q, (-9.4, -0.6, 0), (-7.0, 0.2, 9.4), 1.2, 0.6, "paint #c9cfce").box((0, 1.4, 9.5), (15.2, 3.4, 0.5), _city(q, "#7d8a92"), edge=0.05)
    _many(q, [(-3.4, -0.25, 5.4), (2.2, -0.25, 3.0)], [(3.6, 0.5, 0.5), (5.2, 0.5, 1.6)], "paint #2a343c")
    q.back()
    way_ = np.array([(27.0, 76.5, 6.0), (38.4, 70, 8.06), (61.2, 58, 12.8), (70.0, 53.4, 14.7)])
    q.tube(way_, 0.62, "paint #48545d", 20)
    for t in np.linspace(0.16, 0.92, 9):  # its rings
        c = np.array([np.interp(t, np.linspace(0, 1, 4), way_[:, k]) for k in range(3)])
        d = (way_[2] - way_[1]) / np.linalg.norm(way_[2] - way_[1]) * 0.14
        q.tube([c - d, c + d], 0.76, "paint #39444d", 20)
        q.rod(c - (0, 0, 0.5), (c[0], c[1], 0), 0.16, "paint #2c353c", 8)
    out.append(_on_its_feet(q.done("Dark roof")))
    out[-1]["clear air"] = 0.55
    for x, y in ((25.0, 22.5), (26.3, 21.6), (27.6, 20.7)):
        add("snack machine", x, y, top, -52, 1.2, lit=0.04)
    if cars > 0:
        for i, (name, x, y, t, said) in enumerate((("box van", 4.9, 14.1, -36, dict(color="#fbf9f2", dust=0.15)), ("wedge car", 10.4, 20.5, -41, dict(color="#c9c5ba", stripe="#a9a69c", wheels=("#1c1c1e", "#2a2b2e"), words="", picture=False, trim="#8a8c8c")), ("box van", 17.6, 27.4, -47, dict(color="#40262b")), ("box van", 23.7, 30.8, -52, dict(color="#14171b")))):
            if i < cars:
                add(name, x, y, 0.035, t, lights=True, power=3, **(dict(bright=2, size=0.88) if name == "box van" else {}), **said)
                if day and i < 3:  # the sun in a lamp, a pillar, a windscreen
                    out.append(dazzle(*(((4.20, 11.84, 0.96), 1.35, 0.9), ((10.62, 19.48, 1.06), 2.25, 1.0), ((18.17, 26.78, 1.55), 1.35, 0.7))[i]))
    if city:
        out += _city_of_giants(luck, towers)
    if people:
        lane = [((-6.65, 7.0), 118), ((-8.6, 9.8), 130), ((-8.0, 12.6), 160), ((-3.2, 14.0), -20), ((-0.9, 21.0), 150), ((0.6, 22.0), 100), ((2.2, 23.6), 130), ((-6.8, 14.4), -30), ((7.0, 28.5), 150), ((23.0, 23.5), 60)]
        out += walkers([(spot(x, y, high if x < 15 else top), t) for (x, y), t in lane[:people]], walker, seed)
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
        tower("stack", -41.5, 106, 12, 124, tone="#54667a", lit=0.75, words="Q9")
        tower("terraces", -26.5, 88, 33, 29, tone="#8fa6bd", lit=0.18)
        tower("cut", -30.2, 161, 21, 124, tone="#566a80", trim="#e8b064", lit=0.93)
        tower("cut", -7.9, 162, 21.5, 127, tone="#54687e", trim="#e8b064", lit=0.93)
        tower("cut", 14.9, 160, 21.5, 128, tone="#50647a", trim="#e8b064", lit=0.93)
        tower("cut", 38.5, 172, 19, 132, tone="#435567", lit=0.6)
        tower("ribs", 9.5, 98, 15, 36, tone="#a4b8c0", lit=0.7, clear=-0.35)
        tower("hall", 26.4, 78, 24, 23.5, z=7.0, tone="#48535e", trim="#e0987a", lit=0.8, clear=-0.15, words="MOMIJI")
        tower("blocks", 43, 192, 19, 188, tone="#5d6a75", lit=0.4)
        tower("blocks", 70, 128, 22, 88, tone="#30485a", lit=0.45, clear=0.45)
        tower("blocks", 107, 172, 36, 180, -28, tone="#254257", lit=0.6, clear=0.55)
        tower("blocks", 131, 176, 40, 190, -34, tone="#22394b", lit=0.4, clear=0.5)
        tower("ribs", 78, 121, 17, 46, -30, tone="#35525c", lit=0.4, clear=0.5)
        tower("blocks", 92, 122, 21, 66, -20, tone="#283c4a", lit=0.4, clear=0.6)
        tower("crown", 83, 95, 15.6, 113, -40, tone="#23405a", trim="#b58a6c", lit=0.93, warm="#7f9a98", clear=0.58, words="LANTERN")
        tower("crown", 118.5, 104, 13.8, 121, -47, tone="#1f3a50", trim="#b58a6c", lit=0.93, warm="#7f9a98", clear=0.62)
        tower("blocks", 130, 137, 46, 170, -44, tone="#1a3142", lit=0.25, clear=0.66)
        tower("blocks", 158, 152, 62, 190, -46, tone="#1a3142", lit=0.2, clear=0.62)
        tower("blocks", 141, 100, 26, 125, -50, tone="#142a38", lit=0.3, clear=0.70)
        tower("terraces", 80, 88, 34, 22, -38, tone="#2d485e", lit=0.6, clear=0.62)
        tower("ribs", 64, 96, 15, 12, -30, tone="#9aa7ad", lit=0.2, clear=0.5)
        tower("gate", -157, 241, 99.7, 96.5, 4, tone="#48708c", lit=0.5)
        tower("gate", -292, 268, 104, 94, 12, tone="#48708c", lit=0.4)
        tower("blocks", -432, 662, 46, 92, tone="#6b8494", clear=-1.2)
        q = _Parts(3)
        q.box((26.4, 78, 3.5), (25, 15, 7), _city(q, "#55504c"), edge=0.05)
        out.append(_on_its_feet(q.done("Plinth")))
        # the same houses once more behind the camera: not in mirrors, and they take nothing from the light of the sky
        for k, x, y, turn in ((1, 20, -118, 172), (6, 62, -98, 150), (2, -44, -150, 10), (3, 6, -172, 0), (4, 62, -160, -8), (9, -92, -96, 50), (15, 108, -120, -40), (1, -78, -52, 236), (11, 158, -60, -80), (8, -150, -40, 80), (13, 118, -34, -70)):
            o = _twin(out[k])
            o.location, o.rotation_euler, o["clear air"] = (x, y, 0), (0, 0, math.radians(turn)), 0.35
            for one in (o, *o.children_recursive):
                one.visible_glossy = one.visible_diffuse = one.visible_shadow = False
            out.append(o)
        o = put("sky bridge", (47.3, 10, 85), -2.6, seed=0, long=152, wide=24.5, high=21.0, drop=32.4)
        o["clear air"] = 0.35  # its shadow lies on the right side of the road
        out.append(o)
        tower("blocks", -53, 192, 13, 133, tone="#3f5160", lit=0.35)
    sign("roof sign", -20.0, 146, 80.8, words="TSURUGAMI", wide=32, color="#ff5a52", emblem="crane", power=1.25, cloud=0.16)
    sign("roof sign", 7.5, 66, 23.4, words="MORNING\nAIR", wide=12.6, color="#e6fbf4", emblem="orbit", power=2.6, board="#1a474e", style="medium", room=0.10, cloud=0.0)
    sign("light cactus", 8.0, 66.5, 30.6, high=4.4)
    sign("lit panels", -32, 148, 55.7, wide=15.5, high=12.0)
    sign("roof sign", 60.6, 100, 37.5, -20, words="MOONRISE", wide=9.5, color="#e8efe9", emblem="moon", power=1.2, style="medium")
    sign("roof sign", 68.6, 75, 16.0, -40, words="TALL TREE STUDIOS", wide=17.5, color="#f3dfa0", power=1.3, style="roman", room=0.05)
    q = _Parts(5)
    for x, a, b in ((8.75, 8.6, 22.9), (10.1, 7.4, 22.9), (11.5, 11.8, 22.9)):  # poles of light under the white sign
        q.box((x, 66.4, (a + b) / 2), (0.26, 0.26, b - a), "glow #eafaf5 2.4", edge=0.04)
    for i, c in enumerate("NAMIKO"):
        _letters(q, c, (-6.3, 148, 62 - i * 3.1), 2.3, "glow #3f78ff 2.0", "heavy", 3.2, thick=0.2)
    q.box((-6.3, 148.6, 54), (4.0, 0.4, 20), "paint #10141c", edge=0.05)
    q.box((36, 148, 89.5), (5.6, 0.5, 15), "paint #14161c", edge=0.05)
    for i, (w, c) in enumerate((("SILK", "#f2d9d0"), ("WINTER", "#ff7a9a"), ("KINO 9", "#ff4a3a"), ("CORE", "#ff4a3a"), ("O", "#ff6a4a"))):
        _letters(q, w, (36, 147.6, 95 - i * 2.8), 1.5, "glow %s 1.6" % c, "heavy", 4.6, thick=0.1)
    q.hoop((-36.0, 28.0, 20.3), 0.80, 0.085, "glow #ff3a30 7", "y", 48, 8)
    _glow_cloud(q, (7.0, 63.5, 27.0), 27, 15, "#58dcd2", 0.12)
    out.append(_on_its_feet(q.done("Lights of the city")))
    return out
