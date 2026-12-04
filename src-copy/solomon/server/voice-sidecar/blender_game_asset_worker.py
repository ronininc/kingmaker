#!/usr/bin/env python3
"""Sovereign procedural GAME-ASSET modeling pipeline (Blender, reference-first, hard-surface).

No downloads, no network. Every asset is built to real proportions from a spec
(object type + numeric parameters) using a reusable hard-surface toolkit, then
smart-UV'd, given a small PBR material set, framed under a 3-point studio rig on a
soft gradient world, beauty-rendered in Cycles, and exported to glTF (.glb) so it
drops straight into a game engine.

The worker is GENERAL: build_asset(spec) dispatches by spec["objectType"] to the
right builder. Adding a new object type = a new builder + a catalog entry
(see server/src/runtime/game-asset-catalog.ts).

Usage (invoked by Blender):
  blender --background --python blender_game_asset_worker.py -- \
      --objecttype crate --params '{"seed":7}' \
      --output /tmp/crate.png --export /tmp/crate.glb \
      --width 1000 --height 800 --samples 96

Only local numeric/string parameters are honoured. Nothing from params is executed.
"""

from __future__ import annotations

import argparse
import json
import math
import random
import sys
from pathlib import Path

import bmesh
import bpy
import mathutils

# ---------------------------------------------------------------------------
# Small deterministic parameter helpers
# ---------------------------------------------------------------------------

RNG = random.Random(0)


def num(params: dict, key: str, fallback: float, low: float, high: float) -> float:
    try:
        value = float(params.get(key, fallback))
    except (TypeError, ValueError):
        value = fallback
    if value != value:  # NaN guard
        value = fallback
    return min(high, max(low, value))


def ival(params: dict, key: str, fallback: int, low: int, high: int) -> int:
    return int(round(num(params, key, float(fallback), float(low), float(high))))


def jitter(scale: float) -> float:
    return (RNG.random() * 2.0 - 1.0) * scale


# ---------------------------------------------------------------------------
# Scene reset
# ---------------------------------------------------------------------------

def reset_scene() -> None:
    bpy.ops.object.select_all(action="SELECT")
    bpy.ops.object.delete(use_global=False)
    for block in (bpy.data.meshes, bpy.data.materials, bpy.data.lights, bpy.data.cameras):
        for item in list(block):
            if item.users == 0:
                block.remove(item)


# ---------------------------------------------------------------------------
# PBR materials (a small set per asset)
# ---------------------------------------------------------------------------

def pbr(name: str, base, metallic: float, roughness: float, emission=None, emission_strength: float = 0.0,
        bump: float = 0.0, bump_scale: float = 18.0, bump_detail: float = 2.0, rough_var: float = 0.0,
        color_var: float = 0.0, color_var_scale: float = 4.0):
    """Principled material. `bump` adds a procedural Noise->Bump micro-surface (the single biggest cure
    for the flat 'clay' read) and `rough_var` scatters roughness with the same noise, so real materials
    catch highlights unevenly the way wood/stone/metal do. `color_var` mixes the base color between a
    darker and a lighter tone with a low-frequency noise, so a stone wall's bricks and a crate's planks
    read tone-to-tone like real material instead of one flat color. Fully procedural — no texture files."""
    mat = bpy.data.materials.new(name)
    mat.use_nodes = True
    nt = mat.node_tree
    bsdf = nt.nodes.get("Principled BSDF")
    if bsdf is not None:
        rgba = (base[0], base[1], base[2], 1.0)
        bsdf.inputs["Base Color"].default_value = rgba
        bsdf.inputs["Metallic"].default_value = metallic
        bsdf.inputs["Roughness"].default_value = roughness
        if color_var > 0.0:
            cnoise = nt.nodes.new("ShaderNodeTexNoise")
            cnoise.inputs["Scale"].default_value = color_var_scale
            if "Detail" in cnoise.inputs:
                cnoise.inputs["Detail"].default_value = 2.0
            lo = tuple(max(0.0, c * (1.0 - color_var)) for c in base)
            hi = tuple(min(1.0, c * (1.0 + color_var)) for c in base)
            mix = nt.nodes.new("ShaderNodeMixRGB")
            mix.inputs["Color1"].default_value = (lo[0], lo[1], lo[2], 1.0)
            mix.inputs["Color2"].default_value = (hi[0], hi[1], hi[2], 1.0)
            nt.links.new(cnoise.outputs["Fac"], mix.inputs["Fac"])
            nt.links.new(mix.outputs["Color"], bsdf.inputs["Base Color"])
        if "Emission Color" in bsdf.inputs and emission is not None:
            bsdf.inputs["Emission Color"].default_value = (emission[0], emission[1], emission[2], 1.0)
            bsdf.inputs["Emission Strength"].default_value = emission_strength
        if bump > 0.0 or rough_var > 0.0:
            noise = nt.nodes.new("ShaderNodeTexNoise")
            noise.inputs["Scale"].default_value = bump_scale
            if "Detail" in noise.inputs:
                noise.inputs["Detail"].default_value = bump_detail
            fac = noise.outputs["Fac"]
            if bump > 0.0:
                bnode = nt.nodes.new("ShaderNodeBump")
                bnode.inputs["Strength"].default_value = bump
                if "Distance" in bnode.inputs:
                    bnode.inputs["Distance"].default_value = 0.03
                nt.links.new(fac, bnode.inputs["Height"])
                nt.links.new(bnode.outputs["Normal"], bsdf.inputs["Normal"])
            if rough_var > 0.0:
                rr = nt.nodes.new("ShaderNodeMapRange")
                rr.inputs["To Min"].default_value = max(0.0, roughness - rough_var)
                rr.inputs["To Max"].default_value = min(1.0, roughness + rough_var)
                nt.links.new(fac, rr.inputs["Value"])
                nt.links.new(rr.outputs["Result"], bsdf.inputs["Roughness"])
    mat.diffuse_color = (base[0], base[1], base[2], 1.0)
    return mat


def assign(obj, mat) -> None:
    obj.data.materials.clear()
    obj.data.materials.append(mat)


# ---------------------------------------------------------------------------
# Hard-surface toolkit (reusable helpers)
# ---------------------------------------------------------------------------

def add_box(name: str, size, location=(0.0, 0.0, 0.0)):
    """A clean 6-quad box of exact dimensions (size = full extents in x,y,z)."""
    bpy.ops.mesh.primitive_cube_add(size=1.0, location=location)
    obj = bpy.context.object
    obj.name = name
    obj.scale = (max(size[0], 1e-4), max(size[1], 1e-4), max(size[2], 1e-4))
    apply_transform(obj, scale=True)
    return obj


