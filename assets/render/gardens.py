# Gardens: beds of flowers, short grass, hedges, earth, and small wet blocks of stone underfoot. Plants of one kind share a few
# meshes, so that a big bed costs little. Runs before courts.py, in the same space.


# Stone and earth ------------------------------------------------------------------------------------------------------------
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


def _wet_block_look(color="#52636e", film=1.0):
    """Stone blocks in the rain: a thin film of water lies on them, broken by their grain, so that lamps leave long soft streaks."""
    m = material(color, roughness=0.7)
    g = _Nodes(m.node_tree)
    s = next(n for n in m.node_tree.nodes if n.type == "BSDF_PRINCIPLED").inputs
    at = g.out(g.node("NewGeometry"), "Position")
    big, mid, fine, tiny = g.noise(at, 0.7, 4, 0.6), g.noise(at, 7.0, 4, 0.6), g.noise(at, 46.0, 3, 0.6), g.noise(at, 230.0, 2, 0.6)
    c = g.shade(rgb(color)[:3], g.line(mid, 0.3, 0.7, 0.80, 1.14) * g.line(fine, 0.3, 0.7, 0.86, 1.12) * g.line(tiny, 0.3, 0.7, 0.88, 1.12))
    c = g.vector("MULTIPLY", c, g.vector("ADD", g.stored("tint"), (1.0, 1.0, 1.0)))
    g.put(s["Base Color"], g.shade(c, 0.50))
    s["Roughness"].default_value = 0.5
    grain = fine * 0.55 + tiny * 0.45
    g.put(s["Normal"], g.out(g.node("Bump", {"Height": grain, "Strength": 0.5, "Distance": 0.004}), "Normal"))
    s["Coat IOR"].default_value = 1.62  # more than water has: the film hides all that is rough beneath it
    film_ = g.line(big * 0.55 + mid * 0.45, 0.36, 0.62, 0.70, 1.0) * film
    g.put(s["Coat Weight"], film_ * g.line(g.xyz(g.stored("tint"))[1], -0.7, 0.5, 0.35, 1.2))  # pale stones are the wetter ones
    g.put(s["Coat Roughness"], g.line(mid * 0.5 + big * 0.5, 0.35, 0.62, 0.15, 0.05))
    g.put(s["Coat Normal"], g.out(g.node("Bump", {"Height": grain, "Strength": 0.08, "Distance": 0.0025}), "Normal"))
    s["Specular IOR Level"].default_value = 0.55
    m["plain"] = True
    return m


def _blocks_in(p, outline, turn, luck, wide=0.127, longs=(0.142, 0.15, 0.15, 0.158, 0.19), thick=0.05, look="wet blocks", lie=None, tones=0.40, gap=(0.012, 0.0075), edge=0.0025, lean=0.0045, shade=None):
    """Small blocks laid in courses, within an outline (x, y). turn: which way the courses run, in degrees. lie: says for many places
    (n, 2) how high the ground is there. gap: between their ends and between the courses. Every block has its own shade, and leans a
    little its own way (lean). shade: says for places x and y how much lighter or darker the ground is there."""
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
    rise = np.stack([(lie(q + d * 0.1) - lie(q - d * 0.1)) / 0.2 if lie else np.zeros(n) for d in (u, w)], 1) + rng.normal(0, lean, (n, 2))
    h = h + rng.normal(0, 0.0006, n)
    sign = np.array([(-1, -1), (1, -1), (1, 1), (-1, 1)], float)
    half = np.stack([l / 2 - gap[0] / 2, np.full(n, wide / 2 - gap[1] / 2)], 1)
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
    shade_ = rng.normal(0, tones * 0.55, n) + np.where(kind > 0.72, tones * 1.6, 0) - np.where(kind < 0.24, tones * 1.25, 0) + (shade(q[:, 0], q[:, 1]) if shade else 0.0)
    cool = rng.normal(0, 0.03, n)
    tint = np.repeat(np.stack([shade_ - cool, shade_, shade_ + cool], 1), 12, 0)
    p.add(v, (np.arange(n)[:, None, None] * 12 + f[None]).reshape(-1, 4), look, tint=tint)
    return p


