# Solomon Launch Firing Order

**Purpose.** Everything that has to fire, in the right order, for Solomon to launch on the operator's
8 GB Mac, be tested with a real merchant, and take a first paid outcome — plus the grants only the
operator can give, the gaps to close, and the proofs that make each claim real.

**How to read this.** It is a MAP, built by reading the code (every claim below traces to a
`file:line`), spot-verified, and adversarially checked in part. It is not a certification. Where a
lane is proven, the `test:*` script is named; where it is only wired or gated, that is said plainly.
Doctrine: prove-before-speak — a lane is not "done" until its proof runs green standalone.

Generated 2026-09-02 from the launch firing-order sweep. Two of its confirmed gaps are already fixed
(marked ✅ below).

---

## 1. What is real today (honest state)

- **Connectors** — one governed Playwright login-portal runtime (`governed-browser-write-runtime.ts`)
  with adapters for Clover, Shopify, Alibaba, WhatsApp, mounted ROOT-only at `/api/connector-portal`,
  plus a credentialed HTTPS lane (propose → approve → execute) for Gmail, Google Chat, Twilio SMS,
  Clover, MCP, Cloudflare. The operator signs in inside a headed Chromium window; Solomon never types
  the password. Every write refuses without `operatorConfirmed: true`. Gmail is **inbound-only** in
  reality (send transport has no production caller). Proofs run against fake Chromium and mocked
  providers — **no real Clover write has been proven to land**.
- **Comms autopilot** — a real, wired, ledger-backed watch loop: "handle my comms" arms four watchers
  (iMessage 20s, Gmail 60s, WhatsApp 30s, Clover 10min); each first-of-thread message gets an interim
  ack **drafted, never auto-sent**; "solomon report" shows the tail; "send the acks" releases through
  the Messages/WhatsApp actuator with corroboration, behind a 409 confirm gate. The report-empties-queue
  and duplicate-ack defects are **fixed and proven** (`test:comms-autopilot`).
- **Engines** — an outcome router → tandem runtime → per-engine supervisors, with evidence, codegen,
  shader/vGPU, media, God's Eye/world, decision, knowledge, and voice engines. On 8 GB the heavy work
  (Ollama models, Blender, Godot, Chrome) is install-gated and parked until needed.
- **Governance / money** — guardrails, the one-veto anti-theft doctrine, the credential vault, the
  device/mission action ledgers, and the autonomy release gate. **No money lane executes from an
  agent**; card-present Clover writes and refunds go through propose → confirm → execute.
- **CRM surface** — the Decision Console state machine (wall ⇄ orb ⇄ cockpit ⇄ evidence). The CRM
  command wall renders the real Phoenix game map from the committed offline OSM asset, Cooper-coded
  pins, per-location data cards with last-known todos, and the terse answer contract on top.
- **Packaging** — an Electron app whose backend is an esbuild bundle staged into `solomon-runtime`;
  Ollama must be running at launch (its absence is the usual "won't launch"). No packaged artifact is
  built in this tree, so every `test:packaged-*` proof SKIPs until one is.

---

## 2. Boot firing order (cold packaged launch → first paid outcome)

1. **Ollama up** — `ollama serve` with the small models pinned; without it the launcher stalls.
2. **Electron main** (`desktop/main.mjs`) spawns the backend with `SOLOMON_RUNTIME_ROOT` set.
3. **Backend boot** (`server/src/index.ts`) — schema/migrations, governance keys, startup posture.
4. **Startup graph** warms and holds the fast classifier model resident.
5. **Armed watchers resume** — if the autopilot was left armed, its four watchers re-arm from the
   persisted flags (`index.ts:1693 → comms-autopilot.ts`); nothing opens a portal at boot.
6. **UI** loads; the **CRM command wall** is the idle skin and polls `/api/merchant/crm/wall`.
7. **Operator grants** (section 3) light the connectors one at a time.
8. **A turn** ("handle my comms", a question, "build X") routes through the governed conversation
   service → answer contract / engines → evidence surface → the terse spoken line.
