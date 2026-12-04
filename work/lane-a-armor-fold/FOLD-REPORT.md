# LANE A — ARMOR LINE CONVERGENCE (Kingmaker 4.4, Phase 0.1)

**Lane dir:** `~/workspace/kingmaker-4.4/work/lane-a-armor-fold/`
**Date:** 2026-10-26 · **Node:** v24.22.1 · **GitHub access:** none (hard rule this pass)
**Sources (read-only, copies only):**
- Merged line: `~/workspace/kingmaker-engine-build/src-private/` (scripture-armor/ + lib/armor-native.mjs + lib/armor-egress.mjs + surface/kernel/armor-bridge.mjs)
- Public line: `~/workspace/scripture-armor-v2/`

**Lane layout produced:**
- `merged/` — merged geometry copy: `merged/scripture-armor/` (141 files, 17M), `merged/lib/armor-native.mjs`, `merged/lib/armor-egress.mjs`, `merged/surface/kernel/armor-bridge.mjs`. Copy verified: `diff -r` against source clean; trio sha256 identical to source.
- `public-line/` — copy of `~/workspace/scripture-armor-v2/` (78 files, 1.4M). Copy verified: `diff -r` clean.
- `folded/` — the fold result (see §2): `folded/scripture-armor/` = public line, byte-for-byte (`diff -r public-line folded/scripture-armor` clean at build time), trio copies under `folded/lib/` + `folded/surface/kernel/` with marked edits only (§3).
- `folded/scripture-armor-standalone/` — TEST-HARNESS SIBLING ONLY, not fold content: a copy of `~/workspace/scripture-armor-standalone/` placed where the public suites hardcode it (`<armor-root>/../scripture-armor-standalone`). See §4 note.
- `logs/` — every run's full output, import probes, syntax checks, cross-line probe script + output.
- `inventory.json` / `inventory-table.md` — machine data behind §1.

---

## 1. Convergence inventory (armor trees, sha256 over file bytes, recursive)

Counts: merged tree **141 files**, public tree **78 files**, in both **56** (identical **31**, differing **25**), only-in-merged **85**, only-in-public **22**.

Headline readings before the table:

- **Every cryptographic core file differs.** `armor.mjs` (merged `56dbb5b6e095`, 99,861 B → public `77e1f74b8ba9`, 118,514 B), `vaultd.mjs` (171,293 B → 177,260 B), `airlock.mjs` (11,969 B → 16,326 B), `scan.mjs`, `package.json` (merged v1.0.0 / engines node>=22 → public v1.1.1 / engines node>=24). Coordinator's check re-verified in-lane: merged `armor.mjs` contains **zero** ML-KEM/ML-DSA references; public `armor.mjs` carries the v4 hybrid seal (X25519+ML-KEM-768, `kem_ct` 1088 B) and dual signatures (Ed25519+ML-DSA-65).
- **Only-in-merged outside `harness/` is exactly 8 files:** `REFIT-BUILD-REPORT.md`, `custody.mjs`, `refit-estate.mjs`, `refit-gates.mjs`, `refit-net.mjs`, `refit-store.mjs`, `test/run-tests-refit.mjs`, `test/soak-refit.mjs`. The other 77 only-in-merged files are the whole `harness/` tree (interop / live-fire / proof / two-endpoint evidence + guest bundles). The public line has **no refit module and no harness at all** — see §2 losses.
- **Only-in-public (22)** is the v4/v1.1.1/2026-10-26 delta surface: `test/run-tests-v4-pq.mjs`, `test/run-tests-gemini-fix.mjs`, `open-standalone.mjs`, `FORMAT.md`, the Gemini/419/readiness reports (`GEMINI-FIX-REPORT.md`, `GEMINI-REVIEW-VERIFICATION.md`, `FIX-REPORT-419.md`, `RELEASE-READINESS.md`, `INDEPENDENT-RERUN-2026-10-26.md`, `DEFAULT-DAEMON-REPORT.md`, `CORRECTION-2026-10-26.md`, `MULTIPLATFORM-INSTALLER-REPORT.md`, `PUSH-TO-PRODUCTION-2026-10-26.md`) and the platform installer trees `linux/` (incl. `scripture-vaultd.service`, `scripture-vaultd-user.service`), `mac/` (incl. `org.ronininc.scripture-vaultd.plist`, `breach-scan.sh`), `windows/install-armor.ps1`. Public `vaultd.mjs` exit-78 EX_CONFIG refusals verified present in the lane copy (socket-dir refusal ~line 250–254, no-identity refusal ~line 261–262 of `public-line/vaultd.mjs`; ride-along disclosed in `PUSH-TO-PRODUCTION-2026-10-26.md`, production commit `6085fcec`, files `airlock.mjs` + `vaultd.mjs`).
- **LICENSE differs in kind:** merged is a 1,112 B placeholder ("NO LICENSE HAS BEEN CHOSEN FOR THIS PACKAGE YET"); public is the full Apache-2.0 text (11,358 B). The fold therefore also lands the licence the public repo already carries.
- The 14 differing `test/fixtures-cell/*.scripture` + `*.scan-report.scripture` files are sealed fixture artifacts (regenerated under v4 in the public line); their `.mjs` sources are identical.
- Identical set (31) includes `cell.mjs`, `launch.mjs`, `terms.mjs`, and the shared suites `test/run-tests.mjs`, `test/run-tests-v2-airlock.mjs`, `test/run-tests-v2-estate.mjs` — those three suites are byte-identical across lines; `test/run-tests-v2-cell.mjs`, `test/run-tests-v2-phase4.mjs`, `test/run-tests-v2-scan.mjs` differ.

Counts (files, recursive, sha256 over bytes): merged tree **141**, public tree **78**, in both **56** (identical 31, differing 25), only in merged **85**, only in public **22**.

