# Launcher + Pairing clearance — dispositions

Date: 2026-12-26. Lane: Launcher + Pairing (L01–L10) of the overnight ecosystem audit.
Rules kept: no pushes, no merges, no deploys, nothing public. Control stayed OFF everywhere. Nothing below claims a test ran that did not.

## Where the code came from

The fixes are based on the newest reviewed Launcher source that exists: draft PR #45 in ronininc/ronin-launcher, "Launcher 0.4.3: persist accepted pairing before optional Studio status", head branch `dot/android-pairing-durability-20261226` @ 81ffdf87f555389962a820cfb86c13dd90307eda, base branch `dot/launcher-private-listener-production-20261226` @ 37329955 (Launcher 0.4.2). `main` is Launcher 0.4.0 and does not contain the pairing work at all. Source was read through the GitHub API (tarballs, sha256 recorded below) because this VM has no git remote access to the repo.

- pr45-head.tar.gz sha256 9506b6a1ce59006388779de95e731480e8892bcdd45f0b5c60f3bc42afe68186
- pr45-base.tar.gz sha256 379993dc1c7251a0bf738799c9e48c50c4a420f84342c3ae785a5d96bdaa4873
- main.tar.gz sha256 90a351a9e12266831546ff8cc5f8868e9ff9ef16f4d9a8266f4e75bfcae31333

Working clone: `work/` in this folder, branch `audit-clearance-2026-12-26`, initial commit 594c43b = PR #45 head exactly as downloaded. Fix commits: 8065b01 (L03), 7563c51 (L08), 23588da (L02+L09), 0b98e1a (L07), 8aa4a77 (L10). Local only; nothing pushed.

## Toolchain truth for this lane

This VM has node and python3 only: no JDK, no Kotlin compiler, no cargo, no rustc, no Go. Kotlin and Rust fixes are therefore source-grade: written against the repo's own patterns, covered by tests added to the repo's own suites, and NOT compiled or run here. The one suite that could run did run: the app's JavaScript tests (see L05). Every Android/Rust test below is listed as UNRUN with the exact seat command that runs it. PR #45's own reported state (46 tests passed, one real-computer fixture skipped, Studio seat) is the audit's record, not mine.

