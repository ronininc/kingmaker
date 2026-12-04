#!/usr/bin/env python3
"""TripoSR image-to-3D worker — Solomon's sovereign, local answer to Tripo 2.0.

Turns a single image into a textured mesh (GLB/OBJ) with the MIT-licensed TripoSR model, fully on
device. Chain it after the text->image (FLUX) lane for text->3D, then hand the GLB to
blender_asset_render_worker.py (HDRI + Cycles) for a photoreal beauty pass, or straight into Godot.

HONESTY GUARD: this needs PyTorch + the `tsr` package, which require a Python 3.11/3.12 venv (torch has
no wheels for 3.14) and are memory-hungry on an 8GB box. If the runtime is not ready this worker emits a
structured, actionable failure and exits non-zero — it NEVER fabricates or substitutes a mesh. Nothing
is claimed as generated unless a real mesh file was written.
"""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

SETUP = (
    "python3.11 -m venv .venv-3d && source .venv-3d/bin/activate && "
    "pip install torch torchvision 'git+https://github.com/VAST-AI-Research/TripoSR.git' "
    "trimesh rembg pillow  # then re-run this worker with that interpreter"
)


def _resolve_model_dir(model_root: Path) -> str:
    """Resolve where the weights actually live. acquire_3d_model.py downloads into the HF cache and
    records `snapshotRoot` in model-manifest.json under --model-root, so accept any of: weights sitting
    directly in the dir, a manifest pointing at the HF snapshot, or (last resort) the HF repo id, which
    TSR.from_pretrained resolves through the cache. Keeps the governed acquire -> run handoff honest."""
    if (model_root / "config.yaml").exists() and (model_root / "model.ckpt").exists():
        return str(model_root.resolve())
    manifest = model_root / "model-manifest.json"
    if manifest.exists():
        try:
            data = json.loads(manifest.read_text(encoding="utf-8"))
            snap = data.get("snapshotRoot")
            if snap and Path(snap).exists():
                return str(Path(snap).resolve())
            if data.get("repository"):
                return str(data["repository"])
        except Exception:
            pass
    return str(model_root.resolve()) if model_root.exists() else "stabilityai/TripoSR"


def _fail(code: str, detail: str, extra: dict | None = None) -> None:
    payload = {"ok": False, "worker": "triposr", "error": code, "detail": detail,
               "remediation": SETUP, "networkUsed": False}
    if extra:
        payload.update(extra)
    print(json.dumps(payload))
    sys.exit(4)


