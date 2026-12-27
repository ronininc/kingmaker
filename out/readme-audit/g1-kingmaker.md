# README-vs-code audit — group G1 (Kingmaker core and twins)

Date: 2026-12-27. Read-only audit. No repo files were edited, committed or pushed.

## Access note (important)

This subagent has no GitHub integration tool and no GitHub token in the environment. Unauthenticated `api.github.com` works for the public repo `ronininc/kingmaker` only. Every other G1 repo is private, and unauthenticated requests return HTTP 404:

`kingmaker-private`, `kingmaker-tools`, `Kingmaker-PIxel-Os`, `kingmaker-twin-anime`, `kingmaker-twin-lychee`, `kingmaker-twin-rembg`, `kingmaker-twin-tesseract`, `kingmaker-twin-typst`, `kingmaker-whisper-twin`, `kingmaker-voice-runtime`, `weights`, `kingmaker-os` (archived).

So only `kingmaker` was actually audited. The 12 private repos need the main agent's GitHub tools.

## Verdict table

| Repo | Verdict | Basis |
|---|---|---|
| kingmaker | **PARTIAL** | Local checkout at `8dabbbda8bfe60da74e59f24cf0798a56b418097` (README unchanged by the uncommitted catalog trim in the working tree). Most CLI/feature claims match the code. The README's install-flow section does not match `installer/engine.sh`. |
| kingmaker-private | UNCLEAR — not checked | Private repo, no access from this subagent (404). |
| kingmaker-tools | UNCLEAR — not checked | Private repo, no access (404). |
| Kingmaker-PIxel-Os | UNCLEAR — not checked | Private repo, no access. |
| kingmaker-twin-anime | UNCLEAR — not checked | Private repo, no access. |
| kingmaker-twin-lychee | UNCLEAR — not checked | Private repo, no access. |
| kingmaker-twin-rembg | UNCLEAR — not checked | Private repo, no access. |
| kingmaker-twin-tesseract | UNCLEAR — not checked | Private repo, no access. |
| kingmaker-twin-typst | UNCLEAR — not checked | Private repo, no access. |
| kingmaker-whisper-twin | UNCLEAR — not checked | Private repo, no access. |
| kingmaker-voice-runtime | UNCLEAR — not checked | Private repo, no default branch, no access. |
| weights | UNCLEAR — not checked | Private repo, no access. |
| kingmaker-os | UNCLEAR — not checked | Archived private repo, no access. |

## kingmaker — what the README claims and what the code shows

Method: sampled the README (all 520 lines), the local tree, `lib/cli.mjs`, `installer/engine.sh`, `app/Kingmaker.swift`, `scripts/build-installer.sh`, `scripts/build-app.sh`, and two focused test files. This was sampling, not a full read of every file or the full test suite.

### Claims that match the code

| README claim | Evidence in code |
|---|---|
| Source version 4.6.4; last published release 4.6.3 | `package.json` = 4.6.4; GitHub public API `releases/latest` = `v4.6.3`, published 2026-12-12; `docs/CURRENT-VERSION.md` agrees; `test/current-version.test.mjs` passed. |
| CLI has no window; engine source is not in this repo; a checkout borrows an installed `Kingmaker.app` runtime | No `desktop/` or `engine/` directory in the repo. `lib/paths.mjs` resolves `bundle`, `fork` (imported engine source beside the checkout), or `borrowed-app` (default `/Applications/Kingmaker.app`). `install.sh` checks the same runtime and links `~/.local/bin/kingmaker` and `sol-ghost` (lines 39-47). |
| App can run as a normal window (Dock icon) or the old menu-bar-only mode via `km.windowMode` | `app/Kingmaker.swift:6610-6642` (`kingmakerWindowMode()`, default `window`, `setActivationPolicy(.regular)` vs `.accessory`); `app/Info.plist:20` `LSUIElement=false`; `scripts/build-app.sh` header says the thin app is a normal-window app by default. |
| Wake word: 1 to 3 words, letters only, cemented at install | `lib/install-config.mjs:22,34-37` (`WAKE_WORD_RULE`); `installer/KingmakerInstaller.swift:118,130`. |
| `kingmaker background enable` uses `SMAppService` as a Login Item | `app/Kingmaker.swift:5666,6206,6555-6570`. |
| Commands listed in the README exist | `./bin/kingmaker help` lists start, voice, enroll, say, job, wake, background, key, mcp, status, stop, settings, chrome, doctor, scan, tools, craft, background, fabricate, twin, meeting join, markets. `lib/cli.mjs` dispatch has `enroll` (3811), `job` (3814), `meeting join` (3856), `library` (3880), `render` (3933), `fix` (3934), `brain` (3945), `craft` (3970), `markets` (3977), `scan` (3988), `addons` (4003). `lib/cli.mjs:3719` shows `library list / apply bliterate / search / read / ask / chat / serve / mcp / connect`. |
| MCP server can only propose; no approve tool | Tool names in `lib/mcp.mjs`: `artcraft_request`, `artcraft_status`, `device_capabilities`, `kingmaker`, `kingmaker_build`, `kingmaker_cancel`, `kingmaker_fabricate`, `kingmaker_merchant_dryrun`, `kingmaker_pending`, `kingmaker_research`, `kingmaker_status`, `kingmaker_turn`, `kingmaker_twins`, `rd_floor`. No approve/confirm tool; tool descriptions say "cannot approve". |
| 100+ built-in skills, including `rea`, `cli-anything`, `trading-agents` | `core/skills/` has 108 entries; `rea`, `cli-anything`, `trading-agents` are present. |
| Seven ArtCraft apps with pinned commits | `lib/artcraft.mjs:39-45`: photocraft, vectorcraft, filmcraft, lightcraft, effectcraft, printcraft (repo `storytold/pdfcraft`), designcraft, each with commit + version. `kingmaker doctor` calls `craftDoctorLines` (`lib/cli.mjs:3682`). |
| ChatGPT/Codex interaction lease | `lib/voice.mjs:662,696` `runVoiceCommandUnderInteractionLease` with `interactionOwner`/`onSuppressed`. |
| Evidence opening can be turned off with `SOL_GHOST_OPEN_EVIDENCE=0` | `lib/voice.mjs`/`lib/session.mjs:226`, `lib/cli.mjs:3072-3076,3279`. |
| Own data folder `~/Library/Application Support/sol-ghost/runtime`, separate from the window app | `lib/paths.mjs:14-17` header and runtime resolution. |
| `kingmaker-solomon` / paid add-ons checks, vault, fleet, weight hunter, hands adapter exist as modules | Files present: `lib/addons.mjs`, `lib/addon-core.mjs`, `lib/addon-entitlement.mjs`, `lib/weight-hunter*.mjs`, `lib/fleet-*.mjs`, `lib/brain-library-fleet-*.mjs`, `lib/armor-*.mjs`, `lib/bliterate.mjs`, `lib/bug-loop.mjs`, `lib/bug-cli.mjs`, `lib/render-cli.mjs`. Doctor reads Peekaboo permissions (`lib/cli.mjs` `peekabooInfo`/`peekabooPermissions`). |

