# G2 audit: Scripture Armor and security tools — code vs README (2026-12-27)

Read-only audit. No repo was changed. Public repos were cloned at `main` into `/tmp/audit` and inspected. Private repos could not be read: this subagent had no GitHub integration tool and no credentials (`git clone` failed with "could not read Username"), so their verdict is **UNREADABLE** (not "no mismatch").

| Repo | Visibility | HEAD (default branch) | Verdict |
|---|---|---|---|
| `scripture-armor` | public | `373df8e` | PARTIAL |
| `scripture-armor-testing` | private | — | UNREADABLE |
| `black-hat-quantum` | public | `7d4700e` | PARTIAL |
| `armor-ad-assets` | private | — | UNREADABLE |
| `armor-link-test` | private | — | UNREADABLE |
| `armor-webtest-fixtures` | public | `1e2e185` | MATCHES |
| `colosseum-model-integrity` | public | `3616f9f` | MATCHES (tests pass) |
| `colosseum-model-merge` | public | `adfe902` | MATCHES by code review; tests not run |
| `studio-operations` | private | — | UNREADABLE |
| `codex-file-preservation` | private | — | UNREADABLE |
| `sales-kb` | private | — | UNREADABLE |
| `heads-or-tails-render-test` | private | — | UNREADABLE |
| `ronin-voice-stream` | private | — | UNREADABLE |
| `ronin-media` | private | — | UNREADABLE |

## scripture-armor — PARTIAL

README (67 KB) describes: a `scripture-armor/` desktop product (owner panel, scanner box, macOS/Linux/Windows installers), top-level CLI tools and `vaultd` daemon, `lib/`, `android/companion/`, `docs/`, and a v4 post-quantum package format.

What matches:
- Repo map matches the tree: `scripture-armor/` (with `linux/install-armor.sh`, `windows/install-armor.ps1`, 111 `test/*.test.mjs`), top-level `armor.mjs`, `vaultd.mjs`, `airlock.mjs`, `cell.mjs`, `approx 10+` CLI modules, `android/companion/`, `docs/` (incl. 28 screenshots). All 33 local README links/images exist.
- README "The 274 tools" matches `scripture-armor/tool-registry.json` (`tools: 274`; table 269+3+1+1=274); `scripture-armor/probe-policy.mjs` and `scripture-armor/tools/ronin/scanner-box/ARCHITECTURE.md` exist.
- README "always-on `vaultd` LaunchDaemon by default" matches `mac/install-armor.sh` (default `daemon`, `--user-agent`, `--no-daemon`).
- README license table: top level PolyForm Noncommercial 1.0.0 + AI Exclusion Rider (`LICENSE`, `AI-EXCLUSION.md` exist); `scripture-armor/` has its own `LICENSE`. README openly says the licence files still describe the old paid membership.

Mismatches found:
1. **Root `package.json` version is stale: `1.1.1`.** Nested `scripture-armor/package.json` is `1.4.3`; HEAD commit is "Bump version to 1.4.3 and add release notes (#83)"; the README says copies older than 1.3.0 need a manual update. Root CLI tools therefore carry version 1.1.1 while the README describes the current product.
2. **Root `package.json` `files` list omits top-level tools the README documents.** `vaultd.mjs` (README documents `node vaultd.mjs serve|approve|recovery|pending|...` and the always-on daemon), `airlock.mjs`, and `cell.mjs` exist at top level but are not in `files`. A package/publish from the root would leave out the daemon the README's Repo-mode and Daemon sections depend on. (No README install instruction via npm was seen, so impact is packaging-level.)
3. **README "newest release ... signed and notarized" vs releases.** GitHub `releases/latest` is `v1.4.2` (asset `Scripture-Armor-1.4.2.dmg`, 2026-12-26T10:26:06Z). There is no `v1.4.3` tag/release although HEAD bumps to 1.4.3. Signature/notarization of the DMG was not checked (not verifiable from the clone).
4. **Undocumented repo content:** a large `.claude/skills/` marketing skill pack (ads, seo, etc., with `MARKETINGSKILLS-LICENSE`) is committed at repo root and is not in the README's "What's in this repository" table. Not a functional claim, but the README's inventory is incomplete.

Not verified (sampled, not read in full): "13 known failing desktop tests on Linux" (tests not run here), the permissions-audit claims, the update-check code, and "no third-party hacking tool is run or included".

## black-hat-quantum — PARTIAL

README (34 KB) describes "all 267 registry entries ... 175 of 270 entries in place", one wing per registry category, a room per tool with its files and `PROVENANCE.md`, `app/BOOTSTRAP.md`, and `tool-registry.json` as the palace map.

