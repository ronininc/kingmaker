# RP-1 + PRE-MERGE VERIFICATION — INTERIM RECORD (2026-10-26)

## RP-1 — PROVEN (merge gate item 1)
Geometry: Lane A `folded/` + `refit-net.mjs` carryover copied byte-identical from the
merged line (sha256 `1067bf31daf1bc009113572eeacc77351c04d2745c3371233af75318bdb8d485` both sides).
Probe: `work/rp1-proof/rp1-probe.mjs`, log `work/rp1-proof/logs/rp1-probe.log`.
**Result: 18 passed, 0 failed** (exit 0) — trio loads (armor-native/armor-egress/armor-bridge),
Flow/openFlow re-exports present; M.8 flow leg green on genuine v4 identities created by the
PUBLIC armor (kem_pub 1608 chars, mldsa_pub present, kemFp cb7fe5ebdb91…): packet round-trip,
hash-chain receipt, tamper kills flow + beacon, replay kills flow, real-socket flows with
admission, unenrolled refused, M.18 shaper cells + reassembly; engine leg proven via
`lib/armor-native.mjs`'s own openFlow over a real socket.
(First two probe runs each showed 17/18 — the failing check was the probe's own v4-identity
assertion shape (kemPub is a KeyObject; the public block is base64 JSON), not the flow leg;
assertion corrected against ground truth and the final run is clean 18/18.)

## Airlock control re-run — THE 54-vs-61 CONTRADICTION RESOLVED
Pristine public tree (`~/workspace/scripture-armor-v2`), run on an idle VM
(uptime 4 min, load 0.75/0.99/0.49, nothing else running):
`node test/run-tests-v2-airlock.mjs` → **61/61 checks passed — ALL AIRLOCK BATTERY CHECKS PASSED** (exit 0, 73 s).
Log: `work/rp1-proof/logs/airlock-control-pristine-public.log`.
Conclusion: 61/61 is the idle-machine result (matches the 2026-10-26 07:32 independent re-run);
Lane A's 54/61 (folded AND pristine control, identical 7 failures in case [4]) reproduces only
under CPU contention — case [4]'s binary chamber scan must finish inside the peer's 25 s
lifetime and does not on a loaded 2-core VM. Environment artifact, not a code regression in
either line. Battery discipline for the merged-tree runs: sequential, one at a time.

## V-10 placement — CONFIRMED CLOSED BY THE FOLD
Base (rf5) tree `scripture-armor/` contains NO linux/mac/windows dirs (grep count 0).
Folded tree carries all three: linux/ (install-armor.sh, install-daemon.sh,
scripture-vaultd.service, scripture-vaultd-user.service), mac/ (breach-scan.sh,
install-armor.sh, install-daemon.sh, org.ronininc.scripture-vaultd.plist),
windows/ (install-armor.ps1). They enter the merged geometry with the fold.

## D5 inventory delta-check (against base rf5 tree; the fold touches none of these)
- decision-router: imported by lib/cli.mjs:78 — Lane D "wired" finding stands.
- /v1/systemone: references found only in client-side files (lib/decision-router.mjs,
  lib/reflex-seat.mjs, solomon/server/src/runtime/decide/jev-adapter.ts) — no server
  implementation; Lane D "wired but functionally inert" finding stands.
- brain-tools.ts exists at solomon/server/src/runtime/brain-tools.ts (source tree; Lane D's
  caveat concerned the shipped unit's SHA256SUMS, a different surface).
- TS armor contact: grep "armor" over solomon/server/src = 0 files — Lane D 0.3 premise stands.

## Remote public main vs local tree — VERIFIED WITH NAMED DELTAS (one read-only GitHub lane)
**CORRECTION (written in, not smoothed over):** an interim version of this section
claimed "root listing 31/31, zero deltas" and carried two sha256 tails that do not
match the files. That claim was WRONG. The verified record, re-checked locally by
the coordinator (`ls`, `sha256sum`, `git hash-object` on the local tree), is:
- Head of main on ronininc/scripture-armor = `6085fcecad22d9a6d7e6621377fa9795e8fd056a`
  (exact match with the recorded 2026-10-26 production push; commit dated
  2026-10-26T16:04:09Z, author Hoid Dismas).
- airlock.mjs: byte-identical — 16,326 B; local sha256
  `7435188eb00d5c297d8a7bec9ca210c95653ad392e8d9f12801076c2342a0d1d`; local
  `git hash-object` = `a4e260e5b8199c7b1db7418bd9532bffcc8f6428` == the blob SHA
  the GitHub API reported for remote main (byte-identity proven independently
  of the fetching agent).
- vaultd.mjs: byte-identical — 177,260 B; local sha256
  `f5457278e0ece06eaa094091cb8e2398d7f91373d622da70c1ee246395e27147`; local
  blob id `11e665c2986bb1148c1bea2db4e8ce3b27b8d75c` == API-reported blob SHA.
- **Root trees are NOT identical** — remote 23 entries, local 34, 21 in common
  (incl. every root code file: armor/airlock/cell/scan/terms/launch/vaultd/
  open-standalone/package.json). Local-only (13): 11 working report .md files
  (CORRECTION-2026-10-26, DEFAULT-DAEMON-REPORT, FIX-REPORT-419, GEMINI-FIX-REPORT,
  GEMINI-REVIEW-VERIFICATION, INDEPENDENT-RERUN-2026-10-26,
  MULTIPLATFORM-INSTALLER-REPORT, OPEN-SURFACES, PUSH-TO-PRODUCTION-2026-10-26,
  REFIT-SUMMARY, RELEASE-READINESS) + `linux/` + `windows/` — the installer trees
  the production push deliberately excluded (Lane C V-10 note). Remote-only (2):
  `docs/` (not mirrored in the local working copy) and `.gitignore` (present on
  local disk as a dotfile; plain `ls` hides it).
- Verdict: the staged check's premise ("remote == local tree") was imprecise.
  What the merge needs holds: the remote head is exactly the recorded production
  commit, and the fold source (the local tree, per BUILD-LOG direction) contains
  every remote code file plus local working material. No code-file discrepancy
  found. Zero write calls; no 429.
