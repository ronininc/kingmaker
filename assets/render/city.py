# Houses by the thousand, for a town seen from above: each one is made from its outline on the ground and its height, with real bars
# between its windows, a parapet and a roof full of things. Trees, cars and roof units are sown: one mesh of small squares carries
# hundreds of the same thing. harbour.py lays out a whole city with it. Runs after courts.py, in the same space.


# Outlines on the ground ---------------------------------------------------------------------------------------------------
def _ground_size(q):
    """How many square metres lie within an outline; less than 0 when it runs clockwise."""
    return float(np.sum(q[:, 0] * np.roll(q[:, 1], -1) - np.roll(q[:, 0], -1) * q[:, 1])) / 2


def _outline(points):
    """An outline as places (x, y), counter-clockwise, no place twice and none that lies straight between two others."""
    q = np.array([p[:2] for p in points], float)
    for straight in (False, True, True):
        a, b = q - np.roll(q, 1, 0), np.roll(q, -1, 0) - q
        la, lb = np.hypot(*a.T), np.hypot(*b.T)
        keep = np.abs(a[:, 0] * b[:, 1] - a[:, 1] * b[:, 0]) > 0.006 * la * lb if straight else la > 0.05
        if keep.sum() < 3:
            break
        q = q[keep]
    return q if _ground_size(q) > 0 else q[::-1]


def _inwards(q, d):
    """The outline moved inwards by d metres (outwards when d is less than 0), or None where nothing would be left of it."""
    e = np.roll(q, -1, 0) - q
    n = np.stack([-e[:, 1], e[:, 0]], 1) / np.maximum(np.hypot(*e.T), 1e-9)[:, None]
    m = np.roll(n, 1, 0)
    r = q + (n + m) * (d / np.maximum(1 + (n * m).sum(1), 0.25))[:, None]
    return r if ((np.roll(r, -1, 0) - r) * e).sum(1).min() > 0 else None


def _clipped(q, at, way):
    """What of an outline lies on the side of a line through `at` that `way` points to."""
    s, out = (q - at) @ way, []
    for i in range(len(q)):
        j = (i + 1) % len(q)
        if s[i] >= 0:
            out.append(q[i])
        if (s[i] >= 0) != (s[j] >= 0):
            out.append(q[i] + (q[j] - q[i]) * (s[i] / (s[i] - s[j])))
    return _outline(out) if len(out) > 2 else None


def _lying(q):
    """The smallest box around an outline: the way its long side runs, the way across, its length, its width and its middle."""
    e = np.roll(q, -1, 0) - q
    best = None
    for t in np.unique(np.round(np.arctan2(e[:, 1], e[:, 0]) % (math.pi / 2), 2)):
        u, w = np.array([math.cos(t), math.sin(t)]), np.array([-math.sin(t), math.cos(t)])
        s, v = q @ u, q @ w
        if best is None or np.ptp(s) * np.ptp(v) < best[0]:
            best = (np.ptp(s) * np.ptp(v), u, w, np.ptp(s), np.ptp(v), u * (s.min() + s.max()) / 2 + w * (v.min() + v.max()) / 2)
    _, u, w, long, wide, mid = best
    return (u, w, long, wide, mid) if long >= wide else (w, -u, wide, long, mid)


def _holds(q, places):
    """Which of the places (x, y) lie within an outline."""
    p, inside = np.atleast_2d(np.asarray(places, float)), None
    inside = np.zeros(len(p), bool)
    for (x0, y0), (x1, y1) in zip(q, np.roll(q, -1, 0)):
        if y0 != y1:
            cross = ((p[:, 1] < y0) != (p[:, 1] < y1)) & (p[:, 0] < (x1 - x0) * (p[:, 1] - y0) / (y1 - y0) + x0)
            inside ^= cross
    return inside


def _clear_of(a, b, gap=0.0):
    """Whether two outlines keep clear of each other by a gap. Bent inwards ones count as if they were filled up."""
    for q in (a, b):
        e = np.roll(q, -1, 0) - q
        n = np.stack([e[:, 1], -e[:, 0]], 1) / np.maximum(np.hypot(*e.T), 1e-9)[:, None]
        sa, sb = a @ n.T, b @ n.T
        if ((sa.min(0) > sb.max(0) + gap) | (sb.min(0) > sa.max(0) + gap)).any():
            return True
    return False


class _Kept:
    """Outlines on which nothing else may be built, quick to ask."""

    def __init__(self, outlines=()):
        self.all = list(outlines)
        self.mid = np.array([o.mean(0) for o in self.all]).reshape(-1, 2)
        self.far = np.array([np.hypot(*(o - m).T).max() for o, m in zip(self.all, self.mid)])

    def near(self, q, gap=0.0):
        """Those that touch an outline, or a single place, or come closer to it than gap."""
        if not self.all:
            return []
        q = np.asarray(q, float).reshape(-1, 2)
        m = (q.min(0) + q.max(0)) / 2
        r = 0.0 if len(q) == 1 else float(np.hypot(*(q - m).T).max())
        some = [self.all[i] for i in np.nonzero(np.hypot(self.mid[:, 0] - m[0], self.mid[:, 1] - m[1]) < self.far + r + gap)[0]]
        return [o for o in some if (_holds(o, m)[0] if len(q) == 1 else not _clear_of(q, o, gap))]


def _cut_up(q, big, street, luck, out, lines=None, skew=4.0, least=13.0, narrow=0.72):
    """Cuts ground into pieces of about `big` square metres, again and again across its longer side, the way towns grow. street: how
    wide the gap is at the first cut; the next ones are narrower. lines: takes up the middle of every gap as (from, to, how wide)."""
    u, w, long, wide, mid = _lying(q)
    if _ground_size(q) < big * luck.uniform(0.8, 1.45) or long < least * 2:
        out.append(q)
        return out
    a = math.radians(luck.gauss(0, skew))
    n = np.array([u[0] * math.cos(a) - u[1] * math.sin(a), u[0] * math.sin(a) + u[1] * math.cos(a)])
    at = mid + u * long * luck.uniform(-0.09, 0.09)
    parts = [_clipped(q, at + n * street / 2, n), _clipped(q, at - n * street / 2, -n)]
    if lines is not None and street > 5:
        t = np.array([-n[1], n[0]])
        s = []
        for p0, p1 in zip(q, np.roll(q, -1, 0)):
            d0, d1 = (p0 - at) @ n, (p1 - at) @ n
            if (d0 < 0) != (d1 < 0):
                s.append(((p0 + (p1 - p0) * d0 / (d0 - d1)) - at) @ t)
        if len(s) >= 2:
            lines.append((at + t * min(s), at + t * max(s), street))
    for part in parts:
        if part is not None and _ground_size(part) > 40:
            _cut_up(part, big, max(street * narrow, min(street, 9.5)) if street > 5 else street, luck, out, lines, skew, least, narrow)
    return out


def _across(q, at, way):
    """Where a line through `at` runs inside an outline: [(from, to), ...]."""
    n, s = np.array([-way[1], way[0]]), []
    for p0, p1 in zip(q, np.roll(q, -1, 0)):
        d0, d1 = (p0 - at) @ n, (p1 - at) @ n
        if (d0 < 0) != (d1 < 0):
            s.append((p0 + (p1 - p0) * d0 / (d0 - d1) - at) @ way)
    s.sort()
    return [(at + way * a, at + way * b) for a, b in zip(s[::2], s[1::2]) if b - a > 1]


def _in_strips(q, turn, wide, long, street, luck, out, lines=None):
    """Cuts ground into blocks of one size in rows, all turned the same way, the way planned towns are. It gives what _cut_up gives."""
    a = math.radians(turn)
    u, w = np.array([math.cos(a), math.sin(a)]), np.array([-math.sin(a), math.cos(a)])
    y, top = float((q @ w).min()) + luck.uniform(-0.4, 0) * wide, float((q @ w).max())
    while y < top:
        y1 = y + wide * luck.uniform(0.92, 1.10)
        strip = _clipped(q, w * y, w)
        strip = None if strip is None or len(strip) < 3 else _clipped(strip, w * y1, -w)
        if strip is not None and len(strip) > 2 and _ground_size(strip) > 60:
            x, end = float((strip @ u).min()) - luck.uniform(0, 0.6) * long, float((strip @ u).max())
            while x < end:
                x1 = x + long * luck.uniform(0.8, 1.25)
                cell = _clipped(strip, u * x, u)
                cell = None if cell is None or len(cell) < 3 else _clipped(cell, u * x1, -u)
                if cell is not None and len(cell) > 2 and _ground_size(cell) > 220:
                    out.append(cell)
                if lines is not None and x1 + street < end:
                    lines += [(*k, street) for k in _across(strip, u * (x1 + street / 2) + w * (y + y1) / 2, w)]
                x = x1 + street
        if lines is not None and y1 + street < top:
            lines += [(*k, street) for k in _across(q, w * (y1 + street / 2), u)]
        y = y1 + street
    return out


