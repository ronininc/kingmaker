#!/usr/bin/env python3
"""Generate and verify a tensor manifest without joining a split GGUF."""
import argparse
import hashlib
import json
import math
import os
import re
import struct
from contextlib import ExitStack
from pathlib import Path

SCHEMA = "kingmaker.gguf-tensor-manifest/1"
CHUNK = 4 * 1024 * 1024
HASH = re.compile(r"[0-9a-f]{64}")
# GGML storage layout: items per block, bytes per block.
TYPES = {
    0: ("F32", 1, 4), 1: ("F16", 1, 2), 2: ("Q4_0", 32, 18),
    3: ("Q4_1", 32, 20), 6: ("Q5_0", 32, 22), 7: ("Q5_1", 32, 24),
    8: ("Q8_0", 32, 34), 9: ("Q8_1", 32, 36), 10: ("Q2_K", 256, 84),
    11: ("Q3_K", 256, 110), 12: ("Q4_K", 256, 144), 13: ("Q5_K", 256, 176),
    14: ("Q6_K", 256, 210), 15: ("Q8_K", 256, 292), 24: ("I8", 1, 1),
    25: ("I16", 1, 2), 26: ("I32", 1, 4), 27: ("I64", 1, 8),
    28: ("F64", 1, 8), 30: ("BF16", 1, 2),
}
SCALARS = {0: "B", 1: "b", 2: "H", 3: "h", 4: "I", 5: "i",
           6: "f", 7: "?", 10: "Q", 11: "q", 12: "d"}


def require(condition, message):
    if not condition:
        raise ValueError(message)


class Parts:
    def __init__(self, stack, directory, parts, checkpoint_file=None):
        self.parts = parts
        self.files = []
        self.starts = []
        self.fingerprints = []
        self.size = 0
        seen = set()
        self.joined = stack.enter_context(checkpoint_file.open("rb")) if checkpoint_file else None
        for part in parts:
            name, size, digest = (part[key] for key in ("name", "size", "sha256"))
            require(re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9._-]*", name)
                    and name not in seen and type(size) is int and size > 0
                    and HASH.fullmatch(digest), "Invalid published part descriptor")
            seen.add(name)
            path = directory / name
            handle = self.joined or stack.enter_context(path.open("rb"))
            fingerprint = self.fingerprint(handle)
            require(self.joined or fingerprint[2] == size, f"Part size mismatch: {name}")
            self.files.append(handle)
            self.fingerprints.append(fingerprint)
            self.starts.append(self.size)
            self.size += size
        if self.joined:
            require(self.fingerprint(self.joined)[2] == self.size, "Checkpoint size mismatch")

    @staticmethod
    def fingerprint(handle):
        stat = os.fstat(handle.fileno())
        return stat.st_dev, stat.st_ino, stat.st_size, stat.st_mtime_ns, stat.st_ctime_ns

    def verify_unchanged(self):
        require([self.fingerprint(handle) for handle in self.files] == self.fingerprints,
                "Published parts changed while being read")

    def spans(self, offset, length):
        require(0 <= offset <= self.size and 0 <= length <= self.size - offset,
                "Range lies outside the checkpoint")
        stop = offset + length
        for index, start in enumerate(self.starts):
            end = start + self.parts[index]["size"]
            if offset < end and start < stop:
                left = max(offset, start)
                yield index, left - start, min(stop, end) - left

    def chunks(self, offset, length):
        for index, start, count in self.spans(offset, length):
            handle = self.files[index]
            handle.seek(start + (self.starts[index] if self.joined else 0))
            while count:
                data = handle.read(min(CHUNK, count))
                require(bool(data), "Unexpected end of published part")
                count -= len(data)
                yield data

    def digest(self, offset, length):
        checksum = hashlib.sha256()
        for data in self.chunks(offset, length):
            checksum.update(data)
        return checksum.hexdigest()

    def describe(self, offset, length):
        return {"offset": offset, "length": length,
                "ranges": [{"part": self.parts[index]["name"], "offset": start, "length": count}
                           for index, start, count in self.spans(offset, length)]}

    def verify_parts_and_hash_tensors(self, expected, ranges):
        whole = hashlib.sha256()
        ordered = sorted((offset, offset + length, name) for name, offset, length in ranges)
        hashes = {name: hashlib.sha256() for _, _, name in ordered}
        cursor = 0
        for index, part in enumerate(self.parts):
            digest = hashlib.sha256()
            position = self.starts[index]
            for chunk in self.chunks(position, part["size"]):
                digest.update(chunk)
                whole.update(chunk)
                view = memoryview(chunk)
                stop = position + len(view)
                while cursor < len(ordered):
                    start, end, name = ordered[cursor]
                    if start >= stop:
                        break
                    left, right = max(start, position), min(end, stop)
                    if left < right:
                        hashes[name].update(view[left - position:right - position])
                    if end > stop:
                        break
                    cursor += 1
                position = stop
            require(digest.hexdigest() == part["sha256"], f"Part hash mismatch: {part['name']}")
        require(whole.hexdigest() == expected, "Checkpoint hash mismatch")
        require(cursor == len(ordered), "Tensor table spans unavailable bytes")
        return {name: digest.hexdigest() for name, digest in hashes.items()}


