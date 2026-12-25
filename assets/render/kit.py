# Things with all their small parts, written as code: an air conditioner has a fan behind wires, brackets, pipes and a label.
# put('ac unit', ...) stands one there, building() and road() use hundreds of them, and every one is dirty in its corners,
# bare on its edges and streaked by rain. haze(), rain() and film() are the air and the camera. Sizes are metres.
# Runs after layers.py and shelf.py, in the same space.
import numpy as np


# What parts are made of ---------------------------------------------------------------------------------------------------
_looks, _first = {}, {}
_DIRT, _BARE, _SOOT = "#1d1711", "#9a9da1", "#0f0d0b"
_KINDS = {  # roughness, metal, bare edges, dirt, runs, unevenness, and how it is laid: length, height, shift and joint
    "paint": (0.42, 0.0, 0.55, 0.55, 0.55, 0.6), "plastic": (0.38, 0.0, 0.0, 0.45, 0.30, 0.4), "steel": (0.34, 1.0, 0.0, 0.55, 0.45, 0.6), "zinc": (0.52, 1.0, 0.0, 0.60, 0.60, 0.8),
    "dark": (0.45, 0.6, 0.35, 0.45, 0.40, 0.5), "rubber": (0.72, 0.0, 0.0, 0.45, 0.20, 0.5), "concrete": (0.86, 0.0, 0.0, 0.70, 0.75, 1.6), "plaster": (0.90, 0.0, 0.0, 0.70, 0.80, 1.3),
    "copper": (0.38, 1.0, 0.0, 0.60, 0.40, 0.6), "wood": (0.62, 0.0, 0.0, 0.50, 0.35, 1.0), "paper": (0.80, 0.0, 0.0, 0.25, 0.15, 0.2), "cloth": (0.92, 0.0, 0.0, 0.25, 0.10, 0.6), "rust": (0.88, 0.2, 0.0, 0.60, 0.60, 1.8),
    "tiled": (0.30, 0.0, 0.0, 0.70, 0.80, 0.4, (0.105, 0.052, 0.5, 0.006)), "bricks": (0.88, 0.0, 0.0, 0.70, 0.60, 1.5, (0.215, 0.075, 0.5, 0.012)), "panels": (0.46, 0.35, 0.25, 0.60, 0.80, 0.6, (1.2, 0.62, 0.0, 0.010)),
    "clay": (0.90, 0.0, 0.0, 0.42, 0.18, 2.2), "stone": (0.88, 0.0, 0.0, 0.75, 0.70, 2.6), "iron": (0.52, 0.25, 0.10, 0.55, 0.50, 1.1), "chrome": (0.07, 1.0, 0.0, 0.35, 0.05, 0.12), "sign": (0.50, 0.0, 0.0, 0.40, 0.45, 0.35),
    "gloss": (0.16, 0.0, 0.10, 0.30, 0.10, 0.10), "slabs": (0.80, 0.0, 0.0, 0.60, 0.60, 1.4, (0.9, 0.9, 0.0, 0.012)),
    "smooth": (0.66, 0.0, 0.0, 0.06, 0.0, 0.10),
}
_USUAL = {"steel": "#a9adb2", "zinc": "#8d9195", "dark": "#1b1c1f", "rubber": "#141416", "concrete": "#7d7a74", "plaster": "#a8a196", "copper": "#b46a42", "wood": "#7a5533", "paper": "#d9d3c4", "rust": "#6d3a1e", "cloth": "#4a5260", "paint": "#b9b6aa", "plastic": "#d5d2c8", "tiled": "#8f9c98", "bricks": "#7c4433", "panels": "#6d757a", "slabs": "#7a7771", "gloss": "#8c1622", "clay": "#7c4433", "stone": "#9a8f7e", "iron": "#1c1b1c", "chrome": "#d4d6d8", "sign": "#e4dcc6", "smooth": "#d8d2c6"}
_WET = [0.0, 0.0, 0.25]  # how wet things are, whether rain falls, and how damp the air around lamps is


