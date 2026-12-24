# The catalogue behind put(): each thing is built out of the parts it really has, at its true size in metres. Things for walls
# have their back at y = 0 and look towards -y; things for the ground stand on z = 0. Runs after kit.py, in the same space.


# On walls -----------------------------------------------------------------------------------------------------------------
@_part("ac unit", "air conditioner", "aircon", "condenser", "air conditioning")
def _ac(p, color=None, hose=None):
    """hose: how far its pipes run down the wall."""
    c = "paint " + (color or p.chance.choice(["#cfcbbd", "#b9bcb8", "#d8d4c6"]))
    w, d, h, y, z, x = 0.82, 0.30, 0.56, -0.26, 0.34, -0.125
    front = y - d / 2
    p.box((0, y, z), (w, d, h), c, edge=0.010)
    p.box((0, y, z + h / 2 + 0.006), (w + 0.014, d + 0.014, 0.014), c)
    p.box((0, y, z - h / 2 + 0.03), (w + 0.006, d + 0.006, 0.006), "black")
    p.round([(0.224, 0.002), (0, 0.002)], (x, front, z), "black", _F, 36)
    for i in range(5):
        p.here((x, front - 0.008, z), (0, i * 72 + 10, 0)).plate([(0.03, -0.035), (0.19, -0.085), (0.212, 0.02), (0.035, 0.035)], (0, 0, 0), 0.004, "plastic #34373a", (0, 0, 14)).back()
    p.round([(0.05, 0), (0.045, 0.02), (0, 0.026)], (x, front - 0.006, z), "plastic #34373a", _F, 16)
    p.round([(0.234, 0), (0.252, 0.004), (0.252, 0.022), (0.238, 0.030), (0.226, 0.022), (0.226, 0)], (x, front, z), c, _F, 40)
    for r in (0.045, 0.072, 0.099, 0.126, 0.153, 0.18, 0.207):
        p.hoop((x, front - 0.027, z), r, 0.0017, "zinc", n=32, sides=4)
    for i in range(12):
        a = i * math.pi / 6
        p.rod((x + 0.045 * math.cos(a), front - 0.027, z + 0.045 * math.sin(a)), (x + 0.236 * math.cos(a), front - 0.022, z + 0.236 * math.sin(a)), 0.0022, "zinc", 4)
    p.round([(0.045, 0), (0.042, 0.005), (0, 0.005)], (x, front - 0.027, z), c, _F, 18)
    p.box((0.275, front - 0.001, z - 0.03), (0.20, 0.006, 0.38), "black")
    for i in range(10):
        p.box((0.275, front - 0.006, z - 0.205 + i * 0.039), (0.195, 0.014, 0.017), c, (24, 0, 0), 0.003)
    p.box((0.275, front - 0.002, z + 0.215), (0.15, 0.004, 0.045), "paper #b9c6cf")
    p.text(p.chance.choice(["KAZE 26", "INVERTER", "TORNADO 9"]), (0.275, front - 0.006, z + 0.215), 0.018, "plastic #22384c", 0.002)
    p.bolts([(s * 0.385, front - 0.001, z + t * 0.25) for s in (-1, 1) for t in (-1, 1)], 0.006)
    for s in (-0.29, 0.29):
        p.box((s, -0.215, 0.035), (0.036, 0.43, 0.036), "zinc").box((s, -0.014, -0.10), (0.042, 0.022, 0.32), "zinc")
        p.rod((s, -0.39, 0.026), (s, -0.02, -0.22), 0.011, "zinc").bolts([(s, -0.025, -0.02), (s, -0.025, -0.19)], 0.010)
        p.box((s, y, 0.056), (0.05, 0.10, 0.012), "rubber")
    p.box((0.43, y, z - 0.10), (0.05, 0.12, 0.17), c)
    low = hose or p.chance.uniform(0.7, 1.5)
    p.bent([(0.44, -0.27, 0.20), (0.53, -0.27, 0.20), (0.53, -0.05, 0.10), (0.53, -0.05, -low)], 0.021, "cloth #cfc9b8", 8)
    p.bent([(0.44, -0.23, 0.24), (0.565, -0.23, 0.24), (0.575, -0.045, 0.15), (0.575, -0.045, -low)], 0.012, "rubber", 6)
    p.bent([(-0.2, -0.3, 0.05), (-0.2, -0.3, -0.06), (-0.16, -0.05, -0.12), (-0.15, -0.03, -low * 0.8)], 0.009, "plastic #9aa39d", 6)
    for i in range(int(low / 0.35)):
        p.box((0.545, -0.026, -0.1 - i * 0.35), (0.10, 0.052, 0.022), "zinc")


@_part("vent", "louvre", "air vent", "grille")
def _vent(p, wide=0.6, high=0.42, color=None):
    c = "paint " + color if color else p.chance.choice(["zinc", "paint #8b8d88", "paint #5f6a6b"])
    p.box((0, -0.004, 0), (wide - 0.04, 0.006, high - 0.04), "black").frame((0, -0.024, 0), (wide, high), 0.032, 0.05, c)
    n = max(3, int(high / 0.045))
    for i in range(n):
        p.box((0, -0.028, -high / 2 + 0.045 + i * (high - 0.09) / (n - 1)), (wide - 0.06, 0.004, 0.044), c, (38, 0, 0), 0.0015)
    p.bolts([(s * (wide / 2 - 0.016), -0.049, t * (high / 2 - 0.016)) for s in (-1, 1) for t in (-1, 1)], 0.007)


@_part("duct", "exhaust duct", "air duct", "ventilation duct")
def _duct(p, high=4.0, wide=0.46, color=None):
    c = "paint " + color if color else "zinc"
    d, y = wide * 0.8, -wide * 0.4 - 0.08
    n = max(1, round(high / 1.1))
    for i in range(n):
        a, b = high * i / n, high * (i + 1) / n
        p.box((0, y, (a + b) / 2), (wide, d, b - a - 0.004), c, edge=0.004)
        p.box((0, y, a + 0.02), (wide + 0.055, d + 0.055, 0.012), c).box((0, y, a + 0.036), (wide + 0.055, d + 0.055, 0.012), c)
        p.bolts([(s * wide * t, y - d / 2 - 0.018, a + 0.044) for s in (-1, 1) for t in (0.16, 0.46)], 0.007, turn=(0, 0, 0))
        for s in (-1, 1):  # the cross that keeps its sides flat
            p.box((0, y - d / 2 - 0.0005, (a + b) / 2), (0.004, 0.004, math.hypot(wide, b - a) * 0.93), c, (0, s * math.degrees(math.atan2(wide, b - a)), 0), 0.001)
        p.box((0, -0.03, b - 0.35), (wide + 0.10, 0.045, 0.04), "zinc").box((0, y - d / 2 - 0.012, b - 0.35), (wide + 0.10, 0.02, 0.04), "zinc")
        for s in (-1, 1):
            p.rod((s * (wide / 2 + 0.035), y - d / 2 - 0.02, b - 0.35), (s * (wide / 2 + 0.035), 0, b - 0.35), 0.006, "zinc", 6)
    p.box((0, y - 0.10, high + 0.17), (wide, d + 0.2, 0.34), c, edge=0.004).box((0, y - d / 2 - 0.23, high + 0.17), (wide + 0.06, 0.06, 0.40), c)
    p.box((0, y - d / 2 - 0.262, high + 0.17), (wide - 0.04, 0.004, 0.30), "black")
    for i in range(6):
        p.box((0, y - d / 2 - 0.265, high + 0.05 + i * 0.048), (wide - 0.04, 0.004, 0.045), c, (35, 0, 0), 0.001)
    p.box((0, y / 2, 0.25), (wide * 0.9, -y, 0.40), c, edge=0.004)


@_part("pipes", "pipe", "drain pipe", "downpipe", "water pipe")
def _pipes(p, high=4.0, count=None, color=None):
    x, some = 0.0, [0.055, 0.032, 0.02, 0.014, 0.04, 0.024]
    n = count or p.chance.choice([2, 3, 4])
    for i in range(n):
        r = some[i % 6]
        c = "paint " + color if color else p.chance.choice(["zinc", "paint #6f7a78", "rust", "paint #8f8a7c", "copper", "plastic #5b5e60"])
        y = -r - 0.035
        x += r + 0.03
        bend = p.chance.random() < 0.4 and i
        z = high * p.chance.uniform(0.3, 0.7)
        p.bent([(x, y, 0), (x, y, z), (x + 0.12, y - 0.05, z + 0.14), (x + 0.12, y - 0.05, high)] if bend else [(x, y, 0), (x, y, high)], r, c, 12 if r > 0.03 else 8)
        for j in range(max(1, int(high / 1.3))):
            h = 0.4 + j * 1.3 + p.chance.uniform(-0.1, 0.1)
            if h < high - 0.1:
                q = x + 0.12 if bend and h > z + 0.14 else x
                p.tube([(q, y, h - r * 1.1), (q, y, h + r * 1.1)], r * 1.22, c, 12)
                p.box((q, -0.012, h + 0.2), (r * 2 + 0.07, 0.02, 0.026), "zinc").tube([(q - r - 0.006, -0.01, h + 0.2), (q - r - 0.006, y - r * 0.6, h + 0.2), (q, y - r - 0.006, h + 0.2), (q + r + 0.006, y - r * 0.6, h + 0.2), (q + r + 0.006, -0.01, h + 0.2)], 0.004, "zinc", 5)
        if i == 0 and high > 2 or p.chance.random() < 0.25:
            p.here((x, y, p.chance.uniform(0.9, 1.5)))
            p.tube([(0, 0, -0.10), (0, 0, 0.10)], r * 1.3, "steel", 8).rod((0, 0, 0), (0, -r - 0.09, 0), 0.010, "steel")
            p.hoop((0, -r - 0.09, 0), 0.065, 0.008, "paint #a3322a", n=20)
            for a in range(4):
                p.rod((0, -r - 0.09, 0), (0.065 * math.cos(a * 1.57), -r - 0.09, 0.065 * math.sin(a * 1.57)), 0.005, "paint #a3322a", 5)
            p.back()
        x += r + 0.03 + (0.13 if bend else 0)


@_part("cables", "cable run", "wires on a wall", "cable bundle", "conduit")
def _cables(p, high=4.0, count=9, wide=0.22):
    for i in range(count):
        r, x = p.chance.choice([0.006, 0.008, 0.011, 0.015]), (i / max(1, count - 1) - 0.5) * wide
        line, n = [], max(3, int(high / 0.32))
        off = p.chance.uniform(0, 6)
        for k in range(n + 1):
            t = k / n
            line.append((x + 0.018 * math.sin(k * 1.1 + off) + 0.03 * math.sin(k * 0.31 + off * 2), -0.02 - r - 0.012 * abs(math.sin(k * 0.9 + off)), t * high))
        p.tube(line, r, p.chance.choice(["rubber", "rubber", "rubber", "plastic #3d4043", "plastic #7b2a26", "plastic #c2bfb2", "plastic #2d4a63"]), 6)
    for k in range(int(high / 0.8)):
        p.box((0, -0.045, 0.3 + k * 0.8), (wide + 0.08, 0.006, 0.024), "zinc").bolts([(s * (wide / 2 + 0.03), -0.048, 0.3 + k * 0.8) for s in (-1, 1)], 0.006)
    if p.chance.random() < 0.7:  # one that came loose
        z = high * p.chance.uniform(0.4, 0.8)
        p.tube(_hang((-wide / 2, -0.03, z), (wide / 2 + 0.05, -0.04, z - 0.2), 0.45, 18) + np.array([0, -0.06, 0]) * np.sin(np.linspace(0, np.pi, 18))[:, None], 0.008, "rubber", 6)


@_part("electric box", "fuse box", "junction box", "breaker box", "control box")
def _fuse(p, color=None, wide=0.42, high=0.6):
    c = "paint " + (color or p.chance.choice(["#8e9493", "#6d7c78", "#9a927c"]))
    p.box((0, -0.09, 0), (wide, 0.18, high), c, edge=0.008).box((0, -0.186, 0), (wide - 0.03, 0.012, high - 0.03), c, edge=0.004)
    p.box((0, -0.10, high / 2 + 0.008), (wide + 0.05, 0.24, 0.012), c, (6, 0, 0))
    for z in (-0.32, 0.32):
        p.tube([(-wide / 2 + 0.004, -0.196, z * high - 0.03), (-wide / 2 + 0.004, -0.196, z * high + 0.03)], 0.008, "steel", 8)
    p.box((wide / 2 - 0.055, -0.200, 0), (0.028, 0.018, 0.09), "dark").rod((wide / 2 - 0.055, -0.205, 0.02), (wide / 2 - 0.055, -0.235, 0.02), 0.007, "steel")
    p.box((wide / 2 - 0.055, -0.238, -0.015), (0.014, 0.012, 0.085), "steel")
    p.plate([(-0.05, -0.043), (0.05, -0.043), (0, 0.043)], (-0.02, -0.194, high * 0.2), 0.002, "paint #d9b21f")
    p.plate([(-0.006, -0.012), (0.003, -0.002), (-0.001, 0.0), (0.008, 0.018), (-0.004, 0.004), (0.0, 0.002)], (-0.02, -0.197, high * 0.2 - 0.012), 0.002, "black")
    p.box((-0.02, -0.194, high * 0.02), (0.16, 0.002, 0.03), "paper").text(p.chance.choice(["DANGER 400V", "高圧注意", "PANEL B-07"]), (-0.02, -0.197, high * 0.02), 0.014, "black", 0.001)
    p.bolts([(s * (wide / 2 - 0.022), -0.193, t * (high / 2 - 0.022)) for s in (-1, 1) for t in (-1, 1)], 0.006)
    for i, x in enumerate((-0.12, -0.05, 0.03, 0.10)[: 2 + p.chance.randrange(3)]):
        up = p.chance.uniform(0.5, 1.3)
        p.tube([(x, -0.06, high / 2), (x, -0.06, high / 2 + 0.03)], 0.024, "steel", 8).bent([(x, -0.06, high / 2), (x, -0.06, high / 2 + 0.12), (x, -0.025, high / 2 + 0.2), (x, -0.025, high / 2 + 0.2 + up)], 0.015, "zinc", 8)
        p.tube([(x * 0.8, -0.06, -high / 2 - 0.03), (x * 0.8, -0.06, -high / 2)], 0.024, "steel", 8).bent([(x * 0.8, -0.06, -high / 2), (x * 0.8, -0.06, -high / 2 - 0.1), (x * 0.8 + 0.02, -0.03, -high / 2 - 0.2 - up)], 0.013, "rubber", 8)


@_part("electric meters", "electric meter", "meter")
def _meters(p, count=3):
    for i in range(count):
        x = (i - (count - 1) / 2) * 0.27
        p.box((x, -0.05, 0), (0.22, 0.10, 0.34), "paint #a4a69e", edge=0.008)
        p.round([(0.088, 0), (0.088, 0.03), (0.080, 0.07), (0.055, 0.09), (0, 0.096)], (x, -0.10, 0.05), "glass", _F, 24).round([(0.075, 0.002), (0, 0.002)], (x, -0.10, 0.05), "paper", _F, 24)
        p.hoop((x, -0.105, 0.05), 0.092, 0.007, "steel", n=28).box((x, -0.108, 0.075), (0.09, 0.008, 0.022), "black").text("%05d" % p.chance.randrange(99999), (x, -0.114, 0.075), 0.014, "paper", 0.001)
        p.box((x, -0.106, 0.03), (0.10, 0.004, 0.006), "steel").box((x, -0.103, -0.11), (0.10, 0.004, 0.05), "paper").bent([(x, -0.05, -0.17), (x, -0.05, -0.3), (x + 0.03, -0.03, -0.42), (x + 0.03, -0.03, -0.9)], 0.014, "zinc", 8)
    p.box((0, -0.02, 0.22), (count * 0.27, 0.03, 0.05), "zinc").bent([(-count * 0.13, -0.03, 0.22), (-count * 0.13 - 0.06, -0.03, 0.22), (-count * 0.13 - 0.06, -0.03, 1.2)], 0.016, "zinc", 8)


@_part("satellite dish", "dish")
def _dish(p, wide=0.75, color="#b8b7ae"):
    p.box((0, -0.02, 0), (0.14, 0.03, 0.2), "zinc").bent([(0, -0.03, 0), (0, -0.28, 0), (0, -0.28, 0.32)], 0.022, "zinc", 10).bolts([(s * 0.05, -0.035, t * 0.075) for s in (-1, 1) for t in (-1, 1)], 0.010)
    p.here((0, -0.34, 0.36), (24, 0, 18))
    r = wide / 2
    out = [(r * t, 0.32 * r * t * t) for t in (0.02, 0.2, 0.4, 0.6, 0.8, 0.95, 1.0)]
    p.round([(0.0, 0.0), *out, (r + 0.008, 0.32 * r), (r + 0.004, 0.32 * r - 0.012), *[(a, b - 0.006) for a, b in out[-2::-1]]], (0, 0, 0), "paint " + color, _F, 40)
    for a in (-90, 30, 150):
        p.rod((r * 0.97 * math.cos(math.radians(a)), -0.32 * r, r * 0.97 * math.sin(math.radians(a))), (0.03 * math.cos(math.radians(a)), -r * 1.15, 0.03 * math.sin(math.radians(a))), 0.007, "steel", 6)
    p.round([(0.035, 0), (0.035, 0.05), (0.022, 0.07), (0.022, 0.15), (0, 0.15)], (0, -r * 1.08, 0), "plastic #c9c9c4", _F, 14).box((0, 0.05, 0), (0.10, 0.08, 0.12), "zinc").back()
    p.tube(_hang((0, -0.70, 0.40), (0.06, -0.03, -0.1), 0.22), 0.005, "rubber", 6).tube([(0.06, -0.012, -0.1), (0.07, -0.012, -1.3)], 0.005, "rubber", 6)


@_part("security camera", "cctv", "camera on a wall", "surveillance camera")
def _cctv(p):
    p.round([(0.05, 0), (0.05, 0.012), (0.03, 0.02), (0.018, 0.022), (0.018, 0.10), (0, 0.10)], (0, 0, 0), "paint #c7c8c4", _F, 18).round([(0.026, -0.026), (0.03, 0), (0.026, 0.026)], (0, -0.11, 0), "paint #c7c8c4", None, 14)
    p.here((0, -0.13, 0.05), (-14, 0, 22)).box((0, -0.10, 0.02), (0.085, 0.24, 0.085), "paint #d4d4cf", edge=0.012).box((0, -0.13, 0.071), (0.105, 0.32, 0.008), "paint #d4d4cf")
    p.round([(0.034, 0), (0.034, 0.02), (0.028, 0.024), (0.024, 0.012), (0, 0.010)], (0, -0.22, 0.02), "plastic #101113", _F, 20).round([(0.015, 0.012), (0.010, 0.017), (0, 0.018)], (0, -0.222, 0.02), "mirror #20242c", _F, 16)
    p.round([(0.004, 0), (0.004, 0.003), (0, 0.004)], (0.03, -0.222, 0.05), "glow #ff2010 14", _F, 8).back()
    p.tube(_hang((0.02, -0.12, 0.02), (0.04, -0.01, -0.12), 0.05), 0.005, "rubber", 6)


def _old_round(p, line, at, look, seed=1, n=28, step=0.09, dents=0.0, rust=0.0, soot=None, runs=0.35, foot=None):
    """A round body that stood outside for years. line: how wide and how high, from its foot up. dents: how deep things bumped
    into it, in metres. rust: 0 to 1. runs: how much rain drew down from its edges. soot: heights from which more dirt runs."""
    rows = [line[0]]
    for (r0, z0), (r1, z1) in zip(line, line[1:]):
        far = math.hypot(r1 - r0, z1 - z0)
        cuts = [0.004 / far, *np.linspace(0, 1, max(2, int(far / step) + 1))[1:-1], 1 - 0.004 / far] if far > 0.02 else []
        rows += [(r0 + (r1 - r0) * t, z0 + (z1 - z0) * t) for t in cuts] + [(r1, z1)]
    q = np.array(rows, float)
    a = np.arange(n) * math.tau / n
    r, z, turn = np.repeat(q[:, 0], n), np.repeat(q[:, 1], n), np.tile(a, len(q))
    v = np.stack([r * np.cos(turn), r * np.sin(turn), z], 1)
    if dents:
        r = r - dents * np.clip(_wild(v + seed * 3.1, 5.0, 2, seed) - 0.30, 0, 0.7) / 0.7 * (r > 0.02)
        v = np.stack([r * np.cos(turn), r * np.sin(turn), z], 1)
    way = np.stack([np.cos(turn) * 1.7, np.sin(turn) * 1.7, z * 0.22], 1)
    black = np.clip(_wild(way * 3.0, 1.0, 3, seed + 3) + 0.05, 0, 1) * runs
    for top in soot or []:
        black = black + np.clip(_wild(way * 5.0, 1.0, 2, seed + 5) + 0.35, 0, 1) * 0.75 * np.exp(-np.maximum(top - z, 0) / 0.45) * (z <= top)
    low = q[:, 1].min() if foot is None else foot
    red = rust * np.clip(0.95 * np.exp(-(z - low) / 0.14) + 1.5 * np.clip(_wild(v + 7.7, 2.6, 3, seed + 8) - 0.18, 0, 1), 0, 1)
    k, j = np.meshgrid(np.arange(len(q) - 1), np.arange(n), indexing="ij")
    k, j = k.ravel(), j.ravel()
    faces = np.stack([k * n + j, k * n + (j + 1) % n, (k + 1) * n + (j + 1) % n, (k + 1) * n + j], 1)
    return p.add(v + np.array(at, float), faces, look, True, soot=np.clip(black, 0, 0.9), rusty=np.clip(red, 0, 1), tint=0.10 * _wild(v, 1.3, 2, seed + 11))


