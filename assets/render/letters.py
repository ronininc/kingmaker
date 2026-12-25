# Letters the way a sign painter makes them: every letter is a few strokes of a pen, and the pen decides how they look. A flat
# broad one gives block letters, a slanted one with small feet gives roman capitals, a thin one joins them into handwriting, a
# glass tube bent along the strokes is neon, and a spray can on a wall is a tag. Runs after kit.py, in the same space.


def _arc(x, y, rx, ry, a, b):
    """Part of an oval from one angle to another, in degrees; 0 is right and 90 is up."""
    t = np.radians(np.linspace(a, b, max(4, int(abs(b - a) / 15) + 1)))
    return list(zip(x + rx * np.cos(t), y + ry * np.sin(t)))


_STEM = [(0, 0), (0, 1)]
_PEN = {  # how wide each letter is and its strokes, for letters that are 1 high
    " ": (0.30, []), "A": (0.74, [[(0, 0), (0.37, 1), (0.74, 0)], [(0.13, 0.33), (0.61, 0.33)]]),
    "B": (0.58, [_STEM, [(0, 1), (0.30, 1), *_arc(0.30, 0.765, 0.235, 0.235, 90, -90), (0, 0.53)], [(0, 0.53), (0.32, 0.53), *_arc(0.32, 0.265, 0.26, 0.265, 90, -90), (0, 0)]]),
    "C": (0.72, [_arc(0.42, 0.5, 0.42, 0.5, 46, 314)]), "D": (0.68, [_STEM, [(0, 1), (0.24, 1), *_arc(0.24, 0.5, 0.44, 0.5, 90, -90), (0, 0)]]),
    "E": (0.52, [_STEM, [(0, 1), (0.52, 1)], [(0, 0.52), (0.44, 0.52)], [(0, 0), (0.52, 0)]]), "F": (0.50, [_STEM, [(0, 1), (0.50, 1)], [(0, 0.51), (0.42, 0.51)]]),
    "G": (0.76, [[*_arc(0.42, 0.5, 0.42, 0.5, 46, 318), (0.76, 0.17), (0.76, 0.46), (0.46, 0.46)]]), "H": (0.64, [_STEM, [(0.64, 0), (0.64, 1)], [(0, 0.52), (0.64, 0.52)]]),
    "I": (0.0, [_STEM]), "J": (0.42, [[(0.42, 1), *_arc(0.20, 0.25, 0.22, 0.25, 0, -165)]]), "K": (0.62, [_STEM, [(0.58, 1), (0, 0.40)], [(0.20, 0.60), (0.62, 0)]]),
    "L": (0.50, [[(0, 1), (0, 0), (0.50, 0)]]), "M": (0.80, [[(0, 0), (0, 1), (0.40, 0.25), (0.80, 1), (0.80, 0)]]), "N": (0.66, [[(0, 0), (0, 1), (0.66, 0), (0.66, 1)]]),
    "O": (0.84, [_arc(0.42, 0.5, 0.42, 0.5, 90, 450)]), "P": (0.56, [_STEM, [(0, 1), (0.30, 1), *_arc(0.30, 0.74, 0.26, 0.26, 90, -90), (0, 0.48)]]),
    "Q": (0.84, [_arc(0.42, 0.5, 0.42, 0.5, 90, 450), [(0.50, 0.28), (0.86, -0.08)]]),
    "R": (0.60, [_STEM, [(0, 1), (0.30, 1), *_arc(0.30, 0.75, 0.25, 0.25, 90, -90), (0, 0.50)], [(0.27, 0.50), (0.60, 0)]]),
    "S": (0.60, [[*_arc(0.30, 0.755, 0.26, 0.245, 38, 262), *_arc(0.30, 0.255, 0.30, 0.255, 80, -142)]]), "T": (0.64, [[(0, 1), (0.64, 1)], [(0.32, 1), (0.32, 0)]]),
    "U": (0.64, [[(0, 1), *_arc(0.32, 0.32, 0.32, 0.32, 180, 360), (0.64, 1)]]), "V": (0.72, [[(0, 1), (0.36, 0), (0.72, 1)]]), "W": (1.0, [[(0, 1), (0.26, 0), (0.50, 0.82), (0.74, 0), (1.0, 1)]]),
    "X": (0.64, [[(0, 1), (0.64, 0)], [(0.64, 1), (0, 0)]]), "Y": (0.68, [[(0, 1), (0.34, 0.47), (0.68, 1)], [(0.34, 0.47), (0.34, 0)]]), "Z": (0.60, [[(0, 1), (0.58, 1), (0, 0), (0.60, 0)]]),
    "0": (0.62, [_arc(0.31, 0.5, 0.31, 0.5, 90, 450)]), "1": (0.22, [[(0, 0.78), (0.22, 1), (0.22, 0)]]), "2": (0.58, [[*_arc(0.28, 0.72, 0.27, 0.28, 165, -28), (0, 0), (0.58, 0)]]),
    "3": (0.56, [[*_arc(0.27, 0.755, 0.24, 0.245, 150, -80), *_arc(0.27, 0.265, 0.29, 0.265, 80, -150)]]), "4": (0.62, [[(0.45, 0), (0.45, 1), (0, 0.29), (0.62, 0.29)]]),
    "5": (0.56, [[(0.50, 1), (0.09, 1), (0.05, 0.55), *_arc(0.26, 0.32, 0.30, 0.32, 125, -140)]]), "6": (0.60, [_arc(0.30, 0.31, 0.30, 0.31, 90, 450), _arc(0.54, 0.31, 0.54, 0.69, 100, 180)]),
    "7": (0.56, [[(0, 1), (0.56, 1), (0.18, 0)]]), "8": (0.58, [_arc(0.29, 0.765, 0.24, 0.235, 90, 450), _arc(0.29, 0.265, 0.29, 0.265, 90, 450)]), "9": (0.60, [_arc(0.30, 0.69, 0.30, 0.31, 90, 450), _arc(0.06, 0.69, 0.54, 0.69, 0, -80)]),
    ".": (0.02, [[(0, 0), (0.02, 0)]]), ",": (0.04, [[(0.04, 0.02), (0, -0.16)]]), "-": (0.30, [[(0, 0.45), (0.30, 0.45)]]), "'": (0.0, [[(0, 1), (0, 0.80)]]), ":": (0.02, [[(0, 0.10), (0.02, 0.10)], [(0, 0.55), (0.02, 0.55)]]),
    "!": (0.02, [[(0.01, 1), (0.01, 0.30)], [(0, 0), (0.02, 0)]]), "/": (0.40, [[(0, -0.08), (0.40, 1.08)]]), "+": (0.44, [[(0, 0.45), (0.44, 0.45)], [(0.22, 0.67), (0.22, 0.23)]]), "&": (0.74, [[(0.74, 0), (0.20, 0.62), *_arc(0.32, 0.80, 0.17, 0.20, 200, -40), (0.10, 0.40), *_arc(0.25, 0.22, 0.23, 0.22, 150, 290), (0.68, 0.40)]]),
    "%": (0.80, [[(0.10, 0), (0.70, 1)], _arc(0.16, 0.78, 0.16, 0.20, 90, 450), _arc(0.64, 0.22, 0.16, 0.20, 90, 450)]), "$": (0.60, [[*_arc(0.30, 0.73, 0.26, 0.21, 38, 262), *_arc(0.30, 0.27, 0.30, 0.22, 80, -142)], [(0.30, 1.10), (0.30, -0.10)]]),
    "?": (0.50, [[*_arc(0.25, 0.75, 0.25, 0.25, 170, -40), (0.25, 0.40), (0.25, 0.28)], [(0.24, 0), (0.26, 0)]]), "#": (0.60, [[(0.14, 0), (0.24, 1)], [(0.36, 0), (0.46, 1)], [(0, 0.33), (0.56, 0.33)], [(0.04, 0.67), (0.60, 0.67)]]),
}
_HAND = {  # small letters of a hand that does not lift the pen: how far each goes, its bends, and what is added afterwards
    "a": (0.56, ".38,.36 .24,.42 .08,.28 .08,.08 .20,0 .34,.14 .40,.40 .38,.12 .46,0 .56,.10"), "b": (0.50, ".04,.14 .22,.70 .20,.96 .10,.92 .08,.50 .08,.10 .22,0 .36,.14 .34,.36 .42,.38 .50,.34"),
    "c": (0.40, ".08,.20 .22,.40 .34,.40 .36,.33 .28,.40 .12,.34 .05,.17 .13,.01 .27,.02 .40,.12"), "d": (0.58, ".36,.34 .22,.42 .06,.26 .07,.06 .20,0 .34,.16 .44,.96 .40,.30 .42,.04 .50,0 .58,.10"),
    "e": (0.42, ".04,.14 .30,.28 .28,.42 .14,.40 .08,.18 .16,.01 .30,.02 .42,.12"), "f": (0.32, ".04,.12 .26,.70 .24,.96 .14,.90 .14,.30 .10,-.36 .02,-.34 .10,-.06 .32,.10"),
    "g": (0.52, ".36,.34 .22,.42 .07,.28 .08,.08 .20,0 .34,.16 .38,.40 .34,-.20 .20,-.42 .08,-.32 .24,-.06 .52,.12"), "h": (0.54, ".04,.14 .22,.70 .20,.96 .10,.90 .08,.04 .09,.08 .22,.38 .34,.38 .34,.10 .42,0 .54,.10"),
    "i": (0.32, ".04,.16 .14,.40 .12,.10 .20,0 .32,.10", [[(0.17, 0.62), (0.18, 0.64)]]), "j": (0.30, ".06,.2 .16,.40 .12,-.24 .02,-.40 -.06,-.30 .08,-.06 .30,.10", [[(0.18, 0.62), (0.19, 0.64)]]),
    "k": (0.44, ".04,.14 .22,.70 .20,.96 .10,.90 .08,.04 .10,.16 .30,.40 .28,.24 .14,.22 .30,.02 .44,.10"), "l": (0.32, ".04,.14 .22,.70 .20,.96 .10,.88 .10,.14 .18,0 .32,.10"),
    "m": (0.72, ".02,.16 .10,.40 .08,.02 .10,.10 .22,.38 .32,.36 .30,.02 .32,.12 .44,.38 .54,.36 .53,.10 .60,0 .72,.10"), "n": (0.54, ".02,.16 .10,.40 .08,.02 .10,.12 .24,.38 .35,.36 .34,.10 .42,0 .54,.10"),
    "o": (0.48, ".30,.40 .12,.38 .05,.18 .14,0 .30,.04 .38,.24 .28,.40 .34,.36 .48,.36"), "p": (0.46, ".02,.16 .12,.40 .06,-.40 .08,.20 .24,.40 .36,.26 .32,.04 .18,0 .32,.0 .46,.10"),
    "q": (0.50, ".36,.34 .22,.42 .07,.28 .08,.08 .20,0 .34,.16 .38,.40 .34,-.30 .40,-.40 .44,-.10 .50,.12"), "r": (0.46, ".02,.14 .12,.44 .16,.36 .30,.38 .26,.12 .34,0 .46,.10"),
    "s": (0.38, ".02,.10 .20,.44 .20,.36 .28,.12 .18,-.01 .04,.06 .20,.02 .38,.10"), "t": (0.34, ".04,.14 .18,.60 .16,.80 .14,.14 .22,0 .34,.10", [[(0.0, 0.54), (0.34, 0.57)]]),
    "u": (0.56, ".02,.18 .08,.40 .08,.10 .18,0 .32,.14 .36,.40 .36,.10 .44,0 .56,.10"), "v": (0.44, ".02,.2 .08,.40 .14,.02 .20,.02 .32,.38 .44,.34"), "w": (0.64, ".02,.2 .08,.40 .12,.04 .20,.02 .30,.36 .34,.04 .42,.02 .54,.38 .64,.34"),
    "x": (0.42, ".04,.3 .14,.40 .26,.02 .42,.10", [[(0.02, 0.02), (0.38, 0.40)]]), "y": (0.50, ".02,.2 .08,.40 .08,.12 .20,.02 .34,.16 .36,.40 .32,-.2 .18,-.42 .06,-.30 .24,-.04 .50,.10"), "z": (0.38, ".04,.34 .16,.42 .32,.38 .08,.04 .22,.06 .20,-.26 .06,-.38 .02,-.26 .38,.08"),
}
_STYLES_OF_LETTERS = {  # thickness of a stroke that goes up, of one that goes across, slant, feet, how wide, room between letters
    "block": (0.200, 0.180, 0.0, 0.0, 1.0, 0.24), "heavy": (0.300, 0.250, 0.0, 0.0, 1.12, 0.34), "medium": (0.150, 0.140, 0.0, 0.0, 1.0, 0.30), "narrow": (0.150, 0.140, 0.0, 0.0, 0.66, 0.20), "thin": (0.085, 0.085, 0.0, 0.0, 1.0, 0.20),
    "roman": (0.165, 0.065, 0.0, 1.0, 1.04, 0.30), "italic": (0.130, 0.055, 0.24, 1.0, 0.92, 0.24), "slant": (0.190, 0.170, 0.22, 0.0, 1.0, 0.23), "script": (0.095, 0.045, 0.30, 0.0, 1.0, 0.16), "tag": (0.120, 0.120, 0.12, 0.0, 0.92, 0.10),
}


