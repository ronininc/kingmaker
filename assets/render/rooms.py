# What stands in lit modern rooms: round sofas, bookcases with things on them, curtains, fluted walls, palms in tubs and the
# machines of a gym. Each can be put() alone; courts.py fills its houses with them. Runs before courts.py, in the same space.


def _timber(color="#b98f66", shine=0.5):
    """Clean oiled boards. The mark 'place' says where a spot lies on its board, along it and across it, so the grain follows each."""
    m = material(color, roughness=0.45)
    g = _Nodes(m.node_tree)
    s = next(n for n in m.node_tree.nodes if n.type == "BSDF_PRINCIPLED").inputs
    x, y, _ = g.xyz(g.stored("place"))
    wave = g.noise(g.join(x * 0.55, y * 5.0, 1.0), 1.0, 2, 0.5)
    ring = g.math("SINE", y * 150 + wave * 26)
    broad, fine = g.noise(g.join(x * 0.7, y * 24, 0.0), 1.0, 4, 0.6), g.noise(g.join(x * 4.0, y * 260, 3.0), 1.0, 3, 0.6)
    c = g.shade(rgb(color)[:3], g.line(broad, 0.3, 0.7, 0.80, 1.14) * g.line(fine, 0.3, 0.7, 0.86, 1.08) * g.line(ring, -1, 1, 0.92, 1.05))
    g.put(s["Base Color"], g.vector("MULTIPLY", c, g.vector("ADD", g.stored("tint"), (1.0, 1.0, 1.0))))
    g.put(s["Roughness"], g.line(broad, 0.3, 0.7, 0.62 - 0.34 * shine, 0.74 - 0.30 * shine))
    g.put(s["Normal"], g.out(g.node("Bump", {"Height": fine * 0.7 + broad * 0.3, "Strength": 0.12, "Distance": 0.002}), "Normal"))
    m["plain"] = True
    return m


def _puffy(p, at, size, look, turn=None, sharp=3.2, nu=26, nv=12, dent=0.0, tint=None):
    """A soft thing such as a cushion: a box with round sides. sharp: 2 is a ball, 8 nearly a box. dent: how far its middle sank."""
    u, v = np.meshgrid(np.linspace(0, math.tau, nu + 1)[:-1], np.linspace(-math.pi / 2, math.pi / 2, nv + 1))
    c = lambda a: np.sign(np.cos(a)) * np.abs(np.cos(a)) ** (2 / sharp)
    s = lambda a: np.sign(np.sin(a)) * np.abs(np.sin(a)) ** (2 / sharp)
    q = np.stack([c(v) * c(u), c(v) * s(u), s(v)], 2).reshape(-1, 3) * np.array(size, float) / 2
    if dent:
        q[:, 2] -= np.where(q[:, 2] > 0, dent * np.exp(-(q[:, 0] / size[0] * 3.2) ** 2 - (q[:, 1] / size[1] * 3.2) ** 2), 0)
    if turn is not None:
        q = q @ np.array(Euler([math.radians(a) for a in turn]).to_matrix()).T
    i, j = np.meshgrid(np.arange(nv), np.arange(nu), indexing="ij")
    i, j = i.ravel(), j.ravel()
    k = (j + 1) % nu
    return p.add(q + np.array(at, float), np.stack([i * nu + j, i * nu + k, (i + 1) * nu + k, (i + 1) * nu + j], 1), look, True, tint=tint)


def _roll(p, line, wide, high, z, look, end=0.16, sharp=3.0, n=22, tint=None, back=0.0):
    """A long soft roll on a line (x, y), such as the seat or the back of a round sofa: its ends close softly. back: how much
    narrower it is at its top."""
    way = line if isinstance(line, _Way) else _Way(line, 0.06)
    s, q, out = way.piece(step=0.05)
    left = np.minimum(s, way.long - s)
    k = np.sqrt(np.clip(1 - (1 - np.clip(left / end, 0, 1)) ** 2, 0.0004, 1))
    a = np.arange(n) * math.tau / n
    c, d = np.sign(np.cos(a)) * np.abs(np.cos(a)) ** (2 / sharp), np.sign(np.sin(a)) * np.abs(np.sin(a)) ** (2 / sharp)
    x = c[None] * (k[:, None] * wide / 2) * (1 - back * (d[None] + 1) / 2)
    h = z + high / 2 + d[None] * high / 2 * (0.35 + 0.65 * k[:, None])
    v = np.concatenate([q[:, None] + out[:, None] * x[..., None], h[..., None]], 2)
    m, j = len(s), np.arange(n)
    i = (np.arange(m - 1)[:, None] * n + j).ravel()
    r = (np.arange(m - 1)[:, None] * n + np.roll(j, -1)).ravel()
    p.add(v.reshape(-1, 3), np.stack([i, i + n, r + n, r], 1), look, True, tint=tint)
    p.sides([list(range(n)), [k + (m - 1) * n for k in range(n)][::-1]], look, True, p.n - m * n)
    return p


@_part("round sofa", "sofa", "couch", "curved sofa", "settee")
def _round_sofa(p, wide=2.6, color="#cdbb9f", bend=1.0, cushions=2):
    """A low sofa of thick soft rolls. bend: how round it is, 0 for a straight one."""
    p.dry = True
    cloth, luck = "cloth " + color, p.chance
    a = wide / 2
    sag = 0.34 * bend * (wide / 2.6)
    curve = lambda x0, x1, y: [(x, y - sag * (1 - (x / a) ** 2)) for x in np.linspace(x0, x1, 15)][::1]
    p.box((0, -0.30 - sag * 0.6, 0.04), (wide * 0.8, 0.5, 0.05), "black", edge=0.01)
    third = wide / 3
    for k in range(3):  # three seats side by side
        _roll(p, curve(-a + k * third + 0.006, -a + (k + 1) * third - 0.006, -0.42), 0.86, 0.36, 0.07, cloth, 0.10, 4.2, 26, tint=luck.gauss(0, 0.02))
    _roll(p, curve(-a + 0.03, a * 0.72, -0.10), 0.34, 0.40, 0.40, cloth, 0.20, 2.6, 24, back=0.10)
    _puffy(p, (a * 0.86, -0.18 - 0.1 * bend, 0.56), (0.40, 0.38, 0.38), cloth, None, 2.2, 24, 14)
    for k in range(cushions):
        x = (-0.5 + 0.34 * k) * a
        _puffy(p, (x, -0.36 - sag * (1 - (x / a) ** 2), 0.60), (0.46, 0.16, 0.40), "cloth " + luck.choice(["#e2d6c2", "#b08a63", "#8d8272"]), (-20, luck.uniform(-9, 9), luck.uniform(-12, 12)), 3.0, 24, 12, 0.0)


