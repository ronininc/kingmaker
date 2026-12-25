# Cars with a body like a real one: one smooth skin that mirrors the street in long clean lines, with windows cut into it, chrome
# laid around them, gaps where doors and lids end, seats inside and road dust low down. Runs after parts.py, in the same space.
# A car looks towards -y and stands on z = 0.


def _lacquer(color="#0c0d10", flakes=0.0, dust=0.35, clear=1.0, chips=1.0, soft=0.0):
    """Car paint: colour under clear lacquer, with fine scratches around every light, metal flakes if wanted, and road dust that
    lies on what looks up and sticks low on the sides. dust: 0 fresh from the wash to 1. clear: how much the clear lacquer mirrors,
    chips: how much of it is gone at the edges, soft: how much its mirroring is spread, as on paint that is washed with a brush.
    In the rain drops stand on it. The mark 'rusty' on its points says where rust eats through."""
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
    rim = _mark(g, "rim")  # paint chips off at the edges of a sheet, down to bare metal
    chip = g.step(mid * 0.45 + tiny * 0.35 + big * 0.20 + rim * 0.18 * chips, 0.690, 0.705) * g.step(rim, 0.1, 0.3)
    c = g.blend(c, g.shade(rgb("#a9afb2")[:3], g.line(tiny, 0.3, 0.7, 0.6, 1.1)), chip)
    g.put(s["Base Color"], c)
    g.put(s["Roughness"], g.between(g.between(g.between(0.30 + soft * 0.55, 0.86, d), 0.92, eaten), 0.5, chip))
    g.put(s["Specular IOR Level"], 0.04 if not flakes else 0.10)  # only the lacquer shines, so black stays black
    if flakes:  # and metal keeps its colour where one looks along it
        top = max(rgb(color)[:3])
        s["Specular Tint"].default_value = (*[min(1.0, 0.10 + 0.75 * v / top) for v in rgb(color)[:3]], 1.0)
    g.put(s["Coat Weight"], (1 - d * 0.92) * (1 - eaten) * (1 - chip) * clear)
    g.put(s["Coat Roughness"], g.line(big, 0.3, 0.7, 0.018, 0.045) + soft + d * 0.35)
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


@_part("box van", "modern van", "city van", "new van", "electric van")
def _box_van(p, color=None, words=None, lights=True, power=60, dust=0.35, bright=1.0):
    """A big plain van of today, 4.9 m long, that looks towards -y: a blunt nose, one wide dark windscreen under a cap of the roof,
    thin strips of light, sheets with straight seams, black below. words: on its sides. bright: how much its lamps dazzle; by day 4."""
    luck = p.chance
    color = color or luck.choice(["#d4d1c7", "#d4d1c7", "#4f1b20", "#1c2026", "#5d6a70"])
    paint, dark = _paint_of_car(color, 0.0, dust, 0.7), "plastic #1b1c1f"
    front, rear, r = -1.52, 1.44, 0.355
    spots = [(-2.44, 0.80, 0.94, 0.44), (-2.42, 0.90, 1.05, 0.36), (-2.35, 0.955, 1.13, 0.32), (-2.20, 0.975, 1.19, 0.30), (-1.98, 0.98, 1.25, 0.29), (-1.84, 0.98, 1.33, 0.28), (-1.42, 0.98, 1.75, 0.28), (-1.12, 0.98, 2.00, 0.28), (-0.90, 0.98, 2.09, 0.28), (0.0, 0.98, 2.13, 0.28), (2.20, 0.98, 2.11, 0.28), (2.36, 0.965, 2.05, 0.30), (2.44, 0.92, 1.92, 0.36)]

    def form(x, y, z):
        lean = 1 - 0.085 * np.clip((z - 1.15) / 0.95, 0, 1.1) ** 1.2 - 0.010 * np.exp(-((z - 0.86) / 0.014) ** 2) + 0.012 * np.exp(-((z - 0.60) / 0.16) ** 2)
        d = _hull(x / lean, y, z, spots, 9)
        for at in (front, rear):
            d = _carve(d, np.maximum(np.hypot(y - at, z - r) - 0.425, 0.66 - x), 0.012)
        return d
    b = _CarBody(form, (-1.06, -2.52, 0.20), (1.06, 2.52, 2.20), 0.024)
    mid, way = b.v[b.f].mean(1), b.way[b.f].mean(1)
    door = _rounded([(-1.55, 1.24), (-1.10, 1.79), (-0.56, 1.84), (-0.56, 1.24)], 0.05)
    ahead = _rounded([(-0.90, 1.27), (-0.80, 1.90), (0.80, 1.90), (0.90, 1.27)], 0.08)
    back = _rounded([(-0.74, 1.30), (-0.68, 1.86), (0.68, 1.86), (0.74, 1.30)], 0.08)
    glass = ((np.abs(way[:, 0]) > 0.6) & _within(mid[:, 1:], door)) | ((way[:, 1] < -0.2) & (mid[:, 1] < -0.6) & _within(mid[:, [0, 2]], ahead)) | ((way[:, 1] > 0.5) & _within(mid[:, [0, 2]], back))
    low = (mid[:, 2] < 0.46) & ~glass
    seed = luck.randrange(99)
    _panes_cut(p, b, [(glass, "glass #6b7779 0.50"), (low, dark)], paint, 0.12 * _rust_on(b.v, [(None, rear - 0.4, 0.45, 0.3)], seed), 0.04 * _wild(b.v, 1.1, 2, seed))
    for s in (-1, 1):
        p.tube(b.on(_dense(door, 0.03, True), 0, s * 1.3, -s, 0.001), 0.012, "rubber", 6, True)
        for line in ([(-0.50, 2.00), (-0.48, 1.20), (-0.48, 0.46)], [(-1.70, 1.22), (-1.02, 0.47)][:1] + [(-1.12, 0.62), (-1.02, 0.47)], [(0.66, 2.02), (0.66, 0.47)], [(-0.48, 1.16), (2.36, 1.16)], [(-2.0, 1.235), (-1.62, 1.235)], [(-0.48, 0.80), (0.98, 0.80)]):
            p.tube(b.on(_dense(line, 0.03), 0, s * 1.3, -s, -0.003), 0.0060, "black", 5)
        q = b.on(_dense([(-1.05, 0.66), (0.96, 0.66)], 0.05), 0, s * 1.3, -s, 0.002)
        _swept(p, q, np.tile([s * 1.0, 0, 0], (len(q), 1)), [(0, -0.055), (0.014, -0.045), (0.016, 0.0), (0.014, 0.045), (0, 0.055)][:: s], dark)
        for y in (-0.62, -0.32):  # handles
            q = b.on([(y - 0.06, 1.08), (y + 0.06, 1.08)], 0, s * 1.3, -s, 0.0)
            p.box((q[0] + q[1]) / 2 + (s * 0.004, 0, 0), (0.012, 0.20, 0.050), "black", None, 0.003)
        for at in (front, rear):
            a = np.radians(np.linspace(-6, 186, 40))
            p.tube(b.on(np.stack([at + 0.435 * np.cos(a), r + 0.435 * np.sin(a)], 1), 0, s * 1.3, -s, 0.001), 0.024, dark, 6)
            _steel_wheel(p, (s * 0.88, at, r), r, 0.235, s, "paint #6f7274")
        q = b.on([(-1.50, 1.29)], 0, s * 1.3, -s)[0]  # mirror
        p.bent([q, q + (s * 0.12, -0.04, 0.03), q + (s * 0.14, -0.04, 0.10)], 0.014, dark, 7, 0.03).box(q + (s * 0.15, -0.05, 0.17), (0.15, 0.07, 0.24), dark, (0, 0, s * 6), 0.03)
        # in front: a strip of light in a black slot, a square lamp below; behind: tall red ones
        t = b.on([(s * k, 1.035) for k in (0.36, 0.50, 0.64, 0.78, 0.86)], 1, -3.0, 1)
        _strap(p, t + (0, -0.002, 0), (0, 0, 1), 0.072, 0.014, "black", 0.003)
        _strap(p, t[1:] + (0, -0.010, 0.008), (0, 0, 1), 0.026, 0.010, "glow #fff6e6 %g" % (30 * bright if lights else 0.4), 0.003)
        t = b.on([(s * 0.66, 0.565)], 1, -3.0, 1)[0]
        p.box(t + (0, 0.0, 0), (0.24, 0.05, 0.17), "black", (0, 0, s * 4), 0.012).box(t + (0, -0.024, 0), (0.15, 0.012, 0.10), "glow #fff1d6 %g" % ((1.6 if bright <= 1 else 0.3) if lights else 0.2), (0, 0, s * 4), 0.006)
        t = b.on([(s * 0.86, 1.45)], 1, 3.0, -1)[0]
        p.box(t + (0, 0.004, 0), (0.085, 0.04, 0.62), "glow #d5161b %g" % (4 if lights else 0.3), (0, 0, s * -10), 0.012)
        if words:
            q = b.on([(0.80, 1.45)], 0, s * 1.3, -s, 0.010)[0]
            p.here(q, (-5.0, 0, 90 * s))
            _letters(p, words, (0, 0, 0), 0.24, "sign #2c3138", "heavy", 2.2, thick=0.001)
            p.back()
    # the face: a dark panel with a plate, slots, a small sign; the cap over the windscreen
    t = b.on([(x, 0.60) for x in np.linspace(-0.46, 0.46, 9)], 1, -3.0, 1)
    _strap(p, t + (0, -0.004, 0), (0, 0, 1), 0.20, 0.03, "black", 0.012)
    p.here(t[4] + (0, -0.026, 0.0)).box((0, 0, 0), (0.38, 0.008, 0.120), "sign #c9c6ba", edge=0.004)
    _letters(p, "%d%s %d" % (luck.randint(1, 9), luck.choice("KLMRST"), luck.randint(100, 999)), (0, -0.0055, 0), 0.066, "sign #22262c", "heavy", 0.30, thick=0.001)
    p.back()
    for z in (0.40, 0.44):
        t = b.on([(x, z) for x in np.linspace(-0.66, 0.66, 9)], 1, -3.0, 1)
        _strap(p, t + (0, -0.004, 0), (0, 0, 1), 0.018, 0.012, "black", 0.002)
    t = b.on([(x, 1.12) for x in np.linspace(-0.80, 0.80, 15)], 1, -3.0, 1)
    p.tube(t, 0.0055, "black", 5).tube(b.on([(x, 0.80) for x in np.linspace(-0.88, 0.88, 17)], 1, -3.0, 1), 0.0055, "black", 5)
    c = b.on([(0.0, 0.95)], 1, -3.0, 1)[0]
    p.plate([(-0.095, 0.035), (0, -0.052), (0.095, 0.035), (0.035, 0.021), (0, 0.038), (-0.035, 0.021)], tuple(c + (0, -0.006, 0)), 0.008, "sign #8f2a26")
    vents = b.on([(x, 1.085) for x in np.linspace(-0.80, 0.80, 41)], 1, -3.0, 1)
    _many(p, [tuple(q + (0, -0.002, 0)) for q in vents], (0.024, 0.014, 0.016), "black")
    for s in (-1, 1):  # deep pockets under the plate, amber lamps at the corner, small seams, a flap, a vent, old stickers
        q = b.on([(s * 0.36, 0.475)], 1, -3.0, 1)[0]
        p.box(q + (0, -0.001, 0), (0.20, 0.03, 0.11), "black", edge=0.02)
        for k in range(4):
            q = b.on([(-1.97, 0.80 + k * 0.052)], 0, s * 1.3, -s, 0.001)[0]
            p.box(q, (0.012, 0.034, 0.036), "glow #ffab3a 1.2" if lights else "gloss #d98a2a", edge=0.004)
        for line, look in (([(-0.40, 0.72), (0.58, 0.72), (0.58, 0.54), (-0.40, 0.54), (-0.40, 0.72)], "black"), ([(1.92, 0.98), (2.14, 0.98), (2.14, 0.78), (1.92, 0.78), (1.92, 0.98)], "black"), ([(0.74, 1.94), (2.24, 1.94), (2.24, 1.26), (0.74, 1.26), (0.74, 1.94)], "black")):
            p.tube(b.on(_dense(line, 0.03), 0, s * 1.3, -s, -0.002), 0.0042, look, 4)
        for k in range(5):
            q = b.on([(-0.30 + k * 0.05, 0.63)], 0, s * 1.3, -s, 0.001)[0]
            p.box(q, (0.008, 0.022, 0.10), "black", (0, 0, 0), 0.002)
        for y, z, w, h, c_ in ((0.40, 0.90, 0.14, 0.05, "sign #a83a30"), (0.18, 0.60, 0.20, 0.035, "sign #4a4d50"), (1.70, 1.05, 0.10, 0.10, "sign #c9a23a")):
            q = b.on([(y, z)], 0, s * 1.3, -s, 0.001)[0]
            p.box(q, (0.004, w, h), c_, (0, 0, 0), 0.001)
    for ring, start, w in ((ahead, -3.0, 1), (back, 3.0, -1)):
        p.tube(b.on(_dense(ring, 0.03, True), 1, start, w, 0.001), 0.014, "rubber", 6, True)
    for x0, x1 in ((-0.62, -0.05), (0.06, 0.64)):  # wipers
        p.tube(b.on([(x0, 1.30), ((x0 + x1) / 2, 1.33), (x1, 1.36)], 1, -3.0, 1, 0.012), 0.008, "rubber", 6)
    cap = "steel #b4b2a9"  # a higher roof of bare sheet over the load, with a hatch, and a slope towards the windscreen
    line = [(-0.98, 2.02), (-0.72, 2.225), (-0.45, 2.262), (2.10, 2.250), (2.30, 2.190), (2.34, 2.02)]
    v = np.array([(x * (0.86 - 0.055 * (z > 2.1)), y, z) for x in (-1, 1) for y, z in line] + [(x * 0.90, y, 2.04) for x in (-1, 1) for y in (-0.98, 2.34)])
    n = len(line)
    p.add(v, [(k, k + n, k + 1 + n, k + 1) for k in range(n - 1)] + [tuple(range(n)), tuple(range(2 * n - 1, n - 1, -1))], cap)
    p.box((0.40, -0.10, 2.268), (0.50, 0.56, 0.030), "gloss #c9cccb", edge=0.012).box((-0.30, 1.05, 2.27), (0.60, 0.9, 0.05), dark, edge=0.015)
    for y in np.linspace(0.45, 2.0, 5):
        p.box((0, y, 2.262), (1.52, 0.030, 0.018), cap, edge=0.006)
    t = b.on([(x, 1.93) for x in np.linspace(-0.74, 0.74, 9)], 1, -3.0, 1)
    _strap(p, t + (0, -0.004, 0), (0, 0, 1), 0.060, 0.02, dark, 0.006)
    t = b.on(_dense([(0.0, 2.02), (0.0, 0.50)], 0.04), 1, 3.0, -1, -0.003)
    p.tube(t, 0.006, "black", 5)
    p.box((0, 2.44, 0.47), (1.86, 0.10, 0.20), dark, edge=0.02).box((0, -0.02, 0.29), (1.70, 3.9, 0.08), "black", edge=0.01)
    # inside: seats, a wheel, a floor, so that the glass does not look into nothing
    for x in (-0.44, 0.44):
        p.box((x, -0.62, 0.86), (0.52, 0.50, 0.16), "cloth #2b2c30", edge=0.05).box((x, -0.38, 1.24), (0.50, 0.14, 0.72), "cloth #2b2c30", (-10, 0, 0), 0.05)
    p.box((0, -1.42, 1.16), (1.70, 0.50, 0.12), dark, (-6, 0, 0), 0.03).box((0, 0.0, 1.2), (1.74, 0.03, 1.6), dark).box((0, -0.9, 0.62), (1.76, 1.9, 0.04), "black")
    p.hoop((0.44, -1.08, 1.22), 0.185, 0.014, "rubber", "y", 30, 8)
    if lights and power:
        for s in (-1, 1):
            p.lamp((s * 0.64, -2.52, 1.035), power, "#fff3df", 0.4, 0.03, (s * 0.6, -9, 0.1))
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
    b = _CarBody(form, (-0.98, -2.40, 0.20), (0.98, 2.42, 2.06), 0.022)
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
    words = words or luck.choice(["NIGHT CARGO", "OLD TOWN MOVERS", "SOBA EXPRESS", "HERON PARCELS", "月影運送"])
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
    b = _CarBody(form, (-0.32, -0.95, 0.18), (0.32, 1.00, 1.08), 0.0115)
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
    seat = _CarBody(lambda x, y, z: _flow_together(_hull(x, y, z, [(0.00, 0.070, 0.705, 0.640), (0.05, 0.108, 0.738, 0.625), (0.26, 0.138, 0.752, 0.618), (0.44, 0.134, 0.756, 0.620), (0.52, 0.136, 0.786, 0.625), (0.74, 0.138, 0.800, 0.640), (0.86, 0.112, 0.792, 0.665), (0.90, 0.070, 0.775, 0.690)], 3.2), _egg(x, y, z, (0, 0.62, 0.745), (0.125, 0.22, 0.062)), 0.03), (-0.18, -0.04, 0.58), (0.18, 0.94, 0.84), 0.012)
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


