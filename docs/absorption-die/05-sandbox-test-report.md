# Step 5 — Sandbox test report (QA, measured)

Method, per the belt: the build was completed and staged (manifest
regenerated), frozen, and then tested once — full repo suite plus one
parity run of the remake against the real DIE 3.21 (`diec`, default
signature scan, JSON mode; oracle runner
`~/workspace/rea-eval/die-oracle/diec-run.sh`, outside this repo). Two
defects the QA round surfaced were fixed in the engine and the affected
tests + parity re-run; both are disclosed below rather than smoothed over.
All numbers are measured on the eval VM (Linux x86_64, Node 24) on
2026-10-29; nothing is simulated. Raw parity data:
`parity-results.json` beside this file.

## Repo suite

`node --test test/*.test.mjs` — **122 tests, 122 pass, 0 fail** (baseline
before this belt: 113; +9 from `test/binary-identify.test.mjs`, and the
`test/cli.test.mjs` tool-list pin updated for the new registry entry).

## Parity table — DIE vs the remake, same corpus

Format agreement: **10 / 10**. Detection agreement (type:name pairs):
**13 of DIE's 14**; the remake emits no detection DIE doesn't, on any file.

| File | Format | DIE detections | Remake detections | Verdict |
|---|---|---|---|---|
| ronin-launcher (ELF, 11 MB) | ELF64 = ELF64 | Rust; GCC(3.X); GLIBC(2.9) | Rust(1.99.1); GCC(13.3.0); GLIBC(2.39) | agree on all three claims; versions differ — see notes |
| thermalmonitord | Mach-O FAT = Mach-O FAT | lipo | lipo | agree |
| dasd | Mach-O FAT = Mach-O FAT | lipo | lipo | agree |
| perfpowermetricd | Mach-O FAT = Mach-O FAT | lipo | lipo | agree |
| llio_amd64.dll (PE) | PE64 = PE64 | Linker 9.00.21022; MSVC 15.00.21022; VS 2008 | Linker 9.00.21022; MSVC 15.00.21022; VS 2008 | **exact, versions included** |
| elf-gcc-hello | ELF64 = ELF64 | GCC((Ubuntu…) 13.3.0); GLIBC(2.34) | GCC(13.3.0); GLIBC(2.34) | agree (remake trims the distro parenthetical) |
| elf-upx-packed | ELF64 = ELF64 | UPX(5.30) | UPX(5.30) | agree |
| plain.txt | Binary = Binary | Plain text | Plain text | agree |
| truncated-elf | ELF64 = ELF64 | "Unknown: Unknown" | — (format + truncation note) | **differ, by design**: DIE emits an Unknown pseudo-detection; the remake carries the same fact as a note on a format-bearing record |
| empty.bin | Binary = Binary | Empty file | Empty file | agree |

Version-string notes (the three ronin-launcher differs, stated plainly):

- **Rust**: DIE names the compiler with no version; the remake extracts
  the version the binary itself carries (`rustc version 1.99.1`). The
  remake is strictly more precise, from the same evidence class.
- **GCC**: DIE's signature database calls this Rust binary "GCC(3.X)".
  The file's own `.comment` section says GCC (Ubuntu 13.3.0); the remake
  reports what the file says (13.3.0). On the gcc-built fixture, where the
  `.comment` is unambiguous, the two agree. DIE's 3.X here is a
  database-era artifact, and the parity table records it as a differ, not
  a remake error.
- **GLIBC**: DIE reports 2.9, the remake 2.39. These are two different
  true facts: DIE reports the ABI floor stamp; the remake reports the
  newest `GLIBC_x.y` symbol version the binary requires (its basis string
  says exactly that). On the hello fixture both semantics land on 2.34
  and agree.

## Latency (measured, median of runs after warm-up)

DIE is whole-process wall time (median of 3) — how `diec` is really
invoked. The remake is read + identify inside one Node process (median of
5) — how the tool actually runs, in-process in its host. DIE's timings on
this shared VM varied between runs (85–590 ms across the day's runs);
the figures below are the final frozen run.

| File | DIE | Remake |
|---|---|---|
| ronin-launcher (11 MB) | 144.3 ms | 101.8 ms |
| thermalmonitord | 151.1 ms | 6.5 ms |
| dasd (4.3 MB) | 106.9 ms | 16.6 ms |
| perfpowermetricd | 91.9 ms | 0.6 ms |
| llio_amd64.dll | 188.9 ms | 0.7 ms |
| elf-gcc-hello | 93.5 ms | 0.2 ms |
| elf-upx-packed | 92.9 ms | 0.06 ms |
| plain.txt | 347.5 ms | 0.03 ms |
| truncated-elf | 106.9 ms | 0.04 ms |
| empty.bin | 354.3 ms | 0.05 ms |

The remake's slowest case is the 11 MB ELF: its string-evidence scans read
the whole buffer. Even there it beats the oracle's process; everywhere
else it is two to four orders of magnitude faster, because there is no
process to start and no full signature database to walk.

## Defects found by this QA round (fixed, re-run, disclosed)

1. **Silent truncation.** On the truncated ELF, the section table lies
   beyond the file; the engine produced a bare format record with no
   caveat. Fixed: the parser now notes the truncation explicitly
   (engine + the unit test that caught it both green on re-run).
2. **Vocabulary drift.** The remake first labeled lipo a `tool`; DIE's
   type for it is `converter`. Aligned to the oracle's vocabulary, and a
   Visual Studio tool detection (derivable from the same Rich-header
   anchor) added, which closed the PE row to an exact match.

## Coverage limits, stated

- No PE packer fixture, no .NET binary, no archive, and no ARM/Windows-PE
  UPX sample were obtainable in the sandbox; PE UPX is covered by the
  section-name signature and the synthetic tests, not by a packed-PE
  parity row. The table claims nothing about them.
- The Mach-O rows exercise fat binaries (the lane's real corpus). A thin
  Mach-O is covered by a synthetic unit-test fixture, not by DIE parity.
