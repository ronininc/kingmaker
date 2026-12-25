# Paper in the open: posters, flyers, stickers and pages of old newspapers. Every sheet was folded, got wet and dried again, lost
# a corner and faded, and hangs over what is left of the ones before it. Runs after letters.py, in the same space.
_PAPER = "paper #bcbcbc"  # all of them share one surface: the colours of the print are kept on the points


def _dye(color, fade=0.0, bright=1.0):
    """The tint that turns the common paper into this colour. fade: how much the sun took from it."""
    c = np.array(rgb(color)[:3]) if isinstance(color, str) else np.array(color, float)
    c = c * (1 - fade) + np.array([0.56, 0.52, 0.43]) * fade
    grey = c.mean()
    return ((grey + (c - grey) * (1 - fade * 0.5)) * bright / 0.503 - 1)[None]


class _Leaf:
    """How one sheet hangs. bend(x, z, up) gives the place in space of a spot of its print, `up` above the paper."""

    def __init__(self, w, h, luck, old=0.6, loose=0.0):
        self.w, self.h, self.seed = w, h, luck.randrange(9999)
        self.folds = [(0.0, 1.0, luck.gauss(0, 0.004), luck.choice([-1, 1]) * luck.uniform(0.0008, 0.0020), 0.012)] if luck.random() < 0.65 else []
        self.folds += [(1.0, 0.0, luck.gauss(0, 0.004), luck.choice([-1, 1]) * luck.uniform(0.0006, 0.0016), 0.010)] if luck.random() < 0.45 else []
        for _ in range(int(luck.uniform(1, 6) * old * 1.6)):
            a = luck.uniform(0, math.pi)
            self.folds.append((math.cos(a), math.sin(a), luck.uniform(-0.4, 0.4) * max(w, h), luck.choice([-1, 1]) * luck.uniform(0.0006, 0.0024) * (0.4 + old), luck.uniform(0.006, 0.016)))
        self.rough, self.loose, self.curls, self.tears = 0.0016 * (0.35 + old), loose, [], []
        for sx in (-1, 1):
            for sz in (-1, 1):
                k = luck.random()
                if k < 0.17 * old + loose and len(self.curls) < 2:  # a corner that came loose and rolls towards us
                    n = np.array([sx * luck.uniform(0.6, 1.0), sz * luck.uniform(0.5, 1.0)])
                    n /= np.hypot(*n)
                    self.curls.append((sx * w / 2, sz * h / 2, n[0], n[1], luck.uniform(0.14, 0.36) * min(w, h), luck.uniform(0.05, 0.11) * (0.5 + min(w, h))))
                elif k < 0.50 * old:
                    self.tears.append((sx, sz, luck.uniform(0.10, 0.45) * w, luck.uniform(0.05, 0.28) * h, luck.uniform(0.7, 1.8)))
        self.rags = luck.uniform(0.0, 0.006) * old

    def edge(self, x, s, more=0.0):
        """Where the sheet ends at the top (s = 1) or at the foot (s = -1), above the spots x."""
        x = np.asarray(x, float)
        gone = np.zeros(x.shape)
        for sx, sz, a, b, k in self.tears:
            if sz == s:
                t = np.clip(1 - (self.w / 2 - sx * x) / a, 0, 1)
                gone = np.maximum(gone, b * t ** k)
        rag = _wild(np.stack([x.ravel() * 1.0, np.full(x.size, s * 3.0 + self.seed)], 1), 55.0, 3, self.seed).reshape(x.shape)
        return s * (self.h / 2 - np.where(gone > 0, np.maximum(gone + rag * 0.007 - more, 0), np.abs(rag) * self.rags))

    def bend(self, x, z, up=0.0, more=0.0):
        x, z = np.asarray(x, float), np.clip(z, self.edge(x, -1, more), self.edge(x, 1, more))
        q = np.stack([x, z], 1)
        d = _wild(q, 7.0, 3, self.seed) * self.rough + self.rough * 1.6
        for a, b, c, h, w in self.folds:
            d = d + h * np.exp(-np.abs(x * a + z * b - c) / w)
        if self.loose:
            d = d + self.loose * 0.10 * (0.5 - z / self.h) ** 2
        X, Z, D = x + 0.0, z + 0.0, d + up
        for cx, cz, nx, nz, reach, r in self.curls:
            s = (x - cx) * nx + (z - cz) * nz + reach
            on = s > 0
            if on.any():
                a = np.minimum(s[on] / r, 2.5)
                rest = s[on] - a * r  # what is left behind the bend goes on straight
                along = r * np.sin(a) + rest * np.cos(a) - np.broadcast_to(up, x.shape)[on] * np.sin(a) - s[on]
                X[on] += nx * along
                Z[on] += nz * along
                D[on] += r * (1 - np.cos(a)) + rest * np.sin(a) + np.broadcast_to(up, x.shape)[on] * (np.cos(a) - 1)
        return np.stack([X, -np.maximum(D, 0.0002), Z], 1)


