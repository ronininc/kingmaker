#!/usr/bin/env python3
"""Acquire allowlisted sovereign video weights into a worker-owned HF cache."""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import sys
from datetime import datetime, timezone
from pathlib import Path

from huggingface_hub import hf_hub_download, snapshot_download

from model_integrity import ModelIntegrityError, verify_or_pin


MODEL_SPECS = {
    "ltx-video-2b-quantized": {
        "repo": "calcuis/ltxv-gguf",
        "files": [
            "ltxv-2b-0.9.8-distilled-q3_k_m.gguf",
            "t5xxl_fp16-q4_0.gguf",
            "ltxv_0.9.5_vae_fp16.safetensors",
        ],
    },
    "ltx-video-2b-distilled": {
        "repo": "Lightricks/LTX-Video",
        "files": [
            "ltxv-2b-0.9.8-distilled.safetensors", "ltxv-spatial-upscaler-0.9.8.safetensors",
            "text_encoder/config.json", "text_encoder/model-00001-of-00004.safetensors",
            "text_encoder/model-00002-of-00004.safetensors", "text_encoder/model-00003-of-00004.safetensors",
            "text_encoder/model-00004-of-00004.safetensors", "text_encoder/model.safetensors.index.json",
            "tokenizer/added_tokens.json", "tokenizer/special_tokens_map.json", "tokenizer/spiece.model", "tokenizer/tokenizer_config.json",
        ],
    },
    "ltx-video": {
        "repo": "Lightricks/LTX-Video",
        "files": [
            "ltxv-13b-0.9.8-distilled.safetensors", "ltxv-spatial-upscaler-0.9.8.safetensors",
            "text_encoder/config.json", "text_encoder/model-00001-of-00004.safetensors",
            "text_encoder/model-00002-of-00004.safetensors", "text_encoder/model-00003-of-00004.safetensors",
            "text_encoder/model-00004-of-00004.safetensors", "text_encoder/model.safetensors.index.json",
            "tokenizer/added_tokens.json", "tokenizer/special_tokens_map.json", "tokenizer/spiece.model", "tokenizer/tokenizer_config.json",
        ],
    },
    "wan-vace-1.3b": {"repo": "Wan-AI/Wan2.1-VACE-1.3B", "snapshot": True},
    "wan-vace-14b": {"repo": "Wan-AI/Wan2.1-VACE-14B", "snapshot": True},
}


def digest(path: Path) -> str:
    value = hashlib.sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            value.update(chunk)
    return value.hexdigest()


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--model", required=True, choices=sorted(MODEL_SPECS))
    parser.add_argument("--model-root", required=True)
    args = parser.parse_args()
    target = Path(args.model_root).resolve()
    target.mkdir(parents=True, exist_ok=True)
    cache_root = Path(os.environ.get("HF_HOME", target.parent / "hf-cache")).resolve()
    os.environ["HF_HOME"] = str(cache_root)
    os.environ.setdefault("HF_HUB_DISABLE_XET", "1")
    spec = MODEL_SPECS[args.model]
    resolved: list[tuple[str, Path]] = []
    snapshot_root: Path | None = None
    if spec.get("snapshot"):
        snapshot = Path(snapshot_download(repo_id=str(spec["repo"]), repo_type="model")).resolve()
        snapshot_root = snapshot
        resolved.extend((str(path.relative_to(snapshot)), path.resolve()) for path in snapshot.rglob("*") if path.is_file())
    else:
        for filename in spec["files"]:
            resolved.append((str(filename), Path(hf_hub_download(repo_id=str(spec["repo"]), filename=str(filename), repo_type="model")).resolve()))
    # Boundary 1 (Python lane): verify each weight's format-safety + fingerprint BEFORE the weights
    # are adopted. Fail-closed — an unsafe (pickle code-exec) or fingerprint-mismatched weight raises,
    # the manifest is NOT written (so the runtime never treats the weights as acquired), and a
    # machine-readable MODEL_INFECTION incident is emitted for the spawning TS caller to forward to
    # the Kingmaker alert bus. Data-only .safetensors/.gguf are hash-pinned (trust-on-first-use).
    pins_path = target / "model-integrity-pins.json"
    try:
        integrity = verify_or_pin(args.model, resolved, pins_path)
    except ModelIntegrityError as error:
        incident = {"status": "MODEL_INFECTION", "boundary": "WEIGHTS", "model": args.model, "repository": spec["repo"], "detail": str(error), "contained": True, "at": datetime.now(timezone.utc).isoformat()}
        with (target / "model-integrity-incidents.jsonl").open("a", encoding="utf-8") as handle:
            handle.write(json.dumps(incident) + "\n")
        print(json.dumps(incident))
        sys.exit(3)

    manifest = {
        "schemaVersion": "solomon-model-cache-v1",
        "model": args.model,
        "repository": spec["repo"],
        "acquiredAt": datetime.now(timezone.utc).isoformat(),
        "cacheRoot": str(cache_root),
        "snapshotRoot": str(snapshot_root) if snapshot_root else None,
        "integrity": integrity,
        "files": [
            {"filename": filename, "path": str(path), "bytes": path.stat().st_size, "sha256": digest(path)}
            for filename, path in resolved
        ],
    }
    (target / "model-manifest.json").write_text(json.dumps(manifest, indent=2) + "\n", "utf-8")
    print(json.dumps({"status": "MODEL_ACQUIRED", "model": args.model, "files": len(resolved), "bytes": sum(item["bytes"] for item in manifest["files"]), "integrity": integrity["status"]}))


if __name__ == "__main__":
    main()