def _bend_through(points, n=6):
    """A soft line through all the points."""
    p = np.array(points, float)
    if len(p) < 3:
        return p
    q = np.vstack([p[0] * 2 - p[1], p, p[-1] * 2 - p[-2]])
    t = np.linspace(0, 1, n, endpoint=False)[:, None]
    out = [0.5 * (2 * b + (c - a) * t + (2 * a - 5 * b + 4 * c - d) * t * t + (3 * b - a - 3 * c + d) * t ** 3) for a, b, c, d in zip(q, q[1:], q[2:], q[3:])]
    return np.vstack([*out, p[-1:]])


def _strokes(words, style="block", luck=None, room=0.0):
    """The lines of the pen for some words, 1 high, from x = 0 on: [points, ...], and how wide they are together. room: more space
    between the letters."""
    _, _, slant, _, wide, gap = _STYLES_OF_LETTERS[style]
    out, x, hand = [], 0.0, []

    def drop():
        if len(hand) > 1:
            out.append(_bend_through(hand))
        hand.clear()
    for letter in words:
        if style == "script" and letter in _HAND:
            far, bends, *more = _HAND[letter]
            hand += [(x + float(a), float(b)) for a, b in (q.split(",") for q in bends.split())]
            out += [np.array(m) + (x, 0) for m in (more[0] if more else [])]
            x += far
            continue
        drop()
        far, lines = _PEN.get(letter.upper(), _PEN["-"])
        big = 0.78 if letter.islower() and style != "tag" else 1.0  # small letters are small capitals
        turn, up, size = (luck.gauss(0, 0.10), luck.gauss(0, 0.06), luck.uniform(0.85, 1.2)) if luck else (0.0, 0.0, 1.0)
        for line in lines:
            q = np.array(line, float) * (wide * big, big)
            if luck:  # a hand in a hurry
                q = _bend_through(q + np.array([[luck.gauss(0, 0.03), luck.gauss(0, 0.04)] for _ in q]), 3) if len(q) < 6 else q + np.array([luck.gauss(0, 0.03), luck.gauss(0, 0.04)])
                q = q @ np.array([[math.cos(turn), math.sin(turn)], [-math.sin(turn), math.cos(turn)]]) * size + (0, up)
            out.append(q + (x, 0))
        x += far * wide * big + gap + room + (0.04 if style == "script" else 0.0)
    drop()
    x -= 0 if words and style == "script" and words[-1] in _HAND else gap + room
    return [np.stack([q[:, 0] + slant * q[:, 1], q[:, 1]], 1) for q in out], max(x, 0.05)


