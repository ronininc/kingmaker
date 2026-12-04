# Step 8 — Tech Lead verdict

## Spec conformance

Against `01-behavior-spec.md`: **conformant, with the differs on the
record.** Format answered for every input (10/10 parity); packer verdict
replaces compiler claims (observed rule 3, unit-tested); no compiler
claimed without in-file evidence (rule 2 — the Mach-O rows and the
synthetic thin-Mach-O test); library versions reported as detections
(rule 4); deterministic output (rule 6, unit-tested byte-for-byte);
latency beats the spec's "about a tenth of a second" on every corpus file
(rule 5). The known differs are DIE-side artifacts or stated semantic
choices, itemized in the test report (05): DIE's GCC(3.X) call on a Rust
binary, the GLIBC floor-vs-newest-requirement semantics, DIE's "Unknown"
pseudo-detection on the truncated file, and the trimmed Ubuntu
parenthetical in the GCC version string. No differ is a case of the
remake claiming something the file doesn't support.

## Security pass — the parser eats untrusted binaries

- Every read goes through bounds-checked helpers (`rd.*` in
  `lib/binary-identify.mjs`); there is no unchecked `Buffer` indexing of
  header-derived offsets in the parsers.
- Counts are capped (sections ≤ 512, load commands ≤ 256, fat archs ≤ 32,
  program headers ≤ 128) and loops advance by validated sizes or stop.
- The tool layer refuses missing paths, directories, and files over
  512 MiB before reading; the engine itself is total — the fail-closed
  wrapper converts any internal parser fault into a record with
  `status: "unknown"` and a note, never an exception into the host.
- Proven by test: a 100-byte truncated ELF, 4 KB of random garbage, and a
  PE whose `e_lfanew` points outside the file all return records.
- The target is never executed, loaded, written, or followed anywhere;
  the dispatch's only filesystem act is one read-only read of the named
  file. No network, no subprocess, no dynamic code evaluation anywhere in
  the module (the signature pass is data + string matching, unlike DIE's
  script-executed database — a deliberate attack-surface reduction).

## License note — every component

| Component | License | Disposition |
|---|---|---|
| The remake itself (`lib/binary-identify.mjs`, docs, tests) | This repo's own terms (K Office) | Original code, authored for this belt run. |
| Detect It Easy (oracle + behavior reference) | **MIT** (LICENSE file read first-hand, 00-vet-verdict.md) | Not vendored, not shipped. Run locally as the QA oracle only. Behavior observed; no code, database, or assets copied into the remake. |
| UPX stub banner pattern (`$Info: This file is packed with the UPX…`, `$Id: UPX x.y`) | The banner is UPX's own artifact string, present in every file UPX packs; UPX is GPL with a documented exception for packed outputs | One signature pattern (two literal strings any UPX output carries) authored into the remake because identifying UPX output is impossible without recognizing UPX's own stamp. Logged here per the belt's attribution rule; no DIE signature-database content was consulted for it — the strings came from the fixture this run packed itself. |
| ELF / PE / Mach-O format layouts | Public specifications (ELF gABI; Microsoft PE/COFF specification; Apple Mach-O reference; Rich header layout from public reverse-engineering documentation) | Facts and layouts, not code. The Rich compiler-version table is limited to the one anchor (build 21022 → 15.00) verified against a corpus file. |
| Node.js built-ins (`node:crypto` for SHA-256) | Node's own license | Runtime dependency of the whole repo; nothing new imported. |
| QA-only, never shipped: UPX 5.3.0 (fixture packing), gcc 13.3 (fixture building), DIE 3.21 portable (oracle) | GPL (UPX), GPL (gcc runtime-free fixture output), MIT (DIE) | Used in the sandbox to make fixtures and measure parity; none is a dependency of the remake. |

No copyleft component is imported by the remake. Nothing in this run
requires owner license review.

**Verdict: PASS — ready for the owner's activation decision (08).**
