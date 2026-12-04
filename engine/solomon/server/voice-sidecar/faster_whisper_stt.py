#!/usr/bin/env python3
"""Solomon local STT sidecar entry — faster-whisper (PREFERRED lane).

Adopted from the SYSTRAN/faster-whisper upstream (MIT, pinned SHA
ed9a06cd89a93e47838f564998a6c09b655d7f43) via a thin Solomon wrapper: it loads a
LOCAL model (no network at inference) and transcribes a wav file, printing a
single JSON line to stdout so the Node supervisor can consume it.

Usage: python faster_whisper_stt.py <wav-path>
Env:
  SOLOMON_FW_MODEL       model name/size (default: tiny.en)
  SOLOMON_FW_MODEL_DIR   local download_root cache dir (weights are NOT committed)
  SOLOMON_FW_COMPUTE     compute type (default: int8)

Truthful failure: on any error it prints {"ok": false, "error": "..."} and exits
1. It never fabricates a transcript.
"""
import json
import os
import sys
import time


def main() -> int:
    if len(sys.argv) < 2:
        print(json.dumps({"ok": False, "error": "usage: faster_whisper_stt.py <wav>"}))
        return 2
    wav = sys.argv[1]
    if not os.path.exists(wav):
        print(json.dumps({"ok": False, "error": f"wav not found: {wav}"}))
        return 2

    model_name = os.environ.get("SOLOMON_FW_MODEL", "tiny.en")
    model_dir = os.environ.get("SOLOMON_FW_MODEL_DIR") or None
    compute = os.environ.get("SOLOMON_FW_COMPUTE", "int8")
    # Owner-vocabulary bias (the fallback twin of whisper.cpp's --prompt): the Node supervisor passes the
    # same initial prompt here so "CRM" isn't heard as "serum" on this lane too. Empty => no bias.
    initial_prompt = (os.environ.get("SOLOMON_FW_PROMPT") or "").strip() or None

    try:
        from faster_whisper import WhisperModel  # type: ignore
    except Exception as exc:  # noqa: BLE001
        print(json.dumps({"ok": False, "error": f"faster_whisper import failed: {exc}"}))
        return 1

    try:
        load_start = time.time()
        model = WhisperModel(model_name, device="cpu", compute_type=compute, download_root=model_dir, local_files_only=True)
        load_ms = round((time.time() - load_start) * 1000, 1)

        infer_start = time.time()
        segments, info = model.transcribe(wav, beam_size=1, initial_prompt=initial_prompt)
        text = "".join(seg.text for seg in segments).strip()
        infer_ms = round((time.time() - infer_start) * 1000, 1)

        print(json.dumps({
            "ok": True,
            "lane": "faster-whisper",
            "model": model_name,
            "compute": compute,
            "transcript": text,
            "language": getattr(info, "language", None),
            "durationS": round(getattr(info, "duration", 0.0), 2),
            "loadMs": load_ms,
            "inferenceMs": infer_ms,
        }))
        return 0
    except Exception as exc:  # noqa: BLE001
        print(json.dumps({"ok": False, "error": f"transcription failed: {exc}"}))
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
