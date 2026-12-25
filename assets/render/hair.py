# Hair, written as code: a few hundred locks that bend like rods, and every hair follows its lock.
# The locks are combed, hang by their own weight, lie on the head and on one another, and move with wind and head.
# Runs after people.py, in the same space. Everything here is in centimetres on the head: y up, the face looks to z, the person's left is x.
import atexit

import numpy as np


# ---- how hair looks ----

def _strands(name, points, thick, look, tip=None):
    """Hairs as real curves. points: hairs x steps x 3, metres. thick: metres at the root. tip: how much of that is left at the end."""
    n, k = points.shape[:2]
    if tip is None:
        tip = 0.6 if name == "hair" else 0.15  # scissors leave a blunt end; brows and lashes run out to a point
    c = bpy.data.hair_curves.new(name)
    c.add_curves([k] * n)
    c.attributes["position"].data.foreach_set("vector", np.asarray(points, np.float32).ravel())
    t = np.linspace(0, 1, k)
    fall = np.where(t < 0.55, 1.0, 1 - (1 - tip) * ((t - 0.55) / 0.45).clip(0) ** 1.3)
    r = c.attributes.get("radius") or c.attributes.new("radius", "FLOAT", "POINT")
    r.data.foreach_set("value", (np.broadcast_to(np.asarray(thick, float).reshape(-1, 1), (n, 1)) * 0.5 * fall).astype(np.float32).ravel())
    c.materials.append(look)
    o = bpy.data.objects.new(name, c)
    bpy.context.scene.collection.objects.link(o)
    s = bpy.context.scene
    if hasattr(s, "cycles_curves"):
        s.cycles_curves.shape, s.cycles_curves.subdivisions = "RIBBONS", 2
    if name == "hair":
        _hair_hung(o, points)
    return o


# how much colour is in a hair, how red it is, and how many hairs have turned white. In the sun even black hair is a very dark brown
_HAIR = {"black": (0.976, 0.08), "jet black": (0.9996, 0.0), "dark brown": (0.91, 0.06), "brown": (0.74, 0.06), "light brown": (0.54, 0.06), "dark blond": (0.38, 0.06), "blond": (0.23, 0.05), "blonde": (0.23, 0.05), "light blond": (0.13, 0.04), "auburn": (0.70, 0.90), "red": (0.56, 1.0),
    "greying": (0.95, 0.03, 0.25), "grey": (0.93, 0.0, 0.60), "gray": (0.93, 0.0, 0.60), "silver": (0.80, 0.0, 0.85), "white": (0.04, 0.0)}


def _hair_look(color="black", rough=None, name="hair"):
    """What hair is made of. rough: how wide its shine is; if it is left out: narrow and strong on black hair, where the shine is all there is to see, wide on other hair."""
    clear = rough is None and color in ("black", "jet black")
    rough = rough or (0.18 if clear else 0.42)
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    t = m.node_tree
    g = _Nodes(t)
    t.nodes.remove(t.nodes["Principled BSDF"])
    h = t.nodes.new("ShaderNodeBsdfHairPrincipled")
    if hasattr(h, "model"):
        h.model = "CHIANG"
    if color in _HAIR:
        dark, red, white = (_HAIR[color] + (0.0,))[:3]
        much = -math.log(max(1 - dark, 1e-4))
        tone = np.array([0.506, 0.841, 1.653]) * (1 - red) + np.array([0.343, 0.733, 1.924]) * red  # what the two dyes of hair take out of the light
        tone = tone + (tone.mean() - tone) * (0.20 if dark > 0.05 else 0.6) * (1 - red) ** 2  # hair that is not red looks duller than the dyes alone would make it
        h.parametrization = "ABSORPTION"
        info = g.node("HairInfo")
        few = g.math("MULTIPLY_ADD", g.out(info, "Random"), 0.30 * much, 0.85 * much)  # hairs differ by some 15 % in how much colour is in them
        if name == "hair" and much > 0.1:  # sun and washing have bleached the ends of long hair, and small strands differ
            ends = g.math("MULTIPLY", g.step(g.out(info, "Length"), 0.03, 0.13, 0.0, 0.42 * (1 - _ease(much, 2.4, 4.0))), g.math("POWER", g.out(info, "Intercept"), 1.3))
            tint = g.out(g.node("Attribute", attribute_type="GEOMETRY", attribute_name="tint"), "Fac")
            few = g.math("MULTIPLY", g.math("SUBTRACT", 1.0, ends), g.math("MULTIPLY", few, g.math("MULTIPLY_ADD", tint, 0.22, 1.0)))
        if white:  # grey hair is white hair among dark hair
            few = g.math("MULTIPLY", few, g.math("SUBTRACT", 1.0, g.math("MULTIPLY", g.math("LESS_THAN", g.math("FRACT", g.math("MULTIPLY", g.out(info, "Random"), 37.0)), white), 1 - 0.03 / much)))
        g.put(h.inputs["Absorption Coefficient"], g.vector("SCALE", tuple(float(q) for q in tone), scale=few))
    else:
        h.parametrization = "COLOR"
        h.inputs["Color"].default_value = rgb(color)
    h.inputs["IOR"].default_value = 1.5 if clear else 1.36  # a little less white shine than a clean single hair has: oil and dust are on it
    h.inputs["Roughness"].default_value, h.inputs["Radial Roughness"].default_value = rough, 0.5
    h.inputs["Random Roughness"].default_value = 0.25
    t.links.new(h.outputs[0], t.nodes["Material Output"].inputs["Surface"])
    return m


# ---- where hair grows ----

def _hair_spots(head, weight, count, rng):
    """Places on the skin, more of them where weight is higher: where they are, which way is out, and the same place on the plain face."""
    q = head.faces[np.all(head.faces < 11248, 1)]
    t = np.concatenate([q[:, :3], q[q[:, 3] >= 0][:, [0, 2, 3]]])
    a, b, c = (head.v[t[:, i]] for i in range(3))
    size = np.linalg.norm(np.cross(b - a, c - a), axis=1) / 2
    many = size * weight[t].mean(1).clip(0)
    if many.sum() <= 0:
        return np.zeros((0, 3)), np.zeros((0, 3)), np.zeros((0, 3))
    i = rng.choice(len(t), count, p=many / many.sum())
    r, s = np.sqrt(rng.random(count)), rng.random(count)
    w = np.stack([1 - r, r * (1 - s), r * s], 1)
    pick = lambda values: np.einsum("ij,ijk->ik", w, values[t[i]])
    keep = pick(weight[:, None]).ravel() > rng.random(count) * weight.max() * 0.35
    return pick(head.v)[keep], _unit(pick(head.normals))[keep], pick(head.rest)[keep]


def _moved_ahead(head, front=0.0, temples=0.0, at=56, wide=15.0):
    """How far these two numbers move the hairline at each place: over the forehead, and in the two corners at the temples (one number, or two: the person's right, left).
    at, wide: where the corners are, in degrees from the middle of the forehead."""
    r = head.rest[: len(head.hairline)]
    side = np.degrees(np.arctan2(np.abs(r[:, 0]), r[:, 2]))
    high = _ease(r[:, 1], 5.5, 8.0)
    temples = np.where(r[:, 0] < 0, *np.broadcast_to(np.array(temples, float), 2))
    return high * (front * _ease(-side, -75, -45) + temples * np.exp(-(((side - at) / wide) ** 2)))


def _line_moved(head, all=0.0, front=0.0, temples=0.0):
    """Where hair begins, moved (centimetres; less than 0: further down into the face): everywhere, over the forehead, and in the two corners at the temples."""
    return _line_shaped(head, head.hairline - all - _moved_ahead(head, front, temples))


def _line_shaped(head, inside, burns=0.4, neck=-6.5, seed=1, bare=(0.0, 0.0)):
    """The same line, tidied: a narrow point in front of the ear that ends at burns (cm, 3.6 is the height of the eyes), nothing on the ears or under them,
    and an end at the neck. inside: how far inside the hair each place is (cm, less than 0: bare). bare: how much further back than usual hair begins before the ears, and behind and below them; a third number: how much skin shows between it and the front of the ear (cm)."""
    r = head.rest[: len(inside)]
    x, y, z = np.abs(r[:, 0]), r[:, 1], r[:, 2]
    ragged = 0.10 * np.sin(y * 4.1 + seed) + 0.07 * np.sin(y * 9.7 + z * 5 + seed * 2)
    ahead = np.interp(y, (burns, burns + 1.0, burns + 2.4, max(4.6, burns + 2.8), max(6.0, burns + 3.4), max(7.5, burns + 4.0)), (1.05, 1.60, 2.20, 3.40, 5.0, 9.0)) - bare[0] * np.interp(y, (burns, burns + 2.4, 6.0, 8.0), (0.2, 1.0, 1.0, 0.3))
    front = np.where(y < 7.4, (ahead - z) * np.interp(y, (3.0, 6.0), (1.9, 1.0)) + ragged, 9.0)
    front = np.where(z > 0.2, np.minimum(front, (y - burns) * 1.3 + ragged), front)
    inside = np.where(x > 5.6, np.minimum(inside, front), inside)
    inside = np.where((x > 5.6) & (y < 3.4) & (z > np.interp(y, (-0.5, 1.0, 3.0), (0.95, 0.65, 0.2))), np.maximum(inside, np.minimum(front, 0.8)), inside)
    if len(bare) > 2:  # skin shows between the ear and the hair before it
        room = np.interp(y, (-0.5, 1.0, 3.0), (0.95, 0.65, 0.2)) + bare[2] * _ease(4.4 - y, 0.0, 1.2)
        inside = np.where((x > 5.6) & (y < 4.4) & (z > -0.6) & (z < 4.0), np.minimum(inside, z - room), inside)
    behind = np.interp(y, (-7.0, -4.0, -1.5, 1.0, 3.0), (-3.6, -3.0, -2.4, -2.2, -1.2)) - bare[1] * _ease(-y, -3.5, 1.0)
    under = (z < 1.2) & (y < 2.8) & (z > -4.5 - bare[1])
    inside = np.where(under, np.minimum(inside, np.where((z > 0.6) & (y > burns), 9.0, behind - z)), inside)
    inside = np.minimum(inside, (y - neck) * 0.8 + 0.25 * np.sin(r[:, 0] * 1.7 + seed))
    return np.where(head.maps["ear"][: len(inside)] > 0.25, -2.0, inside)


