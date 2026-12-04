# Outbound slice 2: build plan (ARCHITECT)

Date: 2026-10-06. Branch `claude/outbound-slice2`, stacked on slice 1 (`3b48a59a`). **Slice 2 still transmits nothing.** Approval stays "approved, not sent", and dispatch is slice 3. Nothing activates until the owner sets `SOLOMON_OUTBOUND_DAILY=1`, and even then nothing becomes eligible until a verifier seam is approved (default `verifyEmail` is absent, so every verdict is `unknown`, `daily-job.ts:220`).

## 1. Verified repo facts (read 2026-10-06)

| # | Fact | Where | Consequence |
|---|---|---|---|
| F1 | Owner-only routers mount after the global `localProcessMutationGuard` like this: `app.use('/api/x', authSessionMiddleware, requireRoles(['ROOT']), express.json(...), lazyRouter(...))`. The loopback owner is ROOT with no token. | `index.ts:1455` (guard), `:1495` (feature-watch), `:352` lazyRouter, `account-auth.ts:97,127,145` | `/api/outbound` mounts the same way, next to `:1495`. |
| F2 | The tenant comes from `requireBoundTenantIdFromRequest(req,res,{includeBody,includeQuery})`, which pins it to the session's `defaultTenantId`. A mismatch gives 403 via `sendTenantAccessDenied`. The actor is `getAuthenticatedSession(res).account.id`. | `tenant-context.ts:53,94`, `routes/feature-watch.ts:35,40-45` | Copy feature-watch exactly. Never trust a body `tenantId`. |
| F3 | CSRF and origin: `loopbackRequestGuard` runs first in local mode (`index.ts:603`). Mutations under `GUARDED_MUTATION_PREFIXES` or `EXTRA_GUARDED_PREFIXES` need the desktop nonce or a bearer. Stop routes are `GUARD_EXEMPT`. | `contracts.ts:228,236`, `local-guard.ts:26,43,86-100` | Add `/api/outbound` to `EXTRA_GUARDED_PREFIXES` and `/^\/api\/outbound\/stop\/?$/` to `EXTRA_GUARD_EXEMPT`. |
| F4 | LPG-02 inventories routers that read a body confirm flag (`confirmed`, `operatorConfirmed`…). **Baseline is 36/37:** the one failure, `crm-spine.ts`, was there before this work. | `guard-waivers.ts`, `tests/local-process-guard` | Outbound bodies carry `{batchId, manifestHash}` and never a confirm flag. Do not chase the existing failure. |
| F5 | SSE uses `streamSnapshots(res,{event,snapshot,subscribe})`: one snapshot on connect, one per change, 15 s `: keep-alive`. Feature-watch keeps a listener `Set` and the route subscribes to it. | `snapshot-event-stream.ts:5-50`, `feature-watch.ts:166-172`, `routes/feature-watch.ts:47-58` | `/events` uses `streamSnapshots`, with event name `outbound`. |
| F6 | The app reads SSE through `openAuthedEventStream(url, getStoredSessionToken)`, which is fetch-based (it sends the bearer header; it is not `EventSource`). Posts carry `x-tenant-id` and a bearer. | `FeatureWatchCard.tsx:19-22,46`, `dashboard/authedEventStream.ts` | Both the pill and the takeover use it. |
| F7 | Error→status convention: `{ok:false,error:CODE,message}` with 400/404/409/422/500. `outboundTransaction` wraps thrown errors as `FAIL_CLOSED: …`. | `routes/feature-watch.ts:69-73`, `store.ts:145` | Match codes with `\bCODE\b` inside `error.message`, not equality (§3.3). |
| F8 | Every outbound state change goes through `outboundLedger()`: stop, arm, trip, stage, drop, approve, refuse, expire, declare, suppress. | `store.ts:151`, grep of all `outboundLedger(` calls | One hook point for SSE change notifications. |
| F9 | Voice: `planRoute('crm')` → `planCrm` (`route-dispatch.ts:1123`). That function first awaits `crmToolCatalog` (network) and only then parses engines (`:1150`). `planCrmEngine` returns `RONIN_NOT_CONNECTED` when no CRM is configured (`:1490`). | `route-dispatch.ts:385,1123-1151,1488-1490` | Intercept outreach at the **top** of `planCrm`, before `resolveRoninCrm`, so local commands never touch the CRM. |
| F10 | Routing: `preciseDeterministicRoute` returns `crm` for any non-null `parseCrmEngineCommand`. It runs early in `inferEngineRoute`, ahead of God's Eye and research. **Measured today:** "show me today's outreach" goes to `research`, "send all" and "stop outreach" go to `unknown`. | `governed-voice-workflow.ts:927-948,1076` | Add the outreach kinds to `CrmEngineCommand` so every phrase routes `crm` (precise). |
| F11 | **"Go ahead" re-plans from the transcript.** `PendingIntent` stores only `{route, transcript, proposalSpoken}`, and the confirmed run calls `planRoute(route,{transcript})` again. A hash captured in the proposal's closure is therefore **re-read at go-ahead**, not the one the owner heard. | `pending-intent.ts:35-42,76`, `governed-conversation-service.ts:2603-2620,2856` | Add a `binding` field to the pending intent (§3.5). |
| F12 | READY plans in the `crm` lane are proposals. `runOnCommand:true` runs on the proposing turn only when the principal may commit and the voice is verified. An unverified voice on `crm` gets `OWNER_REQUIRED_ROUTE_LINE`. | `route-dispatch.ts:197-203`, `governed-conversation-service.ts:2810-2818`, `tests/revenue-operator/run.ts:253-262` | Stop and drop use `runOnCommand`. Send-all and re-arm need "go ahead". |
| F13 | CRM phrases already in use: approve wholesale, approval or revenue batch (`crm-engines.ts:68,218`); stop the revenue workflow (`:219`); `(pause\|stop…) X campaign` (`:240`); `my/the (outreach )campaigns` read (`:301`). | `crm-engines.ts` | Every new phrase says outreach or outbound, or is a bare whole-utterance phrase. Stop must not match when "campaign" follows. |
| F14 | **Stand down:** `ControlSurfaceDock` → `disarmControl()` (`controlApi.ts:206`) → `POST /api/control/disarm` (`routes/control-surface.ts:157`) → `broker.setArmed` → `ArmingController.setArmed`, whose disarm branch is `arming.ts:50-72`. The voice "stand down" (`interceptor.ts:203`) and the rate-limit auto-disarm (`broker.ts:330`) land in the same place. | as cited | Hook `arming.ts`'s disarm branch so every stand-down stops outbound. Arming never touches it. |
| F15 | Timer pattern: an unref'd `setInterval` or `setTimeout` with `stop()` and `tick()` seams, started in the `app.listen` callback and gated by env. SIGTERM runs the `exit` hooks (`index.ts:199-202`). Nothing awaits timers on shutdown. | `reminder-scheduler.ts:42-55`, `feature-watch.ts:821-857`, `index.ts:1826-1834,1846` | The tick copies feature-watch: lazy import in the listen callback. |
| F16 | `registerOutboundJobs` takes **static** `mailboxes` and `senderIdentity`, plus a `readCrmDeliverability()` that receives **no tenant**. `yourBusiness` and `segments` come from the job payload. `runDailyOutboundJob` calls `checkAndTripOutbound` **before** checking for ARMED, so a STOPPED tenant with a null readout becomes TRIPPED. | `daily-job.ts:76-79,166-171,378-395` | Extend the registration to read per-tenant config and the CRM per tenant, and skip any tenant that is not ARMED (§5). |
| F17 | `scheduleDeterministicJob` de-duplicates by `scheduleKey` among jobs that are not COMPLETED or CANCELLED. The unique index on `(tenantId, scheduleKey)` means a COMPLETED row **blocks** re-creation. No production code creates scheduled jobs today. | `scheduler.ts:22-62`, `db.ts:2155`, grep | The tick creates one recurring job per configured tenant and catches the unique-index error. |
| F18 | `RoninCrm.revenueReadiness()` → `.deliverability`. When the CRM lacks `revenue_readiness`, it falls back to a readiness with `deliverability:null`. It **throws** when the fallback reads fail. `resolveRoninCrm` returns null for any tenant other than `RONIN_CRM_TENANT` (default `primary`) and when nothing is configured. Calls go through `policedCaller` (`assertOutboundChannelAllowed('crm')`). | `ronin-crm-mcp.ts:253-276,370,392,450-453` | null, throw and fallback all trip the stop (`sendsHoldReason(null)`, `revenue-operator.ts:218`). |
| F19 | Takeover precedent: the console returns early with `machineNav` → **briefing** (`data-machine-board="briefing"`) → pinned evidence → evidence. The briefing opens from an answer payload threaded through `App.tsx:1066,1132,1410`. Both the voice and typed paths store `answer.query`. | `DecisionConsoleOrbAnswer.tsx:197-235`, `App.tsx:1418-1435` | The outreach takeover opens from `answer.query`. This needs no new turn field, so control-turn-integration T7a is unaffected. |
| F20 | ML-02 needs these strings in the console: `machineAnswer && answer ? (`, followed within 200 chars by `<EvidenceMachine view={toEvidenceView(answer)}`, plus `<WorkflowMapMachine onDismiss=`, `<CodegenMachine tile={codegenTile}` and `<TitanMachine tile={titanTile}`. The strings `ConcurrentTurnTiles` and `TaskCockpit` must appear **nowhere**, comments included. ML-04 needs `<EngineBar />` and `runEnginePickCommand(` in App.tsx, and `getOperatorEngineRoutes(input.tenantId)` in governed-conversation-service. The total is hard-coded as `/5`. | `tests/machine-board-lock/run.ts:20-25,33-37,43` | The ML-06 edit must also change `/5` to `/6`. |
| F21 | Machine primitives: `MachineRoot`, `MachineFrame`, `MachineBar` (plain, paper, alert, solid-alert), `MachinePanel`, `MachineProgress`, `FeedTile` (`tone`, `onOpen`, Enter/Space), `Bracket` (amber), `MachineTag` (live, alert), `MachineStatus`. The `.m-btn*` rules are **not** scoped under `.machine`. | `Machine.tsx:11-91`, `machine.css:18,138-142` | Add `.m-btn--alert` after `machine.css:142`. |
| F22 | Fixed overlays: the dock sits at bottom 16 / right 16 with z 2147483000 and publishes `--solomon-dock-safe-right`. The voice strip is 28 px at z 60 along the bottom. FeatureWatchCard sits at top 64 / right 16, z 44. | `ControlSurfaceDock.tsx:139`, `dockSafeArea.ts:15-19`, `VoiceReadinessBar.tsx:19`, `FeatureWatchCard.tsx:211-215` | Pill goes at `bottom:44px; right:calc(16px + var(--solomon-dock-safe-right,0px)); z:44`. |
| F23 | The app **mirrors** `contracts/` and never imports it (`app/src/lib/types.ts:1530`). The server includes `../contracts` (`server/tsconfig.json:15`). View modules define their own `*Wire` types and parse defensively (`featureWatchView.ts`). | as cited | The server owns `contracts/outbound-wire.ts`. The UI mirrors it in `outboundBatchView.ts`. |
| F24 | App tests run with `node --experimental-sqlite ./server/node_modules/tsx/dist/cli.mjs --tsconfig app/tsconfig.json tests/<x>/run.ts` (`package.json:598`). They import pure `.ts` only and check `.tsx` by **source text**, because CSS imports cannot load in Node. App typecheck is `app/node_modules/.bin/tsc --noEmit -p app/tsconfig.json`: exit 0, 22 s, today. | `tests/briefing-machine/run.ts:1-30` | Same pattern. |
| F25 | Baselines (run today): machine-board-lock 5/5, outbound-ledger 54/54, ronin-crm 75/75, crm-engines 16/16, revenue-operator 26, control-surface-authority 103/103, pending-production 14/14, briefing-machine 23. **Already failing:** local-process-guard 36/37 (LPG-02, crm-spine) and control-turn-integration 52/53 (T7a golden is missing `statusBrief`). | runs above | A builder's proof must show these numbers unchanged. |

