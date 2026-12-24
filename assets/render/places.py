# Whole places out of the catalogue: building(), road(), street() and skyline() set hundreds of parts where they belong, and
# haze(), rain(), steam() and film() are the air between them and the camera. One call gives a dense place; more calls change it.
# Runs after parts.py, in the same space.


# Shops: what is behind the openings at the foot of a building ----------------------------------------------------------------
def _goods(p, at, wide, high, deep=0.26, much=0.9):
    """One shelf full of things to buy, no two rows the same."""
    x, y, z = at
    p.box((x, y, z - 0.012), (wide, deep, 0.022), p.chance.choice(["wood #6d4a2c", "zinc", "plastic #d8d5ca"]), edge=0.003)
    q, kind = x - wide / 2 + 0.05, p.chance.randrange(4)
    while q < x + wide / 2 - 0.06:
        if p.chance.random() < 0.16:
            kind = p.chance.randrange(4)
        if p.chance.random() > much:
            q += 0.09
            continue
        tint = "plastic " + p.chance.choice(["#c9262b", "#1f57a8", "#2b8a4b", "#e3a81e", "#e9e6dc", "#6b3a1f", "#14171b", "#d86a1a", "#7e2f8a", "#58b8c9", "#d98aa0"])
        if kind == 0:
            w, h = p.chance.uniform(0.06, 0.15), min(high * 0.85, p.chance.uniform(0.12, 0.26))
            p.box((q + w / 2, y, z + h / 2), (w, deep * 0.7, h), tint, edge=0.003).box((q + w / 2, y - deep * 0.352, z + h * 0.6), (w * 0.7, 0.002, h * 0.3), "paper", edge=0.0004)
            q += w + 0.006
        elif kind == 1:
            for k in range(2):
                p.round([(0.03, 0), (0.033, 0.006), (0.033, 0.11), (0.03, 0.118), (0, 0.118)], (q + 0.035, y - deep * 0.25 + k * 0.1, z), tint, None, 10)
            q += 0.073
        elif kind == 2:
            h = min(high * 0.9, p.chance.uniform(0.2, 0.31))
            p.round([(0.032, 0), (0.036, 0.008), (0.036, h * 0.62), (0.014, h * 0.80), (0.014, h), (0, h)], (q + 0.04, y - 0.03, z), p.chance.choice(["plastic #3b2512", "plastic #1d3a24", tint]), None, 10).round([(0.0368, h * 0.2), (0.0368, h * 0.5)], (q + 0.04, y - 0.03, z), "paper", None, 10)
            q += 0.084
        else:
            n, h = 1 + int(high * 0.7 / 0.07), 0.066
            for k in range(p.chance.randint(1, min(4, n))):
                p.box((q + 0.09, y, z + h * (k + 0.5)), (0.17, deep * 0.75, h - 0.006), tint, (0, 0, p.chance.uniform(-3, 3)), 0.004)
            q += 0.19


def _shell(p, wide, high, deep, wall="plaster #b3a58e", floor="slabs #6f6a62"):
    """The inside of a shop: floor, ceiling and three walls."""
    p.box((0, deep, high / 2), (wide, 0.06, high), wall, edge=0.001).box((0, deep / 2, -0.02), (wide, deep, 0.05), floor, edge=0.001).box((0, deep / 2, high + 0.02), (wide, deep, 0.05), wall, edge=0.001)
    for s in (-1, 1):
        p.box((s * (wide / 2 + 0.02), deep / 2, high / 2), (0.05, deep, high), wall, edge=0.001)


@_part("noodle bar", "ramen bar", "bar", "eatery", "restaurant", "izakaya")
def _noodles(p, wide=3.2, high=2.9, color="#ffb060", power=170, deep=2.6):
    _shell(p, wide, high, deep, "wood #6b4427", "slabs #4e4943")
    p.box((0, 0.35, 0.52), (wide - 0.1, 0.10, 1.04), "wood #4f321d").box((0, 0.22, 1.06), (wide - 0.06, 0.52, 0.05), "wood #96683c", edge=0.012)
    for i in range(int(wide / 0.14)):
        p.box((-wide / 2 + 0.12 + i * 0.14, 0.292, 0.52), (0.11, 0.02, 0.96), "wood #5f3d23", edge=0.004)
    n = 6
    cloth = p.chance.choice(["cloth #1f2f4a", "cloth #7c2226", "cloth #2c4a3c"])
    for i in range(n):  # the short curtains, each with a letter
        w, f = (wide - 0.3) / n, p.chance.uniform(0, 6)
        x = -wide / 2 + 0.15 + i * w
        p.sheet(lambda u, v: (x + u * (w - 0.02), -0.05 + 0.03 * np.sin(u * 8 + f) * v + 0.04 * v, high - 0.30 - v * 0.62), 12, 8, cloth)
        p.text("味自慢拉麺"[i % 5], (x + w / 2, -0.075, high - 0.60), w * 0.42, "paper", 0.001)
    p.rod((-wide / 2, -0.05, high - 0.29), (wide / 2, -0.05, high - 0.29), 0.016, "wood #3a2616")
    for i in range(3):
        _goods(p, (0, deep - 0.2, 1.25 + i * 0.42), wide - 0.3, 0.40, 0.26)
    p.box((0, deep - 0.45, 0.45), (wide - 0.4, 0.6, 0.9), "steel")
    for i in range(4):  # pots on the fire
        r, x = p.chance.uniform(0.13, 0.2), -wide * 0.36 + i * wide * 0.24
        p.round([(r * 0.9, 0), (r, 0.02), (r, 0.26), (r + 0.012, 0.27), (r - 0.012, 0.26), (r - 0.012, 0.2), (0, 0.2)], (x, deep - 0.5, 0.9), "steel", None, 24)
    for i in range(int(wide / 0.24)):
        x, k = -wide / 2 + 0.2 + i * 0.24 + p.chance.uniform(-0.05, 0.05), p.chance.randrange(5)
        if k < 2:
            p.round([(0.035, 0), (0.04, 0.01), (0.08, 0.05), (0.09, 0.08), (0.085, 0.08), (0.068, 0.05), (0, 0.03)], (x, 0.12, 1.085), "plastic " + p.chance.choice(["#a8262a", "#e6e1d4", "#1d2b44"]), None, 22)
        elif k == 2:
            p.round([(0.03, 0), (0.034, 0.01), (0.034, 0.13), (0.013, 0.18), (0.013, 0.24), (0, 0.24)], (x, 0.26, 1.085), "plastic #2a160b", None, 14)
        elif k == 3:
            p.round([(0.034, 0), (0.042, 0.12), (0.039, 0.12), (0.031, 0.01), (0, 0.01)], (x, 0.16, 1.085), "glass", None, 16)
    for i in range(3):
        x = -wide * 0.32 + i * wide * 0.32
        p.rod((x, 0.45, high), (x, 0.45, high - 0.55), 0.005, "rubber", 5).round([(0.02, 0.0), (0.03, -0.02), (0.16, -0.13), (0.158, -0.135), (0.02, -0.04)], (x, 0.45, high - 0.55), "paint #20302c", None, 24).round([(0, -0.05), (0.04, -0.08), (0.045, -0.12), (0.028, -0.155), (0, -0.165)], (x, 0.45, high - 0.55), "glow #ffcf8a 40", None, 16)
        p.lamp((x, 0.45, high - 0.78), power * 0.25, color, 0.10)
    p.lamp((0, deep * 0.6, high - 0.1), power * 0.5, color, wide * 0.7, deep * 0.4, (0, deep * 0.5, 0)).lamp((0, 0.1, high * 0.6), power * 0.45, color, wide * 0.8, high * 0.4, (0, -3, 0))
    for i in range(int(wide / 0.7)):
        x = -wide / 2 + 0.45 + i * 0.7
        p.here((x, -0.28, 0))
        _KIT["stool"](p, "#8c2426" if i % 2 else "#1d2024")
        p.back()


