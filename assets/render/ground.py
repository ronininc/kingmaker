# The ground of a street. No road is flat: it is higher in the middle, wheels press tracks into it, trenches were filled and
# sank again, and water stands only where it is low. Pavements are slabs that broke, sank and were laid anew, with weeds and
# cigarette ends in the joints. road() in places.py sets it all together. Runs after kit.py, in the same space.


def _mark(g, name):
    """A number that is kept on the points of a mesh."""
    return g.out(g.node("Attribute", attribute_type="GEOMETRY", attribute_name=name), "Fac")


def _raining(g):
    """1 while rain() falls, for rings on water."""
    n = g.node("Value")
    n.name = "Rain"
    n.outputs[0].default_value = _WET[1]
    return g.out(n, "Value")


def _rings(g, at, size=6.0):
    """Rings of the drops that just fell into standing water, each of another age."""
    out = 0.0
    for k in range(2):
        far, off = g.cells(g.vector("ADD", at, (k * 3.3, k * 7.1, 0.0)), size * (1 + k * 0.6), out=("Distance", "Color"), flat=True)
        age, some, _ = g.xyz(off)
        r = age * 0.42 + 0.03
        out = g.math("SINE", (far - r) * 95) * g.step(g.math("ABSOLUTE", far - r), 0.075, 0.0) * g.step(age, 1.0, 0.3) * g.math("GREATER_THAN", some, 0.45) + out
    return out * _raining(g)


