# BUILD REPORT — Kingmaker 4.5.2 (Steps 1–2: build pass + rebuild/assemble prep)

Owner order: 2026-11-15 00:55 MST ("Go for it"); rush reprioritization 01:30 MST.
Scope: Steps 1–2 only. NOTHING published, signed, or notarized. Freeze and the
Step 3 assembled test remain gated on the assembled unit.
Grades: DONE-PROVEN / DONE-FIXTURE-GRADE / WALL / NO VERDICT.
This file is filed incrementally — each leg lands here as it completes.

## Critical path

### Leg 1 — Completion criterion (server job layer) — DONE-PROVEN

The job system certified a turn, not a deliverable: `completeBackgroundTask`
flipped any background job to `status:'done'` on an answer string alone (the
reel job closed "done" with a deflection paragraph as payload). Fixed in
`tss-452` commit `6e1c0f9` (on baseline `12cee1b`):

- Gate at `server/src/runtime/background-task-registry.ts:481`
  (`completeBackgroundTask`); verdict builder `completionGateFor` :398;
  verifier `checkCompletionArtifact` :362; creation class
  `isCreationBackgroundTaskKind` :310 — kinds `'create'` and `'codegen'`
  (kinds whose work IS an artifact). `'decision'`, `'model-trial'`,
  `'kingmaker'` unchanged.
- A creation job may close "done" only when its artifact exists at a named
  path (`expectedArtifact` at creation, else result-named `artifactPath`),
  is a non-empty regular file, opens/parses as its type (JSON parsed;
  text = fatal UTF-8, no NULs; media/binary checked against real header
  signatures — mp4/mov ftyp, PNG, JPEG, GIF, WebP, WAV, MP3, PDF, ZIP, GLB),
  and a delivery record is stamped on the same `onBackgroundTaskChange`
  update the job layer already streams as SSE `task.changed` (the layer's
  existing notification mechanism). Completions with `executed=false` or no
  named artifact also fail the gate.
- Failure path: the codebase's existing `failed` state,
  `error = "Creation job undelivered: <reason>"`, full verdict in a new
  `completionGate` record, `delivery: null`. In `heavy-lane-async.ts:82`
  the named place is derived from fields lanes already return
  (`artifactPath`, `output.imagePath`, absolute-path `artifactId`, codegen
  `index.html` under `output.projectRoot`); a gate refusal now publishes
  as `'failed'` on the turn feed, not `'answered'`.
- Stated exemption: completions that are a proposal awaiting "go ahead"
  (`awaitingConfirmation`) or a question awaiting a slot answer
  (`awaitingSlotId`) claim no finished deliverable and keep prior semantics
  (battery case CG-10).
- Behavior-change note: a backgrounded creation lane that names no local
  file (only an artifact-store id or a served URL) now ends undelivered
  until it names a file path — the owner's criterion applied literally.

Proof (against the real transition function and real files on disk):
`npm run test:completion-gate` → **17/17 checks passed** (valid artifact →
done + delivery + listener notification; missing → failed with reason;
empty → failed; corrupt JSON → failed; valid/bogus MP4 headers; result-named
artifact; proposal exemption; decision job with answer string still completes
ungated). Neighboring battery `test:self-readiness` → 21/21 before and after.
`tsc --noEmit`: only the 3 known pre-existing errors (brain-tools k-office
path ×2, opensandbox-driver network property); zero in touched files.
Files: `server/src/runtime/background-task-registry.ts`,
`server/src/runtime/heavy-lane-async.ts`, `server/package.json`
(+`test:completion-gate`), `tests/completion-gate/run.ts`.

### Leg 4 — Gate-fix ride verification — DONE-PROVEN

- Source: TSS main commit `fa727b4cb00c728933897564d7a5f5f3b0aa119c` removed
  the bare word `kingmaker` from the READINESS pattern in
  `server/src/runtime/self-readiness.ts`. Local battery re-run in the
  byte-mirror this session: `npm run test:self-readiness` → **21/21 green**
  (reel order routes to showcase; all 8 genuine readiness questions still
  route to introspection).
- Ride into the build: the fixed file is overlaid into the 4.5.2 Linux unit
  at `engine/solomon/server/src/runtime/self-readiness.ts` and **hash-matches
  the fixed source** (sha256 verified post-overlay, as do the other three
  overlaid server files). The unit's engine then booted on it and answered
  health (see Step 2 below) — the fix is not just in the tree, the tree runs.
