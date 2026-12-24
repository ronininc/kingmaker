# Machines: greeble() covers the sides of any form with plates, slats, pipes, hatches and small lamps, and the catalogue gets
# engines, robots, gauges and gears with the parts they really have. Runs after parts.py, in the same space.


def _cell(p, w, h, luck, body, deep, glow):
    """One rectangle of machinery, w wide and h high, that looks towards -y."""
    m, kind = min(w, h), luck.random()
    d = deep * luck.uniform(0.5, 1.0)
    bolt = min(0.012, max(0.0025, m * 0.035))
    corners = [(s * (w / 2 - bolt * 2.4), -d, t * (h / 2 - bolt * 2.4)) for s in (-1, 1) for t in (-1, 1)]
    e = min(0.006, m * 0.03)
    dark = "dark"
    if kind < 0.30:  # a plate with bolts, often with one more on it
        p.box((0, -d / 2, 0), (w * 0.96, d, h * 0.96), body, edge=e).bolts(corners, bolt)
        if luck.random() < 0.6:
            p.box((luck.uniform(-0.1, 0.1) * w, -d - d * 0.2, luck.uniform(-0.1, 0.1) * h), (w * luck.uniform(0.35, 0.7), d * 0.4, h * luck.uniform(0.35, 0.7)), body if luck.random() < 0.5 else dark, edge=e)
        for i in range(luck.randrange(3)):
            p.box((0, -d - 0.0005, h * (-0.32 + i * 0.07)), (w * 0.5, 0.002, h * 0.02), "black", None, 0.0002)
    elif kind < 0.48:  # slats over a dark hole
        p.frame((0, -d * 0.5, 0), (w * 0.94, h * 0.94), m * 0.08, d, body).box((0, -0.002, 0), (w * 0.88, 0.004, h * 0.88), "black", None, 0.0005)
        n = max(3, min(14, int(h / (m * 0.13))))
        for i in range(n):
            p.box((0, -d * 0.45, h * 0.76 * ((i + 0.5) / n - 0.5)), (w * 0.80, d * 0.12 + 0.001, h * 0.76 / n * 0.95), dark, (36, 0, 0), e * 0.3)
        p.bolts([(x * 1.0, -d, z) for x, _, z in corners], bolt * 0.8)
    elif kind < 0.62:  # pipes that come out and go in again
        n = luck.randint(2, max(2, min(5, int(w / (m * 0.2)))))
        for i in range(n):
            r = m * luck.uniform(0.035, 0.075)
            x = w * 0.8 * ((i + 0.5) / n - 0.5)
            out = d * 0.6 + r + luck.uniform(0, d * 0.5)
            p.bent([(x, 0, -h * 0.46), (x, -out, -h * 0.40), (x, -out, h * 0.40), (x, 0, h * 0.46)], r, luck.choice(["steel", "copper", dark, "rubber", body]), 10)
            for z in (-0.22, 0.22):
                p.tube([(x, -out, h * z - r), (x, -out, h * z + r)], r * 1.3, "steel", 10)
        for z in (-0.3, 0.3):
            p.box((0, -d * 0.3, h * z), (w * 0.94, d * 0.5, m * 0.07), dark, edge=e)
    elif kind < 0.74:  # a box with fins
        p.box((0, -d * 0.8, 0), (w * 0.8, d * 1.6, h * 0.8), body, edge=e)
        n = max(4, min(16, int(w / (m * 0.1))))
        for i in range(n):
            p.box((w * 0.74 * ((i + 0.5) / n - 0.5), -d * 1.9, 0), (w * 0.74 / n * 0.35, d * 0.7, h * 0.72), dark, edge=e * 0.3)
        p.box((0, -d * 0.1, 0), (w * 0.94, d * 0.2, h * 0.94), dark, edge=e)
    elif kind < 0.86:  # a round hatch, a port or a tank
        r = m * 0.40
        p.box((0, -d * 0.2, 0), (w * 0.95, d * 0.4, h * 0.95), body, edge=e).round([(r, d * 0.4), (r, d * 0.9), (r * 0.92, d * 1.05), (r * 0.80, d * 1.05), (r * 0.76, d * 0.6), (r * 0.3, d * 0.6), (r * 0.26, d * 0.8), (0, d * 0.8)], (0, 0, 0), luck.choice(["steel", dark, body]), _F, 32)
        p.bolts([(r * 0.86 * math.cos(a), -d * 1.05, r * 0.86 * math.sin(a)) for a in np.arange(8) * 0.785], bolt * 0.9)
        if luck.random() < 0.4:
            p.round([(r * 0.22, d * 0.8), (r * 0.20, d * 0.95), (0, d)], (0, 0, 0), "glow %s 6" % glow, _F, 20)
    elif kind < 0.94:  # hoses that hang
        p.box((0, -d * 0.2, 0), (w * 0.95, d * 0.4, h * 0.95), body, edge=e)
        for i in range(luck.randint(2, 4)):
            a, b = luck.uniform(-0.4, 0) * w, luck.uniform(0.05, 0.4) * w
            z = luck.uniform(-0.1, 0.4) * h
            line = _hang((a, -d * 0.6, z), (b, -d * 0.6, z + luck.uniform(-0.1, 0.1) * h), h * luck.uniform(0.15, 0.45), 16)
            line[:, 1] -= np.sin(np.linspace(0, np.pi, 16)) * d * 1.2
            p.tube(line, m * luck.uniform(0.02, 0.045), luck.choice(["rubber", "rubber", "cloth #7b2a26", "cloth #c9962a"]), 8)
            for q in (line[0], line[-1]):
                p.round([(m * 0.055, 0), (m * 0.055, d * 0.5), (m * 0.035, d * 0.6), (0, d * 0.6)], (q[0], -d * 0.4, q[2]), "steel", _F, 6, False)
    else:  # lamps, a label and a grip
        p.box((0, -d * 0.4, 0), (w * 0.96, d * 0.8, h * 0.96), body, edge=e).box((0, -d * 0.82, h * 0.3), (w * 0.7, d * 0.1 + 0.001, h * 0.05), "glow %s 7" % glow, edge=e * 0.2)
        p.text(luck.choice(["07", "A-3", "危険", "MK II", "NO STEP", "HOT", "24V"]), (0, -d * 0.81, -h * 0.05), m * 0.2, "paint " + luck.choice(["#d8d4c6", "#c23a22", "#c9a21c"]), 0.0008, wide=w * 0.7)
        p.bent([(-w * 0.25, -d * 0.7, -h * 0.3), (-w * 0.25, -d * 1.5, -h * 0.3), (w * 0.25, -d * 1.5, -h * 0.3), (w * 0.25, -d * 0.7, -h * 0.3)], m * 0.025, "steel", 8).bolts([(x, -d * 0.8, z) for x, _, z in corners], bolt)


