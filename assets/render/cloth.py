"""Cloth: nets of threads that are laid round a body, go along when it moves, and fold and come to rest on it.

Plain arithmetic, so it does the same in every Blender. It takes very small steps, and after every step nothing is left inside the body,
so cloth cannot slip through an arm or a leg. Runs with people.py in one namespace. Centimetres, grams, seconds; y is up."""

import math

import numpy as np

# weight: grams a square centimetre. pull: how hard it is to stretch, skew: to pull askew, bend: to bend (measured on real cloth: a strip pushed over an edge
# droops to 41.5 degrees after twice the third root of bend / weight / gravity). thick: how near two layers of it can come
_CLOTHS = {
    "jersey": dict(weight=0.018, pull=1.5e5, skew=2.5e4, bend=22.0, thick=0.25),
    "thin jersey": dict(weight=0.014, pull=1.2e5, skew=2.0e4, bend=8.0, thick=0.2),
    "fleece": dict(weight=0.036, pull=2.5e5, skew=5.0e4, bend=210.0, thick=0.5),
    "heavy fleece": dict(weight=0.050, pull=3.0e5, skew=7.0e4, bend=520.0, thick=0.7),
    "soft fleece": dict(weight=0.042, pull=2.5e5, skew=4.0e4, bend=75.0, thick=0.5),
    "double fleece": dict(weight=0.095, pull=4.5e5, skew=1.2e5, bend=2100.0, thick=1.1),
    "denim": dict(weight=0.042, pull=1.5e6, skew=1.0e5, bend=520.0, thick=0.35),
    "twill": dict(weight=0.028, pull=1.2e6, skew=5.0e4, bend=150.0, thick=0.25),
    "wool": dict(weight=0.045, pull=4.0e5, skew=5.0e4, bend=420.0, thick=0.6),
    "silk": dict(weight=0.008, pull=5.0e5, skew=8.0e3, bend=5.0, thick=0.15),
    "leather": dict(weight=0.075, pull=3.0e6, skew=1.0e6, bend=2600.0, thick=0.3),
}


def _lots(groups, n):
    """Sorts threads into lots in which no point comes up twice, so that a whole lot can be pulled at once."""
    used, lot = [0] * n, np.zeros(len(groups), int)
    for k, g in enumerate(groups.tolist()):
        m = 0
        for i in g:
            m |= used[i]
        low = ~m & (m + 1)
        lot[k] = low.bit_length() - 1
        for i in g:
            used[i] |= low
    order = np.argsort(lot, kind="stable")
    ends = np.r_[0, np.cumsum(np.bincount(lot))] if len(groups) else [0]
    return order, [slice(int(a), int(b)) for a, b in zip(ends[:-1], ends[1:])]


def _straight_on(faces, n):
    """Threes of points that lie in one line of the net: what bends when the cloth bends there."""
    round_ = [{} for _ in range(n)]
    for f in np.asarray(faces).tolist():
        for i in range(4):
            v, a, c = f[i], f[i - 1], f[(i + 1) % 4]
            round_[v].setdefault(a, set()).add(c)
            round_[v].setdefault(c, set()).add(a)
    out = []
    for v, near in enumerate(round_):
        k = sorted(near)
        out += [(a, v, c) for i, a in enumerate(k) for c in k[i + 1:] if c not in near[a]]
    return np.array(out, int).reshape(-1, 3)


