# Modern places: glass houses with round corners, a canopy of timber, lit rooms and the things in them, flower beds and wet
# blocks underfoot. court() at the end sets it all together. Runs after downtown.py, in the same space.


class _Way:
    """A line on the ground that walls, edges and rails follow: (x, y), or (x, y, radius) to go round that corner. For one who walks
    along it, its right side is outside."""

    def __init__(self, points, step=0.10):
        pts, line = [(*q, 0.02)[:3] for q in points], []
        for i, (x, y, r) in enumerate(pts):
            q = np.array((x, y), float)
            if i in (0, len(pts) - 1):
                line.append(q)
                continue
            a, b = np.array(pts[i - 1][:2], float) - q, np.array(pts[i + 1][:2], float) - q
            la, lb = np.linalg.norm(a), np.linalg.norm(b)
            a, b = a / la, b / lb
            half = math.acos(max(-1.0, min(1.0, float(a @ b)))) / 2
            if half > math.pi / 2 - 0.004:  # hardly a corner
                line.append(q)
                continue
            cut = min(r / math.tan(half), la * 0.95, lb * 0.95)
            r, mid = cut * math.tan(half), (a + b) / np.linalg.norm(a + b)
            c, s, e = q + mid * r / math.sin(half), q + a * cut, q + b * cut
            t = math.atan2(s[1] - c[1], s[0] - c[0])
            turn = (math.atan2(e[1] - c[1], e[0] - c[0]) - t + math.pi) % math.tau - math.pi
            n = max(4, int(abs(turn) * r / step))
            line += [c + r * np.array([math.cos(t + turn * k / n), math.sin(t + turn * k / n)]) for k in range(n + 1)]
        self._measured(np.array(line))

    def _measured(self, line):
        self.q = line
        d = np.diff(self.q, axis=0)
        l = np.linalg.norm(d, axis=1)
        self.d = d / l[:, None]
        self.s, self.long = np.concatenate([[0.0], np.cumsum(l)]), float(l.sum())
        n = np.stack([self.d[:, 1], -self.d[:, 0]], 1)
        n = np.vstack([n[:1], n[:-1] + n[1:], n[-1:]])
        self.n = n / np.linalg.norm(n, axis=1, keepdims=True)
        return self

    def beside(self, out):
        """A line that runs so far outside of this one."""
        return _Way.__new__(_Way)._measured(self.q + self.n * out)

    def at(self, s, out=0.0):
        """The place at this length along the line, `out` metres outside of it, and how a thing is turned that looks outside there."""
        k = min(max(int(np.searchsorted(self.s, s, side="right")) - 1, 0), len(self.d) - 1)
        d = self.d[k]
        q = self.q[k] + d * (s - self.s[k])
        return (q[0] + d[1] * out, q[1] - d[0] * out), math.degrees(math.atan2(d[1], d[0]))

    def find(self, x, y):
        """At which length along the line the place (x, y) lies."""
        t = np.clip(((np.array((x, y), float) - self.q[:-1]) * self.d).sum(1), 0, np.diff(self.s))
        far = np.linalg.norm(self.q[:-1] + self.d * t[:, None] - (x, y), axis=1)
        k = int(far.argmin())
        return float(self.s[k] + t[k])

    def seen(self, px, eye=(0.0, 0.0), ahead=90.0):
        """At which length a line of sight meets it: px = how far to the right one looks, as x / y."""
        a = math.radians(ahead)
        f, r = np.array([math.cos(a), math.sin(a)]), np.array([math.sin(a), -math.cos(a)])
        q = self.q - np.array(eye)
        k = (q @ r) - px * (q @ f)
        hit = [i for i in range(len(k) - 1) if k[i] * k[i + 1] <= 0 and (q[i] @ f) > 0]
        i = hit[0]
        return float(self.s[i] + (self.s[i + 1] - self.s[i]) * k[i] / (k[i] - k[i + 1] + 1e-12))

    def piece(self, a=None, b=None, step=None):
        """The points from length a to length b, with the way outside at each. step: at least one point every so many metres."""
        a, b = 0.0 if a is None else a, self.long if b is None else b
        s = np.concatenate([[a], self.s[(self.s > a + 1e-6) & (self.s < b - 1e-6)], [b]])
        if step:
            s = np.unique(np.round(np.concatenate([s, np.linspace(a, b, max(2, int((b - a) / step) + 1))]), 6))
        return s, *(np.stack([np.interp(s, self.s, k[:, j]) for j in (0, 1)], 1) for k in (self.q, self.n))

    def run(self, p, section, look, a=None, b=None, rise=None, soft=False, ends=True, tint=None, step=None):
        """A beam along the line. section: its outline, (outside, up), in a round. rise: says for a length s and a height up of the
        section how high that really is, for what is not level. soft: the section is round."""
        s, q, n = self.piece(a, b, step)
        sec = np.array(section, float)
        m, k = len(s), len(sec)
        z = np.broadcast_to(sec[None, :, 1], (m, k)) if rise is None else np.broadcast_to(rise(s[:, None], sec[None, :, 1]), (m, k))
        v = np.concatenate([q[:, None] + n[:, None] * sec[None, :, :1], z[..., None]], 2)
        j = np.arange(k)
        cols = j if soft else np.stack([j, np.roll(j, -1)], 1).ravel()  # sharp edges: each side has its own points
        c = len(cols)
        f = (np.arange(m - 1)[:, None] * c + (j if soft else j * 2)).ravel()
        g = (np.arange(m - 1)[:, None] * c + (np.roll(j, -1) if soft else j * 2 + 1)).ravel()
        w = v[:, cols].reshape(-1, 3)
        p.add(w, np.stack([f, f + c, g + c, g], 1), look, True, tint=None if tint is None else np.repeat(np.asarray(tint(s), float), c))
        if ends:
            p.add(v[0], [list(range(k))], look).add(v[-1], [list(range(k))[::-1]], look)
        return p

    def box(self, p, s, at, size, look, edge=None, turn=0.0):
        """A box beside the line. at: (outside, up) of its middle; size: (along the line, outwards, up)."""
        (x, y), t = self.at(s, at[0])
        return p.box((x, y, at[1]), size, look, (0, 0, t + turn), edge)


def _bar(x0, x1, z0, z1, e=0.008):
    """The outline of a bar with cut edges, for _Way.run(): from x0 to x1 outwards and from z0 to z1 upwards."""
    e = min(e, (x1 - x0) * 0.4, (z1 - z0) * 0.4)
    return [(x0 + e, z0), (x1 - e, z0), (x1, z0 + e), (x1, z1 - e), (x1 - e, z1), (x0 + e, z1), (x0, z1 - e), (x0, z0 + e)]


def _within_boards(p, outline, turn, wide, gap, z, look, luck, thick=0.022, hole=None, tones=0.13, butts=None):
    """Boards side by side that fill an outline (x, y). turn: which way they run, in degrees. hole: a second outline they leave free.
    butts: about how long one board is, when they meet end to end."""
    a = math.radians(turn)
    u, w = np.array([math.cos(a), math.sin(a)]), np.array([-math.sin(a), math.cos(a)])

    def cuts(ring, at):  # where a line along the boards crosses an outline
        q = np.array(ring, float)
        s, v = q @ u, q @ w - at
        s2, v2 = np.roll(s, -1), np.roll(v, -1)
        on = (v < 0) != (v2 < 0)
        return np.sort(s[on] + (s2[on] - s[on]) * v[on] / (v[on] - v2[on]))
    q = np.array(outline, float) @ w
    at, verts, tints, lies = q.min(), [], [], []
    while at < q.max():
        lo, hi = at + gap / 2, at + wide - gap / 2
        one, two = cuts(outline, lo), cuts(outline, hi)
        if len(one) == len(two) and len(one) >= 2:
            spans = [(one[k], one[k + 1], two[k], two[k + 1]) for k in range(0, len(one) - 1, 2)]
            if hole is not None:
                h1, h2 = cuts(hole, lo), cuts(hole, hi)
                if len(h1) >= 2 and len(h2) >= 2:
                    spans = [s for a0, a1, b0, b1 in spans for s in ((a0, min(a1, h1[0]), b0, min(b1, h2[0])), (max(a0, h1[-1]), a1, max(b0, h2[-1]), b1))]
            for a0, a1, b0, b1 in spans:
                if min(a1 - a0, b1 - b0) < 0.02:
                    continue
                stops = [0.0]
                if butts:
                    x = luck.uniform(0.1, 1.0) * butts
                    while x < min(a1 - a0, b1 - b0) - 0.3:
                        stops.append(x)
                        x += butts * luck.uniform(0.7, 1.3)
                for k, s in enumerate(stops):
                    last = k == len(stops) - 1
                    a, c = a0 + s + (0.0015 if k else 0), a1 if last else a0 + stops[k + 1] - 0.0015
                    b, d = b0 + s + (0.0015 if k else 0), b1 if last else b0 + stops[k + 1] - 0.0015
                    z_ = z + luck.uniform(-0.001, 0.001)
                    verts += [(*(u * x + w * y), z__) for z__ in (z_ - thick, z_) for x, y in ((a, lo), (c, lo), (d, hi), (b, hi))]
                    tints += [luck.gauss(0, tones)] * 8
                    off = luck.uniform(0, 40)
                    lies += [(x + off, y - at + off, 0.0) for _ in (0, 1) for x, y in ((a, lo), (c, lo), (d, hi), (b, hi))]
        at += wide
    n = len(verts) // 8
    f = np.array([(0, 3, 2, 1), (4, 5, 6, 7), (0, 1, 5, 4), (1, 2, 6, 5), (2, 3, 7, 6), (3, 0, 4, 7)])
    p.add(verts, (np.arange(n)[:, None, None] * 8 + f[None]).reshape(-1, 4), look, tint=np.array(tints), place=np.array(lies))
    return p


