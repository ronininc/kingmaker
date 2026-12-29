# Studio acceptance runbook (run by a cloud agent on the owner's Studio)

This runbook tells a cloud agent on the owner's Mac Studio what to run, at one pinned commit, and what to send back. It is an **acceptance run at a candidate commit**, not a release. It does not publish, deploy, sign, approve or change the installed app. See the evidence standard in the [README](../README.md#evidence-verification-and-release-doctrine).

**Pinned commit:** `8dabbbda8bfe60da74e59f24cf0798a56b418097` (`main` on 2026-12-27T01:43:27Z, "Document evidence and release qualification standards (#77)").
Source version at this commit: **4.6.4, unreleased** (see [CURRENT-VERSION.md](CURRENT-VERSION.md)).

Do not use a branch name. `main` moves. At the time this runbook was written, `main` had already moved to `ad83743dfcd672e941455d487bcbb2fa7a26ede3` (PR #76). This runbook covers the pinned commit only. If `main` is ahead, say so in the report and stop.

## 1. What the owner must confirm first

- A **quiet window** on the local Ollama endpoint (`http://127.0.0.1:11434`): no resident model, no other agent or app using it. The script only checks; the owner reserves the window. Do not stop other clients.
- The **installed candidate** is at `/Applications/Kingmaker.app` and is the build to check. The script reads its version and runs `codesign --verify --deep --strict` on it. It does not install or replace it.
- Authentication for `git clone` of the private repo already exists on the Studio (for example `gh auth` or a credential helper). If it does not, stop and report. Never write a token into a file, a command, a receipt or the report. Keys belong in the project Secrets, not here.
- Node.js 24.22.1 or newer, `git`, `defaults` and `codesign` are present.

## 2. Exact commands

Run these from a shell on the Studio. The first block sets up the pinned checkout.

```sh
set -euo pipefail
PIN=8dabbbda8bfe60da74e59f24cf0798a56b418097
mkdir -p "$HOME/kingmaker-studio" && cd "$HOME/kingmaker-studio"
# If the checkout already exists, skip clone and just fetch below.
git clone https://github.com/ronininc/kingmaker.git kingmaker 2>/dev/null || true
cd kingmaker
git fetch origin "$PIN"
git checkout --detach "$PIN"
test "$(git rev-parse HEAD)" = "$PIN" && echo "PIN OK"
git status --porcelain --untracked-files=no    # must print nothing
node -v                                         # must be v24.22.1 or newer
```

Then run the acceptance script. It refuses to start if the commit, tree, platform, Node or free disk (20 GiB) is wrong.

```sh
OUT="$HOME/kingmaker-studio-receipts/$(date -u +%Y%m%dT%H%M%SZ)"
node scripts/studio-acceptance.mjs --out "$OUT" \
  --installed /Applications/Kingmaker.app
echo "exit=$?"
cat "$OUT/manifest.json" | head -40
```

Optional flags, only when the owner asked for them:

- `--run-soak --soak-config "$HOME/kingmaker-studio/soak-config.json"` runs `scripts/soak-work.mjs --run` after the quiet-window check passes. The soak is expected to fail the strict baseline comparison on Studio hardware unless chip, RAM, models, context and Ollama version all match `catalog/bench/m5-pro-24gb.json`. A baseline mismatch is a named failure, not a defect of this run.
- `--job-smoke` sends one propose-only job with `kingmaker job ... --json` after the quiet-window check passes.
- `--quick` skips `npm test`. A quick run is **not** acceptance; the manifest verdict is `fail`.
- `--allow-other-platform` is for a dry run outside the Studio only. It is never acceptance.

### Commands the script runs (in order)

Use these by hand only to diagnose a step that failed. The script already records each one.

| # | Step id | Command (working dir: repo root) |
|---|---|---|
| 1 | `preflight` | `git rev-parse HEAD`; `git status --porcelain --untracked-files=no`; `node -v`; `sw_vers`; `sysctl -n hw.memsize`; free disk on the repo volume |
| 2 | `version` | `./bin/kingmaker version` (must print `4.6.4`) |
| 3 | `focused-tests` | `node --test test/current-version.test.mjs test/portable-installers.test.mjs test/portable-entrypoints.test.mjs` |
| 4 | `build-payload` | `node scripts/build-payload.mjs --out <receipts>/work/payload` |
| 5 | `portable-installers` | `node scripts/build-portable-installers.mjs --payload <receipts>/work/payload/kingmaker-payload.tar --out <receipts>/artifacts --version 4.6.4` |
| 6 | `portable-native-platform-proof` | `node test/portable-native-platform.proof.mjs` |
| 7 | `full-suite` | `npm test` (skipped with `--quick`) |
| 8 | `doctor` | `./bin/kingmaker doctor` (evidence only; ✗ rows do not fail the run) |
| 9 | `installed-app` | `defaults read /Applications/Kingmaker.app/Contents/Info CFBundleShortVersionString`; `codesign --verify --deep --strict --verbose=2 /Applications/Kingmaker.app`; `codesign -dv --verbose=2 /Applications/Kingmaker.app` |
| 10 | `soak-guard` | read-only `GET http://127.0.0.1:11434/api/ps` |
| 11 | `soak-work` | only with `--run-soak --soak-config <file>` and a quiet endpoint: `node scripts/soak-work.mjs --config <file> --run --baseline catalog/bench/m5-pro-24gb.json --json <receipts>/soak-work-report.json` |
| 12 | `job-smoke` | only with `--job-smoke` and a quiet endpoint: `kingmaker job "write one sentence about a taco truck in Phoenix" --conversation studio-acceptance --json` |

## 3. Receipts the agent must return

All files are under the receipts folder (`$OUT`). Every step has raw logs in `logs/` and an entry in `manifest.json`.

**Required for a pass (the manifest verdict is `pass` only when all of these are `pass`):**

1. `manifest.json` — index, schema `kingmaker.studio-acceptance/1`, run id, pinned commit, options, `verdict`, `failures`, and every receipt entry with its status.
2. `host.json` — platform, arch, macOS version, Node version, RAM bytes, free disk bytes, `git` HEAD, `headMatchesPin`, tracked changes, untracked files, package version.
3. `preflight` receipt — commit equals the pin, tracked tree clean, Node 24+, 20 GiB free, macOS arm64 (unless a flagged dry run).
4. `version` receipt — `./bin/kingmaker version` printed the version in `package.json`.
5. `focused-tests` receipt — exit code 0 from the three focused test files.
6. `build-payload` receipt — exit code 0, payload tar path, byte size and SHA-256.
7. `portable-installers` receipt — exit code 0, and for each file in `artifacts/`: byte size and SHA-256 (`portable-artifacts.json`, the Linux x64 `.tar.gz`, the Windows x64 `.zip`).
8. `portable-native-platform-proof` receipt — exit code 0: the native installer ran on this host, the installed CLI reported the version, and payload tamper was rejected.
9. `full-suite` receipt — exit code 0 from `npm test`, with the raw output. A `skipped` receipt (`--quick`) cannot count as a pass.
10. `installed-app` receipt — installed version (must equal `4.6.4`), strict `codesign` verify exit code 0, `codesign -dv` output, and the raw logs. A missing app is `blocked`, not a pass.

**Context receipts (returned, not pass gates):**

11. `doctor` receipt — count of ✓ rows, list of ✗ rows with their fix hints, exit code and raw output. Expect ✗ rows for pieces a cloud session cannot grant (for example Hands permissions or a browser connector). Do not edit settings to clear them.
12. `soak-guard` receipt — whether `127.0.0.1:11434/api/ps` was quiet, busy or unreachable, and the resident model names if any. `blocked` means no soak and no job smoke ran.

**Conditional receipts (gate the run when the matching flag was used):**

13. `soak-work` receipt plus `soak-work-report.json` — with `--run-soak`. Report `status`, `result.ok`, `result.failures`, `baseline`, and the raw report.
14. `job-smoke` receipt — with `--job-smoke`. Report job `id`, `state`, `textSha256`, `barLog` byte range and answer line count. Propose-only: the job must not approve, send, spend or install anything.

**Hand-back:** pack the receipts folder and give its SHA-256. Keep `work/` locally only if the transfer size is limited; say that you left it out, and keep the payload hash in the manifest.

```sh
RUN="$(basename "$OUT")"
tar -czf "$HOME/kingmaker-studio/$RUN.tar.gz" -C "$HOME/kingmaker-studio-receipts" "$RUN"
shasum -a 256 "$HOME/kingmaker-studio/$RUN.tar.gz"
```

Also send this short text summary: run id, pinned commit, host platform/arch/macOS/Node, verdict, list of failed or blocked step ids, installed app version, and the SHA-256 of each built artifact. Never include keys, tokens, enrollment codes, passwords or private log contents.

## 4. Pass rules

- The run is a **pass** only when `manifest.json` has `verdict: "pass"` and `hostMatchesPin` is true.
- `blocked`, `skipped` and `fail` are not passes. `doctor` is evidence and never changes the verdict.
- One flagged dry run (`--allow-other-platform`) or `--quick` run is never acceptance. Say so in the summary.
- A pass proves only what the receipts name: at this commit, this host, these exact artifact hashes. It is not proof of a release, of a clean-Mac customer install, or of Windows/Linux runtime on real hardware. See [PLATFORM-SUPPORT.md](PLATFORM-SUPPORT.md) and [PORTABLE-PLATFORM-REVIEW.md](verification/PORTABLE-PLATFORM-REVIEW.md) for those boundaries.
- If a step fails, keep the failing case and its log. Do not rerun to hide it, do not weaken a check, and do not change the repo or the installed app. Report the failure as observed.

## 5. What this run never does

- It never merges, pushes, tags, publishes or deploys anything. R2, `latest.json` and releases are the owner's.
- It never installs, replaces or signs the installed app; it reads it only.
- It never pulls or downloads models, corpora or packages. It uses only files in the pinned checkout and loopback HTTP to Ollama.
- It never approves or cancels a Kingmaker action. The job smoke is propose-only.
- It never writes secrets to files, commands, logs or receipts.