| File (relative to armor tree root) | Category | sha256 (first 12) / size |
|---|---|---|
| `REFIT-BUILD-REPORT.md` | only-in-merged | merged `6195cd4c2bb7` · 31659 B |
| `custody.mjs` | only-in-merged | merged `004305328998` · 12983 B |
| `harness/BUILD-REPORT.md` | only-in-merged | merged `2080e2ea6935` · 14220 B |
| `harness/FIX-REPORT.md` | only-in-merged | merged `0d79232c6fc0` · 20549 B |
| `harness/INTEROP-REPORT.md` | only-in-merged | merged `e909730cc6db` · 16589 B |
| `harness/LIVE-FIRE-REPORT.md` | only-in-merged | merged `bb86f79b6f3a` · 14725 B |
| `harness/TWO-ENDPOINT-PROOF.md` | only-in-merged | merged `96b1492afe34` · 12162 B |
| `harness/interop/capture-interop-relay.c2s` | only-in-merged | merged `ebc47b386040` · 7093145 B |
| `harness/interop/capture-interop-relay.s2c` | only-in-merged | merged `f4999616cf85` · 7493487 B |
| `harness/interop/guest-run-widening/engine-block.txt` | only-in-merged | merged `233697ffca96` · 200 B |
| `harness/interop/guest-run-widening/engine/lib/armor-native.mjs` | only-in-merged | merged `2d84c08d2ece` · 16197 B |
| `harness/interop/guest-run-widening/evidence.json` | only-in-merged | merged `fc2c9444bcc7` · 790 B |
| `harness/interop/guest-run-widening/peer-block.txt` | only-in-merged | merged `fcffba6aa016` · 188 B |
| `harness/interop/guest-run-widening/peer-server.mjs` | only-in-merged | merged `11a2c3dc653d` · 6900 B |
| `harness/interop/guest-run-widening/rogue-server.mjs` | only-in-merged | merged `319d12a7136d` · 2702 B |
| `harness/interop/guest-run-widening/scripture-armor/airlock.mjs` | only-in-merged | merged `6c24dcc6a0a7` · 11969 B |
| `harness/interop/guest-run-widening/scripture-armor/armor.mjs` | only-in-merged | merged `56dbb5b6e095` · 99861 B |
| `harness/interop/guest-run-widening/scripture-armor/cell.mjs` | only-in-merged | merged `49c8e3aa35a0` · 11415 B |
| `harness/interop/guest-run-widening/scripture-armor/custody.mjs` | only-in-merged | merged `004305328998` · 12983 B |
| `harness/interop/guest-run-widening/scripture-armor/launch.mjs` | only-in-merged | merged `40cb4d696774` · 4418 B |
| `harness/interop/guest-run-widening/scripture-armor/package.json` | only-in-merged | merged `d1d8bd81a9be` · 527 B |
| `harness/interop/guest-run-widening/scripture-armor/refit-estate.mjs` | only-in-merged | merged `8f41004e50c3` · 16243 B |
| `harness/interop/guest-run-widening/scripture-armor/refit-gates.mjs` | only-in-merged | merged `e6d361d0f38c` · 21004 B |
| `harness/interop/guest-run-widening/scripture-armor/refit-net.mjs` | only-in-merged | merged `1067bf31daf1` · 17372 B |
| `harness/interop/guest-run-widening/scripture-armor/refit-store.mjs` | only-in-merged | merged `225bbe0834aa` · 15589 B |
| `harness/interop/guest-run-widening/scripture-armor/scan.mjs` | only-in-merged | merged `666b3d86a904` · 42184 B |
| `harness/interop/guest-run-widening/scripture-armor/terms.mjs` | only-in-merged | merged `b167408c72fb` · 6720 B |
| `harness/interop/guest-run-widening/scripture-armor/vaultd.mjs` | only-in-merged | merged `34b8ca5b0416` · 171293 B |
| `harness/interop/probe-served-ledger-restart.mjs` | only-in-merged | merged `3bb0126ce400` · 2899 B |
| `harness/interop/results-widening.json` | only-in-merged | merged `ff7ef747ef1a` · 2502 B |
| `harness/interop/results.json` | only-in-merged | merged `aa1e463a127d` · 49703 B |
| `harness/interop/run-interop-widening.mjs` | only-in-merged | merged `289ee9bab566` · 13901 B |
| `harness/interop/run-interop.mjs` | only-in-merged | merged `43d5d5f9c3cb` · 33447 B |
| `harness/interop/run-output.txt` | only-in-merged | merged `21456827f180` · 12218 B |
| `harness/live-fire/capture-live-peer.c2s` | only-in-merged | merged `e3b0c44298fc` · 0 B |
| `harness/live-fire/capture-live-peer.s2c` | only-in-merged | merged `e3b0c44298fc` · 0 B |
| `harness/live-fire/capture-live-relay.c2s` | only-in-merged | merged `5afc0564f57e` · 6156 B |
| `harness/live-fire/capture-live-relay.s2c` | only-in-merged | merged `f445df3ca467` · 15473 B |
| `harness/live-fire/results.json` | only-in-merged | merged `7a3696fdcdf0` · 9519 B |
| `harness/live-fire/run-live-fire.mjs` | only-in-merged | merged `2618f4aeab53` · 15942 B |
| `harness/proof/capture-fleet.c2s` | only-in-merged | merged `427c55bd1b38` · 4013 B |
| `harness/proof/capture-fleet.s2c` | only-in-merged | merged `efcde405a3d7` · 3513 B |
| `harness/proof/capture-legacy.c2s` | only-in-merged | merged `c4d49539c8bd` · 628 B |
| `harness/proof/capture-legacy.s2c` | only-in-merged | merged `647aaadb98e3` · 395 B |
| `harness/proof/capture-relay.c2s` | only-in-merged | merged `c4ee080695b6` · 2132 B |
| `harness/proof/capture-relay.s2c` | only-in-merged | merged `0754bf9d5147` · 2568 B |
| `harness/proof/fleet-host.mjs` | only-in-merged | merged `2b2eb2f99cd8` · 4295 B |
| `harness/proof/proof-output.txt` | only-in-merged | merged `8f731d33cd01` · 4086 B |
| `harness/proof/relay.mjs` | only-in-merged | merged `5f9555629222` · 3178 B |
| `harness/proof/run-proof.mjs` | only-in-merged | merged `e6388588b476` · 17256 B |
| `harness/proof/tap.mjs` | only-in-merged | merged `a82845b5a470` · 1357 B |
| `harness/two-endpoint/capture-flow.c2s` | only-in-merged | merged `67dbd514de1a` · 711 B |
| `harness/two-endpoint/capture-flow.s2c` | only-in-merged | merged `e434b3ae5ef9` · 1315 B |
| `harness/two-endpoint/capture-vm.c2s` | only-in-merged | merged `ede820421a61` · 2131 B |
| `harness/two-endpoint/capture-vm.s2c` | only-in-merged | merged `101ca4b0b4b5` · 2941 B |
| `harness/two-endpoint/drive-vm.log` | only-in-merged | merged `c16074e50932` · 72184 B |
| `harness/two-endpoint/drive-vm.py` | only-in-merged | merged `6caca38cb553` · 4719 B |
| `harness/two-endpoint/driver.out` | only-in-merged | merged `8802b385ed86` · 275 B |
| `harness/two-endpoint/guest-bundle/engine/lib/armor-native.mjs` | only-in-merged | merged `2d84c08d2ece` · 16197 B |
| `harness/two-endpoint/guest-bundle/peer-server.mjs` | only-in-merged | merged `11a2c3dc653d` · 6900 B |
| `harness/two-endpoint/guest-bundle/rogue-server.mjs` | only-in-merged | merged `319d12a7136d` · 2702 B |
| `harness/two-endpoint/guest-bundle/scripture-armor/airlock.mjs` | only-in-merged | merged `6c24dcc6a0a7` · 11969 B |
| `harness/two-endpoint/guest-bundle/scripture-armor/armor.mjs` | only-in-merged | merged `56dbb5b6e095` · 99861 B |
| `harness/two-endpoint/guest-bundle/scripture-armor/cell.mjs` | only-in-merged | merged `49c8e3aa35a0` · 11415 B |
| `harness/two-endpoint/guest-bundle/scripture-armor/custody.mjs` | only-in-merged | merged `004305328998` · 12983 B |
| `harness/two-endpoint/guest-bundle/scripture-armor/launch.mjs` | only-in-merged | merged `40cb4d696774` · 4418 B |
| `harness/two-endpoint/guest-bundle/scripture-armor/package.json` | only-in-merged | merged `d1d8bd81a9be` · 527 B |
| `harness/two-endpoint/guest-bundle/scripture-armor/refit-estate.mjs` | only-in-merged | merged `8f41004e50c3` · 16243 B |
| `harness/two-endpoint/guest-bundle/scripture-armor/refit-gates.mjs` | only-in-merged | merged `e6d361d0f38c` · 21004 B |
| `harness/two-endpoint/guest-bundle/scripture-armor/refit-net.mjs` | only-in-merged | merged `1067bf31daf1` · 17372 B |
| `harness/two-endpoint/guest-bundle/scripture-armor/refit-store.mjs` | only-in-merged | merged `225bbe0834aa` · 15589 B |
| `harness/two-endpoint/guest-bundle/scripture-armor/scan.mjs` | only-in-merged | merged `666b3d86a904` · 42184 B |
| `harness/two-endpoint/guest-bundle/scripture-armor/terms.mjs` | only-in-merged | merged `b167408c72fb` · 6720 B |
| `harness/two-endpoint/guest-bundle/scripture-armor/vaultd.mjs` | only-in-merged | merged `34b8ca5b0416` · 171293 B |
| `harness/two-endpoint/guest-src/peer-server.mjs` | only-in-merged | merged `11a2c3dc653d` · 6900 B |
| `harness/two-endpoint/guest-src/rogue-server.mjs` | only-in-merged | merged `319d12a7136d` · 2702 B |
| `harness/two-endpoint/results.json` | only-in-merged | merged `976a96a9512a` · 4673 B |
| `harness/two-endpoint/run-two-endpoint.mjs` | only-in-merged | merged `deb5b10534bb` · 13796 B |
| `harness/two-endpoint/share/engine-block.txt` | only-in-merged | merged `713c44c096df` · 200 B |
| `refit-estate.mjs` | only-in-merged | merged `8f41004e50c3` · 16243 B |
| `refit-gates.mjs` | only-in-merged | merged `e6d361d0f38c` · 21004 B |
| `refit-net.mjs` | only-in-merged | merged `1067bf31daf1` · 17372 B |
| `refit-store.mjs` | only-in-merged | merged `225bbe0834aa` · 15589 B |
| `test/run-tests-refit.mjs` | only-in-merged | merged `e26e4c00cedb` · 76563 B |
| `test/soak-refit.mjs` | only-in-merged | merged `ffb9304c8cc5` · 14430 B |
| `CORRECTION-2026-10-26.md` | only-in-public | public `1188ef2a1bf9` · 7307 B |
| `DEFAULT-DAEMON-REPORT.md` | only-in-public | public `7e12dd1bddb5` · 7476 B |
| `FIX-REPORT-419.md` | only-in-public | public `917e8f73aa89` · 9271 B |
| `FORMAT.md` | only-in-public | public `23d17e1954d0` · 4928 B |
| `GEMINI-FIX-REPORT.md` | only-in-public | public `7b6fb83f311c` · 10752 B |
| `GEMINI-REVIEW-VERIFICATION.md` | only-in-public | public `de4d7e15b88c` · 17091 B |
| `INDEPENDENT-RERUN-2026-10-26.md` | only-in-public | public `af8094bb10e4` · 5265 B |
| `MULTIPLATFORM-INSTALLER-REPORT.md` | only-in-public | public `c8d612129a60` · 16473 B |
| `PUSH-TO-PRODUCTION-2026-10-26.md` | only-in-public | public `8d4dbe9718a0` · 4259 B |
| `RELEASE-READINESS.md` | only-in-public | public `974701440a36` · 20556 B |
| `linux/install-armor.sh` | only-in-public | public `2274959bddd8` · 5387 B |
| `linux/install-daemon.sh` | only-in-public | public `01e16fab8739` · 11867 B |
| `linux/scripture-vaultd-user.service` | only-in-public | public `c536d4bbb656` · 1797 B |
| `linux/scripture-vaultd.service` | only-in-public | public `aad750d73891` · 3079 B |
| `mac/breach-scan.sh` | only-in-public | public `01a3ae10c0a6` · 4667 B |
| `mac/install-armor.sh` | only-in-public | public `00875234f9ae` · 4973 B |
| `mac/install-daemon.sh` | only-in-public | public `422e8e18be56` · 8596 B |
| `mac/org.ronininc.scripture-vaultd.plist` | only-in-public | public `ee21aaa55866` · 1339 B |
| `open-standalone.mjs` | only-in-public | public `eb85fb681bc8` · 7764 B |
| `test/run-tests-gemini-fix.mjs` | only-in-public | public `dab6eb4d852f` · 20045 B |
| `test/run-tests-v4-pq.mjs` | only-in-public | public `795badf93206` · 8576 B |
| `windows/install-armor.ps1` | only-in-public | public `4723b85f9d6e` · 12600 B |
| `.gitignore` | in-both-identical | `57fec5cc7c17` · 228 B |
| `FIX-REPORT.md` | in-both-identical | `e2c7bfdf2034` · 17505 B |
| `PHASE2-REPORT.md` | in-both-identical | `fda03735b172` · 11037 B |
| `PHASE3-REPORT.md` | in-both-identical | `a7e7a4bf85c7` · 12008 B |
| `PHASE4-REPORT.md` | in-both-identical | `273fce4b766f` · 17112 B |
| `REFIT-SUMMARY.md` | in-both-identical | `7c8313175d06` · 6427 B |
| `SHIP-SHEET.md` | in-both-identical | `42cc05892adb` · 2115 B |
| `cell.mjs` | in-both-identical | `49c8e3aa35a0` · 11415 B |
| `dns-profiles/android-private-dns.md` | in-both-identical | `185d4fac83de` · 2069 B |
| `dns-profiles/linux-resolved.conf` | in-both-identical | `c549a4574a71` · 1269 B |
| `dns-profiles/linux-stubby.yaml` | in-both-identical | `160f1b672983` · 1409 B |
| `dns-profiles/scripture-armor-dns.mobileconfig` | in-both-identical | `1838ae623411` · 4649 B |
| `dns-profiles/windows-doh.md` | in-both-identical | `3b42daffcbd9` · 2630 B |
| `ghidra-scripts/ScriptureScan.java` | in-both-identical | `bd1eee0213e8` · 16635 B |
| `launch.mjs` | in-both-identical | `40cb4d696774` · 4418 B |
| `terms.mjs` | in-both-identical | `b167408c72fb` · 6720 B |
| `test/craft-helper.mjs` | in-both-identical | `0cb2a6294ec6` · 1382 B |
| `test/fixtures-cell/echohash.mjs` | in-both-identical | `25c6036d2d06` · 2246 B |
| `test/fixtures-cell/emitunk.mjs` | in-both-identical | `d2fa380be98a` · 1462 B |
| `test/fixtures-cell/sleeper.mjs` | in-both-identical | `89aeee4c4f0a` · 424 B |
| `test/fixtures-cell/spawner-bad.mjs` | in-both-identical | `125f932ee817` · 1706 B |
| `test/fixtures-cell/spawner-clean.mjs` | in-both-identical | `0d701aba7dd0` · 1574 B |
| `test/fixtures-cell/tierprobe.mjs` | in-both-identical | `2ff663f54a1f` · 1535 B |
| `test/fixtures-cell/tooluser.mjs` | in-both-identical | `5f21b117ebfd` · 2381 B |
| `test/fixtures-cell/trywrite.mjs` | in-both-identical | `af4c15a51b17` · 1839 B |
| `test/fixtures-src/bad.c` | in-both-identical | `f580a3f9b82d` · 642 B |
| `test/fixtures-src/clean.c` | in-both-identical | `1d9aee51a514` · 558 B |
| `test/mesh-tee.mjs` | in-both-identical | `081a13373846` · 1051 B |
| `test/run-tests-v2-airlock.mjs` | in-both-identical | `022f1b03bddb` · 30871 B |
| `test/run-tests-v2-estate.mjs` | in-both-identical | `09175b945a7f` · 36086 B |
| `test/run-tests.mjs` | in-both-identical | `ff2953a1681d` · 46466 B |
| `LICENSE` | in-both-differing | merged `abc82bb4437b` · 1112 B → public `cfc7749b96f6` · 11358 B |
| `OPEN-SURFACES.md` | in-both-differing | merged `06e74cb800d8` · 6564 B → public `6a88666efe8f` · 11001 B |
| `README.md` | in-both-differing | merged `027b55836663` · 33045 B → public `8ff03ab0072b` · 46596 B |
| `airlock.mjs` | in-both-differing | merged `6c24dcc6a0a7` · 11969 B → public `7435188eb00d` · 16326 B |
| `armor.mjs` | in-both-differing | merged `56dbb5b6e095` · 99861 B → public `77e1f74b8ba9` · 118514 B |
| `package.json` | in-both-differing | merged `d1d8bd81a9be` · 527 B → public `96c8bc39ad4f` · 795 B |
| `scan.mjs` | in-both-differing | merged `666b3d86a904` · 42184 B → public `455c8cb4fd36` · 40296 B |
| `test/fixtures-cell/echohash.mjs.scan-report.scripture` | in-both-differing | merged `60ace137c864` · 3935 B → public `78e2bb6916a2` · 12687 B |
| `test/fixtures-cell/echohash.mjs.scripture` | in-both-differing | merged `4a8fcdd6e2f7` · 8948 B → public `7cd81a94771b` · 17659 B |
| `test/fixtures-cell/emitunk.mjs.scan-report.scripture` | in-both-differing | merged `365ebce443e6` · 3942 B → public `1fbe9dced165` · 12670 B |
| `test/fixtures-cell/emitunk.mjs.scripture` | in-both-differing | merged `59626a2f8c97` · 6153 B → public `9596ed487a0c` · 14880 B |
| `test/fixtures-cell/sleeper.mjs.scan-report.scripture` | in-both-differing | merged `491f2d3cfc31` · 3918 B → public `35216e17ab93` · 12651 B |
| `test/fixtures-cell/sleeper.mjs.scripture` | in-both-differing | merged `85fd0c6344d0` · 2508 B → public `e2832e66fb53` · 11242 B |
| `test/fixtures-cell/spawner-bad.mjs.scan-report.scripture` | in-both-differing | merged `0d77e5f9d536` · 3924 B → public `38ca736e7980` · 12686 B |
| `test/fixtures-cell/spawner-bad.mjs.scripture` | in-both-differing | merged `b0a7aaa9bf2a` · 7023 B → public `3fbae4cf95c3` · 15790 B |
| `test/fixtures-cell/spawner-clean.mjs.scan-report.scripture` | in-both-differing | merged `35f3cae5cb71` · 3937 B → public `335f2459ee5e` · 12660 B |
| `test/fixtures-cell/spawner-clean.mjs.scripture` | in-both-differing | merged `f69bd677f72f` · 6523 B → public `295131b77aa2` · 15312 B |
| `test/fixtures-cell/tooluser.mjs.scan-report.scripture` | in-both-differing | merged `c4a4d52d5daf` · 7036 B → public `6d7db1f5092f` · 15776 B |
| `test/fixtures-cell/tooluser.mjs.scripture` | in-both-differing | merged `06c98b311c49` · 9424 B → public `f3427c1a7eff` · 18152 B |
| `test/fixtures-cell/trywrite.mjs.scan-report.scripture` | in-both-differing | merged `f6b157b78763` · 3932 B → public `0bfab01eb862` · 12657 B |
| `test/fixtures-cell/trywrite.mjs.scripture` | in-both-differing | merged `2582cebcbd59` · 7498 B → public `409a6d96472e` · 16185 B |
| `test/run-tests-v2-cell.mjs` | in-both-differing | merged `b36390a07540` · 43338 B → public `df1ce7781657` · 43292 B |
| `test/run-tests-v2-phase4.mjs` | in-both-differing | merged `64deac964e41` · 41317 B → public `a32e0ad8a88d` · 41262 B |
| `test/run-tests-v2-scan.mjs` | in-both-differing | merged `4285406c9661` · 40971 B → public `36c3d531981a` · 40962 B |
| `vaultd.mjs` | in-both-differing | merged `34b8ca5b0416` · 171293 B → public `f5457278e0ec` · 177260 B |

