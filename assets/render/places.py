# Whole places out of the catalogue: building(), road(), street() and skyline() set hundreds of parts where they belong, and
# haze(), rain(), steam() and film() are the air between them and the camera. One call gives a dense place; more calls change it.
# Runs after parts.py, in the same space.


# Buildings ------------------------------------------------------------------------------------------------------------------
_STYLES = {
    "concrete": ("concrete #7f7b74", "concrete #615e58"), "plaster": ("plaster #a3947f", "concrete #6d675e"), "tiled": ("tiled #8c9a97", "concrete #5e6161"), "brick": ("bricks #7c4433", "concrete #7a736a"),
    "panels": ("panels #667077", "paint #41484d"), "dark": ("panels #33393f", "paint #1f2327"), "white": ("tiled #b9b8ae", "concrete #7e7b74"), "red": ("tiled #7a3a33", "concrete #57514c"),
}
_ROOMS = ["#ffcf94", "#ffe2b8", "#ffb978", "#cfe6ff", "#ffd2a8", "#9fe0ff", "#ff9fd0"]
_OVER = {  # what is written over which shop
    "grocery": ["24H OPEN", "MINI MART", "夜市", "FRESH DAILY"], "electronics": ["電気街", "RADIO", "CHIPS & WIRE", "ARCADE"], "books": ["BOOKS", "古本", "COMICS"], "laundry": ["LAUNDRY", "COIN WASH", "洗濯"], "barber": ["BARBER", "理髪", "CUTS"],
    "medicine": ["薬局", "PHARMACY", "CLINIC"], "clothes": ["TAILOR", "古着", "SECOND HAND"], "noodle bar": ["ラーメン", "NOODLES", "餃子", "RAMEN", "食堂", "居酒屋"], "entrance": ["HOTEL", "SYNTH BAR", "カラオケ", "酒場", "TATTOO", "マッサージ"], "old shutter": ["PAWN", "茶", "KEYS CUT", "酒場"],
}


class _View:
    """What somebody at one end of a street sees of its signs. A sign asks here before it is hung, so that none hides another."""

    def __init__(self, eye=(0.0, -3.0, 1.5)):
        self.eye, self.words, self.things = np.array(eye, float), [], []

    def piece(self, spots):
        """The part of the picture these places take: left, right, low, high, and how far away they are."""
        q = np.array([tuple(s) for s in spots], float) - self.eye
        far = np.maximum(q[:, 1], 0.4)
        u, v = q[:, 0] / far, q[:, 2] / far
        return u.min(), u.max(), v.min(), v.max(), far.mean()

    @staticmethod
    def both(a, b):
        return max(0.0, min(a[1], b[1]) - max(a[0], b[0])) * max(0.0, min(a[3], b[3]) - max(a[2], b[2]))

    @staticmethod
    def size(a):
        return max((a[1] - a[0]) * (a[3] - a[2]), 1e-9)

    def free(self, spots, much=0.05):
        """Whether words there could be read and would hide no other words."""
        me = self.piece(spots)
        return all(self.both(me, r) < much * min(self.size(me), self.size(r)) for r in self.words) and all(self.both(me, r) < 0.12 * self.size(me) for r in self.things if r[4] < me[4])

    def hides(self, spots):
        """How much of any words farther away something there would hide, as a share."""
        me = self.piece(spots)
        return max([self.both(me, r) / self.size(r) for r in self.words if r[4] > me[4]], default=0.0)

    def crossed(self, line):
        """How many points of a cable lie in front of words."""
        q = np.array(line, float) - self.eye
        far = np.maximum(q[:, 1], 0.4)
        u, v = q[:, 0] / far, q[:, 2] / far
        return sum(int(((u > r[0]) & (u < r[1]) & (v > r[2]) & (v < r[3]) & (far < r[4])).sum()) for r in self.words)

    def keep(self, spots, words=True):
        (self.words if words else self.things).append(self.piece(spots))


def _corners(x0, x1, y0, y1, z0, z1):
    return [(x, y, z) for x in (x0, x1) for y in (y0, y1) for z in (z0, z1)]


def _stains(low, high, seed, much=0.55):
    """Dirt on a band of wall: rain ran down it from its upper edge, and its lower edge stays wet the longest."""
    def soot(x, z):
        run = np.clip(_wild(np.stack([x * 6.5, z * 0.7], 1), 1.0, 3, seed) + 0.12, 0, 1)
        return np.clip(much * (0.16 + run * (0.45 + 0.65 * np.exp(-np.maximum(high - z, 0) / 0.30)) + 0.75 * np.exp(-np.maximum(z - low, 0) / 0.14)), 0, 0.9)
    return soot


