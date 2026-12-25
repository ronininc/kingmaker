# A whole dressed person in one line:
#   person((0, 0, 0), wears="purple hoodie saying KINGMAKER, black cargo joggers, white sneakers", pose="sit")
# people.py makes the body, the head, the hair and the cloth, wear.py the shoes and what is worn over them; this puts them together.
# Everybody is grown up and dressed: what is not named is chosen. Runs after people.py and wear.py, in the same space.
import hashlib, re, tempfile

_DYES = {  # colours of cloth by the names people use
    "black": "#141416", "off-white": "#dcd5c6", "white": "#dedcd6", "cream": "#d8ccb4", "ivory": "#ddd3bf", "light grey": "#a9abad", "dark grey": "#3b3d41", "grey": "#6f7276", "charcoal": "#303338", "silver": "#a3a7ab",
    "navy": "#1b2438", "dark blue": "#1e2c4a", "light blue": "#93b2ca", "sky blue": "#78a6cb", "royal blue": "#27479a", "blue": "#2c558c", "teal": "#1f5f62", "turquoise": "#3f9a98", "dark green": "#22352a", "olive": "#50543a",
    "forest green": "#26402e", "light green": "#8fae7c", "green": "#33683f", "khaki": "#978562", "beige": "#bba985", "sand": "#bfae8c", "camel": "#a27a49", "tan": "#a3825a", "dark brown": "#33251d", "brown": "#543c2d", "rust": "#8a4424",
    "dark red": "#5e1a1c", "burgundy": "#4c1c27", "maroon": "#451b22", "wine": "#4c1c27", "red": "#962424", "pink": "#c98f9b", "coral": "#cc6f5c", "orange": "#b9592a", "mustard": "#a87d2a", "yellow": "#c9a436", "gold": "#a8893f",
    "dark purple": "#34204a", "lilac": "#9a86b3", "lavender": "#a69abf", "purple": "#663f7d", "violet": "#5a3a86"}
_DYES.update({k.replace("grey", "gray"): v for k, v in _DYES.items() if "grey" in k})

_JOGGER = dict(rib=5, cuff=24, end=38, thigh=13, long=13, seat=10)
_SWEAT = dict(long=0, blouse=4, loose=21, sleeve=9, arm=24.5, end=14.5, cuff=9.2, drop=6)
# a hood hangs on a wide neckline that lies close to the throat, is made of two layers of cloth and falls in one thick roll behind the neck
_HOODED = dict(_SWEAT, collar=0, long=2, loose=18, drop=5, neck=(10.6, 10.0, 3.0), snug=1.2, yoke="all round")
_HOOD = dict(high=34.5, deep=30.0, stand=3.0, nape=5.3, vee=-4.0, over=9.0, round_=1.4, crown_=12.0, cloth="double fleece")
_WEAR = {  # every garment: where it goes, how it is cut (centimetres, see _shirt and _trousers), what cloth hangs like it and looks like it, and what is sewn on
    "t-shirt": dict(on="top", cut=dict(long=4, loose=7, sleeve=-31, arm=19, end=16, cuff=99, rib=0, hem_rib=0, collar=2.0, drop=1.0), cloth="jersey", look="jersey", thick=0.12, color="white"),
    "oversized t-shirt": dict(on="top", cut=dict(long=8, loose=20, sleeve=-26, arm=23, end=20.5, cuff=99, rib=0, hem_rib=0, collar=2.2, drop=6), cloth="jersey", look="jersey", thick=0.14, color="black"),
    "long-sleeved shirt": dict(on="top", cut=dict(long=4, loose=8, sleeve=2, arm=19, end=11, cuff=99, rib=0, hem_rib=0, collar=2.0, drop=1.0), cloth="jersey", look="jersey", thick=0.12, color="grey"),
    "sweater": dict(on="top", cut=dict(long=1, blouse=2, loose=14, sleeve=5, arm=22, end=13, cuff=9.0, rib=6, hem_rib=6, collar=2.6, drop=3), cloth="wool", look="wool", thick=0.34, color="grey"),
    "sweatshirt": dict(on="top", cut=dict(_SWEAT, collar=2.4), cloth="heavy fleece", look="fleece", thick=0.26, color="grey"),
    "hoodie": dict(on="top", cut=_HOODED, hood=_HOOD, cloth="heavy fleece", look="fleece", thick=0.26, color="grey", more=("hood", "pocket")),
    "jacket": dict(on="top", cut=dict(long=3, loose=19, sleeve=2, arm=24, end=15.5, cuff=99, rib=0, hem_rib=0, collar=4.0, drop=1.5), cloth="denim", look="twill", thick=0.24, color="charcoal", more=("jacket",)),
    "denim jacket": dict(on="top", cut=dict(long=2, loose=17, sleeve=2, arm=24, end=14.5, cuff=99, rib=0, hem_rib=0, collar=4.0, drop=2.5), cloth="denim", look="denim", thick=0.24, color="#3a5273", more=("jacket",)),
    "bomber jacket": dict(on="top", cut=dict(long=0, blouse=3, loose=22, sleeve=6, arm=25, end=15, cuff=9.4, collar=3.4, drop=3), cloth="twill", look="twill", thick=0.26, color="olive", more=("jacket",)),
    "jeans": dict(on="legs", cut=dict(long=7, thigh=5, knee=42, end=36, seat=4), cloth="denim", look="denim", color="#2c3d57", more=("jeans",)),
    "slim jeans": dict(on="legs", cut=dict(long=5, thigh=3, knee=39, end=33, seat=3), cloth="denim", look="denim", color="#26334a", more=("jeans",)),
    "loose jeans": dict(on="legs", cut=dict(long=9, thigh=13, knee=50, end=46, seat=9), cloth="denim", look="denim", color="#5a7594", more=("jeans",)),
    "trousers": dict(on="legs", cut=dict(long=7, thigh=9, knee=46, end=39, seat=8), cloth="twill", look="twill", color="dark grey"),
    "chinos": dict(on="legs", cut=dict(long=5, thigh=6, knee=43, end=36, seat=6), cloth="twill", look="twill", color="khaki"),
    "cargo trousers": dict(on="legs", cut=dict(long=8, thigh=14, knee=50, end=42, seat=11), cloth="twill", look="twill", color="olive", more=("cargo",)),
    "joggers": dict(on="legs", cut=_JOGGER, cloth="fleece", look="fleece", color="grey"),
    "cargo joggers": dict(on="legs", cut=_JOGGER, cloth="twill", look="twill", color="black", more=("cargo",)),
    "sneakers": dict(on="feet", kind="sneaker"), "low sneakers": dict(on="feet", kind="low sneaker"), "running shoes": dict(on="feet", kind="runner"), "boots": dict(on="feet", kind="boot"), "dress shoes": dict(on="feet", kind="dress shoe"),
    "scarf": dict(on="neck", color="beige"), "sunglasses": dict(on="eyes"), "goggles": dict(on="forehead"), "bag": dict(on="hip", color="dark brown")}