class _Weave:
    """A piece of cloth as threads and weights: what holds it together, what keeps it from skewing and from bending."""

    def __init__(self, rest, faces, kind="fleece", held=(), stiff=None, step=0.001, coarse=1.7):
        """rest: the points as the cloth was cut. held: points that go where they are told. stiff: per point, 0.1 for plain cloth, 1 for a band.
        coarse: a net this wide cannot show folds narrower than so many threads, so it is not let bend more sharply."""
        k, r, f = _CLOTHS[kind], np.asarray(rest, float), np.asarray(faces)
        self.kind, self.faces, self.n, self.step = kind, f, len(r), step
        n = len(r)
        area = np.linalg.norm(np.cross(r[f[:, 2]] - r[f[:, 0]], r[f[:, 3]] - r[f[:, 1]]), axis=1) / 2
        own = np.bincount(f.ravel(), np.repeat(area / 4, 4), n)
        own = np.maximum(own, np.median(own) * 0.3)
        self.w = 1.0 / (own * k["weight"])
        self.held = np.asarray(held, int)
        self.w[self.held] = 0
        # threads both ways, and the two diagonals of every mesh
        e = np.sort(np.concatenate([f[:, [0, 1]], f[:, [1, 2]], f[:, [2, 3]], f[:, [3, 0]]]), 1)
        e, back = np.unique(e, axis=0, return_inverse=True)
        share = np.bincount(back.reshape(-1), np.tile(area / 2, 4), len(e))
        x = np.concatenate([f[:, [0, 2]], f[:, [1, 3]]])
        long, slant = (np.maximum(np.linalg.norm(r[q[:, 0]] - r[q[:, 1]], axis=1), 1e-3) for q in (e, x))
        self.wide = float(np.median(long))
        firm = np.concatenate([k["pull"] * share / long ** 2, k["skew"] * 2 * np.tile(area, 2) / slant ** 2])
        t, want = np.concatenate([e, x]), np.concatenate([long, slant])
        go = (self.w[t] > 0).any(1)
        order, self.lots = _lots(t[go], n)
        t, want, firm = t[go][order], want[go][order], firm[go][order]
        self.a, self.b, self.want = t[:, 0], t[:, 1], want
        self.wa, self.wb = self.w[self.a][:, None], self.w[self.b][:, None]
        self.give = 1.0 / np.maximum(firm * step ** 2, 1e-12)
        self.by = 1.0 / (self.wa[:, 0] + self.wb[:, 0] + self.give)
        self.most = 0.6 * want / (self.wa[:, 0] + self.wb[:, 0])  # what is stuck and cannot follow must not store up ever more pull
        self.threads = e
        # what keeps it from bending
        b = _straight_on(f, n)
        h1, h2 = (np.maximum(np.linalg.norm(r[b[:, i]] - r[b[:, 1]], axis=1), 1e-3) for i in (0, 2))
        mid = (h1 + h2) / 2
        ga, gc = mid / h1, mid / h2
        bend = max(k["bend"], k["weight"] * 981 * (coarse * self.wide / 2) ** 3)
        bend = bend * (np.ones(n) if stiff is None else np.asarray(stiff, float) / 0.1)[b[:, 1]]
        firm = bend * own[b[:, 1]] / mid ** 4
        go = (self.w[b] > 0).any(1)
        order, self.bends = _lots(b[go], n)
        b, ga, gc, firm = (q[go][order] for q in (b, ga, gc, firm))
        self.i, self.j, self.k = b.T
        self.ga, self.gc = ga[:, None], gc[:, None]
        wi, wj, wk = (self.w[q] for q in b.T)
        light, soft = wi * ga ** 2 + wk * gc ** 2 + wj * (ga + gc) ** 2, 1.0 / np.maximum(firm * step ** 2, 1e-12)
        by = 1.0 / np.maximum(soft, light + soft * 0.5)  # one round a step finds only part of a stiff bend; this makes up for it
        self.mi, self.mj, self.mk = (wi * ga * by)[:, None], (wj * (ga + gc) * by)[:, None], (wk * gc * by)[:, None]
        # points that are neighbours anyway need not be kept apart
        near = np.unique(np.concatenate([t, t[:, ::-1]]), axis=0)
        first = np.searchsorted(near[:, 0], np.arange(n + 1))
        many = first[near[:, 1] + 1] - first[near[:, 1]]
        start = np.repeat(first[near[:, 1]] - np.r_[0, np.cumsum(many)[:-1]], many)
        two = np.stack([np.repeat(near[:, 0], many), near[start + np.arange(many.sum()), 1]], 1)
        both = np.concatenate([near, two])
        both = both[both[:, 0] < both[:, 1]]
        self.close = np.unique(both[:, 0] * n + both[:, 1])
        self.apart = max(k["thick"], 0.72 * self.wide)
        self.tight, self.late = np.zeros(len(self.a)), np.zeros(len(self.a))  # how hard every thread is pulling, and how much of its stretch may wait

    def pull(self, x, turn, slack=0.35):
        """One round over all threads and bends. slack: how much a thread withstands being pushed together."""
        for s in (self.lots if turn % 2 else self.lots[::-1]):
            a, b, t = self.a[s], self.b[s], self.tight[s]
            d = x[b] - x[a]
            far = np.sqrt(np.einsum("ij,ij->i", d, d)) + 1e-9
            more = (far - self.want[s] - self.late[s] - self.give[s] * t) * self.by[s]
            loose = t + more < 0  # a thread only pulls. It lets go, and withstands no more than being pushed shorter than it is
            free = far[loose] + t[loose] * (self.wa[s, 0] + self.wb[s, 0])[loose]
            more[loose] = np.minimum(free - self.want[s][loose], 0) * self.by[s][loose] * slack - t[loose]
            self.tight[s] = np.clip(t + more * 0.5, 0, self.most[s]) * ~loose  # half of it is remembered: all of it would swing for ever
            d *= (more / far)[:, None]
            x[a] += d * self.wa[s]
            x[b] -= d * self.wb[s]
        for s in (self.bends if turn % 2 else self.bends[::-1]):
            i, j, k = self.i[s], self.j[s], self.k[s]
            q = x[j]
            c = (x[i] - q) * self.ga[s] + (x[k] - q) * self.gc[s]
            x[i] -= c * self.mi[s]
            x[j] += c * self.mj[s]
            x[k] -= c * self.mk[s]

    def carry(self, x, into, keep=0.9998, wait=0.99):
        """The threads go on pulling as hard as they did a moment ago. wait: a thread that is too long is not snatched back at once, but by a part of it in every step."""
        self.tight *= keep
        d = x[self.b] - x[self.a]
        far = np.sqrt(np.einsum("ij,ij->i", d, d)) + 1e-9
        self.late = wait * np.maximum(far - self.want - self.give * self.tight, 0)
        d *= (self.tight / far)[:, None]
        for i in range(3):
            into[:, i] += (np.bincount(self.a, d[:, i], self.n) - np.bincount(self.b, d[:, i], self.n)) * self.w

    def gives(self, x, ease=0.02, taut=0.06):
        """How well every point can hold on to what it touches: 1, or less where the threads round it are pulled so far too long that no grip could hold them."""
        a, b = self.a, self.b
        d = x[b] - x[a]
        long = np.sqrt(np.einsum("ij,ij->i", d, d)) / self.want - 1
        k = np.where(long > ease)[0]
        if not len(k):
            return np.ones(self.n)
        over = np.minimum((long[k] - ease) / (taut - ease), 1)
        return 1 / (1 + (2.5 * (np.bincount(a[k], over, self.n) + np.bincount(b[k], over, self.n))) ** 2)

    def lengths(self, x):
        """How long every thread is, against what it was cut to."""
        return np.linalg.norm(x[self.threads[:, 0]] - x[self.threads[:, 1]], axis=1)


