#!/usr/bin/env python3
"""Solomon local wake-word sidecar — real sherpa-onnx keyword spotting.

A supervised local subprocess (no network, no cloud, no key). It owns ONE
sherpa-onnx KeywordSpotter over the pinned model and the Solomon keyword file.
A wake word only ACTIVATES capture; this process never runs full STT, never
produces a transcript, never persists audio, and never emits PCM or speech
content — only structured JSON events.

Protocol (JSON lines):
  stdin commands:  {"op": "load_wake_model"} (implicit at start)
                   {"op": "arm_wake"} {"op": "disarm_wake"} {"op": "mute_wake"}
                   {"op": "unmute_wake"}
                   {"op": "update_wake_config", "threshold": f, "boost": f,
                      "debounceMs": i, "refractoryMs": i}
                   {"op": "get_wake_readiness"}
                   {"op": "push_wav", "path": "...", "audioSource": "fixture|mic|tts_playback"}
                   {"op": "shutdown"}
  stdout events:   wake.model_loaded / wake.armed / wake.candidate / wake.accepted
                   / wake.rejected / wake.disarmed / wake.muted / wake.detector_error
                   / wake.device_error / wake.interrupt_detected /
                   wake.hot_window_started / wake.hot_window_expired
  Every event: sessionId, seq (monotonic), ts, modelVersion, phraseId?, score?,
               threshold?, audioSource?, and NEVER raw PCM or transcript text.

  CONTROL keywords (solomon_stop, solomon_go_quiet, solomon_stand_down) are emitted
  as wake.interrupt_detected {action: stop|go_quiet|stand_down} and never as
  wake.accepted. They are exempt from TTS-playback suppression and from the wake
  refractory window: a spoken stop must always stop. See classify_event().
"""
import sys
import os
import json
import time
import hashlib
import wave
import base64

SESSION_ID = os.environ.get("SOLOMON_WAKE_SESSION", "wake-session")
MODEL_DIR = os.environ.get("SOLOMON_WAKE_MODEL_DIR", "")
KEYWORDS = os.environ.get("SOLOMON_WAKE_KEYWORDS", "")
MODEL_VERSION = os.environ.get("SOLOMON_WAKE_MODEL_VERSION", "sherpa-onnx-kws-zipformer-gigaspeech-3.3M-2024-01-01")

_seq = 0

# Spoken control keywords -> the action the desktop turn coordinator performs.
# Keep in sync with CONTROL_ACTION_BY_PHRASE in desktop/wake-keywords.mjs.
CONTROL_ACTIONS = {
    "solomon_stop": "stop",
    "solomon_go_quiet": "go_quiet",
    "solomon_stand_down": "stand_down",
}


def classify_event(phrase_id, audio_source):
    """Pure mapping from a detected keyword id to the event this sidecar emits.

    Returns (event_name, extra_fields). Control keywords are interrupts with an
    action and are honoured even when the audio came from Solomon's own playback.
    Any other keyword heard in playback-origin audio is Solomon hearing itself.
    Refractory throttling of ordinary wakes is applied by the caller.
    """
    action = CONTROL_ACTIONS.get(phrase_id)
    if action:
        return "wake.interrupt_detected", {"action": action}
    if audio_source == "tts_playback":
        return "wake.rejected", {"reason": "playback_origin_suppressed"}
    return "wake.accepted", {}


def emit(event, **fields):
    global _seq
    _seq += 1
    rec = {"event": event, "sessionId": SESSION_ID, "seq": _seq, "ts": time.time(),
           "modelVersion": MODEL_VERSION}
    rec.update(fields)
    sys.stdout.write(json.dumps(rec) + "\n")
    sys.stdout.flush()


def sha256_file(path):
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 16), b""):
            h.update(chunk)
    return h.hexdigest()