def _flat_round(p, outline, z, look, tint=None):
    """A flat face with any outline (x, y): one wide polygon, cut into triangles."""
    from mathutils.geometry import tessellate_polygon
    q = [Vector((float(x), float(y), 0.0)) for x, y in outline]
    zs = [z(x, y) if callable(z) else z for x, y in outline]
    p.add([(v.x, v.y, h) for v, h in zip(q, zs)], [list(t) for t in tessellate_polygon([q])], look, tint=tint)
    return p


# Glass in the rain ----------------------------------------------------------------------------------------------------------
def _drop_look():
    """A drop on a pane: it bends the light that comes through, so it shows the sky at its foot and the ground at its head."""
    m = material("#ffffff", roughness=0.0)
    t = m.node_tree
    g = _Nodes(t)
    bend = g.node("BsdfRefraction", {"Color": (0.93, 0.96, 1.0, 1.0), "Roughness": 0.0, "IOR": 1.33})
    shine = g.node("BsdfGlossy", {"Color": (1.0, 1.0, 1.0, 1.0), "Roughness": 0.02})
    mix = t.nodes.new("ShaderNodeMixShader")
    place = g.node("NewGeometry")
    straight = g.math("ABSOLUTE", g.vector("DOT_PRODUCT", g.out(place, "Incoming"), g.out(place, "Normal")))
    g.put(mix.inputs[0], (1 - straight) ** 4 * 0.7 + 0.05)
    t.links.new(bend.outputs[0], mix.inputs[1])
    t.links.new(shine.outputs[0], mix.inputs[2])
    t.links.new(mix.outputs[0], next(n for n in t.nodes if n.type == "OUTPUT_MATERIAL").inputs["Surface"])
    m["plain"] = True
    return m


def _drops_on(p, way, a, b, z0, z1, luck, count=400, runs=12, out=0.008, size=1.0, low=None):
    """Rain on a pane that stands on a line from length a to length b: drops of all sizes, and runs that wander down. count: drops on
    a pane of two by three metres. low: says for a length how high the pane is there, when its top is not level."""
    if "glass drop" not in _looks:
        _looks["glass drop"] = _drop_look()
        _looks["glass drop"].name = "glass drop"
    rng = np.random.default_rng(luck.randrange(99999))
    n = int(count * (b - a) * (z1 - z0) / 6)
    if n < 1:
        return p
    s, z = rng.uniform(a + 0.05, b - 0.05, n), z0 + (z1 - z0) * rng.random(n)
    r = (0.0016 + 0.0046 * rng.random(n) ** 3.2) * size
    tall = rng.uniform(1.0, 1.7, n)
    q, way_ = np.stack([np.interp(s, way.s, way.q[:, k]) for k in (0, 1)], 1), np.stack([np.interp(s, way.s, way.n[:, k]) for k in (0, 1)], 1)
    side = np.stack([-way_[:, 1], way_[:, 0]], 1)
    t = np.arange(7) * math.tau / 7
    ring = np.concatenate([np.stack([np.cos(t) * k, np.sin(t) * k, np.full(7, h)], 1) for k, h in ((1.0, 0.0), (0.72, 0.40))] + [[(0, 0, 0.56)]])  # across, up, out
    x, y, h = ring[:, 0] * r[:, None], ring[:, 1] * (r * tall)[:, None], ring[:, 2] * r[:, None] + out
    v = np.stack([q[:, None, 0] + side[:, None, 0] * x + way_[:, None, 0] * h, q[:, None, 1] + side[:, None, 1] * x + way_[:, None, 1] * h, z[:, None] + y], 2).reshape(-1, 3)
    k, i = np.arange(7), np.arange(n)[:, None] * 15
    f4 = np.concatenate([(i + np.stack([k, np.roll(k, -1), np.roll(k, -1) + 7, k + 7], 1)[:, None].reshape(-1, 4)[None, j]) for j in range(7)]).reshape(-1, 4)
    f3 = np.concatenate([(i + np.array([j + 7, (j + 1) % 7 + 7, 14])[None]) for j in range(7)]).reshape(-1, 3)
    p.add(v, (f4, f3), "glass drop", True)
    for _ in range(int(runs * (b - a) * (z1 - z0) / 6)):  # water that found its way down
        s0, top, long = luck.uniform(a + 0.08, b - 0.08), luck.uniform(z0 + 0.5, z1), luck.uniform(0.25, 1.6)
        m, w = 14, luck.uniform(0.0012, 0.0032) * size
        u = np.linspace(0, 1, m)
        zs = np.maximum(top - u * long, z0 + 0.01)
        ss = s0 + np.cumsum(rng.normal(0, 0.0035, m)) * size
        pq, pn = np.stack([np.interp(ss, way.s, way.q[:, k]) for k in (0, 1)], 1), np.stack([np.interp(ss, way.s, way.n[:, k]) for k in (0, 1)], 1)
        ps = np.stack([-pn[:, 1], pn[:, 0]], 1)
        w = w * (0.55 + 0.45 * u + 1.2 * (u > 0.93)) * rng.uniform(0.6, 1.3, m)
        rows = []
        for e, h in ((-1, 0.0), (-0.5, 0.75), (0.5, 0.75), (1, 0.0)):
            rows.append(np.column_stack([pq + ps * (e * w)[:, None] + pn * (out + h * w)[:, None], zs]))
        v = np.stack(rows, 1).reshape(-1, 3)
        i = (np.arange(m - 1)[:, None] * 4 + np.arange(3)).ravel()
        p.add(v, np.stack([i, i + 1, i + 5, i + 4], 1), "glass drop", True)
    return p


def _pane_on(p, way, a, b, z0, z1, look="glass #d8e2e6 0.84 0.16", rise=None, thick=0.012):
    """A pane of glass along a line, bent where the line is bent."""
    return way.run(p, [(-thick / 2, z0), (thick / 2, z0), (thick / 2, z1), (-thick / 2, z1)], look, a, b, rise, ends=False)


# The houses -----------------------------------------------------------------------------------------------------------------
def _glass_front(p, way, posts, z0, z1, luck, rise=None, glass="glass #d8e2e6 0.84 0.16", wide=0.075, deep=0.24, look="paint #12151a", drops=500, runs=14, sill=0.11, foot=0.12):
    """Tall panes between thin black posts, on a low sill. posts: at which lengths of the line they stand. rise: for a head that is
    not level, how high the pane reaches at a length and a height."""
    a, b = posts[0], posts[-1]
    if sill:
        way.run(p, _bar(-deep + 0.06, foot, 0.0, sill, 0.006), look, a, b)
        way.run(p, _bar(-0.05, 0.035, sill, sill + 0.05, 0.004), look, a, b)
    head = [(-0.05, z1 - 0.055), (0.035, z1 - 0.055), (0.035, z1), (-0.05, z1)]
    way.run(p, head, look, a, b, None if rise is None else (lambda s, up: rise(s, z1) + (up - z1)))
    top = lambda s: z1 if rise is None else float(rise(s, z1))
    for s in posts:
        h = top(s) - z0
        way.box(p, s, (-deep / 2 + 0.055, z0 + h / 2), (wide, deep, h), look, 0.006)
        way.box(p, s, (0.056, z0 + h / 2), (wide * 0.62, 0.012, h), look, 0.003)
    for s, e in zip(posts, posts[1:]):
        _pane_on(p, way, s + wide / 2, e - wide / 2, z0 + 0.03, z1 - 0.05, glass, None if rise is None else (lambda s_, up: np.where(up > (z0 + z1) / 2, rise(s_, z1) - 0.05, up)))
        if drops:
            _drops_on(p, way, s + wide / 2, e - wide / 2, z0 + 0.05, min(top(s), top(e)) - 0.06, luck, drops, runs)
    return p


def _blades(p, way, z0, z1, luck, a=None, b=None, step=0.068, deep=0.075, look="paint #191d23"):
    """Thin black blades one over the other that hide a wall, tilted so that rain runs off them."""
    way.run(p, [(-0.03, z0), (-0.02, z0), (-0.02, z1), (-0.03, z1)], "paint #06080a", a, b)
    n = max(1, round((z1 - z0) / step))
    for k in range(n):
        z = z0 + (k + 0.5) * (z1 - z0) / n
        way.run(p, [(0.0, z + 0.024), (deep * 0.6, z + 0.010), (deep, z - 0.012), (deep - 0.004, z - 0.022), (deep * 0.55, z + 0.001), (0.0, z + 0.014)], look, a, b, soft=True)
    return p


def _between_ways(p, one, two, z, look, n=90):
    """A flat face between two lines that run side by side."""
    v = []
    for w in (one, two):
        s = np.linspace(0, w.long, n)
        v.append(np.stack([np.interp(s, w.s, w.q[:, 0]), np.interp(s, w.s, w.q[:, 1]), np.full(n, z)], 1))
    i = np.arange(n - 1)
    return p.add(np.concatenate(v), np.stack([i, i + 1, i + 1 + n, i + n], 1), look)


