# Layers of real polygons, written as code. shape() makes a form out of even four-sided faces, layer() puts one more size
# of detail on it, and the renderer cuts the form into pieces about one pixel wide and moves each of them. So a wall has
# bricks that stand out, the bricks have chips, the chips have grain, and nothing is a picture stuck on a flat side.
# Runs after helpers.py, in the same space.
import functools
import json


class _Value:
    """What comes out of a shader node, written as plain arithmetic: (a + b) * 0.5."""

    def __init__(self, nodes, out):
        self.nodes, self.out = nodes, out

    def __add__(self, o):
        return self.nodes.math("ADD", self, o)

    def __sub__(self, o):
        return self.nodes.math("SUBTRACT", self, o)

    def __rsub__(self, o):
        return self.nodes.math("SUBTRACT", o, self)

    def __mul__(self, o):
        return self.nodes.math("MULTIPLY", self, o)

    def __truediv__(self, o):
        return self.nodes.math("DIVIDE", self, o)

    def __rtruediv__(self, o):
        return self.nodes.math("DIVIDE", o, self)

    def __pow__(self, o):
        return self.nodes.math("POWER", self, o)

    def __neg__(self):
        return self.nodes.math("MULTIPLY", self, -1)

    __radd__, __rmul__ = __add__, __mul__


class _Nodes:
    """Writes the nodes of one material. Every input and output is found by its lasting name, not by its place."""

    def __init__(self, tree):
        self.tree = tree

    def node(self, kind, inputs=(), **settings):
        n = self.tree.nodes.new("ShaderNode" + kind)
        for k, v in settings.items():
            setattr(n, k, v)
        for name, value in dict(inputs).items():
            self.put(next(i for i in n.inputs if i.identifier == name), value)
        return n

    def put(self, socket, value):
        if isinstance(value, _Value):
            self.tree.links.new(value.out, socket)
        elif value is not None:
            socket.default_value = value

    def out(self, node, name):
        return _Value(self, next(o for o in node.outputs if o.identifier == name))

    def math(self, op, a, b=None, c=None, clamp=False):
        if not clamp and op in ("ADD", "SUBTRACT") and isinstance(b, (int, float)) and b == 0:
            return a
        if not clamp and op == "MULTIPLY" and isinstance(b, (int, float)) and b == 1:
            return a
        n = self.node("Math", operation=op, use_clamp=clamp)
        for socket, value in zip(n.inputs, (a, b, c)):
            self.put(socket, value)
        return _Value(self, n.outputs[0])

    def vector(self, op, a, b=None, scale=None):
        n = self.node("VectorMath", operation=op)
        self.put(n.inputs[0], a[:3] if isinstance(a, tuple) else a)
        if b is not None:
            self.put(n.inputs[1], b)
        if scale is not None:
            self.put(n.inputs["Scale"], scale)
        return self.out(n, "Value" if op in ("DOT_PRODUCT", "LENGTH", "DISTANCE") else "Vector")

    def xyz(self, v):
        n = self.node("SeparateXYZ")
        self.put(n.inputs[0], v)
        return [_Value(self, o) for o in n.outputs]

    def join(self, x=0.0, y=0.0, z=0.0):
        n = self.node("CombineXYZ")
        for socket, value in zip(n.inputs, (x, y, z)):
            self.put(socket, value)
        return _Value(self, n.outputs[0])

    def stored(self, name):
        """A number or a place kept on the polygons themselves, so it stays put when they move."""
        return self.out(self.node("Attribute", attribute_type="GEOMETRY", attribute_name=name), "Vector")

    def step(self, x, a, b, low=0.0, high=1.0):
        """0 before a, 1 after b, a soft bend between them. a may be the larger one."""
        n = self.node("MapRange", {"Value": x, "From Min": a, "From Max": b, "To Min": low, "To Max": high}, interpolation_type="SMOOTHSTEP")
        return self.out(n, "Result")

    def line(self, x, a, b, low=0.0, high=1.0):
        n = self.node("MapRange", {"Value": x, "From Min": a, "From Max": b, "To Min": low, "To Max": high})
        return self.out(n, "Result")

    def blend(self, a, b, amount):
        """Two colours into one."""
        n = self.node("Mix", {"Factor_Float": amount, "A_Color": a, "B_Color": b}, data_type="RGBA")
        return self.out(n, "Result_Color")

    def between(self, a, b, amount):
        """Two numbers into one."""
        return self.out(self.node("Mix", {"Factor_Float": amount, "A_Float": a, "B_Float": b}, data_type="FLOAT"), "Result_Float")

    def shade(self, color, by):
        """A colour made darker or lighter."""
        return self.vector("SCALE", color, scale=by)

    def noise(self, at, scale=1.0, detail=2.0, rough=0.5, bend=0.0, out="Fac"):
        return self.out(self.node("TexNoise", {"Vector": at, "Scale": scale, "Detail": detail, "Roughness": rough, "Distortion": bend}), out)

    def cells(self, at, scale=1.0, feature="F1", loose=1.0, out="Distance", flat=False):
        n = self.node("TexVoronoi", {"Vector": at, "Scale": scale, "Randomness": loose}, feature=feature, voronoi_dimensions="2D" if flat else "3D")
        return self.out(n, out) if isinstance(out, str) else [self.out(n, o) for o in out]

    def chance(self, at, out="Value"):
        """One random number for every place, always the same one."""
        return self.out(self.node("TexWhiteNoise", {"Vector": at}, noise_dimensions="3D"), out)

    def warp(self, at, by, scale=1.0, detail=2.0):
        return self.vector("ADD", at, self.vector("SCALE", self.vector("SUBTRACT", self.noise(at, scale, detail, out="Color"), (0.5, 0.5, 0.5)), scale=by))


class _At:
    """Where a layer is: everything measured in the size of its pattern, so 1 is one brick, one stone, one crack."""

    def __init__(self, stack, size, seed, turn):
        g = self.g = stack.g
        self.size, self.seed, self.stack, self.turn = size, seed, stack, turn
        rest = g.stored("rest")
        off = (seed * 7.31 + 0.137, seed * 3.77 + 0.291, seed * 5.13 + 0.413)
        self.p = g.vector("ADD", g.vector("SCALE", rest, scale=1 / size), off)
        self.around = max(1, round(stack.around / size)) if stack.around else 0
        u, v, self.side = g.xyz(g.stored("wrap"))
        across = self.around / stack.around if self.around else 1 / size  # so the pattern meets itself at the back
        self.u, self.v = u * across, v * (1 / size)
        if turn:
            c, s = math.cos(math.radians(turn)), math.sin(math.radians(turn))
            self.u, self.v = self.u * c + self.v * s, self.v * c - self.u * s
            self.around = 0

    def laid(self, high, gap, shift):
        """Along a row, across the rows, how freely a row may slide, and how many blocks go around. See _lay."""
        if self.turn % 90:  # set askew: the rows are cut wherever the thing ends
            return self.u, self.v, 1.0, self.around
        name, around = _lay(self.stack.obj.data, self.size, high, gap, shift, self.turn)
        return (*self.g.xyz(self.g.stored(name)), around)

    @property
    def up(self):
        """1 where it looks at the sky, 0 on a wall, -1 underneath."""
        return self.g.vector("DOT_PRODUCT", self.g.stored("out"), self.stack.up)

    @property
    def edge(self):
        return self.g.out(self.g.node("Attribute", attribute_type="GEOMETRY", attribute_name="edge"), "Fac")

    def along(self, stretch=8.0, axis=None):
        """The same places pulled long in the direction the object is longest: wood, brushed metal, bark."""
        parts = [1.0, 1.0, 1.0]
        parts[self.stack.long if axis is None else axis] = 1 / stretch
        return self.g.vector("MULTIPLY", self.p, tuple(parts))


def _lay(me, size, high, gap, shift, turn):
    """Sets blocks out the way a bricklayer does: whole rows from the bottom to the top of a side, bricks that go around the
    corners instead of joints on them, whole tiles, and boards without a joint where the side is hardly longer than a board.
    Keeps it on the polygons, and gives back its name there and how many blocks go around."""
    import numpy as np

    asked = json.loads(me.get("laid", "[]"))
    want = [size, high, gap, shift, turn]
    name = "laid%d" % (asked.index(want) if want in asked else len(asked))
    n, m = len(me.loops), len(me.polygons)
    wrap, first, many = np.empty(n * 3, np.float32), np.empty(m, np.int32), np.empty(m, np.int32)
    me.attributes["wrap"].data.foreach_get("vector", wrap)
    me.polygons.foreach_get("loop_start", first)
    me.polygons.foreach_get("loop_total", many)
    wrap = wrap.reshape(n, 3).astype(float)
    part = np.rint(wrap[first, 2]).astype(int) + 3  # the parts: 0 to 3 the walls, 4 and 5 the under and the upper side
    around, walls = float(me.get("around", 0.0)), list(me.get("walls", []))
    if walls:  # each wall for itself
        middle = np.add.reduceat(wrap[:, 0], first) / many
        part = np.where(part == 3, np.clip(np.searchsorted(np.cumsum(walls[:3]), middle, "right"), 0, 3), part)
    part = np.repeat(part, many)
    quarter = int(round(turn / 90)) % 4
    along, across = ((0, 1), (1, 1)) if quarter == 0 else ((1, 1), (0, -1)) if quarter == 1 else ((0, -1), (1, -1)) if quarter == 2 else ((1, -1), (0, 1))
    out, total = np.zeros((n, 3), np.float32), 0
    for k, (axis, way) in enumerate((along, across)):
        base = 0.0
        for p in sorted(set(part.tolist()), key=lambda p: (p > 3, p * way)):
            here = part == p
            x = wrap[here, axis]
            if p < 4 and axis == 0 and around:
                low, long = (sum(walls[:p]), walls[p]) if walls else (0.0, around)
            else:  # rows run on from wall to wall, so all walls are measured together
                some = wrap[(part < 4) if p < 4 else here, axis]
                low, long = some.min(), max(some.max() - some.min(), 1e-9)
            t = (x - low) / long
            t = 1 - t if way < 0 else t
            cells, whole, loose, edge = long / size, p < 4 and axis == 0 and around and not walls, 1.0, gap
            if k:  # whole rows
                count = max(1, round(cells / high + 2 * gap / high)) * high
            elif shift == 0.5:  # half a block may end a row: then it goes on around the corner
                count, edge = (max(1, round(cells)), 0.0) if whole else (round(cells * 2) / 2, 0.0)
                t = t + 0.25 / count if count else t
            elif shift == 0:
                count = max(1, round(cells))
            elif cells < 1.35 and not whole:
                count, loose = 1, 0.0
            else:
                count, edge = max(1, round(cells)), 0.0
            edge = 0.0 if whole else edge
            out[here, k] = base + edge + t * (count - 2 * edge) + (0.25 if not count else 0)
            if not k:
                out[here, 2] = loose
            if p < 4 and axis == 0:
                base += count
                total = total + count if not k else 0
    old = me.attributes.get(name)
    if old is not None:
        me.attributes.remove(old)
    me.attributes.new(name, "FLOAT_VECTOR", "CORNER").data.foreach_set("vector", out.ravel())
    if want not in asked:
        me["laid"] = json.dumps([*asked, want])
    return name, int(round(total)) if around and quarter % 2 == 0 else 0


def _blocks(g, at, high, joint, shift=0.5, soft=0.05, wobble=0.0, split=0):
    """Rows of blocks: how much of a block is here (0 in the joint), one number for each block, and how far its edge is."""
    u, v, loose, around = at.laid(high, joint * 0.5 + soft + wobble * 0.5, shift)
    if wobble:
        x, y, _ = g.xyz(g.noise(at.p, 3.0, 2, out="Color"))
        u, v = u + (x - 0.5) * wobble, v + (y - 0.5) * wobble
    rows = v / high
    row = g.math("FLOOR", rows)
    if shift == "any":
        u = u + (g.chance(g.join(row, at.side, 3.3)) * 0.7 + 0.15) * loose
    elif shift:
        u = u + g.math("FLOORED_MODULO", row, 2) * shift
    col = g.math("FLOOR", u)
    fu, fv = u - col, rows - row
    name = g.math("FLOORED_MODULO", col, around) if around else col
    tone = g.chance(g.join(name, row, at.side + at.seed))
    wide, tall = 1.0, high
    for k in range(split):  # some blocks are cut in two again, one way or the other
        a, b = (g.math("GREATER_THAN", tone, 0.62) + 1, g.math("LESS_THAN", tone, 0.38) + 1)
        fu, fv = fu * a, fv * b
        cu, cv = g.math("FLOOR", fu), g.math("FLOOR", fv)
        fu, fv = fu - cu, fv - cv
        wide, tall = wide / a, tall / b
        tone = g.chance(g.join(cu + tone * 91.7, cv + tone * 37.3, k + 1.5))
    du = (0.5 - g.math("ABSOLUTE", fu - 0.5)) * wide
    dv = (0.5 - g.math("ABSOLUTE", fv - 0.5)) * tall
    edge = g.math("SMOOTH_MIN", du, dv, joint)
    return g.step(edge, joint * 0.5, joint * 0.5 + soft), tone, edge, (fu, fv)


# Every pattern gives back: height (0 low, 1 high), where its colour goes (0 to 1), and one random number for each piece.
def _lumps(g, at):
    h = g.noise(at.p, 1.0, 2, 0.45)
    return g.line(h, 0.25, 0.75), g.step(h, 0.45, 0.62), None


def _crags(g, at):
    p = g.warp(at.p, 0.5, 1.3)
    d, color, place = g.cells(p, 1.0, out=("Distance", "Color", "Position"))
    tilt = g.vector("DOT_PRODUCT", g.vector("SUBTRACT", color, (0.5, 0.5, 0.5)), g.vector("SUBTRACT", p, place))
    folds = 1 - g.math("ABSOLUTE", g.noise(at.p, 1.7, 6, 0.55) * 2 - 1)
    h = tilt * 0.7 + folds * 0.55 + g.xyz(color)[0] * 0.2
    return h, g.step(h, 0.6, 0.35), None


def _hairlines(g, at):
    e = g.cells(g.warp(at.p, 0.35, 1.3, 5), 1.0, "DISTANCE_TO_EDGE")
    deep = g.step(e, 0.0015, 0.007, 1, 0) * g.step(g.noise(at.p, 0.8, 2), 0.48, 0.62)
    return 1 - deep, deep, None


def _cracks(g, at):
    p = g.warp(at.p, 0.55, 1.6, 4)
    deep = 0
    for scale, wide, start in ((1.0, 0.035, 0.40), (2.6, 0.05, 0.50)):
        e = g.cells(p, scale, "DISTANCE_TO_EDGE")
        here = g.step(g.noise(at.p, 0.7 * scale, 2), start, start + 0.14)
        deep = g.step(e, wide * 0.15, wide, 1, 0) * here * (1 if scale == 1 else 0.6) + deep
    deep = g.math("MINIMUM", deep, 1)
    return 1 - deep, deep, None


def _grain(g, at):
    h = g.noise(at.p, 1.0, 4, 0.7)
    return g.line(h, 0.2, 0.8), g.step(h, 0.55, 0.7), None


def _pebbles(g, at):
    d, color = g.cells(at.p, 1.0, out=("Distance", "Color"))
    r, t, keep = g.xyz(color)
    wide = r * 0.28 + 0.18
    dome = g.math("SQRT", g.math("MAXIMUM", 1 - (d / wide) ** 2, 0)) * g.step(keep, 0.15, 0.3)
    return dome * (wide * 2.2), g.step(dome, 0.0, 0.25), t


def _cobbles(g, at):
    p = g.warp(at.p, 0.12, 2.0)
    e = g.cells(p, 1.0, "DISTANCE_TO_EDGE", 0.85)
    color = g.cells(p, 1.0, "F1", 0.85, out="Color")
    dome = g.step(e, 0.015, 0.26)
    t = g.xyz(color)[0]
    return dome * (t * 0.3 + 0.7), g.step(e, 0.02, 0.08), t


def _pits(g, at):
    d, color = g.cells(at.p, 1.0, out=("Distance", "Color"))
    r, _, keep = g.xyz(color)
    hole = g.step(d, r * 0.3 + 0.1, r * 0.2, 0, 1) * g.step(keep, 0.35, 0.4)
    return 1 - hole, hole, None


def _bricks(g, at):
    body, tone, edge, _ = _blocks(g, at, 0.34, 0.055, wobble=0.03, soft=0.035)
    return body * (tone * 0.22 + 0.78), body, tone


def _tiles(g, at):
    body, tone, _, _ = _blocks(g, at, 1.0, 0.035, shift=0, soft=0.02)
    return body * (tone * 0.08 + 0.92), body, tone


def _slabs(g, at):
    body, tone, _, _ = _blocks(g, at, 0.62, 0.02, shift="any", soft=0.02, wobble=0.01)
    return body * (tone * 0.25 + 0.75), body, tone


def _stones(g, at):
    body, tone, edge, _ = _blocks(g, at, 0.55, 0.05, shift="any", soft=0.09, wobble=0.11, split=1)
    return body * (tone * 0.35 + 0.65), body, tone


def _pantiles(g, at):
    body, tone, _, (fu, fv) = _blocks(g, at, 1.15, 0.03, shift=0, soft=0.03, wobble=0.02)
    round_ = g.math("SINE", fu * math.pi)
    return (round_ * 0.62 + 0.38) * (1 - fv * 0.55) * body * (tone * 0.12 + 0.88), body, tone


