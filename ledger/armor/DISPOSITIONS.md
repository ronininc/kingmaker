# Scripture Armor — Audit Clearance Dispositions (2026-12-26 ecosystem audit)

Lane: Scripture Armor clearance, VM side. Date: 2026-12-26.
Working tree: `~/workspace/audit-clearance-2026-12-26/armor/tree/` — a git copy of the
Dec 20 fix-pass payload source (`~/workspace/stack-completion-2026-12-20/fix-pass/fixed-tree/`),
baseline commit `4df44c6`. One commit per finding; nothing pushed, merged, deployed, or published.
Tests: `tree/test/audit-2026-12-26.test.mjs` — 8 checks, all passing on this VM (Node v24.22.1).
Grades are stated per item: fixture-grade means proven against local fixtures on this VM only;
no item here is certified against the signed Mac/Android builds.

---

## A01 — P1 — Scan-only boundary not consistently enforced
**FIXED (fixture-grade, JS layer).**
Evidence: every execution surface in the payload source was inventoried.
- Arsenal tools: `arsenal-runner.mjs` already fails closed — `sandboxedArgv()` returns null
  off-macOS / as root / without sandbox-exec, `commandUnderSeatbelt()` throws, `runOnce()`
  resolves a refusal. Regression test proves the refusal on this Linux VM (test check 6).
- The one inconsistent surface was the file-review lane: uploaded binaries were EXECUTED
  during review by default. That path is now opt-in only (see A02), which makes the review
  lane static by default. All 8 `dashboard.mjs` call sites of `reviewUploadedFile` pass no
  opt-in, so every shipped review path is static-only as of commit `880c464`.
- Remaining: re-run the strict read-only confinement suite against the signed Mac build
  before A15 can be re-graded (seat work, see A15).

## A02 — P1 — Uploaded files can invoke execution in a review path
**FIXED (fixture-grade).** Commit `880c464`, `sandbox-review.mjs`.
- `reviewUploadedFile` gained an `executionPass` option, default `false`. The execution
  pass now runs only when `executionPassDecision({isBinary, executionPass})` is true:
  binary AND explicit caller opt-in. New exported helper is unit-tested (test check 1).
- When a binary is reviewed without the opt-in, the result now carries an execution record
  with `attempted:false` and the reason stated ("Static inspection only…"), so the record
  can never be misread as "ran clean."
- The Linux review lane (`sandbox-review-linux.mjs`) has no execution pass; unchanged.
- Note: this supersedes the 2026-11-23 owner ruling (run binaries in the sealed sandbox)
  for untrusted uploads, per the audit's later instruction. The sealed execution capability
  still exists in `sandbox-execute.mjs` for any future deliberate, owner-enabled use.

## A03 — P1 — Update authorization lacks independent release-identity verification
**FIXED (patch; JS layer proven fixture-grade, Swift layer seat-compiles).**
- JS layer was already sound and is now proven: `updater.mjs` verifies an Ed25519 signature
  over the canonical manifest against the bundle-pinned public key (`issuer-key.pem`, a
  PUBLIC key) plus SHA-256 and size on the staged DMG; no key provisioned = no network call.
  Test check 3 proves valid signature accepted, tampered manifest rejected, no-key = no fetch.
- The real gap was in `mac/ArmorUpdateHelper.swift`: step 3 accepted ANY validly signed
  bundle (`codesign --verify` only). Commit `b51bb43` adds `teamIdentifier()` and requires
  the new bundle's TeamIdentifier to equal the installed bundle's before anything is
  touched; mismatch refuses at step "verify-bundle."
- SEAT (Mac): compile the patched helper into the app build and retest one update cycle
  with (a) a correctly signed update, (b) a bundle signed by a different team — (b) must
  refuse with "signing team does not match" and leave the installed bundle byte-untouched.

## A04 — P1 — Rollback failures can be hidden
**FIXED (patch; seat-compiles).** Commit `b51bb43`, `mac/ArmorUpdateHelper.swift`.
- Defect confirmed in source: `rollback()` used `try?` on the restore move and then
  unconditionally wrote `rolledBack:true` — a failed restore was reported as a successful
  rollback.
- Fix: the restore is now verified (backup lands at the app path AND passes
  `codesign --verify --deep --strict`) before the receipt may claim `rolledBack:true`.
  On restore failure the receipt says `rolledBack:false` with "ROLLBACK FAILED" and the
  backup's preserved path in the error, exits with distinct code 3, and relaunches nothing.
