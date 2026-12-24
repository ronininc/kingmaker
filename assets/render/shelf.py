# The shelf: what is not made of code. Photos of surfaces, models, skies, and the shape and colours of real places.
# A scene asks for a thing by its name on the shelf; it can not open a file by itself. What is there was given by the owner, or
# came from a site they approved, and its source and licence are kept beside it (lib/render-shelf.mjs). A photo is not glued on
# flat: its grain becomes height, so it is one more layer of real polygons, and other layers can go on top of it.
# Runs after helpers.py and layers.py, in the same space.
import os
import numpy as np

SHELF = {}  # name: {"kind": "photo" | "model" | "sky" | "land", "file": …, …}. Filled in before a scene runs.
_from_shelf = set()  # the pictures that came from there
_prepared = {}
_remember = globals().setdefault("_remember", {})  # numbers worked out before, for a Blender that stays open


def _kept(name, *kinds):
    if name not in SHELF or SHELF[name]["kind"] not in kinds:
        have = ", ".join("%s (a %s)" % (n, e["kind"]) for n, e in SHELF.items()) or "nothing"
        raise ValueError("There is no %s called %r on the shelf. On it: %s" % (" or ".join(kinds), name, have))
    return SHELF[name]


def _open(path, plain=False):
    """One picture from the shelf. plain: its numbers are heights or roughness, not colours."""
    i = bpy.data.images.load(path, check_existing=True)
    if plain:
        i.colorspace_settings.name = "Non-Color"
    _from_shelf.add(i.name)
    return i


def _numbers(i, most=2048):
    """The dots of a picture as rows of four numbers, the bottom row first."""
    w, h = i.size
    if max(w, h) > most:
        by = most / max(w, h)
        i.scale(max(1, int(w * by)), max(1, int(h * by)))
        w, h = i.size
    a = np.empty(w * h * 4, dtype=np.float32)
    i.pixels.foreach_get(a)
    return a.reshape(h, w, 4)


def _made(name, a, plain):
    """A picture out of numbers."""
    h, w = a.shape[:2]
    i = bpy.data.images.new(name, w, h, float_buffer=plain, is_data=plain)
    full = np.ones((h, w, 4), dtype=np.float32)
    full[..., :3] = a[..., None] if a.ndim == 2 else a[..., :3]
    i.pixels.foreach_set(full.ravel())
    i.update()
    _from_shelf.add(i.name)
    return i


def _soft(a, r):
    """Every number as the mean of what is around it, three times over: close to a soft round blur."""
    r = int(max(1, r))
    for _ in range(3):
        for axis in (0, 1):
            n = a.shape[axis]
            k = min(r, n - 1)
            p = np.concatenate([np.flip(np.take(a, range(1, k + 1), axis), axis), a, np.flip(np.take(a, range(n - k - 1, n - 1), axis), axis)], axis)
            s = np.cumsum(p, axis, dtype=np.float64)
            s = np.concatenate([np.zeros_like(np.take(s, [0], axis)), s], axis)
            a = ((np.take(s, range(2 * k + 1, 2 * k + 1 + n), axis) - np.take(s, range(0, n), axis)) / (2 * k + 1)).astype(np.float32)
    return a


def _grain(e, whole):
    """The numbers of a photo: its colours without the light that fell on it, how high each dot stands, its middle colour.
    whole: the picture just as it is, for a sign."""
    most = 2048 if max(WIDTH, HEIGHT) > 500 else 640  # a small picture shows no more than that
    path = e.get("whole") if whole and e.get("whole") else e["file"]
    key = (path, whole, str(e.get("maps")), most)
    if key in _remember:
        return _remember[key]
    maps = e.get("maps") or {}
    a = _numbers(_open(maps.get("color") or path), most)[..., :3].copy()
    line = np.where(a <= 0.04045, a / 12.92, ((np.maximum(a, 0) + 0.055) / 1.055) ** 2.4)
    light = line @ np.array([0.2126, 0.7152, 0.0722], dtype=np.float32)
    middle = line.reshape(-1, 3).mean(0)
    h, w = light.shape
    if e["kind"] == "photo" and "color" not in maps and not whole and not e.get("evened"):  # a photo: one side is often lighter only because the lamp was there
        a = np.clip(a * ((light.mean() + 0.01) / (_soft(light, max(w, h) / 6) + 0.01))[..., None] ** 0.35, 0, 1)
    if maps.get("height"):
        high = _numbers(_open(maps["height"], True), most)[..., 0].copy()
        low, top = np.percentile(high, (0.5, 99.5))
        high = np.clip((high - low) / max(1e-6, top - low), 0, 1)
    else:  # in a photo of a rough thing the deep places are the dark ones
        eye = np.cbrt(np.maximum(_soft(light, 1), 0))
        high = eye - _soft(eye, max(w, h) / 10)
        high = np.clip(high / (5 * max(1e-4, float(high.std()))) + 0.5, 0, 1)
        if e.get("joints"):  # thin bright lines around darker blocks are mortar, and lie deeper
            high = 1 - high
    _remember[key] = (a, high, tuple(float(v) for v in middle), h / w)
    return _remember[key]