def add_cylinder(name: str, radius: float, depth: float, verts: int = 24, location=(0.0, 0.0, 0.0), cap="NGON"):
    bpy.ops.mesh.primitive_cylinder_add(
        vertices=max(3, verts), radius=max(radius, 1e-4), depth=max(depth, 1e-4),
        end_fill_type=cap, location=location,
    )
    obj = bpy.context.object
    obj.name = name
    return obj


def add_ico(name: str, radius: float, subdivisions: int = 2, location=(0.0, 0.0, 0.0)):
    bpy.ops.mesh.primitive_ico_sphere_add(
        radius=max(radius, 1e-4), subdivisions=max(1, min(5, subdivisions)), location=location,
    )
    obj = bpy.context.object
    obj.name = name
    return obj


def add_torus(name: str, major: float, minor: float, location=(0.0, 0.0, 0.0), major_seg=32, minor_seg=12):
    bpy.ops.mesh.primitive_torus_add(
        major_radius=max(major, 1e-4), minor_radius=max(minor, 1e-4),
        major_segments=major_seg, minor_segments=minor_seg, location=location,
    )
    obj = bpy.context.object
    obj.name = name
    return obj


def apply_transform(obj, location=False, rotation=False, scale=False) -> None:
    bpy.ops.object.select_all(action="DESELECT")
    obj.select_set(True)
    bpy.context.view_layer.objects.active = obj
    bpy.ops.object.transform_apply(location=location, rotation=rotation, scale=scale)


def add_bevel(obj, width: float = 0.02, segments: int = 2, limit="ANGLE", angle_deg: float = 40.0):
    mod = obj.modifiers.new("Bevel", "BEVEL")
    mod.width = width
    mod.segments = segments
    mod.limit_method = limit
    mod.angle_limit = math.radians(angle_deg)
    mod.harden_normals = False
    return mod


def add_subsurf(obj, levels: int = 1, render: int = 2):
    mod = obj.modifiers.new("Subsurf", "SUBSURF")
    mod.levels = levels
    mod.render_levels = render
    return mod


def add_mirror(obj, x=False, y=False, z=False):
    mod = obj.modifiers.new("Mirror", "MIRROR")
    mod.use_axis = (x, y, z)
    return mod


def add_array(obj, count: int, offset):
    mod = obj.modifiers.new("Array", "ARRAY")
    mod.count = count
    mod.use_relative_offset = False
    mod.use_constant_offset = True
    mod.constant_offset_displace = offset
    return mod


def add_solidify(obj, thickness: float):
    mod = obj.modifiers.new("Solidify", "SOLIDIFY")
    mod.thickness = thickness
    mod.offset = 0.0
    return mod


def boolean(target, cutter, operation="DIFFERENCE"):
    mod = target.modifiers.new("Boolean", "BOOLEAN")
    mod.operation = operation
    mod.solver = "EXACT"
    mod.object = cutter
    apply_modifiers(target)
    bpy.data.objects.remove(cutter, do_unlink=True)


def apply_modifiers(obj) -> None:
    bpy.ops.object.select_all(action="DESELECT")
    obj.select_set(True)
    bpy.context.view_layer.objects.active = obj
    for mod in list(obj.modifiers):
        try:
            bpy.ops.object.modifier_apply(modifier=mod.name)
        except RuntimeError:
            obj.modifiers.remove(mod)


def shade_smooth_auto(obj, angle_deg: float = 32.0) -> None:
    bpy.ops.object.select_all(action="DESELECT")
    obj.select_set(True)
    bpy.context.view_layer.objects.active = obj
    bpy.ops.object.shade_smooth_by_angle(angle=math.radians(angle_deg))


def shade_flat(obj) -> None:
    bpy.ops.object.select_all(action="DESELECT")
    obj.select_set(True)
    bpy.context.view_layer.objects.active = obj
    bpy.ops.object.shade_flat()


def join_objects(objs, name: str):
    objs = [o for o in objs if o is not None]
    bpy.ops.object.select_all(action="DESELECT")
    for obj in objs:
        obj.select_set(True)
    bpy.context.view_layer.objects.active = objs[0]
    if len(objs) > 1:
        bpy.ops.object.join()
    result = bpy.context.view_layer.objects.active
    result.name = name
    return result


def bounds_world(obj):
    corners = [obj.matrix_world @ mathutils.Vector(c) for c in obj.bound_box]
    mn = mathutils.Vector((min(c.x for c in corners), min(c.y for c in corners), min(c.z for c in corners)))
    mx = mathutils.Vector((max(c.x for c in corners), max(c.y for c in corners), max(c.z for c in corners)))
    return mn, mx


def set_origin(obj, mode: str = "base") -> None:
    """Set a game-sensible pivot then seat the asset at world origin.

    mode 'base'   -> bottom-centre (props / architecture / nature).
    mode 'center' -> volumetric centre (mechanical / weapon grip).
    """
    bpy.ops.object.select_all(action="DESELECT")
    obj.select_set(True)
    bpy.context.view_layer.objects.active = obj
    mn, mx = bounds_world(obj)
    cx = (mn.x + mx.x) * 0.5
    cy = (mn.y + mx.y) * 0.5
    cz = mn.z if mode == "base" else (mn.z + mx.z) * 0.5
    scene = bpy.context.scene
    scene.cursor.location = (cx, cy, cz)
    bpy.ops.object.origin_set(type="ORIGIN_CURSOR")
    scene.cursor.location = (0.0, 0.0, 0.0)
    obj.location = (0.0, 0.0, 0.0)
    apply_transform(obj, location=True)
    if mode == "base":
        # seat on the ground plane
        mn2, _ = bounds_world(obj)
        obj.location = (0.0, 0.0, -mn2.z)
        apply_transform(obj, location=True)


def smart_uv(obj) -> None:
    bpy.ops.object.select_all(action="DESELECT")
    obj.select_set(True)
    bpy.context.view_layer.objects.active = obj
    bpy.ops.object.mode_set(mode="EDIT")
    bpy.ops.mesh.select_all(action="SELECT")
    try:
        bpy.ops.uv.smart_project(angle_limit=math.radians(66), island_margin=0.02)
    except RuntimeError:
        pass
    bpy.ops.object.mode_set(mode="OBJECT")


