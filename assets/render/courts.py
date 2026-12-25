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
    """A drop on a pane: a small lens that shows all of the room behind it at once. So it is a dark speck before a bright ceiling
    and a pale one before something dark. The tint of each drop makes it darker or lighter."""
    m = material("#ffffff", roughness=0.0)
    t = m.node_tree
    g = _Nodes(t)
    clear = g.shade((0.90, 0.95, 1.0), g.line(g.xyz(g.stored("tint"))[0], -1.0, 1.0, 0.0, 0.76))
    bend = g.node("BsdfRefraction", {"Color": clear, "Roughness": 0.0, "IOR": 1.33})
    shine = g.node("BsdfGlossy", {"Color": (1.0, 1.0, 1.0, 1.0), "Roughness": 0.02})
    mix = t.nodes.new("ShaderNodeMixShader")
    place = g.node("NewGeometry")
    straight = g.math("ABSOLUTE", g.vector("DOT_PRODUCT", g.out(place, "Incoming"), g.out(place, "Normal")))
    g.put(mix.inputs[0], (1 - straight) ** 4 * 0.7 + 0.05)
    t.links.new(bend.outputs[0], mix.inputs[1])
    t.links.new(shine.outputs[0], mix.inputs[2])
    glint, both = g.node("Emission", {"Color": (0.86, 0.92, 1.0, 1.0), "Strength": g.step(g.xyz(g.stored("tint"))[0], 0.55, 1.1, 0.0, 0.27)}), t.nodes.new("ShaderNodeAddShader")
    t.links.new(mix.outputs[0], both.inputs[0])  # the palest ones catch a lamp or the sky
    t.links.new(glint.outputs[0], both.inputs[1])
    t.links.new(both.outputs[0], next(n for n in t.nodes if n.type == "OUTPUT_MATERIAL").inputs["Surface"])
    m["plain"] = True
    m.cycles.emission_sampling = "NONE"  # they light nothing: thousands of small lamps would only slow the picture
    return m


def _drops_on(p, way, a, b, z0, z1, luck, count=400, runs=12, out=0.008, size=1.0):
    """Rain on a pane that stands on a line from length a to length b: drops in loose clusters, most of them high up and beside the
    posts, chains of drops where one ran down, and thin trails. count: drops on a pane of two by three metres."""
    if "glass drop" not in _looks:
        _looks["glass drop"] = _drop_look()
        _looks["glass drop"].name = "glass drop"
    rng = np.random.default_rng(luck.randrange(99999))
    n, area = int(count * (b - a) * (z1 - z0) / 6), (b - a) * (z1 - z0)
    if n < 1:
        return p
    m, near = max(2, int(area * 1.5)), rng.random(n) < 0.66
    at, up, of = a + (b - a) * np.where(rng.random(m) < 0.45, rng.beta(0.3, 0.3, m), rng.random(m)), z0 + (z1 - z0) * rng.random(m) ** 0.55, rng.integers(0, m, n)
    s = np.where(near, at[of] + rng.normal(0, 0.11, n), rng.uniform(a, b, n))
    z = np.where(near, up[of] + rng.normal(0, 0.20, n), z0 + (z1 - z0) * rng.random(n))
    r, tone = 0.0012 + 0.0060 * rng.random(n) ** 2.8, rng.normal(0, 0.24, n) + 0.9 * (rng.random(n) < 0.10)
    line_ = lambda s_: (np.stack([np.interp(s_, way.s, way.q[:, k]) for k in (0, 1)], 1), np.stack([np.interp(s_, way.s, way.n[:, k]) for k in (0, 1)], 1))
    chains = []
    for _ in range(int(runs * area / 6)):  # water that found its way down
        s0, top, long, thick = luck.uniform(a + 0.08, b - 0.08), luck.uniform(z0 + 0.5, z1), luck.uniform(0.25, 1.6), luck.uniform(0.0008, 0.0021) * size
        if rng.random() < 0.7:  # it left a chain of drops
            k = max(3, int(long * rng.uniform(7, 15)))
            down = np.sort(rng.random(k)) * long
            chains.append(np.stack([s0 + np.cumsum(rng.normal(0, 0.005, k)), top - down, rng.uniform(0.0014, 0.0040, k) * (0.7 + 0.5 * down / long), rng.normal(-0.1, 0.25, k)]))
            continue
        u = np.linspace(0, 1, 22)
        zs, ss = np.maximum(top - u * long, z0 + 0.01), s0 + np.cumsum(rng.normal(0, 0.0045, 22)) * size
        q, n_ = line_(ss)
        side = np.stack([-n_[:, 1], n_[:, 0]], 1)
        w = thick * (0.5 + 0.5 * u + 1.6 * (u > 0.96)) * rng.uniform(0.35, 1.4, 22)
        v = np.stack([np.column_stack([q + side * (e * w)[:, None] + n_ * (out + h * w)[:, None], zs]) for e, h in ((-1, 0.0), (-0.5, 0.75), (0.5, 0.75), (1, 0.0))], 1).reshape(-1, 3)
        i = (np.arange(21)[:, None] * 4 + np.arange(3)).ravel()
        p.add(v, np.stack([i, i + 1, i + 5, i + 4], 1), "glass drop", True, tint=np.full(len(v), 0.1))
    s, z, r, tone = np.concatenate([np.stack([s, z, r, tone]), *chains], 1)
    keep = (s > a + 0.012) & (s < b - 0.012) & (z > z0 + 0.01) & (z < z1 - 0.01)
    s, z, r, tone = s[keep], z[keep], r[keep] * size, tone[keep]
    if not len(s):
        return p
    r = r * np.interp((z - z0) / (z1 - z0), (0.3, 0.7), (0.80, 1.0))
    tone = tone + np.interp((z - z0) / (z1 - z0), (0.0, 0.35, 0.65, 1.0), (0.75, 0.40, -0.30, -0.45))  # a lens stands on its head: low down it shows the lit ceiling, high up the floor
    n, tall, lean = len(s), rng.uniform(1.1, 2.4, len(s)), rng.normal(0, 0.30, len(s))
    q, way_ = line_(s)
    side = np.stack([-way_[:, 1], way_[:, 0]], 1)
    t, rim = np.arange(7) * math.tau / 7, rng.uniform(0.70, 1.22, (n, 7))
    across = np.concatenate([np.cos(t) * rim, np.cos(t) * rim * 0.68, np.zeros((n, 1))], 1) * r[:, None]  # it hangs: thicker below than above
    along = np.concatenate([np.sin(t) * rim, np.sin(t) * rim * 0.68 - 0.14, np.full((n, 1), -0.20)], 1) * (r * tall)[:, None]
    x, h = across + lean[:, None] * along, np.repeat([0.0, 0.40, 0.56], (7, 7, 1)) * r[:, None] + out
    v = np.stack([q[:, None, 0] + side[:, None, 0] * x + way_[:, None, 0] * h, q[:, None, 1] + side[:, None, 1] * x + way_[:, None, 1] * h, z[:, None] + along], 2).reshape(-1, 3)
    k, i = np.arange(7), np.arange(n)[:, None] * 15
    f4 = np.concatenate([i + np.array([j, (j + 1) % 7, (j + 1) % 7 + 7, j + 7]) for j in k])
    f3 = np.concatenate([i + np.array([j + 7, (j + 1) % 7 + 7, 14]) for j in k])
    return p.add(v, (f4, f3), "glass drop", True, tint=np.repeat(np.clip(tone, -0.8, 1.2), 15))


def _pane_on(p, way, a, b, z0, z1, look="glass #d8e2e6 0.84 0.16", rise=None, thick=0.012):
    """A pane of glass along a line, bent where the line is bent."""
    return way.run(p, [(-thick / 2, z0), (thick / 2, z0), (thick / 2, z1), (-thick / 2, z1)], look, a, b, rise, ends=False)


# The houses -----------------------------------------------------------------------------------------------------------------
def _glass_front(p, way, posts, z0, z1, luck, rise=None, glass="glass #d8e2e6 0.84 0.16", wide=0.075, deep=0.24, look="paint #12151a", drops=500, runs=14, sill=0.11, foot=0.12, share=None):
    """Tall panes between thin black posts, on a low sill. posts: at which lengths of the line they stand. rise: for a head that is
    not level, how high the pane reaches at a length and a height. share: says for a place (x, y) how much of the rain a pane there
    gets, 0 to 1; drops cost memory, and beside and behind the viewer fewer will do."""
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
            k = 1.0 if share is None else share(*way.at((s + e) / 2)[0])
            _drops_on(p, way, s + wide / 2, e - wide / 2, z0 + 0.05, min(top(s), top(e)) - 0.06, luck, drops * k, runs * k)
    return p