def _surface_of(name, whole=False):
    """What a photo of a surface gives a material: pictures of its colours, heights, roughness and metal."""
    if (name, whole) in _prepared:
        return _prepared[name, whole]
    e = _kept(name, "photo", "land")
    maps = e.get("maps") or {}
    a, high, middle, shape_ = _grain(e, whole)
    done = _prepared[name, whole] = {
        "color": _made(name + " colour", a, False), "height": _made(name + " height", high, True),
        "rough": _open(maps["rough"], True) if maps.get("rough") else None, "metal": _open(maps["metal"], True) if maps.get("metal") else None,
        "middle": middle, "shape": shape_,
    }
    return done


def photo(obj, name, scale=None, depth=None, color=None, amount=1.0, roughness=None, metallic=None, turn=0, seed=0, fit=False):
    """Covers an object with a real surface from the shelf, as a layer of real polygons. scale: how wide the photo is laid, in units.
    depth: how far its grain stands out. color: another main colour. fit: the photo once over the whole front (or top of a floor),
    for a sign, a painting, a label or the ground seen from above."""
    if isinstance(obj, str):
        obj = bpy.data.objects[obj]
    e, s = _kept(name, "photo", "land"), _surface_of(name, bool(fit))
    stack = _stacks.get(obj.name)
    if stack is None or not obj.data.materials or obj.data.materials[0] != stack.material:
        stack = _stacks[obj.name] = _Stack(obj)
    stack.kinds.append("photo")
    # A photo with rows in it that does not meet itself at its edges is laid once over the whole object, not again and again.
    g, size = stack.g, float(scale or e.get("wide") or _span(obj) * (0.5 if e.get("tiles") or e.get("loose") else 1.0))
    if fit:
        x, y, z = g.xyz(g.stored("rest"))
        dims = [max(1e-6, d) for d in obj.data["size"]]
        lies = obj.data.get("wide") or dims[2] < 0.25 * min(dims[:2]) or e["kind"] == "land"
        way = g.join(x / dims[0] + 0.5, (y / dims[1] if lies else z / dims[2]) + 0.5, 0.0)
        size = dims[0]
    else:
        at = _At(stack, size, seed or 1, turn)
        way = g.join(at.u + 0.5 + seed * 0.37, at.v / s["shape"] + 0.5 + seed * 0.53, 0.0)

    def seen(image, where):
        n = g.node("TexImage", {"Vector": where}, interpolation="Cubic", extension="EXTEND" if fit else ("REPEAT" if e.get("tiles") else "MIRROR"))
        n.image = image
        return g.out(n, "Color")

    spots = [way]
    if e.get("loose") and not fit and size < _span(obj):  # nobody should see that it is the same photo again and again
        u, v, _ = g.xyz(way)
        spots.append(g.join(u * 0.777 + v * 0.629 + 0.37, v * 0.777 - u * 0.629 + 0.71, 0.0))
        mask = g.step(g.noise(at.p, 1.3, 3, 0.6), 0.44, 0.56)
    mix = lambda image: seen(image, spots[0]) if len(spots) == 1 else g.blend(seen(image, spots[0]), seen(image, spots[1]), mask)
    paint = mix(s["color"])
    if color is not None:
        want = rgb(color) if isinstance(color, str) else tuple(color)
        dyed = g.vector("MULTIPLY", paint, tuple(min(8.0, want[k] / max(0.004, s["middle"][k])) for k in range(3)))
        paint = g.blend(paint, dyed, g.step(g.xyz(mix(s["height"]))[0], 0.34, 0.5)) if e.get("joints") else dyed  # mortar stays mortar
    stack.color = paint if amount >= 1 else g.blend(stack.color, paint, amount)
    for kind, said, image in (("rough", roughness, s["rough"]), ("metal", metallic, s["metal"])):
        if said is not None:
            setattr(stack, kind, said)
        elif image is not None:
            setattr(stack, kind, g.xyz(mix(image))[0])
    if depth is None:
        depth = 0.0 if fit else size * (e.get("deep") or 0.03)
    if depth:
        high = g.xyz(mix(s["height"]))[0]
        if roughness is None and s["rough"] is None and not fit:
            stack.rough = g.line(high, 0.2, 0.8, 0.92, 0.62)
        _soften(obj, stack.deep + depth)
        stack.height, stack.deep = (high * depth if stack.height is None else stack.height + high * depth), stack.deep + depth
    stack.write()
    return obj


