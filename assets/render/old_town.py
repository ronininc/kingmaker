# An old town by day: walls of real bricks with soot under their sills, weathered stone, cornices, sash windows, iron fire
# escapes, shutters, painted boards and small shops. old_house() sets them together, old_street() makes a whole street of them.
# Runs after parts.py, in the same space.


# Walls ----------------------------------------------------------------------------------------------------------------------
def _placed(p, at, right, out):
    """Until back() is called, x runs along `right` and the front looks towards `out`, both flat on the ground."""
    p.places.append((np.array([[right[0], -out[0], 0], [right[1], -out[1], 0], [0, 0, 1]], float), np.array(at, float), 1.0))
    return p


def _solid_parts(x0, x1, z, holes):
    """The parts of a row between x0 and x1 where there is wall, not a hole. A hole: (left, right, low, high)."""
    spans = [(x0, x1)]
    for a, b, low, high in holes:
        if low < z < high:
            spans = [q for s, e in spans for q in ((s, min(e, a)), (max(s, b), e)) if q[1] - q[0] > 0.02]
    return spans


def _brick(xa, xb, za, zb, luck, gap, loose=1.0):
    """Many bricks at once, by their left, right, low and high edges: points and faces of what shows of them."""
    n = len(xa)
    xa, xb, za, zb = xa + gap / 2, xb - gap / 2, za + gap / 2, zb - gap / 2
    out = luck.normal(0, 0.0018 * loose, n) - (luck.random(n) < 0.03) * 0.004 * loose
    cut = luck.uniform(0.004, 0.008, n)
    sx, sz = np.array([0, 1, 1, 0]), np.array([0, 0, 1, 1])
    x = np.where(sx, xb[:, None], xa[:, None]) + luck.normal(0, 0.0010 * loose, (n, 4))
    z = np.where(sz, zb[:, None], za[:, None]) + luck.normal(0, 0.0009 * loose, (n, 4))
    lean = out[:, None] + luck.normal(0, 0.0010 * loose, (n, 4))
    inx, inz = np.where(sx, -1, 1) * cut[:, None], np.where(sz, -1, 1) * cut[:, None]
    ring = lean + cut[:, None]
    broken = luck.random((n, 4)) < 0.022 * loose  # a corner that broke off
    size = luck.uniform(2.0, 4.5, (n, 4))
    inx, inz, ring = np.where(broken, inx * size, inx), np.where(broken, inz * size, inz), np.where(broken, ring + 0.007, ring)
    front = np.stack([x + inx, lean, z + inz], 2)
    edge, deep = np.stack([x, ring, z], 2), np.stack([x, np.full((n, 4), 0.03), z], 2)
    v = np.concatenate([front, edge, deep], 1).reshape(-1, 3)
    f = [[0, 1, 2, 3]] + [[4 + i, 4 + (i + 1) % 4, (i + 1) % 4, i] for i in range(4)] + [[8 + i, 8 + (i + 1) % 4, 4 + (i + 1) % 4, 4 + i] for i in range(4)]
    return v, (np.arange(n)[:, None, None] * 12 + np.array(f)[None]).reshape(-1, 4)


def _shades(luck, n, much=1.0):
    """How the colour of each brick differs from the others: some burnt dark, some pale, some redder, some yellower."""
    v = luck.normal(0, 0.13, n) - (luck.random(n) < 0.08) * luck.uniform(0.15, 0.45, n) + (luck.random(n) < 0.07) * luck.uniform(0.1, 0.3, n)
    h = luck.normal(0, 1, n)
    return np.stack([v + h * 0.055, v - h * 0.012, v - h * 0.06], 1) * much


def _brickwork(p, x0, x1, z0, z1, holes=(), look="clay #7c4433", mortar="concrete #6b645a", soot=None, tint=None, deep=0.16, long=0.215, tall=0.075, gap=0.011, seed=1, every=6):
    """A wall of real bricks with its front at y = 0, and bricks in the sides of its holes, `deep` metres inwards. every: how many
    rows until one of short ends. soot, tint: functions (x, z) that say how black and how much lighter a spot is."""
    luck, rows = np.random.default_rng(seed), max(1, round((z1 - z0) / tall))
    step = (z1 - z0) / rows
    ends, plain = [], []
    for r in range(rows):
        low, high = z0 + r * step, z0 + (r + 1) * step
        size = long / 2 if every and r % every == every - 1 else long
        shift = (r % 2) * size / 2
        for a, b in _solid_parts(x0, x1, (low + high) / 2, holes):
            cuts = shift + np.arange(math.floor((a - shift) / size), math.ceil((b - shift) / size) + 1) * size
            cuts = np.concatenate([[a], cuts[(cuts > a + 0.045) & (cuts < b - 0.045)], [b]])
            ends.append(np.stack([cuts[:-1], cuts[1:], np.full(len(cuts) - 1, low), np.full(len(cuts) - 1, high)], 1))
            m = np.linspace(a, b, max(2, int((b - a) / 0.4) + 1))
            plain.append(np.stack([m[:-1], m[1:], np.full(len(m) - 1, low), np.full(len(m) - 1, high)], 1))
    e, m = np.concatenate(ends), np.concatenate(plain)
    v, f = _brick(*e.T, luck, gap)
    shade = np.repeat(_shades(luck, len(e)), 12, 0)
    p.add(v, f, look, tint=shade + (tint(v[:, 0], v[:, 2])[:, None] if tint else 0), soot=soot(v[:, 0], v[:, 2]) if soot else None)
    back = np.stack([m[:, [0, 1, 1, 0]], np.full((len(m), 4), 0.0095), m[:, [2, 2, 3, 3]]], 2).reshape(-1, 3)
    p.add(back, np.arange(len(back)).reshape(-1, 4), mortar, tint=np.repeat(luck.normal(0, 0.07, len(m)), 4), soot=soot(back[:, 0], back[:, 2]) * 0.9 if soot else None)
    for a, b, low, high in holes:  # the sides of the holes
        first, last = max(0, int((low - z0) / step + 0.5)), min(rows, int((high - z0) / step + 0.5))
        if last <= first or deep <= 0:
            continue
        lo = z0 + np.arange(first, last) * step
        for x, right, out in ((a, (0, 1), (1, 0)), (b, (0, -1), (-1, 0))):
            if x <= x0 + 0.03 or x >= x1 - 0.03:
                continue
            u0, u1 = (np.full(len(lo), 0.012), np.full(len(lo), deep)) if right[1] > 0 else (np.full(len(lo), -deep), np.full(len(lo), -0.012))
            v, f = _brick(u0, u1, lo, lo + step, luck, gap)
            _placed(p, (x, 0, 0), right, out).add(v, f, look, tint=np.repeat(_shades(luck, len(lo)), 12, 0) - 0.05, soot=np.full(len(v), 0.18))
            p.add([(u0[0], 0.0095, lo[0]), (u1[0], 0.0095, lo[0]), (u1[0], 0.0095, lo[-1] + step), (u0[0], 0.0095, lo[-1] + step)], [[0, 1, 2, 3]], mortar).back()
    return p


def _plastered(p, x0, x1, z0, z1, holes=(), look="plaster #d9d6c8", soot=None, tint=None, deep=0.16, seed=1, cell=0.16):
    """A wall of old plaster, a little uneven, with its front at y = 0."""
    def cut(a, b, more):  # lines close enough together, one of them along every edge of a hole
        q = sorted({a, b, *[min(max(v, a), b) for v in more]})
        return np.unique(np.round(np.concatenate([np.linspace(s, e, max(2, int((e - s) / cell) + 2)) for s, e in zip(q, q[1:])]), 4))
    x, z = cut(x0, x1, [v for h in holes for v in h[:2]]), cut(z0, z1, [v for h in holes for v in h[2:]])
    gx, gz = np.meshgrid(x, z)
    spot = np.stack([gx.ravel(), gz.ravel()], 1)
    v = np.stack([spot[:, 0], _wild(spot, 0.7, 3, seed) * 0.006 + _wild(spot, 5.0, 2, seed + 1) * 0.0012, spot[:, 1]], 1)
    i, j = np.meshgrid(np.arange(len(x) - 1), np.arange(len(z) - 1))
    mx, mz = (x[i] + x[i + 1]) / 2, (z[j] + z[j + 1]) / 2
    keep = ~np.any([(mx > a) & (mx < b) & (mz > lo) & (mz < hi) for a, b, lo, hi in holes], 0) if len(holes) else np.ones(mx.shape, bool)
    a = (j * len(x) + i)[keep]
    p.add(v, np.stack([a, a + 1, a + len(x) + 1, a + len(x)], 1), look, True, tint=tint(spot[:, 0], spot[:, 1]) if tint else None, soot=soot(spot[:, 0], spot[:, 1]) if soot else None)
    for a, b, lo, hi in holes:
        for x_, s in ((a, 1), (b, -1)):
            q = [(x_, 0.004, lo), (x_, deep, lo), (x_, deep, hi), (x_, 0.004, hi)]
            p.add(q, [[0, 1, 2, 3][::s]], look, soot=np.full(4, 0.12))
    return p