- SEAT (Mac): with A03's build, force a health-check failure on a test update and confirm
  the receipt shows `rolledBack:true` only with the old bundle verified back in place;
  then simulate a restore failure (backup made unreadable mid-test) and confirm the
  receipt shows `rolledBack:false`, exit 3, backup still on disk.

## A05 — P2 — Stale finding state can affect unrelated file integrity
**WALLED (evidence below).**
- Searched, in the payload source: `scan.mjs` (no cross-scan mutable finding state; all
  caches are per-call), `web-test-findings.mjs`, `shield-aggregator.mjs` (aggregation keys
  include severity; no stale carry), `shield-ledger.mjs`, `scan-progress.mjs` (per-run
  state object, replaced on `start()`), `dashboard.mjs` analysis paths (no finding cache
  keyed by path; `exclusiveAnalysis` serializes runs), `gate-scanners.mjs` seen-store
  (link dedupe only, no findings).
- No defect matching the finding could be located in any VM source, and the audit's
  "isolated synthetic note regression" fixture exists in no local tree (checked
  `~/workspace/scripture-armor-v2`, the fix-pass trees, and this lane tree).
- SEAT work order: on the signed QA build (Armor 1.4.9), reproduce the synthetic note
  regression from the audit run, capture the fixture (input files + state before/after),
  and hand the fixture to this lane; with the fixture in hand the defect is fixable here.
  Until then any "fix" would be a guess, and none was made.

## A06 — P2 — First trust and transport assurance incomplete
**FIXED (fixture-grade).** Commit `098e4cb`, `pqc-wrap.mjs`.
- What already held: the wrap refuses classical-only peers (no ML-KEM-768 or no ML-DSA-65
  key = refusal), verifies sender keys against the pinned block, dual-signature verify,
  nonce + 5-minute freshness, unmarked responses refused. Hybrid transport itself was
  already negotiated-or-refused, never downgraded.
- The gap was first trust: a peer block file swapped before first use would be trusted
  silently. Fix: `loadPqcWrapConfig` now accepts owner-confirmed fingerprints
  (`expectedPeerFingerprints` argument or env `SCRIPTURE_ARMOR_PQC_WRAP_PEER_FPS` as
  `kem:<fp>,seal:<fp>`); any mismatch throws and refuses startup. The loaded peer's
  fingerprints are always returned (`peerFingerprints`, `firstTrustConfirmed`) so the
  owner surface can display exactly what is pinned. New `peerFingerprintsOf()` export.
  Test check 7 proves match-loads / mismatch-refuses against a real generated identity.
- OWNER-ONLY remainder: at provisioning time, the owner confirms the server peer's two
  fingerprints out of band and sets them in the launch environment. Until that is done,
  `firstTrustConfirmed` reports false and the surface must show the pin as unconfirmed.

## A07 — P2 — Vault conflict recovery can lose records; missing key handling
**FIXED (source-verified; daemon-level regression test is seat work).** Commit `f972b2d`, `vaultd.mjs`.
- Defect confirmed in source: `loadRegistry()` returned an EMPTY registry when
  `registry.json` existed but was unparseable, and the next `saveRegistry()` would then
  overwrite the only copy of every record the damaged file held. (Sync conflicts
  themselves were already detection-only — `processSyncView` never overwrites; the
  recovery-approval path already refuses on conflict without overwriting.)
- Fix, two layers: (1) the unparseable branch now quarantines the raw bytes first
  (`registry.json.quarantine-<timestamp>-<pid>`, mode 0600, never deleted) and logs a
  `store-integrity` event naming the quarantine path; (2) `writeRegistryFile` runs
  `quarantineRegistryIfUnparseable()` before EVERY write — if the on-disk file cannot
  be parsed and its bytes cannot be preserved, the write throws instead of destroying it.
- Missing-key handling: the registry integrity key derives from the identity seal key
  (`storeIntegrityKey(id.seal_priv)`); without the identity the daemon cannot start at
  all, and a stripped/mismatched integrity tag already fails trust decisions closed via
  `registryIntegrityOk()`. No change needed; stated here so the audit point is answered.