def building(location=(0, 0, 0), wide=11.0, floors=6, turn=0, style=None, color=None, seed=1, shops=True, signs=1.0, clutter=1.0, lit=0.68, deep=9.0, roof=True, glow=3.4, keep=(), near=False, washing=True, view=None):
    """A building with rooms behind its windows, shops at its foot and years of pipes, cables, signs and air conditioners on
    it. It stands on `location` with its front, `wide` metres, towards -y; turn 90 or -90 for one along a street.
    style: concrete, plaster, tiled, brick, panels, dark, white or red. keep: parts of its front where nothing may hang, because
    something of yours does: [(from, to, low, high), ...]. near: real bricks, for one close to the camera. washing: on some of
    the balconies; nobody hangs it out in the rain."""
    luck = random.Random(seed * 7919 + 13)
    style = style or luck.choice(["concrete", "plaster", "tiled", "brick", "panels", "white", "concrete", "red"])
    if style not in _STYLES:
        raise ValueError("building() knows the styles %s, not %r" % (", ".join(sorted(_STYLES)), style))
    wall, trim = _STYLES[style]
    if color:
        wall = wall.split()[0] + " " + color
    p, spin = _Parts(seed), Euler((0, 0, math.radians(turn))).to_matrix()
    home, foot, storey, thick = Vector(location), 4.3 if shops else 0.0, 3.1, 0.30
    every, taken, drips, holes = [], [tuple(k) for k in keep], [], []
    world = lambda spots: [home + spin @ Vector(q) for q in spots]

    def add(name, x, y, z, turned=0, seed=None, **said):
        o = put(name, tuple(home + spin @ Vector((x, y, z))), turn + turned, seed=luck.randrange(3) if seed is None else seed, **said)
        every.append(o)
        return o

    def free(x0, x1, z0, z1, air=0.04):
        """Whether nothing hangs on that part of the front yet."""
        return all(x1 + air < a or b + air < x0 or z1 + air < c or d + air < z0 for a, b, c, d in taken)

    def hung(x0, x1, z0, z1, *seen):
        """Keeps a part of the front. seen: how far it stands out, from and to, and whether there are words on it."""
        taken.append((x0, x1, z0, z1))
        if seen and view:
            view.keep(world(_corners(x0, x1, -seen[1], -seen[0], z0, z1)), seen[2])

    n = max(2, round(wide / 2.45))
    bay = wide / n
    top = foot + floors * storey
    kinds = [luck.choice(["window", "window", "balcony", "pipes", "wide"]) for _ in range(n)]
    if "pipes" not in kinds:
        kinds[luck.randrange(n)] = "pipes"
    if all(k == "pipes" for k in kinds):
        kinds[0] = "window"

    # first what must be seen whole: a screen, then the signs that stand out over the street, then neon on the wall
    if signs > 0 and floors > 4 and luck.random() < 0.55:
        w = round(min(wide * 0.6, 5.2), 1)
        x, z = luck.uniform(-0.15, 0.15) * wide, foot + storey * (floors - 1.6)
        if free(x - w / 2 - 0.1, x + w / 2 + 0.1, z - 1.6, z + 1.6):
            add("screen", x, -0.25, z, wide=w, high=2.9, color=luck.choice(_NEON))
            hung(x - w / 2 - 0.12, x + w / 2 + 0.12, z - 1.65, z + 1.65, 0.3, 0.6, True)
    plan = []  # the openings in the wall
    for f in range(floors):
        z = foot + f * storey
        for b in range(n):
            x, kind = -wide / 2 + bay * (b + 0.5), kinds[b]
            blank = kind == "pipes" or luck.random() < 0.04
            w, low, h = {"window": (bay * 0.58, 0.95, 1.45), "wide": (bay * 0.84, 0.72, 1.75), "balcony": (bay * 0.66, 0.06, 2.25), "pipes": (0, 0, 0)}[kind]
            if not blank and all(x + w / 2 < a or c < x - w / 2 or z + low + h < d or e < z + low for a, c, d, e in taken):
                plan.append((f, b, x, z, kind, w, low, h))
    for f, b, x, z, kind, w, low, h in plan:
        holes.append((x - w / 2, x + w / 2, z + low, z + low + h))
        if kind == "balcony":
            hung(x - bay * 0.48, x + bay * 0.48, z - 0.2, z + 1.85, 0.0, 0.95, False)
    for i in range(round(signs * wide / 2.7)):
        for _ in range(24):
            x = min(max(-wide / 2 + bay * luck.randint(0, n) + luck.uniform(-0.12, 0.12), -wide / 2 + 0.25), wide / 2 - 0.25)
            if luck.random() < 0.35:
                name, words, count, z = "sign stack", None, luck.randint(3, min(6, max(3, floors))), foot + 0.45
                high, inner, outer = count * 0.95, 0.36, 1.30
            else:
                name, words, count, z = "blade sign", luck.choice(_DOWN), 0, foot + 0.5 + luck.random() * max(0.0, (floors - 2) * storey * 0.7)
                high, inner, outer = len(words) * 0.72 + 0.95, 0.42, 1.22
            if z + high < top + 0.8 and free(x - 0.14, x + 0.14, z - 0.05, z + high) and (view is None or view.free(world(_corners(x - 0.1, x + 0.1, -outer, -inner, z, z + high)))):
                add(name, x, -0.12, z, **({"count": count} if count else {"words": words, "color": luck.choice(_NEON)}))
                hung(x - 0.14, x + 0.14, z - 0.05, z + high, inner, outer, True)
                break
    if signs > 0 and floors > 3 and luck.random() < 0.7:
        for _ in range(8):
            x, z, words = luck.uniform(-0.25, 0.25) * wide, foot + storey * luck.randint(1, floors - 2) - 0.10, luck.choice(_SIGN_SAYS)
            w = max(0.8, len(words) * 0.5 * (1.25 if ord(words[0]) > 999 else 0.85))
            if free(x - w / 2, x + w / 2, z - 0.34, z + 0.34):
                add("neon", x, -0.16, z, high=0.5, words=words, color=luck.choice(_NEON))
                hung(x - w / 2 - 0.1, x + w / 2 + 0.1, z - 0.36, z + 0.36)
                break
    # pipes, ducts and cables that run up the front
    for b in range(n):
        x = -wide / 2 + bay * (b + 0.5)
        if kinds[b] == "pipes" and clutter > 0:
            for name, q, half, low, high, said in (("pipes", x - bay * 0.38, 0.16, foot + 0.2, top, {}), ("duct", x + bay * 0.24, 0.27, foot + 0.6, foot + 0.6 + (top - foot) * luck.uniform(0.5, 1.0), {"wide": 0.42}), ("cables", x + bay * 0.02, 0.10, foot, top, {}), ("electric box", x - bay * 0.10, 0.22, foot + 1.0, foot + 1.7, None)):
                tops = [c for a, e, c, _ in taken if a < q + half and e > q - half and c > low]  # they end under what hangs there
                high = min([high, *[c - 0.1 for c in tops]])
                if high - low > 0.6 and luck.random() < (0.7 if name == "duct" else 1.0):
                    add(name, q, 0, low + (0.3 if said is None else 0), **({} if said is None else {"high": round(high - low, 1), **said}))
                    hung(q - half, q + half, low, high)
    for b in range(1, n):
        x, low = -wide / 2 + b * bay + 0.26, foot + 0.3
        if luck.random() < 0.55 * clutter:
            high = min([low + (top - foot) * luck.uniform(0.3, 0.9), *[c - 0.1 for a, e, c, _ in taken if a < x + 0.08 and e > x - 0.08]])
            if high - low > 0.8:
                add("cables", x, -0.11, low, high=round(high - low, 1), count=5, wide=0.12)
                hung(x - 0.08, x + 0.08, low, high)
    # windows, and what people hang under and over them
    for f, b, x, z, kind, w, low, h in plan:
        add("window", x, 0, z + low, wide=round(w, 2), high=h, room=luck.choice(_ROOMS), power=glow, share=lit, deep=0.2)
        p.box((x, 0.155, z + low + h + 0.015), (w + 0.02, 0.29, 0.03), trim, None, 0.002)
        if kind == "balcony":
            add("balcony", x, 0, z + 0.02, wide=round(bay * 0.94, 2), deep=0.95, full=luck.random() < 0.7, washing=washing and luck.random() < 0.6)
            if luck.random() < 0.6 * clutter:
                add("ac unit", x + bay * 0.18, -0.35, z + 0.06, **({"hose": 0.2} if f == 0 else {}))
            continue
        if luck.random() < 0.62 * clutter:
            for q in (luck.uniform(-0.2, 0.2) * bay, -0.24 * bay, 0.22 * bay):
                if free(x + q - 0.44, x + q + 0.60, z + low - 0.82, z + low - 0.14):
                    add("ac unit", x + q, 0, z + low - 0.80, **({"hose": 0.3} if f == 0 else {}))
                    hung(x + q - 0.44, x + q + 0.60, z + low - 0.82, z + low - 0.14)
                    drips.append((x + q, z + low - 0.75))
                    break
        if luck.random() < 0.22 * clutter and free(x - w / 2 - 0.15, x + w / 2 + 0.15, z + low + h - 0.2, z + low + h + 0.6):
            if view is None or view.hides(world(_corners(x - w / 2, x + w / 2, -0.6, 0, z + low + h - 0.2, z + low + h + 0.5))) < 0.1:
                add("awning", x, 0, z + low + h + 0.02, wide=round(w + 0.3, 2), deep=0.6)
                hung(x - w / 2 - 0.15, x + w / 2 + 0.15, z + low + h - 0.2, z + low + h + 0.6)
        elif luck.random() < 0.14 * clutter and free(x + w / 2 + 0.05, x + w / 2 + 0.55, z + low + 0.2, z + low + 0.9):
            add("satellite dish", x + w / 2 + 0.2, 0, z + low + 0.5)
            hung(x + w / 2 + 0.05, x + w / 2 + 0.55, z + low + 0.2, z + low + 0.9)
    for f in range(floors if clutter > 0 else 0):  # on the blank parts
        for b in range(n):
            x, z = -wide / 2 + bay * (b + 0.5) + luck.uniform(-0.3, 0.3) * bay, foot + f * storey + luck.uniform(0.8, 1.9)
            if luck.random() < 0.45 and free(x - 0.32, x + 0.32, z - 0.32, z + 0.32, 0.0) and all(x + 0.34 < a or c < x - 0.34 or z + 0.34 < d or e < z - 0.34 for a, c, d, e in holes):
                add("vent", x, 0, z)
                hung(x - 0.32, x + 0.32, z - 0.32, z + 0.32)
                drips.append((x, z - 0.2))

    # the wall itself: black under its sills and where water drips from the air conditioners
    old = _grime(holes, -wide / 2, wide / 2, foot, top, 0.85, seed, not shops)

    def soot(x, z):
        out = old(x, z)
        for a, b in drips:
            out = out + 0.6 * np.exp(-((x - a) / 0.09) ** 2) * np.exp(-np.maximum(b - z, 0) / 1.3) * (z < b)
        return np.clip(out, 0, 0.94)
    level = foot
    if near and wall.startswith("bricks"):
        level = min(top, foot + 2 * storey)
        _brickwork(p, -wide / 2, wide / 2, foot, level, [h for h in holes if h[2] < level], "clay " + wall.split()[1], "concrete #5d564d", soot, deep=thick, seed=seed)
    if level < top:
        _plastered(p, -wide / 2, wide / 2, level, top, [h for h in holes if h[2] >= level - 0.01], wall, soot, deep=thick, seed=seed, cell=0.24)
    for f in range(floors):
        ledge, z = 0.10 if f % 2 else 0.20, foot + f * storey
        _run(p, [(0.02, -0.08), (-ledge + 0.015, -0.08), (-ledge, -0.065), (-ledge, 0.06), (-ledge - 0.03, 0.08), (-ledge - 0.035, 0.10), (0.02, 0.115)], -wide / 2 - 0.01, wide / 2 + 0.01, trim, (0, 0, z), 0.22, 0.005, _stains(z - 0.08, z + 0.1, seed + f, 0.8), seed + f)
    for b in range(n + 1):  # what stands out between some of the bays
        if b in (0, n) or luck.random() < 0.35:
            x = min(max(-wide / 2 + b * bay, -wide / 2 + 0.16), wide / 2 - 0.16)
            for f in range(floors):
                z = foot + (f + 0.5) * storey
                _block(p, (x, -0.05, z), (0.32, 0.12, storey - 0.18), trim if b in (0, n) or wall.startswith("bricks") else wall, 0.004, 0.012, 0.20, seed=seed + b, soot=_stains(z - storey / 2, z + storey / 2, seed + b, 0.5))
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
    if clutter > 0:  # bundles along the front, over the shops, each held by a clip here and there
        for k in range(5):
            z = foot + 0.22 + k * 0.05 + luck.uniform(-0.02, 0.02)
            line = np.concatenate([_hang((-wide / 2 + i * bay, -0.24, z), (-wide / 2 + (i + 1) * bay, -0.24, z), luck.uniform(0.03, 0.22), 9)[:-1] for i in range(n)])
            p.tube(line, luck.choice([0.010, 0.014, 0.019]), "rubber", 6)
        for i in range(n + 1):
            p.box((min(max(-wide / 2 + i * bay, -wide / 2 + 0.03), wide / 2 - 0.03), -0.235, foot + 0.33), (0.035, 0.05, 0.30), "zinc", edge=0.004)
    if shops:
        _foot_of_building(p, add, luck, wide, n, bay, foot, trim, seed, signs, clutter, view, world, near)
    if roof:
        add("water tank", -wide * 0.25, deep * 0.5, top)
        add("roof unit", wide * 0.2, deep * 0.35, top, 0)
        for i in range(3):
            add(luck.choice(["antenna", "antenna", "roof vent"]), luck.uniform(-0.45, 0.45) * wide, luck.uniform(0.1, 0.9) * deep, top)
        add("satellite dish", wide * 0.42, 0.1, top + 1.2)
    o = _on_its_feet(p.done("Building"), home, turn)
    for q in every:
        q["of"] = o.name
    return o


