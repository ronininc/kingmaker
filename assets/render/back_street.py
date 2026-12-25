# An old back street by day in one call: back_street(). Worn brick houses with iron stairs, shutters, painted boards and small
# shops, an old sedan and a road that has been mended many times. Runs after places.py, in the same space.

_CORNERS = [  # what changes from one street to the next: houses (left, left behind, end left, end right), the foot of the last, boards, rails, car
    dict(houses=("maroon", "grey", "white", "tan"), foot="repair", shop="pale", rent="FOR RENT", trust="Trust", front=("ELECTRICS", "LAMPS - COMMUNICATIONS - ELECTRICAL", "Est. 1948"),
         corner=("SWAP SHOP", "Pawnbroker - Watches & Jewelry"), rails=("#5e2f2f", "#74423f"), car="#08090c", awning="#2e3034", ink="#a4433d"),
    dict(houses=("brown", "tan", "grey", "red"), foot="lamps", shop="electronics", rent="TO LET", trust="Honest", front=("HARDWARE", "PAINT - NAILS - TOOLS - GLASS CUT", "Est. 1931"),
         corner=("RECORDS", "Used Records - Radios - Cameras"), rails=("#2f3a33", "#3d4a41"), car="#3a1115", awning="#3c2a22", ink="#2f4f43"),
    dict(houses=("red", "white", "tan", "maroon"), foot="pawn", shop="books", rent="ROOMS", trust="Service", front=("SHOE REPAIR", "HEELS - SOLES - KEYS - LEATHER", "Est. 1952"),
         corner=("OLD BOOKS", "Maps - Magazines - Prints"), rails=("#33363a", "#4b4f55"), car="#16323b", awning="#263a2e", ink="#33507a"),
]


