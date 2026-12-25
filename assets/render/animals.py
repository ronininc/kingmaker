# Animals, written as code. So far one: an eagle, big enough to carry a grown person.
# Every feather is a net of its own with shaft, vanes and splits, and they lie over each other like tiles, from the tail to the head.
# Runs after people.py and wear.py, in the same space.
import zlib

import numpy as np


# ---- feathers ----
# outline: where the full breadth begins, how long its end is in half breadths (1 is a half circle), how full that is. rows, across: how fine; few: across, for one far off. slant: how much the barbs lean to the tip.
_PLUMES = {
    "scale": dict(rise=0.34, ball=1.25, full=2.0, rows=16, across=(0, 0.22, 0.50, 0.78, 0.92, 1), few=(0, 0.55, 1), slant=0.55),
    "covert": dict(rise=0.22, ball=1.45, full=2.0, rows=24, across=(0, 0.12, 0.34, 0.58, 0.80, 0.93, 1), few=(0, 0.55, 1), slant=0.75),
    "flight": dict(rise=0.10, ball=1.25, full=2.1, rows=120, across=(0, 0.05, 0.16, 0.34, 0.54, 0.72, 0.86, 0.95, 1), few=(0, 0.06, 0.4, 0.8, 1), slant=0.95),
    "tail": dict(rise=0.05, ball=2.0, full=2.1, rows=120, across=(0, 0.05, 0.16, 0.34, 0.54, 0.72, 0.86, 0.95, 1), few=(0, 0.06, 0.4, 0.8, 1), slant=0.95),
    "narrow": dict(rise=0.40, ball=5.0, full=1.45, rows=8, across=(0, 0.45, 1), few=(0, 1), slant=0.8),
    "soft": dict(rise=0.30, ball=4.4, full=1.6, rows=14, across=(0, 0.25, 0.55, 0.82, 1), few=(0, 0.55, 1), slant=1.1),
}


def _plume_line(shape, rows, slim=8.0):
    """Half the outline of a feather that is slim times as long as half its breadth: how far along it (0 to 1) and how broad it is there, closer together at its round end."""
    s = _PLUMES[shape]
    end = 1 - min(0.62, s["ball"] / slim)
    n = max(5, int(rows * (0.42 if rows > 60 else 0.62)))
    a = np.r_[np.linspace(0, end, rows - n, endpoint=False), end + (1 - end) * np.sin(np.linspace(0, np.pi / 2, n))]
    x = ((a - end) / (1 - end)).clip(0, 1)
    h = _ease(a, -s["rise"] * 0.35, s["rise"]) * (1 - x ** s["full"]).clip(0) ** (1 / s["full"])
    return a, h


