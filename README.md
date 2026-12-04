# Kingmaker 4.5.2 — pkg-work (Step 1, items 5 + 7)

Owner-ordered build lane. No GitHub work in this lane (another lane owns it),
no `solomon/` paths touched, nothing published.

## Item 5 — CLI on PATH

**Defect evidence.** The shipped Mac install leaves the real CLI at
`/Applications/Kingmaker.app/Contents/Resources/sol-ghost/bin/kingmaker` and
nothing links it onto PATH:
- `signed-cut-prep-451-2026-11-14/tree/installer/engine.sh` (the actual Mac
  installer engine, run by Kingmaker Installer.app) creates exactly one
  symlink in its commit phase — the data-folder alias
  `~/Library/Application Support/Kingmaker → sol-ghost` — and no CLI link.
  No `.pkg`/`postinstall`/pkgproj exists in the 4.5.1 cut tree, the launcher
  trees, or `packaging2/` (searched).
- The Linux engine `install.sh` (identical in
  `kingmaker-rf5-build/packaging2/linux/install.sh` and the 4.5.1 unit
  `kingmaker-engine-linux-x64/install.sh` — `diff` verified identical) *does*
  symlink into `~/.local/bin`, but when that dir is not already on the
  installer's own PATH it only prints a note and changes nothing: interactive
  non-login bash (reads `~/.bashrc`) and zsh never gain the dir.

**Fix.**
- `mac/engine.sh` (+ `.patch`): in the commit phase, link
  `kingmaker` and `sol-ghost` from
  `$TARGET_APP/Contents/Resources/sol-ghost/bin/kingmaker` into
  `$H/.local/bin`, and add one idempotent marker block
  (`# >>> kingmaker PATH (installer) >>>`) to `~/.zprofile` / `~/.zshrc`
  (always) and `~/.bash_profile` (bash users only). User-level
  `~/.local/bin` is chosen over `/usr/local/bin` because this installer runs
  as the owner with no sudo (app goes to `~/Applications` when `/Applications`
  is not writable) — and it matches the product's own repo `install.sh`.
  Every change is journaled, so commit rollback covers it; `--prefix` dry
  runs write only under the prefix home. Seat checklist: `mac/SEAT-CHECKLIST.md`.
  Grade: **source-complete / seat-pending** (no Mac here).
- `linux/install.sh` (+ `.patch`): the PATH step (between
  `KINGMAKER-PATH-STEP-BEGIN/END` markers) now also writes the same marker
  block to `~/.profile`, `~/.bashrc`, `~/.zprofile`, `~/.zshrc`,
  `~/.bash_profile`, and exports the bindir for its own session.
  `linux/test-path-step.sh` extracts that exact shipped block and runs it in
  a sandbox HOME: fresh **bash login, bash interactive, zsh login, zsh
  interactive** shells all resolve and run `kingmaker`; two runs leave one
  marker block per profile. Verbatim output: `linux/test-output.txt`.
  The full installer was not run (voice/brain lanes need network pulls and
  multi-GB payloads), so the Linux leg grades **DONE-FIXTURE-GRADE** for the
  PATH step — the step's own code is what ran, against a stub payload.
  (First harness run caught a real miss — zsh login shells read `.zprofile`,
  never `.profile` — fixed in the shipped block and re-proven.)

## Item 7 — OpenCode payload (`tool:opencode@macos-arm64`)

**Investigation (local only, no downloads).**
- The payload **exists locally**: `~/workspace/opencode-brain-library-2026-11-14/payload/opencode/macos-arm64/opencode-1.19.5-macos-arm64.zip.part-aa`
  — 64,240,911 bytes, sha256
  `83fdcb03dd0a310db4e8a3b2547514c1859cbb3a230fbc6a368759fd66f3fe75`
  (re-verified in this lane; zip contains the bare `opencode` binary,
  180,672,544 bytes, + upstream LICENSE). linux-x64 / linux-arm64 /
  windows-x64 parts sit beside it with matching catalog pins.
- The catalog registration **already exists and is correct** in the shipped
  4.5.1 catalog (`catalog/tools/index.json`, schema `kingmaker.tools/1`):
  opencode 1.19.5, `macos-arm64` platform `payloadStatus: "staged"` with the
  exact size/sha256/part above — same shape as every sibling tool item
  (blender, kali-bench, langcheck). Copies: `opencode/catalog/`.
- **Root cause of the failure** (proven, not inferred):
  `engine/lib/brain-library-access.mjs` `buildCatalogSources` creates the
  pullable source `tool:<id>@<platform>` *only* when the part files exist at
  catalog sizes under the node's tool payload store
  (`<state>/brain-library/tool-payloads/<id>/<platform>/<part>`, state =
  `~/Library/Application Support/sol-ghost` on macOS). A fresh install's
  store is empty: nothing in `installer/engine.sh` or the repo `install.sh`
  seeds it, and no remote lane serves tool payloads (the fleet door serves
  model weights only). `opencode/prove-payload-source.mjs`, run against the
  shipped engine unit, reproduces the reported error byte-for-byte with an
  empty store, and — with the payload staged — registers
  `tool:opencode@macos-arm64`, downloads it through the access layer, and
  hash-verifies the assembled archive against the catalog pin.
  Verbatim output: `opencode/proof-output.txt`.

**Staged in this work copy.**
- `opencode/payload-store/opencode/macos-arm64/` — the verified part +
  `SHA256SUMS`, in the exact store layout.
- `opencode/stage-payload-into-store.sh` — seeds a node's store from a staged
  payload tree, verifying size + sha256 against the catalog pins before and
  after copying (all four staged platforms pinned; anything else refused).

**Remaining WALL (not this lane).** End-to-end on a customer Mac, pulls work
only when the store is seeded or the parts are served: the prepared route is
the `ronininc/weights` releases `opencode-1.19.5-<platform>` (upload packet
already written 2026-11-14 in `opencode-brain-library-2026-11-14/UPLOAD-PACKET.md`)
— that is GitHub-lane / owner-tap work, excluded here — plus a pull-path lane
to fetch tool parts from those releases into the store (no such lane exists
in the 4.5.1 engine; the fleet door is models-only). Until one of those
lands, the seat workaround is `stage-payload-into-store.sh` with the payload
tree carried to the Mac. Grade: **WALL** for the in-product pull, with the
payload + registration + local proof **DONE-PROVEN** as above.