def _asphalt(color="#2b2c2f", wet=0.0, lines=None, seed=1, crust=0.0, cracks=1.0, bent=False, coarse=1.0, shine=0.0):
    """Asphalt with its grains, cracks and worn paint. Where the mark 'pool' (in centimetres) is over 0 water stands on it, just
    under 0 it is damp, and the rest is only as wet as the weather. crust: how much is left of a lighter layer on top. lines: each
    (colour, x, width, long, gap, from, to); for a broken line 'from' says where a gap's middle is. bent: the road was bowed. coarse: how much its
    stones stand out, 1 as on an old back street, 0.4 on a smooth wide road. shine: how polished it is by tyres, 0 to 1: such a road is
    dark when seen from above and bright towards the sun."""
    m = material(color, roughness=0.9)
    g = _Nodes(m.node_tree)
    s = next(n for n in m.node_tree.nodes if n.type == "BSDF_PRINCIPLED").inputs
    here = g.stored("place") if bent else g.out(g.node("TexCoord"), "Object")
    at = g.vector("ADD", here, (seed * 13.7, seed * 5.1, 0.0))
    x, y, _ = g.xyz(here)
    big, mid, fine, tiny = g.noise(at, 0.35, 4, 0.55), g.noise(at, 5.0, 5, 0.6), g.noise(at, 21.0, 3, 0.6), g.noise(at, 70.0, 3, 0.6)
    smooth = max(0.0, 1 - coarse)  # a wide road has finer stones, and less clots of them
    stones, tone = g.cells(at, 88.0 * (1 + 1.5 * smooth), out=("Distance", "Color"), flat=True)
    grain, kind, _ = g.step(stones, 0.62, 0.12), *g.xyz(tone)[:2]
    c = g.shade(rgb(color)[:3], g.line(big, 0.3, 0.7, 0.72, 1.28) * g.line(kind, 0, 1, 1 - 0.55 * coarse, 1 + 0.75 * coarse) * g.line(mid, 0.3, 0.7, 0.78, 1.18) * g.line(fine, 0.3, 0.7, 0.86 + 0.28 * smooth, 1.12 - 0.24 * smooth))
    if coarse < 1:  # a wide road is worn in long bands, the way it is driven
        c = g.shade(c, g.line(g.noise(g.join(x * 0.9, y * 0.05, 7.0), 1.0, 4, 0.6), 0.3, 0.7, 0.80, 1.16))
    c = g.vector("MULTIPLY", c, g.vector("ADD", g.stored("tint"), (1.0, 1.0, 1.0)))
    bent = g.warp(at, 0.35, 2.5)
    split = g.step(g.cells(bent, 0.55, feature="DISTANCE_TO_EDGE", flat=True), 0.016, 0.003) * g.step(big, 0.40, 0.54)
    net = g.step(g.cells(g.warp(at, 0.10, 5.0), 6.5, feature="DISTANCE_TO_EDGE", flat=True), 0.060, 0.012) * g.step(g.noise(at, 0.55, 3, 0.6, 0.3), 0.60, 0.68)
    crack = g.math("MAXIMUM", split, net) * cracks
    c = g.shade(c, 1 - crack * 0.82)
    track = _mark(g, "track") * g.line(g.noise(g.join(x * 26, y * 0.7, 3.0), 1.0, 3, 0.6), 0.3, 0.7, 0.35, 1.15)
    c = g.shade(c, 1 - track * 0.34)
    rough, high = g.line(mid, 0.3, 0.7, 0.80, 0.97) - track * 0.10, grain * 0.62 + tiny * 0.22 + mid * 0.5 + fine * 0.35 - crack * 1.5
    up = 0.0
    hole = 0.0
    if crust:  # the top layer came off in small places: a light broken rim around a dark and lower middle
        left = g.noise(g.warp(at, 0.45, 3.0), 1.0, 6, 0.70)
        edge = 0.735 - crust * 0.13
        rag = (fine - 0.5) * 0.05 + (mid - 0.5) * 0.04
        gone = g.step(left + rag, edge, edge + 0.006)
        hole = g.step(left + rag, edge + 0.030, edge + 0.046)
        up = gone * (1 - hole) * g.step(fine * 0.6 + mid * 0.4, 0.36, 0.46)
        c = g.blend(g.shade(c, 1 - hole * 0.45), g.shade(rgb("#77746c")[:3], g.line(fine, 0.3, 0.7, 0.55, 1.15) * g.line(kind, 0, 1, 0.70, 1.2)), up * 0.42)
        high = high + up * 1.4 - hole * 1.8
    for what, x0, w, long, gap, y0, y1 in lines or []:
        across = g.step(g.math("ABSOLUTE", x - x0), w / 2 + 0.01, w / 2 - 0.01)
        if what == "zebra":
            across = across * g.step(g.math("ABSOLUTE", g.math("FRACT", (x - x0) / (long + gap)) - 0.5), long / (long + gap) / 2 + 0.01, long / (long + gap) / 2 - 0.01) * g.step(g.math("ABSOLUTE", y - (y0 + y1) / 2), abs(y1 - y0) / 2, abs(y1 - y0) / 2 - 0.02)
        elif gap:
            across = across * g.step(g.math("ABSOLUTE", g.math("FRACT", (y - y0) / (long + gap)) - 0.5), long / (long + gap) / 2, long / (long + gap) / 2 - 0.01)
        worn = across * g.step(mid * 0.45 + fine * 0.25 + tiny * 0.15 + grain * 0.15 - track * 0.10, 0.37 - 0.16 * (1 - coarse), 0.50 - 0.10 * (1 - coarse)) * (1 - crack * 0.8)
        paint = what if what.startswith("#") else {"yellow": "#b08a2a", "red": "#93372c"}.get(what, "#b3afa0")
        c, rough, high = g.blend(c, g.shade(rgb(paint)[:3], g.line(fine, 0.3, 0.7, 0.72 + 0.6 * smooth, 1.08 + 0.2 * smooth)), worn * (0.88 + 0.3 * smooth)), g.between(rough, 0.62, worn), high + worn * 0.20
    if wet > 0:
        # water stands between the stones up to some level: in a puddle it covers them all, on damp ground they look out of it and
        # each draws its own small lights, so that a lamp leaves a long grainy streak and not a varnished one
        low = _mark(g, "pool") + (mid - 0.5) * 0.9 + (fine - 0.5) * 0.55 - up * 0.6 + hole * 1.25 * g.step(mid * 0.6 + fine * 0.4, 0.40, 0.52)  # and it stays in the holes
        far2, tone2 = g.cells(at, 41.0, out=("Distance", "Color"), flat=True)
        big_one = g.step(far2, 0.60, 0.10) * g.math("GREATER_THAN", g.xyz(tone2)[0], 0.55)
        stone_ = g.math("MAXIMUM", grain * (kind * 0.5 + 0.5), big_one * 1.1)
        damp = g.math("MAXIMUM", g.step(low, -1.5, -0.10), min(1.0, wet) * g.line(big * 0.6 + mid * 0.4, 0.36, 0.62, 0.42, 1.0)) * (1 - up * 0.6) * (1 - g.math("MINIMUM", track, 1.0) * 0.35)
        level = g.line(low, -0.85, 0.10, 0.17, 1.15) + (damp - 0.7) * 0.25 + (fine - 0.5) * 0.35 + (mid - 0.5) * 0.35
        dry = g.step(stone_ - level, -0.10, 0.12)  # 1 where a stone looks out
        pool = g.step(low - grain * 0.16, -0.06, 0.13)
        c = g.shade(c, (1 - damp * 0.64) * (1 - pool * 0.42))
        rough = g.between(g.between(rough, 0.46, damp * 0.9), 0.012, pool)
        water = g.out(g.node("Bump", {"Height": g.noise(at, 7.0, 2) * 0.35 + _rings(g, at) * 2.6, "Strength": 0.14, "Distance": 0.012, "Normal": (0.0, 0.0, 1.0)}), "Normal")
        stone = g.out(g.node("Bump", {"Height": high + stone_ * 0.35, "Strength": 0.75, "Distance": 0.0085}), "Normal")
        g.put(s["Normal"], g.vector("NORMALIZE", g.vector("ADD", g.shade(stone, 1 - pool), g.shade(water, pool))))
        g.put(s["Coat Normal"], g.vector("NORMALIZE", g.vector("ADD", g.vector("ADD", g.shade(stone, dry * 0.46), (0.0, 0.0, 0.30)), g.shade(water, 1 - dry * 0.75))))
        g.put(s["Coat Weight"], damp * (1 - pool) * g.between(1.0, 0.85, dry) * (1 - up * 0.8))
        g.put(s["Coat Roughness"], g.between(0.07, 0.17, dry) + (1 - damp) * 0.12)
        s["Specular IOR Level"].default_value = 0.42
    else:
        g.put(s["Normal"], g.out(g.node("Bump", {"Height": high, "Strength": 0.85 * coarse ** 1.6 * (1 - 0.3 * min(1.0, shine)), "Distance": 0.0085}), "Normal"))
        if shine:
            rough = g.between(rough, g.line(mid, 0.3, 0.7, 0.53, 0.64), min(1.0, shine))
            oil = g.math("MINIMUM", g.math("MAXIMUM", g.xyz(g.stored("tint"))[0] + 1, 0.10), 1.5)  # where oil and dust lie it shines less
            g.put(s["Specular IOR Level"], oil * g.line(kind, 0, 1, 0.34, 0.54))
            s["Specular Tint"].default_value = (1.0, 0.90, 0.79, 1.0)
            c = g.blend(c, g.shade(rgb("#a3978a")[:3], oil * g.line(tiny, 0.3, 0.7, 0.7, 1.2)), g.step(kind, 0.86, 0.94) * grain * 0.4)
    g.put(s["Base Color"], c)
    g.put(s["Roughness"], rough)
    m["plain"] = True
    return m


