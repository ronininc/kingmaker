# Shops with something in them. Behind the glass there is a room: shelves full of goods, a counter with a till, lamps, a board
# with prices, and a back wall. put('shopfront', kind='books') makes one; without a kind each is another. Runs after parts.py.


def _shell(p, wide, high, deep, wall="plaster #b3a58e", floor="slabs #6f6a62"):
    """The inside of a shop: floor, ceiling and three walls."""
    p.box((0, deep, high / 2), (wide, 0.06, high), wall, edge=0.001).box((0, deep / 2, -0.02), (wide, deep, 0.05), floor, edge=0.001).box((0, deep / 2, high + 0.02), (wide, deep, 0.05), wall, edge=0.001)
    for s in (-1, 1):
        p.box((s * (wide / 2 + 0.02), deep / 2, high / 2), (0.05, deep, high), wall, edge=0.001)


def _strip_light(p, at, long, color="#fff1da", power=14, deep=False):
    """A tube lamp in its housing under a ceiling. deep: it runs away from the street."""
    x, y, z = at
    size = lambda a, b, c: (b, a, c) if deep else (a, b, c)
    p.box((x, y, z - 0.02), size(long, 0.11, 0.04), "paint #c9c9c2", edge=0.006)
    for s in (-1, 1):
        e = (0, s * (long / 2 - 0.03)) if deep else (s * (long / 2 - 0.03), 0)
        p.box((x + e[0], y + e[1], z - 0.055), size(0.03, 0.05, 0.05), "plastic #d8d5ca", edge=0.004)
    a, b = ((x, y - long / 2 + 0.04, z - 0.062), (x, y + long / 2 - 0.04, z - 0.062)) if deep else ((x - long / 2 + 0.04, y, z - 0.062), (x + long / 2 - 0.04, y, z - 0.062))
    return p.rod(a, b, 0.013, "glow %s %g" % (color, power), 8)


def _pendant(p, x, y, z, drop, tone="paint #24332f", color="#ffcf8a", power=40, r=0.16):
    """A lamp on its cord, with an enamel shade and a bulb."""
    p.rod((x, y, z), (x, y, z - drop), 0.0045, "rubber", 5).round([(0.03, 0), (0.03, -0.012), (0, -0.012)][::-1], (x, y, z), "dark", None, 12)
    p.round([(0.022, 0.03), (0.024, 0.0), (r * 0.42, -0.028), (r * 0.92, -0.095), (r, -0.125), (r * 1.02, -0.13), (r * 0.98, -0.133), (r * 0.88, -0.095), (r * 0.38, -0.036), (0.018, -0.02)], (x, y, z - drop), tone, None, 24, open=True)
    return p.round([(0, -0.052), (0.02, -0.056), (0.030, -0.085), (0.030, -0.105), (0.02, -0.128), (0, -0.135)][::-1], (x, y, z - drop), "glow %s %g" % (color, power), None, 12)


def _board(p, at, wide, high, luck, words=None, tone="paint #1d2624", ink="#d9d2bf", rows=None):
    """A board with what there is and what it costs, painted by hand."""
    x, y, z = at
    p.box((x, y, z), (wide, 0.02, high), tone, edge=0.004).frame((x, y - 0.008, z), (wide + 0.03, high + 0.03), 0.028, 0.026, "wood #4a3220")
    rows, words = rows or max(2, int(high / 0.085)), words or ["TEA", "COFFEE", "SOUP", "RICE", "NOODLES", "DUMPLINGS", "EGGS", "BREAD", "BEER", "MILK", "SODA", "PIE", "TOAST", "CURRY", "FRIED FISH", "CAKE"]
    step = (high - 0.05) / (rows + 0.6)
    _letters(p, luck.choice(["TODAY", "MENU", "PRICES"]), (x, y - 0.0115, z + high / 2 - 0.02 - step * 0.8), step * 0.95, _PAPER, "slant", wide * 0.6, tint=_dye("#c9a24a"))
    for k in range(1, rows):
        q = z + high / 2 - 0.03 - step * (k + 0.9)
        _letters(p, luck.choice(words), (x - wide * 0.44, y - 0.0115, q), step * 0.62, _PAPER, "narrow", wide * 0.55, align=-1, tint=_dye(ink))
        _letters(p, "%d.%d0" % (luck.randint(1, 14), luck.randint(0, 9)), (x + wide * 0.44, y - 0.0115, q), step * 0.62, _PAPER, "narrow", wide * 0.25, align=1, tint=_dye(ink))
    return p


_GOODS = ["#8f2f2a", "#2c4d78", "#3d6b4a", "#b98a2e", "#cfc8b4", "#5b3a26", "#23262b", "#a8582c", "#5f3a66", "#5c8f98", "#a8707e", "#c2b27a", "#77808a", "#b7b9b4"]


def _label(p, x, y, z, w, h, luck, tone=None):
    """A printed label that looks towards the street."""
    v = [(x - w / 2, y, z - h / 2), (x + w / 2, y, z - h / 2), (x + w / 2, y, z + h / 2), (x - w / 2, y, z + h / 2)]
    p.add(v, [[0, 1, 2, 3]], _PAPER, tint=_dye(tone or luck.choice(["#d6cfbb", "#c9b36a", *_GOODS])))
    a, b = w * luck.uniform(0.25, 0.42), h * luck.uniform(0.08, 0.16)
    q = z + h * luck.uniform(-0.1, 0.2)
    return p.add([(x - a, y - 0.0006, q - b), (x + a, y - 0.0006, q - b), (x + a, y - 0.0006, q + b), (x - a, y - 0.0006, q + b)], [[0, 1, 2, 3]], _PAPER, tint=_dye(luck.choice(_GOODS)))


def _shop_stock(p, x0, x1, y, z, high, deep, luck, kind=None):
    """One shelf full of goods between x0 and x1, whose front is at y. kind: snacks, cans, bottles, boxes, books, jars, radios,
    linen or pale (old boxes and lamps)."""
    kinds = ["snacks", "cans", "bottles", "boxes", "jars", "boxes"]
    fixed, q = kind, x0 + 0.01
    kind = kind or luck.choice(kinds)
    while q < x1 - 0.03:
        if fixed is None and luck.random() < 0.22:
            kind = luck.choice(kinds)
        if luck.random() < 0.05:
            q += luck.uniform(0.04, 0.12)
            continue
        tone = luck.choice(_GOODS)
        room = x1 - q
        if kind == "snacks":  # soft bags, swollen in the middle
            w, h = min(room, luck.uniform(0.11, 0.17)), min(high * 0.88, luck.uniform(0.16, 0.25))
            for k in range(luck.randint(1, 3)):
                lean, a = luck.uniform(-0.02, 0.02), y + 0.05 + k * 0.05
                p.sheet(lambda u, v: (q + w / 2 + (u - 0.5) * w * (1 - 0.10 * np.sin(v * 3.14)) + lean * v, a - 0.030 * np.sin(u * 3.14) ** 0.6 * np.sin(v * 3.14) ** 0.6, z + v * h), 6, 6, "plastic " + tone)
            _label(p, q + w / 2, y + 0.017, z + h * 0.5, w * 0.62, h * 0.42, luck)
            q += w + 0.004
        elif kind in ("cans", "jars", "bottles"):
            r = luck.uniform(0.026, 0.040)
            h = {"cans": luck.uniform(0.08, 0.13), "jars": luck.uniform(0.09, 0.15), "bottles": min(high * 0.92, luck.uniform(0.20, 0.31))}[kind]
            line = {"cans": [(r * 0.92, 0), (r, 0.004), (r, h - 0.004), (r * 0.92, h), (0, h)], "jars": [(r * 0.9, 0), (r, 0.006), (r, h * 0.76), (r * 0.82, h * 0.82), (r * 0.86, h * 0.83), (r * 0.86, h), (0, h)], "bottles": [(r * 0.9, 0), (r, 0.008), (r, h * 0.60), (r * 0.42, h * 0.78), (r * 0.40, h * 0.95), (r * 0.46, h * 0.96), (r * 0.46, h), (0, h)]}[kind]
            look = "steel" if kind == "cans" and luck.random() < 0.3 else "plastic " + (luck.choice(["#3b2512", "#1d3a24", "#7a8f86", tone]) if kind == "bottles" else tone)
            again = luck.randint(2, 6)
            for i in range(again):
                if q + 2 * r > x1:
                    break
                for k in range(luck.randint(1, 2)):
                    for up in range(1 + (kind == "cans" and high > 2.2 * h and luck.random() < 0.6)):
                        p.round(line, (q + r, y + r + 0.012 + k * (2 * r + 0.006), z + up * h), look, None, 10)
                ring = np.radians(np.linspace(-150, -30, 5))
                v = [(q + r + r * 1.012 * math.cos(t), y + r + 0.012 + r * 1.012 * math.sin(t), z + e * h) for e in (0.14, 0.52) for t in ring]
                p.add(v, [[i_, i_ + 1, i_ + 6, i_ + 5] for i_ in range(4)], _PAPER, True, tint=_dye(luck.choice(["#d6cfbb", tone, "#c9b36a"]) if i == 0 else "#cdc5ae"))
                q += 2 * r + 0.004
        elif kind == "boxes":
            w, h = min(room, luck.uniform(0.06, 0.19)), min(high * 0.92, luck.uniform(0.08, 0.27))
            again = luck.randint(1, 3)
            tone2 = luck.choice(_GOODS)
            for i in range(again):
                if q + w > x1 + 0.005:
                    break
                n = max(1, min(3, int(high * 0.92 / h)))
                for up in range(luck.randint(1, n)):
                    p.box((q + w / 2, y + deep * 0.36, z + h * (up + 0.5)), (w - 0.003, deep * 0.7, h - 0.003), "paper " + tone, (0, 0, luck.gauss(0, 1.5)), 0.002)
                    _label(p, q + w / 2, y + deep * 0.36 - deep * 0.35 - 0.004, z + h * (up + 0.55), w * 0.72, h * 0.5, luck, tone2)
                q += w + 0.004
        elif kind == "books":
            for _ in range(luck.randint(4, 16)):
                w, h = luck.uniform(0.014, 0.045), min(high * 0.94, luck.uniform(0.17, 0.27))
                if q + w > x1:
                    break
                lean = luck.uniform(-7, 7) if luck.random() < 0.10 else 0
                p.box((q + w / 2, y + 0.085, z + h / 2), (w - 0.0015, 0.16, h), "paper " + luck.choice(_GOODS), (0, lean, 0), 0.002)
                if luck.random() < 0.7:
                    _label(p, q + w / 2, y + 0.0036, z + h * 0.66, w * 0.7, h * 0.3, luck, luck.choice(["#c9b36a", "#d6cfbb", "#1d1b1c"]))
                q += w
            q += luck.choice([0, 0, 0.05])
        elif kind == "covers":  # books and records that show their front
            w, h = min(room, luck.uniform(0.13, 0.22)), min(high * 0.95, luck.uniform(0.18, 0.29))
            p.here((q + w / 2, y + 0.07, z), (-10, 0, luck.gauss(0, 3)))
            p.box((0, 0.012, h / 2), (w, 0.022, h), "paper " + tone, edge=0.002)
            two = luck.choice(["#d6cfbb", "#c9b36a", "#1d1b1c", *_GOODS])
            _label(p, 0, -0.0005, h * luck.uniform(0.35, 0.6), w * luck.uniform(0.5, 0.86), h * luck.uniform(0.25, 0.5), luck, two)
            for t in (0.86, 0.12):
                p.add([(-w * 0.4, -0.0006, h * t), (w * 0.4, -0.0006, h * t), (w * 0.4, -0.0006, h * (t + 0.07)), (-w * 0.4, -0.0006, h * (t + 0.07))], [[0, 1, 2, 3]], _PAPER, tint=_dye(two))
            p.back()
            q += w + luck.uniform(0.01, 0.05)
        elif kind == "radios":
            w, h = min(room, luck.uniform(0.24, 0.52)), min(high * 0.9, luck.uniform(0.18, 0.34))
            (_old_tv if h > 0.24 and luck.random() < 0.6 else _old_radio)(p, (q + w / 2, y + 0.10, z), w, h, luck)
            q += w + 0.02
        elif kind == "linen":
            w = min(room, luck.uniform(0.22, 0.32))
            for k in range(luck.randint(2, max(2, int(high / 0.045)))):
                p.box((q + w / 2, y + 0.13, z + 0.022 + k * 0.042), (w * luck.uniform(0.9, 1.0), 0.25, 0.038), "cloth " + luck.choice(_GOODS), (0, 0, luck.gauss(0, 2)), 0.014)
            q += w + 0.015
        else:  # pale: what an old shop has too much of
            w, h, k = min(room, luck.uniform(0.10, 0.34)), min(high * 0.92, luck.uniform(0.10, 0.36)), luck.randrange(5)
            old = luck.choice(["#b9ad8f", "#cbc1a6", "#a89a7a", "#d2cbb8", "#9c917a", "#c2b391"])
            if k == 0 and h > 0.16:
                p.round([(0.05, 0), (0.05, 0.01), (0.012, 0.03), (0.012, h * 0.45), (w * 0.42, h * 0.45), (w * 0.26, h), (w * 0.24, h), (w * 0.40, h * 0.46)], (q + w / 2, y + w / 2, z), "paper " + old, None, 18)
            elif k == 1 and w > 0.2:
                _old_radio(p, (q + w / 2, y + 0.09, z), w, h, luck, old)
            else:
                n = max(1, int(high * 0.92 / h))
                for up in range(luck.randint(1, n)):
                    e = luck.uniform(0.85, 1.0)
                    p.box((q + w / 2, y + deep * 0.34, z + h * (up + 0.5)), (w * e, deep * 0.6, h - 0.002), "paper " + old, (0, 0, luck.gauss(0, 3)), 0.003)
                    if luck.random() < 0.7:
                        _label(p, q + w / 2, y + deep * 0.04 - 0.012, z + h * (up + 0.55), w * 0.6, h * 0.4, luck, luck.choice(["#d9d2bf", "#c9bfa2", "#8f3a2c", "#3d5570"]))
            q += w + 0.006
    return p