## 2. Doc corrections (docs vs code)

1. **Hash binding (arch §4, ux §6).** "go ahead approves the hash that was read back" does not hold with the current machinery (F11). It needs §3.5. The **wholesale** approval (`route-dispatch.ts:1648-1662`) has the same latent gap. Its test, RC (`tests/ronin-crm/run.ts:192-197`), calls the closure directly and never runs the turn, so it does not catch it. This is a follow-up: one line, `binding: hash`, once §3.5 lands.
2. **Pill placement (ux §5).** "fixed bottom-right (right:16, bottom:16)" puts the pill under the ControlSurfaceDock and the voice strip (F22). Use the F22 placement.
3. **CSS selector (ux §5).** The doc says `.machine .m-btn--alert`, but the existing button rules are unscoped `.m-btn*` (F21). Add `.m-btn--alert` beside them.
4. **Daily-job registration (arch §5.7, qa).** It cannot serve production as written: static config and a tenant-less CRM getter (F16). It also trips STOPPED tenants every morning. Fix in §5.
5. **Bare voice phrases (ux §6).** A bare "why is Bravo held?" would steal general questions. A bare "drop Acme" would steal any "drop X". Narrowed in §4.
6. **Opening the takeover (ux §1/§3).** No payload exists to open it. It opens from `answer.query` (F19). The status-brief OUTREACH card (ux §2.2) is **deferred**: it is outside the slice 2 list, and `tests/status-brief` pins the segments.
7. **CLAUDE.md / AGENTS.md takeover list.** Adding "Outreach (only while the batch is open)" is the **operator's** edit. Builders must not edit CLAUDE.md or AGENTS.md (ML-05 reads AGENTS.md).