def _still_water(more=0.0):
    """A thin sheet of water that stands on something: clear when seen from above, a mirror when seen along it. more: how much
    more it mirrors than water does, as in a film."""
    m = material("#ffffff", roughness=0.012, metallic=1.0)
    g = _Nodes(m.node_tree)
    s = next(n for n in m.node_tree.nodes if n.type == "BSDF_PRINCIPLED")
    end = next(n for n in m.node_tree.nodes if n.type == "OUTPUT_MATERIAL")
    place = g.node("NewGeometry")
    at = g.out(place, "Position")
    g.put(s.inputs["Normal"], g.out(g.node("Bump", {"Height": g.noise(at, 7.0, 2) * 0.35 + _rings(g, at) * 2.6, "Strength": 0.14, "Distance": 0.012, "Normal": (0.0, 0.0, 1.0)}), "Normal"))
    straight = g.math("ABSOLUTE", g.vector("DOT_PRODUCT", g.out(place, "Incoming"), g.out(place, "Normal")))
    mix = m.node_tree.nodes.new("ShaderNodeMixShader")
    m.node_tree.links.new(((1 - straight) ** (5 - 2.4 * more) * 0.96 + 0.025 + 0.05 * more).out, mix.inputs[0])
    m.node_tree.links.new(g.node("BsdfTransparent", {"Color": (0.66, 0.65, 0.62, 1.0)}).outputs[0], mix.inputs[1])
    m.node_tree.links.new(s.outputs[0], mix.inputs[2])
    m.node_tree.links.new(mix.outputs[0], end.inputs["Surface"])
    m["plain"] = True
    return m


class _Lie:
    """How a road lies: lie(x, y) says for many places how high it is, how deep under water in centimetres (less than 0: how far
    above it) and how much wheels ran there. pools: places where water must stand, (x, y, wide, long)."""

    def __init__(self, long, wide, wet=0.0, seed=1, pools=None, ruts=1.0, crown=0.05):
        luck = random.Random(seed * 17 + 5)
        self.long, self.wide, self.seed, self.pools, self.crown, self.ruts = long, wide, seed, pools or [], crown, ruts
        lanes = [-wide / 4, wide / 4] if wide > 5 else [0.0]
        self.wheels = [a + s * 0.78 + luck.uniform(-0.05, 0.05) for a in lanes for s in (-1, 1)]
        self.holes = [(luck.uniform(-0.42, 0.42) * wide, luck.uniform(-0.5, 0.5) * long, luck.uniform(0.12, 0.42), luck.uniform(0.012, 0.035)) for _ in range(int(long * wide / 70))]
        self.skids = [(luck.choice(self.wheels), luck.uniform(-0.45, 0.45) * long, luck.uniform(1.5, 6.0), luck.uniform(-0.10, 0.10)) for _ in range(int(long / 9))]
        rng = np.random.default_rng(seed)
        q = np.stack([rng.uniform(-0.5, 0.5, 6000) * wide, rng.uniform(-0.5, 0.5, 6000) * long], 1)
        self.need = 0.0
        self.need = np.quantile(self._deep(q[:, 0], q[:, 1]), 1 - 0.21 * min(1.0, wet) ** 1.4) if wet > 0 else 0.05

    def _deep(self, x, y):
        q = np.stack([x, y], 1)
        d = -(_wild(q, 0.24, 3, self.seed) * 0.013 + _wild(q, 0.95, 3, self.seed + 1) * 0.007 + _wild(q, 3.1, 2, self.seed + 2) * 0.0025)
        d = d + self.ruts * 0.007 * sum(np.exp(-((x - w) / 0.22) ** 2) for w in self.wheels) + 0.010 * np.exp(-((self.wide / 2 - np.abs(x)) / 0.30) ** 2)
        for a, b, r, h in self.holes:
            near = (np.abs(x - a) < r * 2) & (np.abs(y - b) < r * 2)
            if near.any():
                e = np.hypot(x[near] - a, y[near] - b) * (1 + 0.35 * _wild(q[near], 4.0, 2, self.seed + 9)) / r
                d[near] += h * np.clip(1.25 - e, 0, 0.6) / 0.6
        return d

    def __call__(self, x, y):
        d = self._deep(x, y)
        low = d - self.need
        for a, b, w, l in self.pools:
            e = np.hypot((x - a) / (w / 2), (y - b) / (l / 2)) + 0.42 * _wild(np.stack([x, y], 1), 1.5 / max(0.4, min(w, l)), 3, self.seed + 31)
            low = np.maximum(low, np.clip((1.0 - e) * 0.03, -0.03, 0.012))
        base = self.crown * (1 - (2 * x / self.wide) ** 2)
        track = np.clip(sum(np.exp(-((x - w) / 0.17) ** 2) for w in self.wheels) * 0.55, 0, 0.6) * self.ruts
        for a, b, l, lean in self.skids:
            on = np.abs(y - b) < l / 2
            if on.any():
                t = (y[on] - b) / l
                track[on] += 0.75 * np.exp(-((x[on] - a - lean * l * t * t * 2) / 0.085) ** 4) * np.clip(4 - 8 * np.abs(t), 0, 1)
        return base - self.need - np.minimum(low, 0.0), low * 100, track  # the water is level, whatever is under it