def _block(p, at, size, look, rough=0.005, soft=0.012, cell=0.04, turn=None, seed=None, soot=None, tint=None):
    """A block of old stone: its edges are worn round and nothing about it is quite straight."""
    half, seed = np.array(size, float) / 2, p.chance.randrange(999) if seed is None else seed
    soft = min(soft, half.min() * 0.9)
    v, f, n = [], [], 0
    for a in range(3):
        b, c = (a + 1) % 3, (a + 2) % 3
        nb, nc = (int(np.clip(math.ceil(half[k] * 2 / cell), 2, 90)) for k in (b, c))
        lines = [np.unique(np.concatenate([[-half[k], -half[k] + soft * 0.4, half[k] - soft * 0.4, half[k]], np.linspace(-half[k] + soft, half[k] - soft, m + 1)])) for k, m in ((b, nb), (c, nc))]
        s, t = np.meshgrid(*lines, indexing="ij")
        nb, nc = len(lines[0]) - 1, len(lines[1]) - 1
        i, j = (q.ravel() for q in np.meshgrid(np.arange(nb), np.arange(nc), indexing="ij"))
        quad = np.stack([i * (nc + 1) + j, (i + 1) * (nc + 1) + j, (i + 1) * (nc + 1) + j + 1, i * (nc + 1) + j + 1], 1)
        for side in (-1, 1):
            q = np.empty((s.size, 3))
            q[:, a], q[:, b], q[:, c] = side * half[a], s.ravel(), t.ravel()
            v.append(q)
            f.append((quad if side > 0 else quad[:, ::-1]) + n)
            n += len(q)
    v, f = np.concatenate(v), np.concatenate(f)
    core = np.clip(v, -(half - soft), half - soft)
    way = v - core
    long = np.linalg.norm(way, axis=1, keepdims=True)
    way = way / np.maximum(long, 1e-9)
    corner = (np.abs(way).max(1) < 0.98)[:, None]
    far = v + np.array(at, float)
    v = core + way * soft + way * (_wild(far, 9.0, 3, seed)[:, None] * rough + np.minimum(0, _wild(far, 22.0, 2, seed + 1)[:, None]) * rough * (0.6 + 1.6 * corner))
    if turn is not None:
        v = v @ np.array(Euler([math.radians(t) for t in turn]).to_matrix()).T
    v = v + np.array(at, float)
    grime = soot(v[:, 0], v[:, 2]) if callable(soot) else None if soot is None else np.full(len(v), float(soot))
    return p.add(v, f, look, True, tint=tint(v) if callable(tint) else tint, soot=grime)


def _band(seed, luck, high=1.05):
    """The lower part of a wall was painted once, and the paint comes off: how much lighter or darker each point is."""
    r, g, b = luck.choice([(-0.62, -0.38, -0.44), (-0.30, -0.62, -0.62), (-0.60, -0.52, -0.30), (-0.72, -0.70, -0.66), (0.05, -0.18, -0.50)])

    def tint(v):
        n = _wild(v, 5.5, 3, seed + 21)
        on = np.clip((high + 0.004 * np.sin(v[:, 0] * 40) - v[:, 2]) / 0.02, 0, 1) * np.clip((0.34 - n) / 0.05, 0, 1)
        return on[:, None] * np.array([r, g, b]) + (0.10 * _wild(v, 1.7, 2, seed + 22))[:, None]
    return tint


def _run(p, line, x0, x1, look, at=(0, 0, 0), step=0.3, rough=0.0, soot=None, seed=1):
    """A moulding along x with the same outline all the way: [(y, z), ...] from its foot at the wall, out, and back to the wall."""
    n, m = max(1, int((x1 - x0) / step)), len(line)
    x = np.linspace(x0, x1, n + 1)
    q = np.array(line, float)
    v = np.stack([np.repeat(x, m), np.tile(q[:, 0], n + 1), np.tile(q[:, 1], n + 1)], 1)
    if rough:
        v[:, 1:] += np.stack([_wild(v, 1.7, 3, seed), _wild(v, 1.7, 3, seed + 5)], 1) * rough
    i, j = (k.ravel() for k in np.meshgrid(np.arange(n), np.arange(m - 1), indexing="ij"))
    f = np.stack([i * m + j, (i + 1) * m + j, (i + 1) * m + j + 1, i * m + j + 1], 1)
    v = v + np.array(at, float)
    p.add(v, f, look, soot=None if soot is None else soot(v[:, 0], v[:, 2]) if callable(soot) else np.full(len(v), float(soot)))
    p.sides([list(range(m))[::-1], [n * m + k for k in range(m)]], look, False, p.n - len(v))
    return p


def _grime(holes, x0, x1, z0, z1, much=1.0, seed=1, ground=True):
    """Where a wall is black: under its sills, where water runs down at their ends, over its windows, at its foot and in patches."""
    def soot(x, z):
        spot = np.stack([x, z], 1)
        out = np.clip(_wild(spot, 0.33, 3, seed) * 0.55 + _wild(spot, 1.4, 3, seed + 1) * 0.25 - 0.10, 0, 0.6)
        run = 0.55 + 0.45 * np.clip(_wild(np.stack([x * 9.0, z * 0.45], 1), 1.0, 2, seed + 2), -1, 1)
        for a, b, low, high in holes:
            under = low - 0.10 - z
            side = np.maximum(np.exp(-((x - a + 0.10) / 0.10) ** 2), np.exp(-((x - b - 0.10) / 0.10) ** 2))
            across = np.maximum(side, 0.55 * ((x > a - 0.12) & (x < b + 0.12)))
            out = out + np.where(under > -0.02, across * np.exp(-np.maximum(under, 0) / 0.75) * run * 0.75, 0)
            dx, dz = np.maximum(np.maximum(a - 0.15 - x, x - b - 0.15), 0), np.maximum(np.maximum(high - z, z - high - 0.28), 0)
            out = out + np.exp(-np.hypot(dx, dz) / 0.13) * 0.34
        out = out + np.clip(1 - (z1 - z) / 0.7, 0, 1) * 0.28 * run
        if ground:
            out = out + np.clip(1 - (z - z0) / 1.1, 0, 1) * 0.35 * run
        return np.clip(out * much, 0, 0.95)
    return soot


# What is set into walls -----------------------------------------------------------------------------------------------------
@_part("sash window", "old window")
def _sash(p, wide=1.0, high=1.95, down=4, across=2, color="#8f918c", stone="stone #94866c", top="lintel", deep=0.15, inside=None, unit=None, dirt=0.5, shine=0.05, drapes=0.8, up=None):
    """A window with two sashes that slide past each other. down, across: how many panes; top: 'lintel', 'hood', 'cap' or 'none';
    unit: an air conditioner in it. shine: how much its panes mirror the street, 0.05 to 0.8. drapes: how often a curtain
    or a blind hangs in it. up: how far it is open, 0 to 0.4; without it some are open and some are not. Its hole goes from z = 0
    to `high`; the sill and the stone over it are part of it."""
    c, luck = "paint " + color, p.chance
    unit = luck.random() < 0.15 if unit is None else unit
    chance = high * luck.choice([0, 0, 0, 0.08, 0.22]) if not unit else 0.44
    up = chance if up is None or unit else high * up
    y = deep
    p.frame((0, y + 0.02, high / 2), (wide, high), 0.045, 0.11, c)
    p.box((0, y - 0.035, high - 0.03), (wide, 0.02, 0.06), c, edge=0.004)
    half = high / 2
    rows = max(1, round(down / 2))
    for low, tall, back in ((half - 0.02, half - 0.025, 0.012), (0.03 + up, half - 0.01, 0.052)):  # the upper one is in front
        w, z = wide - 0.085, low + tall / 2
        p.frame((0, y + back, z), (w, tall), 0.048, 0.034, c)
        n = rows if back < 0.03 else down - rows
        gw, gh = w - 0.09, tall - 0.09
        for i in range(1, across):
            p.box((-gw / 2 + gw * i / across, y + back, z), (0.020, 0.030, gh), c, edge=0.004)
        for k in range(1, n):
            p.box((0, y + back, z - gh / 2 + gh * k / n), (gw, 0.028, 0.020), c, edge=0.004)
        for i in range(across):
            for k in range(n):  # every pane sits a little askew, so each mirrors another piece of the street
                p.box((-gw / 2 + gw * (i + 0.5) / across, y + back + 0.004, z - gh / 2 + gh * (k + 0.5) / n), (gw / across - 0.012, 0.004, gh / n - 0.012), "glass #b9c7c2 0.80 %g" % shine, (luck.gauss(0, 0.45), 0, luck.gauss(0, 0.45)), 0.0008)
    if inside is None or inside:  # a dim room, with what people hang in front of their windows
        r, tone = y + 1.6, luck.choice(["paint #6a5c49", "paint #57584f", "paint #6e4f43", "paint #4f5a5e"])
        for q, s in (((0, r, high * 0.5), (wide * 1.9, 0.04, high * 1.25)), ((0, y + 0.85, -0.10), (wide * 1.9, 1.5, 0.04)), ((0, y + 0.85, high * 1.10), (wide * 1.9, 1.5, 0.04)), ((-wide * 0.95, y + 0.85, high * 0.5), (0.04, 1.5, high * 1.25)), ((wide * 0.95, y + 0.85, high * 0.5), (0.04, 1.5, high * 1.25))):
            p.box(q, s, tone, None, 0.001)
        p.box((wide * luck.uniform(-0.5, 0.5), r - 0.25, high * 0.25), (0.7, 0.45, high * 0.7), "wood #4a3423").box((luck.uniform(-0.3, 0.3), r - 0.03, high * 0.62), (0.45, 0.02, 0.6), "paper #a99c7e", (0, luck.uniform(-3, 3), 0))
        kind = luck.randrange(4) if luck.random() < drapes else 4
        if kind in (0, 1):  # net or cloth curtains, drawn more or less
            tint = luck.choice(["cloth #b9b2a0", "cloth #8a6d5a", "cloth #a59a86", "cloth #6f5560", "cloth #c5bfae"])
            for s in (-1, 1):
                w = wide * luck.choice([0.16, 0.26, 0.40])
                p.sheet(lambda u, v: (s * (wide / 2 - 0.05 - u * w), y + 0.14 + 0.025 * np.sin(u * w * 60) * (1.0 - 0.6 * v), 0.03 + v * (high - 0.09)), int(w * 90) + 8, 5, tint)
        if kind in (1, 2, 3):  # a roller blind
            low = high * luck.choice([0.25, 0.42, 0.58, 0.75])
            p.sheet(lambda u, v: ((u - 0.5) * (wide - 0.13), y + 0.105 + 0.004 * np.sin(u * 5), low + v * (high - low - 0.05)), 6, 1, "paper " + luck.choice(["#c9bd9c", "#b8b5a6", "#a89a78", "#8f9a8c"]))
            p.box((0, y + 0.105, low), (wide - 0.13, 0.014, 0.03), "wood #6b5236", edge=0.004).rod((0, y + 0.10, low), (0.01, y + 0.10, low - 0.16), 0.002, "cloth #b9b2a0", 4)
        for _ in range(luck.randrange(3)):
            x = luck.uniform(-0.36, 0.36) * wide
            p.round([(0.03, 0), (0.045, 0.02), (0.048, 0.08), (0.02, 0.13), (0.022, 0.18)], (x, y + 0.13, 0.035), luck.choice(["plastic #5b6e52", "plastic #7b4535", "steel", "plastic #b5ad97"]), None, 12)
    if unit:
        _here_unit(p, wide, y, luck)
    w = wide + (0.30 if top != "cap" else 0.34)
    _block(p, (0, 0.03, -0.075), (w - 0.06, 0.34, 0.13), stone, 0.004, 0.012, turn=(2.5, 0, 0), soot=dirt * 0.5)  # the sill
    if top == "lintel":
        _block(p, (0, 0.045, high + 0.115), (w + 0.22, 0.17, 0.23), stone, 0.0045, 0.010, soot=dirt * 0.35)
    elif top == "hood":  # a heavy one that throws the rain off, and is black from it
        _block(p, (0, 0.03, high + 0.09), (w - 0.02, 0.20, 0.17), stone, 0.007, 0.016, soot=dirt * 0.8)
        _block(p, (0, -0.06, high + 0.235), (w + 0.16, 0.30, 0.10), stone, 0.012, 0.022, soot=dirt * 0.35)
        for s in (-1, 1):
            _block(p, (s * (w / 2 - 0.05), -0.045, high + 0.10), (0.12, 0.17, 0.17), stone, 0.007, 0.020, soot=dirt * 0.7)
    elif top == "cap":  # a thin moulding all around, with a small roof
        for s in (-1, 1):
            p.box((s * (wide / 2 + 0.045), -0.010, high / 2), (0.09, 0.034, high + 0.04), stone, edge=0.006).box((s * (wide / 2 + 0.080), -0.022, high / 2), (0.022, 0.03, high + 0.04), stone, edge=0.007)
        p.box((0, -0.010, high + 0.055), (wide + 0.18, 0.034, 0.11), stone, edge=0.006)
        _run(p, [(0.0, 0.09), (-0.03, 0.09), (-0.045, 0.105), (-0.05, 0.125), (-0.10, 0.145), (-0.115, 0.155), (-0.115, 0.172), (0.0, 0.19)], -w / 2 - 0.02, w / 2 + 0.02, stone, (0, 0, high), rough=0.002, soot=dirt * 0.8)
        _run(p, [(0.0, -0.18), (-0.02, -0.18), (-0.04, -0.15), (-0.045, -0.13), (0.0, -0.13)], -w / 2, w / 2, stone, rough=0.002, soot=dirt * 0.7)