def main() -> None:
    parser = argparse.ArgumentParser(description="TripoSR image-to-3D worker")
    parser.add_argument("--image", required=True, help="input image (single object, plain background ideal)")
    parser.add_argument("--model-root", required=True, help="dir holding the acquired TripoSR weights")
    parser.add_argument("--output", required=True, help="output mesh path (.glb or .obj)")
    parser.add_argument("--mc-resolution", type=int, default=256, help="marching-cubes grid (192-320)")
    parser.add_argument("--remove-bg", action="store_true", help="strip background with rembg first")
    parser.add_argument("--device", default="auto", choices=["auto", "mps", "cuda", "cpu"])
    args = parser.parse_args()

    image_path = Path(args.image)
    if not image_path.exists():
        _fail("IMAGE_NOT_FOUND", f"no input image at {image_path}")

    # --- runtime readiness (fail-closed, no fabrication) -----------------------------------------
    try:
        import torch  # noqa: F401
    except Exception as error:  # noqa: BLE001
        _fail("TORCH_UNAVAILABLE",
              f"PyTorch is not importable ({error}). On Python {sys.version.split()[0]} torch has no "
              f"wheels; use a 3.11/3.12 venv.")
    vendored = Path(__file__).resolve().parent / "vendor" / "TripoSR"
    if vendored.exists() and str(vendored) not in sys.path:
        sys.path.insert(0, str(vendored))

    # torchmcubes needs a C++/CUDA build that won't compile on Apple Silicon / no-CUDA hosts. When it's
    # absent, inject a PyMCubes-backed stand-in as `torchmcubes` BEFORE importing tsr, so tsr's
    # `from torchmcubes import marching_cubes` transparently uses the CPU path. Only injected when the
    # real module is missing, so a CUDA box still uses the compiled (faster) one — nothing patched.
    try:
        import torchmcubes  # noqa: F401
    except Exception:  # noqa: BLE001
        try:
            import types
            import numpy as _np
            import mcubes as _mcubes

            def _mc_cpu(volume, threshold):
                vol = volume.detach().cpu().numpy().astype(_np.float32)
                verts, faces = _mcubes.marching_cubes(vol, float(threshold))
                import torch as _t
                return (_t.from_numpy(_np.ascontiguousarray(verts)).float(),
                        _t.from_numpy(_np.ascontiguousarray(faces).astype(_np.int64)).long())

            shim = types.ModuleType("torchmcubes")
            shim.marching_cubes = _mc_cpu
            sys.modules["torchmcubes"] = shim
        except Exception as error:  # noqa: BLE001
            _fail("MARCHING_CUBES_UNAVAILABLE", f"neither torchmcubes nor PyMCubes available ({error}).")

    try:
        from PIL import Image
        from tsr.system import TSR
        from tsr.utils import remove_background, resize_foreground
    except Exception as error:  # noqa: BLE001
        _fail("TRIPOSR_UNAVAILABLE", f"the tsr package is not importable ({error}).")

    import torch  # re-import in the ok path

    if args.device == "auto":
        device = ("mps" if torch.backends.mps.is_available()
                  else "cuda" if torch.cuda.is_available() else "cpu")
    else:
        device = args.device

    root = _resolve_model_dir(Path(args.model_root))
    model = TSR.from_pretrained(root, config_name="config.yaml", weight_name="model.ckpt")
    model.renderer.set_chunk_size(8192)
    model.to(device)

    import numpy as np
    image = Image.open(str(image_path)).convert("RGB")
    if args.remove_bg:
        try:
            import rembg
            image = remove_background(image, rembg.new_session())
            image = resize_foreground(image, 0.85)
            # rembg yields RGBA; TripoSR expects RGB composited over a neutral gray (run.py). Passing
            # the 4-channel image straight to the model is the "tensor a(4) vs b(3)" mismatch.
            arr = np.array(image).astype(np.float32) / 255.0
            if arr.ndim == 3 and arr.shape[-1] == 4:
                arr = arr[:, :, :3] * arr[:, :, 3:4] + (1.0 - arr[:, :, 3:4]) * 0.5
                image = Image.fromarray((arr * 255.0).astype(np.uint8))
        except Exception:
            image = Image.open(str(image_path)).convert("RGB")  # fall back to raw RGB, never 4-channel
    image = image.convert("RGB")  # guarantee 3 channels reach the model

    with torch.no_grad():
        scene_codes = model([image], device=device)
    # has_vertex_color=True bakes TripoSR's predicted colors onto the mesh vertices (the GLB carries
    # them), so the raw mesh is already textured before any Blender beauty pass.
    meshes = model.extract_mesh(scene_codes, True, resolution=max(96, min(384, args.mc_resolution)))

    out = Path(args.output).resolve()
    out.parent.mkdir(parents=True, exist_ok=True)
    meshes[0].export(str(out))
    if not out.exists() or out.stat().st_size == 0:
        _fail("EXPORT_EMPTY", "TripoSR produced no mesh bytes")

    print(json.dumps({
        "ok": True, "worker": "triposr", "device": device,
        "artifacts": {"mesh": str(out)}, "mc_resolution": args.mc_resolution,
        "next": "beauty pass: blender_asset_render_worker.py --model <mesh> --hdri <hdr> --output <png>",
        "networkUsed": False,
    }))


if __name__ == "__main__":
    main()