def _planks(g, at):
    body, tone, _, _ = _blocks(g, at, 0.075, 0.003, shift="any", soft=0.006)
    return body * (tone * 0.3 + 0.7), body, tone


def _panels(g, at):
    body, tone, _, _ = _blocks(g, at, 0.75, 0.016, shift="any", soft=0.006, split=3)
    return body * (g.math("SNAP", tone, 0.34) * 0.45 + 0.55), body, tone


def _shingles(g, at):
    body, tone, _, (fu, fv) = _blocks(g, at, 0.62, 0.03, shift=0.5, soft=0.02, wobble=0.02)
    return (1 - fv * 0.8) * body * (tone * 0.2 + 0.8), body, tone


def _scales(g, at):
    best, tone = None, None
    for k in (0, 1):  # two sets of rounded plates, the upper one lying over the lower one
        rows = at.v + k * 0.5
        row = g.math("FLOOR", rows)
        u = at.u + k * 0.5
        col = g.math("FLOOR", u)
        x, y = u - col - 0.5, rows - row
        r = g.math("SQRT", x * x + (y - 0.52) ** 2)
        body = g.step(r, 0.52, 0.47)
        h = body * (1 - y * 0.75)
        t = g.chance(g.join(g.math("FLOORED_MODULO", col, at.around) if at.around else col, row, k + 0.5 + at.seed))
        if best is None:
            best, tone = h, t
        else:
            on = g.math("GREATER_THAN", h, best)
            best, tone = g.math("SMOOTH_MAX", best, h, 0.03), g.between(tone, t, on)
    return best, g.step(best, 0.05, 0.2), tone


def _rivets(g, at):
    x = at.u - g.math("FLOOR", at.u) - 0.5
    y = at.v - g.math("FLOOR", at.v) - 0.5
    r = g.math("SQRT", x * x + y * y)
    h = g.math("SQRT", g.math("MAXIMUM", 1 - (r / 0.17) ** 2, 0))
    return h, g.step(r, 0.18, 0.16), None


def _ridges(g, at):
    h = g.math("SINE", at.v * (2 * math.pi)) * 0.5 + 0.5
    return h, g.step(h, 0.4, 0.6), None


def _threads(g, at):
    lean = at.u / at.around if at.around else 0
    h = g.math("PINGPONG", at.v + lean, 0.5) * 2
    return g.step(h, 0.08, 0.92), g.step(h, 0.4, 0.6), None


def _wood(g, at):
    q = at.along(9.0)
    q = g.warp(q, 0.35, 0.9)
    parts = g.xyz(q)
    del parts[at.stack.long]
    rings = g.math("SQRT", parts[0] * parts[0] + parts[1] * parts[1]) * 3.2 + g.noise(q, 1.0, 2) * 1.6
    ring = rings - g.math("FLOOR", rings)
    late = g.step(ring, 0.25, 0.95) * g.step(ring, 1.0, 0.95)
    fibre = g.noise(at.along(30.0), 22.0, 3, 0.6)
    return 1 - late * 0.45 - g.step(fibre, 0.52, 0.72) * 0.5, g.math("MINIMUM", late * 0.8 + g.step(fibre, 0.5, 0.75) * 0.45, 1), None


def _bark(g, at):
    p = g.warp(at.along(3.2, 2), 0.5, 1.4, 4)
    e = g.cells(p, 1.0, "DISTANCE_TO_EDGE")
    folds = 1 - g.math("ABSOLUTE", g.noise(at.along(4.0, 2), 2.4, 5, 0.6) * 2 - 1)
    h = g.step(e, 0.0, 0.32) * 0.75 + folds * 0.35
    return h, g.step(h, 0.55, 0.2), None


def _weave(g, at):
    u, v = at.u, at.v
    cu, cv = g.math("FLOOR", u), g.math("FLOOR", v)
    odd = g.math("FLOORED_MODULO", cu + cv, 2)
    x, y = (u - cu) * 2 - 1, (v - cv) * 2 - 1
    up = (1 - x * x * 0.9) * (1 - y * y * 0.55)
    over = (1 - y * y * 0.9) * (1 - x * x * 0.55)
    h = g.between(up, over, odd)
    return h, odd, g.chance(g.join(g.between(cu, cv, odd), odd, 1.5))


def _wrinkles(g, at):
    n = g.noise(at.p, 1.0, 3, 0.5, 0.6)
    h = g.math("ABSOLUTE", n * 2 - 1)
    return g.step(h, 0.0, 0.35), g.step(h, 0.12, 0.0), None


def _hide(g, at):
    p = g.warp(at.p, 0.35, 1.2)
    e = g.cells(p, 1.0, "DISTANCE_TO_EDGE")
    h = g.step(e, 0.0, 0.22)
    return h, g.step(e, 0.10, 0.0), None


def _scratches(g, at):
    mark = 0
    for k, (a, b) in enumerate(((0.3, 0.9), (-0.8, 0.5), (1.2, -0.4))):
        n = g.node("VectorRotate", {"Vector": at.p, "Angle": 0}, rotation_type="EULER_XYZ")
        n.inputs["Rotation"].default_value = (a, b, a * b + k)
        thin = g.vector("MULTIPLY", g.out(n, "Vector"), (0.35, 14.0, 14.0))
        mark = g.step(g.noise(thin, 1.0, 1), 0.68, 0.74) * g.step(g.noise(at.p, 0.8 + k * 0.3, 1), 0.45, 0.6) + mark
    mark = g.math("MINIMUM", mark, 1)
    return 1 - mark, mark, None


def _dents(g, at):
    d, color = g.cells(at.p, 0.8, out=("Distance", "Color"))
    r, _, keep = g.xyz(color)
    b = g.math("MAXIMUM", 1 - (d / (r * 0.35 + 0.2)) ** 2, 0)
    return 1 - b * b * g.step(keep, 0.4, 0.5), b * 0, None


def _ripples(g, at):
    x, y, _ = g.xyz(g.warp(at.p, 0.55, 0.45, 2))
    wave = x - g.math("FLOOR", x)
    h = g.step(wave, 0.0, 0.7) * g.step(wave, 1.0, 0.7)
    return h, g.step(h, 0.4, 0.7), None


def _waves(g, at):
    n = g.noise(at.p, 1.0, 3, 0.5, 0.8)
    return 1 - g.math("ABSOLUTE", n * 2 - 1), g.step(n, 0.5, 0.65), None


def _stripes(g, at):
    x = at.v - g.math("FLOOR", at.v)
    m = g.step(x, 0.485, 0.5) * g.step(x, 1.0, 0.985)
    return m, m, None


def _bands(g, at):
    x = at.u - g.math("FLOOR", at.u)
    m = g.step(x, 0.485, 0.5) * g.step(x, 1.0, 0.985)
    return m, m, None


def _checks(g, at):
    m = g.math("FLOORED_MODULO", g.math("FLOOR", at.u) + g.math("FLOOR", at.v), 2)
    return m, m, None


def _dots(g, at):
    x = at.u - g.math("FLOOR", at.u) - 0.5
    y = at.v - g.math("FLOOR", at.v) - 0.5
    m = g.step(g.math("SQRT", x * x + y * y), 0.30, 0.285)
    return m, m, None


def _spots(g, at):
    d, color = g.cells(g.warp(at.p, 0.3, 1.5), 1.0, out=("Distance", "Color"))
    r, t, keep = g.xyz(color)
    m = g.step(d, r * 0.25 + 0.2, r * 0.25 + 0.13) * g.step(keep, 0.3, 0.35)
    return m, m, t


def _patches(g, at, amount):
    m = _cover(g, at, amount, 6, 0.6, 0.4, 0.04)
    return m, m, None


def _streaks(g, at):
    n = g.noise(at.along(12.0, 2), 1.6, 4, 0.6)
    m = g.step(n, 0.5, 0.72)
    return m, m, None


def _brushed(g, at):
    n = g.noise(at.along(60.0), 12.0, 2, 0.6)
    return n, g.step(n, 0.5, 0.6), None


# Layers that lie on what is already there. `amount` is how much of it they cover.
def _cover(g, at, amount, detail=5, rough=0.6, bend=0.3, soft=0.06, bias=None, slope=None):
    """Where it is. With `slope`, also how high: it rises in a slope, for on a cliff the polygons would be pulled long."""
    n = g.noise(at.p, 1.0, detail, rough, bend)
    if bias is not None:
        n = n + bias
    middle = 0.72 - 0.44 * amount
    here = g.step(n, middle - soft, middle + soft)
    return here if slope is None else (here, g.step(n, middle - soft, middle + slope))


def _rust(g, at, amount):
    m, h = _cover(g, at, amount, 8, 0.68, 0.2, 0.05, bias=at.edge * 0.08 + at.stack.low() * 0.10, slope=0.12)
    crust = g.noise(at.p, 9.0, 4, 0.7)
    return h * (crust * 0.7 + 0.3), m, crust


def _moss(g, at, amount):
    m, h = _cover(g, at, amount, 5, 0.65, 0.4, 0.05, bias=at.up * 0.08 + at.stack.low() * 0.14 - 0.10, slope=0.28)
    tuft = g.cells(at.p, 14.0)
    fuzz = g.noise(at.p, 30.0, 3, 0.7)
    return h * (g.step(tuft, 0.75, 0.1) * 0.55 + fuzz * 0.45), m, g.noise(at.p, 3.0, 3)


def _snow(g, at, amount):
    n = g.noise(at.p, 1.0, 3, 0.5)
    lies = at.up + (n - 0.5) * 0.7 + (amount - 0.5) * 0.9
    return g.step(lies, 0.30, 0.95) * (n * 0.35 + 0.65), g.step(lies, 0.30, 0.55), None


def _dust(g, at, amount):
    m = g.step(at.up * 0.5 + at.stack.low() * 0.25 + g.noise(at.p, 1.0, 6, 0.65) * 0.6 + (amount - 0.5) * 0.5, 0.45, 1.05)
    return m, m, None


def _chips(g, at, amount):
    m = _cover(g, at, amount * 0.55, 6, 0.6, 0.3, 0.012, bias=at.edge * 0.20)
    return 1 - m, m, None


def _wear(g, at, amount):
    n = g.noise(at.p, 1.0, 6, 0.65)
    m = g.step(at.edge * 0.7 + (n - 0.5) * 1.1 + (amount - 0.5) * 0.6, 0.35, 0.75)
    return 1 - m * 0.5, m, None


# name: (how it is made, how deep it goes as a part of its size, how much each piece differs in tone, how much darker the
# low parts are, does it lie on top)
_PATTERNS = {
    "lumps": (_lumps, 0.22, 0, 0.10, False),
    "crags": (_crags, 0.30, 0, 0.35, False),
    "cracks": (_cracks, 0.06, 0, 0.55, False),
    "hairlines": (_hairlines, 0.004, 0, 0.35, False),
    "grain": (_grain, 0.25, 0, 0.18, False),
    "pebbles": (_pebbles, 0.32, 0.5, 0.30, False),
    "cobbles": (_cobbles, 0.22, 0.45, 0.60, False),
    "pits": (_pits, 0.20, 0, 0.45, False),
    "bricks": (_bricks, 0.05, 0.40, 0.25, False),
    "tiles": (_tiles, 0.02, 0.10, 0.20, False),
    "slabs": (_slabs, 0.03, 0.28, 0.35, False),
    "stones": (_stones, 0.09, 0.42, 0.45, False),
    "pantiles": (_pantiles, 0.22, 0.38, 0.40, False),
    "planks": (_planks, 0.007, 0.45, 0.60, False),
    "panels": (_panels, 0.016, 0.10, 0.30, False),
    "shingles": (_shingles, 0.10, 0.40, 0.45, False),
    "scales": (_scales, 0.14, 0.25, 0.45, False),
    "rivets": (_rivets, 0.07, 0, 0, False),
    "ridges": (_ridges, 0.25, 0, 0.25, False),
    "threads": (_threads, 0.55, 0, 0.35, False),
    "wood": (_wood, 0.02, 0, 0, False),
    "bark": (_bark, 0.35, 0, 0.60, False),
    "weave": (_weave, 0.30, 0.15, 0.45, False),
    "wrinkles": (_wrinkles, 0.12, 0, 0.30, False),
    "hide": (_hide, 0.18, 0, 0.35, False),
    "scratches": (_scratches, 0.004, 0, 0, False),
    "dents": (_dents, 0.10, 0, 0, False),
    "ripples": (_ripples, 0.12, 0, 0.12, False),
    "waves": (_waves, 0.14, 0, 0, False),
    "stripes": (_stripes, 0, 0, 0, False),
    "bands": (_bands, 0, 0, 0, False),
    "checks": (_checks, 0, 0, 0, False),
    "dots": (_dots, 0, 0, 0, False),
    "spots": (_spots, 0, 0.2, 0, False),
    "patches": (_patches, 0, 0, 0, True),
    "streaks": (_streaks, 0, 0, 0, False),
    "brushed": (_brushed, 0.0006, 0, 0.10, False),
    "rust": (_rust, 0.03, 0.6, 0, True),
    "moss": (_moss, 0.08, 0.5, 0.35, True),
    "snow": (_snow, 0.18, 0, 0, True),
    "dust": (_dust, 0, 0, 0, True),
    "chips": (_chips, 0.012, 0, 0, True),
    "wear": (_wear, 0.006, 0, 0, True),
}
_OWN = {  # what a layer looks like when nothing else is said: colour, roughness, metallic
    "rust": ("#8a4a22", 0.92, 0.0),
    "moss": ("#5a6b26", 0.97, 0.0),
    "snow": ("#eef3f8", 0.60, 0.0),
    "dust": ("#a89a86", 0.97, 0.0),
    "chips": ("#8f9296", 0.38, 1.0),
    "wear": (None, 0.65, None),
    "cracks": (None, None, None),
    "hairlines": (None, None, None),
}
_stacks = {}


def _each(obj):
    """What was given, as objects with polygons: one object, its name, a list of them, or a group with all that is in it."""
    if isinstance(obj, str):
        if obj not in bpy.data.objects:
            raise ValueError("There is no object called %r. There are: %s" % (obj, ", ".join(o.name for o in list(scene.objects)[:20])))
        obj = bpy.data.objects[obj]
    if isinstance(obj, (list, tuple, set)):
        found = [o for x in obj for o in _each(x)]
    elif obj.type == "MESH" and obj.data.polygons:
        found = [obj]
    else:
        found = [o for o in obj.children_recursive if o.type == "MESH" and o.data.polygons and not o.data.get("leaves")]
        if not found:
            raise ValueError("%s has no polygons to work on (it is a %s). Make it with shape() first, such as shape('floor', (0, 0, 0), 20)" % (obj.name, obj.type.lower()))
    return list(dict.fromkeys(found))


def _form(o):
    """The same for two things of the same form that are turned the same way."""
    import numpy as np

    spots = np.empty(3 * len(o.data.vertices), np.float32)
    o.data.vertices.foreach_get("co", spots)
    return len(o.data.polygons), hash((np.round(spots, 4) + 0.0).tobytes()), tuple(round(v, 3) for row in o.matrix_basis.to_3x3() for v in row)


def _for_all(make):
    """Lets something that works on one object take a list or a group too. Copies of one thing share their polygons: it is done once.
    Pieces of the same form, like five boards, each get a grain of their own. From the seventh on they take turns, so the
    forty floors of a tower do not need forty surfaces."""
    @functools.wraps(make)
    def on(obj, *said, **more):
        done, all_, alike, turn = {}, _each(obj), {}, {}
        for o in all_ if len(all_) > 1 else ():
            alike.setdefault(_form(o), []).append(o)
        for same in alike.values():
            for k, o in enumerate(same):
                if k > 5 and make.__name__ in ("surface", "photo") and o.data != same[k % 6].data:
                    old, o.data = o.data, same[k % 6].data
                    if old.users == 0:
                        bpy.data.meshes.remove(old)
                turn.setdefault(o.data.as_pointer(), k % 6)
        for o in all_:
            key = o.data.as_pointer()
            if key in done:
                continue
            same = [x for x in scene.objects if x is not o and x.data == o.data] if o.data.users > 1 else []
            done[key] = o
            own = {"seed": turn[key]} if turn.get(key) and "seed" not in more and "seed" in make.__code__.co_varnames else {}
            make(o, *said, **more, **own)
            done[o.data.as_pointer()] = o
            for x in same:
                x.data = o.data
                fine(x)
        return bpy.data.objects[obj] if isinstance(obj, str) else obj
    return on