def _old_radio(p, at, w, h, luck, tone=None):
    """A table radio: cloth in front of the speaker, a dial and two knobs."""
    x, y, z = at
    p.box((x, y, z + h / 2), (w, 0.16, h), "wood " + luck.choice(["#5b3a22", "#7a5533", "#3b2618"]) if tone is None else "plastic " + tone, edge=0.018)
    p.box((x - w * 0.18, y - 0.082, z + h * 0.52), (w * 0.52, 0.006, h * 0.72), "cloth #a08c62", edge=0.003)
    for i in range(6):
        p.box((x - w * 0.18, y - 0.087, z + h * (0.24 + i * 0.112)), (w * 0.50, 0.004, 0.005), "wood #3b2618", None, 0.001)
    p.box((x + w * 0.29, y - 0.083, z + h * 0.70), (w * 0.28, 0.005, h * 0.24), "glow #ffcf7a 1.2" if luck.random() < 0.4 else "paper #c9b98a", edge=0.002)
    for i in (-1, 1):
        p.round([(0.017, 0), (0.017, 0.012), (0.013, 0.016), (0, 0.016)], (x + w * (0.29 + 0.07 * i), y - 0.080, z + h * 0.32), "plastic #2a221b", _F, 12)
    return p


def _old_tv(p, at, w, h, luck, on=None):
    """A television with a picture tube; some of them are on."""
    x, y, z = at
    p.box((x, y + 0.02, z + h / 2), (w, 0.22, h), luck.choice(["plastic #2b2a28", "wood #5b3a22", "plastic #8f8b7f", "plastic #1e2126"]), edge=0.012)
    p.frame((x - w * 0.10, y - 0.092, z + h * 0.52), (w * 0.74, h * 0.82), 0.018, 0.012, "plastic #191918")
    on = luck.random() < 0.45 if on is None else on
    look = "screen %s %s 1.6" % (luck.choice(["#9fc6d8", "#c8d8b0", "#d8c0a0"]), luck.choice(["#3b5a78", "#4a3b5a", "#2f5a4c"])) if on else "gloss #20262a"
    p.sheet(lambda u, v: (x - w * 0.10 + (u - 0.5) * w * 0.70, y - 0.094 - 0.022 * np.sin(u * 3.14) * np.sin(v * 3.14), z + h * 0.52 + (v - 0.5) * h * 0.78), 8, 8, look)
    for i in range(2):
        p.round([(0.013, 0), (0.013, 0.012), (0, 0.014)], (x + w * 0.385, y - 0.09, z + h * (0.78 - i * 0.2)), "steel", _F, 10)
    for i in range(5):
        p.box((x + w * 0.385, y - 0.091, z + h * (0.18 + i * 0.05)), (w * 0.12, 0.004, 0.004), "black", None, 0.001)
    if luck.random() < 0.5:
        for s in (-1, 1):
            p.rod((x, y + 0.04, z + h), (x + s * 0.12, y + 0.05, z + h + 0.24), 0.0022, "steel", 5)
    return p


def _rack(p, x, y, z, wide, rows, step, luck, kind=None, deep=0.34, look="paint #b9b7ae", back="paint #a9a598", lit=None):
    """Shelves on two sides and a back, full of goods, with price strips on their edges. y: where its front is."""
    high = rows * step + 0.05
    p.box((x, y + deep + 0.01, z + high / 2), (wide, 0.02, high), back, None, 0.002)
    for s in (-1, 1):
        p.box((x + s * (wide / 2 + 0.012), y + deep / 2, z + high / 2), (0.024, deep, high), look, edge=0.004)
    for r in range(rows):
        a = z + 0.05 + r * step
        p.box((x, y + deep / 2, a - 0.012), (wide, deep, 0.022), look, edge=0.004).box((x, y - 0.004, a - 0.012), (wide, 0.006, 0.030), "plastic #cfcab8", None, 0.002)
        for k in range(int(wide / 0.22)):
            if luck.random() < 0.8:
                q = x - wide / 2 + 0.11 + k * 0.22 + luck.uniform(-0.04, 0.04)
                p.add([(q - 0.022, y - 0.0082, a - 0.024), (q + 0.022, y - 0.0082, a - 0.024), (q + 0.022, y - 0.0082, a), (q - 0.022, y - 0.0082, a)], [[0, 1, 2, 3]], _PAPER, tint=_dye(luck.choice(["#d6cfbb", "#c9a83a", "#b8493a"])))
        _shop_stock(p, x - wide / 2 + 0.01, x + wide / 2 - 0.01, y + 0.02, a, step - 0.05, deep, luck, kind if kind != "mixed" else None)
    if lit:
        p.box((x, y - 0.02, z + high + 0.02), (wide, 0.10, 0.05), look, edge=0.005).box((x, y - 0.03, z + high - 0.008), (wide - 0.06, 0.03, 0.008), "glow %s 10" % lit, None, 0.002)
    return p


def _shelf_along(p, side, wide, y0, y1, rows, step, luck, kind=None, deep=0.32, look="paint #b9b7ae", back="paint #a9a598"):
    """The same along a side wall. From the street one sees mostly these, because one looks along the fronts. side: 1 is right."""
    p.here((side * wide / 2, (y0 + y1) / 2, 0), (0, 0, -side * 90))
    _rack(p, 0, -deep, 0, y1 - y0, rows, step, luck, kind, deep, look, back)
    return p.back()


