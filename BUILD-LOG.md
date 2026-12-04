# KINGMAKER 4.4 — BUILD LOG

**Opened:** 2026-10-26, on Robbie's direct order (11:37 MST) — the plan's original
sequencing ("build opens when 4.3 is live") is overridden by the owner; 4.3 is being
published in parallel on a separate lane. Publishing of 4.4 follows 4.3, per the same
order. Charter: `BUILD-PLAN.md` in this directory (read in full by the coordinator
before any lane was spawned).

**Coordinator:** 4.4 build coordinator (subagent of the main agent).
**Workspace:** `~/workspace/kingmaker-4.4/work/` — one directory per lane; each lane
works in its own copy. The frozen 4.3 trees and archives
(`kingmaker-engine-build/`, `kingmaker-engine-release/`) are READ-ONLY sources for
every lane.

---

## PREMISES — VERIFIED vs DRIFTED (coordinator's own checks, 2026-10-26)

### Verified against the actual trees
- **Merged geometry exists as the plan states:** `kingmaker-engine-build/src-private/`
  carries `scripture-armor/` at tree root, `lib/armor-native.mjs` + `lib/armor-egress.mjs`,
  and `surface/kernel/armor-bridge.mjs`.
- **The merged line's seal is classical:** `src-private/scripture-armor/armor.mjs`
  contains zero ML-KEM references. The fold (0.1) and the seal swap are real work,
  not bookkeeping.
- **The public line is present locally in full working form** at
  `~/workspace/scripture-armor-v2/` (1.4M): v4 hybrid code (ML-KEM present in
  `armor.mjs`), `test/run-tests-v4-pq.mjs`, the v1.1.1 Gemini-fix pass
  (`GEMINI-FIX-REPORT.md` — shipped as v1.1.1, commit lineage `683db5b2`), and the
  full battery set (`run-tests.mjs`, `-v2-airlock`, `-v2-cell`, `-v2-estate`,
  `-v2-phase4`, `-v2-scan`, `run-tests-gemini-fix.mjs`).
- **Frozen 4.3 archives intact and untouched:** Linux 2,517,969,664 B and Windows
  3,140,729,887 B in `kingmaker-engine-release/`, matching the rf4 record.
