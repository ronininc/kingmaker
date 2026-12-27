# README-vs-code audit — group G3 (Launcher, Ronin OS, libraries)

Date: 2026-12-27. Read-only audit for `ronininc`: ronin-launcher, ronin-launcher-testing, ronin-os, ronin-skill-library, kingmaker-brain-library. No repo files were edited, committed or pushed.

## Method

- Cloned the three public repos (shallow, `--depth 1`) from `https://github.com/ronininc/<repo>.git` on 2026-12-27 and compared the default-branch README with the actual files, catalog JSON, release assets and receipts.
- `ronin-launcher` and `ronin-launcher-testing` are private. `https://api.github.com/repos/ronininc/<repo>` returned 404 with no credentials, and `git clone` asked for a username. No GitHub integration tools were available to this agent, so both could not be read.
- I did **not** rebuild the Android APK, run the Java checks, or execute the Brain Library benchmarks. Claims that need a build or a device are reported as stated in receipts, not re-verified.

## Verdicts

| Repo | Default branch | Verdict | Summary |
|---|---|---|---|
| ronin-launcher | main | UNCLEAR (no access) | Private repo. README and code could not be read here. |
| ronin-launcher-testing | main | UNCLEAR (no access) | Private repo. README and code could not be read here. |
| ronin-os | main | PARTIAL | Published 1.14 APK matches the README. The linked source tree is already 1.15-local (one version ahead). |
| ronin-skill-library | master | PARTIAL | All counts and links match. The tracked `skill-catalog.json` cannot be reproduced from the current `SKILL.md` files for 32 skills. |
| kingmaker-brain-library | main | MATCHES (sampled, with limits) | Catalog counts, README tables, release tags, weight sizes and `model.json` SHA-256 values agree. Full JSON-schema validation not run. |

## Details

### ronin-launcher (UNCLEAR)
Private. Could not fetch README or files without credentials. Nothing verified.

### ronin-launcher-testing (UNCLEAR)
Private. Could not fetch README or files without credentials. Nothing verified.

### ronin-os — PARTIAL
Checked README claims against repo files and the `downloads/Ronin-Home.apk` binary (unzip + manifest string scan).

Matches:
- APK SHA-256 `sha256sum downloads/Ronin-Home.apk` = `1ae27ab0…ab0a4`, same as `downloads/Ronin-Home.apk.sha256` and `build-review/TEST-RECEIPT-1.14.txt`.
- APK manifest strings: `org.ronininc.home` present, `android.permission.VIBRATE` and `android.permission.ACCESS_NETWORK_STATE` present; `android.permission.INTERNET` and `android.permission.REQUEST_DELETE_PACKAGES` absent. Matches README ("requests only VIBRATE and ACCESS_NETWORK_STATE, has no INTERNET permission"). `downloads/README.md` says version 1.14-local, version code 15, API 31+.
- `docs/screenshots/ronin-home-1.14/`: 7 screenshots, all SHA-256 values match `screenshots-manifest.json`.
- `review/ronin-home-local/build-review/TEST-RECEIPT-1.14.txt` exists and states 83/83 local checks, fresh compile byte-identical DEX/manifest/resources, APK v3 signature. `EMULATOR-1.14-RECEIPT.md` exists. 10 Java test files exist under `review/ronin-home-local/tests`.
- Emoji license and source files exist: `review/ronin-home-local/assets/emoji/LICENSE.txt` and `SOURCE.json`; 23 emoji PNGs.

Drift found:
- `review/ronin-home-local/AndroidManifest.xml` declares `versionCode="16"`, `versionName="1.15-local"`, and adds `android.permission.REQUEST_DELETE_PACKAGES`. So the repo source is 1.15, not 1.14.
- `review/ronin-home-local/README.md` line 48 says `## 1.15 (source only: the signed APK in downloads/ is still 1.14)`. The drift is known and documented there, but the top README still links "Ronin Home 1.14 source and revision notes" and "Android launcher implementation" to a tree that is now 1.15-local. The "only VIBRATE and ACCESS_NETWORK_STATE" statement is true of the APK, not of the current source manifest (which also asks for `REQUEST_DELETE_PACKAGES`).
- Not verified here: the 83 local checks were not run (no Android SDK/JDK run in this audit), and no emulator or device test was repeated. The emulator receipt content was read earlier by the parent; this audit only confirmed the file exists.

### ronin-skill-library — PARTIAL
Checked README claims against the cloned tree and `skill-catalog.json`, and ran the generator on a copy in `/tmp` (the repo was not modified).

