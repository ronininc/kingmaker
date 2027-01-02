# Published record — read this first

This ledger is the Ronin ecosystem audit-clearance record of 2026-12-26, published in the open on 2027-01-01 by the owner's order. It is published exactly as written: no finding has been softened, re-graded, or removed.

How to read the grades. Every item carries the strongest evidence actually behind it, and the grade is never upgraded after the fact:

- **FIXED (fixture-grade)** — the fix exists and passed tests run against fixtures or a VM tree.
- **FIXED (source-grade, or as a patch)** — the fix exists as source, or as an authored patch a build seat must still apply, compile, and retest on the real hardware.
- **SEAT** — the remaining work can only happen on the owner's machines.
- **OWNER-ONLY** — only the owner can do it (a physical test, a key, a decision).
- **WALLED** — blocked on something outside the code.
- **PREPARED** — a package is ready and waiting on a release decision.

Nothing in this ledger is a ship claim. Production readiness is **not** achieved. The open items at the end of the ledger are the whole distance remaining, stated flat. The acceptance checklist that now governs the stack is published beside it (`ACCEPTANCE-CHECKLIST.md`), and the test record is published in `tests/`, indexed in this folder's `README.md`.

---
# Audit Clearance Ledger — 2026-12-26

Compiled from the eight lane DISPOSITIONS.md files in this folder. Evidence grades are stated per item and never upgraded: FIXED means the fix exists and carries the grade named (fixture, source, or patch). Nothing in this ledger is a ship claim. No lane declares production-ready. Nothing was pushed, merged, deployed, or published by any lane.

## Verdict

Every finding in the audit now carries a disposition. The fixable code defects are fixed at fixture, source, or patch grade. What stands between here and production-ready is no longer unknown work: it is seat work (compile, rebuild, retest on the Studio), Robbie's physical tests, and four owner decisions, all listed at the end.

## Launcher and pairing (detail: launcher/DISPOSITIONS.md)