## 3. Shared wire contract (`contracts/outbound-wire.ts`, types only; the server writes it, the UI mirrors it verbatim)

### 3.1 Snapshot
```ts
export interface WireRate { numerator: number; denominator: number }
export interface WireReceipt { leadEngineRunId: string | null; verifierChecks: number; verifierCostMicros: number; modelCalls: number;
  expected: { basis: string; numerator: number; denominator: number } | null }
export interface WireItem { number: number /* 1-based, batch order = voice "number N" */; itemId: string; kind: 'FIRST_TOUCH' | 'BOOKING_REPLY';
  segmentId: string; campaignId: string; contactKey: string; to: string; mailboxId: string | null; plannedAt: string | null;
  subject: string; body: string /* frozen body, footer included */; evidence: string[]; receipt: WireReceipt }
export interface WireHeld { contactKey: string; address: string | null; reason: string }
export interface OutboundSnapshotWire {
  schema: 'outbound-v1'; generatedAt: string; preparedFor: string /* today, Phoenix */;
  configured: boolean;   // an ob_config row exists; the pill hides when false
  config: { missing: string[]; mailboxes: number; segments: number; bookingLink: boolean };
  control: { state: 'ARMED' | 'STOPPED' | 'TRIPPED'; reason: string; changedBy: string; changedAt: string; armedAt: string | null };
  batch: null | { batchId: string; preparedFor: string; status: 'STAGED' | 'BLOCKED_COMPLIANCE' | 'APPROVED'; manifestHash: string;
    createdAt: string; expiresAt: string; items: WireItem[]; screenedOut: WireHeld[]; totals: WireReceipt & { leadEngineRuns: number };
    senderIdentity: { fromName: string; postalAddress: string; unsubscribeLine: string };
    blockedWhy: string | null /* e.g. 'POSTAL ADDRESS NOT SET' */; approvedBy: string | null; approvedAt: string | null };
  stop: { tripped: boolean /* control.state==='TRIPPED' */; reason: string | null; bounce: WireRate /* local window since armedAt */;
    complaints: number; window: 50; maxBounceRate: 0.03; absoluteBounces: 3 };
  tests: Array<{ segmentId: string; campaignId: string; status: 'ACTIVE' | 'KILLED' | 'VOLUME_REACHED';
    verdict: 'INSUFFICIENT_SAMPLE' | 'CONTINUE' | 'KILL' | 'VOLUME_REACHED'; sent: number; testVolume: number;
    rule: string | null /* 'bounceRate > 3% (min 20)' */; positiveReplies: WireRate }>;
  expiredYesterday: number;   // items in yesterday's never-approved batch
}
```
The snapshot is built by `buildOutboundSnapshot(tenantId)` in `runtime/outbound/snapshot.ts`. It is a **pure read**: it uses `evaluateStopConditions(loadStopWindow(...))` and **never** `checkAndTripOutbound`, so a GET cannot trip. It makes no CRM call.