@_part("entrance", "doorway", "lobby", "alcove")
def _entrance(p, wide=2.2, high=2.9, color="#d9f2ff", power=45, deep=1.6):
    _shell(p, wide, high, deep, "tiled #7d8b8a", "slabs #57544f")
    p.here((-wide * 0.12, deep - 0.05, 0.12))
    _KIT["door"](p)
    p.back().box((0, deep * 0.6, 0.05), (wide, deep * 0.8, 0.12), "concrete")
    for i in range(3):
        for k in range(5):  # letter boxes
            p.box((wide / 2 - 0.035, 0.35 + k * 0.2, 1.0 + i * 0.17), (0.05, 0.18, 0.15), "steel", edge=0.004).box((wide / 2 - 0.062, 0.35 + k * 0.2, 1.03 + i * 0.17), (0.006, 0.12, 0.012), "black")
    p.box((-wide / 2 + 0.03, 0.5, 1.35), (0.05, 0.20, 0.34), "steel").box((-wide / 2 + 0.057, 0.5, 1.45), (0.006, 0.13, 0.09), "glow #4ad8ff 3")
    for k in range(9):
        p.box((-wide / 2 + 0.06, 0.45 + k % 3 * 0.05, 1.24 + k // 3 * 0.045), (0.012, 0.03, 0.03), "plastic #d8d5ca", edge=0.003)
    p.box((0, deep * 0.45, high - 0.03), (0.12, deep * 0.7, 0.05), "zinc").box((0, deep * 0.45, high - 0.065), (0.05, deep * 0.62, 0.03), "glow %s 16" % color).lamp((0, deep * 0.45, high - 0.12), power, color, 0.2, deep * 0.6, (0, deep * 0.3, 0))
    p.here((0, -0.01, 0))
    p.frame((0, 0, high / 2), (wide + 0.02, high), 0.09, 0.14, "paint #3b4142").back()


# Buildings ------------------------------------------------------------------------------------------------------------------
_STYLES = {
    "concrete": ("concrete #7f7b74", "concrete #615e58"), "plaster": ("plaster #a3947f", "concrete #6d675e"), "tiled": ("tiled #8c9a97", "concrete #5e6161"), "brick": ("bricks #7c4433", "concrete #7a736a"),
    "panels": ("panels #667077", "paint #41484d"), "dark": ("panels #33393f", "paint #1f2327"), "white": ("tiled #b9b8ae", "concrete #7e7b74"), "red": ("tiled #7a3a33", "concrete #57514c"),
}
_ROOMS = ["#ffcf94", "#ffe2b8", "#ffb978", "#cfe6ff", "#ffd2a8", "#9fe0ff", "#ff9fd0"]


def building(location=(0, 0, 0), wide=11.0, floors=6, turn=0, style=None, color=None, seed=1, shops=True, signs=1.0, clutter=1.0, lit=0.68, deep=9.0, roof=True, glow=3.4):
    """A building with rooms behind its windows, shops at its foot and years of pipes, cables, signs and air conditioners on
    it. It stands on `location` with its front, `wide` metres, towards -y; turn 90 or -90 for one along a street.
    style: concrete, plaster, tiled, brick, panels, dark, white or red."""
    luck = random.Random(seed * 7919 + 13)
    style = style or luck.choice(["concrete", "plaster", "tiled", "brick", "panels", "white", "concrete", "red"])
    if style not in _STYLES:
        raise ValueError("building() knows the styles %s, not %r" % (", ".join(sorted(_STYLES)), style))
    wall, trim = _STYLES[style]
    if color:
        wall = wall.split()[0] + " " + color
    p, spin = _Parts(seed), Euler((0, 0, math.radians(turn)))
    home, foot, storey, thick = Vector(location), 4.3 if shops else 0.0, 3.1, 0.30
    every = []

    def add(name, x, y, z, turned=0, **said):
        o = put(name, tuple(home + spin.to_matrix() @ Vector((x, y, z))), turn + turned, seed=luck.randrange(3), **said)
        every.append(o)
        return o

    n = max(2, round(wide / 2.45))
    bay = wide / n
    top = foot + floors * storey
    kinds = [luck.choice(["window", "window", "balcony", "pipes", "wide"]) for _ in range(n)]
    if "pipes" not in kinds:
        kinds[luck.randrange(n)] = "pipes"
    if all(k == "pipes" for k in kinds):
        kinds[0] = "window"

    def hole(x, z0, z1, w, low, high, look):
        """The wall of one bay around one opening."""
        for a, b in ((z0, low), (high, z1)):
            if b - a > 0.02:
                p.box((x, thick / 2, (a + b) / 2), (bay - 0.012, thick, b - a - 0.008), look, edge=0.005)
        side = (bay - w) / 2
        for s in (-1, 1):
            if side > 0.02:
                p.box((x + s * (w / 2 + side / 2 - 0.003), thick / 2, (low + high) / 2), (side - 0.006, thick, high - low), look, edge=0.005)

    for f in range(floors):
        z = foot + f * storey
        for b in range(n):
            x, kind = -wide / 2 + bay * (b + 0.5), kinds[b]
            if kind == "pipes" or luck.random() < 0.04:
                p.box((x, thick / 2, z + storey / 2), (bay - 0.012, thick, storey - 0.008), wall, edge=0.005)
                if luck.random() < 0.5 * clutter:
                    add("vent", x + luck.uniform(-0.3, 0.3) * bay, 0, z + luck.uniform(1.0, 2.4))
                if luck.random() < 0.35 * clutter:
                    add("ac unit", x + luck.uniform(-0.15, 0.15) * bay, 0, z + luck.uniform(0.7, 1.6))
                continue
            w, low, h = {"window": (bay * 0.58, 0.95, 1.45), "wide": (bay * 0.84, 0.72, 1.75), "balcony": (bay * 0.66, 0.06, 2.25)}[kind]
            hole(x, z, z + storey, w, z + low, z + low + h, wall)
            add("window", x, 0, z + low, wide=round(w, 2), high=h, room=luck.choice(_ROOMS), power=glow, share=lit, deep=0.2)
            if kind == "balcony":
                add("balcony", x, 0, z + 0.02, wide=round(bay * 0.94, 2), deep=0.95)
                if luck.random() < 0.6 * clutter:
                    add("ac unit", x + bay * 0.18, -0.35, z + 0.06)
            else:
                if luck.random() < 0.52 * clutter:
                    add("ac unit", x + luck.uniform(-0.25, 0.25) * bay, 0, z + low - 0.80)
                if luck.random() < 0.22 * clutter:
                    add("awning", x, 0, z + low + h + 0.02, wide=round(w + 0.3, 2), deep=0.6)
                if luck.random() < 0.12 * clutter:
                    add("satellite dish", x + w / 2 + 0.2, 0, z + low + 0.5)
        ledge = 0.10 if f % 2 else 0.20
        p.box((0, -ledge / 2, z), (wide + 0.02, ledge, 0.16), trim, edge=0.010).box((0, -ledge / 2 - 0.02, z + 0.09), (wide + 0.06, ledge + 0.04, 0.025), trim, edge=0.005)
    for b in range(n + 1):  # what stands out between some of the bays
        if b in (0, n) or luck.random() < 0.35:
            x = min(max(-wide / 2 + b * bay, -wide / 2 + 0.16), wide / 2 - 0.16)
            for f in range(floors):
                p.box((x, -0.05, foot + (f + 0.5) * storey), (0.32, 0.12, storey - 0.18), trim if b in (0, n) else wall, edge=0.008)
    # its other sides, and what fills it
    p.box((0, deep / 2 + 1.05, (foot + top) / 2), (wide - 0.1, deep - 2.1, top - foot), "black", None, 0.001).box((0, deep / 2 + 1.6, foot / 2), (wide - 0.1, deep - 3.2, foot), "black", None, 0.001)
    for s in (-1, 1):
        for f in range(floors + 1):
            a, b = (0, foot) if f == 0 else (foot + (f - 1) * storey, foot + f * storey)
            if b - a < 0.1:
                continue
            for k in range(3):
                p.box((s * (wide / 2 - 0.08), 0.3 + (deep - 0.3) * (k + 0.5) / 3, (a + b) / 2), (0.20, (deep - 0.3) / 3 - 0.012, b - a - 0.012), wall, edge=0.006)
            p.box((s * (wide / 2 + 0.03), deep / 2, b), (0.10, deep, 0.14), trim, edge=0.008)
        for f in range(floors):
            if luck.random() < 0.6:
                add("window", s * (wide / 2 + 0.03), deep * luck.choice([0.3, 0.55, 0.8]), foot + f * storey + 1.0, 90 * s, wide=1.1, high=1.3, room=luck.choice(_ROOMS), power=glow, share=lit, deep=0.0, inside=False)
        if clutter > 0:
            add("pipes", s * (wide / 2 + 0.02), deep * 0.2, 0.0, 90 * s, high=round(top, 1), count=2)
            for f in range(floors):
                if luck.random() < 0.5 * clutter:
                    add("ac unit", s * (wide / 2 + 0.02), deep * luck.uniform(0.35, 0.8), foot + f * storey + 0.6, 90 * s)
    p.box((0, deep / 2, top - 0.06), (wide, deep, 0.2), trim, edge=0.01)
    for y, w, d in ((0.0, wide + 0.1, 0.24), (deep, wide + 0.1, 0.24)):
        p.box((0, y + 0.02, top + 0.45), (w, d, 0.95), wall, edge=0.012).box((0, y + 0.02, top + 0.95), (w + 0.08, d + 0.10, 0.07), trim, edge=0.012)
    for s in (-1, 1):
        p.box((s * wide / 2, deep / 2, top + 0.45), (0.24, deep, 0.95), wall, edge=0.012).box((s * wide / 2, deep / 2, top + 0.95), (0.34, deep, 0.07), trim, edge=0.012)
    # pipes, ducts and cables that run up the front
    for b in range(n):
        x = -wide / 2 + bay * (b + 0.5)
        if kinds[b] == "pipes" and clutter > 0:
            add("pipes", x - bay * 0.38, 0, foot + 0.2, high=round(top - foot - 0.2, 1))
            if luck.random() < 0.7:
                add("duct", x + bay * 0.26, 0, foot + 0.6, high=round((top - foot) * luck.uniform(0.5, 1.0), 1), wide=0.42)
            add("cables", x + bay * 0.02, 0, foot, high=round(top - foot, 1))
            add("electric box", x - bay * 0.05, 0, foot + 1.3)
    for b in range(1, n):
        if luck.random() < 0.55 * clutter:
            add("cables", -wide / 2 + b * bay + 0.26, -0.11, foot * 0.3, high=round((top - foot) * luck.uniform(0.3, 0.9), 1), count=5, wide=0.12)
    if clutter > 0:  # bundles along the front, over the shops
        for k in range(5):
            z = foot + 0.22 + k * 0.05 + luck.uniform(-0.02, 0.02)
            line = np.concatenate([_hang((-wide / 2 + i * bay, -0.24, z), (-wide / 2 + (i + 1) * bay, -0.24, z), luck.uniform(0.03, 0.22), 9)[:-1] for i in range(n)])
            p.tube(line, luck.choice([0.010, 0.014, 0.019]), "rubber", 6)
    # the shops
    if shops:
        b = 0
        while b < n:
            take = 2 if b + 1 < n and bay < 2.9 and luck.random() < 0.6 else 1
            x, w = -wide / 2 + bay * (b + take / 2), bay * take - 0.42
            what = luck.choice(["shopfront", "noodle bar", "shopfront", "roller shutter", "noodle bar"] if take == 2 else ["entrance", "roller shutter", "shopfront", "entrance"])
            if what == "roller shutter":
                add(what, x, 0.30, 0.0, wide=round(w, 2), high=2.7)
                p.box((x, 0.42, 1.5), (w + 0.1, 0.10, 3.2), "black", None, 0.001)
            else:
                add(what, x, 0.12, 0.0, wide=round(w, 2), high=2.9)
            p.box((x, 0.12, 3.62), (w + 0.42, 0.5, foot - 2.95), trim, edge=0.012)
            if luck.random() < 0.9 * signs:
                add("sign", x, -0.13, 3.42, wide=round(w * luck.uniform(0.7, 0.98), 2), high=round(luck.uniform(0.55, 0.8), 2), words=luck.choice(_SAYS), color=luck.choice(_NEON))
            if what != "entrance" and luck.random() < 0.45 * clutter:
                add("awning", x, -0.13, 2.60, wide=round(w + 0.2, 2), deep=1.0)
            for s in (-1, 1):
                p.box((x + s * (w / 2 + 0.105), 0.10, foot / 2), (0.21, 0.56, foot), trim, edge=0.012)
                if luck.random() < 0.5 * clutter:
                    add("posters", x + s * (w / 2 + 0.105), -0.18, 1.5, wide=0.22, high=1.1, count=4)
                if luck.random() < 0.3 * clutter:
                    add("wall lamp", x + s * (w / 2 + 0.105), -0.18, 2.5)
            b += take
    for i in range(round(signs * wide / 4.5)):  # signs that stand out over the street
        x = -wide / 2 + wide * (i + luck.uniform(0.2, 0.8)) / max(1, round(signs * wide / 4.5))
        z = foot + 0.5 + luck.random() * max(0.0, (floors - 2) * storey * 0.55)
        words = luck.choice(_DOWN)
        if luck.random() < 0.35:
            add("sign stack", x, -0.12, foot + 0.4, count=min(6, max(3, floors)))
        elif z + len(words) * 0.72 + 0.95 < top + 1:
            add("blade sign", x, -0.12, z, words=words, color=luck.choice(_NEON))
    if signs > 0 and floors > 3 and luck.random() < 0.7:
        add("neon", luck.uniform(-0.2, 0.2) * wide, -0.16, foot + storey * luck.randint(1, floors - 2) - 0.12, high=0.5, words=luck.choice(_SAYS), color=luck.choice(_NEON))
    if signs > 0 and floors > 4 and luck.random() < 0.55:
        add("screen", luck.uniform(-0.15, 0.15) * wide, -0.25, foot + storey * (floors - 1.6), wide=round(min(wide * 0.6, 5.2), 1), high=2.9, color=luck.choice(_NEON))
    if roof:
        add("water tank", -wide * 0.25, deep * 0.5, top)
        add("roof unit", wide * 0.2, deep * 0.35, top, 0)
        for i in range(3):
            add(luck.choice(["antenna", "antenna", "roof vent"]), luck.uniform(-0.45, 0.45) * wide, luck.uniform(0.1, 0.9) * deep, top)
        add("satellite dish", wide * 0.42, 0.1, top + 1.2)
    o = _stand(p.done("Building"), home, turn)
    for q in every:
        q["of"] = o.name
    return o


def _far_wall(color, lit, tone, seed):
    """The front of a building far away: its windows are only in the surface, lit here and there."""
    m = material(color, roughness=0.45)
    g = _Nodes(m.node_tree)
    s = next(n for n in m.node_tree.nodes if n.type == "BSDF_PRINCIPLED").inputs
    spot = g.node("TexCoord")
    x, y, z = g.xyz(g.out(spot, "Object"))
    nx, _, nz = g.xyz(g.out(spot, "Normal"))
    u = g.between(x, y, g.math("GREATER_THAN", g.math("ABSOLUTE", nx), 0.6)) / 1.9
    v = z / 3.2
    a, b = g.math("FLOOR", u), g.math("FLOOR", v)
    fu, fv = g.math("FRACT", u), g.math("FRACT", v)
    open_ = g.step(g.math("ABSOLUTE", fu - 0.5), 0.40, 0.36) * g.step(g.math("ABSOLUTE", fv - 0.55), 0.28, 0.25) * g.math("LESS_THAN", g.math("ABSOLUTE", nz), 0.5)
    luck, more = g.chance(g.join(a, b, float(seed))), g.chance(g.join(a, b, float(seed) + 7))
    whole = g.chance(g.join(g.math("FLOOR", u / 6), b, float(seed) + 3))  # whole floors that are still at work
    on = g.math("MAXIMUM", g.math("LESS_THAN", luck, lit), g.math("LESS_THAN", whole, lit * 0.25))
    c = g.blend(g.blend(rgb(tone), rgb("#ffe7c4"), more), rgb("#a8d4ff"), g.math("GREATER_THAN", more, 0.78))
    inside = g.line(g.noise(g.join(u * 3, v * 5, more * 9), 1.0, 2), 0.3, 0.7, 0.35, 1.3) * g.step(fv, 0.25, 0.85, 0.5, 1.2)
    g.put(s["Emission Color"], c)
    g.put(s["Emission Strength"], open_ * on * inside * 1.9)
    g.put(s["Base Color"], g.blend(g.shade(rgb(color)[:3], g.line(g.noise(g.join(x, y, z), 0.12, 4), 0.3, 0.7, 0.6, 1.2) * g.step(g.math("ABSOLUTE", fv - 0.02), 0.0, 0.05, 0.55, 1.0)), rgb("#0b0d10"), open_))
    g.put(s["Roughness"], g.between(0.7, 0.10, open_))
    m.cycles.emission_sampling = "NONE"
    m["plain"] = True
    return m


def skyline(around=(0, 90, 0), wide=160, count=26, high=(40, 150), near=None, seed=1, lit=0.38, color="#1c2026", tone="#ffc68a", signs=True):
    """Towers far away, with their windows lit, for behind a street. around: the middle of them."""
    luck, out = random.Random(seed * 31 + 7), []
    looks = [_far_wall(color, lit * luck.uniform(0.5, 1.3), tone, seed + i) for i in range(4)]
    for i in range(count):
        w, d, h = luck.uniform(9, 24), luck.uniform(9, 22), luck.uniform(*high) * (0.55 + 0.45 * luck.random())
        x, y = around[0] + (i / max(1, count - 1) - 0.5) * wide + luck.uniform(-6, 6), around[1] + luck.uniform(-0.25, 0.5) * wide * 0.5
        p = _Parts(seed + i)
        z = 0.0
        for part in range(luck.randint(1, 4)):  # they get thinner upwards
            tall = h * (0.55 if part == 0 else 0.2)
            p.box((0, 0, z + tall / 2), (w, d, tall), "far", edge=0.15)
            for s in (-1, 1):
                if luck.random() < 0.6:
                    p.box((s * w * 0.5, -d * luck.uniform(-0.3, 0.3), z + tall / 2), (w * 0.08, d * 0.2, tall * 1.02), "far", edge=0.1)
            p.box((0, 0, z + tall + 0.6), (w * 0.96, d * 0.96, 1.2), "dark")
            z += tall
            w, d = w * luck.uniform(0.6, 0.85), d * luck.uniform(0.6, 0.85)
        p.box((w * 0.1, 0, z + 2), (w * 0.4, d * 0.4, 4), "dark").rod((0, 0, z), (0, 0, z + h * 0.16), 0.18, "dark", 6).round([(0.5, 0), (0.5, 0.8), (0, 1.0)], (0, 0, z + h * 0.16), "glow #ff1a10 30", None, 8)
        if signs and luck.random() < 0.5:
            tint, tall = luck.choice(_NEON), luck.uniform(8, 20)
            p.box((-w * 0.2, -d * 1.0 - 0.6, h * 0.42), (w * 0.35, 0.5, tall), "screen %s %s 2.2" % (tint, luck.choice(_NEON)), edge=0.05)
        for k in range(2):
            p.box((0, -d * 0.6, h * luck.uniform(0.1, 0.6)), (w * 1.5, 0.3, 0.35), "glow %s 5" % luck.choice(_NEON), edge=0.05) if luck.random() < 0.3 and signs else None
        _looks["far"] = looks[i % 4]
        out.append(_stand(p.done("Tower"), (x, y, around[2]), luck.choice([0, 0, 8, -12, 25, 45])))
    return out


# The ground -----------------------------------------------------------------------------------------------------------------
def road(long=60.0, wide=7.0, location=(0, 0, 0), turn=0, walk=2.2, wet=0.0, lines=True, seed=1, crossing=None, color="#2b2c2f", laid="slabs", pools=None, crust=0.0, litter=1.0, wear=1.0, stone=None):
    """A road along y that wheels, digging and rain have worked on, with kerbs, pavements, drains, manholes and worn lines.
    wet: 0 dry to 1 after rain; water stands where the road is low. crossing: how far along y, from its start, people cross.
    laid: the pavement is made of 'slabs', big 'flags', 'blocks' or 'stone'. pools: places where a puddle must be, each
    (x, y, wide, long). crust: how much of a lighter old layer is left on the road. wear: 0 new to 1 old. stone: another colour
    for the pavements. walk: how wide they are, or (left, right)."""
    luck = random.Random(seed)
    marks = []
    if lines:
        marks += [("white", s * (wide / 2 - 0.45), 0.10, 1, 0, 0, 0) for s in (-1, 1)]
        if wide > 5.5:
            marks.append(("yellow", 0.0, 0.12, 2.2, 1.8, 0, 0))
    if crossing is not None:
        marks.append(("zebra", 0.0, wide - 1.2, 0.45, 0.45, crossing - long / 2 - 1.6, crossing - long / 2 + 1.6))
    p, look, top = _Parts(seed), "ground %d" % seed, 0.135
    _looks[look] = _asphalt(color, wet, marks, seed, crust, wear)
    if "tar" not in _looks:
        _looks["tar"], _looks["still water"] = _tar_look(), _still_water()
    lie = _Lie(long, wide, wet, seed, pools, 0.4 + 0.6 * wear)
    _bed(p, lie, look)
    _mended(p, lie, look, int(long * wide / 48 * wear), luck)
    for _ in range(int(long / 6 * wear)):  # cracks that were closed with tar
        x, y, along = luck.uniform(-0.4, 0.4) * wide, luck.uniform(-0.45, 0.45) * long, luck.random() < 0.6
        line = [(x, y)]
        for _ in range(luck.randint(5, 16)):
            x, y = x + (luck.gauss(0, 0.13) if along else 0.34), y + (0.42 if along else luck.gauss(0, 0.12))
            line.append((x, y))
        _tar(p, lie, line, luck.uniform(0.02, 0.05), luck)
    for s, w in zip((-1, 1), walk if isinstance(walk, (tuple, list)) else (walk, walk)):
        if w <= 0:
            continue
        edge = s * wide / 2
        _walk(p, edge, s, w, long, top, luck, laid, seed + s, wet, wear, litter, stone)
        near = [(edge - s * abs(luck.gauss(0, 0.13)), luck.uniform(-0.5, 0.5) * long) for _ in range(int(long * 9 * litter))]
        z = lie(np.array([min(max(q[0], -wide / 2 + 0.01), wide / 2 - 0.01) for q in near]), np.array([q[1] for q in near]))[0] if near else []
        _bits(p, [(x, y, h + 0.001) for (x, y), h in zip(near, z)], luck)
    far = [(luck.uniform(-0.5, 0.5) * wide, luck.uniform(-0.5, 0.5) * long) for _ in range(int(long * wide * 0.8 * litter))]
    if far:
        _bits(p, [(x, y, h + 0.001) for (x, y), h in zip(far, lie(*np.array(far).T)[0])], luck)
    o = _stand(p.done("Road"), location, turn)
    spin = o.rotation_euler.to_matrix()
    here = lambda x, y, z: tuple(Vector(location) + spin @ Vector((x, y, z)))
    for i in range(max(1, int(long / 14))):
        x, y = luck.uniform(-0.25, 0.25) * wide, -long / 2 + 5 + i * 14 + luck.uniform(-3, 3)
        put("manhole", here(x, y, lie(np.array([x]), np.array([y]))[0][0] - 0.001), turn)
        for s in (-1, 1):
            put("drain", here(s * (wide / 2 - 0.22), -long / 2 + 3 + i * 14 + luck.uniform(-2, 2), 0.001), turn + 90)
    return o


def pavement(long=20.0, walk=2.0, location=(0, 0, 0), turn=0, laid="slabs", wet=0.0, seed=1, litter=1.0, wear=1.0, stone=None):
    """A strip of pavement along x: its kerb looks towards -y, and houses stand behind it, `walk` metres away."""
    p = _Parts(seed)
    if "still water" not in _looks:
        _looks["tar"], _looks["still water"] = _tar_look(), _still_water()
    _walk(p, 0.0, 1, walk - 0.16, long, 0.135, random.Random(seed * 77 + 5), laid, seed, wet, wear, litter, stone)
    return _stand(p.done("Pavement"), location, turn + 90)


def wires(a, b, count=5, sag=0.7, spread=0.5, seed=1, r=0.012):
    """Cables that hang from one place to another, with a few tangled round each other."""
    p, luck = _Parts(seed), random.Random(seed)
    for i in range(count):
        o = np.array([luck.uniform(-1, 1), luck.uniform(-1, 1), luck.uniform(-1, 1)]) * spread * 0.5
        q = np.array([luck.uniform(-1, 1), luck.uniform(-1, 1), luck.uniform(-1, 1)]) * spread * 0.5
        p.tube(_hang(np.array(a) + o, np.array(b) + q, sag * luck.uniform(0.6, 1.4), 26), r * luck.choice([0.6, 1.0, 1.0, 1.7]), "rubber", 6)
    return _stand(p.done("Wires"))


_THINGS = ["trash bags", "boxes", "crates", "gas bottle", "barrel", "potted plant", "stool", "scooter", "vending machine", "terminal", "dumpster", "pallet", "tyres", "bollard", "traffic cone", "litter", "umbrella", "potted plant", "trash bags", "crates"]


def street(long=60.0, wide=6.0, floors=(5, 9), wet=0.8, seed=1, walk=2.0, signs=1.0, clutter=1.0, lit=0.68, styles=None, end=True, lamps=True, people=10, cars=2):
    """A whole street along y, from the camera at y = 0 into the distance: road, pavements, buildings on both sides with shops,
    signs and cables, and things standing about. Then put(), haze(), rain(), camera() and film() make it yours."""
    luck, out = random.Random(seed * 101 + 3), []
    out.append(road(long + 24, wide, (0, long / 2 - 4, 0), walk=walk, wet=wet, seed=seed, lines=wide > 5))
    edge = wide / 2 + 0.16 + walk
    for s in (-1, 1):
        y, k = -7.0, 0
        while y < long:
            w = luck.uniform(8.0, 13.5)
            f = luck.randint(*floors)
            out.append(building((s * edge, y + w / 2, 0.13), w - 0.15, f, -90 * s, luck.choice(styles) if styles else None, seed=seed * 50 + k * 2 + (s > 0), signs=signs, clutter=clutter, lit=lit))
            y, k = y + w + (luck.uniform(1.0, 2.0) if luck.random() < 0.18 else 0.0), k + 1
        y = 1.5
        while y < long * 0.7:  # what stands on the pavement
            name = luck.choice(_THINGS)
            at = (s * (edge - (0.55 if name not in ("litter", "bollard", "traffic cone") else walk * 0.6)), y, 0.13)
            out.append(put(name, at, -90 * s + luck.uniform(-8, 8), seed=luck.randrange(3)))
            y += luck.uniform(1.1, 3.4) / max(0.2, clutter)
    if lamps:
        for i in range(int(long / 16)):
            s = -1 if i % 2 else 1
            out.append(put("street lamp" if i % 3 else "utility pole", (s * (wide / 2 + 0.5), 6 + i * 16, 0.13), -90 * s))
    for i in range(int(long * 0.35 * clutter)):  # cables over the street
        y, z = luck.uniform(1, long), luck.uniform(5.2, 5 + floors[0] * 3.0)
        out.append(wires((-edge, y, z), (edge, y + luck.uniform(-5, 5), z + luck.uniform(-1.5, 1.5)), luck.randint(1, 5), luck.uniform(0.3, 1.3), 0.35, seed + i))
    for i in range(people):
        y = 6.5 + (long * 0.72) * ((i + luck.random()) / max(1, people)) ** 1.25
        on_road = luck.random() < 0.35
        x = luck.uniform(-0.3, 0.3) * wide if on_road else luck.choice([-1, 1]) * (wide / 2 + 0.16 + walk * luck.uniform(0.25, 0.5))
        out.append(put("person", (x, y, 0.03 if on_road else 0.13), luck.choice([0, 180]) + luck.uniform(-20, 20), luck.uniform(0.94, 1.06), seed=luck.randrange(3), umbrella=luck.random() < 0.6 if wet > 0.3 else False, light=luck.choice([None, None, "#22e6ff", "#ff2e6e", "#ffb02e"])))
    for i in range(cars):
        s = -1 if i % 2 else 1
        out.append(put("van" if i % 3 == 0 else "car", (s * (wide / 2 - 1.15), 13 + i * 11 + luck.uniform(-2, 2), 0.02), 0 if s < 0 else 180, seed=luck.randrange(3)))
    if end:
        skyline((0, long + 60, 0), 130, 18, seed=seed)
        out.append(put("screen", (luck.uniform(-1, 1), long + 11, 17), wide=12.5, high=7.5, seed=seed % 3, power=2600))
        out.append(building((0, long + 11.4, 0.13), wide + walk * 2 + 9, max(floors) + 1, 0, "dark", seed=seed + 77, signs=signs, clutter=clutter, lit=lit))
    return out


# The air --------------------------------------------------------------------------------------------------------------------
def _air_box(name, at, size):
    """A bare box for air. shape("cube") would be cut into pieces one pixel wide, and around the camera that takes many gigabytes."""
    m = bpy.data.meshes.new(name)
    q = [(x, y, z) for z in (-0.5, 0.5) for y in (-0.5, 0.5) for x in (-0.5, 0.5)]
    m.from_pydata(q, [], [(0, 2, 3, 1), (4, 5, 7, 6), (0, 1, 5, 4), (2, 6, 7, 3), (0, 4, 6, 2), (1, 3, 7, 5)])
    o = bpy.data.objects.new(name, m)
    scene.collection.objects.link(o)
    o.location, o.scale, o["air"] = at, size, True
    return o


def haze(amount=0.02, color="#aebfd6", height=30.0, glow=0.0, around=(0, 40, 0), size=140.0):
    """Damp air: lamps and signs get a glow around them and far things fade. amount: 0.005 clear night to 0.05 thick fog.
    glow: light of its own, in its colour, as over a city at night."""
    o = _air_box("Haze", (around[0], around[1], around[2] + height / 2 - 0.5), (size, size, height))
    m = bpy.data.materials.new("Haze")
    if m.node_tree is None:
        m.use_nodes = True
    t = m.node_tree
    t.nodes.clear()
    g = _Nodes(t)
    v = g.node("VolumePrincipled", {"Color": rgb(color), "Density": amount, "Anisotropy": 0.35, "Emission Strength": glow * amount, "Emission Color": rgb(color)})
    t.links.new(v.outputs[0], g.node("OutputMaterial").inputs["Volume"])
    m["plain"] = True
    o.data.materials.append(m)
    o.visible_shadow = False
    return o


def steam(location=(0, 0, 0), high=3.0, wide=0.9, amount=1.0, color="#e8edf2", seed=1):
    """Steam that rises from a grate or a pot and thins out."""
    o = _air_box("Steam", (location[0], location[1], location[2] + high / 2), (wide * 2.2, wide * 2.2, high))
    m = bpy.data.materials.new("Steam")
    if m.node_tree is None:
        m.use_nodes = True
    t = m.node_tree
    t.nodes.clear()
    g = _Nodes(t)
    at = g.out(g.node("TexCoord"), "Generated")
    x, y, z = g.xyz(at)
    way = g.join((x - 0.5) * wide * 2.2, (y - 0.5) * wide * 2.2, z * high * 0.7 + seed * 3.7)
    drift = g.noise(way, 1.1, 2) - 0.5
    far = g.vector("LENGTH", g.join((x - 0.5) * 2 + drift * 0.9 * z, (y - 0.5) * 2, 0.0))
    body = g.step(far, 0.30 + z * 0.62, 0.02)
    puff = g.step(g.noise(way, 2.3 / wide, 4, 0.6, 0.6), 0.40, 0.72)
    v = g.node("VolumePrincipled", {"Color": rgb(color), "Density": body * puff * g.step(z, 1.0, 0.35) * g.step(z, 0.0, 0.05) * amount * 2.2, "Anisotropy": 0.3})
    t.links.new(v.outputs[0], g.node("OutputMaterial").inputs["Volume"])
    m["plain"] = True
    o.data.materials.append(m)
    return o


def wet(amount=1.0, falling=None):
    """Everything out of the catalogue is wet: darker, and shining where it looks up. falling: rings of drops on the puddles."""
    _WET[0], _WET[1] = amount, _WET[1] if falling is None else falling
    for m in bpy.data.materials:
        for n in m.node_tree.nodes if m.node_tree else []:
            if n.name in ("Wet", "Rain"):
                n.outputs[0].default_value = _WET[n.name == "Rain"]


def rain(amount=1.0, count=5200, far=18.0, slant=6, color="#dfe8f2"):
    """Rain in front of the camera, wet things and drops that jump off the ground. Call it after camera()."""
    wet(min(1.0, 0.5 + amount * 0.5), min(1.0, amount * 1.4))
    cam = scene.camera
    if cam is None:
        raise ValueError("rain() falls in front of the camera: call camera() first.")
    bpy.context.view_layer.update()
    luck, p = np.random.default_rng(5), _Parts(5)
    n = int(count * amount)
    deep = 1.2 + (far - 1.2) * luck.random(n) ** 0.7
    wide = deep * 36 / cam.data.lens * 0.62
    spots = np.stack([(luck.random(n) * 2 - 1) * wide, (luck.random(n) * 2 - 1) * wide * 0.75, -deep, np.ones(n)], 1) @ np.array(cam.matrix_world).T
    long = luck.uniform(0.14, 0.34, n)
    fall = np.array([math.sin(math.radians(slant)), 0.0, -math.cos(math.radians(slant))])
    a, b = spots[:, :3], spots[:, :3] + fall * long[:, None]
    side = np.array(cam.matrix_world.to_3x3() @ Vector((1, 0, 0))) * 0.00062
    v = np.stack([a - side * 0.2, a + side * 0.2, b + side, b - side], 1).reshape(-1, 3)
    keep = np.repeat((a[:, 2] > 0.05) & (b[:, 2] > 0.0), 4)
    v = v[keep]
    p.add(v, np.arange(len(v)).reshape(-1, 4), "rain " + color)
    ground = np.stack([(luck.random(int(900 * amount)) * 2 - 1) * far * 0.6, -(1.5 + luck.random(int(900 * amount)) * far)], 1)
    flat = Matrix.Rotation(math.atan2(cam.matrix_world[1][0], cam.matrix_world[0][0]), 3, "Z")
    for q in ground:
        w = flat @ Vector((q[0], -q[1], 0))
        x, y, r = cam.matrix_world.translation.x + w.x, cam.matrix_world.translation.y + w.y, luck.uniform(0.006, 0.016)
        for k in range(3):
            t = luck.uniform(0, 6.283)
            p.tube([(x, y, 0.05), (x + r * math.cos(t), y + r * math.sin(t), 0.05 + r * 2.2)], [0.0012, 0.0004], "rain " + color, 3)
    o = _stand(p.done("Rain"))
    o.visible_shadow, o["air"] = False, True
    return o


def film(look="cinematic", bloom=0.5, exposure=0.0, grain=0.3, lens=0.4, dark_edges=0.35, tint=None):
    """The picture as a film camera sees it: bright lights roll off and glow, colours keep their depth, and the edges fall off a
    little. look: cinematic, neon (stronger contrast), soft or plain."""
    v = scene.view_settings
    v.view_transform = "AgX"
    v.look = {"cinematic": "AgX - Medium High Contrast", "neon": "AgX - High Contrast", "soft": "AgX - Base Contrast", "plain": "None"}.get(look, "AgX - Medium High Contrast")
    v.exposure = exposure
    old = not hasattr(scene, "compositing_node_group")
    if old:
        scene.use_nodes = True
        t = scene.node_tree
        t.nodes.clear()
    else:
        t = bpy.data.node_groups.new("Film", "CompositorNodeTree")
        t.interface.new_socket("Image", in_out="OUTPUT", socket_type="NodeSocketColor")
        scene.compositing_node_group = t
    new = t.nodes.new
    last = new("CompositorNodeRLayers").outputs["Image"]

    def put_in(node, **values):
        for name, value in values.items():
            s = node.inputs.get(name.replace("_", " "))
            if s is not None:
                try:
                    s.default_value = value
                except Exception:
                    pass
    for size, much in ((0.75, bloom * 0.55), (0.35, bloom * 0.35)):
        if much <= 0:
            continue
        n = new("CompositorNodeGlare")
        if "Strength" in n.inputs:
            kinds = [n.inputs.get("Type"), n.inputs.get("Quality")]
            try:
                kinds[0].default_value = "Bloom"
                kinds[1].default_value = "High"
            except Exception:
                n.glare_type, n.quality = "BLOOM", "HIGH"
            put_in(n, Strength=min(1.0, much), Size=size, Smoothness=0.6, Saturation=1.0)
            for i in n.inputs:
                if i.name == "Threshold":
                    i.default_value = 1.2
        else:
            n.glare_type, n.quality, n.threshold, n.size, n.mix = "BLOOM", "HIGH", 1.2, 8 if size > 0.5 else 6, -1 + min(1.0, much)
        t.links.new(last, n.inputs["Image"])
        last = n.outputs["Image"]
    if lens > 0:
        n = new("CompositorNodeLensdist")
        put_in(n, Distortion=0.006 * lens, Dispersion=0.018 * lens)
        fit = n.inputs.get("Fit")
        if fit is not None:
            fit.default_value = True
        elif hasattr(n, "use_fit"):
            n.use_fit = True
        t.links.new(last, n.inputs["Image"])
        last = n.outputs["Image"]
    w, h = WIDTH, HEIGHT
    if dark_edges > 0 or grain > 0:  # one picture, made here, that darkens the edges and gives every spot its own grain
        y, x = np.mgrid[0:h, 0:w]
        far = ((x / w - 0.5) ** 2 * 1.1 + (y / h - 0.5) ** 2) / 0.525
        a = 1 - dark_edges * far ** 1.6
        luck = np.random.default_rng(3)
        n = luck.normal(0, 1, (h, w))
        n = (n + np.roll(n, 1, 0) * 0.45 + np.roll(n, 1, 1) * 0.45) / 1.2
        a = a * (1 + n * 0.045 * grain)
        tone = np.array(rgb(tint)[:3]) / max(rgb(tint)[:3]) if tint else np.ones(3)
        img = bpy.data.images.new("Film", w, h, float_buffer=True)
        img.colorspace_settings.name = "Non-Color"
        px = np.ones((h, w, 4), np.float32)
        px[..., :3] = a[..., None] * tone
        img.pixels.foreach_set(px.ravel())
        img.update()
        pic = new("CompositorNodeImage")
        pic.image = img
        if old:
            mul = new("CompositorNodeMixRGB")
            mul.blend_type = "MULTIPLY"
            mul.inputs[0].default_value = 1.0
            t.links.new(last, mul.inputs[1])
            t.links.new(pic.outputs["Image"], mul.inputs[2])
            last = mul.outputs[0]
        else:
            mul = new("ShaderNodeMix")
            mul.data_type, mul.blend_type = "RGBA", "MULTIPLY"
            by = {i.identifier: i for i in mul.inputs}
            by["Factor_Float"].default_value = 1.0
            t.links.new(last, by["A_Color"])
            t.links.new(pic.outputs["Image"], by["B_Color"])
            last = next(o for o in mul.outputs if o.identifier == "Result_Color")
    end = new("CompositorNodeComposite" if old else "NodeGroupOutput")
    t.links.new(last, end.inputs[0])
    return v
