"""Inspect an already-saved project in a fresh Blender process."""
import json
import sys

import bmesh
import bpy

scene = bpy.context.scene
meshes = [obj for obj in scene.objects if obj.type == "MESH"]
if len(meshes) > 64:
    raise ValueError("Replication exceeds the mesh budget")

data = []
mesh_work = 0
for obj in meshes:
    mesh = obj.data
    mesh_work += len(mesh.vertices) + len(mesh.edges) + len(mesh.loops)
    if max(len(mesh.vertices), len(mesh.polygons)) > 500000 or mesh_work > 2000000:
        raise ValueError("Replication exceeds the topology budget")
    topology = bmesh.new()
    try:
        topology.from_mesh(mesh)
        closed = bool(topology.faces) and all(edge.is_manifold for edge in topology.edges) and all(
            vertex.is_manifold for vertex in topology.verts
        )
    finally:
        topology.free()
    data.append({
        "id": obj.name,
        "type": obj.type,
        "position": list(obj.location),
        "scale": list(obj.scale),
        "dimensions": list(obj.dimensions),
        "vertices": len(mesh.vertices),
        "faces": len(mesh.polygons),
        "quadFaces": sum(polygon.loop_total == 4 for polygon in mesh.polygons),
        "closed": closed,
        "modifiers": [mod.type for mod in obj.modifiers],
    })

result = sys.argv[sys.argv.index("--") + 1]
with open(result, "x", encoding="utf-8") as output:
    json.dump({"schema": "kingmaker.blender-replication-inspection/1", "objects": data}, output)
