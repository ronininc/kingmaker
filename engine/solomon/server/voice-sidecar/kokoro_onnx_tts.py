#!/usr/bin/env python3
"""Solomon local TTS sidecar — Kokoro-82M via ONNX runtime (torch-free).

Same Kokoro-82M model + voice assets as the pinned hexgrad/kokoro integration,
run through onnxruntime (kokoro-onnx) so the whole runtime can be packaged
hermetically as a standalone arm64 executable (no torch, no Homebrew Python, no
dev venv). LOCAL weights only; no network at inference; never writes a silent/
placeholder wav and calls it success.

LICENCE-CRITICAL: phonemisation does NOT use kokoro-onnx's built-in tokenizer.
That tokenizer imports phonemizer-fork and ctypes-loads libespeak-ng — both
GPL-3.0-or-later — INTO THIS PROCESS, which is not shippable in a commercial
binary. solomon_g2p installs a pure-vocab tokenizer before kokoro_onnx is
imported and phonemises with misaki (Apache-2.0) + spaCy (MIT), so nothing
copyleft is linked or distributed. Kokoro is then driven with is_phonemes=True.

Protocol (JSON lines on stdin; JSON events on stdout):
  {"op":"synthesize","text":"...","out":"/abs/path.wav","voice":"af_heart"}
     → tts.synthesized {path, sampleRate, channels, durationSec, samples, rms}
  {"op":"ready"}   → tts.ready {voices:[...]}
  {"op":"shutdown"}
Env: SOLOMON_KOKORO_ONNX_MODEL, SOLOMON_KOKORO_ONNX_VOICES, SOLOMON_KOKORO_VOICE,
     SOLOMON_SPACY_MODEL (optional override for the bundled en_core_web_sm dir)
"""
import json
import os
import sys
import wave
import time


def emit(event, **fields):
    sys.stdout.write(json.dumps({"event": event, **fields}) + "\n")
    sys.stdout.flush()


def main() -> int:
    model = os.environ.get("SOLOMON_KOKORO_ONNX_MODEL", "")
    voices = os.environ.get("SOLOMON_KOKORO_ONNX_VOICES", "")
    default_voice = os.environ.get("SOLOMON_KOKORO_VOICE", "af_heart")
    if not model or not voices or not os.path.exists(model) or not os.path.exists(voices):
        emit("tts.error", reason="missing_model_or_voices")
        return 1
    try:
        import solomon_g2p
        # MUST run before kokoro_onnx is imported: kokoro_onnx/__init__.py pulls
        # in .tokenizer at module scope, and that module is the GPL entry point.
        solomon_g2p.install_import_guard()
        solomon_g2p.install_pure_vocab_tokenizer()
        from kokoro_onnx import Kokoro
        import numpy as np
        import onnxruntime as ort
        # kokoro-onnx's default constructor creates its own unrestricted session;
        # the launcher's ORT_INTRA_OP_NUM_THREADS environment setting is not read
        # by that constructor. Apply the bound to the actual ONNX session.
        try:
            threads = max(1, min(3, int(os.environ.get("ORT_INTRA_OP_NUM_THREADS", "3"))))
        except ValueError:
            threads = 3
        options = ort.SessionOptions()
        options.intra_op_num_threads = threads
        options.inter_op_num_threads = 1
        options.execution_mode = ort.ExecutionMode.ORT_SEQUENTIAL
        options.add_session_config_entry("session.intra_op.allow_spinning", "0")
        options.add_session_config_entry("session.inter_op.allow_spinning", "0")
        session = ort.InferenceSession(model, sess_options=options,
                                       providers=[os.environ.get("ONNX_PROVIDER", "CPUExecutionProvider")])
        kokoro = Kokoro.from_session(session, voices)
        g2p = solomon_g2p.SolomonG2P()
    except Exception as e:  # noqa: BLE001
        emit("tts.error", reason="load_failed", detail=str(e)[:120])
        return 1
    emit("tts.ready", voices=kokoro.get_voices(), phonemizer="misaki-en", copyleft=False,
         intraOpThreads=session.get_session_options().intra_op_num_threads,
         interOpThreads=session.get_session_options().inter_op_num_threads,
         spinning=session.get_session_options().get_session_config_entry("session.intra_op.allow_spinning"))

    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        try:
            cmd = json.loads(line)
        except json.JSONDecodeError:
            emit("tts.error", reason="bad_command")
            continue
        op = cmd.get("op")
        if op == "shutdown":
            break
        if op == "ready":
            emit("tts.ready", voices=kokoro.get_voices(), phonemizer="misaki-en", copyleft=False)
            continue
        if op == "synthesize":
            started = time.perf_counter()
            text = str(cmd.get("text", "")).strip()
            out = str(cmd.get("out", ""))
            voice = str(cmd.get("voice", default_voice))
            try:
                speed = max(0.8, min(1.15, float(cmd.get("speed", 1.0))))
            except (TypeError, ValueError):
                speed = 1.0
            if not text or not out:
                emit("tts.error", reason="missing_text_or_out")
                continue
            try:
                # Phonemise ourselves, then hand Kokoro phonemes. is_phonemes=True
                # is what keeps kokoro-onnx from reaching for its espeak backend.
                phonemes = g2p.phonemize(text)
            except Exception as e:  # noqa: BLE001
                # A word with no permissive phoneme rendering is reported LOUDLY.
                # The alternative — letting Kokoro's vocab filter silently delete
                # it — would invert the meaning of the sentence with no error.
                emit("tts.error", reason="unpronounceable_text", detail=str(e)[:160])
                continue
            if not phonemes:
                emit("tts.error", reason="empty_phonemes")
                continue
            phonemized = time.perf_counter()
            try:
                samples, sr = kokoro.create(phonemes, voice=voice, speed=speed,
                                            lang="en-us", is_phonemes=True)
                generated = time.perf_counter()
                pcm = np.asarray(samples, dtype=np.float32)
                if pcm.size == 0 or float(np.sqrt(np.mean(pcm ** 2))) <= 0.0:
                    emit("tts.error", reason="empty_audio")
                    continue
                int16 = np.clip(pcm * 32767.0, -32768, 32767).astype("<i2")
                with wave.open(out, "wb") as w:
                    w.setnchannels(1)
                    w.setsampwidth(2)
                    w.setframerate(int(sr))
                    w.writeframes(int16.tobytes())
                emit("tts.synthesized", path=out, sampleRate=int(sr), channels=1,
                     samples=int(pcm.size), durationSec=round(pcm.size / float(sr), 3),
                     rms=round(float(np.sqrt(np.mean(pcm ** 2))), 4),
                     timing={"phonemizeMs": round((phonemized-started)*1000),
                             "inferenceMs": round((generated-phonemized)*1000),
                             "writeMs": round((time.perf_counter()-generated)*1000)})
            except Exception as e:  # noqa: BLE001
                emit("tts.error", reason="synth_failed", detail=str(e)[:120])
        else:
            emit("tts.error", reason="unknown_op", detail=str(op))
    return 0


if __name__ == "__main__":
    sys.exit(main())
