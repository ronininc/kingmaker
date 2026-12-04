#!/usr/bin/env python3
"""Florence-2 grounding core — shared by the one-shot sidecar (florence_grounding.py) and the
persistent daemon (florence_daemon.py) so the two can never drift.

Florence-2 is Microsoft's MIT-licensed 0.23B unified vision model. Its detection heads return EVERY
region in a single forward pass — the parallel-box outcome the operator wanted from the
non-commercial nvidia/LocateAnything-3B, on hardware the 8GB M3 actually has. It NEVER fabricates a
box: any failure is raised as a FlorenceError the callers turn into a truthful error the TS lane
maps to available:false.

Error codes: 3 deps missing · 4 model unavailable · 5 bad request/image · 6 inference error.
"""
import base64
import io
import os

# Task -> Florence-2 task prompt. region-caption needs no query.
TASK_PROMPT = {
    "phrase-grounding": "<CAPTION_TO_PHRASE_GROUNDING>",
    "open-vocab-detection": "<OPEN_VOCABULARY_DETECTION>",
    "ocr-region": "<OCR_WITH_REGION>",
    "region-caption": "<DENSE_REGION_CAPTION>",
}


class FlorenceError(Exception):
    def __init__(self, code: int, detail: str = ""):
        super().__init__(detail)
        self.code = code
        self.detail = detail


def _env_int(name: str, default: int, lo: int, hi: int) -> int:
    """Parse an int env knob, clamped to [lo, hi]; falls back to default on anything malformed."""
    try:
        return max(lo, min(hi, int(os.environ[name])))
    except (KeyError, ValueError, TypeError):
        return default


def load_image(req: dict):
    """Return (PIL.Image RGB, W, H). Raises FlorenceError(3) if PIL missing, (5) on a bad image."""
    try:
        from PIL import Image
    except Exception as e:  # noqa: BLE001
        raise FlorenceError(3, f"deps missing (PIL): {e}")
    try:
        if req.get("imagePath"):
            img = Image.open(req["imagePath"]).convert("RGB")
        elif req.get("imageBase64"):
            img = Image.open(io.BytesIO(base64.b64decode(req["imageBase64"]))).convert("RGB")
        else:
            raise FlorenceError(5, "no image supplied")
    except FlorenceError:
        raise
    except Exception as e:  # noqa: BLE001
        raise FlorenceError(5, f"bad image: {e}")
    W, H = img.size
    if W <= 0 or H <= 0:
        raise FlorenceError(5, "zero-size image")
    return img, W, H


def load_model():
    """Load Florence-2 ONCE. Returns (model, processor, device, dtype).
    Raises FlorenceError(3) if torch/transformers missing, (4) if the weights are unavailable.
    Offline by default; a first-time fetch requires SOLOMON_VISION_ALLOW_FETCH=1 (host-governed)."""
    # Set HF offline mode BEFORE importing transformers/huggingface_hub — they read these vars at
    # import time and cache the constants, so setting them afterward is too late (an uncached load
    # could still reach the network). local_files_only below is the definitive belt-and-suspenders.
    allow_fetch = os.environ.get("SOLOMON_VISION_ALLOW_FETCH") == "1"
    if not allow_fetch:
        os.environ.setdefault("HF_HUB_OFFLINE", "1")
        os.environ.setdefault("TRANSFORMERS_OFFLINE", "1")
    try:
        import torch
        from transformers import AutoModelForCausalLM, AutoProcessor
    except Exception as e:  # noqa: BLE001
        raise FlorenceError(3, f"deps missing (torch/transformers): {e}")

    model_ref = os.environ.get("SOLOMON_VISION_MODEL_DIR") or "microsoft/Florence-2-base"
    # Supply-chain: trust_remote_code loads modeling code from the repo. Pin a revision (commit SHA)
    # via SOLOMON_VISION_MODEL_REVISION so an upstream change can't silently alter it.
    revision = os.environ.get("SOLOMON_VISION_MODEL_REVISION") or None

    try:
        device = "mps" if torch.backends.mps.is_available() else "cpu"
        dtype = torch.float32  # float32 is the safe path on MPS/CPU for this model
        model = AutoModelForCausalLM.from_pretrained(
            model_ref, torch_dtype=dtype, trust_remote_code=True, revision=revision,
            local_files_only=not allow_fetch,
        ).to(device).eval()
        processor = AutoProcessor.from_pretrained(
            model_ref, trust_remote_code=True, revision=revision, local_files_only=not allow_fetch,
        )
    except Exception as e:  # noqa: BLE001
        raise FlorenceError(4, f"model unavailable: {e}")
    return model, processor, device, dtype