# What a city is made of -----------------------------------------------------------------------------------------------------
def _city_matter(kind):
    """The surfaces of a town. One of each is enough for all of it: the mark 'tint' gives every house, roof and field its colour."""
    m = material("#ffffff", roughness=0.86)
    g = _Nodes(m.node_tree)
    s = next(n for n in m.node_tree.nodes if n.type == "BSDF_PRINCIPLED").inputs
    at = g.out(g.node("NewGeometry"), "Position")
    x, y, z = g.xyz(at)
    tone = g.vector("ADD", g.stored("tint"), (1.0, 1.0, 1.0))
    one = g.out(g.node("ObjectInfo"), "Random")
    s["Specular IOR Level"].default_value = 0.30
    if kind == "city wall":  # weather: broad stains, and streaks that run down from every edge
        much = g.line(g.noise(at, 0.035, 3), 0.3, 0.7, 0.84, 1.12) * g.line(g.noise(at, 0.40, 4, 0.62), 0.3, 0.7, 0.84, 1.12)
        c = g.shade(tone, much * g.line(g.noise(g.join(x * 1.4, y * 1.4, z * 0.06), 1.0, 3, 0.6), 0.36, 0.70, 1.05, 0.82))
    elif kind == "city roof":  # sheets side by side, some of them new, and the marks that puddles leave
        px, py, own = g.xyz(g.stored("place"))
        a, b = px / 5.2 + own * 3, py / 9.0 + own * 7
        sheet = g.chance(g.join(g.math("FLOOR", a), g.math("FLOOR", b), own * 91))
        seam = g.step(g.math("ABSOLUTE", g.math("FRACT", a) - 0.5), 0.465, 0.495)
        blot = g.noise(g.join(px * 0.11 + own * 40, py * 0.11, own * 9), 1.0, 5, 0.66)
        much = g.line(sheet, 0, 1, 0.90, 1.09) * g.line(blot, 0.3, 0.7, 0.72, 1.18) * g.line(g.noise(at, 1.7, 3, 0.6), 0.3, 0.7, 0.90, 1.08)
        c = g.shade(tone, much * (1 - seam * 0.14))
    elif kind == "city ground":  # patched and worn, with darker spots where cars wait
        patch = g.cells(g.join(x * 0.05, y * 0.05, 0.0), 1.0, "F1", 1.0, "Color")
        much = g.line(g.noise(at, 0.05, 4, 0.6), 0.3, 0.7, 0.86, 1.12) * g.line(g.xyz(patch)[0], 0, 1, 0.93, 1.05) * g.line(g.noise(at, 1.3, 3, 0.65), 0.3, 0.7, 0.88, 1.10)
        c = g.shade(tone, much)
    elif kind == "city grass":  # mown one way and the other, yellow where people walk
        dry = g.noise(at, 0.045, 4, 0.62)
        c = g.blend(tone, g.vector("MULTIPLY", tone, (1.75, 1.32, 1.05)), g.step(dry, 0.46, 0.66) * 0.85)
        c = g.shade(c, g.line(g.noise(at, 0.9, 4, 0.68), 0.3, 0.7, 0.72, 1.22))
        g.put(s["Normal"], g.out(g.node("Bump", {"Height": g.noise(at, 2.6, 3, 0.7), "Strength": 0.5, "Distance": 0.35}), "Normal"))
    elif kind == "city leaves":  # every tree has its own green
        c = g.blend(tone, g.vector("MULTIPLY", tone, (1.55, 1.18, 0.75)), g.step(one, 0.35, 1.0) * 0.75)
        c = g.shade(c, g.line(g.chance(g.join(one * 77, 1.0, 5.0)), 0, 1, 0.80, 1.34))
        t = m.node_tree
        through = g.node("BsdfTranslucent", {"Color": g.vector("MULTIPLY", c, (1.35, 1.25, 0.55))})
        both = g.node("MixShader", {"Fac": 0.32})
        t.links.new(next(n for n in t.nodes if n.type == "BSDF_PRINCIPLED").outputs[0], both.inputs[1])
        t.links.new(through.outputs[0], both.inputs[2])
        t.links.new(both.outputs[0], next(n for n in t.nodes if n.type == "OUTPUT_MATERIAL").inputs["Surface"])
        s["Roughness"].default_value = 0.6
    elif kind == "city car":  # its lacquer goes by chance; what is not lacquer has its tone in the mark
        c = rgb("#c9cbcc")
        for share, paint in ((0.30, "#17181b"), (0.50, "#6d7176"), (0.64, "#9da1a5"), (0.74, "#20304c"), (0.82, "#7b1d1e"), (0.89, "#3c4a42"), (0.94, "#b9ab93"), (0.97, "#c9a02c")):
            c = g.blend(c, rgb(paint), g.math("GREATER_THAN", one, share))
        own = g.math("LESS_THAN", g.xyz(g.stored("tint"))[0], -0.001)
        c = g.blend(c, tone, own)
        s["Roughness"].default_value, s["Specular IOR Level"].default_value = 0.28, 0.6
    elif kind == "city panes":  # the mark 'place' counts windows along the wall and up, and says which house it is
        u, v, own = g.xyz(g.stored("place"))
        fu, fv = g.math("FRACT", u), g.math("FRACT", v)
        cell = g.join(g.math("FLOOR", u), g.math("FLOOR", v), own * 517)
        luck, more = g.xyz(g.out(g.node("TexWhiteNoise", {"Vector": cell}, noise_dimensions="3D"), "Color"))[:2]
        sheer = g.math("GREATER_THAN", own, 5.0)  # walls all of glass: calmer panes, and large dim shapes as if the houses across stood in them
        shapes = g.noise(g.join(u * 0.13 + own * 7, v * 0.075, own * 3), 1.0, 4, 0.62)
        c = g.shade(tone, g.between(g.line(luck, 0, 1, 0.50, 1.45), g.line(luck, 0, 1, 0.84, 1.16) * g.line(shapes, 0.32, 0.68, 0.45, 1.65), sheer))
        blind = g.math("GREATER_THAN", fv, 1 - g.step(more, 0.52, 1.0) * 0.85) * (1 - sheer * 0.8)
        c = g.blend(c, g.vector("ADD", g.shade(tone, 0.55), (0.20, 0.19, 0.17)), blind * 0.75)
        bar = g.math("MAXIMUM", g.step(g.math("ABSOLUTE", fu - 0.5), 0.035, 0.015), g.step(g.math("ABSOLUTE", fv - 0.55), 0.03, 0.012) * 0.6)
        c = g.blend(c, g.vector("ADD", g.shade(tone, 0.8), (0.07, 0.07, 0.07)), bar * 0.6)
        seen = g.noise(g.join(x * 0.06, y * 0.06, z * 0.035), 1.0, 5, 0.68) * 0.5 + g.noise(g.join(x * 0.21, y * 0.21, z * 0.02), 1.0, 4, 0.66) * 0.5  # broken, streaky mirror images of clouds and pale houses
        c = g.blend(g.shade(c, g.line(seen, 0.36, 0.49, g.between(1.0, 0.45, sheer), 1.0)), (0.40, 0.44, 0.48, 1.0), g.step(seen, 0.49, 0.62) * g.between(0.06, 0.72, sheer))
        shop = g.math("LESS_THAN", v, 0.0)  # the ground floor: some of it lit, all of it darker
        c = g.blend(c, g.blend(g.shade(tone, 0.45), (0.42, 0.31, 0.19, 1), g.step(luck, 0.62, 0.9) * 0.8), shop)
        lean = g.vector("SUBTRACT", g.out(g.node("TexWhiteNoise", {"Vector": g.vector("ADD", cell, (3.0, 5.0, 7.0))}, noise_dimensions="3D"), "Color"), (0.5, 0.5, 0.5))
        g.put(s["Normal"], g.vector("NORMALIZE", g.vector("ADD", g.out(g.node("NewGeometry"), "Normal"), g.shade(lean, g.between(0.030, 0.010, sheer)))))
        g.put(s["Roughness"], g.between(0.07, 0.5, blind * 0.5))
        s["Specular IOR Level"].default_value = 0.85
    else:
        raise ValueError("A city has no %r" % kind)
    g.put(s["Base Color"], c)
    m["plain"] = True
    m.name = kind
    return m