def _area(p, leaf, x0, x1, z0, z1, tint, up=0.0002, cell=0.022, soot=None, more=0.0, look=None):
    """A block of one colour on a sheet."""
    n, m = max(1, int((x1 - x0) / cell)), max(1, int((z1 - z0) / cell))
    u, v = np.meshgrid(np.linspace(x0, x1, n + 1), np.linspace(0, 1, m + 1))
    x = u.ravel()
    lo, hi = np.maximum(z0, leaf.edge(x, -1, more)), np.minimum(z1, leaf.edge(x, 1, more))
    z = lo + np.maximum(hi - lo, 0) * v.ravel()
    i = (np.arange(m)[:, None] * (n + 1) + np.arange(n)).ravel()
    return p.add(leaf.bend(x, z, up, more), np.stack([i, i + 1, i + n + 2, i + n + 1], 1), look or _PAPER, True, tint=tint, soot=None if soot is None else soot(x, z))


def _spread(p, leaf, ring, tint, up=0.0004, rings=3, at=None):
    """An outline filled with colour, on a sheet. It must be seen whole from its middle."""
    q = np.array(ring, float)
    far = np.concatenate([[0], np.cumsum(np.hypot(*np.diff(np.vstack([q, q[:1]]), axis=0).T))])
    t = np.linspace(0, far[-1], max(8, min(64, int(far[-1] / 0.018))), endpoint=False)
    whole = np.vstack([q, q[:1]])
    q = np.stack([np.interp(t, far, whole[:, k]) for k in (0, 1)], 1)
    c = q.mean(0) if at is None else np.array(at, float)
    n = len(q)
    v = np.concatenate([c[None], *[c + (q - c) * (k + 1) / rings for k in range(rings)]])
    i, j = np.arange(n), np.roll(np.arange(n), -1)
    area = np.sum(q[i][:, 0] * q[j][:, 1] - q[j][:, 0] * q[i][:, 1])
    f = np.concatenate([np.stack([1 + i + k * n, 1 + i + (k + 1) * n, 1 + j + (k + 1) * n, 1 + j + k * n], 1) for k in range(rings - 1)]) if rings > 1 else np.zeros((0, 4), int)
    mid = np.stack([np.zeros(n, int), 1 + i, 1 + j], 1)
    if area < 0:
        f, mid = f[:, ::-1], mid[:, ::-1]
    return p.add(leaf.bend(v[:, 0], v[:, 1], up), (f, mid), _PAPER, True, tint=tint)


def _small_print(p, leaf, x0, x1, z0, z1, line, tint, luck, up=0.0004, ragged=0.25):
    """Rows of words too small to read."""
    v, z = [], z1 - line / 2
    while z > z0:
        x, end = x0, x1 - (luck.uniform(0, ragged) * (x1 - x0) if luck.random() < 0.6 else 0)
        while x < end:
            w = min(line * luck.uniform(0.7, 3.6), end - x)
            v.append([(x, z - line * 0.24), (x + w, z - line * 0.24), (x + w, z + line * 0.24), (x, z + line * 0.24)])
            x += w + line * 0.42
        z -= line * (1.9 if luck.random() < 0.12 else 1.0)
    if v:
        q = np.array(v).reshape(-1, 2)
        p.add(leaf.bend(q[:, 0], q[:, 1], up), np.arange(len(q)).reshape(-1, 4), _PAPER, tint=tint)
    return p


