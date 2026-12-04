# Solomon Launch Testing

Architecture is frozen for launch testing. New work should stabilize the existing Runtime Orchestrator, Reality Construction, Adaptive Perception, Digital Twin Runtime, Verification Runtime, Live Workspace, Governed Execution, Connector Runtime, Policy Runtime, Evidence Runtime, Capacity, Repair, Executive Command, Acquisition, Operational Objects, and persistent audit/workspace state.

## Launch command

```bash
npm run launch:test
```

This runs the server build, app build, runtime regression suite, launch route hardening, persistence/recovery checks, workspace launch QA, end-to-end launch smoke, launch health report generation, and `git diff --check`.

## Expected artifacts

These are **untracked outputs**, gitignored (`artifacts/launch/*.json`, `artifacts/evidence-dashboard/`).
They are regenerated on every run and never committed, so `git status --porcelain` stays clean after
`npm run launch:test`:

- `artifacts/launch/launch-health-report.json`
- `artifacts/launch/workspace-launch-qa.json`
- `artifacts/evidence-dashboard/*` (written by the visual QA tests)

Requires Node 22.13 or newer (24 LTS recommended) and installed dependencies (`npm run setup`).

## Staged commit summary

1. Launch audit + compatibility cleanup: documents retained compatibility paths and launch invariants.
2. Route hardening: validates voice/chat production flows use Runtime Orchestrator and connector execution requires policy.
3. Persistence + recovery hardening: validates reload of RuntimeSession, EvidencePacket, RealityGraph, VerificationGraph, DigitalTwinObject, ExecutionGraph, connector audit, policy audit, and Workspace snapshot.
4. Live workspace launch QA: validates streaming, polling fallback, active stage/anchor/pane, graph cards, policy decisions, and refresh reload artifacts.
5. Observability + diagnostics: generates launch health report with runtime/audit/workspace counts and blockers.
6. End-to-end launch smoke: validates full voice/chat/evidence/verification/capacity/repair/execution/policy/connector/workspace/executive path.
7. Launch docs: this file.

## Launch-blocking failures

Launch validation must fail if a production path bypasses Runtime Orchestrator, EvidencePacket lacks RealityGraph/VerificationGraph linkage, connector execution runs without policy evaluation, capacity is bypassed for actions, execution completes without audit, workspace snapshot cannot reload, failed retrieval disappears, policy denial is not audited/visible, or builds/tests fail.

## Known limitations

- Reference connectors are dry-run examples only.
- Production secret manager integration is deferred.
- No real external write automation is enabled by this launch suite.
- OCR-heavy and production third-party connector packs are intentionally deferred.
- Vite may emit the existing large chunk warning while still passing build.

## Rollback notes

If launch testing fails, revert the newest launch-stabilization commit first, then rerun `npm run launch:test`. If persisted local SQLite state is suspected to be contaminated during testing, stop the server, back up `data/sqlite/solomon.db`, remove only the local test DB copy, and rerun launch tests to recreate schemas idempotently.

## CI launch validation

GitHub Actions launch validation runs in `.github/workflows/launch-test.yml` on pull requests, pushes to `main` that touch runtime/test/build paths, and manual dispatch. The workflow is intentionally read-only with `contents: read`, `actions/checkout@v4` using `persist-credentials: false`, and `actions/setup-node@v4` pinned to a stable major.

The CI job runs on Node 22.13.0 and 24 (a matrix), installs root, server, and app dependencies with `npm ci`, using `setup-node` npm caching keyed by all three lockfiles (`package-lock.json`, `server/package-lock.json`, and `app/package-lock.json`). It then runs `npm run launch:test`, which builds the server/app, executes the launch suite, writes the launch health report, and runs `git diff --check`.

Launch artifacts are uploaded only when the CI job fails or when a maintainer explicitly enables the `upload_launch_artifacts` workflow-dispatch input. Connector tests remain fixture/config driven: GitHub and Google Workspace read-only suites must not require live credentials, must not print secrets, and must not perform external writes.

Existing release workflows also pin official actions to stable major versions and use lockfile-aware npm caching. macOS diagnostics are uploaded only on failure or when explicitly requested, and Windows backup release artifacts remain opt-in.
