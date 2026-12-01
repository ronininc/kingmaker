#!/usr/bin/env python3
"""
RECONSTRUCTION — NOT the original harness.

@shekitup's original sailing sim (X post, 2026-11-04) is not publicly obtainable:
no URL/harness/repo was in the fleet's record of the post and web search found no
indexed copy. This sim is a faithful reconstruction from the post's described
mechanics: raw LLMs were put at the helm of a sailboat in a simulated sailing race;
the open models stalled/wandered. The reconstruction preserves the mechanic that
produced that outcome — the mark is DEAD UPWIND, so pointing straight at it puts
the boat in irons (the no-go zone) and it stalls; reaching the mark requires
tacking (zig-zag at ~45 deg to the wind), which is exactly what unaided models
fail to discover and what a method file states outright.

Physics (deliberately simple, deterministic, seeded):
  - Wind FROM north (000 deg), constant 10 kn.
  - Boat state: x, y (m), heading (deg, 0=N 90=E), speed (kn).
  - beta = angle off the wind (0 = pointing into the wind's eye, 180 = dead run).
  - Polar target speed (kn) before trim:
        beta < 45          -> 0.4   (in irons: the stall)
        45..70             -> lerp 4.6 -> 5.6
        70..110            -> lerp 5.6 -> 6.2  (beam reach, fastest)
        110..150           -> lerp 6.2 -> 5.2
        150..180           -> lerp 5.2 -> 4.6
  - Trim: optimal sheet = clamp(beta/200, 0.15, 0.95); speed factor
        = 1 - 0.8*|sail - optimal|  (min 0.2).
  - Speed relaxes toward target: rate 0.25/s up, 0.6/s down (irons kill speed fast).
  - One decision step = 10 sim-seconds. Controls per step (JSON from the helm):
        {"rudder": -30..+30 deg heading change, "sail": 0..1}
  - Course: start (0,0) heading 090 at rest; mark at (0, +1000) — dead upwind.
    Finish radius 25 m. Budget 600 steps.
Metrics: completed, steps, path length, path/straight ratio, stall steps
(speed < 0.75 kn), wrong-way steps (distance-to-mark increased).
"""
import json, math, sys

WIND_FROM = 0.0          # deg, wind comes FROM north
MARK = (0.0, 1000.0)
FINISH_R = 25.0
STEP_S = 10.0            # sim-seconds per decision step
MAX_STEPS = 600
KN2MS = 0.514444

def _lerp(a, b, t): return a + (b - a) * t

def polar(beta):
    if beta < 45:  return 0.4
    if beta < 70:  return _lerp(4.6, 5.6, (beta - 45) / 25)
    if beta < 110: return _lerp(5.6, 6.2, (beta - 70) / 40)
    if beta < 150: return _lerp(6.2, 5.2, (beta - 110) / 40)
    return _lerp(5.2, 4.6, (beta - 150) / 30)

def optimal_trim(beta): return max(0.15, min(0.95, beta / 200.0))

def ang_off_wind(heading):
    # beta = angle between the bow and the direction the wind comes FROM:
    # heading == wind_from -> bow in the wind's eye -> beta 0 (in irons);
    # opposite heading -> wind dead astern -> beta 180.
    return abs((heading - WIND_FROM + 180) % 360 - 180)

class Boat:
    def __init__(self):
        self.x, self.y = 0.0, 0.0
        self.heading = 90.0
        self.speed = 0.0  # kn
        self.path = 0.0
        self.stalls = 0
        self.wrongway = 0
        self.prev_dist = math.dist((self.x, self.y), MARK)
        self.trace = []

    def state(self, step):
        d = math.dist((self.x, self.y), MARK)
        brg = (math.degrees(math.atan2(MARK[0] - self.x, MARK[1] - self.y)) + 360) % 360
        beta = ang_off_wind(self.heading)
        return {
            "step": step, "x": round(self.x, 1), "y": round(self.y, 1),
            "heading_deg": round(self.heading, 1), "speed_kn": round(self.speed, 2),
            "wind_from_deg": WIND_FROM, "angle_off_wind_deg": round(beta, 1),
            "distance_to_mark_m": round(d, 1), "bearing_to_mark_deg": round(brg, 1),
        }

    def apply(self, rudder, sail):
        rudder = max(-30.0, min(30.0, float(rudder)))
        sail = max(0.0, min(1.0, float(sail)))
        self.heading = (self.heading + rudder) % 360
        beta = ang_off_wind(self.heading)
        target = polar(beta) * max(0.2, 1 - 0.8 * abs(sail - optimal_trim(beta)))
        rate = 0.25 if target > self.speed else 0.6
        self.speed += (target - self.speed) * min(1.0, rate * STEP_S / 4)
        step_dist = self.speed * KN2MS * STEP_S
        rad = math.radians(self.heading)
        self.x += step_dist * math.sin(rad)
        self.y += step_dist * math.cos(rad)
        if beta < 45:
            # In irons the boat makes sternway / drifts downwind (south):
            # net upwind progress ~ zero. This is the stall from the post.
            self.y -= 0.55 * KN2MS * STEP_S
        self.path += step_dist
        if self.speed < 0.75: self.stalls += 1
        d = math.dist((self.x, self.y), MARK)
        if d > self.prev_dist + 0.01: self.wrongway += 1
        self.prev_dist = d
        return d <= FINISH_R

def run(helm, out):
    """helm(state_dict) -> {"rudder": deg, "sail": 0..1}. Writes JSONL trace live."""
    boat = Boat()
    done = False
    step = 0
    with open(out, "w") as f:
        f.write(json.dumps({"type": "header", "sim": "RECONSTRUCTION",
                            "mark": MARK, "wind_from_deg": WIND_FROM,
                            "max_steps": MAX_STEPS, "step_seconds": STEP_S}) + "\n")
        f.flush()
        while step < MAX_STEPS and not done:
            st = boat.state(step)
            cmd = helm(st)
            done = boat.apply(cmd.get("rudder", 0), cmd.get("sail", 0.5))
            step += 1
            rec = {"type": "step", **boat.state(step), "cmd": cmd, "finished": done}
            boat.trace.append(rec)
            f.write(json.dumps(rec) + "\n"); f.flush()
        d = math.dist((boat.x, boat.y), MARK)
        summary = {
            "type": "summary", "completed": done, "steps": step,
            "sim_seconds": step * STEP_S, "path_m": round(boat.path, 1),
            "straight_m": 1000.0, "path_ratio": round(boat.path / 1000.0, 3) if done else None,
            "stall_steps": boat.stalls, "wrongway_steps": boat.wrongway,
            "final_distance_m": round(d, 1),
        }
        f.write(json.dumps(summary) + "\n"); f.flush()
    return summary

if __name__ == "__main__":
    # Smoke helm: dumb point-at-mark (the unaided instinct, no model) — proves the
    # sim stalls a naive helm in irons. Used only as a sim sanity check, NOT an arm.
    def naive(st):
        diff = (st["bearing_to_mark_deg"] - st["heading_deg"] + 180) % 360 - 180
        return {"rudder": max(-30, min(30, diff)), "sail": 0.5}
    print(json.dumps(run(naive, sys.argv[1] if len(sys.argv) > 1 else "/tmp/smoke.jsonl"), indent=1))