def _blades(p, way, z0, z1, luck, a=None, b=None, step=0.060, deep=0.070, look="paint #a0958a"):
    """Thin black blades one over the other that hide a wall, tilted so that rain runs off them."""
    way.run(p, [(-0.03, z0), (-0.02, z0), (-0.02, z1), (-0.03, z1)], "glow #16283e 0.2", a, b)
    n = max(1, round((z1 - z0) / step))
    for k in range(n):
        z = z0 + (k + 0.5) * (z1 - z0) / n
        way.run(p, [(0.0, z + 0.024), (deep * 0.7, z + 0.021), (deep, z + 0.013), (deep, z - 0.017), (deep * 0.80, z - 0.013), (0.0, z + 0.012)], look, a, b)
    return p


def _between_ways(p, one, two, z, look, n=90):
    """A flat face between two lines that run side by side."""
    v = []
    for w in (one, two):
        s = np.linspace(0, w.long, n)
        v.append(np.stack([np.interp(s, w.s, w.q[:, 0]), np.interp(s, w.s, w.q[:, 1]), np.full(n, z)], 1))
    i = np.arange(n - 1)
    return p.add(np.concatenate(v), np.stack([i, i + 1, i + 1 + n, i + n], 1), look)


def _canopy_on(p, edge, inner, z, luck, look="smooth #4a4e58 dry", under="cloth #2a3541", boards="wood #8a6c4b", turn=None, wide=0.115, closed=()):
    """A roof that stands far out, with a stepped edge, a black border below and a ceiling of timber boards. edge: the line of its rim;
    inner: the line where the boards begin; closed: more corners that close the outline at the back. turn: which way the boards run."""
    for x0, x1, a, b in ((-0.34, 0.0, 0.0, 0.205), (-0.34, -0.055, 0.205, 0.255), (-0.34, -0.025, 0.255, 0.40), (-0.34, -0.075, 0.40, 0.445), (-0.34, -0.045, 0.445, 0.485)):
        edge.run(p, _bar(x0, x1, z + a, z + b, 0.007), look)
    _between_ways(p, edge.beside(-0.012), inner.beside(0.02), z - 0.005, under)  # it hides the glossy underside of the rim
    inner.run(p, _bar(0.0, 0.03, z - 0.014, z + 0.07, 0.004), under)
    outline = [*inner.q, *closed]
    _within_boards(p, outline, turn, wide, 0.015, z + 0.055, boards, luck, 0.024, tones=0.20, butts=3.4)
    _flat_round(p, outline, z + 0.075, "black")
    _flat_round(p, [*edge.beside(-0.3).q, *closed], z + 0.40, "concrete #55585a")
    return p


def _coarse(thing):
    """A tree that is far away, or that only mirrors show: its bark is not cut into fine polygons, which saves a great deal of memory."""
    for o in (thing, *thing.children_recursive):
        for m in [m for m in o.modifiers if m.type == "SUBSURF"]:
            o.modifiers.remove(m)
    return thing


def _with_lamps(p, name, at=(0, 0, 0), turn=0.0):
    """Puts a finished thing into the scene, with the light it gives."""
    o = _on_its_feet(p.done(name), at, turn)
    for one in p.lamps:
        data, spot, way = _lamp(*one)
        l = bpy.data.objects.new("Lamp", data)
        scene.collection.objects.link(l)
        l.parent, l.location, l.rotation_euler = o, spot, way
        l.visible_camera = l.visible_glossy = False
        l["indoors"] = True  # rain does not shine in its light
        if name == "Lounge" and one[0][2] > 1.0 and one[-1] is not None and one[-1][2] > one[0][2] + 2:  # one that lights a ceiling must not shine out at the windows
            data.spread = math.radians(105)
        if name == "Drum":  # the one upstairs must not light the rim below it
            data.spread = math.radians(70)
    return o


def _court_drum(luck):
    """The house on the right: a bent glass wall under black blades, a round canopy over both, and a glass storey on top."""
    p, eye = _Parts(luck.randrange(9999)), lambda px: (px - 960) / 1333.33
    foot = _Way([(2.62, 19.6), (1.70, 12.62, 3.0), (9.43, 3.52), (17.0, -5.4, 2.6), (27.0, -1.0)])
    glass = foot.beside(-0.11)
    first = [glass.seen(eye(k)) for k in (1266, 1498, 1821)]
    posts = [0.05, 2.35, 4.6] + first + [first[-1] + 2.12 * k for k in range(1, 30) if first[-1] + 2.12 * k < glass.long]
    _glass_front(p, glass, posts, 0.14, 3.53, luck, glass="glass #e8e9ea 0.93 0.15 1 1", drops=900, runs=18, share=lambda x, y: 1.0 if y > 2.5 else 0.2)
    _blades(p, glass, 3.56, 5.38, luck)
    glass.run(p, _bar(-0.05, 0.095, 3.49, 3.565, 0.006), "paint #12151a")
    for s in (first[0], first[0] + 8.5):  # a seam in the blades
        glass.box(p, s, (0.082, 4.47), (0.035, 0.03, 1.82), "paint #12151a", 0.004)
    edge = _Way([(6.5, 29.9), (-2.667, 11.487, 4.7), (16.85, -7.45, 3.6), (29.0, -2.0)])
    inner = _Way([(6.6, 29.3), (-1.509, 12.525, 3.6), (16.9, -6.15, 3.0), (29.0, -1.0)])
    _canopy_on(p, edge, inner, 5.40, luck, turn=-42.0, closed=[(29, 30)])
    # the storey over it
    up = _Way([(0.95, 16.2), (-1.02, 10.58, 1.3), (8.2, 2.05)])
    a = [up.seen(eye(k)) for k in (996, 1077, 1190)]
    _glass_front(p, up, [0.05, a[0] - 2.6, *a, a[-1] + 1.3, a[-1] + 2.6, a[-1] + 5.2], 5.95, 9.3, luck, glass="glass #b5dbe4 0.74 0.24 1 1", drops=300, runs=22, sill=0)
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
    p.lamp((4.0, 11.8, 8.9), 240, "#dfe9f5", 3.0, 3.0, (4.0, 11.8, 0))
    _flat_round(p, [*glass.beside(-0.10).q, (27.0, 30.0), (3.4, 30.0)], 5.45, "black")
    return [_with_lamps(p, "Drum"), *_court_gym(glass, luck)]


def _only_mirrored(x0, x1, y, z0, z1, color, power):
    """A soft glow in the air that only mirror images show, and only those that look along y: what a lit room gives to puddles."""
    look = "only mirrored %s %g" % (color, power)
    if look not in _looks:
        m = material("#000000")
        t, g = m.node_tree, _Nodes(m.node_tree)
        u, _, v = g.xyz(g.out(g.node("TexCoord"), "Generated"))
        soft = g.step(g.math("ABSOLUTE", u - 0.5), 0.5, 0.38) * g.step(v, 0.0, 0.35)
        light_ = g.node("Emission", {"Color": rgb(color), "Strength": soft * power * (1 - g.out(g.node("NewGeometry"), "Backfacing"))})
        both = t.nodes.new("ShaderNodeAddShader")
        t.links.new(g.node("BsdfTransparent").outputs[0], both.inputs[0])
        t.links.new(light_.outputs[0], both.inputs[1])
        t.links.new(both.outputs[0], next(n for n in t.nodes if n.type == "OUTPUT_MATERIAL").inputs["Surface"])
        m.cycles.emission_sampling, m["plain"] = "NONE", True
        _looks[look] = m
    p = _Parts(1)
    p.add([(x0, y, z0), (x1, y, z0), (x1, y, z1), (x0, y, z1)], [(0, 1, 2, 3)], look)
    o = _on_its_feet(p.done("Only mirrored"))
    o.visible_camera = o.visible_diffuse = o.visible_transmission = o.visible_shadow = o.visible_volume_scatter = False
    return o