def _glued(p, r, z, turn, w, h, luck, old=0.7, at=(0, 0, 0), words=None):
    """A small flyer or sticker that somebody put on a post: a piece of paper bent around it. turn: 0 looks to the front."""
    base = luck.choice(["#cfc6ac", "#c4b893", "#b9b2a0", "#a8453a", "#3f6a86", "#c9a83a", "#5b7a55"])
    lines = [(0.42, 0.10, 0.13), *[(0.24 - 0.09 * i, 0.02, luck.uniform(0.20, 0.40)) for i in range(6)]] if h > 0.12 else [(0.12, 0.13, 0.34), (-0.2, 0.05, 0.28)]
    ink = "#1d1b1c" if sum(rgb(base)[:3]) > 0.6 else "#d8d0ba"
    x0, y0, z0 = at
    on = lambda u, v, up: (x0 + (r + up) * np.sin(turn + u * w / r), y0 - (r + up) * np.cos(turn + u * w / r), z0 + z + v * h)
    torn = luck.random() < old
    a, b = np.meshgrid(np.linspace(-0.5, 0.5, 9), np.linspace(-0.5, 0.5, 9))
    cut = np.clip(_wild(np.stack([a.ravel() * 3 + luck.random() * 9, b.ravel() * 3], 1), 1.0, 2, 3) - 0.1, 0, 1) * (0.5 if torn else 0.0)
    v = b.ravel() * (1 - cut * (b.ravel() > 0.2))
    up = 0.0015 + 0.020 * luck.random() * np.clip(np.abs(a.ravel()) * 2 - 0.75, 0, 1) * np.clip(-v * 2 - 0.4, 0, 1)
    k = (np.arange(8)[:, None] * 9 + np.arange(8)).ravel()
    p.add(np.stack(on(a.ravel(), v, up), 1), np.stack([k, k + 1, k + 10, k + 9], 1), _PAPER, True, tint=_dye(base, luck.uniform(0.1, 0.4)), soot=np.clip(0.15 + 0.4 * _wild(np.stack([a.ravel() * 4 + r * 90, v * 4], 1), 1.0, 2, 5), 0, 0.6))
    for m, t, l in lines:
        q = np.array([(-l, m - t / 2), (0, m - t / 2), (l, m - t / 2), (-l, m + t / 2), (0, m + t / 2), (l, m + t / 2)])
        p.add(np.stack(on(q[:, 0], q[:, 1], 0.0024), 1), [[0, 1, 4, 3], [1, 2, 5, 4]], _PAPER, True, tint=_dye(ink, 0.25))
    return p


def _wire_cage(p, at, r, high, look="iron #26282a", wires=6):
    """Wires around a lamp glass that hangs down from `at`."""
    x, y, z = at
    for i in range(wires):
        c, s = math.cos(i * math.tau / wires), math.sin(i * math.tau / wires)
        p.tube([(x + r * c * k, y + r * s * k, z + h * high) for k, h in ((0.80, 0.02), (1.0, -0.10), (1.0, -0.72), (0.80, -0.92), (0.40, -1.03), (0.0, -1.06))], 0.0030, look, 5)
    for h in (0.10, 0.42, 0.72):
        p.hoop((x, y, z - h * high), r, 0.0034, look, "z", 20, 5)
    return p


def _bulb_glass(p, at, r, high, color, power=9.0, ribs=9):
    """A thick ribbed glass with a lit bulb in it, hanging down from `at`."""
    t = np.linspace(0, 1, ribs * 4 + 1)
    wide = r * np.where(t < 0.68, 1.0, np.sqrt(np.clip(1 - ((t - 0.68) / 0.32) ** 2, 0, 1))) + 0.0016 * np.cos(t * ribs * math.tau) * (t < 0.72)
    return p.round([(max(float(a), 0.0), -float(b) * high) for a, b in zip(wide, t)][::-1], at, "jar %s %g" % (color, power), None, 24)


def _midges(p, at, r, count, luck):
    """The insects that circle a lamp at night."""
    for _ in range(count):
        a, b, far, l = luck.uniform(0, 6.283), luck.uniform(-1.2, 1.2), r * luck.uniform(0.35, 1.0), luck.uniform(0.004, 0.008)
        q = np.array(at) + far * np.array([math.cos(a) * math.cos(b), math.sin(a) * math.cos(b), math.sin(b)])
        w = np.array([luck.gauss(0, 1), luck.gauss(0, 1), luck.gauss(0, 0.6)])
        w = w / np.linalg.norm(w) * l
        u = np.cross(w, (0.3, 0.2, 1.0))
        u = u / np.linalg.norm(u) * l * 0.55
        p.add([q - w * 0.5, q + w * 0.4 + u, q + w * 0.4 - u, q + (0, 0, l * 0.3)], [[0, 1, 3], [0, 3, 2]], "paper #cbbfa4")
    return p


@_part("wall lamp", "bulkhead lamp", "outdoor light", "caged lamp")
def _bulkhead(p, color="#ffc27a", power=30, kind=None):
    """A lamp on a wall with its pipe for the wire. kind: cage (a glass in wires), lid (a round one under a hood) or shade."""
    luck, kind = p.chance, kind or p.chance.choice(["cage", "lid", "shade"])
    iron = luck.choice(["iron #2a2c2c", "paint #4a5250", "paint #5b554a"])
    if kind == "shade":
        shade = luck.choice(["paint #2f4a44", "paint #7a2f2a", "paint #b9b4a4", "paint #2d3f55"])
        at = (0, -0.42, 0.10)
        p.round([(0.055, 0), (0.058, 0.010), (0.030, 0.022), (0, 0.022)], (0, 0, 0), iron, _F, 20).bolts([(0.042 * math.cos(a), -0.012, 0.042 * math.sin(a)) for a in (0.5, 2.6, 4.7)], 0.006)
        p.bent([(0, -0.015, 0), (0, -0.10, 0.02), (0, -0.20, 0.24), (0, -0.42, 0.28), at], 0.011, iron, 9, 0.09)
        p.round([(0.022, 0.030), (0.030, 0.026), (0.034, -0.012), (0.075, -0.030), (0.150, -0.085), (0.172, -0.120), (0.177, -0.123), (0.171, -0.127), (0.148, -0.092), (0.070, -0.038), (0.022, -0.020)], at, shade, None, 30, open=True)
        p.round([(0.166, -0.121), (0.145, -0.091), (0.068, -0.0385), (0.022, -0.022)], at, "paint #d9d4c4", None, 30, open=True)
        glass = (0, -0.42, 0.075)
        _bulb_glass(p, glass, 0.031, 0.085, color, 26, 1)
    elif kind == "cage":
        at = (0, -0.15, 0.03)
        p.round([(0.062, 0), (0.066, 0.012), (0.050, 0.020), (0.026, 0.028), (0, 0.028)], (0, 0, 0.05), iron, _F, 22).bolts([(0.047 * math.cos(a), -0.014, 0.05 + 0.047 * math.sin(a)) for a in (0.5, 2.6, 4.7)], 0.006)
        p.bent([(0, -0.02, 0.05), (0, -0.15, 0.09), at], 0.013, iron, 10, 0.05).round([(0.050, -0.072), (0.057, -0.066), (0.057, -0.020), (0.046, -0.006), (0.022, 0.006), (0.018, 0.02), (0, 0.02)], at, iron, None, 24)
        glass = (0, -0.15, -0.038)
        _bulb_glass(p, glass, 0.047, 0.15, color, 13)
        _wire_cage(p, (0, -0.15, -0.03), 0.060, 0.155)
    else:
        glass = (0, -0.09, 0)
        p.round([(0.118, 0), (0.124, 0.010), (0.124, 0.034), (0.110, 0.050), (0.094, 0.052), (0.094, 0.030)], (0, 0, 0), iron, _F, 32, open=True)
        t = np.linspace(0, 1, 25)
        p.round([(0.094 * math.sqrt(1 - s * s) + 0.0012 * (-1) ** i * (s < 0.95), 0.045 + 0.062 * s) for i, s in enumerate(t)], (0, 0, 0), "jar %s 11" % color, _F, 32)
        for a in (0.0, math.pi / 2):
            p.tube([(0.112 * k * math.cos(a), -y, 0.112 * k * math.sin(a)) for k, y in ((-1, 0.05), (-0.92, 0.085), (-0.6, 0.112), (0, 0.124), (0.6, 0.112), (0.92, 0.085), (1, 0.05))], 0.0052, iron, 6)
        p.sheet(lambda u, v: (-(0.128 + 0.006 * v) * np.cos(np.pi * u), -0.02 - v * 0.13 * (0.35 + 0.65 * np.sin(np.pi * u)), (0.128 + 0.006 * v) * np.sin(np.pi * u) - 0.012 * v), 24, 4, iron)
        for a in (0.8, 2.3, 3.9, 5.5):
            p.round([(0.007, 0), (0.007, 0.006), (0, 0.007)], (0.114 * math.cos(a), -0.046, 0.114 * math.sin(a)), "steel", _F, 8)
    up = luck.uniform(0.5, 1.0)  # the pipe for its wire, with clips and a small box
    side = luck.choice([-1, 1]) * 0.30
    p.box((0, -0.028, 0.20), (0.075, 0.052, 0.075), "zinc", edge=0.006).bolts([(0, -0.054, 0.20)], 0.006)
    p.bent([(0, -0.016, 0.05), (0, -0.016, 0.20)], 0.009, "zinc", 8).bent([(0, -0.016, 0.22), (0, -0.016, 0.20 + up * 0.5), (side, -0.016, 0.20 + up * 0.5), (side, -0.016, 0.20 + up)], 0.009, "zinc", 8, 0.05)
    for x, z in ((0, 0.20 + up * 0.25), (side * 0.5, 0.20 + up * 0.5), (side, 0.20 + up * 0.8)):
        p.box((x, -0.012, z), (0.040, 0.022, 0.014) if x != side * 0.5 else (0.014, 0.022, 0.040), "zinc", edge=0.003)
    mid = (0, glass[1] - 0.02, glass[2] - (0.05 if kind != "lid" else 0))
    p.round([(0.42 * math.sin(math.pi * t), -0.42 * math.cos(math.pi * t)) for t in np.linspace(0, 1, 13)], mid, "halo %s 0.55" % color, None, 24)
    _midges(p, mid, 0.34, luck.randint(4, 9), luck)
    p.lamp((0, glass[1] - 0.12, glass[2] - 0.08), power, color, 0.06)


@_part("window")
def _window(p, wide=1.4, high=1.5, room="#ffcf94", power=2.2, share=0.6, color=None, open=None, deep=0.24, inside=True):
    luck = p.chance
    c = luck.choice(["dark", "paint #8c8f8c", "paint #5d5247", "paint #b5b2a8"]) if color is None else "paint " + color
    z = high / 2
    p.frame((0, deep - 0.05, z), (wide, high), 0.05, 0.09, c)
    kind = luck.randrange(5)
    cols = 2 if wide < 1.7 else 3
    for i in range(cols):
        w = wide / cols
        x, y = -wide / 2 + w * (i + 0.5), deep - 0.05 - 0.02 * (i % 2)
        p.frame((x, y, z), (w + 0.01, high - 0.06), 0.04, 0.035, c).box((x, y, z), (w - 0.06, 0.006, high - 0.12), "glass", edge=0.001)
        if kind == 2:
            p.box((x, y - 0.005, z + high * 0.18), (w - 0.06, 0.03, 0.03), c)
        p.box((x + (w / 2 - 0.02) * (1 if i % 2 else -1), y - 0.024, z - 0.06), (0.016, 0.014, 0.09), "zinc", edge=0.004)
    p.box((0, 0.10, -0.03), (wide + 0.12, 0.34, 0.055), "concrete", (3, 0, 0), 0.008)
    if inside:
        look = "room %s %s %s" % (room, power, share)
        _lit_room(p, wide, high, deep + 0.02, look, luck)
        if kind == 0:  # blinds, half way down; one slat hangs askew
            low, askew = high * luck.choice([0.15, 0.45, 0.6]), luck.randrange(5, 14)
            for i in range(int((high - low) / 0.035)):
                p.box((0, deep + 0.05, high - 0.06 - i * 0.035), (wide - 0.12, 0.026, 0.003), "plastic #b8b4a6", (28, 4 if i == askew else 0, 0), 0.0008)
            for s in (-0.32, 0.32):
                p.rod((s * wide, deep + 0.05, low - 0.02), (s * wide, deep + 0.05, high - 0.03), 0.0015, "plastic #b8b4a6", 4)
        elif kind in (1, 3, 4):
            _drapes(p, wide - 0.06, high - 0.06, deep + 0.10, look, luck)
        for i in range(luck.randrange(4)):  # what stands on the sill
            q = luck.uniform(-0.42, 0.42) * wide
            p.round([(0.03, 0), (0.045, 0.02), (0.05, 0.09), (0.02, 0.14), (0.02, 0.2)] if luck.random() < 0.6 else [(0.05, 0), (0.07, 0.12), (0.06, 0.12), (0, 0.10)], (q, deep + 0.07, 0.02), luck.choice(["plastic #3c5a4a", "plastic #6a3b30", "steel", "clay"]), None, 12)
    if luck.random() < 0.35:  # bars in front of it
        for i in range(int(wide / 0.13)):
            p.rod((-wide / 2 + 0.07 + i * 0.13, -0.05, 0.04), (-wide / 2 + 0.07 + i * 0.13, -0.05, high - 0.04), 0.007, "dark", 6)
        for h in (0.12, high - 0.12):
            p.box((0, -0.05, h), (wide, 0.008, 0.03), "dark")
            for s in (-1, 1):
                p.box((s * (wide / 2 - 0.01), -0.02, h), (0.02, 0.07, 0.03), "dark")


@_part("roller shutter", "shutter", "garage door")
def _shutter(p, wide=2.6, high=2.7, color=None, words=None):
    c = "paint " + (color or p.chance.choice(["#7d8583", "#8f8a7e", "#5f6f78", "#7b4c3f"]))
    n = int(high / 0.085)

    def slats(u, v):
        t = v * n * 8
        k = t % 8 / 8
        return (u - 0.5) * wide, -0.035 - 0.018 * np.sin(np.pi * k) ** 0.7 + 0.006 * (k < 0.02), v * high
    p.sheet(slats, 1, n * 8, c, False)
    for s in (-1, 1):
        p.box((s * (wide / 2 + 0.025), -0.05, high / 2), (0.07, 0.10, high), "dark")
    p.box((0, -0.12, high + 0.16), (wide + 0.16, 0.30, 0.34), c, edge=0.012).box((0, -0.05, 0.04), (wide - 0.02, 0.05, 0.08), "dark").box((0, -0.085, 0.10), (0.12, 0.02, 0.05), "steel")
    p.round([(0.022, 0), (0.022, 0.03), (0, 0.03)], (0.22, -0.06, 0.12), "steel", _F, 12)
    if words is None:
        words = p.chance.choice(["NO PARKING", "駐車禁止", "K-9 LIVES", "無題", "24H"])
    p.text(words, (0, -0.056, high * 0.55), high * 0.12, "paint " + p.chance.choice(["#c23b52", "#d9d3c4", "#2e9aa0", "#e0b33a"]), 0.002, wide=wide * 0.8)
    for i in range(4):
        w, h = p.chance.uniform(0.18, 0.3), p.chance.uniform(0.25, 0.42)
        p.box((p.chance.uniform(-0.42, 0.42) * wide, -0.056, p.chance.uniform(0.9, 1.7)), (w, 0.002, h), "paper " + p.chance.choice(["#cfc6b0", "#b7503c", "#8fb0b5", "#d8c25a"]), (0, p.chance.uniform(-4, 4), 0), 0.0005)


@_part("door", "steel door", "back door")
def _door(p, color=None, wide=0.95, high=2.1, glass=None):
    c = "paint " + (color or p.chance.choice(["#3f5a5c", "#6b3a33", "#5c5f60", "#7d7a6c"]))
    p.frame((0, -0.01, high / 2 + 0.02), (wide + 0.14, high + 0.10), 0.07, 0.14, "paint #4c4f4f").box((0, 0.02, high / 2), (wide, 0.05, high), c, edge=0.005)
    for z in (0.32, 0.70):
        p.box((0, -0.007, high * z), (wide * 0.74, 0.012, high * 0.28), c, edge=0.006)
    if glass or p.chance.random() < 0.5:
        p.box((0, -0.016, high * 0.76), (0.30, 0.01, 0.36), "glass", edge=0.002).frame((0, -0.018, high * 0.76), (0.34, 0.40), 0.025, 0.02, "steel")
        for i in range(6):
            p.rod((-0.15 + i * 0.06, -0.02, high * 0.76 - 0.18), (-0.15 + i * 0.06, -0.02, high * 0.76 + 0.18), 0.002, "steel", 4)
    p.box((0, -0.012, 0.14), (wide - 0.08, 0.006, 0.22), "steel")
    p.box((wide / 2 - 0.09, -0.02, 1.02), (0.05, 0.02, 0.2), "steel").bent([(wide / 2 - 0.09, -0.02, 1.05), (wide / 2 - 0.09, -0.07, 1.05), (wide / 2 - 0.22, -0.07, 1.05)], 0.010, "steel", 8).round([(0.012, 0), (0.012, 0.014), (0, 0.014)], (wide / 2 - 0.09, -0.028, 0.96), "steel", _F, 12)
    for z in (0.25, 1.05, 1.85):
        p.tube([(-wide / 2 - 0.004, -0.02, z - 0.05), (-wide / 2 - 0.004, -0.02, z + 0.05)], 0.011, "steel", 8)
    p.box((0, -0.03, high + 0.22), (wide * 0.5, 0.05, 0.13), "plastic #20262a").text(p.chance.choice(["EXIT", "STAFF", "B1", "関係者"]), (0, -0.058, high + 0.22), 0.065, "glow %s 5" % p.chance.choice(["#53ffb0", "#ff5a4a", "#e8f0ff"]), 0.002)
    p.box((0, -0.12, -0.02), (wide + 0.3, 0.34, 0.06), "concrete")


@_part("awning", "canopy", "shop awning")
def _awning(p, wide=2.6, deep=1.1, color=None, stripes=True, drop=0.55, words=None):
    """Striped canvas over a folding frame: bleached by the sun, sagging between its arms, black where water runs off, patched,
    with a scalloped edge that has come loose here and there. Its back hangs on the wall `drop` over the place given."""
    luck = p.chance
    seed, base = luck.randrange(99), np.array(rgb("#b4ab95")[:3])
    dark = np.array(rgb(color or luck.choice(["#7a2c28", "#2a4d49", "#33415a", "#8f5a28", "#4a4f3a"]))[:3])
    n, arms = max(3, round(wide / 0.24)), max(2, round(wide / 1.3))
    patch = (luck.uniform(-0.4, 0.3) * wide, luck.uniform(0.2, 0.6), 0.24, 0.26)

    def lie(x, v):
        t = (x / wide + 0.5) * arms % 1.0
        sag = 0.045 * np.sin(np.pi * t) ** 0.8 * np.sin(np.pi * np.clip(v, 0, 1)) ** 0.8
        return drop - v * drop - sag + 0.007 * _wild(np.stack([x, v * 2.0], 1), 3.2, 3, seed)

    def shade(x, v, tone):
        spot = np.stack([x, v * deep], 1)
        fade = np.clip(0.30 + 0.35 * v + 0.35 * _wild(spot, 1.6, 2, seed + 1), 0.1, 0.8)
        c = tone * (1 - fade[:, None] * 0.42) + base * 0.75 * fade[:, None] * 0.42
        new = (np.abs(x - patch[0]) < patch[2] / 2) & (np.abs(v * deep - patch[1]) < patch[3] / 2)
        c = np.where(new[:, None], c * 0.72 + 0.03, c)
        run = np.clip(_wild(np.stack([x * 7.0, v * 1.1], 1), 1.0, 3, seed + 2) + 0.05, 0, 1)
        black = 0.10 + 0.55 * run * (0.35 + 0.65 * v) + 0.30 * np.clip(_wild(spot, 2.3, 3, seed + 3) - 0.05, 0, 1) + 0.35 * np.clip((v - 0.90) / 0.10, 0, 1)
        return c / base - 1, np.clip(black, 0, 0.88)
    for i in range(n):
        x0, w, tone = -wide / 2 + i * wide / n, wide / n, dark if i % 2 == 0 or not stripes else base
        u, v = np.meshgrid(np.linspace(0, 1, 6), np.linspace(0, 1, 15))
        u, v = u.ravel(), v.ravel()
        k = (np.arange(14)[:, None] * 6 + np.arange(5)).ravel()
        f = np.stack([k, k + 1, k + 7, k + 6], 1)
        x = x0 + u * w
        tint, black = shade(x, v, tone)
        z = lie(x, v)
        p.add(np.stack([x, -v * deep, z], 1), f, "cloth #b4ab95", True, tint=tint, soot=black)
        p.add(np.stack([x, -v * deep, z - 0.004], 1), f[:, ::-1], "cloth #b4ab95", True, tint=tint * 0.9 - 0.1, soot=black * 0.6)
        # the hanging edge, each piece round below; some came loose
        loose, blow = luck.random() < 0.10, luck.uniform(-0.02, 0.05)
        front = lie(x0 + np.linspace(0, 1, 6) * w, np.ones(6))
        high = (0.15 + 0.055 * np.sin(np.pi * u)) * (1.25 if loose else 1.0)
        y = -deep - 0.006 - blow * v ** 1.5 - 0.010 * np.sin(v * 3 + i)
        h = np.interp(u, np.linspace(0, 1, 6), front) - v * high - (0.05 * u * v if loose else 0)
        tint, black = shade(x, 0.9 + 0 * v, tone)
        p.add(np.stack([x, y, h], 1), f, "cloth #b4ab95", True, tint=tint, soot=np.clip(black * 0.6 + 0.35 * v ** 3, 0, 0.9))
        low = v > 0.99
        p.tube(np.stack([x[low], y[low] - 0.001, h[low]], 1), 0.0045, "cloth #8a826e", 5)
    if words:
        _letters(p, words, (0, -deep - 0.022, float(lie(np.zeros(1), np.ones(1))[0]) - 0.085), 0.085, "cloth #cfc6b0", "heavy", wide * 0.8)
    p.rod((-wide / 2, -deep, -0.012), (wide / 2, -deep, -0.012), 0.015, "zinc").rod((-wide / 2, -0.03, drop - 0.01), (wide / 2, -0.03, drop - 0.01), 0.018, "zinc").box((0, -0.05, drop + 0.02), (wide + 0.04, 0.11, 0.06), "paint #6f6d64", edge=0.012)
    for i in range(arms + 1):  # arms that fold at their elbow
        x = -wide / 2 + 0.03 + (wide - 0.06) * i / arms
        p.tube([(x, -deep, -0.012), (x + 0.02, -deep * 0.52, 0.06), (x, -0.02, 0.0)], 0.011, "zinc", 7).round([(0.016, -0.012), (0.018, 0), (0.016, 0.012)], (x + 0.02, -deep * 0.52, 0.06), "zinc", _F, 10).box((x, -0.012, 0.0), (0.05, 0.024, 0.11), "zinc", edge=0.003).bolts([(x, -0.026, 0.035), (x, -0.026, -0.035)], 0.007)
    s = luck.choice([-1, 1])
    p.tube([(s * wide * 0.46, -0.05, drop - 0.02), (s * wide * 0.46, -0.07, drop - 0.30), (s * wide * 0.455, -0.05, drop - 1.0)], 0.006, "steel", 6)
    if luck.random() < 0.6:  # rain stands in a fold of it, a leaf or two
        for _ in range(4):
            x, v = luck.uniform(-0.45, 0.45) * wide, luck.uniform(0.55, 0.95)
            _bits(p, [(x, -v * deep, float(lie(np.array([x]), np.array([v]))[0]) + 0.004)], luck, 1.0)