def _inked(line, up, across):
    """A stroke with its thickness: points on its left and on its right side. up, across: how thick it is when it goes that way."""
    p = np.asarray(line, float)
    ring = len(p) > 3 and np.hypot(*(p[0] - p[-1])) < 1e-6
    d = np.diff(p, axis=0)
    long = np.hypot(d[:, 0], d[:, 1])
    keep = long > 1e-7
    p, d, long = np.vstack([p[:-1][keep], p[-1:]]), d[keep], long[keep]
    d = d / long[:, None]
    half = 0.5 * np.sqrt((up * d[:, 1]) ** 2 + (across * d[:, 0]) ** 2)
    side = np.stack([-d[:, 1], d[:, 0]], 1)
    before, after = np.arange(len(p)) - 1, np.arange(len(p))
    before[0], after[-1] = (len(d) - 1, 0) if ring else (0, len(d) - 1)
    out = []
    for s in (1, -1):  # where the edges of the two pieces that come together at a point cross each other
        a, b = side[before] * half[before][:, None] * s, side[after] * half[after][:, None] * s
        flat = d[before][:, 0] * d[after][:, 1] - d[before][:, 1] * d[after][:, 0]
        w = b - a
        t = np.where(np.abs(flat) > 0.05, (w[:, 0] * d[after][:, 1] - w[:, 1] * d[after][:, 0]) / np.where(np.abs(flat) > 0.05, flat, 1), 0)
        most = 2.2 * np.maximum(half[before], half[after])
        cross = np.where(np.abs(flat)[:, None] > 0.05, a + d[before] * np.clip(t, -most, most)[:, None], (a + b) / 2)
        out.append(p + cross)
    return out[0], out[1], d, half


