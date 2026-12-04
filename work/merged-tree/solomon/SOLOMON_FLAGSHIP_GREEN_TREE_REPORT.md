# Solomon Flagship Green Tree Report

## Boundary

- Authorized write surface: `C:\Users\robbi\Desktop\GREEN - SOLOMON DEV TREE`
- Outside-tree writes performed: `0`
- Full recursive file inventory: [GREEN_TREE_FILE_MAP.txt](C:\Users\robbi\Desktop\GREEN - SOLOMON DEV TREE\GREEN_TREE_FILE_MAP.txt)

## Writable Modules

- `contracts`
- `server/src`
- `server/src/flagship`
- `server/src/routes`
- `server/src/storage`
- `app/src`
- `app/src/components`
- `app/src/lib`
- `tests`
- `desktop`

## Extension Points

- `server/src/index.ts`
  - Mount new flagship route surface.
- `server/src/storage/db.ts`
  - Add flagship-specific audit table without touching existing ledger rules.
- `server/src/runtime`
  - Wrap operator auth and licensing state for distribution control.
- `server/src/providers`
  - Read connector metadata through adapters instead of hard-binding fabrication logic.
- `app/src/App.tsx`
  - Add a non-destructive flagship overlay tab.
- `app/src/lib/api.ts`
  - Add flagship API methods without changing existing contract paths.
- `tests`
  - Add flagship proof tests alongside the current regression suites.

## Files Created

- `contracts/flagship.ts`
- `server/src/flagship/catalog.ts`
- `server/src/flagship/request-engine.ts`
- `server/src/flagship/design-engine.ts`
- `server/src/flagship/validation-engine.ts`
- `server/src/flagship/sourcing-engine.ts`
- `server/src/flagship/cost-engine.ts`
- `server/src/flagship/authority-gate.ts`
- `server/src/flagship/fabrication-engine.ts`
- `server/src/flagship/mode-controller.ts`
- `server/src/flagship/execution-monitor.ts`
- `server/src/flagship/qa-engine.ts`
- `server/src/flagship/audit-ledger.ts`
- `server/src/flagship/orchestrator.ts`
- `server/src/routes/flagship.ts`
- `app/src/lib/flagshipTypes.ts`
- `app/src/components/FlagshipConsole.tsx`
- `tests/flagship/run.ts`

## Files Modified

- `server/src/index.ts`
- `server/src/storage/db.ts`
- `server/package.json`
- `tests/run-all.ts`
- `app/src/App.tsx`
- `app/src/lib/api.ts`

## Wrapper Strategy

- Licensing:
  - Read `resolveProductLicenseStatus()` from the existing Solomon runtime.
  - Do not alter license enforcement logic.
- Operator authority:
  - Read `resolveOperatorAuthState()` from the existing Solomon runtime.
  - Do not merge operator authority with customer licensing.
- Fabrication execution adapter:
  - Read current connector registry metadata.
  - Allow an explicit green-tree env override for controlled demo/testing only.
- Audit:
  - Keep the existing Solomon ledger intact.
  - Add a separate chained flagship audit table for the new build-manufacturing flow.

## Architecture Diagram

```mermaid
flowchart LR
  A["Request Intake"] --> B["Design Engine"]
  B --> C["Validation Engine"]
  C --> D["Sourcing Engine"]
  D --> E["Cost Engine"]
  E --> F["Authority Gate"]
  F --> G["Mode Controller"]
  G --> H["Execution Monitor"]
  H --> I["QA Engine"]
  A --> J["Audit Ledger"]
  B --> J
  C --> J
  D --> J
  E --> J
  F --> J
  G --> J
  H --> J
  I --> J
  K["Fabrication Execution Adapter"] --> G
  L["License Wrapper"] --> G
  M["Operator Auth Wrapper"] --> G
```

## Phase Sequence

1. Map green tree and validate write boundary.
2. Add flagship shared contracts and module catalog.
3. Build request, design, validation, sourcing, and cost engines.
4. Add authority gate, mode controller, fabrication adapter, execution monitor, and QA plan.
5. Add chained flagship audit table and audit writer.
6. Mount `/api/flagship` routes.
7. Add a UI overlay tab for the flagship flow.
8. Add flagship regression proof.

## First Files To Build

1. `contracts/flagship.ts`
2. `server/src/flagship/orchestrator.ts`
3. `server/src/flagship/request-engine.ts`
4. `server/src/flagship/design-engine.ts`
5. `server/src/flagship/validation-engine.ts`

## Demo Test Flow

1. `enclosure`
   - consumer mode
   - plan mode
   - cost variance can block approval
2. `bracket_mount`
   - operator mode
   - mixed sourcing and donor optimization
   - still blocked if the fabrication execution adapter is inactive
3. `vehicle_component`
   - operator mode
   - structural interface object class
   - forced plan mode fallback when the fabrication execution adapter is inactive

## Validation Snapshot

- `npm run build` in `server`: passed
- `npm run build` in `app`: passed
- `npm run test:flagship` in `server`: passed
- Live route proof on isolated runtime port `3015`:
  - `GET /api/flagship/status`
  - `POST /api/flagship/demo/enclosure`
