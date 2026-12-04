"""Sovereign model-weight integrity check for acquired media weights (Boundary 1, Python lane).

Mirrors server/src/runtime/model-integrity.ts in the Python sidecar that pulls HuggingFace weights:
format-safety scan of pickle-family files BEFORE anything loads them, sha256 fingerprints, and
trust-on-first-use pinning with mismatch refusal. It NEVER deserializes a weight. Data-only formats
(.safetensors / .gguf) cannot carry executable code, so they are hash-pinned only; pickle-family
files (.pt/.bin/.pkl/.ckpt/...) execute arbitrary Python on load and are statically scanned for the
module/callable needles a malicious pickle wires through GLOBAL/REDUCE.

POLICY: fail-closed for media weights. An UNSAFE_FORMAT or a MISMATCH raises ModelIntegrityError so
the caller refuses to adopt the weights (the manifest is not written), which is the quarantine here.
TOFU honest limit: this detects CHANGE from the first pin, not compromise that predates it.
"""

from __future__ import annotations

import hashlib
import json
from datetime import datetime, timezone
from pathlib import Path

SAFE_EXT = {".safetensors", ".gguf", ".ggml"}
PICKLE_EXT = {".pt", ".pth", ".bin", ".ckpt", ".pkl", ".pickle", ".joblib", ".dat", ".model"}

# Dangerous module/callable pairs a malicious pickle reaches for. Benign model pickles reference
# torch/collections/numpy dtypes, deliberately NOT listed here (keeps precision high). Stored as
# latin1 byte needles so we match the exact on-disk bytes.
PICKLE_EXECUTION_NEEDLES = {
    "os.system": b"os\nsystem",
    "posix.system": b"posix\nsystem",
    "nt.system": b"nt\nsystem",
    "os.popen": b"os\npopen",
    "subprocess": b"subprocess",
    "builtins.eval": b"builtins\neval",
    "builtins.exec": b"builtins\nexec",
    "builtin.eval": b"__builtin__\neval",
    "builtin.exec": b"__builtin__\nexec",
    "builtins.__import__": b"builtins\n__import__",
    "importlib": b"importlib",
    "runpy": b"runpy",
    "pty.spawn": b"pty\nspawn",
    "socket": b"socket\nsocket",
    "commands.getoutput": b"commands\ngetoutput",
    "webbrowser.open": b"webbrowser\nopen",
    "requests.get": b"requests\nget",
}

HEAD_SCAN_BYTES = 2 * 1024 * 1024  # 2 MiB
TAIL_SCAN_BYTES = 512 * 1024  # 512 KiB


class ModelIntegrityError(Exception):
    """Raised when a weight is unsafe-format or fails its pin — the caller must refuse the weights."""


def classify_format(path: Path) -> str:
    ext = path.suffix.lower()
    if ext in SAFE_EXT:
        return "GGUF" if ext in {".gguf", ".ggml"} else "SAFETENSORS"
    if ext in PICKLE_EXT:
        try:
            with path.open("rb") as handle:
                magic = handle.read(4)
            if magic[:4] == b"PK\x03\x04":
                return "ZIP_WRAPPED"
        except OSError:
            pass
        return "PICKLE_FAMILY"
    return "UNKNOWN"


def scan_for_code_execution(path: Path) -> list[str]:
    """Bounded static scan (head + tail window). Never deserializes. Returns detected indicators."""
    fmt = classify_format(path)
    if fmt in {"SAFETENSORS", "GGUF"}:
        return []
    detections: list[str] = []
    try:
        size = path.stat().st_size
        with path.open("rb") as handle:
            head = handle.read(HEAD_SCAN_BYTES)
            tail = b""
            if size > HEAD_SCAN_BYTES + TAIL_SCAN_BYTES:
                handle.seek(max(0, size - TAIL_SCAN_BYTES))
                tail = handle.read(TAIL_SCAN_BYTES)
        hay = head + b"\x00" + tail
        for marker_id, needle in PICKLE_EXECUTION_NEEDLES.items():
            if needle in hay:
                detections.append(f"PICKLE_CODE_EXEC:{marker_id}")
        if fmt == "ZIP_WRAPPED":
            detections.append("ZIP_WRAPPED_PICKLE_REVIEW_REQUIRED")
        elif head[:1] == b"\x80" and not detections:
            detections.append("RAW_PICKLE_STREAM_NO_EXEC_MARKERS")
    except OSError as error:
        detections.append(f"WEIGHT_SCAN_IO_ERROR:{error}")
    return detections


def _dangerous(detections: list[str]) -> bool:
    return any(d.startswith("PICKLE_CODE_EXEC:") or d == "ZIP_WRAPPED_PICKLE_REVIEW_REQUIRED" for d in detections)


def sha256_file(path: Path) -> str:
    value = hashlib.sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            value.update(chunk)
    return value.hexdigest()


def _load_pins(pins_path: Path) -> dict:
    if pins_path.exists():
        try:
            return json.loads(pins_path.read_text("utf-8"))
        except (OSError, ValueError):
            return {}
    return {}


def verify_or_pin(model: str, entries: list[tuple[str, Path]], pins_path: Path) -> dict:
    """Verify each weight against its trust-on-first-use pin; pin unseen ones. Raises
    ModelIntegrityError on the first UNSAFE_FORMAT or MISMATCH so the caller can fail closed.
    Returns a verdict dict {status, files:[{filename, format, status, detections}]} on success."""
    pins = _load_pins(pins_path)
    now = datetime.now(timezone.utc).isoformat()
    file_verdicts: list[dict] = []
    changed = False

    for filename, path in entries:
        fmt = classify_format(path)
        detections = scan_for_code_execution(path)
        if _dangerous(detections):
            raise ModelIntegrityError(
                f"UNSAFE_FORMAT: {model}/{filename} is a code-execution-capable weight carrying "
                f"dangerous markers {detections}; refusing to adopt."
            )
        fingerprint = sha256_file(path)
        key = f"{model}/{filename}"
        pin = pins.get(key)
        if pin is None:
            pins[key] = {"sha256": fingerprint, "format": fmt, "safe": fmt in {"SAFETENSORS", "GGUF"}, "pinnedAt": now, "source": "TOFU"}
            changed = True
            file_verdicts.append({"filename": filename, "format": fmt, "status": "FIRST_SEEN_PINNED", "detections": detections})
        elif pin.get("sha256") == fingerprint:
            file_verdicts.append({"filename": filename, "format": fmt, "status": "VERIFIED", "detections": detections})
        else:
            raise ModelIntegrityError(
                f"MISMATCH: {model}/{filename} fingerprint changed since it was pinned "
                f"(expected {str(pin.get('sha256'))[:16]}…, observed {fingerprint[:16]}…); refusing to adopt."
            )

    if changed:
        pins_path.write_text(json.dumps(pins, indent=2) + "\n", "utf-8")
    return {"status": "OK", "model": model, "checkedAt": now, "files": file_verdicts}
