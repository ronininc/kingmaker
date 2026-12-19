# Model a simple part with Sculta and render it in Blender

Sculta creates a primitive; the existing signed Blender workflow sets the scene and renders it. The method accepts only bounded dimensions, not a script, input file, URL, or executable option. It fails if the operator-selected Sculta tool is absent or not approved. No install, network workflow or shell fallback. Status: source integration; live proof pending.

```kingmaker-method
{
  "id": "sculta-blender-geometry",
  "version": "0.1",
  "title": "Make a Sculta model and render it in Blender",
  "domain": "creative",
  "workflow": {"input":"geometry.primitive-spec","output":"blender.render-artifacts","outcome":"render-primitive","capabilities":["sculta","blender"]},
  "inputs": {"shape": "box", "size": [2, 1.5, 1]},
  "steps": [
    {
      "id": "make-and-render",
      "type": "sculta-blender",
      "render": true,
      "into": "geometry",
      "workflow": {
        "schema": "kingmaker.blender-workflow/1",
        "operations": [
          {"op": "import-glb", "id": "ScultaPart", "assetId": "sculta-part"},
          {"op": "world", "color": [0.16, 0.19, 0.23], "strength": 0.5},
          {"op": "camera", "position": [4, -6, 4], "target": [0, 0, 0]},
          {"op": "light", "id": "Key", "position": [2, -3, 5], "size": 4, "energy": 700}
        ]
      }
    }
  ]
}
```