def _pairs(x, reach):
    """All pairs of points nearer to each other than reach."""
    c = np.floor(x / reach).astype(np.int64)
    c -= c.min(0) - 1
    size = c.max(0) + 2
    key = (c[:, 0] * size[1] + c[:, 1]) * size[2] + c[:, 2]
    order = np.argsort(key)
    line = key[order]
    out = []
    for q in [(0, 0, 0), (0, 0, 1), (0, 1, -1), (0, 1, 0), (0, 1, 1)] + [(1, i, j) for i in (-1, 0, 1) for j in (-1, 0, 1)]:
        there = key + (q[0] * size[1] + q[1]) * size[2] + q[2]
        lo, hi = np.searchsorted(line, there, "left"), np.searchsorted(line, there, "right")
        many = hi - lo
        i = np.repeat(np.arange(len(x)), many)
        j = order[np.repeat(lo - np.r_[0, np.cumsum(many)[:-1]], many) + np.arange(len(i))]
        if q == (0, 0, 0):
            i, j = i[i < j], j[i < j]
        d = x[i] - x[j]
        k = np.einsum("ij,ij->i", d, d) < reach * reach
        out.append(np.stack([np.minimum(i[k], j[k]), np.maximum(i[k], j[k])], 1))
    return np.concatenate(out)