def mesh_metrics(obj) -> dict:
    mesh = obj.data
    mesh.calc_loop_triangles()
    mn, mx = bounds_world(obj)
    return {
        "vertices": len(mesh.vertices),
        "faces": len(mesh.polygons),
        "triangles": len(mesh.loop_triangles),
        "dimensions": [round(mx.x - mn.x, 4), round(mx.y - mn.y, 4), round(mx.z - mn.z, 4)],
    }


# ---------------------------------------------------------------------------
# Builders: PROPS
# ---------------------------------------------------------------------------

WOOD = lambda: pbr("Wood", (0.34, 0.20, 0.09), 0.0, 0.62, bump=0.38, bump_scale=9.0, bump_detail=5.0, rough_var=0.12, color_var=0.28, color_var_scale=3.0)
WOOD_DARK = lambda: pbr("WoodDark", (0.22, 0.12, 0.05), 0.0, 0.68, bump=0.38, bump_scale=9.0, bump_detail=5.0, rough_var=0.12, color_var=0.28, color_var_scale=3.0)
IRON = lambda: pbr("Iron", (0.09, 0.09, 0.10), 0.85, 0.42, bump=0.14, bump_scale=40.0, rough_var=0.14)
STONE = lambda: pbr("Stone", (0.20, 0.195, 0.18), 0.0, 0.86, bump=0.72, bump_scale=6.0, bump_detail=8.0, rough_var=0.12, color_var=0.4, color_var_scale=5.0)
ROCKMAT = lambda: pbr("Rock", (0.165, 0.16, 0.15), 0.0, 0.92, bump=0.75, bump_scale=5.0, bump_detail=9.0, rough_var=0.12, color_var=0.36, color_var_scale=3.5)
BARK = lambda: pbr("Bark", (0.26, 0.16, 0.09), 0.0, 0.72, bump=0.55, bump_scale=7.0, bump_detail=6.0, rough_var=0.1, color_var=0.3, color_var_scale=4.0)
LEAF = lambda: pbr("Leaf", (0.16, 0.34, 0.12), 0.0, 0.66, bump=0.22, bump_scale=22.0, rough_var=0.12, color_var=0.35, color_var_scale=6.0)
STEEL = lambda: pbr("Steel", (0.62, 0.63, 0.66), 0.9, 0.22, bump=0.05, bump_scale=60.0, rough_var=0.08)
BRASS = lambda: pbr("Brass", (0.62, 0.44, 0.16), 0.85, 0.34, bump=0.05, bump_scale=52.0, rough_var=0.08)
LEATHER = lambda: pbr("Leather", (0.16, 0.09, 0.05), 0.0, 0.6, bump=0.3, bump_scale=32.0, bump_detail=4.0, rough_var=0.12)
HULL = lambda: pbr("Hull", (0.30, 0.33, 0.37), 0.72, 0.38, bump=0.07, bump_scale=45.0, rough_var=0.1)
HULL_DARK = lambda: pbr("HullDark", (0.12, 0.13, 0.15), 0.6, 0.5, bump=0.07, bump_scale=45.0, rough_var=0.1)
GLOW = lambda: pbr("Glow", (0.05, 0.5, 0.6), 0.0, 0.3, emission=(0.1, 0.85, 1.0), emission_strength=6.0)


def build_crate(params: dict):
    """Wooden crate: corner posts + top/bottom rails + plank slats + iron corner brackets."""
    w = num(params, "width", 0.9, 0.4, 1.6)
    d = num(params, "depth", 0.9, 0.4, 1.6)
    h = num(params, "height", 0.9, 0.4, 1.6)
    post = num(params, "postThickness", 0.09, 0.05, 0.14)
    planks = ival(params, "planks", 4, 3, 6)

    wood = WOOD()
    wood_dark = WOOD_DARK()
    iron = IRON()
    parts = []

    hw, hd = w * 0.5, d * 0.5
    # four vertical corner posts
    for sx in (-1, 1):
        for sy in (-1, 1):
            p = add_box("Post", (post, post, h), (sx * (hw - post * 0.5), sy * (hd - post * 0.5), h * 0.5))
            add_bevel(p, width=0.008, segments=2)
            apply_modifiers(p)
            assign(p, wood_dark)
            parts.append(p)

    # top & bottom rails around all four sides
    rail = post * 0.9
    for z in (rail * 0.5, h - rail * 0.5):
        for sy in (-1, 1):
            r = add_box("RailX", (w - post * 2, rail, rail), (0, sy * (hd - rail * 0.5), z))
            add_bevel(r, width=0.006, segments=2)
            apply_modifiers(r)
            assign(r, wood_dark)
            parts.append(r)
        for sx in (-1, 1):
            r = add_box("RailY", (rail, d - post * 2, rail), (sx * (hw - rail * 0.5), 0, z))
            add_bevel(r, width=0.006, segments=2)
            apply_modifiers(r)
            assign(r, wood_dark)
            parts.append(r)

    # plank slats on the four walls (leave a gap between planks so it reads as boards)
    gap = 0.014
    field_h = h - rail * 2
    plank_h = (field_h - gap * (planks - 1)) / planks
    plank_t = post * 0.55
    for i in range(planks):
        z = rail + plank_h * 0.5 + i * (plank_h + gap)
        # +/-Y walls (run along X)
        for sy in (-1, 1):
            pl = add_box("PlankX", (w - post * 1.6, plank_t, plank_h), (0, sy * (hd - plank_t * 0.5), z))
            add_bevel(pl, width=0.006, segments=2)
            apply_modifiers(pl)
            assign(pl, wood)
            parts.append(pl)
        # +/-X walls (run along Y)
        for sx in (-1, 1):
            pl = add_box("PlankY", (plank_t, d - post * 1.6, plank_h), (sx * (hw - plank_t * 0.5), 0, z))
            add_bevel(pl, width=0.006, segments=2)
            apply_modifiers(pl)
            assign(pl, wood)
            parts.append(pl)

    # a lid: two crossed planks on top
    lid = add_box("Lid", (w - post * 1.4, d - post * 1.4, plank_t), (0, 0, h + plank_t * 0.4))
    add_bevel(lid, width=0.008, segments=2)
    apply_modifiers(lid)
    assign(lid, wood)
    parts.append(lid)

    # iron corner brackets (L pieces) at the 8 corners
    bt = 0.022  # bracket thickness
    bl = post * 2.4  # bracket leg length
    for sx in (-1, 1):
        for sy in (-1, 1):
            for sz in (0.0, h):
                zc = sz + (bl * 0.5 if sz == 0.0 else -bl * 0.5)
                a = add_box("BracketX", (bl, bt, bt), (sx * (hw - bl * 0.5), sy * (hd + bt * 0.2), zc + (bl * 0.5 - bt * 0.5) * (1 if sz == 0 else -1) * 0))
                a.location = (sx * (hw - bl * 0.5), sy * (hd + bt * 0.1), sz + (bt * 0.5 if sz == 0 else -bt * 0.5))
                apply_transform(a, location=True)
                add_bevel(a, width=0.004, segments=1)
                apply_modifiers(a)
                assign(a, iron)
                parts.append(a)
                b = add_box("BracketZ", (bt, bt, bl), (sx * (hw + bt * 0.1), sy * (hd + bt * 0.1), sz + (bl * 0.5 if sz == 0 else -bl * 0.5)))
                add_bevel(b, width=0.004, segments=1)
                apply_modifiers(b)
                assign(b, iron)
                parts.append(b)

    obj = join_objects(parts, "Crate")
    shade_smooth_auto(obj, 30)
    return obj, "prop", "base"


