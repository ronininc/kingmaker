#!/usr/bin/env python3
"""Private Studio mock-video queue. Never downloads models or publishes output."""
import argparse
import fcntl
import hashlib
import json
import re
import subprocess
from pathlib import Path

LANES = {
    "draft": ("ltx", "finish"),
    "hero": ("ltx", "wan", "finish"),
    "cinematic": ("ltx", "hunyuan", "finish"),
}
MODELS = {"ltx":"Lightricks LTX-2.5", "wan":"Wan 2.2 I2V A14B",
          "hunyuan":"Tencent HunyuanVideo 1.5", "h3":"MiniMax H3"}
HEX = re.compile(r"[a-f0-9]{64}\Z")
IDENT = re.compile(r"[A-Za-z0-9][A-Za-z0-9_-]{0,79}\Z")

def sha(path):
    digest = hashlib.sha256()
    with path.open("rb") as f:
        for block in iter(lambda: f.read(1024 * 1024), b""):
            digest.update(block)
    return digest.hexdigest()

def canonical(value):
    return json.dumps(value, sort_keys=True, separators=(",", ":"), allow_nan=False).encode()

def load(path):
    return json.loads(path.read_text())

def pinned(root, rel, digest):
    rel = Path(rel)
    if rel.is_absolute() or ".." in rel.parts or not HEX.fullmatch(digest):
        raise ValueError("Require a relative, hash-pinned input")
    p = root / rel
    if p.resolve() != p or not p.is_file() or sha(p) != digest:
        raise ValueError("Input integrity mismatch: " + str(rel))
    return p

def seed_for(job, stage, attempt):
    return int.from_bytes(hashlib.sha256(canonical(
        [job[k] for k in ("photo_sha256","prompt","lane")] + [stage, attempt]
    )).digest()[:8], "big") & (2**53-1)

def append(record, event):
    with record.open("a", encoding="utf8") as f:
        f.write(canonical(event).decode() + "\n")
        f.flush()
        import os
        os.fsync(f.fileno())

def run_driver(path, request, timeout):
    r = subprocess.run([str(path), str(request)], cwd=request.parent,
                       stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
                       timeout=timeout, check=False)
    return r.returncode == 0

def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("job", type=Path)
    ap.add_argument("--approved-job-sha256", required=True)
    ap.add_argument("--toolchain", type=Path)
    ap.add_argument("--toolchain-sha256")
    ap.add_argument("--state", type=Path)
    ap.add_argument("--plan-only", action="store_true")
    args = ap.parse_args()
    jobfile = args.job.resolve()
    if sha(jobfile) != args.approved_job_sha256:
        raise ValueError("Job bytes do not match the approved digest")
    job = load(jobfile)
    ident, lane, market = (job[k] for k in ("job_id","lane","market"))
    if not IDENT.fullmatch(ident) or job.get("label") != "MOCK":
        raise ValueError("Require a bounded job id and MOCK label")
    if market != "US":
        raise ValueError("This Studio workload is scoped to US jobs")
    if lane == "hero-max":
        raise ValueError("MiniMax H3 is held for U.S. rights; no substitution")
    stages = LANES[lane]
    if any(not isinstance(job.get(k), str) or not job[k].strip() or len(job[k]) > 8000
           for k in ("prompt","caption")):
        raise ValueError("Require the approved prompt and caption")
    photo = pinned(jobfile.parent, job["photo"], job["photo_sha256"])
    if args.plan_only:
        print(json.dumps({"status":"plan_only","job_id":ident,"label":"MOCK","stages":stages,
                          "seeds":{s:[seed_for(job,s,i) for i in range(5)] for s in stages}}))
        return
    if not args.state or not args.toolchain or not args.toolchain_sha256:
        raise ValueError("Live execution requires private state plus an approved pinned toolchain")
    toolchain = args.toolchain.resolve()
    tools = load(pinned(toolchain.parent, toolchain.name, args.toolchain_sha256))
    if tools.get("mode") != "approved_native" or tools.get("hardware") != "Studio+DGX Spark":
        raise ValueError("No approved native Studio/Spark toolchain")
    bound = {}
    for stage in stages:
        t = tools["stages"][stage]
        required = ["render","watch","workflow"]
        if stage != "finish":
            if t.get("model") != MODELS[stage] or t.get("induction_status") != "verified":
                raise ValueError("Stage model is not inducted: " + stage)
            required += ["weight_manifest","license"]
        bound[stage] = {k:pinned(toolchain.parent,t[k]["path"],t[k]["sha256"]) for k in required}
    state = args.state.resolve(strict=True)
    if state.stat().st_mode & 0o077:
        raise ValueError("State dir must be private")
    with (state / "serial.lock").open("a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        run = state / (ident + "-MOCK")
        run.mkdir(mode=0o700)
        record = run / "receipt.jsonl"
        append(record, {"state":"started","label":"MOCK","job_id":ident,
                        "job_sha256":args.approved_job_sha256,"toolchain_sha256":args.toolchain_sha256})
        previous = None
        for stage in stages:
            b = bound[stage]
            for attempt in range(5):
                out = run / f"{stage}-{attempt+1}"
                out.mkdir(mode=0o700)
                clip, verdict, request = (out / x for x in ("clip.mp4","verdict.json","request.json"))
                seed = seed_for(job,stage,attempt)
                spec = {"job_id":ident,"label":"MOCK","prompt":job["prompt"],"caption":job["caption"],
                        "lane":lane,"market":market,"stage":stage,"seed":seed,"photo":str(photo),
                        "workflow":str(b["workflow"]),"clip":str(clip),"verdict":str(verdict),
                        "previous":previous}
                spec.update({k:str(b[k]) for k in ("license","weight_manifest") if k in b})
                request.write_bytes(canonical(spec))
                append(record, {"stage":stage,"attempt":attempt+1,"seed":seed,"state":"attempt_started"})
                try:
                    safe_clip = lambda: clip.is_file() and not clip.is_symlink() and clip.stat().st_size > 0
                    if not run_driver(b["render"], request, 1800) or not safe_clip():
                        raise ValueError("render did not produce a regular clip")
                    digest = sha(clip)
                    if not run_driver(b["watch"], request, 120):
                        raise ValueError("watcher failed")
                    result = load(verdict) if verdict.is_file() and not verdict.is_symlink() else {}
                    checks = {"resolution","fps","duration","black_frames","frozen_frames","motion",
                              "loudness","caption_ocr","logo_or_product"}
                    if (result.get("status") != "pass" or result.get("sha256") != digest or
                        not checks.issubset(result.get("checks", {})) or
                        any(v != "pass" for v in result["checks"].values()) or
                        not safe_clip() or sha(clip)!=digest):
                        raise ValueError("watcher did not pass every check on the exact clip")
                except (ValueError, OSError, subprocess.TimeoutExpired) as exc:
                    append(record,{"stage":stage,"attempt":attempt+1,"state":"retry","reason":str(exc)[:200]})
                    continue
                previous = {"clip":str(clip),"sha256":digest,"verdict":str(verdict)}
                append(record,{"stage":stage,"attempt":attempt+1,"state":"pass",
                               "clip_sha256":digest,"verdict_sha256":sha(verdict)})
                break
            else:
                append(record,{"stage":stage,"state":"escalate","reason":"seed ladder exhausted"})
                return 2
        append(record, {"state":"ready_for_human_review","label":"MOCK","output":previous})
    return 0

if __name__ == "__main__":
    raise SystemExit(main())