def _bed(p, lie, look, cell=0.09):
    """The road itself: a net of points that lies the way `lie` says."""
    w, l = lie.wide, lie.long
    x = np.unique(np.concatenate([np.linspace(-w / 2, w / 2, int(w / 0.08) + 1), [-w / 2 - 0.02, w / 2 + 0.02]]))
    y = np.linspace(-l / 2, l / 2, max(2, int(l / cell)) + 1)
    gx, gy = np.meshgrid(x, y)
    z, low, track = lie(gx.ravel(), gy.ravel())
    n, m = len(x), len(y)
    i = (np.arange(m - 1)[:, None] * n + np.arange(n - 1)).ravel()
    p.add(np.stack([gx.ravel(), gy.ravel(), z], 1), np.stack([i, i + 1, i + n + 1, i + n], 1), look, True, pool=low, track=track)
    return p


def _mended(p, lie, look, count, luck):
    """Places where the road was opened and filled again: a little higher or lower, of another age, with tar around them."""
    for _ in range(count):
        w, l = luck.uniform(0.5, 1.5), luck.choice([luck.uniform(0.7, 1.6), luck.uniform(2.0, 7.0)])
        if luck.random() < 0.25:
            w, l = min(lie.wide * 0.9, luck.uniform(2.5, 6.0)), luck.uniform(0.5, 0.9)
        a, b, turn = luck.uniform(-0.5, 0.5) * max(0.1, lie.wide - w), luck.uniform(-0.48, 0.48) * lie.long, luck.gauss(0, 0.02)
        u, v = np.meshgrid(np.linspace(-0.5, 0.5, int(w / 0.10) + 2), np.linspace(-0.5, 0.5, int(l / 0.10) + 2))
        n, m = u.shape[1], u.shape[0]
        u, v = u.ravel() * w, v.ravel() * l
        x, y = a + u * math.cos(turn) - v * math.sin(turn), b + v * math.cos(turn) + u * math.sin(turn)
        wob = _wild(np.stack([x, y], 1), 2.5, 2, 7) * 0.02
        x, y = np.clip(x + wob, -lie.wide / 2, lie.wide / 2), np.clip(y + wob, -lie.long / 2, lie.long / 2)
        z, low, track = lie(x, y)
        lift = luck.choice([0.004, 0.005, 0.007])
        rim = (np.abs(u) > w / 2 - 0.001) | (np.abs(v) > l / 2 - 0.001)
        i = (np.arange(m - 1)[:, None] * n + np.arange(n - 1)).ravel()
        tone = luck.choice([-0.42, -0.35, -0.25, 0.30, 0.45])
        p.add(np.stack([x, y, z + np.where(rim, -0.004, lift)], 1), np.stack([i, i + 1, i + n + 1, i + n], 1), look, True, tint=np.full(len(x), tone), pool=low - lift * 100, track=track * 0.7)
        ring = np.concatenate([np.stack([np.linspace(-0.5, 0.5, 14)[:-1] * w, np.full(13, -l / 2)], 1), np.stack([np.full(13, w / 2), np.linspace(-0.5, 0.5, 14)[:-1] * l], 1), np.stack([np.linspace(0.5, -0.5, 14)[:-1] * w, np.full(13, l / 2)], 1), np.stack([np.full(13, -w / 2), np.linspace(0.5, -0.5, 14)[:-1] * l], 1)])
        _tar(p, lie, np.stack([a + ring[:, 0] * math.cos(turn) - ring[:, 1] * math.sin(turn), b + ring[:, 1] * math.cos(turn) + ring[:, 0] * math.sin(turn)], 1), luck.uniform(0.02, 0.05), luck, True)


def _tar(p, lie, line, wide, luck, closed=False):
    """A strip of black tar over a joint or a crack, poured by hand."""
    q = np.array(line, float)
    q = _bend_through(np.vstack([q, q[:1]]) if closed else q, 3)
    q = q[(np.abs(q[:, 0]) < lie.wide / 2 - 0.01) & (np.abs(q[:, 1]) < lie.long / 2)]
    if len(q) < 3:
        return
    d = np.gradient(q, axis=0)
    d /= np.maximum(np.hypot(*d.T), 1e-9)[:, None]
    half = wide / 2 * (1 + 0.55 * _wild(q, 3.7, 2, luck.randrange(99)))
    side = np.stack([-d[:, 1], d[:, 0]], 1) * half[:, None]
    v = np.stack([q - side, q - side * 0.6, q + side * 0.6, q + side], 1).reshape(-1, 2)
    z, low, _ = lie(v[:, 0], v[:, 1])
    lift = np.tile([0.001, 0.0045, 0.0045, 0.001], len(q)) + 0.004
    i = (np.arange(len(q) - 1)[:, None] * 4 + np.arange(3)).ravel()
    p.add(np.column_stack([v, z + lift]), np.stack([i, i + 1, i + 5, i + 4], 1), "tar", True)


