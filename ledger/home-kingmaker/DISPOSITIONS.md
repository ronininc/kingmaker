# Audit Clearance 2026-12-26 — Ronin Home / Kingmaker Lane: DISPOSITIONS

Scope: audit sections 10 (Ronin Home / Ronin OS Pixel / keyboard, H01–H11) and 11 (Kingmaker Android, desktop and dev mesh, K01–K15).
Sources inspected (read-only, text only): GitHub ronininc/ronin-os main (review/ronin-home-local, native/), ronininc/kingmaker main (lib/, addons/ronin/, ronin-os/phone/), plus in-repo build receipts.
Detail files: HOME-SECTION.md (H02–H11), SELECTOR-SECTION.md (K05–K10), VOICE-ANDROID-SECTION.md (K01–K04, K11–K15), all in this directory. Patches in patches/.

EXECUTION HOLD (applies to every entry): the cloned trees failed an execution-risk check on arrival. Nothing in them was run, built, tested, imported, or executed; no git or package-manager commands were run inside them. All fixes are authored unified-diff patch files (text) for the seat to apply and test. All verification below is SOURCE-INSPECTION GRADE unless stated otherwise. No pushes, no merges, no deploys.

Status key: FIXED = patch authored against exact current source, seat applies + tests. SEAT = exact work order for the Studio/Mac seat. OWNER-ONLY = physical device / owner act only. WALLED = cannot be cleared from any reachable source or without an absent asset; evidence stated.

---

## HOME

### H01 — P0 — WALLED
Public Home 1.14, main 1.15, and signed 1.17 test copy differ; the test copy uses a separate identity; the original Home production signer is absent.
Evidence (in-repo text): review/ronin-home-local/AndroidManifest.xml — package org.ronininc.home, versionName "1.15-local", versionCode 16 (this is "main 1.15"). review/ronin-home-local/README.md §1.15: "source only: the signed APK in downloads/ is still 1.14". downloads/Ronin-Home.apk SHA-256 1ae27ab0cbe23aad8bb807bae172b5616840640f77e43b08fe51040a4afab0a4; build-review/TEST-RECEIPT-1.14.txt — public 1.14 certificate SHA-256 b726bd9e477301e21f080d2085201b05e25c7ef169a0f340e7508fe1276204ba, the same cert the local build line carries back to 1.0/1.8 (TEST-RECEIPT.txt, EMULATOR-1.10-RECEIPT.txt). ronin-os has no GitHub releases; 1.14 ships from downloads/. downloads/README.md: "No signing private key is distributed." The signed 1.17 test copy is not in this repo; per the audit it is signed under a different identity than the b726bd9e… line, so it cannot in-place upgrade an installed production Home, and no reachable source contains the production keystore.
Wall, exactly: signer continuity for org.ronininc.home is broken between the installed production build and the 1.17 test copy, and the production signing key is not present in any source this lane can reach. Unblocks only if (a) the owner produces the original production keystore matching the installed production certificate, or (b) the owner personally accepts a signer break (uninstall + reinstall, losing app data) — that is a destructive owner decision, not a fix, and no substitute signer is presented here as continuity. No action taken.

### H02 — P1 — SEAT
Separate Pixel OS app lacks default hold-to-jiggle and X workflow.
Evidence: src-kingmaker/ronin-os/phone/android/RoninActivity.kt is a ~20-line WebView shell loading 127.0.0.1:8931 — it has no app grid, inventory, or persistence of its own, so Home's workflow cannot be ported onto it directly. Home's reference implementation (NOT conflated): review/ronin-home-local MainActivity.java:149-152, 170-192 — long-press → drag → drop onto "Delete app"/"App info" targets, gated by AppActionPolicy. Discrepancy stated flatly: this Home source has no literal jiggle animation or X badge either, and its `arranging` flag is never set true in the reachable source — the seat must confirm which behavior the signed Home 1.17 QA actually carries before treating Home as the reference.
Work order (Studio seat): (1) confirm the 1.17 Home QA's long-press workflow on the Pixel and record it as the reference; (2) implement the equivalent in the Pixel OS app's served UI (the shell loads a local page — the workflow belongs in that page/server, not the Kotlin shell): long-press enters arrange mode, X badge on removable tiles, drag to reorder persists, X tap removes after confirm; (3) add JVM checks mirroring AppActionPolicyTest for the new path; (4) physical Pixel verification.

