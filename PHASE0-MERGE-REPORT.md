# KINGMAKER 4.4 — PHASE 0 MERGE REPORT

**Date:** 2026-10-26 · **Coordinator:** 4.4 Phase 0 merge lane (subagent) · **Node:** v24.22.1
**Working tree:** `~/workspace/kingmaker-4.4/work/merged-tree/` (git: this repo, commit `84b7e15`)
**Artifact of record:** `~/workspace/kingmaker-4.4/work/payload-bake/kingmaker-payload.tar`
**Frozen 4.3 trees/archives:** untouched throughout (read-only sources only).

---

## HEADLINES

1. **RP-1 PROVEN — the merge gate's engineering item is GREEN.** `refit-net.mjs`
   carryover works against the public v4 armor line: the engine trio loads in
   folded geometry and the Flow packet layer runs end-to-end on genuine v4
   identities (probe 18/18, §1).
2. **Merge landed** (§4) as a local commit. No pushes anywhere; no releases.
3. **4.4 Mac payload baked and self-proven** (§6): Kingmaker **4.4.0**, **387 files**,
   **26,306,560 B**, sha256 **`1b0613ec511cb08b1b69e78296292a3154531c4f4976b44139257f9d856b9307`** —
   builder proof "unpacked, checked and started", plus an independent deep check
   (386 files, 0 missing, 0 changed) and a public↔unit cross-line round-trip,
   byte-identical both directions. — **VOID as of the 2026-10-27 pin fix: this
   bake carried the base64-wrapped `lib/release-identity.json` (pin unparseable
   inside the payload). Current hash of record: `ded798982db2259b…` (§6
   addendum; `PIN-FIX-REPORT.md`).**
