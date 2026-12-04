#!/usr/bin/env python3
"""Drive an interactive command through a real pseudo-terminal.

The router reads secrets and approvals from /dev/tty only, so tests must give
it a controlling terminal, exactly as an operator's terminal would. Usage:

    pty_drive.py -        (spec JSON on stdin, so secrets never touch disk)

spec = {"argv": [...], "env": {...}, "cwd": "...", "timeout": 60,
        "steps": [{"expect": "regex", "send": "text\\n"}, ...],
        "transcript": "/path/to/transcript.bin"}

Prints {"code": <exit>, "steps": <completed>} and exits with the child's code.
"""
import json
import os
import pty
import re
import select
import signal
import sys
import time


def main():
    spec = json.load(sys.stdin)
    pid, fd = pty.fork()
    if pid == 0:
        if spec.get("cwd"):
            os.chdir(spec["cwd"])
        os.execvpe(spec["argv"][0], spec["argv"], spec["env"])
    steps = spec.get("steps", [])
    deadline = time.time() + spec.get("timeout", 60)
    transcript = b""
    pending = b""
    done = 0
    status = None
    while True:
        if time.time() > deadline:
            os.kill(pid, signal.SIGKILL)
            os.waitpid(pid, 0)
            status = 124 << 8
            break
        readable, _, _ = select.select([fd], [], [], 0.05)
        if fd in readable:
            try:
                data = os.read(fd, 4096)
            except OSError:
                data = b""
            if data:
                transcript += data
                pending += data
        if done < len(steps) and re.search(steps[done]["expect"].encode(), pending):
            time.sleep(0.05)
            os.write(fd, steps[done]["send"].encode())
            pending = b""
            done += 1
        waited, child_status = os.waitpid(pid, os.WNOHANG)
        if waited:
            status = child_status
            while True:
                try:
                    data = os.read(fd, 4096)
                except OSError:
                    break
                if not data:
                    break
                transcript += data
            break
    if spec.get("transcript"):
        with open(spec["transcript"], "wb") as handle:
            handle.write(transcript)
    code = os.waitstatus_to_exitcode(status) if status is not None else 1
    print(json.dumps({"code": code, "steps": done}))
    sys.exit(code if code >= 0 else 1)


if __name__ == "__main__":
    main()