def _worn(kind_of, color, rough=0.5, metal=0.0, wear=0.4, dirt=0.5, runs=0.5, rugged=0.6, laid=None):
    """A surface that has been outside for years: uneven in colour, dirty in the corners, bare on the edges, streaked by rain.
    It goes by the place in the world, so no two copies of a thing look the same. Light that only bounces off it meets a plain
    twin of it, which is what makes a street full of these things quick to render. Marks on its points say more: 'soot' how black
    it is there, 'rusty' how far rust has come, and 'foot' that the thing stands on the ground, where mud splashes up."""
    m = material(color, roughness=rough, metallic=metal)
    g = _Nodes(m.node_tree)
    b = next(n for n in m.node_tree.nodes if n.type == "BSDF_PRINCIPLED")
    s = b.inputs
    place = g.node("NewGeometry")
    at, way = g.out(place, "Position"), g.out(place, "Normal")
    x, y, z = g.xyz(at)
    up = g.xyz(way)[2]
    big, mid, tiny = g.noise(at, 0.8, 3, 0.6), g.noise(at, 6.5, 5, 0.62), g.noise(at, 85.0, 2, 0.6)
    one = g.out(g.node("ObjectInfo"), "Random")
    wet = g.node("Value")
    wet.name = "Wet"
    wet.outputs[0].default_value = _WET[0]
    w = g.out(wet, "Value")
    base = g.shade(rgb(color)[:3], g.line(big, 0.3, 0.7, 0.76, 1.08) * g.line(one, 0, 1, 0.86, 1.08))
    base.out.node.name = "Tone"
    c, high = g.shade(base, g.line(mid, 0.3, 0.7, 0.90, 1.07)), mid * 0.7 + tiny * 0.3
    c = g.vector("MULTIPLY", c, g.vector("ADD", g.stored("tint"), (1.0, 1.0, 1.0)))
    r, me = g.line(big + tiny, 0.6, 1.4, max(0.03, rough - 0.13), min(1.0, rough + 0.16)), metal
    if laid:  # bricks, tiles or sheets, laid along the wall whichever way it stands
        long, tall, shift, joint = laid
        spot = g.node("TexCoord")
        px, py, pz = g.xyz(g.out(spot, "Object"))
        nx, _, nz = g.xyz(g.out(spot, "Normal"))
        flat = g.math("GREATER_THAN", g.math("ABSOLUTE", nz), 0.6)
        u = g.between(px, py, g.math("GREATER_THAN", g.math("ABSOLUTE", nx), 0.6))
        v = g.between(pz, py, flat) / tall
        row = g.math("FLOOR", v)
        a = u / long + g.math("FLOORED_MODULO", row, 2) * shift
        gap = lambda t, much: (0.5 - g.math("ABSOLUTE", g.math("FRACT", t) - 0.5)) * much
        inside = g.step(g.math("MINIMUM", gap(a, long), gap(v, tall)), joint * 0.35, joint * 0.35 + min(0.006, joint * 0.6))
        tone = g.chance(g.join(g.math("FLOOR", a), row, 4.0))
        c = g.blend(g.shade(rgb("#4a463f")[:3], g.line(mid, 0.3, 0.7, 0.7, 1.1)), g.shade(c, g.line(tone, 0, 1, 0.70, 1.18)), inside)
        high, r = high * 0.35 + inside * 0.65 + tone * 0.06, g.between(0.92, r, inside)
        rugged = max(rugged, 1.0)
    round_ = g.out(g.node("Bevel", {"Radius": 0.006}, samples=4), "Normal")
    if wear:
        edge = 1 - g.vector("DOT_PRODUCT", round_, way)
        bare = g.step(edge * (mid * 1.5 + 0.15), 0.035, 0.10) * wear
        spots = g.step(mid * 0.75 + tiny * 0.25, 0.68, 0.72) * wear * 0.8
        bare = g.math("MAXIMUM", bare, spots)
        c, r, me = g.blend(c, rgb(_BARE), bare), g.between(r, 0.38, bare), g.between(me, 1.0, bare)
    if runs:
        run = g.step(g.noise(g.join(x * 12, y * 12, z * 0.6), 1.0, 3, 0.62), 0.50, 0.74) * g.step(g.math("ABSOLUTE", up), 0.7, 0.3) * g.step(big, 0.38, 0.62)
        c, r = g.shade(c, 1 - run * runs * 0.62), g.between(r, 0.7, run * runs)
    if dirt:
        shut = 1 - g.out(g.node("AmbientOcclusion", {"Distance": 0.22}, samples=4), "AO")
        some = g.math("MINIMUM", shut * (mid * 2.2 + 0.2) * dirt * 1.5, 0.92)
        c, r, me = g.blend(c, rgb(_DIRT), some), g.between(r, 0.93, some), g.math("MULTIPLY", me, 1 - some)
    marked = lambda name: g.out(g.node("Attribute", attribute_type="GEOMETRY", attribute_name=name), "Fac")
    rusty, foot = marked("rusty"), marked("foot")
    if kind_of not in ("concrete", "stone", "clay", "cloth", "paper"):
        eaten = g.step(mid * 0.55 + big * 0.30 + tiny * 0.15 + rusty * 0.24, 0.655, 0.700) * g.step(rusty, 0.0, 0.05)
        c = g.blend(c, g.blend(rgb("#7a431f"), rgb("#33190d"), g.step(tiny * 0.6 + mid * 0.4, 0.42, 0.60)), eaten * 0.93)
        c = g.blend(c, rgb("#5a3118"), g.step(g.noise(g.join(x * 15, y * 15, z * 0.8), 1.0, 3, 0.6), 0.52, 0.72) * g.step(g.math("ABSOLUTE", up), 0.7, 0.3) * rusty * 0.55)
        r, me, high = g.between(r, 0.92, eaten), g.math("MULTIPLY", me, 1 - eaten), high + eaten * (tiny - 0.3) * 0.8
    lift = g.xyz(g.out(g.node("TexCoord"), "Object"))[2] + (mid - 0.5) * 0.30
    mud = foot * (g.step(lift, 0.30, 0.0) * 0.72 + g.step(tiny * 0.6 + mid * 0.4, 0.55, 0.64) * g.step(lift, 0.85, 0.10) * 0.55)
    black = g.math("MINIMUM", marked("soot") * g.line(mid * 0.7 + tiny * 0.3, 0.35, 0.65, 0.55, 1.35) + mud, 0.96)
    c, r, me = g.blend(c, rgb(_SOOT), black), g.between(r, 0.95, black), g.math("MULTIPLY", me, 1 - black)
    damp, soaks = w * g.step(up, -0.3, 0.7, 0.30, 1.0), rough > 0.78  # what soaks water up gets dark from it, and shines less
    c = g.shade(c, 1 - w * (0.10 if metal > 0.5 else 0.46 if soaks else 0.34))
    g.put(s["Base Color"], c)
    g.put(s["Roughness"], g.between(r, 0.42 if soaks else 0.16, damp * 0.55))
    g.put(s["Metallic"], me)
    g.put(s["Coat Weight"], damp * g.line(mid, 0.35, 0.65, 0.10, 0.55) if soaks else damp)
    s["Coat Roughness"].default_value = 0.24 if soaks else 0.06
    g.put(s["Normal"], g.out(g.node("Bump", {"Height": high, "Strength": min(1.0, 0.22 * rugged), "Distance": 0.012 * rugged, "Normal": round_}), "Normal"))
    plain = g.node("BsdfPrincipled", {"Base Color": g.shade(base, 0.80 if dirt else 1.0), "Metallic": metal, "Roughness": max(0.12, rough - 0.05)})
    near = g.node("MixShader", {"Fac": g.out(g.node("LightPath"), "Is Camera Ray")})
    m.node_tree.links.new(plain.outputs[0], near.inputs[1])
    m.node_tree.links.new(b.outputs[0], near.inputs[2])
    m.node_tree.links.new(near.outputs[0], next(n for n in m.node_tree.nodes if n.type == "OUTPUT_MATERIAL").inputs["Surface"])
    return m


