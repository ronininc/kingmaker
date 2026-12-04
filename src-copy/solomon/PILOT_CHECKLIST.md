# Solomon OS v1.0.0-rc1 Pilot Checklist

## Installation
- Install the signed or approved pilot build on a supported operator workstation.
- Confirm Node/runtime prerequisites match the launch CI environment.
- Confirm local storage path is writable and backed up before the first pilot session.

## Configuration
- Configure tenant, operator account, voice availability, connector fixtures or approved read-only credentials, policies, and diagnostics.
- Keep GitHub and Google Workspace connector packs read-only unless a future release explicitly enables governed writes.
- Verify no production secrets are pasted into workspace, launch artifacts, or test fixtures.

## Launch
- Run `npm run launch:test` before pilot handoff.
- Confirm `artifacts/launch/launch-health-report.json` reports pass status with zero launch blockers.
- Confirm the Digital Twin Workspace, command palette, Evidence Dashboard, Live Workspace, and Voice panel open without layout overlap.

## Rollback
- Stop the Solomon process.
- Restore the previous release artifact and the last known-good local SQLite backup.
- Preserve failed `artifacts/launch/*` diagnostics for incident review.

## Backup
- Back up local SQLite state before first use and at daily shutdown.
- Export launch health reports and workspace QA artifacts after each pilot validation run.

## Recovery
- On browser refresh, verify workspace/session state reloads from persisted runtime state.
- On failed retrieval, verify the missing source remains visible as an evidence gap.
- On voice failure, continue via keyboard fallback through the same governed runtime path.

## Known limitations
- Headless CI estimates workspace performance and does not replace manual visual QA.
- Release candidate connectors remain read-only unless future governed adapters explicitly ship write support.
- Vite may report a non-blocking chunk-size warning during app build.

## Success criteria
- Launch suite passes with no failures.
- No launch blockers in the health report.
- Voice, workspace, evidence, verification, policy, connectors, execution, and diagnostics are visible and inspectable.
- Pilot operator can complete startup, governed request, evidence inspection, workspace replay, and shutdown.

## Failure criteria
- Build failure, launch test failure, missing policy audit, missing workspace reload, invisible retrieval failure, or connector write bypass.
- Any secret or credential appears in logs or artifacts.
- Voice or keyboard path bypasses the Runtime Orchestrator.

## Operator checklist
- Start Solomon.
- Confirm status/diagnostics bar is healthy.
- Run a voice-style request and keyboard fallback request.
- Inspect evidence, Digital Twin anchors, verification, policy, capacity, and workspace timeline.
- Confirm read-only connector write attempts are denied.

## Daily startup
- Pull approved release candidate build.
- Run `npm run launch:test`.
- Review launch health report and known warnings.

## Daily shutdown
- Export launch artifacts.
- Back up local SQLite state.
- Record incidents, blockers, warnings, and operator notes.

## Incident response
- Stop the current session.
- Preserve artifacts and logs.
- Document reproduction steps.
- Roll back if any launch blocker is observed.