class Header:
    def __init__(self, parts):
        # GGUF metadata and the tensor directory reside at the head of the joined checkpoint.
        self.data = b"".join(parts.chunks(0, min(32 * 1024 * 1024, parts.size)))
        self.offset = 0

    def take(self, count):
        offset = self.offset
        self.offset += count
        require(self.offset <= len(self.data), "GGUF header extends beyond the parser budget")
        return self.data[offset:self.offset]

    def number(self, form):
        return struct.unpack("<" + form, self.take(struct.calcsize("<" + form)))[0]

    def string(self):
        return self.take(self.number("Q")).decode("utf-8")

    def value(self, kind, retain=True):
        if kind in SCALARS:
            return self.number(SCALARS[kind])
        if kind == 8:
            size = self.number("Q")
            value = self.take(size)
            return value.decode("utf-8") if retain else None
        require(kind == 9, f"Unsupported GGUF metadata type {kind}")
        subtype, length = self.number("I"), self.number("Q")
        require(subtype != 9 and length <= 2_000_000, "Invalid GGUF array")
        if retain:
            require(length <= 100_000, "Architecture array exceeds manifest budget")
            return [self.value(subtype) for _ in range(length)]
        if subtype in SCALARS:
            self.take(length * struct.calcsize("<" + SCALARS[subtype]))
        else:
            require(subtype == 8, f"Unsupported GGUF array type {subtype}")
            for _ in range(length):
                self.value(subtype, False)
        return None


def parse(parts):
    header = Header(parts)
    require(header.take(4) == b"GGUF", "Invalid GGUF magic")
    version = header.number("I")
    require(version in (2, 3), "Only little-endian GGUF v2 and v3 are supported")
    tensor_count, kv_count = header.number("Q"), header.number("Q")
    require(0 < tensor_count <= 100_000 and kv_count <= 100_000, "Invalid GGUF directory counts")
    architecture, general, keys = {}, {}, set()
    for _ in range(kv_count):
        key, kind = header.string(), header.number("I")
        require(key not in keys, f"Duplicate GGUF metadata key: {key}")
        keys.add(key)
        retain = not key.startswith("tokenizer.")
        value = header.value(kind, retain)
        if retain:
            (general if key.startswith("general.") else architecture)[key] = value
    metadata_end = header.offset
    descriptors = []
    names = set()
    for _ in range(tensor_count):
        name, dimensions = header.string(), header.number("I")
        require(name and name not in names and 1 <= dimensions <= 4, "Invalid tensor descriptor")
        names.add(name)
        shape = [header.number("Q") for _ in range(dimensions)]
        type_id, relative = header.number("I"), header.number("Q")
        require(type_id in TYPES and all(shape), f"Unsupported dtype or shape: {name} (GGML {type_id})")
        dtype, items, bytes_per_block = TYPES[type_id]
        require(shape[0] % items == 0, f"Nonintegral quantization block: {name}")
        length = math.prod(shape) // items * bytes_per_block
        descriptors.append((name, shape, dtype, relative, length))
    alignment = general.get("general.alignment", 32)
    require(type(alignment) is int and 0 < alignment <= 65536 and alignment & (alignment - 1) == 0,
            "Invalid GGUF alignment")
    data_start = (header.offset + alignment - 1) // alignment * alignment
    previous = data_start
    for name, _, _, relative, length in sorted(descriptors, key=lambda tensor: tensor[3]):
        start = data_start + relative
        require(relative % alignment == 0 and start >= previous and start + length <= parts.size,
                f"Overlapping, unaligned or out-of-bounds tensor: {name}")
        previous = start + length
    return version, data_start, metadata_end, kv_count, general, architecture, descriptors


def geometry(architecture, general, fields):
    prefix = architecture + "."
    attention = prefix + "attention."
    pattern = fields.get(attention + "sliding_window_pattern")
    normalized = {
        "contextLength": fields.get(prefix + "context_length"),
        "layerCount": fields.get(prefix + "block_count"),
        "kvHeads": fields.get(attention + "head_count_kv"),
        "keyLength": fields.get(attention + "key_length"),
        "valueLength": fields.get(attention + "value_length"),
        "slidingWindow": fields.get(attention + "sliding_window"),
        "localLayerCount": sum(pattern) if isinstance(pattern, list) else None,
        "globalLayerCount": len(pattern) - sum(pattern) if isinstance(pattern, list) else None,
    }
    return {"architecture": architecture, "kv": normalized, "general": general, "declared": fields}


