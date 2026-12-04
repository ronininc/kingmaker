# 4.3 ASSEMBLY — Mac runbook (prepared 2026-10-24, Muse)

Tree of record: **ronininc/kingmaker-private main @ `759811b9`** (refresh + consolidation + fix-list fold all landed and read-back verified). Signing identity: **D4D40C38…** (pins committed in public `f4912807` + private `5f8d43ba`). Launcher: `ronininc/ronin-launcher` @ `40ae309` (multi-key verifier).

Rules for the sitting: proof only counts in the shipping layout; a FAIL line is the headline; Muse verifies each step's output via the bridge before the next step runs. Robbie's hands: Terminal commands + ONE keychain tap at signing. Everything else is Muse-checked.

## Step 0 — Disk (Mac, first)
- `df -h /` — need comfortable headroom (the lean install + model pack + build artifacts; the 20 Gi floor from the cleanup ruling).
- If under: `sudo tmutil thinlocalsnapshots / 100000000000 4` (purgeable APFS snapshots were pinning the freed 16 GB on 2026-10-23). Re-check `df -h /`.

## Step 1 — Sync the checkouts (Mac)
- sol-ghost: pull to current. Confirm `package.json` version reads 4.3.0 (verified 2026-10-23).
- kingmaker-private: clone/pull to `759811b9` in a Mac checkout (this is the assembly source — engine included via its `solomon/` import, now current TSS except the 10 held transport-lock files).
- Confirm the engine-src wiring sol-ghost expects (`KINGMAKER_ENGINE_SRC`) points at the private checkout's `solomon/` tree. Muse verifies paths via bridge reads BEFORE any build command runs — no building on a guessed layout.

## Step 2 — Dependencies + typecheck (Mac, in the private checkout)
- `npm install` (regenerates package-lock.json from the merged package.json — the consolidation follow-up; pulls the Electron ^46 line for the Node pin).
- `npm run typecheck` (tsc --noEmit over contracts/ + runtime/ — the consolidation's owed proof).
- `npm run test:os` (the two wired os suites: federation-collector, record-of-dissent).

## Step 3 — Full suites in the complete checkout (Mac)
- Private's own suite runner + the solomon server suites — esp. conversation-service (stand-down + degrade paths) and key-handoff (per-audience gate) suites against the fold's changes, plus the core-pack and turn-chain harness checks.
- Any red suite stops the chain; the failure is the headline.

## Step 4 — Ghost build with the staged dist (Mac)
- Build the frontend dist, then the ghost package (`package:ghost` path per the fold). The packaging now THROWS if `app/dist/index.html` is missing — a throw here is the gate working, not a nuisance.
- The ghost build's `assertBundledNodePatched()` must pass (bundled binary's own Node >= 24.22.1 — the Electron 46 line; if the installed Electron resolves to a 45 build, STOP: the assertion failing is a FAIL headline, not a warning to bypass).

## Step 5 — App + installer + launcher (Mac)
- `scripts/build-app.sh` + `scripts/build-installer.sh` → Kingmaker.app, Kingmaker Installer.app (per MAC-SITTING §1).
- Ronin Launcher rebuilt from the launcher tree @ 40ae309 line (0.3.1's verifier was the stale trust anchor; the rebuilt launcher verifies against the append-never-replace bundle).

## Step 6 — Sign (Mac; Robbie's ONE tap)
- `scripts/release-parts.mjs` with the offline key → signed manifest with issuance provenance. Keychain approval for the D4D40C38 identity = Robbie's tap, once.
- `inspectApp` on the final bundle must PASS and report `bundledNode` >= 24.22.1; bundle must contain `kingmaker-runtime/app/dist/index.html`; `solomon-runtime` anywhere in the bundle = FAIL.
- Notarization: NOT in this release (Apple Developer enrollment purchases at payday, Oct 30/Nov 1). This build ships self-signed under the new identity; 0.4.2 owners re-grant permissions once (accepted consequence, on record).

## Step 7 — Publish + flip + acceptance (in order, no shortcuts)
- mirror-v2 → kingmaker-releases bucket; `latest.json` flips LAST.
- Tell Robbie "go download it" — the promise on record.
- Site flip ronininc.org/kingmaker ONLY after Robbie reads the full copy (incl. fleet-learning OFF/opt-in correction).
- Acceptance sitting per MAC-SITTING §2–§3: fresh download → install (LEAN + STREAM) → launch → read → replicate byte-for-byte → ask → improve → finished product; TTFT measured; **four-modes probe battery** from the chat bar (individual / grouped / pipeline / production loop — production loop needs the signed ronin add-on present, the fold's named remainder); connection persistence across a restart; long-instruction execution (no canned card).

Deferred/owed proofs that ride along (RUNWAY §4): reflex live on /v1/systemone, real 8 GB bench, co-residency RSS, disk audit line. Each is a checklist line at the sitting, not a blocker for the build itself unless it fails.
