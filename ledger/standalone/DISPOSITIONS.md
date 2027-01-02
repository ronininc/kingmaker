# Standalone Apps — Audit Clearance Dispositions

Lane: Homes/Flips ARV, Stock CRM, Fitness, Website Builder, Model Splicer, Home delivery.
Source audit: Ronin Inc overnight ecosystem audit, 2026-12-26, §6 items P01–P11.
Date of this clearance: 2026-12-26. Method: sources read from the ronininc GitHub repos
(read-only, no pushes, no merges, no deploys) and mirrored into local git trees under
`work/`; baselines committed from `main`, fixes committed on branch
`audit-clearance-2026-12-26`; patches exported to `patches/`. Synthetic data only.
Test evidence labels: a result is the repo's own suite run in this VM.

Source locations used:
- Homes ARV / Flips: `ronininc/ronin-homes`, `ronininc/ronin-flips` (private, TypeScript Workers).
- Fitness: `ronininc/ronin-fitness` (private, Expo/React Native).
- Stock CRM, Website Builder, Model Splicer: **no source exists on this VM or in any
  ronininc repo** — see the search evidence under P05.

---

## P01 — P1 — Homes ARV confidence inflated by duplicate or future comparable sales
**FIXED.** `ronin-homes`, `engine/arv-comps.ts`, commit `63b8d09` (patch
`patches/0001-P01-ARV-comps-past-sales-only-real-calendar-dates-on.patch`).

Defects confirmed in `computeArv`/`monthIndex` as audited:
- The recency filter `nowMonth - c.m <= windowMonths` admitted sales dated **after** the
  current month (negative difference passes).
- `monthIndex` accepted impossible dates (month 13, Feb 30) and turned them into usable
  month indexes.
- No deduplication: the same parcel counted once per returned row (and once per sale),
  inflating comp count and the confidence derived from it.

Fix: `monthIndex` round-trips Y/M/D through a real UTC date and returns null for dates
that do not exist; the window filter now requires sale month `<= nowMonth`; comps are
deduped by APN keeping the newest sale before any count, spread, or confidence is computed.
Evidence: new `test/arv-comps.test.mjs` (3 tests) fails 3/3 on the baseline code and passes
with the fix; full suite 7/7 (baseline was 4/4).

## P02 — P2 — Homes sort admission needs explicit safe allowlist
**FIXED.** `ronin-homes`, `src/index.ts`, commit `f449a1c` (patch
`patches/0002-P02-public-search-sort-explicit-frozen-allowlist-for.patch`).

The public search already fell back safely through its SQL map; admission was implicit in
the map's keys. Admission is now explicit: a frozen `SORT_KEYS` allowlist
(`price`, `-price`, `size`, `newest`) is checked before the SQL map is consulted, and any
other value — including SQL-shaped input — falls back to the default price ordering.
Request text never reaches the ORDER BY clause. Evidence: new API test verifies each
admitted key's ordering and that `address`, a `DROP TABLE`-shaped value, a CASE-shaped
value, and an empty value all return 200 in price order; suite 8/8.

## P03 — P2 — Flips accepts invalid calendar dates and normalizes them
**FIXED.** `ronin-flips`, `engine/flip-buy-box.ts`, commit `cfe3e83` (patch
`patches/0001-P03-market-read-refuse-calendar-dates-that-do-not-ex.patch`).

Defect confirmed empirically in this VM: `Date.parse('2026-02-30T00:00:00Z')` yields
2026-03-02 and `Date.parse('2026-04-31T00:00:00Z')` yields 2026-05-01, both finite, so
`saveWholesaleRead` accepted impossible `week_ending` dates, stored the invalid string,
and aged it as a different day. Fix: new `isCalendarDay` round-trips Y/M/D through
`Date.UTC`; the write path requires it, and `readAgeDays` returns null for a stored value
that is not a real date. Evidence: new API regression test (Feb 30, Apr 31, Feb 29 in a
non-leap year, month 13, month 00, non-date) fails on the baseline code and passes with
the fix; a real leap day (2024-02-29) still saves; suite 4/4 (baseline 3/3).