def _glowing(color, power, jar=False):
    """Something that gives off light, such as a neon tube. The camera and mirrors see it; what it lights comes from the lamp
    that goes with it, because a thousand thin tubes would make a noisy picture. jar: it is the glass around a bulb, brightest
    where one looks straight through to the bulb."""
    m = material("#050505", roughness=0.35)
    g = _Nodes(m.node_tree)
    s = next(n for n in m.node_tree.nodes if n.type == "BSDF_PRINCIPLED").inputs
    way = g.node("LightPath")
    seen = g.math("MAXIMUM", g.out(way, "Is Camera Ray"), g.math("MAXIMUM", g.out(way, "Is Glossy Ray"), g.out(way, "Is Transmission Ray")))
    s["Emission Color"].default_value = rgb(color)
    if jar:
        place = g.node("NewGeometry")
        straight = g.math("ABSOLUTE", g.vector("DOT_PRODUCT", g.out(place, "Incoming"), g.out(place, "Normal")))
        g.put(s["Emission Color"], g.blend(rgb(color), rgb("#fff3df"), straight ** 7 * 0.75))
        seen = seen * (straight ** 5 * 0.88 + 0.12)
    g.put(s["Emission Strength"], seen * power + 0.02)
    m.cycles.emission_sampling = "NONE"
    m["plain"] = True
    return m


def _halo(color="#ffd9a0", power=0.4):
    """The soft light around a lamp in damp air: a ball that stops nothing and only adds light, most of it in its middle."""
    m = material(color, roughness=1.0)
    t = m.node_tree
    g = _Nodes(t)
    place, way = g.node("NewGeometry"), g.node("LightPath")
    straight = g.math("ABSOLUTE", g.vector("DOT_PRODUCT", g.out(place, "Incoming"), g.out(place, "Normal")))
    seen = g.math("MAXIMUM", g.out(way, "Is Camera Ray"), g.out(way, "Is Glossy Ray")) * (1 - g.out(place, "Backfacing"))
    air = g.node("Value")
    air.name = "Air"
    air.outputs[0].default_value = _WET[2]
    light_ = g.node("Emission", {"Color": rgb(color), "Strength": seen * power * g.out(air, "Value") * (straight ** 26 * 0.55 + straight ** 9 * 0.30 + straight ** 3 * 0.15)})
    both = t.nodes.new("ShaderNodeAddShader")
    t.links.new(g.node("BsdfTransparent").outputs[0], both.inputs[0])
    t.links.new(light_.outputs[0], both.inputs[1])
    t.links.new(both.outputs[0], next(n for n in t.nodes if n.type == "OUTPUT_MATERIAL").inputs["Surface"])
    m.cycles.emission_sampling = "NONE"
    m["plain"] = True
    return m


def _pane(color="#c4d6d4", clear=0.90, shine=0.05, glare=1.0, runs=0.0, smear=1.0):
    """Window glass: it mirrors at a flat angle and lets the light through, without the noise of real refraction. clear: how much
    light comes through the whole pane, in its color. A pane has two faces, so each of them takes the root of that. shine: how
    much it mirrors when seen straight on; a dark room behind old glass looks like 0.3. glare: less than 1 takes from all mirroring,
    as a filter before the lens does. runs: how much rain runs down it, 0 to 1. smear: how much its smears blur what it mirrors."""
    m = material("#ffffff", roughness=0.04, metallic=1.0)
    g = _Nodes(m.node_tree)
    s = next(n for n in m.node_tree.nodes if n.type == "BSDF_PRINCIPLED")
    end = next(n for n in m.node_tree.nodes if n.type == "OUTPUT_MATERIAL")
    place = g.node("NewGeometry")
    blur, smear = 0.10 * smear, g.noise(g.out(place, "Position"), 3.0, 4, 0.65)
    g.put(s.inputs["Roughness"], g.line(smear, 0.35, 0.75, 0.01, blur))
    tint = rgb(color)[:3]
    through = g.node("BsdfTransparent", {"Color": tuple(math.sqrt(clear * v / max(tint)) for v in tint) + (1.0,)})
    film = None
    if runs:  # water that runs down: thin upright bands that mirror more, bend what they mirror, and shade what is behind them
        x, y, z = g.xyz(g.out(place, "Position"))
        sway = g.noise(g.join(x * 2, y * 2, z * 1.1), 1.0, 2) * 0.10
        thin = g.noise(g.join(x * 34 + sway * 34, y * 34, z * 0.9), 1.0, 3, 0.62)
        wide = g.noise(g.join(x * 5, y * 5, z * 0.35), 1.0, 2)
        film = g.step(thin, 0.56, 0.70) * g.line(wide, 0.35, 0.65, 0.25, 1.0) * runs
        low = g.step(thin, 0.44, 0.34) * runs
        g.put(through.inputs["Color"], g.vector("MULTIPLY", tuple(math.sqrt(clear * v / max(tint)) for v in tint), g.join(1 - low * 0.10 - film * 0.04, 1 - low * 0.09 - film * 0.03, 1 - low * 0.08 - film * 0.02)))
        g.put(s.inputs["Normal"], g.out(g.node("Bump", {"Height": thin, "Strength": 0.10 * runs, "Distance": 0.004}), "Normal"))
    mix = m.node_tree.nodes.new("ShaderNodeMixShader")
    # Not the Fresnel node: on the far face of the pane that one thinks light leaves the glass and stops all that comes askew.
    straight = g.math("ABSOLUTE", g.vector("DOT_PRODUCT", g.out(place, "Incoming"), g.out(place, "Normal")))
    part = (1 - straight) ** 5 * (1 - shine) + shine + g.step(smear, 0.55, 0.8) * 0.03
    part = g.math("MINIMUM", (part if film is None else part + film * 0.085) * glare, 1.0)
    m.node_tree.links.new(part.out, mix.inputs[0])
    m.node_tree.links.new(through.outputs[0], mix.inputs[1])
    m.node_tree.links.new(s.outputs[0], mix.inputs[2])
    m.node_tree.links.new(mix.outputs[0], end.inputs["Surface"])
    m["plain"] = True
    return m


