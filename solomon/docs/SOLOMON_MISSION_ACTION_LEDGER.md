# Solomon Mission Action Ledger

The Mission Action Ledger is the governed, append-only record of every mission
action Solomon proposes, has approved, executes, or fails to execute. It is an
**audit ledger, not an executor**. Recording an action here never performs it —
the ledger only captures the governed lifecycle so there is always a truthful
trail behind anything Solomon does.

## Contract (`MISSION_ACTION_LEDGER_CONTRACT`)

- `recordingIsNotExecution: true` — writing to the ledger performs nothing.
- `noAutoExecution: true` — nothing runs off voice or a recorded row.
- `operatorConfirmationRequiredForExecution: true` — an `EXECUTED`/`APPROVED`
  state cannot be recorded without `operatorConfirmed`. Requesting it without
  confirmation **fails closed** and is downgraded to `PROPOSED`.
- `auditRequired: true` — every governed action carries `auditRequired`.
- `noFakeReadiness: true` — the ledger never invents a ready/executed state.
- `noRawSecrets: true` — `secretStored` is always `false`; only a
  `secretReference` (e.g. `env:TOKEN_NAME`) is kept.

## Action kinds (`MissionActionKind`)

`connector-send`, `connector-apply`, `terminal-command`, `os-operate`,
`deploy`, `codegen-write`, `titan-export`, `fabrication-plan`.

## States (`MissionActionState`)

`PROPOSED` → `APPROVED` → `EXECUTED`, plus `BLOCKED`, `FAILED`, and
`CONFIG_REQUIRED` (missing credentials produce `CONFIG_REQUIRED`, not fake
readiness).

## API — `/api/mission-action-ledger`

| Method | Path        | Behaviour |
| ------ | ----------- | --------- |
| GET    | `/contract` | The truth contract. |
| GET    | `/actions`  | Tenant-scoped action list + truthful summary. |
| GET    | `/summary`  | Counts by state, `executed`, `auditComplete`. |
| POST   | `/actions`  | Record a governed action. **Never executes.** Fails closed. |

`POST /actions` requires a known `kind`; unknown kinds are rejected with
`MISSION_ACTION_KIND_REQUIRED`. A confirmed state without `operatorConfirmed`
is recorded as `PROPOSED` with a reason noting the fail-closed downgrade.

The runtime (`MissionActionLedgerRuntime`) is tenant-isolated and persists to
`SOLOMON_MISSION_ACTION_LEDGER_STORE` (default
`.test-runtime/mission-action-ledger-store.json`, which is not committed).

## Client helpers (`app/src/lib/api.ts`)

- `getMissionActionLedger(tenantId)` / `getMissionActionLedgerSummary(tenantId)`
- `recordMissionAction({ kind, naturalLanguageRequest, state, operatorConfirmed, … })`

All fail closed to `noAutoExecution: true` on error — a failed read never
implies an action succeeded.

## Verify

```bash
npm run solomon:mission-action-ledger-proof   # static contract/marker proof
npm run test:mission-action-ledger            # live runtime behaviour test
```