def run_inference(model, processor, device, dtype, req: dict) -> dict:
    """Run ONE grounding pass. Returns {"regions": [...], "text"?: str}.
    Raises FlorenceError(5) for a bad task, (6) for an inference failure."""
    import torch

    task = req.get("task")
    prompt_tag = TASK_PROMPT.get(task)
    if not prompt_tag:
        raise FlorenceError(5, f"unknown task: {task}")

    img, W, H = load_image(req)
    query = (req.get("query") or "").strip()
    # Queryless Florence tasks are invoked by the task token ALONE. <OCR_WITH_REGION> and
    # <DENSE_REGION_CAPTION> take no text input — appending a query yields a nonstandard prompt that
    # can break parsing. Only phrase-grounding / open-vocab-detection consume the query.
    prompt = prompt_tag if task in ("region-caption", "ocr-region") else f"{prompt_tag}{query}"

    # Speed/quality knobs. SOLOMON_VISION_BEAMS=1 = GREEDY decoding (~2x faster warm, small recall
    # cost) — the interactive/ghost-os setting; default 3 (beam search) keeps recall for research.
    # SOLOMON_VISION_MAX_NEW_TOKENS caps output length (detection/OCR need far fewer than a caption).
    beams = _env_int("SOLOMON_VISION_BEAMS", 3, lo=1, hi=8)
    max_new = _env_int("SOLOMON_VISION_MAX_NEW_TOKENS", 1024, lo=16, hi=4096)

    try:
        inputs = processor(text=prompt, images=img, return_tensors="pt").to(device, dtype)
        with torch.no_grad():
            ids = model.generate(
                input_ids=inputs["input_ids"],
                pixel_values=inputs["pixel_values"],
                max_new_tokens=max_new,
                num_beams=beams,
                do_sample=False,
            )
        text = processor.batch_decode(ids, skip_special_tokens=False)[0]
        parsed = processor.post_process_generation(text, task=prompt_tag, image_size=(W, H))
    except Exception as e:  # noqa: BLE001
        raise FlorenceError(6, f"inference error: {e}")

    result = parsed.get(prompt_tag, {}) if isinstance(parsed, dict) else {}
    boxes = result.get("bboxes") or []
    labels = result.get("labels") or result.get("bboxes_labels") or []
    # OCR_WITH_REGION returns quad_boxes (8 coords) instead of bboxes.
    if not boxes and result.get("quad_boxes"):
        boxes = []
        for q in result["quad_boxes"]:
            xs, ys = q[0::2], q[1::2]
            boxes.append([min(xs), min(ys), max(xs), max(ys)])
        labels = result.get("labels") or [""] * len(boxes)

    max_regions = int(req.get("maxRegions") or 32)
    regions = []
    for i, b in enumerate(boxes[:max_regions]):
        if not b or len(b) < 4:
            continue
        x1, y1, x2, y2 = b[0], b[1], b[2], b[3]
        regions.append({
            "label": str(labels[i]) if i < len(labels) else "region",
            "box": [x1 / W, y1 / H, (x2 - x1) / W, (y2 - y1) / H],
            # No per-box score from Florence — preserve MODEL ORDER via a descending synthetic score.
            "score": round(max(0.0, 1.0 - i * 0.001), 4),
        })

    out = {"regions": regions}
    if isinstance(result, str) and result:
        out["text"] = result
    return out