def _canopy_on(p, edge, inner, z, luck, look="paint #4d555e", under="paint #0e1216", boards="wood #6a4f38", turn=None, wide=0.115, closed=()):
    """A roof that stands far out, with a stepped edge, a black border below and a ceiling of timber boards. edge: the line of its rim;
    inner: the line where the boards begin; closed: more corners that close the outline at the back. turn: which way the boards run."""
    for x0, x1, a, b in ((-0.34, 0.0, 0.0, 0.205), (-0.34, -0.055, 0.205, 0.255), (-0.34, -0.025, 0.255, 0.40), (-0.34, -0.075, 0.40, 0.445), (-0.34, -0.045, 0.445, 0.485)):
        edge.run(p, _bar(x0, x1, z + a, z + b, 0.007), look)
    _between_ways(p, edge.beside(-0.02), inner.beside(0.02), z + 0.004, under)
    inner.run(p, _bar(0.0, 0.03, z - 0.004, z + 0.07, 0.004), under)
    outline = [*inner.q, *closed]
    _within_boards(p, outline, turn, wide, 0.011, z + 0.055, boards, luck, 0.024, tones=0.16, butts=3.4)
    _flat_round(p, outline, z + 0.075, "black")
    _flat_round(p, [*edge.beside(-0.3).q, *closed], z + 0.40, "concrete #55585a")
    return p


def _with_lamps(p, name, at=(0, 0, 0), turn=0.0):
    """Puts a finished thing into the scene, with the light it gives."""
    o = _on_its_feet(p.done(name), at, turn)
    for one in p.lamps:
        data, spot, way = _lamp(*one)
        l = bpy.data.objects.new("Lamp", data)
        scene.collection.objects.link(l)
        l.parent, l.location, l.rotation_euler = o, spot, way
        l.visible_camera = l.visible_glossy = False
    return o


def _court_drum(luck):
    """The house on the right: a bent glass wall under black blades, a round canopy over both, and a glass storey on top."""
    p, eye = _Parts(luck.randrange(9999)), lambda px: (px - 960) / 1333.33
    foot = _Way([(2.62, 19.6), (1.70, 12.62, 3.0), (9.43, 3.52), (13.4, -1.15)])
    glass = foot.beside(-0.11)
    first = [glass.seen(eye(k)) for k in (1266, 1498, 1821)]
    posts = [0.05, 2.35, 4.6] + first + [first[-1] + 2.12 * k for k in range(1, 6) if first[-1] + 2.12 * k < glass.long]
    _glass_front(p, glass, posts, 0.14, 3.53, luck)
    _blades(p, glass, 3.56, 5.38, luck)
    glass.run(p, _bar(-0.05, 0.095, 3.49, 3.565, 0.006), "paint #12151a")
    for s in (first[0], first[0] + 8.5):  # a seam in the blades
        glass.box(p, s, (0.082, 4.47), (0.035, 0.03, 1.82), "paint #12151a", 0.004)
    edge = _Way([(6.5, 29.9), (-2.667, 11.487, 4.7), (13.5, -1.83)])
    inner = _Way([(6.6, 29.3), (-1.509, 12.525, 3.6), (13.5, -1.1)])
    _canopy_on(p, edge, inner, 5.40, luck, turn=-42.0, closed=[(16, 30)])
    # the storey over it
    up = _Way([(0.95, 16.2), (-1.02, 10.58, 1.3), (8.2, 2.05)])
    a = [up.seen(eye(k)) for k in (996, 1077, 1190)]
    _glass_front(p, up, [0.05, a[0] - 2.6, *a, a[-1] + 1.3, a[-1] + 2.6, a[-1] + 5.2], 5.95, 9.3, luck, glass="glass #a9dbe6 0.74 0.30", drops=300, runs=22, sill=0)
    up.run(p, _bar(-0.10, 0.10, 5.84, 6.02, 0.01), "paint #4d555e")
    up.run(p, _bar(-0.10, 0.16, 9.25, 9.7, 0.01), "paint #4d555e")
    back = [(9.0, 16.2)]
    _flat_round(p, [*up.beside(-0.12).q, *back], 5.98, "wood #8a7a68")
    _flat_round(p, [*up.beside(-0.12).q, *back], 9.2, "plaster #d5d8da")
    _flat_round(p, [*up.q, *back], 9.7, "concrete #55585a")
    inside = up.beside(-0.55)
    for k in range(26):  # pale curtains
        s = inside.long * (0.30 + 0.62 * k / 26)
        inside.box(p, s, (0.05 * math.sin(k * 2.1), 7.6), (0.16, 0.05, 3.1), "cloth #b9c0c6", 0.02, 25 * math.sin(k * 1.3))
    p.lamp((3.0, 12.0, 8.9), 260, "#dfe9f5", 4.0, 4.0, (3.0, 12.0, 0))
    _flat_round(p, [*glass.beside(-0.10).q, (17.5, -1.0), (17.5, 30.0), (3.4, 30.0)], 5.45, "black")
    return [_with_lamps(p, "Drum"), *_court_gym(glass, luck)]


def _court_gym(glass, luck):
    """The room behind the bent glass: boards, a pale ceiling, timber slats before a strip of light, long curtains and machines."""
    p, out = _Parts(luck.randrange(9999)), []
    p.dry = True
    room = [*glass.beside(-0.10).q, (17.5, -1.0), (17.5, 30.0), (3.4, 30.0)]
    _within_boards(p, room, -62.0, 0.145, 0.0022, 0.066, "timber #c39a70 0.6", luck, 0.02, tones=0.08, butts=1.9)
    _flat_round(p, room, 0.03, "black")
    _flat_round(p, room, 3.50, "smooth #d8d3d0")
    band = _Way([(6.6, 27.4), (12.3, 18.4, 0.5), (9.2, 12.9)])
    band.run(p, _bar(-0.30, 0.0, 2.10, 2.16, 0.004), "smooth #4a4038")
    _slats(p, band, 2.12, 2.80, "timber #d2a477 0.4", step=0.078, glow="glow #ffdcb0 9")
    band.run(p, _bar(-0.30, -0.02, 2.80, 3.5, 0.004), "smooth #d8cfc6")
    for s in np.arange(1.0, band.long, 2.4):  # the light that comes out over the slats
        (x, y), t = band.at(float(s), 0.05)
        p.lamp((x, y, 2.86), 26, "#ffc992", 2.2, 0.05, (x, y, 9))
    # behind the slats: a dark strip of windows with the last light in them, over a timber wall
    back = _Way([(5.4, 30.0), (13.6, 17.0), (15.5, 11.0)])
    back.run(p, [(-0.05, 0.05), (0.0, 0.05), (0.0, 1.0), (-0.05, 1.0)], "timber #a9774a 0.3")
    back.run(p, [(-0.05, 1.0), (0.0, 1.0), (0.0, 2.3), (-0.05, 2.3)], "glow #54678f 0.42")
    for k in range(int(back.long / 1.15) + 1):
        back.box(p, 0.05 + k * 1.15, (0.03, 1.65), (0.06, 0.06, 1.3), "dark", 0.004)
    back.run(p, _bar(0.0, 0.10, 1.0, 1.05, 0.004), "dark")
    # what one sees through the bent pane: curtains, a timber wall and a pale round one
    wall = _Way([(2.75, 17.2), (4.4, 20.0), (7.4, 23.5)])
    wall.run(p, [(-0.05, 0.05), (0.0, 0.05), (0.0, 3.5), (-0.05, 3.5)], "smooth #cdbfae")
    _curtain_on(p, _Way([(3.0, 16.9), (4.9, 19.3)]), 0.08, 3.46, luck, look="sheer #cbb9a8 0.45", fold=0.17, deep=0.06)
    _curtain_on(p, _Way([(4.9, 18.9), (5.5, 19.4)]), 0.08, 3.46, luck, look="sheer #8f83a6 0.55", fold=0.14, deep=0.05)
    p.box((5.95, 18.9, 1.78), (0.9, 0.10, 3.44), "timber #8a6844 0.3", (0, 0, 38), 0.006)
    p.round([(0.42, 0.06), (0.42, 3.5)], (6.95, 19.2, 0), "smooth #ddd3c6", None, 48, open=True)
    for x, y, w in ((5.6, 13.0, 330), (10.0, 9.6, 330), (8.6, 16.4, 300)):  # one light from above and one that lights the ceiling
        p.lamp((x, y, 3.42), w, "#ffd6ae", 3.0, 3.0, (x, y, 0)).lamp((x, y, 1.9), w * 0.55, "#ffe2ce", 3.5, 3.5, (x, y, 9))
    out.append(_with_lamps(p, "Gym"))

    def add(name, x, y, turn=0.0, size=1.0, z=0.066, **said):
        out.append(put(name, (x, y, z), turn, size, seed=said.pop("seed", luck.randrange(3)), **said))
    add("concrete column", 6.24, 11.07, 20, radius=0.594, high=3.44)
    add("treadmill", 4.71, 13.69, -61, 0.97)
    add("treadmill", 5.50, 12.24, -61, 0.97)
    add("cross trainer", 4.58, 14.85, 226)
    add("cross trainer", 6.55, 17.4, 200)
    add("exercise bike", 6.62, 9.55, 32)
    add("weight rack", 8.05, 11.7, -38)
    add("gym bench", 7.35, 14.7, 74)
    add("gym bench", 10.6, 15.6, 60)
    add("weight rack", 9.3, 17.2, -30, color="#3a3f47")
    add("dumbbell rack", 11.2, 18.2, -58)
    add("gym ball", 7.7, 18.2, color="#8b8f94")
    add("tub palm", 2.86, 13.75, 10, 1.0, high=2.15, seed=0, pot="#7e8890")
    add("tub palm", 3.18, 13.05, 130, 0.86, high=1.6, seed=1, pot="#8d8b88", leaves=11)
    add("tub palm", 8.9, 20.2, 40, 1.0, high=2.0, seed=2)
    add("tub palm", 11.4, 17.0, 90, 1.0, high=2.0, seed=0)
    add("tub palm", 2.7, 15.4, 90, 0.7, high=1.2, seed=1)
    return out


