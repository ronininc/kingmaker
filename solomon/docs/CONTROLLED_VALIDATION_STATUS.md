# Controlled Validation Status

Truth-first status of `main` after PR #30 and the post-merge corrective pass. No
fake readiness: anything unproven is labeled unproven.

## What is on `main`

- **PR #30** (`Integrate tomorrow flagship runtime spine + voice-operated UI`) is
  merged — the mission-runtime, connector-orchestration, and mission-action-ledger
  spine plus the voice-operated UI.
- **Round-4 review fix** `5548f79` (`Address Codex round-4 review: guard
  screenshot capture, surface failed research, require resolvable secret before
  READY`) is on `main`.
- This corrective pass (branch `post-merge-voice-runtime-corrective`) hardens the
  visible Jarvis-style voice runtime, evidence-failure disclosure, connector
  proposal safety, readiness truth states, and this status doc.

## Gate status

- **Required tomorrow-deployment gates: PASS** — README architecture coverage,
  mission-runtime proof + test, connector-orchestration proof + test,
  mission-action-ledger proof + test, North Star completion proof + test,
  personal console bridge proof, server build, app build, shell/dashboard
  validation. `requiredPass: true`, `noFakeReadiness: true`.
- **Optional package/deployment gates: NOT_RUN** unless
  `SOLOMON_RUN_PACKAGE_GATES=true` — package test, clean-install validation,
  deployment runtime proof, data-leakage proof, primary-constant audit.

## Readiness (honest)

| Flag | Value | Meaning |
| ---- | ----- | ------- |
| `releaseReady` | **false** | Optional package/deployment gates have not been run and passed. |
| `publicSaasReady` | **false** | Not asserted; no multi-tenant SaaS proof. |
| `autonomousExecutionReady` | **false** | By design — no auto-execution; every write is proposal → approval → audit. |
| `controlledValidationReady` | **true (runtime + UI demo only)** | The runtime spine and voice UI are proof- and test-covered and browser-verifiable in a controlled/local session. This is NOT public-release readiness. |

## Connector / evidence truth boundaries

- Connector writes require a resolvable credential/`env:` secret, explicit
  approval, and an audit entry. A missing/typo'd secret reports
  **CONFIG_REQUIRED**, never READY.
- Missing credentials produce **CONFIG_REQUIRED**, not fake readiness.
- Provider tokens are **not** required for native internet retrieval.
- Native evidence fetch and browser screenshot capture use an SSRF-guarded path
  (string classifier + per-hop DNS resolution + manual redirect revalidation);
  private/loopback/metadata targets are blocked before any body/screenshot.
- Unsupported connector channels (e.g. iMessage) fail closed to CONFIG_REQUIRED —
  they are never silently routed to Gmail.
- If live research runs but does not verify a source, the evidence panel shows the
  **unproven** state; it never substitutes preflight readiness for a real result.
- Static example cards are labeled **DEMO_DATA**, not live-retrieved evidence.
- The execution-capable runtime routes (`/api/mission-runtime-events`,
  `/api/connector-orchestration`, `/api/mission-action-ledger`) are auth-gated;
  the connector and ledger routers additionally require the ROOT role.

## Decision Console surface status

Truth-first status of the Decision Console surface. See
`docs/SOLOMON_CONNECTOR_PERMISSION_GRANTS.md` for the permission model.

| Area | Status |
| ---- | ------ |
| **Decision Console** | Conductor route present (`decision-console-router`); voice/typed both flow through transcript review → route → narration → confirmation → audit. |
| **Passive listening / wake command** | `Hey Solomon` wake phrase visible and editable; passive listening arms with mic permission or degrades truthfully to push-to-talk then typed fallback. |
| **Voice / TTS** | Browser SpeechRecognition used only with disclosure; **Browser STT** may route through browser/OS speech services and Solomon stores **no raw audio**. **TTS** narration is local and optional; degrades to on-screen narration. |
| **Voice permission gate** | Present. Solomon asks (verbally + visually) before accessing a connector; the operator answers by voice or typed fallback. No permission from an unreviewed transcript; ambiguous answers require clarification for persistent/write access. |
| **Persistent permission** | **session-only** in the demo build (`SESSION_ONLY_IN_MEMORY`) — grants do **not** survive restart, and the UI says so. Durable only if `SOLOMON_PERMISSION_GRANTS_STORE` is set. |
| **Permission revocation** | Supported per-grant and per-connector ("Revoke Gmail access"); every grant/deny/revoke is audited. |
| **Evidence / research** | Evidence appears before recommendation; sources, missing info, and conflicts are shown; static examples are DEMO_DATA; failed/unverified research remains unproven. |

