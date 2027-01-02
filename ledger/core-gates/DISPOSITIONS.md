# Core routing + release gates — dispositions

Lane: CORE ROUTING + RELEASE GATES, overnight ecosystem audit 2026-12-26, section 7.
Cleared from this VM on 2026-12-26. Sources: GitHub API read-only (one lane,
no pushes, no merges, no releases created), the published Brain Library
catalog, and ~/workspace trees. Nothing shipped, merged, or published from
this lane. Evidence files: gh-*.json in this folder.

---

## G1 — P1 — Kingmaker runtime catalog pins an older Brain Library snapshot, missing newer Glimmer entries
**Disposition: PREPARED** (package: `g1-catalog-refresh/` — REFRESH-REVIEW.md, library.json, weights.json, VALIDATION.txt)

- The pin, verified in source: `ronininc/Kingmaker` `lib/brain-library.mjs`,
  `RUNTIME_LIBRARY_MODEL_CATALOG` pins brain-library commit
  a82efc2f99e69016628c1a0cf85f9c25aef6a21f. That commit's catalog is the
  2026-11-08 snapshot: 48 models, sha256 123d149af02264922ab349c0857bf67247c101ebfd967aca33fd3fddb882d6d0.
- Current published catalog (brain-library main HEAD 0c58381f7b235982ed7c0af2708594270a962d6c,
  updatedAt 2026-12-25): 50 models, sha256 4920b27de57dde54ee7f237fd2ea61f792ea7119517bbec4cad96ff1dc9cc52a.
- Missing from the runtime pin, exactly: `muse-glimmer-1.5` (added
  2026-12-26, PR #9) and `zefancai-open-jev-2b-merged-abliterated` (the
  scanner battery, registered 2026-12-20). One entry changed
  (`local-rvn-iq4-xs-mtp`, stock → heretic + note); scanner roles added on
  all six classes; nothing removed.
- The refresh is a one-line commit swap in the pin constant, prepared and
  locally validated (30/33 validator checks pass; the 3 failures are the
  validator's own Nov-8 regression checks tripping on the legitimately new
  Glimmer entry — see REFRESH-REVIEW.md). The catalog carries no signature;
  integrity is the commit pin + sha256, and the change ships only inside a
  reviewed, signed Kingmaker release on Robbie's tap. Not pushed.

## G2 — P1/P2 — Memphis Palace benchmark records stored but not linked as current runtime scoring evidence
**Disposition: PREPARED** (linkage record: `g2-bench-linkage/LINKAGE.md`) + **SEAT** remainder

- Linkage record produced with hardware/task scope for every reachable
  record: the catalog cites exactly four bench sets, all Apple M5 Pro
  (24 GB physical, 8 GB simulated, 16/8 GB virtual); 39 of 50 catalog
  models carry bench records, 11 carry none (both Glimmer entries among
  them, as their own notes state).
- Raw runs in Kingmaker `catalog/bench/` (bench_host.jsonl, eval_host.jsonl,
  k4-8gb-* of 2026-11-23/24) carry no hardware identity — the `host` field
  is a localhost endpoint — and no catalog entry cites them.
- MemPalace records live behind the Solomon engine's governed `/api/memory`
  (Kingmaker `lib/mempalace-client.mjs`); they are not enumerable from this
  VM and no catalog entry cites a MemPalace record id. That is the linkage
  gap, stated exactly in LINKAGE.md section D.
- SEAT (exact work order in LINKAGE.md section E): on the Studio seat,
  enumerate the MemPalace bench records (engine running, owner nonce),
  attach their ids as citations to catalog bench entries, backfill
  hardware/task-scope headers into the raw bench records, and re-measure
  the 11 unmeasured models on declared hardware before any is admitted by
  score.

## G3 — P1 — Hosted Launcher/TSS/Ronin CRM/OroSolu CI failures with no exposed step results; cause unknown
**Disposition: WALLED** (evidence: gh-runs-*.json, gh-jobs-*.json in this folder)

