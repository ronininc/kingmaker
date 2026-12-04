# Kingmaker 4.4 — the standalone app + the issuance gate

Written 2026-10-26 (VM-side investigation only; nothing pushed). Two jobs: (1) can the full
standalone Kingmaker.app that `scripts/release-parts.mjs` demands be built on this VM, and
(2) exactly what the issuance gate requires of the tree and launcher provenance.

## Headlines

1. **The standalone app CANNOT be built on this VM — four independent blockers, each fatal
   alone** (Job 1, §1.2). The engine build's entry script does not exist in any VM tree; the
   only TSS copies here are the *stripped* Solomon import (UI and shell removed by design);
   the packaging wrapper refuses mac targets on a non-mac host in code; and the ghost build
   itself shells out to `swiftc` and `codesign`. **No app was produced, so there is no tar
   and no sha256 to record.** The build must run on the Mac (§1.4).
2. **The merged tree itself is not a complete `SOL_GHOST_SOURCE` either** — it has no `app/`
   folder (no `bundle.json`, no Swift shell). The Mac route needs the 4.4 code *plus* the
   `app/` shell from the Mac's Kingmaker checkout (§1.4).
3. **Issuance requires the launcher to have been built from the release tree itself** —
   same repo *and* same commit as `--tree-repo`/`--tree-commit` (`lib/release-manifest.mjs`,
   `issuanceProblems`). The launcher Robbie built on the Mac from `~/Projects/ronin-launcher`
   (its own repo, `ronininc/ronin-launcher`) **cannot pass, however truthfully its pin is
   stamped**: its own repo/commit fail the equality check; the tree's values would pass the
   check but would be false provenance — the exact 2026-10-21 failure the gate exists to
   prevent (§2.3).
4. **No version of `package-for-kingmaker.sh` anywhere on this VM emits
   `sourceRepo`/`sourceCommit`** — the only copy (in the synced launcher tree) writes the
   same 9 fields as the Mac's. The pin must be augmented, or the script patched (§2.4).

---

## Job 1 — the standalone app

### 1.1 What `inspectApp` demands (the bar)

`~/workspace/kingmaker-4.4/work/merged-tree/scripts/release-parts.mjs`:

- `REQUIRED_RUNTIMES` (line 186), checked at lines 205–206 — all must exist under
  `Contents/Resources/`: `kingmaker-runtime`, `voice-runtime`, `guardrails-runtime`,
  `guardrails-config`, `agent-runtime`, `knowledge-runtime`, `playwright-browsers`,
  `chrome-connector`, `sol-ghost`, `app.asar`. Missing any →
  `missing …; stage them (desktop/build/<runtime>) and rebuild`.
- Leftovers refused (lines 211–218): `Contents/Resources/solomon-runtime` (wrong name),
  `Contents/MacOS/Solomon` (wrong binary name), missing `Contents/MacOS/KingmakerEngine`,
  missing `kingmaker-runtime/app/dist/index.html` (the frontend dist the headless shell
  serves at boot), any engine source maps under `kingmaker-runtime`.
- The engine payload must be real (lines 221–228): `Contents/Resources/sol-ghost/` must
  contain `lib`, `bin`, `vendor`, `catalog`, `core`, `assets`, `package.json`, **and**
  `payload.json` (an app built by copying parts instead of unpacking `kingmaker-payload.tar`
  is refused).
- Bundle id must be `com.ronininc.solghost`; the `CFBundleExecutable` must exist.
- On darwin only (lines 230–241): the engine must actually start
  (`sol-ghost/bin/kingmaker version` exits 0) and the bundled Node — the `KingmakerEngine`
  binary run with `ELECTRON_RUN_AS_NODE=1` — must be **≥ 24.22.1** (`MIN_BUNDLED_NODE`,
  line 190; the Node2Shell / CVE-2026-111497 floor).
- Codesign (lines 243–254): `codesign --verify --deep --strict`, and the signing leaf must
  match the pinned Kingmaker Release certificate (`verifyKingmakerSignature().pinMatches`);
  ad-hoc is refused unless `KINGMAKER_ALLOW_ADHOC=1`.
- Scale, from the comment at lines 203–204: a build without the staged runtimes "came out
  at 1.8 GB instead of 4.0 GB" — the real standalone is a ~4.0 GB app. The thin hand-built
  app on the Mac carries none of the ten `REQUIRED_RUNTIMES` and fails at the first check.

