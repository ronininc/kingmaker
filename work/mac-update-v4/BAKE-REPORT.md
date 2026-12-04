# BAKE REPORT — Kingmaker Mac update package v4, cut from `light-runtime-v2`

Baked 2026-10-28 on the VM from `~/workspace/kingmaker-4.4/work/merged-tree`, branch
`light-runtime-v2`, HEAD `afc6c791e6943430d06e03c64c2367e425433373` (verified by
`git rev-parse HEAD` before the bake). Nothing published or pushed; the payload zip was
uploaded to Muse storage for Robbie's install paste (link below). BUILD-LOG.md /
FIX-PLOT.md untouched (another lane's uncommitted edits, exactly as found).

## ⚠ HEADLINE — THE DAEMON FIX IS **NOT** IN THIS PACKAGE. THE SOLOMON-RUNTIME COULD NOT BE BUILT FROM THIS TREE.

This job's purpose was delivering the governed-turn daemon fix (commit `d2fdb9f`: the bounded
embed clearance in `sovereign-knowledge-base.ts`, the deferral-log dedupe in
`voice-window-load-gate.ts`, the turn-timing naming in `governed-conversation-service.ts` —
all under `solomon/server/src/runtime/`). Those files ship on the Mac only inside
`Kingmaker.app/Contents/Resources/solomon-runtime/`, the electron-builder extraResource staged
from `solomon/desktop/build/runtime`.

**That staging cannot be produced from this merged tree.** The documented route is
`solomon/desktop/build-desktop-assets.mjs` (invoked by the full Solomon repo's
`scripts/build-desktop.mjs`, `npm run build:desktop`), which bundles
`server/dist/server/src/index.js` with esbuild into `desktop/build/runtime`. From this tree it
cannot even start — every one of these inputs is absent, verified first-hand:

- `solomon/scripts/solomon-extension-version-guard.mjs` — a **top-level import** of
  `build-desktop-assets.mjs`; the file (and the whole `solomon/scripts/` directory) does not
  exist in this tree, so the builder module fails to load at all.
- `solomon/app/` — **stripped by design**: `solomon-strip.json` (tree root) records that the
  import removes `app/` ("the React UI"), `desktop/main.mjs`, `desktop/preload.mjs`, etc.
  `build-desktop-assets.mjs` hard-asserts (`assertExists`) the built app dist
  (`app/dist`) and the brand config (`app/src/lib/brand-config.json`). Both absent.
- `solomon/solomon-build.json` — the deterministic build stamp the builder reads. Absent.
- `solomon/server/node_modules/` and `solomon/server/dist/` — absent: the server TypeScript
  has never been installed or compiled in this tree (the builder also asserts the pdfkit data
  files inside `server/node_modules`).

The runtime in Robbie's app (dir created 2026-10-23, last modified 2026-10-27) was built from
the **full Solomon (TSS) repo**, which is not on this VM's merged tree. Producing a fresh
`solomon-runtime` requires that full repo — its `app/`, `scripts/`, build stamp, and an
`npm install` + TypeScript build of `server/` — i.e. the full desktop build chain, not this
payload tree. Per the job's standing order, **no substitute runtime was improvised**: the
three fixed `.ts` files were NOT hand-copied anywhere, and no `solomon-runtime.zip` exists.

**Consequence, stated plainly:** installing the payload below updates the pane (sol-ghost)
only. The 120 s stall's daemon-side root (the unbounded batch-lane embed wait inside the
daemon) remains exactly as it is on the Mac until a runtime is staged from the full Solomon
repo and swapped into `Contents/Resources/solomon-runtime`. What the payload DOES carry is
the pane-side half of d2fdb9f (ask cards reconcile from the engine turn feed, so a turn that
completes server-side at ~123 s no longer presents as a timeout failure on its card) plus the
failure-registry seam fix below.

## What WAS delivered

### 1. Failure-registry seam fix — commit `afc6c79` on `light-runtime-v2`

The wall's failure registry (`light-runtime/failures.mjs`) classified turns from bar.log's
spoken outcome line, so tonight's 20:23 turn — bar session timed out at 90 s, engine feed
said answered at ~123 s — would still list as FAILED even though its ask card (d2fdb9f)
reconciles to answered. Worse, reconciling moved the ask OUT of the registry's exclusion
list (server.mjs excluded only failed/held ask views), re-exposing the transcript turn.