def _here_unit(p, wide, y, luck):
    """An air conditioner that sticks out under a sash that was pulled up."""
    c, w, h = "paint " + luck.choice(["#c9c6b8", "#b5b3a6", "#d2cfc4"]), min(0.62, wide - 0.16), 0.42
    p.box((0, y - 0.20, 0.04 + h / 2), (w, 0.62, h), c, edge=0.012)
    for i in range(9):  # slits on the back and on the side
        p.box((0, y - 0.513, 0.10 + i * 0.037), (w - 0.10, 0.006, 0.016), "black", None, 0.001)
        for s in (-1, 1):
            p.box((s * (w / 2 + 0.001), y - 0.36, 0.12 + i * 0.03), (0.004, 0.20, 0.012), "black", None, 0.001)
    p.box((0, y - 0.20, 0.03), (w + 0.03, 0.64, 0.014), "zinc")
    for s in (-1, 1):
        p.box((s * (wide / 2 + w / 2) / 2, y + 0.03, 0.04 + h / 2), (max(0.02, (wide - w) / 2 - 0.03), 0.012, h), "plastic #b9b3a0").rod((s * w * 0.36, y - 0.46, 0.02), (s * w * 0.36, 0.0, -0.32), 0.010, "zinc", 6)
    p.tube([(w * 0.2, y - 0.5, 0.03), (w * 0.2, y - 0.5, -0.06), (w * 0.2 + 0.02, -0.01, -0.10), (w * 0.2 + 0.02, -0.01, -0.9)], 0.007, "rubber", 6)


@_part("cornice", "old cornice", "eaves")
def _cornice(p, wide=8.0, kind="brackets", color="stone #bfae88", soot=0.35, high=0.62):
    """What crowns an old front, with its lower edge at z = 0. kind: 'brackets', small and close together, or 'dentils', only blocks."""
    s = high / 0.62
    w, line = wide / 2, []
    if kind == "brackets":
        _run(p, [(0, 0), (-0.03, 0), (-0.045, 0.02), (-0.045, 0.05), (-0.03, 0.07), (-0.03, 0.16), (-0.045, 0.17), (-0.045, 0.40), (0.0, 0.40)], -w, w, color, soot=soot, rough=0.002)
        n = int(wide / 0.088)
        for i in range(n):
            p.box((-w + wide * (i + 0.5) / n, -0.058, 0.105 * s), (0.048, 0.05, 0.062 * s), color, edge=0.004)
        _run(p, [(0, 0.17 * s), (-0.08, 0.17 * s), (-0.095, 0.185 * s), (-0.09, 0.205 * s), (-0.045, 0.215 * s)], -w - 0.02, w + 0.02, color, soot=soot, rough=0.002)
        n = int(wide / 0.142)
        side = [(-0.045, 0.22), (-0.075, 0.225), (-0.085, 0.27), (-0.12, 0.31), (-0.20, 0.335), (-0.235, 0.36), (-0.235, 0.405), (-0.045, 0.405)]
        for i in range(n):
            x = -w + wide * (i + 0.5) / n
            v = np.array([(x + e * 0.033, a, b * s) for e in (-1, 1) for a, b in side])
            m = len(side)
            p.add(v, [list(range(m)), list(range(m, 2 * m))[::-1], *[[(k + 1) % m, k, k + m, (k + 1) % m + m] for k in range(m)]], color, soot=np.full(len(v), soot * 1.2))
        line = [(-0.045, 0.40), (-0.27, 0.405), (-0.28, 0.43), (-0.28, 0.46), (-0.31, 0.475), (-0.33, 0.51), (-0.36, 0.545), (-0.365, 0.59), (-0.35, 0.60), (0.05, 0.64)]
    else:
        _run(p, [(0, 0), (-0.03, 0), (-0.05, 0.02), (-0.05, 0.05), (-0.025, 0.06), (-0.025, 0.36), (0, 0.36)], -w, w, color, soot=soot, rough=0.002)
        n = int(wide / 0.185)
        for i in range(n):
            p.box((-w + wide * (i + 0.5) / n, -0.075, 0.30 * s), (0.095, 0.11, 0.105 * s), color, edge=0.006)
        line = [(-0.025, 0.355), (-0.15, 0.36), (-0.16, 0.38), (-0.20, 0.40), (-0.22, 0.44), (-0.255, 0.47), (-0.26, 0.53), (-0.245, 0.54), (0.05, 0.58)]
    _run(p, [(a, b * s) for a, b in line], -w - 0.03, w + 0.03, color, soot=soot, rough=0.003)
    p.box((0, 0.02, (line[-1][1] + 0.012) * s), (wide + 0.1, 0.16, 0.012), "zinc")


# Iron in front of the walls -------------------------------------------------------------------------------------------------
def _rail(p, a, b, look, high=0.95, every=0.115, curl=0.0):
    """A railing of thin bars between two places on a platform, with a flat rail on top. curl: the rail bends down at its far end."""
    a, b = np.array(a, float), np.array(b, float)
    long = np.linalg.norm(b - a)
    way, up = (b - a) / max(long, 1e-6), np.array([0, 0, high])
    turn = (0, 0, math.degrees(math.atan2(way[1], way[0])))
    p.box((a + b) / 2 + up, (long, 0.034, 0.010), look, turn, 0.003).box((a + b) / 2 + up * 0.10, (long, 0.026, 0.008), look, turn, 0.003)
    for i in range(1, max(2, int(long / every))):
        q = a + way * long * i / max(2, int(long / every))
        p.rod(q + up * 0.10, q + up, 0.0078, look, 5)
    for q in (a, b):
        p.rod(q - up * 0.1, q + up * 1.01, 0.011, look, 6)
    if curl:
        p.bent([b + up, b + up + way * curl, b + up * 0.55 + way * curl, b + up * 0.55], 0.013, look, 6, curl * 0.9)
    return p


def _platform(p, x0, x1, y0, y1, z, look, high=0.15, rails=(True, True, True), slats=True, bars=None):
    """A floor of flat bars in a deep steel frame. y1 is at the wall. rails: at its left end, along the front, at its right end."""
    w, d, cx, cy = x1 - x0, y1 - y0, (x0 + x1) / 2, (y0 + y1) / 2
    for y in (y0, y1 - 0.012):
        p.box((cx, y, z - high / 2), (w, 0.012, high), look, edge=0.003).box((cx, y + 0.02, z - high + 0.006), (w, 0.045, 0.010), look, edge=0.003)
    for x in (x0, x1):
        p.box((x, cy, z - high / 2), (0.012, d, high), look, edge=0.003)
    if slats:
        for i in range(int(d / 0.056)):
            p.box((cx, y0 + 0.03 + i * 0.056, z - 0.012), (w - 0.02, 0.034, 0.009), look, edge=0.002)
        for i in range(max(2, int(w / 0.7)) + 1):
            p.box((x0 + 0.02 + (w - 0.04) * i / max(2, int(w / 0.7)), cy, z - 0.045), (0.010, d - 0.02, 0.055), look, edge=0.002)
    if rails[1]:
        _rail(p, (x0, y0, z), (x1, y0, z), bars or look)
    if rails[0]:
        _rail(p, (x0, y1, z), (x0, y0, z), bars or look)
    if rails[2]:
        _rail(p, (x1, y0, z), (x1, y1, z), bars or look)
    return p