Where the app comes from (release-parts.mjs line 298 + the error at line ~296): the engine
build — `cd <engine source> && SOL_GHOST_SOURCE=<kingmaker tree> npm run package:ghost`,
output `<engine source>/desktop/dist-ghost/Kingmaker.app`.

### 1.2 Why it cannot run here — the blockers, with evidence

**Blocker A — the entry script is absent from every candidate tree.**
`package:ghost = node scripts/solomon-package-ghost.mjs`
(`kingmaker-engine-build/src-private/solomon/package.json`). But that tree has **no
`scripts/` directory at all** — its only subdirectories are `contracts/`, `desktop/`,
`extensions/`, `server/`. Running it is the proof:

```
$ cd ~/workspace/kingmaker-engine-build/src-private/solomon && npm run package:ghost
> solomon-desktop@1.0.0 package:ghost
> node scripts/solomon-package-ghost.mjs
node:internal/modules/cjs/loader:1568  throw err;   (MODULE_NOT_FOUND)
```

A workspace-wide `find ~/workspace -name solomon-package-ghost.mjs` (excluding
node_modules) returns exactly two copies, neither in a buildable tree:

- `~/workspace/driftmap-scratch/refresh/stage/solomon/scripts/solomon-package-ghost.mjs`
  (564 lines) — an **older** version: it *strips* `app/dist` from the runtime ("No web
  interface in Kingmaker…", line 292), which the current `inspectApp` refuses.
- `~/workspace/fold43-scratch/solomon-package-ghost.mjs` (601 lines) — the current 4.3-line
  version (stages `app/dist`, `GHOST_MIN_BUNDLED_NODE = '24.22.1'` at line 279), but it is
  a **loose file in a scratch dir**; running it dies immediately:
  `ERR_MODULE_NOT_FOUND: Cannot find module '…/fold43-scratch/lib/solomon-dev-assets.mjs'`
  (it expects to live at `<TSS>/scripts/` with `scripts/lib/` beside it).

**Blocker B — the VM's TSS copies are the stripped Solomon import, not the engine build.**
Both `kingmaker-engine-build/src-private/solomon/` and
`kingmaker-rf5-build/src-private/solomon/` are the same 28 MB skeleton
(`contracts/ desktop/ extensions/ server/` only). Its `IMPORTED_FROM.json` says why:
imported from `ronininc/TSS @ 47482a2e59de0bc49a1ad7938a5464710ca401bd` (2026-10-24) with
`app/` ("the React UI"), `desktop/main.mjs` ("the Electron window shell") and
`desktop/preload.mjs` **removed** — deliberately, for a UI-less Solomon. Consequences:

- `build:all` (= `build:server && build:app && build:desktop`, the `package:prep` the
  ghost build runs first) cannot produce `solomon-runtime/app/dist` — the UI source is
  gone, and the current ghost script fails closed without it: "the runtime's frontend
  dist is missing (`solomon-runtime/app/dist/index.html`): build the desktop app first…"
  (fold43 ghost script, line 331).
- `desktop/run-electron-builder.mjs` — present — imports
  `../scripts/solomon-mac-signing.mjs` and `../scripts/lib/voice-runtime-checksums.mjs`;
  both are in the missing `scripts/` tree, so even the builder wrapper cannot load.
- `desktop/build/` (the staged runtimes) does not exist in either copy, and there is no
  `node_modules` (0 entries) and no `tests/`.

**Blocker C — the build refuses a mac target on a Linux host, in its own code.**
`desktop/run-electron-builder.mjs`, `crossBuildRefusal()` (lines 70–82):

> `CROSS_BUILD_REFUSED: build macOS packages on a macOS runner (this host is linux).
> desktop/build/runtime carries this host's native addons (@duckdb/node-bindings,
> @lancedb/lancedb, sharp), so a macOS package built here would ship linux binaries
> that cannot load on macOS.`

The escape hatch (`SOLOMON_ALLOW_CROSS_BUILD=1`) applies only "if you have staged the
target platform's native addons yourself" — no darwin-arm64 addons are staged anywhere on
this VM, and per Blocker B nothing can stage them here.

**Blocker D — the ghost build is a macOS-native process.**
The current ghost script compiles the menu-bar agent with
`spawnSync('swiftc', ['-O', '-o', …/MacOS/<executable>, …swift sources…, '-framework', …])`
(fold43 copy, line 367) and signs/verifies with `codesign` (lines 428–441). Neither tool
exists on this Linux VM. Two of `inspectApp`'s own probes (engine start, bundled-Node
version) and the whole codesign section are likewise darwin-only, and the staged gate
that `release-parts` runs after writing parts (`verifyStagedRelease`, signature
`'require'`) decides signature from a codesign probe — a real release cut is a Mac act
end to end. (With `--skip-codesign` the gate records the waiver instead — "recorded,
never silent" — but that is an operator-waived cut, not a passing release.)

A further staging fact, from the electron-builder config the wrapper generates
(`run-electron-builder.mjs`, ~line 105): the **agent-runtime and knowledge-runtime are
"NOT producible on a hosted macOS CI runner (needs uv/ollama/Docker + a ~30-min Swift
build)"** — they are installed by `npm run solomon:bootstrap-northstar-tools` **on the
provisioned Apple-silicon host** and bundled only when staged. Since `inspectApp`
requires both, a release-grade staging happens on Robbie's class of machine or not at
all. (The ghost build's optional-runtime omissions are disclosed in
`GHOST_BUILD_DISCLOSURE.txt`, but an omission fails `inspectApp` — for a release there
is no omission route.)