## Connector orchestration status (config + permission)

Each connector resolves to one of: **CONFIG_REQUIRED** (missing env/secret),
**PERMISSION_REQUIRED** (configured but no voice grant), READY_FOR_READ /
READY_FOR_DRAFT / READY_FOR_WRITE_CONFIRMATION (still needs confirmation +
audit), BLOCKED (denied/revoked), or UNSUPPORTED_CHANNEL.

- **Gmail / SMS (Twilio) / Google Chat / Google Calendar**: **CONFIG_REQUIRED**
  until their env/secret is set, then **PERMISSION_REQUIRED** until a voice grant.
- **Clover**: read / dry-run posture only; `clover_apply` needs explicit scope +
  confirmation + audit.
- **Terminal**: only allowlisted diagnostics/commands; arbitrary shell is blocked.
- **iMessage**: **UNSUPPORTED_CHANNEL** — fails closed, never routed to Gmail,
  unless a real adapter exists.
- Approval and execution are separate steps; connector writes require explicit
  approval and audit.

## Local-device fallback status

An unsupported connector channel fails closed, then Solomon may offer **governed
local-device fallback** alternatives — a **separate governed proposal path**, not
a connector bypass.

- The user must approve the alternative channel; no recipient or channel is
  substituted silently.
- Only allowlisted apps are offered (SMS/Twilio, Gmail draft, Mail draft,
  Instagram DM). Every app is **proposal-only** in the demo (`adapterProven:
  false`); execution fails closed and nothing is sent in the background.
- Contact matches come only from labeled `DEMO_CONTACT_MATCH` fixtures — no
  private address book is read. Ambiguous matches require clarification.
- Route states: `UNSUPPORTED_CHANNEL` → `LOCAL_DEVICE_FALLBACK_AVAILABLE` →
  `LOCAL_DEVICE_FALLBACK_PROPOSED` → `LOCAL_DEVICE_FALLBACK_REQUIRES_CONFIRMATION`
  → proposal-only / `LOCAL_DEVICE_FALLBACK_UNAVAILABLE`.
- Route: `/api/local-device-fallback-orchestration` (session; send-path endpoints
  ROOT-gated). Real installed-app automation requires a future adapter proof. See
  `docs/SOLOMON_LOCAL_DEVICE_FALLBACK_ORCHESTRATION.md`.

## CodeGen / Titan / Fabrication

Reachable from voice/navigation (navigate-only). Deeper completion — CodeGen
build-out, Titan media/game export, Fabrication/manufacturing — is intentionally
**paused until after August 2**. No completion/deploy/export/manufacture is
claimed.

## Decision Console readiness flags (honest)

- `releaseReady` **false** unless optional package/deployment gates pass.
- `publicSaasReady` **false**.
- `autonomousExecutionReady` **false** (by design).

## Verify the Decision Console surface

```bash
npm run solomon:connector-permission-grants-proof && npm run test:connector-permission-grants
```

## Stale PRs to close after this pass lands

Superseded by the merged PR #26 / PR #30 work (all currently CONFLICTING):
**#29, #28, #27, #25, #24, #15, #14, #12, #11, #7**. They are recorded here for
closure after this corrective PR merges; they are not closed by this pass.

## Verify

```bash
npm run solomon:mission-runtime-events-proof && npm run test:mission-runtime-events
npm run solomon:connector-orchestration-proof && npm run test:connector-orchestration
npm run solomon:mission-action-ledger-proof && npm run test:mission-action-ledger
npm run solomon:holographic-ui-implementation-proof && npm run test:holographic-ui-implementation
npm run solomon:tomorrow-deployment-gate
# Optional full readiness (still not public-release):
SOLOMON_RUN_PACKAGE_GATES=true npm run solomon:tomorrow-deployment-gate
```