- Remote confirmation that TSS main carries fa727b4c: pending the GitHub
  lane's read-back (carried queue, below); local + in-unit evidence stands
  on its own above.

### Leg 2 — Lean workflow-box surface (app) — DONE-FIXTURE-GRADE (source-complete; seat compile pending)

Lane output: `app-work/` (committed `6fac278`, `aec048e`). Deliverables:
`swift/WorkflowFeed.swift` (job model + store: reads chats.json, the job
inbox records, and the bar's @@ghost live hooks; spoken-selection matching
that refuses decision words outright), `swift/WorkflowFeedView.swift` (one
box per job, newest first — asked text, plain-words state, live elapsed
clock, artifact preview; click or voice enlarge with full answer, Open /
Show in Finder, bar.log evidence range), and `patch/Kingmaker-452.patch`
(11 hunks wiring both into the 4.5.1 `app/Kingmaker.swift`, plus bundle.json
and build-app.sh changes itemized in `app-work/INTEGRATION.md`).
**Finisher-verified:** the patch applies to a pristine 4.5.1
`app/Kingmaker.swift` (md5 `ebfcf2f393a0cb4db66f6379423bf395`) with no fuzz
and produces a file byte-identical to the lane's reference
`patch/Kingmaker.swift`. The surface reads only state the shell already
produces (chats, inbox records, @@ghost lines, named artifacts) — a box
previews only an artifact the record or the live turn actually names.
**Grade limit:** the Swift is NOT compiled — no `swiftc` exists on this VM
(the same wall the 4.5.1 cut packet records). Compilation, the feed smoke,
and the migration drill run on the Mac seat per
`app-work/MAC-SEAT-COMPILE-CHECKLIST.md`. Until the seat typecheck passes,
this leg is fixture-grade: verified source and a verified patch, never
built.

### Leg 3 — UI-store migration fix — engine half DONE-PROVEN; bar half DONE-FIXTURE-GRADE

