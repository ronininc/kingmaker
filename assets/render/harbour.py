# A whole city by the water, seen from above, in one call: city(). Towers and old streets, a park, quays, piers, bridges and boats, in
# soft daylight. city(plan=[...]) builds the houses of a list or of map data instead. Runs after city.py, in the same space.


# Water and what floats on it -------------------------------------------------------------------------------------------------
def _harbour_water():
    """Deep water from above: green and blue in broad patches, small waves all over, and a few white tips."""
    m = material("#1d4a55", roughness=0.10)
    g = _Nodes(m.node_tree)
    s = next(n for n in m.node_tree.nodes if n.type == "BSDF_PRINCIPLED").inputs
    at = g.out(g.node("NewGeometry"), "Position")
    x, y, _ = g.xyz(at)
    broad, calm = g.noise(at, 0.0035, 4, 0.6), g.noise(at, 0.016, 3)
    small = g.noise(g.join(x * 0.16 + y * 0.05, y * 0.34, 1.0), 1.0, 5, 0.66)
    c = g.blend((0.004, 0.030, 0.033, 1), (0.009, 0.039, 0.037, 1), g.step(broad, 0.36, 0.64))
    c = g.shade(c, g.line(calm, 0.3, 0.7, 0.84, 1.14) * g.line(small, 0.3, 0.7, 0.86, 1.14))
    tips = g.step(g.noise(g.join(x * 0.17, y * 0.62, 4.0), 1.0, 4, 0.7), 0.715, 0.78) * g.step(calm, 0.50, 0.60)
    g.put(s["Base Color"], g.blend(c, (0.17, 0.23, 0.24, 1), tips * 0.7))
    g.put(s["Normal"], g.out(g.node("Bump", {"Height": small * 0.75 + g.noise(at, 0.9, 3, 0.6) * 0.25, "Strength": 0.42, "Distance": 0.55}), "Normal"))
    s["IOR"].default_value = 1.33
    m["plain"], m.name = True, "city water"
    return m


def _foam():
    """White water behind a boat: thick where the mark 'foam' is 1, torn where it is less."""
    m = material("#dfe8e8", roughness=0.9)
    t = m.node_tree
    g = _Nodes(t)
    at = g.out(g.node("NewGeometry"), "Position")
    much = g.out(g.node("Attribute", attribute_type="GEOMETRY", attribute_name="foam"), "Fac")
    torn = g.noise(at, 0.55, 5, 0.72)
    mix = g.node("MixShader", {"Fac": g.step(torn * 0.75 + much * 0.62, 0.62, 0.86) * g.step(much, 0.0, 0.25) * 0.80})
    t.links.new(g.node("BsdfTransparent").outputs[0], mix.inputs[1])
    t.links.new(next(n for n in t.nodes if n.type == "BSDF_PRINCIPLED").outputs[0], mix.inputs[2])
    t.links.new(mix.outputs[0], next(n for n in t.nodes if n.type == "OUTPUT_MATERIAL").inputs["Surface"])
    m["plain"], m.name = True, "city foam"
    return m


def _boat_hull(p, long, wide, high, color, deck="#b9a88c", blunt=0.62, sheer=0.28, stripe=None):
    """A hull that lies in the water with its bow towards -y, and its deck. blunt: how soon it is as wide as it gets."""
    t = np.concatenate([[0.0, 0.02, 0.05], np.linspace(0.10, 1.0, 13)])
    half = wide / 2 * np.minimum(1, (t / 0.42) ** blunt) * (1 - 0.14 * np.maximum(0, (t - 0.6) / 0.4) ** 2)
    top, y, n = high * (1 + sheer * (1 - t) ** 2), (t - 0.5) * long, len(t)
    rows = [(half * 0.80, y + (1 - t) * long * 0.03, 0 * t - 0.25), (half * 0.93, y + (1 - t) * long * 0.012, top * 0.45), (half, y, top)]
    for s in (-1, 1):
        v = np.concatenate([np.stack([s * h, q, z], 1) for h, q, z in rows])
        i = np.arange(n - 1)
        f = np.concatenate([np.stack([i + k * n, i + 1 + k * n, i + 1 + (k + 1) * n, i + (k + 1) * n], 1) for k in range(2)])
        p.add(v, f if s > 0 else f[:, ::-1], color, True)
        if stripe:
            p.add(np.concatenate([np.stack([s * (half * 0.985 + 0.012), y, top * 0.80], 1), np.stack([s * (half * 1.0 + 0.012), y, top * 0.94], 1)]), np.stack([i, i + 1, i + 1 + n, i + n], 1), stripe, True)
    inner = half * 0.93
    p.add(np.concatenate([np.stack([-inner, y, top - 0.12], 1), np.stack([inner, y, top - 0.12], 1)]), np.stack([np.arange(n - 1), np.arange(n - 1) + n, np.arange(1, n) + n, np.arange(1, n)], 1), deck)
    p.add(np.array([(-half[-1] * 0.8, y[-1], -0.25), (half[-1] * 0.8, y[-1], -0.25), (half[-1], y[-1], top[-1]), (-half[-1], y[-1], top[-1])]), [(1, 0, 3, 2)], color)
    return p


def _cabin_on(p, y0, y1, wide, z, high, color="#eceeed", front=0.5, glass="#1d262d", roof=None, back=0.0):
    """A deck house with a dark band of windows; front and back: how far its walls lean in towards the top."""
    b = [(-wide / 2, y0), (wide / 2, y0), (wide / 2, y1), (-wide / 2, y1)]
    t = [(-wide * 0.46, y0 + front), (wide * 0.46, y0 + front), (wide * 0.46, y1 - back), (-wide * 0.46, y1 - back)]
    at = lambda k: [(b[i][0] + (t[i][0] - b[i][0]) * k, b[i][1] + (t[i][1] - b[i][1]) * k, z + high * k) for i in range(4)]
    v = np.array(at(0) + at(1))
    f = [(0, 1, 5, 4), (1, 2, 6, 5), (2, 3, 7, 6), (3, 0, 4, 7)]
    p.add(v, [*f, (4, 5, 6, 7)], color)
    w = np.array(at(0.42) + at(0.82))
    c = w.mean(0)
    w[:, :2] = c[:2] + (w[:, :2] - c[:2]) * (1 + 0.05 / wide)
    p.add(w, f, glass)
    return p.box((0, (y0 + front + y1 - back) / 2, z + high + 0.05), (wide * 0.98, y1 - back - y0 - front + 0.3, 0.10), roof or color)


@_sown_as("yacht", "big yacht", "launch", "sailing boat", "sailing boat 2", "ferry", "big ferry", "work boat", "dinghy")
def _small_boat(i, name):
    """Boats for a harbour. Their bows look towards -y and their water line lies at z = 0."""
    p = _Dyed(60 + i)
    white, dark = "#eef0ef", "#1f2a33"
    if name in ("yacht", "big yacht"):
        k = 1.0 if name == "yacht" else 1.9
        _boat_hull(p, 15 * k, 4.4 * k ** 0.8, 1.55 * k ** 0.7, white, "#c2ab88", stripe=dark)
        z, w = 1.5 * k ** 0.7, 3.4 * k ** 0.8
        _cabin_on(p, -2.6 * k, 4.6 * k, w, z, 1.9, white, 1.5 * k)
        _cabin_on(p, -0.6 * k, 3.6 * k, w * 0.82, z + 2.0, 1.7, white, 1.2 * k)
        if name == "big yacht":
            _cabin_on(p, 1.0 * k, 3.0 * k, w * 0.6, z + 3.8, 1.5, white, 1.0)
        p.box((0, 5.9 * k, z + 0.35), (w * 0.8, 1.6 * k, 0.5), "#d8d4c9").box((0, 2.6 * k, z + (5.8 if k > 1 else 4.1)), (w * 0.7, 0.5, 0.25), white).rod((0, 2.6 * k, z + 3.6), (0, 3.0 * k, z + (7.6 if k > 1 else 5.6)), 0.05, "#cfd3d4", 5)
        p.box((0, 2.6 * k, z + (7.2 if k > 1 else 5.2)), (0.9, 0.25, 0.25), white)
    elif name == "launch":
        _boat_hull(p, 8.2, 2.7, 1.0, white, "#d9d4c8", stripe="#29435f")
        _cabin_on(p, -1.9, 1.0, 2.0, 0.95, 1.15, white, 0.8)
        p.box((0, 2.4, 1.1), (1.7, 0.6, 0.5), "#8f3a34").box((0, 3.95, 1.0), (0.6, 0.5, 0.9), "#2b2f33")
    elif name.startswith("sailing"):
        two = name.endswith("2")
        l = 13.0 if not two else 10.0
        _boat_hull(p, l, l * 0.29, 1.15, white if not two else "#24405c", "#c9b48f", 0.72, stripe="#7a2a28" if not two else white)
        _cabin_on(p, -l * 0.12, l * 0.18, l * 0.16, 1.05, 0.55, white, 0.9, back=0.2)
        h = l * 1.25
        p.rod((0, -l * 0.08, 1.0), (0, -l * 0.08, h), 0.09, "#d9dcdc", 6).rod((0, -l * 0.08, 2.4), (0, l * 0.30, 2.3), 0.07, "#cfd2d2", 6).tube([(0, -l * 0.06, 2.62), (0, l * 0.12, 2.66), (0, l * 0.29, 2.52)], [0.16, 0.20, 0.11], "#2b4f7a" if not two else "#d9d5c9", 7)
        for z in (0.42, 0.70):
            p.rod((-l * 0.075, -l * 0.08, h * z), (l * 0.075, -l * 0.08, h * z), 0.035, "#cfd2d2", 4)
        for a, b in (((0, -l * 0.49, 1.4), (0, -l * 0.08, h)), ((0, l * 0.48, 1.2), (0, -l * 0.08, h)), ((l * 0.13, -l * 0.05, 1.2), (0, -l * 0.08, h * 0.97)), ((-l * 0.13, -l * 0.05, 1.2), (0, -l * 0.08, h * 0.97))):
            p.rod(a, b, 0.022, "#aeb2b3", 3)
        p.box((0, l * 0.33, 1.15), (l * 0.12, l * 0.2, 0.25), "#a78a63")
    elif name in ("ferry", "big ferry"):
        k = 1.0 if name == "ferry" else 1.55
        l, w = 30 * k, 8.6 * k ** 0.7
        _boat_hull(p, l, w, 2.1, "#e9ebea" if k == 1 else "#27435c", "#8d9296", 0.42, 0.18, "#27435c" if k == 1 else white)
        z = 2.0
        for d in range(2 if k == 1 else 3):
            y0, y1, wide = -l * (0.34 - 0.07 * d), l * (0.44 - 0.02 * d), w * (0.90 - 0.05 * d)
            _cabin_on(p, y0, y1, wide, z, 2.5, white, 0.8, roof="#d4d7d6")
            for s in (-1, 1):
                for q in range(int((y1 - y0) / 1.6)):
                    p.box((s * wide * 0.485, y0 + 1.6 + q * 1.6, z + 1.55), (0.10, 0.22, 1.1), white)
            z += 2.6
        for s in (-1, 1):
            p.box((s * w * 0.38, l * 0.08, z + 0.5), (0.05, l * 0.55, 0.9), "#c3c7c7")
        _cabin_on(p, -l * 0.18, -l * 0.06, w * 0.42, z, 2.3, white, 0.6)
        for q in range(7):
            p.box((0, l * (0.02 + 0.05 * q), z + 0.35), (w * 0.6, 0.45, 0.45), "#3f6a8a")
        p.box((0, l * 0.34, z + 1.2), (1.5, 2.2, 2.4), "#27435c").rod((0, -l * 0.10, z + 2.3), (0, -l * 0.10, z + 6.0), 0.07, "#cfd2d2", 5)
    elif name == "work boat":
        _boat_hull(p, 17, 5.6, 1.9, "#23282c", "#6a5f52", 0.5, 0.5, "#8d2f26")
        _cabin_on(p, -4.4, 1.2, 3.6, 1.9, 2.4, "#d8d3c4", 0.3, roof="#8d2f26")
        _cabin_on(p, -3.6, -0.6, 2.8, 4.4, 1.9, "#d8d3c4", 0.3, roof="#8d2f26")
        p.round([(0.6, 0), (0.55, 2.2), (0.45, 2.2), (0.45, 1.6)], (0, 0.5, 4.3), "#1c1f22", None, 10, False).box((0, 4.8, 2.1), (3.2, 3.6, 0.7), "#4b4f52")
        p.rod((0, 2.0, 1.9), (0, 6.2, 5.6), 0.12, "#c98f2a", 6)
    else:
        _boat_hull(p, 4.6, 1.8, 0.6, "#dfe1e0", "#8c8f91")
        p.box((0, 0.6, 0.62), (1.5, 0.35, 0.08), "#a78a63").box((0, 2.2, 0.7), (0.35, 0.35, 0.6), "#25292c")
    return p


def _wake(p, at, turn, long=90.0, wide=16.0, seed=1):
    """The foam behind a boat: two arms that open and the churned water between them."""
    a, rng = math.radians(turn), np.random.default_rng(seed)
    f, s = np.array([math.sin(a), -math.cos(a)]), np.array([math.cos(a), math.sin(a)])  # the way it goes, and to its side
    t = np.linspace(0, 1, 30)
    for k in (-1, 0, 1):
        mid = np.array(at)[None] - f[None] * (t * long)[:, None] + s[None] * (k * (0.6 + wide / 2 * t ** 0.85))[:, None]
        half = (0.7 + 2.4 * t) if k else (1.0 + 1.5 * t)
        v = np.concatenate([mid - s[None] * half[:, None], mid + s[None] * half[:, None]])
        i = np.arange(29)
        much = 0.95 * (1 - t) ** 0.9 * (1.0 if k else 0.95)
        p.add(np.column_stack([v, np.full(60, -2.14 + 0.01 * k)]), np.stack([i, i + 30, i + 31, i + 1], 1), "city foam", True, foam=np.concatenate([much * 0.7, much]) if k > 0 else np.concatenate([much, much * 0.7]))
    return p


# Ways, quays and piers ------------------------------------------------------------------------------------------------------------
def _beside_line(points, d):
    """A line moved d metres to its left."""
    q = np.array([p[:2] for p in points], float)
    e = np.diff(q, axis=0)
    n = np.stack([-e[:, 1], e[:, 0]], 1) / np.hypot(*e.T)[:, None]
    m = np.concatenate([n[:1], n[1:] + n[:-1], n[-1:]])
    m[1:-1] /= np.maximum(1 + (n[1:] * n[:-1]).sum(1), 0.3)[:, None]
    return q + m * d


def _smoothed(points, times=2):
    """A line with its corners cut, again and again, until it bends softly."""
    q = np.array([p[:2] for p in points], float)
    for _ in range(times):
        q = np.concatenate([q[:1], np.stack([q[:-1] * 0.75 + q[1:] * 0.25, q[:-1] * 0.25 + q[1:] * 0.75], 1).reshape(-1, 2), q[-1:]])
    return q


def _walked(points, step, start=0.0):
    """Places every `step` metres along a line, each (x, y, which way in degrees)."""
    q = np.array([p[:2] for p in points], float)
    e = np.diff(q, axis=0)
    l = np.hypot(*e.T)
    s = np.concatenate([[0], np.cumsum(l)])
    at = np.arange(start, s[-1], step)
    k = np.clip(np.searchsorted(s, at, "right") - 1, 0, len(l) - 1)
    return [(*(q[i] + e[i] / l[i] * (d - s[i])), math.degrees(math.atan2(e[i][1], e[i][0]))) for i, d in zip(k, at)]


def _strip_along(t, points, left, right, z, color, look="city ground"):
    """A strip along a line, from `left` to `right` metres beside it (more than 0 is left of the way it runs)."""
    left, right = np.asarray(left, float), np.asarray(right, float)
    t.lifted = (getattr(t, "lifted", 0) + 1) % 7
    z = z + 0.0013 * t.lifted  # two at one height would blacken each other where they cross
    a, b = _beside_line(points, left[:, None] if left.ndim else left), _beside_line(points, right[:, None] if right.ndim else right)
    p = t.ribbons.setdefault(look, _Parts(5))
    n = len(a)
    zs = np.broadcast_to(np.asarray(z, float), (n,))
    long = np.concatenate([[0], np.cumsum(np.hypot(*np.diff(a, axis=0).T))])
    i = np.arange(n - 1)
    p.add(np.concatenate([np.column_stack([b, zs]), np.column_stack([a, zs])]), np.stack([i, i + 1, i + 1 + n, i + n], 1), look, tint=np.tile(_tone(color), (2 * n, 1)),
          place=np.concatenate([np.column_stack([long, 0 * long + right, 0 * long]), np.column_stack([long, 0 * long + left, 0 * long])]))
    return t