def _even_places(line, n):
    """Points along a line: n + 1 evenly by length, or at the shares of its length that n lists."""
    q = np.asarray(line, float)
    far = np.concatenate([[0], np.cumsum(np.linalg.norm(np.diff(q, axis=0), axis=1))])
    t = (np.linspace(0, 1, n + 1) if isinstance(n, int) else np.asarray(n, float)) * far[-1]
    return np.stack([np.interp(t, far, q[:, k]) for k in range(q.shape[1])], 1)


def _net_of(low, top, left, right, nu, nv):
    """A net of points between four lines: low and top run the same way, left and right run from low to top. nu, nv: how many
    fields, or a list of shares from 0 to 1."""
    a, b, c, d = _even_places(low, nu), _even_places(top, nu), _even_places(left, nv), _even_places(right, nv)
    u = (np.linspace(0, 1, nu + 1) if isinstance(nu, int) else np.asarray(nu, float))[None, :, None]
    v = (np.linspace(0, 1, nv + 1) if isinstance(nv, int) else np.asarray(nv, float))[:, None, None]
    return (1 - v) * a[None] + v * b[None] + (1 - u) * c[:, None] + u * d[:, None] - ((1 - u) * (1 - v) * a[0] + u * (1 - v) * a[-1] + (1 - u) * v * b[0] + u * v * b[-1])


def _pressed(p, nets, look, s=1, gap=0.0028, lip=0.014, tint=None, middle=(0.0, 0.4), whole=None, **marks):
    """Sheet metal: nets that share their edge points become one panel with a crisp rolled edge all around it, a little smaller
    than its outline, so that a true gap stays between two panels. s: -1 puts it on the other side of the car. middle: x and z of
    a place inside the car, to tell which side is out. whole: says for places whether they lie where the sheet goes on in the next one,
    without a gap. The mark 'rim' is 1 on its edge, where paint chips off first."""
    v, f, n = [], [], 0
    for q in nets:
        m, k = q.shape[:2]
        i = (np.arange(m - 1)[:, None] * k + np.arange(k - 1)).ravel() + n
        v.append(q.reshape(-1, 3))
        f.append(np.stack([i, i + 1, i + k + 1, i + k], 1))
        n += m * k
    v, f = np.concatenate(v), np.concatenate(f)
    _, first, same = np.unique(np.round(v, 5), axis=0, return_index=True, return_inverse=True)
    v, f = v[first], same.reshape(-1)[f]
    if s < 0:
        v, f = v * (-1, 1, 1), f[:, ::-1]

    def normals():
        w = np.cross(v[f[:, 2]] - v[f[:, 0]], v[f[:, 3]] - v[f[:, 1]])
        w /= np.maximum(np.linalg.norm(w, axis=1, keepdims=True), 1e-12)
        out = np.zeros_like(v)
        for k in range(4):
            np.add.at(out, f[:, k], w)
        return out / np.maximum(np.linalg.norm(out, axis=1, keepdims=True), 1e-9)
    way = normals()
    mid = np.array([middle[0], v[:, 1].mean(), middle[1]])
    if ((v - mid) * way).sum(1).mean() < 0:
        f = f[:, ::-1]
        way = normals()
    e = np.concatenate([f[:, [k, (k + 1) % 4]] for k in range(4)])
    e = e[e[:, 0] != e[:, 1]]
    key = np.sort(e, 1) @ np.array([len(v), 1])
    _, where, count = np.unique(key, return_index=True, return_counts=True)
    e = e[where[count == 1]]
    if whole is not None:
        on = whole(v)
        e = e[~(on[e[:, 0]] & on[e[:, 1]])]
    d = v[e[:, 1]] - v[e[:, 0]]
    d /= np.maximum(np.linalg.norm(d, axis=1, keepdims=True), 1e-12)
    out = np.zeros_like(v)
    one = np.zeros_like(v)
    for k in (0, 1):
        o = np.cross(d, way[e[:, k]])
        np.add.at(out, e[:, k], o)
        one[e[:, k]] = o
    rim = np.unique(e)
    o = out[rim] / np.maximum(np.linalg.norm(out[rim], axis=1, keepdims=True), 1e-9)
    o /= np.maximum((o * one[rim]).sum(1), 0.5)[:, None]
    at, back = v[rim].copy(), way[rim]
    v[rim] = at - o * (gap + 0.0085)
    rings = [at - o * (gap + w) - back * k for w, k in ((0.0040, 0.0), (0.0011, 0.0006), (0.0, 0.0028), (0.0, lip))]
    where = np.zeros(len(v), int)
    where[rim] = np.arange(len(rim))
    n, before, more = len(v), e, []
    for k in range(len(rings)):
        now = where[e] + n + k * len(rim)
        more.append(np.stack([now[:, 0], now[:, 1], before[:, 1], before[:, 0]], 1))
        before = now
    every = np.concatenate([v, *rings])
    edge = np.concatenate([np.zeros(len(v)), np.repeat([0.55, 1.0, 1.0, 0.6], len(rim))])
    edge[rim] = 0.2
    p.add(every, np.concatenate([f, *more]), look, True, tint=None if tint is None else tint(every), rim=edge, **{k: (m(every) if callable(m) else m) for k, m in marks.items()})
    return every, f


def _strap(p, path, across, wide, thick, look, soft=0.004):
    """A flat bar with rounded edges along a path. across: which way its width lies, for all or for every spot of the path."""
    q = np.asarray(path, float)
    t = np.gradient(q, axis=0)
    t /= np.linalg.norm(t, axis=1, keepdims=True)
    a = np.broadcast_to(np.asarray(across, float), q.shape)
    a = a - t * (a * t).sum(1, keepdims=True)
    a = a / np.linalg.norm(a, axis=1, keepdims=True)
    up = np.cross(t, a)
    w, h, r = wide / 2, thick / 2, min(soft, thick * 0.45)
    ring = [(-w + r, -h), (w - r, -h), (w - r * 0.3, -h + r * 0.3), (w, -h + r), (w, h - r), (w - r * 0.3, h - r * 0.3), (w - r, h), (-w + r, h), (-w + r * 0.3, h - r * 0.3), (-w, h - r), (-w, -h + r), (-w + r * 0.3, -h + r * 0.3)]
    m, n = len(ring), len(q)
    v = np.concatenate([q + a * x + up * z for x, z in ring]).reshape(m, n, 3).transpose(1, 0, 2).reshape(-1, 3)
    i, j = (k.ravel() for k in np.meshgrid(np.arange(n - 1), np.arange(m), indexing="ij"))
    f = np.stack([i * m + j, i * m + (j + 1) % m, (i + 1) * m + (j + 1) % m, (i + 1) * m + j], 1)
    p.add(v, (f, np.array([np.arange(m)[::-1]]), np.array([np.arange(m) + (n - 1) * m])), look, True)
    return p


