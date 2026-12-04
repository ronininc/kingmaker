# KINGMAKER REMAINDER — report

Robbie's order 2026-10-28 04:04 MST. Four remainder items from the light-UI
build's open stack, worked silently, each closed with tests + its own commit.
Baselines of record: root 28/28 · armor core 53/53 · phase4 68/68 · estate
27/27 · v4-pq 22/22 · gemini-fix 23/23 · cell 89/94 · scan 78 pass / 3 fail /
4 deferred · airlock 54/61.

**Bottom line: all four items fixed and proven. No regressions anywhere.**

---

## Item 1 — AIRLOCK 54/61 → 61/61. FIXED. Commit `1a4b992`.

**Root cause (proven, not inferred).** The daemon spawns the airlock child
with a deliberately stripped environment — `env: { PATH, HOME: <session dir> }`
(`vaultd.mjs`, `openAirlockSession`). `airlock.mjs` called
`scanFile(stagedPath, { storeDir })` with **no policy**, and the session
`policy.json` / `config.json` scan block the daemon writes were never loaded
for scanning. With no policy, `scan.mjs` discovery falls to env vars
(stripped) and `os.homedir()/workspace/tools` — and `os.homedir()` follows
`$HOME`, i.e. the session dir. Every engine candidate is therefore null in
the chamber → `GHIDRA_NOT_FOUND` throws in ~0.1 s. The scan error became the
item's disposition, the bytes were dropped with violation
`airlock-protocol`, no `quarantine-request` was ever sent, and the session
later closed `peer-gone` — the exact failure shape on record. Standalone,
the same scan (real HOME, real env) finds the engines under
`~/workspace/tools` and completes in ~34 s.

Mechanical proof, run before the fix:

```
daemon-side (real env):    findGhidra → /home/hatch/workspace/tools/ghidra_12.2_PUBLIC
                           findJdk    → /home/hatch/workspace/tools/jdk25
child env, no policy:      findGhidra → null      findJdk → null
child env + session policy carrying the resolved pins:
                           findGhidra → ghidra_12.2_PUBLIC   findJdk → jdk25
```

**The fix** (two files, semantics preserved):
- `scripture-armor/vaultd.mjs` — the daemon resolves the engine homes
  daemon-side (`policy.scan` pin ?? `findGhidra(policy)` / `findJdk(policy)`)
  and writes the RESOLVED paths into the session `config.json` scan block
  and the scan-only `policy.json`. A set-but-wrong operator pin is copied
  verbatim and still fails closed in the child; an unresolvable engine
  stays null and the child's scan fails closed as before.
- `scripture-armor/airlock.mjs` — loads the session policy once
  (`loadPolicy(SDIR)`) and passes it to both `scanFile` call sites.

**Proof:** airlock battery 54/61 → **61/61**, case [4] all 8 checks green
(critical crossing recorded with the scan reason class, custody bytes
QUARANTINED, sealed package under `quarantine/`, session closed on first
strike, beacon testified). Evidence note: one runtime completion
notification for the first post-fix run claimed 59/61 in a stdout tail
whose shape never matched the command that ran; every actual artifact —
the run's redirected log file, the process record, a second delivery of
the same session, and the final verification chain's re-run — reads
61/61. The 59/61 figure has no artifact behind it and is recorded here
only so the discrepancy is on the record.

## Item 2 — CELL 89/94 → 94/94 (and scan's identical 3 failures). FIXED. Commit `495eed4`.

**Root cause.** `run-tests-v2-cell.mjs` and `run-tests-v2-scan.mjs` both
computed `V1 = <tree>/scripture-armor-standalone` — a sibling the merged
tree does not carry. The v1 tree is a separate checkout (the VM's running
v1.0.0 tree at `~/workspace/scripture-armor-standalone`), not a payload
part, so importing/vendoring it into the tree would change the layout
that ships (and importing the OS suite was already ruled a migration act
in F-06). Every v1 interop check died `MODULE_NOT_FOUND` before it began.

