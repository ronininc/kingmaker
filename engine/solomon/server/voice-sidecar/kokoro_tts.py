#!/usr/bin/env python3
"""Solomon local TTS sidecar entry — Kokoro-82M (LOCAL streaming TTS lane).

Adapted from hexgrad/kokoro (Apache-2.0, pinned SHA
dfb907a02bba8152ca444717ca5d78747ccb4bec). Synthesizes text to a wav file using
LOCAL weights (downloaded once to a gitignored cache; NEVER committed) and prints
a single JSON line with the output path + timing. No network at inference.

Usage: python kokoro_tts.py <text> <out-wav>
Env:
  SOLOMON_KOKORO_VOICE   voice id (default: af_heart)
  SOLOMON_KOKORO_LANG    lang code (default: a  = American English)

Truthful failure: prints {"ok": false, "error": "..."} and exits 1 on any error.
It never writes a silent/placeholder wav and calls it success.
"""
import json
import os
import sys
import time
import wave


def main() -> int:
    if len(sys.argv) < 3:
        print(json.dumps({"ok": False, "error": "usage: kokoro_tts.py <text> <out-wav>"}))
        return 2
    text = sys.argv[1]
    out = sys.argv[2]
    voice = os.environ.get("SOLOMON_KOKORO_VOICE", "af_heart")
    lang = os.environ.get("SOLOMON_KOKORO_LANG", "a")

    try:
        import numpy as np  # type: ignore
        from kokoro import KPipeline  # type: ignore
    except Exception as exc:  # noqa: BLE001
        print(json.dumps({"ok": False, "error": f"kokoro import failed: {exc}"}))
        return 1

    try:
        start = time.time()
        pipeline = KPipeline(lang_code=lang)
        chunks = []
        for _, _, audio in pipeline(text, voice=voice):
            chunks.append(audio)
        if not chunks:
            print(json.dumps({"ok": False, "error": "no audio produced"}))
            return 1
        audio = np.concatenate(chunks)
        pcm = (np.clip(audio, -1.0, 1.0) * 32767).astype("<i2")
        with wave.open(out, "wb") as wf:
            wf.setnchannels(1)
            wf.setsampwidth(2)
            wf.setframerate(24000)
            wf.writeframes(pcm.tobytes())
        infer_ms = round((time.time() - start) * 1000, 1)
        rms = float(np.sqrt(np.mean(np.square(audio)))) if audio.size else 0.0
        print(json.dumps({
            "ok": True,
            "lane": "kokoro",
            "voice": voice,
            "out": out,
            "bytes": os.path.getsize(out),
            "durationS": round(len(audio) / 24000, 2),
            "rms": round(rms, 4),
            "silent": rms < 1e-4,
            "inferenceMs": infer_ms,
        }))
        return 0
    except Exception as exc:  # noqa: BLE001
        print(json.dumps({"ok": False, "error": f"synthesis failed: {exc}"}))
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