### 3.2 Routes (`/api/outbound`, ROOT, guarded except `/stop`)
| Method + path | Body | 200 `data` |
|---|---|---|
| GET `/snapshot` | none | `OutboundSnapshotWire` |
| GET `/events[?view=board]` | none | SSE `event: outbound` + `data: <OutboundSnapshotWire>` on connect and on every change. `view=board` registers board presence while the stream is open. |
| POST `/batch/approve` | `{batchId, manifestHash}` | `{approval: OutreachBatchApproval (transmitted:false), snapshot}` |
| POST `/batch/drop` | `{batchId, itemId, manifestHash}` (a hash that is not current gives 409 MISMATCH) | `{batchId, manifestHash, itemCount, snapshot}` |
| POST `/stop` | `{reason?}` | `{control, snapshot}`. Idempotent. Guard-exempt. |
| POST `/arm` | `{readback}` (the trip reason as displayed) | `{control, snapshot}`. 409 when the config is incomplete. |
| GET `/config` | none | `{config: OutboundConfig \| null, version, missing[]}` |
| PATCH `/config` | any subset of `{senderIdentity, yourBusiness, mailboxes, bookingLink, segments}` | `{config, version, missing}` |
| POST `/tests` | `{segmentId, campaignId, hypothesis, testVolume, rules: KillRule[]}`; the segment must be in config | 201 `{declaration}` |

### 3.3 Error codes → HTTP status (`mapOutboundError`, matched with `\bCODE\b`)
- **400:** INVALID_BODY, CONFIG_INVALID (with `field`), DECLARATION_NEEDS_SEGMENT_AND_CAMPAIGN, HYPOTHESIS_REQUIRED, TEST_VOLUME_OUT_OF_RANGE, NO_KILL_RULES, INVALID_KILL_RULE, TEST_VOLUME_BELOW_MIN_SAMPLE, *_REQUIRES_A_NAMED_HUMAN.
- **401 and 403:** come from middleware: TENANT_ACCESS_DENIED, `forbidden`, `operator_principal_required`.
- **404:** BATCH_NOT_FOUND, ITEM_NOT_FOUND.
- **409:** OUTBOUND_STOPPED, STOP_CONDITION_TRIPPED, BATCH_NOT_STAGED, BATCH_EXPIRED, BATCH_MANIFEST_MISMATCH, BATCH_EMPTY, DRAFT_ALREADY_BATCHED, ARM_READBACK_MISMATCH, OUTBOUND_NOT_CONFIGURED, SEGMENT_NOT_CONFIGURED, DECLARATION_IMMUTABLE, DECLARATION_AFTER_RESULTS, CONFIG_CONFLICT.
- **422:** COMPLIANCE_INCOMPLETE, BATCH_CONTAINS_INELIGIBLE.
- **500:** OUTBOUND_UNAVAILABLE (logged).

### 3.4 Config (`ob_config`, recommended over a new settings store; no general tenant settings store exists, only `cs_mac_settings`)
- **Table.** Add to `ensureOutboundTables()` in `store.ts`: `ob_config(tenant_id, version INTEGER, config_json, config_hash, changed_by, changed_at, PRIMARY KEY(tenant_id, version))`. It is **append-only** (insert version+1, never UPDATE or DELETE), and the latest version is current.
- **Audit.** Each write logs `outboundLedger` ACTION `outbound.config.set {version, configHash, changed:[keys]}`. Field values are never logged.
- **Shape.** `OutboundConfig = {schema:'outbound-config-v1', senderIdentity, yourBusiness, mailboxes: MailboxConfig[], bookingLink: string|null, segments: SegmentPlan[]}`.
- **Validation (pure, `validateOutboundConfig`):**
  - Identity fields must be `headerSafe`-clean, at most 200 chars, with no CR/LF.
  - At most 5 mailboxes, each with a valid address, `dailyCap` 1..50, `minSpacingSec` ≥ 60, window 0..1440 with start < end, and `utcOffsetMinutes` defaulting to −420.
  - `bookingLink` must be https and at most 500 chars, or null.
  - At most 10 segments, with ids matching `/^[a-z0-9][a-z0-9-]{0,40}$/`. `target` and `area` must be non-empty, at most 120 chars.
- **Missing fields.** `missing[]` lists unset `senderIdentity.*`, `yourBusiness`, `mailboxes`, `segments`. Arming requires `missing.length===0`.
- **Helpers.** `listConfiguredTenants()` feeds the tick.

### 3.5 Readback binding (generic, four small edits)
- **Types.**
  - `RoutePlan` READY gains `binding?: string`: the exact payload the proposal read back.
  - `RouteDispatchContext` gains `confirmedBinding?: string`. Only the go-ahead re-plan sets it.
  - `PendingIntent` gains `binding?: string`.
- **Wiring in `governed-conversation-service.ts`.**
  - `:2856`: `rememberIntent(…, binding: plan.binding)`.
  - `:2616`: `planRoute(…, confirmedBinding: pending.intent.binding)`.
- **Rule.** A planner that sets `binding` must act on `ctx.confirmedBinding` when it is present, and never on a fresh read.
  - For outreach send-all, the binding is `${batchId}:${manifestHash}`. A drop makes a new `batchId` (`outreach-batch.ts:225`), so a go-ahead after a drop is refused with BATCH_NOT_STAGED.
  - For re-arm, the binding is `control.reason`.

## 4. Voice phrase table (parse: `runtime/outreach-voice.ts`, pure; called first in `crm-engines.parseSingle`)
**Guards.** `REVENUE_NEGATED` and `HOW_TO_QUESTION` give null. Stop never matches when followed by `campaign`. Writes join `ENGINE_WRITE_KINDS`.