def build_barrel(params: dict):
    """Wooden barrel: bulged staved body (faceted) + iron hoops (smooth)."""
    height = num(params, "height", 1.05, 0.6, 1.6)
    r_mid = num(params, "midRadius", 0.44, 0.25, 0.7)
    r_end = num(params, "endRadius", 0.35, 0.18, r_mid)
    staves = ival(params, "staves", 18, 12, 28)
    hoops = ival(params, "hoops", 3, 2, 4)

    wood = WOOD()
    iron = IRON()

    # Build the staved body by spinning a bulged PROFILE OF EDGES (spinning bare
    # verts yields only edge-rings with no faces; edges yield a quad surface).
    mesh = bpy.data.meshes.new("BarrelBody")
    obj = bpy.data.objects.new("BarrelBody", mesh)
    bpy.context.collection.objects.link(obj)
    bm = bmesh.new()
    steps = 10
    profile_v = []
    for i in range(steps + 1):
        t = i / steps
        z = -height * 0.5 + height * t
        # cosine bulge: r_end at the ends, r_mid at the centre
        r = r_end + (r_mid - r_end) * math.sin(math.pi * t)
        profile_v.append(bm.verts.new((r, 0.0, z)))
    profile_e = [bm.edges.new((profile_v[i], profile_v[i + 1])) for i in range(steps)]
    bmesh.ops.spin(
        bm, geom=profile_v + profile_e, cent=(0, 0, 0), axis=(0, 0, 1), dvec=(0, 0, 0),
        angle=math.radians(360), steps=staves, use_duplicate=False,
    )
    bmesh.ops.remove_doubles(bm, verts=bm.verts, dist=1e-4)
    # cap the open top/bottom rims
    boundary = [e for e in bm.edges if e.is_boundary]
    if boundary:
        bmesh.ops.holes_fill(bm, edges=boundary, sides=staves + 2)
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    bm.to_mesh(mesh)
    bm.free()
    assign(obj, wood)
    # auto-smooth: the ~22 deg stave edges stay sharp (staves read) while the
    # gentler vertical bulge smooths.
    shade_smooth_auto(obj, 18)
    parts = [obj]

    # iron hoops
    for i in range(hoops):
        t = (i + 0.5) / hoops
        z = -height * 0.5 + height * t
        r = r_end + (r_mid - r_end) * math.sin(math.pi * t)
        hoop = add_torus("Hoop", major=r + 0.015, minor=0.028, location=(0, 0, z), major_seg=staves * 2, minor_seg=8)
        assign(hoop, iron)
        shade_smooth_auto(hoop, 30)
        parts.append(hoop)

    obj = join_objects(parts, "Barrel")
    return obj, "prop", "base"


# ---------------------------------------------------------------------------
# Builders: ARCHITECTURE
# ---------------------------------------------------------------------------

def build_stone_wall(params: dict):
    """Modular stone wall segment: running-bond courses of beveled blocks with variation."""
    seg_w = num(params, "width", 3.0, 1.5, 4.0)
    height = num(params, "height", 1.8, 0.8, 3.0)
    depth = num(params, "depth", 0.5, 0.3, 0.8)
    courses = ival(params, "courses", 6, 3, 10)
    block_w = num(params, "blockWidth", 0.6, 0.35, 0.9)

    stone = STONE()
    parts = []
    course_h = height / courses
    mortar = 0.02
    for c in range(courses):
        z = course_h * 0.5 + c * course_h
        offset = (block_w * 0.5) if (c % 2) else 0.0
        x = -seg_w * 0.5 + offset
        while x < seg_w * 0.5 - 1e-3:
            bw = min(block_w + jitter(0.08), seg_w * 0.5 - x)
            if bw < block_w * 0.35:
                x += bw
                continue
            cx = x + bw * 0.5
            bd = depth + jitter(0.04)
            bh = course_h - mortar
            block = add_box("Block", (bw - mortar, bd, bh), (cx, jitter(0.02), z))
            block.rotation_euler = (jitter(0.03), jitter(0.03), jitter(0.03))
            apply_transform(block, rotation=True)
            add_bevel(block, width=0.02 + RNG.random() * 0.02, segments=2)
            apply_modifiers(block)
            assign(block, stone)
            parts.append(block)
            x += bw

    obj = join_objects(parts, "StoneWall")
    shade_smooth_auto(obj, 26)
    return obj, "architecture", "base"


def _make_arch_cutter(open_w: float, rect_h: float, depth: float):
    """A single closed solid: rectangle + semicircular top, extruded along Y."""
    hw = open_w * 0.5
    n_arc = 20
    mesh = bpy.data.meshes.new("ArchCutter")
    obj = bpy.data.objects.new("ArchCutter", mesh)
    bpy.context.collection.objects.link(obj)
    bm = bmesh.new()
    pts = [(-hw, -0.05), (-hw, rect_h)]
    for i in range(1, n_arc):
        a = math.pi * (1.0 - i / n_arc)  # pi (left) -> 0 (right)
        pts.append((math.cos(a) * hw, rect_h + math.sin(a) * hw))
    pts.append((hw, rect_h))
    pts.append((hw, -0.05))
    y0 = depth * 1.1
    verts = [bm.verts.new((x, y0, z)) for (x, z) in pts]
    face = bm.faces.new(verts)
    res = bmesh.ops.extrude_face_region(bm, geom=[face])
    moved = [g for g in res["geom"] if isinstance(g, bmesh.types.BMVert)]
    bmesh.ops.translate(bm, verts=moved, vec=(0.0, -depth * 2.2, 0.0))
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    bm.to_mesh(mesh)
    bm.free()
    return obj


