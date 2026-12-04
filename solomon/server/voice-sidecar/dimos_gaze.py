#!/usr/bin/env python3
"""DimOS gaze worker — "is the operator looking at the screen?" for the addressee check.

Runs ONLY when the operator turned on camera gaze (Voice settings, off by default). DimOS does
the perception: its Webcam module captures frames, its YoloPersonDetector (YOLO11 pose, 17
COCO keypoints) finds people. Solomon reads the head keypoints of the nearest person — nose,
eyes, ears — and turns them into "facing the camera" (the camera sits above the screen, so
facing it means facing the screen). That is head orientation, not eye tracking.

Privacy: frames live only in memory for one inference and are never written or sent. Only a
score leaves this process. Events, not polling: one JSON line on stdout when the reading
CHANGES (looking flips, the score moves, someone appears or leaves). Exits when stdin closes.

  {"event":"ready","camera":0,"model":"yolo11n-pose.pt"}
  {"event":"gaze","looking":true,"confidence":0.82,"people":1}
  {"event":"error","reason":"camera_unavailable"}

Licence: DimOS is Apache-2.0; its YOLO pose stack (Ultralytics + weights) is AGPL-3.0. This
worker runs it ARM'S-LENGTH, as the repo requires for AGPL: a separate process in DimOS's own
managed venv, talking JSON over a pipe, never linked into Solomon, never served, never shipped
inside the app bundle.

  python dimos_gaze.py [--camera 0] [--hz 1] [--model yolo11n-pose.pt]
  python dimos_gaze.py --self-test     # the scoring math, no camera / DimOS needed
"""
import argparse
import json
import sys
import threading
import time

NOSE, LEFT_EYE, RIGHT_EYE, LEFT_EAR, RIGHT_EAR = 0, 1, 2, 3, 4


def emit(obj):
    sys.stdout.write(json.dumps(obj, separators=(",", ":")) + "\n")
    sys.stdout.flush()


def facing_score(keypoints, scores, image_width):
    """0..1: how squarely a person's head faces the camera, from COCO head keypoints.

    keypoints: 17 (x, y) pixel pairs; scores: 17 confidences.
    Frontal = nose centred between two confidently seen eyes, both ears about equally visible.
    Turned away, a profile, or the back of a head scores 0.
    """
    try:
        nose_c, le_c, re_c = float(scores[NOSE]), float(scores[LEFT_EYE]), float(scores[RIGHT_EYE])
        if min(nose_c, le_c, re_c) < 0.5:
            return 0.0
        lx, rx, nx = float(keypoints[LEFT_EYE][0]), float(keypoints[RIGHT_EYE][0]), float(keypoints[NOSE][0])
        eye_dist = abs(lx - rx)
        # A face this small is across the room, not at the desk.
        if eye_dist < 0.012 * float(image_width or 640):
            return 0.0
        yaw = (nx - (lx + rx) / 2.0) / eye_dist          # 0 frontal, ±0.5 strongly turned
        frontal = max(0.0, 1.0 - abs(yaw) / 0.6)
        ear_asym = abs(float(scores[LEFT_EAR]) - float(scores[RIGHT_EAR]))
        turned = 1.0 - 0.5 * max(0.0, ear_asym - 0.3)    # one ear hidden ⇒ head turned
        return round(max(0.0, min(1.0, frontal * turned * min(1.0, (nose_c + le_c + re_c) / 2.4))), 3)
    except (IndexError, TypeError, ValueError):
        return 0.0


def nearest_person(detections):
    """The largest (nearest) person box; None when nobody is in view."""
    best, best_area = None, 0.0
    for det in detections:
        bbox = getattr(det, "bbox", None)
        if not bbox or getattr(det, "keypoints", None) is None:
            continue
        area = max(0.0, float(bbox[2]) - float(bbox[0])) * max(0.0, float(bbox[3]) - float(bbox[1]))
        if area > best_area:
            best, best_area = det, area
    return best


class ChangeGate:
    """Emit only when the reading changes enough to matter."""

    def __init__(self, threshold=0.5, delta=0.2):
        self.threshold, self.delta, self.last = threshold, delta, None

    def should_emit(self, confidence, people):
        looking = confidence >= self.threshold
        if self.last is None:
            changed = True
        else:
            l_looking, l_conf, l_people = self.last
            changed = looking != l_looking or abs(confidence - l_conf) >= self.delta or (people > 0) != (l_people > 0)
        if changed:
            self.last = (looking, confidence, people)
        return changed, looking


