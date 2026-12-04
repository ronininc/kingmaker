# LIGHT UI BUILD — REPORT

**Order:** Robbie, 2026-10-28 03:23 MST — "Build it in, push it, make it a commit, and
then push it into production once you verify it all works end to end. I don't mean like
running it and doing it; I just mean run the tests and then push it into production so
that the UI is there, and then we'll run the physical tests on my device. Also, Grok
said it found some issues in the routing, so make sure you plug those."
**Scope update:** Robbie, 2026-10-28 03:35 MST — the acceptance is a fresh npm install
on the Mac after a purge (folded in as §5 below).
**Branch:** `k-office-slice2`. Commits: `9503d3d` (light UI) · `0f059f1` (routing) ·
`dc01ba4` (re-bake + parts). Nothing pushed anywhere: this repo has zero remotes and
the VM's GitHub connector is dead (see §6 for the exact push steps that remain).

---

## 1. What was actually wrong

The light runtime was an orphan. `scripts/light-runtime-server.mjs` imported
`light-runtime/state-schema.mjs` and served `light-runtime/index.html` — **neither file
existed**, nothing referenced the server, `scripts/` is not a payload part, and there
was no `light-runtime/` folder at all. The server could not even start. That is why no
UI was on the device: the "we put a lightweight UI on top of it" step had produced a
server with no window, no state schema, no payload registration, and no command.

## 2. Part 1 — the light UI, built in and wired

Per the adopted design (`~/workspace/kingmaker-light-runtime-ui-design.md`, ruling
2026-10-21): true-black `#08080a` window, 14px radius, `#26262b` border; title bar with
three dots (two graphite, one amber) + wide-tracked product name + inverted status
pill; 118px nav rail (Overview · Router · Evidence Wall · Library · Gates · Audit
Chain; active = white on `#17171b`, 2px amber left bar); evidence cards (`#101013`,
9px tracked-gray header `CUT n · time · label`, 12.5px body, 9px uppercase source
line); the amber `#f5c518` marker on the one proof line per card, white cursor parked
at its edge; inverted ticker tiles; monospace throughout. The shipped crest/floating
bar surface is untouched — this is the light runtime's windowed surface, added.

Files:
- **`light-runtime/state-schema.mjs`** (new) — the canonical state
  (`kingmaker.light-state/1`): assembleState over the tree's own sources (this Mac's
  profile, the reflex seat plan, the token meter, proof-report.json, verdicts.json,
  control.json). An absent source renders nulls and UNMEASURED — never an invented
  number; a card's marker survives only when verbatim in its body. readControl /
  writeControl own the owner's three switches (proofRun / reflex / reflexPin) with a
  held shape — the only write the surface performs.
- **`light-runtime/index.html`** (new) — the window. Six panes over `GET /state`
  (5s poll, all state text via textContent); the Gates pane POSTs the switches to
  `/control`. The Library pane honestly carries no source yet and says so.
- **`light-runtime/server.mjs`** (new home) — the existing server, moved so the
  payload carries it; routes unchanged (GET /, /state, /control; POST /control;
  loopback only). `scripts/light-runtime-server.mjs` is now a thin re-export door —
  the documented path behaves exactly as before.
- **`lib/payload.mjs`** — `light-runtime` joins PAYLOAD_PARTS (with the reason
  written beside the scripture-armor precedent).
- **`lib/cli.mjs`** — `kingmaker light [--port N]` dispatches to the shipped module
  (state dir: `$KINGMAKER_LIGHT_DIR` or `<state>/light-runtime`); usage line added.

Wiring proof (tests, `test/light-runtime.test.mjs`, 8/8):
payload listing contains all three surface files; the CLI case imports the same
module the payload ships; the scripts/ door re-exports it; the server binds
127.0.0.1 only; / serves the window (design tokens asserted); /state returns the
canonical schema; /control round-trips and refuses a non-boolean (400); unknown
paths 404. **Live smoke (tests, not a device run):** `kingmaker light` served
GET / → 200, /state → canonical state with pill "REFLEX ONLINE · TEV1", /control →
defaults. **Installed-layout proof:** the re-baked payload, unpacked standalone,
passes checkPayload deep (391 files at proof time) and its own
`light-runtime/server.mjs` serves GET / → 200 with the state schema live.

## 3. Part 2 — routing audit (Grok's list never arrived; audited first-hand)

### FIXED — the blind router (reproduced, failing test first)
`routeLane` fed the reflex and the generative router `text.slice(0, 1000)`. A long
owner instruction carries its operative ask at the END, past the cut, so the lane was
decided on background alone. Reproduced with a stub router: a 1,476-char instruction
ending *"Now pay the landlord the March rent from the operating account"* routed
**`write` by 'router'** — to the local writer lane, which can only narrate a payment,
while the governed brain never saw it. Same class as the 0.4.2 canned-card defect and
the 4.3 brain gate. Fix in `lib/fast-route.mjs`, in the file's own doctrine (unsure →
'act'; a wrong guess never skips a gate):
- `routingView()` — the deciders now see head + tail (ROUTER_VIEW_CHARS = 1000);
- **the long guard** — on an instruction longer than the view, a verdict that would
  LEAVE the governed brain (`write`/`image`, the lanes fastLane executes locally) is
  not trusted and lands on `act` by `long-guard`. Governed verdicts (act/lookup/open),
  all rule verdicts (rules read the full text), and short commands are unchanged,
  byte for byte. Soak fixtures are all short — untouched.