def _foot_of_building(p, add, luck, wide, n, bay, foot, trim, seed, signs, clutter, view, world, near):
    """The shops, with the concrete around them that people have leant on, drilled into and glued things to for years."""
    b, cell = 0, 0.036 if near else 0.10
    band = _band(seed, luck, luck.choice([0.9, 1.05, 1.3])) if luck.random() < 0.6 else None
    while b < n:
        take = 2 if b + 1 < n and bay < 2.9 and luck.random() < 0.6 else 1
        x, w = -wide / 2 + bay * (b + take / 2), bay * take - 0.42
        what = luck.choice(["shopfront", "noodle bar", "shopfront", "shopfront", "old shutter", "noodle bar"] if take == 2 else ["entrance", "old shutter", "shopfront", "wall", "entrance", "wall"])
        kind = _SHOPS[(seed * 3 + b) % len(_SHOPS)] if what == "shopfront" else what
        if what == "old shutter":
            add(what, x, 0.26, 0.02, wide=round(w, 1), high=2.8, tags=luck.choice([1, 2, 3]), box=luck.choice(["#6b665c", "#4b5457", "#6e4a3c"]), color=luck.choice(["#6c7372", "#7d786c", "#54616a", "#6d463b"]))
            p.box((x, 0.44, 1.5), (w + 0.1, 0.10, 3.2), "black", None, 0.001)
            if luck.random() < 0.75 * clutter:  # closed for long: people glue their bills on it
                wall = round(min(w * 0.6, luck.uniform(0.7, 1.5)), 1)
                add("posters", x + luck.choice([-1, 1]) * (w / 2 - wall / 2 - 0.08), 0.232, luck.uniform(1.25, 1.5), wide=wall, high=1.1, count=max(3, round(wall * 6)), old=0.8)
        elif what == "wall":  # nobody rents this piece, so everybody glues something to it
            p.here((x, 0.10, 0))
            _plastered(p, -w / 2, w / 2, 0.0, 2.95, (), luck.choice(["concrete #7d776c", "plaster #8f7f68", "tiled #7c8886"]), _grime([], -w / 2, w / 2, 0.0, 2.95, 0.9, seed + b, True), None, 0.2, seed + b, 0.10)
            p.back()
            side = luck.choice([-1, 1])
            add("posters", x - side * 0.12, 0.094, 1.42, wide=round(max(0.7, w - 0.5), 1), high=1.5, count=max(5, round(w * 6)), old=0.8)
            box, more = luck.choice([("electric meters", {"count": 1}), ("electric box", {}), ("electric box", {"wide": 0.34, "high": 0.45})])
            add(box, x + side * (w / 2 - 0.24), 0.10, 1.35, **more)
            add("wall lamp", x, 0.10, 2.42)
        else:
            add(what, x, 0.12, 0.0, wide=round(w, 1), high=2.9, **({"kind": kind} if what == "shopfront" else {}))
        _block(p, (x, 0.13, (2.94 + foot) / 2), (w + 0.42, 0.5, foot - 2.94), trim, 0.006, 0.016, 0.11, seed=seed + b, soot=_stains(2.94, foot, seed + b, 0.6))
        if what != "wall" and luck.random() < 0.92 * signs:
            high, long = round(luck.uniform(0.55, 0.8), 2), round(w * luck.uniform(0.7, 0.96), 2)
            spots = world(_corners(x - long / 2, x + long / 2, -0.38, -0.33, 3.42 - high / 2, 3.42 + high / 2))
            if view is None or view.free(spots, 0.12):
                add("sign", x, -0.13, 3.42, wide=long, high=high, words=luck.choice(_OVER[kind]), color=luck.choice(_NEON))
                if view:
                    view.keep(spots)
        if what not in ("entrance", "wall") and luck.random() < 0.45 * clutter:
            if view is None or view.hides(world(_corners(x - w / 2, x + w / 2, -1.0, -0.13, 2.35, 3.1))) < 0.15:
                add("awning", x, -0.13, 2.52, wide=round(w + 0.2, 2), deep=luck.choice([0.7, 0.9]))
        for s in (-1, 1):
            q = x + s * (w / 2 + 0.105)
            _block(p, (q, 0.10, foot / 2), (0.205, 0.56, foot), trim, 0.008, 0.020, cell, seed=seed + b * 7 + s, tint=band, soot=lambda a, z, k=seed + b * 7 + s: np.clip(_stains(0.0, foot, k, 0.5)(a, z) + 0.55 * np.exp(-np.maximum(z, 0) / 0.32), 0, 0.9))
            if clutter > 0 and luck.random() < 0.6:  # a pipe for wires, with its clips and a box
                k, up = q + luck.choice([-0.06, 0.06]), luck.uniform(1.5, 2.6)
                p.bent([(k, -0.195, 0.05), (k, -0.195, foot - 0.1)], 0.011, "zinc", 8)
                for z in np.arange(0.35, foot - 0.2, 0.62):
                    p.box((k, -0.188, z), (0.045, 0.012, 0.018), "zinc", edge=0.002)
                p.box((k, -0.21, up), (0.075, 0.05, 0.11), "plastic #b9b5a8", edge=0.006)
            if luck.random() < 0.65 * clutter:
                add("posters", q, -0.183, luck.uniform(1.3, 1.6), wide=0.2, high=1.1, count=5, old=0.8)
            for _ in range(luck.randint(0, 4) if near else 0):  # stickers
                p.here((q + luck.uniform(-0.05, 0.05), -0.186, luck.uniform(0.8, 1.9)), (0, luck.gauss(0, 9), 0))
                _flyer(p, luck.uniform(0.05, 0.09), luck.uniform(0.04, 0.08), luck, 0.8)
                p.back()
            if luck.random() < 0.4 * clutter:
                add("wall lamp", q, -0.183, 2.45)
        b += take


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
        out.append(_on_its_feet(p.done("Tower"), (x, y, around[2]), luck.choice([0, 0, 8, -12, 25, 45])))
    return out