def _water_on(p, outline, lie, level=0.0, cell=0.07, rings=9):
    """Water that stands where the ground lies lower than this level. rings: from drops, on a square metre."""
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
        _looks["still water"] = _still_water(0.8)
    p.add(np.column_stack([q[used], np.full(len(used), level)]), f.reshape(-1, 4), "still water", True)
    rng = np.random.default_rng(len(used))  # rings where drops have just fallen
    at = q[used][rng.integers(0, len(used), int(rings * len(used) * cell * cell))] + rng.uniform(-cell / 2, cell / 2, (int(rings * len(used) * cell * cell), 2))
    t = np.arange(25) * math.tau / 24
    for x, y in at:
        r = rng.uniform(0.018, 0.075)
        for k in range(rng.integers(1, 4)):
            a = r * (1 - 0.30 * k)
            v = np.concatenate([np.stack([x + (a + d) * np.cos(t), y + (a + d) * np.sin(t), np.full(25, level + h)], 1) for d, h in ((-0.006, 0.0004), (0.0, 0.0030), (0.006, 0.0004))])
            i = np.concatenate([np.arange(24), np.arange(24) + 25])
            p.add(v, np.stack([i, i + 1, i + 26, i + 25], 1), "still water", True)
    return p


def _earth(p, outline, luck, z=0.03, bark=700, look="concrete #38211a dry", heap=0.05):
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
        p.add(v, np.arange(n)[:, None] * 4 + np.arange(4), "wood #7a4426 dry", tint=np.repeat(rng.normal(0, 0.35, n), 4))
    return p


# Flowers --------------------------------------------------------------------------------------------------------------------
def _petals(n, long, broad, cup=0.2, ruffle=0.0, droop=0.0, nu=2, nv=3, start=0.1, turn=0.0, lift=0.0, rng=None, frill=0.0, loose=0.10):
    """A ring of petals of one flower that looks up, as (points, faces, how far out each point is, how far aside). broad: the width at
    five places from the middle of the flower to the tip, as parts of its radius. frill: how deep the rims are notched and curled.
    loose: how differently the petals are tilted."""
    u, v = np.meshgrid(np.linspace(-1, 1, nu + 1), np.linspace(0, 1, nv + 1))
    u, v = u.ravel(), v.ravel()
    w = np.interp(v, [0, 0.25, 0.5, 0.75, 1], broad) * long / 2
    i = (np.arange(nv)[:, None] * (nu + 1) + np.arange(nu)).ravel()
    f = np.stack([i, i + 1, i + nu + 2, i + nu + 1], 1)
    verts, faces, out, aside = [], [], [], []
    for k in range(n):
        a = turn + math.tau * k / n + (rng.normal(0, 0.22 / n) if rng is not None else 0)
        size, tilt, phase = (rng.uniform(0.86, 1.08), rng.normal(0, loose), rng.uniform(0, 6)) if rng is not None else (1.0, 0.0, 0.0)
        r = long * (start + (1 - start) * v * (1 - 0.10 * u * u)) * size
        z = long * (lift + cup * v ** 1.6 - droop * v ** 2.4 - 0.10 * u * u * v * (1 - v) * 4 + tilt * v + ruffle * v ** 1.5 * np.sin(u * 5.2 + phase))
        if frill:
            rim = np.maximum(v, np.abs(u) * np.clip(v * 1.8, 0, 1)) ** 4
            r = r * (1 + frill * rim * (0.6 * np.sin(u * 8.5 + phase * 2) + 0.5 * np.sin(u * 15.0 + v * 9.0 + phase * 5)))
            z = z + long * frill * rim * np.cos(u * 11.0 + v * 8.0 + phase * 3)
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