_HEADS = ["LIVE TONIGHT", "ROOM TO LET", "NIGHT MARKET", "LOST CAT", "GUITAR LESSONS", "BOXING SATURDAY", "MOVING SALE", "JAZZ", "CIRCUS", "OPEN AIR CINEMA", "DANCE HALL", "WE BUY RADIOS", "DRUMMER WANTED", "FLEA MARKET", "TENANTS MEETING", "SPRING FAIR", "LAST TRAIN", "ELECTRIC NIGHTS", "CHESS CLUB", "HANDS WANTED", "FIGHT NIGHT", "NEW ALBUM", "CLEAN HARBOR", "VOTE", "PIANO TUNING", "CASH PAID"]
_FAR_HEADS = ["求人", "音楽", "祭", "ライブ", "夜市", "映画", "食堂", "大売出し"]
_INKS = ["#b23a2a", "#c89a2c", "#2c6272", "#24395c", "#b8587a", "#5f8a4c", "#d0c4a4", "#26262a", "#c26a2e", "#7a4a7e", "#8aa7a4", "#d9d2bf"]


def _flyer(p, w, h, luck, old=0.6, loose=0.0, glossy=False, far=0.4, words=None, inks=None):
    """One printed sheet at the present place, w wide and h high, hanging on the wall at y = 0."""
    leaf, fade = _Leaf(w, h, luck, old, loose), luck.uniform(0.12, 0.62) * old + 0.04
    papers = inks or ["#cfc6ac", "#d6cfbb", "#c4b893", *_INKS]
    inks = inks or _INKS
    base, main, second = luck.choice(papers), luck.choice(inks), luck.choice(inks)
    light = sum(rgb(base)[:3]) / 3 > 0.22
    ink = _dye("#1d1b1c" if light else "#d8d0ba", fade * 0.8)
    if main == base:
        main = "#26262a" if light else "#d0c4a4"
    grime = lambda x, z: np.clip(0.05 + old * 0.55 * (_wild(np.stack([x + leaf.seed, z], 1), 3.1, 3, leaf.seed) - 0.05) + old * 0.22 * np.clip(-z / h - 0.2, 0, 1), 0, 0.7)
    if leaf.tears:  # the white inside of the paper shows where it was torn
        _area(p, leaf, -w / 2, w / 2, -h / 2, h / 2, _dye("#d3ccba", 0.2), 0.0, 0.016, grime, 0.0045)
    _area(p, leaf, -w / 2, w / 2, -h / 2, h / 2, _dye(base, fade), 0.0002, 0.016 if old > 0.3 else 0.03, grime)
    m, head = w * 0.07, words or (luck.choice(_FAR_HEADS) if luck.random() < far else luck.choice(_HEADS))
    kind, top = luck.randrange(6), h / 2
    fine = 0.018 if min(w, h) > 0.25 else None

    def say(text, x, z, high, tint, style="block", wide=None, up=0.0006):
        if any(ord(c) > 0x2000 for c in text):
            p.text(text, (x, 0, z), high, _PAPER, 0.0, wide=wide, bend=lambda a, b, c: leaf.bend(a, b, up), tint=tint)
        else:
            _letters(p, text, (x, 0, z), high, _PAPER, style, wide, tint=tint, fine=fine, bend=lambda a, b, c: leaf.bend(a, b, up + c))
    style = luck.choice(["block", "heavy", "narrow", "roman", "slant", "heavy"])
    parts = head.split() if len(head) > 8 and " " in head else [head]
    lines = [" ".join(parts[:-1]), parts[-1]] if len(parts) > 1 else parts
    tall = h * 0.15 if len(lines) == 1 else h * 0.105
    if kind in (0, 1):  # a band of colour with the words in it, a picture, small print
        band = tall * len(lines) * 1.25 + h * 0.03
        _area(p, leaf, -w / 2, w / 2, top - band, top, _dye(main, fade), 0.0004)
        bright = _dye("#dcd5c2" if sum(rgb(main)[:3]) < 1.0 else "#1d1b1c", fade * 0.6)
        for i, t in enumerate(lines):
            say(t, 0, top - h * 0.02 - tall * 1.22 * (i + 0.5), tall, bright, style, w * 0.86)
        z0, z1 = -h * 0.17, top - band - h * 0.03
    elif kind == 2:  # letters over the whole sheet
        for i, t in enumerate(lines):
            say(t, 0, h * 0.16 - i * h * 0.24, h * 0.20, _dye(main, fade), style, w * 0.88)
        z0, z1 = h * 0.29, h * 0.46
    else:
        z0, z1 = -h * 0.10, top - h * 0.05
        for i, t in enumerate(lines):
            say(t, 0, -h * 0.13 - tall * 1.15 * (i + 0.5), tall, _dye(main if light else "#d8d0ba", fade), style, w * 0.88)
    x0, x1, cx, cz = -w / 2 + m, w / 2 - m, luck.uniform(-0.08, 0.08) * w, (z0 + z1) / 2
    r = min((x1 - x0) / 2, (z1 - z0) / 2) * 0.92
    art = luck.randrange(8) if r > 0.02 else 9
    oval = lambda a, b, rx, rz, s=0, e=360: [(a + rx * math.cos(math.radians(t)), b + rz * math.sin(math.radians(t))) for t in np.linspace(s, e, 28, endpoint=e - s < 360)]
    if art in (0, 1, 2, 3, 6):
        _area(p, leaf, x0, x1, z0, z1, _dye(second, fade), 0.0004)
    one, two = _dye(luck.choice(inks), fade), _dye(luck.choice(["#26262a", "#d9d2bf", *inks]), fade)
    if art == 0:  # a sun over hills
        _spread(p, leaf, oval(cx, cz + r * 0.2, r * 0.55, r * 0.55), one, 0.0006)
        for k in range(3):
            a, s = z0 + r * (0.75 - k * 0.27), luck.uniform(0, 6)
            line = [(x, max(z0, a + r * 0.16 * math.sin(x / w * 7 + s))) for x in np.linspace(x0, x1, 14)]
            _spread(p, leaf, [(x0, z0), *line, (x1, z0)], _dye(luck.choice(inks), fade, 0.8), 0.0008 + k * 0.0002, 2)
    elif art == 1:  # a head against the light
        _spread(p, leaf, oval(cx, cz, r * 0.95, r * 0.95), one, 0.0006)
        _spread(p, leaf, [(cx - r * 0.85, z0), (cx - r * 0.72, cz - r * 0.62), (cx - r * 0.26, cz - r * 0.40), (cx - r * 0.20, cz - r * 0.20), *oval(cx, cz + r * 0.18, r * 0.36, r * 0.46, 215, -35), (cx + r * 0.20, cz - r * 0.20), (cx + r * 0.26, cz - r * 0.40), (cx + r * 0.72, cz - r * 0.62), (cx + r * 0.85, z0)], two, 0.0008, 3, (cx, cz - r * 0.1))
    elif art == 2:  # a record
        for k, t in enumerate((_dye("#1e1d20", fade), _dye("#3a383c", fade), _dye("#1e1d20", fade), one, _dye("#d9d2bf", fade))):
            _spread(p, leaf, oval(cx, cz, r * (0.95, 0.80, 0.77, 0.36, 0.06)[k], r * (0.95, 0.80, 0.77, 0.36, 0.06)[k]), t, 0.0006 + k * 0.0002, 3)
    elif art == 3:  # houses at night
        x = x0
        while x < x1 - 0.004:
            a, b = min(luck.uniform(0.08, 0.20) * w, x1 - x), luck.uniform(0.25, 0.9) * (z1 - z0)
            _area(p, leaf, x, x + a, z0, z0 + b, two, 0.0006)
            for k in range(int(b / (0.05 * h))):
                if luck.random() < 0.6:
                    _area(p, leaf, x + a * 0.25, x + a * 0.6, z0 + (k + 0.4) * 0.05 * h, z0 + (k + 0.75) * 0.05 * h, one, 0.0009)
            x += a + 0.002
    elif art == 4:  # printed dots that grow
        n = 11
        for i in range(n):
            for k in range(n):
                q = (i + 0.5) / n
                a = r * 0.95 / n * (0.25 + 0.75 * abs(math.sin(q * 3 + k / n * 2.4)))
                _spread(p, leaf, oval(cx + (i - n / 2 + 0.5) * r * 1.9 / n, cz + (k - n / 2 + 0.5) * r * 1.9 / n, a, a)[::4], one, 0.0004, 1)
    elif art == 5:  # a bowl with steam
        _spread(p, leaf, [(cx - r * 0.8, cz), *oval(cx, cz, r * 0.8, r * 0.72, 180, 360), (cx + r * 0.8, cz)], one, 0.0004, 3, (cx, cz - r * 0.3))
        _area(p, leaf, cx - r * 0.32, cx + r * 0.32, cz - r * 0.84, cz - r * 0.72, one, 0.0004)
        for k in (-1, 0, 1):
            t = np.linspace(0, 1, 9)
            line = np.stack([cx + k * r * 0.34 + r * 0.07 * np.sin(t * 7 + k), cz + r * (0.12 + 0.7 * t * (1 - 0.15 * abs(k)))], 1)
            a, b, _, _ = _inked(line, r * 0.05, r * 0.05)
            q, i = np.stack([a, b], 1).reshape(-1, 2), np.arange(8)
            p.add(leaf.bend(q[:, 0], q[:, 1], 0.0004), np.stack([i * 2, i * 2 + 2, i * 2 + 3, i * 2 + 1], 1), _PAPER, tint=two)
    elif art == 6:  # rays
        for k in range(12):
            a = math.radians(k * 30 + 5)
            q = [(cx, cz), (cx + 2 * r * math.cos(a), cz + 2 * r * math.sin(a)), (cx + 2 * r * math.cos(a + 0.26), cz + 2 * r * math.sin(a + 0.26))]
            _spread(p, leaf, [(min(max(x, x0), x1), min(max(z, z0), z1)) for x, z in q], one, 0.0006, 3)
        _spread(p, leaf, oval(cx, cz, r * 0.35, r * 0.35), two, 0.0008)
    elif art == 7:  # one big sign
        say(luck.choice(["!", "?", "7", "24", "50", "No 1"]), cx, cz, r * 1.7, _dye(main, fade), "heavy", (x1 - x0) * 0.9, 0.0004)
    low = -h / 2 + h * 0.05
    head_low = -h * 0.13 - tall * 1.15 * len(lines) - h * 0.03 if kind > 2 else -h * 0.20 if kind in (0, 1) else -h * 0.27
    if head_low - low > 0.03:
        half = low + (head_low - low) * luck.uniform(0.25, 0.5)
        _small_print(p, leaf, x0, x1, half, head_low, max(0.006, h * 0.022), ink, luck)
        say(luck.choice(["SAT 8 PM", "FREE ENTRY", "CALL 555 0147", "EVERY FRIDAY", "DOORS 7.30", "2ND FLOOR", "NO 48", "555 0162"]), 0, (half + low) / 2, min((half - low) * 0.7, h * 0.055), ink, luck.choice(["block", "roman"]), w * 0.8)
    if glossy:
        return leaf
    for sx, sz in ((-1, 1), (1, 1), (-1, -1), (1, -1)):  # tape or a drawing pin at the corners
        if luck.random() < 0.55 and not any(t[0] == sx and t[1] == sz for t in leaf.tears) and not any(c[0] * sx > 0 and c[1] * sz > 0 for c in leaf.curls):
            if min(w, h) > 0.18 and luck.random() < 0.7:
                p.box((sx * (w / 2 - 0.006), -0.0034, sz * (h / 2 - 0.006)), (0.066, 0.0004, 0.019), "plastic #a89a72", (0, sx * sz * 45 + luck.gauss(0, 9), 0), 0.0001)
            else:
                p.round([(0.005, 0), (0.005, 0.0015), (0.002, 0.003), (0, 0.003)], (sx * (w / 2 - 0.02), -0.002, sz * (h / 2 - 0.02)), "steel", _F, 8)
    return leaf