def _of_city(*kinds):
    """Makes sure that these surfaces are there."""
    for kind in kinds:
        if kind not in _looks:
            _looks[kind] = _city_matter(kind)


def _tone(color, much=1.0):
    """A colour as the mark 'tint' wants it."""
    return tuple(v * much - 1 for v in (rgb(color)[:3] if isinstance(color, str) else color[:3]))


def _varied(luck, color, much=0.08):
    """The same colour, a little lighter or darker and a little warmer or colder."""
    a, b = 1 + luck.uniform(-much, much), luck.uniform(-much, much) * 0.4
    r, g_, b_ = rgb(color)[:3] if isinstance(color, str) else color[:3]
    return (r * a * (1 + b), g_ * a, b_ * a * (1 - b))


# Many of one thing ------------------------------------------------------------------------------------------------------------
def _sown(me, spots, name=None):
    """Many copies of one mesh, each at (x, y, z, turn in degrees, size). One mesh of small squares carries them all, so thousands
    of trees or cars cost no more than one."""
    q = np.asarray(spots, float).reshape(-1, 5)
    if not len(q):
        return None
    a, half = np.radians(q[:, 3]), q[:, 4] / 2
    c, s = np.cos(a) * half, np.sin(a) * half
    v = np.stack([np.stack([q[:, 0] + i * c - j * s, q[:, 1] + i * s + j * c, q[:, 2]], 1) for i, j in ((-1, -1), (1, -1), (1, 1), (-1, 1))], 1).reshape(-1, 3)
    bed = bpy.data.meshes.new((name or me.name) + " places")
    bed.vertices.add(len(v))
    bed.vertices.foreach_set("co", v.astype(np.float32).ravel())
    bed.loops.add(len(v))
    bed.loops.foreach_set("vertex_index", np.arange(len(v), dtype=np.int32))
    bed.polygons.add(len(q))
    bed.polygons.foreach_set("loop_start", np.arange(len(q), dtype=np.int32) * 4)
    bed.update(calc_edges=True)
    carrier, one = bpy.data.objects.new(name or me.name, bed), bpy.data.objects.new(me.name, me)
    scene.collection.objects.link(carrier)
    scene.collection.objects.link(one)
    one.parent = carrier
    carrier.instance_type, carrier.use_instance_faces_scale = "FACES", True
    carrier.show_instancer_for_render = carrier.show_instancer_for_viewport = False
    return carrier


class _Dyed(_Parts):
    """Parts that share one surface, each in its own colour: p.box((0, 0, 1), (2, 1, 1), "#8a8f94"). For things seen from afar."""

    def __init__(self, seed=1, look="city wall"):
        super().__init__(seed)
        _of_city(look)
        self.look = look

    def add(self, verts, faces, look, soft=False, tint=None, soot=None, **marks):
        shade = np.ones(len(verts)) if tint is None else 1 + np.asarray(tint, float)
        return super().add(verts, faces, self.look, soft, tint=(np.array(_tone(look)) + 1) * shade[:, None] - 1, **marks)

    def sides(self, faces, look, soft, first):
        super().sides(faces, self.look, soft, first)

    def box(self, at, size, look, turn=None, edge=None):
        """Six plain sides: edges are too fine to be seen from up here."""
        v = np.array([(x, y, z) for x in (-0.5, 0.5) for y in (-0.5, 0.5) for z in (-0.5, 0.5)]) * np.array(size, float)
        if turn is not None:
            v = v @ np.array(Euler([math.radians(a) for a in turn]).to_matrix()).T
        return self.add(v + np.array(at, float), np.array([(0, 1, 3, 2), (4, 6, 7, 5), (0, 4, 5, 1), (2, 3, 7, 6), (1, 5, 7, 3), (0, 2, 6, 4)]), look)


# Houses -----------------------------------------------------------------------------------------------------------------------
_FRONTS = {  # how wide a bay is, how high a floor; upright parts: how wide, how far out; level parts: how high, how far out; the ground floor
    "grid": (3.0, 3.7, 0.85, 0.42, 1.25, 0.34, 5.5), "fine": (1.75, 3.6, 0.66, 0.50, 1.20, 0.34, 6.5), "bands": (7.0, 3.8, 0.35, 0.03, 1.95, 0.32, 6.0), "ribs": (1.7, 3.8, 0.55, 0.66, 1.05, 0.08, 8.0),
    "glass": (1.6, 3.9, 0.10, 0.12, 0.50, 0.07, 6.0), "frame": (4.6, 3.9, 0.30, 0.30, 0.40, 0.22, 6.0), "brick": (2.9, 3.5, 1.50, 0.26, 1.70, 0.22, 4.4), "stone": (3.1, 3.9, 1.30, 0.36, 1.50, 0.26, 5.5),
    "lines": (4.8, 3.8, 0.75, 0.80, 0.34, 0.06, 7.0), "row": (2.1, 3.1, 1.12, 0.16, 1.50, 0.14, 3.4), "flats": (3.4, 3.0, 1.20, 0.26, 1.30, 0.30, 4.0), "works": (5.4, 4.7, 1.15, 0.34, 1.60, 0.26, 5.2), "blank": (0, 4.0, 0, 0, 0, 0, 0),
}
_BRICKS = ("#86554a", "#7a514a", "#8f6157", "#6d4a46", "#956c5e", "#7f6357", "#89605a", "#755a56")
_STONES = ("#b1a48f", "#a3978a", "#bcb2a0", "#958c80", "#b3aca2", "#a0957f", "#8f8a86", "#aba19c", "#857d76", "#79726c")
_GREYS = ("#9a9da0", "#878b90", "#aeb0b0", "#74787e", "#bfc1c0", "#8f9296", "#676b72")
_PANES = ("#2f3d49", "#364653", "#2b3a40", "#3a4650", "#33454a", "#40505c")
_ROOFS = ("#666a70", "#777b80", "#868a8e", "#585c62", "#94979a", "#9d9a94", "#70747a", "#4e5258", "#a8aaab", "#7b7a78")
_ROOFS_LIGHT, _ROOFS_DARK, _ROOFS_WARM = ("#f4f4f1", "#dcdddb", "#fbfbf9", "#cfd2d2", "#f8f7f2", "#e4e1d8"), ("#3c4046", "#474b51", "#51555b", "#44474b", "#5a5d62"), ("#a48d74", "#8d7a68", "#94614f", "#b09c80", "#7d6a5c")


def _roof_tone(luck, light=0.26, dark=0.30, warm=0.08):
    """The colour of a flat roof. From above it tells one house from the next: white, tarred, gravel, warm stone, now and then copper."""
    r = luck.random()
    if r > 0.965:
        return _varied(luck, luck.choice(("#7fa99a", "#8fb5a6", "#6d8ba6", "#a4675a", "#6f8f86")), 0.12)
    return _varied(luck, luck.choice(_ROOFS_LIGHT if r < light else _ROOFS_DARK if r < light + dark else _ROOFS_WARM if r < light + dark + warm else _ROOFS), 0.10)


def _coping(color):
    """The stone on top of a wall of this colour: greyer than the wall, and never as dark."""
    c = np.array(rgb(color)[:3] if isinstance(color, str) else color[:3])
    return tuple(c * 0.25 + (float(c @ (0.21, 0.72, 0.07)) * 0.62 + 0.22) * np.array((1.0, 0.97, 0.92)) * 0.75)


def _notched(q, luck):
    """An outline of four corners with a bite out of one side, for a yard, or with one corner gone: old blocks need light inside."""
    if len(q) != 4:
        return q
    q = np.roll(q, -luck.randrange(4), 0)
    a, b, c, d = q
    at = lambda u, v: a + (b - a) * u + (d - a) * v + (a - b + c - d) * u * v
    if luck.random() < 0.62:
        w, h, m = luck.uniform(0.12, 0.22), luck.uniform(0.35, 0.62), luck.uniform(0.40, 0.60)
        return _outline([a, at(m - w, 0), at(m - w, h), at(m + w, h), at(m + w, 0), b, c, d])
    u, v = luck.uniform(0.38, 0.62), luck.uniform(0.38, 0.62)
    return _outline([at(u, 0), b, c, d, at(0, v), at(u, v)])