class _Stack:
    """The layers of one object: how high its polygons go, and what colour, roughness and metal they have."""

    def __init__(self, obj):
        _ready(obj)
        if not obj.data.materials or obj.data.materials[0] is None:
            material("#9a9a9a", obj=obj)
        m = obj.data.materials[0]
        if m.users > 1:  # another object has it too, and keeps it as it was
            m = m.copy()
            obj.data.materials[0] = m
        if m.node_tree is None:
            m.use_nodes = True
        self.material, self.g = m, _Nodes(m.node_tree)
        self.bsdf = next((n for n in m.node_tree.nodes if n.type == "BSDF_PRINCIPLED"), None)
        if self.bsdf is None:
            raise ValueError("layer() needs a surface made with material() or shape(color=...)")
        self.end = next(n for n in m.node_tree.nodes if n.type == "OUTPUT_MATERIAL")
        m.displacement_method = "BOTH"
        self.color, self.rough, self.metal = (self.now(n) for n in ("Base Color", "Roughness", "Metallic"))
        self.glow = self.now("Emission Strength")
        self.height, self.deep = None, 0.0
        self.kinds = []
        self.obj, self.around = obj, float(obj.data.get("around", 0.0))
        size = obj.data["size"]
        self.long = max(range(3), key=lambda i: size[i])
        self.up = tuple(obj.matrix_basis.to_3x3().normalized().transposed() @ Vector((0, 0, 1)))

    def now(self, name):
        s = self.bsdf.inputs[name]
        return _Value(self.g, s.links[0].from_socket) if s.is_linked else (tuple(s.default_value) if hasattr(s.default_value, "__len__") else s.default_value)

    def low(self):
        """1 where the layers so far go down, 0 where they stand out."""
        return self.g.step(self.height / max(self.deep, 1e-6), 0.55, 0.05) if self.height is not None else 0.0

    def write(self):
        g = self.g
        for name, value in (("Base Color", self.color), ("Roughness", self.rough), ("Metallic", self.metal), ("Emission Strength", self.glow)):
            g.put(self.bsdf.inputs[name], value)
        if self.height is not None:
            d = next((n for n in g.tree.nodes if n.type == "DISPLACEMENT"), None) or g.node("Displacement", {"Midlevel": 0.0, "Scale": 1.0})
            # The middle of all layers stays where the form was, so an object keeps its size.
            deep = self.height - self.deep * 0.5
            g.put(d.inputs["Height"], deep * g.out(g.node("Attribute", attribute_type="GEOMETRY", attribute_name="thin"), "Fac") if "thin" in self.obj.data.attributes else deep)
            g.tree.links.new(d.outputs[0], self.end.inputs["Displacement"])


@_for_all
def layer(obj, pattern, size=None, depth=None, color=None, amount=0.5, roughness=None, metallic=None, glow=None, turn=0, seed=0):
    """One more layer of real polygons on an object, from big to small, on top of the layers it has.
    size: how wide one brick, stone, crack or grain is. depth: how far it stands out. color: of the pattern itself.
    amount: for rust, moss, snow, dust, chips and wear, how much is covered (0 to 1)."""
    name = _known(pattern, _PATTERNS)
    if name is None:
        raise ValueError("layer() knows %s, not %r" % (", ".join(sorted(_PATTERNS)), pattern))
    make, ratio, vary, dark, top = _PATTERNS[name]
    stack = _stacks.get(obj.name)
    if stack is None or obj.data.materials[0] != stack.material:
        stack = _stacks[obj.name] = _Stack(obj)
    stack.kinds.append(name)
    g = stack.g
    size = float(size or _span(obj) * 0.2)
    depth = size * ratio if depth is None else float(depth)
    at = _At(stack, size, seed or len(stack.material.node_tree.nodes) % 97, turn)
    height, where, tone = make(g, at, amount) if top else make(g, at)
    own = _OWN.get(name, (None, None, None))
    paint = color or own[0]
    if paint is not None:
        c = rgb(paint) if isinstance(paint, str) else (tuple(paint) + (1.0,))[:4]
        if name == "rust":
            c = g.blend(g.blend(rgb("#4a2412"), c, g.step(tone, 0.3, 0.55)), rgb("#c07a3a"), g.step(tone, 0.6, 0.85))
        stack.color = g.blend(stack.color, c, where)
    if tone is not None and vary and name != "rust":
        stack.color = g.shade(stack.color, g.between(1.0, tone * (2 * vary) + (1 - vary), where))
    if dark and depth:
        stack.color = g.shade(stack.color, g.line(height, 0.0, 0.8, 1 - dark, 1.0) if not top else g.between(1.0, height * dark + (1 - dark), where))
    if name == "wear" and paint is None:
        stack.color = g.shade(stack.color, where * 0.45 + 1)
    for kind, said in (("rough", roughness if roughness is not None else own[1]), ("metal", metallic if metallic is not None else own[2])):
        if said is not None:
            setattr(stack, kind, g.between(getattr(stack, kind), said, where))
    if glow is not None:
        g.put(stack.bsdf.inputs["Emission Color"], stack.color)
        stack.glow = where * glow
    if depth:
        _soften(obj, stack.deep + depth)
        before = stack.height
        if name == "snow" and before is not None:  # it fills what is under it
            before = g.between(before, stack.deep * 0.6, where * 0.7)
        h = height * depth
        stack.height, stack.deep = (h if before is None else before + h), stack.deep + depth
    stack.write()
    return obj


# What things are made of. Each line is one layer: pattern, its size as a part of the object, then what differs.
_SURFACES = {
    "stone": ("#8d877c", 0.88, 0, [("lumps", 0.55, {}), ("crags", 0.28, {"deep": 0.20}), ("cracks", 0.40, {"deep": 0.035}), ("pits", 0.045, {}), ("grain", 0.018, {})]),
    "rock": ("#7b746a", 0.92, 0, [("lumps", 0.7, {"deep": 0.28}), ("crags", 0.40, {}), ("crags", 0.13, {"deep": 0.22}), ("cracks", 0.30, {}), ("grain", 0.02, {}), ("dust", 0.3, {"amount": 0.35, "color": "#a59c8b"})]),
    "granite": ("#8f8b88", 0.45, 0, [("patches", 0.050, {"color": "#d8cec6"}), ("patches", 0.035, {"color": "#c09a8a", "amount": 0.4}), ("spots", 0.026, {"color": "#2f2e30"}), ("grain", 0.012, {"deep": 0.08}), ("cracks", 0.6, {"deep": 0.008})]),
    "marble": ("#ece9e4", 0.16, 0, [("wrinkles", 0.55, {"color": "#8c8a90", "deep": 0.0}), ("cracks", 0.5, {"color": "#a8a4a2", "deep": 0.0}), ("grain", 0.01, {"deep": 0.02})]),
    "brick": ("#a59c90", 0.93, 0, [("bricks", 0.22, {"color": "#8f452f"}), ("chips", 0.10, {"color": 0.72, "amount": 0.35, "roughness": 0.95, "metallic": 0.0, "deep": 0.10}), ("pits", 0.018, {}), ("grain", 0.010, {}), ("dust", 0.25, {"amount": 0.25})]),
    "concrete": ("#9b9a95", 0.90, 0, [("lumps", 0.5, {"deep": 0.02}), ("patches", 0.35, {"color": 0.80}), ("pits", 0.030, {"deep": 0.12}), ("hairlines", 1.1, {}), ("grain", 0.010, {}), ("streaks", 0.2, {"color": 0.72})]),
    "plaster": ("#d8d0c2", 0.93, 0, [("lumps", 0.35, {"deep": 0.03}), ("lumps", 0.09, {"deep": 0.05}), ("hairlines", 0.9, {}), ("patches", 0.8, {"color": 0.88, "amount": 0.4}), ("grain", 0.012, {})]),
    "wood": ("#a9713f", 0.55, 0, [("wood", 0.45, {"color": 0.42}), ("scratches", 0.3, {}), ("grain", 0.006, {"deep": 0.06})]),
    "planks": ("#a87848", 0.62, 0, [("planks", 2.0, {}), ("wood", 0.20, {"color": 0.42}), ("dents", 0.12, {"deep": 0.02}), ("wear", 0.2, {"amount": 0.35}), ("grain", 0.006, {"deep": 0.06})]),
    "bark": ("#6d5844", 0.95, 0, [("lumps", 0.5, {}), ("bark", 0.17, {}), ("cracks", 0.12, {}), ("grain", 0.015, {}), ("moss", 0.25, {"amount": 0.30})]),
    "metal": ("#b9bcc0", 0.28, 1, [("brushed", 0.3, {}), ("scratches", 0.35, {"roughness": 0.55}), ("dents", 0.3, {"deep": 0.012}), ("wear", 0.25, {"amount": 0.3, "roughness": 0.2})]),
    "gold": ("#e0a83c", 0.22, 1, [("lumps", 0.25, {"deep": 0.02}), ("scratches", 0.3, {"roughness": 0.45}), ("grain", 0.01, {"deep": 0.03})]),
    "copper": ("#c0693f", 0.30, 1, [("dents", 0.18, {"deep": 0.05}), ("patches", 0.3, {"color": "#4f8a78", "roughness": 0.85, "metallic": 0.0}), ("scratches", 0.3, {}), ("grain", 0.012, {"deep": 0.05})]),
    "rusty metal": ("#77787a", 0.45, 1, [("dents", 0.3, {"deep": 0.02}), ("scratches", 0.3, {"roughness": 0.6}), ("rust", 0.35, {"amount": 0.62}), ("grain", 0.012, {"deep": 0.10})]),
    "painted metal": ("#b8842c", 0.42, 0, [("dents", 0.35, {"deep": 0.012}), ("chips", 0.22, {"amount": 0.55}), ("rust", 0.16, {"amount": 0.28}), ("scratches", 0.3, {"color": 1.7}), ("streaks", 0.3, {"color": 0.6}), ("grain", 0.008, {"deep": 0.04})]),
    "hull": ("#a7abb0", 0.42, 0.6, [("panels", 0.85, {"deep": 0.010}), ("panels", 0.30, {"deep": 0.007}), ("rivets", 0.035, {"deep": 0.05}), ("wear", 0.15, {"amount": 0.40, "color": 1.6, "metallic": 1.0, "roughness": 0.3}), ("streaks", 0.18, {"color": 0.55}), ("grain", 0.006, {"deep": 0.04})]),
    "plastic": ("#d24b3a", 0.32, 0, [("grain", 0.008, {"deep": 0.05}), ("scratches", 0.3, {"roughness": 0.5})]),
    "gloss": ("#c8202a", 0.06, 0, [("lumps", 0.03, {"deep": 0.004})]),
    "rubber": ("#2b2b2d", 0.82, 0, [("hide", 0.03, {"deep": 0.08}), ("dust", 0.3, {"amount": 0.25}), ("scratches", 0.3, {"color": 2.5})]),
    "leather": ("#6b3d22", 0.48, 0, [("wrinkles", 0.35, {"deep": 0.03}), ("hide", 0.035, {}), ("wear", 0.2, {"amount": 0.40, "color": 1.9}), ("grain", 0.007, {"deep": 0.08})]),
    "cloth": ("#4c6a92", 0.95, 0, [("lumps", 0.4, {"deep": 0.08}), ("weave", 0.018, {}), ("grain", 0.006, {})]),
    "clay": ("#b0623f", 0.88, 0, [("lumps", 0.35, {"deep": 0.05}), ("ridges", 0.05, {"deep": 0.03}), ("dents", 0.2, {"deep": 0.05}), ("grain", 0.012, {})]),
    "sand": ("#cda873", 0.97, 0, [("lumps", 0.8, {"deep": 0.10}), ("ripples", 0.16, {}), ("grain", 0.012, {"deep": 0.35})]),
    "soil": ("#5a4230", 0.98, 0, [("lumps", 0.5, {"deep": 0.15}), ("crags", 0.12, {}), ("pebbles", 0.06, {"color": "#7d6a55"}), ("grain", 0.015, {"deep": 0.4})]),
    "gravel": ("#6f6a63", 0.95, 0, [("lumps", 0.7, {"deep": 0.06}), ("cobbles", 0.075, {"color": "#8f8a82"}), ("crags", 0.03, {}), ("grain", 0.008, {})]),
    "cobbles": ("#4f4a43", 0.85, 0, [("lumps", 0.9, {"deep": 0.05}), ("cobbles", 0.17, {"color": "#8b857b"}), ("crags", 0.06, {"deep": 0.10}), ("grain", 0.010, {}), ("moss", 0.2, {"amount": 0.25})]),
    "slabs": ("#6d685f", 0.85, 0, [("slabs", 0.45, {"color": "#99938a"}), ("crags", 0.12, {"deep": 0.05}), ("cracks", 0.4, {"deep": 0.012}), ("pits", 0.025, {}), ("grain", 0.010, {})]),
    "grass": ("#4d6b27", 0.95, 0, [("lumps", 0.6, {"deep": 0.08}), ("moss", 0.25, {"amount": 1.0, "color": 1.3}), ("patches", 0.3, {"color": "#6d7a38"})]),
    "moss": ("#5f7028", 0.97, 0, [("lumps", 0.35, {"deep": 0.18}), ("moss", 0.22, {"amount": 1.0})]),
    "snow": ("#eef3f8", 0.55, 0, [("lumps", 0.7, {"deep": 0.18}), ("ripples", 0.22, {"deep": 0.03}), ("grain", 0.012, {"deep": 0.15})]),
    "ice": ("#cfe6f2", 0.08, 0, [("crags", 0.45, {"deep": 0.06}), ("cracks", 0.35, {"color": "#f4fbff", "deep": 0.02}), ("scratches", 0.3, {"color": "#ffffff", "roughness": 0.5})]),
    "water": ("#3f7d92", 0.03, 0, [("waves", 0.6, {"deep": 0.06}), ("waves", 0.17, {"deep": 0.05}), ("waves", 0.05, {"deep": 0.04})]),
    "lava": ("#1d1715", 0.92, 0, [("lumps", 0.6, {}), ("crags", 0.2, {}), ("cracks", 0.28, {"color": "#ff5a12", "glow": 9.0, "deep": 0.10}), ("grain", 0.02, {})]),
    "peel": ("#e88a1a", 0.38, 0, [("lumps", 0.5, {"deep": 0.03}), ("pits", 0.030, {"deep": 0.14}), ("grain", 0.02, {"deep": 0.08})]),
    "skin": ("#c98f72", 0.45, 0, [("lumps", 0.4, {"deep": 0.03}), ("patches", 0.3, {"color": "#d08070"}), ("hide", 0.012, {"deep": 0.06}), ("pits", 0.008, {"deep": 0.10})]),
    "scales": ("#3f6b4a", 0.35, 0, [("lumps", 0.5, {"deep": 0.08}), ("scales", 0.11, {}), ("ridges", 0.012, {"deep": 0.05}), ("grain", 0.008, {"deep": 0.06})]),
    "stone blocks": ("#b3aa99", 0.95, 0, [("stones", 0.42, {"color": "#8f877a"}), ("crags", 0.12, {"deep": 0.09}), ("patches", 0.5, {"color": 0.72, "amount": 0.35}), ("pits", 0.03, {}), ("grain", 0.010, {}), ("moss", 0.22, {"amount": 0.16})]),
    "roof tiles": ("#4a2c22", 0.90, 0, [("pantiles", 0.22, {"color": "#9a5a43"}), ("patches", 0.30, {"color": 0.62, "amount": 0.4}), ("dust", 0.25, {"amount": 0.25}), ("grain", 0.010, {}), ("moss", 0.16, {"amount": 0.10})]),
    "tiles": ("#cfcac0", 0.80, 0, [("tiles", 0.25, {"color": "#5b8a94", "roughness": 0.10}), ("lumps", 0.10, {"deep": 0.006}), ("dust", 0.3, {"amount": 0.12})]),
    "shingles": ("#3a322c", 0.90, 0, [("shingles", 0.20, {"color": "#6b4f3e"}), ("wood", 0.12, {"color": "#4c372a"}), ("cracks", 0.12, {"deep": 0.02}), ("moss", 0.25, {"amount": 0.25}), ("grain", 0.010, {})]),
    "carbon": ("#17181b", 0.30, 0, [("weave", 0.035, {"deep": 0.06, "color": 3.2})]),
    "asphalt": ("#4a4a4b", 0.93, 0, [("lumps", 0.8, {"deep": 0.02}), ("cobbles", 0.022, {"color": "#5e5e5f", "deep": 0.18}), ("cracks", 0.5, {"deep": 0.02}), ("patches", 0.5, {"color": 0.75})]),
}


# Everyday words for the same things.
_ALSO = {
    "adobe": "clay", "aluminium": "metal", "aluminum": "metal", "beach": "sand", "bronze": "copper", "boards": "planks", "canvas": "cloth",
    "ceramic": "gloss", "chrome": "metal", "lake": "water", "river": "water", "pond": "water", "concrete floor": "concrete", "cobblestone": "cobbles", "cotton": "cloth", "dirt": "soil", "earth": "soil", "enamel": "gloss",
    "fabric": "cloth", "floorboards": "planks", "glaze": "gloss", "glossy": "gloss", "iron": "metal", "lacquer": "gloss", "limestone": "stone",
    "linen": "cloth", "mud": "soil", "ocean": "water", "orange": "peel", "paint": "gloss", "painted": "painted metal", "parquet": "planks",
    "pavement": "slabs", "pebbles": "gravel", "plank": "planks", "porcelain": "gloss", "road": "asphalt", "roof": "shingles", "roofing": "shingles",
    "rust": "rusty metal", "rusted": "rusty metal", "rusty": "rusty metal", "rusted metal": "rusty metal", "sandstone": "stone", "sea": "water", "silver": "metal",
    "slate": "slabs", "steel": "metal", "stucco": "plaster", "tar": "asphalt", "tarmac": "asphalt", "terracotta": "clay", "tile": "tiles",
    "ashlar": "stone blocks", "blocks": "stone blocks", "castle": "stone blocks", "dry stone": "stone blocks", "fieldstone": "stone blocks", "masonry": "stone blocks",
    "stone wall": "stone blocks", "stones": "stone blocks", "stonework": "stone blocks", "clay tiles": "roof tiles", "pantiles": "roof tiles", "terracotta roof": "roof tiles",
    "terracotta tiles": "roof tiles", "tiled roof": "roof tiles", "slate roof": "shingles", "wooden floor": "planks", "wood floor": "planks", "thatch": "bark",
    "timber": "wood", "tin": "metal", "tree bark": "bark", "wool": "cloth", "wooden": "wood", "wool fabric": "cloth",
}


