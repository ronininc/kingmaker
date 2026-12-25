# People, written as code: a head from real scanned face shapes, skin with pores, wet eyes, every hair its own strand.
# Everybody made here is invented: the scans were mixed into numbers long ago, and a number is all a person is made from.
# Runs after places.py, in the same space. The shapes are in assets/people (where they come from is written there).
import os
import numpy as np

_PEOPLE = globals().get("_PEOPLE_FOLDER") or "people"
_stock = _remember.setdefault("people", {}) if "_remember" in globals() else {}


def _shapes(name):
    """One of the packed files, opened once."""
    if name not in _stock:
        with np.load(os.path.join(_PEOPLE, name + ".npz"), allow_pickle=False) as z:
            _stock[name] = {k: z[k] for k in z.files}
        for k, a in list(_stock[name].items()):
            if a.dtype == np.uint8 and a.ndim > 2 and a.shape[0] == 2:  # small whole steps, low and high halves apart
                _stock[name][k] = np.moveaxis((a[0].astype(np.uint16) | (a[1].astype(np.uint16) << 8)).astype(np.int16), 0, -1).astype(np.float32) * (0.0005 if name == "body" else 0.001)
    return _stock[name]


def _ease(x, a, b):
    """0 before a, 1 after b, soft between."""
    t = np.clip((np.asarray(x, float) - a) / (b - a), 0, 1)
    return t * t * (3 - 2 * t)


def _unit(v):
    return v / np.maximum(np.linalg.norm(v, axis=-1, keepdims=True), 1e-9)


def _stand(p):
    """The files are in centimetres with y up and the face looking to z. Here: metres, z up, looking to -y."""
    p = np.asarray(p, float)
    return np.stack([p[..., 0], -p[..., 2], p[..., 1]], -1) * 0.01


# ---- who it is ----

_LOOKS = {"east asian": (1.5, 0, 0), "european": (0, 1.6, 0), "african": (0, 0, 1.6), "south asian": (0.2, 0.9, 0.5), "latin": (0.55, 0.7, 0.15), "middle eastern": (0, 1.35, 0.1), "mixed": (0.4, 0.4, 0.4)}
_LIKE = {"asian": "east asian", "chinese": "east asian", "japanese": "east asian", "korean": "east asian", "white": "european", "caucasian": "european", "black": "african", "indian": "south asian", "latino": "latin", "latina": "latin", "hispanic": "latin", "arab": "middle eastern", "": "mixed"}


# places on every face: the line of the jaw, brows, nose, eyes, lips (the usual 68 marks), and a few more
_MARKS = np.array((1225, 1888, 1052, 367, 1719, 1722, 2199, 1447, 966, 3661, 4390, 3927, 3924, 2608, 3272, 4088, 3443, 268, 493, 1914, 2044, 1401, 3615, 4240, 4114, 2734, 2509, 978, 4527, 4942, 4857, 1140, 2075, 1147, 4269, 3360, 1507, 1542, 1537, 1528, 1518, 1511, 3742, 3751, 3756, 3721, 3725, 3732, 5708, 5695, 2081, 0, 4275, 6200, 6213, 6346, 6461, 5518, 5957, 5841, 5702, 5711, 5533, 6216, 6207, 6470, 5517, 5966))
_SPOTS = dict(forehead=1851, glabella=2031, cheek=2751, bone=4346)
_PLACES = dict(neck=(5.6, -11.5, 0.0), throat=(0.0, -9.6, 7.0), nape=(3.6, -7.5, -6.5))  # found on the plain face when first asked for

# what a face can be told to have, in steps of how much people differ: 1 is clearly so, 2 is rare
_TRAITS = {
    "strong jaw": dict(jaw=0.9, low_jaw=1.0, chin=0.7, chin_out=0.6, jaw_high=-0.8, throat=-0.8), "square jaw": dict(jaw=1.6, low_jaw=1.8, chin=1.6, jaw_high=-1.2, throat=-0.5), "slim jaw": dict(jaw=-0.9, low_jaw=-1.0, chin=-0.4, throat=-1.0, neck=-0.6), "soft jaw": dict(jaw=-1.0, low_jaw=-1.0, chin_out=-0.6), "pointed chin": dict(chin=-1.6, low_jaw=-1.0),
    "lean face": dict(cheek=-1.5, bone=0.6, neck=-1.0, throat=-1.2, nape=-0.6), "round face": dict(cheek=1.6, face=-0.9, throat=0.8), "long face": dict(face=1.5), "short face": dict(face=-1.4), "high cheekbones": dict(bone=1.6, cheek=-0.6),
    "heavy brow": dict(ridge=1.5, brow=-1.2), "low brows": dict(brow=-1.6), "high brows": dict(brow=1.4), "deep-set eyes": dict(ridge=1.8), "flat forehead": dict(forehead=-1.4), "high forehead": dict(forehead=1.2),
    "straight nose": dict(bridge=1.2, nose=-0.8, nose_tilt=-1.1, nose_out=-0.7, nose_long=0.5), "narrow nose": dict(nose=-1.6), "wide nose": dict(nose=1.6), "long nose": dict(nose_long=1.5), "short nose": dict(nose_long=-1.4), "small nose": dict(nose=-1.2, nose_long=-1.0, nose_out=-1.0),
    "full lips": dict(lips=1.6), "thin lips": dict(lips=-1.4), "wide mouth": dict(mouth=1.5), "small mouth": dict(mouth=-1.4), "big eyes": dict(eyes=1.4, open=1.4), "narrow eyes": dict(open=-1.4), "tilted eyes": dict(tilt=1.5),
}


def _measured(v):
    """What a face, or one way in which faces differ, does to the things one notices. v: points x 3 (or many of them), centimetres."""
    m = v[..., _MARKS, :]
    x, y, z = (lambda *i, k=k: m[..., list(i), k].mean(-1) for k in (0, 1, 2))
    lid, brow = (37, 38, 43, 44), (19, 20, 23, 24)
    out = lambda n: (v[..., _SPOTS[n], 0] + v[..., _SPOTS[n], 2]) * 0.7071
    if "neck" not in _SPOTS:
        plain = _shapes("face")["v"][:11248]
        _SPOTS.update({n: int(((plain - np.array(q)) ** 2).sum(1).argmin()) for n, q in _PLACES.items()})
    return dict(jaw=x(12) - x(4), low_jaw=x(11) - x(5), chin=x(9) - x(7), chin_out=z(8) - z(27), face=y(27) - y(8), ridge=z(*brow) - z(*lid), brow=y(*brow) - y(*lid), bridge=z(27) - z(39, 42), nose=x(35) - x(31), nose_long=y(27) - y(33),
                nose_out=z(30) - z(33), nose_tilt=y(30) - y(33), mouth=x(54) - x(48), lips=y(51) - y(57), eyes=x(45) - x(42) + x(39) - x(36), open=y(*lid) - y(40, 41, 46, 47), tilt=y(45, 36) - y(42, 39), apart=x(42) - x(39),
                forehead=v[..., _SPOTS["forehead"], 2] - v[..., _SPOTS["glabella"], 2], bone=out("bone") - (x(45) + z(45)) * 0.7071, cheek=out("cheek") - 0.5 * out("bone") - (x(12) + z(12)) * 0.3536,
                neck=v[..., _SPOTS["neck"], 0], throat=v[..., _SPOTS["throat"], 2] - v[..., _SPOTS["throat"], 1] - z(8) + y(8), nape=v[..., _SPOTS["nape"], 0], jaw_high=y(12, 4) - y(8))


def _who(sex="man", age=30, looks="mixed", face=1, heavy=0.0, own=0.5, bone=1.0, traits=()):
    """The numbers of one invented face. face is any whole number: another number, another person of the same kind.
    traits: what one notices about it, words out of _TRAITS ("strong jaw", "straight nose") or numbers of your own (dict(jaw=1.5))."""
    f = _shapes("face")
    mean, *ways = f["ways"].astype(float)
    kind = _LOOKS[_LIKE.get(looks.lower(), looks.lower())]
    s = -1 if sex.lower() in ("woman", "female", "lady", "girl") else 1
    c = mean * 0.6 + sum(w * a for w, a in zip(kind, ways[:3])) + 1.8 * s * bone * ways[3] + max(-0.8, (age - 38) / 20) * ways[4] + heavy * 2.5 * ways[5]
    z = np.random.default_rng(1000 + int(face)).standard_normal(len(c)).clip(-1.7, 1.7)
    q, _ = np.linalg.qr(np.array(ways).T)
    plain, c = c, c + own * (z - q @ (q.T @ z))  # what is this person's own does not change age, sex or origin
    want = {}
    for t in ([traits] if isinstance(traits, dict) else [_TRAITS[t.strip()] for t in (traits.split(",") if isinstance(traits, str) else traits) if t.strip()]):
        for k, a in t.items():
            want[k] = want.get(k, 0) + a
    if want:  # the smallest change of all the numbers that gives the face these measures and leaves the others as they are
        each = _measured(f["who"][: len(c)].astype(float))
        K = np.stack([a / np.linalg.norm(a) for a in each.values()])
        d = np.array([K[i] @ (plain - c) + want[k] if k in want else 0.0 for i, k in enumerate(each)])
        c = c + K.T @ np.linalg.solve(K @ K.T + 0.03 * np.eye(len(K)), d)
    return c.clip(-3.2, 3.2)


_MOODS = {
    "calm": {"mouthSmile": 0.10, "eyeSquint": 0.08},
    "serious": {"browDown": 0.30, "mouthPress": 0.20, "eyeSquint": 0.12},
    "smile": {"mouthSmile": 0.48, "cheekSquint": 0.30, "eyeSquint": 0.25, "mouthDimple": 0.18, "browInnerUp": 0.08},
    "laugh": {"mouthSmile": 0.85, "cheekSquint": 0.60, "eyeSquint": 0.45, "jawOpen": 0.28, "mouthUpperUp": 0.25, "browInnerUp": 0.15},
    "effort": {"browDown": 0.55, "eyeSquint": 0.45, "noseSneer": 0.30, "mouthStretch": 0.30, "mouthPress": 0.15},
    "angry": {"browDown": 0.90, "eyeSquint": 0.35, "noseSneer": 0.45, "mouthFrown": 0.30, "mouthPress": 0.30},
    "surprised": {"browInnerUp": 0.70, "browOuterUp": 0.60, "eyeWide": 0.70, "jawOpen": 0.25},
    "sad": {"browInnerUp": 0.60, "mouthFrown": 0.45, "eyeSquint": 0.10},
    "talking": {"jawOpen": 0.16, "mouthFunnel": 0.18, "mouthSmile": 0.12},
    "sunny": {"mouthSmile": 0.66, "cheekSquint": 0.40, "eyeSquint": 0.45, "browDown": 0.25, "mouthDimple": 0.18},
    "sleepy": {"eyeBlink": 0.45, "mouthFrown": 0.08},
}


class _Head:
    """The head of one person in centimetres, y up, looking to z: skin, eyes, teeth, and the marks everything else hangs on."""

    def __init__(self, who, mood="calm", gaze=(0, 0), photo=None):
        f = self.f = _shapes("face")
        k = len(who)
        v = f["v"] + np.tensordot(who, f["who"][:k], 1)
        inner = f["vin"].astype(float)
        one = np.c_[inner, np.ones(len(inner))]
        side = f["side"]
        m = np.tensordot(who, f["who_in"][:k], 1)  # one simple move for teeth above, teeth below and each eye
        wishes = dict(_MOODS.get(mood, {})) if isinstance(mood, str) else dict(mood)
        if isinstance(mood, str) and mood not in _MOODS and mood != "neutral":
            raise ValueError("a face can look %s, not %r" % (", ".join(sorted(_MOODS)), mood))
        across, up = gaze  # degrees: to the person's left, and up
        for a, n in ((max(up, 0) / 28, "eyeLookUp"), (max(-up, 0) / 28, "eyeLookDown")):
            wishes[n] = wishes.get(n, 0) + a
        for s, n in ((1, "L"), (-1, "R")):
            wishes["eyeLookOut_" + n] = max(s * across, 0) / 35
            wishes["eyeLookIn_" + n] = max(-s * across, 0) / 35
        self.calm = v.copy()  # this very face before it moved: what the skin's own shading is measured against
        names, at = [str(n) for n in f["moods"]], f["mood_at"]
        for i, n in enumerate(names):
            a = wishes.get(n, wishes.get(n[:-2], 0) if n[-2:] in ("_L", "_R") else 0)
            if a:
                j = f["mood_i"][at[i]:at[i + 1]]
                v[j] += a * f["mood_v"][at[i]:at[i + 1]]
                m[:2] += a * f["mood_in"][i]
        self.inner = inner + np.einsum("ij,ijk->ik", one, m[side])
        self.v, self.rest, self.gaze = v, f["v"].astype(float), gaze
        self.eyes = []
        for i in (0, 1):
            c = f["eyes"][i, :3].astype(float)
            grow = 1 + np.trace(m[2 + i][:3]) / 3
            self.eyes.append((c + np.r_[c, 1] @ m[2 + i], 1.458 * grow))
        self.faces = f["f_skin"]
        self.maps = {str(n): f["maps"][:, i] / 255.0 for i, n in enumerate(f["map_names"])}
        self.photo = _shapes("skin_" + photo) if photo else None
        self.hairline = (self.photo or f)["hair"].astype(float)
        self.normals = self._normals(self.v)

    def _normals(self, v):
        a, b, c, d = (v[self.faces[:, i]] for i in range(4))
        four = self.faces[:, 3] >= 0
        n = np.cross(c - a, np.where(four[:, None], d, c) - b)
        o = np.zeros_like(v)
        for i in range(4):
            ok = self.faces[:, i] >= 0
            np.add.at(o, self.faces[ok, i], n[ok])
        return _unit(o)


def _as_object(name, v, faces, look=None, uv=None, soft=True):
    """An object from arrays. Faces of three have -1 as their fourth corner."""
    faces = np.asarray(faces)
    ok = faces >= 0
    sizes = ok.sum(1)
    me = bpy.data.meshes.new(name)
    me.vertices.add(len(v))
    me.vertices.foreach_set("co", np.asarray(v, np.float32).ravel())
    me.loops.add(int(sizes.sum()))
    me.loops.foreach_set("vertex_index", faces[ok].astype(np.int32))
    me.polygons.add(len(faces))
    me.polygons.foreach_set("loop_start", (np.cumsum(sizes) - sizes).astype(np.int32))
    if soft:
        me.polygons.foreach_set("use_smooth", np.ones(len(faces), bool))
    if uv is not None:
        me.uv_layers.new(name="flat").data.foreach_set("uv", np.asarray(uv, np.float32)[ok].ravel())
    me.update(calc_edges=True)
    if look is not None:
        me.materials.append(look)
    me["kit"] = True
    o = bpy.data.objects.new(name, me)
    bpy.context.scene.collection.objects.link(o)
    return o


def _keep(o, name, values):
    """Numbers kept on the points of a mesh, for its shader."""
    values = np.asarray(values, np.float32)
    kind = "FLOAT" if values.ndim == 1 else "FLOAT_VECTOR"
    o.data.attributes.new(name, kind, "POINT").data.foreach_set("value" if values.ndim == 1 else "vector", values.ravel())


def _finer(o, times):
    s = o.modifiers.new("finer", "SUBSURF")
    s.levels, s.render_levels = min(times, 1), times
    return o


# ---- what is drawn out or pushed together looks different: skin and cloth answer to every move ----

def _strain(rest, now, faces, n=None):
    """What a net has been through from one state to another. Per point a table of 3 x 3 in the rest's own measure: along a way d there, d @ table @ d
    is about how much longer the net has become, in parts of its length; less than 0 where it is pushed together."""
    f = np.asarray(faces)
    four = f[:, 3] >= 0
    tri = np.concatenate([f[:, :3], f[four][:, [0, 2, 3]], f[four][:, [0, 1, 3]], f[four][:, [1, 2, 3]]])
    n = n or len(rest)
    a, b = (rest[tri[:, i]] - rest[tri[:, 0]] for i in (1, 2))
    c, d = (now[tri[:, i]] - now[tri[:, 0]] for i in (1, 2))
    up = np.cross(a, b)
    big = np.linalg.norm(up, axis=1)
    ok = big > 1e-7
    tri, a, b, c, d, up, big = (q[ok] for q in (tri, a, b, c, d, up, big))
    t = _unit(a)
    s = np.cross(up / big[:, None], t)
    dot = lambda p, q: np.einsum("ij,ij->i", p, q)
    r11, r12, r22 = dot(a, t), dot(b, t), dot(b, s)
    # the lengths after, seen in the frame before
    k = -r12 / (r11 * r22)
    e1, e2 = c / r11[:, None], c * k[:, None] + d / r22[:, None]
    g11, g12, g22 = (dot(e1, e1) - 1) / 2, dot(e1, e2) / 2, (dot(e2, e2) - 1) / 2
    e = sum(w[:, None, None] * p[:, :, None] * q[:, None, :] for w, p, q in ((g11, t, t), (g12, t, s), (g12, s, t), (g22, s, s))) * big[:, None, None]
    out, all_ = np.zeros((n, 9)), np.zeros(n)
    for i in range(3):
        all_ += np.bincount(tri[:, i], big, n)
        for j in range(9):
            out[:, j] += np.bincount(tri[:, i], e.reshape(-1, 9)[:, j], n)
    return (out / np.maximum(all_, 1e-9)[:, None]).reshape(-1, 3, 3)


def _stretch_along(table, way):
    """How much longer a net has become along a way of its own at every point."""
    way = _unit(np.asarray(way, float))
    return np.einsum("ni,nij,nj->n", np.broadcast_to(way, table.shape[:2]), table, np.broadcast_to(way, table.shape[:2]))


def _evened(x, faces, rounds=2):
    """Numbers on a net, each drawn towards its neighbours."""
    f = np.asarray(faces)
    e = np.concatenate([f[:, [0, 1]], f[:, [1, 2]], f[f[:, 3] >= 0][:, [2, 3]], f[f[:, 3] >= 0][:, [3, 0]], f[f[:, 3] < 0][:, [2, 0]]])
    e = np.concatenate([e, e[:, ::-1]])
    n, x = len(x), np.asarray(x, float)
    many = np.maximum(np.bincount(e[:, 0], minlength=n), 1)
    for _ in range(rounds):
        x = 0.4 * x + 0.6 * np.stack([np.bincount(e[:, 0], q[e[:, 1]], n) for q in x.reshape(n, -1).T], 1).reshape(x.shape) / many.reshape((-1,) + (1,) * (x.ndim - 1))
    return x


def _lined(head):
    """Where this face's look has pushed its skin together, and which way the lines run that come from it: across, along, how deep; and how much the skin is pushed together, drawn out, and filled with blood.
    The lines are where faces have them: rays from the outer corner of the eye, bows under it, bars on the forehead, a pair between the brows, bows beside the mouth."""
    n = len(head.maps["lips"])
    f = head.faces[(head.faces < n).all(1)]
    e = _evened(_strain(head.calm[:n], head.v[:n], f), f, 3)
    p = head.rest[:n]
    x, y, z = np.abs(p[:, 0]), p[:, 1], p[:, 2]
    s = np.where(p[:, 0] < 0, -1.0, 1.0)
    front = _ease(head.normals[:n, 2], -0.1, 0.35)
    across, along, deep = np.zeros(n), np.zeros(n), np.zeros(n)

    def lines(u, v, way, where, most=1.0):
        """u: counts the lines (one or two to a centimetre), v: runs along them, way: the way across them."""
        push = (-_stretch_along(e, np.stack(way, 1) * np.stack([s, np.ones(n), np.ones(n)], 1))).clip(0) * where * most
        k = push > deep
        across[k], along[k], deep[k] = u[k], v[k], push[k]

    dx, dy = x - 4.46, y - 3.43  # the outer corner of the eye
    r, turn = np.hypot(dx, dy) + 1e-6, np.arctan2(dy, dx)
    lines(turn * 2.6 + 9, r * 0.6 + s, (-dy / r, dx / r, 0 * r), _ease(r, 0.15, 0.7) * _ease(r, 3.2, 1.6) * _ease(np.abs(turn), 1.25, 0.75), 1.3)
    dx, dy = (x - 3.1) * 0.80, y - 3.6  # the eyeball
    r, turn = np.hypot(dx, dy) + 1e-6, np.arctan2(dx, -dy)
    lines(r * 2.2 + 21, turn * 1.2 + s, (dx / r, dy / r, 0 * r), _ease(r, 0.85, 1.25) * _ease(r, 2.9, 2.0) * _ease(np.abs(turn), 1.35, 0.95))
    lines(y * 0.85 + 33, x * 0.16 * s, (0 * x, 0 * x + 1, -0.3 + 0 * x), _ease(y, 6.2, 7.0) * _ease(head.hairline[:n] if head.hairline is not None else 9 + 0 * x, -0.2, -0.9) * _ease(x, 6.0, 4.6))
    lines(x * 1.5 + 45, y * 0.3 + s, (0 * x + 1, 0 * x, 0 * x), _ease(x, 1.7, 1.0) * _ease(y, 3.9, 4.6) * _ease(y, 7.4, 6.4))
    lines((y + 0.7 * x) * 1.7 + 57, (x - 0.7 * y) * 0.4 + s, (0 * x + 0.57, 0 * x + 0.82, 0 * x), _ease(x, 0.1, 0.5) * _ease(x, 1.9, 1.3) * _ease(y, 1.2, 1.9) * _ease(y, 4.2, 3.6))
    dx, dy = x - 2.3, y + 3.5  # the corner of the mouth
    r, turn = np.hypot(dx, dy) + 1e-6, np.arctan2(dy, dx)
    lines(r * 1.05 + 69, turn * 1.0 + s, (dx / r, dy / r, 0 * r), _ease(r, 0.35, 0.8) * _ease(r, 3.6, 2.2) * _ease(np.abs(turn), 1.5, 1.0), 0.8)
    flat = np.eye(3) - _unit(head.normals[:n])[:, :, None] * _unit(head.normals[:n])[:, None, :]
    e = flat @ e @ flat
    size = np.einsum("nii->n", e)  # how much larger the skin has become there
    lips = head.maps["lips"]
    push, pull = (-size).clip(0) * (1 - lips), size.clip(0)
    blood = head.maps["blush"] * _evened((head.v[:n] - head.calm[:n])[:, 1], f, 2).clip(0, 0.8) * 1.2  # cheeks that are lifted by a smile glow
    return np.stack([across, along, _evened(deep, f, 1) * front], 1), np.stack([push, pull, blood], 1)


# ---- skin ----

_TONES = {"porcelain": "#e2c4b4", "fair": "#d7b09b", "light": "#c99d85", "warm": "#bd8d73", "tan": "#b07e61", "olive": "#ad866a", "brown": "#7f5544", "deep": "#593d31", "dark": "#3f2b23"}
_TONE_OF = {"east asian": "light", "european": "fair", "african": "deep", "south asian": "tan", "latin": "warm", "middle eastern": "olive", "mixed": "warm"}


_THROUGH = (0.95, 1.18, 1.33)  # what the tone needs so that it looks right after the light has been under the skin


def _times(c, by):
    return tuple(a * b for a, b in zip(c[:3], by)) + (1.0,)


def _hollows(points, out, trees, far=1.6, rays=36, only=None):
    """How shut in each point is, 0 out in the open to 1 at the bottom of a crease: nostrils, the line between the lips, the corners of the eyes, the bowl of an ear.
    Light that spreads under the skin would fill such small dark places; a real skin keeps them. out: which way is out at each point. trees: what can shut them in. far: centimetres."""
    k = np.arange(rays)
    up, turn = np.sqrt(1 - (k + 0.5) / rays), k * 2.399963
    ring = np.stack([np.cos(turn) * np.sqrt(1 - up * up), np.sin(turn) * np.sqrt(1 - up * up), up], 1)
    got = np.zeros(len(points))
    for i in range(len(points)) if only is None else np.flatnonzero(only):
        n = out[i]
        a = np.cross(n, (0.31, 0.93, 0.18) if abs(n[1]) < 0.9 else (1.0, 0.1, 0.0))
        a /= np.linalg.norm(a) + 1e-9
        ways, at = ring @ np.stack([a, np.cross(n, a), n]), Vector((points[i] + n * 0.02).tolist())
        shut = 0.0
        for w in ways.tolist():
            near = min((h[3] for h in (t.ray_cast(at, w, far) for t in trees) if h[0] is not None), default=far)
            shut += 1 - near / far
        got[i] = shut / rays
    return got


# skin from photos: who each one fits. They lie on the head point by point, so any face can wear any of them
_SKINS = {"man-1": ("man", "east asian", 28), "man-2": ("man", "east asian", 26), "man-3": ("man", "east asian", 27), "man-4": ("man", "east asian", 30)}


def _skin_for(sex, looks, age, pick=0):
    looks = _LIKE.get(looks.lower(), looks.lower())
    s = "woman" if sex.lower() in ("woman", "female", "lady", "girl") else "man"
    far = lambda k: (_SKINS[k][0] != s) * 100 + (_SKINS[k][1] != looks) * 30 + abs(_SKINS[k][2] - age)
    best = sorted(_SKINS, key=far)
    same = [k for k in best if far(k) <= far(best[0]) + 12]
    return same[pick % len(same)]


def _flesh(tone="light", beard=0.0, lips=None, age=30, seed=1, scalp="#1c1512", freckles=0.15, fresh=1.0, photo=None, lively=0.0):
    """Skin as light sees it: red under it, spots and pores in it, a little oil on it. Everything is measured in centimetres on the body itself.
    photo: one of _SKINS, for a head: its colours, spots, lips, stubble and brows are then those of a real skin.
    lively: how strongly it answers to the look on the face, for a skin that carries what _lined() found: lines where it is pushed together, pale and smooth where it is drawn out, blood in the cheeks a smile lifts."""
    m = bpy.data.materials.new("skin")
    m.use_nodes = True
    g = _Nodes(m.node_tree)
    bsdf = m.node_tree.nodes["Principled BSDF"]
    own = g.stored("rest")
    p = g.vector("ADD", own, (seed * 3.7, seed * 1.9, seed * 5.3))
    lip, blush, hairy = g.xyz(g.stored("map1"))
    socket, margin, oil = g.xyz(g.stored("map2"))
    ear, brow, crown = g.xyz(g.stored("map3"))
    base = tuple(min(q * w, 0.95) for q, w in zip(rgb(_TONES.get(tone, tone))[:3], _THROUGH)) + (1.0,)
    dark = 1 - min(1, sum(base[:3]) / 1.35)  # how dark the skin is by nature
    red, brown = _times(base, (1.10, 0.74 + 0.12 * dark, 0.68 + 0.14 * dark)), _times(base, (0.70, 0.58, 0.48))
    big, middle, small = g.noise(p, 0.42, 4, 0.6), g.noise(p, 1.6, 4, 0.6), g.noise(p, 7.0, 3, 0.65)
    c = g.blend(base, red, g.math("ADD", g.step(big, 0.40, 0.72) * 0.34 + blush * (0.80 * fresh), g.step(small, 0.5, 0.75) * 0.20, clamp=True))
    c = g.blend(c, brown, g.step(middle, 0.48, 0.78) * 0.34 + g.step(small, 0.55, 0.85) * 0.16)
    fleck = g.noise(p, 3.4, 4, 0.7)
    c = g.blend(c, _times(base, (0.90, 0.60, 0.54)), g.step(fleck, 0.54, 0.74) * g.math("ADD", 0.10, blush * 0.30))
    c = g.blend(c, _times(base, (1.10, 1.06, 0.98)), g.step(fleck, 0.46, 0.28) * 0.22)
    spot, which = g.cells(p, 1.15, out=("Distance", "Color"))
    r1, r2, _ = g.xyz(which)
    c = g.blend(c, _times(base, (0.42, 0.28, 0.20)), g.step(spot, 0.075, 0.03) * g.math("LESS_THAN", r1, 0.05 + 0.25 * freckles) * 0.62)
    c = g.blend(c, _times(base, (0.72, 0.52, 0.50)), socket * (0.34 + 0.2 * _ease(age, 30, 70)))
    c = g.blend(c, _times(base, (0.98, 0.60, 0.56)), g.math("ADD", ear * 0.42, margin * 0.45, clamp=True))
    if beard > 0:
        dot = g.cells(p, 13.0)
        c = g.blend(c, _times(base, (0.62, 0.64, 0.70)), hairy * (0.42 * beard) * g.step(middle, 0.2, 0.7, 0.7, 1.0))
        c = g.blend(c, rgb(scalp), g.step(dot, 0.34, 0.16) * hairy * (0.55 * beard))
    # lips: their own colour, darker in the lines that run up and down
    x, y, z = g.xyz(own)
    fold = g.noise(g.join(x * 5.2, y * 0.8, z * 0.8), 1.0, 3, 0.6, 0.3)
    mouth = rgb(lips) if lips else _times(base, (0.78, 0.46, 0.44))
    c = g.blend(c, g.blend(mouth, _times(mouth, (0.72, 0.62, 0.60)), g.step(fold, 0.52, 0.72)), lip * 0.86)
    roots = g.blend(rgb(scalp), _times(base, (0.30, 0.32, 0.38)), 0.55)
    c = g.blend(c, roots, crown * 0.45)
    seen = None
    if photo:
        img = bpy.data.images.load(os.path.join(_PEOPLE, "skin_%s.jpg" % photo), check_existing=True)
        at = g.vector("MULTIPLY", g.out(g.node("UVMap", uv_map="flat"), "UV"), (0.5, 1.0, 1.0))  # its two halves lie side by side
        real = g.out(g.node("TexImage", {"Vector": at}, image=img, interpolation="Cubic", extension="EXTEND"), "Color")
        known = _shapes("skin_" + photo)["tone"]
        seen = g.vector("DOT_PRODUCT", real, (0.2126, 0.7152, 0.0722))
        c = g.vector("MULTIPLY", real, tuple(base[i] / float(known[i]) for i in range(3)))
        c = g.blend(c, _times(base, (1.05, 0.62, 0.55)), blush * (0.16 * fresh))
        if lips:
            c = g.blend(c, rgb(lips), lip * 0.6)
        fine = bpy.data.images.load(os.path.join(_PEOPLE, "pores.jpg"), check_existing=True)
        fine.colorspace_settings.name = "Non-Color"
        relief = g.out(g.node("TexImage", {"Vector": at}, image=fine, interpolation="Cubic", extension="EXTEND"), "Color")
        deep_, _, _ = g.xyz(relief)
        c = g.shade(c, g.line(deep_, 0.30, 0.62, 0.86, 1.06))
        c = g.shade(c, g.line(g.noise(p, 2.4, 3, 0.62), 0.28, 0.72, 0.87, 1.13))  # no skin is one tone: it changes every few millimetres
        c = g.shade(c, g.line(g.noise(p, 6.0, 2, 0.6), 0.30, 0.70, 0.90, 1.10))
        c = g.blend(c, _times(base, (1.02, 0.66, 0.60)), g.step(g.noise(p, 1.1, 2, 0.5), 0.52, 0.74) * 0.14)
    valley = None
    if lively:
        across, by, deep = g.xyz(g.stored("lined"))
        pushed, drawn, blood = g.xyz(g.stored("moved"))
        way = g.noise(g.join(across * 1.9, by * 0.9, seed * 1.3), 1.0, 2, 0.45, 0.25)
        finer = g.noise(g.join(across * 4.6, by * 1.5, seed * 2.9), 1.0, 2, 0.5, 0.3)
        line = g.step(g.math("ABSOLUTE", way - 0.5), 0.085, 0.0)
        thin = g.step(g.math("ABSOLUTE", finer - 0.5), 0.07, 0.0)
        much = lively * (0.55 + 1.1 * _ease(age, 22, 60))
        valley = g.math("ADD", line * g.step(deep, 0.035, 0.22), thin * g.step(deep, 0.05, 0.26) * 0.45, clamp=True) * much
        c = g.blend(c, _times(base, (0.98, 0.58, 0.50)), g.math("ADD", g.step(pushed, 0.02, 0.22) * 0.20, blood * 0.42, clamp=True) * lively)
        c = g.blend(c, _times(base, (1.10, 1.02, 0.96)), g.step(drawn, 0.08, 0.50) * 0.22 * lively)
        c = g.shade(c, g.math("SUBTRACT", 1.0, valley * 0.16, clamp=True))
    # where the skin is shut in, light does not get, and none leaks in from beside it: nostrils, the line between the lips, the corners of the eyes
    shut = g.out(g.node("Attribute", attribute_type="GEOMETRY", attribute_name="hollow"), "Fac")
    c = g.shade(c, g.step(shut, 0.12, 0.50, 1.0, 0.05))
    # nails: paler and smoother than the skin, in a darker fold
    nail = g.out(g.node("Attribute", attribute_type="GEOMETRY", attribute_name="nail"), "Fac")
    fold_ = g.step(nail, 0.05, 0.40) * g.step(nail, 0.85, 0.55)
    c = g.blend(c, _times(base, (0.80, 0.50, 0.44)), fold_ * 0.55)
    c = g.blend(c, _times(base, (1.10, 0.92, 0.90)), g.step(nail, 0.55, 0.85) * 0.75)
    g.put(bsdf.inputs["Base Color"], c)
    # the surface: bumps, the fine net of lines, pores where there is oil, folds in the lips
    net = g.cells(g.warp(p, 0.10, 2.5), 8.5, "DISTANCE_TO_EDGE")
    pit, some = g.cells(p, 9.5, out=("Distance", "Color"))
    s1, _, _ = g.xyz(some)
    high = g.noise(p, 1.5, 3, 0.55) * 0.014 + g.step(net, 0.0, 0.16) * 0.0042 + small * 0.0075 + g.noise(p, 17.0, 2, 0.6) * 0.0022
    pore = g.step(pit, 0.30, 0.05) * g.math("GREATER_THAN", s1, 0.30)
    high = high - pore * (oil * 0.0135 + 0.0040)
    high = high - g.step(fold, 0.46, 0.66) * lip * 0.016
    if age > 34:
        old = _ease(age, 34, 80)
        lines = g.noise(g.join(x * 0.25, y * 2.6, z * 0.25), 1.0, 3, 0.55, 0.6)
        high = high - g.step(lines, 0.56, 0.68) * g.step(y, 6.8, 7.8) * (0.05 * old)
        crow = g.noise(g.join(x * 0.6, y * 4.0, z * 0.9), 1.0, 3, 0.6, 0.8)
        high = high - g.step(crow, 0.54, 0.70) * socket * (0.045 * old)
    if seen is not None:
        r_, _, _ = g.xyz(relief)
        high = high * 0.45 + r_ * 0.150 + seen * 0.09  # the relief of a scanned skin; and what is dark in the photo lies deeper
    if valley is not None:  # what is drawn out is smoother, what is pushed together rises between its lines
        high = high * g.step(drawn, 0.05, 0.45, 1.0, 1.0 - 0.45 * lively) - valley * 0.040
    high = high * (1.0 - nail * 0.9) - fold_ * 0.018
    g.put(bsdf.inputs["Normal"], g.out(g.node("Bump", {"Strength": 1.0, "Distance": 0.01, "Height": high}), "Normal"))
    rough = 0.56 - nail * 0.24 - oil * 0.15 - lip * 0.13 + g.line(small, 0.3, 0.7, -0.07, 0.07) + pore * 0.10 - margin * 0.22
    if valley is not None:
        rough = rough - g.step(drawn, 0.05, 0.45) * (0.09 * lively) + g.step(pushed, 0.03, 0.2) * (0.05 * lively)
    g.put(bsdf.inputs["Roughness"], rough)
    bsdf.inputs["IOR"].default_value = 1.4
    bsdf.inputs["Specular IOR Level"].default_value = 0.46
    g.put(bsdf.inputs["Coat Weight"], g.math("ADD", oil * 0.20, 0.05) * g.step(small, 0.25, 0.70, 0.35, 1.0) * g.step(shut, 0.10, 0.35, 1.0, 0.0))
    bsdf.inputs["Coat Roughness"].default_value, bsdf.inputs["Coat IOR"].default_value = 0.30, 1.42
    bsdf.inputs["Sheen Weight"].default_value, bsdf.inputs["Sheen Roughness"].default_value = 0.06, 0.38
    bsdf.inputs["Sheen Tint"].default_value = (1.0, 0.90, 0.80, 1.0)
    bsdf.inputs["Subsurface Weight"].default_value = 1.0
    bsdf.inputs["Subsurface Radius"].default_value = (1.0, 0.32, 0.18)
    g.put(bsdf.inputs["Subsurface Scale"], g.math("SUBTRACT", 0.0014, ear * 0.0008) * g.step(shut, 0.06, 0.32, 1.0, 0.18))  # light that comes through an ear is red enough without help
    try:
        bsdf.subsurface_method = "RANDOM_WALK_SKIN"
        bsdf.inputs["Subsurface IOR"].default_value, bsdf.inputs["Subsurface Anisotropy"].default_value = 1.4, 0.75
    except Exception:
        pass
    return m


