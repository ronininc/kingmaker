# KINGMAKER 4.4 — PIN FIX REPORT (base64-wrapped release-identity.json)

**Date:** 2026-10-27 · **Lane:** pin-fix + payload re-bake (subagent) · **Node:** system node
**Scope:** VM-side only. No pushes anywhere. Local commits per git hygiene.

---

## 1. THE DEFECT AND ITS VERIFICATION

`lib/release-identity.json` was stored **base64-wrapped instead of plain
JSON** (file begins `ewogICJfY29tbWVudCI6…`, 520 B). The tree's own
`readPin()` (`lib/release-identity.mjs`) therefore returned **null** — the
release-identity pin could not be parsed by anything consuming it, including
inside the baked payload.

Affected copies confirmed on disk before the fix:

| Copy | State found |
|---|---|
| `kingmaker-4.4/work/merged-tree/lib/release-identity.json` | base64-wrapped, 520 B |
| `kingmaker-rf5-build/src-private/lib/release-identity.json` | base64-wrapped, 520 B (same lineage) |
| inside payload tar `1b0613ec…` at `sol-ghost/lib/release-identity.json` | the wrapped copy (same source tree) |

Pre-fix evidence (run before any write):

```
$ base64 -d merged-tree/lib/release-identity.json   → exit 0
$ base64 -d src-private/lib/release-identity.json   → exit 0
sha256 (decoded merged)  = 4846c4eaf55ed18f04c5905954f36dc3729df2fa0cbbb87f9516da539674ea72
sha256 (decoded rf5)     = 4846c4eaf55ed18f04c5905954f36dc3729df2fa0cbbb87f9516da539674ea72
sha256 (staged inputs/)  = 4846c4eaf55ed18f04c5905954f36dc3729df2fa0cbbb87f9516da539674ea72
cmp decoded-merged staged → byte-identical
cmp decoded-rf5    staged → byte-identical
```

The staged copy at
`kingmaker-4.4/work/release-parts-4.4/inputs/release-identity.json` was
re-verified independently (sha256 `4846c4ea…`, matching the prep report's
claim) and is byte-identical to the decode of **both** wrapped files — no
discrepancy, so no stop was triggered.