Matches:
- Top-level dirs with `SKILL.md`: 232 (234 top-level dirs; the other two are `assets` and `intelligence`). README says 232; every skill appears exactly once in the README index; no index entry is missing a directory; no broken links; category counts (11, 17, 25, 38, 26, 15, 25, 47, 28) sum to 232 and match the listed entries.
- `skill-catalog.json`: `skillCount` 232, `recipeCount` 6, `packCount` 31, `foundation` 17, `buildOrder` 7, `orphanReferences` 0; catalog skill dirs = tree skill dirs (0 diff). Generated timestamp 2026-12-26. README's "Verified inventory (December 25, 2026)" matches the current counts.
- `skill-harvest/build-catalog.mjs` exists and runs cleanly: prints 232 skills, 6 recipes, 17 foundation, 31 packs, 7 build-order steps, "no orphan references".

Drift found:
- Tracked `skill-catalog.json` is **not** reproducible from the current skill files. Running the generator on a copy produced the same 232 dirs but 32 skill entries differ: those 32 have `description: ""` in the regenerated catalog while the tracked catalog has hand-written descriptions (for example `actionmesh-video-to-4d`, `angelo-blender-fork-agent`, `awesome-llm-apps-catalog`). Cause seen: 32 `SKILL.md` files lack a `name:` (or frontmatter) block the generator reads. README calls the file "the generated catalog" and says "the tracked skill files are the source of truth when the catalog and tree differ" — the tree agrees, but the catalog's 32 descriptions do not come from the skill files.
- GitHub repo description (metadata, not README) still says "197 tracked skills, 6 recipes and 31 composition packs"; the README and catalog say 232 skills.
- Not verified: whether each skill's instructions actually work; only counts, links and catalog generation were checked. Readme index line for e.g. `augment` describes an `augment` CLI; this audit did not test any skill.

### kingmaker-brain-library — MATCHES (sampled, with limits)
Checked README against `library.json`, `weights.json`, `bench/`, and the public GitHub releases API (11 releases).

Matches:
- README "Catalog snapshot (December 25, 2026)": `library.json` has 50 models + 6 `bigOptions` = 56, 52 devices, 6 classes (8/16/24 measured; 32/48/64 estimate), 1 application, 1 skill; 13 `pick` and 37 `option`. `updatedAt` is 2026-12-25T23:59:00Z. README Models table has 50 rows (13 pick, 37 option); "For bigger Macs" table has 6 rows = 6 bigOptions.
- Every release tag linked in the README (9 `model-*` tags) exists in the 11 releases; `weights.json` has 9 entries, each `release` exists, the `.gguf.part-NNN` asset names match the `gguf` stem, and the summed asset byte size equals `weights.size` for all 9. Each release's `model.json` `sha256` equals `weights.json` `sha256` for all 9 (fetched the small `model.json` assets).
- Muse Glimmer 1.5 is present as model `muse-glimmer-1.5` with status `option`, matching the README paragraph. Source-review skill exists at `skills/kingmaker-source-review/SKILL.md`.
- Memphis Palace: `bench/memphis-palace/colosseum-studio-96g-20261224.json` has 23 `runs`, 55 `catalog_status` entries, 6 `models`; `2026-12-24/Kingmaker-Colosseum-Scorecard.csv` has 23 data rows and `Kingmaker-Colosseum-Task-Results.csv` has 224 data rows. README's "23 terminal run records, 224 attempted cases" matches; the "222 returned outputs" and the per-model score table were not recounted in this audit.
- Schema: `jsonschema` is not installed here, so validation was manual: `library.json` has all schema `required` fields (`schema`, `devices`, `classes`, `models`) and only keys the schema declares. Not a full validator run.

Limits / not checked:
- The README's benchmark numbers (tok/s, holds GB, scores) were not re-measured; the class table and per-model "best measured" cells were only checked to exist and be consistent with catalog tags on a sample, not recomputed from `bench/*.json`.
- The README claim "Muse Glimmer 1.5 benchmark has not yet run" and "19 GB download…" were not checked.
- The app release `app-moneyprinterturbo-*` (2 tags) was not checked against README's version/commit strings.

## Files

- This report: `out/readme-audit/g3-launcher-os-library.md`.
- Cloned copies used for checks were under `out/readme-audit/repos-g3/` (public repos only); they were removed after the audit. Temporary clone/generator output was in `/tmp`.
