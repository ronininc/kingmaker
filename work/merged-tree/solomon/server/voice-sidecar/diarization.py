#!/usr/bin/env python3
"""Solomon local speaker-DIARIZATION sidecar — real sherpa-onnx OfflineSpeakerDiarization.

A supervised local subprocess (no network, no cloud, no key). It answers "who spoke when"
over a clip using pyannote-segmentation-3.0 (MIT) + CAM++ speaker embeddings (Apache-2.0) +
fast clustering. Companion to speaker_id.py (which does single-utterance embeddings).

Privacy contract: runs NO STT, emits NO transcript, persists NO audio to disk, opens NO
network connection. It emits only anonymous speaker TURNS (time spans + a cluster index) —
no identity, no audio content. Naming a turn is the parent's job (personalize-only, sealed).

Protocol (JSON lines):
  stdin:   {"op":"diarize_pcm","pcm":"<base64 float32 mono>","sampleRate":16000,"numSpeakers":0}
           {"op":"get_readiness"}  {"op":"shutdown"}
  stdout:  diarize.model_loaded {segmentationModel, embeddingModel}
           diarize.turns {turns:[{startSec,endSec,speaker}], count}
           diarize.readiness {state}
           diarize.error {reason, detail}
  NEVER: raw PCM, transcript text, speaker names, or any audio content other than the turns.
"""
import sys
import os
import json
import time
import base64
import struct

SESSION_ID = os.environ.get("SOLOMON_DIARIZE_SESSION", "diarize-session")
SEG_MODEL = os.environ.get("SOLOMON_SEGMENTATION_MODEL", "")
EMB_MODEL = os.environ.get("SOLOMON_SPEAKER_MODEL", "")

_seq = 0


def emit(event, **fields):
    global _seq
    _seq += 1
    rec = {"event": event, "sessionId": SESSION_ID, "seq": _seq, "ts": time.time()}
    rec.update(fields)
    sys.stdout.write(json.dumps(rec) + "\n")
    sys.stdout.flush()


def _load():
    """Construct the diarizer, or return None + emit an honest error. Never fabricates."""
    if not SEG_MODEL or not os.path.exists(SEG_MODEL):
        emit("diarize.error", reason="segmentation_model_missing", detail=SEG_MODEL or "unset")
        return None
    if not EMB_MODEL or not os.path.exists(EMB_MODEL):
        emit("diarize.error", reason="embedding_model_missing", detail=EMB_MODEL or "unset")
        return None
    try:
        import sherpa_onnx  # noqa: WPS433 (optional heavy dep; imported lazily)
    except Exception as exc:  # pragma: no cover - environment dependent
        emit("diarize.error", reason="sherpa_onnx_unavailable", detail=str(exc)[:200])
        return None
    try:
        config = sherpa_onnx.OfflineSpeakerDiarizationConfig(
            segmentation=sherpa_onnx.OfflineSpeakerSegmentationModelConfig(
                pyannote=sherpa_onnx.OfflineSpeakerSegmentationPyannoteModelConfig(model=SEG_MODEL),
            ),
            embedding=sherpa_onnx.SpeakerEmbeddingExtractorConfig(model=EMB_MODEL),
            clustering=sherpa_onnx.FastClusteringConfig(num_clusters=-1, threshold=0.5),
            min_duration_on=0.3,
            min_duration_off=0.5,
        )
        sd = sherpa_onnx.OfflineSpeakerDiarization(config)
        emit("diarize.model_loaded", segmentationModel=os.path.basename(SEG_MODEL), embeddingModel=os.path.basename(EMB_MODEL))
        return sd
    except Exception as exc:  # pragma: no cover
        emit("diarize.error", reason="diarizer_init_failed", detail=str(exc)[:200])
        return None


def _decode_pcm(b64):
    raw = base64.b64decode(b64)
    n = len(raw) // 4
    return list(struct.unpack("<%df" % n, raw[: n * 4]))


def main():
    sd = _load()
    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        try:
            req = json.loads(line)
        except Exception:
            emit("diarize.error", reason="bad_request", detail="not json")
            continue
        op = req.get("op")
        if op == "shutdown":
            break
        if op == "get_readiness":
            emit("diarize.readiness", state="ready" if sd is not None else "unavailable")
            continue
        if op == "diarize_pcm":
            if sd is None:
                emit("diarize.error", reason="not_ready", detail="diarizer unavailable")
                continue
            try:
                samples = _decode_pcm(req.get("pcm", ""))
                num = int(req.get("numSpeakers", 0) or 0)
                if num > 0:
                    sd.config.clustering.num_clusters = num
                result = sd.process(samples).sort_by_start_time()
                turns = [{"startSec": round(seg.start, 3), "endSec": round(seg.end, 3), "speaker": seg.speaker} for seg in result]
                emit("diarize.turns", turns=turns, count=len(turns))
            except Exception as exc:  # pragma: no cover
                emit("diarize.error", reason="diarize_failed", detail=str(exc)[:200])
            continue
        emit("diarize.error", reason="unknown_op", detail=str(op))


if __name__ == "__main__":
    main()
