# Step 3 — Design: the result record

No customer surface exists for this tool; the "design" is the record shape
REA intake and K Office results consume. Kept deliberately close to the
observed DIE vocabulary (filetype names, detection types) so parity is
readable at a glance, with the one structural addition DIE's output lacks:
**every claim carries its basis** — the evidence inside the file that
produced it — so a consumer never has to trust a bare label.

```jsonc
{
  "schema": "kingmaker.k-office/binary-identify/1",
  "file":   { "name": "elf-upx-packed", "size": 6072, "sha256": "…" },
  "status": "ok",                    // ok | unknown | refused
  "format": {
    "name": "ELF64",                 // ELF32|ELF64|PE32|PE64|Mach-O|Mach-O FAT|Binary|…
    "bits": 64, "endian": "little",
    "arch": "x86-64",                // from the header's machine field
    "type": "pie executable"         // ELF e_type / PE subsystem class / Mach-O filetype
  },
  "detections": [
    { "type": "packer", "name": "UPX", "version": "5.30",
      "basis": "UPX stub banner string \"$Info: This file is packed with the UPX…\" + UPX! magic",
      "confidence": "signature" }
  ],
  "packed": true,                    // true iff a packer detection exists
  "entropy": { "overall": 7.61, "maxSection": { "name": ".text", "entropy": 6.42 } },
  "notes": []                        // plain-language caveats (e.g. "header truncated at 100 bytes")
}
```

Rules of the shape:

- `format` is always present, even for empty/text/unknown inputs (behavior
  spec rule 1). For a `Binary` (unrecognized) input, `format.name` is
  `"Binary"` and `status` is `"unknown"`.
- `detections[]` entries are one of `compiler | linker | packer | library |
  converter | tool | format`, each with `name`, optional `version`, a non-empty
  `basis`, and `confidence` ∈ `signature | structural | heuristic`.
  A claim without evidence is not emitted — no evidence, no claim
  (behavior spec rule 2).
- `packed` mirrors DIE's observed semantics: a packer detection is the
  verdict; entropy alone never sets it (entropy is reported as data, so
  intake can apply its own threshold — DIE issue #318's false-positive
  lesson, see 04-review-gaps.md).
- `status: "refused"` carries `refusal` (missing file, directory, oversize)
  and no format claims. Malformed/truncated binaries are `ok` with a
  truncated `format` + a note, matching DIE's observed truncated-ELF
  behavior, and never an exception.
- Determinism: identical bytes → byte-identical record (modulo nothing;
  the record contains no timestamps).