### H03 — P1 — FIXED (2 patches) + VERIFIED-IN-SOURCE (peer) + GAP (hybrid) + OWNER-ONLY (device proof)
Private Pixel app protected transport and credential-field UX.
Evidence: peer verification is real in source — native/mesh-native (StudioMesh.requirePair/checkWith: wss-only, CGNAT-only service, studioId stability; nativepeer/peer.go pins mesh IP/name). Named limit: there is NO static certificate/key pin in source. Hybrid/PQC negotiation: GAP — zero ML-KEM/hybrid code in the app source; transport is stock tsnet (native/mesh-native/go.mod: tailscale.com v1.106.5), so hybrid negotiation is whatever the bundled Tailscale does and is never selected, verified, or surfaced by the app. Credential field: AssistantActivity.java:865 API-key field carried password variation only. Concrete break found: AssistantActivity:1343 calls studioMesh.connect(announce), a method that does not exist in StudioMesh.java.
Patches: patches/H03a-credential-field-ux.patch (adds NO_SUGGESTIONS + NO_PERSONALIZED_LEARNING, autofill off, saveEnabled=false on the credential field); patches/H03b-mesh-connect-callsite.patch (connect(announce) → connectOrResume).
Remaining: hybrid-transport claim stays unproven until the app surfaces negotiated state (seat feature work, not a patch); physical proof that the correct peer + hybrid session negotiate on the real Pixel-to-Studio pair is OWNER-ONLY.

### H04 — P1 — OWNER-ONLY
Cross-app widgets, routing and setup separately gated; preview status is not verified live status.
Evidence: the preview is a debug-only gradle gate (isolatedOrbPreview, .orbpreview applicationId suffix; its manifest strips Home/voice/session/notification components); the native app ships no App Widgets at all; address-save ≠ sign-in ≠ pairing ≠ mesh-ready are four separate gates in source. Named wall inside the item: StudioMesh.AUTH is the placeholder host company.example.invalid with no build-time injection in build.gradle — a VERIFIED live status is unreachable from this clone.
Owner steps: on the physical Pixel with the production-configured build, walk each gate separately (address saved → signed in → paired → mesh session live) and confirm the UI reports each from its own check, never from the preview build; the seat must inject the real AUTH host at build time before this can pass.

### H05 — P2 — FIXED
Pairing input parser mishandles mixed/invalid entries.
Evidence: located in src-kingmaker/addons/ronin/ronin-pairing.mjs validateHandover() — one malformed known-grant token discarded the entire handover, including valid keys. Dock parsers (native/dock) and Home policies were inspected and cleared; a suspected ShortcutSlots/Favorites split discrepancy was checked and is regex-equivalent, not a bug.
Patch: patches/H05-pairing-handover-mixed-entries.patch — rejects malformed/duplicate entries individually, preserves valid ones, still ends the handover when none remain; preserves existing test expectations (ronin-pairing.test.mjs:106-107, read but not run).

### H06 — P2 — FIXED
Small viewport geometry clips interactive targets; 48dp minimum.
Evidence: concrete sub-48dp targets in Home MainActivity.java — Done bar 45dp (:114), widget edit 40dp (:173), favorites Edit 44dp (:190), page-indicator hit area 24×32dp (:229), search back 44dp (:295), suggestion chips 44dp (:309); GridFit editing reserve 45dp. Grid tiles/FitTile verified NOT undersize (the icon shrinks, the touch target does not); native RestingGeometry is wallpaper math and has no touch targets.
Patch: patches/H06-touch-targets-48dp.patch — raises each named target/reserve to 48dp.

### H07 — P2 — FIXED
Hidden/pinned state conflicts with reset and edit mode; preserve explicit user choices.
Evidence: Favorites.java:45 — the Save handler used p.edit().clear(), wiping every count:<id> launch counter stored in the same prefs file; a later "Most launched" reset then ranks on zeroed history. All other reset paths inspected and clean.
Patch: patches/H07-favorites-save-preserves-counts.patch — clear() → remove("pinned") only.