@_part("armchair", "round armchair", "easy chair", "lounge chair")
def _easy_chair(p, color="#b9a78c"):
    """One round soft chair that turns on a plate."""
    p.dry = True
    cloth = "cloth " + color
    p.round([(0.30, 0), (0.30, 0.015), (0.05, 0.03), (0.04, 0.12), (0, 0.12)], (0, 0, 0), "dark", None, 28)
    _puffy(p, (0, -0.02, 0.29), (0.78, 0.74, 0.34), cloth, None, 3.4, 28, 12, 0.03)
    _roll(p, [(0.36 * math.cos(t), 0.04 + 0.34 * math.sin(t)) for t in np.linspace(math.radians(-18), math.radians(198), 22)], 0.20, 0.46, 0.30, cloth, 0.14, 2.7)


_SHELF_TONES = ["#d9cdb8", "#e6ddcc", "#c4b59c", "#b3a48c", "#efe9dd", "#9a8a72", "#cfc6b6", "#7d6c58", "#a9a69c"]


def _on_shelf(p, x0, x1, y, z, high, deep, luck, dark=False):
    """What one niche of a bookcase holds: a few pale books, a lying pile, a vase, a ring of stone, a bowl, or nothing."""
    w, what = x1 - x0, luck.random()
    tone = lambda: luck.choice(_SHELF_TONES)
    if what < 0.20:
        return
    if what < 0.66:  # books that stand
        q = x0 + luck.choice([0.004, w * 0.3])
        while q < x1 - 0.02 and luck.random() < 0.93:
            t, h = luck.uniform(0.012, 0.034), min(high * 0.93, luck.uniform(0.18, 0.31))
            if q + t > x1:
                break
            lean = luck.choice([0, 0, 0, 0, luck.uniform(5, 13)]) if q + t + 0.05 < x1 else 0
            p.box((q + t / 2 + h / 2 * math.sin(math.radians(lean)), y + 0.09, z + h / 2 * math.cos(math.radians(lean)) + 0.001), (t - 0.002, 0.16, h), "paper " + tone(), (0, lean, 0), 0.002)
            q += t + (0.045 if lean else 0)
    elif what < 0.76:  # books that lie, with a small thing on them
        h, l = 0.0, min(w * 0.86, 0.24)
        for _ in range(luck.randint(2, 4)):
            t = luck.uniform(0.016, 0.034)
            p.box(((x0 + x1) / 2, y + 0.09, z + h + t / 2), (l, 0.16, t - 0.001), "paper " + tone(), (0, 0, luck.uniform(-6, 6)), 0.002)
            h, l = h + t, l * luck.uniform(0.85, 1.0)
        if luck.random() < 0.5:
            _puffy(p, ((x0 + x1) / 2, y + 0.09, z + h + 0.03), (0.065, 0.065, 0.06), "stone " + tone(), None, 2, 14, 8)
    elif what < 0.88:  # a vase
        r, h = min(w * 0.34, luck.uniform(0.035, 0.065)), min(high * 0.8, luck.uniform(0.12, 0.27))
        neck = luck.uniform(0.25, 0.55)
        line = [(r * 0.55, 0), (r * 0.9, h * 0.18), (r, h * 0.42), (r * 0.75, h * 0.70), (r * neck, h * 0.86), (r * neck * 1.15, h), (r * neck * 0.9, h), (r * neck * 0.8, h * 0.88)]
        p.round(line, ((x0 + x1) / 2, y + 0.10, z), "clay " + tone(), None, 22)
        if luck.random() < 0.35:  # with dry stalks in it
            for _ in range(7):
                a, b = luck.uniform(0, 6.28), luck.uniform(0.02, 0.07)
                p.rod(((x0 + x1) / 2, y + 0.10, z + h * 0.8), ((x0 + x1) / 2 + b * math.cos(a), y + 0.10 + b * math.sin(a), z + min(high * 0.97, h * 1.6)), 0.0014, "wood #a58a60", 4)
    elif what < 0.95:  # a ring of stone
        r = min(w * 0.36, high * 0.34, 0.095)
        t = np.linspace(0, math.tau, 25)[:-1] if luck.random() < 0.5 else np.linspace(-0.2, math.pi + 0.2, 16)
        p.tube([((x0 + x1) / 2 + r * math.cos(a), y + 0.09, z + r * 0.86 + 0.022 + r * math.sin(a) * 0.9) for a in t], 0.022, "stone " + luck.choice(["#e9e3d6", "#c9beab"]), 10, len(t) == 24)
        p.box(((x0 + x1) / 2, y + 0.09, z + 0.008), (min(w * 0.7, 0.13), 0.09, 0.016), "stone #8f8676", edge=0.002)
    else:  # a small round lamp
        r = min(w * 0.32, 0.05)
        p.round([(r * 0.8, 0), (r * 0.8, 0.02), (r * 0.2, 0.025), (r * 0.2, 0.05), (0, 0.05)], ((x0 + x1) / 2, y + 0.10, z), "copper", None, 16)
        _puffy(p, ((x0 + x1) / 2, y + 0.10, z + 0.05 + r), (2 * r, 2 * r, 2 * r), "glow #ffe0b4 3.0", None, 2, 18, 10)


