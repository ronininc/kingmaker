# Solomon Decision Console UX — one console, automatic routing, connector toggles

This document describes the Decision Console UX collapse: Solomon presented as a
single voice-first Decision Console that routes work into evidence, connector,
and workspace surfaces automatically, instead of a pile of per-tab dashboards.

## 1. One Decision Console, one command composer

There is exactly **one** global command composer:
`data-solomon-interface="global-solomon-command-composer"`
(`app/src/dashboard/components/GlobalSolomonCommandComposer.tsx`). It is rendered
once, docked at the base of the console shell, and replaces the old dead
"keyboard fallback" bar. Voice and typed input converge on the **same** governed
route: transcript review → classify → write the single active mission → navigate.

Copy:
- "Tell Solomon what you want. Solomon will route the work."
- "One console. Many tools. Nothing executes without confirmation."

Secondary nodes (CodeGen, Titan, Fabrication, Evidence) no longer own an
isolated prompt runtime. They render the **active mission** — the command the
operator already gave — via the `active-mission-banner`, so nothing is re-typed.

## 2. Automatic routing with prompt carryover

The single active mission store (`app/src/dashboard/activeMissionStore.ts`) holds
one mission with: `missionId`, `originalUserCommand`, `classifiedIntent`,
`targetWorkspace`, `routeReason`, `evidenceState`, `connectorState`,
`permissionState`, `workTreeState`, `currentPhase`. It is written **once** on
route and read everywhere. Routing (deterministic, in `solomonRuntimeUiBridge.ts`):

| Command | Routes to | Carryover |
| --- | --- | --- |
| "Should I invest in this?" | Decision Console evidence flow | evidence renders, recommendation after |
| "Build me a customer portal" | CodeGen | original prompt is the active mission |
| "Make a game world" | Titan | original prompt is the active mission |
| "Design a bracket" | Fabrication | original prompt is the active mission |
| "Draft an email to Yordi" | connector permission/proposal | Gmail readiness, no send without confirmation |
| "Text Sarah on iMessage" | fails closed as that channel | governed local-device fallback proposed |

Selectors: `active-mission-banner`, `mission-route-reason`,
`active-workspace-surface`, `carried-user-command`.

## 3. Voice wake + speech input

The composer exposes eleven truthful voice-runtime states: `IDLE`,
`LISTENING_FOR_WAKE`, `WAKE_DETECTED`, `CAPTURING_COMMAND`, `TRANSCRIPT_REVIEW`,
`ROUTING`, `SPEAKING`, `PUSH_TO_TALK_READY`, `TEXT_ONLY_FALLBACK`,
`MIC_PERMISSION_REQUIRED`, `SPEECH_RECOGNITION_UNAVAILABLE`.

- The **Wake Command** toggle actually drives the browser recognizer; "Hey
  Solomon" detection produces a visible `WAKE_DETECTED` state.
- Push-to-talk starts real capture when `SpeechRecognition` is available;
  otherwise it degrades truthfully to typed input on the same route.
- Captured transcript goes into transcript review, then the same governed route.

Truth boundary: some browsers route speech recognition through browser/OS speech
services; Solomon stores no raw audio and does not claim local-only STT.

## 4. Visible evidence rendering

For advice/research the Decision Console renders evidence **before** any
recommendation (`app/src/dashboard/components/ActiveMissionSurface.tsx`):
`visible-evidence-results`, `evidence-source-card`, `evidence-render-failure`,
`evidence-local-only-state`, `evidence-demo-data-label`, `evidence-confidence`,
`recommendation-after-evidence`. Live-retrieved sources render as live; otherwise
cards are labeled `DEMO_DATA` / `LOCAL_ONLY`, and retrieval failures render a
visible error. No blank evidence squares; no hidden internet.

Copy: "Evidence appears before recommendation.", "No live evidence rendered
yet.", "Native retrieval failed or is unavailable.", "Static examples are
DEMO_DATA, not live evidence."

## 5. Preview/mock demotion

The holographic view starts collapsed as an **Advanced preview**
(`data-solomon-interface="advanced-preview-collapsed"`). The real Decision
Console owns evidence, connectors, voice state, permission grants, local fallback
proposals, and the audit trail. Full provider/connector detail lives behind a
collapsed advanced-preview `<details>` in Settings.

## 6/7. Settings toggle board + connector activation flow

Settings is a simple pill-toggle board
(`app/src/dashboard/components/ConnectorSettingsBoard.tsx`):
`settings-toggle-board`, with per-item `connector-toggle-pill`,
`connector-state-pill`, `connector-login-button`, `connector-last-proof`, and a
`permission-revoke-button`. States: `OFF`, `ON`, `CONFIG_REQUIRED`,
`PERMISSION_REQUIRED`, `READY`, `BLOCKED`, `UNAVAILABLE`, `PROPOSAL_ONLY`.

Categories: Native internet (Native Web Retrieval, Evidence Screenshots, Source
Capture, Local Only Mode); Voice (Voice Input, Wake Command, Solomon Speaks,
Barge-In); Connectors (Gmail, SMS / Twilio, Google Chat, Clover, Terminal
Diagnostics, Google Calendar, Local Device Fallback, Browser Capture);
Permissions (Show Active Permissions, Revoke Connector Access, session/persistent
store status).

