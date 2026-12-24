# Cars with a body like a real one: one smooth skin that mirrors the street in long clean lines, with windows cut into it, chrome
# laid around them, gaps where doors and lids end, seats inside and road dust low down. Runs after parts.py, in the same space.
# A car looks towards -y and stands on z = 0.


def _lacquer(color="#0c0d10", flakes=0.0, dust=0.35):
    """Car paint: colour under clear lacquer, with fine scratches around every light, metal flakes if wanted, and road dust that
    lies on what looks up and sticks low on the sides. dust: 0 fresh from the wash to 1. In the rain drops stand on it. The mark
    'rusty' on its points says where rust eats through."""
    m = material(color, roughness=0.30, metallic=min(1.0, flakes * 0.75))
    g = _Nodes(m.node_tree)
    s = next(n for n in m.node_tree.nodes if n.type == "BSDF_PRINCIPLED").inputs
    at = g.out(g.node("TexCoord"), "Object")
    x, y, z = g.xyz(at)
    up = g.xyz(g.out(g.node("NewGeometry"), "Normal"))[2]
    big, mid, tiny = g.noise(at, 1.6, 4, 0.6), g.noise(at, 14.0, 4, 0.62), g.noise(at, 90.0, 2, 0.6)
    run = g.noise(g.join(x * 9, y * 9, z * 0.7), 1.0, 3, 0.6)
    wet = g.node("Value")
    wet.name = "Wet"
    wet.outputs[0].default_value = _WET[0]
    w = g.out(wet, "Value")
    lies = (g.step(z, 0.95, 0.22) * 0.85 + g.step(up, 0.35, 1.0) * 0.36 + 0.10) * g.line(big * 0.55 + run * 0.25 + mid * 0.2, 0.34, 0.62, 0.15, 1.15)
    d = g.math("MINIMUM", lies * dust * 1.25 * (1 - w * 0.45), 0.88)
    c = g.shade(rgb(color)[:3], g.line(big, 0.3, 0.7, 0.94, 1.05))
    if flakes:
        _, spark = g.cells(at, 620.0, out=("Distance", "Color"))
        c = g.shade(c, g.line(g.xyz(spark)[0], 0, 1, 1 - flakes * 0.35, 1 + flakes * 0.55))
        way = g.vector("ADD", g.out(g.node("NewGeometry"), "Normal"), g.shade(g.vector("SUBTRACT", spark, (0.5, 0.5, 0.5)), 0.16 * flakes))
        g.put(s["Normal"], g.vector("NORMALIZE", way))
    c = g.vector("MULTIPLY", c, g.vector("ADD", g.stored("tint"), (1.0, 1.0, 1.0)))
    c = g.blend(c, g.shade(rgb("#5f594f")[:3], g.line(mid, 0.3, 0.7, 0.70, 1.15)), d)
    rusty = g.out(g.node("Attribute", attribute_type="GEOMETRY", attribute_name="rusty"), "Fac")
    eaten = g.step(mid * 0.55 + big * 0.30 + tiny * 0.15 + rusty * 0.26, 0.665, 0.700) * g.step(rusty, 0.0, 0.05)
    c = g.blend(g.blend(c, rgb("#6b3a1e"), g.step(mid * 0.6 + big * 0.3 + rusty * 0.28, 0.60, 0.72) * rusty * 0.5), g.blend(rgb("#74401f"), rgb("#2c160c"), g.step(tiny * 0.6 + mid * 0.4, 0.42, 0.60)), eaten)
    g.put(s["Base Color"], c)
    g.put(s["Roughness"], g.between(g.between(0.30, 0.86, d), 0.92, eaten))
    if not flakes:
        g.put(s["Specular IOR Level"], 0.04)  # only the lacquer shines, so black stays black
    g.put(s["Coat Weight"], (1 - d * 0.92) * (1 - eaten))
    g.put(s["Coat Roughness"], g.line(big, 0.3, 0.7, 0.018, 0.045) + d * 0.35)
    swirl = g.noise(g.join(x * 260, y * 19, z * 260), 1.0, 1) + g.noise(g.join(x * 23, y * 210, z * 190), 1.0, 1)
    bead, one = g.cells(at, 105.0, out=("Distance", "Color"))  # drops that stand on the paint
    some = g.xyz(one)
    drop = g.step(bead, some[0] * 0.42 + 0.02, 0.0) * g.math("GREATER_THAN", some[1], 0.52) * w
    g.put(s["Coat Normal"], g.out(g.node("Bump", {"Height": swirl * (0.020 + 0.03 * dust) + drop * 2.2, "Strength": 1.0, "Distance": 0.002}), "Normal"))
    m["plain"] = True
    return m


def _rust_on(v, spots, seed=1):
    """How far rust came, 0 to 1, near some places: [(x or None, y, z, how far around), ...]."""
    out = np.zeros(len(v))
    for x, y, z, r in spots:
        q = np.hypot(v[:, 1] - y, v[:, 2] - z) if x is None else np.sqrt((v[:, 0] - x) ** 2 + (v[:, 1] - y) ** 2 + (v[:, 2] - z) ** 2)
        out = np.maximum(out, np.clip(1.15 - q / r, 0, 1))
    return np.clip(out * (0.75 + 0.6 * _wild(v, 3.0, 2, seed)), 0, 1)


def _steel_wheel(p, at, r, wide, side, rim="paint #9a9c9a", hub=True):
    """A plain wheel: tread in blocks, a pressed steel rim with holes, nuts, a cap and a valve. side: 1 or -1, its outside."""
    p.here(at, (0, side * 90, 0))
    w, k = wide / 2, 0.64
    p.round([(r * k, -w * 0.86), (r * 0.80, -w), (r * 0.93, -w * 0.94), (r * 0.985, -w * 0.78), (r * 0.985, w * 0.78), (r * 0.93, w * 0.94), (r * 0.80, w), (r * (k + 0.03), w * 0.94), (r * k, w * 0.84)], (0, 0, 0), "rubber", None, 56)
    p.round([(r * 0.872, w * 0.982), (r * 0.86, w * 1.004), (r * 0.845, w * 0.990)], (0, 0, 0), "rubber", None, 56, open=True)
    n = 54
    for i in range(n):  # the tread
        a = i * math.tau / n
        for t, off in ((-0.60, 0.0), (-0.20, 0.5), (0.20, 0.0), (0.60, 0.5)):
            q = a + off * math.tau / n
            p.box((r * 0.992 * math.cos(q), r * 0.992 * math.sin(q), w * t), (0.018, r * math.tau / n * 0.74, w * 0.34), "rubber", (0, 0, math.degrees(q)), 0.002)
    p.round([(r * k, w * 0.80), (r * (k + 0.02), w * 0.92), (r * (k + 0.005), w * 0.97), (r * (k - 0.03), w * 0.84), (r * (k - 0.055), w * 0.40), (r * 0.50, w * 0.34), (r * 0.42, w * 0.44), (r * 0.30, w * 0.50), (r * 0.20, w * 0.42), (r * 0.16, w * 0.42)], (0, 0, 0), rim, None, 48, open=True)
    for i in range(10):  # holes, then nuts
        a = i * math.tau / 10
        p.round([(r * 0.052, 0), (0, 0.001)], (r * 0.515 * math.cos(a), r * 0.515 * math.sin(a), w * 0.375), "black", None, 12)
    p.bolts([(r * 0.235 * math.cos(a), r * 0.235 * math.sin(a), w * 0.47) for a in np.arange(5) * math.tau / 5], 0.011, "zinc", (0, 0, 0))
    if hub:
        p.round([(r * 0.155, w * 0.40), (r * 0.150, w * 0.66), (r * 0.11, w * 0.74), (0, w * 0.76)], (0, 0, 0), "plastic #2a2c2e", None, 24)
    p.rod((r * 0.56, 0, w * 0.5), (r * 0.60, 0, w * 0.98), 0.0035, "rubber", 5)
    return p.back()


def _panes_cut(p, b, looks, paint, rusty=None, tint=None):
    """Puts a body into a thing with some of its faces in other looks: looks = [(which faces, look), ...]."""
    first, rest = p.n, ~np.any([w for w, _ in looks], 0)
    p.add(b.v, b.f[rest], paint, True, rusty=rusty, tint=tint)
    for which, look in looks:
        if look not in p.names:
            p.names.append(look)
        p.sides(b.f[which], look, True, first)
    return p