def _road_paint(t, points, off, z, wide=0.22, dash=3.2, gap=6.0, color="#e4e2da"):
    """A painted line beside a line, in dashes (dash = 0 for one that never stops)."""
    if not dash:
        return _strip_along(t, points, off + wide / 2, off - wide / 2, z, color)
    p = t.ribbons.setdefault("city ground", _Parts(5))
    for x, y, a in _walked(_beside_line(points, off), dash + gap, 2.0):
        a = math.radians(a)
        u, w = np.array([math.cos(a), math.sin(a)]) * dash / 2, np.array([-math.sin(a), math.cos(a)]) * wide / 2
        c = np.array([x, y])
        p.add(np.column_stack([[c - u - w, c + u - w, c + u + w, c - u + w], np.full(4, z)]), np.array([(0, 1, 2, 3)]), "city ground", tint=np.tile(_tone(color), (4, 1)), place=np.zeros((4, 3)))
    return t


def _quay(t, points, color="#a39d92", wide=1.1, top=0.32, deep=3.4, fender="#4a4642"):
    """The edge of the land along a line with the water to its right: a stone wall with a light rim, and timbers against it."""
    q, r = _beside_line(points, wide), np.array([p[:2] for p in points], float)
    n = len(r)
    v = np.concatenate([np.column_stack([r, np.full(n, -deep)]), np.column_stack([r, np.full(n, top)]), np.column_stack([q, np.full(n, top)]), np.column_stack([q, np.full(n, 0.0)])])
    i = np.arange(n - 1)
    t.more.add(v, np.concatenate([np.stack([i + k * n, i + 1 + k * n, i + 1 + (k + 1) * n, i + (k + 1) * n], 1) for k in range(3)]), color)
    for x, y, a in _walked(_beside_line(points, -0.2), 4.2, 2.0):
        t.more.box((x, y, -1.3), (0.36, 0.36, 2.9), fender, (0, 0, a))
    return t


def _deck(t, outline, color="#8a7a6a", top=0.5, look="city ground", thick=0.5, piles=5.0, edge="#6a5d50"):
    """A platform on piles over the water."""
    q = _outline(outline)
    t.flat(q, top, color, look)
    n = len(q)
    i = np.arange(n)
    j = (i + 1) % n
    t.more.add(np.concatenate([np.column_stack([q, np.full(n, top - thick)]), np.column_stack([q, np.full(n, top)])]), np.stack([i, j, j + n, i + n], 1), edge)
    if piles:
        for a, b in zip(q, np.roll(q, -1, 0)):
            for x, y, _ in _walked([a, b], piles, piles / 2):
                t.more.rod((x, y, -3.0), (x, y, top + 0.5), 0.22, "#4d423a", 6)
    return t


def _old_pier(t, corners, luck, row=2.0, step=2.8, keep=0.78):
    """What is left of a timber pier: rows of piles, beams from one to the next, and some of the planks."""
    a, b, c, d = (np.array(p[:2], float) for p in corners)
    n, m = max(2, int(math.dist(a, b) / step)), max(2, int(math.dist(b, c) / row))
    at = lambda i, j: (a + (b - a) * i / n) * (1 - j / m) + (d + (c - d) * i / n) * (j / m)
    tones = ("#5a4a48", "#66544c", "#4b3d3e", "#74625a", "#6c5b57")
    ways = _lying(_outline(corners))
    turn = math.degrees(math.atan2(*(b - a)[::-1]))
    for i in range(n + 1):
        for j in range(m + 1):
            if luck.random() < 0.90:
                x, y = at(i, j) + np.array([luck.gauss(0, 0.12), luck.gauss(0, 0.12)])
                h = luck.uniform(0.1, 1.5) if luck.random() < 0.7 else luck.uniform(1.2, 2.6)
                t.more.rod((x, y, -3.0), (x + luck.gauss(0, 0.12), y + luck.gauss(0, 0.12), h), luck.uniform(0.16, 0.26), luck.choice(tones), 6)
    for i in range(n + 1):  # beams across
        s = 0
        while s < m:
            e = min(m, s + luck.randint(2, 6))
            if luck.random() < 0.80:
                x, y = (at(i, s) + at(i, e)) / 2
                t.more.box((x, y, 0.35 + luck.gauss(0, 0.05)), (0.34, math.dist(at(i, s), at(i, e)), 0.34), luck.choice(tones), (luck.gauss(0, 1.2), 0, turn))
            s = e
    for j in range(m * 2 + 1):  # planks along
        s = 0
        while s < n:
            e = min(n, s + luck.randint(1, 4))
            if luck.random() < keep:
                x, y = (at(s, j / 2) + at(e, j / 2)) / 2
                t.more.box((x, y, 0.58 + luck.gauss(0, 0.04)), (math.dist(at(s, j / 2), at(e, j / 2)), row * luck.uniform(0.28, 0.46), 0.12), luck.choice(tones), (0, luck.gauss(0, 0.8), turn + luck.gauss(0, 0.6)))
            s = e
    return t


def _landing(t, start, end, fingers=5, long=11.0, luck=None, boats=("yacht", "sailing boat", "launch", "sailing boat 2"), full=0.75, color="#c6c5bd", both=True, wide=2.4):
    """A floating walkway with fingers on both sides, and boats tied to them."""
    a, b = np.array(start, float), np.array(end, float)
    l, turn = math.dist(a, b), math.degrees(math.atan2(*(b - a)[::-1]))
    u = (b - a) / l
    w = np.array([-u[1], u[0]])
    t.more.box((*((a + b) / 2), -1.75), (l, wide, 0.5), color, (0, 0, turn))
    for k in range(fingers):
        for s in (-1, 1) if both else (1,):
            c = a + u * l * (k + 0.6) / fingers
            m = c + w * s * (wide / 2 + long / 2)
            t.more.box((*m, -1.80), (1.1, long, 0.4), color, (0, 0, turn))
            for x in (0.25, 1.0):
                t.more.rod((*(c + w * s * (wide / 2 + long * x)), -3), (*(c + w * s * (wide / 2 + long * x)), 0.9), 0.16, "#5a4c42", 6)
            if luck.random() < full:
                kind = luck.choice(boats)
                q = c + u * 3.1 + w * s * (wide / 2 + long * 0.52)
                t.sow(kind, *q, -2.05, turn + (180 if s > 0 else 0) + luck.gauss(0, 1.5), min(1.15, long / {"yacht": 15, "sailing boat": 13, "sailing boat 2": 10, "launch": 8.2}.get(kind, 14)) * luck.uniform(0.85, 1.0))
    return t


# Quarters ------------------------------------------------------------------------------------------------------------------------------
def _spot(x, y, turn, a, b, cut=0.0, soft=0):
    """The outline of a house around a place: a wide, b deep, turned by degrees. cut: metres taken off its corners; soft: how many
    points make them round."""
    h, k, c = a / 2, b / 2, min(cut, a * 0.49, b * 0.49)
    if soft and c:
        q = [(sx * (h - c) + c * math.cos(t), sy * (k - c) + c * math.sin(t)) for n, (sx, sy) in enumerate(((1, 1), (-1, 1), (-1, -1), (1, -1))) for t in (math.pi / 2 * (n + i / soft) for i in range(soft + 1))]
    elif c:
        q = [(h, k - c), (h - c, k), (c - h, k), (-h, k - c), (-h, c - k), (c - h, -k), (h - c, -k), (h, c - k)]
    else:
        q = [(h, k), (-h, k), (-h, -k), (h, -k)]
    s, w = math.sin(math.radians(turn)), math.cos(math.radians(turn))
    return _outline([(x + u * w - v * s, y + u * s + v * w) for u, v in q])


def _round_spot(x, y, r, n=44):
    return _outline([(x + r * math.cos(k * math.tau / n), y + r * math.sin(k * math.tau / n)) for k in range(n)])


def _usual_look(luck, size, high, kind=None):
    """What a house of this size and height usually wears: how its front is made, and its colours."""
    kind = kind or ("tower" if high > 66 else "office" if high > 31 else "old" if high > 14 else "home")
    r = luck.random()
    glass, roof = _varied(luck, luck.choice(_PANES), 0.15), _roof_tone(luck)
    if kind == "home":
        wall = luck.choice(_BRICKS if r < 0.78 else _STONES)
        return dict(face="row", wall=_varied(luck, wall), trim=_varied(luck, wall if luck.random() < 0.6 else luck.choice(_STONES)), glass=glass, roof=_roof_tone(luck, 0.20, 0.36, 0.05), par=0.5)
    if kind == "works":
        wall = luck.choice(_BRICKS if r < 0.80 else _STONES)
        return dict(face="works" if r < 0.5 else "brick", wall=_varied(luck, wall), trim=_varied(luck, wall), glass=glass, roof=roof)
    if kind == "old":
        wall = luck.choice(_BRICKS if r < 0.48 else _STONES if r < 0.80 else _GREYS + ("#6b6a70", "#5f6168", "#70666a"))
        return dict(face=luck.choice(("brick", "brick", "stone")), wall=_varied(luck, wall), trim=_varied(luck, wall if luck.random() < 0.55 else luck.choice(_STONES)), glass=glass, roof=roof)
    if kind == "office":
        if r < 0.40:
            wall = luck.choice(_STONES + _GREYS)
            return dict(face="stone", wall=_varied(luck, wall), trim=_varied(luck, wall, 0.03), glass=glass, roof=roof)
        if r < 0.58:
            wall = luck.choice(_BRICKS)
            return dict(face="brick", wall=_varied(luck, wall), trim=_varied(luck, luck.choice((wall, _STONES[1]))), glass=glass, roof=roof)
        if r < 0.85:
            wall = luck.choice(_GREYS + _STONES[:4])
            return dict(face=luck.choice(("grid", "bands", "fine", "ribs")), wall=_varied(luck, wall), glass=glass, roof=roof)
        return dict(face=luck.choice(("glass", "frame")), wall=_varied(luck, luck.choice(("#8b979e", "#c9cfd2", "#5c676e"))), glass=_varied(luck, luck.choice(("#4d6f78", "#547089", "#47606c", "#5b7f82"))), roof=roof)
    if r < 0.45:
        return dict(face=luck.choice(("glass", "frame")), wall=_varied(luck, luck.choice(("#8b979e", "#aab4b8", "#5c676e"))), glass=_varied(luck, luck.choice(("#47707a", "#4d6c88", "#3f5560", "#5a8084", "#3a4a5a"))), roof=roof)
    wall = luck.choice(_GREYS + ("#8d7a74", "#7a5c58", "#6b6468", "#b3a393", "#54504f"))
    return dict(face=luck.choice(("grid", "fine", "ribs", "bands")), wall=_varied(luck, wall), glass=glass, roof=roof)


def _on_edge(q, block, near=1.6):
    """Which sides of a lot lie at the street, that is on the edge of its block."""
    a, d = block, np.roll(block, -1, 0) - block
    out = []
    for m in (q + np.roll(q, -1, 0)) / 2:
        t = np.clip(((m - a) * d).sum(1) / np.maximum((d * d).sum(1), 1e-9), 0, 1)
        out.append(np.hypot(*(a + d * t[:, None] - m).T).min() < near)
    return out


def _room_beside(q, others, gap):
    """The largest piece of a lot that keeps clear of other outlines, or None."""
    for o in others:
        e = np.roll(o, -1, 0) - o
        n = np.stack([e[:, 1], -e[:, 0]], 1) / np.maximum(np.hypot(*e.T), 1e-9)[:, None]
        best = [c for c in (_clipped(q, a + m * (max(0.0, float(((o - a) @ m).max())) + gap), m) for a, m in zip(o, n)) if c is not None and len(c) > 2]
        if not best:
            return None
        q = max(best, key=_ground_size)
    return q


def _fill_lots(t, block, lot, high, kind, taken, free=0.05, green=0.3):
    """Houses side by side on the whole of a block. high: from the lowest to the highest; few are high. free: the share left open."""
    luck, lots, last = t.luck, [], None
    _cut_up(block, lot * luck.choice((0.5, 0.75, 1.0, 1.0, 1.5, 2.6)), 0.0, luck, lots, None, 1.5, 9.0)
    for q in lots:
        left = taken.near(q, 1.5)
        if left:
            r = _room_beside(q, left, luck.uniform(5.0, 8.0))
            if r is not None and _ground_size(r) > 240 and min(_lying(r)[2:4]) > 11 and not taken.near(r, 1.0):
                q, left = r, ()
        if left:
            u, w, long, wide, mid = _lying(q)
            for _ in range(int(_ground_size(q) / 160 * green * 2)):  # the ground around a tower: some trees
                c = mid + u * luck.uniform(-0.42, 0.42) * long + w * luck.uniform(-0.42, 0.42) * wide
                if all(np.hypot(*(o - c).T).min() > 5 and not _holds(o, c)[0] for o in left):
                    t.sow("tree %d" % luck.choice((0, 1, 3, 4, 5)), *c, 0.1, luck.uniform(0, 360), luck.uniform(0.8, 1.25))
            continue
        size, street = _ground_size(q), _on_edge(q, block)
        if size < 45:
            continue
        if luck.random() < free or not any(street) and luck.random() < 0.6:
            t.flat(q, 0.17, luck.choice(("#6f7072", "#8a8781", "#7a7b7c")), own=0.5)
            u, w, long, wide, mid = _lying(q)
            if luck.random() < 0.55 and wide > 12:  # cars in rows
                turn = math.degrees(math.atan2(u[1], u[0]))
                for i in range(int((long - 6) / 2.7)):
                    for s in (-1, 1):
                        if luck.random() < 0.7:
                            t.sow(luck.choice(("car", "car", "car 2")), *(mid + u * (3 + (i + 0.5) * 2.7 - long / 2) + w * s * (wide / 2 - 4)), 0.18, turn + 90 * s + 90, 1.0)
            else:
                for _ in range(int(size / 70)):
                    c = mid + u * luck.uniform(-0.42, 0.42) * long + w * luck.uniform(-0.42, 0.42) * wide
                    t.sow("tree %d" % luck.randrange(6), *c, 0.1, luck.uniform(0, 360), luck.uniform(0.8, 1.3))
            continue
        h = high[0] * (high[1] / high[0]) ** (luck.random() ** 1.6)
        if size < 260:
            h = min(h, 9 + math.sqrt(size) * 1.5)
        if kind == "home":
            h = min(h, 15)
        r = _inwards(q, 0.12 if luck.random() < 0.7 else luck.uniform(0.6, 2.2))
        r = q if r is None else r
        blind = [i for i, on in enumerate(street) if not on and luck.random() < (0.6 if h < 22 else 0.08)] if len(r) == len(street) else ()
        steps, wears = (), _usual_look(luck, size, h, kind)
        if last and luck.random() < 0.22 and abs(last[0] - h) < 16:  # it belongs to the house beside it
            h, wears = last
        last, slate = (h, wears), luck.choice(("#4c5057", "#5b5f66", "#63666c", "#5d5a5a", "#54605e", "#6f6a68"))
        long, wide = _lying(r)[2:4]
        if len(r) == 4 and h < 24 and wide < 20 and size < 620 and luck.random() < 0.34:  # a roof with a ridge
            t.house(r, h, blind=blind, things=0, **{**wears, "par": 0.1})
            t.gable(r, h + 0.1, wide * luck.uniform(0.24, 0.38), slate, wears["wall"])
            continue
        if h < 36 and size < 1300 and wide > 11 and wears["face"] in ("brick", "stone", "row") and luck.random() < 0.24:  # a steep storey of slate with small windows in it
            top = t.slope(r, h - 3.4, 2.0, 3.6, slate)
            if top is not None:
                t.house(r, h - 3.8, blind=blind, things=0, **{**wears, "par": 0.4})
                t.flat(top, h + 0.2, wears["roof"], "city roof")
                t.on_roof(top, h + 0.2, 0.9, luck.random(), "brick")
                for i in range(4 if len(r) == 4 else 0):
                    a, b = r[i], r[(i + 1) % 4]
                    d = (b - a) / math.dist(a, b)
                    for x, y, turn in _walked([a, b], 3.4, 2.6)[:-1] if i not in blind else ():
                        t.sow("dormer", x - d[1] * 1.0, y + d[0] * 1.0, h - 3.4, turn, 1.1)
                continue
        if size > 520 and h < 60 and luck.random() < 0.42 and len(r) == 4:  # a yard, or a corner left out
            r, blind = _notched(r, luck), ()
        elif h > 34 and size > 700 and luck.random() < 0.45:
            steps = ((luck.uniform(0.35, 0.75), luck.uniform(2.5, 6.0)),) if luck.random() < 0.6 else ((luck.uniform(0.3, 0.5), luck.uniform(2, 5)), (luck.uniform(0.72, 0.9), luck.uniform(2, 4)))
        t.house(r, h, steps=steps, blind=blind, things=1.35, **wears)


