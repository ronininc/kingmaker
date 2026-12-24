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
    "sunny": {"mouthSmile": 0.40, "cheekSquint": 0.30, "eyeSquint": 0.42, "browDown": 0.28, "mouthDimple": 0.12},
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


# ---- skin ----

_TONES = {"porcelain": "#e2c4b4", "fair": "#d7b09b", "light": "#c99d85", "warm": "#bd8d73", "tan": "#b07e61", "olive": "#ad866a", "brown": "#7f5544", "deep": "#593d31", "dark": "#3f2b23"}
_TONE_OF = {"east asian": "light", "european": "fair", "african": "deep", "south asian": "tan", "latin": "warm", "middle eastern": "olive", "mixed": "warm"}


def _times(c, by):
    return tuple(a * b for a, b in zip(c[:3], by)) + (1.0,)


# skin from photos: who each one fits. They lie on the head point by point, so any face can wear any of them
_SKINS = {"man-1": ("man", "east asian", 28)}


def _skin_for(sex, looks, age, pick=0):
    looks = _LIKE.get(looks.lower(), looks.lower())
    s = "woman" if sex.lower() in ("woman", "female", "lady", "girl") else "man"
    far = lambda k: (_SKINS[k][0] != s) * 100 + (_SKINS[k][1] != looks) * 30 + abs(_SKINS[k][2] - age)
    best = sorted(_SKINS, key=far)
    same = [k for k in best if far(k) <= far(best[0]) + 12]
    return same[pick % len(same)]


def _flesh(tone="light", beard=0.0, lips=None, age=30, seed=1, scalp="#1c1512", freckles=0.15, fresh=1.0, photo=None):
    """Skin as light sees it: red under it, spots and pores in it, a little oil on it. Everything is measured in centimetres on the body itself.
    photo: one of _SKINS, for a head: its colours, spots, lips, stubble and brows are then those of a real skin."""
    m = bpy.data.materials.new("skin")
    m.use_nodes = True
    g = _Nodes(m.node_tree)
    bsdf = m.node_tree.nodes["Principled BSDF"]
    own = g.stored("rest")
    p = g.vector("ADD", own, (seed * 3.7, seed * 1.9, seed * 5.3))
    lip, blush, hairy = g.xyz(g.stored("map1"))
    socket, margin, oil = g.xyz(g.stored("map2"))
    ear, brow, crown = g.xyz(g.stored("map3"))
    base = rgb(_TONES.get(tone, tone))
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
    c = g.blend(c, rgb(scalp), crown * 0.45)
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
        high = high * 0.45 + r_ * 0.075 + seen * 0.07  # the relief of a scanned skin; and what is dark in the photo lies deeper
    g.put(bsdf.inputs["Normal"], g.out(g.node("Bump", {"Strength": 1.0, "Distance": 0.01, "Height": high}), "Normal"))
    rough = 0.52 - oil * 0.17 - lip * 0.13 + g.line(small, 0.3, 0.7, -0.07, 0.07) + pore * 0.10 - margin * 0.22
    g.put(bsdf.inputs["Roughness"], rough)
    bsdf.inputs["IOR"].default_value = 1.4
    bsdf.inputs["Specular IOR Level"].default_value = 0.42
    bsdf.inputs["Subsurface Weight"].default_value = 1.0
    bsdf.inputs["Subsurface Radius"].default_value = (1.0, 0.30, 0.16)
    bsdf.inputs["Subsurface Scale"].default_value = 0.0017
    try:
        bsdf.subsurface_method = "RANDOM_WALK_SKIN"
        bsdf.inputs["Subsurface IOR"].default_value, bsdf.inputs["Subsurface Anisotropy"].default_value = 1.4, 0.75
    except Exception:
        pass
    return m


# ---- eyes ----

_IRIS = {"dark brown": ("#4a2c18", "#22130b"), "brown": ("#7a4a24", "#3a2110"), "hazel": ("#8a6a34", "#4a4a2a"), "green": ("#7f8a4c", "#3d5038"), "blue": ("#8fb0c4", "#3f6480"), "grey": ("#a5acad", "#566064"), "amber": ("#a8702a", "#5a3512"), "black": ("#2c1a10", "#140b07")}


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


_HAIR = {"black": (0.985, 0.40), "dark brown": (0.80, 0.55), "brown": (0.62, 0.6), "auburn": (0.50, 0.95), "red": (0.32, 1.0), "blond": (0.20, 0.45), "blonde": (0.20, 0.45), "light brown": (0.42, 0.55), "grey": (0.16, 0.0), "gray": (0.16, 0.0), "white": (0.03, 0.0), "silver": (0.10, 0.0)}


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
        h.inputs["Random Color"].default_value = 0.18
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


def _brows(head, rng, sex="man", thick=1.0, color=None):
    """Every hair of the eyebrows, lying in the way brows grow: up at the nose, then out, then down."""
    line, half, many = _BROW[sex]
    line = np.array(line)
    if head.photo:  # where the photo has them; there they are painted already, these stand out of it
        t, w = head.photo["brow"].astype(int), head.photo["brow_in"].astype(float)
        many = min(len(t), int(1100 * thick))
        t, w = t[:many], w[:many]
        pick = lambda a: np.einsum("ij,ijk->ik", w, a[t])
        return _brow_hairs(rng, line, half, pick(head.v), _unit(pick(head.normals)), pick(head.rest))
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
        n = int((62 if upper else 26) * many)
        u = np.sort(rng.uniform(0.3, 17.7, n))
        i, f = u.astype(int), (u % 1)[:, None, None]
        path = q[i] * (1 - f) + q[i + 1] * f
        base = path[:, :1]
        lean = rng.normal(0, 0.10, (n, 1, 1)) * np.linspace(0, 1, 6)[None, :, None] ** 1.5 * np.array([1.0, 0.25, 0.1])
        scale = rng.uniform(0.62, 1.0, (n, 1, 1)) * size
        out.append(base + (path - base) * scale + lean)
        wide.append(rng.uniform(0.0065, 0.0095, n))
    return np.concatenate(out), np.concatenate(wide)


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
    "comma": dict(long=(13.5, 13.0, 11.0, 7.0, 6.5), neck=2.0, high=(3.4, 3.0, 2.5, 1.7, 1.7), way=((-0.70, 0.55, 0.20), (-0.85, 0.15, 0.0), (-0.30, -0.40, -0.60), (0, -0.90, -0.30), (0, -1, -0.10)), fall=((-0.80, -0.85, 0.02), (-0.85, -0.85, -0.05), (-0.30, -0.85, -0.40), (0, -1, -0.30), (0, -1, -0.05)), part=1.7, over=(0, -0.45, -0.30), wave=0.30, turns=0.55, lock=0.88, loose=0.09, lie=0.93, locks=240, rough=0.26, clump=0.74, fine=0.66, even=0.80),
    "messy": dict(long=(7.0, 7.0, 6.0, 4.0, 5.0), neck=2.4, high=(2.6, 2.3, 1.6, 1.0, 1.3), way=((-0.45, -0.30, 0.55), (-0.30, -0.10, 0.80), (0.20, -0.40, 0.30), (0, -0.90, 0.10), (0, -1, -0.10)), part=None, wave=0.42, turns=0.9, lock=0.78, loose=0.42),
    "crop": dict(long=(3.4, 3.2, 2.8, 1.3, 1.7), neck=0.7, high=(1.5, 1.4, 1.0, 0.5, 0.6), way=((0.0, -0.20, 0.9), (0.0, 0.0, 0.9), (0.2, -0.4, 0.3), (0, -0.9, 0.1), (0, -1, 0)), part=None, wave=0.08, turns=0.6, lock=0.50, loose=0.30),
    "buzz": dict(long=(0.7, 0.7, 0.7, 0.45, 0.5), neck=0.3, high=(0.5, 0.5, 0.5, 0.3, 0.35), way=((0.0, 0.1, 0.9), (0.0, 0.0, 0.9), (0.2, -0.4, 0.3), (0, -0.9, 0.1), (0, -1, 0)), part=None, wave=0.0, turns=0.5, lock=0.0, loose=0.18),
    "slick": dict(long=(10.0, 10.0, 8.0, 4.5, 5.5), neck=2.2, high=(1.8, 1.4, 1.0, 0.45, 0.7), way=((0.0, 0.1, -1.0), (0.0, -0.1, -1.0), (0.0, -0.6, -0.7), (0, -0.45, -0.85), (0, -1, -0.1)), part=None, wave=0.10, turns=0.5, lock=0.62, loose=0.08),
    "side part": dict(long=(8.5, 8.5, 6.5, 3.0, 4.0), neck=1.4, high=(1.9, 1.5, 1.0, 0.45, 0.7), way=((-0.9, -0.25, 0.10), (-0.9, -0.35, 0.0), (-0.3, -0.6, -0.5), (0, -0.95, -0.2), (0, -1, 0)), part=3.6, wave=0.12, turns=0.6, lock=0.58, loose=0.09),
}
_CUT_LIKE = {"short messy": "messy", "textured": "messy", "short": "messy", "korean": "comma", "curtain": "comma", "textured fringe": "comma", "wavy": "swept", "short crop": "crop", "very short": "crop", "shaved": "buzz", "slicked back": "slick", "combed": "side part", "parted": "side part"}


