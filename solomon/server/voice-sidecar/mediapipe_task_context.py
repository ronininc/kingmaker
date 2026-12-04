#!/usr/bin/env python3
"""Long-lived, in-memory MediaPipe communication-cue worker.

The worker accepts bounded base64 images over JSONL and emits only aggregate
face/body/hand geometry. It never writes frames and never performs identity or
demographic inference. Solomon's task-scoped VLM decides relevance separately.
"""

from __future__ import annotations

import base64
import io
import json
import os
import sys
from typing import Any

import mediapipe as mp
import numpy as np
from PIL import Image
from mediapipe.tasks.python import BaseOptions
from mediapipe.tasks.python.vision import HolisticLandmarker, HolisticLandmarkerOptions


MODEL = os.environ.get("SOLOMON_MEDIAPIPE_MODEL", "").strip()
if not MODEL or not os.path.isfile(MODEL):
    raise SystemExit("SOLOMON_MEDIAPIPE_MODEL_MISSING")

landmarker = HolisticLandmarker.create_from_options(
    HolisticLandmarkerOptions(
        base_options=BaseOptions(model_asset_path=MODEL),
        output_face_blendshapes=True,
        output_segmentation_mask=False,
        min_face_detection_confidence=0.45,
        min_pose_detection_confidence=0.45,
        min_hand_landmarks_confidence=0.45,
    )
)


def point(landmarks: Any, index: int) -> dict[str, float] | None:
    if not landmarks or len(landmarks) <= index:
        return None
    item = landmarks[index]
    return {"x": round(float(item.x), 4), "y": round(float(item.y), 4), "z": round(float(item.z), 4)}


def raised(wrist: dict[str, float] | None, shoulder_y: float | None) -> bool:
    return bool(wrist and shoulder_y is not None and wrist["y"] < shoulder_y)


def analyze(raw: bytes) -> dict[str, Any]:
    with Image.open(io.BytesIO(raw)) as source:
        rgb = np.asarray(source.convert("RGB"))
    result = landmarker.detect(mp.Image(image_format=mp.ImageFormat.SRGB, data=rgb))
    pose = result.pose_landmarks
    left_hand = result.left_hand_landmarks
    right_hand = result.right_hand_landmarks
    face = result.face_landmarks
    left_shoulder, right_shoulder = point(pose, 11), point(pose, 12)
    shoulder_y = None if not left_shoulder or not right_shoulder else (left_shoulder["y"] + right_shoulder["y"]) / 2
    left_wrist, right_wrist = point(pose, 15), point(pose, 16)
    blendshapes: dict[str, float] = {}
    permitted = {
        "browDownLeft", "browDownRight", "browInnerUp", "eyeBlinkLeft", "eyeBlinkRight",
        "eyeSquintLeft", "eyeSquintRight", "jawOpen", "mouthFrownLeft", "mouthFrownRight",
        "mouthSmileLeft", "mouthSmileRight", "mouthPressLeft", "mouthPressRight",
    }
    if result.face_blendshapes:
        for category in result.face_blendshapes[0]:
            name = str(category.category_name or "")
            if name in permitted and float(category.score or 0) >= 0.12:
                blendshapes[name] = round(float(category.score), 3)
    hand_count = int(bool(left_hand)) + int(bool(right_hand))
    return {
        "faceDetected": bool(face),
        "poseDetected": bool(pose),
        "handCount": hand_count,
        "handsRaised": {
            "left": raised(left_wrist, shoulder_y),
            "right": raised(right_wrist, shoulder_y),
        },
        "speakerGeometry": {
            "nose": point(face, 1),
            "leftShoulder": left_shoulder,
            "rightShoulder": right_shoulder,
            "leftWrist": left_wrist,
            "rightWrist": right_wrist,
        },
        "expressionCues": blendshapes,
        "identityInferred": False,
        "rawLandmarksReturned": False,
    }


for line in sys.stdin:
    request_id = "unknown"
    try:
        payload = json.loads(line)
        request_id = str(payload.get("id", "unknown"))
        encoded = str(payload.get("imageBase64", ""))
        if not encoded or len(encoded) > 2_000_000:
            raise ValueError("INVALID_BOUNDED_IMAGE")
        raw = base64.b64decode(encoded, validate=True)
        if len(raw) > 1_500_000:
            raise ValueError("IMAGE_BYTES_EXCEED_LIMIT")
        response = {"id": request_id, "ok": True, "cues": analyze(raw)}
    except Exception as exc:  # fail one frame, keep the worker alive
        response = {"id": request_id, "ok": False, "error": str(exc)[:240]}
    print(json.dumps(response, separators=(",", ":")), flush=True)