def _room(color="#ffcf94", power=1.0, share=0.6):
    """The inside of a room seen through a window: lit in some windows and dark in others, each in its own shade. The mark 'tint'
    says how much light reaches a point and which colour it is (see _lit_room in parts.py)."""
    m = material(color, roughness=0.9)
    g = _Nodes(m.node_tree)
    s = next(n for n in m.node_tree.nodes if n.type == "BSDF_PRINCIPLED").inputs
    one = g.out(g.node("ObjectInfo"), "Random")
    at = g.out(g.node("NewGeometry"), "Position")
    on = g.math("LESS_THAN", one, share) * g.line(g.chance(g.join(one * 91, one * 17, 3.0)), 0, 1, 0.35, 1.25)
    tone = g.blend(g.blend(rgb(color), rgb("#ffe0b8"), g.chance(g.join(one * 13, 1.0, one * 7))), rgb("#a8cfff"), g.math("GREATER_THAN", g.chance(g.join(one * 37, one * 5, 9.0)), 0.84))
    here = g.vector("ADD", g.stored("tint"), (1.0, 1.0, 1.0))
    g.put(s["Base Color"], g.vector("MULTIPLY", g.shade(rgb(color)[:3], 0.30), here))
    g.put(s["Emission Color"], g.vector("MULTIPLY", tone, here))
    g.put(s["Emission Strength"], on * power * g.line(g.noise(at, 1.7, 2), 0.3, 0.7, 0.8, 1.15))
    m.cycles.emission_sampling = "NONE"
    m["plain"] = True
    return m


def _panel(a="#22e6ff", b="#ff2e6e", power=2.0):
    """A screen of small lamps: a picture that flows from one colour into the other, in rows of dots when seen from near."""
    m = _glowing(a, power)
    g = _Nodes(m.node_tree)
    s = next(n for n in m.node_tree.nodes if n.type == "BSDF_PRINCIPLED").inputs
    x, y, z = g.xyz(g.out(g.node("TexCoord"), "Object"))
    at = g.join(x * 0.6 + y * 0.6, 0.0, z)
    flow = g.noise(at, 0.22, 2, 0.5, 0.6) + z * 0.035 + (x + y) * 0.03
    rays = g.step(g.math("SINE", (x + y) * 1.1 + z * 1.7), 0.80, 0.86) * 0.35
    c = g.blend(g.blend(rgb("#0a0b1c"), rgb(b), g.step(flow, 0.30, 0.60)), rgb(a), g.step(flow, 0.52, 0.85))
    c = g.blend(c, rgb("#ffffff"), rays * g.step(flow, 0.35, 0.7))
    line = g.math("ABSOLUTE", g.math("SINE", z * 392))
    dots = g.math("ABSOLUTE", g.math("SINE", (x + y) * 392))
    c = g.shade(c, (line * 0.55 + 0.45) * (dots * 0.45 + 0.55) * g.step(g.math("SINE", z * 2.2 + 1.3), -1.0, 0.2, 0.55, 1.0) * 1.5)
    g.put(s["Emission Color"], c)
    s["Roughness"].default_value = 0.22
    return m


def _drops():
    """Falling water: clear, and only as bright as the lamps and signs around it make it (the mark 'shine' on its points)."""
    m = material("#dfe8f2", roughness=0.2)
    t = m.node_tree
    g = _Nodes(t)
    both = t.nodes.new("ShaderNodeAddShader")
    t.links.new(g.node("BsdfTransparent", {"Color": (0.90, 0.91, 0.93, 1.0)}).outputs[0], both.inputs[0])
    t.links.new(g.node("Emission", {"Color": g.stored("shine"), "Strength": 1.0}).outputs[0], both.inputs[1])
    t.links.new(both.outputs[0], next(n for n in t.nodes if n.type == "OUTPUT_MATERIAL").inputs["Surface"])
    m.cycles.emission_sampling = "NONE"
    m["plain"] = True
    return m


def _look(name):
    """A surface by its words: 'steel', 'paint #b33a2e', 'plastic', 'glow #ff2e88 12', 'glass', 'room #ffcf94 2 0.6'. One that ends
    in 'dry' stays dry when it rains, as things in a room do."""
    if name not in _looks and name.endswith(" dry"):
        m = _look(name[:-4])
        if m.node_tree.nodes.get("Wet") is not None:
            m = m.copy()
            m.node_tree.nodes["Wet"].outputs[0].default_value, m["dry"], m.name = 0.0, True, name
        _looks[name] = m
    if name not in _looks:
        kind, *said = name.split()
        color = next((w for w in said if w.startswith("#")), None)
        numbers = [float(w) for w in said if not w.startswith("#")]
        if kind == "glow":
            m = _glowing(color or "#ffffff", numbers[0] if numbers else 5.0)
        elif kind == "jar":
            m = _glowing(color or "#ffc98a", numbers[0] if numbers else 9.0, True)
        elif kind == "halo":
            m = _halo(color or "#ffd9a0", *numbers[:1])
        elif kind == "screen":
            tones = [w for w in said if w.startswith("#")]
            m = _panel(*tones[:2], *numbers[:1])
        elif kind == "glass":
            m = _pane(color or "#c4d6d4", *numbers[:5])
        elif kind == "room":
            m = _room(color or "#ffcf94", *numbers[:2])
        elif kind == "rain":
            m = _drops()
        elif kind == "leaf":
            m = _leafy(color or "#7d8f3a", *numbers[:1])
        elif kind == "sheer":
            m = _leafy(color or "#cfc7bd", *(numbers[:1] or [0.55]), True)
        elif kind == "timber":
            m = _timber(color or "#b98f66", *numbers[:1])
        elif kind == "black":
            m = material("#050506", roughness=0.8)
            m["plain"] = True
        elif kind == "mirror":
            m = material(color or "#dfe3e6", metallic=1.0, roughness=0.03)
            m["plain"] = True
        elif kind in _KINDS:
            if kind not in _first:
                _first[kind] = _worn(kind, _USUAL[kind], *_KINDS[kind])
            m = _first[kind].copy()
            m.node_tree.nodes["Tone"].inputs[0].default_value = rgb(color or _USUAL[kind])[:3]
        else:
            raise ValueError("There is no such look: %r" % name)
        m.name = name
        _looks[name] = m
    return _looks[name]


