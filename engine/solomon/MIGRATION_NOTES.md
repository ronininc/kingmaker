# Solomon OS v1.0.0-rc1 Migration Notes

No schema migration is required for this RC stabilization pass.

## Before upgrading
- Back up local SQLite runtime state.
- Preserve previous launch artifacts.
- Confirm connector credentials remain read-only for pilot validation.

## After upgrading
- Run `npm run launch:test`.
- Review `artifacts/launch/launch-health-report.json`.
- Confirm no launch blockers are present.

## Rollback
- Stop Solomon.
- Restore the previous application build and the last known-good SQLite backup.
- Attach launch artifacts to the incident record.
