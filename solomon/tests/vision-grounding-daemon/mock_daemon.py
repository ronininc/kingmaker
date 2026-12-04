#!/usr/bin/env python3
"""Mock Florence daemon — speaks the SAME NDJSON protocol as florence_daemon.py with no torch, so the
TS daemon manager (warm handshake, id correlation, serialization, crash-respawn) is proven hermetically.
Special queries: '__crash__' exits the process (tests respawn); anything else echoes one canned region."""
import json
import sys

print(json.dumps({"ready": True, "device": "mock"}), flush=True)
for line in sys.stdin:
    line = line.strip()
    if not line:
        continue
    req = json.loads(line)
    rid = req.get("id")
    q = req.get("query", "")
    if q == "__crash__":
        sys.exit(7)
    print(json.dumps({"id": rid, "regions": [{"label": q or req.get("task"), "box": [0.1, 0.2, 0.3, 0.4], "score": 0.9}]}), flush=True)