@_part("van", "delivery van", "truck", "minibus", "small truck")
def _van(p, color=None, words=None, lights=True, power=60, windows=None, load=None, dust=0.8, rust=0.85):
    """A delivery van of about 1990, 4.6 m long, that looks towards -y: a short nose, sliding doors, a big rear door, worn by work.
    windows: behind the front doors too. load: things on a rack on its roof. dust and rust: 0 to 1."""
    luck = p.chance
    color = color or luck.choice(["#b9b8b0", "#c3c0b4", "#31495a", "#7a3a30", "#56614f"])
    windows = luck.random() < 0.5 if windows is None else windows
    load = luck.random() < 0.6 if load is None else load
    paint, dark = _paint_of_car(color, 0.0, dust), "plastic #1d1f21"
    front, rear, r = -1.36, 1.30, 0.325
    spots = [(-2.30, 0.60, 0.86, 0.46), (-2.27, 0.74, 0.96, 0.38), (-2.18, 0.83, 1.05, 0.33), (-2.02, 0.875, 1.12, 0.30), (-1.82, 0.89, 1.20, 0.285), (-1.62, 0.895, 1.42, 0.28), (-1.30, 0.90, 1.76, 0.275), (-1.10, 0.90, 1.895, 0.27), (-0.85, 0.90, 1.955, 0.27), (0.0, 0.90, 1.985, 0.27), (1.2, 0.90, 1.985, 0.275), (2.0, 0.90, 1.965, 0.29), (2.20, 0.888, 1.945, 0.31), (2.29, 0.86, 1.915, 0.34), (2.32, 0.82, 1.87, 0.40)]

    def form(x, y, z):
        lean = 1 - 0.105 * np.clip((z - 1.06) / 0.90, 0, 1.1) ** 1.15 - 0.012 * np.exp(-((z - 0.80) / 0.012) ** 2)
        d = _hull(x / lean, y, z, spots, 6.5)
        d = _flow_together(d, _hull(x, y, z, [(-1.86, 0.86, 0.66, 0.30), (-1.36, 0.925, 0.70, 0.30), (-0.90, 0.86, 0.66, 0.30)], 4), 0.05)
        for at in (front, rear):
            d = _carve(d, np.maximum(np.hypot(y - at, z - r) - 0.385, 0.62 - x), 0.016)
        return d
    b = _Body(form, (-0.98, -2.40, 0.20), (0.98, 2.42, 2.06), 0.022)
    mid, way = b.v[b.f].mean(1), b.way[b.f].mean(1)
    door = _rounded([(-1.60, 1.16), (-1.14, 1.72), (-0.60, 1.78), (-0.60, 1.16)], 0.06)
    more = [_rounded([(-0.46, 1.16), (-0.46, 1.78), (0.62, 1.79), (0.62, 1.16)], 0.07), _rounded([(0.80, 1.16), (0.80, 1.79), (1.90, 1.77), (1.94, 1.16)], 0.08)] if windows else []
    ahead = _rounded([(-0.74, 1.20), (-0.64, 1.80), (0.64, 1.80), (0.74, 1.20)], 0.09)
    back = _rounded([(-0.66, 1.18), (-0.60, 1.78), (0.60, 1.78), (0.66, 1.18)], 0.09)
    side = np.abs(way[:, 0]) > 0.6
    glass = (side & np.any([_within(mid[:, 1:], q) for q in [door, *more]], 0)) | ((way[:, 1] < -0.2) & (mid[:, 1] < -0.6) & _within(mid[:, [0, 2]], ahead)) | ((way[:, 1] > 0.5) & _within(mid[:, [0, 2]], back))
    seed = luck.randrange(99)
    eaten = rust * _rust_on(b.v, [(None, front + 0.36, 0.40, 0.30), (None, front - 0.36, 0.40, 0.24), (None, rear - 0.36, 0.40, 0.34), (None, rear + 0.36, 0.40, 0.30), (None, 0.0, 0.30, 0.16), (None, -0.4, 0.30, 0.16), (None, 0.5, 0.30, 0.16), (None, 2.30, 0.62, 0.22), (0.3, 2.30, 1.12, 0.10), (None, -2.2, 0.7, 0.10)], seed)
    _panes_cut(p, b, [(glass, "glass #8f9f9c 0.62")], paint, eaten, 0.05 * _wild(b.v, 1.1, 2, seed))
    for s in (-1, 1):
        for ring in [door, *more]:
            p.tube(b.on(_dense(ring, 0.03, True), 0, s * 1.3, -s, 0.001), 0.013, "rubber", 6, True)
        gaps = [[(-0.56, 1.88), (-0.53, 1.10), (-0.53, 0.44), (-0.58, 0.36), (-0.92, 0.36), (-1.02, 0.56), (-1.12, 0.70), (-1.36, 0.755), (-1.62, 0.72), (-1.70, 0.90), (-1.70, 1.10), (-1.18, 1.80), (-1.02, 1.88), (-0.56, 1.88)], [(-0.50, 1.88), (-0.50, 0.36), (0.72, 0.36), (0.72, 1.88), (-0.50, 1.88)], [(-1.86, 1.12), (-1.80, 0.72)]]
        for line in gaps:
            p.tube(b.on(_dense(line, 0.03), 0, s * 1.3, -s, -0.004), 0.0062, "black", 5)
        p.box((s * 0.905, 1.42, 1.065), (0.012, 1.40, 0.030), dark, edge=0.004)  # the rail of the sliding door
        q = b.on(_dense([(-0.98, 0.665), (0.92, 0.665)], 0.05), 0, s * 1.3, -s, 0.002)
        _swept(p, q, np.tile([s * 1.0, 0, 0], (len(q), 1)), [(0, -0.032), (0.012, -0.026), (0.014, 0.0), (0.012, 0.026), (0, 0.032)][:: s], dark)
        for y in (-0.68, -0.30):  # handles
            q = b.on([(y - 0.06, 1.02), (y + 0.06, 1.02)], 0, s * 1.3, -s, 0.0)
            p.box((q[0] + q[1]) / 2 + (s * 0.004, 0, 0), (0.010, 0.17, 0.055), "black", None, 0.002).box((q[0] + q[1]) / 2 + (s * 0.020, 0, 0.006), (0.018, 0.15, 0.026), dark, edge=0.006)
        for at in (front, rear):  # black lips and flaps
            a = np.radians(np.linspace(2, 178, 34))
            p.tube(b.on(np.stack([at + 0.392 * np.cos(a), r + 0.392 * np.sin(a)], 1), 0, s * 1.3, -s, 0.001), 0.010, dark, 6)
            p.box((s * 0.80, at + 0.41, 0.24), (0.20, 0.010, 0.22), "rubber", (4, 0, 0), 0.002)
        # mirrors on two arms
        q = b.on([(-1.52, 1.19)], 0, s * 1.3, -s)[0]
        p.bent([q, q + (s * 0.10, -0.05, 0.03), q + (s * 0.13, -0.05, 0.10)], 0.011, dark, 7, 0.03).box(q + (s * 0.15, -0.055, 0.19), (0.13, 0.055, 0.25), dark, (0, 0, s * 6), 0.022).box(q + (s * 0.15, -0.024, 0.19), (0.108, 0.004, 0.22), "mirror", (0, 0, s * 6), 0.001)
        # lamps: in front with an indicator, behind tall ones in three parts
        t = b.on([(s * 0.66, 0.80)], 1, -2.95, 1)[0]
        p.here((t[0], t[1] + 0.012, 0.80), (0, 0, s * 9))
        p.box((0, 0.03, 0), (0.27, 0.09, 0.19), "chrome", edge=0.02).round([(0.074, 0.015), (0.066, 0.004), (0, -0.012)][::-1], (0, -0.018, 0), "mirror", _F, 24, open=True)
        p.box((0, -0.022, 0), (0.262, 0.010, 0.182), "glass #dfe6e6 0.86", edge=0.004).frame((0, -0.018, 0), (0.285, 0.205), 0.014, 0.03, dark)
        p.round([(0.050, 0), (0.044, 0.010), (0, 0.016)], (0, -0.012, 0), "glow #ffedcf %g" % (34 if lights else 0.15), _F, 22)
        p.back()
        t = b.on([(s * 0.835, 0.82)], 1, -2.95, 1)
        if len(t):
            p.box(t[0] + (0, 0.02, 0), (0.07, 0.07, 0.17), "glow #ff8a1a %g" % (1.6 if lights else 0.25), (0, 0, s * 38), 0.012)
        for z, h, tone, on in ((1.20, 0.20, "#c8181c", 7.0), (1.045, 0.10, "#d97a1a", 0.7), (0.945, 0.09, "#c9c4b8", 0.6)):
            t = b.on([(s * 0.79, z)], 1, 2.95, -1)[0]
            p.box(t + (0, 0.004, 0), (0.115, 0.045, h - 0.006), "glow %s %g" % (tone, on if lights else on * 0.08), (0, 0, s * -6), 0.010)
            for k in range(int(h / 0.022)):
                p.box(t + (0, 0.028, -h / 2 + 0.012 + k * 0.022), (0.105, 0.004, 0.003), "black", (0, 0, s * -6), 0.0005)
        p.tube(b.on(_dense([(s * 0.715, 0.885), (s * 0.715, 1.315), (s * 0.86, 1.315)], 0.03), 1, 2.95, -1, 0.002), 0.006, "rubber", 5)
        p.tube(b.on(_dense([(-1.12, 1.90), (0.4, 1.925), (2.12, 1.90)], 0.05), 0, s * 1.3, -s, 0.006), 0.010, paint, 6)  # the gutter
    for ring, start, w in ((back, 2.95, -1), (ahead, -2.95, 1)):
        p.tube(b.on(_dense(ring, 0.03, True), 1, start, w, 0.001), 0.015, "rubber", 6, True)
    # the rear: a door that opens upwards, its handle, the plate under a lamp, a wiper, bumper with a step, a pipe
    p.tube(b.on(_dense(_rounded([(-0.70, 0.66), (-0.72, 1.16), (-0.66, 1.88), (0.66, 1.88), (0.72, 1.16), (0.70, 0.66)], 0.05), 0.03, True), 1, 2.95, -1, -0.004), 0.0062, "black", 5, True)
    y1 = b.on([(0.0, 0.96)], 1, 2.95, -1)[0][1]
    p.box((0, y1 + 0.004, 1.075), (0.52, 0.030, 0.052), dark, edge=0.008).box((0, y1 + 0.018, 1.052), (0.16, 0.020, 0.020), "black", edge=0.003)
    for s in (-1, 1):
        p.box((s * 0.18, y1 + 0.012, 1.052), (0.05, 0.02, 0.014), "glow #ffe9c4 %g" % (3 if lights else 0.1), edge=0.003)
    plate = "%d%s %d %d" % (luck.randint(1, 9), luck.choice("KLMNRSTV"), luck.randint(10, 99), luck.randint(10, 99))
    for y, z, t in ((y1 + 0.012, 0.93, 180), (-2.436, 0.515, 0)):
        p.here((0, y, z), (3 if t else 0, 0, t)).box((0, 0, 0), (0.36, 0.008, 0.155), "sign #c9c6ba", edge=0.005).frame((0, -0.004, 0), (0.375, 0.17), 0.012, 0.010, dark)
        _letters(p, plate, (0, -0.0052, -0.012), 0.072, "sign #1f3a2c", "heavy", 0.31, thick=0.001)
        _letters(p, luck.choice(["NORTH QUAY", "OLD TOWN", "HARBOUR"]), (0, -0.0052, 0.055), 0.020, "sign #1f3a2c", "narrow", 0.2)
        p.back()
    q = b.on([(0.0, 1.20)], 1, 2.95, -1)[0]
    p.round([(0.024, 0), (0.022, 0.018), (0, 0.022)], q, dark, (-90, 0, 0), 14)
    line = b.on([(0.0, 1.20), (0.26, 1.30)], 1, 2.95, -1, 0.016)
    p.tube(line, 0.005, dark, 5).tube(b.on([(0.05, 1.275), (0.47, 1.335)], 1, 2.95, -1, 0.012), 0.006, "rubber", 5)
    bar = [(-0.90, 1.98), (-0.905, 2.22), (-0.86, 2.36), (-0.60, 2.40), (0.60, 2.40), (0.86, 2.36), (0.905, 2.22), (0.90, 1.98)]
    for end, line, z, tall in ((1, bar, 0.50, 0.105), (-1, [(x, -y - 0.01) for x, y in bar], 0.50, 0.125)):
        line = _bend_through(line, 6)
        d = np.gradient(line, axis=0)
        d /= np.hypot(*d.T)[:, None]
        out = np.stack([d[:, 1], -d[:, 0], 0 * d[:, 0]], 1)
        out *= np.where((out[:, 0] * line[:, 0] + out[:, 1] * line[:, 1])[:, None] > 0, 1, -1)
        sec = [(-0.14, -tall), (-0.02, -tall), (0.012, -tall * 0.7), (0.020, 0.0), (0.012, tall * 0.7), (-0.02, tall), (-0.14, tall)]
        first = p.n
        _swept(p, np.column_stack([line, np.full(len(line), z)]), out, sec if end > 0 else sec[::-1], dark)
        p.marks.append(("soot", first, np.clip(0.25 + 0.5 * _wild(np.concatenate(p.verts[-1:]), 5.0, 2, 3), 0, 0.7)[:, None]))
    p.box((0, 2.40, 0.612), (1.1, 0.06, 0.008), "zinc", edge=0.002).bent([(0.42, 1.9, 0.27), (0.42, 2.36, 0.27), (0.42, 2.42, 0.25)], 0.024, "rust", 12)
    for s in (-1, 1):
        p.box((s * 0.66, 2.422, 0.50), (0.12, 0.006, 0.035), "gloss #8a1418", edge=0.002)
    # the nose: a black grille between the lamps, slots in the bumper, a lid with its gap, wipers
    y0 = b.on([(0.0, 0.80)], 1, -2.95, 1)[0][1]
    p.box((0, y0 - 0.004, 0.80), (1.02, 0.030, 0.175), dark, edge=0.010)
    for i in range(5):
        p.box((0, y0 - 0.021, 0.735 + i * 0.033), (0.98, 0.010, 0.010), "black", edge=0.002)
    p.tube(b.on(_dense([(-0.80, 1.02), (0.80, 1.02)], 0.04), 1, -2.95, 1, -0.003), 0.0055, "black", 5)
    for i in range(4):
        p.box((0, -2.432, 0.412 + i * 0.03), (0.30 if i > 0 else 0.66, 0.006, 0.012), "black", None, 0.001)
    for x0, x1 in ((-0.52, -0.02), (0.08, 0.60)):
        p.tube(b.on(_dense([(x0, 1.205), (x1, 1.275)], 0.05), 1, -2.95, 1, 0.014), 0.0055, "rubber", 5)
    # inside: seats, wheel, a wall behind the driver
    p.box((0, 0.0, 0.42), (1.6, 3.9, 0.04), "rubber").box((0, -1.62, 1.08), (1.50, 0.34, 0.20), dark, edge=0.05).box((0, -0.36, 1.10), (1.62, 0.03, 1.25), "paint #4a4d4c", edge=0.004)
    for x in (-0.42, 0.42):
        p.box((x, -0.74, 0.86), (0.54, 0.50, 0.16), "cloth #2f3336", edge=0.05).box((x, -0.50, 1.20), (0.50, 0.13, 0.62), "cloth #2f3336", (-9, 0, 0), 0.05).box((x, -0.46, 1.60), (0.24, 0.09, 0.15), "cloth #2f3336", (-9, 0, 0), 0.03)
    p.here((-0.42, -1.33, 1.17), (62, 0, 0)).hoop((0, 0, 0), 0.19, 0.012, dark, "z", 30, 7).box((0, 0, -0.01), (0.34, 0.05, 0.015), dark, edge=0.005).back()
    for i in range(3 if windows else 0):  # parcels behind the side windows
        p.box((luck.uniform(-0.4, 0.4), 0.2 + i * 0.7, 0.85), (0.7, 0.55, luck.uniform(0.6, 1.0)), "paper #8a6c42", (0, 0, luck.uniform(-6, 6)), 0.004)
    # what is painted on it, and what people stuck on it
    words = words or luck.choice(["NIGHT CARGO", "OLD TOWN MOVERS", "SOBA EXPRESS", "K-LINE PARCELS", "東洋運送"])
    ink = luck.choice(["#8f2620", "#1f3a5a", "#23262a"]) if sum(rgb(color)[:3]) > 0.9 else luck.choice(["#cfc8b4", "#c79a2b"])
    for s in (-1, 1):
        z = 0.86 if windows else 1.36
        at = b.on([(0.92 if windows else 1.28, z)], 0, s * 1.3, -s, 0.0)[0]
        lean = 0.0 if windows else -6.5
        p.here((at[0] + s * 0.004, at[1], z), (0, 0, 90 * s)).here((0, 0, 0), (lean, 0, 0))
        if ord(words[0]) > 999:
            p.text(words, (0, 0, 0), 0.20, "sign " + ink, 0.001, wide=1.5)
        else:
            _letters(p, words, (0, 0, 0.02), 0.17 if windows else 0.20, "sign " + ink, "heavy", 1.55, thick=0.0012)
        if not windows:
            _letters(p, "DAY AND NIGHT   CALL 55-0142", (0, 0, -0.17), 0.06, "sign " + ink, "narrow", 1.3, thick=0.0012)
            p.box((0, 0, 0.19), (1.5, 0.0016, 0.022), "sign " + ink, None, 0.0004)
        p.back().back()
    for _ in range(luck.randint(2, 5)):
        x, z = luck.choice([-1, 1]) * luck.uniform(0.25, 0.60), luck.uniform(0.78, 1.10)
        t = b.on([(x, z)], 1, 2.95, -1, 0.003)[0]
        p.here(t, (0, 0, 180)).here((0, 0, 0), (0, luck.gauss(0, 8), 0))
        _flyer(p, luck.uniform(0.07, 0.13), luck.uniform(0.05, 0.10), luck, 0.5)
        p.back().back()
    if load:
        for y in (-0.6, 0.35, 1.3):
            p.box((0, y, 2.075), (1.50, 0.035, 0.030), "zinc")
            for s in (-1, 1):
                p.box((s * 0.735, y, 2.02), (0.045, 0.06, 0.12), "zinc", edge=0.006)
        for s in (-1, 1):
            p.rod((s * 0.735, -0.85, 2.10), (s * 0.735, 1.6, 2.10), 0.014, "zinc", 8)
        z = 2.092
        p.box((-0.28, 0.45, z + 0.13), (0.62, 1.35, 0.26), "paper #8a6c42", (0, 0, 2), 0.006).box((0.36, 0.2, z + 0.07), (0.40, 1.7, 0.14), "wood #7a5533", (0, 0, -2), 0.01)
        n, m = 26, 20
        u, v = np.meshgrid(np.linspace(-1, 1, n), np.linspace(0, 1, m))  # a tarpaulin over the parcel
        x, y = -0.28 + u.ravel() * 0.40, 0.50 + (v.ravel() - 0.5) * 1.15
        h = z + 0.268 - np.clip(np.abs(u.ravel()) - 0.80, 0, 1) * 1.1 + 0.010 * _wild(np.stack([x, y], 1), 7.0, 3, seed)
        k = (np.arange(m - 1)[:, None] * n + np.arange(n - 1)).ravel()
        p.add(np.stack([x, y, h], 1), np.stack([k, k + 1, k + n + 1, k + n], 1), "cloth " + luck.choice(["#2f4a5c", "#4f5a3a", "#6d6a5e"]), True)
        for y in (0.1, 0.9):
            p.tube([(-0.72, y, 2.09), (-0.62, y, z + 0.27), (0.04, y, z + 0.275), (0.18, y, z + 0.15), (0.56, y, z + 0.15), (0.72, y, 2.09)], 0.009, "cloth #a8582c", 6)
    for s in (-1, 1):
        for at in (front, rear):
            _steel_wheel(p, (s * 0.795, at, r), r, 0.185, s, luck.choice(["paint #8f9292", "paint #3a3c3c"]) if at == front else "paint #8f9292")
            p.round([(0.33, -0.12), (0.37, 0.0)], (s * 0.60, at, r), "black", (0, 90 * s, 0), 24, open=True)
    if lights:
        for s in (-1, 1):
            p.lamp((s * 0.66, -2.42, 0.80), power, "#ffe6c0", 0.14, 0.12, (s * 0.55, -8, 0.0)).lamp((s * 0.79, 2.44, 1.20), power * 0.14, "#ff2418", 0.10, 0.24, (s * 0.79, 6, 0.4))
            p.round([(0.42 * math.sin(math.pi * t), -0.42 * math.cos(math.pi * t)) for t in np.linspace(0, 1, 13)], (s * 0.66, -2.36, 0.80), "halo #ffe6c0 0.7", None, 22)


