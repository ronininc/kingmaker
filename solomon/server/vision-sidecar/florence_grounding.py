#!/usr/bin/env python3
"""Florence-2 grounding sidecar (ONE-SHOT) — the license-clean (MIT) backend for the vision-grounding
lane. Kept as the simple spawn-per-call path + the smoke-test entry; the persistent daemon
(florence_daemon.py) is the fast production path. Both share florence_core.py so they can't drift.

Contract (matches server/src/runtime/vision-grounding-florence.ts):
  • stdin  : one JSON object {task, query, imagePath | imageBase64, maxRegions}
  • stdout : one JSON object {regions:[{label, box:[x,y,w,h], score}], text}
             box is NORMALIZED 0..1 (resolution-independent), regions in model order.
  • exit 0 on success. On a truthful failure, print {"error":{code,detail}} and exit non-zero:
      3 deps missing · 4 model unavailable · 5 bad request/image · 6 inference error.
It NEVER fabricates a box.
"""
import json
import sys

from florence_core import FlorenceError, load_model, run_inference


def fail(code: int, detail: str = "") -> None:
    sys.stdout.write(json.dumps({"error": {"code": code, "detail": detail}}))
    sys.stdout.flush()
    sys.exit(code)


def main() -> None:
    try:
        req = json.loads(sys.stdin.read() or "{}")
    except Exception as e:  # noqa: BLE001
        fail(5, f"bad json: {e}")

    try:
        model, processor, device, dtype = load_model()
        out = run_inference(model, processor, device, dtype, req)
    except FlorenceError as e:
        fail(e.code, e.detail)
    except Exception as e:  # noqa: BLE001
        fail(6, f"unexpected: {e}")

    sys.stdout.write(json.dumps(out))
    sys.stdout.flush()


if __name__ == "__main__":
    main()