def _flight(p, x0, z0, x1, z1, y0, y1, look, treads=None, rail=True, deep=0.17):
    """Open stairs from (x0, z0) down to (x1, z1) between y0 and y1."""
    n = treads or max(4, round(abs(z0 - z1) / 0.215))
    long, lean = math.hypot(x1 - x0, z1 - z0), math.degrees(math.atan2(z0 - z1, x1 - x0))
    for y in (y0, y1):
        p.box(((x0 + x1) / 2, y, (z0 + z1) / 2 - deep * 0.3), (long + 0.10, 0.012, deep), look, (0, lean, 0), 0.003)
        p.box(((x0 + x1) / 2, y + (0.02 if y == y0 else -0.02), (z0 + z1) / 2 - deep * 0.3 - deep / 2 / math.cos(math.radians(lean)) * 0.96), (long + 0.10, 0.045, 0.010), look, (0, lean, 0), 0.003)
    for i in range(n):
        t = (i + 0.5) / n
        x, z = x0 + (x1 - x0) * t, z0 + (z1 - z0) * (i + 1) / (n + 1)
        p.box((x, (y0 + y1) / 2, z), (0.20, y1 - y0 - 0.02, 0.012), look, edge=0.003).box((x + 0.10 * np.sign(x1 - x0), (y0 + y1) / 2, z - 0.016), (0.010, y1 - y0 - 0.02, 0.040), look, edge=0.003)
    if rail:
        for y in (y0, y1):
            a, b, up = np.array([x0, y, z0]), np.array([x1, y, z1]), np.array([0, 0, 0.86])
            p.bent([a + (0, 0, 0.9), a + up + (0.10 * np.sign(x1 - x0), 0, 0), b + up - (0.10 * np.sign(x1 - x0), 0, 0), b + (0, 0, 0.72), b + (0, 0, 0.5)], 0.013, look, 6, 0.12)
            for t in np.linspace(0.12, 0.95, 5):
                p.rod(a + (b - a) * t, a + (b - a) * t + up * 0.985, 0.0075, look, 5)
    return p


@_part("iron stairs", "iron fire escape", "old fire escape")
def _iron(p, wide=5.0, floors=3, storey=3.2, deep=1.1, color="#1f1e1f", lean="same", gap=None, walk=True, long=None, ladder=None, plants=0, stairs=True, posts=False, rail=None):
    """A fire escape: platforms in deep steel frames, thin bars and open stairs, for a wall. z = 0 is its lowest floor.
    lean: 'same' when all flights go down to the right, or 'zigzag'. gap: (from, to) along the wall, where the stairs go through.
    walk: the platforms go on behind the stairs. long: another length for the lowest floor, (from, to). plants: how many.
    stairs: False for balconies alone. posts: iron posts from floor to floor. ladder: where one hangs from the lowest floor.
    rail: another colour for its railings."""
    look, w, bars = "iron " + color, wide / 2, "iron " + (rail or color)
    a, b = gap or (-w + 1.1, -w + 1.1 + storey * 0.77)
    inner = -deep + min(0.85, deep * 0.62 if walk else deep * 0.5)
    for f in range(floors):
        z, turned = f * storey, lean != "same" and f % 2
        x0, x1 = (long if long and f == 0 else (-w, w))
        if f == 0 or not stairs:
            _platform(p, x0, x1, -deep, 0, z, look, bars=bars)
        else:
            s0, s1 = (-b, -a) if turned else (a, b)
            _platform(p, -w, s0, -deep, 0, z, look, rails=(True, True, False), bars=bars)
            _platform(p, s1, w, -deep, 0, z, look, rails=(False, True, True), bars=bars)
            if walk:
                _platform(p, s0, s1, inner, 0, z, look, rails=(False, True, False), bars=bars)
            _flight(p, *((s1, z, s0, z - storey) if turned else (s0, z, s1, z - storey)), -deep, inner - 0.02, look)
        for i in range(max(2, round((x1 - x0) / 1.7)) + 1):  # struts down to the wall
            x = x0 + 0.05 + (x1 - x0 - 0.10) * i / max(2, round((x1 - x0) / 1.7))
            if f == 0 or walk or not stairs or not a < x < b:
                p.box((x, -deep * 0.46, z - 0.52), (0.034, math.hypot(deep * 0.92, 0.78), 0.012), look, (math.degrees(math.atan2(-0.78, deep * 0.92)), 0, 0), 0.003).box((x, -0.008, z - 0.86), (0.10, 0.016, 0.22), look, edge=0.003)
    if posts:
        for x in (-w + 0.05, w - 0.05):
            p.rod((x, -deep + 0.02, -storey * 0.9), (x, -deep + 0.02, (floors - 1) * storey + 0.95), 0.024, look, 8)
    if ladder is not None:
        for s in (-1, 1):
            p.box((ladder + s * 0.23, -deep - 0.03, -0.35), (0.012, 0.045, 2.5), look, edge=0.003)
        for i in range(8):
            p.rod((ladder - 0.23, -deep - 0.03, 0.75 - i * 0.30), (ladder + 0.23, -deep - 0.03, 0.75 - i * 0.30), 0.009, look, 6)
    for i in range(plants):
        f = p.chance.randrange(floors)
        _trailing(p, (p.chance.uniform(-w, w), -deep - 0.01, f * storey + 0.90), p.chance.uniform(0.5, 1.1), p.chance.uniform(0.25, 0.6), p.chance)


@_part("trailing plant", "hanging plant", "plant on a rail", "ivy")
def _trail(p, wide=0.8, down=0.45):
    """A plant that hangs over a rail: z = 0 is the rail, and it falls `down` metres on both of its sides."""
    _trailing(p, (0, 0, -0.05), wide, down, p.chance)


def _trailing(p, at, wide, down, luck, tones=("#7d7a1c", "#96901f", "#5f661d", "#aaa032")):
    """A plant that hangs over a rail."""
    x, y, z = at
    for _ in range(int(wide * 560)):
        u = luck.gauss(0, 0.27)
        fall = abs(luck.gauss(0, 0.45)) * down * max(0.1, 1 - (u * 1.6) ** 2)
        c = np.array([x + u * wide, y + luck.gauss(0, 0.05), z + 0.06 + luck.uniform(-0.02, 0.06) - fall])
        r, a, t = luck.uniform(0.022, 0.044), luck.uniform(0, 6.283), luck.uniform(-0.9, 0.9)
        way, side = np.array([math.cos(a) * math.cos(t), math.sin(a) * math.cos(t), math.sin(t) - 0.5]), np.array([-math.sin(a), math.cos(a), 0.3 * math.sin(a * 3)])
        p.add([c - way * r, c + side * r * 0.55, c + way * r, c - side * r * 0.55], [[0, 1, 2, 3]], "paint " + luck.choice(tones), True)
    for i in range(int(wide * 14)):
        q = np.array([x + luck.gauss(0, 0.27) * wide, y, z + 0.05])
        p.tube([q, q + (luck.gauss(0, 0.04), luck.gauss(0, 0.03), -down * 0.35), q + (luck.gauss(0, 0.07), luck.gauss(0, 0.04), -down * luck.uniform(0.6, 1.1))], 0.0022, "paint #4d4a18", 4)
    return p


# At the foot of the walls ---------------------------------------------------------------------------------------------------
def _spray(p, points, wide, look, on, fine=0.014, soft=8):
    """A line from a spray can on whatever `on(x, z)` says is there."""
    q = _bend_through(points, soft)
    far = np.concatenate([[0], np.cumsum(np.hypot(*np.diff(q, axis=0).T))])
    t = np.linspace(0, far[-1], max(3, int(far[-1] / fine)))
    q = np.stack([np.interp(t, far, q[:, k]) for k in (0, 1)], 1)
    a, b, _, _ = _inked(q, wide, wide)
    m = max(1, int(wide / fine))
    v = np.stack([a + (b - a) * k / m for k in range(m + 1)], 1).reshape(-1, 2)
    i = np.arange(len(a) - 1)
    f = np.concatenate([np.stack([i * (m + 1) + k, i * (m + 1) + k + 1, (i + 1) * (m + 1) + k + 1, (i + 1) * (m + 1) + k], 1) for k in range(m)])
    d = on(v[:, 0], v[:, 1])
    c = v[f]
    turned = (c[:, 2, 0] - c[:, 0, 0]) * (c[:, 3, 1] - c[:, 1, 1]) - (c[:, 2, 1] - c[:, 0, 1]) * (c[:, 3, 0] - c[:, 1, 0]) < 0
    f = np.where(turned[:, None], f[:, ::-1], f)
    f = f[~np.isnan(d)[f].any(1)]
    if len(f):
        p.add(np.stack([v[:, 0], np.nan_to_num(d) - 0.0014, v[:, 1]], 1), f, look)
    return p