class _Skull:
    """How far out the head reaches in every direction, so hair lies on it and never goes through.
    whole: with the ears, the neck and the shoulders, for long hair. on: points of what is worn on the shoulders, in the head's measure, if hair has to lie on that."""

    def __init__(self, head, whole=False, on=None):
        self.c = np.array([0, 4.4, -0.6]) + (head.v[:11248] - head.rest[:11248]).mean(0)
        keep = ((head.maps["ear"][:11248] < 0.2) | whole) & (head.rest[:11248, 1] > -9)
        q = head.v[:11248][keep] - self.c
        far = np.linalg.norm(q, axis=1)
        self.na, self.ne = 90, 46
        d = q / far[:, None]
        a = ((np.arctan2(d[:, 0], d[:, 2]) / (2 * np.pi) + 0.5) * self.na).astype(int) % self.na
        e = ((np.arcsin(d[:, 1].clip(-1, 1)) / np.pi + 0.5) * self.ne).astype(int).clip(0, self.ne - 1)
        total = np.bincount(e * self.na + a, far, self.ne * self.na).reshape(self.ne, self.na)
        count = np.bincount(e * self.na + a, minlength=self.ne * self.na).reshape(self.ne, self.na).astype(float)
        while (count == 0).any():  # holes take what is around them
            t2, c2 = (np.pad(m, ((1, 1), (0, 0))) for m in (total, count))
            t, c = (np.roll(m, 1, 1) + np.roll(m, -1, 1) + m2[:-2] + m2[2:] for m, m2 in ((total, t2), (count, c2)))
            fill = (count == 0) & (c > 0)
            total[fill], count[fill] = t[fill] / c[fill], 1
        self.r = (total / count).astype(np.float32)
        self.low = self.turned = None
        if whole:
            own = head.v[:11248][head.rest[:11248, 1] < -2.5]
            self._shoulders(own if on is None else np.concatenate([own[own[:, 1] > -9], on]), 0.8 if on is None else 0.0)

    def _shoulders(self, p, free):
        """Neck and shoulders: for every height and every side, how far the skin is from the line up the middle of the neck. free: room left there for clothes that nobody told of (cm)."""
        self.mid = float(p[p[:, 1] > -10][:, 0].mean()), -1.5
        x, z = p[:, 0] - self.mid[0], p[:, 2] - self.mid[1]
        r, a = np.hypot(x, z), ((np.arctan2(x, z) / (2 * np.pi) + 0.5) * 48).astype(int) % 48
        y = np.floor(p[:, 1] + 60).astype(int)  # one row for each centimetre, from 60 below the head up to 0
        use = (y >= 0) & (y < 60)
        total = np.bincount(y[use] * 48 + a[use], r[use], 60 * 48).reshape(60, 48)
        count = np.bincount(y[use] * 48 + a[use], minlength=60 * 48).reshape(60, 48).astype(float)
        far = np.where(count > 0, total / np.maximum(count, 1), np.nan)
        side = np.abs(np.sin((np.arange(48) + 0.5) * 2 * np.pi / 48))
        for k in range(48):
            have = np.where(np.isfinite(far[:, k]))[0]
            if len(have):
                far[:, k] = np.interp(np.arange(60), have, far[have, k])
                j = np.arange(have[0])
                far[j, k] = np.minimum(far[have[0], k] + (0.25 + 1.3 * side[k] ** 2) * (have[0] - j), np.maximum(far[have[0], k], 8.0 + 13.0 * side[k] ** 2))  # shoulders and chest go on below what is known
        while np.isnan(far).any():
            far = np.where(np.isnan(far), np.nanmean([np.roll(far, 1, 1), np.roll(far, -1, 1)], 0), far)
        for _ in range(2):
            far = 0.5 * far + 0.25 * (np.roll(far, 1, 1) + np.roll(far, -1, 1))
            far[1:-1] = 0.5 * far[1:-1] + 0.25 * (far[:-2] + far[2:])
        self.low = (far + free * _ease(59.5 - np.arange(60), 9.0, 13.0)[:, None]).astype(np.float32)

    def _off_low(self, p):
        if self.turned is not None:  # the head has turned on the shoulders: (turn, shift) lead from the head's measure to the shoulders'
            R, c = self.turned
            p = p @ R.T + c
        x, z = p[..., 0] - self.mid[0], p[..., 2] - self.mid[1]
        r = np.maximum(np.hypot(x, z), 1e-3)
        a, y = (np.arctan2(x, z) / (2 * np.pi) + 0.5) * 48 - 0.5, (p[..., 1] + 59.5).clip(0, 58.99)
        i, j = np.floor(a).astype(np.int32), y.astype(np.int32)
        f, g = a - i, y - j
        i, k, m = i % 48, (i + 1) % 48, self.low
        under, over = m[j, i] * (1 - f) + m[j, k] * f, m[j + 1, i] * (1 - f) + m[j + 1, k] * f
        slope = over - under
        size = np.sqrt(1 + slope * slope)
        e = np.stack([x / r, -slope, z / r], -1) / size[..., None]
        return (r - under - slope * g) / size, e if self.turned is None else e @ self.turned[0]

    def far(self, d):
        a = (np.arctan2(d[..., 0], d[..., 2]) * (0.5 / np.pi) + 0.5) * self.na - 0.5
        e = (np.arcsin(d[..., 1].clip(-1, 1)) / np.pi + 0.5) * self.ne - 0.5
        a0, e0 = np.floor(a).astype(np.int32), np.floor(e).astype(np.int32)
        fa, fe = a - a0, e - e0
        low, high = e0.clip(0, self.ne - 1) * self.na, (e0 + 1).clip(0, self.ne - 1) * self.na
        a0, a1, r = a0 % self.na, (a0 + 1) % self.na, self.r.ravel()
        return (r[low + a0] * (1 - fa) + r[low + a1] * fa) * (1 - fe) + (r[high + a0] * (1 - fa) + r[high + a1] * fa) * fe

    def off(self, p):
        """How far the points are from the skin (less than 0: inside), and which way is out."""
        q = p - self.c.astype(p.dtype)
        r = np.sqrt(np.einsum("...i,...i->...", q, q))
        d = q / np.maximum(r, 1e-6)[..., None]
        gap = r - self.far(d)
        if self.low is not None:
            low = p[..., 1] < -2.0
            g, e = self._off_low(p[low])
            less = g < gap[low]
            gap[low], d[low] = np.where(less, g, gap[low]), np.where(less[:, None], e, d[low])
        return gap, d

    def out(self, p, room):
        """The same points, moved out to at least room above the skin."""
        gap, d = self.off(p)
        return p + d * np.maximum(room - gap, 0)[..., None]


# ---- locks that bend like rods ----

def _lock_ways(paths, first=None):
    """The way each lock runs at its points, and two directions across it: to its side, and away from the head. first: which way is out at the roots."""
    T = np.empty_like(paths)
    T[:, 1:-1], T[:, 0], T[:, -1] = paths[:, 2:] - paths[:, :-2], paths[:, 1] - paths[:, 0], paths[:, -1] - paths[:, -2]
    T = _unit(T)
    U = np.empty_like(T)
    u = first
    for k in range(T.shape[1]):
        t = T[:, k]
        u = u - t * np.einsum("ij,ij->i", u, t)[:, None]
        u = u / np.maximum(np.sqrt(np.einsum("ij,ij->i", u, u)), 1e-6)[:, None]
        U[:, k] = u
    return T, np.cross(U, T), U


def _solved(D, E, F, b):
    """Solves for all locks at once, going along them point by point: each point is tied to the next by E and to the one after that by F.
    D, E: points x 3 x 3 x locks, F: points x locks, b: points x 3 x locks. (A general solver takes far longer for this, and stalls when it is given several threads.)"""
    n = len(D)
    P, U = [None] * n, [None] * n
    for i in range(n):
        (a, p, q), (_, d, r), (_, _, f) = D[i]
        A, B, C, H = d * f - r * r, q * r - p * f, p * r - q * d, p * q - a * r
        P[i] = np.array([[A, B, C], [B, a * f - q * q, H], [C, H, a * d - p * p]]) / (a * A + p * B + q * C)
        b[i] = np.einsum("abl,bl->al", P[i], b[i])
        if i + 1 < n:
            U[i] = np.einsum("abl,bcl->acl", P[i], E[i])
            D[i + 1] -= np.einsum("bal,bcl->acl", E[i], U[i])
            b[i + 1] -= np.einsum("bal,bl->al", E[i], b[i])
        if i + 2 < n:
            E[i + 1] -= F[i] * U[i].transpose(1, 0, 2)
            D[i + 2] -= F[i] ** 2 * P[i]
            b[i + 2] -= F[i] * b[i]
    for i in range(n - 2, -1, -1):
        b[i] -= np.einsum("abl,bl->al", U[i], b[i + 1])
        if i + 2 < n:
            b[i] -= F[i] * np.einsum("abl,bl->al", P[i], b[i + 2])
    return b


class _Rods:
    """Locks as rods, each held in the skin at its root: they keep their length, want the shape they were dried in, and give way to what pushes them.
    rest: that shape (locks x points x 3). firm: how long a lock is (cm) before it bends under its own weight. hold: how much it wants back to its place."""

    def __init__(self, rest, firm=7.0, hold=0.0):
        L, K = rest.shape[:2]
        self.rest = rest
        s = np.diff(rest, axis=1)
        self.h = np.linalg.norm(s, axis=2)
        self.t = s / np.maximum(self.h, 1e-6)[..., None]
        self.bend = np.diff(s, axis=1)  # at the points 1 .. K-2
        h, t = self.h.mean(1), np.linspace(0, 1, K)
        firm = np.broadcast_to(np.asarray(firm, float), (L,))
        self.wb = (firm / h)[:, None] ** 3 * (1 - 0.75 * t[1:-1])[None]  # thinner towards the tip
        self.ws = np.maximum(self.wb.max(1), 100.0) * 6
        self.weight = h[:, None] * (1 - 0.6 * t)[None]  # 1 is what a centimetre of a lock weighs
        self.hold = np.broadcast_to(np.asarray(hold, float), (L, K)) * h[:, None]
        w = self.wb.T  # how the bending ties every point to itself, to the next and to the one after that
        own, first, second = self.hold.T + 0.0, np.zeros((K, L)), np.zeros((K, L))
        own[:-2] += w
        own[1:-1] += 4 * w
        own[2:] += w
        first[:-2] -= 2 * w
        first[1:-1] -= 2 * w
        second[:-2] += w
        self.ties = own[2:], first[2:], second[2:]

    def turned(self, x, turn=None):
        """The bends each rod wants, brought along by how its pieces have turned since. turn: how the skin at the root has turned."""
        t = np.diff(x, axis=1)
        t = np.moveaxis(t / np.maximum(np.sqrt(np.einsum("ijk,ijk->ij", t, t)), 1e-6)[..., None], 2, 0)
        want, bend = (np.moveaxis(m if turn is None else m @ turn.T, 2, 0) for m in (self.t, self.bend))
        cross = lambda a, b: np.stack((a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]))
        out = np.empty_like(self.bend)
        w, v = np.ones(len(x)), np.zeros((3, len(x)))  # the turn so far, as four numbers
        for k in range(x.shape[1] - 2):
            a, b = want[:, :, k], bend[:, :, k]
            c = cross(v, a)
            a = a + 2 * (w * c + cross(v, c))
            c = cross(v, b)
            b = b + 2 * (w * c + cross(v, c))
            q, z = cross(a, t[:, :, k]), 1 + (a * t[:, :, k]).sum(0)  # the shortest turn from where it would point to where it points
            size = np.maximum(np.sqrt(z * z + (q * q).sum(0)), 1e-3)
            q, z = q / size, z / size
            c = cross(q, b)
            out[:, k] = (b + 2 * (z * c + cross(q, c))).T
            w, v = z * w - (q * v).sum(0), z * v + w * q + cross(q, v)
        return out

    def step(self, x, was, slow, push, goal=None, turn=None, solid=None, most=1.2, against=None):
        """One step towards where length, shape, weight and pushes are at peace. was: where the points would go on their own, slow: how much they keep to that.
        solid: gives how deep points are inside what they must not enter, and which way is out. against: stiffness of the push at each point, on top."""
        bend = np.diff(x, 2, axis=1) - self.turned(x, turn)
        g = self.hold[..., None] * (x - (self.rest if goal is None else goal)) + (self.weight * slow)[..., None] * (x - was) - push
        c = self.wb[..., None] * bend
        g[:, :-2] += c
        g[:, 1:-1] -= 2 * c
        g[:, 2:] += c
        s = np.diff(x, axis=1)
        far = np.maximum(np.sqrt(np.einsum("ijk,ijk->ij", s, s)), 1e-6)
        u = s / far[..., None]
        f = (self.ws[:, None] * (far - self.h))[..., None] * u
        g[:, 1:] += f
        g[:, :-1] -= f
        k = np.maximum(1 - self.h / far, 0.0).T
        u = u.transpose(1, 2, 0)
        S = (self.ws * (1 - k))[:, None, None] * u[:, :, None] * u[:, None]
        own, first, second = self.ties
        own = own + (self.weight.T * slow + (0 if against is None else against.T))[2:]
        for a in range(3):
            S[:, a, a] += self.ws * k
        D, E = S[1:].copy(), np.zeros_like(S[1:])
        D[:-1] += S[2:]
        E[:-1] -= S[2:]
        for a in range(3):
            D[:, a, a] += own
            E[:, a, a] += first
        if solid is not None:
            deep, way = solid(x[:, 2:])
            w = np.where(deep > 0, self.ws[:, None] * 0.5, 0.0)
            g[:, 2:] -= (w * deep)[..., None] * way
            way = way.transpose(1, 2, 0)
            D += w.T[:, None, None] * way[:, :, None] * way[:, None]
        dx = _solved(D, E, second, -g[:, 2:].transpose(1, 2, 0)).transpose(2, 0, 1)
        size = np.sqrt(np.einsum("ijk,ijk->ij", dx, dx)).max(1)
        x = x.copy()
        x[:, 2:] += dx * np.minimum(1, most / np.maximum(size, 1e-9))[:, None, None]
        return x


class _Pile:
    """How densely hair lies in every small cube of space round the head. mass: centimetres of hair at every point of the locks."""

    N = 43
    CORNERS = [(a, b, c) for a in (0, 1) for b in (0, 1) for c in (0, 1)]

    def __init__(self, x, mass, skull):
        n = self.N
        self.CELL = 1.1 if skull.low is None else 1.7
        self.skull, self.low = skull, skull.c - self.CELL * n * (np.array([0.5, 0.5, 0.5]) if skull.low is None else np.array([0.5, 0.72, 0.5]))
        self.i, self.f = self._where(x)
        w = np.stack([self._part(self.f, c) for c in self.CORNERS])
        d = np.bincount(self.i.ravel(), (w * mass.ravel()).ravel(), n ** 3).reshape(n, n, n) / self.CELL ** 3
        for ax in range(3):
            d = 0.5 * d + 0.25 * (np.roll(d, 1, ax) + np.roll(d, -1, ax))
        self.d = d

    def _where(self, x):
        q = ((x.reshape(-1, 3) - self.low) / self.CELL).clip(1, self.N - 2)
        i = q.astype(np.int64)
        at = (i[:, 0] * self.N + i[:, 1]) * self.N + i[:, 2]
        return np.stack([at + (a * self.N + b) * self.N + c for a, b, c in self.CORNERS]), q - i

    def _part(self, f, corner, leave=-1):
        w = 1.0
        for k in range(3):
            if k != leave:
                w = w * (f[:, k] if corner[k] else 1 - f[:, k])
        return w

    def at(self, x):
        i, f = self._where(x)
        return sum(self._part(f, c) * self.d.ravel()[i[m]] for m, c in enumerate(self.CORNERS)).reshape(x.shape[:-1])

    def push(self, room):
        """Where hair is packed closer than room (hairs through a square centimetre; two numbers: on the head and at the neck), it pushes apart: the push at every point."""
        n, skull = self.N, self.skull
        up, low = np.broadcast_to(np.array(room, float), 2)
        y = np.arange(n) * self.CELL + self.low[1] - skull.c[1] + 4.4
        p = np.maximum(self.d / (up + (low - up) * _ease(-y, -7.0, 0.0))[:, None] - 1, 0)
        wall = getattr(skull, "_wall", None)
        if wall is None:
            g = (np.stack(np.meshgrid(*[np.arange(n)] * 3, indexing="ij"), -1) * self.CELL + self.low).reshape(-1, 3)
            wall = skull._wall = (skull.off(g)[0] < -0.4).reshape(n, n, n)
        p[wall] = np.maximum(p[wall], 0.6)
        p = p.ravel()
        out = np.zeros((self.f.shape[0], 3))
        for ax in range(3):
            for m, c in enumerate(self.CORNERS):
                out[:, ax] -= (1 if c[ax] else -1) * self._part(self.f, c, ax) * p[self.i[m]]
        return out / self.CELL