def _scratch(p, v, f, count, luck, look="paint #a9bcc8", way=(0, 1, 0), long=(0.02, 0.14), wide=(0.0003, 0.0010)):
    """Fine scratches on a skin, most of them along `way`."""
    q = v[f]
    much = np.linalg.norm(np.cross(q[:, 2] - q[:, 0], q[:, 3] - q[:, 1]), axis=1)
    pick = np.random.default_rng(luck.randrange(9999)).choice(len(f), count, p=much / much.sum())
    out = []
    for k in pick:
        a = q[k]
        n = np.cross(a[2] - a[0], a[3] - a[1])
        n /= np.linalg.norm(n)
        t = np.array(way, float) + [luck.gauss(0, 0.35) for _ in range(3)]
        t -= n * (t @ n)
        t /= np.linalg.norm(t)
        b, m = np.cross(n, t), a.mean(0) + n * 0.0005
        l, w, bow = luck.uniform(*long) * luck.uniform(0.3, 1.0), luck.uniform(*wide), luck.gauss(0, 0.004)
        for x0, x1 in ((-1, 0), (0, 1)):
            e = [m + t * l / 2 * x + b * bow * (1 - x * x) for x in (x0, x1)]
            k0, k1 = (0.15 if x0 else 1.0), (0.15 if x1 else 1.0)
            out += [e[0] - b * w * k0, e[1] - b * w * k1, e[1] + b * w * k1, e[0] + b * w * k0]
    p.add(np.array(out), np.arange(len(out)).reshape(-1, 4), look)
    return p


def _show_wheel(p, at, r, wide, side, tone="#a81f62", ring="#0f7f8c", mark="#8f9f14", words="HAYATE"):
    """A fat street tyre of dyed rubber: dusty blocks outside, thin ribs in the middle, slanted blocks inside. On its wall a broad
    ring in another colour, behind that a deep gap and a dark cover with a bright slice. side: 1 or -1, its outside."""
    p.here(at, (0, side * 90, 0))
    w, luck = wide / 2, np.random.default_rng(5)
    dyed, worn = "rubber " + tone, "rubber #665a55"
    p.round([(r * 0.60, -w * 0.80), (r * 0.80, -w * 0.98), (r * 0.90, -w), (r * 0.945, -w * 0.93), (r * 0.958, -w * 0.78), (r * 0.962, 0), (r * 0.962, w * 0.74), (r * 0.955, w * 0.86), (r * 0.935, w * 0.95), (r * 0.90, w), (r * 0.82, w * 1.0), (r * 0.74, w * 0.96)], (0, 0, 0), dyed, None, 96, open=True)
    pink = np.array(rgb(tone)[:3]) / np.array(rgb("#665a55")[:3]) - 1

    def blocks(n, w0, w1, r0, r1, share, lean, off, round_=0.0):
        """A row of tread blocks: they follow the round of the tyre, lean, and bend down over its shoulder by round_."""
        steps, across, e = np.linspace(-1, 1, 5), np.linspace(0, 1, 5), 0.0030
        half = math.tau / n * share / 2
        k = np.arange(n)
        a = (k + off) * math.tau / n
        t, c = np.meshgrid(steps, across, indexing="ij")
        verts, faces, tint = [], [], []
        for low in (0, 1):  # 0: the top of the blocks with its rounded rim, 1: the foot of their walls
            rim = np.maximum(np.abs(t), np.abs(c * 2 - 1)) > 0.99
            z = w0 + (w1 - w0) * c
            fall = round_ * np.clip((np.abs(z) - abs(w1) + 0.45 * abs(w1 - w0)) / (0.45 * abs(w1 - w0)), 0, 1) ** 2
            rad = (r1 - fall - e * 0.45 * rim) if not low else np.minimum(r0, r1 - fall - 0.004)
            turn = a[:, None, None] + t * half + lean * (c - 0.5)
            verts.append(np.stack([rad * np.cos(turn), rad * np.sin(turn), np.broadcast_to(z, turn.shape)], -1))
            stain = np.clip(luck.random((n, 5, 5)) * 1.5 - 0.95 + 0.30 * rim, 0, 1)[..., None] * 0.8
            tint.append(stain * pink if not low else np.broadcast_to(pink, (n, 5, 5, 3)))
        v = np.stack(verts, 1).reshape(-1, 3)  # n, 2, 5, 5
        spot = lambda q, l, i, m: q * 50 + l * 25 + i * 5 + m
        for i in range(4):
            for m in range(4):
                faces.append([spot(k, 0, i, m), spot(k, 0, i + 1, m), spot(k, 0, i + 1, m + 1), spot(k, 0, i, m + 1)])
            faces.append([spot(k, 0, i, 0), spot(k, 1, i, 0), spot(k, 1, i + 1, 0), spot(k, 0, i + 1, 0)])
            faces.append([spot(k, 0, i + 1, 4), spot(k, 1, i + 1, 4), spot(k, 1, i, 4), spot(k, 0, i, 4)])
            faces.append([spot(k, 0, 0, i + 1), spot(k, 1, 0, i + 1), spot(k, 1, 0, i), spot(k, 0, 0, i)])
            faces.append([spot(k, 0, 4, i), spot(k, 1, 4, i), spot(k, 1, 4, i + 1), spot(k, 0, 4, i + 1)])
        f = np.stack([np.stack(q, 1) for q in faces]).reshape(-1, 4)
        p.add(v, f if w1 > w0 else f[:, ::-1], worn, tint=np.stack(tint, 1).reshape(-1, 3))
    n = 27
    blocks(n, w * 0.490, w * 0.810, r * 0.945, r * 0.992, 0.86, 0.0, 0.0, 0.010)
    blocks(n, w * 0.205, w * 0.420, r * 0.950, r * 0.995, 0.86, 0.03, 0.42)
    blocks(n, -w * 0.225, -w * 0.460, r * 0.950, r * 0.995, 0.85, 0.13, 0.15)
    blocks(n, -w * 0.535, -w * 0.900, r * 0.945, r * 0.992, 0.85, 0.16, 0.45, 0.012)
    for z in (-0.155, -0.060, 0.035, 0.130):
        p.round([(r * 0.955, w * (z - 0.034)), (r * 0.990, w * (z - 0.030)), (r * 0.992, w * z), (r * 0.990, w * (z + 0.030)), (r * 0.955, w * (z + 0.034))], (0, 0, 0), "rubber #453b38", None, 96, open=True)
    o = w * 1.0
    p.round([(r * 0.826, o * 0.94), (r * 0.822, o * 1.040), (r * 0.806, o * 1.080), (r * 0.770, o * 1.100), (r * 0.690, o * 1.095), (r * 0.635, o * 1.065), (r * 0.610, o * 1.010), (r * 0.602, o * 0.86), (r * 0.598, o * 0.60)], (0, 0, 0), "rubber " + ring, None, 96, open=True)
    for k in (0.800, 0.655):  # fine lines in the ring
        p.hoop((0, 0, o * (1.087 if k > 0.7 else 1.080)), r * k, 0.0012, "rubber #5fa9ad", "z", 96, 4)
    p.round([(r * 0.600, o * 0.62), (r * 0.560, o * 0.58), (r * 0.480, o * 0.60), (r * 0.476, o * 0.70)], (0, 0, 0), "black", None, 72, open=True)
    p.round([(r * 0.478, o * 0.70), (r * 0.476, o * 0.840), (r * 0.468, o * 0.862), (r * 0.450, o * 0.868), (r * 0.446, o * 0.860), (r * 0.440, o * 0.868), (r * 0.12, o * 0.880), (r * 0.112, o * 0.870), (0, o * 0.872)], (0, 0, 0), "plastic #4b423d", None, 72)
    face = lambda k: o * (0.8795 - 0.012 * (k - 0.12) / 0.32) + 0.0006
    a0 = math.pi / 2 + side * 1.22  # the bright slice points up, thin lines beside it
    q, m = [], 14
    for k, spread in ((0.095, 0.95), (0.18, 0.72), (0.30, 0.60), (0.445, 0.56)):
        a = a0 + np.linspace(-0.5, 0.5, m) * spread
        q.append(np.stack([r * k * np.cos(a), r * k * np.sin(a), np.full(m, face(k))], 1))
    j = np.arange(m - 1)
    p.add(np.concatenate(q), np.concatenate([np.stack([j + b * m, j + (b + 1) * m, j + (b + 1) * m + 1, j + b * m + 1], 1) for b in range(3)]), "sign " + mark, True)
    for i in range(11):
        k = 0.13 + i * 0.027
        a = a0 - 0.36 - 0.02 * i
        p.box((r * k * math.cos(a), r * k * math.sin(a), face(k)), (0.012, 0.0016, 0.0008), "sign #d9d2c0", (0, 0, math.degrees(a) + 90), 0.0002)
    for k, n_ in ((0.265, 44), (0.375, 60)):  # broken circles
        a = np.arange(n_) * math.tau / n_
        t = 0.30 * math.tau / n_
        q = np.stack([np.stack([r * (k + e_) * np.cos(a + u), r * (k + e_) * np.sin(a + u), np.full(n_, face(k))], 1) for e_, u in ((0, -t), (0.006, -t), (0.006, t), (0, t))], 1)
        p.add(q.reshape(-1, 3), np.arange(n_ * 4).reshape(-1, 4), "sign #b5aca4")
    for a in (a0 + 3.05, a0 + 3.32):
        p.round([(0.0062, 0), (0.0050, 0.002), (0, 0.0028)], (r * 0.345 * math.cos(a), r * 0.345 * math.sin(a), face(0.345)), "glow #ffd9a0 4", (0, 0, 0), 12)
    p.bolts([(r * 0.075 * math.cos(a), r * 0.075 * math.sin(a), face(0.12)) for a in np.arange(5) * math.tau / 5 + 0.3], 0.005, "steel", (0, 0, 0))
    for i, c in enumerate(words):  # its name on the side wall
        a = math.pi / 2 + (len(words) / 2 - i - 0.5) * 0.115
        p.text(c, (r * 0.872 * math.cos(a), r * 0.872 * math.sin(a), o * 1.0035), r * 0.050, "rubber #d9a5bd", 0.0008, turn=(-90, 0, math.degrees(a) - 90))
    return p.back()