What the metadata supports, and nothing beyond it:
- ronininc/ronin-launcher: 97 workflow runs; the 6 most recent (2026-12-26)
  all concluded failure, including a push run on main (51911047891).
- ronininc/TSS: 2,797 runs; most recent (2026-12-26, three workflows on one
  PR branch) all failure.
- ronininc/ronininc-crm: 82 runs; most recent "Candidate gates" runs all
  failure, latest 2026-12-26T21:42:09Z (52012847695).
- ronininc/orosolu-crm: 140 runs; "Deploy Oro" push runs on main failing
  repeatedly, latest 2026-12-26T01:25:27Z (51877269117). No new OroSolu
  deployment can be claimed (matches audit O07).
- For the latest failed run in each repo, the jobs API returns job names,
  conclusions, and labels, but ZERO steps for every job, an empty runner
  name on every job, and job durations of 2–8 seconds (one TSS job: 603 s,
  still zero steps). No step ever reports, so no step-level cause exists in
  the metadata. The exact cause of the failures is NOT established by
  anything reachable from here, and this lane does not infer one.
- Consequence that does hold: no hosted check in these four repos can
  currently serve as a release gate. Local tests are not a platform release
  gate (audit S13). Unblocking requires account-level Actions visibility
  (billing/runner state) that only the owner can inspect in the GitHub
  account UI — OWNER-ONLY to diagnose; do not merge or release against
  these checks while they report this way.

## G4 — P1 — Kingmaker Studio 4.6.4 installed/healthy locally; GitHub 4.6.4 draft only, 4.6.3 published
**Disposition: OWNER-ONLY** (release tap) with the requirement stated exactly

Verified from release metadata (gh-rel-Kingmaker.json):
- `v4.6.4` exists as a DRAFT release carrying only kingmaker-manifest.json,
  its .sig, and SHA256SUMS — no installer, no payload.
- The full 4.6.4 payload (Kingmaker-4.6.4.tar.gz parts 01–10,
  Kingmaker-Installer-v4.6.4.dmg, manifest + .sig, release-record + .sig,
  SHA256SUMS) sits in a second DRAFT, `studio-transfer-4.6.4-bb848340`.
- `v4.6.3` is the latest PUBLISHED release (2026-12-12T04:12:22Z), full
  asset set.
- Per the audit, the private transfer draft is not a substitute for the
  official release, and this lane does not treat it as one.
- A proper 4.6.4 release requires, in order: (1) the payload attached to
  the official v4.6.4 release (not the transfer draft); (2) SHA256SUMS
  verified against the payload and the manifest signature verified against
  the same signing identity that signed 4.6.3 (signer continuity —
  Developer ID Application: ROBERT DILLON GLOVER (W9DZM3W6QC)); (3) the
  catalog refresh in G1 either included in a rebuilt 4.6.4 or explicitly
  deferred to the next release, so the shipped runtime catalog state is a
  decision, not an accident; (4) Robbie's publish tap on the draft. Steps
  1–3 are seat work at publish time; step 4 is owner-only. Nothing was
  published from this lane.

## G5 — P1 — Latest published Launcher 0.4.0 and Armor 1.4.2 are macOS only; broad signed cross-platform delivery not proven; TSS old artifacts are not the current release
**Disposition: WALLED** (evidence: gh-rel-ronin-launcher.json, gh-rel-scripture-armor.json, gh-rel-TSS.json) — per-platform gap stated exactly

Published GitHub release assets, read 2026-12-26:
- Launcher v0.4.0 (published 2026-12-26T06:50:54Z): ONE asset,
  Ronin-Launcher-0.4.0-arm64.dmg. macOS arm64 only. No Windows, no Linux,
  no Android, no iPhone asset exists on any Launcher release (0.3.30 and
  0.3.28 releases are also macOS-only zips).
