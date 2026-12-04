# Solomon Flagship Release Audit

Date: 2026-08-02 (America/Phoenix)

Branch: `flagship/close-and-prune`

## Verdict

```text
Declared root/server solomon:*, test:*, and aggregate proof commands: 389
PASS: 337
FAIL: 0
DEFERRED: 52
Source-tree flagship blockers: 0 failed proofs
Private macOS packaged runtime: PASS (focused closure supplement)
Physical voice acceptance: DEFERRED
Public release: HOLD
```

The exhaustive ledger was produced by `npm run solomon:declared-proof-matrix` from real command exits and captured output. The local machine-readable result is `.test-runtime/proofs/declared-proof-matrix.json`. `DEFERRED` is never promoted to PASS.

The server aggregate completed with `87 passed, 5 skipped, 0 failed | 92 suites`. Because five packaged/runtime suites were skipped, `server:test:all` is classified DEFERRED even though it exited zero.

## August 2 focused closure supplement

- Private macOS packaged smoke: PASS from real command exit. The app completed first-run setup, uploaded-context reasoning, governed online evidence, CodeGen `TESTED` persistence, node-pack containment, fabrication entry, logout, and owner-workspace recovery.
- `launch:test`: PASS, 31/31, after its stale expectation for the retired voice settings gate was corrected to the default-on/current-consent contract.
- CodeGen flagship functional proof: PASS, including the single-process 32-sample cryptographic RNG semantic proof.
- Node system: PASS, 21/21.
- Physical microphone wake, sustained two-way conversation, mute/unmute, and barge-in: still DEFERRED until the operator performs the final hardware test.

These focused results do not rewrite the August 1 declared-matrix counts. They supersede `root:solomon:smoke:packaged` as a current blocker, but other historical deferrals remain deferred until their own commands run in the required environment.

## Verified source-tree results

- App strict production build: PASS.
- Desktop asset build: PASS.
- Server TypeScript build: PASS.
- August 2 required source gates: PASS; optional packaged launch gates remain DEFERRED.
- CodeGen: PASS, 10/10, including actual local `qwen3:0.6b` generation with 0 unverified skips.
- Local voice sidecar: PASS for installed/probed lanes and bounded transcription. This is not a packaged physical-microphone claim.
- Open3D augmentation, game-world generation, Titan media production, and Titan noir qualification: PASS in isolated matrix roots.
- Package dependency audit after pruning: root, app, and server installs/builds/proofs remain green.

## Exact deferred commands

### Long-running, mutating, or service bootstrap

- `root:solomon:worker`
- `root:solomon:openaleph:bootstrap`
- `root:solomon:upstream-graph-intake`
- `root:solomon:electron-repair`
- `root:solomon:build-voice-runtime`
- `root:solomon:bootstrap-foundation`
- `root:solomon:stage-browser-runtime`

### Physical operator, hardware, identity, or production target required

- `root:solomon:microphone:live-proof`
- `root:solomon:voice-hardware-qa`
- `root:solomon:manual-capture-smoke-proof`
- `root:solomon:recovery:production-drill`
- `root:test:google-workspace-live-readonly`
- `root:test:codegen-agent-comparison`

### Packaged or installed application launch required

- `root:solomon:customer-zero-proof`
- `root:test:installed-parity`
- `root:solomon:readiness`
- `root:solomon:smoke:packaged`
- `root:solomon:packaged-health-proof`
- `root:solomon:pilot:qualify`
- `root:solomon:pilot:launch`
- `root:solomon:pilot`
- `root:solomon:validate:clean-install`
- `root:solomon:validate:internet-proof`
- `root:solomon:live-internet-validation`
- `root:solomon:internet-proof`
- `root:solomon:online-validation-proof`
- `root:solomon:ui-visual-qa`
- `root:solomon:final-release-report`
- `root:solomon:deployment-runtime-proof`
- `root:solomon:customer-runtime-proof`
- `root:solomon:readiness:controlled-validation`
- `root:test:internet-synthesis`
- `root:solomon:interface-screenshot-gallery`
- `root:solomon:shell-screenshots`

### Soak, shortcut, platform, package, release, or deploy environment required

- `root:test:build-determinism`
- `root:solomon:doctor`
- `root:solomon:shortcut-verification`
- `root:solomon:soak-proof`
- `root:solomon:governance-soak`
- `root:solomon:promote-release`
- `root:solomon:release:build`
- `root:solomon:release:upload-win`
- `root:solomon:release:verify-win`
- `root:solomon:release:cloudflare`
- `root:solomon:release:cloudflare:validate`
- `root:solomon:release:full`

### Aggregate or recursive entries that contain deferrals

- `root:solomon:aug2-flagship-gate-runner` — 0 failed, 4 packaged gates deferred.
- `root:solomon:tomorrow-deployment-gate` — source gates passed; 3 packaged gates deferred.
- `root:solomon:declared-proof-matrix` — intentionally does not execute itself recursively.
- `server:test:all` — 87 passed, 5 skipped, 0 failed.

## Prune audit

`knip`, `ts-prune`, and `depcheck` were executed. Knip and ts-prune report hundreds of false-positive candidates because this repository has dynamic package scripts, generated/fixture trees, cross-tsconfig test entrypoints, and runtime imports that their default entry graphs do not understand. No file was deleted on that evidence.

Dependencies removed and proven unnecessary:

- `app:@babylonjs/loaders`
- `app:@babylonjs/serializers`
- `server:@microsoft/recognizers-text-suite`

Deleted source files: none.

## Cloudflare read-only audit

`https://ronininc.org` returned HTTP 200 through Cloudflare, but the visible product framing is stale and still presents Solomon primarily as a governed decision/execution product with Titan as a creative-production lane. The current site source/project is not present in this repository. No deploy or cache purge was performed. A deployment requires the correct site source plus explicit operator approval.

## Remaining acceptance work

1. Physical microphone session: custom wake, full turn, mute/unmute, and barge-in.
2. Current macOS/Windows release artifacts and platform-specific install proofs.
3. Live connector/identity proofs where credentials are required.
4. Production recovery drill and bounded soak run.
5. Cloudflare source correction, preview validation, and separately approved deploy.

Release recommendation: source-tree and private macOS packaged-runtime closure are green. Physical voice and public release remain on hold until their distinct evidence exists.