def _koi(y, z):
    """A picture for the side of a car, faded: a leaping fish over waves. For places on a door it says how much of the picture is
    there and which colour it has. y: 0 at its tail to 1 at its head, z: 0 to 0.55 over its foot."""
    y, z = np.asarray(y, float), np.asarray(z, float)
    much, tone = np.zeros(len(y)), np.zeros((len(y), 3))

    def lay(on, color):
        on = np.clip(on, 0, 1)
        nonlocal much, tone
        c = np.array(rgb(color)[:3])
        tone = tone * (1 - on[:, None]) + c * on[:, None]
        much = np.maximum(much, on)
    edge = lambda d, w=0.004: np.clip(0.5 - d / w, 0, 1)
    for i in range(5):  # waves below
        c, r = 0.06 + i * 0.20 + 0.03 * math.sin(i * 2), 0.17 + 0.02 * math.cos(i * 3)
        d = np.hypot(y - c, (z + 0.03) * 1.1)
        for k in range(4):
            lay(edge(np.abs(d - r + k * 0.034) - 0.0095) * (z > -0.02) * (d < r + 0.02), "#3a86a0" if k % 2 == 0 else "#8d9a98")
        for k in range(3):  # foam
            lay(edge(np.hypot(y - c - 0.10 - k * 0.028, z - 0.155 - 0.02 * math.sin(i + k * 1.7)) - 0.013 + k * 0.002), "#b9c4bc")
    t = np.clip((y - 0.05) / 0.86, 0, 1)
    spine = 0.17 + 0.20 * np.sin(np.clip(t, 0, 1) * 2.25) - 0.050 * np.sin(t * 6.3)
    half = 0.118 * np.sin(np.clip(t * 0.94 + 0.045, 0, 1) * math.pi) ** 0.75 + 0.006
    off = (z - spine) / np.maximum(half, 1e-3)
    body = edge((np.abs(off) - 1) * half) * (y > 0.055) * (y < 0.925)
    leaf = lambda a, b, w: (lambda u, v: edge((np.abs(v) - w * np.sin(np.clip(u, 0, 1) * math.pi) ** 0.8) * 1.0) * (u > 0) * (u < 1))(*(lambda dy, dz, l: (((y - a[0]) * dy + (z - a[1]) * dz) / l ** 2, ((z - a[1]) * dy - (y - a[0]) * dz) / l))(b[0] - a[0], b[1] - a[1], math.hypot(b[0] - a[0], b[1] - a[1])))
    for a, b, w in (((0.11, 0.18), (-0.12, 0.34), 0.040), ((0.11, 0.17), (-0.14, 0.10), 0.045), ((0.10, 0.17), (-0.15, 0.22), 0.026), ((0.58, 0.33), (0.44, 0.17), 0.036), ((0.66, 0.35), (0.60, 0.18), 0.030), ((0.40, 0.42), (0.62, 0.575), 0.040), ((0.33, 0.40), (0.46, 0.53), 0.026)):
        lay(leaf(a, b, w), "#a86558")
        lay(leaf(a, b, w * 0.55), "#86625a")
    lay(body, "#8d6a60")
    lay(body * (off < -0.35), "#a89a90")
    scale = np.hypot((np.mod(t * 24 + 0.5 * (np.floor(off * 3.2) % 2), 1) - 0.25), np.mod(off * 3.2, 1) - 0.5)
    lay(body * (np.abs(scale - 0.48) < 0.09) * (t < 0.80) * (off > -0.3), "#4a2a24")
    lay(body * (_wild(np.stack([y, z], 1), 9.0, 2, 3) > 0.12) * (off > -0.4), "#2f7f9d")
    lay(edge(np.hypot(y - 0.852, z - 0.390) - 0.0125), "#e8e0c8")
    lay(edge(np.hypot(y - 0.854, z - 0.390) - 0.0070), "#141312")
    lay(edge(np.abs((np.abs(off) - 1) * half) - 0.0045) * (y > 0.06) * (y < 0.925), "#c2776a")
    for a, b in (((0.90, 0.355), (0.97, 0.30)), ((0.90, 0.365), (0.985, 0.36))):
        lay(leaf(a, b, 0.0045), "#1b1715")
    worn = np.clip((_wild(np.stack([y, z], 1), 14.0, 4, 8) + 0.42) * 4, 0, 1) * np.clip((_wild(np.stack([y * 0.3, z], 1), 60.0, 2, 4) + 0.55) * 4, 0, 1)
    return much * worn, tone


def _bucket_seat(p, at, tone, dark="cloth #17181b", frame=True):
    """A racing seat: a shell in one bright colour with dark pads. frame: a dark six-sided frame on its head rest."""
    p.here(at)

    def form(x, y, z):
        lean = y - 0.20 - (z - 0.25) * 0.30  # the back leans
        d = np.maximum(np.maximum(np.abs(lean) - 0.055 - 0.05 * np.clip((x - 0.15) / 0.1, 0, 1), 0.10 - z), np.hypot(np.maximum(x - 0.10, 0) * 1.0, np.maximum(z - 0.56, 0) * 0.85) - 0.17 - 0.05 * np.clip((0.55 - z) * 3, 0, 1))
        wing = np.maximum(np.maximum(np.abs(x - 0.235) - 0.030, np.abs(lean + 0.09) - 0.10), np.abs(z - 0.38) - 0.20)
        d = _flow_together(d, wing, 0.05)
        cushion = np.maximum(np.maximum(np.abs(y + 0.06) - 0.27, np.abs(z - 0.13 - 0.10 * np.clip(-y, 0, 1)) - 0.06), x - 0.26)
        thigh = np.maximum(np.maximum(np.abs(x - 0.235) - 0.035, np.abs(y + 0.06) - 0.25), np.abs(z - 0.19) - 0.08)
        return _flow_together(d, _flow_together(cushion, thigh, 0.05), 0.05)
    b = _CarBody(form, (-0.32, -0.42, 0.0), (0.32, 0.62, 0.98), 0.0135)
    way = b.way[b.f].mean(1)
    mid = b.v[b.f].mean(1)
    front = way[:, 1] < -0.3
    pad = front & (np.abs(mid[:, 0]) < 0.115 - 0.02 * np.sin(mid[:, 2] * 40) ** 2) & (mid[:, 2] < 0.40) & (mid[:, 2] > 0.20)
    pad |= (way[:, 2] > 0.5) & (np.abs(mid[:, 0]) < 0.12) & (mid[:, 1] < 0.12) & (mid[:, 1] > -0.27)
    p.add(b.v, b.f[~pad], tone, True).add(b.v, b.f[pad], dark, True)
    for x in (-0.14, 0.14):  # seams
        p.tube(b.on(_dense([(x, 0.22), (x * 0.9, 0.50), (x * 0.62, 0.60)], 0.02), 1, -0.6, 1, 0.0015, 1.6), 0.0028, dark, 5)
    if frame:
        six = np.array([(-0.52, 1.0), (0.52, 1.0), (1.0, 0.0), (0.40, -1.0), (-0.40, -1.0), (-1.0, 0.0)])
        ring = np.array(_dense([tuple(k) for k in six], 0.12, True))
        m = len(ring)
        lay = lambda q, lift: b.on(q, 1, -0.6, 1, lift, 1.6)
        q = np.concatenate([lay(np.array([0, 0.585]) + ring * (0.150 * k, 0.178 * k), h) for k, h in ((1.0, 0.0), (0.985, 0.006), (0.87, 0.009), (0.76, 0.006), (0.745, 0.0))])
        j = np.arange(m)
        p.add(q, np.concatenate([np.stack([j + k * m, (j + 1) % m + k * m, (j + 1) % m + (k + 1) * m, j + (k + 1) * m], 1) for k in range(4)])[:, ::-1], dark, True)
        c = np.array([-0.018, 0.632])
        q = np.concatenate([lay(c + ring * (0.056 * k, 0.062 * k), h) for k, h in ((1.0, 0.0), (0.96, 0.003), (0.5, 0.003), (0.02, 0.003))])
        p.add(q, np.concatenate([np.stack([j + k * m, (j + 1) % m + k * m, (j + 1) % m + (k + 1) * m, j + (k + 1) * m], 1) for k in range(3)])[:, ::-1], "black", True)
        for k in range(26):  # small lights in the comb
            x, z = (k * 0.618) % 1 * 2 - 1, (k * 0.7548) % 1 * 2 - 1
            if abs(x) < 0.8 - 0.35 * abs(z):
                p.box(tuple(lay([c + (x * 0.052, z * 0.056)], 0.0035)[0]), (0.004, 0.002, 0.004), "sign #a9b7a0", edge=0.0005)
    return p.back()


