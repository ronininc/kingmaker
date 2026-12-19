#!/usr/bin/env python3
"""Studio-only deterministic packaging for an already-approved clip."""
import hashlib
import json
import os
import subprocess
import sys
from pathlib import Path

def sha(p):
    h = hashlib.sha256()
    with p.open("rb") as f:
        for part in iter(lambda: f.read(1024 * 1024), b""):
            h.update(part)
    return h.hexdigest()

def local_file(raw):
    p = Path(raw)
    if not p.is_absolute() or p.resolve() != p or not p.is_file():
        raise ValueError("Expected an explicit regular local file")
    return p

def main():
    request = local_file(sys.argv[1])
    job = json.loads(request.read_text())
    if job.get("stage") != "finish" or job.get("label") != "MOCK" or not job.get("previous"):
        raise ValueError("Finish needs a reviewed upstream MOCK clip")
    prev = job["previous"]
    source = local_file(prev["clip"])
    if sha(source) != prev["sha256"]:
        raise ValueError("Upstream clip changed")
    settings = json.loads(local_file(job["workflow"]).read_text())
    ffmpeg = local_file(settings["ffmpeg"])
    ffprobe = local_file(settings["ffprobe"])
    for key,p in (("ffmpeg",ffmpeg),("ffprobe",ffprobe)):
        if sha(p) != settings[key+"_sha256"] or not os.access(p,os.X_OK):
            raise ValueError("Unverified local tool: " + key)
    out = Path(job["clip"])
    if out != request.parent / "clip.mp4" or out.exists():
        raise ValueError("Unexpected output path")
    caption = job["caption"].strip()
    if not caption or len(caption) > 350 or "\x00" in caption:
        raise ValueError("Caption is missing or too long for finishing")
    (request.parent / "caption.txt").write_text(caption, encoding="utf8")
    font = local_file(settings["font"])
    if sha(font) != settings["font_sha256"]:
        raise ValueError("Unverified font")
    # Copy a pinned font and reference only controlled relative file names inside filters.
    (request.parent / "caption-font.ttf").write_bytes(font.read_bytes())
    probe = subprocess.run([str(ffprobe),"-v","error","-protocol_whitelist","file",
        "-show_entries","stream=codec_type","-of","json",str(source)],
        capture_output=True, check=True, timeout=20)
    if not any(x.get("codec_type") == "audio" for x in json.loads(probe.stdout).get("streams",[])):
        raise ValueError("Finish requires the approved upstream audio track; silence is not a substitute")
    vf = ("scale=1080:1920:force_original_aspect_ratio=decrease,"
          "pad=1080:1920:(ow-iw)/2:(oh-ih)/2,setsar=1,fps=30,"
          "drawtext=fontfile=caption-font.ttf:textfile=caption.txt:expansion=none:"
          "fontcolor=white:fontsize=36:box=1:boxcolor=black@0.72:x=(w-tw)/2:y=h-160")
    subprocess.run([str(ffmpeg),"-nostdin","-hide_banner","-loglevel","error","-n",
        "-protocol_whitelist","file","-i",str(source),"-map","0:v:0","-map","0:a:0",
        "-vf",vf,"-af","loudnorm=I=-16:TP=-1.5:LRA=11","-c:v","libx264",
        "-pix_fmt","yuv420p","-threads","2","-c:a","aac","-movflags","+faststart",out.name],
        cwd=request.parent,check=True,timeout=150)
if __name__ == "__main__":
    main()