# ---- eyes ----

_IRIS = {"dark brown": ("#2e1a10", "#150b07"), "brown": ("#7a4a24", "#3a2110"), "hazel": ("#8a6a34", "#4a4a2a"), "green": ("#7f8a4c", "#3d5038"), "blue": ("#8fb0c4", "#3f6480"), "grey": ("#a5acad", "#566064"), "amber": ("#a8702a", "#5a3512"), "black": ("#1a0f0a", "#0c0604")}


def _shine(name="wet", tint=(1, 1, 1, 1), rough=0.02, ior=1.376):
    """A clear wet skin: it mirrors, and lets everything else through."""
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    t = m.node_tree
    g = _Nodes(t)
    t.nodes.remove(t.nodes["Principled BSDF"])
    f = g.out(g.node("Fresnel", {"IOR": ior}), "Fac")
    clear, gloss = g.node("BsdfTransparent", {"Color": tint}), g.node("BsdfGlossy", {"Roughness": rough})
    mix = g.node("MixShader")
    g.put(mix.inputs[0], f)
    t.links.new(clear.outputs[0], mix.inputs[1])
    t.links.new(gloss.outputs[0], mix.inputs[2])
    t.links.new(mix.outputs[0], t.nodes["Material Output"].inputs["Surface"])
    return m


def _eye(color="dark brown", seed=1, pupil=0.19):
    """One eye that looks to z, its middle at 0, in centimetres for an eyeball of 1.458: white with veins, an iris that lies behind the clear front."""
    R, wide = 1.458, 0.60
    edge = math.asin(wide / R)
    n = 72
    turn = np.arange(n) * 2 * math.pi / n

    def rings(profile):
        v = np.concatenate([np.stack([np.cos(turn) * r, np.sin(turn) * r, np.full(n, z)], 1) for r, z in profile])
        k = len(profile)
        i, j = np.meshgrid(np.arange(k - 1), np.arange(n), indexing="ij")
        a, b = (i * n + j).ravel(), (i * n + (j + 1) % n).ravel()
        return v, np.stack([a, b, b + n, a + n], 1)

    out = []
    # the white
    th = np.r_[np.linspace(edge * 0.97, edge * 1.25, 8), np.linspace(edge * 1.35, 2.2, 22)]
    v, f = rings([(R * math.sin(t), R * math.cos(t)) for t in th])
    out.append(("white", v, f, np.repeat((th - edge) / (1.9 - edge), n)))
    # iris: a shallow bowl behind the front, with the dark hole in it
    z0 = R * math.cos(edge)
    r = np.r_[np.linspace(wide * 1.02, pupil, 14), pupil * 0.985, pupil * 0.96]
    k = (r - pupil) / (wide - pupil)
    z = z0 - 0.015 - 0.085 * (1 - k.clip(0, 1)) ** 1.0 + 0.012 * np.exp(-((k - 0.18) / 0.1) ** 2)
    z[-2:] -= (0.01, 0.12)
    v, f = rings(list(zip(r, z)))
    out.append(("iris", v, f, np.repeat(k, n)))
    # the clear front: a tighter bulge that runs out into the white as a wet film
    th = np.r_[0.001, np.linspace(0.03, edge * 1.05, 14), np.linspace(edge * 1.15, 1.75, 16)]
    bulge = 0.155 * (1 - _ease(th, 0.05, edge * 1.18)) + 0.006
    v, f = rings([((R + b) * math.sin(t), (R + b) * math.cos(t)) for t, b in zip(th, bulge)])
    out.append(("front", v, f, np.repeat(th, n)))
    return out


def _looking(v, gaze):
    """An eye that looks to z, turned round its middle: gaze in degrees, to the person's left and up. The lids go along by themselves, in _Head."""
    a, b = (math.radians(q) for q in gaze)
    x, y, z = np.asarray(v, float).T
    y, z = y * math.cos(b) + z * math.sin(b), z * math.cos(b) - y * math.sin(b)
    return np.stack([x * math.cos(a) + z * math.sin(a), y, z * math.cos(a) - x * math.sin(a)], 1)


def _eye_looks(color="dark brown", seed=1, tired=0.2):
    white = bpy.data.materials.new("eye white")
    white.use_nodes = True
    g = _Nodes(white.node_tree)
    b = white.node_tree.nodes["Principled BSDF"]
    own, r = g.stored("rest"), g.out(g.node("Attribute", attribute_type="GEOMETRY", attribute_name="ring"), "Fac")
    c = g.blend(rgb("#bdb3aa"), rgb("#b98676"), g.step(r, 0.22, 0.70) * 0.75)
    vein = g.cells(g.warp(own, 0.35, 1.8, 4), 2.6, "DISTANCE_TO_EDGE")
    c = g.blend(c, rgb("#a8352b"), g.step(vein, 0.030, 0.004) * g.step(r, 0.06, 0.45) * (0.35 + tired * 0.6))
    c = g.blend(rgb("#4a4038"), c, g.step(r, -0.03, 0.045))  # the soft dark ring where the white begins
    lids = lambda q: g.step(g.out(q.node("Attribute", attribute_type="GEOMETRY", attribute_name="hollow"), "Fac"), 0.05, 0.60, 1.0, 0.04)  # the shade of the lids
    c = g.shade(c, lids(g))
    g.put(b.inputs["Base Color"], c)
    b.inputs["Roughness"].default_value = 0.35
    b.inputs["Subsurface Weight"].default_value = 0.6
    b.inputs["Subsurface Radius"].default_value, b.inputs["Subsurface Scale"].default_value = (1, 0.5, 0.35), 0.0015
    iris = bpy.data.materials.new("iris")
    iris.use_nodes = True
    g = _Nodes(iris.node_tree)
    b = iris.node_tree.nodes["Principled BSDF"]
    x, y, _ = g.xyz(g.stored("rest"))
    r = g.out(g.node("Attribute", attribute_type="GEOMETRY", attribute_name="ring"), "Fac")
    far = g.math("SQRT", x * x + y * y)
    ray = g.join(x / far * 9.0, y / far * 9.0, r * 1.1 + seed)
    hair, broad = g.noise(ray, 1.0, 5, 0.65, 0.4), g.noise(ray, 0.33, 2, 0.5, 0.3)
    light_, deep = _IRIS.get(color, (color, color))
    c = g.blend(rgb(light_), rgb(deep), g.step(r + broad * 0.25, 0.25, 0.85))
    c = g.vector("SCALE", c, scale=g.step(hair, 0.28, 0.72, 0.45, 1.7))
    c = g.blend(c, rgb("#0b0705"), g.math("MAXIMUM", g.step(r, 0.80, 1.0) * 0.92, g.step(r, 0.05, -0.02)))
    c = g.shade(c, lids(g))
    g.put(b.inputs["Base Color"], c)
    g.put(b.inputs["Normal"], g.out(g.node("Bump", {"Strength": 0.6, "Distance": 0.0006, "Height": hair}), "Normal"))
    b.inputs["Roughness"].default_value = 0.55
    return {"white": white, "iris": iris, "front": _shine("eye front", rough=0.012)}


# ---- strands ----

def _strands(name, points, thick, look, tip=0.15):
    """Hairs as real curves. points: hairs x steps x 3, metres. thick: metres at the root."""
    n, k = points.shape[:2]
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
    return o


_HAIR = {"black": (0.9996, 0.08), "dark brown": (0.80, 0.55), "brown": (0.62, 0.6), "auburn": (0.50, 0.95), "red": (0.32, 1.0), "blond": (0.20, 0.45), "blonde": (0.20, 0.45), "light brown": (0.42, 0.55), "grey": (0.16, 0.0), "gray": (0.16, 0.0), "white": (0.03, 0.0), "silver": (0.10, 0.0)}


def _hair_look(color="black", rough=0.28, name="hair"):
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    t = m.node_tree
    g = _Nodes(t)
    t.nodes.remove(t.nodes["Principled BSDF"])
    h = t.nodes.new("ShaderNodeBsdfHairPrincipled")
    if hasattr(h, "model"):
        h.model = "CHIANG"
    if color in _HAIR:
        h.parametrization = "MELANIN"
        h.inputs["Melanin"].default_value, h.inputs["Melanin Redness"].default_value = _HAIR[color]
        m_ = _HAIR[color][0]  # hairs differ by some 15 % in how much colour is in them; the slider runs very unevenly near black
        h.inputs["Random Color"].default_value = 0.15 * -math.log(max(1 - m_, 1e-4)) * (1 - m_) / m_
    else:
        h.parametrization = "COLOR"
        h.inputs["Color"].default_value = rgb(color)
    h.inputs["Roughness"].default_value, h.inputs["Radial Roughness"].default_value = rough, 0.42
    h.inputs["Random Roughness"].default_value = 0.25
    t.links.new(h.outputs[0], t.nodes["Material Output"].inputs["Surface"])
    return m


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


_BROW = {"man": ([(0.95, 5.12), (2.3, 5.38), (3.6, 5.62), (4.8, 5.50), (5.95, 4.86)], (0.44, 0.52, 0.47, 0.32, 0.12), 1500), "woman": ([(1.15, 5.45), (2.4, 5.85), (3.6, 6.15), (4.8, 5.95), (5.75, 5.20)], (0.27, 0.32, 0.28, 0.19, 0.07), 1050)}


def _brows(head, rng, sex="man", thick=1.0, apart=1.0):
    """Every hair of the eyebrows, lying in the way brows grow: up at the nose, then out, then down. thick: above 1 they are bushier than the skin's own, and run on nearer to the nose. apart: how many cm from the middle of the face they begin, for both or as a pair (right, left)."""
    line, half, many = _BROW[sex]
    line = np.array(line)
    if head.photo:  # where the photo has them; there they are painted already, these stand out of it
        t, w = head.photo["brow"].astype(int), head.photo["brow_in"].astype(float)
        many = min(len(t), int(1100 * thick))
        t, w = t[:many], w[:many]
        pick = lambda a: np.einsum("ij,ijk->ik", w, a[t])
        spots = [pick(head.v), _unit(pick(head.normals)), pick(head.rest)]
        if thick > 1:  # hairs beside the painted ones, and on towards the root of the nose
            from mathutils.kdtree import KDTree
            r, own = head.rest[: len(head.hairline)], spots[2]
            on = own - np.sign(own[:, :1]) * [min(0.9, 1.4 * (thick - 1)), 0, 0]
            all_ = np.concatenate([own, on[np.abs(on[:, 0]) > 0.75]])
            tree = KDTree(len(all_))
            for i, q in enumerate(all_):
                tree.insert((q[0], q[1], 0), i)
            tree.balance()
            close = np.flatnonzero((r[:, 2] > 5) & (np.abs(r[:, 1] - own[:, 1].mean()) < 3))
            far = np.full(len(r), 9.0)
            far[close] = [tree.find((r[i, 0], r[i, 1], 0))[2] for i in close]
            here = _ease(0.10 + 0.34 * min(thick - 1, 0.8) - far, -0.05, 0.10) * (0.35 + 0.65 * _ease(-far, -0.30, -0.05))  # from 1.8 on they only get denser
            inner = min(thick - 1, 1.0) * _ease(-np.abs(r[:, 0]), -3.1, -2.2)  # its root at the nose, where most photos of skin have next to nothing, as dense as its middle
            more = int(900 * (thick - 1) * (here * (1 + 2.2 * inner)).sum() / max(1e-6, here.sum()))
            spots = [np.concatenate([a, b]) for a, b in zip(spots, _hair_spots(head, here * (1 + 2.2 * inner), more, rng))]
        x, begin = spots[2][:, 0], np.broadcast_to(np.asarray(apart, float), 2)
        keep = rng.random(len(x)) < _ease(np.abs(x) - np.where(x < 0, begin[0], begin[1]), -0.10, 0.45)
        spots = [a[keep] for a in spots]
        path, w = _brow_hairs(rng, line, half, *spots)
        return path, w * (1 + 0.35 * min(1.0, max(0.0, thick - 1)) * _ease(-np.abs(spots[2][:, 0]), -2.6, -1.6))  # the end at the nose as full as the rest
    r = head.rest[: len(head.hairline)]
    ax = np.abs(r[:, 0])
    mid, wide = np.interp(ax, line[:, 0], line[:, 1]), np.interp(ax, line[:, 0], half) * (0.75 + 0.25 * thick)
    here = _ease(wide - np.abs(r[:, 1] - mid), -0.10, 0.16) * _ease(ax, 0.85, 1.35) * _ease(-ax, -5.95, -5.5) * (r[:, 2] > 5)
    return _brow_hairs(rng, line, half, *_hair_spots(head, here, int(many * thick), rng))


def _brow_hairs(rng, line, half, p, n, r):
    s, ax = np.sign(r[:, 0]), np.abs(r[:, 0])
    t = ((ax - line[0, 0]) / (line[-1, 0] - line[0, 0])).clip(0, 1)
    off = (r[:, 1] - np.interp(ax, line[:, 0], line[:, 1])) / np.interp(ax, line[:, 0], half)
    turn = np.radians(np.interp(t, [0, 0.10, 0.30, 0.62, 1.0], [86, 62, 30, 6, -28]) - 24 * off + rng.normal(0, 11, len(p)))
    d = np.stack([s * np.cos(turn), np.sin(turn), np.zeros(len(p))], 1)
    d = _unit(d - n * (d * n).sum(1, keepdims=True))
    long = np.interp(t, [0, 0.2, 0.7, 1], [0.62, 0.90, 0.85, 0.60]) * rng.uniform(0.55, 1.1, len(p))
    k = np.linspace(0, 1, 6)[None, :, None]
    drop = np.array([0, -1.0, 0])
    path = p[:, None] + (d[:, None] * k + drop * k ** 2 * 0.12) * long[:, None, None]
    path = path + n[:, None] * (0.01 + 0.13 * k * (1 - k * 0.75)) * long[:, None, None]
    return path, rng.uniform(0.0055, 0.0095, len(p)) * np.interp(t, [0, 0.10, 1], [0.60, 1, 0.85])


def _lashes(head, rng, size=1.0, many=1.0):
    grid = _shapes("face")["lash_grid"]
    out, wide = [], []
    for g in grid:
        q = head.v[g]
        upper = q[:, 0, 1].mean() > head.eyes[0][0][1]
        n = int((135 if upper else 62) * many)  # about as many as grow there
        u = np.sort(rng.uniform(0.3, 17.7, n))
        i, f = u.astype(int), (u % 1)[:, None, None]
        path = q[i] * (1 - f) + q[i + 1] * f
        base = path[:, :1]
        lean = rng.normal(0, 0.10, (n, 1, 1)) * np.linspace(0, 1, 6)[None, :, None] ** 1.5 * np.array([1.0, 0.25, 0.1])
        scale = rng.uniform(0.62, 1.0, (n, 1, 1)) * size
        out.append(base + (path - base) * scale + lean)
        wide.append(rng.uniform(0.0065, 0.0095, n))
    return np.concatenate(out), np.concatenate(wide)


def _lash_band(head, size=1.0):
    """The lashes as light sees them from further off, where one hair is thinner than a point of the picture: a thin fan along each lid, dense at its root and torn towards the tips."""
    V, F, at, n = [], [], [], 0
    for g in _shapes("face")["lash_grid"]:
        q = head.v[g]
        upper = q[:, 0, 1].mean() > head.eyes[0][0][1]
        long = np.array([0.0, 0.16, 0.34, 0.54, 0.76]) * (1.0 if upper else 0.6) * size
        path = np.linspace(0, 1, q.shape[1])
        far = np.stack([np.stack([[np.interp(t, path, lash[:, i]) for i in range(3)] for t in long.clip(0, 1)]) for lash in q])
        k, m = far.shape[:2]
        i, j = np.meshgrid(np.arange(k - 1), np.arange(m - 1), indexing="ij")
        a = (i * m + j).ravel() + n
        V.append(far.reshape(-1, 3))
        F.append(np.stack([a, a + 1, a + m + 1, a + m], 1))
        along = np.r_[0, np.cumsum(np.linalg.norm(np.diff(q[:, 0], axis=0), axis=1))]
        at.append(np.stack([np.repeat(along, m) + n, np.tile(np.linspace(0, 1, m), k), np.full(k * m, 1.0 if upper else 0.45)], 1))
        n += k * m
    return np.concatenate(V), np.concatenate(F), np.concatenate(at)


def _lash_look():
    """Black, solid at the root, broken up into tufts towards the tips."""
    m = bpy.data.materials.new("lash band")
    m.use_nodes = True
    g = _Nodes(m.node_tree)
    b = m.node_tree.nodes["Principled BSDF"]
    b.inputs["Base Color"].default_value, b.inputs["Roughness"].default_value, b.inputs["Specular IOR Level"].default_value = (0.006, 0.005, 0.005, 1), 0.7, 0.1
    along, out, much = g.xyz(g.stored("flat"))
    tuft = g.noise(g.join(along * 9.0, out * 0.5, 0.0), 1.0, 2, 0.6)
    g.put(b.inputs["Alpha"], g.step(out + (tuft - 0.5) * 1.3, 0.95, 0.40) * much)
    return m


class _Skull:
    """How far out the head reaches in every direction, so hair can lie on it and never goes through."""

    def __init__(self, head):
        self.c = head.v[:11248].mean(0) * 0 + np.array([0, 4.4, -0.6]) + (head.v[:11248] - head.rest[:11248]).mean(0)
        keep = (head.maps["ear"][:11248] < 0.2) & (head.rest[:11248, 1] > -9)
        q = head.v[:11248][keep] - self.c
        r = np.linalg.norm(q, axis=1)
        self.na, self.ne = 90, 46
        a, e = self._cell(q / r[:, None])
        total, count = np.zeros((self.ne, self.na)), np.zeros((self.ne, self.na))
        np.add.at(total, (e, a), r)
        np.add.at(count, (e, a), 1)
        for _ in range(60):
            if (count > 0).all():
                break
            t, c = np.zeros_like(total), np.zeros_like(count)
            for de, da in ((0, 1), (0, -1), (1, 0), (-1, 0)):
                t2, c2 = np.roll(total, da, 1), np.roll(count, da, 1)
                if de:
                    t2, c2 = np.roll(total, de, 0), np.roll(count, de, 0)
                    cut = 0 if de == 1 else -1
                    t2[cut], c2[cut] = 0, 0
                t, c = t + t2, c + c2
            fill = (count == 0) & (c > 0)
            total[fill], count[fill] = t[fill] / c[fill], 1
        self.r = total / np.maximum(count, 1)

    def _cell(self, d):
        a = ((np.arctan2(d[..., 0], d[..., 2]) / (2 * np.pi) + 0.5) * self.na).astype(int) % self.na
        e = ((np.arcsin(d[..., 1].clip(-1, 1)) / np.pi + 0.5) * self.ne).astype(int).clip(0, self.ne - 1)
        return a, e

    def out(self, p, room):
        """The same points, moved out to at least room above the skin."""
        q = p - self.c
        r = np.linalg.norm(q, axis=-1, keepdims=True)
        d = q / np.maximum(r, 1e-6)
        return self.c + d * np.maximum(r, self.far(d)[..., None] + room)

    def far(self, d):
        a = (np.arctan2(d[..., 0], d[..., 2]) / (2 * np.pi) + 0.5) * self.na - 0.5
        e = (np.arcsin(d[..., 1].clip(-1, 1)) / np.pi + 0.5) * self.ne - 0.5
        a0, e0 = np.floor(a).astype(int), np.floor(e).astype(int)
        fa, fe = a - a0, e - e0
        g = lambda i, j: self.r[i.clip(0, self.ne - 1), j % self.na]
        return (g(e0, a0) * (1 - fa) + g(e0, a0 + 1) * fa) * (1 - fe) + (g(e0 + 1, a0) * (1 - fa) + g(e0 + 1, a0 + 1) * fa) * fe


# One line per haircut, for five places: the front, the top, the crown, the sides, the back.
# long: how long (cm). high: how far the hair stands off the head at its highest. way: where it is combed to (to the person's left, up, ahead).
# neck: how long at the neck. part: where it divides, cm from the middle to the person's left. wave, turns: how much it bends and how often.
# lock: how much hairs keep together. loose: how much the locks differ in their way.
_CUTS = {
    "swept": dict(long=(11.0, 10.0, 7.5, 5.0, 6.0), neck=2.2, high=(3.4, 2.7, 1.7, 0.9, 1.3), way=((-0.75, -0.10, -0.40), (-0.80, -0.45, -0.20), (-0.35, -0.55, -0.60), (0, -0.85, -0.50), (0, -1, -0.10)), part=2.9, wave=0.42, turns=0.8, lock=0.90, loose=0.20),
    "comma": dict(long=(13.0, 12.5, 10.5, 7.5, 7.0), neck=1.6, high=(3.9, 2.9, 2.0, 1.6, 1.6), way=((-0.70, 0.55, 0.20), (-0.85, 0.15, 0.0), (-0.30, -0.40, -0.60), (0, -0.90, -0.30), (0, -1, -0.10)), fall=((-0.80, -0.85, 0.02), (-0.85, -0.85, -0.05), (-0.30, -0.85, -0.40), (0, -1, -0.25), (0, -1, -0.05)), part=1.7, over=(0, -0.45, -0.30), wave=0.34, turns=0.55, lock=0.90, loose=0.10, lie=0.93, locks=200, rough=0.24, clump=0.78, fine=0.70, even=0.80, stray=0.035, flat=0.30, fade=(0.5, 7.5), short=0.7,
        edge=((-180, -4.6), (-135, -2.0), (-114, 0.8), (-102, 3.5), (-90, 4.0), (-82, 3.7), (-77, 2.4), (-73, 1.2), (-67, 2.1), (-61, 3.5), (-55, 4.6), (-35, 4.9), (-15, 6.4), (0, 7.4), (20, 8.4), (45, 6.6), (55, 4.9), (61, 3.5), (67, 2.1), (73, 1.2), (77, 2.4), (82, 3.7), (90, 4.0), (102, 3.5), (114, 0.8), (135, -2.0), (180, -4.6))),
    "parted": dict(long=(13.0, 12.5, 10.0, 6.0, 7.0), neck=2.6, high=(3.9, 2.5, 1.45, 1.9, 2.5), way=((-0.80, 0.10, -0.45), (-0.80, -0.05, -0.50), (-0.25, -0.45, -0.75), (0, -0.80, -0.55), (0, -1, 0.10)), other=((0.85, -0.10, 0.40), (0.90, -0.10, 0.20), (0.45, -0.60, -0.30), (0.05, -1, 0.10), (0, -1, 0.10)), part=1.8, combed=True, swell=(0.75, 0.70, 0.55, 0.32, 0.22), span=6.5, uneven=0.12, ragged=0.20, wave=0.12, turns=0.6, lock=0.84, loose=0.20, locks=230, rough=0.50, clump=0.60, fine=0.80, even=0.84, stray=0.07, fade=(-3.0, 7.0), low=0.45, short=0.7,
        edge=((-180, -7.5), (-135, -6.5), (-120, -3.0), (-110, 1.2), (-101, 3.2), (-86, 3.6), (-79, 2.6), (-75, -0.6), (-70, -0.6), (-66, 1.8), (-59, 4.2), (-51, 6.0), (-35, 7.6), (0, 8.2), (25, 8.0), (40, 7.4), (55, 7.0), (66, 5.4), (75, -0.8), (80, 0.8), (88, 3.2), (100, 3.0), (110, 1.0), (120, -3.0), (135, -6.5), (180, -7.5))),
    "messy": dict(long=(7.0, 7.0, 6.0, 4.0, 5.0), neck=2.4, high=(2.6, 2.3, 1.6, 1.0, 1.3), way=((-0.45, -0.30, 0.55), (-0.30, -0.10, 0.80), (0.20, -0.40, 0.30), (0, -0.90, 0.10), (0, -1, -0.10)), part=None, wave=0.42, turns=0.9, lock=0.78, loose=0.42),
    "quiff": dict(long=(6.4, 5.8, 4.6, 3.1, 3.4), neck=1.5, high=(3.2, 2.7, 1.8, 1.15, 1.2), way=((-0.35, 0.80, -0.35), (-0.40, 0.20, -0.80), (0.05, -0.30, -0.85), (0, -0.80, -0.45), (0, -1, -0.10)), fall=((-0.65, 0.05, -0.65), (-0.45, -0.20, -0.80), (0.0, -0.60, -0.70), (0, -0.90, -0.35), (0, -1, -0.05)), part=None, wave=0.34, turns=0.8, lock=0.80, loose=0.30, lie=0.30),
    "textured": dict(long=(6.6, 6.0, 5.0, 3.6, 3.6), neck=1.5, high=(3.1, 2.6, 1.8, 1.35, 1.25), way=((-0.55, 0.55, 0.05), (-0.55, 0.15, -0.35), (-0.15, -0.40, -0.50), (0, -0.95, 0.15), (0, -1, -0.10)), fall=((-0.80, -0.05, 0.0), (-0.60, -0.10, -0.45), (-0.20, -0.60, -0.40), (0, -1, 0.10), (0, -1, -0.05)), part=None, wave=0.16, turns=0.6, lock=0.72, loose=0.24, lie=0.38),
    "crop": dict(long=(3.4, 3.2, 2.8, 1.3, 1.7), neck=0.7, high=(1.5, 1.4, 1.0, 0.5, 0.6), way=((0.0, -0.20, 0.9), (0.0, 0.0, 0.9), (0.2, -0.4, 0.3), (0, -0.9, 0.1), (0, -1, 0)), part=None, wave=0.08, turns=0.6, lock=0.50, loose=0.30),
    "buzz": dict(long=(0.7, 0.7, 0.7, 0.45, 0.5), neck=0.3, high=(0.5, 0.5, 0.5, 0.3, 0.35), way=((0.0, 0.1, 0.9), (0.0, 0.0, 0.9), (0.2, -0.4, 0.3), (0, -0.9, 0.1), (0, -1, 0)), part=None, wave=0.0, turns=0.5, lock=0.0, loose=0.18),
    "slick": dict(long=(10.0, 10.0, 8.0, 4.5, 5.5), neck=2.2, high=(1.8, 1.4, 1.0, 0.45, 0.7), way=((0.0, 0.1, -1.0), (0.0, -0.1, -1.0), (0.0, -0.6, -0.7), (0, -0.45, -0.85), (0, -1, -0.1)), part=None, wave=0.10, turns=0.5, lock=0.62, loose=0.08),
    "side part": dict(long=(8.5, 8.5, 6.5, 3.0, 4.0), neck=1.4, high=(1.9, 1.5, 1.0, 0.45, 0.7), way=((-0.9, -0.25, 0.10), (-0.9, -0.35, 0.0), (-0.3, -0.6, -0.5), (0, -0.95, -0.2), (0, -1, 0)), part=3.6, wave=0.12, turns=0.6, lock=0.58, loose=0.09),
}
_CUT_LIKE = {"short messy": "messy", "brushed up": "quiff", "swept up": "quiff", "short": "messy", "korean": "comma", "curtain": "comma", "textured fringe": "comma", "two block": "parted", "volume": "parted", "swept to the side": "parted", "wavy": "swept", "short crop": "crop", "very short": "crop", "shaved": "buzz", "slicked back": "slick", "combed": "side part"}