class _Solid:
    """Something that cloth lies on, still or moving. shut: a body, which has an inside; else a layer of cloth, which has two sides.
    firm: 1 gives way to nothing. Less: cloth that is worn below, which a tight band above it can press flat."""

    def __init__(self, faces, shut=True, firm=1.0):
        f = np.asarray(faces)
        self.tri = np.concatenate([f[:, :3], f[f[:, 3] >= 0][:, [0, 2, 3]]])
        self.shut, self.firm, self.list, self.v, self.last, self.told, self.threads = shut, firm, self.tri.tolist(), None, None, None, None

    def go(self, v, x=None):
        """It has moved to here (or is not there yet: None). The very same points as before: it stands still. x: the cloth that lies on it."""
        self.last = self.v
        if v is None or v is self.told:
            return
        self.told = v
        self.take(v)
        if not self.shut and x is not None:
            w = self.bridged(v, x, self.look)
            if w is not v:
                self.take(w)
        if self.last is None:
            self.last = self.v

    def take(self, v):
        from mathutils.bvhtree import BVHTree
        self.v = v
        self.tree = BVHTree.FromPolygons(v.tolist(), self.list, all_triangles=True)
        a, b, c = (v[self.tri[:, i]] for i in range(3))
        n = np.cross(b - a, c - a)
        self.look = np.stack([sum(np.bincount(self.tri[:, i], n[:, k], len(v)) for i in range(3)) for k in range(3)], 1)
        self.look /= np.maximum(np.linalg.norm(self.look, axis=1, keepdims=True), 1e-12)

    def near(self, x, room, reach):
        """For the points that are near: which ones, the nearest spot, which way it looks, how far it has just gone, and how much room there is.
        Where the body closes on itself there is less room, or none."""
        who, at, on = [], [], []
        if self.v is not None:
            find, cast = self.tree.find_nearest, self.tree.ray_cast
            for i, p in enumerate(x.tolist()):
                q, _, j, _ = find(p, reach)
                if j is not None:
                    who.append(i)
                    at.append(q[:])
                    on.append(j)
        if not who:
            z = np.zeros((0, 3))
            return np.zeros(0, int), z, z, z, np.zeros(0)
        who, at, t = np.array(who), np.array(at), self.tri[on]
        a, b, c = (self.v[t[:, i]] for i in range(3))
        n = np.cross(b - a, c - a)
        twice = np.maximum((n * n).sum(1), 1e-12)
        u = (np.cross(c - b, at - b) * n).sum(1) / twice
        v = (np.cross(a - c, at - c) * n).sum(1) / twice
        part = np.stack([u, v, 1 - u - v], 1).clip(0, 1)
        part /= part.sum(1, keepdims=True)
        look = np.einsum("ij,ijk->ik", part, self.look[t])
        look /= np.maximum(np.linalg.norm(look, axis=1, keepdims=True), 1e-12)
        went = at - np.einsum("ij,ijk->ik", part, self.last[t])
        went *= np.minimum(1, 2.0 / np.maximum(np.linalg.norm(went, axis=1, keepdims=True), 1e-9))
        off = ((x[who] - at) * look).sum(1)
        own = np.full(len(who), float(room))
        if self.shut:
            for i in np.where(off < 2.2 * room)[0]:
                d = look[i]
                q, m, _, far = cast((at[i] + d * 0.06).tolist(), d.tolist(), 14.0)
                if q is None:
                    continue
                if m[0] * d[0] + m[1] * d[1] + m[2] * d[2] > 0:  # this skin lies inside another part of the body
                    own[i] = -99.0
                elif far < 2 * room:
                    own[i] = far / 2
        else:  # cloth below has two sides; whoever is far behind it belongs there
            own[off < -2.5] = -99.0
        return who, at, look, went, own

    def bridged(self, v, x, look, slit=2.5):
        """Cloth worn below as what lies on it meets it. A crease that is shut but for a slit, as at the hip of a raised leg, is no place for another cloth to go: that spans it, and so does this."""
        low, high = x.min(0) - 6.0, x.max(0) + 6.0
        close = np.where(((v > low) & (v < high)).all(1))[0]
        side = np.cross(look[close], np.where(np.abs(look[close, :1]) < 0.8, [[1.0, 0, 0]], [[0, 1.0, 0]]))
        side /= np.maximum(np.linalg.norm(side, axis=1, keepdims=True), 1e-9)
        up, cast = np.cross(look[close], side), self.tree.ray_cast
        shut = np.zeros(len(v), bool)
        for i, p, n, a, b in zip(close.tolist(), (v[close] + look[close] * 0.1), look[close], side, up):
            p = p.tolist()
            if cast(p, n.tolist(), slit)[0] is not None:  # its other wall is right in front of it
                shut[i] = True
            else:  # at the bottom there are walls on both sides
                for c in (a, b):
                    if all(cast(p, (n * 0.57 + c * k * 0.82).tolist(), slit * 1.3)[0] is not None for k in (1, -1)):
                        shut[i] = True
                        break
        if not shut.any():
            return v
        if self.threads is None:
            e = np.concatenate([self.tri[:, [0, 1]], self.tri[:, [1, 2]], self.tri[:, [2, 0]]])
            self.threads = np.unique(np.sort(e, 1), axis=0)
        e = self.threads[shut[self.threads].any(1)]
        e = np.concatenate([e, e[:, ::-1]])
        e = e[shut[e[:, 0]]]
        who, back = np.unique(e[:, 0], return_inverse=True)
        many = np.bincount(back.reshape(-1))[:, None]
        v = v.copy()
        for _ in range(160):  # as a skin stretched from lip to lip
            q = v[e[:, 1]]
            v[who] += 1.0 * (np.stack([np.bincount(back.reshape(-1), q[:, k], len(who)) for k in range(3)], 1) / many - v[who])
        return v


