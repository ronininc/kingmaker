# BAKE REPORT — Kingmaker Mac update package v3, cut from `light-runtime-v2`

Baked 2026-10-28 on the VM from `~/workspace/kingmaker-4.4/work/merged-tree`, branch `light-runtime-v2`,
HEAD `7fc1771c125779685071640a8007e6a8d1d413cb` (verified by `git rev-parse HEAD` before the bake;
`git branch --show-current` = `light-runtime-v2`). Bake tooling: the tree's own
`scripts/build-payload.mjs` (`lib/payload.mjs`: `payloadFiles` / `buildManifest` / `checkPayload`),
which stages PAYLOAD_PARTS, seals the armor part (`lib/armor-bundle-build.mjs`, commit dff5780),
writes `payload.json` over the transformed stage, tars, and self-proves (unpack → deep check →
`kingmaker version`) before it will hand the tar on. Nothing committed, published, uploaded, or pushed.
BUILD-LOG.md / FIX-PLOT.md untouched (another lane's uncommitted edits, exactly as found).

## The package

- **`kingmaker-payload.zip`** (this folder) — sha256 `f0ff38dca0bf7873de840b5a12cb01c3116e614ca51c59c6c3da8ba3ea2c4fda`, **16,598,168 bytes**.
  Layout verified entry-by-entry: all 299 entries (263 files + 36 directories) sit under
  `kingmaker-payload/sol-ghost/` and nothing sits anywhere else, so extraction in `~/Downloads` yields
  `~/Downloads/kingmaker-payload/sol-ghost` — the shape LIGHT-RUNTIME-V2-REPORT §7 expects.
  The zip stores both `bin/` entries at `-rwxr-xr-x` (755).
- Intermediate tar: `bake/kingmaker-payload.tar` — sha256 `26c7061ac6eb9b6096d570f574b7035e2144cede9634689ea15c45914d1190e7`, 56,350,720 bytes
  (v2 bake tar: 35,399,680 bytes; the growth is the voice seat's vendored runtimes — onnxruntime-web
  wasm ×2 + jsep variants, transformers.js, kokoro.web.js — plus the sealed armor bundle).

## What changed vs the v2 package (payload.json 384 → 262)

- **Version stamp: `4.4.0`** — an update package for the installed 4.4.0, not a release (same
  discipline as the v2 bake; `buildManifest` reads the tree's `package.json`).
- **Manifest delta: +17 added, −139 removed, 8 changed.**
  - Added — the armor seal machinery (`lib/armor-bundle.mjs`, `lib/armor-bundle-build.mjs`,
    `lib/armor-bundle-pin.mjs`), the sealed armor bundle itself
    (`scripture-armor/armor-bundle.scripture`, `scripture-armor/armor-bundle.key.scripture`),
    the wall failure registry (`light-runtime/failures.mjs`), and the voice build
    (`light-runtime/voice-artifact.mjs`, `light-runtime/voice/voice.mjs`, and 10 vendored
    voice files under `light-runtime/voice/vendor/` — kokoro, ort, transformers + licenses).
  - Removed — **all 139 under `scripture-armor/`**: the entire plaintext armor tree the v2 bake
    shipped (armor sources incl. `vaultd.mjs` / `cell.mjs` / `airlock.mjs`, docs, harness, tests,
    dns-profiles). The payload armor part is now exactly 5 files: the sealed bundle, the sealed
    key escrow, and the 3 generated loader shims (`armor.mjs`, `refit-net.mjs`, `scan.mjs`) —
    the dff5780 sealed shape, confirmed entry-by-entry against the produced tar.
  - Changed — `light-runtime/ask.mjs`, `light-runtime/server.mjs`, `light-runtime/index.html`
    (turn fix 5573a4e + failure registry c629243 + voice 7fc1771), `lib/payload.mjs`,
    `THIRD_PARTY_NOTICES.md`, and the 3 armor shims.
- **Exclusions: none required this bake.** The v2 bake had to move 14 generated
  `scripture-armor/test/fixtures-cell/*.scripture` battery seals out of the working tree; this
  time a pre-bake sweep found **zero** `*.scripture` files anywhere under the PAYLOAD_PARTS
  directories (fixtures-cell holds only `.mjs` sources; the 4 generated seals under
  `test/fixtures-f06/` sit outside every payload part and were never swept). The only
  `*.scripture` files in the payload are the two intentional sealed bundle files above.

## Verification — all against the ZIP, extracted fresh into a clean scratch dir with a clean HOME

(a) **checkPayload deep** (the baked tree's own `lib/payload.mjs`, run over the zip-extracted tree):
`{"ok":true,"missing":[],"changed":[],"checked":262,"listed":true,"version":"4.4.0"}` — zero missing,
zero changed.

(b) **Exec bits**: `stat` on the zip-extracted tree — `755 bin/kingmaker`, `755 bin/sol-ghost`;
`test -x` passes for both. (The bake tooling's 0755 normalization from 0a1c1d4 is what put them there.)

(c) **`kingmaker version` + `kingmaker light`**: with `HOME` pointed at the clean scratch home, the
extracted tree's `lib/kingmaker.mjs version` printed `4.4.0`, and its own `bin/kingmaker light`
served **HTTP 200 on the first poll (1 s)** at http://127.0.0.1:8931/ — body 34,939 bytes,
title "Kingmaker — Light Runtime" (v2 bake: 25,512 bytes; the growth is the voice UI). The test
server was stopped afterwards and the port verified closed. (The bake's internal `provePayload`
had already unpacked the tar, deep-checked it, and run `kingmaker version` == 4.4.0 before
packaging — the bake printed `263 files` = 262 manifest files + `payload.json`.)

(d) **Light suites against the baked tree**: the three suite files (`test/light-runtime.test.mjs`,
`test/light-runtime-v2.test.mjs`, `test/light-voice.test.mjs`) were copied into a harness copy of
the zip-extracted tree and run with `node --test`: **37 tests, 37 pass, 0 fail** — the v2 bake's
28/28 plus the voice build's 9/9, reproduced on the baked bytes.
Harness accommodation, stated plainly (same as the v2 bake): a single wiring test reads the
checkout's `scripts/light-runtime-server.mjs`, which is not a payload part and so is not in the
bake; that file was supplied to the harness copy. With it supplied, no test failed. Every
payload-resident file the suites exercise is byte-identical to the manifest, per (a).

## Differences from the v2 bake

1. **The armor ships sealed.** First bake where the payload carries no readable armor source:
   139 plaintext armor files out, a 5-file sealed part in (bundle + key escrow + 3 shims).
2. **The voice seat rides along** — code only, per the voice build's design: the 132 MB model
   store remains a device-side drop-in, not payload; nothing about the Mac install changes.
3. File count drops 384 → 262 while the tar grows 35.4 MB → 56.4 MB: fewer, bigger files
   (sealed bundle + wasm runtimes replace many small sources).