def _rags(p, w, h, luck, old=0.8):
    """What is left of older posters: torn pieces and white shreds that the glue still holds."""
    leaf = _Leaf(w, h, luck, 0.5)
    leaf.tears, leaf.curls = [], []
    for k in range(luck.randint(2, 5)):
        a, b = luck.uniform(-0.38, 0.38) * w, luck.uniform(-0.40, 0.40) * h
        ra, rb, s = luck.uniform(0.10, 0.42) * w, luck.uniform(0.07, 0.34) * h, luck.randrange(999)
        t = np.linspace(0, 2 * np.pi, 40, endpoint=False)
        rag = 1 + 0.42 * _wild(np.stack([np.cos(t) + s, np.sin(t)], 1), 2.2, 3, s) + 0.10 * _wild(np.stack([np.cos(t) * 5 + s, np.sin(t) * 5], 1), 2.0, 2, s)
        box = np.clip(rag, 0.2, 1.6) / np.maximum(np.abs(np.cos(t)), np.abs(np.sin(t))) ** 0.6
        ring = np.stack([a + ra * box * np.cos(t), b + rb * box * np.sin(t)], 1)
        _spread(p, leaf, ring, _dye("#c9c2b0", 0.3, luck.uniform(0.55, 1.0)), 0.0000 + k * 0.0003, 3)
        if luck.random() < 0.65:
            inner = np.stack([a + (ring[:, 0] - a) * 0.93, b + (ring[:, 1] - b) * 0.93], 1)
            _spread(p, leaf, inner, _dye(luck.choice(_INKS), luck.uniform(0.35, 0.7), 0.8), 0.0002 + k * 0.0003, 3)
    return p