What matches:
- `tool-registry.json` has 267 entries; `VERSION` = `package.json` = `1.2.0`; `app/BOOTSTRAP.md` exists; `bin/blackhat.mjs` and `driver/` exist; `driver/test_driver.py` passes ("RESULT: ALL PASS").
- All 171 room dirs that exist under `colosseum-*` have a `PROVENANCE.md` (171/171). README per-entry statuses sum exactly to the headline counts (153 HOUSED, 95 PENDING, 13 DEFERRED, 4 ALREADY, 2 OBTAIN-PENDING, 2 SOURCED, 1 NO-SOURCE = 270).

Mismatches found:
1. **93 of the 270 README room links point to directories that do not exist.** All 93 are marked `PENDING` (expected: not in place). But three whole wings — `colosseum-l`, `colosseum-p`, `colosseum-r` — have no directory at all in the repo, and README still presents them as wings. That contradicts "every tool sits in its own room with its files and a PROVENANCE.md card" unless read as "every housed tool".
2. **"175 of 270 entries in place" does not equal the tree.** 177 room directories exist on disk; the two extra are entries marked `PENDING` that have a directory: `colosseum-i/colosseum-i-007-chainbreaker/` and `colosseum-i/colosseum-i-010-hackbrowserdata/`. No non-PENDING entry is missing its directory.
3. **README lists 3 companion entries that are not in `tool-registry.json`:** `extra-amicontained`, `extra-openkritt`, `extra-trrespass` (registry has 267, README lists 270).
4. **`driver/test_harness.py` fails 2 of its checks:** `search finds tool` and `list deferred routed` ("FAILURES: [...]"). `package.json` `test` runs that file, so the repo's own test command fails at this commit.

Not verified: the bootstrap claims (Open JEV routes, Ollama, browser over Headscale) and whether each housed room's files match its PROVENANCE card (sampled only).

## armor-webtest-fixtures — MATCHES

README says: `bad.html?run=1` loads `bad.js` from a third-party host, which sends data to a third host, injects `stage2.js`, submits a form off-site, and reaches for the local network; `clean.html` loads one same-host script and does nothing else; bad page inert without `?run=1`; AI-exclusion rider present.
Code matches exactly: `bad.html` loads `bad.js` from `cdn.jsdelivr.net`; `bad.js` returns unless `run=1`, then `sendBeacon` to `httpbin.org`, injects `stage2.js`, posts a form to `example.com`, and fetches `http://192.168.1.1/`; `clean.html` loads `clean.js` only; `AI-EXCLUSION.md` and PolyForm `LICENSE` exist and are linked. Static check only (no browser run).

## colosseum-model-integrity — MATCHES (tests run)

README: offline, dependency-free verifier; pins the manifest by its own SHA-256; flat `.safetensors`/`.gguf` names; static safetensors checks and GGUF prefix checks; no download, no pickle/archive.
Code: Python stdlib only (`argparse, hashlib, hmac, json, os, re, stat, struct, sys`), no network/pickle/archive imports; `MAX_FILES`, symlink refusal, unchanged-file stamp checks, strict JSON (no duplicate keys), manifest pin check, GGUF prefix-only label, safetensors header/ranges. Ran `python3 test_colosseum_integrity.py`: **14 tests OK** (README's `python3 -m unittest -v` discovers this file). README's Version 0.1.0 Apache-2.0 note: LICENSE is Apache-2.0.

## colosseum-model-merge — MATCHES by code review; tests not run

README: blend two hash-verified SafeTensors; `0.75×left + 0.25×right` with float64 intermediates returned in original float dtype; requires `--left-sha256`, `--right-sha256`, `--right-fraction`, `--compatible-lineage-confirmed`; never overwrites output; links output into place after reopen; receipt fields; 256 MiB/file, F16/F32/F64 only; `colosseum-compare` checks schema/classification/hashes/case IDs and reports pass counts + median; licence: individuals free, companies paid; `SECURITY.md` exists.
Code review matches: flags present; `(1 - right_fraction) * x + right_fraction * y` in `np.float64` then cast back; refuses existing output (`output.exists() or output.is_symlink()`); `os.link(result, output, follow_symlinks=False)` after reopen; receipt has `right_fraction`, both input hashes, `output_sha256`; compare rejects classification/hash/case-id mismatch and computes `sum(passed)` + `statistics.median`; LICENSE and pyproject licence id match the README statement.
Tests **not run**: this sandbox has no `numpy`/`safetensors` (and no `pytest`); `python3 -m unittest discover -s tests` fails at `import numpy`. README's test command was not executed.

## Private repos — UNREADABLE in this subagent

`scripture-armor-testing`, `armor-ad-assets`, `armor-link-test`, `studio-operations`, `codex-file-preservation`, `sales-kb`, `heads-or-tails-render-test`, `ronin-voice-stream`, `ronin-media`: no README, tree, or code could be read here. The main agent must audit these with the GitHub integration tools.

## Method limits

Public repos were shallow-cloned (default branch `main`) and inspected locally; file-level claims were sampled by grep/scripts, not read line by line. Only `colosseum-model-integrity` tests and the two BHQ `driver` tests were executed.