| Utterance | Kind | Board open needed | Plan (`runtime/outreach-voice-plan.ts`) |
|---|---|---|---|
| "show me today's outreach", "show me the outreach batch", "what's in the outreach batch", "open today's outreach" | `outreach-show` | no | ANSWER (engine-report): "N ready, M held… batch XXXXXXXX". `evidence` = the batch. The UI opens the takeover from `answer.query`. |
| "send the outreach batch", "approve the outreach batch", "approve today's outreach", "send all outreach" | `outreach-send-all` | no | READY with `binding`. Readback: "Send exactly these N outreach emails from a@ and b@, the first at 9:00 AM, batch xxxxxxxx? Approval sends nothing. Say go ahead." |
| whole-utterance "send all" or "send them all" | `outreach-send-all{bare}` | yes; otherwise ANSWER "Send all of what? Say show me today's outreach first." | same |
| whole-utterance "drop number 3" or "drop #3" | `outreach-drop{index}` | yes; otherwise "Drop number 3 of what?" | READY `runOnCommand`. Re-freezes and speaks the new count and hash. |
| "drop number 3 / drop Acme from the outreach batch", "take Acme out of the outreach batch" | `outreach-drop{index\|name}` | no | same. A name matches subject, `to` or contactKey; more than one match → "Which one?" |
| "why is Bravo held out/back", "why is Bravo held out of the outreach batch" | `outreach-why-held{name}` | no | ANSWER: plain-words reason from `screenedOut` |
| "stop outreach", "stop outbound", "stop all sending", "pause outreach", "stop sending outreach" | `outreach-stop` | no | READY `runOnCommand` → `stopOutbound(t, userId, 'voice')`. "Outbound is stopped. Your queue is kept. Say stop the revenue workflow to pause the CRM's campaigns too." |
| "re-arm outreach", "rearm outbound", "arm outreach" | `outreach-rearm` | no | READY. `binding = control.reason`, and the reason is spoken. Go-ahead → `armOutbound(t, userId, binding)`. |
| "stop the revenue workflow" (existing) | unchanged | n/a | The existing `execute` calls `stopOutbound` **before** `ronin.stopRevenueWorkflow()` (`route-dispatch.ts:1617`). |

**Go-ahead outcomes.**
- Success: "Approved N outreach emails, batch xxxxxxxx. Nothing has been sent yet."
- Hash changed: "That batch changed after I read it back. Nothing was approved. Say send all to hear it again."
- Every other refusal code gets one plain sentence ending "Nothing was approved."

## 5. Tick design (`server/src/runtime/outbound-daily-tick.ts`, OUTSIDE `runtime/outbound/` because it imports `ronin-crm-mcp`)
**API.** `startOutboundDailyTick({env, intervalMs, firstDelayMs, autoStart, deps})` returns `{started, reason, tick(now?), stop()}`.
- **Gate.** Anything other than `env.SOLOMON_OUTBOUND_DAILY==='1'` returns `{started:false, reason:'SOLOMON_OUTBOUND_DAILY is not 1'}`, with no handler and no timer.
- **Interval.** Default 60 s, first run 120 s after launch (voice first), unref'd. `SOLOMON_OUTBOUND_TICK_MS` overrides, with a floor of 15 000.

**Start-up.** Register once: a second start is idempotent (catch HANDLER_ALREADY_REGISTERED). The registration is `registerOutboundJobs({ loadRunConfig: (t) => config → {yourBusiness, segments, mailboxes, senderIdentity} | null, readCrmDeliverability: defaultReadCrmDeliverability, findLeads?, verifyEmail? })`.
- `defaultReadCrmDeliverability(t)`: `resolveRoninCrm(t)`. A null CRM returns null. Otherwise `(await withTimeout(crm.revenueReadiness(), 20_000)).deliverability`. A throw becomes null, and null trips the stop (F18).

**Each tick.** Skip it if the previous cycle is still running. Then:
1. For each tenant in `listConfiguredTenants()` whose control is ARMED, call `scheduleDeterministicJob({jobType: OUTBOUND_DAILY_JOB_TYPE, scheduleKey: dedupeKey: 'outbound.daily-stage', timezone: 'America/Phoenix', runAt = nextRunAt = nextOutboundDailyRunAt(now), payload: {}})`.
   - On first creation, log DECISION `outbound.daily-job.scheduled`.
   - A unique-index failure caused by a COMPLETED row is logged and skipped (F17).
2. `await runScheduledHandlerCycle(now)`.

**Edits to `daily-job.ts`.**
- `OutboundJobRegistration` gains `loadRunConfig?`. `readCrmDeliverability` gets a `tenantId` parameter, which stays compatible with zero-argument callers.
- `mailboxes` and `senderIdentity` become optional when `loadRunConfig` is set.
- The handler checks `getOutboundControl(job.tenantId).state !== 'ARMED'` first. If so, it logs DECISION `OUTBOUND_STOPPED`, returns, and reads no CRM. This fixes F16, and H01–H04 keep passing.
- Without a config the handler throws `OUTBOUND_NOT_CONFIGURED`, and the registry records the failure.

**Mount.** In the `index.ts` listen callback after feature-watch (`:1846`): `void import('./runtime/outbound-daily-tick.js').then((m) => m.startOutboundDailyTick()).catch(log)`.

**Known limit (unchanged).** A crash mid-handler leaves the job LEASED. The tick logs a LEASED outbound job older than 2 h as a ledger DECISION `outbound.daily-job.stuck` and does not reclaim it.