# Building one thing out of many parts ---------------------------------------------------------------------------------------
def _box_net():
    """A box with cut edges: which of its 24 points make its 26 sides."""
    at = lambda c, a: ((c[0] > 0) * 4 + (c[1] > 0) * 2 + (c[2] > 0)) * 3 + a
    signs = [(x, y, z) for x in (-1, 1) for y in (-1, 1) for z in (-1, 1)]
    spots = np.array([[c[k] * (1.0 if k == a else 0.8) for k in range(3)] for c in signs for a in range(3)])
    quads, tris = [], []
    for a in range(3):
        b, c = (a + 1) % 3, (a + 2) % 3
        for s in (-1, 1):
            ring = []
            for sb, sc in ((-1, -1), (1, -1), (1, 1), (-1, 1)):
                k = [0, 0, 0]
                k[a], k[b], k[c] = s, sb, sc
                ring.append(at(k, a))
            quads.append(ring)
        for sb in (-1, 1):
            for sc in (-1, 1):
                ends = []
                for s in (-1, 1):
                    k = [0, 0, 0]
                    k[a], k[b], k[c] = s, sb, sc
                    ends.append(k)
                quads.append([at(ends[0], b), at(ends[1], b), at(ends[1], c), at(ends[0], c)])
    tris = [[at(c, 0), at(c, 1), at(c, 2)] for c in signs]
    for some in (quads, tris):
        for ring in some:
            p = spots[ring]
            if np.dot(np.cross(p[1] - p[0], p[2] - p[0]), p.mean(0)) < 0:
                ring.reverse()
    return np.array(signs, float), np.array(quads), np.array(tris)


_BOX = _box_net()
_words = {}  # letters that were made once


