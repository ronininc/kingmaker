# Mac seat checklist — item 5 (CLI on PATH), 4.5.2

Grade until this checklist runs at the seat: **source-complete / seat-pending**
(no Mac execution is possible from the build VM).

## What ships
- `mac/engine.sh` — the 4.5.1 installer engine (`signed-cut-prep-451-2026-11-14/tree/installer/engine.sh`)
  with the 4.5.2 CLI-on-PATH step added in the commit phase, right after the
  data-folder alias link and before the release-receipt commit.
- `mac/engine.sh.patch` — the same change as a unified diff against that file.

## Why this shape (evidence)
- The Mac door is **Kingmaker Installer.app → `installer/engine.sh`**, not a
  `.pkg`: there is no postinstall script anywhere in the 4.5.1 cut tree, the
  launcher trees (`launcher-src-451/`), or `packaging2/` (searched: no
  `postinstall`, no pkgproj). The fix therefore lives in engine.sh's commit step.
- engine.sh runs **as the owner, no sudo anywhere**; it places the app in
  `/Applications` only when writable, else `~/Applications`. So
  `/usr/local/bin` (admin-owned on a stock Mac) is the wrong door.
  `~/.local/bin` + profile integration is the door the product already uses in
  its own repo `install.sh` (links `~/.local/bin/kingmaker` + `sol-ghost`).
- All changes are journaled (`jot created` / `jot moved` with profile backups
  in `$STAGE/old/`), so a commit-phase failure rolls the CLI link and the
  profile edits back with everything else. Dry runs (`--prefix`) write only
  under the prefix home (`$H`), never the real one.
- Profiles touched: `~/.zprofile`, `~/.zshrc` (always — zsh is the stock
  shell; Terminal opens login shells), `~/.bash_profile` (only when a bash
  profile file already exists). One marker block:
  `# >>> kingmaker PATH (installer) >>>`.

## Seat steps
1. Land `mac/engine.sh` over `installer/engine.sh` in the 4.5.2 cut tree
   (or apply `mac/engine.sh.patch`), rebuild the installer per the standing
   cut process, and install on the test Mac with any existing
   `~/.local/bin/kingmaker` link and PATH block first removed (clean-slate).
2. Open a **new** Terminal window (do not reuse one) and run, verbatim:
   - `command -v kingmaker` → expect `/Users/<you>/.local/bin/kingmaker`
   - `ls -l ~/.local/bin/kingmaker` → symlink to
     `/Applications/Kingmaker.app/Contents/Resources/sol-ghost/bin/kingmaker`
     (or the `~/Applications/...` equivalent)
   - `kingmaker job "write one sentence about a taco truck in Phoenix" --json`
     → a job id and answer lines, with **no full path typed**
   - `grep -c 'kingmaker PATH (installer)' ~/.zprofile ~/.zshrc` → `2` in
     exactly one block per file (marker line + closing line each contain the
     phrase; one block = count 2)
3. Re-run the installer once (idempotency): the grep counts stay the same and
   `command -v kingmaker` still resolves.
4. Rollback spot-check (optional, dry-run tree): run the installer with
   `--prefix` + `KINGMAKER_FAIL_AT=commit-cli` against a scratch prefix and
   confirm the prefix home has no `.local/bin/kingmaker` and no PATH block
   left behind after the failure.
5. Report the receipts (outputs of step 2) back to the fleet; the item grades
   DONE-PROVEN only with those receipts.