Fix: `GET /failures` now hands feed-settled asks (`view.diagnostics.settledBy`, set exactly
when the turn feed's outcome settled the card) to the registry as `answered` records;
`listFailures` suppresses a matching **failed** transcript turn (same normalised text,
inside the ask's own window — the existing `isKnownTurn` match). Conservative by
construction: held and unanswered turns are never suppressed by an answered record, and a
turn with no live ask record still registers from the transcript alone.
Files: `light-runtime/failures.mjs`, `light-runtime/server.mjs`, `test/light-failures.test.mjs`.
Suites: `test/light-failures.test.mjs` 12/12 (3 new tests); **full root suite 94/94**
(baseline 91/91 + 3).

### 2. Payload v4 — `kingmaker-payload.zip`

- sha256 `f7269f2747bc21b171e361683f74430bd1500d3354fc2b6bbda8bf677425f849`, **16,584,080 bytes**.
- Upload (Muse storage, expires **2026-10-31T04:33:13Z**):
  https://muse.ai/files/1356191610908920/3765888873568798/016nouzks86f76njlqv4jixu/kingmaker-payload.zip
- Intermediate tar: `bake/kingmaker-payload.tar` — sha256
  `be7acd462dca482e7f13576c3adacd0799171508aa028fd057f7f00368eb8e57`, 56,360,960 bytes.
- Layout: 299 zip entries (263 files + 36 directories), every entry under
  `kingmaker-payload/sol-ghost/`; both `bin/` entries stored `-rwxr-xr-x` (100755).
- Manifest: **262 files**, version stamp **4.4.0** (an update package, not a release).
- Delta vs the v3 package (manifest 262 → 262; no adds, no removals), changed exactly:
  `light-runtime/ask.mjs` (d2fdb9f pane reconciliation), `light-runtime/failures.mjs` +
  `light-runtime/server.mjs` (afc6c79 seam fix), and the per-bake reseal
  (`scripture-armor/armor-bundle.scripture`, `scripture-armor/armor-bundle.key.scripture`,
  `lib/armor-bundle-pin.mjs`). The payload armor part remains the 5-file sealed shape.
- Pre-bake sweep: zero stray `*.scripture` files under any PAYLOAD_PARTS directory; no
  exclusions required.

### Verification — all against the ZIP, extracted fresh into a clean scratch dir with a clean HOME

(a) **checkPayload deep** (the baked tree's own `lib/payload.mjs` over the zip-extracted tree):
`{"ok":true,"missing":[],"changed":[],"checked":262,"listed":true,"version":"4.4.0"}`.
(The bake's own `provePayload` had already unpacked the tar, deep-checked it, and run
`kingmaker version` before packaging — bake printed `263 files` = 262 manifest + `payload.json`.)

(b) **Exec bits**: `test -x` passes for both bins on the extracted tree; zip stores both at 100755.

(c) **`kingmaker version`** on the extracted tree: `4.4.0`. **`kingmaker light`** served
**HTTP 200 on the first poll (1 s)** at http://127.0.0.1:8931/ — body 34,939 bytes,
`<title>Kingmaker — Light Runtime</title>` (byte count identical
to v3 — `index.html` is unchanged in this bake; the design pass is not included). Server
stopped afterwards, port verified closed.

(d) **Light suites against the baked tree**: `test/light-runtime.test.mjs`,
`test/light-runtime-v2.test.mjs`, `test/light-voice.test.mjs`, `test/light-failures.test.mjs`,
`test/turn-progress.test.mjs` copied into a harness copy of the zip-extracted tree and run
with `node --test`: **55 tests, 55 pass, 0 fail** (v3's 37, plus the failure-registry suite's
12 and the turn-progress suite's 6 — the two suites that exercise exactly the files this
bake changes). Harness accommodation, same as v3: `scripts/light-runtime-server.mjs` is not
a payload part and was supplied to the harness copy; every payload-resident file the suites
exercise is byte-identical to the manifest, per (a).

## Mac-side swap targets (for the parent's install paste)

- Payload (this package, installable now): unzip in `~/Downloads` →
  `~/Downloads/kingmaker-payload/sol-ghost` ditto-swaps over
  **`/Users/robbiebrown/Applications/Kingmaker.app/Contents/Resources/sol-ghost`**,
  then the F-01 inside-out sign + verify (with `SOLOMON_MAC_ENTITLEMENTS` set — the
  2026-10-28 lesson), relaunch, `kingmaker light`, wall check (200 / 34,939 bytes).
- Daemon runtime (**NOT delivered — blocked, see headline**): the target would be
  **`/Users/robbiebrown/Applications/Kingmaker.app/Contents/Resources/solomon-runtime`**,
  swapped the same way from a `solomon-runtime.zip` wrapping the `solomon-runtime/` directory
  staged from `desktop/build/runtime` in the full Solomon repo. No such zip was produced.