def _painted_face(p, x, z, high, on, one="paint #8d9450", two="paint #cfd0c4", broad=1.0):
    """A face somebody sprayed on a shutter: a hood, a long chin, two eyes and a grin."""
    s = high
    at = lambda *q: [(x + a * s, z + b * s) for a, b in q]
    for k, (w, look) in enumerate(((0.075 * broad, one), (0.020 * broad, two))):
        _spray(p, at((-0.30, -0.42), (-0.36, 0.05), (-0.24, 0.42), (0.02, 0.55), (0.27, 0.40), (0.36, 0.05), (0.28, -0.30), (0.08, -0.55), (-0.14, -0.50), (-0.27, -0.25)), w * s, look, on)
        _spray(p, at((-0.18, -0.20), (-0.22, 0.08), (-0.12, 0.28), (0.05, 0.32), (0.18, 0.20), (0.20, -0.08)), w * s * 0.8, look, on)
    for e in (-1, 1):
        _spray(p, at((e * 0.09 - 0.05, 0.10), (e * 0.09, 0.14), (e * 0.09 + 0.05, 0.09), (e * 0.09, 0.05), (e * 0.09 - 0.05, 0.10)), 0.030 * s, two, on)
    _spray(p, at((0.0, 0.05), (0.02, -0.05), (-0.03, -0.09)), 0.022 * s, two, on)
    _spray(p, at((-0.12, -0.20), (0.0, -0.27), (0.13, -0.19)), 0.030 * s, two, on)
    return p


@_part("old shutter", "slatted shutter", "shutter with tags", "rolled down shutter")
def _old_shutter(p, wide=2.6, high=2.9, color="#3c3d3f", top=None, tags=2, face=False, slat=0.075, box=False, grime=0.0):
    """A shutter of bent slats that was beaten in and painted over. top: another colour for its upper part. tags: how many names
    were sprayed on it, or what they say: [(words, x, z, high, colour), ...]. face: with a painted face, True or its colour. grime: how black the grooves
    between the slats are by day, 0 to 1."""
    luck, seed = p.chance, p.chance.randrange(999)
    dents = [(luck.uniform(-0.45, 0.45) * wide, luck.uniform(0.1, 0.6) * high, luck.uniform(0.15, 0.5), luck.uniform(0.008, 0.03)) for _ in range(int(wide * 1.5) + 1)]

    def on(x, z):
        x, z = np.asarray(x, float), np.asarray(z, float)
        t = np.mod(z, slat) / slat
        y = -0.27 * slat * np.sin(np.clip(t * 1.14, 0, 1) * np.pi) ** 0.62  # round slats that hang in each other
        y = y + sum(d * np.exp(-((x - a) ** 2 + ((z - b) * 0.8) ** 2) / r ** 2) for a, b, r, d in dents) + 0.004 * np.sin(np.floor(z / slat) * 2.3 + seed)
        return np.where((np.abs(x) > wide / 2 - 0.02) | (z > high - 0.02) | (z < 0.05), np.nan, y)
    n, rows = max(6, int(wide / 0.10)), int(high / slat)
    u, k = np.linspace(-wide / 2 + 0.021, wide / 2 - 0.021, n + 1), np.array([0, 0.03, 0.10, 0.22, 0.40, 0.58, 0.72, 0.82, 0.877, 0.94, 1.0])
    z = np.concatenate([(r + k[:-1]) * slat for r in range(rows)] + [[rows * slat]])
    z = z[(z > 0.055) & (z < high - 0.025)]
    gx, gz = np.meshgrid(u, z)
    gx, gz = gx.ravel(), gz.ravel()
    spot, tint = np.stack([gx + seed, gz], 1), None
    if top:
        a, b = np.array(rgb(top)[:3]), np.array(rgb(color)[:3])
        t = np.clip((gz / high - 0.45 + 0.10 * _wild(spot * (1, 0.6), 1.3, 3, seed)) / 0.22, 0, 1)[:, None]
        tint = (a * t + b * (1 - t)) / b - 1
    groove = np.interp(np.mod(gz, slat) / slat, [0, 0.15, 0.42, 0.56, 0.76, 0.88, 1], [1, 0.85, 0.40, 0, 0, 0.55, 1])  # dirt lies where one slat hangs in the next
    dirt = np.clip(0.18 + 0.35 * _wild(spot * (2.2, 0.35), 1.2, 3, seed) + 0.40 * np.clip(1 - gz / 0.5, 0, 1) + 0.25 * np.clip((gz - high + 0.4) / 0.4, 0, 1) + grime * (groove * 0.75 + 0.30 * np.clip((gz - high + 1.7) / 1.7, 0, 1)), 0, 0.8 + 0.12 * grime)
    i = (np.arange(len(z) - 1)[:, None] * (n + 1) + np.arange(n)).ravel()
    p.add(np.stack([gx, on(gx, np.clip(gz, 0.051, high - 0.021)), gz], 1), np.stack([i, i + 1, i + n + 2, i + n + 1], 1), "paint " + color, True, tint=tint, soot=dirt)
    p.box((0, -0.012, 0.045), (wide - 0.05, 0.045, 0.085), "zinc", edge=0.008).box((0, -0.04, 0.05), (wide * 0.12, 0.03, 0.03), "dark")
    for s in (-1, 1):
        p.box((s * (wide / 2 - 0.012), -0.03, high / 2), (0.045, 0.012, high), "zinc", edge=0.003).box((s * (wide / 2 + 0.008), 0.0, high / 2), (0.012, 0.07, high), "zinc", edge=0.003)
    if box:
        p.box((0, -0.10, high + 0.17), (wide + 0.06, 0.34, 0.36), "paint " + (box if isinstance(box, str) else "#b7a894"), edge=0.010)
    said = tags if isinstance(tags, (list, tuple)) else [(luck.choice(_TAGS), luck.uniform(-0.22, 0.22) * wide, luck.uniform(0.3, 0.7) * high, luck.uniform(0.28, 0.55), luck.choice(["#cfd0cc", "#cfd0cc", "#23242a", "#7f9a3c", "#8a5a9a", "#4c7f96"])) for _ in range(tags)]
    for words, x, zz, h, tone in said:
        _tag(p, (x, 0, zz), h, "paint " + tone, words, on, luck, True, 0.013)
    if face:
        _painted_face(p, 0.0, high * 0.42, min(high * 0.46, wide * 1.05), on, *(("paint " + face, "paint #cfd0c4", 1.4) if isinstance(face, str) else ()))


@_part("concrete beam", "beam over a shop", "lintel beam")
def _beam(p, wide=6.0, high=0.42, deep=0.55, color="concrete #6b675f"):
    """A heavy beam over shop openings: its upper edge is cut off, and years of rain ran over it."""
    line = [(0.0, 0.0), (-deep + 0.03, 0.0), (-deep, 0.03), (-deep, high * 0.55), (-deep * 0.62, high * 0.96), (-deep * 0.58, high), (0.0, high + 0.02)]
    seed = p.chance.randrange(99)
    soot = lambda x, z: np.clip(0.16 + 0.34 * _wild(np.stack([x * 5.0, z * 0.7], 1), 1.0, 3, seed) + 0.40 * np.clip(1 - z / (high * 0.5), 0, 1) * 0.8, 0, 0.8)
    _run(p, line, -wide / 2, wide / 2, color, step=0.10, rough=0.006, soot=soot, seed=seed)
    for i in range(1, int(wide / 2.4) + 1):
        x = -wide / 2 + i * wide / (int(wide / 2.4) + 1)
        p.box((x, -deep * 0.5 - 0.001, high * 0.30), (0.012, deep * 1.004, high * 0.56), "black", None, 0.001)


@_part("pier", "pillar", "concrete pier")
def _pier(p, wide=0.42, high=3.7, deep=0.45, color="concrete #6b675f"):
    seed = p.chance.randrange(99)
    soot = lambda x, z: np.clip(0.10 + 0.28 * _wild(np.stack([x * 6.0, z * 0.8], 1), 1.0, 3, seed) + 0.55 * np.exp(-np.maximum(z, 0) / 0.35), 0, 0.85)
    _block(p, (0, -deep / 2, high / 2), (wide, deep, high), color, 0.007, 0.022, 0.07, soot=soot)


def _rusty(wide, high, seed, much=0.35):
    """Dirt on a painted board: from its upper edge down, at its ends and in its corners."""
    def soot(x, z):
        run = np.clip(_wild(np.stack([x * 7.0, z * 0.8], 1), 1.0, 3, seed) + 0.1, 0, 1)
        edge = np.minimum(wide / 2 - np.abs(x), high / 2 - np.abs(z))
        return np.clip(much * (0.25 + run * np.clip(0.4 + z / high, 0.1, 1) + 0.8 * np.exp(-np.maximum(edge, 0) / 0.05)), 0, 0.8)
    return soot