---

## 2. Fold result

**Operation:** in `folded/`, `scripture-armor/` was replaced wholesale with the public line; the engine trio was copied from the merged geometry and edited only at banner-marked lines (§3). No source tree was touched.

**Result: the converged armor tree is internally complete; the engine trio is NOT loadable in folded geometry until RP-1 is decided.** Verbatim probes (full output in `logs/import-probe-*.txt`, node v24.22.1):

- `folded/scripture-armor/armor.mjs` standalone: `LOADED armor.mjs exports 60`
- Folded trio, all three modules:
  `LOAD_FAIL ERR_MODULE_NOT_FOUND Cannot find module '.../folded/scripture-armor/refit-net.mjs' imported from .../folded/lib/armor-native.mjs`
  (egress and bridge fail transitively — both import armor-native.)
- Control, merged geometry: `armor-native.mjs` LOADED with all 25 exports (`armor, Flow, openFlow, wrapEgress, openInbound, …`).
- Syntax: `node --check` OK on all three folded trio files and on folded `armor.mjs`, `vaultd.mjs`, `airlock.mjs` (`logs/syntax-check.txt`).
- Export check (programmatic, `logs/export-check.txt`): public `armor.mjs` has 60 exports; **every** `armor.*` name the trio uses exists in the public line — armor-native uses 14 (`appendEstateEvent, armorDecode, createIdentity, fingerprintOfRaw, frameDigestKind, loadIdentity, openSealedFile, parsePublicBlock, parseScriptureFile, publicBlock, registerIssuances, sealPlaintext, unsealFileKey, verifyFrameSignature`), armor-egress 3, armor-bridge 1 (`appendEstateEvent`). Missing names: **none**. Every relative import inside the folded armor tree itself resolves: **none unresolved**.