4. **FAILURE — airlock battery is RED as run in the merged-tree battery pass:
   54/61, exit 1** (7 failures, all case [4]). Same code line, pristine public
   tree, idle VM, same day: **61/61**. The failure set is byte-for-byte the same
   signature Lane A recorded under contention (folded AND pristine control).
   Cause: environment timing (case [4]'s chamber scan must finish inside the
   peer's 25 s lifetime; this 2-core VM under load misses it). **Not
   merge-caused — but recorded RED, not re-run into green** (§5).
5. **FAILURE — widening battery W8 (guest-peer case): the converged v4 code
   refuses the battery's pre-v4 guest peer block** — this is RP-4 operating as
   designed, against a stale fixture (§5). Interop also records 2 failures
   (one documented as-written artifact, one external-httpbin-dependent).
6. **OD-6 IS STILL OPEN — OWNER ITEM, NOT DEFAULTED BY THIS MERGE** (§7).

---

## 1. RP-1 PROOF (merge gate item 1) — PROVEN

**Question:** `refit-net.mjs` has no public counterpart; the trio's static import
of it broke module load in folded geometry. Does the merged-line file, carried
over unchanged, work against the public v4 line?

**Method:** geometry = Lane A `folded/` (public armor + trio with RP-3/RP-5
applied) + `refit-net.mjs` copied byte-identical from the merged line
(sha256 `1067bf31daf1bc009113572eeacc77351c04d2745c3371233af75318bdb8d485`,
verified both sides). Probe `work/rp1-proof/rp1-probe.mjs` (M.8/M.18 case shapes
mirrored from `test/run-tests-refit.mjs`; identities created by the **public**
armor). Log: `work/rp1-proof/logs/rp1-probe.log`.

**Result: 18 passed, 0 failed (exit 0).**
- [A] `armor-native.mjs`, `armor-egress.mjs`, `armor-bridge.mjs` all load;
  `Flow`/`openFlow` re-exports present.
- [B] On v4 identities (kem_pub 1608 chars, mldsa_pub present, kemFp
  `cb7fe5ebdb91…`): packet crosses the sealed flow; rolling hash-chain receipt
  verifies; one flipped packet kills the flow and beacons; a killed flow stays
  dead; replay breaks the counter and kills the flow; flows cross a real socket
  with M.17-style admission; socket receipt verifies; an unenrolled endpoint
  cannot form a flow; M.18 shaper emits uniform cells + sealed chaff and the
  payload reassembles exactly.
- [C] The engine leg itself: a packet crosses a real socket via
  `lib/armor-native.mjs`'s own `openFlow` re-export.

(The probe's first two runs each showed 17/18 — the failing check was the
probe's own v4-identity assertion shape: `kemPub` is a KeyObject and the public
block is base64 JSON. The assertion was corrected against ground truth; the
flow leg passed in every run. Recorded here so the 18/18 is not mistaken for a
first-try artifact.)

**Disposition:** `refit-net.mjs` is retained in the merged tree as a marked
carryover (bytes unchanged from the merged line — proof integrity over in-file
banners; the carryover is recorded here and in the merge commit message).

## 2. PRE-MERGE VERIFICATIONS

Full record: `work/rp1-proof/PRE-MERGE-VERIFICATIONS.md`.

- **Remote public main vs local tree — VERIFIED WITH NAMED DELTAS.** Head of
  `ronininc/scripture-armor` main = `6085fcecad22d9a6d7e6621377fa9795e8fd056a`
  (the recorded production push). `airlock.mjs` and `vaultd.mjs` byte-identical
  (16,326 B / 177,260 B; local `git hash-object` blob ids
  `a4e260e5b8199c7b1db7418bd9532bffcc8f6428` /
  `11e665c2986bb1148c1bea2db4e8ce3b27b8d75c` == the API-reported remote blob
  SHAs — byte-identity proven locally, independent of the fetching agent).
  Root trees are NOT identical (remote 23 / local 34 / 21 common incl. every
  root code file): local-only = 11 working report files + `linux/` + `windows/`
  (installer trees the production push deliberately excluded); remote-only =
  `docs/` + `.gitignore` (the latter also present on local disk as a dotfile).
  **Correction recorded:** an interim claim of "31/31, zero deltas" with two
  wrong sha256 tails was wrong and has been replaced in the verification file —
  corrections written in, not smoothed over. What the merge needs holds: the
  fold source (the local tree, per BUILD-LOG direction) contains every remote
  code file. Zero GitHub writes; no 429.
- **Airlock control re-run — contradiction resolved.** Pristine public tree on
  an idle VM (uptime 4 min, load 0.75/0.99/0.49): **61/61, ALL AIRLOCK BATTERY
  CHECKS PASSED**, exit 0, 73 s. The 07:32 61/61 was real; Lane A's 54/61 pair
  (folded + pristine control) was contention. Environment, not regression.
- **V-10 placement — closed by the fold.** Base tree had NO `linux/`/`mac/`/
  `windows/` service dirs (grep count 0); the folded tree carries all three
  (systemd units ×2, LaunchDaemon plist, installers, breach-scan) and they
  enter the merged geometry with the fold.
- **D5 inventory delta-check** (against the base tree; the fold touches none of
  it): decision-router import at `lib/cli.mjs:78` stands (wired);
  `/v1/systemone` references are client-side only (decision-router,
  reflex-seat, jev-adapter) — no server implementation, Lane D's
  "wired but functionally inert" stands; `brain-tools.ts` exists in the source
  tree at `solomon/server/src/runtime/brain-tools.ts`; TS armor contact still
  0 files (`grep armor solomon/server/src`).

## 3. COEXISTENCE ITEMS 1+2 — LANDED AS MARKED DEVIATIONS

Both are deliberate deviations from fold purity, banner-marked in-file:

- **Item 2 — `scripture-armor/armor.mjs`:** bundled `defaultIdentityDir()`
  repointed `~/.scripture-armor` → **`~/.kingmaker/scripture-armor`**, with a
  banner comment naming the coexistence probes as the reason. Every bare
  bundled entrypoint (armor CLI, vaultd serve, launch) flows through this one
  function. Proof: `armor.defaultIdentityDir()` evaluates to
  `/home/hatch/.kingmaker/scripture-armor`; a flagless bundled launch in a
  fake HOME created its identity at `<HOME>/.kingmaker/scripture-armor/identity.json`
  (seal fp `23681cf3…`) and created **no** `<HOME>/.scripture-armor` at all.
- **Item 1 — `scripture-armor/launch.mjs` (the bundled launch path):** the
  daemon spawn already carried explicit `--identity-dir`/`--socket`; the merge
  adds a marked hard guard — if the resolved identity dir **is** the
  standalone's store (`~/.scripture-armor`), the bundled launch refuses with a
  named message and **exit 78** before any daemon contact, identity load, or
  write. Proof: `HOME=/tmp/coex-guard-home node launch.mjs --identity-dir
  /tmp/coex-guard-home/.scripture-armor` → refusal text, exit 78, nothing
  created. (The engine library's own paths were already namespaced —
  `armor-native.mjs:42-43,148` — and the engine never spawns vaultd; launch.mjs
  is the only bundled launch path, grep-verified.)

## 4. THE MERGE (commit `84b7e15`, local only)

Base: `kingmaker-rf5-build/src-private` (the 4.3 rf5 source; differs from the
engine-build tree in exactly the two rf5 patch files). Version 4.3.0 → **4.4.0**.

- `scripture-armor/` replaced wholesale with the Lane A folded tree (public v4
  line) — including the `linux/`/`mac/`/`windows/` service trees (V-10) and the
  full Apache-2.0 LICENSE replacing the placeholder.
- **Carryovers:** `scripture-armor/refit-net.mjs` (RP-1, bytes unchanged) and
  `scripture-armor/harness/` (byte-identical from the merged line — test/
  evidence material that also shipped inside the 4.3 payload).
- **Trio:** Lane A folded copies (`armor-native` RP-3 applied, `armor-egress`
  RP-5 applied, `armor-bridge` no re-point needed).
- **RP-5 completed for the sibling Lane A flagged but did not touch:**
  `lib/fleet-transport.mjs:87` content-type `v=3` → `v=4`, marked in-file.
- **Coexistence deviations:** §3 (armor.mjs, launch.mjs).
- Post-merge sanity: `node --check` clean on all edited/trio files; trio loads
  in merged-tree geometry (`Flow = function`).

**RP-4 (operational, recorded per the gate):** v4 sealing refuses pre-v4 peer
blocks — every peer enrolled from a merged-line block must re-share its block
from an upgraded copy before the 4.4 engine can wrap to it. Identity
*directories* auto-migrate (fingerprints unchanged, Lane A probe). This must
be stated plainly in release notes; §5's W8 failure is this fact surfacing in
a battery fixture.

## 5. BATTERIES IN THE SHIPPING LAYOUT (merged tree, sequential, one run each)

Logs: `work/merged-tree-batteries/logs/`. Test geometry: a
`scripture-armor-standalone` sibling copy was placed beside the armor tree for
the cell/scan suites (the suites hardcode it) and removed afterward — same
handling as Lane A.

| Suite | Command (cwd: merged-tree/scripture-armor unless noted) | Exit | Result |
|---|---|---|---|
| core | `node test/run-tests.mjs` | 0 | **53/53 checks passed — ALL TESTS PASSED** |
| v4-pq | `node test/run-tests-v4-pq.mjs` | 0 | **22/22 checks passed — ALL V4 PQ TESTS PASSED** |
| airlock | `node test/run-tests-v2-airlock.mjs` | 1 | **54/61 checks passed** — FAILURES BELOW |
| cell | `node test/run-tests-v2-cell.mjs` | 0 | **94/94 checks passed — ALL CELL BATTERY CHECKS PASSED** |
| estate | `node test/run-tests-v2-estate.mjs` | 0 | **Closure 4 battery: 27 passed, 0 failed** |
| phase4 | `node test/run-tests-v2-phase4.mjs` | 0 | **TOTAL: 68 passed, 0 failed — ALL PHASE-4 REGRESSION CHECKS PASSED** |
| gemini-fix | `node test/run-tests-gemini-fix.mjs` | 0 | **23/23 checks passed — ALL GEMINI-FIX TESTS PASSED** |
| scan | `node test/run-tests-v2-scan.mjs` | 0 | **Closure 1 battery: 83 passed, 0 failed, 4 deferred(phase2)** |
| interop (harness/interop) | `node run-interop.mjs` | 0* | **interop: 26 passed, 2 failed, 7 observations** — FAILURES BELOW |
| widening (harness/interop) | `node run-interop-widening.mjs` | 0* | **widening: 7 passed, 1 failed** — FAILURE BELOW |
| restart probe (harness/interop) | `node probe-served-ledger-restart.mjs` | 0 | **PASS — first=200 after-restart replay=400 totalApiCalls=1** (matches the 4.3 recorded result) |

*script exit code is 0 despite failed cases in its own summary — the counts are
the script's, quoted verbatim.

**Airlock FAIL lines (verbatim, all case [4]):**
```
  FAIL  critical crossing recorded with verdict critical — null
  FAIL  record carries the airlock-scan reason class
  FAIL  custody bytes registered as QUARANTINED — null
  FAIL  sealed package held under quarantine/
  FAIL  quarantined bytes never entered inbound/
  FAIL  session closed on first strike (violations-scan) — {"ts":"2026-10-26T23:30:15.071Z","event":"close","session":"b9046b7b-3280-4853-8ab7-c186e7a9d010","profile":"echo","reason":"peer-gone","peer":{"kind":"local-process","descriptor":"echo"}}
  FAIL  beacon testified in the daemon log
```
Interpretation (evidence in §2): the identical 7-failure `peer-gone` signature
Lane A recorded on BOTH the folded tree and a pristine public control under
contention; the pristine public tree passes 61/61 idle the same day. The
battery ran first in the sequence but the VM was not idle (coordinator +
infrastructure active). **Recorded as RED-as-run with an environment cause —
the merge does not claim airlock green in the shipping layout from this pass.**

**Interop FAIL lines (verbatim):**
```
FAIL — 1a redirect chain (absolute-redirect/2) completes through the wrap; final body intact :: engine-visible status=200 final url in body=http://httpbin.org/get return_match=true
FAIL — 11a replay handling :: missing SCRIPTURE-ARMOR v1/v2/v3/v4 header
```
11a is in the set `harness/FIX-REPORT.md` warns asserts pre-fix behaviour and
"will fail those as written against fixed trees" (cited by Lane A §4b) — an
as-written artifact. 1a depends on the external `httpbin.org` service's
redirect behaviour (status=200 and return_match=true, but the final-URL body
assertion mismatched) — external dependency, not tree code. Note the in-tree
script's counting (26/2/7) differs from the historical "36/36 class" label;
both numbers are the respective runs' own summaries.

**Widening FAIL line (verbatim):**
```
FAIL — W8 guest peer widening cases :: wrap refused: this recipient has no ML-KEM-768 key (pre-v4 identity block). v4 never seals classical-only — have them re-share their identity block from an upgraded copy.
```
This is **RP-4 operating as designed**: the guest-run fixture's peer block is a
pre-v4 (classical-only) block, and v4 refuses to seal to it. The fixture needs
a re-shared v4 peer block for W8 to run green under the converged line — a
fixture/enrollment consequence of the fold, recorded for Phase 1 staging; the
refusal itself is correct v4 behaviour (the same refusal Lane A's cross-line
probe produced deliberately: `MERGED_BLOCK_SEAL_REFUSED`).

## 6. PAYLOAD BAKE — ARTIFACT OF RECORD

**ADDENDUM (2026-10-27, pin fix — see `PIN-FIX-REPORT.md`):** the bake
recorded in this section (sha256 `1b0613ec…`) is **VOID — superseded**,
alongside the two earlier voids below. Reason: its
`sol-ghost/lib/release-identity.json` was the base64-wrapped pin file, so
`readPin()` returned null inside the payload and no release-identity check
could parse the pin the payload carried. The pin file was fixed to plain
JSON in the merged tree (commit `8cbce8a`) and in the rf5 lineage source
(commit `553b074`), the payload was re-baked through the same pipeline, and
the new artifact of record is:

| Property | Value |
|---|---|
| File | `work/payload-bake/kingmaker-payload.tar` |
| sha256 | `ded798982db2259b5ecdb71aa6734800efb704d66c943595ba463d7f660cf032` (independently re-hashed; matches the builder's print and the `.sha256` sidecar) |
| Size | 26,306,560 B |
| Files | 387 (builder count; deep check: 386 manifest rows verified, 0 missing, 0 changed, version 4.4.0; in-tar pin file sha256 `4846c4ea…`, `readPin()` parses it) |

The original bake record follows, preserved as written.

Command: `node scripts/build-payload.mjs --out ~/workspace/kingmaker-4.4/work/payload-bake`
(cwd: merged tree). Builder output (verbatim):
```
✓ …/kingmaker-payload.tar: Kingmaker 4.4.0, 387 files (package.json, bin, lib, vendor, catalog, core, assets, scripture-armor, LICENSE, COMMERCIAL-LICENSE.md, THIRD_PARTY_NOTICES.md, TERMS.md), sha256 1b0613ec511cb08b…; unpacked, checked and started.
```

| Property | Value |
|---|---|
| File | `work/payload-bake/kingmaker-payload.tar` |
| sha256 | `1b0613ec511cb08b1b69e78296292a3154531c4f4976b44139257f9d856b9307` (independently re-hashed; matches the builder's print and the `.sha256` sidecar) |
| Size | 26,306,560 B |
| Files | 387 (builder count == independent `tar -tf` count) |
| Version | 4.4.0 (payload.json) |

Independent verification (coordinator, on the unpacked tar):
- `checkPayload(root, {deep:true})` → **ok=true, version 4.4.0, 386 files
  checked, 0 missing, 0 changed** (payload.json itself is the 387th file).
- **Cross-line round-trip** (script `work/merged-tree-batteries/cross-line-44.mjs`,
  log in `logs/cross-line-44.log`): public line seals → unit opens,
  **byte-identical = true**; unit seals → public line opens,
  **byte-identical = true**. (Plan 0.1 acceptance item.)
- Tar hygiene: **0 `state-` entries**; the only `identity.json` path is
  `lib/release-identity.json` (the release pin file, also in the 4.3 payload).

**Bake history (written in):** the first bake (434 files, sha `bd3204ae…`) and
second bake (396 files, sha `e47c0ce3…`) are **superseded and must not be
used**: the harness batteries had generated runtime state (`state-*/` dirs
holding test identities, ledgers, beacons) inside `scripture-armor/harness/`
on disk, and the payload walker swept it in — including a test
`identity.json` with private key material. (One cleanup attempt was itself
truncated by a `| head` SIGPIPE — cause found and corrected by disk-vs-base
comparison.) The state dirs were removed (disk shape verified identical to
the base tree's listing), and the final bake above was taken from the clean
tree. Any earlier 4.4 tar hash quoted anywhere is void. **Third void
(2026-10-27 addendum): the `1b0613ec…` bake itself**, for the base64 pin-file
defect recorded in the addendum at the top of this section; `ded79898…` is
now the only 4.4 payload hash of record.

## 7. OD-6 — OPEN OWNER ITEM (NOT DEFAULTED)

The merge proceeds, per the owner's fold-in order, **with the M.1/M.2 state
exactly as the pure fold defines it** — which means the gap is real and is
named here as the phase's largest open item:

- The merged daemon's **M.1 countersigned store machinery**
  (`refit-store.mjs`: chained registry saves, anchored verification, M.19
  budgets, M.26 log sealing) and **owner-act gates** (`refit-gates.mjs`:
  M.4–M.13) have **no public-line counterpart and were NOT carried over**.
  The converged `vaultd.mjs` uses the public line's HMAC store-integrity
  tags, which the public code itself describes as *"DETECTION, not the M.1
  countersigned store (still designed, still unbuilt)."* The 4.4 tree
  therefore ships **without** working M.1 chain/owner-act machinery.
- **M.2 threshold identity:** the public line's custody split covers only the
  classical private keys; **PQ private keys (ML-KEM/ML-DSA) are unsplit** in
  `identity.json`, and a reconstructed identity cannot seal/open v4
  (Lane B swap-checklist step 7 hard gate). `custody.mjs` and
  `refit-estate.mjs` were likewise not carried over (no engine-side importer;
  `custody.mjs` was referenced only by the merged-only refit battery).

**Owner decision still owed:** schedule M.1/M.2 into the 4.4 line (the refit
machinery then has to be ported onto the public daemon as planned work), or
rule the drop acceptable for 4.4 with this gap standing in the release record.
This merge took neither horn; it executed the fold as ordered and named the
gap. (`test/run-tests-refit.mjs` / `soak-refit.mjs` are therefore absent from
the merged tree — there is nothing in-tree for them to test until OD-6 lands.)

## 8. OTHER OPEN ITEMS CARRIED FORWARD (not merge defects, not hidden)

- **RP-4 re-enrollment drill** (gate item 4): not run — there are no enrolled
  merged-line peers on this VM to drill against; the requirement is recorded
  in §4 and proven in miniature by the W8 refusal and Lane A's probe.
- **Airlock green in the shipping layout** remains unproven *as run* (§5) —
  needs one battery run on a genuinely idle machine (Robbie's hardware is the
  honest venue; this VM under session load is not).
- **Node ≥ 24 floor (RP-8):** the fold raises the engine's armor floor to
  Node ≥ 24; the Mac-bundled Node version was verified for the 4.3 line
  (Lane B) and is unchanged by this merge.
- The merged tree's `solomon/` TS runtime is untouched by the fold — including
  patch-0004's file, which per the owner's yin-yang ruling (2026-10-26) is
  Solomon's and never gates the Kingmaker payload; it rode along in the base
  copy only because the base tree contains both product trees.

## 9. PROOF INDEX (every claim → command + record)

| Claim | Command | Record |
|---|---|---|
| RP-1 proof 18/18 | `node work/rp1-proof/rp1-probe.mjs` | `work/rp1-proof/logs/rp1-probe.log` |
| Airlock control 61/61 (idle) | `node test/run-tests-v2-airlock.mjs` (cwd `~/workspace/scripture-armor-v2`) | `work/rp1-proof/logs/airlock-control-pristine-public.log` |
| Remote head + delta files | connector read-only lane + local `sha256sum` / `git hash-object` | `work/rp1-proof/PRE-MERGE-VERIFICATIONS.md` |
| Coexistence items 1+2 | fake-HOME `launch.mjs` runs (guard exit 78; flagless namespaced create) | §3 of this report |
| Merge landed | `git log --oneline -1` → `84b7e15` | this repo |
| Batteries | per-suite commands, §5 table | `work/merged-tree-batteries/logs/*.log` |
| Payload hash/size/count | `node scripts/build-payload.mjs --out …` + `sha256sum` + `tar -tf` | `work/payload-bake/kingmaker-payload.tar` + `.sha256` |
| Deep check + cross-line | `node work/merged-tree-batteries/cross-line-44.mjs` | `work/merged-tree-batteries/logs/cross-line-44.log` |