def _fill_rows(t, block, taken, deep=11.5, front=6.4, high=(10.0, 14.0), green=1.0):
    """Two rows of narrow brick houses back to back, with yards and trees between them."""
    luck, sides = t.luck, np.hypot(*(np.roll(block, -1, 0) - block).T)
    u, w, long, wide, mid = _lying(block)
    if wide < 2 * deep + 5:
        return _fill_lots(t, block, 150, high, "home", taken, 0.02)
    yard, outer = _inwards(block, deep), _inwards(block, -0.5)
    tone = luck.choice(_BRICKS)
    for i in range(len(block)):
        a, b = block[i], block[(i + 1) % len(block)]
        if sides[i] < 26:
            continue
        d = (b - a) / sides[i]
        n, base, x = np.array([-d[1], d[0]]), luck.uniform(*high), 0.0
        while x < sides[i] - 3:
            f = min(front * luck.uniform(0.85, 1.2), sides[i] - x)
            f = sides[i] - x if sides[i] - x - f < 4 else f
            c0, c1, back = a + d * x, a + d * (x + f), deep * luck.uniform(0.86, 1.0)
            q = _outline([c0, c1, c1 + n * back, c0 + n * back])
            x += f
            if not _holds(outer, q).all() or taken.near(q, 1.0):
                continue
            base = luck.uniform(*high) if luck.random() < 0.18 else base
            if luck.random() < 0.10:
                tone = luck.choice(_BRICKS)
            h, look = base + luck.uniform(-0.3, 0.3), _usual_look(luck, 70, 11, "home")
            look["wall"] = _varied(luck, tone if luck.random() < 0.75 else luck.choice(_BRICKS + _STONES[:2]), 0.10)
            along = np.abs(((np.roll(q, -1, 0) - q) @ n)) > np.hypot(*(np.roll(q, -1, 0) - q).T) * 0.7
            blind = [k for k in range(len(q)) if along[k]]
            turn = math.degrees(math.atan2(d[1], d[0]))
            if luck.random() < 0.35:  # a steep slate roof with small windows in it
                t.house(q, h - 2.4, blind=blind, things=0, **look)
                top = t.slope(q, h - 2.0, 1.5, 2.6, luck.choice(("#4c5057", "#565a61", "#5d5a5a")))
                if top is not None:
                    t.flat(top, h + 0.6, look["roof"], "city roof")
                    for s in ((-0.25, 0.25) if f > 5.5 else (0.0,)):
                        t.sow("dormer", *((c0 + c1) / 2 + d * s * f + n * 0.8), h - 2.0, turn, 0.95)
                    h += 0.6
            else:
                t.house(q, h, blind=blind, things=0, **look)
                if luck.random() < 0.6:
                    t.sow("roof vent", *((c0 + c1) / 2 + n * back * luck.uniform(0.3, 0.7) + d * luck.uniform(-1, 1)), h, 0, 1.0)
                if luck.random() < 0.22:
                    t.sow("roof unit", *((c0 + c1) / 2 + n * back * 0.6), h, turn, 0.55)
                if luck.random() < 0.18:  # a deck of boards to sit on
                    m = (c0 + c1) / 2 + n * back * 0.7
                    t.flat(_outline([m + d * i * f * 0.36 + n * j * 1.7 for i, j in ((-1, -1), (1, -1), (1, 1), (-1, 1))]), h + 0.25, "#8f6f52", "city ground")
            if luck.random() < 0.8:
                t.sow("chimney", *(c0 + d * 0.5 + n * back * luck.uniform(0.25, 0.8)), h, turn + 90, luck.uniform(0.85, 1.15))
            if luck.random() < 0.45:  # a lower part behind it
                e = c0 + n * back
                t.house([e, e + d * f * 0.55, e + d * f * 0.55 + n * 4.2, e + n * 4.2], h * luck.uniform(0.45, 0.75), things=0, extra=False, **{**look, "face": "blank" if luck.random() < 0.4 else "row"})
    if yard is not None:
        t.flat(yard, 0.16, luck.choice(("#6d6a5e", "#77736a", "#5f6650")))
        u, w, long, wide, mid = _lying(yard)
        for _ in range(int(_ground_size(yard) / 75 * green)):
            c = mid + u * luck.uniform(-0.48, 0.48) * long + w * luck.uniform(-0.40, 0.40) * wide
            if _holds(yard, c)[0]:
                t.sow(luck.choice(("tree 3", "tree 5", "tree 5", "bush 0", "tree 0", "tree 1")), *c, 0.1, luck.uniform(0, 360), luck.uniform(0.75, 1.25))


def _fill_village(t, block, taken, green=1.0):
    """Small houses with ridges on their roofs, each in its garden, and many trees."""
    luck, lots = t.luck, []
    t.flat(block, 0.16, "#5c6a3c", "city grass")
    _cut_up(block, 430, 0.0, luck, lots, None, 2.0, 9.0)
    for q in lots:
        u, w, long, wide, mid = _lying(q)
        a, b = min(long - 5, luck.uniform(12, 19)), min(wide - 3.5, luck.uniform(9, 13))
        turn = math.degrees(math.atan2(u[1], u[0])) + luck.gauss(0, 2)
        r = _spot(*(mid + u * luck.uniform(-0.1, 0.1) * long), turn, a, b)
        if a < 7 or b < 5.5 or taken.near(r, 1.0):
            continue
        h, wall = luck.uniform(7.0, 12.5), _varied(luck, luck.choice(("#c9c3b4", "#b9b8b2", "#a99f8d", "#8a4b3c", "#9c8f80", "#d5d3cb", "#7f8a8a", "#95574a")))
        t.ring(r, 0, h, "row", wall, wall, luck.choice(_PANES), luck.random(), 0.0)
        t.gable(r, h, luck.uniform(1.8, 3.4), luck.choice(("#565a5f", "#6a665f", "#4c4f54", "#6e5a50", "#7b7d7e", "#5f5550")), wall)
        if luck.random() < 0.6:
            t.sow("chimney", *(mid + u * a * 0.3), h + 1.2, turn, 0.8)
        for _ in range(int(luck.uniform(1.0, 3.2) * green)):
            c = mid + u * luck.uniform(-0.5, 0.5) * long + w * luck.choice((-1, 1)) * wide * luck.uniform(0.36, 0.5)
            t.sow("tree %d" % luck.randrange(6), *c, 0.1, luck.uniform(0, 360), luck.uniform(0.75, 1.25))


def _street_life(t, a, b, wide, cars=1.0, green=0.3, walk=3.0):
    """What is on a street between two places: lines, crossings, cars that wait at the kerbs and cars that drive, lamps."""
    luck, l = t.luck, math.dist(a, b)
    if l < 24:
        return
    d = (np.array(b) - a) / l
    n, half, turn = np.array([-d[1], d[0]]), wide / 2 - walk, math.degrees(math.atan2(d[1], d[0]))
    if half > 3.4:
        _road_paint(t, [a + d * 9, b - d * 9], 0.0, 0.03, 0.2, 0 if half > 5 else 3.0, 6.0, "#c9a94b" if half > 4.2 else "#d8d6ce")
        for off in ((-half / 2, half / 2) if half > 6.0 else ()):
            _road_paint(t, [a + d * 9, b - d * 9], off, 0.03)
    if half > 2.6 and l > 45:
        p = t.ribbons.setdefault("city ground", _Parts(5))
        for e, s in ((a, 1), (b, -1)):  # a crossing at each end
            for k in range(int(half * 2 / 1.15)):
                c = e + d * s * 6.2 + n * (-half + 0.7 + k * 1.15)
                p.add(np.column_stack([[c + d * x * 1.5 + n * y * 0.28 for x, y in ((-1, -1), (1, -1), (1, 1), (-1, 1))], np.full(4, 0.035)]), np.array([(0, 1, 2, 3)]), "city ground", tint=np.tile(_tone("#dcdad3"), (4, 1)), place=np.zeros((4, 3)))
    kinds = ("car", "car", "car 2", "car", "car 2", "van")
    for s in (-1, 1):
        x = 11.0
        while x < l - 11 and half > 2.9:
            if luck.random() < 0.62 * cars:
                t.sow(luck.choice(kinds), *(a + d * x + n * s * (half - 1.15)), 0.02, turn + (90 if s < 0 else -90) + luck.gauss(0, 1), 1.0)
            x += luck.uniform(5.6, 7.0)
        x = luck.uniform(5, 40)
        while x < l - 4 and half > 3.2:
            for lane in ((0.30,) if half < 6 else (0.22, 0.62)):
                if luck.random() < 0.75 * cars:
                    what = luck.choices(("car", "car 2", "van", "truck", "bus"), (10, 7, 2, 1.2, 1.0))[0]
                    t.sow(what, *(a + d * x + n * s * half * lane), 0.02, turn + (90 if s < 0 else -90), 1.0)
            x += luck.uniform(13, 55)
        x = 8.0
        while x < l - 6:
            t.sow("street lamp", *(a + d * x + n * s * (half + 0.7)), 0.1, turn + (0 if s > 0 else 180), 1.0)
            x += 28.0


def _quarter(t, outline, kind="lots", high=(18, 50), big=4600, street=13.0, lot=1150, taken=_Kept(), green=0.3, cars=1.0, look=None, free=0.05, skew=4.0, pave="#918f8b", grid=None):
    """One part of a town within an outline: streets, blocks between them, and houses on the blocks. kind: lots, rows or village.
    grid: (turn in degrees, how wide, how long) for blocks in straight rows; without it the streets are cut as in an old town."""
    luck, lines, blocks = t.luck, [], []
    if grid:
        _in_strips(_outline(outline), *grid, street, luck, blocks, lines)
    else:
        _cut_up(_outline(outline), big, street, luck, blocks, lines, skew, 34.0)
    for q in blocks:
        slab = _inwards(q, -3.0)
        t.flat(q if slab is None else slab, 0.14, _varied(luck, pave, 0.05))
        if kind == "rows":
            _fill_rows(t, q, taken, green=green)
        elif kind == "village":
            _fill_village(t, q, taken, green)
        else:
            _fill_lots(t, q, lot, high, look, taken, free, green)
        for a, b in zip(q, np.roll(q, -1, 0)):  # trees along the pavement
            l = math.dist(a, b)
            if l > 20 and luck.random() < green * 1.6:
                n = np.array([b[1] - a[1], a[0] - b[0]]) / l
                for x, y, _ in _walked([a, b], luck.uniform(8, 13), 5.0):
                    c = np.array([x, y]) + n * 1.7
                    if luck.random() < 0.75 and not taken.near(c):
                        t.sow("tree %d" % luck.choice((1, 3, 3, 5, 5)), *c, 0.1, luck.uniform(0, 360), luck.uniform(0.65, 1.15))
    for a, b, wide in lines:
        _street_life(t, a, b, wide, cars, green)
    return blocks


# The city by the water ---------------------------------------------------------------------------------------------------------------
# Metres, x to the right and y away from the water; (0, 0) is the middle of the inner town.
_NORTH_SHORE = [(-1300, 60), (-900, -60), (-640, -130), (-480, -172), (-404, -192), (-345, -206), (-283, -214), (-242, -249), (-193, -273), (-116, -302), (-80, -321), (-60, -314), (-21, -343), (24, -359), (62, -374), (98, -362), (180, -353), (219, -365),
                (254, -372), (263, -396), (334, -400), (328, -353), (364, -338), (423, -300), (444, -316), (479, -307), (560, -330), (700, -318), (900, -340), (1300, -330)]
_SOUTH_SHORE = [(-60, -1100), (-62, -820), (-34, -690), (-18, -610), (-34, -552), (-54, -525), (-97, -488), (-125, -487), (-168, -462), (-207, -435), (-242, -415), (-284, -390), (-344, -365), (-480, -330), (-640, -296), (-900, -236), (-1300, -110)]
_GREEN_WAY = [(-146, -84), (-114, -124), (-46, -209), (22, -236), (93, -249), (204, -254), (338, -225), (394, -211), (481, -181), (900, -128), (1300, -110)]
_AVENUE = [(-1300, 322), (-900, 330), (-590, 332), (-520, 330), (-451, 338), (-377, 310), (-331, 263), (-279, 191), (-233, 81)]
_PARK = [(-345, 1500), (-323, 1045), (-290, 786), (-221, 708), (-53, 598), (50, 558), (140, 566), (205, 600), (243, 645), (195, 708), (141, 813), (64, 1045), (-10, 1500)]
_PARK_ROAD = [(-4, 1500), (72, 1045), (149, 813), (203, 710), (251, 648), (214, 588), (142, 555), (50, 546), (-58, 586), (-228, 697), (-300, 780), (-334, 1045), (-356, 1500)]
_PARK_WAYS = [[(-320, 940), (-180, 960), (-60, 985), (60, 1010)], [(-60, 985), (-95, 860), (-150, 760), (-215, 712)], [(-95, 860), (20, 800), (150, 780)], [(-290, 800), (-180, 850), (-95, 860)], [(-60, 985), (30, 905), (108, 900)],
              [(-53, 604), (40, 680), (195, 712)], [(40, 680), (62, 780), (20, 800)], [(50, 566), (110, 640), (230, 660)], [(140, 572), (110, 640), (62, 780)], [(-150, 760), (-60, 700), (40, 680)], [(-180, 960), (-205, 1100), (-190, 1500)], [(-60, 985), (-40, 1120), (-60, 1500)]]


