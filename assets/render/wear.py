# What people wear and carry, written as code: shoes with real soles, laces that go through their holes, stitches that are threads.
# Runs after people.py, in the same space. Every shape is a table of numbers in centimetres, and none of them is anybody's product.
import zlib

import numpy as np


# ---- small tools ----
def _quads(m, n, round_m=False, round_n=False):
    """The faces of a net of m rows of n points. round: the last row (or column) meets the first again."""
    r, c = np.arange(m if round_m else m - 1)[:, None], np.arange(n if round_n else n - 1)[None]
    i = lambda a, b: (a % m) * n + b % n
    return np.stack([i(r, c), i(r, c + 1), i(r + 1, c + 1), i(r + 1, c)], -1).reshape(-1, 4)


def _facing(v, f, n):
    """The same faces, turned round if they look against n (a direction for every point)."""
    q = np.where(f < 0, f[:, :1], f)  # a triangle ends where it began
    way = np.cross(v[q[:, 2]] - v[q[:, 0]], v[q[:, 3]] - v[q[:, 1]])
    if (way * n[q[:, 0]]).sum() >= 0:
        return f
    back = f[:, ::-1].copy()
    three = f[:, 3] < 0
    back[three] = f[three][:, [2, 1, 0, 3]]
    return back


def _loop_curve(at, values, t):
    """A smooth closed curve that passes the values at the places at (growing, all within one round of 0 to 1), asked at the places t."""
    at, y = np.asarray(at, float), np.asarray(values, float)
    n = len(at)
    h = np.diff(np.r_[at, at[0] + 1])
    A = np.zeros((n, n))
    for i in range(n):
        A[i, i - 1] += h[i - 1]
        A[i, i] += 2 * (h[i - 1] + h[i])
        A[i, (i + 1) % n] += h[i]
    flat = y.reshape(n, -1)
    d = (np.roll(flat, -1, 0) - flat) / h[:, None]
    m = np.linalg.solve(A, 6 * (d - np.roll(d, 1, 0)))
    t = (np.asarray(t, float) - at[0]) % 1 + at[0]
    i = np.clip(np.searchsorted(at, t, side="right") - 1, 0, n - 1)
    j, k = (i + 1) % n, h[i][:, None]
    a = (t - at[i])[:, None]
    b = k - a
    return ((m[i] * b ** 3 + m[j] * a ** 3) / (6 * k) + (flat[i] / k - m[i] * k / 6) * b + (flat[j] / k - m[j] * k / 6) * a).reshape((len(t),) + y.shape[1:])


def _by_length(q, step):
    """A path of points (with anything else in further columns) cut into steps of one length, measured in its first three columns."""
    s = np.r_[0, np.cumsum(np.linalg.norm(np.diff(q[:, :3], axis=0), axis=1))]
    t = np.linspace(0, s[-1], max(2, int(round(s[-1] / step))) + 1)
    return np.stack([np.interp(t, s, q[:, i]) for i in range(q.shape[1])], 1)


_BAND = np.array([(1, 0), (0.98, 0.55), (0.88, 0.92), (0.5, 1), (-0.5, 1), (-0.88, 0.92), (-0.98, 0.55), (-1, 0), (-0.98, -0.55), (-0.88, -0.92), (-0.5, -1), (0.5, -1), (0.88, -0.92), (0.98, -0.55)])


_ROUND = np.stack([np.cos(np.arange(12) * np.pi / 6), np.sin(np.arange(12) * np.pi / 6)], 1)


def _ribbon(p, up, wide, thick, ring=_BAND):
    """A flat band along a path. up: what its flat side looks at, for every point. Gives points, faces and the place on the band (across, along, side)."""
    p, n = np.asarray(p, float), len(p)
    along = _unit(np.gradient(p, axis=0))
    up = _unit(up - along * (up * along).sum(1, keepdims=True))
    side = np.cross(along, up)
    w, h = np.broadcast_to(np.asarray(wide, float), n) / 2, np.broadcast_to(np.asarray(thick, float), n) / 2
    out = side[:, None] * ring[None, :, :1] * w[:, None, None] + up[:, None] * ring[None, :, 1:] * h[:, None, None]
    v = (p[:, None] + out).reshape(-1, 3)
    s = np.r_[0, np.cumsum(np.linalg.norm(np.diff(p, axis=0), axis=1))]
    way = np.stack([ring[None, :, 0] * w[:, None], np.repeat(s[:, None], len(ring), 1), np.sign(ring[None, :, 1]) * np.ones((n, 1))], -1).reshape(-1, 3)
    return v, _facing(v, _quads(n, len(ring), round_n=True), out.reshape(-1, 3)), way


def _threads_along(p, up, long=0.27, gap=0.07, r=0.034, sink=0.035, slant=0.0):
    """A row of stitches on a path: every one a thread that comes out of the leather and goes back in. slant: how far they stand askew."""
    p, up = np.asarray(p, float), _unit(np.asarray(up, float))
    s = np.r_[0, np.cumsum(np.linalg.norm(np.diff(p, axis=0), axis=1))]
    many = int((s[-1] - gap) / (long + gap))
    if many < 1:
        return np.zeros((0, 3)), np.zeros((0, 4), int)
    space = s[-1] / many
    first = np.arange(many)[:, None] * space + (space - long) / 2
    k = np.array([0.0, 0.16, 0.5, 0.84, 1.0])
    at = first + k[None] * long
    get = lambda a: np.stack([np.interp(at, s, a[:, i]) for i in range(3)], -1)
    q, n = get(p), _unit(get(up))
    t = _unit(q[:, -1:] - q[:, :1])
    side = np.cross(np.broadcast_to(t, n.shape), n)
    q = q + n * (np.array([-sink, r * 0.55, r * 0.95, r * 0.55, -sink])[None, :, None]) + side * ((k - 0.5) * slant)[None, :, None]
    a = np.arange(6) * np.pi / 3
    thick = (np.array([0.6, 0.95, 1.05, 0.95, 0.6]) * r)[None, :, None, None]
    v = q[:, :, None] + (n[:, :, None] * np.cos(a)[None, None, :, None] + side[:, :, None] * np.sin(a)[None, None, :, None]) * thick
    f = _quads(5, 6, round_n=True)
    f = _facing(v[0].reshape(-1, 3), f, (v[0] - q[0][:, None]).reshape(-1, 3))
    return v.reshape(-1, 3), (f[None] + (np.arange(many) * 30)[:, None, None]).reshape(-1, 4)


# ---- flat things with round corners ----
def _round_plate(wide, tall, r, n=9, ends=(), middle=(0.0, 0.0)):
    """The outline of a plate with round corners, turning left: its points and the way out at each. r: one radius or four (from the
    lower right corner on). ends: more points along the lower side, given as places across."""
    r = np.broadcast_to(np.asarray(r, float), 4)
    p, w = [], []
    for k, (sx, sy) in enumerate(((1, -1), (1, 1), (-1, 1), (-1, -1))):
        a = np.linspace(k - 1, k, n) * np.pi / 2
        d = np.stack([np.cos(a), np.sin(a)], 1)
        p.append(np.array([sx * (wide / 2 - r[k]), sy * (tall / 2 - r[k])]) + d * r[k])
        w.append(d)
        if k == 3 and len(ends):
            p.append(np.stack([np.asarray(ends, float), np.full(len(ends), -tall / 2)], 1))
            w.append(np.broadcast_to([0, -1.0], (len(ends), 2)))
    return np.concatenate(p) + np.asarray(middle, float), np.concatenate(w)


def _flat_fill(heap, loops, place, up, mark=(0, 0, 0)):
    """A flat sheet inside the first loop, with the others cut out of it. place: makes points in space of the points of the sheet."""
    from mathutils.geometry import tessellate_polygon
    p = np.concatenate(loops)
    f = np.array(tessellate_polygon([[Vector((x, y, 0)) for x, y in q] for q in loops]))
    v = place(p)
    heap.add(v, _facing(v, np.c_[f, np.full(len(f), -1)], np.broadcast_to(np.asarray(up, float), v.shape)), mark)


def _tiers(heap, p, w, form, place, mark=(0, 0, 0), out=1.0, close=False):
    """Rings along an outline, one over the other. form: how far in from it, how high. out: 1 when the surface looks away from the outline, -1 into it.
    close: the last ring is drawn together to its middle. p may also be a function that gives the outline (points, ways) for a distance in."""
    form = np.asarray(form, float)
    ring = p if callable(p) else (lambda d, p=p, w=w: (p - w * d, w))
    p, w = ring(0.0)
    n = len(p)
    rows = np.stack([np.c_[ring(d)[0], np.full(n, h)] for d, h in form])
    d = np.gradient(form, axis=0)
    d = d / np.maximum(np.linalg.norm(d, axis=1), 1e-9)[:, None]
    way = np.stack([np.c_[w * a[1], np.full(n, a[0])] for a in d]) * out
    v = place(rows.reshape(-1, 3))
    look = place(rows.reshape(-1, 3) + way.reshape(-1, 3)) - v
    heap.add(v, _facing(v, _quads(len(form), n, round_n=True), look), mark)
    if close:
        c = np.r_[rows[-1], [np.r_[p.mean(0), form[-1, 1]]]]
        i = np.arange(n)
        c = place(c)
        up = place(np.array([[0, 0, 1.0]])) - place(np.zeros((1, 3)))
        heap.add(c, _facing(c, np.stack([i, (i + 1) % n, np.full(n, n), np.full(n, -1)], 1), np.broadcast_to(up * out, c.shape)), mark)


def _ways_out(p):
    """For every point of a closed outline: which way is out."""
    d = np.roll(p, -1, 0) - np.roll(p, 1, 0)
    x, y = p[:, 0], p[:, 1]
    left = (x * np.roll(y, -1) - np.roll(x, -1) * y).sum() > 0
    return _unit(np.stack([d[:, 1], -d[:, 0]], 1)) * (1 if left else -1)


def _round_off(p, r, n=4):
    """A closed outline with its corners cut round, r before and behind each one: its points and the ways out."""
    p = np.asarray(p, float)
    a, b = np.roll(p, 1, 0) - p, np.roll(p, -1, 0) - p
    la, lb = np.linalg.norm(a, axis=1), np.linalg.norm(b, axis=1)
    r = np.minimum(r, np.minimum(la, lb) * 0.45)[:, None]
    k = np.linspace(0, 1, n)[None, :, None]
    s, e = p + a / la[:, None] * r, p + b / lb[:, None] * r
    q = ((1 - k) ** 2 * s[:, None] + 2 * k * (1 - k) * p[:, None] + k ** 2 * e[:, None]).reshape(-1, 2)
    return q, _ways_out(q)


def _drawn_in(p, d, r, n=4):
    """The same as _round_off, with every side of the outline moved in by d. Its corners get sharper on the way in and never fold over."""
    p = np.asarray(p, float)
    e = _unit(np.roll(p, -1, 0) - p)
    x, y = p[:, 0], p[:, 1]
    into = np.stack([-e[:, 1], e[:, 0]], 1) * (1 if (x * np.roll(y, -1) - np.roll(x, -1) * y).sum() > 0 else -1)
    last = np.roll(into, 1, 0)
    both = 1 + (into * last).sum(1)
    turn = np.sqrt(np.maximum(2 - both, 0) / np.maximum(both, 1e-6))  # one over the tangent of half the corner
    return _round_off(p + (into + last) * (d / np.maximum(both, 0.2))[:, None], np.maximum(r - d * turn, 0.012) if d else r, n)



# ---- a heap of pieces ----
class _Heap:
    """Pieces that become one object: points, faces, three numbers for the shader (bare edge, dirt, fold) and the place on a woven band."""

    def __init__(self):
        self.v, self.f, self.mark, self.way, self.n = [], [], [], [], 0

    def add(self, v, f, mark=(0, 0, 0), way=None):
        v = np.asarray(v, float).reshape(-1, 3)
        if len(v):
            f = np.asarray(f)
            self.v.append(v)
            self.f.append(np.where(f < 0, -1, f + self.n))
            self.mark.append(np.broadcast_to(np.asarray(mark, float), (len(v), 3)))
            self.way.append(np.zeros((len(v), 3)) if way is None else way)
            self.n += len(v)

    def make(self, name, look, flip=False, root=None):
        """The object in metres. flip: the mirrored one, for the other side of the body."""
        v, f = np.concatenate(self.v), np.concatenate(self.f)
        rest = v.copy()
        if flip:
            v = v * [-1, 1, 1]
            g = f[:, ::-1].copy()
            three = f[:, 3] < 0
            g[three] = f[three][:, [2, 1, 0, 3]]
            f = g
        o = _as_object(name, v * 0.01, f, look)
        _keep(o, "rest", rest)
        _keep(o, "mark", np.concatenate(self.mark))
        _keep(o, "way", np.concatenate(self.way))
        if root is not None:
            o.parent = root
        return o


# ---- what shoes are made of ----
def _once(name, make):
    """A material with this name, made only if this picture does not have it yet."""
    return bpy.data.materials.get(name) or make(name)


def _new_look(name):
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    return m, _Nodes(m.node_tree), m.node_tree.nodes["Principled BSDF"]


def _calf(color="#ece9e2", worn=0.25, grain=1.0, shine=0.40, cut="#b9a78c"):
    """Leather, measured in centimetres on the thing itself: fine grain, pores, folds that catch dirt, edges that show the hide."""

    def make(name):
        m, g, b = _new_look(name)
        p = g.stored("rest")
        bare, dirt, fold = g.xyz(g.stored("mark"))
        big, mid, tiny = g.noise(p, 0.35, 4, 0.6), g.noise(p, 1.7, 5, 0.62), g.noise(p, 12.0, 3, 0.6)
        base = rgb(color)
        dark = 1 - min(1.0, sum(base[:3]) / 1.2)
        c = g.blend(base, _times(base, (0.90, 0.88, 0.83)), g.step(big, 0.42, 0.72) * 0.6)
        c = g.blend(c, _times(base, (0.80, 0.75, 0.66)), g.step(mid, 0.56, 0.80) * (0.25 + 0.5 * worn))
        if dark > 0.5:  # dark leather gets lighter where it is rubbed
            c = g.blend(c, _times(base, (0.50, 0.46, 0.44)), g.step(big, 0.40, 0.66) * 0.55)
            c = g.blend(c, _times(base, (2.4, 2.05, 1.75)), g.math("ADD", g.step(mid * 0.7 + big * 0.3, 0.52, 0.70) * (0.75 * worn), fold * (0.60 * worn), clamp=True))
            scuff = g.step(g.noise(g.join(g.xyz(p)[0] * 0.6, g.xyz(p)[1] * 1.8, g.xyz(p)[2] * 0.8), 3.2, 5, 0.72, 0.8), 0.60, 0.70) * g.step(mid, 0.44, 0.60)
            c = g.blend(c, _times(base, (3.4, 3.0, 2.6)), scuff * (0.75 * worn))
        soil = g.math("ADD", dirt * g.line(mid, 0.25, 0.75, 0.35, 1.25), fold * (0.10 + 0.5 * worn * (dark < 0.5)), clamp=True)
        c = g.blend(c, rgb("#7d6a50") if dark < 0.5 else rgb("#6a5945"), soil * (0.25 + 0.9 * worn))
        mark = g.noise(g.join(g.xyz(p)[0] * 1.0, g.xyz(p)[1] * 0.35, g.xyz(p)[2] * 5.0), 1.6, 3, 0.55, 0.6)
        c = g.blend(c, _times(base, (0.55, 0.52, 0.48)), g.step(mark, 0.70, 0.78) * (0.55 * worn))
        c = g.blend(c, rgb(cut), bare * 0.75)
        g.put(b.inputs["Base Color"], c)
        cell = g.cells(g.warp(p, 0.06, 3.0), 11.0, "DISTANCE_TO_EDGE")
        pore = g.cells(p, 17.0)
        high = g.step(cell, 0.0, 0.20) * (0.0042 * grain) + g.step(pore, 0.02, 0.22) * (0.0016 * grain) + tiny * (0.0040 * grain) + mid * 0.020
        g.put(b.inputs["Normal"], g.out(g.node("Bump", {"Strength": 1.0, "Distance": 0.01, "Height": high}), "Normal"))
        r = shine + g.line(mid, 0.3, 0.7, -0.05, 0.09) + soil * 0.2 + bare * 0.3 + tiny * 0.08
        g.put(b.inputs["Roughness"], g.math("MINIMUM", r, 0.95))
        b.inputs["IOR"].default_value = 1.48
        return m

    return _once("calf %s %.2f %.2f %.2f %s" % (color, worn, grain, shine, cut), make)


def _rubber(color="#d9d2c0", worn=0.25, soil="#3a2d20", rough=0.52, clean=1.0, lines=0.0):
    """Moulded rubber: skin off the mould, scuffs, and dirt where the mark says so."""

    def make(name):
        m, g, b = _new_look(name)
        p = g.stored("rest")
        bare, dirt, fold = g.xyz(g.stored("mark"))
        big, mid, tiny = g.noise(p, 0.5, 4, 0.6), g.noise(p, 2.6, 5, 0.65), g.noise(p, 16.0, 3, 0.65)
        base = rgb(color)
        c = g.blend(base, _times(base, (0.80, 0.76, 0.70)), g.step(big, 0.38, 0.70) * 0.55)
        c = g.blend(c, _times(base, (1.16, 1.12, 1.06)), g.step(mid, 0.55, 0.75) * 0.35)
        much = g.math("ADD", dirt * g.line(big * 0.7 + mid * 0.3, 0.30, 0.68, 0.84, 1.10), g.step(mid * 0.6 + tiny * 0.4, 0.60, 0.74) * (0.30 * worn), clamp=True)
        c = g.blend(c, rgb(soil), much * (0.92 * clean))
        x, y, z = g.xyz(p)
        rub = g.noise(g.join(x * 0.8, y * 0.5, z * 4.0), 1.3, 4, 0.6, 0.7)
        c = g.blend(c, _times(base, (0.45, 0.43, 0.42)), g.step(rub, 0.66, 0.76) * (0.6 * worn) * (1 - fold))
        g.put(b.inputs["Base Color"], c)
        high = tiny * 0.0065 + mid * 0.012 + g.step(g.cells(p, 13.0), 0.10, 0.32) * 0.0028
        if lines:  # scraped along the ground, mostly from heel to toe
            turned = x * 0.35 + y  # not quite straight, and only here and there
            scrape = g.noise(g.join((x - y * 0.35) * 14.0, turned * 1.6, z * 6.0), 1.0, 3, 0.55, 0.9)
            some = g.step(g.noise(p, 0.8, 3, 0.6), 0.48, 0.66)
            cut_ = g.step(scrape, 0.62, 0.70) * some
            high = high - cut_ * (0.006 * lines)
            c = g.blend(c, _times(base, (1.30, 1.27, 1.22)), cut_ * (0.16 * lines) * (1 - much))
            dust = g.step(g.noise(p, 4.5, 5, 0.72, 0.4), 0.50, 0.72) * g.step(big, 0.36, 0.62)
            c = g.blend(c, rgb("#a3978a"), dust * (0.13 * lines) * (1 - much * 0.6))
            g.put(b.inputs["Base Color"], c)
        g.put(b.inputs["Normal"], g.out(g.node("Bump", {"Strength": 1.0, "Distance": 0.01, "Height": high}), "Normal"))
        g.put(b.inputs["Roughness"], g.math("MINIMUM", rough + much * 0.35 + g.line(mid, 0.3, 0.7, -0.07, 0.07) + bare * 0.0, 0.95))
        b.inputs["IOR"].default_value = 1.50
        return m

    return _once("rubber %s %.2f %s %.2f %.1f" % (color, worn, soil, rough, lines), make)


def _woven(color="#eeece6", kind="lace", worn=0.2):
    """Threads: a flat braided lace, knitted ribs of a sock, or the plain cloth inside a shoe. Goes by the place on the band."""

    def make(name):
        m, g, b = _new_look(name)
        p = g.stored("rest")
        bare, dirt, fold = g.xyz(g.stored("mark"))
        u, v, side = g.xyz(g.stored("way"))
        base, mid = rgb(color), g.noise(p, 2.0, 4, 0.6)
        wave = lambda x: g.math("SINE", x)
        if kind == "lace":  # two sets of threads that cross each other at a slant, as in a braid
            a, c_ = wave((u * 1.1 + v) * 74.0), wave((u * -1.1 + v) * 74.0)
            column = wave(u * math.pi / 0.105)
            weave = g.between(a, c_, g.math("GREATER_THAN", column, 0)) * 0.5 + 0.5
            weave = weave * g.step(g.math("ABSOLUTE", column), 0.0, 0.45, 0.35, 1.0)
            deep, fine = 0.0085, 0.70
        elif kind == "sock":  # ribs run up, stitches lie across them
            rib = wave(u * 2 * math.pi / 0.30) * 0.5 + 0.5
            loop = wave(v * 58.0 + g.math("ABSOLUTE", wave(u * math.pi / 0.15)) * 2.0) * 0.5 + 0.5
            weave, deep, fine = rib * 0.72 + loop * 0.28, 0.060, 0.55
        elif kind == "mesh":  # an open knit; way holds which way the cloth looks, so its holes lie flat on it
            x, y, z = g.xyz(p)
            dots = lambda i, j: g.step(wave(i * 21.0) * wave(j * 17.0), -0.62, -0.30, 0.0, 1.0)
            a, c_, d = (g.math("POWER", g.math("ABSOLUTE", k), 6.0) for k in (u, v, side))
            weave = (dots(x, y) * d + dots(y, z) * a + dots(x, z) * c_) * g.math("DIVIDE", 1.0, a + c_ + d + 1e-4)
            deep, fine = 0.030, 0.34
        else:
            weave, deep, fine = (wave(g.xyz(p)[1] * 42.0) * wave(g.xyz(p)[2] * 42.0 + g.xyz(p)[0] * 42.0)) * 0.5 + 0.5, 0.010, 0.75
        c = g.shade(base[:3], g.line(weave, 0, 1, fine, 1.05) * g.line(mid, 0.3, 0.7, 0.90, 1.05))
        c = g.blend(c, rgb("#5d4f3e"), g.math("ADD", dirt, g.step(mid, 0.5, 0.75) * 0.35, clamp=True) * (0.7 * worn))
        g.put(b.inputs["Base Color"], c)
        high = weave * deep + g.noise(p, 26.0, 2, 0.7) * 0.004
        g.put(b.inputs["Normal"], g.out(g.node("Bump", {"Strength": 1.0, "Distance": 0.01, "Height": high}), "Normal"))
        b.inputs["Roughness"].default_value = 0.85
        try:
            b.inputs["Sheen Weight"].default_value = 0.35 * (min(1.0, 0.1 + sum(base[:3]) * 1.5) if kind == "lace" else 1.0)
            b.inputs["Sheen Roughness"].default_value = 0.5
        except Exception:
            pass
        return m

    return _once("%s %s %.2f" % (kind, color, worn), make)


def _plain_look(color, rough=0.6, metal=0.0):
    def make(name):
        m, g, b = _new_look(name)
        b.inputs["Base Color"].default_value, b.inputs["Roughness"].default_value, b.inputs["Metallic"].default_value = rgb(color), rough, metal
        return m

    return _once("plain %s %.2f %.1f" % (color, rough, metal), make)


# ---- the form of a shoe ----
# Tables for a left shoe on a foot of 27 by 10 cm: (forward from the back of the heel, to the outer side, up), centimetres.
_SHOES = {
    "sneaker": dict(
        outline=[(0, 0), (0.69, 2.39), (2.84, 3.96), (5.78, 4.44), (10, 4.35), (13.45, 4.62), (17.44, 5.36), (20.59, 5.22), (23.46, 4.4), (26.21, 3.08), (28.55, 1.17), (29.65, -1.09), (29.06, -3.2), (27.31, -4.81), (24.4, -5.54), (21.01, -5.52), (17.98, -5.24), (14.85, -3.61), (11.81, -2.92), (8.86, -3.52), (5.95, -4.09), (2.97, -3.84), (0.69, -2.39)],
        # beside the outline: low on the side, high on the side, the top line
        sides=[((0, 0), (0.42, 0, 4.6), (0.95, 0, 7.1), (1.45, 0, 9.0)), ((2.0, 3.4), (2.15, 3.1, 4.5), (2.7, 2.75, 6.5), (3.5, 2.4, 7.85)), ((6.5, 4.15), (6.6, 3.85, 4.3), (6.9, 3.75, 5.9), (7.3, 3.5, 7.0)),
               ((12, 4.4), (12.0, 4.18, 4.4), (12.2, 3.62, 7.5), (12.5, 2.35, 9.9)), ((16.5, 5.1), (16.5, 4.72, 4.0), (16.2, 3.55, 6.3), (15.5, 1.75, 8.2)), ((20.6, 5.25), (20.5, 4.8, 3.8), (19.9, 3.6, 5.6), (17.9, 1.35, 7.0)),
               ((25.3, 4.0), (25.45, 3.8, 4.1), (24.3, 2.75, 5.65), (19.4, 0.95, 6.5)), ((29.6, -1.1), (29.12, -1.05, 4.7), (27.2, -0.9, 6.0), (20.1, -0.1, 6.4)), ((26.9, -5.0), (26.7, -4.65, 4.4), (25.0, -3.5, 5.95), (19.5, -1.15, 6.55)),
               ((21.0, -5.75), (20.9, -5.35, 4.1), (20.2, -4.05, 6.0), (18.1, -1.6, 7.1)), ((16.3, -4.3), (16.2, -4.50, 4.3), (15.9, -3.85, 6.6), (15.6, -1.95, 8.4)), ((11.8, -2.8), (11.9, -3.62, 4.7), (12.1, -3.62, 7.5), (12.6, -2.3, 10.1)),
               ((7.0, -3.55), (7.1, -3.70, 4.4), (7.2, -3.62, 6.1), (7.4, -3.25, 7.3)), ((2.2, -3.35), (2.4, -2.95, 4.5), (2.8, -2.6, 6.6), (3.6, -2.25, 8.0))],
        wall=[(0, 2.65), (8, 2.35), (15, 2.18), (22, 2.12), (29.6, 2.30)],  # height of the sole's side, from heel to toe
        crown=[(18.0, 7.20, -0.2), (19.5, 7.02, -0.3), (20.6, 6.94, -0.5), (22.5, 6.80, -0.8), (24.5, 6.62, -1.0), (25.5, 6.46, -1.0), (26.5, 6.24, -1.0), (27.5, 5.94, -0.9), (28.5, 5.44, -0.8)],  # the highest line over the toes: forward, how high, how far to the side
        spring=1.25, tongue=3.3, sole=1.55),
    "boot": dict(
        outline=[(-0.4, 0), (0.3, 2.5), (2.5, 3.95), (6.0, 4.35), (10, 4.3), (13.5, 4.75), (17.5, 5.6), (20.8, 5.65), (24.0, 5.1), (27.0, 3.95), (29.4, 2.0), (30.7, -0.6), (30.5, -2.8), (29.1, -4.6), (26.0, -5.7), (21.8, -5.85), (18.2, -5.45), (14.8, -4.0), (11.8, -3.4), (8.8, -3.7), (6.0, -4.1), (2.5, -3.95), (0.3, -2.5)],
        # beside the outline: low on the side, half up, high, the top line, which runs round the shaft and down beside the laces
        sides=[((-0.4, 0), (0.22, 0, 5.4), (0.85, 0, 8.4), (1.45, 0, 12.2), (1.25, 0, 16.6)), ((2.2, 3.8), (2.2, 3.35, 5.4), (2.75, 2.85, 8.4), (3.05, 2.85, 12.2), (2.75, 3.05, 16.7)),
               ((6.5, 4.35), (6.4, 3.95, 5.2), (6.7, 3.90, 8.4), (6.9, 3.75, 12.2), (6.9, 4.15, 16.7)), ((10.3, 4.3), (10.1, 3.95, 4.9), (10.0, 3.95, 8.2), (10.0, 3.55, 12.2), (10.7, 3.45, 16.5)),
               ((12.8, 4.65), (12.6, 4.3, 4.6), (12.1, 4.0, 7.9), (12.0, 3.15, 11.7), (12.9, 1.75, 16.2)), ((15.0, 5.1), (14.8, 4.75, 4.3), (14.0, 4.1, 7.2), (13.1, 2.95, 10.4), (12.85, 1.65, 13.3)),
               ((17.2, 5.55), (17.0, 5.15, 4.1), (16.0, 4.2, 6.6), (14.6, 2.85, 9.0), (13.6, 1.6, 10.9)), ((19.4, 5.7), (19.3, 5.25, 4.0), (18.3, 4.3, 6.15), (16.9, 2.8, 8.0), (15.8, 1.5, 9.2)),
               ((21.9, 5.5), (21.8, 5.05, 3.95), (21.0, 4.2, 5.8), (19.6, 2.6, 7.2), (18.4, 1.3, 7.95)), ((25.8, 4.45), (25.6, 4.15, 4.1), (24.7, 3.4, 5.95), (22.4, 1.95, 7.0), (20.2, 0.95, 7.3)),
               ((30.7, -0.9), (30.15, -0.85, 4.9), (29.1, -0.85, 6.3), (25.0, -0.55, 7.1), (20.8, -0.15, 7.15)), ((26.8, -5.5), (26.6, -5.1, 4.3), (25.4, -4.2, 5.95), (22.8, -2.6, 7.0), (20.2, -1.25, 7.3)),
               ((22.4, -5.85), (22.3, -5.4, 4.05), (21.4, -4.45, 6.0), (19.8, -2.95, 7.3), (18.4, -1.55, 8.05)), ((19.6, -5.65), (19.5, -5.2, 4.1), (18.5, -4.4, 6.4), (17.0, -3.1, 8.2), (15.8, -1.7, 9.3)),
               ((17.2, -5.05), (17.0, -4.8, 4.2), (16.1, -4.3, 6.8), (14.7, -3.05, 9.2), (13.6, -1.75, 11.0)), ((14.8, -4.0), (14.7, -4.15, 4.4), (14.0, -4.05, 7.4), (13.1, -3.05, 10.6), (12.85, -1.75, 13.4)),
               ((12.5, -3.45), (12.5, -3.8, 4.7), (12.0, -3.95, 8.0), (12.0, -3.2, 11.9), (12.9, -1.85, 16.2)), ((10.0, -3.5), (10.0, -3.7, 4.9), (9.9, -3.95, 8.2), (10.0, -3.55, 12.2), (10.7, -3.5, 16.5)),
               ((6.5, -4.05), (6.4, -3.75, 5.2), (6.6, -3.85, 8.4), (6.9, -3.7, 12.2), (6.9, -4.1, 16.7)), ((2.2, -3.8), (2.2, -3.25, 5.4), (2.75, -2.8, 8.4), (3.05, -2.8, 12.2), (2.75, -3.0, 16.7))],
        wall=[(0, 3.30), (6.5, 3.25), (10, 2.85), (13.5, 2.30), (17, 2.0), (21, 1.92), (30.7, 1.95)],
        crown=[(19.0, 7.65, -0.2), (20.6, 7.25, -0.3), (22.0, 7.15, -0.5), (24.0, 7.12, -0.8), (26.0, 7.00, -0.95), (27.4, 6.75, -0.95), (28.5, 6.35, -0.95), (29.4, 5.80, -0.9)], crowned=(19.6, 21.2, 27.8, 29.4),
        spring=1.25, rise=0.12, inset=0.62, tongue=1.5, sole=2.45, sock=2.5, sock_from=(11.0, 16.7)),
    "runner": dict(
        outline=[(-0.5, 0), (0.25, 2.65), (2.6, 4.15), (5.9, 4.45), (10, 4.15), (13.5, 4.4), (17.4, 5.3), (20.6, 5.3), (23.6, 4.6), (26.4, 3.25), (28.8, 1.15), (29.9, -1.1), (29.35, -3.1), (27.6, -4.65), (24.6, -5.5), (21.1, -5.5), (18.0, -5.15), (14.8, -3.6), (11.8, -3.05), (8.8, -3.65), (5.9, -4.25), (2.6, -4.05), (0.25, -2.6)],
        sides=[((-0.5, 0), (0.45, 0, 5.4), (0.95, 0, 7.8), (0.70, 0, 10.6)), ((2.2, 3.95), (2.35, 3.2, 5.3), (2.8, 2.8, 7.2), (3.5, 2.45, 8.5)), ((6.5, 4.4), (6.6, 3.85, 5.0), (6.9, 3.70, 6.5), (7.3, 3.45, 7.6)),
               ((12, 4.2), (12.0, 4.05, 5.0), (12.2, 3.55, 7.9), (12.5, 2.30, 10.3)), ((16.5, 5.1), (16.5, 4.65, 4.6), (16.2, 3.50, 6.8), (15.5, 1.70, 8.6)), ((20.6, 5.3), (20.5, 4.75, 4.3), (19.9, 3.55, 6.0), (17.9, 1.30, 7.35)),
               ((25.3, 3.85), (25.3, 3.55, 4.3), (24.2, 2.60, 5.75), (19.4, 0.92, 6.85)), ((29.9, -1.1), (29.0, -1.05, 4.7), (27.0, -0.95, 5.95), (20.1, -0.1, 6.75)), ((26.9, -5.0), (26.5, -4.45, 4.5), (24.8, -3.4, 6.0), (19.5, -1.12, 6.9)),
               ((21.0, -5.5), (20.9, -5.2, 4.4), (20.2, -3.95, 6.3), (18.1, -1.55, 7.45)), ((16.3, -4.35), (16.2, -4.35, 4.8), (15.9, -3.75, 7.0), (15.6, -1.90, 8.8)), ((11.8, -3.05), (11.9, -3.50, 5.2), (12.1, -3.50, 7.9), (12.6, -2.25, 10.5)),
               ((7.0, -3.95), (7.1, -3.65, 5.1), (7.2, -3.55, 6.7), (7.4, -3.20, 7.9)), ((2.2, -3.85), (2.4, -2.95, 5.3), (2.8, -2.6, 7.2), (3.5, -2.3, 8.7))],
        wall=[(0, 3.75), (6, 3.55), (12, 3.10), (18, 2.72), (24, 2.45), (29.9, 2.55)],
        crown=[(18.0, 7.45, -0.2), (19.5, 7.25, -0.3), (20.6, 7.10, -0.5), (22.5, 6.80, -0.8), (24.5, 6.50, -1.0), (25.5, 6.30, -1.0), (26.5, 6.02, -1.0), (27.5, 5.68, -0.95), (28.5, 5.20, -0.9)],
        spring=1.9, rise=0.85, inset=0.60, tongue=3.0, sole=2.55),
    "dress shoe": dict(
        outline=[(-0.3, 0), (0.4, 2.3), (2.6, 3.45), (5.8, 3.75), (10, 3.55), (13.5, 3.9), (17.4, 4.9), (20.4, 5.0), (23.4, 4.45), (26.6, 3.2), (29.6, 1.45), (31.2, -0.6), (30.8, -2.35), (28.9, -3.75), (25.0, -4.95), (21.2, -5.2), (18.0, -4.85), (14.8, -3.3), (11.8, -2.7), (8.8, -3.1), (5.8, -3.6), (2.6, -3.4), (0.4, -2.2)],
        sides=[((-0.3, 0), (0.18, 0, 5.2), (0.70, 0, 7.4), (1.25, 0, 9.4)), ((2.4, 3.35), (2.4, 2.95, 4.9), (2.9, 2.6, 6.7), (3.6, 2.3, 8.3)), ((6.5, 3.75), (6.5, 3.55, 4.7), (6.9, 3.50, 6.2), (7.3, 3.25, 7.4)),
               ((12, 3.65), (12.0, 3.80, 4.3), (12.2, 3.35, 7.2), (12.4, 1.25, 9.8)), ((16.5, 4.7), (16.4, 4.45, 3.1), (16.0, 3.35, 5.8), (15.3, 0.80, 8.05)), ((20.4, 5.0), (20.3, 4.65, 2.6), (19.7, 3.4, 4.75), (18.0, 0.72, 6.78)),
               ((25.6, 3.65), (25.5, 3.45, 2.4), (24.2, 2.5, 4.05), (19.5, 0.52, 6.25)), ((31.2, -0.7), (30.7, -0.75, 2.5), (28.6, -0.75, 3.55), (20.15, -0.1, 6.02)), ((27.6, -4.3), (27.4, -4.0, 2.4), (25.4, -3.0, 3.95), (19.5, -0.70, 6.27)),
               ((21.2, -5.2), (21.1, -4.8, 2.6), (20.2, -3.6, 4.75), (18.1, -0.92, 6.80)), ((16.4, -4.25), (16.3, -4.2, 3.1), (15.9, -3.55, 5.8), (15.3, -1.00, 8.10)), ((11.8, -2.7), (11.9, -3.2, 4.4), (12.1, -3.25, 7.2), (12.45, -1.40, 9.90)),
               ((7.0, -3.35), (7.0, -3.35, 4.7), (7.2, -3.35, 6.2), (7.4, -3.10, 7.5)), ((2.4, -3.3), (2.4, -2.85, 4.9), (2.8, -2.5, 6.7), (3.6, -2.2, 8.4))],
        wall=[(0, 2.95), (7, 2.72), (10, 2.30), (13.5, 1.60), (17, 1.02), (20, 0.78), (31.2, 0.78)],
        crown=[(18.0, 7.00, -0.2), (19.5, 6.36, -0.3), (20.6, 5.98, -0.4), (21.5, 5.68, -0.5), (23, 5.20, -0.6), (25, 4.66, -0.7), (27, 4.20, -0.75), (28.5, 3.88, -0.75), (29.7, 3.50, -0.7)], crowned=(19.0, 20.9, 28.0, 29.8),
        spring=1.45, rise=0.05, inset=0.42, tongue=1.6, sole=3.15, follow=1.0),
}


