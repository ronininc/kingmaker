# Solomon Connector Orchestration Runtime

Solomon connector orchestration is the governed bridge between native voice missions and real-world tools. Voice and typed commands must enter the same Decision Console runtime, create a proposal, attach EvidencePackets/Digital Twin objects, enforce capacity, and only then reach `/api/connector-orchestration/proposals`.

## Native voice and native internet rule

The runtime is built for native voice control and native machine networking. Gmail, Google Chat, Twilio SMS, and Clover transports use provider HTTPS APIs through the machine network when an operator supplies an `env:` secret reference. No provider token is used for reasoning, no raw secret is stored in Solomon state, and missing credentials return `CONFIG_REQUIRED` instead of fake success.

## Live adapters in this pass

- **Gmail draft/send**: calls Gmail API with a bearer token from an `env:` secret reference. Drafts and sends remain operator-confirmed proposals.
- **Google Chat**: posts to a configured webhook URL from an `env:` secret reference.
- **Twilio SMS**: posts to Twilio Messages API with JSON env config containing `accountSid`, `authToken`, and `from`.
- **Clover read/apply**: calls Clover merchant endpoints from JSON env config containing `token`, `merchantId`, and optional sandbox `baseUrl`.
- **OS terminal**: executes only allowlisted local commands (`node-version`, `pwd`, `list-workspace`, `echo`) after credential readiness, approval, and operator confirmation. Arbitrary terminal control is still blocked until a governed command policy approves it.

## Truth boundaries

- Connectors never execute from chat-only logic; Decision Console and voice commands create the same proposal records.
- Every write requires owner, resources, no unresolved blockers, evidence packet requirement, Digital Twin object requirement, approval, and explicit operator confirmation.
- Sources, emails, messages, Clover menu rows, command output, and provider responses are observations, not truth.
- Provider failures, missing env secrets, rate limits, and HTTP errors are returned as failed/config-required evidence instead of silently disappearing.
- Solomon does not claim Gmail/SMS/Chat/Clover writes succeeded unless the provider transport accepted the native-network request.

## UI wiring requirement

The Decision Console should use the client helpers `createConnectorOrchestrationProposal`, `approveConnectorOrchestrationProposal`, and `executeConnectorOrchestrationProposal` for all Gmail, Google Chat, SMS, Clover, and OS requests. This keeps voice and typed fallback on one governed path and preserves the visible audit trail.

## Morning completion route

The next completion path is `/api/connector-orchestration/voice-command/plan` followed by `/api/connector-orchestration/proposals`. A native voice command such as “send a Gmail update,” “text the customer,” “post to Google Chat,” “read the Clover menu,” or “show terminal workspace” becomes a non-executing plan with adapter, action kind, payload, capacity decision, EvidencePacket requirement, Digital Twin object requirement, and operator-confirmation requirement. Chat/keyboard fallback uses the same planner and cannot bypass governance.

`/api/connector-orchestration/readiness` exposes which adapters are ready for operator-confirmed proposals and which remain `CONFIG_REQUIRED`. This gives the Decision Console a clean morning checklist without claiming fake provider readiness.