def _court_lounge(luck):
    """The house on the left: its black rim rises towards us, tall panes stand under it, and a black wall ends it."""
    p, eye = _Parts(luck.randrange(9999)), lambda px: (px - 960) / 1333.33
    wall = _Way([(-15.0, 8.18), (-2.19, 17.70), (-3.2, 19.6)])
    lean = lambda x, y: np.maximum(((-3.94 - x) * 0.8027 + (16.40 - y) * 0.5963) / 2.18, -1.3)  # how far towards us, where it is higher
    low, high = lambda t: 4.62 + 0.29 * t, lambda t: 5.755 + 0.385 * t
    along = lambda w: (lambda s, w=w: lean(np.interp(s, w.s, w.q[:, 0]), np.interp(s, w.s, w.q[:, 1])))
    t = along(wall)
    marks = [wall.seen(eye(k)) for k in (150, 303, 430, 533, 622, 715, 789)]
    posts = [marks[0] - 1.42 * k for k in range(6, 0, -1)] + marks[:5]
    _glass_front(p, wall, posts, 0.08, 4.6, luck, lambda s, up: low(t(s)), "glass #dce6ea 0.86 0.13", deep=0.20, drops=420, runs=16, sill=0.08, foot=0.05)
    a, b = marks[4], marks[6] + 0.10
    wall.run(p, _bar(-0.10, 0.075, 0.0, 3.93, 0.008), "paint #161b21", a, b)
    _glass_front(p, wall, marks[4:], 3.93, 4.6, luck, lambda s, up: low(t(s)), "glass #dce6ea 0.80 0.16", deep=0.16, drops=250, runs=5, sill=0)
    wall.run(p, _bar(-0.10, 0.0, 0.0, 3.9), "paint #161b21", b, wall.long)
    rim = _Way([(-14.83, 7.95), (-1.15, 18.13, 1.4), (-4.7, 22.6)])
    tr = along(rim)
    edge = lambda s, up: low(tr(s)) + up * (high(tr(s)) - low(tr(s)))
    rim.run(p, _bar(-0.36, 0.0, 0.0, 1.0), "paint #20262e", rise=edge, step=1.0)
    rim.run(p, _bar(-0.42, 0.018, 1.0, 1.022, 0.004), "paint #2a313a", rise=edge, step=1.0)
    roof = [*rim.beside(-0.2).q, (-9.5, 26.5), (-20.5, 17.5)]
    _flat_round(p, roof, lambda x, y: float(high(lean(x, y))) - 0.12, "concrete #4a4d50")
    _flat_round(p, roof, lambda x, y: float(low(lean(x, y))) + 0.03, "plastic #4c4844")
    return [_with_lamps(p, "Lounge house"), *_court_books(wall, lambda x, y: float(low(lean(x, y))), luck)]


def _court_books(wall, top, luck):
    """The room on the left: tall bookcases under lit flutes, round walls, a thin curtain and two soft sofas. top: how high the
    ceiling is over a place."""
    p, out = _Parts(luck.randrange(9999)), []
    p.dry = True
    floor = [*wall.beside(-0.05).q, (-4.6, 27.0), (-20.0, 16.5)]
    _flat_round(p, floor, 0.055, "smooth #a99379")
    _flat_round(p, floor, lambda x, y: top(x, y) + 0.02, "plastic #575049")
    # small lamps in the ceiling
    for x, y in ((-7.95, 17.1), (-9.75, 20.8), (-9.9, 22.7), (-5.87, 15.06), (-5.84, 17.5), (-9.9, 18.6), (-7.2, 15.6), (-10.6, 15.4)):
        z = top(x, y) - 0.002
        p.round([(0.062, 0), (0.062, -0.012), (0.045, -0.014)], (x, y, z), "dark", None, 20, open=True).round([(0.044, 0), (0, 0.0005)], (x, y, z - 0.008), "glow #ffe2bd 14", None, 18, open=True)
    # the flutes over the right bookcase and the wall that holds it
    _flutes(p, [(-7.02, 18.48), (-4.80, 18.48)], 3.27, 4.72, 0.205, 0.075, "smooth #d9c2a0")
    p.lamp((-5.9, 18.30, 4.62), 34, "#ffcf98", 2.1, 0.06, (-5.9, 18.42, 0))
    p.box((-5.9, 18.95, 2.4), (2.5, 0.12, 4.8), "smooth #4e4238").box((-4.55, 18.3, 2.35), (0.5, 0.9, 4.7), "smooth #2a2623", edge=0.01)
    p.box((-6.98, 18.35, 1.80), (0.52, 0.10, 3.50), "smooth #dccbb1", (0, 0, 12), 0.01)
    # the round fluted wall and the pale one with a slot
    _flutes(p, [(-8.35, 17.9), (-7.95, 16.95, 0.45), (-7.0, 17.15, 0.45), (-6.9, 18.2)], 0.05, 3.62, 0.062, 0.016, "smooth #d3bd99", hollow=False)
    p.box((-7.55, 14.55, 1.52), (0.82, 0.12, 2.96), "smooth #e3d3ba", (0, 0, 6), 0.02).box((-7.50, 14.48, 2.42), (0.026, 0.02, 0.62), "dark", (0, 18, 6), 0.004)
    # the left bookcase stands under big folds
    _flutes(p, [(-9.86, 13.98), (-8.52, 13.98)], 3.77, 5.6, 0.215, 0.10, "smooth #d9c2a0")
    p.lamp((-9.2, 13.78, 5.42), 46, "#ffcf98", 1.3, 0.06, (-9.2, 13.92, 0))
    p.box((-9.2, 14.45, 2.8), (1.42, 0.12, 5.6), "smooth #3c342d")
    p.box((-10.75, 14.1, 1.75), (1.65, 0.12, 3.4), "smooth #dcc9ab", edge=0.01).box((-10.75, 14.0, 3.52), (1.7, 0.10, 0.03), "glow #ffdcae 5", edge=0.004)
    p.lamp((-10.75, 13.9, 3.45), 30, "#ffcf98", 1.6, 0.05, (-10.75, 14.02, 0))
    _curtain_on(p, _Way([(-8.62, 13.45), (-7.62, 14.20)]), 0.06, 5.1, luck, look="sheer #b7aaa0 0.62", fold=0.15, deep=0.05)
    # the back: dark walls, a window with the evening in it
    p.box((-10.6, 24.0, 2.6), (12.5, 0.2, 5.2), "smooth #4c4540", (0, 0, 24))
    p.box((-9.05, 21.0, 2.55), (1.5, 0.05, 1.5), "glow #7f8fc0 0.55", edge=0.004).box((-9.05, 20.95, 2.55), (0.05, 0.05, 1.5), "dark")
    for x, y, w, z in ((-6.0, 16.9, 150, 4.35), (-8.6, 15.6, 130, 4.6), (-9.3, 19.4, 120, 4.6)):
        p.lamp((x, y, z), w, "#ffcb96", 1.2, 1.2, (x, y, 0))
    p.lamp((-6.4, 16.2, 0.5), 30, "#ffd2a4", 2.0, 2.0, (-6.4, 16.2, 9))
    out.append(_with_lamps(p, "Lounge"))

    def add(name, x, y, turn=0.0, size=1.0, z=0.055, **said):
        out.append(put(name, (x, y, z), turn, size, seed=said.pop("seed", luck.randrange(3)), **said))
    add("bookcase", -5.86, 18.5, 0, wide=1.94, high=3.20, rows=7, cols=10, color="#8a6a4c", back="#6b5442", full=0.9)
    add("bookcase", -9.19, 14.0, 0, wide=1.28, high=3.70, rows=7, cols=6, color="#6d5644", back="#2c2623", full=0.8)
    add("round sofa", -5.62, 16.95, 8, 1.0, wide=2.25, bend=0.5, cushions=0, color="#d8c4a4")
    add("round sofa", -6.75, 15.35, 200, 0.92, wide=1.55, bend=1.0, cushions=0, color="#c9ab88")
    return out


