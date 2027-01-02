# LAUNCHER lane — work report (2026-12-20)
Source of truth audited: ronininc/ronin-launcher @ main 85f5b87e (README: 0.3.30 baseline from Studio rev 2cbaeef, candidate build 33001 from 91cfca00, prerelease only, not notarized/installed, update feed unchanged). Read via GitHub MCP, one lane, no pushes.

## Item 1 — Multi-tenancy: DEFECT LIST (not end-to-end proven)
The simultaneous-account core is built but NEVER WIRED in the shipped tree:
1. `app/src-tauri/src/account.rs` — `profile_commands` module: namespaced session index (`account_session_index.rs`, per-account keychain keys `account-session/v2/<id>`, generation-checked sign-out that leaves other accounts intact), `MacProfileOwner` (instance lock + keychain vault), `list/select/add/migrate`. Fixture test `account_native_profile_calls_keep_three_sessions_and_scope_paid_responses` keeps 3 sessions — FIXTURE-GRADE ONLY, unrun in this lane.
2. `app/src-tauri/src/lib.rs` — IPC commands `account_profiles_list/select/add` ARE registered, BUT `AppState.account_profile_owner` is initialized `None` at app setup and **never assigned anywhere** (grep: 1 declaration, 3 reads, 1 init, 0 writes). `MacProfileOwner::acquire` and `migrate` have **zero call sites**.
3. Consequence on the real 0.3.30 build: `account_profiles_list` returns `{ready:false}`; `select`/`add` return "Concurrent Ronin account profiles are not ready on this installation." The UI in `app/src/account.js` (`account_profiles_list` → `ready===true` branch with "Sign in another account" / "Other accounts remain signed in") is therefore unreachable; every install falls back to the single-account legacy flow.
4. Comment in account.rs states the gate: "Not registered as IPC until paid-product state and cross-app runtime isolation are account-scoped." Paid cache is account-scoped in part (`account_scopes.rs`), but the owner wiring was never landed.
5. "Exiting in parallel": per-account sign-out is designed (snapshot/generation CAS in `sign_out_snapshot`, test asserts other sessions survive). No parallel-exit / all-accounts exit path was found, and none can run while the owner is None.
FIX (for main chat / Studio build, not this lane): in lib.rs setup, acquire MacProfileOwner against the private data dir and store it in AppState; run the legacy→namespaced migration on first verified sign-in; then E2E proof on a Mac with 5 real accounts signed in simultaneously + parallel sign-out, receipt recorded. Wall: E2E proof is Mac-seat only — the VM cannot run the macOS keychain vault.

## Item 2 — Headscale/Tailscale docking: STAGED, wall named
Exists: `app/mesh-adapter/` — Go tsnet adapter, requires an exact loopback Headscale ControlURL, one-time enrollment key file (0600, deleted after read), moves opaque Scripture Armor envelopes to a relay on 100.64.0.0/10; darwin-arm64 build script only; unit tests in main_test.go (fixture-grade, unrun here).
Missing: no companion-device live dock proof; no Linux/Windows adapter build; Launcher-side credential-socket host wiring not verified E2E.
WALL: live dock needs (a) the home head (Headscale) running on the home server, (b) a real companion device enrolling, (c) Mac-seat Launcher running the adapter. None are reachable from this VM. Unblocks: Robbie's seat session with the Studio + a phone, head up.

## Item 3 — Linux publish prep: NO 0.3.30 ARTIFACT EXISTS
Verified lineage folder `~/workspace/site-launcher-platforms-2026-10-29/artifacts-linux/` holds ONLY 0.3.2 (built 2026-10-29, frozen 535e350):
- AppImage 83,999,224 B sha256 cc8a17c6cd70d7343ffcb999d670a8d167bdc7330c11787643c501fbeb0ca9fa
- .deb sha256 eef1b701e00d4ed7537d1b562be2e94ec3c1e86215274af854797e0e7acf23d0
- .rpm sha256 e9698ef000d2a2578f10103f76e068101373b56f8a5f00dd7861b7ff475c713b
Unsigned (no signature posture to verify beyond hashes). A 0.3.30 Linux build must be produced from 85f5b87e (Tauri Linux build on the VM is the historical route — 0.3.15 Linux was built that way 2026-11-07) before any publish card can be written. Publish/upload remains an owner act.

## Item 4 — Windows scope (for Robbie's ruling, not a build)
No Windows build environment exists in the fleet. Proven 2026-10-29: cannot build from Linux (ring/lib.exe dead end).
Options: (A) GitHub Actions `windows-latest` runner — workflow drafted 2026-10-29 in the site-launcher-platforms work; CI builds are UNSIGNED per the repo README; signing needs a Windows code-signing cert + seat step. Cost: Actions minutes on a private repo + cert if signing is required. (B) A Windows machine/VM in the fleet — acquisition + maintenance cost, full local Tauri build + signing control. (C) Defer Windows; ship Mac+Linux only.
Ruling needed: A vs B vs C, and whether an unsigned CI build is acceptable as a first Windows artifact.

