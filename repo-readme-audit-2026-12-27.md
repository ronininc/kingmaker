# README vs code audit — ronininc repos (first pass, 2026-12-27)

Question: does the code match the design each README states?

Method: read each default-branch README, read the repo tree, and check that the files, commands and parts the README names exist. For a few repos, sample the code and run public tests. Private repos were read with the GitHub tools (read-only). No repo file was changed. Subagent reports (public repos only; they had no GitHub tool) are in `out/readme-audit/`.

Honesty note: this is a **first pass, not a full audit**. Some repos were checked deeply, many only by structure, and several groups were not checked yet (listed at the end).

## Repo inventory (143 repos under `ronininc`)

| Group | Count | Checked in this pass |
|---|---|---|
| Product / core repos | ~35 | 20 checked (see tables), 15 pending |
| Client websites | ~40 | 0 checked (33 have README files) |
| Recovery / VM snapshots (`rtmp-*`, `sol_bpg_*`, `sol_edit_*`, `armored-line`, `blockchain-recon`, `rollback-source-preservation`, `scratch-blog-gittest`, `v8-icu-bounds`, …) | ~48 | Excluded: snapshot dumps, no design README |
| Internal mirrors of upstream projects (`aws_consoler`, `fuzz`-class tools: `confused`, `deepce`, `fierce`, `godoh`, `hak5`, `isf`, `linenum`, `manspider`, `padbuster`, `pkinittools`, `plcscan`, `tokentactics`, `untwister`, `webclientservicescanner`, `xsstrike`, `crxcavator`, `ldapfragger`, `juicypotatong`, `xtool`, …) | ~20 | Excluded: upstream code, not Ronin design |
| Empty / no default branch / archived | 5 | `DON-JOSE`, `DON-JOSE-` (no branch), `kingmaker-voice-runtime` (no branch), `Solomon` (archived, no branch), `solomon-releases` (archived) |

## Verdicts (product repos)

### Matches, or matches in the parts checked

| Repo | Verdict | Evidence |
|---|---|---|
| `kingmaker-brain-library` | MATCHES (sampled) | 50 models, 6 big options, 52 devices, 6 classes agree with README tables; 9 `weights.json` releases exist with matching part names and sizes; Memphis Palace JSON has 23 runs. Benchmarks not re-measured. |
| `colosseum-model-integrity` | MATCHES | Stdlib-only verifier and manifest SHA-256 pin as described; its 14 tests pass. |
| `colosseum-model-merge` | MATCHES (code review) | Flags, float64 blend, no-overwrite hard link, receipt fields, licence agree. Tests not run (numpy/safetensors absent). |
| `armor-webtest-fixtures` | MATCHES | `bad.html`/`bad.js` and `clean.html` do what the README says. |
| `ronin-media` | MATCHES (by design) | README says "Parked spec — not started"; the repo contains only the README. |
| `studio-operations` | MATCHES (sample) | README: watcher "reads local receipts and emits status… does not perform network operations". `watchdog/watch.py` imports only local modules (no urllib/socket/http/subprocess) and writes atomically. |
| `ronin-jv-lead-engine` | MATCHES (structure) | README endpoints and files exist: `src/index.js`, `learn.js`, `score.js`, `seed/`, `schema.sql`, `test/`, `wrangler.toml`. Tests not run. |
| `kingmaker-tools` | MATCHES (structure) | Lanes exist: `skills/index.json`, `methods/index.json`, `training/index.json`, `MANIFEST.json`; skill folders and method `.md` files present. Record counts not re-counted. |
| `Kingmaker-PIxel-Os` | STRUCTURE MATCHES | README links exist: `native/README.md`, `native/docs/direct-voice-shortcuts.md`, `qwen-voice-fallback.md`, `crm-dock.md`, `native/mesh-native/README.md`; `design/` present. Code not checked. |
| `ronin-launcher` | PARTIAL (sampled) | README paths in "What is where" all exist (`app/android`, `app/node-control`, `app/scripts/generate-brain-library.mjs`, `catalog/apps.json`, `catalog/brain-library.json`, 7 docs). Rust core claim not confirmed: no `app/Cargo.toml` at that path. Behaviour not checked. |
| `ronininc-crm` | PARTIAL (sampled) | README structure exists (`worker/`, `worker/sealed-db.ts`, `test/contact-sql-guard.test.mjs`, `scripts/clear-crm-records.mjs`, `worker/lib/_proof/`, `migrations/`, `mobile-app/`, `public/`). Tests not run. Live site claims not checked. |
| `orosolu-crm` | PARTIAL (sampled) | README files exist: `.nvmrc`, `wrangler.jsonc`, `.github/workflows/deploy.yml`, `scripts/release.mjs`, `docs/ORO_ADVISORY_REVIEW.md`, `migrations/0091_advisory_job_reviews.sql`, `docs/launcher-activation-watcher.md`. "Verified release status" (live deployment) cannot be confirmed from the repo. |
| `kingmaker-private` | PARTIAL (sampled) | Key paths exist (`bin/kingmaker`, `lib/cli.mjs`, `app/Kingmaker.swift`, `installer/engine.sh`, `PROMOTION.md`). README is largely the older Kingmaker README plus a "Private release tooling" section and v0.1 "Known gaps"; text may be stale against current code. Not deeply checked. |
| `Kingmaker-PIxel-Os` | (see above) | |

### Partial — README and code drift