@_part("painted board", "shop board", "old sign", "sign board")
def _painted(p, wide=4.0, high=0.8, color="#d8cfb6", lines=None, frame="wood #4a3b2c", old=0.5, deep=0.07, lamps=None):
    """A board a sign painter lettered. lines: [(words, style, colour, how high as a share, where from the foot as a share)], the
    styles are block, heavy, narrow, roman, italic, slant, script and tag; two more numbers say how wide and where from the middle,
    as shares of the board. lamps: with two lamps on arms over it."""
    luck, seed = p.chance, p.chance.randrange(999)
    lines = lines or [(luck.choice(["RADIO REPAIR", "LAMPS & SHADES", "HARDWARE", "TAILOR", "SHOE REPAIR", "KEYS CUT", "FINE CLOCKS", "PAINTS & BRUSHES"]), luck.choice(["roman", "block", "heavy"]), luck.choice(["#8f2f26", "#26262a", "#24395c"]), 0.42, 0.62), (luck.choice(["Quality Goods", "Since 1951", "Bought & Sold", "Wholesale & Retail"]), luck.choice(["script", "italic", "roman"]), luck.choice(["#24395c", "#26262a"]), 0.20, 0.24)]
    n, m = max(2, int(wide / 0.10)), max(2, int(high / 0.07))
    u, v = np.meshgrid(np.linspace(-wide / 2, wide / 2, n + 1), np.linspace(-high / 2, high / 2, m + 1))
    u, v = u.ravel(), v.ravel()
    bow = lambda x, z: -deep + 0.004 * _wild(np.stack([np.asarray(x, float).ravel(), np.asarray(z, float).ravel()], 1), 1.4, 2, seed).reshape(np.shape(x))
    i = (np.arange(m)[:, None] * (n + 1) + np.arange(n)).ravel()
    p.add(np.stack([u, bow(u, v), v], 1), np.stack([i, i + 1, i + n + 2, i + n + 1], 1), "sign " + color, True, soot=_rusty(wide, high, seed, old)(u, v), tint=0.10 * _wild(np.stack([u, v], 1), 2.2, 3, seed) * old)
    p.box((0, -deep / 2 + 0.004, 0), (wide - 0.002, deep - 0.006, high - 0.002), "dark", None, 0.002)
    if frame:
        for s in (-1, 1):
            p.box((0, -deep - 0.004, s * (high / 2 - 0.014)), (wide + 0.02, 0.028, 0.034), frame, edge=0.005).box((s * (wide / 2 - 0.004), -deep - 0.004, 0), (0.034, 0.028, high), frame, edge=0.005)
    for words, style, tone, h, at, *room in lines:
        k = room[0] if room else 0.94
        x = (room[1] if len(room) > 1 else 0.0) * wide
        _letters(p, words, (x, 0, -high / 2 + at * high), h * high, "sign " + tone, style, wide * k, on=bow, fine=0.05)
    if luck.random() < 0.5 if lamps is None else lamps:
        for s in (-0.3, 0.3):
            p.bent([(s * wide, -deep * 0.5, high / 2), (s * wide, -deep * 0.5, high / 2 + 0.16), (s * wide, -deep - 0.36, high / 2 + 0.20), (s * wide, -deep - 0.42, high / 2 + 0.06)], 0.010, "dark", 6, 0.08).round([(0.0, 0.05), (0.03, 0.045), (0.05, 0.02), (0.095, -0.05), (0.09, -0.05), (0.03, 0.03)], (s * wide, -deep - 0.42, high / 2 + 0.05), "paint #2b3532", (28, 0, 0), 18, open=True)


@_part("hanging board", "small sign", "for rent", "notice")
def _hung_board(p, words="FOR RENT", wide=0.62, high=0.42, color="#8f2a26", ink="#d9d2c4", foot=0.26):
    """A small board on two chains, with a white strip below for the number to call. It hangs from z = 0."""
    p.here((0, 0, -0.10 - high / 2), (0, p.chance.gauss(0, 1.5), 0))
    p.box((0, 0, 0), (wide, 0.012, high), "sign #cfcabb", edge=0.003).box((0, -0.0075, high * foot / 2), (wide * 0.95, 0.003, high * (1 - foot) - 0.02), "sign " + color, None, 0.001)
    parts = words.split() if len(words) > 6 and " " in words else [words]
    for i, t in enumerate(parts):
        h = high * (1 - foot) / len(parts)
        _letters(p, t, (0, -0.0095, high / 2 - 0.015 - h * (i + 0.5)), h * 0.72, "sign " + ink, "block", wide * 0.86)
    _letters(p, "555 0147", (0, -0.0068, -high / 2 + high * foot / 2), high * foot * 0.6, "sign #3a3a3c", "narrow", wide * 0.8)
    p.back()
    for s in (-1, 1):
        for i in range(5):
            p.hoop((s * wide * 0.42, 0, -0.012 - i * 0.020), 0.009, 0.0022, "steel", "y" if i % 2 else "x", 10, 4)


@_part("old awning", "canvas awning", "dark awning")
def _canvas(p, wide=3.0, deep=1.1, drop=0.55, color="#26262a"):
    """Canvas over a frame of thin rods, sagging between them and torn at its lower edge. Its back hangs on the wall at z = 0."""
    n, seed = max(8, int(wide / 0.07)), p.chance.randrange(99)
    ribs = max(2, round(wide / 1.1))
    def lie(u, v):
        x = (u - 0.5) * wide
        sag = 0.035 * np.abs(np.sin(u * ribs * np.pi)) * np.sin(v * np.pi)
        return x, -v * deep, -v * drop - sag + 0.006 * _wild(np.stack([x, v * 3.0], 1), 3.0, 2, seed)
    p.sheet(lambda u, v: lie(u, v), n, 9, "cloth " + color)
    p.sheet(lambda u, v: (lie(1 - u, v)[0], lie(1 - u, v)[1], lie(1 - u, v)[2] - 0.004), n, 9, "cloth " + color)
    rag = lambda x: 0.17 + 0.03 * np.abs(np.sin(x * 9)) + 0.02 * _wild(np.stack([x, 0 * x], 1), 9.0, 2, seed)
    p.sheet(lambda u, v: ((u - 0.5) * wide, -deep - 0.006 - 0.012 * np.sin(u * 40) * v, lie(u, np.ones_like(u))[2] - v * rag((u - 0.5) * wide)), n, 3, "cloth " + color)
    for i in range(ribs + 1):
        x = -wide / 2 + wide * i / ribs
        p.rod((x, 0, -0.01), (x, -deep, -drop - 0.012), 0.010, "dark", 6).rod((x, 0, -drop - 0.10), (x, -deep, -drop - 0.02), 0.009, "dark", 6)
    p.rod((-wide / 2, -deep, -drop - 0.012), (wide / 2, -deep, -drop - 0.012), 0.011, "dark", 6)


@_part("old door", "black door", "street door", "house door")
def _old_door(p, wide=1.0, high=2.3, color="#1c1d1e", number="330", light=True):
    """A painted street door with panels, a number, a letter slot and a small window over it."""
    c, top = "paint " + color, 0.42 if light else 0.0
    p.frame((0, 0.03, (high + top) / 2), (wide + 0.16, high + top + 0.08), 0.08, 0.16, c)
    p.box((0, 0.08, high / 2), (wide, 0.05, high), c, edge=0.006)
    for x in (-wide * 0.24, wide * 0.24):
        for z, h in ((high * 0.24, high * 0.34), (high * 0.72, high * 0.44)):
            p.frame((x, 0.052, z), (wide * 0.40, h), 0.035, 0.018, c)
    p.box((0, 0.045, high * 0.47), (0.30, 0.016, 0.07), "steel #8f8b80", edge=0.005).box((0, 0.036, high * 0.475), (0.24, 0.006, 0.022), "black", None, 0.001)
    p.round([(0.026, 0), (0.026, 0.01), (0.012, 0.018), (0.012, 0.05), (0.028, 0.06), (0.028, 0.08), (0, 0.09)], (wide * 0.40, 0.055, high * 0.45), "copper #a08040", _F, 16)
    _letters(p, number, (0, 0.050, high * 0.86), 0.12, "sign #cfcabb", "roman", 0.4)
    p.box((0, 0.045, 0.12), (wide - 0.06, 0.006, 0.20), "steel #6b675f", None, 0.002)
    if light:
        p.box((0, 0.03, high + 0.03), (wide, 0.12, 0.06), c, edge=0.006).box((0, 0.06, high + top / 2 + 0.03), (wide - 0.02, 0.006, top - 0.08), "glass #9fb0ae 0.7", (1, 0, 0), 0.001)
    p.box((0, -0.08, 0.03), (wide + 0.2, 0.36, 0.10), "stone #6b665c", edge=0.015)


@_part("covered window", "window full of stickers", "sticker window", "glass with stickers")
def _stuck(p, wide=1.6, high=2.4, much=0.75, frame="paint #a39a86", light="#ffc95a", power=60, deep=1.6, old=0.45):
    """A shop window that is papered over with flyers and stickers, with warm light behind it. much: 0.75 lets one look in here and
    there; over 1 no glass is left, only rows of old magazines and leaflets."""
    luck = p.chance
    _shell(p, wide, high, deep, "paint #8a6a34", "wood #5a4330")
    _rack(p, 0, deep - 0.42, 0, wide - 0.12, max(2, int(high / 0.5)), 0.46, luck, "mixed", 0.32, "wood #6b4a2a", "paint #7a5a2a", light)
    p.frame((0, 0.03, high / 2), (wide, high), 0.055, 0.10, frame).box((0, 0.03, 0.05), (wide, 0.12, 0.10), frame, edge=0.006).box((0, 0.045, high / 2), (wide - 0.10, 0.007, high - 0.10), "glass #d2d0bc 0.86" if much <= 1 else "glass #988f83", (0, 0, 0.3), 0.001)
    inks, front = ["#b8362a", "#d0a02a", "#2b6a8a", "#d6d0be", "#c65f2c", "#23262b", "#4f8a52", "#c9c3b0", "#a34a7a", "#e0c04a", "#cfc8b4"], 0.0405
    if much > 1:
        dim = ["#7a3226", "#8f6d22", "#2c4a60", "#8d826c", "#7d4a26", "#23262b", "#3c5a40", "#8a7f6a", "#70405a", "#94733a", "#5d2c24", "#a08f74"]
        z, k, power, much, front, old = 0.10, 0, power * 0.25, much - 0.75, 0.0545, 0.0  # behind the glass print does not fade
        while z < high - 0.16:
            x, row = -wide / 2 + 0.05, luck.uniform(0.23, 0.30)
            while x < wide / 2 - 0.10:
                w, h, k = luck.choice([0.16, 0.19, 0.21, 0.21, 0.27]), row * luck.uniform(0.92, 1.18), k + 1
                p.here((min(x + w / 2, wide / 2 - 0.05 - w / 2), 0.0560 - (k % 5) * 0.0004, min(z + h / 2, high - 0.07 - h / 2)), (0, luck.gauss(0, 1.8), 0))
                _flyer(p, w, h, luck, 0.0, glossy=True, far=0.0, inks=dim)
                p.back()
                x += w * luck.uniform(0.90, 1.03)
            z += row * 0.97
    for k in range(int(wide * high * 16 * much)):
        w = luck.choice([0.10, 0.14, 0.18, 0.21, 0.25, 0.30])
        h = w * luck.choice([1.0, 1.35, 1.4, 0.72, 0.6])
        x, z = luck.uniform(-0.5, 0.5) * (wide - 0.12 - w), 0.14 + h / 2 + luck.random() ** 0.85 * (high - 0.30 - h)
        p.here((x, front - (k % 9) * (0.0022 if front < 0.05 else 0.0006), z), (0, luck.gauss(0, 5), 0))
        if luck.random() < 0.22:  # round ones
            t = np.linspace(0, 2 * np.pi, 26, endpoint=False)
            leaf = _Leaf(w, w, luck, 0.1)
            leaf.curls, leaf.tears = [], []
            for r, tone, up in ((0.5, luck.choice(inks), 0.0002), (0.40, luck.choice(inks), 0.0005)):
                _spread(p, leaf, np.stack([np.cos(t) * w * r, np.sin(t) * w * r], 1), _dye(tone, 0.12), up, 2)
            _letters(p, luck.choice(["OK", "No 1", "24", "HI-FI", "TV", "45", "FM", "ON"]), (0, 0, 0), w * 0.26, _PAPER, "heavy", w * 0.66, tint=_dye(luck.choice(["#1d1b1c", "#d9d2bf"])), bend=lambda a, b, c: leaf.bend(a, b, 0.0008 + c))
        else:
            _flyer(p, w, h, luck, old * 0.5, glossy=True, far=0.0, inks=inks)
        p.back()
    p.lamp((0, deep * 0.4, high - 0.1), power, light, wide * 0.8, deep * 0.6, (0, deep * 0.4, 0)).lamp((0, 0.12, high * 0.5), power * 0.25, light, wide * 0.8, high * 0.7, (0, -3, 0.2))


