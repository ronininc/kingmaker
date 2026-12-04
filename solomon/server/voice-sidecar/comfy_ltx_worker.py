#!/usr/bin/env python3
"""Quantized LTX 2B preview bridge for low-memory ComfyUI workers."""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import socket
import subprocess
import time
import urllib.error
import urllib.request
from pathlib import Path


MODEL_FILE = "ltxv-2b-0.9.8-distilled-q3_k_m.gguf"
TEXT_FILE = "t5xxl_fp16-q4_0.gguf"
VAE_FILE = "ltxv_0.9.5_vae_fp16.safetensors"


def digest(path: Path) -> str:
    value = hashlib.sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            value.update(chunk)
    return value.hexdigest()


def free_port() -> int:
    with socket.socket() as handle:
        handle.bind(("127.0.0.1", 0))
        return int(handle.getsockname()[1])


def request_json(url: str, payload: dict | None = None, timeout: float = 10) -> dict:
    body = None if payload is None else json.dumps(payload).encode("utf-8")
    request = urllib.request.Request(url, data=body, headers={"content-type": "application/json"})
    with urllib.request.urlopen(request, timeout=timeout) as response:
        return json.loads(response.read().decode("utf-8"))


def manifest_files(model_root: Path) -> dict[str, Path]:
    path = model_root / "ltx-video-2b-quantized" / "model-manifest.json"
    if not path.is_file():
        raise RuntimeError("COMFY_LTX_MODEL_MANIFEST_MISSING")
    manifest = json.loads(path.read_text("utf-8"))
    resolved = {str(item.get("filename") or Path(str(item["path"])).name): Path(str(item["path"])).resolve() for item in manifest.get("files", [])}
    for name in [MODEL_FILE, TEXT_FILE, VAE_FILE]:
        if name not in resolved or not resolved[name].is_file():
            raise RuntimeError(f"COMFY_LTX_WEIGHT_MISSING:{name}")
    return resolved


def link_model(source: Path, destination: Path) -> None:
    destination.parent.mkdir(parents=True, exist_ok=True)
    if destination.exists() or destination.is_symlink():
        if destination.resolve() == source.resolve():
            return
        raise RuntimeError(f"COMFY_LTX_MODEL_COLLISION:{destination}")
    destination.symlink_to(source)