- **Local trees are working copies, not git checkouts** (no `.git` in src-private,
  scripture-armor-v2, -refit, -standalone). Provenance for this build runs on the
  recorded hashes and reports, not on git state. There is no VM-local
  `~/workspace/scripture-armor` clone (that clone lives on Robbie's Mac).

### Drifted from the plan's stated facts
1. **Public-repo head has moved past the plan's `683db5b2`.** The plan describes
   the public line as "v4 + v1.1.1 fixes (public repo @ 683db5b2, battery 431/431)."
   Since the plan was written, the v2 readiness fixes were pushed to production
   main — now `6085fcecad22d9a6d7e6621377fa9795e8fd056a` (2026-10-26 ~09:05, one
   commit, exactly two files: `airlock.mjs` + `vaultd.mjs`; vaultd gained the
   exit-78 EX_CONFIG refusal). The local `scripture-armor-v2/` tree contains that
   delta (exit-78 verified present at `vaultd.mjs` ~lines 250–262). Lane A folds
   against the LOCAL tree (which carries the delta), not against the plan's stale
   commit label. The remote's current head was NOT re-read this pass — no GitHub
   lane was opened (house rule: one GitHub lane; recorded production state stands
   from this morning's push + read-back). Re-verifying remote main == the local
   tree is a named pre-merge step for Phase 0.
2. **Phase 0.2's premise is stale — service supervision partially EXISTS.** The
   plan states vaultd "runs only while someone keeps the launch.mjs foreground
   process alive" and that no systemd unit / launchd plist / Task Scheduler entry
   exists anywhere in the armor tree. Reality: `scripture-armor-v2/` now contains
   `linux/`, `mac/`, `windows/` installer trees, `DEFAULT-DAEMON-REPORT.md`
   (macOS system LaunchDaemon conversion — merged to production), and
   `MULTIPLATFORM-INSTALLER-REPORT.md` (Linux systemd parity verified locally;
   Windows written, not proven; vaultd has no Windows transport — Unix socket
   only). Lane C's job is therefore verify-and-close-the-gaps, not build-from-zero.
   This drift is favorable but the reports' claims must be checked against the
   files (Lane C task 1), not inherited.
3. **Phase 0 "Depends on: 4.3 shipped" is overridden, not satisfied.** 4.3 is
   mid-publish on a parallel lane (owner order). Phase 0's convergence work does
   not consume 4.3's publish state; the dependency matters at the Phase 0 MERGE
   and at ship gates, which remain gated as the plan specifies.

---

## PHASE 0 — LANE MAP

| Lane | Scope (plan ref) | Workspace | Owner | State |
|---|---|---|---|---|
| A | Armor line convergence — fold public line (v4 + v1.1.1 + v2-fix delta) into merged geometry; trio re-point list; batteries (0.1) | `work/lane-a-armor-fold/` | worker a900a471 | **COMPLETE** — `FOLD-REPORT.md` (committed `f22d8d2`); fold built, trio blocked on RP-1 |
| B | ML-KEM hybrid seal swap — deep-dive: seal-path comparison, call-site inventory, compat analysis, swap checklist (0.1 component) | `work/lane-b-mlkem-seal/` | worker 68e251b6 | **COMPLETE** — `SWAP-REPORT.md` + cross-line prototype 20/20, PQ battery 22/22 |
| C | vaultd as supervised service — verify drifted state, gap analysis vs 0.2 acceptance, Windows transport design (0.2) | `work/lane-c-vaultd-service/` | worker 35683a25 | **COMPLETE** — `SERVICE-REPORT.md` + `WINDOWS-TRANSPORT-DESIGN.md` + 3 drafts |
| D | Tool-wiring doctrine pass — complete tool registry inventory (wired / not-wired-with-reason); TS runtime wiring map and 0.3 gap list (0.3) | `work/lane-d-tool-wiring/` | worker 9fcefd04 | **COMPLETE** — `WIRING-INVENTORY.md` (111 entries, 6 registries) |

Lane deliverables: A → `FOLD-REPORT.md`, B → `SWAP-REPORT.md`, C → `SERVICE-REPORT.md`,
D → `WIRING-INVENTORY.md`, each in its lane directory. Lane states above are as of
the opening pass; they update as lane reports land.

**Editor discipline:** one editor per source tree — lanes edit only their own
copies. The Phase 0 merge into the real src-private line is a separate coordinator
step after all four reports are in, followed by the plan's acceptance batteries
in the shipping layout (assemble → freeze → test once).

**GitHub discipline:** no lane touches GitHub in this pass (local-first). The one
GitHub lane opens only when a push is actually required, and a 429 stops it.

## PHASE 1 — STAGING (prepared, not built)

`work/phase1-staging/STAGING.md`: entry criteria (all four Phase 0 reports in +
Phase 0 merge done as its own verified step), the 1.1 mediation-point fork left
OPEN for build start (per the plan's own wording), the 2.7 frame-version boundary
decision flagged, OD encounters staged, the 1.1–1.5 lane breakdown, and the
assemble-freeze-test discipline for the phase.

## OD ENCOUNTERS (opening pass)

- **OD-1 (parked modes: relay / direct-residual / legacy-plain):** encountered at
  staging level only. Phase 1 completeness is OD-1-blocked per the plan; staging
  scopes Phase 1 to non-parked modes and carries parked-mode handling as
  OD-1-pending. NOT defaulted.
- **OD-2 (exchange backing / Solomon redemption terms):** NOT encountered by any
  Phase 0 lane. Stands flagged as Phase 5 paper — JV consent question (Solomon is
  50% Orosolu JV property). Terms will never be invented by this build; Phase 5
  mechanics build only against Ronin-controlled services until OD-2 resolves.
- **OD-3 (Node default headers):** potential encounter in Lane A (the fold touches
  `armor-egress.mjs`); Lane A briefed to flag any touch, not to default. The plan's
  own default (FIX, in 2.4) is the only default on record and it is the plan's,
  not this build's invention.
- **OD-4 (mesh vault host):** no Phase 0 encounter; gates Phase 10 addressing only.
- **OD-5 (Apple Developer enrollment):** no Phase 0 encounter; gates 9.4 only;
  scheduled by Robbie (payday Oct 30 / Nov 1).
- **OD-6 (M.1 / M.2 scheduling):** no Phase 0 encounter; gates 10.5. Plan's
  recommendation (M.1 with Phase 3, M.2 deferrable) noted for Phase 3 staging.
- **OD-7 (Whop activation):** no encounter; gates 6.6 only; owner's tap.

No OD was silently defaulted anywhere in this opening pass.

## LANE REPORTS IN

### Lane C — COMPLETE (2026-10-26)
Full record: `work/lane-c-vaultd-service/SERVICE-REPORT.md` + `WINDOWS-TRANSPORT-DESIGN.md`.

- **0.2 is mostly built — in the wrong tree, proven nowhere end-to-end.** All service
  material exists in `scripture-armor-v2/` (Linux system+user systemd units,
  macOS LaunchDaemon-by-default plist, Windows Task Scheduler shape). Exit-78 match
  verified both halves (`RestartPreventExitStatus=78` in both Linux units;
  `process.exit(78)` at `vaultd.mjs`:254/:262).
- **V-10 (structural, merge-relevant):** the shipping layout has none of it —
  `src-private/scripture-armor/` contains no `linux/`/`mac/`/`windows/` dirs, and
  the 2026-10-26 production push explicitly excluded `linux/`. **The Phase 0 merge
  must reconcile this with Lane A's fold map: the service dirs have to enter the
  merged geometry (or be explicitly placed), or 0.2 ships nothing.**
- **G-1b (NEW):** beyond the known no-Windows-transport gap, vaultd `serve()`'s
  private-dir gate is POSIX mode-bit logic with no win32 form — on NTFS its
  behavior is undefined; if it trips, vaultd exit-78s forever while Task Scheduler
  restarts it 999× (no exit-code filter on that side).
- **G-3 (NEW):** exit-78 respect is systemd-only; macOS `KeepAlive=true` is
  unconditional (relaunch loop on a config refusal). Launchd has no exit-code
  filter — the fix is a coordinator/owner design call, recorded as such.
- **G-1e (CONFLICT, flagged not resolved):** the plan's 0.2 acceptance says
  "pending queue … intact" across reboot; the daemon by design keeps pendings
  in-memory only and dissolves them on shutdown (claims released, not consumed).
  Lane C recommends rewording the acceptance (registry intact; no claim consumed
  or orphaned; re-presentable) rather than changing the daemon's design. **This
  is a plan-text correction for the coordinator/owner to rule on — not defaulted.**
- **G-4 (doctrine point):** `kingmaker stop`'s mechanism is sound and never
  touches vaultd — the 0.2 stop-proof re-run must state explicitly: a
  service-installed vaultd SURVIVES `kingmaker stop`; the foreground `launch.mjs`
  vaultd is reaped via SIGTERM forwarding.
- **G-5:** engine background Linux/Windows equivalents still absent
  (`background.mjs` verified macOS-only, zero platform branches — plan claim
  TRUE). Lane C drafted a systemd user unit + AtLogOn sketch; both still need an
  engine-side platform branch.
- **Windows transport (design only):** test AF_UNIX on the live host first with
  the full drill; if any step fails, named pipes are the end-state (owner token
  becomes the real gate → Phase 2.2 owner-gating becomes a prerequisite).
  Localhost TCP+token rejected as default.
- **OD-4 / OD-5: NOT encountered** — verified by grep: no installer picks a mesh
  host or touches enrollment; nothing in `mac/` advances OD-5.

### Lane D — COMPLETE (2026-10-26)
Full record: `work/lane-d-tool-wiring/WIRING-INVENTORY.md` (111 statically enumerated
entries across 6 registries; zero silent omissions — every registry dispositioned).

- **Brain-tools (TS, FIX2): all 9 wired** with schemas, registered through the
  governed-conversation → reasoning-router Tier-0 path — but **live UNVERIFIED**
  (FIX2 §5: wired path engaged, probes deflected under contention). Wiring ≠ proof.
- **Decision-router: the carried record is CONTRADICTED by the tree.** Record said
  "built, mocked tests pass, NOT wired into the shipped app." In src-private it IS
  wired (`kingmaker.mjs → cli.mjs` imports it; reflex layer first in `fastLane`)
  — **but no `/v1/systemone` server implementation exists anywhere in the tree**
  (client + coldstart-bench mock only), so `decide()` fail-softs to
  `transport-failed`: **wired but functionally inert live.** No test files exist in
  this tree to re-verify "mocked tests pass." Caveat: src-private is ahead of the
  shipped 4.3 unit, whose bytes may differ. Also: `pickModelForMac` is first-fit
  and `tev1` fits every class, so laya / tev1:4b / nimble / clef-flash / clef are
  registered but **unreachable via the picker**; and TS carries a SECOND,
  independent System One (`decide/decide.ts`, qwen3:1.7b logprobs) sharing nothing
  with the tev1 line. This directly informs the still-open tev1-vs-laya question:
  as the tree stands, that pick cannot even be exercised until the endpoint and
  the picker are real.
- **0.3 premise corrected:** the TS runtime has ZERO armor/vaultd contact (grep
  `armor` in `solomon/server/src` = 0 hits) and runs a parallel governance stack —
  BUT `armor-egress.mjs` has no production consumer on the .mjs line either
  (harnesses only) and `egress-guard.mjs` has zero consumers. 0.3 is convergence
  onto a harness-proven door, not TS catching up to a wired line. 61 files / 95
  `fetch(` sites on the TS side; 40 files call fetch with no guard-module import
  (full list in the inventory); no TS call can emit armor-shaped provenance.
- **Not-wired-with-reason (doctrine-satisfying):** Orb registry (4 tools / 5
  capabilities) — no JSON schemas and NO live caller of `executeOrbRequest`
  exists anywhere in the tree.
- **Phase split:** Phase-0-closable = inventory + parity gate, single TS egress
  facade, armor-door adapter, provenance emission parity, brain-tools live probe.
  Phase-1-deferred = the 0.3 acceptance itself (resolver traversal), binding
  registration, pinning/return-match enforcement.
- **Lane-raised decision flags OD-D1…D6 (flagged, never defaulted):** D1 the
  `/v1/systemone` endpoint's existence/intent; D2 three coexisting "allowed
  direct" postures vs plan OD-1; D3 which System One line is canonical; D4 Orb
  registry — wire or retire; D5 baseline must be the merged shipping tree
  (brain-tools.ts is ABSENT from the shipped unit's SHA256SUMS per FIX2 §4 —
  re-run the inventory there at merge); D6 the plan OD-3 header fix belongs in
  the TS facade, not per-file.

### Lane B — COMPLETE (2026-10-26)
Full record: `work/lane-b-mlkem-seal/SWAP-REPORT.md` + `proto/` (cross-line prototype
20/20; public PQ battery 22/22 "ALL V4 PQ TESTS PASSED" — both run locally, quoted
in the report).

- **Verdict: the FILE folds wholesale; the SWAP is surgical.** v2 `armor.mjs` is a
  strict export superset of the merged file (zero merged-only exports), PQ hunks
  interleaved with Gemini store-integrity hunks — cherry-picking is the risky path.
  But v4 changes both core APIs' argument shapes (`sealPlaintext` refuses a
  recipient lacking `kem_pub`; `unsealFileKey` requires the full identity object
  for v4 frames), and merged-tree consumers use the classical shapes — **those
  call sites throw under v2 code in six files**: `vaultd.mjs:495` (the daemon's
  one open op — highest blast radius), vaultd self-seals ×4, `custody.mjs:153/260`,
  `refit-gates.mjs:242/260`, `refit-store.mjs:254/288`, `armor.mjs:2094`,
  `lib/armor-native.mjs:214`. Premise corrections: `cell.mjs` and `airlock.mjs`
  do not import `armor.mjs` at all.
- **Downgrade discipline is intra-version:** v4 refuses stripped `kem_ct`,
  missing `sig_pq`, bare-key opens, classical-only recipients — but opens
  v1–v3 packages permanently (explicit legacy branch). The merged line refuses
  v4 absolutely at header parse.
- **Top compat risks:** (1) stale peer material — every pre-swap addressbook /
  peers entry lacks `kem_pub`; sealing throws until each peer is untrusted and
  re-trusted from a re-shared post-migration block (v2 key-change refusal forces
  untrust-first). (2) **Custody gap** — threshold split covers only
  `seal_priv`/`sign_priv`; PQ private keys are unsplit and `reconstructIdentity`
  returns no PQ material, so a reconstructed identity cannot seal/open v4.
  (3) Rollout asymmetry — no per-peer version negotiation; v4→4.3 opener fails
  closed; per-unit atomic landing required. (4) Size — v4 adds +8,727 chars on a
  948-char small package. (5) Entanglement both ways: wholesale `armor.mjs` also
  imports store-integrity/SAS/outbox behaviour; merged `vaultd`/`scan` are NOT
  wholesale-replaceable (merged-only refit imports + the M.3 legacy window the
  public daemon lacks). Mesh/`refit-net` Flow seal stays classical in both lines.
- **OD flags:** F-1 → **OD-1 OPEN** (does v3 get an M.3-style forced-reseal
  window post-swap? merged daemon windows only v1/v2; public daemon has none —
  checklist preserves merged behaviour as merge posture only). F-2 → **OD-6 OPEN
  (M.2)**: custody v4 sealing is a HARD GATE at swap-checklist step 7 pending
  Robbie's call; the interim (PQ keys unsplit in `identity.json`) is named, not
  adopted. F-3 (coordinator): estate rollout sequencing. Also open: macOS bundled
  Node version unverified vs v2's Node ≥24 fail-closed gate (Linux/Windows
  verified v24.22.1); the site canary is a v3 package (1,955 B) — re-issue is a
  separate show-first step.

### Infrastructure note (2026-10-26)
A BUILD-LOG write transiently failed with EDQUOT (disk quota). Measurement:
filesystem `/dev/mapper/rv` 200G, 155G used, **45G avail** — the error is a quota
cap, not a full disk. The 4.4 work tree totals ~20M. The workspace's dominant
consumer is `kingmaker-engine-build` at **166G** (gauntlet trees from the 4.3
lanes — outside this build's authority; nothing deleted). Flagged to the parent:
further large copies anywhere in the workspace should be treated as
quota-sensitive until the cap's owner is identified.

### Lane A — COMPLETE (2026-10-26) — PHASE 0 LANES: 4 OF 4 IN
Full record: `work/lane-a-armor-fold/FOLD-REPORT.md` (315 lines, committed `f22d8d2`).

- **Fold built:** pure public-line replacement at `folded/` (armor tree
  byte-for-byte public, diff-verified; trio copied with banner-marked edits
  only). Inventory (sha256, recursive): merged 141 files / public 78 / in both
  56 (31 identical, 25 differing) / only-in-merged 85 (77 = the `harness/` tree;
  plus `custody.mjs`, `refit-estate/gates/net/store.mjs`, REFIT-BUILD-REPORT,
  refit test+soak) / only-in-public 22 (v4 PQ + Gemini suites,
  `open-standalone.mjs`, linux/mac/windows installer trees, 2026-10-26
  reports). Merged LICENSE is a placeholder; public carries full Apache-2.0.
- **The fold is NOT yet shippable as the engine's armor:** all three trio
  modules fail to load in folded geometry, solely on RP-1 — `refit-net.mjs`
  (Flow/`openFlow`) has NO public counterpart and the trio's static import of
  it breaks. Candidates: retain-as-carryover (its 4 armor imports all exist in
  the public line, but Flow-vs-v4 is proven by NO suite) or drop the flow leg
  (breaks `lib/payload.mjs`, classed ESSENTIAL). **Merge exit question #1.**
- **Batteries on the folded copy (verbatim; Node v24.22.1):** core 53/53;
  v4-PQ 22/22; cell 94/94; estate 27/27; phase4 68/68; scan 83 passed / 4
  deferred; gemini-fix 23/23; **airlock 54/61 — 7 failures, all case [4]
  critical-binary quarantine, and a control run on a PRISTINE public tree
  produced the identical 54/61 with the same 7 failures: pre-existing in this
  environment, NOT fold-caused.** Lane total 424 passed / 7 failed / 4 deferred
  of 431. No 431/431 claim is made. (The 4.3 merged-geometry batteries —
  interop 36/36 class, widening 11/11, restart probe — were identified by path
  under `scripture-armor/harness/interop/`, not run; they need full
  src-private geometry and belong to the merge verification.)
- **Re-points RP-1…RP-8:** RP-3 APPLIED+marked (`unsealFileKey(me.sealPriv)` →
  `(me)` in armor-native — probe-proven: bare key refuses v4, identity object
  opens). RP-5 APPLIED+marked (egress content-type v=3→v=4). RP-4 (semantic):
  v4 `sealPlaintext` refuses classical peer blocks — every merged-line peer
  block must be re-shared post-migration (identity dirs auto-migrate,
  fingerprints unchanged, probe-verified) — **merge exit question #2**, and the
  same fact as Lane B's stale-peer risk. RP-7 bridge needs no re-point. RP-8:
  the fold raises the engine's armor floor to Node ≥24.
- **OD flags:** OD-3 flagged, NOT fixed/defaulted (egress headers untouched,
  banner-marked). OD-1 flagged (relay/direct-residual unchanged). **OD-6 —
  merge exit question #3 and the fold's biggest silent consequence:** the
  merged daemon's M.1 chain/owner-act machinery (`refit-store.mjs`,
  `refit-gates.mjs`) has no public counterpart; the public daemon substitutes
  HMAC store-integrity tags its own code calls "not M.1" — a pure fold deletes
  the M.1 machinery unless OD-6 is decided otherwise. Converges with Lane B's
  custody hard gate (swap step 7).

## PHASE 0 SYNTHESIS — THE MERGE GATE (all four lanes in, 2026-10-26)

Phase 0's investigation half is complete. The merge (fold applied to the real
src-private line) does NOT proceed until the following are resolved — in this
order, because each gates the next step's honesty:

1. **RP-1 (engineering fork, coordinator-owned, proof-required):** `refit-net.mjs`
   carryover vs drop. Carryover is the only candidate that doesn't break
   `lib/payload.mjs`, but Flow-vs-v4 must be PROVEN (a targeted suite against
   the folded tree), not assumed. Until RP-1 resolves, the trio does not load
   in folded geometry and there is nothing to merge.
2. **OD-6 (OWNER DECISION — the phase's biggest):** the pure fold silently
   deletes the merged daemon's M.1 chain/owner-act machinery and leaves PQ
   custody keys unsplit (Lane B step-7 hard gate). Two honest options: decide
   OD-6 now (M.1/M.2 scheduled → the merge carries the refit machinery forward
   as named carryover), or rule the drop acceptable for 4.4 with the gap named
   in the release record. **Never defaulted by this build.**
3. **Coexistence items 1+2 (gate, from the coexistence proof):** Kingmaker's
   launch path must issue the bundled daemon only with explicit namespaced
   paths, and the merged bundle's `defaultIdentityDir()` must be repointed off
   `~/.scripture-armor` — a deliberate, marked deviation from the byte-for-byte
   public fold, recorded as such in the merge.
4. **RP-4 (operational consequence, not a decision):** every enrolled peer of
   a merged-line install must re-share its block post-migration; the merge's
   verification must include a re-enrollment drill, and release notes must say
   it plainly (Lane B risk 1, Lane A RP-4 — same fact, two witnesses).
5. **Pre-merge verifications already staged:** remote public main ==
   local `scripture-armor-v2` tree (the one GitHub lane, read-only check);
   Lane D's D5 (wiring inventory re-run against the merged shipping tree);
   Lane C's V-10 placement (linux/mac/windows service trees enter the merged
   geometry at the fold); the 4.3 merged-geometry batteries (interop 36/36
   class, widening 11/11, restart probe) run against the merged tree in
   shipping layout; the airlock battery's 7 environment failures re-checked —
   a pristine-tree control run in the merge environment decides whether they
   are this VM's artifact or a real public-line regression (they contradict
   the 61/61 recorded 2026-10-26 07:32 in a different environment; the
   contradiction is written here, not smoothed over).