@_part("bookcase", "bookshelf", "book shelf", "shelves with books", "library wall")
def _bookcase(p, wide=1.9, high=3.2, rows=7, cols=10, color="#5a4434", back="#4a382c", deep=0.30, full=1.0):
    """Tall shelves of thin boards from wall to wall, with pale books, vases and small things in their niches."""
    p.dry = True
    look, luck = "wood " + color, p.chance
    p.box((0, -0.008, high / 2), (wide, 0.016, high), "wood " + back, edge=0.002)
    step, cell = high / rows, wide / cols
    for k in range(rows + 1):
        p.box((0, -deep / 2, min(high - 0.007, k * step + 0.007)), (wide, deep, 0.014), look, edge=0.002)
    for k in range(cols + 1):
        p.box((-wide / 2 + k * cell, -deep / 2 + 0.004, high / 2), (0.011, deep - 0.008, high), look, edge=0.002)
    for i in range(rows):
        for k in range(cols):
            if luck.random() < full:
                x = -wide / 2 + k * cell
                _on_shelf(p, x + 0.008, x + cell - 0.008, -deep + 0.03, i * step + 0.015, step - 0.02, deep, luck)


def _flutes(p, way, z0, z1, wide=0.20, deep=0.06, look="smooth #d8c5a6", a=None, b=None, hollow=True, tops=True, shade=0.0, lit=0.0):
    """A wall in tall flutes that follow a line: hollow ones with sharp ridges, or round ribs. shade: how dark their valleys are, 0 to 1.
    lit: 0 to 1, each flute as under a small lamp of its own: brightest along one ridge, with a curved edge of shadow at its head."""
    way = way if isinstance(way, _Way) else _Way(way)
    a, b = 0.0 if a is None else a, way.long if b is None else b
    n = max(1, round((b - a) / wide))
    f = np.linspace(0, n, n * 9 + 1)
    s = a + (b - a) * f / n
    bow = np.abs(np.sin(f * math.pi))
    out = deep * (1 - bow if hollow else bow)
    q = np.stack([np.interp(s, way.s, way.q[:, k]) + np.interp(s, way.s, way.n[:, k]) * out for k in (0, 1)], 1)
    m = len(s)
    rows = np.linspace(z1, z0, 19) if lit else np.array([z0, z1])
    if lit:
        u, d = np.meshgrid(np.linspace(0, 1, 10), np.linspace(0, 1, 19))
        head = np.clip((d - 0.05 - 0.40 * u ** 1.15) / (0.05 + 0.12 * u), 0, 1)
        glow = lit * (0.03 + (1.25 - 0.20 * d) * 2.0 ** (-4.2 * u) * head * head * (3 - 2 * head) - 1).ravel()
        c = (np.arange(18)[:, None] * 10 + np.arange(9)).ravel()
    for lo in range(0, m - 1, 9):  # every flute alone, so that its ridge stays sharp
        r = q[lo:lo + 10]
        if lit:
            p.add(np.concatenate([np.column_stack([r, np.full(10, z)]) for z in rows]), np.stack([c, c + 10, c + 11, c + 1], 1), look, True, tint=glow)
            continue
        v = np.concatenate([np.column_stack([r, np.full(10, z)]) for z in (z0, z1)])
        k = np.arange(9)
        dark = -shade * (0.8 * (bow if hollow else 1 - bow)[lo:lo + 10] + 0.2 * np.linspace(0, 1, 10)) if shade else None
        p.add(v, np.stack([k, k + 1, k + 11, k + 10], 1), look, True, tint=None if dark is None else np.tile(dark, 2))
    if tops:
        inner = np.stack([np.interp(s, way.s, way.q[:, k]) - np.interp(s, way.s, way.n[:, k]) * 0.05 for k in (0, 1)], 1)
        k = np.arange(m - 1)
        p.add(np.concatenate([np.column_stack([q, np.full(m, z1)]), np.column_stack([inner, np.full(m, z1)])]), np.stack([k, k + 1, k + 1 + m, k + m], 1), look)
    return p


@_part("fluted wall", "reed wall", "ribbed wall", "scalloped wall")
def _fluted_wall(p, wide=2.4, high=3.0, flute=0.20, color="#d8c5a6", light=60):
    """A wall in tall hollow flutes, lit from above along its face."""
    p.dry = True
    _flutes(p, [(-wide / 2, 0), (wide / 2, 0)], 0, high, flute, flute * 0.32, "smooth " + color)
    p.box((0, 0.04, high / 2), (wide, 0.06, high), "smooth " + color)
    if light:
        p.box((0, -0.16, high + 0.02), (wide, 0.05, 0.03), "glow #ffdcae 5", edge=0.004).lamp((0, -0.16, high - 0.01), light, "#ffd0a0", wide * 0.96, 0.05, (0, -0.04, 0))