_BLOOMS = {  # colours; radius of a flower; height, radius and flowers of one plant; its leaves: how many, how long, how wide; their colour
    "wine": (("#5a1530", "#6a1c38", "#521a3a", "#8c2a1e"), 0.050, 0.47, 0.17, 12, 84, 0.15, 0.046, "#4d6a42"),
    "yellow": (("#b97a1c", "#c48824", "#a96c18"), 0.043, 0.42, 0.18, 13, 46, 0.17, 0.048, "#466238"),
    "violet": (("#7a5ca2", "#8a6cb0", "#664a8c", "#a088be"), 0.021, 0.46, 0.20, 56, 170, 0.080, 0.014, "#48603a"),
    "white": (("#cfc3ae", "#d8ceba", "#c2b49e"), 0.036, 0.46, 0.17, 12, 70, 0.09, 0.022, "#445a36"),
    "pink": (("#b67a92", "#c28ea0", "#a5607c"), 0.037, 0.42, 0.17, 10, 70, 0.09, 0.024, "#445a36"),
    "orange": (("#b4561c", "#bf6a28", "#a3441a", "#c4862e"), 0.038, 0.44, 0.18, 10, 60, 0.12, 0.026, "#486038"),
}
_plants = {}


def _bed_plant(kind, form):
    """One plant of a flower bed: leaves, stalks and flowers from one root. The mesh is made once for each form and then shared."""
    if (kind, form) in _plants:
        return _plants[kind, form]
    colors, r, tall, around, heads, leaves, long, wide, green = _BLOOMS[kind]
    p, rng, green = _Parts(form), np.random.default_rng(list(_BLOOMS).index(kind) * 17 + form), "leaf %s 0.30" % green
    a, q, low = rng.uniform(0, math.tau, heads), np.sqrt(rng.uniform(0.01, 1, heads)), rng.random(heads) < (0.16 if kind == "wine" else 0.30)
    h = np.where(low, tall * rng.uniform(0.32, 0.72, heads), tall * (1 - 0.28 * q * q) * rng.uniform(0.80, 1.07, heads))
    q = np.where(low, rng.uniform(0.75, 1.15, heads), q)
    out = np.stack([np.cos(a), np.sin(a), 0 * a], 1)
    top = out * (q * around)[:, None] + np.stack([0 * a, 0 * a, h], 1)
    lean = out * (0.15 + 0.45 * q + 0.7 * low)[:, None] + np.column_stack([rng.normal(0, 0.24, (heads, 2)), np.ones(heads)])
    pick, tone, spin, size = rng.integers(0, 4, heads), rng.integers(0, len(colors), heads), rng.uniform(0, math.tau, heads), rng.uniform(*((0.55, 1.22) if kind == "wine" else (0.76, 1.16)), heads)
    if heads > 30:  # the smallest flowers stand in sprays, with gaps between them
        spray = rng.integers(0, heads // 6, heads)
        top = top[spray] * 0.78 + top * 0.22 + rng.normal(0, 0.010, (heads, 3))
    base = np.array([rgb(c)[:3] for c in colors])
    dye = base[tone] / base[0] * rng.normal(1.0, 0.16, (heads, 1)) - 1
    for k in range(4):
        on = pick == k
        for v, f, t, look in _bloom_form(kind, r, rng, k):
            _copied(p, (v, f, t), top[on], lean[on], spin[on], size[on], look or "leaf %s 0.30" % colors[0], None if look else dye[on])
    # stalks: from the root over a knee up to each flower
    foot = np.column_stack([rng.normal(0, around * 0.16, (heads, 2)), np.full(heads, -0.03)])
    mid = foot * [0.45, 0.45, 0.40] + top * [0.55, 0.55, 0.60]
    thick = 0.0015 + r * 0.020
    ring = np.array([(1, 0, 0), (-0.5, 0.87, 0), (-0.5, -0.87, 0)])
    v = np.stack([b[:, None] + ring[None] * w for b, w in ((foot, thick * 1.4), (mid, thick), (top - lean * 0.004, thick * 0.8))], 1).reshape(-1, 3)
    j = np.arange(3)
    f = np.concatenate([np.stack([j + b, np.roll(j, -1) + b, np.roll(j, -1) + b + 3, j + b + 3], 1) for b in (0, 3)])
    p.add(v, (np.arange(heads)[:, None, None] * 9 + f[None]).reshape(-1, 4), green, True, tint=np.tile(np.repeat([-0.5, -0.2, 0.1], 3), heads))
    # leaves: some on the stalks, many low down and all around
    k, t, a = rng.integers(0, heads, leaves), rng.beta(1.1, 1.9, leaves), rng.uniform(0, math.tau, leaves)
    at = foot[k] * (1 - t)[:, None] + top[k] * t[:, None]
    rise = rng.uniform(-0.05, 0.85, leaves)
    v, f, tt = _leaf_form(1.0, wide / long, 0.46)
    way = np.stack([np.cos(a) * np.cos(rise), np.sin(a) * np.cos(rise), np.sin(rise)], 1)
    side = np.stack([-np.sin(a), np.cos(a), 0 * a], 1)
    upw = np.cross(way, side)
    l = long * rng.uniform(0.60, 1.30, leaves) * (1.20 - 0.55 * t)
    w = at[:, None] + (v[None, :, :1] * way[:, None] + v[None, :, 1:2] * side[:, None] + v[None, :, 2:] * upw[:, None]) * l[:, None, None]
    shade_ = (1 + tt[None, :, 0]) * (0.80 + 0.55 * t + rng.normal(0, 0.18, leaves))[:, None] - 1
    warm = np.repeat(rng.normal(0, 0.10, leaves), len(v))
    p.add(w.reshape(-1, 3), (np.arange(leaves)[:, None, None] * len(v) + f[None]).reshape(-1, 4), green, True, tint=np.stack([shade_.ravel() + warm, shade_.ravel(), shade_.ravel()], 1))
    # a few long blades rise out of it and bend over
    n, u = 4, np.linspace(0, 1, 9)
    a, high_, far = rng.uniform(0, math.tau, n), tall * rng.uniform(0.70, 1.12, n), around * rng.uniform(0.9, 2.0, n)
    for k in range(n):
        ahead, aside, w = np.array([math.cos(a[k]), math.sin(a[k])]), np.array([-math.sin(a[k]), math.cos(a[k])]), 0.0034 * (1 - u ** 3 * 0.9)
        mid = ahead * (0.02 + far[k] * u ** 1.9)[:, None] + aside * (0.02 * np.sin(u * 2 + k))[:, None]
        z = high_[k] * (1.32 * u - 0.42 * u ** 2.6)
        v = np.concatenate([np.column_stack([mid + aside * (w * e)[:, None], z + abs(e) * 0.0016]) for e in (-1, 0, 1)])
        i = np.concatenate([np.arange(8), np.arange(8) + 9])
        p.add(v, np.stack([i, i + 1, i + 10, i + 9], 1), green, True, tint=np.outer(np.tile(0.4 + 1.1 * u, 3), [1.0, 0.72, 0.42]))
    _plants[kind, form] = p.done("Plant")
    return _plants[kind, form]


def _bed_spots(outline, per, luck):
    """Places on the ground within an outline, so many on a square metre, neither in rows nor in heaps."""
    rng, cell, ring = np.random.default_rng(luck.randrange(99999)), 1 / math.sqrt(per), np.asarray(outline, float)
    lo, hi = ring.min(0), ring.max(0)
    x, y = np.meshgrid(np.arange(lo[0], hi[0] + cell, cell), np.arange(lo[1], hi[1] + cell, cell * 0.87))
    x = x + (np.arange(len(x)) % 2)[:, None] * cell / 2
    q = np.stack([x.ravel(), y.ravel()], 1)
    q = q + rng.uniform(-0.36, 0.36, q.shape) * cell
    return q[_lies_in(q, ring)], rng


def _planted(outline, kind, luck, per=22, where=None, tall=None, z=0.03, forms=6, size=1.0):
    """Plants of one kind all over an outline (x, y), each turned its own way. kind: wine, yellow, violet, white, pink or orange. per:
    plants on a square metre. where: says for many places (n, 2) how likely one stands there, 0 to 1. tall: how tall they are
    there, 1 is usual. size: how broad they grow."""
    q, rng = _bed_spots(outline, per, luck)
    if where is not None:
        q = q[rng.random(len(q)) < where(q)]
    high = np.ones(len(q)) if tall is None else np.asarray(tall(q), float)
    out = []
    for (x, y), h in zip(q, high):
        s = rng.uniform(0.86, 1.14) * size
        o = _on_its_feet(_bed_plant(kind, int(rng.integers(0, forms))), (x, y, z), (rng.normal(0, 4), rng.normal(0, 4), rng.uniform(0, 360)), 1.0, "Plant")
        o.scale = (s * (0.55 + 0.45 * h), s * (0.55 + 0.45 * h), s * h)
        out.append(o)
    return out


def _tuft(form, look, high=0.045, wide=0.0030, around=0.060, blades=130):
    """A handful of short grass, every blade bent its own way. Shared by all that ask for the same one."""
    key = ("grass", form, look, high)
    if key not in _plants:
        p, rng = _Parts(form), np.random.default_rng(form + 5)
        a = rng.uniform(0, math.tau, blades)
        q = np.stack([np.cos(a), np.sin(a)], 1) * (around * np.sqrt(rng.random(blades)))[:, None]
        t, h = rng.uniform(0, math.tau, blades), high * rng.uniform(0.55, 1.25, blades)
        side, ahead = np.stack([np.cos(t), np.sin(t)], 1), np.stack([-np.sin(t), np.cos(t)], 1)
        lean, bend, w = rng.uniform(0.05, 0.5, blades), rng.uniform(0.0, 0.8, blades), wide * rng.uniform(0.7, 1.4, blades)
        rows = []
        for u, k in ((0.0, 1.0), (0.45, 0.95), (0.8, 0.6), (1.0, 0.08)):
            mid = q + ahead * (h * (lean * u + bend * u * u * 0.8))[:, None]
            for e in (-1, 1):
                rows.append(np.column_stack([mid + side * (w * k * e)[:, None], h * (u - 0.22 * bend * u * u)]))
        f = np.array([(0, 1, 3, 2), (2, 3, 5, 4), (4, 5, 7, 6)])
        tone = np.repeat(rng.normal(0, 0.20, blades), 8) + np.tile([-0.5, -0.5, -0.1, -0.1, 0.12, 0.12, 0.28, 0.28], blades)
        dry = np.repeat(rng.random(blades) < 0.05, 8)
        p.add(np.stack(rows, 1).reshape(-1, 3), (np.arange(blades)[:, None, None] * 8 + f[None]).reshape(-1, 4), look, True, tint=np.stack([tone + dry * 0.9, tone + dry * 0.25, tone * 0.7], 1))
        _plants[key] = p.done("Grass")
    return _plants[key]


def _lawn_on(p, outline, luck, z=0.0, look="leaf #2a5022 0.25", under="concrete #1c2a14", per=230, inset=0.045):
    """A lawn within an outline (x, y): a dark ground and tufts of short grass that stand close."""
    _flat_round(p, outline, z + 0.012, under)
    q, rng = _bed_spots(outline, per, luck)
    ring = np.asarray(outline, float)
    a, b = ring, np.roll(ring, -1, 0)
    d = b - a
    l2 = np.maximum((d ** 2).sum(1), 1e-9)
    out = []
    for x, y in q:  # none may hang over the edge
        t = np.clip(((np.array((x, y)) - a) * d).sum(1) / l2, 0, 1)
        if np.hypot(*(a + d * t[:, None] - (x, y)).T).min() < inset:
            continue
        o = _on_its_feet(_tuft(int(rng.integers(0, 4)), look), (x, y, z + 0.008), (0, 0, rng.uniform(0, 360)), 1.0, "Grass")
        o.scale = (1.0, 1.0, rng.uniform(0.8, 1.2))
        out.append(o)
    return out


def _bloom_form(kind, r, rng, k=0):
    """One flower of a kind that looks up, in up to three parts: (points, faces, tint, look or None for the petal colour). k: which of
    its four forms."""
    parts = []

    def rimmed(o, u):  # dark in its middle, with a thin pale rim
        rim = np.clip((np.maximum(o, np.abs(u) * np.clip(o * 1.6, 0, 1)) - 0.86) / 0.14, 0, 1)
        return (-0.74 + 0.66 * o)[:, None] + rim[:, None] * np.array([1.3, 2.9, 2.2]) + 0.16 * np.sin(u * 19)[:, None]

    def dome(count, size, broad, spread, high, tint, *how, **more):  # a head of many small flowers
        all_ = []
        for i in range(count):
            t, far = i * 2.4, math.sqrt((i + 0.4) / count)
            v, f, o, u = _petals(5, r * size, broad, 0.12, *how, 0.05, rng.uniform(0, 6), 0.0, rng, **more)
            e = np.array([math.cos(t), math.sin(t), 0.0])
            v = v + np.outer(v @ e, [0, 0, -math.tan(far * 0.9) * 0.6]) + e * r * far * spread + (0, 0, r * (high * (1 - far * far) + rng.uniform(-0.03, 0.05)))
            all_.append((v, f, tint(o, u) + rng.normal(0, 0.07)))
        n = np.cumsum([0] + [len(a[0]) for a in all_[:-1]])
        parts.append((np.concatenate([a[0] for a in all_]), np.concatenate([a[1] + i for a, i in zip(all_, n)]), np.concatenate([a[2] for a in all_]), None))
    if kind == "wine" and k == 3:
        dome(13, 0.44, (0.30, 0.80, 1.15, 1.10, 0.62), 0.92, 0.50, rimmed, 0.08, 0.12, 3, 3, frill=0.12, loose=0.24)
    elif kind == "wine":  # frilled petals: a few broad ones, or many in a thick round head
        few, many = ((5, 1.0, 0.0, 0.05, 0.20, 1.36), (4, 0.78, 0.05, 0.30, 0.06, 1.24), (3, 0.44, 0.08, 0.70, 0.0, 1.2)), ((8, 1.0, 0.0, 0.10, 0.30, 0.80), (7, 0.84, 0.08, 0.36, 0.18, 0.82), (6, 0.64, 0.16, 0.66, 0.08, 0.86), (4, 0.40, 0.20, 1.0, 0.0, 0.95))
        for n, long, lift, cup, droop, wide in few if k == 0 else many:
            v, f, o, u = _petals(n, r * long, np.array((0.25, 0.70, 0.98, 1.02, 0.76)) * wide, cup, 0.11, droop, 6, 5, 0.05, rng.uniform(0, 1), lift, rng, frill=0.15, loose=0.20)
            parts.append((v, f, rimmed(o, u), None))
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
    else:
        dome(24, 0.27, (0.30, 0.80, 1.05, 0.95, 0.40), 0.86, 0.42, lambda o, u: (-0.30 + 0.34 * o)[:, None], 0.0, 0.10, 1, 2)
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


# Hedges ---------------------------------------------------------------------------------------------------------------------
def _green_clump(form, look="leaf #2f4a26 0.30", leaves=620, leaf=0.052, size=(0.62, 0.62, 0.62)):
    """A ball of small leaves on thin twigs, for hedges and clipped bushes. Shared."""
    key = ("clump", form, look, leaf)
    if key not in _plants:
        p, rng = _Parts(form), np.random.default_rng(form + 40)
        d = rng.normal(0, 1, (leaves, 3))
        d /= np.linalg.norm(d, axis=1, keepdims=True)
        at = d * (rng.uniform(0.62, 1.0, leaves) ** 0.5)[:, None] * np.array(size) / 2
        v, f, t = _leaf_form(1.0, 0.52, 0.30)
        up = d + rng.normal(0, 0.55, (leaves, 3))
        _copied(p, (v, f, t), at, up, rng.uniform(0, math.tau, leaves), leaf * rng.uniform(0.7, 1.25, leaves), look, np.repeat(rng.normal(0, 0.22, (leaves, 1)) + 0.25 * d[:, 2:], 3, 1))
        for k in range(12):
            e = d[k] * np.array(size) * 0.42
            p.tube([(0, 0, -0.1), e * 0.5 + (0, 0, 0.02), e], [0.006, 0.004, 0.002], "wood #4a3a2a", 4)
        _plants[key] = p.done("Leaves")
    return _plants[key]


@_part("hedge", "clipped hedge", "green hedge", "box hedge")
def _hedge(p, wide=3.0, high=1.0, deep=0.7, color="#2f4a26"):
    """A clipped hedge of small leaves, dark inside."""
    look, luck, step = "leaf %s 0.30" % color, p.chance, 0.29
    p.box((0, -deep / 2, high * 0.44), (wide - 0.40, deep - 0.40, high * 0.72), "cloth #0f190b dry", edge=0.05)
    nx, ny, nz = (max(1, round((l - 0.30) / step)) for l in (wide, deep, high))
    for i in range(nx + 1):
        for j in range(ny + 1):
            for k in range(nz + 1):
                if 0 < i < nx and 0 < j < ny and k < nz:
                    continue
                at = [-wide / 2 + 0.2 + (wide - 0.4) * i / nx, -deep + 0.2 + (deep - 0.4) * j / ny, 0.16 + (high - 0.38) * k / nz]
                p.lent(_green_clump(luck.randrange(4), look), [a + luck.uniform(-0.05, 0.05) for a in at], (luck.uniform(0, 360), luck.uniform(0, 360), luck.uniform(0, 360)), luck.uniform(0.62, 0.80))


@_part("flower border", "flower bed", "bed of flowers", "flower patch", "flowers")
def _flower_border(p, wide=2.4, deep=0.9, kinds="wine yellow violet"):
    """A bed of flowers in dark earth with chips of bark. kinds: which flowers follow each other from left to right, out of wine,
    yellow, violet, white, pink and orange."""
    luck, kinds = p.chance, kinds.split()
    ring = [(-wide / 2, -deep), (wide / 2, -deep), (wide / 2, 0), (-wide / 2, 0)]
    _earth(p, ring, luck, 0.02, 500)
    part = wide / len(kinds)
    for i, kind in enumerate(kinds):
        x0 = -wide / 2 + i * part
        q, rng = _bed_spots([(x0 - 0.06, -deep + 0.10), (x0 + part + 0.06, -deep + 0.10), (x0 + part + 0.06, -0.10), (x0 - 0.06, -0.10)], 24, luck)
        for x, y in q:
            if abs(x) < wide / 2 - 0.10:
                h = 0.62 + 0.45 * min(1.0, (y + deep) / (deep * 0.6))
                p.lent(_bed_plant(kind, int(rng.integers(0, 6))), (x, y, 0.03), (rng.normal(0, 4), rng.normal(0, 4), rng.uniform(0, 360)), h * rng.uniform(0.9, 1.1))


@_part("lawn", "grass patch", "turf")
def _lawn(p, wide=3.0, deep=2.0, color="#24401b"):
    """A piece of short grass."""
    luck = p.chance
    ring = [(-wide / 2, -deep), (wide / 2, -deep), (wide / 2, 0), (-wide / 2, 0)]
    _flat_round(p, ring, 0.012, "concrete #131b0d")
    q, rng = _bed_spots(ring, 230, luck)
    for x, y in q:
        p.lent(_tuft(int(rng.integers(0, 4)), "leaf %s 0.25" % color), (min(max(x, -wide / 2 + 0.05), wide / 2 - 0.05), min(max(y, -deep + 0.05), -0.05), 0.008), (0, 0, rng.uniform(0, 360)), rng.uniform(0.85, 1.15))