# ---- haircuts ----

# One line per haircut. Five numbers, or five ways, stand for five places: the front, the top, the crown, the sides, the back.
# long: how long (cm). neck: how long at the neck. way: where it is combed to (to the person's left, up, ahead); fall: where it goes further out.
# part: where it divides, cm from the middle to the person's left (two numbers: at the forehead, at the crown); blend: how unevenly (cm); other: the way beyond that line, on the outer side.
# beside: the front beside the parting has its own: between which distances from the parting this ends (cm), lift, turn, way, fall.
# over: between which two distances from the middle (cm) hair that is combed across the head turns to fall, and which way it falls there.
# lift: degrees it stands off the skin where it grows; flat: how much less beside a parting (0..1). turn: within how many cm it lies over. high: how far above the skin the uppermost locks lie then.
# roof: what stands further off the skin than this is pressed down (cm).
# drop: small strands that fall over the line of the hair onto the forehead: how many, how far at least and at most (cm), between which degrees from the middle (more than 0: to the person's left).
# reach: how high the outside of the hair stands off the skin in the end (cm): at the five places, and at the foot of the sides and of the back.
# sink: a lock with less hair than this under it sinks, so that no loops stand in the air (hairs through a square centimetre; 0: never).
# even: how much all locks lie at that same height, as one sheet (0..1).
# tufts: some locks go together and lie on top of the others: how wide such a tuft is at the skin (cm), the share of the locks in tufts, how alike they are (0..1), how much they draw together (0..1), how much higher they lie (cm). Each also as five numbers.
# other_tufts: the same beyond the parting.
# slant: how many degrees the locks differ in how they stand off the skin.
# firm: how long a lock is before it bends under its own weight. loose: how many degrees the locks differ in their way (one number, or five).
# trim: how much shorter and flatter hair is where the top turns into the sides (0..1); tight: how much closer it lies further down.
# wave, span: how far the waves go to either side (cm), and how long one is. locks: how many.
# layout: any whole number: another way for the locks to fall, one that stays the same when the face or the line of the hair is changed a little.
# gather: how much a lock narrows, point: how much more its end does (0..1; one number, or five); fine: how wide the small strands in it stay (0..1);
# alone: less means more hairs that keep to no strand;
# mix: how far the hairs of locks side by side run into one another (cm).
# room: how closely hair may be packed before it pushes apart, hairs through a square centimetre (one number, or two: on the head, at the neck).
# sticks: how much the locks move together; keeps: how much they want back to their place; supple: how much less firm it is when it moves;
# heavy: how fast air must be to carry a lock, cm a second; calm: how quickly swinging dies away.
# wide: how far hair may reach to the side of the middle (cm).
# hang: 1 for long hair, which hangs freely below the ears and lies on the shoulders. behind: hair that grows further back than this (cm, from the ears) falls behind them.
# curl: waves of small strands: how far they go out, how long one is, how far from the skin they begin (cm).
# tuck: how much the ends of a bob turn in to the neck.
# frizz: how much hairs wander off their strand; thin: how much shorter some hairs are than the lock, so that ends get thin (0..1).
# tie: long hair is drawn to one place at the back and tied: how high (degrees, 0 is straight behind), and "tail" or "bun".
# bare: how much further back than usual hair begins before the ears, and behind them; if there is a third number: how much skin shows between the ear and the hair before it (cm). burns, nape: how far down it grows before the ears and at the neck.
# ahead: how much further into the face than usual hair begins: over the forehead, in the corner at the right temple, at the left one (cm); if there are two more numbers: how many degrees from the middle those corners are, and how wide.
# short: how long hair is below the scissors' line (cm). uneven: how much the locks differ in length; soft: how much the hairs do at the scissors' line (cm).
# edge: where the scissors went, how high (cm, 3.6 is the height of the eyes) for each side of the head (degrees: 0 ahead, 90 the left ear, -90 the right one, 180 behind).
_ANY_CUT = dict(neck=2.0, lift=(50, 45, 35, 22, 22), turn=3.5, high=(1.2, 1.1, 0.9, 0.6, 0.7), even=0.0, firm=7.0, loose=18, wave=(0.3, 0.3, 0.3, 0.2, 0.2), span=5.5, locks=300, gather=0.20, point=0.45, slant=9, fine=0.45, alone=2.2, mix=0.32, room=700.0, part=None, short=0.8, blend=0.6, burns=0.4, bare=(0.0, 0.0), ahead=(0.0, 0.0, 0.0), layout=None, sink=0, reach=None, drop=None, nape=-6.0, stray=0.012, uneven=0.12, soft=0.12, flat=0.45, tight=0.6, trim=0.0, sticks=0.20, keeps=0.025, supple=0.62, heavy=170.0, calm=5.0, hang=0.0, thin=0.32, frizz=1.0)


def _edge(front=7.2, ears=4.2, neck=-6.5):
    """A line for the scissors that is the same on both sides: over the forehead, round the ears, down to the neck."""
    half = ((0, front), (20, front), (38, front - 0.4), (50, min(front - 0.9, 6.2)), (58, 5.4), (65, 4.2), (70, 2.8), (75, 2.4), (79, 3.4), (84, ears - 0.1), (92, ears), (101, ears - 0.8), (110, 1.5), (120, -2.0), (135, neck + 1.0), (180, neck))
    return tuple((-a, h) for a, h in half[:0:-1]) + half