## Item 1 — FIX PREPARED (2026-12-20, priority order)
`launcher-work/multi-tenancy-wiring.patch` against 85f5b87e (files: app/src-tauri/src/lib.rs, app/src-tauri/src/account.rs), UNCOMPILED — macOS-only code, cannot build on this Linux VM; seat-verify on the Studio.
Changes: (1) MacProfileOwner::acquire and ::migrate widened pub(super) -> pub(crate) (lib.rs could not call them at all); (2) lib.rs setup creates a dedicated 0700 private dir `account-profile-v2` under app_data_dir (InstanceLock refuses anything looser), acquires the owner, stores it in AppState instead of the hardcoded None — failure logs once and leaves the legacy flow untouched (fail closed); (3) account_sign_in, after a successful legacy sign-in, attempts owner.migrate(email,password) — first verified sign-in converts the legacy slot to the namespaced index, after which account_profiles_add/list/select go live; migration failure is non-fatal and leaves profiles not-ready.
Still owed for E2E proof (Mac seat): apply patch, build, sign in 5 accounts simultaneously, verify all 5 listed + view switching, sign one out and verify the other 4 survive, exit all in parallel. No GitHub push from this lane — main chat serializes.

## Acceptance-bar pre-verification (2026-12-20 16:17 order — "the next time I test this, it should be done")
- Patch pre-verified VM-side: regenerated with repo paths (a/app/src-tauri/src/...), `git apply --check` + apply against pristine 85f5b87e files PASSES, output byte-matches the patched working copies. Receipt 2026-12-20.
- Mesh-adapter Go tests: running on VM (go1.27.4 toolchain + tailscale deps download is slow; result appended when it lands).
- Linux 0.3.30 build: delegated as a dedicated VM-side attempt (historical VM route from 0.3.2/0.3.15) — outcome appended to launcher-work/linux-build/RESULT.md when it lands. Item 3 stays OPEN until that returns.
- Seat packet is NOT presented until: Linux attempt resolved, mesh test result in, patch verified (done). Remaining seat-only steps are exactly the ones in the SEAT-BATCHED note — no other blockers are expected to be discovered at the seat if these close.

## VM PILE RUN (2026-12-20 16:17 correction — proof in the VM, not the seat)
All runs on this VM against the REAL code from ronin-launcher @85f5b87e, harness in launcher-work/vm-proof/:
1. account_session_index.rs standalone (rustc --test): 4/4 PASS — incl. multiple_stay_live_and_select_never_switches_other_accounts_off, late_sign_out_does_not_sign_out_new_view_or_new_generation, migration guards.
2. Five-account E2E (real session_index code, in-memory Store, Robbie's scale): PASS — 5 accounts live simultaneously, view switching to each leaves all 5 live, signing out acct-3 leaves 4 and acct-3 cannot be re-selected, parallel exit of the remaining 4 from pre-captured snapshots ends clean (0 live, no selection).
3. Full account-module crate (cargo test; real account.rs PATCHED version + real account_session_index.rs + real account_keychain_vault.rs + real account_scopes.rs; install_command Envelope/parse_envelope verbatim — its unseal/run functions omitted as they pull armor_package/kingmaker and are not account logic): 14/14 PASS — incl. profile_commands keep-three-sessions + paid-response scoping, keychain-vault reopen preserves all profiles (in-memory fake keychain), paid-cache cross-account isolation, envelope/login/records/confirm parsing, session file roundtrip.
4. Patched lib.rs/account.rs: git apply verified (above); standalone rustc parse shows no syntax errors (only expected unresolved-import errors outside the crate).
GRADE: the account/session logic is proven end to end at every level the VM supports. NOT proven, named once: macOS Keychain vault behavior (Security-framework Mac Keychain impl, cfg-macos) and the Tauri app build with the patch — the VM has no macOS SDK; the patched account.rs compiled and passed here because profile_commands' non-mac parts are platform-independent, but MacProfileOwner itself (cfg-macos) only compiles on macOS. Evidence: account_keychain_vault.rs macos mod is the only macOS-keychain surface; everything it feeds passed against the identical Store/Vault logic with a fake keychain.

## Item 2 — VM pile addition (2026-12-20)
mesh-adapter (real main.go + main_test.go + go.mod/go.sum @85f5b87e): `go vet` clean, `go test -count=1 ./...` PASS (ok kingmaker.local/mesh-adapter 0.286s) on this VM. First attempts died on the 512 MB /tmp tmpfs and toolchain download time — rerun with GOCACHE/GOTMPDIR on workspace disk passed. Grade: adapter code compiles, vets, and its unit tests pass in the VM. The live companion dock (home Headscale head + real device) remains the only unproven part, as named before.

## Item 3 — Linux build attempt (2026-12-20, full receipts in launcher-work/linux-build/RESULT.md)
Source acquisition PROVEN: pristine 85f5b87e tree acquired via Git Trees + Blobs API — 219 files, 9,160,070 B, every blob SHA verified locally. Environment PROVEN: all historical Tauri Linux deps present (gtk 3.24.41, webkit2gtk 2.52.6), rustc 1.99.1, node 24.
PRISTINE BUILD: FAILS — exactly 5 compile errors, all in app/src-tauri/src/signed_product.rs / Cargo.toml: (1) macos-only kingmaker_placement_requirement() called from an ungated caller; (2-5) ungated unix code uses libc, but Cargo.toml declares libc only under cfg(target_os="macos"). A cross-platform gating defect introduced after 0.3.15 (which built clean on this VM). Not an environment problem.
FIX PREPARED: launcher-work/linux-gating-fix.patch — libc moved to cfg(unix) dependencies + a non-macOS stub for kingmaker_placement_requirement (unreachable at runtime; the caller early-returns on non-macOS). Patched build running in the VM; result appended when it lands.