@_part("scooter", "motorbike", "motorcycle", "bike", "moped")
def _scooter(p, color=None, lights=True, dust=0.6, rust=0.5, box=None):
    """An old city scooter on its stand: a steel body in one sweep, a shield in front of the legs, a round lamp, a split leather
    seat, chrome that has gone dull. It looks towards +x. box: a crate or a delivery box behind the seat."""
    luck = p.chance
    color = color or luck.choice(["#8f2024", "#a8812a", "#2f4a58", "#b5b1a2", "#3d5a48"])
    box = luck.choice(["crate", "box", None]) if box is None else box
    paint, seed = _paint_of_car(color, 0.0, dust), luck.randrange(99)
    p.here((0, 0, 0), (4, 0, 90))  # built towards -y, then turned; it leans on its stand
    front, rear, r = -0.63, 0.60, 0.215

    def form(x, y, z):
        d = _egg(x, y, z, (0, 0.46, 0.45), (0.140, 0.47, 0.215))
        d = _flow_together(d, _egg(x, y, z, (0.130, 0.50, 0.385), (0.098, 0.345, 0.185)), 0.05)
        d = _flow_together(d, _egg(x, y, z, (0, 0.13, 0.42), (0.105, 0.150, 0.215)), 0.10)
        d = _flow_together(d, _hull(x, y, z, [(-0.42, 0.175, 0.292, 0.255), (-0.20, 0.200, 0.285, 0.250), (0.10, 0.180, 0.300, 0.250)], 4), 0.09)
        t = (y + 0.40 + (z - 0.27) * 0.16 - 0.55 * x * x) * 0.987  # the shield, bent around the legs
        u = (np.abs(x / 0.215) ** 3.2 + np.abs((z - 0.560) / 0.345) ** 3.2 + 1e-9) ** (1 / 3.2)
        d = _flow_together(d, np.maximum(np.abs(t) - 0.011, (u - 1) * 0.2), 0.03)
        d = _flow_together(d, np.maximum(np.hypot(x, t + 0.030) - 0.042, np.abs(z - 0.58) - 0.33), 0.04)
        d = _flow_together(d, _egg(x, y, z, (0, -0.545, 0.955), (0.092, 0.120, 0.072)), 0.03)  # the head with its lamp
        far = np.hypot(y - front, z - r)  # the front mudguard
        turn = np.arctan2(z - r, -(y - front))
        lid = np.maximum(np.abs(np.hypot(np.maximum(far - 0.215, 0), x * 0.62) - 0.050) - 0.007, np.maximum(np.abs(turn - 1.42) - 1.12, x - 0.085) * 0.2)
        d = _flow_together(d, lid, 0.02)
        d = _carve(d, np.maximum(np.hypot(y - rear, z - r) - 0.255, x - 0.070), 0.012)
        return d
    b = _Body(form, (-0.32, -0.95, 0.18), (0.32, 1.00, 1.08), 0.0115)
    eaten = rust * _rust_on(b.v, [(None, 0.05, 0.27, 0.22), (None, 0.85, 0.34, 0.24), (None, -0.40, 0.27, 0.14), (None, front, 0.44, 0.10), (0.21, -0.45, 0.55, 0.10), (-0.21, -0.46, 0.66, 0.09)], seed)
    p.add(b.v, b.f, paint, True, rusty=eaten, tint=0.06 * _wild(b.v, 2.2, 2, seed))
    edge = [(0.213 * math.copysign(abs(math.cos(t)) ** 0.62, math.cos(t)), 0.560 + 0.343 * math.copysign(abs(math.sin(t)) ** 0.62, math.sin(t))) for t in np.linspace(-0.72, math.pi + 0.72, 60)]
    p.tube([(x, -0.40 - (z - 0.27) * 0.16 + 0.55 * x * x, z) for x, z in edge], 0.0085, "chrome", 7)
    for s in (-1, 1):  # side covers with their gap and a strip of chrome
        ring = [(0.50 + 0.265 * math.cos(t), 0.405 + 0.118 * math.sin(t)) for t in np.linspace(0, math.tau, 44)[:-1]]
        p.tube(b.on(ring, 0, s * 0.6, -s, -0.002, 1.0), 0.0042, "black", 5, True)
        p.tube(b.on(_dense([(0.33, 0.425), (0.66, 0.408)], 0.02), 0, s * 0.6, -s, 0.003, 1.0), 0.0055, "chrome", 6)
        for i in range(5):
            p.tube(b.on(_dense([(0.70 + i * 0.020, 0.375), (0.712 + i * 0.020, 0.445)], 0.02), 0, s * 0.6, -s, 0.0, 1.0), 0.0042, "black", 5)
    # the floor: ribs of rubber between strips
    for i in range(7):
        x = -0.15 + i * 0.05
        p.box((x, -0.16, 0.296), (0.022, 0.40, 0.012), "rubber" if i % 2 == 0 else "steel", edge=0.004)
    # the seat, for two, split along its seam; tape on it
    seat = _Body(lambda x, y, z: _flow_together(_hull(x, y, z, [(0.00, 0.070, 0.705, 0.640), (0.05, 0.108, 0.738, 0.625), (0.26, 0.138, 0.752, 0.618), (0.44, 0.134, 0.756, 0.620), (0.52, 0.136, 0.786, 0.625), (0.74, 0.138, 0.800, 0.640), (0.86, 0.112, 0.792, 0.665), (0.90, 0.070, 0.775, 0.690)], 3.2), _egg(x, y, z, (0, 0.62, 0.745), (0.125, 0.22, 0.062)), 0.03), (-0.18, -0.04, 0.58), (0.18, 0.94, 0.84), 0.012)
    p.add(seat.v, seat.f, "cloth #1f1c1b", True, tint=0.35 * np.clip(_wild(seat.v, 9.0, 3, seed) - 0.15, 0, 1), soot=np.clip(0.3 * _wild(seat.v, 4.0, 2, seed + 1), 0, 0.4))
    p.tube(seat.on([(0.115 * math.copysign(abs(math.cos(t)) ** 0.5, math.cos(t)), 0.45 + 0.40 * math.copysign(abs(math.sin(t)) ** 0.6, math.sin(t))) for t in np.linspace(0, math.tau, 60)[:-1]], 2, 1.0, -1, 0.001, 0.6), 0.0050, "cloth #8f8a7c", 6, True)
    p.box((0.03, 0.30, 0.755), (0.10, 0.05, 0.003), "plastic #6f6d66", (0, 0, 14), 0.0008).bent([(-0.115, 0.86, 0.72), (-0.09, 0.98, 0.76), (0.09, 0.98, 0.76), (0.115, 0.86, 0.72)], 0.009, "chrome", 8, 0.04)
    # lamps, bars, grips, levers, mirrors, a round clock for speed
    y = b.on([(0.0, 0.955)], 1, -1.4, 1, 0, 1.2)[0][1]
    p.round([(0.066, 0), (0.070, 0.012), (0.064, 0.022), (0.056, 0.018)], (0, y + 0.012, 0.955), "chrome", _F, 28, open=True).round([(0.060, 0.010), (0.046, 0.024), (0, 0.032)], (0, y + 0.012, 0.955), "jar #ffe9c8 %g" % (16 if lights else 0.4), _F, 28)
    p.round([(0.040, 0), (0.042, 0.006), (0.036, 0.010), (0, 0.010)], (0, -0.505, 1.012), "chrome", (24, 0, 0), 22).round([(0.034, 0.0105), (0, 0.011)], (0, -0.505, 1.012), "paper #1a1b1d", (24, 0, 0), 22)
    p.bent([(-0.34, -0.40, 1.005), (-0.20, -0.47, 0.985), (0, -0.53, 0.965), (0.20, -0.47, 0.985), (0.34, -0.40, 1.005)], 0.0125, "chrome", 10, 0.08)
    for s in (-1, 1):
        a = np.array([s * 0.225, -0.459, 0.988])
        e = np.array([s * 0.345, -0.397, 1.006])
        p.tube([a + (e - a) * t for t in np.linspace(0, 1, 15)], [0.0175 if i % 2 else 0.0162 for i in range(15)], "rubber", 12).tube(_bend_through(np.array([(s * 0.205, -0.49, 0.985), (s * 0.24, -0.515, 0.985), (s * 0.33, -0.462, 0.990)]), 5), 0.0055, "steel", 6)
        p.tube(_bend_through(np.array([(s * 0.19, -0.475, 0.995), (s * 0.235, -0.49, 1.10), (s * 0.285, -0.455, 1.215)]), 6), 0.0048, "chrome", 6)
        p.round([(0.0, -0.012), (0.045, -0.006), (0.056, 0.004), (0.054, 0.010), (0, 0.011)], (s * 0.292, -0.452, 1.262), "chrome", (-94, 0, s * 8), 26).round([(0.050, 0.0114), (0, 0.0118)], (s * 0.292, -0.452, 1.262), "mirror", (-94, 0, s * 8), 26)
        p.tube(_bend_through(np.array([(s * 0.16, -0.48, 0.975), (s * 0.13, -0.54, 0.86), (s * 0.035, -0.47, 0.74)]), 6), 0.0045, "rubber", 6)
        t = b.on([(s * 0.10, 0.60)], 1, 1.5, -1, 0, 1.2)
        q = (s * 0.150, 0.865, 0.495)
        p.rod((s * 0.08, 0.82, 0.49), q, 0.006, "chrome", 6).round([(0, -0.024), (0.022, -0.018), (0.027, 0.0), (0.022, 0.018), (0, 0.024)], q, "gloss #c9741c", _F, 16)
    q = b.on([(0.0, 0.51)], 1, 1.5, -1, 0, 1.2)[0]
    p.box(q + (0, 0.006, 0), (0.095, 0.05, 0.062), "chrome", edge=0.014).box(q + (0, 0.022, 0), (0.080, 0.036, 0.048), "glow #ff2418 %g" % (7 if lights else 0.3), edge=0.012)
    p.here((0, q[1] + 0.055, 0.385), (14, 0, 180)).box((0, 0, 0), (0.17, 0.004, 0.115), "sign #c9c6ba", edge=0.002)
    _letters(p, "%d%s" % (luck.randint(10, 99), luck.choice("ABKLM")), (0, -0.0026, 0.025), 0.040, "sign #1f3a5a", "heavy", 0.14)
    _letters(p, "%d %d" % (luck.randint(10, 99), luck.randint(10, 99)), (0, -0.0026, -0.027), 0.034, "sign #1f3a5a", "heavy", 0.14)
    p.back().box((0, q[1] + 0.03, 0.44), (0.05, 0.06, 0.06), "dark", edge=0.004)
    # wheels, fork, engine, silencer, stand
    for y in (front, rear):
        _steel_wheel(p, (-0.0, y, r), r, 0.092, 1, "paint #8f918e", True)
        _steel_wheel(p, (-0.0, y, r), r, 0.090, -1, "paint #8f918e", True)
    for s in (-1, 1):
        p.tube([(s * 0.062, front, r), (s * 0.060, front + 0.06, r + 0.14), (s * 0.030, front + 0.13, r + 0.30)], 0.015, "steel", 8)
        p.round([(0.022, 0), (0.024, 0.006), (0, 0.014)], (s * 0.066, front, r), "zinc", (0, s * 90, 0), 12)
    p.box((0.095, 0.48, 0.235), (0.10, 0.36, 0.15), "zinc", edge=0.03).round([(0.085, 0), (0.090, 0.012), (0.078, 0.040), (0, 0.045)], (0.13, 0.60, 0.235), "zinc", (0, 90, 0), 26)
    for i in range(7):
        p.box((0.150, 0.32 + i * 0.022, 0.235), (0.012, 0.008, 0.13), "zinc", edge=0.001)
    p.bent([(-0.06, 0.30, 0.20), (-0.115, 0.36, 0.17), (-0.13, 0.52, 0.17)], 0.013, "rust", 9, 0.05).round([(0.0, 0), (0.030, 0.004), (0.046, 0.05), (0.048, 0.30), (0.034, 0.36), (0.012, 0.37), (0.012, 0.42)], (-0.135, 0.50, 0.175), "chrome", (-94, 0, 0), 24)
    p.tube([(-0.10, 0.10, 0.24), (-0.16, 0.13, 0.02), (-0.20, 0.14, 0.012)], 0.010, "steel", 7).tube([(0.10, 0.10, 0.24), (0.16, 0.13, 0.02), (0.20, 0.14, 0.012)], 0.010, "steel", 7).rod((-0.10, 0.10, 0.23), (0.10, 0.10, 0.23), 0.010, "steel", 7)
    p.tube([(0.10, 0.42, 0.20), (0.17, 0.36, 0.20), (0.175, 0.24, 0.245)], 0.007, "steel", 6).box((0.185, 0.235, 0.25), (0.05, 0.025, 0.018), "rubber", edge=0.005)
    for x in (-0.03, 0.03):  # cables that go down behind the shield
        p.tube(_bend_through(np.array([(x * 2.2, -0.50, 0.90), (x * 1.6, -0.415, 0.78), (x, -0.375, 0.50), (x, -0.345, 0.29)]), 6), 0.0045, "rubber", 5)
    if box == "crate":
        p.here((0, 0.80, 0.785), (0, 0, 90), 0.78)
        _KIT["crates"](p, 1, luck.choice(["#2f5f94", "#8f3a2c", "#3a7a4e"]))
        p.back()
        for x in (-0.12, 0.12):
            p.tube([(x, 0.62, 0.775), (x, 0.64, 1.015), (x * 0.3, 0.80, 1.03), (x, 0.96, 1.015), (x, 0.98, 0.76)], 0.005, "cloth #a8582c", 5)
    elif box == "box":
        tone = luck.choice(["#8f2a26", "#2d4a5c", "#a8812a"])
        p.box((0, 0.84, 0.985), (0.40, 0.40, 0.38), "plastic " + tone, edge=0.030).box((0, 0.84, 1.07), (0.412, 0.412, 0.018), "plastic #1f2022", edge=0.004).box((0, 1.043, 1.07), (0.06, 0.012, 0.05), "steel", edge=0.004)
        for t in (90, -90, 180):
            p.here((0, 0.84, 0.965), (0, 0, t))
            _letters(p, luck.choice(["HOT SOUP", "NOODLES", "RICE BOX"]), (0, -0.2025, 0.0), 0.060, "sign #d2cab4", "heavy", 0.32)
            p.back()
    for _ in range(3):  # stickers on the shield
        x, z = luck.uniform(-0.14, 0.14), luck.uniform(0.42, 0.80)
        p.here((x, -0.40 - (z - 0.27) * 0.16 + 0.55 * x * x - 0.0135, z), (-9, luck.gauss(0, 10), 0))
        _flyer(p, luck.uniform(0.05, 0.08), luck.uniform(0.04, 0.07), luck, 0.6)
        p.back()
    if lights:
        p.lamp((0, -0.80, 0.955), 14, "#ffe6c0", 0.08, 0.08, (0, -6, 0.3)).lamp((0, 1.06, 0.56), 3, "#ff2418", 0.06, 0.05, (0, 4, 0.3))
    p.back()


