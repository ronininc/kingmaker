# Solomon Contract Integrity Audit

Status: Phase 2A.3b
Scope: contracts, governance runtime, orb runtime, execution pathway

## Verdict

Feature expansion paused for contract stabilization.

The most recent run failures were caused by implementation drift between newer orb/orchestration files and canonical merchant governance contracts.

This audit records the current corrections and the required validation posture before Adapter Registry work continues.

---

## Confirmed Failures Found

### 1. Manual Audit Event Construction

File:

`server/src/orb/orb-execution-runtime.ts`

Issue:

The runtime manually assembled a `MerchantGovernanceAuditEvent` instead of routing through `merchantGovernanceEngine.createAuditEvent`.

Risk:

Direct construction can miss required event defaults, visibility shaping, public summary creation, and future audit-policy changes.

Correction:

Orb execution runtime now creates execution-result audit records through `merchantGovernanceEngine.createAuditEvent` before storing them.

Status: corrected

---

### 2. Invalid CRM Governance Action

File:

`contracts/orb-tool-registry.ts`

Issue:

CRM capability used `ENTER_CRM_DATA`, but canonical merchant governance only defines `ENTER_CRM_CUSTOMER`.

Correction:

CRM capability now maps to `ENTER_CRM_CUSTOMER`.

Status: corrected

---

## Current Integrity Rules

### Governance Action Rule

Every `governanceAction` used by an orb tool capability must exist in `MerchantGovernanceAction`.

No tool registry entry may invent action strings.

---

### Audit Event Rule

Runtime modules must not manually assemble complete `MerchantGovernanceAuditEvent` objects unless explicitly required by a low-level persistence migration.

Default path:

`merchantGovernanceEngine.createAuditEvent(...)`

then:

`merchantAuditStore.addAuditEvent(...)`

---

### Membership Rule

CRM and governance are default membership capabilities.

Executive functions are tiered execution powers, not business memory access.

Default baseline:

- CRM
- governance
- audit visibility
- continuity
- business memory

Tiered executive functions:

- CodeGen
- fabrication
- advanced orchestration
- infrastructure control

---

### Adapter Rule

The orb may only execute tools through registered adapters.

No runtime should hardcode direct tool calls once the adapter registry exists.

---

### Availability Rule

A tool is executable only when all are true:

1. registered
2. membership-entitled
3. connected or local-only
4. adapter-ready
5. capability registered
6. governance permits action
7. required approval is satisfied

---

## Risk Still Present

The newer stack still needs an actual local TypeScript run to verify:

- import paths
- exact status unions
- route typing
- dashboard source compatibility
- returning-user snapshot source compatibility
- execution runtime async return compatibility
- adapter interface compatibility

This audit does not claim a full compile pass.

It records known failure corrections and defines the validation boundary.

---

## Required Next Validation

Before adding feature breadth, run or equivalent-check:

1. TypeScript compile
2. lint/static import check
3. governance action string check
4. no direct audit-event construction check
5. no unregistered tool capability check
6. connector-disabled governance path test
7. baseline membership availability test
8. executive function blocked/unavailable test

---

## Current Safe Next Phase

Proceed to Adapter Registry only after acknowledging that it must be narrow and contract-aligned.

Next file:

`server/src/orb/adapter-registry.ts`

The Adapter Registry must not introduce new governance actions or manual audit shapes.

It should only register, list, and resolve objects matching `OrbExecutionAdapter`.

---

## Final Rule

When a run fails, stop expanding.

Inspect the contract boundary.

Repair the boundary.

Then proceed.