Focused tests run: `node --test test/command-list.test.mjs test/current-version.test.mjs` → 5 pass, 1 skipped (a Swift-only test skipped because no Swift here), 0 fail.

### Mismatches and tensions found

1. **Installer does not download models or the knowledge library — the README says it does.**
   - README "Install the published 4.6.3 release", steps 4 and 6: the installer downloads "the abliterated models Kingmaker runs (`lib/profile.mjs`)" with pinned digests, and "The knowledge library: every confirmed corpus in the engine's bootstrap (about 17 GB), into a staging folder", moved into place at step 7.
   - `installer/engine.sh` (same repo, at this commit) says:
     - header lines 12-21: step 4 "inventory existing model digests (no weight downloads)"; step 5 "inventory existing corpora and receipts in place; no bootstrap or corpus downloads"; 7 phases, not 8 steps.
     - lines 766-795: phase "Checking available models (no downloads)" writes `model-availability.json` with `"downloadPolicy":"disabled"` and notes "Model downloads are disabled during installation, including with live tools."
     - line 378: "Existing corpora are inventoried later; no corpus bytes enter installation sizing."
   - Verdict: README install section and `installer/engine.sh` describe two different installers. The README also contradicts `docs/SYSTEM-REQUIREMENTS.md` §6 ("`installer/engine.sh` is everything-or-nothing... it always pulls the models, the 17 GB library and SearXNG"), which disagrees with the script too. Someone must pick which design is true; the code as shipped does no model or corpus downloads.

2. **Installer notarization: README, docs and build script disagree.**
   - README "Known gaps": "The installer DMG is Developer ID signed, notarized and stapled."
   - `docs/SYSTEM-REQUIREMENTS.md` §2.5: "Kingmaker.app and Kingmaker Installer are self-signed or ad-hoc signed and **not notarized**"; "Still the owner's: an Apple Developer ID (signing and notarization)".
   - `scripts/build-installer.sh:14-19,152-162`: notarization only runs when `KINGMAKER_SIGN_IDENTITY` and `KINGMAKER_NOTARY_PROFILE` are set; otherwise it prints "NOT notarized". So notarization is possible in code but not proven by the repo; the README states it as done.
   - Not verifiable here (no DMG/credentials in this audit).

3. **"Connection rule" says docking machinery is being removed, but a CRM "master key" phrase remains in the console help.**
   - README "The connection rule": old docking machinery (enroll pairs, master tokens, hash-matching) "is being removed wherever it remains".
   - `lib/cli.mjs:1701,2775`: console help still says ":key <provider> (:key ronin-crm takes the one CRM master key)". Also `installer/engine.sh:409-415` still writes the install certificate into a Keychain item read by the Ronin Launcher (`com.ronininc.ronin-launcher`), and lines 644-654 still stage a pinned Launcher when a release manifest carries one.
   - This is a soft claim ("being removed"), so not a hard mismatch, but old wording and the Launcher hand-off code are still present. README elsewhere says "4.6.3 and older still install the Ronin Launcher... from the next release Kingmaker stands alone", which fits the optional Launcher pin in `engine.sh`.

4. **Minor README internal tension (not a code mismatch):** "Kingmaker runs its engine with no window..." followed later by "## The app — When Kingmaker opens, it runs as a normal app window". The code supports both (§"The app" is correct; the no-window text refers to the engine/headless mode).

5. **Not checked deeply (sampled only):** the abstract design terms Seeker, Oracle, Core Loop, Metering, Weight Hunter proof, Fleet behaviour, Vault, REA, Creation Seal; Linux/Windows candidates; the 23 knowledge corpora / 18 GB figure; soaks; macOS-only behaviour that cannot run in this Linux sandbox. The README's own "Known gaps" and `docs/PLATFORM-SUPPORT.md` say some of these are unverified candidate or historical claims.

## What the main agent should do next for G1

- Re-run this audit for the 12 private repos with the GitHub integration tools (read README + tree + key files). This subagent could not reach them.
- For `kingmaker`, decide which installer design is intended (downloads models+corpora vs inventory only) and fix either README or `installer/engine.sh` + `docs/SYSTEM-REQUIREMENTS.md`.
- Check the notarization claim against the actual published DMG before keeping the README sentence.