Activation flow (`connector-activation-flow`): turning a connector ON with no
credential shows `connector-credential-required` (`CONFIG_REQUIRED`, real OAuth
not faked); with a credential it asks permission
(`connector-permission-required`, "Can Solomon access Gmail until you revoke
it?"); granting reaches `connector-connected-state`
(`PERMISSION_GRANTED` / `PROPOSAL_ONLY` for write scopes). Turning it OFF revokes
and disables it (`connector-revoked-state`). Where credential archival is not
implemented Solomon says so: "Credential archive not implemented; permission
revoked and connector disabled for this session." Grants persist until revoked.

Copy: "Green means proven.", "CONFIG_REQUIRED means credentials are missing.",
"PERMISSION_REQUIRED means Solomon needs your approval.", "PROPOSAL_ONLY means
Solomon can prepare the action but cannot execute it yet."

## 8. Native online / provider keys

"Provider API keys are optional reasoning adapters, not native internet access."
"Native retrieval does not require provider tokens." "Connectors require their
own login or credential setup." The Decision Console demo is not blocked behind
provider-key entry.

## 9. Scrolling / layout

The main content area (`data-solomon-interface="scrollable-main-content"`) scrolls
(`overflow-y: auto`); the right rail scrolls independently; the command composer
stays docked and scrolls within its own capped, `overflow-y: auto` region. No
fixed overlay intercepts wheel events over content.

## PR #33 review corrections

These corrections harden truth and default to local-first, client-side only (no
server `/readiness` or connector-enum reshaping):

**Native Web Retrieval — desired vs proven.** The toggle no longer conflates "ON"
with "online". It has a truthful state model — `OFF`, `REQUESTED_ON`,
`LOCAL_ONLY`, `READY`, `LIVE_PROVEN`, `FAILED`, `BLOCKED` — resolved from the real
runtime (`resolveEvidenceReadiness`), never green/proven unless
`READY`/`LIVE_PROVEN`. A blocked state shows an actionable reason
(`native-retrieval-blocked-reason`, e.g. "Turn off Local Only Mode"). A "Test
native retrieval" button (`native-retrieval-test-button`) runs a **secret-free**
probe (`discoverMissionRuntimeNativeSearchCandidates`) and returns
READY/LIVE_PROVEN/FAILED/LOCAL_ONLY/BLOCKED. Selectors: `native-retrieval-toggle`,
`native-retrieval-status-pill`, `native-retrieval-proof`. Copy: "Toggle ON means
Solomon is allowed to try. Green means proven.", "Native retrieval is requested,
but not yet proven.", "Native retrieval is blocked: …", "Native retrieval is
ready.", "Live retrieval proven at …".

**Local-first connectors.** Solomon uses signed-in local apps/browser sessions
first; official OAuth/API is an optional upgrade. Each connector row shows its
`connector-mode-pill` (`LOCAL_SIGNED_IN_APP`, `LOCAL_BROWSER_SESSION`,
`LOCAL_DESKTOP_NOTIFICATION`, `OFFICIAL_OAUTH_API`, `MANUAL_EXPORT_IMPORT`,
`PROPOSAL_ONLY`, `UNAVAILABLE`), true `connector-detection-state`,
`connector-desired-state`, and `connector-runtime-ready-state`. Because a
signed-in local session cannot be verified from the app, toggling ON truthfully
shows `LOCAL_SESSION_NOT_DETECTED` with Open App / Open Browser
(`connector-proof-action`) / official-API-later (`connector-use-official-api-later`)
/ proposal-only choices — never a fake "connected". Defaults: Gmail/Drive/Chat/
Clover → local browser session; SMS / MMS → local Messages app (Twilio optional);
Messages / iMessage → local app / proposal-only, no official API, never routed to
Gmail; Push Notifications → local desktop notification (APNs/FCM optional);
Terminal Diagnostics → local allowlisted commands only. Adapter matching is by
**explicit id/alias** (no fuzzy substring — google_drive/calendar/chat and
sms_mms/sms_twilio never collide). Copy: "Solomon uses your signed-in local apps
first.", "Official API connectors are optional upgrades.", "Local app control
still requires your permission.", "Solomon never reads or stores your passwords.",
"Opening a logged-in app is not permission to send or change anything.", "Every
write action still requires confirmation and audit."

**Node auto-start.** When the active mission targets CodeGen/Titan/Fabrication/
Evidence, the node opens its studio directly from the carried mission
(`useNodeCarriedMission` → `MissionIntakeFlow autoStart`), skipping the intake
animation and confirmation wall — the standalone idle prompt is demoted
(`node-standalone-input-demoted`) and a carried banner (`node-carried-mission-started`,
`node-autostart-active`) shows "Started from Solomon's command." A manual sidebar
open still shows the idle surface with "Use the main Decision Console to route a
new mission."

**Evidence consistency.** The console always renders a visible outcome and an
explicit `evidence-live-proof-state` (LIVE_PROVEN / LOCAL_ONLY / FAILED /
DEMO_DATA). When Native Web Retrieval is ON but the runtime limited it, it shows
`evidence-native-requested-blocked` with `evidence-blocked-reason` ("Native
retrieval requested but blocked: …") — never blank, never "online" without proof.

## Proofs

- `npm run test:decision-console-ux-routing` — exercises the routing contract +
  marker-scans the UI wiring (native readiness, local-first connectors, node
  auto-start, evidence consistency).
- `npm run solomon:decision-console-ux-proof` — aggregate marker/registration
  proof over source, docs, and package scripts.