def _page(p, luck, w=0.58, h=0.40, soaked=0.6):
    """A page of a newspaper that lies on the ground, flat where it is wet."""
    leaf, old = _Leaf(w, h, luck, 1.0, 0.0), 0.35
    leaf.rough, leaf.curls = 0.010 * (1.25 - soaked), leaf.curls[:1]
    leaf.folds = [(1.0, 0.0, 0.0, -0.006, 0.012)] + [(a, b, c, d * 3.2, e * 1.6) for a, b, c, d, e in leaf.folds]
    grime = lambda x, z: np.clip(0.10 + soaked * 0.35 + 0.35 * _wild(np.stack([x + leaf.seed, z], 1), 4.0, 3, leaf.seed), 0, 0.75)
    tone = luck.uniform(0.55, 0.95) * (1 - soaked * 0.35)
    _area(p, leaf, -w / 2, w / 2, -h / 2, h / 2, _dye("#b9b19c", 0.1, tone), 0.0, 0.013, grime)
    ink = _dye("#3b3936", 0.12, tone)
    for s in (-1, 1):
        a, b, top = s * w / 4 - w * 0.21, s * w / 4 + w * 0.21, h * 0.45
        if luck.random() < 0.7:
            for k in range(luck.randint(1, 2)):
                _letters(p, luck.choice(["THE EVENING LANTERN", "HARBOR STRIKE ENDS", "RAIN ALL WEEK", "CITY TAKES THE BRIDGE", "LIGHTS OUT ON 9TH"]), ((a + b) / 2, 0, top - 0.02), h * 0.055, _PAPER, "roman", (b - a) * 0.96, tint=ink, fine=0.012, bend=lambda x, z, c: leaf.bend(x, z, 0.0005 + c))
                top -= h * 0.09
        if luck.random() < 0.6:
            c, d = a + (b - a) * luck.uniform(0, 0.4), luck.uniform(0.25, 0.4) * h
            _area(p, leaf, c, c + (b - a) * 0.58, top - d, top - 0.01, _dye("#6d6a62", 0.2, tone), 0.0004)
            top -= d + 0.012
        for k in range(3):
            q = (b - a) / 3
            _small_print(p, leaf, a + k * q, a + (k + 0.92) * q, -h * 0.45, top, 0.0062, ink, luck, 0.0004, 0.05)
    return p