_CUTS = {
    "parted": dict(long=(16.0, 14.0, 11.0, 6.0, 12.0), neck=2.6, nape=-7.4, wide=10.2, burns=-1.0, bare=(-1.7, 1.7, 1.1), short=0.9, lift=(84, 62, 44, 26, 20), high=(3.5, 2.2, 3.1, 1.2, 0.9), roof=(4.9, 3.1, 4.8, 3.4, 3.4), even=0.5, tight=0.6, firm=9.0, room=(420.0, 1000.0), flat=0.0, blend=1.1, part=(-3.4, -1.0), ahead=(1.0, 2.4, 0.0, 42, 14), layout=46,
        way=((0.7, 0.1, -0.1), (0.8, 0.1, -0.15), (0.25, -0.3, -0.75), (0.0, -0.9, -0.4), (0.0, -1.0, 0.0)), fall=((0.52, -1.1, -0.45), (0.48, -1.1, -0.45), (0.2, -0.85, -0.4), (0.0, -1.0, -0.2), (0.0, -1.0, 0.1)),
        other=((-0.3, -0.95, -0.25), (-0.6, 0.05, -0.4), (-0.2, -0.3, -0.75), (0.0, -0.95, -0.3), (0.0, -1.0, 0.0)), other_fall=((-0.1, -1.0, -0.35), (-0.35, -1.0, -0.3), (-0.15, -0.8, -0.5), (0.0, -1.0, -0.3), (0.0, -1.0, 0.1)), other_lift=(34, 48, 48, 24, 18), beside=(3.0, 5.0, 58, 4.5, (0.35, 0.95, 0.0), (0.52, -1.1, -0.45)), over=(0.0, 4.0, (0.2, -1.0, -0.45)),
        tufts=((2.6, 2.6, 2.0, 1.4, 1.4), (0.75, 0.75, 0.3, 0, 0), 0.98, (0.5, 0.4, 0.3, 0, 0), (0.4, 0.2, 0, 0, 0)), other_tufts=((2.2, 2.4, 2.0, 1.4, 1.4), (0.75, 0.6, 0.3, 0, 0), 0.98, (0.5, 0.4, 0.2, 0, 0), (0.4, 0, 0, 0, 0)), slant=4,
        loose=(4, 4, 6, 7, 7), wave=(0.05, 0.1, 0.2, 0.18, 0.14), span=6.5, frizz=0.12, uneven=0.02, soft=0.4, locks=1200, gather=(0.1, 0.12, 0.2, 0.1, 0.06), point=(0.12, 0.2, 0.3, 0.2, 0.1), fine=0.9, mix=0.4, thin=0.15, stray=0.004, fade=(-1.5, 6.0, 1.9),
        reach=(4.55, 3.05, 3.65, 3.4, 3.9, 2.0, 1.75), sink=100, drop=(12, 1.6, 3.4, -42, 34),
        edge=((-180, -7.8), (-150, -8.0), (-138, -7.8), (-126, -6.0), (-114, -0.6), (-104, 3.6), (-92, 5.6), (-84, 5.8), (-79, 5.0), (-75, 3.2), (-70, 2.0), (-65, 2.0), (-58, 4.0), (-48, 6.4), (-38, 8.0), (-25, 9.0), (0, 9.0), (20, 8.8), (32, 8.0), (42, 7.2), (52, 6.6), (62, 6.0), (69, 5.6), (74, 5.2), (79, 4.8), (84, 5.4), (92, 5.4), (104, 3.6), (114, -0.6), (126, -6.0), (138, -7.8), (150, -8.0), (180, -7.8))),
    "textured": dict(long=(6.6, 6.3, 5.5, 3.2, 3.2), neck=1.2, nape=-5.4, lift=(72, 66, 50, 8, 14), high=(2.1, 2.0, 1.4, 0.5, 0.6), even=0.3, part=3.0, blend=2.4, flat=0.10, firm=7.0, loose=(12, 17, 14, 6, 6), uneven=0.12, soft=0.3, locks=900, gather=(0.20, 0.20, 0.15, 0.06, 0.06), point=(0.45, 0.45, 0.40, 0.20, 0.10), wave=(0.24, 0.26, 0.20, 0.06, 0.06), span=6.0, fade=(-2.0, 7.0, 1.4), trim=0.4, wide=9.0,
        way=((-0.50, 0.45, 0.50), (-0.75, 0.12, 0.10), (-0.20, -0.40, -0.60), (0, -0.95, 0.05), (0, -1, 0)), fall=((-0.75, -0.15, 0.35), (-0.80, -0.40, 0.15), (-0.25, -0.70, -0.40), (0, -1, 0.05), (0, -1, 0)),
        other=((0.40, 0.40, 0.45), (0.75, 0.0, 0.0), (0.25, -0.40, -0.60), (0, -0.95, 0.05), (0, -1, 0)), other_fall=((0.65, -0.20, 0.30), (0.70, -0.60, 0.05), (0.20, -0.70, -0.40), (0, -1, 0.05), (0, -1, 0)), other_lift=(68, 62, 50, 8, 14), edge=_edge(9.2, neck=-6.0)),
    "messy": dict(long=(7.2, 7.0, 6.0, 3.0, 3.8), neck=1.8, trim=0.6, wide=9.6, lift=(56, 58, 52, 34, 32), high=(1.9, 2.1, 1.8, 0.9, 1.0), firm=6.0, loose=34, uneven=0.24, locks=560, wave=(0.34, 0.34, 0.32, 0.22, 0.20), span=5.0, fade=(-3.0, 5.0, 1.8),
        way=((-0.45, -0.10, 0.60), (-0.35, 0.0, 0.75), (0.20, -0.40, 0.30), (0, -0.90, 0.15), (0, -1, 0)), fall=((-0.40, -0.80, 0.45), (-0.45, -0.40, 0.60), (0.10, -0.80, 0.0), (0, -1, 0.10), (0, -1, 0)), edge=_edge(6.0)),
    "comma": dict(long=(12.0, 11.5, 10.0, 6.0, 6.4), neck=3.0, wide=9.9, lift=(70, 66, 62, 30, 34), high=(2.4, 2.4, 2.4, 0.9, 1.1), even=0.8, tight=0.80, part=1.7, flat=0.25, firm=8.0, loose=7, uneven=0.05, locks=620, gather=0.14, fine=0.55, wave=(0.18, 0.19, 0.18, 0.12, 0.10), span=9.0, frizz=0.4, thin=0.2, stray=0.005, fade=(-3.5, 4.5, 2.6),
        way=((-0.65, 0.30, 0.30), (-0.80, 0.10, 0.0), (-0.25, -0.35, -0.65), (0, -0.92, -0.20), (0, -1, 0)), fall=((-0.55, -1.0, 0.30), (-0.80, -0.75, 0.10), (-0.20, -0.80, -0.40), (0, -1, -0.10), (0, -1, 0)),
        other=((0.80, -0.10, 0.20), (0.80, -0.05, -0.10), (0.25, -0.35, -0.65), (0, -0.92, -0.20), (0, -1, 0)), other_fall=((0.55, -1.0, 0.20), (0.75, -0.80, 0.05), (0.20, -0.80, -0.40), (0, -1, -0.10), (0, -1, 0)), other_lift=(60, 60, 62, 30, 34),
        edge=((-180, -5.6), (-135, -3.6), (-114, 0.6), (-102, 3.4), (-91, 4.3), (-84, 4.2), (-79, 3.2), (-75, 2.2), (-70, 2.4), (-64, 3.4), (-55, 4.4), (-35, 5.0), (-15, 6.4), (0, 7.4), (20, 8.2), (45, 6.8), (55, 5.2), (64, 3.8), (70, 2.6), (75, 2.2), (79, 3.2), (84, 4.2), (91, 4.3), (102, 3.4), (114, 0.6), (135, -3.6), (180, -5.6))),
    "quiff": dict(long=(11.0, 9.0, 6.5, 2.0, 2.4), neck=0.9, nape=-5.2, trim=0.8, wide=8.8, lift=(82, 70, 50, 20, 22), high=(3.0, 2.5, 1.6, 0.4, 0.5), even=0.8, turn=2.6, firm=8.0, loose=6, uneven=0.05, locks=460, gather=0.24, fine=0.50, wave=(0.14, 0.14, 0.14, 0.06, 0.06), span=7.0, frizz=0.6, thin=0.2, fade=(0.5, 9.0, 0.7), stray=0.006,
        way=((-0.55, 0.48, -0.48), (-0.52, 0.06, -0.75), (-0.10, -0.35, -0.80), (0, -0.80, -0.45), (0, -1, -0.10)), fall=((-0.75, -0.30, -0.75), (-0.62, -0.35, -0.68), (-0.10, -0.60, -0.65), (0, -0.90, -0.35), (0, -1, -0.05)), edge=_edge(7.6, neck=-5.8)),
    "crop": dict(long=(3.2, 3.0, 2.6, 1.0, 1.4), neck=0.6, nape=-5.2, trim=0.8, lift=(46, 50, 46, 30, 30), high=(1.0, 1.1, 0.9, 0.4, 0.5), turn=2.2, firm=5.0, loose=24, uneven=0.18, locks=700, gather=0.25, fine=0.55, wave=(0.07, 0.07, 0.07, 0.04, 0.04), span=4.0, fade=(-2.0, 7.5, 0.6), stray=0.004,
        way=((0.0, -0.20, 0.90), (0.0, 0.0, 0.90), (0.20, -0.40, 0.30), (0, -0.90, 0.10), (0, -1, 0)), edge=_edge(6.6, neck=-5.7)),
    "buzz": dict(long=(0.70, 0.70, 0.65, 0.42, 0.42), neck=0.30, nape=-5.2, lift=(58, 58, 56, 44, 44), high=(0.6, 0.6, 0.6, 0.4, 0.4), turn=8.0, firm=5.0, loose=8, frizz=0.3, uneven=0.05, locks=420, gather=0.0, fine=1.0, mix=0.6, wave=(0, 0, 0, 0, 0), stray=0.0, short=0.4,
        way=((0.0, 0.10, 0.90), (0.0, 0.0, 0.90), (0.20, -0.40, 0.30), (0, -0.90, 0.10), (0, -1, 0))),
    "slick": dict(long=(11.0, 11.0, 9.0, 6.5, 6.0), neck=1.4, nape=-5.4, wide=8.8, lift=(46, 24, 14, 8, 14), high=(1.1, 0.7, 0.5, 0.3, 0.5), turn=2.0, firm=6.0, room=2500.0, loose=3, uneven=0.04, locks=560, gather=0.30, fine=0.35, wave=(0.04, 0.04, 0.03, 0.03, 0.03), span=8.0, frizz=0.4, fade=(-4.0, 4.0, 1.6), stray=0.003,
        way=((0.0, 0.12, -1.0), (0.0, -0.10, -1.0), (0.0, -0.70, -0.60), (0, -0.55, -0.85), (0, -1, -0.10)), edge=_edge(9.0, 4.4, -5.9)),
    "side part": dict(long=(8.6, 8.4, 6.6, 2.4, 3.0), neck=1.0, nape=-5.2, trim=0.6, wide=8.8, lift=(54, 46, 36, 20, 22), high=(1.7, 1.6, 1.2, 0.45, 0.6), even=0.7, turn=2.8, part=3.5, blend=0.25, flat=0.8, firm=9.0, loose=8, uneven=0.08, locks=580, gather=0.18, fine=0.50, wave=(0.14, 0.13, 0.12, 0.06, 0.06), span=8.0, frizz=0.4, thin=0.2, fade=(-2.0, 6.5, 0.8), stray=0.006,
        way=((-0.90, 0.10, -0.20), (-0.90, -0.10, -0.25), (-0.30, -0.55, -0.55), (0, -0.92, -0.25), (0, -1, 0)), fall=((-0.70, -0.75, -0.45), (-0.70, -0.75, -0.35), (-0.25, -0.75, -0.45), (0, -1, -0.20), (0, -1, 0)),
        other=((0.50, -0.55, -0.45), (0.60, -0.50, -0.45), (0.10, -0.60, -0.60), (0, -0.92, -0.25), (0, -1, 0)), edge=_edge(8.2, 4.4, -5.8)),
    "windswept": dict(long=(11.0, 10.5, 9.0, 2.6, 4.6), neck=1.2, nape=-5.6, trim=0.5, wide=9.4, lift=(50, 55, 50, 18, 26), high=(1.9, 2.7, 2.3, 0.4, 0.9), turn=3.6, firm=8.5, loose=16, uneven=0.22, locks=460, gather=0.30, wave=(0.34, 0.34, 0.32, 0.12, 0.18), span=6.5, fade=(1.0, 7.5, 1.0), stray=0.02,
        way=((0.10, 0.25, -0.95), (0.20, 0.0, -0.95), (0.15, -0.35, -0.80), (0, -0.60, -0.70), (0, -0.95, -0.20)), fall=((0.20, -0.10, -0.90), (0.25, -0.30, -0.85), (0.15, -0.65, -0.65), (0, -0.85, -0.50), (0, -1, -0.10)), edge=_edge(8.0, 4.4)),
    "swept": dict(long=(11.0, 10.0, 8.2, 4.6, 5.6), neck=1.8, trim=0.3, wide=10.4, lift=(72, 64, 52, 28, 30), high=(2.7, 2.6, 2.3, 0.9, 1.2), even=0.6, part=2.9, blend=0.4, flat=0.5, thin=0.2, frizz=0.6, firm=8.0, loose=13, uneven=0.12, locks=600, wave=(0.40, 0.38, 0.34, 0.22, 0.22), span=6.5, fade=(-1.0, 6.0, 1.5),
        way=((-0.75, 0.30, -0.40), (-0.80, 0.0, -0.35), (-0.30, -0.45, -0.65), (0, -0.85, -0.45), (0, -1, -0.10)), fall=((-0.75, -0.45, -0.35), (-0.80, -0.55, -0.20), (-0.25, -0.75, -0.45), (0, -0.95, -0.30), (0, -1, 0)),
        other=((0.70, -0.20, -0.30), (0.70, -0.25, -0.40), (0.20, -0.45, -0.65), (0, -0.85, -0.45), (0, -1, -0.10)), edge=_edge(7.8, 4.0)),
    # long hair
    "long straight": dict(long=(44.0, 46.0, 46.0, 40.0, 34.0), neck=30.0, hang=1.0, lift=(44, 40, 34, 20, 18), high=(0.9, 1.0, 1.5, 2.0, 2.0), turn=2.2, part=0.4, blend=0.12, flat=0.35, tight=0.0, firm=4.0, loose=5, uneven=0.05, locks=520, gather=0.12, fine=0.55, mix=0.45, frizz=0.35, room=1500.0, wave=(0.25, 0.25, 0.25, 0.2, 0.2), span=17.0, burns=0.0, nape=-5.5, stray=0.006, keeps=0.012, thin=0.22,
        way=((-0.85, 0.20, -0.45), (-0.80, -0.05, -0.40), (-0.20, -0.30, -0.90), (0, -1.0, -0.25), (0, -1, 0)), fall=((-0.95, -0.70, -0.30), (-0.70, -1.0, -0.30), (-0.10, -1.0, -0.40), (0, -1, -0.15), (0, -1, 0)),
        other=((0.85, 0.20, -0.45), (0.80, -0.05, -0.40), (0.20, -0.30, -0.90), (0, -1.0, -0.25), (0, -1, 0)), other_fall=((0.95, -0.70, -0.30), (0.70, -1.0, -0.30), (0.10, -1.0, -0.40), (0, -1, -0.15), (0, -1, 0)),
        edge=((-180, -25.0), (-90, -24.0), (-50, -21.0), (0, -20.0), (50, -21.0), (90, -24.0), (180, -25.0))),
}
_CUTS["long wavy"] = dict(_CUTS["long straight"], lift=(56, 50, 42, 26, 22), high=(1.3, 1.5, 1.9, 2.6, 2.4), part=1.8, blend=0.35, flat=0.25, loose=10, uneven=0.12, locks=480, gather=0.32, fine=0.42, mix=0.30, frizz=0.8, room=900.0, wave=(0.45, 0.45, 0.45, 0.45, 0.4), span=15.0, curl=(0.95, 8.5, 7.0), stray=0.014, thin=0.35)
_CUTS["bob"] = dict(_CUTS["long straight"], long=(26.0, 27.0, 25.0, 17.0, 13.0), neck=9.0, lift=(50, 46, 40, 24, 20), high=(1.1, 1.3, 1.8, 2.3, 2.1), part=1.6, uneven=0.03, thin=0.08, span=15.0, room=900.0, tuck=0.35, edge=((-180, -6.6), (-120, -7.4), (-60, -8.6), (0, -8.8), (60, -8.6), (120, -7.4), (180, -6.6)))
_CUTS["ponytail"] = dict(_CUTS["long straight"], long=(30.0, 30.0, 30.0, 18.0, 30.0), tie=(28, "tail"), burns=1.4, high=(0.2, 0.25, 0.3, 1.2, 1.2), part=None, uneven=0.10, thin=0.45, frizz=0.6, locks=460, firm=9.0, room=3600.0, curl=(0.35, 10.0, 8.0), stray=0.012, sticks=0.4)
_CUTS["ponytail"].pop("edge")
_CUTS["bun"] = dict(_CUTS["ponytail"], tie=(24, "bun"), high=(0.3, 0.45, 0.5, 1.2, 1.2), room=5000.0, stray=0.016)
_CUTS["bun"].pop("curl")
# everyday words for the cuts
_CUT_LIKE = {"short messy": "messy", "short": "messy", "brushed up": "quiff", "swept up": "quiff", "korean": "comma", "curtain": "comma", "textured fringe": "comma", "two block": "parted", "volume": "parted", "swept to the side": "parted", "wavy": "swept",
    "short crop": "crop", "very short": "crop", "shaved": "buzz", "slicked back": "slick", "combed": "side part", "wind-blown": "windswept", "windblown": "windswept", "blown back": "windswept", "tousled": "windswept",
    "long": "long straight", "long and straight": "long straight", "straight": "long straight", "long hair": "long straight", "long and wavy": "long wavy", "wavy long": "long wavy", "loose waves": "long wavy", "curls": "long wavy", "chin length": "bob", "short bob": "bob", "tied back": "ponytail", "pony tail": "ponytail", "tail": "ponytail", "updo": "bun", "knot": "bun", "top knot": "bun", "pinned up": "bun"}


def _cut_named(words):
    """The cut that the words mean. More words may stand round its name: "long wavy hair", "a messy bun": the last name counts."""
    names = dict({k: k for k in _CUTS}, **_CUT_LIKE)
    if words in names:
        return names[words]
    text = " %s " % " ".join(words.lower().split(" with ")[0].replace(",", " ").replace("-", " ").split())
    fits = [k for k in names if " %s " % k.replace("-", " ") in text]
    if not fits:
        raise KeyError("no haircut is called %r. There are: %s" % (words, ", ".join(sorted(_CUTS))))
    return names[max(fits, key=lambda k: (text.rfind(" %s " % k.replace("-", " ")) + len(k), len(k)))]


def _zones(r):
    """How much of each place on the plain head is front, top, crown, side and back."""
    e = _unit(r - np.array([0.0, 4.4, -0.6]))
    top, ahead = _ease(e[:, 1], 0.35, 0.72), e[:, 2]
    front, crown = top * _ease(ahead, 0.18, 0.60), top * _ease(-ahead, 0.05, 0.55)
    back = (1 - top) * _ease(-ahead, 0.25, 0.70)
    return np.stack([front, (top - front - crown).clip(0), crown, 1 - top - back, back], 1)


def _spread_out(p, many, rng, near=None):
    """Numbers of some of the points, none too close to another. near: how close is close, for each point."""
    pool = rng.choice(len(p), min(len(p), many * 12), replace=False)
    q, w = p[pool], rng.uniform(0.35, 1.0, len(pool)) / (1.0 if near is None else near[pool]) ** 2
    far, out = np.full(len(q), 1e9), []
    for _ in range(min(many, len(pool))):
        i = int((far * w).argmax())
        out.append(pool[i])
        far = np.minimum(far, ((q - q[i]) ** 2).sum(1))
    return np.array(out)


def _apart(p, near):
    """Numbers of some of the points, taken in their order, each at least near from all that were taken before it. What is taken here hardly depends on what there is elsewhere."""
    far, out, i = np.full(len(p), 1e9), [], 0
    while True:
        free = far[i:] > near[i:] ** 2
        k = int(free.argmax())
        if not free[k]:
            return np.array(out)
        i += k
        out.append(i)
        far = np.minimum(far, ((p - p[i]) ** 2).sum(1))


def _steady_locks(head, grows, many, size, rng):
    """Places for the locks that stay where they are when the face or the line of the hair is changed a little, and what is special about each: eight numbers that are mostly small and two between 0 and 1.
    size: how large the locks are in the five zones."""
    q = head.faces[np.all(head.faces < 11248, 1)]
    t = np.concatenate([q[:, :3], q[q[:, 3] >= 0][:, [0, 2, 3]]])
    a, b, c = (head.rest[t[:, i]] for i in range(3))
    area = np.linalg.norm(np.cross(b - a, c - a), axis=1) / 2
    n = 40000
    i = rng.choice(len(t), n, p=area / area.sum())
    r, w = np.sqrt(rng.random(n)), rng.random(n)
    w = np.stack([1 - r, r * (1 - w), r * w], 1)
    bell, even = rng.normal(0, 1, (n, 8)).clip(-2, 2), rng.random((n, 3))
    keep = (grows[t[i]] * w).sum(1) > even[:, 2] * 0.7 + 0.05
    i, w, bell, even = i[keep], w[keep], bell[keep], even[keep]
    p, out, rest = (np.einsum("ij,ijk->ik", w, m[t[i]]) for m in (head.v, head.normals, head.rest))
    wide = _zones(rest) @ np.array(size, float)
    near = wide * math.sqrt(0.80 * area.sum() / n * (1 / wide ** 2).sum() / many)
    k = _apart(rest, near)
    return p[k], _unit(out[k]), rest[k], wide[k], bell[k], even[k]


