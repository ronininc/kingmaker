#!/usr/bin/env python3
"""Assemble the Kingmaker 4.4.1 GitHub-door manifest + release parts (schema
kingmaker.release/1), the VM-side builder pattern used for rf5
(~/workspace/kingmaker-rf5-build/build-door-manifest.py + gen-files-index.py),
adapted to the one 4.4.1 artifact of record: the exec-bit-corrected Mac payload tar from the
Phase 0 merge bake (uncompressed tar, wrapper dir sol-ghost/, internal
per-file index = payload.json, schema kingmaker.payload/1).

WHY NOT scripts/release-parts.mjs: that tool is darwin/codesign-gated — it
inspects a built Kingmaker.app (plutil, codesign --verify, engine start
probe), tars the APP, and writes the installer-schema manifest
(lib/release-manifest.mjs). It runs on the release Mac against the
assembled + signed 4.4 app, not here. This builder produces the rf5-shape
door manifest (npm-shim / diff-update contract) over the payload unit.

Every files[] row's sha256 is proven against the archive bytes during the
parse (full pass, gen-files-index discipline). Parts are 1 GiB splits in
the rf5 naming (<archive>.part-aa...). Output: this directory.
"""
import hashlib, json, os, shutil, sys, datetime

SRC = os.path.expanduser("~/workspace/kingmaker-4.4/work/payload-bake/kingmaker-payload-execfix.tar")
OUT = os.path.expanduser("~/workspace/kingmaker-4.4/work/release-v441")
ARCHIVE = "kingmaker-payload.tar"
WRAPPER = "sol-ghost"
UNIT = "macos"
PART_SIZE = 1073741824  # rf5 partSize: 1 GiB
EXPECTED_SHA = "c553e9a41e6940e18d6adf934b4745891b0f489b38a8f470a220818dccbe7e2a"

def sha256_bytes(b):
    return hashlib.sha256(b).hexdigest()