def _court_gym(glass, luck):
    """The room behind the bent glass: boards, a pale ceiling, timber slats before a strip of light, long curtains and machines."""
    p, out = _Parts(luck.randrange(9999)), []
    p.dry = True
    room = [*glass.beside(-0.10).q, (27.0, 30.0), (3.4, 30.0)]
    _within_boards(p, room, -62.0, 0.145, 0.0022, 0.066, "timber #a27e48 0.6", luck, 0.02, tones=0.24, butts=1.9)
    _flat_round(p, room, 0.03, "black")
    _flat_round(p, room, 3.50, "smooth #8c98b2")
    p.round([(1.04, 3.035), (1.10, 3.03), (1.10, 3.50)], (3.55, 13.9, 0), "timber #5a4433 0.3", None, 56, True, True)  # a dark drum under the ceiling, pale below
    p.round([(0.0, 3.045), (1.05, 3.045)], (3.55, 13.9, 0), "smooth #cfc6bc", None, 56, False, True)
    band = _Way([(6.6, 27.4), (12.3, 18.4, 0.5), (9.2, 12.9)])
    band.run(p, _bar(-0.30, 0.0, 2.10, 2.16, 0.004), "smooth #4a4038")
    _slats(p, band, 2.12, 2.80, "timber #e6c6a0 0.3", step=0.092, glow="glow #ffcd92 7")
    band.run(p, _bar(-0.02, 0.035, 2.095, 2.115, 0.003), "glow #ffcd92 5")
    band.run(p, _bar(-0.30, -0.02, 2.80, 3.5, 0.004), "smooth #cbbfb4")
    for s in np.arange(1.0, band.long, 2.0):  # the light over the slats: up to the ceiling and down along them
        for up, w in ((9, 17), (-9, 27)):
            (x, y), t = band.at(float(s), 0.10)
            p.lamp((x, y, 2.86), w, "#ffb870", 1.9, 0.05, (x, y, up))
    # behind the slats: a dark strip of windows with the last light in them, over a timber wall
    back = _Way([(5.4, 30.0), (13.6, 17.0), (15.5, 11.0), (24.6, 3.6, 2.0), (26.9, -0.8)])
    back.run(p, [(-0.05, 0.05), (0.0, 0.05), (0.0, 1.0), (-0.05, 1.0)], "timber #4d4038 0.3")
    _slats(p, back, 0.30, 0.76, "timber #dcb98f 0.3", step=0.092, glow="glow #ffcd92 4")
    back.run(p, _bar(-0.02, 0.035, 0.275, 0.295, 0.003), "glow #ffcd92 3")
    back.run(p, [(-0.05, 1.0), (0.0, 1.0), (0.0, 2.3), (-0.05, 2.3)], "glow #8b88a4 0.20")
    for k in range(int(back.long / 0.58)):  # curtains drawn halfway before it, some of them lit
        if (k * 7) % 5 < 3:
            back.box(p, 0.35 + k * 0.58, (0.02, 1.65), ((0.20, 0.34, 0.46)[k % 3], 0.02, 1.28), ("glow #cbc2d6 0.30", "glow #e2caae 0.42", "glow #a39bbc 0.22", "glow #d9c8c2 0.36")[(k * 3) % 4], 0.004)
    for k in range(int(back.long / 1.15) + 1):
        back.box(p, 0.05 + k * 1.15, (0.03, 1.65), (0.06, 0.06, 1.3), "dark", 0.004)
    back.run(p, _bar(0.0, 0.10, 1.0, 1.05, 0.004), "dark")
    _slats(p, back.beside(0.045), 0.08, 2.62, "timber #d8bd9c 0.3", 13.5, 17.6, step=0.115, wide=0.062, glow=None)  # and one wall of tall slats
    (x, y), t = back.at(15.2, 0.8)
    p.lamp((x, y, 3.3), 95, "#ffcf9c", 2.6, 0.3, (*back.at(15.2)[0], 1.0))
    # what one sees through the bent pane: curtains, a timber wall and a pale round one
    wall = _Way([(2.75, 17.2), (4.4, 20.0), (7.4, 23.5)])
    wall.run(p, [(-0.05, 0.05), (0.0, 0.05), (0.0, 3.5), (-0.05, 3.5)], "smooth #cdbfae")
    _curtain_on(p, _Way([(3.0, 16.9), (4.9, 19.3)]), 0.08, 3.46, luck, look="sheer #cbb9a8 0.45", fold=0.17, deep=0.06)
    _curtain_on(p, _Way([(4.9, 18.9), (5.5, 19.4)]), 0.08, 3.46, luck, look="sheer #8f83a6 0.55", fold=0.14, deep=0.05)
    p.box((5.95, 18.9, 1.78), (0.9, 0.10, 3.44), "timber #6d5844 0.3", (0, 0, 38), 0.006)
    p.round([(0.42, 0.06), (0.42, 3.5)], (6.95, 19.2, 0), "smooth #ddd3c6", None, 48, open=True)
    for x, y, w in ((5.6, 13.0, 250), (10.0, 9.6, 410), (8.6, 16.4, 270), (14.5, 2.5, 420), (19.0, 6.0, 330), (21.5, 0.8, 330)):  # one light from above and one that lights the ceiling
        p.lamp((x, y, 3.42), w * 1.75, "#ffce8e", 3.0, 3.0, (x, y, 0)).lamp((x, y, 1.9), w * 0.13, "#eee0e6", 4.5, 4.5, (x, y, 9))
    p.lamp((7.4, 19.0, 2.1), 130, "#ffd2a0", 4.6, 3.6, (7.4, 19.01, 9))  # the ceiling far inside is warm: the puddles before the glass mirror it
    p.lamp((4.75, 10.75, 2.5), 34, "#ffe2c4", 0.5, 0.5, (6.24, 11.07, 0.5))  # on the round column
    p.lamp((3.7, 15.6, 3.3), 330, "#ffcc98", 1.6, 0.5, (4.3, 18.3, 1.5)).lamp((6.0, 16.4, 3.3), 230, "#ffcc98", 1.2, 0.5, (6.9, 19.0, 1.4))  # on the curtains and the pale wall
    out += [_with_lamps(p, "Gym"), _only_mirrored(5.7, 9.3, 17.5, 2.1, 3.49, "#ffc88e", 0.42)]

    def add(name, x, y, turn=0.0, size=1.0, z=0.066, **said):
        out.append(put(name, (x, y, z), turn, size, seed=said.pop("seed", luck.randrange(3)), **said))
    add("concrete column", 6.24, 11.07, 20, radius=0.594, high=3.44, color="#98a8ba", stains=1.5)
    add("concrete column", 6.24, 11.07, 75, radius=0.600, high=1.22, color="#7c7977", stains=2.6)  # its foot was cast first, darker
    add("treadmill", 4.71, 13.69, -61, 0.97)
    add("treadmill", 5.50, 12.24, -61, 0.97)
    add("cross trainer", 4.58, 14.85, 226)
    add("cross trainer", 6.55, 17.4, 200)
    add("exercise bike", 6.99, 9.66, -71)
    add("weight rack", 8.70, 11.9, -38)
    add("gym bench", 7.35, 14.7, 74, color="#5c4538")
    add("gym bench", 10.6, 15.6, 60, color="#5c4538")
    add("weight rack", 9.3, 17.2, -30, color="#3a3f47")
    add("dumbbell rack", 11.2, 18.2, -58)
    add("gym ball", 7.7, 18.2, wide=0.42, color="#4b4e52")
    add("tub palm", 2.84, 13.75, 10, 1.0, high=2.35, seed=0, pot="#7e8890", leaves=24, upright=0.95)
    add("tub palm", 3.02, 12.85, 130, 0.90, high=1.75, seed=1, pot="#8d8b88", leaves=22, upright=0.6)
    add("tub palm", 8.9, 20.2, 40, 1.0, high=2.0, seed=2)
    add("tub palm", 11.4, 17.0, 90, 1.0, high=2.0, seed=0)
    # the far end of the room, for cameras that stand elsewhere; with seeds of its own, so that nothing before it changes
    more = [("treadmill", 11.70, 3.48, -50, {}), ("treadmill", 12.87, 2.10, -50, {}), ("cross trainer", 14.03, 0.73, 230, {}), ("exercise bike", 15.20, -0.64, -50, {}), ("exercise bike", 16.20, -1.80, -50, {}),
            ("weight rack", 16.9, 7.4, -45, {}), ("dumbbell rack", 19.6, 5.4, -42, {}), ("gym bench", 15.4, 5.0, 40, {}), ("gym bench", 17.8, 2.9, 48, {}), ("gym ball", 21.4, 3.6, 0, {"wide": 0.42, "color": "#4b4e52"}),
            ("concrete column", 13.4, 5.6, 20, {"radius": 0.594, "high": 3.44, "color": "#a29c95"}), ("concrete column", 20.2, -0.4, 20, {"radius": 0.594, "high": 3.44, "color": "#a29c95"}), ("tub palm", 23.6, 2.2, 60, {"high": 2.0})]
    out += [put(name, (x, y, 0.066), turn, 0.97 if i < 5 else 1.0, seed=i % 3, **said) for i, (name, x, y, turn, said) in enumerate(more)]
    return out