def back_street(seed=1, people=0, walker=None, car=True, wet=0.30, air=1.0, sky=True):
    """An old back street on a grey day: worn brick houses with iron stairs on the left, a white house and a brick house across its
    end, roller shutters with sprayed names, small shops under painted boards, an old sedan at the kerb, and a road with cracks,
    peeled patches and puddles. Stand at (0, 0, 1.9) and look a little to the left: camera((0, 0, 1.9), (-2.96, 9.55, 1.9), lens=48)
    for an upright picture, lens=30 for a wide one; then scene.camera.data.shift_y = 0.12 and film("neon", exposure=1.24, bloom=0.3).
    seed: other houses, shops and words on the same corner. people: how many walk there, up to 5; walker: who they are, see
    walkers(). wet: how wet it still is, 0 to 1. air: how hazy, 0 for clear. sky: False leaves the light to you."""
    here, k = set(bpy.data.objects), seed - 1
    new = _CORNERS[k % len(_CORNERS)]
    one, two, three, four = new["houses"]
    w, y1 = -8.6, 31.6  # the fronts on the left, and across the end
    iron, rust = new["rails"]
    # the left side: a house over two shutters, with stairs down to the first floor
    old_house((w, 14.6, 0.12), 11.2, 3, 90, one, "none", False, seed=3 + k, foot=4.6, sill=0.72, storey=3.22, windows=[-2.75, 0.38, 2.16, 3.80, 5.05], window=(0.80, 2.05), units=0, tags=44, soot=0.8, frame="#5f625c")
    put("concrete beam", (w, 14.48, 3.73), 90, wide=6.2, high=0.55, deep=0.55, seed=1 + k)
    put("concrete beam", (w, 19.25, 3.83), 90, wide=3.35, high=0.50, deep=0.17, seed=2 + k)
    put("old shutter", (w + 0.04, 14.45, 0.12), 90, wide=6.05, high=3.62, slat=0.105, color="#7f8284", grime=0.9, tags=[("SOAR", 1.75, 0.75, 0.50, "#c9cdcd"), ("ZEK", 1.0, 0.62, 0.40, "#9a7a7c"), ("NO", 2.4, 1.35, 0.30, "#a86a68")] if k % 3 == 0 else 5, seed=1 + k)
    put("pier", (w, 17.74, 0.12), 90, wide=0.52, high=3.75, deep=0.15, color="concrete #7d796f", seed=1 + k)
    put("old shutter", (w + 0.04, 19.165, 0.12), 90, wide=2.36, high=3.72, slat=0.085, top="#6d443d", color="#94979b", grime=0.15, tags=[("WHO", 0.0, 2.35, 0.80, "#d9d9d2")], face="#8b9676" if k % 3 == 0 else False, seed=2 + k)
    put("pier", (w, 20.62, 0.12), 90, wide=0.56, high=3.75, deep=0.15, color="concrete #7d796f", seed=2 + k)
    put("iron stairs", (w, 17.28, 5.04), 90, wide=5.0, floors=3, storey=3.24, deep=1.71, gap=(-1.40, 1.25), long=(-2.69, 5.22), walk=False, ladder=2.1, color="#161516", seed=1 + k)
    for x, y, z, turn, wide, down in ((0.55, 14.78, 9.17, 0, 0.75, 0.62), (1.20, 14.78, 9.17, 0, 0.55, 0.30), (0.10, 14.60, 5.97, 0, 0.5, 0.55), (1.15, 14.60, 5.97, 0, 0.42, 0.5), (1.71, 16.9, 9.1, 90, 0.5, 0.5)):
        put("trailing plant", (w + x, y, z), turn, wide=wide, down=down)
    put("air conditioner", (w, 15.90, 7.62), 90, size=1.15, color="#a7a89e", seed=1)
    put("air conditioner", (w + 0.02, 15.75, 4.86), 90, size=0.84, color="#bdbdb2", seed=2)
    put("hanging board", (w + 1.68, 15.80, 4.90), 0, wide=0.58, high=0.42, words=new["rent"], color="#7d2f2c", ink="#cfc9bd")
    # the house behind it: an entrance and a lit shop under two boards and an awning
    old_house((w, 24.4, 0.12), 8.4, 5, 90, two, "none", False, seed=5 + k, gaps=[(-2.02, 1.92, 4.0), (-3.44, -2.10, 3.3)], foot=4.95, sill=0.55, storey=2.49, windows=[-2.9, -1.35, 0.1, 1.55, 3.2], window=(0.78, 1.70), units=0.2, soot=0.9, color="#928c80" if two == "grey" else None)
    put("iron stairs", (w, 23.57, 8.30), 90, wide=3.06, floors=4, storey=2.49, deep=0.92, stairs=False, posts=True, color=iron, rail="#8b8d86", seed=2 + k)
    put("shopfront", (w + 0.02, 24.35, 0.12), 90, wide=3.9, high=3.85, kind=new["shop"], frame="paint #2a1c19", power=42, color="#ffe9cf", seed=1 + k)
    put("old door", (w - 0.55, 21.65, 0.10), 90, wide=1.0, color="#2a1715", number=str(12 + 6 * k))
    p, goods = _Parts(3), random.Random(4 + k)
    for at, size, look in (((-0.35, 22.31, 1.75), (0.7, 0.06, 3.3), "#4a1f1c"), ((-0.35, 20.94, 1.75), (0.7, 0.06, 3.3), "#211a18"), ((-0.35, 21.62, 3.30), (0.7, 1.4, 0.05), "#1a1615"), ((-0.62, 21.62, 3.0), (0.05, 1.4, 0.7), "#1a1615")):
        p.box((w + at[0], *at[1:]), size, "paint " + look)
    for row in range(5):  # old cartons heaped behind the glass
        y, z = 22.62, 0.55 + 0.56 * row
        p.box((w - 0.42, 24.0, z - 0.02), (0.42, 3.0, 0.03), "wood #b9ab90")
        while y < 25.45:
            wide, high = goods.uniform(0.14, 0.42), goods.uniform(0.12, 0.50)
            p.box((w - 0.40 + goods.uniform(-0.08, 0.06), y + wide / 2, z + high / 2), (goods.uniform(0.2, 0.34), wide, high), "paper " + goods.choice(["#d9d0ba", "#b7a78a", "#e6dfd0", "#8f8168", "#6c6151", "#c3b79e", "#a39a8a"]), (0, goods.gauss(0, 1.5), goods.gauss(0, 5)), 0.008)
            y += wide + goods.uniform(0.0, 0.10)
    _on_its_feet(p.done("Entrance"))
    put("pier", (w, 27.4, 0.12), 90, wide=0.35, high=3.9, deep=0.2, color="stone #a9a698", seed=1 + k)
    big, small, since = new["front"]
    put("painted board", (w + 0.30, 24.78, 4.62), 90, wide=5.3, high=0.80, color="#cfcbbf", frame="paint #8d897c", seed=1 + k, lines=[(big, "heavy", new["ink"], 0.42, 0.68, 0.52, -0.20), (small, "block", "#5c6f82", 0.24, 0.25, 0.92), (since, "slant", "#a89d8d", 0.24, 0.70, 0.3, 0.32)])
    put("painted board", (w + 0.30, 21.28, 4.42), 90, wide=1.45, high=0.70, color="#c0c2c2", frame="paint #6d6a62", seed=2 + k, lines=[(new["trust"], "script", "#5a668a", 0.42, 0.42)])
    put("old awning", (w + 0.28, 24.6, 4.10), 90, wide=6.2, deep=1.15, drop=0.62, color=new["awning"], seed=1 + k)
    # across the end: a white house over a dim shop, a brick house over a repair shop
    old_house((-10.0, y1, 0.12), 6.05, 4, 0, three, "free", False, seed=2 + k, foot=4.42, sill=0.62, storey=2.55, windows=[-1.65, 0.80, 2.05], window=(0.68, 1.24), units=0, soot=0.45, shine=0.66, drapes=0.3, up=0)
    put("dark shop", (-8.65, y1, 0.12), wide=3.2, high=3.3, inks=("#4a1a14", "#4e150e"), ground="#74500f", stock=False, seed=1 + k)
    put("painted board", (-9.75, y1 - 0.05, 4.50), wide=5.5, high=0.66, color="#b9a545", frame="paint #cfcaba", seed=1 + k, lamps=False, lines=[(new["corner"][0], "heavy", "#17140f", 0.62, 0.5, 0.86, -0.01)])
    put("painted board", (-9.75, y1 - 0.03, 3.97), wide=5.5, high=0.40, color="#d0cec6", frame=None, seed=2 + k, lamps=False, lines=[(new["corner"][1], "script", "#4a4640", 0.60, 0.45, 0.95)])
    old_house((-2.70, y1, 0.12), 8.45, 4, 0, four, new["foot"], False, seed=1 + k, foot=4.55, sill=0.86, storey=2.62, windows=[-3.14, -1.21, 0.58, 2.6], window=(0.76, 1.84), units=0, soot=0.9, shine=0.05, drapes=0.15)
    put("iron stairs", (-4.73, y1, 5.32), wide=3.13, floors=4, storey=2.63, deep=0.92, gap=(-1.17, 0.78), color=rust, seed=1 + k)
    tube([(-6.42, y1 - 0.92, 5.25), (-6.52, y1 - 0.6, 5.2), (-6.52, y1 - 0.30, 5.1), (-6.52, y1 - 0.24, 4.35)], 0.045, color=rust)
    # what an upright picture does not show: the far corner, the near end of the left side, and low shops all along the right
    old_house((5.97, y1, 0.12), 8.75, 4, 0, one, "shutters", rust, seed=7 + k, foot=4.5, storey=2.7, units=0.1, soot=0.9)
    old_house((w, 3.55, 0.12), 10.8, 4, 90, four, "shutters", False, seed=9 + k, foot=4.6, storey=3.2, units=0.1, soot=0.9)
    for i, (y, wide, foot) in enumerate(((18.35, 9.7, "books"), (8.65, 9.6, "barber"), (-1.2, 10.0, "shutters"))):
        lit = set(bpy.data.objects)
        old_house((2.24, y, 0.12), wide, 1, -90, (four, two, one)[(i + k) % 3], foot, False, seed=11 + i + k, foot=4.3, storey=3.0, units=0.1, soot=0.9)
        for o in bpy.data.objects:  # by day their lamps must not colour the street
            if o.type == "LIGHT" and o not in lit:
                o.data.energy *= 0.2
    # what the windows of the white house show: only mirrors see it, because the house on the left would stand in the way
    p = _Parts(4)
    p.box((-10.9, 29.0, 18.9), (5.4, 0.02, 14.0), "glow #eef2f7 1.0").box((-10.9, 29.0, 4.0), (5.4, 0.02, 7.8), "glow #4c4a3e 0.25")
    for i in range(18):
        for j in range(10):  # a brick wall far away, blurred: every pane catches another piece of it
            p.box((-13.45 + i * 0.30, 29.0, 8.1 + j * 0.40), (0.30, 0.02, 0.40), "glow %s %.2f" % (goods.choice(["#b79c88", "#a98a78", "#c2aa94", "#96806f", "#b08f80", "#a89681", "#8d7565"]), goods.choice([0.36, 0.42, 0.48])))
    for i in range(12):
        for j in range(3):
            p.box((-13.2 + i * 0.45, 28.985, 1.6 + j * 2.35), (0.20, 0.02, 1.0), "glow #cfd2d2 0.5")
    card = _on_its_feet(p.done("Card"))
    for o in (card, *card.children):
        o.visible_camera = o.visible_diffuse = o.visible_shadow = o.visible_transmission = o.visible_volume_scatter = False
    # behind the viewer: two houses across the near end, seen in glass and by whoever turns round, and plain walls behind the rows,
    # which keep the light of the sky narrow
    for x, wide, sort, foot in ((6.2, 10.4, "brown", "clothes"), (-4.0, 9.9, "red", "lamps")):
        old_house((x, -15.5, 0.12), wide, 5, 180, sort, foot, False, seed=15 + k + int(x), foot=4.4, storey=2.8, units=0.1, soot=0.8)
    p = _Parts(1)
    for at, size, tone in (((9.0, 10, 7.5), (4, 34, 15), "#46362e"), ((-24, -16, 12.7), (22, 5, 25.5), "#a4714a")):
        p.box(at, size, "bricks " + tone, None, 0.01)
    _on_its_feet(p.done("Behind the camera"))
    # the ground, and dark earth under all of it, so that no gap shows the sky
    p = _Parts(9)
    p.box((0, 12, -0.20), (90, 90, 0.08), "concrete #2b2a28")
    _on_its_feet(p.done("Earth"))
    pavement(64, 3.0, (-0.70, 0, 0), -90, "flags", 0.9, 9, stone="#57504a")
    damp = wet * 0.16 / 0.30
    pools = [(1.5, 25.6, 3.6, 0.7), (-0.2, 28.4, 1.6, 0.4), (-1.0, 14.6, 1.6, 0.5), (1.9, 22.4, 2.2, 0.4), (-1.8, 11.4, 1.0, 0.4)]
    road(64, 5.8, (-3.6, 0, 0), walk=(1.95, 0), wet=damp, lines=False, seed=6 + k, color="#222120", laid="flags", stone="#2f2e2d", crust=1.4, wear=1.0, litter=0.6, pools=pools)
    road(30, 6.0, (-18.5, y1 - 4.4, -0.004), 90, walk=0, wet=damp, lines=False, seed=8 + k, color="#222120", crust=1.1)
    pavement(26, 1.2, (-5.0, y1 - 1.2, 0.0), 0, "flags", 0.5, 4, stone="#4a4640")
    if car:
        put("old car", (-5.43, 18.45, 0.03), 180, 0.90, dust=0.10, color=new["car"], seed=1)
    p = _Parts(7)  # wet newspaper that lies flat
    for x, y, wide, high, a in ((-3.10, 9.85, 0.42, 0.30, 12), (-2.72, 9.62, 0.44, 0.31, -8), (-2.98, 9.36, 0.40, 0.28, 24), (-2.50, 9.95, 0.38, 0.27, -20)):
        p.here((x, y, 0.040), (0, 0, a))
        p.sheet(lambda u, v, w=wide, h=high, t=a: ((u - 0.5) * w, (v - 0.5) * h, 0.004 + 0.007 * np.abs(np.sin(u * 5 + v * 7 + t)) + 0.030 * np.clip(u + v - 1.6, 0, 1)), 18, 14, "paper #565a4e")
        p.back()
    _on_its_feet(p.done("Newspaper"))
    put("papers", (-7.4, 12.9, 0.14), 70, wide=1.6, count=4, seed=2)
    walkers([((-7.45, 16.6, 0.13), 176), ((-7.6, 21.2, 0.13), 12), ((-1.6, 21.0, 0.04), 40), ((-3.2, 27.0, 0.04), 95), ((-7.3, 11.6, 0.13), 184)][:people], walker, seed, wet)
    if wet:
        globals()["wet"](wet)
    if sky:
        surroundings("overcast", 1.45)
        light("sun", (9, -30, 32), 2.6, "#fff4e6", 26, (0, 0, 0))
    if air:
        haze(0.0016 * air, "#c9ccce")
    return [o for o in scene.objects if o not in here]