def build_arch_doorway(params: dict):
    """Arched stone doorway: a wall block with a boolean-cut round-topped opening, flanked by pillars."""
    wall_w = num(params, "width", 2.6, 1.6, 3.4)
    wall_h = num(params, "height", 3.0, 2.0, 4.0)
    depth = num(params, "depth", 0.6, 0.4, 1.0)
    open_w = num(params, "openingWidth", 1.1, 0.7, wall_w - 0.8)
    open_h = num(params, "openingHeight", 1.9, 1.2, wall_h - 0.6)

    stone = STONE()
    parts = []

    # main wall slab
    wall = add_box("Wall", (wall_w, depth, wall_h), (0, 0, wall_h * 0.5))

    # cutter: ONE closed manifold — a 2D arch profile (rectangle + semicircle)
    # in the XZ plane, extruded through the wall along Y. A single solid cutter is
    # far more reliable for the EXACT boolean than a union of overlapping prisms.
    arch_r = open_w * 0.5
    rect_h = max(0.1, open_h - arch_r)
    cutter = _make_arch_cutter(open_w, rect_h, depth)
    boolean(wall, cutter, "DIFFERENCE")
    add_bevel(wall, width=0.03, segments=2, angle_deg=55)
    apply_modifiers(wall)
    assign(wall, stone)
    parts.append(wall)

    # free-standing flanking columns (mirror via +/- x), base + shaft + capital.
    # Sit them clear of the wall slab so their caps/bases never interpenetrate it
    # (overlapping coincident faces z-fight and render as black gaps).
    pillar_r = 0.24
    cap_half = pillar_r * 1.2
    px = wall_w * 0.5 + cap_half + 0.09
    sh_depth = wall_h - 0.4
    for sx in (-1, 1):
        shaft = add_cylinder("Pillar", radius=pillar_r, depth=sh_depth, verts=20, location=(sx * px, 0, wall_h * 0.5))
        add_bevel(shaft, width=0.02, segments=2)
        apply_modifiers(shaft)
        assign(shaft, stone)
        parts.append(shaft)
        base = add_box("PillarBase", (cap_half * 2, cap_half * 2, 0.22), (sx * px, 0, 0.11))
        add_bevel(base, width=0.02, segments=2)
        apply_modifiers(base)
        assign(base, stone)
        parts.append(base)
        cap = add_box("PillarCap", (cap_half * 2, cap_half * 2, 0.2), (sx * px, 0, wall_h - 0.1))
        add_bevel(cap, width=0.02, segments=2)
        apply_modifiers(cap)
        assign(cap, stone)
        parts.append(cap)

    # a keystone at the arch crown
    key = add_box("Keystone", (0.22, depth + 0.05, 0.34), (0, 0, rect_h + arch_r))
    add_bevel(key, width=0.02, segments=2)
    apply_modifiers(key)
    assign(key, stone)
    parts.append(key)

    obj = join_objects(parts, "ArchDoorway")
    shade_smooth_auto(obj, 30)
    return obj, "architecture", "base"


# ---------------------------------------------------------------------------
# Builders: NATURE
# ---------------------------------------------------------------------------

def build_rock(params: dict):
    """Low-poly faceted boulder: seeded per-vertex displacement on an icosphere, believable silhouette."""
    radius = num(params, "radius", 0.7, 0.3, 1.4)
    subd = ival(params, "subdivisions", 2, 1, 3)
    rough = num(params, "roughness", 0.4, 0.1, 0.7)

    obj = add_ico("Rock", radius, subdivisions=subd)
    mesh = obj.data
    # deterministic COHERENT gnarl: displace along a smooth value-noise field so
    # the boulder gets lumps and planes, not isolated spikes. Two octaves + a
    # bounded random dither, then a gentle vertical squash so it sits like a rock.
    from mathutils import noise as _noise
    off = mathutils.Vector((RNG.random() * 10.0, RNG.random() * 10.0, RNG.random() * 10.0))
    for v in mesh.vertices:
        co = v.co.normalized()
        n1 = _noise.noise((co * 1.7) + off)          # broad lumps
        n2 = _noise.noise((co * 4.3) + off * 1.9)    # finer breakup
        field = n1 * 0.7 + n2 * 0.3                    # ~[-1,1]
        disp = 1.0 + max(-0.6, min(0.6, field * rough))
        v.co = v.co * disp
    for v in mesh.vertices:
        v.co.z *= 0.7                                  # flatter footprint
        v.co.x *= 1.12                                 # slightly oblong boulder
    mesh.update()
    # low-poly bevel on hard edges for chipped facets
    add_bevel(obj, width=0.012, segments=1, angle_deg=30)
    apply_modifiers(obj)
    assign(obj, ROCKMAT())
    shade_flat(obj)  # faceted, stylized game rock
    return obj, "nature", "base"


def build_tree(params: dict):
    """Stylized low-poly tree: tapered trunk (slight bend) + a cluster of faceted canopy spheres."""
    trunk_h = num(params, "trunkHeight", 1.6, 0.8, 3.0)
    trunk_r = num(params, "trunkRadius", 0.16, 0.08, 0.35)
    canopy_r = num(params, "canopyRadius", 0.85, 0.4, 1.6)
    blobs = ival(params, "canopyBlobs", 4, 2, 6)

    bark = BARK()
    leaf = LEAF()
    parts = []

    trunk = add_cylinder("Trunk", radius=trunk_r, depth=trunk_h, verts=8, location=(0, 0, trunk_h * 0.5))
    # taper the top narrower + a gentle bend
    bpy.ops.object.select_all(action="DESELECT")
    trunk.select_set(True)
    bpy.context.view_layer.objects.active = trunk
    bm = bmesh.new()
    bm.from_mesh(trunk.data)
    for v in bm.verts:
        t = (v.co.z + trunk_h * 0.5) / trunk_h
        s = 1.0 - 0.45 * t
        v.co.x *= s
        v.co.y *= s
        v.co.x += 0.12 * t * t  # lean
    bm.to_mesh(trunk.data)
    bm.free()
    add_bevel(trunk, width=0.01, segments=1)
    apply_modifiers(trunk)
    assign(trunk, bark)
    shade_smooth_auto(trunk, 40)
    parts.append(trunk)

    # canopy: overlapping low-poly icospheres near the top of the (leaning) trunk
    top = mathutils.Vector((0.12, 0.0, trunk_h))
    for i in range(blobs):
        ang = (i / max(1, blobs)) * math.tau
        rr = canopy_r * (0.55 + RNG.random() * 0.3)
        off = mathutils.Vector((math.cos(ang) * canopy_r * 0.45, math.sin(ang) * canopy_r * 0.45, canopy_r * 0.35 + jitter(0.15)))
        pos = top + off
        blob = add_ico("Canopy", rr, subdivisions=1, location=(pos.x, pos.y, pos.z))
        for v in blob.data.vertices:
            v.co = v.co * (1.0 + jitter(0.12))
        blob.data.update()
        assign(blob, leaf)
        shade_flat(blob)
        parts.append(blob)
    crown = add_ico("CanopyTop", canopy_r * 0.9, subdivisions=1, location=(top.x, top.y, top.z + canopy_r * 0.55))
    assign(crown, leaf)
    shade_flat(crown)
    parts.append(crown)

    obj = join_objects(parts, "Tree")
    return obj, "nature", "base"