def greeble(obj, size=None, much=1.0, color=None, glow="#22e6ff", seed=1, deep=None, sides="all"):
    """Covers the sides of any thing with machinery: plates with bolts, slats, pipes, hatches, hoses and small lamps, all
    real parts. size: about how wide one piece is; much: 0 to 1, how much of the thing is covered; sides: 'all', or some of
    'front back left right top bottom'."""
    luck, p = random.Random(seed * 37 + 5), _Parts(seed)
    bpy.context.view_layer.update()
    graph = bpy.context.evaluated_depsgraph_get()
    e = obj.evaluated_get(graph)
    at, to = obj.matrix_world.copy(), obj.matrix_world.inverted()
    box = [at @ Vector(c) for c in obj.bound_box]
    low, high = [Vector([f(q[k] for q in box) for k in range(3)]) for f in (min, max)]
    span = high - low
    size = size or max(0.02, sorted(span)[1] / 6)
    deep = deep or size * 0.11
    if color is None:
        m = obj.data.materials[0] if len(obj.data.materials) else None
        s = next((n for n in m.node_tree.nodes if n.type == "BSDF_PRINCIPLED"), None) if m and m.node_tree else None
        c = tuple(s.inputs["Base Color"].default_value[:3]) if s and not s.inputs["Base Color"].is_linked else None
        color = "#" + "".join("%02x" % round(255 * (v * 12.92 if v <= 0.0031308 else 1.055 * v ** (1 / 2.4) - 0.055)) for v in np.clip(c, 0, 1)) if c else "#8f9498"
    body = "paint " + color
    facing = {"front": ((1, 0, 0), (0, 0, 1), (0, -1, 0)), "back": ((-1, 0, 0), (0, 0, 1), (0, 1, 0)), "left": ((0, -1, 0), (0, 0, 1), (-1, 0, 0)), "right": ((0, 1, 0), (0, 0, 1), (1, 0, 0)), "top": ((1, 0, 0), (0, 1, 0), (0, 0, 1)), "bottom": ((1, 0, 0), (0, -1, 0), (0, 0, -1))}
    mid = (low + high) / 2

    def hit(spot, way):
        o = to @ spot
        ok, q, n, _ = e.ray_cast(o, (to.to_3x3() @ way).normalized())
        return (at @ q, (to.to_3x3().transposed() @ n).normalized()) if ok else (None, None)
    for name in (facing if sides == "all" else sides.split()):
        u, v, n = (Vector(q) for q in facing[name])
        w, h, out = (sum(abs(q[k]) * span[k] for k in range(3)) for q in (u, v, n))
        edge = min(size * 0.12, w * 0.04, h * 0.04)
        cells = [(-w / 2 + edge, -h / 2 + edge, w - edge * 2, h - edge * 2)]
        while cells:
            x, y, a, b = cells.pop()
            if max(a, b) > size * luck.uniform(1.0, 2.6) or max(a, b) > 3 * min(a, b) and max(a, b) > size * 0.8:
                t = luck.uniform(0.35, 0.65)
                cells += [(x, y, a * t, b), (x + a * t, y, a * (1 - t), b)] if a > b else [(x, y, a, b * t), (x, y + b * t, a, b * (1 - t))]
                continue
            if luck.random() > much:
                continue
            spots = [hit(mid + u * (x + a * i) + v * (y + b * j) + n * (out / 2 + size), -n) for i, j in ((0.06, 0.06), (0.94, 0.06), (0.94, 0.94), (0.06, 0.94), (0.5, 0.5))]
            if any(q is None for q, _ in spots):
                continue
            pts = [q for q, _ in spots]
            way = (pts[1] - pts[3]).cross(pts[2] - pts[0]) * -1
            if way.length < 1e-9:
                continue
            way.normalize()
            if way.dot(n) < 0:
                way = -way
            if way.dot(n) < 0.55 or any(k.dot(way) < 0.9 for _, k in spots) or max(abs((q - pts[4]).dot(way)) for q in pts) > min(a, b) * 0.05 + deep * 0.3:
                continue
            up = (pts[3] - pts[0] + pts[2] - pts[1])
            up = (up - way * up.dot(way)).normalized()
            right = up.cross(-way) * -1
            right = right if right.dot(pts[1] - pts[0]) > 0 else -right
            p.places.append((np.array([right, -way, up]).T, np.array(sum(pts[:4], Vector()) / 4), 1.0))
            _cell(p, (pts[1] - pts[0]).length / 0.88, (pts[3] - pts[0]).length / 0.88, luck, body if luck.random() < 0.75 else "dark", deep, glow)
            p.back()
    if not p.faces:
        return obj
    o = bpy.data.objects.new(obj.name + " machinery", p.done(obj.name + " machinery"))
    scene.collection.objects.link(o)
    o.parent, o.matrix_parent_inverse = obj, at.inverted()
    return o