def _court_lounge(luck):
    """The house on the left: its black rim rises towards us, tall panes stand under it, and a black wall ends it."""
    p, eye = _Parts(luck.randrange(9999)), lambda px: (px - 960) / 1333.33
    wall = _Way([(-21.5, 13.5), (-16.6, 7.0, 1.6), (-2.19, 17.70), (-3.2, 19.6)])
    lean = lambda x, y: np.maximum(((-3.94 - x) * 0.8027 + (16.40 - y) * 0.5963) / 2.18, -1.3)  # how far towards us, where it is higher
    low, high = lambda t: 4.62 + 0.29 * t, lambda t: 5.755 + 0.385 * t
    along = lambda w: (lambda s, w=w: lean(np.interp(s, w.s, w.q[:, 0]), np.interp(s, w.s, w.q[:, 1])))
    t = along(wall)
    marks = [wall.seen(eye(k)) for k in (150, 303, 430, 533, 622, 715, 789)]
    posts = [float(k) for k in np.linspace(0.05, marks[0], round(marks[0] / 1.42) + 1)] + marks[1:5]
    _glass_front(p, wall, posts, 0.08, 4.6, luck, lambda s, up: low(t(s)), "glass #e6e9ea 0.93 0.075 1 0.6 0.2", deep=0.20, drops=800, runs=20, sill=0.08, foot=0.05)
    a, b = marks[4], marks[6] + 0.10
    wall.run(p, _bar(-0.10, 0.075, 0.0, 3.93, 0.008), "paint #0b1521", a, b)
    _glass_front(p, wall, marks[4:], 3.93, 4.6, luck, lambda s, up: low(t(s)), "glass #dce6ea 0.86 0.09 1 1", deep=0.16, drops=250, runs=5, sill=0)
    wall.run(p, _bar(-0.10, 0.0, 0.0, 3.9), "paint #13202c", b, wall.long)
    wall.run(p, [(-0.62, 3.86), (-0.60, 3.86), (-0.60, 5.4), (-0.62, 5.4)], "glow #9c8f80 0.16", a + 0.1, b - 0.05)  # light behind the panes over it
    rim = _Way([(-21.9, 13.9), (-16.75, 6.52, 2.0), (-1.15, 18.13, 1.4), (-4.7, 22.6)])
    tr = along(rim)
    edge = lambda s, up: low(tr(s)) + up * (high(tr(s)) - low(tr(s)))
    rim.run(p, _bar(-0.36, 0.0, 0.0, 1.0), "paint #10151b", rise=edge, step=1.0)
    rim.run(p, _bar(-0.42, 0.018, 1.0, 1.022, 0.004), "paint #2a313a", rise=edge, step=1.0)
    roof = [*rim.beside(-0.2).q, (-9.5, 26.5), (-24.5, 17.5)]
    _flat_round(p, roof, lambda x, y: float(high(lean(x, y))) - 0.12, "concrete #4a4d50")
    _flat_round(p, roof, lambda x, y: float(low(lean(x, y))) + 0.03, "plastic #4c4844")
    return [_with_lamps(p, "Lounge house"), *_court_books(wall, lambda x, y: float(low(lean(x, y))), luck)]


def _court_books(wall, top, luck):
    """The room on the left: tall bookcases under lit flutes, round walls, a thin curtain and two soft sofas. top: how high the
    ceiling is over a place."""
    p, out = _Parts(luck.randrange(9999)), []
    p.dry = True
    floor = [*wall.beside(-0.05).q, (-4.6, 27.0), (-24.0, 17.0)]
    _flat_round(p, floor, 0.055, "timber #a88c6c 0.8")
    _flat_round(p, floor, lambda x, y: top(x, y) + 0.02, "plastic #868a8c")
    # small lamps in the ceiling
    for x, y in ((-7.95, 17.1), (-9.75, 20.8), (-9.9, 22.7), (-5.87, 15.06), (-5.84, 17.5), (-9.9, 18.6), (-7.2, 15.6), (-10.6, 15.4)):
        z = top(x, y) - 0.002
        p.round([(0.062, 0), (0.062, -0.012), (0.045, -0.014)], (x, y, z), "dark", None, 20, open=True).round([(0.044, 0), (0, 0.0005)], (x, y, z - 0.008), "glow #ffe2bd 14", None, 18, open=True)
    for k in range(9):  # fine joints between the panels of the ceiling
        a, b = np.array((-12.5 + 1.2 * k, 11.2 + 0.88 * k)), np.array((-16.6 + 1.2 * k, 18.6 + 0.88 * k))
        q = [a + (b - a) * t for t in np.linspace(0.02, 1, 12)]
        p.tube([(x, y, top(x, y) + 0.018) for x, y in q], 0.004, "dark", 4)
    # the flutes over the right bookcase and the wall that holds it
    _flutes(p, [(-7.02, 18.48), (-4.80, 18.48)], 3.27, 4.72, 0.205, 0.115, "smooth #dcc8aa", lit=1.0)
    p.lamp((-5.9, 18.12, 4.50), 46, "#ffdcb4", 2.1, 0.05, (-5.9, 18.55, 0)).lamp((-5.9, 18.1, 4.40), 4, "#fff0e0", 2.1, 0.05, (-5.9, 18.0, 9))
    p.box((-5.9, 18.95, 2.4), (2.5, 0.12, 4.8), "smooth #4e4238").box((-4.55, 18.3, 2.35), (0.5, 0.9, 4.7), "smooth #2a2623", edge=0.01)
    p.box((-6.98, 18.35, 1.80), (0.52, 0.10, 3.50), "smooth #dccbb1", (0, 0, 12), 0.01)
    # the round fluted wall and the pale one with a slot
    _flutes(p, [(-8.35, 17.9), (-7.95, 16.95, 0.45), (-7.0, 17.15, 0.45), (-6.9, 18.2)], 0.05, 3.62, 0.062, 0.016, "smooth #d3bd99", hollow=False, shade=0.45)
    p.box((-7.55, 14.55, 1.52), (0.82, 0.12, 2.96), "smooth #e3d3ba", (0, 0, 6), 0.02).box((-7.50, 14.48, 2.42), (0.026, 0.02, 0.62), "dark", (0, 18, 6), 0.004)
    # the left bookcase stands under big folds
    _flutes(p, [(-9.65, 13.98), (-8.31, 13.98)], 3.77, 5.6, 0.215, 0.13, "smooth #dcc8aa", lit=1.0)
    p.lamp((-8.93, 13.52, 5.20), 36, "#ffdcb4", 1.7, 0.05, (-8.93, 14.10, 0))
    p.box((-8.99, 14.45, 2.8), (1.42, 0.12, 5.6), "smooth #3c342d")
    p.box((-10.54, 14.1, 1.75), (1.65, 0.12, 3.4), "smooth #dcc9ab", edge=0.01).box((-10.54, 14.0, 3.52), (1.7, 0.10, 0.03), "glow #ffdcae 5", edge=0.004)
    p.lamp((-10.54, 13.9, 3.45), 30, "#ffdcb4", 1.6, 0.05, (-10.54, 14.02, 0))
    _curtain_on(p, _Way([(-8.20, 13.50), (-7.52, 14.25)]), 0.06, 5.2, luck, look="sheer #7c7a84 0.55", fold=0.14, deep=0.05)
    p.lamp((-8.1, 12.95, 0.75), 30, "#ffe2cc", 0.5, 0.7, (-7.9, 13.85, 0.7))  # on its lower half
    # the back: dark walls, a window with the evening in it
    p.box((-10.6, 24.0, 2.6), (12.5, 0.2, 5.2), "smooth #4c4540", (0, 0, 24)).box((-18.6, 16.4, 3.1), (9.0, 0.2, 6.2), "smooth #b9a68c", (0, 0, 38))
    for z0, z1, look in ((3.66, 4.14, "glow #c3c9e6 0.72"), (2.30, 3.56, "glow #b99a84 0.30"), (0.55, 2.22, "glow #9aa2cc 0.52")):
        p.box((-9.93, 21.0, (z0 + z1) / 2), (1.20, 0.05, z1 - z0), look, edge=0.004)
    p.box((-10.55, 20.96, 2.35), (0.07, 0.08, 3.7), "dark").box((-9.93, 20.96, 3.61), (1.2, 0.07, 0.07), "dark").box((-9.93, 20.96, 2.26), (1.2, 0.07, 0.07), "dark").box((-10.20, 20.96, 2.35), (0.04, 0.06, 3.7), "dark")
    for z in (0.80, 0.92, 1.04):  # a railing outside
        p.box((-9.93, 20.94, z), (1.2, 0.02, 0.018), "dark", edge=0.002)
    for x, y, w, z in ((-6.0, 16.9, 80, 4.35), (-9.1, 16.5, 52, 4.6), (-9.3, 19.4, 80, 4.6), (-14.0, 12.4, 190, 5.6)):
        p.lamp((x, y, z), w, "#ffd9b2", 1.2, 1.2, (x, y, 0))
    for x, y, w in ((-6.4, 16.2, 10), (-8.6, 18.2, 34), (-9.4, 14.8, 16), (-9.6, 21.2, 60)):
        p.lamp((x, y, 1.2), w, "#fff0dc", 2.0, 2.0, (x, y, 9))
    # lamps that wash over the bookcases and the round walls
    p.lamp((-5.9, 16.9, 3.1), 66, "#ffdcb8", 1.6, 0.4, (-5.85, 18.5, 1.0)).lamp((-8.98, 12.7, 3.6), 52, "#ffdcb8", 1.0, 0.4, (-8.98, 14.0, 1.0))
    p.lamp((-7.9, 15.3, 4.2), 62, "#ffe0c2", 0.8, 0.5, (-7.4, 17.0, 2.2)).lamp((-6.8, 13.6, 3.0), 26, "#ffe0c2", 0.6, 0.4, (-7.5, 14.5, 1.5))
    out.append(_with_lamps(p, "Lounge"))

    def add(name, x, y, turn=0.0, size=1.0, z=0.055, **said):
        out.append(put(name, (x, y, z), turn, size, seed=said.pop("seed", luck.randrange(3)), **said))
    add("bookcase", -5.86, 18.5, 0, wide=1.94, high=3.20, rows=7, cols=10, color="#8f7256", back="#8d7559", full=0.92)
    add("bookcase", -8.98, 14.0, 0, wide=1.28, high=3.70, rows=7, cols=6, color="#8a7058", back="#4a3f37", full=0.85)
    add("round sofa", -5.62, 16.95, 8, 1.0, wide=2.25, bend=0.5, cushions=0, color="#d8c4a4")
    add("round sofa", -6.75, 15.35, 200, 0.92, wide=1.55, bend=1.0, cushions=0, color="#c9ab88")
    return out