- Armor v1.4.2 (published 2026-12-26T10:26:06Z): ONE asset,
  Scripture-Armor-1.4.2.dmg. macOS only. (1.4.1, 1.4.0 the same.) Windows
  and Linux 1.3.1 packages were built and staged locally on 2026-12-20 and
  were never uploaded; no Android release exists (the 1.4.9 Android work is
  QA on draft PR #81, not a release).
- TSS: newest release is solomon-v1.0.0-studio-test-be6995207 (2026-12-11,
  prerelease, Studio test zip); the only full release is
  SOLOMON_v1_CONTROLLED_RELEASE (2026-05-07) with an UNSIGNED macOS zip
  and a 1.0.0 Windows exe. There is no current signed Solomon release on
  GitHub; the old artifacts are not the current release, confirming the
  audit.
- Standing gate folded in: Robbie wants GitHub release downloads as the
  delivery route. Today that route can only deliver macOS. Closing this
  item requires signed per-platform builds (Windows/Linux Launcher and
  Armor, Android Armor, iPhone where applicable) produced on the build
  seats, with signer continuity and hashes, then published on Robbie's
  tap. Not producible from this VM.

## G6 — P1 — Hermes/OpenBot live readiness, current voice runtime, provider connectors not independently verified as fully connected
**Disposition: PREPARED** (catalog-level verification) + open proof named

Verified from here, 2026-12-26:
- The Launcher's published catalog source (ronininc/ronin-launcher main,
  catalog/apps.json) lists the base trio as first-class catalog apps:
  kingmaker, hermes-agent, openbot, each stack:"base", alongside k-office
  and kingmaker-phone. The Launcher source carries the per-piece desktop
  modules (app/src-tauri/src/hermes_desktop.rs, openbot_desktop.rs).
- Standing gate verified in the same read: the Ronin Launcher catalog
  contains NO OroSolu card and no solomon entry — OroSolu stays out of the
  Ronin Launcher, as ordered.
- Kingmaker's voice runtime exists as source (ronininc/Kingmaker
  core/skills/kingmaker-voice-runtime).
NOT verified from here, and not claimed: that Hermes or OpenBot is
installed, running, or connected on any live machine; that the voice
runtime is live; that any provider connector behind them is connected.
Those are seat facts. Open proof, to be taken on the Studio seat with the
owner's consent and explicit health checks (Hermes/OpenBot readiness
surfaces in the Launcher, a live voice round-trip, connector status
reads), and recorded with receipts before any readiness claim is made.

## G7 — PASS — Nine published Brain Library model manifests match release metadata
**Disposition: CONFIRMED**

- Audit verified all nine manifests against release metadata (declared
  shard names, sizes, digests present; no payload downloaded).
- Corroborated from here: the kingmaker-brain-library releases API lists
  exactly 9 published model-* releases (plus 2 app-* releases):
  model-huihui-ai-qwen2.5-coder-abliterate-1.5b,
  model-huihui-ai-qwen2.5-coder-abliterate-7b,
  model-huihui-ai-qwen3-abliterated-1.7b, model-huihui-ai-qwen3-abliterated-8b,
  model-huihui-ai-qwen3.5-abliterated-2b, model-huihui-ai-qwen3.5-abliterated-4b,
  model-mradermacher-huihui-granite-4.1-3b-abliterated-i1-gguf-i1-q4-k-m,
  model-trevorjs-gemma-4-12b-it-uncensored-gguf-q4-k-m,
  model-zefancai-open-jev-2b-merged-abliterated — each carrying model.json,
  Modelfile, and its .gguf.part-* assets (gh-brainlib-releases.json).
  No action.

---

## Standing gates (folded in, applied across all items)

- GitHub release downloads are the delivery route of record; private
  archives and transfer drafts are not substitutes for official releases
  (G4, G5).
- No OroSolu card in the Ronin Launcher — verified holding in the current
  published catalog source (G6).
- PQC claims are made per verified transport or protected workflow only.
  Nothing in this lane's evidence supports a device-wide PQC claim, and an
  APK or app being signed or AES-encrypted is not such evidence. No PQC
  claim is made anywhere in these dispositions.
