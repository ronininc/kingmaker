# Layers of real polygons, written as code. shape() makes a form out of even four-sided faces, layer() puts one more size
# of detail on it, and the renderer cuts the form into pieces about one pixel wide and moves each of them. So a wall has
# bricks that stand out, the bricks have chips, the chips have grain, and nothing is a picture stuck on a flat side.
# Runs after helpers.py, in the same space.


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
        self.size, self.seed, self.stack = size, seed, stack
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


def _blocks(g, at, high, joint, shift=0.5, soft=0.05, wobble=0.0, split=0):
    """Rows of blocks: how much of a block is here (0 in the joint), one number for each block, and how far its edge is."""
    u, v = at.u, at.v
    if wobble:
        x, y, _ = g.xyz(g.noise(at.p, 3.0, 2, out="Color"))
        u, v = u + (x - 0.5) * wobble, v + (y - 0.5) * wobble
    rows = v / high
    row = g.math("FLOOR", rows)
    if shift == "any":
        u = u + g.chance(g.join(row, at.side, 3.3))
    elif shift:
        u = u + g.math("FLOORED_MODULO", row, 2) * shift
    col = g.math("FLOOR", u)
    fu, fv = u - col, rows - row
    name = g.math("FLOORED_MODULO", col, at.around) if at.around else col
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
    "grain": (_grain, 0.25, 0, 0.18, False),
    "pebbles": (_pebbles, 0.32, 0.5, 0.30, False),
    "cobbles": (_cobbles, 0.22, 0.45, 0.60, False),
    "pits": (_pits, 0.20, 0, 0.45, False),
    "bricks": (_bricks, 0.05, 0.40, 0.25, False),
    "tiles": (_tiles, 0.02, 0.10, 0.20, False),
    "slabs": (_slabs, 0.03, 0.28, 0.35, False),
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
}
_stacks = {}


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
        self.around = float(obj.data.get("around", 0.0))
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
            g.put(d.inputs["Height"], self.height - self.deep * 0.5)
            g.tree.links.new(d.outputs[0], self.end.inputs["Displacement"])


def layer(obj, pattern, size=None, depth=None, color=None, amount=0.5, roughness=None, metallic=None, glow=None, turn=0, seed=0):
    """One more layer of real polygons on an object, from big to small, on top of the layers it has.
    size: how wide one brick, stone, crack or grain is. depth: how far it stands out. color: of the pattern itself.
    amount: for rust, moss, snow, dust, chips and wear, how much is covered (0 to 1)."""
    name = _known(pattern, _PATTERNS)
    if name is None:
        raise ValueError("layer() knows %s, not %r" % (", ".join(sorted(_PATTERNS)), pattern))
    if isinstance(obj, str):
        obj = bpy.data.objects[obj]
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
    "concrete": ("#9b9a95", 0.90, 0, [("lumps", 0.5, {"deep": 0.02}), ("patches", 0.35, {"color": 0.80}), ("pits", 0.030, {"deep": 0.12}), ("cracks", 0.55, {"deep": 0.010}), ("grain", 0.010, {}), ("streaks", 0.2, {"color": 0.72})]),
    "plaster": ("#d8d0c2", 0.93, 0, [("lumps", 0.35, {"deep": 0.03}), ("lumps", 0.09, {"deep": 0.05}), ("cracks", 0.6, {"deep": 0.006}), ("grain", 0.012, {})]),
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
    "tiles": ("#cfcac0", 0.80, 0, [("tiles", 0.25, {"color": "#5b8a94", "roughness": 0.10}), ("lumps", 0.10, {"deep": 0.006}), ("dust", 0.3, {"amount": 0.12})]),
    "shingles": ("#3a322c", 0.90, 0, [("shingles", 0.20, {"color": "#6b4f3e"}), ("wood", 0.12, {"color": "#4c372a"}), ("cracks", 0.12, {"deep": 0.02}), ("moss", 0.25, {"amount": 0.25}), ("grain", 0.010, {})]),
    "carbon": ("#17181b", 0.30, 0, [("weave", 0.035, {"deep": 0.06, "color": 3.2})]),
    "asphalt": ("#4a4a4b", 0.93, 0, [("lumps", 0.8, {"deep": 0.02}), ("cobbles", 0.022, {"color": "#5e5e5f", "deep": 0.18}), ("cracks", 0.5, {"deep": 0.02}), ("patches", 0.5, {"color": 0.75})]),
}


