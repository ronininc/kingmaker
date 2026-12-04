# Kingmaker 4.5.2 Linux Archive — Drive Pull-Back Report

Order: Robbie's pull-back (stage to Drive, pull back when staging completes, run the from-archive install test).
Staging folder: "Kingmaker 4.5.2 staging" (Drive id 1eIK3D4b37FSX-HMuppVpPV5P-ZiPG3mf)
Expected archive: 2,588,556,918 bytes
Expected sha256: 172853f9719b6597898967293c4758363fd0a2abe93449b1f7e9a4ba0529915c
Parts: part-00..03 @ 524,288,000 B each; part-04 @ 491,404,918 B

## Stream verification
**DONE-PROVEN — HASH MATCH** (attempt 3, completed 2026-11-15 ~03:36 MST)

Streamed sha256 over parts 00→04 in order: **172853f9719b6597898967293c4758363fd0a2abe93449b1f7e9a4ba0529915c** — byte-identical to the expected hash (staging receipt + staged .sha256 file). Every part downloaded at exactly its expected size (part-00..03 = 524,288,000 B; part-04 = 491,404,918 B; total 2,588,556,918 B), fed in order, deleted after feeding; the full archive was never assembled on disk. The Drive staging round-trip is byte-perfect: the staged parts are exactly the 4.5.2 Linux archive and pull back intact. Log: `pullback-scratch/verify3.log`; hash: `pullback-scratch/hash.out`.

Pre-checks:
- Drive connected (status ok).
- Folder listing confirms all 6 staged files with exact expected sizes: part-00..03 = 524,288,000 B each; part-04 = 491,404,918 B; .sha256 file = 65 B. Total parts = 2,588,556,918 B ✓.
- Staged .sha256 file content read back: `172853f9719b6597898967293c4758363fd0a2abe93449b1f7e9a4ba0529915c` — matches the expected hash from the staging receipt ✓.
- Method: one part on disk at a time (~524 MB peak), each part fed into a FIFO consumed by `sha256sum`, deleted before the next download. Script: `pullback-verify.sh`; log: `pullback-scratch/verify.log`.
- ATTEMPT 1 — ABORTED by a runtime restart (not a data failure): parts 00, 01, 02 downloaded at exact size, fed, deleted. Part-03 download was interrupted at 252,637,158 / 524,288,000 bytes on disk. The script's abort path closed the stream; the resulting prefix hash (parts 00–02 only) was fdb23c2ca3493cc3c7e98a66c3f6696ceb7144c9088463e07c0bf2a4d4cb4515 — a partial-stream value, NOT a verdict on the archive. A streaming hash cannot resume, so verification restarts from part-00 (attempt 2). The Drive folder was not touched.
- ATTEMPT 2 — ABORTED by a second runtime restart (~23 min into the run): parts 00, 01, 02 again fed at exact size; part-03 download interrupted at 354,885,802 / 524,288,000 bytes. The prefix hash over parts 00–02 came out **fdb23c2ca3493cc3c7e98a66c3f6696ceb7144c9088463e07c0bf2a4d4cb4515 — byte-identical to attempt 1's prefix hash**, so the first 1,572,864,000 bytes of the staged stream are confirmed consistent across two independent downloads. Still not a full-archive verdict (the printed digest includes padding; it cannot seed a resumed hash). Attempt 3 uses parallel part downloads to compress wall-clock inside the runtime window.

## Extraction + install test
**Extraction: WALL (EDQUOT) — died during the part-03 download, after parts 00–02 extracted completely clean.**
**Install test: NO VERDICT — not run; extraction never completed (per protocol it runs only on a complete extraction).**

Receipts (script `pullback-extract.sh`, log `pullback-scratch/extract.log`):
- Part-00 fed → tree 1,539,756,855 B. Part-01 fed → tree 2,083,553,473 B. Part-02 fed → tree **2,221,357,761 B, 24,336 entries, 21,639 files**. tar.err across all three parts: 2,685 lines, **every line a benign "Cannot change ownership to uid 0" warning** (extracting as non-root) — zero tar errors, zero quota errors from tar itself. Last files written: `engine/package.json`, `engine/lib/cli.mjs`, `engine/lib/ui-store-migration.mjs`.
- Part-03 download died at **521,592,832 / 524,288,000 bytes (99.5%)**: `echo: write error: Disk quota exceeded` — the VM write quota filled with the extracted tree (2,221,357,761 B) + the growing part file (521,592,832 B) coexisting (~2.74 GB of new data). Parts 03 and 04 were never fed; the gzip stream never completed.
- This is a quota wall, not an archive defect: leg 1 proved the staged archive byte-perfect, and the extraction consumed the first three parts flawlessly. The from-archive install test becomes a straight run whenever a filesystem with ~3.5 GB of writable headroom (above this VM's quota) is available.
- Cleanup: partial tree, part.bin, and FIFOs removed after measurement (they were also blocking all further writes — the first report edit failed EDQUOT until they were deleted); logs, scripts, staged.sha256, and hash.out kept. Drive folder untouched.

## Grades
- **Stream verification (Drive pull-back integrity): DONE-PROVEN.** Streamed sha256 = 172853f9719b6597898967293c4758363fd0a2abe93449b1f7e9a4ba0529915c, matching the staging receipt and the staged .sha256 file; all 5 parts at exact expected sizes; the 2.59 GB archive was never assembled on disk. (Attempts 1–2 were aborted by runtime restarts — not data failures; both independently produced the identical prefix hash fdb23c2c… over parts 00–02 before dying in part-03.)
- **Extraction from the pulled-back stream: WALL.** EDQUOT killed the part-03 download at 521,592,832/524,288,000 B with ~2.74 GB of new data coexisting (tree 2,221,357,761 B from parts 00–02, extracted with zero tar errors). Not retried, per orders.
- **From-archive install test: NO VERDICT.** Never ran — extraction did not complete. Blocked solely by the same VM write-quota wall; the archive itself is proven good.