_SAME = {"tee": "t-shirt", "tshirt": "t-shirt", "t shirt": "t-shirt", "shirt": "long-sleeved shirt", "top": "t-shirt", "long sleeve": "long-sleeved shirt", "long-sleeve": "long-sleeved shirt", "pullover": "sweater", "jumper": "sweater", "knit": "sweater", "crewneck": "sweatshirt",
         "hooded sweatshirt": "hoodie", "hoody": "hoodie", "bomber": "bomber jacket", "windbreaker": "bomber jacket", "coat": "jacket", "skinny jeans": "slim jeans", "baggy jeans": "loose jeans", "pants": "trousers", "slacks": "trousers",
         "cargo pants": "cargo trousers", "cargos": "cargo trousers", "sweatpants": "joggers", "tracksuit bottoms": "joggers", "trainers": "sneakers", "tennis shoes": "sneakers", "shoes": "sneakers", "runners": "running shoes", "oxfords": "dress shoes", "leather shoes": "dress shoes",
         "work boots": "boots", "lace boots": "boots", "shades": "sunglasses", "glasses": "sunglasses", "handbag": "bag", "shoulder bag": "bag", "crossbody bag": "bag"}
_STANCES = {"standing": "stand", "stands": "stand", "walking": "walk", "walks": "walk", "running": "run", "runs": "run", "jogging": "run", "sitting on the edge": "sit on the edge", "sitting": "sit", "sits": "sit", "seated": "sit",
            "jump kick": "flying kick", "kicking": "flying kick", "kick": "flying kick", "jumping": "flying kick", "riding": "ride", "rides": "ride"}
_MADE_BY = 10  # goes up whenever cloth is made to hang another way, so that nothing old is taken from the closet


def _in_words(text, names):
    """The longest of these names that stands in the text as whole words, and the text without it."""
    for k in sorted(names, key=len, reverse=True):
        m = re.search(r"(?<![\w-])%s(?![\w-])" % re.escape(k), text)
        if m:
            return k, (text[:m.start()] + " " + text[m.end():]).strip()
    return None, text


_THAT_SAYS = re.compile(r"\b(?:that says|saying|that reads|reading|with the words?|with the letters)\s+(.+)$", re.I | re.S)