def _known(name, words):
    """The word here for what was said: 'bricks' is brick, 'steel' is metal, 'old brick wall' is brick. None when it is none of them."""
    said = " ".join(str(name).lower().replace("_", " ").replace("-", " ").split())
    singly = said.split()
    pairs = [" ".join(singly[i:i + 2]) for i in range(len(singly) - 1)]
    for n in [said, *pairs[::-1], *singly[::-1]]:
        for k in (n, _ALSO.get(n), n[:-1] if n.endswith("s") else n + "s", n[:-2] if n.endswith("es") else None):
            if k in words:
                return k
    return None


@_for_all
def surface(obj, name, color=None, scale=None, seed=0, turn=0):
    """Makes an object of something real, with all its layers: surface(wall, 'brick'). color: another main colour.
    scale: 1 is true size when a unit is a metre (a brick is 0.22 wide). A bigger number makes bigger bricks.
    turn: the whole pattern turned, in degrees: 90 stands the rows of bricks upright."""
    kind = _known(name, _SURFACES)
    if kind is None:
        raise ValueError("surface() knows %s, not %r" % (", ".join(sorted(_SURFACES)), name))
    base, rough, metal, layers = _SURFACES[kind]
    first = next((k for k in ("bricks", "cobbles", "slabs", "stones", "pantiles", "tiles", "shingles") if layers and any(l[0] == k and "color" in l[2] for l in layers)), None)
    m = material(base if first or color is None else color, roughness=rough, metallic=metal, obj=obj)
    s = next(n for n in m.node_tree.nodes if n.type == "BSDF_PRINCIPLED").inputs
    if kind in ("gloss", "tiles", "carbon"):
        s["Coat Weight"].default_value, s["Coat Roughness"].default_value = 1.0, 0.03
    if kind in ("ice", "water"):
        s["Transmission Weight"].default_value, s["IOR"].default_value = (0.75, 1.31) if kind == "ice" else (0.85, 1.33)
    if kind in ("skin", "snow", "marble", "peel"):
        s["Subsurface Weight"].default_value = 0.25
        s["Subsurface Scale"].default_value = _span(obj) * 0.03
        s["Subsurface Radius"].default_value = (1.0, 0.4, 0.25) if kind in ("skin", "peel") else (1.0, 0.95, 0.9)
    if kind == "cloth":
        s["Sheen Weight"].default_value = 0.4
    _stacks.pop(obj.name, None)
    span = float(scale or min(_span(obj), 1.5))  # a big wall has many bricks, not big ones
    main = color or next((l[2]["color"] for l in layers if l[0] == first), None) or base
    for k, (pattern, part, more) in enumerate(layers):
        more = dict(more)
        size = part * span
        deep = more.pop("deep", None)
        if color is not None and pattern == first:
            more["color"] = color
        if isinstance(more.get("color"), float):  # a darker or lighter kind of the main colour
            c = main if not isinstance(main, str) else rgb(main)
            more["color"] = tuple(min(1.0, v * more["color"]) for v in c[:3])
        layer(obj, pattern, size, None if deep is None else size * deep, seed=seed * 31 + k + 1, turn=turn + more.pop("turn", 0), **more)
    return obj


# Forms: every one made of four-sided faces of about the same size, with rounded edges, so it can be cut finer anywhere.
def _span(obj):
    """How big an object is for its layers. A floor is as big as what stands on it, not as far as it goes."""
    size = obj.data.get("size") or obj.dimensions
    return min(max(size), 4.0) if obj.data.get("wide") else max(max(size), 1e-3)


def _mesh(name, verts, faces, wrap=None, edge=None, around=0.0, wide=False, walls=()):
    """An object out of points and faces, keeping on every point where it was, so layers know their place."""
    me = bpy.data.meshes.new(name)
    me.from_pydata([tuple(v) for v in verts], [], faces)
    me.polygons.foreach_set("use_smooth", [True] * len(me.polygons))
    me.update()
    obj = bpy.data.objects.new(name, me)
    scene.collection.objects.link(obj)
    _store(me, wrap, edge, around, wide, walls)
    return obj


def _store(me, wrap=None, edge=None, around=0.0, wide=False, walls=()):
    n = len(me.vertices)
    spots, out = [0.0] * (3 * n), [0.0] * (3 * n)
    me.vertices.foreach_get("co", spots)
    me.vertices.foreach_get("normal", out)
    low = [min(spots[i::3]) for i in range(3)]
    high = [max(spots[i::3]) for i in range(3)]
    w, d = high[0] - low[0], high[1] - low[1]
    if wrap is None:  # laid out from the side each face looks to, the walls one after the other
        wrap, around, walls = [], 2 * (w + d), (w, d, w, d)
        for f in me.polygons:
            a = max(range(3), key=lambda i: abs(f.normal[i]))
            for v in f.vertices:
                x, y, z = me.vertices[v].co
                if a == 2:
                    wrap.append((x, y, 2.0 if f.normal[2] > 0 else 1.0))
                elif a == 1:
                    wrap.append((x - low[0] if f.normal[1] < 0 else w + d + high[0] - x, z - low[2], 0.0))
                else:
                    wrap.append((w + y - low[1] if f.normal[0] > 0 else 2 * w + d + high[1] - y, z - low[2], 0.0))
    if edge is None:  # where faces meet at an angle
        edge = [0.0] * n
        near = [[] for _ in range(n)]
        for f in me.polygons:
            for v in f.vertices:
                near[v].append(f.normal)
        for i, normals in enumerate(near):
            if normals:
                bend = min(a.dot(b) for a in normals for b in normals)
                edge[i] = max(0.0, min(1.0, (0.92 - bend) / 0.35))
    for name, kind, where, key, values in (
        ("rest", "FLOAT_VECTOR", "POINT", "vector", spots),
        ("out", "FLOAT_VECTOR", "POINT", "vector", out),
        ("edge", "FLOAT", "POINT", "value", edge),
        ("wrap", "FLOAT_VECTOR", "CORNER", "vector", [c for w in wrap for c in w]),
    ):
        old = me.attributes.get(name)
        if old is not None:
            me.attributes.remove(old)
        me.attributes.new(name, kind, where).data.foreach_set(key, values)
    me["size"] = [high[i] - low[i] for i in range(3)]
    me["around"] = around
    me["wide"] = wide
    me["walls"] = [float(x) for x in walls]
    for want in json.loads(me.get("laid", "[]")):
        _lay(me, *want)


def _ready(obj):
    """Gets an object ready for layers: its size kept in its points, and cut finer the closer the camera is."""
    if tuple(round(s, 5) for s in obj.scale) != (1, 1, 1) and obj.data.users == 1:  # copies keep their own sizes
        obj.data.transform(Matrix.Diagonal((*obj.scale, 1)))
        obj.scale = (1, 1, 1)
        if "rest" in obj.data.attributes:
            _store(obj.data, wide=bool(obj.data.get("wide")))
    if "rest" not in obj.data.attributes:
        b = bmesh.new()
        b.from_mesh(obj.data)
        sharp = [e for e in b.edges if len(e.link_faces) == 2 and e.calc_face_angle(0) > 0.6]
        if sharp:  # a sharp edge would tear open or melt away
            bmesh.ops.bevel(b, geom=sharp, offset=max(obj.dimensions) * 0.012, segments=3, profile=0.5, affect="EDGES")
        b.to_mesh(obj.data)
        b.free()
        obj.data.polygons.foreach_set("use_smooth", [True] * len(obj.data.polygons))
        obj.data.update()
        _store(obj.data, wide=max(obj.dimensions) > 12)
    fine(obj)


def _soften(obj, deep):
    """Deep layers need rounder edges to stand on, or the polygons there are pulled long."""
    was = obj.data.get("box")
    if was and deep * 1.2 > was[3] and was[3] < min(was[:3]) * 0.16:
        w, d, h, _ = was
        r = min(deep * 1.6, min(w, d, h) * 0.18)
        old, new = obj.data, bpy.data.meshes.new(obj.data.name)
        verts, faces, wrap, edge, around = _box(w, d, h, r, k=5)
        new.from_pydata(verts, [], faces)
        new.polygons.foreach_set("use_smooth", [True] * len(new.polygons))
        new.update()
        new["laid"] = old.get("laid", "[]")
        _store(new, wrap, edge, around, walls=(w, d, w, d))
        new["box"] = (w, d, h, r)
        for m in old.materials:
            new.materials.append(m)
        obj.data = new
        if old.users == 0:
            bpy.data.meshes.remove(old)


def fine(obj, pixels=1.0):
    """Cuts an object, while it is rendered, into pieces about this many pixels wide."""
    m = next((m for m in obj.modifiers if m.type == "SUBSURF"), None) or obj.modifiers.new("Fine", "SUBSURF")
    m.levels, m.render_levels = 0, 1
    if obj.data.get("model"):  # somebody else's model keeps its corners
        m.subdivision_type = "SIMPLE"
    if hasattr(m, "use_adaptive_subdivision"):
        m.use_adaptive_subdivision = True
        m.adaptive_space, m.adaptive_pixel_size = "PIXEL", pixels
    else:
        scene.render.engine = "CYCLES"
        scene.cycles.feature_set = "EXPERIMENTAL"
        obj.cycles.use_adaptive_subdivision = True
        obj.cycles.dicing_rate = pixels
    return obj


@functools.lru_cache(maxsize=400)
def _box(w, d, h, r=None, n=8, k=3, ball=False):
    """The points and faces of a box with rounded edges, or of a ball: six sides that meet in rows of four-sided faces."""
    r = min(w, d, h) * 0.5 if ball else min(r if r is not None else min(w, d, h) * 0.03, min(w, d, h) * 0.499)
    lines = []
    for side in (w, d, h):
        inner = side / 2 - r
        bend = [r * math.tan(math.radians(45 * t / k)) for t in range(1, k + 1)]
        count = max(1, min(48, round(n * side / max(w, d, h)))) if inner > 1e-9 else 1
        flat = [-inner + 2 * inner * i / count for i in range(count + 1)] if inner > 1e-9 else [0.0]
        lines.append([-inner - b for b in reversed(bend)] + flat + [inner + b for b in bend])
    inner = [w / 2 - r, d / 2 - r, h / 2 - r]
    verts, index, edge, faces, wrap = [], {}, [], [], []

    def point(key):
        if key not in index:
            p = [lines[a][key[a]] for a in range(3)]
            q = [max(-inner[a], min(inner[a], p[a])) for a in range(3)]
            v = Vector([p[a] - q[a] for a in range(3)])
            away = sum(1 for a in range(3) if abs(p[a] - q[a]) > 1e-9)
            index[key] = len(verts)
            verts.append(tuple(Vector(q) + v.normalized() * r))
            edge.append(1.0 if away > 1 and not ball else 0.0)
        return index[key]

    last = [len(l) - 1 for l in lines]
    for a, (x, y) in enumerate(((1, 2), (2, 0), (0, 1))):
        for end in (0, 1):
            for i in range(last[x]):
                for j in range(last[y]):
                    corners = []
                    for di, dj in ((0, 0), (1, 0), (1, 1), (0, 1)) if end else ((0, 0), (0, 1), (1, 1), (1, 0)):
                        key = [0, 0, 0]
                        key[a], key[x], key[y] = end * last[a], i + di, j + dj
                        corners.append(tuple(key))
                    faces.append([point(c) for c in corners])
                    for c in corners:
                        px, py, pz = (lines[b][c[b]] for b in range(3))
                        if a == 2:
                            wrap.append((px, py, 1.0 + end))
                        elif a == 1:
                            wrap.append((px + w / 2 if not end else w + d + (w / 2 - px), pz + h / 2, 0.0))
                        else:
                            wrap.append((w + py + d / 2 if end else 2 * w + d + (d / 2 - py), pz + h / 2, 0.0))
    return verts, faces, wrap, edge, 2 * (w + d)


def _round_wrap(verts, faces, radius):
    """Rolls a pattern around an upright round thing. It meets itself at the back."""
    wrap = []
    for f in faces:
        pts = [verts[i] for i in f]
        mid = [sum(p[a] for p in pts) / len(pts) for a in range(3)]
        at = math.atan2(mid[0], -mid[1])
        for p in pts:
            t = math.atan2(p[0], -p[1]) if math.hypot(p[0], p[1]) > 1e-6 * radius else at
            t = at + (t - at + math.pi) % (2 * math.pi) - math.pi
            wrap.append((t * radius, math.asin(max(-1.0, min(1.0, p[2] / max(1e-9, math.sqrt(sum(c * c for c in p)))))) * radius, 0.0))
    return wrap


def _curve(points, bends, closed=False):
    """A few points into a flowing line: where it bends less than this many degrees it becomes a curve, sharper corners stay."""
    pts = [Vector((float(p[0]), float(p[1]))) for p in points]
    n = len(pts)
    if not bends or n < 3:
        return [tuple(p) for p in pts]

    def soft(i):
        a, b, c = pts[i - 1], pts[i], pts[(i + 1) % n]
        return (closed or 0 < i < n - 1) and (b - a).length > 1e-9 and (c - b).length > 1e-9 and math.degrees((b - a).angle(c - b)) < bends

    marks, out = [soft(i) for i in range(n)], []
    for i in range(n if closed else n - 1):
        j = (i + 1) % n
        b, c = pts[i], pts[j]
        out.append(tuple(b))
        if not (marks[i] or marks[j]) or (c - b).length < 1e-9:
            continue
        long = (c - b).length
        # The way through a point is the way between its neighbours, more the nearer one's.
        way = lambda k: ((pts[k] - pts[k - 1]).normalized() * (pts[(k + 1) % n] - pts[k]).length + (pts[(k + 1) % n] - pts[k]).normalized() * (pts[k] - pts[k - 1]).length).normalized()
        # A long straight piece next to a short one stays straight.
        one = way(i) * min(1.0, 1.5 * (pts[i] - pts[i - 1]).length / long) if marks[i] else (c - b).normalized()
        two = way(j) * min(1.0, 1.5 * (pts[(j + 1) % n] - pts[j]).length / long) if marks[j] else (c - b).normalized()
        for k in range(1, 6):
            t = k / 6
            out.append(tuple(b * (2 * t ** 3 - 3 * t * t + 1) + one * long * (t ** 3 - 2 * t * t + t) + c * (3 * t * t - 2 * t ** 3) + two * long * (t ** 3 - t * t)))
    return out if closed else [*out, tuple(pts[-1])]


def _bend(points, r):
    """Rounds the corners of a line. Gives back its points, and which of them are on a corner."""
    out, edge = [points[0]], [0.0]
    for a, b, c in zip(points, points[1:], points[2:]):
        a, b, c = Vector(a), Vector(b), Vector(c)
        one, two = a - b, c - b
        if one.length < 1e-9 or two.length < 1e-9 or one.angle(two) > math.radians(152):
            out.append(tuple(b))
            edge.append(0.0)
            continue
        cut = min(r, one.length * 0.45, two.length * 0.45)
        p, q = b + one.normalized() * cut, b + two.normalized() * cut
        for t in (0, 0.25, 0.5, 0.75, 1):
            out.append(tuple(p * (1 - t) ** 2 + b * 2 * t * (1 - t) + q * t * t))
            edge.append(1.0)
    return out + [points[-1]], edge + [0.0]


def lathe(points, location=(0, 0, 0), color=None, turn=(0, 0, 0), bevel=None, name="Lathe", smooth=52, **look):
    """A round thing turned from its outline: [(how wide from the middle, how high), ...] from the bottom to the top.
    Bottles, cups, columns, wheels, lamps, chess pieces. Where the outline bends less than smooth degrees it becomes a curve."""
    pts = [Vector((max(0.0, r), z)) for r, z in _curve(points, smooth)]
    wide = max(p.x for p in pts)
    tall = max(p.y for p in pts) - min(p.y for p in pts)
    r = min(wide, tall) * 0.06 if bevel is None else bevel
    line, edge = _bend([tuple(p) for p in pts], r) if r > 0 else ([tuple(p) for p in pts], [0.0] * len(pts))
    far = max(wide, tall) / 14
    full, marks = [line[0]], [edge[0]]
    for a, b, e in zip(line, line[1:], edge[1:]):
        steps = max(1, min(24, round(math.dist(a, b) / far)))
        for t in range(1, steps + 1):
            full.append(tuple(a[i] + (b[i] - a[i]) * t / steps for i in range(2)))
            marks.append(e if t == steps else 0.0)
    n = 12
    count = 4 * n
    caps = []
    for end in (0, -1):  # a flat or round end gets a square net of faces instead of a fan of splinters
        if full[end][0] < 1e-6 and len(full) > 3:
            caps.append((end, full.pop(end)[1], marks.pop(end)))
    verts = [(p[0] * math.sin(2 * math.pi * j / count - math.pi / 4), -p[0] * math.cos(2 * math.pi * j / count - math.pi / 4), p[1]) for p in full for j in range(count)]
    faces = [[i * count + j, i * count + (j + 1) % count, (i + 1) * count + (j + 1) % count, (i + 1) * count + j] for i in range(len(full) - 1) for j in range(count)]
    marks = [m for m in marks for _ in range(count)]
    lengths = [0.0]
    for a, b in zip(full, full[1:]):
        lengths.append(lengths[-1] + math.dist(a, b))
    wrap = [(2 * math.pi * wide * (j + dj) / count, lengths[i + di], 0.0) for i in range(len(full) - 1) for j in range(count) for di, dj in ((0, 0), (0, 1), (1, 1), (1, 0))]
    for end, z, _ in caps:
        ring = 0 if end == 0 else (len(full) - 1) * count
        r0, z0 = full[end]
        net = {}
        for i in range(n + 1):
            for j in range(n + 1):
                x, y = 2 * i / n - 1, 2 * j / n - 1
                m = max(abs(x), abs(y))
                if i in (0, n) or j in (0, n):  # the rim is the last ring that is there already
                    k = i if j == 0 else n + j if i == n else 3 * n - i if j == n else 4 * n - j
                    net[i, j] = ring + k % count
                    continue
                if m < 1e-9:
                    t = 0.0
                elif abs(y) >= abs(x):
                    t = math.pi / 4 * x / abs(y) if y < 0 else math.pi - math.pi / 4 * x / y
                else:
                    t = math.pi / 2 + math.pi / 4 * y / abs(x) if x > 0 else -math.pi / 2 - math.pi / 4 * y / abs(x)
                net[i, j] = len(verts)
                verts.append((m * r0 * math.sin(t), -m * r0 * math.cos(t), z + (z0 - z) * m))
                marks.append(0.0)
        for i in range(n):
            for j in range(n):
                f = [net[i, j], net[i + 1, j], net[i + 1, j + 1], net[i, j + 1]]
                f = f if end else f[::-1]
                faces.append(f)
                wrap += [(verts[v][0], verts[v][1], 1.0 if end == 0 else 2.0) for v in f]
    return _dress(_mesh(name, verts, faces, wrap, marks, 2 * math.pi * wide), location, turn, color, look)