# ---------------------------------------------------------------------------
# Builders: MECHANICAL / WEAPON
# ---------------------------------------------------------------------------

def build_scifi_crate(params: dict):
    """Sci-fi supply crate: beveled hull box, recessed side panels, corner ribs, emissive strip, top hatch."""
    w = num(params, "width", 1.0, 0.6, 1.6)
    d = num(params, "depth", 0.8, 0.5, 1.4)
    h = num(params, "height", 0.8, 0.5, 1.4)

    hull = HULL()
    hull_dark = HULL_DARK()
    glow = GLOW()
    parts = []

    hw, hd = w * 0.5, d * 0.5

    # main body, chamfered
    body = add_box("Body", (w, d, h), (0, 0, h * 0.5))
    add_bevel(body, width=0.03, segments=2)
    apply_modifiers(body)
    assign(body, hull)
    parts.append(body)

    # recessed panels cut into the +/-Y and +/-X faces (boolean insets)
    for sy in (-1, 1):
        cutter = add_box("PanelCut", (w * 0.62, 0.06, h * 0.55), (0, sy * (hd + 0.001), h * 0.5))
        cutter.location = (0, sy * (hd - 0.02), h * 0.5)
        apply_transform(cutter, location=True)
        boolean(body, cutter, "DIFFERENCE")
    for sx in (-1, 1):
        cutter = add_box("PanelCut", (0.06, d * 0.62, h * 0.55), (sx * (hw - 0.02), 0, h * 0.5))
        boolean(body, cutter, "DIFFERENCE")

    # corner ribs (dark reinforcement) at the 4 vertical edges
    rib = 0.09
    for sx in (-1, 1):
        for sy in (-1, 1):
            r = add_box("Rib", (rib, rib, h * 0.98), (sx * (hw - rib * 0.35), sy * (hd - rib * 0.35), h * 0.5))
            add_bevel(r, width=0.012, segments=2)
            apply_modifiers(r)
            assign(r, hull_dark)
            parts.append(r)

    # emissive strip band around the body
    band = add_box("Band", (w * 0.66, d + 0.01, 0.045), (0, 0, h * 0.62))
    assign(band, glow)
    parts.append(band)
    band2 = add_box("Band2", (w + 0.01, d * 0.66, 0.045), (0, 0, h * 0.62))
    assign(band2, glow)
    parts.append(band2)

    # top hatch (raised, dark) with a bevel
    hatch = add_box("Hatch", (w * 0.5, d * 0.5, 0.07), (0, 0, h + 0.03))
    add_bevel(hatch, width=0.015, segments=2)
    apply_modifiers(hatch)
    assign(hatch, hull_dark)
    parts.append(hatch)
    # feet
    for sx in (-1, 1):
        for sy in (-1, 1):
            foot = add_box("Foot", (0.12, 0.12, 0.06), (sx * (hw - 0.12), sy * (hd - 0.12), 0.03))
            add_bevel(foot, width=0.01, segments=1)
            apply_modifiers(foot)
            assign(foot, hull_dark)
            parts.append(foot)

    obj = join_objects(parts, "SciFiCrate")
    shade_smooth_auto(obj, 30)
    return obj, "mechanical", "base"


def build_sword(params: dict):
    """Sword: tapered double-edged blade + crossguard + wrapped grip + pommel. Beveled, symmetric."""
    blade_len = num(params, "bladeLength", 1.15, 0.6, 1.6)
    blade_w = num(params, "bladeWidth", 0.11, 0.06, 0.18)
    blade_t = num(params, "bladeThickness", 0.03, 0.015, 0.05)
    guard_w = num(params, "guardWidth", 0.42, 0.25, 0.6)
    grip_len = num(params, "gripLength", 0.26, 0.16, 0.4)

    steel = STEEL()
    brass = BRASS()
    leather = LEATHER()
    parts = []

    # --- blade: an explicit tapered outline (full at the guard, gentle taper,
    # then a point) extruded for thickness, beveled to a diamond cross-section.
    # An outline gives a clean sword profile that a 2-ring box cannot. ---
    guard_z = grip_len + 0.02
    hw = blade_w * 0.5
    z0 = guard_z - 0.01
    profile = [(0.00, 1.0), (0.08, 1.0), (0.55, 0.86), (0.82, 0.56), (0.95, 0.24), (1.0, 0.03)]
    mesh = bpy.data.meshes.new("Blade")
    blade = bpy.data.objects.new("Blade", mesh)
    bpy.context.collection.objects.link(blade)
    bm = bmesh.new()
    right = [bm.verts.new((hw * f, 0.0, z0 + blade_len * t)) for (t, f) in profile]
    left = [bm.verts.new((-hw * f, 0.0, z0 + blade_len * t)) for (t, f) in reversed(profile)]
    face = bm.faces.new(right + left)
    res = bmesh.ops.extrude_face_region(bm, geom=[face])
    moved = [g for g in res["geom"] if isinstance(g, bmesh.types.BMVert)]
    bmesh.ops.translate(bm, verts=moved, vec=(0.0, -blade_t, 0.0))
    bmesh.ops.translate(bm, verts=bm.verts, vec=(0.0, blade_t * 0.5, 0.0))
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    bm.to_mesh(mesh)
    bm.free()
    # diamond cross-section: bevel the sharp side edges
    add_bevel(blade, width=blade_t * 0.85, segments=1, angle_deg=60)
    apply_modifiers(blade)
    assign(blade, steel)
    shade_smooth_auto(blade, 30)
    parts.append(blade)

    # --- crossguard: a beveled bar across, symmetric ---
    guard = add_box("Guard", (guard_w, blade_t * 2.6, 0.06), (0, 0, guard_z))
    add_bevel(guard, width=0.02, segments=2)
    apply_modifiers(guard)
    assign(guard, brass)
    shade_smooth_auto(guard, 40)
    parts.append(guard)

    # --- grip: a cylinder (leather-wrapped) below the guard ---
    grip = add_cylinder("Grip", radius=blade_w * 0.42, depth=grip_len, verts=16, location=(0, 0, grip_len * 0.5 + 0.01))
    # slight barrel
    for v in grip.data.vertices:
        t = v.co.z / max(grip_len, 1e-4)
        s = 1.0 + 0.12 * math.sin(math.pi * (t))
        v.co.x *= s
        v.co.y *= s
    grip.data.update()
    assign(grip, leather)
    shade_smooth_auto(grip, 40)
    parts.append(grip)

    # --- pommel: a rounded cap at the base ---
    pommel = add_ico("Pommel", blade_w * 0.55, subdivisions=2, location=(0, 0, 0.0))
    for v in pommel.data.vertices:
        v.co.z *= 0.8
    pommel.data.update()
    assign(pommel, brass)
    shade_smooth_auto(pommel, 40)
    parts.append(pommel)

    obj = join_objects(parts, "Sword")
    return obj, "weapon", "center"