def _phrases(text):
    """Cuts "a purple hoodie saying UP AND AWAY, black joggers and white sneakers" where the next piece begins. Letters in quotes stay whole."""
    names = list(_WEAR) + list(_SAME)
    kept = []
    text = re.sub(r"[\"“”]([^\"“”]*)[\"“”]", lambda m: kept.append(m.group(1)) or "\0%d\0" % (len(kept) - 1), text)
    bits = re.split(r"(\s*[,;]\s*(?:and\s+)?|\s+and\s+|\s+with\s+(?=a\s))", text)
    out, open_ = [], ""
    for i in range(0, len(bits), 2):
        bit = open_ + bits[i]
        if _in_words(_THAT_SAYS.sub("", bit).lower(), names)[0]:
            out.append(bit)
            open_ = ""
        elif out and _THAT_SAYS.search(out[-1]) and not re.search("[,;]", bits[i - 1]):  # it belongs to the letters of the piece before
            out[-1] += bits[i - 1] + bits[i]
        elif bit.strip():
            open_ = bit + (bits[i + 1] if i + 1 < len(bits) else "")
    if open_.strip(" ,;"):
        raise ValueError("I know no such clothes as %r. There are: %s" % (open_.strip(" ,;"), ", ".join(sorted(_WEAR))))
    return [re.sub("\0(\\d+)\0", lambda m: kept[int(m.group(1))], q).strip() for q in out]


def _outfit(wears):
    """What someone wears, from plain words: a text with commas, or a list of texts (or of pairs: a text and changes to the cut). Gives one entry for each place on the body."""
    out = {}
    for one in [wears] if isinstance(wears, str) else list(wears or ()):
        words, change = one if isinstance(one, (tuple, list)) else (one, {})
        for piece in _phrases(words):
            m = _THAT_SAYS.search(piece)
            text = (piece[:m.start()] if m else piece).lower()
            name, rest = _in_words(text, list(_WEAR) + list(_SAME))
            name = _SAME.get(name, name)
            what = _WEAR[name]
            exact, dye = re.search(r"#[0-9a-fA-F]{6}\b", piece), _in_words(rest, _DYES)[0]
            plain = _DYES.get(what.get("color"), what.get("color"))
            out[what["on"]] = dict(what, name=name, color=exact.group(0) if exact else _DYES.get(dye, plain), dyed=bool(exact or dye), says=m.group(1).strip(" .'") if m else None, cut=dict(what.get("cut", {}), **change))
    return out


def _stored(key, make):
    """What takes long is made once: it stays in this run, and in a folder for the next one."""
    name = hashlib.sha1(repr((_MADE_BY, key)).encode()).hexdigest()[:24]
    closet = _remember.setdefault("closet", {})
    if name in closet:
        return closet[name]
    path = os.path.join(globals().get("_CLOSET_FOLDER") or os.path.join(tempfile.gettempdir(), "kingmaker-closet"), name + ".npz")
    try:
        with np.load(path) as z:
            closet[name] = {k: z[k] for k in z.files}
            return closet[name]
    except Exception:
        pass
    made = closet[name] = make()
    try:
        os.makedirs(os.path.dirname(path), exist_ok=True)
        half = "%s.%d.npz" % (path[:-4], os.getpid())
        np.savez(half, **{k: np.asarray(v, np.float32) if np.asarray(v).dtype.kind == "f" else v for k, v in made.items()})
        os.replace(half, path)
    except OSError:
        pass  # a closet is a help, not a need
    return made


