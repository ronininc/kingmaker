# Solomon Launch Audit

Architecture is frozen for launch testing. Production voice/chat launch flows must enter `executeRuntimeRequest` through `/api/runtime/execute` so Reality Construction, Verification, Capacity, Policy, Execution, Digital Twin, Workspace, and audit state remain in one lifecycle.

## Compatibility surfaces retained

- `/api/evaluate` remains a compatibility route for older callers and deterministic legacy probes. Launch clients should use `/api/runtime/execute`.
- `/api/evidence-dashboard/*` renders existing EvidencePacket data for inspection and visual QA; it must not synthesize production conclusions.
- Legacy execution package routes under `/api/execution/create`, `/api/execution/:id/*` remain for existing deterministic execution tests. Launch connector execution uses the graph and policy-gated connector paths.

## Launch invariants

- EvidencePackets must reference RealityGraph state.
- VerificationGraph must exist before a conclusion is considered launch-ready.
- Connector operations must have PolicyEvaluation and PolicyAudit rows.
- Capacity decisions must precede action-generating runtime responses.
- ExecutionGraph completion must persist audit evidence.
- Workspace snapshots must reload from persisted events after refresh.
