# Solomon Flagship Closure Notes

Date: 2026-08-02

Branch: `flagship/close-and-prune`

## Outcome

The exhaustive source-tree proof inventory now reports 337 PASS, 0 FAIL, and 52 DEFERRED across 389 declared root/server `solomon:*`, `test:*`, and aggregate proof commands. Deferrals remain explicit and are documented in `RELEASE_AUDIT.md`.

## Runtime corrections

- Closed response-routing, evidence, learned-memory, native-fetch timeout, and engine-ensemble seams exposed by the full graph.
- Fixed proof isolation for Titan media/game-world/noir and Open3D readiness.
- Restored truthful completion markers and made package-dependent suites skip explicitly when package launch is not authorized.
- Proved CodeGen with an actual local `qwen3:0.6b` generation path: 10/10 PASS, 0 FAIL, 0 SKIP.
- Kept automated voice/source proofs distinct from the still-deferred physical packaged microphone proof.
- Proved the private macOS package end to end, including task-shaped web evidence, upload context, `TESTED` CodeGen persistence, contained node execution, fabrication entry, and owner-workspace recovery.
- Deferred the heavy DimOS MCP catalog and reasoning-model preload to task activation on the 8 GB profile, preserving engine availability without starving the foreground voice/runtime loop.
- Consolidated CodeGen RNG semantic proof into one contained execution and moved program launch after validation.

## Proof system

- Added an exhaustive declared proof matrix with per-command isolated runtime roots, timeouts, redaction, exact PASS/FAIL/DEFERRED classification, and a machine-readable local ledger.
- Corrected the classifier so `0 SKIPPED (UNVERIFIED)` is PASS rather than DEFERRED.
- Server aggregate result: 87 PASS, 5 SKIP, 0 FAIL.

## Safe pruning

Removed:

- `app:@babylonjs/loaders`
- `app:@babylonjs/serializers`
- `server:@microsoft/recognizers-text-suite`

No source files were deleted. Knip and ts-prune findings were not treated as deletion authority because their default entry graphs do not model the repository's package-script, fixture, runtime-import, and cross-tsconfig topology.

## Distribution

The private ad-hoc-signed macOS package was built and passed its real packaged smoke. No Cloudflare deploy, release promotion, notarized distribution, or public artifact upload occurred. `ronininc.org` is live but stale according to read-only inspection; deployment remains an explicit operator action after the correct site source is available.

## Release recommendation

GO for the final private physical-voice test. HOLD for public release.
