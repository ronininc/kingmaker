#!/usr/bin/env python3
"""Stage the Kingmaker 4.5.2 Linux unit archive into Google Drive, interleaved.

Why v2: v1 (tar | split, upload after) died with EDQUOT at ~1.83 GB total
written — the VM volume's write ceiling is cumulative, not per-file, so all
parts must never sit on disk together. This streamer writes ONE chunk
(500 MiB), uploads it, deletes it, then writes the next. At most one chunk
exists locally at any moment. sha256 is computed incrementally over the
stream. Any failure aborts the run and reports how many chunks landed in
Drive; chunks from an aborted stream are invalid (fresh tar each run).
"""
import hashlib
import os
import subprocess
import sys

CLI = "/opt/hatch/bin/hatch_gws_cli"
BUILD = os.path.expanduser("~/workspace/kingmaker-452-build")
SRC_PARENT = os.path.join(BUILD, "unit-linux")
STAGE = os.path.join(BUILD, "drive-stage")
ARCHIVE = "kingmaker-engine-linux-x64-4.5.2.tar.gz"
CHUNK = 500 * 1024 * 1024
BLOCK = 8 * 1024 * 1024


def upload(path: str, folder_id: str) -> bool:
    r = subprocess.run([CLI, "drive", "+upload", path, "--parent", folder_id],
                       capture_output=True, text=True)
    if r.returncode != 0:
        print(f"UPLOAD FAIL {path}: {r.stdout[-500:]} {r.stderr[-500:]}", flush=True)
        return False
    print(f"UPLOAD OK {os.path.basename(path)}", flush=True)
    return True


def main() -> int:
    folder_id = sys.argv[1]
    os.makedirs(STAGE, exist_ok=True)
    h = hashlib.sha256()
    tar = subprocess.Popen(["tar", "-czf", "-", "kingmaker-engine-linux-x64"],
                           cwd=SRC_PARENT, stdout=subprocess.PIPE)
    assert tar.stdout is not None
    idx = 0
    total = 0
    buf = bytearray()
    uploaded = 0

    def flush(final: bool) -> bool:
        nonlocal idx, uploaded
        if not buf and not final:
            return True
        name = f"{ARCHIVE}.part-{idx:02d}"
        path = os.path.join(STAGE, name)
        with open(path, "wb") as f:
            f.write(buf)
        print(f"CHUNK {name} {len(buf)} bytes written", flush=True)
        if not upload(path, folder_id):
            print(f"ABORT: {uploaded} chunks in Drive; local chunk kept at {path}", flush=True)
            return False
        os.remove(path)
        uploaded += 1
        idx += 1
        buf.clear()
        return True

    while True:
        block = tar.stdout.read(BLOCK)
        if not block:
            break
        h.update(block)
        total += len(block)
        buf.extend(block)
        while len(buf) >= CHUNK:
            piece = bytes(buf[:CHUNK])
            del buf[:CHUNK]
            save = bytes(buf)
            buf.clear()
            buf.extend(piece)
            if not flush(final=False):
                tar.kill()
                return 1
            buf.extend(save)
    tar.wait()
    if tar.returncode != 0:
        print(f"ABORT: tar exited {tar.returncode} after {total} bytes", flush=True)
        return 1
    if not flush(final=True):
        return 1

    sha = h.hexdigest()
    sha_path = os.path.join(STAGE, f"{ARCHIVE}.sha256")
    with open(sha_path, "w") as f:
        f.write(sha + "\n")
    if not upload(sha_path, folder_id):
        print("ABORT: sha256 upload failed", flush=True)
        return 1
    print(f"DONE total={total} sha256={sha} chunks={uploaded}", flush=True)
    with open(os.path.join(STAGE, "STAGE-RECEIPT.txt"), "w") as f:
        f.write("Kingmaker 4.5.2 Linux unit — Drive staging receipt (v2 interleaved)\n")
        f.write(f"Archive: {ARCHIVE}\nTotal bytes: {total}\nsha256: {sha}\n")
        f.write(f"Chunks: {uploaded} x <=500MiB, uploaded then deleted locally\n")
        f.write(f"Drive folder id: {folder_id}\n")
        f.write(f"Reassemble: cat {ARCHIVE}.part-* > {ARCHIVE}\n")
    return 0


if __name__ == "__main__":
    sys.exit(main())
