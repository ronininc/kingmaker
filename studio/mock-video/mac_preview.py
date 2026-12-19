#!/usr/bin/env python3
"""Explicit Mac-only preview commands. No automatic DGX substitution."""
import argparse
import hashlib
import os
import platform
import subprocess
from pathlib import Path

def checked_file(path, digest):
    p = path.resolve(strict=True)
    if not p.is_file():
        raise ValueError("Expected a regular local file")
    h = hashlib.sha256()
    with p.open("rb") as f:
        for block in iter(lambda: f.read(1024 * 1024), b""):
            h.update(block)
    if h.hexdigest() != digest:
        raise ValueError("File digest did not match the approved input")
    return p

def main():
    p = argparse.ArgumentParser()
    p.add_argument("mode", choices=["blender", "still-motion"])
    p.add_argument("--input", required=True, type=Path)
    p.add_argument("--input-sha256", required=True)
    p.add_argument("--tool", required=True, type=Path)
    p.add_argument("--tool-sha256", required=True)
    p.add_argument("--output", required=True, type=Path)
    p.add_argument("--frames", type=int, default=72)
    a = p.parse_args()
    if platform.system() != "Darwin" or not 1 <= a.frames <= 144:
        raise ValueError("Mac-only preview, at most 144 frames")
    src = checked_file(a.input, a.input_sha256)
    tool = checked_file(a.tool, a.tool_sha256)
    if not os.access(tool, os.X_OK):
        raise ValueError("Approved tool is not executable")
    out = a.output.absolute()
    parent = out.parent.resolve(strict=True)
    if parent != out.parent or parent.stat().st_mode & 0o077 or out.exists() or out.is_symlink():
        raise ValueError("Use an unused output in a private directory")
    if a.mode == "blender":
        if src.suffix.lower() != ".blend" or out.suffix or not out.name.endswith("-MOCK-frames"):
            raise ValueError("Blender produces image frames in a new *-MOCK-frames directory")
        out.mkdir(mode=0o700)
        cmd = [str(tool), "--factory-startup", "--disable-autoexec", "-b", str(src),
               "-t", "2", "-o", str(out / "frame_"), "-F", "PNG",
               "-s", "1", "-e", str(a.frames), "-a"]
    else:
        if src.suffix.lower() not in {".jpg",".jpeg",".png"} or not out.name.endswith("-MOCK.mp4"):
            raise ValueError("Still-motion takes a PNG/JPEG and produces *-MOCK.mp4")
        vf = ("scale=1440:2560:force_original_aspect_ratio=decrease,"
              "pad=1440:2560:(ow-iw)/2:(oh-ih)/2,"
              "zoompan=z='min(1.10,1+on*0.001)':x='iw/2-iw/zoom/2':"
              "y='ih/2-ih/zoom/2':d=1:s=720x1280:fps=24,format=yuv420p")
        cmd = [str(tool), "-nostdin", "-n", "-hide_banner", "-loglevel", "error",
               "-protocol_whitelist", "file", "-loop","1","-framerate","24",
               "-i",str(src),"-vf",vf,"-frames:v",str(a.frames),
               "-threads","2","-c:v","libx264",str(out)]
    subprocess.run(cmd,cwd=parent,stdin=subprocess.DEVNULL,check=True,timeout=300)
    print(f"MAC_ONLY_{a.mode.upper()}_MOCK: {out}")

if __name__ == "__main__":
    main()