def _cut_lower(shoe, by):
    """The same shoe with a lower collar, which leaves the ankle bone free. by: how many centimetres at the ankle; less at the heel and at the laces, nothing at the toes."""
    less = lambda p, much: (*p[:2], p[2] - by * much * float(np.interp(p[0], (0, 3.5, 7.4, 12.6, 15.6, 18.0), (0.75, 0.85, 1.0, 0.35, 0.10, 0.0))))
    return dict(shoe, sides=[(*side[:-2], less(side[-2], 0.6), less(side[-1], 1.0)) for side in shoe["sides"]], sock_from=(4.0, 9.2 - by))


_SHOES["low sneaker"] = dict(_cut_lower(_SHOES["sneaker"], 1.4), tongue=5.8)  # its tongue still stands up along the leg


class _Last:
    """The form a shoe is built over: its outline, its side from sole to top line, and what lies where. Centimetres, toes towards -y, z up."""

    def __init__(self, kind, length, width, detail=1.0):
        s = self.said = _SHOES[kind]
        self.long, self.wide = length / 27.0, width / 10.0
        self.high = (self.long + self.wide) / 2
        self.ankle = 7.9
        o = np.array(s["outline"], float)
        chord = np.r_[0, np.cumsum(np.linalg.norm(np.diff(np.r_[o, o[:1]], axis=0), axis=1))]
        fine = _loop_curve(chord[:-1] / chord[-1], o, np.linspace(0, 1, 4000, endpoint=False))
        s4 = np.r_[0, np.cumsum(np.linalg.norm(np.diff(np.r_[fine, fine[:1]], axis=0), axis=1))]
        nt, nv = int(960 * max(detail, 0.25)), int(150 * max(detail, 0.25))
        t = np.arange(nt) / nt
        ring = np.r_[fine, fine[:1]]
        self.t = t
        self.out = np.stack([np.interp(t * s4[-1], s4, ring[:, i]) for i in (0, 1)], 1)  # (forward, outer side), equal steps, from the heel round the outer side
        d = np.roll(self.out, -1, 0) - np.roll(self.out, 1, 0)
        self.outward = _unit(np.stack([d[:, 1], -d[:, 0]], 1))
        if (self.outward * (self.out - self.out.mean(0))).sum() < 0:
            self.outward = -self.outward
        self.turn = s4[-1]
        find = lambda p: t[np.argmin(((self.out - np.asarray(p)) ** 2).sum(1))]
        at = np.array([find(k[0]) for k in s["sides"]])
        at[0] = 0.0
        self.foot = self.ground(self.out[:, 0])
        self.side = np.interp(self.out[:, 0], *np.array(s["wall"], float).T)
        self.stations = at
        low = np.c_[self.out - self.outward * s.get("inset", 0.50), self.foot + self.side - 0.28]
        keys = _loop_curve(at, np.array([k[1:] for k in s["sides"]], float), t)
        P = np.concatenate([low[:, None], keys], 1)
        c = np.concatenate([np.zeros((nt, 1)), np.cumsum(np.linalg.norm(np.diff(P, axis=1), axis=2), 1)], 1)
        c /= c[:, -1:]
        k = np.linspace(0, 1, nv * 2)
        # a curve through these points whose slope at a point lies between those of its neighbours, so it never swings past them
        h = np.diff(c, axis=1)
        d = np.diff(P, axis=1) / h[..., None]
        m = np.zeros_like(P)
        m[:, 1:-1] = (d[:, :-1] * h[:, 1:, None] + d[:, 1:] * h[:, :-1, None]) / (h[:, 1:] + h[:, :-1])[..., None]
        m[:, 0], m[:, -1] = 1.5 * d[:, 0] - 0.5 * m[:, 1], 1.5 * d[:, -1] - 0.5 * m[:, -2]
        i = (k[None, :, None] >= c[:, None, 1:-1]).sum(2)
        row = np.arange(nt)[:, None]
        w = h[row, i][..., None]
        q = ((k[None] - c[row, i])[..., None] / w).clip(0, 1)
        curve = (2 * q ** 3 - 3 * q ** 2 + 1) * P[row, i] + (q ** 3 - 2 * q ** 2 + q) * w * m[row, i] + (3 * q ** 2 - 2 * q ** 3) * P[row, i + 1] + (q ** 3 - q ** 2) * w * m[row, i + 1]
        run = np.concatenate([np.zeros((nt, 1)), np.cumsum(np.linalg.norm(np.diff(curve, axis=1), axis=2), 1)], 1)
        v = np.linspace(0, 1, nv)
        even = np.zeros((nt, nv, 3))
        for i in range(nt):
            for j in range(3):
                even[i, :, j] = np.interp(v * run[i, -1], run[i], curve[i, :, j])
        f, x = even[..., 0], even[..., 1]
        c = np.array(s["crown"], float).T
        m = np.interp(f, c[0], c[2])
        a0, a1, a2, a3 = s.get("crowned", (18.0, 20.2, 26.2, 28.2))
        on = _ease(f, a0, a1) * (1 - _ease(f, a2, a3)) * (1 - _ease(np.abs(x - m), 1.5, 3.7)) * _ease(v[None], 0.35, 0.6)
        even[..., 2] += on * (np.interp(f, c[0], c[1]) - 0.052 * (x - m) ** 2 - even[..., 2])
        self.tall = run[:, -1]  # how far it is up the side
        self.table = even
        self.renew()

    def ground(self, f):
        """How high the bottom is above the ground: the toe is turned up, the heel a little."""
        f = np.asarray(f, float)
        return self.said["spring"] * ((f - 20.0) / 9.6).clip(0) ** 2 + self.said.get("rise", 0.30) * ((2.6 - f) / 2.6).clip(0) ** 2

    def renew(self):
        a = np.roll(self.table, -1, 0) - np.roll(self.table, 1, 0)
        b = np.gradient(self.table, axis=1)
        n = _unit(np.cross(a, b))
        self.normal = n if (n[:, 0, :2] * self.outward).sum() > 0 else -n

    def push(self, by):
        """Moves the form outwards by a table of centimetres."""
        self.table = self.table + self.normal * by[..., None]
        self.renew()

    def at(self, t, v, out=0.0):
        """Places on the form (forward, outer side, up) and the way out of it there."""
        nt, nv = self.table.shape[:2]
        a, b = (np.asarray(t, float) % 1) * nt, np.clip(v, 0, 1) * (nv - 1)
        i, j = np.floor(a).astype(int), np.minimum(np.floor(b).astype(int), nv - 2)
        x, y = (a - i)[..., None], (b - j)[..., None]
        i0, i1 = i % nt, (i + 1) % nt
        mix = lambda A: (A[i0, j] * (1 - x) + A[i1, j] * x) * (1 - y) + (A[i0, j + 1] * (1 - x) + A[i1, j + 1] * x) * y
        n = _unit(mix(self.normal))
        return mix(self.table) + n * np.asarray(out, float)[..., None], n

    def height_at(self, t):
        return np.interp(np.asarray(t, float) % 1, np.r_[self.t, 1], np.r_[self.tall, self.tall[:1]])

    def where(self, forward, v, inner=False):
        """The place t on the outer (or inner) side that lies so far forward, for a height v on the side."""
        nt, nv = self.table.shape[:2]
        tip = int(np.argmax(self.out[:, 0]))
        rows = np.arange(tip, nt) if inner else np.arange(0, tip + 1)
        forward, v = np.broadcast_arrays(np.asarray(forward, float), np.asarray(v, float))
        r = np.zeros(forward.shape)
        for k in np.ndindex(forward.shape):
            b = np.clip(v[k], 0, 1) * (nv - 1)
            j = min(int(b), nv - 2)
            f = self.table[rows, j, 0] * (1 - b + j) + self.table[rows, j + 1, 0] * (b - j)
            f = np.maximum.accumulate(f if not inner else f[::-1])
            r[k] = np.interp(forward[k], f + np.arange(len(f)) * 1e-9, self.t[rows] if not inner else self.t[rows][::-1])
        return r

    def level(self, t, z):
        """How far up the side (0 to 1) the form is as high as z, at the places t."""
        t, z = np.broadcast_arrays(np.asarray(t, float), np.asarray(z, float))
        v = np.linspace(0, 1, 200)
        return np.array([np.interp(h, np.maximum.accumulate(self.at(np.full(200, k), v)[0][:, 2]), v) for k, h in zip(t.ravel(), z.ravel())]).reshape(t.shape)

    def near(self, p):
        """The places (t, v) on the form that lie closest to points in space."""
        p = np.asarray(p, float).reshape(-1, 3)
        nt, nv = self.table.shape[:2]
        a, b = max(1, nt // 240), max(1, nv // 50)
        some = self.table[::a, ::b]
        k = np.array([np.argmin(((some.reshape(-1, 3) - q) ** 2).sum(1)) for q in p])
        t, v = (k // some.shape[1]) * a / nt, (k % some.shape[1]) * b / (nv - 1)
        for _ in range(6):
            e, v0, v1 = 0.5 / nt, np.maximum(v - 0.5 / nv, 0), np.minimum(v + 0.5 / nv, 1)
            dt, dv = (self.at(t + e, v)[0] - self.at(t - e, v)[0]) / (2 * e), (self.at(t, v1)[0] - self.at(t, v0)[0]) / (v1 - v0)[:, None]
            r = p - self.at(t, v)[0]
            A, B, C, x, y = ((i * j).sum(1) for i, j in ((dt, dt), (dt, dv), (dv, dv), (dt, r), (dv, r)))
            d = A * C - B * B + 1e-9
            t, v = t + ((C * x - B * y) / d).clip(-0.02, 0.02), (v + ((A * y - B * x) / d).clip(-0.1, 0.1)).clip(0, 1)
        return t % 1, v

    def real(self, p):
        """From the tables' measure to the shoe's own frame for this foot."""
        p = np.asarray(p, float)
        return np.stack([p[..., 1] * self.wide, -(p[..., 0] - self.ankle) * self.long, p[..., 2] * self.high], -1)

    def far_in(self, p):
        """How far places (forward, outer side) lie inside the outline; less than 0 outside."""
        a = self.out[::max(1, len(self.out) // 480)]
        b = np.roll(a, -1, 0)
        p = np.asarray(p, float).reshape(-1, 2)
        r = np.zeros(len(p))
        for i in range(0, len(p), 4000):
            q = p[i:i + 4000, None]
            k = (((q - a) * (b - a)).sum(-1) / ((b - a) ** 2).sum(-1)).clip(0, 1)
            d = np.sqrt((((a + (b - a) * k[..., None]) - q) ** 2).sum(-1))
            y0, y1, x0, x1 = a[:, 1], b[:, 1], a[:, 0], b[:, 0]
            cross = ((y0 > q[..., 1]) != (y1 > q[..., 1])) & (q[..., 0] < (x1 - x0) * (q[..., 1] - y0) / np.where(y1 == y0, 1e-9, y1 - y0) + x0)
            r[i:i + 4000] = d.min(1) * np.where(cross.sum(1) % 2 == 1, 1, -1)
        return r


# ---- sewing ----
def _grades(length, step, first, last):
    """Where to cut a line: even steps, but close together at an end where the leather itself is cut."""
    g = np.array([0, 0.018, 0.040, 0.066, 0.098, 0.140, 0.20, 0.28, 0.38]) * min(1.0, length / 1.2)
    a, b = g if first else g[:1], g if last else g[:1]
    middle = np.linspace(a[-1], length - b[-1], max(1, int(round((length - a[-1] - b[-1]) / step))) + 1)
    return np.concatenate([a[:-1], middle, (length - b[::-1])[1:]]) / length


def _sewn(last, low, high, left, right, free="", thick=0.12, under=0.0, step=0.12, rows=(0.22,), dip=0.016):
    """A piece of leather sewn on the form. The four lines are places (t, v); free: those that are cut edges, by their first letters lhLR
    (low, high, Left, Right). Gives the net of points, the way out, how near the next cut edge is, and the lines its stitches follow."""
    lines = [np.asarray(q, float) for q in (low, high, left, right)]

    def fine(q, k):  # a line asked at fractions of its true length
        q = _through(q, 14) if len(q) > 2 else _line(q, 60)
        p = last.at(q[:, 0], q[:, 1])[0]
        s = np.r_[0, np.cumsum(np.linalg.norm(np.diff(p, axis=0), axis=1))]
        return s[-1], np.stack([np.interp(k * s[-1], s, q[:, i]) for i in (0, 1)], 1)

    even = np.linspace(0, 1, 2)
    wide, tall = max(fine(lines[0], even)[0], fine(lines[1], even)[0]), max(fine(lines[2], even)[0], fine(lines[3], even)[0])
    s, r = _grades(wide, step, "L" in free, "R" in free), _grades(tall, step, "l" in free, "h" in free)
    a, b, c, d = (fine(q, k)[1] for q, k in zip(lines, (s, s, r, r)))
    S, R = s[None, :, None], r[:, None, None]
    tv = (1 - R) * a[None] + R * b[None] + (1 - S) * c[:, None] + S * d[:, None] - ((1 - S) * (1 - R) * a[0] + S * (1 - R) * a[-1] + (1 - S) * R * b[0] + S * R * b[-1])
    lies = under if callable(under) else (lambda t, v: under)
    X, N = last.at(tv[..., 0], tv[..., 1], lies(tv[..., 0], tv[..., 1]))
    near = {}
    for k, q in zip("lhLR", lines):
        if k in free:
            e = fine(q, np.linspace(0, 1, 260))[1].T
            e = last.at(*e, lies(*e))[0]
            flat = X.reshape(-1, 3)
            near[k] = np.concatenate([np.sqrt(((flat[i:i + 3000, None] - e[None]) ** 2).sum(-1)).min(1) for i in range(0, len(flat), 3000)]).reshape(X.shape[:2])
    edge = np.min(list(near.values()), axis=0) if near else np.full(X.shape[:2], 9.0)
    rise = thick * np.sqrt(1 - (1 - (edge / 0.085).clip(0, 1)) ** 2) - 0.01 * (edge < 0.01)
    for row in rows:
        rise = rise - dip * np.exp(-((edge - row) / 0.055) ** 2)
    X = X + N * rise[..., None]
    seams = []
    for k, dist in near.items():
        rest = np.min([near[j] for j in near if j != k], axis=0) if len(near) > 1 else np.full(edge.shape, 9.0)
        for row in rows:
            P, M, D, E = (X, N, dist, rest) if k in "LR" else (X.transpose(1, 0, 2), N.transpose(1, 0, 2), dist.T, rest.T)
            if k in "hR":
                P, M, D, E = P[:, ::-1], M[:, ::-1], D[:, ::-1], E[:, ::-1]
            j = np.argmax(D > row, axis=1)
            ok = (D.max(1) > row) & (j > 0)
            i, j = np.arange(len(D))[ok], j[ok]
            m = ((row - D[i, j - 1]) / (D[i, j] - D[i, j - 1]))[:, None]
            p, n = P[i, j - 1] * (1 - m) + P[i, j] * m, M[i, j - 1] * (1 - m) + M[i, j] * m
            stay = (E[i, j - 1] * (1 - m[:, 0]) + E[i, j] * m[:, 0]) > row * 0.9
            if stay.sum() > 2:
                seams.append((p[stay], n[stay]))
    return X, N, edge, tv, seams


def _punch(X, N, holes, r):
    """Real holes in a net of leather: the squares round each one go, and rings lead down into it. Gives points, the way out and faces."""
    m, n = X.shape[:2]
    keep = np.ones((m - 1, n - 1), bool)
    points, ways, faces, count = [X.reshape(-1, 3)], [N.reshape(-1, 3)], [], m * n
    index = np.arange(m * n).reshape(m, n)
    for c in holes:
        d = np.linalg.norm(X - c, axis=2)
        i, j = np.unravel_index(np.argmin(d), d.shape)
        i0, i1, j0, j1 = i, i, j, j
        while i0 > 0 and np.linalg.norm(X[i0, j] - c) < r * 1.7:
            i0 -= 1
        while i1 < m - 1 and np.linalg.norm(X[i1, j] - c) < r * 1.7:
            i1 += 1
        while j0 > 0 and np.linalg.norm(X[i, j0] - c) < r * 1.7:
            j0 -= 1
        while j1 < n - 1 and np.linalg.norm(X[i, j1] - c) < r * 1.7:
            j1 += 1
        keep[i0:i1, j0:j1] = False
        loop = np.concatenate([index[i0, j0:j1], index[i0:i1, j1], index[i1, j0 + 1:j1 + 1][::-1], index[i0 + 1:i1 + 1, j0][::-1]])
        up = _unit(N[i, j])
        q = points[0][loop]
        level = X[i, j] + up * ((q - X[i, j]) @ up).mean()
        away = q - level
        away = _unit(away - (away @ up)[:, None] * up)
        rings, before = [], loop
        for far, deep in ((1.32, 0.0), (1.12, -0.006), (1.0, -0.030), (0.95, -0.085), (0.95, -0.20)):
            points.append(level + away * (r * far) + up * deep)
            ways.append(np.broadcast_to(up, away.shape) if deep > -0.05 else -away)
            now = np.arange(len(loop)) + count
            count += len(loop)
            faces.append(np.stack([before, np.roll(before, -1), np.roll(now, -1), now], 1))
            before = now
    f = _quads(m, n)[keep.ravel()]
    v, w = np.concatenate(points), np.concatenate(ways)
    return v, w, np.concatenate([_facing(v, f, w)] + [_facing(v, q, w) for q in faces])


class _Shoe:
    """All the pieces of one shoe, left foot, in the tables' centimetres."""

    def __init__(self, kind, length, width, seed, worn, detail):
        self.last, self.worn, self.detail, self.cut = _Last(kind, length, width, detail), worn, detail, 1.0  # cut: how deep the pattern under it is
        self.rng = np.random.default_rng(seed)
        self.step = 0.12 / max(detail, 0.2)
        self.parts = {}
        L = self.last
        self.tip = L.t[int(np.argmax(L.out[:, 0]))]
        self.corner = {1: float(L.where(19.3, 1.0)), -1: float(L.where(19.3, 1.0, True))}  # where the lacing ends at the toe
        self.back = {1: float(L.where(12.45, 1.0)), -1: float(L.where(12.55, 1.0, True))}  # where the collar begins

    def heap(self, name):
        return self.parts.setdefault(name, _Heap())

    def soil(self, p, v=None):
        """Dirt gathers low on the leather and where the shoe bends."""
        low = np.exp(-((p[..., 2] - self.last.ground(p[..., 0]) - 2.3).clip(0)) / 0.45)
        return (low * 0.75).clip(0, 1)

    def shape(self):
        """Folds where the toes bend, a padded collar, a line pressed in below it."""
        L = self.last
        t, v = L.t[:, None], np.linspace(0, 1, L.table.shape[1])[None]
        p = L.table
        f, x = p[..., 0], p[..., 1]
        by = np.zeros(p.shape[:2])
        self.fold = np.zeros(p.shape[:2])
        up = v * L.tall[:, None]
        by += self.toe_folds(f, x, up)
        # the heel and the sides give a little
        by += 0.05 * np.sin(f * 0.9 + 1.0) * np.sin(up * 1.3 + x) * _ease(up, 0.6, 2.0) * _ease(L.tall[:, None] - up, 0.6, 2.0) * 0.5
        far = (L.tall[:, None] - up)
        ring = 1 - _ease(f[:, -1], 9.4, 12.2)[:, None]  # round the ankle only
        by += ring * (0.24 * np.exp(-((far - 0.95) / 0.62) ** 2) - 0.07 * np.exp(-((far - 2.05) / 0.12) ** 2))
        self.ring = ring[:, 0]
        L.push(by)

    def toe_folds(self, f, x, up, first=19.5, gap=0.78, many=6, wide=1.0):
        rng, by = self.rng, np.zeros(f.shape)
        for k in range(many):  # across the toe joint: a sharp valley between soft swellings, deepest beside the middle, none of them straight or whole
            middle, side = first + k * gap + rng.normal(0, 0.16), rng.choice([-1, 1])
            bend = rng.uniform(0.02, 0.07)
            y = middle - bend * (x + 0.3) ** 2 - 0.17 * (x + 0.3) + 0.22 * np.sin(x * rng.uniform(0.7, 1.3) + rng.uniform(0, 6)) + 0.07 * np.sin(x * 3.7 + k) + 0.03 * np.sin(x * 9.1 + 2 * k)
            reach, where = rng.uniform(1.1, 2.0), side * rng.uniform(1.2, 3.0) - 0.2
            some = np.exp(-(np.abs((x - where) / reach) ** 2.4)) * rng.uniform(0.65, 1.0) + 0.45 * np.exp(-(np.abs((x + where + 0.4) / 1.3) ** 2.4)) * (k % 2)
            some = some * _ease(up, 0.4, 1.5) * (0.75 + 0.25 * np.sin(x * 2.3 + k * 1.7))
            d = (f - y) / wide
            by += wide * (-0.125 * np.exp(-np.abs(d / 0.125) ** 1.4) + 0.080 * np.exp(-((d - 0.33) / 0.25) ** 2) + 0.062 * np.exp(-((d + 0.31) / 0.24) ** 2)) * some * (0.5 + 1.8 * self.worn)
            self.fold += np.exp(-np.abs(d / 0.09) ** 1.5) * some
        return by

    # -- the upper --
    def front(self, begin, folds, tall):
        """The leather over the toes and beside them, which lies under everything else. folds: where it has to be finer."""
        L = self.last
        a, b = float(L.where(begin, 0.3)), float(L.where(begin, 0.3, True))
        m = int(tall / self.step)
        k = np.linspace(a, b, 1500)
        f = L.at(k, np.full(1500, 0.8))[0][:, 0]
        dense = 1 + 1.3 * _ease(f, folds[0], folds[1]) * (1 - _ease(f, folds[2], folds[3]))
        dense = np.r_[0, np.cumsum(dense[1:])] / dense[1:].sum()
        n = int((b - a) * L.turn / self.step * 1.35)
        T, V = np.meshgrid(np.interp(np.linspace(0, 1, n), dense, k), np.linspace(0, 1, m), indexing="ij")
        X, N = L.at(T, V)
        self.lay(self.heap("leather"), X, N, np.full(X.shape[:2], 9.0), np.stack([T, V], -1))

    def upper(self):
        L, leather, thread = self.last, self.heap("leather"), self.heap("thread")
        self.front(15.6, (16.8, 18.0, 24.4, 25.6), 9.5)
        lines = []
        for s in (1, -1):
            inner = s < 0
            end = lambda t: 1.0 + t if inner else t  # the back of the heel, counted from this side
            v = np.array([0, 0.2, 0.42, 0.64, 0.84, 1.0])
            front = np.stack([[float(L.where(f, k, inner)) for f, k in zip(np.array([19.5, 20.05, 20.25, 20.05, 19.6, 19.0]) + 0.3, v)], v], 1)
            front[-1] = (self.corner[s] + (0.004 * s), 1.0)
            low = np.stack([np.linspace(end(0.0), front[0, 0], 9), np.zeros(9)], 1)
            high = np.stack([np.linspace(end(0.0), front[-1, 0], 9), np.ones(9)], 1)
            lines.append(_sewn(L, low, high, [(end(0.0), 0), (end(0.0), 1)], front, "R", 0.12, 0.0, self.step, (0.20, 0.40)))
            # the lace band
            k = (1 - np.cos(np.linspace(0, np.pi, 27))) / 2  # closer together towards the ends, which are round
            edge = self.corner[s] + (self.back[s] - self.corner[s]) * k
            far = np.r_[0, np.cumsum(np.linalg.norm(np.diff(L.at(edge, 1.0)[0], axis=0), axis=1))]
            tip_ = lambda d, r: (1 - (1 - (d / r).clip(0, 1)) ** 2.4) ** (1 / 2.4)
            broad = 1.95 * np.minimum(0.24 + 0.76 * tip_(far, 1.5), 0.30 + 0.70 * tip_(far[-1] - far, 1.3))
            low2 = np.stack([edge, 1 - broad / L.height_at(edge)], 1)
            high2 = np.stack([edge, np.ones(len(k))], 1)
            X, N, near, tv, seams = _sewn(L, low2, high2, [low2[0], high2[0]], [low2[-1], high2[-1]], "lLR", 0.12, 0.12, min(self.step, 0.11), (0.19, 0.36))
            seams = seams + self.beside(X, N, 0.24)
            self.pairs = 6
            place = 0.72 + (far[-1] - 1.75) * np.arange(self.pairs) / (self.pairs - 1)
            te = np.interp(place, far, edge)
            hole, out = L.at(te, 1 - 0.92 / L.height_at(te), 0.24)
            self.holes = getattr(self, "holes", {})
            self.holes[s] = (te, hole, out)
            if self.detail >= 0.5:
                pv, pn, pf = _punch(X, N, hole, 0.20)
                more = len(pv) - X.shape[0] * X.shape[1]
                self.lay(leather, pv, pn, np.r_[near.ravel(), np.full(more, 0.05)], None, pf)
                for h, o in zip(hole, out):
                    self.disc("dark", h - o * 0.105, o, 0.215)
            else:
                self.lay(leather, X, N, near, tv)
                for h, o in zip(hole, out):
                    self.disc("dark", h + o * 0.012, o, 0.2)
            lines.append((X, N, near, tv, seams))
        # the piece at the heel
        w = lambda v: np.interp(v, [0, 0.35, 0.7, 1.0], [3.5, 2.7, 2.0, 1.75]) / L.turn
        v = np.linspace(0, 1, 7)
        heel = _sewn(L, [(-w(0), 0), (0, 0), (w(0), 0)], [(-w(1), 1), (0, 1), (w(1), 1)], np.stack([-w(v), v], 1), np.stack([w(v), v], 1), "LR", 0.12, 0.12, self.step, (0.20, 0.38))
        lines.append(heel)
        v0 = np.array([0.80, 0.80])
        tab = _sewn(L, [(-w(0.8) * 0.86, 0.80), (0, 0.775), (w(0.8) * 0.86, 0.80)], [(-w(1) * 0.86, 1), (0, 1), (w(1) * 0.86, 1)], [(-w(0.8) * 0.86, 0.80), (-w(1) * 0.86, 1)], [(w(0.8) * 0.86, 0.80), (w(1) * 0.86, 1)], "lLR", 0.09, 0.235, self.step, (0.17,))
        for i, (X, N, near, tv, seams) in enumerate(lines + [tab]):
            if i not in (1, 3):  # the lace bands are laid already
                self.lay(self.heap("accent") if i == len(lines) else leather, X, N, near, tv)
            for p, n_ in seams:
                q = _by_length(np.c_[p, n_], 0.05)
                thread.add(*_threads_along(q[:, :3], q[:, 3:], 0.25, 0.085, 0.024, 0.036))
        # the pressed line below the collar carries a row of its own
        for s in (1, -1):
            t = np.linspace(w(0.75) * 1.05, self.back[1] - 0.030, 90) if s > 0 else np.linspace(1 - w(0.75) * 1.05, self.back[-1] + 0.030, 90)
            p, n_ = L.at(t, 1 - 2.05 / L.height_at(t), 0.125)
            thread.add(*_threads_along(p, n_, 0.25, 0.085, 0.024, 0.036))

    def beside(self, X, N, far):
        """A stitch line beside the upper border of a net, which is folded and not cut."""
        e = np.linalg.norm(X - X[-1:], axis=2)
        r = []
        for j in range(X.shape[1]):
            d = e[::-1, j]
            r.append([np.interp(far, d, a[::-1, j, i]) for a in (X, N) for i in range(3)])
        r = np.array(r)
        k = slice(6, len(r) - 6)
        return [(r[k, :3], r[k, 3:])]

    def lay(self, heap, X, N, near, tv=None, faces=None):
        """Puts a net of leather on the heap with its marks: bare edge, dirt, folds."""
        L = self.last
        p = X.reshape(-1, 3)
        n = N.reshape(-1, 3)
        if faces is None:
            faces = _facing(p, _quads(*X.shape[:2]), n)
        d = np.asarray(near).ravel()
        fold = np.zeros(len(p))
        if tv is not None:
            a, b = (tv[..., 0].ravel() % 1) * L.table.shape[0], tv[..., 1].ravel().clip(0, 1) * (L.table.shape[1] - 1)
            fold = self.fold[np.round(a).astype(int) % L.table.shape[0], np.round(b).astype(int)].clip(0, 1)
        heap.add(p, faces, np.stack([1 - _ease(d, 0.012, 0.060), self.soil(p) + 0.35 * np.exp(-(d / 0.07) ** 2), fold], 1))

    def disc(self, name, c, up, r, n=16):
        a = _unit(np.cross(up, [0.3, 1.0, 0.2]))
        b = np.cross(up, a)
        k = np.arange(n) * 2 * np.pi / n
        v = np.r_[[c], c + (np.cos(k)[:, None] * a + np.sin(k)[:, None] * b) * r]
        i = np.arange(n)
        f = np.stack([np.zeros(n, int), i + 1, (i + 1) % n + 1, np.full(n, -1)], 1)
        self.heap(name).add(v, _facing(v, f, np.broadcast_to(up, v.shape)))

    def lining(self):
        """The top line folds over and goes down inside: thick and soft round the ankle, thin beside the laces."""
        L = self.last
        n = int(700 * max(0.25, min(1, self.detail)))
        t = np.arange(n) / n
        f = L.at(t, np.ones(n))[0][:, 0]
        round_heel = np.minimum(t, 1 - t) * L.turn
        ring = 1 - _ease(f, 9.6, 12.3)
        band = _ease(f, 11.6, 12.4) * (1 - _ease(f, 19.1, 19.5))
        outer = 0.105 + band * 0.125 - 0.10 * _ease(f, 19.2, 19.6) + 0.12 * _ease(round_heel, 1.80, 1.66) + 0.085 * _ease(round_heel, 1.56, 1.44)
        inner = -0.12 - 0.62 * ring
        P, N = L.at(t, np.ones(n))
        self.roll(t, P, N, _unit(P - L.at(t, np.full(n, 0.97))[0]), outer, inner, ring)

    def roll(self, t, P, N, up, outer, inner, ring, most=99.0):
        """The border itself: from its outer side over the top (up) and down inside, there at most so deep."""
        L, n = self.last, len(t)
        r, c = (outer - inner) / 2, (outer + inner) / 2
        a = np.linspace(0, np.pi, 11)
        rows = [P + N * (c + r * np.cos(k))[:, None] + up * (r * np.sin(k) * (0.80 + 0.25 * ring))[:, None] for k in a]
        ways = [N * np.cos(k) + up * np.sin(k) for k in a]
        tall = L.height_at(t)
        for deep in (0.25, 0.6, 1.1, 1.8, 2.8, 4.0, 5.4):
            v = 1 - (np.minimum(deep, most) / tall).clip(0, 0.92)
            q, m = L.at(t, v, inner * (1 - 0.35 * _ease(deep, 1.0, 4.0)))
            rows.append(q)
            ways.append(-m)
        X, W = np.stack(rows), np.stack(ways)
        faces = _quads(len(rows), n, round_n=True)
        k = 8  # the fold itself is leather, what follows is cloth
        first = X[:k + 1].reshape(-1, 3)
        self.heap("leather").add(first, _facing(first, _quads(k + 1, n, round_n=True), W[:k + 1].reshape(-1, 3)), (0, 0.05, 0))
        rest = X[k:].reshape(-1, 3)
        self.heap("lining").add(rest, _facing(rest, _quads(len(rows) - k, n, round_n=True), W[k:].reshape(-1, 3)), (0, 0.1, 0))
        # the floor inside
        k = L.t[::max(1, len(L.t) // 120)]
        edge = np.c_[np.stack([np.interp(k, L.t, (L.out - L.outward * 0.75)[:, i]) for i in (0, 1)], 1), np.interp(k, L.t, L.foot + (L.side - L.side[0]) * L.said.get("follow", 0)) + L.said["sole"]]
        mid = np.c_[edge[:, 0], np.interp(edge[:, 0], [0, 8, 14, 21, 29], [0, 0.3, 0.5, -0.2, -1.0]), edge[:, 2]]
        v = np.r_[edge, mid]
        self.heap("lining").add(v, _facing(v, _quads(2, len(k), round_n=True), np.broadcast_to([0, 0, 1.0], v.shape)), (0, 0.5, 0))

    # -- tongue and laces --
    def instep(self, f, u, off):
        """Places over the instep. f: how far forward; u: -1 at the inner lace edge, 1 at the outer one, beyond that down the side of the shoe."""
        L, S = self.last, self.arch
        f, u, off = np.broadcast_arrays(np.asarray(f, float), np.asarray(u, float), np.asarray(off, float))
        get = lambda k: np.stack([np.interp(f, S["f"], S[k][:, i]) for i in range(3)], -1)
        A, B, n = get("outer"), get("inner"), _unit(get("n"))
        c, e = (A + B) / 2, A - B
        g = np.linalg.norm(e, axis=-1)
        e = e / g[..., None]
        R = S["r"]
        q = np.arcsin((g / 2 / R).clip(0, 0.98))
        w = q * u.clip(-1, 1)
        low = c - n * (R * np.cos(q))[..., None]
        way = _unit(n * np.cos(w)[..., None] + e * np.sin(w)[..., None])
        p = low + way * (R + off)[..., None]
        for s in (1, -1):
            on = u * s > 1
            if on.any():
                t = np.interp(f[on], S["f"], S["t"][s])
                v = 1 - (u[on] * s - 1) * g[on] / 2 / L.height_at(t)
                p[on], way[on] = L.at(t, v, off[on])
        return p, way

    def tongue(self):
        L = self.last
        f = np.linspace(11.6, 19.9, 40)
        ts = {s: np.array([float(L.where(k, 1.0, s < 0)) for k in f]) for s in (1, -1)}
        A, B = L.at(ts[1], np.ones(40))[0], L.at(ts[-1], np.ones(40))[0]
        c = (A + B) / 2
        along = _unit(np.gradient(c, axis=0))
        n = _unit(np.cross(along, A - B))
        n = n if n[:, 2].mean() > 0 else -n
        self.arch = dict(f=f, t=ts, outer=A, inner=B, n=n, r=3.7)
        # the tongue runs under the laces and on, up along the leg
        k = np.linspace(20.2, 12.3, 46)
        mid, up = self.instep(k.clip(11.6, 19.9), 0.0, -0.58)
        mid[:, 0] += (k - k.clip(11.6, 19.9))
        way = _unit(mid[-1] - mid[-4])
        a0 = math.atan2(way[2], way[0])
        more, m = [], int(L.said["tongue"] / 0.17)
        p = mid[-1]
        for i in range(m):
            a = a0 + (math.radians(74) - a0) * _ease((i + 1) / m, -0.10, 0.50)
            p = p + 0.17 * np.array([math.cos(a), 0, math.sin(a)])
            more.append(p)
        line = _by_length(np.concatenate([mid, np.array(more)]), 0.17)
        far, R, n = self.flap(line, self.broad, self.bent)
        if not self.labelled:
            return
        e = np.array([0, 1.0, 0])
        # a blank label
        a = np.linspace(-1, 1, 25)
        b = np.linspace(-1, 1, 19)
        i = np.interp(far[-1] - 1.55 + b * 0.82, far, np.arange(len(far)))
        at = lambda A: np.stack([np.interp(i, np.arange(len(far)), A[:, z]) for z in range(3)], 1)
        c, nn, r = at(line), _unit(at(n)), np.interp(i, np.arange(len(far)), R)
        w = a[None] * 1.25 / r[:, None]
        way2 = nn[:, None] * np.cos(w)[..., None] + e * np.sin(w)[..., None]
        near2 = np.minimum((1 - np.abs(a))[None] * 1.25, (1 - np.abs(b))[:, None] * 0.82)
        lift = 0.302 + 0.045 * np.sqrt(1 - (1 - (near2 / 0.05).clip(0, 1)) ** 2) - 0.012 * np.exp(-((near2 - 0.13) / 0.04) ** 2)
        lab = (c - nn * r[:, None])[:, None] + way2 * (r[:, None] + lift)[..., None]
        flat = np.stack(np.broadcast_arrays(a[None] * 1.25, b[:, None] * 0.82, 0.0), -1).reshape(-1, 3)
        self.heap("label").add(lab, _facing(lab.reshape(-1, 3), _quads(19, 25), way2.reshape(-1, 3)), (0, 0, 0), flat)
        for j in (3, 21):
            self.heap("thread").add(*_threads_along(lab[2:-2, j], way2[2:-2, j], 0.2, 0.07, 0.024, 0.02))

    def flap(self, line, half, R):
        """The tongue itself, soft and hollow, along a line of points. half, R: how broad it is to each side and how round, as (places, values)."""
        go = _unit(np.gradient(line, axis=0))
        e = np.array([0, 1.0, 0])
        n = _unit(np.cross(go, e))
        n = n if n[:, 0].mean() + n[:, 2].mean() > 0 else -n
        far = np.r_[0, np.cumsum(np.linalg.norm(np.diff(line, axis=0), axis=1))]
        end = far[-1] - far
        half, R = (np.interp(far, np.minimum(a, far[-1]), b) for a, b in (half, R))
        corner = 1.3
        half = half - corner * (1 - np.sqrt(1 - (1 - (end / corner).clip(0, 1)) ** 2))
        q = np.linspace(-1, 1, 49)
        q = np.sign(q) * (1 - (1 - np.abs(q)) ** 1.35)
        angle = q[None] * (half / R)[:, None]
        way = n[:, None] * np.cos(angle)[..., None] + e * np.sin(angle)[..., None]
        base = (line - n * R[:, None])[:, None] + way * R[:, None, None]
        base = base - go[:, None] * (0.95 * np.abs(q[None]) ** 2.2 * (1 - _ease(end, 0.0, 2.6))[:, None])[..., None]  # its upper edge is an arch
        side = (1 - np.abs(q))[None] * half[:, None]
        near = np.minimum(side, end[:, None] + 0.0)
        thick = 0.13 * np.sqrt(1 - (1 - (near / 0.13).clip(0, 1)) ** 2) + 0.17 * _ease(near, 0.50, 1.35) - 0.020 * np.exp(-((near - 0.48) / 0.07) ** 2)
        top, low = base + way * thick[..., None], base - way * (thick * 0.9)[..., None]
        mark = np.stack([1 - _ease(near, 0.01, 0.05), np.zeros_like(near) + 0.06, np.zeros_like(near)], -1).reshape(-1, 3)
        h = self.heap("leather")
        f_ = _quads(*top.shape[:2])
        h.add(top, _facing(top.reshape(-1, 3), f_, way.reshape(-1, 3)), mark)
        h.add(low, _facing(low.reshape(-1, 3), f_, -way.reshape(-1, 3)), mark)
        for s in (0, 1):  # its own row of stitches, where it can be seen
            rows = np.where(far > far[-1] - 5.2)[0]
            pts = []
            for i in rows:
                d = near[i] if s else near[i][::-1]
                half_ = len(q) // 2 + 1
                if d[:half_].max() > 0.48:
                    j = np.interp(0.48, d[:half_], np.arange(half_))
                    j = j if s else len(q) - 1 - j
                    pts.append([np.interp(j, np.arange(len(q)), a[i, :, z]) for a in (top, way) for z in range(3)])
            if len(pts) > 3:
                g = _by_length(np.array(pts), 0.05)
                self.heap("thread").add(*_threads_along(g[:, :3], g[:, 3:], 0.25, 0.085, 0.024, 0.036))
        return far, R, n

    cord = dict(wide=0.80, thick=0.125, ring=_BAND, pinch=0.44, most=0.21, loose=0.60, tip=(0.29, 0.25), knot=((1.0, 0.66, 0.10, 0.15), (0.72, 0.86, -0.22, 0.15)))
    lift = 0.24  # so high the band with the holes stands on the form
    broad, bent, labelled = ([0, 4, 9, 99], [2.1, 2.7, 3.25, 3.35]), ([0, 6, 99], [3.6, 3.6, 4.1]), True  # the tongue: how broad and how round along its way

    def half(self, f):
        """Half the way from one lace edge to the other."""
        S = self.arch
        return np.linalg.norm(np.stack([np.interp(f, S["f"], (S["outer"] - S["inner"])[:, i]) for i in range(3)], -1), axis=-1) / 2

    _soft = np.hanning(9)[1:-1] / np.hanning(9)[1:-1].sum()

    def run(self, f, u, off, squeeze=(), tail=0.0):
        """A lace along places over the instep, given close together. squeeze: the ends (0, 1) that go through a hole. tail: as much of it is in a sleeve."""
        c = self.cord
        p, up = self.instep(f, u, off)
        q = np.c_[p, up]
        for _ in range(2):  # no corners in a lace
            q[3:-3] = np.stack([np.convolve(q[:, i], self._soft, "valid") for i in range(6)], 1)
        g = _by_length(q, 0.085)
        s = np.r_[0, np.cumsum(np.linalg.norm(np.diff(g[:, :3], axis=0), axis=1))]
        width = np.full(len(g), c["wide"])
        for end in squeeze:  # squeezed flat no longer where it goes through a hole
            width = width * (c["pinch"] + (1 - c["pinch"]) * _ease(s if end == 0 else s[-1] - s, 0.10, 0.75))
        if tail:
            width = width * (c["loose"] / 2 + (1 - c["loose"] / 2) * _ease(s[-1] - s, tail - 0.1, tail + 0.55))
        v, fc, way = _ribbon(g[:, :3], g[:, 3:], width, np.minimum(c["thick"] * (c["wide"] / width) ** 0.8, c["most"]), c["ring"])
        self.heap("lace").add(v, fc, (0, 0.05, 0), way)
        return g

    def cross(self, s, f0, u0, f1, u1, begin, end, middle):
        """From side s to the other one. begin, end: hole or under."""
        on, below = self.on, -0.20  # lying on the lace band; run under it
        a = np.linspace(0, 1, 90)
        w = u0 - (u0 + u1) * a  # on this side more than 0
        h = self.half(np.full(90, (f0 + f1) / 2))
        off = middle + (on - middle) * _ease(np.abs(w), 0.35, 0.98)
        for kind, d, x in ((begin, (u0 - w) * h, w), (end, (u1 + w) * h, -w)):
            if kind == "hole":
                off = np.where(x > 0.5, -0.16 + (off + 0.16) * _ease(d, 0.02, 0.24), off)
            else:
                off = off + (below - off) * _ease(x, 0.42, 0.90)
        return self.run(f0 + (f1 - f0) * a, s * w, off, [i for i, k in enumerate((begin, end)) if k == "hole"])

    def laces(self):
        self.on = self.lift + self.cord["thick"] / 2 + 0.01
        fore = self.fore = {s: self.last.at(self.holes[s][0], np.ones(self.pairs))[0][:, 0] for s in (1, -1)}  # the lace edge beside each hole
        reach = self.reach = {s: 1 + 0.92 / self.half(fore[s]) for s in (1, -1)}
        self.ladder()
        k = self.pairs - 1
        f1 = min(fore[1][k], fore[-1][k]) - 0.55
        for s in (1, -1):
            a = np.linspace(0, 1, 70)
            u = reach[s][k] * (1 - a) + 0.05 * a
            d = (reach[s][k] - u) * self.half(fore[s][k])
            self.run(fore[s][k] + (f1 + 0.05 - fore[s][k]) * _ease(a, 0, 1.15), s * u, np.where(d < 0.5, -0.16 + (self.on + 0.16) * _ease(d, 0.02, 0.24), self.on + 0.10 * _ease(a, 0.35, 1.0)), (0,))
        self.bow(f1)

    def ladder(self):
        """A straight bar over the lowest pair, then the two ends cross all the way up."""
        fore, reach = self.fore, self.reach
        self.cross(1, fore[1][0], reach[1][0], fore[-1][0], reach[-1][0], "hole", "hole", self.on + 0.02)
        for k in range(self.pairs - 1):
            for s in (1, -1):
                f0, f1, u0, u1 = fore[s][k], fore[-s][k + 1], reach[s][k], reach[-s][k + 1]
                over = (0.16 if self.cord["thick"] < 0.2 else self.cord["thick"]) * ((k % 2 == 0) == (s > 0))
                if k == 0:  # from below on both sides
                    cut_ = 1.12
                    a, b = (u0 - cut_) / (u0 + u1), (u0 + cut_) / (u0 + u1)
                    self.cross(s, f0 + (f1 - f0) * a, cut_, f0 + (f1 - f0) * b, cut_, "under", "under", 0.00 + over)
                else:
                    cut_ = 1.30
                    b = (u0 + cut_) / (u0 + u1)
                    self.cross(s, f0, u0, f0 + (f1 - f0) * b + float(self.rng.normal(0, 0.04)), cut_, "hole", "under", 0.10 + over)

    def bow(self, f1):
        """The knot, its two loops and the loose ends."""
        c, heap, soft = self.cord, self.heap("lace"), self._soft
        wide, thick, ring = c["wide"], c["thick"], c["ring"]
        K, up = self.instep(f1, 0.0, 0.34)
        e = _unit(np.array([0.0, 1.0, 0]) - up * up[1])
        b = np.cross(e, up)  # along the tongue
        b = b if b[0] > 0 else -b
        a = np.linspace(0, 2 * np.pi, 44)
        for far, broad, turn, high in c["knot"]:  # one turn round the middle, and what it holds together
            path = np.cos(a)[:, None] * b * (0.40 * far) + np.sin(a)[:, None] * up * (0.30 * far)
            v, fc, way = _ribbon(K + up * 0.06 + path + e * (turn * np.cos(a))[:, None], path, broad, high, ring)
            heap.add(v, fc, (0, 0.05, 0), way)
        for s in (1, -1):  # a loop goes out over the side, hangs, and comes back under itself
            u = np.array([0.04, 0.30, 0.75, 1.30, 1.90, 2.42, 2.66, 2.52, 2.05, 1.45, 0.90, 0.40, 0.04]) * (1.0 if s > 0 else 0.90)
            off = np.array([0.46, 0.66, 0.92, 1.12, 1.16, 0.96, 0.58, 0.27, 0.22, 0.24, 0.30, 0.38, 0.42])
            f = f1 + np.array([0.0, -0.05, -0.12, -0.10, 0.02, 0.16, 0.24, 0.26, 0.20, 0.10, 0.02, 0.0, 0.05]) * (1.6 if s > 0 else 0.8) - 0.30 * (u / 2.6) * s
            q = _through(np.c_[f, u * s, off], 16)
            p, up_ = self.instep(q[:, 0], q[:, 1], q[:, 2])
            for _ in range(3):
                p[4:-4] = np.stack([np.convolve(p[:, i], soft, "valid") for i in range(3)], 1)[1:-1]
            g = _by_length(p, 0.085)
            n = len(g)
            tan = _unit(np.gradient(g, axis=0))
            lie = _unit(b + e * (0.25 * s) + up * (0.35 * np.sin(np.linspace(0, 2 * np.pi, n)))[:, None])  # which way its breadth lies
            broad = wide * (c["loose"] + (1 - c["loose"]) * _ease(np.minimum(np.arange(n), np.arange(n)[::-1]) * 0.085, 0.2, 1.3))
            v, fc, way = _ribbon(g, _unit(np.cross(lie, tan)), broad, thick, ring)
            heap.add(v, fc, (0, 0.05, 0), way)
            # the loose end lies down the side of the shoe
            u = np.array([0.12, 0.45, 0.95, 1.6, 2.2, 2.75]) * s
            f = f1 + np.array([0.25, 0.85, 1.65, 2.3, 2.75, 3.3 + 0.5 * s]) * (1.0 if s > 0 else 0.92)
            q = _by_length(np.c_[_through(np.c_[f, u, [0.44, 0.52, 0.50, 0.44, 0.37, 0.33]], 14)], 0.05)
            g = self.run(q[:, 0], q[:, 1], q[:, 2], (), 1.25)
            tail = g[-16:]
            v, fc, way = _ribbon(tail[:, :3], tail[:, 3:], c["tip"][0], c["tip"][1], _ROUND)
            self.heap("tip").add(v, fc, (0, 0, 0), way)

    # -- below --
    def rim(self, name, form, mark):
        """A strip all round the sole. form: from its upper inner edge over the outside down: (how far out, how high)."""
        L = self.last
        i = np.arange(0, len(L.t), max(1, int(round(1 / max(0.3, min(1, self.detail))))))
        out, way, foot = L.out[i], L.outward[i], L.foot[i]
        o = np.array([k[0] for k in form])[:, None] * np.ones((1, len(i)))
        z = np.stack([np.broadcast_to(np.asarray(k[1], float), len(L.t))[i] for k in form])
        rows = np.stack([np.c_[out + way * a[:, None], foot + b] for a, b in zip(o, z)])
        do, dz = np.gradient(o, axis=0), np.gradient(z, axis=0)
        n = np.concatenate([way[None] * -dz[..., None], do[..., None]], 2)
        mark = np.stack([np.zeros(o.shape), np.asarray(mark, float)[:, None] * (0.7 + 0.8 * self.worn) * np.ones(o.shape), np.ones(o.shape)], -1)
        self.heap(name).add(rows, _facing(rows.reshape(-1, 3), _quads(len(form), len(i), round_n=True), n.reshape(-1, 3)), mark.reshape(-1, 3))
        return out, way, foot

    def plate(self, name, high, far):
        """The underside as one net from side to side. high(forward, side, how far inside its edge): how high it lies there."""
        L = self.last
        o = L.out - L.outward * far
        tip, k = int(np.argmax(o[:, 0])), max(0.25, min(1, self.detail))
        f = o[0, 0] + 0.02 + (o[tip, 0] - o[0, 0] - 0.04) * (1 - np.cos(np.linspace(0, np.pi, int(230 * k)))) / 2
        a, b = (np.interp(f, np.maximum.accumulate(q[:, 0]) + np.arange(len(q)) * 1e-9, q[:, 1]) for q in (np.r_[o[tip:], o[:1]][::-1], o[:tip + 1]))
        x = a[:, None] + (b - a)[:, None] * np.linspace(0, 1, int(96 * k))[None]
        F = np.broadcast_to(f[:, None], x.shape)
        d = np.minimum(np.minimum(x - a[:, None], b[:, None] - x), np.minimum(F - f[0], f[-1] - F))
        v = np.stack([F, x, high(F, x, d) + L.ground(F)], -1)
        self.heap(name).add(v, _facing(v.reshape(-1, 3), _quads(*x.shape), np.broadcast_to([0, 0, -1.0], v.shape).reshape(-1, 3)), (0, 0.35 + 0.8 * self.worn, 1))

    def wall(self):
        """The side of the sole: a white cup with a rounded foot, a groove under its lip and the seam that runs in it."""
        L = self.last
        every = max(1, int(round(1 / max(0.3, min(1, self.detail)) * 1.0)))
        i = np.arange(0, len(L.t), every)
        out, way, foot, H = L.out[i], L.outward[i], L.foot[i], L.side[i]
        form = [(-0.40, 0.11, 0), (-0.32, 0.045, 0), (-0.22, 0.02, 0), (-0.12, 0.045, 0), (-0.045, 0.12, 0), (0.0, 0.25, 0), (0.03, 0.45, 0), (0.075, 0.10, 0.40), (0.105, 0.06, 0.60), (0.120, 0, 0.765), (0.112, 0, 0.778), (0.060, 0, 0.785), (0.045, 0, 0.800), (0.045, 0, 0.838),
                (0.060, 0, 0.850), (0.112, 0, 0.858), (0.120, 0, 0.870), (0.112, 0, 0.940), (0.08, 0, 0.978), (0.02, 0, 0.997), (-0.06, 0, 1.0), (-0.26, 0, 0.99), (-0.60, 0, 0.95)]
        rows = np.stack([np.c_[out + way * o, foot + a + k * H] for o, a, k in form])
        flat = rows.reshape(-1, 3)
        d1 = np.gradient(rows, axis=0)
        d2 = np.roll(rows, -1, 1) - np.roll(rows, 1, 1)
        n = np.cross(d1, d2)
        n = n if (n[8, :, :2] * way).sum() > 0 else -n
        dirt = np.array([0.55, 0.7, 0.75, 0.65, 0.5, 0.36, 0.25, 0.12, 0.08, 0.12, 0.3, 0.42, 0.45, 0.45, 0.42, 0.3, 0.10, 0.05, 0.05, 0.10, 0.3, 0.5, 0.6])
        toe = np.exp(-((L.t[i] - self.tip) / 0.07) ** 2)
        mark = np.stack([np.zeros((len(form), len(i))), dirt[:, None] * (0.55 + 0.9 * self.worn) * (1 + 0.35 * toe[None]), np.zeros((len(form), len(i)))], -1)
        self.heap("wall").add(flat, _facing(flat, _quads(len(form), len(i), round_n=True), n.reshape(-1, 3)), mark.reshape(-1, 3))
        f = out[:, 0]
        climb = _ease(f, 14.6, 19.6) * (1 - _ease(f, 25.6, 29.2)) * (way[:, 1] < 0.35)
        climb = np.convolve(np.r_[climb[-9:], climb, climb[:9]], np.hanning(21)[1:-1] / np.hanning(21).sum(), "valid")
        on = np.flatnonzero(climb > 0.002)
        if len(on) > 4:
            k = np.r_[np.linspace(0, 1, 30)]
            rows, ways = np.zeros((len(k), len(on), 3)), np.zeros((len(k), len(on), 3))
            for j, a in enumerate(on):  # a band along the wall's own section, from under the rim up to its edge
                q = np.array([(o, b + c * H[a]) for o, b, c in form[1:10]])
                far = np.r_[0, np.cumsum(np.hypot(*np.diff(q, axis=0).T))]
                s = climb[a] * 1.72 * (1 - (1 - k) ** 1.6)
                e = np.stack([np.interp(s, far, q[:, i]) for i in (0, 1)], 1)
                d = _unit(np.gradient(np.stack([np.interp(np.linspace(0, 1.9, 60), far, q[:, i]) for i in (0, 1)], 1), axis=0))
                d = np.stack([np.interp(s, np.linspace(0, 1.9, 60), d[:, i]) for i in (0, 1)], 1)
                left = s[-1] - s
                skin = (0.018 + 0.050 * _ease(s, 0.15, 0.55)) * np.sqrt(1 - (1 - (left / 0.065).clip(0, 1)) ** 2) - 0.012 * (left < 0.004) - 0.026 * np.exp(-((((s + 0.02) % 0.29) - 0.145) / 0.034) ** 2) * (s > 0.60) * (left > 0.16)
                e = e + np.stack([d[:, 1], -d[:, 0]], 1) * skin[:, None]
                rows[:, j] = np.c_[out[a] + way[a] * e[:, :1], foot[a] + e[:, 1]]
                ways[:, j] = np.c_[way[a] * d[:, 1:], -d[:, 0]]
            mark = np.stack([np.zeros(rows.shape[:2]), np.linspace(0.45, 0.12, len(k))[:, None] * np.ones((1, len(on))), np.ones(rows.shape[:2])], -1)
            self.heap("gum").add(rows.reshape(-1, 3), _facing(rows.reshape(-1, 3), _quads(*rows.shape[:2]), ways.reshape(-1, 3)), mark.reshape(-1, 3))
        p = np.c_[out + way * 0.050, foot + H * 0.819]
        p = np.r_[p, p[:1]]
        q = np.c_[way, np.zeros(len(i))]
        self.heap("thread").add(*_threads_along(p, np.r_[q, q[:1]], 0.40, 0.11, 0.036, 0.02))

    def tread(self):
        """The rubber under it, all of it cut out of space: a rim, zigzag bars, a smooth bridge under the arch. Worn and dirty where a foot presses."""
        L, gum = self.last, self.heap("gum")
        deep, cut, rng = 0.21 * self.cut, self.cut, self.rng
        press = lambda f, x: (np.exp(-(((f - 18.9) / 3.5) ** 2 + ((x - 0.4) / 9.5) ** 2) ** 1.4), np.exp(-(((f - 2.2) / 5.6) ** 2 + ((x - 0.4) / 6.0) ** 2) ** 1.8))

        def soil(p, low):
            a, b = press(p[..., 0], p[..., 1])
            return (0.08 + 0.90 * a + 0.66 * b + low * (0.55 * cut)).clip(0, 1.2)

        def put(rows, faces, way, low):
            p = rows.reshape(-1, 3).copy()
            low = np.broadcast_to(low, rows.shape[:-1]).reshape(-1)
            mark = np.stack([np.zeros(len(p)), soil(p, low), np.ones(len(p))], 1)
            p[:, 2] += L.ground(p[:, 0])
            gum.add(p, _facing(p, faces, way.reshape(-1, 3)), mark)

        down = np.array([0, 0, -1.0])
        # the ground plate
        n = int(120 * min(1, self.detail) + 20)
        t = np.linspace(0, 1, n * 2, endpoint=False)
        edge = lambda o, t: np.stack([np.interp(t, np.r_[L.t, 1], np.r_[(L.out - L.outward * o)[:, i], (L.out - L.outward * o)[:1, i]]) for i in (0, 1)], 1)
        a = edge(0.35, t)
        mid = np.stack([a[:, 0], np.interp(a[:, 0], [0, 8, 14, 21, 29], [0, 0.4, 0.5, -0.2, -1.0])], 1)
        k = np.linspace(0, 1, 24)[:, None, None]
        q = a[None] * (1 - k) + mid[None] * k
        rows = np.concatenate([q, np.full(q.shape[:2] + (1,), deep)], -1)
        put(rows, _quads(*rows.shape[:2], round_n=True), np.broadcast_to(down, rows.shape), 0.20)
        # the rim, and a second one along the ball of the foot
        n = int(700 * max(0.3, min(1, self.detail)))
        t = np.arange(n) / n
        e = edge(0.0, t)
        w = np.stack([np.interp(t, np.r_[L.t, 1], np.r_[L.outward[:, i], L.outward[:1, i]]) for i in (0, 1)], 1)
        ball = _ease(e[:, 0], 15.5, 18.5) * (1 - _ease(e[:, 0], 27.0, 28.6)) * (w[:, 1] < 0.25)
        ball = np.convolve(np.r_[ball[-12:], ball, ball[:12]], np.ones(25) / 25, "valid")
        for o0, o1, some in ((0.24, 0.90, np.ones(n)), (0.99, 1.42, ball)):
            form = [(o0, 0.12), (o0 + 0.03, 0.035), (o0 + 0.075, 0.004), (o0 + 0.13, 0.0), ((o0 + o1) / 2, 0.0), (o1 - 0.13, 0.0), (o1 - 0.075, 0.006 * cut), (o1 - 0.03, 0.045 * cut), (o1, deep + 0.01)]
            if o0 > 0.5:
                form[0] = (o0, deep + 0.01)
            rows = np.stack([np.c_[e - w * o, h + (deep + 0.03 - h) * (1 - some)] for o, h in form])
            way = np.stack([np.c_[w * (1 if o < (o0 + o1) / 2 - 0.05 else -1 if o > (o0 + o1) / 2 + 0.05 else 0) * (h > 0.02), np.full(n, -0.6)] for o, h in form])
            put(rows, _quads(len(form), n, round_n=True), way, np.array([0.3, 0.15, 0.05, 0, 0, 0, 0.05, 0.2, 0.35])[:, None])
        # where the bars may lie: inside the rims, and not on the bridge
        ball_at = lambda f, x: _ease(f, 15.5, 18.0) * (1 - _ease(f, 26.6, 28.4)) * _ease(-x, 0.5, 1.5)
        bridge = (9.05, 12.25)
        middle = lambda f: np.interp(f, [4, 8.9, 12.3, 16], [0.12, 0.42, 0.45, 0.0])
        point = lambda f: 0.80 * ((f - 6.7) / (bridge[0] - 6.7)).clip(0, 1) ** 0.8

        def room(f, x):
            r = L.far_in(np.stack([f, x], -1).reshape(-1, 2)).reshape(f.shape) - (1.02 + 0.50 * ball_at(f, x))
            r = np.minimum(r, np.where(f > (bridge[0] + bridge[1]) / 2, f - bridge[1] - 1.02, bridge[0] - 0.10 - f))
            return np.where((f < bridge[0]) & (f > 6.5), np.minimum(r, np.abs(x - middle(f)) - point(f) - 0.10), r)

        for f0, f1, pitch, high, wave, broad in ((bridge[1] + 1.0, 29.6, 0.655, 0.43, 2.45, 0.465), (0.4, bridge[0], 0.372, 0.20, 1.20, 0.250)):
            x = np.arange(-6.2, 6.2, wave / 26 / max(0.35, min(1, self.detail)))
            for i, y in enumerate(np.arange(f0 - 1.0, f1 + 0.5, pitch)):
                f = y + high * 2 / np.pi * np.arcsin(0.965 * np.sin(2 * np.pi * (x + 0.35) / wave)) + 0.012 * np.sin(x * 1.7 + i)
                free = room(f, x)
                on = free > 0
                if not on.any():
                    continue
                change = np.flatnonzero(np.diff(np.r_[False, on, False].astype(int)))
                full = broad + (pitch - broad) * 0.40 * (1 - cut)  # shallow grooves are narrow ones
                for a, b in zip(change[::2], change[1::2]):  # each run of the bar that lies inside
                    if (b - a) * (x[1] - x[0]) < 0.30 * wave:  # no stubs
                        continue
                    xs, fs = x[a:b], f[a:b]
                    grow = lambda j, o: (free[j] / (free[j] - free[o])) if 0 <= o < len(x) else 0.0
                    e0, e1 = grow(a, a - 1), grow(b - 1, b)
                    xs = np.r_[xs[0] - e0 * (x[1] - x[0]), xs, xs[-1] + e1 * (x[1] - x[0])]
                    fs = np.r_[fs[0] + e0 * (f[a - 1] - f[a] if a > 0 else 0), fs, fs[-1] + e1 * (f[b] - f[b - 1] if b < len(x) else 0)]
                    n = len(xs)
                    ball_, heel_ = press(fs, xs)
                    gone = (0.10 + 0.80 * ball_ + 0.98 * heel_) * (0.45 + 1.6 * self.worn)
                    top = deep * gone.clip(0, 0.93)
                    d = np.minimum(np.r_[0, np.cumsum(np.hypot(np.diff(xs), np.diff(fs)))], np.r_[0, np.cumsum(np.hypot(np.diff(xs), np.diff(fs))[::-1])][::-1])
                    cap = np.sqrt(1 - (1 - (d / 0.055).clip(0, 1)) ** 2)
                    form = [(-0.50, 1.02), (-0.455, 0.42), (-0.42, 0.13), (-0.355, 0.015), (-0.27, 0.0), (0.27, 0.0), (0.355, 0.015), (0.42, 0.13), (0.455, 0.42), (0.50, 1.02)]
                    rows = np.stack([np.stack([fs + full * o, xs, top + (deep - top) * (1 - (1 - h) * cap)], -1) for o, h in form])
                    way = np.stack([np.stack([np.full(n, np.sign(o) * (h > 0.05)), np.zeros(n), np.full(n, -0.5)], -1) for o, h in form])
                    put(rows, _quads(len(form), n), way, np.array([0.32, 0.22, 0.10, 0.0, 0, 0, 0.0, 0.10, 0.22, 0.32])[:, None])
        # the bridge: a plate with two framed fields and a bar that runs to a point at the heel
        n, m = (int(150 * max(0.3, min(1, self.detail))), int(72 * max(0.3, min(1, self.detail))))
        f = np.linspace(bridge[0], bridge[1] + 0.92, m)
        fine = np.linspace(-6, 6, 700)
        inside = np.stack([L.far_in(np.stack([np.full(700, k), fine], 1)) for k in f]) - 0.98
        lo = np.array([fine[np.argmax(r > 0)] for r in inside])
        hi = np.array([fine[699 - np.argmax(r[::-1] > 0)] for r in inside])
        s = np.linspace(0, 1, n)[None]
        x = lo[:, None] * (1 - s) + hi[:, None] * s
        F = np.broadcast_to(f[:, None], x.shape)
        c = np.abs(x - middle(F))
        side = np.minimum(np.minimum(x - lo[:, None], hi[:, None] - x), np.minimum(np.where(c < 0.80, 9.0, F - f[0]), f[-1] - F))
        below = _ease(bridge[1] - F, 0.0, 0.10)  # the band in front of it stays smooth
        h = 0.045 * cut + (deep - 0.045 * cut) * (1 - _ease(side, 0.0, 0.07))
        slot = _ease(c, 0.42, 0.50) * (1 - _ease(c, 0.72, 0.80)) * below * _ease(F - f[0], 0.10, 0.20)
        pad = _ease(c, 1.02, 1.08) * _ease(side, 0.16, 0.22) * below * _ease(bridge[1] - 0.12 - F, 0.0, 0.07)
        frame = pad * (1 - _ease(np.minimum(np.minimum(c - 1.02, side - 0.16), bridge[1] - 0.12 - F), 0.12, 0.18))
        h = h + cut * (0.105 * slot - 0.030 * pad + 0.055 * frame - 0.030 * (1 - _ease(c, 0.36, 0.44) * _ease(F - f[0], 0.10, 0.20)) * (c < 0.80) * below)
        put(np.stack([F, x, h], -1), _quads(m, n), np.broadcast_to(down, x.shape + (3,)), 0.42 + 0.60 * slot + 0.25 * frame)
        m, n = 40, 44
        f = np.linspace(6.72, bridge[0] + 0.005, m)
        s = np.linspace(-1, 1, n)[None]
        x = middle(f)[:, None] + s * np.maximum(point(f), 0.01)[:, None]
        F = np.broadcast_to(f[:, None], x.shape)
        side = np.minimum((1 - np.abs(s)) * point(f)[:, None], (F - 6.72) * 0.35)
        h = 0.015 * cut + (deep - 0.015 * cut) * (1 - _ease(side, 0.0, 0.055))
        put(np.stack([F, x, h], -1), _quads(m, n), np.broadcast_to(down, x.shape + (3,)), 0.05)
        # grit caught in the grooves
        for _ in range(int(26 * min(1, self.detail) * (0.4 + 2.4 * self.worn) * cut)):
            f, x = rng.uniform(13, 28), rng.uniform(-5, 4)
            if room(np.array([f]), np.array([x]))[0] < 0.1:
                continue
            r = rng.uniform(0.035, 0.085) * cut
            a, b = np.meshgrid(np.linspace(0, np.pi, 7), np.arange(9) * 2 * np.pi / 9, indexing="ij")
            ball_ = np.stack([np.sin(a) * np.cos(b), np.sin(a) * np.sin(b), np.cos(a)], -1)
            v = ball_ * (r * (1 + 0.35 * rng.normal(0, 0.6, a.shape).clip(-1, 1)))[..., None] * rng.uniform(0.7, 1.2, 3) + [f, x, deep - r * 0.5 + L.ground(f)]
            self.heap("grit").add(v, _facing(v.reshape(-1, 3), _quads(7, 9, round_n=True), ball_.reshape(-1, 3)))

    def sock(self, above, low=4.0, top=9.2):
        """A knitted tube from inside the shoe up the leg."""
        z = np.linspace(low, top + above, 70)
        at = lambda *k: np.interp(z, [4.0, 6.0, 8.0, 9.5, 11.5, 14.0, 18.2], k)
        mid, deep, half = at(7.0, 6.95, 6.95, 7.0, 7.15, 7.35, 7.6), at(5.2, 5.05, 4.78, 4.62, 4.42, 4.36, 4.5), at(2.7, 2.85, 3.18, 3.60, 3.55, 3.55, 3.8)  # goes round an ankle of 24 cm
        k = np.ones(5) / 5
        mid, deep, half = (np.convolve(np.r_[a[:1], a[:1], a, a[-1:], a[-1:]], k, "valid") for a in (mid, deep, half))
        a = np.arange(120) * 2 * np.pi / 120
        crumple = 0.035 * np.sin(z * 2.9)[:, None] * (1 + 0.8 * np.cos(a * 2 + z[:, None] * 0.7)) * _ease(z, 8.5, 10.0)[:, None] * (1 - _ease(z, 13.5, 16.0))[:, None]
        r = 1 + crumple / 3.6
        v = np.stack([mid[:, None] + deep[:, None] * np.cos(a) * r, half[:, None] * np.sin(a) * r, np.broadcast_to(z[:, None], (70, 120))], -1)
        n = np.stack([np.broadcast_to(np.cos(a), (70, 120)), np.broadcast_to(np.sin(a), (70, 120)), np.zeros((70, 120))], -1)
        way = np.stack([np.broadcast_to(a * 3.8, (70, 120)), np.broadcast_to(z[:, None], (70, 120)), np.zeros((70, 120))], -1)
        self.heap("sock").add(v, _facing(v.reshape(-1, 3), _quads(70, 120, round_n=True), n.reshape(-1, 3)), (0, 0, 0), way.reshape(-1, 3))


class _Boot(_Shoe):
    """A laced boot: a shaft, rings and hooks for a round cord, a welt with its seam, and blocks of rubber under it."""

    cord = dict(wide=0.38, thick=0.34, ring=_ROUND, pinch=0.86, most=0.36, loose=1.0, tip=(0.36, 0.34), knot=((1.0, 0.38, 0.20, 0.34), (1.0, 0.38, -0.20, 0.34)))
    lift, pairs, hooks = 0.27, 5, 3

    def __init__(self, *k):
        super().__init__(*k)
        L = self.last
        self.corner = {1: float(L.where(19.95, 1.0)), -1: float(L.where(19.95, 1.0, True))}
        nt, z = len(L.t), L.table[:, -1, 2]
        for s in (1, -1):  # the laced edge ends where it is 15.5 high
            a, b = (int(L.stations[6] * nt), int(L.stations[3] * nt)) if s > 0 else (int(L.stations[-6] * nt), int(L.stations[-3] * nt))
            rows = np.arange(a, b, -s)
            self.back[s] = float(L.t[rows[np.argmax(z[rows] > 15.5)]])

    def soil(self, p, v=None):
        low = p[..., 2] - self.last.ground(p[..., 0]) - np.interp(p[..., 0], *np.array(self.last.said["wall"], float).T)
        return (0.85 * np.exp(-low.clip(0) / 0.55)).clip(0, 1)

    def shape(self):
        """Folds over the toes and slanting ones where the ankle bends, and a collar in two soft rolls."""
        L, rng = self.last, self.rng
        p = L.table
        f, x, z = p[..., 0], p[..., 1], p[..., 2]
        up = np.linspace(0, 1, p.shape[1])[None] * L.tall[:, None]
        far = L.tall[:, None] - up
        self.fold = np.zeros(f.shape)
        by = 0.75 * self.toe_folds(f, x, up, 21.3, 1.05, 4, 1.9)
        for s in (1, -1):
            for k in range(5):
                line = 8.7 + k * 1.2 + rng.normal(0, 0.15) + (0.10 + 0.06 * k) * (12.5 - f) + 0.17 * np.sin(f * rng.uniform(0.8, 1.2) + rng.uniform(0, 6)) + 0.05 * np.sin(f * 3.1 + k)
                d = (z - line) / 0.30
                some = _ease(x * s, 1.0, 2.6) * np.exp(-((f - rng.uniform(8.4, 11.2)) / rng.uniform(2.2, 3.4)) ** 2) * rng.uniform(0.55, 1.0) * _ease(far, 2.6, 3.8)
                by += (-0.20 * np.exp(-np.abs(d) ** 1.5) + 0.12 * np.exp(-((d - 1.9) / 1.3) ** 2) + 0.09 * np.exp(-((d + 1.9) / 1.3) ** 2)) * some * (0.5 + 1.8 * self.worn)
                self.fold += 0.7 * np.exp(-np.abs(d / 0.5) ** 1.5) * some
        for k in range(3):  # and over the heel
            d = (z - 9.7 - 1.05 * k - 0.05 * x ** 2 - 0.05 * np.sin(x * 3 + k)) / 0.20
            some = (1 - _ease(f, 2.6, 4.6)) * (0.9 - 0.2 * k)
            by += (-0.09 * np.exp(-np.abs(d) ** 1.5) + 0.05 * np.exp(-((d - 1.8) / 1.2) ** 2)) * some * (0.5 + 1.8 * self.worn)
            self.fold += 0.4 * np.exp(-np.abs(d / 0.6) ** 1.5) * some
        by += 0.05 * np.sin(f * 0.9 + 1.0) * np.sin(up * 1.1 + x) * _ease(up, 0.6, 2.0) * _ease(far, 0.6, 2.0)
        nt = len(L.t)
        step = np.linalg.norm(np.roll(p[:, -1], -1, 0) - p[:, -1], axis=1)
        a, b = int(self.back[1] * nt), int(self.back[-1] * nt)
        self.ring = np.zeros(nt)  # round the leg and not beside the laces
        self.ring[:a + 1] = _ease(np.r_[0, np.cumsum(step[:a][::-1])][::-1], 1.2, 2.8)
        self.ring[b:] = _ease(np.r_[0, np.cumsum(step[b:-1])], 1.2, 2.8)
        g = lambda at, wide: np.exp(-((far - at) / wide) ** 2)
        by += self.ring[:, None] * (0.20 * g(0.72, 0.50) + 0.19 * g(1.88, 0.50) - 0.06 * g(1.29, 0.10) - 0.08 * g(2.62, 0.14))
        L.push(by)
        self.beside_laces()

    def beside_laces(self):
        """For both laced edges: which places lie how far beside them, measured on the leather."""
        L, n, step = self.last, 64, 0.3
        self.edges = {}
        for s in (1, -1):
            k = np.linspace(self.corner[s], self.back[s], 400)
            far = np.r_[0, np.cumsum(np.linalg.norm(np.diff(L.at(k, np.ones(400))[0], axis=0), axis=1))]
            t = np.interp(np.linspace(0, far[-1], n), far, k)
            P, N = L.at(t, np.ones(n))
            into = _unit(np.cross(N, _unit(np.gradient(P, axis=0))))
            into = into if ((L.at(t, np.full(n, 0.97))[0] - P) * into).sum() > 0 else -into
            T, V = [t], [np.ones(n)]
            for _ in range(22):
                t, v = L.near(P + into * step)
                Q, N = L.at(t, v)
                go = Q - P
                into, P = _unit(go - N * (go * N).sum(1, keepdims=True)), Q
                T.append(t)
                V.append(v)
            self.edges[s] = dict(long=far[-1], t=np.stack(T, 1), v=np.stack(V, 1), step=step)

    def aside(self, s, far, d):
        """Places (t, v): so far along the laced edge from its lower end, and d beside it."""
        E = self.edges[s]
        far, d = np.broadcast_arrays(np.asarray(far, float), np.asarray(d, float))
        m, n = E["t"].shape
        a, b = (far / E["long"]).clip(0, 1) * (m - 1), (d / E["step"]).clip(0, n - 1)
        i, j = np.minimum(a.astype(int), m - 2), np.minimum(b.astype(int), n - 2)
        x, y = a - i, b - j
        return tuple((A[i, j] * (1 - x) + A[i + 1, j] * x) * (1 - y) + (A[i, j + 1] * (1 - x) + A[i + 1, j + 1] * x) * y for A in (E["t"], E["v"]))

    def upper(self):
        L, leather, thread = self.last, self.heap("leather"), self.heap("thread")
        step = self.step * 1.15
        self.front(14.6, (19.8, 20.8, 25.0, 26.2), 10.5)
        pieces = []
        for s in (1, -1):  # the quarters, from the heel to the laces
            end = lambda t: 1.0 + t if s < 0 else t
            v = np.array([0, 0.2, 0.42, 0.64, 0.84, 1.0])
            front = np.stack([[float(L.where(f, k, s < 0)) for f, k in zip((16.2, 16.9, 17.8, 18.9, 19.9, 20.0), v)], v], 1)
            front[-1] = (self.corner[s] + 0.004 * s, 1.0)
            low, high = (np.stack([np.linspace(end(0.0), front[i, 0], 9), np.full(9, j)], 1) for i, j in ((0, 0.0), (-1, 1.0)))
            pieces.append(_sewn(L, low, high, [(end(0.0), 0), (end(0.0), 1)], front, "R", 0.13, 0.0, step, (0.20, 0.42)))
        # the cap over the toes: all that lies before a line across them
        t, v = np.linspace(float(L.where(23.2, 0)), float(L.where(23.2, 0, True)), 500), np.linspace(0, 1, 160)
        q = L.at(*np.meshgrid(t, v, indexing="ij"))[0]
        past = q[..., 0] - (25.75 - 0.014 * (q[..., 1] + 0.9) ** 2)
        on = past[:, 0] > 0
        t, past = t[on], past[on]
        j = np.argmax(past < 0, axis=1)
        i = np.arange(len(t))
        v = v[j - 1] + (v[j] - v[j - 1]) * past[i, j - 1] / (past[i, j - 1] - past[i, j])
        a, b = np.argmax(v > 0.30), len(v) - 1 - np.argmax(v[::-1] > 0.30)
        line = np.stack([t, v], 1)
        down = [p - (q - p) * p[1] / (q[1] - p[1]) for p, q in ((line[0], line[8]), (line[-1], line[-9]))]  # on down to the sole as it came
        thin = lambda q, n: q[np.linspace(0, len(q) - 1, min(n, len(q))).astype(int)]
        pieces.append(_sewn(L, [down[0], (t[len(t) // 2], 0), down[1]], thin(line[a:b + 1], 30), thin(np.r_[down[:1], line[:a + 1]], 5), thin(np.r_[down[1:], line[b:][::-1]], 5), "hLR", 0.13, 0.0, self.step, (0.20, 0.42)))
        # the piece round the heel, and a strip from it to the top
        o, i = float(L.where(9.0, 0)), float(L.where(9.0, 0, True)) - 1
        at = lambda t, z: (t, float(L.level(t, z)))
        side = lambda t: [(t, 0), at(0.95 * t, 5.0), at(0.83 * t, 6.8)]
        across = lambda w: [(-w(v), v) for v in (0.42, 0.7, 1.0)]
        g = lambda v, cm: 0.006 * cm / np.linalg.norm(L.at(0.003, v)[0] - L.at(-0.003, v)[0], axis=-1)
        v = np.linspace(float(L.level(0.0, 7.6)), 1, 9)
        strip = np.array([float(g(k, 1.25)) for k in v])
        pieces.append(_sewn(L, [(-strip[0], v[0]), (0, v[0]), (strip[0], v[0])], [(-strip[-1], 1), (0, 1), (strip[-1], 1)], np.stack([-strip, v], 1), np.stack([strip, v], 1), "LR", 0.12, 0.10, step, (0.18,)))
        pieces.append(_sewn(L, [(i, 0), (0, 0), (o, 0)], [at(0.83 * i, 6.8), at(0.66 * i, 7.9), at(0.36 * i, 8.7), at(0, 9.0), at(0.36 * o, 8.7), at(0.66 * o, 7.9), at(0.83 * o, 6.8)], side(i), side(o), "hLR", 0.13, 0.13, step, (0.20, 0.42)))
        # the collar
        ends = {s: float(self.aside(s, 99, 1.75)[0]) for s in (1, -1)}
        t = np.linspace(ends[-1] - 1, ends[1], 33)
        low = np.stack([t, 1 - 2.62 / L.height_at(t)], 1)
        collar = _sewn(L, low, np.stack([t, np.ones(33)], 1), [low[0], (t[0], 1)], [low[-1], (t[-1], 1)], "l", 0.11, 0.13, step, (0.17,))
        self.lay(self.heap("accent"), *collar[:4])
        seams = collar[4]
        t = np.linspace(t[1], t[-2], 200)
        seams.append(L.at(t, 1 - 1.29 / L.height_at(t), 0.235))
        # the bands beside the laces, with rings below and hooks above
        lies = lambda t, v: 0.13 + 0.12 * _ease(L.at(t, v)[0][..., 2], 13.1, 14.0)
        self.holes, self.place, self.catches = {}, {}, {}
        for s in (1, -1):
            E = self.edges[s]
            far = np.linspace(0, E["long"], 45)
            tip_ = (1 - (1 - (far / 1.6).clip(0, 1)) ** 2.4) ** (1 / 2.4)
            low2, high2 = np.stack(self.aside(s, far, 2.05 * (0.22 + 0.78 * tip_)), 1), np.stack(self.aside(s, far, 0.0), 1)
            X, N, near, tv, more = _sewn(L, low2, high2, [low2[0], high2[0]], [low2[-1], high2[-1]], "lLR", 0.14, lies, min(self.step, 0.12), (0.19, 0.40))
            seams += more + self.beside(X, N, 0.24)
            one = (E["long"] - 1.35) / (self.pairs - 1 + 1.25 + 1.2 * (self.hooks - 1))
            place = np.r_[np.arange(self.pairs), self.pairs + 0.25 + 1.2 * np.arange(self.hooks)] * one + 0.72
            t, v = self.aside(s, place, 0.95)
            at_, out = L.at(t, v, lies(t, v) + 0.14)
            self.place[s] = place / E["long"]
            k = self.pairs
            pv, pn, pf = _punch(X, N, at_[:k], 0.21)
            self.lay(leather, pv, pn, np.r_[near.ravel(), np.full(len(pv) - near.size, 0.05)], None, pf)
            for c, u in zip(at_[:k], out[:k]):
                self.disc("dark", c - u * 0.125, u, 0.23)
                self.eyelet(c, u)
            beyond = L.at(*self.aside(s, place[k:], 1.25))[0]
            self.catches[s] = [self.hook(c, u, b - c) for c, u, b in zip(at_[k:], out[k:], beyond)]
        for piece in pieces:
            self.lay(leather, *piece[:4])
            seams += piece[4]
        for q, n in seams:
            g = _by_length(np.c_[q, n], 0.05)
            thread.add(*_threads_along(g[:, :3], g[:, 3:], 0.27, 0.09, 0.030, 0.036))
        # a loop to pull it on by
        q = _through(np.array([(1.18, 0, 14.6), (0.92, 0, 15.9), (0.86, 0, 17.2), (1.02, 0, 18.1), (1.45, 0, 18.35), (1.80, 0, 17.8), (1.95, 0, 16.6), (2.10, 0, 15.0)]), 10)
        t = _unit(np.gradient(q, axis=0))
        v, f, way = _ribbon(q, np.stack([-t[:, 2], 0 * t[:, 0], t[:, 0]], 1), 1.5, 0.16)
        self.heap("accent").add(v, f, (0, 0.05, 0))
        for y in (-0.55, 0.55):
            thread.add(*_threads_along(q[3:-22] + [-0.085, y, 0], np.stack([-t[3:-22, 2], 0 * t[3:-22, 0], t[3:-22, 0]], 1), 0.27, 0.09, 0.030, 0.036))

    def local(self, c, up, along):
        """A small frame of its own on the leather: gives a function that sets points into it. along: its first axis."""
        a = _unit(along - up * (along @ up))
        b = np.cross(up, a)
        return lambda v: c + v[:, :1] * a + v[:, 1:2] * b + v[:, 2:] * up

    def eyelet(self, c, up):
        a = np.arange(18) * np.pi / 9
        p = np.stack([np.cos(a), np.sin(a)], 1)
        _tiers(self.heap("metal"), p * 0.40, p, [(0.0, -0.02), (0.012, 0.030), (0.06, 0.062), (0.12, 0.060), (0.165, 0.025), (0.185, -0.04), (0.19, -0.16)], self.local(c, up, np.array([1.0, 0.2, 0.1])))

    def hook(self, c, up, along):
        """A hook for the cord: a riveted plate, and a tongue of metal that comes up on the side of the laces and curls away over it."""
        put, metal = self.local(c, up, along), self.heap("metal")
        p, w = _round_plate(0.92, 0.60, 0.28, 5)
        _tiers(metal, p, w, [(0, -0.03), (0, 0.035), (0.02, 0.055), (0.05, 0.06)], put, close=True)
        q = _through(np.array([(-0.10, 0, 0.05), (-0.30, 0, 0.09), (-0.41, 0, 0.24), (-0.38, 0, 0.43), (-0.22, 0, 0.56), (0.02, 0, 0.58), (0.24, 0, 0.545), (0.40, 0, 0.60)]), 6)
        t = _unit(np.gradient(q, axis=0))
        n = len(q)
        v, f, _ = _ribbon(q, np.stack([-t[:, 2], 0 * t[:, 0], t[:, 0]], 1), np.interp(np.arange(n) / (n - 1), [0, 0.25, 0.5, 0.85, 1], [0.50, 0.34, 0.40, 0.50, 0.40]), 0.075)
        metal.add(put(v), f)
        a = np.arange(12) * np.pi / 6
        p = np.stack([np.cos(a), np.sin(a)], 1)
        _tiers(metal, p * 0.13 + [0.16, 0], p, [(0, 0.05), (0.01, 0.085), (0.05, 0.10)], put, close=True)
        return c

    def lining(self):
        L = self.last
        n = int(760 * max(0.25, min(1, self.detail)))
        t = np.arange(n) / n
        P, N = L.at(t, np.ones(n))
        go = _unit(np.roll(P, -1, 0) - np.roll(P, 1, 0))
        up = np.cross(N, go)
        up = _unit(up * np.sign((up * (P - L.at(t, np.full(n, 0.97))[0])).sum(1, keepdims=True)))
        ring = np.interp(t, L.t, self.ring)
        laced = np.where((t > self.back[1]) & (t < self.back[-1]), 1.0, 0.0)
        throat = np.where((t > self.corner[1]) & (t < self.corner[-1]), 1.0, 0.0)
        soft = lambda a, k: np.convolve(np.r_[a[-k:], a, a[:k]], np.ones(2 * k + 1) / (2 * k + 1), "valid")
        outer = soft(np.where(throat > 0, 0.02, np.where(laced > 0, 0.285 + 0.12 * _ease(P[:, 2], 13.1, 14.0), 0.255)), 3)
        self.roll(t, P, N, up, outer, -0.12 - 0.72 * ring, ring, np.interp(P[:, 0], [12.5, 15.0, 17.5], [99.0, 1.8, 0.5]))  # not under the folds, which would touch it

    def tongue(self):
        L, n = self.last, 70
        k = np.linspace(1, 0, n)  # from the top down to the toes
        ts = {s: self.aside(s, k * self.edges[s]["long"], 0.0)[0] for s in (1, -1)}
        A, B = L.at(ts[1], np.ones(n))[0], L.at(ts[-1], np.ones(n))[0]
        c = (A + B) / 2
        far = np.r_[0, np.cumsum(np.linalg.norm(np.diff(c, axis=0), axis=1))]
        f = 19.9 - far[-1] + far
        up = _unit(np.cross(_unit(np.gradient(c, axis=0)), A - B))
        up = up if up[:, 0].mean() > 0 else -up
        self.arch = dict(f=f, t=ts, outer=A, inner=B, n=up, r=3.9)
        self.along = lambda s: np.interp(1 - self.place[s], 1 - k, f)
        to = np.linspace(22.2, f[0], 80)
        mid = self.instep(to.clip(f[0], 19.9), 0.0, -0.52 + 0.20 * _ease(to, 17.8, 19.8))[0]
        over = L.at(np.full(200, self.tip), np.linspace(1, 0.2, 200))[0]
        front = to > 19.9  # there it is sewn in under the leather over the toes
        mid[front, 0] += to[front] - 19.9
        mid[:, 2] += (np.interp(mid[:, 0], over[:, 0], over[:, 2]) - 0.42 - mid[:, 2]) * _ease(mid[:, 0], over[0, 0] - 0.9, over[0, 0] + 0.1)
        way, p, more = _unit(mid[-1] - mid[-5]), mid[-1], []
        a0 = math.atan2(way[2], way[0])
        for i in range(int((L.said["tongue"] + 1.2) / 0.17)):
            a = a0 + (math.radians(80) - a0) * _ease(i * 0.17, 0.0, 1.6)
            p = p + 0.17 * np.array([math.cos(a), 0, math.sin(a)])
            more.append(p)
        self.flap(_by_length(np.concatenate([mid, np.array(more)]), 0.17), ([0, 4, 8, 12, 99], [1.9, 2.4, 3.0, 3.4, 3.5]), ([0, 6, 99], [3.7, 3.9, 4.3]))

    def instep(self, f, u, off):
        f, u, off = np.broadcast_arrays(np.asarray(f, float), np.asarray(u, float), np.asarray(off, float))
        p, way = super().instep(f, u.clip(-1, 1), off)
        S = self.arch
        for s in (1, -1):  # beyond the edge: straight away from it over the leather
            on = u * s > 1
            if on.any():
                far = np.interp(f[on], S["f"], np.linspace(1, 0, len(S["f"]))) * self.edges[s]["long"]
                p[on], way[on] = self.last.at(*self.aside(s, far, (u[on] * s - 1) * self.half(f[on])), off[on])
        return p, way

    def laces(self):
        k, h, thick = self.pairs, self.hooks, self.cord["thick"]
        self.on = self.lift + thick / 2 + 0.01
        all_ = {s: self.along(s) for s in (1, -1)}
        self.fore = {s: all_[s][:k] for s in (1, -1)}
        self.reach = {s: 1 + 0.95 / self.half(self.fore[s]) for s in (1, -1)}
        self.ladder()
        last = {}
        for s in (1, -1):  # from the last ring over to the first hook, round it, and so on
            f0, u0, h0 = self.fore[s][-1], self.reach[s][-1], float(self.half(self.fore[s][-1]))
            q = [(f0, u0, -0.16), (f0 - 0.04, u0 - 0.06 / h0, 0.10), (f0 - 0.12, u0 - 0.26 / h0, self.on + 0.02), (f0 - 0.28, u0 - 0.60 / h0, self.on)]
            q, side, before = [(a, b * s, c) for a, b, c in q], -s, f0 - 0.28
            for i in range(h):
                f, w = all_[side][k + i], float(self.half(all_[side][k + i]))
                r, on = 1 + 0.95 / w, self.on + 0.12 * _ease(i, 0, 1) + 0.05
                q.append(((before + f + 0.40) / 2, 0.0, 0.12 + thick * 1.05 * ((i % 2 == 0) == (s > 0))))
                q += [(f + d, side * (r + a / w), on + z) for d, a, z in ((0.46, -0.75, 0), (0.37, -0.36, 0.02), (0.31, -0.02, 0.03), (0.17, 0.22, 0.03), (-0.03, 0.29, 0.03), (-0.22, 0.20, 0.03), (-0.34, -0.04, 0.03), (-0.40, -0.38, 0.02), (-0.48, -0.75, 0))]
                before, side = f - 0.48, -side
            last[s] = (q, before)
        f1 = min(last[1][1], last[-1][1]) - 0.35
        for s in (1, -1):
            q = _through(np.array(last[s][0] + [(f1 + 0.12, 0.30 * np.sign(last[s][0][-1][1]), 0.32), (f1 + 0.02, 0.02, 0.36)]), 16)
            self.run(q[:, 0], q[:, 1], q[:, 2], (0,))
        self.bow(f1)

    # -- below --
    def under(self, f):
        """How high the rubber's own underside lies: over the blocks in front, rising through the hollow before the heel."""
        H = np.interp(f, *np.array(self.last.said["wall"], float).T)
        back = 1 - _ease(f, 11.8, 15.3)
        return 0.62 + (H - 1.92) * back - 0.62 * (1 - self.cut) * (1 - back)

    def wall(self):
        """A welt with its seam, a middle sole, and the rubber down to its underside."""
        L = self.last
        H, low = L.side, self.under(L.out[:, 0])
        form = [(-0.90, 0.02), (-0.76, 0.10), (-0.64, 0.155), (-0.53, 0.14), (-0.455, 0.05), (-0.42, 0.0), (-0.32, 0.0), (-0.285, -0.012), (-0.25, -0.036), (-0.21, -0.036), (-0.175, -0.012), (-0.14, 0.0), (-0.05, -0.002), (-0.014, -0.02), (0.0, -0.06), (0.0, -0.28), (-0.012, -0.33), (-0.05, -0.35), (-0.13, -0.352)]
        out, way, foot = self.rim("welt", [(o, H + z) for o, z in form], [0.7, 0.7, 0.5, 0.5, 0.8, 0.8, 0.4, 0.5, 0.7, 0.7, 0.5, 0.3, 0.1, 0, 0, 0.1, 0.3, 0.5, 0.6])
        self.rim("rand", [(o, H + z) for o, z in [(-0.14, -0.345), (-0.05, -0.352), (-0.022, -0.375), (-0.014, -0.42), (-0.014, -0.60), (-0.022, -0.645), (-0.05, -0.667), (-0.14, -0.67)]], [0.6, 0.5, 0.3, 0.1, 0.1, 0.3, 0.5, 0.6])
        self.rim("gum", [(-0.14, H - 0.662), (-0.04, H - 0.668), (-0.008, H - 0.69), (0.0, H - 0.74), (0.0, (H - 0.74 + low + 0.10) / 2), (0.0, low + 0.10), (-0.014, low + 0.035), (-0.05, low), (-0.12, low)], [0.6, 0.45, 0.2, 0.1, 0.15, 0.25, 0.35, 0.5, 0.6])
        i = np.arange(0, len(L.t))
        p = np.c_[L.out - L.outward * 0.23, L.foot + H - 0.030]
        self.heap("thread").add(*_threads_along(np.r_[p, p[:1]], np.broadcast_to([0, 0, 1.0], (len(i) + 1, 3)), 0.36, 0.13, 0.045, 0.03))

    def tread(self):
        """Blocks of rubber, every one cut on its own: big ones round the edge, slanting ones between them, a heel that stands by itself."""
        L, gum, rng = self.last, self.heap("gum"), self.rng
        put = lambda v: np.c_[v[:, :2], v[:, 2] + L.ground(v[:, 0])]
        edge = lambda o, t: np.stack([np.interp(t % 1, np.r_[L.t, 1], np.r_[(L.out - L.outward * o)[:, i], (L.out - L.outward * o)[:1, i]]) for i in (0, 1)], 1)
        # the underside, with ribs across the hollow
        n = int(170 * max(0.3, min(1, self.detail)))
        t = np.linspace(0, 1, n * 2, endpoint=False)
        a = edge(0.10, t)
        mid = np.stack([a[:, 0], np.interp(a[:, 0], [0, 8, 14, 21, 30], [0, 0.4, 0.5, -0.1, -1.0])], 1)
        k = np.linspace(0, 1, 20)[:, None, None]
        q = (a[None] * (1 - k) + mid[None] * k).reshape(-1, 2)
        z = self.under(q[:, 0]) - 0.07 * self.cut * _ease(np.sin(q[:, 0] * 2 * np.pi / 0.62), 0.1, 0.6) * _ease(q[:, 0], 11.4, 11.8) * (1 - _ease(q[:, 0], 14.4, 14.8)) * _ease(np.repeat(k.ravel(), n * 2), 0.12, 0.2)
        v = put(np.c_[q, z])
        gum.add(v, _facing(v, _quads(20, n * 2, round_n=True), np.broadcast_to([0, 0, -1.0], v.shape)), (0, 0.45 - 0.18 * (1 - self.cut), 1))
        # the heel
        front = 10.9
        o, i = float(L.where(front, 0)), float(L.where(front, 0, True)) - 1
        side = edge(0.015, np.linspace(i, o, 90))
        s = np.linspace(-1, 1, 11)[1:-1]
        a, b = side[-1], side[0]
        back = np.stack([front - 0.45 * (1 - s ** 2), a[1] + (b[1] - a[1]) * (s + 1) / 2], 1)
        p, w = _round_off(np.r_[side, back], 0.12, 3)
        top = float(self.under(6.0)) + 0.02
        _tiers(gum, p, w, [(0.10, top + 0.02), (0.03, top - 0.012), (0.006, top - 0.045), (0.0, top - 0.10), (0.0, 1.32), (0.016, 1.29), (0.016, 1.25), (0.0, 1.22)] + [(o, h * self.cut) for o, h in ((0.0, 0.70), (0.02, 0.63), (0.07, 0.605))], put, (0, 0.2, 1), out=-1.0, close=True)

        def block(p, worn=0.0, r=0.11):
            g = 0.015 + worn
            _tiers(gum, lambda d: _drawn_in(p, d, r, 3), None, [(o, h * self.cut) for o, h in ((0, 0.72), (0, 0.56), (0.02, 0.30), (0.035, g + 0.085), (0.055, g + 0.030), (0.10, g))], put, (0, 0.10 + 0.35 * rng.random(), 1), out=-1.0, close=True)

        def round_(t0, t1, many, deep):  # a row of them along the edge
            for j in range(many):
                a, b = t0 + (t1 - t0) * (j + 0.13) / many, t0 + (t1 - t0) * (j + 0.87) / many
                d = deep * (1.0 if j % 2 else 0.80)
                c = (a + b) / 2
                inner = np.linspace(c + (b - c) * 0.86, c + (a - c) * 0.86, 4)
                back_ = edge(0.02, np.array([c]))[0, 0]
                block(np.r_[edge(0.004, np.linspace(a, b, 6)), edge(d, inner)], 0.16 * max(0.0, 1 - back_ / 2.5) * (0.4 + 2 * self.worn))

        fine = np.linspace(-6.5, 6.5, 500)

        def free(f, far):  # from where to where a bar may reach
            r = L.far_in(np.stack([np.full(500, f), fine], 1)) > far
            return (fine[np.argmax(r)], fine[499 - np.argmax(r[::-1])]) if r.any() else (0.0, 0.0)

        a, b = float(L.where(16.55, 0)), float(L.where(16.55, 0, True))
        round_(a, b, int(round((b - a) * L.turn / 1.72)), 1.75)
        round_(i * 0.99, o * 0.99, int(round((o - i) * L.turn / 1.80)), 1.65)
        lo, hi = free(15.35, 0.02)
        lo2, hi2 = free(16.1, 0.02)
        for x0, x1, y0, y1 in ((lo, 0.10, lo2, 0.10), (0.50, hi, 0.50, hi2)):  # the step in front of the hollow
            block([(15.20, x0), (16.18, y0), (16.18, y1), (15.20, x1)])
        for f in np.arange(17.3, 27.6, 1.62):
            lo, hi = free(f + 0.2, 2.15)
            m = np.interp(f, [15, 21, 30], [0.4, -0.1, -0.9])
            for end in (lo, hi):
                w = abs(end - m) - 0.17
                if w > 0.55:
                    d, g = np.sign(end - m), m + 0.17 * np.sign(end - m)
                    block([(f + 0.55, g), (f - 0.55, g), (f - 0.55 - 0.38 * w, g + d * w), (f + 0.45 - 0.38 * w, g + d * w)])
        for f in (3.3, 5.15, 7.0, 8.85):
            lo, hi = free(f, 2.05)
            if hi - lo > 0.7:
                block([(f - 0.55, lo), (f + 0.55, lo + 0.08), (f + 0.55, hi - 0.08), (f - 0.55, hi)])


class _Runner(_Shoe):
    """A running shoe: a knitted upper with thin pieces welded on it, on a thick soft sole."""

    cord = dict(_Shoe.cord, wide=0.52, thick=0.17, pinch=0.55, most=0.22, tip=(0.24, 0.21), knot=((0.95, 0.52, 0.08, 0.17), (0.70, 0.66, -0.18, 0.17)))
    lift = 0.17

    def upper(self):
        L, thread = self.last, self.heap("thread")
        T, V = np.meshgrid(np.linspace(0, 1, int(L.turn / self.step / 1.5)), np.linspace(0, 1, int(8.0 / self.step / 1.2)), indexing="ij")
        X, N = L.at(T, V, -0.02)
        self.heap("mesh").add(X, _facing(X.reshape(-1, 3), _quads(*T.shape), N.reshape(-1, 3)), np.stack([0 * T, self.soil(X), 0 * T], -1).reshape(-1, 3), N.reshape(-1, 3))
        over = lambda heap, *k: self.lay(self.heap(heap), *_sewn(L, *k)[:4])
        w = lambda cm: cm / L.turn
        place = lambda f, v, s: (float(L.where(f, v, s < 0)), v)
        # round the toes, round the heel, and down from the laces on each side
        a, b = place(22.6, 0, 1), (float(L.where(23.6, 0, True)), 0)
        k = np.linspace(0, 1, 15)
        arch = np.stack([a[0] + (b[0] - a[0]) * k, 0.10 + 0.40 * np.sin(np.pi * k) ** 0.7], 1)
        over("accent", [a, (self.tip, 0), b], arch, [a, arch[0]], [b, arch[-1]], "hLR", 0.055, 0.0, self.step, (0.15,), 0.010)
        arch = np.array([(-w(8.6), 0.14), (-w(7.0), 0.36), (-w(4.6), 0.52), (-w(2.2), 0.66), (0, 0.72), (w(2.2), 0.66), (w(4.6), 0.52), (w(7.0), 0.36), (w(8.6), 0.14)])
        over("accent", [(-w(9.4), 0), (0, 0), (w(9.4), 0)], arch, [(-w(9.4), 0), arch[0]], [(w(9.4), 0), arch[-1]], "hLR", 0.055, 0.0, self.step, (0.15,), 0.010)
        self.holes, self.pairs = {}, 6
        for s in (1, -1):
            low, high = [place(f, 0, s) for f in (15.9, 13.6, 11.2)], [place(f, 0.80, s) for f in (18.3, 16.4, 14.4)]
            left, right = ([place(f, v, s) for f, v in zip(k, (0, 0.27, 0.54, 0.80))] for k in ((15.9, 16.3, 17.1, 18.3), (11.2, 12.0, 13.0, 14.4)))
            over("accent", low, high, left, right, "LR", 0.055, 0.0, self.step, (0.15,), 0.010)
            k = (1 - np.cos(np.linspace(0, np.pi, 27))) / 2
            edge = self.corner[s] + (self.back[s] - self.corner[s]) * k
            far = np.r_[0, np.cumsum(np.linalg.norm(np.diff(L.at(edge, 1.0)[0], axis=0), axis=1))]
            broad = 1.55 * (0.45 + 0.55 * np.sin(np.pi * k) ** 0.5)
            low, high = np.stack([edge, 1 - broad / L.height_at(edge)], 1), np.stack([edge, np.ones(27)], 1)
            X, N, near, tv, seams = _sewn(L, low, high, [low[0], high[0]], [low[-1], high[-1]], "lLR", 0.10, 0.055, self.step, (0.18,))
            te = np.interp(0.72 + (far[-1] - 1.75) * np.arange(self.pairs) / (self.pairs - 1), far, edge)
            hole, out = L.at(te, 1 - 0.82 / L.height_at(te), 0.155)
            self.holes[s] = (te, hole, out)
            pv, pn, pf = _punch(X, N, hole, 0.17)
            self.lay(self.heap("accent"), pv, pn, np.r_[near.ravel(), np.full(len(pv) - near.size, 0.05)], None, pf)
            for h, o in zip(hole, out):
                self.disc("dark", h - o * 0.09, o, 0.19)
            for p, n_ in seams + self.beside(X, N, 0.22):
                q = _by_length(np.c_[p, n_], 0.05)
                thread.add(*_threads_along(q[:, :3], q[:, 3:], 0.22, 0.07, 0.022, 0.030))

    def lining(self):
        L, n = self.last, int(500 * max(0.25, min(1, self.detail)))
        t = np.arange(n) / n
        P, N = L.at(t, np.ones(n))
        ring = 1 - _ease(P[:, 0], 9.6, 12.3)
        band = np.where((t > self.corner[1]) & (t < self.corner[-1]), 0.0, 1 - ring)
        self.roll(t, P, N, _unit(P - L.at(t, np.full(n, 0.97))[0]), 0.03 + 0.10 * band, -0.12 - 0.62 * ring, ring)

    def wall(self):
        """Soft and thick, fuller above and below than in its waist, with two waves pressed into its side; thin rubber under it."""
        L = self.last
        i = np.arange(0, len(L.t), max(1, int(round(0.8 / max(0.25, min(1, self.detail))))))
        out, way, foot, H = L.out[i], L.outward[i], L.foot[i], L.side[i]
        f = out[:, 0]
        k = np.r_[0, 0.008, 0.025, 0.05, np.linspace(0.08, 0.90, int(12 + 26 * min(1, self.detail))), 0.93, 0.955, 0.975, 0.99, 1.0]
        some = 1 - _ease(f, 15.0, 22.0)
        rows, ways = [], []
        for a in k:
            o = 0.17 * (1 - a) ** 2.2 + 0.12 * np.exp(-((a - 0.80) / 0.16) ** 2) - 0.05 - 0.30 * _ease(a, 0.93, 1.05) ** 2 - 0.10 * (1 - _ease(a, 0.0, 0.03)) + 0.10 * np.exp(-(f / 3.2) ** 2) * (1 - a)
            for at_, deep, broad in ((0.60 + 0.13 * np.sin(f * 0.46 - 0.4), 0.105, 0.030), (0.36 + 0.11 * np.sin(f * 0.46 + 0.5), 0.085, 0.026)):
                o = o - deep * some * np.exp(-np.abs((a - at_) / broad) ** 1.6)
            rows.append(np.c_[out + way * np.asarray(o)[:, None], foot + 0.30 + (H - 0.30) * a])
        rows.append(np.c_[out - way * 0.60, foot + H - 0.03])
        rows = np.stack(rows)
        n = np.cross(np.gradient(rows, axis=0), np.roll(rows, -1, 1) - np.roll(rows, 1, 1))
        n = n if (n[12, :, :2] * way).sum() > 0 else -n
        dirt = np.r_[0.55 * (1 - _ease(k, 0.0, 0.35)) + 0.12 + 0.35 * _ease(k, 0.96, 1.0), 0.6]
        self.heap("wall").add(rows, _facing(rows.reshape(-1, 3), _quads(len(rows), len(i), round_n=True), n.reshape(-1, 3)), np.stack([0 * rows[..., 0], dirt[:, None] * (0.5 + 0.9 * self.worn) * np.ones(rows.shape[:2]), 0 * rows[..., 0]], -1).reshape(-1, 3))
        self.rim("gum", [(-0.20, 0.33), (0.10, 0.32), (0.135, 0.29), (0.140, 0.24), (0.135, 0.09), (0.10, 0.03), (0.03, 0.0), (-0.30, 0.0), (-0.34, 0.06)], [0.6, 0.4, 0.2, 0.1, 0.2, 0.4, 0.5, 0.4, 0.6])

    def tread(self):
        def high(f, x, d):
            cross = np.min([np.abs(f - k - 0.045 * (x + 0.6) ** 2) for k in (14.6, 17.0, 19.3, 21.6, 23.9, 26.2)], axis=0)
            along = np.abs(x - np.interp(f, [0, 8, 14, 21, 29], [0, 0.3, 0.4, -0.3, -1.0]) - 0.25 * np.sin(f * 0.5))
            thin = 0.55 + 0.45 * self.cut
            deep = 1 - _ease(np.minimum(np.where((f > 4.5) & (f < 27.5), along * 0.8, 9.0), cross), 0.16 * thin, 0.24 * thin)
            hollow = _ease(f, 8.8, 9.6) * (1 - _ease(f, 13.0, 13.8)) * _ease(d, 0.9, 1.3)
            small = _ease(np.abs((f * 1.6 + np.abs((x * 1.1) % 1 - 0.5) * 1.4) % 1 - 0.5), 0.30, 0.36) * _ease(d, 0.35, 0.45)
            return 0.05 * self.cut * small * (1 - deep) + 0.26 * np.maximum(deep * self.cut, hollow)

        self.plate("gum", high, 0.28)


class _Oxford(_Shoe):
    """A fine leather shoe: closed lacing, a cap over the toes, a thin sole on a welt, a heel block."""

    cord = dict(_Shoe.cord, wide=0.26, thick=0.20, ring=_ROUND, pinch=0.85, most=0.23, loose=0.9, tip=(0.20, 0.19), knot=((0.60, 0.36, 0.06, 0.20), (0.46, 0.46, -0.10, 0.20)))
    lift, broad, bent, labelled = 0.10, ([0, 4, 9, 99], [1.3, 1.7, 2.2, 2.5]), ([0, 6, 99], [3.1, 3.2, 3.8]), False

    def shape(self):
        L = self.last
        f, x, up = L.table[..., 0], L.table[..., 1], np.linspace(0, 1, L.table.shape[1])[None] * L.tall[:, None]
        self.fold, self.ring = np.zeros(f.shape), np.zeros(len(f))
        L.push(self.toe_folds(f, x, up, 20.6, 0.95, 4, 0.8) * 0.75 + 0.03 * np.sin(f * 0.9 + 1.0) * np.sin(up * 1.3 + x) * _ease(up, 0.6, 2.0) * _ease(L.tall[:, None] - up, 0.6, 2.0))

    def under(self, f):
        return np.maximum(np.interp(f, *np.array(self.last.said["wall"], float).T) - 0.74, 0.02)

    def upper(self):
        L, leather, thread = self.last, self.heap("leather"), self.heap("thread")
        self.front(13.6, (19.4, 20.4, 24.6, 25.6), 8.5)
        seams, pieces = [], []
        for s in (1, -1):  # from the heel to the laces, over the leather of the front
            end = lambda t: 1.0 + t if s < 0 else t
            v = np.array([0, 0.2, 0.42, 0.64, 0.84, 1.0])
            front = np.stack([[float(L.where(f, k, s < 0)) for f, k in zip((14.6, 15.8, 17.3, 18.7, 19.4, 19.4), v)], v], 1)
            front[-1] = (self.corner[s] + 0.004 * s, 1.0)
            low, high = (np.stack([np.linspace(end(0.0), front[i, 0], 9), np.full(9, j)], 1) for i, j in ((0, 0.0), (-1, 1.0)))
            pieces.append(_sewn(L, low, high, [(end(0.0), 0), (end(0.0), 1)], front, "R", 0.10, 0.0, self.step, (0.16, 0.32), 0.012))
        t, v = np.linspace(float(L.where(24.0, 0)), float(L.where(24.0, 0, True)), 400), np.linspace(0, 1, 140)
        q = L.at(*np.meshgrid(t, v, indexing="ij"))[0]
        past = q[..., 0] - (26.0 - 0.010 * (q[..., 1] + 0.7) ** 2)
        on = past[:, 0] > 0
        t, past = t[on], past[on]
        i, j = np.arange(len(t)), np.argmax(past < 0, axis=1)
        v = v[j - 1] + (v[j] - v[j - 1]) * past[i, j - 1] / (past[i, j - 1] - past[i, j])
        a, b = np.argmax(v > 0.30), len(v) - 1 - np.argmax(v[::-1] > 0.30)
        line = np.stack([t, v], 1)
        down = [p - (q - p) * p[1] / (q[1] - p[1]) for p, q in ((line[0], line[8]), (line[-1], line[-9]))]
        thin = lambda q, n: q[np.linspace(0, len(q) - 1, min(n, len(q))).astype(int)]
        pieces.append(_sewn(L, [down[0], (t[len(t) // 2], 0), down[1]], thin(line[a:b + 1], 30), thin(np.r_[down[:1], line[:a + 1]], 5), thin(np.r_[down[1:], line[b:][::-1]], 5), "hLR", 0.10, 0.0, self.step, (0.16, 0.32), 0.012))
        g = lambda v, cm: 0.006 * cm / np.linalg.norm(L.at(0.003, v)[0] - L.at(-0.003, v)[0], axis=-1)
        v = np.linspace(0, 1, 9)
        strip = np.array([float(g(k, 0.85)) for k in v])
        pieces.append(_sewn(L, [(-strip[0], 0), (0, 0), (strip[0], 0)], [(-strip[-1], 1), (0, 1), (strip[-1], 1)], np.stack([-strip, v], 1), np.stack([strip, v], 1), "LR", 0.09, 0.09, self.step, (0.16,), 0.012))
        self.holes, self.pairs = {}, 5
        for s in (1, -1):
            edge = np.linspace(self.corner[s], self.back[s], 60)
            far = np.r_[0, np.cumsum(np.linalg.norm(np.diff(L.at(edge, 1.0)[0], axis=0), axis=1))]
            te = np.interp(0.62 + (far[-1] - 1.35) * np.arange(self.pairs) / (self.pairs - 1), far, edge)
            hole, out = L.at(te, 1 - 0.62 / L.height_at(te), 0.104)
            self.holes[s] = (te, hole, out)
            for h, o in zip(hole, out):
                self.disc("dark", h + o * 0.004, o, 0.13)
            for deep in (1.25, 1.42):  # the seam of the facing
                d = deep * np.minimum(1, (0.35 + 0.65 * _ease(far, 0.0, 1.4)))
                seams.append(L.at(edge, 1 - d / L.height_at(edge), 0.104))
        for t in (np.linspace(strip[-1] * 1.3, self.back[1], 120), np.linspace(1 - strip[-1] * 1.3, self.back[-1], 120)):
            seams.append(L.at(t, 1 - 0.28 / L.height_at(t), 0.104))
        for piece in pieces:
            self.lay(leather, *piece[:4])
            seams += piece[4]
        for q, n in seams:
            q = _by_length(np.c_[q, n], 0.05)
            thread.add(*_threads_along(q[:, :3], q[:, 3:], 0.17, 0.05, 0.016, 0.022))

    def lining(self):
        L, n = self.last, int(500 * max(0.25, min(1, self.detail)))
        t = np.arange(n) / n
        P, N = L.at(t, np.ones(n))
        throat = (t > self.corner[1]) & (t < self.corner[-1])
        self.roll(t, P, N, _unit(P - L.at(t, np.full(n, 0.97))[0]), np.where(throat, 0.01, 0.10), np.full(n, -0.13), np.zeros(n), np.interp(P[:, 0], [12.5, 15.0, 17.5], [99.0, 1.6, 0.5]))

    def wall(self):
        L = self.last
        H = L.side
        self.rim("welt", [(o, H + z) for o, z in [(-0.70, 0.02), (-0.50, 0.10), (-0.42, 0.10), (-0.36, 0.03), (-0.33, 0.0), (-0.27, 0.0), (-0.24, -0.02), (-0.20, -0.02), (-0.17, 0.0), (-0.06, 0.0), (-0.02, -0.015), (0.0, -0.05), (0.0, -0.18), (-0.02, -0.21), (-0.10, -0.22)]], [0.5, 0.4, 0.4, 0.6, 0.6, 0.3, 0.4, 0.4, 0.2, 0.1, 0, 0, 0.1, 0.3, 0.5])
        self.rim("gum", [(o, H + z) for o, z in [(-0.12, -0.215), (-0.05, -0.22), (-0.02, -0.25), (-0.015, -0.30)]] + [(-0.015, H - 0.62), (-0.03, H - 0.69), (-0.08, H - 0.735), (-0.30, H - 0.74)], [0.6, 0.4, 0.2, 0.1, 0.2, 0.4, 0.5, 0.4])
        p = np.c_[L.out - L.outward * 0.22, L.foot + H - 0.014]
        self.heap("thread").add(*_threads_along(np.r_[p, p[:1]], np.broadcast_to([0, 0, 1.0], (len(p) + 1, 3)), 0.24, 0.08, 0.026, 0.02))

    def tread(self):
        L = self.last
        self.plate("gum", lambda f, x, d: self.under(f), 0.22)
        front = 6.9  # the heel: layers of leather, a piece of rubber under them
        a, b = float(L.where(front, 0)), float(L.where(front, 0, True)) - 1
        side = np.stack([np.interp(np.linspace(b, a, 90) % 1, np.r_[L.t, 1], np.r_[(L.out - L.outward * 0.03)[:, i], (L.out - L.outward * 0.03)[:1, i]]) for i in (0, 1)], 1)
        s = np.linspace(-1, 1, 11)[1:-1]
        back = np.stack([front - 0.55 * (1 - s ** 2), side[-1, 1] + (side[0, 1] - side[-1, 1]) * (s + 1) / 2], 1)
        p, w = _round_off(np.r_[side, back], 0.08, 3)
        k = lambda v: np.c_[v[:, :2], v[:, 2] * self.under(v[:, 0]) + L.ground(v[:, 0])]
        _tiers(self.heap("gum"), p, w, [(0.03, 1.01), (0.0, 0.985), (0.0, 0.76), (0.018, 0.750), (0.018, 0.742), (0.003, 0.732), (0.008, 0.52), (0.026, 0.510), (0.026, 0.502), (0.011, 0.492), (0.016, 0.29), (0.036, 0.280), (0.036, 0.268), (0.020, 0.258), (0.022, 0.04), (0.05, 0.0)], k, (0, 0.25, 1), out=-1.0, close=True)


# ---- shoes far away ----
def _far_shoe(kind, length, width, sock, bend, cut=1.0):
    """A shoe in one piece for people down the street, 600 to 1,300 faces: the outline, the edge of the sole, the laces and the colours where they belong.
    Gives points in centimetres, faces, which look each face has, the looks' names, marks."""
    L, said = _Last(kind, length, width, 0.25), _SHOES[kind]
    boot, heeled = kind == "boot", kind in ("boot", "dress shoe")
    V, F, G, names, count = [], [], [], [], [0]

    def add(v, f, way, look):
        v = np.asarray(v, float).reshape(-1, 3)
        if look not in names:
            names.append(look)
        f = _facing(v, f, np.asarray(way, float).reshape(-1, 3))
        V.append(v)
        F.append(np.where(f < 0, -1, f + count[0]))
        G.append(np.full(len(f), names.index(look)))
        count[0] += len(v)

    # places round the shoe, closer together where it is more bent
    d = np.linalg.norm(np.roll(L.outward, -6, 0) - np.roll(L.outward, 6, 0), axis=1)
    dense = 0.55 + d / d.max() * 1.6
    s = np.r_[0, np.cumsum(dense)] / dense.sum()
    n = 52 if boot else 44
    t = np.interp(np.arange(n) / n, s, np.r_[L.t, 1])
    get = lambda A: np.stack([np.interp(t, np.r_[L.t, 1], np.r_[A[:, i], A[:1, i]]) for i in range(A.shape[1])], 1)
    out, way, foot, H = get(L.out), _unit(get(L.outward)), get(L.foot[:, None])[:, 0], get(L.side[:, None])[:, 0]
    # the upper, coloured by where its pieces lie
    v = np.array([0, 0.12, 0.30, 0.50, 0.70, 0.88, 1.0]) if not boot else np.array([0, 0.09, 0.22, 0.37, 0.53, 0.70, 0.86, 1.0])
    T, U = np.meshgrid(t, v)
    P, N = L.at(T, U)
    f = _quads(len(v), n, round_n=True)
    c = P.reshape(-1, 3)[f].mean(1)
    u = U.ravel()[f].mean(1)
    accent = {"runner": (c[:, 0] < 7.5 - 6 * u) | ((c[:, 0] > 23.5) & (u < 0.32)) | (np.abs(c[:, 0] - 13.4 - 3.0 * u) < 1.7), "boot": u > 0.9}.get(kind, np.zeros(len(f), bool))
    for on, look in ((~accent, "mesh" if kind == "runner" else "leather"), (accent, "accent")):
        if on.any():
            add(P, f[on], N, look)
    # its border and the dark inside
    ones = np.ones(n)
    up = _unit(P[-1] - P[-2])
    ring = [(0.0, 0.10, N[-1] + up), (0.30, 0.16, up), (0.55, 0.0, up - N[-1])]
    rows = np.stack([P[-1]] + [P[-1] - N[-1] * a + up * b for a, b, _ in ring])
    add(rows, _quads(4, n, round_n=True), np.stack([N[-1]] + [k[2] for k in ring]), "accent" if boot else "leather" if kind != "runner" else "accent")
    q, m = L.at(t, np.full(n, 0.72))
    add(np.stack([rows[-1], q - m * 0.75]), _quads(2, n, round_n=True), np.stack([-N[-1], -m]), "lining")
    # the sole: its upper edge, its side, its foot, its underside
    low = {"boot": 0.62 + (H - 1.92) * (1 - _ease(out[:, 0], 11.8, 15.3)), "dress shoe": np.maximum(H - 0.74, 0.02)}.get(kind, 0 * H)
    front = low < 0.75
    notch = np.where(np.arange(n) % 2 == 0, 0.62, 0.0) * front if boot else 0 * H
    low = low - 0.62 * (1 - cut) * _ease(out[:, 0], 11.8, 15.3) if boot else low
    line = lambda o, z: np.c_[out + way * np.broadcast_to(np.asarray(o, float), n)[:, None], foot + z]
    flat, side = np.c_[0 * way, ones], np.c_[way, 0 * ones]
    lip = 0.10 if kind.endswith("sneaker") else 0.05
    top = [line(-said.get("inset", 0.5) - 0.25, H - 0.03), line(lip - 0.10, H), line(lip, H - 0.10)]
    below = {"sneaker": [line(0.05, 0.45), line(0.0, 0.22)], "runner": [line(0.0, 0.62 * H), line(0.12, 0.33)], "boot": [line(0.0, H - 0.67)], "dress shoe": [line(0.0, H - 0.24)]}[kind.replace("low ", "")]
    rows = np.stack(top + below)
    add(rows, _quads(len(rows), n, round_n=True), np.stack([flat, flat + side, side] + [side] * len(below)), "welt" if heeled else "wall")
    base = low - (0.0 if not boot else (1 - notch / 0.62) * 0.60 * cut * front)
    rows = np.stack([below[-1], line(0.02, base + 0.10), line(-0.12, base), line(-1.7, low + (0.02 if not boot else 0.0))])
    add(rows, _quads(4, n, round_n=True), np.stack([side, side, -flat + side, -flat]), "gum")
    tip = int(np.argmax(out[:, 0]))
    a, b = np.arange(0, tip + 1), np.r_[0, np.arange(n - 1, tip - 1, -1)]
    k = np.linspace(0, 1, 15)
    edge = rows[-1]
    left, right = (np.stack([np.interp(k, np.linspace(0, 1, len(j)), edge[j, i]) for i in range(3)], 1) for j in (a, b))
    add(np.stack([left, right]), _quads(2, 15), np.broadcast_to([0, 0, -1.0], (2, 15, 3)), "gum")
    if heeled:  # the block under the heel
        front = 10.9 if boot else 6.9
        j = np.linspace(float(L.where(front, 0, True)) - 1, float(L.where(front, 0)), 15) % 1
        o = np.stack([np.interp(j, np.r_[L.t, 1], np.r_[L.out[:, i], L.out[:1, i]]) for i in (0, 1)], 1)
        z = np.interp(np.interp(o[:, 0], *np.array(said["wall"], float).T), [0, 9], [0, 9]) - (1.28 if boot else 0.72)
        g = L.ground(o[:, 0])
        rows = np.stack([np.c_[o, g + z], np.c_[o, g + 0.05]])
        add(rows, _quads(2, 15, round_n=True), np.stack([np.c_[o - o.mean(0), 0 * z]] * 2), "gum")
        add(np.r_[np.c_[o.mean(0)[None], [[0.03]]], np.c_[o, g + 0.05]], np.stack([np.zeros(15, int), np.arange(15) + 1, (np.arange(15) + 1) % 15 + 1, np.full(15, -1)], 1), np.broadcast_to([0, 0, -1.0], (16, 3)), "gum")
    # the lacing: its two edges, the tongue between them, bands beside them, laces over them
    if boot:
        ends = {1: (0.0, 0.0), -1: (0.0, 0.0)}
        rim = L.at(L.t, np.ones(len(L.t)))[0]
        front_ = int(np.argmax(rim[:, 0]))
        ankle = [int(np.argmax(np.where(np.arange(len(rim)) < front_, rim[:, 2] - 9 * (rim[:, 0] < 11.2) - 0.25 * rim[:, 1], -99))), int(np.argmax(np.where(np.arange(len(rim)) > front_, rim[:, 2] - 9 * (rim[:, 0] < 11.2) + 0.25 * rim[:, 1], -99)))]
        toe = [np.argmin(np.abs(rim[:front_, 0] - 19.7)), front_ + np.argmin(np.abs(rim[front_:, 0] - 19.7))]
        ends = {1: (L.t[toe[0]], L.t[ankle[0]]), -1: (L.t[toe[1]], L.t[ankle[1]])}
    else:
        ends = {s: (float(L.where(19.3, 1.0, s < 0)), float(L.where(12.5, 1.0, s < 0))) for s in (1, -1)}
    pairs = {"boot": 8, "dress shoe": 5}.get(kind, 6)
    m = pairs + 2
    E, W, Q = {}, {}, {}
    for s in (1, -1):
        j = np.linspace(*ends[s], 200)
        p = L.at(j, np.ones(200))[0]
        far = np.r_[0, np.cumsum(np.linalg.norm(np.diff(p, axis=0), axis=1))]
        j = np.interp(np.linspace(0, far[-1], m), far, j)
        tall = L.height_at(j)
        E[s], W[s] = L.at(j, np.ones(m), 0.10)
        Q[s] = lambda cm, o, j=j, tall=tall: L.at(j, 1 - cm / tall, o)
    mid = (E[1] + E[-1]) / 2
    go = _unit(np.gradient(mid, axis=0))
    nn = _unit(np.cross(go, E[1] - E[-1]))
    nn = nn if (nn[:, 0] + nn[:, 2]).mean() > 0 else -nn
    x = np.linspace(-1, 1, 5)
    across = lambda i, w, o: mid[i] + (E[1][i] - E[-1][i]) / 2 * w + nn[i] * o  # from edge to edge
    half = np.linalg.norm(E[1] - E[-1], axis=1) / 2
    tongue = np.stack([[across(i, w * (half[i] + 0.7) / half[i], -0.30 + (0.35 - 0.45 * w * w) * min(1.0, half[i])) for w in x] for i in range(m)])
    more = said["tongue"] if not boot else 1.6
    lead = _unit(go[-1] * 0.6 + [0, 0, 0.8])
    c = tongue[-1].mean(0)
    grow = lambda k, a, b: (c + (tongue[-1:] - c) * k + lead * a - lead * (b * np.abs(x) ** 2.5)[None, :, None])
    tongue = np.r_[tongue[:1] - go[0] * 1.8 - nn[0] * 0.75, tongue, grow(0.90, more * 0.5, 0.1), grow(0.74, more, 0.75)]
    add(tongue, _quads(*tongue.shape[:2]), np.broadcast_to(np.r_[nn[:1], nn, nn[-1:], nn[-1:]][:, None], tongue.shape), "mesh" if kind == "runner" else "leather")
    broad = {"boot": 2.0, "dress shoe": 0.0, "runner": 1.5}.get(kind, 1.9)
    hole = 0.62 if kind == "dress shoe" else 0.9
    thick = 0.03 if kind == "dress shoe" else 0.15
    for s in (1, -1):
        if broad:
            taper = 0.35 + 0.65 * np.sin(np.linspace(0.12, np.pi - 0.35, m)) ** 0.5
            rows = [Q[s](k * broad * taper, o) for k, o in ((0.0, thick), (0.5, thick), (0.95, thick), (1.0, 0.0))]
            add(np.stack([r[0] for r in rows]), _quads(4, m), np.stack([r[1] for r in rows]), "accent" if kind == "runner" else "leather")
        c, w = Q[s](hole, thick + 0.02)
        for i in range(1, m - 1):  # rings or dark holes
            e = _unit(go[i] - w[i] * (go[i] @ w[i]))
            g = np.cross(w[i], e)
            a = np.arange(4) * np.pi / 2
            r = 0.26 if boot else 0.13 if kind == "dress shoe" else 0.2
            add(c[i] + r * (np.cos(a)[:, None] * e + np.sin(a)[:, None] * g), np.array([[0, 1, 2, 3]]), np.broadcast_to(w[i], (4, 3)), "metal" if boot else "dark")
    wide = {"boot": 0.36, "dress shoe": 0.24, "runner": 0.50}.get(kind, 0.78)

    def ribbon(p, up_, w):  # two faces broad, its middle a little higher
        p, up_ = np.asarray(p, float), _unit(up_)
        e = _unit(np.cross(np.gradient(p, axis=0), up_)) * (w / 2)
        high = 0.05 + 0.18 * (w < 0.6) * w
        add(np.stack([p - e, p + up_ * high, p + e]), _quads(3, len(p)), np.stack([up_ - e, up_, up_ + e]), "lace")

    for i in range(1, m - 1):
        for s in ((1, -1) if i > 1 else (1,)):
            i1 = min(i + 1, m - 2) if i > 1 else i
            if i > 1 and i1 == i:
                continue
            a, b, w0, w1 = *Q[s](hole, thick + 0.06), *Q[-s](hole, thick + 0.06)
            on = 0.14 + 0.05 * (s > 0)
            p = np.array([a[i], E[s][i] + nn[i] * on, across(i, 0.0, 0.0) * 0.5 + across(i1, 0.0, 0.0) * 0.5 + nn[i] * (on + 0.10 + 0.12 * half[i]), E[-s][i1] + nn[i1] * on, b[i1]])
            ribbon(p, np.array([w0[i], nn[i] + w0[i], nn[i] + nn[i1], nn[i1] + w1[i1], w1[i1]]), wide)
    # the bow
    c, u_ = across(m - 2, 0.0, 0.0) + nn[-2] * 0.35, nn[-2]
    e = _unit(np.cross(u_, go[-2]))
    e = e if e[1] > 0 else -e
    down = -go[-2]
    k = min(1.0, wide / 0.5) * 0.35 + 0.65
    for s in (1, -1):
        loop = [(0, 0, 0.05), (0.6, 0.15, 0.45), (1.5, 0.35, 0.60), (2.35, 0.75, 0.30), (2.5, 1.0, -0.05), (1.9, 0.9, -0.15), (1.0, 0.55, 0.0), (0.1, 0.1, 0.0)]
        p = np.array([c + e * (a * s * k) + down * b * k + u_ * (h - 0.10 * a) for a, b, h in loop])
        ribbon(p, np.array([u_ + down * 0.8 + e * s * 0.2] * 8) + np.linspace(1, -1.2, 8)[:, None] * u_, wide * 0.85)
        p = np.array([c + e * (a * s * k) + down * b * k + u_ * h for a, b, h in ((0.05, 0.1, 0.05), (0.6, 0.9, 0.05), (1.2, 1.9, -0.15), (1.9, 2.9, -0.55))])
        ribbon(p, np.array([u_, u_, u_ + e * s * 0.3, u_ + e * s * 0.6]), wide * 0.8)
    a, b = np.meshgrid(np.linspace(0, np.pi, 5), np.arange(6) * np.pi / 3, indexing="ij")
    w = np.sin(a)[..., None] * (np.cos(b)[..., None] * u_ * 0.8 + np.sin(b)[..., None] * down) + np.cos(a)[..., None] * e
    add(c + u_ * 0.12 + w * (0.26 + 0.22 * wide), _quads(5, 6, round_n=True), w, "lace")
    if sock:
        low_, high_ = said.get("sock_from", (4.0, 9.2))
        z = np.array([low_ + 1.0, (low_ + high_) / 2 + 1, high_ + min(1.0, sock), high_ + sock])
        at = lambda *k: np.interp(z, [4.0, 6.0, 8.0, 9.5, 11.5, 14.0, 18.2], k)
        mid_, deep, half_ = at(7.0, 6.95, 6.95, 7.0, 7.15, 7.35, 7.6), at(5.2, 5.05, 4.78, 4.62, 4.42, 4.36, 4.5), at(2.7, 2.85, 3.18, 3.60, 3.55, 3.55, 3.8)
        a = np.arange(14) * np.pi / 7
        v = np.stack([mid_[:, None] + deep[:, None] * np.cos(a), half_[:, None] * np.sin(a), z[:, None] * np.ones(14)], -1)
        add(v, _quads(4, 14, round_n=True), np.broadcast_to(np.stack([np.cos(a), np.sin(a), 0 * a], 1), v.shape), "sock")
    v = np.concatenate(V)
    soil = np.exp(-(v[:, 2] - L.ground(v[:, 0]) - 1.6).clip(0) / 0.8) * 0.45
    return dict(v=_leaned(L.real(v), bend, said["sole"] + 7.2), f=np.concatenate(F), g=np.concatenate(G), names=names, mark=np.stack([0 * soil, soil, 0 * soil], 1), sole=said["sole"] * L.high * 0.01)


_SHOE_COLORS = {
    "sneaker": dict(upper="#efece6", accent="#e2ddd2", thread="#f3efe6", lace="#f4f2ed", lining="#dcd6ca", wall="#ebe5d6", gum="#736354", label="#e9e6df", sock="#17181b", cut="#cdbfa6"),
    "boot": dict(upper="#4b3024", accent="#3a261d", thread="#a17c55", lace="#221711", tip="#6b5a40", lining="#5b4a3b", welt="#3b271c", wall="#54433a", gum="#1f1c1a", metal="#8d7448", sock="#2b2d31", cut="#94694a"),
    "runner": dict(upper="#4a5058", accent="#c8cbce", thread="#8d9399", lace="#e4e3de", lining="#2a2d32", wall="#e8e5de", gum="#2b2a2a", label="#c8cbce", sock="#e6e3dc", cut="#8d9399"),
    "dress shoe": dict(upper="#1c1512", accent="#1c1512", thread="#3a2c22", lace="#120f0d", tip="#1a1614", lining="#8b6b4b", welt="#2f2017", wall="#2f2017", gum="#231a15", label="#1c1512", sock="#15161a", cut="#4d3727"),
}
_SHOE_COLORS["low sneaker"] = _SHOE_COLORS["sneaker"]
_FAR = 0.05  # at this detail and below it a shoe is one simple piece


def _leaned(v, bend, high):
    """Bends what is above the ankle joint (so high, in centimetres) to the toes, by degrees."""
    if not bend:
        return v
    a = math.radians(bend) * _ease(v[:, 2], high - 3.0, high + 3.5)
    y, z = v[:, 1], v[:, 2] - high
    return np.stack([v[:, 0], y * np.cos(a) - z * np.sin(a), y * np.sin(a) + z * np.cos(a) + high], 1)


def _shoe(kind="sneaker", length=27.0, width=10.0, side="L", colors=None, seed=1, worn=0.25, detail=1.0, sock=None, bend=0.0, tread=1.0):
    """One shoe on its foot, as an empty with everything hanging on it. length, width: the bare foot in centimetres. side: L or R.
    Its own frame: metres, z up, toes to -y, the ground straight below the ankle joint at 0. root["sole"]: how high the foot stands in it.
    colors: any of upper accent thread lace lining welt wall gum metal label sock cut (sock None: bare ankle). sock: how far it goes up beyond the shoe.
    bend: how the leg leans over the foot, in degrees, for a shaft: more than 0 to the toes, less when the toes point down. detail: 1 close to the eye, 0.3 a few steps away, 0.05 or less
    for people down the street: one piece of at most 1,500 faces. tread: how deep and dark the pattern under the sole is, 1 as new, 0.35 fine soft lines on an almost flat sole; the sole stays as thick.
    Kinds: sneaker, low sneaker (cut below the ankle bone), boot, runner, dress shoe (which has no pattern)."""
    if kind not in _SHOES:
        raise ValueError("shoes are %s, not %r" % (", ".join(sorted(_SHOES)), kind))
    said = dict(_SHOE_COLORS[kind], **(colors or {}))
    sock = _SHOES[kind].get("sock", 9.0) if sock is None else sock
    tread = min(1.0, max(0.0, tread))
    cut = max(0.06, tread ** 1.7)  # so that 0.35 stands out as little as on a photo of a worn sole
    key = ("shoe", kind, round(length, 2), round(width, 2), seed, worn, detail, sock, bend) + ((round(tread, 3),) if tread < 1 else ())
    made = _stock.get(key)
    if made is None and detail <= _FAR:
        made = _stock[key] = _far_shoe(kind, length, width, sock, bend, cut)
    elif made is None:
        made = {"boot": _Boot, "runner": _Runner, "dress shoe": _Oxford}.get(kind, _Shoe)(kind, length, width, seed, worn, detail)
        made.cut = cut
        made.shape()
        made.upper()
        made.lining()
        made.tongue()
        made.laces()
        made.wall()
        made.tread()
        made.sock(sock, *_SHOES[kind].get("sock_from", (4.0, 9.2)))
        for h in made.parts.values():
            h.v = [_leaned(made.last.real(v), bend, made.last.said["sole"] + 7.2) for v in h.v]
        _stock[key] = made
    fine = (0.35, 0.17) if kind == "dress shoe" else (1.0, 0.40)  # its grain, how rough it is
    looks = dict(leather=lambda: _calf(said["upper"], worn, *fine, said["cut"]), mesh=lambda: _woven(said["upper"], "mesh", worn), accent=lambda: _calf(said["accent"], worn, cut=said["cut"]), thread=lambda: _plain_look(said["thread"], 0.75), lace=lambda: _woven(said["lace"], "lace", worn),
                 lining=lambda: _woven(said["lining"], "cloth", worn), wall=lambda: _rubber(said["wall"], worn, "#6d5f4c", 0.50), gum=lambda: _rubber(said["gum"], worn, "#1c150f", 0.60, lines=1.0), label=lambda: _woven(said["label"], "cloth", 0.0), welt=lambda: _calf(said["welt"], worn, 0.6, 0.45, said["cut"]), rand=lambda: _rubber(said["wall"], worn, "#2a221c", 0.55), metal=lambda: _plain_look(said["metal"], 0.34, 1.0),
                 dark=lambda: _plain_look("#050505", 1.0), tip=lambda: _plain_look(said.get("tip", "#e8e6e0"), 0.18 if kind.endswith("sneaker") else 0.35), grit=lambda: _plain_look("#6e675c", 0.9), sock=lambda: _woven(said["sock"], "sock", 0.05))
    root = bpy.data.objects.new("shoe " + kind + " " + side, None)
    bpy.context.scene.collection.objects.link(root)
    right = side.upper().startswith("R")
    if detail <= _FAR:
        name = "far shoe %s %s %08x" % (kind, "R" if right else "L", zlib.crc32(repr((key, sorted(said.items(), key=str))).encode()))
        me = bpy.data.meshes.get(name)
        if me is None:
            v, f = made["v"] * ([-1, 1, 1] if right else [1, 1, 1]), made["f"].copy()
            if right:
                f[f[:, 3] >= 0], f[f[:, 3] < 0, :3] = f[f[:, 3] >= 0][:, ::-1], f[f[:, 3] < 0][:, [2, 1, 0]]
            o = _as_object(name, v * 0.01, f, looks[made["names"][0]]())
            me = o.data
            me.name = name
            for look in made["names"][1:]:
                me.materials.append(looks[look]())
            me.polygons.foreach_set("material_index", made["g"].astype(np.int32))
            for k, a in (("rest", made["v"]), ("mark", made["mark"]), ("way", made["v"][:, [0, 2, 1]])):
                _keep(o, k, a)
        else:
            o = bpy.data.objects.new(name, me)
            bpy.context.scene.collection.objects.link(o)
        o.parent = root
        root["sole"] = made["sole"]
        return root
    for name, h in made.parts.items():
        if h.n and not (name == "sock" and not (said["sock"] and sock)):
            h.make(kind + " " + name, looks[name](), right, root)
    root["sole"] = made.last.said["sole"] * made.last.high * 0.01
    return root


_letters_made = {}


def _lettered(words):
    """Letters as flat triangles, capitals 1 high, standing on 0, their middle at 0 across. Made once."""
    if words not in _letters_made:
        c = bpy.data.curves.new("letters", "FONT")
        c.body, c.size, c.align_x, c.resolution_u = words, 1.0, "CENTER", 4
        o = bpy.data.objects.new("letters", c)
        me = bpy.data.meshes.new_from_object(o)
        me.calc_loop_triangles()
        v, f = np.zeros(len(me.vertices) * 3), np.zeros(len(me.loop_triangles) * 3, int)
        me.vertices.foreach_get("co", v)
        me.loop_triangles.foreach_get("vertices", f)
        bpy.data.meshes.remove(me)
        bpy.data.objects.remove(o)
        bpy.data.curves.remove(c)
        _letters_made[words] = v.reshape(-1, 3)[:, :2] / 0.72, f.reshape(-1, 3)
    return _letters_made[words]


# ---- a screen full of letters ----
def _glyph(letter, w, h):
    """One letter as a small picture, 0 to 1, rows from above."""
    key = ("glyph", letter, w, h)
    if key not in _letters_made:
        v, f = _lettered(letter)
        full = np.zeros((h * 3, w * 3), bool)
        if len(f):
            k = h * 0.56 * 3  # pixels for the height of a capital
            wide = np.ptp(v[:, 0]) * k
            sx = min(1.0, w * 3 * 0.96 / max(wide, 1e-6))
            x, y = v[:, 0] - (v[:, 0].max() + v[:, 0].min()) / 2, v[:, 1]
            px, py = x * k * sx + w * 1.5, h * 3 * 0.76 - y * k
            X, Y = np.meshgrid(np.arange(w * 3) + 0.5, np.arange(h * 3) + 0.5)
            for a, b, c in f:
                e = [(px[j] - px[i]) * (Y - py[i]) - (py[j] - py[i]) * (X - px[i]) for i, j in ((a, b), (b, c), (c, a))]
                full |= ((e[0] >= 0) & (e[1] >= 0) & (e[2] >= 0)) | ((e[0] <= 0) & (e[1] <= 0) & (e[2] <= 0))
        _letters_made[key] = full.reshape(h, 3, w, 3).mean((1, 3))
    return _letters_made[key]


_CODE = '''# where the light falls when the roofs are wet
import math
from field import Lamp, Street

GLOW = {"amber": 2100, "white": 5600, "cyan": 9000}


class Evening:
    """One street, from dusk until the last window goes dark."""

    def __init__(self, street, lamps=24, seed=7):
        self.street = street
        self.lamps = [Lamp(i, GLOW["amber"]) for i in range(lamps)]
        self.seed = seed

    def falloff(self, lamp, spot):
        far = math.dist(lamp.place, spot)
        return lamp.power / (1.0 + far * far)

    def wet(self, spot, rain=0.6):
        # a puddle gives back what comes in low
        low = 1.0 - abs(self.street.slope(spot))
        return min(1.0, rain * low ** 4)

    def light(self, spot):
        total = sum(self.falloff(k, spot) for k in self.lamps)
        return total * (1 + self.wet(spot))


def walk(street, steps=480):
    evening = Evening(street)
    for i in range(steps):
        spot = street.along(i / steps)
        yield spot, round(evening.light(spot), 3)


if __name__ == "__main__":
    for spot, power in walk(Street("north", long=140)):
        print(f"{spot.x:7.2f} {power:8.3f}")
'''


def _screenshot(kind, w=1536, h=960):
    """What the laptop shows, as numbers: rows from above, red green blue."""
    c = lambda t: np.array([int(t[i:i + 2], 16) for i in (1, 3, 5)]) / 255.0
    im = np.zeros((h, w, 3)) + c("#15171d" if kind == "code" else "#e9e7e2")

    def box(x, y, wide, high, color, much=1.0):
        im[max(0, y):y + high, max(0, x):x + wide] = im[max(0, y):y + high, max(0, x):x + wide] * (1 - much) + c(color) * much

    def write(text, x, y, color, cw=11, ch=22):
        for i, letter in enumerate(text):
            if letter != " " and x + (i + 1) * cw <= w and y + ch <= h:
                g = _glyph(letter, cw, ch)[..., None]
                im[y:y + ch, x + i * cw:x + (i + 1) * cw] = im[y:y + ch, x + i * cw:x + (i + 1) * cw] * (1 - g) + c(color) * g

    if kind == "code":
        import re
        box(0, 0, w, 34, "#1c1f27"), box(0, 34, 262, h, "#191c23"), box(262, 34, w, 34, "#1a1d25"), box(262, 34, 190, 34, "#15171d"), box(262, 34, 190, 2, "#d9a441"), box(0, h - 26, w, 26, "#2a2438")
        for i, t in enumerate(("#4a4e59", "#4a4e59", "#4a4e59")):
            box(16 + i * 22, 12, 11, 11, t)
        write("evening.py", 284, 40, "#d5dae3"), write("street.py", 480, 40, "#6b7280"), write("notes.md", 640, 40, "#6b7280")
        for i, (deep, t) in enumerate(((0, "field"), (1, "evening.py"), (1, "lamps.py"), (1, "street.py"), (1, "rain.py"), (0, "pictures"), (1, "north.png"), (1, "roofs.png"), (0, "tests"), (1, "test_light.py"), (0, "notes.md"), (0, "setup.toml"))):
            if t == "evening.py":
                box(0, 76 + i * 25, 262, 25, "#262a35")
            write(t, 24 + deep * 20, 78 + i * 25, "#d5dae3" if t == "evening.py" else "#8a91a0", 10, 20)
        paint = [(r"#[^\n]*$", "#626b7c"), (r'("""[^"]*"""|f?"[^"]*")', "#9ccf8a"), (r"\b(def|class|return|yield|for|in|if|import|from|self)\b", "#c58af0"), (r"\b\d[\d.]*\b", "#f0a45c"), (r"\b[A-Z]\w*\b", "#e6c875"), (r"\b\w+(?=\()", "#6eb2ff")]
        for n, line in enumerate(_CODE.split("\n")):
            y = 82 + n * 23
            if y + 22 > h - 30:
                break
            if n == 24:
                box(262, y - 1, w - 262 - 120, 23, "#1e212a")
            write("%3d" % (n + 1), 272, y, "#8a91a0" if n == 24 else "#454b58")
            shade = ["#cfd5df"] * len(line)
            for pattern, color in reversed(paint):
                for m in re.finditer(pattern, line):
                    for k in range(*m.span()):
                        shade[k] = color
            for k, letter in enumerate(line):
                write(letter, 324 + k * 11, y, shade[k])
                if letter != " ":
                    box(w - 104 + k, 80 + n * 4, 1, 2, shade[k], 0.6)
        box(324 + 43 * 11, 82 + 24 * 23, 2, 21, "#f2f4f8")
        write("main   0 errors   2 notes", 16, h - 24, "#c9bfe0", 10, 20), write("line 25, column 44   utf-8   python", w - 390, h - 24, "#c9bfe0", 10, 20)
    else:
        box(0, 0, w, 54, "#f7f5f1"), box(0, 53, w, 1, "#cfcac0"), box(300, 13, 760, 28, "#e6e2da")
        write("field-notes / evening", 320, 16, "#7b766c")
        box(230, 54, 1076, h, "#fbfaf7")
        write("Where the light falls", 300, 100, "#1c1b19", 26, 54), write("Notes from a wet street, seven in the evening", 302, 166, "#8a857a", 12, 24)
        y0, x0, hh, ww = 214, 300, 300, 936
        up = np.linspace(0, 1, hh)[:, None]
        a = np.linspace(0, 1, ww)[None]
        sky = c("#23304f") * (1 - up[..., None]) + c("#e39a62") * up[..., None]
        sky = np.broadcast_to(sky, (hh, ww, 3)).copy()
        rng = np.random.default_rng(3)
        for layer, color in enumerate(("#4a4560", "#2c2b41", "#15151f")):  # roofs, one row before the other
            edge, x = np.zeros(ww), 0
            while x < ww:
                s = int(rng.integers(26, 90))
                edge[x:x + s] = 0.42 - layer * 0.11 + rng.uniform(-0.08, 0.10)
                x += s
            on = (1 - up) < edge[None]
            sky[on] = c(color)
            lit = on & (rng.random((hh // 9 + 1, ww // 7 + 1)).repeat(9, 0).repeat(7, 1)[:hh, :ww] > 0.86) & ((np.arange(hh)[:, None] % 9 > 3) & (np.arange(ww)[None] % 7 > 2))
            sky[lit] = c("#ffcf87")
        im[y0:y0 + hh, x0:x0 + ww] = sky
        words = "the lamps go on one after the other and every puddle keeps a small copy of them until a tyre runs through it and the street has to begin again with the picture it had almost finished".split()
        y, k = 548, 0
        while y < h - 40:
            x = 300
            while True:
                t = words[k % len(words)]
                if x + len(t) * 12 > (1236 if (y // 32) % 5 else 900):
                    break
                write(t, x, y, "#35322d", 12, 24)
                x += (len(t) + 1) * 12
                k += 1
            y += 32
    return im


# ---- the laptop ----
def _alloy(color="#cfd0d3", rough=0.33, brushed=1.0, name="alloy"):
    """Metal that was blasted and brushed: very fine lines along it, and the grease of fingers."""

    def make(name):
        m, g, b = _new_look(name)
        x, y, z = g.xyz(g.stored("rest"))
        lines = g.noise(g.join(x * 1.3, y * 60.0, z * 60.0), 1.0, 3, 0.6)
        grain, hand = g.noise(g.stored("rest"), 55.0, 2, 0.6), g.noise(g.stored("rest"), 0.33, 5, 0.62, 0.5)
        base = rgb(color)
        g.put(b.inputs["Base Color"], g.shade(base[:3], g.line(lines, 0.3, 0.7, 1 - 0.035 * brushed, 1 + 0.03 * brushed) * g.line(hand, 0.3, 0.75, 1.008, 0.985)))
        b.inputs["Metallic"].default_value = 1.0
        g.put(b.inputs["Roughness"], rough + g.line(lines, 0.3, 0.7, -0.04, 0.05) * brushed + g.step(hand, 0.45, 0.75) * 0.022)
        g.put(b.inputs["Normal"], g.out(g.node("Bump", {"Strength": 0.35, "Distance": 0.01, "Height": lines * (0.0022 * brushed) + grain * 0.0016}), "Normal"))
        return m

    return _once("%s %s %.2f %.1f" % (name, color, rough, brushed), make)


def _lit_glass(kind, power=1.0):
    """Glass with a picture behind it."""

    def make(name):
        im = _screenshot(kind)
        h, w = im.shape[:2]
        p = bpy.data.images.new(name, w, h, alpha=False)
        p.pixels.foreach_set(np.concatenate([im[::-1], np.ones((h, w, 1))], 2).astype(np.float32).ravel())
        p.pack()
        m, g, b = _new_look(name)
        t = m.node_tree
        tex = t.nodes.new("ShaderNodeTexImage")
        tex.image, tex.extension = p, "EXTEND"
        g.put(tex.inputs["Vector"], g.stored("way"))
        b.inputs["Base Color"].default_value = (0.004, 0.004, 0.005, 1)
        b.inputs["Roughness"].default_value = 0.05
        t.links.new(tex.outputs["Color"], b.inputs["Emission Color"])
        b.inputs["Emission Strength"].default_value = power
        return m

    return _once("screen " + kind + " %.2f" % power, make)


_KEY_ROWS = (  # from the far side: what stands on a key, how wide it is
    ("esc 1.5", "f1", "f2", "f3", "f4", "f5", "f6", "f7", "f8", "f9", "f10", "f11", "f12", "_"),
    ("`~", "1!", "2@", "3#", "4$", "5%", "6^", "7&", "8*", "9(", "0)", "-_", "=+", "del 1.5"),
    ("tab 1.5", "Q", "W", "E", "R", "T", "Y", "U", "I", "O", "P", "[{", "]}", "\\|"),
    ("caps 1.75", "A", "S", "D", "F", "G", "H", "J", "K", "L", ";:", "'\"", "return 1.75"),
    ("shift 2.25", "Z", "X", "C", "V", "B", "N", "M", ",<", ".>", "/?", "shift 2.25"),
    ("fn", "ctrl", "alt", "meta 1.25", "_ 5", "meta 1.25", "alt", "< 1", "^ 1", "> 1"),
)


def laptop(location=(0, 0, 0), turn=0.0, opened=112, screen="code", color="#cfd0d3", keys="#0d0d10", light=1.6):
    """A thin laptop. It stands on its feet at location, hinge towards -y, so whoever uses it sits at +y; turn: degrees to the left.
    opened: degrees between keys and screen, 0 is shut. screen: 'code', 'page' or 'off'. Gives back an empty with ["high"], the height of the keys in metres."""
    W, D, R, deck = 30.4, 21.2, 1.15, 1.10
    P = {}
    heap = lambda n: P.setdefault(n, _Heap())
    # all of it from where the person sits: a to the right, b away from them, z up
    here = lambda q: np.stack([-q[:, 0], -q[:, 1], q[:, 2]], 1)
    flat = lambda h: (lambda p: here(np.c_[p, np.full(len(p), h)]))
    metal, dark = heap("metal"), heap("dark")
    # body: an outline, a belly below, an upright band, a bright edge on top, and a hollow for the thumb in front
    scoop = np.linspace(-2.7, 2.7, 31)
    p, w = _round_plate(W, D, R, 11, scoop)
    g = np.where((np.abs(p[:, 0]) < 2.7) & (p[:, 1] < -D / 2 + 0.01), (1 - (p[:, 0] / 2.7) ** 2).clip(0) ** 1.3, 0.0)
    lower = [(1.10, 0.070), (0.80, 0.072), (0.52, 0.095), (0.30, 0.150), (0.15, 0.230), (0.06, 0.330), (0.015, 0.420), (0.0, 0.460)]
    _tiers(metal, p, w, lower, here)
    n = len(p)
    low, high = 0.460, 1.030
    wall = np.stack([np.c_[p, np.full(n, low)], np.c_[p, high - 0.15 * g]])
    f = _quads(2, n, round_n=True)
    straight = [int(np.argmin(np.abs(p[:, 0] - W / 2) + np.abs(p[:, 1] + D / 2 - R))), int(np.argmin(np.abs(p[:, 0] + W / 2) + np.abs(p[:, 1] - D / 2 + R)))]
    v = here(wall.reshape(-1, 3))
    metal.add(v, _facing(v, np.delete(f, straight, 0), here(np.tile(np.c_[w, np.zeros(n)], (2, 1)))))
    rows = [np.c_[p - w * a, high + b - 0.15 * g] for a, b in ((0, 0), (0.002, 0.030), (0.014, 0.052), (0.034, 0.066), (0.050, 0.070))]
    v = here(np.concatenate(rows))
    heap("edge").add(v, _facing(v, _quads(5, n, round_n=True), here(np.concatenate([np.c_[w * (1 - k / 4), np.full(n, 0.2 + k / 4)] for k in range(5)]))))
    inner = p - w * (0.050 + 0.42 * g)[:, None]
    k = np.flatnonzero(g > 0)
    k = np.r_[k[0] - 1, k, k[-1] + 1]
    rows = [np.c_[(p - w * 0.050)[k] * (1 - t) + inner[k] * t, deck - 0.15 * g[k] * (1 - t) ** 1.7] for t in np.linspace(0, 1, 9)]
    v = here(np.concatenate(rows))
    metal.add(v, _facing(v, _quads(9, len(k)), np.broadcast_to([0, 0, 1.0], v.shape)))
    # the deck, with what is cut into it: the well for the keys, the pad, the trough of the hinge
    well, well_w = _round_plate(27.62, 10.78, 0.34, 6, middle=(0, 3.98))
    pad, pad_w = _round_plate(12.96, 7.96, 0.42, 7, middle=(0, -6.06))
    trough, trough_w = _round_plate(25.4, 0.74, 0.12, 4, middle=(0, 10.12))
    _flat_fill(metal, [inner, well, pad, trough], flat(deck), (0, 0, 1))
    for loop, way, deep in ((well, well_w, 0.10), (pad, pad_w, 0.06), (trough, trough_w, 0.5)):
        _tiers(heap("edge"), loop, way, [(0, deck), (0.012, deck - 0.010), (0.018, deck - 0.03), (0.018, deck - deep)], here, out=-1.0)
    _flat_fill(dark, [well - well_w * 0.01], flat(deck - 0.10), (0, 0, 1))
    _flat_fill(dark, [pad - pad_w * 0.01], flat(deck - 0.05), (0, 0, 1))
    _flat_fill(dark, [trough - trough_w * 0.01], flat(deck - 0.45), (0, 0, 1))
    _tiers(heap("pad"), pad - pad_w * 0.036, pad_w, [(0, deck - 0.05), (0, deck - 0.018), (0.008, deck - 0.009), (0.022, deck - 0.005)], here)
    _flat_fill(heap("pad"), [pad - pad_w * 0.058], flat(deck - 0.005), (0, 0, 1))
    # small holes on both sides of the keys, where the sound comes out
    for s in (-1, 1):
        x, y = np.meshgrid(np.arange(5) * 0.125, np.arange(72) * 0.125)
        c = np.stack([s * (14.12 + x.ravel()), y.ravel() - 0.45], 1)
        a = np.arange(6) * np.pi / 3
        v = np.concatenate([np.repeat(c, 6, 0) + np.tile(np.stack([np.cos(a), np.sin(a)], 1) * 0.036, (len(c), 1))])
        i = np.arange(len(c))[:, None] * 6
        q = here(np.c_[v, np.full(len(v), deck + 0.0012)])
        dark.add(q, _facing(q, np.concatenate([i + [0, 1, 2, 3], i + [0, 3, 4, 5]]), np.broadcast_to([0, 0, 1.0], q.shape)))
    # keys
    unit, gap, top = 1.882, 0.265, deck + 0.004
    b = 9.18
    for r, row in enumerate(_KEY_ROWS):
        tall = unit * (0.54 if r == 0 else 1.0)
        a = -14.5 * unit / 2
        for name in row:
            word, _, much = name.partition(" ")
            much = float(much or 1) * unit
            halves = [("^", 0.25), ("v", -0.25)] if word == "^" and r == 5 else [(word, 0.0)]
            for word, off in halves:
                c = np.array([a + much / 2, b - tall / 2 + off * tall])
                kw, kh = much - gap, (tall - gap) if not off else tall / 2 - gap * 0.62
                bow = 0.15 if not off and r else 0.12
                _tiers(heap("keys"), lambda d: _round_plate(kw - 2 * d, kh - 2 * d, max(bow - d, 0.03), 5, middle=c), None, [(0, deck - 0.10), (0, top - 0.030), (0.008, top - 0.013), (0.024, top - 0.003), (0.050, top), (min(kw, kh) * 0.30, top - 0.007)], here, close=True)
                if word == "_" and r:
                    continue
                if word == "_":
                    _tiers(heap("letters"), *_round_plate(0.34, 0.34, 0.169, 6, middle=c), [(0, top - 0.004), (0.035, top - 0.004)], lambda v: here(v + [0, 0, 0.004]))
                    continue
                marks = [(word, 0.36, 0, -0.16)] if len(word) == 1 and word.isalpha() and word.isupper() else [(word[0], 0.27, 0, -0.40), (word[1], 0.25, 0, 0.14)] if len(word) == 2 and not word[0].isalpha() else [(word, 0.20, 0, -0.09)]
                for t, size, dx, dy in marks:
                    lv, lf = _lettered({"<": "\u2039", ">": "\u203a"}.get(t, t) if r == 5 else t)
                    if len(lf):
                        if r == 5 and t in "<>^v":
                            size, dy = 0.42, (-0.22 if t in "<>" else -0.30 if t == "^" else -0.12)
                        lv = np.c_[lv * size + c + [dx, dy], np.full(len(lv), top - 0.0045)]
                        q = here(lv)
                        heap("letters").add(q, _facing(q, np.c_[lf, np.full(len(lf), -1)], np.broadcast_to([0, 0, 1.0], q.shape)))
            a += much
        b -= tall
    # openings in the sides
    def opening(side, at, wide, high_, r, tongue=None):
        q, z = _round_plate(wide, high_, r, 6, middle=(at, 0.745))
        put = lambda v: here(np.stack([side * (W / 2 - v[:, 2]), v[:, 0], v[:, 1]], 1))
        _tiers(heap("edge"), q, z, [(0, 0.0), (0.012, 0.004), (0.022, 0.02), (0.024, 0.10)], put, out=-1.0)
        _tiers(dark, q - z * 0.024, z, [(0, 0.10), (0, 0.55)], put, out=-1.0, close=True)
        if tongue:
            t, z = _round_plate(wide * tongue[0], high_ * tongue[1], high_ * tongue[1] * 0.3, 3, middle=(at, 0.745 + high_ * tongue[2]))
            _tiers(heap("pins"), t, z, [(0, 0.5), (0, 0.07), (0.01, 0.06)], put, out=-1.0, close=True)
        return q

    for side, what in ((-1, ((7.5, 1.55, 0.34, 0.16, (0.5, 0.30, 0)), (5.5, 0.92, 0.33, 0.164, (0.70, 0.24, 0)), (3.9, 0.92, 0.33, 0.164, (0.70, 0.24, 0)), (2.55, 0.38, 0.38, 0.189, None))),
                       (1, ((7.2, 1.52, 0.46, 0.09, (0.80, 0.22, 0.05)), (5.2, 0.92, 0.33, 0.164, (0.70, 0.24, 0)), (2.6, 2.46, 0.24, 0.05, None)))):
        holes = [opening(side, *k) for k in what]
        frame = np.array([(-D / 2 + R, low), (D / 2 - R, low), (D / 2 - R, high), (-D / 2 + R, high)])
        _flat_fill(metal, [frame] + holes, lambda v, s=side: here(np.stack([np.full(len(v), s * W / 2), v[:, 0], v[:, 1]], 1)), here(np.array([[side, 0, 0.0]]))[0])
    # underneath: a plate, screws, slots, feet
    _flat_fill(metal, [p - w * 1.10], flat(0.070), (0, 0, -1))
    for x in np.linspace(-9.4, 9.4, 27):
        if abs(x) > 1.4:
            _flat_fill(dark, [_round_plate(0.20, 1.15, 0.099, 4, middle=(x, 8.1))[0]], flat(0.0685), (0, 0, -1))
    for x, y in ((-13.3, -8.7), (13.3, -8.7), (-13.3, 8.7), (13.3, 8.7), (0, -8.9), (-13.4, 0), (13.4, 0), (0, 6.6)):
        q, z = _round_plate(0.36, 0.36, 0.179, 5, middle=(x, y))
        _tiers(heap("edge"), q, z, [(0, 0.069), (0.02, 0.061), (0.10, 0.061), (0.105, 0.068)], lambda v: here(v))
        _flat_fill(dark, [q - z * 0.10], flat(0.0675), (0, 0, -1))
    for x, y in ((-11.9, -7.4), (11.9, -7.4), (-11.9, 7.6), (11.9, 7.6)):
        q, z = _round_plate(1.36, 1.36, 0.679, 8, middle=(x, y))
        _tiers(heap("feet"), q, z, [(0, 0.071), (0, 0.022), (0.03, 0.006), (0.09, 0.0)], here)
        _flat_fill(heap("feet"), [q - z * 0.09], flat(0.0), (0, 0, -1))
    # hinge: a dark bar that turns with the lid, seen from both sides
    axis = 1.14
    a = np.linspace(0, 2 * np.pi, 21)[:-1]
    ends = np.array([(-12.62, 0.0), (-12.62, 0.27), (-12.58, 0.292), (12.58, 0.292), (12.62, 0.27), (12.62, 0.0)])
    v = np.stack([np.stack([np.full(20, x), 10.12 + r * np.cos(a), axis + r * np.sin(a)], 1) for x, r in ends])
    way = np.stack([np.stack([np.full(20, np.sign(x) * (r < 0.28)), np.cos(a) * (r > 0.1), np.sin(a) * (r > 0.1)], 1) for x, r in ends])
    v = here(v.reshape(-1, 3))
    heap("hinge").add(v, _facing(v, _quads(len(ends), 20, round_n=True), here(way.reshape(-1, 3))))
    # the lid, shut: x as in the world, y from the axis to the front edge, z up through its thickness
    L = {}
    heap = lambda n: L.setdefault(n, _Heap())
    lw, lh, thick, foot = W, 20.36, 0.40, 0.30
    q, z = _round_plate(lw, lh, (0.42, R, R, 0.42), 10, middle=(0, foot + lh / 2))
    same = lambda v: np.asarray(v, float)
    level = lambda h: (lambda p: np.c_[p, np.full(len(p), h)])
    _tiers(heap("metal"), q, z, [(0.0, 0.075), (0.0, 0.20), (0.008, 0.265), (0.030, 0.320), (0.070, 0.364), (0.125, 0.390), (0.20, thick)], same)
    _tiers(heap("edge"), q, z, [(0.055, 0.004), (0.030, 0.006), (0.012, 0.020), (0.0, 0.045), (0.0, 0.075)], same)
    _flat_fill(heap("metal"), [q - z * 0.20], level(thick), (0, 0, 1))
    _flat_fill(heap("edge"), [q - z * 0.055, q - z * 0.115], level(0.004), (0, 0, -1))
    _tiers(heap("rubber"), q, z, [(0.115, 0.010), (0.120, -0.012), (0.135, -0.020), (0.175, -0.020), (0.190, -0.012), (0.195, 0.010)], same)
    glass = q - z * 0.19
    show, _ = _round_plate(28.80, 18.0, 0.12, 4, middle=(0, foot + lh - 0.86 - 9.0))
    _flat_fill(heap("glass"), [glass, show], level(0.0), (0, 0, -1))
    v = np.c_[show, np.zeros(len(show))]
    from mathutils.geometry import tessellate_polygon
    f = np.array(tessellate_polygon([[Vector((x, y, 0)) for x, y in show]]))
    uv = np.c_[0.5 - show[:, 0] / 28.80, (show[:, 1] - show[:, 1].min()) / 18.0, np.zeros(len(show))]
    heap("show").add(v, _facing(v, np.c_[f, np.full(len(f), -1)], np.broadcast_to([0, 0, -1.0], v.shape)), way=uv)
    for r, h, n_ in ((0.17, -0.0012, "ring"), (0.095, -0.002, "eye")):
        _flat_fill(heap(n_), [_round_plate(2 * r, 2 * r, r * 0.999, 7, middle=(0, foot + lh - 0.42))[0]], level(h), (0, 0, -1))
    # our mark on the back: the outline of a crown, let into the metal and polished
    for loops in _crown_mark((0, foot + lh / 2)):
        _flat_fill(heap("mark"), loops, level(thick + 0.0015), (0, 0, 1))
    # what it is made of
    alloy = _alloy(color)
    looks = dict(metal=lambda: alloy, edge=lambda: _alloy(color, 0.16, 0.3), dark=lambda: _plain_look("#060607", 0.75), pad=lambda: _alloy(color, 0.38, 0.0), keys=lambda: _plain_look(keys, 0.46),
                 letters=lambda: _plain_look("#dfe4ea", 0.5), pins=lambda: _plain_look("#3a3a3d", 0.35), feet=lambda: _plain_look("#17171a", 0.8), hinge=lambda: _plain_look("#101114", 0.42), rubber=lambda: _plain_look("#0b0b0d", 0.7),
                 glass=lambda: _plain_look("#030304", 0.05), show=lambda: _lit_glass(screen, light) if screen in ("code", "page") else _plain_look("#030304", 0.05), ring=lambda: _plain_look("#0c0d12", 0.12), eye=lambda: _plain_look("#1a2140", 0.05), mark=lambda: _alloy("#5f6166", 0.14, 0.0))
    if screen not in ("code", "page", "off"):
        raise ValueError("the laptop's screen is 'code', 'page' or 'off', not %r" % (screen,))
    root, lid = bpy.data.objects.new("laptop", None), bpy.data.objects.new("laptop lid", None)
    for o in (root, lid):
        bpy.context.scene.collection.objects.link(o)
    lid.parent = root
    lid.location, lid.rotation_euler.x = (0, -0.1012, axis * 0.01), math.radians(opened)
    for parts, holder in ((P, root), (L, lid)):
        for name, h in parts.items():
            h.make("laptop " + name, looks[name](), False, holder)
    root.location, root.rotation_euler.z = location, math.radians(turn)
    root["high"] = top * 0.01
    return root


# ---- what sits on a head ----
# Built in a head's own measure: centimetres, x to the person's left, y up, z ahead, 0 in the middle between the eyes.
def _wire(p, up, r, closed=False, ring=_ROUND):
    """A wire or bar along points. r: half its width aside and half along up, each a number or one for every point. Its ends are shut."""
    p = np.asarray(p, float)
    n = len(p)
    along = _unit(np.roll(p, -1, 0) - np.roll(p, 1, 0)) if closed else _unit(np.gradient(p, axis=0))
    up = np.broadcast_to(np.asarray(up, float), p.shape)
    up = _unit(up - along * (up * along).sum(1, keepdims=True))
    side = np.cross(along, up)
    a, b = (np.broadcast_to(np.asarray(k, float), n)[:, None, None] for k in (r if isinstance(r, tuple) else (r, r)))
    out = side[:, None] * ring[None, :, :1] * a + up[:, None] * ring[None, :, 1:] * b
    v, w, f, m = (p[:, None] + out).reshape(-1, 3), out.reshape(-1, 3), _quads(n, len(ring), closed, True), len(ring)
    if not closed:
        i = np.arange(m)
        lid = lambda c, k: np.stack([i + k, (i + 1) % m + k, np.full(m, c), np.full(m, -1)], 1)
        v = np.r_[v, p[:1] - along[:1] * a[0] * 0.35, p[-1:] + along[-1:] * a[-1] * 0.35]
        f = _facing(v, f, np.r_[w, w[:1], w[:1]])
        return v, np.r_[f, _facing(v, lid(n * m, 0), np.broadcast_to(-along[0], v.shape)), _facing(v, lid(n * m + 1, (n - 1) * m), np.broadcast_to(along[-1], v.shape))]
    return v, _facing(v, f, w)


def _pebble(c, axes, size, m=11, n=18):
    """A smooth pebble: three axes and half its size along each."""
    a, b = np.meshgrid(np.linspace(0, np.pi, m), np.arange(n) * 2 * np.pi / n, indexing="ij")
    d = np.stack([np.sin(a) * np.cos(b), np.sin(a) * np.sin(b), np.cos(a)], -1)
    v = np.asarray(c, float) + (d * np.asarray(size, float)) @ np.asarray(axes, float)
    return v.reshape(-1, 3), _facing(v.reshape(-1, 3), _quads(m, n, round_n=True), ((d / np.asarray(size, float)) @ np.asarray(axes, float)).reshape(-1, 3))


def _tinted(color="#1d2322", through=0.10, mirror=0.05, fade=0.0, rough=0.02):
    """The glass of spectacles: lets little light through, less at its upper edge, and mirrors what is before it."""

    def make(name):
        m = bpy.data.materials.new(name)
        m.use_nodes = True
        t = m.node_tree
        g = _Nodes(t)
        t.nodes.remove(t.nodes["Principled BSDF"])
        x, y, z = g.xyz(g.stored("way"))  # y: from its lower edge (0) to the upper one (1)
        c = rgb(color)
        clear = g.node("BsdfTransparent", {"Color": g.shade(c[:3], g.line(y, 0.0, 1.0, through * (1 + fade), through * (1 - fade)) * (1 / max(max(c[:3]), 1e-3)))})
        gloss = g.node("BsdfGlossy", {"Color": (0.92, 0.96, 1.0, 1), "Roughness": rough + g.step(g.noise(g.stored("rest"), 0.9, 4, 0.6), 0.55, 0.8) * 0.05})
        mix = g.node("MixShader")
        g.put(mix.inputs[0], g.math("ADD", g.out(g.node("Fresnel", {"IOR": 1.5}), "Fac"), mirror, clamp=True))
        for i, n in enumerate((clear, gloss)):
            t.links.new(n.outputs[0], mix.inputs[i + 1])
        t.links.new(mix.outputs[0], t.nodes["Material Output"].inputs["Surface"])
        return m

    return _once("tinted %s %.2f %.2f %.2f %.2f" % (color, through, mirror, fade, rough), make)


def _as_worn(name, parts, looks, location, turn):
    """The pieces of a thing made in a head's measure, on one empty: metres, z up, front to -y."""
    root = bpy.data.objects.new(name, None)
    bpy.context.scene.collection.objects.link(root)
    for k, h in parts.items():
        h.v = [np.stack([v[:, 0], -v[:, 2], v[:, 1]], 1) for v in h.v]
        h.make(name + " " + k, looks[k](), False, root)
    root.location, root.rotation_euler.z = location, math.radians(turn)
    return root


def _on_face(root, head, rigid):
    """Puts glasses or goggles on a person: head and rigid as _a_head gives them. The empty stands between the eyes and moves with the skull."""
    mid = (head.eyes[0][0] + head.eyes[1][0]) / 2
    q = _stand(rigid(mid + np.array([[0, 0, 0], [100, 0, 0], [0, 0, -100], [0, 100, 0]], float)))
    m = np.eye(4)
    m[:3, :3], m[:3, 3] = (q[1:] - q[0]).T, q[0]
    root.matrix_basis = Matrix(m.tolist())
    return root


def sunglasses(location=(0, 0, 0), turn=0.0, head=15.8, nose=2.9, ear=-7.4, folded=False, frame="#e6c5a2", lens="#212426", through=0.07, seed=1):
    """Round sunglasses with a thin gold frame. 0 lies between the eyes, they look to -y, metres. head: how wide the head is at the ears, nose: how far the
    root of the nose stands before the eyes' middle, ear: where the ears begin behind it, all in centimetres. folded: arms shut, for a table."""
    P = {}
    heap = lambda n: P.setdefault(n, _Heap())
    deep, wrap, tilt = nose + 0.60, math.radians(6), math.radians(8)
    up = np.array([0, 1.0, 0])
    for s in (1, -1):
        n0 = np.array([s * math.sin(wrap), 0, math.cos(wrap)])
        ex, ey, ez = np.array([s * math.cos(wrap), 0, -math.sin(wrap)]), up * math.cos(tilt) + n0 * math.sin(tilt), n0 * math.cos(tilt) - up * math.sin(tilt)
        c = np.array([s * 3.60, -0.55, deep])
        put = lambda a, b, d=0.0: c + np.multiply.outer(a, ex) + np.multiply.outer(b, ey) + np.multiply.outer(d - (np.asarray(a) ** 2 + np.asarray(b) ** 2) / 22.0, ez)
        k = np.arange(72) * np.pi / 36
        edge = lambda k: ((np.abs(np.cos(k)) ** 2.12 + np.abs(np.sin(k) / 0.955) ** 2.12) ** (-1 / 2.12)) * 2.70
        a, b = edge(k) * np.cos(k), edge(k) * np.sin(k)
        heap("frame").add(*_wire(put(a * 1.012, b * 1.012), ez, (0.085, 0.115), True))
        r = np.sin(np.linspace(0, np.pi / 2, 13))[:, None]
        for d, way in ((0.075, ez), (-0.075, -ez)):
            v = put((a * r).ravel(), (b * r).ravel(), np.full(72 * 13, d))
            heap("lens").add(v, _facing(v, _quads(13, 72, round_n=True), np.broadcast_to(way, v.shape)), (0, 0, 0), np.stack([(a * r).ravel(), (b * r).ravel() / 5.0 + 0.5, np.zeros(72 * 13)], 1))
        # a pad on its bent wire
        j = math.radians(203)
        q = put(edge(j) * 1.02 * math.cos(j), edge(j) * 1.02 * math.sin(j))
        pad, away = np.array([s * 0.93, -1.25, nose - 0.02]), _unit(np.array([s * 0.80, 0.10, 0.58]))
        heap("frame").add(*_wire(_through(np.array([q, q + [0.02 * s, 0.02, -0.32], q + [0.16 * s, 0.10, -0.62], pad + away * 0.42 + [0, 0.10, -0.12], pad + away * 0.10]), 7), up, 0.045))
        long = _unit(np.array([s * 0.20, 1.0, 0.18]))
        long = _unit(long - away * (long @ away))
        heap("pad").add(*_pebble(pad, [np.cross(long, away), long, away], (0.33, 0.62, 0.10)))
        heap("frame").add(*_pebble(pad + away * 0.09, [np.cross(long, away), long, away], (0.13, 0.20, 0.06), 7, 12))
        # the corner, the hinge, the arm
        j = math.radians(17)
        q = put(edge(j) * 1.03 * math.cos(j), edge(j) * 1.03 * math.sin(j))
        half = head / 2 + 0.06
        out = min(half - 0.35, 7.55)
        corner = np.array([q, q + [s * 0.30, 0.05, -0.03], [s * (out - 0.22), q[1] + 0.10, q[2] - 0.12], [s * out, q[1] + 0.11, q[2] - 0.42], [s * (out + 0.01), q[1] + 0.11, q[2] - 0.72]])
        heap("frame").add(*_wire(_through(corner, 7), up, (0.070, np.interp(np.linspace(0, 1, 29), [0, 0.3, 1], [0.10, 0.17, 0.15]))))
        pin = corner[-1] + [-s * 0.03, 0, -0.10]
        for y0, y1, r_ in ((-0.20, -0.07, 0.10), (-0.06, 0.06, 0.098), (0.07, 0.20, 0.10)):
            heap("frame").add(*_wire(pin + np.array([[0, y0, 0], [0, y0 + 0.01, 0], [0, y1 - 0.01, 0], [0, y1, 0]]), [0, 0, 1], np.array([0.9, 1, 1, 0.9]) * r_))
        heap("dark").add(*_wire(pin + np.array([[0, 0.19, 0], [0, 0.212, 0]]), [0, 0, 1], 0.055))
        y = pin[1]
        arm = _through(np.array([pin + [s * 0.02, 0, -0.08], [s * (out + 0.10), y, pin[2] - 1.4], [s * (half - 0.05), y + 0.02, ear * 0.45], [s * half, y + 0.02, ear + 0.9], [s * (half + 0.02), y - 0.10, ear - 0.35], [s * (half - 0.03), y - 0.75, ear - 1.45], [s * (half - 0.22), y - 1.9, ear - 2.45], [s * (half - 0.50), y - 3.2, ear - 3.2]]), 9)
        far = np.r_[0, np.cumsum(np.linalg.norm(np.diff(arm, axis=0), axis=1))]
        hold = np.interp(far, [0, 1.0, far[-1] - 5.0, far[-1]], [0.15, 0.105, 0.075, 0.06])
        tip = far > far[-1] - 5.1
        sleeve = np.interp(far[tip], [far[-1] - 5.1, far[-1] - 4.7, far[-1] - 1.0, far[-1] - 0.15, far[-1]], [0.09, 0.15, 0.20, 0.17, 0.08])
        before = {k: h.n for k, h in P.items()}
        pieces = [("frame", _wire(arm, np.cross(np.gradient(arm, axis=0), [s, 0, 0]) * -s, (0.055, hold))), ("tip", _wire(arm[tip], np.cross(np.gradient(arm, axis=0), [s, 0, 0])[tip] * -s, (sleeve * 0.62, sleeve)))]
        for name, (v, f) in pieces:
            if folded:  # round the pin of the hinge, one arm over the other
                w = s * math.radians(91 if s > 0 else 86)
                x, z = v[:, 0] - pin[0], v[:, 2] - pin[2]
                v = np.stack([pin[0] + x * math.cos(w) + z * math.sin(w), v[:, 1] + (0.0 if s > 0 else 0.10), pin[2] - x * math.sin(w) + z * math.cos(w) - (0.0 if s > 0 else 0.25)], 1)
            heap(name).add(v, f)
        if s > 0:
            j = math.radians(150)
            q = put(edge(j) * 1.02 * math.cos(j), edge(j) * 1.02 * math.sin(j))
            line = np.array([q, [0.92, q[1] + 0.20, q[2] + 0.17], [0.48, q[1] + 0.35, q[2] + 0.28], [0, q[1] + 0.40, q[2] + 0.31]])
            line = _through(np.r_[line, line[:-1][::-1] * [-1, 1, 1]], 8)
            heap("frame").add(*_wire(line, [0, 0, 1], (0.115, 0.080)))
    looks = dict(frame=lambda: _plain_look(frame, 0.16, 1.0), lens=lambda: _tinted(lens, math.sqrt(through), 0.02, 0.35), pad=lambda: _tinted("#d9cfc0", 0.86, 0.02, 0.0, 0.12), dark=lambda: _plain_look("#1b1815", 0.5), tip=lambda: _plain_look("#2b1a12", 0.16))
    return _as_worn("sunglasses", P, looks, location, turn)


def goggles(location=(0, 0, 0), turn=0.0, head=15.8, nose=2.7, up=0.0, over=None, frame="#d0d6dd", lens="#7892a8", strap="#17171a", through=0.30, seed=1):
    """Big old goggles in a silver frame, padded, with a strap round the head. 0 lies between the eyes, metres, they look to -y.
    up: how far they are pushed up on the forehead, in degrees (about 45). over: moves points of the strap (in a head's measure) out of the hair."""
    P = {}
    heap = lambda n: P.setdefault(n, _Heap())
    size, front = head / 15.8, nose + 1.95
    # the sheet they are bent from: how far along it, how high, how far out of it
    s_ = np.linspace(-1, 13, 1401)
    a_ = np.radians(6 + 3.2 * np.abs(s_) + 0.28 * s_ ** 2) * np.sign(s_ + 1e-9)
    X, Z = np.cumsum(np.cos(a_)) * 0.01, -np.cumsum(np.sin(a_)) * 0.01
    X, Z = X - np.interp(0, s_, X), Z - np.interp(0, s_, Z)

    def sheet(side):
        def put(v):
            x, z, a = (np.interp(v[:, 0], s_, k) for k in (X, Z, a_))
            return np.stack([side * (x + v[:, 2] * np.sin(a)) * size, v[:, 1], front + (z + v[:, 2] * np.cos(a)) * size], 1)
        return put

    form = np.array([(0.42, 1.1), (0.62, 2.75), (1.80, 3.72), (4.5, 3.95), (7.6, 3.68), (9.7, 2.45), (10.45, 0.45), (10.25, -1.65), (9.0, -3.25), (6.4, -3.95), (3.9, -3.55), (2.05, -2.10), (0.86, -0.45)])
    far = np.r_[0, np.cumsum(np.linalg.norm(np.diff(np.r_[form, form[:1]], axis=0), axis=1))]
    p = _loop_curve(far[:-1] / far[-1], form, np.arange(240) / 240)[::-1]
    w = _ways_out(p)
    rng = np.random.default_rng(seed)
    for side in (1, -1):
        put = sheet(side)
        _tiers(heap("frame"), p, w, [(0.10, -0.62), (0.03, -0.58), (0.0, -0.50), (0.0, -0.12), (0.012, -0.02), (0.05, 0.075), (0.12, 0.155), (0.22, 0.215), (0.34, 0.245), (0.60, 0.250), (0.70, 0.220), (0.745, 0.165), (0.775, 0.150), (0.86, 0.150), (0.93, 0.135), (0.975, 0.08), (0.99, 0.0), (0.99, -0.24)], put)
        # the glass, a little domed
        q = p - w * 0.975
        c = q.mean(0)
        k = np.linspace(0, 1, 15)[:, None, None]
        r = (q[None] * (1 - k) + c * k).reshape(-1, 2)
        dome = (0.26 * (1 - (1 - k) ** 2) * np.ones((15, 240, 1))).ravel()
        for h, out in ((0.02, 1), (-0.16, -1)):
            v = put(np.c_[r, dome + h])
            ahead = put(np.c_[r, dome + h + out * 0.1]) - v
            heap("lens").add(v, _facing(v, _quads(15, 240, round_n=True), ahead), (0, 0, 0), np.stack([r[:, 0], (r[:, 1] + 3) / 6, np.zeros(len(r))], 1))
        # soft padding behind it, that lies on the face
        roll = [(0.16, -0.50), (0.02, -0.62), (-0.14, -0.82), (-0.20, -1.10), (-0.14, -1.42), (0.06, -1.72), (0.36, -1.90), (0.68, -1.88), (0.92, -1.68), (1.02, -1.36), (1.00, -0.98), (0.92, -0.55)]
        wave = 1 + 0.035 * np.sin(np.arange(240) * 2 * np.pi / 240 * 9 + side) + 0.02 * rng.normal(0, 1, 24).repeat(10)
        rows = [np.c_[p - w * (d * np.ones(240) * wave)[:, None], np.full(240, h) * (1 + 0.10 * _ease(p[:, 0], 6, 9.5))] for d, h in roll]
        v = put(np.concatenate(rows))
        c = put(np.concatenate([np.c_[p - w * 0.45, np.full(240, -1.25)] for _ in roll]))
        heap("soft").add(v, _facing(v, _quads(len(roll), 240, round_n=True), v - c), (0, 0.1, 0))
        # screws and holes for air
        for at, r, kind in ((0.03, 0.15, "hole"), (0.12, 0.10, "hole"), (0.21, 0.15, "hole"), (0.335, 0.17, "screw"), (0.41, 0.17, "screw"), (0.60, 0.10, "hole"), (0.70, 0.10, "hole"), (0.86, 0.15, "screw")):
            i = int(at * 240)
            m = p[i] - w[i] * 0.45
            a = np.arange(16) * np.pi / 8
            d = np.stack([np.cos(a), np.sin(a)], 1)
            _tiers(heap("bright"), m + d * r, d, [(-0.035, 0.235), (-0.03, 0.262), (0.0, 0.270), (0.025, 0.255), (0.03, 0.20)] if kind == "hole" else [(0, 0.24), (0, 0.285), (0.02, 0.300), (0.07, 0.310)], put, close=kind == "screw")
            _flat_fill(heap("dark"), [m + d * (r - 0.02)] if kind == "hole" else [m + np.array([[-0.09, -0.018], [0.09, -0.018], [0.09, 0.018], [-0.09, 0.018]])], lambda q, h=0.25 if kind == "hole" else 0.312: put(np.c_[q, np.full(len(q), h)]), put(np.array([[m[0], m[1], 1.0]]))[0] - put(np.array([[m[0], m[1], 0.0]]))[0])
        # the plate at the nose
        q, z = _round_plate(1.0, 1.15, 0.20, 5, middle=(0.62, 1.35))
        _tiers(heap("bright"), q, z, [(0, 0.05), (0, 0.27), (0.02, 0.30), (0.05, 0.31)], put, close=True)
        # the lug at the side, the ring in it
        q, z = _round_plate(1.25, 2.3, 0.30, 5, middle=(10.6, -0.15))
        _tiers(heap("bright"), q, z, [(0, -0.34), (0, -0.22), (0.02, -0.19), (0.05, -0.18)], put, close=True)
        ring, _ = _round_plate(1.05, 3.45, 0.22, 6, middle=(11.4, -0.15))
        v = put(np.c_[ring, np.full(len(ring), -0.20) - 0.10 * (ring[:, 0] - 10.85)])
        heap("bright").add(*_wire(v, put(np.c_[ring, np.full(len(ring), 1.0)]) - put(np.c_[ring, np.zeros(len(ring))]), 0.11, True))
    pin = np.array([[0, 0.72, 0], [0, 0.74, 0], [0, 1.96, 0], [0, 1.98, 0]]) + [0, 0, front + 0.24]
    heap("bright").add(*_wire(pin, [0, 0, 1], np.array([0.15, 0.17, 0.17, 0.15])))
    # the strap: from one ring round the back of the head to the other
    one = sheet(1)(np.array([[11.75, -0.15, -0.28]]))[0]
    half = head / 2
    line = np.array([one, [half + 0.95, -0.1, one[2] - 2.2], [half + 1.05, 0.1, -6.0], [half + 0.75, 0.3, -9.5], [half - 1.0, 0.4, -13.2], [half - 4.2, 0.4, -16.0], [0, 0.4, -16.9]])
    line = _through(np.r_[line, line[:-1][::-1] * [-1, 1, 1]], 14)
    if up:  # up a circle round the ears, and leaning back half as much: as a forehead does
        def lift(v, a=math.radians(up), b=math.radians(up * 0.48)):
            y, z = v[:, 1], v[:, 2] - front
            return np.stack([v[:, 0], 0.5 + (front + 5.5) * math.sin(a) + y * math.cos(b) + z * math.sin(b), -4.9 + (front + 5.5) * math.cos(a) - y * math.sin(b) + z * math.cos(b)], 1)

        for h in P.values():
            h.v = [lift(v) for v in h.v]
        one = lift(one[None])[0]
        back = np.array([one, [half + 0.95, one[1] + (3.3 - one[1]) * 0.55, one[2] * 0.45 - 3.6], [half + 1.0, 3.3, -7.4], [half + 0.35, 2.7, -11.0], [half - 1.6, 2.2, -14.2], [half - 4.6, 1.9, -16.3], [0, 1.8, -16.9]])
        line = _through(np.r_[back, back[:-1][::-1] * [-1, 1, 1]], 14)  # over the ears and round the back of the head
    if over is not None:
        k = 1 - np.linspace(-1, 1, len(line))[:, None] ** 10
        line = line + (np.asarray(over(line), float) - line) * k
        for _ in range(2):
            line[1:-1] = (line[:-2] + line[1:-1] * 2 + line[2:]) / 4
    g = _by_length(line, 0.25)
    out = g * [1, 0, 1] - [0, 0, -6.0]
    v, f, way = _ribbon(g, out, 3.0, 0.20)
    heap("strap").add(v, f, (0, 0.05, 0), way)
    slider = _by_length(line, 0.05)[62:86]
    v, f, _ = _ribbon(slider, slider * [1, 0, 1] - [0, 0, -6.0], 3.35, 0.42)
    heap("bright").add(v, f)
    looks = dict(frame=lambda: _alloy(frame, 0.30, 0.25), lens=lambda: _tinted(lens, math.sqrt(through), 0.12, 0.25, 0.03), soft=lambda: _calf("#1d1714", 0.35, 0.8, 0.50), bright=lambda: _plain_look("#d5d9de", 0.20, 1.0), dark=lambda: _plain_look("#08080a", 0.7), strap=lambda: _woven(strap, "sock", 0.1))
    return _as_worn("goggles", P, looks, location, turn)


# ---- a shoulder bag ----
def _crown_mark(at=(0.0, 0.0), size=1.0, line=0.075):
    """Our own mark: the outline of a crown over a bar. Gives lists of loops for _flat_fill, about 2.7 wide."""
    p = np.array([(-1.02, -0.70), (1.02, -0.70), (1.34, 0.52), (0.60, -0.02), (0.0, 0.86), (-0.60, -0.02), (-1.34, 0.52)]) * size
    a, b = _unit(p - np.roll(p, 1, 0)), _unit(np.roll(p, -1, 0) - p)
    n = np.stack([a[:, 1], -a[:, 0]], 1)
    mitre = _unit(n + np.stack([b[:, 1], -b[:, 0]], 1))
    mitre = mitre / np.maximum((mitre * n).sum(1), 0.42)[:, None] * line
    at = np.asarray(at, float)
    return [[p + mitre + at, p - mitre + at], [_round_plate(2.10 * size, 2 * line, line * 0.93, 4, middle=at + [0, -1.04 * size])[0]]]


def bag(location=(0, 0, 0), turn=0.0, strap=None, wide=17.8, high=21.0, deep=5.6, color="#482d29", metal="#d9c7a0", steel="#c9ccd0", ring_at=0.70, worn=0.3, seed=1):
    """A small leather bag to wear across the body. It stands on location (metres), front to -y; turn: degrees to the left, or three turns (x, y, z).
    strap: the places it runs along, in the scene, from the bag's left side (seen from its front) to its right one; six numbers a place also say what its
    outer side looks at. Without them it hangs from a peg. root["rings"]: where its two rings are, in the bag's own frame. Nothing on it is anybody's brand."""
    turn = turn if np.ndim(turn) else (0, 0, turn)
    root = bpy.data.objects.new("bag", None)
    bpy.context.scene.collection.objects.link(root)
    root.location, root.rotation_euler = location, [math.radians(k) for k in turn]
    rng = np.random.default_rng(seed)
    P = {}
    heap = lambda n: P.setdefault(n, _Heap())
    leather, thread = heap("leather"), heap("thread")
    W, H, D = wide, high, deep
    p, w = _round_plate(W, H, (2.6, 2.1, 2.1, 2.6), 16, middle=(0, H / 2 + 0.05))
    n = 260
    far = np.r_[0, np.cumsum(np.linalg.norm(np.diff(np.r_[p, p[:1]], axis=0), axis=1))]
    t = np.arange(n) / n * far[-1]
    p = np.stack([np.interp(t, far, np.r_[p, p[:1]][:, i]) for i in (0, 1)], 1)
    w = _ways_out(p)
    sway = lambda x, z: 0.10 * np.sin(x * 0.42 + 1) * np.sin(z * 0.33) + 0.05 * np.sin(x * 0.9 - z * 0.5 + 2)
    full = lambda x, z: 0.75 * (1 - (2 * x / W) ** 2).clip(0) ** 0.8 * (1 - (2 * z / H - 1) ** 2).clip(0) ** 0.8  # how far its middle bulges
    # front and back
    k = np.linspace(0, 1, 46)[:, None, None]
    c = p * [0.0, 1.0] * 0.45 + np.array([0, H / 2 * 0.55])
    r = (p[None] * (1 - k) + c[None] * k).reshape(-1, 2)
    inside = np.repeat(np.linspace(0, 1, 46), n) * 7.0
    dirt = np.exp(-inside / 0.35) * 0.55
    for s, much in ((-1, 1.0), (1, 0.35)):
        y = s * (D / 2 - 0.06 + (full(r[:, 0], r[:, 1]) + sway(r[:, 0], r[:, 1] + 3 * s) * _ease(inside, 0.3, 2.0)) * much)
        v = np.stack([r[:, 0], y, r[:, 1]], 1)
        leather.add(v, _facing(v, _quads(46, n, round_n=True), np.broadcast_to([0, s, 0.0], v.shape)), np.stack([0 * dirt, dirt, 0 * dirt], 1))
    # the side, a little drawn in, with two soft folds
    q = np.linspace(-1, 1, 25)
    draw = -0.28 * (1 - q[:, None] ** 2) + 0.05 * np.sin(q[:, None] * 3 + t[None] * 0.8) * (1 - q[:, None] ** 2)
    draw = draw - 0.42 * np.exp(-(q[:, None] / 0.16) ** 2) * _ease(p[None, :, 1], H * 0.45, H * 0.95) * (np.abs(w[None, :, 0]) > 0.5)
    v = np.stack([np.stack([p[:, 0] + w[:, 0] * d, np.full(n, y * (D / 2 - 0.10)), p[:, 1] + w[:, 1] * d], 1) for y, d in zip(q, draw)])
    way = np.broadcast_to(np.stack([w[:, 0], 0 * w[:, 0], w[:, 1]], 1), v.shape)
    leather.add(v, _facing(v.reshape(-1, 3), _quads(25, n, round_n=True), way.reshape(-1, 3)), np.stack([0 * draw, 0.45 * np.exp(-(1 - np.abs(q[:, None])) / 0.12) * np.ones((1, n)), np.exp(-(q[:, None] / 0.05) ** 2) * 0.5 * np.ones((1, n))], -1).reshape(-1, 3))
    # piping along both edges, and the seam beside it
    for s in (-1, 1):
        e = np.stack([p[:, 0] + w[:, 0] * 0.10, np.full(n, s * (D / 2 - 0.02)), p[:, 1] + w[:, 1] * 0.10], 1)
        heap("edge").add(*_wire(e, [0, 1.0, 0], 0.17, True))
        m = p - w * 0.42
        y = s * (D / 2 - 0.06 + full(m[:, 0], m[:, 1]) * (1.0 if s < 0 else 0.35)) + s * 0.012
        g = np.stack([m[:, 0], y, m[:, 1]], 1)
        thread.add(*_threads_along(np.r_[g, g[:1]], np.broadcast_to([0, s, 0.0], (n + 1, 3)), 0.30, 0.10, 0.032, 0.03))

    # the flap: from the back over the top and down the front
    down = H * 0.58
    y0, top_, bend = D / 2 + 0.42, H + 0.58, 0.58  # it goes round the piping, not through it
    k = np.linspace(0, np.pi / 2, 16)
    path = np.array([(y0 - 0.12, H - 3.4), (y0, H - 1.2)] + [(y0 - bend * (1 - math.cos(a)), top_ - bend * (1 - math.sin(a))) for a in k] + [(0, top_ + 0.07)]
                    + [(bend * (1 - math.cos(a)) - y0, top_ - bend * (1 - math.sin(a))) for a in k[::-1]] + [(-y0, H - 1.4), (-y0 - 0.02, H - 4.0), (0.12 - y0, H - down)])
    s = np.r_[0, np.cumsum(np.linalg.norm(np.diff(path, axis=0), axis=1))]
    at = np.r_[np.arange(0, s[-1] - 0.5, 0.14), s[-1] - 0.5 + 0.5 * np.sin(np.linspace(0, np.pi / 2, 9))]
    path = np.stack([np.interp(at, s, path[:, i]) for i in (0, 1)], 1)
    for _ in range(4):
        path[1:-1] = (path[:-2] + path[1:-1] * 2 + path[2:]) / 4
    left = s[-1] - at
    corner = 3.0
    half = (W / 2 + 0.28) - corner * (1 - np.sqrt(1 - (1 - (left / corner).clip(0, 1)) ** 2))
    a = np.linspace(-1, 1, 111)
    a = np.sign(a) * (1 - (1 - np.abs(a)) ** 1.25)
    x = a[None] * half[:, None]
    near = np.minimum((1 - np.abs(a))[None] * half[:, None], left[:, None])
    go = _unit(np.gradient(path, axis=0))
    ny, nz = go[:, 1], -go[:, 0]  # outwards: back, up, front
    sign = np.sign(ny[2] if abs(ny[2]) > 0.1 else 1)
    ny, nz = ny * sign, nz * sign
    front = _ease(at, s[-1] - down, s[-1] - down + 3.5)[:, None]
    z = path[:, 1:2] * np.ones(x.shape)
    lie = front * (full(x, z) + sway(x, z - 3) * 0.8) - 0.22 * (np.abs(a[None]) ** 6) * _ease(z, H - 1.5, H + 0.3) + 0.10 * np.sin(x * 0.5 + 0.6) * np.exp(-((z - H) / 1.5) ** 2)
    base = np.stack([x, path[:, :1] + ny[:, None] * lie, z + nz[:, None] * lie], -1)
    way = np.stack([0 * x, ny[:, None] * np.ones(x.shape), nz[:, None] * np.ones(x.shape)], -1)
    thick = 0.16 * np.sqrt(1 - (1 - (near / 0.13).clip(0, 1)) ** 2) - 0.022 * np.exp(-((near - 0.38) / 0.06) ** 2)
    mark = np.stack([0 * near, 0.25 * np.exp(-near / 0.25), 0 * near], -1).reshape(-1, 3)
    f = _quads(*x.shape)
    top = base + way * thick[..., None]
    leather.add(top, _facing(top.reshape(-1, 3), f, way.reshape(-1, 3)), mark)
    low = base - way * (thick * 0.9)[..., None]
    heap("inside").add(low, _facing(low.reshape(-1, 3), f, -way.reshape(-1, 3)))
    rim = np.concatenate([base[:, 0], base[-1, 1:-1], base[::-1, -1]])
    heap("edge").add(*_wire(_by_length(rim, 0.12), [0, 1.0, 0.05], 0.150))
    line = []
    for i in range(12, len(at)):  # its seam runs beside the edge, round the corners
        d = near[i, :56]
        if d.max() > 0.38:
            line.append(np.interp(0.38, d, np.arange(56)))
        else:
            break
    i = np.arange(12, 12 + len(line))
    pick = lambda A, i, j: np.stack([np.array([np.interp(b, np.arange(A.shape[1]), A[a, :, q]) for a, b in zip(i, j)]) for q in range(3)], 1)
    j = np.array(line)
    e = i[-1]
    across = np.linspace(j[-1], 110 - j[-1], 90)[1:-1]
    seam = [np.concatenate([pick(A, i, j), pick(A, np.full(88, e), across), pick(A, i[::-1], 110 - j[::-1])]) for A in (top, way)]
    g = _by_length(np.c_[seam[0], seam[1]], 0.06)
    thread.add(*_threads_along(g[:, :3], g[:, 3:], 0.30, 0.10, 0.032, 0.03))

    # the lock over its edge: a plain plate with our mark
    z0 = H - down - 0.55
    row = int(np.argmin(np.abs(path[:, 1] - z0 - 1.9) + 99 * (path[:, 0] > 0)))
    y1 = float(top[row, 55, 1])
    lean = math.atan2(top[row - 6, 55, 1] - top[row + 6, 55, 1], top[row - 6, 55, 2] - top[row + 6, 55, 2])
    put = lambda v: np.stack([v[:, 0], y1 - 0.02 + v[:, 1] * math.sin(lean) - v[:, 2] * math.cos(lean), z0 + v[:, 1] * math.cos(lean) + v[:, 2] * math.sin(lean)], 1)
    q, z_ = _round_plate(4.5, 3.1, 0.42, 7)
    _tiers(heap("plate"), q, z_, [(0, -0.75), (0, 0.13), (0.012, 0.165), (0.045, 0.19), (0.10, 0.20), (0.22, 0.20), (0.25, 0.185), (0.28, 0.185)], put)
    _flat_fill(heap("plate"), [q - z_ * 0.28], lambda v: put(np.c_[v, np.full(len(v), 0.185)]), (0, -1, 0))
    for loops in _crown_mark((0, 0.10), 0.92, 0.065):
        _flat_fill(heap("mark"), loops, lambda v: put(np.c_[v, np.full(len(v), 0.1865)]), (0, -1, 0))
    for x_, y_ in ((-1.87, 1.17), (1.87, 1.17), (-1.87, -1.17), (1.87, -1.17)):
        q, z_ = _round_plate(0.2, 0.2, 0.099, 4, middle=(x_, y_))
        _tiers(heap("plate"), q, z_, [(0, 0.17), (0, 0.205), (0.03, 0.222)], put, close=True)

    # a tab, a ring and a clasp on each side, then the strap
    rings = {}
    for s in (-1, 1):
        x0, z1 = s * (W / 2 - 0.05), H - 2.5
        tab = _through(np.array([(x0 + s * 0.02, z1 - 4.6), (x0 + s * 0.10, z1 - 2.4), (x0 + s * 0.16, z1 - 0.8), (x0 + s * 0.42, z1 + 0.10), (x0 + s * 0.78, z1 + 0.12), (x0 + s * 0.86, z1 - 0.22), (x0 + s * 0.52, z1 - 0.70), (x0 + s * 0.38, z1 - 2.4), (x0 + s * 0.30, z1 - 4.5)]), 9)
        tab = np.stack([tab[:, 0], 0 * tab[:, 0], tab[:, 1]], 1)
        t_ = _unit(np.gradient(tab, axis=0))
        v, f, _ = _ribbon(tab, np.stack([-t_[:, 2], 0 * t_[:, 0], t_[:, 0]], 1), 1.7, 0.20)
        leather.add(v, f, (0, 0.05, 0))
        for y_ in (-0.62, 0.62):
            m = tab[-26:-3] + [s * 0.105, y_, 0]
            thread.add(*_threads_along(_by_length(m, 0.06), np.broadcast_to([s, 0, 0.0], (len(_by_length(m, 0.06)), 3)), 0.28, 0.10, 0.030, 0.03))
        a = np.arange(14) * np.pi / 7
        d = np.stack([np.cos(a), np.sin(a)], 1)
        _tiers(heap("steel"), d * 0.27, d, [(0, 0.0), (0.01, 0.07), (0.06, 0.12), (0.14, 0.145)], lambda v, s=s, x=tab[-14, 0] + s * 0.10, z=z1 - 3.3: np.stack([x + s * v[:, 2], v[:, 0], z + v[:, 1]], 1), close=True)
        middle = np.array([x0 + s * 0.62, 0, z1 - 0.18])
        ring = np.array([(0.0, -1.05), (0.0, 1.05), (0.75, 1.02), (1.30, 0.62), (1.50, 0.0), (1.30, -0.62), (0.75, -1.02)])
        far = np.r_[0, np.cumsum(np.linalg.norm(np.diff(np.r_[ring, ring[:1]], axis=0), axis=1))]
        ring = _round_off(ring, 0.30, 6)[0]
        rings[s] = [middle, ring]
    root["rings"] = [list((rings[s][0] + [s * 1.5, 0, 0.6]) * 0.01) for s in (-1, 1)]
    back_ = root.matrix_basis.inverted() if hasattr(root, "matrix_basis") else root.matrix_world.inverted()
    if strap is None:
        k = np.linspace(-1, 1, 25)
        q = np.stack([(W / 2 + 1.6) * np.sign(k) * np.abs(k) ** 0.62 * 0.98, 0 * k, H - 1.5 + 52 * (1 - np.abs(k) ** 1.9)], 1)
        out_ = None
    else:
        q = np.asarray(strap, float)
        out_ = np.array([back_.to_3x3() @ Vector(k) for k in q[:, 3:6]]) if q.shape[1] >= 6 else None
        q = np.array([back_ @ Vector(k) for k in q[:, :3]]) * 100
    q = _by_length(_through(np.c_[q, out_] if out_ is not None else q, 14), 0.20)
    if out_ is None:  # its outer side looks away from what it runs round
        away = q[:, :3] - (q[:, :3].min(0) + q[:, :3].max(0)) / 2
        go = _unit(np.gradient(q[:, :3], axis=0))
        away = away - go * (away * go).sum(1, keepdims=True)
        flat = np.linalg.norm(np.cross(q[-1, :3] - q[0, :3], q[len(q) // 2, :3] - q[0, :3]))
        out_ = _unit(away) if flat > 1 else np.broadcast_to([0, -1.0, 0], away.shape)
        q = np.c_[q, out_]
    far = np.r_[0, np.cumsum(np.linalg.norm(np.diff(q[:, :3], axis=0), axis=1))]
    for s, e in ((-1, 0), (1, -1)):
        middle, ring = rings[s]
        start = middle + np.array([s * 0.2, 0, 0.0])
        pull = _unit(q[60 if e == 0 else -61, :3] - start)
        # the ring turns in its tab towards the pull
        out2 = _unit(pull * [1, 0, 1] + [s * 0.15, 0, 0])
        v = middle + ring[:, :1] * out2 + ring[:, 1:] * np.array([0, 1.0, 0])
        heap("steel").add(*_wire(v, np.cross(out2, [0, 1.0, 0]), 0.16, True))
        hold = middle + out2 * 1.36
        # the clasp: a long eye with a gate, a barrel that turns, a loop for the strap
        n_ = q[4 if e == 0 else -5, 3:6]
        n_ = _unit(n_ - pull * (n_ @ pull))
        side = np.cross(pull, n_)
        eye = np.array([(-0.18, 0.0), (0.10, 0.52), (0.85, 0.66), (1.60, 0.52), (2.05, 0.0), (1.60, -0.52), (0.85, -0.66), (0.10, -0.52)])
        k = np.r_[0, np.cumsum(np.linalg.norm(np.diff(np.r_[eye, eye[:1]], axis=0), axis=1))]
        eye = _loop_curve(k[:-1] / k[-1], eye, np.arange(56) / 56)
        v = hold + eye[:, :1] * pull + eye[:, 1:] * n_
        fat = np.where(eye[:, 1] < -0.1, 0.13, 0.18)
        heap("steel").add(*_wire(v, side, (fat, fat * 1.1), True))
        heap("steel").add(*_pebble(hold + pull * 1.15 - n_ * 0.80, [pull, n_, side], (0.26, 0.13, 0.10), 7, 12))
        c_ = lambda k: hold + pull * k
        heap("steel").add(*_wire(np.array([c_(2.10), c_(2.14), c_(2.24), c_(2.30), c_(2.36), c_(2.62), c_(2.68), c_(2.74)]), n_, np.array([0.24, 0.30, 0.31, 0.24, 0.33, 0.33, 0.31, 0.20])))
        loop, _ = _round_plate(1.00, 2.62, 0.22, 6)
        v = c_(3.22) + loop[:, :1] * pull + loop[:, 1:] * side
        heap("steel").add(*_wire(v, n_, 0.14, True))
        end = c_(3.62)
        # from there the strap swings into its way
        k = 19.0
        i = np.searchsorted(far, k) if e == 0 else len(far) - np.searchsorted(far[-1] - far[::-1], k)
        on = _unit(q[min(i + 3, len(q) - 1), :3] - q[max(i - 3, 0), :3]) * (1 if e == 0 else -1)
        k, wide_ = np.linspace(0, 1, 90)[:, None], np.linalg.norm(q[i, :3] - end)
        lead = end * (2 * k ** 3 - 3 * k ** 2 + 1) + pull * wide_ * (k ** 3 - 2 * k ** 2 + k) + q[i, :3] * (3 * k ** 2 - 2 * k ** 3) + on * wide_ * (k ** 3 - k ** 2)
        ways = _unit(n_ * (1 - np.linspace(0, 1, len(lead)))[:, None] + q[i, 3:6] * np.linspace(0, 1, len(lead))[:, None])
        lead = np.c_[lead, ways]
        if e == 0:
            first, i0 = lead, i + 1
        else:
            last, i1 = lead[::-1], i
    q = _by_length(np.concatenate([first, q[i0:i1], last]), 0.16)
    for _ in range(3):
        q[1:-1] = (q[:-2] + q[1:-1] * 2 + q[2:]) / 4
    q[:, 3:6] = _unit(q[:, 3:6])
    far = np.r_[0, np.cumsum(np.linalg.norm(np.diff(q[:, :3], axis=0), axis=1))]
    cut_ = [(0.0, far[-1])]
    if ring_at:
        m = far[-1] * ring_at
        cut_ = [(0.0, m - 1.05), (m + 1.05, far[-1])]
        c, n_, go = (np.array([np.interp(m, far, q[:, i]) for i in range(j, j + 3)]) if j < 6 else None for j in (0, 3, 6))
        go = _unit(np.array([np.interp(m + 0.5, far, q[:, i]) - np.interp(m - 0.5, far, q[:, i]) for i in range(3)]))
        a = np.arange(40) * np.pi / 20
        v = c + n_ * 0.06 + 1.22 * (np.cos(a)[:, None] * go + np.sin(a)[:, None] * np.cross(n_, go))
        heap("steel").add(*_wire(v, n_, 0.17, True))
    for a, b in cut_:
        on = (far >= a) & (far <= b)
        g = q[on]
        s_ = far[on] - far[on][0]
        ends = np.minimum(s_, s_[-1] - s_)
        fat = 0.24 + 0.26 * (1 - _ease(ends, 3.4, 3.7)) - 0.10 * (1 - _ease(ends, 0.0, 0.3))  # folded back on itself at its ends
        lift = g[:, 3:6] * (fat[:, None] / 2 - 0.12)
        v, f, w_ = _ribbon(g[:, :3] + lift * 0, g[:, 3:6], 2.2 - 0.25 * (1 - _ease(ends, 0.0, 0.8)), fat)
        heap("strap").add(v, f, (0, 0.05, 0))
        go = _unit(np.gradient(g[:, :3], axis=0))
        side = np.cross(go, g[:, 3:6])
        for y_ in (-0.82, 0.82):
            m = g[:, :3] + side * y_ + g[:, 3:6] * (fat[:, None] / 2 + 0.004)
            keep = ends > 0.5
            thread.add(*_threads_along(m[keep], g[keep, 3:6], 0.30, 0.10, 0.030, 0.03))
        for e in (0, -1):
            i = np.argmin(np.abs(s_ - (2.6 if e == 0 else s_[-1] - 2.6)))
            heap("steel").add(*_pebble(g[i, :3] + g[i, 3:6] * (fat[i] / 2), [go[i], side[i], g[i, 3:6]], (0.26, 0.26, 0.10), 7, 14))
    dark = "#%02x%02x%02x" % tuple(int(int(color[i:i + 2], 16) * 0.55) for i in (1, 3, 5))
    warm = "#%02x%02x%02x" % tuple(min(255, int(int(color[i:i + 2], 16) * 1.45 + 14)) for i in (1, 3, 5))
    looks = dict(leather=lambda: _calf(color, worn, 1.25, 0.44, warm), edge=lambda: _calf(dark, worn, 0.5, 0.38, warm), inside=lambda: _calf(dark, 0.1, 0.8, 0.6, warm), strap=lambda: _calf(color, worn + 0.1, 0.9, 0.46, warm), thread=lambda: _plain_look(warm, 0.7),
                 plate=lambda: _plain_look(metal, 0.20, 1.0), mark=lambda: _plain_look("#5d4f36", 0.35, 1.0), steel=lambda: _plain_look(steel, 0.18, 1.0))
    for name, h in P.items():
        h.make("bag " + name, looks[name](), False, root)
    return root