@_part("balcony")
def _balcony(p, wide=2.4, deep=1.0, full=True, washing=True):
    p.box((0, -deep / 2, -0.07), (wide, deep, 0.14), "concrete", edge=0.012).box((0, -deep + 0.03, -0.16), (wide, 0.06, 0.05), "concrete")
    kind = p.chance.randrange(3)
    for s in (-1, 1):
        for i in range(int(deep / 0.12)):
            p.rod((s * (wide / 2 - 0.03), -0.06 - i * 0.12, 0), (s * (wide / 2 - 0.03), -0.06 - i * 0.12, 1.02), 0.007, "dark", 6)
        p.box((s * (wide / 2 - 0.03), -deep / 2, 1.04), (0.04, deep, 0.035), "dark")
    p.box((0, -deep + 0.03, 1.04), (wide, 0.05, 0.04), "dark")
    if kind == 0:
        p.box((0, -deep + 0.03, 0.5), (wide - 0.06, 0.012, 0.86), p.chance.choice(["paint #5c7276", "paint #8a6f50", "glass #7fa3a6"]))
        for i in range(4):
            p.box((-wide / 2 + 0.05 + i * (wide - 0.1) / 3, -deep + 0.045, 0.5), (0.04, 0.03, 1.0), "dark")
    else:
        for i in range(int(wide / 0.11)):
            p.rod((-wide / 2 + 0.05 + i * 0.11, -deep + 0.03, 0), (-wide / 2 + 0.05 + i * 0.11, -deep + 0.03, 1.02), 0.007, "dark", 6)
    if full:
        x = -wide / 2 + 0.15
        p.rod((-wide / 2, -deep + 0.12, 1.75), (wide / 2, -deep + 0.12, 1.75), 0.012, "steel")
        while washing and x < wide / 2 - 0.3:
            w, h = p.chance.uniform(0.28, 0.5), p.chance.uniform(0.35, 0.85)
            tint, q, f = p.chance.choice(["cloth #a63f3a", "cloth #d0cabc", "cloth #3d5f86", "cloth #58724e", "cloth #2c2e33", "cloth #b98a3c"]), x, p.chance.uniform(0, 6)
            p.sheet(lambda u, v: (q + u * w, -deep + 0.12 + 0.03 * np.sin(u * 14 + f) * v + 0.02 * np.sin(v * 5 + f), 1.75 - v * h), 12, 8, tint)
            for e in (0.06, 0.94):
                p.box((q + e * w, -deep + 0.12, 1.75), (0.012, 0.03, 0.06), "plastic #c9a24a")
            x += w + p.chance.uniform(0.04, 0.3)
        for i in range(p.chance.randrange(1, 4)):
            q = p.chance.uniform(-0.4, 0.4) * wide
            if p.chance.random() < 0.5:
                p.box((q, -0.28, 0.17), (0.42, 0.32, 0.32), "plastic " + p.chance.choice(["#3f6d8c", "#a7a294", "#77403a"]), edge=0.01)
            else:
                _bush(p, (q, -deep + 0.24, 0), 0.5)


def _bush(p, at, high=0.6, pot=True, count=90):
    """A plant in a pot: every leaf is bent and has its own turn."""
    x, y, z = at
    r = high * 0.22
    if pot:
        p.round([(r * 0.7, 0), (r, high * 0.32), (r * 1.12, high * 0.32), (r * 1.12, high * 0.38), (r * 0.95, high * 0.38), (r * 0.9, high * 0.33), (0, high * 0.33)], at, p.chance.choice(["paint #8d5139", "plastic #6b6f70", "concrete"]), None, 18)
    green, verts, faces = p.chance.choice(["cloth #3f5b2c", "cloth #4e6a35", "cloth #2f4a30"]), [], []
    for i in range(count):
        a, up, long = p.chance.uniform(0, 6.283), p.chance.uniform(0.1, 1.25), high * p.chance.uniform(0.25, 0.6)
        base = np.array([x, y, z + high * p.chance.uniform(0.3, 0.55)])
        out = np.array([math.cos(a) * math.cos(up), math.sin(a) * math.cos(up), math.sin(up)])
        side = np.cross(out, (0, 0, 1))
        side = side / max(np.linalg.norm(side), 1e-6) * long * 0.13
        n = len(verts)
        for t, w in ((0, 0.15), (0.35, 0.9), (0.7, 0.75), (1, 0)):
            mid = base + out * long * t - np.array([0, 0, 1]) * long * 0.55 * t * t * math.cos(up)
            verts += [mid + side * w, mid - side * w]
        faces += [[n, n + 1, n + 3, n + 2], [n + 2, n + 3, n + 5, n + 4], [n + 4, n + 5, n + 7, n + 6]]
    p.add(verts, faces, green, True)


# Signs that glow ------------------------------------------------------------------------------------------------------------
_NEON = ["#ff2e6e", "#22e6ff", "#ffb02e", "#8a5cff", "#3dff9a", "#ff5a2a", "#ff4fd8", "#4a8cff"]
_SIGN_SAYS = ["ラーメン", "居酒屋", "カラオケ", "薬局", "電気街", "食堂", "HOTEL", "NOODLES", "ARCADE", "24H OPEN", "SYNTH BAR", "CLINIC", "RAMEN", "TATTOO", "PAWN", "酒場", "茶", "夜市", "マッサージ", "餃子"]
_DOWN = ["ホテル", "居酒屋", "ラーメン", "カラオケ", "麻雀", "薬局", "電気", "HOTEL", "BAR", "CLINIC", "歌舞伎", "寿司", "焼肉", "24H"]


def _wires_of(p, x, z, side=1):
    """The small box and the wires every sign has."""
    p.box((x, -0.05, z), (0.16, 0.09, 0.10), "dark").tube(_hang((x + side * 0.05, -0.08, z - 0.04), (x + side * 0.4, -0.02, z - 0.1), 0.12), 0.006, "rubber", 6).tube(_hang((x - side * 0.05, -0.08, z - 0.04), (x + side * 0.3, -0.02, z - 0.35), 0.16), 0.005, "rubber", 6)


_FACES = [("#e9e2cf", "#b3202a", "#1c2430"), ("#12151b", "#ff2e6e", "#f2ead8"), ("#c4202c", "#fff1d6", "#ffc93c"), ("#0d3f7a", "#eaf2ff", "#ffb02e"), ("#f0b323", "#16181d", "#b3202a"), ("#10564b", "#f3ecd8", "#ffd23c"), ("#1a1030", "#22e6ff", "#ff4fd8"), ("#e6e4dc", "#17457a", "#d9462a")]
_SMALL = ["since 1987", "B1F - 3F", "0120-77-4410", "営業時間 18:00-5:00", "open till late", "2F", "地下一階", "best in town", "初回無料", "no. 14"]


def _face(p, at, wide, high, words, down=False, bright=1.0, luck=None, tones=None):
    """The front of a lit sign: a colour, a border, big letters, a mark and some small print."""
    luck = luck or p.chance
    ground, ink, more = tones or luck.choice(_FACES)
    x, y, z = at
    p.box((x, y, z), (wide, 0.008, high), "glow %s %.2f" % (ground, 0.85 * bright), edge=0.002)
    y -= 0.005
    kind, big = luck.randrange(4), "glow %s %.2f" % (ink, 2.6 * bright)
    if kind == 0:
        for s in (-1, 1):
            p.box((x, y, z + s * (high / 2 - high * 0.05 - 0.01)), (wide * 0.94, 0.002, 0.016 + high * 0.012), "glow %s %.2f" % (more, 1.6 * bright), edge=0.0005)
    elif kind == 1:
        p.frame((x, y, z), (wide * 0.95, high * 0.93), 0.014, 0.003, "glow %s %.2f" % (more, 1.6 * bright))
    elif kind == 2:
        p.box((x, y, z - high / 2 + high * 0.09), (wide, 0.002, high * 0.18), "glow %s %.2f" % (more, 1.2 * bright), edge=0.0005)
    if down:
        mark = min(wide * 0.36, high * 0.08)
        top = high * (0.10 if kind != 2 else 0.08)
        p.round([(mark, 0), (mark, 0.002), (0, 0.002)], (x, y, z + high / 2 - top - mark * 0.5), "glow %s %.2f" % (more, 2.0 * bright), _F, 26)
        room = high - top - mark * 1.8 - high * 0.14
        step = room / len(words)
        for i, letter in enumerate(words):
            p.text(letter, (x, y - 0.002, z + high / 2 - top - mark * 1.9 - step * (i + 0.5)), min(step * 0.80, wide * 0.72), big, 0.010)
        p.text(luck.choice(_SMALL), (x, y - 0.002, z - high / 2 + high * 0.055), min(0.07, wide * 0.1), "glow %s %.2f" % (ground if kind == 2 else ink, 1.8 * bright), 0.002, wide=wide * 0.84)
    else:
        mark = high * 0.30
        side = -1 if luck.random() < 0.5 else 1
        room = wide - mark * 2.6 if wide > high * 1.8 else wide
        if room < wide:
            q = (x + side * (wide / 2 - mark * 1.2), y, z)
            p.round([(mark, 0), (mark, 0.002), (0, 0.002)], q, "glow %s %.2f" % (more, 2.0 * bright), _F, 30)
            p.text(words[0], (q[0], y - 0.004, z), mark * 1.05, "glow %s %.2f" % (ground, 1.0 * bright), 0.002, wide=mark * 1.5)
        q = x - side * (wide - room) / 2
        p.text(words, (q, y - 0.002, z + high * 0.08), high * 0.46, big, 0.012, wide=room * 0.90)
        p.text(luck.choice(_SMALL), (q, y - 0.002, z - high * (0.33 if kind != 2 else 0.41)), high * 0.10, "glow %s %.2f" % (ground if kind == 2 else ink, 1.8 * bright), 0.002, wide=room * 0.8)
    return ground if sum(rgb(ground)[:3]) > 0.35 else ink


@_part("blade sign", "vertical sign", "hanging sign", "street sign with letters")
def _blade(p, words=None, color=None, high=None, power=None):
    words = words or p.chance.choice(_DOWN)
    a = color or p.chance.choice(_NEON)
    b = p.chance.choice([c for c in _NEON if c != a])
    w = 0.78
    high = high or len(words) * w * 0.92 + 0.95
    out, look = -0.42 - w / 2, p.chance.randrange(5)
    tones = p.chance.choice(_FACES)
    p.here((0, 0, 0), (0, 0, 90))  # its two sides look along the wall
    p.box((out, 0, high / 2), (w, 0.20, high), "dark", edge=0.012)
    lit = a
    for s in (-1, 1):
        p.here((out, 0, 0), (0, 0, 0 if s < 0 else 180))
        if look < 3:
            lit = _face(p, (0, -0.102, high / 2), w - 0.07, high - 0.07, words, True, luck=random.Random(len(words) + look), tones=tones)
        else:
            p.box((0, -0.102, high / 2), (w - 0.07, 0.008, high - 0.07), "paint #15171c", edge=0.002)
            step = (high - 0.3) / len(words)
            for i, letter in enumerate(words):
                p.text(letter, (0, -0.125, high - 0.15 - step * (i + 0.5)), min(step * 0.78, w * 0.66), "glow %s 7" % a, 0.0, neon=0.012)
        if look > 1:
            p.tube([(-w / 2 + 0.03, -0.12, 0.04), (w / 2 - 0.03, -0.12, 0.04), (w / 2 - 0.03, -0.12, high - 0.04), (-w / 2 + 0.03, -0.12, high - 0.04)], 0.011, "glow %s 6" % b, 8, True)
        p.bolts([(t * (w / 2 - 0.012), -0.101, h) for t in (-1, 1) for h in (0.02, high - 0.02)], 0.008).back()
    for h in (0.25, high - 0.25):
        p.box((-0.21, 0, h), (0.44, 0.05, 0.05), "dark").rod((-0.02, 0, h + (0.28 if h > 1 else -0.18)), (-0.40, 0, h), 0.010, "dark").box((-0.012, 0, h), (0.02, 0.16, 0.22), "dark")
    p.tube(_hang((-0.4, 0.05, high - 0.4), (-0.02, 0.12, high - 0.7), 0.25), 0.007, "rubber", 6)
    p.back()
    for s in (-1, 1):
        p.lamp((s * 0.135, out, high / 2), power or 55 * high, lit, w * 0.8, high * 0.9, (s * 3, out, high / 2))


@_part("sign stack", "stacked signs", "tenant signs", "sign tower")
def _stack(p, count=5, power=None):
    """One small sign for every floor of a building, over each other."""
    w, z, luck = 0.92, 0.0, p.chance
    p.here((0, 0, 0), (0, 0, 90))
    for i in range(count):
        h = luck.uniform(0.62, 1.05)
        words, tones, look = luck.choice(_SIGN_SAYS), luck.choice(_FACES), luck.randrange(99)
        p.box((-0.36 - w / 2, 0, z + h / 2), (w, 0.17, h - 0.03), "dark", edge=0.01)
        for s in (-1, 1):
            p.here((-0.36 - w / 2, 0, 0), (0, 0, 0 if s < 0 else 180))
            lit = _face(p, (0, -0.088, z + h / 2), w - 0.05, h - 0.08, words, False, luck=random.Random(look), tones=tones)
            p.back()
            p.lamp((-0.36 - w / 2, s * 0.12, z + h / 2), (power or 34) * h, lit, w * 0.8, h * 0.8, (-0.36 - w / 2, s * 3, z + h / 2))
        z += h
    for x in (-0.33, -0.39 - w):
        p.rod((x, 0, -0.12), (x, 0, z + 0.15), 0.024, "zinc", 10)
    for i in range(int(z / 1.1) + 1):
        p.box((-0.17, 0, 0.1 + i * 1.1), (0.36, 0.04, 0.04), "zinc").box((-0.012, 0, 0.1 + i * 1.1), (0.024, 0.14, 0.2), "zinc").rod((-0.02, 0, 0.4 + i * 1.1), (-0.32, 0, 0.12 + i * 1.1), 0.009, "zinc")
    p.tube([(-0.30, 0.03, 0), (-0.31, 0.035, z * 0.5), (-0.30, 0.03, z), (-0.05, 0.05, z + 0.2), (-0.02, 0.05, z + 0.9)], 0.010, "rubber", 6).back()


@_part("sign", "shop sign", "light box", "lightbox sign")
def _sign(p, words=None, color=None, wide=None, high=0.62, power=None):
    words = words or p.chance.choice(_SIGN_SAYS)
    a, look = color or p.chance.choice(_NEON), p.chance.randrange(3)
    wide = wide or max(1.4, len(words) * high * (0.85 if ord(words[0]) > 999 else 0.55) + 0.9)
    p.box((0, -0.11, 0), (wide, 0.20, high), "dark", edge=0.012)
    lit = a
    if look == 2:
        p.box((0, -0.212, 0), (wide - 0.06, 0.006, high - 0.06), "paint #17181d", edge=0.002)
        p.text(words, (0, -0.25, 0), high * 0.52, "glow %s 7" % a, 0.0, neon=0.012, wide=wide - 0.4)
        p.tube([(-wide / 2 + 0.05, -0.23, -high / 2 + 0.05), (wide / 2 - 0.05, -0.23, -high / 2 + 0.05), (wide / 2 - 0.05, -0.23, high / 2 - 0.05), (-wide / 2 + 0.05, -0.23, high / 2 - 0.05)], 0.010, "glow %s 5" % p.chance.choice(_NEON), 8, True)
    else:
        lit = _face(p, (0, -0.212, 0), wide - 0.06, high - 0.06, words)
    for s in (-1, 1):
        p.box((s * wide * 0.36, -0.02, high / 2 + 0.05), (0.05, 0.05, 0.16), "zinc").rod((s * wide * 0.36, -0.2, high / 2), (s * wide * 0.36, -0.01, high / 2 + 0.3), 0.007, "zinc")
        if p.chance.random() < 0.4:  # small lamps that light it from above
            p.bent([(s * wide * 0.3, -0.02, high / 2 + 0.02), (s * wide * 0.3, -0.10, high / 2 + 0.22), (s * wide * 0.3, -0.42, high / 2 + 0.20)], 0.010, "dark", 6).round([(0.02, 0.02), (0.055, -0.05), (0.052, -0.05), (0.015, 0.0)], (s * wide * 0.3, -0.42, high / 2 + 0.19), "dark", (-20, 0, 0), 14)
    _wires_of(p, wide / 2 + 0.12, 0.05)
    p.lamp((0, -0.34, -0.05), power or 40 * wide, lit, wide * 0.9, high * 0.7, (0, -2.2, -1.6))


@_part("neon", "neon sign", "neon words", "neon light")
def _neon(p, words=None, color=None, high=0.42, power=None, back=False):
    words = words or p.chance.choice(_SIGN_SAYS)
    a = color or p.chance.choice(_NEON)
    wide = max(0.8, len(words) * high * (1.25 if ord(words[0]) > 999 else 0.85))
    if back:
        p.box((0, -0.03, 0), (wide + 0.3, 0.03, high * 1.8), "paint #15161a")
    p.text(words, (0, -0.10, 0), high, "glow %s 8" % a, 0.0, neon=0.011, wide=wide)
    for i in range(int(wide / 0.22) + 1):
        x = -wide / 2 + 0.05 + i * 0.22
        for z in (-0.42, 0.42):
            p.rod((x, 0, z * high), (x, -0.095, z * high), 0.004, "glass", 5)
    p.tube(_hang((-wide / 2, -0.09, -high * 0.5), (wide / 2, -0.09, -high * 0.5), 0.05), 0.004, "rubber", 5)
    _wires_of(p, wide / 2 + 0.2, high * 0.2)
    p.lamp((0, -0.25, 0), power or 45 * wide, a, wide, high, (0, -2, -0.6))


@_part("screen", "led screen", "billboard", "advert", "video wall", "hologram")
def _screen(p, words=None, color=None, wide=4.0, high=2.4, power=None):
    a = color or p.chance.choice(_NEON)
    b = p.chance.choice([c for c in _NEON if c != a])
    words = words or p.chance.choice(["DREAM ON", "NOVA COLA", "未来", "SLEEP LESS", "体験", "BE MORE", "夜の街", "NEW YOU"])
    p.box((0, -0.16, 0), (wide + 0.16, 0.30, high + 0.16), "dark", edge=0.02).box((0, -0.315, 0), (wide, 0.012, high), "screen %s %s 2.4" % (a, b), edge=0.002)
    big = p.chance.randrange(3)
    y = -0.324
    if big == 0:
        p.round([(min(wide, high) * 0.34, 0), (min(wide, high) * 0.34, 0.002), (0, 0.002)], (wide * 0.2, y + 0.002, high * 0.08), "screen %s %s 5" % (b, a), _F, 48)
        for i in range(7):
            p.box((wide * 0.2, y - 0.003, high * 0.02 - i * high * 0.055), (min(wide, high) * 0.7, 0.002, high * 0.012 * (1 + i * 0.35)), "screen %s %s 2.4" % (a, b), edge=0.0005)
    elif big == 1:
        for i in range(9):
            r = min(wide, high) * (0.08 + 0.045 * i)
            p.hoop((-wide * 0.18, y, 0), r, 0.008 + 0.004 * (i % 3), "glow %s 7" % (b if i % 2 else "#ffffff"), n=48, sides=4)
    else:
        for i in range(16):
            h = high * (0.15 + 0.6 * abs(math.sin(i * 1.7 + 1)))
            p.box((-wide * 0.45 + i * wide * 0.06, y, -high / 2 + 0.05 + h / 2), (wide * 0.035, 0.003, h), "glow %s 4" % (b if i % 3 else "#ffffff"), edge=0.0005)
    p.text(words, (0, y - 0.004, -high * 0.02), high * 0.22, "glow #ffffff 8", 0.002, wide=wide * 0.86)
    p.text(p.chance.choice(["it finds you", "もっと先へ", "from 9.99 a month", "今夜だけ", "level 34 now open"]), (0, y - 0.004, -high * 0.24), high * 0.065, "glow %s 7" % b, 0.002, wide=wide * 0.7)
    p.box((wide * 0.36, y, high * 0.4), (wide * 0.2, 0.003, high * 0.08), "glow #ffffff 5", edge=0.0005).text("LIVE", (wide * 0.36, y - 0.004, high * 0.4), high * 0.05, "black", 0.001)
    for i in range(int(wide / 0.8) + 1):
        for s in (-1, 1):
            p.box((-wide / 2 + i * wide / int(wide / 0.8), -0.02, s * (high / 2 + 0.05)), (0.06, 0.06, 0.24), "zinc")
    p.rod((-wide / 2, -0.24, high / 2 + 0.2), (wide / 2, -0.24, high / 2 + 0.2), 0.016, "zinc")
    for i in range(5):
        p.rod((-wide / 2 + i * wide / 4, -0.24, high / 2 + 0.06), (-wide / 2 + i * wide / 4, -0.24, high / 2 + 0.2), 0.012, "zinc")
    p.lamp((0, -0.5, 0), power or 42 * wide * high, a, wide * 0.9, high * 0.9, (0, -4, -1.8))