def _letters(p, words, at, high, look, style="block", wide=None, thick=0.0, turn=None, align=0, tint=None, on=None, seed=None, fine=None, bend=None, room=0.0):
    """Words out of strokes, painted on what is behind them or cut out of a thick sheet. style: block, heavy, medium, narrow, thin, roman,
    italic, slant, script or tag. wide: no wider than this. align: -1 from the left, 0 in the middle, 1 up to the right.
    on: a function (x, z) that says where the surface is, for paint on slats or bricks; None there means no paint sticks.
    bend: a function (x, z, up) that says where a spot of a bent sheet is in space. room: more space between the letters, as a share of
    their height."""
    up, across, slant, feet, _, _ = _STYLES_OF_LETTERS[style]
    lines, long = _strokes(words, style, random.Random(seed) if style == "tag" else None, room)
    size = min(high, wide / long) if wide else high
    stretch = min(1.0, wide / (long * high)) if wide else 1.0
    size = high if stretch > 0.72 else high * stretch / 0.72  # a sign painter squeezes the letters a little before making them smaller
    push = size * max(stretch, 0.72) if stretch < 1 else size
    first = {-1: 0.0, 0: -long * push / 2, 1: -long * push}[align]
    spots, faces, n = [], [], 0

    def keep(v, f, along=0.0):  # what is painted later lies a hair in front, or strokes would darken each other where they cross
        nonlocal n
        spots.append(np.column_stack([np.asarray(v, float), len(spots) * -0.00006 - along * 0.000005 + np.zeros(len(v))]))
        faces.append(np.asarray(f) + n)
        n += len(v)
    for line in lines:
        if fine:  # short pieces, so that it can follow what it is painted on
            seg = np.hypot(*np.diff(line, axis=0).T)
            far = np.concatenate([[0], np.cumsum(seg)])
            t = np.unique(np.concatenate([far, np.linspace(0, far[-1], max(2, int(far[-1] * size / fine)))]).round(6))
            line = np.stack([np.interp(t, far, line[:, k]) for k in (0, 1)], 1)
        a, b, d, half = _inked(line, up, across)
        if len(a) < 2:
            continue
        ring = np.hypot(*(line[0] - line[-1])) < 1e-6
        if style in ("block", "heavy", "medium", "narrow", "slant") and not ring:  # square ends, as long as the stroke is thick
            much = 0.0 if abs(d[0][1]) > 0.5 else 0.5
            a[0], b[0] = a[0] - d[0] * half[0] * much, b[0] - d[0] * half[0] * much
            much = 0.0 if abs(d[-1][1]) > 0.5 else 0.5
            a[-1], b[-1] = a[-1] + d[-1] * half[-1] * much, b[-1] + d[-1] * half[-1] * much
        i = np.arange(len(a) - 1)
        if fine:  # and narrow ones
            m = max(1, int(max(up, across) * size / fine))
            t = np.linspace(0, 1, m + 1)
            v = (a[:, None] * (1 - t)[None, :, None] + b[:, None] * t[None, :, None]).reshape(-1, 2)
            i, k = np.meshgrid(i, np.arange(m), indexing="ij")
            i, k = i.ravel(), k.ravel()
            keep(v, np.stack([i * (m + 1) + k, i * (m + 1) + k + 1, (i + 1) * (m + 1) + k + 1, (i + 1) * (m + 1) + k], 1), np.repeat(np.arange(len(a)), m + 1))
        else:
            keep(np.stack([a, b], 1).reshape(-1, 2), np.stack([i * 2, i * 2 + 1, i * 2 + 3, i * 2 + 2], 1), np.repeat(np.arange(len(a)), 2))
        if style in ("script", "tag", "thin") and not ring and not fine:  # round ends
            for q, w, h in ((line[0], -d[0], half[0]), (line[-1], d[-1], half[-1])):
                t = np.linspace(-90, 90, 7) * math.pi / 180
                r = np.stack([w[0] * np.cos(t) - w[1] * np.sin(t), w[1] * np.cos(t) + w[0] * np.sin(t)], 1) * h + q
                keep(np.vstack([q[None], r]), [[0, k, k + 1, k + 1] for k in range(1, 7)])
        if feet and not ring:
            for q, w in ((line[0], -d[0]), (line[-1], d[-1])):
                if abs(w[1]) > 0.5 and (abs(q[1]) < 0.06 or abs(q[1] - 1) < 0.06 or abs(q[1] - 0.78) < 0.03):
                    s, z = -np.sign(w[1]), q[1]
                    x = q[0]
                    keep([(x - 0.15, z), (x + 0.15, z), (x + 0.13, z + s * 0.035), (x + up * 0.5, z + s * 0.085), (x - up * 0.5, z + s * 0.085), (x - 0.13, z + s * 0.035)], [[0, 1, 2, 5], [5, 2, 3, 4]])
                elif abs(w[0]) > 0.7:
                    s = -np.sign(w[0])
                    keep([(q[0], q[1] - 0.10), (q[0], q[1] + 0.10), (q[0] + s * 0.05, q[1] + across * 0.5), (q[0] + s * 0.05, q[1] - across * 0.5)], [[0, 1, 2, 3]])
    if not spots:
        return p
    v, f = np.concatenate(spots), np.concatenate(faces)
    x, z = v[:, 0] * push + first, (v[:, 1] - 0.5) * size
    q = np.stack([v[f][:, k] for k in range(4)], 1)
    area = ((q[:, 2, 0] - q[:, 0, 0]) * (q[:, 3, 1] - q[:, 1, 1]) - (q[:, 2, 1] - q[:, 0, 1]) * (q[:, 3, 0] - q[:, 1, 0]))
    f = np.where((area < 0)[:, None], f[:, ::-1], f)
    if on is not None:
        y = on(x + at[0], z + at[2])
        f = f[~np.isnan(y)[f].any(1)]
        v = np.stack([x, np.nan_to_num(y) - 0.0012 + v[:, 2], z], 1)
    else:
        v = np.stack([x, v[:, 2], z], 1)
    if bend is not None:
        return p.add(bend(x + at[0], z + at[2], -v[:, 1]) + (0, at[1], 0), f, look, tint=tint)
    if thick:
        m = len(v)
        a = np.sort(np.stack([f, np.roll(f, -1, 1)], 2).reshape(-1, 2), axis=1)
        way = np.stack([f, np.roll(f, -1, 1)], 2).reshape(-1, 2)
        _, one, many = np.unique(a, axis=0, return_index=True, return_counts=True)
        rim = way[one[many == 1]]
        rim = rim[rim[:, 0] != rim[:, 1]]
        v = np.vstack([v, v + (0, thick, 0)])
        v[:, 1] -= thick
        f = np.vstack([f, np.stack([rim[:, 1], rim[:, 0], rim[:, 0] + m, rim[:, 1] + m], 1)])
    if turn is not None:
        v = v @ np.array(Euler([math.radians(t) for t in turn]).to_matrix()).T
    return p.add(v + np.array(at, float), f, look, tint=tint)