def sha256_file(path):
    h = hashlib.sha256()
    with open(path, "rb") as fh:
        for chunk in iter(lambda: fh.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()

def parse_octal(field):
    field = field.split(b"\0")[0].strip()
    return int(field, 8) if field else 0

def parse_size(field):
    if field[0] & 0x80:
        val = field[0] & 0x7F
        for b in field[1:]:
            val = (val << 8) | b
        return val
    return parse_octal(field)

def tar_rows(archive, wrapper, sums, unit):
    """Full-pass parse of an UNCOMPRESSED tar: verify each regular entry in
    sums against its bytes; emit {path, sha256, size, unit, offset,
    entryBytes} where offset = the entry's header-group start in the raw
    tar and entryBytes = header + data + pad (rf5 convention)."""
    rows, matched, seen, pending = [], set(), {}, []
    with open(archive, "rb") as stream:
        offset = 0
        group_start = None
        longname = None
        pax_path, pax_size = None, None
        while True:
            block = stream.read(512)
            if len(block) < 512:
                break
            hdr_at = offset
            offset += 512
            if block == b"\0" * 512:
                break
            name = block[0:100].split(b"\0")[0].decode("utf-8", "surrogateescape")
            if block[257:262] == b"ustar":
                prefix = block[345:500].split(b"\0")[0].decode("utf-8", "surrogateescape")
                if prefix:
                    name = prefix + "/" + name
            size = parse_size(block[124:136])
            typeflag = chr(block[156])
            data_blocks = (size + 511) // 512
            if typeflag in ("L", "x"):
                if group_start is None:
                    group_start = hdr_at
                data = stream.read(data_blocks * 512)
                offset += data_blocks * 512
                payload = data[:size]
                if typeflag == "L":
                    longname = payload.split(b"\0")[0].decode("utf-8", "surrogateescape")
                else:
                    for rec in payload.split(b"\n"):
                        parts = rec.split(b" ", 2)
                        if len(parts) == 3:
                            if parts[1] == b"path":
                                pax_path = parts[2].decode("utf-8", "surrogateescape")
                            elif parts[1] == b"size":
                                pax_size = int(parts[2])
                continue
            entry_start = group_start if group_start is not None else hdr_at
            if typeflag == "1":  # hardlink
                linkname = block[157:257].split(b"\0")[0].decode("utf-8", "surrogateescape")
                eff_name = pax_path or longname or name
                rel = eff_name[len(wrapper) + 1:] if eff_name.startswith(wrapper + "/") else None
                offset += data_blocks * 512
                if rel is not None and rel in sums:
                    tgt = linkname
                    if tgt.startswith(wrapper + "/"):
                        tgt = tgt[len(wrapper) + 1:]
                    tgt = tgt.replace("/./", "/").lstrip("./")
                    pending.append({"path": rel, "sha256": sums[rel], "unit": unit,
                                    "offset": entry_start, "entryBytes": offset - entry_start,
                                    "_target": tgt})
                    matched.add(rel)
            elif typeflag in ("0", "\0"):
                eff_name = pax_path or longname or name
                eff_size = pax_size if pax_size is not None else size
                h = hashlib.sha256()
                remaining = eff_size
                while remaining > 0:
                    chunk = stream.read(min(1 << 20, remaining))
                    if not chunk:
                        raise SystemExit(f"tar stream truncated at {eff_name}")
                    h.update(chunk)
                    remaining -= len(chunk)
                pad = data_blocks * 512 - size
                if pad:
                    stream.read(pad)
                offset += data_blocks * 512
                rel = eff_name[len(wrapper) + 1:] if eff_name.startswith(wrapper + "/") else None
                if rel is not None:
                    seen[rel] = (h.hexdigest(), eff_size)
                if rel is not None and rel in sums:
                    if sums[rel] != h.hexdigest():
                        raise SystemExit(f"tar content hash mismatch: {rel}")
                    matched.add(rel)
                    rows.append({"path": rel, "sha256": sums[rel], "size": eff_size,
                                 "unit": unit, "offset": entry_start,
                                 "entryBytes": offset - entry_start})
                elif rel is not None:
                    print(f"  note: archive file not in payload.json (skipped): {rel}", file=sys.stderr)
            else:
                if data_blocks:
                    stream.read(data_blocks * 512)
                    offset += data_blocks * 512
            group_start, longname, pax_path, pax_size = None, None, None, None
    for p in pending:
        tgt = p.pop("_target")
        if tgt not in seen:
            raise SystemExit(f"tar: hardlink target not a regular entry: {p['path']} -> {tgt}")
        tsha, tsize = seen[tgt]
        if tsha != p["sha256"]:
            raise SystemExit(f"tar: hardlink content hash mismatch: {p['path']} -> {tgt}")
        p["size"] = tsize
        rows.append(p)
    missing = set(sums) - matched
    if missing:
        raise SystemExit(f"tar: {len(missing)} payload.json paths not found in archive, e.g. {sorted(missing)[:3]}")
    return rows

def main():
    os.makedirs(OUT, exist_ok=True)
    staged_archive = os.path.join(OUT, ARCHIVE)
    shutil.copyfile(SRC, staged_archive)
    digest = sha256_file(staged_archive)
    if digest != EXPECTED_SHA:
        raise SystemExit(f"staged archive sha256 {digest} != artifact of record {EXPECTED_SHA}")
    size = os.path.getsize(staged_archive)
    print(f"archive: {ARCHIVE} {size} bytes sha256 {digest}")

    # internal index from the tar's own payload.json
    import tarfile
    with tarfile.open(staged_archive) as tf:
        pj = json.load(tf.extractfile(f"{WRAPPER}/payload.json"))
    sums = {row["path"]: row["sha256"] for row in pj["files"]}
    print(f"payload.json: version {pj['version']} count {pj['count']} rows {len(pj['files'])}")

    rows = tar_rows(staged_archive, WRAPPER, sums, UNIT)
    rows.sort(key=lambda r: r["path"])
    print(f"files[] rows: {len(rows)} (all sha256 proven against archive bytes)")

    # parts: rf5 split convention
    suffixes = []
    n = 0
    while True:
        suffixes.append("".join(chr(ord('a') + (n // 26)), ) if False else None)
        break
    def part_suffix(i):
        # aa, ab, ac ... (rf5 used split-style two-letter suffixes)
        return chr(ord('a') + i // 26) + chr(ord('a') + i % 26)
    parts = []
    with open(staged_archive, "rb") as fh:
        i = 0
        while True:
            chunk = fh.read(PART_SIZE)
            if not chunk:
                break
            name = f"{ARCHIVE}.part-{part_suffix(i)}"
            with open(os.path.join(OUT, name), "wb") as pf:
                pf.write(chunk)
            parts.append({"name": name, "size": len(chunk), "sha256": sha256_bytes(chunk)})
            i += 1
    for p in parts:
        print(f"part: {p['name']} {p['size']} bytes sha256 {p['sha256']}")

    with open(os.path.join(OUT, "PARTS-SHA256SUMS.txt"), "w") as fh:
        for p in parts:
            fh.write(f"{p['sha256']}  {p['name']}\n")
    with open(os.path.join(OUT, "SHA256SUMS-4.4.1.txt"), "w") as fh:
        fh.write(f"{digest}  {ARCHIVE}\n")

    manifest = {
        "schema": "kingmaker.release/1",
        "tag": "v4.4.1",
        "version": "4.4.1",
        "product": "Kingmaker",
        "repo": "ronininc/kingmaker",
        "builtFrom": "kingmaker-4.4 merged tree @ 84b7e15 (Phase 0 merge of ronininc/kingmaker-private 4.3 rf5 base + public scripture-armor v4 fold; see kingmaker-4.4/PHASE0-MERGE-REPORT.md) + pin fix 8cbce8a (lib/release-identity.json plain JSON; see kingmaker-4.4/PIN-FIX-REPORT.md) + light runtime built in 9503d3d (light-runtime/ surface wired: payload part + kingmaker light) + routing fix 0f059f1 (the blind router: head+tail routing view + long guard). Unit = the Mac payload bake (scripts/build-payload.mjs). v4.4.1: the payload archive is re-issued with the exec-bit fix ONLY — the 35 shebang entries the 4.4.0 bake landed at 0660 (incl. bin/kingmaker, bin/sol-ghost and vendor/kingmaker-cli-hub/kingmaker-cli-hub) are 0770; every content byte is identical to the 4.4.0 payload (all 377 payload.json-indexed files hash-match), so the tar's internal payload.json still reads version 4.4.0 — release version 4.4.1 denotes the corrected packaging. Payload sha256 c553e9a41e6940e18d6adf934b4745891b0f489b38a8f470a220818dccbe7e2a supersedes the 4.4.0 artifact of record 2356f466b07f5d20f89d0acae54c700d42c3e3d41858000137495354af024af0 (superseded 7bbe9b5ff7cf28d540dea223f4be760b6c912acb4c7d50873043fca8aca6fe76 in 4.4.0). Bake guard widened in 52a0008: build-payload.mjs now refuses to tar if ANY shebang entry lacks the owner-exec bit.",
        "createdAt": datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "signature": "",
        "units": {
            UNIT: {
                "file": ARCHIVE,
                "size": size,
                "sha256": digest,
                "partSize": PART_SIZE,
                "manifestFiles": len(rows) + 1,  # payload.json's rows + payload.json itself = the bake's file count
                "parts": parts,
            }
        },
        "files": rows,
    }
    out_manifest = os.path.join(OUT, "kingmaker-manifest.json")
    with open(out_manifest, "w", encoding="utf-8") as fh:
        json.dump(manifest, fh, indent=1)
    print(f"wrote {out_manifest}: {os.path.getsize(out_manifest)} bytes; files[]={len(rows)}; unit parts={len(parts)}")

if __name__ == "__main__":
    main()
