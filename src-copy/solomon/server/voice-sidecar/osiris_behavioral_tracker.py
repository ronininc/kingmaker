#!/usr/bin/env python3
"""DIMOS/YOLO-pose footage adapter for Osiris.

Runs in Solomon's managed DIMOS venv. Pixels stay in-process and only timestamped
classifications leave stdout. Signals the installed pose engine cannot observe are
null; Osiris abstains rather than manufacturing face, fine-hand, or audio evidence.
"""
import argparse, json, math, os, subprocess, sys, tempfile, wave
from collections import defaultdict

KEYS = ("posture", "facialExpression", "handBehavior", "eyeBehavior", "headMovement",
        "torsoLean", "proxemics", "vocalProsody", "synchrony", "baselineDeviation")
NOSE, LE, RE, LS, RS, LW, RW, LH, RH, LK, RK, LA, RA = 0, 1, 2, 5, 6, 9, 10, 11, 12, 13, 14, 15, 16

def emit(value):
    sys.stdout.write(json.dumps(value, separators=(",", ":")))

def dist(a, b): return math.hypot(float(a[0])-float(b[0]), float(a[1])-float(b[1]))
def midpoint(a, b): return ((float(a[0])+float(b[0]))/2, (float(a[1])+float(b[1]))/2)
def visible(conf, *idx): return all(float(conf[i]) >= .45 for i in idx)

def model_path():
    candidates = [os.environ.get("SOLOMON_DIMOS_POSE_MODEL", "")]
    root = os.environ.get("SOLOMON_UPSTREAM_ROOT", "")
    if root: candidates.append(os.path.join(root, "dimos", "data", "models_yolo", "yolo11n-pose.pt"))
    candidates += [
      os.path.expanduser("~/Projects/TSS/.solomon-upstreams/dimos/data/models_yolo/yolo11n-pose.pt"),
    ]
    found = next((p for p in candidates if p and os.path.isfile(p)), None)
    if not found: raise RuntimeError("dimos_pose_weights_unavailable")
    return found

def classify(kp, conf, prior, people, subject_index, fine=None, prosody=None):
    values = {k: None for k in KEYS}; quality = {k: 0.0 for k in KEYS}
    center = None; motion = 0.0
    if visible(conf, LS, RS, LH, RH):
        shoulder, hip = midpoint(kp[LS], kp[RS]), midpoint(kp[LH], kp[RH])
        center = hip; torso = max(1.0, dist(shoulder, hip))
        dx = (shoulder[0] - hip[0]) / torso
        values["torsoLean"] = "approach-lean" if abs(dx) < .12 else ("lean-right" if dx > 0 else "lean-left")
        values["posture"] = "upright-balanced" if abs(dx) < .18 else "weight-shift"
        quality["torsoLean"] = quality["posture"] = min(float(conf[i]) for i in (LS, RS, LH, RH))
    if visible(conf, NOSE, LE, RE):
        eyes = midpoint(kp[LE], kp[RE]); eye_span = max(1.0, dist(kp[LE], kp[RE])); yaw = (float(kp[NOSE][0])-eyes[0])/eye_span
        values["eyeBehavior"] = "direct-to-camera" if abs(yaw) < .35 else "gaze-break"
        values["headMovement"] = "centered" if abs(yaw) < .25 else ("turned-right" if yaw > 0 else "turned-left")
        quality["eyeBehavior"] = quality["headMovement"] = min(float(conf[i]) for i in (NOSE, LE, RE))
    if visible(conf, LW, RW, LS, RS):
        hand_span = (dist(kp[LW], kp[LS]) + dist(kp[RW], kp[RS])) / 2
        values["handBehavior"] = "illustrator-active" if hand_span > 75 else "hands-still"
        quality["handBehavior"] = min(float(conf[i]) for i in (LW, RW, LS, RS))
    if people > 1 and center is not None:
        values["proxemics"] = "multi-subject-space-observed"
        quality["proxemics"] = .65
    if prior and center:
        motion = dist(center, prior["center"])
        values["baselineDeviation"] = "high-departure" if motion > 45 else "within-baseline"
        quality["baselineDeviation"] = .7
        values["synchrony"] = "subject-motion-observed" if people > 1 else "not-applicable-single-subject"
        quality["synchrony"] = .55 if people > 1 else .8
    if fine:
        if fine.get("face"):
            values["facialExpression"] = fine["face"]; quality["facialExpression"] = fine.get("faceQuality", .7)
        if fine.get("hand"):
            values["handBehavior"] = fine["hand"]; quality["handBehavior"] = fine.get("handQuality", .7)
    if prosody:
        values["vocalProsody"] = prosody["label"]; quality["vocalProsody"] = prosody["quality"]
    return values, quality, center, motion

