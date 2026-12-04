#!/usr/bin/env python3
"""Acquire allowlisted sovereign IMAGE-to-3D weights into a worker-owned HF cache.

Solomon's answer to Tripo 2.0, sovereign-first: TripoSR is the OPEN model from the same Tripo +
Stability lineage — code AND weights are MIT, so its output is clean for commercial use. Stable-Fast-3D
gives better UV-unwrapped PBR textures but is gated under the Stability Community License (free under
$1M revenue; accept the license + supply an HF token to fetch it). Both turn a single image into a
textured mesh; chain them after the existing text->image (FLUX) lane to get text->3D locally.

Mirrors acquire_video_model.py exactly: huggingface_hub download -> model_integrity fail-closed verify
(Boundary 1, WEIGHTS) -> pinned manifest. An unsafe or fingerprint-mismatched weight raises, the
manifest is NOT written, and a machine-readable MODEL_INFECTION incident is emitted for the TS caller.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import sys
from datetime import datetime, timezone
from pathlib import Path

# NOTE: huggingface_hub / model_integrity are imported lazily inside main() so `--list` (catalog
# inspection) works on any interpreter, even one without the heavy sidecar deps installed.

# license: which output-boundary the mesh inherits ([[tss-personal-program-commercial-output-boundary]])
MODEL_SPECS = {
    # Primary sovereign path — MIT code AND weights, no gate, ~1.6 GB.
    "triposr": {
        "repo": "stabilityai/TripoSR",
        "snapshot": True,
        "license": "MIT",
        "gated": False,
        "note": "single-image -> mesh; MIT weights, clean for commercial output",
    },
    # Better UV/PBR textures, but gated: accept the license on the HF page and export HF_TOKEN first.
    "stable-fast-3d": {
        "repo": "stabilityai/stable-fast-3d",
        "snapshot": True,
        "license": "Stability Community License (free < $1M revenue)",
        "gated": True,
        "note": "single-image -> UV-unwrapped PBR mesh; gated, needs HF_TOKEN + license acceptance",
    },
}


def digest(path: Path) -> str:
    value = hashlib.sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            value.update(chunk)
    return value.hexdigest()


def main() -> None:
    if "--list" in sys.argv:
        print(json.dumps({"models": [
            {"name": name, **{k: v for k, v in spec.items() if k in ("repo", "license", "gated", "note")}}
            for name, spec in sorted(MODEL_SPECS.items())
        ]}, indent=2))
        return

    parser = argparse.ArgumentParser(description="Acquire sovereign image-to-3D weights")
    parser.add_argument("--model", required=True, choices=sorted(MODEL_SPECS))
    parser.add_argument("--model-root", required=True)
    args = parser.parse_args()

    from huggingface_hub import hf_hub_download, snapshot_download
    from model_integrity import ModelIntegrityError, verify_or_pin

    target = Path(args.model_root).resolve()
    target.mkdir(parents=True, exist_ok=True)
    cache_root = Path(os.environ.get("HF_HOME", target.parent / "hf-cache")).resolve()
    os.environ["HF_HOME"] = str(cache_root)
    os.environ.setdefault("HF_HUB_DISABLE_XET", "1")
    spec = MODEL_SPECS[args.model]

    if spec.get("gated") and not (os.environ.get("HF_TOKEN") or os.environ.get("HUGGING_FACE_HUB_TOKEN")):
        print(json.dumps({
            "status": "GATED_MODEL_NEEDS_TOKEN", "model": args.model, "repository": spec["repo"],
            "license": spec["license"],
            "detail": f"Accept the license at https://huggingface.co/{spec['repo']} and export HF_TOKEN, then retry.",
        }))
        sys.exit(2)

    resolved: list[tuple[str, Path]] = []
    snapshot_root: Path | None = None
    if spec.get("snapshot"):
        snapshot = Path(snapshot_download(repo_id=str(spec["repo"]), repo_type="model")).resolve()
        snapshot_root = snapshot
        resolved.extend((str(path.relative_to(snapshot)), path.resolve())
                        for path in snapshot.rglob("*") if path.is_file())
    else:
        for filename in spec["files"]:
            resolved.append((str(filename), Path(hf_hub_download(
                repo_id=str(spec["repo"]), filename=str(filename), repo_type="model")).resolve()))

    pins_path = target / "model-integrity-pins.json"
    try:
        integrity = verify_or_pin(args.model, resolved, pins_path)
    except ModelIntegrityError as error:
        incident = {"status": "MODEL_INFECTION", "boundary": "WEIGHTS", "model": args.model,
                    "repository": spec["repo"], "detail": str(error), "contained": True,
                    "at": datetime.now(timezone.utc).isoformat()}
        with (target / "model-integrity-incidents.jsonl").open("a", encoding="utf-8") as handle:
            handle.write(json.dumps(incident) + "\n")
        print(json.dumps(incident))
        sys.exit(3)

    manifest = {
        "schemaVersion": "solomon-model-cache-v1",
        "model": args.model,
        "repository": spec["repo"],
        "license": spec["license"],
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
    print(json.dumps({"status": "MODEL_ACQUIRED", "model": args.model, "license": spec["license"],
                      "files": len(resolved), "bytes": sum(item["bytes"] for item in manifest["files"]),
                      "integrity": integrity["status"]}))


if __name__ == "__main__":
    main()