def self_test():
    w = 640
    frontal = [(320, 200), (345, 190), (295, 190), (365, 195), (275, 195)] + [(0, 0)] * 12
    turned = [(362, 200), (345, 190), (295, 190), (365, 195), (275, 195)] + [(0, 0)] * 12
    seen = [0.95, 0.9, 0.9, 0.8, 0.8] + [0.0] * 12
    profile = [0.95, 0.9, 0.2, 0.9, 0.05] + [0.0] * 12
    tiny = [(320, 200), (323, 200), (317, 200), (325, 200), (315, 200)] + [(0, 0)] * 12
    checks = {
        "frontal_scores_high": facing_score(frontal, seen, w) >= 0.75,
        "turned_scores_low": facing_score(turned, seen, w) < 0.5,
        "profile_scores_zero": facing_score(frontal, profile, w) == 0.0,
        "far_away_scores_zero": facing_score(tiny, seen, w) == 0.0,
        "garbage_scores_zero": facing_score([], [], w) == 0.0,
    }
    gate = ChangeGate()
    seq = [gate.should_emit(0.8, 1)[0], gate.should_emit(0.82, 1)[0], gate.should_emit(0.3, 1)[0], gate.should_emit(0.0, 0)[0]]
    checks["emits_only_on_change"] = seq == [True, False, True, True]
    emit({"event": "self_test", "ok": all(checks.values()), "checks": checks})
    return 0 if all(checks.values()) else 1


def run(camera, hz, model):
    try:
        from dimos.hardware.sensors.camera.webcam import Webcam, WebcamConfig
        from dimos.perception.detection.detectors.person.yolo import YoloPersonDetector
    except Exception as exc:  # DimOS or its perception extra missing
        emit({"event": "error", "reason": "dimos_unavailable", "detail": str(exc)[:160]})
        return 2
    try:
        detector = YoloPersonDetector(model_name=model, device="cpu")
        # A face at the desk is large in frame: 320 px inference is ~4x cheaper than the 640
        # default and still finds it. Applied through Ultralytics' predictor overrides; DimOS's
        # detector itself is used unmodified.
        detector.model.overrides["imgsz"] = 320
    except Exception as exc:
        emit({"event": "error", "reason": "model_unavailable", "detail": str(exc)[:160]})
        return 2

    stop = threading.Event()
    latest = {"image": None}
    lock = threading.Lock()

    def on_frame(image):
        with lock:
            latest["image"] = image  # keep only the newest frame; older ones are dropped unseen

    try:
        webcam = Webcam(config=WebcamConfig(camera_index=camera, width=640, height=480, fps=max(1.0, hz * 2)))
    except TypeError:
        webcam = Webcam(camera_index=camera, width=640, height=480, fps=max(1.0, hz * 2))
    try:
        subscription = webcam.image_stream().subscribe(on_next=on_frame, on_error=lambda e: (emit({"event": "error", "reason": "camera_unavailable", "detail": str(e)[:160]}), stop.set()))
    except Exception as exc:
        emit({"event": "error", "reason": "camera_unavailable", "detail": str(exc)[:160]})
        return 2

    def watch_stdin():
        for _ in sys.stdin:
            pass
        stop.set()

    threading.Thread(target=watch_stdin, daemon=True).start()
    emit({"event": "ready", "camera": camera, "model": model, "hz": hz})
    gate = ChangeGate()
    period = 1.0 / max(0.5, hz)
    try:
        while not stop.is_set():
            started = time.monotonic()
            with lock:
                image, latest["image"] = latest["image"], None
            if image is not None:
                try:
                    detections = list(detector.process_image(image))
                except Exception as exc:
                    emit({"event": "error", "reason": "inference_failed", "detail": str(exc)[:160]})
                    detections = []
                person = nearest_person(detections)
                confidence = facing_score(person.keypoints, person.keypoint_scores, getattr(image, "width", 640)) if person is not None else 0.0
                changed, looking = gate.should_emit(confidence, len(detections))
                if changed:
                    emit({"event": "gaze", "looking": looking, "confidence": confidence, "people": len(detections)})
                del image, detections
            stop.wait(max(0.0, period - (time.monotonic() - started)))
    finally:
        try:
            subscription.dispose()
        except Exception:
            pass
        try:
            detector.stop()
        except Exception:
            pass
    return 0


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--camera", type=int, default=0)
    parser.add_argument("--hz", type=float, default=1.0)
    parser.add_argument("--model", default="yolo11n-pose.pt")
    parser.add_argument("--self-test", action="store_true")
    args = parser.parse_args()
    if args.self_test:
        return self_test()
    return run(args.camera, args.hz, args.model)


if __name__ == "__main__":
    sys.exit(main())