def _court_link(luck):
    """The low house between them, with the double door."""
    p, eye = _Parts(luck.randrange(9999)), lambda px: (px - 960) / 1333.33
    front = _Way([(-2.75, 18.33), (-0.2, 18.33), (2.75, 16.36)])
    at = [front.seen(eye(k)) for k in (799, 872, 946, 1058, 1141)]
    front.run(p, _bar(-0.45, 0.13, 3.12, 3.97, 0.01), "paint #2c343d")
    front.run(p, _bar(-0.50, 0.15, 3.97, 4.0, 0.004), "paint #343d47")
    _glass_front(p, front, at[:3], 0.07, 3.12, luck, None, "glass #dce3e6 0.72 0.30", deep=0.16, drops=120, runs=6, sill=0.07, foot=0.03)
    _glass_front(p, front, at[3:], 0.07, 3.12, luck, None, "glass #dce3e6 0.72 0.26", deep=0.16, drops=120, runs=6, sill=0.07, foot=0.03)
    front.run(p, _bar(-0.10, 0.03, 0.0, 3.12), "paint #161a1f", at[4] - 0.02, front.long)
    front.run(p, _bar(-0.10, 0.03, 0.0, 3.12), "paint #161a1f", 0.0, at[0])
    # the double door and the light over it
    a, b = at[2] + 0.07, at[3] - 0.07
    (x, y), turn = front.at((a + b) / 2)
    w = b - a
    p.here((x, y, 0), (0, 0, turn))
    dark = "paint #15191e"
    for x0 in (-w / 2 - 0.04, w / 2 + 0.04):
        p.box((x0, -0.02, 1.56), (0.09, 0.20, 3.12), dark)
    for z in (2.50, 2.66):
        p.box((0, -0.02, z), (w, 0.14, 0.07), dark)
    p.box((0, 0.0, 2.92), (0.05, 0.05, 0.5), dark)
    for z0, z1 in ((2.69, 3.12), (2.53, 2.63)):
        p.box((0, 0.0, (z0 + z1) / 2), (w, 0.012, z1 - z0), "glass #dce3e6 0.72 0.24", edge=0.001)
    for s in (-1, 1):
        c, l = s * w / 4, w / 2 - 0.012
        p.frame((c, -0.02, 1.25), (l, 2.40), 0.115, 0.055, dark)
        p.box((c, -0.02, 0.20), (l - 0.2, 0.05, 0.16), dark)
        p.box((c, -0.02, 1.30), (l - 0.21, 0.014, 2.2), "glass #dce3e6 0.74 0.22", edge=0.001)
        p.rod((s * 0.075, -0.105, 0.62), (s * 0.075, -0.105, 1.72), 0.014, "steel", 10)
        for z in (0.74, 1.60):
            p.rod((s * 0.075, -0.105, z), (s * 0.075, -0.03, z), 0.009, "steel", 6)
    p.back()
    _flat_round(p, [*front.beside(-0.2).q, (4.6, 21.5), (-2.4, 23.5)], 3.92, "concrete #55585a")
    q = _Parts(luck.randrange(9999))
    q.dry = True
    room = [*front.beside(-0.10).q, (4.6, 21.5), (-2.4, 23.5)]
    _flat_round(q, room, 0.05, "smooth #a79c8d")
    _flat_round(q, room, 3.10, "smooth #d2c8bb")
    q.box((0.4, 22.4, 1.55), (8.0, 0.15, 3.1), "smooth #d6bfa3", (0, 0, -12))
    q.box((-1.2, 20.6, 1.5), (0.5, 0.5, 2.9), "smooth #e2cfb4").box((0.75, 20.2, 1.35), (0.06, 1.8, 2.7), "timber #8a6844 0.3", (0, 0, -34), 0.006)
    _curtain_on(q, _Way([(1.35, 17.95), (2.5, 17.2)]), 0.08, 3.05, luck, look="sheer #aeb0bd 0.6", fold=0.15, deep=0.05)
    _curtain_on(q, _Way([(-2.5, 18.75), (-1.75, 18.75)]), 0.08, 3.05, luck, look="sheer #c9b8a4 0.6", fold=0.15, deep=0.05)
    q.lamp((0.2, 20.2, 3.0), 90, "#ffcc98", 2.0, 1.4, (0.2, 20.2, 0))
    return [_with_lamps(p, "Link"), _with_lamps(q, "Link room")]


# The ground -----------------------------------------------------------------------------------------------------------------
def _lies_in(q, outline):
    """Which of many places (x, y) lie within an outline."""
    q, ring = np.asarray(q, float), np.asarray(outline, float)
    a, b, inside = ring, np.roll(ring, -1, 0), np.zeros(len(q), bool)
    for (x0, y0), (x1, y1) in zip(a, b):
        if y0 != y1:
            inside ^= ((y0 > q[:, 1]) != (y1 > q[:, 1])) & (q[:, 0] < (x1 - x0) * (q[:, 1] - y0) / (y1 - y0) + x0)
    return inside


def _strewn(outline, per, rng):
    """Places by chance within an outline, so many on a square metre."""
    ring = np.asarray(outline, float)
    lo, hi = ring.min(0), ring.max(0)
    q = rng.uniform(lo, hi, (int(per * np.prod(hi - lo)), 2))
    return q[_lies_in(q, ring)]


def _wet_block_look(color="#5d6872", film=1.0):
    """Stone blocks in the rain: a thin film of water lies on them, broken by their grain, so that lamps leave long soft streaks."""
    m = material(color, roughness=0.7)
    g = _Nodes(m.node_tree)
    s = next(n for n in m.node_tree.nodes if n.type == "BSDF_PRINCIPLED").inputs
    at = g.out(g.node("NewGeometry"), "Position")
    big, mid, fine, tiny = g.noise(at, 0.7, 4, 0.6), g.noise(at, 7.0, 4, 0.6), g.noise(at, 46.0, 3, 0.6), g.noise(at, 230.0, 2, 0.6)
    c = g.shade(rgb(color)[:3], g.line(mid, 0.3, 0.7, 0.80, 1.14) * g.line(fine, 0.3, 0.7, 0.86, 1.12) * g.line(tiny, 0.3, 0.7, 0.88, 1.12))
    c = g.vector("MULTIPLY", c, g.vector("ADD", g.stored("tint"), (1.0, 1.0, 1.0)))
    g.put(s["Base Color"], g.shade(c, 0.62))
    s["Roughness"].default_value = 0.5
    grain = fine * 0.55 + tiny * 0.45
    g.put(s["Normal"], g.out(g.node("Bump", {"Height": grain, "Strength": 0.5, "Distance": 0.004}), "Normal"))
    film_ = g.line(big * 0.55 + mid * 0.45, 0.36, 0.62, 0.55, 1.0) * film
    g.put(s["Coat Weight"], film_)
    g.put(s["Coat Roughness"], g.line(mid * 0.5 + big * 0.5, 0.35, 0.62, 0.23, 0.10))
    g.put(s["Coat Normal"], g.out(g.node("Bump", {"Height": grain, "Strength": 0.16, "Distance": 0.0025}), "Normal"))
    s["Specular IOR Level"].default_value = 0.35
    m["plain"] = True
    return m


def _blocks_in(p, outline, turn, luck, wide=0.125, longs=(0.125, 0.1875, 0.25, 0.25), thick=0.05, look="wet blocks", lie=None, tones=0.30, gap=0.006, edge=0.004):
    """Small blocks laid in courses, within an outline (x, y). turn: which way the courses run, in degrees. lie: says for many places
    (n, 2) how high the ground is there. Every block has its own shade and leans a little its own way."""
    rng = np.random.default_rng(luck.randrange(99999))
    a = math.radians(turn)
    u, w = np.array([math.cos(a), math.sin(a)]), np.array([-math.sin(a), math.cos(a)])
    ring = np.asarray(outline, float)
    s, v = ring @ u, ring @ w
    c, l = [], []
    for k in range(int((v.max() - v.min()) / wide) + 1):
        size = rng.choice(longs, int((s.max() - s.min()) / min(longs)) + 2)
        end = s.min() - rng.uniform(0, 0.25) + np.cumsum(size)
        keep = end < s.max() + 0.3
        c.append(np.stack([end[keep] - size[keep] / 2, np.full(keep.sum(), v.min() + (k + 0.5) * wide)], 1))
        l.append(size[keep])
    c, l = np.concatenate(c), np.concatenate(l)
    q = c[:, :1] * u + c[:, 1:] * w
    keep = _lies_in(q, ring)
    q, l = q[keep], l[keep]
    n = len(q)
    h = lie(q) if lie else np.zeros(n)
    rise = np.stack([(lie(q + d * 0.1) - lie(q - d * 0.1)) / 0.2 if lie else np.zeros(n) for d in (u, w)], 1) + rng.normal(0, 0.0045, (n, 2))
    h = h + rng.normal(0, 0.0006, n)
    sign = np.array([(-1, -1), (1, -1), (1, 1), (-1, 1)], float)
    half = np.stack([l / 2 - gap / 2, np.full(n, wide / 2 - gap / 2)], 1)
    rows = []
    for inset, down in ((0.0, thick), (0.0, edge), (edge, 0.0)):
        at = sign[None] * (half[:, None] - inset)
        z = h[:, None] + (at * rise[:, None]).sum(2) - down
        xy = q[:, None] + at[..., :1] * u + at[..., 1:] * w
        rows.append(np.concatenate([xy, z[..., None]], 2))
    v = np.concatenate(rows, 1).reshape(-1, 3)
    k = np.arange(4)
    f = np.concatenate([np.stack([k + b, np.roll(k, -1) + b, np.roll(k, -1) + b + 4, k + b + 4], 1) for b in (0, 4)] + [[(8, 9, 10, 11)]])
    kind = rng.random(n)
    shade_ = rng.normal(0, tones * 0.55, n) + np.where(kind > 0.72, tones * 1.6, 0) - np.where(kind < 0.24, tones * 1.25, 0)
    cool = rng.normal(0, 0.05, n)
    tint = np.repeat(np.stack([shade_ - cool, shade_, shade_ + cool], 1), 12, 0)
    p.add(v, (np.arange(n)[:, None, None] * 12 + f[None]).reshape(-1, 4), look, tint=tint)
    return p


def _water_on(p, outline, lie, level=0.0, cell=0.07):
    """Water that stands where the ground lies lower than this level."""
    ring = np.asarray(outline, float)
    lo, hi = ring.min(0), ring.max(0)
    x, y = np.arange(lo[0], hi[0], cell), np.arange(lo[1], hi[1], cell)
    gx, gy = np.meshgrid(x, y)
    q = np.stack([gx.ravel(), gy.ravel()], 1)
    low = (lie(q) < level + 0.0015) & _lies_in(q, ring)
    i = (np.arange(len(y) - 1)[:, None] * len(x) + np.arange(len(x) - 1)).ravel()
    f = np.stack([i, i + 1, i + len(x) + 1, i + len(x)], 1)
    f = f[low[f].any(1)]
    if not len(f):
        return p
    used, f = np.unique(f, return_inverse=True)
    if "still water" not in _looks:
        _looks["still water"] = _still_water()
    p.add(np.column_stack([q[used], np.full(len(used), level)]), f.reshape(-1, 4), "still water", True)
    return p