def _landmarks(t):
    """The houses everybody knows. Gives back their outlines, so that nothing else is built there."""
    more, taken = t.more, []
    pale, white = "#c9ccce", "#e6e7e4"

    def up(q, high, face, wall, glass="#36434e", roof="#777b80", **said):
        taken.append(q)
        return t.house(q, high, face, wall, glass, roof, **said)

    def on(q, z, high, face, wall, glass="#36434e", roof="#777b80", **said):
        """Something that stands on a roof."""
        return t.house(q, high, face, wall, glass, roof, z=z, **{"things": 0, "extra": False, **said})

    def slant(q, z, low, high, color, look="#5b7a86"):
        """A top cut askew: from `low` at the outline's first side to `high` at the side across from it."""
        n, h = len(q), (q - q[0]) @ np.array([-(q[1] - q[0])[1], (q[1] - q[0])[0]])
        tops = z + low + (high - low) * h / max(h.max(), 1e-6)
        i, j = np.arange(n), (np.arange(n) + 1) % n
        more.add(np.concatenate([np.column_stack([q, np.full(n, z)]), np.column_stack([q, tops])]), np.stack([i, j, j + n, i + n], 1), look)
        more.add(np.column_stack([q, tops]), [list(range(n))], color)

    def vault(x, y, turn, long, wide, z, high, color, ends="#3d5560", bars="#a9bcc0"):
        """A round roof of glass over a box."""
        a = np.linspace(0, math.pi, 13)
        u, w = np.array([math.cos(math.radians(turn)), math.sin(math.radians(turn))]), np.array([-math.sin(math.radians(turn)), math.cos(math.radians(turn))])
        rim = [np.column_stack([np.array([x, y]) + u * k * long / 2 + w * (np.cos(a) * wide / 2)[:, None], z + np.sin(a) * high]) for k in (-1, 1)]
        i = np.arange(12)
        more.add(np.concatenate(rim), np.stack([i, i + 13, i + 14, i + 1], 1), color, True).add(rim[0], [list(range(13))[::-1]], ends).add(rim[1], [list(range(13))], ends)
        for k in range(int(long / 4) + 1):
            more.tube(np.column_stack([np.array([x, y]) + u * (k / int(long / 4) - 0.5) * long + w * (np.cos(a) * wide / 2 * 1.01)[:, None], z + np.sin(a) * high * 1.01]), 0.16, bars, 4)

    # a white slab between two high side walls, and the flat white house at its foot with a square hole in its roof
    turn = -30
    u, w = np.array([math.cos(math.radians(turn)), math.sin(math.radians(turn))]), np.array([-math.sin(math.radians(turn)), math.cos(math.radians(turn))])
    c = np.array([-281, -29])
    up(_spot(*c, turn, 48, 23), 144, "bands", "#dde1e4", "#65727c", white, par=0.5)
    for k in (-1, 1):
        r = _spot(*(c + u * k * 26.5), turn, 5.5, 29)
        up(r, 151, "blank", "#c3ccd6", roof=pale, things=0, extra=False)
        for n in range(11):  # openings high in the side walls
            more.box((*(c + u * k * 29.3 + w * 1.5), 139 - n * 3.6), (0.3, 11, 1.9), "#4f5a66", (0, 0, turn))
    on(_spot(*(c + w * 2), turn, 24, 13), 144, 5, "blank", "#a08a72", roof="#8f7a66")
    up(_outline([(-322, -112), (-287, -52), (-268, -84), (-252, -126), (-259, -142)]), 13, "bands", "#dcdcd8", "#5b666e", "#eeeeea", things=0, extra=False)
    t.flat(_spot(-291, -97, -30, 15, 11), 13.06, "#3a4046", "city roof")
    up(_outline([(-331, -139), (-286, -167), (-271, -153), (-315, -124)]), 10, "frame", "#b5bec4", "#7a8e98", "#a9b4bb", things=0, extra=False)
    # a grey slab with cut corners behind it
    up(_outline([(-324, 71), (-307, 70), (-292, 103), (-294, 122), (-306, 133), (-323, 133), (-338, 97)]), 166, "bands", "#c0c6cc", "#5f6c78", "#ededea", par=1.8)
    up(_outline([(-284, 80), (-262, 66), (-250, 92), (-272, 106)]), 15, "glass", "#9fb0b0", "#5b8480", "#8d9d9b", things=0)
    # the white tower with round corners, an eight-sided one, two purple slabs
    up(_spot(-112, -10, 40, 42, 51, 8, 4), 117, "fine", "#e6e6e2", "#3f4a54", "#4d4f53", par=2.2, trim="#efefec")
    on(_spot(-112, -9, 40, 17, 14), 117, 5, "blank", "#dadbd9", roof="#f1f1ee")
    up(_outline([(-227, 97), (-219, 81), (-201, 81), (-188, 105), (-195, 123), (-206, 125), (-219, 117)]), 62, "bands", "#7d7978", "#383d45", "#cfcfcb", par=1.2)
    on(_spot(-207, 103, -28, 11, 20), 62, 4, "blank", "#74767a", roof="#eeeeea")
    up(_spot(-170, 221, -17, 62, 36), 74, "bands", "#6a5e66", "#2c2a32", "#b09a80", par=1.0)
    up(_spot(-155, 222, -23, 40, 33), 100, "bands", "#665a62", "#2c2a32", "#c0a686", par=1.0, things=0.4)
    # glass folded like paper, and a slim pale one leaning on it
    q = _outline([(-292, 261), (-254, 252), (-239, 284), (-258, 312), (-288, 314), (-299, 290)])
    up(q, 100, "frame", "#b8c8d4", "#4d6272", "#6a737b", par=0.0, extra=False, things=0)
    slant(q, 100, 5, 14, "#5b646c", "#3c444d")
    for k, (a, b, z0, z1, tone) in enumerate((((-292, 261), (-273, 256.5), 0, 88, "#a7bccb"), ((-273, 256.5), (-254, 252), 14, 96, "#3e4d5b"), ((-254, 252), (-246.5, 268), 0, 82, "#92a9bb"), ((-246.5, 268), (-239, 284), 20, 100, "#4a5b6b"))):  # its folds stand out
        a, b = np.array(a, float), np.array(b, float)
        n = np.array([(b - a)[1], -(b - a)[0]]) / math.dist(a, b)
        v = np.array([[*a, z0], [*b, z0], [*b, z1], [*a, z1], [*((a + b) / 2 + n * 5), (z0 + z1) / 2]])
        more.add(v, [(0, 1, 4), (1, 2, 4), (2, 3, 4), (3, 0, 4)], tone)
    up(_outline([(-325, 279), (-305, 251), (-294, 261), (-304, 287)]), 91, "flats", "#dfe8e4", "#5f8582", "#efefec", par=1.4)
    # dark blue glass with a white head
    q = _spot(-74, 158, 4, 67, 45)
    up(q, 192, "glass", "#66747e", "#2c3a46", "#dcdedd", par=0.0, things=0, extra=False)
    slant(q, 192, 7, 15, "#e9ebea", "#3b4c5a")
    for k in (-0.31, 0.12, 0.36):  # white lines that run down its front
        x, y = np.array([-74, 158]) + np.array([math.cos(math.radians(4)), math.sin(math.radians(4))]) * 67 * k - np.array([-math.sin(math.radians(4)), math.cos(math.radians(4))]) * 22.9
        more.box((x, y, 108 + 30 * k), (1.1, 0.5, 160 - 60 * abs(k)), "#dfe5e8", (0, 0, 4))
    # rose granite that steps back
    up(_spot(-21, 80, 12, 77, 57), 68, "grid", "#85717a", "#3f3740", "#b39aa0", par=2.4, steps=((0.86, 3.0),), things=0.3)
    on(_spot(-22, 92, 11, 61, 37), 68, 92, "grid", "#85717a", "#3f3740", "#ecebe8", steps=((0.86, 2.5),), par=2.6, things=0.8)
    # a white one in steps, like a cake
    up(_spot(26, 9, 31, 40, 44), 50, "ribs", "#cfccc2", "#535f66", "#e9e8e2", par=1.4, things=0.4)
    for k, (a, b, z, h) in enumerate(((33, 36, 50, 13), (27, 30, 63, 11), (21, 24, 74, 10))):
        on(_spot(27, 10, 31, a, b), z, h, "stone", "#d9d6cd", "#535f66", "#efeeea" if k < 2 else "#a9b4b8", par=1.0)
    # old gold that turns grey in the shade
    up(_spot(79, -37, 38, 51, 38), 118, "bands", "#978d80", "#3b4047", "#5a5e66", par=1.8)
    # brown and round: two drums that lean on each other
    for x, y, r, h in ((43, -194, 18.5, 172), (59, -176, 15.5, 167)):
        q = _round_spot(x, y, r, 40)
        up(q, h, "fine", "#a98d7e", "#47464a", "#d3c5b6", par=2.0, extra=False, things=0.5)
        more.round([(r + 0.6, -4.0), (r + 1.0, -1.0), (r + 1.0, 2.2), (r - 0.6, 2.2), (r - 0.6, 0.5)], (x, y, h), "#c7b3a3", None, 40, False)
    up(_spot(62, -152, -44, 20, 26), 158, "ribs", "#6f6669", "#3a3a40", "#5a5a60", things=0)
    # rose stone and round, with a dome of glass; a lower one beside it, a pale one behind it
    q = _round_spot(117, -213, 27, 52)
    up(q, 128, "grid", "#c09a8d", "#4c4c53", "#d8b9a6", par=1.5, extra=False, things=0)
    on(_round_spot(117, -213, 21.5, 44), 128, 8, "grid", "#a87d70", "#55565b", "#a9968d")
    more.round([(20.4, 0), (18.4, 5.0), (13.5, 8.2), (0, 11.0)], (117, -213, 136.5), "#c9d6e0", None, 12, False)
    for k in range(12):
        c, s = math.cos((k + 0.5) * math.tau / 12), math.sin((k + 0.5) * math.tau / 12)
        more.tube([(117 + c * r, -213 + s * r, 136.5 + z) for r, z in ((19.9, 0), (17.9, 5.0), (13.1, 8.3), (0.5, 11.1))], 0.22, "#eef0f0", 4)
    up(_spot(73, -219, -27, 25, 20), 109, "grid", "#b08c86", "#46464e", "#b98f7c", par=1.0, things=0.2)
    up(_spot(154, -166, 26, 50, 32), 82, "grid", "#a58d86", "#44484f", "#e9e8e4", steps=((0.92, 2.0),), things=1.5)
    # a tall glass one on the green street: teal, with two round roofs
    up(_outline([(-57, -101), (-35, -132), (6, -106), (-15, -73)]), 100, "grid", "#8f9c9a", "#3f6066", "#7b9ea0", steps=((0.55, 2.0), (0.82, 2.0)), things=0)
    for x, y, h in ((-38, -101, 7), (-11, -78, 10)):
        on(_spot(x, y, 28, 26, 20), 100, h, "glass", "#9db6bb", "#4c7f8a", "#6d9aa2")
        vault(x, y, 28, 26, 19, 100 + h, 8, "#6d9dab")
    up(_spot(-10, -163, 24, 32, 30), 38, "stone", "#cfccc4", "#59666c", "#c9c8c2", things=0)
    for a, z, h in ((26, 38, 7), (20, 45, 7), (14, 52, 7), (8, 59, 5)):
        on(_spot(-10, -163, 24, a, a), z, h, "stone", "#d9d7d0", "#59666c", "#eceae5" if a > 8 else "#8fb7ae", par=0.8)
    # a grid of dark stone with a brown roof, and the garden on the low roof beside it
    up(_spot(102, 154, 9, 52, 33), 148, "grid", "#918c86", "#2f343b", "#c09a76", par=1.8, things=0.6)
    q = _spot(76, 104, 9, 48, 34)
    up(q, 27, "ribs", "#a9b0ae", "#3d4d58", "#b0a88f", things=0)
    t.flat(_spot(79, 102, 9, 32, 20), 27.2, "#7ba23e", "city grass").flat(_spot(59, 100, 9, 9, 10), 27.3, "#8fd0ea", "city ground")
    # blue glass in steps and a purple-brown one before it
    up(_spot(161, 55, -42, 52, 42), 107, "glass", "#b4c2cc", "#6f879b", "#cfd8dd", par=1.2, things=0)
    on(_spot(165, 59, -42, 38, 30), 107, 8, "glass", "#b4c2cc", "#6f879b", "#c5d0d6")
    on(_spot(166, 60, -42, 31, 23), 115, 6, "blank", "#dfe4e6", roof="#eff1f0", things=0.3)
    up(_spot(142, 59, -42, 33, 18), 90, "bands", "#6b626b", "#2f3138", "#c59a76", par=1.0, things=0.2)
    # pale, with round corners
    up(_spot(179, -63, 41, 48, 28, 8, 4), 92, "fine", "#bfaea4", "#45484e", "#efeeea", par=2.0, things=0.4)
    # slim ones with ribs, white and grey
    up(_spot(193, 197, 6, 27, 20), 82, "ribs", "#b9b3a6", "#4f5254", "#d8d6ce", steps=((0.86, 2.0),))
    up(_spot(223, 144, -6, 24, 24), 78, "ribs", "#e4e7e9", "#566471", "#eceeed", steps=((0.72, 2.5), (0.9, 2.5)))
    up(_spot(178, 146, -14, 22, 17), 74, "ribs", "#dfe3e6", "#566471", "#e4ddc8", steps=((0.8, 2.0),))
    # grey stone with a corner cut away and a warm tank house
    up(_outline([(289, 222), (298, 176), (318, 151), (344, 184), (327, 230)]), 76, "ribs", "#858a91", "#3b434b", "#c9c7c0", par=1.4, things=0.4)
    on(_outline([(295, 220), (302, 188), (318, 170), (336, 192), (324, 226)]), 76, 10, "ribs", "#858a91", "#3b434b", "#cfcdc6", par=1.2)
    on(_spot(320, 210, 14, 17, 13), 86, 6, "blank", "#8d8378", roof="#c58f6d")
    # pale, with round corners, a crown of windows and a rose cap
    up(_spot(337, 26, -8, 47, 50, 11, 3), 95, "frame", "#dce2e5", "#587387", "#c9c4bc", par=1.2, things=0)
    for a in range(4):
        x, y = 337 + 19 * math.cos(math.radians(37 + 90 * a)), 26 + 20 * math.sin(math.radians(37 + 90 * a))
        on(_spot(x, y, -8, 9, 9), 95, 6, "blank", "#e6e8e8", roof="#d8d6d0")
    on(_spot(335, 25, -20, 38, 38, 12), 95, 17, "fine", "#b5a596", "#4d545c", "#cf9179", par=0.8)
    # nearly black, with a white roof
    up(_spot(335, 269, 3, 42, 33), 156, "ribs", "#3b393f", "#22262c", "#efefec", par=1.2, things=0)
    on(_spot(335, 272, 3, 17, 14), 156, 13, "blank", "#5b5d61", roof="#8c8e91")
    # red-brown, with warm terraces on its shoulder, and its grey neighbour behind
    up(_outline([(392, 116), (434, 121), (444, 143), (444, 166), (392, 160)]), 111, "grid", "#8e6c69", "#3b3136", "#d98468", par=1.0, things=0)
    on(_outline([(393, 125), (435, 130), (443, 146), (443, 165), (393, 160)]), 111, 6, "grid", "#8e6c69", "#3b3136", "#e2e0dc")
    on(_outline([(395, 133), (436, 138), (442, 150), (442, 164), (395, 160)]), 117, 9, "grid", "#8e6c69", "#3b3136", "#c98f6c", par=1.4)
    up(_spot(421, 201, 4, 52, 26), 132, "grid", "#a9a49c", "#3a3f46", "#bdbcb6", par=2.0, things=0.6)
    # brown stripes with a white roof, black glass behind white ribs, an old tall one of light stone
    up(_outline([(291, 494), (332, 488), (344, 538), (340, 559), (299, 559)]), 105, "bands", "#8f6458", "#3b3335", "#efefec", things=0.4)
    q = _spot(428, 588, 2, 58, 37)
    up(q, 74, "lines", "#2b2d32", "#20252b", "#e9e9e6", trim="#e6e7e3", par=0.0, things=0, extra=False)
    on(_spot(428, 588, 2, 60, 39), 74, 8, "blank", "#eceded", roof="#e6e6e2", things=0.8)
    up(_spot(462, 472, 4, 36, 40), 84, "ribs", "#c3b7a2", "#5a5c5c", "#b0a898", steps=((0.72, 3.0), (0.88, 3.0)))
    up(_spot(422, 482, 2, 74, 34), 38, "stone", "#a9b4b4", "#4f6068", "#9ba3a0", things=0.8)
    # a long low house bent like a bow
    a = np.linspace(-0.62, 0.72, 17)
    out_, in_ = [(412 + 150 * math.sin(k), 262 + 150 * math.cos(k)) for k in a], [(412 + 122 * math.sin(k), 262 + 122 * math.cos(k)) for k in a]
    for k in range(0, 16, 4):
        up(_outline([*in_[k:k + 5], *out_[k:k + 5][::-1]]), 31 + (k == 8) * 3, "bands", "#9d9a94", "#4a4f57", "#a4a29c", things=0.6)
    # old blocks in the streets behind the quay: brown with a bay in its front, pale stone, white bands, pillars, grey steps
    up(_outline([(193, -119), (232, -144), (251, -104), (238, -96), (232, -108), (221, -101), (226, -90), (214, -84), (206, -98)]), 45, "brick", "#b0705a", "#46484c", "#efeeea", things=1.5)
    up(_outline([(230, 12), (255, -1), (268, 28), (242, 41)]), 40, "stone", "#b9ad95", "#4b4e50", "#e3e2db", things=1.6)
    up(_outline([(300, -75), (340, -107), (368, -68), (327, -44)]), 38, "ribs", "#a59c8d", "#33383e", "#565b63", trim="#b5ac9c", things=0.4)
    on(_outline([(318, -76), (336, -89), (349, -71), (331, -59)]), 38, 1.2, "blank", "#2c2f34", roof="#25282c")
    up(_outline([(279, -110), (303, -123), (315, -98), (292, -85)]), 34, "bands", "#d6d8d6", "#50595f", "#f0f0ec", things=1.8)
    up(_outline([(274, -173), (298, -183), (311, -163), (288, -145)]), 34, "grid", "#dcdcd6", "#50595f", "#f0f0ec", things=1.4)
    up(_outline([(242, -152), (267, -164), (283, -141), (256, -125)]), 30, "bands", "#80858b", "#3c434a", "#8f949a", steps=((0.76, 4.0),), things=1.6)
    # the slim clock tower with its pointed head
    up(_spot(402, -108, 22, 40, 36), 24, "stone", "#b9b0a0", "#46505a", "#74787c", things=0.7)
    on(_spot(401, -102, 1, 19, 17), 24, 74, "ribs", "#b9c8d2", "#5a7183", "#9aa7af", steps=((0.84, 1.4),))
    q = _spot(401, -102, 1, 16, 14)
    for s in range(4):
        m = (q[s] + q[(s + 1) % 4]) / 2
        o = m + (m - q.mean(0)) / 7 * 0.2
        more.round([(2.9, 0), (0, 0.05)], (*o, 91), "#f3f4f1", (90, 0, math.degrees(math.atan2(*(m - q.mean(0))[::-1])) + 90), 20, False, True)
    v = np.concatenate([np.column_stack([q, np.full(4, 99.0)]), [(401, -102, 122)]])
    more.add(v, [(0, 1, 4), (1, 2, 4), (2, 3, 4), (3, 0, 4)], "#a8b9c3").rod((401, -102, 121), (401, -102, 128), 0.35, "#d8c27a", 6)
    # a box of green glass in a white frame, its walls higher than its roof
    q = _spot(-210, -141, 40, 54, 39)
    up(q, 87, "frame", "#a9bcc0", "#2a4a54", "#d9d5cd", par=0.0, extra=False, things=1.0)
    t.ring(q, 87, 96, "frame", "#cfe0e0", "#cfe0e0", "#67a5a9", 0.3, 0.2)
    # the block of brick and green glass at the bridge, the stepped house beside it, a low brick one with grass on its roof
    up(_outline([(-118, -290), (-80, -238), (-122, -208), (-162, -262)]), 39, "frame", "#96645c", "#2f7a70", "#7f8388", trim="#8f5a54", par=1.2, things=1.3)
    up(_outline([(-165, -204), (-139, -226), (-102, -192), (-126, -160)]), 41, "bands", "#8d9cab", "#506a83", "#93989e", par=1.0, things=1.2)
    up(_spot(-170, -205, 38, 22, 18), 66, "bands", "#9aa8b6", "#53687d", "#9ea4a8", things=0.4)
    up(_spot(-158, -168, 30, 42, 20), 55, "bands", "#8d9cab", "#506a83", "#b7b4a6", things=0.5)
    up(_spot(-186, -210, -38, 18, 13), 30, "blank", "#8895a3", roof="#dfddd4", things=0)
    q = _outline([(-256, -192), (-218, -226), (-209, -210), (-237, -170)])
    up(q, 27, "brick", "#97695e", "#48545c", "#d9d7cf", things=0)
    t.flat(_inwards(q, 3.2), 27.1, "#93a04a", "city grass")
    # houses at the wharves
    up(_outline([(-24, -334), (6, -348), (30, -316), (0, -298)]), 36, "brick", "#a8695a", "#45525c", "#ecece8", things=1.4)
    up(_outline([(14, -346), (62, -362), (74, -330), (36, -312)]), 26, "brick", "#8f4f44", "#3f4a52", "#5b5f65")
    q = _outline([(66, -367), (69, -351), (84, -349), (90, -362), (87, -373), (81, -379), (74, -379)])
    up(q, 23, "bands", "#c3c2ba", "#5a6770", "#b4b6b5", extra=False, things=0)
    on(_inwards(q, 1.6), 23, 4, "glass", "#aeb8b8", "#6d8790", "#a9aca9")
    up(_outline([(66, -349), (207, -349), (200, -312), (70, -312)]), 34, "stone", "#a98974", "#4a4c50", "#9b948c", trim="#c0a48e", things=0.6)
    for q in ([(69, -347.5), (102, -348), (108, -341), (101, -320), (74, -320)], [(165, -341), (171, -348), (204, -346), (196, -320), (166, -321)]):
        on(_outline(q), 34, 30, "stone", "#a98974", "#4a4c50", "#8c98a8", trim="#c0a48e", things=0.9, par=1.6)
    # green glass leans on the left one and stands on the right one
    more.add([(103, -339, 64), (103, -322, 64), (121, -322, 41), (121, -339, 41), (103, -339, 36), (103, -322, 36)], [(0, 3, 2, 1), (0, 4, 3), (1, 2, 5)], "#a3d3c1")
    for k in range(5):
        more.rod((103, -339 + k * 4.25, 64.2), (121, -339 + k * 4.25, 41.2), 0.16, "#d5dcd4", 4)
    more.box((173, -328, 66.4), (12, 13, 4.8), "#a3d3c1", edge=0.3)
    more.box((136, -349.4, 11), (20, 1.4, 22), "#3b3a3c").round([(10, 0), (10, 1.4)], (136, -350.3, 20), "#3b3a3c", (90, 0, 0), 24, False)  # the arch
    more.round([(14, 0), (14, 5), (13.4, 5.4), (12.4, 9.5), (8.2, 13.5), (0, 15.5)], (137, -336, 34), "#a3d3c1", None, 32).round([(1.6, 0), (1.6, 3), (0, 5)], (137, -336, 49), "#d5dcd4", None, 12)
    for x in (118, 156):
        more.box((x, -335, 36.5), (20, 13, 5), "#a3d3c1")
    for q in ([(145, -352), (169, -352), (177, -416), (155, -418)], [(188, -350), (209, -345), (234, -418), (215, -428)]):  # the two long houses on the piers
        q = _outline(q)
        up(q, 24, "flats", "#a99a86", "#59646a", "#8e8a80", trim="#c9bca8", things=0)
        u, w, long, wide, mid = _lying(q)
        r = _spot(*mid, math.degrees(math.atan2(u[1], u[0])), long * 0.97, wide * 0.86)
        t.gable(r, 24.6, 7.5, "#77756c", "#a99a86")
        for k in range(9):
            for s in (-1, 1):
                c = mid + u * long * (k - 4) / 9.6 + w * s * wide * 0.26
                t.sow("dormer", *c, 26.0, math.degrees(math.atan2(u[1], u[0])) + (180 if s > 0 else 0), 1.5)
    # two white towers of flats on the quay
    for x, y, turn, h, a, b in ((265, -331, 11, 122, 34, 26), (316, -388, 13, 135, 22, 25)):
        q = _spot(x, y, turn, a, b)
        up(q, h, "flats", "#eceeec", "#4c5963", "#e4e4e0", par=1.4, things=0.4)
        for c in _spot(x, y, turn, a - 2, b - 2):  # strong corners
            t.house(_spot(*c, turn, 4, 4), h + 3, "blank", "#eef0ee", roof="#e6e6e2", things=0)
        on(_spot(x, y, turn, a * 0.62, b * 0.6), h, 8, "blank", "#e6e8e6", roof="#d9dad7", things=0.4)
    # the long market hall with two light roofs, a square brick block, the small white house and the white hall on its own pier
    turn, u = 12.0, np.array([math.cos(math.radians(12.0)), math.sin(math.radians(12.0))])
    up(_spot(347, -281, turn, 64, 54), 17, "grid", "#c9cac4", "#5c676d", "#666b73", things=0.3)
    for k, wide in ((19, 16), (-17, 20)):
        c = np.array([347, -281]) + np.array([-u[1], u[0]]) * k
        on(_spot(*c, turn, 65, wide), 17, 4.5, "grid", "#d3d4ce", "#5c676d", "#eceee9", things=0.15)
    up(_outline([(416, -237), (449, -231), (461, -270), (426, -276)]), 34, "grid", "#b29a8c", "#4b5055", "#74777c", things=1.8)
    up(_outline([(366, -331), (379, -325), (394, -351), (373, -357)]), 23, "stone", "#d2d0c9", "#59646c", "#f3f3ef", things=0)
    up(_outline([(400, -406), (445, -395), (453, -426), (411, -438)]), 19, "blank", "#b9b4a8", roof="#f0f0ec", things=1.2)
    for q, z, dip in (([(413, -432), (427, -431), (432, -452), (419, -461), (408, -447)], 8.5, 0), ([(431, -434), (454, -428), (458, -447), (435, -453)], 9, 0), ([(436, -455), (456, -450), (459, -465), (439, -470)], 6, 0),
                      ([(403, -374), (411, -374), (414, -396), (407, -400)], 15, 8), ([(423, -347), (433, -360), (427, -375), (419, -380)], 13, 9), ([(431, -384), (439, -377), (443, -398), (431, -402)], 23, 6)):  # its white roofs, some folded like paper
        q = _outline(q)
        n = len(q)
        i, j, tops = np.arange(n), (np.arange(n) + 1) % n, z - dip * np.arange(n) / n
        more.add(np.concatenate([np.column_stack([q, np.zeros(n)]), np.column_stack([q, tops])]), np.stack([i, j, j + n, i + n], 1), "#c9c9c3").add(np.column_stack([q, tops]), [list(range(n))], "#f1f2ef")
    # west of the bridge: a dark block with grass along its roof, a building site, a blue house with a crane, a bowed one, brick
    q = _outline([(-413, -122), (-373, -50), (-428, -16), (-478, -92)])
    up(q, 33, "works", "#45434a", "#272c33", "#9a9b9a", par=1.2, things=0)
    r = _outline([(-415, -115), (-380.5, -52), (-385.5, -49), (-420, -112)])
    t.flat(r, 33.1, "#7f9a3c", "city grass")
    up(_outline([(-420, -96), (-394, -52), (-428, -30), (-456, -76)]), 38, "blank", "#8c9095", roof="#a9abaa", things=1.6, extra=False)
    more.box((-404, -60, 40), (26, 9, 4.0), "#7b8087", (0, 0, 61))
    up(_outline([(-434, 48), (-409, 55), (-386, 2), (-407, -8)]), 33, "fine", "#8ea3bb", "#4a5f78", "#6d5c50", things=0)
    on(_spot(-411, 24, -66, 34, 20), 33, 5, "ribs", "#6f5a4e", "#2d2a2a", "#7c6a5c")
    up(_outline([(-392, 12), (-378, 33), (-368, 18), (-365, 0), (-372, -20), (-390, -30), (-402, -14)]), 17, "glass", "#8e9db0", "#53687f", "#d6d8d6", things=0.4)
    for k in range(2):  # the crane
        x, y = -396 + 1.6 * k, 40
        more.box((x, y, 32), (0.35, 0.35, 64), "#b0553f").box((x, y + 1.6, 32), (0.35, 0.35, 64), "#b0553f")
    for k in range(16):
        more.rod((-396, 40, 2 + 4 * k), (-394.4, 41.6, 6 + 4 * k), 0.12, "#b0553f", 4)
    more.box((-395, 25, 64.5), (1.3, 62, 1.3), "#b0553f", (0, 0, 12)).box((-398.5, 47, 62.5), (3, 4, 3), "#8f8c86").rod((-395, 40, 64), (-395, 40, 72), 0.3, "#b0553f", 5).rod((-395, 40, 72), (-389, -3, 65), 0.10, "#555555", 4)
    up(_outline([(-362, -45), (-342, -60), (-316, -21), (-341, 7)]), 22, "brick", "#8a6a60", "#3f4850", "#8d8a88", things=0.9)
    up(_outline([(-412, 92), (-368, 78), (-364, 100), (-404, 112)]), 27, "brick", "#a3695a", "#4a545c", "#e4e3de", things=0.8)
    up(_outline([(-482, 114), (-415, 90), (-408, 130), (-479, 150)]), 22, "works", "#8f4a40", "#3f4850", "#6c6f73", things=1.5)
    t.flat(_outline([(-318, -178), (-286, -192), (-262, -176), (-262, -158), (-300, -140)]), 0.14, "#9d9a94")
    site = _outline([(-512, 104), (-486, 112), (-471, 107), (-450, 81), (-436, 51), (-445, 34), (-461, 24), (-490, 26)])
    t.flat(_smoothed(np.vstack([site, site[:1]]), 1)[:-1], 0.16, "#d8c8ac")
    for _ in range(26):  # heaps of earth, stacks, and what stands around
        x, y = t.luck.uniform(-505, -442), t.luck.uniform(30, 106)
        if _holds(_inwards(site, 4), (x, y))[0]:
            r = t.luck.uniform(1.5, 6.0)
            if t.luck.random() < 0.55:
                more.round([(r, 0), (r * 0.72, r * 0.16), (r * 0.25, r * 0.30), (0, r * 0.32)], (x, y, 0.16), t.luck.choice(("#c9b595", "#b8a07c", "#dccdb2", "#a58f70")), None, 9)
            else:
                more.box((x, y, 1.0), (t.luck.uniform(2, 7), 2.3, 1.8), t.luck.choice(("#8a4338", "#c9c7c0", "#4e6a86", "#7d7466", "#b98f4a")), (0, 0, t.luck.uniform(0, 180)))
    up(_round_spot(-381, 60, 17, 20), 8, "stone", "#c08f7f", "#4a4448", "#b3a79b", par=0.4, things=0.5)  # a low round hall
    way = _smoothed([(-430, -190), (-399, -156), (-370, -131), (-344, -94), (-317, -41), (-302, -8)])
    _strip_along(t, way, 7.0, -7.0, 0.05, "#7e8186")
    _strip_along(t, way, 11.0, 7.0, 0.15, "#b9aa98"), _strip_along(t, way, -7.0, -11.0, 0.15, "#b9aa98")
    _road_paint(t, way, 0.0, 0.07)
    # the upper town: a white slab with blue sides, a brown one, glass and white frames, brick with a corner of green glass
    up(_spot(-504, 557, -8, 64, 25), 63, "bands", "#eceff0", "#7fa3bf", "#f1f1ee", par=1.4, things=0.5)
    up(_spot(-481, 601, -10, 42, 30, 7), 62, "bands", "#7d6962", "#3a383c", "#a8a39c", par=1.4)
    up(_outline([(-540, 706), (-514, 668), (-481, 668), (-490, 713), (-519, 727)]), 35, "stone", "#b9ab8e", "#4a5054", "#c3b79c")
    q = _spot(-458, 685, 6, 17, 38)
    up(q, 66, "glass", "#a9bdc0", "#46717a", "#c9d2d3", par=0.0, things=0, extra=False)
    slant(q, 66, 2, 8, "#b9c6c9", "#557d85")
    up(_spot(-466, 776, 0, 30, 44), 62, "glass", "#a9bdc0", "#417079", "#dfe5e4", things=0.6)
    on(_spot(-466, 768, 0, 24, 22), 62, 12, "frame", "#cfdcdc", "#4d8087", "#e6eae8")
    up(_spot(-415, 665, -14, 40, 24), 80, "frame", "#e9eeef", "#6d8896", "#dfe3e2", par=0.0, things=0.6)
    up(_spot(-397, 640, -14, 26, 20), 60, "frame", "#e2e8ea", "#5f7f92", "#e9ebe9", things=0.4)
    up(_outline([(-393, 584), (-357, 566), (-346, 643), (-368, 655)]), 65, "frame", "#b9c5ce", "#4d667d", "#dfe7e4", par=1.0, things=1.0)
    up(_spot(-369, 566, -6, 33, 26), 60, "brick", "#86605a", "#41444c", "#9a8a84", things=0.7)
    up(_spot(-562, 377, -30, 41, 27), 54, "brick", "#a8705f", "#44525a", "#e3e2dd", things=0.8)
    up(_outline([(-563, 362), (-549, 354), (-542, 366), (-556, 374)]), 56, "glass", "#7fa09c", "#3f7a72", "#9fb4b0", things=0, extra=False)
    up(_spot(-522, 397, -8, 28, 48), 42, "grid", "#a9a395", "#474c52", "#b8b5ab", things=1.4)
    up(_spot(-493, 495, -21, 23, 42), 30, "stone", "#b5a98f", "#4b4e50", "#b9ad95")
    for q in ([(-425, 742), (-399, 728), (-352, 866), (-384, 880)], [(-352, 866), (-300, 858), (-296, 832), (-364, 834)]):  # a long hotel of brick around a yard
        up(_outline(q), 30, "brick", "#a35c50", "#4a5258", "#f1f0ec", par=1.4, things=1.0)
    # green glass at the park, each with its top cut askew, and the long grey block of flats
    for x, y, turn, a, b, h, tone, top, rise in ((45, 372, 40, 58, 38, 146, "#416672", "#7f95a0", 22), (-273, 628, -8, 48, 44, 76, "#3a666c", "#6f8794", 14), (-203, 626, -10, 28, 34, 62, "#35595f", "#62808a", 13)):
        q = _spot(x, y, turn, a, b)
        up(q, h, "glass", "#8a9ca2", tone, "#7b8a8f", par=0.0, things=0, extra=False)
        slant(q, h, 1.0, rise, "#8b9aa2", top)
    up(_spot(-107, 657, -21, 71, 27), 46, "ribs", "#a59c92", "#5a5558", "#807d7c", things=1.2)
    # across the water: a court house bent around a garden, a tall white house, a low one in stripes, brown ones behind
    bow = [(-51, -636), (-51, -624), (-71, -618), (-89, -609), (-99, -592), (-101, -569), (-93, -552), (-80, -542)]
    up(_outline([(-72, -534), (-106, -507), (-137, -556), (-146, -574), (-127, -602), (-135, -622), (-146, -638), *bow]), 39, "brick", "#a25f50", "#4b5a60", "#b3a899", things=0.5)
    a = _smoothed(bow, 2)
    on(_outline([*_beside_line(a, -3.2), *a[::-1]]), 0, 37, "glass", "#6f8585", "#3c5a5c", "#a9b0ab")
    more.round([(12.5, 0), (12.5, 2.4), (11.6, 2.8), (8.6, 3.2), (0, 4.4)], (-120, -588, 39), "#8fc2b8", None, 32)
    for k in range(16):
        c, s_ = math.cos(k * math.tau / 16), math.sin(k * math.tau / 16)
        more.box((-120 + 11.6 * c, -588 + 11.6 * s_, 41.5), (0.7, 0.7, 3.4), "#d9d3c6")
    up(_outline([(-216, -538), (-201, -527), (-154, -551), (-167, -566), (-182, -587), (-200, -583), (-185, -557)]), 80, "bands", "#e6e9ea", "#3f4c58", "#f1f1ee", things=1.4)
    up(_outline([(-191, -493), (-181, -479), (-138, -500), (-147, -514)]), 27, "bands", "#53575d", "#2b333c", "#f1efea", things=1.4)
    up(_outline([(-284, -508), (-277, -473), (-248, -487), (-262, -518)]), 34, "brick", "#8f6355", "#434a50", "#b7aa96", things=1.4)
    up(_outline([(-234, -598), (-214, -574), (-176, -596), (-196, -628)]), 40, "ribs", "#c9ccc9", "#4a5660", "#ecece8", things=1.6)
    # at the upper left: two long blocks of flats, a hall under light strips, another with a tan roof, a rose one
    for q in ([(-735, 736), (-691, 723), (-693, 746), (-733, 754)], [(-693, 751), (-678, 729), (-668, 769), (-682, 783)]):
        up(_outline(q), 43, "flats", "#b9babb", "#4a525b", "#efefec", things=0.6)
    q = _outline([(-610, 692), (-558, 680), (-552, 734), (-601, 741)])
    up(q, 14, "works", "#5d626b", "#363d45", "#8d9298", things=0)
    u, w, long, wide, mid = _lying(q)
    for k in range(5):
        c = mid + w * (k - 2) * wide / 5.6
        t.flat(_outline([c + u * i * long * 0.42 + w * j * 2.2 for i, j in ((-1, -1), (1, -1), (1, 1), (-1, 1))]), 14.1, "#cfd3d6" if k % 2 else "#a9aeb3", "city roof")
    up(_outline([(-630, 639), (-617, 629), (-572, 659), (-546, 674), (-560, 689), (-583, 674)]), 16, "blank", "#7a8492", roof="#c3a37c", things=0.3)
    up(_outline([(-608, 846), (-584, 786), (-557, 781), (-574, 846)]), 34, "brick", "#94706a", "#414950", "#e2dfd8", things=1.2)
    return _Kept(taken)


