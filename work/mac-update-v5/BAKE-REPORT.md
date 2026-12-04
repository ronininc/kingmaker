# BAKE REPORT — Kingmaker Mac update package v5, cut from `surface-rebuild-v1`

Baked 2026-10-28 on the VM from `~/workspace/kingmaker-4.4/work/merged-tree`, branch
`surface-rebuild-v1`, HEAD `4232ad2d4942d639bb240291b604f33776093612` (verified by
`git rev-parse HEAD` before the bake). Nothing published or pushed; the payload zip sits
in this folder for the parent's install paste. BUILD-LOG.md / FIX-PLOT.md untouched
(another lane's uncommitted edits, exactly as found). Bake tooling: the tree's own
`scripts/build-payload.mjs` — the exact v3/v4 method (`--out …/mac-update-v5/bake`,
self-proving: unpack → deep check → `kingmaker version`), then the tar wrapped under
`kingmaker-payload/` into the zip, same layout as v2–v4. Pre-bake sweep: zero stray
`*.scripture` files under any PAYLOAD_PARTS directory; no exclusions required.

## What this package carries

### Surface-rebuild pass 2 — the session legs explain themselves (commit `4232ad2`)

Fix-lane item (ii) of the pass-1 report (§A.4): when the seat/voice session build refuses
server-side, the pane's dynamic import reported only the raw fetch exception and threw
away the endpoint's status + coded refusal — the one datum that diagnoses the Mac
failure. Now:

- **Server** (`light-runtime/server.mjs`): every artifact leg (engine + voice: manifest,
  artifact, session, file) answers a refusal in one machine-readable shape —
  `{ ok:false, error:<code>, errors:[<verbatim message>] }` — via the new exported
  `artifactRefusal()`. The code is the error's own when it carries one (ARTIFACT_*); the
  armor PQ gate — uncoded prose in armor itself ("Scripture Armor v4 requires Node >= 24
  (ML-KEM-768 / ML-DSA-65…)") — is coded **ARMOR_PQ_UNAVAILABLE** from its own words;
  anything else is ARTIFACT_FAILED with its message. The session legs previously dropped
  the message entirely.
- **Pane** (`light-runtime/index.html`): on a failed module import, the new
  `sessionDiagnosis()` reads the endpoint's own answer before reporting. The status lines
  now print e.g. "BROWSER SEAT — UNAVAILABLE · the seat module did not load — session
  endpoint answered 500 ARMOR_PQ_UNAVAILABLE — Scripture Armor v4 requires Node >= 24 …
  — asks fall back to the native engine". A healthy probe answer says the failure did not
  repeat; native fallback behavior and the fallback notes are unchanged.
- **Tests**: `test/light-session-diagnosis.test.mjs` (6 new) — the coding rules; a PQ
  refusal answering 500 ARMOR_PQ_UNAVAILABLE on both session legs + both manifests; a
  coded refusal keeping its code; the page's own `sessionDiagnosis` (lifted verbatim from
  index.html) turning a real 500 into the status-line wording and finding nothing to
  report on healthy 200 legs; page wiring for both boots.
- **Suites on the tree**: root `npm test` **107/107** (baseline 101 + 6 new); light suites
  (the five pass-1 files + the new one) **68/68** (baseline 62 + 6 new).

### Also in this package (vs v4): surface-rebuild pass 1

v4 was cut from `afc6c79`; this branch adds pass 1's fixes B (`7cc1376`, the running ask
card can no longer lock to "Failed" mid-flight) and C (`c005c69`, completed bar/window
turns no longer register as FAILED) — they were never in a Mac package before v5.

## The package

- **`kingmaker-payload.zip`** (this folder) — sha256
  `85d45c46374608d2611857b0635f4a98144fb8f0192bf64e1d7f35d8f5b625b0`, **16,602,637 bytes**.
  Layout: 299 entries (263 files + 36 directories), every entry under
  `kingmaker-payload/sol-ghost/`; both `bin/` entries stored `-rwxr-xr-x` (100755).
- Intermediate tar: `bake/kingmaker-payload.tar` — sha256
  `bb119d195d0ea6a7c4e9707055145f0388b393512918fba94d1b28da1dff0399`, 56,371,200 bytes
  (matches `bake/kingmaker-payload.tar.sha256`).
- Manifest: **262 files**, version stamp **4.4.0** (an update package, not a release).
  **No model/GGUF files**: `payload.json` contains zero `gguf` entries and the extracted
  tree's `/engine/manifest` reports `model: null` — models remain separate drops,
  unchanged.
- Delta vs the v4 package (manifest 262 → 262; no adds, no removals), changed exactly:
  `light-runtime/index.html` + `light-runtime/server.mjs` (pass 2, above),
  `light-runtime/ask.mjs` (7cc1376), `light-runtime/failures.mjs` + `server.mjs` again
  (c005c69), and the per-bake reseal (`scripture-armor/armor-bundle.scripture`,
  `scripture-armor/armor-bundle.key.scripture`, `lib/armor-bundle-pin.mjs`).

## Verification — all against the ZIP, extracted fresh into a clean scratch dir with a clean HOME

(a) **checkPayload deep** (the baked tree's own `lib/payload.mjs` over the zip-extracted
tree): `{"ok":true,"missing":[],"changed":[],"checked":262,"listed":true,"version":"4.4.0"}`.
(The bake's own `provePayload` had already unpacked the tar, deep-checked it, and run
`kingmaker version` before packaging — bake printed `263 files` = 262 manifest +
`payload.json`.)

(b) **Exec bits**: `test -x` passes for both bins on the extracted tree; zip stores both
at 100755.

(c) **`kingmaker version`** on the extracted tree: `4.4.0`. **`kingmaker light`** served
**HTTP 200** at http://127.0.0.1:8931/ — body **36,827 bytes** (v4: 34,939; the growth is
the session-diagnosis code, present in the served page), `<title>Kingmaker — Light
Runtime</title>`. The three §A.4 reads against the baked wall: `/engine/session/seat.mjs`
**200**, `/engine/manifest` **200** (signer + bundle pins, model null),
`/voice/session/voice.mjs` **200**. Server stopped afterwards, port verified closed.

(d) **Light suites against the baked tree**: `test/light-runtime.test.mjs`,
`test/light-runtime-v2.test.mjs`, `test/light-voice.test.mjs`,
`test/light-failures.test.mjs`, `test/turn-progress.test.mjs`,
`test/light-session-diagnosis.test.mjs` copied into a harness copy of the zip-extracted
tree and run with `node --test`: **68 tests, 68 pass, 0 fail**. Harness accommodation,
same as v3/v4: `scripts/light-runtime-server.mjs` is not a payload part and was supplied
to the harness copy; every payload-resident file the suites exercise is byte-identical to
the manifest, per (a).

## Mac-side swap target (for the parent's install paste)

Unchanged from v4: unzip in `~/Downloads` → `~/Downloads/kingmaker-payload/sol-ghost`
ditto-swaps over **`/Users/robbiebrown/Applications/Kingmaker.app/Contents/Resources/sol-ghost`**,
then the F-01 inside-out sign + verify (with `SOLOMON_MAC_ENTITLEMENTS` set), relaunch,
`kingmaker light`, wall check (200 / 36,827 bytes). This package updates the pane
(sol-ghost) only, exactly like v3/v4; the daemon runtime is not a payload part (the Mac's
daemon already carries its fix via the 2026-10-28 bundle patch). After this install, a
seat/voice load failure on the Mac will print its own diagnosis on the wall's status
lines — the three §A.4 curls are no longer needed to learn it.