def _closest(a, b, wide=None, rng=None, blur=0.0):
    """Which of b is closest to each of a. wide: how large each of b is. blur: how frayed the borders are."""
    out = []
    a, b = a.astype(np.float32), b.astype(np.float32)
    for x in np.array_split(a, len(a) // 12000 + 1):
        d = (x * x).sum(1)[:, None] + (b * b).sum(1)[None] - 2 * x @ b.T
        if wide is not None:
            d = d / wide[None].astype(np.float32) ** 2
        if blur:
            d = np.sqrt(d.clip(0)) + rng.normal(0, blur, d.shape).astype(np.float32)
        out.append(d.argmin(1))
    return np.concatenate(out)


def _parting(s, r):
    """How far to the person's left of the middle hair divides at these places (cm)."""
    ahead, behind = np.broadcast_to(np.array(s["part"], float), 2)
    return behind + (ahead - behind) * _ease(r[:, 2], -2.0, 5.0)


def _dried(s, p, n, r, inside, past, wild, skull, K, proud=0.0):
    """The shape every lock was combed and dried in: it leaves the skin at its own slant, lies over into the comb's way and goes along the head, in waves."""
    w = _zones(r)
    side = w[:, 3] + w[:, 4]
    low = _ease(-r[:, 1], -3.0, 4.0) * w[:, 4] / np.maximum(side, 1e-6)
    long = (w @ np.array(s["long"], float)) * (1 - low) + s["neck"] * low
    long = long * (0.45 + 0.55 * _ease(inside, -0.2, 1.4)) * (1 + s["uneven"] * wild[:, 0]).clip(0.6, 1.4)
    if "fade" in s:  # shorter further down
        f0, f1, least = s["fade"]
        long = least + (long - least).clip(0) * np.maximum(_ease(r[:, 1], f0, f1), w[:, :3].sum(1))
    over = s["trim"] * _ease(np.abs(_unit(r - np.array([0.0, 4.4, -0.6]))[:, 0]), 0.40, 0.80)  # where the top turns into the sides
    long = long * (1 - 0.55 * over)
    h = long / (K - 1)
    back = skull.c - np.array([0.0, 4.4, -0.6])
    way, fall = np.array(s["way"], float), np.array(s.get("fall", s["way"]), float)
    other = np.array(s.get("other", s["way"]), float)
    other_fall = np.array(s.get("other_fall", other + [0, -0.5, 0]), float)
    turn = np.radians(w @ np.broadcast_to(np.array(s["loose"], float), 5)) * wild[:, 1]
    cos, sin = np.cos(turn)[:, None], np.sin(turn)[:, None]
    if "beside" in s:  # the front beside the parting has its own way
        c0, c1, lift2, turn2, way2, fall2 = s["beside"]
        by = w[:, 0] * (1 - _ease(np.abs(s["flip"] * r[:, 0] - _parting(s, r)) + 0.5 * wild[:, 4], c0, c1)) * (1 - past[:, 0])
        way2, fall2 = (np.array(q, float) * [s["flip"], 1, 1] for q in (way2, fall2))
    front = np.where(r[:, 2] + 1.2 * wild[:, 2] > s.get("behind", -1.0), 1.0, -1.0)  # which locks fall in front of the shoulders

    def comb(q, e, t, gap=None):
        w = _zones(q - back)
        a = (w @ way) * (1 - past) + (w @ other) * past
        b = (w @ fall) * (1 - past) + (w @ other_fall) * past
        if "beside" in s:
            a, b = a + by[:, None] * (way2 - way[0]), b + by[:, None] * (fall2 - fall[0])
        f = a + (b - a) * np.reshape(_ease(t if s["hang"] == 0 else t * long / 14, 0.20, 0.75), (-1, 1))
        if "over" in s:  # what has come across the head falls
            o0, o1, down_ = s["over"]
            f = f + (np.array(down_, float) * [s["flip"], 1, 1] - f) * (_ease(s["flip"] * (q - back)[:, 0], o0, o1) * (w[:, 0] + w[:, 1]) * (1 - past[:, 0]))[:, None]
        if not s["hang"]:  # in front of the ears it is combed straight down
            burn = (_ease(3.9 - (q - back)[:, 1], 0.0, 1.2) * _ease((q - back)[:, 2], -0.2, 0.6))[:, None]
            f = f + (np.array([0, -1.0, 0.15]) - f) * burn
        f, free = _unit(f - e * (f * e).sum(1, keepdims=True)), f
        f = f * cos + np.cross(e, f) * sin
        if s["hang"]:  # below the ears nothing holds it to the head any more: it hangs, and slides off the shoulders to the front or to the back
            at = q - back
            loose = s["hang"] * _ease(-at[:, 1], -2.0, 4.0)[:, None]
            near = 1 - _ease(np.zeros(len(q)) if gap is None else gap, 0.8, 3.5)[:, None]
            low = _ease(-at[:, 1], 3.0, 9.0)
            down = np.stack([-0.45 * low * np.tanh(at[:, 0] / 3.0), -np.ones(len(q)), 0.9 * low * front], 1)
            free = free - _unit(at * [1, 0, 1]) * (4.0 * s.get("tuck", 0.0) * _ease(-at[:, 1], 3.5, 8.5))[:, None]
            aside = _ease(6.6 - np.abs(at[:, 0]), 0.0, 2.0) * _ease(at[:, 2], 2.0, 4.5) * _ease(7.0 - at[:, 1], 0.0, 2.0)  # hair in front of the face goes aside
            f = _unit(f + (np.sign(at[:, 0]) * aside)[:, None] * [1.6, 0, 0] - (aside * [[0], [0], [1.0]]).T)
            f = _unit(f + (_unit(free * [0.5, 1, 0.5] + down * [0.25, 0.5, 0.1]) * (1 - near) + near * _unit(down - e * (down * e).sum(1, keepdims=True) + 0.05 * f) - f) * loose)
        return f, w

    rise = w @ np.array(s["lift"], float)
    if "other_lift" in s:
        rise = rise + (w @ np.array(s["other_lift"], float) - rise) * past[:, 0]
    if "beside" in s:
        rise = rise + by * (lift2 - s["lift"][0])
    if s["part"] is not None:  # beside a parting hair lies flatter
        rise = rise * (1 - s["flat"] * (1 - _ease(np.abs(s["flip"] * r[:, 0] - _parting(s, r)), 0.4, 3.0)) * w[:, :3].sum(1) * _ease(r[:, 2], -3.0, 2.0))
    lift = np.radians((rise * (1 - 0.7 * over) * (0.6 - 0.3 * over + (0.4 + 0.3 * over) * _ease(inside, 0.0, 1.5 + over)) + s["slant"] * wild[:, 2] * (1 - 0.5 * over)).clip(4, 88))[:, None]
    f, _ = comb(p, n, 0.0)
    d = f * np.cos(lift) + n * np.sin(lift)
    x = [p, p + d * h[:, None]]
    ease_in = (1 - np.exp(-h / (s["turn"] + (by * (turn2 - s["turn"]) if "beside" in s else 0.0))))[:, None]
    layer = 1 - 0.88 * (1 - s["even"]) * wild[:, 3] ** 1.6  # how far up in the pile a lock lies: many close to the top, so no sky shows through
    if s["hang"]:  # what grows higher up lies over what grows below it
        layer = 0.10 + 0.72 * _ease(r[:, 1], -3.0, 11.5) + 0.18 * wild[:, 3]
    for k in range(1, K - 1):
        q = x[-1]
        gap, e = skull.off(q)
        f, w = comb(q, e, k / (K - 1), gap)
        lie = (w @ np.array(s["high"], float)) * layer * (1 - s["tight"] * (1 - _ease((q - back)[:, 1], -6.0, 5.5)) * (w[:, 3] + w[:, 4])) + proud  # closer to the head further down
        pull = -0.9 * (1 - s["hang"] * _ease(-(q - back)[:, 1], -2.0, 3.0))
        want = _unit(f + e * np.clip((lie - gap) / 2.5, pull, 0.5)[:, None])
        d = _unit(d + (want - d) * ease_in)
        x.append(q + d * h[:, None])
    x = np.stack(x, 1)
    # waves, each lock's own: how high, how long, in which plane, and where they begin
    T, S, U = _lock_ways(x, n)
    along = np.linspace(0, 1, K)[None] * long[:, None]
    much = (w @ np.array(s["wave"], float)) * (1 + 0.30 * wild[:, 4]).clip(0.3, 1.8)
    roll = 2 * np.pi * along / (s["span"] * (1 + 0.16 * wild[:, 5]).clip(0.6, 1.5))[:, None] + wild[:, 6][:, None]
    lean = 0.9 * wild[:, 7][:, None]
    big, small = np.sin(roll) - np.sin(wild[:, 6])[:, None], np.cos(roll) - np.cos(wild[:, 6])[:, None]
    grow = (much[:, None] * _ease(along, 0.3, 4.0))[..., None]
    return x + grow * (S * (big * np.cos(lean) - 0.45 * small * np.sin(lean))[..., None] + U * (big * np.sin(lean) + 0.45 * small * np.cos(lean))[..., None])


def _in_tufts(tufts, p, wild, rng, even=None):
    """Some locks go together in tufts on top of the pile, the others stay spread out below them and are the dark ground between. Gives the tuft of every lock (-1: none); changes wild.
    even: a number (0..1) for each lock that says whether it lies on top, for locks that keep their places."""
    want, share, alike = tufts[:3]
    if even is None:
        each = 600.0 / len(p)  # square centimetres that one lock covers
        heads = _spread_out(p, max(int((each / want ** 2).sum()), 2), rng, want)
        near, on_top = _closest(p, p[heads], want[heads], rng, 0.10), rng.random(len(p)) < share
    else:
        heads = _apart(p, 0.9 * want)
        near, on_top = _closest(p, p[heads], want[heads]), even < share
    on_top[heads] = True
    first, own = wild[heads][near], np.sqrt(1 - alike ** 2)
    for k in (0, 1, 2, 4, 5, 7, 8):
        wild[:, k] = np.where(on_top, alike * first[:, k] + own * wild[:, k], wild[:, k])
    wild[:, 6] = np.where(on_top, first[:, 6] + 0.5 * own * wild[:, 5], wild[:, 6])
    wild[:, 3] = np.where(on_top, 0.25 * wild[:, 3], 0.35 + 0.65 * wild[:, 3])
    return np.where(on_top, near, -1)


def _drawn_together(x, tuft, much):
    """The locks of a tuft run towards its middle, so that it stands alone."""
    n = tuft.max() + 1
    use = tuft >= 0
    mid = np.zeros((n,) + x.shape[1:])
    np.add.at(mid, tuft[use], x[use])
    mid /= np.bincount(tuft[use], minlength=n).clip(1)[:, None, None]
    cm = np.concatenate([np.zeros((len(x), 1)), np.cumsum(np.linalg.norm(np.diff(x, axis=1), axis=2), 1)], 1)
    return np.where(use[:, None, None], x + (mid[tuft] - x) * (much[:, None] * _ease(cm, 0.4, 4.0))[..., None], x)


def _sunk(x, mass, skull, enough, steps=10):
    """Hair does not float in the air: where too little hair lies under a lock, it sinks until there is some. Only the hair over the forehead stands free."""
    back = skull.c - np.array([0.0, 4.4, -0.6])
    for _ in range(steps):
        gap, e = skull.off(x)
        free = _zones((x - back).reshape(-1, 3))[:, 0].reshape(gap.shape)
        lack = (1 - _Pile(x, mass, skull).at(x - 0.9 * e) / enough).clip(0, 1)
        x = x - e * (0.3 * lack * _ease(gap, 0.6, 1.4) * (1 - free))[..., None]
    return x


def _lock_filled(x, skull, reach):
    """The outside of the hair, brought to the height it is combed to: what stands out is pressed down, what has sunk in is lifted. reach: how high at the five places, and how high it still is at the foot of the sides and of the back (cm)."""
    gap, e = skull.off(x)
    r = x - skull.c + [0.0, 4.4, -0.6]
    w, y = _zones(r.reshape(-1, 3)).reshape(gap.shape + (5,)), r[..., 1]
    top = np.array(reach[:5], float)
    want = w @ top - w[..., 3] * (top[3] - reach[5]) * (1 - _ease(y, 6.0, 11.5)) - w[..., 4] * (top[4] - reach[6]) * (1 - _ease(y, 0.0, 8.5))
    k = np.arange(320) + 0.5  # places all over the ball; the outside is measured round each of them
    up, turn = 1 - 2 * k / len(k), k * np.pi * (3 - math.sqrt(5))
    c = np.stack([np.sqrt(1 - up * up) * np.cos(turn), up, np.sqrt(1 - up * up) * np.sin(turn)], 1).astype(np.float32)
    near = np.exp((e.reshape(-1, 3).astype(np.float32) @ c.T - 1) / 0.014)
    g = gap.ravel().clip(0)
    out = 1.2 * ((near * (g ** 8)[:, None]).sum(0) / near.sum(0).clip(1e-6)) ** 0.125
    much = (want.ravel() / ((near @ out) / near.sum(1).clip(1e-6)).clip(0.3)).clip(0.5, 2.2).reshape(gap.shape)
    new = gap + gap.clip(0) * (much - 1) * _ease(gap, 0.0, 0.8)
    new = new - 0.8 * (new - want - 0.25).clip(0)  # and no single lock sticks out
    return x + e * (new - gap)[..., None]


def _dropped(drop, p, n, r, inside, skull, K, rng):
    """Small strands that have come loose at the front and fall over the line of the hair onto the forehead: their locks, and the numbers of the locks they start from."""
    many, least, most, right, left = drop
    way = np.degrees(np.arctan2(r[:, 0], r[:, 2]))
    can = np.where((inside < 1.3) & (r[:, 1] > 6.5))[0]
    spots = right + (left - right) * (np.arange(many) + rng.uniform(0.1, 0.9, many)) / many
    k = can[np.unique(np.abs(way[can][None] - spots[:, None]).argmin(1))]
    M = len(k)
    long = inside[k].clip(0) + least + (most - least) * rng.random(M) ** 1.5
    h = (long / (K - 1))[:, None]
    side, bend, high = rng.normal(0, 0.35, M), rng.normal(0, 0.35, M), rng.uniform(0.15, 0.45, M)
    x = [p[k]]
    d = None
    for i in range(K - 1):
        gap, e = skull.off(x[-1])
        f = np.stack([side + bend * i / K, -np.ones(M), np.full(M, 0.1)], 1)
        f = _unit(f - e * (f * e).sum(1, keepdims=True))
        want = _unit(f + e * ((high - gap) / 0.5).clip(-0.9, 0.9)[:, None])
        d = _unit(0.6 * n[k] + f) if d is None else _unit(d + (want - d) * (1 - np.exp(-h / 0.6)))
        x.append(x[-1] + d * h)
    return np.stack(x, 1), k


def _tied(s, hangs, p, r, wild, skull):
    """Locks drawn over the head to one place and tied there: a tail or a bun behind it. Gives the locks and how firmly each point is held. hangs: the same locks if they were loose: a few stay so at the temples."""
    up, kind = s["tie"]
    L, K = hangs.shape[:2]
    a = math.radians(up)
    out = np.array([0, math.sin(a), -math.cos(a)])
    side, high = np.array([1.0, 0, 0]), np.array([0, math.cos(a), math.sin(a)])
    e0 = p - skull.c
    r0 = np.linalg.norm(e0, axis=1)
    e0 = e0 / r0[:, None]
    wide = np.arccos((e0 @ out).clip(-1, 1))
    rank = np.argsort(np.argsort(wide)) / max(L - 1, 1)  # hair from far away lies on top
    tie = skull.c + out * (skull.far(out[None])[0] + 0.9)
    # over the head
    n = 40
    t = np.linspace(0, 1, n)[None, :, None]
    w = np.maximum(wide, 1e-3)[:, None, None]
    e = _unit((np.sin((1 - t) * w) * e0[:, None] + np.sin(t * w) * out) / np.sin(w).clip(1e-3))
    ground = skull.far(e.reshape(-1, 3)).reshape(L, n)
    away = np.arccos((e @ out).clip(-1, 1)) * 9.0  # cm still to go
    pile = (0.10 + 0.90 * rank[:, None]) * np.minimum(7.0 / (2 * np.pi * np.maximum(away, 1.2)), 1.0) + 0.05
    lift = _ease(wide[:, None] * 9.0 - away, 0.0, 3.0)
    puff = s["high"][1] * np.sin(np.pi * t[..., 0]) ** 1.2 * (0.35 + 0.65 * rank[:, None]) * np.minimum(wide[:, None] * 9 / 12, 1)
    over = skull.c + e * (ground + (r0 - ground[:, 0])[:, None] * (1 - lift) + (pile + puff) * lift)[..., None]
    # through the tie: every lock at its own side of it
    round_ = np.arctan2(e0 @ high, e0 @ side) + 0.25 * wild[:, 1]
    deep = np.sqrt(0.08 + 0.92 * (0.75 * rank + 0.25 * wild[:, 3]))
    if kind == "tail":
        m = 60
        long = np.array(s["long"])[2] * (1 + s["uneven"] * wild[:, 0]).clip(0.7, 1.3)
        q = np.linspace(0, 1, m)[None] * long[:, None]
        d = _unit((out + [0, 0.25, 0]) * np.exp(-q / 5.0)[..., None] + (np.array([0, -1.0, 0.0]) + np.stack([0 * q, 0 * q, 0.28 * np.cos(q / long[:, None] * 5.0 + 2.2)], -1)) * (1 - np.exp(-q / 5.0))[..., None])
        axis = np.concatenate([np.zeros((L, 1, 3)), np.cumsum((d[:, 1:] + d[:, :-1]) / 2 * np.diff(q, axis=1)[..., None], 1)], 1)
        body = np.interp(q / long[:, None], [0, 0.05, 0.3, 0.7, 1.0], [1.2, 1.3, 2.9, 2.4, 0.8])
        U = _unit(np.cross(d, side))
        rest = tie + axis + (body * deep[:, None])[..., None] * (0.50 * np.cos(round_)[:, None, None] * side - np.sin(round_)[:, None, None] * U)
        hold = lambda cm, scalp: 5.0 * (1 - _ease(cm - scalp, 0.3, 2.0))
    else:  # one thick rope wound round itself and tucked in
        m = 90
        q = np.linspace(0, 1, m)[None] * np.ones((L, 1))
        turn = 2 * np.pi * (1.45 * q) + 0.4
        far = np.interp(q, [0, 0.10, 0.25, 0.8, 1.0], [0.0, 0.9, 1.75, 1.9, 1.1])
        rise = np.interp(q, [0, 0.10, 0.3, 0.85, 1.0], [0.0, 0.7, 0.9, 1.9, 1.3])
        rope = np.interp(q, [0, 0.12, 0.3, 0.85, 1.0], [0.85, 1.0, 1.25, 1.05, 0.55]) * deep[:, None]
        about = np.cos(turn)[..., None] * side + np.sin(turn)[..., None] * high
        roll = round_[:, None] + 2 * np.pi * 1.1 * q
        rest = tie + out * rise[..., None] + about * far[..., None] + rope[..., None] * (np.cos(roll)[..., None] * about + np.sin(roll)[..., None] * out)
        hold = lambda cm, scalp: np.full_like(cm, 5.0)
    line = np.concatenate([over[:, :-2], rest[:, 1:]], 1)
    for _ in range(3):
        line[:, 1:-1] = 0.25 * line[:, :-2] + 0.5 * line[:, 1:-1] + 0.25 * line[:, 2:]
    cm = np.concatenate([np.zeros((L, 1)), np.cumsum(np.linalg.norm(np.diff(line, axis=1), axis=2), 1)], 1)
    scalp = cm[:, over.shape[1] - 3]
    x, held = np.empty((L, K, 3)), np.empty((L, K))
    for i in range(L):
        g = np.linspace(0, cm[i, -1], K)
        for k in range(3):
            x[i, :, k] = np.interp(g, cm[i], line[i, :, k])
        held[i] = hold(g, scalp[i])
    # a few locks at the temples were left out
    for sign in (-1, 1):
        d = np.linalg.norm(r - np.array([sign * 7.0, 6.6, 3.6]), axis=1)
        for i in np.argsort(d)[: s.get("left out", 2)]:
            x[i], held[i] = hangs[i], 0.0
    return x, held


def _clearing(paths):
    """How far the middle of a lock stays off the skin at each point after the second: it takes a while to get there."""
    return 0.16 * (1 - np.exp(-np.cumsum(np.linalg.norm(np.diff(paths, axis=1), axis=2), 1)[:, 1:] / 1.5))


def _settled(rest, many, skull, firm, room, steps=26, down=(0.0, -1.0, 0.0), hold=0.0):
    """The locks after they have come to rest: their own weight, the head under them, and the others beside them. many: hairs in each lock."""
    R = _Rods(rest, firm, hold)
    x = rest.copy()
    room_ = _clearing(rest)
    x[:, 2:] = skull.out(x[:, 2:], 0.95 * room_)
    weight = R.weight[..., None] * np.array(down)
    mass = R.h.mean(1)[:, None] * many[:, None] * np.ones(rest.shape[1])
    solid = lambda q: (lambda gap, e: (room_ - gap, e))(*skull.off(q))
    pack = None
    for i in range(steps):
        fresh = _Pile(x, mass, skull).push(room).reshape(x.shape)
        pack = fresh if pack is None else 0.6 * pack + 0.4 * fresh
        push = pack * (R.weight * 6.0)[..., None]
        x = R.step(x, x, 0.25, weight + push, solid=solid, against=np.sqrt((push ** 2).sum(-1)) * 2)
    x[:, 2:] = skull.out(x[:, 2:], 0.65 * room_)
    return x


# ---- every hair follows its lock ----

class _Mane:
    """All the hair of one head: the locks at rest, and for every hair its lock and its place in it. on(paths) gives the hairs for any shape the locks take."""

    def __init__(self, paths, normals, lock, u, off, thick, skull, s=None, strand=None):
        self.paths, self.normals, self.lock, self.thick, self.skull, self.s = paths, normals, lock, thick, skull, s
        self.own = None if strand is None else np.random.default_rng(5).random((paths.shape[0], strand.max() + 1, 4))[lock, strand].astype(np.float32)  # every small strand has its own tint and flutters in its own time
        self.base = np.array([[0.01, 0, 0, 0], [0, 0, -0.01, 0], [0, 0.01, 0, 0], [0, 0, 0, 1.0]])  # where the head stands in the scene; _strands puts the real place here
        self.u, self.off = u.astype(np.float32), off.astype(np.float32)
        K = paths.shape[1]
        j = np.minimum(self.u.astype(np.int32), K - 2)
        self.f = (self.u - j)[..., None].astype(np.float32)
        self.at = j + lock[:, None].astype(np.int32) * K
        self.swing = (self.u / (K - 1)) ** 1.7, (self.u / (K - 1)) ** 0.51  # how far the points swing in the flutter, and how much later than the root

    def on(self, paths, only=slice(None), room=0.03, flutter=None):
        """The hairs for this shape of the locks. flutter: how far the ends of the small strands swing (cm, one number for each lock), and the time (seconds)."""
        T, S, U = _lock_ways(paths, self.normals)
        m = np.empty_like(paths)
        m[:, 1:-1], m[:, 0], m[:, -1] = (paths[:, 2:] - paths[:, :-2]) / 2, paths[:, 1] - paths[:, 0], paths[:, -1] - paths[:, -2]
        P, M, T, S, U = (w.reshape(-1, 3).astype(np.float32) for w in (paths, m, T, S, U))
        who = np.arange(len(self.lock))[only]
        return np.concatenate([self._some(w, P, M, T, S, U, room, flutter) for w in np.array_split(who, len(who) // 1500 + 1)])  # a few at a time is much faster

    def _some(self, who, P, M, T, S, U, room, flutter):
        at, off, f = self.at[who], self.off[who], self.f[who].reshape(-1, 1)
        i = at.ravel()
        f2, f3 = f * f, f * f * f
        j = i + 1
        q = P.take(i, 0) * (2 * f3 - 3 * f2 + 1) + P.take(j, 0) * (3 * f2 - 2 * f3) + M.take(i, 0) * (f3 - 2 * f2 + f) + M.take(j, 0) * (f3 - f2)  # a soft curve through the points of the lock
        if flutter is not None and self.own is not None:
            a, far = self.own[who][:, :, None], np.asarray(flutter[0], np.float32)[self.lock[who]][:, None]
            along = self.swing[0][who] * far
            swing = 2 * np.pi * ((1.6 + 2.6 * a[:, 0]) * flutter[1] + a[:, 1]) - 2.5 * self.swing[1][who] * far ** 0.3
            off[..., 1] += along * np.sin(swing)
            off[..., 2] += along * (0.35 + 0.65 * np.sin(swing * 0.73 + 6 * a[:, 2]))
        o = off.reshape(-1, 3)
        for a, W in enumerate((T, S, U)):
            q += (W.take(i, 0) * (1 - f) + W.take(j, 0) * f) * o[:, a:a + 1]
        q = q.reshape(off.shape)
        if room is not None:
            q[:, 1:] = self.skull.out(q[:, 1:], room)
        return q


def _places_in(o, lock, L, u, long, rng, s, K, lone, roll=None):
    """Where in its lock every hair runs. o: how far its root is from the lock's own, in the lock's own directions. Two steps: small strands in the lock, hairs in the strand."""
    n, k = u.shape
    order = np.argsort(lock, kind="stable")
    count = np.bincount(lock, minlength=L)
    first = np.cumsum(count) - count
    M = 9
    pick = order[(first[:, None] + (rng.random((L, M)) * count[:, None]).astype(int)).clip(0, n - 1)]
    mid = o[pick]  # the middles of the strands: locks x M x 3
    d = ((o[:, None] - mid[lock]) ** 2).sum(-1)
    strand = d.argmin(1)
    near = np.sqrt(d[np.arange(n), strand])
    mid = mid[lock, strand]
    along = u / (K - 1)  # part of the lock's length
    cm = along * long[lock][:, None]
    own = 1 - 0.8 * rng.random(n) ** s["alone"]  # some hairs keep to themselves
    close1 = (1 - s["gather"][lock][:, None] * _ease(cm, 0.2, 3.5)) * (1 - s["point"][lock][:, None] * _ease(along, 0.45, 1.0))
    close2 = 1 - (1 - s["fine"] * (1 - 0.60 * _ease(along, 0.3, 1.0))) * _ease(cm, 0.2, 2.8) * own[:, None]
    # every strand wanders a little on its own, and so does every hair
    out = np.empty((n, k, 3))
    grow = _ease(cm, 0.3, 4.0)
    a1, a2 = rng.normal(0, 1, (L, M, 2, 4)), rng.normal(0, 1, (n, 2, 3))
    st = a1[lock, strand]
    for ax, flat in ((1, 1.0), (2, 0.62)):
        w = st[:, ax - 1]
        wander = 0.20 * s["frizz"] * w[:, :1] * np.sin(cm * (1.1 + 0.25 * w[:, 1:2]) + 3 * w[:, 2:3]) + 0.30 * w[:, 3:4] * along ** 1.6
        h = a2[:, ax - 1]
        fuzz = 0.045 * h[:, :1] * np.sin(cm * (1.7 + 0.4 * h[:, 1:2]) + 3 * h[:, 2:3])
        out[..., ax] = mid[:, None, ax] * (1 - (1 - close1 * flat) * _ease(cm, 0.0, 2.5)) + (o[:, None, ax] - mid[:, None, ax]) * close2 * (1 - (1 - flat) * _ease(cm, 0.0, 2.5)) + (wander + fuzz) * grow
    out[..., 0] = o[:, None, 0]
    if "curl" in s:  # waves too tight for a lock to bend that way: its strands run in them side by side
        much, span, start = s["curl"]
        w = a1[lock, strand, 0]
        turn = 2 * np.pi * cm / (span * (1 + 0.10 * w[:, 1:2])) + roll[lock][:, None] + 0.35 * w[:, 2:3]
        far = much * (1 + 0.25 * w[:, 3:4]) * _ease(cm, start, start + 14.0)
        out[..., 1] += far * np.sin(turn)
        out[..., 2] += 0.55 * far * np.cos(turn)
    # a few hairs go their own way, most of them up and out of the lock
    i = np.where(lone)[0]
    if len(i):
        z = rng.normal(0, 1, (len(i), 4))
        t = np.minimum(cm[i], 9.0)
        z = z * (0.6 if s["hang"] else 1.0)
        out[i, :, 1] += 0.16 * z[:, :1] * t * _ease(t, 0, 3) + 0.25 * np.sin(t * (0.9 + 0.2 * z[:, 2:3]) + 3 * z[:, 3:4]) * _ease(t, 0.5, 4)
        out[i, :, 2] += (0.03 + 0.09 * np.abs(z[:, 1:2])) * t * _ease(t, 0, 3)
    return out, near, strand


def _stretch_of(hairs, middle, edge, up, wild, wide=None):
    """How much of every hair is left (0..1) after the scissors went round the head along the edge, and which grow below it. wide: nothing goes further to the side than this."""
    a, h = np.array(sorted(edge), float).T
    q = hairs - middle
    way = np.degrees(np.arctan2(q[..., 0], q[..., 2]))
    gap = hairs[..., 1] - up - np.interp(way, a, h) - wild[:, None]
    under = gap[:, 0] < 0
    if wide is not None:
        round_ = 0.02 * (hairs[..., 1] - up - 6.0) ** 2  # a little less above and below, so that no straight wall shows
        gap = np.minimum(gap, np.maximum(wide - round_ - 0.6 * wild[:, None] - np.abs(q[..., 0]), -1.0) + 9 * (np.arange(hairs.shape[1]) < 3))
    below = gap < 0
    k = below.argmax(1)
    i, n = np.arange(len(hairs)), hairs.shape[1] - 1
    before, after = gap[i, (k - 1).clip(0)], gap[i, k]
    cut = (k - 1 + np.clip(before / np.where(before - after < 1e-6, 1, before - after), 0, 1)) / n
    return np.where(below.any(1), cut, 1.0), under


def _haircut(head, cut="messy", seed=1, count=46000, line=0.0, mane=False, on=None):
    """Every hair on the head, in centimetres: hairs x steps x 3, how thick each is, and which lock it belongs to.
    "comma to the left" is the mirror image of "comma". mane=True gives what can move in the wind instead (see _hair_moves).
    on: points of the clothes on the shoulders, in the head's own measure, for long hair to lie on."""
    rng = np.random.default_rng(seed)
    flip = -1.0 if " to the left" in cut else 1.0
    cut = cut.replace(" to the right", "").replace(" to the left", "")
    s = dict(_ANY_CUT, **_CUTS[_cut_named(cut)], flip=flip)
    if flip < 0:
        for k in ("way", "fall", "other", "other_fall"):
            if k in s:
                s[k] = np.array(s[k], float) * np.array([-1, 1, 1])
        if "edge" in s:
            s["edge"] = [(-a, h) for a, h in s["edge"]]
        if s["drop"]:
            s["drop"] = s["drop"][:3] + (-s["drop"][4], -s["drop"][3])
    x_ = head.rest[: len(head.hairline)]
    begin = _line_shaped(head, head.hairline - line + _moved_ahead(head, s["ahead"][0], s["ahead"][1:3][:: int(flip)], *s["ahead"][3:]) + 0.20 * np.sin(x_[:, 0] * 2.1 + seed) + 0.12 * np.sin(x_[:, 0] * 5.3 + x_[:, 2] * 3 + seed), s["burns"], s["nape"], seed, s["bare"])
    grows = _ease(begin, -0.30, 0.6)
    skull = _Skull(head, s["hang"] > 0, on)
    use = np.where(begin > -1.5)[0]
    # the locks: the same ones for few hairs and for many
    K = 26 if s["hang"] else 20
    size, bell, even = s.get("size", (1.1, 1.1, 1.0, 0.9, 0.9)), None, None
    if s["layout"] is None:
        lp, ln, lr = _hair_spots(head, grows, 9000, rng)
        wide = _zones(lr) @ np.array(size, float)
        main = _spread_out(lp, s["locks"], rng, wide)
        lp, ln, lr, wide = lp[main], ln[main], lr[main], wide[main]
        L = len(main)
        wild = np.column_stack([rng.normal(0, 1, (L, 3)).clip(-2, 2), rng.random(L), rng.normal(0, 1, (L, 2)).clip(-2, 2), rng.random(L) * 2 * np.pi, rng.normal(0, 1, (L, 2))])
    else:
        lp, ln, lr, wide, bell, even = _steady_locks(head, grows, s["locks"], size, np.random.default_rng([seed, s["layout"]]))
        L = len(lp)
        wild = np.column_stack([bell[:, :3], even[:, 0], bell[:, 3:5], even[:, 0], bell[:, 5:7]])
    a, b, c = (lp @ np.array(v) for v in ((0.9, 0.2, 0.5), (-0.3, 0.8, 0.4), (0.4, -0.5, 0.8)))
    wild[:, 6] = 1.6 * np.sin(a * 0.55 + seed) + 1.6 * np.sin(b * 0.62 + 2 * seed) + 1.2 * np.sin(c * 0.5) + (rng.normal(0, 0.8, L) if bell is None else 0.8 * bell[:, 7])  # a wave runs on from lock to lock, not quite in step
    past = np.zeros((L, 1))
    if s["part"] is not None:
        past = _ease((flip * lr[:, 0] - _parting(s, lr)) * np.sign(np.ravel(s["part"])[0]) + s["blend"] * wild[:, 8], -1.0, 1.0)[:, None]
    tuft = None
    if "tufts" in s:
        mix = lambda a, b: (_zones(lr) @ np.stack([np.broadcast_to(np.array(v, float), 5) for v in (a, b)], 1) * np.column_stack([1 - past, past])).sum(1)
        tufts = [mix(a, b) for a, b in zip(s["tufts"], s.get("other_tufts", s["tufts"]))]
        tuft = _in_tufts(tufts, lp if even is None else lr, wild, rng, None if even is None else even[:, 1])
    for k in ("gather", "point"):  # one number for each lock
        s[k] = _zones(lr) @ np.broadcast_to(np.array(s[k], float), 5)
    rest = _dried(s, lp, ln, lr, begin[use][_closest(lp, head.v[use])], past, wild, skull, K, 0.0 if tuft is None else np.where(tuft >= 0, tufts[4], 0.0))
    if tuft is not None:
        rest = _drawn_together(rest, tuft, tufts[3])
    if "roof" in s:
        gap, e = skull.off(rest)
        at = rest - skull.c + [0.0, 4.4, -0.6]
        w = _zones(at.reshape(-1, 3)).reshape(L, K, 5)
        roof = (w @ np.array(s["roof"], float)) * (1 - s["tight"] * (1 - _ease(at[..., 1], -3.0, 8.0)) * (w[..., 3] + w[..., 4]))
        rest = rest - e * (0.8 * np.maximum(gap - roof, 0))[..., None]
    if s["sink"]:
        rest = _sunk(rest, np.linalg.norm(np.diff(rest, axis=1), axis=2).mean(1)[:, None] * np.full((L, K), 95000 / L), skull, s["sink"])
    tied = None
    if "tie" in s:
        rest, tied = _tied(s, rest, lp, lr, wild, skull)
    paths = _settled(rest, np.full(L, 95000 / L), skull, s["firm"], s["room"], hold=0.0 if tied is None else tied)
    if s["reach"]:
        paths = _lock_filled(paths, skull, s["reach"])
    fell = None
    if s["drop"]:
        more, fell = _dropped(s["drop"], lp, ln, lr, begin[use][_closest(lp, head.v[use])], skull, K, np.random.default_rng([seed, 9, s["layout"] or 0]))
        paths, ln = np.concatenate([paths, more]), np.concatenate([ln, ln[fell]])
        wild = np.concatenate([wild, wild[fell]])
        s["gather"], s["point"] = np.r_[s["gather"], np.full(len(fell), 0.45)], np.r_[s["point"], np.full(len(fell), 0.7)]
    long = np.linalg.norm(np.diff(paths, axis=1), axis=2).sum(1)
    # the hairs in their locks
    p, n, r = _hair_spots(head, grows, count, rng)
    inside = begin[use][_closest(p, head.v[use])]  # how far inside the hairline
    lock = _closest(p, lp, wide, rng, s["mix"])
    if fell is not None:  # the hairs closest to where a loose strand begins go with it
        far = np.linalg.norm(p[:, None] - lp[fell][None], axis=2)
        lock = np.where(far.min(1) < 0.42, L + far.argmin(1), lock)
        lp, L = np.concatenate([lp, lp[fell]]), L + len(fell)
    T, S, U = _lock_ways(paths[:, :3], ln)
    d = p - lp[lock]
    o = np.stack([(d * W[lock, 0]).sum(1) for W in (T, S, U)], 1)
    steps = 18 if not s["hang"] else 46 if "curl" in s else 34
    t = np.linspace(0, 1, steps)[None]
    ends = 1 - s["thin"] * rng.random(len(p)) ** 2
    ends = np.where((inside < 0.7) & (rng.random(len(p)) < 0.55), ends * rng.uniform(0.12, 0.7, len(p)), ends)  # small hairs where it begins
    if fell is not None:
        ends = np.where(lock >= L - len(fell), 1 - 0.5 * np.random.default_rng(seed + 9).random(len(p)) ** 2, ends)
    lone = rng.random(len(p)) < s["stray"]
    ends = np.where(lone, ends * rng.uniform(0.35, 1.0, len(p)), ends)
    u = t * ends[:, None] * (K - 1)
    off, near, strand = _places_in(o, lock, L, u, long, np.random.default_rng(seed + 5), s, K, lone, wild[:, 6])
    thick = rng.uniform(0.0075, 0.0105, len(p)) * (0.62 + 0.38 * _ease(inside, 0.0, 1.0)) * 95000 / len(p)
    if "edge" in s:
        up = (head.eyes[0][0][1] + head.eyes[1][0][1]) / 2 - 3.6
        hairs = _Mane(paths, ln, lock, u, off, thick, skull).on(paths, room=None)
        jag = (rng.normal(0, 0.45, L)[lock] + 0.9 * near / 0.6 * rng.random(len(p))) * min(max(s["uneven"] / 0.08, 0.4), 1.0) + rng.normal(0, s["soft"], len(p))  # a neat cut has a neat edge
        left, under = _stretch_of(hairs, skull.c, s["edge"], up, jag, s.get("wide"))
        ends_ = np.where(under, (s["short"] * rng.uniform(0.7, 1.4, len(p)) / np.maximum(long[lock], 0.1)).clip(0, 1), ends * left).clip(0.03, 1)
        u = t * ends_[:, None] * (K - 1)
        off, near, strand = _places_in(o, lock, L, u, long, np.random.default_rng(seed + 5), s, K, lone, wild[:, 6])
    m = _Mane(paths, ln, lock, u, off, thick, skull, s, strand)
    m.tied, m.fell = tied, 0 if fell is None else len(fell)
    if mane:
        return m
    _GROWN[:] = [m]
    return m.on(paths), thick, lock


# ---- hair that moves ----

class _Wind:
    """Air that moves. way: where it blows to, fast: centimetres a second, gusty: 0 (steady) to 1. The same place at the same time always has the same air.
    It is made of waves that run with the wind: long slow ones are the gusts, short quick ones make single locks flutter."""

    def __init__(self, way, fast, gusty=0.5, seed=1):
        rng = np.random.default_rng(seed + 77)
        self.way, self.fast, self.gusty = _unit(np.array(way, float)), float(fast), float(gusty)
        across = _unit(np.cross(self.way, [0.0, 0.0, 1.0]) + 1e-6)
        axes = np.stack([self.way, across, np.cross(self.way, across)])
        self.beat = np.array([0.23, 0.41, 0.67, 0.95, 1.3, 1.75, 2.3, 2.9]) * rng.uniform(0.9, 1.1, 8)  # how often a second
        long = np.array([330, 210, 130, 95, 70, 52, 40, 32.0])  # how long the waves are, cm
        self.k = _unit(np.column_stack([np.ones(8), rng.normal(0, 0.55, (8, 2))]) @ axes) / long[:, None]
        size = np.array([0.34, 0.30, 0.24, 0.20, 0.17, 0.15, 0.13, 0.11])
        self.much = np.column_stack([size, size * rng.uniform(-0.7, 0.7, 8), size * rng.uniform(-0.7, 0.7, 8)]) @ axes
        self.late = rng.random(8)

    def at(self, p, t):
        """The air at places p (centimetres in the scene) at the time t (seconds)."""
        w = np.sin(2 * np.pi * (self.beat * t + self.late - p @ self.k.T))
        return self.fast * (self.way + self.gusty * (w @ self.much))


def _turn_of(m):
    """From a 4 x 4: the turn alone, how large one centimetre becomes, and the place, in centimetres."""
    m = np.asarray(m, float)
    size = np.cbrt(np.linalg.det(m[:3, :3]))
    u, _, v = np.linalg.svd(m[:3, :3] / size)
    return u @ v, size, m[:3, 3] / size


def _smooth_way(moved, f):
    """The 4 x 4 between two frames, on a soft curve. Before the first frame it came along just as fast."""
    n = len(moved)
    if f < 0:
        return moved[0] + f * (moved[min(1, n - 1)] - moved[0])
    i = min(max(int(np.floor(f)), 0), n - 1)
    t, at = f - i, lambda j: moved[min(max(j, 0), n - 1)]
    if t < 1e-9:
        return at(i)
    a, b, c, d = at(i - 1), at(i), at(i + 1), at(i + 2)
    return b + 0.5 * t * (c - a + t * (2 * a - 5 * b + 4 * c - d + t * (3 * (b - c) + d - a)))


def _open_air(mane):
    """How much of the wind reaches each point of the locks: deep in the hair and close to the skin the air is still."""
    if getattr(mane, "open", None) is None:
        P = mane.paths
        h = np.linalg.norm(np.diff(P, axis=1), axis=2)
        pile = _Pile(P, h.mean(1)[:, None] * (95000 / len(P)) * np.ones(P.shape[1]), mane.skull)
        above = sum(pile.at(P + mane.skull.off(P)[1] * d) for d in (1.0, 2.1, 3.2)) * 1.1
        mane.open = (0.08 + 0.92 * np.exp(-above / np.ravel(mane.s["room"])[0] / 0.8)) * _ease(np.cumsum(np.pad(h, ((0, 0), (1, 0))), 1), 0.0, 3.0)
    return mane.open


def _fluttering(mane, wind, t):
    """How far the ends of the small strands swing in this wind, and when."""
    if wind is None:
        return None
    fast = wind[1] / 6.0
    return 0.55 * fast / (0.6 + fast) * (0.5 + 0.5 * (wind[2] if len(wind) > 2 else 0.5)) * _open_air(mane)[:, -4:].mean(1) * 1.4, t


def _hair_in_wind(mane, wind=None, moved=None, frames=1, fps=24, seed=1, base=None, steps=3, rest=2.0, body=None):
    """The locks of grown hair for every frame: frames x locks x points x 3, on the head. In the first frame they are already at rest in the wind.
    wind: (where it blows to in the scene, how fast in metres a second, how gusty 0..1); 2 is a breeze, 5 a fresh wind, 10 is hard. None: still air.
    moved: for every frame the 4 x 4 that moves the head from where it stood when the hair was grown. base: the 4 x 4 that put it there.
    body: the same for the shoulders, which long hair lies on. None: they turn with the head."""
    whole = mane.paths
    moved = None if moved is None else [np.asarray(m, float) for m in moved]
    if (wind is None or wind[1] == 0) and (moved is None or all(np.allclose(m, moved[0], atol=1e-7) for m in moved)):
        return np.broadcast_to(whole, (frames,) + whole.shape)  # nothing pushes: nothing changes
    base = mane.base if base is None else np.asarray(base, float)
    skull, s = mane.skull, mane.s
    under = None if body is None or skull.low is None else [np.linalg.inv(np.asarray(b, float) @ base) @ (np.eye(4) if moved is None else moved[min(i, len(moved) - 1)]) @ base for i, b in enumerate(body)]
    moved = [base] if moved is None else [m @ base for m in moved]
    free = np.where((np.linalg.norm(np.diff(whole, axis=1), axis=2).sum(1) > 2.5) | (np.arange(len(whole)) >= len(whole) - mane.fell))[0]  # what is shorter than that stands still
    if not len(free):
        return np.broadcast_to(whole, (frames,) + whole.shape)
    P = whole[free]
    tied = 0.0 if mane.tied is None else mane.tied[free]
    rods = _Rods(P, s["firm"] * s["supple"], s["sticks"] + s["keeps"] + tied)
    share = np.broadcast_to(s["sticks"] / (s["sticks"] + s["keeps"] + tied), P.shape[:2])[..., None]
    weight, h = rods.weight, rods.h
    mass = np.linalg.norm(np.diff(whole, axis=1), axis=2).mean(1)[:, None] * (95000 / len(whole)) * np.ones(P.shape[1])
    full = whole.copy()

    def packed(x):
        full[free] = x
        return _Pile(full, mass, skull).push(s["room"]).reshape(full.shape)[free]

    calm = packed(P)
    open_ = _open_air(mane)[free]
    open_[free >= len(whole) - mane.fell] *= 12  # a few hairs alone on the forehead: air carries them far more easily than a whole lock
    middle = whole[:, P.shape[1] // 2]
    near = np.argsort(((middle[free][:, None] - middle[None]) ** 2).sum(-1), 1)[:, 1:8]  # the locks beside each lock: they stick to one another a little
    R0, size, _ = _turn_of(moved[0])
    down0 = np.array([0, 0, -1.0]) @ R0
    air = _Wind(wind[0], wind[1] / size, wind[2] if len(wind) > 2 else 0.5, seed) if wind is not None else None
    clear = 0.9 * _clearing(P)
    solid = lambda q: (lambda g, e: (clear - g, e))(*skull.off(q))
    dt = 1.0 / (fps * steps)
    early = np.concatenate([np.arange(-rest, -0.3, 1 / 30.0), np.arange(-round(0.3 / dt), 1) * dt])  # wind and head have been moving for a while when the clip begins
    R, _, c = _turn_of(_smooth_way(moved, early[0] * fps))
    x, last, v, d, answer = P, P @ R.T + c, np.zeros_like(P), np.zeros_like(whole), []

    def one(x, last, v, t, dt, R_, c_):
        f = t * fps
        R, _, c = _turn_of(_smooth_way(moved, f))
        if under is not None:
            m = _smooth_way(under, max(f, 0.0))
            skull.turned = _turn_of(m)[0], m[:3, 3]
        g = 981.0
        go = (x @ (R - R_).T + c - c_) / dt  # what the head alone would do: hair rubs on hair, and calms down towards that
        v = go + (v - go) * math.exp(-s["calm"] * dt)
        was, old = (last + v * dt - c) @ R, (last - c) @ R
        fall = weight[..., None] * (np.array([0, 0, -1.0]) @ R - down0)
        pack = packed(x) - calm
        push = fall + pack * (weight * 6.0)[..., None]
        stiff = np.sqrt((pack ** 2).sum(-1)) * weight * 12.0
        gap, e = skull.off(x)
        if air is None:
            blow = np.zeros_like(x)
        else:
            blow = air.at(x @ R.T + c, t) @ R
            into, close = (blow * e).sum(-1), np.exp(-np.maximum(gap, 0) / 3.0)
            blow = blow - e * (into * close * np.where(into < 0, 0.85, 0.35))[..., None]  # it goes round the head, a little faster than in the open
            lee = e @ (air.way @ R)
            blow = blow * (1 + 0.35 * close * (1 - lee * lee) - 0.55 * _ease(lee, 0.35, 0.95) * np.exp(-np.maximum(gap, 0) / 7.0))[..., None]
        go = blow - (x - old) / dt
        way = np.empty_like(x)
        way[:, 1:-1], way[:, 0], way[:, -1] = x[:, 2:] - x[:, :-2], x[:, 1] - x[:, 0], x[:, -1] - x[:, -2]
        way = _unit(way)
        go = go - way * (0.8 * (go * way).sum(-1))[..., None]  # along a lock the air slips past
        speed = np.sqrt((go * go).sum(-1))
        grip = weight * open_ * speed / s["heavy"] ** 2 / (1 + speed / 600.0)
        d[free] = was - P
        goal = P + d[near].mean(1) * share
        x = rods.step(x, was, 1 / (g * dt * dt), push + grip[..., None] * go, goal=goal, solid=solid, most=2.5, against=stiff + grip / dt)
        new = x @ R.T + c
        return x, new, (new - last) / dt, R, c

    for t0, t1 in zip(early[:-1], early[1:]):
        x, last, v, R, c = one(x, last, v, t1, t1 - t0, R, c)
    for i in range((frames - 1) * steps + 1):
        if i:
            x, last, v, R, c = one(x, last, v, i * dt, dt, R, c)
        if i % steps == 0:
            seg = np.diff(x, axis=1)
            seg = seg * (h / np.maximum(np.linalg.norm(seg, axis=2), 1e-6))[..., None]
            y = P[:, :1] + np.cumsum(seg, 1)
            y[:, 1:] = skull.out(y[:, 1:], 0.05)
            full[free] = np.concatenate([P[:, :1], y], 1)
            answer.append(full.copy())
            full[free] = x
    skull.turned = None
    return np.stack(answer)


# ---- hair on its object, and in a clip ----

_GROWN, _MANES, _PLAYS = [], {}, {}  # the hair grown last; hair object -> what can move; hair object -> what moves it while a clip plays


def _hair_hung(o, points):
    """Remembers which grown hair a hair object is, and where the head stands: so it can move later."""
    m = _GROWN.pop() if _GROWN else None
    if m is None or len(points) != len(m.lock):
        return
    i = np.linspace(0, len(points) - 1, 60).astype(int)
    a, b = m.on(m.paths, only=i).reshape(-1, 3).astype(float), np.asarray(points[i], float).reshape(-1, 3)
    m.base = np.eye(4)
    m.base[:3] = np.linalg.lstsq(np.column_stack([a, np.ones(len(a))]), b, rcond=None)[0].T
    for gone in [k for k in _MANES if k not in bpy.data.objects]:
        del _MANES[gone]
    _MANES[o.name] = m
    if m.own is not None:
        o.data.attributes.new("tint", "FLOAT", "CURVE").data.foreach_set("value", (2 * m.own[:, 3] - 1).astype(np.float32))


def _hair_moves(o, wind=None, moved=None, seed=1, body=None):
    """Lets someone's hair move while a clip is rendered, from the scene's first frame to its last: call it when the clip has its length. o: the hair object that _strands made.
    wind: (where it blows to in the scene, metres a second, how gusty 0..1), as ((1, 0.3, 0), 5, 0.6). None: still air.
    moved: for every frame the 4 x 4 that moves the head from where it was built. None: the hair object goes with the head by itself, as when all parts hang on one empty.
    body: the same for the shoulders. None: they turn with the head."""
    mane, scene, c = _MANES[o.name], bpy.context.scene, o.data
    first, last, now = scene.frame_start, scene.frame_end, scene.frame_current
    fps = scene.render.fps / scene.render.fps_base
    own = []
    for f in range(first, last + 1):
        scene.frame_set(f)
        own.append(np.array(o.matrix_world))
    scene.frame_set(now)
    moved = own if moved is None else [np.asarray(m, float) for m in moved]
    paths = _hair_in_wind(mane, wind, moved, last - first + 1, fps, seed, body=body)
    kept = {}

    def hairs(i):
        i = min(max(i, 0), len(paths) - 1)
        if i not in kept:
            for old in sorted(kept)[:-3]:
                del kept[old]
            m = np.linalg.inv(own[min(i, len(own) - 1)]) @ moved[min(i, len(moved) - 1)] @ mane.base
            kept[i] = (mane.on(paths[i], flutter=_fluttering(mane, wind, i / fps)) @ m[:3, :3].T + m[:3, 3]).astype(np.float32)
        return kept[i]

    def play(scene, *_):
        t = min(max(scene.frame_current + scene.frame_subframe - first, 0), len(paths) - 1)
        i = int(t)
        q, before, after = hairs(i), hairs(i - 1), hairs(i + 1)
        speed = (after - before) * (fps / 2)  # metres a second: the renderer blurs the hairs by it
        if t > i:
            q = q + (after - q) * (t - i)
        c.attributes["position"].data.foreach_set("vector", q.ravel())
        v = c.attributes.get("velocity") or c.attributes.new("velocity", "FLOAT_VECTOR", "POINT")
        v.data.foreach_set("vector", speed.ravel())
        c.update_tag()

    calls = bpy.app.handlers.frame_change_pre
    if not _PLAYS:  # Blender 4.2 crashes when it closes if these calls are still there
        atexit.register(lambda: [calls.remove(q) for q in _PLAYS.values() if q in calls])
    if _PLAYS.get(o.name) in calls:
        calls.remove(_PLAYS[o.name])
    _PLAYS[o.name] = play
    if bpy.app.version[:2] != (4, 5):  # there a handler that runs while a picture is made stops everything: call _hair_now before each picture
        calls.append(play)
    play(scene)
    return paths


def _hair_now():
    """Puts all moving hair where it is in the present frame."""
    for play in _PLAYS.values():
        play(bpy.context.scene)