Phase 1 staging (`work/phase1-staging/STAGING.md`) stands: it opens when the
merge lands and its batteries pass in the shipping layout.

## COEXISTENCE GATE — NEW PHASE 0 REQUIREMENT (Robbie, 2026-10-26 12:06 MST)

Full record: `work/coexistence-proof/COEXISTENCE-REPORT.md` (committed in place,
`7fda10d`). Requirement: Kingmaker ships WITH the armor architecture and must not
interfere with a standalone armor pre-installed on the same device (canonical
case: Robbie's Mac — standalone v1.1.1, always-on system LaunchDaemon, identity
seal fp `872e8fa6…`).

- **Inventory (11 surfaces, code-cited):** the question reduces to ONE surface —
  the identity store dir. Both code lines share the identical
  `defaultIdentityDir()` = `~/.scripture-armor`; the engine library is correctly
  namespaced (`<state>/armor/identity`, socket `<state>/armor/vaultd.sock`,
  `armor-native.mjs:42-43,148`), but the engine never spawns vaultd and never
  references `launch.mjs` — the daemon comes up via the shipped launch command,
  whose bare defaults are the standalone's. Everything else (socket, owner
  token, acceptance, registry) follows the identity dir. CLI names are disjoint
  (`scripture-armor`/`scripture-vaultd` vs `kingmaker`/`sol-ghost`); standalone
  service-unit names are recorded as never-reuse for Phase 0.2; the optional
  `estate.mesh_listen` TCP address is a policy-level shared surface.