def _paint_of_car(color, flakes=0.0, dust=0.35):
    name = "carpaint %s %g %g" % (color, flakes, dust)
    if name not in _looks:
        _looks[name] = _lacquer(color, flakes, dust)
        _looks[name].name = name
    return name


# Forms that melt into each other: each of these says for many places how far they are from a surface, less than 0 inside -------
def _flow_together(a, b, k=0.08):
    """Two forms as one, with a soft hollow of about k where they meet."""
    h = np.maximum(k - np.abs(a - b), 0) / k
    return np.minimum(a, b) - h * h * k * 0.25


def _carve(a, b, k=0.01):
    """One form with another taken out of it."""
    return -_flow_together(-a, b, k)


def _egg(x, y, z, at, r):
    q = [(x - at[0]) / r[0], (y - at[1]) / r[1], (z - at[2]) / r[2]]
    k0 = np.sqrt(q[0] ** 2 + q[1] ** 2 + q[2] ** 2)
    k1 = np.sqrt((q[0] / r[0]) ** 2 + (q[1] / r[1]) ** 2 + (q[2] / r[2]) ** 2)
    return k0 * (k0 - 1) / np.maximum(k1, 1e-6)


def _soft_line(y, spots):
    """A soft line through (y, value, value, ...): for every y the values there. It never swings past its spots."""
    q = np.array(spots, float)
    t, v = q[:, 0], q[:, 1:]
    d = np.diff(v, axis=0) / np.diff(t)[:, None]
    m = np.vstack([d[:1], np.where(d[1:] * d[:-1] > 0, 2 * d[1:] * d[:-1] / np.where(np.abs(d[1:] + d[:-1]) > 1e-9, d[1:] + d[:-1], 1), 0), d[-1:]])
    i = np.clip(np.searchsorted(t, y) - 1, 0, len(t) - 2)
    h = np.diff(t)[i]
    s = np.clip((y - t[i]) / h, 0, 1)
    a, b, c, e = 2 * s ** 3 - 3 * s ** 2 + 1, s ** 3 - 2 * s ** 2 + s, -2 * s ** 3 + 3 * s ** 2, s ** 3 - s ** 2
    return [a * v[i, k] + b * h * m[i, k] + c * v[i + 1, k] + e * h * m[i + 1, k] for k in range(v.shape[1])]


