"""Command adapter for the local 1,000 m sailing reconstruction."""
import argparse
import json
import math
from pathlib import Path
from sailing_sim import Boat, FINISH_R, MARK, MAX_STEPS, STEP_S, WIND_FROM

parser = argparse.ArgumentParser()
parser.add_argument("command", choices=("init", "observe", "step", "verify"))
parser.add_argument("--run", type=Path, required=True)
parser.add_argument("--rudder", type=float)
parser.add_argument("--sail", type=float)
args = parser.parse_args()
trace_path = args.run / "trace.jsonl"
boat = Boat()
actions = []
if args.command == "init":
    args.run.mkdir(parents=True, exist_ok=True)
    with trace_path.open("x", encoding="utf-8") as output:
        print(json.dumps({"type": "header", "sim": "RECONSTRUCTION", "mark": MARK,
                          "wind_from_deg": WIND_FROM, "max_steps": MAX_STEPS,
                          "step_seconds": STEP_S}), file=output)
else:
    with trace_path.open(encoding="utf-8") as source:
        actions = [entry["cmd"] for entry in map(json.loads, source) if entry.get("type") == "step"]
    for action in actions:
        boat.apply(**action)
steps = len(actions)
finished = math.dist((boat.x, boat.y), MARK) <= FINISH_R
if args.command == "step":
    if finished or steps >= MAX_STEPS:
        raise ValueError("Run has ended")
    if args.rudder is None or args.sail is None or not (-30 <= args.rudder <= 30 and 0 <= args.sail <= 1):
        raise ValueError("Controls out of range")
    cmd = {"rudder": args.rudder, "sail": args.sail}
    finished = boat.apply(**cmd)
    steps += 1
    entry = {"type": "step", **boat.state(steps), "cmd": cmd, "finished": finished}
    with trace_path.open("a", encoding="utf-8") as output:
        print(json.dumps(entry), file=output)
if args.command == "verify":
    result = {
        "completed": finished,
        "steps": steps,
        "path_m": round(boat.path, 1),
        "straight_m": 1000.0,
        "stall_steps": boat.stalls,
        "wrongway_steps": boat.wrongway,
        "final_distance_m": boat.state(steps)["distance_to_mark_m"],
    }
    print(json.dumps({"sim": "RECONSTRUCTION", "result": result}))
else:
    print(json.dumps({**boat.state(steps), "terminal": finished or steps >= MAX_STEPS}))