def _feathers(rng, base, ahead, up, long, wide, shape="scale", bend=0.0, arch=0.12, lean=0.0, sweep=0.0, uneven=0.0, kind=0.0, splits=0, gap=0.35, tear=(0.18, 0.62), rows=None, quill=0.0, frayed=0.02, rim=True):
    """Many feathers at once. base, ahead, up: where each begins, where it points, which way its upper side looks. long: its length, wide: half its breadth, in centimetres.
    bend: how far it curves down along its length (degrees). arch: how much its vanes hang. lean: turned about its shaft. sweep: curved in its own plane, a share of its length.
    uneven: one vane broader than the other. kind: 0 brown, 1 dark, 2 white, and below 0, down to -1, the paler brown of the small ones at a wing's front edge. splits: about how many places where its barbs have come apart, gap: how wide, tear: how deep, from and to (shares of its breadth). quill: the shaft's radius at its base. rim: whether its edge is paler.
    Gives points, faces, marks (how far from the edge, how far along, kind) and ways (which barb, how far across, a number of its own)."""
    base = np.asarray(base, float).reshape(-1, 3)
    n = len(base)
    many = lambda k: np.broadcast_to(np.asarray(k, float), n).astype(float)
    long, wide, bend, arch, lean, sweep, uneven, kind = (many(k) for k in (long, wide, bend, arch, lean, sweep, uneven, kind))
    ahead = _unit(np.broadcast_to(np.asarray(ahead, float), (n, 3)))
    side = _unit(np.cross(np.broadcast_to(np.asarray(up, float), (n, 3)), ahead))
    top = np.cross(ahead, side)
    c, s = np.cos(np.radians(lean))[:, None], np.sin(np.radians(lean))[:, None]
    side, top = side * c + top * s, top * c - side * s
    said = _PLUMES[shape]
    a, h = _plume_line(shape, rows or said["rows"], float(np.median(long / wide)))
    t = np.array(said["across" if (rows or 999) > 0.7 * said["rows"] else "few"], float)
    R, K = len(a), len(t)
    w = np.r_[-t[:0:-1], t]  # across, from one edge over the shaft to the other
    C, sign, off = len(w), np.sign(w), np.abs(w)
    own = rng.random(n)
    edge = long[:, None] * a[None]  # where the barbs end, along the feather
    half = wide[:, None] * h[None] * (1 + 0.05 * np.sin(a[None] * 9 + own[:, None] * 40))
    root = np.maximum.accumulate(np.maximum(edge - half * said["slant"], edge * 0.55), 1)
    broad = half[..., None] * (1 + uneven[:, None, None] * sign)
    along = root[..., None] + (edge - root)[..., None] * off ** 1.3
    across = broad * w
    rag = rng.normal(0, 1, (n, R, 2))[..., np.where(sign > 0, 1, 0)] * (off > 0.9)
    along = along + rag * (frayed * wide[:, None, None] * 0.6)
    across = across * (1 - np.abs(rag) * frayed * 0.5)
    gone = np.zeros((n, R - 1, C - 1), bool)
    at = np.arange(R)[None, :, None]
    for _ in range(int(splits)):  # a split: two neighbouring barbs stand apart, from the edge inwards
        k = rng.uniform(0.45, 0.975, n)
        where = np.array([np.argmin(np.abs(a - x)) for x in k]) + 0.5
        deep, which, some = rng.uniform(*tear, n), rng.choice([-1, 1], n), rng.random(n) < 0.60
        on = ((off[None] - 1 + deep[:, None]) / deep[:, None]).clip(0, 1) * (sign[None] == which[:, None]) * some[:, None]
        d = at - where[:, None, None]
        pull = gap * wide * rng.uniform(0.25, 1.0, n)
        along = along + np.sign(d) * np.exp(-np.abs(d) / (R * 0.05)) * on[:, None] * pull[:, None, None] * 0.5
        middle = (off[1:] + off[:-1]) / 2
        cut_ = (middle[None] > 1 - deep[:, None]) & (np.sign(w[1:] + w[:-1])[None] == which[:, None]) & some[:, None]
        gone[np.arange(n), where.astype(int).clip(0, R - 2)] |= cut_
        i = np.flatnonzero(cut_.any(1))  # its inner end is a point
        r, c_ = where[i].astype(int).clip(0, R - 2), np.where(which[i] > 0, cut_[i].argmax(1), C - 1 - cut_[i][:, ::-1].argmax(1))
        for k in (along, across):
            m = (k[i, r, c_] + k[i, r + 1, c_]) / 2
            k[i, r, c_], k[i, r + 1, c_] = m * 0.95 + k[i, r, c_] * 0.05, m * 0.95 + k[i, r + 1, c_] * 0.05
    # height over its own plane: hanging vanes, a raised shaft, small waves towards the edge
    r = across / wide[:, None, None]
    high = -arch[:, None, None] * wide[:, None, None] * r ** 2 + wide[:, None, None] * 0.030 * off ** 2 * np.sin(along / wide[:, None, None] * 2.3 + own[:, None, None] * 30 + sign * 1.3)
    high = high + (0.012 * wide[:, None, None] * (off == 0) if not np.any(quill) else 0)
    k = np.radians(np.where(np.abs(bend) < 0.05, 0.05, bend)) / long
    turn = k[:, None, None] * along
    x, z = np.sin(turn) / k[:, None, None] + high * np.sin(turn), -(1 - np.cos(turn)) / k[:, None, None] + high * np.cos(turn)
    y = across + (sweep * long)[:, None, None] * (along / long[:, None, None]) ** 2
    v = base[:, None, None] + ahead[:, None, None] * x[..., None] + side[:, None, None] * y[..., None] + top[:, None, None] * z[..., None]
    i = np.arange(R * C).reshape(R, C)
    f = np.stack([i[1:, :-1], i[1:, 1:], i[:-1, 1:], i[:-1, :-1]], -1)[None] + (np.arange(n) * R * C)[:, None, None, None]
    f = f[~gone]
    inside = np.minimum(broad * (1 - off), (long[:, None, None] - along) * 0.9)
    mark = np.stack([inside.clip(0) + (0 if rim else 5), along / long[:, None, None], np.broadcast_to(kind[:, None, None], along.shape)], -1)
    way = np.stack([np.broadcast_to(root[..., None] * {"narrow": 1.8, "soft": 1.3}.get(shape, 1.0), along.shape), across, np.broadcast_to(own[:, None, None], along.shape)], -1)
    out = [(v.reshape(-1, 3), f.reshape(-1, 4), mark.reshape(-1, 3), way.reshape(-1, 3))]
    if np.any(quill):  # the shaft: a half round bar on the vanes, thinner to the tip
        g = long[:, None] * np.linspace(0, 0.985, 40)[None]
        fat = many(quill)[:, None] * (1 - 0.90 * np.linspace(0, 1, 40)[None] ** 0.9)
        b = np.linspace(0, np.pi, 6)
        turn = k[:, None] * g
        cx, cz = np.sin(turn) / k[:, None], -(1 - np.cos(turn)) / k[:, None]
        rise = fat[..., None] * (np.sin(b) * 0.9 - 0.12)
        x, z, y = cx[..., None] + rise * np.sin(turn)[..., None], cz[..., None] + rise * np.cos(turn)[..., None], fat[..., None] * np.cos(b) + ((sweep * long)[:, None] * (g / long[:, None]) ** 2)[..., None]
        q = base[:, None, None] + ahead[:, None, None] * x[..., None] + side[:, None, None] * y[..., None] + top[:, None, None] * z[..., None]
        i = np.arange(40 * 6).reshape(40, 6)
        f = np.stack([i[:-1, :-1], i[:-1, 1:], i[1:, 1:], i[1:, :-1]], -1)[None] + (np.arange(n) * 240)[:, None, None, None]
        mark = np.stack([np.full(x.shape, -1.0), np.broadcast_to((g / long[:, None])[..., None], x.shape), np.broadcast_to(kind[:, None, None], x.shape)], -1)
        out.append((q.reshape(-1, 3), f.reshape(-1, 4), mark.reshape(-1, 3), np.zeros((q.size // 3, 3))))
    return out


def _tufts(rng, base, ahead, up, long, thick=0.045, bend=20.0, loose=0.22, count=9):
    """Down: tufts of thin strands, count from every place in base; loose: how far they stand apart. Gives points, faces and marks like _feathers, the number along each strand from 0 to 1."""
    n = len(base)
    own = np.repeat(rng.random(n), count)
    base, ahead, up, long = (np.repeat(np.asarray(k, float).reshape(n, -1), count, 0) for k in (base, ahead, up, np.broadcast_to(long, n)))
    N = len(base)
    side = _unit(np.cross(up, ahead))
    d = _unit(ahead + side * rng.normal(0, loose, (N, 1)) + up * rng.normal(0.05, loose * 0.5, (N, 1)))
    side = _unit(np.cross(up, d))
    top = np.cross(d, side)
    base = base + side * rng.normal(0, 0.5, (N, 1))
    long = long[:, 0] * rng.uniform(0.6, 1.15, N)
    t = np.linspace(0, 1, 6)
    k = np.radians(bend + rng.normal(0, 14, N))
    k = np.where(np.abs(k) < 0.02, 0.02, k)
    sway = rng.normal(0, 0.12, N)
    turn = k[:, None] * t
    line = base[:, None] + (d[:, None] * (np.sin(turn) / k[:, None])[..., None] - top[:, None] * ((1 - np.cos(turn)) / k[:, None])[..., None] + side[:, None] * (sway[:, None] * t ** 2)[..., None]) * long[:, None, None]
    fat = thick * (1 - 0.85 * t ** 1.5)
    v = np.stack([line - side[:, None] * fat[None, :, None], line + side[:, None] * fat[None, :, None]], 2)
    i = np.arange(12).reshape(6, 2)
    f = (np.stack([i[1:, 0], i[1:, 1], i[:-1, 1], i[:-1, 0]], -1)[None] + (np.arange(N) * 12)[:, None, None]).reshape(-1, 4)
    return v.reshape(-1, 3), f, np.broadcast_to(t[None, :, None], (N, 6, 2)).reshape(-1), np.repeat(own, 12)


def _plumage(brown="#685a4b", edge="#d0b08a", dark="#403b38", white="#ece9e2", shaft="#c9b592", tan="#c8a77c"):
    """What feathers are made of: fine barbs, a paler rim, a light shaft, a little light that comes through from behind."""

    def make(name):
        m = bpy.data.materials.new(name)
        m.use_nodes = True
        t = m.node_tree
        g = _Nodes(t)
        b = t.nodes["Principled BSDF"]
        inside, along, kind = g.xyz(g.stored("mark"))
        barb, across, own = g.xyz(g.stored("way"))
        off = g.math("ABSOLUTE", across)
        fine = g.noise(g.join(barb * 5.0, across * 0.35, own * 90.0), 1.0, 3, 0.6)  # streaks that run along the barbs
        broad = g.noise(g.join(barb * 0.30, across * 0.22, own * 70.0), 1.0, 3, 0.6)
        line = g.math("SINE", barb * 34.0 + own * 50.0 + fine * 9.0) * 0.5 * g.line(broad, 0.35, 0.65, 0.35, 1.0) + 0.5  # the barbs themselves, not quite evenly: even lines would shimmer from afar
        white_ = g.math("ADD", kind, -1.0, clamp=True)
        tone = g.line(own, 0.0, 1.0, 0.72, 1.24) * g.line(fine, 0.25, 0.75, 0.70, 1.26) * g.line(broad, 0.3, 0.7, 0.86, 1.12) * g.between(1.0, g.line(line, 0.0, 1.0, 0.86, 1.10), g.math("MINIMUM", kind, 1.0) * (white_ * -0.65 + 1.0))
        rim = g.step(inside, 0.75, 0.0) * g.line(broad, 0.3, 0.7, 0.35, 0.85)
        core = g.step(off, 2.4, 0.2) * g.step(along, 0.95, 0.45)
        plain = g.blend(rgb(brown), rgb(tan), kind * -1.0)  # marks below 0: the small ones at the wing's front edge
        c = g.blend(plain, rgb(edge), g.math("ADD", rim, g.step(along, 0.45, 1.0) * 0.15, clamp=True))
        c = g.blend(c, g.shade(plain, 0.39), core * 0.65)
        d = g.blend(rgb(dark), _times(rgb(brown), (1.25, 1.15, 1.10)), g.math("ADD", g.step(inside, 0.9, 0.05) * 0.45, g.step(broad, 0.42, 0.75) * 0.20, clamp=True))
        w = g.blend(rgb(white), _times(rgb(white), (0.62, 0.64, 0.68)), g.math("ADD", g.step(along, 0.60, 0.0) * 0.6, g.step(fine, 0.52, 0.70) * 0.35, clamp=True))
        c = g.blend(g.blend(c, d, g.math("MINIMUM", kind, 1.0)), w, white_)
        bar = g.step(inside, -0.4, -0.6)  # the shaft itself is marked -1
        c = g.blend(c, g.blend(rgb(shaft), _times(rgb(shaft), (0.30, 0.27, 0.26)), g.math("MINIMUM", kind, 1.0) * g.line(along, 0.15, 1.0, 0.25, 1.0)), bar)
        c = g.shade(c, g.between(tone, 1.0, bar))
        g.put(b.inputs["Base Color"], c)
        g.put(b.inputs["Roughness"], g.between(g.line(fine, 0.3, 0.7, 0.58, 0.80), 0.35, bar))
        g.put(b.inputs["Normal"], g.out(g.node("Bump", {"Strength": 0.45, "Distance": 0.01, "Height": g.between(line * 0.034 * (white_ * -0.70 + 1.0) + fine * 0.07 * (white_ * -0.45 + 1.0), 0.0, bar)}), "Normal"))
        b.inputs["IOR"].default_value = 1.45
        g.put(b.inputs["Specular IOR Level"], g.between(0.015, 0.25, bar))  # only the shaft shines: on the barbs a mirror of the sky would make the dark ones blue in the shade, and as light as the pale ones against the sun
        glow = g.node("BsdfTranslucent", {"Color": g.shade(c, 1.25)})
        mix = g.node("MixShader")
        g.put(mix.inputs[0], g.between(0.16, 0.0, bar))
        t.links.new(b.outputs[0], mix.inputs[1])
        t.links.new(glow.outputs[0], mix.inputs[2])
        t.links.new(mix.outputs[0], t.nodes["Material Output"].inputs["Surface"])
        return m

    return _once("plumage %s %s %s %s %s %s" % (brown, edge, dark, white, shaft, tan), make)


# ---- the eagle ----
# How it flies, in degrees. raise_: the wings at the shoulder (left, right). wrist: what the hand adds to that. pitch: how far the hind edge hangs at the body, twist: how much more at the wrist.
# reach: how long the arms are, 1 as on a living eagle. sweep: how much more the arm's feathers point outwards, lay: how much more the tiles over them do (left, right). count: how many long feathers on the hand, on the arm, beside the body. root: how far the wings sit ahead of their usual place, how high (cm). deep: how deep the wings are from front to back, 1 as on a living eagle. back: how much lower the back is behind the shoulders (cm), ridge: whether it is a roof there (1) or broad and flat (0). head: turned to its left, nodding down. skull: the head's size, 1 as on a living one.
# tail: how far it hangs, how wide it is spread, of how many long feathers. feet: seen, or drawn up into the feathers. fine: the size of the small tiles in front on each wing. gust: how unquiet its feathers are.
_WAYS_TO_FLY = {
    "glide": dict(reach=1.0, sweep=0, lay=(0, 0), count=(10, 14, 6), raise_=(7, 7), wrist=(4, 4), pitch=(6, 6), twist=(0, 0), root=(0, 6), deep=1.0, back=0, ridge=0, head=(0, 4), skull=1.0, tail=(4, 26, 12), feet=True, fine=(1, 1), gust=1.0),
    "seven": dict(reach=0.89, sweep=18, lay=(16, -14), count=(10, 15, 10), raise_=(-2, 7), wrist=(0, 5), pitch=(8, 2), twist=(10, 13), root=(-13, 2), deep=0.58, back=2.5, ridge=1, head=(24, 21), skull=0.68, tail=(0.5, 26, 14), feet=False, fine=(0.80, 0.72)),
    "up": dict(raise_=(38, 38), wrist=(10, 10), pitch=(2, 2), head=(0, 8), tail=(10, 34, 12), gust=1.4),
    "down": dict(raise_=(-22, -22), wrist=(6, 6), pitch=(-4, -4), head=(0, 0), tail=(0, 22, 12), gust=1.2),
}


class _Eagle:
    """An eagle with a span of 6.6 m, in centimetres: x to its left, y behind it, z up, 0 in the middle of its back. The wings are first laid out flat, then bent (place, turned)."""

    # behind the seat (less than 0: before it), half its breadth, its upper line, its lower line, where it is broadest
    body = np.array([(-104, 2.2, 9.4, 3.2, 6.6), (-101, 4.2, 11.8, 1.2, 6.8), (-97, 6.7, 15.7, -0.7, 7.2), (-92, 9.0, 19.4, -2.2, 7.6), (-86, 10.4, 22.1, -4.0, 8.0), (-79, 11.0, 23.9, -6.0, 8.0),
                     (-72, 11.5, 23.5, -8.8, 6.5), (-64, 12.8, 20.2, -12.0, 4.0), (-55, 15.6, 17.4, -16.0, 1.5), (-44, 20.8, 16.4, -21.0, 0.0), (-28, 27.8, 16.9, -27.6, 0.0), (-8, 32.0, 17.2, -32.8, 0.0),
                     (14, 31.6, 16.8, -34.4, 0.0), (36, 28.8, 15.4, -34.8, 0.0), (58, 24.0, 12.4, -31.6, -1.0), (78, 18.4, 7.4, -22.0, -3.0), (94, 13.0, 2.0, -12.6, -4.2), (106, 7.4, -3.2, -8.0, -5.2)], float)
    # along the wing, from the body outwards: its front edge, the line the long feathers grow from, how thick
    wing = np.array([(6, -30, 20, 15.0), (24, -36, 17, 12.5), (48, -44, 11, 10.5), (84, -55, 0, 8.6), (118, -65, -14, 7.4), (146, -69, -27, 6.6), (160, -66, -32, 5.8), (178, -56, -35, 4.4), (196, -45, -36, 2.6), (204, -39.5, -36, 1.6)], float)

    def __init__(self, fly, seed, detail):
        self.fly, self.detail = fly, detail
        self.rng = np.random.default_rng(seed)
        self.parts = {}
        y = np.linspace(self.body[0, 0], self.body[-1, 0], 600)
        k = _through(self.body, 40)
        self.y, self.lines = y, np.stack([np.interp(y, k[:, 0], k[:, i]) for i in range(1, 5)], 1)
        behind = _ease(y, -34, 14)
        self.lines[:, 1] -= fly["back"] * behind * (1 - _ease(y, 60, 108))
        self.lines[:, 3] -= 9 * fly["ridge"] * behind * (1 - _ease(y, 70, 108))
        self.lines[:, 0] *= 1 - 0.12 * fly["ridge"] * behind
        self.power = 2.25 - 0.60 * fly["ridge"] * behind  # 2: its upper half is an ellipse, less: a roof, more: a box with round edges
        self.stern = (30.0, 1.0 - 0.4 * fly["back"], 135.0)  # where the tail begins (behind the seat, how high) and how long it is
        deep, (ahead, high) = fly["deep"], fly["root"]
        k = self.wing.copy()
        k[:, 1] = -36 - ahead + (k[:, 1] + 36) * deep
        k[:, 2] = k[:, 1] + (k[:, 2] - self.wing[:, 1]) * deep
        k[:, 3] *= 0.4 + 0.6 * deep
        k = _through(k, 40)
        x = np.linspace(self.wing[0, 0], self.wing[-1, 0], 600)
        self.x, self.chord = x, np.stack([np.interp(x, k[:, 0], k[:, i]) for i in range(1, 4)], 1)
        self.arm = {}
        for s, i in ((1, 0), (-1, 1)):  # the line of the wing in space, bent upwards at the shoulder and at the wrist
            up = np.radians(fly["raise_"][i] * _ease(x, 8, 52) + fly["wrist"][i] * _ease(x, 110, 190))
            step = np.r_[0, np.diff(x)] * fly["reach"]
            low = 0.85 * fly["back"]  # with a lower back the wings begin lower too, and are up again 40 cm further out
            up = up + low / (18.0 * fly["reach"]) * np.sin(np.pi * ((x - 8) / 36).clip(0, 1)) ** 2
            pitch = np.radians(fly["pitch"][i] * (_ease(x, 0, 40) if fly["pitch"][i] > 0 else 1) + fly["twist"][i] * _ease(x, 30, 150))  # a hind edge that rose along the arm would put its feathers in the wrong order
            self.arm[s] = (x[0] + np.cumsum(np.cos(up) * step), high - low + np.cumsum(np.sin(up) * step), up, pitch)

    def heap(self, name):
        return self.parts.setdefault(name, _Heap())

    def lay(self, name, *k, **q):
        q.setdefault("rows", max(7, int(round(_PLUMES[k[5]]["rows"] * np.interp(self.detail, [0, 1, 2], [0.3, 1, 1.7])))))
        for v, f, mark, way in _feathers(self.rng, *k, **q):
            self.heap(name).add(v, f, mark, way)

    # -- the forms under the feathers --
    def hull(self, y, a):
        """Places on neck and body and the way out of them. a: 0 on the back, to its left more than 0, pi below."""
        y, a = np.broadcast_arrays(np.asarray(y, float), np.asarray(a, float))

        def at(y, a):
            half, top, low, mid = (np.interp(y, self.y, self.lines[:, i]) for i in range(4))
            s, c = np.sin(a), np.cos(a)
            k = np.where(c > 0, np.interp(y, self.y, self.power), 2.25)
            r = (np.abs(s) ** k + np.abs(c) ** k) ** (-1 / k)
            q = np.stack([half * s * r, y, mid + np.where(c > 0, top - mid, mid - low) * c * r], -1)
            if y.min() > -76:
                return q
            b = np.abs((a + np.pi) % (2 * np.pi) - np.pi)  # the head: a ledge over the eye, a hollow for it, a cheek
            by = 1.3 * np.exp(-((y + 89.0) / 5.5) ** 2 - ((b - 0.95) / 0.17) ** 2) - 1.5 * np.exp(-((y + 90.3) / 3.4) ** 2 - ((b - 1.19) / 0.19) ** 2) + 0.7 * np.exp(-((y + 84.0) / 5.0) ** 2 - ((b - 1.65) / 0.30) ** 2)
            return q + np.stack([s, 0 * s, c], -1) * by[..., None]

        p = at(y, a)
        n = np.cross(at(y, a + 0.01) - at(y, a - 0.01), at(y + 0.4, a) - at(y - 0.4, a))
        n = _unit(n)
        return p, np.where((n * (p - np.stack([0 * y, y, np.interp(y, self.y, self.lines[:, 3])], -1))).sum(-1, keepdims=True) < 0, -n, n)

    def frame(self, s, x):
        """The wing's own turn at x: which way along it, back and up point."""
        up, pitch = (np.interp(x, self.x, self.arm[s][i]) for i in (2, 3))
        a, b = np.stack([np.cos(up), 0 * up, np.sin(up)], -1), np.stack([-np.sin(up), 0 * up, np.cos(up)], -1)
        back = np.array([0, 1.0, 0]) * np.cos(pitch)[..., None] - b * np.sin(pitch)[..., None]
        return a, back, b * np.cos(pitch)[..., None] + np.array([0, 1.0, 0]) * np.sin(pitch)[..., None]

    def place(self, s, x, y, z):
        """From the flat wing (along it, back, up) into space; it turns about a line a little behind its front edge."""
        x, y, z = np.broadcast_arrays(*(np.asarray(k, float) for k in (x, y, z)))
        a, back, up = self.frame(s, x)
        pivot = np.interp(x, self.x, self.chord[:, 0]) + 14 * self.fly["deep"]
        c = np.stack([np.interp(x, self.x, self.arm[s][0]) + (x - x.clip(self.x[0], self.x[-1])), pivot, np.interp(x, self.x, self.arm[s][1])], -1)
        return (c + back * (y - pivot)[..., None] + up * z[..., None]) * [s, 1, 1]

    def turned(self, s, x, d):
        """A direction in the flat wing as it points in space."""
        a, back, up = self.frame(s, np.asarray(x, float))
        d = np.asarray(d, float)
        return (a * d[..., :1] + back * d[..., 1:2] + up * d[..., 2:]) * [s, 1, 1]

    def skin(self, x, c, above=True):
        """The arm itself: how far back and how high its skin lies, c from the front edge (0) to where the long feathers begin (1)."""
        front, base, thick = (np.interp(x, self.x, self.chord[:, i]) for i in range(3))
        c = np.asarray(c, float)
        if above:
            z = thick * (0.05 + 0.75 * np.sqrt((c / 0.32).clip(0, 1) * (2 - (c / 0.32).clip(0, 1)))) * (1 - 0.72 * _ease(c, 0.25, 1.1))
        else:
            z = -thick * 0.34 * np.sqrt((c / 0.10).clip(0, 1) * (2 - (c / 0.10).clip(0, 1))) * (1 - 0.90 * _ease(c, 0.10, 0.95))
        return front + (base - front) * c, z

    def fan(self, x):
        """Which way the long feathers point at x: degrees from straight out to straight back."""
        return np.interp(x, [6, 30, 60, 100, 144, 152, 165, 178, 190, 199, 204], [113, 107, 101, 94, 86, 80, 66, 50, 34, 20, 14]) - self.fly["sweep"] * _ease(x, 45, 145) * (1 - _ease(x, 160, 200))

    # -- wings --
    def quills(self, s, r=0.0):
        """The long feathers of a wing from its tip inwards, on the hand, on the arm, beside the body: their place along the wing, where they begin, where they point, up, length, half breadth, bend. r: chance, five numbers each."""
        gust, deep, (hand, arm, body) = self.fly["gust"], self.fly["deep"], self.fly["count"]
        n = hand + arm + body
        r = np.broadcast_to(r, (n, 5))
        of = lambda count, *k: np.interp(np.linspace(0, len(k) - 1, count), np.arange(len(k)), k)  # as many as there are feathers
        dense = np.interp(arm + body, [22, 25], [2.3, 3.0])
        near = 20 + 123 * (dense ** np.linspace(1, 0, arm + body) - 1) / (dense - 1)  # closer together towards the body
        xs = np.r_[of(hand, 203, 150), near]
        long = np.r_[of(hand, 122, 138, 146, 146, 140, 128, 117, 109, 103, 99), np.interp(near, [20, 28, 36, 44, 53, 60, 143], [50, 60, 69, 77, 84, 88, 97])] * (1 + 0.012 * r[:, 0]) * (0.05 + 0.95 * deep)
        wide = np.r_[of(hand, 7.8, 9.0), np.interp(near, [20, 60, 110], [7.0, 9.0, 9.7])] * (0.45 + 0.55 * deep)
        angle = np.radians(self.fan(xs) + r[:, 1] * (0.45 + 0.4 * _ease(xs, 140, 170)) * gust)
        y = np.interp(xs, self.x, self.chord[:, 1]) - 5 * deep
        z = np.interp(xs, self.x, self.chord[:, 2]) * 0.10 + np.interp(np.arange(n), [0, hand, n], [0, 0.16 * hand, 0.16 * hand + 0.05 * (n - hand)])
        self.lies = xs[::-1], z[::-1]  # how high they lie: the tiles have to lie over them
        d = np.stack([np.cos(angle), np.sin(angle), 0.02 + r[:, 2] * 0.0015 * min(gust, 1)], 1)
        bend = np.r_[of(hand, -7, 2, 8, 12), np.interp(near, [20, 60], [15, 13])] + r[:, 3] * 0.2 * min(gust, 1)
        up = self.turned(s, xs, np.array([0, 0, 1.0]) * np.ones((n, 3)))
        return xs, self.place(s, xs, y, z), self.turned(s, xs, d), up, long, wide, bend, r

    def one_wing(self, s):
        rng, gust = self.rng, self.fly["gust"]
        # the arm under it all
        x, c = np.meshgrid(np.linspace(6, 204, 90), np.r_[np.linspace(0, 0.1, 7), np.linspace(0.14, 1, 20)], indexing="ij")
        for above in (True, False):
            y, z = self.skin(x, c, above)
            v = self.place(s, x, y + 0.6 * _ease(c, 0.05, 0.0), z * 0.80 - 0.2 if above else z * 0.80 + 0.2)  # well below the feathers
            n = self.turned(s, x, np.array([0, 0, 1.0 if above else -1.0]) * np.ones(x.shape + (3,)))
            self.heap("under").add(v, _facing(v.reshape(-1, 3), _quads(*x.shape), n.reshape(-1, 3)))
        # the long feathers; each inner one lies on the next outer one
        hand, arm, body = self.fly["count"]
        xs, base, d, up, long, wide, bend, r = self.quills(s, rng.normal(0, 1, (hand + arm + body, 5)))
        outer = _ease(xs, 143, 203)
        falls = np.degrees(np.gradient(np.interp(xs, self.x, self.arm[s][2]))).clip(0)  # where the arm bends down they have to lie more like tiles, or they cut each other
        self.lay("flight", base, d, up, long, wide, "flight", bend=bend, arch=0.13, lean=-s * (3.8 + 2.4 * outer + 1.9 * falls + r[:, 4] * 0.5 * min(gust, 1)), sweep=s * (0.015 + 0.035 * outer), uneven=s * (0.22 + 0.10 * (xs > 146) + 0.14 * outer), kind=np.interp(xs, [20, 45, 75], [0.30, 0.65, 1.0]),
                 splits=3, gap=0.28, frayed=0.012, quill=np.where(xs > 146, 0.42, 0.34), rows=max(16, int(120 * self.detail)))
        # over them, row on row to the front edge: smaller and smaller ones
        deep = self.fly["deep"]
        long_, wide_ = 0.5 + 0.5 * deep, lambda c: 1 + (1 - deep) * (0.10 - 0.25 * c)
        c, j = 0.94, 0
        while c > 0.006:
            long, wide, kind = (float(np.interp(c, [0, 0.07, 0.225, 0.47, 0.66, 0.94], k)) for k in ([5.6, 6.2, 9.0, 15, 23, 31], [2.6, 2.7, 3.2, 4.3, 5.0, 5.5], [-1, -1, -0.65, 0.10, 0.38, 0.60]))
            tiny = 1 - (1 - self.fly["fine"][0 if s > 0 else 1]) * (1 - _ease(c, 0.35, 0.75))
            long, wide = long * tiny, wide * tiny
            self.row(s, j, c, long * long_, wide * wide_(c), 0.35 + 0.65 * min(1, c * 2), "covert" if c > 0.55 else "scale", kind, True)
            c, j = (0.012 if 0.012 < c < 0.05 else c - long * long_ * float(np.interp(c, [0.2, 0.6], [0.36, 0.42])) / (55 * deep)), j + 1  # the last one begins right at the front
        for j, (c, long, wide, high, shape, kind) in enumerate([(0.86, 34, 6.2, 0.5, "covert", 0.7), (0.63, 24, 5.6, 0.5, "covert", 0.4), (0.45, 18, 4.9, 0.5, "scale", 0.2), (0.31, 14, 4.2, 0.4, "scale", 0), (0.20, 11, 3.5, 0.4, "scale", -0.3), (0.11, 9, 3.0, 0.3, "scale", -0.7)]):
            self.row(s, j, c, long * long_, wide * wide_(c), high, shape, kind, False)
        # round the front edge itself: in front they point outwards, above and below it more and more back
        nose = lambda x, q: np.stack([x, *(np.where(q >= 0, k, m) for k, m in zip(self.skin(x, q * q), self.skin(x, q * q, False)))], -1)  # q: the root of how far back, below 0 on the under side
        g = np.linspace(-0.44, 0.05, 200)
        far = np.r_[0, np.cumsum(np.linalg.norm(np.diff(nose(np.full(200, 100.0), g), axis=0), axis=1))]
        for j, q in enumerate(np.interp(np.linspace(0, far[-1], int(far[-1] / 1.9) + 1), far, g)):
            xs = np.arange(18 + (j % 2) * 1.3, 204, 2.6)
            n, q = len(xs), np.full(len(xs), q)
            out, round_ = _unit(nose(xs + 1, q) - nose(xs - 1, q)), nose(xs, q + 0.03) - nose(xs, q - 0.03)
            up = _unit(np.cross(out, round_))
            up1, up2 = (_unit(np.cross(out, nose(xs, q + k + 0.02) - nose(xs, q + k - 0.02))) for k in (-0.05, 0.05))
            arch = np.arccos((up1 * up2).sum(1).clip(-1, 1)) / np.linalg.norm(nose(xs, q + 0.05) - nose(xs, q - 0.05), axis=1) * 1.9 / 2
            tip = np.radians(2.6 - 4.0 * q.clip(-0.3, 0) + rng.normal(0, 0.5 * gust, n))[:, None]
            d = _unit(out + _unit(round_) * (q * 3.2 + rng.normal(0, 0.10 * gust, n))[:, None])
            d = d * np.cos(tip) + up * np.sin(tip)
            self.lay("cover", self.place(s, xs, *(nose(xs, q) + up * 0.3)[:, 1:].T), self.turned(s, xs, d), self.turned(s, xs, up), rng.normal(6.0, 0.4, n), 1.9, "scale", bend=3, arch=(0.04 + arch).clip(0, 0.5), kind=-1.0)

    def row(self, s, j, c, long, wide, high, shape, kind, above):
        """One row of tiles along the wing."""
        rng, gust = self.rng, self.fly["gust"]

        def way(x):  # where they point: with the long feathers, but not quite as much
            fan, hand = self.fan(x), _ease(x, 146, 200)
            return np.radians(fan - self.fly["lay"][0 if s > 0 else 1] * _ease(x, 45, 115) * (1 - hand) + (90 - fan) * 0.45 * hand * (1 - _ease(c, 0.2, 0.9)))

        xs, x = [], (9 if above else 18) + (j % 2) * wide * 0.80
        while x < 203:
            slim, hand = 0.68 + 0.32 * _ease(x, 25, 105), _ease(x, 150, 200)  # smaller towards the body
            xs.append(x)
            spread = np.sin(way(x)) + long * slim * abs(way(x + 2) - way(x - 2)) / 4  # where they stand apart like a fan there have to be more
            x += wide * slim * min(1.60 - 0.54 * hand, 1.52 / max(spread, 0.5)) * (0.97 + 0.06 * rng.random()) / self.fly["reach"]
        xs = np.array(xs)
        n, hand = len(xs), _ease(xs, 146, 200)
        c_ = c + rng.normal(0, 0.007, n)
        y, z = self.skin(xs, c_, above)
        deep = np.maximum(np.interp(xs, self.x, self.chord[:, 1] - self.chord[:, 0]), 6)

        def on(c):  # how high the skin is, or the long feathers that begin in it
            z, t = self.skin(xs, c.clip(0, 1), above)[1], (c - 1) * deep + 5.5 * self.fly["deep"]
            return np.where(t > 0, np.maximum(z, np.interp(xs, *self.lies) + 0.5 + 0.02 * t - 0.0014 * t ** 2), z) if above else z

        z = on(c_)
        slim = 0.68 + 0.32 * _ease(xs, 25, 105)
        size = (1 - 0.18 * hand) * rng.normal(1, 0.03, n)
        angle = way(xs) + np.radians(rng.normal(0, 1.4 * gust, n))
        run = long * (0.35 + 0.65 * slim) * np.sin(angle) / deep  # how far back its end lies
        slope = [np.arctan2((on(k + 0.02) - on(k - 0.02)) * np.sin(angle), 0.04 * deep) for k in (c_.clip(0.02), (c_ + run).clip(0.02))]
        way_up = 1 if above else -1
        chord = np.arctan2(on(c_ + run) - z, long * (0.35 + 0.65 * slim))
        bend = np.degrees((slope[0] - slope[1]) * way_up).clip(-4, 25) + 3 + rng.normal(0, 0.9 * gust, n)  # it follows the skin
        lift = chord + way_up * np.radians(bend / 2 + np.interp(long, [8, 25], [3.4, 2.3]) + rng.normal(0, 0.35 * gust, n))  # its end lies on the row behind it, never in it
        z = z + way_up * high * 0.4
        d = np.stack([np.cos(angle) * np.cos(lift), np.sin(angle) * np.cos(lift), np.sin(lift)], 1)
        up = np.array([0, 0, 1.0 if above else -1.0]) * np.ones((n, 3))
        # further out on the hand they are longer for their breadth
        self.lay("cover", self.place(s, xs, y, z), self.turned(s, xs, d), self.turned(s, xs, up), long * size * (1 + 0.12 * hand) * (0.35 + 0.65 * slim), wide * slim * size * (1 - 0.22 * hand), shape,
                 bend=bend, arch=0.06, lean=rng.normal(0, 1.6 * gust, n) - s * 2.0, sweep=rng.normal(0, 0.02, n), uneven=rng.normal(0, 0.06, n) + s * 0.06,
                 kind=(kind + 0.25 * hand * (c > 0.4) + rng.normal(0, 0.05, n)).clip(-1, 1))

    def joint(self, s, x, y):
        """The skin where wing and back run into each other: x, y on the flat wing. The higher of the two, with a soft change between them."""
        front, base = (np.interp(x, self.x, self.chord[:, i]) for i in (0, 1))
        p = self.place(s, x, y, self.skin(x, ((y - front) / (base - front)).clip(0.03, 1))[1] + 0.8)
        p[..., 2] -= 0.5 * self.fly["back"] * _ease(y, base - 8, base + 16) * (1 - _ease(x, 22, 38))
        half, top, mid = (np.interp(p[..., 1], self.y, self.lines[:, i]) for i in (0, 1, 3))
        k = np.interp(p[..., 1], self.y, self.power)
        back = mid + (top - mid) * (1 - (np.abs(p[..., 0]) / half).clip(0, 1) ** k) ** (1 / k) - 60 * (np.abs(p[..., 0]) / half - 1).clip(0)
        both = np.logaddexp(p[..., 2] / 3.0, back / 3.0) * 3.0
        p[..., 2] = np.where(back > -40, back + (both - back) * _ease(np.abs(p[..., 0]), 1, 24), both)  # near the spine it is the back alone
        return p

    def shoulder(self, s):
        """Tiles over the place where the wing grows out of the back, so that no seam is seen between the two."""
        rng, gust = self.rng, self.fly["gust"]
        front, base = (np.interp(24, self.x, self.chord[:, i]) for i in (0, 1))
        y, j = base + 21.0, 0
        while y > front - 4:
            near = float(_ease(y, base + 20, front))  # to the front they are smaller
            long, wide = 12.6 - 4.6 * near, 3.0 - 0.8 * near
            x = np.arange(5 + (j % 2) * wide * 0.82, 56, wide * 1.64)
            rim = (x - 26) / np.where(x > 26, 29.0, 25.0) / np.sqrt(1 - (0.93 * _ease(y, base - 14, base + 24)) ** 2)
            x, rim = x[np.abs(rim) < 1], rim[np.abs(rim) < 1]  # they end in a round, not in a line
            n = len(x)
            turn = np.radians(90 + (self.fan(x) - 90) * _ease(x, 26, 56) + rng.normal(0, 1.8 * gust, n))
            y_ = y + rng.normal(0, 0.35, n) + near * (np.interp(x, self.x, self.chord[:, 0]) - front).clip(-20, 0)  # the first rows run along the wing's front edge
            a, b = self.joint(s, x, y_), self.joint(s, x + np.cos(turn) * long, y_ + np.sin(turn) * long)
            side = self.joint(s, x + 1.5, y_ + long * 0.4) - self.joint(s, x - 1.5, y_ + long * 0.4)
            d = _unit(b - a)
            up = _unit(np.cross(side, d) * s)
            bend = 3 + rng.normal(0, 0.8 * gust, n)
            d = _unit(d + up * np.tan(np.radians(bend / 2 + 3.0 + rng.normal(0, 0.4 * gust, n)))[:, None])
            self.lay("cover", a + up * ((0.6 + 0.7 * _ease(x, 14, 34)) * (1 - 1.6 * _ease(y, front + 5, front - 3)) - 1.3 * _ease(rim, 0.60, 1.05))[:, None], d, up, long * rng.normal(1.04, 0.03, n), wide * rng.normal(1, 0.03, n), "scale", bend=bend, arch=0.06, lean=rng.normal(0, 1.6 * gust, n) - s * 1.5, uneven=rng.normal(0, 0.06, n), kind=0.16 * (1 - near) - 0.85 * near ** 2 * _ease(x, 24, 50) + rng.normal(0, 0.05, n))
            y, j = y - long * 0.42, j + 1

    # -- body --
    def coat(self):
        """The back, the sides and the belly, from the tail to the neck."""
        rng, gust = self.rng, self.fly["gust"]
        begun = self.begun()
        y, j = 92.0, 0
        while y > -46:
            long = float(np.interp(y, [-60, -40, 0, 40, 70, 92], [7.2, 8.4, 10.4, 12.0, 13.6, 15.0]))
            wide = float(np.interp(y, [-60, -40, 0, 40, 70, 92], [2.0, 2.4, 2.8, 3.05, 3.25, 3.4]))
            half, top, low, mid = (np.interp(y, self.y, self.lines[:, i]) for i in range(4))
            round_ = np.pi * (half + (top - low) / 2) * 0.98
            n = max(8, int(round(round_ / (wide * 1.62))))
            a = (np.arange(n) + (j % 2) * 0.5) * 2 * np.pi / n + rng.normal(0, 0.10 / n * 6, n)
            a = (a + np.pi) % (2 * np.pi) - np.pi
            self.tiles(np.full(n, y) + rng.normal(0, long * 0.05, n), a, long, wide)
            y -= long * 0.40
            j += 1
        n = int(4200 * self.detail)
        y_, a = -45 + 135 * rng.random(n) ** 0.65, rng.uniform(1.95, 2 * np.pi - 1.95, n)
        p, up = self.hull(y_, a)
        q, _ = self.hull(np.minimum(y_ + 9, 105.5), a)
        d = _unit(q - p)
        ok = (self.over_fan(p + d * 20) < -3.0) & (self.over_fan(p) < -3.0)
        p, up, d, y_, a = p[ok] + up[ok] * 0.6, up[ok], d[ok], y_[ok], a[ok]
        v, f, along, own = _tufts(rng, p, d, up, np.interp(y_, [-50, 20, 70], [7.0, 11.0, 15.0]), thick=0.06, bend=12)
        self.heap("down").add(v, f, np.stack([along, own, _ease(np.repeat(y_ + 40 * (np.abs(np.pi - np.abs(a - np.pi)) - 2.2) + rng.normal(0, 9, len(y_)), 108), 15, 60)], 1))
        self.bend_from(begun)

    def tiles(self, y, a, long, wide):
        rng, gust = self.rng, self.fly["gust"]
        p, up = self.hull(y, a)
        s = np.where(a > 0, 1, -1)
        for k in (1, -1):  # those that would begin inside the root of a wing are left out
            x = np.interp(np.abs(p[:, 0]), self.arm[k][0], self.x)
            front, base = (np.interp(x, self.x, self.chord[:, i]) for i in (0, 1))
            deep = self.joint(k, x, y)[:, 2] - p[:, 2]
            out = (s == k) & (x > 8) & (y > front) & (y < base + 18) & (deep > 0.6) & (deep < 9 * (1 - 0.6 * _ease(y, base, base + 18)))
            y, a, p, up, s = y[~out], a[~out], p[~out], up[~out], s[~out]
        n = len(y)
        if n == 0:
            return
        size = rng.normal(1, 0.05, n)
        q, up2 = self.hull(np.minimum(y + long * 0.8, 105), a)
        ahead = _unit(q - p)
        ahead = _unit(ahead - up * (ahead * up).sum(1, keepdims=True))
        bend = np.degrees(np.arccos((up * up2).sum(1).clip(-1, 1))) * np.sign(((up2 - up) * ahead).sum(1))
        below = _ease(np.abs(a), 1.75, 2.5)
        (p1, n1), (p2, n2) = self.hull(y, a - 0.10), self.hull(y, a + 0.10)
        arch = 0.04 + np.arccos((n1 * n2).sum(1).clip(-1, 1)) / np.linalg.norm(p1 - p2, axis=1).clip(0.5) * wide / 2  # as round as the body is there: flatter or rounder they would cut each other
        tip = np.radians(5.0 + 1.6 * below + rng.normal(0, 0.5 * gust, n))[:, None]  # each end lies on the next row, never in it
        d = ahead * np.cos(tip) + up * np.sin(tip)
        d = _unit(d + np.cross(up, ahead) * rng.normal(0, 0.055 * gust, n)[:, None])
        top = _ease(np.abs(a), 1.0, 0.45) * _ease(y, 95, 60)  # pale along the ridge, dark on the flanks
        kind = 0.62 * _ease(np.abs(a), 0.55, 1.05) * _ease(y, -30, 5) + 0.42 * below * _ease(y, 5, -30) + 0.30 * _ease(y, 40, 85) * (np.abs(a) < 1.75) - 0.40 * top + rng.normal(0, 0.05, n)
        ok = np.abs(a) < 2.25 - 0.62 * _ease(y, 8, 44) * (self.over_fan(p + d * 17) < -4.0)  # further down it is soft, but not beside the tail's root
        if ok.any():
            self.lay("cover", (p + up * 0.25)[ok], d[ok], up[ok], (long * size * (1 + 0.15 * below))[ok], (wide * size)[ok], "scale", bend=(bend * 1.05 + 2.5)[ok], arch=arch[ok], lean=rng.normal(0, 2.0 * gust, ok.sum()), sweep=rng.normal(0, 0.03, ok.sum()),
                     uneven=rng.normal(0, 0.06, ok.sum()), kind=kind[ok].clip(-1, 1))

    def down(self):
        """Breast and belly: narrow soft feathers with loose ends, many over each other, pale tufts where the belly ends."""
        rng, gust, begun = self.rng, self.fly["gust"], self.begun()
        y, j = 96.0, 0
        while y > -56:
            long = float(np.interp(y, [-60, -30, 20, 60, 96], [7.5, 10.5, 14.0, 17.0, 19.0]))
            wide = long * (0.10 - 0.045 * float(_ease(y, 8, 44)))
            side = 2.08 - 0.60 * float(_ease(y, 8, 44))  # the thighs are soft too, up to the wings
            half, top, low = (np.interp(y, self.y, self.lines[:, i]) for i in range(3))
            n = int((half - low) * 1.45 * (np.pi - side) / 1.24 / (wide * 1.05))
            a = np.linspace(side, 2 * np.pi - side, n) + rng.normal(0, 0.5 / n, n)
            y_ = y + rng.normal(0, long * 0.10, n)
            p, up = self.hull(y_, a)
            q, up2 = self.hull(np.minimum(y_ + long * 0.8, 105.5), a)
            d = _unit(q - p)
            d = _unit(d - up * (d * up).sum(1, keepdims=True))
            bend = np.degrees(np.arccos((up * up2).sum(1).clip(-1, 1))) * np.sign(((up2 - up) * d).sum(1))
            free = _ease(np.pi - np.abs(a - np.pi), side, side + 0.42)  # beside the tiles of the flanks they lie quiet
            tip = np.radians(3.0 + 2.0 * free + rng.normal(0, 3.0 * gust, n) * (0.2 + 0.8 * free))[:, None]
            d = _unit(d * np.cos(tip) + up * np.sin(tip) + np.cross(up, d) * rng.normal(0, 0.10 * gust, n)[:, None])
            pale = _ease(y_ + rng.normal(0, 6, n), 50, 72) * _ease(np.pi - np.abs(a - np.pi) + rng.normal(0, 0.12, n), 1.60, 2.10)
            ok = (self.over_fan(p + d * long) < -1.5) & (self.over_fan(p) < -1.5)
            p, d, up, bend, pale, y_, free, n = p[ok], d[ok], up[ok], bend[ok], pale[ok], y_[ok], free[ok], int(ok.sum())
            y, j = y - long * 0.25, j + 1
            if n == 0:
                continue
            self.lay("cover", p + up * 0.2, d, up, long * rng.normal(1, 0.10, n), wide * rng.normal(1, 0.12, n), "soft", bend=bend * 1.1 + 6 + rng.normal(0, 5 * gust, n) * (0.2 + 0.8 * free), arch=0.25, lean=rng.normal(0, 9 * gust, n) * (0.2 + 0.8 * free), sweep=rng.normal(0, 0.06, n),
                     kind=np.where(rng.random(n) < pale, 1.12 + 0.28 * rng.random(n) + 0.25 * _ease(y_, 60, 88), 0.10 + 0.55 * rng.random(n)), splits=2, gap=0.3, frayed=0.22, rim=False)
        self.bend_from(begun)

    def core(self):
        for name, y0, y1, k in (("skull", -103.8, -62.0, 60), ("under", -62.0, 98.0, 100)):
            y, a = np.meshgrid(np.linspace(y0, y1, k), np.arange(72) * np.pi / 36, indexing="ij")
            p, n = self.hull(y, a)
            v = self.bent((p - n * 0.45).reshape(-1, 3))
            self.heap(name).add(v, _facing(v, _quads(k, 72, round_n=True), n.reshape(-1, 3)))

    droop = 9.0  # how far the long feathers of the tail curve down (degrees)

    def spread_out(self, a, far=0.0):
        """The fan of the tail: a place on it and the way to its end, a from -1 (its right edge) to 1, far along it."""
        i, k = np.abs(a) * 5.5, np.radians(self.fly["tail"][1] * np.asarray(a, float))
        h, t = np.radians(1.5 + 0.7 * i), np.radians(self.droop) / self.stern[2]
        ray = lambda h: np.stack([np.sin(k) * np.cos(h), np.cos(k) * np.cos(h), -np.sin(h)], -1)
        return np.stack([a * 8.0, self.stern[0] + 0 * i, self.stern[1] - i * 0.42], -1) + ray(h + t * far / 2) * np.reshape(far, (-1, 1) if np.ndim(far) else ()), ray(h + t * far)

    def over_fan(self, p):
        """How high places are over the fan of the tail (the straight body)."""
        x, y = p[..., 0], p[..., 1] - self.stern[0]
        i = 5.5 * np.abs(np.arctan2(x - 8.0 * np.clip(x / 40, -1, 1), np.maximum(y, 1.0))) / np.radians(self.fly["tail"][1])
        return np.where(y < 4, -50.0, p[..., 2] - (self.stern[1] - 0.42 * i.clip(0, 6) - np.hypot(x, y) * np.tan(np.radians(1.5 + 0.7 * i.clip(0, 6) + self.droop / 2 * np.hypot(x, y) / self.stern[2]))))

    def steers(self, r=0.0):
        """The long feathers of the tail, twelve on a living eagle, the outer ones first, the middle pair on top: side, how far from the middle (0 to 5.5), where they begin, where they point, length. r: chance, five numbers each."""
        n = self.fly["tail"][2]
        r = np.broadcast_to(r, (n, 5))
        s, i = np.tile([1.0, -1.0], n // 2), (np.repeat(np.arange(n // 2, 0, -1), 2) - 0.5) * 5.5 / (n / 2 - 0.5)
        base, d = self.spread_out(s * i / 5.5)
        return s, i, base, _unit(d + r[:, :3] * [0.008, 0.008, 0.0015] * self.fly["gust"]), self.stern[2] * (1 - 0.145 * (i / 5.5) ** 7) * (1 + 0.012 * r[:, 3])

    def tail(self):
        rng, gust, begun = self.rng, self.fly["gust"], self.begun()
        spread, n = self.fly["tail"][1:]
        s, i, base, d, long = self.steers(rng.normal(0, 1, (n, 5)))
        side, up = np.array([1.0, 0, 0]), np.array([0, 0, 1.0])
        self.lay("flight", base, d, up - side * (d[:, :1] * 0.10), long, 9.3 - 0.6 * (n - 12), "tail", bend=self.droop + rng.normal(0, 0.35 * gust, n), arch=0.12, lean=s * (2.5 + 0.4 * i), sweep=s * 0.02, uneven=s * np.interp(i, [0, 5.5], [0.04, 0.40]), kind=1.0, splits=4, gap=0.20, tear=(0.12, 0.40), frayed=0.012, quill=0.46,
                 rows=max(16, int(130 * self.detail)))
        for on in (1, -1):  # tiles over the fan's root and below it, the hindmost row first
            for j, (far, long, wide, high) in enumerate(((36, 22, 4.0, 1.3), (28, 21, 3.9, 2.0), (20, 20, 3.8, 2.8)) if on > 0 else ((38, 26, 2.2, 2.6), (30, 25, 2.2, 3.6), (22, 24, 2.1, 4.6))):
                breadth = 2 * (far + 12) * np.radians(spread) + 14
                n = max(3, int(round(breadth / (wide * 1.42))))
                a = ((np.arange(n) + (j % 2) * 0.5) - (n - 0.5) / 2) / (n - 0.5) * 2  # from side to side
                far = far + rng.normal(0, 0.6, n)
                root, go = self.spread_out(a * (1.0 - 4 / spread) + rng.normal(0, 0.03 * gust, n), far)  # the outermost feather's edge stays free
                out = _unit(np.cross(side, go) * on)
                tip = np.radians((2.2 if on > 0 else 3.0) + rng.normal(0, 0.7 * gust, n))[:, None]
                root = root + out * (high * (1 - 0.35 * np.abs(a) ** 2))[:, None]
                self.lay("cover", root, go * np.cos(tip) + out * np.sin(tip), out + side * (a * 0.12)[:, None], long * rng.normal(1, 0.035, n), wide, "scale" if on > 0 else "soft", bend=7 + rng.normal(0, 1.5 * gust, n), arch=0.08, lean=rng.normal(0, 2.0 * gust, n),
                         kind=(0.30 - 0.08 * j if on > 0 else 1.32 - 0.12 * j) + rng.normal(0, 0.05, n), splits=0 if on > 0 else 1, gap=0.3, frayed=0.05 if on > 0 else 0.16, rim=on > 0)
        self.bend_from(begun)

    # -- head --
    def bent(self, v):
        """The body is built straight. This gives the head its size, turns it on its neck and lets the tail hang."""
        (left, down), hang, size = self.fly["head"], self.fly["tail"][0], self.fly["skull"]
        v = np.array(v, float).reshape(-1, 3)
        y = v[:, 1].copy()
        on = -44.0 - y  # how far along the neck
        k, u, mid = 1 + (size - 1) * (on / 30).clip(0, 1), on.clip(0), np.interp(y, self.y, self.lines[:, 3])
        v[:, 0] *= k
        v[:, 1] -= (size - 1) * np.where(u < 30, u ** 2 / 60, u - 15)
        v[:, 2] = mid + (v[:, 2] - mid) * k
        for axis, much, c in (((1, 0, 0), down * _ease(on, -4, 38), (0, -50.0, 2.0)), ((0, 0, 1), left * _ease(on, -4, 38), (0, -50.0, 2.0)), ((1, 0, 0), -hang * _ease(y, 46, 92), (0, 62.0, 0.0))):
            a = np.radians(much)
            p, n = v - c, np.array(axis, float)
            v = c + p * np.cos(a)[:, None] + np.cross(n, p) * np.sin(a)[:, None] + n * (p @ n)[:, None] * (1 - np.cos(a))[:, None]
        return v

    def begun(self):
        return {k: len(h.v) for k, h in self.parts.items()}

    def bend_from(self, begun):
        """Bends all that came after begun() was asked."""
        for k, h in self.parts.items():
            h.v[begun.get(k, 0):] = [self.bent(v) for v in h.v[begun.get(k, 0):]]

    def head(self):
        rng, begun = self.rng, self.begun()
        y, j = -37.0, 0
        while y > -99.5:  # small pointed feathers, brown on the neck, white from the nape to the beak
            long, wide = (float(np.interp(y, [-100, -96, -91, -86, -78, -68, -57, -37], k)) for k in ((1.4, 2.0, 3.0, 4.6, 7.0, 9.5, 12.0, 14.0), (0.17, 0.21, 0.27, 0.35, 0.46, 0.60, 0.80, 1.30)))
            half, top, low, mid = (np.interp(y, self.y, self.lines[:, i]) for i in range(4))
            n = max(10, int(round(np.pi * (half + (top - low) / 2) * 0.98 / (wide * 1.30))))
            a = (np.arange(n) + (j % 2) * 0.5) * 2 * np.pi / n + rng.normal(0, 0.8 / n, n)
            a = (a + np.pi) % (2 * np.pi) - np.pi
            p, up = self.hull(np.full(n, y) + rng.normal(0, long * 0.06, n), a)
            eye = np.hypot((p[:, 1] + 89.7) / 1.15, p[:, 2] - 12.7)
            ok = ((eye > 2.45) | (np.abs(p[:, 0]) < 4)) & (p[:, 1] > -98.6 - 0.8 * np.cos(a))
            y, j, y0 = y - long * (0.26 + 0.08 * _ease(y, -66, -50)), j + 1, y
            if not ok.any():
                continue
            p, up, a, eye = p[ok], up[ok], a[ok], eye[ok]
            n = len(p)
            q, up2 = self.hull(p[:, 1] + long * 0.8, a)
            ahead = _unit(q - p)
            low_ = _ease(np.abs(a), 0.9, 1.9) * _ease(-p[:, 1], 64, 84)
            ahead = _unit(ahead + np.array([0, 0, -0.42]) * low_[:, None])  # on the cheeks they point down a little
            ahead = _unit(ahead - up * (ahead * up).sum(1, keepdims=True))
            tip = np.radians(4.0 + 3.5 * _ease(y0, -84, -64) + rng.normal(0, 1.5, n))[:, None]
            d = _unit(ahead * np.cos(tip) + up * np.sin(tip) + np.cross(up, ahead) * rng.normal(0, 0.09, n)[:, None])
            bend = np.degrees(np.arccos((up * up2).sum(1).clip(-1, 1))) * np.sign(((up2 - up) * ahead).sum(1))
            m = p + d * long * 0.72  # what is seen of a feather is its end
            line = np.exp(-((m[:, 2] - np.interp(m[:, 1], [-95, -85, -77, -71, -64], [14.6, 16.6, 17.9, 17.6, 16.8])) / 1.35) ** 4) * _ease(m[:, 1], -96, -92) * (1 - _ease(m[:, 1], -78, -62))  # the shadow behind the eye
            line = np.maximum(line, 0.62 * _ease(-m[:, 1], 90.5, 94.5) * _ease(np.abs(a), 0.6, 0.9) * (1 - _ease(np.abs(a), 1.6, 2.0)))
            brown = _ease(p[:, 1] + rng.normal(0, 2.0, n) + 1.5 * np.cos(a), -63.0, -60.0)
            self.lay("cover", p + up * 0.10, d, up, long * rng.normal(1, 0.10, n), wide * rng.normal(1, 0.08, n), "narrow", bend=bend * 1.1 + 6 + rng.normal(0, 4, n), arch=0.30, lean=rng.normal(0, 6, n), sweep=rng.normal(0, 0.05, n), kind=np.where(brown > 0.5, rng.uniform(0, 0.35, n), 2 - 0.92 * line.clip(0, 1) - 0.10 * rng.random(n)), frayed=0.06)
        self.beak()
        for s in (1, -1):
            self.eye(s)
        self.bend_from(begun)

    def beak(self):
        """The upper beak with its hook, the lower one, the nostrils and the yellow corners of the mouth. Marks: how yellow, how dark."""
        s = np.linspace(0, 1, 60)
        of = lambda p: np.stack([np.interp(s, np.linspace(0, 1, 40 * (len(p) - 1) + 1), _through(np.array(p, float), 40)[:, i]) for i in range(len(p[0]))], 1)
        ridge = of([(-96.0, 14.2), (-100.5, 13.4), (-105.0, 11.8), (-109.3, 9.4), (-112.9, 6.4), (-115.2, 2.9), (-115.9, -1.0), (-115.2, -5.0)])
        edge = of([(-95.0, 4.7), (-99.0, 3.9), (-103.0, 3.1), (-106.8, 2.3), (-109.8, 1.3), (-112.2, -0.4), (-113.8, -2.6), (-115.2, -5.0)])
        broad = np.interp(s, np.linspace(0, 1, 8), [6.3, 5.5, 4.5, 3.6, 2.75, 1.9, 1.05, 0.06])
        k = np.r_[np.linspace(0, 1, 15), 1.03, 1.12, 1.4]
        rows, ways = [], []
        for side in (1, -1):
            a = (k.clip(0, 1) * np.pi / 2)[None]
            x = broad[:, None] * np.sin(a) ** 0.82 * np.where(k > 1.05, 1 - (k - 1.05) * 1.6, 1.0)[None]
            m = np.cos(a)[..., None] ** 0.92
            p = edge[:, None] * (1 - m) + ridge[:, None] * m
            z = p[..., 1] + np.where(k > 1.01, (k - 1.0) * 1.4, 0)[None]
            v = np.stack([side * x, p[..., 0], z], -1)
            n = np.cross(np.gradient(v, axis=0), np.gradient(v, axis=1))
            n = _unit(n) * np.sign((n[:, 5] * [side, 0, 0]).sum())
            grey = _ease(-v[..., 1] - 0.45 * (v[..., 2] - 8) + 0.5 * np.sin(v[..., 2] * 0.9), 101.6, 107.4)
            lip = np.exp(-((v[..., 2] - np.broadcast_to(edge[:, None, 1], z.shape)) / 0.70) ** 2) * _ease(-v[..., 1], 110.5, 106.0)
            yellow = np.maximum(1 - grey, lip * 0.9)
            mark = np.stack([yellow, _ease(-v[..., 1] - v[..., 2] * 0.40, 110.0, 117.5), 0 * z], -1)
            self.heap("beak").add(v, _facing(v.reshape(-1, 3), _quads(*z.shape), n.reshape(-1, 3)), mark.reshape(-1, 3))
            if side > 0:
                i = int(np.argmin((v[:, :15, 1] + 102.4) ** 2 + (v[:, :15, 2] - 9.3) ** 2))
                hole, out = v[:, :15].reshape(-1, 3)[i], _unit(n[:, :15].reshape(-1, 3)[i])
        for side in (1, -1):
            c, o = hole * [side, 1, 1], out * [side, 1, 1]
            along = _unit(np.array([0, -0.55, 0.83]) - o * (np.array([0, -0.55, 0.83]) @ o))
            ring = np.arange(28) * np.pi / 14
            v = c + np.cos(ring)[:, None] * along * 1.05 + np.sin(ring)[:, None] * np.cross(o, along) * 0.55
            self.heap("beak").add(*_wire(v, o, (0.16, 0.10), True), (1, 0, 0))
            self.heap("dark").add(*_pebble(c, [along, np.cross(o, along), o], (1.0, 0.50, 0.10), 9, 18))
        # the lower beak
        up_ = of([(-95.0, 4.4), (-99.0, 3.6), (-103.0, 2.8), (-106.8, 2.0), (-110.8, 0.5)])
        low = of([(-94.0, -1.4), (-98.5, -1.7), (-103.0, -1.4), (-107.4, -0.8), (-111.0, 0.15)])
        broad = np.interp(s, np.linspace(0, 1, 5), [5.6, 4.8, 3.8, 2.8, 0.7]) * np.sqrt(1 - s ** 6 * 0.98)
        a = np.linspace(0, np.pi, 25)[None]
        m = np.abs(np.cos(a))[..., None]
        x = broad[:, None] * np.cos(a)
        z = up_[:, None] + (low - up_)[:, None] * np.sin(a)[..., None] ** 0.8
        v = np.stack([x, z[..., 0], z[..., 1]], -1)
        n = np.stack([np.cos(a) * np.ones(x.shape), 0 * x, -np.sin(a) * np.ones(x.shape)], -1)
        self.heap("beak").add(v, _facing(v.reshape(-1, 3), _quads(*x.shape), n.reshape(-1, 3)), np.stack([1 - _ease(-v[..., 1] - 0.5 * v[..., 2], 101.5, 105.0), 0.35 * _ease(-v[..., 1], 103, 109), 0 * x], -1).reshape(-1, 3))
        along = _unit(np.array([0, 1.0, 0.20]))
        self.heap("dark").add(*_pebble(np.array([0, -99.5, 3.60]), [np.array([1.0, 0, 0]), along, np.cross([1.0, 0, 0], along)], (4.0, 9.5, 0.60)))  # inside it is dark: no light comes through
        for side in (1, -1):  # the corner of the mouth runs back below the eye
            g = np.linspace(0, 1, 30)
            y, z = -98.5 + 10.4 * g, 3.8 + 0.6 * g + 0.9 * g ** 3
            a = np.linspace(1.0, 2.4, 300)
            line = []
            for y_, z_ in zip(y, z):
                p, n = self.hull(np.full(300, y_), side * a)
                i = int(np.argmin(np.abs(p[:, 2] - z_)))
                line.append(np.r_[p[i] + n[i] * 0.35, n[i]])
            line = np.array(line)
            for shift, r in ((0.42, 0.50), (-0.42, 0.46)):
                self.heap("beak").add(*_wire(line[:, :3] + [0, 0, 1] * (shift * (1 - g ** 3))[:, None], line[:, 3:], (r * (1 - 0.75 * g ** 2) * (0.3 + 0.7 * _ease(g, 0, 0.2)), 0.42 * (1 - 0.6 * g ** 2) * (0.1 + 0.9 * _ease(g, 0, 0.2)))), (1, 0, 0))

    def eye(self, s):
        c, r = np.array([s * 7.1, -89.9, 12.7]), 2.15
        gaze = _unit(np.array([s * 0.90, -0.42, 0.06]))
        e = _unit(np.cross([0, 0, 1.0], gaze))
        axes = [e, np.cross(gaze, e), gaze]
        for name, k in (("eye", 1.0), ("wet", 1.03)):
            v, f = _pebble(c, axes, (r * k, r * k, r * k * (1.0 if name == "eye" else 1.04)), 40, 48)
            q = v - c
            self.heap(name).add(v, f, (0, 0, 0), np.stack([np.linalg.norm(np.cross(q, gaze), axis=1), q @ gaze, np.arctan2(q @ axes[1], q @ e)], 1))
        a = np.arange(48) * np.pi / 24
        lid = c + gaze * (r * 0.60) + (np.cos(a)[:, None] * e * 1.06 + np.sin(a)[:, None] * axes[1] * np.where(np.sin(a) > 0, 0.86, 0.94)[:, None]) * (r * 0.90)
        self.heap("dark").add(*_wire(lid, gaze, (0.24, 0.34), True))
        self.heap("beak").add(*_wire(c + gaze * (r * 0.42) + (np.cos(a)[:, None] * e * 1.12 + np.sin(a)[:, None] * axes[1]) * (r * 1.02), gaze, (0.36, 0.30), True), (0.05, 0.9, 0))
        for ring, long, wide in ((1.50, 3.0, 0.34), (1.28, 2.7, 0.30), (1.10, 2.4, 0.26)):  # small feathers behind it, the ones next to it on top
            f = np.linspace(-1.75, 1.35, 21) + self.rng.normal(0, 0.04, 21)
            a = np.linspace(0.6, 2.6, 400)
            at, ups, to = [], [], []
            for k in f:
                y_, z_ = c[1] + np.cos(k) * r * ring * 1.08, c[2] + np.sin(k) * r * ring
                for m, (dy, dz) in enumerate(((0, 0), (0.55 + 0.75 * np.cos(k), 0.42 * np.sin(k) - 0.10))):
                    p, n = self.hull(np.full(400, y_ + dy), s * a)
                    i = int(np.argmin(np.abs(p[:, 2] - z_ - dz)))
                    if m:
                        to.append(p[i])
                    else:
                        at.append(p[i])
                        ups.append(n[i])
            at, ups, to = np.array(at), np.array(ups), np.array(to)
            d = _unit(to - at)
            d = _unit(d - ups * (d * ups).sum(1, keepdims=True) + ups * 0.06)
            self.lay("cover", at + ups * 0.12, d, ups, long * self.rng.normal(1, 0.10, 21), wide, "narrow", bend=8 + self.rng.normal(0, 3, 21), arch=0.30, lean=self.rng.normal(0, 5, 21), kind=1.86 - 0.50 * _ease(np.sin(f), 0.35, 0.95), frayed=0.06)
        # the brow: a ledge of horn that throws its shadow on the eye
        q = _through(np.array([(s * 5.0, -97.0, 13.7), (s * 6.9, -94.0, 14.65), (s * 8.4, -90.6, 15.2), (s * 9.3, -86.8, 15.5), (s * 9.7, -83.0, 15.3)]), 9)
        n = len(q)
        g = np.sin(np.linspace(0.12, np.pi - 0.05, n)) ** 0.6
        self.heap("beak").add(*_wire(q, np.array([s * 0.35, -0.2, 1.0]), (1.20 * g, 0.52 * g)), (0.36, 0.75, 0))
        k = np.linspace(2, n - 2, 20)
        at = np.stack([np.interp(k, np.arange(n), q[:, i]) for i in range(3)], 1)
        for lift, inwards, long in ((0.42, 0.2, 3.2), (0.40, 1.1, 3.4)):
            self.lay("cover", at + [-s * inwards, 0.4, lift - 0.06], _unit(np.array([s * 0.28, 1.0, 0.02]) + self.rng.normal(0, 0.08, (20, 3))), np.array([s * 0.30, 0, 1.0]), long, 0.42, "narrow", bend=10, arch=0.3, kind=1.15 if inwards < 1 else 1.9, frayed=0.06)
        k = np.linspace(n * 0.36, n - 2, 26) + self.rng.normal(0, 0.3, 26)  # and short ones over its outer side, but for the front of it
        at = np.stack([np.interp(k, np.arange(n), q[:, i]) for i in range(3)], 1)
        out = _unit(np.array([s * 0.88, -0.28, 0.42]))
        go = _unit(np.stack([np.interp(k, np.arange(n), np.gradient(q, axis=0)[:, i]) for i in range(3)], 1))
        self.lay("cover", at + out * 0.78 + [0, 0, 0.34], _unit(go + [0, 0, -0.20] + out * 0.05 + self.rng.normal(0, 0.05, (26, 3))), out, 2.3 * self.rng.normal(1, 0.1, 26), 0.27, "narrow", bend=10, arch=0.3, kind=1.22 + 0.25 * self.rng.random(26), frayed=0.06)

    # -- legs --
    def legs(self):
        """Drawn up under the tail, as in flight: feathered thighs, yellow scaled feet, claws."""
        rng = self.rng
        for s in (1, -1) if self.fly["feet"] else ():
            thigh = _through(np.array([(s * 13, 6, -20), (s * 15.5, 22, -28), (s * 15.8, 38, -34), (s * 14.6, 50, -35.5)], float), 10)
            r = np.interp(np.linspace(0, 1, len(thigh)), [0, 0.35, 0.8, 1], [11.5, 11.0, 5.6, 3.6])
            self.heap("under").add(*_wire(thigh, [0, 0, 1.0], r * np.interp(np.arange(len(r)), [0, 8, 14], [0.4, 0.75, 0.90]), ring=np.stack([np.cos(np.arange(28) * np.pi / 14), np.sin(np.arange(28) * np.pi / 14)], 1)))
            go = _unit(np.gradient(thigh, axis=0))
            for j, i in enumerate(range(len(thigh) - 2, 2, -2)):
                long = float(np.interp(i / len(thigh), [0, 1], [15, 11]))
                n = max(8, int(2 * np.pi * r[i] / 4.4))
                a = (np.arange(n) + (j % 2) * 0.5) * 2 * np.pi / n
                e = _unit(np.cross(go[i], [0, 0, 1.0]))
                up = np.cos(a)[:, None] * e + np.sin(a)[:, None] * np.cross(e, go[i])
                self.lay("cover", thigh[i] + up * r[i] * 0.93, _unit(go[i] + up * 0.03 + rng.normal(0, 0.05, (n, 3))), up, long * rng.normal(1, 0.06, n), 3.1, "soft", bend=12 + rng.normal(0, 4, n), arch=0.25, kind=rng.uniform(0.2, 0.6, n), splits=1, gap=0.3, frayed=0.14)
            shank = _through(np.array([(s * 14.8, 47, -35.4), (s * 13.8, 60, -34.0), (s * 12.2, 74, -31.0)], float), 30)
            k = np.arange(len(shank))
            self.heap("foot").add(*_wire(shank, [0, 0, 1.0], 2.75 + 0.13 * np.abs(np.sin(k * 0.62)) + 0.5 * np.exp(-((k - k[-1]) / 6.0) ** 2)))
            palm = shank[-1] + [0, 1.8, -0.2]
            self.heap("foot").add(*_pebble(palm, np.eye(3), (3.7, 4.2, 2.5)))
            for turn, long, first in ((-24, 15.0, 1), (4, 18.0, 1), (32, 14.0, 1), (184, 12.0, 0)):
                a = np.radians(turn * s)
                d = np.array([np.sin(a), np.cos(a), 0.0])
                g = np.linspace(0, 1, 34)
                fall = -(0.10 + 0.95 * g ** 2) * long * 0.62
                toe = palm + d * (long * (g - 0.20 * g ** 3))[:, None] + np.array([0, 0, 1.0]) * fall[:, None]
                fat = np.interp(g, [0, 0.85, 1], [2.0, 1.5, 1.15]) * (1 + 0.13 * np.abs(np.sin(g * np.pi * 3))) + 0.05 * np.sin(np.arange(34) * 2.2)
                self.heap("foot").add(*_wire(toe, [0, 0, 1.0], fat))
                go_ = _unit(toe[-1] - toe[-4])
                b = np.linspace(0, 1, 20)
                bent = np.radians(-95) * b
                e = _unit(np.cross(go_, np.cross([0, 0, 1.0], go_)))
                e = e if e[2] > 0 else -e
                length = 8.8 if turn != 184 else 10.0
                step = go_ * np.cos(bent)[:, None] + (-e) * np.sin(-bent)[:, None]
                claw = toe[-1] - go_ * 0.6 + np.r_[np.zeros((1, 3)), np.cumsum((step[1:] + step[:-1]) / 2, 0)] * (length / 19)
                self.heap("claw").add(*_wire(claw, e, (1.05 * (1 - b ** 1.5 * 0.97), 1.30 * (1 - b ** 1.5 * 0.97))))


def _horn(kind):
    """What is hard on a bird: beak, foot, claw. Marks on the beak: how yellow, how dark."""

    def make(name):
        m, g, b = _new_look(name)
        p = g.stored("rest")
        yellow, dark, _ = g.xyz(g.stored("mark"))
        big, fine = g.noise(p, 0.45, 4, 0.6), g.noise(p, 5.0, 4, 0.65)
        if kind == "beak":
            c = g.blend(rgb("#6f7c88"), rgb("#2c3138"), g.math("ADD", dark * 0.85, g.step(big, 0.45, 0.75) * 0.25, clamp=True))
            c = g.blend(c, g.blend(rgb("#d9b765"), rgb("#c99a3c"), g.step(big, 0.40, 0.65)), g.step(yellow + (fine + -0.5) * 0.25, 0.25, 0.75))
            rough, deep, high = 0.30, 0.5, g.noise(g.vector("MULTIPLY", p, (1.0, 3.2, 1.0)), 1.6, 4, 0.55) * 0.05 + fine * 0.015
        elif kind == "foot":
            scales = g.cells(p, 1.15, "DISTANCE_TO_EDGE")
            c = g.blend(rgb("#a9791f"), rgb("#e4b142"), g.step(scales, 0.02, 0.16) * g.line(big, 0.3, 0.7, 0.7, 1.0))
            rough, deep, high = 0.45, 0.9, g.step(scales, 0.0, 0.14) * 0.12 + fine * 0.02
        else:
            c = g.blend(rgb("#17171a"), rgb("#3a3a40"), g.step(big, 0.5, 0.8) * 0.5)
            rough, deep, high = 0.22, 0.4, fine * 0.02
        g.put(b.inputs["Base Color"], c)
        g.put(b.inputs["Roughness"], g.line(fine, 0.3, 0.7, rough - 0.06, rough + 0.10))
        g.put(b.inputs["Normal"], g.out(g.node("Bump", {"Strength": deep, "Distance": 0.01, "Height": high}), "Normal"))
        return m

    return _once("horn " + kind, make)


def _fluff(dark="#4a3327", light="#866c56", pale="#dccdb8"):
    """Loose down. Marks: along the strand, its tuft's own number, how pale."""

    def make(name):
        m, g, b = _new_look(name)
        along, own, white = g.xyz(g.stored("mark"))
        c = g.blend(rgb(dark), rgb(light), g.step(along + (own + -0.5) * 0.5, 0.35, 1.1))
        c = g.blend(c, rgb(pale), white * g.step(along + own * 0.6, 0.15, 0.75))
        g.put(b.inputs["Base Color"], c)
        b.inputs["Roughness"].default_value = 0.75
        b.inputs["Specular IOR Level"].default_value = 0.2
        return m

    return _once("fluff %s %s %s" % (dark, light, pale), make)


def _bird_eye(color="#e8cc6a"):
    """The eye of a bird of prey: a black pupil in a pale yellow ring with fine rays and a dark rim. Goes by the distance from the line it looks along."""

    def make(name):
        m, g, b = _new_look(name)
        far, ahead, a = g.xyz(g.stored("way"))
        rays = g.noise(g.join(g.math("COSINE", a) * 9.0, g.math("SINE", a) * 9.0, far * 0.8), 1.0, 3, 0.6)
        c = g.blend(_times(rgb(color), (0.75, 0.58, 0.35)), rgb(color), g.step(far + (rays + -0.5) * 0.9, 0.9, 1.5))
        c = g.blend(c, (0.05, 0.03, 0.02, 1), g.step(far, 1.72, 2.0))
        c = g.blend((0.004, 0.004, 0.004, 1), c, g.step(far, 0.86, 0.95))
        g.put(b.inputs["Base Color"], c)
        b.inputs["Roughness"].default_value = 0.25
        return m

    return _once("bird eye " + color, make)


def eagle(location=(0, 0, 0), turn=0.0, span=6.6, wings=None, pose="glide", seed=7, detail=1.0, colors=None):
    """An eagle to ride on. It flies to -y (turn: degrees to the left, or three turns x, y, z), location is the middle of its back, in metres.
    pose: glide, up, down, seven, or a table like those in _WAYS_TO_FLY. wings: how far (left, right) are raised, in degrees, instead of the pose's own.
    detail: 1 close to the eye, 0.3 for one far off. colors: any of brown edge dark white shaft tan.
    In its own frame, metres: root["seat"] is where a rider sits and root["seat_up"] which way is up there; root["wing_fronts"] is where the wings' front edges leave the body, left x y z, right x y z: the knees go before them. root["span"]: its span."""
    fly = dict(_WAYS_TO_FLY["glide"], **(_WAYS_TO_FLY[pose] if isinstance(pose, str) else pose))
    if wings is not None:
        fly["raise_"] = tuple(float(k) for k in np.broadcast_to(wings, 2))
    e = _Eagle(fly, seed, detail)
    size, scene_ = span / 6.6, bpy.context.scene.collection.objects
    root = bpy.data.objects.new("eagle", None)
    scene_.link(root)
    tag = " %08x" % zlib.crc32(repr((sorted(fly.items()), seed, detail, sorted((colors or {}).items()))).encode())
    made = [me for me in bpy.data.meshes if me.name.startswith("eagle ") and me.name.endswith(tag)]  # a second one like it shares its feathers
    if not made:
        e.core()
        e.tail()
        for s in (1, -1):
            e.one_wing(s)
            e.shoulder(s)
        e.down()
        e.coat()
        e.head()
        e.legs()
        look = _plumage(**(colors or {}))
        looks = dict(flight=lambda: look, cover=lambda: look, down=lambda: _fluff(), under=lambda: _plain_look("#3a2c22", 0.9), skull=lambda: _plain_look("#8d867b", 0.9), beak=lambda: _horn("beak"), foot=lambda: _horn("foot"), claw=lambda: _horn("claw"), dark=lambda: _plain_look("#141211", 0.45),
                     eye=lambda: _bird_eye(), wet=lambda: _once("wet bird eye", lambda name: _shine(name, rough=0.02)))
        for name, h in e.parts.items():
            o = h.make("eagle " + name, looks[name](), False, root)
            o.data.name = "eagle " + name + tag
            made.append(o.data)
    else:
        for me in made:
            o = bpy.data.objects.new(me.name[: -len(tag)], me)
            scene_.link(o)
            o.parent = root
    for o in root.children:
        o.scale = (size,) * 3
    root.location, root.rotation_euler = location, [math.radians(k) for k in (turn if np.ndim(turn) else (0, 0, turn))]
    p, n = e.hull(np.array([-6.0 - fly["root"][0]]), np.array([0.0]))  # between the wings: there is room for the thighs before them
    front = [e.place(s, 26.0, np.interp(26.0, e.x, e.chord[:, 0]), 0.0) for s in (1, -1)]
    root["seat"], root["seat_up"], root["span"] = [float(k) * 0.01 * size for k in p[0] + n[0] * 1.6], [float(k) for k in n[0]], float(span)
    root["wing_fronts"] = [float(k) * 0.01 * size for k in np.concatenate(front)]
    return root