# The ground -----------------------------------------------------------------------------------------------------------------
# People -------------------------------------------------------------------------------------------------------------------------
def _where_people_walk(count, long, wide, walk, luck, start=6.5, on_road=0.35, top=0.13):
    """Places for people along a road that begins at y = 0: [((x, y, z), turn), ...]. No two stand in one another, and in the first
    14 metres they keep to the pavement, because that is where a picture has its hero."""
    spots, sides = [], walk if isinstance(walk, (tuple, list)) else (walk, walk)
    for i in range(count):
        for _ in range(12):
            y = start + long * 0.72 * ((i + luck.random()) / max(1, count)) ** 1.25
            s = luck.choice([-1, 1])
            street_ = luck.random() < on_road and y > 14 or sides[(s + 1) // 2] < 0.6
            x = luck.uniform(-0.3, 0.3) * wide if street_ else s * (wide / 2 + 0.16 + sides[(s + 1) // 2] * luck.uniform(0.25, 0.5))
            if all(math.hypot(x - a[0], y - a[1]) > 0.8 for a, _ in spots):
                break
        spots.append(((x, y, 0.03 if street_ else top), luck.choice([0, 180]) + luck.uniform(-20, 20)))
    return spots


def walkers(spots, who=None, seed=1, wet=0.0):
    """Puts people at places: spots = [((x, y, z), turn), ...]; at turn 0 somebody looks towards -y, like everything here.
    who: a function that makes one person and gives back its object or objects. It is called with location, turn, seed, size,
    umbrella and light, as far as it takes them. Or a list of people that are ready: objects, or lists of objects that belong
    together. Each is moved to one spot, the place of its first object on the spot. Without `who` it takes passer_by(), if the kit
    has that command, else the plain figure of the catalogue. A spot may hold a third thing, what else to say about the one who
    stands there: {"umbrella": True, "doing": "sit"}. Gives back a list of what stands there."""
    luck, out = random.Random(seed * 53 + 7), []
    who = who if who is not None else globals().get("passer_by") or globals().get("person")
    if who is not None and not callable(who):
        for one, (at, turn, *_) in zip(who, spots):
            group = list(one) if isinstance(one, (list, tuple)) else [one]
            roots = [o for o in group if o.parent is None or o.parent not in group]
            foot = roots[0].matrix_basis.translation.copy()
            move = Matrix.Translation(Vector(at)) @ Matrix.Rotation(math.radians(turn), 4, "Z") @ Matrix.Translation(-foot)
            for o in roots:
                o.matrix_basis = move @ o.matrix_basis
            out.append(one)
        return out
    takes = None
    if who is not None:
        import inspect
        said = inspect.signature(who).parameters
        takes = None if any(k.kind == k.VAR_KEYWORD for k in said.values()) else set(said)
    for at, turn, *more in spots:
        told = dict(location=tuple(at), turn=turn, seed=luck.randrange(1000), size=luck.uniform(0.94, 1.06), umbrella=luck.random() < 0.6 if wet > 0.3 else False, light=luck.choice([None, None, "#22e6ff", "#ff2e6e", "#ffb02e"]))
        told.update(more[0] if more else {})
        if who is None:
            out.append(put("person", told["location"], turn, told["size"], told["seed"] % 3, umbrella=told["umbrella"], light=told["light"]))
        else:
            out.append(who(**{k: v for k, v in told.items() if takes is None or k in takes}))
    return out


def road(long=60.0, wide=7.0, location=(0, 0, 0), turn=0, walk=2.2, wet=0.0, lines=True, seed=1, crossing=None, color="#2b2c2f", laid="slabs", pools=None, crust=0.0, litter=1.0, wear=1.0, stone=None, people=0, walker=None, bend=0):
    """A road along y that wheels, digging and rain have worked on, with kerbs, pavements, drains, manholes and worn lines.
    wet: 0 dry to 1 after rain; water stands where the road is low. crossing: how far along y, from its start, people cross.
    laid: the pavement is made of 'slabs', big 'flags', 'blocks' or 'stone'. pools: places where a puddle must be, each
    (x, y, wide, long). crust: how much of a lighter old layer is left on the road. wear: 0 new to 1 old. stone: another colour
    for the pavements. walk: how wide they are, or (left, right). people: how many walk there; walker: see walkers().
    bend: it curves with this radius in metres, more than 0 to the right."""
    luck = random.Random(seed)
    marks = []
    if lines:
        marks += [("white", s * (wide / 2 - 0.45), 0.10, 1, 0, 0, 0) for s in (-1, 1)]
        if wide > 5.5:
            marks.append(("yellow", 0.0, 0.12, 2.2, 1.8, 0, 0))
    if crossing is not None:
        marks.append(("zebra", 0.0, wide - 1.2, 0.45, 0.45, crossing - long / 2 - 1.6, crossing - long / 2 + 1.6))
    p, look, top = _Parts(seed), "ground %d" % seed, 0.135
    _looks[look] = _asphalt(color, wet, marks, seed, crust, wear, bool(bend))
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
        wads = []
        for _ in range(int(long / 2.6 * litter)):  # what the water washed together along the kerb
            y, spread = luck.uniform(-0.5, 0.5) * long, luck.uniform(0.08, 0.40)
            wads += [(min(max(edge - s * abs(luck.gauss(0, 0.08)), -wide / 2 + 0.01), wide / 2 - 0.01), y + luck.gauss(0, spread)) for _ in range(luck.randint(6, 30))]
        if wads:
            _bits(p, [(x, y, h + 0.001 + luck.uniform(0, 0.004)) for (x, y), h in zip(wads, lie(*np.array(wads).T)[0])], luck, 0.8)
    far = [(luck.uniform(-0.5, 0.5) * wide, luck.uniform(-0.5, 0.5) * long) for _ in range(int(long * wide * 0.8 * litter))]
    if far:
        _bits(p, [(x, y, h + 0.001) for (x, y), h in zip(far, lie(*np.array(far).T)[0])], luck)
    if bend:
        p.bow(bend)
    o = _on_its_feet(p.done("Road"), location, turn)
    spin = o.rotation_euler.to_matrix()
    here = lambda x, y, z: tuple(Vector(location) + spin @ Vector(_bowed((x, y, z), bend) if bend else (x, y, z)))
    way = lambda y: turn - math.degrees(y / bend) if bend else turn
    for i in range(max(1, int(long / 14))):
        x, y = luck.uniform(-0.25, 0.25) * wide, -long / 2 + 5 + i * 14 + luck.uniform(-3, 3)
        put("manhole", here(x, y, lie(np.array([x]), np.array([y]))[0][0] - 0.001), way(y))
        for s in (-1, 1):
            y = -long / 2 + 3 + i * 14 + luck.uniform(-2, 2)
            put("drain", here(s * (wide / 2 - 0.22), y, 0.001), way(y) + 90)
    if people:
        spots = _where_people_walk(people, long, wide, walk, random.Random(seed * 31 + 3), 1.0, top=top)
        walkers([(here(x, y - long / 2, z), t + way(y - long / 2)) for (x, y, z), t in spots], walker, seed, wet)
    return o


def pavement(long=20.0, walk=2.0, location=(0, 0, 0), turn=0, laid="slabs", wet=0.0, seed=1, litter=1.0, wear=1.0, stone=None):
    """A strip of pavement along x: its kerb looks towards -y, and houses stand behind it, `walk` metres away."""
    p = _Parts(seed)
    if "still water" not in _looks:
        _looks["tar"], _looks["still water"] = _tar_look(), _still_water()
    _walk(p, 0.0, 1, walk - 0.16, long, 0.135, random.Random(seed * 77 + 5), laid, seed, wet, wear, litter, stone)
    return _on_its_feet(p.done("Pavement"), location, turn + 90)


def wires(a, b, count=5, sag=0.7, spread=0.5, seed=1, r=0.012):
    """Cables that hang from one place to another, with a few tangled round each other."""
    p, luck = _Parts(seed), random.Random(seed)
    for i in range(count):
        o = np.array([luck.uniform(-1, 1), luck.uniform(-1, 1), luck.uniform(-1, 1)]) * spread * 0.5
        q = np.array([luck.uniform(-1, 1), luck.uniform(-1, 1), luck.uniform(-1, 1)]) * spread * 0.5
        p.tube(_hang(np.array(a) + o, np.array(b) + q, sag * luck.uniform(0.6, 1.4), 26), r * luck.choice([0.6, 1.0, 1.0, 1.7]), "rubber", 6)
    return _on_its_feet(p.done("Wires"))


_THINGS = ["trash bags", "boxes", "crates", "gas bottle", "barrel", "potted plant", "stool", "scooter", "vending machine", "terminal", "dumpster", "pallet", "tyres", "bollard", "traffic cone", "litter", "umbrella", "potted plant", "trash bags", "crates"]


def street(long=60.0, wide=6.0, floors=(5, 9), wet=0.8, seed=1, walk=2.0, signs=1.0, clutter=1.0, lit=0.68, styles=None, end=True, lamps=True, people=10, cars=2, walker=None):
    """A whole street along y, from the camera at y = 0 into the distance: road, pavements, buildings on both sides with shops,
    signs and cables, and things standing about. Then put(), haze(), rain(), camera() and film() make it yours. people: how many
    walk there; walker: who they are, a function or a list of ready ones, see walkers()."""
    luck, out, view = random.Random(seed * 101 + 3), [], _View((0.0, -3.0, 1.5))
    out.append(road(long + 24, wide, (0, long / 2 - 4, 0), walk=walk, wet=wet, seed=seed, lines=wide > 5))
    edge = wide / 2 + 0.16 + walk
    if end:  # the screen at the far end comes first: nothing may hang in front of it
        x = luck.uniform(-1, 1)
        out.append(put("screen", (x, long + 11, 17), wide=12.5, high=7.5, seed=seed % 3, power=2600))
        view.keep(_corners(x - 6.3, x + 6.3, long + 10.6, long + 10.7, 13.1, 20.9))
        skyline((0, long + 60, 0), 130, 18, seed=seed)
        out.append(building((0, long + 11.4, 0.13), wide + walk * 2 + 9, max(floors) + 1, 0, "dark", seed=seed + 77, signs=0, clutter=clutter, lit=lit, keep=[(x - 6.6, x + 6.6, 12.7, 21.0)], washing=wet < 0.5, view=view))
    for s in (-1, 1):
        y, k = -7.0, 0
        while y < long:
            w = luck.uniform(8.0, 13.5)
            f = luck.randint(*floors)
            out.append(building((s * edge, y + w / 2, 0.13), w - 0.15, f, -90 * s, luck.choice(styles) if styles else None, seed=seed * 50 + k * 2 + (s > 0), signs=signs, clutter=clutter, lit=lit, near=k < 2, washing=wet < 0.5, view=view))
            y, k = y + w + (luck.uniform(1.0, 2.0) if luck.random() < 0.18 else 0.0), k + 1
        y = 1.5
        while y < long * 0.7:  # what stands on the pavement
            name = luck.choice(_THINGS)
            at = (s * (edge - (0.55 if name not in ("litter", "bollard", "traffic cone") else walk * 0.6)), y, 0.135)
            out.append(put(name, at, -90 * s + luck.uniform(-8, 8), seed=luck.randrange(3)))
            y += luck.uniform(1.1, 3.4) / max(0.2, clutter)
    if lamps:
        for i in range(int(long / 16)):
            s, name, thick = -1 if i % 2 else 1, "street lamp" if i % 3 else "utility pole", 0.12 if i % 3 else 0.3
            x = s * (wide / 2 + 0.5)
            y = min((6 + i * 16 + d for d in (0, -1.5, 1.5, -3, 3, -4.5, 4.5, 6)), key=lambda y: view.hides(_corners(x - thick, x + thick, y - thick, y + thick, 2.2, 8.5)) + abs(y - 6 - i * 16) * 0.002)
            out.append(put(name, (x, y, 0.135), -90 * s))
    for i in range(int(long * 0.35 * clutter)):  # cables over the street, where they cross no words, and some where one sees them
        ways = []
        for k in range(14):
            y, z, sag = luck.uniform(1, long), luck.uniform(5.2, 5 + floors[0] * 3.0), luck.uniform(0.3, 1.3)
            a, b = (-edge, y, z), (edge, y + luck.uniform(-5, 5), z + luck.uniform(-1.5, 1.5))
            ways.append((view.crossed(_hang(a, b, sag, 60)), not 0.10 < (z - sag - 1.5) / (y + 3) < 0.44 if i % 2 else 0, k, a, b, sag))
        *_, a, b, sag = min(ways)
        out.append(wires(a, b, luck.randint(1, 5), sag, 0.35, seed + i))
    if people:
        out += walkers(_where_people_walk(people, long, wide, walk, luck), walker, seed, wet)
    for i in range(cars):
        s = -1 if i % 2 else 1
        out.append(put("van" if i % 3 == 0 else "car", (s * (wide / 2 - 1.15), 13 + i * 11 + luck.uniform(-2, 2), 0.02), 0 if s < 0 else 180, seed=luck.randrange(3)))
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


def _weather():
    """Tells every surface how wet it is, whether it rains and how damp the air around lamps is."""
    names = ("Wet", "Rain", "Air")
    for m in bpy.data.materials:
        for n in m.node_tree.nodes if m.node_tree and not m.get("dry") else []:
            if n.name in names:
                n.outputs[0].default_value = _WET[names.index(n.name)]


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
    o.visible_shadow = bpy.app.version < (4, 5, 0)  # hidden from shadows, Blender 4.2 lets no light of the sky or a sun into it
    _WET[2] = max(_WET[2], min(1.0, 0.25 + amount * 90))
    _weather()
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
    _weather()


def _light_at(spots, eye, share=1.0):
    """How much light of which colour reaches many places from the lamps of the scene, a little more for what stands between a
    lamp and the eye, as drops are brightest there. Nothing asks what is in between."""
    out = np.zeros((len(spots), 3), np.float32)
    to_eye = eye - spots
    to_eye /= np.maximum(np.linalg.norm(to_eye, axis=1), 1e-6)[:, None]
    for o in scene.objects:
        if o.type != "LIGHT" or o.data.type == "SUN" or o.get("indoors"):
            continue
        q = spots - np.array(o.matrix_world.translation)
        far = np.linalg.norm(q, axis=1)
        way = q / np.maximum(far, 1e-6)[:, None]
        front = 1.0
        if o.data.type == "AREA":
            front = np.clip(way @ np.array(o.matrix_world.to_3x3() @ Vector((0, 0, -1))), 0, 1) * 4
        much = o.data.energy / (4 * math.pi * (far + 0.35) ** 2) * front * (0.55 + 1.9 * np.clip((way * to_eye).sum(1), 0, 1) ** 3)
        out += (much[:, None] * np.array(tuple(o.data.color)[:3])).astype(np.float32)
    return out * share


def _lands(x, y, top=40.0):
    """Where a drop that falls at (x, y) ends: the place and how far it looks up, or None."""
    graph, at = bpy.context.evaluated_depsgraph_get(), Vector((x, y, top))
    for _ in range(6):
        ok, q, n, _, o, _ = scene.ray_cast(graph, at, Vector((0, 0, -1)))
        if not ok:
            return None
        if not o.get("air") and o.type == "MESH":
            return q, abs(n.z)
        at = q - Vector((0, 0, 0.002))
    return None


def rain(amount=1.0, count=15000, far=34.0, slant=6, color="#dfe8f2", thick=1.0, long=1.0):
    """Rain in front of the camera: short thin lines, finer and denser far away, and only as bright as the lamps and signs near
    them make them. Things are wet, and drops burst on the ground, on roofs and awnings. Call it after camera() and the lamps. thick and
    long: how wide and how long the lines are, 1 is usual."""
    cam = scene.camera
    if cam is None:
        raise ValueError("rain() falls in front of the camera: call camera() first.")
    _WET[2] = max(_WET[2], 0.8)
    wet(min(1.0, 0.5 + amount * 0.5), min(1.0, amount * 1.4))
    bpy.context.view_layer.update()
    luck, p, eye = np.random.default_rng(5), _Parts(5), np.array(cam.matrix_world.translation)
    day = 0.0 if not scene.world else 1.0 if any(o.type == "LIGHT" and o.data.type == "SUN" and o.data.energy > 1 for o in scene.objects) else 0.0
    day = max(day, scene.get("open sky", 0.0))
    tone, n, turned = np.array(rgb(color)[:3]), int(count * amount), np.array(cam.matrix_world)
    deep = 0.9 + (far - 0.9) * luck.random(n) ** 0.52
    wide = deep * 36 / cam.data.lens * 0.56
    a = (np.stack([(luck.random(n) * 2 - 1) * wide, (luck.random(n) * 2 - 1) * wide * 0.75, -deep, np.ones(n)], 1) @ turned.T)[:, :3]
    gust = math.radians(slant) + 0.035 * _wild(a, 0.35, 2, 3) + luck.normal(0, 0.012, n)
    fall = np.stack([np.sin(gust), luck.normal(0, 0.02, n), -np.cos(gust)], 1)
    b = a + fall * (luck.uniform(0.045, 0.125, n) * long * np.clip(0.75 + deep * 0.03, 0.8, 1.5))[:, None]
    near = np.clip((2.4 - deep) / 1.6, 0, 1)  # the nearest are out of focus: wider and fainter
    half = np.maximum(0.00045 + 0.0016 * near, deep * 0.00021) * thick
    dim = 0.00045 / half * thick * (1 - 0.35 * near)
    shine = np.minimum(_light_at((a + b) / 2, eye, 0.34), 1.3) + tone * (0.016 + 0.16 * day * np.clip((a[:, 2:] - 0.7) / 2.3, 0.10, 1.0))  # near the ground less of the sky is seen through a drop
    side = np.array(cam.matrix_world.to_3x3() @ Vector((1, 0, 0)))
    wide = side * half[:, None]
    v = np.stack([q + e * wide * k for q, k in ((a, 0.5), ((a + b) / 2, 1.0), (b, 0.5)) for e in (-1, 1)], 1)
    glow = (shine * dim[:, None] * luck.uniform(0.35, 1.0, n)[:, None])[:, None, :] * np.array([0.0, 0.0, 1.0, 1.0, 0.0, 0.0])[None, :, None]
    keep = (a[:, 2] > 0.05) & (b[:, 2] > 0.02)
    v, glow, i = v[keep].reshape(-1, 3), glow[keep].reshape(-1, 3), np.arange(int(keep.sum()))[:, None] * 6
    p.add(v, np.concatenate([i + [0, 1, 3, 2], i + [2, 3, 5, 4]]), "rain", shine=glow)
    # where drops burst
    ahead = math.atan2(turned[1][0], turned[0][0])
    m, spots = int(1700 * amount), []
    out = 1.3 + (min(far, 20.0) - 1.3) * luck.random(m) ** 0.8
    across = (luck.random(m) * 2 - 1) * (out * 18 / cam.data.lens * 1.1 + 0.4)
    for f, s in zip(out, across):
        hit = _lands(eye[0] + s * math.cos(ahead) - f * math.sin(ahead), eye[1] + s * math.sin(ahead) + f * math.cos(ahead))
        if hit and hit[1] > 0.5 and hit[0].z < eye[2] + 1.0:
            spots.append((*hit[0], f))
    if spots:
        spots = np.array(spots)
        lit = np.minimum(_light_at(spots[:, :3] + (0, 0, 0.02), eye, 0.040), 0.42) + tone * (0.008 + 0.12 * day)
        up, turn12 = np.array([0.0, 0.0, 1.0]), np.arange(13) * math.tau / 12
        for (x, y, z, f), c in zip(spots, lit):
            at, r, thick = np.array([x, y, z + 0.0015]), luck.uniform(0.007, 0.021), max(0.0005, f * 0.00016)
            verts, faces, much = [], [], []

            def quad(q, w, h, k):  # a glint of water: a small lozenge that looks at the camera
                n = len(verts)
                verts.extend([q - side * w, q - up * h, q + side * w, q + up * h])
                faces.append((n, n + 1, n + 2, n + 3))
                much.extend([k] * 4)
            if f < 6.5:  # near: a ring that runs outwards, and a low crown whose spikes stand nearly upright
                d = np.stack([np.cos(turn12), np.sin(turn12), 0 * turn12], 1)
                for q in np.concatenate([at + d * r, at + d * (r + max(0.0009, thick * 1.6))]):
                    verts.append(q)
                    much.append(0.55)
                faces += [(k, k + 1, k + 14, k + 13) for k in range(12)]
                for k in range(luck.integers(4, 9)):
                    t, h = luck.uniform(0, math.tau), r * luck.uniform(0.3, 0.9)
                    q = at + np.array([math.cos(t), math.sin(t), 0]) * r * 0.75
                    quad(q + up * h * 0.5, thick, h * 0.5, 0.8)
                    if luck.random() < 0.5:
                        quad(q + up * h * luck.uniform(1.3, 2.4), thick * 1.3, thick * 1.3, 1.0)
            else:  # far: a flat glint on the ground and a drop or two over it
                quad(at, r * luck.uniform(0.6, 1.2), thick, 0.6)
                for k in range(luck.integers(0, 3)):
                    quad(at + side * luck.normal(0, r) + up * luck.uniform(0.004, 0.03), thick * 1.2, thick * 1.2, 0.8)
            p.add(np.array(verts), faces, "rain", shine=np.array(much)[:, None] * c * 1.1)
    o = _on_its_feet(p.done("Rain"))
    o.visible_shadow = o.visible_diffuse = False
    o["air"] = True
    return o


def _dot_by_dot(t, kind, a, b):
    """Two pictures put together dot by dot (ADD, MULTIPLY, DIVIDE); b may be a plain number."""
    if hasattr(scene, "compositing_node_group"):
        n = t.nodes.new("ShaderNodeMix")
        n.data_type, n.blend_type = "RGBA", kind
        by = {i.identifier: i for i in n.inputs}
        how, first, second, out = by["Factor_Float"], by["A_Color"], by["B_Color"], next(o for o in n.outputs if o.identifier == "Result_Color")
    else:
        n = t.nodes.new("CompositorNodeMixRGB")
        n.blend_type = kind
        how, first, second, out = *n.inputs[:3], n.outputs[0]
    how.default_value = 1.0
    t.links.new(a, first)
    if isinstance(b, (int, float)):
        second.default_value = (b, b, b, 1.0)
    else:
        t.links.new(b, second)
    return out


def _crisp(t, last, much, wide):
    """What every camera does to its picture before it stores it: fine edges get a little more contrast, light and dark by the same measure.
    much: 0.6 is a phone's photo. wide: how far an edge is felt, in dots of the picture."""
    size = 3 * wide
    n = t.nodes.new("CompositorNodeBlur")
    if hasattr(n, "filter_type"):
        n.filter_type = "GAUSS"
    if n.inputs["Size"].type == "VECTOR":
        n.inputs["Size"].default_value = (size, size) if len(n.inputs["Size"].default_value) == 2 else (size, size, 0)
    else:
        n.size_x = n.size_y = math.ceil(size)
        n.inputs["Size"].default_value = size / math.ceil(size)
    t.links.new(last, n.inputs["Image"])
    more = t.nodes.new("ShaderNodeGamma" if hasattr(scene, "compositing_node_group") else "CompositorNodeGamma")
    more.inputs["Gamma"].default_value = much
    t.links.new(_dot_by_dot(t, "DIVIDE", _dot_by_dot(t, "ADD", last, 0.004), _dot_by_dot(t, "ADD", n.outputs["Image"], 0.004)), more.inputs[0])
    return _dot_by_dot(t, "MULTIPLY", last, more.outputs[0])


def film(look="cinematic", bloom=0.5, exposure=0.0, grain=0.3, lens=0.4, dark_edges=0.35, tint=None, crisp=0.6, color=1.0):
    """The picture as a film camera sees it: bright lights roll off and glow, colours keep their depth, and the edges fall off a
    little. look: cinematic, neon (stronger contrast), soft or plain. crisp: 0 as rendered, 0.6 like a phone's photo, 1 hard.
    color: 0 grey, 1 as it is, 1.3 rich."""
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
        t.links.new(last, n.inputs["Image"])
        if "Strength" in n.inputs:
            last = n.outputs["Image"]
            continue
        # Blender 4.2 adds the glow of all sizes in full: it gives the glow alone here, which is then put on in the measure of the later ones
        n.glare_type, n.quality, n.threshold, n.size, n.mix = "BLOOM", "HIGH", 1.2, 8 if size > 0.5 else 7, 1
        on = new("CompositorNodeMixRGB")
        on.blend_type = "ADD"
        on.inputs[0].default_value = min(1.0, much) / max(1, int(math.log2(max(2.0, min(WIDTH, HEIGHT) * size))))
        t.links.new(last, on.inputs[1])
        t.links.new(n.outputs["Image"], on.inputs[2])
        last = on.outputs["Image"]
    if color != 1:
        n = new("CompositorNodeHueSat")
        put_in(n, Saturation=color)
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
    if crisp > 0:
        last = _crisp(t, last, crisp, max(0.7, 0.0014 * w))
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