**The fix** — test-runner path resolution only; shipped layout untouched,
nothing imported. `V1` now resolves in the same order `scan.mjs` uses for
its platform seam: `SCRIPTURE_ARMOR_V1_HOME` env pin → the historical
in-tree sibling → the dev sandbox's `~/workspace/scripture-armor-standalone`.
Where nothing resolves, the historical sibling path (and its exact
historical failure mode) is kept.

**Proof:** cell battery 89/94 → **94/94**; scan battery's 3 v1 failures
cleared with it (final counts in the table below).

## Item 3 — SYSTEM ONE WIRING (F-07). BUILT + PINNED. Commit `38e7c16`.

The reflex layer was wired-but-inert: `DecisionRouter` POSTs
`{baseUrl}/v1/systemone`, no in-tree server implemented the route, every
`decide()` transport-failed, and the layer lived on its reasoning
fallback. Built per the "build" option of F-07 D1:

- **`lib/systemone-server.mjs`** (new) — `POST /v1/systemone` per the
  router contract, as an adapter in front of Ollama: one batched,
  JSON-schema-constrained `/api/generate` call to the SAME registered
  decision model the router names (tev1/laya/… — the registry gate is
  enforced server-side too), its probability map translated back,
  clamped to each question's declared answer space, normalized to sum 1,
  unparseable answers omitted per-question (read by the router as a
  per-question transport failure, never an invented verdict). Score
  questions ride the rating under the `score` key (convention documented
  in the module). 64-question cap, 1 MB body cap, `/health` route.
- **Failure posture is the contract:** model absent from Ollama or
  Ollama unreachable → **503**, so the router transport-fails and the
  layer falls back to reasoning exactly as before this build.
- **`lib/cli.mjs`** — opt-in wiring: default behavior byte-for-byte
  unchanged (router talks to Ollama directly). With
  `KINGMAKER_SYSTEMONE=local` the console starts the adapter on a
  loopback port (default 11435, `KINGMAKER_SYSTEMONE_PORT` overrides)
  and points the router at it; if the adapter cannot start, calls
  transport-fail into the same fallback.

**Proof:** new `test/systemone-endpoint.test.mjs`, 8/8 — in-shape answers
over a real loopback HTTP server with a fake Ollama behind it; the real
`DecisionRouter` over the real endpoint auto-proceeds on a confident
verdict; fallback intact both ways (model absent, Ollama down) through
the real `ReflexLayer`; validation gates; parse robustness; route
resolution. Root suite 28/28 → **36/36**. Tree + tests only — nothing
ships tonight; whether the gate defaults on is Robbie's call, as is the
rest of F-07's D1 detail.

## Item 4 — NPM SHIM DARWIN LANE (F-12/F-15 B3). BUILT + PROVEN. No commit — see below.

`~/workspace/npm-packages/kingmaker/bin/install.mjs` refused macOS with
exit 3. It no longer does:

- **Platform map:** win32 → `windows`, **darwin → `macos`**, else
  `linux` (`unitKeyFor`, exported). A release with no unit for the
  platform fails closed with exit 3 before any download — the old
  refusal's semantics, now applied uniformly.
- **Darwin lane:** install root stays the shim's long-standing
  `~/.local/share/kingmaker-engine` (the path the Mac purge lists). The
  install step is the payload's own POSIX `install.sh` run as
  `/bin/sh install.sh --yes` from the extracted unit root (the
  unattended product flow: link the CLI, install the pieces it names).
  Hash verification is the existing machinery, unchanged in spirit and
  in code path: every part sha256, the reassembled unit sha256, and on
  updates each changed file's sha256 before and after it lands.
- **Two latent defects fixed on the way** (both pre-date the darwin
  lane and would have bitten it first): (a) the diff lane extracted a
  file's archive slice and looked for it at the manifest path, but the
  4.4 unit wraps the tree in a single root folder — slices now resolve
  the unit root the same way the fresh lane does; (b) install state
  recorded every unit's files, which would make a later diff treat
  other platforms' paths as removals — state now records only the
  installed unit's files.