Two stale-text warnings for whoever runs it: both ghost-script copies still say
"Electron 41 → Node 24.18" in their header comments; the **code** enforces ≥ 24.22.1 and
`solomon/package.json` pins `electron: ^46.0.0-alpha.1` (the 4.3 unit record,
`kingmaker-engine-build/build-unit-4.3.sh`, confirms Electron 46.0.0-alpha.1 + Node
v24.22.1). Trust the code, not the comment.

**And the source tree is incomplete too:** the merged tree
(`~/workspace/kingmaker-4.4/work/merged-tree`, 54 MB) has `scripts/build-payload.mjs` and
`bin/kingmaker`, but **no `app/` directory at all** — no `app/bundle.json`, no
`Kingmaker.swift`, no `app/Info.plist`, no `app/Resources`. The ghost build takes its
layout from `<SOL_GHOST_SOURCE>/app/bundle.json` (fold43 ghost script,
`ghostBundleLayout`), falling back to a legacy layout that expects `app/SolGhost.swift` —
neither exists in the merged tree, so the Swift agent cannot be assembled from it alone.

### 1.3 Verdict against the gate list

Not applicable — no app was produced. Every `REQUIRED_RUNTIMES` item, the
`KingmakerEngine` binary, the Node floor and the signature checks remain **unrun against
any 4.4 standalone**, because no 4.4 standalone exists yet on any machine. The thin app
on the Mac is a shell + payload dev app; it is not, and cannot be presented as, the
release app.

### 1.4 The Mac route — exactly what it needs

Trees that must be on the Mac:

1. **A complete `ronininc/TSS` checkout (the engine build)** — containing
   `scripts/solomon-package-ghost.mjs` (the current, 601-line class version),
   `scripts/lib/*`, `scripts/solomon-mac-signing.mjs`, `desktop/main.mjs` +
   `desktop/preload.mjs`, `app/` (the React UI source), `server/`, and dependencies
   installed (`npm ci`). First check on the Mac: whether
   `~/Projects/kingmaker-4.4-mac/solomon/` is this tree or the same stripped import —
   the test is the presence of `scripts/solomon-package-ghost.mjs` + `app/` +
   `desktop/main.mjs`. The VM cannot supply it: both VM copies are the stripped import
   (§1.2 B), and the scratch copies are single loose files.
2. **A Kingmaker 4.4 source with its shell** for `SOL_GHOST_SOURCE`: the merged tree's
   code (54 MB on disk; transfer as a tar of
   `~/workspace/kingmaker-4.4/work/merged-tree`) **plus** the `app/` folder
   (`bundle.json`, `Kingmaker.swift`, `Info.plist`, `Resources/`) from the Mac's existing
   Kingmaker checkout — the merged tree has the 4.4 engine, the Mac checkout has the
   shell; the ghost build needs both in one tree.