**What the pure fold loses (merged-only, no public counterpart):**

1. `refit-net.mjs` — Flow/openFlow (Addendum K/M.8 packet layer). The trio's flow leg and `lib/payload.mjs`'s ESSENTIAL list (`scripture-armor/refit-net.mjs` is named a cannot-start-without file in the merged source, with the comment that `lib/cli.mjs` statically loads fleet-transport → armor-native → refit-net) both depend on it. This is RP-1, the fold's one hard break.
2. `refit-store.mjs` + `refit-gates.mjs` — imported only by the **merged** `vaultd.mjs` (countersigned registry chain / M.1, M.19 budgets, M.26 log sealing; signed owner acts / M.4-M.13). The **public** `vaultd.mjs` imports neither — it uses the Gemini-pass HMAC store-integrity (`storeIntegrityKey`) instead, which public `armor.mjs` itself describes as "DETECTION, not the M.1 countersigned store (still designed, still unbuilt)". Folding therefore trades the merged daemon's chain/owner-act mechanisms for the public daemon's integrity tags + outbox recovery. Flagged under OD-6 (§5), not silently.
3. `refit-estate.mjs` (M.16/M.17/M.20/M.22/M.25) and `custody.mjs` — no engine-side importer in either line; `custody.mjs` is referenced only by the merged-only battery `test/run-tests-refit.mjs`. Both vanish with the pure fold, along with that battery and `test/soak-refit.mjs`.
4. The entire `harness/` tree (77 files) — interop/live-fire/proof/two-endpoint evidence, captures, and the 4.3 merged-geometry batteries (§4). The public line carries none of it; the fold does not destroy it (it remains in `merged/` and in the read-only source), but a Phase-1 staging built from `folded/` alone would not contain it.