def _gusts(way, much=600.0, seed=1, rough=0.55, big=55.0, beat=1.3):
    """Wind as it is out of doors: a steady part and whirls that travel along with it, each smaller one quicker and weaker. way: where it blows to; much: centimetres a second
    (600 is a fresh breeze); rough: how much of it comes in gusts; big: the largest whirls; beat: how often in a second the whole of it swells. Gives a function of the time and the points."""
    rng = np.random.default_rng(seed)
    way = np.asarray(way, float) / np.linalg.norm(way)
    whirls = []
    for i in range(7):
        k = rng.normal(size=3)
        k /= np.linalg.norm(k)
        push = np.cross(k, rng.normal(size=3))  # whirls turn, they do not press together
        long = big / 1.6 ** i
        whirls.append((k * 2 * math.pi / long, push / np.linalg.norm(push) * much * rough * 0.62 ** i, 2 * math.pi * beat * 1.35 ** i * rng.uniform(0.7, 1.3), rng.uniform(0, 6.28)))

    def air(t, x):
        x = np.asarray(x, float)
        out = np.broadcast_to(way * much * (1 + rough * 0.45 * math.sin(2 * math.pi * beat * 0.31 * t + seed) + rough * 0.25 * math.sin(2 * math.pi * beat * 0.83 * t + 2.1 * seed)), x.shape).copy()
        for k, push, fast, start in whirls:
            out += push * np.sin((x - way * much * 0.6 * t) @ k + fast * t + start)[:, None]
        return out

    air.way = way
    return air