# ---------------------------------------------------------------------------
# Dispatch
# ---------------------------------------------------------------------------

BUILDERS = {
    "crate": build_crate,
    "barrel": build_barrel,
    "stone_wall": build_stone_wall,
    "arch_doorway": build_arch_doorway,
    "rock": build_rock,
    "tree": build_tree,
    "scifi_crate": build_scifi_crate,
    "sword": build_sword,
}


def build_asset(object_type: str, params: dict):
    builder = BUILDERS.get(object_type)
    if builder is None:
        raise ValueError("UNKNOWN_OBJECT_TYPE:%s" % object_type)
    return builder(params)


# ---------------------------------------------------------------------------
# Studio: soft gradient world + 3-point lights + hero 3/4 camera framed on bounds
# ---------------------------------------------------------------------------

def setup_world_gradient(top=(0.05, 0.06, 0.08), bottom=(0.16, 0.17, 0.19)) -> None:
    world = bpy.data.worlds.new("StudioWorld")
    bpy.context.scene.world = world
    world.use_nodes = True
    nt = world.node_tree
    nt.nodes.clear()
    out = nt.nodes.new("ShaderNodeOutputWorld")
    bg = nt.nodes.new("ShaderNodeBackground")
    grad = nt.nodes.new("ShaderNodeTexGradient")
    grad.gradient_type = "EASING"
    ramp = nt.nodes.new("ShaderNodeValToRGB")
    ramp.color_ramp.elements[0].color = (bottom[0], bottom[1], bottom[2], 1.0)
    ramp.color_ramp.elements[1].color = (top[0], top[1], top[2], 1.0)
    mapping = nt.nodes.new("ShaderNodeMapping")
    mapping.inputs["Rotation"].default_value = (0.0, math.radians(90), 0.0)
    texco = nt.nodes.new("ShaderNodeTexCoord")
    nt.links.new(texco.outputs["Window"], mapping.inputs["Vector"])
    nt.links.new(mapping.outputs["Vector"], grad.inputs["Vector"])
    nt.links.new(grad.outputs["Color"], ramp.inputs["Fac"])
    nt.links.new(ramp.outputs["Color"], bg.inputs["Color"])
    bg.inputs["Strength"].default_value = 0.26
    nt.links.new(bg.outputs["Background"], out.inputs["Surface"])


def setup_world_hdri(path, strength: float = 1.0) -> bool:
    """Real image-based lighting + reflections from an .hdr environment — the biggest lever from flat
    'clay' to photoreal. Returns False (so the caller falls back to the gradient) when the file is
    absent or unreadable, keeping the worker fully offline-safe."""
    if not path or not Path(path).exists():
        return False
    try:
        image = bpy.data.images.load(str(path))
    except Exception:
        return False
    world = bpy.data.worlds.new("HDRIWorld")
    bpy.context.scene.world = world
    world.use_nodes = True
    nt = world.node_tree
    nt.nodes.clear()
    out = nt.nodes.new("ShaderNodeOutputWorld")
    bg = nt.nodes.new("ShaderNodeBackground")
    bg.inputs["Strength"].default_value = strength
    env = nt.nodes.new("ShaderNodeTexEnvironment")
    env.image = image
    nt.links.new(env.outputs["Color"], bg.inputs["Color"])
    nt.links.new(bg.outputs["Background"], out.inputs["Surface"])
    return True


def point_at(obj, target) -> None:
    direction = mathutils.Vector(target) - obj.location
    obj.rotation_euler = direction.to_track_quat("-Z", "Y").to_euler()


def setup_studio(obj, hdri_active: bool = True):
    mn, mx = bounds_world(obj)
    center = (mn + mx) * 0.5
    size = mx - mn
    # Bounding-SPHERE radius keys everything below. Unlike max-extent it accounts for all three
    # dimensions at once, so a wide flat wall is not treated as if it were a giant cube — the old
    # extent^2 law over-lit large/flat assets (stone read white); radius^2 holds exposure honest.
    radius = max(size.length * 0.5, 0.2)

    # ground: soft neutral studio floor with a subtle curve of light
    bpy.ops.mesh.primitive_plane_add(size=radius * 60, location=(center.x, center.y, mn.z - radius * 0.004))
    ground = bpy.context.object
    ground.name = "StudioGround"
    gmat = pbr("StudioGround", (0.045, 0.05, 0.06), 0.12, 0.14)
    assign(ground, gmat)

    # Lights sit at distances proportional to `radius`, and each light's energy scales with its
    # (distance-to-center)^2 — so on-object irradiance is CONSTANT regardless of asset size or
    # shape. A crate and a 4m wall expose identically. When the HDRI is doing the lighting we add
    # only ONE soft key for a hero highlight; the full 3-point rig is the offline (gradient) path.
    def keyed(name, offset, coeff, lsize, color):
        loc = mathutils.Vector((center.x + offset[0] * radius,
                                center.y + offset[1] * radius,
                                center.z + offset[2] * radius))
        dist2 = max((loc - center).length_squared, 1e-4)
        return _area_light(name, loc, energy=coeff * dist2, size=radius * lsize, color=color, target=center)

    if hdri_active:
        keyed("Key", (1.4, -1.7, 2.1), coeff=8.0, lsize=1.9, color=(1.0, 0.96, 0.90))
    else:
        keyed("Key",  (1.4, -1.7, 2.1), coeff=42.0, lsize=1.7, color=(1.0, 0.95, 0.88))
        keyed("Fill", (-1.9, -0.6, 1.0), coeff=17.0, lsize=2.4, color=(0.78, 0.85, 1.0))
        keyed("Rim",  (-0.6, 2.0, 1.8),  coeff=34.0, lsize=1.0, color=(0.96, 0.97, 1.0))

    # hero 3/4 camera framed on the bounds
    cam_dir = mathutils.Vector((0.72, -1.0, 0.6)).normalized()
    dist = radius * 3.0
    cam_loc = center + cam_dir * dist
    bpy.ops.object.camera_add(location=cam_loc)
    camera = bpy.context.object
    camera.name = "HeroCamera"
    camera.data.lens = 62
    bpy.context.scene.camera = camera
    target = bpy.data.objects.new("CamTarget", None)
    bpy.context.collection.objects.link(target)
    target.location = center
    con = camera.constraints.new(type="TRACK_TO")
    con.target = target
    con.track_axis = "TRACK_NEGATIVE_Z"
    con.up_axis = "UP_Y"
    # frame: fit the object into view by nudging distance from bounding sphere
    bpy.context.view_layer.update()
    return camera