# Whole houses ---------------------------------------------------------------------------------------------------------------
_HOUSES = {  # wall, joints, stone, windows, panes across and down, what is over them, crown and its colour, size of a window, height of a floor
    "maroon": ("clay #645354", "concrete #655a5a", "stone #857560", "#8d8f8a", (2, 4), "lintel", "dentils", "stone #6d6254", (0.85, 2.05), 3.24),
    "tan": ("clay #b3a68d", "concrete #a2967f", "stone #796c55", "#d3d5cf", (2, 3), "hood", "brackets", "stone #d3c6a8", (0.80, 1.86), 2.75),
    "white": ("plaster #eae9e2", "", "stone #cbc8bb", "#46382a", (2, 3), "cap", "dentils", "stone #d3d0c2", (0.78, 1.32), 2.70),
    "grey": ("clay #6d655c", "concrete #554e47", "stone #a8a08e", "#b4b2a6", (2, 2), "lintel", "dentils", "stone #8c8474", (0.85, 1.80), 2.95),
    "red": ("clay #7a4334", "concrete #6d5f54", "stone #a39275", "#6a6e68", (2, 2), "hood", "brackets", "stone #8f7d62", (0.95, 1.90), 3.10),
    "brown": ("clay #6b4a38", "concrete #5a4d42", "stone #7b6a55", "#a49a84", (2, 4), "cap", "brackets", "stone #6f5c45", (0.90, 1.95), 3.15),
}


def _foot_shutters(add, luck, w, foot, words):
    """Two shutters under a heavy beam, one wide and one narrow, sprayed all over."""
    top, a = foot - 1.0, w * 0.60
    add("concrete beam", 0, 0, top, wide=round(w + 0.05, 2), deep=0.5)
    x = -w / 2
    for i, k in enumerate((0.60, 0.33)):
        q = k * (w - 0.9)
        x += 0.15 + q / 2
        add("old shutter", x, -0.10, 0.10, wide=round(q, 2), high=round(top - 0.12, 2), tags=2 if i == 0 else 1, face=i == 1, top=luck.choice(["#5a2f28", "#3e4a44"]) if i else None, grime=0.5, seed=luck.randrange(3))
        x += q / 2 + 0.15
        add("pier", x, 0, 0, wide=0.28, high=round(top, 2), deep=0.38)
    for s in (-1, 1):
        add("pier", s * (w / 2 - 0.10), 0, 0, wide=0.22, high=round(top, 2), deep=0.42)
    add("hanging board", w * 0.30, -0.62, foot + 0.35)


def _foot_lamps(add, luck, w, foot, words):
    """A shop full of old boxes and lamps, under an awning, with a white board and a side door."""
    add("shopfront", w * 0.08, 0.08, 0.10, wide=round(w * 0.66, 2), high=round(foot - 0.95, 2), kind="pale", frame="paint #2c201c", power=110)
    add("old door", -w * 0.38, 0.05, 0.05, wide=0.95, color="#2c1d1b", number=str(luck.randint(12, 480)))
    add("painted board", 0.02 * w, -0.02, foot - 0.42, wide=round(w * 0.92, 2), high=0.82, color="#d3cfc3", lines=[(words or "ELECTRICS", "heavy", "#a02a24", 0.40, 0.68, 0.45, -0.22), ("LAMPS - RADIO - WIRING", "block", "#2f4a68", 0.24, 0.24, 0.9), ("Est. 1948", "slant", "#8f8a7c", 0.22, 0.70, 0.3, 0.30)], frame="paint #8d897c")
    add("old awning", 0.06 * w, -0.05, foot - 0.88, wide=round(w * 0.80, 2), deep=1.1)


def _foot_pawn(add, luck, w, foot, words):
    """A dark shop with painted letters on its glass and a deep doorway."""
    add("dark shop", 0, 0, 0.08, wide=round(w - 0.5, 2), high=round(foot - 0.95, 2))
    add("painted board", 0, -0.04, foot - 0.40, wide=round(w - 0.12, 2), high=0.66, color="#c4a233", lines=[(words or "PAWN SHOP", "heavy", "#17140f", 0.66, 0.5)], frame="paint #a89a72")
    add("painted board", 0, -0.02, foot - 0.90, wide=round(w - 0.12, 2), high=0.30, color="#d6d3c8", lines=[("Watches & Jewelry Bought Here", "script", "#4a4640", 0.62, 0.45)], frame=None)
    for s in (-1, 1):
        add("pier", s * (w / 2 - 0.12), 0, 0, wide=0.24, high=round(foot, 2), deep=0.10, color="stone #c9c6b8")


def _foot_repair(add, luck, w, foot, words):
    """Three boards over each other, a black door, a window full of stickers and a warm lit shop."""
    add("pier", -w / 2 + 0.30, 0, 0, wide=0.58, high=round(foot, 2), deep=0.16, color="stone #a8987a")
    x0, r = -w / 2 + 0.62, w - 0.75
    a = min(0.94, 5.0 / r)  # the words begin at the left end, as on boards that were made longer later
    b = -0.485 + a / 2
    add("painted board", x0 + r / 2, -0.10, foot - 0.32, wide=round(r, 2), high=0.76, color="#c0b8a3", frame="paint #8f8570", lines=[("COMMERCIAL AND HOUSEHOLD SETS REPAIRED WHILE YOU WAIT", "narrow", "#9a3b2c", 0.13, 0.84, a, b), (words or "T.V. RADIO SALES - SERVICE - REPAIR", "roman", "#2b2a2a", 0.32, 0.54, a, b), ("Electrical Contractors - Electrical Repairs", "italic", "#3a3632", 0.20, 0.19, a * 0.9, b)])
    add("painted board", x0 + r * 0.60, 0.0, foot - 0.90, wide=round(r * 0.80, 2), high=0.36, color="#222845", frame=None, lamps=False, lines=[("VALVES   TUBES   AERIALS   SPEAKERS   CABLE", "narrow", "#747a90", 0.42, 0.5)])
    add("painted board", x0 + r / 2, -0.08, foot - 1.28, wide=round(r, 2), high=0.46, color="#b49b0a", frame=None, lamps=False, lines=[("T.V. VIDEO ETC. REPAIR CENTER", "heavy", "#7a2418", 0.60, 0.5, a, b), ("VIDEO & HI-FI", "block", "#2b2a2a", 0.5, 0.5, max(0.05, 0.9 - a), 0.48 - max(0.05, 0.9 - a) / 2)])
    d, h = 1.02, foot - 1.62
    add("old door", x0 + d / 2 + 0.1, 0.02, 0.04, wide=d, high=round(min(2.35, h - 0.5), 2), number="336", color="#0c0c0d")
    add("covered window", x0 + d + 0.95, 0.03, 0.14, wide=1.24, high=round(h - 0.5, 2), much=1.1, seed=1)  # one cannot see in here at all
    q = x0 + d + 1.62
    add("shopfront", (q + w / 2 - 0.1) / 2, 0.06, 0.12, wide=round(w / 2 - 0.1 - q, 2), high=round(h - 0.28, 2), kind="electronics", color="#ffd39a", power=24, frame="paint #6d665a")
    for i, x in enumerate((0.34, 0.72, 1.38, 1.78, 2.35, 2.80, 3.35)):  # small bills and price boards on the glass
        if q + x < w / 2 - 0.3:
            add("posters", q + x, 0.045, 1.30 + 0.17 * (i * 3 % 5), wide=0.30, high=0.75, count=3, old=0.1, seed=i, inks=["#9c2f22", "#b48f1c", "#2a5273", "#23262b", "#7a3a24", "#2f5a48", "#a89d86"])
    add("painted board", (x0 + d + 0.3 + w / 2) / 2, -0.16, foot - 1.68, wide=round(w / 2 - x0 - d - 0.35, 2), high=0.36, color="#b8a78f", frame=None, lamps=False, lines=[(" ", "block", "#000000", 0.5, 0.5)])


_FEET = {"shutters": _foot_shutters, "lamps": _foot_lamps, "pawn": _foot_pawn, "repair": _foot_repair}