def _hung(body, fit, RP, outfit, bust, detail, fall=(0, -1.0, 0), wide=1.0):
    """Trousers and top (and hood) put on someone who stands, and worn into the pose until they are at rest. fall: which way and how hard things fall there. Gives the cuts and the points."""
    fine = detail >= 0.7
    net = 2.0 if detail >= 0.3 else 2.6
    legs, top = outfit["legs"], outfit["top"]
    T, C = _trousers(fit, **dict(legs["cut"], size=net)), _shirt(fit, **dict(top["cut"], size=net))
    T2, C2 = (_finer_cut(T), _finer_cut(C)) if fine else (T, C)
    finest = detail >= 1.5 and top["cloth"] in ("jersey", "thin jersey", "silk")  # thin cloth lies in smaller folds than such a net can show
    C3 = _finer_cut(C2) if finest else C2
    hooded = "hood" in top.get("more", ())
    low, kind = np.array([0, fit.low, 0]), outfit["feet"]["kind"]
    thin = dict(rub=0.5, cling=1.0) if top["cloth"] in ("jersey", "thin jersey", "silk") else dict(rub=0.3, cling=0.5)

    def make():
        chest, neck = bust(9.0, 0.5), bust(4.0, 0.6)
        feet, v, f = None, fit.v, body.b["f_shell"]
        if detail >= 0.25:  # the hems lie on the shoes
            feet = _shoe_solid(body, kind, wide)
            v, f = np.concatenate([v, feet[0](fit.RP) - low]), np.concatenate([f, np.where(feet[1] >= 0, feet[1] + len(v), -1)])
        start = _push_out(T.start, _ball_tree(v, f), 0.5, T.faces) + low
        worn = _put_on(body, fit.RP, RP, T, start, legs["cloth"], fall=fall, feet=feet)
        over = _put_on(body, fit.RP, RP, C, _wrap(C, fit, room=1.6) + low, top["cloth"], [(worn, T.faces)], [chest], fall=fall, **thin)
        out = dict(legs=worn.end, top=over.end)
        if fine:
            out["legs"] = _folds(body, RP, T, worn.end, legs["cloth"], fall=fall, feet=feet)[1]
            out["top"] = _folds(body, RP, C, over.end, top["cloth"], [(out["legs"], T2.faces, worn.end, T.faces)], [chest], fall=fall, **thin)[1]
        if finest:
            out["top"] = _folds(body, RP, C2, out["top"], top["cloth"], [(out["legs"], T2.faces)], [chest], fall=fall, moves=(40, 30), step=0.00025, **thin)[1]
        if hooded:
            out["hood"] = _hood(C, over.end, body, RP, [(body.posed(RP), body.b["f_shell"]), neck, (over.end, C.faces)], **top.get("hood", {}))[1]
            out["coarse"] = over.end
        return out

    key = (body.sex, body.height, np.round(body.v[::37], 2).tobytes(), np.round(RP[0], 3).tobytes(), np.round(RP[1], 1).tobytes(), sorted(legs["cut"].items()), legs["cloth"], sorted(top["cut"].items()), top["cloth"], hooded and sorted(top.get("hood", {}).items()), net, fine, finest, np.round(fall, 3).tobytes(), kind if detail >= 0.25 else "", wide)
    z = _stored(key, make)
    hood = (_hood(C, z["coarse"].astype(float), body, RP, [], settle=False, **top.get("hood", {}))[0], z["hood"].astype(float)) if hooded else None
    return T2, z["legs"].astype(float), C3, z["top"].astype(float), hood


def _face_width(H):
    """What a pair of glasses has to know of a head, in its own measure and from the middle between the eyes: how wide it is where the arms run, how far the root of the nose stands out, where the ears begin."""
    n = len(H.maps["ear"])
    v, ear = H.v[:n] - (H.eyes[0][0] + H.eyes[1][0]) / 2, H.maps["ear"] > 0.35
    level = np.abs(v[:, 1] - 0.4) < 0.9
    side = level & ~ear & (v[:, 2] < -3.0) & (v[:, 2] > -7.0)
    return dict(head=float(2 * np.abs(v[side, 0]).max()), nose=float(v[level & (np.abs(v[:, 0]) < 0.4) & (v[:, 2] > 0), 2].max())), float(v[ear & (np.abs(v[:, 1] - 0.4) < 1.2), 2].max())