## P04 — P1 GAP — Homes/Flips ARV has backend but not complete native paid apps
**WALLED — gap stands, stated exactly.** The backends are real and verified here:
`ronin-homes` and `ronin-flips` are complete Cloudflare Worker services with migrations
and passing suites (8/8 and 4/4 after this lane's fixes). But the full recursive trees
(39 entries and 23 entries respectively, read 2026-12-26) contain only the Worker
backend, migrations, and tests — no native or mobile client project of any kind — and
both repos have **0 GitHub releases** (checked 2026-12-26). There is no signed phone
build of Homes or Flips in either repo to verify. Closing this gap requires building
and signing native paid apps, which is product work, not a defect fix.

## P05 — P1 — Stock CRM allows orphan payments/line items disconnected from invoices
**SEAT (exact work order below).** The Stock CRM source is not reachable from this VM.
Search evidence: all 143 ronininc repos enumerated via the authenticated `/user/repos`
listing; recursive trees read for every plausible candidate (scripture-armor 2,025
entries, kingmaker 4,179, TSS 8,042, kingmaker-tools 948, octopus-si-os 4,166,
studio-operations, colosseum-model-merge, case-plug-app, slik-team-board, halcyon);
a full-workspace grep for "Stock CRM" / "Model Splicer" matched only conversation logs,
tool outputs, and a CRM site-nav label. The sibling Armor lane independently recorded
the same conclusion for the §6 standalone surfaces. The audited Stock CRM 1.0.2 exists
only as a Studio-side source snapshot.

Work order for the Studio seat, against that snapshot:
1. Locate the payment and line-item write paths and the invoice store (the audit's
   reproduction was a local Java fixture, so the store is the Java/local-DB layer).
2. Make invoice linkage mandatory: `payments.invoice_id` and `line_items.invoice_id`
   NOT NULL with a foreign key to `invoices(id)`; reject any write whose invoice id
   does not resolve, at the app layer, with a clear error and no partial write.
3. Existing orphans: produce a quarantine report of unlinked rows; never silently
   delete or auto-attach them.
4. Synthetic regression: creating a payment and a line item with a missing invoice id
   and with a bogus invoice id both fail and write nothing; a linked payment and line
   item succeed; the audit's orphan reproduction no longer reproduces.
5. Re-run the app's full local suite and record results with the fix.

## P06 — P1 GAP — Stock local brain not linked; subscription/billing absent; ordinary export plaintext
**WALLED — gap stands, stated exactly.** Same source-absence evidence as P05: the Stock
CRM source exists only as a Studio-side snapshot, so none of the three missing pieces
can be built or verified from this VM. The gap, exactly as audited: (a) the local brain
is not linked to Stock CRM; (b) subscription/billing is absent; (c) ordinary export is
plaintext, where the product requirement is a protected export of the kind proven for
Fitness/Website Builder/Model Splicer in the audit (independent decrypt + dual
signature). Closing requires product work at the seat that holds the source: link the
local brain, add subscription/billing, and replace the ordinary export with the
protected export, each with its own verification.

## P07 — P2 — Fitness accepts incompatible future backup schema and can reset goals
**FIXED.** `ronin-fitness`, `src/lib/model.ts`, commit `8f50396` (patch
`patches/0001-P07-refuse-backups-from-a-newer-app-version-whole.patch`).

Defect confirmed in `restore()`: it checked the backup `format` string but never its
`version`, so a backup from a newer app (incompatible future schema) was fed to the
coercive reader, and on a fresh phone its `goals` replaced the user's goals. Fix:
`restore` requires `version === BACKUP_VERSION` (1). A higher version is refused with an
update-the-app message; a missing version is refused as unreadable; nothing is merged
in either case. Evidence: new tests fail on the baseline code (future-version backup was
accepted) and pass with the fix; current-version round trip unchanged; suite 31/31
(baseline 29/29).

## P08 — P2 — Fitness malformed shape recovery may silently drop data
**FIXED.** `ronin-fitness`, `src/lib/model.ts` + `src/lib/store.tsx`, commit `53c30c7`
(patch `patches/0002-P08-quarantine-saved-pieces-whose-shape-is-wrong-nev.patch`).

Defect confirmed in `load()` (store.tsx): pieces that failed `JSON.parse` were
quarantined under `training:damaged:`, but a piece that parsed to the wrong shape was
silently discarded — a month bucket that was not a list lost its entries, and a main
record that was not an object was coerced away. Fix: new pure predicate
`storedShapeOk(kind, v)` (month = array; main/draft = object); `load()` checks every
piece against it and quarantines failures under the same `training:damaged:` key with
the raw text preserved, so the prior copy survives. Evidence: `storedShapeOk` unit
tests fail on the baseline and pass with the fix; suite 31/31. Honest label: the
AsyncStorage wiring in store.tsx is source-verified only — the repo's node harness
cannot run React Native storage; the shape predicate itself is unit-tested.

## P09 — P2 — Website Builder failed output path can block retry until restart
**SEAT (exact work order below).** The Website Builder source is not reachable from
this VM — same search evidence as P05 (the app is named only in the Ronin CRM site
nav and in audit/sibling-lane documents; no repo or local tree contains it). The
audited Website 1.0.3 exists only as a Studio-side signed QA build and source snapshot.

Work order for the Studio seat, against that snapshot:
1. Locate where the builder records its in-progress/pending output state at generation
   start (the state that makes a retry after a failed output path wait for restart).
2. Clear that pending state on both cancel and failure (a finally-style cleanup on
   every exit from a generation), leaving any completed output untouched.
3. Synthetic regression, same process, no restart: (a) force a generation to fail on
   its output path, then immediately retry — the retry must run; (b) cancel a
   generation mid-run, then retry — the retry must run; (c) a successful generation's
   output is unchanged by the cleanup.
4. Re-run the app's suite and record results with the fix.

## P10 — P2 GAP — Model Splicer protected candidate handling verified only at bounded QA size
**WALLED — gap stands, stated exactly, with the closing test.** The audit's own
evidence: protected candidate handling passed on an "exact signed small synthetic
fixture" only; full-size model support is unverified. The Model Splicer source and the
signed 1.0.3 app are not reachable from this VM (same search evidence as P05;
`colosseum-model-merge` was checked and is a different thing — an offline Python
SafeTensors merge/compare CLI with no protected-candidate handling).

The test that closes it, to run at the Studio seat: take one full-size production
candidate — the largest model the product claims to support — through the signed Model
Splicer's protected-candidate flow end to end: protect the candidate, decrypt it
independently on a second machine, verify both signatures, and run the replay and
negative tests, recording peak memory and wall time. Pass = byte-identical recovery,
both signatures verify, replay/negative cases rejected. Anything less keeps this gap
open.

## P11 — P2 GAP — Home production app and test-copy signing identities differ
**OWNER-ONLY — the wall is the missing original production signer; named, not worked
around.** Per the audit (§10 H01, exact release/manifest comparison): public Home is
1.14, main is 1.15, and the latest signed test copy is 1.17 under a **separate signing
identity**, and the **original Home 1.14 production signer is absent**. Consequence,
exactly: the 1.17 test copy is not, and cannot be made into, an in-place upgrade of an
installed Home 1.14 — Android treats it as a different app. No workaround was attempted
or is proposed here: a different key cannot be substituted, and re-signing 1.14's
lineage with a new key is the same wall by another name. Only the owner can close
this: produce the original production signing key, or formally retire the 1.14 lineage
and bless a re-sign/reinstall path (an owner decision — installed devices would not
upgrade in place). Nothing on this VM can substitute for either act.

---

### Receipts
- ronin-homes: baseline `3532590` → P01 `63b8d09`, P02 `f449a1c` (branch
  `audit-clearance-2026-12-26` in `work/ronin-homes`); suites 4/4 → 7/7 → 8/8.
- ronin-flips: baseline `873c8cf` → P03 `cfe3e83` (`work/ronin-flips`); suite 3/3 → 4/4.
- ronin-fitness: baseline `ce6d3f7` → P07 `8f50396`, P08 `53c30c7` (`work/ronin-fitness`);
  suite 29/29 → 31/31.
- Patches for all five fix commits are in `patches/`. Nothing was pushed, merged, or
  deployed; all test data is synthetic.