def _dress(obj, location, turn, color, look):
    obj.location = location
    obj.rotation_euler = [math.radians(a) for a in turn]
    if color is not None:
        material(color, obj=obj, **{k: v for k, v in look.items() if k in ("roughness", "metallic", "glow", "glass")})
    fine(obj)
    return obj


def shape(kind, location=(0, 0, 0), size=2.0, color=None, turn=(0, 0, 0), roughness=0.5, metallic=0.0, glow=0.0, glass=0.0, bevel=None, seed=1):
    """One object with its place, size (a number, or width, depth and height), colour and turn in degrees.
    kind: 'ball', 'box', 'cylinder', 'cone', 'ring', 'floor', 'capsule', 'pyramid', 'egg' or 'rock'."""
    kind = kind.lower()
    kind = {"sphere": "ball", "cube": "box", "torus": "ring", "plane": "floor", "ground": "floor", "wall": "box", "stone": "rock"}.get(kind, kind)
    w, d, h = (float(size),) * 3 if isinstance(size, (int, float)) else (tuple(float(s) for s in size) + (float(size[-1]),) * 3)[:3]
    look = {"roughness": roughness, "metallic": metallic, "glow": glow, "glass": glass}
    small = min(w, d, h)
    name = kind.title()
    if kind in ("cylinder", "cone"):
        r = small * 0.03 if bevel is None else bevel
        line = [(0, -0.5 * h), (0.5 * w, -0.5 * h), (0.5 * w, 0.5 * h), (0, 0.5 * h)] if kind == "cylinder" else [(0, -0.5 * h), (0.5 * w, -0.5 * h), (0.012 * w, 0.5 * h - 0.012 * h), (0, 0.5 * h)]
        obj = lathe(line, location, color, turn, r, name, **look)
        if d != w:
            obj.data.transform(Matrix.Diagonal((1, d / w, 1, 1)))
            _store(obj.data, None, None, 0.0)
        return obj
    around, wide, wrap, edge = 0.0, False, None, None
    if kind in ("ball", "egg", "rock"):
        verts, faces, wrap, edge, _ = _box(1, 1, 1, k=12 if kind == "rock" else 8, ball=True)
        if kind == "egg":
            verts = [(x * (1 - 0.28 * z), y * (1 - 0.28 * z), z) for x, y, z in verts]
        if kind == "rock":  # knocked flat from many sides, the way a stone breaks
            chance = random.Random(seed)
            cuts = []
            for _ in range(16):
                n = Vector([chance.gauss(0, 1) for _ in range(3)]).normalized()
                cuts.append((n, chance.uniform(0.30, 0.46)))
            done = []
            for v in verts:
                v = Vector(v) * (1 + 0.16 * noise.noise(Vector(v) * 2.2 + Vector((seed * 3.1, 0, 0))))
                for n, far in cuts:
                    over = v.dot(n) - far
                    if over > 0:
                        v = v - n * over * 0.94
                done.append(v)
            verts = done
        verts = [(x * w, y * d, z * h) for x, y, z in verts]
        wrap = _round_wrap([(x / w, y / d, z / h) for x, y, z in verts], faces, max(w, d) / 2)
        around = math.pi * max(w, d)
        edge = None if kind == "rock" else edge
    elif kind == "box":
        verts, faces, wrap, edge, around = _box(w, d, h, bevel)
    elif kind == "capsule":
        verts, faces, wrap, edge, around = _box(1, 1, max(1.0001, h / w), 0.4999, k=7)
        verts = [(x * w, y * d, z * w) for x, y, z in verts]
        wrap, edge, around = None, [0.0] * len(verts), 0.0
    elif kind == "pyramid":
        verts, faces, wrap, edge, around = _box(w, d, h, bevel, n=10)
        verts = [(x * (1 - 0.985 * (z / h + 0.5)), y * (1 - 0.985 * (z / h + 0.5)), z) for x, y, z in verts]
    elif kind == "ring":
        big, tube_, m, n = 0.4, 0.1, 72, 20
        spots = [((big + tube_ * math.cos(2 * math.pi * j / n)) * math.sin(2 * math.pi * i / m), -(big + tube_ * math.cos(2 * math.pi * j / n)) * math.cos(2 * math.pi * i / m), tube_ * math.sin(2 * math.pi * j / n)) for i in range(m) for j in range(n)]
        verts = [(x * w, y * d, z * (h if isinstance(size, (tuple, list)) and len(size) > 2 else w) * (5 if isinstance(size, (tuple, list)) and len(size) > 2 else 1)) for x, y, z in spots]
        faces, wrap = [], []
        around = 2 * math.pi * big * w
        for i in range(m):
            for j in range(n):
                faces.append([i * n + j, (i + 1) % m * n + j, (i + 1) % m * n + (j + 1) % n, i * n + (j + 1) % n])
                wrap += [(around * (i + a) / m, 2 * math.pi * tube_ * w * (j + b) / n, 0.0) for a, b in ((0, 0), (1, 0), (1, 1), (0, 1))]
        edge = [0.0] * len(verts)
    elif kind == "floor":
        n = 48
        verts = [((i / n - 0.5) * w, (j / n - 0.5) * d, 0.0) for i in range(n + 1) for j in range(n + 1)]
        faces = [[i * (n + 1) + j, (i + 1) * (n + 1) + j, (i + 1) * (n + 1) + j + 1, i * (n + 1) + j + 1] for i in range(n) for j in range(n)]
        wrap = [(verts[v][0], verts[v][1], 1.0) for f in faces for v in f]
        edge, wide = [0.0] * len(verts), max(w, d) > 12
    else:
        raise ValueError("shape() makes 'ball', 'box', 'cylinder', 'cone', 'ring', 'floor', 'capsule', 'pyramid', 'egg' or 'rock', not %r" % kind)
    obj = _mesh(name, verts, faces, wrap, edge, around, wide, (w, d, w, d) if kind in ("box", "pyramid") else ())
    if kind == "box" and bevel is None:
        obj.data["box"] = (w, d, h, small * 0.03)
    return _dress(obj, location, turn, color, look)


def _even(obj, parts=110, soft=2, puff=None):
    """Turns any closed form into even four-sided faces with soft edges."""
    size = max(obj.dimensions) or 1
    m = obj.modifiers.new("Even", "REMESH")
    m.mode, m.voxel_size, m.use_smooth_shade = "VOXEL", size / parts, True
    if soft:
        s = obj.modifiers.new("Soft", "SMOOTH")
        s.factor, s.iterations = 0.5, int(soft)
    bpy.context.view_layer.update()
    me = bpy.data.meshes.new_from_object(obj.evaluated_get(bpy.context.evaluated_depsgraph_get()))
    obj.modifiers.clear()
    old, obj.data = obj.data, me
    if old.users == 0:
        (bpy.data.meshes if isinstance(old, bpy.types.Mesh) else bpy.data.curves).remove(old)
    if puff:
        puff(me)
    me.polygons.foreach_set("use_smooth", [True] * len(me.polygons))
    me.update()
    _store(me)
    return obj


def outline(points, thick=0.2, location=(0, 0, 0), color=None, turn=(0, 0, 0), puff=0.0, holes=(), smooth=0, name="Outline", **look):
    """A flat form cut from its outline, facing the camera: [(right, up), ...]. thick: how deep it goes back.
    puff: 0 flat like a sign, 1 round like a cushion. holes: more outlines, cut out. Leaves, letters, logos, gears, fish.
    smooth=60 makes a curve of every bend smaller than 60 degrees: a car, a fish, a leaf."""
    points, holes = _curve(points, smooth, True), [_curve(h, smooth, True) for h in holes]
    data = bpy.data.curves.new(name, "CURVE")
    data.dimensions, data.fill_mode, data.extrude = "2D", "BOTH", thick / 2
    for line in [points, *holes]:
        spline = data.splines.new("POLY")
        spline.points.add(len(line) - 1)
        for p, (x, y) in zip(spline.points, line):
            p.co = (x, y, 0, 1)
        spline.use_cyclic_u = True
    flat = bpy.data.objects.new(name, data)
    scene.collection.objects.link(flat)
    bpy.context.view_layer.update()
    me = bpy.data.meshes.new_from_object(flat.evaluated_get(bpy.context.evaluated_depsgraph_get()))
    bpy.data.objects.remove(flat)
    bpy.data.curves.remove(data)
    me.transform(Matrix.Rotation(math.radians(90), 4, "X"))
    obj = bpy.data.objects.new(name, me)
    scene.collection.objects.link(obj)

    def swell(mesh):
        import numpy as np

        n = len(mesh.vertices)
        co = np.empty(n * 3)
        mesh.vertices.foreach_get("co", co)
        co = co.reshape(n, 3)
        far = np.full(n, 1e9)
        for line in [points, *holes]:
            a = np.array(line, float)
            for p, q in zip(a, np.roll(a, -1, 0)):
                e = q - p
                t = np.clip(((co[:, [0, 2]] - p) @ e) / max(1e-12, e @ e), 0, 1)
                far = np.minimum(far, np.linalg.norm(co[:, [0, 2]] - p - t[:, None] * e, axis=1))
        up = np.sqrt(np.clip(1 - (1 - np.clip(far / max(1e-9, far.max()), 0, 1)) ** 2, 0, 1))
        co[:, 1] *= (1 - puff) + puff * up
        mesh.vertices.foreach_set("co", co.ravel())

    return _dress(_even(obj, puff=swell if puff > 0 else None), location, turn, color, look)


def tube(points, radius=0.1, location=(0, 0, 0), color=None, closed=False, name="Tube", **look):
    """A round line through points: [(x, y, z), ...]. radius: one number, or one for each point (a tail, a horn, a branch).
    Pipes, cables, handles, arms, legs, stems."""
    pts = [Vector(p) for p in points]
    wide = [float(r) for r in radius] if isinstance(radius, (list, tuple)) else [float(radius)] * len(pts)
    n = len(pts)
    line, thick = [], []
    for i in range(n if closed else n - 1):
        a, b, c, d = ((pts[(i + k) % n] if closed else pts[max(0, min(n - 1, i + k))]) for k in (-1, 0, 1, 2))
        r0, r1 = wide[i % n], wide[(i + 1) % n]
        steps = max(2, min(40, round((c - b).length / max(1e-6, 0.6 * max(r0, r1)))))
        for k in range(steps):
            t = k / steps
            line.append(0.5 * (2 * b + (c - a) * t + (2 * a - 5 * b + 4 * c - d) * t * t + (3 * b - a - 3 * c + d) * t ** 3))
            thick.append(r0 + (r1 - r0) * t)
    if not closed:
        line.append(pts[-1])
        thick.append(wide[-1])
        first, last = (line[1] - line[0]).normalized(), (line[-1] - line[-2]).normalized()
        for t in (0.35, 0.7, 0.93, 0.998):  # round ends
            line.insert(0, pts[0] - first * wide[0] * t)
            thick.insert(0, wide[0] * math.sqrt(1 - t * t))
            line.append(pts[-1] + last * wide[-1] * t)
            thick.append(wide[-1] * math.sqrt(1 - t * t))
    m, count = len(line), 20
    ways = [((line[(i + 1) % m] if closed or i < m - 1 else line[i]) - (line[i - 1] if closed or i else line[0])).normalized() for i in range(m)]
    side = ways[0].orthogonal().normalized()
    verts, long = [], [0.0]
    for i in range(m):
        side = (side - ways[i] * side.dot(ways[i])).normalized()
        other = ways[i].cross(side)
        verts += [tuple(line[i] + (side * math.cos(2 * math.pi * j / count) + other * math.sin(2 * math.pi * j / count)) * thick[i]) for j in range(count)]
        long.append(long[-1] + (line[(i + 1) % m] - line[i]).length)
    faces, wrap, around = [], [], 2 * math.pi * max(thick)
    for i in range(m if closed else m - 1):
        for j in range(count):
            k = (i + 1) % m
            faces.append([i * count + j, i * count + (j + 1) % count, k * count + (j + 1) % count, k * count + j])
            wrap += [(around * (j + b) / count, long[i + a], 0.0) for a, b in ((0, 0), (0, 1), (1, 1), (1, 0))]
    if not closed:
        for ring in (list(range(count))[::-1], [(m - 1) * count + j for j in range(count)]):
            faces.append(ring)
            wrap += [(around * j / count, 0.0 if ring[0] < count else long[m - 1], 0.0) for j in range(count)]
    return _dress(_mesh(name, verts, faces, wrap, [0.0] * len(verts), around), location, (0, 0, 0), color, look)


def _melt(balls):
    """The balls of one body, and more between those that hardly touch: a body has no gaps."""
    balls = [tuple(float(v) for v in b) for b in balls]
    own, far = list(range(len(balls))), []

    def body(i):
        while own[i] != i:
            i = own[i]
        return i

    for i, a in enumerate(balls):
        for j, b in enumerate(balls[:i]):
            d, small = math.dist(a[:3], b[:3]), min(a[3], b[3])
            to = (d * d + a[3] ** 2 - b[3] ** 2) / (2 * d) if d > 1e-9 else 0.0
            if d <= abs(a[3] - b[3]) or a[3] ** 2 - to * to > (0.55 * small) ** 2:
                own[body(i)] = body(j)  # these melt by themselves
            elif d - a[3] - b[3] < small:
                far.append((d - a[3] - b[3], i, j))
    for _, i, j in sorted(far):
        if body(i) == body(j):
            continue
        own[body(i)] = body(j)
        a, b = balls[i], balls[j]
        n = 1 + math.ceil(math.dist(a[:3], b[:3]) / (0.5 * min(a[3], b[3])))
        for k in range(1, n):
            p = [a[c] + (b[c] - a[c]) * k / n for c in range(4)]
            balls.append((p[0], p[1], p[2], p[3] * 0.8))
    return balls


def _skin(far, low, cell):
    """The surface where a block of numbers goes through zero, all in squares → points and faces."""
    import numpy as np

    n = far.shape
    total, count = np.zeros((n[0] - 1, n[1] - 1, n[2] - 1, 3)), np.zeros((n[0] - 1, n[1] - 1, n[2] - 1))
    met = []
    for a in range(3):  # where the lines of the block along x, y and z go through the surface
        u, v = [k for k in range(3) if k != a]
        one, two = [slice(None)] * 3, [slice(None)] * 3
        one[a], two[a] = slice(0, -1), slice(1, None)
        f, g = far[tuple(one)], far[tuple(two)]
        hit = (f < 0) != (g < 0)
        t = np.where(hit, f / np.where(hit, f - g, 1), 0)
        met.append((a, u, v, hit, f < 0))
        for i in (0, 1):
            for j in (0, 1):
                at = [slice(None)] * 3
                at[u], at[v] = slice(i, i + n[u] - 1), slice(j, j + n[v] - 1)
                h = hit[tuple(at)]
                count += h
                total[..., a] += t[tuple(at)]
                total[..., u] += h * i
                total[..., v] += h * j
    used = count > 0
    number = np.full(used.shape, -1)
    number[used] = np.arange(int(used.sum()))
    verts = np.array(low) + (np.argwhere(used) + total[used] / count[used][:, None]) * cell
    faces = []
    for a, u, v, hit, inside in met:
        at = [slice(None)] * 3
        at[u], at[v] = slice(1, n[u] - 1), slice(1, n[v] - 1)
        spots = np.argwhere(hit[tuple(at)])
        ring = []
        for i, j in ((0, 0), (1, 0), (1, 1), (0, 1)):
            k = spots.copy()
            k[:, u] += i
            k[:, v] += j
            ring.append(number[tuple(k.T)])
        ring = np.stack(ring, 1)
        back = inside[tuple(at)][tuple(spots.T)] != (a != 1)
        ring[back] = ring[back][:, ::-1]
        faces.append(ring)
    return verts, np.concatenate(faces)


