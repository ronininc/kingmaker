"""Render the track from a completed attempt in the 1,000 m reconstruction."""
import argparse
import json
import math
import subprocess
from pathlib import Path
from PIL import Image, ImageDraw

parser = argparse.ArgumentParser()
parser.add_argument("--run", type=Path, required=True)
parser.add_argument("--out", type=Path, required=True)
args = parser.parse_args()
with (args.run / "trace.jsonl").open(encoding="utf-8") as stream:
    records = [json.loads(line) for line in stream]
positions = [(0.0, 0.0)] + [(row["x"], row["y"]) for row in records if row["type"] == "step"]
mark = tuple(records[0]["mark"])
width, height = 960, 640
xs, ys = zip(*positions, mark)
xmid, ymid = (max(xs) + min(xs)) / 2, (max(ys) + min(ys)) / 2
scale = min((width - 148) / max(max(xs) - min(xs), 100), (height - 162) / max(max(ys) - min(ys), 100))
def pixel(x, y):
    return (int(width / 2 + (x - xmid) * scale), int(height / 2 - (y - ymid) * scale))
track = [pixel(*point) for point in positions]
mark_x, mark_y = pixel(*mark)
radius = max(3, int(25 * scale))
last = records[-1]
with subprocess.Popen(
    ["/opt/homebrew/bin/ffmpeg", "-v", "error", "-n", "-f", "rawvideo", "-pix_fmt", "rgb24",
     "-s", f"{width}x{height}", "-r", "24", "-i", "-", "-c:v", "libx264", "-pix_fmt", "yuv420p",
     "-movflags", "+faststart", str(args.out)],
    stdin=subprocess.PIPE,
) as encoder:
    for idx in [*range(len(track)), *([len(track) - 1] * 36)]:
        canvas = Image.new("RGB", (width, height), "#142a3c")
        draw = ImageDraw.Draw(canvas)
        draw.text((32, 24), "KINGMAKER  |  SAILING TEST RECONSTRUCTION", fill="#ffffff")
        draw.text((32, 48), f"Step {idx} of {records[0]['max_steps']}  |  Mark 1,000 m north  |  Wind from north", fill="#cce3ec")
        draw.ellipse((mark_x - radius, mark_y - radius, mark_x + radius, mark_y + radius), outline="#f3c971", width=2)
        if idx:
            draw.line(track[:idx+1], fill="#81d4df", width=3)
        x, y = track[idx]
        draw.ellipse((x-4, y-4, x+4, y+4), fill="#ffffff")
        if idx == len(track)-1:
            ended = "Finished" if last.get("finished") else "Did not finish"
            draw.text((32, height-38), f"{ended}  |  {math.dist(positions[-1], mark):.1f} m from the mark", fill="#ffffff")
        encoder.stdin.write(canvas.tobytes())
    encoder.stdin.close()
    if encoder.wait():
        raise SystemExit("MP4 encoder failed")