9. **The money loop** — a merchant texts → watcher queues an interim ack → "solomon report" →
   "send the acks" releases through the confirm gate → the outcome is logged in the ledger.

---

## 3. The one-sitting operator grant checklist

Each is something ONLY the operator can do, checked at the cited `file:line`. Do them once, in order.

| # | Grant | Unlocks | Checked at |
|---|-------|---------|-----------|
| 1 | Start Ollama (`ollama serve`) with the pinned small models | the app launches; local inference | launcher / startup graph |
| 2 | `playwright install chromium` (optionally `patchright`) | every login-portal open/read/write | `governed-browser-write-runtime.ts:116` |
| 3 | Sign in to **Clover** in the governed window | Clover feed, replication reads, `/clover/apply`, wall PROVEN — repeat after each restart | `gbwr:346`, `login-portal-registry.ts:66` |
| 4 | Scan the **WhatsApp Web QR** once | WhatsApp inbound watch + group-capable ack release (persists) | `whatsapp-web-dom.ts:76` |
| 5 | **Full Disk Access** for the process running Solomon | iMessage inbound watch + chat.db-verified sends | `imessage-inbound-watcher.ts:30` |
| 6 | **Automation/Accessibility** for osascript → Messages | iMessage/SMS ack release | `mac-device-actuator.ts` |
| 7 | **Google OAuth** (read-only scopes) registered + consented | Gmail ingestion + morning briefing; wall TOKEN_READY | `connector-oauth-runtime.ts` |
| 8 | **Bind each merchant** to its connector (`POST /api/merchant-portfolio/:id/connectors`) | per-merchant PROVEN/DEGRADED wall status | `merchant-portfolio.ts:274` |
| 9 | Store the **Clover API credential** (sealed) if using the API lane | governed Clover read/apply/refund | `connector-orchestration.ts:311` |
| 10 | Arm: `POST /api/comms/autopilot {armed:true}`; release: `POST /api/comms/acks/release {operatorConfirmed:true}` | the watch loop + real outbound acks | `routes/comms.ts:29,55` |

Email **sending** additionally needs a send-capable Google scope AND `COMMS_SEND_ENABLED=true`, but
there is no production caller of `sendGovernedReply` yet — that grant currently unlocks nothing
end-to-end (see gaps).

---

## 4. Gaps to close

**Fixed since the sweep (✅):**
- ✅ **report-empties-ack-queue** (was BLOCKER) — a report used to erase the release queue; `reportedAt`
  is now orthogonal to the ack lifecycle. Proven: `test:comms-autopilot`.
- ✅ **duplicate-acks-per-poll** — the iMessage watcher now dedups per thread against the ledger, not
  per poll batch.

**Fix before launch:**
- **single-browser-slot-vs-held-live-contexts** (HIGH, `browser-instance-mutex.ts:41`) — the single
  Chromium slot collides with held-open live portal contexts, so opening a second portal (Clover +
  WhatsApp together) can stall up to 10 minutes. Exempt held-live contexts from the slot; cap
  concurrent live contexts; return AWAITING_LOGIN immediately when the slot is busy.
- **no-npm-proof-for-autopilot** (HIGH) — the autopilot spine had zero proofs. Partly closed by
  `test:comms-autopilot`; still add watcher (chat.db fixture), boot-resume, and 409-gate coverage.
- **voice-path-not-wired** (HIGH, `App.tsx:1261`) — spoken "handle my comms" / "solomon report" /
  "send the acks" never reach the autopilot in the packaged app; only typed commands do. Run
  `classifySurfaceCommand` in the transcript subscriber before the governed POST. (The terse-contract
  work wired the packaged **details** command this way — extend the same seam to these four.)