# Roads that part, and iron tracks, where the town ends at the upper left: (line, metres to each side, colour)
_JUNCTION = [([(-900, 700), (-798, 846), (-788, 911), (-783, 984), (-778, 1090), (-790, 1300)], 13.0, "#8d7968"), ([(-1000, 940), (-824, 955), (-786, 961), (-760, 984), (-757, 1045), (-762, 1300)], 11.0, "#b9b4aa"), ([(-786, 961), (-760, 911), (-727, 874), (-684, 824), (-648, 805), (-615, 806)], 9.5, "#a9a69f"),
             ([(-900, 800), (-764, 800), (-706, 806), (-684, 824)], 7.0, "#8f8f91")]


def _harbour_town(t, trees, cars, boats):
    """The made-up city: land, green ways, streets, quarters, wharves and what floats there."""
    luck, taken = t.luck, _landmarks(t)
    for line, half, tone in _JUNCTION:
        line = _smoothed(line)
        z = 1.2 if tone == "#b9b4aa" else 0.1
        _strip_along(t, line, half, -half, z, tone)
        if tone == "#8d7968":
            for off in (-9.0, -3.2, 3.2, 9.0):
                _strip_along(t, line, off + 1.5, off - 1.5, 0.16, "#5b4d43"), _strip_along(t, line, off + 0.75, off + 0.6, 0.3, "#b8b4ae"), _strip_along(t, line, off - 0.6, off - 0.75, 0.3, "#b8b4ae")
        else:
            _road_paint(t, line, 0.0, z + 0.03)
            for side in (-1, 1):
                for x, y, a in _walked(_beside_line(line, side * half * 0.5), 14.0, 4.0):
                    if luck.random() < 0.5 * cars:
                        t.sow(luck.choice(("car", "car 2", "van", "truck")), x, y, z, a + (90 if side > 0 else -90), 1.0)
        l, r = _beside_line(line, half + 3), _beside_line(line, -half - 3)
        taken = _Kept([*taken.all, *(_outline([l[i], l[i + 1], r[i + 1], r[i]]) for i in range(len(line) - 1))])
    small = _outline([(-679, 770), (-670, 797), (-648, 800), (-628, 795), (-617, 760), (-635, 746), (-666, 754)])
    t.taken = taken = _Kept([*taken.all, small])
    north, south = np.array(_NORTH_SHORE, float), np.array(_SOUTH_SHORE, float)
    t.flat(_outline([*north, (1300, 1500), (-1300, 1500)]), 0.0, "#68696d").flat(_outline([*south, (-1300, -1100)]), 0.0, "#68696d")
    _quay(t, north), _quay(t, south)
    for line in (north, south):  # a walk along the water
        _strip_along(t, line, 9.0, 1.1, 0.10, "#b4a99b")
        for x, y, a in _walked(_beside_line(line, 7.5), 11.0, 6.0):
            if luck.random() < 0.55 * trees:
                t.sow("tree %d" % luck.choice((1, 3, 5)), x, y, 0.1, luck.uniform(0, 360), luck.uniform(0.55, 0.85))
    quarters = [  # outline, then what is built there
        ([(-1000, 350), (-590, 354), (-600, 560), (-1000, 560)], dict(high=(15, 40), grid=(160, 44, 90), street=10, green=0.45)), ([(-582, 354), (-455, 362), (-376, 344), (-336, 352), (-326, 560), (-592, 560)], dict(high=(17, 46), street=10, skew=8.0, green=0.3)),
        ([(-1000, 574), (-605, 574), (-620, 790), (-1000, 790)], dict(high=(14, 42), street=11, skew=9.0, green=0.8)), ([(-590, 574), (-325, 574), (-314, 780), (-606, 790)], dict(high=(20, 62), lot=1300, street=11, skew=8.0, green=0.45)),
        ([(-1100, 804), (-625, 804), (-610, 1300), (-1100, 1300)], dict(kind="village", big=5200, street=12, green=1.0)), ([(-608, 802), (-312, 794), (-355, 1300), (-594, 1300)], dict(high=(24, 70), lot=1500, big=6500, green=0.6)),
        ([(-360, 345), (-312, 282), (-258, 204), (-212, 102), (-204, 335)], dict(high=(18, 46), green=0.25)),
        ([(-188, 112), (-172, 20), (-88, -92), (-22, -180), (30, -204), (78, -214), (100, -150), (58, -40), (20, 90), (10, 335), (-192, 335)], dict(high=(18, 48), grid=(47, 44, 64), street=8.5, green=0.2)),
        ([(94, -216), (205, -222), (335, -192), (478, -148), (478, -42), (330, -28), (200, 0), (74, -36), (116, -150)], dict(high=(18, 42), grid=(41, 42, 56), street=8.5, green=0.3)),
        ([(70, -20), (200, 15), (330, -13), (480, -27), (480, 335), (24, 335), (34, 95)], dict(high=(18, 52), street=9.5, big=3600, skew=9.0, green=0.25)),
        ([(494, -144), (900, -96), (900, 335), (494, 335)], dict(high=(16, 60), green=0.25)),
        ([(-318, 350), (128, 350), (128, 538), (50, 532), (-64, 570), (-234, 680), (-306, 764)], dict(high=(17, 50), grid=(135, 46, 70), street=8.5, green=0.25)),
        ([(140, 350), (900, 350), (900, 690), (470, 700), (268, 636), (220, 574), (140, 540)], dict(high=(17, 48), street=11, lot=1300, green=0.4)),
        ([(268, 662), (318, 690), (300, 1300), (54, 1300), (90, 1048), (166, 820), (220, 716)], dict(kind="rows", high=(10.5, 15), grid=(110, 36, 150), street=9, green=1.5)),
        ([(328, 694), (470, 714), (900, 706), (900, 1300), (310, 1300)], dict(kind="rows", high=(10.5, 15), grid=(95, 36, 160), street=9, green=1.5)),
        ([(-1000, 312), (-592, 310), (-455, 316), (-386, 288), (-346, 244), (-318, 196), (-336, 130), (-420, 100), (-1000, 98)], dict(high=(17, 28), look="works", lot=1500, grid=(38, 34, 105), street=11, green=0.2, free=0.05)),
        ([(-1000, 60), (-520, 20), (-486, -60), (-500, -150), (-640, -112), (-1000, -20)], dict(high=(14, 34), lot=2600, big=9000, green=0.3, free=0.12)),
        ([(500, -196), (900, -146), (900, -318), (700, -298), (560, -308), (500, -290)], dict(high=(14, 46), lot=1200, green=0.4)),
        ([(-1000, -190), (-640, -278), (-480, -312), (-334, -362), (-312, -400), (-302, -462), (-262, -472), (-246, -492), (-300, -620), (-420, -1100), (-1000, -1100)], dict(high=(15, 38), lot=1300, green=0.4)),
        ([(-236, -478), (-196, -476), (-120, -512), (-152, -580), (-134, -612), (-152, -660), (-90, -660), (-90, -1100), (-400, -1100), (-290, -624), (-236, -500)], dict(high=(16, 40), lot=1500, green=0.3))]
    for outline, how in quarters:
        _quarter(t, outline, taken=taken, cars=cars, **{**how, "green": how["green"] * trees})
    _green_way(t, _smoothed(_GREEN_WAY), 62, trees, cars)
    _green_way(t, _smoothed(_AVENUE), 44, trees * 1.2, cars, lanes=2)
    _city_park(t, trees, cars)
    # squares and ways at the wharves
    for k, (q, tone, many, stalls) in enumerate((([(-295, 68), (-263, 88), (-234, 116), (-208, 68), (-214, 31), (-218, 20), (-224, -1), (-255, 23), (-280, 39)], "#a39d95", 0.15, 0.2), ([(-251, 64), (-233, 78), (-218, 51), (-219, 26), (-227, 2), (-255, 26)], "#b8a493", 0.2, 0.3),
                                                 ([(-282, -203), (-254, -186), (-224, -219), (-203, -213), (-168, -247), (-150, -276), (-152, -284), (-200, -265), (-245, -245), (-244, -237)], "#ad7f74", 0.35, 0.3), ([(-184, -260), (-172, -249), (-162, -262), (-171, -273)], "#c9beb2", 0.2, 0.0),
                                                 ([(20, -300), (420, -258), (478, -300), (446, -312), (424, -297), (364, -335), (330, -350), (262, -368), (219, -362), (180, -350), (98, -359), (62, -371), (24, -356)], "#a98b80", 0.9, 0.7), ([(222, -372), (264, -394), (333, -398), (326, -354), (240, -352)], "#b48c7e", 0.4, 1.3),
                                                 ([(384, -302), (420, -290), (446, -312), (452, -400), (402, -404), (396, -356)], "#a3736a", 0.3, 0.8),
                                                 ([(-470, -168), (-404, -188), (-345, -202), (-300, -207), (-272, -192), (-300, -178), (-352, -166), (-404, -160)], "#8f8b86", 1.1, 0.0), ([(-168, -92), (-146, -84), (-135, -118), (-132, -150), (-160, -140), (-196, -108)], "#a09a92", 0.8, 0.0))):
        _square(t, q, 0.125 + 0.018 * k, tone, many * trees, stalls)
    t.flat(small, 0.2, "#668a3c", "city grass").flat(_round_spot(-651, 760, 6, 12), 0.27, "#6fb4d8")
    for x, y, r in ((-668, 790, 8), (-640, 792, 7), (-625, 770, 7), (-645, 748, 6), (-672, 768, 7), (-655, 780, 8), (-632, 780, 6), (-715, 920, 9), (-689, 911, 9), (-678, 940, 8), (-716, 874, 7), (-694, 854, 7), (-675, 830, 7), (-705, 932, 8), (-700, 895, 7)):
        t.sow("tree %d" % luck.choice((0, 1, 4)), x, y, 0.1, luck.uniform(0, 360), r / 6.0)
    # the lawns at the bridge and a round shelter, and a house with a ridge on the way to the avenue
    for q, tone in (([(-263, -215), (-248, -207), (-234, -226), (-237, -230)], "#5f8a3a"), ([(-215, -245), (-207, -241), (-176, -249), (-182, -258), (-198, -257)], "#6c8f3f"), ([(-224, -1), (-218, 20), (-190, -16), (-191, -35), (-198, -41), (-211, -21)], "#4c7433")):
        q = _outline(q)
        t.flat(_smoothed(np.vstack([q, q[:1]]), 1)[:-1], 0.27, tone, "city grass")
        for x, y, _ in _walked(np.vstack([q, q[:1]]), 9.0, 3.0):
            if luck.random() < 0.45 * trees:
                t.sow(luck.choice(("tree 1", "tree 3", "tree 5", "bush 0")), x, y, 0.2, luck.uniform(0, 360), luck.uniform(0.6, 0.95))
    t.more.round([(5.2, 0), (5.2, 0.3), (4.0, 1.4), (1.2, 2.2), (0, 2.4)], (-224, -241, 3.0), "#6f9c98", None, 20, False)
    for k in range(8):
        t.more.rod((-224 + 4.4 * math.cos(k * 0.785), -241 + 4.4 * math.sin(k * 0.785), 0.2), (-224 + 4.4 * math.cos(k * 0.785), -241 + 4.4 * math.sin(k * 0.785), 3.2), 0.16, "#dcdad2", 5)
    q = _outline([(-185, -46), (-180, -25), (-140, -64), (-163, -73)])
    t.house(q, 9, "ribs", "#7f838a", "#454e58", things=0, extra=False)
    t.gable(q, 9.4, 5.0, "#c3c7ca", "#8d9095")
    way = _smoothed([(-236, 96), (-204, 39), (-163, -9), (-118, -53), (-96, -82)])
    _strip_along(t, way, 10.5, -10.5, 0.24, "#99948c"), _strip_along(t, way, 0.8, -0.8, 0.30, "#b9b3a8")
    for off in (-5.4, 5.4):
        _road_paint(t, way, off, 0.27)
        for x, y, a in _walked(_beside_line(way, off * 0.62), 13.0, 5.0):
            if luck.random() < 0.55 * cars:
                t.sow(luck.choice(("car", "car 2", "van")), x, y, 0.25, a + (90 if off > 0 else -90), 1.0)
    for q in ([(232, -300), (250, -338), (228, -366), (212, -350), (214, -300)], [(276, -352), (300, -362), (296, -340)], [(382, -249), (395, -231), (409, -252), (410, -273), (398, -291), (385, -270)], [(-291, -433), (-303, -389), (-281, -399), (-256, -413), (-214, -437), (-217, -462), (-248, -455), (-274, -457)], [(-34, -214), (-60, -244), (-34, -268), (0, -262), (10, -240)], [(-336, -112), (-300, -124), (-262, -150), (-290, -186), (-352, -170)], [(-74, -541), (-54, -556), (-42, -576), (-38, -612), (-62, -606), (-79, -590), (-87, -571)]):
        q = _outline(q)
        t.flat(q, 0.34, "#5d8439", "city grass")
        _grove(t, q, 60, trees, [(222, -338, 15), (-229, -453, 14), (-271, -446, 16)], 1.25, heaps=0.5)
    t.flat(_round_spot(222, -332, 7, 16), 0.42, "#5fb7bd", "city ground").flat(_round_spot(-229, -447, 12, 20), 0.38, "#c9bba6", "city ground").flat(_round_spot(-229, -447, 8, 16), 0.42, "#6fb4d8", "city ground").flat(_round_spot(-272, -440, 10, 18), 0.42, "#d9a878", "city ground")  # pools in gardens, and a sand field
    _bridges(t, cars)
    _wharves(t, boats)


