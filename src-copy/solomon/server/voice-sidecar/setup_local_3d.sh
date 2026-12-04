#!/bin/bash
# Reproducible setup for Solomon's sovereign local image-to-3D path (TripoSR).
#
# Builds a self-contained Python 3.12 venv next to the sidecar, installs the exact stack TripoSR needs
# (note the PINNED transformers==4.35.0 — the checkpoint's ViT weights are keyed to that library's
# module layout; a newer transformers fails load_state_dict), vendors the TripoSR source for its `tsr`
# module, and governed-acquires the MIT weights. torchmcubes is intentionally NOT installed — it needs
# a CUDA/C++ build that won't compile on Apple Silicon; triposr_worker.py injects a PyMCubes CPU
# stand-in at runtime instead. Idempotent: safe to re-run.
#
# Usage:  cd server/voice-sidecar && ./setup_local_3d.sh
set -euo pipefail
cd "$(dirname "$0")"

PY="${PYTHON_312:-python3.12}"
command -v "$PY" >/dev/null 2>&1 || { echo "need python3.12 (torch has no 3.13/3.14 wheels)"; exit 1; }

echo "[1/5] venv"
[ -d .venv-3d ] || "$PY" -m venv .venv-3d
V=./.venv-3d/bin
"$V/pip" -q install --upgrade pip wheel setuptools

echo "[2/5] torch (MPS on Apple Silicon)"
"$V/pip" -q install torch torchvision
"$V/python" -c "import torch; assert torch.__version__; print('torch', torch.__version__, 'mps', torch.backends.mps.is_available())"

echo "[3/5] TripoSR runtime deps (transformers PINNED)"
"$V/pip" -q install "transformers==4.35.0" trimesh "rembg[cpu]" PyMCubes omegaconf einops pillow imageio numpy

echo "[4/5] vendor TripoSR source (for the tsr module)"
[ -d vendor/TripoSR/.git ] || git clone --depth 1 https://github.com/VAST-AI-Research/TripoSR.git vendor/TripoSR

echo "[5/5] governed-acquire the MIT weights (~1.6 GB, integrity-pinned)"
"$V/python" acquire_3d_model.py --model triposr --model-root ./models/triposr

echo "DONE. Generate a mesh with:"
echo "  PYTORCH_ENABLE_MPS_FALLBACK=1 $V/python triposr_worker.py \\"
echo "    --image <img.png> --model-root ./models/triposr --output out.glb --mc-resolution 256 --remove-bg"