def _court_link(luck):
    """The low house between them, with the double door."""
    p, eye = _Parts(luck.randrange(9999)), lambda px: (px - 960) / 1333.33
    front = _Way([(-2.75, 18.33), (-0.2, 18.33), (2.75, 16.36)])
    at = [front.seen(eye(k)) for k in (799, 872, 946, 1058, 1141)]
    front.run(p, _bar(-0.45, 0.13, 3.12, 3.97, 0.01), "paint #5f7484")
    front.run(p, _bar(-0.50, 0.15, 3.97, 4.0, 0.004), "paint #718694")
    _glass_front(p, front, at[:3], 0.07, 3.12, luck, None, "glass #e6e4e0 0.88 0.12 1 0.5 0.3", deep=0.16, drops=120, runs=6, sill=0.07, foot=0.03)
    _glass_front(p, front, at[3:], 0.07, 3.12, luck, None, "glass #d6e2e6 0.86 0.14 1 0.5 0.3", deep=0.16, drops=120, runs=6, sill=0.07, foot=0.03)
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
        p.box((0, 0.0, (z0 + z1) / 2), (w, 0.012, z1 - z0), "glass #dce3e6 0.84 0.16 1 0 0.3", edge=0.001)
    for s in (-1, 1):
        c, l = s * w / 4, w / 2 - 0.012
        p.frame((c, -0.02, 1.25), (l, 2.40), 0.115, 0.055, dark)
        p.box((c, -0.02, 0.20), (l - 0.2, 0.05, 0.16), dark)
        p.box((c, -0.02, 1.30), (l - 0.21, 0.014, 2.2), "glass #d6e2e6 0.84 0.15 1 0 0.3", edge=0.001)
        p.rod((s * 0.075, -0.105, 0.62), (s * 0.075, -0.105, 1.72), 0.014, "steel", 10)
        for z in (0.74, 1.60):
            p.rod((s * 0.075, -0.105, z), (s * 0.075, -0.03, z), 0.009, "steel", 6)
    p.back()
    _flat_round(p, [*front.beside(-0.2).q, (4.6, 21.5), (-2.4, 23.5)], 3.92, "concrete #55585a")
    q = _Parts(luck.randrange(9999))
    q.dry = True
    room = [*front.beside(-0.10).q, (4.6, 21.5), (-2.4, 23.5)]
    _flat_round(q, room, 0.05, "smooth #7f7a74")
    _flat_round(q, room, 3.10, "smooth #d2c8bb")
    q.box((0.4, 22.4, 1.55), (8.0, 0.15, 3.1), "smooth #d6bfa3", (0, 0, -12))
    # thin curtains before the lit wall, tall panels beside them, and a planted strip with white rails along it all
    _curtain_on(q, _Way([(-2.35, 21.85), (0.12, 21.33)]), 0.08, 3.05, luck, look="sheer #cfc0ae 0.5", fold=0.19, deep=0.05)
    for x, y, w, look in ((0.26, 20.96, 0.27, "smooth #dcbc9e"), (0.49, 20.98, 0.20, "smooth #2b3138"), (0.71, 20.94, 0.19, "glow #93a9bf 0.34"), (0.90, 20.90, 0.16, "smooth #30363c"), (1.22, 20.86, 0.36, "smooth #cfc3a6"), (1.72, 20.84, 0.60, "smooth #23292f"),
                          (2.14, 20.76, 0.20, "glow #8f93b4 0.36"), (2.32, 20.76, 0.14, "smooth #23292f"), (2.52, 20.70, 0.27, "glow #9398b8 0.36"), (2.95, 20.64, 0.56, "smooth #2a3036")):
        q.box((x, y, 1.42), (w, 0.05, 2.62), look, (0, 0, -9), 0.004)
    q.box((1.55, 20.80, 2.92), (3.3, 0.07, 0.36), "smooth #8d8377", (0, 0, -9), 0.004)
    front.run(q, [(-0.62, 2.62), (-0.58, 2.62), (-0.58, 3.10), (-0.62, 3.10)], "smooth #333c44", at[2], at[4])
    hedges = [put("hedge", (x, y, 0.05), -10, 1.0, seed=k % 2, wide=2.0, high=0.68, deep=0.44) for k, (x, y) in enumerate(((-1.62, 21.0), (0.34, 20.66), (2.30, 20.31)))]
    for z, r in ((0.27, 0.006), (0.36, 0.011), (0.44, 0.006)):
        q.rod((-2.6, 20.60, z), (3.4, 19.54, z), r, "paint #dfe3e6", 8)
    q.lamp((0.2, 20.2, 3.0), 200, "#ffd6ae", 2.6, 1.6, (0.2, 20.4, 0)).lamp((0.4, 19.6, 0.4), 40, "#f4e6da", 2.0, 1.2, (0.4, 20.6, 9))
    q.lamp((-1.1, 18.75, 2.95), 26, "#ffd0a8", 0.8, 0.4, (-1.8, 20.3, 1.3)).lamp((-1.1, 22.15, 2.95), 60, "#ffe4c8", 2.4, 0.3, (-1.1, 21.7, 0.5))
    trees = [_coarse(tree((-1.72, 20.78, 0.05), 3.7, "oak", "#cdbcab", 2, 0.24)), _coarse(tree((-0.46, 20.95, 0.05), 3.7, "bare", seed=3))]  # their tops end between ceiling and roof
    return [_with_lamps(p, "Link"), _with_lamps(q, "Link room"), *hedges, *trees]