def _turf(p, outline, luck, z=0.0, per=6500, high=0.045, look="leaf #3f6a24 0.35", wide=0.0026):
    """Short grass within an outline: every blade bent its own way. per: blades on a square metre."""
    rng = np.random.default_rng(luck.randrange(99999))
    q = _strewn(outline, per, rng)
    n = len(q)
    if not n:
        return p
    patch = _wild(q, 2.2, 3, luck.randrange(99))
    a, h = rng.uniform(0, math.tau, n), high * rng.uniform(0.55, 1.25, n) * (1 + 0.25 * patch)
    side, ahead = np.stack([np.cos(a), np.sin(a)], 1), np.stack([-np.sin(a), np.cos(a)], 1)
    lean, bend = rng.uniform(0.05, 0.45, n), rng.uniform(0.0, 0.7, n)
    w = wide * rng.uniform(0.7, 1.4, n)
    rows = []
    for t, k in ((0.0, 1.0), (0.45, 0.95), (0.8, 0.6), (1.0, 0.08)):
        mid = q + ahead * (h * (lean * t + bend * t * t * 0.8))[:, None]
        up = z + h * (t - 0.22 * bend * t * t)
        for e in (-1, 1):
            rows.append(np.column_stack([mid + side * (w * k * e)[:, None], up]))
    v = np.stack(rows, 1).reshape(-1, 3)
    f = np.array([(0, 1, 3, 2), (2, 3, 5, 4), (4, 5, 7, 6)])
    tone = np.repeat(rng.normal(0, 0.16, n) + 0.22 * patch, 8) + np.tile([-0.45, -0.45, -0.05, -0.05, 0.15, 0.15, 0.30, 0.30], n)
    dry = np.repeat(rng.random(n) < 0.05, 8)
    p.add(v, (np.arange(n)[:, None, None] * 8 + f[None]).reshape(-1, 4), look, True, tint=np.stack([tone + dry * 0.9, tone + dry * 0.25, tone * 0.7], 1))
    return p


def _earth(p, outline, luck, z=0.03, bark=700, look="concrete #2a1d15", heap=0.05):
    """Dark loose earth within an outline, with chips of bark on it. heap: how much higher it is in its middle."""
    rng, seed = np.random.default_rng(luck.randrange(99999)), luck.randrange(99)
    ring = np.asarray(outline, float)
    lo, hi = ring.min(0), ring.max(0)
    cell = 0.05
    x, y = np.arange(lo[0], hi[0] + cell, cell), np.arange(lo[1], hi[1] + cell, cell)
    gx, gy = np.meshgrid(x, y)
    q = np.stack([gx.ravel(), gy.ravel()], 1)
    inside = _lies_in(q, ring)
    lie = lambda q: z + heap * (0.5 + 0.5 * _wild(q, 1.1, 2, seed)) + 0.022 * _wild(q, 7.0, 3, seed + 1)
    i = (np.arange(len(y) - 1)[:, None] * len(x) + np.arange(len(x) - 1)).ravel()
    f = np.stack([i, i + 1, i + len(x) + 1, i + len(x)], 1)
    f = f[inside[f].all(1)]
    used, f = np.unique(f, return_inverse=True)
    p.add(np.column_stack([q[used], lie(q[used])]), f.reshape(-1, 4), look, True, tint=0.30 * _wild(q[used], 9.0, 2, seed + 2))
    c = _strewn(ring, bark, rng)
    n = len(c)
    if n:
        a, b, l, w = rng.uniform(0, math.tau, n), rng.normal(0, 0.35, (n, 2)), rng.uniform(0.010, 0.045, n), rng.uniform(0.005, 0.016, n)
        u = np.stack([np.cos(a), np.sin(a), b[:, 0]], 1) * l[:, None]
        t = np.stack([-np.sin(a), np.cos(a), b[:, 1]], 1) * w[:, None]
        mid = np.column_stack([c, lie(c) + 0.007])
        v = np.stack([mid - u * 0.5 - t * 0.35, mid + u * 0.42 - t * 0.5, mid + u * 0.5 + t * 0.4, mid - u * 0.38 + t * 0.5], 1).reshape(-1, 3)
        p.add(v, np.arange(n)[:, None] * 4 + np.arange(4), "wood #5a3a26", tint=np.repeat(rng.normal(0, 0.35, n), 4))
    return p


# Flowers --------------------------------------------------------------------------------------------------------------------
def _petals(n, long, broad, cup=0.2, ruffle=0.0, droop=0.0, nu=2, nv=3, start=0.1, turn=0.0, lift=0.0, rng=None):
    """A ring of petals of one flower that looks up, as (points, faces, how far out each point is, how far aside). broad: the width at
    five places from the middle of the flower to the tip, as parts of its radius."""
    u, v = np.meshgrid(np.linspace(-1, 1, nu + 1), np.linspace(0, 1, nv + 1))
    u, v = u.ravel(), v.ravel()
    w = np.interp(v, [0, 0.25, 0.5, 0.75, 1], broad) * long / 2
    i = (np.arange(nv)[:, None] * (nu + 1) + np.arange(nu)).ravel()
    f = np.stack([i, i + 1, i + nu + 2, i + nu + 1], 1)
    verts, faces, out, aside = [], [], [], []
    for k in range(n):
        a = turn + math.tau * k / n + (rng.normal(0, 0.22 / n) if rng is not None else 0)
        size, tilt, phase = (rng.uniform(0.86, 1.08), rng.normal(0, 0.10), rng.uniform(0, 6)) if rng is not None else (1.0, 0.0, 0.0)
        r = long * (start + (1 - start) * v * (1 - 0.10 * u * u)) * size
        z = long * (lift + cup * v ** 1.6 - droop * v ** 2.4 - 0.10 * u * u * v * (1 - v) * 4 + tilt * v + ruffle * v ** 1.5 * np.sin(u * 5.2 + phase))
        verts.append(np.stack([r * math.cos(a) - w * u * math.sin(a), r * math.sin(a) + w * u * math.cos(a), z], 1))
        faces.append(f + k * len(u))
        out.append(v)
        aside.append(u)
    return np.concatenate(verts), np.concatenate(faces), np.concatenate(out), np.concatenate(aside)


def _button(r, high, look_rows=3, n=8, at=0.0):
    """The round middle of a flower."""
    rows = [np.stack([r * math.cos(t) * np.cos(np.arange(n) * math.tau / n), r * math.cos(t) * np.sin(np.arange(n) * math.tau / n), np.full(n, at + high * math.sin(t))], 1) for t in np.linspace(0, 1.35, look_rows)]
    k = np.arange(n)
    f = np.concatenate([np.stack([k + i * n, np.roll(k, -1) + i * n, np.roll(k, -1) + (i + 1) * n, k + (i + 1) * n], 1) for i in range(look_rows - 1)])
    return np.concatenate(rows), f


_BLOOMS = {  # colours, radius, height of the plant, flowers on a square metre, look of the leaves: length and width
    "wine": (("#5e1230", "#6d1a3a", "#571545", "#7a1c2c"), 0.056, 0.40, 105, (0.14, 0.036)),
    "yellow": (("#d9921e", "#e0a326", "#cf8420"), 0.043, 0.42, 105, (0.15, 0.036)),
    "violet": (("#7d63b8", "#8a6fc6", "#6d55a6", "#9a7fcf"), 0.021, 0.46, 1000, (0.075, 0.013)),
    "white": (("#e6ddcf", "#efe8dc", "#e2d2c4"), 0.036, 0.46, 260, (0.09, 0.020)),
    "pink": (("#d58aa4", "#e0a0b4", "#c9708f"), 0.038, 0.42, 190, (0.09, 0.022)),
    "orange": (("#d8641c", "#e07a2a", "#c9521a", "#e6942f"), 0.038, 0.44, 190, (0.11, 0.024)),
}