`readPin()` cross-check (merged tree's own module):

```
readPin() on the wrapped tree file → null
readPin(decoded) → { "name": "Kingmaker Release",
                     "sha1": "D4D40C383400C2D62785FB1D60FB0C3AD69CC3C2",
                     "sha256": "FE703A41F02C817ECDA367D38FD50A947E853F03FC84F3713317AE5AF3DA1BB1",
                     "notAfter": "Oct 15 17:08:26 2056 GMT",
                     "createdAt": "2026-10-23T17:08:25.734Z" }
```

## 2. THE FIX — BOTH TREES, COMMITTED LOCALLY

The decoded JSON (390 B, exactly the verified staged bytes) was written as
`lib/release-identity.json` in both trees and committed:

| Tree (repo) | Commit |
|---|---|
| `kingmaker-4.4` (merged tree at `work/merged-tree/`) | **`8cbce8a`** — "Fix lib/release-identity.json: store plain JSON, not base64-wrapped" |
| `kingmaker-rf5-build` (lineage source at `src-private/`) | **`553b074`** — "Fix lib/release-identity.json: store plain JSON, not base64-wrapped" |

Post-fix proof, each tree's own `readPin()` against its own file in place:

```
== kingmaker-4.4/work/merged-tree
readPin(): {"name":"Kingmaker Release","sha1":"D4D40C383400C2D62785FB1D60FB0C3AD69CC3C2"}
== kingmaker-rf5-build/src-private
readPin(): {"name":"Kingmaker Release","sha1":"D4D40C383400C2D62785FB1D60FB0C3AD69CC3C2"}
```

## 3. OTHER-FILES SWEEP (step 6)

Method: every `*.json` under `lib/` in both trees was checked for a first
byte other than `{` or `[`; any hit would then be test-decoded for valid
JSON.

**Result: ZERO hits in either tree.** No other `lib/*.json` file begins with
base64 text (or anything else unexpected) — `release-identity.json` was the
only wrapped file. (Before the fix it would have been the sweep's sole hit;
after the fix the sweep is clean.)

## 4. PAYLOAD CHECKS + RE-BAKE (merged tree)

Pre-bake checks:

- No `state-*` runtime-state dirs anywhere in the merged tree's payload
  parts (the contamination that voided the first two 4.4 bakes does not
  recur).
- Syntax pass over `lib/`: **160 files checked with `node --check`,
  0 failures.**

Re-bake, same pipeline and command as the merge lane
(`node scripts/build-payload.mjs --out ~/workspace/kingmaker-4.4/work/payload-bake`,
cwd = merged tree). Builder output (verbatim):

```
✓ …/kingmaker-payload.tar: Kingmaker 4.4.0, 387 files (package.json, bin, lib, vendor, catalog, core, assets, scripture-armor, LICENSE, COMMERCIAL-LICENSE.md, THIRD_PARTY_NOTICES.md, TERMS.md), sha256 ded798982db2259b…; unpacked, checked and started.
```

Independent deep check of the new tar (unpack to scratch, merged tree's
`lib/payload.mjs`):

```
checkPayload(root, {deep:true}) → ok=true, version 4.4.0,
  checked=386 (payload.json is the 387th file), missing=0, changed=0
in-tar sol-ghost/lib/release-identity.json sha256 = 4846c4ea… (plain JSON)
readPin(in-tar copy) → {"name":"Kingmaker Release","sha1":"D4D40C38…"}
```

**New 4.4 payload — artifact of record:**

| Property | Value |
|---|---|
| File | `kingmaker-4.4/work/payload-bake/kingmaker-payload.tar` |
| sha256 | **`ded798982db2259b5ecdb71aa6734800efb704d66c943595ba463d7f660cf032`** (independently re-hashed; matches builder print and `.sha256` sidecar) |
| Size | 26,306,560 B |
| Files | 387 (386 manifest rows deep-verified + payload.json) |
| Version | 4.4.0 |

## 5. SUPERSEDED ARTIFACT MARKED VOID

The previous artifact of record, sha256
`1b0613ec511cb08b1b69e78296292a3154531c4f4976b44139257f9d856b9307`, is marked
**VOID** in `PHASE0-MERGE-REPORT.md` §6 — alongside the two earlier voids
(`bd3204ae…`, `e47c0ce3…`) — with the reason recorded (base64-wrapped pin
file baked in; `readPin()` null inside the payload), a correction pointer
on headline 3, and `ded79898…` named as the only current 4.4 payload hash
of record.

## 6. RELEASE PARTS REFRESHED (door manifest + sums)

`work/release-parts-4.4/build-release-parts-4.4.py` was updated to the new
artifact of record (`EXPECTED_SHA` → `ded79898…`; `builtFrom` provenance
now cites merge `84b7e15` + pin fix `8cbce8a` + this report) and re-run:

```
archive: kingmaker-payload.tar 26306560 bytes sha256 ded798982db2259b…
payload.json: version 4.4.0 count 386 rows 386
files[] rows: 386 (all sha256 proven against archive bytes; only skip = payload.json itself)
part: kingmaker-payload.tar.part-aa 26306560 bytes sha256 ded798982db2259b…
wrote kingmaker-manifest.json: 87244 bytes; files[]=386; unit parts=1
```

Verification:

```
sha256sum -c PARTS-SHA256SUMS.txt → kingmaker-payload.tar.part-aa: OK
sha256sum -c SHA256SUMS-4.4.txt   → kingmaker-payload.tar: OK
```

Refreshed staged hashes:

| File | sha256 / content |
|---|---|
| `kingmaker-manifest.json` | `f273462d31dadb8c403647a08468e48b2a7fcc090d21664e7c4df06ac207e23b` (87,244 B; tag `v4.4.0`; files[] = 386) |
| manifest row `lib/release-identity.json` | sha256 `4846c4ea…`, size 390 — the fixed plain-JSON pin |
| `PARTS-SHA256SUMS.txt` | `ded798982db2259b…  kingmaker-payload.tar.part-aa` |
| `SHA256SUMS-4.4.txt` | `ded798982db2259b…  kingmaker-payload.tar` |
| unit (`macos`) sha256 in manifest | `ded798982db2259b5ecdb71aa6734800efb704d66c943595ba463d7f660cf032` |

## 7. STATUS

- Pin parses from source in both trees: **YES** (commits `8cbce8a`, `553b074`).
- Clean re-baked payload with a new hash of record: **YES** — `ded79898…`.
- Staged release parts consistent with the new payload: **YES** —
  `sha256sum -c` passes on both sums files; manifest files[] rows proven
  against the new archive bytes by the builder's full pass.
- Other-files sweep: **clean** (zero additional wrapped JSON files).
- Superseded `1b0613ec…` marked VOID with reason in the merge report: **YES**.