def _bent_neon(p, words, at, high, look, style="block", r=0.012, wide=None, off=0.05, turn=None):
    """Words out of one glass tube along the strokes, held in front of what is behind by small glass posts."""
    lines, long = _strokes(words, style)
    size = min(high, wide / long) if wide else high
    p.here(at, turn or (0, 0, 0))
    for line in lines:
        q = np.stack([line[:, 0] * size - long * size / 2, 0 * line[:, 0] - off, (line[:, 1] - 0.5) * size], 1)
        p.tube(q, r, look, 8)
        for e in (q[0], q[-1]):
            p.rod((e[0], -off, e[2]), (e[0], 0, e[2]), r * 0.9, "plastic #1a1a1c", 6)
    return p.back()


_TAGS = ["KANE", "WHO", "SOAR", "ZEK", "NOVA", "RUST", "EMBER", "ORB", "TIDE", "MOSS", "ECHO", "VEX", "JUNE", "PIKE", "HAZE", "ONYX"]


def _tag(p, at, high, look="paint #d9d8d2", words=None, on=None, luck=None, drips=True, fine=0.012):
    """A name sprayed on a wall in a hurry, with a line under it and paint that ran down."""
    luck = luck or p.chance
    words = words or luck.choice(_TAGS)
    x, y, z = at
    here = on or (lambda a, b: np.full(np.shape(a), float(y)))
    _letters(p, words, at, high, look, "tag", on=here, seed=luck.randrange(9999), fine=fine)
    long = _strokes(words, "tag")[1] * high

    def line(points, wide):
        q = _bend_through(points, 8)
        far = np.concatenate([[0], np.cumsum(np.hypot(*np.diff(q, axis=0).T))])
        t = np.linspace(0, far[-1], max(3, int(far[-1] / fine)))
        q = np.stack([np.interp(t, far, q[:, k]) for k in (0, 1)], 1)
        a, b, _, _ = _inked(q, wide, wide)
        v = np.stack([a, (a + b) / 2, b], 1).reshape(-1, 2)
        i = np.arange(len(a) - 1)
        f = np.concatenate([np.stack([i * 3 + k, i * 3 + k + 1, i * 3 + k + 4, i * 3 + k + 3], 1) for k in (0, 1)])
        d = here(v[:, 0], v[:, 1])
        q4 = v[f]
        area = (q4[:, 2, 0] - q4[:, 0, 0]) * (q4[:, 3, 1] - q4[:, 1, 1]) - (q4[:, 2, 1] - q4[:, 0, 1]) * (q4[:, 3, 0] - q4[:, 1, 0])
        f = np.where((area < 0)[:, None], f[:, ::-1], f)
        f = f[~np.isnan(d)[f].any(1)]
        if len(f):
            p.add(np.stack([v[:, 0], np.nan_to_num(d) - 0.0011, v[:, 1]], 1), f, look)
    if luck.random() < 0.6:
        w = long * luck.uniform(0.35, 0.6)
        line([(x - w, z - high * 0.62), (x, z - high * luck.uniform(0.66, 0.8)), (x + w, z - high * 0.60), (x + w * 0.2, z - high * 0.86)], high * 0.09)
    for _ in range(luck.randrange(4) if drips else 0):
        a, b = x + luck.uniform(-0.45, 0.45) * long, z - high * 0.45
        line([(a, b), (a + 0.002, b - high * 0.3), (a, b - high * luck.uniform(0.4, 1.2))], 0.012)
    return p