def _haircut(head, cut="messy", seed=1, count=46000, line=0.0):
    """Every hair on the head, in centimetres: hairs x steps x 3, how thick each is, and which lock it belongs to.
    A cut is combed to the person's right; "comma to the left" is its mirror image."""
    rng = np.random.default_rng(seed)
    cut, flip = cut.replace(" to the right", ""), -1.0 if " to the left" in cut else 1.0
    cut = cut.replace(" to the left", "")
    s = dict(_CUTS[_CUT_LIKE.get(cut, cut)])
    for k in ("way", "fall"):
        if k in s:
            s[k] = np.array(s[k], float) * np.array([flip, 1, 1])
    x_ = head.rest[: len(head.hairline)]
    begin = head.hairline - line + 0.20 * np.sin(x_[:, 0] * 2.1 + seed) + 0.12 * np.sin(x_[:, 0] * 5.3 + x_[:, 2] * 3 + seed)
    p, n, r = _hair_spots(head, _ease(begin, -0.35, 0.9), count, rng)
    skull = _Skull(head)

    def nearest(a, b):
        return np.concatenate([((x[:, None] - b[None]) ** 2).sum(-1).argmin(1) for x in np.array_split(a, max(1, len(a) * len(b) // 6000000 + 1))])

    # every hair belongs to a small lock, every small lock to a big one, and what is in one lock goes the same way
    big, small = rng.choice(len(p), s.get("locks", 380), replace=False), rng.choice(len(p), 2600, replace=False)
    of_small, of_big = nearest(p, p[small]), nearest(p[small], p[big])
    use = np.where(begin > -3)[0]
    room = begin[use][nearest(p, x_[use])]  # how far inside the hairline
    lone = rng.random(len(p)) < 0.012
    n_wild = 8
    wild_big = rng.normal(0, 1, (len(big), n_wild))
    wild_small = wild_big[of_big] * 0.86 + rng.normal(0, 1, (len(small), n_wild)) * s.get("rough", 0.55)
    own = rng.normal(0, 1, (len(p), n_wild))
    wild = wild_small[of_small] + own * 0.14
    wild[lone] = own[lone] * 1.1

    def grow(p, r, room, wild, layer, ends=1.0):
        e = _unit(r - np.array([0.0, 4.4, -0.6]))
        top, ahead = _ease(e[:, 1], 0.40, 0.72), e[:, 2]
        front = top * _ease(ahead, 0.18, 0.60)
        crown = top * _ease(-ahead, 0.05, 0.55)
        mid = (top - front - crown).clip(0)
        back = (1 - top) * _ease(-ahead, 0.25, 0.70)
        side = 1 - top - back
        w = np.stack([front, mid, crown, side, back], 1)
        long, high = w @ np.array(s["long"]), w @ np.array(s["high"])
        way = w @ np.array(s["way"], float)
        low = _ease(-r[:, 1], -3.0, 4.0) * back / np.maximum(back, 1e-6)
        long = long * (1 - low) + s["neck"] * low
        if s["part"] is not None:  # past the parting the hair falls the other way
            over = (_ease(flip * r[:, 0] - s["part"], -0.3, 0.3) * top)[:, None]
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

    layer = 1.06 - 0.72 * rng.random(len(small)) ** 1.7  # most of it lies near the outside, so the outline is closed
    small_paths = grow(p[small], r[small], room[small], wild_small, layer)
    in_big = nearest(p[big], p[small])
    big_paths = grow(p[big], r[big], room[big], wild_small[in_big], layer[in_big])
    ends = rng.uniform(s.get("even", 1.0), 1.0, len(p))
    hairs = grow(p, r, room, wild, (layer[of_small] + rng.normal(0, 0.10, len(p))).clip(0.15, 1.2), ends)
    t = np.linspace(0, 1, hairs.shape[1])[None, :, None]
    pull = s["lock"] * _ease(t, 0.02, 0.80)
    toward = small_paths + (big_paths[of_big] - small_paths + rng.normal(0, 0.16, (len(small), 1, 3))) * pull * s.get("clump", 0.50)
    goal = toward[of_small] + rng.normal(0, 0.05, (len(p), 1, 3)) * (0.6 + t)
    hairs = hairs + (goal - hairs) * pull * np.where(lone, 0.0, rng.uniform(0.6, 1.0, len(p)) * s.get("fine", 1.0))[:, None, None]
    hairs = hairs + np.cumsum(rng.normal(0, 0.014, hairs.shape), 1) * t
    hairs[:, 1:] = skull.out(hairs[:, 1:], 0.05)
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
            R[at["clavicle." + s]] = _part_way(chest, up, 0.16 + 0.14 * _ease(a[1], -0.3, 0.8))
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
                    total += bends[j] * shut[i - 1]
                    R[at["finger%d-%d.%s" % (i, j + 1, s)]] = ha @ aside @ _spin(axis, total)
            q = p["leg_" + s]
            H, K, A = J[at["upperleg01." + s]], J[at["lowerleg01." + s]], J[at["foot." + s]]
            t0, s0 = _unit(K - H), _unit(A - K)
            t, sh, toes = mine(q["thigh"]), mine(q["shin"]), mine(q.get("toes", (0.15, 0, 1)))
            ahead0 = _unit(np.array([0.12 * sign, 0, 1.0]))
            bent = t - sh * (t @ sh)  # a knee points where the shin does not go
            k = _ease(np.linalg.norm(bent), 0.12, 0.40)
            plain = _unit(toes * np.array([1, 0, 1.0]) + np.array([0, 0, 1e-3]))
            if abs(t @ plain) > 0.8:
                plain = _swing(np.array([0, -1.0, 0]), t) @ plain
            knee = _unit(bent) * k + _unit(plain) * (1 - k) if np.linalg.norm(bent) > 1e-6 else plain
            th = _axes(t, knee) @ _axes(t0, ahead0).T
            sn = _axes(sh, knee) @ _axes(s0, ahead0).T
            f1 = _unit(self.joint[at["toe1-1." + s], 1] * np.array([1, 0, 1]) + J[at["toe1-1." + s]] * 0 - A * np.array([1, 0, 1]))
            level = q.get("sole")  # what the sole looks at; else flat under the toes' direction
            fo_ = _axes(toes, -np.asarray(mine(level)) if level is not None else (0, 1, 0)) @ _axes(f1, (0, 1, 0)).T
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
        """The pose that is t of the way from pose a to pose b."""
        R = np.stack([_part_way(x, y, t) for x, y in zip(a[0], b[0])])
        J, P = self.joint[:, 0], np.zeros((len(R), 3))
        P[0] = a[1][0] * (1 - t) + b[1][0] * t
        for i in range(1, len(J)):
            up = int(self.b["parent"][i])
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


# ---- clothes: cut flat like real ones, sewn, put on, and left to hang and fold ----

_DRESSING = dict(hips=(0, 0, 0), chest=(0, 0, 0), head=(0, 0, 0), rest="feet",
                 arm_L=dict(upper=(0.74, -0.67, 0.0), fore=(0.74, -0.67, 0.0), palm=(0.0, -0.2, -1), fingers=(0.1,) * 5), arm_R=dict(upper=(0.74, -0.67, 0.0), fore=(0.74, -0.67, 0.0), palm=(0.0, -0.2, -1), fingers=(0.1,) * 5),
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
        self.hold = self.run = self.map = self.wide = self.side = self.stiff = self.grips = None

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


def _tape(p, at, tall=1.6, keep=None):
    """How long a tape is around the points near one height."""
    q = p[(np.abs(p[:, 1] - at) < tall) & (True if keep is None else keep)][:, [0, 2]]
    a = np.linspace(0, 2 * np.pi, 120, endpoint=False)
    return float((q @ np.stack([np.cos(a), np.sin(a)])).max(0).sum() * (a[1] - a[0]))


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


def _shirt(fit, sleeve=3.0, long=0.0, loose=16.0, arm=21.0, cuff=8.6, end=12.5, rib=6.5, hem_rib=6.5, neck=(8.6, 8.5, 2.0), collar=2.2, size=1.2, drop=4.0, grip=0.86, blouse=0.0):
    """A top laid flat, in centimetres: T-shirt, sweatshirt, pullover, jacket.
    sleeve: how far it reaches past the wrist (less than 0: short of it). loose: how much wider than the chest. arm: height of the sleeve
    at the body, end: just above the cuff, cuff: the cuff itself. rib, hem_rib: how broad the ribbed bands are, grip: how long the lower one is beside the hips,
    blouse: how much higher than its cloth is long it is worn, so that the cloth hangs over it. neck: half as wide, how deep in front, behind."""
    c = _Cut()
    W = (fit.chest + loose) / 2
    d = _unit((fit.wrist - fit.shoulder)[:2])  # the way the arm goes on the table
    down = np.array([d[1], -d[0]])  # from the top line of the sleeve to its under seam
    down = -down if down[1] > 0 else down
    hw, front, back = neck
    top = fit.neck[1] + 0.8
    tip0 = np.array([fit.shoulder[0], fit.shoulder[1] + fit.arm_thick * 0.5 + 1.4])
    tip = tip0 + d * drop
    np_ = np.array([hw, top])  # where shoulder seam and neck meet
    pit = tip + down * arm - d * 1.0
    pit[0] = max(pit[0], W / 2 * 0.94)
    hem = fit.crotch + 5 - long
    reach = (fit.wrist[:2] - tip) @ d
    out = reach + sleeve
    stop = tip + d * out
    N, M = 2 * int(round(W / 2 / size)), int(round(arm / size))
    L, H = max(4, int(round(out / size))), int(round((pit[1] - hem) / size))
    a = max(3, int(round(np.linalg.norm(tip - np_) / size)))
    flip = np.array([-1, 1.0])
    side = np.array([W / 2, hem])
    hole = _line(_through([pit, tip + down * arm * 0.55 - d * 2.0, tip]), M)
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
            inner = ring + _unit(np.stack([-ring[:, 0], (top + 7) - ring[:, 1]], 1)) * collar
            inner[0], inner[-1] = ring[0] + [collar, collar * 0.1], ring[-1] + [-collar, collar * 0.1]
            c.add(_net(ring, inner, _line([ring[0], inner[0]], 2), _line([ring[-1], inner[-1]], 2)), layer, "collar", "lr")
    c.sew()
    f = c.flat
    s = np.sign(f[:, 0])
    one = f[:, :2] * np.stack([np.where(s < 0, -1, 1), np.ones(len(f))], 1)  # both halves laid on the left one
    along, across_ = (one - tip) @ d, (one - tip) @ down
    on = (along > 0.5) & (one[:, 0] > pit[0] - 0.01) & ((one - pit) @ d > -0.5)  # on the sleeve
    c.along, c.on_sleeve = np.where(on, along, -99.0), on
    # as it is put on: a sleeve longer than the arm is pushed together, so that nothing covers the hand
    c.start = f[:, :2].copy()
    if sleeve > -1.5:
        bent = (fit.elbow[:2] - tip) @ d - 3.0  # what is too long gathers below the elbow
        al = np.maximum(along, 0)
        band = rib if rib and cuff < end else 0.0  # the band itself keeps its length and lies on the wrist
        stop_at = reach + 0.6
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
        r[on, :2] += ((across_ - centre) * (cuff / wide - 1) * k)[on, None] * down * np.stack([np.where(s < 0, -1, 1), np.ones(len(f))], 1)[on]
    r[:, 2] *= 0.4
    c.rest = r
    c.run = np.where(on, along, pit[1] - f[:, 1])
    c.map, c.neckline = f.copy(), (hw, top - max(front, back))
    bell = {1: ring_line[1], -1: ring_line[-1]}
    line = lambda *q: _line(np.array(q, float), 24)
    sleeve_end, top_of_hem = out - (rib if rib and cuff < end else 2.0), hem + (hem_rib if hem_rib else 2.2)

    def marks(q):
        """Seams, hems and ribbed bands around any points of the cloth: how far away, and how far along."""
        one = np.stack([np.abs(q[:, 0]), q[:, 1]], 1)
        al, ac = (one - tip) @ d, (one - tip) @ down
        arm_ = (al > 0.3) & ((one - pit) @ d > -0.8) & (one[:, 0] > pit[0] - 0.3)
        seams = _nearest(one, [line(side, pit), hole, line(np_, tip), line(pit, stop + down * end)])
        rows = [np.stack([np.where(arm_, np.abs(al - sleeve_end), 99), ac], 1), np.stack([np.where(arm_, 99, np.abs(one[:, 1] - top_of_hem)), q[:, 0]], 1)]
        rows += [np.stack([np.where(q[:, 2] * layer >= 0, w, 99), a], 1) for layer in (1, -1) for w, a in [_nearest(q[:, :2], [bell[layer]]).T]] if collar else []
        rows = np.stack(rows)
        best = rows[..., 0].argmin(0)
        edges = rows[best, np.arange(len(q))]
        band = np.where(arm_, _ease(al, sleeve_end - 0.15, sleeve_end + 0.15) * bool(rib and cuff < end), _ease(-one[:, 1], -top_of_hem - 0.15, -top_of_hem + 0.15) * bool(hem_rib))
        round_ = np.where(arm_, ac, q[:, 0])
        return dict(seam=seams, edge=edges, rib=np.stack([band, round_], 1))

    c.marks = marks
    c.stiff = np.where(c.seam, 0.04, np.where((on & (along > out - rib)) | (~on & (f[:, 1] < hem + hem_rib) & bool(hem_rib)), 1.0, 0.33))

    def grips(q, wide=None, side=None):
        """The cuffs hold on to the wrists: which points, where round the arm (0 to 1), how far from the end, and between which joints."""
        one = np.stack([np.abs(q[:, 0]), q[:, 1]], 1)
        al, ac = (one - tip) @ d, (one - tip) @ down
        there = (one[:, 0] > pit[0]) & (al > out - rib + 0.2)
        t = 0.5 * (ac / np.interp(al, [0, out], [arm, end])).clip(0, 1)
        t = np.where(q[:, 2] >= 0, t, 1 - t)
        return [(np.where(there & (q[:, 0] * k > 0))[0], t, out - al, ("lowerarm02." + n, "wrist." + n), 0.6, rib) for n, k in (("L", 1), ("R", -1))] if rib and cuff < end and sleeve > -1.5 else []

    c.grips = grips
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
    # rings down the leg
    rows = int(round((out - first) / size))
    M = int(round(G / 2 / size))
    far = np.linspace(first, out, rows + 1)
    legnet = {}
    for layer in (1, -1):
        net = []
        for f in far:
            g = np.interp(f, stops, girths)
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
    c.run = np.where(leg, along, first - (p[:, 1] - fork[1]))
    c.map, c.wide = np.stack([c.at[:, 0], c.run, c.at[:, 1]], 1), c.at[:, 2]
    v_band, v_end = first - (waist - fork[1]), out - (rib if rib and cuff else 2.4)

    def marks(q, wide):
        u, v, z = q.T
        other = np.maximum(wide - u, 0)
        seams = np.stack([np.minimum(np.where((v < first) & (z > 0) & (v > v_band), 99, u), other), v], 1)  # a fly has its own lines
        rows = np.stack([np.stack([np.abs(v - v_band), u], 1), np.stack([np.abs(v - v_end), u], 1)])
        best = rows[..., 0].argmin(0)
        band = np.maximum(_ease(v, v_end - 0.15, v_end + 0.15) * bool(rib and cuff), _ease(-v, -v_band - 0.15, -v_band + 0.15) * bool(rib and cuff))
        return dict(seam=seams, edge=rows[best, np.arange(len(q))], rib=np.stack([band, u], 1))

    c.stiff = np.where(p[:, 1] > waist - 0.2, 1.0, 0.33)

    c.side = np.sign(np.round(p[:, 0], 3))

    def grips(q, wide, side):
        u, v, z = q.T
        t = 0.5 * (u / np.maximum(wide, 1e-6)).clip(0, 1)
        t = np.where(z >= 0, t, 1 - t)
        return [(np.where((v > out - rib + 0.2) & (side * k > 0))[0], t, out - v, ("lowerleg02." + n, "foot." + n), -1.0, rib) for n, k in (("L", 1), ("R", -1))] if rib and cuff else []

    c.grips = grips
    c.marks = marks
    c.along, c.on_leg, c.out, c.first, c.waist, c.band, c.cuff_rib, c.leg_way, c.fork = np.where(leg, along, -99.0), leg, out, first, waist, band, rib, t, fork
    return c


def _push_out(points, tree, room, faces=None, times=6):
    """Points that touch or lie inside a body are moved out of it, and their neighbours a little with them."""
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


# how cloth behaves: weight (kg per square metre), how it resists pulling, shearing and bending
# (measured on strips held at one end: jersey droops at once, denim stands out 8 cm before it hangs)
_CLOTHS = {
    "jersey": dict(weight=0.18, pull=6, shear=2, bend=5, thick=0.0012),
    "fleece": dict(weight=0.38, pull=9, shear=4, bend=12, thick=0.0030),
    "denim": dict(weight=0.42, pull=40, shear=22, bend=36, thick=0.0016),
    "twill": dict(weight=0.28, pull=22, shear=9, bend=10, thick=0.0012),
    "wool": dict(weight=0.45, pull=25, shear=12, bend=24, thick=0.0030),
    "silk": dict(weight=0.08, pull=10, shear=2, bend=2, thick=0.0006),
    "leather": dict(weight=0.75, pull=60, shear=40, bend=60, thick=0.0016),
    "limp": dict(weight=0.38, pull=6, shear=0.8, bend=0.4, thick=0.0030),  # only while something is being thrown into place
}


def _edges_of(faces, cross=False):
    """Every edge of a net of four-sided faces once (cross: the diagonals too, which keep it from skewing)."""
    e = [faces[:, [0, 1]], faces[:, [1, 2]], faces[:, [2, 3]], faces[:, [3, 0]]] + ([faces[:, [0, 2]], faces[:, [1, 3]]] if cross else [])
    return np.unique(np.sort(np.concatenate(e), 1), axis=0)


def _slide_home(points, rest, faces, tree, room, hold=None, times=450):
    """Cloth taken along into a new pose is stretched here and bunched there: let it slide over the body back towards its own lengths."""
    p, r = np.array(points, float), np.asarray(rest, float)
    e = _edges_of(faces, True)
    a, b = e.T
    want = np.linalg.norm(r[a] - r[b], axis=1)
    n = len(p)
    count = np.bincount(e.ravel(), minlength=n)[:, None]
    fixed = p[hold].copy() if hold is not None else None
    speed = np.zeros_like(p)
    for turn in range(times):
        q = p + speed  # it keeps going the way it went, which gets it there ten times sooner
        d = q[b] - q[a]
        far = np.maximum(np.linalg.norm(d, axis=1), 1e-6)
        pull = d * ((far - want) / far * np.where(far > want, 0.5, 0.10))[:, None]  # it gives way to a push, not to a pull
        move = np.stack([np.bincount(a, pull[:, i], n) - np.bincount(b, pull[:, i], n) for i in range(3)], 1) / count
        q += move
        if hold is not None:
            q[hold] = fixed
        speed = (q - p) * 0.92
        speed[(speed * move).sum(1) < 0] = 0  # and stops where it would have to turn back
        speed *= np.minimum(1, 0.8 / np.maximum(np.linalg.norm(speed, axis=1, keepdims=True), 1e-9))
        p = q
        if turn % 12 == 11:
            p = _push_out(p, tree, room, times=1)
    return _push_out(p, tree, room, faces)


def _bunch(points, rest, faces, run, seed=1, long=6.5, most=1.3):
    """Where cloth is pushed together it cannot stay smooth: raises folds there, as high as the spare length asks for. run: where a point lies
    along the way the cloth is pushed (down a sleeve, down a leg), centimetres."""
    rng = np.random.default_rng(seed)
    p, r = np.array(points, float), np.asarray(rest, float)
    e = _edges_of(faces)
    a, b = e.T
    want, far = np.linalg.norm(r[a] - r[b], axis=1), np.linalg.norm(p[a] - p[b], axis=1)
    way = np.abs(run[a] - run[b]) / np.maximum(want, 1e-6) > 0.7  # threads that run that way
    n = len(p)
    total = lambda x, k: np.bincount(a[k], x[k], n) + np.bincount(b[k], x[k], n)
    spare = np.maximum(total(want, way) / np.maximum(total(far, way), 1e-6) - 1, 0)
    count = np.maximum(np.bincount(e.ravel(), minlength=n), 1)
    for _ in range(4):
        spare = spare * 0.5 + (np.bincount(a, spare[b], n) + np.bincount(b, spare[a], n)) / count * 0.5
    x, y, z = (p - p.mean(0)).T
    slant = sum(np.sin((x * u + y * v + z * w) * f + g) for (u, v, w), f, g in zip(_unit(rng.normal(size=(4, 3))), rng.uniform(0.10, 0.28, 4), rng.uniform(0, 6.3, 4)))
    wave = np.sin(2 * np.pi * run / long + slant * 1.5) + 0.45 * np.sin(2 * np.pi * run / (long * 0.57) + slant * 2.3 + 1.0)
    normal = np.zeros_like(p)
    c = np.cross(p[faces[:, 2]] - p[faces[:, 0]], p[faces[:, 3]] - p[faces[:, 1]])
    for i in range(4):
        np.add.at(normal, faces[:, i], c)
    high = np.minimum(long / np.pi * np.sqrt(np.minimum(spare, 0.6)), most)
    return p + _unit(normal) * ((wave * 0.5 + 0.5) * high)[:, None]


def _drape(start, rest, faces, bodies, cloth="fleece", steps=40, quality=7, hold=None, touch=False, down=(0, 0, -9.81), room=0.003, softer=1.0, seams=None, rub=3.0, heavy=40.0, air=3.0, calm=5.0, stiff=None):
    """Lets cloth fall, stretch and fold on bodies that stand still, and gives back where it comes to rest.
    start, rest: points of the cloth, metres (z up): where it is, and the lengths it wants. bodies: (points, faces) each. hold: points that stay."""
    old = bpy.context.scene
    s = bpy.data.scenes.new("sewing")
    made = []
    try:
        s.gravity = down
        s.render.fps = 24
        s.frame_start, s.frame_end = 1, steps

        def put_in(name, points, f):
            o = _as_object(name, points, f)
            made.append(o)
            old.collection.objects.unlink(o)
            s.collection.objects.link(o)
            return o

        for points, f in bodies:
            o = put_in("body", points, f)
            o.modifiers.new("solid", "COLLISION")
            c = o.collision
            c.thickness_outer, c.thickness_inner, c.cloth_friction, c.damping, c.use_culling = room, 0.03, rub, 0.6, True
        o = put_in("cloth", start, faces)
        o.shape_key_add(name="Basis", from_mix=False)
        key = o.shape_key_add(name="rest", from_mix=False)
        key.data.foreach_set("co", np.asarray(rest, np.float32).ravel())
        key.value = 0.0  # Blender 5 switches a new shape on by itself
        m = o.modifiers.new("cloth", "CLOTH")
        c, k = m.settings, _CLOTHS[cloth]
        r = np.asarray(rest)
        area = float(np.linalg.norm(np.cross(r[faces[:, 2]] - r[faces[:, 0]], r[faces[:, 3]] - r[faces[:, 1]]), axis=1).sum() / 2)
        c.quality = quality
        c.mass = k["weight"] * area / len(start) * heavy  # heavier than true: threads this short would hardly give at all
        c.air_damping = c.mass * air  # against its weight, or points this light would hang in the air
        c.bending_model = "ANGULAR"
        c.tension_stiffness, c.compression_stiffness = k["pull"], k.get("push", k["pull"])
        c.shear_stiffness, c.bending_stiffness = k["shear"], k["bend"] * softer
        c.tension_damping = c.compression_damping = c.shear_damping = calm
        c.bending_damping = calm * 0.1
        c.rest_shape_key = key
        if stiff is not None or seams is not None:  # laid flat, a seam is a sharp fold; worn, it must open freely. Bands are double cloth
            g = o.vertex_groups.new(name="stiff")
            k_ = np.where(seams, 0.0, 1.0) if stiff is None else np.asarray(stiff, float)
            c.bending_stiffness *= 1.0 if stiff is None else 3.0
            for w in np.unique(np.round(k_, 2)):
                if w > 0:
                    g.add([int(i) for i in np.where(np.abs(k_ - w) < 0.006)[0]], float(w), "REPLACE")
            c.vertex_group_bending = "stiff"
            c.bending_stiffness_max, c.bending_stiffness = c.bending_stiffness, 0.0
        if hold is not None:
            g = o.vertex_groups.new(name="hold")
            g.add([int(i) for i in hold], 1.0, "REPLACE")
            c.vertex_group_mass = "hold"
            c.pin_stiffness = 1.0
        q = m.collision_settings
        q.collision_quality, q.distance_min = 3, room
        q.use_self_collision = touch
        q.self_distance_min, q.self_friction = 0.003, 5
        q.impulse_clamp, q.self_impulse_clamp = 3.0, 1.0  # nothing is thrown away by one bad touch
        m.point_cache.frame_start, m.point_cache.frame_end = 1, steps
        for f in range(1, steps + 1):
            s.frame_set(f)
        ev = o.evaluated_get(s.view_layers[0].depsgraph)
        a = np.empty(len(start) * 3, np.float32)
        ev.data.vertices.foreach_get("co", a)
        return a.reshape(-1, 3).astype(float)
    finally:
        for o in made:
            me = o.data
            bpy.data.objects.remove(o)
            bpy.data.meshes.remove(me)
        bpy.data.scenes.remove(s)


def _finer_cut(c):
    """The same garment with four times as many points, for the small folds."""
    plain = dict(rest=c.rest, map=c.map, side=np.sign(c.flat[:, 0]) if c.side is None else c.side, stiff=c.stiff, run=c.run)
    if c.wide is not None:
        plain["wide"] = c.wide
    _, faces, at = _fine(c.rest, c.faces, 1, "SIMPLE", **plain)
    d = _Cut()
    d.__dict__.update(c.__dict__)
    d.faces, d.part, d.hold = faces, np.repeat(c.part, 4), None
    d.rest, d.map, d.side, d.stiff, d.run, d.wide = at["rest"], at["map"], at["side"], at["stiff"], at["run"], at.get("wide")
    if c.hold is not None:
        x = np.zeros(len(c.rest))
        x[c.hold] = 1
        d.hold = np.where(_fine(c.rest, c.faces, 1, "SIMPLE", x=x)[2]["x"] > 0.99)[0]
    d.flat, d.seam, d.fine = d.map, None, True
    return d


def _limbs(body, pose):
    """The arms and legs in a pose, for bands to be laid round."""
    return _ball_tree(body.posed(pose), np.concatenate([body.b["f_arms"], body.b["f_legs"]]))


def _band_round(points, cut, body, pose, limbs, lift=0.30):
    """Lays the bands that grip evenly round the wrists and ankles. Gives the points, and which ones those are."""
    p, all_ = np.array(points, float), []
    P = pose[1]
    for idx, t, s, (a, b), more, broad in (cut.grips(cut.map, cut.wide, cut.side) if cut.grips else []):
        if not len(idx):
            continue
        A, B = P[body.at[a]], P[body.at[b]]
        u = _unit(B - A)
        e1 = _unit(np.cross(u, [0.3, 0.2, 0.93]))
        e2 = np.cross(u, e1)
        q = p[idx] - B
        led = np.arctan2(q @ e2, q @ e1)
        best = max(((abs(np.exp(1j * (led - k * 2 * np.pi * t[idx])).mean()), k) for k in (1, -1)))[1]
        phase = np.angle(np.exp(1j * (led - best * 2 * np.pi * t[idx])).mean())
        phi = best * 2 * np.pi * t[idx] + phase
        way = np.cos(phi)[:, None] * e1 + np.sin(phi)[:, None] * e2
        mid = B + u * (more - s[idx])[:, None]
        for i, m, w, k in zip(idx, mid, way, s[idx] / broad):
            h = limbs.ray_cast(Vector(m), Vector(w), 14)
            p[i] = m + w * ((h[3] if h[0] is not None else 3.0) + lift + 0.35 * max(k, 0) ** 2)
        all_.append(idx)
    return p, np.concatenate(all_) if all_ else np.zeros(0, int)


def _put_on(body, before, pose, cut, start, cloth, under=(), room=0.6, seed=1, rounds=(10, 10, 14), **how):
    """Puts a garment on a body in a pose. start: the garment as put on in the pose before (centimetres, that body's own height).
    under: what is worn below it, (points, faces) each, centimetres. Gives centimetres."""
    v = body.posed(pose)
    f = body.b["f_shell"]
    layers = [(v, f)] + list(under)
    first = np.cumsum([0] + [len(p) for p, _ in layers])
    tree = _ball_tree(np.concatenate([p for p, _ in layers]), np.concatenate([q + i for (_, q), i in zip(layers, first)]))
    p = _led(body, before, [pose], start, cut.faces, soft=6)[0]
    p = _push_out(p, tree, room, cut.faces)
    if cut.hold is not None:  # bands that grip lie close to the skin
        for i in cut.hold:
            h = tree.find_nearest(p[i])
            p[i] = np.array(h[0]) + np.array(h[1]) * room
    p, bands = _band_round(p, cut, body, pose, _limbs(body, pose))
    held = bands if cut.hold is None else np.union1d(bands, cut.hold)
    p = _slide_home(p, cut.rest, cut.faces, tree, room, held)
    if cut.run is not None:
        k = 1.0 if cut.stiff is None else _ease(-cut.stiff, -0.9, -0.5)[:, None]  # bands stay flat
        p = p + (_bunch(p, cut.rest, cut.faces, cut.run, seed) - p) * k
    p += np.random.default_rng(seed).normal(0, 0.05, p.shape)  # no cloth lies perfectly even
    return _settle(body, pose, cut, p, cloth, under, room, rounds, held, tree, **how)


def _settle(body, pose, cut, p, cloth, under=(), room=0.6, rounds=(10,), held=None, tree=None, touch=False, **how):
    """Lets a garment that is already in place hang, round after round."""
    v, f = body.posed(pose), body.b["f_shell"]
    if tree is None:
        layers = [(v, f)] + list(under)
        first = np.cumsum([0] + [len(q) for q, _ in layers])
        tree = _ball_tree(np.concatenate([q for q, _ in layers]), np.concatenate([q + i for (_, q), i in zip(layers, first)]))
    if held is None:
        p, held = _band_round(p, cut, body, pose, _limbs(body, pose))
        held = held if cut.hold is None else np.union1d(held, cut.hold)
    use = np.unique(f)
    no = np.zeros(len(v), int)
    no[use] = np.arange(len(use))
    bodies = [(_stand(v[use]), no[f])] + [(_stand(q), g) for q, g in under]
    for turn, steps in enumerate(rounds):
        # cloth caught in a crease, where the body closes on itself, stays caught
        deep = np.zeros(len(p))
        for i, q in enumerate(p):
            h = tree.find_nearest(q)
            deep[i] = (q[0] - h[0].x) * h[1].x + (q[1] - h[0].y) * h[1].y + (q[2] - h[0].z) * h[1].z
        hold = np.union1d(np.where(deep < room * 0.35)[0], held).astype(int)
        for feel in ((touch and turn > 0), False):  # cloth that feels itself is the better picture; where that goes wrong, once more without
            q = _drape(_stand(p), _stand(cut.rest), cut.faces, bodies, cloth, steps, hold=hold, seams=cut.seam, stiff=cut.stiff, room=room * 0.005, touch=feel, **how)
            q = np.stack([q[:, 0], q[:, 2], -q[:, 1]], 1) * 100
            if np.isfinite(q).all() and np.linalg.norm(q - p, axis=1).max() < 45:
                break
        else:
            q = _slide_home(p, cut.rest, cut.faces, tree, room, hold)
        q[held] = p[held]
        p = _push_out(q, tree, room * 0.4, cut.faces)
        p[held] = q[held]
    return p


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


def _made_up(name, cut, points, look, thick=0.22, times=None):
    """The finished garment: rounded off, with its seams, hems and bands marked for the shader, and as thick as its cloth at every opening.
    Gives the object and its fine points (centimetres), so pockets, prints and cords can be laid on."""
    times = times or (1 if getattr(cut, "fine", False) else 2)
    keep = dict(flat=cut.map) if cut.wide is None else dict(flat=cut.map, wide=cut.wide)
    v, f, at = _fine(points, cut.faces, times, **keep)
    marks = cut.marks(*at.values())
    o = _as_object(name, _stand(v), f, look)
    _keep(o, "flat", at["flat"])
    for k in ("seam", "edge", "rib"):
        _keep(o, k, np.concatenate([marks[k], np.zeros((len(v), 1))], 1))
    _keep(o, "worn", marks.get("worn", np.zeros(len(v))))
    m = o.modifiers.new("thick", "SOLIDIFY")
    m.thickness, m.offset, m.use_rim, m.use_even_offset = thick * 0.01, -1, True, False
    part = np.repeat(cut.part, 4 ** times)
    return o, dict(v=v, f=f, part=part, parts=cut.parts, **at)


def _fabric(kind="fleece", color="#4b2a6a", thread=None, faded=0.0, seed=1, crumpled=1.0):
    """Cloth: its threads, seams drawn in between rows of stitches, ribbed bands, wear where it rubs. The marks it reads lie on the polygons, in centimetres."""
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
    look = dict(fleece=dict(rough=0.92, sheen=0.30, spec=0.15, knit=0.16, slant=0.0, seam=0.34, rows=1),
                jersey=dict(rough=0.86, sheen=0.16, spec=0.18, knit=0.10, slant=0.0, seam=0.24, rows=2),
                twill=dict(rough=0.80, sheen=0.10, spec=0.22, knit=0.0, slant=0.13, seam=0.22, rows=2),
                denim=dict(rough=0.82, sheen=0.05, spec=0.20, knit=0.0, slant=0.12, seam=0.34, rows=2),
                wool=dict(rough=0.95, sheen=0.35, spec=0.10, knit=0.0, slant=0.18, seam=0.30, rows=1))[kind]
    c = g.shade(base, g.line(big, 0.3, 0.7, 0.90, 1.08) * g.line(middle, 0.3, 0.7, 0.95, 1.05) * g.line(small, 0.3, 0.7, 0.93, 1.07))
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
    # small creases left from wearing it
    crease = g.noise(g.warp(p, 1.6, 0.35), 0.42, 3, 0.55, 0.8)
    high = high + (g.math("ABSOLUTE", crease - 0.5) * -0.55 + g.noise(p, 1.3, 2, 0.5) * 0.10) * (crumpled * 0.35)
    # seams: a groove, cloth drawn together beside it, stitches in rows
    draw = g.noise(g.join(along * 0.95, d * 0.30, seed), 1.0, 2, 0.5)
    high = high + (draw - 0.5) * g.step(d, 2.6, 0.25) * (look["seam"] * 0.75)
    dip = dict(fleece=0.07, jersey=0.05, wool=0.08).get(kind, 0.13)
    high = high - g.step(d, 0.16, 0.0) * dip - g.step(e, 0.13, 0.0) * (dip * 0.8)
    dim = dict(fleece=0.70, jersey=0.72, wool=0.66).get(kind, 0.45)
    c = g.shade(c, g.step(d, 0.0, 0.20, dim, 1.0) * g.step(e, 0.0, 0.18, dim, 1.0))
    if kind == "denim":
        c = g.blend(c, g.shade(c, 1.7), g.step(draw, 0.50, 0.72) * g.step(d, 1.3, 0.2) * (0.6 * faded))
    dash = lambda a: g.step(g.math("SINE", a * (2 * math.pi / 0.36)), -0.55, -0.15)
    line = None
    for far, pos in [(d, along)] * 1 + [(e, run)]:
        for i in range(look["rows"]):
            at = 0.42 + 0.55 * i
            q = g.step(g.math("ABSOLUTE", far - at), 0.075, 0.035) * dash(pos)
            line = q if line is None else g.math("MAXIMUM", line, q)
    plain = g.math("SUBTRACT", 1.0, rib, clamp=True)
    line = line * plain
    c = g.blend(c, rgb(thread) if thread else _times(base, (0.72, 0.72, 0.72) if lum > 0.05 else (1.9, 1.9, 1.9)), line * (0.9 if thread else 0.6))
    high = high + line * 0.035
    # ribbed bands
    wave = g.math("SINE", round_ * (2 * math.pi / 0.52))
    high = high * plain + rib * wave * 0.085 + rib * small * 0.02
    c = g.blend(c, g.shade(c, 0.62), rib * g.step(wave, -0.2, -0.95))
    g.put(b.inputs["Base Color"], c)
    g.put(b.inputs["Normal"], g.out(g.node("Bump", {"Strength": 1.0, "Distance": 0.01, "Height": high}), "Normal"))
    b.inputs["Roughness"].default_value = look["rough"]
    b.inputs["Specular IOR Level"].default_value = look["spec"]
    b.inputs["Sheen Weight"].default_value, b.inputs["Sheen Roughness"].default_value = look["sheen"], 0.45
    b.inputs["Sheen Tint"].default_value = tuple(0.5 + 0.5 * q for q in base[:3]) + (1.0,)
    return m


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


def _printed(words, on, where, middle, high, wide, look, lift=0.06, fine=0.55):
    """Letters printed on cloth: they follow every fold."""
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
    p, _ = _lie_on(v + middle, on, where, lift)
    o = _as_object("print", _stand(p), f, look)
    _keep(o, "flat", np.c_[v, np.zeros(len(v))])
    return o


def _ink(color="#0a0a0c", worn=0.3, seed=1):
    """Print on cloth: a thin rubbery skin, cracked and rubbed where it has been washed."""
    m = bpy.data.materials.new("print")
    m.use_nodes = True
    g = _Nodes(m.node_tree)
    b = m.node_tree.nodes["Principled BSDF"]
    p = g.vector("ADD", g.stored("flat"), (seed * 3.1, 0, 0))
    crack = g.cells(g.warp(p, 0.3, 1.5), 2.2, "DISTANCE_TO_EDGE")
    b.inputs["Base Color"].default_value = rgb(color)
    b.inputs["Roughness"].default_value = 0.62
    b.inputs["Specular IOR Level"].default_value = 0.3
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
    b.inputs["Roughness"].default_value = 0.85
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


def _strings(hood_on, top_tree, ahead, look, metal, long=(18.0, 20.0), seed=1, radius=0.24):
    """The two cords of a hood: out of their eyelets, down over the chest, a metal tip at each end. ahead: where the chest looks."""
    out, rng = [], np.random.default_rng(seed)
    flat = hood_on["flat"]
    f = _unit(np.asarray(ahead, float) * [1, 0, 1])
    for s, l in zip((1, -1), long):
        where = (flat[:, :2], (flat[hood_on["f"]][..., 2] * s > 0.05).all(1))
        eye, way = _lie_on([(1.25, 4.2)], hood_on, where, 0.05)
        out.append(_loop("eyelet", eye[0], way[0], 0.42, 0.11, metal))
        p = [eye[0] - way[0] * 0.3, eye[0] + way[0] * 0.45]
        side = np.cross([0, 1.0, 0], f)
        now, far = eye[0] + way[0] * 0.5, None
        for k in range(1, int(l) + 1):
            now = now + [0, -1.0, 0] + side * (rng.normal(0, 0.05) + 0.10 * s * math.sin(k * 0.35 + s))
            h = top_tree.ray_cast(Vector(now + f * 14), Vector(-f), 30)
            if h[0] is not None:
                deep = (np.array(h[0]) - now) @ f + radius + 0.12
                now = now + f * max(deep, -0.10)  # it lies on the cloth, and swings free where the chest falls away
            p.append(now)
        out.append(_cord("string", p, radius, look))
        out.append(_cord("tip", [p[-1] + (p[-2] - p[-1]) * 0.6, p[-1], p[-1] + (p[-1] - p[-2]) * 0.9], radius * 1.12, metal, tight=3))
    return out


def _hood(cut, top, body, pose, others, cloth="fleece", size=1.4, high=33.0, deep=25.0, crown_=13.0, seed=1, thrown=None):
    """A hood sewn to the neckline of a top, thrown back: it starts drawn up over the head, falls behind the neck and settles on the shoulders.
    others: what it may lie on, (points, faces) in centimetres. Gives its cut and its points."""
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
    curve = np.stack([np.interp(dense, around, line[:, i]) for i in range(3)], 1)
    base = _line(curve, 2 * half)
    u, w = np.meshgrid(np.linspace(-1, 1, 2 * half + 1), np.linspace(0, 1, rows + 1))
    a, s = np.abs(u), np.sign(u)
    b = (base - c) @ chest
    # drawn up: a tent over the head, open in front
    x = b[None, :, 0] * (1 - w) + s * 11.0 * np.sin(np.minimum(1, a * 1.5) * np.pi / 2) * np.sqrt(np.maximum(0, 1 - w ** 3)) * _ease(w, 0, 0.45)
    y = b[None, :, 1] * (1 - w) + (high * 0.94 - 4.0 * (1 - a) ** 2) * w
    z = b[None, :, 2] * (1 - w) + (-13.0 + 21.0 * a) * w - 2.5 * np.sin(w * np.pi) * (1 - a)
    p = np.stack([x, y, z], -1)
    p[-1, :, 0] = 0
    # flat on the table: two panels, sewn along the back and over the round crown
    long = np.linalg.norm(np.diff(base, axis=0), axis=1).sum() / 2
    bow = np.linspace(0, np.pi / 2, 24)
    crown = np.stack([crown_ * (1 - np.cos(bow)), high - crown_ + crown_ * np.sin(bow)], 1)
    panel = _net(_line([(0, 0), (long, 0)], half), _line([(crown_, high), (deep, high)], half), _line(np.concatenate([[(0, 0)], crown]), rows), _line([(long, 0), (deep, high * 0.4), (deep, high)], rows))
    panel = panel[:, np.abs(np.arange(2 * half + 1) - half)]
    r = np.concatenate([panel, (s * 0.4)[..., None]], -1)
    r[-1, :, 2] = 0
    front_edge = panel[:, :1, 0]
    flat = np.stack([front_edge - panel[..., 0], panel[..., 1], s], -1)
    k = np.arange(u.size).reshape(u.shape)
    weld = k.copy()
    weld[-1] = np.minimum(k[-1], k[-1][::-1])  # over the top the two sides are one
    f = np.stack([weld[:-1, :-1], weld[:-1, 1:], weld[1:, 1:], weld[1:, :-1]], -1).reshape(-1, 4)
    f = f[:, ::-1]
    used, back = np.unique(f, return_inverse=True)
    hood = _Cut()
    hood.faces, hood.part, hood.parts = back.reshape(-1, 4), np.zeros(len(f), int), ["hood"]
    hood.rest, hood.map, hood.seam = r.reshape(-1, 3)[used], flat.reshape(-1, 3)[used], (a.reshape(-1)[used] < 1e-6) | (w.reshape(-1)[used] > 1 - 1e-6)
    hood.hold = np.where(w.reshape(-1)[used] < 1e-6)[0]
    hood.u, hood.w, hood.deep, hood.side = u.reshape(-1)[used], w.reshape(-1)[used], deep, s.reshape(-1)[used]
    hood.stiff, hood.run = np.where(hood.seam, 0.06, 0.33), w.reshape(-1)[used] * high

    def marks(q):
        """Its front edge is a channel for the cord."""
        far = np.full(len(q), 99.0)
        return dict(seam=np.stack([far, q[:, 1]], 1), edge=np.stack([np.abs(q[:, 0] - 2.4), q[:, 1]], 1), rib=np.zeros((len(q), 2)))

    hood.marks = marks
    q = p.reshape(-1, 3)[used] @ chest.T + c
    q += np.random.default_rng(seed).normal(0, 0.15, q.shape)
    q[hood.hold] = p.reshape(-1, 3)[used][hood.hold] @ chest.T + c
    solid = [(_stand(v), g) for v, g in others]
    behind, up = _stand(chest @ np.array([0, 0, -1.0])) * 100, _stand(chest @ np.array([0, 1.0, 0])) * 100
    turn = lambda v: np.stack([v[:, 0], v[:, 2], -v[:, 1]], 1) * 100
    for turn_, (steps, down, touch) in enumerate(thrown or ((30, behind * 32 + up * 5, False), (34, behind * 3 - up * 22, False), (50, np.array([0, 0, -9.81]), True))):
        if isinstance(down, tuple):
            down = behind * down[0] + up * down[1]
        q = turn(_drape(_stand(q), _stand(hood.rest), hood.faces, solid, "limp" if turn_ < 2 and not thrown else cloth, steps, 7, hold=hood.hold, touch=touch, down=tuple(float(i) for i in down), seams=hood.seam, room=0.003, rub=8.0))
    return hood, q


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


def _on_neck(body, head, RP, nod=6.0, size=0.96):
    """Sets the scanned head on the body's neck, in the body's pose. Gives the points of its skin and a way to bring along what moves with the skull."""
    J, (R, P), at = body.joint[:, 0], RP, body.at
    mid = (head.eyes[0][0] + head.eyes[1][0]) / 2
    tilt = _spin((1, 0, 0), nod)
    on = lambda p: (np.asarray(p, float) - mid) @ tilt.T * size + body.eyes.mean(0) + np.array([0, -0.15, 0.45])
    i = at["head"]
    rigid = lambda p: (on(p) - J[i]) @ R[i].T + P[i]
    q = on(head.v)
    y, z = head.v[:, 1], head.v[:, 2]
    low, high = y + 14.5 + 0.55 * z, y + 7.7 + 0.46 * z  # over the base of the neck, over the base of the skull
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


def _in_sight(v, faces, covers, far=16.0, more=3, ends=None):
    """The faces of the skin that no garment covers, and a few rows more so that no edge shows. covers: trees of garments.
    ends: points that are certainly bare, like fingers: what does not hang together with them is skin seen through a gap, and is left out."""
    n = _outward(v, faces)
    use = np.unique(faces[faces >= 0])
    free = np.zeros(len(v), bool)
    for i in use:
        o = Vector(v[i] + n[i] * 0.02)
        free[i] = not any(t.ray_cast(o, Vector(n[i]), far)[0] is not None for t in covers)
    ok = faces >= 0
    show = (free[faces] & ok).any(1)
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
    return show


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


def _a_head(body, RP, sex, age, looks, face, mood, gaze, hair, hair_color, beard, tone, eyes, brows=1.0, seed=1, count=46000, covers=(), nod=6.0, detail=2, heavy=0.0, bone=1.0, traits=(), line=0.0, big=0.96, photo="auto"):
    """The whole head as objects, on its body: skin down to the collar, eyes, brows, lashes, hair."""
    F = _shapes("face")
    photo = _skin_for(sex, looks, age, face) if photo == "auto" else photo
    head = _Head(_who(sex, age, looks, face, heavy, bone=bone, traits=traits), mood, gaze, photo)
    skin, rigid = _on_neck(body, head, RP, nod, big)
    out = []
    f = head.faces
    o = _as_object("skin", _stand(skin), f, _flesh(tone, beard=beard, age=age, seed=seed, photo=photo), F["uv_skin"])
    n = len(head.maps["lips"])
    pad = lambda a: np.r_[a, np.zeros(len(head.v) - n)]
    _keep(o, "rest", head.rest)
    for name, three in (("map1", ("lips", "blush", "beard")), ("map2", ("socket", "margin", "oil"))):
        _keep(o, name, np.stack([pad(head.maps[k]) for k in three], 1))
    _keep(o, "map3", np.stack([pad(head.maps["ear"]), pad(head.maps["brow"]), pad(_ease(head.hairline - line, -0.2, 1.2) if hair not in ("bald", None) else np.zeros(n))], 1))
    if covers:
        low = np.where(f >= 0, head.v[f][..., 1] + 14.5 + 0.55 * head.v[f][..., 2], 99).min(1) < 3
        show = np.ones(len(f), bool)
        show[low] = _in_sight(skin, f[low], covers, 9.0, 2)
        _only(o, show)
    out.append(_finer(o, detail))
    looks_ = _eye_looks(eyes, seed)
    R = RP[0][body.at["head"]]
    size = np.linalg.norm(rigid(np.array([[0, 1.0, 0]])) - rigid(np.array([[0, 0, 0.0]])))
    for c, r in head.eyes:
        for kind, v, g, ring in _eye():
            e = _as_object("eye " + kind, _stand(rigid(v * r / 1.458 + c)), g, looks_[kind])
            _keep(e, "rest", v)
            _keep(e, "ring", ring)
            e.visible_shadow = kind != "front"
            out.append(e)
    w = _as_object("wet", _stand(rigid(head.v)), F["f_wet"], _shine("tear"))
    w.visible_shadow = False
    out.append(w)
    rng = np.random.default_rng(face * 17 + seed)
    who = "woman" if body.sex == "female" else "man"
    dark = {"blond": "light brown", "blonde": "light brown", "white": "grey", "silver": "grey"}.get(hair_color, hair_color)
    b, bw = _brows(head, rng, who, brows)
    l, lw = _lashes(head, rng, 1.25 if who == "woman" else 1.0)
    lay = lambda q: _stand(rigid(q.reshape(-1, 3))).reshape(q.shape)
    out += [_strands("brows", lay(b), bw * 0.01 * size, _hair_look(dark, 0.35, "brow")), _strands("lashes", lay(l), lw * 0.01 * size, _hair_look("black", 0.35, "lash"))]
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


def _shod(body, RP, kind="sneaker", colors=None, sock=9.0, seed=1, worn=0.25, detail=1.0):
    """Both shoes on the feet, turned and lifted with them. Gives the two empties the shoes hang on, in the person's own frame, and which points of the body they hide."""
    J, (R, P), at = body.joint[:, 0], RP, body.at
    out, gone = [], np.zeros(len(body.v), bool)
    colors, sock = dict(colors or {}, **({} if sock else {"sock": None})), sock or 9.0
    way = np.array([[1, 0, 0], [0, 0, -1], [0, 1, 0]], float)  # from the body's measure (y up) to the scene's (z up)
    legs = np.unique(body.b["f_legs"][body.b["f_legs"] >= 0])
    for s, sign in (("L", 1), ("R", -1)):
        i = at["foot." + s]
        mine = legs[body.v[legs, 0] * sign > 0]
        low = mine[body.v[mine, 1] < 5.0]
        gone[mine[body.v[mine, 1] < J[i, 1] - 1.0]] = True
        d = np.array([0, 0, 1.0])
        for _ in range(3):  # the line through the middle of the heel and the middle of the ball of the foot
            c = np.array([d[2], 0, -d[0]])
            a, b = body.v[low] @ d, body.v[low] @ c
            t = (a - a.min()) / np.ptp(a)
            heel, ball = (b[(t > u) & (t < w)] for u, w in ((0.10, 0.24), (0.64, 0.76)))
            d = _unit(d * np.ptp(a) * 0.53 + c * ((ball.min() + ball.max()) - (heel.min() + heel.max())) / 2)
        long, wide = np.ptp(a), np.ptp(b)
        o = _shoe(kind, length=long, width=min(wide, long * 0.385), side=s, colors=colors, seed=seed, worn=worn, detail=detail, sock=sock)
        rest = d * (a.min() + long * 0.25) + c * (b.min() + b.max()) / 2 + np.array([0, -o["sole"] * 100, 0])
        turn = way @ R[i] @ way.T @ np.array(_spin((0, 0, 1), math.degrees(math.atan2(d[0], d[2]))))
        m = np.eye(4)
        m[:3, :3], m[:3, 3] = turn, way @ (R[i] @ (rest - J[i]) + P[i]) * 0.01
        o.matrix_basis = Matrix(m.tolist())
        out.append(o)
    return out, gone