Seat test commands (Mac Studio, in the PR #45 checkout after applying these commits):
- Android: `cd app/android && ./gradlew testDebugUnitTest` (NodeTest, HomeWidgetTest, ScreensTest, OwnerDownloadsTest, TouchTest)
- Desktop service: `cd app/node-control && cargo test`
- Tauri shell: `cd app/src-tauri && cargo test`
- JavaScript: `cd app && node --test test/*.test.mjs`

---

## L01 — P0 — Successful pairing reported as failure, session lost after optional health check fails

Disposition: FIXED in source (verified by diff), physical retest OWNER-ONLY.

Evidence the fix is real, from the base→head diff of PR #45 itself:
- Base (0.4.2) `Node.pair()` ended with `val n = node.copy(cookie = cookie); n.status().getString("name")` — the accepted session was used to make a status call synchronously, and any status failure failed the whole pairing after the one-use code was already consumed.
- Head (0.4.3) persists first: the comment in `Node.pair` states the rule ("Do not ask /status here... Persist this record first"), pairing returns the node with the issued cookie and an empty display name, `MainActivity` saves it via `store.add`, and name/status resolution happens later in `look()`/`Node.status()` under `NodeStore.observe`, which fences the in-memory record by cookie (`mine.cookie != n.cookie` → keep waiting) and by a version counter, so a late answer from a replaced session cannot overwrite it.
- PR #45's own description records the fixture reproduction (pairing accepted, status endpoint unavailable → session lost) failing before and passing after, with 46 tests passing on the Studio. That is the PR author's seat record; I verified the code change, not the run.

OWNER-ONLY retest (Robbie, physical Pixel; control stays OFF):
1. On the Studio, first check the existing enrollment: the audit recorded the Pixel already enrolled on the Studio (readback 05:10:04, 2026-12-26). If that enrollment is stale, remove the phone from the Studio's device list before retesting.
2. Install the signed 0.4.3 QA build on the Pixel (the build PR #45 produced; it is not on any public release).
3. On the Studio, show a fresh pairing invitation in Ronin Launcher. Do not turn control on.
4. On the Pixel, scan/paste the invitation and pair. Pass condition: the phone reports paired and shows the Studio in its list even if the Studio's status is slow to answer. A status failure must no longer report "pairing failed".
5. Force-stop and reopen the phone app. Pass condition: the Studio is still listed as paired (session persisted), and its name/status fill in on the next check.
6. Leave control OFF. If step 4 or 5 fails, note which step and the exact words on screen; that is the receipt the next fix needs.

## L02 — P1 — Slow optional dashboard health can show a connected Studio as unavailable

Disposition: FIXED (source-grade; tests written, UNRUN here — no JDK on this VM).

Root cause, read in source: `Node.call()` threw `IllegalStateException` for every non-401 HTTP answer, and `Reach.of` had no state for "answered but unwell", so a status refusal or a slow optional-service answer classified as AWAY ("Not reachable"). Only the widget path had a partial guard (it kept figures only when a previous answer was <15 minutes old); the app's own card had none.

What changed (commit 23588da, `Node.kt`, `MainActivity.kt`):
- New `Unwell` exception. `Node.call()` throws it, carrying the server's own error text, for any answered-but-failed request; `Node.status()` throws it when the answer is not a valid status.
- `Reach` gains `ANSWERS` ("Status unavailable", help: "The computer answers, but its status did not come through. It will be asked again."). `Reach.of` maps any `Unwell` in the cause chain to ANSWERS, after UNPAIRED (a revoked session still says so) and before CLOSED/AWAY. Reachability and health are now separate facts end to end.
- The Studio card's trouble line surfaces the server's `Unwell` message first, so a refusal is shown in the computer's own words, then falls back to the reach help.

Tests (NodeTest.kt, UNRUN here): the enrollment test now expects `Unwell` from a refused status; new assertions classify bare and wrapped `Unwell` as ANSWERS and keep OFFLINE ahead of it when the phone itself has no network. Existing widget behaviour for stale figures is untouched.

## L03 — P1 — Companion provisioning coupled to unrelated screen-control permission

Disposition: FIXED (source-grade; test updated, UNRUN here — no cargo on this VM).

Root cause, verbatim in source: `app/node-control/src/server.rs`, `companion_pair` opened with `if !app.access.control() { return plain(403, "Computer control is off on this computer."); }` under the comment "it needs control to be on". A paired phone could not get its Kingmaker/Solomon companion link unless screen control was enabled.

What changed (commit 8065b01, `server.rs`):
- The control gate is removed from `companion_pair`. The route still requires the paired-device session cookie and the same-origin check, so approval is now exactly "a device the owner paired, asking from the app" — least privilege for a link-issuing route. The screen route (`/screen` WebSocket) keeps its own control check; control still defaults OFF and nothing here turns it on.
- The router fixture test asserted the coupling (companion/pair → 403 with control off). It now asserts the request passes the removed gate and reaches the bridge decision: 409, because the fixture deliberately has no Kingmaker bridge. The test comment records that 403 was the bug.

## L04 — P1 — Download catalog cannot distribute all current Android apps from official releases

Disposition: SEAT (the code mechanism already exists and is owner-gated by design; what is missing is published signed assets and the owner manifest, both Studio/owner acts).

What exists in source (PR #45 head): `OwnerDownloads.kt` is a test-package-only catalog. The production app always shows an empty catalog; only the package `org.ronininc.launcher.test` may read a build-local `owner-downloads.json` asset (never in the repo), and every entry is verified at open time against the installed package or the downloaded APK itself: package name, versionCode, exact byte count, SHA-256 of the file, and SHA-256 of the APK's signing certificate. One malformed entry invalidates the whole catalog. This design is correct; it cannot be completed from this VM because the inputs are release acts.

Evidence of the gap, from my own read of the GitHub API on 2026-12-26 (releases and assets, 7 repos): exactly one published Android APK asset exists anywhere — ronininc/scripture-armor release `android-companion-latest`, asset `scripture-armor-companion.apk`, 12,572,087 bytes, published 2026-12-19. Zero APK assets in ronin-launcher (3 releases), kingmaker (22), TSS (3), ronininc-crm (15), solomon-releases (2); zero releases at all in ronin-os and Kingmaker-PIxel-Os. The repo's own `docs/RELEASE-HANDOFF-2026-12-25.md` agrees: Kingmaker 0.1.18-owner, Solomon 0.2.1-test, Armor 1.2.2 are local-only builds.

I downloaded that one published APK through the API and verified it completely: 12,572,087 bytes (matches release metadata), file sha256 bf9b2c56fcc1e16a4ec79b7cb33fc6aada94ae8c3feb18df7d59d8c93548cda0, APK v2 signing block present, signer certificate sha256 f5c7ceb8036b1fa26008876cfbc91b8d0048bf459cb079ffd19b3d9314b16f3a, package org.ronininc.scripturearmor.companion, versionName 1.2.0, versionCode 3. A ready-to-use manifest entry with those verified values is in `owner-downloads.verified-example.json` in this folder. Warning that travels with it: this is the old 1.2.0 build with a different signer from the owner's current local 1.2.2 (versionCode 5); it must not be presented as the current Armor.

Seat work order (Studio):
1. Publish signed release APKs as official GitHub release assets for the current builds: Kingmaker phone (0.1.18-owner or its successor), Solomon phone (0.2.1-test successor), Armor companion current build (1.2.2 code 5 or successor), and the Launcher phone app itself. Release signing keys only; no debug builds.
2. For each asset, record from the asset itself (not from build logs): package, versionCode, versionName, byte count, file SHA-256, signer certificate SHA-256.
3. Assemble `owner-downloads.json` with one OWNER entry per app using those values, put it in the test build's assets only, and run the OwnerDownloads tests plus a manual open of each entry on the test build. Any mismatch must empty the catalog; if it does not, that is a new bug, not a data problem.
4. Keep the manifest out of the public repo, per the design in `docs/RELEASE-HANDOFF-2026-12-25.md`.

## L05 — P1 — Release verification / clean-source checks and test coverage incomplete

Disposition: SEAT, with the parts that could be verified from here verified (below). What remains is inherently seat work: the signer pin and the release APK only exist where the keystore is.

Verified from this VM:
- `app/scripts/release-phone.mjs` already enforces, in code: clean git tree (`git status --porcelain` must be empty), local HEAD must equal a freshly fetched `origin/main`, release keystore permissions, and a pinned signer: it reads `app/android/release.cert-sha256` and refuses any key whose certificate SHA-256 differs. The pin file does not exist yet — by the handoff doc's design it is created from the first authorized release key, and until it exists no key can pass ("a spoiled pin lets no key pass", `release-phone.test.mjs` covers exactly that case).
- CI (`.github/workflows/launcher.yml`) runs on macOS: node tests, `cargo test` for src-tauri, bridge-fixture and node-control, and an Android job that assembles debug and runs the unit tests. The audit recorded hosted CI failures with no exposed step results; from here the cause is not determinable, and I do not guess at it.
- I ran the JavaScript suite from this VM against the PR #45 head tree: 182 tests, 180 pass, 2 fail. Both failures are `spawnSync rustc ENOENT` (update-outcome, update-watch) — this VM has no Rust toolchain; the identical failure occurs on the pristine downloaded tree, so it is environmental, not a code failure and not caused by this lane's changes (which touch no JavaScript).

Seat work order (Studio):
1. At the first signed phone release, create `app/android/release.cert-sha256` from the release keystore's certificate (`keytool -exportcert` / `apksigner verify --print-certs` on the built APK), commit it, and confirm `node scripts/release-phone.mjs` refuses a debug-signed APK and accepts the release APK.
2. Verify the clean-source property end to end once: clone the repo fresh, build the release APK from that clone only, and check the APK's signer digest against the pin and its versionCode against `tauri.conf.json` (rule: major*1,000,000 + minor*1,000 + patch).
3. Run the full local gate before any release: `node --test test/*.test.mjs`, the three `cargo test` suites, and `./gradlew testDebugUnitTest` — all on the Studio, where the toolchains exist.

## L06 — P1 — Installed version and Android app identity diverge from main

Disposition: SEAT. The divergence is real and measured; closing it is a review-and-merge act on GitHub, which this lane is forbidden from performing (no pushes, no merges).

Measured divergence (from the three tarballs above):
- `main` = Launcher 0.4.0. PR #45 base branch = 0.4.2. PR #45 head = 0.4.3. Installed on the owner's devices per the audit = 0.4.2. So the installed build matches the PR base branch, not main, and the entire 0.4.1/0.4.2 line (private-listener production work) plus 0.4.3 (pairing durability) lives only on `dot/*` branches.
- Android identity itself does not diverge: applicationId `org.ronininc.launcher` is the same on main, base and head; the divergence is version and features. Main has no `HomeWidget.kt` and no `OwnerDownloads.kt` at all; the phone app's home-screen widget, owner catalog, widget fencing and pairing durability exist only in the branch line.

Seat/owner work order:
1. Review the branch chain in order on GitHub: `dot/launcher-private-listener-production-20261226` (0.4.2) into main, then PR #45 (0.4.3) — PR #45 is a draft; mark ready only after the seat test commands at the top of this file pass with this lane's commits applied.
2. After merge, rebuild from main, confirm the phone reports 0.4.3 and the desktop reports the same version, and run the L01 retest.
3. Until then, treat any "main" build as 0.4.0: do not install it over the 0.4.2 devices.

## L07 — P2 — Widget status can go stale if the session changes mid-refresh

Disposition: FIXED (source-grade; test written, UNRUN here — no JDK on this VM).

Gap, read in source: `Heard` (the widget's saved answer) was keyed by node id = host:port only. `HomeWidget.ask()` saved whatever its in-flight question returned, and `draw()`/`next()` read it back by id alone. Pair again at the same address while a refresh is out (new certificate, new cookie) and the old session's answer lands on the new pairing; `Heard.of` also inherited the old session's "last seen" time.

What changed (commit 0b98e1a, `HomeWidget.kt`):
- `Heard` carries `gen`: SHA-256 of the node's certificate PEM + session cookie (`Heard.gen(n)`), persisted in home.json. Files written by older builds read back with an empty gen, which never matches a live node, so old state degrades to "not asked yet" instead of being trusted.
- A gen-checked `Heard.load(c, n)` is now what `draw()` and `next()` use; `Heard.of` only inherits `seen` from a same-generation predecessor.
- `ask()` re-reads the current home node after its question returns and drops the answer, unsaved, if the generation changed while the question was out. The new session's own refresh fills the widget in.

Test (HomeWidgetTest.kt, UNRUN here): `aSessionThatChangesWhileAskingLeavesNoAnswerBehind` re-pairs with a different cookie inside the question itself and asserts nothing is saved for either session. The existing suite's `age()` helper was updated to carry gen, since it rebuilds Heard records.

## L08 — P2 — Startup readiness can precede verified service reachability

Disposition: FIXED (source-grade; UNRUN here — no cargo on this VM).

Gap, read in source: `app/src-tauri/src/node_control.rs`, `keep_running()` spawned the node-control service and immediately stored `RUNNING = true`. The Launcher could report phone service as running before the service had bound its listener or written its keys, and every admin command in that window failed against a service that was "running".

What changed (commit 7563c51, `node_control.rs`):
- Readiness is now a bounded probe through the service's own loopback admin CLI (`ronin-node admin devices {}`, 2-second timeout per probe, the private-listener port applied when configured): up to 100 tries, 100 ms apart, stopping early if the child exits. `RUNNING` is stored only after the service actually answers.
- `node_control()` rechecks once, bounded, at the moment of use: a service that finished starting after the startup window is picked up instead of being refused for the Launcher's whole run; one that never answers still reports not running.

No new test was added for this one: the repo has no harness around the Tauri supervisor (its tests live in the service and bridge crates), and inventing one from this VM, unrunnable, would be theatre. The seat verification is behavioural: launch the desktop app with the service deliberately slowed (or stopped) and confirm the phone panel reports not-running until the service answers, then works without restarting the app. `cargo test` in app/src-tauri must still pass.

## L09 — P2 — Pairing input validation and transient connection failures need stronger recovery

Disposition: FIXED (source-grade; tests written, UNRUN here — no JDK on this VM). The one-use authorization itself was already sound server-side (single-use token, 10-minute TTL, lockout after 5 misses, in `app/node-control/src/access.rs`) and is unchanged.

What changed (commit 23588da, `Node.kt`, `MainActivity.kt`):
- Input validation: `PairLink.parse` now also rejects links with userinfo and links whose written port is outside 1..65535 (both previously parsed into undialable or misleading links).
- Staged failures: `Node.pair()` throws `PairFailed` with stage BEFORE_SEND (trust fetch failed, certificate unusable, fingerprint mismatch — the one-use code was provably never sent), REFUSED (the computer answered no; the server's own words are carried), or UNANSWERED (the code was sent but the acknowledgement or session cookie did not arrive — the computer may in fact have paired the phone). The fingerprint-mismatch message is unchanged.
- The pair panel's advice follows the stage instead of always demanding a fresh link: BEFORE_SEND → "Nothing was sent to the computer. The same link can be tried again."; REFUSED → "Show a fresh link on the computer, then try again."; UNANSWERED → check the computer's device list first, fresh link only if the phone is not there. The existing issued-but-unsaved message (pairing accepted, local save failed) is unchanged and still takes precedence.

Tests (NodeTest.kt, UNRUN here): parse rejection extended with port 70000, port 0 and userinfo cases; new fixture test drives all reachable stages against the repo's real-TLS `Computer` fixture — wrong CA gives BEFORE_SEND with the fixture's paired count still 0 (proof nothing was sent), a refused pair gives REFUSED carrying the server's text (fixture gained a `refusePair` switch), and the UNANSWERED advice text is asserted. A dropped connection mid-POST cannot be staged with that fixture; that path is covered by construction (transport exceptions during the POST map to UNANSWERED), and I say so rather than claim a test I did not write.

## L10 — P2 — Companion link validation and platform coverage incomplete

Disposition: FIXED for link validation (source-grade; tests written, UNRUN here). Platform coverage: SEAT (below).

Gap, read in source: `Companions.setUp()` accepted any https URL with a non-empty host as a Kingmaker/Solomon setup link, even though companion services live on the owner's private network by design and the phone already enforces exactly that for the computer itself (`PrivateOnly`).

What changed (commit 8aa4a77, `Companions.kt`; cases in NodeTest.kt):
- New `Companions.validLink(link)`: https only, no userinfo, and the host must be a private address under the same `PrivateOnly` rules the phone applies to computers, or one of the owner's own name shapes — `localhost`, a `.local` name, or a `.ts.net` name (mirroring the server's own allowed-host shapes in `server.rs`). Nothing is ever resolved to check: names are judged by their ending, addresses by their bytes, so validation cannot be turned into a DNS probe.
- `setUp()` refuses anything failing `validLink`, for both the Kingmaker (WebView) and Solomon (browser intent) paths.
- Tests cover accepts (RFC1918, CGNAT/Tailscale range, IPv6 ULA literal, `.local`, `.ts.net`, localhost) and refusals (http, public IP, public name, userinfo, and look-alike suffixes such as `192.168.1.5.evil.com` and `studio.local.evil.com`).

Platform coverage (SEAT): the companion set is Android-only in this tree; there is no iOS companion target anywhere in the repo, and the desktop side is the Tauri app. Extending platform coverage is a product decision and a build act, not a clearance fix: if an iOS companion is wanted, it is a new target in `app/` with the same pairing protocol (the server side is platform-neutral: /trust, /pair, /status, /companion/pair). No code was written for it here.

---

## Lane summary

- FIXED in source, tests written, seat must run them: L02, L03, L07, L09, L10 (validation half).
- FIXED in source, behavioural seat verification only (no test harness exists): L08.
- FIXED upstream in PR #45, verified by diff, physical retest OWNER-ONLY: L01.
- SEAT: L04 (publish signed assets, build the verified owner manifest — one entry already verified end to end from here), L05 (create the signer pin at first release; full gate on the Studio), L06 (review/merge the branch chain; integration is an owner act), L10 platform half (iOS companion is a new build, if wanted).
- WALLED: none. Every item was reachable; the limits hit were toolchains (no JDK/cargo on this VM) and acts reserved to the owner or the seat, and each is named where it applies.