## 6. SERVER work package (builder S). Owns exactly these files
**New:**
- `contracts/outbound-wire.ts`
- `server/src/runtime/outbound/{config.ts, snapshot.ts, events.ts, board-presence.ts}`. `events.ts` provides `onOutboundChanged(tenantId, fn)` and `notifyOutboundChanged(tenantId)`, coalesced with `setImmediate` so readers see committed state. `board-presence.ts` provides `openBoardPresence(t)` → release, and `isBoardOpen(t)`.
- `server/src/routes/outbound.ts`
- `server/src/runtime/{outreach-voice.ts, outreach-voice-plan.ts, outbound-daily-tick.ts, outbound-stand-down.ts}`
- `tests/{outbound-routes, outbound-voice, outbound-tick, outbound-wire-contract}/run.ts`

**Edited:**
- `runtime/outbound/store.ts`: `ob_config` DDL, and `notifyOutboundChanged` inside `outboundLedger`.
- `runtime/outbound/kill-rules.ts`: `listSegmentTests`.
- `runtime/outbound/daily-job.ts` (§5).
- `runtime/crm-engines.ts`: union kinds, `ENGINE_WRITE_KINDS`, first line of `parseSingle`.
- `runtime/route-dispatch.ts`: intercept at the top of `planCrm`; `binding` and `confirmedBinding` types; revenue-workflow stop.
- `runtime/pending-intent.ts`: `binding`.
- `runtime/governed-conversation-service.ts`: the two lines in §3.5. Keep the ML-04 string intact.
- `runtime/control-surface/authority/arming.ts`: `export function onStandDown(fn)` plus a listener `Set`, called inside a try/catch after the disarm persists.
- `runtime/control-surface/authority/local-guard.ts`: the F3 prefix and exemption.
- `server/src/index.ts`:
  - mount `/api/outbound` after `:1495` (F1);
  - call `registerOutboundStandDown()` right after `registerAuthoritySpine()` (`:1458`);
  - start the tick (§5).
- `package.json`: all new scripts, **including the UI's** `test:outbound-batch-view` (scripts are strings, so this keeps package.json single-owner).

**Stand-down hook.** `outbound-stand-down.ts`: `onStandDown(({tenantId,userId,reason}) => stopOutbound(tenantId, userId, \`stand down (${reason})\`))`. It is one-way: TRIPPED stays TRIPPED, and arming never re-arms outbound.

**R04 still holds:** no new file under `runtime/outbound/` imports gmail-send-transport, ronin-crm-mcp, comms-send-gate, a socket module, or `fetch(`.

**Server tests** (each script is `node --experimental-sqlite ./server/node_modules/tsx/dist/cli.mjs tests/<x>/run.ts`. They are hermetic and use the `tests/feature-watch/run.ts:347-394` harness with a fake `res.locals.authSession`. A fetch spy stays at 0, and every transport and CRM write spy stays at 0.)

**`test:outbound-routes`:**
- **OR01:** a fresh tenant snapshot has `outbound-v1`, STOPPED, batch null, `configured:false`.
- **OR02:** the first SSE frame matches `^event: outbound\ndata: {"schema":"outbound-v1"`. POST `/stop` after arm pushes a frame with STOPPED. `view=board` makes `isBoardOpen` true, and closing the stream makes it false.
- **OR03:** a PATCH with an http booking link, cap 500 or a CRLF fromName gives 400 CONFIG_INVALID with the field. A valid PATCH gives version 1 and then 2, plus one `outbound.config.set` ledger row each. The config source has no `DELETE` or `UPDATE`.
- **OR04:** arm with an incomplete config gives 409 OUTBOUND_NOT_CONFIGURED. A complete config gives ARMED. From TRIPPED, a wrong readback gives 409 and the right one gives ARMED.
- **OR05:** POST `/tests` gives 201. A repeat gives 409 DECLARATION_IMMUTABLE. Volume 0 gives 400. An unknown segment gives 409 SEGMENT_NOT_CONFIGURED.
- **OR06:** approve with a wrong hash gives 409 and 0 APPROVED events. The right hash gives 200, `transmitted:false`, N APPROVED events and 0 SENT.
- **OR07:** drop gives a new id and hash, the old batch becomes SUPERSEDED, and approving with the old hash gives 409 BATCH_NOT_STAGED.
- **OR08:** another `x-tenant-id` gives 403. A role of CUSTOMER behind `requireRoles(['ROOT'])` gives 403.
- **OR09:** `isGuardedMutation('POST','/api/outbound/batch/approve')` is true and `…/stop` is false. A source check confirms the `index.ts` mount line comes after the guard line, with `authSessionMiddleware, requireRoles(['ROOT'])`.
- **OR10:** with `registerAuthoritySpine({startTimers:false,bootExpiry:false})` and `registerOutboundStandDown()`, an ARMED outbound plus `broker.setArmed(false)` gives STOPPED with a reason containing "stand down". `setArmed(true)` by the owner leaves it STOPPED. A TRIPPED outbound stays TRIPPED.
- **OR11:** the R04 import scan passes over every file in `runtime/outbound/` plus `scheduled-job-handlers.ts`.
- **OR12:** a `mapOutboundError` table test covers every code in §3.3, including a `FAIL_CLOSED: …DRAFT_ALREADY_BATCHED` message giving 409.

**`test:outbound-voice`:**
- **VO01:** every phrase in §4 parses to its kind. "don't send the outreach batch", "how do I stop outreach" and "stop the outreach campaign" do not parse to outreach kinds (the last stays CRM `outreach` pause). "show me the outreach campaigns" stays `campaigns`. The ronin-crm RC phrases are unchanged.
- **VO02:** `inferWorkflowRouteDetailed(p).route === 'crm'` for every §4 phrase.
- **VO03:** show gives an ANSWER with the counts, and the `RoninCrm` fake sees 0 calls.
- **VO04:** send-all gives READY with the readback (count, mailbox, slot, `hash.slice(0,8)`, "sends nothing") and `binding===batchId:hash`. Nothing is executed.
- **VO05:** the live turn (`runGovernedConversationTurn` as in `tests/revenue-operator/run.ts:234`):
  - propose, then `dropBatchItem`, then "go ahead": refused, 0 APPROVED;
  - propose again, then "go ahead": APPROVED = itemCount, SENT 0, ledger `outbound.batch.approved` by `owner`.