# Towers behind ----------------------------------------------------------------------------------------------------------------
def _lit_cloth(color="#ffffff", power=1.0):
    """A thin curtain with a lit room behind it. The mark 'tint' says how much light comes through at each point, and in which colour."""
    m = material("#000000", roughness=1.0)
    g = _Nodes(m.node_tree)
    s = next(n for n in m.node_tree.nodes if n.type == "BSDF_PRINCIPLED").inputs
    g.put(s["Emission Color"], g.vector("MULTIPLY", rgb(color)[:3], g.vector("ADD", g.stored("tint"), (1.0, 1.0, 1.0))))
    s["Emission Strength"].default_value, s["Specular IOR Level"].default_value = power, 0.0
    m.cycles.emission_sampling = "NONE"
    m["plain"] = True
    return m


def _window_folds(p, way, a, b, z0, z1, look, out=-0.30, step=0.075, deep=0.035, tint=None, tone=(1, 1, 1)):
    """A curtain for far away: folds without softness. tint: how bright its foot, its middle and its head are."""
    n = max(3, int((b - a) / step))
    s = np.linspace(a, b, n)
    o = out + deep * np.where(np.arange(n) % 2, 1, -1) * (0.6 + 0.4 * np.sin(np.arange(n) * 0.9))
    q = np.stack([np.interp(s, way.s, way.q[:, k]) + np.interp(s, way.s, way.n[:, k]) * o for k in (0, 1)], 1)
    rows = [z0, z1] if tint is None else [z0, z0 + (z1 - z0) * 0.62, z1]
    v = np.concatenate([np.column_stack([q, np.full(n, z)]) for z in rows])
    i = (np.arange(len(rows) - 1)[:, None] * n + np.arange(n - 1)).ravel()
    t = None if tint is None else (1 + np.repeat(tint, n) - 0.28 * np.tile(np.abs(np.linspace(-1, 1, n)) ** 1.5, len(rows)))[:, None] * np.asarray(tone) - 1
    return p.add(v, np.stack([i, i + 1, i + n + 1, i + n], 1), look, tint=t)


@_part("balcony tower", "terrace tower", "round tower", "apartment tower", "tower of flats")
def _balcony_tower(p, wide=27.0, deep=17.0, floors=13, storey=3.5, lit=0.27, swing=1.0, color="#b9b0aa", wall="#666c76", ribs=False):
    """A tall house of wide round floors, each reaching out its own way, with glass, pale curtains and a few lit rooms between them.
    swing: how different its floors are. ribs: with upright ribs and narrow balconies instead."""
    luck, w, d = p.chance, wide / 2, deep
    band, under = "smooth " + color, "smooth #8f8983"
    step, mid = (0.0, -w * 0.1) if ribs else (1.3, -w * 0.32)
    body = _Way([(0, d), (-w, d, 3.0), (-w, step, 3.0), (mid, step, 2.2), (mid + 2.6, 0, 2.2), (w, 0, 4.2), (w, d, 4.2), (0, d)], 0.3)
    reach = [(2.2, 2.1, 2.6, 2.4), (-1.6, 0.7, 1.4, 1.0), (2.8, 2.5, 2.9, 2.2), (3.3, 3.0, 3.4, 2.6), (0.4, 0.9, 1.2, 0.8), (3.0, 2.4, 3.0, 2.2)]
    pane = "glass #cfdde6 0.74 0.17"
    if "lit cloth" not in _looks:
        _looks["lit cloth"] = _lit_cloth()
    for k in range(floors + 1):
        z = k * storey
        if k:
            left, one, two, right = (0.85,) * 4 if ribs else [x * swing + luck.uniform(-0.3, 0.3) * swing for x in reach[(k + 1) % 6]]
            move = 0 if ribs else luck.uniform(-2.2, 2.2) * swing
            slab = _Way([(0, d + 0.7), (-w - left, d + 0.7, 3.4), (-w - left, step - one, 3.4), (mid + move, step - one, 3.0), (mid + 2.8 + move, -two, 3.0), (w + right, -two, 4.9), (w + right, d + 0.7, 4.9), (0, d + 0.7)], 0.3)
            tall = 0.5 if ribs else 0.52
            slab.run(p, _bar(-0.40, 0.0, z + 0.13, z + 0.32, 0.02), band)
            slab.run(p, _bar(-0.40, -0.07, z + 0.12 - tall, z + 0.14, 0.02), band)
            slab.run(p, _bar(-0.40, 0.0, z - tall - 0.04, z + 0.13 - tall, 0.02), band)
            _flat_round(p, slab.beside(-0.2).q[:-1], z + 0.10 - tall, under)
            _flat_round(p, slab.beside(-0.2).q[:-1], z + 0.14, "smooth #77777a")
            if max(one, two) > 1.5 and k < floors and luck.random() < 0.45 or ribs:
                slab.run(p, [(-0.16, z + 0.3), (-0.13, z + 0.3), (-0.13, z + 1.18), (-0.16, z + 1.18)], "glass #dfeaf0 0.80 0.14", ends=False)
                slab.run(p, _bar(-0.175, -0.115, z + 1.17, z + 1.21, 0.004), "steel")
        if k == floors:
            break
        z0, z1 = z + (0.32 if k else 0.0), z + storey - (0.42 if ribs else 0.44)
        s = 0.0
        while s < body.long - 0.3:
            e = min(body.long, s + luck.choice([1.25, 1.6, 1.9, 1.9, 2.4]))
            e = body.long if body.long - e < 0.9 else e
            if luck.random() < 0.27:
                body.run(p, [(-0.15, z0), (0.0, z0), (0.0, z1), (-0.15, z1)], "smooth " + wall, s, e)
            else:
                _pane_on(p, body, s + 0.04, e - 0.04, z0 + 0.05, z1 - 0.05, pane)
                body.run(p, _bar(-0.10, 0.03, z0, z0 + 0.09, 0.004), "paint #2d333b", s, e)
                body.run(p, _bar(-0.10, 0.03, z1 - 0.09, z1, 0.004), "paint #2d333b", s, e)
                what = luck.random()
                if what < lit:  # a lit room behind thin curtains, and a round lamp in it
                    _window_folds(p, body, s, e, z0, z1, "lit cloth", -0.45, tint=(-0.55, 0.0, 0.45), tone=np.array(luck.choice([(1.9, 1.40, 0.92), (1.7, 1.45, 1.25), (1.5, 1.05, 0.62)])) * luck.uniform(0.7, 1.2))
                    if luck.random() < 0.4 and e - s > 1.5:
                        (x, y), t = body.at((s + e) / 2, -0.38)
                        p.hoop((x, y, z1 - 0.55), 0.34, 0.03, "glow #fff0d8 6", "z", 20, 6)
                elif what < 0.95:
                    _window_folds(p, body, s, e, z0, z1, "lit cloth", tint=(-0.30, 0.0, 0.18), tone=np.array(luck.choice([(1.18, 1.20, 1.46), (1.38, 1.27, 1.44), (0.92, 1.03, 1.32)])) * luck.uniform(0.8, 1.25))
                else:
                    body.run(p, [(-1.4, z0), (-1.38, z0), (-1.38, z1), (-1.4, z1)], "smooth #39414d", s, e)
            body.box(p, s, (0.0 if not ribs else 0.18, (z0 + z1) / 2), (0.07, 0.16, z1 - z0) if not ribs else (0.42, 0.62, z1 - z0 + 0.4), "paint #2d333b" if not ribs else band, 0.01)
            s = e
    top = floors * storey
    core = _Way([(0, d - 2.5), (-w * 0.62, d - 2.5, 2), (-w * 0.62, 4.5, 2), (w * 0.62, 4.5, 2), (w * 0.62, d - 2.5, 2), (0, d - 2.5)], 0.4)
    core.run(p, [(-0.2, top), (0, top), (0, top + 2.6), (-0.2, top + 2.6)], "smooth " + wall)
    core.run(p, _bar(-0.4, 0.5, top + 2.6, top + 2.95, 0.03), band)
    _flat_round(p, core.q[:-1], top + 2.9, "smooth #77777a")
    p.rod((w * 0.2, d * 0.5, top + 2.6), (w * 0.2, d * 0.5, top + 7.5), 0.12, "zinc", 10)
    p.box((-w * 0.2, d * 0.5, top + 3.9), (2.6, 2.0, 2.0), "zinc", edge=0.05)