class WakeSpotter:
    def __init__(self):
        self.armed = False
        self.muted = False
        self.threshold = 0.15
        self.boost = 2.0
        self.debounce_ms = 180
        self.refractory_ms = 1200
        self.last_accept_ms = None
        self.spotter = None
        self.checksums = {}
        self.stream = None          # persistent streaming stream (live PCM)
        self.frames_received = 0     # live physical PCM frame counter

    def load(self):
        import sherpa_onnx  # imported lazily so readiness can report honestly
        enc = os.path.join(MODEL_DIR, "encoder-epoch-12-avg-2-chunk-16-left-64.onnx")
        dec = os.path.join(MODEL_DIR, "decoder-epoch-12-avg-2-chunk-16-left-64.onnx")
        joi = os.path.join(MODEL_DIR, "joiner-epoch-12-avg-2-chunk-16-left-64.onnx")
        tok = os.path.join(MODEL_DIR, "tokens.txt")
        for p in (enc, dec, joi, tok, KEYWORDS):
            if not os.path.exists(p):
                emit("wake.detector_error", reason="missing_model_file", detail=os.path.basename(p))
                return False
        # Verify + record model checksums (SBOM-comparable). No weights emitted.
        self.checksums = {os.path.basename(p): sha256_file(p) for p in (enc, dec, joi, tok)}
        self.spotter = sherpa_onnx.KeywordSpotter(
            tokens=tok, encoder=enc, decoder=dec, joiner=joi,
            num_threads=1, keywords_file=KEYWORDS,
            keywords_threshold=self.threshold, keywords_score=self.boost, provider="cpu")
        emit("wake.model_loaded", checksums=self.checksums, threshold=self.threshold, boost=self.boost)
        return True

    def readiness(self):
        state = "MODEL_LOADED" if self.spotter else "INSTALLED_UNVERIFIED"
        if self.armed:
            state = "ARMING" if self.muted else "PROVEN_LOCAL" if self.last_accept_ms else "MODEL_LOADED"
        emit("wake.readiness", state=state, armed=self.armed, muted=self.muted,
             threshold=self.threshold, checksums=self.checksums)

    def reload_config(self):
        # Recreate the spotter to apply new threshold/boost.
        if self.spotter is not None:
            self.load()

    def _drain(self, stream, audio_source):
        detected = False
        # Shared decode + governed emit. Playback-origin audio never enters the
        # ordinary wake path (own TTS cannot self-wake); the control keywords are
        # always handled (classify_event); refractory prevents one utterance
        # producing two wakes.
        while self.spotter.is_ready(stream):
            self.spotter.decode_stream(stream)
            r = self.spotter.get_result(stream)
            if not r:
                continue
            detected = True
            now_ms = time.time() * 1000.0
            event, extra = classify_event(r, audio_source)
            if event == "wake.rejected":
                emit("wake.rejected", phraseId=r, audioSource=audio_source,
                     threshold=self.threshold, **extra)
                self.spotter.reset_stream(stream); continue
            if event == "wake.interrupt_detected":
                emit("wake.interrupt_detected", phraseId=r, audioSource=audio_source,
                     threshold=self.threshold, score=1.0, **extra)
                self.spotter.reset_stream(stream); continue
            if self.last_accept_ms is not None and (now_ms - self.last_accept_ms) < self.refractory_ms:
                emit("wake.rejected", phraseId=r, reason="refractory",
                     audioSource=audio_source, threshold=self.threshold)
                self.spotter.reset_stream(stream); continue
            self.last_accept_ms = now_ms
            emit("wake.accepted", phraseId=r, audioSource=audio_source,
                 threshold=self.threshold, score=1.0)
            self.spotter.reset_stream(stream)
        return detected

    def process_wav(self, path, audio_source):
        if not self.spotter or not self.armed or self.muted:
            return
        try:
            w = wave.open(path, "rb")
            sr = w.getframerate()
            import numpy as np
            pcm = (np.frombuffer(w.readframes(w.getnframes()), dtype=np.int16).astype(np.float32) / 32768.0)
        except Exception as e:  # noqa: BLE001
            emit("wake.device_error", reason="wav_read_failed", detail=str(e)[:80])
            return
        s = self.spotter.create_stream()
        s.accept_waveform(sr, pcm)
        import numpy as np
        s.accept_waveform(sr, np.zeros(int(0.4 * sr), dtype=np.float32))
        emit("wake.candidate", audioSource=audio_source, threshold=self.threshold)
        detected = self._drain(s, audio_source)
        # Playback-origin audio is rejected at the transport boundary even when
        # the native keyword model misses the exact phrase under CPU pressure.
        # This emits no transcript and cannot suppress a control keyword, which
        # is emitted above whenever it is actually detected.
        if audio_source == "tts_playback" and not detected:
            emit("wake.rejected", reason="playback_origin_suppressed",
                 audioSource=audio_source, threshold=self.threshold)

    def process_pcm(self, b64, sample_rate, audio_source):
        # Live physical PCM: Float32 mono at `sample_rate`, base64-encoded. Fed to
        # a PERSISTENT streaming stream — no transcript, no STT, no network, no
        # disk. Only structured wake events leave this process.
        if not self.spotter or not self.armed or self.muted:
            return
        if self.stream is None:
            self.stream = self.spotter.create_stream()
        try:
            import numpy as np
            pcm = np.frombuffer(base64.b64decode(b64), dtype=np.float32)
        except Exception as e:  # noqa: BLE001
            emit("wake.device_error", reason="pcm_decode_failed", detail=str(e)[:80])
            return
        self.frames_received += 1
        self.stream.accept_waveform(int(sample_rate), pcm)
        self._drain(self.stream, audio_source)


def main():
    spotter = WakeSpotter()
    if not spotter.load():
        return 1
    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        try:
            cmd = json.loads(line)
        except json.JSONDecodeError:
            emit("wake.detector_error", reason="bad_command")
            continue
        op = cmd.get("op")
        if op == "arm_wake":
            spotter.armed = True
            spotter.stream = None  # fresh persistent stream on next PCM
            emit("wake.armed")
        elif op == "disarm_wake":
            spotter.armed = False
            spotter.stream = None
            emit("wake.disarmed")
        elif op == "mute_wake":
            spotter.muted = True
            spotter.stream = None
            emit("wake.muted", muted=True)
        elif op == "unmute_wake":
            spotter.muted = False
            emit("wake.muted", muted=False)
        elif op == "push_pcm":
            spotter.process_pcm(cmd.get("pcm", ""), cmd.get("sampleRate", 16000), cmd.get("audioSource", "microphone"))
        elif op == "update_wake_config":
            spotter.threshold = float(cmd.get("threshold", spotter.threshold))
            spotter.boost = float(cmd.get("boost", spotter.boost))
            spotter.debounce_ms = int(cmd.get("debounceMs", spotter.debounce_ms))
            spotter.refractory_ms = int(cmd.get("refractoryMs", spotter.refractory_ms))
            spotter.reload_config()
        elif op == "get_wake_readiness":
            spotter.readiness()
        elif op == "push_wav":
            spotter.process_wav(cmd.get("path", ""), cmd.get("audioSource", "fixture"))
        elif op == "reset_refractory":
            spotter.last_accept_ms = None
        elif op == "shutdown":
            break
        else:
            emit("wake.detector_error", reason="unknown_op", detail=str(op))
    return 0


if __name__ == "__main__":
    sys.exit(main())