def person(location=(0, 0, 0), turn=0.0, sex="man", age=30, looks="mixed", wears=("grey hoodie", "jeans", "white sneakers"), pose="stand", hair=None, hair_color=None, beard=0.0, mood="calm", height=None, build=0.0, muscle=0.15,
           skin_tone=None, eyes=None, gaze=(0, 0), face=1, traits=(), seed=1, detail=1.0, photo="auto", **more):
    """A grown-up person, dressed, in a pose. Stands (or sits) on location and looks to -y; turn: degrees to the left.
    wears: plain words with colours, as "purple hoodie saying HELLO, black cargo joggers, white sneakers": t-shirt, oversized t-shirt, long-sleeved shirt, sweater, sweatshirt, hoodie, jacket, bomber jacket,
    jeans, slim jeans, loose jeans, trousers, chinos, cargo trousers, joggers, cargo joggers, sneakers, running shoes, boots, dress shoes, scarf, sunglasses, goggles, bag. What is not named is chosen.
    pose: "stand", "walk", "run", "sit", "sit on the edge", "flying kick", "ride", or the pose _like_picture() found in a photo. looks: "east asian", "european", "african", "south asian", "latin", "middle eastern", "mixed".
    hair: messy, swept, comma, crop, buzz, slick, side part, bald. mood: calm, smile, sunny, ... face: any number is another face. detail: 1 close to the camera, 2 for the one the picture is about, 0.3 across the street, 0.1 far off.
    Gives back an empty with everything on it. thing["hand left"], thing["hand right"]: where the hands are; thing["eyes"]: between the eyes."""
    if age < 18:
        raise ValueError("person() makes grown-ups only: age must be 18 or more")
    woman = sex.lower() in ("woman", "female", "lady")
    sex = "woman" if woman else "man"
    looks = _LIKE.get(looks.lower(), looks.lower())
    outfit = dict(_outfit(("white t-shirt", "jeans", "white sneakers")), **_outfit(wears))
    if isinstance(pose, str):
        said = pose.lower()
        name, _ = _in_words(said, list(_POSES) + list(_STANCES))
        if name is None:
            raise ValueError("I know no pose %r. There are: %s" % (pose, ", ".join(sorted(_POSES))))
        pose = _POSES[_STANCES.get(name, name)]
    get = lambda k, d: more.pop(k, d)
    luck = np.random.default_rng(face * 1009 + seed)
    height = height or (166 if woman else 178) + float(luck.normal(0, 4))
    B = _Body(sex, age, looks, height, build, muscle)
    F = _Fit(B)
    RP = B.pose(pose(B) if callable(pose) else pose)
    v = B.posed(RP)
    tone = skin_tone or _TONE_OF.get(looks, "warm")
    eyes = eyes or {"east asian": "dark brown", "african": "black", "south asian": "dark brown", "european": ("blue", "brown", "grey", "green", "hazel")[int(luck.integers(5))]}.get(looks, "brown")
    hair_color = hair_color or {"european": ("brown", "dark brown", "light brown", "blond")[int(luck.integers(4))]}.get(looks, "black")
    hair = hair or ("comma", "swept", "messy", "side part", "crop")[int(luck.integers(5))]
    how = dict(nod=get("nod", 6), heavy=get("heavy", 0.0), bone=get("bone", 1.0), traits=traits, line=get("line", 0.0), big=get("big", 0.92), sit=get("sit", (0, 0, 0)), brows=get("brows", 1.0))
    # the bust of the head counts as body for what is worn round the neck
    H = _Head(_who(sex, age, looks, face, how["heavy"], bone=how["bone"], traits=traits))
    on_neck, _ = _on_neck(B, H, RP, how["nod"], how["big"], how["sit"])
    g = H.faces

    def bust(up, lean):
        q = g[(np.where(g >= 0, H.rest[g][..., 1] + up + lean * H.rest[g][..., 2], -99).max(1) < 0) & (g[:, 3] >= 0) & (g.max(1) < 11248)]
        use = np.unique(q)
        no = np.zeros(len(on_neck), int)
        no[use] = np.arange(len(use))
        return on_neck[use], no[q]

    rest = pose.get("rest", "feet") if isinstance(pose, dict) else "feet"
    wide = get("shoe_width", 1.0)
    fall = get("fall", (0, -0.6, 0) if rest == "nothing" else (0, -1.0, 0))  # in the air cloth falls with the one who wears it
    T, legs, C, top, hood = _hung(B, F, RP, outfit, bust, detail, fall, wide)
    legs = _tuck(legs, T.faces, [_ball_tree(top, C.faces)], 0.4, 4.0)
    over, below = _ball_tree(top, C.faces), _ball_tree(legs, T.faces)
    covers = [over] + ([_ball_tree(hood[1], hood[0].faces)] if hood else [])
    count = int(get("count", 60000 if detail >= 0.7 else 16000 if detail >= 0.3 else 5000))
    h, rigid, objs = _a_head(B, RP, sex, age, looks, face, mood, gaze, hair, hair_color, beard, tone, eyes, seed=seed, count=count, covers=covers, detail=2 if detail >= 0.7 else 1 if detail >= 0.3 else 0, photo=photo, **how)
    of_head = list(objs)
    feet = outfit["feet"]
    colors = dict(get("shoe_colors", {}))
    if feet["dyed"]:
        colors = dict(upper=feet["color"], accent=feet["color"], **{k: c for k, c in colors.items() if k not in ("upper", "accent")})
    sock = get("sock", 2.5 if feet["kind"] == "boot" else 9.0)
    shoes, gone = _shod(B, RP, feet["kind"], colors=colors or None, sock=sock, seed=seed, worn=get("worn", 0.25), detail=min(1.0, detail) if detail >= 0.3 else 0.05, wide=wide, tread=get("tread", 1.0))
    shoe, on_it = _shoe_solid(B, feet["kind"], wide)
    shoe = _ball_tree(shoe(RP), on_it)
    # the skin that shows: hands and arms, and ankles
    flesh = _flesh(tone, seed=seed, age=age)
    names = np.array(B.names)[B.b["bone"][:, 0]]
    short = outfit["top"]["cut"].get("sleeve", 0) < -3
    for k, cloth, ends, holes, limb, deep in (("arms", over, ("finger3-3.L", "finger3-3.R"), _openings(top, C.faces), 5.0 if short else 2.8, 30.0 if short else 16.0), ("legs", below, ("toe1-1.L", "toe1-1.R"), _openings(legs, T.faces), 4.2, 16.0)):
        f = B.b["f_" + k]
        o = _as_object(k, _stand(_tuck(_tuck(v, f, [shoe], 0.25, 2.2) if k == "legs" else v, f, [cloth])), f, flesh)
        _skin_marks(o, B, f)
        show = np.asarray(_in_sight(v, f, [cloth], ends=np.where(np.isin(names, ends))[0])) & ~_deep_in(v, f, holes, limb, deep)
        if k == "legs":
            show &= ~np.where(f >= 0, gone[f], True).all(1)
        if show.any():
            _only(o, show)
            objs.append(_finer(o, 1) if detail >= 0.3 else o)
        else:
            bpy.data.objects.remove(o)
    objs += _tailored(B, F, RP, outfit, T, legs, C, top, hood, detail, seed)
    objs += _over_it(B, RP, outfit, v, top, C, rigid, h, seed, detail, get("wind", (0.0, 0.0, -0.3)))
    if more:
        raise TypeError("person() knows no " + ", ".join(sorted(more)))
    root = bpy.data.objects.new("Person", None)
    bpy.context.scene.collection.objects.link(root)
    for o in objs + shoes:
        if o.parent is None:
            o.parent = root
    # what it rests on comes to the location
    bpy.context.view_layer.update()
    hips = (RP[1][B.at["upperleg01.R"]] + RP[1][B.at["upperleg01.L"]]) / 2
    if rest == "seat":
        near = (np.abs(legs[:, 0] - hips[0]) < 13) & (np.abs(legs[:, 2] - hips[2] + 4) < 8)
        foot = _stand(np.array([hips[0], np.percentile(legs[near, 1], 2), hips[2]]))
    elif rest == "feet":
        low = min((c.matrix_world @ Vector(q)).z for s in shoes for c in s.children for q in c.bound_box)
        foot = np.array([*_stand(hips)[:2], low])
    else:
        foot = _stand(hips)
    root["eyes"] = tuple(float(q) for q in np.asarray(_stand(rigid(np.array([(H.eyes[0][0] + H.eyes[1][0]) / 2]))[0])) - foot)
    for s, n in (("L", "hand left"), ("R", "hand right")):
        root[n] = tuple(float(q) for q in np.asarray(_stand(RP[1][B.at["wrist." + s]])) - foot)
    for o in root.children:  # its origin is where it rests
        o.matrix_basis = Matrix.Translation(tuple(-foot)) @ o.matrix_basis
    root.matrix_basis = Matrix.Translation(tuple(location)) @ Matrix.Rotation(math.radians(turn), 4, "Z")
    root["person"] = sex
    root["head"] = "\n".join(o.name for o in of_head)
    root["looks"] = tuple(float(q) for a in np.eye(3) for q in _unit(_stand(rigid(a[None])[0] - rigid(np.zeros((1, 3)))[0])))  # its left, up, ahead
    bpy.context.view_layer.update()
    return root