class _Parts:
    """One thing out of many small parts, as one mesh: p.box((0, 0, 1), (2, 1, 1), 'steel'). Each part says what it is made of."""

    def __init__(self, seed=1):
        self.verts, self.faces, self.names, self.n, self.marks = [], [], [], 0, []
        self.chance, self.places, self.lamps = random.Random(seed), [], []
        self.dry, self.guests = False, []  # dry: True for what stands in a room, so that rain does not wet it

    def here(self, at=(0, 0, 0), turn=(0, 0, 0), size=1.0):
        """Until back() is called, everything is put relative to this place."""
        self.places.append((np.array(Euler([math.radians(a) for a in turn]).to_matrix()), np.array(at, float), size))
        return self

    def back(self):
        self.places.pop()
        return self

    def add(self, verts, faces, look, soft=False, tint=None, soot=None, **marks):
        """tint: for every point how much lighter (0.2) or darker (-0.2) it is, one number or one each for red, green and blue.
        soot: for every point how black it is, 0 to 1. marks: any other numbers a surface wants to know about its points."""
        v = np.asarray(verts, float)
        for name, much in (("tint", tint), ("soot", soot), *marks.items()):
            if much is not None:
                much = np.asarray(much, float)
                self.marks.append((name, self.n, np.broadcast_to(much.reshape(-1, 1) if much.ndim == 1 else much, (len(v), 3 if name in ("tint", "shine", "place") else 1))))
        for r, at, s in reversed(self.places):
            v = (v * s) @ r.T + at
        if look not in self.names:
            self.names.append(look)
        self.verts.append(v)
        self.sides(faces, look, soft, self.n)
        self.n += len(v)
        return self

    def sides(self, faces, look, soft, first):
        """Faces between points that are there already. first: the number of the first of them."""
        what = self.names.index(look)
        for some in faces if isinstance(faces, tuple) else (faces,):
            if isinstance(some, np.ndarray):
                self.faces.append((some + first, what, soft))
            else:
                by = {}
                for f in some:
                    by.setdefault(len(f), []).append(f)
                self.faces += [(np.array(same) + first, what, soft) for same in by.values()]

    def box(self, at, size, look, turn=None, edge=None):
        signs, quads, tris = _BOX
        half = np.array(size, float) / 2
        e = min(half.min() * 0.45, 0.006 if edge is None else edge)
        v = np.repeat(signs * (half - e), 3, axis=0)
        v[np.arange(24), np.tile(np.arange(3), 8)] += np.repeat(signs, 3, axis=0)[np.arange(24), np.tile(np.arange(3), 8)] * e
        if turn is not None:
            v = v @ np.array(Euler([math.radians(a) for a in turn]).to_matrix()).T
        return self.add(v + np.array(at, float), (quads, tris), look)

    def tube(self, points, r, look, sides=8, closed=False):
        """A pipe, a wire or a rod through the points, with round corners where there are enough of them."""
        p = np.array(points, float)
        n = len(p)
        ahead = np.roll(p, -1, 0) - p if closed else np.vstack([p[1:] - p[:-1], p[-1:] - p[-2:-1]])
        ahead /= np.maximum(np.linalg.norm(ahead, axis=1, keepdims=True), 1e-9)
        way = ahead + np.roll(ahead, 1, 0) if closed else np.vstack([ahead[:1], ahead[1:] + ahead[:-1]])
        way /= np.maximum(np.linalg.norm(way, axis=1, keepdims=True), 1e-9)
        side = np.cross(way[0], (0, 0, 1) if abs(way[0][2]) < 0.9 else (1, 0, 0))
        ring = np.arange(sides) * 2 * np.pi / sides
        out = []
        for i in range(n):
            side = side - way[i] * np.dot(side, way[i])
            side /= max(np.linalg.norm(side), 1e-9)
            other = np.cross(way[i], side)
            size = r[i] if isinstance(r, (list, tuple)) else r
            out.append(p[i] + size * (np.cos(ring)[:, None] * side + np.sin(ring)[:, None] * other))
        v = np.concatenate(out)
        a = np.arange(sides)
        b = np.roll(a, -1)
        last = n if closed else n - 1
        quads = np.concatenate([np.stack([a + i * sides, b + i * sides, b + (i + 1) % n * sides, a + (i + 1) % n * sides], 1) for i in range(last)])
        self.add(v, quads, look, True)
        if not closed:
            self.sides(np.stack([a[::-1], a + len(v) - sides]), look, False, self.n - len(v))
        return self

    def bent(self, points, r, look, sides=8, corner=None):
        """A pipe that goes round its corners."""
        corner = corner or r * 3
        p = [np.array(q, float) for q in points]
        out = [p[0]]
        for a, b, c in zip(p, p[1:], p[2:]):
            one, two = a - b, c - b
            cut = min(corner, np.linalg.norm(one) * 0.49, np.linalg.norm(two) * 0.49)
            s, e = b + one / max(np.linalg.norm(one), 1e-9) * cut, b + two / max(np.linalg.norm(two), 1e-9) * cut
            out += [s * (1 - t) ** 2 + b * 2 * t * (1 - t) + e * t * t for t in (0, 0.25, 0.5, 0.75, 1)]
        return self.tube([*out, p[-1]], r, look, sides)

    def round(self, line, at, look, turn=None, sides=20, soft=True, open=False):
        """A round part turned from its outline: [(how wide from the middle, how high), ...]. An outline that starts at its foot
        and ends at its top is closed there; one that goes back down inside, or an open one, stays a ring."""
        line, ring = [(float(r), float(z)) for r, z in line], np.arange(sides) * 2 * np.pi / sides
        v = np.concatenate([np.stack([r * np.cos(ring), r * np.sin(ring), np.full(sides, float(z))], 1) for r, z in line])
        a, b = np.arange(sides), np.roll(np.arange(sides), -1)
        quads = np.concatenate([np.stack([a + i * sides, b + i * sides, b + (i + 1) * sides, a + (i + 1) * sides], 1) for i in range(len(line) - 1)])
        low, high = min(z for _, z in line), max(z for _, z in line)
        open = open or high - low < 1e-6  # a flat disc needs no lid: two of them in one place would tear each other
        ends = [(a[::-1]).tolist()] * (line[0][0] > 1e-6 and line[0][1] < low + 1e-6 and not open) + [(a + (len(line) - 1) * sides).tolist()] * (line[-1][0] > 1e-6 and line[-1][1] > high - 1e-6 and not open)
        if turn is not None:
            v = v @ np.array(Euler([math.radians(t) for t in turn]).to_matrix()).T
        self.add(v + np.array(at, float), quads, look, soft)
        if ends:
            self.sides(ends, look, False, self.n - len(v))
        return self

    def rod(self, a, b, r, look, sides=8):
        return self.tube([a, b], r, look, sides)

    def hoop(self, at, radius, r, look, flat="y", n=28, sides=6):
        """A ring that lies flat to one axis: 'y' for one seen from the front, 'z' for one on the ground."""
        return self.tube(_circle(radius, n, flat) + np.array(at, float), r, look, sides, True)

    def frame(self, at, size, wide, deep, look):
        """Four bars around an opening, (width, height), seen from the front."""
        (w, h), (x, y, z) = size, at
        for s in (-1, 1):
            self.box((x + s * (w - wide) / 2, y, z), (wide, deep, h), look)
            self.box((x, y, z + s * (h - wide) / 2), (w - wide * 2, deep * 0.94, wide), look)
        return self

    def sheet(self, f, nu, nv, look, soft=True):
        """A bent sheet: f(u, v) says where each spot of it is, u and v from 0 to 1."""
        u, v = np.meshgrid(np.linspace(0, 1, nu + 1), np.linspace(0, 1, nv + 1))
        x, y, z = f(u.ravel(), v.ravel())
        i = (np.arange(nv)[:, None] * (nu + 1) + np.arange(nu)).ravel()
        return self.add(np.stack([x + 0 * u.ravel(), y + 0 * u.ravel(), z + 0 * u.ravel()], 1), np.stack([i, i + 1, i + nu + 2, i + nu + 1], 1), look, soft)

    def lamp(self, at, power, color="#ffffff", size=0.3, tall=None, to=None):
        """The light a glowing part gives: a flat one that shines towards `to`, or a round one."""
        for r, t, s in reversed(self.places):
            at, to = tuple(r @ (np.array(at) * s) + t), None if to is None else tuple(r @ (np.array(to) * s) + t)
        self.lamps.append((at, power, color, size, tall, to))
        return self

    def plate(self, points, at, thick, look, turn=None):
        """A flat part with any outline, (right, up), that looks towards the front."""
        n = len(points)
        v = np.array([(x, s * thick / 2, z) for s in (-1, 1) for x, z in points], float)
        area = sum(points[i][0] * points[(i + 1) % n][1] - points[(i + 1) % n][0] * points[i][1] for i in range(n))
        front, back_ = list(range(n)), list(range(n, 2 * n))[::-1]
        sides = [[(i + 1) % n, i, i + n, (i + 1) % n + n] for i in range(n)]
        faces = [front, back_, *sides] if area > 0 else [front[::-1], back_[::-1], *[s[::-1] for s in sides]]
        if turn is not None:
            v = v @ np.array(Euler([math.radians(t) for t in turn]).to_matrix()).T
        return self.add(v + np.array(at, float), faces, look)

    def bolts(self, spots, r=0.008, look="steel", turn=(90, 0, 0)):
        for q in spots:
            self.round([(r, 0), (r, r * 0.8), (r * 0.6, r * 1.1), (0, r * 1.1)], q, look, turn, 6, False)
        return self

    def text(self, words, at, high, look, thick=0.004, neon=0.0, down=False, turn=None, wide=None, bend=None, tint=None):
        """Letters of any script that look towards the front. neon: as thick as this tube, along the outline of the letters.
        down: one letter under the other. wide: no wider than this. bend: a function (x, z, up) for letters on a bent sheet."""
        key = (words, thick > 0, neon / high if neon else 0, down)
        if key not in _words:
            if "pen" not in _words:
                c = bpy.data.curves.new("Words", "FONT")
                c.size, c.align_x, c.align_y, c.resolution_u, c.space_line = 1.0, "CENTER", "CENTER", 5, 0.92
                _words["pen"] = bpy.data.objects.new("Words", c)
            o = _words["pen"]
            c = o.data
            c.body = "\n".join(words) if down else words
            c.fill_mode, c.bevel_depth, c.bevel_resolution, c.extrude, c.offset = ("NONE", neon / high, 1, 0.0, 0.0) if neon else ("BOTH", 0.0, 0, 0.02, 0.008)
            me = bpy.data.meshes.new_from_object(o)
            v = np.empty(len(me.vertices) * 3)
            me.vertices.foreach_get("co", v)
            around, first, size = np.empty(len(me.loops), int), np.empty(len(me.polygons), int), np.empty(len(me.polygons), int)
            me.loops.foreach_get("vertex_index", around)
            me.polygons.foreach_get("loop_start", first)
            me.polygons.foreach_get("loop_total", size)
            _words[key] = (v.reshape(-1, 3), tuple(around[first[size == k][:, None] + np.arange(k)] for k in np.unique(size)))
            bpy.data.meshes.remove(me)
        v, faces = _words[key]
        if not len(v):
            return self
        size = high / 0.72
        if wide and (v[:, 0].max() - v[:, 0].min()) * size > wide:
            size = wide / (v[:, 0].max() - v[:, 0].min())
        v = np.stack([v[:, 0] * size, -v[:, 2] * (thick / 0.04 if thick and not neon else size), v[:, 1] * size], 1)
        if turn is not None:
            v = v @ np.array(Euler([math.radians(t) for t in turn]).to_matrix()).T
        if bend is not None:
            v = bend(v[:, 0] + at[0], v[:, 2] + at[2], -v[:, 1])
            at = (0, at[1], 0)
        return self.add(v + np.array(at, float), faces, look, bool(neon), tint=tint)

    def bow(self, radius):
        """Bends what was built along y into a curve: radius in metres, more than 0 to the right. Where a point lay before stays in
        the mark 'place', for surfaces that draw lines along the way."""
        flat = np.concatenate(self.verts)
        self.marks.append(("place", 0, flat))
        self.verts = [_bowed(v, radius) for v in self.verts]
        return self

    def lent(self, me, at=(0, 0, 0), turn=(0, 0, 0), size=1.0):
        """Something that many things share, such as a plant or a clump of leaves: it stays a mesh of its own and hangs on this one."""
        self.guests.append((me, tuple(at), turn, size))
        return self

    def done(self, name):
        """The mesh of it all. Panes of glass, still water and halos become a mesh of their own: _on_its_feet() puts both there."""
        clear = [k for k, look in enumerate(self.names) if look.split()[0] in ("glass", "still", "halo")]
        panes = [f for f in self.faces if f[1] in clear]
        if not panes or len(panes) == len(self.faces):
            return self._mesh(name, self.faces)
        me = self._mesh(name, [f for f in self.faces if f[1] not in clear])
        _panes[me.name] = self._mesh(name + " glass", panes)
        return me

    def _mesh(self, name, some):
        me = bpy.data.meshes.new(name)
        size = np.concatenate([np.full(len(f), f.shape[1]) for f, _, _ in some])
        spots, around = np.concatenate(self.verts).astype(np.float32), np.concatenate([f.ravel() for f, _, _ in some]).astype(np.int32)
        looks = sorted({k for _, k, _ in some})
        if len(some) < len(self.faces):  # only the points it needs
            kept, around = np.unique(around, return_inverse=True)
            spots, around = spots[kept], around.ravel().astype(np.int32)
        me.vertices.add(len(spots))
        me.vertices.foreach_set("co", spots.ravel())
        me.loops.add(int(size.sum()))
        me.loops.foreach_set("vertex_index", around)
        me.polygons.add(len(size))
        me.polygons.foreach_set("loop_start", (np.cumsum(size) - size).astype(np.int32))
        for k in looks:
            me.materials.append(_look(self.names[k] + (" dry" if self.dry else "")))
        me.polygons.foreach_set("material_index", np.concatenate([np.full(len(f), looks.index(k), np.int32) for f, k, _ in some]))
        me.polygons.foreach_set("use_smooth", np.concatenate([np.full(len(f), k, bool) for f, _, k in some]))
        me.update(calc_edges=True)
        for name in sorted({what for what, _, _ in self.marks}):
            size = 3 if name in ("tint", "shine", "place") else 1
            every = np.zeros((self.n, size), np.float32)
            for what, first, much in self.marks:
                if what == name:
                    every[first : first + len(much)] = much
            every = every[kept] if len(some) < len(self.faces) else every
            me.attributes.new(name, "FLOAT_VECTOR" if size == 3 else "FLOAT", "POINT").data.foreach_set("vector" if size == 3 else "value", every.ravel())
        me["kit"] = len(looks) + 3
        return me


