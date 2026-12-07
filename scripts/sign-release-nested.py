"""Sign nested Mach-O code in a staged macOS app and record exact byte changes."""

import hashlib
import json
import os
from pathlib import Path
import subprocess
import sys


MAGIC = {bytes.fromhex(value) for value in (
    "cffaedfe", "cefaedfe", "feedfacf", "feedface",
    "cafebabe", "bebafeca", "cafebabf", "bfbafeca",
)}
BUNDLES = {".app", ".framework", ".xpc", ".appex", ".bundle"}
IDENTIFIERS = {
    "kingmaker-resolver-owner": "org.ronininc.kingmaker.resolver-owner",
    "kingmaker-armor-aead": "org.ronininc.kingmaker.armor-aead",
    "kingmaker-mesh-adapter": "org.ronininc.kingmaker.mesh-adapter",
    "kingmaker-mesh-receiver": "org.ronininc.kingmaker.mesh-receiver",
}


def digest(path):
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def is_macho(path):
    with path.open("rb") as stream:
        if stream.read(4) not in MAGIC:
            return False
    description = subprocess.check_output(["/usr/bin/file", "-b", path], text=True)
    return "Mach-O" in description


def sign_nested(app, identity):
    outer_executable = app / "Contents/MacOS" / (
        subprocess.check_output([
            "/usr/libexec/PlistBuddy", "-c", "Print :CFBundleExecutable",
            app / "Contents/Info.plist",
        ], text=True).strip()
    )
    paths = []
    originals = {}
    for directory, dirs, files in os.walk(app):
        root = Path(directory)
        dirs[:] = [name for name in dirs if not (root / name).is_symlink()]
        paths.extend(root / name for name in dirs if Path(name).suffix in BUNDLES)
        for name in files:
            path = root / name
            if not path.is_symlink() and path != outer_executable and is_macho(path):
                paths.append(path)
                originals[path] = digest(path)
    for path in sorted(paths, key=lambda candidate: (-len(candidate.parts), str(candidate))):
        before = subprocess.run(["/usr/bin/codesign", "-dv", path], capture_output=True)
        command = ["/usr/bin/codesign", "--force", "--options", "runtime",
                   "--timestamp", "--sign", identity]
        if path.name in IDENTIFIERS:
            command += ["--identifier", IDENTIFIERS[path.name]]
            if before.returncode == 0:
                command += ["--preserve-metadata=entitlements"]
        elif before.returncode == 0:
            command += ["--preserve-metadata=identifier,entitlements"]
        subprocess.run([*command, path], check=True)
    for path, before in sorted(originals.items()):
        after = digest(path)
        print(json.dumps({
            "path": str(path.relative_to(app)),
            "beforeSha256": before,
            "sha256": after,
            "changed": before != after,
        }), flush=True)


if __name__ == "__main__":
    if len(sys.argv) != 3:
        sys.exit("usage: sign-release-nested.py APP DEVELOPER_ID_IDENTITY")
    sign_nested(Path(sys.argv[1]).resolve(strict=True), sys.argv[2])