def _square(t, outline, z=0.12, tone="#a88a7e", trees=1.0, stalls=0.0, band=13.0, lighter=1.22):
    """A paved place: bands of lighter stone, round and long beds with trees in them, lamps, and stalls under sunshades."""
    luck, q = t.luck, _outline(outline)
    u, w, long, wide, mid = _lying(q)
    t.flat(q, z, tone)
    pale = tuple(v * lighter for v in rgb(tone)[:3])
    for way, across, size in ((w, u, long), (u, w, wide)):
        for k in range(int(size / band) + 1):
            for a, b in _across(q, mid + across * ((k + 0.5) * band - size / 2), way):
                if math.dist(a, b) > 6:
                    _strip_along(t, [a, b], 0.55, -0.55, z + 0.012, pale)
    inner, free = _inwards(q, 5.0), getattr(t, "taken", _Kept())
    if inner is None:
        return
    lo, hi = inner.min(0), inner.max(0)
    for _ in range(int(_ground_size(q) / 230 * max(trees, stalls))):
        c = np.array([luck.uniform(lo[0], hi[0]), luck.uniform(lo[1], hi[1])])
        if not _holds(inner, c)[0] or free.near(_round_spot(*c, 3.0, 8), 1.0):
            continue
        r = luck.random()
        if r < 0.55 * trees:
            if luck.random() < 0.5:
                t.flat(_round_spot(*c, luck.uniform(2.0, 4.0), 14), z + 0.05, luck.choice(("#5f8238", "#6d8d42", "#54742f")), "city grass")
            t.sow("tree %d" % luck.choice((0, 1, 3, 4, 5)), *c, z, luck.uniform(0, 360), luck.uniform(0.7, 1.25))
        elif r < 0.55 * trees + 0.35 * stalls:
            for _ in range(luck.randint(1, 4)):
                t.sow(luck.choice(("sunshade", "sunshade 2", "sunshade 3")), c[0] + luck.uniform(-5, 5), c[1] + luck.uniform(-5, 5), z, luck.uniform(0, 90), luck.uniform(1.0, 1.5))
        elif r < 0.9:
            t.sow("street lamp", *c, z, luck.uniform(0, 360), 0.8)


def _grove(t, q, each, trees=1.0, keep=(), big=1.0, kinds=(0, 1, 2, 3, 4, 5), heaps=0.0):
    """Trees within an outline, one on every `each` square metres. keep: lines (points, metres), round places (x, y, r) and outlines left free.
    heaps: the share of trees whose crowns grow into those of a neighbour."""
    luck = t.luck
    lo, hi = q.min(0), q.max(0)
    n = int((hi - lo).prod() / each * trees)
    p = []
    for _ in range(n):
        if p and luck.random() < heaps:
            (x, y), a, r = luck.choice(p[-9:]), luck.uniform(0, math.tau), luck.uniform(4.2, 7.4) * big
            p.append((x + r * math.cos(a), y + r * math.sin(a)))
        else:
            p.append((luck.uniform(lo[0], hi[0]), luck.uniform(lo[1], hi[1])))
    p = np.array(p).reshape(-1, 2)
    ok = _holds(q, p)
    for o in getattr(t, "taken", _Kept()).near(q, 0.0):
        ok &= ~_holds(o if _inwards(o, -3.0) is None else _inwards(o, -3.0), p)
    for o in (k for k in keep if isinstance(k, np.ndarray)):
        ok &= ~_holds(o, p)
    keep = [k for k in keep if not isinstance(k, np.ndarray)]
    for line, far in (k for k in keep if len(k) == 2):
        a = np.array(line, float)
        d = np.diff(a, axis=0)
        for i in range(len(d)):
            s = np.clip(((p - a[i]) @ d[i]) / (d[i] @ d[i]), 0, 1)
            ok &= np.hypot(*(a[i] + d[i] * s[:, None] - p).T) > far
    for x, y, r in (k for k in keep if len(k) == 3):
        ok &= np.hypot(p[:, 0] - x, p[:, 1] - y) > r
    for x, y in p[ok]:
        t.sow("tree %d" % luck.choice(kinds), x, y, 0.1, luck.uniform(0, 360), luck.uniform(0.72, 1.22) * big)