def _bloom_form(kind, r, rng):
    """One flower of a kind that looks up, in up to three parts: (points, faces, tint, look or None for the petal colour)."""
    parts = []
    if kind == "wine":  # broad ruffled petals with a pale rim
        for n, long, lift, cup, turn in ((5, 1.0, 0.0, 0.16, 0.0), (5, 0.74, 0.06, 0.34, 0.63), (3, 0.42, 0.12, 0.75, 0.2)):
            v, f, o, u = _petals(n, r * long, (0.30, 0.90, 1.34, 1.42, 0.86), cup, 0.085, 0.10, 5, 5, 0.06, turn + rng.uniform(-0.2, 0.2), lift, rng)
            rim = np.clip((np.maximum(o, np.abs(u) * np.clip(o * 1.6, 0, 1)) - 0.84) / 0.16, 0, 1)
            t = (-0.62 + 0.75 * o)[:, None] + rim[:, None] * np.array([1.3, 2.6, 1.9]) + 0.12 * np.sin(u * 19)[:, None]
            parts.append((v, f, t, None))
    elif kind in ("yellow", "orange"):
        n = 13 if kind == "yellow" else 11
        for k, long, lift, droop in ((n, 1.0, 0.0, 0.34), (n - 3, 0.80, 0.05, 0.10)) if kind == "orange" else ((n, 1.0, 0.0, 0.30),):
            v, f, o, u = _petals(k, r * long, (0.16, 0.30, 0.36, 0.32, 0.10) if kind == "yellow" else (0.18, 0.36, 0.46, 0.42, 0.14), 0.14, 0.02, droop, 2, 4, 0.14, rng.uniform(0, 1), lift, rng)
            t = np.stack([0.10 - 0.25 * (1 - o) ** 2, -0.02 - 0.55 * (1 - o) ** 1.5, 0 * o - 0.2], 1) + 0.10 * np.abs(u)[:, None]
            parts.append((v, f, t, None))
        v, f = _button(r * 0.25, r * 0.24, 4, 9, r * 0.02)
        parts.append((v, f, rng.normal(0, 0.25, (len(v), 1)), "cloth #2a1610"))
    elif kind == "violet":
        v, f, o, u = _petals(17, r, (0.10, 0.17, 0.20, 0.18, 0.07), 0.16, 0.0, 0.16, 1, 2, 0.20, rng.uniform(0, 1), 0.0, rng)
        parts.append((v, f, (-0.18 + 0.42 * o)[:, None], None))
        v, f = _button(r * 0.25, r * 0.16, 3, 6, r * 0.03)
        parts.append((v, f, 0, "cloth #c9912a"))
    else:  # a head of many little flowers
        count, all_ = 24, []
        for k in range(count):
            t, far = k * 2.4, math.sqrt((k + 0.4) / count)
            v, f, o, u = _petals(5, r * 0.27, (0.30, 0.80, 1.05, 0.95, 0.40), 0.12, 0.0, 0.10, 1, 2, 0.05, rng.uniform(0, 6), 0.0, rng)
            lean = far * 0.9
            e = np.array([math.cos(t), math.sin(t), 0.0])
            v = v + np.outer(v @ e, [0, 0, -math.tan(lean) * 0.6]) + e * r * far * 0.86 + (0, 0, r * (0.42 * (1 - far * far) + rng.uniform(-0.03, 0.05)))
            all_.append((v, f + 0, (-0.30 + 0.34 * o)[:, None] + rng.normal(0, 0.07), None))
        n = np.cumsum([0] + [len(a[0]) for a in all_[:-1]])
        parts.append((np.concatenate([a[0] for a in all_]), np.concatenate([a[1] + k for a, k in zip(all_, n)]), np.concatenate([a[2] for a in all_]), None))
    return parts


def _copied(p, form, at, up, spin, size, look, tint=None):
    """Many copies of small parts at once. form: (points, faces, tint); at: places (n, 3); up: which way each looks; spin: how far it is
    turned around that."""
    v, f, t = form
    n, m = len(at), len(v)
    if not n:
        return p
    up = up / np.linalg.norm(up, axis=1, keepdims=True)
    a = np.cross(up, np.where(np.abs(up[:, :1]) > 0.9, [[0.0, 1.0, 0.0]], [[1.0, 0.0, 0.0]]))
    a /= np.linalg.norm(a, axis=1, keepdims=True)
    b = np.cross(up, a)
    c, s = np.cos(spin)[:, None], np.sin(spin)[:, None]
    a, b = a * c + b * s, b * c - a * s
    q = v[None] * np.asarray(size, float).reshape(-1, 1, 1)
    q = at[:, None] + q[..., :1] * a[:, None] + q[..., 1:2] * b[:, None] + q[..., 2:] * up[:, None]
    t = np.broadcast_to(np.asarray(t, float) if np.ndim(t) else np.full((m, 1), float(t)), (m, np.shape(t)[1] if np.ndim(t) > 1 else 1))
    shade_ = np.broadcast_to(t[None], (n, m, t.shape[1])) if tint is None else (1 + t[None]) * (1 + tint[:, None]) - 1
    p.add(q.reshape(-1, 3), (np.arange(n)[:, None, None] * m + f[None]).reshape(-1, f.shape[1]), look, True, tint=shade_.reshape(n * m, -1))
    return p


def _leaf_form(long=1.0, wide=0.24, bend=0.35):
    """One slim leaf that starts at the origin and goes along x, folded along its middle and hanging a little."""
    x, w = np.array([0, 0.18, 0.42, 0.68, 0.88, 1.0]), np.array([0.05, 0.62, 1.0, 0.82, 0.42, 0.02]) * wide / 2
    z = 0.32 * x - bend * x ** 2
    v = np.concatenate([np.stack([x, e * w, z + abs(e) * w * 0.55], 1) for e in (-1, 0, 1)]) * long
    i = np.concatenate([np.arange(5) + k * 6 for k in (0, 1)])
    t = np.concatenate([np.full(6, 0.0), np.full(6, 0.32), np.full(6, -0.05)])[:, None]
    return v, np.stack([i, i + 1, i + 7, i + 6], 1), t