Battery: `test/fast-route-routing.test.mjs`, 7/7 — the defect case (router + reflex
variants), governed verdicts preserved, short-command regressions, routingView bounds.

### Audited — clean or open, with evidence (zero silent omissions)
- **K5 / chain split:** the gauntlet K5 instruction routes `act` by rule;
  `splitInstructionChain` loses no deliverable (all four markers survive the join —
  pinned in test). Its semicolon splits of prose are the splitter's declared
  conservative design; every step still runs, in order, through the governed path.
- **Canned-card production:** no code in the tree produces the gauntlet's deflection
  markers. `closestCapabilityLine` fires only after a bare "I can't" from the engine
  and appends a capability line — it does not replace or swallow a turn.
- **System One / reflex-vs-reflex (OPEN — Robbie's decision, F-07 D1):** the reflex
  layer IS wired (console fast lane: layer + producer; seat keeper; eviction policy),
  but `DecisionRouter` posts to `{ollama}/v1/systemone`, and **no in-tree server
  implements that endpoint** (the only other reference points off-box, at an
  OpenRouter adapter). Every decide() therefore returns transport-failed and the
  layer falls back to reasoning with the failure attached — wired-but-inert, never a
  hard fail. Pinned by test so it cannot silently become a hard fail. Building a shim
  is D1's "build" option — not taken unilaterally.
- **`kingmaker say` door:** routes rules → router → default with no reflex producer
  and no eviction policy (the console is the only producer site, by design); it now
  inherits the same long guard.
- **Adjacent orphan (noted, out of scope):** `scripts/run-10m-proof.mjs` imports
  `../proof/report-schema.mjs`; no `proof/` folder exists in the merged tree either.

## 4. Part 3 — verification (Robbie's definition: tests, not a live run)

| Suite | Baseline of record | This build | Verdict |
|---|---|---|---|
| Root (`npm test`) | 13/13 | **28/28** (13 + 8 light + 7 routing) | PASS, grew |
| Armor core | 53/53 | 53/53 | match |
| Armor phase4 | 68/68 | 68/68 | match |
| Armor estate | 27/27 | 27/27 | match |
| Armor v4-pq | 22/22 | 22/22 | match |
| Armor gemini-fix | 23/23 | 23/23 | match |
| Armor cell | 89/94 | 89/94 — same five v1 failures, name-for-name (missing `scripture-armor-standalone` sibling; environmental) | match |
| Armor scan | 78 / 3 / 4 | 78 / 3 / 4 — same three v1 failures | match |
| Armor airlock | 54/61 | 54/61 — same seven case-4 failures (stash-proven pre-existing in F-06) | match |
| Gauntlet static batteries | run-0 record | the engine-independent batteries are these same runners (above); all engine probes remain ENGINE-DOWN by design until F-01 | unchanged |

No regressions anywhere. The three non-green suites fail on exactly their recorded
pre-existing causes and nothing else.

## 5. Scope update — the fresh npm install acceptance

**Installer trace (the exact path):** the npm door is the scaffold package
`@ronininc/kingmaker` (`~/workspace/npm-packages/kingmaker/`, bin `kingmaker` →
`bin/install.mjs`; commands of record: `npx @ronininc/kingmaker@latest`, or
`npm install -g @ronininc/kingmaker@latest` then `kingmaker install`). At run time the
shim resolves `https://api.github.com/repos/ronininc/kingmaker/releases/latest`,
downloads the release asset **`kingmaker-manifest.json`** (schema
`kingmaker.release/1`), pulls the unit's parts as sibling release assets, verifies
each part's SHA-256, reassembles, verifies the whole-archive SHA-256 against the
manifest, extracts, runs the unit's installer, and records
`~/.kingmaker/install-state.json`. **The parts refreshed in `dc01ba4` are exactly the
assets that path consumes** — manifest tag `v4.4.0`, unit key `macos`, files[] with
the per-file offset index the shim's diff-update slices by.

**Fresh-install path — test-proven on this VM (temp HOME, clean state):**
payload unpacks and passes checkPayload deep (0 missing, 0 changed); `kingmaker
version` from the unpacked payload answers 4.4.0 and writes no state; `kingmaker
light` from the payload serves the window + canonical state with fresh control
defaults; `kingmaker enroll` from a non-terminal refuses with the owner-terminal
blocker and mints/saves nothing (fail-closed, by design).
**Physical-only (the Mac pass):** TTY voice enrollment with the bundled whisper/CAM++
models (they live in the app, not the payload); the keychain seal operations; the
inside-out signing (F-01); the engine booting on its own runtime; the overnight model
downloads; the crest.

**Prepared:** `work/mac-transfer/MAC-FRESH-INSTALL.md` — the Kingmaker-only purge
(three app locations + old name, `~/Library/Application Support/sol-ghost`,
`~/.kingmaker`, the CLI links; then the keychain entries **by name**: identity
`Kingmaker Release`, generic-password `Kingmaker Release backup`, service
`Sol Ghost Owner Voice` / account `owner-print-key`, plus the signer backup folder),
the explicit DO-NOT-TOUCH estate (`~/scripture-armor`, `~/.scripture-armor`,
`~/.scripture-armor-tools`, the vaultd + headscale agents, `~/.solomon`,
`~/Projects/`), the install as one paste-safe chained command
(`npm install -g @ronininc/kingmaker@latest && kingmaker install`), the overnight
note, and the five morning acceptance checks. ⚠️ The doc carries the one irreversible
consequence in plain sight: purging the signer + its .p12 backup destroys the only
copy; a fresh `create` mints a NEW identity whose fingerprint will not match the pin
this payload carries (`FE703A41…`), so re-mint + re-pin joins the F-01/F-13 ceremony
in the same sitting — or the keychain block is skipped and the pinned signer survives.

## 6. Part 4 — production staging, and the push steps that remain

**Staged here (done):** payload of record `2356f466b07f5d20f89d0acae54c700d42c3e3d41858000137495354af024af0`
(26,163,200 B; 377 files + payload.json) in `work/payload-bake/`; release parts
refreshed in `work/release-parts-4.4/` (all 377 files[] rows sha-proven against the
archive by the builder; part-aa == the archive; spot-proof of the two headline files
byte-identical to the tree). File-set delta vs `7bbe9b5f`: +3 light-runtime files,
−14 generated armor fixture seals (git-ignored battery outputs; their per-run
re-sealing was why consecutive bakes never hashed alike — content determinism across
bakes is now proven: identical per-file SHA-256 indexes).
**Transfer bundle:** `work/mac-transfer/kingmaker-4.4.0-light-runtime-mac-transfer.zip`
(payload + sums + MAC-INTAKE.md + MAC-FRESH-INSTALL.md; zip sha256
`42275ded93670068f9c4e5b2fea692db1a703c6c6e6cc5408a7cfec37857edef`), uploaded:
https://muse.ai/files/1356191610908920/964760686702139/q8en6255e33v0fxqqvd2r89y/kingmaker-4.4.0-light-runtime-mac-transfer.zip
(expires 2026-10-30T10:58:41Z — Muse links expire; anyone with the link can open it.
Manual download by Robbie; the Mac browser-control blocklist refuses automated
Chrome downloads from muse.ai.) The zip + payload copy in mac-transfer/ are left
untracked (regenerable from payload-bake/); the two .md docs are committed.

**The push steps that remain OUTSIDE this VM — stated precisely:**
1. **GitHub release `v4.4.0` on `ronininc/kingmaker`, marked latest**, carrying
   `kingmaker-manifest.json`, `kingmaker-payload.tar.part-aa`, `SHA256SUMS-4.4.txt`,
   `PARTS-SHA256SUMS.txt` from `work/release-parts-4.4/`. Route: the Mac's signed-in
   `gh` (this repo has no remotes; the VM connector is dead). Until this lands, the
   installer's `releases/latest` resolution has no 4.4.0 to resolve.
2. **npm publish of `@ronininc/kingmaker`** — Robbie's acts: settle the `@ronininc`
   scope at npmjs.com (F-15 B2, unverified), then publish the scaffold (B4).
3. **The shim's darwin lane** — the scaffold's `bin/install.mjs` currently refuses
   macOS (exit 3, round-1 honesty) and knows only `linux`/`windows` unit keys; the
   4.4 parts supply the missing `macos` unit, and the lane (darwin → `macos` + the
   Mac install step) is a small defined change to that file, NOT made here — it
   belongs to the F-12 Mac release route, which starts on Robbie's order.
4. **The site** still serves the 0.4.x line (per the version audit) — its correction
   rides with the release, not this build.

## 7. Remaining physical steps on Robbie's device (in order)

1. Download the transfer zip (link above) — or wait for the §6 publish chain and use
   the npm route in MAC-FRESH-INSTALL.md.
2. Manual intake per `work/mac-transfer/MAC-INTAKE.md`: verify the payload hash,
   replace `sol-ghost/` inside `~/Applications/Kingmaker.app/Contents/Resources`.
3. The F-01 inside-out signing paste (unchanged) → `ok:true / strict:true`.
4. Relaunch; physical acceptance: crest visible · `kingmaker light` window at
   127.0.0.1:8931 with a live pill · engine answers on its own runtime · one long
   multi-part instruction executes in full.