Root cause (lane, from the code, matching the owner's receipt):
`KingmakerBar.loadChats()` decoded `[BarChat]` with `?? []` — any decode
failure (one legacy entry: missing title, non-string line element,
envelope-shaped file, torn write) returned an empty store, and the first
new chat's `saveChats()` atomically overwrote the whole history. Ruled out
by evidence: the installer never touches chats.json; the app is not
sandboxed; no Node code reads chats.json.

Fix, two halves, one contract (lane output in `app-work/`, same commits):
- **Engine half** — `engine/lib/ui-store-migration.mjs`: strict check,
  per-entry salvage, merge by id (newest wins), probe-dir carry-forward,
  backup of original bytes (0600) before any repair write, no fabricated
  store on a true first install, receipt at `<state>/ui-store-migration.json`.
  Hooked into `lib/cli.mjs` `cmdStart` (see Step 2 addendum — the hook is
  IN both 4.5.2 units).
- **Bar half** — `swift/UIStoreMigration.swift`: migrating load with the
  same rules, projects restored as defaults ∪ chat projects, and a
  `saveChats()` guard that refuses an empty-over-nonempty overwrite
  (intentional-empty is noted by the two delete paths).

Proof:
- Battery `node app-work/test/ui-store-migration.test.mjs` against
  fixtures shaped like the real pre-upgrade data (healthy, legacy-poisoned,
  envelope, probe-only, empty): **23 pass, 0 fail** — run by the lane and
  **re-run by the finisher with the same result**.
- **Boot proof in the real Linux unit** (finisher, fresh HOMEs, `env -i`,
  hooked cli.mjs): Boot A seeded the healthy pre-upgrade fixture (4 chats:
  c-boat-3, c-site-2, c-site-1, c-loose-0) → `--version` 4.5.2, doctor 6/11
  (same 5 first-run items), engine up, `GET /api/health` ok, migration
  receipt outcome **healthy**, 4 chats, projects harvested
  [Boat Test, Ronin Site], no rewrite, all 4 chats intact after boot.
  Boot B seeded the legacy-poisoned fixture (the exact 4.5.1 loss shape) →
  receipt outcome **salvaged**: strict check failed (ENTRY_0_NOT_STRICT),
  both real chats recovered (p-new-2, p-old-1), 1 junk entry dropped,
  original bytes backed up to `chats.json.pre-migration-*.bak`, store
  repaired in place, health ok. Both boots stopped afterward, health
  confirmed down, ports clear, and the Linux unit tree re-verified against
  its manifest after the runs.
- The bar (Swift) half shares the algorithm the Node half proves but is
  itself uncompiled — seat-compile-pending, same wall as Leg 2.

## Step 2 — Engine units

### Linux unit — BUILT + RUN-PROVEN IN PLACE

Tree: `~/workspace/kingmaker-452-build/unit-linux/kingmaker-engine-linux-x64`
Method (derived `build-unit-452.sh`, from the proven 4.5.1 -lw mechanics):
hardlink copy of the verified 4.5.1 unit → symlink-fidelity repair →
break-link overlay of exactly 4 server files from the fixed TSS source →
version stamps 4.5.2 (engine/package.json, UNIT.json) + staging
RELEASE-NOTES.md → SHA256SUMS regenerated with the recipe's exact command.

- Manifest: **21,962 entries, `sha256sum -c` all OK** — before the run and
  again after it.
- Manifest diff vs the 4.5.1 unit: **exactly 7 files differ** — the 4
  overlaid server files + UNIT.json + RELEASE-NOTES.md + engine/package.json.
  Nothing else moved.
- In-place run (fresh HOME, `env -i`, documented commands):
  `kingmaker --version` → **4.5.2**; `kingmaker doctor` → ran end to end,
  **6 of 11 checks pass**, the 5 open are the same first-run setup items as
  4.5.1 (ArtCraft apps not installed), "✓ free to start";
  `kingmaker start --no-voice` → engine up; `GET /api/health` →
  `{"ok":true,"data":{"mode":"LOCAL",…,"statusSummaryPlain":"Solomon runtime
  is accepting work."}}`; stopped afterward (see observation), health
  confirmed down, ports clear. The run wrote only to its HOME state dir;
  both the 4.5.2 and 4.5.1 trees re-verified clean against their manifests
  after the run.
- Archive stream: **WALL (EDQUOT)**. The 10 MB probe passed, but the paced
  single-stream tar.gz attempt (16 MiB/s pacer, per the 4.5.1 resume
  procedure) died at **1,849,278,464 bytes** with `OSError: [Errno 122]
  Disk quota exceeded` — the same signature as the 4.5.1 archive deaths
  (1.93–1.99 GB). The partial archive was deleted. One attempt was made
  and the leg stopped, per orders. The from-tarball install leg is
  therefore also not run. The unit TREE stands built and run-proven in
  place; only its single-stream archive is walled, on the VM volume's
  write quota (df showed ~41 GB free — a write-budget quota, not
  capacity).

### Windows unit — BUILT + CONTENT-VERIFIED (not run-proven)

Tree: `~/workspace/kingmaker-452-build/unit-windows/kingmaker-engine-windows-x64`
Same derived builder: hardlink copy of the 4.5.1 Windows unit, symlink
repair, same 4-file overlay, 4.5.2 stamps, manifest regenerated.
**22,073 entries (the 4.5.1 Windows count), `sha256sum -c` all OK.**
Manifest diff vs the 4.5.1 Windows unit: **exactly the same 7 files** as
Linux. The 4.5.1 Windows source tree re-verified clean after the build.
No live run is claimed — no Windows guest exists on this machine; this
matches the 4.5.1 grade for the Windows unit.

### Step 2 addendum — migration-hook overlay (filed by the finisher)

After the Step 2 sections above were written, the coordinator applied a
second overlay to BOTH units from `engine-overlay/`: `engine/lib/cli.mjs`
(the Leg 3 `cmdStart` hook — import at line 2, `migrateUIStores` call at
line 599, immediately after the state dir is guaranteed) and the new file
`engine/lib/ui-store-migration.mjs`. Manifests were regenerated again.
Finisher verification, after the fact:
- Counts: Linux **21,963** entries, Windows **22,074** — exactly the
  4.5.1 counts (21,962 / 22,073) + 1 (the new module); the manifest diff
  vs 4.5.1 grows from 7 files to 8 (cli.mjs joins the differ set) plus the
  1 added file. Nothing else moved.
- `sha256sum -c` over both full manifests: **all OK** (exit 0), checked
  before the boot proof and, for Linux, again after it.
- The boot proof in the Leg 3 section above ran against this hooked unit —
  the earlier Step 2 in-place run predates the hook and does not cover it;
  the finisher's Boots A and B do.

## Carried queue — items 5–7 (filed by the finisher from the lanes' output)

Lane output: `pkg-work/` (committed `12e1737`).

### Item 5 — CLI on PATH — DONE-FIXTURE-GRADE (both platforms; full installer not run)

Defect confirmed from the shipped code: the Mac installer engine creates
exactly one symlink (the data-folder alias) and no CLI link; the Linux
`install.sh` symlinks into `~/.local/bin` but, when that dir is not already
on PATH, only prints a note — interactive bash and zsh never gain it.
- **Mac** (`pkg-work/mac/engine.sh` + patch): commit phase links
  `kingmaker`/`sol-ghost` into `~/.local/bin` and adds one idempotent
  marker block to `~/.zprofile`/`~/.zshrc` (always) and `~/.bash_profile`
  (bash users); all changes journaled, so rollback covers them. Seat
  checklist at `pkg-work/mac/SEAT-CHECKLIST.md`. Grade: source-complete,
  seat-pending (no Mac in this lane).
- **Linux** (`pkg-work/linux/install.sh` + patch): the PATH step now also
  writes the marker block to `.profile`, `.bashrc`, `.zprofile`, `.zshrc`,
  `.bash_profile`. The harness extracts the exact shipped block and runs
  it in a sandbox HOME: fresh bash login, bash interactive, zsh login, and
  zsh interactive shells all resolve and run `kingmaker`; two runs leave
  exactly one marker block per profile. Run by the lane and **re-run by
  the finisher with the same all-shells-resolved result**. The full
  installer was not run (voice/brain lanes need network pulls and
  multi-GB payloads), so the grade is fixture-grade for the PATH step —
  the step's own shipped code is what ran, against a stub payload.

### Item 6 — Brain Library remote index 404 — NO VERDICT (lane result never filed)

The GitHub lane filed nothing: no report, artifact, or note for this item
exists anywhere in the build tree, and the same lane's remote read-back of
TSS main carrying `fa727b4c` (Leg 4's remote leg) is likewise unfiled.
Nothing is claimed here. The item stays open exactly as scoped: determine
whether `intelligence/training/index.json` is missing from
`ronininc/kingmaker-brain-library` or the app's path is wrong, and fix the
side the evidence indicts. Leg 4's local + in-unit evidence stands on its
own in the meantime.

### Item 7 — OpenCode payload (`tool:opencode@macos-arm64`) — root cause DONE-PROVEN; in-product pull WALL

- The payload exists locally and is pin-correct:
  `opencode-1.19.5-macos-arm64.zip.part-aa`, 64,240,911 bytes, sha256
  `83fdcb03dd…fe75` (re-verified by the lane); the shipped 4.5.1 catalog
  registration is already correct (`payloadStatus: "staged"`, exact
  size/sha256/part).
- **Root cause, proven not inferred:** the engine creates the pullable
  source `tool:<id>@<platform>` only when the part files exist in the
  node's tool payload store; a fresh install's store is empty and nothing
  seeds it, and no remote lane serves tool payloads (the fleet door
  serves model weights only). The lane's proof script, run against the
  shipped engine unit, reproduces the reported "unknown library item"
  error byte-for-byte with an empty store, and with the payload staged
  registers the source, downloads through the access layer, and
  hash-verifies the assembled archive against the catalog pin
  (`pkg-work/opencode/proof-output.txt`).
- Staged fix pieces: the verified part + SHA256SUMS in store layout, and
  `stage-payload-into-store.sh` (verifies pins before and after copying)
  — a working seat workaround.
- **WALL:** in-product pulls on a customer machine need the parts served —
  the prepared route is `ronininc/weights` releases
  `opencode-1.19.5-<platform>` (upload packet written 2026-11-14) plus a
  pull-path lane that does not exist in the 4.5.1 engine (fleet door is
  models-only). The upload is GitHub-lane / owner-tap work; the pull-path
  lane is a fresh build item. Until one lands, item 7's customer-facing
  pull stays walled.

## Named incidents / observations

- **Coordinator error, recovered (this session):** the first 4.5.2 manifest
  regeneration wrote through a hardlink and overwrote the 4.5.1 unit's
  SHA256SUMS with 4.5.2 content. The 4.5.1 tree's files were never touched.
  Recovery: the 4.5.1 manifest was regenerated from its own tree with the
  recipe's exact command — **21,962 entries, the original count, and
  `sha256sum -c` passes over the whole tree**. The build script now removes
  the manifest before regenerating (and a symlink-fidelity repair step was
  added after `cp -rl` was found to dereference 139 symlinks — voice-model
  snapshot links, node_modules/.bin, ollama libs — all 139 restored as
  symlinks in the 4.5.2 tree; its manifest path set is now identical to
  4.5.1's).
- `kingmaker stop` against the test instance reported a stale pidfile
  ("pid 24585 is not Kingmaker; clearing the stale state file") while the
  server was in fact still answering health; the engine was stopped by
  ending its start process, after which health confirmed down. Recorded as
  an observation from a wrapped `env -i` launch; not graded as a unit
  defect.
- The unit's server payload lives at `engine/solomon/server/` in the unit
  layout (the TSS `server/` tree vendored under the runtime's home). The
  overlay changed only files sourced from TSS `server/`; the
  `engine/solomon/solomon/` payload and every other carried-over payload
  are byte-identical to 4.5.1 (proven by the 7-file manifest diff).
- **The coordinator session's process.kill (SIGTERM), accounted for**
  (finisher, from the coordinator's session record): after the Step 2
  in-place run, `kingmaker stop` hit the stale pidfile (the observation
  above), so the coordinator killed its own backgrounded start session
  (`proc_fbd0d50ba75e`) — process.kill tears down the whole tree — and
  then confirmed health down. An intended teardown of the test engine,
  not an external kill. The finisher reproduced the same stale-pidfile
  behavior in Boot A (the pidfile held the launcher wrapper's pid; the
  server answered on until its process was ended directly) — recorded as
  a recurring observation about `stop` under wrapped launches, still not
  graded as a unit defect.
- **Two exit-1 exec failures in the coordinator's recorded results —
  UNACCOUNTED.** The finisher searched the coordinator's session log and
  all four lane session logs; no exit-1 exec records appear in them in
  readable form, and nothing in the work trees shows damage attributable
  to a failed command (all manifests pass; all lane outputs are present
  and committed). What they were cannot be established from the records
  available; they are named here rather than silently dropped.
- Finisher's own error, no harm: a `pkill -f` pattern matched the
  finisher's own shell mid-cleanup (SIGTERM to self) during Boot A's
  stop. The engine tree went down with it, which was the intent; the
  Linux unit re-verified clean against its manifest afterward.

## Freeze readiness

NOT READY TO FREEZE for Step 3. What stands proven: the server side is
complete and run-proven in place — completion criterion (Leg 1,
DONE-PROVEN), gate-fix ride (Leg 4, DONE-PROVEN), and the migration hook
exercised end-to-end in the real Linux unit against both a healthy and a
poisoned pre-upgrade store (Leg 3 engine half, DONE-PROVEN). Both unit
trees are built and manifest-clean at 4.5.2.

What still blocks the freeze, by name:
1. **Leg 2 Swift surface + Leg 3 Swift half are uncompiled** — no swiftc
   on this VM. The Mac-seat compile (checklist in app-work) is part of
   Step 3's app assembly; until the typecheck passes, the app side of
   4.5.2 is source, not a build.
2. **Linux archive WALL (EDQUOT)** — no 4.5.2 archive exists, so the
   from-tarball install leg is unrun and no site slot values exist.
3. **Item 6 (Brain Library index 404) open** — NO VERDICT; the lane
   never filed.
4. **Item 7 in-product pull WALL** — needs the weights-release upload
   (owner tap / GitHub lane) and a pull-path lane that does not exist
   yet; the seat staging script is the interim route.
5. **Windows unit content-verified only** — no Windows guest; same grade
   as 4.5.1.
6. Item 5's Mac leg and full Linux installer run are seat-pending
   (fixture-grade as filed).

The Step 3 assembled test (THE REEL BAR, owner-run) remains gated on the
assembled unit: engine units (ready) + the seat-compiled app carrying
Legs 2 and 3.