# The garden -----------------------------------------------------------------------------------------------------------------
def _court_garden(luck, flowers=1.0):
    """What lies between the houses: wet blocks, a path of dark slabs, two flower beds with short grass around them."""
    p, seed = _Parts(luck.randrange(9999)), luck.randrange(99)
    lawn = _Way([(-7.0, -2.9), (-0.455, 9.11, 3.5), (-0.487, 14.85)])
    soil = _Way([(-7.4, -2.0), (-2.94, 5.94, 6), (-2.12, 7.86, 2), (-0.70, 9.42, 1.6), (-0.60, 12.2, 6), (-0.66, 14.35)])
    rear = _Way([(-8.3, -2.0), (-4.6, 5.4, 5), (-3.03, 8.5, 5), (-2.35, 10.6, 5), (-0.92, 14.5)])
    walk = _Way([(-16.4, -1.9), (-7.1, 9.86, 6), (-4.18, 13.92, 6), (-1.70, 17.46)])
    wall = _Way([(-16.6, 7.0), (-2.19, 17.70)])
    foot = _Way([(2.62, 19.6), (1.70, 12.62, 3.0), (9.43, 3.52), (17.0, -5.4)])
    pools = [(2.55, 6.05, 1.5, 0.9), (0.15, 5.9, 1.9, 0.5), (-1.75, 5.75, 0.8, 0.45), (0.9, 9.5, 1.0, 1.6), (1.4, 4.2, 2.2, 1.0)]

    def lie(q):
        h = 0.0042 + 0.0030 * _wild(q, 0.5, 2, seed) + 0.0010 * _wild(q, 2.6, 2, seed + 1)
        for x, y, a, b in pools:
            e = np.hypot((q[:, 0] - x) / a, (q[:, 1] - y) / b) * 2 + 0.5 * _wild(q, 1.4, 3, seed + 2)
            h = h - 0.0085 * np.clip(1.3 - e, 0, 1)
        return h
    if "wet blocks" not in _looks:
        _looks["wet blocks"] = _wet_block_look()
        _looks["wet slabs"] = _wet_block_look("#807e7d", 0.8)
    line = [(-0.487, 14.85), (0.30, 15.75), (0.95, 16.75), (1.32, 17.35)]  # where the blocks end before the door
    court = [*lawn.beside(-0.12).q, *line, *foot.beside(-0.05).q, (17.5, -6), (-9, -6)]
    _blocks_in(p, court, 87.6, luck, lie=lie, lean=0.0095, gap=(0.008, 0.0055), shade=lambda x, y: -(0.34 + 0.24 * np.exp(-((x + 0.5) / 1.4) ** 2)) * np.clip((8.8 - y) / 2.4, 0, 1))
    _water_on(p, [*lawn.q, *line, *foot.beside(0.02).q, (17.5, -6), (-9, -6)], lie, rings=26)
    path = [*rear.q, (-0.66, 14.6), *line, (1.5, 17.6), (-0.2, 18.5), (-2.4, 18.5), *walk.q[::-1]]
    _within_boards(p, path, 32, 0.42, 0.011, 0.004, "wet slabs", luck, 0.05, tones=0.16, butts=0.78)
    _flat_round(p, path, -0.012, "concrete #0c0e10")
    # thin steel between grass and stone
    for way, out in ((lawn, 1), (walk, -1), (rear, 1)):
        way.run(p, _bar(-0.004, 0.012, -0.02, 0.040, 0.002) if out > 0 else _bar(-0.012, 0.004, -0.02, 0.040, 0.002), "paint #1c2126")
    # the front bed, its grass, and the strip of grass before the black wall
    bed = [*soil.q, (-0.80, 14.55), *rear.q[::-1]]
    _earth(p, bed, luck, 0.03, 900)
    out = _lawn_on(p, [*lawn.beside(-0.006).q, (-0.62, 14.75), *soil.beside(0.02).q[::-1]], luck, 0.004)
    out += _lawn_on(p, [*[q for q in walk.beside(0.02).q if q[0] > -4.9], (-1.95, 17.60), (-2.19, 17.62), (-5.2, 15.45)], luck, 0.004)
    # the bed under the windows
    front = [q for q in walk.beside(-0.05).q if q[0] < -3.7]
    under = [*front, (-3.95, 15.9), (-4.55, 15.85), *[q for q in wall.beside(0.09).q[::-1] if q[0] < -5]]
    _earth(p, under, luck, 0.03, 250)
    if flowers > 0:
        step = lambda x, a, b: np.clip((x - a) / (b - a), 0, 1)
        blot = lambda q, k, scale=0.9: 0.5 + 0.5 * _wild(q, scale, 2, seed + k)

        def inside(way, q):  # how far each place lies from the edge that one sees
            d = np.full(len(q), 9.0)
            for i in range(0, len(way), 3):
                d = np.minimum(d, np.hypot(q[:, 0] - way[i][0], q[:, 1] - way[i][1]))
            return d
        grown = [*soil.beside(-0.05).q, (-0.86, 14.35), *rear.beside(0.10).q[::-1]]
        along = lambda q: q[:, 0] * 0.36 + q[:, 1] * 0.933  # how far along the bed
        sun = lambda q: np.exp(-((q[:, 0] + 2.42) / 0.46) ** 2 - ((q[:, 1] - 8.15) / 0.56) ** 2)  # the yellow ones in the middle
        tall = lambda q: (0.74 + 0.26 * step(inside(soil.q, q), 0.02, 0.35)) * np.interp(q[:, 1], [6.5, 8.8, 11.0, 13.6], [1.22, 1.14, 1.00, 0.80]) * (0.80 + 0.40 * blot(q, 17, 2.4))
        gold = lambda q: np.clip(1.7 * sun(q) - 0.25, 0, 1)
        wine = lambda q: (1 - step(along(q) + 0.8 * (blot(q, 3) - 0.5), 6.1, 6.9)) * (1 - gold(q))
        _planted(grown, "wine", luck, 30 * flowers, wine, tall, size=0.80)
        _planted(grown, "yellow", luck, 29 * flowers, lambda q: np.clip(gold(q) * 1.1 + 0.07 * (1 - wine(q)) * (blot(q, 5, 1.6) > 0.64), 0, 1), tall, size=0.92)
        _planted(grown, "violet", luck, 29 * flowers, lambda q: (1 - wine(q)) * (1 - 0.95 * gold(q)) * (1 - 0.6 * step(along(q), 12.9, 13.5)), tall, size=0.88)
        _planted(grown, "orange", luck, 14 * flowers, lambda q: 0.10 * wine(q) + 0.8 * step(along(q), 12.8, 13.4), tall)
        _planted(grown, "violet", luck, 5 * flowers, wine, lambda q: 0.6 * tall(q))
        # the white ones stand at the right end, the others are mixed
        high = lambda q: (0.55 + 0.45 * step(inside(front, q), 0.05, 0.60)) * np.interp(q[:, 0], [-9.0, -7.7, -6.6, -5.6], [0.74, 1.10, 1.22, 0.98])
        pale = lambda q: step(q[:, 0], -6.5, -5.5)
        _planted(under, "white", luck, 17 * flowers, lambda q: np.clip(pale(q) + 0.10, 0, 1), high, size=0.86)
        _planted(under, "orange", luck, 17 * flowers, lambda q: (1 - pale(q)) * np.clip(blot(q, 11, 1.3) * 2.2 - 0.55, 0, 1), high, size=0.86)
        _planted(under, "yellow", luck, 15 * flowers, lambda q: (1 - pale(q)) * 0.6 * (blot(q, 13, 1.1) > 0.58), high)
        _planted(under, "pink", luck, 21 * flowers, lambda q: (1 - 0.95 * pale(q)) * np.clip(1.25 - blot(q, 11, 1.3) * 2.0, 0, 1), lambda q: 0.85 * high(q))
        _planted(under, "violet", luck, 8 * flowers, lambda q: 1 - 0.8 * pale(q), lambda q: 0.7 * high(q))
    # the light that falls out of the windows
    for x, y, w in ((-10.2, 11.45, 5), (-7.4, 13.5, 7), (-5.0, 15.3, 9)):
        p.lamp((x, y, 2.3), w, "#ffcf9c", 2.8, 2.6, (x + 1.6, y - 2.1, 0.4))
    p.lamp((0.0, 17.75, 2.95), 760, "#ffe0c6", 2.8, 0.4, (-0.05, 15.6, 0.0))  # over the door
    p.lamp((0.9, 12.6, 3.25), 46, "#b4cdf0", 2.6, 4.2, (0.9, 12.5, 0.0))  # the sky between the houses
    for x, y, w in ((2.55, 11.2, 12), (4.55, 8.85, 12), (6.75, 6.25, 12), (9.0, 3.6, 11)):
        p.lamp((x, y, 1.9), w, "#ffd8b6", 2.8, 2.6, (x - 2.2, y - 1.9, 0.0))
    # what the wet ground throws back up under the round roof
    for x, y in ((0.6, 9.6), (3.4, 6.5), (6.2, 3.2), (9.0, -0.2)):
        p.lamp((x, y, 0.10), 62, "#a3c0ea", 3.6, 3.6, (x + 0.01, y, 9))
    return _with_lamps(p, "Garden")