def model(name, location=(0, 0, 0), size=2.0, turn=(0, 0, 0), color=None):
    """A 3D model from the shelf, `size` units big along its longest side. location: where it stands, the middle of its underside."""
    e = _kept(name, "model")
    path, kind = e["file"], os.path.splitext(e["file"])[1].lower()
    before, pictures = set(bpy.data.objects), set(bpy.data.images)
    if kind in (".glb", ".gltf"):
        bpy.ops.import_scene.gltf(filepath=path)
    elif kind == ".fbx":
        (bpy.ops.wm.fbx_import if hasattr(bpy.types, "WM_OT_fbx_import") else bpy.ops.import_scene.fbx)(filepath=path)
    else:
        {".obj": bpy.ops.wm.obj_import, ".stl": bpy.ops.wm.stl_import, ".ply": bpy.ops.wm.ply_import}.get(kind, bpy.ops.wm.usd_import)(filepath=path)
    _from_shelf.update(i.name for i in set(bpy.data.images) - pictures)
    new = [o for o in bpy.data.objects if o not in before]
    bpy.context.view_layer.update()
    graph = bpy.context.evaluated_depsgraph_get()
    parts = []
    for o in new:
        if o.type != "MESH" or not o.data.polygons or o.hide_render:
            continue
        me = bpy.data.meshes.new_from_object(o.evaluated_get(graph), preserve_all_data_layers=True, depsgraph=graph)  # in the pose it came in
        me.transform(o.matrix_world)
        parts.append(me)
    for o in new:
        bpy.data.objects.remove(o, do_unlink=True)
    if not parts:
        raise ValueError("There is nothing to see in the model %r." % name)
    pieces = []
    for me in parts:
        o = bpy.data.objects.new(name, me)
        scene.collection.objects.link(o)
        pieces.append(o)
    obj = pieces[0]
    if len(pieces) > 1:
        with bpy.context.temp_override(active_object=obj, object=obj, selected_objects=pieces, selected_editable_objects=pieces):
            bpy.ops.object.join()
    me = obj.data
    spots = np.empty(len(me.vertices) * 3, dtype=np.float32)
    me.vertices.foreach_get("co", spots)
    spots = spots.reshape(-1, 3)
    low, high = spots.min(0), spots.max(0)
    by = float(size) / max(1e-9, float((high - low).max()))
    me.transform(Matrix.Diagonal((by, by, by, 1)) @ Matrix.Translation((-(low[0] + high[0]) / 2, -(low[1] + high[1]) / 2, -low[2])))
    me["model"] = True
    if len(me.vertices) <= 200000:
        _store(me)
    obj.location, obj.rotation_euler = location, [math.radians(a) for a in turn]
    if color is not None:
        material(color, obj=obj)
    return obj


def sky(name, strength=1.0, turn=0, seen=None):
    """A real sky from the shelf, all the way around: it lights the scene and shows in shiny things. turn: degrees around."""
    e = _kept(name, "sky")
    tree = scene.world.node_tree
    if tree is None:
        scene.world.use_nodes = True
        tree = scene.world.node_tree
    seen = _behind(tree, seen)
    g = _Nodes(tree)
    x, y, z = g.xyz(g.out(g.node("TexCoord"), "Generated"))
    c, s = math.cos(math.radians(turn)), math.sin(math.radians(turn))
    n = g.node("TexEnvironment", {"Vector": g.join(x * c + y * s, y * c - x * s, z)}, interpolation="Linear")
    n.image = _open(e["file"])
    return _around(g, tree, g.out(n, "Color"), strength, seen)


def _heights(e):
    """The shape of the ground as rows of metres, the bottom row first, from whatever kind of file it came in."""
    key = e.get("heights") or e["file"]
    if key not in _remember:
        _remember[key] = _read_heights(e)
    return _remember[key]


def _read_heights(e):
    path, kind = e.get("heights") or e["file"], os.path.splitext(e.get("heights") or e["file"])[1].lower()
    if kind == ".npy":
        a = np.load(path, allow_pickle=False)[::-1]
    elif kind == ".npz":
        with np.load(path, allow_pickle=False) as z:
            a = max((z[k] for k in z.files if z[k].ndim == 2), key=lambda v: v.size)[::-1]
    elif kind == ".hgt":
        a = np.fromfile(path, dtype=">i2")
        n = int(round(len(a) ** 0.5))
        a = a[: n * n].reshape(n, n)[::-1]
    elif kind == ".asc":
        lines = open(path, encoding="utf-8", errors="replace").read().split("\n")
        first = next(i for i, l in enumerate(lines) if l.strip() and not l.strip()[0].isalpha())
        a = np.array([[float(v) for v in l.split()] for l in lines[first:] if l.strip()])[::-1]
    else:
        a = _numbers(_open(path, True))[..., 0]
    a = np.array(a, dtype=np.float32)
    bad = ~np.isfinite(a) | (a < -12000) | (a > 9000)  # holes in the measurements
    if bad.any():
        a[bad] = np.median(a[~bad]) if (~bad).any() else 0.0
    return a