def _area_light(name, location, energy, size, color, target):
    bpy.ops.object.light_add(type="AREA", location=location)
    light = bpy.context.object
    light.name = name
    light.data.energy = energy
    light.data.size = size
    light.data.color = color
    point_at(light, target)
    return light


def frame_camera(camera, obj) -> None:
    """Tighten the camera so the asset fills the frame using view3d camera-fit math."""
    bpy.ops.object.select_all(action="DESELECT")
    obj.select_set(True)
    bpy.context.view_layer.objects.active = obj
    mn, mx = bounds_world(obj)
    center = (mn + mx) * 0.5
    radius = (mx - mn).length * 0.5
    # move camera along its view direction to fit the bounding sphere with margin
    scene = bpy.context.scene
    aspect = scene.render.resolution_x / max(1, scene.render.resolution_y)
    fov = camera.data.angle
    fov_v = 2 * math.atan(math.tan(fov / 2) / max(aspect, 1e-4)) if aspect > 1 else fov
    fit = min(fov, fov_v)
    dist = radius / math.sin(fit / 2) * 1.12
    direction = (camera.location - center).normalized()
    camera.location = center + direction * dist


# ---------------------------------------------------------------------------
# Render + export
# ---------------------------------------------------------------------------

def configure_render(width: int, height: int, samples: int) -> None:
    scene = bpy.context.scene
    scene.render.engine = "CYCLES"
    scene.cycles.samples = samples
    scene.cycles.use_denoising = True
    try:
        scene.cycles.device = "CPU"
    except Exception:
        pass
    scene.render.resolution_x = width
    scene.render.resolution_y = height
    scene.render.resolution_percentage = 100
    scene.render.film_transparent = False
    scene.render.image_settings.file_format = "PNG"
    scene.view_settings.view_transform = "AgX"
    for look in ("AgX - Medium High Contrast", "Medium High Contrast", "Medium Contrast", "None"):
        try:
            scene.view_settings.look = look
            break
        except TypeError:
            continue


def export_glb(obj, path: Path) -> None:
    bpy.ops.object.select_all(action="DESELECT")
    obj.select_set(True)
    bpy.context.view_layer.objects.active = obj
    bpy.ops.export_scene.gltf(
        filepath=str(path), export_format="GLB", use_selection=True,
        export_apply=True, export_yup=True, export_animations=False, export_image_format="AUTO",
    )


def main() -> None:
    argv = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
    parser = argparse.ArgumentParser(description="Solomon procedural game-asset worker")
    parser.add_argument("--objecttype", required=True)
    parser.add_argument("--params", default="{}")
    parser.add_argument("--output", required=True)
    parser.add_argument("--export", default="")
    parser.add_argument("--width", type=int, default=1000)
    parser.add_argument("--height", type=int, default=800)
    parser.add_argument("--samples", type=int, default=96)
    parser.add_argument("--hdri", default="")
    args = parser.parse_args(argv)

    try:
        params = json.loads(args.params) if args.params else {}
        if not isinstance(params, dict):
            params = {}
    except json.JSONDecodeError:
        params = {}

    seed = int(params.get("seed", 7)) if isinstance(params.get("seed", 7), (int, float)) else 7
    global RNG
    RNG = random.Random(seed)

    output = Path(args.output).resolve()
    output.parent.mkdir(parents=True, exist_ok=True)

    reset_scene()
    obj, category, pivot = build_asset(args.objecttype, params)

    # game-ready finishing: apply transforms, set pivot, seat at origin, UV, ensure single mesh
    apply_transform(obj, location=True, rotation=True, scale=True)
    set_origin(obj, pivot)
    smart_uv(obj)
    metrics = mesh_metrics(obj)

    # Real HDRI environment for image-based light + reflections; the cached Poly Haven studio HDRI is
    # the offline default, the gradient world only a last-resort fallback so the worker never hard-fails.
    _default_hdri = "/tmp/asset-proof/brown_photostudio_01_2k.hdr"
    _hdri = args.hdri or (_default_hdri if Path(_default_hdri).exists() else "")
    _hdri_ok = setup_world_hdri(_hdri, strength=1.0)
    if not _hdri_ok:
        setup_world_gradient()
    camera = setup_studio(obj, hdri_active=_hdri_ok)
    configure_render(args.width, args.height, args.samples)
    frame_camera(camera, obj)

    bpy.context.scene.render.filepath = str(output)
    bpy.ops.render.render(write_still=True)

    export_path = ""
    if args.export:
        export_path = str(Path(args.export).resolve())
        Path(export_path).parent.mkdir(parents=True, exist_ok=True)
        export_glb(obj, Path(export_path))

    print(json.dumps({
        "ok": True,
        "objectType": args.objecttype,
        "category": category,
        "pivot": pivot,
        "seed": seed,
        "metrics": metrics,
        "artifacts": {
            "png": str(output),
            "glb": export_path,
        },
        "render": {"engine": "CYCLES", "samples": args.samples, "width": args.width, "height": args.height},
        "networkUsed": False,
    }))


if __name__ == "__main__":
    try:
        main()
    except Exception as error:  # noqa: BLE001 - surface a structured failure
        print(json.dumps({"ok": False, "error": str(error)[:500], "networkUsed": False}))
        raise