# The catalogue --------------------------------------------------------------------------------------------------------------
@_part("jet engine", "turbine", "engine", "thruster", "reactor")
def _jet(p, long=3.0, r=0.62, glow="#ff8a3a", on=True):
    """It lies along y and looks towards -y; its middle is at the height of its own radius."""
    p.here((0, 0, r * 1.12))
    y0 = -long / 2
    turn = (90, 0, 0)  # what is turned from an outline goes along -y
    ring = lambda line, look, n=64: p.round(line, (0, 0, 0), look, (-90, 0, 0), n, open=True)
    ring([(r * 0.86, y0 + 0.02), (r * 0.94, y0 - 0.03), (r * 1.02, y0 + 0.02), (r * 1.05, y0 + 0.16), (r * 1.04, y0 + 0.55), (r * 1.0, y0 + 0.62)], "paint #a9adb0")
    ring([(r * 0.86, y0 + 0.02), (r * 0.84, y0 + 0.5)], "steel").round([(r * 0.86, 0), (0, 0)], (0, y0 + 0.44, 0), "black", _F, 48)
    ring([(0.0, y0 + 0.02), (r * 0.10, y0 + 0.08), (r * 0.20, y0 + 0.22), (r * 0.24, y0 + 0.36)], "steel", 40)
    p.tube([(r * (0.02 + 0.19 * t) * math.cos(t * 9), y0 + 0.018 + 0.30 * t ** 1.4 - 0.004, r * (0.02 + 0.19 * t) * math.sin(t * 9)) for t in np.linspace(0, 1, 30)], 0.007, "paint #e8e6dc", 5)
    for i in range(24):  # the blades of the fan
        p.here((0, 0, 0), (0, i * 15, 0))
        t = np.linspace(0, 1, 7)
        a = r * (0.22 + 0.62 * t)
        tilt, w = 0.5 + 0.7 * t, r * (0.10 + 0.05 * t)
        v = np.concatenate([np.stack([s * w * np.cos(tilt), y0 + 0.24 + s * w * np.sin(tilt) * 0.8 + 0.02 * np.sin(t * 3), a], 1) for s in (-1, 1)])
        k = np.arange(6)
        p.add(np.concatenate([v, v + np.array([0, 0.008, 0])]), np.concatenate([np.stack([k, k + 1, k + 8, k + 7], 1), np.stack([k + 14, k + 21, k + 22, k + 15], 1)]), "steel", True).back()
    y, luck = y0 + 0.62, p.chance
    for k, (w, rr, look) in enumerate([(0.26, 0.80, "steel"), (0.34, 0.70, "zinc"), (0.30, 0.62, "steel"), (0.42, 0.66, "copper #7a5a48"), (0.26, 0.74, "zinc"), (long - 2.55, 0.68, "steel")]):
        a = r * rr
        ring([(a * 1.0, y), (a * 1.09, y + 0.004), (a * 1.09, y + 0.03), (a, y + 0.034), (a * 0.985, y + w - 0.034), (a * 1.07, y + w - 0.03), (a * 1.07, y + w - 0.004), (a, y + w)], look)
        for i in range(28):
            q = i * 2 * math.pi / 28
            for yy in (y + 0.036, y + w - 0.036):
                p.round([(0.009, 0), (0.009, 0.012), (0, 0.013)], (a * 1.045 * math.cos(q), yy, a * 1.045 * math.sin(q)), "steel", (90 if yy > y + w / 2 else -90, 0, 0), 6, False)
        for i in range(10 if k in (1, 3) else 0):  # ribs or burners
            q = i * 2 * math.pi / 10
            p.here((a * 1.02 * math.cos(q), y + w / 2, a * 1.02 * math.sin(q)), (0, -math.degrees(q), 0)).box((0.02, 0, 0), (0.05, w * 0.6, 0.06), "dark", edge=0.008).round([(0.02, 0), (0.02, 0.06), (0.012, 0.08), (0, 0.08)], (0.04, 0, 0), "steel", (0, 90, 0), 8, False).back()
        y += w
    for i in range(16):  # pipes that run over the casing
        q, lo, hi = luck.uniform(0, 6.283), luck.uniform(0.65, 1.2), luck.uniform(1.4, long - 0.35)
        rad, look = luck.uniform(0.008, 0.022), luck.choice(["steel", "copper", "rubber", "steel"])
        line = [(r * (0.80 + 0.03 * math.sin(t * 5 + i)) * math.cos(q + 0.4 * math.sin(t * 2.2 + i)), y0 + lo + (hi - lo) * t, r * (0.80 + 0.03 * math.sin(t * 5 + i)) * math.sin(q + 0.4 * math.sin(t * 2.2 + i))) for t in np.linspace(0, 1, 12)]
        p.tube([np.array(line[0]) * (0.82, 1, 0.82), *line, np.array(line[-1]) * (0.82, 1, 0.82)], rad, look, 8)
        for t in (3, 8):
            p.box(line[t], (0.05, 0.03, 0.05), "zinc", (0, -math.degrees(q), 0), 0.004)
    for i, (q, yy) in enumerate(((0.9, 1.0), (2.3, 1.3), (4.1, 1.1), (5.4, 1.6), (3.3, 1.75))):  # boxes and pumps
        p.here((r * 0.80 * math.cos(q), y0 + yy, r * 0.80 * math.sin(q)), (0, 90 - math.degrees(q), 0)).box((0, 0, 0.05), (0.22, 0.26, 0.14), "paint #5d666a" if i % 2 else "dark", edge=0.012).round([(0.05, 0), (0.05, 0.05), (0.03, 0.06), (0.03, 0.09), (0, 0.09)], (0.03, 0.04, 0.12), "steel", None, 16).bolts([(s * 0.09, t * 0.11, 0.12) for s in (-1, 1) for t in (-1, 1)], 0.007, turn=(0, 0, 0)).box((0, -0.08, 0.121), (0.10, 0.05, 0.003), "paper #d9c14a").back()
    ring([(r * 0.60, y), (r * 0.56, y + 0.05), (r * 0.44, y + 0.34), (r * 0.42, y + 0.34), (r * 0.50, y + 0.04), (0.0, y + 0.02)], "steel #6f6258")
    for i in range(20):
        q = i * 2 * math.pi / 20
        p.rod((r * 0.585 * math.cos(q), y + 0.03, r * 0.585 * math.sin(q)), (r * 0.445 * math.cos(q), y + 0.33, r * 0.445 * math.sin(q)), 0.007, "dark", 5)
    if on:
        ring([(r * 0.40, y + 0.20), (0, y + 0.18)], "glow %s 14" % glow, 40).lamp((0, y + 0.5, 0), 90, glow, r * 0.7, r * 0.7, (0, y + 4, 0))
    p.back()
    for yy in (-long * 0.18, long * 0.22):  # what it stands on
        for s in (-1, 1):
            p.rod((s * r * 0.85, yy, 0.04), (s * r * 0.45, yy, r * 0.62), 0.03, "paint #c29a2e", 10).box((s * r * 0.85, yy, 0.02), (0.20, 0.16, 0.04), "paint #c29a2e").bolts([(s * r * 0.85 + t * 0.07, yy + k * 0.05, 0.04) for t in (-1, 1) for k in (-1, 1)], 0.009, turn=(0, 0, 0))
        p.box((0, yy, 0.04), (r * 1.7, 0.08, 0.06), "paint #c29a2e")


@_part("gear", "gears", "cog", "clockwork")
def _gears(p, r=0.3, thick=0.06):
    def one(at, r, n, look, turn):
        p.here(at, (0, 0, turn))
        t = math.pi / n
        rim = []
        for i in range(n):
            a = 2 * t * i
            for da, rr in ((-0.62, 0.90), (-0.30, 1.0), (0.30, 1.0), (0.62, 0.90)):
                rim.append((r * rr * math.cos(a + t * da), r * rr * math.sin(a + t * da)))
        rim = np.array(rim)
        m = len(rim)
        inner = rim / np.linalg.norm(rim, axis=1, keepdims=True) * r * 0.72
        v = np.concatenate([np.column_stack([q, np.full(m, z)]) for q, z in ((inner, 0), (rim, 0), (rim, thick), (inner, thick))])
        i, j = np.arange(m), np.roll(np.arange(m), -1)
        p.add(v, np.concatenate([np.stack([i + k * m, i + (k + 1) % 4 * m, j + (k + 1) % 4 * m, j + k * m], 1)[:, ::-1] for k in range(4)]), look)
        for k in range(5):
            p.box((r * 0.42 * math.cos(k * 1.2566), r * 0.42 * math.sin(k * 1.2566), thick / 2), (r * 0.66, r * 0.13, thick * 0.6), look, (0, 0, k * 72), 0.006)
        p.round([(r * 0.2, -0.01), (r * 0.2, thick + 0.012), (r * 0.12, thick + 0.018), (r * 0.12, thick + 0.05), (0, thick + 0.052)], (0, 0, 0), "steel", None, 28).back()
    one((0, 0, 0), r, 28, "copper #a8803c", 0)
    one((r * 1.36, 0, 0), r * 0.42, 12, "steel", 8)
    one((-r * 0.72, r * 1.08, 0.004), r * 0.36, 10, "copper #8a5a3a", 5)
    one((r * 1.36, 0, thick + 0.02), r * 0.72, 22, "steel #8a8d92", 3)