def _hull(x, y, z, spots, p=3.0, off=0.0, floor=None):
    """A long body from its outlines: [(y, half as wide, top, foot), ...], with the section of a rounded box. p: how boxy."""
    a, top, low = _soft_line(y, spots)
    c, b = (top + low) / 2, np.maximum((top - low) / 2, 0.004)
    a = np.maximum(a, 0.004)
    u, v = np.abs(x - off) / a, np.abs(z - c) / b
    r = (u ** p + v ** p + 1e-12) ** (1 / p)
    d = (r - 1) * np.minimum(a, b)
    y0, y1 = spots[0][0], spots[-1][0]
    return np.maximum(d, np.maximum(y0 - y, y - y1))


class _Body:
    """A skin from a form that is the same on its left and on its right. form(x, y, z) is called with x from 0 on."""

    def __init__(self, form, low, high, cell=0.02):
        self.form = lambda x, y, z: form(np.abs(x), y, z)
        n = [int(math.ceil((high[k] - low[k]) / cell)) + 1 for k in range(3)]
        n[0] = int(math.ceil(high[0] / cell)) + 2
        x, y, z = (np.arange(n[0]) - 0.5) * cell, low[1] + np.arange(n[1]) * cell, low[2] + np.arange(n[2]) * cell
        block = np.empty(n, np.float32)
        for k in range(0, n[1], 48):  # in slices, so it needs little memory
            gx, gy, gz = np.meshgrid(x, y[k : k + 48], z, indexing="ij")
            block[:, k : k + 48] = form(np.abs(gx), gy, gz)
        v, f = _skin(np.concatenate([block[1:][::-1], block[1:]]), (-(n[0] - 1.5) * cell, low[1], low[2]), cell)
        for _ in range(3):  # onto the surface itself
            d, w = self.slope(v)
            v = v - w * np.clip(d, -cell, cell)[:, None]
        self.v, self.f = v, f
        self.way = self.slope(v)[1]

    def slope(self, v, e=0.002):
        d = self.form(*v.T)
        w = np.stack([(self.form(*(v + e * np.eye(3)[k]).T) - self.form(*(v - e * np.eye(3)[k]).T)) / (2 * e) for k in range(3)], 1)
        long = np.linalg.norm(w, axis=1, keepdims=True)
        return d / np.maximum(long[:, 0], 0.2), w / np.maximum(long, 1e-6)

    def on(self, spots, axis, start, way, lift=0.0, far=2.4):
        """The places where lines along one axis, from `start` in the direction `way`, first meet the skin. spots: the other two.
        Lines that miss it are left out."""
        q = np.array(spots, float)
        n, t = len(q), np.linspace(0, far, 260)
        full = np.empty((n, len(t), 3))
        others = [k for k in range(3) if k != axis]
        full[:, :, others[0]], full[:, :, others[1]], full[:, :, axis] = q[:, :1], q[:, 1:2], start + way * t
        d = self.form(*full.reshape(-1, 3).T).reshape(n, -1)
        met = (d < 0).any(1)
        if not met.any():
            raise ValueError("None of these lines meets the car.")
        q, d = q[met], d[met]
        n, hit = len(q), np.argmax(d < 0, axis=1)
        a, b = t[np.maximum(hit - 1, 0)], t[hit]
        for _ in range(18):
            m = (a + b) / 2
            p = np.empty((n, 3))
            p[:, others[0]], p[:, others[1]], p[:, axis] = q[:, 0], q[:, 1], start + way * m
            inside = self.form(*p.T) < 0
            a, b = np.where(inside, a, m), np.where(inside, m, b)
        return p + self.slope(p)[1] * lift