def checkpoint(directory, release_path, release_pin, repo, quant, output, checkpoint_file=None):
    release_bytes = release_path.read_bytes()
    require(hashlib.sha256(release_bytes).hexdigest() == release_pin, "Release metadata pin mismatch")
    release = json.loads(release_bytes)
    require(HASH.fullmatch(release["sha256"]), "Missing checkpoint digest")
    require(re.fullmatch(r"[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+", repo), "Invalid repository identity")
    with ExitStack() as stack:
        parts = Parts(stack, directory, release["parts"], checkpoint_file)
        require(parts.size == release["size"], "Published part sizes differ from checkpoint size")
        version, data, metadata, kv_count, general, architecture, descriptors = parse(parts)
        arch = general.get("general.architecture")
        require(isinstance(arch, str) and arch, "GGUF architecture missing")
        digests = parts.verify_parts_and_hash_tensors(
            release["sha256"], [(name, data + offset, length) for name, _, _, offset, length in descriptors])
        manifest = {
            "schema": SCHEMA,
            "model": {"repo": repo, "tag": release["tag"], "release": release["release"]},
            "source": {"format": "GGUF", "ggufVersion": version, "quant": quant,
                       "bytes": parts.size, "sha256": release["sha256"], "releaseMetadataSha256": release_pin,
                       "parts": parts.parts},
            "geometry": geometry(arch, general, architecture),
            "header": {**parts.describe(0, data), "sha256": parts.digest(0, data),
                       "metadataBytes": metadata, "metadataSha256": parts.digest(0, metadata),
                       "metadataEntries": kv_count},
            "tensors": [{"name": name, "shape": shape, "dtype": dtype,
                         **parts.describe(data + offset, length),
                         "sha256": digests[name]}
                        for name, shape, dtype, offset, length in descriptors],
        }
        parts.verify_unchanged()
    raw = (json.dumps(manifest, sort_keys=True, separators=(",", ":"), allow_nan=False) + "\n").encode()
    with output.open("xb") as handle:
        handle.write(raw)
    digest = hashlib.sha256(raw).hexdigest()
    with output.with_suffix(output.suffix + ".sha256").open("x") as handle:
        handle.write(f"{digest}  {output.name}\n")
    return {"manifest": str(output), "sha256": digest, "tensors": len(descriptors), "checkpointBytes": release["size"]}


def verify(directory, manifest_path, pin):
    raw = manifest_path.read_bytes()
    require(hashlib.sha256(raw).hexdigest() == pin, "Manifest pin mismatch")
    manifest = json.loads(raw)
    require(manifest["schema"] == SCHEMA, "Unsupported manifest schema")
    tensors = manifest["tensors"]
    header = manifest["header"]
    with ExitStack() as stack:
        parts = Parts(stack, directory, manifest["source"]["parts"])
        require(parts.size == manifest["source"]["bytes"], "Part sizes disagree with manifest")
        require(parts.digest(0, header["length"]) == header["sha256"], "Full GGUF header hash mismatch")
        require(parts.digest(0, header["metadataBytes"]) == header["metadataSha256"],
                "GGUF metadata block hash mismatch")
        samples = []
        for index in sorted({0, len(tensors) // 2, len(tensors) - 1}):
            entry = tensors[index]
            spans = parts.describe(entry["offset"], entry["length"])
            require(spans["ranges"] == entry["ranges"], f"Part map mismatch for {entry['name']}")
            require(parts.digest(entry["offset"], entry["length"]) == entry["sha256"],
                    f"Tensor digest mismatch: {entry['name']}")
            samples.append({"index": index, **entry})
        parts.verify_unchanged()
    return {"manifestSha256": pin, "metadataVerified": True, "fullHeaderVerified": True,
            "tensorCount": len(tensors), "samples": samples}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    sub = parser.add_subparsers(dest="command", required=True)
    generate = sub.add_parser("generate")
    generate.add_argument("directory", type=Path)
    generate.add_argument("release", type=Path)
    generate.add_argument("release_pin")
    generate.add_argument("repo")
    generate.add_argument("quant")
    generate.add_argument("output", type=Path)
    check = sub.add_parser("verify")
    check.add_argument("directory", type=Path)
    check.add_argument("manifest", type=Path)
    check.add_argument("pin")
    args = parser.parse_args()
    if args.command == "generate":
        result = checkpoint(args.directory, args.release, args.release_pin, args.repo, args.quant, args.output)
    else:
        result = verify(args.directory, args.manifest, args.pin)
    print(json.dumps(result, indent=2))


if __name__ == "__main__":
    main()