def _flat_box(p, luck, w=0.7, h=0.5):
    """A carton that was opened, trodden flat and rained on."""
    tone = "paper " + luck.choice(["#7d6243", "#8c704c", "#6d563b"])
    leaf = _Leaf(w, h, luck, 1.0)
    leaf.rough, leaf.curls = 0.004, []
    leaf.folds = [(1.0, 0.0, s * w * 0.22, 0.004, 0.006) for s in (-1, 1)] + [(0.0, 1.0, s * h * 0.27, 0.004, 0.006) for s in (-1, 1)] + leaf.folds
    grime = lambda x, z: np.clip(0.25 + 0.45 * _wild(np.stack([x + leaf.seed, z], 1), 5.0, 3, leaf.seed), 0, 0.85)
    for a, b, c, d in ((-0.5, 0.5, -0.27, 0.27), (-0.5, -0.23, 0.275, 0.5), (-0.21, 0.21, 0.275, 0.47), (0.24, 0.5, 0.275, 0.5), (-0.21, 0.21, -0.5, -0.275), (0.23, 0.5, -0.46, -0.275)):
        _area(p, leaf, a * w, b * w, c * h, d * h, None, 0.004, 0.02, grime, look=tone)
        _area(p, leaf, a * w, b * w, c * h, d * h, None, 0.0, 0.03, None, look=tone)
    _letters(p, luck.choice(["THIS WAY UP", "FRAGILE", "24 PCS"]), (0, 0, 0), h * 0.09, "paper #2d2a26", "narrow", w * 0.4, fine=0.02, bend=lambda x, z, c: leaf.bend(x, z, 0.0046 + c))
    return p


