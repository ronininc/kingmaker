"""Inspect an already-saved project in a fresh Blender process."""
import json
import sys

import bpy

scene = bpy.context.scene
meshes = [obj for obj in scene.objects if obj.type == "MESH"]
if len(meshes) > 64:
    raise ValueError("Replication exceeds the mesh budget")

data = []
for obj in meshes:
    if len(obj.data.vertices) > 500000:
        raise ValueError("Replication exceeds the vertex budget")
    data.append({
        "id": obj.name,
        "type": obj.type,
        "position": list(obj.location),
        "scale": list(obj.scale),
        "dimensions": list(obj.dimensions),
        "vertices": len(obj.data.vertices),
        "modifiers": [mod.type for mod in obj.modifiers],
    })

result = sys.argv[sys.argv.index("--") + 1]
with open(result, "x", encoding="utf-8") as output:
    json.dump({"schema": "kingmaker.blender-replication-inspection/1", "objects": data}, output)