def _bowed(q, radius):
    """Places (x, y, z) beside a straight way along y, put beside a way that bends: radius more than 0 to the right."""
    q = np.asarray(q, float)
    a = q[..., 1] / radius
    return np.stack([radius - (radius - q[..., 0]) * np.cos(a), (radius - q[..., 0]) * np.sin(a), q[..., 2]], -1)


_panes = {}  # the glass of a mesh, by the name of that mesh


def _on_its_feet(me, at=(0, 0, 0), turn=(0, 0, 0), size=1.0, name=None):
    """Puts a finished mesh into the scene. turn: degrees around x, y and z, or only around z. Its glass is an object of its own
    that throws no shadow: light reaches what is behind it, and the dirt in corners does not take a pane for a wall."""
    o = bpy.data.objects.new(name or me.name, me)
    scene.collection.objects.link(o)
    turn = (0, 0, turn) if isinstance(turn, (int, float)) else turn
    o.location, o.rotation_euler, o.scale = at, [math.radians(a) for a in turn], size if isinstance(size, (tuple, list)) else (size, size, size)
    if me.name in _panes:
        clear = bpy.data.objects.new("Glass", _panes[me.name])
        scene.collection.objects.link(clear)
        clear.parent, clear.visible_shadow, clear.visible_diffuse = o, False, False
    return o


