# KINGMAKER 4.4 — INSTALLER + LAUNCHER PREP

**Date:** 2026-10-26 · **Lane:** installer + launcher preparation for the 4.4
full-system Mac install · **VM-side only** (nothing touched on the Mac, nothing
published, nothing pushed)
**Inputs of record:** Phase 0 merge report
(`~/workspace/kingmaker-4.4/PHASE0-MERGE-REPORT.md`); merged tree
`~/workspace/kingmaker-4.4/work/merged-tree/` @ `84b7e15`; payload bake
`~/workspace/kingmaker-4.4/work/payload-bake/kingmaker-payload.tar`
(4.4.0, sha256 `1b0613ec511cb08b1b69e78296292a3154531c4f4976b44139257f9d856b9307`,
26,306,560 B, 387 files).

---

## HEADLINES

1. **DEFECT (inherited, in the artifact of record): `lib/release-identity.json`
   is base64-wrapped, not JSON — in the merged tree AND inside the baked 4.4
   payload (and the 4.3 payload before it).** The file's bytes begin
   `ewogICJfY29tbWVudCI6…` (base64 of the pin JSON). The merged tree's own
   `readPin()` (lib/release-identity.mjs) returns **null** for both copies —
   proven by running it. Anything that reads the pin from these copies sees
   "no certificate pinned": `build-installer.sh` extracts the pin's sha1 with
   plutil and **silently skips embedding the pin** when the extract is empty,
   and the release signing gate (`kingmaker-mac-signing.mjs --identity`)
   reports no pinned certificate. The decoded content is the correct pin —
   "Kingmaker Release", sha1 `D4D40C383400C2D62785FB1D60FB0C3AD69CC3C2`, the
   Mac keychain cert — so this is a wrapping defect, not a wrong pin.
   **Staged fix:** `release-parts-4.4/inputs/release-identity.json` is the
   decoded JSON (readPin-verified, §1). **Open decision for the parent /
   merge lane:** the payload tar is frozen as the artifact of record, and its
   `payload.json` pins the base64 bytes' hash — swapping the file at app
   assembly time would make the app's deep payload check flag
   `lib/release-identity.json` as changed. The clean fix is at the source
   (replace the file in the merged tree, re-bake, new hash of record); the
   assembly-time swap is possible only with that consequence named.
2. **GAP — `installer/engine.sh` exists nowhere on the VM.** Exhaustive
   `find ~/workspace -name engine.sh` (plus `-name KingmakerInstaller.swift`
   and `-type d -name installer`, node_modules excluded): **zero copies.**
   The merged tree's `scripts/build-installer.sh`, `scripts/publish-update.sh`
   and `scripts/release-parts.mjs` all consume `$here/installer/engine.sh`,
   but the merged tree (2,296 git-tracked files) contains no `installer/`
   directory at all. The installer app sources (`installer/engine.sh`,
   `installer/KingmakerInstaller.swift`, `installer/Resources/`,
   `installer/Info.plist`) live only in the Mac's sol-ghost checkout. §2
   therefore proves the engine's fetch design from the tree's own docs and
   code around it, and names the one question only the script itself can
   answer (a local parts source) as **unproven from VM-side evidence**.
3. **GAP — the Ronin Launcher cannot be built from VM-side copies.** The only
   VM copy (`~/workspace/kingmaker-rf5-build/launcher-src/`, 3.1 MB) is a
   fragment: the catalog + the Tauri app's trust PEMs, no Rust sources, no
   package.json / tauri.conf, no `app/scripts/`. The build is a Mac act on
   the full repo (§3).