def _counter(p, x, y, wide, luck, look="wood #6b4a2e", high=0.95, till=True):
    """A counter with a till, a bell, a pile of papers and small things to take along."""
    p.box((x, y + 0.25, high / 2), (wide, 0.5, high), look, edge=0.008).box((x, y + 0.24, high + 0.02), (wide + 0.06, 0.6, 0.04), luck.choice(["wood #8a6238", "zinc", "gloss #5b5a55"]), edge=0.010)
    n = max(1, round(wide / 0.45))
    for i in range(n):
        p.frame((x - wide / 2 + wide * (i + 0.5) / n, y - 0.004, high * 0.52), (wide / n - 0.05, high * 0.78), 0.05, 0.016, look)
    t = high + 0.04
    if till:
        q = x + wide * luck.choice([-0.22, 0.22])
        p.box((q, y + 0.28, t + 0.06), (0.34, 0.36, 0.12), "plastic #2b2c2e", edge=0.012).box((q, y + 0.30, t + 0.17), (0.28, 0.20, 0.12), "plastic #3a3b3e", (-24, 0, 0), 0.010).box((q, y + 0.36, t + 0.28), (0.20, 0.05, 0.10), "plastic #2b2c2e", edge=0.006).box((q, y + 0.333, t + 0.28), (0.15, 0.004, 0.05), "glow #7dffb0 2")
        for i in range(12):
            p.box((q - 0.09 + i % 4 * 0.06, y + 0.215 + i // 4 * 0.035, t + 0.205 + i // 4 * 0.016), (0.04, 0.024, 0.012), "plastic #cfcab8", (-24, 0, 0), 0.003)
    for i in range(int(wide / 0.30)):
        q, k = x - wide / 2 + 0.15 + i * 0.30 + luck.uniform(-0.05, 0.05), luck.randrange(5)
        if k == 0:
            _shop_stock(p, q - 0.08, q + 0.08, y + 0.06, t, 0.16, 0.12, luck, "jars")
        elif k == 1:
            p.round([(0.06, 0), (0.07, 0.01), (0.07, 0.15), (0.055, 0.17), (0.055, 0.19), (0, 0.19)], (q, y + 0.14, t), "glass #cfd6d2 0.9", None, 16)
            for _ in range(9):
                p.box((q + luck.uniform(-0.035, 0.035), y + 0.14 + luck.uniform(-0.035, 0.035), t + luck.uniform(0.02, 0.11)), (0.022, 0.022, 0.022), "plastic " + luck.choice(_GOODS), (luck.uniform(0, 90), 0, luck.uniform(0, 90)), 0.006)
        elif k == 2:
            for j in range(luck.randint(3, 7)):
                p.box((q, y + 0.16, t + 0.004 + j * 0.006), (0.20, 0.28, 0.005), "paper #c9c2b0", (0, 0, luck.gauss(0, 4)), 0.001)
    return p


def _fridge(p, x, y, wide, high, luck, color="#e6f4ff"):
    """A cold cabinet with glass doors, lit inside. y: where its front is."""
    p.box((x, y + 0.55, high / 2), (wide, 0.04, high), "paint #d5d8d8").box((x, y + 0.28, 0.06), (wide, 0.56, 0.12), "dark").box((x, y + 0.28, high - 0.09), (wide, 0.56, 0.18), "paint #c5c9ca", edge=0.01)
    for s in (-1, 1):
        p.box((x + s * (wide / 2 - 0.015), y + 0.28, high / 2), (0.03, 0.56, high), "paint #d5d8d8", edge=0.006)
    rows = max(3, int((high - 0.4) / 0.33))
    for r in range(rows):
        z = 0.16 + r * (high - 0.40) / rows
        p.box((x, y + 0.30, z - 0.006), (wide - 0.06, 0.42, 0.010), "zinc")
        _shop_stock(p, x - wide / 2 + 0.05, x + wide / 2 - 0.05, y + 0.12, z, (high - 0.40) / rows - 0.03, 0.34, luck, luck.choice(["bottles", "cans", "bottles", "jars"]))
    n = max(1, round(wide / 0.62))
    for i in range(n):
        q, w = x - wide / 2 + wide * (i + 0.5) / n, wide / n
        p.frame((q, y, 0.12 + (high - 0.30) / 2), (w - 0.006, high - 0.30), 0.045, 0.035, "dark").box((q, y + 0.004, 0.12 + (high - 0.30) / 2), (w - 0.09, 0.006, high - 0.38), "glass #dbe6e6 0.88", None, 0.001).rod((q + w * 0.38, y - 0.045, high * 0.42), (q + w * 0.38, y - 0.045, high * 0.62), 0.010, "steel", 6)
        p.rod((q - w / 2 + 0.05, y + 0.05, 0.2), (q - w / 2 + 0.05, y + 0.05, high - 0.26), 0.010, "glow %s 12" % color, 6)
    return p.lamp((x, y + 0.10, high * 0.55), 26, color, wide * 0.9, high * 0.7, (x, y + 0.6, high * 0.5))


def _washer(p, x, y, luck, tone="paint #cfd2d0"):
    """A washing machine with its round door. y: where its front is."""
    p.box((x, y + 0.33, 0.45), (0.64, 0.66, 0.90), tone, edge=0.014).box((x, y - 0.005, 0.79), (0.58, 0.02, 0.15), "plastic #b9bdbd", edge=0.006)
    p.round([(0.235, 0), (0.235, 0.03), (0.21, 0.045), (0.175, 0.045), (0.165, 0.02)], (x, y, 0.42), "steel", _F, 32, open=True).round([(0.168, 0.0), (0.12, 0.045), (0.0, 0.06)], (x, y + 0.004, 0.42), "glass #b6c4c6 0.75", _F, 28).round([(0.20, 0), (0.20, 0.004), (0, 0.004)], (x, y + 0.05, 0.42), "black", _F, 24)
    for _ in range(5):
        p.box((x + luck.uniform(-0.09, 0.09), y + 0.03, 0.33 + luck.uniform(0, 0.09)), (0.12, 0.04, 0.07), "cloth " + luck.choice(_GOODS), (luck.uniform(-40, 40), luck.uniform(-40, 40), 0), 0.02)
    for i in range(3):
        p.round([(0.022, 0), (0.022, 0.014), (0, 0.016)], (x - 0.18 + i * 0.09, y - 0.016, 0.80), "plastic #2b2c2e", _F, 12)
    return p.box((x + 0.17, y - 0.017, 0.80), (0.12, 0.004, 0.045), "glow #ff8a3a 2.5" if luck.random() < 0.6 else "black", None, 0.001)


def _chair(p, x, y, turn, luck, tone="cloth #6d2a26"):
    """A barber's chair."""
    p.here((x, y, 0), (0, 0, turn))
    p.round([(0.26, 0), (0.26, 0.02), (0.06, 0.05), (0.05, 0.38), (0.10, 0.40), (0, 0.40)], (0, 0, 0), "steel", None, 24).box((0, 0, 0.47), (0.52, 0.50, 0.13), tone, edge=0.045).box((0, 0.24, 0.80), (0.48, 0.11, 0.58), tone, (-10, 0, 0), 0.045).box((0, 0.31, 1.16), (0.26, 0.09, 0.14), tone, (-10, 0, 0), 0.035)
    for s in (-1, 1):
        p.box((s * 0.30, -0.02, 0.66), (0.07, 0.42, 0.05), tone, edge=0.02).rod((s * 0.30, 0.12, 0.42), (s * 0.30, 0.12, 0.64), 0.014, "steel")
    p.box((0, -0.42, 0.20), (0.34, 0.16, 0.025), "steel", (18, 0, 0))
    return p.back()


def _room_of_shop(p, kind, wide, high, deep, luck, color):
    """What stands in the room behind the glass. kind: grocery, electronics, books, laundry, barber, medicine, clothes or pale."""
    w, bright = wide - 0.10, color
    walls = {"grocery": ("paint #b9b4a2", "tiled #a9a8a0"), "electronics": ("paint #5c4a38", "slabs #54514c"), "books": ("wood #5f4128", "wood #6b4a2e"), "laundry": ("tiled #a9bcbc", "tiled #8f9692"), "barber": ("tiled #b9b8ae", "tiled #4a4a48"), "medicine": ("paint #c2cbc6", "tiled #b5b5ae"), "clothes": ("plaster #a89a88", "wood #7a5533"), "pale": ("plaster #a3947a", "wood #5a4330")}[kind]
    _shell(p, wide, high, deep, *walls)
    back = deep - 0.05
    if kind == "grocery":
        side = luck.choice([-1, 1])
        _fridge(p, side * (w / 2 - w * 0.22), back - 0.58, w * 0.42, min(2.1, high - 0.5), luck)
        _rack(p, -side * w * 0.22, back - 0.36, 0, w * 0.50, 5, 0.38, luck, None, lit=bright)
        _rack(p, side * w * 0.05, deep * 0.42, 0, w * 0.46, 3, 0.36, luck, None, 0.40)
        _counter(p, -side * w * 0.30, deep * 0.50, w * 0.32, luck, "paint #8f8a7c")
        _board(p, (side * w * 0.10, back - 0.10, high - 0.36), w * 0.5, 0.42, luck, rows=4)
        for s in (-1, 1):
            _shelf_along(p, s, w, deep * 0.14, deep * (0.46 if s == -side else 0.74), 5, 0.38, luck)
    elif kind == "electronics":
        for i in range(2):
            _rack(p, (i - 0.5) * w * 0.49, back - 0.42, 0, w * 0.46, 4, 0.50, luck, "radios", 0.38, "dark", "paint #3a4048", bright)
        for s in (-1, 1):
            _shelf_along(p, s, w, deep * 0.12, deep * 0.80, 4, 0.48, luck, "radios", 0.34, "wood #5a3d26", "wood #4a321f")
        _counter(p, w * 0.30, deep * 0.55, w * 0.3, luck)
    elif kind == "books":
        for i in range(2):
            _rack(p, (i - 0.5) * w * 0.49, back - 0.30, 0, w * 0.46, 7, 0.33, luck, "books", 0.26, "wood #5a3d26", "wood #3e2a19")
        for s in (-1, 1):
            _shelf_along(p, s, w, deep * 0.12, deep * 0.80, 7, 0.33, luck, "books", 0.26, "wood #5a3d26", "wood #3e2a19")
        p.box((0, deep * 0.42, 0.40), (w * 0.44, 0.62, 0.80), "wood #6b4a2e", edge=0.01)
        for i in range(int(w * 0.44 / 0.17)):
            for j in range(3):
                for k in range(luck.randint(1, 5)):
                    p.box((-w * 0.22 + 0.10 + i * 0.17, deep * 0.42 - 0.2 + j * 0.2, 0.812 + k * 0.024), (0.13, 0.18, 0.022), "paper " + luck.choice(_GOODS), (0, 0, luck.gauss(0, 5)), 0.002)
    elif kind == "laundry":
        n = max(2, int(w / 0.68))
        for i in range(n):
            x = -w / 2 + w * (i + 0.5) / n
            _washer(p, x, back - 0.68, luck)
            p.here((x, back - 0.62, 0.95))
            _washer(p, 0, 0, luck, "paint #c2c8ca")
            p.back()
        s = luck.choice([-1, 1])
        _side_of_laundry(p, s, w, 0.35, deep - 0.75, high, luck)
        _side_to_wait(p, -s, w, 0.35, deep - 0.75, high, luck)
        for s in (-1, 1):
            _side_wall(p, s, w, 0.02, 0.34)
            _papers_on(p, [(0.0, 1.62, 0.21, 0.297), (0.01, 1.25, 0.21, 0.297)], luck, 0.4)
            p.back()
        p.box((0, deep * 0.36, 0.42), (w * 0.44, 0.36, 0.04), "wood #8a6238", edge=0.01)
        for s in (-1, 1):
            p.box((s * w * 0.19, deep * 0.36, 0.20), (0.04, 0.32, 0.40), "steel")
        for _ in range(2):
            x = luck.uniform(-0.17, 0.17) * w
            p.round([(0.14, 0), (0.19, 0.24), (0.20, 0.24), (0.15, 0)], (x, deep * 0.36, 0.44), "plastic " + luck.choice(["#4f7f94", "#b5553e", "#c9c5b4"]), None, 18)
            for _ in range(6):
                p.box((x + luck.uniform(-0.08, 0.08), deep * 0.36 + luck.uniform(-0.08, 0.08), 0.64 + luck.uniform(0, 0.08)), (0.16, 0.10, 0.06), "cloth " + luck.choice(_GOODS), (luck.uniform(-30, 30), luck.uniform(-30, 30), luck.uniform(0, 90)), 0.025)
        _board(p, (0, back - 0.02, high - 0.34), w * 0.42, 0.34, luck, ["WASH", "DRY", "SOAP", "IRON", "QUICK WASH"], "paint #2d4a56", rows=3)
    elif kind == "barber":
        n = max(1, int(w / 1.2))
        for i in range(n):
            x = -w / 2 + w * (i + 0.5) / n
            p.box((x, back - 0.02, 1.50), (0.80, 0.02, 1.0), "mirror", edge=0.004).frame((x, back - 0.03, 1.50), (0.86, 1.06), 0.04, 0.04, "wood #4a3220").box((x, back - 0.16, 0.92), (0.96, 0.30, 0.04), "gloss #cfccc2", edge=0.01)
            _shop_stock(p, x - 0.42, x + 0.42, back - 0.26, 0.94, 0.24, 0.16, luck, "jars")
            for s in (-1, 1):
                p.round([(0, 0), (0.035, 0.02), (0.045, 0.05), (0.035, 0.08), (0, 0.095)], (x + s * 0.47, back - 0.08, 1.78), "glow #fff0d0 9", None, 14)
            _chair(p, x, deep * 0.52, 180 + luck.uniform(-20, 20), luck, luck.choice(["cloth #6d2a26", "cloth #25384a", "cloth #2b2b2c"]))
        for s in (-1, 1):
            _side_of_barber(p, s, w, 0.30, deep - 0.35, high, luck)
    elif kind == "medicine":
        for i in range(2):
            _rack(p, (i - 0.5) * w * 0.49, back - 0.30, 0.0, w * 0.46, 7, 0.29, luck, luck.choice(["boxes", "jars", "boxes"]), 0.24, "paint #ccd2ce", "paint #b9c2bd", bright)
        for s in (-1, 1):
            _shelf_along(p, s, w, deep * 0.14, deep * 0.80, 6, 0.31, luck, luck.choice(["boxes", "jars", "bottles"]), 0.22, "paint #ccd2ce", "paint #b9c2bd")
        _counter(p, 0, deep * 0.52, w * 0.60, luck, "paint #b9c2bd")
        for a, b in ((0.40, 0.13), (0.13, 0.40)):
            p.box((0, back - 0.40, high - 0.34), (a, 0.05, b), "glow #4dff9a 5", None, 0.004)
    elif kind == "clothes":
        for s in (-1, 1):
            for lvl in (0.98, 1.95):
                x0, x1 = (s * w * 0.46, s * w * 0.06)
                p.rod((x0, back - 0.32, lvl), (x1, back - 0.32, lvl), 0.013, "steel")
                for i in range(int(w * 0.4 / 0.055)):
                    x, t, l = min(x0, x1) + 0.03 + i * 0.055, "cloth " + luck.choice(_GOODS), luck.uniform(0.55, 0.85)
                    p.sheet(lambda u, v: (x + 0.018 * np.sin(v * 5 + i) + 0.012 * np.sin(u * 9 + i), back - 0.32 + (u - 0.5) * 0.44 * (0.45 + 0.55 * np.minimum(1, v * 6)), lvl - 0.05 - v * l), 6, 7, t)
            _side_of_clothes(p, s, w, 0.42, deep - 0.75, high, luck)
        for s in (-1, 1):  # two busts with a waistcoat
            x = s * w * 0.24
            p.round([(0.15, 0), (0.15, 0.015), (0.014, 0.03), (0.014, 1.0), (0, 1.0)], (x, deep * 0.30, 0), "steel", None, 18)
            p.round([(0.17, 0.92), (0.15, 1.10), (0.16, 1.28), (0.20, 1.40), (0.13, 1.48), (0.055, 1.52), (0.05, 1.60), (0, 1.60)], (x, deep * 0.30, 0), "cloth " + luck.choice(_GOODS), None, 22)
    else:
        for i in range(2):
            _rack(p, (i - 0.5) * w * 0.49, back - 0.34, 0, w * 0.46, 5, 0.44, luck, "pale", 0.32, "wood #6b4f33", "wood #4f3a26")
        for s in (-1, 1):  # piled up to the ceiling
            _shelf_along(p, s, w, 0.42, deep * 0.84, max(4, int((high - 0.5) / 0.42)), 0.42, luck, "pale", 0.36, "wood #6b4f33", "wood #5d4630")
            for _ in range(int(deep * 3)):
                a, b, c = luck.uniform(0.22, 0.44), luck.uniform(0.22, 0.40), luck.uniform(0.16, 0.36)
                x, y, z = s * (w / 2 - 0.40 - a / 2 - luck.uniform(0, 0.12)), luck.uniform(0.5, deep * 0.85), 0.0
                for _ in range(luck.randint(1, 4)):
                    p.box((x, y, z + c / 2), (a, b, c - 0.002), "paper " + luck.choice(["#b9ad8f", "#cbc1a6", "#a89a7a", "#8f7d5c", "#c2b391"]), (0, 0, luck.gauss(0, 6)), 0.004)
                    z += c
        _counter(p, 0, deep * 0.62, w * 0.4, luck)
    for x in (-w * 0.25, w * 0.25) if w > 2.0 else (0,):
        if kind in ("books", "clothes", "pale", "barber"):
            for y in (deep * 0.28, deep * 0.62):
                _pendant(p, x, y, high, luck.uniform(0.35, 0.6), luck.choice(["paint #24332f", "paint #7a2f2a", "paint #c9c2b0"]), bright)
        else:
            _strip_light(p, (x, deep * 0.45, high), deep * 0.72, bright, 14, True)


_SHOWN = {"grocery": ("boxes", "cans", "bottles", "snacks"), "electronics": ("radios",), "books": ("covers",), "medicine": ("bottles", "jars", "boxes"), "clothes": ("linen", "boxes"), "pale": ("pale", "radios", "pale")}


def _shown(p, kind, x, w, sill, luck):
    """What a shop puts right behind its glass, on two steps under a cloth."""
    if kind not in _SHOWN:
        return
    cloth = "cloth " + luck.choice(["#6d2f2a", "#c2b79a", "#2f4038", "#8a7a5c", "#3a3f4c"])
    for k, (y, up) in enumerate(((0.13, 0.05), (0.40, 0.24))):
        p.box((x, y + 0.14, (sill + up) / 2), (w, 0.28, sill + up), cloth, edge=0.006)
        _shop_stock(p, x - w / 2 + 0.02, x + w / 2 - 0.02, y + 0.02, sill + up, 0.34 + 0.10 * k, 0.24, luck, luck.choice(_SHOWN[kind]))
    for _ in range(luck.choice([0, 1, 1, 2])):  # and small cards with a price
        q = x + luck.uniform(-0.4, 0.4) * w
        p.box((q, 0.115, sill + 0.095), (0.09, 0.004, 0.06), "paper " + luck.choice(["#d9cfae", "#c9a83a", "#cfc8b6"]), (-12, 0, luck.gauss(0, 6)), 0.001)
        _letters(p, "%d.%d0" % (luck.randint(2, 48), luck.randint(0, 9)), (q, 0.1115, sill + 0.095), 0.034, "paper #8a2a20", "heavy", 0.08)


def _barber_pole(p, x, z):
    """Red, white and blue bands that wind around a glass tube beside the door."""
    p.here((x, -0.13, z))
    for s in (0, 1):
        p.round([(0.0, -0.05), (0.04, -0.045), (0.062, -0.02), (0.066, 0.02), (0.058, 0.03)] if s == 0 else [(0.058, 0.58), (0.066, 0.59), (0.062, 0.63), (0.05, 0.66), (0.03, 0.68), (0.022, 0.71), (0, 0.72)], (0, 0, 0), "chrome", None, 24)
        p.box((0, 0.07, 0.02 + s * 0.57), (0.05, 0.13, 0.03), "chrome", edge=0.006)
    n, m = 24, 26
    a, h = np.meshgrid(np.arange(n + 1) * math.tau / n, np.linspace(0.03, 0.58, m + 1))
    v = np.stack([0.048 * np.cos(a), 0.048 * np.sin(a), h], 2).reshape(-1, 3)
    for k, look in enumerate(("glow #ff4a3a 1.3", "glow #fff4e6 1.6", "glow #4a7aff 1.3", "glow #fff4e6 1.6")):
        f = [[j * (n + 1) + i, j * (n + 1) + i + 1, (j + 1) * (n + 1) + i + 1, (j + 1) * (n + 1) + i] for j in range(m) for i in range(n) if ((i + j) // 3) % 4 == k]
        p.add(v, f, look, True)
    p.round([(0.054, 0.03), (0.054, 0.58)], (0, 0, 0), "glass #dfe6e6 0.92", None, 24, open=True)
    return p.back()


def _front_of_shop(p, wide, high, luck, frame, glass="#c4d6d4", sill=0.45, panes=None, kind=""):
    """The front: a wall to the knee, panes in frames, small ones above them, and a door that was opened a thousand times."""
    n = panes or max(2, round(wide / 1.05))
    door, bay, head = luck.choice([0, n - 1]), wide / n, high - 0.62
    p.box((0, 0.04, high - 0.10), (wide, 0.14, 0.20), frame, edge=0.010).box((0, 0.03, head), (wide, 0.12, 0.07), frame, edge=0.008)
    for i in range(n + 1):
        p.box((min(max(-wide / 2 + i * bay, -wide / 2 + 0.03), wide / 2 - 0.03), 0.04, (high - 0.2) / 2), (0.065, 0.12, high - 0.2), frame, edge=0.008)
    for i in range(n):
        x, w = -wide / 2 + bay * (i + 0.5), bay - 0.065
        p.box((x, 0.05, (head + high - 0.2) / 2 + 0.017), (w, 0.007, high - 0.2 - head - 0.035), "glass " + glass, (luck.gauss(0, 0.3), 0, luck.gauss(0, 0.3)), 0.001)
        if i == door:
            h = head - 0.05
            p.frame((x, 0.055, h / 2 + 0.01), (w - 0.02, h), 0.085, 0.045, frame).box((x, 0.055, 0.17), (w - 0.18, 0.04, 0.24), frame, edge=0.006).box((x, 0.029, 0.17), (w - 0.20, 0.004, 0.20), "steel", None, 0.001)
            p.box((x, 0.055, h * 0.55 + 0.05), (w - 0.19, 0.007, h * 0.82), "glass " + glass, (0, 0, luck.gauss(0, 0.4)), 0.001)
            s = 1 if door == 0 else -1
            q = x + s * (w / 2 - 0.055)
            p.rod((q, -0.030, 0.86), (q, -0.030, 1.22), 0.011, "steel", 8).bent([(q, 0.03, 0.88), (q, -0.030, 0.88)], 0.008, "steel", 6).bent([(q, 0.03, 1.20), (q, -0.030, 1.20)], 0.008, "steel", 6).box((q, 0.030, 0.74), (0.036, 0.006, 0.09), "steel", edge=0.002)
            p.box((x - s * w * 0.24, 0.018, h - 0.06), (0.24, 0.045, 0.055), "zinc", edge=0.008)
            p.here((x, 0.049, 1.42), (0, luck.gauss(0, 1.5), 0))
            two = luck.choice([("sign #a3332a", "sign #e4dcc6"), ("sign #d8d0ba", "sign #a3332a")])
            p.box((0, 0, 0), (0.24, 0.004, 0.13), two[0], edge=0.001)
            _letters(p, "OPEN", (0, -0.0026, 0.018), 0.052, two[1], "heavy", 0.2)
            _small_print(p, _FLAT_SIDE, -0.09, 0.09, -0.05, -0.018, 0.012, _dye("#d9d2bf"), luck, 0.0028, 0.0)
            p.back()
        else:
            p.box((x, 0.055, sill / 2), (w, 0.10, sill), frame, edge=0.008).frame((x, 0.0, sill / 2 + 0.01), (w - 0.07, sill - 0.10), 0.045, 0.022, frame).box((x, -0.012, sill + 0.012), (w + 0.03, 0.20, 0.035), frame, edge=0.010)
            p.box((x, 0.05, (sill + 0.03 + head - 0.035) / 2), (w, 0.008, head - sill - 0.065), "glass " + glass, (luck.gauss(0, 0.25), 0, luck.gauss(0, 0.25)), 0.001)
            _shown(p, kind, x, w - 0.02, sill, luck)
            for k in range(luck.choice([0, 1, 1, 2, 3])):  # flyers on the glass, near its edges and never in the middle
                a, b = luck.choice([(0.21, 0.297), (0.148, 0.21), (0.297, 0.42)])
                q = x + luck.choice([-1, 1]) * (w / 2 - a / 2 - luck.uniform(0.02, 0.07))
                p.here((q, 0.0445, sill + 0.06 + b / 2 + luck.uniform(0, 0.4) + k * 0.32), (0, luck.gauss(0, 1.5), 0))
                _flyer(p, a, b, luck, 0.35)
                p.back()
    if kind == "barber":
        _barber_pole(p, (-wide / 2 + bay) if door == 0 else (wide / 2 - bay), 1.25)
    return p


class _Flat:
    """A sheet that is not bent at all."""
    def bend(self, x, z, up=0.0, more=0.0):
        return np.stack([np.asarray(x, float), 0 * np.asarray(x, float) - up, np.asarray(z, float)], 1)


_FLAT_SIDE = _Flat()
_SHOPS = ["grocery", "electronics", "books", "laundry", "barber", "medicine", "clothes"]


@_part("shopfront", "shop", "store", "shop window", "convenience store")
def _shopfront(p, wide=3.2, high=2.9, color=None, power=150, deep=3.0, kind=None, frame=None):
    """A shop with its room. kind: grocery, electronics, books, laundry, barber, medicine, clothes or pale (an old one)."""
    luck = p.chance
    kind = kind or luck.choice(_SHOPS)
    if kind != "pale" and kind not in _SHOPS:
        raise ValueError("shopfront knows the kinds pale, %s, not %r" % (", ".join(_SHOPS), kind))
    color = color or {"grocery": "#f4f6e6", "electronics": "#dcecff", "books": "#ffd9a0", "laundry": "#e2f4ff", "barber": "#ffe6c0", "medicine": "#eafff4", "clothes": "#ffe0b8", "pale": "#ffd28a"}[kind]
    _room_of_shop(p, kind, wide, high, deep, luck, color)
    _front_of_shop(p, wide, high, luck, frame or luck.choice(["dark", "paint #6d2f2a", "paint #2f4540", "paint #3a4652", "paint #8a857a", "wood #5a3d26"]), kind=kind)
    p.lamp((0, deep * 0.45, high - 0.12), power, color, wide * 0.8, deep * 0.6, (0, deep * 0.45, 0)).lamp((0, 0.30, high * 0.62), power * 0.5, color, wide * 0.8, high * 0.6, (0, 3.0, 1.0)).lamp((0, 0.02, high * 0.55), power * 0.42, color, wide * 0.8, high * 0.5, (0, -3, 0.0))


def _garment(p, at, turn, luck, wide=0.44, long=None, tone=None):
    """Something to wear on its hanger: sloping shoulders, sleeves that hang down, and folds. at: where the hanger holds."""
    x, y, z = at
    long, look, f = long or luck.uniform(0.62, 0.92), "cloth " + (tone or luck.choice(_GOODS)), luck.uniform(0, 9)
    p.here((x, y, z), (0, 0, turn + luck.gauss(0, 5)))
    p.tube([(-wide * 0.40, 0, -0.125), (0, 0, -0.045), (wide * 0.40, 0, -0.125)], 0.004, "wood #8a6238", 6).tube([(0, 0, -0.045), (0, 0, -0.01), (0.012, 0, 0.012), (0, 0, 0.022), (-0.012, 0, 0.010)], 0.0018, "steel", 5)
    for s in (-1, 1):  # front and back
        def side(u, v):
            a = u - 0.5
            slope = 0.045 + 0.32 * np.abs(a) ** 1.25 * wide
            w = wide * (1.0 - 0.10 * np.sin(np.pi * np.clip(v * 1.4, 0, 1)))
            puff = 0.026 * np.cos(np.pi * a) ** 0.5 + 0.012 * np.sin(u * 17 + f + v * 2.0) * v + 0.006 * np.sin(u * 31 + f * 2) * v
            return a * w, s * (0.006 + puff), -slope - v * (long - slope)
        p.sheet(side, 14, 9, look)
        p.sheet(lambda u, v: (s * (wide * 0.47 + 0.03 + 0.055 * v + 0.045 * np.cos(u * math.tau)), 0.030 * np.sin(u * math.tau) + 0.008 * np.sin(v * 9 + f), -0.135 - v * min(0.55, long * 0.75) - 0.03 * np.cos(u * math.tau)), 10, 6, look)
    return p.back()


def _clothes_rail(p, x0, x1, y, z, luck, look="steel", step=0.062, across=True):
    """A rail along x full of clothes, seen from their sides, with a gap here and there."""
    p.rod((x0, y, z), (x1, y, z), 0.013, look, 10)
    q = x0 + 0.05
    while q < x1 - 0.05:
        _garment(p, (q, y, z), 90 if across else 0, luck, luck.uniform(0.40, 0.48))
        q += step * luck.choice([0.8, 1.0, 1.0, 1.2, 2.6])
    return p


def _side_wall(p, side, wide, y0, y1):
    """The present place becomes a side wall between y0 and y1: x runs along it, its middle is 0, and the room is at -y."""
    return p.here((side * wide / 2, (y0 + y1) / 2, 0), (0, 0, -side * 90))


def _papers_on(p, spots, luck, old=0.5):
    """Sheets on a wall at (x, z, w, h)."""
    for x, z, w, h in spots:
        p.here((x, -0.004, z), (0, luck.gauss(0, 1.2), 0))
        _flyer(p, w, h, luck, old, luck.choice([0.0, 0.0, 0.3]))
        p.back()
    return p


def _side_of_clothes(p, side, w, y0, y1, high, luck):
    """Rails with shirts and coats in two rows, a shelf with folded things and bags over them."""
    _side_wall(p, side, w, y0, y1)
    l = y1 - y0
    for z in (1.02, 1.98):
        _clothes_rail(p, -l / 2 + 0.04, l / 2 - 0.04, -0.27, z, luck)
        for x in (-l / 2 + 0.05, l / 2 - 0.05):
            p.bent([(x, 0, z + 0.03), (x, -0.27, z + 0.03), (x, -0.27, z)], 0.010, "steel", 8, 0.04)
    p.box((0, -0.17, 2.14), (l, 0.34, 0.025), "wood #7a5533", edge=0.004)
    _shop_stock(p, -l / 2 + 0.03, l / 2 - 0.03, -0.32, 2.155, min(0.42, high - 2.25), 0.28, luck, "linen")
    return p.back()


def _side_of_barber(p, side, w, y0, y1, high, luck):
    """A long mirror with bulbs over a marble shelf, bottles, towels, and pictures of haircuts."""
    _side_wall(p, side, w, y0, y1)
    l = y1 - y0
    n = max(1, round(l / 0.95))
    for i in range(n):
        x = -l / 2 + l * (i + 0.5) / n
        p.box((x, -0.012, 1.46), (l / n - 0.20, 0.012, 0.98), "mirror", edge=0.003).frame((x, -0.02, 1.46), (l / n - 0.14, 1.04), 0.045, 0.035, "wood #4a3220")
        p.box((x, -0.15, 0.88), (l / n - 0.06, 0.30, 0.035), "gloss #b9b4a8", edge=0.008).box((x, -0.14, 0.62), (l / n - 0.12, 0.26, 0.48), "wood #5a3d26", edge=0.006)
        for k in range(2):
            p.frame((x + (k - 0.5) * (l / n - 0.14) / 2, -0.272, 0.62), ((l / n - 0.16) / 2, 0.44), 0.035, 0.012, "wood #5a3d26").rod((x + (k - 0.5) * 0.12, -0.29, 0.70), (x + (k - 0.5) * 0.12, -0.29, 0.62), 0.006, "copper", 6)
        _shop_stock(p, x - l / n / 2 + 0.08, x + l / n / 2 - 0.08, -0.26, 0.90, 0.24, 0.16, luck, "jars")
        for s in (-1, 1):
            q = (x + s * (l / n / 2 - 0.04), -0.09, 1.74)
            p.round([(0.028, 0), (0.034, 0.012), (0.020, 0.030), (0, 0.032)], (q[0], 0, 1.74), "copper", _F, 14).round([(0, 0), (0.030, 0.014), (0.042, 0.046), (0.034, 0.078), (0, 0.092)], (q[0], q[1] - 0.012, 1.70), "jar #ffd9a8 12", None, 16)
    _papers_on(p, [(-l / 2 + 0.18 + i * 0.36, 2.20 + 0.03 * (i % 2), 0.26, 0.34) for i in range(int((l - 0.1) / 0.36))], luck, 0.3)
    for x in np.arange(-l / 2 + 0.2, l / 2 - 0.1, 0.55):  # towels on hooks under the shelf
        p.sheet(lambda u, v: (x + (u - 0.5) * 0.15, -0.302 - 0.012 * np.sin(u * 13 + x * 9) * v, 0.84 - v * 0.34), 9, 5, "cloth " + luck.choice(["#c9c4b4", "#8fa3a8", "#b98a80"]))
    return p.back()


def _side_of_laundry(p, side, w, y0, y1, high, luck):
    """Dryers over each other with round doors, a slot for coins on each, rules, and a rail with forgotten things."""
    _side_wall(p, side, w, y0, y1)
    l = y1 - y0
    n = max(1, int(l / 0.74))
    for i in range(n):
        x = -l / 2 + 0.37 + i * 0.74
        for z in (0.06, 0.98):
            p.box((x, -0.30, z + 0.45), (0.72, 0.60, 0.90), "paint #b9bfbd", edge=0.010).round([(0.255, 0), (0.255, 0.028), (0.225, 0.045), (0.190, 0.040), (0.180, 0.012)], (x, -0.60, z + 0.47), "steel", _F, 34, open=True)
            p.round([(0.185, 0.0), (0.12, 0.030), (0, 0.042)], (x, -0.602, z + 0.47), "glass #b6c4c6 0.8", _F, 28).round([(0.21, 0), (0.21, 0.003), (0, 0.003)], (x, -0.590, z + 0.47), "black", _F, 24)
            for _ in range(5):
                p.box((x + luck.uniform(-0.09, 0.09), -0.605, z + 0.36 + luck.uniform(0, 0.12)), (0.13, 0.03, 0.08), "cloth " + luck.choice(_GOODS), (0, luck.uniform(-60, 60), 0), 0.014)
            p.box((x + 0.24, -0.608, z + 0.82), (0.15, 0.016, 0.10), "steel", edge=0.004).box((x + 0.24, -0.618, z + 0.835), (0.05, 0.004, 0.006), "black", None, 0.001).box((x - 0.10, -0.603, z + 0.82), (0.30, 0.004, 0.07), "sign #2d5a78", edge=0.001)
            _letters(p, luck.choice(["DRY 10", "HOT", "WARM", "DRY 20"]), (x - 0.10, -0.6055, z + 0.82), 0.040, "sign", "heavy", 0.26)
            p.round([(0.006, 0), (0.006, 0.004), (0, 0.005)], (x + 0.20, -0.616, z + 0.79), "glow %s 6" % luck.choice(["#ff5a2a", "#5aff9a"]), _F, 8)
    _papers_on(p, [(-l / 2 + 0.25 + i * 0.42, 2.18, 0.30, 0.26) for i in range(int(l / 0.42))], luck, 0.4)
    return p.back()


def _side_to_wait(p, side, w, y0, y1, high, luck):
    """A bench along the wall with bags on it, hooks with coats, soap on a shelf, a clock, notices and a machine for soap."""
    _side_wall(p, side, w, y0, y1)
    l = y1 - y0
    for k in range(3):
        p.box((0, -0.12 - k * 0.11, 0.45), (l - 0.1, 0.095, 0.03), "wood #8a6238", edge=0.006)
    for x in (-l / 2 + 0.2, l / 2 - 0.2):
        p.bent([(x, -0.06, 0.0), (x, -0.06, 0.43), (x, -0.38, 0.43), (x, -0.38, 0.0)], 0.014, "dark", 8)
    for _ in range(3):
        x, r = luck.uniform(-0.4, 0.4) * l, luck.uniform(0.11, 0.17)
        p.sheet(lambda u, v: (x + r * 1.3 * np.cos(u * math.tau) * np.sin(np.pi * (0.04 + 0.92 * v)) ** 0.5 * (1 + 0.08 * np.sin(u * 19 + x * 9)), -0.22 + r * 0.8 * np.sin(u * math.tau) * np.sin(np.pi * (0.04 + 0.92 * v)) ** 0.5 * (1 + 0.08 * np.sin(u * 13)), 0.47 + r * 1.9 * v + 0.012 * np.sin(u * 11 + v * 9)), 26, 14, "cloth " + luck.choice(_GOODS))
    p.box((0, -0.10, 1.62), (l * 0.62, 0.18, 0.022), "wood #7a5533", edge=0.004)
    _shop_stock(p, -l * 0.30, l * 0.30, -0.17, 1.632, 0.30, 0.14, luck, "bottles")
    p.box((0, -0.012, 1.34), (l * 0.9, 0.022, 0.07), "wood #6b4a2e", edge=0.004)
    for x in np.arange(-l * 0.42, l * 0.42, 0.2):
        p.tube([(x, -0.02, 1.33), (x, -0.07, 1.325), (x, -0.08, 1.36)], 0.006, "copper", 6)
        if luck.random() < 0.55:
            _garment(p, (x, -0.10, 1.31), 0, luck, 0.40, luck.uniform(0.55, 0.8))
    p.round([(0.15, 0), (0.155, 0.01), (0.155, 0.030), (0.145, 0.036), (0.143, 0.026), (0, 0.026)], (l * 0.34, 0, 2.18), "plastic #2b2c2e", _F, 34).round([(0.142, 0.027), (0, 0.0275)], (l * 0.34, 0, 2.18), "paper #cfcab8", _F, 34)
    for a, r, t in ((luck.uniform(0, 6.28), 0.07, 0.008), (luck.uniform(0, 6.28), 0.11, 0.005)):
        p.rod((l * 0.34, -0.030, 2.18), (l * 0.34 + r * math.sin(a), -0.030, 2.18 + r * math.cos(a)), t / 2, "plastic #17181a", 5)
    _papers_on(p, [(-l * 0.36 + i * 0.40, 2.12 + luck.uniform(-0.05, 0.05), luck.choice([0.21, 0.297]), 0.36) for i in range(max(1, int(l * 0.6 / 0.4)))], luck, 0.4)
    return p.back()


def _bowl(p, at, luck, full=True, r=0.085):
    """A bowl of noodles: broth, noodles, an egg, greens, a leaf, and sticks across its rim."""
    x, y, z = at
    p.round([(r * 0.42, 0), (r * 0.46, 0.012), (r * 0.80, 0.036), (r, 0.074), (r * 1.01, 0.078), (r * 0.96, 0.077), (r * 0.76, 0.038), (0, 0.026)], at, "gloss " + luck.choice(["#8f2a26", "#c9c2b0", "#23324a", "#2a2624"]), None, 26)
    if not full:
        return p
    p.round([(r * 0.90, 0.062), (0, 0.0625)], at, "gloss #7a4a1c", None, 24, open=True)
    for i in range(9):
        a, d = luck.uniform(0, 6.28), luck.uniform(0.1, 0.5) * r
        p.tube([(x + d * math.cos(a + t * 1.1) * (1 + 0.3 * math.sin(t * 3)), y + d * math.sin(a + t * 1.1), z + 0.064 + 0.006 * math.sin(t * 2 + i)) for t in np.linspace(0, 4, 9)], 0.0024, "plastic #d9b76a", 5)
    a = luck.uniform(0, 6.28)
    for k in (0, 0.9):
        q = (x + r * 0.48 * math.cos(a + k), y + r * 0.48 * math.sin(a + k), z + 0.066)
        p.round([(0.019, 0), (0.018, 0.006), (0, 0.007)], q, "plastic #e0d9c6", None, 14).round([(0.009, 0.0065), (0, 0.0095)], q, "plastic #c97a1c", None, 10)
    for _ in range(10):
        q = a + 3.1 + luck.gauss(0, 0.4)
        d = r * luck.uniform(0.25, 0.75)
        p.box((x + d * math.cos(q), y + d * math.sin(q), z + 0.069), (0.012, 0.005, 0.003), "paint #4d7a34", (luck.uniform(-20, 20), 0, luck.uniform(0, 180)), 0.001)
    b = luck.uniform(-0.5, 0.5)
    for s in (0, 0.012):
        p.rod((x - 0.11 * math.cos(b), y - 0.11 * math.sin(b) + s, z + 0.082), (x + 0.12 * math.cos(b + 0.06), y + 0.12 * math.sin(b + 0.06) + s, z + 0.082), 0.0032, "wood #5a2a1c", 6)
    return p


def _strips(p, x0, x1, y, z, luck, high=0.40):
    """What there is to eat, each on its own strip of paper or wood, hanging in a row."""
    q, what = x0, ["ラーメン", "餃子", "味噌", "塩", "酒", "麺", "天ぷら", "焼肉", "寿司", "カレー", "丼", "茶", "ビール", "唐揚げ"]
    while q < x1 - 0.06:
        w, tilt = luck.uniform(0.085, 0.115), luck.gauss(0, 2.2)
        tone, ink = luck.choice([("#cdbf98", "#1d1a18"), ("#d6cdb4", "#1d1a18"), ("#b9853f", "#1d1310"), ("#d6cdb4", "#8f2620")])
        p.here((q + w / 2, y - luck.uniform(0, 0.006), z), (luck.gauss(0, 3), tilt, 0))
        p.sheet(lambda u, v: ((u - 0.5) * w, -0.004 * np.sin(v * 3 + q * 9) * v, -v * high), 2, 6, "paper " + tone)
        words = luck.choice(what)[:4]
        for i, one in enumerate(words):
            p.text(one, (0, -0.007, -high + 0.27 - i * 0.058), 0.046, "paper " + ink, 0.0006)
        p.text("%d" % luck.choice([380, 450, 520, 680, 750, 880]), (0, -0.007, -high + 0.032), 0.022, "paper #8f2620", 0.0006)
        p.back()
        q += w + luck.uniform(0.008, 0.03)
    return p


@_part("noodle bar", "ramen bar", "bar", "eatery", "restaurant", "izakaya")
def _noodles(p, wide=3.2, high=2.9, color="#ffb060", power=170, deep=2.6):
    """An open kitchen behind a counter: bowls, sauces, strips with dishes and prices, bottles, pots that steam, lamps, and
    short curtains that hang in the opening."""
    luck = p.chance
    w = wide - 0.10
    _shell(p, wide, high, deep, "tiled " + luck.choice(["#a39a86", "#8c9a92", "#a88f7c"]), "slabs #4e4943")
    # a frame of dark wood around the opening
    dark = luck.choice(["wood #3a2616", "wood #4f321d", "wood #2e2620"])
    p.box((0, 0.02, high - 0.11), (wide, 0.16, 0.22), dark, edge=0.010)
    for s in (-1, 1):
        p.box((s * (wide / 2 - 0.05), 0.02, high / 2), (0.10, 0.16, high), dark, edge=0.010)
        p.box((s * (wide / 2 - 0.02), deep * 0.5, 0.55), (0.03, deep, 1.10), dark, edge=0.004)  # boards along the side walls
    # the counter: boards in front, a plank worn round at its edge, and a step up where the cook puts the bowls
    top = 1.04
    n = max(4, int(w / 0.135))
    for i in range(n):
        p.box((-w / 2 + w * (i + 0.5) / n, 0.235 + luck.uniform(0, 0.004), 0.50), (w / n - 0.008, 0.024, 0.98), "wood " + luck.choice(["#5f3d23", "#573822", "#674427"]), edge=0.004)
    p.box((0, 0.25, 0.045), (w, 0.05, 0.09), "zinc", edge=0.004).box((0, 0.20, top - 0.022), (w, 0.44, 0.045), "wood #8a5a34", edge=0.014).box((0, 0.54, 0.62), (w, 0.24, 1.24), "wood #4a3020", edge=0.006).box((0, 0.54, 1.255), (w, 0.27, 0.030), "wood #96683c", edge=0.010).rod((-w / 2, 0.06, 0.22), (w / 2, 0.06, 0.22), 0.016, "copper", 10)
    for x in np.arange(-w / 2 + 0.3, w / 2, 0.8):
        p.bent([(x, 0.23, 0.22), (x, 0.06, 0.22)], 0.010, "copper", 6)
    x = -w / 2 + 0.16
    while x < w / 2 - 0.10:  # on the plank
        k = luck.random()
        if k < 0.42:
            _bowl(p, (x, 0.13 + luck.uniform(-0.03, 0.03), top), luck, luck.random() < 0.75)
        elif k < 0.58:  # sticks in a pot
            p.round([(0.034, 0), (0.036, 0.004), (0.036, 0.105), (0.032, 0.105), (0.032, 0.01)], (x, 0.28, top), "wood #4a2a1a", None, 16, open=True)
            for j in range(14):
                a = j * 2.4
                p.rod((x + 0.014 * math.cos(a), 0.28 + 0.014 * math.sin(a), top + 0.01), (x + 0.036 * math.cos(a * 1.3), 0.28 + 0.036 * math.sin(a * 1.3), top + 0.205 + 0.01 * math.sin(j)), 0.0030, "wood #c29a62", 5)
        elif k < 0.72:
            p.round([(0.033, 0), (0.040, 0.13), (0.037, 0.13), (0.031, 0.008), (0, 0.008)], (x, 0.15, top), "glass #d8c79a 0.8", None, 18).round([(0.0305, 0.009), (0.0365, 0.10), (0, 0.101)], (x, 0.15, top), "gloss #b9832a", None, 18)
        elif k < 0.86:  # sauces on a small tray
            p.box((x, 0.28, top + 0.006), (0.17, 0.10, 0.010), "wood #3a2418", edge=0.003)
            for j, tone in enumerate(("#2a120c", "#8f2620", "#b98a2e")):
                q = x - 0.052 + j * 0.052
                p.round([(0.020, 0), (0.023, 0.006), (0.023, 0.070), (0.010, 0.092), (0.010, 0.104), (0.013, 0.106), (0.013, 0.120), (0, 0.122)], (q, 0.28, top + 0.011), "gloss " + tone, None, 14)
        else:
            p.box((x, 0.26, top + 0.055), (0.13, 0.09, 0.11), "steel", edge=0.008).box((x, 0.213, top + 0.06), (0.07, 0.008, 0.035), "paper #c9c4b6", edge=0.002)
        x += luck.uniform(0.19, 0.33)
    x = -w / 2 + 0.14
    while x < w / 2 - 0.12:  # on the step: stacks of bowls, bottles, a cat that waves
        k = luck.random()
        if k < 0.45:
            for j in range(luck.randint(3, 8)):
                p.round([(0.034, 0), (0.038, 0.010), (0.066, 0.034), (0.080, 0.066), (0.077, 0.066), (0.060, 0.034), (0, 0.022)], (x, 0.54, 1.27 + j * 0.019), "gloss " + luck.choice(["#c9c2b0", "#c9c2b0", "#8f2a26", "#23324a"]), None, 22)
        elif k < 0.85:
            _shop_stock(p, x - 0.09, x + 0.09, 0.48, 1.27, 0.30, 0.12, luck, "bottles")
        else:
            _lucky_cat(p, (x, 0.53, 1.27), luck)
        x += luck.uniform(0.20, 0.30)
    # over the counter: a beam with the strips, and lamps
    p.box((0, 0.50, 2.32), (w, 0.05, 0.10), dark, edge=0.006)
    _strips(p, -w / 2 + 0.06, w / 2 - 0.06, 0.465, 2.29, luck)
    # the kitchen: stove, pots, hood, tools, shelves with bowls
    p.box((0, deep - 0.38, 0.44), (w, 0.66, 0.88), "steel", edge=0.008).box((0, deep - 0.38, 0.895), (w, 0.70, 0.03), "steel", edge=0.006)
    for i in range(max(2, int(w / 0.62))):
        x = -w / 2 + 0.36 + i * 0.62
        p.box((x, deep - 0.715, 0.50), (0.56, 0.012, 0.52), "steel", edge=0.004).rod((x - 0.2, deep - 0.745, 0.70), (x + 0.2, deep - 0.745, 0.70), 0.009, "steel", 6)
        for j in range(2):
            p.round([(0.020, 0), (0.024, 0.006), (0.020, 0.024), (0, 0.026)], (x - 0.1 + j * 0.2, deep - 0.722, 0.83), "plastic #1c1d1f", _F, 12)
        r, h = luck.uniform(0.15, 0.21), luck.uniform(0.20, 0.40)
        p.hoop((x, deep - 0.42, 0.915), 0.11, 0.010, "glow #4a8cff 3", "z", 20, 5).round([(r * 0.9, 0), (r, 0.02), (r, h), (r + 0.012, h + 0.004), (r + 0.012, h + 0.010), (r - 0.010, h + 0.006), (r - 0.010, h - 0.05), (0, h - 0.05)], (x, deep - 0.42, 0.93), "steel", None, 30)
        for s in (-1, 1):
            p.tube([(x + s * r, deep - 0.46, 0.93 + h * 0.78), (x + s * (r + 0.045), deep - 0.46, 0.93 + h * 0.78), (x + s * (r + 0.045), deep - 0.38, 0.93 + h * 0.78), (x + s * r, deep - 0.38, 0.93 + h * 0.78)], 0.008, "steel", 6)
        if luck.random() < 0.6:
            p.rod((x + 0.05, deep - 0.45, 0.93 + h * 0.3), (x + r + 0.12, deep - 0.55, 0.93 + h + 0.22), 0.008, "steel", 6)
    z = 2.02
    p.add([(-w / 2, deep - 0.80, z), (w / 2, deep - 0.80, z), (w / 2, deep - 0.80, z + 0.10), (-w / 2, deep - 0.80, z + 0.10), (-w / 2, deep - 0.35, z + 0.52), (w / 2, deep - 0.35, z + 0.52)], [[0, 1, 2, 3], [3, 2, 5, 4]], "steel").rod((-w / 2 + 0.1, deep - 0.60, z - 0.04), (w / 2 - 0.1, deep - 0.60, z - 0.04), 0.010, "steel", 8).rod((-w * 0.3, deep - 0.55, z + 0.02), (w * 0.3, deep - 0.55, z + 0.02), 0.013, "glow #fff1da 14", 8)
    for i in range(int(w / 0.17)):  # ladles, sieves and pans on the rail
        x, h = -w / 2 + 0.16 + i * 0.17 + luck.uniform(-0.03, 0.03), luck.uniform(0.22, 0.34)
        if luck.random() < 0.8:
            p.rod((x, deep - 0.60, z - 0.04), (x, deep - 0.60, z - 0.04 - h), 0.0045, "steel", 5)
            if luck.random() < 0.5:
                p.round([(0.052, 0), (0.045, -0.026), (0.022, -0.042), (0, -0.045)][::-1], (x, deep - 0.60, z - 0.04 - h), "steel", None, 18, open=True)
            else:
                p.round([(0.075, 0), (0.080, 0.022), (0.077, 0.022), (0, 0.003)], (x, deep - 0.585, z - 0.12 - h), "dark", _F, 22)
    for i in range(2):  # shelves on the back wall, seen under the hood
        a = 1.38 + i * 0.32
        p.box((0, deep - 0.17, a), (w - 0.1, 0.26, 0.022), "steel", edge=0.003)
        _shop_stock(p, -w / 2 + 0.1, w / 2 - 0.1, deep - 0.28, a + 0.012, 0.28, 0.2, luck, luck.choice(["bottles", "jars", "cans"]))
    for s in (-1, 1):  # side walls: a shelf of bottles, a fridge or crates below, paper on the wall
        _side_wall(p, s, w, 0.75, deep - 0.75)
        l = deep - 1.5
        for z in (1.50, 1.86):
            p.box((0, -0.11, z), (l, 0.20, 0.022), "wood #6b4427", edge=0.004)
            _shop_stock(p, -l / 2 + 0.02, l / 2 - 0.02, -0.19, z + 0.012, 0.30, 0.15, luck, "bottles")
        p.back()
        _side_wall(p, s, w, 0.05, 0.72)
        _papers_on(p, [(-0.17, 1.92, 0.26, 0.36), (0.16, 1.80, 0.24, 0.34), (-0.15, 1.46, 0.24, 0.32), (0.17, 1.38, 0.22, 0.30)], luck, 0.6)
        p.back()
    # short curtains, each with a letter, dirty at their lower edge
    cloth, letters = luck.choice(["#1f2f4a", "#6d2226", "#28443a", "#3a2a22"]), luck.choice(["味自慢の店", "ラーメン屋", "中華そば屋", "居酒屋おか"])
    gap, m, drop = w / 5, 5, luck.uniform(0.34, 0.44)
    z = high - 0.25
    p.rod((-w / 2, -0.075, z + 0.012), (w / 2, -0.075, z + 0.012), 0.014, "wood #6b4a2e", 10)
    for i in range(m):
        x0, f, blow = -w / 2 + i * gap + 0.012, luck.uniform(0, 6), luck.uniform(-0.03, 0.05)
        wide_ = gap - 0.024
        hang = lambda x, zz, up=0.0, more=0.0: np.stack([np.asarray(x, float), -0.080 - 0.022 * np.sin((np.asarray(x) - x0) * 21 + f) * (z - np.asarray(zz)) / drop * 1.3 - blow * ((z - np.asarray(zz)) / drop) ** 2 - np.asarray(up), np.asarray(zz, float)], 1)
        u, v = np.meshgrid(np.linspace(0, 1, 19), np.linspace(0, 1, 11))
        u, v = u.ravel(), v.ravel()
        k = (np.arange(10)[:, None] * 19 + np.arange(18)).ravel()
        low = 1 + 0.02 * _wild(np.stack([u * 5 + i * 3, v * 0], 1), 1.0, 2, 4)
        p.add(hang(x0 + u * wide_, z - v * drop * low), np.stack([k, k + 1, k + 20, k + 19], 1), "cloth " + cloth, True, soot=np.clip(0.45 * (v - 0.55) + 0.25 * _wild(np.stack([u * 3 + i, v * 2], 1), 1.0, 2, 6), 0, 0.7))
        p.text(letters[i], (x0 + wide_ / 2, 0, z - drop * 0.50), min(wide_ * 0.52, drop * 0.55), "glow #cdbf9e 0.30", 0.0, bend=lambda x, zz, up: hang(x, zz, 0.004))
        for s in (0.12, 0.5, 0.88):
            p.tube([(x0 + s * wide_, -0.062, z + 0.026), (x0 + s * wide_, -0.092, z + 0.018), (x0 + s * wide_, -0.082, z - 0.012)], 0.006, "cloth " + cloth, 5)
    # lamps over the counter; steam comes from steam()
    m = max(2, round(w / 0.95))
    for i in range(m):
        _pendant(p, -w / 2 + w * (i + 0.5) / m, 0.24, high, luck.uniform(0.60, 0.68), luck.choice(["paint #24332f", "paint #7a2f2a", "paint #24332f"]), "#ffcf8a", 34, 0.15)
        p.lamp((-w / 2 + w * (i + 0.5) / m, 0.24, high - 0.86), power * 0.36 / m, color, 0.06)
    p.lamp((0, deep * 0.62, high - 0.08), power * 0.50, "#ffd9a8", w * 0.8, deep * 0.4, (0, deep * 0.6, 0)).lamp((0, 0.05, 1.75), power * 0.42, color, w * 0.8, 0.9, (0, -3, 0.2)).lamp((0, 0.62, 1.9), power * 0.16, color, w * 0.8, 0.4, (0, deep, 1.2))
    if luck.random() < 0.7:
        for s in (-1, 1):
            p.here((s * (wide / 2 - 0.12), -0.24, high - 0.06))
            _KIT["lantern"](p, None, luck.choice(["#ff3b1f", "#ff5a26"]), 0.46, 9)
            p.back()
    for i in range(max(1, int(w / 0.72))):
        x = -w / 2 + 0.40 + i * (w - 0.8) / max(1, int(w / 0.72) - 1)
        p.here((x + luck.uniform(-0.07, 0.07), -0.30 + luck.uniform(-0.06, 0.04), 0), (0, 0, luck.uniform(0, 90)))
        _KIT["stool"](p, luck.choice(["#7a2422", "#7a2422", "#22262b"]), 0.70)
        p.back()


def _lucky_cat(p, at, luck):
    """The cat that waves for luck, out of glazed clay."""
    p.here(at)
    white, gold = "gloss " + luck.choice(["#cfc8b8", "#b98a2e"]), "gloss #b98a2e"
    p.round([(0.0, 0), (0.052, 0.002), (0.058, 0.030), (0.050, 0.075), (0.036, 0.100), (0, 0.105)], (0, 0, 0), white, None, 22).round([(0, 0), (0.030, 0.008), (0.046, 0.034), (0.042, 0.062), (0.020, 0.078), (0, 0.080)], (0, -0.004, 0.092), white, None, 22)
    for s in (-1, 1):
        p.round([(0.015, 0), (0.008, 0.018), (0, 0.028)], (s * 0.026, -0.002, 0.155), white, (0, s * 18, 0), 10).round([(0.005, 0), (0.0045, 0.002), (0, 0.003)], (s * 0.016, -0.045, 0.134), "plastic #17181a", _F, 10)
    p.tube([(0.040, -0.016, 0.075), (0.056, -0.034, 0.105), (0.054, -0.036, 0.165)], [0.014, 0.012, 0.014], white, 10).round([(0.015, 0), (0.015, 0.003), (0, 0.004)], (-0.004, -0.054, 0.050), gold, _F, 16).hoop((0, -0.004, 0.096), 0.034, 0.004, "plastic #a3262a", "z", 18, 5)
    return p.back()


@_part("entrance", "doorway", "lobby", "alcove")
def _entrance(p, wide=2.2, high=2.9, color="#e2f2ff", power=45, deep=2.6):
    """The way up to the flats: worn stairs with a handrail, letter boxes, bells, notices, and a tube lamp that has seen better days."""
    luck, side = p.chance, p.chance.choice([-1, 1])
    w = wide - 0.10
    low = "tiled " + luck.choice(["#7d8b8a", "#8a7f6c", "#6c7c74"])
    _shell(p, wide, high, deep, "plaster #8f897a", "slabs #57544f")
    for s in (-1, 1):  # tiles up to the shoulder, with a dark row on top
        p.box((s * (w / 2 + 0.005), deep / 2, 0.72), (0.03, deep, 1.44), low, edge=0.002).box((s * (w / 2 - 0.004), deep / 2, 1.455), (0.036, deep, 0.04), "gloss #2f3a38", edge=0.004)
    p.frame((0, 0.0, high / 2), (wide + 0.02, high), 0.10, 0.16, "paint " + luck.choice(["#3b4142", "#4a3a30", "#2f4440"]))
    # stairs that go up at the back, on one side; a door on the other
    sw = w * 0.52
    x = side * (w / 2 - sw / 2)
    for i in range(9):
        y = deep * 0.34 + i * 0.27
        p.box((x, y + 0.135, 0.09 + i * 0.172), (sw, 0.29, 0.18), "concrete #77726a", edge=0.012).box((x, y + 0.004, 0.172 + i * 0.172), (sw - 0.04, 0.035, 0.014), "copper #8a7440", edge=0.003)
    p.box((x, deep * 0.34 + 9 * 0.27 + 0.4, 1.6), (sw, 0.05, 3.2), "plaster #6f6a5e", None, 0.001)
    for q in (x - side * (sw / 2 - 0.02),):
        p.bent([(q, deep * 0.32, 0.0), (q, deep * 0.32, 0.92), (q, deep * 0.34 + 2.0, 0.92 + 1.27)], 0.018, "steel", 10, 0.06)
        for i in range(6):
            y = deep * 0.34 + 0.13 + i * 0.27
            p.rod((q, y, 0.18 + i * 0.172), (q, y, 0.98 + i * 0.172), 0.008, "steel", 6)
    p.here((-side * (w / 2 - 0.50), deep - 0.06, 0.02))
    _KIT["door"](p)
    p.back()
    _side_wall(p, -side, w, 0.20, deep - 0.20)  # letter boxes, one of them stuffed
    n = 5
    for i in range(4):
        for k in range(n):
            a, z = -0.62 + k * 0.235, 1.02 + i * 0.175
            look = "paint #7d8584" if luck.random() < 0.8 else "steel"
            p.box((a, -0.075, z), (0.228, 0.15, 0.168), look, edge=0.004).box((a, -0.152, z), (0.205, 0.006, 0.145), look, (0, luck.gauss(0, 0.4), 0), 0.003).box((a, -0.157, z + 0.040), (0.145, 0.004, 0.018), "black", None, 0.001).box((a, -0.158, z - 0.005), (0.075, 0.003, 0.024), "paper #cfc8b4", None, 0.0005).round([(0.008, 0), (0.008, 0.005), (0, 0.006)], (a + 0.075, -0.155, z - 0.045), "steel", _F, 10)
            if luck.random() < 0.35:
                p.box((a + luck.uniform(-0.03, 0.03), -0.185, z + 0.045), (0.11, 0.09, 0.010), "paper " + luck.choice(["#cfc8b4", "#a8453a", "#b9a45a"]), (luck.uniform(8, 25), 0, luck.uniform(-8, 8)), 0.002)
    _papers_on(p, [(0.72, 1.62, 0.28, 0.38), (0.74, 1.20, 0.21, 0.297), (0.98, 1.42, 0.18, 0.25)], luck, 0.7)
    p.back()
    _side_wall(p, side, w, 0.0, 0.8)  # bells with names, a camera's eye, a small lamp
    p.box((-0.05, -0.016, 1.38), (0.17, 0.030, 0.36), "steel", edge=0.006).box((-0.05, -0.0325, 1.495), (0.10, 0.004, 0.055), "glow #ffd9a0 1.4", None, 0.001)
    for i in range(10):
        a, z = -0.095 + i % 2 * 0.09, 1.43 - i // 2 * 0.040
        p.round([(0.008, 0), (0.008, 0.005), (0, 0.006)], (a, -0.031, z), "plastic #cfcab8", _F, 10).box((a + 0.032, -0.0318, z), (0.040, 0.002, 0.014), "paper", None, 0.0004)
    _papers_on(p, [(0.22, 1.72, 0.21, 0.297)], luck, 0.5)
    p.back()
    # a mat, an umbrella stand, parcels
    p.box((-side * 0.1, 0.32, 0.012), (w * 0.62, 0.46, 0.016), "rubber #2a2826", (0, 0, luck.gauss(0, 2)), 0.006)
    q = (-side * (w / 2 - 0.16), 0.30, 0.0)
    p.round([(0.10, 0), (0.105, 0.01), (0.105, 0.40), (0.098, 0.40), (0.095, 0.02), (0, 0.02)], q, "paint #5a4a3a", None, 22)
    for i in range(3):
        a = i * 2.2 + luck.random()
        p.tube([(q[0] + 0.03 * math.cos(a), q[1] + 0.03 * math.sin(a), 0.03), (q[0] + 0.07 * math.cos(a), q[1] + 0.07 * math.sin(a), 0.62)], [0.010, 0.026], "cloth " + luck.choice(["#1d2430", "#6d2226", "#2f4a3a"]), 8).tube([(q[0] + 0.07 * math.cos(a), q[1] + 0.07 * math.sin(a), 0.62), (q[0] + 0.075 * math.cos(a), q[1] + 0.075 * math.sin(a), 0.80), (q[0] + 0.10 * math.cos(a), q[1] + 0.10 * math.sin(a), 0.85), (q[0] + 0.13 * math.cos(a), q[1] + 0.13 * math.sin(a), 0.81)], 0.007, "wood #5a3d26", 6)
    _strip_light(p, (0, deep * 0.36, high), deep * 0.55, color, 16, True)
    p.lamp((0, deep * 0.36, high - 0.12), power, color, 0.12, deep * 0.5, (0, deep * 0.36, 0)).lamp((x, deep * 0.9, high + 0.1), power * 0.5, "#ffd9a0", 0.3, 0.3, (x, deep * 0.9, 0))