| Repo | Verdict | What does not match |
|---|---|---|
| `kingmaker` (local, commit `8dabbbda`) | PARTIAL | Most claims match (CLI verbs, MCP tools, 108 skills, 7 ArtCraft apps, window/bar mode, wake-word, version 4.6.4 vs published 4.6.3). Drift: (1) README says the installer downloads pinned models and the ~17 GB knowledge library; `installer/engine.sh` (lines 12-21, 378, 766-795) says `downloadPolicy: disabled`, "no weight downloads". `docs/SYSTEM-REQUIREMENTS.md` also contradicts the script. (2) README "Known gaps" says the DMG is "Developer ID signed, notarized and stapled"; `SYSTEM-REQUIREMENTS.md` says self-signed / not notarized; `scripts/build-installer.sh` notarizes only when signing env vars are set. (3) Old "one CRM master key" wording still in `lib/cli.mjs:1701,2775` and Launcher handoff in `installer/engine.sh:409-415,644-654`. Details: `out/readme-audit/g1-kingmaker.md`. |
| `scripture-armor` (public) | PARTIAL | Root `package.json` says `1.1.1` while nested `scripture-armor/package.json` is `1.4.3`; root `files` omits `vaultd.mjs`, `airlock.mjs`, `cell.mjs` that the README documents; README's newest release is v1.4.2; `.claude/skills/` marketing pack not in README repo map. Matches: repo map, 274 tools, macOS LaunchDaemon default, licence table, 33 links. Tests not run. |
| `scripture-armor-testing` | PARTIAL | Staging copy of `scripture-armor`: same 51,220-byte README; code is an older copy plus the pending DNS Shield PR (#1, conflicted). Not an independent implementation. |
| `black-hat-quantum` (public) | PARTIAL | 93 of 270 README room links have no directory (all `PENDING`; wings `colosseum-l`, `colosseum-p`, `colosseum-r` absent); "175 of 270 in place" vs 177 dirs; README lists 270 entries vs 267 in `tool-registry.json`; `driver/test_harness.py` fails 2 checks (`search finds tool`, `list deferred routed`); `driver/test_driver.py` passes. |
| `ronin-os` (public) | PARTIAL | Published APK 1.14 matches README hashes/permissions. Drift: `review/ronin-home-local/AndroidManifest.xml` is `1.15-local` (versionCode 16, adds `REQUEST_DELETE_PACKAGES`) while the top README still links the tree as "1.14 source". Local checks not rerun. |
| `ronin-skill-library` (public) | PARTIAL | Counts match (232 skills, 6 recipes, 31 packs, 0 orphans, no broken index links). Drift: tracked `skill-catalog.json` cannot be regenerated exactly from current files — 32 `SKILL.md` files lack `name:` frontmatter so 32 entries regenerate with empty description; repo description still says "197 tracked skills". |
| `ronin-voice-stream` | PARTIAL | README describes a working streaming setup: context in `buckets/voice/context/`, artifacts pinned by SHA-256 in `manifests/`, device tiers, component sizes. Actual repo: `buckets/voice/context/` holds only `README.md`; `manifests/` holds only `voice.example.json`. Scaffold, not the described implementation. |
| `TSS` | UNCLEAR (not audited) | README is 101,139 bytes with ~100 doc files. Only the top (evidence doctrine) and path existence (`server/src/index.ts`, `server/package.json`, `launcher.mjs`) were checked. Needs its own pass. |

### Pending (README present, not audited in this pass)

`kingmaker-twin-anime`, `kingmaker-twin-lychee` (44 KB README), `kingmaker-twin-rembg` (28 KB), `kingmaker-twin-tesseract`, `kingmaker-twin-typst`, `kingmaker-whisper-twin` (41 KB), `kingmaker-os` (archived, 5 KB README), `ARTEX` (32 KB), `octopus-si-os` (14.8 KB, private working copy of upstream Octopus OS), `Overload`, `case-plug`, `case-plug-app`, `halcyon`, `offline-augment`, `armor-ad-assets`, `sales-kb`, `ronin-fitness`, `ronin-flips`, `ronin-homes`, `ronininc-site` (archived), `ronininc-crm` deep code, `TSS`, and `weights` / `hermes` / `pixel-owner-downloads` / `armor-link-test` (30–100 byte READMEs, not read).

No README (nothing to compare): `orosolu-org`, `v8-icu-bounds`, `heads-or-tails-render-test`, `DON-JOSE`, `DON-JOSE-`.

Client websites: 33 of ~40 have a README (615 B to 16.6 KB); none were compared to their site files yet.

## Top items to fix (ranked)

1. `kingmaker` README vs `installer/engine.sh` / `docs/SYSTEM-REQUIREMENTS.md`: installer download policy and notarization statements contradict each other.
2. `ronin-voice-stream`: README describes manifests, artifacts and context that are only example files in the repo.
3. `scripture-armor`: version mismatch (1.1.1 vs 1.4.3), `files` list omits documented modules, README release v1.4.2.
4. `ronin-skill-library`: 32 `SKILL.md` files lack `name:` frontmatter so the catalog cannot be rebuilt; repo description says 197 skills, actual 232.
5. `black-hat-quantum`: 93 PENDING room links in README, count drift, 2 failing harness checks.
6. `ronin-os`: top README "1.14 source" link is stale vs 1.15 tree in review.
7. `kingmaker-private`: README carries old v0.1 gaps text next to a current release-tooling section.
8. `ronin-launcher`: confirm where the Rust core lives (`app/Cargo.toml` not present).

## Not done (to finish later)

- Deep code check for every private product repo (twins, ARTEX, octopus-si-os, case-plug ×2, halcyon, Overload, offline-augment, sales-kb, armor-ad-assets, ronin-fitness/flips/homes, ronin-jv-lead-engine code, TSS).
- All 33 client websites.
- Live/installed/release claims (never provable from a repo alone).
- No tests were run for private repos; public tests run only where named above.