- **release-bypasses-send-gates** (HIGH, `comms-autopilot.ts:240`) — ack release drives the actuator
  with only the 409 body flag: no release switch, no in-flight lock, no idempotency. Consult
  `deviceCommsSendEnabled()`, take a per-tenant mutex, transition ACK_QUEUED → ACK_SENDING, ledger
  each attempt — before any real-merchant test of the release lane.

**Fix after the first merchant:**
- **crm-wall-binding-key-coupling** (MEDIUM, `crm-wall.ts:130`) — the wall keys every Clover merchant
  to the `default` portal account and lowercases the connection id while the portal keeps case;
  honest per-merchant status breaks once more than one Clover merchant is bound.
- Plus 45 lower-severity items carried unverified in the sweep (durability of grant stores, Alibaba
  connector uncalled, packaged model pinning, and similar) — revisit as the surface they touch is
  exercised.

---

## 5. Proof run order (hermetic-first, standalone)

Run one at a time; a green run of the hermetic block is the real launch-readiness signal on 8 GB.
`test:all` is flaky under load — do not trust the aggregate; run these standalone.

1. **Status + gates** — `test:run-all-status`, `test:acceptance-harness-gate`,
   `test:release-dependency-closure`, `test:packaged-module-closure`, `test:deployment-posture`,
   `test:speech-readiness`.
2. **Governance** — `server test:security`, `server test:outbound-gating`, `test:guardrail-rails`,
   `test:guardrail-adversarial`, `test:veto-collapse`, `test:fail-closed-reversibility`,
   `test:execution-graph-external-approval`, `test:autonomy-graduation`, `test:mission-action-ledger`,
   `test:evaluate-governed-trace`.
3. **Money boundary** — `test:pci-card-data-boundary`, `test:payment-entitlement-automation`,
   `test:tenant-isolation`, `test:credentials-vault`, `test:credential-access-gate`.
4. **Connectors** — `test:vault-credential-login`, `test:governed-portal-keepalive`,
   `test:governed-portal-patchright`, `test:connector-oauth-onboarding`,
   `test:connector-permission-grants`, `test:connector-orchestration`,
   `test:connector-capability-readiness`, `test:governed-fetch-ssrf`, `test:native-web-fetch`.
5. **Clover / merchant** — `test:clover-menu-read-snapshot`, `test:clover-modifier-group-write-lane`,
   `test:clover-sandbox-onramp`, `test:merchant-portfolio-control-plane`,
   `test:crm-merchant-flagship-functional`.
6. **Comms** — `test:comms-send-gate`, `test:comms-triage`, `test:comms-briefing`,
   `test:comms-reply-composer`, `test:comms-morning-loop`, `test:comms-turn`, **`test:comms-autopilot`**.
7. **Surface / answer** — **`test:terse-answer-contract`**, plus the evidence/engine graph proofs.
8. **Knowledge** — **`test:agentic-engineering-corpus`**.
9. **Install-gated** (name the install): the Ollama-touching, Blender/Godot media, and voice-runtime
   proofs — run only after that dependency is installed.
10. **Host-bound** (the operator checklist, section 3): Full Disk Access, Google OAuth, WhatsApp QR,
    Clover sign-in — verified live in one sitting, not by a script.

---

## 6. Foundry-parity — honest

Solomon already has, and can prove, the pieces Palantir Foundry sells as an ontology + governed
operational apps, but **local-first on 8 GB and sovereign**: typed operational objects and merchant
twins; a governed connector estate with propose → confirm → execute; an outcome router and engine
tandem; a governance spine with lineage, vetoes, and an approval gate that an agent cannot self-clear
for money; operational apps (the Decision Console, the CRM command wall) driven by real data; and a
local knowledge layer. Where it is behind: multi-merchant connector health, a proven live Clover
write, the voice path into the autopilot, and a built-and-signed packaged artifact. Those are the
launch gaps above — not missing architecture.