@_part("dark shop", "pawn shop", "closed shop")
def _dark_shop(p, wide=3.0, high=3.3, lines=("LOANS", "WATCHES & RINGS", "CASH", "4 GOLD"), panel="paint #4a2422", inks=("#7d2a1e", "#7a2218"), ground="#b0862a", stock=True):
    """A dim shop: letters painted on the glass, a red panel below it and a doorway set back into the front. The words from the third
    line on stand on a coloured ground. stock: with goods in the window."""
    luck = p.chance
    _shell(p, wide, high, 2.0, "paint #2a2622", "tiled #4a4742")
    d, x0 = min(1.05, wide * 0.36), -wide / 2
    w = wide - d - 0.12
    x = wide / 2 - w / 2
    p.here((x0 + d / 2, 0.72, 0.0))
    _KIT["old door"](p, min(0.9, d - 0.12), high - 0.75, "#23211f", str(luck.randint(10, 99)))
    p.back().box((x0 + d + 0.06, 0.36, high / 2), (0.08, 0.74, high), "paint #35302b", edge=0.006).box((x0 + d / 2, 0.36, high + 0.0), (d, 0.74, 0.05), "paint #35302b")
    p.box((x, 0.05, 0.42), (w, 0.12, 0.84), panel, edge=0.008)
    for i in range(3):
        p.frame((x - w / 2 + w * (i + 0.5) / 3, -0.016, 0.44), (w / 3 - 0.08, 0.60), 0.04, 0.016, panel)
    p.box((x, -0.01, 0.87), (w + 0.04, 0.22, 0.05), "stone #b5b1a2", edge=0.010).frame((x, 0.05, (0.90 + high) / 2), (w, high - 0.90), 0.055, 0.09, "paint #8d897d").box((x, 0.055, (0.90 + high) / 2), (w - 0.10, 0.007, high - 1.0), "glass #aab4b0 0.8 0.10", (0.4, 0, 0.3), 0.001)
    z, room = high - 0.16, (high - 1.0) * 0.66 / max(1, len(lines))
    for i, words in enumerate(lines):
        h = room * 0.70
        tone, back = (inks[0], None) if i < 2 else (inks[1], ground)
        if back:
            p.box((x, 0.047, z - room / 2), (w * 0.94, 0.003, room * 0.97), "sign " + back, None, 0.0005)
        _letters(p, words, (x, 0.0445, z - room / 2), h, "sign " + tone, "heavy", w * 0.86)
        z -= room
    if stock:
        _shop_stock(p, x - w / 2 + 0.1, x + w / 2 - 0.1, 0.22, 0.95, 0.5, 0.4, luck, "pale")
    p.box((x, 0.42, 0.93), (w - 0.06, 0.60, 0.03), "wood #4a3726").box((x, 0.75, 1.5), (w - 0.06, 0.02, 1.2), "cloth #3a2a26")
    p.lamp((x, 0.5, high - 0.15), 14, "#ffd9a0", w * 0.7, 0.3, (x, 0.35, 0))


def old_house(location=(0, 0, 0), wide=8.0, floors=4, turn=0, kind=None, shop=None, escape=None, seed=1, foot=4.4, windows=None, sill=0.75, storey=None, window=None, units=0.16, words=None, deep=9.0, soot=1.0, shine=0.05, drapes=0.8, top=None, roof=True, color=None, stone=None, frame=None, tags=0, gaps=(), up=None):
    """An old town house of real bricks with sash windows, a crown, a shop at its foot and iron stairs. It stands on `location`
    with its front, `wide` metres, towards -y; turn 90 or -90 for one along a street.
    kind: maroon, tan, white, grey, red or brown. shop: shutters, lamps, pawn, repair, a kind of shopfront such as 'books', or
    'none'. escape: a colour for a fire escape, True or False. windows: how many on a floor, or where along the front they are.
    units: how many of its windows have an air conditioner, or which: [(floor, window), ...] from 0. shine: how much its windows
    mirror the street. drapes: how often they have curtains. up: how far they are open, 0 for all shut. tags: how many names are sprayed on the bricks over the shop. shop 'free' leaves the foot open for your own;
    gaps: openings in a wall that goes down to the ground, for doors and shops of your own: [(from, to, how high), ...]."""
    luck = random.Random(seed * 6151 + 11)
    kind = kind or luck.choice(sorted(_HOUSES))
    if kind not in _HOUSES:
        raise ValueError("old_house() knows the kinds %s, not %r" % (", ".join(sorted(_HOUSES)), kind))
    wall, mortar, stone_, paint, panes, over, crown, crown_look, size, tall = _HOUSES[kind]
    wall, stone_, paint = (wall.split()[0] + " " + color if color else wall), ("stone " + stone if stone else stone_), frame or paint
    (w, h), storey, over = window or size, storey or tall, top or over
    shop = luck.choice(["shutters", "lamps", "pawn", "repair", "books", "barber", "medicine"]) if shop is None else shop
    solid = shop == "none"
    foot = 0.0 if shop == "none" and foot == 4.4 else foot
    high = foot + floors * storey + 0.35
    if windows is None or isinstance(windows, int):
        n = windows or max(2, int(wide / 1.95))
        windows = [-wide / 2 + wide * (i + 0.5) / n for i in range(n)]
    home, spin = Vector(location), Euler((0, 0, math.radians(turn))).to_matrix()
    every = []

    def add(name, x, y, z, turned=0, seed=None, **said):
        every.append(put(name, tuple(home + spin @ Vector((x, y, z))), turn + turned, seed=luck.randrange(3) if seed is None else seed, **said))
        return every[-1]
    p = _Parts(seed)
    holes = [(x - w / 2, x + w / 2, foot + f * storey + sill, foot + f * storey + sill + h) for f in range(floors) for x in windows] + [(a, b, -0.01, h_) for a, b, h_ in gaps]
    low = 0.0 if solid else max(0.0, foot - 0.95)
    dark = _grime(holes, -wide / 2, wide / 2, low, high, soot, seed, solid)
    if wall.startswith("plaster"):
        _plastered(p, -wide / 2, wide / 2, low, high, holes, wall, lambda x, z: dark(x, z) * 0.55, seed=seed)
        p.box((0, 0.17, (low + high) / 2), (wide - 0.02, 0.005, high - low), "black", None, 0.001) if not holes else None
    else:
        pale = lambda x, z: 0.24 * _wild(np.stack([x, z], 1), 0.45, 3, seed + 5) + 0.16 * _wild(np.stack([x, z], 1), 1.6, 3, seed + 6)
        _brickwork(p, -wide / 2, wide / 2, low, high, holes, wall, mortar, dark, pale, seed=seed)
    for k in range(tags):
        _tag(p, (luck.uniform(-0.46, 0.46) * wide, -0.004, max(foot, 2.6) + luck.uniform(-0.40, 0.22)), luck.uniform(0.22, 0.50) * (0.72 if tags > 20 else 1), "paint " + luck.choice(["#b9bac4", "#7f86b8", "#c9c9c4", "#5a5f94", "#8a6a94", "#2a2a30", "#a9abb8"]), None, None, luck, True, 0.016)
    for f in range(floors):
        for x in windows:
            add("sash window", x, 0, foot + f * storey + sill, wide=round(w, 2), high=round(h, 2), down=panes[1], across=panes[0], color=paint, stone=stone_, top=over, unit=(luck.random() < units if isinstance(units, (int, float)) else (f, windows.index(x)) in units), shine=shine, drapes=drapes, up=up, dirt=0.5 * soot)
    # what is behind the front, its sides and its roof
    for s in (-1, 1):
        p.box((s * (wide / 2 - 0.11), deep / 2 + 0.05, high / 2), (0.22, deep - 0.1, high), "bricks " + wall.split()[1] if not wall.startswith("plaster") else wall, None, 0.002)
    p.box((0, deep / 2 + 1.9, high / 2), (wide - 0.3, deep - 3.8, high - 0.2), "black", None, 0.001)
    for f in range(floors + 1):
        p.box((0, 1.3, foot + f * storey), (wide - 0.4, 2.2, 0.10), "black", None, 0.001)
    if crown:
        add("cornice", 0, 0, high - 0.02, wide=round(wide, 2), kind=crown, color=crown_look, soot=0.22 * soot)
    if roof:
        p.box((0, deep / 2, high + 0.25), (wide, deep, 0.12), "dark").box((0, deep - 0.1, high + 0.5), (wide, 0.22, 1.0), "concrete #6a645a")
        add("water tank", -wide * 0.2, deep * 0.6, high + 0.3)
        add("roof vent", wide * 0.25, deep * 0.3, high + 0.3)
        add("antenna", wide * 0.1, deep * 0.4, high + 0.3)
    if shop in _FEET:
        _FEET[shop](add, luck, wide, foot, words)
    elif shop not in ("none", "free"):
        add("shopfront", 0, 0.06, 0.10, wide=round(wide - 0.5, 2), high=round(foot - 1.0, 2), kind=shop)
        add("painted board", 0, -0.04, foot - 0.45, wide=round(wide - 0.3, 2), high=0.8, **({"lines": [(words, "roman", "#26262a", 0.6, 0.5)]} if words else {}))
    if escape is None:
        escape = luck.random() < 0.55
    if escape and len(windows) > 1:
        span = min(wide * 0.62, 5.0)
        add("iron stairs", luck.uniform(-0.12, 0.12) * wide, 0, foot + sill - 0.10, wide=round(span, 2), floors=floors, storey=storey, color=escape if isinstance(escape, str) else luck.choice(["#1f1e1f", "#1f1e1f", "#7a3d3e", "#4a4f4c"]), plants=luck.choice([0, 0, 3]), ladder=0.0)
    o = _on_its_feet(p.done("Old house"), home, turn)
    for q in every:
        q["of"] = o.name
    return o