def _within(q, ring):
    """Which of the places lie inside an outline."""
    r = np.array(ring, float)
    a, b = r, np.roll(r, -1, 0)
    out = np.zeros(len(q), bool)
    for (x0, y0), (x1, y1) in zip(a, b):
        cross = ((y0 > q[:, 1]) != (y1 > q[:, 1]))
        if cross.any():
            out ^= cross & (q[:, 0] < (x1 - x0) * (q[:, 1] - y0) / (y1 - y0 if abs(y1 - y0) > 1e-12 else 1e-12) + x0)
    return out


def _rounded(ring, r=0.06, n=5):
    """An outline whose corners are round."""
    p, out = [np.array(q, float) for q in ring], []
    for a, b, c in zip(p[-1:] + p[:-1], p, p[1:] + p[:1]):
        one, two = a - b, c - b
        cut = min(r, np.linalg.norm(one) * 0.48, np.linalg.norm(two) * 0.48)
        s, e = b + one / max(np.linalg.norm(one), 1e-9) * cut, b + two / max(np.linalg.norm(two), 1e-9) * cut
        out += [s * (1 - t) ** 2 + b * 2 * t * (1 - t) + e * t * t for t in np.linspace(0, 1, n)]
    return np.array(out)


def _dense(line, step=0.03, closed=False):
    q = np.array(line, float)
    q = np.vstack([q, q[:1]]) if closed else q
    far = np.concatenate([[0], np.cumsum(np.linalg.norm(np.diff(q, axis=0), axis=1))])
    t = np.linspace(0, far[-1], max(3, int(far[-1] / step) + 1))
    t = t[:-1] if closed else t
    return np.stack([np.interp(t, far, q[:, k]) for k in range(q.shape[1])], 1)


def _swept(p, path, out, section, look, closed=False):
    """A section [(out, up), ...] drawn along a path. out: for every spot of the path the direction away from the car."""
    path, out, s = np.array(path, float), np.array(out, float), np.array(section, float)
    n, m = len(path), len(s)
    v = path[:, None] + out[:, None] * s[None, :, :1] + np.array([0, 0, 1.0]) * s[None, :, 1:2]
    i, j = np.meshgrid(np.arange(n - 1), np.arange(m - 1), indexing="ij")
    i, j = i.ravel(), j.ravel()
    p.add(v.reshape(-1, 3), np.stack([i * m + j, (i + 1) * m + j, (i + 1) * m + j + 1, i * m + j + 1], 1), look, True)
    return p


def _cap_wheel(p, at, r, wide, side, paint="paint #1a1a1c", white=False):
    """A wheel of the fifties: a high tyre, a painted rim and a chrome cap that is a little bent. side: 1 or -1, its outside."""
    p.here(at, (0, side * 90, 0))
    w = wide / 2
    p.round([(r * 0.62, -w * 0.9), (r * 0.80, -w), (r * 0.93, -w * 0.90), (r * 0.99, -w * 0.62), (r, -w * 0.3), (r, w * 0.3), (r * 0.99, w * 0.62), (r * 0.93, w * 0.90), (r * 0.80, w), (r * 0.66, w * 0.93), (r * 0.62, w * 0.80)], (0, 0, 0), "rubber", None, 64)
    for k in (-0.42, -0.14, 0.14, 0.42):
        p.hoop((0, 0, w * k), r * 0.9965, 0.0055, "black", "z", 64, 5)
    for i in range(72):
        a = i * math.tau / 72
        p.box((r * 0.985 * math.cos(a), r * 0.985 * math.sin(a), w * 0.72 * (-1) ** i), (0.020, 0.006, wide * 0.16), "rubber", (0, 0, math.degrees(a)), 0.002)
    if white:
        p.round([(r * 0.925, w * 0.915), (r * 0.80, w * 1.012), (r * 0.68, w * 0.955)][::-1], (0, 0, 0), "rubber #b9b4a6", None, 64, open=True)
    p.round([(r * 0.62, w * 0.75), (r * 0.655, w * 0.93), (r * 0.64, w * 0.97), (r * 0.60, w * 0.80), (r * 0.52, w * 0.62), (r * 0.40, w * 0.66)], (0, 0, 0), paint, None, 48, open=True)
    p.round([(r * 0.47, w * 0.60), (r * 0.475, w * 0.76), (r * 0.44, w * 0.86), (r * 0.36, w * 0.90), (r * 0.30, w * 0.88), (r * 0.24, w * 0.98), (r * 0.12, w * 1.05), (0, w * 1.07)], (0, 0, 0), "chrome", None, 48)
    return p.back()


