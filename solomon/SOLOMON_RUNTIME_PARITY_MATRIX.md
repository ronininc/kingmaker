# Solomon Runtime Parity Matrix

Status: runtime verification register
Scope: desktop, mobile, browser, local governance, connector optionality, returning-user continuity

## Status Values

- PROVEN: verified by build, test, or runtime evidence
- PARTIAL: some implementation exists, but full proof is incomplete
- PLANNED: accepted requirement, not implemented yet
- BLOCKED: known blocker prevents completion
- UNKNOWN: insufficient current evidence

## Runtime Matrix

| Runtime Surface | Status | Notes | Required Proof |
|---|---:|---|---|
| Windows Desktop | PARTIAL | Prior project direction indicates desktop runtime work. Current build status still needs direct verification. | Verify launch, local API, governance, audit, and local operation. |
| macOS Desktop | UNKNOWN | No current proof captured in this pass. | Verify package path or mark planned. |
| iOS Mobile | UNKNOWN | No current proof captured in this pass. | Verify mobile shell, PWA fallback, or planned route. |
| Android Mobile | UNKNOWN | No current proof captured in this pass. | Verify mobile shell, PWA fallback, or planned route. |
| Browser PWA | UNKNOWN | No current proof captured in this pass. | Verify installable browser mode. |
| Local Governance Runtime | PARTIAL | Governance contracts, engine, store, dashboard builder, and approval middleware exist. | Add tests proving the full local governance flow. |
| External Connector Optionality | PARTIAL | Connectors must be accelerators only. Current optional behavior needs testing. | Verify core workflows with connectors disabled. |
| Local Model Runtime | UNKNOWN | Local model support is required, but not proven here. | Verify local provider status and fallback behavior. |
| Returning User Continuity | PLANNED | Requirement exists in sovereign parity doctrine. | Add contracts and runtime builder. |
| Build Authorization Gates | PARTIAL | Contracts and engine support exist. | Add API, tests, and UI path. |
| Final Release Gates | PARTIAL | Contracts and engine support exist. | Add API, tests, and UI path. |
| Universal Audit Visibility | PARTIAL | Contracts, engine, store, and dashboard builder exist. | Add API and UI rendering. |
| Failure Level Transparency | PARTIAL | Contracts and dashboard models exist. | Add API and UI rendering. |
| Continuity Sentinel | PLANNED | Doctrine and contracts exist. Runtime still needed. | Build sentinel runtime. |
| Labor Last Governance | PARTIAL | Contract and engine helper exist. | Add API and dashboard display path. |
| CodeGen Funnel | PARTIAL | Governance state exists. | Wire CodeGen requests to approval middleware. |
| Fabrication Funnel | PARTIAL | Governance state exists. | Wire fabrication requests to approval middleware. |

## Core Local Requirements

The following must run without external connector dependency:

- access mode evaluation
- audit event creation
- permission-safe audit rendering
- failure-level transparency
- build authorization gates
- final release gates
- dashboard payload generation
- labor-last governance
- returning-user unfinished-work prompts
- local workflow queues where data exists
- local replay where records exist

## Verification Checklist

A runtime surface can move to PROVEN only after it shows:

1. Launches on the target surface.
2. Evaluates access modes locally.
3. Creates audit events locally.
4. Renders audit events by access mode.
5. Shows failure level to all modes.
6. Blocks or escalates unauthorized actions.
7. Creates build and release gates.
8. Resumes unfinished work.
9. Handles disabled connectors without breaking core workflow.
10. Explains unavailable optional capabilities without blocking local core work.

## Highest-Risk Unknowns

1. macOS desktop package status
2. iOS mobile route
3. Android mobile route
4. browser/PWA installability
5. returning-user continuity runtime
6. local model proof
7. connector-disabled test path

## Next Steps

1. Add returning-user continuity contracts.
2. Add local capability status contract.
3. Add connector-disabled governance test path.
4. Verify Windows runtime packaging.
5. Decide mobile strategy: PWA first unless native evidence already exists.

## Operating Rule

Unknown is not failure.

Unknown means the claim is not proven yet.

Solomon may proceed with the local merchant pilot while macOS and mobile surfaces remain unknown, but it may not claim parity on those surfaces until proof exists.