@_part("wedge car", "wedge sports car", "sports coupe", "street racer", "concept car")
def _wedge(p, color="#125a86", stripe="#2a83a6", seats="#a5cc1e", trim="#a3b51a", wheels=("#b0246a", "#14929f"), words="疾風迅雷", picture=True, lights=True, dust=0.18, power=40, steer=7):
    """A low sports car shaped like a wedge, 4.8 m long, that looks towards -y: every panel is a sheet of its own with a rolled
    edge and a true gap. Metallic paint with scratches, louvres, strips of light, an open cabin with bright bucket seats, fat dyed
    tyres, a picture on its doors. seats, trim, wheels (rubber, ring): colours. picture: the painting on its sides. steer: how far
    the front wheels are turned, in degrees."""
    luck = p.chance
    paint, black, grey, matt = _paint_of_car(color, 0.75, dust, 0.14, 0.4, 0.25), "plastic #1a1b1d", "steel #a09d96", "rubber #26272a"
    front, rear, r, arch_f, arch_r, end = -1.55, 1.30, 0.358, 0.440, 0.405, 1.76
    # the two lines that make the shape: the ridge on the lid, and the shoulder where top and side meet: (y, x, z)
    line_of = lambda table: lambda y: _soft_line(np.asarray(y, float), table)
    ridge = line_of([(-2.49, 0.440, 0.572), (-2.34, 0.456, 0.645), (-2.20, 0.468, 0.700), (-1.95, 0.482, 0.764), (-1.55, 0.530, 0.848), (-1.10, 0.610, 0.897), (-0.66, 0.690, 0.930), (0.3, 0.70, 0.95)])
    edge = line_of([(-2.49, 0.700, 0.578), (-2.35, 0.712, 0.660), (-2.15, 0.745, 0.722), (-1.95, 0.800, 0.775), (-1.75, 0.845, 0.828), (-1.55, 0.861, 0.864), (-1.25, 0.866, 0.901), (-0.95, 0.857, 0.917), (-0.65, 0.872, 0.932), (-0.20, 0.885, 0.945), (0.60, 0.900, 0.955), (0.82, 0.928, 0.963), (1.00, 0.948, 0.950), (1.20, 0.955, 0.903), (1.40, 0.944, 0.838), (1.60, 0.912, 0.768), (1.80, 0.862, 0.705)])
    valley = ([-2.49, -2.385, -2.235, -1.9, -1.5, -1.0, -0.6], [0.0, 0.048, 0.052, 0.045, 0.022, 0.008, 0.0])  # how much lower the middle of the lid is
    swell = ([-2.50, -2.42, -2.30, -2.20, -2.10, -2.00, -1.90, -1.55, -1.20, -0.90, 0.70, 1.00, 1.30, 1.60, 1.80], [0.0, 0.004, 0.038, 0.072, 0.098, 0.120, 0.142, 0.145, 0.112, 0.085, 0.080, 0.056, 0.048, 0.045, 0.025])
    soft = ([-2.5, -1.2, -0.7, 0.8, 1.2], [0.05, 0.05, 0.12, 0.12, 0.05])

    def lid(x, y):
        x = np.abs(x)
        (a, b), (c, d) = ridge(y), edge(y)
        t = np.clip((x - a) / (c - a), 0, 1.2)
        rise = np.minimum(t, 1) ** 2 * (3 - 2 * np.minimum(t, 1)) + np.maximum(t - 1, 0)  # the wing swells up beside the lid
        over = 0.008 + 0.018 * np.exp(-((y - front) / 0.42) ** 2)
        k = np.interp((1 - x / a) / 0.34, [0, 0.10, 0.90, 1], [0, 0.04, 0.96, 1])  # flat faces with a crisp fold between them
        return np.where(x < a, b - 0.008 * (1 - np.clip(x / a, 0, 1) ** 5) - np.interp(y, *valley) * k, b + (d - b) * rise + over * 4 * t * (1 - t))

    def out(y, z):
        """How far the side stands out: under the shoulder it swells down to the wheels, low down it draws in."""
        c, d = edge(y)
        low = np.clip((0.50 - z) / 0.30, 0, 1.3) ** 1.2 * np.where(np.asarray(y) < front, 0.125, 0.045)
        return c + np.interp(y, *swell) * (1 - np.exp(-np.maximum(d - z, 0) / np.interp(y, *soft))) - low
    top = lambda q: np.stack([q[..., 0], q[..., 1], lid(q[..., 0], q[..., 1])], -1)
    side = lambda q: np.stack([out(q[..., 0], q[..., 1]), q[..., 0], q[..., 1]], -1)
    along = lambda line, a, b, n=24: [(float(line(y)[0]), float(y)) for y in np.linspace(a, b, n)]
    shoulder = lambda a, b, n=24: [(float(y), float(edge(y)[1])) for y in np.linspace(a, b, n)]
    arc = lambda at, rad, a, b, n=24: [(at + rad * math.cos(t), r + rad * math.sin(t)) for t in np.radians(np.linspace(a, b, n))]
    base = np.array(rgb(color)[:3])
    crest = lambda v: (np.hypot(np.abs(v[:, 0]) - edge(v[:, 1])[0], v[:, 2] - edge(v[:, 1])[1]) < 4e-4) & (v[:, 1] < -0.598)  # top and side of the wing are one skin

    def flat(v):  # tiny differences from panel to panel, as after repairs
        return np.zeros((len(v), 3)) + luck.gauss(0, 0.018)

    def hood_tint(v):  # one lighter stripe along the lid
        a = ridge(v[:, 1])[0]
        on = np.clip((0.018 - np.abs(v[:, 0] / a + 0.82 + (v[:, 1] + 2.2) * 0.05) + 0.17) / 0.006, 0, 1) * (np.clip(_wild(v, 16.0, 3, 3) * 3 + 2.0, 0, 1))
        dim = np.clip((0.015 - np.abs(v[:, 0] / a - 0.74 - (v[:, 1] + 2.2) * 0.03) + 0.13) / 0.006, 0, 1) * (v[:, 1] > -2.24)
        return on[:, None] * (np.array(rgb(stripe)[:3]) / base - 1) * 0.25 - dim[:, None] * 0.42
    skins = []
    # the lid, its nose, the wings
    a = float(ridge(-2.20)[0])
    seam = lambda x: -2.235 + 0.035 * float(np.clip((abs(x) / a - 0.66) / 0.34, 0, 1))  # the corners of the lid are cut
    xs = [k * a for k in (-1, -0.83, -0.66, -0.33, 0, 0.33, 0.66, 0.83, 1)]
    left = [(-x, y) for x, y in along(ridge, -2.20, -0.705, 40)]
    u = sorted(set(np.round(np.concatenate([np.linspace(0, 1, 13), np.arange(0.02, 0.22, 0.012), np.arange(0.78, 0.98, 0.012), [0.1727, 0.8273]]), 4)))
    skins.append(_pressed(p, [top(_net_of([(x, seam(x)) for x in xs], [(x / a * float(ridge(-0.705)[0]), float(np.interp(abs(x / a), [0, 0.33, 0.66, 0.83, 1], [-0.862, -0.828, -0.745, -0.722, -0.705]))) for x in xs], left, [(-x, y) for x, y in left], u, 44))], paint, tint=hood_tint))
    nose = [(-0.445, -2.458), (-0.267, -2.385), (0, -2.380), (0.267, -2.385), (0.445, -2.458)]
    left = [(-x, y) for x, y in along(ridge, -2.458, -2.204)]
    left[0] = nose[0]
    t = [0, 0.04, 0.08, 0.12, 0.1727, 0.2094, 0.28, 0.35, 0.5, 0.65, 0.72, 0.7906, 0.8273, 0.88, 0.92, 0.96, 1.0]
    skins.append(_pressed(p, [top(_net_of(nose, [(x, seam(x) - 0.004) for x in xs], left, [(-x, y) for x, y in left], t, 8))], paint, tint=hood_tint))
    under = np.array([(x, y, float(lid(x, y)) - 0.004) for x, y in _even_places(nose, 24)])
    _strap(p, under + (0, 0.020, -0.012), (0, 0, 1), 0.034, 0.030, "black", 0.004)
    beam = [(-0.700, -2.458, 0.506), (-0.640, -2.482, 0.506), (-0.470, -2.476, 0.508), (-0.390, -2.434, 0.519), (-0.267, -2.392, 0.526), (0, -2.386, 0.524)]
    beam = np.array(_dense(beam + [(-x, y, z) for x, y, z in beam[-2::-1]], 0.02))
    _strap(p, beam + (0, 0.010, 0), (0, 0.15, 1), 0.040, 0.026, paint, 0.007)
    _strap(p, beam + (0, 0.032, -0.012), (0, 0, 1), 0.050, 0.030, "black", 0.004)
    for s in (1, -1):
        wing = _pressed(p, [top(_net_of([(float(ridge(-2.212)[0]), -2.212), (float(edge(-2.212)[0]), -2.212)], [(float(ridge(-0.655)[0]), -0.655), (float(edge(-0.600)[0]), -0.600)], along(ridge, -2.212, -0.655, 40), along(edge, -2.212, -0.600, 40), 16, 48))], paint, s, tint=flat, whole=crest)
        skins.append(wing)
        # the louvres over the lamps: a frame of eight nets, and slats that lean in it
        xa = lambda y: float(ridge(y)[0]) + 0.002
        xb = lambda y: float(edge(y)[0])
        ys, share = [-2.474, -2.428, -2.240, -2.216], [0.0, 0.13, 0.92, 1.0]
        spot = lambda i, y: (xa(y) + (xb(y) - xa(y)) * share[i], y)
        nets = []
        for i in range(3):
            for j in range(3):
                if (i, j) != (1, 1):
                    line = lambda k: [spot(k, y) for y in np.linspace(ys[j], ys[j + 1], 9)]
                    nets.append(top(_net_of([spot(i, ys[j]), spot(i + 1, ys[j])], [spot(i, ys[j + 1]), spot(i + 1, ys[j + 1])], line(i), line(i + 1), 8 if i == 1 else 1, 8 if j == 1 else 1)))
        _pressed(p, nets, paint, s, tint=flat, whole=crest)
        for k in range(6):
            y0 = -2.426 + k * 0.0310
            q = _net_of([spot(1, y0), spot(2, y0)], [spot(1, y0 + 0.0250), spot(2, y0 + 0.0250)], [spot(1, y0), spot(1, y0 + 0.0250)], [spot(2, y0), spot(2, y0 + 0.0250)], 8, 3)
            q = top(q)
            q[..., 2] += np.linspace(0.002, -0.004, 4)[:, None]
            _pressed(p, [q], paint, s, gap=0.0, lip=0.005, tint=flat)
        p.box((s * 0.585, -2.334, float(lid(0.585, -2.334)) - 0.022), (0.24, 0.215, 0.010), "black", (math.degrees(math.atan2(float(lid(0.585, -2.25) - lid(0.585, -2.41)), 0.16)), 0, 0), 0.002)
        # the front corner: a sheet that runs from the lamp around to the wheel
        band = lambda y: 0.553 + 0.150 * np.maximum(0.0, np.asarray(y, float) + 2.46)
        hi = [(x, y, float(band(y)) - 0.036) for x, y in [(0.640, -2.476), (0.684, -2.468), (0.706, -2.430)] + [(float(out(y, 0.52)), y) for y in (-2.36, -2.28, -2.20, -2.12, -2.04, -1.97)]] + [None]
        lo = [(float(out(y, z)), y, z) for y, z in ((-2.36, 0.243), (-2.27, 0.230), (-2.16, 0.222), (-2.05, 0.216))] + [None]
        wheel = [(float(out(y, z)), y, z) for y, z in arc(front, arch_f, 199.2, 146.5, 12)]
        lo[-1], hi[-1] = wheel[0], wheel[-1]
        skins.append(_pressed(p, [_net_of(_bend_through(np.array(lo), 5), _bend_through(np.array(hi), 5), [lo[0], (0.662, -2.415, 0.38), hi[0]], wheel, 40, 10)], paint, s, tint=flat))
        # the wing over the wheel, and behind it down to the sill
        z0 = 0.672
        a0 = math.degrees(math.atan2(z0 - r, -math.sqrt(arch_f ** 2 - (z0 - r) ** 2)))
        k0 = (front + arch_f * math.cos(math.radians(a0)), z0)
        e1, e2 = (front + arch_f * math.cos(math.radians(36)), r + arch_f * math.sin(math.radians(36))), (front + arch_f * math.cos(math.radians(-9)), r + arch_f * math.sin(math.radians(-9)))
        up = lambda y: (y, float(edge(y)[1]))
        nets = [_net_of([(y, float(band(y)) + 0.030) for y in np.linspace(-2.45, k0[0], 12)][:-1] + [k0], shoulder(-2.45, -1.80), [(-2.45, float(band(-2.45)) + 0.030), up(-2.45)], [k0, up(-1.80)], 22, 5),
                _net_of(arc(front, arch_f, a0, 36), shoulder(-1.80, -1.10), [k0, up(-1.80)], [e1, up(-1.10)], 22, 7),
                _net_of([e1, (-0.566, 0.600)], shoulder(-1.10, -0.566), [e1, up(-1.10)], [(-0.566, 0.600), up(-0.566)], 16, 7),
                _net_of([e2, (-0.566, 0.300)], [e1, (-0.566, 0.600)], arc(front, arch_f, -9, 36), [(-0.566, 0.300), (-0.566, 0.600)], 16, 10)]
        skins.append(_pressed(p, [side(q) for q in nets], paint, s, tint=flat, whole=crest))

        # the door, with its picture
        def door_tint(v):
            c = np.zeros((len(v), 3))
            if picture:
                much, tone = _koi((v[:, 1] + 0.42) / 1.10, (v[:, 2] - 0.400) / 0.98)
                c = much[:, None] * (tone / base - 1)
            return c
        fine = picture and 250 or 24
        door = [(-0.560, 0.300), (0.690, 0.300)], shoulder(-0.560, 0.722, 60), [(-0.560, 0.300), up(-0.560)], [(0.690, 0.300), (0.705, 0.55), up(0.722)]
        skins.append(_pressed(p, [side(_net_of(*door, fine, fine // 2))], paint, s, tint=door_tint))
        sill = [(-0.62, 0.800, 0.948), (-0.20, 0.838, 0.955), (0.20, 0.858, 0.961), (0.72, 0.874, 0.966), (0.86, 0.876, 0.962), (1.0, 0.873, 0.950), (1.25, 0.850, 0.924), (1.5, 0.80, 0.898)]
        rail = lambda a, b, n=16: [(float(_soft_line(np.array([y]), sill)[0][0]), float(y), float(_soft_line(np.array([y]), sill)[1][0])) for y in np.linspace(a, b, n)]
        rim = lambda a, b, n=16: [(float(edge(y)[0]), float(y), float(edge(y)[1])) for y in np.linspace(a, b, n)]
        q = _net_of(rim(-0.560, 0.722), rail(-0.560, 0.722), [rim(-0.560, 0)[0], rail(-0.560, 0)[0]], [rim(0, 0.722)[-1], rail(0, 0.722)[-1]], 24, 4)
        _pressed(p, [q], paint, s, tint=flat)
        # the quarter behind the door, over the rear wheel, and the tail
        a1, a2 = 148, 189
        g1, g2 = (rear + arch_r * math.cos(math.radians(a1)), r + arch_r * math.sin(math.radians(a1))), (rear + arch_r * math.cos(math.radians(a2)), r + arch_r * math.sin(math.radians(a2)))
        h1 = (rear + arch_r * math.cos(math.radians(28)), r + arch_r * math.sin(math.radians(28)))
        h2 = (rear + arch_r * math.cos(math.radians(-6)), r + arch_r * math.sin(math.radians(-6)))
        nets = [_net_of([(0.696, 0.300), g2], [(0.711, g1[1]), g1], [(0.696, 0.300), (0.711, g1[1])], arc(rear, arch_r, a2, a1), 9, 10),
                _net_of([(0.711, g1[1]), g1], shoulder(0.728, 0.94), [(0.711, g1[1]), up(0.728)], [g1, up(0.94)], 9, 8),
                _net_of(arc(rear, arch_r, a1, 28), shoulder(0.94, end - 0.06), [g1, up(0.94)], [h1, up(end - 0.06)], 26, 7),
                _net_of([h1, (end, h1[1])], shoulder(end - 0.06, end), [h1, up(end - 0.06)], [(end, h1[1]), up(end)], 4, 6),
                _net_of([h2, (end, 0.33)], [h1, (end, h1[1])], arc(rear, arch_r, -6, 28), [(end, 0.33), (end, h1[1])], 4, 6)]
        skins.append(_pressed(p, [side(q) for q in nets], paint, s, tint=flat))
        q = _net_of(rim(0.728, 1.50), rail(0.728, 1.50), [rim(0.728, 1)[0], rail(0.728, 1)[0]], [rim(1, 1.50)[-1], rail(1, 1.50)[-1]], 26, 6)
        _pressed(p, [q], paint, s, tint=flat)
        # black lips and liners of the wheel arches
        for at, rad, b0, b1 in ((front, arch_f, -9, 199), (rear, arch_r, -6, 189)):
            q = np.array([(s * (float(out(y, z)) + 0.001), y, z) for y, z in arc(at, rad - 0.003, b0, b1, 46)])
            _strap(p, q - (s * 0.012, 0, 0), (1, 0, 0), 0.018, 0.008, black)
            deep, in_ = (0.32, rad - 0.010) if at == front else (0.34, rad - 0.004)
            p.round([(in_, -deep), (rad + 0.002, 0.0)], (s * 0.945, at, r), "black", (0, 90 * s, 0), 40, open=True).round([(0.0, -deep - 0.001), (in_, -deep)], (s * 0.945, at, r), "black", (0, 90 * s, 0), 40, open=True)
        # a black band along the side with a bright inlay, the skirt, and the coloured line over it
        for a, b, za, zb, w in ((-2.455, -1.880, float(band(-2.455)), float(band(-1.880)), 0.060), (-1.215, -0.575, 0.680, 0.703, 0.044), (-0.552, -0.200, 0.704, 0.712, 0.042)):
            q = np.array([(s * (float(out(y, z)) + 0.002), y, z) for y, z in zip(np.linspace(a, b, 24), np.linspace(za, zb, 24))])
            _strap(p, q, (0, 0, 1), w, 0.010, black)
            if a > -1.5:
                _strap(p, q[1:-1] + (s * 0.0045, 0, -0.002), (0, 0, 1), w * 0.66, 0.004, "plastic #6d675f", 0.001)
                _strap(p, q[1:-1] + (s * 0.0055, 0, w * 0.30), (0, 0, 1), 0.005, 0.005, "steel #b9b4aa", 0.001)
        skirt = np.array([(s * (float(out(y, 0.29)) - 0.012), y, 0.225) for y in np.linspace(front + arch_f - 0.03, rear - arch_r + 0.03, 26)])
        _strap(p, skirt, (0.12 * s, 0, 1), 0.150, 0.05, black, 0.012)
        _strap(p, skirt + (s * 0.030, 0, -0.080), (1, 0, 0), 0.10, 0.012, black)
        line = [(-1.105, 0.226), (-0.89, 0.236), (-0.69, 0.305), (-0.56, 0.343), (-0.07, 0.382), (0.62, 0.440), (0.900, 0.452)]
        q = np.array([(s * (float(out(y, z)) + 0.010), y, z) for y, z in _dense(line, 0.02)])
        _strap(p, q, (0, 0, 1), 0.012, 0.007, "sign " + trim, 0.001)
        low = [(float(out(y, 0.2)) + 0.006, float(y), 0.165) for y in np.linspace(-1.105, 0.895, 30)]
        high = [(float(out(y, z)) + 0.007, float(y), float(z)) for y, z in _dense(line, 0.02)]
        _pressed(p, [_net_of(low, high, [low[0], high[0]], [low[-1], high[-1]], 60, 5)], "plastic #6a6157", s, gap=0.0, lip=0.02)
        for y in np.linspace(-0.2, 0.44, 9):
            p.box((s * (float(out(y, 0.23)) + 0.014), y, 0.215), (0.012, 0.035, 0.05), "black", (0, 0, 0), 0.003)
        # lamps: a strip in front, a corner, three slashes on the side
        lit = "glow #fff3df %g" % (9 if lights else 0.5)
        q = np.array([(s * x, y - 0.002, 0.553) for x, y in _even_places([(0.460, -2.487), (0.58, -2.488), (0.665, -2.481), (0.704, -2.462)], 16)])
        _strap(p, q, (0, 0, 1), 0.052, 0.018, "black").add(np.array([(s * x, y, z) for x, y, z in ((0.45, -2.42, 0.520), (0.72, -2.38, 0.520), (0.72, -2.38, 0.575), (0.45, -2.42, 0.575))]), [(0, 1, 2, 3)], "black")
        _strap(p, q[3:15] + (0, -0.009, 0.0), (0, 0, 1), 0.021, 0.010, lit, 0.003)
        _strap(p, q[1:15] + (0, -0.010, 0.018), (0, 0, 1), 0.003, 0.012, grey, 0.001)
        for a, b in ((-2.435, -2.300), (-2.274, -2.260), (-2.236, -2.222), (-2.198, -2.184)):
            q = np.array([(s * (float(out(y, band(y))) + 0.0085), y, float(band(y))) for y in np.linspace(a, b, 5)])
            _strap(p, q, (0, 1.0 if b - a < 0.05 else 0, 1), 0.030 if b - a < 0.05 else 0.022, 0.005, lit, 0.001)
        q = np.array([(s * (float(out(y, band(y))) + 0.0085), y, float(band(y)) + 0.004) for y in np.linspace(-2.10, -1.975, 5)])
        _strap(p, q, (0, 0.35, 1), 0.024, 0.004, "steel #a7a9a8", 0.001)
        # the black corner under the lamp: a mesh in a bright outline
        ring = [(0.409, 0.283), (0.405, 0.395), (0.505, 0.467), (0.645, 0.484), (0.672, 0.262), (0.630, 0.226), (0.525, 0.236)]
        depth = lambda x, z: -2.452 + 0.22 * max(0.0, x - 0.50) + (0.48 - z) * 0.10
        ring = [(s * x, depth(x, z), z) for x, z in ring]
        c = np.mean(ring, 0) + (0, 0.05, 0)
        p.add(np.array(ring + [tuple(c)]) + (0, 0.02, 0), [(k, (k + 1) % 7, 7) if s < 0 else ((k + 1) % 7, k, 7) for k in range(7)], black)
        q = np.array(_dense([tuple(k) for k in _rounded(np.array([ring[k] for k in (4, 3, 2, 1, 0, 6, 5)]), 0.03, 4)], 0.012))
        q = q[(np.abs(q[:, 0]) < 0.640) | (q[:, 2] < 0.245)]
        q = np.roll(q, -1 - int(np.argmax(np.linalg.norm(np.roll(q, -1, 0) - q, axis=1))), 0)
        _strap(p, q + (0, 0.002, 0), (0, 1, 0), 0.030, 0.010, "sign " + trim, 0.002)
        p.box((s * 0.515, -2.30, 0.365), (0.27, 0.02, 0.27), "black", edge=0.002)
        for k in range(15):
            z = 0.250 + k * 0.0148
            x0, x1 = 0.418 + 0.10 * max(0.0, (z - 0.395) / 0.07) + 0.10 * max(0.0, (0.283 - z) / 0.047), 0.672 - (z - 0.26) * 0.12
            _strap(p, np.array([(s * x0, depth(x0, z) + 0.018, z), (s * (x0 + x1) / 2, depth((x0 + x1) / 2, z) + 0.014, z), (s * x1, depth(x1, z) + 0.018, z)]), (0, 1, 0.5), 0.022, 0.0045, black, 0.001)
        # pillar, rail and window of the cabin
        A0, A1, B1, C1, D0 = np.array([0.805, -0.632, 0.957]), np.array([0.650, 0.075, 1.234]), np.array([0.645, 0.70, 1.205]), np.array([0.610, 1.0, 1.150]), np.array([0.80, 1.50, 0.900])
        m = np.array([s, 1, 1])
        pillar = _bend_through(np.array([A0, A0 + (A1 - A0) * 0.5 + (0.012, 0, 0.014), A1, (A1 + B1) / 2 + (0.008, 0, 0.020), B1, C1]), 9)
        t = np.gradient(pillar, axis=0)
        k = np.clip((pillar[:, 1:2] + 0.02) / 0.30, 0, 1)
        lean = (1 - k) * np.array([0.96, -0.26, 0.10]) + k * np.array([0.72, 0, -0.62])
        _strap(p, (pillar + lean * 0.046 * k) * m, lean * m, 0.118 - 0.020 * k.mean(), 0.030, grey, 0.008)
        for k in (-0.026, -0.008, 0.012):  # grooves along it
            _strap(p, (pillar[:20] + lean[:20] * k + (0, -0.012, 0.0125)) * m, lean[:20] * m, 0.005, 0.010, "black", 0.001)
        _strap(p, (pillar - (0.058, -0.022, 0.012)) * m, lean * m, 0.026, 0.022, "rubber", 0.004)
        q = np.array(rail(-0.60, 0.99, 26))
        _strap(p, (q + (0.002, 0, 0.004)) * m, (1, 0, 0.1), 0.026, 0.012, "rubber", 0.004)
        glass = _net_of(rail(-0.345, 0.84), [tuple(k) for k in pillar[4:]][: len(pillar) - 13], [rail(-0.345, 0)[0], tuple(pillar[4])], [rail(0, 0.84)[-1], tuple(pillar[len(pillar) - 10])], 14, 5)
        i = (np.arange(5)[:, None] * 15 + np.arange(14)).ravel()
        f = np.stack([i, i + 1, i + 16, i + 15], 1)
        p.add(glass.reshape(-1, 3) * m, f if s > 0 else f[:, ::-1], "glass #c98792 0.66 0.04 0.6", True)
        # the panel behind the window with its louvres, and the fin that runs from the roof to the tail
        b0 = np.array(rail(0.86, 0.99)[0])
        _strap(p, np.array([b0 + (0, 0, -0.01), (b0 + B1) / 2 + (0.012, 0, 0.0), B1 + (0.004, 0.05, -0.006)]) * m, (0.3 * s, 1, 0), 0.075, 0.02, black, 0.004)
        q = _net_of([tuple(b0 + (0, 0.05, 0)), (0.873, 1.0, 0.952), (0.850, 1.25, 0.926), tuple(D0)], [tuple(B1 + (0.002, 0.09, -0.016)), tuple(C1), tuple(C1 + (D0 - C1) * 0.5 + (0.012, 0, 0.018)), tuple(D0 + (-0.012, -0.03, 0.012))], [tuple(b0 + (0, 0.05, 0)), tuple(B1 + (0.002, 0.09, -0.016))], [tuple(D0), tuple(D0 + (-0.012, -0.03, 0.012))], 22, 7)
        _pressed(p, [q], paint, s, tint=flat)
        for k in range(5):  # slats
            y0 = 0.925 + k * 0.072
            foot = np.array([0.874 - 0.010 * k, y0 + 0.02, 0.957 - 0.011 * k])
            head = np.array([np.interp(y0 + 0.035, [0.70, 1.0, 1.5], q_) for q_ in ([0.645, 0.61, 0.80], [0, 0, 0], [1.205, 1.150, 0.90])]) + (0, y0 + 0.035, 0.012)
            head = foot + (head - foot) * (0.90 - 0.03 * k)
            foot = foot + (head - foot) * 0.10
            _strap(p, np.array([foot, (foot + head) / 2, head]) * m + (s * 0.014, 0, 0.012), (0.35 * s, 0.8, 0.45), 0.060, 0.007, black, 0.002)
        inner_ = _net_of([(0.52, 1.03, 1.11), (0.66, 1.48, 0.87)], [tuple(C1 + (-0.02, 0.02, 0.0)), tuple(C1 + (D0 - C1) * 0.5 + (0.0, 0, 0.018)), tuple(D0 + (-0.02, -0.03, 0.010))], [(0.52, 1.03, 1.11), tuple(C1 + (-0.02, 0.02, 0.0))], [(0.66, 1.48, 0.87), tuple(D0 + (-0.02, -0.03, 0.010))], 12, 3)
        i = (np.arange(3)[:, None] * 13 + np.arange(12)).ravel()
        f = np.stack([i, i + 13, i + 14, i + 1], 1)
        p.add(inner_.reshape(-1, 3) * m, f if s > 0 else f[:, ::-1], black, True)
        # a camera instead of a mirror, a filler cap with a sign, a light that stands on the rear wing
        q = np.array([0.878, -0.585, 0.930])
        p.tube([q * m, (q + (0.06, -0.01, 0.022)) * m, (q + (0.115, -0.005, 0.026)) * m], 0.010, black, 8)
        _strap(p, np.array([q + (0.075, -0.03, 0.028), q + (0.125, 0.0, 0.028), q + (0.185, 0.045, 0.026)]) * m, (0, 0, 1), 0.040, 0.030, black, 0.008)
        p.box((q + (0.150, -0.002, 0.026)) * m, (0.012, 0.012, 0.010), "glow #ffc13a 4", (0, 0, 40 * s), 0.002)
        y, z = -0.785, 0.812
        q = _dense(_rounded([(-1.010, 0.765), (-0.655, 0.758), (-0.690, 0.892), (-1.000, 0.876)], 0.035, 5), 0.02, True)
        p.tube([(s * (float(out(a, b)) + 0.0004), a, b) for a, b in q], 0.0016, "black", 5, True)
        p.here((s * (float(out(y, z)) + 0.002), y, z), (0, 0, 90 * s)).round([(0.047, 0), (0.047, 0.004), (0.043, 0.006), (0.038, 0.005), (0, 0.005)], (0, 0, 0), black, _F, 32)
        p.hoop((0, -0.007, 0), 0.036, 0.0048, "sign #d5d7d6", "y", 32, 6).box((0, -0.007, 0), (0.030, 0.002, 0.007), "sign #d5d7d6", (0, 38, 0), 0.0005).box((0, -0.007, 0), (0.018, 0.002, 0.006), "sign #d5d7d6", (0, -52, 0), 0.0005).back()
        q = np.array([0.925, 1.17, float(edge(1.17)[1]) - 0.004])
        p.tube([q * m, (q + (0.002, 0.012, 0.10)) * m, (q + (-0.004, 0.035, 0.215)) * m], 0.0075, "glow #cfe6ff %g" % (9 if lights else 0.5), 8)
        _strap(p, np.array([q + (0.002, 0.016, -0.006), q + (0.004, 0.028, 0.10), q + (-0.002, 0.051, 0.220)]) * m, (0, 1, 0), 0.022, 0.010, black, 0.003)
        # words behind the wheel, small ones here and there
        y, z = -0.80, 0.447
        p.here((s * float(out(y, z)), y, z), (0, 0, 90 * s))
        n = len(p.verts)
        if words:
            p.text(words, (0, 0, 0), 0.125, "sign #c4d6dc", 0.0006, wide=0.45)
        p.back()
        for v in p.verts[n:]:  # laid on the sheet, which is bent
            v[:, 0] += s * (np.array([float(out(b, c)) for b, c in v[:, 1:]]) - float(out(y, z)) + 0.0030)
        y, z = 0.30, 0.330
        p.here((s * (float(out(y, z)) + 0.0095), y, z), (0, 0, 90 * s))
        _letters(p, "NIGHT RUN  04", (0, 0, 0), 0.026, "sign #b9c9d2", "narrow", 0.3, thick=0.0006)
        p.back()
        q = [(s * (float(out(y, 0.832)) + 0.004), y, 0.832) for y in (0.47, 0.51, 0.59, 0.63)]  # the handle, a flap in the door
        _strap(p, np.array(q), (0, 0, 1), 0.030, 0.006, "plastic #0f1012", 0.002)
        for at, wide, turn in ((front, 0.300, steer), (rear, 0.315, 0)):
            p.here((s * (1.040 - wide / 2), at, r), (0, 0, turn))
            _show_wheel(p, (0, 0, 0), r, wide, s, *wheels, trim)
            p.back()
        # the floor's edge in front: a splitter, and a bright line under the painted corner
        q = np.array([(s * x, y, 0.180) for x, y in _even_places([(0.0, -2.436), (0.35, -2.434), (0.52, -2.426), (0.650, -2.410), (0.695, -2.22), (0.79, -1.93)], 34)])
        t = np.gradient(q, axis=0)
        _strap(p, q, np.stack([-t[:, 1], t[:, 0], 0 * t[:, 0]], 1), 0.062, 0.028, black, 0.010)
        q = np.array([(s * 0.555, -2.408, 0.222)] + [(s * (float(out(y, 0.207)) + 0.004), y, 0.207) for y in np.linspace(-2.355, -1.955, 14)])
        _strap(p, q, (0, 0, 1), 0.014, 0.012, "sign " + trim, 0.002)
        q = np.array(_dense([tuple(k) for k in q], 0.02))
        _strap(p, q - (s * 0.018, -0.004, 0.014), (0, 0, 1), 0.050, 0.022, black, 0.006)
    # the mouth: a dark hollow, a blade across it with slots, a radiator behind
    p.box((0, -2.16, 0.38), (1.10, 0.05, 0.36), "black", edge=0.002)
    for i in range(8):
        p.box((0, -2.20, 0.275 + i * 0.028), (1.0, 0.012, 0.006), "zinc", (18, 0, 0), 0.001)
    lip = [(-0.50, -2.422, 0.184), (-0.25, -2.434, 0.202), (0, -2.438, 0.208), (0.25, -2.434, 0.202), (0.50, -2.422, 0.184)]
    top_ = [(-0.42, -2.335, 0.335), (-0.21, -2.305, 0.372), (0, -2.297, 0.386), (0.21, -2.305, 0.372), (0.42, -2.335, 0.335)]
    q = _net_of(lip, top_, [lip[0], top_[0]], [lip[-1], top_[-1]], 30, 6)
    _pressed(p, [q], "plastic #14181b", gap=0.0, lip=0.012)
    _strap(p, _bend_through(np.array(top_), 6) + (0, 0.012, 0.0), (0, 1, -0.2), 0.030, 0.012, "plastic #22262a", 0.004)
    for x in (-0.205, 0.0, 0.205):
        p.box((x, -2.4030, 0.2545), (0.112, 0.040, 0.0016), "glow #010101 1", (51.6, 0, 0), 0.0004).box((x, -2.4170, 0.2368), (0.116, 0.004, 0.005), "plastic #2c3236", (51.6, 0, 0), 0.001)
    p.box((0, -2.18, 0.180), (1.2, 0.36, 0.02), black, edge=0.004)
    # the emblem on the nose
    slope = lambda x, y: math.degrees(math.atan2(float(lid(x, y + 0.03) - lid(x, y - 0.03)), 0.06))
    y = -2.312
    p.here((0.0, y, float(lid(0.0, y)) + 0.002), (-(90 - slope(0, y)), 0, 0))
    p.hoop((0, 0, 0.0), 0.036, 0.0032, "sign #cfd8dc", "y", 36, 6)
    p.tube([(-0.016, -0.001, -0.022), (-0.016, -0.001, 0.022)], 0.0032, "sign #cfd8dc", 6).tube([(-0.014, -0.001, 0.0), (0.016, -0.001, 0.021)], 0.0032, "sign #cfd8dc", 6).tube([(-0.006, -0.001, 0.004), (0.018, -0.001, -0.021)], 0.0032, "sign #cfd8dc", 6)
    _letters(p, "KITSUNE", (0, -0.001, -0.056), 0.015, "sign #cfd8dc", "heavy", 0.11, thick=0.0008)
    p.back()
    # a dark plate in the lid: a round cover with a printed sign, a row of slots under the glass
    line = [(-0.500, -0.905), (-0.530, -1.02), (-0.518, -1.148), (-0.462, -1.252), (-0.285, -1.362), (-0.141, -1.402), (0.038, -1.425), (0.146, -1.412), (0.212, -1.333), (0.228, -1.219), (0.244, -1.08), (0.290, -0.942), (0.372, -0.835)]
    far = [(-0.500, -0.785), (-0.30, -0.842), (0.0, -0.876), (0.20, -0.862), (0.372, -0.812)]
    q = _net_of(line, far, [line[0], far[0]], [line[-1], far[-1]], 44, 12)
    _pressed(p, [top(q) + (0, 0, 0.004)], matt, gap=0.0, lip=0.012)
    x, y = -0.150, -1.195
    tilt = math.degrees(math.atan2(float(lid(x + 0.1, y) - lid(x - 0.1, y)), 0.2))
    p.here((x, y, float(lid(x, y)) + 0.006), (slope(x, y), -tilt, 0))
    p.round([(0.222, 0.0), (0.220, 0.007), (0.212, 0.009), (0.206, 0.003), (0.200, 0.003), (0.197, 0.0072), (0.190, 0.0082), (0.10, 0.0086), (0, 0.0088)], (0, 0, 0), "plastic #35322f", None, 72)
    p.hoop((0, 0, 0.0088), 0.150, 0.0009, "sign #a0948c", "z", 60, 4)
    for i in range(22):  # printed: dots in a row, red words
        k = -0.15 + i * 0.0143
        p.box((k, k * 0.35 - 0.02, 0.0095), (0.007, 0.003, 0.0006), "sign #b9aea6", (0, 0, 19), 0.0002)
    _letters(p, "HOT", (-0.055, 0.045, 0.0092), 0.040, "sign #a8433c", "heavy", 0.10, thick=0.0006, turn=(-90, 0, 19))
    for i, (w, k) in enumerate(((0.12, 0.010), (0.09, -0.004), (0.13, -0.075), (0.07, -0.090))):
        p.box((0.03 + 0.01 * i, k + 0.01, 0.0093), (w, 0.0045, 0.0006), "sign #8f3a34", (0, 0, 19), 0.0002)
    p.back()
    for i in range(13):
        x = -0.355 + i * 0.0605
        y = -0.905 - 0.030 * (1 - (x / 0.40) ** 2)
        z = float(lid(x, y))
        p.box((x, y, z + 0.010), (0.044, 0.060, 0.010), "black", (slope(x, y), 0, 0), 0.003).box((x + 0.030, y, z + 0.011), (0.012, 0.072, 0.020), "plastic #232426", (slope(x, y), 0, 16), 0.004)
    q = np.array([(x, -0.905 - 0.030 * (1 - (x / 0.40) ** 2)) for x in np.linspace(-0.40, 0.40, 13)])
    for k in (-0.040, 0.040):
        _strap(p, np.stack([q[:, 0], q[:, 1] + k, lid(q[:, 0], q[:, 1] + k) + 0.010], 1), (0, 1, 0.1), 0.014, 0.018, "plastic #2a2b2d", 0.004)
    # the cowl under the windscreen
    line = [(-0.800, -0.655, 0.942), (-0.58, -0.722, 0.936), (-0.35, -0.800, 0.930), (0, -0.868, 0.924), (0.35, -0.800, 0.930), (0.58, -0.722, 0.936), (0.800, -0.655, 0.942)]
    back_ = [(-0.785, -0.560, 0.958), (-0.40, -0.690, 0.946), (0, -0.770, 0.938), (0.40, -0.690, 0.946), (0.785, -0.560, 0.958)]
    q = _net_of(line, back_, [line[0], back_[0]], [line[-1], back_[-1]], 32, 3)
    _pressed(p, [q - (0, 0, 0.006)], matt, gap=0.0, lip=0.02)
    # the roof, its front beam, the windscreen
    A, B, C = (0.650, 0.075, 1.234), (0.645, 0.70, 1.205), (0.610, 1.0, 1.150)
    head = [(-0.650, 0.075, 1.234), (-0.32, 0.026, 1.248), (0, 0.012, 1.252), (0.32, 0.026, 1.248), (0.650, 0.075, 1.234)]
    tail = [(-0.610, 1.0, 1.150), (-0.30, 1.03, 1.172), (0, 1.04, 1.178), (0.30, 1.03, 1.172), (0.610, 1.0, 1.150)]
    sides_ = [[(k * x, y, z) for x, y, z in (A, (0.655, 0.40, 1.242), B, C)] for k in (-1, 1)]
    q = _net_of(head, tail, *sides_, 16, 14)
    q[..., 2] += 0.022 * np.sin(np.linspace(0, np.pi, 15))[:, None] * np.sin(np.linspace(0, np.pi, 17))[None]
    high = q[7]
    _pressed(p, [q], "plastic #6f6c67", gap=0.022, lip=0.02)
    _strap(p, _bend_through(np.array(head), 5), (0, 1, 0.3), 0.050, 0.028, grey, 0.008)
    for k in (4, 12):
        p.box(tuple(high[k] + (0, 0, 0.004)), (0.24, 0.34, 0.006), "plastic #232425", (-2, 0, 0), 0.002)
    foot = [(-0.775, -0.622, 0.960), (-0.40, -0.752, 0.947), (0, -0.835, 0.938), (0.40, -0.752, 0.947), (0.775, -0.622, 0.960)]
    q = _net_of(foot, head, [foot[0], (-0.725, -0.275, 1.107), head[0]], [foot[-1], (0.725, -0.275, 1.107), head[-1]], 18, 12)
    q[..., 1] -= 0.03 * np.sin(np.linspace(0, np.pi, 13))[:, None]
    i = (np.arange(12)[:, None] * 19 + np.arange(18)).ravel()
    p.add(q.reshape(-1, 3), np.stack([i, i + 1, i + 20, i + 19], 1), "glass #eef4f2 0.98 0.03 0.22", True)
    _strap(p, q[11, 1:-1] * 0.55 + q[10, 1:-1] * 0.45 - (0, 0, 0.012), (0, 1, 0.5), 0.075, 0.006, "glow #010101 1", 0.002)
    # behind the cabin: louvres over the engine, the deck, a lip at its end
    for i in range(7):
        y, z = 1.08 + i * 0.070, 1.140 - i * 0.034
        p.box((0, y, z), (1.10 + 0.045 * i, 0.105, 0.012), black, (3, 0, 0), 0.004)
    p.box((0, 1.30, 0.985), (1.05, 0.62, 0.02), "black", (-27, 0, 0), 0.002)
    deck = [_net_of([(x, 1.51, 0.896) for x in np.linspace(-0.80, 0.80, 5)], [(x, end, 0.796) for x in np.linspace(-0.74, 0.74, 5)], [(-0.80, 1.51, 0.896), (-0.74, end, 0.796)], [(0.80, 1.51, 0.896), (0.74, end, 0.796)], 14, 5)]
    skins.append(_pressed(p, deck, paint, tint=flat))
    for s in (1, -1):  # the round of the wing beside the deck
        a = np.array([(float(edge(y)[0]), float(y), float(edge(y)[1])) for y in np.linspace(1.505, end, 9)])
        b = np.stack([np.linspace(0.803, 0.743, 9), np.linspace(1.505, end, 9), np.linspace(0.897, 0.797, 9)], 1)
        k = np.linspace(0, 1, 6)[:, None, None]
        q = a * (1 - k) + b * k + np.array([0.25, 0, 1.0]) * 0.022 * np.sin(k * np.pi)
        _pressed(p, [q * (s, 1, 1)], paint, s, tint=flat)
    q = np.array([(x, end + 0.012 - 0.05 * abs(x / 0.86) ** 4, 0.808 - 0.045 * abs(x / 0.86) ** 4) for x in np.linspace(-0.85, 0.85, 25)])
    _strap(p, q, (0, 1, 0.55), 0.070, 0.016, black, 0.005)
    # the tail: a black panel with a red strip, a bumper, fins under it, two pipes
    plan = lambda grow: [(x, y + grow) for x, y in [(-0.880, end - 0.07), (-0.80, end + 0.020), (-0.55, end + 0.050), (0, end + 0.060), (0.55, end + 0.050), (0.80, end + 0.020), (0.880, end - 0.07)]]
    curve = lambda z, grow=0.0: [(x, y, z) for x, y in _bend_through(np.array(plan(grow)), 5)]
    _pressed(p, [_net_of(curve(0.590, -0.02), curve(0.765, -0.03), [curve(0.590, -0.02)[0], curve(0.765, -0.03)[0]], [curve(0.590, -0.02)[-1], curve(0.765, -0.03)[-1]], 30, 4)], black, lip=0.02)
    _pressed(p, [_net_of(curve(0.345, -0.03), curve(0.582, 0.012), [curve(0.345, -0.03)[0], curve(0.582, 0.012)[0]], [curve(0.345, -0.03)[-1], curve(0.582, 0.012)[-1]], 30, 6)], paint, tint=flat)
    _strap(p, np.array(curve(0.705, -0.008))[2:-2], (0, 0, 1), 0.050, 0.012, black, 0.003)
    _strap(p, np.array(curve(0.705, 0.001))[2:-2], (0, 0, 1), 0.026, 0.010, "glow #ff2412 %g" % (11 if lights else 0.25), 0.003)
    for i in range(5):
        p.box((0, end + 0.042, 0.612 + i * 0.013), (0.86, 0.008, 0.006), "black", edge=0.001)
    p.box((0, end - 0.04, 0.245), (1.50, 0.12, 0.20), "black", edge=0.01)
    for i in range(7):
        p.box((-0.60 + i * 0.20, end - 0.03, 0.215), (0.012, 0.26, 0.16), black, edge=0.003)
    for x in (-0.30, 0.30):
        p.round([(0.040, -0.12), (0.046, 0.0), (0.050, 0.004), (0.050, 0.010), (0.042, 0.010), (0.038, -0.10), (0, -0.10)], (x, end + 0.065, 0.275), "steel #6f6a64", (-90, 0, 0), 26, open=True)
    p.here((0, end + 0.070, 0.470), (4, 0, 180)).box((0, 0, 0), (0.36, 0.008, 0.115), "sign #c5c3b8", edge=0.004)
    _letters(p, "%d%s %d" % (luck.randint(1, 9), luck.choice("KLMRST"), luck.randint(100, 999)), (0, -0.0055, 0), 0.066, "sign #22262c", "heavy", 0.30, thick=0.001)
    p.back()
    # under it all, and the cabin
    p.box((0, -0.24, 0.205), (1.24, 3.80, 0.05), "black", edge=0.01).box((0, -0.10, 0.200), (1.72, 1.90, 0.05), "black", edge=0.01)
    dark, lime, cream = "plastic #1b1c1f", "gloss " + seats, "plastic #e4dfc4"
    p.box((-0.075, -0.655, 0.950), (0.92, 0.30, 0.030), "plastic #212326", (3, 0, -5), 0.012).box((0.275, -0.700, 0.967), (0.165, 0.105, 0.008), "black", (3, 0, -5), 0.004)
    for i in range(3):
        p.box((-0.33 + i * 0.062, -0.575 - i * 0.006, 0.968), (0.046, 0.050, 0.006), "black", (3, 0, -5), 0.003)
    for i in range(16):
        p.box((-0.44 + (i % 8) * 0.075 + luck.uniform(-0.01, 0.01), -0.655 - (i // 8) * 0.050 - (i % 8) * 0.006, 0.9665), (luck.uniform(0.010, 0.030), 0.005, 0.003), luck.choice(["sign #a9a49c", "sign #a9a49c", "sign #b5443c", "glow #ff5a3a 1.2"]), (3, 0, -5), 0.0006)
    p.box((-0.655, -0.30, 0.962), (0.22, 0.52, 0.036), cream, (0, 5, 9), 0.016).box((-0.60, -0.27, 0.930), (0.24, 0.50, 0.030), lime, (0, 5, 9), 0.012)
    p.box((0.520, -0.44, 0.950), (0.44, 0.52, 0.062), cream, (4, 0, -9), 0.022).box((0.50, -0.36, 0.978), (0.20, 0.24, 0.014), "plastic #8d877c", (4, 0, -9), 0.006)
    p.here((0, -0.165, 0.012))
    p.box((0, 0.90, 0.92), (1.10, 0.05, 0.36), lime, (-8, 0, 0), 0.02).box((0, 0.868, 0.94), (0.16, 0.02, 0.26), dark, (-8, 0, 0), 0.01)
    p.box((0, -1.25, 0.42), (1.02, 0.80, 0.34), "black", edge=0.01).box((0, 1.40, 0.50), (1.02, 0.86, 0.50), "black", edge=0.01).box((0, 1.06, 0.70), (1.42, 0.05, 0.60), dark, edge=0.01).box((0, 1.04, 1.03), (1.14, 0.05, 0.20), dark, edge=0.01)
    p.box((0, 0.32, 0.255), (1.60, 1.50, 0.03), "cloth #1a1b1d", edge=0.004)
    for s in (-1, 1):
        p.box((s * 0.845, 0.29, 0.60), (0.05, 1.30, 0.62), dark, edge=0.01).box((s * 0.812, 0.26, 0.80), (0.030, 0.95, 0.14), lime, edge=0.012).box((s * 0.800, 0.14, 0.66), (0.07, 0.42, 0.035), dark, edge=0.012)
        p.here((s * 0.310, 0.42, 0.330), (0, 0, 0), 1.10)
        _bucket_seat(p, (0, 0, 0), lime, frame=s < 0)
        p.back()
    p.box((0, -0.23, 0.78), (1.56, 0.40, 0.20), dark, edge=0.05).box((0, 0.17, 0.44), (0.22, 1.10, 0.26), dark, edge=0.04)
    p.box((0, -0.030, 0.815), (0.30, 0.012, 0.100), "glow #46c7c2 1.1", (-22, 0, 0), 0.003).box((-0.40, -0.035, 0.845), (0.26, 0.012, 0.050), "glow #ff6a3a 1.4", (-16, 0, 0), 0.003)
    p.here((-0.385, 0.09, 0.80), (68, 0, 0)).tube(_dense(_rounded([(-0.165, -0.105, 0), (0.165, -0.105, 0), (0.185, 0.04, 0), (0.13, 0.105, 0), (-0.13, 0.105, 0), (-0.185, 0.04, 0)], 0.05, 6), 0.02, True), 0.0135, "rubber", 10, True).box((0, -0.01, 0), (0.30, 0.055, 0.020), dark, edge=0.008).box((0, -0.01, 0.012), (0.10, 0.06, 0.012), lime, edge=0.006).back().rod((-0.385, 0.09, 0.80), (-0.385, -0.15, 0.72), 0.022, dark, 10)
    p.rod((0.0, 0.26, 0.56), (0.0, 0.24, 0.70), 0.008, "steel", 8).round([(0, -0.025), (0.020, -0.018), (0.026, 0.0), (0.018, 0.022), (0, 0.027)], (0.0, 0.24, 0.715), lime, None, 16)
    p.box((0, 0.36, 1.158), (0.16, 0.035, 0.045), dark, edge=0.01).back()
    # what years on the street did: scratches along the edges and across the sheets
    for v, f in skins:
        _scratch(p, v, f, int(8 + 24 * min(1.0, len(f) / 1500)), luck, long=(0.02, 0.17), wide=(0.0003, 0.0012))
        ends = np.array([k for k in f])  # near the rim most of all
        mid = v[ends].mean(1)
        low, high = v.min(0), v.max(0)
        near = ends[(np.minimum(np.abs(mid - low), np.abs(mid - high))[:, :2].min(1) < 0.045)]
        if len(near) > 8:
            _scratch(p, v, near, 4, luck, long=(0.01, 0.05))
    if lights:
        for s in (-1, 1):
            p.lamp((s * 0.60, -2.58, 0.55), power, "#fff3df", 0.22, 0.03, (s * 0.6, -8, 0.1))
        p.lamp((0, end + 0.10, 0.705), 6, "#ff2412", 1.5, 0.03, (0, 6, 0.4))


def _paint_of_car(color, flakes=0.0, dust=0.35, clear=1.0, chips=1.0, soft=0.0):
    name = "carpaint %s %g %g %g %g %g" % (color, flakes, dust, clear, chips, soft)
    if name not in _looks:
        _looks[name] = _lacquer(color, flakes, dust, clear, chips, soft)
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


class _CarBody:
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
    b = _CarBody(form, (-1.06, -2.78, 0.20), (1.06, 2.80, 1.62), 0.020)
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