@_part("posters", "poster", "stickers", "flyers", "bills")
def _posters(p, wide=2.0, high=1.5, count=9, old=0.65, words=None, inks=None):
    """Sheets of all sizes pasted over each other. old: 0 fresh from the press to 1 falling off the wall. inks: the colours of the print."""
    luck = p.chance
    for k in range(max(1, int(count * 0.45 * old + wide * high * 1.6 * old))):  # those that were there before
        w, h = luck.uniform(0.2, 0.6) * min(1.0, wide / 0.45), luck.uniform(0.25, 0.7) * min(1.0, high / 0.5)
        p.here((luck.uniform(-0.5, 0.5) * max(0.0, wide - w * 0.8), -0.0006 - k * 0.0005, luck.uniform(-0.5, 0.5) * max(0.0, high - h * 0.8)), (0, luck.gauss(0, 4), 0))
        _rags(p, w, h, luck, old)
        p.back()
    sizes = [(0.42, 0.594), (0.297, 0.42), (0.594, 0.841), (0.21, 0.297), (0.21, 0.297), (0.35, 0.5)]
    fits = [s for s in sizes if s[0] <= wide * 1.02 and s[1] <= high * 1.02] or [(wide * 0.95, min(high * 0.95, wide * 1.35))]
    for i in range(count):
        w, h = luck.choice(fits)
        x, z = luck.uniform(-0.5, 0.5) * max(0.0, wide - w), luck.uniform(-0.5, 0.5) * max(0.0, high - h)
        p.here((x, -0.0045 - i * 0.0032, z), (0, luck.gauss(0, 1.6), 0))
        _flyer(p, w, h, luck, old, words=words if i == count - 1 else None, inks=inks)
        p.back()


@_part("papers", "newspapers", "newspaper", "old papers", "wet papers")
def _papers(p, wide=1.6, count=5, soaked=0.7, cartons=0.3):
    """Pages of newspapers and flat cartons on the ground. cartons: how many of the sheets are cardboard."""
    luck = p.chance
    for i in range(count):
        p.here((luck.uniform(-0.5, 0.5) * wide, luck.uniform(-0.5, 0.5) * wide, 0.003 + i * 0.004), (-90, 0, luck.uniform(0, 360)))
        _flat_box(p, luck, luck.uniform(0.45, 0.8), luck.uniform(0.35, 0.55)) if luck.random() < cartons else _page(p, luck, luck.choice([0.58, 0.29]), 0.40, soaked)
        p.back()