def _smaller(a, rows, cols):
    """The same ground with fewer points, each the mean of those it stands for; or more points, evenly between them."""
    h, w = a.shape
    if h > rows * 1.5 and w > cols * 1.5:
        a = _soft(a, min(h / rows, w / cols) / 2)
    y, x = np.linspace(0, h - 1, rows), np.linspace(0, w - 1, cols)
    i, j = np.minimum(y.astype(int), h - 2), np.minimum(x.astype(int), w - 2)
    f, k = (y - i)[:, None], (x - j)[None, :]
    return a[i][:, j] * (1 - f) * (1 - k) + a[i + 1][:, j] * f * (1 - k) + a[i][:, j + 1] * (1 - f) * k + a[i + 1][:, j + 1] * f * k


def land(name, size=10.0, location=(0, 0, 0), height=1.0, turn=0, color=None, fine_layers=True):
    """A real piece of the earth from the shelf: its hills as polygons, its satellite picture on top, and rock and soil finer than
    any satellite sees. size: how wide it is, in units. height: 1 is true to life, 2 makes the hills twice as high."""
    e = _kept(name, "land")
    if not (e.get("heights") or e.get("shape")):  # only a picture from above: flat ground
        obj = shape("floor", location, size, "#808080", turn=(0, 0, turn), roughness=0.95)
        return photo(obj, name, fit=True)
    a = _heights(e)
    h, w = a.shape
    a = a - a.min()
    a *= (size / e["metres"] if e.get("metres") else size * 0.16 / max(1e-6, float(a.max()))) * height  # metres to units; without a known width, hills of a sixth
    deep = size * h / w
    cols = 160 if w >= h else max(8, int(160 * w / h))
    rows = max(8, int(cols * h / w))
    base = _smaller(a, rows + 1, cols + 1)
    xs, ys = np.linspace(-size / 2, size / 2, cols + 1), np.linspace(-deep / 2, deep / 2, rows + 1)
    verts = [(float(xs[i]), float(ys[j]), float(base[j, i])) for j in range(rows + 1) for i in range(cols + 1)]
    n = cols + 1
    faces = [[j * n + i, j * n + i + 1, (j + 1) * n + i + 1, (j + 1) * n + i] for j in range(rows) for i in range(cols)]
    obj = _mesh("Land", verts, faces, [(verts[v][0], verts[v][1], 1.0) for f in faces for v in f], [0.0] * len(verts))
    obj.location, obj.rotation_euler = location, (0, 0, math.radians(turn))
    material(color or "#7d7466", roughness=0.95, obj=obj)
    fine(obj)
    stack = _stacks[obj.name] = _Stack(obj)
    g = stack.g
    x, y, z = g.xyz(g.stored("rest"))
    if max(h, w) > 170:  # what the points were too few for goes on as a layer
        most = (min(h, 2048), min(w, 2048))
        rest = _smaller(a, *most) - _smaller(base, *most)
        low, top = float(rest.min()), float(rest.max())
        n = g.node("TexImage", {"Vector": g.join(x / size + 0.5, y / deep + 0.5, 0.0)}, interpolation="Cubic", extension="EXTEND")
        n.image = _made(name + " ground", (rest - low) / max(1e-9, top - low), True)
        stack.height, stack.deep = g.xyz(g.out(n, "Color"))[0] * (top - low), max(1e-6, -2 * low)
        stack.kinds.append("ground")
        stack.write()
    if e.get("file") and e.get("picture", True) and color is None and os.path.splitext(e["file"])[1].lower() in (".png", ".jpg", ".jpeg", ".webp", ".tif", ".tiff", ".bmp"):
        photo(obj, name, fit=True)
    elif color is None:  # no picture of it: grass where it is flat, rock where it is steep
        flat = g.vector("DOT_PRODUCT", g.stored("out"), (0.0, 0.0, 1.0)) + (g.noise(g.stored("rest"), 14 / size, 6, 0.65) - 0.5) * 0.10
        stack.color = g.blend(rgb("#7a7066"), rgb("#5d6b38"), g.step(flat, 0.90, 0.97))
        stack.write()
    if fine_layers:
        layer(obj, "crags", size * 0.02, size * 0.0012, seed=5)
        layer(obj, "grain", size * 0.0025, size * 0.00025, seed=6)
    return obj