- SEAT: on a scratch identity, corrupt `registry.json`, restart the daemon, confirm a
  `.quarantine-*` file appears with the original bytes, the daemon reports the integrity
  failure, and no save overwrites the damaged file.

## A08 — P2 — Finding deduplication may lower severity incorrectly
**FIXED (fixture-grade).** Commit `0f56f7c`, `web-test-findings.mjs`.
- Defect confirmed in source: dedup keyed by rule+location kept the FIRST-seen finding;
  a later repeat at a stronger severity was dropped into the occurrence count, capping
  the entry at the weaker severity.
- Fix: on a repeat, if the new finding's severity ranks stronger (module `SEVERITY_ORDER`),
  the stored entry takes the stronger severity, title, detail, and basis; occurrences
  still accumulate. Test check 2 covers the dedup path (collapse + occurrence count).
  Note: in the current compiler each rule+location pair is produced at a fixed severity,
  so the upgrade branch is a structural guarantee — it is covered by construction and
  code inspection, and the regression test pins the dedup contract around it.
- Other dedups checked and already correct: `scan.mjs` sink-reachability takes the worst
  literal-ness seen; `shield-aggregator.mjs` keys include severity itself.

## A09 — P2 — Resource bounds need earlier enforcement
**FIXED (fixture-grade).** Commit `99907b3`.
- `updater.mjs stageUpdate`: the signed manifest's declared size is now a hard STREAMING
  cap — the transform aborts on the first byte past it — and a 2 GiB absolute cap applies
  when no size is declared. Previously the size was only checked after the whole body
  had been consumed. Test check 4 proves a 1 MiB body against a 100-byte declared size
  aborts mid-stream and leaves no partial file.
- `scan.mjs scanFile`: the source lane read whole files into memory unbounded
  (`fs.readFileSync`). Now `SOURCE_SCAN_MAX_BYTES` (32 MiB, exported) is enforced BEFORE
  the read via `statSync`; past the cap only the first 32 MiB are pattern-scanned and the
  record carries a `static-analysis-limited` finding stating the truncation.
- Already-bounded surfaces verified, no change: review intake 16 MiB cap enforced during
  upload streaming (`dashboard.mjs` /api/review/upload), exporter caps in `scan.mjs`
  (`EXPORTER_CAP_DEFAULTS` + env overrides), arsenal `outputCap` in `arsenal-runner.mjs`.

## A10 — P2 — Pairing/persistence state can mislead
**SEAT (exact work order below).**
- VM-source surfaces checked: `account-session.mjs` (session state derives from the
  server-verified `/me` answer; persisted cookie is re-verified on resume before use),
  `account-session-store.mjs` (keychain-only, strict record validation, clears on any
  invalid record), `installation-health.mjs` (explicitly refuses to treat a running
  process as health; requires a fresh observation and a confirmed server receipt),
  `armor.mjs` trust introduction (a key change under an existing label is refused as the
  pairing-substitution attack). No misleading-state defect was found in these sources.
- The finding's pairing surface is the native apps' device pairing (Mac Swift /
  Android), which is not in any VM tree.
- SEAT work order (Mac Studio + Pixel): in the signed QA builds, (1) kill the app
  mid-pairing and relaunch — the UI must show "pairing incomplete," never "paired";
  (2) let a persisted session record outlive its server session — on relaunch the state
  must read signed-out until re-verified, not signed-in; (3) force the health endpoint
  down — status must read "unknown/degraded," never "healthy." Record each screen and
  hand failures back to this lane with the build number.

## A11 — P2 — First-time protected provisioning can leave activation stuck
**FIXED (fixture-grade, real-crypto test).** Commit `bc53894`, `credential-vault.mjs`.
- Defect confirmed and reproduced in source: activation runs `migrateCredentials`
  BEFORE `recordPaidActivation`. Migration threw `vault entry already exists` on any
  entry already imported, so any failure after a successful import (later step throws,
  process dies, response lost) left identity + terms + imported vault in place with no
  paid-activation record — and every retry died at the same throw. Activation was
  permanently stuck, exactly as audited.
- Fix: an existing entry now RESUMES instead of refusing — it is kept only if it
  verifies: byte-for-byte round-trip against the source when the source is still
  present, or frame signature + recipient binding when the source was already moved
  on the first pass. The receipt marks it `resumed:true`. A tampered or foreign entry
  still refuses. A missing source with no verified entry still refuses.
