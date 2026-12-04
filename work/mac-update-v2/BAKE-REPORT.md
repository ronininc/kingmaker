# BAKE REPORT — Kingmaker Mac update package, cut from `light-runtime-v2`

Baked 2026-10-28 on the VM from `~/workspace/kingmaker-4.4/work/merged-tree`, branch `light-runtime-v2`
(the 5 v2 commits over c562712, plus one bake-tooling commit — below). Bake tooling: the tree's own
`scripts/build-payload.mjs` (`lib/payload.mjs`: `payloadFiles` / `buildManifest` / `checkPayload`),
which stages PAYLOAD_PARTS, writes `payload.json`, tars, and self-proves (unpack → deep check →
`kingmaker version`) before it will hand the tar on. Nothing published, uploaded, or pushed;
`work/release-parts-4.4` untouched.

## The package

- **`kingmaker-payload.zip`** (this folder) — sha256 `8a9c03793e7e2ddc27d42596a1aa0e3e610b48c141c90fef08699410c12b3411`, **13,903,036 bytes**.
  Layout verified entry-by-entry: all 439 entries (385 files) sit under `kingmaker-payload/sol-ghost/`
  and nothing sits anywhere else, so extraction in `~/Downloads` yields
  `~/Downloads/kingmaker-payload/sol-ghost` — the shape LIGHT-RUNTIME-V2-REPORT §7 expects.
- Intermediate tar: `bake/kingmaker-payload.tar` — sha256 `9063ff163926cf701166026bc52c453e931455a45fc39622947c145bf2609435`, 35,399,680 bytes
  (4.4 release tar: 26,163,200 bytes; the growth is the wllama wasm, 8,763,949 bytes).

## payload.json — regenerated over the v2 tree

- Schema identical to the 4.4 bake: `{schema: "kingmaker.payload/1", version, count, files: [{path, size, sha256]}`.
- **Version stamp: `4.4.0`.** `buildManifest` reads the version from the tree's `package.json`, which the
  v2 branch did not bump. That is the right stamp: this package is an *update to the installed 4.4.0* cut
  from the v2 branch, not a new numbered release, and the bake's self-proof pins the manifest version to
  the unpacked tree's own `kingmaker version` output — also 4.4.0. A different stamp would either lie
  about the tree or fail the proof.
- **File count: 377 → 384 (+7 added, 0 removed, 8 changed)** against the 4.4 release payload (2356f466…):
  - Added — the v2 light runtime: `light-runtime/ask.mjs`, `light-runtime/proposals.mjs`,
    `light-runtime/artifact.mjs`, `light-runtime/seat/seat.mjs`,
    `light-runtime/seat/vendor/wllama/index.js`, `light-runtime/seat/vendor/wllama/wasm/wllama.wasm`;
    plus `lib/systemone-server.mjs` (System One endpoint, from the branch's c562712 remainder base,
    which postdates the release bake).
  - Changed — v2 branch: `lib/cli.mjs`, `lib/mcp.mjs`, `light-runtime/index.html`,
    `light-runtime/server.mjs`. Remainder base: `scripture-armor/airlock.mjs`,
    `scripture-armor/vaultd.mjs`, `scripture-armor/test/run-tests-v2-cell.mjs`,
    `scripture-armor/test/run-tests-v2-scan.mjs`.
  - Excluded, per 4.4 discipline: the 14 generated `scripture-armor/test/fixtures-cell/*.scripture`
    battery seals (git-ignored outputs — `*.scripture` in `scripture-armor/.gitignore` — that the
    batteries regenerate on demand; the 4.4 bake excluded the same 14). A first bake attempt swept
    them in from the working tree (count 398); they were moved out of the tree (held at
    `/tmp/bakecheck/fixtures-hold/`, regenerable) and the bake re-cut before packaging.

## The exec-bit fix — in the bake, not by hand

The 2356f466 bake shipped `bin/kingmaker` and `bin/sol-ghost` at 0660 — the defect that killed the CLI
on Robbie's manual install. Root cause: git records both files 100644 and the checkout carries 0660, so
a copy-preserving stage ships them dead. Fix landed in the tooling: `buildPayload` now chmods the two
staged entries to **0755** after copying, before the manifest and tar are written (comment in the source
names the defect). Committed separately on the branch, as a bake-tooling change only:
`0a1c1d4 fix(bake): stage payload bin entries executable (0755)` — the only commit this bake made.

Confirmation at every layer: tar entries read `-rwxr-xr-x` for both bin files; the zip stores both at
mode 755; the files as extracted test executable (below).

## Verification — all against the ZIP, extracted fresh into a clean scratch dir with a clean HOME

(a) **checkPayload deep** (the baked tree's own `lib/payload.mjs`, run over the extracted tree):
`{"ok":true,"missing":[],"changed":[],"checked":384,"listed":true,"version":"4.4.0"}` — zero missing,
zero changed. A v2 tree under the old payload.json would have failed this (and exit-78'd on the Mac);
under its own regenerated list it is whole.

(b) **Exec bits**: `stat` on the extracted tree — `755 bin/kingmaker`, `755 bin/sol-ghost`; `test -x`
passes for both.

(c) **`kingmaker light` serves**: with `HOME` pointed at the clean scratch home, the extracted tree's
own `bin/kingmaker light` printed
`kingmaker light runtime: http://127.0.0.1:8931  (state dir: <clean HOME>/Library/Application Support/sol-ghost/light-runtime)`
and `curl http://127.0.0.1:8931/` returned **HTTP 200** on the first poll, body = the light runtime
page (25,512 bytes, title "Kingmaker — Light Runtime"). (The bake's internal `provePayload` had
already unpacked the tar, deep-checked it, and run `kingmaker version` == 4.4.0 before packaging.)

(d) **Light suites against the baked tree**: the two suite files (`test/light-runtime.test.mjs`,
`test/light-runtime-v2.test.mjs`) were copied into a harness copy of the extracted tree and run with
`node --test`: **28 tests, 28 pass, 0 fail** — the v2 build's 28/28 reproduced on the baked bytes.
One harness accommodation, stated plainly: a single wiring test reads the checkout's
`scripts/light-runtime-server.mjs`, which is not a payload part and so is not in the bake; without
that file supplied the run is 27/28 with that test's ENOENT the only failure. Every payload-resident
file the suites exercise is byte-identical to the manifest, per (a).

## Differences from the 4.4 bake discipline

1. Version not advanced — update package for the installed 4.4.0, not a release (see the stamp note).
2. Exec-bit normalization now lives in the bake tooling (0755 exactly), replacing both the defective
   0660 shipment and the hand/Mac-side chmod that repaired it — and improving on the earlier
   exec-fix tar, which carried 0770.
3. The payload now carries the in-tab engine seat: +8.76 MB of wllama wasm under
   `light-runtime/seat/vendor/` — the payload is no longer a 26 MB download (tar 35.4 MB, zip 13.9 MB).
4. The delta vs the release payload includes the remainder-base armor fixes (airlock/vaultd + two
   battery runners), because the branch stands on c562712 and the release bake predates it. Cut from
   the branch means cut with its base; nothing was cherry-picked in or out beyond the fixture
   exclusion in the manifest note above.