- **Seams (documented in the file header):** `KINGMAKER_PLATFORM`
  (exercise any lane on any host), `KINGMAKER_RELEASE_DIR` (a local
  release-layout directory instead of GitHub; parts read through it
  still pass the same sha256 gate), `KINGMAKER_HOME` (state dir), and
  `install --dry-run` (resolve → download → unit hash → extract →
  verify EVERY file of the unit against the manifest → stop before the
  installer runs and before any state is written).

**Proof:** the scaffold's new battery (`npm test` in
`~/workspace/npm-packages/kingmaker/`), 4/4:
- platform mapping + darwin step shape (pure);
- **darwin dry run against the REAL 4.4.0 release parts** in
  `~/workspace/kingmaker-4.4/work/release-parts-4.4/` — macos unit
  resolved, unit sha256 (the payload of record `2356f466…`) verified,
  **all 377 manifest file hashes verified**, would-run step printed as
  `/bin/sh …/install.sh --yes`, no install state written;
- linux lane against the same manifest exits 3 (the 4.4.0 release
  carries no linux unit — fail-closed, correct);
- synthetic two-unit release dry-runs clean on both lanes, and a
  one-byte-tampered part fails the hash gate.

**No commit:** `~/workspace/npm-packages/kingmaker/` is not a git
repository (nor is any parent directory up to the filesystem boundary),
so there is nothing to commit into. The changed files on disk:
`bin/install.mjs`, `package.json` (test script only; version untouched),
`test/install.test.mjs` (new). Nothing was published to npm or GitHub —
publishing remains Robbie's act, as does the GitHub release the shim
resolves against (without it the Mac morning flow in
MAC-FRESH-INSTALL.md still has its stated publish gap).

---

## Final test table (verification runs after all commits)

| Suite | Baseline | Final | Delta |
|---|---|---|---|
| Root (`npm test`) | 28/28 | **36/36** | +8 new (System One endpoint), 0 regressions |
| Armor core | 53/53 | **53/53** | — |
| Scan | 78 pass / 3 fail / 4 deferred | **83 pass / 0 fail / 4 deferred** | 3 v1 failures → 0 (the v1 block's checks all count and pass now) |
| Phase 4 | 68/68 | **68/68** | — |
| Cell | 89/94 | **94/94** | 5 v1 failures → 0 |
| Airlock | 54/61 | **61/61** | 7 case-4 failures → 0 |
| Estate | 27/27 | **27/27** | — |
| v4-pq | 22/22 | **22/22** | — |
| Gemini-fix | 23/23 | **23/23** | — |
| npm shim (`npm test`) | no battery existed | **4/4** | new battery |

Verification runs, after all commits: root suite standalone (36/36),
then the full `npm run test:armor
...[truncated 851 chars]

## Commits (branch `k-office-slice2`)

- `1a4b992` — Item 1: airlock case-4 root cause (vaultd.mjs, airlock.mjs)
- `495eed4` — Item 2: v1 sibling-path resolution (cell + scan runners)
- `38e7c16` — Item 3: System One endpoint (systemone-server.mjs, cli.mjs, test)
- Item 4: no repo at the scaffold — files on disk, listed above.
- This report: committed with the report itself.

## What still needs Robbie's hands (nothing blocking)

- Item 3's remaining F-07 calls (whether `KINGMAKER_SYSTEMONE=local`
  becomes the shipped default; the rest of OD-D1–D6) — the endpoint is
  built and pinned; the default is deliberately unchanged.
- Item 4's publish acts (GitHub release from the refreshed parts + npm
  publish) — unchanged from MAC-FRESH-INSTALL.md's stated gaps.
- Whether `~/workspace/npm-packages/` should become a git repo — it
  currently is not one, so shim work there cannot be committed.