def _in_the_lee(points, faces, trees, way, far=70.0, least=0.3):
    """How much of the wind reaches each point of a cloth (least to 1): behind a head or a back there is little of it. trees: what stands in the wind, the cloth itself too. way: where the wind blows to."""
    way = np.asarray(way, float) / np.linalg.norm(way)
    a = np.cross(way, (0.3, 1.0, 0.2))
    a /= np.linalg.norm(a)
    b = np.cross(way, a)
    rays = [-(way + a * p + b * q) for p, q in ((0, 0), (0.3, 0), (-0.3, 0), (0, 0.3), (0, -0.3))]
    free = np.array([[not any(t.ray_cast((p + r * 1.5).tolist(), r.tolist(), far)[0] is not None for t in trees) for r in rays] for p in np.asarray(points, float)], float).mean(1)
    f = np.asarray(faces)
    f = f[f[:, 3] >= 0]
    many = np.maximum(np.bincount(f.ravel(), minlength=len(free)), 1)
    for _ in range(5):  # air does not stop at a line
        free = np.bincount(f.ravel(), np.repeat(free[f].mean(1), 4), len(free)) / many
    return least + (1 - least) * free


def _let_hang(weave, x, solids, stages, room=0.5, touch=True, fall=(0, -1.0, 0), wind=None, told=None, film=None, watch=None, cling=0.0, grip=None, rail=None):
    """Lets cloth go along with what it lies on and come to rest. solids: (thing, function of the time that gives its points) each: the same points as long as it stands
    still, None as long as it is not there. stages: (from, to, moves, steps in each move, how calm the air is, friction) one after the other. Cloth that was laid on by hand first
    needs a while without friction, or it stays stretched wherever it clings. told: function of the time that gives the places of the held points.
    fall: which way things fall and how hard (1 on the ground, less for someone in the air), or a function of the time that says so. wind: centimetres a second,
    one for all, or a function of the time and the points that gives it for each of them (_gusts).
    film: a list that gets the cloth after every move. cling: how cloth holds on to what it touches even where nothing presses it on, in parts of its own weight (fluff on skin and on other cloth: about 1).
    grip: per point, how well it holds on whatever happens (0 to 1): the ribbed cuff of a sleeve stays on the wrist it was pulled over.
    rail: (which points, a direction for each, until when): so long these do not slide that way, and are free to close round what is in them."""
    x, u = np.array(x, float), np.zeros((len(x), 3))
    dt, held, most = weave.step, weave.held, 0.30
    pulled = fall if callable(fall) else (lambda t: fall)
    turn = 0
    press = [np.zeros(weave.n) for _ in solids]  # how hard what lies below pushes back. Threads must feel that, or they never pull as hard as they should
    apart, f = weave.apart, weave.faces
    rest_ = x[rail[0]].copy() if rail is not None else None
    grip = np.zeros(weave.n) if grip is None else np.asarray(grip, float)
    clings = np.maximum(cling, 3.0 * grip) * 981.0 * dt * dt
    for t0, t1, moves, steps, calm, rub in stages:
        keep, rubs = math.exp(-calm * dt), np.maximum(rub, grip)
        for move in range(moves):
            t = t0 + (t1 - t0) * (move + 1) / moves
            for solid, where in solids:
                solid.go(where(t), x)
            goal = told(t) if told is not None and len(held) else None
            drop = np.asarray(pulled(t), float) * 981.0 * dt * dt
            spots = [s.near(x, room, 5.0 if s.shut else 2.5) for s, _ in solids]
            drift = np.zeros_like(x)
            for who, _, _, went, _ in spots[:1]:
                drift[who] = went / steps
            if touch:
                p = _pairs(x, apart + 0.5)
                key = p[:, 0] * weave.n + p[:, 1]
                spot = np.minimum(np.searchsorted(weave.close, key), len(weave.close) - 1)
                p = p[weave.close[spot] != key]
                p = p[(weave.w[p] > 0).any(1)]
                pa, pb = p.T
                wa, wb = weave.w[pa], weave.w[pb]
                part = (wa / (wa + wb))[:, None], (wb / (wa + wb))[:, None]
            begin = x[held].copy()
            for step in range(steps):
                turn += 1
                u = drift + (u - drift) * keep + drop
                if wind is not None:
                    c = np.cross(x[f[:, 2]] - x[f[:, 0]], x[f[:, 3]] - x[f[:, 1]])
                    n = np.stack([np.bincount(f.ravel(), np.repeat(c[:, i] / 8, 4), weave.n) for i in range(3)], 1)  # as long as the area it stands for
                    size = np.maximum(np.linalg.norm(n, axis=1, keepdims=True), 1e-9)
                    air = np.asarray(wind(t0 + (t1 - t0) * (move + (step + 1) / steps) / moves, x) if callable(wind) else wind, float)
                    blow = air * dt - u
                    u += n / size * ((blow * n).sum(1) * 0.0006 * np.linalg.norm(air, axis=-1) * weave.w * dt)[:, None]
                far = np.linalg.norm(u, axis=1, keepdims=True)
                u *= np.minimum(1, most / np.maximum(far, 1e-9))
                y = x + u
                for p_, (who, _, look, _, _) in zip(press, spots):
                    y[who] += look * p_[who][:, None]
                weave.carry(x, y)
                weave.pull(y, turn)
                if touch and len(p):
                    d = y[pa] - y[pb]
                    far = np.sqrt(np.einsum("ij,ij->i", d, d)) + 1e-9
                    k = np.where(far < apart)[0]
                    if len(k):
                        i, j, d = pa[k], pb[k], d[k]
                        d *= (0.7 * (apart - far[k]) / far[k])[:, None]
                        slide = ((y[i] - x[i]) - (y[j] - x[j])) * 0.25  # layers rub on each other
                        d -= slide
                        many = np.maximum(np.bincount(np.r_[i, j], minlength=weave.n), 1)
                        for q in range(3):
                            y[:, q] += (np.bincount(i, d[:, q] * part[0][k, 0], weave.n) - np.bincount(j, d[:, q] * part[1][k, 0], weave.n)) / np.sqrt(many)
                if rail is not None and t <= rail[2]:
                    q = y[rail[0]] - rest_
                    y[rail[0]] -= rail[1] * np.einsum("ij,ij->i", q, rail[1])[:, None]
                go = y - x
                far = np.linalg.norm(go, axis=1, keepdims=True)
                y = x + go * np.minimum(1, 1.5 * most / np.maximum(far, 1e-9))
                if goal is not None:
                    y[held] = begin + (goal - begin) * (step + 1) / steps
                hold = np.maximum(weave.gives(y), grip) * rubs
                for (solid, _), p_, (who, at, look, went, own) in zip(solids, press, spots):
                    left = went * (1 - (step + 1) / steps)
                    q = y[who]
                    had = p_[who]
                    all_ = np.maximum(had + own - ((q - at + left) * look).sum(1), 0)
                    if solid.firm < 1:
                        all_ *= solid.firm
                    q += look * (all_ - had)[:, None]
                    p_[:] = 0
                    p_[who] = np.minimum(all_, 0.6) * 0.95 * (solid.firm == 1)
                    k = all_ > 0
                    n_, q = look[k], q[k]
                    slip = q - x[who[k]] - went[k] / steps
                    slip -= n_ * (slip * n_).sum(1)[:, None]
                    far = np.linalg.norm(slip, axis=1)
                    q -= slip * np.minimum(1, hold[who[k]] * (all_[k] + clings[who[k]]) / np.maximum(far, 1e-9))[:, None]
                    y[who[k]] = q
                if goal is not None:
                    y[held] = begin + (goal - begin) * (step + 1) / steps
                u, x = y - x, y
            if film is not None:
                film.append(x.copy())
            if watch is not None:
                watch(t, x, u)
    return x
