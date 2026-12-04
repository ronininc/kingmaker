#!/usr/bin/env python3
"""Bounded, offline LTX-Video worker used by the Solomon distributed runtime."""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import subprocess
import sys
import time
from pathlib import Path

import yaml
from huggingface_hub import hf_hub_download


def sha256_file(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def bounded_int(value: object, default: int, minimum: int, maximum: int) -> int:
    try:
        parsed = int(value)  # type: ignore[arg-type]
    except (TypeError, ValueError):
        parsed = default
    return max(minimum, min(maximum, parsed))


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--request", required=True)
    parser.add_argument("--response", required=True)
    parser.add_argument("--output", required=True)
    args = parser.parse_args()

    request_path = Path(args.request).resolve()
    response_path = Path(args.response).resolve()
    output_dir = Path(args.output).resolve()
    output_dir.mkdir(parents=True, exist_ok=True)
    request = json.loads(request_path.read_text("utf-8"))
    proposal = request.get("proposal", request)
    task = proposal.get("task", {})
    prompt = str(task.get("prompt", request.get("prompt", ""))).strip()
    if not prompt or len(prompt) > 2_000:
        raise RuntimeError("LTX_PROMPT_REQUIRED_OR_TOO_LONG")

    configured_root = os.environ.get("SOLOMON_LTX_VIDEO_ROOT", "").strip()
    script_path = Path(__file__).resolve()
    candidates = [
        Path(configured_root).resolve() if configured_root else None,
        script_path.parents[2] / "engines" / "ltx-video" if len(script_path.parents) > 2 else None,
        script_path.parents[1] / "engines" / "ltx-video" if len(script_path.parents) > 1 else None,
    ]
    ltx_root = next((path for path in candidates if path is not None and (path / "inference.py").is_file()), Path("/nonexistent"))
    if not (ltx_root / "inference.py").is_file():
        raise RuntimeError("LTX_REPOSITORY_NOT_INSTALLED")

    source_path = task.get("sourcePath")
    source: Path | None = Path(str(source_path)).resolve() if source_path else None
    if source is not None:
        if not source.is_file():
            raise RuntimeError("LTX_SOURCE_NOT_FOUND")
        expected_hash = str(task.get("sourceSha256", proposal.get("sourceSha256", ""))).lower()
        if not expected_hash or sha256_file(source) != expected_hash:
            raise RuntimeError("LTX_IMMUTABLE_SOURCE_HASH_MISMATCH")

    profile = str(proposal.get("modelProfile", proposal.get("executionParameters", {}).get("modelProfile", "")))
    if profile == "ltx-video":
        model_filename = "ltxv-13b-0.9.8-distilled.safetensors"
        config_filename = "ltxv-13b-0.9.8-distilled.yaml"
    elif profile == "ltx-video-2b-distilled":
        model_filename = "ltxv-2b-0.9.8-distilled.safetensors"
        config_filename = "ltxv-2b-0.9.8-distilled.yaml"
    else:
        raise RuntimeError("LTX_DIRECT_MODEL_PROFILE_NOT_AUTHORIZED")
    upscaler_filename = "ltxv-spatial-upscaler-0.9.8.safetensors"
    model_path = Path(hf_hub_download(
        repo_id="Lightricks/LTX-Video", filename=model_filename,
        repo_type="model", local_files_only=True,
    )).resolve()
    upscaler_path = Path(hf_hub_download(
        repo_id="Lightricks/LTX-Video", filename=upscaler_filename,
        repo_type="model", local_files_only=True,
    )).resolve()

    base_config = yaml.safe_load((ltx_root / "configs" / config_filename).read_text("utf-8"))
    base_config["checkpoint_path"] = str(model_path)
    base_config["spatial_upscaler_model_path"] = str(upscaler_path)
    # Prompt enhancement loads two additional large models. Solomon performs its
    # own governed prompt planning, so the constrained worker must not load them.
    base_config["prompt_enhancement_words_threshold"] = 0
    runtime_config = output_dir / "solomon-ltx-2b-runtime.yaml"
    runtime_config.write_text(yaml.safe_dump(base_config, sort_keys=False), "utf-8")

    parameters = proposal.get("executionParameters", {})
    correction_attempt = bounded_int(request.get("correctionAttempt"), 0, 0, 2)
    height = bounded_int(parameters.get("height"), 256, 192, 512)
    width = bounded_int(parameters.get("width"), 448, 256, 768)
    frames = bounded_int(parameters.get("numFrames"), 9, 1, 49)
    frame_rate = bounded_int(parameters.get("frameRate"), 8, 1, 30)
    command = [
        sys.executable, str(ltx_root / "inference.py"),
        "--prompt", prompt,
        "--output_path", str(output_dir),
        "--pipeline_config", str(runtime_config),
        "--height", str(height), "--width", str(width),
        "--num_frames", str(frames), "--frame_rate", str(frame_rate),
        "--seed", str(171198 + correction_attempt),
    ]
    if source is not None:
        operation = str(task.get("operation", "VIDEO_TO_VIDEO"))
        if operation == "VIDEO_EXTENSION":
            command.extend(["--conditioning_media_paths", str(source), "--conditioning_start_frames", "0"])
        else:
            command.extend([
                "--input_media_path", str(source),
                "--image_cond_noise_scale", str(0.15 if correction_attempt == 0 else 0.08),
            ])

    env = {
        **os.environ,
        "HF_HUB_OFFLINE": "1",
        "TRANSFORMERS_OFFLINE": "1",
        "DIFFUSERS_OFFLINE": "1",
        "TOKENIZERS_PARALLELISM": "false",
        "PYTORCH_ENABLE_MPS_FALLBACK": "1",
    }
    started = time.monotonic()
    completed = subprocess.run(command, cwd=ltx_root, env=env, text=True, capture_output=True, timeout=45 * 60)
    if completed.returncode != 0:
        tail = (completed.stderr or completed.stdout)[-2_000:]
        raise RuntimeError(f"LTX_INFERENCE_FAILED:{tail}")
    candidates = sorted(
        [*output_dir.glob("video_output_*.mp4"), *output_dir.glob("image_output_*.png")],
        key=lambda path: path.stat().st_mtime,
    )
    if not candidates:
        raise RuntimeError("LTX_OUTPUT_MISSING")
    generated = candidates[-1]
    receipt = {
        "outputPath": str(generated),
        "observations": [
            f"{profile} executed locally with network access disabled.",
            f"Generated {frames} frame(s) at {width}x{height} using the authorized model tier.",
        ],
        "suggestions": [] if profile == "ltx-video" else ["Route final-quality work to a 13B LTX or 14B VACE worker when one is enrolled."],
        "metrics": {
            "modelProfile": profile,
            "elapsedMs": round((time.monotonic() - started) * 1000),
            "sourceVerified": source is not None,
            "correctionAttempt": correction_attempt,
            "networkUsed": False,
            "outputSha256": sha256_file(generated),
        },
    }
    response_path.write_text(json.dumps(receipt, indent=2) + "\n", "utf-8")


if __name__ == "__main__":
    main()