def blob(balls, location=(0, 0, 0), color=None, turn=(0, 0, 0), soft=1.0, parts=None, name="Blob", **look):
    """One soft body out of balls that melt together: [(x, y, z, radius), ...]. Animals, people, fruit, clouds, clay.
    soft: how much they melt, from 0 to 2. parts: how many squares there are along its longest side."""
    import numpy as np

    balls = sorted(_melt(balls), key=lambda b: -b[3])
    low, high = (np.array([pick(b[i] + side * b[3] for b in balls) for i in range(3)]) for pick, side in ((min, -1), (max, 1)))
    long = float(max(high - low))
    cell = long / parts if parts else min(long / 60, max(balls[-1][3] / 3.5, long / 130))  # small balls need smaller squares
    low, high = low - cell * 3 - balls[0][3] * 0.2 * soft, high + cell * 3 + balls[0][3] * 0.2 * soft
    x, y, z = (np.arange(low[i], high[i] + cell, cell) for i in range(3))
    far = None
    for bx, by, bz, r in balls:
        d = np.sqrt((x[:, None, None] - bx) ** 2 + (y[None, :, None] - by) ** 2 + (z[None, None, :] - bz) ** 2) - r
        if far is None:
            far = d
            continue
        k = max(1e-6, 0.7 * soft * r)  # a small one melts in over a short way
        h = np.clip(k - np.abs(far - d), 0, None) / k
        far = np.minimum(far, d) - h * h * k * 0.25
    verts, faces = _skin(far, low, cell)
    me = bpy.data.meshes.new(name)
    me.from_pydata(verts.tolist(), [], faces.tolist())
    me.polygons.foreach_set("use_smooth", [True] * len(me.polygons))
    me.update()
    _store(me)
    obj = bpy.data.objects.new(name, me)
    scene.collection.objects.link(obj)
    bpy.context.view_layer.update()
    return _dress(obj, location, turn, color, look)


def cut(obj, other, how="DIFFERENCE", soft=1):
    """Takes one object, or a list of them, out of another: windows, holes, a bite. how: 'DIFFERENCE', 'UNION' or 'INTERSECT'. Do it before layers."""
    others = _each(other)
    for o in (obj, *others):
        o.modifiers.clear()
    for o in others:
        m = obj.modifiers.new("Cut", "BOOLEAN")
        m.operation, m.object, m.solver = how.upper(), o, "EXACT"
    bpy.context.view_layer.update()
    me = bpy.data.meshes.new_from_object(obj.evaluated_get(bpy.context.evaluated_depsgraph_get()))
    obj.modifiers.clear()
    looks = [k for k in obj.data.materials]
    obj.data = me
    bpy.context.view_layer.update()
    _even(obj, 150, soft)
    obj.data.materials.clear()
    for k in looks[:1]:
        obj.data.materials.append(k)
    for o in others:
        bpy.data.objects.remove(o)
    return fine(obj)


def _wholes(what):
    """The things to copy. A group stays whole: a tree is copied with its leaves."""
    if isinstance(what, (list, tuple, set)):
        return [o for x in what for o in _wholes(x)]
    o = bpy.data.objects.get(what) if isinstance(what, str) else what
    return [o] if o is not None and o.type == "EMPTY" and o.children else _each(what)


def _twin(o):
    """A copy that shares its polygons, with everything that hangs on it."""
    c = o.copy()
    scene.collection.objects.link(c)
    for k in o.children:
        t = _twin(k)
        t.parent, t.matrix_parent_inverse = c, k.matrix_parent_inverse
    return c


_same = []  # the copies that are drawn from one set of fine polygons: (the one that is drawn, [(a copy, what draws it), ...])


def _share():
    """Just before a picture is taken: copies that are still alike are drawn from one set of fine polygons, cut for the copy
    nearest to the camera. Blender makes a set for each of them otherwise, and a street or a wood does not fit in the memory."""
    bpy.context.view_layer.update()
    if not _same:
        alike = {}
        for o in scene.objects:
            if o.type != "MESH" or o.hide_render or o.data.users < 2 or o.data.shape_keys or any(m.type != "SUBSURF" for m in o.modifiers):
                continue
            looks = tuple(getattr(o, "visible_" + k, True) for k in ("camera", "shadow", "diffuse", "glossy", "transmission"))
            alike.setdefault((o.data.name, tuple(k.material.name if k.material else "" for k in o.material_slots), tuple(o.color), looks), []).append(o)
        for copies in alike.values():
            fine_one = next((o for o in copies if o.modifiers), None)
            if len(copies) < 2 or fine_one is None:
                continue  # without fine polygons they share theirs already
            lead = fine_one.copy()
            lead.animation_data_clear()
            lead.parent = None
            lead.constraints.clear()
            kind = bpy.data.collections.new("Alike")
            kind.objects.link(lead)
            pairs = []
            for o in copies:
                e = bpy.data.objects.new("Same", None)
                scene.collection.objects.link(e)
                e.empty_display_size, e.hide_viewport, e.hide_select = 0.01, True, True
                e.instance_type, e.instance_collection, e.parent = "COLLECTION", kind, o
                o.hide_render, o["drawn"] = True, True
                pairs.append((o, e))
            _same.append((lead, pairs))
    if not _same or scene.camera is None:
        return
    eye, cam = scene.camera.matrix_world.translation, scene.camera
    ahead = cam.matrix_world.to_quaternion() @ Vector((0, 0, -1))
    wide = math.cos(min(1.5, max(cam.data.angle_x, cam.data.angle_y) * 0.75)) if cam.data.type == "PERSP" else -1
    for lead, pairs in _same:
        def near(o):
            way = o.matrix_world.translation - eye
            return (way.length > 1e-6 and way.normalized().dot(ahead) < wide, way.length / max(1e-6, max(o.matrix_world.to_scale())))

        home = min((o for o, _ in pairs), key=near).matrix_world.copy()
        lead.matrix_basis = home
        for _, e in pairs:
            e.matrix_basis = home.inverted_safe()


def group(parts, name="Group"):
    """Makes one thing of several parts: move, turn or copy it whole. Its location is the middle of its foot."""
    parts = _wholes(parts)
    bpy.context.view_layer.update()
    spots = [k.matrix_world @ Vector(c) for o in parts for k in [o, *o.children_recursive] if k.type == "MESH" for c in k.bound_box] or [Vector((0, 0, 0))]
    low, high = (Vector([pick(p[i] for p in spots) for i in range(3)]) for pick in (min, max))
    hub = bpy.data.objects.new(name, None)
    scene.collection.objects.link(hub)
    hub.location = ((low.x + high.x) / 2, (low.y + high.y) / 2, low.z)
    hub.empty_display_size = 0.01
    bpy.context.view_layer.update()
    for o in parts:
        o.parent, o.matrix_parent_inverse = hub, hub.matrix_world.inverted()
    return hub


def repeat(what, places, vary=0.0, size=1.0, seed=1):
    """The same thing at many places, [(x, y, z), ...]: posts, lamps, chairs, windows, towers. A fourth number turns it, in degrees.
    The thing itself takes the first place. vary=0.03 makes each a little different. Copies cost no polygons."""
    chance, kinds, out = random.Random(seed), _wholes(what), []
    first = {id(o): (o.rotation_euler.copy(), o.scale.copy()) for o in kinds}
    for k, p in enumerate(places):
        one = kinds[k % len(kinds)]
        o = one if k < len(kinds) else _twin(one)
        turn, big = first[id(one)]
        o.location = tuple(float(v) for v in p[:3])
        lean = [chance.gauss(0, vary * 0.4) if vary else 0.0 for _ in range(2)]
        o.rotation_euler = (turn.x + lean[0], turn.y + lean[1], turn.z + (math.radians(p[3]) if len(p) > 3 else 0.0))
        o.scale = tuple(v * size * (1 + (chance.uniform(-vary, vary) if vary else 0.0)) for v in big)
        out.append(o)
    return out


def scatter(what, count=40, around=(0, 0, 0), spread=4.0, size=(0.6, 1.3), on=None, seed=1, sink=0.15, tilt=12):
    """Many copies of an object, each turned and sized a little differently: stones on the ground, leaves, bolts.
    around and spread: a round patch of flat ground. on: put them on the upper sides of this object instead."""
    chance = random.Random(seed)
    kinds, spots = _wholes(what), []
    apart = max((max(k.data["size"][:2]) * 0.55 for o in kinds if o.type == "EMPTY" for k in o.children_recursive if k.type == "MESH" and "size" in k.data), default=0.0)
    if on is not None:
        bpy.context.view_layer.update()
        sides = [(o, f, (o.matrix_basis.to_3x3() @ f.normal).normalized()) for o in _each(on) for f in o.data.polygons]
        sides = [x for x in sides if x[2].z > 0.35]
        for o, f, n in chance.choices(sides, weights=[f.area for _, f, _ in sides], k=count) if sides else []:
            a, b, c = (o.data.vertices[v].co for v in list(f.vertices)[:3])
            s, t = chance.random(), chance.random()
            spots.append((o.matrix_basis @ (a + (b - a) * s + (c - b) * t), n))
    else:
        for _ in range(count * (12 if apart else 1)):  # trees keep some distance from each other
            r, t = spread * math.sqrt(chance.random()), chance.uniform(0, 2 * math.pi)
            p = Vector(around) + Vector((r * math.cos(t), r * math.sin(t), 0))
            if len(spots) < count and all((p - q).length > apart for q, _ in spots):
                spots.append((p, Vector((0, 0, 1))))
    out = []
    for k, (p, n) in enumerate(spots):
        one = kinds[k % len(kinds)]
        o = one if k < len(kinds) else _twin(one)
        if o.type == "EMPTY":  # a whole group stands upright where it is put
            s = chance.uniform(*size) if isinstance(size, (list, tuple)) else float(size)
            o.location, o.scale = p, (s, s, s)
            o.rotation_euler = (math.radians(chance.gauss(0, 1.5)), math.radians(chance.gauss(0, 1.5)), chance.uniform(0, 2 * math.pi))
            out.append(o)
            continue
        high = max(one.data["size"]) if "size" in one.data else max(one.dimensions)
        s = chance.uniform(*size) if isinstance(size, (list, tuple)) else float(size)
        lean = Euler([math.radians(chance.gauss(0, tilt)) for _ in range(2)] + [chance.uniform(0, 2 * math.pi)])
        o.rotation_euler = (n.to_track_quat("Z", "Y").to_matrix() @ lean.to_matrix()).to_euler()
        o.scale = (s, s, s)
        o.location = p + n * high * s * (0.5 - sink) * (one.data["size"][2] / high if "size" in one.data else 1)
        out.append(o)
    return out


def grass(around=(0, 0, 0), spread=4.0, count=9000, height=0.35, color="#5f7f2a", on=None, seed=1, wind=0.25):
    """Real blades of grass, each bent its own way, on a round patch of ground or on the upper sides of an object."""
    chance = random.Random(seed)
    spots = []
    if on is not None:
        bpy.context.view_layer.update()
        sides = [(o, f) for o in _each(on) for f in o.data.polygons if (o.matrix_basis.to_3x3() @ f.normal).normalized().z > 0.5]
        for o, f in chance.choices(sides, weights=[f.area for _, f in sides], k=count) if sides else []:
            a, b, c = (o.data.vertices[v].co for v in list(f.vertices)[:3])
            spots.append(o.matrix_basis @ (a + (b - a) * chance.random() + (c - b) * chance.random()))
    else:
        for _ in range(count):
            r, t = spread * math.sqrt(chance.random()), chance.uniform(0, 2 * math.pi)
            spots.append(Vector(around) + Vector((r * math.cos(t), r * math.sin(t), 0)))
    verts, faces, tones = [], [], []
    for p in spots:
        thin = 0.6 + 0.8 * noise.noise(p * 0.8 + Vector((seed, 0, 0)))
        tall = height * max(0.25, chance.gauss(0.9, 0.22) * (0.75 + 0.5 * thin))
        way, wide = chance.uniform(0, 2 * math.pi), height * chance.uniform(0.022, 0.045)
        lean, bend = chance.gauss(wind, 0.18), chance.uniform(0.1, 0.7)
        side = Vector((math.cos(way), math.sin(way), 0))
        ahead = Vector((-side.y, side.x, 0))
        tone, base = chance.random(), len(verts)
        for k in range(5):
            t = k / 4
            mid = p + ahead * tall * (lean * t + bend * t * t) * 0.6 + Vector((0, 0, tall * (t - 0.18 * bend * t * t) - 0.02 * height))
            half = side * wide * (1 - t ** 1.6 * 0.96)
            verts += [tuple(mid - half), tuple(mid + half)]
            tones += [tone * 0.6 + t * 0.4] * 2
            if k:
                i = base + 2 * k
                faces.append((i - 2, i - 1, i + 1, i))
    me = bpy.data.meshes.new("Grass")
    me.from_pydata(verts, [], faces)
    me.polygons.foreach_set("use_smooth", [True] * len(me.polygons))
    me.attributes.new("tone", "FLOAT", "POINT").data.foreach_set("value", tones)
    me.update()
    obj = bpy.data.objects.new("Grass", me)
    scene.collection.objects.link(obj)
    m = material(color, roughness=0.55, obj=obj)
    g = _Nodes(m.node_tree)
    s = next(n for n in m.node_tree.nodes if n.type == "BSDF_PRINCIPLED")
    c = rgb(color) if isinstance(color, str) else (tuple(color) + (1.0,))[:4]
    t = g.out(g.node("Attribute", attribute_type="GEOMETRY", attribute_name="tone"), "Fac")
    dry = tuple(min(1.0, v) for v in (c[0] * 2.4 + 0.05, c[1] * 1.7 + 0.03, c[2] * 1.3))
    g.put(s.inputs["Base Color"], g.blend(tuple(v * 0.35 for v in c[:3]) + (1.0,), g.blend(c, dry + (1.0,), g.step(t, 0.55, 1.0)), g.step(t, 0.05, 0.6)))
    s.inputs["Subsurface Weight"].default_value = 0.0
    s.inputs["Transmission Weight"].default_value = 0.0
    return obj


_TREES = {  # how it grows: trunk (length and thickness, as parts of the height), first branch, branches, their length, angle, pull upward, leaves: how many, length, width, their colour, the bark
    "oak": (0.66, 0.030, 0.26, 16, 0.40, 66, 0.035, 34000, 0.0165, 0.60, "#4f7326", "#6d5a48"),
    "birch": (0.90, 0.017, 0.24, 24, 0.24, 46, -0.03, 26000, 0.0110, 0.66, "#7f9a3a", "#d9d5cb"),
    "pine": (0.98, 0.019, 0.08, 62, 0.27, 92, -0.03, 90000, 0.0140, 0.12, "#2f5230", "#6b4a35"),
    "bush": (0.50, 0.018, 0.05, 14, 0.62, 50, 0.08, 20000, 0.0340, 0.62, "#4c6f2c", "#5f4d3c"),
    "palm": (0.82, 0.020, 1.00, 0, 0.0, 0, 0.0, 17, 0.42, 0.055, "#5f8436", "#8a7558"),
    "bare": (0.64, 0.030, 0.28, 13, 0.43, 62, 0.06, 0, 0.0, 0.0, "#4f7326", "#66574a"),
}


_TWIGGY = {  # girth: of the trunk, and first: where the crown begins, as parts of the height. boughs: how many, their length (a part of the height), their angle from the trunk below and above, how far they bend up.
    # round: how much shorter they are at the top than at the foot of the crown. side, twig, end: how many of the next, thinner kind on every metre. leaf: how long (metres), how wide; how many hang on one end. then the colours of leaves and bark
    "poplar": dict(girth=0.0070, first=0.50, boughs=32, reach=0.27, angle=(46, 24), lift=0.62, round=0.55, side=5.0, twig=8.5, end=11.5, leaf=0.048, wide=0.86, on=5.0, green="#8c9a3c", brown="#a88c64"),
    "beech": dict(girth=0.0105, first=0.10, boughs=42, reach=0.30, angle=(66, 30), lift=0.40, round=0.76, side=4.6, twig=8.0, end=9.5, leaf=0.047, wide=0.66, on=8.0, green="#6f7f2c", brown="#8f7f69"),
}


def _lengthen(luck, at, way, long, thick, steps, crook, lift, thin):
    """Limbs of one generation, grown all at once from their places and ways: (limb, step, xyz) and how thick each is there (limb, step)."""
    import numpy as np

    n, unit = len(at), lambda v: v / np.maximum(np.linalg.norm(v, axis=-1, keepdims=True), 1e-9)
    d, line = way, [at]
    bow = unit(np.cross(d, luck.normal(size=(n, 3)))) * luck.normal(0, crook, (n, 1))  # every one is bent its own way
    for _ in range(steps):
        d = unit(d + (bow + np.array((0, 0, lift))) / steps + luck.normal(0, crook * 0.7 / math.sqrt(steps), (n, 3)))
        line.append(line[-1] + d * (long / steps)[:, None])
    t = np.linspace(0, 1, steps + 1)
    return np.stack(line, 1), thick[:, None] * (1 - (1 - thin) * t ** 1.2)


