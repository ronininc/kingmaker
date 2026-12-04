#!/usr/bin/env python3
"""Fail-closed Wan2.1 VACE bridge for enrolled CUDA workers."""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import subprocess
import sys
import time
from pathlib import Path


def digest(path: Path) -> str:
    value = hashlib.sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            value.update(chunk)
    return value.hexdigest()


def require_hashed_file(path_value: object, hash_value: object, label: str) -> Path | None:
    if not path_value:
        return None
    path = Path(str(path_value)).resolve()
    expected = str(hash_value or "").lower()
    if not path.is_file():
        raise RuntimeError(f"VACE_{label}_NOT_FOUND")
    if not expected or digest(path) != expected:
        raise RuntimeError(f"VACE_IMMUTABLE_{label}_HASH_MISMATCH")
    return path


def checkpoint_from_manifest(model_root: Path, profile: str) -> Path:
    manifest_path = model_root / profile / "model-manifest.json"
    if not manifest_path.is_file():
        raise RuntimeError(f"VACE_MODEL_MANIFEST_MISSING:{profile}")
    manifest = json.loads(manifest_path.read_text("utf-8"))
    snapshot_root = manifest.get("snapshotRoot")
    if snapshot_root and Path(str(snapshot_root)).is_dir():
        return Path(str(snapshot_root)).resolve()
    files = manifest.get("files", [])
    if not files:
        raise RuntimeError(f"VACE_MODEL_MANIFEST_EMPTY:{profile}")
    first = Path(str(files[0]["path"])).resolve()
    for parent in [first.parent, *first.parents]:
        if parent.parent.name == "snapshots":
            return parent
    raise RuntimeError("VACE_SNAPSHOT_ROOT_UNRESOLVED")


def bounded_frames(value: object) -> int:
    try:
        frames = max(5, min(81, int(value)))
    except (TypeError, ValueError):
        frames = 81
    return ((frames - 1) // 4) * 4 + 1


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--request", required=True)
    parser.add_argument("--response", required=True)
    parser.add_argument("--output", required=True)
    args = parser.parse_args()

    request = json.loads(Path(args.request).read_text("utf-8"))
    proposal = request.get("proposal", request)
    task = proposal.get("task", {})
    parameters = proposal.get("executionParameters", {})
    prompt = str(task.get("prompt", "")).strip()
    if not prompt or len(prompt) > 2_000:
        raise RuntimeError("VACE_PROMPT_REQUIRED_OR_TOO_LONG")

    profile = str(proposal.get("modelProfile", parameters.get("modelProfile", "")))
    if profile not in {"wan-vace-1.3b", "wan-vace-14b"}:
        raise RuntimeError("VACE_MODEL_PROFILE_NOT_AUTHORIZED")
    source = require_hashed_file(task.get("sourcePath"), task.get("sourceSha256"), "SOURCE")
    mask = require_hashed_file(task.get("maskPath"), task.get("maskSha256"), "MASK")
    if mask is not None and source is None:
        raise RuntimeError("VACE_MASK_REQUIRES_SOURCE_VIDEO")

    wan_root = Path(os.environ.get("SOLOMON_WAN_ROOT", "engines/wan2.1")).resolve()
    generate = wan_root / "generate.py"
    if not generate.is_file():
        raise RuntimeError("WAN21_REPOSITORY_NOT_INSTALLED")
    model_root = Path(os.environ.get("SOLOMON_WORKER_MODEL_ROOT", "data/worker-node/models")).resolve()
    checkpoint = checkpoint_from_manifest(model_root, profile)
    output_dir = Path(args.output).resolve()
    output_dir.mkdir(parents=True, exist_ok=True)
    output_file = output_dir / "wan-vace-output.mp4"

    size = "1280*720" if profile == "wan-vace-14b" else "832*480"
    task_id = "vace-14B" if profile == "wan-vace-14b" else "vace-1.3B"
    attempt = max(0, min(2, int(request.get("correctionAttempt", 0))))
    command = [
        sys.executable, str(generate), "--task", task_id, "--size", size,
        "--ckpt_dir", str(checkpoint), "--prompt", prompt,
        "--frame_num", str(bounded_frames(parameters.get("numFrames", 81))),
        "--base_seed", str(171198 + attempt), "--offload_model", "True",
        "--t5_cpu", "--save_file", str(output_file),
    ]
    if source is not None:
        command.extend(["--src_video", str(source)])
    if mask is not None:
        command.extend(["--src_mask", str(mask)])
    references = []
    for item in task.get("referenceImages", []):
        reference = require_hashed_file(item.get("path"), item.get("sha256"), "REFERENCE_IMAGE")
        if reference is not None:
            references.append(reference)
    if references:
        command.extend(["--src_ref_images", ",".join(map(str, references))])

    env = {**os.environ, "HF_HUB_OFFLINE": "1", "TRANSFORMERS_OFFLINE": "1", "DIFFUSERS_OFFLINE": "1", "TOKENIZERS_PARALLELISM": "false"}
    started = time.monotonic()
    completed = subprocess.run(command, cwd=wan_root, env=env, text=True, capture_output=True, timeout=90 * 60)
    if completed.returncode != 0:
        raise RuntimeError(f"VACE_INFERENCE_FAILED:{(completed.stderr or completed.stdout)[-2000:]}")
    if not output_file.is_file():
        raise RuntimeError("VACE_OUTPUT_MISSING")
    receipt = {
        "outputPath": str(output_file),
        "observations": [f"Wan2.1 VACE {profile} executed on the enrolled local/LAN worker with network disabled."],
        "suggestions": [],
        "metrics": {"modelProfile": profile, "elapsedMs": round((time.monotonic() - started) * 1000), "correctionAttempt": attempt, "sourceVerified": source is not None, "maskVerified": mask is not None, "networkUsed": False, "outputSha256": digest(output_file)},
    }
    Path(args.response).write_text(json.dumps(receipt, indent=2) + "\n", "utf-8")


if __name__ == "__main__":
    main()
