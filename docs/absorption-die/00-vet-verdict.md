# Step 0 — Vet verdict: Detect It Easy (horsicq/Detect-It-Easy)

Date: 2026-10-29. Lane: Kingmaker (K Office R&D floor). Verdict: **ABSORB the
identification capability via clean-room remake** (this belt run). The DIE
program itself is not vendored; it runs locally only as the QA behavior oracle.

## License — from the LICENSE file, not the label

- The repo's `LICENSE` file is the full MIT License text, "Copyright (c)
  2012-2026 hors<horsicq@gmail.com>", permission grant unrestricted with the
  copyright/permission notice condition. Read first-hand from a fresh clone
  of `github.com/horsicq/Detect-It-Easy` (2026-10-29).
- GitHub's API license field independently reads `mit`, but per the vetting
  playbook the file governs, and the file is MIT. No dual license, no
  commercial rider, no copyleft anywhere in the grant.
- Consequence: studying observed behavior and even consulting signature data
  would be license-clean; this run still authors its signatures clean-room
  (see the behavior spec), and the one place DIE-derived knowledge informed a
  pattern (the UPX stub string, a publicly documented UPX artifact) is logged
  in the Tech Lead note with the MIT notice carried.

## Rejected-tools register

- Checked `~/workspace/discord-scout/register/rejected-tools.json` first:
  `entries` is empty. DIE is not on the register; no name/alias collision.

## Claims vs the repo's own code

- README claim: "cross-platform tool for file identification and static
  inspection" combining "native format parsers" with a "DiE-JS analysis
  layer" of signature scripts. The repo bears this out: `db/` holds
  per-format signature scripts (`.sg`) — PE alone carries `_PE.0.sg`,
  `_Microsoft.6.sg`, `__GenericHeuristicAnalysis_By_DosX.7.sg`, etc. — and
  the format list in `db/` (PE, ELF, Mach-O, APK, Archive, …) matches the
  marketing list. The identification capability this belt absorbs is the
  signature-scan core of that design.
- The heuristic engine the README headlines (`(Heur)` findings) is **off by
  default**: `diec --help` shows deep/heuristic/aggressive scanning as
  opt-in flags (`-d`, `-u`, `-g`). All behavior observed in Step 1 is the
  default signature scan — the capability in scope.
- Repo activity: default branch `master`, pushed 2026-10-29 (the day of
  this vet); 11,829 stars (API, 2026-10-29). Maintained, not abandonware.
- Oracle provenance: DIE-engine release 3.21 (`horsicq/DIE-engine`), the
  portable Ubuntu build, run locally with an ICU 66 library shim — behavior
  observation only; nothing of DIE ships in the remake.

## Defaults scan (buff notes)

- diec reads local files only; across all observation runs it made no
  network access and wrote nothing outside stdout. No telemetry surface was
  found in the CLI.
- Defaults needing no buff for the remake because the remake is a new
  engine, not a wrapper: the remake takes no flags that widen scope (no
  deep/heuristic modes in scope), reads one named local file, and never
  executes the target.

## How much was read

The LICENSE file in full; the README's capability and heuristic sections;
the `db/` tree listing and PE sub-listing; `diec --help` in full; observed
behavior over the 10-file corpus (Step 1). DIE's C++ source and its `.sg`
signature scripts were **not** read for the remake's signatures (clean-room);
the scripts' existence and naming were noted as architecture evidence only.

**Gate: PASS.** Proceed to the belt.