def _budding(luck, line, thick, many, low, high, angle, loose):
    """Where the next generation leaves these limbs, about `many` on each: which limb, how far along it, the place, the way it goes, how thick the limb is there."""
    import numpy as np

    n, m = line.shape[0], line.shape[1] - 1
    k = np.floor(many + luck.random(n)).astype(int)
    i = np.repeat(np.arange(n), k)
    rank = np.arange(len(i)) - np.repeat(np.cumsum(k) - k, k)
    t = low + (high - low) * (rank + luck.random(len(i))) / k[i]
    a = np.minimum((t * m).astype(int), m - 1)
    f = t * m - a
    p, q = line[i, a], line[i, a + 1]
    d = (q - p) / np.maximum(np.linalg.norm(q - p, axis=1), 1e-9)[:, None]
    u = np.cross(d, np.where(np.abs(d[:, 2:]) < 0.9, np.array((0, 0, 1.0)), np.array((1.0, 0, 0))))
    u /= np.linalg.norm(u, axis=1)[:, None]
    turn = (luck.random(n) * 6.28)[i] + rank * 2.4 + luck.normal(0, 0.35, len(i))
    g = np.radians(np.clip((angle(t) if callable(angle) else angle) + luck.normal(0, loose, len(i)), 8, 88))
    way = d * np.cos(g)[:, None] + (u * np.cos(turn)[:, None] + np.cross(d, u) * np.sin(turn)[:, None]) * np.sin(g)[:, None]
    return i, t, p + (q - p) * f[:, None], way, thick[i, a] * (1 - f) + thick[i, a + 1] * f


def _twiggy(kind, h, luck, reach=1.0, twigs=1.0):
    """A whole tree as limbs, generation after generation: trunk, boughs, side branches, twigs and their ends. Each: (places, thickness, the bough it belongs to, -1 for the trunk).
    reach: how far the boughs go, twigs: how many fine twigs they carry (1 is usual)."""
    import numpy as np

    s = _TWIGGY[kind]
    z = np.linspace(0, 1, 27)
    sway = lambda: sum(a * np.sin(z * 6.28 * w + f) - a * math.sin(f) for a, w, f in zip((0.006, 0.0025, 0.0012), luck.uniform((0.4, 1.2, 2.6), (0.9, 2.0, 4.5)), luck.random(3) * 6.28))
    trunk = np.stack([sway() * h, sway() * h, z * h], 1)[None]
    girth = (s["girth"] * h * (1 - 0.94 * z ** 1.75) * (1 + 0.45 * np.exp(-z * h / 0.25)))[None]
    first, (below, above) = s["first"], s["angle"]
    c = lambda t: np.clip((t - first) / (1 - first), 0, 1)
    _, t, at, way, r = _budding(luck, trunk, girth, np.array([s["boughs"] * luck.uniform(0.9, 1.1) * min(1.0, 0.35 + 0.65 * twigs)]), first, 0.985, lambda t: below + (above - below) * c(t) ** 0.8, 6)
    long = h * s["reach"] * reach * (1 - s["round"] * c(t) ** 1.3) * np.minimum(1, (1 - t) * 3.4 + 0.24) * (0.70 + 0.30 * np.minimum(1, c(t) / 0.12)) * luck.uniform(0.66, 1.15, len(t))
    lone = 3 + int(luck.integers(4)) if first > 0.3 else 0  # thin ones that the shade has killed, below the crown
    if lone:
        _, u, at2, way2, r2 = _budding(luck, trunk, girth, np.array([float(lone)]), first * 0.40, first, 52, 9)
        at, way, r, long = np.r_[at, at2], np.r_[way, way2], np.r_[r, r2 * 0.4], np.r_[long, h * 0.10 * luck.uniform(0.6, 1.3, len(u))]
    boughs, thick = _lengthen(luck, at, way, long, np.minimum(r * 0.55, long * 0.0075 + 0.0022), 9, 0.22, s["lift"], 0.24)
    own = np.arange(len(long))
    # side branches
    i, t, at, way, r = _budding(luck, boughs, thick, s["side"] * min(1.0, 0.3 + 0.7 * twigs) * long, 0.16, 0.96, 37, 8)
    long2 = long[i] * (0.46 * (1 - 0.62 * t) + 0.05) * luck.uniform(0.55, 1.2, len(i))
    side, thick2 = _lengthen(luck, at, way, long2, np.minimum(r * 0.62, long2 * 0.0062 + 0.0018), 6, 0.24, s["lift"] * 0.6, 0.36)
    own2 = own[i]
    # twigs: on the side branches, on the outer part of the boughs, and round the tip of the trunk
    parts = [(side, thick2, s["twig"] * twigs * long2, 0.14, 0.98, own2), (boughs, thick, s["twig"] * twigs * 0.65 * long, 0.34, 0.99, own), (trunk, girth, np.array([s["twig"] * h * 0.10]), 0.90, 0.998, np.array([-1]))]
    got = [(o[i], *q) for ln, th, many, lo, hi, o in parts for i, *q in [_budding(luck, ln, th, many, lo, hi, 34, 9)]]
    own3, t, at, way, r = (np.concatenate(q) for q in zip(*got))
    long3 = (0.20 + 0.32 * (1 - t)) * luck.uniform(0.6, 1.3, len(t)) * (h / 15) ** 0.4
    thin, thick3 = _lengthen(luck, at, way, long3, np.minimum(r * 0.75, luck.uniform(0.0022, 0.0031, len(t))), 4, 0.26, s["lift"] * 0.45, 0.6)
    # and their ends
    parts = [(thin, thick3, s["end"] * long3, 0.14, 1.0, own3), (side, thick2, s["end"] * 0.5 * long2, 0.45, 1.0, own2)]
    got = [(o[i], *q) for ln, th, many, lo, hi, o in parts for i, *q in [_budding(luck, ln, th, many, lo, hi, 33, 10)]]
    own4, t, at, way, r = (np.concatenate(q) for q in zip(*got))
    ends, thick4 = _lengthen(luck, at, way, luck.uniform(0.07, 0.21, len(t)) * (h / 15) ** 0.4, np.minimum(r * 0.8, luck.uniform(0.0014, 0.0019, len(t))), 2, 0.26, s["lift"] * 0.3, 0.62)
    return [(trunk, girth, np.array([-1])), (boughs, thick, own), (side, thick2, own2), (thin, thick3, own3), (ends, thick4, own4)]


def _held(kind, h, luck, limbs, leaves, bare):
    """Where the leaves still hang: on the ends of the twigs, bough by bough and in clumps, longest at the top of the crown. Gives places, ways, sizes and a number for the colour of each."""
    import numpy as np

    s = _TWIGGY[kind]
    (twigs, _, own3), (ends, _, own) = limbs[3], limbs[4]
    tip, back = ends[:, -1], ends[:, 0]
    chance = np.full(len(tip), leaves * s["on"])
    waves, turn = luck.normal(size=(12, 3)), luck.random(12) * 6.28
    waves *= (6.28 / (h * luck.uniform(0.06, 0.20, 12)) / np.linalg.norm(waves, axis=1))[:, None]
    still = np.cos(tip @ waves.T + turn).sum(1) / 2.4
    if bare > 0:
        still = still + luck.normal(0, 0.8, own.max() + 2)[own] + 1.6 * (tip[:, 2] / h - 0.75) / 0.25 * (s["first"] > 0.3)
        chance = chance * (np.clip((still - np.quantile(still, min(0.985, bare))) * 1.5, 0.0, 1.0) + 0.012)
    k = np.where(luck.random(len(tip)) < chance / 5, np.rint(luck.integers(3, 8, len(tip)) * np.maximum(1, chance / 5)), 0).astype(int)  # they hang in tufts of three to seven
    i = np.repeat(np.arange(len(tip)), k)
    f = 1.04 - (0.95 if bare <= 0 else 0.50) * luck.random(len(i)) ** 1.3  # the last ones at the very tips
    at = back[i] + (tip - back)[i] * f[:, None]
    rib = (tip - back)[i] / np.maximum(np.linalg.norm((tip - back)[i], axis=1), 1e-9)[:, None]
    out = luck.normal(size=(len(i), 3))
    out -= rib * (out * rib).sum(1)[:, None]
    out /= np.maximum(np.linalg.norm(out, axis=1), 1e-9)[:, None]
    size = s["leaf"] * luck.uniform(0.62, 1.22, len(i))
    at = at + (out * 0.8 + rib * 0.4) * (size * luck.uniform(0.3, 0.9, len(i)))[:, None]  # on its stalk
    ahead = out * 0.9 + rib * 0.5 + np.array((0, 0, -0.45)) + luck.normal(size=(len(i), 3)) * 0.45
    clump = np.cos(at @ (waves[:6] * 1.7).T + turn[:6] + 1.0).sum(1) / 3.5
    tone = np.clip(0.5 + 0.25 * clump + luck.normal(0, 0.17, len(tip))[i] + luck.normal(0, 0.12, len(i)), 0, 1)
    return at, ahead, size, tone


def _tubes(name, limbs, sides, tones):
    """Thousands of thin branches as one thing. limbs: (places, thickness) of each generation, sides: how many each has round it, tones: a number for each limb's own colour."""
    import numpy as np

    spots, faces, own, start = [], [], [], 0
    for (line, thick), k, tone in zip(limbs, sides, tones):
        n, m = line.shape[:2]
        d = np.concatenate([line[:, 1:2] - line[:, :1], line[:, 2:] - line[:, :-2], line[:, -1:] - line[:, -2:-1]], 1)
        d /= np.maximum(np.linalg.norm(d, axis=2, keepdims=True), 1e-9)
        u = np.cross(d[:, :1], np.where(np.abs(d[:, :1, 2:]) < 0.9, np.array((0, 0, 1.0)), np.array((1.0, 0, 0))))
        u = u - d * (u * d).sum(2, keepdims=True)  # the same side all along, so that a branch is not wrung
        u /= np.maximum(np.linalg.norm(u, axis=2, keepdims=True), 1e-9)
        a = np.arange(k) * 2 * math.pi / k
        ring = u[:, :, None] * np.cos(a)[:, None] + np.cross(d, u)[:, :, None] * np.sin(a)[:, None]
        spots.append((line[:, :, None] + ring * thick[:, :, None, None]).reshape(-1, 3))
        i = start + (np.arange(n)[:, None, None] * m + np.arange(m - 1)[None, :, None]) * k + np.arange(k)
        j = start + (np.arange(n)[:, None, None] * m + np.arange(m - 1)[None, :, None]) * k + (np.arange(k) + 1) % k
        faces.append(np.stack([i, j, j + k, i + k], -1).reshape(-1, 4))
        own.append(np.repeat(tone, m * k))
        start += n * m * k
    spots, faces = np.concatenate(spots), np.concatenate(faces)
    me = bpy.data.meshes.new(name)
    me.from_pydata([], [], [])
    me.vertices.add(len(spots))
    me.vertices.foreach_set("co", spots.astype(np.float32).ravel())
    me.loops.add(faces.size)
    me.loops.foreach_set("vertex_index", faces.ravel().astype(np.int32))
    me.polygons.add(len(faces))
    me.polygons.foreach_set("loop_start", (np.arange(len(faces)) * 4).astype(np.int32))
    me.polygons.foreach_set("use_smooth", np.ones(len(faces), bool))
    me.update(calc_edges=True)
    me.attributes.new("tone", "FLOAT", "POINT").data.foreach_set("value", np.concatenate(own).astype(np.float32))
    obj = bpy.data.objects.new(name, me)
    scene.collection.objects.link(obj)
    return obj


def _grown(location, h, kind, color, seed, leaves, bare, bark, reach=1.0, twigs=1.0):
    """A poplar or a beech with every twig it has: a trunk in bark, some 15,000 branches and twigs down to ends as thin as a match, and leaves on those."""
    import numpy as np

    s = _TWIGGY[kind]
    first, brown = seed * 7919 + 10 * len(kind), bark or s["brown"]
    limbs, luck = _twiggy(kind, h, np.random.default_rng(first), reach, twigs), np.random.default_rng(first + 2)
    line, thick = limbs[0][0][0], limbs[0][1][0]
    m, n = len(line), 16
    a = np.arange(n) * 2 * math.pi / n
    foot = 1 + 0.14 * np.sin(3 * a + luck.random() * 6)[None] * np.exp(-line[:, 2:] / 0.2)  # the roots begin to show
    ring = np.stack([np.cos(a), np.sin(a), 0 * a], 1)
    spots = (line[:, None] + ring[None] * (thick[:, None] * foot)[..., None]).reshape(-1, 3)
    faces, wrap, round_ = [], [], thick[1] * 6.28
    for i in range(m - 1):
        for k in range(n):
            faces.append((i * n + k, i * n + (k + 1) % n, (i + 1) * n + (k + 1) % n, (i + 1) * n + k))
            wrap += [(round_ * k / n, line[i, 2], 0.0), (round_ * (k + 1) / n, line[i, 2], 0.0), (round_ * (k + 1) / n, line[i + 1, 2], 0.0), (round_ * k / n, line[i + 1, 2], 0.0)]
    wood = _mesh("Wood", [tuple(map(float, v)) for v in spots], faces, wrap, [0.0] * len(spots), round_)
    wood.data.attributes.new("thin", "FLOAT", "POINT").data.foreach_set("value", np.repeat(thick / thick[1], n).clip(0, 1).astype(np.float32))
    c, r = rgb(brown) if isinstance(brown, str) else (tuple(brown) + (1.0,))[:4], float(thick[1])
    material(brown, roughness=0.85, obj=wood)
    layer(wood, "lumps", r * 1.5, r * 0.05, seed=seed + 1)
    layer(wood, "patches", r * 4.5, 0, color=(c[0] * 0.52, c[1] * 0.55, c[2] * 0.60), amount=0.42, seed=seed + 2)  # the bark of a young tree is smooth, with grey stains
    layer(wood, "patches", r * 1.5, 0, color=(c[0] * 1.22, c[1] * 1.20, c[2] * 1.18), amount=0.38, seed=seed + 3)
    layer(wood, "patches", r * 0.55, 0, color=(c[0] * 0.55, c[1] * 0.56, c[2] * 0.58), amount=0.26, seed=seed + 4)
    layer(wood, "grain", r * 0.20, r * 0.030, seed=seed + 5)
    tones = [np.clip(base + luck.normal(0, 0.24, len(p)), 0, 1) for base, (p, _, _) in zip((0.30, 0.45, 0.55, 0.60), limbs[1:])]
    fine_ones = _tubes("Twigs", [(p, r) for p, r, _ in limbs[1:]], (7, 5, 3, 3), tones)
    look = material(brown, roughness=0.75, obj=fine_ones)
    g = _Nodes(look.node_tree)
    t = g.out(g.node("Attribute", attribute_type="GEOMETRY", attribute_name="tone"), "Fac")
    young = (c[0] * 0.98, c[1] * 1.02, c[2] * 1.45, 1.0)  # this year's wood is a little red
    g.put(next(n for n in look.node_tree.nodes if n.type == "BSDF_PRINCIPLED").inputs["Base Color"], g.blend(tuple(v * 0.22 for v in c[:3]) + (1.0,), young, t))
    group = bpy.data.objects.new("Tree", None)
    scene.collection.objects.link(group)
    wood.parent = fine_ones.parent = group
    group.location = location
    if leaves > 0:
        at, ahead, size, tone = _held(kind, h, np.random.default_rng(first + 1), limbs, leaves, bare)
        if len(at):
            crown = _leaf_blades(at, ahead, np.array((0, 0, 1.0)) + luck.normal(size=(len(at), 3)) * 0.45, size, size * s["wide"], tone, color or s["green"], (1.82, 1.34, 0.85), (0.40, 0.55, 0.50))
            crown.parent = group
    return group