**Cross-line probe** (in-process, folded public armor + merged armor, script + output in `logs/cross-line-probe.*`) — verbatim results:

```
BARE_KEY_REFUSED: v4 package requires the recipient identity (ML-KEM key) — a bare X25519 key cannot open it
IDENTITY_OBJECT: unsealed ok, plaintext match = true
MERGED_BLOCK_SEAL_REFUSED: wrap refused: this recipient has no ML-KEM-768 key (pre-v4 identity block). v4 never seals classical-only — have them re-share their identity block from an upgraded copy.
MERGED_IDENTITY_DIR_PUBLIC_LOAD: loaded, kemPub present = true , signFp unchanged = true , sealFp unchanged = true
```

So: identity **directories** auto-migrate in place under the public code (PQ keys added, seal/sign fingerprints unchanged); identity **blocks** already shared with peers do not — a merged-line block cannot receive v4 packages until re-shared from an upgraded copy.

---

## 3. Engine trio re-point list

Applied edits exist **only** in the `folded/` trio copies; each is marked in-file with a `LANE-A FOLD` banner + `LANE-A FOLD RP-n` at the changed line. `diff` of merged vs folded trio shows exactly the banner + the marked lines below — nothing else.

| # | File · line (merged numbering) | Reference | Finding | Disposition |
|---|---|---|---|---|
| RP-1 | `lib/armor-native.mjs:33` + `:36` | `import { Flow, openFlow } from '../scripture-armor/refit-net.mjs'`, re-exported | File absent from public line; no public equivalent (grep of public tree: no `Flow`/`openFlow`/`serveFlows`). Static import ⇒ armor-native, armor-egress, armor-bridge all fail to load in folded geometry (probe §2). `lib/payload.mjs` ESSENTIAL also names this path. | **UNRESOLVED — not applied.** Candidates, coordinator/Robbie decision: (a) retain `refit-net.mjs` as a merged-only carryover file in the converged tree — its four armor imports (`signPayload, verifyPayload, sha256Hex, fingerprintOfRaw`) all exist in public armor.mjs (verified), but its Flow behaviour against v4 identities is **unproven by any suite in either tree's public battery**; or (b) drop the flow leg from the trio (breaks flow-mode peers + payload ESSENTIAL). Banner-marked in folded armor-native. |
| RP-2 | `lib/armor-egress.mjs:196` | `await import('../scripture-armor/refit-net.mjs')` in `flowExchange` | Same missing file; dynamic, so it would fail only when a flow peer is used — but armor-native's static RP-1 import already blocks module load. | **UNRESOLVED — not applied** (same decision as RP-1). Banner-marked in folded armor-egress. |
| RP-3 | `lib/armor-native.mjs:214` (`openInbound`) | `armor.unsealFileKey(me.sealPriv, frame)` | Public `unsealFileKey(keys, frame)` changed signature: identity object required for v4 frames; a bare X25519 KeyObject is accepted for legacy v1–v3 frames only. Pre-fold call refuses every v4 package (probe: `BARE_KEY_REFUSED` above). Passing the identity object is accepted for both legacy and v4 (public code extracts `keys.sealPriv` / `keys.kemPriv`). | **APPLIED in folded copy, marked:** `armor.unsealFileKey(me, frame)`. Probe with the applied form: `IDENTITY_OBJECT: unsealed ok, plaintext match = true`. |
| RP-4 | `lib/armor-native.mjs:169` (`wrapEgress`) | `armor.sealPlaintext(buf, me, peer)` where `peer = armor.parsePublicBlock(peerBlockText)` | Call signature unchanged; semantics changed: public `sealPlaintext` emits **v4 only** and refuses a peer block with no `kem_pub` (probe: `MERGED_BLOCK_SEAL_REFUSED` above). All peers enrolled from merged-line blocks must re-share blocks from upgraded copies before the folded engine can wrap to them. `enrollPeer`/`signFpOfBlock` need no change (Ed25519 sign fingerprint derivation identical; blocks now also carry `kem_pub`/`mldsa_pub`, which `parsePublicBlock` validates). | **No code change — recorded as a semantic re-point / re-enrollment requirement.** Banner-marked in folded armor-native. |
| RP-5 | `lib/armor-egress.mjs:91` (`packageRoundTrip`) | `headers: { 'content-type': 'application/vnd.scripture-armor; v=3' }` | Body now sent is `SCRIPTURE-ARMOR v4` package text. No code in either tree parses this content-type as a gate (grep over both trees: occurrences are setters/captures only). | **APPLIED in folded copy, marked:** `v=3` → `v=4`. Out-of-lane sibling with the same stale value, **not** edited (not in the trio): merged `lib/fleet-transport.mjs:87`. |
| RP-6 | `lib/armor-native.mjs:12`, `lib/armor-egress.mjs:9` (header comments) | "packages are armor.mjs **v3** packages" / "leaves as a Scripture Armor **v3** package" | Comments now false under the converged tree (v4). | **Not edited** (documentation drift only); recorded here so Phase 1 staging updates them with the RP-1 decision instead of this lane guessing. |
| RP-7 | `surface/kernel/armor-bridge.mjs:34–35` | `import * as armor from '../../scripture-armor/armor.mjs'`; `import { readProvenance, recordBeacon, identityDir } from '../../lib/armor-native.mjs'` | Paths unchanged in folded geometry; its sole armor export, `appendEstateEvent`, exists in the public line with the same name/signature. | **No re-point needed.** Folded copy is byte-identical to merged except the fold banner. It still fails to load until RP-1 lands, transitively via armor-native. |
| RP-8 | trio-wide | `armor.loadIdentity` / `createIdentity` call sites | Public `loadIdentity` auto-migrates pre-v4 identities in place and public `createIdentity`/`loadIdentity` refuse on Node < 24 (no ML-KEM). Runtime here is v24.22.1; public `package.json` engines `>=24` vs merged `>=22`. Any 4.4 unit still on Node 22/23 will fail closed at identity load after the fold. | **No code change — recorded as a runtime floor change** the fold imports (Node >= 24 is now a hard floor for the engine's armor path). |

---

## 4. Battery results

### 4a. Public-line suites run against the FOLDED copy (`folded/scripture-armor/test/`, node v24.22.1, self-contained: local unix sockets / loopback / tmp dirs only; no external network — the one `https://example.invalid/...` string in `run-tests-v2-scan.mjs` is fixture source text fed to the scanner, not a call)

| Suite (folded copy) | Command | Exit | Verbatim result line(s) from output |
|---|---|---|---|
| run-tests.mjs | `node test/run-tests.mjs` | 0 | `53/53 checks passed` · `ALL TESTS PASSED` |
| run-tests-v4-pq.mjs | `node test/run-tests-v4-pq.mjs` | 0 | `22/22 checks passed` · `ALL V4 PQ TESTS PASSED` |
| run-tests-v2-airlock.mjs | `node test/run-tests-v2-airlock.mjs` | 1 | `54/61 checks passed` — 7 failures, all in case [4]; **control run on pristine public tree: identical `54/61 checks passed`, exit 1, same 7 failures** (see notes) |
| run-tests-v2-cell.mjs | `node test/run-tests-v2-cell.mjs` | 1 → 0 | first run `89/94 checks passed` (sibling-geometry artifact, see notes); re-run with sibling placed: `94/94 checks passed` · `ALL CELL BATTERY CHECKS PASSED`, exit 0 |
| run-tests-v2-estate.mjs | `node test/run-tests-v2-estate.mjs` | 0 | `==== Closure 4 battery: 27 passed, 0 failed ====` |
| run-tests-v2-phase4.mjs | `node test/run-tests-v2-phase4.mjs` | 0 | `TOTAL: 68 passed, 0 failed` · `ALL PHASE-4 REGRESSION CHECKS PASSED` |
| run-tests-gemini-fix.mjs | `node test/run-tests-gemini-fix.mjs` | 0 | `23/23 checks passed` · `ALL GEMINI-FIX TESTS PASSED` |
| run-tests-v2-scan.mjs | `node test/run-tests-v2-scan.mjs` | 0 (re-run; first attempt timed out — see notes) | `==== Closure 1 battery: 83 passed, 0 failed, 4 deferred(phase2) ====` |

Notes on the non-green rows (failures written in, not smoothed over):

- **run-tests-v2-airlock — case [4] only.** All 7 failures are the one case ("IN critical binary: refused at the scan gate, sealed into quarantine, beacon fires, session closes on first strike"): the daemon never recorded the critical crossing within the suite's 180 s wait and the session closed `peer-gone` (peer lifetime was 25 s; the binary chamber scan did not finish inside the window on this VM). **Control run:** the identical suite run against a pristine copy of the public tree (`/tmp/lane-a-control/scripture-armor-v2/`, same sibling geometry) produced the identical result — `54/61 checks passed`, exit 1, same 7 named failures (diff of FAIL lines: identical except session UUID/timestamp). **This failure is pre-existing in this environment and is not caused by the fold.** Root cause not proven in-lane; the pattern (scan of the gcc-built `bad.bin` binary not completing before the peer window closes) points at chamber-scan speed on this VM, the same slowness seen in run-tests-v2-scan below.
- **run-tests-v2-cell — geometry, then green.** First folded run: `89/94`, exit 1 — all 5 failures in case [D11] with `Error: Cannot find module '.../folded/scripture-armor-standalone/armor.mjs'`: the suite hardcodes the v1 tool at `<armor-root>/../scripture-armor-standalone` (same in `run-tests-v2-scan.mjs`; `run-tests-v2-phase4.mjs` uses the absolute `~/workspace/scripture-armor-standalone/armor.mjs`). Neither armor tree contains that sibling — in merged geometry (`src-private/`) it is likewise absent; it exists only as `~/workspace/scripture-armor-standalone`. With a copy placed at `folded/scripture-armor-standalone/` (test geometry only), re-run: **`94/94 checks passed` / `ALL CELL BATTERY CHECKS PASSED`**, exit 0. Phase-1 staging must reproduce this sibling placement (or the suites' D11-class cases fail for a non-code reason).
- **run-tests-v2-scan — first attempt hit this lane's 900 s timeout (exit 124) while still progressing — 53 PASS / 0 FAIL on the log at kill, stopped inside section [22] of ~26 (the Ghidra chamber lane is simply slow on this VM). Re-run with a 2400 s window completed: **exit 0, `==== Closure 1 battery: 83 passed, 0 failed, 4 deferred(phase2) ====`** — the exact scan line the v1.1.1 Gemini-fix report records (83/0/4). Log: `logs/run-tests-v2-scan-rerun.log` (first attempt: `logs/run-tests-v2-scan.log`).**
- Totals across the eight suites run in-lane: 53 + 22 + 61 + 94 + 27 + 68 + 83 + 23 = **431 checks — the same headline total the v1.1.1 Gemini-fix report claims for the public battery** — of which **424 passed, 7 failed** (all 7 in airlock case [4], identical in the pristine-public control), plus **4 deferred(phase2)** inside the scan suite's 83. No 431/431 claim is made for the folded tree; the honest folded number in this environment is 424/431 with a control-identical failure set.

### 4b. 4.3 merged-geometry batteries — existence inventory (NOT run by this lane; no runs invented)

These exist as runnable files in the read-only source at `~/workspace/kingmaker-engine-build/src-private/scripture-armor/harness/` and were copied into `merged/scripture-armor/harness/`. Their import geometry (`../../../lib/armor-native.mjs` = `src-private/lib/`) requires the **full src-private tree**, not this lane's trio-only copy, so they cannot run honestly inside the lane dir; they are Phase-1 re-run items against the assembled unit. Per `harness/FIX-REPORT.md:166`: "integration 36/36, widening 11/11, restart probe PASS" is the recorded 4.3 result being re-proven, not a result of this lane.

| Battery (4.3 class) | Runnable file (src-private path) | Recorded 4.3 result (source: harness/FIX-REPORT.md) |
|---|---|---|
| Integration 36/36 class | `scripture-armor/harness/interop/run-interop.mjs` (+ `harness/proof/relay.mjs`, `harness/proof/tap.mjs`; results in `harness/interop/results.json`) | 36/36 — note FIX-REPORT's warning: the original interop script asserts pre-fix behaviour in cases 11a-i / 11e-iv / 11e-v and will fail those **as written** against fixed trees; the widening battery is the post-fix statement |
| Widening 11/11 class | `scripture-armor/harness/interop/run-interop-widening.mjs` (results in `harness/interop/results-widening.json`) | 11/11 (W1–W8 incl. guest-bundle cases) |
| Restart probe | `scripture-armor/harness/interop/probe-served-ledger-restart.mjs` | `PASS — first=200, after-restart replay=400, totalApiCalls=1` |
| Two-endpoint proof | `scripture-armor/harness/two-endpoint/run-two-endpoint.mjs` | 20/20 (per BUILD-PLAN grounding docs) |
| Live-fire | `scripture-armor/harness/live-fire/run-live-fire.mjs` | in `harness/live-fire/results.json` |
| Proof harness | `scripture-armor/harness/proof/run-proof.mjs` | in `harness/proof/proof-output.txt` |
| Refit battery (merged-only) | `scripture-armor/test/run-tests-refit.mjs` + `scripture-armor/test/soak-refit.mjs` | covers refit-*/custody modules the pure fold removes (§2) — no public-line counterpart exists |

Also present in both trees' `test/` (identical bytes): `run-tests.mjs`, `run-tests-v2-airlock.mjs`, `run-tests-v2-estate.mjs` — run by this lane in their public-line form (§4a).

---

## 5. Open decisions routed around (OD-1…OD-7) — flagged, never defaulted

| OD | Where this lane touched it | What was done / not done |
|---|---|---|
| **OD-1** (parked modes `relay`, `direct-residual`, `legacy-plain`) | `folded/lib/armor-egress.mjs` `classify()` still implements `relay` and `direct-residual` exactly as merged; the fold neither closes nor blesses them. (No `legacy-plain` mode exists in the trio; the merged armor's legacy package formats v1–v3 remain openable by the public line — proven by run-tests-v4-pq legacy cases.) | **Unchanged, flagged.** Banner-marked in folded armor-egress. Phase 1/2 completeness still gated on Robbie's call. |
| **OD-2** (exchange backing / Solomon scope) | Not touched by the armor fold; nothing in the trio or the converged tree references the exchange. | No action; noted only so the absence is explicit. |
| **OD-3** (Node default-header exposure) | `armor-egress.mjs` is the named surface: `packageRoundTrip` sets only `content-type` on the outer POST (Node fetch default headers ride outside the sealed body), and `fetch()` passes caller `headers` straight to `fetchImpl` on the `local` and `direct-residual` legs. The BUILD-PLAN "defaults to FIX" was **not** implemented by this lane. RP-5 changed only the armor content-type **value** (v3→v4 label), which is not the OD-3 fix. | **Flagged, NOT fixed, NOT defaulted.** Banner-marked in folded armor-egress. Phase 2.4 remains exactly as open as before the fold. |
| **OD-4** (mesh vault host pick) | Not touched; the converged `vaultd`/estate code carries no host pick. | No action. |
| **OD-5** (Apple Developer enrollment) | The public line brings `mac/install-daemon.sh` + `org.ronininc.scripture-vaultd.plist` into the fold, but nothing in this lane installs or enrolls anything; the ES entitlement lane is untouched. | No action; fold is file-level only. |
| **OD-6** (M.1 countersigned store + M.2 threshold identity) | **Directly implicated by the fold:** the merged daemon's M.1 chain machinery (`refit-store.mjs`: `chainRegistrySave`, `verifyAnchoredRegistry`, `anchorAdvance`, budgets, log sealing) and owner-act gates (`refit-gates.mjs`) have no public-line counterpart; the public daemon substitutes HMAC store-integrity, which its own code calls detection, not M.1. The pure fold therefore **removes working M.1-adjacent code from the shipping line** while OD-6 (schedule M.1/M.2 into 4.4 or defer) is still open. | **Flagged as the fold's largest silent-loss risk after RP-1.** This lane did not retain the refit files on its own authority and did not delete them from anywhere — they remain in `merged/`. Coordinator decision needed alongside RP-1: if M.1 is scheduled into 4.4, `refit-store.mjs`/`refit-gates.mjs` (and a public-vaultd port or merged-vaultd retention) must be re-planned, not assumed. |
| **OD-7** (Whop activation) | Not touched. | No action. |

**Other decisions this lane routed around rather than taking:**
- **RP-1 carryover vs drop** (§3) — the fold was executed as a pure replacement per the tasking; the flow-leg consequence is recorded, not repaired by quietly keeping `refit-net.mjs`.
- **Peer re-enrollment (RP-4)** — no peer blocks were rewritten; the requirement is recorded.
- **Node >= 24 floor (RP-8)** — recorded; no unit's runtime was changed.
- **Licence** — the fold lands the public Apache-2.0 LICENSE over the merged placeholder by replacement, matching the public repo's existing state; no licence text was authored in-lane.

---

## 6. Fold state — one paragraph

The two armor lines are converged in `folded/` as a pure public-line replacement: all public suites that completed in this environment pass against the folded copy (53/53, 22/22, 94/94, 27/27, 68/68, 23/23; airlock 54/61 with the identical failure set in a pristine public control; scan 83 passed / 0 failed / 4 deferred (second attempt; the first hit a 900 s lane timeout mid-run with 0 failures logged)). The converged tree itself loads and is internally complete. **The fold is not yet shippable as the engine's armor**: the trio does not load in folded geometry until RP-1 (refit-net) is decided, v4 wrapping requires peer blocks to be re-shared (RP-4), and the M.1/owner-act loss rides on OD-6. Those three items are the Phase-0.1 exit questions for the coordinator; everything else in this lane is done and evidenced in `logs/`.