class _Town:
    """Takes up houses one after the other and makes a few big meshes of all of them. done() puts them into the scene."""

    def __init__(self, seed=1):
        _of_city("city wall", "city roof", "city ground", "city grass", "city leaves", "city car", "city panes")
        self.luck, self.walls, self.bars, self.flats, self.caps, self.spots = random.Random(seed), [], [], [], [], {}
        self.more, self.ribbons = _Dyed(seed), {}  # ribbons: strips along ways, kept by their surface

    def flat(self, q, z, color, look="city ground", own=None, axis=None):
        """A level field over an outline: a roof, a square, a lawn."""
        q = np.asarray(q, float)
        u, w, _, _, mid = _lying(q) if axis is None else (axis, np.array([-axis[1], axis[0]]), 0, 0, q.mean(0))
        self.flats.append((look, q, z, _tone(color), np.column_stack([(q - mid) @ u, (q - mid) @ w, np.full(len(q), self.luck.random() if own is None else own)])))
        return self

    def rim(self, q, z, high, wide, color, out=0.0):
        """The top of a wall around a roof and its inner side."""
        inner, outer = _inwards(q, wide), _inwards(q, -out) if out else q
        if inner is not None and outer is not None:
            self.caps.append((outer, inner, z, z + high, _tone(color)))
        return self

    def sow(self, what, x, y, z=0.0, turn=0.0, size=1.0):
        self.spots.setdefault(what, []).append((x, y, z, turn, size))
        return self

    def ring(self, q, z0, z1, face, wall, trim, glass, own, par=0.0, blind=(), first=None, fit=(1.0, 1.0)):
        """Walls along an outline. blind: the numbers of those without windows. fit: how much wider and higher than usual the windows are."""
        bay, storey, pw, po, bh, bo, ground = _FRONTS[face]
        bay, pw, storey, bh, own = bay * fit[0], pw * fit[0], storey * fit[1], bh * fit[1], own + 10 * (face in ("glass", "frame", "lines"))
        e = np.roll(q, -1, 0) - q
        long = np.hypot(*e.T)
        way = np.arctan2(e[:, 1], e[:, 0])
        bend = np.clip(np.tan(((way - np.roll(way, 1) + math.pi) % math.tau - math.pi) / 2), -1.0, 1.6)  # how much longer the outer line is at each corner
        first = (ground if z0 < 1 else 0.0) if first is None else first
        if z1 - z0 < first + storey * 0.7:
            first = 0.0 if z1 - z0 < storey * 1.5 else z1 - z0 - storey
        floors = max(1, round((z1 - z0 - first) / storey))
        for i in range(len(q)):
            bays = 0 if face == "blank" or i in blind else max(1, round(long[i] / bay))
            a, b = q[i], q[(i + 1) % len(q)]
            self.walls.append((a[0], a[1], b[0], b[1], z0, z1, bend[i], bend[(i + 1) % len(q)], bays, floors, first, (z1 - z0 - first) / floors, min(pw, long[i] / max(bays, 1) * 0.5), po, bh, bo, par, *_tone(wall), *_tone(trim), *_tone(glass), own))
        return len(self.walls) - len(q)

    def bar(self, k, u0, u1, z0, z1, o0, o1, color, sides=31):
        """A box on wall number k: from u0 to u1 along it, from z0 to z1, and from o0 to o1 out of it. sides: 1 front, 2 top, 4 below, 8 and 16 the ends."""
        self.bars.append((k, u0, u1, z0, z1, o0, o1, sides, *_tone(color)))
        return self

    def house(self, q, high, face="brick", wall="#8a4b3c", glass="#36434e", roof="#70747a", trim=None, z=0.0, par=0.9, steps=(), blind=(), first=None, things=1.0, extra=True):
        """A house over an outline. steps: [(share of the height, metres), ...] where it draws in. things: how much stands on its roof."""
        q, luck, own = _outline(q), self.luck, self.luck.random()
        trim, levels, fit = trim or wall, [(0.0, q)], (luck.uniform(0.86, 1.28), luck.uniform(0.94, 1.10)) if extra else (1.0, 1.0)
        belts = extra and face in ("brick", "stone", "grid") and luck.random() < 0.6
        for share, d in steps:
            r = _inwards(levels[-1][1], d)
            if r is not None:
                levels.append((share, r))
        for k, (share, r) in enumerate(levels):
            z0, z1 = z + high * share, z + high * (levels[k + 1][0] if k + 1 < len(levels) else 1.0)
            n = self.ring(r, z0, z1, face, wall, trim, glass, own, par, blind if k == 0 else (), first, fit)
            out = max(_FRONTS[face][3], _FRONTS[face][5]) if face != "blank" else 0.0
            self.flat(r, z1 - 0.02, roof, "city roof", own)
            self.rim(r, z1 - 0.05, par + 0.05, 0.38, _coping(trim), _FRONTS[face][5])
            if extra and face in ("brick", "stone", "row") and k == len(levels) - 1:  # a moulding under the edge of the roof
                for i in range(len(r)):
                    if i not in blind:
                        l = math.dist(r[i], r[(i + 1) % len(r)])
                        self.bar(n + i, -0.4, l + 0.4, z1 + par - 0.95, z1 + par - 0.25, 0.0, out + 0.30, trim, 7)
            for i in range(len(r)) if belts else ():  # bands of stone over the ground floor and under the top one
                floors, first_, storey = self.walls[n + i][9:12]
                for f in {0, floors - 1} if floors > 3 and i not in blind else ():
                    self.bar(n + i, -0.2, math.dist(r[i], r[(i + 1) % len(r)]) + 0.2, z0 + first_ + f * storey - 0.5, z0 + first_ + f * storey + 0.2, 0.0, out + 0.16, trim, 7)
            if extra and face == "flats":
                for i in range(len(r)):
                    w = self.walls[n + i]
                    bays, floors, storey = int(w[8]), int(w[9]), w[11]
                    if bays < 2 or i in blind:
                        continue
                    l = math.dist(r[i], r[(i + 1) % len(r)]) / bays
                    for b in range(luck.randrange(2), bays, 2):
                        for f in range(floors):
                            f_ = z0 + w[10] + f * storey
                            self.bar(n + i, b * l + 0.25, (b + 1) * l - 0.25, f_ - 0.18, f_ + 0.92, 0.2, 1.45, trim)
            if things and k == len(levels) - 1:
                self.on_roof(r, z1, things, own, face)
        return levels[-1][1], z + high

    def on_roof(self, q, z, much=1.0, own=0.5, face="brick"):
        """What stands on a flat roof: fans in rows, a hut over the stairs, pipes, skylights, vents, and sheets of another colour."""
        luck, inner = self.luck, _inwards(q, 1.1)
        if inner is None:
            return
        u, w, long, wide, mid = _lying(q)
        turn, room, taken = math.degrees(math.atan2(u[1], u[0])), long * wide, []

        def at(x, y):
            return mid + u * x + w * y

        def free(x, y, a, b):
            if any(abs(x - x1) < a + a1 and abs(y - y1) < b + b1 for x1, y1, a1, b1 in taken) or not _holds(inner, [at(x + i * a, y + j * b) for i in (-1, 1) for j in (-1, 1)]).all():
                return False
            taken.append((x, y, a, b))
            return True
        for _ in range(int(min(7, 0.6 + room / 200) * luck.uniform(0.5, 1.5))):  # sheets of another age
            a, b = luck.uniform(0.08, 0.30) * long, luck.uniform(0.12, 0.42) * wide
            x, y = luck.uniform(-0.4, 0.4) * long, luck.uniform(-0.35, 0.35) * wide
            c = np.array([at(x + i * a, y + j * b) for i, j in ((-1, -1), (1, -1), (1, 1), (-1, 1))])
            if _holds(inner, c).all():
                self.flat(c, z + 0.01 + 0.004 * _, _roof_tone(luck), "city roof", luck.random(), u)
        if room > 420 and face in ("brick", "stone", "works", "row"):  # wells that bring light down into deep houses
            for _ in range(1 + (room > 1100)):
                x, y, a, b = luck.uniform(-0.3, 0.3) * long, luck.uniform(-0.2, 0.2) * wide, luck.uniform(1.6, 4.5), luck.uniform(1.4, 2.6)
                if luck.random() < 0.5 * much and free(x, y, a + 0.4, b + 0.4):
                    c = np.array([at(x + i * a, y + j * b) for i, j in ((-1, -1), (1, -1), (1, 1), (-1, 1))])
                    self.flat(c, z + 0.05, "#1b1d21", "city roof", 0.5, u)
                    self.rim(c, z, 0.7, 0.3, "#8d8a85")
        if room > 260 and luck.random() < 0.05 * much:  # a garden on the roof
            x, y, a, b = luck.uniform(-0.2, 0.2) * long, luck.uniform(-0.15, 0.15) * wide, 0.2 * long, 0.22 * wide
            if free(x, y, a, b):
                self.flat([at(x + i * a, y + j * b) for i, j in ((-1, -1), (1, -1), (1, 1), (-1, 1))], z + 0.12, luck.choice(("#6f8f3f", "#7c9446", "#5f7f3a")), "city grass", 0.5, u)
        for size in ((0.12, 0.23, 0.14, 0.25), (0.06, 0.12, 0.10, 0.18), (0.05, 0.09, 0.08, 0.16)):  # rooms for machines, with their own roofs
            if room < (600, 420, 900)[(size[0] < 0.1) + (size[0] < 0.055)] or luck.random() > 0.78 * much:
                continue
            a, b, h = long * luck.uniform(*size[:2]), wide * luck.uniform(*size[2:]), luck.uniform(2.6, 5.2)
            x, y = luck.uniform(-0.30, 0.30) * long, luck.uniform(-0.24, 0.24) * wide
            if free(x, y, a, b):
                c, tone = np.array([at(x + i * a, y + j * b) for i, j in ((-1, -1), (1, -1), (1, 1), (-1, 1))]), _varied(luck, luck.choice(_GREYS + _STONES[:3]), 0.1)
                self.ring(c, z, z + h, "blank", tone, tone, "#333333", own)
                self.flat(c, z + h, _roof_tone(luck), "city roof", luck.random(), u)
                self.rim(c, z + h - 0.02, 0.4, 0.25, tone)
                for i in range(max(1, int(a / 1.8))):
                    for j in range(max(1, int(b / 2.4))):
                        if luck.random() < 0.7:
                            self.sow("roof fan", *at(x - a + (i + 0.5) * 2 * a / max(1, int(a / 1.8)), y - b + (j + 0.5) * 2 * b / max(1, int(b / 2.4))), z + h, turn, luck.uniform(1.1, 1.5))
        if room > 110 and luck.random() < 0.8:
            for _ in range(1 + (room > 900)):
                x, y = luck.uniform(-0.38, 0.38) * long, luck.choice((-0.28, 0.28, 0.0)) * wide
                if free(x, y, 2.4, 1.9):
                    self.sow("roof hut", *at(x, y), z, turn + luck.choice((0, 180)), luck.uniform(0.85, 1.15))
        for _ in range(int(luck.uniform(0.8, 2.2) * much * min(9, 1 + room / 190))):  # machines in rows
            kind, a, b = luck.choice((("roof unit", 1.25, 0.95), ("roof unit", 1.25, 0.95), ("roof fan", 0.85, 0.85), ("roof fan", 0.85, 0.85), ("roof chiller", 2.9, 1.2), ("roof light", 1.5, 0.9), ("roof pipe", 3.8, 0.45)))
            x, y, n = luck.uniform(-0.42, 0.42) * long, luck.uniform(-0.40, 0.40) * wide, luck.choice((1, 2, 3, 4, 6)) if kind != "roof pipe" else 1
            t = luck.choice((0, 180))
            for k in range(n):
                if room > 90 and free(x + k * (2 * a + 0.5), y, a, b):
                    self.sow(kind, *at(x + k * (2 * a + 0.5), y), z, turn + t, 1.0)
        for _ in range(int(min(14, 1 + room / 90) * much * luck.uniform(0.5, 1.2))):
            x, y = luck.uniform(-0.46, 0.46) * long, luck.uniform(-0.44, 0.44) * wide
            if free(x, y, 0.35, 0.35):
                self.sow("roof vent", *at(x, y), z, luck.uniform(0, 360), luck.uniform(0.7, 1.3))
        if face in ("brick", "row", "works") and luck.random() < 0.10 and room > 150 and free(0.3 * long, 0.2 * wide, 1.8, 1.8):
            self.sow("roof tank", *at(0.3 * long, 0.2 * wide), z, turn, luck.uniform(0.8, 1.15))
        if z > 45 and luck.random() < 0.4 and free(-0.2 * long, 0.1 * wide, 0.5, 0.5):
            self.sow("roof mast", *at(-0.2 * long, 0.1 * wide), z, turn, luck.uniform(0.7, 1.4))

    def gable(self, q, z, rise, color, wall, over=0.35):
        """A roof with a ridge over an outline of four corners."""
        r = _inwards(q, -over)
        r = q if r is None else r
        if math.dist(r[0], r[1]) < math.dist(r[1], r[2]):
            r = np.roll(r, -1, 0)
        a, b = (r[1] + r[2]) / 2, (r[3] + r[0]) / 2  # the ridge runs along the long sides
        v = np.array([(*r[0], z), (*r[1], z), (*r[2], z), (*r[3], z), (*b, z + rise), (*a, z + rise)])
        self.more.add(v, [(0, 1, 5, 4), (2, 3, 4, 5)], color if isinstance(color, str) else "#ffffff", tint=None if isinstance(color, str) else np.zeros(6))
        self.more.add(v, [(1, 2, 5), (3, 0, 4)], wall)
        return self

    def slope(self, q, z, inward, rise, color):
        """A sloping storey of slate on top of the walls. It gives the outline of the flat part above, or None where there is no room."""
        top, k = _inwards(q, inward), len(q)
        if top is None or len(top) != k:
            return None
        i, j = np.arange(k), (np.arange(k) + 1) % k
        self.more.add(np.concatenate([np.column_stack([q, np.full(k, z)]), np.column_stack([top, np.full(k, z + rise)])]), np.stack([i, j, j + k, i + k], 1), color)
        return top

    def _boxes(self, d, out, a, k, u0, u1, z0, z1, o0, o1, sides, tint):
        n = len(k)
        v = np.empty((n, 8, 3))
        for iu, u in enumerate((u0, u1)):
            for io, o in enumerate((o0, o1)):
                xy = a[k] + d[k] * u[:, None] + out[k] * o[:, None]
                for iz, z in enumerate((z0, z1)):
                    v[:, iu * 4 + io * 2 + iz, :2], v[:, iu * 4 + io * 2 + iz, 2] = xy, z
        f = np.concatenate([np.nonzero(sides & bit)[0][:, None] * 8 + np.array(corners) for bit, corners in ((1, (2, 6, 7, 3)), (2, (3, 7, 5, 1)), (4, (0, 4, 6, 2)), (8, (0, 2, 3, 1)), (16, (6, 4, 5, 7)))])
        return v.reshape(-1, 3), f, np.repeat(tint, 8, 0)

    def _fronts(self, stone, panes):
        w, rng = np.array(self.walls, float), np.random.default_rng(len(self.walls))
        a, d = w[:, 0:2], w[:, 2:4] - w[:, 0:2]
        z0, z1, ea, eb, bays, floors, first, storey, pw, po, bh, bo, par = w[:, 4:17].T
        long = np.hypot(*d.T)
        d = d / long[:, None]
        out, wall, trim, glass, own = np.stack([d[:, 1], -d[:, 0]], 1), w[:, 17:20], w[:, 20:23], w[:, 23:26], w[:, 26]
        i = np.nonzero(bays > 0)[0]
        if len(i):
            b, lo, hi = a[i] + d[i] * long[i, None], z0[i], z1[i]
            v = np.stack([np.column_stack([a[i], lo]), np.column_stack([b, lo]), np.column_stack([b, hi]), np.column_stack([a[i], hi])], 1).reshape(-1, 3)
            low, up, side = -first[i] / storey[i], floors[i], bays[i]
            place = np.stack([np.column_stack([0 * low, low, own[i]]), np.column_stack([side, low, own[i]]), np.column_stack([side, up, own[i]]), np.column_stack([0 * low, up, own[i]])], 1).reshape(-1, 3)
            panes.add(v, np.arange(len(i) * 4).reshape(-1, 4), "city panes", tint=np.repeat(glass[i], 4, 0), place=place)
            n = floors[i].astype(int) + 1  # the level parts
            k = np.repeat(i, n)
            j = np.arange(len(k)) - np.repeat(np.cumsum(n) - n, n)
            z, top = z0[k] + first[k] + j * storey[k], j == floors[k]
            lo, hi = np.where(top, z1[k] - 0.5 * bh[k], np.maximum(z - 0.42 * bh[k], z0[k])), np.where(top, z1[k] + par[k], z + 0.58 * bh[k])
            stone.add(*self._swap(self._boxes(d, out, a, k, -ea[k] * bo[k], long[k] + eb[k] * bo[k], lo, hi, 0 * lo, bo[k], np.where(top, 5, 7), wall[k] + rng.normal(0, 0.012, (len(k), 1)) * (1 + wall[k]))))
            n = bays[i].astype(int) + 1  # the upright parts
            k = np.repeat(i, n)
            j = np.arange(len(k)) - np.repeat(np.cumsum(n) - n, n)
            c, h = long[k] * j / bays[k], pw[k] / 2
            u0, u1 = np.where(j == 0, -ea[k] * po[k], c - h), np.where(j == bays[k], long[k] + eb[k] * po[k], c + h)
            stone.add(*self._swap(self._boxes(d, out, a, k, u0, u1, z0[k], z1[k] + par[k] * 0.96, 0 * c, po[k], np.full(len(k), 27), trim[k])))
        i = np.nonzero(bays == 0)[0]
        if len(i):
            stone.add(*self._swap(self._boxes(d, out, a, i, -ea[i] * 0.12, long[i] + eb[i] * 0.12, z0[i], z1[i] + par[i], np.zeros(len(i)), np.full(len(i), 0.12), np.full(len(i), 1), wall[i])))
        if self.bars:
            b = np.array(self.bars, float)
            stone.add(*self._swap(self._boxes(d, out, a, b[:, 0].astype(int), *b[:, 1:7].T, b[:, 7].astype(int), b[:, 8:11])))

    @staticmethod
    def _swap(made):
        v, f, tint = made
        return v, f, "city wall", False, tint

    def done(self, name="Town"):
        out, stone, panes = [], _Parts(1), _Parts(2)
        if self.walls:
            self._fronts(stone, panes)
        for outer, inner, z0, z1, tint in self.caps:
            n, i = len(outer), np.arange(len(outer))
            j = (i + 1) % n
            v = np.concatenate([np.column_stack([outer, np.full(n, z1)]), np.column_stack([inner, np.full(n, z1)]), np.column_stack([inner, np.full(n, z0)])])
            stone.add(v, np.concatenate([np.stack([i, j, j + n, i + n], 1), np.stack([j + 2 * n, i + 2 * n, i + n, j + n], 1)]), "city wall", tint=np.tile(tint, (3 * n, 1)))
        for look in sorted({f[0] for f in self.flats}):
            p = _Parts(3)
            for _, q, z, tint, place in (f for f in self.flats if f[0] == look):
                p.add(np.column_stack([q, np.full(len(q), z)]), [list(range(len(q)))], look, tint=np.tile(tint, (len(q), 1)), place=place)
            out.append(_on_its_feet(p.done(name + " " + look.split()[-1]), name=name + " " + look.split()[-1]))
        for p, what in ((stone, "walls"), (panes, "windows"), (self.more, "more"), *((r, k.split()[-1] + " strips") for k, r in self.ribbons.items())):
            if p.n:
                out.append(_on_its_feet(p.done(name + " " + what), name=name + " " + what))
        for what, spots in self.spots.items():
            out.append(_sown(_small(what), spots, name + " " + what))
        return out