def prosody_for(path, enabled):
    if not enabled: return None
    try:
        import numpy as np
        with tempfile.NamedTemporaryFile(suffix=".wav") as tmp:
            subprocess.run(["ffmpeg","-v","error","-y","-i",path,"-ac","1","-ar","16000",tmp.name],check=True,timeout=60)
            with wave.open(tmp.name,"rb") as w: samples=np.frombuffer(w.readframes(w.getnframes()),dtype=np.int16).astype(float)/32768
        if len(samples)<1600: return None
        blocks=np.array_split(samples,max(1,len(samples)//1600)); rms=np.array([np.sqrt(np.mean(b*b)) for b in blocks]); voiced=rms>max(.008,float(np.median(rms))*.55)
        pauses=float(np.mean(~voiced)); energy=float(np.std(rms)/(np.mean(rms)+1e-6))
        return {"label":("pause-heavy" if pauses>.35 else "continuous")+("-dynamic" if energy>.7 else "-steady"),"quality":round(min(.9,float(np.mean(voiced))+.2),3)}
    except Exception: return None

def fine_detectors():
    try:
        import mediapipe as mp
        from mediapipe.tasks.python import BaseOptions
        from mediapipe.tasks.python.vision import FaceLandmarker, FaceLandmarkerOptions, HandLandmarker, HandLandmarkerOptions, RunningMode
        face_path=os.environ.get("SOLOMON_MEDIAPIPE_FACE_MODEL",""); hand_path=os.environ.get("SOLOMON_MEDIAPIPE_HAND_MODEL","")
        if not os.path.isfile(face_path) or not os.path.isfile(hand_path): return None
        face=FaceLandmarker.create_from_options(FaceLandmarkerOptions(base_options=BaseOptions(model_asset_path=face_path),running_mode=RunningMode.IMAGE,output_face_blendshapes=True,num_faces=4))
        hand=HandLandmarker.create_from_options(HandLandmarkerOptions(base_options=BaseOptions(model_asset_path=hand_path),running_mode=RunningMode.IMAGE,num_hands=8))
        return mp,face,hand
    except Exception: return None

def fine_signals(detectors, image):
    if not detectors: return None
    try:
        mp,face,hand=detectors; rgb=image[:,:,::-1].copy(); frame=mp.Image(image_format=mp.ImageFormat.SRGB,data=rgb)
        fr,hr=face.detect(frame),hand.detect(frame); out={"faces":[],"hands":[]}
        for landmarks, blendshapes in zip(fr.face_landmarks,fr.face_blendshapes):
            scores={c.category_name:float(c.score) for c in blendshapes}
            blink=max(scores.get("eyeBlinkLeft",0),scores.get("eyeBlinkRight",0)); smile=(scores.get("mouthSmileLeft",0)+scores.get("mouthSmileRight",0))/2; brow=max(scores.get("browDownLeft",0),scores.get("browDownRight",0))
            out["faces"].append({"x":sum(p.x for p in landmarks)/len(landmarks),"value":"blink" if blink>.5 else "smile" if smile>.45 else "brow-furrow" if brow>.45 else "neutral","quality":round(max(.55,blink,smile,brow),3)})
        for landmarks in hr.hand_landmarks:
            wrist=landmarks[0]; spread=sum(math.hypot(landmarks[i].x-wrist.x,landmarks[i].y-wrist.y) for i in (4,8,12,16,20))
            out["hands"].append({"x":wrist.x,"value":"fingers-spread-illustrator" if spread>.9 else "fine-hand-still","quality":.75})
        return out
    except Exception: return None

def run(path, audio=False):
    try:
        from ultralytics import YOLO
    except Exception as exc:
        raise RuntimeError("dimos_pose_unavailable") from exc
    model = YOLO(model_path()); fine=fine_detectors(); prosody=prosody_for(path,audio)
    moments, subjects, prior = [], {}, {}
    failures = dict(explodedBones=0, slidingFeet=0, poppingHips=0, identitySwitches=0)
    frames = covered = 0
    results = model.track(source=path, stream=True, persist=True, verbose=False, imgsz=640, vid_stride=3)
    for result in results:
        frames += 1
        fps = float(getattr(result, "speed", {}).get("fps", 0) or 30)
        timestamp = int((frames * 3 / max(1, fps)) * 1000)
        kps = getattr(result, "keypoints", None)
        if kps is None or kps.xy is None: continue
        xy, cf = kps.xy.cpu().numpy(), kps.conf.cpu().numpy()
        ids = result.boxes.id.int().cpu().tolist() if result.boxes is not None and result.boxes.id is not None else list(range(len(xy)))
        if len(xy): covered += 1
        details=fine_signals(fine,result.orig_img)
        width=max(1,result.orig_img.shape[1])
        for index, (points, conf, track_id) in enumerate(zip(xy, cf, ids)):
            sid = f"subject-{int(track_id)+1}"
            subjects.setdefault(sid, {"subjectId": sid})
            previous=prior.get(sid); detail={}
            anchor=float(points[NOSE][0])/width if visible(conf,NOSE) else .5
            if details:
                if details["faces"]:
                    picked=min(details["faces"],key=lambda item:abs(item["x"]-anchor)); detail.update(face=picked["value"],faceQuality=picked["quality"])
                if details["hands"]:
                    picked=min(details["hands"],key=lambda item:abs(item["x"]-anchor)); detail.update(hand=picked["value"],handQuality=picked["quality"])
            values, quality, center, motion = classify(points, conf, previous, len(xy), index, detail, prosody)
            if center:
                if previous and motion > 250: failures["identitySwitches"] += 1
                if previous and abs(center[1]-previous["center"][1]) > 90: failures["poppingHips"] += 1
                feet = midpoint(points[LA],points[RA]) if visible(conf,LA,RA) else None
                if previous and feet and previous.get("feet") and motion < 8 and dist(feet,previous["feet"]) > 35: failures["slidingFeet"] += 1
                prior[sid] = {"center": center,"feet":feet}
            if visible(conf, LS, RS, LH, RH, LK, RK) and (dist(points[LS], points[LH]) > 4*max(1,dist(points[LH],points[LK])) or dist(points[RS],points[RH]) > 4*max(1,dist(points[RH],points[RK]))): failures["explodedBones"] += 1
            moments.append({"subjectId": sid, "timestampMs": timestamp, "classifications": values, "signalQuality": quality})
    coverage = covered/max(1, frames)
    penalty = min(.8, sum(failures.values())*.1)
    return {"model":"dimos-yolo11-pose-local","local":True,"subjects":list(subjects.values()),
      "integrity":{"score":round(max(0,coverage-penalty),3),"frameCoverage":round(coverage,3),**failures},"moments":moments}

def main():
    parser=argparse.ArgumentParser(); parser.add_argument("--input",required=True); parser.add_argument("--format",default="solomon-osiris-v1"); parser.add_argument("--audio",action="store_true")
    args=parser.parse_args()
    if not os.path.isfile(args.input): raise RuntimeError("media_unavailable")
    emit(run(args.input,args.audio)); return 0

if __name__ == "__main__":
    try: sys.exit(main())
    except Exception as exc:
        sys.stderr.write(str(exc)[:300]); sys.exit(2)