def _court_behind(luck):
    """What stands behind one who looks at the houses, for the mirrors: grass, hedges, bare trees and a dark tower."""
    p = _Parts(luck.randrange(9999))
    p.box((0, 0, -0.115), (400, 400, 0.05), "concrete #23272a")
    ring = [(-60, -70), (60, -70), (60, -6.2), (17.6, -6.2), (-9.2, -6.2), (-17.5, -2.4), (-23.5, 12.0), (-60, 30)]
    _flat_round(p, ring, 0.0, "concrete #1c2a14")
    _on_its_feet(p.done("Ground behind"))
    for x, y, t, w in ((-7.5, -9.2, 180, 5.2), (-1.8, -9.2, 180, 5.2), (3.9, -9.2, 180, 5.2), (9.6, -9.2, 180, 5.2), (-20.0, -1.6, 73, 5.2), (-21.6, 3.9, 73, 5.2), (-15.4, -8.2, 150, 5.2)):
        put("hedge", (x, y, 0), t, 1.0, seed=luck.randrange(2), wide=5.4, high=1.05, deep=0.9)
    for x, y, h, k in ((-3.6, -13.0, 6.4, 1), (0.6, -14.5, 7.2, 2), (5.6, -13.5, 6.0, 3), (-9.5, -14.0, 7.0, 2), (-25.0, 0.5, 6.8, 1), (-24.0, -6.5, 7.4, 3)):
        _coarse(tree((x, y, 0), h, "bare", seed=k))
    for x, y, t in ((-32.0, 11.0, 78), (-32.9, 16.3, 82), (-33.4, 21.7, 86), (-33.6, 27.1, 90), (31.0, 3.0, -72), (32.4, 8.2, -78), (33.2, 13.5, -84), (33.5, 18.9, -88), (33.5, 24.3, -90), (10.5, 35.0, 0), (15.9, 35.2, 2), (21.3, 35.2, 0), (26.7, 34.8, -4), (31.5, 31.5, -60)):
        put("hedge", (x, y, 0), t, 1.0, seed=int(abs(y)) % 2, wide=5.4, high=1.05, deep=0.9)
    for h, k, places in ((8.4, 5, ((-27.5, 7.5, 0, 0), (-29.5, -4.0, 0, 70), (-20.5, -13.5, 0, 200), (-33.0, 15.0, 0, 130), (-38.5, 21.0, 0, 20), (-41.0, 29.0, 0, 250), (36.0, 6.0, 0, 80), (39.5, 15.0, 0, 310), (35.5, 23.0, 0, 170), (44.0, -4.0, 0, 30), (13.0, 40.0, 0, 60), (20.5, 43.0, 0, 190), (27.5, 40.0, 0, 270))), (6.6, 8, ((-14.0, -17.0, 0, 0), (-6.0, -19.0, 0, 90), (3.2, -19.5, 0, 200), (11.5, -18.0, 0, 300), (19.0, -15.0, 0, 40), (-24.5, -9.0, 0, 250), (27.0, -13.0, 0, 120), (34.0, -9.0, 0, 200), (-36.5, 33.0, 0, 70), (41.0, 27.0, 0, 330), (17.0, 47.0, 0, 20), (33.5, 45.0, 0, 110)))):
        one = _coarse(tree(places[0][:3], h, "oak", seed=k))  # a park edge, dark against the sky
        repeat(one, list(places), vary=0.08)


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
    puffs = g.noise(g.join(x / over, y / over, 0.0), 1.45, 7, 0.60, 0.5)
    c = g.blend(c, (0.060, 0.25, 0.60, 1), g.math("MINIMUM", g.step(puffs, 0.53, 0.40) * 1.35 * clouds, 1.0))
    c = g.blend(c, (0.62, 1.40, 2.30, 1), g.math("MINIMUM", g.step(puffs, 0.52, 0.62) * 1.35 * clouds, 1.0))
    c = g.blend(c, (0.60, 0.86, 1.30, 1), g.step(z, 0.10, 0.0) * 0.8)
    c = g.blend(c, (0.085, 0.13, 0.18, 1), g.step(z, -0.02, -0.12))
    ray = g.node("LightPath")
    calm = g.blend(g.blend((0.50, 0.66, 0.88, 1), (0.42, 0.90, 1.60, 1), g.step(high, 0.02, 0.30)), (0.05, 0.075, 0.10, 1), g.step(z, 0.0, -0.05))
    even = g.blend((0.70 * fill, 0.98 * fill, 1.48 * fill, 1), (0.05, 0.075, 0.10, 1), g.step(z, 0.02, -0.10))
    seen = g.blend(g.blend(even, calm, g.out(ray, "Is Glossy Ray")), c, g.out(ray, "Is Camera Ray"))  # mirrors show a paler sky than the eye sees
    scene["open sky"] = 1.5 * power  # rain() asks how much light falls on its drops
    around = g.node("Background", {"Color": seen, "Strength": power})
    around.name = "Around"
    tree.links.new(around.outputs[0], g.node("OutputWorld").inputs[0])
    return around


# The whole place ------------------------------------------------------------------------------------------------------------
def court(seed=1, people=5, walker=None, flowers=1.0, towers=True, air=1.0, sky=True):
    """A modern court at dusk, wet from rain: on the left a lounge behind tall glass, on the right a round glass house with a gym
    under black blades and a wide timber canopy, a low link with the door between them, flower beds, small wet blocks, and tall round
    towers in the haze. One stands at (0, 0) and looks along y: camera((0, 0, 1.65), (0, 10, 1.65), lens=25), then
    scene.camera.data.shift_y = 0.078 shows more of the sky with upright walls; then rain().
    people: how many are about: one with an umbrella on the path, two in the gym, one at the books, and one on the sofa if your
    walker can sit; walker: who they are, see walkers(). flowers: 0 none to 1 full beds. towers: with the city behind. air: how
    thick the haze is, 0 for clear air. sky: False keeps the sky that you made yourself."""
    luck = random.Random(seed * 31 + 2)
    if sky:
        rainy_dusk(1.08)
    out = [*_court_drum(luck), *_court_lounge(luck), *_court_link(luck), _court_garden(luck, flowers)]
    _court_behind(luck)
    if towers:
        out.append(put("balcony tower", (-20.1, 66.7, 0), 10, 1.0, seed=0, wide=22.6))
        out.append(put("balcony tower", (-9.6, 84.0, 0), 4, 1.0, seed=1, wide=8.5, deep=12.0, floors=16))
        out.append(put("balcony tower", (-3.2, 116.0, 0), 20, 1.0, seed=1, wide=20.0, floors=11, ribs=True, lit=0.24, storey=3.9))
        out.append(put("balcony tower", (12.6, 122.0, 0), -6, 1.0, seed=2, wide=20.0, floors=9, ribs=True, lit=0.16, storey=3.7))
        for x, y, turn in ((34.0, -34.0, 146), (74.0, 20.0, -78), (-76.0, 34.0, 70), (42.0, 66.0, -24)):  # the panes on the left mirror the first; the rest are there for other cameras
            out.append(put("balcony tower", (x, y, 0), turn, 1.0, seed=0))
            for o in [out[-1], *out[-1].children_recursive]:
                o.visible_glossy = o.visible_glossy and y < 0
    spots = [((-5.5, 10.2, 0.006), 108, {"umbrella": True, "doing": "walk"}), ((5.72, 12.1, 0.066), 100, {"umbrella": False, "doing": "walk"}), ((4.85, 13.9, 0.066), 165, {"umbrella": False, "doing": "stand"}),
             ((-6.2, 17.95, 0.055), 185, {"umbrella": False, "doing": "stand"}), ((-6.9, 15.3, 0.48), 150, {"umbrella": False, "doing": "sit"})]
    if walker is None:  # neither passer_by() nor the plain figure can sit
        spots = spots[:4]
    out += walkers(spots[:people], walker, seed, 1.0)
    wet(1.0, 1.0)
    if air:
        far_haze(186 / air, (0.25, 0.46, 0.80), (0.25, 0.46, 0.80), start=13.5, low=0.7)
    return out