- **VO06:** bare "send all" without presence gives "Send all of what?". With `openBoardPresence` it gives the readback.
- **VO07:** "drop number 3" with the board open gives `runOnCommand`. Execute leaves count−1 and speaks the new hash prefix.
- **VO08:** why-held gives the reason in plain words.
- **VO09:** stop gives STOPPED, is idempotent, and the spoken line has "queue is kept".
- **VO10:** re-arm from TRIPPED: the proposal speaks the reason. Go-ahead with the binding gives ARMED. A reason that no longer matches is refused.
- **VO11:** revenue-workflow stop execute gives an order of `stopOutbound` first, then `stop_revenue_workflow`.
- **VO12:** an unverified voice gives `OWNER_REQUIRED_ROUTE_LINE` and 0 approvals.

**`test:outbound-tick`:**
- **TK01:** with no env: `started:false` and no handler.
- **TK02:** `SOLOMON_OUTBOUND_DAILY=1` with `autoStart:false` registers once, and a second start does not throw.
- **TK03:** an ARMED configured tenant gets exactly 1 recurring job with runAt at the next 05:45 Phoenix. A re-tick creates no duplicate. Unconfigured and STOPPED tenants get 0.
- **TK04:** a tick at 05:45 with a healthy fake readout, a fake finder and a fake verifier gives a STAGED batch, and the job moves to the next day's 05:45.
- **TK05:** a null CRM, a throwing getter and a fallback readiness (`deliverability:null`) each give TRIPPED with "cannot see deliverability".
- **TK06:** a STOPPED tenant is not tripped and its CRM is not read.
- **TK07:** a tick during a running cycle is skipped.
- **TK08:** a source check confirms the tick file is outside `runtime/outbound/` and `index.ts` starts it only via `startOutboundDailyTick`.

**`test:outbound-wire-contract`** (run after both packages land):
- **WC01:** a real staged batch goes through `buildOutboundSnapshot`, then `JSON`, then the app's `parseOutboundSnapshot` and `toOutboundBatchView`. The result has state `ready` and `sendAll.manifestHash` equal to the stored hash.
- **WC02:** the keys of `contracts/outbound-wire.ts` and of the mirror in `outboundBatchView.ts` are equal (source parse).

## 7. UI work package (builder U). Owns exactly these files
**New:**
- `app/src/machine/outboundBatchView.ts`: pure. Mirror types (§3.1), `parseOutboundSnapshot`, `toOutboundBatchView`, `toOutboundPillView`, `isOpenOutreachBoardCommand`, `keepsOutboundBoardOpen`.
- `app/src/machine/outboundBoardStore.ts`: `openOutboundBoard(answerAt)`, `closeOutboundBoard()`, `useOutboundBoard()`.
- `app/src/machine/outboundApi.ts`: approve, drop, stop and arm `fetch` calls with `x-tenant-id` and bearer, per F6.
- `app/src/machine/OutboundBatchMachine.tsx`
- `app/src/machine/OutboundPill.tsx`
- `tests/outbound-batch-view/run.ts` plus `fixtures/*.json`.

**Edited:**
- `DecisionConsoleOrbAnswer.tsx`. Add the imports, then:
  - one `useEffect([answer?.at])`:
    - if `isOpenOutreachBoardCommand(answer.query)`, call `openOutboundBoard(answer.at)` and `setOrbMode('evidence')`;
    - otherwise, if the board is open and `!keepsOutboundBoardOpen(answer.query)`, call `closeOutboundBoard()`.
  - **one branch inserted after the briefing branch (`:217`)**:
    `if (machineMode && outboundBoard.open) return <div … data-machine-board="outbound-batch"><OutboundBatchMachine tenantId={authorizedTenantId} onExit={() => { closeOutboundBoard(); setOrbMode('console'); }} /><PersistentEvidenceOrb engines={engines} /></div>`
  - Touch nothing between `machineAnswer && answer ? (` and its `<EvidenceMachine`. Never write the words ConcurrentTurnTiles or TaskCockpit, even in comments (F20).
- `app/src/App.tsx`: import it, and add `<OutboundPill tenantId={tenantId} />` right after `<FeatureWatchCard tenantId={tenantId} />` (`:1961`). Leave `<EngineBar />` and `runEnginePickCommand(` alone.
- `app/src/machine/machine.css`: after `:142`, `.m-btn--alert{color:var(--m-alert);border-color:var(--m-alert)} .m-btn--alert:hover{background:var(--m-alert);color:#fff}`.
- `tests/machine-board-lock/run.ts`: ML-06, and `/5` becomes `/6`.

**Behaviour.**
- **Takeover.** It opens `openAuthedEventStream('/api/outbound/events?tenantId=…&view=board')` and listens for `outbound`.
  - **Layout** (ux §5) uses only `./Machine` primitives: frame head left/center/right, tiles with `number.` prefixed labels, held tiles `tone="contradict"` with the reason stamp, an amber `Bracket` on the lead seat, rows COST/EXPECTED/TEST/DELIVERABILITY/SCHEDULE, a paper row for the focused draft, `MachineProgress` for the test.
  - **Keyboard:** arrows move the selection, Enter opens the draft, Esc exits.
  - **Send All** → `SEND EXACTLY THESE N · BATCH XXXXXXXX · [Confirm] [Cancel]` → POST approve `{batchId, manifestHash: view.sendAll.manifestHash}`. On 409 MISMATCH, show "The batch changed — review it again."
  - **Footer:** "NOTHING TRANSMITTED · APPROVAL IS NOT A SEND", `■ STOP OUTBOUND` (`m-btn m-btn--alert`, no confirmation) and `✕ EXIT`.
  - It does **not** speak on open (the server turn already speaks).