def face_light(who, side=55.0, up=32.0, strength=12.0, color="#ffdfb8", soft=3.0):
    """A lamp for one person's face, as on a film set, for when the sun stands wrong for it. who: what person() gave back. side: degrees to the person's right (less than 0: left) of the way the face looks, up: above it.
    It lights the head and nothing else; the sun then lights everything but that head and throws no shadow of it. About two thirds of the sun's strength looks real."""
    if not hasattr(who, "light_linking"):
        return None
    left, high, ahead = np.array(who["looks"], float).reshape(3, 3)
    a, b = math.radians(side), math.radians(up)
    to = who.matrix_world.to_3x3() @ Vector(tuple((ahead * math.cos(a) - left * math.sin(a)) * math.cos(b) + high * math.sin(b)))
    head = [bpy.data.objects[n] for n in who["head"].split("\n") if n in bpy.data.objects]
    only = bpy.data.collections.new("one head")
    for o in head:
        only.objects.link(o)
    for lamp in [o for o in bpy.context.scene.objects if o.type == "LIGHT" and o.data.type == "SUN" and not o.get("face light")]:
        but = lamp.light_linking.receiver_collection or bpy.data.collections.new("all but heads")
        for o in head:
            if o.name not in but.objects:
                but.objects.link(o)
        for k, o in enumerate(but.objects):
            if o in head:
                but.collection_objects[k].light_linking.link_state = "EXCLUDE"
        lamp.light_linking.receiver_collection = lamp.light_linking.blocker_collection = but
    d = bpy.data.lights.new("Face light", "SUN")
    d.energy, d.angle, d.color = strength, math.radians(soft), rgb(color)[:3]
    l = bpy.data.objects.new("Face light", d)
    bpy.context.scene.collection.objects.link(l)
    l["face light"] = True
    l.rotation_euler = (-to).to_track_quat("-Z", "Y").to_euler()
    l.light_linking.receiver_collection = l.light_linking.blocker_collection = only
    return l