def _green_way(t, line, wide, trees, cars, lanes=2):
    """A broad street with a strip of gardens in its middle: walks, beds, trees, and lanes on both sides."""
    luck, half, road = t.luck, wide / 2, 3.4 * lanes + 0.8
    inner = half - 3.2 - road
    for s in (-1, 1):
        _strip_along(t, line, max(s * half, s * (half - 3.2)), min(s * half, s * (half - 3.2)), 0.12, "#aaa7a1")
        _road_paint(t, line, s * (inner + 3.4), 0.03)
        _road_paint(t, line, s * (inner + road - 0.5), 0.03, 0.14, 0)
    _strip_along(t, line, inner, -inner, 0.16, "#b7a593")
    pieces = _walked(line, 1.0)
    x = 6.0
    while x < len(pieces) - 60:  # gardens with gaps where streets cross
        l = luck.uniform(50, 100)
        part = np.array([q[:2] for q in pieces[int(x):int(min(x + l, len(pieces) - 2)):4]])
        if len(part) > 4:
            k, w = np.linspace(0, 1, len(part)), inner - 1.0
            ends = np.minimum(1, np.minimum(k, 1 - k) * 7) ** 0.5  # beds are round at their ends, and a way winds between them
            sway = 0.30 * w * np.sin(k * luck.uniform(4, 9) + luck.uniform(0, 6))
            for a, b in ((sway + 1.5, w), (-w, sway - 1.5)):
                a, b = (a + b) / 2 - (b - a) / 2 * ends, (a + b) / 2 + (b - a) / 2 * ends
                _strip_along(t, part, b, a, 0.22, luck.choice(("#4f7431", "#5a7f38", "#466a2e", "#7c7a4c")), "city grass")
            for x_, y_, a in _walked(part, 5.2, 2.0):
                n = np.array([-math.sin(math.radians(a)), math.cos(math.radians(a))])
                for s in (-1, 1):
                    if luck.random() < 0.80 * trees:
                        c = np.array([x_, y_]) + n * s * (luck.uniform(0.62, 0.98) if luck.random() < 0.6 else luck.uniform(0.15, 0.6)) * inner
                        t.sow(luck.choice(("tree 0", "tree 1", "tree 4", "tree 2", "tree 3", "tree 5", "bush 0")), *c, 0.1, luck.uniform(0, 360), luck.uniform(0.95, 1.5))
        x += l + luck.uniform(12, 20)
    for s in (-1, 1):
        for lane in range(lanes):
            for x_, y_, a in _walked(_beside_line(line, s * (inner + 0.4 + 3.4 * (lane + 0.5))), 9.0, luck.uniform(0, 9)):
                if luck.random() < 0.42 * cars:
                    t.sow(luck.choices(("car", "car 2", "van", "truck", "bus"), (10, 8, 2, 1.5, 1))[0], x_, y_, 0.02, a + (90 if s > 0 else -90) + 0.0, 1.0)
        for x_, y_, a in _walked(_beside_line(line, s * (half - 2.6)), 30.0, 9.0):
            t.sow("street lamp", x_, y_, 0.1, a + (0 if s > 0 else 180), 1.0)


def _city_park(t, trees, cars):
    """Lawns, winding ways, a pond, a ball field, a sand field, and a few hundred trees."""
    luck, q = t.luck, _outline(_PARK)
    _strip_along(t, _smoothed(_PARK_ROAD, 1), 8.0, -8.0, 0.02, "#6f7073")
    _road_paint(t, _smoothed(_PARK_ROAD, 1), 0.0, 0.04, 0.2, 3.0, 5.0)
    for s in (-1, 1):
        for x, y, a in _walked(_beside_line(_smoothed(_PARK_ROAD, 1), s * 3.4), 11.0, 3.0):
            if luck.random() < 0.40 * cars:
                t.sow(luck.choice(("car", "car", "car 2", "van")), x, y, 0.04, a + (90 if s > 0 else -90), 1.0)
        for x, y, a in _walked(_beside_line(_smoothed(_PARK_ROAD, 1), s * 6.8), 6.4, 1.0):
            if luck.random() < 0.6 * cars:
                t.sow(luck.choice(("car", "car", "car 2")), x, y, 0.04, a + (90 if s > 0 else -90), 1.0)
    t.flat(q, 0.12, "#5f8238", "city grass")
    ways = [_smoothed(w) for w in _PARK_WAYS]
    for w in ways:
        _strip_along(t, w, 2.6, -2.6, 0.20, "#c6b79e")
    _strip_along(t, _smoothed(q, 1), 6.5, 2.0, 0.17, "#b9ab95")
    lawns = [_outline(o) for o in ([(-73, 908), (-56, 946), (9, 966), (62, 978), (74, 961), (86, 900), (9, 863), (-63, 863)], [(-251, 885), (-196, 905), (-131, 917), (-79, 908), (-79, 863), (-91, 835), (-128, 819), (-152, 813), (-193, 824), (-229, 841)],
                                   [(62, 652), (109, 667), (122, 642), (90, 618), (42, 613)], [(115, 708), (141, 728), (177, 682), (148, 655), (114, 667)], [(33, 594), (102, 623), (190, 636), (165, 599), (95, 575), (48, 572)])]
    for o, tone in zip(lawns, ("#878c44", "#66803a", "#607b37", "#648038", "#5b7834")):
        t.flat(o, 0.15, tone, "city grass")
    sand = [_outline(o) for o in ([(-232, 857), (-223, 868), (-206, 868), (-190, 860), (-190, 846), (-206, 838), (-223, 841)], [(-112, 863), (-97, 871), (-89, 860), (-100, 854)], [(49, 838), (65, 830), (90, 786), (93, 754), (76, 739), (57, 741), (55, 770), (59, 800)])]
    for o, tone in zip(sand, ("#f0bd8a", "#ecc09a", "#f4e6cc")):
        t.flat(_smoothed(o, 1)[:-1], 0.21, tone)
    t.flat(_outline([(-183, 805), (-155, 810), (-148, 794), (-179, 783)]), 0.21, "#93808f").flat(_outline([(-172, 803), (-160, 805), (-156, 796), (-169, 792)]), 0.23, "#b06a72")
    place, pond = _outline([(-142, 786), (-119, 808), (-89, 819), (-66, 841), (-55, 813), (-56, 773), (-90, 746), (-129, 754)]), _outline([(-255, 1046), (-165, 1040), (-177, 1008), (-201, 1021), (-217, 984), (-246, 990)])
    t.flat(pond, 0.20, "#2f4a46", "city water").flat(_round_spot(-92, 928, 15, 18), 0.22, "#b9ab98")
    for a, b in (((-140, 772), (-60, 800)), ((-128, 800), (-70, 758)), ((-100, 750), (-94, 818))):  # ways that cross between small lawns
        _strip_along(t, [a, b], 2.0, -2.0, 0.21, "#c4a894")
    free = [(w, 4.0) for w in ways] + [_inwards(o, 3) for o in lawns] + [_inwards(o, -5) + (0, d) for o in sand for d in (0, -13)] + [_inwards(pond, -5), _inwards(place, 6), (-165, 797, 18), (-92, 928, 18)]
    _grove(t, _inwards(q, 5), 84, trees, free, 1.40, heaps=0.62)
    for o, n in zip((*lawns, place), (5, 9, 6, 6, 9, 10)):  # single trees on the lawns
        lo, hi = o.min(0), o.max(0)
        for _ in range(int(n * trees)):
            c = np.array([luck.uniform(lo[0], hi[0]), luck.uniform(lo[1], hi[1])])
            if _holds(o, c)[0] and math.dist(c, (-210, 854)) > 36:
                t.sow("tree %d" % luck.randrange(6), *c, 0.1, luck.uniform(0, 360), luck.uniform(0.9, 1.4))
    for w in ways:  # rows along the ways
        for s in (-1, 1):
            for x, y, _ in _walked(_beside_line(w, s * 6.5), 12.5, 5.0):
                if luck.random() < 0.45 * trees and _holds(q, (x, y))[0]:
                    t.sow("tree %d" % luck.choice((0, 1, 4)), x, y, 0.1, luck.uniform(0, 360), luck.uniform(0.85, 1.2))
    # a small white church at its lower edge, with a pointed tower
    t.house(_spot(48, 536, 20, 16, 26), 11, "brick", "#a8665a", roof="#5c6066", things=0, extra=False)
    t.gable(_spot(48, 536, 20, 16, 26), 11.5, 6, "#5c6066", "#a8665a")
    t.house(_spot(43, 550, 20, 7, 7), 27, "blank", "#eceae4", roof="#e4e2dc", things=0)
    t.more.round([(4.4, 0), (0.1, 19), (0, 19)], (43, 550, 27.5), "#efeee9", None, 8, False)


def _bridges(t, cars):
    """The broad low bridge with its light deck, and the old one with iron over its middle and a red boat house beside it."""
    luck, more = t.luck, t.more
    line = _smoothed([(-262, -560), (-203, -462), (-150, -386), (-98, -308), (-52, -270), (-22, -230)], 2)
    s = np.concatenate([[0], np.cumsum(np.hypot(*np.diff(line, axis=0).T))])
    rise = 0.6 + 5.4 * np.sin(np.clip((s - 60) / (s[-1] - 130), 0, 1) * math.pi) ** 0.7
    for a, b, z, tone in ((15.5, 11.5, 0.22, "#c9c1b4"), (-11.5, -15.5, 0.22, "#c9c1b4"), (11.5, -11.5, 0.0, "#b3aca3")):
        _strip_along(t, line, a, b, rise + z, tone)
    for x in (-7.6, -3.8, 3.8, 7.6):
        p = t.ribbons["city ground"]
        for x_, y_, a in _walked(_beside_line(line, x), 9.0, 3.0):
            i = int(np.argmin(np.hypot(line[:, 0] - x_, line[:, 1] - y_)))
            c, u, w = np.array([x_, y_]), np.array([math.cos(math.radians(a)), math.sin(math.radians(a))]) * 1.6, np.array([-math.sin(math.radians(a)), math.cos(math.radians(a))]) * 0.13
            p.add(np.column_stack([[c - u - w, c + u - w, c + u + w, c - u + w], np.full(4, rise[i] + 0.10)]), np.array([(0, 1, 2, 3)]), "city ground", tint=np.tile(_tone("#efece2"), (4, 1)), place=np.zeros((4, 3)))
            if luck.random() < 0.45 * cars:
                t.sow(luck.choices(("car", "car 2", "van", "truck", "bus"), (10, 8, 2, 2, 1))[0], x_, y_, rise[i] + 0.03, a + (90 if x > 0 else -90), 1.0)
    _strip_along(t, line, 0.5, -0.5, rise + 0.7, "#bdb5a9")
    for side in (15.5, -15.5):  # the edge beams and their railings
        q, n = _beside_line(line, side), len(line)
        i = np.arange(n - 1)
        for lo, hi, tone in ((-1.9, 0.3, "#a79f92"), (0.3, 1.25, "#8d877d")):
            more.add(np.concatenate([np.column_stack([q, rise + lo]), np.column_stack([q, rise + hi])]), np.stack([i, i + 1, i + 1 + n, i + n], 1), tone)
        for x_, y_, a in _walked(q, 22.0, 6.0):
            k = int(np.argmin(np.hypot(line[:, 0] - x_, line[:, 1] - y_)))
            t.sow("street lamp", x_, y_, rise[k] + 0.2, a + (0 if side > 0 else 180), 1.05)
    for x_, y_, a in _walked(line, 24.0, 86.0):
        if -470 < y_ < -300:
            k = int(np.argmin(np.hypot(line[:, 0] - x_, line[:, 1] - y_)))
            more.box((x_, y_, (rise[k] - 5.2) / 2), (2.4, 30, rise[k] + 1.4), "#8c857a", (0, 0, a)).box((x_, y_, -1.7), (4.6, 35, 1.6), "#6f6558", (0, 0, a))
    # the old one
    a, b = np.array([-372, -372.0]), np.array([-301, -205.0])
    line = np.array([a, b])
    _strip_along(t, line, 8.5, -8.5, 1.3, "#b0a596")
    _road_paint(t, line, 0.0, 1.36, 0.2, 2.4, 4.0)
    d = (b - a) / math.dist(a, b)
    n, turn = np.array([-d[1], d[0]]), math.degrees(math.atan2(d[1], d[0]))
    mid = a + d * math.dist(a, b) * 0.52
    for side in (-1, 1):
        for k in range(8):  # iron over the part that turns
            u = mid + d * (k - 4) * 6 + n * side * 8.8
            h0, h1 = 2.5 + 5.5 * math.sin((k + 0.4) / 8.8 * math.pi), 2.5 + 5.5 * math.sin((k + 1.4) / 8.8 * math.pi)
            e = u + d * 6
            more.rod((*u, 1.2), (*u, 1.2 + h0), 0.22, "#6d7478", 5).rod((*u, 1.2 + h0), (*e, 1.2 + h1), 0.26, "#6d7478", 5).rod((*u, 1.2), (*e, 1.2 + h1), 0.16, "#6d7478", 5)
        more.box((*((a + b) / 2 + n * side * 8.6), 0.7), (math.dist(a, b), 0.5, 1.6), "#7a7268", (0, 0, turn))
        for x_, y_, _ in _walked(line + n * side * 7.5, 11.0, 4.0):
            more.rod((x_, y_, -3.2), (x_, y_, 1.0), 0.45, "#5a4f45", 6)
    for x_, y_, _ in _walked(line + n * 2.8, 17.0, 8.0):
        if luck.random() < 0.6 * cars:
            t.sow(luck.choice(("car", "car 2", "van")), x_, y_, 1.34, turn + 90, 1.0)
    # the boat house on its raft
    _deck(t, _spot(-296, -290, -24, 74, 25), "#7b6a5a", 0.4)
    for x, l, tone, roof in ((-22, 24, "#8f3b34", "#7f8890"), (10, 30, "#8f3b34", "#8c969d")):
        q = _spot(-296 + x * math.cos(math.radians(-24)), -290 + x * math.sin(math.radians(-24)), -24, l, 14)
        t.house(q, 6.5, "row", tone, "#39444c", z=0.4, things=0, extra=False)
        t.gable(q, 7.2, 4.0, roof, tone)
    t.sow("work boat", -302, -309, -2.1, 70, 0.95)