def tree(location=(0, 0, 0), height=7.0, kind="oak", color=None, seed=1, leaves=1.0, bare=0.0, bark=None, reach=1.0, twigs=1.0):
    """A tree that grew: a trunk that splits into thinner and thinner branches with bark on them, and thousands of real leaves.
    kind: 'oak', 'birch', 'poplar', 'beech', 'pine', 'bush', 'palm' or 'bare'. A poplar is slender, with one straight trunk; a beech is broad and leafy down to the ground.
    color: of the leaves. leaves: more or fewer. bare: how much of the crown has lost them already, whole boughs at a time (0.5 for a tree in late autumn).
    bark: its colour. reach, twigs: a poplar or a beech with longer boughs, or with fewer fine twigs (1 is usual). It stands on location.
    Gives back a group. scatter([tree(seed=1), tree(seed=2)], 20, spread=30) makes a wood of it."""
    import numpy as np

    kind = str(kind).lower()
    kind = {"fir": "pine", "spruce": "pine", "conifer": "pine", "christmas tree": "pine", "shrub": "bush", "hedge": "bush", "dead": "bare", "winter": "bare", "coconut": "palm", "aspen": "poplar", "cottonwood": "poplar", "hornbeam": "beech"}.get(kind, kind)
    kind = kind if kind in _TREES or kind in _TWIGGY else "oak"
    if kind in _TWIGGY:
        return _grown(location, float(height), kind, color, seed, leaves, bare, bark, reach, twigs)
    stem, girth, first, many, reach, angle, pull, count, long, wide, green, brown = _TREES[kind]
    brown = bark or brown
    chance, h = random.Random(seed * 7919 + len(kind)), float(height)
    limbs, twigs = [], []  # each limb: places, thickness there, how deep in the tree
    up = Vector((0, 0, 1))

    def aside(d, degrees, turn):
        a = d.orthogonal().normalized()
        b = d.cross(a)
        way = a * math.cos(turn) + b * math.sin(turn)
        return (d * math.cos(math.radians(degrees)) + way * math.sin(math.radians(degrees))).normalized()

    def grow(p, d, length, r, level, bend):
        steps = 10 if level == 3 else 5
        line, thick, turn = [p], [r], chance.uniform(0, 6.28)
        sides = many if level == 3 else 6 if level == 2 else 5 if level == 1 else 0
        due = 0.0
        for k in range(1, steps + 1):
            t = k / steps
            d = (d + Vector([chance.gauss(0, bend) for _ in range(3)]) + up * pull * (level < 3)).normalized()
            p = p + d * length / steps
            line.append(p)
            thick.append(r * (1 - t * (0.86 if level == 3 else 0.7)))
            low = first if level == 3 else 0.25
            if t < low or not sides:
                continue
            due += sides / (steps * (1 - low) + 1)
            while due >= 1:
                due -= 1
                turn += 2.4 + chance.gauss(0, 0.3)
                high = (t - low) / max(1e-6, 1 - low)  # where on the crown: a pine is widest below, an oak in the middle
                far = (1.05 - high) if kind == "pine" else 0.55 + 0.6 * math.sin(math.pi * min(1, 0.15 + high * 0.75)) if kind != "birch" else 0.9 - 0.45 * high
                out = aside(d, angle * (1 - 0.35 * high if kind != "pine" else 1) if level == 3 else 42 + chance.uniform(-8, 12), turn)
                size = h * reach * far * chance.uniform(0.82, 1.12) if level == 3 else length * 0.52 * chance.uniform(0.75, 1.15)
                grow(p - d * length / steps * chance.random(), out, size, min(thick[-1] * 0.62, size * 0.035 + 0.004 * h / 7), level - 1, 0.10 if kind != "pine" else 0.05)
        limbs.append((line, thick, level))
        if level <= 1:
            twigs.append((line, level))

    base = Vector((0, 0, 0))
    if kind == "bush":
        for k in range(5):
            grow(base, aside(up, chance.uniform(8, 40), k * 1.26 + chance.random()), h * stem, h * girth, 2, 0.12)
    else:
        grow(base, up, h * stem, h * girth, 3, {"pine": 0.012, "birch": 0.03, "palm": 0.035}.get(kind, 0.055))
    verts, faces, wrap, thin, girth = [], [], [], [], max(t[0] for _, t, _ in limbs)
    for line, thick, level in limbs:
        n, start, run = (14, 9, 6, 5)[3 - level], len(verts), 0.0
        if level == 3:  # the foot of the trunk is wider
            line, thick = [line[0], line[0].lerp(line[1], 0.18), line[0].lerp(line[1], 0.5), *line[1:]], [thick[0] * 1.55, thick[0] * 1.16, thick[0], *thick[1:]]
        side = (line[1] - line[0]).orthogonal().normalized()
        for i, (p, r) in enumerate(zip(line, thick)):
            d = (line[min(i + 1, len(line) - 1)] - line[max(i - 1, 0)]).normalized()
            side = (side - d * side.dot(d)).normalized()
            other = d.cross(side)
            run += (p - line[i - 1]).length if i else 0.0
            for k in range(n):
                a = 2 * math.pi * k / n
                rough = 1 + 0.16 * math.sin(3 * a + 1.3) * (i == 0 and level == 3)
                verts.append(tuple(p + (side * math.cos(a) + other * math.sin(a)) * r * rough))
                thin.append(min(1.0, r / girth))
            if i:
                for k in range(n):
                    a, b = start + (i - 1) * n, start + i * n
                    faces.append([a + k, a + (k + 1) % n, b + (k + 1) % n, b + k])
                    was = run - (p - line[i - 1]).length
                    wrap += [(girth * 6.28 * k / n, was, 0.0), (girth * 6.28 * (k + 1) / n, was, 0.0), (girth * 6.28 * (k + 1) / n, run, 0.0), (girth * 6.28 * k / n, run, 0.0)]
        faces.append(list(range(len(verts) - n, len(verts))))
        wrap += [(0.0, run, 0.0)] * n
    wood = _mesh("Wood", verts, faces, wrap, [0.0] * len(verts), girth * 6.28)
    wood.data.attributes.new("thin", "FLOAT", "POINT").data.foreach_set("value", thin)
    material(brown, roughness=0.9, obj=wood)
    surface(wood, "bark", color=brown, scale=girth * 5.5)
    if kind == "birch":
        layer(wood, "scratches", girth * 2.4, 0, color="#2f2b27", turn=90)
        layer(wood, "patches", girth * 1.5, 0, color="#3b3631", amount=0.3)
    group = bpy.data.objects.new("Tree", None)
    scene.collection.objects.link(group)
    wood.parent = group
    group.location = location
    crown = _leaves(np, kind, chance, twigs, limbs, h, int(count * leaves), long * h, wide, color or green, seed, bare)
    if crown is not None:
        crown.parent = group
    return group


def _leaves(np, kind, chance, twigs, limbs, h, count, long, wide, color, seed, bare=0.0):
    """All leaves of a tree as one thing: each folded along its middle, turned its own way, with its own green."""
    if count < 1:
        return None
    luck = np.random.default_rng(seed)
    if kind == "palm":  # fronds: an arched rib with narrow leaves on both sides
        line, thick, _ = limbs[-1]
        top, at, ahead, side = np.array(line[-1]), [], [], []
        for f in range(count):
            turn, lift = f * 2.4, math.radians(75 - 95 * (f / count) + chance.uniform(-8, 8))
            out, p, d = np.array((math.cos(turn), math.sin(turn), 0.0)), top.copy(), lift
            for k in range(34):
                d -= 0.055 + 0.02 * k / 34
                rib = out * math.cos(d) + np.array((0, 0, math.sin(d)))
                p = p + rib * h * 0.0125
                across = np.cross(rib, (0, 0, 1.0))
                across /= max(1e-6, np.linalg.norm(across))
                size = math.sin(math.pi * min(1, (k + 4) / 37)) ** 0.6
                for s in (-1, 1):
                    at.append(p)
                    ahead.append((rib * 0.55 + across * s - np.array((0, 0, 0.35))) * size)
                    side.append(np.cross(across, rib))
        at, ahead, up = np.array(at), np.array(ahead), np.array(side)
        size = np.linalg.norm(ahead, axis=1) * long * 0.42 / 1.2
        width = np.full(len(at), 0.012 * h / 7) * (0.6 + size / max(1e-9, size.max()))
    else:
        a = np.array([[tuple(l[i]) for i in range(len(l) - 1)] for l, _ in twigs]).reshape(-1, 3)
        b = np.array([[tuple(l[i + 1]) for i in range(len(l) - 1)] for l, _ in twigs]).reshape(-1, 3)
        weight = np.linalg.norm(b - a, axis=1) * np.array([1.0 if level == 0 else 0.45 for l, level in twigs for _ in range(len(l) - 1)])
        if bare > 0:  # the wind takes them bough by bough, and what is left stands in clumps
            waves, turn = luck.normal(size=(9, 3)), luck.random(9) * 6.28
            waves *= (6.28 / (h * luck.uniform(0.07, 0.22, 9)) / np.linalg.norm(waves, axis=1))[:, None]
            still = np.cos((a + b) / 2 @ waves.T + turn).sum(1)
            weight = weight * np.clip((still - np.quantile(still, min(0.97, bare))) * 1.6, 0.0, 1.0) + weight * 0.02
        pick = luck.choice(len(a), count, p=weight / weight.sum())
        rib = (b - a)[pick]
        rib /= np.linalg.norm(rib, axis=1)[:, None] + 1e-9
        out = luck.normal(size=(count, 3))
        out -= rib * (out * rib).sum(1)[:, None]
        out /= np.linalg.norm(out, axis=1)[:, None] + 1e-9
        at = a[pick] + (b - a)[pick] * luck.random(count)[:, None] + out * long * (0.03 if kind == "pine" else 0.35) * luck.random(count)[:, None]
        ahead = out * 0.9 + rib * 0.7 + np.array((0, 0, -0.25 if kind != "pine" else 0.15)) + luck.normal(size=(count, 3)) * (0.35 if kind != "pine" else 0.1)
        up = np.array((0, 0, 1.0)) + luck.normal(size=(count, 3)) * 0.45
        size = long * luck.uniform(0.65, 1.25, count)
        width = size * wide
    return _leaf_blades(at, ahead, up, size, width, luck.random(len(at)), color)


def _leaf_blades(at, ahead, up, size, width, tone, color, old=(2.1, 1.45, 1.1), young=(0.5, 0.5, 0.5)):
    """Leaves as one thing: where each hangs, which way it points, its upper side, how long and wide it is, and a number (0 to 1) for its own colour.
    old: how much more red, green and blue the palest have, young: how much of them the darkest have."""
    import numpy as np

    ahead = ahead / (np.linalg.norm(ahead, axis=1)[:, None] + 1e-9)
    side = np.cross(ahead, up)
    side /= np.linalg.norm(side, axis=1)[:, None] + 1e-9
    up = np.cross(side, ahead)
    n, x, w = len(at), size[:, None], width[:, None] / 2
    # Six points: where it hangs, two on each side, and the tip, which bends down.
    spots = np.stack([at, at + ahead * x * 0.32 + side * w * 0.92 + up * w * 0.35, at + ahead * x * 0.68 + side * w * 0.72 + up * w * 0.2 - up * x * 0.05, at + ahead * x - up * x * 0.18,
                      at + ahead * x * 0.68 - side * w * 0.72 + up * w * 0.2 - up * x * 0.05, at + ahead * x * 0.32 - side * w * 0.92 + up * w * 0.35], 1).reshape(-1, 3)
    faces = (np.arange(n)[:, None, None] * 6 + np.array([[0, 1, 2, 3], [0, 3, 4, 5]])[None]).reshape(-1, 4)
    me = bpy.data.meshes.new("Leaves")
    me.from_pydata([], [], [])
    me.vertices.add(len(spots))
    me.vertices.foreach_set("co", spots.astype(np.float32).ravel())
    me.loops.add(faces.size)
    me.loops.foreach_set("vertex_index", faces.ravel().astype(np.int32))
    me.polygons.add(len(faces))
    me.polygons.foreach_set("loop_start", (np.arange(len(faces)) * 4).astype(np.int32))
    me.update(calc_edges=True)
    me.attributes.new("tone", "FLOAT", "POINT").data.foreach_set("value", np.repeat(tone, 6).astype(np.float32))
    me["leaves"] = True
    obj = bpy.data.objects.new("Leaves", me)
    scene.collection.objects.link(obj)
    m = material(color, roughness=0.45, obj=obj)
    g = _Nodes(m.node_tree)
    s = next(n for n in m.node_tree.nodes if n.type == "BSDF_PRINCIPLED")
    c = rgb(color) if isinstance(color, str) else (tuple(color) + (1.0,))[:4]
    t = g.out(g.node("Attribute", attribute_type="GEOMETRY", attribute_name="tone"), "Fac")
    pale = tuple(min(1.0, v) for v in (c[0] * old[0] + 0.03, c[1] * old[1] + 0.02, c[2] * old[2])) + (1.0,)
    paint = g.blend(tuple(v * w for v, w in zip(c[:3], young)) + (1.0,), g.blend(c, pale, g.step(t, 0.6, 1.0)), g.step(t, 0.0, 0.55))
    g.put(s.inputs["Base Color"], paint)
    through = g.node("BsdfTranslucent")  # light shines through a leaf
    g.put(through.inputs["Color"], g.vector("MULTIPLY", paint, (1.5, 1.6, 0.6)))
    mix = g.node("MixShader")
    mix.inputs[0].default_value = 0.38
    end = next(n for n in m.node_tree.nodes if n.type == "OUTPUT_MATERIAL")
    m.node_tree.links.new(s.outputs[0], mix.inputs[1])
    m.node_tree.links.new(through.outputs[0], mix.inputs[2])
    m.node_tree.links.new(mix.outputs[0], end.inputs["Surface"])
    return obj


_SKIES = {  # colours: straight up, at the horizon, the ground, then the sun: its colour, how strong its glow is
    "sky": ("#3f78c4", "#cfe0ee", "#8a8378", "#fff4dc", 6.0),
    "overcast": ("#b9c0c8", "#dfe3e6", "#77746e", "#ffffff", 0.6),
    "sunset": ("#39558c", "#f2a766", "#5b4a44", "#ff9a4a", 14.0),
    "night": ("#070b18", "#1a2338", "#0b0c10", "#b9cdf5", 0.5),
}


def surroundings(kind="studio", strength=1.0, seen=None, sun=(-35, 40), clouds=0.0):
    """Light from all around, and something for shiny things to mirror. kind: 'studio', 'sky', 'overcast', 'sunset' or 'night'.
    seen: one flat colour behind everything instead. sun: where it is, in degrees: to the side (0 is behind the camera) and up."""
    kind = {"day": "sky", "daylight": "sky", "sunny": "sky", "clear": "sky", "cloudy": "overcast", "grey": "overcast", "dusk": "sunset", "dawn": "sunset", "sunrise": "sunset", "evening": "sunset", "moonlight": "night", "indoor": "studio", "room": "studio"}.get(kind.lower(), kind.lower())
    if kind != "studio" and kind not in _SKIES:
        raise ValueError("surroundings() knows studio, %s, not %r" % (", ".join(sorted(_SKIES)), kind))
    tree = scene.world.node_tree
    if tree is None:
        scene.world.use_nodes = True
        tree = scene.world.node_tree
    seen = _behind(tree, seen)
    g = _Nodes(tree)
    way = g.vector("NORMALIZE", g.out(g.node("TexCoord"), "Generated"))
    x, y, z = g.xyz(way)
    c = lambda v: rgb(v)
    if kind == "studio":
        color = g.blend(c("#5a5c60"), c("#aeb4bd"), g.step(z, -0.25, 0.9))
        for (a, b), wide, tall, power, tint in (((-55, 42), 0.55, 0.42, 9.0, "#fff6ea"), ((75, 25), 0.22, 0.75, 6.0, "#e6efff"), ((165, 35), 0.75, 0.20, 5.0, "#ffffff"), ((0, 88), 0.9, 0.35, 2.5, "#ffffff")):
            to = _toward(a, b)
            right = to.cross(Vector((0, 0, 1))).normalized()
            up = right.cross(to)
            ahead = g.vector("DOT_PRODUCT", way, tuple(to))
            u = g.math("ABSOLUTE", g.vector("DOT_PRODUCT", way, tuple(right)) / g.math("MAXIMUM", ahead, 0.02))
            v = g.math("ABSOLUTE", g.vector("DOT_PRODUCT", way, tuple(up)) / g.math("MAXIMUM", ahead, 0.02))
            box = g.step(u, wide + 0.05, wide - 0.05) * g.step(v, tall + 0.05, tall - 0.05) * g.math("GREATER_THAN", ahead, 0.02)
            color = g.vector("ADD", color, g.shade(c(tint)[:3], box * power))
    else:
        top, low, ground, tint, glow = _SKIES[kind]
        color = g.blend(c(low), c(top), g.math("MAXIMUM", z, 0) ** 0.55)
        if clouds > 0:
            over = g.math("MAXIMUM", z, 0.03) + 0.06
            puffs = g.noise(g.join(x / over, y / over, 0.0), 0.9, 7, 0.55, 0.2)
            m = g.step(puffs, 0.72 - 0.42 * clouds, 0.90 - 0.42 * clouds) * g.step(z, 0.0, 0.12)
            lit = g.step(puffs, 0.9, 0.5)
            color = g.blend(color, g.blend(c("#8f99a6" if kind != "sunset" else "#8a5f63"), c("#ffffff" if kind != "sunset" else "#ffd2a0"), lit), m)
        near = g.math("MAXIMUM", g.vector("DOT_PRODUCT", way, tuple(_toward(*sun))), 0)
        color = g.vector("ADD", color, g.shade(c(tint)[:3], near ** 350 * glow * 4 + near ** 10 * glow * 0.05))
        color = g.blend(color, c(ground), g.step(z, 0.0, -0.05))
    return _around(g, tree, color, strength, seen)


def _behind(tree, seen=None):
    """Empties the world. Gives the flat colour that is seen behind everything, when background() said one before."""
    flat = next((n for n in tree.nodes if n.type == "BACKGROUND" and n.name != "Around"), None)
    if seen is None and flat is not None and scene.world.get("flat"):
        seen = tuple(flat.inputs[0].default_value)
    tree.nodes.clear()
    return seen


def _around(g, tree, color, strength, seen):
    """Light from all around, with one flat colour in view instead of it when `seen` says so."""
    around = g.node("Background", {"Color": color, "Strength": strength})
    around.name = "Around"
    end = g.node("OutputWorld")
    if seen is None:
        tree.links.new(around.outputs[0], end.inputs[0])
        return around
    plain = g.node("Background", {"Color": rgb(seen) if isinstance(seen, str) else (tuple(seen) + (1.0,))[:4], "Strength": 1.0})
    plain.name = "Seen"
    mix = tree.nodes.new("ShaderNodeMixShader")
    tree.links.new(g.out(g.node("LightPath"), "Is Camera Ray").out, mix.inputs[0])
    tree.links.new(around.outputs[0], mix.inputs[1])
    tree.links.new(plain.outputs[0], mix.inputs[2])
    tree.links.new(mix.outputs[0], end.inputs[0])
    return around


def _toward(side, up):
    a, b = math.radians(side), math.radians(up)
    return Vector((math.sin(a) * math.cos(b), -math.cos(a) * math.cos(b), math.sin(b)))
