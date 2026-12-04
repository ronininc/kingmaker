# VERSION-OF-RECORD AUDIT — 2026-10-28

**Order:** Robbie, 2026-10-28 03:16 MST — "make sure that we're actually pushing the latest 4.4 version or 4.5 or whatever the fuck we're on now."
**Method:** first-hand reads only (tree, tar, manifest, Mac Info.plist via bridge, git state, live site fetch). No pushes, no edits outside this file.

## The table

| Surface | Version | Hash / commit | State |
|---|---|---|---|
| VM source tree — `work/merged-tree/package.json` | **4.4.0** | repo HEAD `c1766d8` (branch `k-office-slice2`) | OF RECORD |
| Payload bake of record — `work/payload-bake/kingmaker-payload.tar` (+ in-tar `sol-ghost/payload.json`) | **4.4.0** | sha256 `7bbe9b5ff7cf28d540dea223f4be760b6c912acb4c7d50873043fca8aca6fe76` · bake commit `04a72bb` | OF RECORD |
| Release parts — `work/release-parts-4.4/` (`EXPECTED_SHA`, `kingmaker-manifest.json`) | **4.4.0** | `EXPECTED_SHA = 7bbe9b5f…` · refresh commit `a429111` | OF RECORD — **matches the bake exactly** (superseded `ded79898…` named as such in the manifest) |
| Mac hand-build — `~/Applications/Kingmaker.app` (`CFBundleShortVersionString` / `CFBundleVersion`, read via bridge) | **4.4.0** | pin: Kingmaker Release, sha256 `FE703A41…` | Version OF RECORD — but `KingmakerEngineBuild` still reads **"borrowed (installed Kingmaker.app)"**: the app is 4.4.0 wearing a borrowed runtime until the F-01 inside-out signing finishes and it boots on its own |
| This repo's git state | — | branches: `k-office-slice2` `c1766d8` (current) · `k-office-slice1` `24cdac8` · `main` `cf7e648` · **zero remotes configured, no branch upstreams** | **Nothing is staged to push anywhere.** There is no remote for anything to be pushed *to* from this tree |
| Public page — ronininc.org/kingmaker (live text read, 2026-10-28 10:16 UTC) | **0.4.0** (stated twice) | shows signing fingerprint `A689 DD94 00E8 F7B2…` — the 0.4.x-line key, **not** the current Kingmaker Release pin | **STALE — the one surface out of sync.** (The download binary's own version can't be read from the page text; the standing record says the download serves 0.4.2.) |
| "4.5" | — | — | **DOES NOT EXIST.** Full grep of MEMORY.md + the 4.4 docs: the only hit is a BUILD-PLAN section number (§4.5). No 4.5 tree, bake, branch, or plan exists. Versions are chronological and assigned at release time — the current line is **4.4.0**, full stop |

Context line: 4.3 rf5 remains frozen (Linux `904838ee…`, Windows `7b0c85a8…`, tag `v4.3.0`); its publish-anyway order was paused and folded into the 4.4 pass. Nothing about 4.3 is in the push path.

## Verdict

**The latest Kingmaker version is 4.4.0, and every local surface agrees** — source tree, payload bake, release parts, and the Mac app all read 4.4.0, and the parts point at the exact payload hash of record (`7bbe9b5f…`). The F-02 refresh tonight closed the one internal mismatch (parts previously staged the superseded `ded79898…` bake).

**The public surface is the out-of-sync one:** ronininc.org/kingmaker still presents **0.4.0** with the old signing fingerprint. Grok's handoff claim on this point ("site shows 0.4.0") is **confirmed by live read**.

**Nothing is currently being pushed** — this repo has no remote, and the VM's GitHub connector is dead (`not_connected`, standing state). "Pushing the latest" concretely requires, in order:

1. **F-01 signing finish (Robbie's paste, Mac terminal)** — the 4.4.0 app boots on its own runtime; acceptance probe + the frozen-tree gauntlet proof run follow. Until then there is no *proven* 4.4.0 to push, only an assembled one.
2. **A push route** — the Mac's `gh` (signed in as `ronininc`) is the only live GitHub route; a remote/release would be created from the Mac side, on Robbie's word.
3. **Site correction** — /kingmaker copy 0.4.0 → 4.4.0, current release fingerprint, deployed from a clean origin/main worktree on the Mac (never the diverged local checkout), on Robbie's tap.
4. **Robbie's publish word** — 4.4 has not been ordered published; the release-ready bar stands ("actually ready to be pushed to the public… and you had better be fucking sure").

*Audit run 2026-10-28 ~03:20 MST. Read-only; the only write is this file.*