def _wharves(t, boats):
    """Piers, landings, boats that lie there and boats under way."""
    luck, more = t.luck, t.more
    _old_pier(t, [(-112, -398), (-36, -434), (-28, -414), (-106, -376)], luck)
    _old_pier(t, [(-76, -324), (-44, -352), (-24, -334), (-54, -308)], luck, keep=0.94)
    _old_pier(t, [(-122, -466), (-98, -482), (-76, -449), (-100, -430)], luck, keep=0.92)
    _old_pier(t, [(-12, -420), (-2, -424), (2, -414), (-8, -410)], luck, keep=0.96)
    # a deck beside the bridge, with a long striped tent over it
    a, b = np.array((-172.0, -451.0)), np.array((-142.0, -471.0))
    u = (b - a) / math.dist(a, b)
    w, n = np.array((-u[1], u[0])), 24
    _deck(t, [a - u * 3 - w * 7.5, b + u * 3 - w * 7.5, b + u * 3 + w * 7.5, a - u * 3 + w * 7.5], "#94877a")
    for k in range(n):
        c, d = a + (b - a) * k / n, a + (b - a) * (k + 1) / n
        for side in (-1, 1):
            t.more.add([(*c, 6.0), (*d, 6.0), (*(d + w * side * 5.6), 3.4), (*(c + w * side * 5.6), 3.4)], [(0, 1, 2, 3)], ("#e07b3a", "#f0ddb8", "#d95f3c", "#f3e4c4")[k % 4])
    for q in ([(138, -360), (150, -424), (182, -426), (177, -352)], [(184, -354), (212, -440), (246, -432), (214, -350)]):
        _deck(t, q, "#a5766a", 0.6)
    _deck(t, [(387, -388), (396, -434), (406, -477), (432, -472), (436, -482), (466, -474), (465, -450), (452, -408), (428, -300), (404, -304)], "#b0a493", 0.5)
    _deck(t, [(58, -377), (62, -369), (124, -402), (120, -413)], "#a9a398", 0.4)
    more.round([(5.0, 0), (5.0, 0.4)], (105, -390, 0.4), "#b9b2a5", None, 16, False).round([(5.4, 0), (4.4, 2.4), (0, 4.0)], (105, -390, 4.6), "#7fb09f", None, 16, False)
    for k in range(8):
        more.rod((105 + 4.4 * math.cos(k * 0.785), -390 + 4.4 * math.sin(k * 0.785), 0.4), (105 + 4.4 * math.cos(k * 0.785), -390 + 4.4 * math.sin(k * 0.785), 4.8), 0.22, "#d3d0c6", 6)
    _landing(t, (340, -398), (349, -470), 6, 13, luck, full=0.8 * boats)
    _landing(t, (228, -446), (236, -486), 4, 17, luck, full=0.35 * boats, color="#a79c8d")
    _landing(t, (205, -440), (192, -462), 3, 9, luck, full=0.4 * boats, color="#6e5a55")
    _landing(t, (38, -362), (18, -432), 3, 15, luck, ("yacht", "launch"), 0.5 * boats)
    _landing(t, (88, -396), (78, -446), 2, 13, luck, ("yacht",), 0.4 * boats)
    _landing(t, (-170, -452), (-150, -424), 3, 9, luck, ("launch", "dinghy", "sailing boat 2"), 0.8 * boats)
    _landing(t, (-262, -240), (-234, -252), 4, 9, luck, ("launch", "sailing boat 2"), 0.8 * boats, both=False)
    _landing(t, (446, -322), (486, -372), 5, 14, luck, ("yacht", "yacht", "sailing boat", "launch"), 0.85 * boats)
    if boats:
        for what, x, y, turn, size in (("ferry", -4, -364, 66, 0.9), ("ferry", 8, -416, -12, 0.85), ("ferry", 34, -396, -14, 0.75), ("ferry", 52, -440, -14, 0.95), ("big yacht", 74, -434, 166, 0.95), ("big yacht", 92, -424, 168, 0.8), ("big yacht", 126, -398, 12, 0.7), ("sailing boat", 143, -386, 8, 1.1), ("work boat", 139, -412, 6, 0.8),
                                       ("work boat", 384, -458, -14, 1.1), ("ferry", 470, -420, 20, 0.8), ("launch", -104, -354, 40, 1.0), ("big yacht", 482, -352, 160, 0.8), ("work boat", -48, -528, 40, 0.8), ("ferry", 640, -372, 80, 1.0), ("sailing boat", 700, -420, 30, 1.0)):
            t.sow(what, x, y, -2.1, turn, size)
        p = t.ribbons.setdefault("city foam", _Parts(6))
        ways = [("launch", 262, -556, 60, 1.0), ("launch", 330, -640, 118, 1.0), ("sailing boat", 175, -520, 200, 1.0), ("yacht", 210, -640, 82, 1.0), ("launch", 290, -600, 300, 1.0), ("yacht", 390, -560, 100, 1.0), ("sailing boat 2", 130, -590, 20, 1.0), ("launch", 180, -575, 250, 1.0), ("launch", 60, -560, 140, 1.0),
                ("big yacht", 440, -640, 76, 0.9), ("ferry", 20, -640, 24, 0.95), ("launch", 300, -500, 200, 1.0), ("dinghy", 240, -600, 40, 1.4), ("sailing boat", 360, -520, 160, 1.0), ("launch", -200, -330, 60, 1.0), ("launch", -250, -300, 230, 1.0), ("yacht", 620, -560, 95, 1.0), ("big ferry", 760, -640, 84, 1.0), ("sailing boat", 560, -470, 20, 1.0)]
        for k, (what, x, y, turn, size) in enumerate(ways):
            t.sow(what, x, y, -2.1, turn, size)
            long, wide = {"launch": (20, 3.2), "dinghy": (11, 2.2), "yacht": (30, 5), "big yacht": (44, 8), "ferry": (58, 10), "big ferry": (80, 14)}.get(what, (8, 2))
            _wake(p, (x, y), turn, long, wide, k)


# Houses from a list or a map ------------------------------------------------------------------------------------------------------------
def _read_plan(plan):
    """What a list or a map says is there, in metres: houses with their heights, roads, green places and water."""
    if isinstance(plan, str):
        plan = json.loads(plan)
    if isinstance(plan, dict):
        plan = plan.get("features") or plan.get("houses") or plan.get("buildings") or [plan]
    houses, roads, green, water, every = [], [], [], [], []

    def number(v):
        try:
            return float(str(v).lower().replace("m", "").replace(",", ".").strip())
        except ValueError:
            return None
    for one in plan:
        said, kind, rings, line = {}, "", [], None
        if isinstance(one, dict) and "geometry" in one:
            said, shape = one.get("properties") or {}, one["geometry"] or {}
            at = shape.get("coordinates") or []
            rings = {"Polygon": lambda: at[:1], "MultiPolygon": lambda: [p[0] for p in at]}.get(shape.get("type"), lambda: [])()
            line = at if shape.get("type") == "LineString" else None
        elif isinstance(one, dict):
            said, rings = one, [next((one[k] for k in ("outline", "points", "polygon", "footprint") if k in one), [])]
            line = one.get("line")
        else:
            rings, said = [one[0]], {"height": one[1] if len(one) > 1 else None, "kind": one[2] if len(one) > 2 else None}
        words = " ".join(str(said.get(k, "")) for k in ("kind", "type", "natural", "leisure", "landuse", "waterway")).lower()
        high = next((n for n in (number(said[k]) for k in ("height", "high", "building:height") if said.get(k) is not None) if n), None)
        if high is None:
            floors = next((n for n in (number(said[k]) for k in ("levels", "floors", "building:levels") if said.get(k) is not None) if n), None)
            high = floors * 3.4 + 1 if floors else None
        if line is not None:
            wide = number(said.get("width", "")) or {"motorway": 22, "trunk": 18, "primary": 15, "secondary": 13, "tertiary": 11, "residential": 9, "service": 5, "footway": 2.5, "path": 2, "cycleway": 2.5, "steps": 2.5}.get(str(said.get("highway", "")), 9)
            roads.append((line, wide))
            every += list(line)
        for ring in rings:
            if len(ring) < 3:
                continue
            every += list(ring)
            if any(w in words for w in ("water", "river", "dock", "basin", "bay")):
                water.append(ring)
            elif any(w in words for w in ("park", "grass", "garden", "meadow", "forest", "wood", "recreation", "pitch", "cemetery")) and high is None:
                green.append(ring)
            else:
                houses.append((ring, high, said))
    if not every:
        raise ValueError("city(plan=...) found no outlines. It takes [(outline, height), ...], [{'outline': [(x, y), ...], 'height': 30}, ...] or GeoJSON.")
    q = np.array([p[:2] for p in every], float)
    mid, size = (q.min(0) + q.max(0)) / 2, np.ptp(q, axis=0)
    if np.abs(q[:, 0]).max() <= 180 and np.abs(q[:, 1]).max() <= 90 and size.max() < 1.0 and size.max() > 0 and len(q) > 2:  # degrees, not metres
        k = np.array([111320 * math.cos(math.radians(mid[1])), 110574])
    else:
        k, mid = np.ones(2), mid if np.abs(mid).max() > 3000 else np.zeros(2)
    place = lambda ring: (np.array([p[:2] for p in ring], float) - mid) * k
    return [(place(r), h, s) for r, h, s in houses], [(place(l), w) for l, w in roads], [place(r) for r in green], [place(r) for r in water], place


def _ground_photo(photo, place):
    """Lays a real picture, taken from above, on the streets, the lawns and the flat roofs of a town. photo: its name on the shelf and
    where its lower left and upper right corners are: ("name", (x, y), (x, y)), counted the same way as the plan. The name alone is
    enough when the shelf knows them ("corners"). Outside of the picture everything keeps its made-up colour. Only the shelf is asked."""
    name, *corners = (photo,) if isinstance(photo, str) else photo
    e = _kept(name, "land", "photo")
    corners = corners or e.get("corners") or ()
    if len(corners) != 2:
        raise ValueError("city(photo=...) needs to know where the picture lies: photo=(%r, (x, y) of its lower left corner, (x, y) of its upper right corner)" % name)
    (x0, y0), (x1, y1) = (tuple(float(c) for c in p) for p in place(corners))
    picture = _open(e["file"])
    for kind in ("city ground", "city grass", "city roof"):
        t = _looks[kind].node_tree
        g = _Nodes(t)
        s = next(n for n in t.nodes if n.type == "BSDF_PRINCIPLED").inputs["Base Color"]
        x, y, _ = g.xyz(g.out(g.node("NewGeometry"), "Position"))
        u, v = (x - x0) / (x1 - x0), (y - y0) / (y1 - y0)
        n = g.node("TexImage", {"Vector": g.join(u, v, 0.0)}, interpolation="Cubic", extension="EXTEND")
        n.image, n.name = picture, "Ground photo"
        away = g.math("MAXIMUM", g.math("ABSOLUTE", u - 0.5), g.math("ABSOLUTE", v - 0.5))
        g.put(s, g.blend(_Value(g, s.links[0].from_socket), g.out(n, "Color"), g.step(away, 0.5, 0.497)))


def _planned_town(t, plan, trees, cars):
    """Builds what a plan says, and gives back how its places become metres."""
    houses, roads, green, water, place = _read_plan(plan)
    luck = t.luck
    every = np.concatenate([q for q, _, _ in houses] + [q for q, _ in roads] + green + water)
    lo, hi = every.min(0), every.max(0)
    edge = max(60.0, (hi - lo).max() * 0.12)
    t.flat(_outline([lo - edge, (hi[0] + edge, lo[1] - edge), hi + edge, (lo[0] - edge, hi[1] + edge)]), 0.0, "#75746f")
    t.taken = taken = _Kept([_outline(q) for q, _, _ in houses if len(q) > 2])
    dry = [_outline(q) for q in water]
    for q in water:
        t.flat(_outline(q), 0.10, "#2f4a46", "city water")
    for q in green:
        q = _outline(q)
        t.flat(q, 0.08, "#5d8037", "city grass")
        _grove(t, q, 130, trees, [(l, w / 2 + 2) for l, w in roads])
    for k, (line, wide) in enumerate(roads):
        if len(line) > 1 and np.hypot(*np.diff(line, axis=0).T).min() > 0:
            _strip_along(t, line, wide / 2 + 2, -wide / 2 - 2, 0.03 + 0.0004 * (k % 50), "#a7a49e")
            _strip_along(t, line, wide / 2, -wide / 2, 0.06 + 0.0004 * (k % 50), "#6b6c6f")
            for side in (-1, 1) if wide > 6 else ():
                for x, y, _ in _walked(_beside_line(line, side * (wide / 2 + 1.3)), 11.0, 7.0):
                    if luck.random() < 0.5 * trees and not taken.near((x, y), 1.6) and all(math.dist((x, y), p) > w / 2 + 1 for l, w in roads if l is not line for p in l):
                        t.sow("tree %d" % luck.choice((1, 3, 3, 5)), x, y, 0.1, luck.uniform(0, 360), luck.uniform(0.55, 0.95))
            for a, b in zip(line, line[1:]):
                if wide > 7:
                    _street_life(t, a, b, wide + 6, cars)
    for q, high, said in houses:
        q = _outline(q)
        size = abs(_ground_size(q))
        if len(q) < 3 or size < 8:
            continue
        high = high or min(60, 7 + luck.random() ** 2 * 12 + math.sqrt(size) * 0.35)
        look = _usual_look(luck, size, high)
        for mine, theirs in (("wall", ("wall", "color", "building:colour")), ("roof", ("roof", "roof:colour")), ("face", ("face",)), ("glass", ("glass",))):
            v = next((said[k] for k in theirs if str(said.get(k, "")).startswith("#") or mine == "face" and said.get(k) in _FRONTS), None)
            if v:
                look[mine] = v
        t.house(q, high, things=1.3 if size > 90 else 0.4, **look)
        slab = _inwards(q, -2.8)  # its pavement, trees on it, and cars that wait beside it
        if slab is not None and size > 60:
            t.flat(slab, 0.10 + 0.0011 * (len(t.walls) % 23), _varied(luck, "#9a9791", 0.06))
        for a, b in zip(q, np.roll(q, -1, 0)):
            l = math.dist(a, b)
            if l < 12:
                continue
            n, turn = np.array([b[1] - a[1], a[0] - b[0]]) / l, math.degrees(math.atan2(b[1] - a[1], b[0] - a[0]))
            for x, y, _ in _walked([a, b], 9.5, 4.0) if trees else ():
                c = np.array([x, y]) + n * 2.3
                if luck.random() < 0.30 * trees and not taken.near(c, 1.7) and not any(_holds(o, c)[0] for o in dry):
                    t.sow("tree %d" % luck.choice((1, 3, 5)), *c, 0.1, luck.uniform(0, 360), luck.uniform(0.5, 0.8))
            for x, y, _ in _walked([a, b], 6.0, 3.0) if cars and not roads else ():
                c = np.array([x, y]) + n * 4.4
                if luck.random() < 0.42 * cars and not taken.near(c, 3.0) and not any(_holds(o, c)[0] for o in dry + [_outline(g) for g in green]):
                    t.sow(luck.choice(("car", "car", "car 2", "van")), *c, 0.02, turn + 90, 1.0)
    return place


# The light and the whole place --------------------------------------------------------------------------------------------------------------
def hazy_day(sun=(-62, 50), power=1.0, fill=1.0, soft=2.2):
    """Soft daylight for a view from above: a pale sky all around, a mild sun with soft edges to its shadows, and light in the shade.
    sun: to the side (0 is behind the camera, less than 0 to the left) and up, in degrees. fill: how light the shade is. soft: how wide
    the sun is, in degrees. It takes the place of surroundings() and of the light."""
    to = _toward(*sun)
    if scene.world.node_tree is None:
        scene.world.use_nodes = True
    tree = scene.world.node_tree
    _behind(tree)
    g = _Nodes(tree)
    way = g.vector("NORMALIZE", g.out(g.node("TexCoord"), "Generated"))
    z = g.xyz(way)[2]
    c = g.blend((0.80, 0.88, 0.95, 1), (0.42, 0.58, 0.80, 1), g.step(z, 0.02, 0.75))
    c = g.blend(c, (0.93, 0.95, 0.96, 1), g.step(g.noise(way, 2.2, 5, 0.62), 0.46, 0.66) * 0.7)
    c = g.blend(c, (0.34, 0.36, 0.36, 1), g.step(z, 0.0, -0.05))
    seen = g.out(g.node("LightPath"), "Is Camera Ray")
    c = g.blend(g.vector("MULTIPLY", c, (0.83, 0.94, 1.32)), c, seen)  # the shade is bluer than the sky looks
    around = g.node("Background", {"Color": c, "Strength": g.line(seen, 0, 1, 1.0 * fill, 1.0)})
    around.name = "Around"
    tree.links.new(around.outputs[0], g.node("OutputWorld").inputs[0])
    o = light("sun", tuple(to * 800), 4.7 * power, "#fffaf2", 1.0, (0, 0, 0))
    o.data.angle = math.radians(soft)
    return o


def city(seed=1, plan=None, trees=1.0, cars=1.0, boats=1.0, air=1.0, sky=True, sun=(-62, 50), photo=None):
    """A whole city seen from above: towers, old brick streets, a park, a harbour with piers, bridges, cars and boats, in soft daylight.
    It lies around (0, 0), about 2 km wide, with the water in front (towards -y): camera((0, -1500, 900), (0, 0, 0), lens=50).
    seed: other houses on the same streets. plan: build these houses instead: [(outline, height), ...] with outlines in metres, or
    [{"outline": [(x, y), ...], "height": 30, "color": "#8a4b3c"}, ...], or GeoJSON (a dict or its text) with heights or floors, roads,
    parks and water, in metres or in degrees. trees, cars, boats: how many, 0 for none. air: how thick the haze is. sky: False keeps the
    light that you made yourself; sun: see hazy_day(). photo: a real picture of this ground from above, on the shelf, that is laid on
    streets, lawns and flat roofs: ("name", its lower left corner, its upper right corner), the corners like the places of the plan."""
    _of_city("city wall")
    if "city water" not in _looks:
        _looks["city water"], _looks["city foam"] = _harbour_water(), _foam()
    if sky:
        hazy_day(sun)
    t = _Town(seed * 13 + 4)
    place = lambda ring: np.array([p[:2] for p in ring], float)
    if plan is None:
        _harbour_town(t, trees, cars, boats)
        t.flat(_outline([(-4000, -4000), (4000, -4000), (4000, 1400), (-4000, 1400)]), -2.2, "#2f4a46", "city water")
        # for cameras that look up to the horizon: the sea goes on, and low coasts lie in it
        a = np.linspace(0, 2 * np.pi, 48, endpoint=False)
        for k, (x, y, long, deep, turn) in enumerate(((-5200, 5600, 9000, 1100, 12), (4300, 8200, 7500, 1000, -8), (9500, 1500, 5200, 800, 75), (-9800, -1500, 6500, 900, 100), (1500, -9500, 8000, 1000, 5))):
            r, c, b = 1 + 0.30 * _wild(np.stack([np.cos(a) * 1.7 + k * 9, np.sin(a) * 1.7], 1), 1.0, 3, k), math.cos(math.radians(turn)), math.sin(math.radians(turn))
            u, w = np.cos(a) * r * long / 2, np.sin(a) * r * deep / 2
            t.flat(_outline(np.stack([x + u * c - w * b, y + u * b + w * c], 1)), 6.0, "#5d6b54")
    else:
        place = _planned_town(t, plan, trees, cars)
    t.flat(_outline([(-45000, -45000), (45000, -45000), (45000, 45000), (-45000, 45000)]), *((-2.9, "#2f4a46", "city water") if plan is None else (-0.05, "#70755c", "city ground")))
    out = t.done("City")
    if photo is not None:
        _ground_photo(photo, place)
    scene["far"] = 90000.0  # how far the camera has to see
    if air:
        far_haze(36000 / air, (0.56, 0.60, 0.84), (0.68, 0.70, 0.80), sun, start=700.0, low=0.0)
    return out