def workflow(prompt: str, width: int, height: int, frames: int, fps: int, seed: int) -> dict:
    negative = "low quality, motion smear, temporal inconsistency, deformed objects, distorted geometry, flicker, jitter"
    return {
        "1": {"class_type": "UnetLoaderGGUF", "inputs": {"unet_name": MODEL_FILE}},
        "2": {"class_type": "CLIPLoaderGGUF", "inputs": {"clip_name": TEXT_FILE, "type": "ltxv"}},
        "3": {"class_type": "VAELoader", "inputs": {"vae_name": VAE_FILE}},
        "4": {"class_type": "CLIPTextEncode", "inputs": {"text": prompt, "clip": ["2", 0]}},
        "5": {"class_type": "CLIPTextEncode", "inputs": {"text": negative, "clip": ["2", 0]}},
        "6": {"class_type": "LTXVConditioning", "inputs": {"positive": ["4", 0], "negative": ["5", 0], "frame_rate": float(fps)}},
        "7": {"class_type": "EmptyLTXVLatentVideo", "inputs": {"width": width, "height": height, "length": frames, "batch_size": 1}},
        "8": {"class_type": "LTXVScheduler", "inputs": {"steps": 8, "max_shift": 2.05, "base_shift": 0.95, "stretch": True, "terminal": 0.1, "latent": ["7", 0]}},
        "9": {"class_type": "KSamplerSelect", "inputs": {"sampler_name": "res_multistep"}},
        "10": {"class_type": "SamplerCustom", "inputs": {"model": ["1", 0], "add_noise": True, "noise_seed": seed, "cfg": 1.0, "positive": ["6", 0], "negative": ["6", 1], "sampler": ["9", 0], "sigmas": ["8", 0], "latent_image": ["7", 0]}},
        "11": {"class_type": "VAEDecode", "inputs": {"samples": ["10", 0], "vae": ["3", 0]}},
        "12": {"class_type": "SaveWEBM", "inputs": {"images": ["11", 0], "filename_prefix": "solomon-ltx-preview", "codec": "vp9", "fps": float(fps), "crf": 22.0}},
    }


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
    if str(proposal.get("modelProfile", parameters.get("modelProfile", ""))) != "ltx-video-2b-quantized":
        raise RuntimeError("COMFY_LTX_QUANTIZED_PROFILE_REQUIRED")
    if task.get("sourcePath"):
        raise RuntimeError("COMFY_LTX_PREVIEW_TEXT_ONLY_ROUTE_CONDITIONED_EDITS_TO_VACE")
    prompt = str(task.get("prompt", "")).strip()
    if not prompt or len(prompt) > 2_000:
        raise RuntimeError("COMFY_LTX_PROMPT_REQUIRED_OR_TOO_LONG")

    comfy_root = Path(os.environ.get("SOLOMON_COMFY_ROOT", "engines/comfyui")).resolve()
    if not (comfy_root / "main.py").is_file():
        raise RuntimeError("COMFYUI_NOT_INSTALLED")
    model_root = Path(os.environ.get("SOLOMON_WORKER_MODEL_ROOT", "data/worker-node/models")).resolve()
    files = manifest_files(model_root)
    link_model(files[MODEL_FILE], comfy_root / "models" / "diffusion_models" / MODEL_FILE)
    link_model(files[TEXT_FILE], comfy_root / "models" / "text_encoders" / TEXT_FILE)
    link_model(files[VAE_FILE], comfy_root / "models" / "vae" / VAE_FILE)

    output_dir = Path(args.output).resolve()
    output_dir.mkdir(parents=True, exist_ok=True)
    log_path = output_dir / "comfyui.log"
    port = free_port()
    env = {**os.environ, "HF_HUB_OFFLINE": "1", "TRANSFORMERS_OFFLINE": "1", "DIFFUSERS_OFFLINE": "1", "TOKENIZERS_PARALLELISM": "false", "PYTORCH_ENABLE_MPS_FALLBACK": "1"}
    command = [os.sys.executable, str(comfy_root / "main.py"), "--listen", "127.0.0.1", "--port", str(port), "--disable-auto-launch", "--novram", "--disable-all-custom-nodes", "--whitelist-custom-nodes", "ComfyUI-GGUF", "--output-directory", str(output_dir)]
    started = time.monotonic()
    with log_path.open("w", encoding="utf-8") as log:
        process = subprocess.Popen(command, cwd=comfy_root, env=env, stdout=log, stderr=subprocess.STDOUT, text=True)
        try:
            base = f"http://127.0.0.1:{port}"
            for _ in range(600):
                if process.poll() is not None:
                    raise RuntimeError(f"COMFYUI_EXITED_EARLY:{log_path}")
                try:
                    request_json(f"{base}/system_stats", timeout=1)
                    break
                except (urllib.error.URLError, TimeoutError):
                    time.sleep(0.5)
            else:
                raise RuntimeError("COMFYUI_START_TIMEOUT")
            width = max(256, min(448, int(parameters.get("width", 320))))
            height = max(192, min(320, int(parameters.get("height", 192))))
            width = (width // 32) * 32
            height = (height // 32) * 32
            frames = max(9, min(17, int(parameters.get("numFrames", 9))))
            frames = ((frames - 1) // 8) * 8 + 1
            fps = max(1, min(16, int(parameters.get("frameRate", 8))))
            attempt = max(0, min(2, int(request.get("correctionAttempt", 0))))
            queued = request_json(f"{base}/prompt", {"prompt": workflow(prompt, width, height, frames, fps, 171198 + attempt)}, timeout=30)
            prompt_id = str(queued.get("prompt_id", ""))
            if not prompt_id:
                raise RuntimeError(f"COMFYUI_PROMPT_REJECTED:{queued}")
            for _ in range(5400):
                if process.poll() is not None:
                    raise RuntimeError(f"COMFYUI_EXITED_DURING_INFERENCE:{log_path}")
                try:
                    history = request_json(f"{base}/history/{prompt_id}", timeout=5)
                except (urllib.error.URLError, TimeoutError):
                    time.sleep(0.5)
                    continue
                if prompt_id in history:
                    status = history[prompt_id].get("status", {})
                    if status.get("status_str") == "error":
                        raise RuntimeError(f"COMFYUI_INFERENCE_FAILED:{status}:log={log_path}")
                    break
                time.sleep(0.5)
            else:
                raise RuntimeError("COMFYUI_INFERENCE_TIMEOUT")
        finally:
            process.terminate()
            try:
                process.wait(timeout=10)
            except subprocess.TimeoutExpired:
                process.kill()

    videos = sorted(output_dir.rglob("solomon-ltx-preview*.webm"), key=lambda path: path.stat().st_mtime)
    if not videos:
        raise RuntimeError(f"COMFY_LTX_OUTPUT_MISSING:log={log_path}")
    output = videos[-1]
    receipt = {
        "outputPath": str(output),
        "observations": ["Quantized LTX-Video 2B 0.9.8 distilled executed locally through the low-memory ComfyUI graph."],
        "suggestions": ["Use the 13B LTX or 14B VACE profile on a stronger enrolled worker for final-quality output."],
        "metrics": {"modelProfile": "ltx-video-2b-quantized", "quantization": "Q3_K_M + Q4_0 text encoder", "elapsedMs": round((time.monotonic() - started) * 1000), "correctionAttempt": attempt, "networkUsed": False, "outputSha256": digest(output)},
    }
    Path(args.response).write_text(json.dumps(receipt, indent=2) + "\n", "utf-8")


if __name__ == "__main__":
    main()