3. **Host provisioning on the Mac**: Node ≥ 22.13; the TSS dependency install; Electron
   46.0.0-alpha.1 (fetched by the build); and the northstar bootstrap for
   agent/knowledge runtimes (`npm run solomon:bootstrap-northstar-tools` — uv/ollama/
   Docker + ~30-min Swift build, Apple-silicon host only).

Commands (on the Mac), in order:

```sh
cd <TSS> && npm run package:prep
#   = build:all (server + app + desktop): stages desktop/build/<runtime>,
#     produces solomon-runtime/app/dist
cd <TSS> && SOL_GHOST_SOURCE=<kingmaker-4.4-with-app/> npm run package:ghost
#   → <TSS>/desktop/dist-ghost/Kingmaker.app   (~4.0 GB; sign inside-out happens here)
cd <merged tree> && node scripts/release-parts.mjs \
  --app <TSS>/desktop/dist-ghost/Kingmaker.app \
  --launcher <ronin-launcher-pin.json> \
  --tree-repo ronininc/kingmaker-private \
  --tree-commit adf04b96064488fc99965430594fd218ba24fb68 \
  [--sign-key <offline release private key>]
#   → dist/release/v4.4.0/ parts + kingmaker-manifest.json (+ .sig) + SHA256SUMS,
#     with inspectApp and the staged gate (requireIssuance) run inside the same pass
```

`release-parts` also needs the tree's `installer/engine.sh` (it hashes it into the
manifest as the pinned engine) — the merged tree has no `installer/` directory; on the
Mac that file comes from the Mac checkout's `installer/` (see the installer prep report).
And the launcher zip must sit beside the pin file given to `--launcher` (release-parts
hash-checks the zip against the pin before writing anything).

---

## Job 2 — the issuance gate, exact requirements

Sources: merged tree `lib/release-manifest.mjs` (`issuanceProblems`, lines 236–283;
wired into `manifestProblems` at line 137), `scripts/release-parts.mjs` (lines 402–411
and the staged-gate call with `requireIssuance: true`), `scripts/release-gate.mjs`
(`verifyStagedRelease`, lines 168–184).

### 2.1 The shape

A manifest may carry:

```
issuance: {
  tree:      { repo, commit, version },   // the source tree this release was built from
  installer: { repo, commit, version },   // provenance of the installer sources in the release
  launcher:  { repo, commit, version },   // provenance of the Ronin Launcher artifact
}
```

`issuanceProblems(m, { required })` rules:

