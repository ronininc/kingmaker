# MAC INTAKE — Kingmaker 4.4.0 payload, light-runtime build (2026-10-28)

## What this bundle is

`kingmaker-payload.tar` — the Kingmaker 4.4.0 Mac payload, re-baked after tonight's
build order (Robbie, 2026-10-28 03:23 MST), plus this note. The full fresh-install
plan (purge list, npm commands, overnight + morning acceptance) is in
`MAC-FRESH-INSTALL.md`, delivered alongside this bundle.

- Payload: 377 files + payload.json, 26,163,200 bytes
- SHA-256: `2356f466b07f5d20f89d0acae54c700d42c3e3d41858000137495354af024af0`
- Release parts of record: `work/release-parts-4.4/` (manifest `kingmaker.release/1`,
  tag `v4.4.0`, unit `macos`, all 377 files[] rows sha-proven against the archive bytes)

## What changed in this build

1. **The light UI is built in.** `light-runtime/` (index.html + server.mjs +
   state-schema.mjs) is now a payload part and is served by `kingmaker light` —
   the windowed evidence-wall surface from the 2026-10-21 design (true-black window,
   status pill, nav rail, sourced evidence cards, amber marker, ticker tiles).
   Before this build the server existed but its page and schema were missing and
   nothing shipped it.
2. **Routing fix (the blind router).** Lane deciders used to see only the first
   1000 characters of a command; a long instruction's operative ask (at the end)
   could be routed to the local writer and never reach the governed brain. The
   deciders now see head+tail, and a local-lane verdict on an over-long instruction
   lands on the governed brain instead.
3. The generated Scripture Armor test-fixture seals (`fixtures-cell/*.scripture`,
   git-ignored battery outputs) are NOT in this bake — the batteries regenerate
   them on demand. That is the only file-set delta besides the two builds above
   (388 → 378 files vs the previous bake of record).

## Intake steps (manual route — the app refresh, F-01 chain)

1. Download + unzip this bundle on the Mac.
2. Verify: `shasum -a 256 kingmaker-payload.tar` must read `2356f466…` (full hash above).
3. Refresh the app's payload: quit Kingmaker, unpack into the app's Resources —
   `tar -xf kingmaker-payload.tar -C "$HOME/Applications/Kingmaker.app/Contents/Resources"`
   (the tar's `sol-ghost/` folder replaces the old one wholesale; remove the old
   `sol-ghost` folder inside Resources first so no stale file survives).
4. Sign inside-out (the F-01 paste, unchanged): run the inside-out signer against
   `~/Applications/Kingmaker.app`, expect `ok:true / strict:true`.
5. Relaunch: `pkill -f KingmakerEngine; pkill -x Kingmaker; sleep 1; open "$HOME/Applications/Kingmaker.app"`.
6. Acceptance: crest in the menu bar; `kingmaker light` serves the window at
   `http://127.0.0.1:8931`; engine answers on its own runtime (the physical tests —
   Robbie's device pass, per the build order).

For the full purge + npm fresh install instead of this manual refresh, follow
`MAC-FRESH-INSTALL.md` — noting its two publish preconditions (GitHub release +
npm package/darwin lane), which are outside this bundle.
