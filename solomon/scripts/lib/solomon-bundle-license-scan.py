"""Ground-truth licence scan of a PyInstaller bundle — onefile OR onedir.

Enumerates EVERY shipped entry (CArchive entries + embedded PYZ modules for a
onefile executable; every file, directory, and zip/PYZ member for a onedir
bundle) and reports which belong to a forbidden distribution. This is what lets
solomon-build-voice-runtime.mjs assert "nothing copyleft ships" from the built
artifact itself rather than from the build flags — a --exclude-module that
silently stopped working would otherwise produce a truthful-looking but false SBOM.

Usage:  python solomon-bundle-license-scan.py <exe-or-dir> '["phonemizer", ...]'
Prints a single JSON object: {"entries": N, "hits": [...]}
Exit code 0 on a successful scan (hits or not); non-zero if the scan itself
could not be performed — an unreadable bundle must never be read as "clean".
"""
import json
import os
import sys
import tempfile
import zipfile

from PyInstaller.archive.readers import CArchiveReader, ZlibArchiveReader


def _matches(entry: str, roots) -> bool:
    """True if `entry` belongs to one of the forbidden distributions.

    Matching is by path/dotted-name SEGMENT, not substring, so a first-party
    module such as `solomon_num2words` is not mistaken for `num2words`. Any
    file whose name mentions espeak is also flagged: that catches the prebuilt
    libespeak-ng dylibs and the espeak-ng-data tree, which carry no module name.
    """
    name = entry[4:] if entry.startswith('PYZ:') else entry
    lowered = name.lower()
    if 'espeak' in os.path.basename(lowered):
        return True
    segments = [s for part in lowered.replace('\\', '/').split('/') for s in part.split('.') if s]
    return any(root.lower() in segments for root in roots)


def _names_from_carchive(exe: str) -> list:
    """Enumerate a onefile CArchive's entries plus every module in its PYZ(s)."""
    archive = CArchiveReader(exe)
    names = list(archive.toc)
    for entry in list(names):
        if not entry.lower().endswith('.pyz'):
            continue
        handle = tempfile.NamedTemporaryFile(suffix='.pyz', delete=False)
        try:
            handle.write(archive.extract(entry))
            handle.close()
            names += ['PYZ:' + module for module in ZlibArchiveReader(handle.name).toc]
        finally:
            os.unlink(handle.name)
    return names


def _names_from_dir(base: str) -> list:
    """Enumerate a onedir bundle: every file + directory relative path, every member of every
    embedded zip/PYZ (e.g. _internal/base_library.zip and any PyInstaller .pyz), and the inner
    executable's own CArchive/PYZ overlay (PyInstaller onedir keeps the app's pure-python modules
    there). FAIL-CLOSED: a real read error propagates so an unscannable bundle is never read as clean.
    followlinks=True so a symlinked package directory's contents are not silently skipped; a realpath
    visited-set stops symlink cycles."""
    names = []
    seen = set()
    for dirpath, dirnames, filenames in os.walk(base, followlinks=True):
        real = os.path.realpath(dirpath)
        if real in seen:            # symlink cycle / already-walked target
            dirnames[:] = []
            continue
        seen.add(real)
        for dn in dirnames:
            names.append(os.path.relpath(os.path.join(dirpath, dn), base))
        for fn in filenames:
            full = os.path.join(dirpath, fn)
            names.append(os.path.relpath(full, base))
            low = fn.lower()
            if low.endswith('.pyz'):
                # PyInstaller PYZ is a ZlibArchive, NOT a standard zip — read it as such (a real
                # error here propagates: a PYZ we cannot enumerate must not read as clean).
                names += ['PYZ:' + m for m in ZlibArchiveReader(full).toc]
            elif low.endswith('.zip'):
                # Fail-CLOSED: a shipped .zip we cannot enumerate (a corrupt base_library.zip or any
                # uninspectable archive) must NOT read as clean — let the error propagate to the
                # top-level handler (exit 3) so the build refuses an unverifiable bundle.
                with zipfile.ZipFile(full) as z:
                    names += ['PYZ:' + m for m in z.namelist()]
    # PyInstaller onedir keeps the app's collected pure-python modules in the exe's CArchive/PYZ
    # overlay. Scan it fail-closed (a onedir exe always has one) so those modules are never missed.
    inner_exe = os.path.join(base, os.path.basename(base))
    if os.path.isfile(inner_exe):
        names += _names_from_carchive(inner_exe)
    return names


def main() -> int:
    if len(sys.argv) != 3:
        print(json.dumps({'error': 'usage: <exe-or-dir> <json-list-of-roots>'}))
        return 2
    target, roots = sys.argv[1], json.loads(sys.argv[2])
    names = _names_from_dir(target) if os.path.isdir(target) else _names_from_carchive(target)
    hits = sorted({n for n in names if _matches(n, roots)})
    print(json.dumps({'entries': len(names), 'hits': hits}))
    return 0


if __name__ == '__main__':
    try:
        sys.exit(main())
    except Exception as exc:  # noqa: BLE001 - a failed scan must NOT read as clean
        print(json.dumps({'error': f'{type(exc).__name__}: {exc}'}))
        sys.exit(3)