def _wild(at, scale=1.0, detail=3, seed=0):
    """Smooth chance for many places at once, about -1 to 1: for dents, stains, worn edges and uneven ground."""
    at = np.asarray(at, float) * scale
    out, much, all_ = np.zeros(len(at)), 1.0, 0.0
    for k in range(detail):
        i = np.floor(at).astype(np.int64)
        f = at - i
        f = f * f * (3 - 2 * f)
        for corner in range(1 << at.shape[1]):
            w, h = 1.0, np.full(len(at), (seed * 131 + k * 17) * 1442695040888963407 % (1 << 61), np.int64)
            for a in range(at.shape[1]):
                on = corner >> a & 1
                w = w * (f[:, a] if on else 1 - f[:, a])
                h = (h ^ (i[:, a] + on) * (73856093, 19349663, 83492791)[a]) * 6364136223846793005 + 1442695040888963407
                h = h ^ (h >> 29)
            out += w * ((h >> 20 & 0xFFFFF) / 524287.5 - 1) * much
        all_, much, at = all_ + much, much * 0.5, at * 2.03 + 17.31
    return out / all_ * 1.6


def _circle(radius, n=28, flat="y"):
    a = np.arange(n) * 2 * np.pi / n
    c, s, z = np.cos(a) * radius, np.sin(a) * radius, np.zeros(n)
    return np.stack({"y": (c, z, s), "x": (z, c, s), "z": (c, s, z)}[flat], 1)


def _hang(a, b, sag, n=14):
    """The line of a cable that hangs between two places."""
    a, b, t = np.array(a, float), np.array(b, float), np.linspace(0, 1, n)[:, None]
    line = a + (b - a) * t
    line[:, 2] -= 4 * sag * (t * (1 - t))[:, 0]
    return line


# A catalogue of parts -------------------------------------------------------------------------------------------------------
_KIT, _ready_made = {}, {}
_F = (90, 0, 0)  # a round part that points to the front


def _part(*names):
    def keep(make):
        for n in names:
            _KIT[n] = make
        return make
    return keep


def _wanted(name):
    """The part a name means: 'air conditioners' and 'AC unit' are the same thing."""
    say = " ".join(str(name).lower().replace("_", " ").replace("-", " ").split())
    for n in (say, say.rstrip("s"), say[:-2] if say.endswith("es") else say, say + "s"):
        if n in _KIT:
            return n
    words = set(say.split())
    close = sorted((k for k in _KIT if set(k.split()) & words or set(w.rstrip("s") for w in words) & set(k.split())), key=lambda k: (-len(set(k.split()) & words), len(k)))
    if close:
        return close[0]
    raise ValueError("put() has no %r. It has: %s" % (name, ", ".join(sorted({min((n for n in _KIT if _KIT[n] is f), key=lambda n: list(_KIT).index(n)) for f in _KIT.values()}))))


def put(name, location=(0, 0, 0), turn=0, size=1.0, seed=None, **said):
    """One finished thing with all its small parts, at its true size. Its front looks towards -y; turn: degrees around.
    Things for walls hang with their back at the place given, things for the ground stand there."""
    if isinstance(location, list):
        return [put(name, q[:3], q[3] if len(q) > 3 else turn, size, None if seed is None else seed + i, **said) for i, q in enumerate(location)]
    name = _wanted(name)
    kind = (int(abs(location[0] * 7.3 + location[1] * 3.1 + location[2] * 5.7) * 10) if seed is None else seed) % 3
    key = (name, kind, repr(sorted(said.items())))
    if key not in _ready_made:
        p = _Parts(kind * 97 + sum(map(ord, name)))
        _KIT[name](p, **said)
        q = np.concatenate([[v.min(0), v.max(0)] for v in p.verts if len(v)])
        if q[:, 2].min() > -0.045 and q[:, 1].min() < -0.02 and q[:, 1].max() > 0.02:  # it stands on the ground
            p.marks.append(("foot", 0, np.ones((p.n, 1))))
        _ready_made[key] = (p.done(name.title()), [_lamp(*one) for one in p.lamps], p.guests)
    me, lamps, guests = _ready_made[key]
    obj = _on_its_feet(me, location, turn, size, name.title())
    for one in guests:
        _on_its_feet(*one).parent = obj
    for data, at, way in lamps:
        o = bpy.data.objects.new("Lamp", data)
        scene.collection.objects.link(o)
        o.parent, o.location, o.rotation_euler = obj, at, way
        o.visible_camera = o.visible_glossy = False
    return obj


def _lamp(at, power, color, size, tall, to):
    data = bpy.data.lights.new("Lamp", "POINT" if to is None else "AREA")
    data.energy, data.color = power, rgb(color)[:3]
    if to is None:
        data.shadow_soft_size = size
        return data, at, (0, 0, 0)
    data.size = size
    if tall:
        data.shape, data.size_y = "RECTANGLE", tall
    return data, at, (Vector(to) - Vector(at)).to_track_quat("-Z", "Y").to_euler()