@_part("lantern", "paper lantern", "red lantern")
def _lantern(p, words=None, color="#ff3b1f", high=0.52, power=14):
    r = high * 0.36
    ribs = [(r * math.sin(math.pi * (0.12 + 0.76 * t / 36)) ** 0.7 + 0.004 * (-1) ** t, -0.12 - high + high * t / 36) for t in range(37)]
    p.round(ribs, (0, 0, 0), "glow %s 2.6" % color, None, 28)
    for z in (-0.12, -0.12 - high):
        p.round([(ribs[0][0] + 0.004, z - 0.02), (ribs[0][0] + 0.004, z + 0.02), (0, z + 0.02)], (0, 0, 0), "plastic #15110f", None, 24)
    words = words or p.chance.choice(["酒", "祭", "麺", "福", "串"])
    p.text(words, (0, -r - 0.008, -0.12 - high / 2), high * 0.30, "plastic #160b08", 0.003, down=True)
    p.rod((0, 0, 0), (0, 0, -0.12), 0.004, "rubber", 6)
    for i in range(7):
        p.rod((0.012 * math.cos(i), 0.012 * math.sin(i), -0.14 - high), (0.02 * math.cos(i), 0.02 * math.sin(i), -0.30 - high), 0.003, "cloth #b03a20", 4)
    p.lamp((0, 0, -0.45 - high), power, color, 0.12)


# On the ground --------------------------------------------------------------------------------------------------------------
@_part("vending machine", "drinks machine", "drink machine")
def _vending(p, color=None, power=70):
    a = color or p.chance.choice(["#c22a2f", "#2a62b8", "#e8e6de", "#1f8f86"])
    w, d, h = 1.02, 0.74, 1.86
    p.box((0, 0, h / 2 + 0.04), (w, d, h), "paint " + a, edge=0.016).box((0, 0, 0.03), (w - 0.06, d - 0.06, 0.06), "black")
    f, z0 = -d / 2, 0.86
    p.box((0, f - 0.012, z0 + 0.48), (w - 0.07, 0.03, 0.98), "dark").box((0, f - 0.022, z0 + 0.48), (w - 0.13, 0.03, 0.92), "glow #eaf4ff 1.1")
    for row in range(3):
        z = z0 + 0.08 + row * 0.30
        p.box((0, f - 0.055, z - 0.012), (w - 0.13, 0.07, 0.012), "steel").box((0, f - 0.092, z - 0.03), (w - 0.13, 0.012, 0.045), "plastic #e9e9e4")
        for i in range(9):
            x, tall = -0.40 + i * 0.10, p.chance.random() < 0.5
            tint = p.chance.choice(["#c9262b", "#1f57a8", "#2b8a4b", "#e3a81e", "#e9e6dc", "#6b3a1f", "#111418", "#d86a1a", "#7e2f8a", "#58b8c9"])
            line = [(0.026, 0), (0.030, 0.006), (0.030, 0.15), (0.012, 0.19), (0.012, 0.21), (0, 0.21)] if tall else [(0.026, 0), (0.031, 0.006), (0.031, 0.112), (0.026, 0.120), (0, 0.120)]
            p.round(line, (x, f - 0.062, z), "plastic " + tint, None, 12).box((x, f - 0.0935, z + (0.09 if tall else 0.062)), (0.030, 0.002, 0.03), "paper")
            p.box((x, f - 0.099, z - 0.022), (0.05, 0.006, 0.014), "glow %s 4" % p.chance.choice(["#43ff7a", "#43ff7a", "#ff4a3a"])).box((x, f - 0.099, z - 0.042), (0.05, 0.003, 0.014), "paper #f0ead0")
    p.box((0, f - 0.114, z0 + 0.48), (w - 0.10, 0.005, 0.96), "glass", edge=0.001).frame((0, f - 0.09, z0 + 0.48), (w - 0.05, 1.0), 0.03, 0.06, "steel")
    p.box((0, f - 0.01, 0.18 + 0.12), (0.62, 0.03, 0.24), "dark").box((0, f - 0.028, 0.31), (0.56, 0.012, 0.18), "plastic #22252a", (-8, 0, 0))
    p.box((0.38, f - 0.015, 0.62), (0.17, 0.03, 0.26), "steel").box((0.38, f - 0.034, 0.69), (0.10, 0.008, 0.035), "glow #ff7a2a 3").box((0.35, f - 0.034, 0.61), (0.012, 0.008, 0.05), "black").box((0.41, f - 0.034, 0.60), (0.05, 0.02, 0.02), "black").round([(0.012, 0), (0.012, 0.008), (0, 0.008)], (0.38, f - 0.03, 0.54), "steel", _F, 12)
    p.box((-0.10, f - 0.012, 0.66), (0.70, 0.006, 0.20), "paper #f1ecdc").text(p.chance.choice(["COLD", "つめたい", "あったか~い", "ENERGY"]), (-0.10, f - 0.018, 0.66), 0.09, "plastic " + p.chance.choice(["#1f57a8", "#c9262b"]), 0.003)
    p.box((0, f - 0.02, h - 0.02), (w - 0.06, 0.04, 0.09), "glow %s 2.5" % p.chance.choice(["#ffffff", "#ff4a5a", "#5ad1ff"])).lamp((0, f - 0.30, z0 + 0.4), power, "#e6f1ff", 0.8, 0.9, (0, f - 2.5, 0.3))


@_part("terminal", "kiosk", "atm", "cash machine", "ticket machine")
def _terminal(p, color=None, power=16):
    a = color or p.chance.choice(["#2b3138", "#5a4a24", "#3a4a52"])
    glow = p.chance.choice(_NEON)
    p.box((0, 0, 0.10), (0.62, 0.52, 0.20), "dark").box((0, 0.03, 0.72), (0.56, 0.42, 1.10), "paint " + a, edge=0.02).box((0, 0.06, 1.55), (0.60, 0.34, 0.62), "paint " + a, (-10, 0, 0), 0.02)
    p.here((0, -0.125, 1.56), (-10, 0, 0)).box((0, 0, 0), (0.50, 0.02, 0.44), "black").box((0, -0.012, 0.02), (0.44, 0.008, 0.34), "screen %s #101a2a 2.2" % glow).text(p.chance.choice(["INSERT CARD", "残高照会", "TOUCH TO START"]), (0, -0.018, 0.08), 0.035, "glow #ffffff 6", 0.001, wide=0.38)
    for i in range(4):
        p.box((-0.12, -0.018, 0.02 - i * 0.045), (0.14, 0.003, 0.028), "glow %s 3" % glow).box((0.12, -0.018, 0.02 - i * 0.045), (0.14, 0.003, 0.028), "glow %s 3" % glow)
    p.back().here((0, -0.27, 1.16), (62, 0, 0)).box((0, 0, 0), (0.54, 0.03, 0.26), "steel")
    for i in range(4):
        for j in range(4):
            p.box((-0.15 + i * 0.045, -0.02, -0.06 + j * 0.042), (0.034, 0.016, 0.030), "plastic " + ("#d8d6cc" if i < 3 else ["#b8312b", "#c9a227", "#2c8a4a", "#d8d6cc"][j]), edge=0.004)
    p.box((0.14, -0.02, 0.05), (0.13, 0.02, 0.016), "black").box((0.14, -0.018, 0.05), (0.16, 0.012, 0.045), "glow #3dff9a 2").back()
    p.box((0, -0.19, 0.62), (0.40, 0.03, 0.10), "steel").box((0, -0.207, 0.62), (0.34, 0.006, 0.03), "black")
    for i in range(7):
        p.box((0, -0.182, 0.28 + i * 0.03), (0.34, 0.012, 0.010), "dark")
    p.box((0, -0.16, 1.90), (0.60, 0.10, 0.12), "glow %s 3" % glow).text("ATM", (0, -0.213, 1.90), 0.07, "black", 0.002).lamp((0, -0.5, 1.6), power, glow, 0.4, 0.4, (0, -1.5, 0.6))


@_part("dumpster", "skip", "garbage container")
def _dumpster(p, color=None):
    a = "paint " + (color or p.chance.choice(["#2f5a46", "#3c5a78", "#6e5a2c"]))
    p.box((0, 0, 0.68), (1.8, 0.95, 0.98), a, edge=0.012)
    for i in range(6):
        p.box((-0.75 + i * 0.30, -0.49, 0.66), (0.05, 0.04, 0.90), a).box((-0.75 + i * 0.30, 0.49, 0.66), (0.05, 0.04, 0.90), a)
    p.box((0, 0, 1.15), (1.90, 1.05, 0.06), a).box((0, 0, 0.24), (1.84, 0.99, 0.06), a)
    for s in (-1, 1):
        p.box((s * 0.46, 0.05, 1.24), (0.90, 1.02, 0.035), "plastic #1e2422", (p.chance.uniform(4, 14), 0, 0), 0.01).box((s * 0.98, 0, 0.92), (0.12, 0.30, 0.10), a)
        for t in (-1, 1):
            p.round([(0.08, -0.03), (0.09, -0.02), (0.09, 0.02), (0.08, 0.03), (0, 0.03)], (s * 0.75, t * 0.36, 0.09), "rubber", (0, 90, 0), 18).box((s * 0.75, t * 0.36, 0.17), (0.09, 0.07, 0.09), "zinc")
    p.text(p.chance.choice(["WASTE 07", "NO DUMPING", "ゴミ"]), (0, -0.492, 0.75), 0.17, "paint #c9c5b4", 0.002)


@_part("trash bags", "trash", "garbage bags", "bin bags", "garbage")
def _bags(p, count=5):
    for i in range(count):
        r = p.chance.uniform(0.22, 0.34)
        a, far = p.chance.uniform(0, 6.283), 0.0 if i == 0 else p.chance.uniform(0.3, 0.62)
        x, y, z = far * math.cos(a) * 1.4, far * math.sin(a) * 0.7, (r * 1.1 if i > 2 and far < 0.42 else 0)
        f, g_ = p.chance.uniform(0, 9), p.chance.uniform(0, 9)

        def bag(u, v):
            t, h = u * 2 * np.pi, v * np.pi
            fold = 1 + 0.07 * np.sin(t * 5 + f + h * 2) * np.sin(h) + 0.05 * np.sin(t * 11 + g_ + 5 * h) + 0.035 * np.sin(h * 13 + t * 3 + f)
            neck = 0.10 + 0.90 * np.sin(np.minimum(h, np.pi * 0.93)) ** 0.62
            return x + r * neck * fold * np.cos(t), y + r * neck * fold * np.sin(t), z + r * (0.80 - 0.86 * np.cos(h) + 0.22 * np.maximum(0, h - 2.7)) - r * 0.02 * fold
        p.sheet(bag, 44, 26, "plastic " + p.chance.choice(["#121315", "#121315", "#1c2430", "#8f9aa0"]))
        p.tube([(x, y, z + r * 1.62), (x + 0.03, y, z + r * 1.85), (x + 0.09, y + 0.03, z + r * 1.95)], [0.020, 0.028, 0.045], "plastic #121315", 8)


@_part("boxes", "cardboard boxes", "cardboard box", "parcels", "carton")
def _cartons(p, count=6):
    z, x, row = 0.0, 0.0, []
    for i in range(count):
        w, d, h = p.chance.uniform(0.3, 0.55), p.chance.uniform(0.28, 0.42), p.chance.uniform(0.2, 0.4)
        if i and p.chance.random() < 0.55 and z < 1.1:
            at = (x + p.chance.uniform(-0.04, 0.04), p.chance.uniform(-0.04, 0.04), z)
        else:
            x += 0.52
            z, at = 0.0, (x, p.chance.uniform(-0.1, 0.1), 0.0)
        z = at[2] + h
        c = "paper " + p.chance.choice(["#a27a4c", "#94703f", "#b08a5a"])
        p.here((at[0] - 0.52 * count * 0.25, at[1], at[2]), (0, 0, p.chance.uniform(-12, 12))).box((0, 0, h / 2), (w, d, h), c, edge=0.003)
        p.box((0, -0.0005, h / 2), (0.05, d + 0.002, h + 0.002), "plastic #b69a63", edge=0.0005).box((w * 0.25, -d / 2 - 0.001, h * 0.45), (0.11, 0.002, 0.08), "paper #e6e2d6", None, 0.0005).text(p.chance.choice(["FRAGILE", "取扱注意", "THIS SIDE UP", "NC-77"]), (-w * 0.2, -d / 2 - 0.002, h * 0.7), 0.035, "paper #3a2a1a", 0.001, wide=w * 0.4)
        if p.chance.random() < 0.3:
            for s in (-1, 1):
                p.box((s * w * 0.45, 0, h + 0.05), (w * 0.4, d, 0.004), c, (0, -s * p.chance.uniform(25, 60), 0), 0.001)
        p.back()