- **Design rule (binding on the fold + the Kingmaker launch path):** (1) bundled
  armor never runs bare — explicit namespaced `--identity-dir`/`--socket` from
  Kingmaker's own launch path, always; (2) defense in depth — the converged
  bundle's `defaultIdentityDir()` must be repointed off `~/.scripture-armor`
  (fold code change); (3) kingmaker-namespaced service units only, never
  manage the standalone's; (4) Kingmaker never writes to `~/.scripture-armor`
  (hard post-fold: v4 auto-migrates pre-v4 identities on load); (5) bundled
  mesh listen unset by default, distinct address if ever set.
- **Live test (simulated device, ONE HOME, standalone first): design-rule
  configuration PROVEN** — standalone vaultd untouched and still serving (same
  PID, seal fp and identity.json sha256 unchanged), bundled daemon independent
  (own seal fp, own registry), both CLIs distinct files, bundled seal/open
  round-trip exact, standalone identity cryptographically unable to open the
  bundled package (AEAD refusal).
- **BLOCKER — as-shipped defaults FAIL, proven live twice.** Probe 1 (standalone
  daemon up): bare bundled `launch.mjs` printed `already running — <standalone
  label>` and exited 0 — silent adoption. Probe 2 (standalone daemon down):
  bare bundled launch served the STANDALONE's identity from the bundled binary
  and wrote daemon state into the standalone store — full takeover. On the
  canonical Mac (standalone daemon always-on), Probe 1 is the realistic 4.3
  behavior: it can look like it works while the bundled identity never exists.
  **Gate verdict: RED on as-shipped defaults; GREEN on the design rule. Items
  1+2 are required Phase 0 merge inputs — Lane A's fold list and the Kingmaker
  launch path both change, or this gate stays red.**
- Also recorded: Unix socket path-length limit (~107 chars) crashed the bundled
  daemon's owner-socket bind at a 118-char path (`listen EINVAL`) — namespaced
  geometry must stay short; a path-length check belongs in the bundled
  installer/doctor. And `kingmaker stop` must name the BUNDLED vaultd as its
  only target (extends Lane C G-4).

## HARD-RULE COMPLIANCE (opening pass)

- No publishing, no releases, no channel touches, no signing/key operations.
- Frozen 4.3 tree and archives untouched (read-only; archive sizes re-verified).
- No proof rounds run on loose pieces by the coordinator; lane battery runs are
  limited to suites that exist as files, with results quoted verbatim by the lanes.