def _trimmed(hairs, middle, edge, short, long, rng, lock, flip=1.0, up=0.0):
    """Cuts every hair where it hangs below the edge of the cut. edge: how high the edge is (cm, 3.6 is the height of the eyes) for each direction
    (degrees: 0 ahead, 90 the person's left ear, -90 the right one, 180 behind). Hair that grows below the edge is clipped to short."""
    a, h = np.array(sorted(edge)).T
    x = hairs - middle
    way = np.degrees(np.arctan2(flip * x[..., 0], x[..., 2]))
    high = np.interp(way, a, h) + (rng.normal(0, 0.30, lock.max() + 1)[lock] + rng.normal(0, 0.12, len(hairs)))[:, None]
    below = hairs[..., 1] - up < high
    k = below.argmax(1)
    n = hairs.shape[1] - 1
    gap = hairs[..., 1] - up - high
    i = np.arange(len(hairs))
    before, after = gap[i, (k - 1).clip(0)], gap[i, k]
    end = np.where(below.any(1), k - 1 + np.clip(before / np.where(before - after < 1e-6, 1, before - after), 0, 1), n)
    end = np.where(below[:, 0], short * rng.uniform(0.75, 1.2, len(hairs)) / np.maximum(long, 0.1) * n, end * np.where(below.any(1), rng.uniform(0.86, 1.0, len(hairs)), 1.0))
    t = np.linspace(0, 1, n + 1)[None] * np.clip(end, 0.4, n)[:, None]
    j = np.floor(t).astype(int).clip(0, n - 1)
    f = (t - j)[..., None]
    return hairs[i[:, None], j] * (1 - f) + hairs[i[:, None], j + 1] * f


def _line_moved(head, all=0.0, front=0.0, temples=0.0):
    """Where hair begins, moved (centimetres; less than 0: further down into the face): everywhere, over the forehead, and in the two corners at the temples."""
    r = head.rest[: len(head.hairline)]
    side = np.degrees(np.arctan2(np.abs(r[:, 0]), r[:, 2]))
    high = _ease(r[:, 1], 5.5, 8.0)
    return head.hairline - all - high * (front * _ease(-side, -75, -45) + temples * np.exp(-(((side - 56) / 15.0) ** 2)))