def _flowers(p, outline, kind, luck, much=1.0, z=0.05, high=1.0, where=None, green="leaf #3d5a2a 0.30", near=None):
    """Flowers of one kind that fill an outline. kind: wine, yellow, violet, white, pink or orange. where: says for many places
    (n, 2) how likely one stands there, 0 to 1. near: the edge where the bed is seen; there the leaves reach the ground."""
    colors, r, tall, per, (long, wide) = _BLOOMS[kind]
    rng, seed = np.random.default_rng(luck.randrange(99999)), luck.randrange(99)
    lie = lambda q: 1 + 0.30 * _wild(q, 1.7, 2, seed)
    q = _strewn(outline, per * much, rng)
    if where is not None:
        q = q[rng.random(len(q)) < where(q)]
    n = len(q)
    if not n:
        return p
    h = z + tall * high * lie(q) * rng.uniform(0.66, 1.10, n)
    top = np.column_stack([q, h])
    lean = np.column_stack([rng.normal(0, 0.34, (n, 2)), np.ones(n)])
    if near is not None:  # a little towards the light of the open side
        lean[:, :2] += near
    forms = [_bloom_form(kind, r, rng) for _ in range(5)]
    pick, tone, spin, size = rng.integers(0, 5, n), rng.integers(0, len(colors), n), rng.uniform(0, math.tau, n), rng.uniform(0.78, 1.16, n)
    base = np.array([rgb(c)[:3] for c in colors])
    dye = base[tone] / base[0] * rng.normal(1.0, 0.14, (n, 1)) - 1
    for k, form in enumerate(forms):
        on = pick == k
        for v, f, t, look in form:
            _copied(p, (v, f, t), top[on], lean[on], spin[on], size[on], look or "leaf %s 0.30" % colors[0], None if look else dye[on])
    # stalks: from a root nearby up to each flower, a few flowers on one root
    m = max(1, n // (3 if r > 0.03 else 9))
    root = q[rng.integers(0, n, m)]
    near_ = np.empty(n, int)
    for i in range(0, n, 512):
        near_[i:i + 512] = ((q[i:i + 512, None] - root[None]) ** 2).sum(2).argmin(1)
    foot = np.column_stack([root[near_] + rng.normal(0, 0.012, (n, 2)), np.full(n, z - 0.02)])
    mid = foot * [0.35, 0.35, 0.45] + top * [0.65, 0.65, 0.55]
    tr = 0.0016 + r * 0.022
    ring = np.array([(1, 0, 0), (-0.5, 0.87, 0), (-0.5, -0.87, 0)])
    v = np.stack([a[:, None] + ring[None] * w for a, w in ((foot, tr * 1.3), (mid, tr), (top - lean * 0.004, tr * 0.8))], 1).reshape(-1, 3)
    j = np.arange(3)
    f = np.concatenate([np.stack([j + b, np.roll(j, -1) + b, np.roll(j, -1) + b + 3, j + b + 3], 1) for b in (0, 3)])
    p.add(v, (np.arange(n)[:, None, None] * 9 + f[None]).reshape(-1, 4), green, True, tint=np.tile(np.repeat([-0.55, -0.25, 0.05], 3), n))
    # leaves: on the stalks, fewer near the flowers, and a skirt of them low down
    c = int(n * (5.5 if r > 0.03 else 2.4))
    k = rng.integers(0, n, c)
    t = rng.beta(1.3, 1.9, c)
    at = foot[k] * (1 - t)[:, None] + top[k] * t[:, None]
    a, rise = rng.uniform(0, math.tau, c), rng.uniform(-0.15, 0.75, c)
    form = _leaf_form(1.0, wide / long, 0.42)
    way = np.stack([np.cos(a) * np.cos(rise), np.sin(a) * np.cos(rise), np.sin(rise)], 1)
    side = np.stack([-np.sin(a), np.cos(a), 0 * a], 1)
    upw = np.cross(way, side)
    l = long * rng.uniform(0.55, 1.25, c) * (1.15 - 0.5 * t)
    v, f, tt = form
    w = at[:, None] + (v[None, :, :1] * way[:, None] + v[None, :, 1:2] * side[:, None] + v[None, :, 2:] * upw[:, None]) * l[:, None, None]
    shade_ = (1 + tt[None, :, 0]) * (0.55 + 0.75 * t + rng.normal(0, 0.16, c))[:, None] - 1
    p.add(w.reshape(-1, 3), (np.arange(c)[:, None, None] * len(v) + f[None]).reshape(-1, 4), green, True, tint=np.stack([shade_.ravel() + np.repeat(rng.normal(0, 0.10, c), len(v)), shade_.ravel(), shade_.ravel()], 1))
    return p


def _court_garden(luck, flowers=1.0):
    """What lies between the houses: wet blocks, a path of pale slabs, two flower beds with short grass around them."""
    p, seed, out = _Parts(luck.randrange(9999)), luck.randrange(99), []
    lawn = _Way([(-7.0, -2.9), (-0.455, 9.11, 3.5), (-0.487, 14.85)])
    soil = _Way([(-7.4, -2.0), (-2.94, 5.94, 6), (-2.12, 7.86, 2), (-0.70, 9.42, 1.6), (-0.60, 12.2, 6), (-0.66, 14.35)])
    rear = _Way([(-8.3, -2.0), (-4.6, 5.4, 5), (-3.03, 8.5, 5), (-2.35, 10.6, 5), (-0.92, 14.5)])
    walk = _Way([(-13.2, 2.2), (-7.1, 9.86, 6), (-4.18, 13.92, 6), (-1.70, 17.46)])
    wall = _Way([(-15.0, 8.18), (-2.19, 17.70)])
    foot = _Way([(2.62, 19.6), (1.70, 12.62, 3.0), (9.43, 3.52), (13.4, -1.15)])
    pools = [(2.55, 6.05, 1.5, 0.9), (0.15, 5.9, 1.9, 0.5), (-1.75, 5.75, 0.8, 0.45), (0.9, 9.5, 1.0, 1.6), (1.4, 4.2, 2.2, 1.0)]

    def lie(q):
        h = 0.0042 + 0.0030 * _wild(q, 0.5, 2, seed) + 0.0010 * _wild(q, 2.6, 2, seed + 1)
        for x, y, a, b in pools:
            e = np.hypot((q[:, 0] - x) / a, (q[:, 1] - y) / b) * 2 + 0.5 * _wild(q, 1.4, 3, seed + 2)
            h = h - 0.0085 * np.clip(1.3 - e, 0, 1)
        return h
    if "wet blocks" not in _looks:
        _looks["wet blocks"] = _wet_block_look()
        _looks["wet slabs"] = _wet_block_look("#9a9a98", 0.8)
    line = [(-0.487, 14.85), (0.30, 15.75), (0.95, 16.75), (1.32, 17.35)]  # where the blocks end before the door
    court = [*lawn.q, *line[1:], *foot.beside(-0.05).q, (13.5, -6), (-9, -6)]
    _blocks_in(p, court, 87.6, luck, lie=lie)
    _water_on(p, court, lie)
    p.box((2.0, 6.0, -0.075), (34, 34, 0.05), "black")
    path = [*rear.q, (-0.66, 14.6), *line, (1.5, 17.6), (-0.2, 18.5), (-2.4, 18.5), *walk.q[::-1]]
    _within_boards(p, path, 32, 0.42, 0.007, 0.004, "wet slabs", luck, 0.05, tones=0.10, butts=0.85)
    # thin steel between grass and stone
    lawn.run(p, _bar(-0.004, 0.012, -0.02, 0.052, 0.002), "paint #1c2126")
    walk.run(p, _bar(-0.012, 0.004, -0.02, 0.050, 0.002), "paint #1c2126")
    rear.run(p, _bar(-0.004, 0.012, -0.02, 0.045, 0.002), "paint #1c2126")
    # the front bed
    bed = [*soil.q, (-0.80, 14.55), *rear.q[::-1]]
    _earth(p, bed, luck, 0.03, 900)
    _turf(p, [*lawn.beside(-0.006).q, (-0.62, 14.75), *soil.beside(0.03).q[::-1]], luck, 0.0, 9000)
    _flat_round(p, [*lawn.beside(-0.01).q, (-0.62, 14.75), *soil.q[::-1]], 0.012, "concrete #18210f")
    grown = [*soil.beside(-0.10).q, (-0.80, 14.45), *rear.beside(0.10).q[::-1]]
    if flowers > 0:
        along = lambda q: q[:, 0] * 0.36 + q[:, 1] * 0.933  # how far along the bed
        blot = lambda q, k, scale=0.9: 0.5 + 0.5 * _wild(q, scale, 2, seed + k)
        step = lambda x, a, b: np.clip((x - a) / (b - a), 0, 1)
        sun = lambda q: np.exp(-((q[:, 0] + 2.15) / 0.42) ** 2 - ((q[:, 1] - 8.35) / 0.55) ** 2)  # the yellow ones in the middle
        near = (0.22, -0.28)
        _flowers(p, grown, "wine", luck, flowers * 1.05, where=lambda q: 1 - step(along(q) + 0.8 * (blot(q, 3) - 0.5), 6.6, 7.7), near=near)
        _flowers(p, grown, "yellow", luck, flowers * 1.25, where=lambda q: np.clip(1.3 * sun(q) + 0.12 * step(along(q), 7.5, 8.5) * (blot(q, 5, 1.6) > 0.62) + 0.5 * step(along(q), 12.4, 13.4) * blot(q, 6), 0, 1), near=near)
        _flowers(p, grown, "violet", luck, flowers, where=lambda q: step(along(q) + 0.9 * (blot(q, 7) - 0.5), 6.6, 7.8) * (1 - 0.92 * np.clip(1.3 * sun(q), 0, 1)) * (0.55 + 0.45 * blot(q, 8, 1.8)), near=near)
        _flowers(p, grown, "orange", luck, flowers * 0.3, where=lambda q: 0.18 * (1 - step(along(q), 7, 9)) + 0.8 * step(along(q), 12.8, 13.6), near=near)
    # under the windows
    far = [*walk.beside(0.03).q, (-1.95, 17.60), *wall.beside(0.05).q[::-1]]
    strip = [q for q in far]
    _flat_round(p, strip, 0.012, "concrete #18210f")
    end = lambda q: q[:, 0] > -4.05
    _turf(p, [*[q for q in walk.beside(0.02).q if q[0] > -4.6], (-1.95, 17.60), (-2.19, 17.62), (-4.9, 15.55)], luck, 0.0, 6000)
    bed = [*[q for q in walk.beside(-0.05).q if q[0] < -3.7], (-3.95, 15.9), (-4.55, 15.85), *[q for q in wall.beside(0.09).q[::-1] if q[0] < -5]]
    _earth(p, bed, luck, 0.03, 150)
    if flowers > 0:
        near = (0.10, -0.34)
        inner = lambda q: np.clip((q[:, 0] + 6.3) / 1.1, 0, 1)  # the white ones stand at the right end
        _flowers(p, bed, "white", luck, flowers * 1.3, 0.05, 1.12, where=lambda q: np.clip(inner(q) + 0.10, 0, 1), near=near)
        _flowers(p, bed, "orange", luck, flowers * 1.2, 0.05, 1.10, where=lambda q: (1 - inner(q)) * np.clip(blot(q, 11, 1.3) * 1.5 - 0.15, 0, 1), near=near)
        _flowers(p, bed, "pink", luck, flowers * 1.2, 0.05, 0.92, where=lambda q: (1 - 0.92 * inner(q)) * np.clip(1.25 - blot(q, 11, 1.3) * 1.6, 0, 1), near=near)
        _flowers(p, bed, "yellow", luck, flowers * 0.8, 0.05, 1.05, where=lambda q: (1 - inner(q)) * (blot(q, 13, 1.1) > 0.60), near=near)
        _flowers(p, bed, "violet", luck, flowers * 0.35, 0.05, 0.75, where=lambda q: (1 - 0.8 * inner(q)) * (blot(q, 14, 1.4) > 0.5), near=near)
    return _on_its_feet(p.done("Garden"))


# The sky --------------------------------------------------------------------------------------------------------------------
def rainy_dusk(power=1.0, clouds=0.6, fill=1.0):
    """The hour after sunset on a wet day: a blue sky with soft clouds, brighter low down, and an even cold light without shadows.
    It takes the place of surroundings() and of the light; lit rooms and lamps look warm against it. clouds: 0 to 1. fill: how much
    light the sky gives."""
    tree = scene.world.node_tree
    if tree is None:
        scene.world.use_nodes = True
        tree = scene.world.node_tree
    _behind(tree)
    g = _Nodes(tree)
    way = g.vector("NORMALIZE", g.out(g.node("TexCoord"), "Generated"))
    x, y, z = g.xyz(way)
    high = g.math("MAXIMUM", z, 0.0)
    c = g.blend((0.42, 0.78, 1.28, 1), (0.13, 0.62, 1.34, 1), g.step(high, 0.05, 0.36))
    over = high + 0.16
    puffs = g.noise(g.join(x / over, y / over, 0.0), 1.15, 6, 0.56, 0.3)
    c = g.blend(c, (0.075, 0.36, 0.86, 1), g.step(puffs, 0.50, 0.32) * 0.75 * clouds)
    c = g.blend(c, (0.20, 1.14, 2.22, 1), g.step(puffs, 0.50, 0.74) * 0.9 * clouds)
    c = g.blend(c, (0.60, 0.86, 1.30, 1), g.step(z, 0.10, 0.0) * 0.8)
    c = g.blend(c, (0.085, 0.13, 0.18, 1), g.step(z, -0.02, -0.12))
    ray = g.node("LightPath")
    seen = g.math("MAXIMUM", g.out(ray, "Is Camera Ray"), g.out(ray, "Is Glossy Ray"))
    even = g.blend((0.30 * fill, 0.52 * fill, 0.86 * fill, 1), (0.05, 0.075, 0.10, 1), g.step(z, 0.02, -0.10))
    around = g.node("Background", {"Color": g.blend(even, c, seen), "Strength": power})
    around.name = "Around"
    tree.links.new(around.outputs[0], g.node("OutputWorld").inputs[0])
    return around