def _tailored(B, F, RP, outfit, T, legs, C, top, hood, detail, seed):
    """The garments as things to look at: cloth with its seams, and what is sewn, stitched, zipped, tied and printed on them."""
    made = []
    L, S = outfit["legs"], outfit["top"]
    low, high = L.get("more", ()), S.get("more", ())
    times = 1 if detail >= 0.7 else 1 if detail >= 0.3 else 0
    cloth = _fabric(L["look"], L["color"], thread="#a9702c" if "jeans" in low else None, faded=0.55 if "jeans" in low else 0.0, seed=seed)
    o1, on1 = _made_up(L["name"], T, legs, cloth, times=times)
    word = None
    if S.get("says") and detail >= 0.3:
        words, dark = S["says"].upper(), sum(rgb(S["color"])[:3]) < 0.25
        word = _word_picture(words, 5.6 if len(words) > 4 else 7.5, min(27.0, 4.5 * len(words)), bold=0.012)
    knit = _fabric(S["look"], S["color"], seed=seed + 1, word=(word, "#e6e3da" if dark else "#0b0b0d") if word else None)
    o2, on2 = _made_up(S["name"], C, top, knit, thick=S.get("thick", 0.22), times=times)
    made += [o1, o2]
    if detail < 0.3:
        if hood:
            made.append(_made_up("hood", hood[0], hood[1], knit, thick=0.42, times=1)[0])
        return made
    if "jeans" in low:
        made += _jeans_details(on1, T, cloth)
        if L.get("turned", True) and L["cut"].get("long", 0) > 4:
            inside = _fabric("denim", "#6f8093", faded=0.3, seed=4, crumpled=0.6)
            for right in (False, True):
                made += _turn_up(on1, right, T.out, cloth, inside, high=L.get("turn_up", 3.4))
    if "cargo" in low:
        for right in (False, True):
            w, y = _side_of(on1, right), -(T.first + 27)
            made.append(_patch("cargo", on1, w, [(-9, y), (6.5, y), (6.5, y + 17), (-9, y + 17)], cloth, 0.7, open_="t"))
            made.append(_patch("flap", on1, w, [(-9.3, y + 13), (6.8, y + 13), (6.8, y + 18.5), (-9.3, y + 18.5)], cloth, 0.35, 0.95, open_="blr"))
    front = _front_of(on2)
    if hood:
        hc, hp = hood[0], _sewn_on(hood[0], hood[1], on2["v"])
        o3, on3 = _made_up("hood", hc, hp, knit, thick=0.42, times=2)
        made.append(o3)
        lies = on3["flat"]
        made += _hem(on3, knit, 0.36, np.abs(lies[:, 0]) < 0.35)
        for left in (True, False):  # beside the neck its edge rolls over
            made += _hem(on3, knit, 0.62, (np.abs(lies[:, 0]) < 0.35) & ((lies[:, 2] > 0) == left) & (lies[:, 1] < lies[:, 1].min() + 9), name="roll")
        dark = sum(rgb(S["color"])[:3]) < 0.12
        made += _strings(on3, _ball_tree(on2["v"], on2["f"]), RP[0][B.at["spine01"]] @ np.array([0, 0, 1.0]), _braid(S.get("strings", "#d9d6ce" if dark else "#101012")), material("#17181a", 0.35, 0.6), long=(18.3, 18.7), radius=0.16, pair=1.3, eye=(1.5, 1.2))
    if "pocket" in high:
        y = on2["flat"][:, 1].min() + 6.5
        made.append(_patch("pocket", on2, front, [(-15.5, y + 0.4), (15.5, y + 0.4), (11, y + 19), (-11, y + 19)], knit, 0.5, open_="lr"))
    if "jacket" in high:
        made += _jacket_details(on2, C, knit, seed=seed)
    if word:  # low enough on the chest that hood and cords leave it free
        _worn_word(o2, on2, front, (0.0, F.v[:, 1].max() - (26.0 if hood else 19.0)), word)
    return made


def _strap_line(tree, R, P, high, low, step=10.0):
    """Where a strap lies that runs from a shoulder (high) across chest and back to the other hip (low): round the body in one slanting plane, stretched over the hollows. Six numbers a place, in the scene."""
    mid, up, ahead = (high + low) / 2, _unit(high - low), None
    ahead = _unit(R[:, 2] - up * (R[:, 2] @ up))
    flat = []
    for a in np.radians(np.arange(0, 360, step)):
        d = up * math.cos(a) + ahead * math.sin(a)
        h = tree.ray_cast(Vector(mid + d * 70), Vector(-d), 70)
        far = 70 - h[3] if h[0] is not None else 0.0
        flat.append((far * math.sin(a), far * math.cos(a)))
    from mathutils.geometry import convex_hull_2d
    q = np.array(flat)
    q = q[convex_hull_2d([tuple(c) for c in q])]  # a strap is pulled tight: it goes straight over every hollow
    a, b = q[1] - q[0], q[2] - q[1]
    q = q if a[0] * b[1] - a[1] * b[0] > 0 else q[::-1]
    at = int(np.argmin(q[:, 1]))  # it begins and ends at the hip
    ring = np.concatenate([q[at:], q[:at + 1]])
    out, n = [], None
    line = _line(ring, 40)
    for k, c in enumerate(line):
        t = _unit(line[min(k + 1, 40)] - line[max(k - 1, 0)])
        n = np.array([t[1], -t[0]])
        w = ahead * n[0] + up * n[1]
        out.append(np.r_[_stand(mid + ahead * c[0] + up * c[1] + w * 0.35), _stand(w) * 100])
    return out