def _haircut(head, cut="messy", seed=1, count=46000, line=0.0):
    """Every hair on the head, in centimetres: hairs x steps x 3, how thick each is, and which lock it belongs to.
    A cut is combed to the person's right; "comma to the left" is its mirror image."""
    rng = np.random.default_rng(seed)
    cut, flip = cut.replace(" to the right", ""), -1.0 if " to the left" in cut else 1.0
    cut = cut.replace(" to the left", "")
    s = dict(_CUTS[_CUT_LIKE.get(cut, cut)])
    for k in ("way", "fall", "other"):
        if k in s:
            s[k] = np.array(s[k], float) * np.array([flip, 1, 1])
    x_ = head.rest[: len(head.hairline)]
    begin = head.hairline - line + 0.20 * np.sin(x_[:, 0] * 2.1 + seed) + 0.12 * np.sin(x_[:, 0] * 5.3 + x_[:, 2] * 3 + seed)
    p, n, r = _hair_spots(head, _ease(begin, -0.35, 0.9), count, rng)
    skull = _Skull(head)

    def nearest(a, b):
        return np.concatenate([((x[:, None] - b[None]) ** 2).sum(-1).argmin(1) for x in np.array_split(a, max(1, len(a) * len(b) // 6000000 + 1))])

    # every hair belongs to a small lock, every small lock to a big one, and what is in one lock goes the same way
    big, small = rng.choice(len(p), min(len(p), s.get("locks", 380)), replace=False), rng.choice(len(p), min(len(p), 2600), replace=False)
    of_small, of_big = nearest(p, p[small]), nearest(p[small], p[big])
    use = np.where(begin > -3)[0]
    room = begin[use][nearest(p, x_[use])]  # how far inside the hairline
    lone = rng.random(len(p)) < 0.012
    n_wild = 8
    wild_big = rng.normal(0, 1, (len(big), n_wild))
    if "swell" in s:  # a wave runs on from one lock into the next
        close = np.argsort(((p[big][:, None] - p[big][None]) ** 2).sum(-1), 1)[:, :6]
        wild_big[:, 5] = wild_big[close, 5].mean(1) * 6 ** 0.5 * 0.80 + rng.normal(0, 0.55, len(big))
    wild_small = wild_big[of_big] * 0.86 + rng.normal(0, 1, (len(small), n_wild)) * s.get("rough", 0.55)
    own = rng.normal(0, 1, (len(p), n_wild))
    wild = wild_small[of_small] + own * 0.14
    wild[lone] = own[lone] * 1.1

    def zones(r):
        """How much of each place on the head is front, top, crown, side and back."""
        e = _unit(r - np.array([0.0, 4.4, -0.6]))
        top, ahead = _ease(e[:, 1], 0.40, 0.72), e[:, 2]
        front = top * _ease(ahead, 0.18, 0.60)
        crown = top * _ease(-ahead, 0.05, 0.55)
        back = (1 - top) * _ease(-ahead, 0.25, 0.70)
        return np.stack([front, (top - front - crown).clip(0), crown, 1 - top - back, back], 1)

    def combed(p, r, room, wild, layer, ends=1.0):
        """Hair after the comb: neighbours run side by side, what comes from further back lies on top, and all of it together fills the outline of the cut."""
        w = zones(r)
        low = _ease(-r[:, 1], -3.0, 4.0) * w[:, 4] / np.maximum(1 - w[:, :3].sum(1), 1e-6)
        long = (w @ np.array(s["long"])) * (1 - low) + s["neck"] * low
        long = long * (0.55 + 0.45 * _ease(room, -0.3, 1.2)) * (1 + s.get("ragged", 0.12) * wild[:, 0]).clip(0.55, 1.45) * ends
        past = _ease(flip * r[:, 0] - s["part"], -0.15, 0.15)[:, None]  # past the parting it falls the other way
        off = wild[:, 2:5] * np.array([1, 0.45, 1]) * s["loose"]
        steps, (f0, f1) = 18, s.get("fade", (-3.0, 7.0))
        step, out, x, now = long / (steps - 1), [p], p, np.zeros(len(p))
        phase, turns = wild[:, 5] * 2.2, s["turns"] * (1 + 0.22 * wild[:, 6])
        swell, span = zones(r) @ np.array(s.get("swell", (0.0,) * 5), float) * (1 + 0.25 * wild[:, 7]).clip(0.4, 1.7), s.get("span", 6.0) * (1 + 0.16 * wild[:, 6]).clip(0.6, 1.5)
        for k in range(1, steps):
            t = k / (steps - 1)
            w = zones(x)
            tall = (w @ np.array(s["high"])) * (s.get("low", 0.4) + (1 - s.get("low", 0.4)) * _ease(x[:, 1], f0, f1)) * layer * (0.78 + 0.22 * t) * (1 + s.get("uneven", 0.0) * wild[:, 1]).clip(0.5, 1.4)
            up = 0.93 * step * np.tanh((tall - now) / 1.1)  # it stands up from the skin, then lies down along the outline
            d = _unit(x - skull.c)
            go = (w @ s["way"]) * (1 - past) + (w @ s["other"]) * past + off * (0.4 + 0.6 * t)
            f = _unit(go - d * (go * d).sum(1, keepdims=True))
            d = _unit(x + f * np.sqrt(step ** 2 - up ** 2)[:, None] - skull.c)
            now = now + up
            x = skull.c + d * (skull.far(d) + now + 0.05)[:, None]
            a = np.cross(d, f)
            bend = np.sin(phase + turns * 2 * math.pi * t)
            roll = phase + 2 * math.pi * step * k / span
            out.append(x + (a * bend[:, None] + d * (0.35 * np.cos(phase * 1.7 + turns * 2 * math.pi * t))[:, None]) * (s["wave"] * t ** 0.8)
                       + (a * np.sin(roll)[:, None] + d * (0.55 * np.cos(roll))[:, None]) * (swell * _ease(step * k, 0.6, 4.5))[:, None])
        return np.stack(out, 1)

    def grow(p, r, room, wild, layer, ends=1.0):
        w = zones(r)
        top, side, back = w[:, :3].sum(1), w[:, 3], w[:, 4]
        long, high = w @ np.array(s["long"]), w @ np.array(s["high"])
        high = high * (1 - (side + back) * (1 - _ease(r[:, 1], s.get("fade", (-20, -19))[0], s.get("fade", (-20, -19))[1])) * 0.62)  # closer to the head lower down
        way = w @ np.array(s["way"], float)
        low = _ease(-r[:, 1], -3.0, 4.0) * back / np.maximum(back, 1e-6)
        long = long * (1 - low) + s["neck"] * low
        if s["part"] is not None:  # past the parting the hair falls the other way
            over = (_ease(flip * r[:, 0] - s["part"], -0.3, 0.3) * top)[:, None]
            high = high * (1 - s.get("flat", 0.0) * over[:, 0])
            way = way * (1 - over) + (way * np.array([-0.9, 1, 0.6]) + np.array(s.get("over", (0, -0.5, 0.1)))) * over
        long = long * (0.40 + 0.60 * _ease(room, -0.3, 1.5)) * (1 + 0.15 * wild[:, 0]).clip(0.6, 1.45) * ends
        high = high * layer * (0.45 + 0.55 * _ease(room, -0.3, 2.2)) * (1 + 0.20 * wild[:, 1]).clip(0.4, 1.6)
        end = w @ np.array(s.get("fall", s["way"]), float)
        if s["part"] is not None:
            end = end * (1 - over) + (end * np.array([-1.0, 1, 1]) + np.array(s.get("over", (0, 0, 0)))) * over
        off = wild[:, 2:5] * np.array([1, 0.45, 1]) * s["loose"]
        way, end = way + off, end + off
        steps = 15
        out, x, was = [p], p, np.zeros(len(p))
        step = long / (steps - 1)
        phase, turns = wild[:, 5] * 2.2, s["turns"] * (1 + 0.22 * wild[:, 6])
        for k in range(1, steps):
            t = k / (steps - 1)
            d = _unit(x - skull.c)
            go = way + (end - way) * float(_ease(t, 0.25, 0.80))
            f = _unit(go - d * (go * d).sum(1, keepdims=True))
            now = high * (math.sin(math.pi * min(t, 0.40) / 0.80) ** 0.75) * (1 - s.get("lie", 0.50) * _ease(t, 0.35, 1.0))
            along = np.sqrt(np.maximum(step ** 2 - (now - was) ** 2, (0.22 * step) ** 2))
            y = x + f * along[:, None]
            d = _unit(y - skull.c)
            x, was = skull.c + d * (skull.far(d) + now + 0.05)[:, None], now
            a = np.cross(d, f)
            bend = np.sin(phase + turns * 2 * math.pi * t)
            out.append(x + (a * bend[:, None] + d * (0.45 * np.cos(phase * 1.7 + turns * 2 * math.pi * t))[:, None]) * (s["wave"] * t ** 0.8))
        return np.stack(out, 1)

    grow = combed if s.get("combed") else grow
    layer = 1.06 - 0.72 * rng.random(len(small)) ** 1.7  # most of it lies near the outside, so the outline is closed
    small_paths = grow(p[small], r[small], room[small], wild_small, layer)
    in_big = nearest(p[big], p[small])
    big_paths = grow(p[big], r[big], room[big], wild_small[in_big], layer[in_big])
    ends = rng.uniform(s.get("even", 1.0), 1.0, len(p))
    hairs = grow(p, r, room, wild, (layer[of_small] + rng.normal(0, s.get("stray", 0.10), len(p))).clip(0.15, 1.2), ends)
    t = np.linspace(0, 1, hairs.shape[1])[None, :, None]
    pull = s["lock"] * _ease(t, 0.02, 0.80)
    toward = small_paths + (big_paths[of_big] - small_paths + rng.normal(0, 0.16, (len(small), 1, 3))) * pull * s.get("clump", 0.50)
    goal = toward[of_small] + rng.normal(0, 0.05, (len(p), 1, 3)) * (0.6 + t)
    hairs = hairs + (goal - hairs) * pull * np.where(lone, 0.0, rng.uniform(0.6, 1.0, len(p)) * s.get("fine", 1.0))[:, None, None]
    hairs = hairs + np.cumsum(rng.normal(0, 0.014, hairs.shape), 1) * t
    hairs[:, 1:] = skull.out(hairs[:, 1:], 0.05)
    if "edge" in s:
        long = np.linalg.norm(np.diff(hairs, axis=1), axis=2).sum(1)
        hairs = _trimmed(hairs, skull.c, s["edge"], s.get("short", 0.8), long, rng, of_small, flip, (head.eyes[0][0][1] + head.eyes[1][0][1]) / 2 - 3.6)
    return hairs, np.where(lone, 0.0085, rng.uniform(0.0075, 0.0105, len(p)) * 95000 / count), of_small  # a head has some 95,000: fewer are thicker


# ---- body: a grown-up shape, a skeleton, and poses said as directions ----

def _spin(axis, degrees):
    a = _unit(np.asarray(axis, float))
    t = np.radians(degrees)
    k = np.array([[0, -a[2], a[1]], [a[2], 0, -a[0]], [-a[1], a[0], 0]])
    return np.eye(3) + math.sin(t) * k + (1 - math.cos(t)) * (k @ k)


def _part_way(a, b, t):
    """The turn that is t of the way from turn a to turn b."""
    d = b @ a.T
    c = np.clip((np.trace(d) - 1) / 2, -1, 1)
    angle = math.acos(c)
    if angle < 1e-5:
        return a.copy()
    if angle > math.pi - 1e-3:
        axis = _unit(np.sqrt(np.maximum(np.diag(d) + 1, 0)) + 1e-6)
    else:
        axis = np.array([d[2, 1] - d[1, 2], d[0, 2] - d[2, 0], d[1, 0] - d[0, 1]])
    return _spin(axis, math.degrees(angle * t)) @ a


def _axes(d, up):
    """Three axes that belong together: along d, then as near to up as can be."""
    d = _unit(np.asarray(d, float))
    u = np.asarray(up, float)
    u = u - d * (u @ d)
    if np.linalg.norm(u) < 1e-6:
        u = np.cross(d, [0.3, 0.5, 0.8])
    u = _unit(u)
    return np.stack([d, u, np.cross(d, u)], 1)


def _swing(a, b):
    """The shortest turn that brings direction a to direction b."""
    a, b = _unit(np.asarray(a, float)), _unit(np.asarray(b, float))
    axis, c = np.cross(a, b), a @ b
    if np.linalg.norm(axis) < 1e-7:
        return np.eye(3) if c > 0 else _spin(np.cross(a, [0.3, 0.5, 0.8]), 180)
    return _spin(axis, math.degrees(math.atan2(np.linalg.norm(axis), c)))


def _lean(forward=0, side=0, turn=0):
    """Forward: bends to the front. Side: bends to the person's left. Turn: looks to the person's left. Degrees."""
    return _spin((0, 1, 0), turn) @ _spin((1, 0, 0), forward) @ _spin((0, 0, 1), -side)


# Directions are (out, up, ahead) as the person feels them: out is away from the body on that arm's or leg's own side.
# arms: where the upper arm goes, where the forearm goes, where the palm looks, where the fingers point. legs: thigh, shin, toes.
# fingers: how far closed, 0 to 1. rest: what the body stands on (feet, seat, or nothing at all).
_LOOSE = dict(fingers=(0.25, 0.30, 0.38, 0.45, 0.50))
_FIST = dict(fingers=(0.85, 1.0, 1.0, 1.0, 1.0))
_FLAT = dict(fingers=(0.05, 0.03, 0.02, 0.04, 0.08))
_POSES = {
    "stand": dict(hips=(0, -3, 4), chest=(-1, 4, -3), head=(2, -2, 4),
                  arm_L=dict(upper=(0.20, -1, -0.10), fore=(0.12, -1, 0.26), palm=(-1, 0, 0.15), **_LOOSE), arm_R=dict(upper=(0.24, -1, -0.08), fore=(0.10, -1, 0.32), palm=(-1, 0, 0.2), **_LOOSE),
                  leg_L=dict(thigh=(0.20, -1, 0.16), shin=(0.06, -1, -0.10), toes=(0.55, 0, 1)), leg_R=dict(thigh=(0.06, -1, 0.02), shin=(0.03, -1, -0.04), toes=(0.25, 0, 1)), rest="feet"),
    "walk": dict(hips=(3, 0, -7), chest=(2, 0, 12), head=(-3, 0, -4),
                 arm_L=dict(upper=(0.14, -1, -0.42), fore=(0.10, -1, -0.14), palm=(-1, 0, 0.1), **_LOOSE), arm_R=dict(upper=(0.12, -1, 0.34), fore=(-0.06, -1, 0.72), palm=(-1, -0.1, 0.1), **_LOOSE),
                 leg_L=dict(thigh=(0.04, -1, 0.46), shin=(0.0, -1, 0.26), toes=(0.10, 0.30, 1)), leg_R=dict(thigh=(0.05, -1, -0.26), shin=(0.02, -0.86, -0.62), toes=(0.10, -0.62, 1)), rest="feet"),
    "run": dict(hips=(10, 0, -12), chest=(6, 0, 20), head=(-12, 0, -8),
                arm_L=dict(upper=(0.25, -1, -0.95), fore=(0.05, -0.55, 0.85), palm=(-1, 0, 0), **_FIST), arm_R=dict(upper=(0.22, -1, 0.45), fore=(-0.35, 0.35, 1), palm=(-1, 0, 0), **_FIST),
                leg_L=dict(thigh=(0.03, -0.62, 1), shin=(0.0, -1, -0.32), toes=(0.05, -0.05, 1)), leg_R=dict(thigh=(0.05, -1, -0.38), shin=(0.02, -0.40, -1), toes=(0.05, -1, -0.2)), rest="feet"),
    "sit": dict(hips=(-6, 0, 0), chest=(8, 0, 0), head=(4, 0, 0),
                arm_L=dict(upper=(0.18, -1, 0.22), fore=(-0.10, -0.45, 1), palm=(-0.3, -1, 0.0), **_LOOSE), arm_R=dict(upper=(0.18, -1, 0.22), fore=(-0.10, -0.45, 1), palm=(-0.3, -1, 0.0), **_LOOSE),
                leg_L=dict(thigh=(0.20, -0.06, 1), shin=(0.03, -1, 0.05), toes=(0.18, 0, 1)), leg_R=dict(thigh=(0.20, -0.06, 1), shin=(0.03, -1, 0.05), toes=(0.18, 0, 1)), rest="seat"),
    "sit on the edge": dict(hips=(-10, 0, 0), chest=(9, 0, 6), head=(-6, 0, -20),
                            arm_R=dict(upper=(0.26, -1, -0.02), fore=(-0.52, 0.02, 1), palm=(-0.25, -1, 0.1), hand=(-0.62, -0.10, 0.9), fingers=(0.10, 0.22, 0.26, 0.30, 0.34)), arm_L=dict(upper=(0.18, -1, 0.30), fore=(-0.10, 0.02, 1), palm=(-0.45, 0.9, 0.1), hand=(-0.25, 0.05, 1), fingers=(0.30, 0.42, 0.45, 0.48, 0.5)),
                            leg_R=dict(thigh=(0.02, -0.50, 1), shin=(-0.12, -1, 0.10), toes=(-0.15, -0.50, 1)), leg_L=dict(thigh=(0.60, -0.24, 0.86), shin=(-0.24, -1, -0.34), toes=(-0.1, -1, 0.25)), rest="seat"),
    "flying kick": dict(hips=(-26, 6, 14), chest=(12, -4, -8), head=(12, 0, -4),
                        arm_L=dict(upper=(1, -0.30, -0.12), fore=(0.86, -0.42, 0.36), palm=(0.1, -1, -0.1), **_FIST), arm_R=dict(upper=(0.42, -1, -0.30), fore=(0.18, -1, 0.14), palm=(-1, 0, 0.1), **_LOOSE),
                        leg_R=dict(thigh=(0.06, 0.16, 1), shin=(0.02, 0.02, 1), toes=(0.10, 1, 0.12), sole=(0.05, -0.1, 1)), leg_L=dict(thigh=(0.10, -1, 0.10), shin=(-0.14, -0.86, -0.62), toes=(0.05, -1, 0.35)), rest="nothing"),
    "ride": dict(hips=(4, 0, 0), chest=(14, 0, 4), head=(-10, 0, 44),
                 arm_L=dict(upper=(0.16, -1, 0.42), fore=(-0.22, -0.62, 1), palm=(-0.4, -1, 0.0), **_FIST), arm_R=dict(upper=(0.16, -1, 0.42), fore=(-0.22, -0.62, 1), palm=(-0.4, -1, 0.0), **_FIST),
                 leg_L=dict(thigh=(0.62, -0.22, 1), shin=(0.10, -1, -0.34), toes=(0.35, -0.25, 1)), leg_R=dict(thigh=(0.62, -0.22, 1), shin=(0.10, -1, -0.34), toes=(0.35, -0.25, 1)), rest="seat"),
}


def _rolled(W, R, P, J):
    """The motions of several bones mixed for every point (W: points x bones) without shrinking where a joint bends: elbows, knees and seat keep
    their thickness. R, P: turn and new place of each bone, J: its old place. Gives a turn and a shift for every point."""
    m = R.transpose(0, 2, 1).reshape(-1, 9)  # to quaternions, whichever part is largest first
    xx, xy, xz, yx, yy, yz, zx, zy, zz = m.T
    four = np.stack([
        np.stack([1 + xx + yy + zz, yz - zy, zx - xz, xy - yx], 1), np.stack([yz - zy, 1 + xx - yy - zz, xy + yx, zx + xz], 1),
        np.stack([zx - xz, xy + yx, 1 - xx + yy - zz, yz + zy], 1), np.stack([xy - yx, zx + xz, yz + zy, 1 - xx - yy + zz], 1)], 1)
    q = four[np.arange(len(R)), np.argmax(np.stack([four[:, i, i] for i in range(4)], 1), 1)]
    q = q / np.linalg.norm(q, axis=1, keepdims=True)
    t = P - np.einsum("kij,kj->ki", R, J)
    d = 0.5 * np.concatenate([-(t * q[:, 1:]).sum(1, keepdims=True), t * q[:, :1] + np.cross(t, q[:, 1:])], 1)
    w = W * np.where(q[W.argmax(1)] @ q.T < 0, -1.0, 1.0)
    a, b = w @ q, w @ d
    n = np.linalg.norm(a, axis=1, keepdims=True)
    a, b = a / n, b / n
    s, v = a[:, :1], a[:, 1:]
    shift = 2 * (s * b[:, 1:] - b[:, :1] * v + np.cross(v, b[:, 1:]))
    x, y, z = v.T
    o = np.zeros(len(a))
    k = np.stack([np.stack([o, -z, y], 1), np.stack([z, o, -x], 1), np.stack([-y, x, o], 1)], 1)
    return np.eye(3) + 2 * (s[:, :, None] * k + k @ k), shift


class _Body:
    """One person's body in centimetres, y up, looking to z: a smooth shell to dress, the arms, hands and lower legs that show, joints."""

    def __init__(self, sex="man", age=30, looks="mixed", height=178, build=0.0, muscle=0.0, fine=0.35):
        b = self.b = _shapes("body")
        self.turn_of = None
        names = {str(n): i for i, n in enumerate(b["way_names"])}
        s = "female" if sex.lower() in ("woman", "female", "lady", "girl") else "male"
        old = float(np.clip((max(age, 25) - 25) / 65, 0, 1))
        kind = np.maximum(np.array(_LOOKS[_LIKE.get(looks.lower(), looks.lower())]), 0)
        three = lambda x: (("min", max(0.0, -x)), ("average", 1 - min(1.0, abs(x))), ("max", max(0.0, x)))
        w = np.zeros(len(names))
        for a, part in (("young", 1 - old), ("old", old)):
            for r, k in zip(("asian", "caucasian", "african"), kind / kind.sum()):
                w[names["%s-%s-%s" % (r, s, a)]] += part * k
            for mu, x in three(float(np.clip(muscle, -1, 1))):
                for we, y in three(float(np.clip(build, -1, 1))):
                    w[names["%s-%s-%smuscle-%sweight" % (s, a, mu, we)]] += part * x * y
            w[names["%s-%s-ideal" % (s, a)]] += part * fine
        tall = lambda w: ((b["eyes"] + np.tensordot(w, b["eyes_ways"], 1))[:, 1].mean() - (b["v"][:, 1] + b["ways"][:, :, 1].T @ w)[b["f_legs"]].min()) * 10 / 0.936
        now, more = tall(w), w.copy()
        way = "max" if height > now else "min"
        for a, part in (("young", 1 - old), ("old", old)):
            more[names["%s-%s-%sheight" % (s, a, way)]] += part
        far = tall(more)
        w = w + (more - w) * np.clip((height - now) / (far - now), 0, 0.85)
        grow = height / tall(w)
        self.v = (b["v"] + np.tensordot(w, b["ways"], 1)) * 10 * grow
        self.joint = (b["joint"] + np.tensordot(w, b["joint_ways"], 1)) * 10 * grow
        self.eyes = (b["eyes"] + np.tensordot(w, b["eyes_ways"], 1)) * 10 * grow
        floor = self.v[b["f_legs"]][..., 1].min()
        for a in (self.v, self.joint, self.eyes):
            a[..., 1] -= floor
        self.height, self.sex = height, s
        self.names = [str(n) for n in b["bones"]]
        self.at = {n: i for i, n in enumerate(self.names)}
        self.weight = b["weight"].astype(float) / np.maximum(b["weight"].sum(1, keepdims=True), 1)
        self.head_of = lambda n: self.joint[self.at[n], 0]

    def pose(self, p):
        """Turns and places of every bone for one pose. Said in the person's own directions."""
        J, at = self.joint[:, 0], self.at
        R = np.tile(np.eye(3), (len(self.names), 1, 1))
        hips = _lean(*p.get("hips", (0, 0, 0)))
        chest = _lean(*p.get("chest", (0, 0, 0))) @ hips
        head = _lean(*p.get("head", (0, 0, 0))) @ chest
        R[at["root"]] = hips
        for n, t in zip(("spine05", "spine04", "spine03", "spine02", "spine01"), (0.08, 0.25, 0.50, 0.78, 1.0)):
            R[at[n]] = _part_way(hips, chest, t)
        for n, t in zip(("neck01", "neck02", "neck03", "head"), (0.18, 0.42, 0.68, 1.0)):
            R[at[n]] = _part_way(chest, head, t)
        self.chest, self.hips, self.head = chest, hips, head
        for s, sign in (("L", 1), ("R", -1)):
            out = np.array([sign, 1, 1.0])
            mine = lambda v: _unit(np.asarray(v, float) * out)
            q = p["arm_" + s]
            J1, J2, J3 = J[at["upperarm01." + s]], J[at["lowerarm01." + s]], J[at["wrist." + s]]
            a0, f0 = _unit(J2 - J1), _unit(J3 - J2)
            hinge0 = _unit(np.cross(a0, f0))
            a, f = mine(q["upper"]), mine(q["fore"])
            free = _swing(a0, a) @ chest if "upper" not in q else _swing(chest @ a0, a) @ chest
            bend = np.cross(a, f)
            k = _ease(np.linalg.norm(bend), 0.06, 0.30)
            hinge = _unit(bend * k / max(np.linalg.norm(bend), 1e-6) + (free @ hinge0) * (1 - k))
            up = _axes(a, hinge) @ _axes(a0, hinge0).T
            fo = _axes(f, hinge) @ _axes(f0, hinge0).T
            # the hand: which way the fingers point and what the palm looks at
            mid = J[at["finger3-1." + s]]
            h0 = _unit(mid - J3)
            p0 = _unit(np.cross(J[at["finger2-1." + s]] - J3, J[at["finger5-1." + s]] - J3)) * sign
            tips = self.joint[at["finger3-3." + s], 1] - mid
            p0 = p0 if p0 @ tips > 0 else -p0
            h = mine(q["hand"]) if "hand" in q else _unit(f + 0.0)
            if "palm" in q:
                ha = _axes(h, mine(q["palm"])) @ _axes(h0, p0).T
                ha = _part_way(fo, ha, 1.0)
            else:
                ha = _swing(fo @ h0, h) @ fo
            twist = _swing(ha @ f0, f) @ ha  # the hand's own turn about the forearm
            girdle = chest @ _spin((0, 1, 0), q.get("back", 0) * sign) @ _spin((0, 0, 1), q.get("lift", 0) * sign) @ chest.T  # the shoulder drawn up (degrees) or back
            R[at["clavicle." + s]] = girdle @ _part_way(chest, up, 0.16 + 0.14 * _ease(a[1], -0.3, 0.8))
            R[at["shoulder01." + s]] = _part_way(chest, up, 0.45)
            R[at["upperarm01." + s]] = _part_way(free, up, 0.5)
            R[at["upperarm02." + s]] = up
            R[at["lowerarm01." + s]] = _part_way(fo, twist, 0.30)
            R[at["lowerarm02." + s]] = _part_way(fo, twist, 0.72)
            R[at["wrist." + s]] = ha
            for i in (1, 2, 3, 4):
                R[at["metacarpal%d.%s" % (i, s)]] = ha
            shut, wide = q.get("fingers", (0.25, 0.3, 0.35, 0.4, 0.45)), q.get("spread", 0.15)
            for i in range(1, 6):
                n1, n3 = J[at["finger%d-1.%s" % (i, s)]], self.joint[at["finger%d-3.%s" % (i, s)], 1]
                along = _unit(n3 - n1)
                if i == 1:
                    axis = _unit(np.cross(along, p0 * 0.75 + _unit(J[at["finger5-1." + s]] - n1) * 0.65))
                    bends = (22, 34, 48)
                else:
                    axis = _unit(np.cross(along, p0))
                    bends = (74, 92, 58)
                aside = _spin(p0, (0, 0, -9, -1, 6, 14)[i] * (wide - 0.1) * sign * (-1 if p0 @ np.cross(h0, J[at["finger2-1." + s]] - J3) > 0 else 1))
                total = 0
                for j in range(3):
                    total += bends[j] * (shut[i - 1] if np.isscalar(shut[i - 1]) else shut[i - 1][j])  # or each joint on its own: a hook, a pinch
                    R[at["finger%d-%d.%s" % (i, j + 1, s)]] = ha @ aside @ _spin(axis, total)
            q = p["leg_" + s]
            H, K, A = J[at["upperleg01." + s]], J[at["lowerleg01." + s]], J[at["foot." + s]]
            t0, s0 = _unit(K - H), _unit(A - K)
            t, sh, toes = mine(q["thigh"]), mine(q["shin"]), mine(q.get("toes", (0.15, 0, 1)))
            ahead0 = _unit(np.array([0.12 * sign, 0, 1.0]))
            bent, over = t - sh * (t @ sh), t * (t @ sh) - sh  # a knee points where the shin does not go: the front of the shin, the front of the thigh
            k = _ease(np.linalg.norm(bent), 0.12, 0.40)
            plain = _unit(toes * np.array([1, 0, 1.0]) + np.array([0, 0, 1e-3]))
            if abs(t @ plain) > 0.8:
                plain = _swing(np.array([0, -1.0, 0]), t) @ plain
            knee, front = (_unit(q_) * k + _unit(plain) * (1 - k) if np.linalg.norm(q_) > 1e-6 else plain for q_ in (bent, over))
            th = _axes(t, front) @ _axes(t0, ahead0).T
            sn = _axes(sh, knee) @ _axes(s0, ahead0).T
            f1 = _unit(self.joint[at["toe1-1." + s], 1] * np.array([1, 0, 1]) + J[at["toe1-1." + s]] * 0 - A * np.array([1, 0, 1]))
            level = q.get("sole")  # what the sole looks at; else flat under the toes' direction, and with pointed toes the instep on the knee's side
            steep = _ease(abs(toes[1]), 0.5, 0.85)
            instep = np.array([0, 1.0, 0]) * (1 - steep) + (knee * 0.7 - sh) * steep if level is None else -np.asarray(mine(level))
            fo_ = _axes(toes, instep) @ _axes(f1, (0, 1, 0)).T
            still = _swing(hips @ t0, t) @ hips
            R[at["pelvis." + s]] = _part_way(hips, th, 0.12)
            R[at["upperleg01." + s]] = _part_way(still, th, 0.5)
            R[at["upperleg02." + s]] = th
            R[at["lowerleg01." + s]] = _part_way(sn, _swing(fo_ @ s0, sh) @ fo_, 0.10)
            R[at["lowerleg02." + s]] = _part_way(sn, _swing(fo_ @ s0, sh) @ fo_, 0.45)
            R[at["foot." + s]] = fo_
            R[at["toe1-1." + s]] = fo_ @ _spin((1, 0, 0), -q.get("toe", 0))
        P = np.zeros_like(J)
        P[0] = J[0]
        for i in range(1, len(J)):
            up = int(self.b["parent"][i])
            P[i] = P[up] + R[up] @ (J[i] - J[up])
        return R, P

    def between(self, a, b, t):
        """The pose that is t of the way from pose a to pose b. Every joint turns from what it was to what it will be, so none turns further than a joint can.
        The arms go first and the legs last, or a hand on its way to the lap would pass through the thigh that comes up."""
        if self.turn_of is None:
            limb = lambda *words: np.array([any(n.startswith(w) for w in words) for n in self.names])
            self.turn_of = np.where(limb("clavicle", "shoulder", "upperarm", "lowerarm", "wrist", "finger", "metacarpal"), 1, np.where(limb("upperleg", "lowerleg", "foot", "toe"), 2, 0))
        when = np.array([t, min(1.0, t / 0.6), max(0.0, (t - 0.3) / 0.7)])[self.turn_of]
        J, R, P = self.joint[:, 0], np.zeros_like(a[0]), np.zeros((len(a[0]), 3))
        R[0], P[0] = _part_way(a[0][0], b[0][0], when[0]), a[1][0] * (1 - t) + b[1][0] * t
        for i in range(1, len(J)):
            up = int(self.b["parent"][i])
            R[i] = R[up] @ _part_way(a[0][up].T @ a[0][i], b[0][up].T @ b[0][i], when[i])
            P[i] = P[up] + R[up] @ (J[i] - J[up])
        return R, P

    def move(self, points, bones, weights, RP):
        """Points that hang on bones, brought into a pose."""
        W = np.zeros((len(points), len(self.names)))
        np.add.at(W, (np.arange(len(points))[:, None], bones), weights)
        turn, shift = _rolled(W, RP[0], RP[1], self.joint[:, 0])
        return np.einsum("nij,nj->ni", turn, points) + shift

    def posed(self, RP):
        return self.move(self.v, self.b["bone"], self.weight, RP)


def _reach(body, p, **hands):
    """Bends the arms so that the hands come to where they are wanted. hands: L or R = dict(at=(x, y, z), by="wrist", elbow=(x, y, z)): the place in
    centimetres in the posed body's own measure, what is to be there (the wrist or the tip of a bone like "finger2-3"), and where the elbow points."""
    p = dict(p, **{"arm_" + s: dict(p["arm_" + s]) for s in hands})
    J, at = body.joint, body.at
    for _ in range(7):
        R, P = body.pose(p)
        for s, q in hands.items():
            sign = 1 if s == "L" else -1
            a, e, w = (at[n + "." + s] for n in ("upperarm01", "lowerarm01", "wrist"))
            l1, l2 = np.linalg.norm(J[e, 0] - J[a, 0]), np.linalg.norm(J[w, 0] - J[e, 0])
            by = q.get("by", "wrist")
            i = at[by + "." + s]
            now = P[i] if by == "wrist" else R[i] @ (J[i, 1] - J[i, 0]) + P[i]
            d = P[w] + np.asarray(q["at"], float) - now - P[a]
            far = float(np.clip(np.linalg.norm(d), abs(l1 - l2) + 3, (l1 + l2) * 0.995))
            d = _unit(d)
            hint = np.asarray(q.get("elbow", (0.5, -1, -0.4)), float) * np.array([sign, 1, 1])
            hint = _unit(hint - d * (hint @ d))
            c = float(np.clip((l1 ** 2 + far ** 2 - l2 ** 2) / (2 * l1 * far), -1, 1))
            elbow = d * l1 * c + hint * l1 * math.sqrt(1 - c * c)
            out = np.array([sign, 1, 1.0])
            p["arm_" + s]["upper"], p["arm_" + s]["fore"] = tuple(_unit(elbow) * out), tuple(_unit(d * far - elbow) * out)
    return p


# ---- a pose and a camera taken over from a picture ----

_BODY_MARKS = {  # places one can point at in a picture: the bone they move with, and where they are on someone 178 cm tall who stands (None: its joint)
    "crown": ("head", (0, 178.0, 1.0)), "chin": ("head", (0, 156.5, 11.5)), "nose": ("head", (0, 163.6, 14.6)), "left ear": ("head", (7.4, 166.0, 1.0)), "right ear": ("head", (-7.4, 166.0, 1.0)),
    "neck": ("neck01", None), "nape": ("neck01", (0, 153.0, -5.0)), "belly": ("spine05", (0, 104.0, 10.5)), "back": ("spine02", (0, 128.0, -11.0)), "crotch": ("root", (0, 82.0, 1.0)), "seat": ("root", (0, 86.0, -12.0)),
    "shoulder": ("upperarm01", None), "elbow": ("lowerarm01", None), "wrist": ("wrist", None), "fingertip": ("finger3-3", "end"), "knuckles": ("finger3-1", None),
    "hip": ("upperleg01", None), "knee": ("lowerleg01", None), "kneecap": ("lowerleg01", (0, 0.0, 6.0)), "ankle": ("foot", None), "toe": ("foot", (1.6, None, 21.0)), "heel": ("foot", (-0.4, None, -7.0)),
    "outer ball": ("foot", (6.6, None, 11.0)), "inner ball": ("foot", (-3.6, None, 13.0))}


def _mark_on(body, name):
    """The bone and the place on the standing body of something like "left knee"."""
    side, _, what = name.partition(" ")
    if side not in ("left", "right") or name in _BODY_MARKS:
        side, what = "", name
    bone, at = _BODY_MARKS[what]
    s, sign = {"left": (".L", 1), "right": (".R", -1), "": ("", 1)}[side]
    i = body.at[bone + s]
    J = body.joint[i, 0]
    k = body.v[:, 1].max() / 178.0
    if at is None:
        return i, J
    if at == "end":
        return i, body.joint[i, 1]
    if bone == "foot":  # from the ankle: outwards, on the ground, ahead
        return i, np.array([J[0] + at[0] * sign * k, 0.0, J[2] + at[2] * k])
    if bone == "lowerleg01":
        return i, J + np.array(at, float) * k
    return i, np.array(at, float) * k


def _like_picture(body, marks, size, start="stand", lens=35.0, seen=(0.0, 0.0), far=300.0, sure=None, loose=1.0, turns=60):
    """Finds the pose and the camera of a picture from places marked in it. marks: {"left knee": (x, y), "chin": (x, y), ...} in the picture's own pixels, the
    more the better, size: its width and height. start: the pose in _POSES that comes closest. lens: millimetres on a picture 36 mm high. seen: from where, roughly:
    degrees round the person (0 from in front, 90 from the person's left) and how high above. far: roughly how far off, centimetres. sure: how sure of a mark (1 is usual).
    Gives the pose, the camera (where, looking up / aside / rolled in degrees, lens; in the body's own measure), and how far each mark is off, in parts of the height."""
    D, (W, H) = (_POSES[start] if isinstance(start, str) else start), size
    names = [n for n in marks]
    where = [_mark_on(body, n) for n in names]
    want = np.array([marks[n] for n in names], float) / H * 648
    trust = np.array([(sure or {}).get(n, 1.0) for n in names]) * 2.0
    W, H = W / H * 648, 648.0
    limbs = [(a, b) for a, parts in (("arm_L", ("upper", "fore")), ("arm_R", ("upper", "fore")), ("leg_L", ("thigh", "shin", "toes")), ("leg_R", ("thigh", "shin", "toes"))) for b in parts]
    base = [_unit(np.array(D[a][b], float)) for a, b in limbs]
    frame = [np.linalg.svd(b[None])[2][1:] for b in base]
    lean = np.array([*D["hips"], *D["chest"], *D["head"]], float)
    round_, above = np.radians(seen)
    mid = np.array([0, body.v[:, 1].max() * 0.55, 0])
    x0 = np.zeros(16 + 2 * len(limbs))
    x0[:3] = (mid + far * np.array([math.sin(round_) * math.cos(above), math.sin(above), math.cos(round_) * math.cos(above)])) / 100
    x0[3], x0[4] = -above, -round_

    def made(x):
        p = {k: (dict(v) if isinstance(v, dict) else v) for k, v in D.items()}
        a = lean + x[7:16] * 20
        p["hips"], p["chest"], p["head"] = tuple(a[:3]), tuple(a[3:6]), tuple(a[6:9])
        for i, (l, b) in enumerate(limbs):
            p[l][b] = tuple(_unit(base[i] + x[16 + 2 * i:18 + 2 * i] @ frame[i]))
        return p

    def places(x):
        R, P = body.pose(made(x))
        q = np.array([R[i] @ (a - body.joint[i, 0]) + P[i] for i, a in where])
        up_, side_, roll = x[3:6]
        f = lens / 36 * H * math.exp(x[6])
        ahead = np.array([math.sin(side_) * math.cos(up_), math.sin(up_), -math.cos(side_) * math.cos(up_)])
        right = _unit(np.cross(ahead, [0, 1.0, 0]))
        up = np.cross(right, ahead)
        right, up = right * math.cos(roll) + up * math.sin(roll), up * math.cos(roll) - right * math.sin(roll)
        d = q - x[:3] * 100
        z = np.maximum(d @ ahead, 3.0)
        return np.stack([W / 2 + f * (d @ right) / z, H / 2 - f * (d @ up) / z], 1)

    stiff = np.r_[[0, 0, 0, 0, 0, 1.0, 120.0], np.full(9, 3.6), np.full(2 * len(limbs), 4.8)] / loose
    miss = lambda x: np.r_[((places(x) - want) * trust[:, None]).ravel(), (x - x0) * stiff]
    x, lam = x0.copy(), 1e-2
    for camera_only in (True, False):  # first the camera is brought round, then the body follows
        free = np.arange(len(x)) < (6 if camera_only else len(x))
        r = miss(x)
        e = r @ r
        for _ in range(turns):
            K = np.zeros((len(r), len(x)))
            for i in np.where(free)[0]:
                y = x.copy()
                y[i] += 1e-4
                K[:, i] = (miss(y) - r) / 1e-4
            K = K[:, free]
            for _ in range(8):
                step = np.linalg.solve(K.T @ K + lam * np.diag((K * K).sum(0) + 1e-6), -K.T @ r)
                step *= min(1.0, 0.35 / max(np.abs(step).max(), 1e-9))
                y = x.copy()
                y[free] += step
                n = miss(y)
                if n @ n < e:
                    break
                lam *= 4
            else:
                break
            gain, x, r, e, lam = e - n @ n, y, n, n @ n, lam / 3
            if gain < 1e-4 * e:
                break
    off = np.linalg.norm(places(x) - want, axis=1) / 648
    return made(x), dict(at=tuple(x[:3] * 100), look=tuple(np.degrees(x[3:6])), lens=lens * math.exp(x[6])), dict(zip(names, off))


# ---- clothes: cut flat like real ones, sewn, put on, and left to hang and fold ----

_DRESSING = dict(hips=(0, 0, 0), chest=(0, 0, 0), head=(0, 0, 0), rest="feet",
                 arm_L=dict(upper=(0.93, -0.37, 0.0), fore=(0.93, -0.37, 0.0), palm=(0.0, -0.2, -1), fingers=(0.1,) * 5), arm_R=dict(upper=(0.93, -0.37, 0.0), fore=(0.93, -0.37, 0.0), palm=(0.0, -0.2, -1), fingers=(0.1,) * 5),
                 leg_L=dict(thigh=(0.24, -1, 0.0), shin=(0.24, -1, 0.0), toes=(0.2, 0, 1)), leg_R=dict(thigh=(0.24, -1, 0.0), shin=(0.24, -1, 0.0), toes=(0.2, 0, 1)))


def _line(points, n):
    """A line through a few points, cut into n equal steps. A third number in a point rounds the corner there."""
    p = np.asarray(points, float)
    s = np.r_[0, np.cumsum(np.linalg.norm(np.diff(p, axis=0), axis=1))]
    t = np.linspace(0, s[-1], n + 1)
    return np.stack([np.interp(t, s, p[:, i]) for i in range(p.shape[1])], 1)


def _through(points, steps=40):
    """A smooth curve through a few points."""
    p = np.asarray(points, float)
    q = np.concatenate([2 * p[:1] - p[1:2], p, 2 * p[-1:] - p[-2:-1]])
    out = []
    for i in range(1, len(q) - 2):
        t = np.linspace(0, 1, steps, endpoint=False)[:, None]
        a, b, c, d = q[i - 1], q[i], q[i + 1], q[i + 2]
        out.append(0.5 * (2 * b + (c - a) * t + (2 * a - 5 * b + 4 * c - d) * t ** 2 + (3 * b - a - 3 * c + d) * t ** 3))
    return np.concatenate(out + [p[-1:]])


def _net(low, high, left, right):
    """A net of points between four lines. low and high run left to right, left and right run low to high."""
    s, t = np.linspace(0, 1, len(low))[None, :, None], np.linspace(0, 1, len(left))[:, None, None]
    return (1 - t) * low[None] + t * high[None] + (1 - s) * left[:, None] + s * right[:, None] - ((1 - s) * (1 - t) * low[0] + s * (1 - t) * low[-1] + (1 - s) * t * high[0] + s * t * high[-1])


class _Cut:
    """A garment laid flat on a table: nets of points for the front and the back, sewn where they lie on a seam."""

    def __init__(self):
        self.p, self.f, self.part, self.parts, self.at, self.n = [], [], [], [], [], 0
        self.hold = self.pins = self.drawn = self.map = self.wide = self.side = self.stiff = None

    def add(self, net, layer, part, sewn=""):
        """sewn: which edges of this net join front and back, of l(eft) r(ight) b(ottom) t(op)."""
        m, n = net.shape[:2]
        z = np.full((m, n), float(layer))
        for e in sewn:
            z[{"l": (slice(None), 0), "r": (slice(None), -1), "b": (0, slice(None)), "t": (-1, slice(None))}[e]] = 0
        i = np.arange(m * n).reshape(m, n) + self.n
        q = np.stack([i[:-1, :-1], i[:-1, 1:], i[1:, 1:], i[1:, :-1]], -1).reshape(-1, 4)
        self.p.append(np.concatenate([net, z[..., None]], -1).reshape(-1, 3))
        self.f.append(q if layer > 0 else q[:, ::-1])
        if part not in self.parts:
            self.parts.append(part)
        self.part.append(np.full(len(q), self.parts.index(part)))
        self.n += m * n

    def solid(self, net, layer, part):
        """A net that is cut round, not flat. Its rows run upwards."""
        m, n = net.shape[:2]
        i = np.arange(m * n).reshape(m, n) + self.n
        q = np.stack([i[:-1, :-1], i[:-1, 1:], i[1:, 1:], i[1:, :-1]], -1).reshape(-1, 4)
        across = np.concatenate([np.zeros((m, 1)), np.cumsum(np.linalg.norm(np.diff(net, axis=1), axis=2), 1)], 1)
        if part.endswith(" R"):  # the right half lies the other way round
            across = across[:, -1:] - across
        self.at.append(np.stack([across, np.full((m, n), float(layer)), np.repeat(across.max(1, keepdims=True), n, 1)], -1).reshape(-1, 3))
        self.p.append(net.reshape(-1, 3))
        self.f.append(q if layer > 0 else q[:, ::-1])
        if part not in self.parts:
            self.parts.append(part)
        self.part.append(np.full(len(q), self.parts.index(part)))
        self.n += m * n

    def sew(self, solid=False):
        p, f = np.concatenate(self.p), np.concatenate(self.f)
        _, first, back = np.unique(np.round(p, 3), axis=0, return_index=True, return_inverse=True)
        self.flat, self.faces, self.part = p[first], back.reshape(-1)[f], np.concatenate(self.part)
        self.seam = None if solid else self.flat[:, 2] == 0
        if solid:
            self.at = np.concatenate(self.at)[first]
        return self


def _nearest(q, lines):
    """How far points are from the nearest of some lines, and how far along it."""
    best = np.full((len(q), 2), 99.0)
    for line in lines:
        a, b = np.asarray(line)[:-1], np.asarray(line)[1:]
        d = b - a
        long = np.linalg.norm(d, axis=1)
        start = np.r_[0, np.cumsum(long)][:-1]
        for i in range(len(a)):
            w = q - a[i]
            t = (w @ d[i] / max(long[i] ** 2, 1e-9)).clip(0, 1)
            far = np.linalg.norm(w - t[:, None] * d[i], axis=1)
            k = far < best[:, 0]
            best[k] = np.stack([far[k], start[i] + t[k] * long[i]], 1)
    return best


def _round_of(q):
    """How long a tape is around points on a plane."""
    a = np.linspace(0, 2 * np.pi, 120, endpoint=False)
    return float((q @ np.stack([np.cos(a), np.sin(a)])).max(0).sum() * (a[1] - a[0])) if len(q) > 2 else 0.0


def _tape(p, at, tall=1.6, keep=None):
    """How long a tape is around the points near one height."""
    return _round_of(p[(np.abs(p[:, 1] - at) < tall) & (True if keep is None else keep)][:, [0, 2]])


class _Fit:
    """The body standing ready to be dressed, and the measures a tailor takes."""

    def __init__(self, body):
        self.body = b = body
        self.RP = R, P = b.pose(_DRESSING)
        self.v = b.posed(self.RP)
        self.low = low = self.v[b.b["f_legs"]][..., 1].min()
        self.v = self.v - [0, low, 0]
        at = lambda n: P[b.at[n]] - [0, low, 0]
        self.shoulder, self.elbow, self.wrist = at("upperarm01.L"), at("lowerarm01.L"), at("wrist.L")
        self.hip, self.knee, self.ankle, self.neck = at("upperleg01.L"), at("lowerleg01.L"), at("foot.L"), at("neck01")
        shell = np.unique(b.b["f_shell"])
        bones = b.b["bone"][:, 0]
        torso = np.isin(bones, [b.at[n] for n in ("root", "spine05", "spine04", "spine03", "spine02", "spine01", "pelvis.L", "pelvis.R", "upperleg01.L", "upperleg01.R", "clavicle.L", "clavicle.R")])
        here = np.zeros(len(self.v), bool)
        here[shell] = True
        self.torso = here & torso
        ys = np.arange(self.hip[1] - 4, self.shoulder[1] - 6, 1.0)
        g = np.array([_tape(self.v, y, 1.8, self.torso) for y in ys])
        self.chest = g[ys > self.shoulder[1] - 24].max()
        w = (ys > self.hip[1] + 8) & (ys < self.shoulder[1] - 22)
        self.waist_at, self.waist = ys[w][g[w].argmin()], g[w].min()
        self.seat = g[ys < self.hip[1] + 6].max()
        arm = here & np.isin(bones, [b.at[n] for n in ("upperarm01.L", "upperarm02.L")])
        q = self.v[arm] - self.shoulder
        d = _unit(self.elbow - self.shoulder)
        self.arm_thick = 2 * np.percentile(np.linalg.norm(q - (q @ d)[:, None] * d, axis=1), 80)
        front = self.v[here & (np.abs(self.v[:, 0]) < 1.0)]
        self.crotch = front[front[:, 1] < self.hip[1] + 5][:, 1].min()
        # round the arm, every centimetre from the shoulder joint outwards, and round the neck where a collar lies
        k = here & (self.v[:, 0] > 0.6 * self.shoulder[0])
        d = _unit(self.elbow - self.shoulder)
        q = self.v[k] - self.shoulder
        s = q @ d
        q = np.stack([q @ _unit(np.cross(d, [0, 0, 1.0])), q[:, 2]], 1)
        near = np.linalg.norm(q, axis=1) < 11 * b.height / 178
        self.arm_steps = np.arange(5.0, np.linalg.norm(self.elbow - self.shoulder) - 1, 1.0) * b.height / 178
        self.arm_round = np.array([_round_of(q[near & (np.abs(s - a) < 1.8)]) for a in self.arm_steps])
        self.armhole = self.arm_round[:3].max()
        # and round the forearm, from the wrist joint back towards the elbow
        d = _unit(self.wrist - self.elbow)
        q = self.v[k] - self.wrist
        s = q @ d
        q = np.stack([q @ _unit(np.cross(d, [0, 0, 1.0])), q[:, 2]], 1)
        near = np.linalg.norm(q, axis=1) < 9 * b.height / 178
        self.fore_steps = np.arange(-14.0, 0.5, 1.0) * b.height / 178
        self.fore_round = np.array([_round_of(q[near & (np.abs(s - a) < 1.2)]) for a in self.fore_steps])
        self.neck_round = _tape(self.v, self.neck[1] + 3.0, 1.6, here & (np.abs(self.v[:, 0]) < 10))


def _shirt(fit, sleeve=3.0, long=0.0, loose=16.0, arm=21.0, cuff=8.6, end=12.5, rib=6.5, hem_rib=6.5, neck=(8.6, 8.5, 2.0), collar=2.2, size=1.2, drop=4.0, grip=0.86, blouse=0.0, snug=1.45, yoke=False):
    """A top laid flat, in centimetres: T-shirt, sweatshirt, pullover, jacket.
    sleeve: how far it reaches past the wrist (less than 0: short of it). loose: how much wider than the chest. arm: height of the sleeve
    at the body, end: just above the cuff, cuff: the cuff itself. rib, hem_rib: how broad the ribbed bands are, grip: how long the lower one is beside the hips,
    blouse: how much higher than its cloth is long it is worn, so that the cloth hangs over it. neck: half as wide, how deep in front, behind. snug: how long the seam round the neck is at least, in parts of the neck's own round: a hood may lie closer.
    yoke: the seam behind the neck stays where it was put on, as after a tug at the collar: else an arm that reaches across drags all of it along.
    "all round": its front lies close to the throat as well, for tops with a hood, whose weight draws it back there."""
    c = _Cut()
    W = (fit.chest + loose) / 2
    # no garment is cut narrower than the one it is for: round the arm where it leaves the body, round the arm at the end of a short sleeve, round the neck
    air = 2 * math.pi * 0.5
    arm = max(arm, (fit.armhole + air) / 2)
    if sleeve < -8 and cuff >= end:
        end = max(end, (np.interp(np.linalg.norm(fit.wrist - fit.shoulder) + sleeve, fit.arm_steps, fit.arm_round) + air) / 2)
    hw, front, back = neck
    ring = lambda a, f: math.pi * math.sqrt((a * a + f * f) / 2) + 2.1 * a  # half a ring in front, nearly straight behind
    # the seam runs round the foot of the neck, which is up to half as long again as the neck itself; the edge of the collar must still go round the neck
    more = max(0.0, (fit.neck_round * snug - ring(hw, front)) / 4.1, (fit.neck_round + 2.0 - ring(hw - collar, front - collar)) / 4.1)
    neck = (hw + more * 0.7, front + more, back)
    d = _unit((fit.wrist - fit.shoulder)[:2])  # the way the arm goes on the table
    down = np.array([d[1], -d[0]])  # from the top line of the sleeve to its under seam
    down = -down if down[1] > 0 else down
    hw, front, back = neck
    top = fit.neck[1] + 0.8
    shell = fit.v[np.unique(fit.body.b["f_shell"])]
    above = lambda x: shell[(np.abs(shell[:, 0] - x) < 1.3) & (shell[:, 1] > fit.shoulder[1] - 12)][:, 1].max()
    tip = np.array([fit.shoulder[0], above(fit.shoulder[0]) + 0.9]) + d * drop  # the end of the shoulder seam
    np_ = np.array([hw, top])  # where shoulder seam and neck meet
    # the arm hole runs from there to under the arm: as long as the arm asks for, and so deep that the sleeve is as wide as the arm where it begins
    pit = np.array([max(W / 2 * 0.97, tip[0] + 1.0), 0.0])
    pit[1] = tip[1] - math.sqrt(max(arm ** 2 - (pit[0] - tip[0]) ** 2, (0.8 * arm) ** 2))
    begin = float((pit - tip) @ d)
    narrow = (np.interp(begin, fit.arm_steps, fit.arm_round) + 2.0 * air) / 2 - (pit - tip) @ down
    if narrow > 0:
        pit[1] += narrow / down[1]
    hem = fit.crotch + 5 - long
    reach = (fit.wrist[:2] - tip) @ d
    out = reach + sleeve
    stop = tip + d * out
    inward = _unit(np.array([tip[1] - pit[1], pit[0] - tip[0]])) * [-1, 1]
    hole = _through([pit, tip + (pit - tip) * 0.62 + inward * 2.0, tip + (pit - tip) * 0.25 + inward * 1.2, tip])
    N, M = 2 * int(round(W / 2 / size)), int(round(np.linalg.norm(np.diff(hole, axis=0), axis=1).sum() / size))
    hole = _line(hole, M)
    L, H = max(4, int(round(out / size))), int(round((pit[1] - hem) / size))
    a = max(3, int(round(np.linalg.norm(tip - np_) / size)))
    flip = np.array([-1, 1.0])
    side = np.array([W / 2, hem])
    ring_line = {}
    for layer, deep in ((1, front), (-1, back)):
        low, across = _line([side * flip, side], N), _line([pit * flip, pit], N)
        edge = _line([side, pit], H)
        c.add(_net(low, across, edge * flip, edge), layer, "body", "lr")
        n = N - 2 * a
        k = np.linspace(-1, 1, n + 1)
        ring = np.stack([np.sin(k * np.pi / 2) * hw, top - deep * np.cos(k * np.pi / 2).clip(0) ** 0.85], 1)
        ring_line[layer] = ring
        seam = _line([np_, tip], a)
        high = np.concatenate([(seam * flip)[::-1][:-1], ring, seam[1:]])
        c.add(_net(across, high, hole * flip, hole), layer, "body", "")
        z = c.p[-1][:, 2]
        z[M * (N + 1) + np.arange(a + 1)] = z[M * (N + 1) + N - np.arange(a + 1)] = z[0] = z[N] = 0  # shoulder seams and arm pits
        over, under = _line([tip, stop], L), _line([pit, stop + down * end], L)
        q = _net(over, under, hole[::-1], _line([stop, stop + down * end], M))
        c.add(q[::-1], layer, "sleeve", "bt")
        c.add((q * flip)[::-1, ::-1], layer, "sleeve R", "bt")
        if collar:
            go = _unit(np.gradient(ring, axis=0))
            run_ = np.r_[0, np.cumsum(np.linalg.norm(np.diff(ring, axis=0), axis=1))]
            k_ = _ease(np.minimum(run_, run_[-1] - run_), 0.0, 1.3 * collar)[:, None]  # front and back band meet over the shoulder, at the same slant
            inner = ring + _unit(np.stack([-go[:, 1], go[:, 0]], 1) * k_ + np.stack([np.where(ring[:, 0] < 0, 0.72, -0.72), np.full(len(ring), 0.69)], 1) * (1 - k_)) * collar
            c.add(_net(ring, inner, _line([ring[0], inner[0]], 2), _line([ring[-1], inner[-1]], 2)), layer, "collar", "lr")
    c.sew()
    f = c.flat
    s = np.sign(f[:, 0])
    one = f[:, :2] * np.stack([np.where(s < 0, -1, 1), np.ones(len(f))], 1)  # both halves laid on the left one
    along, across_ = (one - tip) @ d, (one - tip) @ down
    of = lambda which: np.isin(np.arange(len(f)), np.unique(c.faces[np.isin(c.part, [i for i, n in enumerate(c.parts) if n.startswith(which)])]))
    on = of("sleeve") & ~of("body")
    c.along, c.on_sleeve = np.where(on, along, -99.0), on
    # as it is put on: a sleeve longer than the arm is pushed together, so that nothing covers the hand
    c.start = f[:, :2].copy()
    if sleeve > -1.5:
        bent = (fit.elbow[:2] - tip) @ d - 3.0  # what is too long gathers below the elbow
        al = np.maximum(along, 0)
        band = rib if rib and cuff < end else 0.0  # the band itself keeps its length and lies on the wrist
        stop_at = reach - 1.0 if band else reach + 0.6
        free = (stop_at - band - bent) / max(out - band - bent, 1e-6)
        put = np.where(al < bent, al, np.where(al < out - band, bent + (al - bent) * free, al - out + stop_at))
        c.start[on] += (put - al)[on, None] * d * np.stack([np.where(s < 0, -1, 1), np.ones(len(f))], 1)[on]
    if blouse:
        lo, hi = hem + hem_rib, pit[1] - 6.0
        y_ = f[:, 1]
        put = np.where(y_ < lo, y_ + blouse, np.where(y_ < hi, hi - (hi - y_) * (hi - lo - blouse) / (hi - lo), y_))
        c.start[~on, 1] = put[~on]
    # the bands: ribbed cloth that is shorter and draws the rest together
    r = f.copy()
    if hem_rib and grip:
        hem_tight = min(1.0, fit.seat * grip / (2 * W))
        r[:, 0] *= np.where(on, 1, 1 - (1 - hem_tight) * _ease(f[:, 1], hem + hem_rib + 0.9 * size, hem + hem_rib - 0.1 * size))
    if rib and cuff < end:
        k = _ease(along, out - rib - 0.9 * size, out - rib + 0.1 * size)
        wide = np.interp(along, [0, out], [arm, end])
        centre = end * 0.55
        rests = np.interp(along - out + min(sleeve, -1.0), fit.fore_steps, fit.fore_round) + 3.0  # ribbed cloth gives: it is as wide as the arm it lies on, and it lies half a centimetre over it
        r[on, :2] += ((across_ - centre) * (np.maximum(cuff, (rests + 0.7) / 2) / wide - 1) * k)[on, None] * down * np.stack([np.where(s < 0, -1, 1), np.ones(len(f))], 1)[on]
    r[:, 2] *= 0.4
    c.rest = r
    c.map, c.neckline = f.copy(), (hw, top - max(front, back))
    bell = {1: ring_line[1], -1: ring_line[-1]}
    line = lambda *q: _line(np.array(q, float), 24)
    sleeve_end, top_of_hem = out - (rib if rib and cuff < end else 2.0), hem + (hem_rib if hem_rib else 2.2)

    h_al, h_ac = ((hole - tip) @ d)[::-1], ((hole - tip) @ down)[::-1]  # where the sleeve is sewn on, from the top line down to the arm pit

    def marks(q):
        """Seams, hems and ribbed bands around any points of the cloth: how far away, and how far along."""
        one = np.stack([np.abs(q[:, 0]), q[:, 1]], 1)
        al, ac = (one - tip) @ d, (one - tip) @ down
        arm_ = (al > np.interp(ac, h_ac, h_al) + 0.02) & (ac < np.interp(al, [h_al[-1], out], [h_ac[-1], end]) + 0.3)  # on the sleeve: beyond its seam and above its lower edge
        seams = _nearest(one, [line(side, pit), hole, line(np_, tip), line(pit, stop + down * end)])
        rows = [np.stack([np.where(arm_, np.abs(al - sleeve_end), 99), ac], 1), np.stack([np.where(arm_, 99, np.abs(one[:, 1] - top_of_hem)), q[:, 0]], 1)]
        rows += [np.stack([np.where(q[:, 2] * layer >= 0, w, 99), a], 1) for layer in (1, -1) for w, a in [_nearest(q[:, :2], [bell[layer]]).T]] if collar else []
        rows = np.stack(rows)
        best = rows[..., 0].argmin(0)
        edges = rows[best, np.arange(len(q))]
        band = np.where(arm_, _ease(al, sleeve_end - 0.15, sleeve_end + 0.15) * bool(rib and cuff < end), _ease(-one[:, 1], -top_of_hem - 0.15, -top_of_hem + 0.15) * bool(hem_rib))
        round_ = np.where(arm_, ac, q[:, 0])
        return dict(seam=seams, edge=edges, rib=np.stack([band, round_], 1))

    c.marks, c.tip, c.way, c.down_, c.body_half = marks, tip, d, down, W / 2
    c.stiff = np.where(c.seam, 0.012, np.where((on & (along > out - rib)) | (~on & (f[:, 1] < hem + hem_rib) & bool(hem_rib)), 1.0, 0.1))
    c.grip = np.where(on & (along > out - rib), 1.0, 0.0) if rib and cuff < end else None  # a cuff is drawn over the hand and then holds on to the wrist
    if yoke:
        c.pins = np.where((f[:, 2] < 0) & (np.abs(f[:, 0]) < hw + 0.3) & (f[:, 1] > top - back - 0.3))[0]
        if yoke == "all round":
            e, n = np.unique(np.sort(np.concatenate([c.faces[:, [i, (i + 1) % 4]] for i in range(4)]), 1), axis=0, return_counts=True)
            rim = np.unique(e[n == 1])
            c.drawn = rim[(f[rim, 2] > 0) & (np.abs(f[rim, 0]) < hw - 1.0) & (f[rim, 1] > top - front - collar - 0.5)]
            c.pins = np.union1d(c.pins, c.drawn)

    return c


def _half_ring(centre, out, ahead, a, b, n, bow=1.0):
    """Half of a ring from its inner to its outer side, n equal steps. a: half as wide, b: half as deep."""
    t = np.linspace(np.pi, 0, 400)
    q = np.stack([np.cos(t) * a, np.sin(t) ** bow * b], 1)
    q = _line(q, n)
    return centre + q[:, :1] * out + q[:, 1:] * ahead


def _girth_of(a, b):
    h = ((a - b) / (a + b)) ** 2
    return math.pi * (a + b) * (1 + 3 * h / (10 + math.sqrt(4 - 3 * h)))


def _trousers(fit, long=4.0, thigh=5.0, knee=44.0, end=37.0, cuff=0.0, rib=0.0, rise=23.0, seat=5.0, size=1.3, band=3.6, deep=4.0):
    """Trousers, cut round the way a tailor does: rings round the legs, a ring round the hips, and a seam that runs under the fork from front to back.
    Everything in centimetres. long: how far they reach past the ankle. thigh, seat: how much wider than the body. knee, end: round the leg there.
    cuff, rib: round and breadth of a ribbed band at the ankle (0: none). rise: from the fork up to the front of the waistband. deep: how low the fork hangs."""
    c = _Cut()
    y, x, z = np.array([0, 1.0, 0]), np.array([1.0, 0, 0]), np.array([0, 0, 1.0])
    legs = np.isin(fit.body.b["bone"][:, 0], [fit.body.at["upperleg02.L"], fit.body.at["upperleg01.L"], fit.body.at["lowerleg01.L"], fit.body.at["lowerleg02.L"]])
    shell = np.zeros(len(fit.v), bool)
    shell[np.unique(fit.body.b["f_shell"])] = True
    t = _unit(fit.ankle - fit.hip)
    n = _unit(x - t * (x @ t))  # across the leg, outwards
    h = _unit(np.cross(n, t))
    h = h if h[2] > 0 else -h
    fork = np.array([0, fit.crotch - deep, fit.v[fit.torso & (np.abs(fit.v[:, 1] - fit.crotch) < 6)][:, 2].mean() * 0.5])
    waist = fit.crotch + rise
    L = (fit.ankle - fit.hip) @ t
    out = L + long

    # the leg itself, measured every centimetre: middle and half as wide, half as deep
    q = fit.v[legs & shell]
    d, u, w = (q - fit.hip) @ t, (q - fit.hip) @ n, (q - fit.hip) @ h
    steps = np.arange(14.0, L - 1.0, 1.0)
    span = np.array([[f(k[np.abs(d - at) < 3.0]) for k in (u, w) for f in (np.max, np.min)] for at in steps])
    span = np.array([(span * np.exp(-((steps - at) / 3.0) ** 2)[:, None]).sum(0) / np.exp(-((steps - at) / 3.0) ** 2).sum() for at in steps])

    def ring_at(far, girth):
        """Middle and half axes of the leg at one distance down from the hip, let out to a girth."""
        u1, u0, w1, w0 = (np.interp(far, steps, span[:, i]) for i in range(4))
        a, b = (u1 - u0) / 2, (w1 - w0) / 2
        own = _girth_of(a, b)
        more = (girth - own) / (2 * math.pi)  # let out by the same everywhere
        return fit.hip + t * far + n * (u1 + u0) / 2 + h * (w1 + w0) / 2, a + more, b + more, own

    first = (fit.hip - fork) @ y / -(t @ y)  # how far down the leg the fork is
    far_knee = (fit.knee - fit.hip) @ t
    G = ring_at(max(first, 14) + 2, 50)[3] + thigh
    stops = np.array([first, first + 10, far_knee - 2, far_knee + 8, out])
    girths = np.array([G, G * 0.955, max(knee, 0), knee * 0.985, end])
    around = lambda f: max(float(np.interp(f, stops, girths)), ring_at(min(f, L - 7.0), 50)[3] + 4.5)  # wider than the leg by what the cloth itself and the air under it take up
    # rings down the leg
    rows = int(round((out - first) / size))
    M = int(round(G / 2 / size))
    far = np.linspace(first, out, rows + 1)
    legnet = {}
    for layer in (1, -1):
        net = []
        for f in far:
            g = around(f)
            m, a, b, _ = ring_at(min(f, L - 1.5), g)
            m = m + t * (f - min(f, L - 1.5))
            k = _ease(f, first + 16, first)  # near the fork the ring reaches in to the middle seam
            net.append((m, a, b, k))
        q = []
        for m, a, b, k in net:
            r = _half_ring(m, n, h * layer, a, b, M)
            q.append(r)
        q = np.stack(q)
        shift = fork - q[0][0]
        s_ = np.linspace(1, 0, M + 1)[:, None]
        for i, (m, a, b, k) in enumerate(net):
            q[i] += shift * k * s_ ** 1.6
        legnet[layer] = q
    corner = {l: legnet[l][0] for l in legnet}
    # the hips: from the leg rings up to the waistband
    top = fit.v[fit.torso & (np.abs(fit.v[:, 1] - waist) < 1.8)]
    wa, wf, wb = np.abs(top[:, 0]).max() + 0.5, top[:, 2].max() + 0.5, top[:, 2].min() - 0.5
    hips = fit.v[fit.torso & (np.abs(fit.v[:, 1] - (fit.crotch + 9)) < 3)]
    ha, hf, hb = np.abs(hips[:, 0]).max() + seat * 0.16, min(hips[:, 2].max(), corner[1][:, 2].max() - 1.0) + seat * 0.12, hips[:, 2].min() - seat * 0.14
    H = int(round((waist - fork[1] + 4) / size))
    B = max(2, int(round(band / size)))
    turn = lambda q: q * [-1, 1, 1]
    for layer, more, wz, hz in ((1, 0.0, wf, hf), (-1, 3.0, wb, hb)):
        mid = (wf + wb) / 2
        k = np.linspace(0, 1, 300)[:, None] * np.pi / 2
        dep = wz - mid
        w_ = np.concatenate([np.sin(k) * wa, np.full((300, 1), waist) + more * np.cos(k) - (0.8 * np.cos(k) if layer > 0 else 0), mid + dep * np.cos(k)], 1)
        high = _line(w_, M)
        side = _line(_through([corner[layer][-1], [ha, fit.crotch + 9, corner[layer][-1][2] * 0.5 + mid * 0.5], high[-1]]), H)
        if layer > 0:  # in front the cloth spans flat from thigh to thigh
            hz = max(hz, corner[1][:, 2].max() - 0.2)
            way = [fork, [0, fork[1] + 1.6, fork[2] + (hz - fork[2]) * 0.80], [0, fork[1] + 4.5, hz], [0, fit.crotch + 9, hz + 0.3], high[0]]
        else:
            way = [fork, [0, fit.crotch - 0.6, fork[2] + (hz - fork[2]) * 0.72], [0, fit.crotch + 6, hz], high[0]]
        centre = _line(_through(way), H)
        q = _net(corner[layer], high, centre, side)
        # full hips in between
        s_, t_ = np.meshgrid(np.linspace(0, 1, M + 1), np.linspace(0, 1, H + 1))
        q = q + (np.sin(s_ * np.pi) * np.sin(t_ * np.pi) ** 1.2)[..., None] * np.array([1.0, 0, 0.0 if layer > 0 else -0.9])
        band_ = _net(high, high + [0, band, 0] + _unit(high - [0, waist, mid]) * [-0.2, 0, -0.2], _line([high[0], high[0] + [0, band, 0]], B), _line([high[-1], high[-1] + [0, band, 0]], B))
        for flip in (0, 1):
            f = (lambda a: turn(a)[:, ::-1]) if flip else (lambda a: a)
            c.solid(f(q), layer, "top" + " R" * flip)
            c.solid(f(band_), layer, "waistband" + " R" * flip)
            c.solid(f(legnet[layer])[::-1], layer, "leg" + " R" * flip)
    c.sew(solid=True)
    p = c.flat
    s = np.where(p[:, 0] < 0, -1, 1)
    one = p * np.stack([s, np.ones(len(p)), np.ones(len(p))], 1)
    along = (one - fit.hip) @ t
    leg = np.isin(np.arange(len(p)), np.unique(c.faces[np.isin(c.part, [c.parts.index(k) for k in c.parts if k.startswith("leg")])]))
    back = np.stack([s, np.ones(len(p)), np.ones(len(p))], 1)
    c.rest, c.start = p.copy(), p.copy()
    stop = L - 1.0
    if out > stop:
        k = ((along - first) / (out - first)).clip(0, 1)
        c.start[leg] -= (k * (out - stop))[leg, None] * t * back[leg]
    if rib and cuff:
        k = _ease(along, out - rib - 0.9 * size, out - rib + 0.1 * size)
        m = np.stack([ring_at(L - 1.5, end)[0] + t * (a - L + 1.5) for a in (out - rib, out)])
        axis = m[0] + ((one - m[0]) @ t)[:, None] * t
        c.rest[leg] += ((one - axis) * (cuff / end - 1) * k[:, None] * back)[leg]
    c.hold = np.where(p[:, 1] > waist + 0.4)[0]
    c.map, c.wide = np.stack([c.at[:, 0], np.where(leg, along, first - (p[:, 1] - fork[1])), c.at[:, 1]], 1), c.at[:, 2]
    v_band, v_end = first - (waist - fork[1]), out - (rib if rib and cuff else 2.4)

    def marks(q, wide):
        u, v, z = q.T
        other = np.maximum(wide - u, 0)
        seams = np.stack([np.minimum(np.where((v < first) & (z > 0) & (v > v_band), 99, u), other), v], 1)  # a fly has its own lines
        rows = np.stack([np.stack([np.abs(v - v_band), u], 1), np.stack([np.abs(v - v_end), u], 1)])
        best = rows[..., 0].argmin(0)
        band = np.maximum(_ease(v, v_end - 0.15, v_end + 0.15) * bool(rib and cuff), _ease(-v, -v_band - 0.15, -v_band + 0.15) * bool(rib and cuff))
        return dict(seam=seams, edge=rows[best, np.arange(len(q))], rib=np.stack([band, u], 1))

    c.stiff = np.where(p[:, 1] > waist - 0.2, 1.0, 0.1)

    c.side = np.sign(np.round(p[:, 0], 3))
    c.marks = marks
    c.along, c.on_leg, c.out, c.first, c.waist, c.band, c.cuff_rib, c.leg_way, c.fork = np.where(leg, along, -99.0), leg, out, first, waist, band, rib, t, fork
    return c


def _push_out(points, tree, room, faces=None, times=6, leave=None, most=None):
    """Points that touch or lie inside a body are moved out of it, and their neighbours a little with them. leave: points that stay. most: how far one goes at a time."""
    p = np.array(points, float)
    if faces is not None:
        e = np.unique(np.sort(np.concatenate([faces[:, [0, 1]], faces[:, [1, 2]], faces[:, [2, 3]], faces[:, [3, 0]]]), 1), axis=0)
        count = np.maximum(np.bincount(e.ravel(), minlength=len(p)), 1)[:, None]
    for turn in range(times):
        move = np.zeros_like(p)
        for i, q in enumerate(p):
            h = tree.find_nearest(q)
            d = (q[0] - h[0].x) * h[1].x + (q[1] - h[0].y) * h[1].y + (q[2] - h[0].z) * h[1].z
            far = math.dist(q, h[0])
            if d < 0 or far < room:
                move[i] = np.array(h[0]) + np.array(h[1]) * room - q
        if leave is not None:
            move[leave] = 0
        if most:
            move *= np.minimum(1, most / np.maximum(np.linalg.norm(move, axis=1, keepdims=True), 1e-9))
        if not move.any():
            break
        if faces is not None and turn < times - 1:
            soft = np.zeros_like(p)
            np.add.at(soft, e[:, 0], move[e[:, 1]])
            np.add.at(soft, e[:, 1], move[e[:, 0]])
            still = (move == 0).all(1)
            move[still] = (soft / count)[still] * 0.6
        p += move
    return p


def _led(body, before, poses, points, faces, soft=12):
    """Cloth points tied to the bones of the skin nearest to them, and where the bones would take them in each pose."""
    from mathutils.kdtree import KDTree
    use = np.unique(body.b["f_shell"])
    v = body.posed(before)[use]
    tree = KDTree(len(use))
    for i, p in enumerate(v):
        tree.insert(p, i)
    tree.balance()
    n = len(body.names)
    W = np.zeros((len(points), n))
    for i, p in enumerate(points):
        for _, j, d in tree.find_n(p, 5):
            k = use[j]
            np.add.at(W[i], body.b["bone"][k], body.weight[k] / (d + 0.5))
    W /= W.sum(1, keepdims=True)
    e = np.unique(np.sort(np.concatenate([faces[:, [0, 1]], faces[:, [1, 2]], faces[:, [2, 3]], faces[:, [3, 0]]]), 1), axis=0)
    count = np.maximum(np.bincount(e.ravel(), minlength=len(points)), 1)[:, None]
    for _ in range(soft):
        s = np.zeros_like(W)
        np.add.at(s, e[:, 0], W[e[:, 1]])
        np.add.at(s, e[:, 1], W[e[:, 0]])
        W = W * 0.4 + s / count * 0.6
    J = body.joint[:, 0]
    turn, shift = _rolled(W, *before, J)
    plain = np.einsum("nji,nj->ni", turn, points - shift)  # where the point would be on the body as it was modelled
    out = []
    for pose in poses:
        turn, shift = _rolled(W, *pose, J)
        out.append(np.einsum("nij,nj->ni", turn, plain) + shift)
    return out


def _wrap(c, fit, others=(), room=0.8):
    """Puts the flat garment round the body: the front before it, the back behind it, nothing touching."""
    from mathutils.bvhtree import BVHTree
    b = fit.body.b
    faces = b["f_shell"]
    tris = np.concatenate([faces[:, :3], faces[:, [0, 2, 3]]])
    tree = BVHTree.FromPolygons(fit.v.tolist(), tris.tolist())
    n = len(c.flat)
    hit = np.full((n, 2), np.nan)
    for i, (x, y) in enumerate(c.start):
        for j, s in enumerate((1, -1)):
            h = tree.ray_cast((x, y, 60.0 * s), (0, 0, -s))
            if h[0] is not None:
                hit[i, j] = h[0].z
    inside = ~np.isnan(hit[:, 0])
    e = np.unique(np.sort(np.concatenate([c.faces[:, [0, 1]], c.faces[:, [1, 2]], c.faces[:, [2, 3]], c.faces[:, [3, 0]]]), 1), axis=0)
    count = np.bincount(e.ravel(), minlength=n)

    def spread(a):
        s = np.zeros(n)
        np.add.at(s, e[:, 0], a[e[:, 1]])
        np.add.at(s, e[:, 1], a[e[:, 0]])
        return s / count

    mid = np.where(inside, np.nan_to_num(hit.mean(1)), 0.0)
    for _ in range(200):
        mid = np.where(inside, mid, spread(mid))
    for _ in range(30):
        mid = spread(mid)
    layer = np.sign(c.flat[:, 2])
    z = mid.copy()
    want = np.where(layer > 0, np.nan_to_num(hit[:, 0], nan=-99) + room, np.where(layer < 0, np.nan_to_num(hit[:, 1], nan=99) - room, 0))
    hold = inside & (layer != 0)
    for _ in range(120):
        z = spread(z)
        z = np.where(layer == 0, mid, z)
        z = np.where(hold & (layer > 0), np.maximum(z, want), np.where(hold & (layer < 0), np.minimum(z, want), z))
        z = np.where(layer > 0, np.maximum(z, mid + 0.15), np.where(layer < 0, np.minimum(z, mid - 0.15), z))
    return np.stack([c.start[:, 0], c.start[:, 1], z], 1)


def _edges_of(faces, cross=False):
    """Every edge of a net of four-sided faces once (cross: the diagonals too, which keep it from skewing)."""
    e = [faces[:, [0, 1]], faces[:, [1, 2]], faces[:, [2, 3]], faces[:, [3, 0]]] + ([faces[:, [0, 2]], faces[:, [1, 3]]] if cross else [])
    return np.unique(np.sort(np.concatenate(e), 1), axis=0)


def _finer_cut(c):
    """The same garment with four times as many points, for the small folds."""
    plain = dict(rest=c.rest, map=c.map, side=np.sign(c.flat[:, 0]) if c.side is None else c.side, stiff=c.stiff)
    if getattr(c, "grip", None) is not None:
        plain["grip"] = c.grip
    if c.wide is not None:
        plain["wide"] = c.wide
    _, faces, at = _fine(c.rest, c.faces, 1, "SIMPLE", **plain)
    d = _Cut()
    d.__dict__.update(c.__dict__)
    d.faces, d.part, d.hold = faces, np.repeat(c.part, 4), None
    d.rest, d.map, d.side, d.stiff, d.wide = at["rest"], at["map"], at["side"], at["stiff"], at.get("wide")
    d.grip = at.get("grip")
    for k in ("hold", "pins", "drawn"):
        if getattr(c, k) is not None:
            x = np.zeros(len(c.rest))
            x[getattr(c, k)] = 1
            setattr(d, k, np.where(_fine(c.rest, c.faces, 1, "SIMPLE", x=x)[2]["x"] > 0.99)[0])
    d.flat, d.seam, d.fine = d.map, None, True
    return d


def _stays(cut):
    """The points of a garment that stay where they were put: a waistband, the seam behind the neck."""
    return np.asarray(cut.hold if cut.hold is not None else cut.pins if cut.pins is not None else [], int)


class _Film:
    """A garment while it was put on and taken along: film(t) is where its points were then (up to 0: standing, at 1: in the pose, after that: coming to rest).
    What is worn over it lies on it the whole way."""

    def __init__(self):
        self.t, self.x = [], []

    def __call__(self, t):
        i = int(np.searchsorted(self.t, t))
        if i == 0 or i == len(self.t):
            return self.x[min(i, len(self.t) - 1)]
        a, b = self.t[i - 1], self.t[i]
        g = (t - a) / (b - a)
        return self.x[i - 1] * (1 - g) + self.x[i] * g

    @property
    def end(self):
        return self.x[-1]


def _solids_of(under, last=(), firm=0.3):
    """What cloth lies on besides the body: layers of cloth (their film or their points, and their faces), which give way a little, and firm things that are there only in the end."""
    out = []
    for q, f in under:
        out.append((_Solid(f, shut=False, firm=firm), q if callable(q) else (lambda t, q=np.asarray(q, float): q)))
    for q, f in last:
        out.append((_Solid(f, shut=False), lambda t, q=np.asarray(q, float): q if t >= 1 else None))
    return out


def _put_on(body, before, pose, cut, start, cloth, under=(), last=(), room=0.5, fall=(0, -1.0, 0), seed=1, feet=None, rub=0.2, cling=0.0):
    """Puts a garment on someone who stands ready to be dressed, lets it settle, and takes the body into the pose with the garment on it, as slowly as it takes.
    start: the garment as it was put on in the pose before (centimetres, that body's own height). under: what is worn below it, (its film, its faces) each.
    last: what is there only in the end, as the bust of the head: (points, faces) each. fall: which way things fall in the pose, in the body's own measure, and how hard: shorter than 1 for someone in the air.
    feet: the shoes, from _shoe_solid(), for trousers. rub, cling: how well it holds on to what it lies on, see _let_hang(). Gives the film; film.end is how it lies in the end."""
    b = body.b
    way = lambda t: before if t <= 0 else pose if t >= 1 else body.between(before, pose, t)
    ends = {0: body.posed(before), 1: body.posed(pose)}
    skin = lambda t: ends[0] if t <= 0 else ends[1] if t >= 1 else body.posed(way(t))
    use = np.unique(b["f_shell"])
    fast, old = 0.0, ends[0][use]
    for t in np.linspace(0, 1, 13)[1:]:
        new = skin(t)[use]
        fast, old = max(fast, 12 * np.linalg.norm(new - old, axis=1).max()), new
    moves = max(1, int(math.ceil(fast / 1.1)))  # no spot of the skin goes further in one move than cloth can follow
    held, told = np.zeros(0, int), None

    def going(who, x, n=40, near=None, room_=0.9):
        """Where these points of the cloth go if they go where the skin below them goes. near: those of them that come close to it on the way."""
        led = np.array([q[who] for q in _led(body, before, [way(t) for t in np.linspace(0, 1, n + 1)], x, cut.faces, soft=6)])
        for i in range(n + 1) if near is not None else ():
            tree = _ball_tree(skin(i / n), b["f_shell"])
            for j in np.where(np.isin(who, near))[0]:
                h, out = (np.array(q) for q in tree.find_nearest(led[i, j])[:2])
                led[i, j] -= out * max(0.0, (led[i, j] - h) @ out - room_) * _ease(i / n, 0.0, 0.5)

        def told(t):
            k = min(max(t, 0.0), 1.0) * n
            i = min(int(k), n - 1)
            return led[i] * (1 - k + i) + led[i + 1] * (k - i)

        return told

    if cut.hold is not None:  # a waistband is closed
        held = np.asarray(cut.hold, int)
        told = going(held, start)
    weave = _Weave(cut.rest, cut.faces, cloth, held, stiff=cut.stiff)
    solids = [(_Solid(np.concatenate([b["f_shell"], b["f_arms"], b["f_legs"]])), skin)] + _solids_of(under, last)
    if feet:
        shod = {0: feet[0](before), 1: feet[0](pose)}
        solids.append((_Solid(feet[1]), lambda t: shod[0] if t <= 0 else shod[1] if t >= 1 else feet[0](way(t))))
    x = start + np.random.default_rng(seed).normal(0, 0.05, start.shape)  # no cloth lies perfectly even
    if told:
        x[held] = told(0)
    film = _Film()
    stages = [(-0.5, -0.1, 40, 5, 12, 0.02), (-0.1, 0.0, 10, 5, 20, 0.3)]  # laid on by hand it is too long here and too tight there: first it slides until every thread has its length
    if moves > 1:
        stages.append((0.0, 1.0, moves, 5, 25, rub))
    stages += [(1.0, 1.3, 40, 5, 12, rub), (1.3, 1.5, 30, 5, 25, max(rub, 0.4))]

    def keep(t, x, u):
        film.t.append(t)
        film.x.append(x)

    down, rail = np.array([0, -1.0, 0]), None
    if getattr(cut, "grip", None) is not None:  # while it is put on, a cuff stays where it was drawn to on the arm
        i = np.where(cut.grip > 0.95)[0]
        rail = i, np.stack([np.sign(cut.flat[i, 0]) * cut.way[0], np.full(len(i), cut.way[1]), np.zeros(len(i))], 1), -0.001
    falls = lambda t: down + (np.asarray(fall, float) - down) * min(max(t, 0.0), 1.0)
    if cut.pins is not None:  # it hangs as it likes until he moves; from then on the seam behind the neck stays where it is
        x = _let_hang(weave, x, solids, stages[:2], room=room, fall=falls, watch=keep, cling=cling, grip=getattr(cut, "grip", None), rail=rail)
        weave, told, stages = _Weave(cut.rest, cut.faces, cloth, cut.pins, stiff=cut.stiff), going(cut.pins, x, near=cut.drawn), stages[2:]
    _let_hang(weave, x, solids, stages, room=room, fall=falls, told=told, watch=keep, cling=cling, grip=getattr(cut, "grip", None), rail=rail)
    return film


def _folds(body, pose, cut, points, cloth, under=(), last=(), room=0.4, fall=(0, -1.0, 0), moves=(50, 30), step=0.0005, feet=None, rub=0.2, cling=0.0):
    """The same garment with four times as many threads, left to lie until its small folds have come. under: (points, faces) each, or (points, faces, points and faces of its coarser cut) for a layer
    that has been given finer folds since this garment was laid over it: it changes over little by little, or parts of what lies on it would find themselves behind it. Gives the finer cut and its points.
    step: threads half as long must be reckoned in shorter steps, or they cannot pull as hard as they should."""
    fine, b = _finer_cut(cut), body.b
    x = _fine(points, cut.faces, 1)[0]
    held = _stays(fine)
    keep, v = x[held].copy(), body.posed(pose)
    weave = _Weave(fine.rest, fine.faces, cloth, held, stiff=fine.stiff, step=step)
    n = int(round(5 * 0.001 / step))

    def changing(now, faces, was=None, old=None):
        if was is None:
            return now, faces
        a = _fine(was, old, 1)[0]
        return (lambda t: now if t >= 1.2 else a + (now - a) * _ease(t, 1.0, 1.2)), faces

    solids = [(_Solid(np.concatenate([b["f_shell"], b["f_arms"], b["f_legs"]])), lambda t: v)] + _solids_of([changing(*u) for u in under], last)
    if feet:
        shod = feet[0](pose)
        solids.append((_Solid(feet[1]), lambda t: shod))
    x = _let_hang(weave, x, solids, [(1.0, 1.3, moves[0], n, 12, rub), (1.3, 1.5, moves[1], n, 25, max(rub, 0.4))], room=room, fall=fall, told=(lambda t: keep) if len(held) else None, cling=cling, grip=getattr(fine, "grip", None))
    return fine, x


# ---- cloth as it looks ----

def _fine(points, faces, times, way="CATMULL_CLARK", **keep):
    """A net rounded off (or, way "SIMPLE", only divided) into many more points, given back as numbers together with what was kept on it."""
    o = _as_object("fine", points, faces)
    try:
        for k, a in keep.items():
            _keep(o, k, a)
        m = o.modifiers.new("finer", "SUBSURF")
        m.levels = m.render_levels = times
        m.subdivision_type = way
        ev = o.evaluated_get(bpy.context.evaluated_depsgraph_get())
        me = ev.to_mesh()
        n = len(me.vertices)
        v, f = np.empty(n * 3, np.float32), np.empty(len(me.loops), np.int32)
        me.vertices.foreach_get("co", v)
        me.loops.foreach_get("vertex_index", f)
        out = {}
        for k, a in keep.items():
            one = np.ndim(a) == 1
            x = np.empty(n * (1 if one else 3), np.float32)
            me.attributes[k].data.foreach_get("value" if one else "vector", x)
            out[k] = x.astype(float) if one else x.reshape(-1, 3).astype(float)
        ev.to_mesh_clear()
        return v.reshape(-1, 3).astype(float), f.reshape(-1, 4), out
    finally:
        me = o.data
        bpy.data.objects.remove(o)
        bpy.data.meshes.remove(me)


_WAYS = np.array([(1.0, 0.0), (0.7071, 0.7071), (0.0, 1.0), (-0.7071, 0.7071)])  # across, up and the two slants of a cloth on the table


def _left_over(cut, points):
    """What a net is too coarse to fold: how much shorter its threads lie than they were cut, along four ways of the flat cloth, at every point; and how far it is drawn out, the largest of the four.
    The shader makes small folds of the one, as many as the threads left over ask for, and worn, smooth cloth of the other."""
    f = cut.faces
    tri = np.concatenate([f[:, [0, 1, 2]], f[:, [0, 2, 3]], f[:, [0, 1, 3]], f[:, [1, 2, 3]]])
    edges = lambda q: (q[tri[:, 1]] - q[tri[:, 0]], q[tri[:, 2]] - q[tri[:, 0]])
    (u1, u2), (r1, r2), (n1, n2) = edges(np.asarray(cut.map)[:, :2]), edges(np.asarray(cut.rest)), edges(np.asarray(points, float))
    det = u1[:, 0] * u2[:, 1] - u1[:, 1] * u2[:, 0]
    ok = np.abs(det) > 1e-3
    det = np.where(ok, det, 1.0)
    n, out, many = len(cut.map), [], None
    for x, y in _WAYS:
        a, b = (x * u2[:, 1] - y * u2[:, 0]) / det, (u1[:, 0] * y - u1[:, 1] * x) / det
        long = [np.linalg.norm(a[:, None] * p + b[:, None] * q, axis=1) for p, q in ((r1, r2), (n1, n2))]
        s = np.where(ok & (long[0] > 1e-6), long[1] / np.maximum(long[0], 1e-6) - 1, 0).clip(-0.6, 0.6)
        many = np.maximum(sum(np.bincount(tri[:, i], ok, n) for i in range(3)), 1)
        out.append(sum(np.bincount(tri[:, i], s, n) for i in range(3)) / many)
    s = _evened(np.stack(out, 1), f, 1)
    less = (-s).clip(0)
    most = less.max(1, keepdims=True)
    return less * (less / np.maximum(most, 1e-6)) ** 2, s.max(1).clip(0)


def _made_up(name, cut, points, look, thick=0.22, times=None):
    """The finished garment: rounded off, with its seams, hems and bands marked for the shader, and as thick as its cloth at every opening.
    Gives the object and its fine points (centimetres), so pockets, prints and cords can be laid on."""
    times = times or (1 if getattr(cut, "fine", False) else 2)
    keep = dict(flat=cut.map) if cut.wide is None else dict(flat=cut.map, wide=cut.wide)
    less, drawn = _left_over(cut, points)
    v, f, at = _fine(points, cut.faces, times, **keep, push=less[:, :3], push4=np.stack([less[:, 3], drawn, 0 * drawn], 1))
    pushed = {k: at.pop(k) for k in ("push", "push4")}
    marks = cut.marks(*at.values())
    o = _as_object(name, _stand(v), f, look)
    _keep(o, "flat", at["flat"])
    for k, a in pushed.items():
        _keep(o, k, a)
    for k in ("seam", "edge", "rib"):
        _keep(o, k, np.concatenate([marks[k], np.zeros((len(v), 1))], 1))
    _keep(o, "worn", marks.get("worn", np.zeros(len(v))))
    m = o.modifiers.new("thick", "SOLIDIFY")
    m.thickness, m.offset, m.use_rim, m.use_even_offset = thick * 0.01, -1, True, False
    part = np.repeat(cut.part, 4 ** times)
    return o, dict(v=v, f=f, part=part, parts=cut.parts, **at)


def _fabric(kind="fleece", color="#4b2a6a", thread=None, faded=0.0, seed=1, crumpled=1.0, lively=1.0, word=None, folds=None):
    """Cloth: its threads, seams drawn in between rows of stitches, ribbed bands, wear where it rubs. The marks it reads lie on the polygons, in centimetres.
    lively: how strongly it answers to the way it lies: small folds across the way it is pushed together, a little lighter and smoother where it is drawn tight.
    folds: how wide those small folds are in centimetres, and how sharp (0 to 1), if not as this kind of cloth usually has them.
    word: a picture from _word_picture() and its colour, printed into the threads of a garment that _worn_word() has told where; third, if you like,
    how much of the print has been rubbed off in the wash (0 to 1, else 0.12)."""
    m = bpy.data.materials.new(kind)
    m.use_nodes = True
    g = _Nodes(m.node_tree)
    b = m.node_tree.nodes["Principled BSDF"]
    flat = g.stored("flat")
    x, y, side = g.xyz(flat)
    d, along, _ = g.xyz(g.stored("seam"))
    e, run, _ = g.xyz(g.stored("edge"))
    rib, round_, _ = g.xyz(g.stored("rib"))
    worn = g.out(g.node("Attribute", attribute_type="GEOMETRY", attribute_name="worn"), "Fac")
    p = g.vector("ADD", flat, (seed * 11.3, seed * 7.1, 0))
    base = rgb(color)
    lum = sum(base[:3]) / 3
    big, middle, small = g.noise(p, 0.06, 3, 0.6), g.noise(p, 0.7, 4, 0.6), g.noise(p, 8.0, 3, 0.6)
    look = dict(fleece=dict(rough=1.0, sheen=0.24, spec=0.03, knit=0.16, slant=0.0, seam=0.34, rows=1),
                jersey=dict(rough=0.90, sheen=0.08, spec=0.12, knit=0.10, slant=0.0, seam=0.24, rows=2),
                twill=dict(rough=0.82, sheen=0.10, spec=0.14, knit=0.0, slant=0.13, seam=0.22, rows=2),
                denim=dict(rough=0.82, sheen=0.05, spec=0.20, knit=0.0, slant=0.12, seam=0.34, rows=2),
                wool=dict(rough=0.95, sheen=0.16, spec=0.08, knit=0.0, slant=0.18, seam=0.30, rows=1))[kind]
    c = g.shade(base, g.line(big, 0.3, 0.7, 0.90, 1.08) * g.line(middle, 0.3, 0.7, 0.95, 1.05) * g.line(small, 0.3, 0.7, 0.93, 1.07))
    if kind in ("fleece", "jersey", "wool"):  # spun from lighter and darker fibres, which lie along the knit in short dashes
        mixed = dict(fleece=0.17, jersey=0.07, wool=0.16)[kind]
        c = g.shade(c, g.line(g.noise(g.join(x * 7.0, y * 2.6, seed * 3.1), 1.0, 3, 0.7), 0.30, 0.70, 1 - mixed, 1 + mixed) * g.line(g.noise(p, 2.4, 3, 0.65), 0.32, 0.68, 1 - mixed * 0.45, 1 + mixed * 0.45))
    # threads
    high = small * 0.012
    if look["knit"]:
        k = 2 * math.pi / look["knit"]
        high = high + g.math("SINE", x * k) * g.math("SINE", y * (k * 0.7) + x * k * 0.5) * 0.004
    else:
        k = 2 * math.pi / look["slant"]
        weave = g.math("SINE", (x * 0.62 + y * 0.78) * k)
        high = high + weave * 0.004
        if kind == "denim":
            streak = g.noise(g.join(x * 7.0, y * 0.35, seed), 1.0, 3, 0.6)
            c = g.blend(c, _times(base, (2.1, 1.9, 1.65)), g.step(streak, 0.42, 0.80) * 0.30 + g.step(weave, 0.2, 1.0) * 0.10)
            pale = tuple(min(1.0, q * 0.45 + 0.30 * w) for q, w in zip(base[:3], (0.92, 1.0, 1.08))) + (1.0,)
            c = g.blend(c, pale, g.math("MULTIPLY", worn, g.step(middle, 0.22, 0.72, 0.55, 1.0) * faded, clamp=True))
    # small creases left from wearing it: sharp in woven cloth, hardly any in knitted
    crumpled = crumpled * dict(fleece=0.22, jersey=0.14, wool=0.25).get(kind, 1.0)
    crease = g.noise(g.warp(p, 1.6, 0.35), 0.42, 3, 0.55, 0.8)
    high = high + (g.math("ABSOLUTE", crease - 0.5) * -0.55 + g.noise(p, 1.3, 2, 0.5) * 0.10) * (crumpled * 0.35)
    if kind in ("fleece", "wool"):  # brushed on the inside, it is thick and never quite even
        high = high + (g.noise(p, 1.9, 3, 0.62) - 0.5) * 0.075
    print_ = None
    if word:
        u_, v_, ok_ = g.xyz(g.stored("print"))
        fray = g.noise(p, 6.5, 2, 0.6, out="Color")
        spot_ = g.vector("ADD", g.join(u_, v_, 0.0), g.vector("MULTIPLY", g.vector("SUBTRACT", fray, (0.5, 0.5, 0.5)), (0.10 / word[0]["wide"], 0.10 / word[0]["high"], 0.0)))
        n_ = g.node("TexImage", {"Vector": spot_}, image=word[0], interpolation="Cubic", extension="CLIP")
        full, _, _ = g.xyz(g.out(n_, "Color"))
        gone_ = word[2] if len(word) > 2 else 0.12
        rubbed = g.noise(p, 1.1, 4, 0.7)
        print_ = g.step(full + (small - 0.5) * 0.4, 0.38, 0.62) * g.math("GREATER_THAN", ok_, 0.5) * g.step(rubbed, 0.86 - 0.30 * gone_, 0.70 - 0.30 * gone_, 1 - gone_, 1.0)
        c = g.blend(c, g.shade(rgb(word[1]), g.line(small, 0.3, 0.7, 0.85, 1.25)), print_)
        high = high * g.math("SUBTRACT", 1.0, print_ * 0.45) + print_ * 0.016
    # folds too small for the net: as high as the length that is left over makes them, w = wide, h = w / pi * root of twice the part left over
    if lively:
        less, more = g.stored("push"), g.stored("push4")
        a0, a1, a2 = g.xyz(less)
        a3, drawn, _ = g.xyz(more)
        wide, sharp, tame = dict(fleece=(2.1, 0.0, 1.0), jersey=(1.0, 0.25, 1.0), twill=(3.6, 0.2, 0.35), denim=(3.0, 0.3, 0.5), wool=(2.4, 0.0, 1.0))[kind]  # firm cloth narrow and sharp looked like bark
        wide, sharp = folds or (wide, sharp)
        crest = None
        for i, (much, (cx, cy)) in enumerate(zip((a0, a1, a2, a3), _WAYS)):
            along_, over = x * float(cx) + y * float(cy), x * float(-cy) + y * float(cx)
            wave_ = g.noise(g.join(along_ / wide + g.noise(p, 0.12, 2, 0.5) * 1.5, over / (wide * 4.5), seed * 1.7 + i * 5.3 + side * 3.0), 1.0, 2, 0.45) * 2 - 1
            if sharp:
                wave_ = wave_ * (1 - sharp) + (0.5 - g.math("ABSOLUTE", wave_) * 2) * sharp
            tall = g.math("SQRT", g.step(much, 0.015, 0.12) * much * 2) * (wide / math.pi * 1.6 * lively * tame)
            fold_ = wave_ * tall
            crest = fold_ if crest is None else crest + fold_
        high = high * g.step(drawn, 0.02, 0.18, 1.0, 1 - 0.35 * lively) + crest
        c = g.shade(c, g.line(crest, -0.35, 0.35, 0.80, 1.12) * g.step(drawn, 0.02, 0.20, 1.0, 1.0 + 0.14 * lively))
        if kind == "denim" and faded:  # it fades along its creases
            c = g.blend(c, _times(base, (2.6, 2.4, 2.1)), g.step(crest, 0.05, 0.30) * (0.35 * faded))
    # seams: a groove, cloth drawn together beside it, stitches in rows
    draw = g.noise(g.join(along * 0.95, d * 0.30, seed), 1.0, 2, 0.5)
    high = high + (draw - 0.5) * g.step(d, 2.6, 0.25) * (look["seam"] * 0.75)
    dip = dict(fleece=0.07, jersey=0.05, wool=0.08).get(kind, 0.13)
    high = high - g.step(d, 0.16, 0.0) * dip - g.step(e, 0.13, 0.0) * (dip * 0.8)
    dim = dict(fleece=0.70, jersey=0.72, wool=0.66).get(kind, 0.45)
    c = g.shade(c, g.step(d, 0.0, 0.20, dim, 1.0) * g.step(e, 0.0, 0.18, dim, 1.0))
    if kind == "denim":
        c = g.blend(c, g.shade(c, 1.7), g.step(draw, 0.50, 0.72) * g.step(d, 1.3, 0.2) * (0.6 * faded))
    gap, broad = {"jersey": (0.24, 0.026), "fleece": (0.30, 0.032)}.get(kind, (0.34, 0.045))  # sewn in fine or in coarse thread
    dash = lambda a: g.step(g.math("SINE", a * (2 * math.pi / gap)), -0.55, -0.15)
    line = None
    for far, pos in [(d, along)] * 1 + [(e, run)]:
        for i in range(look["rows"]):
            at = 0.42 + 0.55 * i
            q = g.step(g.math("ABSOLUTE", far - at), broad * 1.7, broad * 0.8) * dash(pos)
            line = q if line is None else g.math("MAXIMUM", line, q)
    plain = g.math("SUBTRACT", 1.0, rib, clamp=True)
    line = line * plain
    c = g.blend(c, rgb(thread) if thread else _times(base, (0.80, 0.80, 0.80) if lum > 0.05 else (1.9, 1.9, 1.9)), line * (0.9 if thread else 0.6))
    high = high + line * 0.035
    # ribbed bands
    wave = g.math("SINE", round_ * (2 * math.pi / 0.52))
    high = high * plain + rib * wave * 0.085 + rib * small * 0.02
    c = g.blend(c, g.shade(c, 0.62), rib * g.step(wave, -0.2, -0.95))
    g.put(b.inputs["Base Color"], c)
    g.put(b.inputs["Normal"], g.out(g.node("Bump", {"Strength": 1.0, "Distance": 0.01, "Height": high}), "Normal"))
    b.inputs["Roughness"].default_value = look["rough"]
    b.inputs["Specular IOR Level"].default_value = look["spec"]
    b.inputs["Sheen Weight"].default_value, b.inputs["Sheen Roughness"].default_value = look["sheen"], 0.60 if kind == "fleece" else 0.45
    if print_ is not None:  # a print is a thin film sunk into the threads: no fluff, and so little shine that black stays black in the sun
        g.put(b.inputs["Roughness"], g.between(look["rough"], 0.88, print_))
        g.put(b.inputs["Specular IOR Level"], g.between(look["spec"], 0.05, print_))
        g.put(b.inputs["Sheen Weight"], g.between(look["sheen"], 0.0, print_))
    lint = 0.2 if kind == "fleece" else 0.04  # the fine hairs on it: pale on brushed cloth, hardly any on smooth
    b.inputs["Sheen Tint"].default_value = tuple(lint + (1 - lint) * q for q in base[:3]) + (1.0,)
    return m


# ---- light on somebody ----

def _reflector(at, toward, watts=0.45, size=0.35, color="#fff0e0", only=None):
    """The other thing photographers hold beside a person: a white board that throws a little light back into the shade of a face, so that the side of the nose,
    the corner of the mouth and the neck do not go black. at: metres, its middle; toward: the place it faces. only: the things it lights (a head's parts), else
    everything. It is not seen and leaves no glint. 0.45 watts from 35 cm away, 35 cm wide, is right for a face in full sun."""
    d = bpy.data.lights.new("reflector", "AREA")
    d.size, d.energy, d.color = size, watts, rgb(color)[:3]
    o = bpy.data.objects.new("reflector", d)
    bpy.context.scene.collection.objects.link(o)
    o.location, o.rotation_euler = at, (Vector(toward) - Vector(at)).to_track_quat("-Z", "Y").to_euler()
    o.visible_camera = o.visible_glossy = False
    if only:
        lit = bpy.data.collections.new("what the reflector lights")
        for q in only:
            lit.objects.link(q)
        o.light_linking.receiver_collection = lit
    return o


def _flag(at, size, toward, much=0.75):
    """What photographers put up beside a person who stands next to something white: a black cloth. It takes away much of the light that is thrown back
    onto them, so that their shaded side stays dark. Neither the camera nor the sun sees it, and from behind it is not there. at: metres, its middle;
    size: how wide, how high; toward: the way to the person. Gives back the flag."""
    m = bpy.data.materials.new("flag")
    m.use_nodes = True
    t = m.node_tree
    t.nodes.clear()
    end, mix, clear, black, side, cut = (t.nodes.new("ShaderNode" + k) for k in ("OutputMaterial", "MixShader", "BsdfTransparent", "BsdfDiffuse", "NewGeometry", "Math"))
    black.inputs["Color"].default_value = (0, 0, 0, 1)
    cut.operation, cut.use_clamp = "MULTIPLY_ADD", True
    cut.inputs[1].default_value, cut.inputs[2].default_value = -much, much
    t.links.new(side.outputs["Backfacing"], cut.inputs[0])
    t.links.new(cut.outputs[0], mix.inputs[0])
    t.links.new(clear.outputs[0], mix.inputs[1])
    t.links.new(black.outputs[0], mix.inputs[2])
    t.links.new(mix.outputs[0], end.inputs["Surface"])
    w, h = size[0] / 2, size[1] / 2
    me = bpy.data.meshes.new("flag")
    me.from_pydata([(-w, -h, 0), (w, -h, 0), (w, h, 0), (-w, h, 0)], [], [(0, 1, 2, 3)])
    me.materials.append(m)
    o = bpy.data.objects.new("flag", me)
    bpy.context.scene.collection.objects.link(o)
    o.location, o.rotation_euler = at, Vector(toward).to_track_quat("Z", "Y").to_euler()
    o.visible_camera = o.visible_glossy = o.visible_shadow = o.visible_transmission = o.visible_volume_scatter = False
    return o


# ---- what is laid on cloth: pockets, prints, cords, a hood ----

def _lie_on(at, on, where, lift=0.1):
    """Places given on the flat cloth (across, along; centimetres), found on the garment as it is worn. on: what _made_up gave back.
    where: (points of the garment in the same flat measure, which of its faces count). Gives places and the way out."""
    from mathutils.bvhtree import BVHTree
    flat, keep = where
    f = on["f"][keep]
    tri = np.concatenate([f[:, [0, 1, 2]], f[:, [0, 2, 3]]])
    q = np.concatenate([flat, np.zeros((len(flat), 1))], 1)
    tree = BVHTree.FromPolygons(q.tolist(), tri.tolist())
    if "n" not in on:
        on["n"] = _outward(on["v"], on["f"])
    out, way = np.empty((len(at), 3)), np.empty((len(at), 3))
    for i, (x, y) in enumerate(np.asarray(at, float)):
        h = tree.ray_cast((x, y, 1.0), (0, 0, -1))
        if h[2] is None:
            h = tree.find_nearest((x, y, 0.0))
        a, b, c = tri[h[2]]
        ab, ac, ap = flat[b] - flat[a], flat[c] - flat[a], np.array(h[0])[:2] - flat[a]
        det = ab[0] * ac[1] - ab[1] * ac[0]
        s, t = ((ap[0] * ac[1] - ap[1] * ac[0]) / det, (ab[0] * ap[1] - ab[1] * ap[0]) / det) if abs(det) > 1e-12 else (0.0, 0.0)
        out[i] = on["v"][a] * (1 - s - t) + on["v"][b] * s + on["v"][c] * t
        way[i] = on["n"][a] * (1 - s - t) + on["n"][b] * s + on["n"][c] * t
    way = _unit(way)
    return out + way * np.asarray(lift, float).reshape(-1, 1), way


def _front_of(on):
    """The front of a top as it lies on the table."""
    z = on["flat"][:, 2]
    return on["flat"][:, :2], (z[on["f"]] > 0.05).all(1) & (on["part"] == on["parts"].index("body"))


def _printed(words, on, where, middle, high, wide, look, lift=0.06, fine=0.55, straight=True):
    """Letters printed on cloth: they follow every fold. straight: seen from the front they stay in line, as a stiff print does."""
    import bmesh
    c = bpy.data.curves.new("print", "FONT")
    c.body, c.size, c.align_x, c.align_y, c.resolution_u, c.offset = words, 1.0, "CENTER", "CENTER", 4, 0.022
    o = bpy.data.objects.new("print", c)
    me = bpy.data.meshes.new_from_object(o)
    bpy.data.objects.remove(o)
    bpy.data.curves.remove(c)
    b = bmesh.new()
    b.from_mesh(me)
    v = np.array([p.co[:2] for p in b.verts])
    low, size = v.min(0), np.ptp(v, axis=0)
    for p in b.verts:
        p.co = ((p.co.x - low[0] - size[0] / 2) / size[0] * wide, (p.co.y - low[1] - size[1] / 2) / size[1] * high, 0)
    bmesh.ops.triangulate(b, faces=b.faces[:])
    for _ in range(9):
        long = [e for e in b.edges if e.calc_length() > fine]
        if not long:
            break
        bmesh.ops.subdivide_edges(b, edges=long, cuts=1)
        bmesh.ops.triangulate(b, faces=[f for f in b.faces if len(f.verts) > 3])
    b.verts.ensure_lookup_table()
    v = np.array([p.co[:2] for p in b.verts])
    f = np.array([[p.index for p in q.verts] + [-1] for q in b.faces])
    b.free()
    bpy.data.meshes.remove(me)
    p, way = _lie_on(v + middle, on, where, lift)
    if straight:
        x, y = (v / np.array([wide, high])).T
        sheet = np.stack([np.ones(len(v)), x, y], 1)  # the flat sheet the letters would lie on
        bend = np.stack([np.ones(len(v)), x, y, x * x, x * y, x ** 3, x * x * y], 1)
        moved = np.zeros(bend.shape[1] * 2).reshape(-1, 2)
        for _ in range(4):
            c = np.linalg.lstsq(sheet, p, rcond=None)[0]
            ex, ey = c[1] / wide, c[2] / high  # one centimetre across and up, as they lie now
            ey = _unit(ey - _unit(ex) * (ey @ _unit(ex)))
            off = sheet @ c - p
            moved += np.linalg.lstsq(bend, np.stack([off @ _unit(ex), off @ ey], 1), rcond=None)[0] * 0.8
            p, way = _lie_on(v + middle + bend @ moved, on, where, lift)
    o = _as_object("print", _stand(p), f, look)
    _keep(o, "flat", np.c_[v, np.zeros(len(v))])
    return o


def _word_picture(words, high, wide, bold=0.035, room=1.06, fine=56, rim=0.8):
    """A word as a small picture: how much print lies at every spot, with soft edges. high, wide: centimetres. For _fabric(word=(picture, colour)) and _worn_word()."""
    c = bpy.data.curves.new("word", "FONT")
    c.body, c.size, c.resolution_u, c.offset, c.space_character = words, 1.0, 6, bold, room
    o = bpy.data.objects.new("word", c)
    me = bpy.data.meshes.new_from_object(o)
    bpy.data.objects.remove(o)
    bpy.data.curves.remove(c)
    me.calc_loop_triangles()
    v = np.array([p.co[:2] for p in me.vertices])
    tri = np.array([t.vertices[:] for t in me.loop_triangles])
    bpy.data.meshes.remove(me)
    low, size = v.min(0), np.ptp(v, axis=0)
    v = ((v - low) / size * [wide, high] + rim) * fine
    W, H = int(round((wide + 2 * rim) * fine)), int(round((high + 2 * rim) * fine))
    a = np.zeros((H, W), np.float32)
    for q in v[tri]:
        x0, y0 = np.maximum(np.floor(q.min(0)).astype(int), 0)
        x1, y1 = np.minimum(np.ceil(q.max(0)).astype(int) + 1, [W, H])
        d = (q[1, 0] - q[0, 0]) * (q[2, 1] - q[0, 1]) - (q[1, 1] - q[0, 1]) * (q[2, 0] - q[0, 0])
        if abs(d) < 1e-9 or x1 <= x0 or y1 <= y0:
            continue
        x, y = np.meshgrid(np.arange(x0, x1) + 0.5, np.arange(y0, y1) + 0.5)
        s = ((x - q[0, 0]) * (q[2, 1] - q[0, 1]) - (y - q[0, 1]) * (q[2, 0] - q[0, 0])) / d
        t = ((q[1, 0] - q[0, 0]) * (y - q[0, 1]) - (q[1, 1] - q[0, 1]) * (x - q[0, 0])) / d
        a[y0:y1, x0:x1] = np.maximum(a[y0:y1, x0:x1], (s >= -1e-6) & (t >= -1e-6) & (s + t <= 1 + 1e-6))
    for _ in range(3):  # its edge runs out into the threads
        for k in (0, 1):
            a = (np.roll(a, 1, k) + a + np.roll(a, -1, k) + np.roll(a, 2, k) + np.roll(a, -2, k)) / 5
    img = bpy.data.images.new("word", W, H, alpha=False, float_buffer=False, is_data=True)
    px = np.ones((H, W, 4), np.float32)
    px[..., :3] = a[..., None]
    img.pixels.foreach_set(px.ravel())
    img.pack()
    img["wide"], img["high"] = wide + 2 * rim, high + 2 * rim
    return img


def _worn_word(o, on, where, middle, img, tilt=0.0, straight=True):
    """Tells every point of a garment where it lies in a picture printed on it. middle: where the middle of the picture is on the flat cloth, tilt: degrees.
    straight: seen from the front its lines stay in line, as a stiff print does. The cloth must be made with _fabric(word=...)."""
    wide, high = float(img["wide"]), float(img["high"])
    c, s = math.cos(math.radians(tilt)), math.sin(math.radians(tilt))
    middle, turned = np.asarray(middle, float), np.array([(c, s), (-s, c)])  # rows: how across and up of the picture lie on the cloth
    moved = np.zeros((7, 2))
    bend = lambda v: (lambda x, y: np.stack([np.ones(len(v)), x, y, x * x, x * y, x ** 3, x * x * y], 1))(*(v / [wide, high]).T.clip(-0.7, 0.7))
    if straight:
        v = np.stack(np.meshgrid(np.linspace(-0.46, 0.46, 17) * wide, np.linspace(-0.4, 0.4, 7) * high), -1).reshape(-1, 2)
        sheet = np.stack([np.ones(len(v)), *(v / [wide, high]).T], 1)
        for _ in range(4):
            p, _way = _lie_on(v @ turned + middle + bend(v) @ moved, on, where, 0.0)
            k = np.linalg.lstsq(sheet, p, rcond=None)[0]
            ex, ey = k[1] / wide, k[2] / high
            ey = _unit(ey - _unit(ex) * (ey @ _unit(ex)))
            off = sheet @ k - p
            moved += np.linalg.lstsq(bend(v), np.stack([off @ _unit(ex), off @ ey], 1), rcond=None)[0] @ np.array([(c, s), (-s, c)]) * 0.8
    flat, keep = where
    q = flat - middle
    v = q @ turned.T
    for _ in range(12):
        v = (q - bend(v) @ moved) @ turned.T
    there = np.zeros(len(flat))
    there[np.unique(on["f"][keep])] = 1
    _keep(o, "print", np.stack([v[:, 0] / wide + 0.5, v[:, 1] / high + 0.5, there], 1))


def _ink(color="#0a0a0c", worn=0.15, seed=1):
    """Print on cloth: a thin rubbery skin, cracked and rubbed where it has been washed."""
    m = bpy.data.materials.new("print")
    m.use_nodes = True
    g = _Nodes(m.node_tree)
    b = m.node_tree.nodes["Principled BSDF"]
    p = g.vector("ADD", g.stored("flat"), (seed * 3.1, 0, 0))
    crack = g.cells(g.warp(p, 0.3, 1.5), 2.2, "DISTANCE_TO_EDGE")
    b.inputs["Base Color"].default_value = rgb(color)
    b.inputs["Roughness"].default_value = 0.78
    b.inputs["Specular IOR Level"].default_value = 0.12
    g.put(b.inputs["Alpha"], g.math("SUBTRACT", 1.0, g.step(crack, 0.03, 0.005) * g.step(g.noise(p, 0.35, 3), 0.5, 0.75) * worn, clamp=True))
    g.put(b.inputs["Normal"], g.out(g.node("Bump", {"Strength": 0.5, "Distance": 0.0006, "Height": g.noise(p, 9.0, 2)}), "Normal"))
    return m


def _cord(name, points, radius, look, sides=10, tight=6):
    """A cord along points (centimetres), rounded between them."""
    p = _through(np.asarray(points, float), tight)
    t = _unit(np.gradient(p, axis=0))
    n = np.empty_like(p)
    n[0] = _unit(np.cross(t[0], [0.3, 0.2, 1.0]))
    for i in range(1, len(p)):
        n[i] = _unit(n[i - 1] - t[i] * (n[i - 1] @ t[i]))
    b = np.cross(t, n)
    a = np.arange(sides) * 2 * np.pi / sides
    r = np.broadcast_to(np.asarray(radius, float), (len(p),)) if np.ndim(radius) == 0 else np.interp(np.linspace(0, 1, len(p)), np.linspace(0, 1, len(radius)), radius)
    v = (p[:, None] + (np.cos(a)[None, :, None] * n[:, None] + np.sin(a)[None, :, None] * b[:, None]) * r[:, None, None]).reshape(-1, 3)
    i, j = np.meshgrid(np.arange(len(p) - 1), np.arange(sides), indexing="ij")
    a0, a1 = (i * sides + j).ravel(), (i * sides + (j + 1) % sides).ravel()
    f = np.stack([a0, a1, a1 + sides, a0 + sides], 1)
    ends = np.array([[0, k + 1, k, -1] for k in range(1, sides - 1)] + [[(len(p) - 1) * sides + k for k in (0, q, q + 1)] + [-1] for q in range(1, sides - 1)])
    o = _as_object(name, _stand(v), np.concatenate([f, ends]), look)
    along = np.r_[0, np.cumsum(np.linalg.norm(np.diff(p, axis=0), axis=1))]
    _keep(o, "flat", np.stack([np.tile(np.arange(sides) / sides, len(p)), np.repeat(along, sides), np.zeros(len(v))], 1))
    return o


def _braid(color="#101012"):
    """A braided cord."""
    m = bpy.data.materials.new("braid")
    m.use_nodes = True
    g = _Nodes(m.node_tree)
    b = m.node_tree.nodes["Principled BSDF"]
    a, y, _ = g.xyz(g.stored("flat"))
    k = 2 * math.pi
    net = g.math("MAXIMUM", g.math("SINE", (a * 3 + y * 1.6) * k), g.math("SINE", (a * -3 + y * 1.6) * k))
    g.put(b.inputs["Base Color"], g.blend(_times(rgb(color), (0.45, 0.45, 0.45)), rgb(color), g.step(net, 0.0, 0.8)))
    g.put(b.inputs["Normal"], g.out(g.node("Bump", {"Strength": 0.8, "Distance": 0.0012, "Height": net}), "Normal"))
    b.inputs["Roughness"].default_value, b.inputs["Specular IOR Level"].default_value = 0.85, 0.2
    return m


def _side_of(on, right=False):
    """The outside of one trouser leg, spread flat round its outer seam: across to the front, and down."""
    u, v, z = on["flat"].T
    flat = np.stack([(on["wide"] - u) * np.sign(z), -v], 1)
    ok = on["part"] == on["parts"].index("leg R" if right else "leg")
    return flat, ok & (np.abs(flat[on["f"]][..., 0]) < 15).all(1)


def _patch(name, on, where, corners, look, puffed=0.5, lift=0.18, open_=(), size=0.7, thick=0.2):
    """A piece of the same cloth sewn on: a pocket, a flap. corners: four places on the flat cloth, from below left, anticlockwise.
    puffed: how far its middle stands off. open_: its free edges, of b(elow) r(ight) t(op) l(eft)."""
    c = np.array(corners, float)
    m, n = int(np.linalg.norm(c[3] - c[0]) / size) + 1, int(np.linalg.norm(c[1] - c[0]) / size) + 1
    a, b = np.meshgrid(np.linspace(0, 1, n + 1), np.linspace(0, 1, m + 1))
    a, b = a[..., None], b[..., None]
    flat = ((c[0] * (1 - a) + c[1] * a) * (1 - b) + (c[3] * (1 - a) + c[2] * a) * b).reshape(-1, 2)
    a, b = a.ravel(), b.ravel()
    wide, high = np.linalg.norm(c[1] - c[0]), np.linalg.norm(c[3] - c[0])
    sides = {"b": b * high, "r": (1 - a) * wide, "t": (1 - b) * high, "l": a * wide}
    up = np.min([_ease(d, -0.3 if k in open_ else 0.0, 3.0) if k not in open_ else np.ones(len(a)) for k, d in sides.items()], 0)
    p, _ = _lie_on(flat, on, where, lift + puffed * up)
    i = np.arange((m + 1) * (n + 1)).reshape(m + 1, n + 1)
    o = _as_object(name, _stand(p), np.stack([i[:-1, :-1], i[:-1, 1:], i[1:, 1:], i[1:, :-1]], -1).reshape(-1, 4), look)
    d = np.stack(list(sides.values()))
    k = d.argmin(0)
    none = np.zeros(len(a))
    _keep(o, "flat", np.c_[flat, none])
    _keep(o, "seam", np.stack([none + 99, none, none], 1))
    _keep(o, "edge", np.stack([d.min(0) + 0.05, np.where((k == 0) | (k == 2), a * wide, b * high), none], 1))
    _keep(o, "rib", np.zeros((len(a), 3)))
    _keep(o, "worn", none + 0.35)
    m_ = o.modifiers.new("finer", "SUBSURF")
    m_.levels = m_.render_levels = 1
    m_ = o.modifiers.new("thick", "SOLIDIFY")
    m_.thickness, m_.offset, m_.use_rim = thick * 0.01, 1, True
    return o


def _stitched(name, on, where, line, color="#b9782f", gap=0.36, long=0.24, radius=0.036, rows=(0.0,), lift=0.03):
    """Rows of real stitches along a line on the flat cloth: thick thread that dips into the cloth between one stitch and the next.
    line: places on the flat cloth, in centimetres. rows: how far beside the line each row runs."""
    q = _through(np.array(line, float))
    v, f = [], []
    for off in rows:
        n = max(2, int(np.linalg.norm(np.diff(q, axis=0), axis=1).sum() / gap))
        way = _unit(np.gradient(_line(q, n), axis=0))
        at = _line(q, n) + np.stack([-way[:, 1], way[:, 0]], 1) * off
        steps = np.array([-0.5, -0.32, 0.0, 0.32, 0.5]) * long
        up = np.array([-0.05, 0.0, 0.018, 0.0, -0.05])
        flat = (at[:, None] + way[:, None] * steps[None, :, None]).reshape(-1, 2)
        c, out = _lie_on(flat, on, where, 0.0)
        c = c + out * (lift + np.tile(up, len(at)))[:, None]
        t = _unit(np.gradient(c.reshape(-1, 5, 3), axis=1)).reshape(-1, 3)
        side = _unit(np.cross(t, out))
        a = np.arange(6) * np.pi / 3
        tube = c[:, None] + side[:, None] * (np.cos(a) * radius)[None, :, None] + out[:, None] * (np.sin(a) * radius * 0.8)[None, :, None]
        first = sum(len(w) for w in v)
        i, j, k = np.meshgrid(np.arange(len(at)), np.arange(4), np.arange(6), indexing="ij")
        a0, a1 = first + (i * 5 + j) * 6 + k, first + (i * 5 + j) * 6 + (k + 1) % 6
        f.append(np.stack([a0, a1, a1 + 6, a0 + 6], -1).reshape(-1, 4))
        v.append(tube.reshape(-1, 3))
    m = material(color, 0.62)
    return _as_object(name, _stand(np.concatenate(v)), np.concatenate(f), m)


def _turn_up(on, right, out, look, inside, high=4.6, off=0.30, seed=1):
    """The end of a trouser leg turned up: the wrong side of the cloth shows, with a round fold below and a raw edge above."""
    u, down, z = on["flat"].T
    leg = on["part"] == on["parts"].index("leg R" if right else "leg")
    f = on["f"][leg & (down[on["f"]] > out - high).all(1)]
    use, f = np.unique(f, return_inverse=True)
    f = f.reshape(-1, 4)
    n = _outward(on["v"], on["f"])[use]
    rng = np.random.default_rng(seed + right)
    k = ((out - down[use]) / high).clip(0, 1)  # 0 at the fold, 1 at the raw edge
    round_ = np.arctan2(np.sin(u[use] * 0.21 + (z[use] > 0) * np.pi), np.cos(u[use] * 0.21))
    puff = off + 0.10 * np.sin(np.pi * k) + 0.07 * np.sin(round_ * 3 + rng.uniform(0, 6)) * np.sin(np.pi * k) + 0.05 * k * np.sin(round_ * 7 + rng.uniform(0, 6))
    v = on["v"][use] + n * puff[:, None]
    o = _as_object("turn-up", _stand(v), f, inside)
    flat = np.stack([u[use] + 80 * (z[use] < 0), down[use], np.zeros(len(use))], 1)
    _keep(o, "flat", flat)
    _keep(o, "seam", np.stack([np.minimum(u[use], np.maximum(on["wide"][use] - u[use], 0)), down[use], np.zeros(len(use))], 1))
    _keep(o, "edge", np.stack([np.full(len(use), 99.0), u[use], np.zeros(len(use))], 1))
    _keep(o, "rib", np.zeros((len(use), 3)))
    _keep(o, "worn", 0.25 + 0.5 * _ease(k, 0.12, 0.0) + 0.4 * _ease(k, 0.9, 1.0))
    m = o.modifiers.new("thick", "SOLIDIFY")
    m.thickness, m.offset, m.use_rim, m.use_even_offset = 0.0016, 1, True, False
    here = dict(v=v, f=f, flat=flat)
    edge = lambda low: _hem(here, inside if low else inside, 0.26 if low else 0.10, (k < 0.12) if low else (k > 0.80), "turn-up", 10)
    return [o] + edge(True) + edge(False)


def _jeans_details(on, cut, look, thread="#b9782f", loops=True, seed=1):
    """What makes jeans of a pair of trousers: belt loops, the fly, slanting pockets with their double seam, back pockets, rivets."""
    made = []
    u, down, z = on["flat"].T
    first, band = cut.first, cut.band
    top = first - (cut.waist - cut.fork[1])  # where the waistband begins, measured down the leg
    whole = lambda layer, right: (np.stack([u, -down], 1), np.isin(on["part"], [i for i, n in enumerate(on["parts"]) if n.endswith(" R") == right and n.split(" ")[0] in ("top", "waistband", "leg")]) & (z[on["f"]] * layer > 0.0).all(1))
    for right in (False, True):
        front, back = whole(1, right), whole(-1, right)
        wide = float(np.median(on["wide"][np.abs(down - top - 2) < 1.5]))
        # the slanting pocket: a curved opening from the waistband to the outer seam
        mouth = _through([(wide * 0.50, -(top + 0.3)), (wide * 0.60, -(top + 4.2)), (wide * 0.80, -(top + 7.0)), (wide * 0.985, -(top + 7.8))])
        made.append(_stitched("pocket seam", on, front, mouth, thread, rows=(-0.25, -0.85)))
        for at in (mouth[0] + [0.3, -0.8], mouth[-1] + [-0.9, 0.7]):
            p, way = _lie_on([at], on, front, 0.06)
            made += [_loop("rivet", p[0], way[0], 0.22, 0.11, material("#a86f45", 0.35, 1.0), 14)]
        # the back pocket, with the yoke's seam above it
        y0 = -(top + 9.0)
        made.append(_patch("back pocket", on, back, [(wide * 0.30, y0 - 13.0), (wide * 0.74, y0 - 13.0), (wide * 0.80, y0), (wide * 0.24, y0)], look, 0.10, open_="t"))
        made.append(_stitched("yoke seam", on, back, [(0.4, -(top + 7.0)), (wide * 0.5, -(top + 5.4)), (wide * 0.99, -(top + 3.6))], thread, rows=(0.0, 0.6)))
        if loops:
            for x, side in ((0.36, front), (0.98, front), (0.02, back)) if not right else ((0.36, front), (0.98, front)):
                x0 = wide * x
                line = np.stack([np.full(9, x0), np.linspace(-(top + 1.0), -(top - band - 0.35), 9)], 1)
                p, way = _lie_on(line, on, side, 0.0)
                lift = np.array([0.12, 0.30, 0.52, 0.60, 0.62, 0.60, 0.52, 0.30, 0.12])
                across = _unit(np.cross(way, np.gradient(p, axis=0)))
                w = np.linspace(-0.55, 0.55, 5)
                q = p[:, None] + across[:, None] * w[None, :, None] + way[:, None] * (lift[:, None] - 0.10 * (w[None] / 0.55) ** 4)[..., None]
                i = np.arange(45).reshape(9, 5)
                o = _as_object("belt loop", _stand(q.reshape(-1, 3)), np.stack([i[:-1, :-1], i[:-1, 1:], i[1:, 1:], i[1:, :-1]], -1).reshape(-1, 4), look)
                none = np.zeros(45)
                a, b = np.meshgrid(w, np.linspace(0, band + 1.3, 9))
                _keep(o, "flat", np.stack([a.ravel() + x0, b.ravel(), none], 1))
                _keep(o, "seam", np.stack([0.55 - np.abs(a.ravel()) + 0.12, b.ravel(), none], 1))
                _keep(o, "edge", np.stack([none + 99, none, none], 1))
                _keep(o, "rib", np.zeros((45, 3)))
                _keep(o, "worn", none + 0.7)
                m = o.modifiers.new("finer", "SUBSURF")
                m.levels = m.render_levels = 2
                m = o.modifiers.new("thick", "SOLIDIFY")
                m.thickness, m.offset = 0.0018, 1
                made.append(o)
    front = whole(1, False)
    fly = [(3.6, -(top + 0.2)), (3.7, -(top + 9.0)), (3.0, -(top + 12.0)), (0.3, -(top + 14.2))]
    made.append(_stitched("fly seam", on, front, fly, thread, rows=(0.0, 0.6)))
    p, way = _lie_on([(0.9, -(top - band * 0.5))], on, front, 0.10)
    made += [_loop("button", p[0], way[0], 0.50, 0.24, material("#9c7a55", 0.32, 1.0), 22), _loop("button", p[0], way[0], 0.16, 0.16, material("#8a6a48", 0.32, 1.0), 14)]
    return made


def _loop(name, middle, way, radius, thick, look, sides=20):
    """A small ring: an eyelet, a buckle's ring. Centimetres."""
    w = _unit(np.asarray(way, float))
    x = _unit(np.cross(w, [0.31, 0.9, 0.2]))
    y = np.cross(w, x)
    t, a = np.meshgrid(np.arange(sides) * 2 * np.pi / sides, np.arange(8) * np.pi / 4, indexing="ij")
    r = radius + np.cos(a) * thick
    v = np.asarray(middle, float) + (np.cos(t) * r)[..., None] * x + (np.sin(t) * r)[..., None] * y + (np.sin(a) * thick)[..., None] * w
    i = np.arange(sides * 8).reshape(sides, 8)
    j, k = np.roll(i, -1, 0), np.roll(i, -1, 1)
    f = np.stack([i, j, np.roll(j, -1, 1), k], -1).reshape(-1, 4)
    return _as_object(name, _stand(v.reshape(-1, 3)), f, look)


def _strings(hood_on, top_tree, ahead, look, metal, long=(18.0, 20.0), seed=1, radius=0.20, pair=0.0, eye=(1.5, 2.4), drift=(0.0, 0.0), close=(0.05, 0.46)):
    """The two cords of a hood: out of their eyelets, down over the chest, a metal tip at each end. ahead: where the chest looks.
    pair: each cord doubled, as a long thin loop: its two halves leave the eyelet this far apart, come together on the way down and hang side by side. eye: where the
    eyelets are, in from the hood's front edge and up from the neckline (one place, or the left and the right one). drift: how far the left and the right one have slid sideways by their ends, to the left.
    close: between which shares of its length a doubled cord comes together."""
    out, rng = [], np.random.default_rng(seed)
    flat = hood_on["flat"]
    f = _unit(np.asarray(ahead, float) * [1, 0, 1])
    for s, l, off, at in zip((1, -1), long, drift, eye if np.ndim(eye) == 2 else (eye, eye)):
        where = (flat[:, :2], (flat[hood_on["f"]][..., 2] * s > 0.05).all(1))
        hole, way = _lie_on([at], hood_on, where, 0.05)
        out.append(_loop("eyelet", hole[0], way[0], 0.42, 0.11, metal))
        p = [hole[0] - way[0] * 0.3, hole[0] + way[0] * 0.45]
        side = np.cross([0, 1.0, 0], f)
        now, far = hole[0] + way[0] * 0.5, None
        for k in range(1, int(l) + 1):
            now = now + [0, -1.0, 0] + side * (rng.normal(0, 0.02) + 0.04 * s * math.sin(k * 0.35 + s) + off / l)
            h = top_tree.ray_cast(Vector(now + f * 14), Vector(-f), 30)
            if h[0] is not None:
                deep = (np.array(h[0]) - now) @ f + radius * 0.8
                now = now + f * max(deep, -0.10)  # it lies on the cloth, and swings free where the chest falls away
            p.append(now)
        q = np.array(p)  # its own weight keeps it straight: it rests on what stands out and passes over the dips between
        far = q[2:] @ f
        for _ in range(60):
            far[1:-1] = np.maximum(far[1:-1], (far[:-2] + far[2:]) / 2)
        q[2:] += (far - q[2:] @ f)[:, None] * f
        p = list(q)
        if pair:
            m = _line(np.array(p), len(p) * 3)
            t = np.arange(len(m)) / (len(m) - 1.0)
            open_ = radius * 1.02 + pair / 2 * _ease(t, 0.0, 0.06) * (1 - _ease(t, *close))
            for half in (1, -1):
                w = m + side * (open_ * half)[:, None] + f * radius * 0.6
                w[-1] = w[-1] + [0, 0.25 * (half + 1), 0]  # cut at a slant
                out.append(_cord("string", list(w), radius, look))
            continue
        out.append(_cord("string", p, radius, look))
        out.append(_cord("tip", [p[-1] + (p[-2] - p[-1]) * 0.6, p[-1], p[-1] + (p[-1] - p[-2]) * 0.9], radius * 1.12, metal, tight=3))
    return out


def _sewn_on(hood, q, v, near=5.0):
    """The hood's lower edge brought back onto the neckline of the finished top (its points v), and what is close to it brought along."""
    from mathutils.kdtree import KDTree
    tree = KDTree(len(v))
    for i, p in enumerate(v):
        tree.insert(p, i)
    tree.balance()
    held = hood.hold
    off = np.array([np.array(tree.find(q[i])[0]) - q[i] for i in held])
    d = np.linalg.norm(q[:, None] - q[held][None], axis=2)
    w = 1 / (d + 0.3) ** 3
    w /= w.sum(1, keepdims=True)
    return q + (w @ off) * (1 - _ease(d.min(1), 0.0, near))[:, None]


def _hem(on, look, radius=0.4, free=None, name="hem", sides=12):
    """Cloth turned over at an open edge: a soft round border. free: which points may belong to the edge (all of them if left out)."""
    f = on["f"]
    e, n = np.unique(np.sort(np.concatenate([f[:, [0, 1]], f[:, [1, 2]], f[:, [2, 3]], f[:, [3, 0]]]), 1), axis=0, return_counts=True)
    e = e[(n == 1) & (e[:, 0] != e[:, 1])]
    if free is not None:
        e = e[free[e].all(1)]
    beside = {}
    for a, b in e:
        beside.setdefault(int(a), []).append(int(b))
        beside.setdefault(int(b), []).append(int(a))
    made, seen = [], set()
    for start in sorted(beside, key=lambda i: len(beside[i])):
        if start in seen:
            continue
        way = [start]
        seen.add(start)
        while True:
            to = [i for i in beside[way[-1]] if i not in seen]
            if not to:
                break
            way.append(to[0])
            seen.add(to[0])
        if len(way) < 8:
            continue
        p = on["v"][way]
        for _ in range(4):
            p[1:-1] = p[1:-1] * 0.5 + (p[:-2] + p[2:]) * 0.25
        out, t = _outward(on["v"], f)[way], _unit(np.gradient(p, axis=0))
        out = _unit(out - t * (out * t).sum(1, keepdims=True))
        in_ = np.cross(t, out)
        c = on["v"][np.unique(f[np.isin(f, way).any(1)])].mean(0) - p.mean(0)
        k = np.arange(sides) * 2 * np.pi / sides
        q = (p[:, None] - out[:, None] * radius * 0.35 + out[:, None] * (np.cos(k) * radius * 0.85)[None, :, None] + in_[:, None] * (np.sin(k) * radius * 1.15)[None, :, None]).reshape(-1, 3)
        i, j = np.meshgrid(np.arange(len(p) - 1), np.arange(sides), indexing="ij")
        a0, a1 = (i * sides + j).ravel(), (i * sides + (j + 1) % sides).ravel()
        o = _as_object(name, _stand(q), np.stack([a0, a1, a1 + sides, a0 + sides], 1), look)
        run = np.repeat(np.r_[0, np.cumsum(np.linalg.norm(np.diff(p, axis=0), axis=1))], sides)
        _keep(o, "flat", np.stack([np.tile(k * radius, len(p)) + 60, run, np.zeros(len(q))], 1))
        for m in ("seam", "edge"):
            _keep(o, m, np.stack([np.full(len(q), 99.0), run, np.zeros(len(q))], 1))
        _keep(o, "rib", np.zeros((len(q), 3)))
        _keep(o, "worn", np.zeros(len(q)))
        made.append(o)
    return made


def _hood(cut, top, body, pose, others, cloth="fleece", size=1.4, high=33.0, deep=25.0, crown_=13.0, seed=1, stand=6.5, settle=True, vee=4.0, nape=2.5, over=0.0, grip=(0.02, 0.3, 0.5), round_=1.0, kept=None):
    """A hood sewn to the neckline of a top, lying on the back. From the neckline its cloth goes out over the shoulders and down the back, turns round,
    comes up again on the outside, and its front edge stands round the neck. others: what it lies on, the body first, (points, faces) in centimetres. vee: how far its front edges slant back from the throat, stand: how high it stands beside the neck, nape: behind it,
    over: how far it sinks outward over its own seam beside the neck, grip: how it holds on to what it lies on while it settles, in three steps.
    round_: more than 1: more of its cloth lies round the neck and less down the back. kept: from where to where round the neck (0 behind, 1 the throat)
    its lower fold stays where it was laid, as after somebody has pulled it straight. Gives its cut and its points."""
    # the neckline, from the nape round to the middle of the front, both ways
    e, n = np.unique(np.sort(np.concatenate([cut.faces[:, [0, 1]], cut.faces[:, [1, 2]], cut.faces[:, [2, 3]], cut.faces[:, [3, 0]]]), 1), axis=0, return_counts=True)
    e = e[n == 1]
    m = cut.flat
    ring = e[((np.abs(m[e][..., 0]) < cut.neckline[0] + 0.5) & (m[e][..., 1] > cut.neckline[1] - 0.5)).all(1)]
    where = np.unique(ring)
    c = top[where].mean(0)
    chest = pose[0][body.at["spine01"]]
    local = (top[where] - c) @ chest  # across, up, ahead of the chest
    around = np.degrees(np.arctan2(local[:, 0], -local[:, 2]))  # 0 at the nape, 180 in front
    order = np.argsort(around)
    line = top[where][order]
    line, around = np.concatenate([line[-1:], line, line[:1]]), np.r_[around[order][-1] - 360, around[order], around[order][0] + 360]
    half = int(round(np.linalg.norm(np.diff(line, axis=0), axis=1).sum() / 2 / size))
    rows = int(round(high / size))
    dense = np.linspace(-178, 178, 721)
    base = _line(np.stack([np.interp(dense, around, line[:, i]) for i in range(3)], 1), 2 * half)
    # flat on the table: two panels, sewn along the back and over the round crown
    long = np.linalg.norm(np.diff(base, axis=0), axis=1).sum() / 2
    bow = np.linspace(0, np.pi / 2, 24)
    crown = np.stack([crown_ * (1 - np.cos(bow)), high - crown_ + crown_ * np.sin(bow)], 1)
    side = _net(_line([(0, 0), (long, 0)], half), _line([(crown_, high), (deep, high)], half), _line(np.concatenate([[(0, 0)], crown]), rows), _line(_through([(long, 0), (min(long, deep) - vee, high * 0.32), (deep - vee * 0.5, high * 0.68), (deep, high)]), rows))
    u, w = np.meshgrid(np.linspace(-1, 1, 2 * half + 1), np.linspace(0, 1, rows + 1))
    a, s = np.abs(u), np.sign(u)
    panel = side[:, np.abs(np.arange(2 * half + 1) - half)]
    r = np.concatenate([panel, (s * 0.4)[..., None]], -1)
    r[-1, :, 2] = 0
    flat = np.stack([panel[:, :1, 0] - panel[..., 0], panel[..., 1], s], -1)
    k = np.arange(u.size).reshape(u.shape)
    weld = k.copy()
    weld[-1] = np.minimum(k[-1], k[-1][::-1])  # over the top the two sides are one
    f = np.stack([weld[:-1, :-1], weld[:-1, 1:], weld[1:, 1:], weld[1:, :-1]], -1).reshape(-1, 4)[:, ::-1]
    used, back = np.unique(f, return_inverse=True)
    hood = _Cut()
    hood.faces, hood.part, hood.parts = back.reshape(-1, 4), np.zeros(len(f), int), ["hood"]
    hood.rest, hood.map, hood.seam = r.reshape(-1, 3)[used], flat.reshape(-1, 3)[used], (a.reshape(-1)[used] < 1e-6) | (w.reshape(-1)[used] > 1 - 1e-6)
    hood.hold = np.where(w.reshape(-1)[used] < 1e-6)[0]
    hood.u, hood.w, hood.deep, hood.side = u.reshape(-1)[used], w.reshape(-1)[used], deep, s.reshape(-1)[used]
    hood.stiff = np.where(hood.seam, 0.1, np.where(a.reshape(-1)[used] > 1 - 2.6 / deep, 1.0, 0.3))  # a hood is double cloth, and the channel of its cord is double again

    def marks(q):
        """Its front edge is a channel for the cord."""
        far = np.full(len(q), 99.0)
        return dict(seam=np.stack([far, q[:, 1]], 1), edge=np.stack([np.abs(q[:, 0] - 2.4), q[:, 1]], 1), rib=np.zeros((len(q), 2)))

    hood.marks = marks
    if not settle:
        return hood, None
    # each line across the cloth from the neckline to the front edge: how long it is, and how far along it a point lies
    small = 0.004

    def lines(way, count=60):
        """way: at which part of the neckline (0 the nape, 1 the front) a line starts."""
        t = np.linspace(0, 1, count)
        lie = np.clip(way, small, 0.9995)[..., None]
        x, y = lie ** (1 - t) * half, (1 - lie ** (t * round_)) * rows
        i, j = np.minimum(y.astype(int), rows - 1), np.minimum(x.astype(int), half - 1)
        g, h = (y - i)[..., None], (x - j)[..., None]
        at = (side[i, j] * (1 - h) + side[i, j + 1] * h) * (1 - g) + (side[i + 1, j] * (1 - h) + side[i + 1, j + 1] * h) * g
        return np.concatenate([np.zeros(at.shape[:-2] + (1,)), np.cumsum(np.linalg.norm(np.diff(at, axis=-2), axis=-1), -1)], -1)

    ways = a * (1 - w) ** (1 / round_)
    far = lines(ways)
    lie, up_ = np.log(np.clip(ways, small, 0.9995)), (1 - w) ** (1 / round_)
    tau = np.where(a >= up_, 1 - np.log(np.maximum(a, small)) / lie, np.log(np.maximum(up_, small)) / lie).clip(0, 1) * (far.shape[-1] - 1)
    i = np.minimum(tau.astype(int), far.shape[-1] - 2)
    part = np.take_along_axis(far, i[..., None], -1)[..., 0]
    part = (part + (np.take_along_axis(far, i[..., None] + 1, -1)[..., 0] - part) * (tau - i)) / np.maximum(far[..., -1], 1e-6)
    # where such a line goes: out over the shoulders and the back, round, and up again beside the neck
    first = np.cumsum([0] + [len(v) for v, _ in others])
    tree = _ball_tree(np.concatenate([v for v, _ in others]), np.concatenate([g + i for (_, g), i in zip(others, first)]))
    up, behind, step = np.array([0, 1.0, 0]), -chest[:, 2], 0.5

    def near(q):
        h = tree.find_nearest(q)
        return np.array(h[0]), np.array(h[1])

    K, fine = 40, 72
    laid, fold = np.empty((2, K, fine, 3)), np.zeros(K)
    for which, sign in enumerate((-1, 1)):
        for i, way in enumerate(np.linspace(0, 1, K)):
            whole = float(lines(np.array(way))[-1])
            x = half + sign * way * half
            j = min(int(x), 2 * half - 1)
            q = base[j] * (1 - x + j) + base[j + 1] * (x - j)
            out = q - c
            out = _unit(out - chest[:, 1] * (out @ chest[:, 1]))
            low = nape + (2.5 - nape) * way
            tall = min(0.94 * whole, low + (stand - low) * math.sin(math.pi * way) ** 0.7)
            bend = min(4.6, 0.36 * (whole - tall))
            lay = (whole - tall - bend) / 2
            bag = over * math.sin(math.pi * min(1.0, way / 0.62) / 2) * _ease(1.0 - way, 0.0, 0.16)
            if lay < bag:  # beside the neck its cloth sinks outward and hangs over its own seam
                bend = min(bend, 1.6)
                lay = min(bag, 0.45 * (whole - bend))
                tall = whole - bend - 2 * lay
            under, normal, go = [q], [near(q)[1]], out
            for k in range(int(lay / step)):  # thick cloth spans the hollows between neck and shoulder instead of sinking into them
                spot, n = near(q)
                wide = _ease(way, 0.05, 0.55)
                go = out * (0.20 + 0.70 * wide) + behind * 0.35 * (1 - way) - up * (1.2 - 0.6 * wide) * (1 - (1 - _ease(k * step, 0.5, 4.0)) * wide)
                if go @ n < 0 and (q - spot) @ n < 1.0:
                    go = go - n * (go @ n)
                q = q + _unit(go) * step
                spot, n = near(q)
                if (q - spot) @ n < 0.7:
                    q = spot + n * 0.7
                under.append(q)
                normal.append(n)
            normal = np.array(normal)
            for _ in range(6):
                normal[1:-1] = _unit(normal[:-2] + normal[1:-1] + normal[2:])
            path, d, m = list(under), bend / math.pi, len(under) - 1
            path += [under[-1] + go * d * math.sin(t) + normal[-1] * d * (1 - math.cos(t)) for t in np.linspace(0.3, math.pi, 8)] if m else []
            path += [under[j] + normal[j] * (2 * d * j / m + 1.5 * (1 - j / m) + 1.3 * math.sin(math.pi * j / m)) for j in range(m - 1, -1, -1)] if m else []
            q = path[-1]
            for _ in range(max(1, int(tall / step))):
                q = q + _unit(chest[:, 1] + out * 0.22) * step
                spot, n = near(q)
                if (q - spot) @ n < 1.4:
                    q = spot + n * 1.4
                path.append(q)
            laid[which, i] = _line(np.array(path), fine - 1)
            fold[i] = (lay + bend / 2) / whole
    y, x = ways * (K - 1), part.clip(0, 1) * (fine - 1)
    i, j = np.minimum(y.astype(int), K - 2), np.minimum(x.astype(int), fine - 2)
    g, h, z = (y - i)[..., None], (x - j)[..., None], (u > 0).astype(int)
    p = (laid[z, i, j] * (1 - h) + laid[z, i, j + 1] * h) * (1 - g) + (laid[z, i + 1, j] * (1 - h) + laid[z, i + 1, j + 1] * h) * g
    p[:, half] = (p[:, half - 1] + p[:, half + 1]) / 2
    p[0] = base
    p[-1] = (p[-1] + p[-1][::-1]) / 2
    q = p.reshape(-1, 3)[used]
    e = _edges_of(hood.faces)
    count = np.bincount(e.ravel(), minlength=len(q))[:, None]
    for _ in range(3):
        mean = np.stack([np.bincount(e[:, 0], q[e[:, 1], i], len(q)) + np.bincount(e[:, 1], q[e[:, 0], i], len(q)) for i in range(3)], 1) / count
        held = q[hood.hold]
        q = q * 0.5 + mean * 0.5
        q[hood.hold] = held
    q += np.random.default_rng(seed).normal(0, 0.06, q.shape)
    q[hood.hold] = held
    solid = [(_Solid(g, shut=not i), lambda t, v=np.asarray(v, float): v) for i, (v, g) in enumerate(others)]
    fast = hood.hold
    if kept:
        way, there = ways.reshape(-1)[used], part.reshape(-1)[used]
        by = np.interp(way, np.linspace(0, 1, K), fold)
        reach = np.interp(way, np.linspace(0, 1, K), [float(lines(np.array(k))[-1]) for k in np.linspace(0, 1, K)])
        on_fold = (np.abs(there - by) * reach < size * 0.55) & (way > kept[0]) & (way < kept[1])
        fast = np.concatenate([hood.hold, np.setdiff1d(np.where(on_fold)[0], hood.hold)])
        held = np.concatenate([held, q[fast[len(hood.hold):]]])
    weave = _Weave(hood.rest, hood.faces, cloth, fast, stiff=hood.stiff)
    q = _let_hang(weave, q, solid, [(0, 1, 60, 5, 12, grip[0]), (1, 2, 50, 5, 12, grip[1]), (2, 3, 30, 5, 25, grip[2])], room=0.6, told=lambda t: held)
    return hood, q


def _zip(on, where, line, metal="#8f9296", tape="#17181a", teeth=0.24, wide=1.5, open_=0.0, pull=True):
    """A zip along a line on the flat cloth (from below upwards): tape, two rows of teeth that lock into each other, a slider with its puller."""
    q = _through(np.array(line, float), 24)
    far = np.linalg.norm(np.diff(q, axis=0), axis=1).sum()
    made = []
    n = max(4, int(far / 0.5))
    mid = _line(q, n)
    way = _unit(np.gradient(mid, axis=0))
    side = np.stack([-way[:, 1], way[:, 0]], 1)
    k = np.linspace(-0.5, 0.5, 7)
    flat = (mid[:, None] + side[:, None] * (k * wide)[None, :, None]).reshape(-1, 2)
    p, out = _lie_on(flat, on, where, 0.0)
    p += out * (0.05 + 0.03 * (np.abs(np.tile(k, n + 1)) < 0.2))[:, None]
    i = np.arange((n + 1) * 7).reshape(n + 1, 7)
    o = _as_object("zip tape", _stand(p), np.stack([i[:-1, :-1], i[:-1, 1:], i[1:, 1:], i[1:, :-1]], -1).reshape(-1, 4), _fabric("twill", tape, crumpled=0.0))
    d = (0.5 - np.abs(np.tile(k, n + 1))) * wide
    none = np.zeros(len(p))
    _keep(o, "flat", np.c_[flat, none])
    _keep(o, "seam", np.stack([none + 99, none, none], 1))
    _keep(o, "edge", np.stack([d + 0.25, np.repeat(np.linspace(0, far, n + 1), 7), none], 1))
    _keep(o, "rib", np.zeros((len(p), 3)))
    _keep(o, "worn", none)
    made.append(o)
    # its teeth: small blocks, each half a step behind the one on the other side
    n = max(4, int(far * (1 - open_) / teeth))
    t = (np.arange(n) + 0.5) / n * (1 - open_)
    whole = _line(q, 400)
    at = np.stack([np.interp(t, np.linspace(0, 1, 401), whole[:, j]) for j in (0, 1)], 1)
    go = _unit(np.gradient(at, axis=0))
    s = np.where(np.arange(n) % 2 == 0, 1.0, -1.0)
    c, out = _lie_on(at + np.stack([-go[:, 1], go[:, 0]], 1) * (s * 0.075)[:, None], on, where, 0.14)
    along = _unit(np.gradient(_line(c, n - 1) if n > 8 else c, axis=0))
    across = _unit(np.cross(along, out))
    along = np.cross(out, across)
    box = np.array([(a, b, h) for h in (-0.5, 0.5) for a, b in ((-0.5, -0.5), (0.5, -0.5), (0.5, 0.5), (-0.5, 0.5))]) * [0.30, teeth * 0.62, 0.17]
    box[4:, :2] *= 0.72  # rounded off above
    v = (c[:, None] + across[:, None] * box[None, :, :1] + along[:, None] * box[None, :, 1:2] + out[:, None] * box[None, :, 2:]).reshape(-1, 3)
    f = np.array([(4, 5, 6, 7), (0, 1, 5, 4), (1, 2, 6, 5), (2, 3, 7, 6), (3, 0, 4, 7)])
    steel = material(metal, 0.32, 1.0)
    made.append(_as_object("zip teeth", _stand(v), (f[None] + np.arange(n)[:, None, None] * 8).reshape(-1, 4), steel))
    if pull:
        c, out = _lie_on([_line(q, 400)[int(400 * (1 - open_)) - 2]], on, where, 0.30)
        (c,), (out,) = c, out
        up = np.array([0, 1.0, 0])
        up = _unit(up - out * (up @ out))
        w = np.cross(up, out)
        hexa = lambda m, a, b, h, small=0.8: np.array([m + w * x * a + up * y * b + out * z * h for z, r in ((-0.5, 1.0), (0.5, small)) for x, y in ((-0.5 * r, -0.5 * r), (0.5 * r, -0.5 * r), (0.5 * r, 0.5 * r), (-0.5 * r, 0.5 * r))])
        f = np.array([(4, 5, 6, 7), (0, 1, 5, 4), (1, 2, 6, 5), (2, 3, 7, 6), (3, 0, 4, 7), (3, 2, 1, 0)])
        parts = [hexa(c, 0.85, 1.0, 0.34), hexa(c + out * 0.26, 0.28, 0.75, 0.20), hexa(c + out * 0.24 - up * 1.15, 0.62, 1.9, 0.13, 0.9)]
        o = _as_object("zip puller", _stand(np.concatenate(parts)), np.concatenate([f + 8 * k for k in range(len(parts))]), steel)
        m = o.modifiers.new("round", "BEVEL")
        m.width, m.segments = 0.0004, 3
        made.append(o)
    return made


def _emblem(on, where, middle, size=6.0, thread="#8d949b", ground="#2b2e33", words="KINGMAKER"):
    """A round badge stitched on: a rolled edge, a ring, our own crown in thick thread, a word below."""
    made = []
    a = np.arange(48) * np.pi / 24
    r = np.array([0.0, 0.25, 0.5, 0.75, 0.92, 1.0]) * size / 2
    flat = np.array(middle, float) + np.concatenate([np.stack([np.cos(a) * q, np.sin(a) * q], 1) for q in r])
    p, out = _lie_on(flat, on, where, 0.0)
    p += out * np.repeat([0.16, 0.16, 0.16, 0.16, 0.15, 0.05], 48)[:, None]
    i, j = np.meshgrid(np.arange(len(r) - 1), np.arange(48), indexing="ij")
    f = np.stack([i * 48 + j, (i + 1) * 48 + j, (i + 1) * 48 + (j + 1) % 48, i * 48 + (j + 1) % 48], -1).reshape(-1, 4)
    o = _as_object("badge", _stand(p), f, _fabric("twill", ground, crumpled=0.0))
    none = np.zeros(len(p))
    _keep(o, "flat", np.c_[flat * 1.0, none])
    _keep(o, "seam", np.stack([none + 99, none, none], 1))
    _keep(o, "edge", np.stack([none + 99, none, none], 1))
    _keep(o, "rib", np.zeros((len(p), 3)))
    _keep(o, "worn", none)
    made.append(o)
    k = size / 6.0
    crown = np.array([(-1.02, -0.70), (1.02, -0.70), (1.34, 0.52), (0.60, -0.02), (0.0, 0.86), (-0.60, -0.02), (-1.34, 0.52), (-1.02, -0.70)]) * 1.05 * k + [0, 0.05]
    round_ = lambda q: np.stack([np.cos(a), np.sin(a)], 1)[list(range(48)) + [0]] * q
    lines = [(round_(size * 0.485), 0.30), (round_(size * 0.385), 0.13), (crown, 0.17), (np.array([(-1.0, -1.12), (1.0, -1.12)]) * 1.05 * k, 0.17)]
    # satin stitch: threads side by side across each line
    v, f, first = [], [], 0
    for line, wide in lines:
        q = np.asarray(line, float) + middle
        n = int(np.linalg.norm(np.diff(q, axis=0), axis=1).sum() / 0.055)
        at = _line(q, n)
        t = _unit(np.gradient(at, axis=0))
        side = np.stack([-t[:, 1], t[:, 0]], 1)
        u = np.linspace(-1, 1, 5)
        c, out = _lie_on((at[:, None] + side[:, None] * (u * wide * 0.5)[None, :, None] + t[:, None] * (u * 0.03)[None, :, None]).reshape(-1, 2), on, where, 0.0)
        c = c + out * np.tile(0.15 + 0.10 * np.sqrt(np.maximum(1 - u ** 2, 0)), len(at))[:, None]
        c, out = c.reshape(-1, 5, 3), out.reshape(-1, 5, 3)
        along = _unit(np.gradient(c, axis=1))
        b = _unit(np.cross(along, out))
        m = np.arange(5) * 2 * np.pi / 5
        tube = c[:, :, None] + (b[:, :, None] * np.cos(m)[None, None, :, None] + out[:, :, None] * np.sin(m)[None, None, :, None]) * 0.032
        i, j, h = np.meshgrid(np.arange(len(at)), np.arange(4), np.arange(5), indexing="ij")
        a0, a1 = first + (i * 5 + j) * 5 + h, first + (i * 5 + j) * 5 + (h + 1) % 5
        f.append(np.stack([a0, a1, a1 + 5, a0 + 5], -1).reshape(-1, 4))
        v.append(tube.reshape(-1, 3))
        first += tube.size // 3
    look = material(thread, 0.45)
    look.node_tree.nodes["Principled BSDF"].inputs["Sheen Weight" if "Sheen Weight" in look.node_tree.nodes["Principled BSDF"].inputs else "Sheen"].default_value = 0.3
    made.append(_as_object("badge thread", _stand(np.concatenate(v)), np.concatenate(f), look))
    if words:
        made.append(_printed(words, on, where, tuple(np.array(middle, float) - [0, size * 0.5 + 1.1 * k]), 0.85 * k, 6.2 * k, look, lift=0.10, fine=0.4, straight=False))
    return made


def _sleeve_of(on, cut, right=False):
    """The outside of a sleeve spread flat round its top line, as one sees it standing beside the person: to the right, and up the arm."""
    flat = on["flat"]
    z = flat[:, 2]
    s = -1 if right else 1
    one = flat[:, :2] * [s, 1]
    al, ac = (one - cut.tip) @ cut.way, (one - cut.tip) @ cut.down_
    where = np.stack([np.where((z >= 0) == right, 1, -1) * ac, -al], 1)
    ok = (on["part"] == on["parts"].index("sleeve R" if right else "sleeve")) & (np.abs(where[on["f"]][..., 0]) < 13).all(1)
    return where, ok


def _jacket_details(on, cut, look, metal="#7d8084", badge=True, thread=None, dark="#17181a", seed=1):
    """What makes a jacket of a top: a zip down the front, slanting pockets with a zip, a yoke across the back, topstitching, a badge on the sleeve."""
    made = []
    front = _front_of(on)
    z = on["flat"][:, 2]
    back = on["flat"][:, :2], (z[on["f"]] < -0.05).all(1) & (on["part"] == on["parts"].index("body"))
    y = on["flat"][:, 1]
    low, neck = y.min(), cut.neckline[1]
    thread = thread or dark
    made += _zip(on, front, [(0, low + 0.6), (0, low + (neck - low) * 0.5), (0, neck - 1.0)], metal, dark)
    made.append(_stitched("placket", on, front, [(0, low + 1), (0, (low + neck) / 2), (0, neck - 1.5)], thread, rows=(1.25, -1.25)))
    wide = cut.body_half
    for s in (1, -1):
        a, b = (s * wide * 0.52, low + 22.0), (s * wide * 0.80, low + 8.5)
        made += _zip(on, front, [b, a], metal, dark, wide=1.2)
        made.append(_stitched("pocket seam", on, front, [b, a], thread, rows=(0.95, -0.95)))
    made.append(_stitched("yoke", on, back, [(-wide * 0.93, neck - 13.0), (0, neck - 14.5), (wide * 0.93, neck - 13.0)], thread, rows=(0.0, 0.6)))
    if badge:
        made += _emblem(on, _sleeve_of(on, cut), (-1.5, -9.5), 5.6)
    return made


def _scarf(body, pose, solid, wind=(-1.0, 0.1, -0.35), color="#b9a88f", wide=32.0, tails=(78.0, 60.0), turns=1.2, start=150.0, cloth="wool", size=1.5, fringe=10.0, seed=1, detail=1):
    """A long scarf: gathered in folds round the neck, its two fringed ends blown by the wind. wind: where it blows to and how hard (1 is a good breeze),
    solid: what it lies on, (points, faces) in centimetres. start: where round the neck the first end leaves, degrees (0 is the person's left, 90 in front). Centimetres, posed."""
    rng = np.random.default_rng(seed)
    i = body.at["neck01"]
    R, P = pose[0][i], pose[1][i]
    side, up, ahead = R[:, 0], R[:, 1], R[:, 2]
    blow = np.asarray(wind, float)
    loop = turns * 2 * np.pi * 9.6
    long = tails[0] + loop + tails[1]
    n, m = int(round(long / size)), int(round(wide / size))
    s, x = np.linspace(0, long, n + 1), np.linspace(-0.5, 0.5, m + 1)
    # the middle line: an end in the wind, round the neck, the other end in the wind
    a0 = math.radians(start)
    ring = lambda k: P + up * (1.6 + 2.6 * k) + (np.cos(a0 + k * turns * 2 * np.pi) * side + np.sin(a0 + k * turns * 2 * np.pi) * ahead) * (8.6 + 1.9 * k) - ahead * 0.8
    line = np.empty((n + 1, 3))
    inside = (s >= tails[0]) & (s <= tails[0] + loop)
    line[inside] = [ring((q - tails[0]) / loop) for q in s[inside]]
    first, last = np.where(inside)[0][[0, -1]]
    for at, step, stop, turn in ((first, -1, -1, 1.0), (last, 1, n + 1, -1.0)):
        go = _unit(line[at] - line[at - step])
        swing, beat = rng.uniform(0, 6.28), rng.uniform(46, 62)
        for k in range(at + step, stop, step):
            far = abs(s[k] - s[at])
            flap = _unit(np.cross(blow, [0.2, 1.0, 0.1])) * math.sin(far / beat * 2 * np.pi + swing) * 0.55 * _ease(far, 5, 50) + np.array([0, 1.0, 0]) * math.sin(far / beat * 4.4 + swing * 1.7) * 0.30 * _ease(far, 10, 50)
            go = _unit(go * 0.80 + (_unit(blow) + flap) * 0.20)
            line[k] = line[k - step] + go * size
    t = _unit(np.gradient(line, axis=0))
    high = np.empty_like(line)  # which way its breadth lies
    q = up.copy()
    far = np.maximum(s[first] - s, s - s[last]).clip(0)
    for k in range(n + 1):
        want = up * (1 - _ease(far[k], 0, 40)) + (np.array([0, 1.0, 0]) + 0.6 * np.sin(s[k] / 31.0 + seed) * ahead) * _ease(far[k], 0, 40)
        high[k] = _unit(want - t[k] * (want @ t[k]))
    out = np.cross(t, high)
    tall = 7.5 + (wide * 0.80 - 7.5) * _ease(far, 4, 58)  # gathered at the neck, spread out in the wind
    folds = 2.5
    deep = np.sqrt(np.maximum(wide ** 2 - tall ** 2, 0)) / (2 * np.pi * folds) * 1.35
    wave = np.sin(2 * np.pi * folds * x[None] + 0.9 * np.sin(s / 17.0 + seed)[:, None] + seed)
    p = line[:, None] + high[:, None] * (x[None] * tall[:, None])[..., None] + out[:, None] * (wave * deep[:, None])[..., None]
    k = np.arange((n + 1) * (m + 1)).reshape(n + 1, m + 1)
    c = _Cut()
    c.faces = np.stack([k[:-1, :-1], k[:-1, 1:], k[1:, 1:], k[1:, :-1]], -1).reshape(-1, 4)
    flat = np.stack(np.broadcast_arrays(x[None] * wide, s[:, None], 0.0), -1).reshape(-1, 3)
    c.rest, c.map, c.part, c.parts = flat.copy(), flat, np.zeros(len(c.faces), int), ["scarf"]
    c.marks = lambda q: dict(seam=np.stack([np.full(len(q), 99.0), q[:, 1]], 1), edge=np.stack([wide / 2 - np.abs(q[:, 0]) + 0.3, q[:, 1]], 1), rib=np.zeros((len(q), 2)))
    q = p.reshape(-1, 3) + rng.normal(0, 0.05, (len(flat), 3))
    tree = _ball_tree(np.concatenate([v for v, _ in solid]), np.concatenate([f + b for (_, f), b in zip(solid, np.cumsum([0] + [len(v) for v, _ in solid]))]))
    q = _push_out(q, tree, 0.7, c.faces)
    weave = _Weave(c.rest, c.faces, cloth)
    on_ = [(_Solid(f, shut=False), lambda t, v=np.asarray(v, float): v) for v, f in solid]
    q = _let_hang(weave, q, on_, [(0, 1, 40, 5, 20, 0.1), (1, 2, 40, 5, 30, 0.6)], room=0.5, fall=blow + np.array([0, -0.33, 0]))
    look = _fabric(cloth, color, seed=seed)
    o, on = _made_up("scarf", c, q, look, thick=0.30, times=detail)
    # its fringe: threads twisted together, along both ends
    yarn, net = [], q.reshape(n + 1, m + 1, 3)
    for end, before in ((0, 3), (n, n - 3)):
        for u in np.linspace(0, m, int(wide / 0.85)):
            j, g = min(int(u), m - 1), u - min(int(u), m - 1)
            a = net[end, j] * (1 - g) + net[end, j + 1] * g
            go = _unit(a - (net[before, j] * (1 - g) + net[before, j + 1] * g))
            sway, whole = rng.normal(0, 0.22, 3), fringe * rng.uniform(0.85, 1.1)
            for one in range(5):
                w, b, z = np.array(a), go.copy(), [np.array(a)]
                for r in range(9):
                    b = _unit(b * 0.86 + (_unit(blow) * 0.55 + np.array([0, -0.25, 0]) + sway + rng.normal(0, 0.10, 3)) * 0.14)
                    w = w + b * whole / 9
                    spin = one * 2 * np.pi / 5 + r * 1.3
                    z.append(w + (np.cos(spin) * _unit(np.cross(b, [0.1, 1, 0.3])) + np.sin(spin) * _unit(np.cross(b, [1, 0.1, 0.2]))) * 0.09 * (1 + 0.8 * (r == 8)))
                yarn.append(z)
    threads = _strands("fringe", _stand(np.array(yarn).reshape(-1, 3)).reshape(len(yarn), 10, 3), np.full(len(yarn), 0.0013), material(color, 0.95), tip=0.8)
    return [o, threads], on


# ---- one whole person ----

def _ball_tree(v, f):
    from mathutils.bvhtree import BVHTree
    f = np.asarray(f)
    return BVHTree.FromPolygons(np.asarray(v, float).tolist(), [[int(i) for i in q if i >= 0] for q in f])


def _outward(v, faces):
    """Which way the skin looks at every point."""
    a, b, c, d = (v[faces[:, i]] for i in range(4))
    n = np.cross(c - a, np.where((faces[:, 3] >= 0)[:, None], d, c) - b)
    o = np.zeros_like(v)
    for i in range(4):
        ok = faces[:, i] >= 0
        np.add.at(o, faces[ok, i], n[ok])
    return _unit(o)


def _on_neck(body, head, RP, nod=6.0, size=0.96, sit=(0, 0, 0), throat=0.0):
    """Sets the scanned head on the body's neck, in the body's pose. sit: centimetres the head is moved on its neck (to the person's left, up, ahead): chin drawn in, stretched out.
    throat: how many centimetres the front of the neck lies further back than the scan's: a slender neck, a clear angle under the jaw.
    Gives the points of its skin and a way to bring along what moves with the skull."""
    J, (R, P), at = body.joint[:, 0], RP, body.at
    mid = (head.eyes[0][0] + head.eyes[1][0]) / 2
    tilt = _spin((1, 0, 0), nod)
    on = lambda p: (np.asarray(p, float) - mid) @ tilt.T * size + body.eyes.mean(0) + np.array([0, -0.15, 0.45]) + np.asarray(sit, float)
    i = at["head"]
    rigid = lambda p: (on(p) - J[i]) @ R[i].T + P[i]
    q = on(head.v)
    y, z = head.v[:, 1], head.v[:, 2]
    low, high = y + 14.5 + 0.55 * z, y + 7.7 + 0.46 * z  # over the base of the neck, over the base of the skull
    if throat:
        q[:, 2] -= throat * _ease(low, -1.5, 1.5) * _ease(-high, -3.4, -0.8) * _ease(z, -6.0, 0.0)
    t = np.clip(low / np.maximum(low - high, 0.1), 0, 1) * 4
    a = np.floor(t).astype(int).clip(0, 3)
    chain = np.array([at[n] for n in ("spine01", "neck01", "neck02", "neck03", "head")])
    W, r = np.zeros((len(q), len(body.names))), np.arange(len(q))
    W[r, chain[a]] += 1 - (t - a)
    W[r, chain[a + 1]] += t - a
    # what is below the neck lies on the body's own shoulders and chest
    f = body.b["f_shell"]
    tree = _ball_tree(body.v, f)
    for j in np.where(low < 1.0)[0]:
        h = tree.find_nearest(q[j])
        n = np.array(h[1])
        d = (q[j] - np.array(h[0])) @ n
        k = float(_ease(low[j], -5.0, 0.5))
        q[j] = q[j] + n * (d * k + min(d, -0.08) * (1 - k) - d)
        mine = np.zeros(W.shape[1])
        for c in f[h[2]]:
            np.add.at(mine, body.b["bone"][c], body.weight[c] / 4)
        W[j] = W[j] * k + mine * (1 - k)
    turn, shift = _rolled(W, R, P, J)
    return np.einsum("nij,nj->ni", turn, q) + shift, rigid


def _in_sight(v, faces, covers, far=16.0, more=3, ends=None, gone=None):
    """The faces of the skin that no garment covers, and a few rows more so that no edge shows. covers: trees of garments.
    ends: points that are certainly bare, like fingers: what does not hang together with them is skin seen through a gap, and is left out.
    gone: faces that are out of sight anyway, as _deep_in finds them: nothing beyond them hangs together with the ends any more."""
    n = _outward(v, faces)
    use = np.unique(faces[faces >= 0])
    free = np.zeros(len(v), bool)
    for i in use:
        o = Vector(v[i] + n[i] * 0.02)
        free[i] = not any(t.ray_cast(o, Vector(n[i]), far)[0] is not None for t in covers)
    ok = faces >= 0
    show = (free[faces] & ok).any(1)
    if gone is not None:
        show &= ~gone
    if ends is not None:
        reach = np.zeros(len(v), bool)
        reach[ends] = True
        while True:
            near = show & (reach[faces] & ok).any(1)
            n = reach.sum()
            reach[faces[near][ok[near]]] = True
            if reach.sum() == n:
                break
        show = near
    for _ in range(more):
        near = np.zeros(len(v), bool)
        near[faces[show][ok[show]]] = True
        show = (near[faces] & ok).any(1)
        if gone is not None:  # in every row, or the next one starts from beyond them: a shin's rows are five centimetres high
            show &= ~gone
    return show


def _tuck(v, faces, covers, room=0.3, deep=1.6, only=None):
    """What lies under a garment drawn in, so that it never comes through: skin under cloth, trousers under a top.
    covers: trees of what is worn over it. room: how far below the cloth it ends up, deep: how far it may have come through. only: which points to look at."""
    v = np.array(v, float)
    n = _outward(v, faces)
    use = np.unique(faces[faces >= 0]) if only is None else np.asarray(only)
    push = np.zeros(len(v))
    for i in use:
        way = Vector(n[i])
        from_ = Vector(v[i] - n[i] * deep)
        for t in covers:
            h = t.ray_cast(from_, way, deep + room)
            if h[0] is not None:
                push[i] = max(push[i], room - (h[3] - deep))
    e = _edges_of(faces)
    e = e[e[:, 0] >= 0]
    for _ in range(3):  # no steps where the cloth begins
        side = np.zeros(len(v))
        np.maximum.at(side, e[:, 0], push[e[:, 1]])
        np.maximum.at(side, e[:, 1], push[e[:, 0]])
        push = np.maximum(push, side * 0.45)
    keep = np.zeros(len(v), bool)
    keep[use] = True
    return v - n * (push * keep)[:, None]


def _openings(points, faces):
    """The open ends of a garment: a sleeve's, a trouser leg's, the neck's. For each its middle, the way into the garment, and half its width."""
    e, n = np.unique(np.sort(np.concatenate([faces[:, [0, 1]], faces[:, [1, 2]], faces[:, [2, 3]], faces[:, [3, 0]]]), 1), axis=0, return_counts=True)
    e = e[(n == 1) & (e[:, 0] != e[:, 1])]
    group = np.arange(len(points))
    while True:
        low = np.minimum(group[e[:, 0]], group[e[:, 1]])
        new = group.copy()
        np.minimum.at(new, e[:, 0], low)
        np.minimum.at(new, e[:, 1], low)
        if (new == group).all():
            break
        group = new
    out = []
    for k in np.unique(group[e]):
        ring = np.unique(e[group[e[:, 0]] == k])
        if len(ring) < 8:
            continue
        q = points[ring]
        c = q.mean(0)
        way = np.linalg.svd(q - c)[2][2]
        r = np.linalg.norm(q - c, axis=1).mean()
        near = points[np.linalg.norm(points - c, axis=1) < r + 6]
        out.append((c, way if (near.mean(0) - c) @ way > 0 else -way, r))
    return out


def _deep_in(v, faces, openings, limb=2.8, within=16.0):
    """Which faces of a limb lie so far inside a sleeve or a trouser leg that nobody can see them."""
    ok = faces >= 0
    gone = np.zeros(len(faces), bool)
    for c, way, r in openings:
        far, d = np.linalg.norm(v - c, axis=1), (v - c) @ way
        gone |= ((d > 0.7 + 1.6 * max(0.0, r - limb)) & (far < within))[faces].all(1, where=ok)
    return gone


def _skin_marks(o, body, faces):
    """What the skin shader wants to know about arms and legs: where they redden, where they shine."""
    v, at, J = body.v, body.at, body.joint
    red = np.zeros(len(v))
    for s in "LR":
        for i in range(1, 6):
            for j in (1, 2, 3):
                q = J[at["finger%d-%d.%s" % (i, j, s)], 0]
                red = np.maximum(red, 0.8 * np.exp(-((v - q) ** 2).sum(1) / (0.75 if j > 1 else 1.3) ** 2))
            tip = J[at["finger%d-3.%s" % (i, s)], 1]
            red = np.maximum(red, 0.9 * np.exp(-((v - tip) ** 2).sum(1) / 0.9 ** 2))
        for n, w in (("lowerarm01", 3.0), ("lowerleg01", 4.0)):
            red = np.maximum(red, 0.35 * np.exp(-((v - J[at[n + "." + s], 0]) ** 2).sum(1) / w ** 2))
    none = np.zeros(len(v))
    _keep(o, "rest", v)
    _keep(o, "map1", np.stack([none, red, none], 1))
    _keep(o, "map2", np.stack([none, none, none + 0.10], 1))
    _keep(o, "map3", np.stack([none, none, none], 1))
    _keep(o, "nail", body.b["nail"] / 255.0)


def _only(o, show):
    """Leaves out faces of an object without touching its points' numbers."""
    import bmesh
    b = bmesh.new()
    b.from_mesh(o.data)
    b.faces.ensure_lookup_table()
    bmesh.ops.delete(b, geom=[f for f, s in zip(b.faces, show) if not s], context="FACES")
    b.to_mesh(o.data)
    b.free()
    return o


def _a_head(body, RP, sex, age, looks, face, mood, gaze, hair, hair_color, beard, tone, eyes, brows=1.0, seed=1, count=46000, covers=(), nod=6.0, detail=2, heavy=0.0, bone=1.0, traits=(), line=0.0, big=0.96, sit=(0, 0, 0), photo="auto", lively=1.0, throat=0.0, apart=1.0):
    """The whole head as objects, on its body: skin down to the collar, eyes, brows, lashes, hair. lively: how strongly the skin answers to the look on the face. apart: how far from the middle the brows begin."""
    F = _shapes("face")
    photo = _skin_for(sex, looks, age, face) if photo == "auto" else photo
    head = _Head(_who(sex, age, looks, face, heavy, bone=bone, traits=traits), mood, gaze, photo)
    head.hairline, line = _line_moved(head, *np.atleast_1d(line)), 0.0
    skin, rigid = _on_neck(body, head, RP, nod, big, sit, throat)
    out = []
    f = head.faces
    low = np.where(f >= 0, head.v[f][..., 1] + 14.5 + 0.55 * head.v[f][..., 2], 99).min(1) < 3
    if covers:
        skin = _tuck(skin, f, covers, only=np.unique(f[low][f[low] >= 0]))
    o = _as_object("skin", _stand(skin), f, _flesh(tone, beard=beard, age=age, seed=seed, photo=photo, lively=lively), F["uv_skin"])
    n = len(head.maps["lips"])
    pad = lambda a: np.concatenate([a, np.zeros((len(head.v) - n,) + a.shape[1:])])
    if lively:
        for name, a in zip(("lined", "moved"), _lined(head)):
            _keep(o, name, pad(a))
    own_tree, there = _ball_tree(head.v, f), (head.rest[:n, 1] > -9.5) & (head.rest[:n, 1] < 7.5) & ((head.rest[:n, 2] > 1.5) | (head.maps["ear"] > 0.2))
    _keep(o, "hollow", pad(_hollows(head.v[:n], head.normals[:n], [own_tree], only=there) * (1 - 0.7 * head.maps["ear"][:n].clip(0, 1))))  # an ear is thin: light comes through it into its own bowl
    _keep(o, "rest", head.rest)
    for name, three in (("map1", ("lips", "blush", "beard")), ("map2", ("socket", "margin", "oil"))):
        _keep(o, name, np.stack([pad(head.maps[k]) for k in three], 1))
    _keep(o, "map3", np.stack([pad(head.maps["ear"]), pad(head.maps["brow"]), pad(_ease(head.hairline - line, -0.2, 1.2) if hair not in ("bald", None) else np.zeros(n))], 1))
    if covers:
        show = np.ones(len(f), bool)
        show[low] = _in_sight(skin, f[low], covers, 9.0, 2)
        _only(o, show)
    out.append(_finer(o, detail))
    looks_ = _eye_looks(eyes, seed)
    R = RP[0][body.at["head"]]
    size = np.linalg.norm(rigid(np.array([[0, 1.0, 0]])) - rigid(np.array([[0, 0, 0.0]])))
    for c, r in head.eyes:
        for kind, v, g, ring in _eye():
            w = _looking(v, gaze)
            e = _as_object("eye " + kind, _stand(rigid(w * r / 1.458 + c)), g, looks_[kind])
            _keep(e, "rest", v)
            _keep(e, "ring", ring)
            if kind != "front":  # how far the lids reach over it
                ahead = w[:, 2] > 0.55
                _keep(e, "hollow", _hollows(w * r / 1.458 + c, _unit(w), [own_tree], far=0.55, rays=24, only=ahead))
            e.visible_shadow = kind != "front"
            out.append(e)
    w = _as_object("wet", _stand(rigid(head.v)), F["f_wet"], _shine("tear"))
    w.visible_shadow = False
    out.append(w)
    rng = np.random.default_rng(face * 17 + seed)
    who = "woman" if body.sex == "female" else "man"
    dark = {"blond": "light brown", "blonde": "light brown", "white": "grey", "silver": "grey", "jet black": "black"}.get(hair_color, hair_color)
    b, bw = _brows(head, rng, who, brows, apart)
    l, lw = _lashes(head, rng, 1.25 if who == "woman" else 1.0)
    lay = lambda q: _stand(rigid(q.reshape(-1, 3))).reshape(q.shape)
    out += [_strands("brows", lay(b), bw * 0.01 * size, _hair_look(dark, 0.35, "brow")), _strands("lashes", lay(l), lw * 0.01 * size, _hair_look("black", 0.35, "lash"))]
    q, g, at = _lash_band(head, 1.25 if who == "woman" else 1.0)
    band = _as_object("lash band", lay(q), g, _lash_look())
    _keep(band, "flat", at)
    out.append(band)
    if hair not in ("bald", None):
        q, qw, _ = _haircut(head, hair, seed=face * 7 + seed, count=count, line=line)
        out.append(_strands("hair", lay(q), qw * 0.01 * size, _hair_look(hair_color)))
    return head, rigid, out


def _curves_of(d):
    """The movement curves of a thing, in old and new Blender."""
    a = d.animation_data.action
    if hasattr(a, "fcurves"):
        try:
            return list(a.fcurves)
        except Exception:
            pass
    out = []
    for l in a.layers:
        for st in l.strips:
            for bag in st.channelbags:
                out += list(bag.fcurves)
    return out


_SOLE_UP = np.array([[1, 0, 0], [0, 0, -1], [0, 1, 0]], float)  # from the body's measure (y up) to the scene's (z up)


def _on_foot(body, s, wide=1.0, kind="sneaker"):
    """How a shoe sits on one foot of someone who stands: how long and how broad it is, the place below the ankle it stands on, how it is turned, and which points of the body it hides."""
    J, sign = body.joint[body.at["foot." + s], 0], 1 if s == "L" else -1
    legs = np.unique(body.b["f_legs"][body.b["f_legs"] >= 0])
    mine = legs[body.v[legs, 0] * sign > 0]
    low = mine[body.v[mine, 1] < 5.0]
    d = np.array([0, 0, 1.0])
    for _ in range(3):  # the line through the middle of the heel and the middle of the ball of the foot
        c = np.array([d[2], 0, -d[0]])
        a, b = body.v[low] @ d, body.v[low] @ c
        t = (a - a.min()) / np.ptp(a)
        heel, ball = (b[(t > u) & (t < w)] for u, w in ((0.10, 0.24), (0.64, 0.76)))
        d = _unit(d * np.ptp(a) * 0.53 + c * ((ball.min() + ball.max()) - (heel.min() + heel.max())) / 2)
    long, broad = np.ptp(a), min(np.ptp(b), np.ptp(a) * 0.385) * wide
    # what lies below its collar, and all of the instep under its tongue, is not seen; the ankle above a low collar is
    said, k = _SHOES[kind], long / 27.0
    high, top = (k + broad / 10.0) / 2, np.array(sorted(side[-1] for side in _SHOES[kind]["sides"]), float)
    ahead, up = body.v[mine] @ d - a.min() + 1.15 * k, body.v[mine, 1] + said["sole"] * high
    collar = np.interp(ahead, top[:, 0] * k, top[:, 2] * high) - 0.6
    collar = np.where(ahead > 11.6 * k, np.maximum(collar, (top[:, 2].max() + 0.6 * said["tongue"]) * high), collar)
    return long, broad, d * (a.min() + long * 0.25) + c * (b.min() + b.max()) / 2, np.array(_spin((0, 0, 1), math.degrees(math.atan2(d[0], d[2])))), mine[up < collar]


def _one_of(pair, s):
    """What the left or the right foot gets: the same for both, or (left, right)."""
    return pair["LR".index(s)] if isinstance(pair, (tuple, list)) else pair


def _shoe_solid(body, kind="sneaker", wide=1.0):
    """Both shoes as something trousers lie on: a function that gives their points for a pose (in the body's measure), and their faces."""
    J, bones, V, F, n = body.joint[:, 0], [], [], [], 0
    for s in "LR":
        long, broad, below, spin, _ = _on_foot(body, s, wide, _one_of(kind, s))
        made = _far_shoe(_one_of(kind, s), long, broad, 0, 0)
        v, f = made["v"] * ([-1, 1, 1] if s == "R" else [1, 1, 1]), made["f"].copy()
        if s == "R":
            four, three = f[:, 3] >= 0, f[:, 3] < 0
            f[four], f[three, :3] = f[four][:, ::-1], f[three][:, [2, 1, 0]]
        V.append(below - [0, made["sole"] * 100, 0] + v @ (_SOLE_UP.T @ spin).T)
        F.append(np.where(f >= 0, f + n, -1))
        bones.append(body.at["foot." + s])
        n += len(v)

    def at(RP):
        return np.concatenate([(v - J[i]) @ RP[0][i].T + RP[1][i] for v, i in zip(V, bones)])

    return at, np.concatenate(F)


def _sock_on(body, RP, s, high, look, thick=0.16):
    """A knitted sock on one leg, up to high (centimetres above the ground): it has the leg's own shape and bends with the ankle."""
    J, at, legs = body.joint[:, 0], body.at, body.b["f_legs"]
    foot, shin = J[at["foot." + s]], J[at["lowerleg02." + s]]
    tree = _ball_tree(body.v, legs)
    rows, round_ = np.linspace(3.6, high, max(6, int((high - 3.6) / 0.45))), 64
    a = np.arange(round_ + 1) * 2 * np.pi / round_ - np.pi / 2  # it closes at the back of the leg
    q, W = np.zeros((len(rows), round_ + 1, 3)), np.zeros((len(rows), round_ + 1, len(body.names)))
    for i, y in enumerate(rows):
        k = (y - foot[1]) / (shin[1] - foot[1])
        mid = np.array([foot[0] + (shin[0] - foot[0]) * k, y, foot[2] + (shin[2] - foot[2]) * k + 0.8 * (y < foot[1])])
        for j in range(round_):
            d = np.array([math.cos(a[j]), 0, math.sin(a[j])])
            h = tree.ray_cast(Vector(tuple(mid)), Vector(tuple(d)), 30.0)
            if h[0] is None:
                q[i, j], W[i, j] = q[i, j - 1], W[i, j - 1]
                continue
            q[i, j] = np.array(h[0]) + d * thick
            c = legs[h[2]]
            c = c[c >= 0]
            near = 1 / (np.linalg.norm(body.v[c] - q[i, j], axis=1) + 0.05)
            for m, w in zip(c, near / near.sum()):
                np.add.at(W[i, j], body.b["bone"][m], body.weight[m] * w)
    q[:, -1], W[:, -1] = q[:, 0], W[:, 0]
    for _ in range(2):  # the threads bridge the hollows beside the tendons
        soft = (np.roll(q[:, :-1], 1, 1) + np.roll(q[:, :-1], -1, 1)) / 2
        q[:, :-1] = q[:, :-1] * 0.5 + soft * 0.5
        q[:, -1] = q[:, 0]
    q[-1] += _unit(q[-1] - q[-1].mean(0)) * 0.06  # the band at its top
    turn, shift = _rolled(W.reshape(-1, W.shape[2]), RP[0], RP[1], J)
    v = np.einsum("nij,nj->ni", turn, q.reshape(-1, 3)) + shift
    n = np.arange(q.shape[0] * q.shape[1]).reshape(q.shape[:2])
    f = np.stack([n[:-1, :-1], n[1:, :-1], n[1:, 1:], n[:-1, 1:]], -1).reshape(-1, 4)
    o = _as_object("sock", _stand(v), f, look)
    grid = np.meshgrid(a * 3.8, rows)
    _keep(o, "rest", q.reshape(-1, 3))
    _keep(o, "mark", np.zeros((len(v), 3)))
    _keep(o, "way", np.stack([grid[0].ravel(), grid[1].ravel(), np.zeros(len(v))], 1))
    return _finer(o, 1)


def _shod(body, RP, kind="sneaker", colors=None, sock=9.0, seed=1, worn=0.25, detail=1.0, wide=1.0, tread=1.0):
    """Both shoes on the feet, turned and lifted with them. kind and colors: for both, or (left, right). wide: 1 is as wide as the foot asks for, 1.08 a chunky shoe. tread: how deep the pattern under the sole is. sock: how far it goes up beyond the shoe.
    Gives the empties the shoes hang on, in the person's own frame, and which points of the body they hide."""
    (R, P), J, way = RP, body.joint[:, 0], _SOLE_UP
    out, gone = [], np.zeros(len(body.v), bool)
    own = sock and detail > _FAR  # close by the sock is made of the leg itself
    for s in "LR":
        i, its, said = body.at["foot." + s], _one_of(kind, s), dict(_one_of(colors, s) or {})
        knit = said.get("sock") or _SHOE_COLORS[its]["sock"]
        long, broad, below, spin, hidden = _on_foot(body, s, wide, its)
        gone[hidden] = True
        o = _shoe(its, length=long, width=broad, side=s, colors=dict(said, **({} if sock and not own else {"sock": None})), seed=seed, worn=worn, detail=detail, sock=sock or 9.0, tread=tread)
        m = np.eye(4)
        m[:3, :3], m[:3, 3] = way @ R[i] @ way.T @ spin, way @ (R[i] @ (below - [0, o["sole"] * 100, 0] - J[i]) + P[i]) * 0.01
        o.matrix_basis = Matrix(m.tolist())
        out.append(o)
        if own:
            out.append(_sock_on(body, RP, s, _SHOES[its].get("sock_from", (4.0, 9.2))[1] - o["sole"] * 100 + sock, _woven(knit, "sock", 0.05)))
    return out, gone