def _tar_look():
    m = material("#0c0c0d", roughness=0.42)
    g = _Nodes(m.node_tree)
    s = next(n for n in m.node_tree.nodes if n.type == "BSDF_PRINCIPLED").inputs
    at = g.out(g.node("NewGeometry"), "Position")
    n = g.noise(at, 24.0, 4, 0.6)
    g.put(s["Base Color"], g.blend(rgb("#08080a"), rgb("#2b2926"), g.step(n, 0.5, 0.7)))
    g.put(s["Roughness"], g.line(n, 0.3, 0.7, 0.24, 0.62))
    g.put(s["Normal"], g.out(g.node("Bump", {"Height": n, "Strength": 0.4, "Distance": 0.004}), "Normal"))
    m["plain"] = True
    return m


# Pavements ------------------------------------------------------------------------------------------------------------------
def _cut_in_two(poly, at, turn, gap, luck):
    """An outline broken along a line that is not quite straight: two outlines with a gap between them."""
    way = np.array([math.cos(turn), math.sin(turn)])
    side = np.array([-way[1], way[0]])
    far = [(np.dot(q - at, side)) for q in poly]
    ends = []
    for i in range(len(poly)):
        a, b = far[i], far[(i + 1) % len(poly)]
        if a * b < 0:
            ends.append((i, poly[i] + (poly[(i + 1) % len(poly)] - poly[i]) * a / (a - b)))
    if len(ends) != 2:
        return [poly]
    (i, a), (j, b) = ends
    middle = [a + (b - a) * t + side * luck.gauss(0, 0.028) * np.linalg.norm(b - a) for t in sorted(luck.uniform(0.15, 0.85) for _ in range(3))]
    one = [*poly[: i + 1], a, *middle, b, *poly[j + 1 :]]
    two = [a, *poly[i + 1 : j + 1], b, *middle[::-1]]
    s = 1 if far[i] > 0 else -1
    push = lambda ring, k: [q + side * k * gap / 2 if any(q is c for c in (a, b, *middle)) else q for q in ring]
    return [push(one, s), push(two, -s)]


def _tile(p, poly, top, look, edge=0.006, lean=(0.0, 0.0), deep=0.05, tint=0.0, soot=None):
    """A flat piece of stone with any outline, its upper edge a little round. lean: how much it rises per metre along x and y."""
    q = np.array(poly, float)
    if len(q) < 3:
        return
    c = q.mean(0)
    before, after = np.roll(q, 1, 0) - q, np.roll(q, -1, 0) - q
    way = before / np.maximum(np.hypot(*before.T), 1e-9)[:, None] + after / np.maximum(np.hypot(*after.T), 1e-9)[:, None]
    long = np.hypot(*way.T)[:, None]
    inward = np.where(long > 0.15, way / np.maximum(long, 1e-9), (c - q) / np.maximum(np.hypot(*(c - q).T), 1e-9)[:, None])
    turn = (after[:, 0] * before[:, 1] - after[:, 1] * before[:, 0]) > 0
    inner = q + np.where(turn[:, None], inward, -inward) * edge * 1.3
    z = lambda a: top + (a - c) @ np.array(lean)
    n = len(q)
    v = np.concatenate([np.column_stack([inner, z(inner)]), np.column_stack([q, z(q) - edge * 0.8]), np.column_stack([q, np.full(n, top - deep)])])
    i, j = np.arange(n), np.roll(np.arange(n), -1)
    p.add(v, [list(range(n)), *np.stack([i + n, j + n, j, i], 1).tolist(), *np.stack([i + 2 * n, j + 2 * n, j + n, i + n], 1).tolist()], look, False, tint=np.full(len(v), tint), soot=None if soot is None else soot(v[:, 0], v[:, 1]))


_LAID = {  # length, width, how the rows shift, gap, colours, share that broke, tones
    "slabs": (0.45, 0.45, 0.0, 0.008, ["concrete #6f6c66"], 0.11, 0.12), "flags": (1.5, 1.5, 0.0, 0.014, ["concrete #6a675f"], 0.30, 0.08), "blocks": (0.21, 0.105, 0.5, 0.005, ["concrete #6b5a50"], 0.0, 0.16),
    "stone": (0.75, 0.5, 0.5, 0.010, ["concrete #7c7a74"], 0.06, 0.12),
}