def _curtain_on(p, way, z0, z1, luck, a=None, b=None, look="sheer #cfc7bd 0.55", fold=0.13, deep=0.055, tint=None):
    """Cloth that hangs in folds along a line. A look such as "sheer #cfc7bd 0.55" lets light through, as thin curtains do."""
    way = way if isinstance(way, _Way) else _Way(way)
    a, b = 0.0 if a is None else a, way.long if b is None else b
    rng = np.random.default_rng(luck.randrange(99999))
    n = max(8, int((b - a) / 0.016))
    s = np.linspace(a, b, n)
    phase = np.cumsum(rng.uniform(0.72, 1.35, n // 8 + 2))
    t = np.interp(np.linspace(0, len(phase) - 1, n), np.arange(len(phase)), phase) / phase[-1] * (b - a) / fold * math.tau
    big = 0.75 + 0.25 * np.sin(t * 0.13 + rng.uniform(0, 6))
    rows = 9
    v = []
    for k in range(rows):
        f = k / (rows - 1)
        out = deep * big * (0.55 + 0.45 * (1 - f)) * np.sin(t + 0.25 * math.sin(k * 1.3) * (1 - f)) + 0.010 * np.sin(t * 2.3 + k * 0.5)
        sway = 0.012 * np.cos(t * 0.5 + k * 0.4) * (1 - f)
        x = [np.interp(s + sway, way.s, way.q[:, j]) + np.interp(s, way.s, way.n[:, j]) * out for j in (0, 1)]
        v.append(np.column_stack([*x, np.full(n, z0 + (z1 - z0) * f)]))
    i = (np.arange(rows - 1)[:, None] * n + np.arange(n - 1)).ravel()
    shade_ = np.tile(0.10 * np.sin(t), rows)
    p.add(np.concatenate(v), np.stack([i, i + 1, i + n + 1, i + n], 1), look, True, tint=shade_ if tint is None else shade_ + tint)
    return p


@_part("curtain", "sheer curtain", "drapes", "long curtain")
def _long_curtain(p, wide=2.2, high=2.8, color="#cfc7bd", sheer=0.55):
    """A curtain from the ceiling to the floor, in folds. sheer: how much light comes through it."""
    p.dry = True
    _curtain_on(p, [(-wide / 2, -0.09), (wide / 2, -0.09)], 0.015, high - 0.03, p.chance, look="sheer %s %.2f" % (color, sheer))
    p.box((0, -0.09, high - 0.015), (wide + 0.06, 0.05, 0.03), "dark", edge=0.004)


# Plants ---------------------------------------------------------------------------------------------------------------------
def _fronds(p, at, luck, count=13, long=1.1, rise=62, look="leaf #35562c 0.30", pairs=20, leaf=0.30, droop=0.55, stem=0.35):
    """Feather leaves of an indoor palm: each a rib that leans out and hangs, with slim leaflets on both sides."""
    rng = np.random.default_rng(luck.randrange(99999))
    form, faces, ft = _leaf_form(1.0, 0.105, 0.30)
    verts, tints, m = [], [], 0
    for k in range(count):
        a, up, l = k * 2.4 + rng.normal(0, 0.2), math.radians(rise - 40 * (k / count) + rng.normal(0, 7)), long * rng.uniform(0.72, 1.12)
        t = np.linspace(0, 1, 16)
        d = np.array([math.cos(a), math.sin(a)])
        r = l * (np.cos(up) * t + 0.10 * t * t)
        z = l * (np.sin(up) * t - droop * t ** 2.4)
        rib = np.column_stack([at[0] + d[0] * r, at[1] + d[1] * r, at[2] + z])
        p.tube(rib, [0.0075 * (1 - 0.8 * q) + 0.001 for q in t], "leaf #6c7a3c 0.1", 5)
        way = np.gradient(rib, axis=0)
        way /= np.linalg.norm(way, axis=1, keepdims=True)
        side = np.array([-d[1], d[0], 0.0])
        tone = rng.normal(0, 0.12)
        for j in range(pairs):
            f = stem + (1 - stem) * (j + 0.5) / pairs
            c = np.array([np.interp(f, t, rib[:, q]) for q in range(3)])
            w = np.array([np.interp(f, t, way[:, q]) for q in range(3)])
            size = leaf * l * (0.35 + 0.75 * math.sin(math.pi * min(1, 0.18 + (f - stem) / (1 - stem) * 0.80)))
            for e in (-1, 1):
                x = side * e * 0.80 + w * (0.62 + 0.5 * (f - stem)) + np.array([0, 0, 0.12 + rng.normal(0, 0.06)])
                x /= np.linalg.norm(x)
                y = np.cross(np.cross(x, w), x)
                y /= max(np.linalg.norm(y), 1e-6)
                verts.append(c + (form[:, :1] * x + form[:, 1:2] * y * 1.0 + form[:, 2:] * np.cross(x, y) * (1 if np.cross(x, y)[2] > 0 else -1)) * size * rng.uniform(0.85, 1.12))
                tints.append((1 + ft) * (1 + tone + rng.normal(0, 0.08)) - 1)
                m += 1
    v = np.concatenate(verts)
    p.add(v, (np.arange(m)[:, None, None] * len(form) + faces[None]).reshape(-1, 4), look, True, tint=np.concatenate(tints))
    return p


@_part("tub palm", "indoor palm", "palm in a pot", "palm in a tub", "kentia")
def _tub_palm(p, high=2.0, pot="#8a8e90", leaves=15, upright=0.0):
    """A feather palm in a round stone tub. upright: 0 for leaves that spread wide, 1 for slim ones that stand up."""
    p.dry = True
    luck, r = p.chance, 0.21
    p.round([(r * 0.62, 0), (r * 0.80, 0.03), (r * 1.02, 0.20), (r * 1.04, 0.32), (r * 0.93, 0.46), (r * 0.86, 0.47), (r * 0.88, 0.42), (0, 0.42)], (0, 0, 0), "concrete " + pot, None, 40)
    p.round([(r * 0.87, 0), (r * 0.6, 0.02), (0, 0.03)], (0, 0, 0.405), "concrete #2b1e16", None, 20)
    for k in range(4):
        a = k * 1.7 + luck.random()
        q = (0.05 * math.cos(a), 0.05 * math.sin(a), 0.42)
        top = (q[0] * 1.8, q[1] * 1.8, 0.42 + (high - 0.42) * luck.uniform(0.18, 0.32))
        p.tube([q, top], [0.016, 0.010], "wood #6a6a3c", 7)
        _fronds(p, top, luck, max(3, leaves // 4 + (k < leaves % 4)), (high - 0.42) * luck.uniform(0.75, 0.95), 74 + 14 * upright, droop=0.55 - 0.25 * upright, stem=0.30)


@_part("concrete column", "round column", "big column", "concrete pillar")
def _concrete_column(p, radius=0.55, high=3.5, color="#8f9294", stains=1.0):
    """A thick round column as it came out of its form: a joint around it, small holes, darker where hands and mops reach.
    stains: how blotchy it is."""
    p.dry = True
    n, m, seed = 72, 46, p.chance.randrange(99)
    a, z = (k.ravel() for k in np.meshgrid(np.linspace(0, math.tau, n + 1), np.linspace(0, high, m + 1)))
    q = np.stack([np.cos(a) * radius, np.sin(a) * radius, z], 1)
    mark = 0.10 * _wild(q * (2.2, 2.2, 0.7), 1.0, 4, seed) + 0.13 * _wild(q * (1.3, 1.3, 1.6), 1.0, 3, seed + 2) - 0.16 * np.clip(_wild(q * 3.1, 1.0, 3, seed + 3) - 0.45, 0, 1) + 0.09 * _wild(q * (9, 9, 0.6), 1.0, 2, seed + 1)
    mark = mark - 0.13 * np.clip((0.35 - z) / 0.35, 0, 1) - 0.20 * np.exp(-((z - high * 0.62) / 0.012) ** 2)
    i = (np.arange(m)[:, None] * (n + 1) + np.arange(n)).ravel()
    p.add(q, np.stack([i, i + 1, i + n + 2, i + n + 1], 1), "concrete " + color, True, tint=mark + (stains - 1) * (0.62 * _wild(q * (3.6, 3.6, 2.8), 1.0, 5, seed + 7) - 0.05))
    for k in range(10):
        t, h = k * 1.26 + 0.4, high * (0.25 if k % 2 else 0.75)
        p.round([(0.013, 0), (0.013, 0.003), (0, 0.003)], (math.cos(t) * (radius + 0.001), math.sin(t) * (radius + 0.001), h), "black", (90, 0, math.degrees(t) + 90), 10)


def _slats(p, way, z0, z1, look="wood #c79a6c", a=None, b=None, step=0.075, wide=0.040, deep=0.05, glow="glow #ffd9ac 7", lamp=0):
    """Upright timber slats along a line, with a strip of light over them."""
    way = way if isinstance(way, _Way) else _Way(way)
    a, b = 0.0 if a is None else a, way.long if b is None else b
    way.run(p, [(-0.03, z0), (-0.02, z0), (-0.02, z1), (-0.03, z1)], "wood #4a3422", a, b)
    for k in range(int((b - a) / step) + 1):
        way.box(p, a + k * step, (deep / 2 - 0.02, (z0 + z1) / 2), (wide, deep, z1 - z0), look, 0.003)
    if glow:
        way.run(p, [(-0.02, z1 + 0.01), (0.045, z1 + 0.01), (0.045, z1 + 0.035), (-0.02, z1 + 0.035)], glow, a, b)
    return p


# The gym --------------------------------------------------------------------------------------------------------------------
@_part("treadmill", "running machine")
def _treadmill(p, long=1.72, color="#1a1b1d"):
    """A running machine: a belt between two steps, a hood over its motor, and a bent frame with a small screen."""
    p.dry = True
    body, w = "plastic " + color, 0.80
    for s in (-1, 1):  # the steps beside the belt
        p.box((s * 0.335, 0.05, 0.115), (0.115, long - 0.24, 0.085), body, edge=0.02).box((s * 0.335, 0.06, 0.160), (0.085, long - 0.42, 0.006), "rubber #26282a", edge=0.002)
        for k in range(18):
            p.box((s * 0.335, -long / 2 + 0.36 + k * (long - 0.55) / 17, 0.1645), (0.078, 0.012, 0.004), "rubber #0f1011", edge=0.001)
        p.box((s * 0.335, long / 2 - 0.09, 0.115), (0.135, 0.12, 0.115), "plastic #101113", edge=0.025)
        p.round([(0.035, 0), (0.038, 0.012), (0.026, 0.05), (0, 0.05)], (s * 0.33, long / 2 - 0.16, 0), "rubber", None, 14).round([(0.035, 0), (0.038, 0.012), (0.026, 0.05), (0, 0.05)], (s * 0.33, -long / 2 + 0.24, 0), "rubber", None, 14)
        p.box((s * 0.392, 0.02, 0.10), (0.004, long * 0.5, 0.016), "glow #a83c2a 0.2", edge=0.001)
    r, z = 0.032, 0.132  # the belt goes round two rollers
    ends = (-long / 2 + 0.34, long / 2 - 0.12)
    ring = [(ends[1] + r * math.cos(t), z - r + r * math.sin(t) + r) for t in np.linspace(math.pi / 2, -math.pi / 2, 9)] + [(ends[0], z - r)]
    line = [(ends[0], z + r)] + ring
    v = [(x, y, h) for y, h in line for x in (-0.262, 0.262)]
    p.add(v, [(2 * k, 2 * k + 1, 2 * k + 3, 2 * k + 2) for k in range(len(line) - 1)], "rubber #141516", True)
    p.box((0, 0.02, 0.085), (0.56, long - 0.42, 0.05), "dark", edge=0.006)
    hood = [(-long / 2 + 0.02, 0.05), (-long / 2 + 0.02, 0.13), (-long / 2 + 0.10, 0.215), (-long / 2 + 0.27, 0.225), (-long / 2 + 0.37, 0.175), (-long / 2 + 0.37, 0.05)]
    n = len(hood)
    v = [(x, y, h) for x in (-0.395, 0.395) for y, h in hood]
    p.add(v, [list(range(n))[::-1], [k + n for k in range(n)]] + [[k, (k + 1) % n, (k + 1) % n + n, k + n] for k in range(n)], body)
    p.box((0, -long / 2 + 0.185, 0.2225), (0.30, 0.10, 0.004), "plastic #2b2d30", edge=0.001).text("RUN 3", (0, -long / 2 + 0.185, 0.2255), 0.032, "paint #b9bcc0", 0.001, turn=(-90, 0, 0))
    # the frame: up on both sides, bent over the top, with short handles back towards the runner
    a, top = -long / 2 + 0.20, 1.22
    p.bent([(-0.395, a, 0.10), (-0.375, a + 0.17, top), (0.375, a + 0.17, top), (0.395, a, 0.10)], 0.026, "paint #17181a", 14, 0.13)
    for s in (-1, 1):
        p.bent([(s * 0.378, a + 0.145, 1.03), (s * 0.378, a + 0.52, 1.00), (s * 0.378, a + 0.56, 0.95)], 0.019, "rubber #17181a", 10, 0.05)
        p.box((s * 0.398, a, 0.13), (0.055, 0.12, 0.17), "paint #17181a", edge=0.012)
        p.tube([(s * 0.378, a + 0.28, 1.014), (s * 0.378, a + 0.49, 1.002)], 0.0235, "rubber #26282b", 10)
    p.here((0, a + 0.20, top + 0.02), (-28, 0, 180))
    p.box((0, 0, 0.0), (0.50, 0.045, 0.20), body, edge=0.016).box((0, -0.0245, 0.015), (0.33, 0.004, 0.125), "gloss #0b1116", edge=0.002)
    p.text("5.4", (-0.09, -0.0275, 0.022), 0.05, "glow #7fd6e8 1.6", 0.001).text("12:36", (0.07, -0.0275, 0.028), 0.032, "glow #e8e4d8 1.4", 0.001)
    for k in range(5):
        p.box((-0.12 + k * 0.06, -0.0275, -0.032), (0.036, 0.002, 0.008), "glow #7fd6e8 0.7", edge=0.0005)
    p.back()
    p.box((0.0, a + 0.155, top - 0.055), (0.05, 0.02, 0.03), "plastic #c62f22", edge=0.005).tube(_hang((0.0, a + 0.14, top - 0.07), (0.16, a + 0.14, top - 0.02), 0.09, 10), 0.0025, "plastic #c62f22", 5)


@_part("exercise bike", "spinning bike", "gym bike", "indoor bike")
def _exercise_bike(p, color="#24262a", wheel="#6d6257"):
    """A bike that stands: a heavy wheel in front, a slim frame, seat and handlebars. It looks to -y."""
    p.dry = True
    frame, dark = "paint " + color, "plastic #121315"
    for y, w in ((-0.55, 0.52), (0.50, 0.56)):  # feet
        p.tube([(-w / 2, y, 0.045), (w / 2, y, 0.045)], 0.034, frame, 12)
        for s in (-1, 1):
            p.round([(0.037, 0), (0.037, 0.05), (0, 0.05)], (s * w / 2, y, 0.045), "rubber", (0, s * 90, 0), 12)
    p.bent([(0, -0.55, 0.06), (0, -0.20, 0.16), (0, 0.50, 0.07)], 0.036, frame, 12, 0.2)
    c, r = np.array([0, -0.40, 0.36]), 0.235
    p.round([(r * 0.22, -0.028), (r * 0.80, -0.020), (r * 0.86, -0.030), (r, -0.028), (r, 0.028), (r * 0.86, 0.030), (r * 0.80, 0.020), (r * 0.22, 0.028)], c, "copper " + wheel, (0, 90, 0), 56)
    p.round([(0.05, -0.045), (0.05, 0.045), (0.02, 0.05), (0, 0.05)], c, "steel", (0, 90, 0), 20)
    p.hoop(c, r + 0.018, 0.008, frame, "x", 48, 6)
    for s in (-1, 1):  # the fork
        p.tube([c + (s * 0.050, 0, 0), (s * 0.045, -0.31, 0.70), (0.0 + s * 0.02, -0.28, 0.80)], [0.015, 0.017, 0.02], frame, 10)
    p.tube([(0, -0.29, 0.78), (0, 0.02, 0.36), (0, 0.10, 0.20)], [0.032, 0.036, 0.034], frame, 12)
    p.tube([(0, 0.02, 0.34), (0, 0.24, 0.78)], [0.034, 0.030], frame, 12).tube([(0, 0.24, 0.74), (0, 0.285, 0.94)], 0.018, "steel", 12)
    for k in range(5):
        p.round([(0.0035, 0), (0.0035, 0.019), (0, 0.019)], (0, 0.262 + k * 0.009, 0.80 + k * 0.03), "black", (0, 90, 0), 8)
    _puffy(p, (0, 0.33, 0.965), (0.20, 0.17, 0.065), dark, (5, 0, 0), 2.8, 22, 10)
    _puffy(p, (0, 0.20, 0.968), (0.075, 0.20, 0.05), dark, (3, 0, 0), 2.6, 18, 8)
    p.tube([(0, -0.285, 0.78), (0, -0.33, 1.04)], 0.019, "steel", 12)
    p.bent([(-0.21, -0.30, 1.10), (-0.21, -0.52, 1.08), (-0.06, -0.44, 1.05), (0.06, -0.44, 1.05), (0.21, -0.52, 1.08), (0.21, -0.30, 1.10)], 0.016, "rubber #15161a", 10, 0.06)
    p.tube([(-0.21, -0.36, 1.05), (0.21, -0.36, 1.05)], 0.014, dark, 10)
    p.box((0, -0.44, 1.15), (0.20, 0.03, 0.14), dark, (-26, 0, 0), 0.012).box((0, -0.418, 1.158), (0.15, 0.004, 0.09), "glow #9fc8d4 0.7", (-26, 0, 0), 0.001)
    b = np.array([0, 0.045, 0.32])  # cranks
    p.round([(0.085, -0.012), (0.085, 0.012), (0, 0.012)], b + (0.055, 0, 0), "steel", (0, 90, 0), 28)
    p.box((0.052, -0.18, 0.35), (0.05, 0.42, 0.11), dark, (7, 0, 0), 0.03)
    for s in (-1, 1):
        e = b + (s * 0.10, -s * 0.10, -s * 0.13)
        p.tube([b + (s * 0.085, 0, 0), e], 0.011, "steel", 8).box(e + (s * 0.055, 0, 0), (0.09, 0.075, 0.022), dark, (12, 0, 0), 0.006)
        p.tube([e + (s * 0.03, -0.045, 0.02), e + (s * 0.055, -0.05, 0.065), e + (s * 0.085, -0.045, 0.02)], 0.006, "rubber", 6)


@_part("cross trainer", "elliptical", "elliptical trainer", "stepper")
def _cross_trainer(p, color="#5c564e", wheel="#7a6d5e"):
    """A machine to walk on the spot: a big closed wheel behind, two long arms with steps on them and handles that swing."""
    p.dry = True
    frame, dark = "paint " + color, "plastic #1a1b1d"
    for y, w in ((-0.80, 0.62), (0.86, 0.52)):
        p.tube([(-w / 2, y, 0.05), (w / 2, y, 0.05)], 0.036, frame, 12)
        for s in (-1, 1):
            p.round([(0.039, 0), (0.039, 0.06), (0, 0.06)], (s * w / 2, y, 0.05), "rubber", (0, s * 90, 0), 12)
    p.tube([(0, -0.80, 0.07), (0, 0.86, 0.07)], 0.040, frame, 12)
    c, r = np.array([0, 0.58, 0.40]), 0.33  # the wheel in its case
    p.round([(0.02, -0.095), (r * 0.60, -0.095), (r * 0.94, -0.070), (r, -0.045), (r, 0.045), (r * 0.94, 0.070), (r * 0.60, 0.095), (0.02, 0.095)], c, "paint " + wheel, (0, 90, 0), 56)
    for s in (-1, 1):
        p.hoop(c + (s * 0.080, 0, 0), r * 0.80, 0.008, dark, "x", 48, 6).round([(r * 0.40, 0), (r * 0.36, 0.014), (0, 0.016)], c + (s * 0.094, 0, 0), dark, (0, s * 90, 0), 32)
    line = [(0, -0.72, 0.08), (0, -0.90, 0.40), (0, -0.84, 0.95), (0, -0.70, 1.42)]
    p.tube(_smooth_line(line, 20), 0.036, frame, 14)
    p.box((0, -0.66, 1.50), (0.34, 0.05, 0.24), dark, (-24, 0, 0), 0.016).box((0, -0.632, 1.51), (0.26, 0.005, 0.16), "glow #a7c6cf 0.8", (-24, 0, 0), 0.002)
    p.bent([(-0.20, -0.60, 1.22), (-0.10, -0.74, 1.22), (0.10, -0.74, 1.22), (0.20, -0.60, 1.22)], 0.016, "rubber #17181a", 10, 0.06)
    for s, t in ((-1, 0.0), (1, math.pi)):  # arms, steps and handles; one side is ahead of the other
        e = c + (s * 0.155, 0.17 * math.cos(t + 0.6), 0.17 * math.sin(t + 0.6))
        fore = np.array([s * 0.20, -0.60, 0.36 - 0.05 * s])
        p.tube([e, fore], [0.022, 0.022], frame, 10).tube([c + (s * 0.11, 0, 0), e], 0.018, "steel", 8)
        m = e * 0.45 + fore * 0.55
        p.box(m + (s * 0.055, 0, 0.045), (0.145, 0.40, 0.028), dark, (math.degrees(math.atan2(fore[2] - e[2], -(fore[1] - e[1]))) * -1, 0, 0), 0.010)
        for k in range(6):
            p.box(m + (s * 0.055, -0.15 + k * 0.06, 0.061), (0.12, 0.014, 0.006), "rubber #2b2c2e", None, 0.001)
        lean = 0.10 * s
        p.tube(_smooth_line([fore, (s * 0.215, -0.72 + lean * 0.4, 0.80), (s * 0.235, -0.70 + lean, 1.18), (s * 0.245, -0.56 + lean * 1.5, 1.44), (s * 0.235, -0.50 + lean * 1.7, 1.62)], 22), 0.017, frame, 10)
        p.tube(_smooth_line([(s * 0.245, -0.58 + lean * 1.5, 1.40), (s * 0.245, -0.52 + lean * 1.65, 1.53), (s * 0.235, -0.50 + lean * 1.7, 1.64)], 10), 0.022, "rubber #202124", 10)


def _smooth_line(points, n=20):
    """A round line through a few places."""
    p = np.array(points, float)
    q = np.vstack([2 * p[0] - p[1], p, 2 * p[-1] - p[-2]])
    out = []
    for t in np.linspace(0, len(p) - 1.0001, n):
        i, f = int(t), t - int(t)
        a, b, c, d = q[i:i + 4]
        out.append(0.5 * (2 * b + (c - a) * f + (2 * a - 5 * b + 4 * c - d) * f * f + (3 * b - a - 3 * c + d) * f ** 3))
    return np.array(out)


@_part("gym bench", "weight bench", "training bench")
def _gym_bench(p, color="#7a4a2c"):
    """A padded bench on steel feet."""
    p.dry = True
    _puffy(p, (0, 0, 0.44), (0.30, 1.12, 0.09), "cloth " + color, None, 6.0, 30, 10)
    p.box((0, 0, 0.375), (0.07, 1.0, 0.05), "paint #22252a", edge=0.008)
    for y in (-0.42, 0.42):
        p.tube([(0, y, 0.36), (0, y * 1.08, 0.04)], 0.026, "paint #22252a", 10).tube([(-0.24, y * 1.08, 0.035), (0.24, y * 1.08, 0.035)], 0.026, "paint #22252a", 10)


def _plates(p, at, axis, r, look="rubber #1c1d20", ring="steel"):
    """A weight plate; axis: 1 or -1, which way its face looks along x."""
    p.round([(0.026, -0.014), (r * 0.30, -0.016), (r * 0.36, -0.008), (r * 0.80, -0.008), (r * 0.86, -0.018), (r, -0.015), (r, 0.015), (r * 0.86, 0.018), (r * 0.80, 0.008), (r * 0.36, 0.008), (r * 0.30, 0.016), (0.026, 0.014)], at, look, (0, 90, 0), 40)
    p.round([(0.045, 0), (0.045, 0.003), (0.027, 0.003)], np.array(at) + (axis * 0.016, 0, 0), ring, (0, axis * 90, 0), 24, open=True)


@_part("weight rack", "power rack", "squat rack", "gym rack", "cable machine")
def _weight_rack(p, wide=1.25, high=2.15, color="#2a2c30"):
    """A frame of square steel with a loaded bar, plates on pegs, ropes on rollers and a few balls on top."""
    p.dry = True
    look, d, luck = "paint " + color, 0.62, p.chance
    for s in (-1, 1):
        for y in (-d / 2, d / 2):
            p.box((s * wide / 2, y, high / 2), (0.06, 0.06, high), look, edge=0.006)
            for k in range(14):
                p.round([(0.007, 0), (0.007, 0.002), (0, 0.002)], (s * wide / 2, y - 0.031, 0.45 + k * 0.105), "black", (90, 0, 0), 8)
        p.box((s * wide / 2, 0, 0.04), (0.06, d + 0.5, 0.06), look, edge=0.006).box((s * wide / 2, 0, high - 0.03), (0.06, d, 0.06), look, edge=0.006)
        for z in (0.55, 0.95):  # pegs with plates
            p.rod((s * (wide / 2 + 0.03), d / 2, z), (s * (wide / 2 + 0.22), d / 2, z), 0.022, "steel", 12)
            for k in range(luck.randint(1, 3)):
                _plates(p, (s * (wide / 2 + 0.07 + 0.045 * k), d / 2, z), s, luck.choice([0.17, 0.20, 0.14]), luck.choice(["rubber #1c1d20", "rubber #3a2a24", "iron #44474c"]))
        p.box((s * wide / 2, -d / 2 - 0.06, 1.16), (0.05, 0.10, 0.03), look, edge=0.005)
    for y in (-d / 2, d / 2):
        p.box((0, y, high - 0.03), (wide, 0.06, 0.06), look, edge=0.006)
    p.box((0, d / 2, 0.35), (wide, 0.05, 0.08), look, edge=0.006)
    p.rod((-wide / 2 - 0.42, -d / 2 - 0.075, 1.20), (wide / 2 + 0.42, -d / 2 - 0.075, 1.20), 0.014, "steel", 12)
    for s in (-1, 1):
        for k, r in enumerate((0.225, 0.20, 0.13)[: luck.randint(2, 3)]):
            _plates(p, (s * (wide / 2 + 0.17 + 0.042 * k), -d / 2 - 0.075, 1.20), s, r, luck.choice(["rubber #1c1d20", "rubber #6b2a22"]) if k else "rubber #1c1d20")
    for x in (-0.22, 0.22):  # rollers with ropes and grips
        p.round([(0.045, -0.012), (0.036, 0), (0.045, 0.012)], (x, -d / 2 - 0.05, high - 0.10), "plastic #101113", (0, 90, 0), 20)
        p.tube([(x, -d / 2 - 0.095, high - 0.10), (x, -d / 2 - 0.10, 1.62)], 0.004, "steel", 6).tube([(x - 0.08, -d / 2 - 0.10, 1.60), (x + 0.08, -d / 2 - 0.10, 1.60)], 0.015, "rubber #26282b", 10)
    for k in range(3):
        _puffy(p, (-0.36 + 0.36 * k, 0.0, high + 0.12), (0.24, 0.24, 0.24), "rubber " + luck.choice(["#5b5f63", "#7a7d80", "#3f4246"]), None, 2, 26, 16)


@_part("dumbbell rack", "dumbbells", "hand weights")
def _dumbbells(p, wide=1.5, rows=2):
    """Pairs of hand weights on sloping rails."""
    p.dry = True
    for s in (-1, 1):
        p.plate([(-0.24, 0), (0.22, 0), (0.12, 0.40 * rows + 0.08), (0.05, 0.40 * rows + 0.08)], (s * wide / 2, 0, 0), 0.04, "paint #24262a", (0, 0, 90))
    for r in range(rows):
        y, z = -0.13 + 0.11 * r, 0.32 + 0.40 * r
        for d in (-0.07, 0.07):
            p.box((0, y + d, z + d * 0.35), (wide, 0.045, 0.02), "paint #2b2d31", (18, 0, 0), 0.004)
        n = int(wide / 0.19)
        for k in range(n):
            x, big = -wide / 2 + (k + 0.5) * wide / n, 0.040 + 0.0035 * k + 0.006 * (rows - r)
            p.rod((x, y - 0.06, z + 0.05), (x, y + 0.06, z + 0.09), 0.014, "steel", 10)
            for e in (-1, 1):
                p.round([(big * 0.9, -0.030), (big, -0.024), (big, 0.024), (big * 0.9, 0.030), (0, 0.030)], (x, y + e * 0.085, z + 0.07 + e * 0.027), "rubber #1b1c1f", (72, 0, 0), 12, False)


@_part("gym ball", "medicine ball", "exercise ball")
def _gym_ball(p, wide=0.55, color="#7d8083"):
    """A big ball with grooves around it."""
    p.dry = True
    n = 34
    line = [(wide / 2 * math.cos(t) * (1 - 0.006 * (k % 3 == 0)), wide / 2 * (1 + math.sin(t))) for k, t in enumerate(np.linspace(-1.57, 1.57, n))]
    p.round(line, (0, 0, 0), "rubber " + color, None, 40)