- L01 FIXED in source (PR #45 diff verified: 0.4.3 persists the session before status resolution). Physical Pixel retest OWNER-ONLY, exact steps in the file.
- L02 FIXED, source-grade. Reachability separated from health; tests written, UNRUN on this VM (no JDK).
- L03 FIXED, source-grade. Screen-control gate removed from companion pairing; control stays OFF.
- L04 SEAT. Only one published Ronin Android APK exists (Armor companion 1.2.0, independently verified, hashes in the file). Seat publishes the remaining signed assets and builds owner-downloads.json from verified values only.
- L05 SEAT. Release protections verified in source; the signer pin file must be created at the first authorized signed release, then clean build and APK signer compared against it.
- L06 SEAT. main is 0.4.0, installed is 0.4.2, PR #45 head is 0.4.3; 0.4.1/0.4.2, HomeWidget, OwnerDownloads are absent from main. Merge sequence is the owner's.
- L07 FIXED, source-grade. Widget state generation-fenced; regression test written, UNRUN (no JDK).
- L08 FIXED, source-grade. Supervisor marks RUNNING only after the service answers a bounded probe.
- L09 FIXED, source-grade. Pair-link validation and staged failure states with truthful recovery; one-use authorization not weakened.
- L10 FIXED for link validation (HTTPS, private hosts only, no DNS at validation); broader platform coverage SEAT.

JS suite on the modified tree: 180/182, the 2 failures environmental (no rustc) and identical on the pristine tree.

## Solomon / TSS (detail: solomon/DISPOSITIONS.md)

All fixes on local branch audit-clearance-2026-12-26 (commit 76c7f8a) against the Dec-20 VM snapshot. 13 test files re-run green by the lane lead. All evidence unit/fixture-grade against the real fixed modules. Drift caveat: the 20 changed files must be re-diffed against current TSS main before any push.

- S01 (P0) SEAT. Source pairing policy verified sound (one-time codes, direct local peer only, 10-min TTL, burn after 8 wrong guesses, TOFU pinning). The defect is the stale installed Studio bundle. Work order WO-S01: rebuild at the seat, grep the built bundle for the policy markers, re-pair the Pixel. Host/origin protection untouched.
- S02 FIXED. Tool-catalog TTL cache now invalidated on live-web connect/disconnect; the up-to-5s rejection window is closed. Test fails without the fix.
- S03 FIXED. Three fail-closed cancellation re-checks in heavy-job admission, the last immediately before lease creation.
- S04 FIXED. 20-minute hard max-hold with force-release and queue drain; quarantine behavior preserved.
- S05 FIXED. One-time vault approvals now expire at 10 minutes; expired approvals resolve DENIED.
- S06 FIXED. Durable audit-write failures now reject the device action instead of reporting sent with no record.
- S07 FIXED (one leg fixture-grade, labeled). Finite, bounded validation at every estimate boundary; valid-input output byte-identical to pristine.
- S08 FIXED. Central provider-egress guard wraps every adapter at the registry (all 13 built-in types, execute and isAvailable). Named gap: the separate mobile-backend registry is outside the choke point, unchanged, stated in the file.
- S09 FIXED. Voice files restricted to owner-approved roots, .wav with RIFF header, size and duration bounded, enforced at the shared choke point.
- S10 FIXED (fixture-grade). Desktop debug log no longer writes raw voice text; lengths only unless an exact env flag is set.
- S11 PARTIALLY FIXED + SEAT. Readiness now probes the engines the runtime actually prefers (Kokoro-ANE, Parakeet); WO-S11 covers on-disk verification at the seat, including one open question only the seat can settle.
- S12 FIXED. Hermes readiness is a measured state with a timestamp; no more default-true.
- S13 WALLED. Every TSS workflow run Dec 24-26 failed with zero steps executed, so no diagnostic output exists anywhere. Cause not claimed. Unblock: owner-level look at the GitHub Actions account.
- S14 WALLED. Physical proof owed, gated on S01: paired Pixel speech round trip, mic-denied fail-closed run, captured hybrid-PQC handshake receipt.

## Scripture Armor (detail: armor/DISPOSITIONS.md)

Fixes committed in the lane tree, one commit per finding. 8/8 checks pass on this VM (Node v24.22.1). Publish hold untouched.

- A01 FIXED (fixture-grade). Arsenal confinement verified fail-closed on this VM; the inconsistent surface was the review execution default, closed by A02.
- A02 FIXED (fixture-grade). Uploaded-file execution pass is opt-in only, default off; every dashboard call site is static-only; skipped executions are recorded with the reason.
- A03 FIXED as a Swift source patch, seat compiles and retests. The JS updater was proven sound; the real gap was ArmorUpdateHelper accepting any validly signed bundle. It now requires a TeamIdentifier match with the installed bundle.
- A04 FIXED as a Swift source patch, seat compiles and retests. Rollback is verified before it is claimed; failure reports ROLLBACK FAILED with the backup path, no relaunch.
- A05 WALLED. No matching defect exists in any VM source (scan, aggregators, ledger, dashboard, gate scanners all searched). The audit's synthetic fixture exists in no local tree. Work order asks the seat to hand back the fixture from the signed QA build. No guess-fix was made.
- A06 FIXED (fixture-grade) + OWNER-ONLY remainder. First trust now enforces owner-confirmed peer fingerprints. Robbie confirms the server peer's fingerprints at provisioning.
- A07 FIXED as a Swift source patch, seat compiles and retests. Unparseable vault registry bytes are quarantined, never overwritten; a save that cannot preserve them throws. Daemon-level regression is a named seat step.
- A08 FIXED (fixture-grade). Dedup now keeps the strongest severity; the other two dedup paths verified already correct.
- A09 FIXED (fixture-grade). Update staging aborts mid-stream at the signed size; scan reads enforce a 32 MiB pre-read bound with truncation stated.
- A10 SEAT. Pairing/persistence state in the native apps; VM surfaces checked and clean.
- A11 FIXED (fixture-grade). Real defect reproduced: a mid-flow failure permanently wedged paid activation. Verified entries now resume; tampered entries still refuse. Tested with a real generated PQ identity.
- A12 SEAT. Protected export lives in the standalone app repos, not in VM sources.
- A13 SEAT. Mac scan session lifecycle lives in the native app.
- A14 PARTIAL. New regression suite covers A01/A02/A03/A06/A08/A09/A11.
- A15 GATE: NOT CLEARED. A01/A02/A03 are corrected in source with fixture-grade tests; the gate requires retest on the signed builds. Scan-only is not declared production-ready.

## Ronin CRM (detail: ronin-crm/DISPOSITIONS.md)

Both builds fixed: the standard build and the strict build (found on branch dot/dedicated-crm-strict-pqc-102-20261226; web files byte-identical to main). Proof: 17/17 standard and 14/14 strict checks executed in this VM against the real transpiled code, both failing at the first check on unpatched sources; 9/9 new repo tests; tsc and lint clean on both. One pre-existing connectors.test failure is identical before and after. Nothing pushed.

- R01 FIXED (both builds). Error taxonomy replaces the fake logout; schema validators on /me, Brief, and Wall; explicit error and retry gate instead of a false sign-in screen.
- R02 FIXED (both builds). Sign-out now proves revoke before clearing the UI; unverified keeps the session on screen flagged still-live. One seat follow-on: persisted pending-revoke flag needs a dev build to verify.
- R03 FIXED. WebView admission was a string prefix check that admitted look-alike origins into the session-cookie WebView. Now exact parsed-origin comparison. The strict build mounts no WebView at all, by design.
- R04 FIXED (both builds). Refresh fencing and labeled stale state.
- R05 GAP CONFIRMED, safe path already in place. The strict build renders explicit unavailable screens for Money and Seeker, no WebView fallback, protection not weakened. Native parity is seat product work with an exact work order.
- R06 FIXED (status handling). Connect panel shape-checks everything and reads "Could not check" on wrong shapes. Live connection verification is not a code state; it needs a real agent heartbeat, and the file says so plainly.
- R07 FIXED. Both PWAs carry explicit offline banners worded to their real behavior, with cache-bust bumps.
- OWNER-ONLY: none. WALLED: none.

## OroSolu CRM / Mia (detail: orosolu/DISPOSITIONS.md and WORK-ORDERS.md)

Six patches, each verified to apply cleanly to orosolu-crm main and reproduce the tested files byte-for-byte. Patched tests 29/29; originals fail on exactly the audited behaviors. Evidence synthetic throughout, labeled. Nothing pushed or deployed; Ronin CRM untouched.

- O01 FIXED. Health closure now requires a healthy grade no more than 15 minutes old with a clean recent Clover sync; WATCH no longer closes anything.
- O02 FIXED. Mia's plan parser enforces typed inputs; malformed replies fall back to the deterministic plain plan, so the human Approve gate only sees well-typed plans.
- O03 FIXED. Cloud fallback is gated per call (localOnly / cloudOk) behind an owner setting; draftPlan now passes localOnly.
- O04 FIXED. The service worker refuses no-store responses and awaits cache writes.
- O05 FIXED (alerts surface). Read failures now report unavailable instead of a false all-clear; residuals named, not hidden: the client render half is WO-1, the same swallow pattern in two sibling files is WO-2.
- O06 OWNER-ONLY. Repo tree confirms PWA-only, zero native surface. A native release requires a scope ruling, OroSolu-held store accounts and signing, a macOS build seat, and push migration. It never goes inside the Ronin Launcher.
- O07 WALLED. 97 of the last 100 Deploy Oro runs failed with zero steps executed; no step output exists to read. WO-3 names the seat diagnostics order. A re-run is a production deploy, owner's order only.

## Standalone apps (detail: standalone/DISPOSITIONS.md)

Fixes on local branch audit-clearance-2026-12-26 with patches exported. Every fixed item has regression tests that fail on the baseline and pass with the fix. All test data synthetic.

- P01 FIXED. ARV comps: future-dated sales rejected, impossible dates rejected by real-calendar round-trip, duplicate parcels deduped by APN. Suite 4/4 to 7/7.
- P02 FIXED. Sort admission is an explicit frozen allowlist checked before the SQL map; hostile values fall back safely. Suite 8/8.
- P03 FIXED. Flips date normalization closed with a calendar-day round-trip gate. Suite 3/3 to 4/4.
- P04 WALLED. Homes and Flips are Worker backends only, zero GitHub releases; no signed phone build exists to verify.
- P05 SEAT. Stock CRM source exists only as a Studio snapshot (all 143 ronininc repos enumerated; the Armor lane reached the same conclusion). Exact work order with the synthetic regression in the file.
- P06 WALLED. Stock brain link, billing, and protected export are unbuilt product work in an unreachable source tree.
- P07 FIXED. Fitness restore refuses future-schema and versionless backups whole, goals included. Suite 29/29 to 31/31.
- P08 FIXED. Malformed stored pieces are quarantined with raw text preserved instead of silently dropped. Honest label: the storage wiring is source-verified only; the predicate is unit-tested.
- P09 SEAT. Website Builder source is Studio-side only; exact work order in the file.
- P10 WALLED. Model Splicer is verified only at bounded QA size; the exact full-size closing test is specified in the file (protect, independent decrypt on a second machine, dual-signature verify, replay and negative runs, memory and time recorded).
- P11 OWNER-ONLY. The original Home 1.14 production signer is absent; the 1.17 test copy can never be an in-place upgrade of installed 1.14. Only the owner producing the original key, or formally retiring the 1.14 lineage, closes it.

## Ronin Home and Kingmaker (detail: home-kingmaker/DISPOSITIONS.md)

Constraint stated plainly: the two GitHub clones failed an execution-risk check on arrival, so no code from them was run, built, or tested. Every fix below is an authored patch file for the seat to apply and test; verification is source-inspection grade and labeled as such. 19 patches plus 3 authored test files.

- H01 WALLED. Public 1.14 cert b726bd9e (per TEST-RECEIPT-1.14.txt), repo main is 1.15 local source-only, the 1.17 test copy carries a separate identity, and no reachable source contains the production keystore. Unblocks only with the original keystore or the owner's decision to break signer continuity. No substitute signer presented.
- H02 SEAT. The Pixel OS app is a 20-line WebView shell with no grid to port onto; the workflow belongs in its served UI.
- H03 PATCHED (credential fields, one broken call site) + OWNER-ONLY physical proof. New defect found: H03b, AssistantActivity calls a StudioMesh method that does not exist.
- H04 OWNER-ONLY. Four separate setup gates; StudioMesh.AUTH is still the placeholder company.example.invalid with no build-time injection, so VERIFIED is unreachable from this clone.
- H05 FIXED (patch). Pairing input parser rejects invalid entries, preserves valid ones.
- H06 FIXED (patch). Touch-target and grid geometry corrections.
- H07 FIXED (patch). Hidden/pinned state preserved across reset and edit mode. New defect found in passing: Favorites Save wiped launch counters.
- H08 FIXED (patch, main half). GIF validation and decode moved off the UI thread; permission lifecycle remainder in the file.
- H09 FIXED (patch, code half) + OWNER-ONLY device interoperability matrix.
- H10 FIXED (patch + 3 new test files) + OWNER-ONLY resize device run. New defect found: request-code 701 collision.
- H11 WALLED. Keyboard parity gap scoped from source; predictive text additionally needs Robbie's privacy ruling before any build.
- K01 to K04 SEAT. The audit's corrected 0.1.18-owner/code19 Android source is not in the reachable public tree (the reachable app is an older source build). Work order: verify the four fixes in the Studio source and merge it to public so a re-audit can reach it.
- K05 FIXED (patch). Empty-host residency no longer admits unmeasured or oversized models.
- K06 FIXED (patch). Biggest-model fallback returns no-fit. The conflicting existing test is named with its exact correction (test/model-seat.test.mjs lines 30-33).
- K07 FIXED (patch). Weight hunter requires local-platform, budget-matched bench evidence, fail-closed.
- K08 FIXED (patch). Unknown generation speed cannot satisfy the minimum.
- K09 FIXED (patch). Candidate evidence validated before any download; honest fallback recorded.
- K10 FIXED (patch). Selector transport lifecycle made independent per request.
- K11 FIXED (patch). The listening label is no longer published before a live microphone exists.
- K12 FIXED (patch). Pairing errors are distinct and truthful. New defect found: raw TypeError on pairing network failure.
- K13 FIXED (patch). Per-call generation separation; prior turn cancelled.
- K14 FIXED (patch). Microphone no longer stays live or openable while backgrounded.
- K15 FIXED (patch). Docs corrected: temporary reply WAVs exist. The docs previously claimed no audio is ever written.

## Core routing and release gates (detail: core-gates/DISPOSITIONS.md)

- G1 PREPARED. The Kingmaker runtime pins brain-library commit a82efc2f (2026-11-08 snapshot, 48 models). The published catalog has 50. Missing from the shipped pin, exactly: muse-glimmer-1.5 and zefancai-open-jev-2b-merged-abliterated, the scanner battery itself. Refresh package prepared locally with byte-exact targets and a one-line pin change; validation 30/33, the 3 failures proven to be the validator's own stale checks tripping on the new Glimmer entry. The catalog carries no signature; the refresh ships only inside a reviewed, signed Kingmaker release on Robbie's tap.
- G2 PREPARED + SEAT remainder. Bench linkage record written: all four cited bench sets are Apple M5 Pro; 39 of 50 models have bench records, 11 have none, both Glimmers included. MemPalace records are not enumerable from this VM and no catalog entry cites one; the seat work order is in the file.
- G3 WALLED. Latest runs fail in all four repos (Launcher 97 runs, TSS 2,797, Ronin CRM 82, OroSolu 140) with zero steps exposed for every job. No step-level cause exists in the metadata. Diagnosis needs account-level Actions visibility only the owner can inspect. Until then, no hosted check in these repos can serve as a release gate.
- G4 OWNER-ONLY. Kingmaker 4.6.4 is a draft carrying only manifest, signature, and checksums; the full payload sits in a separate transfer draft, which is not a substitute. Proper release: payload attached to the official release, checksums and signature verified with signer continuity against 4.6.3, a decision on the G1 refresh, then Robbie's publish tap.
- G5 WALLED. Launcher v0.4.0 is one macOS arm64 dmg and nothing else; Armor v1.4.2 is one macOS dmg (Windows/Linux 1.3.1 staged locally Dec 20, never uploaded; Android is QA on draft PR #81); TSS has no current signed release on GitHub at all. Closing requires signed per-platform builds from the build seats plus Robbie's tap.
- G6 PREPARED at catalog level + open proof named. The Launcher catalog lists Kingmaker, Hermes, and OpenBot as first-class base apps, and contains no OroSolu card and no Solomon entry (standing gate verified holding). Not verified and not claimed: Hermes or OpenBot installed, running, or connected anywhere live; voice runtime live; provider connectors connected. Those are Studio-seat health checks requiring owner consent.
- G7 CONFIRMED. The audit's pass stands: exactly 9 published Brain Library model releases, each carrying model.json, Modelfile, and its GGUF parts.

## What remains, by whose hand

### Robbie's decisions (4)
1. H01/P11: produce the original Home production keystore, or formally retire the 1.14 lineage.
2. H11: privacy ruling on predictive text before any keyboard build.
3. G4: Kingmaker 4.6.4 release, including the include-or-defer call on the G1 catalog refresh.
4. O06: OroSolu native scope ruling (partner-side accounts and signing).

### Robbie's physical tests (3)
1. L01: Pixel pairing retest on Launcher 0.4.3, exact steps in launcher/DISPOSITIONS.md, control OFF.
2. S01 then S14: Studio rebuild and re-pair, then the Solomon speech and hybrid-PQC handshake proof.
3. A06 remainder: confirm the server peer's fingerprints at provisioning.

### Robbie's account-level look (1)
- G3/S13/O07 share one root unknown: GitHub Actions runs fail with zero steps in four repos. Only an owner-level look at the Actions account (billing, permissions, runner state) can open it. Until it opens, hosted CI cannot gate any release.

### Seat work (Studio), all with exact work orders in the lane files
- Solomon rebuild (WO-S01), Solomon on-disk voice verification (WO-S11), drift re-diff of the Solomon branch against current TSS main before any push.
- Armor Swift compile and retest (A03, A04, A07), confinement suite on the Mac build, A05 fixture hand-back, A10/A12/A13 native work.
- Launcher: run the written Kotlin/Rust tests (gradlew, cargo), create the release signer pin at first authorized release, publish remaining signed Android assets (L04), merge sequence for main (L06).
- Stock CRM (P05) and Website Builder (P09) fixes in their Studio trees.
- Kingmaker: apply and test the 19 patches, verify K01-K04 in the Studio Android source and merge it to public.
- OroSolu: WO-1 and WO-2 residuals, repo suite before any merge.

### Gates that stay shut until the above lands
- A15: Armor scan-only is not certified; the publish hold stands.
- G5: no cross-platform delivery claim until signed per-platform builds exist and are verified.
- No PQC claim beyond a verified transport or protected workflow, anywhere.