# Everyday words for the same things.
_ALSO = {
    "adobe": "clay", "aluminium": "metal", "aluminum": "metal", "beach": "sand", "bronze": "copper", "boards": "planks", "canvas": "cloth",
    "ceramic": "gloss", "chrome": "metal", "cobblestone": "cobbles", "cotton": "cloth", "dirt": "soil", "earth": "soil", "enamel": "gloss",
    "fabric": "cloth", "floorboards": "planks", "glaze": "gloss", "glossy": "gloss", "iron": "metal", "lacquer": "gloss", "limestone": "stone",
    "linen": "cloth", "mud": "soil", "ocean": "water", "orange": "peel", "paint": "gloss", "painted": "painted metal", "parquet": "planks",
    "pavement": "slabs", "pebbles": "gravel", "plank": "planks", "porcelain": "gloss", "road": "asphalt", "roof": "shingles", "roofing": "shingles",
    "rust": "rusty metal", "rusted": "rusty metal", "rusty": "rusty metal", "rusted metal": "rusty metal", "sandstone": "stone", "sea": "water", "silver": "metal",
    "slate": "slabs", "steel": "metal", "stucco": "plaster", "tar": "asphalt", "tarmac": "asphalt", "terracotta": "clay", "tile": "tiles",
    "timber": "wood", "tin": "metal", "tree bark": "bark", "wool": "cloth", "wooden": "wood", "wool fabric": "cloth",
}


def _known(name, words):
    """The word here for what was said: 'bricks' is brick, 'steel' is metal, 'old brick wall' is brick. None when it is none of them."""
    said = str(name).lower().replace("_", " ").replace("-", " ").strip()
    singly = said.split()
    for n in [said, *singly[::-1]]:
        for k in (n, _ALSO.get(n), n[:-1] if n.endswith("s") else n + "s", n[:-2] if n.endswith("es") else None):
            if k in words:
                return k
    return None


def surface(obj, name, color=None, scale=None, seed=0, turn=0):
    """Makes an object of something real, with all its layers: surface(wall, 'brick'). color: another main colour.
    scale: the size, in units, over which the whole pattern is laid out. A bigger number makes bigger bricks.
    turn: the whole pattern turned, in degrees: 90 stands the rows of bricks upright."""
    kind = _known(name, _SURFACES)
    if kind is None:
        raise ValueError("surface() knows %s, not %r" % (", ".join(sorted(_SURFACES)), name))
    if isinstance(obj, str):
        obj = bpy.data.objects[obj]
    base, rough, metal, layers = _SURFACES[kind]
    first = next((k for k in ("bricks", "cobbles", "slabs", "tiles", "shingles") if layers and any(l[0] == k and "color" in l[2] for l in layers)), None)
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
    span = float(scale or _span(obj))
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


def _mesh(name, verts, faces, wrap=None, edge=None, around=0.0, wide=False):
    """An object out of points and faces, keeping on every point where it was, so layers know their place."""
    me = bpy.data.meshes.new(name)
    me.from_pydata([tuple(v) for v in verts], [], faces)
    me.polygons.foreach_set("use_smooth", [True] * len(me.polygons))
    me.update()
    obj = bpy.data.objects.new(name, me)
    scene.collection.objects.link(obj)
    _store(me, wrap, edge, around, wide)
    return obj


def _store(me, wrap=None, edge=None, around=0.0, wide=False):
    n = len(me.vertices)
    spots = [0.0] * (3 * n)
    me.vertices.foreach_get("co", spots)
    out = [c for v in me.vertices for c in v.normal]
    low = [min(spots[i::3]) for i in range(3)]
    high = [max(spots[i::3]) for i in range(3)]
    if wrap is None:  # laid out from the side each face looks to
        wrap = []
        for f in me.polygons:
            a = max(range(3), key=lambda i: abs(f.normal[i]))
            x, y = ((1, 2), (0, 2), (0, 1))[a]
            for v in f.vertices:
                p = me.vertices[v].co
                wrap.append((p[x], p[y], float(a)))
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


def _ready(obj):
    """Gets an object ready for layers: its size kept in its points, and cut finer the closer the camera is."""
    if obj.type != "MESH":
        raise ValueError("layer() and surface() work on objects made of polygons, not on a %s" % obj.type.lower())
    if tuple(round(s, 5) for s in obj.scale) != (1, 1, 1):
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
        _store(new, wrap, edge, around)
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


def lathe(points, location=(0, 0, 0), color=None, turn=(0, 0, 0), bevel=None, name="Lathe", **look):
    """A round thing turned from its outline: [(how wide from the middle, how high), ...] from the bottom to the top.
    Bottles, cups, columns, wheels, lamps, chess pieces."""
    pts = [Vector((float(r), float(z))) for r, z in points]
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
    obj = _mesh(name, verts, faces, wrap, edge, around, wide)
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