- No `issuance` at all → a problem **only when `required`** ("no issuance provenance
  recorded: a release whose installer/launcher build tree is unrecorded cannot be marked
  issuable"). Plain reading stays tolerant; `release-parts` does not (below).
- Each entry must have `repo` matching `owner/name`, `commit` matching
  `/^[0-9a-f]{40}$/` (**full** SHA), and a non-empty `version`.
- **Equality (the binding rule):** `installer.repo === tree.repo` **and**
  `installer.commit === tree.commit`; `launcher.repo === tree.repo` **and**
  `launcher.commit === tree.commit`. The failure text says why: "the launcher was built
  from X@…, not the release tree Y@… — a launcher from another tree ships another line's
  installer."
- `installer.version` must equal the manifest version; `tree.version` must equal the
  manifest version. The **launcher keeps its own version** — only its repo+commit bind.

Enforcement points:

- `release-parts.mjs` builds the issuance record itself (lines 402–407), runs
  `issuanceProblems` on it **before writing anything** (lines 409–411): any problem →
  `✗ Not issuable: …` + "Nothing was written.", exit 1.
- After writing, `release-parts` runs the staged gate with `requireIssuance: true`;
  `verifyStagedRelease` (release-gate.mjs lines 182–184) re-checks and **refuses always
  when provenance is recorded but mismatched**, and refuses missing provenance when
  required. (The standalone `release-gate.mjs` CLI defaults `requireIssuance` to false —
  the release path through `release-parts` is the strict one.)

### 2.2 (a) `--tree-repo` / `--tree-commit`

From release-parts.mjs lines 402–407:

- `--tree-repo` (or env `KINGMAKER_TREE_REPO`); **default `ronininc/kingmaker-private`**.
  It is written verbatim into both `issuance.tree.repo` and `issuance.installer.repo`.
- `--tree-commit` (or env `KINGMAKER_TREE_COMMIT`); **no default** — absent, it is
  `null`, the shape check fails ("issuance.tree.commit is not a full commit SHA"), and
  the run refuses before writing. It must be a full 40-hex SHA.
- `issuance.installer` is **filled from the same two values by construction**
  (`installer: { repo: treeRepo, commit: treeCommit, version: facts.version }`), and
  both `tree.version` and `installer.version` are set to the inspected app's version —
  so the installer-side and version checks pass by construction. The operator's only
  real inputs are the repo, the commit, and the launcher pin.
- The script **does not verify `--tree-commit` against any git checkout** — the value is
  operator-attested. Truthfulness is the operator's act: the value must be the HEAD of
  the tree the release is actually cut from.

For a release cut from the merged tree, the passing, truthful values are:

- `--tree-repo ronininc/kingmaker-private` (the default; the repo this tree is the
  working line of — the 4.3 unit record names the same repo for the engine source).
- `--tree-commit adf04b96064488fc99965430594fd218ba24fb68` — verified here with
  `git -C ~/workspace/kingmaker-4.4/work/merged-tree rev-parse HEAD`.

Two caveats that belong on the record:

- The `kingmaker-4.4` repo currently has **uncommitted changes** (`BUILD-LOG.md`
  modified, untracked files at the repo root, per `git status`). Cut the release only
  from a committed state, and use *that* commit — if anything in the tree changes after
  this writing, `adf04b9…` is stale and must be re-read.
- The repo has **no git remote** (`git remote -v` is empty) and nothing has been pushed:
  `adf04b9…` exists only locally, so the provenance pair is gate-valid (the gate checks
  shape + equality, not fetchability) but not yet publicly verifiable. Making it
  verifiable means pushing that commit to `ronininc/kingmaker-private` — an operator
  act, not done here.

### 2.3 (b) The launcher pin's `sourceRepo`/`sourceCommit`

release-parts.mjs line 407 takes them **from the pin file** given to `--launcher`:

```js
launcher: { repo: launcher.sourceRepo ?? launcher.source?.repo ?? null,
            commit: launcher.sourceCommit ?? launcher.source?.commit ?? null,
            version: launcher.version }
```

(flat `sourceRepo`/`sourceCommit`, or nested `source: { repo, commit }` — either shape
is read.) Combined with §2.1's equality rule, the answer to the question is unambiguous:

- **They must name the RELEASE TREE — the same repo and the same commit as
  `--tree-repo`/`--tree-commit` — not the launcher's own repo.** The gate's premise
  (release-manifest.mjs, the `issuanceProblems` doc comment) is that "both artifacts
  were built from THE SAME tree (repo + commit) as the release itself… The launcher
  keeps its own version number; what binds it is the tree it was built from."
- Passing values for this release are therefore exactly:
  `sourceRepo: "ronininc/kingmaker-private"`,
  `sourceCommit: "adf04b96064488fc99965430594fd218ba24fb68"`
  (re-read at cut time, per the caveat above) — **and they are only truthful if the
  launcher zip in the release was actually built from the release tree at that
  commit.**

Applied to the actual situation — the launcher built on the Mac from
`~/Projects/ronin-launcher`:

- Its truthful provenance is `ronininc/ronin-launcher` @ that checkout's HEAD
  (readable on the Mac via `git -C ~/Projects/ronin-launcher rev-parse HEAD`; the VM's
  synced copy was pulled from `ronininc/ronin-launcher@main` by
  `kingmaker-engine-build/sync-launcher.py`, and the 4.3 unit record names catalog
  commit `c31a74952532b87528da26e8d358311776f58640` for the 2026-10-24 sync — whether
  that equals the Mac checkout's HEAD is a Mac-side fact, not established here).
  Stamped that way, the pin is honest and **issuance refuses it**:
  "the launcher was built from ronininc/ronin-launcher@…, not the release tree
  ronininc/kingmaker-private@adf04b960644…".
- Stamped with the tree's values instead, it would pass the string check and be
  **false** — a launcher from another tree claiming the release tree's provenance,
  i.e. precisely the 2026-10-21 acceptance failure (shipped launcher running another
  line's installer/pin) that this gate was written to make impossible. Not a fix.

**The truthful passing route** is the gate's intended shape: the launcher that ships in
a Kingmaker release is built **from the release tree itself** — the launcher sources
vendored/tracked in the release tree at the release commit, built (on the Mac) from
that in-tree copy, with the pin recording the tree's repo + commit. The merged tree
currently contains **no launcher sources** (no launcher directory at its root; the only
launcher-named file is `solomon/launcher.mjs`, Solomon's stub), so this is real work
queued for the release cut, not a paperwork step: vendor the `ronin-launcher` sources
into the tree, commit, build the launcher from that copy, stamp the pin from that
build. (rf5 never faced this: its door manifest was produced by
`build-door-manifest.py`, not by `release-parts.mjs`, so no issuance record was ever
checked for it.)

### 2.4 The pin fix — exact

The Mac's pin (`ronin-launcher/app/dist/ronin-launcher-pin.json`) has 9 fields and no
source fields. Regenerating it with the packaging script does **not** fix that:

- The only `package-for-kingmaker.sh` on this VM —
  `~/workspace/kingmaker-engine-build/launcher-src/app/scripts/package-for-kingmaker.sh`
  (workspace-wide find; the rf5 `launcher-src` copy is a fragment with no `scripts/`) —
  contains **zero** occurrences of `sourceRepo`/`sourceCommit`, and its emit line
  (lines 36–37) writes exactly:
  `{ name, bundleId, version, archive, format: "zip", url, size: Number(size), sha256,
  required: true }` — the same 9 fields as the Mac's script. No version of the script in
  any tree here emits provenance.

So the fix is one of:

1. **Patch the packaging script** (the durable fix): extend its `node -e` emit to add
   `sourceRepo`/`sourceCommit`, taken from the tree the launcher is being built from —
   for a release build, passed in explicitly (e.g. `--source-repo`/`--source-commit`
   args) or read from that tree's git (`remote get-url origin` normalized to
   `owner/name`, `rev-parse HEAD`) when the build runs inside it. Re-run
   `scripts/package-for-kingmaker.sh --tag v4.4.0` from the in-tree launcher copy
   (§2.3) and the regenerated pin carries true, passing provenance.
2. **Augment the pin JSON by hand** (equivalent, one-off): add
   `"sourceRepo": "ronininc/kingmaker-private"` and
   `"sourceCommit": "adf04b96064488fc99965430594fd218ba24fb68"` (or the nested
   `"source": { "repo": …, "commit": … }` shape) to the pin produced by a build that
   genuinely came from the release tree at that commit. release-parts hash-checks the
   **zip** against the pin's `sha256`/`size`; the added fields do not disturb that
   check. Augmenting the pin of the *current* Mac-built zip with tree values is the
   false-provenance case in §2.3 — do not do it.

Also note the pin's `version` flows into `issuance.launcher.version` unchecked against
the release version (by design — "the launcher keeps its own version number"), and
`launcherProblems` still requires the pin's other fields (`name` = `Ronin Launcher.app`,
zip archive, sha256, size, `required: true`) — the Mac pin already satisfies those.

---

## Appendix — commands run for this report (proof)

- `npm run package:ghost` in `kingmaker-engine-build/src-private/solomon` →
  MODULE_NOT_FOUND (Blocker A).
- `node ~/workspace/fold43-scratch/solomon-package-ghost.mjs --dry-run` →
  ERR_MODULE_NOT_FOUND `./lib/solomon-dev-assets.mjs` (loose copy, not a tree).
- `find ~/workspace -name solomon-package-ghost.mjs` (excl. node_modules) → exactly the
  two scratch copies.
- `find ~/workspace -name package-for-kingmaker.sh` (excl. node_modules) → exactly one
  copy (engine-build/launcher-src); `grep -c sourceRepo|sourceCommit` on it → 0.
- `git -C ~/workspace/kingmaker-4.4/work/merged-tree rev-parse HEAD` →
  `adf04b96064488fc99965430594fd218ba24fb68`; `git remote -v` → empty; branch `main`.
- Tree surveys: `ls`/`du` over `kingmaker-engine-build/src-private/solomon` (28 MB;
  `contracts desktop extensions server`), `kingmaker-rf5-build/src-private/solomon`
  (same), `driftmap-scratch/refresh/stage/solomon` (2.9 MB), merged tree (54 MB).