4. **`scripts/release-parts.mjs` was NOT run — said plainly.** It is
   darwin/codesign-gated by construction: `inspectApp()` reads the app with
   `plutil` (absent on Linux), runs `codesign --verify --deep --strict`,
   starts the bundled engine, and its staged gate re-verifies the archived
   app against the pin; it also requires a built `Kingmaker.app` (none
   exists for 4.4 yet — app assembly is the Mac lane) and a launcher pin
   (doesn't exist yet — headline 3). The 4.4 manifest + parts in §1 were
   produced with **the VM-side builder pattern used for rf5**
   (`kingmaker-rf5-build/build-door-manifest.py` + `gen-files-index.py`),
   adapted to the payload unit. The installer-grade manifest (schema in
   `lib/release-manifest.mjs`) is produced **on the Mac** by
   `release-parts.mjs` once the 4.4 app is assembled and signed (§4).

---

## 1. STAGED 4.4 RELEASE PARTS (rf5 door shape)

Staged at **`~/workspace/kingmaker-4.4/work/release-parts-4.4/`** by
`build-release-parts-4.4.py` (kept in the folder, rf5 provenance pattern).
Total staged size: 51 MB (archive + its single part + manifest + inputs).

| Item | Value |
|---|---|
| Manifest | `release-parts-4.4/kingmaker-manifest.json` — 87,150 B, sha256 `b19ec702898e34711b96716e6d2daf032428cfd0ade63f5a3ef149a32f8a67bf` |
| Schema / tag / version | `kingmaker.release/1` / **`v4.4.0`** / **4.4.0** (product Kingmaker, repo `ronininc/kingmaker`, `builtFrom` = merged tree @ `84b7e15` + Phase 0 merge record, `signature: ""` — the owner signs, as rf5) |
| Unit | `macos` → `kingmaker-payload.tar` (the payload bake, name kept) |
| Unit size / sha256 | 26,306,560 B / `1b0613ec511cb08b1b69e78296292a3154531c4f4976b44139257f9d856b9307` (== artifact of record) |
| partSize | 1,073,741,824 (1 GiB, rf5 convention) |
| Parts | **1** — `kingmaker-payload.tar.part-aa`, 26,306,560 B, sha256 `1b0613ec511cb08b1b69e78296292a3154531c4f4976b44139257f9d856b9307` (single part = whole archive) |
| files[] index | **386 rows** — one per file in the payload's own `payload.json` (schema `kingmaker.payload/1`, count 386); each row `{path, sha256, size, unit: "macos", offset, entryBytes}` with offset/entryBytes locating the entry in the raw tar (rf5 B5 convention). Unit `manifestFiles` = 387 (386 rows + `payload.json` itself = the bake's file count) |
| `PARTS-SHA256SUMS.txt` | the part's sha256 line (rf5 style) |
| `SHA256SUMS-4.4.txt` | the unit archive's sha256 line (rf5 style: archives only) |
| `inputs/release-identity.json` | **decoded** pin JSON from the merged tree — 390 B, sha256 `4846c4eaf55ed18f04c5905954f36dc3729df2fa0cbbb87f9516da539674ea72`; `readPin()` on it returns the full record, sha1 `D4D40C38…` |
| `inputs/release-identity.json.as-found-base64` | the merged tree's file as found (520 B, sha256 `c6e6c403a1fac69776953508980fc4bd9cb29c184dafe32a076a7b396260a8ea`) — kept as defect evidence |
| `inputs/kingmaker-release-public.pem` | from the merged tree — 800 B, sha256 `b8c3a8c560b0d2e1f8245baf799e3f61add14cfb4b21ac26020041bf52659706` |

**Proofs run (rf5 freeze discipline):**
- Every files[] row's sha256 was **verified against the archive bytes during
  the parse** (full pass; the parser aborts on any mismatch). The only tar
  entry skipped was `payload.json` itself (it is not in its own index).
- `sha256sum -c PARTS-SHA256SUMS.txt` → **OK**.
- Streamed reassembly: `cat kingmaker-payload.tar.part-aa | sha256sum` →
  `1b0613ec…` == the archive hash (parts reassemble to the unit, rf5 proof).
- The staged archive's hash was asserted equal to the artifact of record
  before anything else ran (builder hard-fails otherwise).

**Scope honesty:** this door manifest covers the **mac payload unit only**.
rf5's door manifest also carried linux/windows terminal units; no 4.4
terminal units have been built (Phase 0 baked the Mac payload only), so none
are declared. The npm shim's diff-update contract works off this manifest's
files[] exactly as it did for rf5.

---

## 2. THE INSTALLER'S ENGINE — HOW A RELEASE IS OBTAINED AT INSTALL TIME

`installer/engine.sh` itself is Mac-only (headline 2). What follows is the
design as proven by the merged tree's own code and records around it, each
claim quoted.

**The installer carries no payload — it downloads.** `build-installer.sh`
builds a ~2 MB SwiftUI app whose Resources are the engine, the manifest, the
pin, the public key, and legal texts:

> "Build "Kingmaker Installer.app" (native SwiftUI, ~2 MB)… The installer
> carries the release manifest it installs (scripts/release-parts.mjs writes
> it), its engine (installer/engine.sh) and the Ronin Inc crest."
> — `scripts/build-installer.sh`, header

> `echo "! no --manifest: this installer will say it has nothing to download
> (fine for looking at the window, not for shipping)"` — `build-installer.sh`

Embedded at build time (same file): `installer/engine.sh` →
`Contents/Resources/engine.sh`; `lib/release-identity.json` →
`Resources/release-identity.json` (**only when the plutil sha1 extract is
non-empty — the headline-1 trap**); `lib/kingmaker-release-public.pem` →
`Resources/kingmaker-release-public.pem`; the manifest →
`Resources/kingmaker-manifest.json`, plus its detached `.sig` when present:

> "engine.sh refuses a manifest whose signature is present-but-bad, always;
> an absent one is allowed at first install but refused on --require-signed."
> — `build-installer.sh` comments

**What is fetched at install time** (the release manifest's pins, written by
`release-parts.mjs`): the app parts, and everything else the installer pulls
besides —

> "a manifest pinning the sha256 of every part and of the whole, SHA256SUMS,
> and the pins for what the installer fetches besides (official Ollama,
> official Homebrew, the models by their Ollama registry digests)"
> — `scripts/release-parts.mjs`, header

plus the Tailscale pkg ("The installer fetches it from Tailscale; it is
never redistributed"), the knowledge corpora named by the app's bootstrap
script, brew tools (`lib/mac-profiles.mjs` PACKS + `BREW_TOOLS`), and the
**Ronin Launcher zip from the same release** (manifest `launcher` block:
`url` may be null — "the installer then takes `archive` from where the parts
come from", `lib/release-manifest.mjs`).

**Verification before anything runs** (the engine's contract, from
`~/workspace/kingmaker-engine-release/MAC-BUILD-REPORT.md` §7.3):

> "The install engine itself is authenticated (detached codesign against
> the pinned Kingmaker Release certificate + the manifest's engine SHA-256)
> before it runs; the engine then checks every part against its SHA-256,
> stages, and installs — the same engine a fresh install runs."

and the parts check itself is folder-shaped (`lib/release-manifest.mjs`):

> "Check a folder of parts against a manifest, the way the installer does:
> every part present, the right size and sha256, and the parts in order
> hashing to the whole." — `verifyParts()`

**Fetch route.** Two lanes carry the same folder shape: the GitHub release
(`release-parts.mjs` prints the `gh release create` asset list: parts +
launcher zip + manifest + .sig + SHA256SUMS) and the update host
(`PUBLISH-READINESS.md` §8.1: fetch `…/v<version>/kingmaker-manifest.json`
and `.sig`, then `engine.sh` (+ `engine.sh.sig`), "then the parts named in
the manifest, all from the same tag folder, with Range resume"). The
installed app's own channel is set at install time: `lib/update.mjs` reads
`update.json` (`{"url": "https://…", "key": "…"}` — "written by the
installer when it installs", env `KINGMAKER_UPDATE_URL`/`_KEY` override).

### What a fully LOCAL (no-network) install must stage on the Mac

From the fetch design above, a zero-network first install needs, on the Mac,
in one place the engine can be pointed at:

1. **Kingmaker Installer.app** built around the 4.4 manifest (Mac build, §4).
2. **The release folder in tag shape** — `v4.4.0/` containing: the app parts
   `Kingmaker-4.4.0.tar.gz.part-*` (cut on the Mac by `release-parts.mjs`
   from the assembled app — NOT the payload parts in §1; the installer's
   parts reassemble the whole `Kingmaker.app` archive), `kingmaker-manifest.json`
   + `kingmaker-manifest.json.sig`, `SHA256SUMS`, `engine.sh` (+
   `engine.sh.sig`), and the **launcher zip**.
3. **The installer's other downloads, pre-fetched or pre-present:** the
   pinned Ollama-darwin.zip and Homebrew pkg (or an Ollama already installed
   — `release-parts.mjs` offline mode notes an unpinned Ollama means "an
   installer can only use an Ollama that is already there"), the Tailscale
   pkg, **every model in the manifest's model list** (multi-GB registry
   pulls — on the owner's Mac these may already sit in the local Ollama
   store; `release-parts.mjs` records `thisMacMatches` per model), the
   knowledge corpora, and brew formulae.
4. **Enrollment + pairing inputs** if the install is to self-update and
   pair: `KINGMAKER_ENROLL_URL` + `KINGMAKER_ENROLL_CODE` (build-time env
   for `build-installer.sh`; `shipProblems` refuses a shippable DMG without
   them) and `KINGMAKER_PAIR_CRM=ronininc`.

**UNPROVEN from VM-side evidence:** whether `engine.sh` accepts a local
folder / `file://` base for the parts, or only an https base (update-host or
GitHub). The update lane's base is configuration (`update.json`), which
suggests a base-override exists, but the installer's first-run source
selection is engine.sh's own logic. **This must be read on the Mac
(`~/Projects/sol-ghost/installer/engine.sh`) before the sitting promises a
no-network install.** If it is https-only, the local route is: stage the
tag folder and serve it from a local mirror (the `mirror-v2` shape) or run
the install while the folder is reachable — a sitting-time decision, named
here, not papered over.

---

## 3. THE RONIN LAUNCHER — BUILD ROUTE

**What the launcher is:** a Tauri app (repo layout `app/src-tauri/`), the
"wallet of programs" — it installs/updates/opens apps from its catalog and
carries **no updater of its own**:

> "The launcher has **no updater of its own** — no Tauri updater is
> configured; its own health card states it plainly: *"Ronin Launcher: it
> updates with Kingmaker (Kingmaker Installer and Kingmaker's updater carry
> it)."" — `MAC-BUILD-REPORT.md` §7.4

**Build route (Mac, full repo required):**
1. Build the Tauri app from the ronin-launcher repo (Mac checkout
   `~/Projects/ronin-launcher`: `app/`, `catalog/`, `docs/`, `README.md` —
   parent-verified listing, 2026-10-26). Toolchain: Rust + Tauri on the Mac.
   The release line of record named by the house records is the **`40ae309`
   line** (`MAC-BUILD-REPORT.md` §6.7 closure: "build the launcher from the
   `40ae309` line, generate its pin").
2. Package it for a Kingmaker release with the repo's own script —
   `app/scripts/package-for-kingmaker.sh` (cited by
   `scripts/release-parts.mjs`: "--launcher the Ronin Launcher pin
   (ronin-launcher: app/scripts/package-for-kingmaker.sh); required") —
   producing the launcher **zip** + **`ronin-launcher-pin.json`** beside it.
   The pin contract (`lib/release-manifest.mjs` `launcherProblems`, enforced
   required): `name` = `Ronin Launcher.app`, `archive` = a `.zip` name,
   `format` = `zip`, `sha256` 64-hex, `size` a safe integer ≤ one part,
   `url` https or null (null = same release as the parts), `required: true`
   — plus `sourceRepo`/`sourceCommit` for issuance (below).
3. Feed the pin to `release-parts.mjs --launcher <pin>`: it re-hashes the
   zip against the pin, copies the zip into the release folder, and writes
   the pin into the signed manifest. At install time the engine installs
   the launcher **in the same run as the app**, "and hands the launcher its
   signed install certificate via Keychain in the same pass"
   (`MAC-BUILD-REPORT.md` §7.4, quoting `installer/engine.sh`: "The Ronin
   Launcher: required with every release that pins it").

**Issuance gate (why the launcher build tree matters):**
`release-parts.mjs`' staged gate refuses issuance unless tree, installer,
and launcher provenance agree:

> "issuance: the launcher was built from …, not the release tree … — a
> launcher from another tree ships another line's installer"
> — `lib/release-manifest.mjs` `issuanceProblems()`

So the pin's `sourceRepo`/`sourceCommit` and the release's
`--tree-repo`/`--tree-commit` must name one tree, recorded at build time.

**The catalog — what "Kingmaker 4.4 available" needs:** the launcher reads
`catalog/apps.json` (schema 1, publisher Ronin Inc). The Kingmaker entry's
contract, from the VM fragment copy
(`kingmaker-rf5-build/launcher-src/catalog/apps.json`): `id: "kingmaker"`,
`install: {kind: "kingmaker-installer", manifest: "kingmaker-manifest.json",
verify: "sha256 per part"}`, actions install/update/open/uninstall, and
per-platform statuses. **In that copy the macos entry already reads
`status: "available"`** ("Installs with Kingmaker Installer; updates
itself.", requires "Apple silicon, macOS 14+"); windows/linux read
`"planned"`. Caveats, named: (a) the entry carries **no version field** —
"available" is per-platform, not per-version, so carrying 4.4 needs no
catalog change in this shape; the version lives in the release manifest the
launcher resolves; (b) the fragment copy's provenance/line is unrecorded —
**the catalog that ships is the one inside the launcher zip built on the
Mac**, so the Mac checkout's `catalog/apps.json` must be checked (and
flipped to `available` if it still says otherwise) at launcher build time.
That check cannot be done from the VM (headline 3).

**The launcher's trust bundle** (from the fragment): `app/src-tauri/src/`
carries `kingmaker-release-keys.pem`, `kingmaker-release-public.pem`,
`ronin-install-cert-public.pem` — the keys it verifies installs against.
These must match the release line's pinned public key
(`inputs/kingmaker-release-public.pem`, sha256 `b8c3a8c5…`) at build time —
another Mac-side check.

**Mac vs VM split (launcher):** VM — nothing buildable; catalog state read
from the fragment only. Mac — Tauri build, catalog check/flip, trust-bundle
check, `package-for-kingmaker.sh`, pin hand-off to `release-parts.mjs`.

---

## 4. THE MAC RUN THIS PREP FEEDS (in order)

1. **Pin hygiene in the build checkout:** use the staged decoded pin
   (`release-parts-4.4/inputs/release-identity.json`) — the checkout's own
   `lib/release-identity.json` must parse via `readPin()` and name
   `D4D40C38…` before any signing or installer build (headline 1). Same for
   `lib/kingmaker-release-public.pem` (staged copy, sha256 `b8c3a8c5…`).
2. **Assemble + sign Kingmaker.app (4.4)** around the payload tar
   (`release-parts-4.4/kingmaker-payload.tar`, hash `1b0613ec…` — transfer
   the staged copy or the bake original; they are byte-identical), sign with
   the pinned identity, verify pin-match (the 4.3 sitting's proven route).
3. **Build the launcher** (§3) → zip + `ronin-launcher-pin.json`.
4. **Cut the installer release** from the merged tree's tooling on the Mac:
   `node scripts/release-parts.mjs --app <Kingmaker.app> --launcher
   <ronin-launcher-pin.json> --tree-commit <merged-tree commit> [--offline
   --pins <pins.json> for no-network pins | online pins] [--sign-key
   <offline-private.pem>]` → `dist/release/v4.4.0/` (app parts +
   installer-schema `kingmaker-manifest.json` + `SHA256SUMS`). The manifest
   signature needs the **offline release-signing private key** (owner-held;
   never on the VM) — without it the release is written unsigned and the
   output says so; an unsigned manifest is allowed at first install,
   refused on `--require-signed`.
   *Checkout completeness note:* the merged tree lacks `installer/`
   (headline 2) — `release-parts.mjs` hashes `installer/engine.sh` from the
   checkout it runs in, so the Mac run needs a checkout that has BOTH the
   merged 4.4 tree's `scripts/`+`lib/` AND the sol-ghost `installer/`
   directory. Assembling that complete 4.4 checkout on the Mac is a
   sitting step; the issuance gate will (correctly) refuse mixed-tree
   provenance that isn't recorded as one tree.
5. **Build the installer:** `scripts/build-installer.sh --manifest
   dist/release/v4.4.0/kingmaker-manifest.json` with
   `KINGMAKER_ENROLL_URL`/`KINGMAKER_ENROLL_CODE` and
   `KINGMAKER_PAIR_CRM=ronininc` in env → `Kingmaker Installer.app` (+ DMG;
   `--draft`/`--no-dmg` for a local look without the ship gate).
6. **Local install run:** stage the §2 local set; read `engine.sh`'s source
   selection first (the §2 unproven item); install; the engine installs
   Kingmaker + the launcher in one run; then the acceptance loop on the
   assembled system.

---

## 5. PROOF INDEX (house rule: every "done" names its command + record)

| Claim | Command | Result |
|---|---|---|
| Payload staged byte-identical | builder assert + `sha256sum kingmaker-payload.tar` | `1b0613ec…` == artifact of record |
| files[] complete + proven | `python3 build-release-parts-4.4.py` (full-pass parse, abort-on-mismatch) | 386 rows; only skip = `payload.json` itself |
| Parts verify | `sha256sum -c PARTS-SHA256SUMS.txt` | OK |
| Parts reassemble to the unit | `cat kingmaker-payload.tar.part-aa \| sha256sum` | `1b0613ec…` |
| Pin defect | `head -c 200 lib/release-identity.json` (merged tree + payload copy + 4.3 payload copy) | base64 bytes in all three |
| Pin defect, functional | merged tree `readPin()` on merged-tree + payload copies | `null`, `null` |
| Staged pin sound | merged tree `readPin()` on `inputs/release-identity.json` | full record, sha1 `D4D40C38…` |
| engine.sh absent on VM | `find ~/workspace -name engine.sh` (+ `.swift`, `installer` dir), node_modules excluded | zero copies |
| Merged tree lacks `installer/` | `git -C merged-tree ls-files \| grep installer/` + `ls installer` | no matches; no such directory |
| Launcher VM copy is a fragment | `find kingmaker-rf5-build/launcher-src -type f` | 8 files: catalog + 3 PEMs only |
| Catalog macos status (VM copy) | read of `launcher-src/catalog/apps.json` | Kingmaker macos `"available"`, win/linux `"planned"` |

*Open items carried forward, none defaulted: the payload pin defect's fix
route (headline 1), engine.sh's local-source behavior (§2), the Mac
checkout's catalog + trust-bundle state (§3), OD-6 (Phase 0 report §7 —
untouched by this lane).*