@_part("old car", "old sedan", "vintage car", "car of the fifties", "classic car")
def _old_car(p, color="#08090c", dust=0.30, lights=False, words="4K 71 92", inside="cloth #3a2420", flakes=0.0, white=False, wide=1.88, tall=1.70):
    """A heavy sedan of about 1950, 5.5 m long: a round boot between two small fins, a wide rear window, much chrome.
    lights: its lamps are on."""
    paint = _paint_of_car(color, flakes, dust)
    p.places.append((np.diag([wide / 2.0, 1.0, tall / 1.565]), np.zeros(3), 1.0))
    rear, front, r = 1.52, -1.70, 0.365
    long = [(-2.70, 0.46, 0.78, 0.44), (-2.64, 0.70, 0.88, 0.39), (-2.46, 0.87, 0.97, 0.34), (-2.05, 0.955, 1.02, 0.29), (-1.2, 0.985, 1.03, 0.265), (-0.3, 0.995, 1.00, 0.255), (0.6, 0.995, 0.985, 0.255), (1.4, 0.995, 0.975, 0.27), (2.0, 0.97, 0.955, 0.30), (2.40, 0.905, 0.92, 0.36), (2.60, 0.80, 0.87, 0.42), (2.68, 0.60, 0.79, 0.48)]
    hood = [(-2.66, 0.26, 0.88, 0.6), (-2.52, 0.46, 0.99, 0.6), (-2.1, 0.58, 1.09, 0.6), (-1.5, 0.65, 1.155, 0.6), (-0.95, 0.70, 1.18, 0.6), (-0.55, 0.70, 1.12, 0.6)]
    boot = [(0.80, 0.60, 1.09, 0.6), (1.15, 0.70, 1.175, 0.6), (1.55, 0.735, 1.205, 0.6), (1.95, 0.74, 1.19, 0.6), (2.25, 0.72, 1.125, 0.58), (2.46, 0.68, 1.01, 0.56), (2.60, 0.61, 0.86, 0.52), (2.70, 0.48, 0.71, 0.50)]
    room = [(-1.02, 0.56, 1.10, 0.62), (-0.80, 0.63, 1.24, 0.62), (-0.52, 0.665, 1.42, 0.62), (-0.18, 0.68, 1.535, 0.62), (0.25, 0.68, 1.565, 0.62), (0.62, 0.665, 1.53, 0.62), (0.95, 0.63, 1.42, 0.62), (1.22, 0.575, 1.255, 0.62), (1.42, 0.50, 1.09, 0.62)]
    fin = [(1.45, 0.012, 0.95, 0.76), (1.85, 0.050, 0.99, 0.76), (2.25, 0.078, 1.025, 0.76), (2.52, 0.088, 1.045, 0.76), (2.66, 0.082, 1.04, 0.78), (2.72, 0.058, 1.00, 0.82)]

    def form(x, y, z):
        d = _hull(x, y, z, long, 3.6)
        d = _flow_together(d, _egg(x, y, z, (0.80, 1.72, 0.78), (0.222, 1.02, 0.262)), 0.07)
        d = _flow_together(d, _egg(x, y, z, (0.76, -1.75, 0.80), (0.225, 0.98, 0.268)), 0.09)
        d = _flow_together(d, _hull(x, y, z, fin, 2.3, 0.80), 0.11)
        d = _flow_together(d, _hull(x, y, z, hood, 2.7), 0.11)
        d = _flow_together(d, _hull(x, y, z, boot, 2.5), 0.07)
        d = _flow_together(d, _hull(x, y, z, room, 2.9), 0.055)
        for at, much, up in ((rear, 0.395, 0.0), (front, 0.415, 0.01)):  # room for the wheels
            d = _carve(d, np.maximum(np.hypot(y - at, z - r - up) - much, 0.60 - x), 0.022)
        return d
    b = _Body(form, (-1.06, -2.78, 0.20), (1.06, 2.80, 1.62), 0.020)
    mid, way = b.v[b.f].mean(1), b.way[b.f].mean(1)
    side1 = _rounded([(-0.70, 1.115), (-0.44, 1.385), (-0.14, 1.462), (0.20, 1.482), (0.20, 1.115)], 0.07)
    side2 = _rounded([(0.27, 1.115), (0.27, 1.482), (0.56, 1.462), (0.86, 1.355), (1.05, 1.195), (1.03, 1.115)], 0.07)
    back = _rounded([(-0.505, 1.185), (-0.54, 1.27), (-0.47, 1.40), (0.47, 1.40), (0.54, 1.27), (0.505, 1.185)], 0.10)
    ahead = _rounded([(-0.53, 1.175), (-0.515, 1.27), (-0.42, 1.425), (0.42, 1.425), (0.515, 1.27), (0.53, 1.175)], 0.08)
    clear = ((np.abs(way[:, 0]) > 0.45) & (_within(mid[:, 1:], side1) | _within(mid[:, 1:], side2))) | ((mid[:, 1] > 0.7) & (way[:, 1] > 0.12) & _within(mid[:, [0, 2]], back)) | ((mid[:, 1] < -0.2) & (way[:, 1] < -0.12) & _within(mid[:, [0, 2]], ahead))
    p.add(b.v, b.f[~clear], paint, True)
    p.add(b.v, b.f[clear], "glass #9fb0aa 0.80", True)
    # what goes around the windows, and the lines where doors and lids end
    for s in (-1, 1):
        for ring in (side1, side2):
            p.tube(b.on(_dense(ring, 0.03, True), 0, s * 1.3, -s, 0.001), 0.0105, "chrome", 6, True)
        for line in ([(-0.76, 1.09), (-0.80, 0.80), (-0.80, 0.42), (-0.77, 0.37), (0.20, 0.37), (0.235, 0.42), (0.235, 1.09)], [(0.235, 1.09), (0.235, 1.50)], [(0.27, 0.40), (0.92, 0.40), (1.06, 0.62), (1.10, 0.86), (1.12, 1.03)]):
            p.tube(b.on(_dense(line, 0.03), 0, s * 1.3, -s, -0.0035), 0.0058, "black", 5)
        p.tube(b.on(_dense([(-2.42, 0.735), (0.95, 0.735)], 0.05), 0, s * 1.3, -s, 0.004), 0.0095, "chrome", 6)  # the long spear
        p.tube(b.on(_dense([(1.98, 0.74), (2.52, 0.76)], 0.05), 0, s * 1.3, -s, 0.004), 0.008, "chrome", 6)
        p.tube(b.on(_dense([(-0.92, 1.18), (-0.62, 1.455), (-0.20, 1.525), (0.30, 1.54), (0.72, 1.50), (1.02, 1.36), (1.22, 1.17)], 0.04), 0, s * 1.3, -s, 0.004), 0.0065, "chrome", 6)  # the gutter over the doors
        for y in (0.10, 0.86):  # handles
            q = b.on([(y - 0.09, 0.985), (y + 0.09, 0.985)], 0, s * 1.3, -s, 0.0)
            p.bent([q[0], q[0] + (s * 0.035, 0, 0), q[1] + (s * 0.035, 0, 0), q[1]], 0.0095, "chrome", 8, 0.02)
        for y, low in ((rear, 0.395), (front, 0.415)):  # the lip around each wheel
            a = np.radians(np.linspace(4, 176, 40))
            ring = np.stack([y + (low + 0.006) * np.cos(a), r + 0.005 + (low + 0.006) * np.sin(a)], 1)
            p.tube(b.on(ring, 0, s * 1.3, -s, 0.001), 0.0085, "chrome", 6)
        p.tube(b.on(_dense([(-1.22, 0.345), (1.04, 0.345)], 0.06), 0, s * 1.3, -s, 0.002), 0.017, "chrome", 6)
        # tail lamps in the ends of the fins, with a reversing lamp below
        t = b.on([(s * 0.80, 0.955)], 1, 2.95, -1)[0]
        p.round([(0.044, 0), (0.046, 0.012), (0.040, 0.026)], t + (0, -0.012, 0), "chrome", (-90, 0, 0), 24, open=True).round([(0.039, 0.0), (0.037, 0.020), (0.026, 0.044), (0, 0.052)], t + (0, -0.006, 0), "glow #ff1a10 9" if lights else "gloss #7a0f12", (-90, 0, 0), 24)
        t = b.on([(s * 0.80, 0.835)], 1, 2.95, -1)[0]
        p.round([(0.032, 0), (0.034, 0.010), (0.028, 0.018), (0.012, 0.022), (0, 0.022)], t + (0, -0.006, 0), "chrome", (-90, 0, 0), 20)
        # head lamps
        t = b.on([(s * 0.735, 0.805)], 1, -2.95, 1)[0] + (0, 0.035, 0)
        p.round([(0.105, 0), (0.108, 0.05), (0.098, 0.068), (0.088, 0.062)], t, "chrome", _F, 32, open=True).round([(0.092, 0.050), (0.075, 0.070), (0.04, 0.082), (0, 0.086)], t, "glow #fff0d0 22" if lights else "glass #dfe4e2 0.8", _F, 32).round([(0.09, 0.0), (0.06, -0.03), (0, -0.045)][::-1], t + (0, -0.03, 0), "mirror", _F, 24)
        # a mirror on the door
        q = b.on([(-0.62, 1.09)], 0, s * 1.3, -s)[0]
        p.rod(q, q + (s * 0.075, 0, 0.075), 0.006, "chrome", 6).round([(0.055, 0), (0.06, 0.010), (0.045, 0.028), (0, 0.036)], q + (s * 0.10, 0.012, 0.085), "chrome", _F, 24)
    for ring, start, w in ((back, 2.95, -1), (ahead, -2.95, 1)):
        q = _dense(ring, 0.03, True)
        spots = b.on(q, 1, start, w, 0.001)
        p.tube(spots, 0.0125, "chrome", 6, True)
    p.tube(b.on(_dense([(0.0, 1.165), (0.0, 1.43)], 0.04), 1, -2.95, 1, 0.002), 0.010, "chrome", 6)
    lid = _rounded([(-0.60, 1.36), (0.60, 1.36), (0.66, 1.70), (0.655, 2.05), (0.60, 2.36), (0.52, 2.545), (-0.52, 2.545), (-0.60, 2.36), (-0.655, 2.05), (-0.66, 1.70)], 0.10)
    p.tube(b.on(_dense(lid, 0.035, True), 2, 1.8, -1, -0.0030), 0.0055, "black", 5, True)
    p.tube(b.on(_dense([(-0.66, -1.02), (-0.60, -1.6), (-0.47, -2.2), (-0.30, -2.52)], 0.04), 2, 1.8, -1, -0.003), 0.0055, "black", 5).tube(b.on(_dense([(0.66, -1.02), (0.60, -1.6), (0.47, -2.2), (0.30, -2.52)], 0.04), 2, 1.8, -1, -0.003), 0.0055, "black", 5)
    p.tube(b.on(_dense([(0.0, -2.50), (0.0, -1.10)], 0.05), 2, 1.8, -1, 0.004), 0.008, "chrome", 6)
    # a badge, a handle and a lamp over the plate
    q = b.on([(-0.12, 1.012), (0.0, 0.935), (0.12, 1.012)], 1, 2.95, -1, 0.006)
    p.tube(_dense(q, 0.02), 0.0085, "chrome", 6)
    s0 = b.on([(0.0, 1.035)], 1, 2.95, -1, 0.004)[0]
    p.round([(0.036, 0), (0.036, 0.006), (0.028, 0.010), (0, 0.012)], s0, "chrome", (-70, 0, 0), 20).round([(0.026, 0.0105), (0, 0.0135)], s0, "gloss #7a1418", (-70, 0, 0), 20)
    # the plate, with its lamp
    y = b.on([(0.0, 0.60)], 1, 2.95, -1)[0][1]
    p.here((0, max(y, 2.72) + 0.045, 0.655), (6, 0, 180))
    p.box((0, 0, 0), (0.40, 0.008, 0.135), "sign #c9c6ba", edge=0.004).frame((0, -0.005, 0), (0.415, 0.15), 0.013, 0.012, "chrome")
    _letters(p, words, (0, -0.0056, 0), 0.075, "sign #23262e", "narrow", 0.34, thick=0.001)
    p.back().box((0, max(y, 2.72) + 0.02, 0.735), (0.16, 0.05, 0.028), "chrome", edge=0.010)
    # bumpers: a swept bar with two tall over-riders, and a second thin one below
    for end, k in ((1, 2.80), (-1, 2.80)):
        half = [(1.035, end * 1.98), (1.045, end * 2.30), (1.00, end * 2.56), (0.88, end * (k - 0.09)), (0.62, end * (k - 0.015)), (0.30, end * (k + 0.012)), (0.0, end * (k + 0.018))]
        line = _bend_through(half + [(-x, y) for x, y in half[-2::-1]], 8)
        d = np.gradient(line, axis=0)
        d /= np.hypot(*d.T)[:, None]
        out = np.stack([d[:, 1], -d[:, 0], 0 * d[:, 0]], 1)
        out *= np.where((out[:, 0] * line[:, 0] + out[:, 1] * line[:, 1])[:, None] > 0, 1, -1)
        path = np.column_stack([line, np.full(len(line), 0.475)])
        sec = [(-0.018, -0.082), (0.010, -0.080), (0.032, -0.062), (0.046, -0.030), (0.050, 0.004), (0.046, 0.036), (0.030, 0.064), (0.008, 0.080), (-0.018, 0.082)]
        _swept(p, path, out, sec if end > 0 else sec[::-1], "chrome")
        for x in (-0.46, 0.46):
            y0 = end * (k + 0.05)
            p.round([(0, -0.135), (0.026, -0.130), (0.043, -0.10), (0.050, -0.02), (0.047, 0.08), (0.034, 0.135), (0.016, 0.155), (0, 0.158)], (x, y0, 0.485), "chrome", None, 24)
            p.box((x, end * (k - 0.10), 0.45), (0.05, 0.24, 0.07), "dark")
    # the front: a wide grille
    for i in range(5):
        z = 0.60 + i * 0.058
        w = 0.60 - 0.05 * abs(i - 1.5)
        p.tube([(x, -2.765 + 0.16 * (x / 0.62) ** 2, z) for x in np.linspace(-w, w, 15)], 0.0125, "chrome", 8)
    for i in range(11):
        x = -0.5 + i * 0.1
        p.rod((x, -2.745 + 0.16 * (x / 0.62) ** 2, 0.57), (x, -2.745 + 0.16 * (x / 0.62) ** 2, 0.86), 0.007, "chrome", 6)
    # inside
    p.box((0, 0.1, 0.33), (1.6, 2.6, 0.04), "cloth #1c1a18").box((0, 1.12, 1.075), (1.20, 0.56, 0.03), "cloth #2a2523", (4, 0, 0)).box((0, 0.85, 0.72), (1.4, 0.05, 0.75), "cloth #221d1b")
    for y in (-0.24, 0.52):
        p.box((0, y, 0.60), (1.32, 0.56, 0.24), inside, edge=0.07).box((0, y + 0.29, 0.90), (1.32, 0.17, 0.56), inside, (-10, 0, 0), 0.07)
        for i in range(7):
            p.box((-0.57 + i * 0.19, y + 0.205, 0.90), (0.010, 0.012, 0.50), "cloth #1c1412", (-10, 0, 0), 0.003)
    p.box((0, -0.86, 1.00), (1.30, 0.28, 0.22), "paint " + color, edge=0.05).hoop((-0.36, -0.62, 0.98), 0.20, 0.012, "plastic #d2c8ae", "y", 36, 8).rod((-0.36, -0.62, 0.98), (-0.36, -0.86, 0.90), 0.02, "dark").box((-0.36, -0.62, 0.98), (0.38, 0.02, 0.03), "chrome", edge=0.008)
    # an aerial, and wipers
    a = b.on([(0.86, -1.02)], 2, 1.8, -1)[0]
    p.rod(a, a + (0, 0.05, 0.92), 0.0022, "steel", 5).round([(0.014, 0), (0.010, 0.022), (0, 0.026)], a, "chrome", None, 12)
    for s in (-1, 1):
        p.tube(b.on(_dense([(s * 0.10, 1.175), (s * 0.40, 1.215)], 0.04), 1, -2.95, 1, 0.012), 0.004, "rubber", 5)
        p.box((s * 0.30, 2.62, 0.30), (0.05, 0.30, 0.05), "zinc") if s > 0 else None
    p.back()
    k = tall / 1.565  # the wheels stay round
    for s in (-1, 1):
        for at in (rear, front):
            _cap_wheel(p, (s * 0.775 * wide / 2.0, at, r * k), r * k, 0.20, s, "paint " + color, white)
    if lights:
        p.lamp((0, -3.1, 0.8), 60, "#fff0d0", 0.9, 0.2, (0, -9, 0.2)).lamp((0, 2.95, 0.95), 5, "#ff1a10", 1.6, 0.1, (0, 6, 0.3))