def outline(points, thick=0.2, location=(0, 0, 0), color=None, turn=(0, 0, 0), puff=0.0, holes=(), name="Outline", **look):
    """A flat form cut from its outline, facing the camera: [(right, up), ...]. thick: how deep it goes back.
    puff: 0 flat like a sign, 1 round like a cushion. holes: more outlines, cut out. Leaves, letters, logos, gears, fish."""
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


def blob(balls, location=(0, 0, 0), color=None, turn=(0, 0, 0), soft=14, parts=90, name="Blob", **look):
    """One soft body out of balls that melt together: [(x, y, z, radius), ...]. Animals, people, fruit, clouds, clay."""
    verts, faces = [], []
    for x, y, z, r in balls:
        v, f, *_ = _box(2 * r, 2 * r, 2 * r, k=5, ball=True)
        faces += [[i + len(verts) for i in q] for q in f]
        verts += [(a + x, b + y, c + z) for a, b, c in v]
    me = bpy.data.meshes.new(name)
    me.from_pydata(verts, [], faces)
    obj = bpy.data.objects.new(name, me)
    scene.collection.objects.link(obj)
    bpy.context.view_layer.update()
    return _dress(_even(obj, parts, soft), location, turn, color, look)


def cut(obj, other, how="DIFFERENCE", soft=1):
    """Takes one object out of another: a window, a hole, a bite. how: 'DIFFERENCE', 'UNION' or 'INTERSECT'. Do it before layers."""
    for o in (obj, other):
        o.modifiers.clear()
    m = obj.modifiers.new("Cut", "BOOLEAN")
    m.operation, m.object, m.solver = how.upper(), other, "EXACT"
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
    bpy.data.objects.remove(other)
    return fine(obj)


def scatter(what, count=40, around=(0, 0, 0), spread=4.0, size=(0.6, 1.3), on=None, seed=1, sink=0.15, tilt=12):
    """Many copies of an object, each turned and sized a little differently: stones on the ground, leaves, bolts.
    around and spread: a round patch of flat ground. on: put them on the upper sides of this object instead."""
    chance = random.Random(seed)
    high = max(what.data["size"]) if "size" in what.data else max(what.dimensions)
    spots = []
    if on is not None:
        bpy.context.view_layer.update()
        turned = on.matrix_basis
        sides = [(f, (turned.to_3x3() @ f.normal).normalized()) for f in on.data.polygons]
        sides = [(f, n) for f, n in sides if n.z > 0.35]
        for f, n in chance.choices(sides, weights=[f.area for f, _ in sides], k=count) if sides else []:
            a, b, c = (on.data.vertices[v].co for v in list(f.vertices)[:3])
            s, t = chance.random(), chance.random()
            spots.append((turned @ (a + (b - a) * s + (c - b) * t), n))
    else:
        for _ in range(count):
            r, t = spread * math.sqrt(chance.random()), chance.uniform(0, 2 * math.pi)
            spots.append((Vector(around) + Vector((r * math.cos(t), r * math.sin(t), 0)), Vector((0, 0, 1))))
    out = []
    for k, (p, n) in enumerate(spots):
        o = what if k == 0 else what.copy()
        if k:
            scene.collection.objects.link(o)
        s = chance.uniform(*size) if isinstance(size, (list, tuple)) else float(size)
        lean = Euler([math.radians(chance.gauss(0, tilt)) for _ in range(2)] + [chance.uniform(0, 2 * math.pi)])
        o.rotation_euler = (n.to_track_quat("Z", "Y").to_matrix() @ lean.to_matrix()).to_euler()
        o.scale = (s, s, s)
        o.location = p + n * high * s * (0.5 - sink) * (what.data["size"][2] / high if "size" in what.data else 1)
        out.append(o)
    return out


def grass(around=(0, 0, 0), spread=4.0, count=9000, height=0.35, color="#5f7f2a", on=None, seed=1, wind=0.25):
    """Real blades of grass, each bent its own way, on a round patch of ground or on the upper sides of an object."""
    chance = random.Random(seed)
    spots = []
    if on is not None:
        bpy.context.view_layer.update()
        turned = on.matrix_basis
        sides = [f for f in on.data.polygons if (turned.to_3x3() @ f.normal).normalized().z > 0.5]
        for f in chance.choices(sides, weights=[f.area for f in sides], k=count) if sides else []:
            a, b, c = (on.data.vertices[v].co for v in list(f.vertices)[:3])
            spots.append(turned @ (a + (b - a) * chance.random() + (c - b) * chance.random()))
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