# Small things, sown by the hundred ----------------------------------------------------------------------------------------------
_CITY_THINGS, _small_made = {}, {}


def _sown_as(*names):
    def keep(make):
        for i, n in enumerate(names):
            _CITY_THINGS[n] = (make, i)
        return make
    return keep


def _small(name):
    if name not in _small_made:
        make, i = _CITY_THINGS[name]
        _small_made[name] = make(i, name).done(name.capitalize())
    return _small_made[name]


def _fan_top(p, x, y, z, r, frame="#8d9196"):
    """A fan that lies in the top of a machine: a rim, a dark hole and its blades."""
    p.round([(r, 0), (r, 0.10), (r * 0.90, 0.10), (r * 0.86, 0.02)], (x, y, z), frame, None, 14, False, True)
    p.round([(r * 0.87, 0.0), (0, 0.0)], (x, y, z + 0.025), "#17191c", None, 14, False, True)
    for k in range(4):
        p.box((x, y, z + 0.05), (r * 1.7, r * 0.20, 0.02), "#4b4f54", (14, 0, k * 45))
    p.round([(r * 0.2, 0), (r * 0.2, 0.07), (0, 0.08)], (x, y, z + 0.02), frame, None, 8, False)


@_sown_as("roof unit")
def _small_unit(i, name):
    p = _Dyed(3)
    p.box((0, 0, 0.92), (2.3, 1.6, 1.25), "#a4a8ab").box((0, 0, 0.15), (2.1, 1.4, 0.3), "#54585c").box((0.55, 0, 1.58), (1.0, 1.5, 0.08), "#8d9195")
    for s in (-1, 1):
        for k in range(5):
            p.box((0.1, s * 0.81, 0.50 + k * 0.21), (1.7, 0.03, 0.09), "#4d5156")
    _fan_top(p, -0.55, 0, 1.55, 0.52)
    return p.box((1.35, 0.2, 0.7), (0.5, 0.6, 0.6), "#8a8e92").tube([(1.5, 0.2, 0.9), (1.9, 0.2, 0.9), (1.9, 0.2, 0.0)], 0.16, "#8f9397", 6)