@_part("crates", "crate", "bottle crates", "plastic crates")
def _crates(p, count=4, color=None):
    a = "plastic " + (color or p.chance.choice(["#b3392c", "#c9962a", "#2f5f94", "#3a7a4e"]))
    for i in range(count):
        p.here((p.chance.uniform(-0.02, 0.02), p.chance.uniform(-0.02, 0.02), i * 0.305), (0, 0, p.chance.uniform(-4, 4)))
        for s in (-1, 1):
            for z, h in ((0.03, 0.06), (0.15, 0.03), (0.265, 0.06)):
                p.box((0, s * 0.175, z), (0.52, 0.012, h), a, edge=0.003).box((s * 0.255, 0, z), (0.012, 0.35, h), a, edge=0.003)
            for k in range(6):
                p.box((-0.25 + k * 0.10, s * 0.177, 0.15), (0.022, 0.016, 0.28), a, edge=0.003)
            for k in range(4):
                p.box((s * 0.257, -0.165 + k * 0.11, 0.15), (0.016, 0.022, 0.28), a, edge=0.003)
        p.box((0, 0, 0.008), (0.5, 0.34, 0.012), a)
        if i == count - 1:
            for k in range(20):
                if p.chance.random() < 0.7:
                    p.round([(0.03, 0), (0.032, 0.01), (0.032, 0.17), (0.013, 0.225), (0.013, 0.28), (0.016, 0.282), (0.016, 0.292), (0, 0.292)], (-0.2 + k % 5 * 0.1, -0.12 + k // 5 * 0.08, 0.02), "plastic " + p.chance.choice(["#3b2512", "#1d3a24"]), None, 12)
        p.back()


@_part("barrel", "oil drum", "drum")
def _barrel(p, color=None):
    a = "paint " + (color or p.chance.choice(["#2d5f8c", "#a8442c", "#3b3f42", "#c29a2e"]))
    line = [(0.27, 0), (0.29, 0.008), (0.292, 0.02), (0.283, 0.03)]
    for z in (0.30, 0.58):
        line += [(0.283, z - 0.025), (0.292, z - 0.010), (0.292, z + 0.010), (0.283, z + 0.025)]
    p.round([*line, (0.283, 0.85), (0.292, 0.86), (0.292, 0.88), (0.283, 0.885), (0.278, 0.868), (0, 0.866)], (0, 0, 0), a, None, 40)
    p.round([(0.035, 0), (0.035, 0.014), (0.026, 0.018), (0, 0.018)], (0.17, 0, 0.866), "steel", None, 14).round([(0.018, 0), (0.018, 0.012), (0, 0.012)], (-0.18, 0.02, 0.866), "steel", None, 12)
    p.sheet(lambda u, v: (0.2845 * np.sin((u - 0.5) * 1.0), -0.2845 * np.cos((u - 0.5) * 1.0), 0.34 + v * 0.20), 10, 1, "paper #d8c14a")


@_part("traffic cone", "cone")
def _cone(p):
    p.box((0, 0, 0.018), (0.38, 0.38, 0.036), "rubber").round([(0.145, 0.034), (0.14, 0.05), (0.112, 0.2)], (0, 0, 0), "plastic #d9531e", None, 24).round([(0.1125, 0.2), (0.090, 0.32)], (0, 0, 0), "paper #e8e6df", None, 24)
    p.round([(0.0895, 0.32), (0.072, 0.41)], (0, 0, 0), "plastic #d9531e", None, 24).round([(0.0725, 0.41), (0.056, 0.50)], (0, 0, 0), "paper #e8e6df", None, 24).round([(0.0555, 0.50), (0.028, 0.68), (0.02, 0.69), (0.018, 0.66)], (0, 0, 0), "plastic #d9531e", None, 24)


@_part("barrier", "road barrier", "construction barrier")
def _barrier(p, wide=2.0, power=6):
    for z in (0.62, 0.98):
        p.box((0, 0, z), (wide, 0.028, 0.20), "paint #d8d5ca")
        for i in range(int(wide / 0.32)):
            x = -wide / 2 + 0.18 + i * 0.32
            for s in (-1, 1):
                p.plate([(-0.11, -0.098), (0.02, -0.098), (0.11, 0.098), (-0.02, 0.098)], (x, s * 0.0155, z), 0.002, "paint #c23a22")
    for s in (-1, 1):
        p.box((s * wide * 0.4, 0, 0.56), (0.045, 0.045, 1.12), "zinc").box((s * wide * 0.4, 0, 0.03), (0.06, 0.62, 0.05), "zinc").box((s * wide * 0.4, 0, 0.09), (0.22, 0.42, 0.09), "rubber")
        p.round([(0.05, 0), (0.05, 0.03), (0.065, 0.05), (0.065, 0.13), (0.05, 0.16), (0, 0.165)], (s * wide * 0.4, 0, 1.12), "glow #ff8a1a 7", None, 18).lamp((s * wide * 0.4, -0.1, 1.3), power, "#ff8a1a", 0.06)


@_part("bollard", "post")
def _bollard(p, color="#b8931f"):
    luck, look = p.chance, "paint " + color
    seed = luck.randrange(99)
    p.round([(0.135, 0), (0.135, 0.010), (0.070, 0.016), (0, 0.016)], (0, 0, 0), "iron #3a3a38", None, 22).bolts([(0.105 * math.cos(a), 0.105 * math.sin(a), 0.010) for a in (0.78, 2.36, 3.93, 5.5)], 0.010, turn=(0, 0, 0))
    lean = luck.uniform(-3.5, 3.5)  # a car touched it once
    p.here((0, 0, 0), (luck.uniform(-3, 3), lean, 0))
    _old_round(p, [(0.062, 0.0), (0.062, 0.82), (0.055, 0.86), (0.030, 0.885), (0.001, 0.89)], (0, 0, 0), look, seed, 24, 0.045, 0.012, 0.8, [0.56, 0.80], 0.4)
    for z in (0.58, 0.70):  # bands that shine back, scratched
        _old_round(p, [(0.0634, z), (0.0634, z + 0.058)], (0, 0, 0), "paint #1c1d1f", seed + 2, 24, 0.03, 0.012, 0.35, None, 0.5, 0.0)
    if luck.random() < 0.6:
        _glued(p, 0.0645, 0.44, luck.uniform(-0.6, 0.6), 0.07, 0.05, luck)
    p.back()


@_part("fire hydrant", "hydrant")
def _hydrant(p, color="#a8261f"):
    a = "paint " + color
    p.round([(0.17, 0), (0.17, 0.03), (0.11, 0.04), (0.105, 0.10), (0.10, 0.46), (0.125, 0.48), (0.125, 0.52), (0.115, 0.54), (0.10, 0.62), (0.06, 0.69), (0.03, 0.71), (0.03, 0.76), (0, 0.76)], (0, 0, 0), a, None, 28)
    for turn, q in (((90, 0, 0), (0, -0.09, 0.40)), ((0, 90, 0), (0.09, 0, 0.42)), ((0, -90, 0), (-0.09, 0, 0.42))):
        p.round([(0.055, 0), (0.055, 0.05), (0.07, 0.055), (0.07, 0.085), (0.05, 0.095), (0.022, 0.10), (0.022, 0.125), (0, 0.125)], q, a, turn, 18)
    p.bolts([(0.145 * math.cos(a_), 0.145 * math.sin(a_), 0.03) for a_ in np.arange(8) * 0.785], 0.012, turn=(0, 0, 0)).tube(_hang((0.03, -0.21, 0.40), (0.10, -0.08, 0.50), 0.07), 0.005, "steel", 5)


@_part("manhole", "manhole cover", "drain cover")
def _manhole(p):
    p.round([(0.40, 0.0), (0.40, 0.006), (0.36, 0.008), (0.36, 0.0)], (0, 0, 0), "concrete #4c4a47", None, 48).round([(0.345, 0.0), (0.345, 0.008), (0.335, 0.010), (0, 0.010)], (0, 0, 0), "steel #57585a", None, 48)
    for r in (0.31, 0.20, 0.09):
        p.hoop((0, 0, 0.010), r, 0.006, "steel #6a6b6d", "z", 48, 6)
    for i in range(24):
        a = i * math.pi / 12
        p.box((0.255 * math.cos(a), 0.255 * math.sin(a), 0.012), (0.07, 0.022, 0.008), "steel #6a6b6d", (0, 0, math.degrees(a)), 0.003)
        if i % 2:
            p.box((0.145 * math.cos(a), 0.145 * math.sin(a), 0.012), (0.06, 0.018, 0.008), "steel #6a6b6d", (0, 0, math.degrees(a)), 0.003)


@_part("drain", "gutter grate", "storm drain")
def _drain(p, wide=0.6):
    p.box((0, 0, 0.001), (wide, 0.36, 0.002), "black", edge=0.0005)
    for s in (-1, 1):
        p.box((0, s * 0.185, 0.006), (wide + 0.04, 0.02, 0.014), "steel #5d5e60").box((s * wide / 2, 0, 0.006), (0.02, 0.36, 0.014), "steel #5d5e60")
    for i in range(int(wide / 0.045)):
        p.box((-wide / 2 + 0.03 + i * 0.045, 0, 0.007), (0.016, 0.35, 0.012), "steel #5d5e60", edge=0.003)


@_part("potted plant", "plant", "plant pot", "planter")
def _plant(p, high=0.9, count=150):
    _bush(p, (0, 0, 0), high, True, count)


@_part("gas bottle", "gas cylinder", "propane tank")
def _gas(p, color=None, count=1):
    """Tall gas bottles as they stand behind kitchens: a welded seam, a collar, a valve, a hose, and years of being rolled about."""
    luck = p.chance
    for i in range(count):
        x, seed = i * 0.36, luck.randrange(99)
        look = "paint " + (color or luck.choice(["#8d918c", "#a3552f", "#4a6f86", "#8a8d84"]))
        _old_round(p, [(0.118, 0.0), (0.128, 0.0), (0.128, 0.055), (0.122, 0.060)], (x, 0, 0), look, seed + 1, 32, 0.02, 0.004, 1.0, None, 0.4)
        line = [(0.120, 0.045), (0.146, 0.060), (0.155, 0.095)] + [(0.155, 0.47), (0.1585, 0.476), (0.1585, 0.488), (0.155, 0.494)] + [(0.155, 0.885)] + [(0.155 * math.cos(t) ** 0.8 + 0.002, 0.885 + 0.150 * math.sin(t)) for t in np.linspace(0.12, 1.42, 8)]
        _old_round(p, line, (x, 0, 0), look, seed, 36, 0.045, 0.010, 0.62, [0.90, 0.47], 0.45, 0.02)
        # the collar that keeps the valve from harm, open at two places
        for a0, a1 in ((0.35, 2.55), (3.45, 5.75)):
            t = np.linspace(a0, a1, 15)
            for r in (0.094, 0.089):
                v = np.concatenate([np.stack([x + r * np.cos(t), r * np.sin(t), np.full(15, z)], 1) for z in (1.000, 1.165)])
                p.add(v, [[k, k + 1, k + 16, k + 15] for k in range(14)], look, True, rusty=np.full(30, 0.45))
            p.tube([(x + 0.0915 * math.cos(q), 0.0915 * math.sin(q), 1.167) for q in t], 0.0055, look, 6)
        p.round([(0.026, 1.02), (0.026, 1.055), (0.017, 1.060), (0.017, 1.11), (0.024, 1.115), (0.024, 1.135), (0, 1.137)], (x, 0, 0), "copper #a88a4a", None, 14)
        p.round([(0.012, 0.017), (0.012, 0.050), (0.016, 0.052), (0.016, 0.066), (0, 0.067)], (x, 0, 1.085), "copper #a88a4a", _F, 10).hoop((x, 0, 1.150), 0.030, 0.0055, "paint #a3352a", "z", 18, 6)
        for q in range(3):
            p.rod((x, 0, 1.150), (x + 0.028 * math.cos(q * 2.09), 0.028 * math.sin(q * 2.09), 1.150), 0.004, "paint #a3352a", 5)
        # regulator and hose, up to the wall
        p.round([(0.030, 0), (0.034, 0.006), (0.034, 0.016), (0.020, 0.024), (0, 0.026)], (x, -0.075, 1.085), "steel", _F, 18).tube(_bend_through(np.array([(x, -0.085, 1.075), (x + 0.03, -0.13, 1.00), (x + 0.13, -0.05, 0.94), (x + 0.21, 0.10, 1.10), (x + 0.20, 0.19, 1.32), (x + 0.20, 0.20, 1.62)]), 5), 0.0085, "rubber #3a2a22", 8)
        for z in (1.36, 1.55):
            p.box((x + 0.20, 0.198, z), (0.034, 0.018, 0.012), "zinc", edge=0.003)
        # what it says: a big warning, small print, and the number punched into it
        on = lambda a, z, up: np.stack([x + (0.1565 + up) * np.sin(np.asarray(a) / 0.1565), -(0.1565 + up) * np.cos(np.asarray(a) / 0.1565), np.asarray(z, float)], 1)
        ink = "sign #d8d2c0" if sum(rgb(look.split()[1])[:3]) < 0.75 else "sign #7a2420"
        _letters(p, luck.choice(["PROPANE", "GAS", "LPG"]), (luck.uniform(-0.04, 0.04), 0, 0.70), 0.062, ink, "heavy", 0.26, bend=lambda a, z, up=0.0, more=0.0: on(a, z, 0.0012))
        _letters(p, "%d KG" % luck.choice([20, 30, 47]), (0, 0, 0.615), 0.032, ink, "narrow", 0.2, bend=lambda a, z, up=0.0, more=0.0: on(a, z, 0.0012))
        _glued(p, 0.1570, 0.36, luck.uniform(-0.5, 0.5), 0.105, 0.105, luck, 0.6, (x, 0, 0))
        if luck.random() < 0.7:
            _glued(p, 0.1572, 0.56, luck.uniform(0.7, 1.2) * luck.choice([-1, 1]), 0.09, 0.06, luck, 0.8, (x, 0, 0))
    long = (count - 1) * 0.36  # one chain holds them all
    p.tube(_bend_through(np.array([(-0.17, 0.17, 0.80), (-0.165, -0.03, 0.775), (0.0, -0.168, 0.76), (long, -0.168, 0.76), (long + 0.165, -0.03, 0.775), (long + 0.17, 0.17, 0.80)]), 6), 0.0065, "zinc", 6)


@_part("pallet", "wooden pallet")
def _pallet(p, count=1):
    for k in range(count):
        z = k * 0.145
        for i in range(7):
            p.box((0, -0.36 + i * 0.12, z + 0.133), (1.2, 0.09, 0.020), "wood #8d6a43", (0, 0, p.chance.uniform(-0.6, 0.6)), 0.003)
        for x in (-0.55, 0, 0.55):
            p.box((x, 0, z + 0.112), (0.10, 0.8, 0.022), "wood #7d5c39", edge=0.003).box((x, 0, z + 0.011), (0.10, 0.8, 0.022), "wood #7d5c39", edge=0.003)
            for y in (-0.35, 0, 0.35):
                p.box((x, y, z + 0.061), (0.10, 0.10, 0.078), "wood #6f5233", edge=0.004)


@_part("tyres", "tires", "tyre stack")
def _tyres(p, count=4):
    for k in range(count):
        x, y = p.chance.uniform(-0.05, 0.05), p.chance.uniform(-0.05, 0.05)
        p.round([(0.20, 0.03), (0.225, 0.004), (0.27, 0), (0.315, 0.012), (0.33, 0.04), (0.33, 0.17), (0.315, 0.198), (0.27, 0.21), (0.225, 0.206), (0.20, 0.18), (0.21, 0.105), (0.20, 0.03)], (x, y, k * 0.205), "rubber", None, 40)
        for i in range(40):
            a = i * math.pi / 20
            p.box((x + 0.330 * math.cos(a), y + 0.330 * math.sin(a), k * 0.205 + 0.105 + 0.03 * (-1) ** i), (0.010, 0.030, 0.075), "rubber", (12 * (-1) ** i, 0, math.degrees(a)), 0.002)


@_part("stool", "bar stool")
def _stool(p, color=None, high=0.72):
    luck = p.chance
    a, turn = "cloth " + (color or luck.choice(["#7a2422", "#22262b", "#8f6a2c"])), luck.uniform(0, 6)
    sit = [(0.001, high + 0.010), (0.07, high + 0.012), (0.125, high + 0.010), (0.155, high + 0.001), (0.170, high - 0.018), (0.171, high - 0.034), (0.160, high - 0.046)]
    n, m = 40, len(sit)
    t = np.arange(n) * math.tau / n
    v = np.array([(r * (1 + 0.010 * math.cos(q * 3 + turn)) * math.cos(q), r * math.sin(q), z - (0.009 * math.exp(-((r - 0.05) / 0.06) ** 2)) + (0.0022 * math.cos(q * 16) if 0.1 < r < 0.165 else 0)) for r, z in sit for q in t])
    f = np.array([[i * n + k, i * n + (k + 1) % n, (i + 1) * n + (k + 1) % n, (i + 1) * n + k] for i in range(m - 1) for k in range(n)])
    p.add(v, f[:, ::-1], a, True, tint=0.10 * _wild(v, 9.0, 2, 3), soot=np.clip(_wild(v + turn, 12.0, 3, 7) * 0.5, 0, 0.5))
    p.hoop((0, 0, high - 0.044), 0.163, 0.006, "steel", "z", 32).round([(0.150, high - 0.060), (0.160, high - 0.056), (0.160, high - 0.044), (0.0, high - 0.044)], (0, 0, 0), "zinc", None, 28, open=True)
    p.round([(0.034, high - 0.10), (0.060, high - 0.062)], (0, 0, 0), "steel", None, 18, open=True)
    p.round([(0.024, 0.03), (0.024, high * 0.55), (0.019, high * 0.555), (0.019, high - 0.06)], (0, 0, 0), "steel", None, 16)
    p.round([(0.195, 0), (0.198, 0.006), (0.190, 0.014), (0.110, 0.026), (0.040, 0.044), (0.026, 0.060)], (0, 0, 0), "steel #8f9296", None, 32, open=True).hoop((0, 0, 0.27), 0.135, 0.0095, "steel", "z")
    for k in range(3):
        q = turn + k * 2.09
        p.rod((0.02 * math.cos(q), 0.02 * math.sin(q), 0.29), (0.135 * math.cos(q), 0.135 * math.sin(q), 0.27), 0.006, "steel", 6)


@_part("bench", "park bench")
def _bench(p, wide=1.7, color=None):
    for i in range(4):
        p.box((0, -0.17 + i * 0.115, 0.44), (wide, 0.095, 0.032), "wood " + (color or "#6d4c30"), edge=0.006)
    for i in range(3):
        p.box((0, 0.24 + i * 0.022, 0.56 + i * 0.12), (wide, 0.030, 0.095), "wood " + (color or "#6d4c30"), (-10, 0, 0), 0.006)
    for x in (-wide * 0.42, 0, wide * 0.42):
        p.bent([(x, -0.20, 0), (x, -0.20, 0.415), (x, 0.22, 0.415), (x, 0.30, 0.86)], 0.017, "dark", 8).bent([(x, 0.20, 0.41), (x, 0.24, 0)], 0.017, "dark", 8).box((x, 0.02, 0.012), (0.05, 0.56, 0.02), "dark")
        p.bolts([(x, -0.17 + i * 0.115, 0.456) for i in range(4)], 0.008, turn=(0, 0, 0))


@_part("street lamp", "street light", "lamp post", "lamppost")
def _streetlamp(p, high=6.0, color="#ffcf9a", power=420, reach=1.5):
    """A steel lamp post: a door for the wires at its foot, bands with signs and flyers, an arm, and a head with cooling ribs."""
    luck, look = p.chance, "paint #3f4646"
    seed = luck.randrange(99)
    p.box((0, 0, 0.012), (0.36, 0.36, 0.024), "iron #3a3a38", edge=0.004).bolts([(sx * 0.145, sy * 0.145, 0.024) for sx in (-1, 1) for sy in (-1, 1)], 0.016, turn=(0, 0, 0))
    _old_round(p, [(0.105, 0.02), (0.100, 0.05), (0.100, 0.95), (0.092, 0.985), (0.070, 1.01), (0.060, high * 0.6), (0.046, high)], (0, 0, 0), look, seed, 26, 0.09, 0.008, 0.75, [0.95, 2.5, 3.2], 0.5)
    p.box((0, -0.0975, 0.52), (0.105, 0.012, 0.40), look, edge=0.004).box((0, -0.106, 0.52), (0.085, 0.006, 0.36), look, edge=0.003).bolts([(0, -0.109, 0.38), (0, -0.109, 0.66)], 0.008)
    for z in (1.42, 2.36, 2.86, 3.25):
        p.round([(0.0745 - z * 0.003, z), (0.0785 - z * 0.003, z + 0.003), (0.0785 - z * 0.003, z + 0.019), (0.0745 - z * 0.003, z + 0.022)], (0, 0, 0), "steel", None, 20, open=True).box((0.0, 0.082 - z * 0.003, z + 0.011), (0.030, 0.022, 0.026), "steel", edge=0.003)
    for _ in range(luck.randint(3, 6)):
        z = luck.uniform(1.12, 1.95)
        _glued(p, 0.0735 - z * 0.003, z, luck.uniform(-1.8, 1.8), luck.uniform(0.07, 0.15), luck.uniform(0.09, 0.21), luck)
    p.bent([(0, 0, high - 0.05), (0, 0, high + 0.35), (0, -reach, high + 0.45)], 0.035, look, 12, 0.35).round([(0.050, high - 0.10), (0.056, high - 0.095), (0.056, high - 0.01), (0.040, high + 0.01)], (0, 0, 0), look, None, 20, open=True)
    p.here((0, -reach + 0.02, high + 0.45), (4, 0, 0))  # its head, a shell that is wider in the middle
    n = 13
    prof = [(-0.92, 0.10, 0.020), (-0.80, 0.15, 0.040), (-0.55, 0.165, 0.052), (-0.25, 0.150, 0.056), (-0.08, 0.090, 0.050), (0.02, 0.048, 0.044)]
    v = np.array([(w * math.cos(t), y, h * math.sin(t) - 0.006) for y, w, h in prof for t in np.linspace(0, math.pi, n)])
    p.add(v, [[i * n + k, i * n + k + 1, (i + 1) * n + k + 1, (i + 1) * n + k] for i in range(len(prof) - 1) for k in range(n - 1)] + [list(range(n))], look, True, soot=np.clip(_wild(v, 6.0, 3, seed) * 0.5 + 0.1, 0, 0.6))
    for i in range(11):
        y = -0.20 - i * 0.045
        p.box((0, y, 0.052), (0.21 - 0.004 * i, 0.007, 0.042), look, edge=0.001)
    p.box((0, -0.50, -0.012), (0.31, 0.80, 0.014), "paint #2c3131", edge=0.004)
    t, s = np.meshgrid(np.linspace(0, 1, 15), np.linspace(0, 1, 11))
    bowl = np.stack([(t.ravel() - 0.5) * 0.24, -0.56 + (s.ravel() - 0.5) * 0.52, -0.016 - 0.060 * np.clip(16 * t.ravel() * (1 - t.ravel()) * s.ravel() * (1 - s.ravel()), 0, 1) ** 0.6], 1)
    p.add(bowl, [[j * 15 + i, j * 15 + i + 1, (j + 1) * 15 + i + 1, (j + 1) * 15 + i] for j in range(10) for i in range(14)], "jar %s 34" % color, True)
    p.round([(0.012, 0), (0.026, 0.004), (0.030, 0.030), (0.020, 0.048), (0, 0.052)], (0, -0.12, 0.052), "plastic #2a2c2e", None, 14)
    _midges(p, (0, -0.56, -0.25), 0.6, 12, luck)
    p.round([(0.95 * math.sin(math.pi * q), -0.95 * math.cos(math.pi * q)) for q in np.linspace(0, 1, 15)], (0, -0.56, -0.06), "halo %s 0.75" % color, None, 28)
    p.back()
    p.lamp((0, -reach - 0.56, high + 0.30), power, color, 0.22, 0.5, (0, -reach - 0.68, 0))
    if luck.random() < 0.6:
        tone = luck.choice(["sign #2a5c9a", "sign #a3302a"])
        p.round([(0.225, 0), (0.225, 0.003), (0, 0.003)], (0, -0.075, 2.62), tone, _F, 40).round([(0.225, 0.0032), (0.205, 0.0036)], (0, -0.075, 2.62), "sign", _F, 40, open=True)
        _letters(p, luck.choice(["P", "30", "40"]), (0, -0.0795, 2.62), 0.20, "sign", "heavy", 0.28)
        p.box((0, -0.066, 2.62), (0.05, 0.02, 0.56), "zinc")
    p.tube([(0.074, 0.03, 0.9), (0.071, 0.03, 2.2), (0.066, 0.03, 3.2)], 0.007, "rubber", 6)


@_part("traffic light", "traffic lights", "stop light")
def _traffic(p, high=4.6, reach=2.6, on=None):
    p.round([(0.15, 0), (0.15, 0.02), (0.085, 0.04), (0.075, high)], (0, 0, 0), "paint #4a4f4f", None, 18).bent([(0, 0, high - 0.4), (-reach * 0.5, 0, high - 0.1), (-reach - 0.6, 0, high)], 0.045, "paint #4a4f4f", 12)
    on = p.chance.randrange(3) if on is None else on
    for q in ((-reach, -0.12, high - 0.62), (-reach * 0.45, -0.12, high - 0.70), (0, -0.16, 2.6)):
        p.box((q[0], q[1], q[2]), (0.30, 0.16, 0.92), "plastic #15171a", edge=0.02).box((q[0], q[1] + 0.09, q[2]), (0.5, 0.012, 1.12), "plastic #101214", edge=0.01)
        for i, c in enumerate(("#ff2a1a", "#ffb01a", "#1affa0")):
            z = q[2] + 0.28 - i * 0.28
            p.round([(0.105, 0), (0.105, 0.012), (0, 0.022)], (q[0], q[1] - 0.08, z), "glow %s 18" % c if i == on else "plastic " + ("#3a1210", "#3a2a10", "#103a2a")[i], _F, 22)
            p.sheet(lambda u, v: (q[0] + 0.115 * np.cos(np.pi * u), q[1] - 0.08 - 0.17 * v * (0.35 + 0.65 * np.sin(np.pi * u)), z + 0.115 * np.sin(np.pi * u)), 12, 2, "plastic #15171a")
        p.box((q[0], q[1] + 0.06, q[2] + 0.55), (0.05, 0.05, 0.25), "zinc")
    p.lamp((-reach, -0.45, high - 0.62), 26, ("#ff2a1a", "#ffb01a", "#1affa0")[on], 0.1).box((0.02, -0.09, 1.1), (0.13, 0.07, 0.2), "paint #c29a2e").round([(0.03, 0), (0.026, 0.012), (0, 0.014)], (0.02, -0.126, 1.1), "steel", _F, 14)


@_part("utility pole", "power pole", "electric pole", "telephone pole")
def _pole(p, high=8.5):
    """A concrete pole that carries a street's wires, with everything that was tied, screwed and glued to it."""
    luck = p.chance
    seed = luck.randrange(99)
    wide = lambda z: 0.17 - 0.035 * (z / high)
    # its skin: cast in a mould, so it has a seam on each side, small holes, and rain draws lines down it
    rows, n = np.concatenate([[0.0, 0.01], np.arange(0.08, 3.4, 0.055), np.arange(3.5, high, 0.35), [high]]), 44
    a, z = np.meshgrid(np.arange(n) * math.tau / n, rows)
    a, z = a.ravel(), z.ravel()
    at = np.stack([np.cos(a) * 0.17, np.sin(a) * 0.17, z], 1)
    off = np.clip(_wild(at + 3.3, 3.6, 3, seed) - 0.42, 0, 1) * (0.055 * np.exp(-z / 0.8) + 0.010)  # bits that broke off, most near the ground
    r = wide(z) - off - 0.0022 * np.exp(-((np.abs(np.sin(a)) - 1.0) / 0.0012) ** 2) + 0.0010 * _wild(at, 16.0, 2, seed + 1)
    way = np.stack([np.cos(a) * 2.4, np.sin(a) * 2.4, z * 0.16], 1)
    black = 0.55 * np.clip(_wild(way * 2.6, 1.0, 3, seed + 2) + 0.02, 0, 1) + 0.6 * np.exp(-z / 0.22) + sum(0.55 * np.clip(_wild(way * 5, 1.0, 2, seed + 5) + 0.3, 0, 1) * np.exp(-np.maximum(q - z, 0) / 0.5) * (z < q) for q in (2.12, 3.4, 5.0))
    tone = 0.14 * _wild(at, 1.1, 3, seed + 4) + np.clip(off * 14, 0, 0.35)
    k, j = np.meshgrid(np.arange(len(rows) - 1), np.arange(n), indexing="ij")
    k, j = k.ravel(), j.ravel()
    p.add(np.stack([r * np.cos(a), r * np.sin(a), z], 1), np.stack([k * n + j, k * n + (j + 1) % n, (k + 1) * n + (j + 1) % n, (k + 1) * n + j], 1), "concrete #87837a", True, tint=tone, soot=np.clip(black, 0, 0.85)).round([(wide(high), 0), (0, 0.02)], (0, 0, high), "concrete #87837a", None, 24)
    # a sleeve with stripes, so that nobody drives into it
    m, h = 36, np.linspace(0.42, 1.52, 34)
    b, h = np.meshgrid(np.arange(m) * math.tau / m, h)
    b, h = b.ravel(), h.ravel()
    q = np.stack([np.cos(b) * 0.17, np.sin(b) * 0.17, h], 1)
    torn = (h > 1.36 + 0.10 * _wild(q, 5.0, 2, seed + 7)) | (h < 0.48 + 0.08 * _wild(q, 6.0, 2, seed + 8))
    s = wide(h) + 0.0035 + 0.0022 * _wild(q, 9.0, 2, seed + 9)
    band = np.floor((b / math.tau * 4 + h / 0.30) % 2)
    dye = np.where(band[:, None] > 0, np.array(_dye("#a8861f")), np.array(_dye("#1b1b1c")))
    k, j = np.meshgrid(np.arange(33), np.arange(m), indexing="ij")
    k, j = k.ravel(), j.ravel()
    f = np.stack([k * m + j, k * m + (j + 1) % m, (k + 1) * m + (j + 1) % m, (k + 1) * m + j], 1)
    p.add(np.stack([s * np.cos(b), s * np.sin(b), h], 1), f[~torn[f].any(1)], _PAPER, True, tint=dye, soot=np.clip(0.18 + 0.55 * _wild(np.stack([np.cos(b) * 0.6, np.sin(b) * 0.6, h * 0.4], 1), 3.0, 3, seed + 10), 0, 0.75))
    for z in (0.62, 1.30, 1.66, 2.12, 3.4, 5.0):  # steel bands with their buckles
        w = wide(z) + 0.004
        p.round([(w, z), (w + 0.0025, z + 0.002), (w + 0.0025, z + 0.017), (w, z + 0.019)], (0, 0, 0), "steel", None, 32, open=True).box(((w + 0.004) * math.sin(0.7), -(w + 0.004) * math.cos(0.7), z + 0.0095), (0.034, 0.014, 0.026), "steel", (0, 0, 40), 0.003)
    for _ in range(luck.randint(4, 7)):
        z = luck.uniform(1.62, 2.35)
        _glued(p, wide(z) + 0.001, z, luck.uniform(-2.2, 2.2), luck.uniform(0.09, 0.21), luck.uniform(0.10, 0.297), luck)
    # the plate with its number and a small street sign
    p.box((0, -wide(2.5) - 0.006, 2.62), (0.085, 0.004, 0.27), "sign #d8d4c6", edge=0.0008)
    for i, one in enumerate("%s%d%d" % (luck.choice("ABCDEFKLMN"), luck.randint(1, 9), luck.randint(0, 9))):
        _letters(p, one, (0, -wide(2.5) - 0.0085, 2.71 - i * 0.082), 0.052, "sign #1d2f55", "heavy", 0.06)
    # the box, its lock, its label, the pipes that go in below
    x, y = 0.0, -wide(3.0) - 0.105
    p.box((x, y, 3.05), (0.36, 0.20, 0.52), "paint #8f9188", edge=0.008).box((x, y - 0.104, 3.05), (0.32, 0.010, 0.47), "paint #8f9188", edge=0.004).box((x, y, 3.325), (0.40, 0.25, 0.018), "paint #8f9188", (6, 0, 0), 0.004).box((x + 0.12, y - 0.113, 3.05), (0.024, 0.012, 0.06), "steel", edge=0.003)
    p.plate([(-0.05, -0.043), (0.05, -0.043), (0.0, 0.045)], (x - 0.05, y - 0.1105, 3.14), 0.002, "sign #b8931f")
    for s in (-0.08, 0.0, 0.09):
        p.bent([(x + s, y, 2.80), (x + s, y, 2.62), (x + s * 1.5, y + 0.07, 2.50), (x + s * 1.5, -wide(1.6) - 0.004, 2.2)], 0.011, "zinc", 8, 0.05)
    p.box((0, -0.09, 3.22), (0.10, 0.10, 0.05), "zinc").box((0, -0.09, 2.90), (0.10, 0.10, 0.05), "zinc")
    # arms, insulators and transformers at the top
    for z, w in ((high - 0.35, 1.9), (high - 1.05, 1.5)):
        p.box((0, -0.17, z), (w, 0.08, 0.08), "zinc").rod((-w * 0.36, -0.17, z - 0.03), (0, -0.14, z - 0.5), 0.012, "zinc").rod((w * 0.36, -0.17, z - 0.03), (0, -0.14, z - 0.5), 0.012, "zinc")
        for x in (-0.46, -0.28, 0.28, 0.46):
            p.round([(0.012, 0), (0.012, 0.05), (0.05, 0.06), (0.05, 0.08), (0.028, 0.09), (0.045, 0.10), (0.045, 0.12), (0.026, 0.13), (0.036, 0.15), (0.03, 0.18), (0, 0.18)], (x * w, -0.17, z + 0.04), "plastic #d9d4c6", None, 16)
    for s in (-1, 1):
        q = (s * 0.42, -0.10, high - 2.4)
        _old_round(p, [(0.20, 0), (0.23, 0.02), (0.23, 0.66), (0.245, 0.67), (0.245, 0.71), (0.20, 0.76), (0.001, 0.78)], q, "paint #8b9190", seed + s, 26, 0.12, 0.004, 0.55, [0.66], 0.4)
        for i in range(10):
            t = i * 0.628
            p.box((q[0] + 0.245 * math.cos(t), q[1] + 0.245 * math.sin(t), q[2] + 0.32), (0.05, 0.006, 0.5), "paint #8b9190", (0, 0, math.degrees(t)), 0.002)
        for x in (-0.09, 0.09):
            p.round([(0.03, 0), (0.045, 0.03), (0.025, 0.05), (0.04, 0.08), (0.02, 0.10), (0.02, 0.15), (0, 0.15)], (q[0] + x, q[1], q[2] + 0.76), "plastic #5a3324", None, 14).tube(_hang((q[0] + x, q[1], q[2] + 0.9), (x * 3, -0.17, high - 1.0), 0.15), 0.007, "rubber", 6)
    p.box((0, -0.06, high - 2.15), (1.0, 0.09, 0.09), "zinc")
    for i in range(int((high - 2.9) / 0.45)):  # steps to climb it
        z = 2.75 + i * 0.45
        p.tube([(0, 0, z), ((0.30 if i % 2 else -0.30), 0, z), ((0.30 if i % 2 else -0.30), 0, z + 0.03)], 0.009, "steel", 6)
    for i in range(6):  # wires along it, each at its own distance, held by the bands
        t = 3.6 + i * 0.32 + (0.5 if i > 3 else 0)
        p.tube([((wide(q) + 0.012 + 0.008 * math.sin(q * 3 + i)) * math.cos(t + 0.05 * math.sin(q * 2.1 + i)), (wide(q) + 0.012 + 0.008 * math.sin(q * 3 + i)) * math.sin(t + 0.05 * math.sin(q * 2.1 + i)), q) for q in np.arange(0.0 if i % 2 else 2.0, high - 1.0, 0.35)], 0.010 if i % 2 else 0.016, "rubber", 6)
    for k in range(4):  # where the lines come together
        p.hoop((0.10, -0.2, high - 1.3 - k * 0.02), 0.13 + 0.02 * k, 0.008, "rubber", "y", 20)


@_part("food stall", "noodle stall", "street food", "market stall", "food cart")
def _stall(p, words=None, color=None, power=110):
    a = color or p.chance.choice(["#a3282a", "#1f5f6e", "#a8662a"])
    p.box((0, 0, 0.46), (2.2, 0.9, 0.86), "wood #5a3d26", edge=0.008).box((0, -0.12, 0.93), (2.4, 1.2, 0.05), "wood #8a6238", edge=0.008)
    for i in range(12):
        p.box((-1.0 + i * 0.182, -0.455, 0.46), (0.15, 0.02, 0.76), "wood #6d4a2c", edge=0.004)
    for x in (-1.12, 1.12):
        for y in (-0.62, 0.42):
            p.box((x, y, 1.15), (0.06, 0.06, 2.3), "wood #4a321f")
    n = 12
    for i in range(n):
        x0, w = -1.35 + i * 2.7 / n, 2.7 / n
        p.sheet(lambda u, v: (x0 + u * w, -1.0 + v * 1.7, 2.36 + 0.42 * np.sin(np.pi * v * 0.62 + 0.3) - 0.02 * np.sin(np.pi * u)), 3, 8, "cloth " + (a if i % 2 else "#cfc6b2"))
        p.sheet(lambda u, v: (x0 + u * w, -1.0 - 0.01 * np.sin(u * 9 + i), 2.48 - v * (0.20 + 0.04 * np.sin(np.pi * u))), 4, 3, "cloth " + (a if i % 2 else "#cfc6b2"))
    for i in range(5):  # the short curtains
        q, f = -0.95 + i * 0.44, p.chance.uniform(0, 6)
        p.sheet(lambda u, v: (q + u * 0.40, -0.66 + 0.025 * np.sin(u * 9 + f) * v, 2.24 - v * 0.42), 10, 6, "cloth #22324a")
        p.text("ラーメン屋"[i], (q + 0.20, -0.70, 2.04), 0.19, "paper", 0.001)
    p.rod((-1.12, -0.66, 2.25), (1.12, -0.66, 2.25), 0.012, "wood #4a321f")
    for x, r, h in ((-0.7, 0.20, 0.26), (-0.25, 0.17, 0.32), (0.3, 0.22, 0.20)):  # pots
        p.round([(r * 0.9, 0), (r, 0.02), (r, h), (r + 0.012, h + 0.006), (r - 0.008, h + 0.006), (r - 0.012, h - 0.05), (0, h - 0.05)], (x, 0.18, 0.955), "steel", None, 26)
        for s in (-1, 1):
            p.tube([(x + s * r, 0.14, 0.955 + h * 0.75), (x + s * (r + 0.05), 0.15, 0.955 + h * 0.75), (x + s * (r + 0.05), 0.21, 0.955 + h * 0.75), (x + s * r, 0.22, 0.955 + h * 0.75)], 0.008, "steel", 6)
    for i in range(9):  # bowls, bottles, chopsticks
        x = -1.05 + i * 0.25 + p.chance.uniform(-0.04, 0.04)
        k = p.chance.randrange(4)
        if k < 2:
            p.round([(0.035, 0), (0.04, 0.01), (0.075, 0.045), (0.085, 0.075), (0.080, 0.075), (0.065, 0.045), (0, 0.03)], (x, -0.5, 0.955), p.chance.choice(["plastic #a8262a", "plastic #e6e1d4", "plastic #23314a"]), None, 22)
        elif k == 2:
            p.round([(0.028, 0), (0.032, 0.01), (0.032, 0.12), (0.012, 0.165), (0.012, 0.19), (0.016, 0.19), (0.016, 0.21), (0, 0.21)], (x, -0.42, 0.955), p.chance.choice(["plastic #1a0f0a", "plastic #a8262a"]), None, 14)
        else:
            p.round([(0.035, 0), (0.035, 0.11), (0.031, 0.11), (0.031, 0.02), (0, 0.02)], (x, -0.42, 0.955), "wood", None, 14)
            for j in range(9):
                p.rod((x + 0.015 * math.cos(j), -0.42 + 0.015 * math.sin(j), 0.98), (x + 0.03 * math.cos(j * 1.3), -0.42 + 0.03 * math.sin(j), 1.17), 0.0028, "wood #b98d5a", 4)
    for x in (-0.75, 0.0, 0.75):
        p.rod((x, -0.25, 2.55), (x, -0.25, 2.08), 0.005, "rubber", 5).round([(0.02, 2.10), (0.03, 2.08), (0.13, 1.98), (0.128, 1.975), (0.02, 2.05)], (x, -0.25, 0), "paint #2c3a36", None, 22).round([(0.0, 2.05), (0.035, 2.02), (0.04, 1.985), (0.025, 1.955), (0, 1.945)], (x, -0.25, 0), "glow #ffd090 30", None, 16)
    p.lamp((0, -0.25, 1.88), power, "#ffc27a", 1.4, 0.3, (0, -0.35, 0)).box((0, 0.44, 1.5), (2.2, 0.03, 1.1), "wood #4a321f")
    for i in range(3):
        p.box((0, 0.33, 1.2 + i * 0.28), (2.0, 0.2, 0.02), "wood #6d4a2c")
        for k in range(12):
            p.round([(0.03, 0), (0.035, 0.01), (0.035, 0.12), (0.014, 0.17), (0.014, 0.2), (0, 0.2)], (-0.93 + k * 0.165 + p.chance.uniform(-0.03, 0.03), 0.33, 1.21 + i * 0.28), "plastic " + p.chance.choice(["#3b2512", "#1d3a24", "#a8262a", "#c9962a", "#d8d4c6"]), None, 12)


@_part("umbrella", "clear umbrella")
def _umbrella(p, color=None, light=None):
    c = "cloth " + color if color else p.chance.choice(["cloth #15171b", "cloth #6e1f27", "cloth #2a3c52", "glass #dfe9ea"])

    def top(u, v):
        t = u * 2 * np.pi
        r = 0.52 * v * (1 - 0.055 * np.abs(np.sin(t * 4)) * v)
        return r * np.cos(t), r * np.sin(t), 1.05 - 0.30 * (v ** 2.1) + 0.02 * np.abs(np.sin(t * 4)) * v
    p.sheet(top, 48, 10, c)
    for i in range(8):
        a = i * math.pi / 4
        p.tube([(0.52 * t * math.cos(a), 0.52 * t * math.sin(a), 1.042 - 0.30 * t ** 2.1) for t in (0, 0.3, 0.6, 0.85, 1)], 0.0025, "steel", 4)
    p.rod((0, 0, 0.16), (0, 0, 1.10), 0.006, "glow %s 12" % light if light else "steel", 8).tube([(0, 0, 0.16), (0, 0, 0.06), (0.02, 0, 0.025), (0.05, 0, 0.02), (0.075, 0, 0.05)], 0.011, "plastic #17181a", 8)
    if light:
        p.lamp((0, 0, 0.75), 9, light, 0.05)


@_part("litter", "rubbish on the ground", "papers on the ground")
def _litter(p, wide=2.0, count=26):
    """What lay in the rain: flat cans, cups, wet newspaper, bags, bottle caps, a chopstick or two."""
    luck = p.chance
    for i in range(count):
        x, y, a = luck.gauss(0, 0.26) * wide, luck.gauss(0, 0.26) * wide, luck.uniform(0, 360)
        k = luck.choice("nnnnncccuubsss")
        p.here((x, y, 0.004), (0, 0, a))
        if k == "n":  # paper that went soft, flat on the ground
            w, f = luck.uniform(0.06, 0.20), luck.uniform(0, 6)
            t, s = np.meshgrid(np.linspace(-0.5, 0.5, 9), np.linspace(-0.5, 0.5, 9))
            q = np.stack([t.ravel(), s.ravel()], 1)
            edge = 1 + 0.16 * _wild(q * 3 + f, 1.0, 2, i)
            v = np.stack([q[:, 0] * w * edge, q[:, 1] * w * 1.35 * edge, 0.002 + 0.014 * np.clip(_wild(q * 2.6 + f, 1.0, 2, i + 3), 0, 1)], 1)
            c = (np.arange(8)[:, None] * 9 + np.arange(8)).ravel()
            tone = luck.choice(["#a59c86", "#8f8874", "#b5ad99", "#7d8488", "#8a4a40"])
            p.add(v, np.stack([c, c + 1, c + 10, c + 9], 1), _PAPER, True, tint=_dye(tone), soot=np.clip(0.2 + 0.5 * _wild(q * 4 + f, 1.0, 2, 9), 0, 0.7))
            for z in np.linspace(-0.36, 0.36, 9) if w > 0.12 else ():
                l = luck.uniform(0.25, 0.42)
                p.add([(-l * w, z * w * 1.35 - 0.0016, 0.0185), (l * w, z * w * 1.35 - 0.0016, 0.0185), (l * w, z * w * 1.35 + 0.0016, 0.0185), (-l * w, z * w * 1.35 + 0.0016, 0.0185)], [[0, 1, 2, 3]], _PAPER, tint=_dye("#2b2927", 0.3))
        elif k == "c":  # a can somebody stepped on
            flat, tone = luck.uniform(0.25, 0.8), luck.choice(["#8f2a2c", "#2b4f7d", "#a9acb0", "#3b6b4a", "#a9802a"])
            t, s = np.meshgrid(np.arange(18) * math.tau / 18, np.linspace(0, 1, 9))
            t, s = t.ravel(), s.ravel()
            r = 0.032 * np.where((s < 0.06) | (s > 0.94), 0.84, 1.0) * (1 - 0.16 * np.clip(_wild(np.stack([np.cos(t), np.sin(t), s * 3], 1), 1.6, 2, i), 0, 1))
            v = np.stack([r * np.cos(t), (s - 0.5) * 0.115, 0.032 * flat + r * np.sin(t) * flat], 1)
            c, d = np.meshgrid(np.arange(8), np.arange(18), indexing="ij")
            c, d = c.ravel(), d.ravel()
            p.add(v, [*np.stack([c * 18 + d, c * 18 + (d + 1) % 18, (c + 1) * 18 + (d + 1) % 18, (c + 1) * 18 + d], 1).tolist(), list(range(18)), list(range(144, 162))], "paint " + tone, True)
        elif k == "u":  # a paper cup on its side, a bit crushed
            p.here((0, 0, 0.026), (90, 0, 0), 0.9).round([(0.026, 0), (0.027, 0.002), (0.037, 0.082), (0.040, 0.084), (0.040, 0.087), (0.036, 0.087), (0.025, 0.006), (0, 0.006)], (0, 0, 0), luck.choice(["paper #b5ad99", "paper #a89f8a", "paper #8a5a44"]), None, 18).back()
        elif k == "b":  # a thin bag
            f, w = luck.uniform(0, 9), luck.uniform(0.10, 0.17)
            p.sheet(lambda u, v: ((u - 0.5) * w * (1.3 - 0.4 * v), (v - 0.5) * w * 1.6, 0.003 + 0.045 * np.abs(np.sin(u * 7 + f) * np.sin(v * 5 + f * 2)) * np.sin(np.pi * u) ** 0.5 * np.sin(np.pi * v) ** 0.5), 16, 16, luck.choice(["plastic #b5b3aa", "plastic #1c1d20", "plastic #8a9da3"]))
        else:
            for j in range(luck.randint(1, 3)):
                t = luck.uniform(0, 3.1)
                p.rod((0.03 * j, 0, 0.004), (0.03 * j + 0.10 * math.cos(t), 0.10 * math.sin(t), 0.004), 0.0026, "wood #9a7a50", 5)
        p.back()


@_part("shipping container", "container", "cargo container")
def _container(p, color=None, long=6.0):
    a = "paint " + (color or p.chance.choice(["#8c3a28", "#2c5672", "#4e6a4a", "#a07a2c"]))
    w, h = 2.44, 2.6
    n = int(long / 0.28)
    wave = lambda t: 0.018 * np.clip(np.sin(t * 2 * np.pi) * 2.2, -1, 1)
    for s in (-1, 1):
        p.sheet(lambda u, v: ((u - 0.5) * long * (-s), s * (w / 2 - 0.03) + wave(u * n), 0.16 + v * (h - 0.3)), n * 8, 1, a, False)
    p.sheet(lambda u, v: ((u - 0.5) * long, (v - 0.5) * w, h - 0.03 + wave(u * n)), n * 8, 1, a, False).box((0, 0, 0.12), (long, w, 0.10), a)
    for x in (-1, 1):
        for y in (-1, 1):
            p.box((x * (long / 2 - 0.05), y * (w / 2 - 0.05), h / 2), (0.12, 0.12, h), a)
            for z in (0.06, h - 0.06):
                p.box((x * (long / 2 - 0.08), y * (w / 2 - 0.08), z), (0.19, 0.18, 0.13), "dark")
        for z in (0.08, h - 0.06):
            p.box((x * (long / 2 - 0.05), 0, z), (0.12, w - 0.2, 0.13), a)
    for y in (-1, 1):
        for z in (0.08, h - 0.05):
            p.box((0, y * (w / 2 - 0.04), z), (long - 0.2, 0.08, 0.12), a)
    x = long / 2 - 0.03
    for s in (-1, 1):
        p.box((x, s * 0.57, h / 2), (0.05, 1.10, h - 0.26), a, edge=0.01)
        for y in (0.28, 0.86):
            p.rod((x + 0.05, s * y, 0.12), (x + 0.05, s * y, h - 0.1), 0.017, "zinc", 10).box((x + 0.06, s * y, 1.05), (0.05, 0.06, 0.12), "zinc").box((x + 0.07, s * (y + 0.12), 1.05), (0.02, 0.28, 0.035), "zinc")
            for z in (0.3, 0.8, 1.7, 2.3):
                p.box((x + 0.05, s * y, z), (0.05, 0.08, 0.05), "zinc")
    p.text(p.chance.choice(["KMKU 771204", "NOVA LINE", "夜汐海運"]), (long * 0.18, -w / 2 - 0.004, h * 0.72), 0.26, "paint #d8d4c6", 0.002, wide=long * 0.5)


@_part("drone", "quadcopter")
def _drone(p, color=None, power=10):
    a = "paint " + (color or "#2a2e33")
    p.box((0, 0, 0), (0.30, 0.42, 0.11), a, edge=0.03).box((0, -0.06, 0.06), (0.20, 0.24, 0.04), "plastic #15171a", edge=0.012).round([(0.05, 0), (0.05, 0.04), (0.035, 0.05), (0, 0.045)], (0, -0.21, -0.02), "mirror #1a1e28", _F, 20)
    for sx in (-1, 1):
        for sy in (-1, 1):
            q = (sx * 0.42, sy * 0.40, 0.05)
            p.bent([(sx * 0.12, sy * 0.14, 0.0), q], 0.020, a, 8).round([(0.045, -0.05), (0.05, -0.04), (0.05, 0.03), (0.02, 0.05), (0, 0.05)], q, "dark", None, 16).hoop(q, 0.25, 0.012, a, "z", 32)
            for k in range(3):
                p.here((q[0], q[1], q[2] + 0.04), (0, 0, k * 120 + sx * 20)).plate([(0.02, -0.012), (0.22, -0.02), (0.235, 0.0), (0.02, 0.014)], (0, 0, 0), 0.003, "plastic #101214", (80, 0, 0)).back()
            p.round([(0.012, 0), (0.012, 0.01), (0, 0.012)], (q[0], q[1] - 0.05, q[2] - 0.03), "glow %s 30" % ("#ff2418" if sx < 0 else "#2affa0"), _F, 8)
    p.box((0, -0.215, 0.03), (0.20, 0.01, 0.014), "glow #bfe9ff 14").lamp((0, -0.4, -0.1), power, "#bfe9ff", 0.1)


# People and vehicles --------------------------------------------------------------------------------------------------------
def _loft(p, rings, look, n=36, folds=None, at=(0, 0, 0)):
    """A soft body through rings: (height, half width, half depth, to the side, to the front). folds: how deep its creases are."""
    r = np.array([(*q, 0, 0)[:5] for q in rings], float)
    t = (r[:, 0] - r[0, 0]) / (r[-1, 0] - r[0, 0])
    a, b = p.chance.uniform(0, 6), p.chance.uniform(0, 6)

    def body(u, v):
        w = u * 2 * np.pi
        z, x, y, dx, dy = (np.interp(v, t, r[:, k]) for k in range(5))
        s = 1.0 if folds is None else 1 + np.interp(v, t, folds) * (np.sin(w * 6 + a + v * 4) * 0.55 + np.sin(w * 11 + b - v * 7) * 0.30 + np.sin(v * 38 + w * 3 + a) * 0.35)
        c, d = np.cos(w), np.sin(w)
        return at[0] + dx + x * s * np.sign(c) * np.abs(c) ** 0.86, at[1] + dy + y * s * np.sign(d) * np.abs(d) ** 0.86, at[2] + z
    return p.sheet(body, n, max(24, len(rings) * 6), look)


@_part("person", "people", "pedestrian", "man", "woman", "figure", "passer-by")
def _person(p, color=None, umbrella=None, light=None, stand=False):
    """Someone in a long coat, a rain jacket or a hood, walking towards -y."""
    luck, dress = p.chance, p.chance.randrange(3)
    coat = "cloth " + (color or luck.choice(["#17191e", "#23272e", "#3a3026", "#4a1d20", "#1d2c38", "#6a6250", "#2e3a33"]))
    trousers, skin = "cloth " + luck.choice(["#121418", "#1c222c", "#2a2723"]), "plastic " + luck.choice(["#b57f62", "#8a5a41", "#c99a7c", "#5e3b2b"])
    glow, step = light or luck.choice(_NEON), 0.0 if stand else 0.20
    for s in (-1, 1):  # legs in mid step
        foot = (s * 0.095, -s * step, 0.07 + (0.05 if s < 0 and step else 0))
        knee = (s * 0.10, -s * step * 0.45 - 0.035, 0.49)
        p.tube([(s * 0.09, 0.0, 0.92), (s * 0.097, -0.012 - s * step * 0.2, 0.70), knee, (s * 0.097, -s * step * 0.8, 0.28), foot], [0.092, 0.080, 0.062, 0.058, 0.052], trousers, 16)
        p.box((foot[0], foot[1] - 0.045, foot[2] - 0.022), (0.092, 0.27, 0.085), "rubber", (12 if s < 0 and step else 0, 0, 0), 0.030).box((foot[0], foot[1] - 0.045, foot[2] - 0.062), (0.098, 0.28, 0.022), "plastic #d8d8d2" if dress else "rubber", (12 if s < 0 and step else 0, 0, 0), 0.008)
    low = [0.42, 0.86, 0.80][dress]
    rings = {0: [(0.42, 0.235, 0.20), (0.60, 0.222, 0.180), (0.85, 0.200, 0.152), (1.02, 0.182, 0.132), (1.20, 0.205, 0.140), (1.36, 0.222, 0.132), (1.445, 0.190, 0.105), (1.50, 0.085, 0.080), (1.54, 0.075, 0.075)],
             1: [(0.80, 0.180, 0.140), (0.84, 0.205, 0.158), (1.00, 0.212, 0.160), (1.20, 0.225, 0.165), (1.36, 0.232, 0.150), (1.45, 0.190, 0.112), (1.50, 0.095, 0.090), (1.56, 0.088, 0.088)],
             2: [(0.78, 0.200, 0.158), (0.95, 0.205, 0.158), (1.18, 0.220, 0.160), (1.36, 0.226, 0.145), (1.45, 0.180, 0.112), (1.50, 0.10, 0.10)]}[dress]
    _loft(p, rings, coat, 44, [0.10 if q[0] < 0.7 else 0.055 if q[0] < 1.4 else 0.02 for q in rings])
    if dress == 1:  # a puffed jacket: seams all around
        for z in (0.93, 1.05, 1.17, 1.29):
            p.tube(np.stack([0.224 * np.cos(np.linspace(0, 6.2, 40)), 0.166 * np.sin(np.linspace(0, 6.2, 40)), np.full(40, z)], 1), 0.006, "cloth #0d0e11", 5, True)
    hand = {}
    holds = umbrella if umbrella is not None else luck.random() < 0.55
    for s in (-1, 1):
        if holds and s == 1:
            line = [(0.150, 0, 1.405), (0.205, 0, 1.375), (0.250, 0.005, 1.24), (0.255, -0.05, 1.08), (0.215, -0.17, 1.12), (0.165, -0.235, 1.19)]
        else:
            swing = s * step * 0.9
            line = [(s * 0.150, 0, 1.405), (s * 0.205, 0, 1.375), (s * 0.262, swing * 0.22, 1.22), (s * 0.272, swing * 0.6, 1.05), (s * 0.262, swing - 0.05, 0.90), (s * 0.25, swing * 1.2 - 0.08, 0.80)]
        p.tube(line, [0.052, 0.070, 0.066, 0.057, 0.050, 0.044], coat, 14)
        a, b = np.array(line[-2]), np.array(line[-1])
        way = (b - a) / np.linalg.norm(b - a)
        hand[s] = b + way * 0.05
        p.tube([b, b + way * 0.03, b + way * 0.075, b + way * 0.115], [0.030, 0.040, 0.038, 0.018], skin, 10)
    p.tube([(0, 0.0, 1.49), (0, -0.012, 1.60)], 0.052, skin, 14)
    p.here((0, -0.022, 1.668), (6, 0, luck.uniform(-14, 14)), 1.08)
    p.round([(0.0, -0.125), (0.040, -0.118), (0.064, -0.085), (0.078, -0.03), (0.083, 0.03), (0.074, 0.085), (0.045, 0.118), (0, 0.128)], (0, 0, 0), skin, None, 24).tube([(0, -0.075, 0.02), (0, -0.102, -0.022), (0, -0.082, -0.032)], [0.010, 0.014, 0.010], skin, 8)
    for s in (-1, 1):
        p.round([(0.006, -0.02), (0.020, 0), (0.016, 0.028), (0, 0.032)], (s * 0.082, 0.008, -0.01), skin, None, 8)
    hair, f = "cloth " + luck.choice(["#0f0f12", "#2a1a12", "#5a2030", "#1d3440", "#8a8a86"]), luck.uniform(0, 6)
    if dress == 2:  # a hood
        p.sheet(lambda u, v: ((0.112 + 0.006 * np.sin(v * 20)) * np.sin(np.pi * (u - 0.5) * 1.5) * np.sin(np.pi * (0.10 + 0.76 * v)) ** 0.8, 0.03 + 0.128 * np.cos(np.pi * (u - 0.5) * 1.5) * np.sin(np.pi * (0.10 + 0.76 * v)) ** 0.8, 0.160 - 0.33 * v), 28, 14, coat)
    else:
        p.sheet(lambda u, v: (0.094 * np.cos(u * 2 * np.pi) * np.sin(np.pi * 0.62 * v + 0.01) * (1 + 0.05 * np.sin(u * 60 + f)), 0.012 + 0.102 * np.sin(u * 2 * np.pi) * np.sin(np.pi * 0.62 * v + 0.01) * (1 + 0.05 * np.sin(u * 47 + f)), 0.018 + 0.122 * np.cos(np.pi * 0.62 * v) - 0.10 * v * np.maximum(0, np.sin(u * 2 * np.pi)) ** 0.7 + 0.05 * v * np.maximum(0, -np.sin(u * 2 * np.pi))), 54, 14, hair)
        if luck.random() < 0.35:  # headphones
            p.tube([(0.098 * math.cos(q), 0.01, 0.01 + 0.135 * math.sin(q)) for q in np.linspace(0, math.pi, 14)], 0.008, "plastic #15171a", 8)
            for s in (-1, 1):
                p.round([(0.036, 0), (0.038, 0.02), (0.022, 0.03), (0, 0.03)], (s * 0.088, 0.01, 0.005), "plastic #15171a", (0, s * 90, 0), 16).hoop((s * 0.119, 0.01, 0.005), 0.026, 0.003, "glow %s 6" % glow, "x", 18)
    p.back()
    if luck.random() < 0.6:  # a bag on the back
        p.box((0, 0.225, 1.17), (0.30, 0.15, 0.42), "cloth " + luck.choice(["#1a1c20", "#4a3a22", "#2d3b30"]), edge=0.045).box((0, 0.305, 1.08), (0.23, 0.05, 0.18), "cloth #15171a", edge=0.02).box((0, 0.333, 1.10), (0.20, 0.004, 0.008), "steel", None, 0.001).box((0, 0.302, 1.31), (0.12, 0.006, 0.022), "glow %s 5" % glow)
        for s in (-1, 1):
            p.tube([(s * 0.09, 0.16, 1.37), (s * 0.10, 0.02, 1.455), (s * 0.11, -0.125, 1.36), (s * 0.115, -0.15, 1.18), (s * 0.135, 0.02, 1.0)], 0.017, "cloth #15171a", 8)
    if holds:
        at = hand[1]
        p.here((at[0] - 0.02, at[1] - 0.02, at[2] - 0.17), (4, -9, luck.uniform(0, 40)), 1.12)
        _KIT["umbrella"](p, None, light)
        p.back()
    elif luck.random() < 0.5:
        at = hand[-1]
        p.box((at[0], at[1], at[2] - 0.24), (0.30, 0.12, 0.32), "plastic " + luck.choice(["#d9d6cb", "#23262b", "#b3392c"]), edge=0.02).tube(_hang((at[0] - 0.08, at[1], at[2] - 0.09), (at[0] + 0.08, at[1], at[2] - 0.09), -0.09), 0.006, "rubber", 6)


def _wheel(p, at, r, wide, side, rim="steel", spokes=5):
    """A wheel with tread, rim, spokes, brake disc and nuts. side: 1 or -1, where its outside is."""
    p.here(at, (0, side * 90, 0))
    w = wide / 2
    p.round([(r * 0.70, -w * 0.9), (r * 0.86, -w), (r * 0.965, -w * 0.86), (r, -w * 0.6), (r, w * 0.6), (r * 0.965, w * 0.86), (r * 0.86, w), (r * 0.72, w * 0.94), (r * 0.70, w * 0.80)], (0, 0, 0), "rubber", None, 56)
    for i in range(28):
        a = i * 2 * math.pi / 28
        p.box((r * math.cos(a), r * math.sin(a), 0), (0.008, 0.020, wide * 0.72), "rubber", (14 * (-1) ** i, 0, math.degrees(a)), 0.002)
    p.round([(r * 0.70, w * 0.80), (r * 0.72, w * 0.92), (r * 0.69, w * 0.96), (r * 0.66, w * 0.86), (r * 0.63, w * 0.2), (r * 0.63, -w * 0.8)], (0, 0, 0), rim, None, 48).round([(r * 0.46, w * 0.05), (r * 0.46, w * 0.12), (r * 0.10, w * 0.12)], (0, 0, 0), "steel", None, 40)
    for i in range(spokes):
        p.here((0, 0, 0), (0, 0, i * 360 / spokes))
        for s in (-1, 1):
            p.add([(r * 0.14, s * 0.012, w * 0.86), (r * 0.14, s * 0.050, w * 0.80), (r * 0.67, s * 0.075, w * 0.80), (r * 0.67, s * 0.030, w * 0.88), (r * 0.14, s * 0.012, w * 0.45), (r * 0.14, s * 0.050, w * 0.45), (r * 0.67, s * 0.075, w * 0.40), (r * 0.67, s * 0.030, w * 0.40)], np.array([[0, 1, 2, 3], [4, 7, 6, 5], [0, 4, 5, 1], [2, 6, 7, 3], [1, 5, 6, 2], [0, 3, 7, 4]])[:, :: s], rim)
        p.back()
    p.round([(r * 0.18, w * 0.6), (r * 0.18, w * 0.88), (r * 0.10, w * 0.97), (0, w * 0.98)], (0, 0, 0), rim, None, 20).bolts([(r * 0.135 * math.cos(a), r * 0.135 * math.sin(a), w * 0.88) for a in np.arange(5) * 1.2566], 0.010, "dark", (0, 0, 0))
    p.back()


@_part("car", "sports car", "hover car", "cyber car", "taxi", "sedan")
def _car(p, color=None, lights=True, power=70, glow="#ff1c2a"):
    """A low, wedge-shaped car with a strip of light across its back. It looks towards -y."""
    a = "gloss " + (color or p.chance.choice(["#8c9298", "#7a1220", "#1b2430", "#c7a23a"]))
    # rings along the car: y, half width at the sill, at the shoulder and at the roof, and the heights of these three and of the middle
    keys = np.array([  # y, sill x, shoulder x, roof x, sill z, shoulder z, roof z
        (-2.28, 0.62, 0.70, 0.55, 0.30, 0.47, 0.52), (-2.16, 0.84, 0.88, 0.62, 0.20, 0.52, 0.60), (-1.60, 0.92, 0.95, 0.66, 0.17, 0.62, 0.72), (-0.95, 0.91, 0.94, 0.66, 0.17, 0.72, 0.82),
        (-0.60, 0.90, 0.93, 0.62, 0.17, 0.75, 0.93), (0.05, 0.89, 0.92, 0.54, 0.17, 0.78, 1.18), (0.45, 0.89, 0.92, 0.52, 0.17, 0.80, 1.20), (1.10, 0.91, 0.96, 0.54, 0.17, 0.86, 1.10), (1.62, 0.93, 0.98, 0.62, 0.18, 0.90, 0.99), (2.08, 0.90, 0.95, 0.66, 0.26, 0.90, 0.95), (2.22, 0.82, 0.88, 0.64, 0.36, 0.82, 0.88)])
    m = 60
    ys = np.linspace(-2.28, 2.22, m)
    k = np.stack([np.interp(ys, keys[:, 0], keys[:, c]) for c in range(1, 7)], 1)
    soft = lambda q: np.convolve(np.pad(q, 2, "edge"), [0.1, 0.24, 0.32, 0.24, 0.1], "valid")
    k = np.stack([soft(k[:, c]) for c in range(6)], 1)
    wheel_at, wr = (-1.40, 1.42), 0.345
    lift = np.zeros(m)
    for c in wheel_at:
        lift = np.maximum(lift, np.sqrt(np.maximum(0, (wr + 0.055) ** 2 - (ys - c) ** 2)))
    ring = []
    for i in range(m):
        sx, hx, rx, sz, hz, rz = k[i]
        low = max(sz, 0.335 + lift[i]) if lift[i] > 0 else sz
        half = [(sx - 0.05, low), (sx, low + 0.012), (sx + 0.012, low + (hz - low) * 0.45), (hx, hz - 0.055), (hx - 0.012, hz - 0.012), (hx - 0.06, hz + 0.012), (rx + 0.05, hz + (rz - hz) * 0.86), (rx - 0.05, rz - 0.004), (rx * 0.5, rz + 0.018), (0.0, rz + 0.026)]
        ring.append([(x, ys[i], z) for x, z in half] + [(-x, ys[i], z) for x, z in half[-2::-1]])
    ring = np.array(ring)
    n = ring.shape[1]
    j = np.arange(n - 1)
    faces, glass = [], []
    for i in range(m - 1):
        quad = np.stack([j + i * n, j + (i + 1) * n, j + (i + 1) * n + 1, j + i * n + 1], 1)
        y = (ys[i] + ys[i + 1]) / 2
        win = np.isin(j, (5, 6, 11, 12)) if -0.52 < y < 1.18 and abs(y - 0.52) > 0.045 else np.zeros(n - 1, bool)
        if -0.86 < y < -0.02 or 0.72 < y < 1.36:
            win = win | np.isin(j, (7, 8, 9, 10))
        faces.append(quad[~win])
        glass.append(quad[win])
    p.add(ring.reshape(-1, 3), np.concatenate(faces), a, True).add(ring.reshape(-1, 3) + np.array([0, 0, -0.001]), np.concatenate(glass), "mirror #10141a", True)
    p.add(ring[0], [list(range(n))], "dark").add(ring[-1], [list(range(n))[::-1]], "dark")
    p.box((0, 0, 0.21), (1.62, 3.9, 0.10), "black", None, 0.01)
    at = lambda y, c: ring[int(np.argmin(np.abs(ys - y)))][c]
    for s in (0, 1):
        side = lambda y, c: at(y, c if s == 0 else n - 1 - c) * np.array([1.002, 1, 1])
        for y0, y1 in ((-0.62, 0.55), (0.55, 1.05)):  # gaps around the doors
            p.tube([side(y0, c) for c in range(1, 6)] + [side(y0 + (y1 - y0) * t, 5) for t in (0.25, 0.5, 0.75)] + [side(y1, c) for c in range(5, 0, -1)], 0.005, "black", 5)
        p.tube([side(y, 3) + np.array([0, 0, 0.0]) for y in np.linspace(-0.55, 1.0, 8)], 0.007, "dark", 5)
        q = 1 if s == 0 else -1
        p.box(tuple(side(0.36, 3) + np.array([q * 0.006, 0, -0.03])), (0.02, 0.20, 0.03), "dark").bent([tuple(side(-0.42, 5)), tuple(side(-0.45, 5) + np.array([q * 0.10, 0, 0.05]))], 0.013, "dark", 8).box(tuple(side(-0.45, 5) + np.array([q * 0.15, 0, 0.09])), (0.16, 0.09, 0.09), "dark", edge=0.022)
        p.box(tuple(side(0.0, 1) + np.array([q * 0.015, 0, -0.02])), (0.05, 1.9, 0.07), "dark", edge=0.012).box(tuple(side(0.0, 1) + np.array([q * -0.02, 0, -0.065])), (0.012, 1.8, 0.012), "glow %s 5" % glow)
        for i in range(4):  # slits behind the door
            p.box(tuple(side(1.0 + i * 0.05, 3) + np.array([q * 0.002, 0, -0.10])), (0.012, 0.018, 0.13), "black")
        for c in wheel_at:
            _wheel(p, (q * 0.83, c, wr), wr, 0.25, q, "dark" if p.chance.random() < 0.5 else "steel", 5)
            p.tube([(q * (k[int(np.argmin(np.abs(ys - c)))][0] + 0.004), c + (wr + 0.055) * math.cos(t), 0.335 + (wr + 0.055) * math.sin(t)) for t in np.linspace(0.12, math.pi - 0.12, 14)], 0.013, "dark", 6)
    f, b = -2.24, 2.20
    p.box((0, f + 0.02, 0.25), (1.62, 0.22, 0.05), "dark", edge=0.012).box((0, f - 0.02, 0.36), (0.92, 0.08, 0.13), "black")
    for i in range(5):
        p.box((0, f - 0.055, 0.31 + i * 0.026), (0.90, 0.01, 0.008), "dark")
    for s in (-1, 1):
        p.box((s * 0.56, f + 0.045, 0.505), (0.46, 0.10, 0.030), "glow #e8f2ff %d" % (26 if lights else 1), (0, s * 5, s * 14), 0.004).box((s * 0.66, f + 0.055, 0.435), (0.24, 0.12, 0.026), "glow #e8f2ff %d" % (8 if lights else 1), (0, s * 5, s * 16), 0.004)
        p.round([(0.045, 0), (0.05, 0.05), (0.042, 0.05), (0.038, 0.005), (0, 0.005)], (s * 0.40, b + 0.02, 0.36), "steel", (-90, 0, 0), 20).box((s * 0.18, b + 0.02, 0.30), (0.02, 0.16, 0.12), "dark").box((s * 0.45, b + 0.02, 0.30), (0.02, 0.16, 0.12), "dark")
        if lights:
            p.lamp((s * 0.62, f - 0.08, 0.48), power, "#dcebff", 0.4, 0.05, (s * 0.5, f - 6, 0.0))
    p.box((0, b + 0.012, 0.74), (1.60, 0.04, 0.10), "black", edge=0.01).box((0, b + 0.034, 0.755), (1.54, 0.012, 0.022), "glow %s %d" % (glow, 16 if lights else 1)).box((0, b + 0.034, 0.715), (1.10, 0.012, 0.010), "glow %s %d" % (glow, 9 if lights else 1))
    p.box((0, b - 0.02, 0.34), (1.50, 0.12, 0.16), "dark", edge=0.02).box((0, b + 0.03, 0.55), (0.40, 0.012, 0.12), "paper #d8d4c4").text("KM 30-41", (0, b + 0.038, 0.55), 0.06, "black", 0.001, turn=(0, 0, 180))
    for s in (-1, 1):  # the wing
        p.box((s * 0.55, b - 0.20, 1.00), (0.03, 0.16, 0.16), "dark", (14, 0, 0), 0.006)
    p.box((0, b - 0.16, 1.085), (1.70, 0.24, 0.028), a, (8, 0, 0), 0.010)
    if lights:
        p.lamp((0, b + 0.12, 0.74), power * 0.5, glow, 1.5, 0.08, (0, b + 4, 0.2)).lamp((0, 0, 0.12), power * 0.25, glow, 1.4, 3.4, (0, 0, -1))
    p.rod((0.3, 1.3, 1.05), (0.31, 1.45, 1.22), 0.004, "dark", 5)


# On roofs -------------------------------------------------------------------------------------------------------------------
@_part("water tank", "roof tank", "water tower")
def _tank(p, wide=1.7, high=1.9):
    r = wide / 2
    for a in range(6):
        q = a * math.pi / 3
        p.rod((r * 0.8 * math.cos(q), r * 0.8 * math.sin(q), 0), (r * 0.8 * math.cos(q), r * 0.8 * math.sin(q), 0.9), 0.04, "zinc").rod((r * 0.8 * math.cos(q), r * 0.8 * math.sin(q), 0.1), (r * 0.8 * math.cos(q + 1.047), r * 0.8 * math.sin(q + 1.047), 0.85), 0.015, "zinc", 6)
    line = [(r * 0.96, 0.9), (r, 0.93)]
    for i in range(1, 6):
        z = 0.93 + high * i / 6
        line += [(r, z - 0.05), (r * 1.025, z - 0.025), (r * 1.025, z + 0.025), (r, z + 0.05)]
    p.round([*line, (r, 0.93 + high), (r * 1.03, 0.95 + high), (r * 0.6, 1.10 + high), (0.22, 1.16 + high), (0.22, 1.24 + high), (0, 1.25 + high)], (0, 0, 0), "zinc", None, 36)
    for s in (-0.18, 0.18):
        p.rod((s, -r - 0.08, 0.2), (s, -r - 0.08, 1.1 + high), 0.014, "zinc")
    for i in range(int((high + 0.8) / 0.3)):
        p.rod((-0.18, -r - 0.08, 0.35 + i * 0.3), (0.18, -r - 0.08, 0.35 + i * 0.3), 0.010, "zinc", 6)
    p.bent([(r * 0.5, 0, 0.9), (r * 0.5, 0, 0.4), (r * 1.3, 0, 0.4), (r * 1.3, 0, 0)], 0.045, "zinc", 10)


@_part("roof unit", "rooftop unit", "chiller", "cooling unit", "hvac")
def _roofunit(p, wide=2.4, high=1.5, color="#a9aca6"):
    c, d = "paint " + color, 1.3
    p.box((0, 0, high / 2 + 0.16), (wide, d, high), c, edge=0.014)
    for x in (-0.42, 0.42):
        p.box((x * wide, 0, 0.08), (0.12, d + 0.2, 0.16), "dark")
    for i in range(4):
        x = -wide / 2 + wide * (i + 0.5) / 4
        p.box((x, -d / 2 - 0.004, high * 0.52 + 0.16), (wide / 4 - 0.05, 0.012, high * 0.86), c, edge=0.005)
        if i % 2 == 0:
            for k in range(int(high * 0.7 / 0.05)):
                p.box((x, -d / 2 - 0.014, 0.16 + high * 0.18 + k * 0.05), (wide / 4 - 0.12, 0.004, 0.045), c, (35, 0, 0), 0.001)
        else:
            p.box((x + 0.18, -d / 2 - 0.02, high * 0.55 + 0.16), (0.03, 0.02, 0.14), "dark").box((x, -d / 2 - 0.012, high * 0.8 + 0.16), (0.14, 0.003, 0.09), "paper #d9b93a")
    n = 2 if wide > 1.6 else 1
    for i in range(n):
        q = (-wide / 2 + wide * (i + 0.5) / n, 0, high + 0.16)
        p.round([(0.50, 0), (0.50, 0.20), (0.47, 0.20), (0.46, 0.02), (0, 0.02)], q, c, None, 40)
        for k in range(5):
            p.here((q[0], q[1], q[2] + 0.08), (0, 0, k * 72 + i * 20)).plate([(0.05, -0.05), (0.42, -0.13), (0.45, 0.06), (0.06, 0.06)], (0, 0, 0), 0.006, "dark", (74, 0, 0)).back()
        for r in (0.1, 0.18, 0.26, 0.34, 0.42):
            p.hoop((q[0], q[1], q[2] + 0.20), r, 0.004, "zinc", "z", 32, 4)
        for k in range(8):
            a = k * math.pi / 4
            p.rod((q[0], q[1], q[2] + 0.21), (q[0] + 0.48 * math.cos(a), q[1] + 0.48 * math.sin(a), q[2] + 0.20), 0.005, "zinc", 4)
    p.bent([(wide / 2, 0.2, 0.5), (wide / 2 + 0.35, 0.2, 0.5), (wide / 2 + 0.35, 0.2, 0.1), (wide / 2 + 0.35, 1.4, 0.1)], 0.05, "zinc", 10).bent([(wide / 2, -0.1, 0.7), (wide / 2 + 0.5, -0.1, 0.7), (wide / 2 + 0.5, -0.1, 0.08), (wide / 2 + 0.5, 1.4, 0.08)], 0.03, "copper", 8)


@_part("antenna", "aerial", "radio mast", "tv antenna", "mast")
def _antenna(p, high=4.0, light=True):
    p.rod((0, 0, 0), (0, 0, high), 0.022, "zinc", 10).box((0, 0, 0.02), (0.24, 0.24, 0.04), "zinc")
    for a in (0.5, 2.6, 4.7):
        p.rod((0, 0, high * 0.7), (high * 0.3 * math.cos(a), high * 0.3 * math.sin(a), 0), 0.004, "steel", 5)
    for z, n, w, t in ((high * 0.92, 9, 0.62, 10), (high * 0.72, 7, 0.9, 70), (high * 0.55, 5, 0.5, 130)):
        p.here((0, 0, z), (0, 0, t)).rod((-0.15, 0, 0), (n * 0.12, 0, 0), 0.010, "zinc", 6)
        for i in range(n):
            q = w * (1 - i * 0.06)
            p.rod((i * 0.12, -q / 2, 0), (i * 0.12, q / 2, 0), 0.005, "zinc", 5)
        p.back()
    p.round([(0.06, 0), (0.075, 0.02), (0.075, 0.7), (0.05, 0.74), (0, 0.75)], (0.12, 0, high * 0.35), "plastic #c4c4bd", None, 16).tube([(0.03, 0, 0.05), (0.035, 0.01, high * 0.4), (0.03, 0, high * 0.9)], 0.008, "rubber", 6)
    if light:
        p.round([(0.03, 0), (0.035, 0.03), (0.025, 0.07), (0, 0.08)], (0, 0, high), "glow #ff1a10 40", None, 12).lamp((0, 0, high + 0.2), 20, "#ff1a10", 0.05)


@_part("roof vent", "chimney pipe", "exhaust pipe", "turbine vent")
def _roofvent(p, high=0.9):
    p.round([(0.2, 0), (0.2, 0.03), (0.13, 0.05), (0.13, high * 0.6)], (0, 0, 0), "zinc", None, 24)
    for i in range(18):
        a = i * math.pi / 9
        p.tube([(r * math.cos(a + t), r * math.sin(a + t), high * 0.6 + z) for r, z, t in ((0.13, 0.0, 0), (0.20, 0.08, 0.12), (0.215, 0.16, 0.24), (0.18, 0.25, 0.36), (0.06, 0.30, 0.48))], 0.009, "zinc", 4)
    p.round([(0.10, high * 0.6), (0.14, high * 0.6 + 0.1), (0.12, high * 0.6 + 0.22), (0, high * 0.6 + 0.24)], (0, 0, 0), "black", None, 18).round([(0.07, high * 0.6 + 0.29), (0.04, high * 0.6 + 0.32), (0, high * 0.6 + 0.33)], (0, 0, 0), "zinc", None, 18)


@_part("fire escape", "outside stairs", "metal stairs")
def _escape(p, floors=3, wide=2.6, storey=3.1):
    for f in range(floors):
        z = f * storey
        p.box((0, -0.55, z), (wide, 1.0, 0.05), "dark")
        for i in range(int(wide / 0.09)):
            p.box((-wide / 2 + 0.05 + i * 0.09, -0.55, z + 0.03), (0.018, 0.98, 0.02), "dark", None, 0.001)
        for h in (0.55, 1.05):
            p.rod((-wide / 2, -1.03, z + h), (wide / 2, -1.03, z + h), 0.016, "dark").rod((-wide / 2, -1.03, z + h), (-wide / 2, 0, z + h), 0.016, "dark").rod((wide / 2, -1.03, z + h), (wide / 2, 0, z + h), 0.016, "dark")
        for i in range(int(wide / 0.14)):
            p.rod((-wide / 2 + 0.05 + i * 0.14, -1.03, z), (-wide / 2 + 0.05 + i * 0.14, -1.03, z + 1.05), 0.006, "dark", 5)
        for s in (-1, 1):
            p.rod((s * (wide / 2 - 0.1), -0.98, z), (s * (wide / 2 - 0.1), -0.02, z - 0.7), 0.018, "dark").box((s * (wide / 2 - 0.1), -0.015, z - 0.35), (0.10, 0.03, 0.8), "dark")
        if f < floors - 1:
            way, n = (1 if f % 2 else -1), 13
            for i in range(n):
                t = (i + 0.5) / n
                p.box((way * (wide / 2 - 0.5 - t * (wide - 1.0)), -0.72, z + storey * t), (0.24, 0.52, 0.03), "dark")
            for y in (-0.99, -0.45):
                p.rod((way * (wide / 2 - 0.4), y, z), (-way * (wide / 2 - 0.45), y, z + storey), 0.026, "dark").rod((way * (wide / 2 - 0.4), y, z + 0.9), (-way * (wide / 2 - 0.45), y, z + storey + 0.9), 0.014, "dark")


def _lit_room(p, wide, high, front, look, luck, deep=1.7, near=0.0):
    """A furnished room behind a window, as one sees it from the street: walls, a ceiling lamp, and what stands there. Its light
    is worked out here for every point, so it costs no lamp. The look makes some rooms dark. front: where it begins; near: how
    far curtains hang behind that."""
    w, top = wide * 0.5 + luck.uniform(0.25, 0.7), high + luck.uniform(0.04, 0.22)
    lamp = np.array([luck.uniform(-0.45, 0.45) * wide, front + deep * luck.uniform(0.35, 0.7), top - luck.uniform(0.22, 0.45)])
    shade = lambda tone, k=1.0: np.array(rgb(tone)[:3]) * k

    def lit(q, n, tone):
        to = lamp - q
        far = np.linalg.norm(to, axis=1)
        e = 0.13 + 0.62 * np.clip((to @ np.asarray(n, float)) / far, 0, 1) / (far ** 2 + 0.22) ** 0.8
        return np.minimum(e, 1.6)[:, None] * np.asarray(tone) - 1

    def face(o, a, b, tone, nu=1, nv=1, dirt=0.0):
        o, a, b = (np.asarray(k, float) for k in (o, a, b))
        n = np.cross(a, b)
        u, v = np.meshgrid(np.linspace(0, 1, nu + 1), np.linspace(0, 1, nv + 1))
        q = o + a * u.reshape(-1, 1) + b * v.reshape(-1, 1)
        i = (np.arange(nv)[:, None] * (nu + 1) + np.arange(nu)).ravel()
        t = np.asarray(tone) * (1 + dirt * _wild(q, 2.2, 3, 5)[:, None]) if dirt else tone
        p.add(q, np.stack([i, i + 1, i + nu + 2, i + nu + 1], 1), look, True, tint=lit(q, n / np.linalg.norm(n), t))

    def block(x0, x1, y0, y1, z0, z1, tone):
        face((x0, y0, z0), (x1 - x0, 0, 0), (0, 0, z1 - z0), tone)
        face((x0, y1, z0), (0, y0 - y1, 0), (0, 0, z1 - z0), tone)
        face((x1, y0, z0), (0, y1 - y0, 0), (0, 0, z1 - z0), tone)
        face((x0, y0, z1), (x1 - x0, 0, 0), (0, y1 - y0, 0), tone)
        face((x0, y1, z0), (x1 - x0, 0, 0), (0, y0 - y1, 0), tone)
    back, wall = front + deep, shade(luck.choice(["#d8c39c", "#c9cfc4", "#cfae96", "#b9c4cc", "#d9d0ba", "#a9b59a"]))
    face((-w, back, -0.4), (2 * w, 0, 0), (0, 0, top + 0.4), wall, 10, 8, 0.16)
    face((-w, front, -0.4), (0, deep, 0), (0, 0, top + 0.4), wall * 0.94, 7, 8, 0.16)
    face((w, back, -0.4), (0, -deep, 0), (0, 0, top + 0.4), wall * 0.94, 7, 8, 0.16)
    face((-w, back, top), (2 * w, 0, 0), (0, -deep, 0), shade("#ddd6c6"), 10, 7, 0.12)
    face((-w, front, -0.4), (2 * w, 0, 0), (0, deep, 0), shade("#6b523c"), 6, 5)
    face((-w, back - 0.02, top - 0.07), (2 * w, 0, 0), (0, 0, 0.07), shade("#e4dccb"), 8, 1)
    kind, y = luck.choice(["bulb", "bowl", "tube", "paper"]), lamp[1]
    if kind == "tube":
        p.box((lamp[0], y, top - 0.05), (min(1.1, wide * 0.7), 0.13, 0.05), "plastic #c9c6bb", edge=0.01)
        for s in (-0.035, 0.035):
            p.rod((lamp[0] - min(0.5, wide * 0.32), y + s, top - 0.09), (lamp[0] + min(0.5, wide * 0.32), y + s, top - 0.09), 0.013, look, 8)
        lamp[2] = top - 0.16
    else:
        p.rod((lamp[0], y, top), (lamp[0], y, lamp[2] + 0.06), 0.005, "rubber", 5)
        line = {"bulb": [(0, 0.05), (0.016, 0.045), (0.036, 0.0), (0.024, -0.026), (0, -0.034)], "bowl": [(0.03, 0.09), (0.10, 0.06), (0.17, -0.02), (0.165, -0.022), (0, -0.01)], "paper": [(0.03, 0.17), (0.11, 0.13), (0.17, 0.02), (0.13, -0.10), (0.05, -0.14)]}[kind]
        q, f = [], []
        for i, (r, z) in enumerate(line):
            for k in range(14):
                q.append((lamp[0] + r * math.cos(k * math.tau / 14), y + r * math.sin(k * math.tau / 14), lamp[2] + z))
                if i:
                    n = (i - 1) * 14
                    f.append((n + k, n + (k + 1) % 14, n + 14 + (k + 1) % 14, n + 14 + k))
        p.add(np.array(q), f, look, True, tint={"bulb": 3.0, "bowl": 0.5, "paper": 0.9}[kind] * np.ones(len(q)))
    # against the back wall: a door, shelves with books and jars, a wardrobe with boxes on it, a kitchen; pictures between them
    x = -w + 0.08
    while x < w - 0.35:
        what, much = luck.choice(["shelf", "wardrobe", "door", "pictures", "pictures", "kitchen", "clothes"]), luck.uniform(0.5, 0.95)
        much = min(much, w - 0.05 - x)
        x1, m = x + much, x + much / 2
        if what == "shelf":
            for z in np.arange(0.25, top - 0.3, 0.34):
                block(x, x1, back - 0.24, back - 0.01, z - 0.02, z, shade("#7a5a3c"))
                q = x + 0.02
                while q < x1 - 0.05:
                    d, h = luck.uniform(0.02, 0.06), luck.uniform(0.13, 0.27)
                    if luck.random() < 0.88:
                        block(q, q + d, back - 0.20, back - 0.04, z, z + h, shade(luck.choice(["#8f3a2c", "#2f4a5c", "#c9b98e", "#4a5a3a", "#d8d2c4", "#6b4a6a", "#a8762c"])))
                    q += d + 0.004
        elif what == "wardrobe":
            z = min(top - 0.25, luck.uniform(1.2, 1.7))
            block(x, x1, back - 0.5, back - 0.01, -0.4, z, shade("#6b4a30"))
            face((m - 0.004, back - 0.505, -0.3), (0.008, 0, 0), (0, 0, z + 0.25), shade("#1f160e"))
            for k in range(luck.randint(1, 3)):
                block(x + 0.05 + k * 0.24, x + 0.26 + k * 0.24, back - 0.42, back - 0.1, z, z + luck.uniform(0.12, 0.28), shade(luck.choice(["#a8865a", "#b9b2a2", "#5a6a72"])))
        elif what == "door":
            block(m - 0.42, m + 0.42, back - 0.05, back, -0.4, min(top - 0.12, 1.75), shade("#8c8474"))
            for z in (0.35, 1.05):
                face((m - 0.28, back - 0.055, z), (0.56, 0, 0), (0, 0, 0.5), shade("#79715f"))
        elif what == "kitchen":
            block(x, x1, back - 0.34, back - 0.01, top - 0.75, top - 0.12, shade("#c4beb0"))
            for q in np.arange(x + 0.4, x1, 0.4):
                face((q - 0.004, back - 0.345, top - 0.74), (0.008, 0, 0), (0, 0, 0.6), shade("#4a463e"))
            for k in range(5):
                block(x + 0.05 + k * 0.13, x + 0.12 + k * 0.13, back - 0.2, back - 0.1, 0.62, 0.62 + luck.uniform(0.10, 0.24), shade(luck.choice(["#a8432c", "#c9c2ae", "#3a5a5c", "#c79a3a"])))
        elif what == "clothes":
            for k in range(luck.randint(3, 6)):
                q, d = x + 0.06 + k * 0.13, luck.uniform(0.08, 0.12)
                block(q, q + d, back - 0.36, back - 0.14, top - 0.35 - luck.uniform(0.5, 0.9), top - 0.35, shade(luck.choice(["#3a4452", "#7a2f2c", "#b9ae96", "#46523c", "#1f2226"])))
            block(x, x1, back - 0.26, back - 0.24, top - 0.34, top - 0.32, shade("#9a9a94"))
        else:
            for k in range(luck.randint(1, 3)):
                a, h = luck.uniform(0.16, 0.34), luck.uniform(0.18, 0.42)
                q, z = luck.uniform(x, max(x, x1 - a)), luck.uniform(0.55, max(0.6, top - 0.6))
                block(q - 0.02, q + a + 0.02, back - 0.022, back, z - 0.02, z + h + 0.02, shade(luck.choice(["#2a221a", "#b08a4a", "#e0dccf"])))
                face((q, back - 0.024, z), (a, 0, 0), (0, 0, h), shade(luck.choice(["#5a7f8f", "#c9b07a", "#8f4a3a", "#6a7a4a", "#d0c8b4"])))
        x = x1 + luck.uniform(0.05, 0.25)
    if luck.random() < 0.45:  # a plant near the window
        q, z = np.array([luck.choice([-1, 1]) * wide * 0.3, front + 0.45]), luck.uniform(0.15, 0.4)
        block(q[0] - 0.08, q[0] + 0.08, q[1] - 0.08, q[1] + 0.08, -0.3, z, shade("#8f5a3c"))
        for k in range(22):
            t, r, h = luck.uniform(0, math.tau), luck.uniform(0.12, 0.34), luck.uniform(0.15, 0.62)
            tip = np.array([q[0] + r * math.cos(t), q[1] + r * math.sin(t), z + h])
            foot, wide_ = np.array([q[0], q[1], z]), np.array([-math.sin(t), math.cos(t), 0]) * 0.028
            mid_ = (foot + tip) / 2 + (0, 0, 0.08)
            v = np.array([foot - wide_ * 0.2, foot + wide_ * 0.2, mid_ + wide_, tip, mid_ - wide_])
            p.add(v, [(0, 1, 2, 4), (4, 2, 3)], look, tint=lit(v, (0, 0, 1), shade("#3f6a34", 1.2)))


def _drapes(p, wide, high, y, look, luck):
    """Curtains that hang behind a window and glow with the light of their room: heavy ones at the sides, or thin ones all over."""
    thin = luck.random() < 0.35
    tone = np.array(rgb(luck.choice(["#e9dfc8", "#dfe3e0"] if thin else ["#8f5a4a", "#5d6f7f", "#a88f5e", "#7f8a68", "#93708a", "#b9a98c"]))[:3])
    sides = [(-1, luck.uniform(0.40, 0.98)), (1, luck.uniform(0.40, 0.98))] if thin else [(-1, luck.choice([0.2, 0.3, 0.48, 0.7])), (1, luck.choice([0.2, 0.3, 0.48]))]
    for s, share in sides:
        w = wide * 0.5 * share if thin else wide * share * 0.75
        n, m = max(10, int(w * 90)), 7
        u, v = np.meshgrid(np.linspace(0, 1, n), np.linspace(0, 1, m))
        u, v = u.ravel(), v.ravel()
        wave = u * w * 52 + 0.9 * np.sin(u * 7 + luck.random() * 6)
        fold = np.sin(wave)
        q = np.stack([s * (wide / 2 + 0.03 - u * w * (0.93 + 0.07 * v)), y + 0.028 * fold * (1.1 - 0.5 * v), -0.03 + v * (high + 0.02)], 1)
        glow = (0.50 if thin else 0.23) * (0.62 + 0.38 * np.cos(wave + 0.8)) * (0.72 + 0.42 * v) * (0.85 + 0.15 * np.sin(wave * 0.31))
        k = (np.arange(m - 1)[:, None] * n + np.arange(n - 1)).ravel()
        p.add(q, np.stack([k, k + 1, k + n + 1, k + n], 1), look, True, tint=glow[:, None] * tone / tone.max() * 1.15 - 1)
    p.rod((-wide / 2, y + 0.01, high - 0.01), (wide / 2, y + 0.01, high - 0.01), 0.011, "wood #4a3a2a", 7)