### H08 — P2 — FIXED (partial; one half named open)
GIF selection accepts corrupt images and can block the UI; permission lifecycle incomplete.
Evidence: GifPickerActivity copied up to 10 MiB on the UI thread inside onActivityResult and validated only the 6-byte GIF magic; GifProvider.getType() never decodes, so corrupt GIFs passed downstream. Previous-selection revoke/delete behavior was correct and is preserved.
Patch: patches/H08-gif-offthread-validate.patch — copy moves to a background thread (SettingsActivity's existing pattern) and a real Movie.decodeStream validation is required before the token persists.
Open half, not patched: the GIF cache file has no expiry — seat to add a bounded cache lifetime when applying.

### H09 — P2 — FIXED + OWNER-ONLY
Keyboard composition deletion/editor actions may fail in some host apps.
Evidence: RoninInputMethodService backspace used only sendDownUpKeyEvents(KEYCODE_DEL) at all three sites; the code-point-safe SearchEdit helper existed unused in the same package. Enter/editor-action handling was already two-stage and is untouched.
Patch: patches/H09-keyboard-delete-fallback.patch — adds deleteBackward(): clear selection → SearchEdit-sized deleteSurroundingText → key-event fallback.
OWNER-ONLY: run the interoperability matrix on the physical Pixel — delete + editor action in Chrome, Gmail, Messages, Termux, a WebView field, and Home search — and record pass/fail per host app.

### H10 — P2 — FIXED (patch + 3 new test files, unexecuted)
Widget lifecycle/resize and OS role selection cancellation regression tests.
Evidence: widget and role decisions were inline/Android-bound with zero test coverage; request code 701 collided between WIDGET_PICK and HomeRole (latent today).
Patch: patches/H10-widget-policy-and-role-codes.patch — extracts pure WidgetPickPolicy and HomeRole.decision(), moves role request to 711, routes SettingsActivity's result to re-render.
New tests (authored, NOT executed): patches/H10-WidgetPickPolicyTest.java, patches/H10-HomeRoleDecisionTest.java, patches/H10-WidgetResizeChecks.java (resize scenarios 1–4 stay Android-bound; their device run is OWNER-ONLY per the file header).

### H11 — P3 — WALLED (gap, scoped)
Broader keyboard parity: responsiveness, language/dismiss, voice, clipboard, GIFs, predictive input, flagship ergonomics.
Evidence from RoninInputMethodService.java — exists today: layouts, caps-lock, password-field media suppression, emoji/GIF picker, 52dp keys, no-learning posture. Missing: predictive text/autocorrect (requires an owner privacy ruling BEFORE any build — it conflicts with the keyboard's no-learning posture), voice input, clipboard, multi-language (en_US subtype only), dismiss key, glide typing, long-press alternates, one-handed mode. Responsiveness is not measurable from source: render() rebuilds the view tree per state change and emoji PNGs decode on the UI thread (both noted as risks, not measurements).
Disposition: gap stands as a scoped backlog, not a single fix. Unblocks item by item: owner ruling on predictive text first; the rest is seat feature work plus OWNER-ONLY on-device responsiveness measurement.

---

## KINGMAKER

### K01 — P1 — SEAT
Android return-to-chat and Back behavior. Audit: corrected in signed 0.1.18 QA.
Evidence: the reachable Android tree is NOT the QA build — native/app/build.gradle:14-15 versionCode 10000 / versionName '1.0.0', applicationId org.ronininc.roninos.source. Back exists only as Look→carousel→super (AssistantActivity.java:1496-1500); no "Chat" UI control exists anywhere in this tree, so the QA behavior cannot be confirmed from reachable source.
Work order (Studio seat): locate the signed 0.1.18-owner/code19 source on the Studio, verify return-to-chat + Back + call confirmation there, then merge that source to the public tree so a re-audit can reach it.

### K02 — P1 — SEAT
Microphone permission inconsistently handled on authorized routes. Audit: corrected in QA.
Evidence: in reachable source the native RECORD_AUDIO prompt fires only on the user-tapped orb path (AssistantActivity.java:1432-1434) and the Look path (:1564-1566). WebView gating is absent: no WebChromeClient/onPermissionRequest anywhere in the tree, and the dock WebView never loads a page (only loadUrl("about:blank"), :1248). The QA routes cannot be confirmed here.
Work order: same Studio source as K01 — verify native prompt + WebView permission gating on both authorized routes in the 0.1.18 source, then merge to public.

### K03 — P1 — SEAT
Reopening chose wrong route and lost an established local session. Audit: corrected in QA.
Evidence: persistence in reachable source is partial — origin, backend mode, assistant mode, and StudioMesh pairing persist, but the selected brain/route (chosenBrain, AssistantActivity.java:57, set :2026) is in-memory only, never written to SharedPreferences, so a forced restart reopens on the default route.
Work order: in the Studio 0.1.18 source, confirm chosenBrain (or its equivalent) is persisted and restored on reopen for both trusted routes; if it is not, persist it with the same storage as the pairing state. Then merge to public.

### K04 — P2 — SEAT
Network and pairing errors too generic. Audit: corrected in QA.
Evidence: reachable source is mixed — nativeMeshStatus() exposes 8 distinct states, addressHint() and Qwen-download errors are differentiated, but onError(int) (AssistantActivity.java:1521-1524) collapses all recognizer errors into one line and HttpsBackend.answer() returns null for every failure class.
Work order: in the Studio 0.1.18 source, confirm recognizer and backend failures surface distinct truthful states; if not, split onError by error code and make HttpsBackend failures typed. Then merge to public.

### K05 — P1 — FIXED
Residency check classifies an oversized or unmeasured model as fitting on an empty host.
Evidence: lib/model-residency.mjs planWarm line 90 — empty host returned load / fits:true unconditionally, never comparing needBytes/budgetBytes.
Patch: patches/K05-model-residency-empty-host-fit.patch — empty-host admission now requires known finite size and budget with size ≤ budget; unknown size → ask with fits: unavailable; over budget → ask, fits:false, impossible:true.
Test change required on apply: test/model-hosts.test.mjs (~:515/533) warmModel call that loads an unmeasured model on an empty host must pass a measured needBytes (or evict:true). Patch verified as text: applies cleanly to a pristine copy and reproduces the intended edit byte-for-byte (no code executed).

### K06 — P1 — FIXED
Largest-model fallback picks an oversized model instead of returning no-fit.
Evidence: lib/model-seat.mjs biggest lines 19–24 — `fit.length ? fit : write` fell back to all writers and returned the largest oversized model.
Patch: patches/K06-model-seat-biggest-no-fit.patch — fallback deleted; finite room requires a known size ≤ room; nothing fits → null.
Conflicting test identified: test/model-seat.test.mjs lines 30–33 — change assert.equal(biggest(HAVE, { room: 1 }), 'large:32b') to assert.equal(biggest(HAVE, { room: 1 }), null) and retitle the test tail to "and no fit when nothing fits".

### K07 — P1 — FIXED (with seat follow-on)
Weight hunter favors a large model measured on a different machine despite the local RAM ceiling.
Evidence: lib/weight-hunter.mjs scoreLibraryModels lines 77–93 scored bench runs from any machine ("no memory class is consulted… size never gates"), while lib/brain-library.mjs stamps runs with host/ramGb/simulatedAsGb/holdsGb and judged fits against the measuring device's budget.
Patch: patches/K07-weight-hunter-local-evidence.patch — new benchEvidenceIsLocal: a run influences selection only if the caller declared localPlatform {host, ramGb} and budgetGb, the run matches that chip/RAM class, and holdsGb is known and ≤ budget; threaded through scoreLibraryModels, huntWeights, cacheCandidatesForTask, executionLoopBeforeWeights, beforeModelSelection. Fail-closed when undeclared.
Seat follow-on on apply: call sites lib/cli.mjs (~1025–1040), lib/generative-capacity.mjs:83, lib/indexed-weight-selector.mjs:24 do not yet pass the new parameters — wire them or those paths stay fail-closed (no selection influence). Test: test/weight-hunter.test.mjs line 58 ("a model measured on any device is measured here") encodes the defect and must be inverted, with fixtures stamped host/ramGb.

### K08 — P2 — FIXED
Missing generation-speed measurement bypasses throughput qualification.
Evidence: lib/brain-library.mjs roleScore line 253 — `if (tokS && …)` skipped the speed floor when speed was missing (effectiveTokS returns 0).
Patch: patches/K08-brain-library-unknown-speed.patch — non-finite or ≤ 0 speed scores −1 before the floor check; unknown evidence cannot satisfy minimum speed.
Test change required on apply: test/brain-library.test.mjs line 69 compares two tokS-less benches — both fixtures must gain a speed (e.g. tokS: 50).

### K09 — P2 — FIXED
Weight acquisition starts before candidate evidence is validated.
Evidence: two paths — lib/weight-hunter.mjs lines 152/203 called ensure(plan) (download) after only a presence check, failures unrecorded; lib/brain-library-fetch.mjs materializeLibraryModel lines 255–262 enforced full pin validation (hasPinnedLibraryWeights) only on the checkDirectory lane.
Patch: patches/K09-validate-before-acquisition.patch — new candidateEvidenceProblem(plan) validates full pins before any ensure (failure → honest recorded fallback in beforeModelSelection; decline-to-loop-pick in executionLoopBeforeWeights); materializeLibraryModel now requires hasPinnedLibraryWeights unconditionally before creating or downloading anything.
Fixture note: test/weight-hunter.test.mjs library() weights lack gguf and per-part sha256 and must be completed when the patch is applied.

### K10 — P2 — FIXED
Concurrent evidence requests disrupt shared selector transport lifecycle.
Evidence: lib/indexed-weight-selector.mjs lines 83–85 — one factory-level transport shared by all invocations and closed in every call's finally; the transport (fold-evidence.mjs createBiliMcpTransport) holds one child process, one pending map, one sequence, so the first concurrent finisher tore down the other's in-flight evidence calls.
Patch: patches/K10-indexed-selector-per-request-transport.patch — transport + selector built per invocation, each closes only its own. Complete in the patch; no seat remainder. A concurrency regression test is recommended as an addition when applied.

### K11 — P1 — FIXED
Desktop voice fallback labels microphone as listening when capture failed.
Evidence: src-kingmaker cli.mjs:1667 published voice "listening" (→ health READY/armed) when startVoiceLoop had only probed that a capture tool exists — the mic was never opened and probe state was "unknown". startCall() also showed Listening with no live-track check.
Patch: patches/K11-listening-label.patch — publish "starting", promote to listening only on probe "granted"; startCall() verifies a live unmuted track before showing Listening.

### K12 — P1 — FIXED (with seat follow-on)
Desktop phone pairing masks distinct network/expiry/lock errors as wrong code.
Evidence: the server already returns distinct locked (429) / expired (403) / wrong-code bodies, but the PAIR_PAGE script collapsed all of them — including network failure — into "That code didn't match." addons/ronin/ronin-pairing.mjs startPairing also let network failure escape as a raw TypeError.
Patch: patches/K12-pairing-errors.patch — distinct truthful states with safe retry on both paths.
Seat follow-on: the link route's locked/wrong-link cases still serve the identical PAIR_PAGE — split those when the patch is applied.

### K13 — P2 — FIXED
Older delayed voice response may enter a newly started call.
Evidence: the companion call page guarded late replies only with here(), which is also true for the next call; no generation field existed.
Patch: patches/K13-call-generation.patch — adds C.gen bumped by start/end/ring, captured in hearAnswer/speak/sendUtterance, so a prior call's late response is dropped.

### K14 — P2 — FIXED
Background transitions could retain or request microphone capture unexpectedly.
Evidence: on backgrounding, toWalkie() kept mic tracks live indefinitely and would even openMic() while hidden; pagehide never touched the mic (the camera was already handled correctly). Desktop lib/voice.mjs was inspected and is already privacy-first.
Patch: patches/K14-background-mic.patch — mic tracks stop on hide/pagehide; capture resumes only on explicit user action.

### K15 — P3 — FIXED (documentation)
Voice documentation must accurately describe temporary generated-audio files.
Evidence: README.md:440 "No audio is ever written" and lib/phone-voice.mjs:8 are false unqualified — generated reply audio IS written to temp WAVs (kingmaker-say-, km-phone-say-, sol-ghost-self- mkdtemp dirs), removed after use; a crash can leave one behind. The kingmaker-voice-runtime skill docs make no temp-audio claim and are accurate as-is.
Patch: patches/K15-temp-audio-docs.patch — corrects both statements to describe the temp-WAV lifecycle exactly.

---

## Lane totals
- FIXED (patch authored, seat applies + runs tests): H05, H06, H07, H09 (code half), H10, K05, K06, K07, K08, K09, K10, K11, K12, K13, K14, K15 — plus H03 credential-field/connect patches, H08 (main half).
- SEAT (exact work order): H02, K01, K02, K03, K04; follow-ons inside H03 (hybrid surfacing), H08 (cache expiry), K07 (call-site wiring), K12 (link-route split).
- OWNER-ONLY: H04, H09 (device matrix), H10 (resize device run), H03 (physical peer/hybrid proof), H11 (responsiveness measurement).
- WALLED: H01 (production signer absent — named exactly, no workaround), H11 (parity gap, scoped; predictive text additionally gated on an owner privacy ruling).
- Patches on disk: 19 patch files + 3 authored test files in patches/. Nothing pushed, merged, deployed, or executed.