@_sown_as("roof fan")
def _small_fan(i, name):
    p = _Dyed(4)
    p.box((0, 0, 0.62), (1.45, 1.45, 1.0), "#9da1a4").box((0, 0, 0.06), (1.3, 1.3, 0.12), "#55595d")
    for s in (-1, 1):
        p.box((0, s * 0.73, 0.62), (1.2, 0.03, 0.72), "#5b5f64").box((s * 0.73, 0, 0.62), (0.03, 1.2, 0.72), "#5b5f64")
    _fan_top(p, 0, 0, 1.12, 0.62, "#84888c")
    return p


@_sown_as("roof chiller")
def _small_chiller(i, name):
    p = _Dyed(5)
    p.box((0, 0, 1.35), (5.6, 2.2, 1.7), "#90959a").box((0, 0, 0.25), (5.3, 1.9, 0.5), "#3f4347").box((0, 0, 2.24), (5.7, 2.3, 0.1), "#a6aaad")
    for k in range(9):
        for s in (-1, 1):
            p.box((-2.45 + k * 0.61, s * 1.11, 1.35), (0.44, 0.03, 1.45), "#565b60")
    for k in range(6):
        _fan_top(p, -1.85 + (k % 3) * 1.85, (-0.52, 0.52)[k // 3], 2.29, 0.47)
    return p.tube([(-2.6, 0.6, 1.0), (-3.3, 0.6, 1.0), (-3.3, 0.6, 0.1)], 0.13, "#7d8185", 6)


@_sown_as("roof hut")
def _small_hut(i, name):
    p = _Dyed(6)
    p.box((0, 0, 1.4), (4.4, 3.2, 2.8), "#a29d95").box((0, 0, 2.86), (4.7, 3.5, 0.14), "#7a7d80").box((0, 0, 2.95), (4.3, 3.1, 0.06), "#63676b")
    p.box((-0.9, -1.62, 1.05), (1.0, 0.05, 2.1), "#4a4f55").box((-0.9, -1.75, 2.25), (1.4, 0.4, 0.07), "#6c7074").box((1.0, -1.62, 1.6), (0.9, 0.05, 0.7), "#33383d")
    p.box((2.24, 0.3, 1.5), (0.05, 1.2, 0.9), "#5c6166")
    return p.box((1.2, 0.6, 3.25), (0.8, 0.8, 0.55), "#8d9196").tube([(-1.2, 0.8, 2.9), (-1.2, 0.8, 3.7)], 0.10, "#85898d", 6)


@_sown_as("roof light")
def _small_light(i, name):
    p = _Dyed(7)
    p.box((0, 0, 0.18), (2.9, 1.7, 0.36), "#b9bbba")
    v = np.array([(-1.35, -0.75, 0.36), (1.35, -0.75, 0.36), (1.35, 0.75, 0.36), (-1.35, 0.75, 0.36), (-1.35, 0, 0.78), (1.35, 0, 0.78)])
    p.add(v, [(0, 1, 5, 4), (2, 3, 4, 5)], "#7f97a3").add(v, [(1, 2, 5), (3, 0, 4)], "#9fb0b7")
    for k in range(4):
        x = -1.35 + k * 0.9
        p.add(np.array([(x - 0.03, -0.76, 0.37), (x + 0.03, -0.76, 0.37), (x + 0.03, 0, 0.80), (x - 0.03, 0, 0.80), (x + 0.03, 0.76, 0.37), (x - 0.03, 0.76, 0.37)]), [(0, 1, 2, 3), (3, 2, 4, 5)], "#d7d9d8")
    return p


@_sown_as("roof pipe")
def _small_pipe(i, name):
    p = _Dyed(8)
    p.box((0, 0, 0.62), (7.0, 0.62, 0.52), "#a0a4a7").box((3.35, 0, 0.3), (0.62, 0.62, 0.6), "#94989b").box((-3.35, 0.0, 0.3), (0.62, 0.62, 0.6), "#94989b")
    for k in range(6):
        p.box((-2.8 + k * 1.12, 0, 0.62), (0.05, 0.68, 0.58), "#7d8184").box((-2.8 + k * 1.12, 0, 0.18), (0.09, 0.5, 0.36), "#5b5f63")
    return p


@_sown_as("roof vent")
def _small_vent(i, name):
    p = _Dyed(9)
    return p.round([(0.14, 0), (0.14, 0.62), (0.27, 0.64), (0.27, 0.78), (0.10, 0.92), (0, 0.92)], (0, 0, 0), "#9a9ea1", None, 8, False).round([(0.30, 0), (0.30, 0.10), (0.14, 0.12)], (0, 0, 0), "#54585c", None, 8, False, True)


@_sown_as("roof tank")
def _small_tank(i, name):
    p = _Dyed(10)
    for x, y in ((-1.1, -1.1), (1.1, -1.1), (1.1, 1.1), (-1.1, 1.1)):
        p.box((x, y, 1.5), (0.16, 0.16, 3.0), "#43464a")
    for z in (0.9, 2.0):
        for s in (-1, 1):
            p.box((0, s * 1.1, z), (2.2, 0.08, 0.08), "#43464a").box((s * 1.1, 0, z), (0.08, 2.2, 0.08), "#43464a")
    p.box((0, 0, 3.05), (2.9, 2.9, 0.16), "#4d4a45").round([(1.38, 0), (1.32, 3.0), (0, 3.0)], (0, 0, 3.13), "#6f5a47", None, 16)
    for z in (3.5, 4.2, 4.9, 5.6):
        p.hoop((0, 0, z), 1.385 - (z - 3.1) * 0.02, 0.025, "#3b3d40", "z", 16, 4)
    return p.round([(1.5, 0), (0.1, 1.0), (0, 1.0)], (0, 0, 6.12), "#565a5e", None, 16, False)


@_sown_as("roof mast")
def _small_mast(i, name):
    p = _Dyed(11)
    p.rod((0, 0, 0), (0, 0, 7.5), 0.09, "#9a9da0", 6).box((0, 0, 0.3), (0.7, 0.7, 0.6), "#7b7f83")
    for z, l in ((4.2, 1.3), (5.4, 1.0), (6.5, 0.7)):
        p.box((0, 0, z), (l, 0.06, 0.06), "#a6a9ab")
        for s in (-1, 1):
            p.box((s * l / 2, 0, z), (0.16, 0.16, 0.8), "#d3d5d5")
    return p.round([(0.0, 0), (0.35, 0.06), (0.6, 0.22)], (0.1, -0.2, 2.6), "#cfd1d1", (70, 0, 0), 12, True, True)


@_sown_as("chimney")
def _small_chimney(i, name):
    p = _Dyed(12)
    p.box((0, 0, 1.0), (1.5, 0.62, 2.0), "#7a4c41").box((0, 0, 2.05), (1.66, 0.78, 0.14), "#8f8a83")
    for k in range(4):
        p.round([(0.13, 0), (0.10, 0.45), (0.07, 0.45), (0.07, 0.3)], (-0.51 + k * 0.34, 0, 2.12), "#a5674f" if k % 3 else "#8c8a86", None, 8, False)
    return p


@_sown_as("dormer")
def _small_dormer(i, name):
    p = _Dyed(13)
    p.box((0, 0.55, 0.75), (1.35, 1.5, 1.5), "#d0cfca").box((0, -0.21, 0.78), (0.95, 0.04, 1.15), "#36424c").box((0, -0.23, 0.78), (0.95, 0.05, 0.06), "#dad9d5").box((0, -0.23, 0.78), (0.05, 0.05, 1.15), "#dad9d5")
    return p.box((0, 0.5, 1.56), (1.6, 1.75, 0.10), "#565a60")


@_sown_as("street lamp")
def _small_lamp(i, name):
    p = _Dyed(14)
    return p.tube([(0, 0, 0), (0, 0, 7.2), (0, -0.5, 7.9), (0, -1.9, 8.1)], [0.10, 0.07, 0.06, 0.05], "#4e5256", 6).box((0, -2.1, 8.08), (0.30, 0.75, 0.12), "#6a6e72").round([(0.2, 0), (0.17, 0.7), (0, 0.7)], (0, 0, 0), "#45494d", None, 8, False)


@_sown_as("sunshade", "sunshade 2", "sunshade 3")
def _small_sunshade(i, name):
    p, tone = _Dyed(15), ("#d9d4c7", "#a33a34", "#46707c")[i]
    p.rod((0, 0, 0), (0, 0, 2.5), 0.035, "#cfcfcd", 6).round([(1.55, 0), (0.05, 0.62), (0, 0.62)], (0, 0, 2.1), tone, None, 8, False)
    p.round([(0.42, 0), (0.42, 0.04), (0, 0.04)], (0, 0, 0.72), "#8b6b4b", None, 10, False)
    for a in range(4):
        p.box((0.85 * math.cos(a * 1.57 + 0.6), 0.85 * math.sin(a * 1.57 + 0.6), 0.45), (0.42, 0.42, 0.05), "#5a5148")
    return p


# Trees ------------------------------------------------------------------------------------------------------------------------
@_sown_as("tree 0", "tree 1", "tree 2", "tree 3", "tree 4", "tree 5", "bush 0", "bush 1")
def _small_tree(i, name):
    """A broad tree: leaves on several round heaps with dark gaps between them. It is made for a view from above and from afar."""
    p, rng = _Parts(i + 40), np.random.default_rng(i + 40)
    _of_city("city leaves", "city wall")
    bush = name.startswith("bush")
    wide, high, many = (3.0, 2.0, 420) if bush else ((11.0, 12.0, 1500), (9.0, 11.0, 1200), (13.0, 13.5, 1900), (7.5, 9.0, 900), (10.0, 13.5, 1400), (6.0, 7.5, 700))[i]
    green = np.array(rgb(("#5c8234", "#527a33", "#628838", "#6e9039", "#4a7032", "#77963d", "#567c34", "#6a8d3a")[i])[:3])
    n = 6 if bush else rng.integers(9, 15)
    a, r = np.arange(n) * 2.4 + rng.normal(0, 0.3, n), wide * 0.31 * np.sqrt((np.arange(n) + 0.4) / n)
    c = np.stack([r * np.cos(a), r * np.sin(a), high * (0.66 if not bush else 0.5) + high * 0.17 * (1 - (r / (wide * 0.31)) ** 2) + rng.normal(0, high * 0.03, n)], 1)
    size = wide * rng.uniform(0.17, 0.26, n) * (0.85 if not bush else 1.0)
    k = rng.choice(n, many, p=size ** 2 / (size ** 2).sum())
    d = rng.normal(0, 1, (many, 3))
    d[:, 2] = np.abs(d[:, 2]) * np.where(rng.random(many) < 0.80, 1, -0.6)
    d /= np.linalg.norm(d, axis=1, keepdims=True)
    q = c[k] + d * size[k, None] * rng.uniform(0.86, 1.12, (many, 1)) * (1, 1, 0.86)
    keep = np.ones(many, bool)
    for j in range(n):
        keep &= (k == j) | (np.linalg.norm((q - c[j]) / (1, 1, 0.86), axis=1) > size[j] * 0.80)
    q, d, k = q[keep], d[keep], k[keep]
    m = len(q)
    way = d + rng.normal(0, 0.42, (m, 3))
    way /= np.linalg.norm(way, axis=1, keepdims=True)
    side = np.cross(way, rng.normal(0, 1, (m, 3)))
    side /= np.linalg.norm(side, axis=1, keepdims=True)
    other, l = np.cross(way, side), wide * rng.uniform(0.026, 0.052, (m, 1)) * (1.5 if bush else 1.0)
    v = np.stack([q - side * l, q - other * l * 0.62 + way * l * 0.25, q + side * l, q + other * l * 0.62 + way * l * 0.25], 1).reshape(-1, 3)
    lit = np.clip(0.62 + 0.55 * (q[:, 2] - high * 0.5) / (high * 0.5) + 0.18 * d[:, 2], 0.40, 1.25) * rng.uniform(0.82, 1.20, m)
    p.add(v, np.arange(m * 4).reshape(-1, 4), "city leaves", tint=np.repeat(green * lit[:, None], 4, 0) - 1)
    t, u = np.meshgrid(np.linspace(0, math.tau, 9)[:-1], np.linspace(0.12, math.pi - 0.12, 6))
    ball = np.stack([np.sin(u) * np.cos(t), np.sin(u) * np.sin(t), np.cos(u) * 0.86], -1).reshape(-1, 3)
    f = np.array([(r_ * 8 + s, (r_ + 1) * 8 + s, (r_ + 1) * 8 + (s + 1) % 8, r_ * 8 + (s + 1) % 8) for r_ in range(5) for s in range(8)])
    for j in range(n):  # the dark middle of every heap
        p.add(c[j] + ball * size[j] * 0.88, f, "city leaves", True, tint=np.tile(green * 0.40 - 1, (len(ball), 1)))
    if not bush:
        x = rng.normal(0, 0.2, 2)
        ring = np.arange(7) * math.tau / 7
        for z0, z1, r0, r1 in ((0, high * 0.6, wide * 0.030, wide * 0.018),):
            v = np.concatenate([np.stack([r0 * np.cos(ring), r0 * np.sin(ring), 0 * ring + z0], 1), np.stack([x[0] + r1 * np.cos(ring), x[1] + r1 * np.sin(ring), 0 * ring + z1], 1)])
            p.add(v, np.stack([np.arange(7), np.roll(np.arange(7), -1), np.roll(np.arange(7), -1) + 7, np.arange(7) + 7], 1), "city wall", True, tint=np.tile(_tone("#4d4439"), (14, 1)))
    return p


# Vehicles ---------------------------------------------------------------------------------------------------------------------
def _small_body(p, side, wide, color, tuck=0.0):
    """A body from its outline seen from the side, (along, up), as wide as `wide`; tuck: how much narrower it is at its ends and top."""
    q = np.array(side, float)
    lo, hi = q.min(0), q.max(0)
    n, k = len(q), 1 - tuck * np.maximum(np.abs((q[:, 0] - (lo[0] + hi[0]) / 2) / (hi[0] - lo[0]) * 2) ** 4, ((q[:, 1] - lo[1]) / (hi[1] - lo[1])) ** 3)
    v = np.concatenate([np.stack([s * wide / 2 * k, q[:, 0], q[:, 1]], 1) for s in (-1, 1)])
    i = np.arange(n)
    j = (i + 1) % n
    return p.add(v, [i.tolist(), (i[::-1] + n).tolist(), *np.stack([j, i, i + n, j + n], 1).tolist()], color)


@_sown_as("car", "car 2", "van", "truck", "bus")
def _small_car(i, name):
    """Vehicles for streets seen from above. They look towards -y; white parts take a lacquer by chance."""
    p, dark, tyre = _Dyed(20 + i, "city car"), "#1b2025", "#121315"
    if name in ("car", "car 2"):
        tall = name == "car 2"  # an estate car, higher and with a long roof
        l, w, h = (4.7, 1.88, 1.68) if tall else (4.55, 1.80, 1.42)
        y0, y1, belt, back = -l / 2, l / 2, h * 0.62, l * (0.47 if tall else 0.36)
        _small_body(p, [(y0, 0.30), (y0 + 0.02, 0.62), (y0 + 0.25, belt - 0.16), (y0 + 1.25, belt - 0.02), (y1 - (0.10 if tall else 0.55), belt), (y1, belt - 0.08), (y1, 0.34), (y1 - 0.2, 0.22), (y0 + 0.2, 0.22)], w, "#ffffff", 0.10)
        f0, f1, r0, r1 = y0 + 1.15, y0 + 1.85, back - 0.55, back
        v = np.array([(s * w * a, y, z) for s in (-1, 1) for y, z, a in ((f0, belt - 0.02, 0.455), (f1, h, 0.36), (r0 if not tall else r0 + 0.35, h, 0.36), (r1, belt, 0.455))])
        p.add(v, [(0, 1, 2, 3), (7, 6, 5, 4), (0, 4, 5, 1), (2, 6, 7, 3)], dark)
        p.add(np.array([(s * w * 0.375, y, h + 0.012 - (0.02 if e else 0)) for y, e in ((f1 - 0.06, 1), (f1 + 0.3, 0), ((r0 if not tall else r0 + 0.35) - 0.3, 0), ((r0 if not tall else r0 + 0.35) + 0.05, 1)) for s in (-1, 1)]), [(0, 1, 3, 2), (2, 3, 5, 4), (4, 5, 7, 6)], "#ffffff")
        for s in (-1, 1):
            p.box((s * w * 0.41, (f0 + f1) / 2 + 1.0, (belt + h) / 2), (0.05, 0.09, h - belt), "#ffffff", (0, -s * 14, 0)).box((s * (w / 2 + 0.07), f0 + 0.35, belt + 0.05), (0.18, 0.12, 0.13), "#ffffff")
            p.box((s * w * 0.36, y0 + 0.10, belt - 0.24), (0.34, 0.12, 0.13), "#dfe3e4").box((s * w * 0.38, y1 - 0.02, belt - 0.16), (0.30, 0.06, 0.15), "#8e1a18")
        wheels, r = (y0 + 0.85, y1 - 0.85), 0.33
    else:
        l, w, h, cab = {"van": (5.6, 2.0, 2.25, 1.55), "truck": (8.4, 2.45, 3.3, 1.9), "bus": (12.0, 2.55, 3.15, 0.0)}[name]
        y0, y1 = -l / 2, l / 2
        if name == "bus":
            p.box((0, 0, 1.72), (w, l, 2.65), "#d9dbd9").box((0, 0, 3.08), (w * 0.94, l * 0.98, 0.14), "#e8e9e7").box((0, 0, 0.55), (w + 0.02, l + 0.02, 0.42), "#2f5f86")
            p.box((0, 0, 2.05), (w + 0.03, l * 0.95, 0.95), dark).box((0, y0 - 0.01, 1.9), (w * 0.9, 0.05, 1.35), dark)
            for y in (-3.2, 0.4, 3.6):
                p.box((0, y, 3.22), (1.5, 1.6, 0.22), "#b9bcbd")
        else:
            box = "#ffffff" if name == "van" else "#e4e5e3"
            p.box((0, (y0 + cab + y1) / 2, (h + 0.45) / 2), (w, l - cab, h - 0.45), box)
            _small_body(p, [(y0, 0.40), (y0, 0.95), (y0 + 0.55, 1.18), (y0 + 1.15, h * 0.86), (y0 + cab + 0.05, h * 0.86), (y0 + cab + 0.05, 0.40)], w * 0.95, "#ffffff", 0.04)
            v = np.array([(s * w * a, y, z) for s in (-1, 1) for y, z, a in ((y0 + 0.56, 1.2, 0.44), (y0 + 1.08, h * 0.82, 0.41))])
            p.add(v + (0, -0.03, 0.02), [(0, 2, 3, 1)], dark)
            for s in (-1, 1):
                p.box((s * w * 0.476, y0 + 1.12, 1.45), (0.03, 0.62, 0.50), dark)
            if name == "truck":
                p.box((0, (y0 + cab + y1) / 2, h + 0.02), (w * 0.92, l - cab - 0.2, 0.06), "#cfd1d0").box((0, 0, 0.55), (w * 0.8, l * 0.9, 0.3), "#232629")
        wheels, r = ((y0 + 1.1, y1 - 1.2) if name != "bus" else (y0 + 2.6, y1 - 3.2)), 0.36 if name == "van" else 0.48
    for y in wheels:
        for s in (-1, 1):
            p.round([(r, -0.11), (r, 0.11), (r * 0.6, 0.12), (0, 0.12)], (s * (w / 2 - 0.10), y, r), tyre, (0, s * 90, 0), 10, False)
    p.box((0, 0, 0.26), (w * 0.86, l * 0.92, 0.12), tyre)
    return p