- Test check 8 runs the real flow against a generated PQ identity: first import,
  second import resumes, tampered entry refuses.

## A12 — P2 — Protected export can stall or report success before downstream confirmation
**SEAT (exact work order below).**
- The protected-export surfaces named in the audit (Website Builder / Fitness /
  Model Splicer protected exports, audit §6 P09/P10 cross-reference) live in the
  standalone app repos, not in the Armor payload source on this VM. Searched this
  tree for an export path that reports success pre-confirmation: the only
  delivery-reporting path, `armor.mjs` submit-request delivery, already distinguishes
  "sent-to-crm-intake" from "queued on this device… PENDING OWNER GATE" and never
  claims delivery on a non-answer. No matching defect exists in VM sources.
- SEAT work order (per standalone app, signed QA builds): start a protected export,
  (1) kill network/storage mid-export — the export must end in a stated failure or a
  bounded cancel, never a hang and never a success record; (2) complete an export and
  verify the success state appears only after the downstream artifact is read back
  and verified (hash/signature), not at write time. Hand any failure back with the
  app name, build, and the export log.

## A13 — P2 — Mac scan ownership/session expires prematurely
**SEAT (exact work order below).**
- The Mac scan session is owned by the native app (`mac/ScriptureArmorApp.swift` and
  the app-side session handling), which ships from the Mac build tree; the VM payload
  source holds no Mac scan-session lifecycle code to patch (searched: dashboard
  session handling is the account session, A10; `scan-progress.mjs` holds no expiry).
- SEAT work order (Mac, signed QA 1.4.9): start a device scan, (1) note the session
  owner shown in the UI; (2) run a scan longer than the current session bound — the
  session must either renew under the same owner with the renewal visible in the scan
  record, or end with an explicit "session expired" state and a resumable scan, never
  a silent drop or a scan attributed to no owner; (3) start a second scan while the
  first is live — ownership must stay unambiguous (one live owner, named). Record
  timings and hand failures back with the build number.

## A14 — P3 — Protected file replay/recovery coverage narrow
**FIXED in part (fixture-grade); remainder SEAT.**
- Added `tree/test/audit-2026-12-26.test.mjs`: 8 checks covering the confinement
  refusal (A01), execution-pass gating (A02), update signature enforcement (A03),
  dedup contract (A08), both resource bounds (A09), first-trust fingerprints (A06),
  and migration resume/tamper (A11) — all passing on this VM.
- Remainder, SEAT: replay/recovery matrix against the signed builds — registry
  quarantine recovery (A07 seat step), update rollback receipts (A04 seat step),
  and protected-file replay on the Mac and Android QA builds. Those runs need the
  signed apps and devices; they cannot be executed from this VM.

## A15 — P1 GATE — Scan-only and release assurance not fully certified
**NOT CLEARED — gate stands, by the audit's own terms.**
- A01, A02, and A03 are corrected in the payload source (commits `880c464` for
  A01/A02, `b51bb43` for A03) with fixture-grade tests passing here.
- The gate requires the corrections RETESTED on the signed builds: the A03 seat steps
  (team-match update cycle), the A04 seat steps (rollback receipts), and the strict
  read-only confinement suite on the signed Mac build. None of those can run from
  this VM.
- Until those receipts exist, scan-only must NOT be declared production-ready, and
  the standing publish hold is untouched by this lane. Nothing in this file
  certifies the gate.

---

## Commit index (lane tree, `~/workspace/audit-clearance-2026-12-26/armor/tree/`)
- `4df44c6` baseline: fix-pass fixed-tree snapshot 2026-12-20
- `69417d8` restore issuer-key.pem (public key)
- `880c464` A02 execution pass opt-in
- `0f56f7c` A08 dedup severity
- `99907b3` A09 resource bounds
- `098e4cb` A06 first-trust fingerprints
- `f972b2d` A07 registry quarantine
- `bc53894` A11 migration resume
- `b51bb43` A03+A04 update helper (Swift)
- `0e0ccc6` A14 clearance tests

Test receipt: `node test/audit-2026-12-26.test.mjs` → 8 checks passed, 0 failed
(Node v24.22.1, this VM, 2026-12-26). All edited JS modules pass `node --check`
and import cleanly. The Swift patch was not compiled here (no macOS toolchain on
this VM) — it is a source patch for the seat steps named in A03/A04.
