#!/usr/bin/env python3
"""Solomon Chatterbox TTS runner — the MIT human voice engine, invoked by
server/src/runtime/voice-synthesis.ts. Two ops on argv[1]:

  probe       import chatterbox, report {"ready": true, "device": "mps|cuda|cpu"}.
              Fails closed (ready:false + error) if chatterbox/torch aren't installed.
  synthesize  read {"text","out","voice","speed"} JSON on stdin, generate speech,
              write a WAV to "out", print {"ok": true, "sampleRate": N}.

It NEVER fabricates audio: any failure prints {"ok": false, "reason": "..."} and
writes nothing. Install on a capable node with:  pip install chatterbox-tts
"""
import json
import sys


def pick_device():
    try:
        import torch
        if torch.cuda.is_available():
            return "cuda"
        if getattr(torch.backends, "mps", None) is not None and torch.backends.mps.is_available():
            return "mps"
    except Exception:
        pass
    return "cpu"


def do_probe():
    try:
        import importlib
        importlib.import_module("chatterbox.tts")
        print(json.dumps({"ready": True, "device": pick_device()}))
    except Exception as exc:  # not installed / import error
        print(json.dumps({"ready": False, "reason": f"chatterbox import failed: {exc}"}))


_MODEL = None


def load_model(device):
    global _MODEL
    if _MODEL is None:
        from chatterbox.tts import ChatterboxTTS
        _MODEL = ChatterboxTTS.from_pretrained(device=device)
    return _MODEL


def do_synthesize():
    try:
        req = json.loads(sys.stdin.read() or "{}")
        text = str(req.get("text") or "").strip()
        out = str(req.get("out") or "").strip()
        if not text or not out:
            print(json.dumps({"ok": False, "reason": "text and out are required"}))
            return
        import torchaudio
        device = pick_device()
        model = load_model(device)
        # Chatterbox generate(); optional exaggeration/cfg could be threaded from req later.
        wav = model.generate(text)
        sr = int(getattr(model, "sr", 24000))
        torchaudio.save(out, wav, sr)
        print(json.dumps({"ok": True, "sampleRate": sr, "device": device}))
    except Exception as exc:
        print(json.dumps({"ok": False, "reason": f"chatterbox synthesis failed: {exc}"}))


def main():
    op = sys.argv[1] if len(sys.argv) > 1 else "probe"
    if op == "probe":
        do_probe()
    elif op == "synthesize":
        do_synthesize()
    else:
        print(json.dumps({"ok": False, "reason": f"unknown op {op}"}))


if __name__ == "__main__":
    main()
