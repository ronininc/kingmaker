# Step 1 — Behavior spec: binary identification, from observed behavior

Source of truth: Detect It Easy 3.21 (`diec`, default signature scan, JSON
mode) run locally over the lane's own corpus + self-made fixtures on
2026-10-29. Raw observations:
`~/workspace/rea-eval/die-oracle/observations/die-corpus.json` (outside this
repo; the corpus is the REA lane's). Latencies are the median of 3 timed
runs after one warm-up run, wall clock of the whole `diec` process.

## What the capability is, in plain language

You hand it one file. It answers, in about a tenth of a second, three
questions: **what format is this** (ELF64, PE64, Mach-O FAT, plain text,
empty), **what made it** (compiler and linker, with versions when the file
carries them), and **is it packed, and with what** (the packer name and
version when a known packer touched it). Every answer is a named detection
with a type — `format`, `compiler`, `linker`, `packer`, `library`,
`converter`, `tool` — and the string a user would see, e.g.
`Packer: UPX(5.30)[NRV, best]`. It never runs the file. The same file always
produces the same answer.

## Observed input → output, per corpus file

| File | DIE filetype | DIE detections (type: name(version)) | Median latency |
|---|---|---|---|
| Ronin Launcher 0.3.2 ELF (11,228,328 B, Rust/Tauri) | ELF64 | compiler: Rust; compiler: GCC(3.X); library: GLIBC(2.9) | 146.7 ms |
| thermalmonitord (Mach-O, 1,268,720 B) | Mach-O FAT | converter: lipo | 85.5 ms |
| dasd (Mach-O, 4,264,304 B) | Mach-O FAT | converter: lipo | 109.8 ms |
| perfpowermetricd (Mach-O, 150,752 B) | Mach-O FAT | converter: lipo | 85.4 ms |
| gcc hello-world fixture (ELF, 15,776 B) | ELF64 | compiler: GCC((Ubuntu 13.3.0-6ubuntu2~24.04.1) 13.3.0); library: GLIBC(2.34) | 90.1 ms |
| UPX-packed copy of the same fixture (6,072 B) | ELF64 | packer: UPX(5.30)[NRV, best] | 88.5 ms |
| Ghidra `llio_amd64.dll` (PE, 64,000 B) | PE64 | linker: Microsoft Linker(9.00.21022); compiler: Microsoft Visual C/C++(15.00.21022)[C] | 168.9 ms |
| plain text fixture (29 B) | Binary | format: Plain text[LF] | 366.1 ms |
| truncated ELF fixture (first 100 B of /bin/ls) | ELF64 | Unknown: Unknown | 85.9 ms |
| empty fixture (0 B) | Binary | format: Empty file | 350.2 ms |

## Behavior rules the spec takes from the observations

1. **Format first, always answered.** Even a truncated ELF is named ELF64;
   even an empty file gets a format answer (`Empty file`). There is no
   input in the corpus for which DIE answered nothing.
2. **Compiler/linker claims ride on evidence inside the file.** The exact
   GCC version string comes from the ELF `.comment` section; the MSVC
   linker/compiler versions from PE build metadata. Where the file carries
   no such evidence (the Mach-O system daemons carry no compiler strings —
   verified by direct string scan), DIE claims no compiler: only the fat
   container itself is named (`Converter: lipo`).
3. **A packer claim replaces the compiler claim.** The UPX-packed fixture
   is reported as packed, with packer name + version + compression info —
   DIE does not also claim the GCC that built the original. Packed is an
   intake verdict of its own.
4. **Library versions are detections too** (GLIBC 2.9 / 2.34 — the newest
   `GLIBC_x.y` version stamp the binary requires).
5. **Latency is process-shaped, not size-shaped.** ~85–170 ms for every
   binary regardless of size (the 11 MB ELF costs 147 ms, the 6 KB packed
   fixture 89 ms); unknown/text inputs cost *more* (~350–366 ms) because
   the scan runs the full database before concluding. The capability's
   user-visible latency budget is therefore "about a tenth of a second,
   dominated by engine start-up" — a native in-process engine should beat
   it by an order of magnitude, and the QA step measures whether it does.
6. **Determinism.** Repeated runs over the same file produced identical
   JSON (the 3 timed runs were output-identical; only timing varied).

## Out of the observed scope (stated, not assumed)

- DIE's deep / heuristic / aggressive modes (opt-in flags) were not
  exercised and are not part of this spec.
- No PE packer, no .NET, no archive formats were in the corpus; the spec
  makes no claim about them. The remake's signature scope (Step 4) is the
  corpus formats — ELF, PE, Mach-O — plus UPX.
- GUI behavior was not observed; this spec covers the identification
  result, not any presentation of it.