def _slab(p, x0, x1, y0, y1, top, look, edge, lean, tint, soot, seed, n=5):
    """A whole slab, uneven and stained, with worn edges."""
    line = lambda a, b: np.concatenate([[a, a + edge * 1.3], np.linspace(a, b, n + 1)[1:-1], [b - edge * 1.3, b]])
    x, y = np.meshgrid(line(x0, x1), line(y0, y1))
    m = n + 3
    x, y = x.ravel(), y.ravel()
    rim = (np.arange(m * m) % m % (m - 1) == 0) | (np.arange(m * m) // m % (m - 1) == 0)
    spot = np.stack([x, y], 1)
    chip = np.clip(_wild(spot, 11.0, 2, seed + 5) - 0.42, 0, 1) * 0.018 * rim
    z = top + (x - (x0 + x1) / 2) * lean[0] + (y - (y0 + y1) / 2) * lean[1] + _wild(spot, 5.0, 2, seed + 4) * 0.0010 - rim * edge * 0.8 - chip
    i = (np.arange(m - 1)[:, None] * m + np.arange(m - 1)).ravel()
    first = p.n
    p.add(np.stack([x, y, z], 1), np.stack([i, i + 1, i + m + 1, i + m], 1), look, True, tint=np.full(m * m, tint) + 0.05 * _wild(spot, 7.0, 2, seed + 6), soot=soot(x, y))
    ring = np.concatenate([np.arange(m), np.arange(1, m) * m + m - 1, (m - 1) * m + np.arange(m - 1)[::-1], np.arange(1, m - 1)[::-1] * m])
    k, h = np.arange(len(ring)), np.roll(np.arange(len(ring)), -1)
    low = np.stack([x[ring], y[ring], np.full(len(ring), top - 0.05)], 1)
    high = np.stack([x[ring], y[ring], z[ring]], 1)
    return p.add(np.concatenate([low, high]), np.stack([k, h, h + len(ring), k + len(ring)], 1), look, False, soot=np.full(2 * len(ring), 0.5))


def _paved(p, x0, x1, y0, y1, top, luck, laid="slabs", wall=None, seed=1, water=0.0, clean=0.0, color=None):
    """Slabs over a stretch of ground: some broke, some sank, some were laid anew in another tone. wall: at which x a house stands,
    where the dirt gathers. water: 0 to 1, how much stands on them."""
    long, wide, shift, gap, looks, broke, tones = _LAID[laid]
    looks = ["concrete " + color] if color else looks
    n, m = max(1, round((x1 - x0) / wide)), max(1, round((y1 - y0) / long))
    a, b = (x1 - x0) / n, (y1 - y0) / m
    k = max(1, round((y1 - y0) / 2.5))  # short pieces, so that a pavement can follow a bend
    for j in range(k):
        p.box(((x0 + x1) / 2, y0 + (y1 - y0) * (j + 0.5) / k, top - 0.055), (x1 - x0, (y1 - y0) / k + 0.002, 0.06), "concrete #2e2b27", None, 0.001)
    anew = [(luck.uniform(x0, x1), luck.uniform(y0, y1), luck.uniform(0.4, 0.9), luck.uniform(0.6, 2.2), luck.choice([0.22, 0.30, -0.20])) for _ in range(int((y1 - y0) / 9))]
    def dirt(x, y):  # tracks of feet, old spills, and black along the wall
        q = np.stack([x, y], 1)
        out = 0.10 + 0.32 * _wild(q, 1.1, 3, seed + 3) + 0.75 * np.clip(_wild(q, 2.7, 2, seed + 13) - 0.34, 0, 0.6) + 0.35 * np.clip(_wild(q, 8.0, 2, seed + 14) - 0.30, 0, 0.6)
        return np.clip(out + (0.46 * np.exp(-np.abs(x - wall) / 0.17) if wall is not None else 0), 0, 0.78) * (1 - clean)
    e = min(0.010, gap * 0.8)
    for i in range(n):
        for j in range(-1 if shift else 0, m):
            off = b * shift * (i % 2)
            lx, ly = x0 + i * a, y0 + j * b + off
            hx, hy = lx + a, ly + b
            ly, hy = max(ly, y0), min(hy, y1)
            if hy - ly < 0.04:
                continue
            t = luck.gauss(0, tones) + sum(q[4] for q in anew if abs(lx + a / 2 - q[0]) < q[2] / 2 and abs(ly + b / 2 - q[1]) < q[3] / 2)
            g = gap / 2
            poly = [np.array(q) for q in ((lx + g, ly + g), (hx - g, ly + g), (hx - g, hy - g), (lx + g, hy - g))]
            pieces = [poly]
            if luck.random() < broke:
                pieces = _cut_in_two(poly, np.array([luck.uniform(lx + a * 0.25, hx - a * 0.25), luck.uniform(ly + b * 0.25, hy - b * 0.25)]), luck.uniform(0, math.pi), luck.uniform(0.003, 0.009), luck)
                if luck.random() < 0.45:
                    k = luck.randrange(len(pieces))
                    pieces[k : k + 1] = _cut_in_two(pieces[k], np.mean(pieces[k], 0), luck.uniform(0, math.pi), luck.uniform(0.003, 0.007), luck)
                if len(pieces) > 2 and luck.random() < 0.35:  # one piece is gone, the hole was filled
                    q = pieces.pop(luck.randrange(len(pieces)))
                    _tile(p, q, top - luck.uniform(0.004, 0.015), "concrete #4a4744", 0.002, tint=-0.2)
            sunk = -luck.uniform(0.004, 0.012) if luck.random() < 0.06 else 0.0
            if len(pieces) == 1 and long > 0.3 and abs(hy - ly - b) < 0.01:
                _slab(p, lx + g, hx - g, ly + g, hy - g, top + luck.gauss(0, 0.0014) + sunk, looks[0], e, (luck.gauss(0, 0.006) * 0.35, luck.gauss(0, 0.006) * 0.35), t, dirt, seed + i * 31 + j, 5 if wide < 0.8 else 9)
                continue
            for q in pieces:
                loose = 1.0 if len(pieces) > 1 else 0.35
                _tile(p, q, top + luck.gauss(0, 0.0014) + sunk + (-abs(luck.gauss(0, 0.003)) if len(pieces) > 1 else 0), looks[0], e, (luck.gauss(0, 0.006) * loose, luck.gauss(0, 0.006) * loose), tint=t + luck.gauss(0, 0.02), soot=dirt)
    if water > 0:  # one thin sheet that dips under the slabs where they are higher, so its shore is theirs
        u, v = np.linspace(x0 + 0.01, x1 - 0.01, int((x1 - x0) / 0.11) + 2), np.linspace(y0, y1, int((y1 - y0) / 0.13) + 2)
        gx, gy = np.meshgrid(u, v)
        q = np.stack([gx.ravel(), gy.ravel()], 1)
        deep = _wild(q, 0.42, 3, seed + 77) * 0.011 + _wild(q, 2.6, 2, seed + 78) * 0.0016
        z = top + np.clip(deep - np.quantile(deep, 1 - 0.24 * water ** 1.3) + 0.0008, -0.02, 0.0028)
        k = (np.arange(len(v) - 1)[:, None] * len(u) + np.arange(len(u) - 1)).ravel()
        f = np.stack([k, k + 1, k + len(u) + 1, k + len(u)], 1)
        f = f[z[f].max(1) > top - 0.006]
        if len(f):
            p.add(np.column_stack([q, z]), f, "still water", True)


def _kerbs(p, x, side, y0, y1, top, luck, look="concrete #77736b", wide=0.16, long=0.95, wear=1.0, seed=1):
    """Kerb stones along y, whose upper edge towards the road was run over for years. side: 1 when the pavement lies at larger x."""
    n = max(1, round((y1 - y0) / long))
    d = (y1 - y0) / n
    for i in range(n):
        lo, hi = y0 + i * d + 0.004, y0 + (i + 1) * d - 0.004
        t = np.unique(np.concatenate([[lo, lo + 0.008, hi - 0.008, hi], np.linspace(lo, hi, 13)]))
        away, lift = luck.gauss(0, 0.004), luck.gauss(0, 0.003)
        ends = np.where((t < lo + 0.004) | (t > hi - 0.004), 0.006, 0.0)
        spot = np.stack([t, np.full(len(t), float(x) * 3 + side)], 1)
        chip = np.clip(_wild(spot, 2.8, 3, seed) - 0.12, 0, 1) * 0.075 * wear + 0.010 + ends
        rows = [(0.0 * t, 0 * t - 0.06), (0.0 * t + ends, 0 * t + top - chip * 1.15 - 0.002), (chip * 0.32, top - chip * 0.42), (chip * 1.1, 0 * t + top - 0.0015), (0 * t + wide - 0.006, 0 * t + top - ends * 0.5), (0 * t + wide, 0 * t + top - 0.008), (0 * t + wide, 0 * t - 0.06)]
        out = np.stack([r[0] for r in rows], 1) + away + _wild(np.repeat(spot, 7, 0) + np.tile(np.arange(7)[:, None] * 5.0, (len(t), 1)), 7.0, 2, seed + 4).reshape(len(t), 7) * 0.0022
        z = np.stack([r[1] for r in rows], 1) + lift
        v = np.stack([x + side * out.ravel(), np.repeat(t, 7), z.ravel()], 1)
        a, b = np.meshgrid(np.arange(len(t) - 1), np.arange(6), indexing="ij")
        a, b = a.ravel(), b.ravel()
        f = np.stack([a * 7 + b, (a + 1) * 7 + b, (a + 1) * 7 + b + 1, a * 7 + b + 1], 1)
        black = np.tile([0.62, 0.34, 0.16, 0.05, 0.05, 0.1, 0.1], len(t)) * np.clip(0.8 + _wild(np.repeat(spot, 7, 0), 1.7, 2, seed + 6), 0.2, 1.6)
        p.add(v, f if side < 0 else f[:, ::-1], look, False, tint=np.full(len(v), luck.gauss(0, 0.08)), soot=np.clip(black, 0, 0.9))
        ring = list(range(7))
        p.sides([ring if side > 0 else ring[::-1], [q + (len(t) - 1) * 7 for q in (ring[::-1] if side > 0 else ring)]], look, False, p.n - len(v))


def _walk(p, edge, side, walk, long, top, luck, laid, seed, wet=0.0, wear=1.0, litter=1.0, color=None):
    """A pavement along y with its kerb at x = edge, weeds in its joints and what people drop. side: 1 when it lies at larger x."""
    x0, x1 = edge + side * 0.16, edge + side * (0.16 + walk)
    _kerbs(p, edge, side, -long / 2, long / 2, top, luck, *(["concrete " + color] if color else []), wear=wear, seed=seed)
    _paved(p, min(x0, x1), max(x0, x1), -long / 2, long / 2, top, luck, laid, x1, seed, min(1.0, wet), 1 - wear, color)
    d = _LAID[laid][0]
    _weeds(p, [(luck.choice([x0, x0, x1 - side * 0.02, x0 + side * d * luck.randrange(max(1, int(walk / d)))]), luck.uniform(-0.5, 0.5) * long, top - 0.004) for _ in range(int(long * 1.7 * wear))], luck)
    _gum(p, min(x0, x1), max(x0, x1), -long / 2, long / 2, top + 0.0012, int(long * walk * 0.7 * wear), luck)
    _bits(p, [(luck.uniform(x0, x1), luck.uniform(-0.5, 0.5) * long, top + 0.002) for _ in range(int(long * walk * 1.1 * litter))], luck)


def _weeds(p, spots, luck, high=0.07):
    """Tufts of grass and small weeds that found a joint."""
    size = high
    for x, y, z in spots:
        tone, high = luck.choice(["paint #4f6a2c", "paint #5d7433", "paint #6d7a3a", "paint #3f5a2a"]), size * luck.choice([0.7, 1.0, 1.0, 1.6, 2.4])
        for _ in range(luck.randint(5, 13)):
            a, h, w = luck.uniform(0, 6.283), high * luck.uniform(0.5, 1.5), luck.uniform(0.0016, 0.0035)
            lean, s, c = luck.uniform(0.2, 0.9) * h, math.sin(a), math.cos(a)
            bx, by = x + luck.gauss(0, 0.010), y + luck.gauss(0, 0.018)
            v = [(bx + c * lean * t * t + e * s * w * (1 - t * 0.9), by + s * lean * t * t - e * c * w * (1 - t * 0.9), z - 0.005 + h * t * (1 - 0.25 * t)) for t in (0, 0.4, 0.75, 1.0) for e in (-1, 1)]
            p.add(v, [[0, 1, 3, 2], [2, 3, 5, 4], [4, 5, 7, 6]], tone, True)


def _bits(p, spots, luck, leaves=0.0):
    """What lies on the ground of every street: cigarette ends, leaves, bottle caps, shreds of paper and small stones.
    leaves: how much more of them, 0 to 1, as where water washed them together."""
    for x, y, z in spots:
        k, a = luck.uniform(0.24, 0.52) if luck.random() < leaves else luck.random(), luck.uniform(0, 6.283)
        c, s = math.cos(a), math.sin(a)
        if k < 0.24:
            r = 0.0039
            p.rod((x, y, z + r), (x + c * 0.018, y + s * 0.018, z + r), r, "paper #d9d5c8", 6).rod((x + c * 0.0181, y + s * 0.0181, z + r), (x + c * 0.027, y + s * 0.027, z + r), r, "paper #b9813f", 6)
        elif k < 0.52:  # a leaf, curled as it dried
            l, w, bend = luck.uniform(0.025, 0.06), luck.uniform(0.012, 0.028), luck.uniform(0.1, 0.5)
            u = np.array([(-1, 0), (-0.5, 0.75), (0.2, 1), (0.75, 0.55), (1.15, 0), (0.75, -0.55), (0.2, -1), (-0.5, -0.75), (0.1, 0.0)])
            q = u * (l / 2, w / 2)
            h = 0.003 + bend * l * (u[:, 0] ** 2 * 0.25 + np.abs(u[:, 1]) * 0.30)
            p.add(np.stack([x + q[:, 0] * c - q[:, 1] * s, y + q[:, 1] * c + q[:, 0] * s, z + h], 1), [[i, (i + 1) % 8, 8] for i in range(8)], luck.choice(["paper #6b4a24", "paper #8a5f26", "paper #594026", "paper #7d6a2c", "paper #45351f"]), True)
        elif k < 0.60:
            p.round([(0.0135, 0), (0.0135, 0.005), (0.011, 0.0065), (0, 0.0065)], (x, y, z), luck.choice(["steel", "paint #a3262a", "paint #2b5a9a", "paint #c79a2b"]), (luck.gauss(0, 8), luck.gauss(0, 8), 0), 12)
        elif k < 0.76:
            w, f = luck.uniform(0.02, 0.07), luck.uniform(0, 6)
            p.here((x, y, z + 0.002), (0, 0, math.degrees(a)))
            p.sheet(lambda u, v: ((u - 0.5) * w * 1.5, (v - 0.5) * w, 0.001 + w * 0.10 * np.abs(np.sin(u * 5 + f) * np.cos(v * 4 + f))), 4, 3, luck.choice(["paper #cfc8b6", "paper #b9b2a0", "paper #a59a86", "paper #c2b593"]))
            p.back()
        else:
            r = luck.uniform(0.003, 0.010)
            v = np.array([(c0, s0, h0) for h0, m in ((0.0, 0.8), (0.55, 1.0), (1.0, 0.45)) for c0, s0 in ((m * math.cos(t), m * math.sin(t)) for t in (0.2, 1.4, 2.7, 3.9, 5.1))]) * r * np.array([1.0, luck.uniform(0.6, 1.0), luck.uniform(0.6, 0.9)])
            v = v + np.array([luck.gauss(0, 0.0008) for _ in range(45)]).reshape(15, 3)
            f = [[i + 5 * j, (i + 1) % 5 + 5 * j, (i + 1) % 5 + 5 * j + 5, i + 5 * j + 5] for j in range(2) for i in range(5)]
            p.add(np.stack([x + v[:, 0] * c - v[:, 1] * s, y + v[:, 1] * c + v[:, 0] * s, z + v[:, 2]], 1), [*f, [10, 11, 12, 13, 14]], "concrete #5f5b54")


def _gum(p, x0, x1, y0, y1, z, count, luck):
    """Old chewing gum, trodden flat."""
    for _ in range(count):
        x, y, r = luck.uniform(x0, x1), luck.uniform(y0, y1), luck.uniform(0.008, 0.017)
        ring = [(x + r * luck.uniform(0.8, 1.15) * math.cos(t), y + r * luck.uniform(0.8, 1.15) * math.sin(t), z) for t in np.arange(9) * 0.698]
        p.add(ring, [list(range(9))], luck.choice(["concrete #2f2d2a", "concrete #3a3733", "concrete #26231f", "concrete #8b877e"]))
