# Method — Smooth a Blender UV sphere

Source: 5 Minutes Blender, *Create A Smooth Sphere In Blender (All Versions) | Easy Method | Part 1*, YouTube video `Y99L5YC-Uw0`. The C-9 K-browser session record contains the painted frames and transcript cues. The visible Object menu and sphere at the start support the shading comparison. The modifier panel and dense Edit Mode mesh support geometry subdivision and application. The tutorial names two or three levels as typical. This replication uses three for both Viewport and Render.

1. Add a UV sphere in a fresh scene. The result is the selected faceted sphere.
2. Select Object → Shade Smooth. The result is smooth shading with the original mesh counts. Edit Mode still shows the original topology.
3. Select Shade Flat and add a Catmull–Clark Subdivision Surface modifier. Set Viewport and Render levels to three. The result is a smoother evaluated surface with unchanged base topology.
4. Apply the modifier. The result is an editable, densely subdivided sphere. Save it and reopen it in a separate Blender process.
5. Verify one closed spherical quad mesh with more vertices and faces than the default UV sphere, no remaining modifier, and the flat-shading flags from step 3. The geometry supplies the finish in this variant.

```kingmaker-method
{
  "id": "blender-smooth-uv-sphere",
  "version": "1.0",
  "title": "Smooth a Blender UV sphere",
  "domain": "modeling",
  "steps": [
    {
      "n": 1,
      "id": "write-replication",
      "type": "render",
      "path": "replicate.py",
      "template": "from pathlib import Path\nimport bpy\n\nbpy.ops.wm.read_factory_settings(use_empty=True)\nbpy.ops.mesh.primitive_uv_sphere_add()\nsphere = bpy.context.object\nbase = (len(sphere.data.vertices), len(sphere.data.polygons))\n\nbpy.ops.object.shade_smooth()\nassert all(face.use_smooth for face in sphere.data.polygons)\nassert base == (len(sphere.data.vertices), len(sphere.data.polygons))\nprint(\"SHADE_SMOOTH_UNCHANGED\", *base, flush=True)\n\nbpy.ops.object.shade_flat()\nsubdivision = sphere.modifiers.new(\"Subdivision Surface\", 'SUBSURF')\nsubdivision.subdivision_type = 'CATMULL_CLARK'\nsubdivision.levels = 3\nsubdivision.render_levels = 3\nassert base == (len(sphere.data.vertices), len(sphere.data.polygons))\nprint(\"LIVE_SUBDIVISION_BASE_UNCHANGED\", *base, flush=True)\nbpy.ops.object.modifier_apply(modifier=subdivision.name)\nassert len(sphere.data.polygons) > base[1]\nbpy.ops.wm.save_as_mainfile(filepath=str(Path(\"smooth-sphere.blend\").resolve()))\n"
    },
    {
      "n": 2,
      "id": "build-sphere",
      "type": "run-tool",
      "tool": "blender",
      "args": [
        "--background",
        "--factory-startup",
        "--disable-autoexec",
        "--threads",
        "2",
        "--python-exit-code",
        "7",
        "--python",
        "replicate.py"
      ],
      "into": "replication"
    },
    {
      "n": 3,
      "id": "write-verifier",
      "type": "render",
      "path": "verify.py",
      "template": "import json\nimport math\nfrom pathlib import Path\nimport bpy\n\nobjects = list(bpy.context.scene.objects)\nassert len(objects) == 1 and objects[0].type == 'MESH'\nsphere = objects[0]\nmesh = sphere.data\nvertices, edges, faces = len(mesh.vertices), len(mesh.edges), len(mesh.polygons)\nassert not sphere.modifiers and vertices > 482 and faces > 512\nassert vertices - edges + faces == 2\nedge_uses = {}\nfor face in mesh.polygons:\n    for edge_key in face.edge_keys:\n        edge_uses[edge_key] = edge_uses.get(edge_key, 0) + 1\nassert len(edge_uses) == edges and set(edge_uses.values()) == {2}\nassert all(face.loop_total == 4 for face in mesh.polygons)\nradiuses = [v.co.length for v in mesh.vertices]\nassert max(abs(radius - 1) for radius in radiuses) < 0.03\nassert all(math.isclose(dimension, 2, abs_tol=0.04) for dimension in sphere.dimensions)\nassert not any(face.use_smooth for face in mesh.polygons)\nscene_report = {\n    'verified': True, 'blender': bpy.app.version_string, 'objects': len(objects),\n    'vertices': vertices, 'edges': edges, 'faces': faces, 'closed': True,\n    'modifiers_remaining': len(sphere.modifiers),\n    'radius_range': [min(radiuses), max(radiuses)],\n    'flat_shaded_faces': faces, 'finish': 'applied subdivision geometry',\n}\nPath('scene-verification.json').write_text(json.dumps(scene_report, indent=2) + '\\n')\n"
    },
    {
      "n": 4,
      "id": "reopen-and-verify",
      "type": "run-tool",
      "tool": "blender",
      "args": [
        "--background",
        "--factory-startup",
        "--disable-autoexec",
        "--threads",
        "2",
        "--python-exit-code",
        "7",
        "smooth-sphere.blend",
        "--python",
        "verify.py"
      ],
      "into": "verification"
    }
  ]
}
```
