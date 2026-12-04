#!/usr/bin/env python3
"""Florence-2 grounding sidecar (PERSISTENT DAEMON) — loads the MIT model ONCE and serves many
requests, killing the ~11s cold-load that the one-shot path pays on every call. Fast enough for
always-on background grounding and for interactive ghost-os click-targeting (~200ms warm).

Protocol — newline-delimited JSON (NDJSON) over stdin/stdout. No HTTP, no port, no network surface
(sovereign + loopback-safe by construction):
  • on start, after the model loads:  {"ready": true, "device": "mps"}\n
    (or, if the model can't load:      {"ready": false, "error": {"code", "detail"}}\n  then exit)
  • per request line in:  {"id": <any>, "task", "query", "imagePath"|"imageBase64", "maxRegions"}
  • per response line out: {"id": <same>, "regions": [...], "text"?: str}
                       or:  {"id": <same>, "error": {"code", "detail"}}   (NEVER a fabricated box)
  • stdin EOF => exit 0.

The TS daemon manager (vision-grounding-florence.ts) serializes requests (one in-flight), correlates
by id, times out per call, and respawns this process if it dies. stdout carries ONLY protocol JSON —
library chatter during model load is redirected to stderr so the first stdout line is always ready.
"""
import json
import sys

from florence_core import FlorenceError, load_model, run_inference


def emit(obj: dict) -> None:
    sys.stdout.write(json.dumps(obj) + "\n")
    sys.stdout.flush()


def main() -> None:
    # Guard stdout during model load: torch/transformers may print to stdout, which would corrupt the
    # protocol. Redirect stdout to stderr for the load, then restore so the ready line is first + clean.
    real_stdout = sys.stdout
    sys.stdout = sys.stderr
    try:
        model, processor, device, dtype = load_model()
    except FlorenceError as e:
        sys.stdout = real_stdout
        emit({"ready": False, "error": {"code": e.code, "detail": e.detail}})
        sys.exit(e.code)
    except Exception as e:  # noqa: BLE001
        sys.stdout = real_stdout
        emit({"ready": False, "error": {"code": 4, "detail": f"unexpected load failure: {e}"}})
        sys.exit(4)
    sys.stdout = real_stdout
    emit({"ready": True, "device": device})

    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        req_id = None
        try:
            req = json.loads(line)
            req_id = req.get("id")
            out = run_inference(model, processor, device, dtype, req)
            out["id"] = req_id
            emit(out)
        except FlorenceError as e:
            emit({"id": req_id, "error": {"code": e.code, "detail": e.detail}})
        except Exception as e:  # noqa: BLE001
            emit({"id": req_id, "error": {"code": 6, "detail": f"unexpected: {e}"}})

    sys.exit(0)


if __name__ == "__main__":
    main()
