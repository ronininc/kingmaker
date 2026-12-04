#!/usr/bin/env python3
"""Solomon local speaker-identification sidecar — real sherpa-onnx speaker embeddings.

A supervised local subprocess (no network, no cloud, no key). It owns ONE sherpa-onnx
SpeakerEmbeddingExtractor over the pinned bilingual CAM++ model and computes a fixed-dim
VOICEPRINT (speaker embedding) from post-clap command audio.

Privacy contract (a deliberate, minimal widening of the wake sidecar's "no audio content"
rule): this process runs NO STT, emits NO transcript, persists NO audio or embedding to
disk, and opens NO network connection. The ONE audio-derived value it emits is the speaker
embedding itself — that IS the point of the sidecar. That embedding is IRREVOCABLE BIOMETRIC
DATA: it is handed to the local parent over stdout and must be handled downstream under the
biometric shield (local-only, sealed at rest, never egress on any channel). It is L2-normalized
here so the parent's matching is a plain dot product and enrollment/runtime vectors are comparable.

Separate process from the wake spotter on purpose: an embedding pass must never queue behind —
or starve — the real-time wake keyword stream.

Protocol (JSON lines):
  stdin:   {"op":"embed_wav","path":"/abs.wav","utteranceId":"..."}
           {"op":"embed_pcm","pcm":"<base64 float32 mono>","sampleRate":16000,"utteranceId":"..."}
           {"op":"get_readiness"}  {"op":"shutdown"}
  stdout:  speaker.model_loaded {dim, checksum, modelId}
           speaker.embedding {utteranceId, dim, embedding:[...], frames, sampleRate}
           speaker.readiness {state, dim, checksum}
           speaker.error {reason, detail}
  NEVER: raw PCM, transcript text, or any audio content other than the embedding vector.
"""
import sys
import os
import json
import time
import hashlib
import wave
import base64

SESSION_ID = os.environ.get("SOLOMON_SPEAKER_SESSION", "speaker-session")
MODEL_PATH = os.environ.get("SOLOMON_SPEAKER_MODEL", "")
MODEL_ID = os.environ.get("SOLOMON_SPEAKER_MODEL_ID", "3dspeaker-campplus-sv-zh-en")

_seq = 0


def emit(event, **fields):
    global _seq
    _seq += 1
    rec = {"event": event, "sessionId": SESSION_ID, "seq": _seq, "ts": time.time(), "modelId": MODEL_ID}
    rec.update(fields)
    sys.stdout.write(json.dumps(rec) + "\n")
    sys.stdout.flush()


def sha256_file(path):
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 16), b""):
            h.update(chunk)
    return h.hexdigest()


class SpeakerId:
    def __init__(self):
        self.extractor = None
        self.dim = 0
        self.checksum = ""

    def load(self):
        if not MODEL_PATH or not os.path.exists(MODEL_PATH):
            emit("speaker.error", reason="missing_model", detail=os.path.basename(MODEL_PATH or ""))
            return False
        import sherpa_onnx  # lazy so readiness can report honestly
        self.checksum = sha256_file(MODEL_PATH)
        cfg = sherpa_onnx.SpeakerEmbeddingExtractorConfig(model=MODEL_PATH, num_threads=1, debug=False, provider="cpu")
        self.extractor = sherpa_onnx.SpeakerEmbeddingExtractor(cfg)
        self.dim = int(self.extractor.dim)
        emit("speaker.model_loaded", dim=self.dim, checksum=self.checksum, modelId=MODEL_ID)
        return True

    def readiness(self):
        emit("speaker.readiness", state="MODEL_LOADED" if self.extractor else "UNLOADED",
             dim=self.dim, checksum=self.checksum)

    def _embed(self, samples, sample_rate):
        # samples: numpy float32 mono in [-1, 1]. Returns an L2-normalized python list.
        import numpy as np
        s = self.extractor.create_stream()
        s.accept_waveform(sample_rate=int(sample_rate), waveform=samples)
        s.input_finished()
        if not self.extractor.is_ready(s):
            return None
        v = np.array(self.extractor.compute(s), dtype=np.float32)
        n = float(np.linalg.norm(v))
        if n <= 1e-9:
            return None
        return (v / n).tolist()

    def embed_wav(self, path, utterance_id):
        if not self.extractor:
            emit("speaker.error", reason="not_loaded", detail=utterance_id); return
        try:
            import numpy as np
            with wave.open(path, "rb") as w:
                if w.getnchannels() != 1 or w.getsampwidth() != 2:
                    emit("speaker.error", reason="bad_wav_format", detail=utterance_id); return
                sr = w.getframerate()
                pcm = np.frombuffer(w.readframes(w.getnframes()), dtype=np.int16).astype(np.float32) / 32768.0
        except Exception as e:  # noqa: BLE001
            emit("speaker.error", reason="wav_read_failed", detail=str(e)[:80]); return
        self._emit_embedding(pcm, sr, utterance_id)

    def embed_pcm(self, b64, sample_rate, utterance_id):
        if not self.extractor:
            emit("speaker.error", reason="not_loaded", detail=utterance_id); return
        try:
            import numpy as np
            pcm = np.frombuffer(base64.b64decode(b64), dtype=np.float32)
        except Exception as e:  # noqa: BLE001
            emit("speaker.error", reason="pcm_decode_failed", detail=str(e)[:80]); return
        self._emit_embedding(pcm, sample_rate, utterance_id)

    def _emit_embedding(self, pcm, sample_rate, utterance_id):
        frames = int(len(pcm))
        if frames < int(0.2 * int(sample_rate)):  # <200ms is too short for a stable voiceprint
            emit("speaker.error", reason="utterance_too_short", detail=utterance_id, frames=frames); return
        vec = self._embed(pcm, sample_rate)
        if vec is None:
            emit("speaker.error", reason="embed_failed", detail=utterance_id); return
        emit("speaker.embedding", utteranceId=utterance_id, dim=len(vec), embedding=vec,
             frames=frames, sampleRate=int(sample_rate))


def main():
    sp = SpeakerId()
    if not sp.load():
        return 1
    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        try:
            cmd = json.loads(line)
        except json.JSONDecodeError:
            emit("speaker.error", reason="bad_command"); continue
        op = cmd.get("op")
        if op == "embed_wav":
            sp.embed_wav(cmd.get("path", ""), cmd.get("utteranceId", ""))
        elif op == "embed_pcm":
            sp.embed_pcm(cmd.get("pcm", ""), cmd.get("sampleRate", 16000), cmd.get("utteranceId", ""))
        elif op == "get_readiness":
            sp.readiness()
        elif op == "shutdown":
            break
        else:
            emit("speaker.error", reason="unknown_op", detail=str(op))
    return 0


if __name__ == "__main__":
    sys.exit(main())