- **Pill.** Uses its own stream without `view=board`. Hidden while `!configured`. `MachineTag name="OUTBOUND"` shows status ARMED (live), STOPPED (plain) or TRIPPED (alert), plus one `m-btn`: `■ Stop`, or `Re-arm…`, which shows the trip reason and posts `/arm {readback: control.reason}`. Placement per F22.

**UI tests** (`test:outbound-batch-view` = `node --experimental-sqlite ./server/node_modules/tsx/dist/cli.mjs --tsconfig app/tsconfig.json tests/outbound-batch-view/run.ts`):

| ID | Check |
|---|---|
| V01 | The six fixtures (empty, ready, blocked, approved, stopped, tripped) map to bars plain/plain/alert/paper/alert/solid-alert. |
| V02 | Combined fixtures TRIPPED+BLOCKED and STOPPED+BLOCKED give the precedence tripped > stopped > blocked, and `bar` is the only alert-family element. |
| V03 | `sendAll.enabled` is true only in ready, with `manifestHash` equal to the snapshot's. In blocked, `why` is non-null. |
| V04 | Approved: drop disabled, send-all hidden, and the footer matches /nothing transmitted/i. |
| V05 | The lead tile is the BOOKING_REPLY when present (fixture at index 2); otherwise it is item 1. |
| V06 | Held tiles are `contradict`, `inBatch:false`, and stamped with the reason in caps with spaces. |
| V07 | The EXPECTED row contains `2/9` and no `%` for that rate. |
| V08 | `null`, `42`, `{schema:'x'}` and a bad `control` all give `empty`, with no throw. |
| V09 | The tripped spoken line contains `24/50`. |
| V10 | `isOpenOutreachBoardCommand` is true for the §4 show phrases and false for "show me the outreach campaigns". `keepsOutboundBoardOpen` is true for "send all", "go ahead" and "drop number 3", and false for "what's the weather". |
| V11 | Tile labels number in batch order. The focused draft includes the unsubscribe line. |
| V12 | Pill: ARMED → live/stop, STOPPED → plain/rearm, TRIPPED → alert/rearm, unconfigured → `visible:false`. |
| V13 | Source check: the console has `data-machine-board="outbound-batch"`, the branch sits after the briefing branch, App.tsx mounts `<OutboundPill`, and machine.css has `.m-btn--alert`. |

**ML-06:** `OutboundBatchMachine.tsx` and `OutboundPill.tsx` match `/from '\.\/Machine'/` and never match `EngineCockpitBoard|EvidenceStage|ConcurrentTurnTiles`. The console contains `<OutboundBatchMachine`. The run prints `6/6`.

## 8. Governance trace additions
| Step | Authorization | Audit |
|---|---|---|
| Config set | ROOT session (tap) | ledger ACTION `outbound.config.set` {version, hash, keys} |
| Test declared via route | ROOT, `declaredBy` = account id | existing `outbound.test.declared` |
| Send All by tap | ROOT + desktop nonce (guard) + hash on screen | existing `outbound.batch.approved` / `approval-refused` |
| Send All by voice | verified owner "go ahead" (`claimLegacyCommit`) + §3.5 binding | same rows, `approvedBy = ctx.userId` |
| Drop (tap or voice) | ROOT / owner command | existing `outbound.batch.item-dropped` |
| Stop (pill, voice, stand down, revenue stop) | anyone (safety-increasing) | existing `outbound.stop`, reason prefixed `route:` / `voice` / `stand down (…)` |
| Re-arm | ROOT tap with readback / voice readback + go ahead | existing `outbound.arm` {readbackMatched} |
| Tick | env `SOLOMON_OUTBOUND_DAILY=1` + ARMED | `outbound.daily-job.scheduled`, `.stuck`, existing `outbound.daily-stage`, `scheduler.handler-failed` |
| CRM readout | `policedCaller` crm channel (read-only) | `outbound.stop-condition` {crmSupplied} |

## 9. Proof commands ("done" names these)
- **S:** `npm run test:outbound-routes`, `npm run test:outbound-voice`, `npm run test:outbound-tick`.
- **S, unchanged neighbours:**
  - `npm run test:outbound-screen-plan` (12/12), `npm run test:outbound-ledger` (54/54), `npm run test:outbound-daily-job` (20/20);
  - `npm run test:ronin-crm` (75/75), `npm run test:pending-production` (14/14), `npm run test:control-surface-authority` (103/103);
  - `npm run test:local-process-guard` (still 36/37, crm-spine only), `npm run test:control-turn-integration` (still 52/53, T7a only), `npm run test:turn-enrichment-skip`;
  - the R runner (`node --experimental-sqlite ./server/node_modules/tsx/dist/cli.mjs`) on `tests/crm-engines/run.ts` (16/16), `tests/revenue-operator/run.ts`, `tests/scheduling/run.ts` and `tests/supplier-negotiation/run.ts` (15/15).
- **S, typecheck:** `./server/node_modules/.bin/tsc --noEmit -p server/tsconfig.json`.
- **U:** `npm run test:outbound-batch-view` (13 checks); R on `tests/machine-board-lock/run.ts` (6/6); `npm run test:briefing-machine` (23); `app/node_modules/.bin/tsc --noEmit -p app/tsconfig.json`.
- **After merge:** `npm run test:outbound-wire-contract`. Do not run `test:all`: it flakes on the 8 GB host.