def _over_it(B, RP, outfit, v, top, C, rigid, H, seed, detail, wind):
    """What is worn over the clothes: scarf, glasses, goggles, bag."""
    made = []
    if "neck" in outfit:
        solid = [(v, B.b["f_shell"]), (top, C.faces)]
        made += _scarf(B, RP, solid, wind=wind, color=outfit["neck"]["color"], seed=seed, detail=1 if detail >= 0.3 else 0)[0]
    face, ear = _face_width(H)
    if "eyes" in outfit:
        made.append(_on_face(sunglasses(ear=ear, seed=seed, **face), H, rigid))
    if "forehead" in outfit:
        made.append(_on_face(goggles(up=45, seed=seed, **face), H, rigid))
    if "hip" in outfit:  # over the right shoulder, the bag on the left hip
        (R, P), at = RP, B.at
        f, limb = B.b["f_shell"], np.array([n.startswith(("upperarm", "lowerarm", "wrist", "finger", "metacarpal", "upperleg02", "lowerleg", "foot", "toe")) for n in B.names])[B.b["bone"][:, 0]]
        f = f[~np.where(f >= 0, limb[f], False).any(1)]  # the trunk alone: an arm or a raised thigh is not what a strap runs round
        sleeve = np.isin(C.part, [i for i, n in enumerate(C.parts) if n.startswith("sleeve")])
        tree = _ball_tree(np.concatenate([top, v]), np.concatenate([C.faces[~sleeve], np.where(f >= 0, f + len(top), -1)]))
        chest, root = R[at["spine02"]], R[at["root"]]
        high = (P[at["neck01"]] * 0.45 + P[at["upperarm01.R"]] * 0.55) + chest[:, 1] * 2
        hip = P[at["upperleg01.L"]] + root[:, 0] * 9 + root[:, 1] * 5
        line = _strap_line(tree, chest, P, high, hip)
        h = tree.ray_cast(Vector(hip + root[:, 0] * 40), Vector(-root[:, 0]), 60)
        side = np.array(h[0]) if h[0] is not None else hip
        out = _stand(root[:, 0]) * 100
        made.append(bag(tuple(_stand(side + root[:, 0] * 3.6 - np.array([0, 17.0, 0]))), turn=math.degrees(math.atan2(out[0], -out[1])), strap=line[1:-1], color=outfit["hip"]["color"], seed=seed))
    return made


def passer_by(location=(0, 0, 0), turn=0.0, seed=1, size=1.0, umbrella=False, light=None, detail=0.3):
    """Somebody who walks past, dressed for the street: every seed is another person. For streets and squares; use person() for whoever the picture is about."""
    luck = np.random.default_rng(seed * 7919 + 11)
    pick = lambda *q: q[int(luck.integers(len(q)))]
    top = pick("hoodie", "bomber jacket", "jacket", "sweater", "sweatshirt", "long-sleeved shirt", "t-shirt", "oversized t-shirt")
    legs = pick("jeans", "slim jeans", "trousers", "chinos", "cargo trousers", "joggers")
    wears = ["%s %s" % (pick("black", "charcoal", "navy", "grey", "olive", "dark red", "beige", "white", "dark green", "blue"), top), "%s %s" % (pick("black", "dark blue", "dark grey", "khaki", "blue", "charcoal"), legs), pick("white sneakers", "black sneakers", "black boots", "grey running shoes")]
    who = person((0, 0, 0), 0, sex="man", age=int(luck.integers(20, 62)), looks=pick("east asian", "european", "african", "south asian", "latin", "middle eastern", "mixed"), wears=wears, pose=pick("walk", "walk", "walk", "stand"),
                 hair=pick("messy", "swept", "comma", "crop", "buzz", "slick", "side part"), mood="calm", face=int(luck.integers(1, 9999)), seed=seed, detail=detail)
    who.matrix_basis = Matrix.Translation(tuple(location)) @ Matrix.Rotation(math.radians(turn), 4, "Z") @ Matrix.Diagonal((size, size, size, 1))
    return who