@_part("gauge", "pressure gauge", "dial")
def _gauge(p, r=0.09, color="#e8e3d2"):
    p.round([(r * 0.3, 0), (r * 0.9, 0.004), (r, 0.012), (r, 0.045), (r * 1.06, 0.050), (r * 1.06, 0.060), (r * 0.92, 0.062), (r * 0.90, 0.046)], (0, 0, 0), "copper #b08a4a", _F, 40).round([(r * 0.91, 0.044), (0, 0.044)], (0, 0, 0), "paper " + color, _F, 40)
    for i in range(41):
        a = math.radians(225 - i * 270 / 40)
        k = 0.12 if i % 10 == 0 else 0.07 if i % 5 == 0 else 0.04
        p.here((r * (0.86 - k / 2) * math.cos(a), -0.0452, r * (0.86 - k / 2) * math.sin(a)), (0, -math.degrees(a), 0)).box((0, 0, 0), (r * k, 0.0008, r * (0.022 if i % 5 == 0 else 0.012)), "black", None, 0.0001).back()
        if i % 10 == 0:
            p.text(str(i // 10 * 25), (r * 0.60 * math.cos(a), -0.0454, r * 0.60 * math.sin(a)), r * 0.13, "black", 0.0004)
    a = math.radians(p.chance.uniform(-20, 200))
    p.here((0, -0.048, 0), (0, -math.degrees(a), 0)).plate([(-0.25 * r, -0.02 * r), (0.72 * r, 0), (-0.25 * r, 0.02 * r)], (0, 0, 0), 0.0015, "paint #b3202a").back().round([(r * 0.07, 0.046), (r * 0.06, 0.054), (0, 0.055)], (0, 0, 0), "steel", _F, 16)
    p.text("bar", (0, -0.0454, -r * 0.34), r * 0.12, "black", 0.0004).round([(r * 0.92, 0.056), (0, 0.058)], (0, 0, 0), "glass #f2f6f8", _F, 40).rod((0, -0.02, -r), (0, -0.02, -r * 1.7), r * 0.12, "copper #b08a4a", 6)


def _joint(p, at, r, wide, look="dark", axis="x"):
    """A round joint with a cap, a ring and bolts on both sides."""
    turn = {"x": (0, 90, 0), "y": (90, 0, 0), "z": (0, 0, 0)}[axis]
    w = wide / 2
    p.round([(0, -w - r * 0.10), (r * 0.42, -w - r * 0.10), (r * 0.50, -w), (r * 0.86, -w), (r, -w * 0.86), (r, -w * 0.30), (r * 0.92, -w * 0.26), (r * 0.92, w * 0.26), (r, w * 0.30), (r, w * 0.86), (r * 0.86, w), (r * 0.50, w), (r * 0.42, w + r * 0.10), (0, w + r * 0.10)], at, look, turn, 36)
    p.here(at, turn)
    for s in (-1, 1):
        for i in range(8):
            a = i * 0.785
            p.round([(r * 0.07, 0), (r * 0.07, r * 0.06), (0, r * 0.065)], (r * 0.68 * math.cos(a), r * 0.68 * math.sin(a), s * w), "steel", (0, 0 if s > 0 else 180, 0), 6, False)
    p.back()


def _piston(p, a, b, r, part=0.55):
    """A pushing rod between two places: a sleeve, a bright rod and an eye at each end."""
    a, b = np.array(a, float), np.array(b, float)
    way = (b - a) / np.linalg.norm(b - a)
    m = a + (b - a) * part
    p.rod(a, m, r, "dark", 14).rod(m - way * r, m + way * r * 0.5, r * 1.18, "steel", 14).rod(m, b, r * 0.55, "steel #d5d8db", 12).rod(a, a + way * r * 1.4, r * 1.15, "steel", 14)
    for q in (a, b):
        p.round([(0, -r * 0.9), (r * 0.95, -r * 0.9), (r * 0.95, r * 0.9), (0, r * 0.9)], q, "dark", (0, 90, 0), 14)


@_part("robot", "android", "mech", "humanoid robot", "droid")
def _robot(p, color=None, glow="#22e6ff", high=2.1):
    """Pale shells over a dark mechanism, every joint with its pistons and hoses. It looks towards -y."""
    luck, a = p.chance, "gloss " + (color or "#c9ccce")
    p.here((0, 0, 0), (0, 0, 0), high / 2.1)
    hose = lambda pts, r=0.011, look="rubber": p.bent(pts, r, look, 8, 0.05)
    for s in (-1, 1):
        x, y = s * 0.155, s * -0.10
        # foot
        p.box((x, y - 0.05, 0.028), (0.135, 0.33, 0.045), "rubber", edge=0.012).box((x, y - 0.13, 0.072), (0.128, 0.17, 0.055), a, (10, 0, 0), 0.018).box((x, y + 0.08, 0.075), (0.10, 0.11, 0.07), "dark", edge=0.012)
        for i in range(4):
            p.box((x, y - 0.05 - i * 0.028, 0.104 - i * 0.004), (0.10, 0.012, 0.012), "dark")
        ankle, knee, hip = (x, y + 0.03, 0.155), (x, y * 0.4 - 0.075, 0.60), (s * 0.135, 0.0, 1.03)
        _joint(p, ankle, 0.045, 0.12)
        _joint(p, knee, 0.068, 0.145)
        _joint(p, hip, 0.085, 0.13)
        # shin: a bone, a shell in front, calf pistons behind
        p.tube([ankle, knee], 0.030, "dark", 12)
        A, K, H = np.array(ankle), np.array(knee), np.array(hip)
        up = (K - A) / np.linalg.norm(K - A)

        def shell(base, way, long, w0, w1, d0, d1, front, look, open_=0.62, n=26):
            t = np.linspace(0, 1, 13)
            side = np.array([1.0, 0, 0])
            out = np.cross(way, side) * front
            u = np.linspace(-1, 1, n)
            bulge = np.sin(np.pi * np.clip(t * 0.92 + 0.06, 0, 1)) ** 0.5
            for inner in (0.0, 0.012):
                v = []
                for k, b in zip(t, bulge):
                    w, d = (w0 + (w1 - w0) * k) * (0.72 + 0.28 * b) - inner, (d0 + (d1 - d0) * k) * (0.72 + 0.28 * b) - inner
                    q = u * math.pi * open_
                    v.append(base + way * long * k + side * np.sin(q)[:, None] * w + out * np.cos(q)[:, None] * d)
                i = (np.arange(12)[:, None] * n + np.arange(n - 1)).ravel()
                f = np.stack([i, i + 1, i + n + 1, i + n], 1)
                p.add(np.concatenate(v), f if inner == 0 else f[:, ::-1], look, True)
        shell(A + up * 0.07, up, 0.30, 0.056, 0.078, 0.062, 0.088, 1, a)
        shell(A + up * 0.10, up, 0.24, 0.046, 0.066, 0.070, 0.100, -1, a, 0.42)
        p.box(tuple(A + up * 0.22 + np.array([0, -0.093, 0])), (0.030, 0.012, 0.13), "dark", (math.degrees(math.atan2(-up[1], up[2])), 0, 0)).box(tuple(A + up * 0.22 + np.array([0, -0.100, 0])), (0.008, 0.006, 0.10), "glow %s 5" % glow, (math.degrees(math.atan2(-up[1], up[2])), 0, 0), 0.001)
        for t in (-1, 1):
            _piston(p, A + np.array([t * 0.042, 0.045, 0.01]), K + np.array([t * 0.046, 0.075, -0.05]), 0.013)
        hose([tuple(A + np.array([s * 0.062, 0.02, 0.02])), tuple(A + np.array([s * 0.085, 0.05, 0.16])), tuple(K + np.array([s * 0.085, 0.06, -0.10])), tuple(K + np.array([s * 0.05, 0.05, 0.05]))])
        # thigh
        p.tube([knee, hip], 0.040, "dark", 14)
        up = (H - K) / np.linalg.norm(H - K)
        p.round([(0.078, -0.012), (0.082, 0.0), (0.070, 0.022), (0.040, 0.034), (0, 0.036)], tuple(K + np.array([0, -0.045, 0.01])), a, (78, 0, 0), 28)
        shell(K + up * 0.085, up, 0.30, 0.076, 0.100, 0.082, 0.108, 1, a)
        shell(K + up * 0.11, up, 0.24, 0.070, 0.090, 0.085, 0.110, -1, a, 0.45)
        for t in (-1, 1):
            _piston(p, K + np.array([t * 0.060, 0.03, 0.05]), H + np.array([t * 0.055, 0.075, -0.06]), 0.017)
            p.bolts([tuple(K + up * h + np.array([t * 0.062, -0.088, 0])) for h in (0.15, 0.32)], 0.007)
        hose([tuple(K + np.array([s * 0.07, 0.03, 0.06])), tuple(K + np.array([s * 0.115, 0.03, 0.17])), tuple(H + np.array([s * 0.11, 0.04, -0.13])), tuple(H + np.array([s * 0.03, 0.09, 0.0]))], 0.012)
    # hips and spine
    p.box((0, 0, 1.05), (0.20, 0.15, 0.13), "dark", edge=0.025).box((0, -0.075, 1.05), (0.13, 0.035, 0.15), a, edge=0.018).box((0, 0.085, 1.07), (0.16, 0.04, 0.12), a, edge=0.016)
    for i in range(7):
        z = 1.13 + i * 0.026
        p.round([(0.066, 0), (0.074, 0.005), (0.074, 0.016), (0.066, 0.021), (0.050, 0.021)], (0, 0.01, z), "steel #5d6166" if i % 2 else "dark", None, 26)
    for s in (-1, 1):
        _piston(p, (s * 0.085, -0.03, 1.10), (s * 0.115, -0.045, 1.33), 0.014)
        _piston(p, (s * 0.075, 0.07, 1.11), (s * 0.10, 0.08, 1.33), 0.012)
        hose([(s * 0.05, -0.08, 1.12), (s * 0.075, -0.115, 1.20), (s * 0.06, -0.10, 1.30)], 0.009, "cloth #7b2a26" if s > 0 else "rubber")
    # chest: rings that go up from the waist to the neck, in front of a dark core
    p.box((0, 0.0, 1.42), (0.30, 0.19, 0.26), "dark", edge=0.04)
    rings = [(1.30, 0.115, 0.090), (1.335, 0.150, 0.118), (1.40, 0.190, 0.142), (1.48, 0.212, 0.148), (1.555, 0.198, 0.128), (1.60, 0.150, 0.098), (1.615, 0.090, 0.070)]
    h = np.array(rings)

    def plate(u, v, a0, a1, z0, z1, off=0.0):
        z = z0 + (z1 - z0) * v
        q = np.radians(a0 + (a1 - a0) * u)
        w, d = np.interp(z, h[:, 0], h[:, 1]) + off, np.interp(z, h[:, 0], h[:, 2]) + off
        s, c = np.sin(q), np.cos(q)
        return w * np.sign(s) * np.abs(s) ** 0.72, -d * np.sign(c) * np.abs(c) ** 0.72, z
    for a0, a1, z0, z1, look, off in ((-46, -3, 1.375, 1.605, a, 0.012), (3, 46, 1.375, 1.605, a, 0.012), (-88, -50, 1.36, 1.59, a, 0.008), (50, 88, 1.36, 1.59, a, 0.008), (92, 176, 1.36, 1.60, a, 0.010), (184, 268, 1.36, 1.60, a, 0.010), (-60, 60, 1.305, 1.365, "dark", 0.014), (120, 240, 1.305, 1.35, a, 0.010)):
        p.sheet(lambda u, v: plate(u, v, a0, a1, z0, z1, off), 18, 14, look).sheet(lambda u, v: plate(1 - u, v, a0, a1, z0, z1, off - 0.012), 18, 14, "dark")
    p.round([(0.040, 0.0), (0.044, 0.010), (0.034, 0.016), (0.031, 0.008)], (0, -0.158, 1.47), "steel", _F, 32).round([(0.031, 0.006), (0.020, 0.014), (0, 0.016)], (0, -0.158, 1.47), "glow %s 9" % glow, _F, 28).lamp((0, -0.24, 1.47), 3.0, glow, 0.04)
    for s in (-1, 1):
        for i in range(4):
            p.box((s * 0.115, -0.158 + i * 0.002, 1.405 + i * 0.016), (0.060, 0.008, 0.006), "black", (0, s * -8, s * 18), 0.0005)
        p.bolts([(s * 0.05, -0.162, 1.575), (s * 0.158, -0.128, 1.42)], 0.007)
    p.text("K-07", (0.105, -0.166, 1.525), 0.026, "paint #23272b", 0.001, turn=(0, 0, 20))
    p.box((0, 0.175, 1.47), (0.22, 0.07, 0.22), "dark", edge=0.02)
    for s in (-1, 1):  # on its back
        p.round([(0.034, 0), (0.038, 0.01), (0.038, 0.20), (0.022, 0.225), (0, 0.23)], (s * 0.062, 0.225, 1.36), "steel", None, 22).tube([(s * 0.062, 0.225, 1.59), (s * 0.075, 0.20, 1.66), (s * 0.045, 0.07, 1.67)], 0.010, "rubber", 8)
    # arms
    for s in (-1, 1):
        S_ = np.array((s * 0.262, 0.0, 1.535))
        E = S_ + np.array((s * 0.055, 0.035, -0.29))
        W = E + np.array((s * 0.005, -0.10 if s > 0 else -0.17, -0.235 if s > 0 else -0.19))
        p.rod((s * 0.17, 0, 1.535), tuple(S_), 0.034, "steel", 14)
        _joint(p, tuple(S_), 0.062, 0.115)
        up = (E - S_) / np.linalg.norm(E - S_)
        p.tube([S_, E], 0.027, "dark", 12)

        def pad(u, v):  # the round shell over the shoulder
            q, r_ = (u - 0.5) * math.pi * 1.25, math.pi * 0.5 * v
            return S_[0] + s * (0.092 * np.cos(q) * np.sin(r_) * 0.95 + 0.012), S_[1] + 0.098 * np.sin(q) * np.sin(r_), S_[2] + 0.010 + 0.105 * np.cos(r_) - 0.055 * v ** 3
        p.sheet(pad if s > 0 else (lambda u, v: pad(1 - u, v)), 26, 14, a)
        p.box((S_[0] + s * 0.096, S_[1], S_[2] + 0.004), (0.010, 0.07, 0.010), "glow %s 5" % glow, (0, s * 8, 0), 0.001)
        shell(S_ + up * 0.095, up, 0.155, 0.052, 0.046, 0.055, 0.049, 1, a, 0.55)
        shell(S_ + up * 0.095, up, 0.155, 0.052, 0.046, 0.055, 0.049, -1, a, 0.40)
        _joint(p, tuple(E), 0.044, 0.095)
        _piston(p, S_ + np.array([0, 0.055, -0.07]), E + np.array([0, 0.050, 0.03]), 0.011)
        way = (W - E) / np.linalg.norm(W - E)
        p.tube([E, W], 0.022, "dark", 12)
        shell(E + way * 0.055, way, 0.17, 0.050, 0.038, 0.054, 0.040, 1, a, 0.60)
        shell(E + way * 0.065, way, 0.15, 0.048, 0.036, 0.052, 0.038, -1, a, 0.42)
        hose([tuple(S_ + np.array([s * 0.03, 0.06, -0.05])), tuple(S_ + np.array([s * 0.075, 0.09, -0.17])), tuple(E + np.array([s * 0.05, 0.06, 0.02])), tuple(E + way * 0.12 + np.array([s * 0.035, 0.03, 0]))], 0.008)
        _joint(p, tuple(W), 0.026, 0.062)
        # hand
        q = way * 0.6 + np.array([0, -0.15, -0.5])
        q /= np.linalg.norm(q)
        palm = W + q * 0.055
        p.box(tuple(palm), (0.030, 0.072, 0.085), "dark", (math.degrees(math.atan2(-q[1], -q[2])) * -1, 0, 0), 0.010).box(tuple(palm + np.array([s * 0.019, 0, 0])), (0.012, 0.062, 0.068), a, (math.degrees(math.atan2(-q[1], -q[2])) * -1, 0, 0), 0.006)
        fwd = np.cross(q, (1.0, 0, 0))
        for i in range(4):
            root = palm + q * 0.045 + fwd * (0.027 - i * 0.018)
            curl = [root, root + q * 0.034 + np.array([-s * 0.002, 0, 0]), root + q * 0.056 + np.array([-s * 0.014, 0, 0]), root + q * 0.066 + np.array([-s * 0.032, 0, 0])]
            for k in range(3):
                p.rod(curl[k], curl[k + 1], 0.0080 - k * 0.0008, a if k % 2 == 0 else "dark", 8).round([(0, -0.009), (0.009, -0.009), (0.009, 0.009), (0, 0.009)], tuple(curl[k]), "steel", (90, 0, 0), 10)
        root = palm + fwd * 0.040
        p.rod(root, root + q * 0.030 + fwd * 0.014 + np.array([-s * 0.010, 0, 0]), 0.0085, a, 8).rod(root + q * 0.030 + fwd * 0.014 + np.array([-s * 0.010, 0, 0]), root + q * 0.054 + fwd * 0.010 + np.array([-s * 0.022, 0, 0]), 0.0075, "dark", 8)
    # neck and head
    for i in range(5):
        p.round([(0.036, 0), (0.041, 0.004), (0.041, 0.012), (0.036, 0.016), (0.02, 0.016)], (0, 0.0, 1.612 + i * 0.017), "steel" if i % 2 else "dark", None, 24)
    for s in (-1, 1):
        _piston(p, (s * 0.055, -0.03, 1.60), (s * 0.045, -0.025, 1.72), 0.008)
        p.tube([(s * 0.04, 0.05, 1.60), (s * 0.055, 0.075, 1.66), (s * 0.04, 0.06, 1.74)], 0.008, "rubber", 8)
    p.here((0, -0.012, 1.80), (luck.uniform(-6, 6), 0, luck.uniform(-16, 16)))
    skull = lambda u, v, k=1.0, a0=0.0, a1=360.0, v0=0.0, v1=1.0: (lambda q, r_: (k * 0.082 * np.sin(q) * np.sin(r_) ** 0.75, k * (0.108 * -np.cos(q) * np.sin(r_) ** 0.75 + 0.006), k * 0.118 * np.cos(r_) * (1 + 0.06 * np.cos(q))))(np.radians(a0 + (a1 - a0) * u), np.pi * (0.03 + 0.94 * (v0 + (v1 - v0) * v)))
    p.sheet(lambda u, v: skull(u, 1 - v, 0.93), 44, 26, "dark")
    for a0, a1, v0, v1 in ((62, 298, 0.0, 0.56), (-60, 60, 0.0, 0.30), (-46, 46, 0.62, 0.92), (64, 150, 0.58, 0.86), (210, 296, 0.58, 0.86)):
        p.sheet(lambda u, v: skull(1 - u, v, 1.0, a0, a1, v0, v1), 26, 12, a)
    p.sheet(lambda u, v: skull(1 - u, v, 0.985, -58, 58, 0.315, 0.605), 26, 10, "mirror #0c0f13")
    p.sheet(lambda u, v: skull(1 - u, v, 1.0, -40, 40, 0.445, 0.470), 26, 2, "glow %s 10" % glow)
    for s in (-1, 1):
        p.round([(0.032, 0), (0.034, 0.008), (0.024, 0.018), (0.012, 0.018), (0.010, 0.012), (0, 0.012)], (s * 0.078, 0.008, 0.0), "steel", (0, s * 90, 0), 26).rod((s * 0.09, 0.03, 0.02), (s * 0.095, 0.055, 0.15), 0.0035, "dark", 6)
        for i in range(3):
            p.box((s * 0.030, -0.103 + i * 0.004, -0.045 - i * 0.012), (0.022, 0.006, 0.005), "black", None, 0.0005)
    p.back().back()


@_part("spaceship", "space ship", "gunship", "flying car", "aerodyne", "dropship", "starship", "fighter")
def _ship(p, color="#7d858a", glow="#4ad8ff", long=9.0, lights=True, power=260):
    """A flying machine with four engines, a cockpit and years of use. It looks towards -y; its belly is at z = 0."""
    a, luck = "paint " + color, p.chance
    k = long / 9.0
    p.here((0, 0, 0), (0, 0, 0), k)
    keys = np.array([(-4.5, 0.42, 0.55, 0.62), (-4.2, 0.72, 0.42, 0.92), (-3.2, 1.05, 0.25, 1.45), (-2.2, 1.22, 0.18, 1.98), (-0.8, 1.35, 0.14, 2.10), (1.2, 1.38, 0.14, 2.05), (2.8, 1.20, 0.22, 1.90), (3.9, 0.95, 0.45, 1.70), (4.4, 0.70, 0.70, 1.45)])  # y, half width, belly, back
    m, n = 46, 25
    ys = np.linspace(-4.5, 4.4, m)
    w, lo, hi = (np.interp(ys, keys[:, 0], keys[:, c]) for c in (1, 2, 3))
    line = np.array([(0.0, 0.0), (0.45, 0.0), (0.72, 0.04), (0.92, 0.20), (1.0, 0.40), (0.98, 0.58), (0.80, 0.80), (0.62, 0.95), (0.30, 1.0), (0.0, 1.0)])
    t = np.linspace(0, len(line) - 1, 13)
    half = np.stack([np.interp(t, np.arange(len(line)), line[:, c]) for c in (0, 1)], 1)
    ring = np.concatenate([half, half[-2:0:-1] * (-1, 1)])
    n = len(ring)
    v = np.concatenate([np.stack([ring[:, 0] * w[i], np.full(n, ys[i]), lo[i] + ring[:, 1] * (hi[i] - lo[i])], 1) for i in range(m)])
    i, j = np.meshgrid(np.arange(m - 1), np.arange(n), indexing="ij")
    f = np.stack([i * n + j, i * n + (j + 1) % n, (i + 1) * n + (j + 1) % n, (i + 1) * n + j], -1).reshape(-1, 4)
    win = ((ys[i] > -3.75) & (ys[i] < -2.05) & (np.isin(j, (8, 9, 10, 11, 12, 13, 14, 15, 16)))).ravel()
    p.add(v, f[~win], a, True).add(v, f[win], "mirror #10151b", True).add(v[:n], [list(range(n))[::-1]], "dark").add(v[-n:], [list(range(n))], "dark")
    for q in (-3.72, -3.15, -2.6, -2.08):  # the frame of the cockpit
        c = int(np.argmin(np.abs(ys - q)))
        p.tube(v[c * n + 7: c * n + 18] * (1.004, 1, 1.004), 0.024, "dark", 8)
    for c in (8, 12, 16):
        p.tube(v[[r * n + c for r in range(m) if -3.76 < ys[r] < -2.0]] * (1.004, 1, 1.004), 0.020, "dark", 8)
    for q in (-1.5, -0.4, 0.9, 2.1, 3.2):  # where its plates meet
        c = int(np.argmin(np.abs(ys - q)))
        p.tube(v[[c * n + r for r in range(n)]] * (1.001, 1, 1.001), 0.009, "black", 5, True)
    for s in (-1, 1):
        for y, size in ((-1.9, 0.52), (2.6, 0.60)):  # engines that tip
            q = (s * 2.15, y, 1.05)
            p.box((s * 1.55, y, 1.10), (0.9, 0.42, 0.20), a, edge=0.04).box((s * 1.55, y, 1.24), (0.7, 0.24, 0.10), "dark", edge=0.02)
            p.here(q, (180 - 8 * (1 if y < 0 else -1), 0, 0))
            r = size
            p.round([(r * 0.80, -0.62), (r * 0.96, -0.70), (r * 1.06, -0.60), (r * 1.10, -0.30), (r * 1.06, 0.20), (r * 0.90, 0.55), (r * 0.72, 0.72), (r * 0.68, 0.70), (r * 0.80, 0.30), (r * 0.84, -0.3), (r * 0.80, -0.62)], (0, 0, 0), a, None, 44).round([(r * 0.70, 0.52), (0, 0.50)], (0, 0, 0), "glow %s %d" % (glow, 12 if lights else 0.3), None, 32).round([(r * 0.82, -0.44), (0, -0.44)], (0, 0, 0), "black", None, 32)
            for b in range(16):
                p.here((0, 0, -0.52), (0, 0, b * 22.5)).box((r * 0.45, 0, 0), (r * 0.72, 0.012, 0.10), "steel", (32, 0, 0), 0.002).back()
            p.round([(r * 0.22, -0.40), (r * 0.18, -0.62), (0, -0.70)], (0, 0, 0), "dark", None, 24)
            for b in range(12):
                g_ = b * math.pi / 6
                p.box((r * 1.09 * math.cos(g_), r * 1.09 * math.sin(g_), -0.05), (0.05, 0.13, 0.42), "dark" if b % 3 else a, (0, 0, math.degrees(g_)), 0.012)
            p.back()
            if lights:
                p.lamp((q[0], q[1], 0.15), power * k * k, glow, r, r, (q[0], q[1], -4))
        # what hangs on its sides
        for y0, z0, w0, h0 in ((-0.2, 1.10, 0.90, 0.55), (0.95, 1.05, 0.70, 0.60), (0.4, 0.45, 1.3, 0.22), (3.35, 1.0, 0.6, 0.4)):
            xx = float(np.interp(y0, keys[:, 0], keys[:, 1]))
            p.here((s * xx * 0.985, y0, z0), (0, 0, 90 * s))
            _cell(p, w0, h0, luck, a if luck.random() < 0.6 else "dark", 0.07, glow)
            p.back()
        p.box((s * 1.36, 0.35, 1.52), (0.03, 1.4, 0.05), "glow %s 4" % glow, (0, s * -14, 0), 0.004).text(luck.choice(["AV-07", "警備", "N 412"]), (s * 1.395, 1.75, 1.05), 0.36, "paint #d8d4c6", 0.003, turn=(0, 0, 90 * s))
        p.box((s * 0.62, -4.22, 0.72), (0.34, 0.16, 0.05), "glow #eef4ff %d" % (30 if lights else 1), (0, 0, s * 18), 0.006)
        p.rod((s * 0.7, 4.0, 1.5), (s * 1.05, 4.9, 2.35), 0.05, a, 8).box((s * 0.95, 4.55, 2.05), (0.05, 0.75, 0.75), a, (-24, s * 18, 0), 0.014).box((s * 1.12, 4.82, 2.42), (0.03, 0.05, 0.05), "glow %s 30" % ("#ff2418" if s < 0 else "#2affa0"), None, 0.004)
        for y0 in (-1.2, 1.9):  # skids
            p.bent([(s * 0.7, y0, 0.25), (s * 1.0, y0, -0.05), (s * 1.0, y0 - 0.4, -0.22)], 0.045, "dark", 10)
        if lights:
            p.lamp((s * 0.62, -4.45, 0.72), power * 0.8 * k * k, "#e6f0ff", 0.3, 0.1, (s * 0.8, -11, -2.5))
    for y0, w0, d0, h0 in ((-0.7, 1.0, 0.9, 0.16), (0.6, 1.3, 1.1, 0.12), (2.1, 0.9, 1.2, 0.18)):  # its back
        z0 = float(np.interp(y0, keys[:, 0], keys[:, 3]))
        p.box((0, y0, z0 + h0 / 2 - 0.02), (w0, d0, h0), a if luck.random() < 0.6 else "dark", edge=0.03)
        for c in range(6):
            p.box((0, y0 - d0 * 0.35 + c * d0 * 0.14, z0 + h0), (w0 * 0.8, 0.03, 0.05), "dark", (30, 0, 0), 0.004)
    p.rod((0.25, 1.1, 2.05), (0.27, 1.3, 3.0), 0.012, "steel", 6).round([(0.14, 0), (0.16, 0.05), (0.10, 0.12), (0, 0.14)], (-0.3, 1.0, 2.1), "plastic #c9ccca", None, 24)
    p.box((0, 4.42, 1.05), (0.9, 0.05, 0.3), "black").box((0, 4.45, 1.05), (0.8, 0.02, 0.06), "glow #ff2418 9", None, 0.004)
    p.back()


@_part("robot arm", "industrial robot", "welding robot", "crane arm")
def _arm(p, color="#d9731e", high=2.4):
    a = "paint " + color
    s = high / 2.4
    p.here((0, 0, 0), (0, 0, 0), s)
    p.round([(0.42, 0), (0.42, 0.05), (0.32, 0.07), (0.30, 0.20), (0.33, 0.22), (0.33, 0.30), (0.27, 0.34), (0.26, 0.46), (0, 0.46)], (0, 0, 0), "dark", None, 44).bolts([(0.37 * math.cos(q), 0.37 * math.sin(q), 0.05) for q in np.arange(10) * 0.628], 0.018, turn=(0, 0, 0))
    one, two, three, four = (0, 0.02, 0.72), (0, 0.35, 1.72), (0, -0.75, 2.08), (0, -1.02, 1.72)
    p.box((0, 0.03, 0.55), (0.44, 0.50, 0.34), a, edge=0.05)
    for t in (-1, 1):
        p.plate([(-0.20, -0.32), (0.20, -0.32), (0.17, 0.10), (0.08, 0.20), (-0.08, 0.20), (-0.17, 0.10)], (t * 0.24, 0.02, 0.72), 0.07, a, (0, 0, 90))
    _joint(p, one, 0.17, 0.60)
    for t in (-1, 1):  # the lower arm: two sides with a hollow between them
        p.here((t * 0.135, 0.185, 1.22), (-18.3, 0, 0)).box((0, 0, 0), (0.075, 0.24, 1.02), a, edge=0.03).box((t * 0.042, 0, 0), (0.012, 0.13, 0.62), "dark", edge=0.004).back()
    _joint(p, two, 0.15, 0.46)
    _piston(p, (0, 0.30, 0.80), (0, 0.52, 1.60), 0.045)
    v = np.array(three) - np.array(two)
    tip = math.degrees(math.atan2(v[2], -v[1]))
    p.here(tuple((np.array(two) + np.array(three)) / 2), (-tip, 0, 0)).box((0, 0.05, 0), (0.24, 0.95, 0.24), a, edge=0.05).box((0, 0.05, 0.125), (0.14, 0.66, 0.02), "dark", edge=0.006).box((0, 0.52, 0.02), (0.30, 0.22, 0.32), "dark", edge=0.03).text("KM-700", (0.122, 0.08, 0.0), 0.10, "paint #1c1f22", 0.002, turn=(0, 0, 90)).back()
    _joint(p, three, 0.10, 0.30)
    p.tube([three, four], [0.075, 0.055], a, 18)
    _joint(p, four, 0.062, 0.16)
    p.round([(0.05, 0), (0.05, 0.06), (0.035, 0.08), (0.035, 0.22), (0.02, 0.26), (0.012, 0.36), (0, 0.36)], four, "copper #b08a4a", (180 - 24, 0, 0), 24)
    for i, r in enumerate((0.022, 0.016, 0.016)):  # hoses along it
        x = 0.21 + i * 0.045
        p.bent([(x, 0.25, 0.40), (x, 0.42, 0.95), (x, 0.52, 1.65), (x, 0.20, 2.10), (x * 0.8, -0.45, 2.26), (x * 0.4, -0.95, 2.02), (0.03, -1.02, 1.74)], r, ["rubber", "cloth #c9962a", "cloth #7b2a26"][i], 10, 0.22)
    for q in ((0.24, 0.47, 1.35), (0.22, -0.2, 2.20)):
        p.box(q, (0.16, 0.06, 0.05), "zinc")
    p.back()


@_part("control panel", "console", "switchboard", "instrument panel", "cockpit panel")
def _console(p, wide=1.6, glow="#ffb02e"):
    """A desk full of switches, screens and lamps. It stands on the ground and looks towards -y."""
    luck, a = p.chance, "paint #5b6468"
    p.box((0, 0.12, 0.40), (wide, 0.62, 0.80), a, edge=0.015).box((0, -0.14, 0.05), (wide - 0.1, 0.1, 0.10), "black").box((0, 0.36, 1.25), (wide, 0.22, 1.0), a, (-8, 0, 0), 0.015)

    def field(w, h, cols, rows):
        for i in range(cols):
            for j in range(rows):
                x, z, c = w * ((i + 0.5) / cols - 0.5), h * ((j + 0.5) / rows - 0.5), min(w / cols, h / rows)
                kind = luck.randrange(7)
                if kind == 0:
                    p.round([(c * 0.30, 0), (c * 0.30, 0.006), (c * 0.22, 0.010), (c * 0.22, 0.026), (c * 0.18, 0.030), (0, 0.030)], (x, 0, z), "plastic #1b1d20", _F, 20).box((x, -0.031, z + c * 0.1), (c * 0.04, 0.002, c * 0.14), "paper", None, 0.0003)
                elif kind == 1:
                    p.round([(c * 0.20, 0), (c * 0.20, 0.006), (c * 0.08, 0.010), (0, 0.010)], (x, 0, z), "steel", _F, 14).rod((x, -0.008, z), (x, -0.034, z + c * 0.16 * luck.choice([-1, 1])), c * 0.055, "steel", 8)
                elif kind == 2:
                    p.round([(c * 0.18, 0), (c * 0.18, 0.006), (c * 0.13, 0.014), (0, 0.018)], (x, 0, z), "glow %s %d" % (luck.choice(["#ff3a2a", "#3dff7a", glow, "#4ad8ff"]), luck.choice([0, 5, 5])), _F, 16)
                elif kind == 3:
                    p.box((x, -0.004, z), (c * 0.66, 0.008, c * 0.5), "black", edge=0.001).text("%03d" % luck.randrange(999), (x, -0.009, z), c * 0.28, "glow %s 5" % luck.choice(["#ff3a2a", "#3dff7a", glow]), 0.0006, wide=c * 0.56)
                elif kind == 4:
                    p.box((x, -0.008, z), (c * 0.55, 0.016, c * 0.55), "plastic " + luck.choice(["#c9c6ba", "#b3282a", "#c9a21c", "#2c5a7a"]), edge=0.004)
                elif kind == 5:
                    p.here((x, 0, z), size=c / 0.21)
                    _KIT["gauge"](p)
                    p.back()
                else:
                    for q in (-0.2, 0, 0.2):
                        p.box((x + q * c, -0.002, z), (c * 0.03, 0.004, c * 0.7), "black", None, 0.0004).box((x + q * c, -0.010, z + luck.uniform(-0.25, 0.25) * c), (c * 0.11, 0.018, c * 0.07), "plastic #c9c6ba", edge=0.002)
                p.box((x, -0.0015, z - c * 0.42), (c * 0.5, 0.001, c * 0.055), "paper", None, 0.0002)
    p.here((0, -0.06, 0.86), (68, 0, 0))
    p.box((0, 0.012, 0), (wide - 0.05, 0.02, 0.36), "dark", edge=0.004)
    field(wide - 0.12, 0.30, int(wide / 0.10), 3)
    p.back().here((0, 0.232, 1.30), (-8, 0, 0))
    p.box((0, 0.006, 0), (wide - 0.05, 0.012, 0.86), "dark", edge=0.004)
    n = max(1, round(wide / 0.55))
    for i in range(n):
        x = (wide - 0.1) * ((i + 0.5) / n - 0.5)
        p.frame((x, -0.006, 0.17), (0.46, 0.36), 0.02, 0.03, "plastic #202326").box((x, -0.004, 0.17), (0.43, 0.006, 0.33), "screen %s #0c1f24 1.6" % glow, edge=0.001)
        for c in range(8):
            p.box((x - 0.10 + luck.uniform(-0.04, 0.04), -0.008, 0.29 - c * 0.032), (luck.uniform(0.08, 0.22), 0.001, 0.010), "glow %s 4" % glow, None, 0.0002)
        p.tube([(x + 0.02 + c * 0.012, -0.009, 0.12 + 0.05 * math.sin(c * 0.8) * math.sin(c * 0.23)) for c in range(16)], 0.0022, "glow #3dff7a 5", 4)
        p.lamp((x, -0.10, 0.17), 1.6, glow, 0.4, 0.3, (x, -1, 0))
    p.here((0, 0, -0.24))
    field(wide - 0.12, 0.30, int(wide / 0.12), 3)
    p.back().back()
