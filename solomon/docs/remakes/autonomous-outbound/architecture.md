# Autonomous-except-the-send outbound: architecture (remake belt, ARCHITECT stage)

Date: 2026-10-05. Branch `claude/remake-belt-autonomous-outbound`. Clean-room: behaviors (a)–(g) come from the pattern list in `REVENUE_ENABLEMENT_STATUS_2026-09-25.md` (oneshot-gtm, LaGrowthMachine gtm-system, warmbly, marketing-mindset). No third-party code is used. `behavior-spec.md` landed while this was being written. The deltas already taken from it, and the ones left open, are listed in §5.11.

## 0. Repo facts, verified against code (2026-10-05)

| Fact | Where verified | Consequence for this design |
|---|---|---|
| The Lead Engine route passes only `fetchJson`, with no `enrich` seams | `routes/apps.ts:524` `pipeline = {…, fetchJson}` | Emails are `ROLE_LOCALPARTS@domain` guesses (`enrichment.ts:52`) plus an MX check. `verifiedEmails` is filled only by `smtpConfirm`, and port 25 is unavailable. **MX-only is never eligible.** |
| `runPipeline(options): Promise<RunResult>` is pure over its seams | `apps/leadengine/pipeline.ts:83` | The daily job calls it in-process through a `FindLeads` seam. It never calls the paid HTTP route. |
| `runScheduledLeaseCycle` is **synchronous**, marks every leased job complete, and **has no production caller** (only `tests/scheduling/run.ts`) | `control-plane/scheduler.ts:73` | It cannot await an async job. See §5.7 for how the slice handles this. |
| `negotiationBatchManifestHash` = sha256(JSON.stringify(fixed-order projection)), and `approveDraftBatch` rejects unnamed approvers, mismatches and non-DRAFTED items | `supplier-negotiation.ts:343,406` | The slice copies the pattern and does not import or refactor the file. The file is also hash-pinned in `manifest.json:827`. |
| comms-send-gate: approvals are single-use, bound to a hash of to+subject+body, have a 10-min TTL and are held **in memory** | `comms-send-gate.ts:43-127,240` | It does not fit a batch that is approved in the morning and sent through the day. Batch dispatch through Gmail needs a gate extension in a later slice with its own review. |
| `sendGovernedReply`: COMMS_SEND_ENABLED, then scope, then `assertSendAllowed` | `gmail-send-transport.ts:183` | This stays the only Solomon lane that sends a *reply*, one message at a time. |
| A send with ≥5 recipients is RED, and RED is limited to 3 per 10 min | `authority/effect-model.ts:389`, `authority/rate-limit.ts:12` | Every outreach item has exactly one recipient. |
| `send-email` and `post-external` never graduate (`EXTERNAL_SEND_SAFETY`, `EXTERNAL_WRITE_SAFETY`) | `autonomy-graduation-runtime.ts:196-201` | Untouched. Local steps map to `local-draft` and `local-analysis`. |
| The CRM already offers `revenueWorkflowStatus/start/stopRevenueWorkflow`, a wholesale-only `approveWholesaleBatch(hash)` and `revenueReadiness().deliverability` | `ronin-crm-mcp.ts:227-233`, `revenue-operator.ts:53,218` (`sendsHoldReason`) | The CRM breaker feeds our stop condition. The CRM remains **the** cold sender. |
| Voice already maps "approve the revenue/approval/wholesale batch" and "stop the revenue workflow" | `crm-engines.ts:67-68,218-219` | The new phrases say **outreach/outbound** so they do not collide (see ux-design.md §6). |
| `sendCrmMessage` inserts `status 'sent', channel 'sms'` and sends nothing | `crm-core.ts:607-628`. `tests/crm-core-runtime/run.ts:163` asserts `'sent'` | See §5.8. |
| `canonicalJson` (sorted keys), `getGovernanceStorage().write/transaction`, `appendLedger`, lazy `ensure*Tables` | `utils/canonical-json.ts`, `runtime/goals/goal-store.ts:70,209`, `storage/ledger.ts:25` | The slice reuses all of these. It adds no `db.ts` schema edit. |

## 1. The loop

```
 05:45 America/Phoenix (scheduled)                 owner (one tap or "go ahead")          later slices only
 ┌───────────── host-local Solomon spine ─────────────────────────────┐   ┌──────── external ────────┐
 │ control ARMED? ─no─▶ no-op                                         │   │ Ronin CRM (ronininc.org) │
 │ stop conditions (local ledger + CRM deliverability) ─tripped─▶ TRIP│◀──│ revenueReadiness, bounces│
 │ FIND   Lead Engine runPipeline (≤2 segments, enrichTopN 30)        │   │ unread replies, meetings │
 │ SCREEN suppression → recency → queue → verifier seam → eligibility │   │ deals, payments          │
 │ DRAFT  template (no model) + CAN-SPAM footer; pending reply drafts  │   │                          │
 │ PLAN   per-mailbox cap + spacing (pure)                            │   │ campaign sender ◀────────┼── dispatch of an
 │ STAGE  frozen batch, sha256(canonicalJson), receipts, STAGED events│   │ Send All Approved        │   APPROVED batch
 │ ─────────────── owner: Send All (exact hash) ─▶ APPROVED, nothing sent│ │                          │   (slice 3)
 │ INGEST delivered/bounced/replied/meeting/deal/paid ─▶ ledger       │◀──│ events (slice 3)         │
 │ REPLIES classify → unsubscribe/bounce: auto-suppress (local)       │   └──────────────────────────┘
 │                    interested: BOOKING_REPLY draft → next batch    │   gmail-send-transport: single
 │ RANK segments by revenue · KILL rules (pre-declared) · TRIP/STOP   │   replies only, via comms-send-gate
 └────────────────────────────────────────────────────────────────────┘
```

## 2. Components and where they live

Solomon decides **what** may be sent and **who** approved it. The CRM keeps sender reputation and does the transmission. Syncing local suppressions to the CRM is a proposed write. Payments and meetings are imported from the CRM by idempotent provider ids. Solomon never infers a SENT.

| Component | Home | New / reused |
|---|---|---|
| Lead find | `apps/leadengine/pipeline.ts runPipeline` behind the `FindLeads` seam | reused, unchanged |
| Suppression ledger and eligibility screen | `runtime/outbound/suppression.ts` (Solomon copy, authoritative for Solomon) | new |
| Email verification | `VerifyEmail` seam. Default: none, so every verdict is `unknown` and nothing is eligible. A real HTTPS verifier (CRM's, or a paid one) needs owner approval and spend. | new seam |
| Cap and spacing planner | `runtime/outbound/mailbox-planner.ts` (pure) | new |
| Frozen outreach batch and approval | `runtime/outbound/outreach-batch.ts` | new, supplier pattern |
| Attribution ledger and segment ranking | `runtime/outbound/attribution-ledger.ts` (local mirror of the CRM revenue-event spine fields) | new |
| Pre-declared tests, kill rules, stop conditions | `runtime/outbound/kill-rules.ts` + `sendsHoldReason` (revenue-operator.ts) | new + reused |
| Reply router | `runtime/outbound/reply-router.ts`. Its input is shaped like `comms-triage InboxItem` | new |
| Control (ARMED / STOPPED / TRIPPED) | `runtime/outbound/control.ts`. Later the ControlSurfaceDock "Stand down" also stops it, one way only | new |
| Daily job | `runtime/outbound/daily-job.ts` + `control-plane/scheduled-job-handlers.ts` | new |
| Cold dispatch, deliverability breaker, contacts, meetings, deals, payments | **Ronin CRM** via `ronin-crm-mcp.ts` (source not in repo) | external |
| Single reply send (booking-link reply) | `gmail-send-transport.sendGovernedReply` via `comms-send-gate`, or CRM `send_booking_link` | reused |

## 3. Storage

All tables live in the governance SQLite and are created lazily by `ensureOutboundTables()` (the goal-store pattern). Every table has `tenant_id`. **Append-only**: the module issues no `DELETE`, and its only `UPDATE`s are batch `status` and control `state`.

| Table | Key columns | Notes |
|---|---|---|
| `ob_suppressions` | PK(tenant_id, scope, key, reason), source, evidence_ref, created_at | scope `address`/`domain`. No delete path, so nothing is ever un-suppressed automatically. |
| `ob_events` | event_id, kind, touch_id, contact_key, address, segment_id, campaign_id, mailbox_id, batch_id, source, provider_event_id, provider_message_id, reply_disposition, revenue_cents, currency, approval_id, occurred_at, created_at. UNIQUE(tenant_id, source, provider_event_id) | Names follow the revenue-doc spine (`sent_at`, …, `revenue_cents`). One row per event. |
| `ob_batches` | batch_id, prepared_for, status, manifest_hash, batch_json, approved_by, approved_at, expires_at | Status: STAGED, BLOCKED_COMPLIANCE, APPROVED, SUPERSEDED or EXPIRED. One live batch per (tenant, prepared_for). |
| `ob_drafts` | draft_id, item_json, status (PENDING/BATCHED/DISCARDED), created_at | Reply drafts waiting for the next batch freeze |
| `ob_tests` | PK(tenant_id, segment_id, campaign_id), decl_json, declaration_hash, status (ACTIVE/KILLED/VOLUME_REACHED) | Immutable once declared |
| `ob_control` | PK tenant_id, state, reason, changed_by, changed_at, armed_at | Missing row means **STOPPED** (fail closed) |

## 4. Governance trace (Intent → Evidence → Governance → Decision → Authorization → Audit)

| Step | Intent | Evidence | Governance | Decision | Authorization | Audit |
|---|---|---|---|---|---|---|
| Find | fill today's declared segments | Lead Engine provenance per field | FCRA `screenIntendedUse`. The job runs only when ARMED with a declared test. | run ≤2 segments | standing: ARMED by owner | `appendLedger` DECISION `outbound.find` |
| Screen | contact only safe addresses | verifier verdict, suppression rows, ledger recency | MX-only is never eligible, and suppression always wins | eligible / reason | none (local, read) | counts per reason in the batch receipt |
| Draft | write a true first touch | lead signals with provenance | `local-draft` class. No model in slice 1. Footer enforced. | draft or `NO_DRAFT` | none (local) | item.evidence[] |
| Stage | freeze what the owner will see | items + receipts | sha256(canonicalJson) | STAGED or BLOCKED_COMPLIANCE | none | `ob_events` STAGED + ledger DECISION |
| Send All | approve the exact batch | manifestHash the owner saw | named human, current hash, re-screen, control ARMED, not expired | APPROVED (sent:false) | **owner tap or voice "go ahead"** | ledger ACTION + `ob_events` APPROVED + approval_id |
| Dispatch (slice 3) | transmit approved items | approval + plan slot | CRM sender or comms-send-gate per item; `send-email` never graduates | per item | the approval above, per item hash | SENT only with provider_message_id |
| Reply: unsubscribe/bounce/complaint | stop contacting | reply text / DSN code | safety-increasing local write | auto-suppress | none (always on, even when STOPPED) | `ob_suppressions` + `ob_events` |
| Reply: interested | book a meeting | reply text | draft only, with a real booking link or OWNER_REVIEW | BOOKING_REPLY draft | owner (next Send All) | `ob_drafts` + REPLIED event |
| Kill / trip | stop losing money and reputation | ledger counts vs pre-declared rules | evaluated against declarations made before results | KILLED / TRIPPED | none (safety-increasing) | ledger DECISION with numerator/denominator |
| Stop | owner halts | owner act | always allowed, idempotent | STOPPED, queue preserved | owner | ledger ACTION |

**Never autonomous** (always an owner tap or "go ahead"): any transmission, cold or reply, including CRM `send_booking_link`; every CRM write (`set_contact_status`, `outreach_control activate`, `set_daemon` on a sending daemon, campaign activation); re-arming after a trip; un-suppressing; changing a declared test or kill rule after the first send; raising caps above defaults; buying verifier credits or any spend. `autonomy-graduation-runtime.ts` is not edited.

## 5. FIRST BUILD SLICE: transmits nothing

Slice rules: no network (every external dependency is a seam), no import of `gmail-send-transport`, `ronin-crm-mcp` or `comms-send-gate` from `runtime/outbound/*` (a test enforces this), no routes, no UI, no edit to any existing file except `package.json` (three scripts).

### 5.1 `runtime/outbound/store.ts` and `control.ts`
```ts
export function ensureOutboundTables(): void;                       // idempotent per db handle
export function __setOutboundClock(fn: (() => Date) | null): void;  // test seam
export type OutboundControlState = 'ARMED' | 'STOPPED' | 'TRIPPED';
export interface OutboundControl { tenantId: string; state: OutboundControlState; reason: string; changedBy: string; changedAt: string; armedAt: string | null }
export function getOutboundControl(tenantId: string): OutboundControl;                 // no row → STOPPED
export function stopOutbound(tenantId: string, by: string, reason?: string): OutboundControl; // always allowed
export function tripOutbound(tenantId: string, reason: string): OutboundControl;       // system, safety-increasing
export function armOutbound(tenantId: string, by: string, readback: string): OutboundControl;
```
Invariants: `armOutbound` throws `ARM_REQUIRES_A_NAMED_HUMAN`. From TRIPPED it throws `ARM_READBACK_MISMATCH` unless `readback === control.reason`, so the owner has heard the trip reason. Arming sets `armedAt`, and stop windows count only sends after `armedAt`.

### 5.2 `runtime/outbound/suppression.ts`
```ts
export type SuppressionReason = 'BOUNCE_HARD' | 'COMPLAINT' | 'UNSUBSCRIBE' | 'MANUAL';
export type IneligibleReason = 'NO_ADDRESS' | 'INVALID_SYNTAX' | `SUPPRESSED_${SuppressionReason}` | 'SUPPRESSED_DOMAIN'
  | 'RECENTLY_CONTACTED' | 'ALREADY_QUEUED' | 'PATTERN_UNVERIFIED' | 'VERIFIER_NOT_DELIVERABLE';
export interface Candidate { contactKey: string; address: string | null; observed: boolean; verifier: 'deliverable' | 'risky' | 'undeliverable' | 'unknown' }
export interface EligibilityContext { suppressed: ReadonlyMap<string, SuppressionReason>; suppressedDomains: ReadonlySet<string>; recentlyContacted: ReadonlySet<string>; queued: ReadonlySet<string> }
export function normalizeAddress(raw: string | null | undefined): string | null;     // trim+lowercase+syntax
export function screenSendEligibility(c: Candidate, ctx: EligibilityContext): { eligible: true; address: string } | { eligible: false; reason: IneligibleReason };
export function needsVerification(c: Candidate, ctx: EligibilityContext): boolean;   // false when a cheaper rule already excludes
export function recordSuppression(i: { tenantId: string; scope?: 'address' | 'domain'; key: string; reason: SuppressionReason; source: string; evidenceRef: string }): { created: boolean };
export function loadEligibilityContext(tenantId: string, now: string, recentDays?: number /* 90 */): EligibilityContext;
```
Checks run in a fixed order and the first failure is the reason: NO_ADDRESS, INVALID_SYNTAX, SUPPRESSED_* (address), SUPPRESSED_DOMAIN, RECENTLY_CONTACTED (SENT within 90 days), ALREADY_QUEUED (in a live STAGED or APPROVED batch), then verifier. **Only `verifier === 'deliverable'` is eligible.** A non-observed address that fails is reported as PATTERN_UNVERIFIED, an observed one as VERIFIER_NOT_DELIVERABLE. The verifier is never paid for an address that a cheaper rule already excludes.

### 5.3 `runtime/outbound/mailbox-planner.ts` (pure)
```ts
export interface MailboxConfig { mailboxId: string; address: string; dailyCap: number; minSpacingSec: number; window: { startMinute: number; endMinute: number }; utcOffsetMinutes: number }
export const DEFAULT_MAILBOX_LIMITS = { dailyCap: 25, minSpacingSec: 180 } as const;
export const HARD_MAX_DAILY_PER_MAILBOX = 50; export const HARD_MIN_SPACING_SEC = 60;
export interface SendPlan { slots: Array<{ itemId: string; mailboxId: string; plannedAt: string }>; deferred: Array<{ itemId: string; reason: 'CAP_REACHED' | 'OUTSIDE_WINDOW' | 'NO_MAILBOX' }>; perMailbox: Record<string, { cap: number; alreadySent: number; planned: number }> }
export function planSendSchedule(i: { items: Array<{ itemId: string }>; mailboxes: MailboxConfig[]; sentHistory: Array<{ mailboxId: string; sentAt: string }>; now: string }): SendPlan;
```
Invariants: the cap is `min(dailyCap, 50)` and spacing is `max(minSpacingSec, 60)`. The day is the mailbox-local day (Phoenix has a fixed −420 offset, no DST). Each item goes to the mailbox with the earliest next slot, ties broken by config order. A slot must be ≥ now, inside the window (end exclusive), and ≥ last send + spacing. Today only, with no carry-over. Same input gives the same output (no randomness).

### 5.4 `runtime/outbound/outreach-batch.ts`
```ts
export interface SenderIdentity { fromName: string; postalAddress: string; unsubscribeLine: string }
export interface ActionReceipt { leadEngineRunId: string | null; verifierChecks: number; verifierCostMicros: number; modelCalls: number; expected: { basis: string; numerator: number; denominator: number } | null }
export interface OutreachItem { itemId: string; kind: 'FIRST_TOUCH' | 'BOOKING_REPLY'; segmentId: string; campaignId: string; contactKey: string; to: string; mailboxId: string | null; plannedAt: string | null; subject: string; body: string; inReplyToTouchId: string | null; evidence: string[]; receipt: ActionReceipt }
export type OutreachBatchStatus = 'STAGED' | 'BLOCKED_COMPLIANCE' | 'APPROVED' | 'SUPERSEDED' | 'EXPIRED';
export interface OutreachBatch { batchId: string; tenantId: string; preparedFor: string; status: OutreachBatchStatus; items: OutreachItem[]; screenedOut: Array<{ contactKey: string; address: string | null; reason: string }>; senderIdentity: SenderIdentity; manifestHash: string; totals: ActionReceipt & { leadEngineRuns: number }; createdAt: string; expiresAt: string }
export interface OutreachBatchApproval { batchId: string; approvedBy: string; approvedAt: string; manifestHash: string; itemCount: number; authority: 'DISPATCH_EXACT_OUTREACH_BATCH'; excludedAuthority: readonly ['PURCHASE', 'SPEND_MONEY', 'SIGN_CONTRACT', 'PUBLISH', 'RAISE_CAPS', 'UNSUPPRESS', 'REARM']; transmitted: false }
export function outreachBatchManifestHash(b: Pick<OutreachBatch, 'tenantId' | 'preparedFor' | 'items' | 'senderIdentity' | 'expiresAt'>): string; // sha256(canonicalJson)
export function freezeOutreachBatch(i: Omit<OutreachBatch, 'status' | 'manifestHash' | 'batchId' | 'createdAt'>): OutreachBatch;             // pure
export function stageOutreachBatch(b: OutreachBatch): OutreachBatch;
export function getLiveBatch(tenantId: string, preparedFor: string): OutreachBatch | null;
export function dropBatchItem(tenantId: string, batchId: string, itemId: string, by: string): OutreachBatch; // old → SUPERSEDED, new hash
export function approveOutreachBatch(i: { tenantId: string; batchId: string; expectedManifestHash: string; approvedBy: string; now?: string }): OutreachBatchApproval;
```
Invariants: `freeze` returns BLOCKED_COMPLIANCE when `postalAddress` or `unsubscribeLine` is empty or any body lacks the unsubscribe line. The footer is appended by the freeze, never by the composer. `expiresAt` is the end of `preparedFor` in Phoenix time. `approve` checks in this order and throws: `BATCH_APPROVAL_REQUIRES_A_NAMED_HUMAN`, `BATCH_NOT_FOUND`, `OUTBOUND_STOPPED`, `STOP_CONDITION_TRIPPED`, `COMPLIANCE_INCOMPLETE`, `BATCH_NOT_STAGED`, `BATCH_EXPIRED`, `BATCH_MANIFEST_MISMATCH` (recomputed from stored JSON **and** compared to expected), `BATCH_EMPTY`, `BATCH_CONTAINS_INELIGIBLE` (re-screen against suppression at approval time). Approval writes APPROVED events and never SENT. `supplier-negotiation.ts` is not imported or modified. Moving it to `canonicalJson` would change its in-flight hashes.

### 5.5 `runtime/outbound/attribution-ledger.ts` and `kill-rules.ts`
```ts
export type OutboundEventKind = 'STAGED' | 'APPROVED' | 'SENT' | 'DELIVERED' | 'BOUNCED' | 'COMPLAINED' | 'UNSUBSCRIBED' | 'REPLIED' | 'MEETING_BOOKED' | 'MEETING_HELD' | 'DEAL_CREATED' | 'DEAL_WON' | 'DEAL_LOST' | 'PAID';
export interface OutboundEventInput { tenantId: string; kind: OutboundEventKind; touchId: string | null; source: 'local' | 'crm' | 'gmail'; occurredAt: string; providerEventId?: string; providerMessageId?: string; segmentId?: string; campaignId?: string; mailboxId?: string; batchId?: string; contactKey?: string; address?: string; replyDisposition?: ReplyDisposition; revenueCents?: number; currency?: string; approvalId?: string }
export function appendOutboundEvent(e: OutboundEventInput): { eventId: string; duplicate: boolean };
export interface FunnelCounts { sent: number; delivered: number; bounced: number; complained: number; unsubscribed: number; replied: number; positiveReplies: number; meetingsBooked: number; meetingsHeld: number; dealsWon: number; revenueCents: number }
export interface Rate { numerator: number; denominator: number; value: number | null }      // null when denominator 0
export function funnelBySegment(tenantId: string, opts?: { since?: string; campaignId?: string }): Map<string, FunnelCounts>;
export function rankSegmentsByRevenue(f: Map<string, FunnelCounts>): Array<{ segmentId: string; revenueCents: number; meetingsBooked: number; positiveReplies: number; replyRate: Rate; revenuePerSend: Rate }>;
export function unattributedRevenueCents(tenantId: string): number;

export interface KillRule { metric: 'bounceRate' | 'complaintRate' | 'unsubscribeRate' | 'positiveReplyRate'; op: '>' | '<'; threshold: number; minSample: number }
export interface TestDeclaration { tenantId: string; segmentId: string; campaignId: string; hypothesis: string; testVolume: number; rules: KillRule[]; declaredBy: string; declaredAt: string; declarationHash: string }
export function declareSegmentTest(d: Omit<TestDeclaration, 'declaredAt' | 'declarationHash'>): TestDeclaration;
export type KillVerdict = { verdict: 'INSUFFICIENT_SAMPLE'; sent: number; needed: number } | { verdict: 'KILL'; rule: KillRule; observed: Rate } | { verdict: 'CONTINUE'; remaining: number } | { verdict: 'VOLUME_REACHED' };
export function evaluateKillRules(d: TestDeclaration, f: FunnelCounts): KillVerdict;           // pure
export const TRAILING_STOP = { window: 50, maxBounceRate: 0.03, minSample: 20, absoluteBounces: 3, absoluteComplaints: 1 } as const;
export function evaluateStopConditions(recent: Array<{ bounced: boolean; complained: boolean }>, crm?: RevenueReadiness['deliverability']): { tripped: boolean; reason: string | null; bounce: Rate; complaints: number }; // pure
export function checkAndTripOutbound(tenantId: string, crm?: RevenueReadiness['deliverability']): ReturnType<typeof evaluateStopConditions>;
```
Ledger invariants: SENT throws `SENT_REQUIRES_TRANSPORT_RECEIPT` without `providerMessageId`; PAID needs integer `revenueCents > 0` and `currency`; a duplicate `(source, providerEventId)` is a no-op; an event with a `touchId` inherits segment/campaign from that touch's STAGED row, one without is unattributed; funnel counts are distinct touches per kind; `bounced` (funnel, kill rules and the stop window) counts only BOUNCED rows whose disposition is BOUNCE_HARD; `positiveReplies` = REPLIED with INTERESTED or REFERRAL; denominators are bounce = bounced/sent and x/delivered for the rest; ranking is revenue, then meetings, then positive replies (all desc), then segmentId asc. Kill and stop invariants: `declareSegmentTest` throws `DECLARATION_AFTER_RESULTS` if any SENT exists for (segment, campaign), plus `DECLARATION_IMMUTABLE`, `DECLARATION_REQUIRES_A_NAMED_HUMAN`, `TEST_VOLUME_OUT_OF_RANGE` (1..500) and `NO_KILL_RULES`. A rule is judged only once its denominator ≥ minSample; the first KILL in declared order wins; INSUFFICIENT_SAMPLE only while no rule has reached its sample. A stop trips when, over the last ≤50 sends since `armedAt`: (sent ≥ 20 and bounce rate > 0.03), or bounces ≥ 3, or complaints ≥ 1, or `sendsHoldReason(crm) !== null`.

### 5.6 `runtime/outbound/reply-router.ts`
```ts
export type ReplyDisposition = 'BOUNCE_HARD' | 'BOUNCE_TEMPORARY' | 'COMPLAINT' | 'UNSUBSCRIBE' | 'OUT_OF_OFFICE' | 'NOT_INTERESTED' | 'INTERESTED' | 'REFERRAL' | 'QUESTION' | 'NEEDS_OWNER';
export interface InboundReply { replyId: string; from: string; subject: string; body: string; receivedAt: string; touchId: string | null; providerEventId: string }
export function newTextOnly(body: string, footer: SenderIdentity): string;   // strips `>` quotes, 'On … wrote:' blocks, our footer
export function classifyReply(r: InboundReply, footer: SenderIdentity): { disposition: ReplyDisposition; matched: string | null };   // pure, rules, new text only
export type ReplyAction = { kind: 'AUTO_SUPPRESSED'; reason: SuppressionReason } | { kind: 'RECORDED_NO_SUPPRESS' } | { kind: 'SNOOZED'; until: string } | { kind: 'CLOSED_NO_FOLLOW_UP' } | { kind: 'DRAFTED'; draftId: string } | { kind: 'OWNER_REVIEW'; note: string };
export function routeReply(tenantId: string, r: InboundReply, deps: { bookingLink: string | null; senderIdentity: SenderIdentity; now?: string }): { disposition: ReplyDisposition; action: ReplyAction };
```
Classification reads **new text only**, so our own unsubscribe footer quoted back in a reply never opts anyone out. Precedence: DSN from mailer-daemon or postmaster (5.x.x hard bounces suppress; 4.x.x and 5.7.x policy blocks are `BOUNCE_TEMPORARY`, recorded, never suppressed and not counted by the stop), then COMPLAINT, then UNSUBSCRIBE (this beats INTERESTED in the same message), then OOO, NOT_INTERESTED, INTERESTED, REFERRAL, QUESTION, NEEDS_OWNER. Unsubscribe and complaint suppress automatically and ignore control state. INTERESTED produces a BOOKING_REPLY draft in `ob_drafts` only, or OWNER_REVIEW `no booking link configured` (a link is never invented). QUESTION goes to OWNER_REVIEW. Every reply appends REPLIED (a DSN appends BOUNCED) with its disposition.

### 5.7 `runtime/outbound/daily-job.ts` and `control-plane/scheduled-job-handlers.ts`
```ts
export const OUTBOUND_DAILY_JOB_TYPE = 'outbound.daily-stage';
export const DAILY_JOB_LIMITS = { maxSegmentsPerRun: 2, enrichTopN: 30, finalLeadCount: 20 } as const;   // 8 GB host
export interface SegmentPlan { segmentId: string; campaignId: string; target: string; area: string; industryOverride?: string }
export type FindLeads = (r: { runId: string; yourBusiness: string; target: string; area: string; industryOverride?: string; enrichTopN: number; finalLeadCount: number }) => Promise<Pick<RunResult, 'leads' | 'blocked' | 'blockReason' | 'acquisitionFailed' | 'acquisitionFailureReason' | 'coverageNotes'>>;
export type VerifyEmail = (address: string) => Promise<{ verdict: Candidate['verifier']; costMicros: number; source: string }>;
export type ComposeDraft = (lead: LeadRecord, seg: SegmentPlan) => { subject: string; body: string; evidence: string[] } | null;
export interface DailyJobDeps { findLeads?: FindLeads; verifyEmail?: VerifyEmail; composeDraft?: ComposeDraft; mailboxes: MailboxConfig[]; senderIdentity: SenderIdentity; crmDeliverability?: RevenueReadiness['deliverability'] }
export interface DailyJobResult { ran: boolean; reason: 'OK' | 'OUTBOUND_STOPPED' | 'STOP_CONDITION_TRIPPED' | 'ALREADY_STAGED' | 'NOTHING_ELIGIBLE'; batch: OutreachBatch | null; perSegment: Array<{ segmentId: string; found: number; eligible: number; staged: number; excluded: Record<string, number> }> }
export async function runDailyOutboundJob(i: { tenantId: string; preparedFor: string; yourBusiness: string; segments: SegmentPlan[] }, deps: DailyJobDeps): Promise<DailyJobResult>;
export function registerOutboundJobs(deps: DailyJobDeps): void;           // registers OUTBOUND_DAILY_JOB_TYPE

// control-plane/scheduled-job-handlers.ts
export type ScheduledJobHandler = (job: ScheduledJobRecord) => Promise<void>;
export function registerScheduledJobHandler(jobType: string, h: ScheduledJobHandler): void;  // HANDLER_ALREADY_REGISTERED
export function __clearScheduledJobHandlersForTests(): void;
export async function runScheduledHandlerCycle(now?: string): Promise<ScheduleExecutionResult & { handled: string[]; failed: Array<{ jobId: string; error: string }>; skippedUnregistered: string[] }>;
```
Order: `checkAndTripOutbound`. If not ARMED, return without calling `findLeads`. If a live batch exists for `preparedFor`, return ALREADY_STAGED. For each of ≤2 segments, require an ACTIVE declaration (`NO_DECLARED_TEST`), a verdict that is not KILL (`SEGMENT_KILLED`) and remaining volume (`TEST_VOLUME_EXHAUSTED`). Then find, screen (cheap rules, verifier, screen), compose, cap by remaining volume, prepend PENDING reply drafts, plan, freeze, stage, append STAGED events and append a ledger DECISION. Lead Engine `blocked` and `acquisitionFailed` are counted per segment. The job never stages an empty batch. Defaults: `findLeads` wraps `runPipeline`, `verifyEmail` is absent (everything `unknown`), and `composeDraft` is a no-model template that uses only provenance-stamped fields.

**scheduler.ts is not touched.** It has no production caller, it is sync, and `tests/scheduling` pins its behavior. The registry is a new file that reuses `leaseScheduledJobs` and `completeScheduledJob`. It runs registered kinds one at a time and catches their errors. It completes **every** leased job the same way `runScheduledLeaseCycle` does, so unregistered kinds behave exactly as before. Slice 1 wires no production tick. Slice 2 adds it behind `SOLOMON_OUTBOUND_DAILY=1`.

### 5.8 `crm-core.sendCrmMessage`: not fixed in this slice
It belongs to the merchant CRM (`POST /api/merchant/crm/messages`), not to Ronin outbound, and `tests/crm-core-runtime/run.ts:163` pins `'sent'`. Fixing it changes a public contract, so it gets its own ticket: rename to `status 'logged_unsent'` or wire a transport. The slice keeps the bug out structurally: `ob_events` never reads `crm_message_events`, and SENT needs a provider receipt.

### 5.9 Tests (hermetic, `initMetaGovernanceTestRuntime` + `createResultsHarness`, fixed clock, spies for transport/CRM)
package.json gets three scripts, all in the form `node --experimental-sqlite ./server/node_modules/tsx/dist/cli.mjs tests/<x>/run.ts`. Transport and CRM spies stay at 0 in every suite.

| Script (file) | Checks | Cases and expected numbers |
|---|---|---|
| `test:outbound-screen-plan` (`tests/outbound-screen-plan/run.ts`) | S01–S06 | **S01** six candidates give 1 eligible plus PATTERN_UNVERIFIED, SUPPRESSED_UNSUBSCRIBE, SUPPRESSED_DOMAIN, VERIFIER_NOT_DELIVERABLE, INVALID_SYNTAX. **S02** `' A@X.io '` matches suppressed `a@x.io`. **S03** re-recording gives `created:false` and 1 row. **S04** the module exports no unsuppress/delete function and its source has no `DELETE`. **S05** MX-only (`unknown`) is never eligible. **S06** `needsVerification` is false for suppressed and recently contacted addresses. |
| (same file, 12 total) | P01–P06 | **P01** caps 3/2, spacing 300 s, window 09–17, now 08:00Z, 7 items: m1 09:00/09:05/09:10, m2 09:00/09:05, 2 CAP_REACHED. **P02** m1 already sent 3 today: m2 gets 2 slots, 5 deferred. **P03** m1 only, 3 items, now 16:58: 1 slot, 2 OUTSIDE_WINDOW. **P04** cap 500 clamps to 50, spacing 5 clamps to 60. **P05** same input gives deep-equal output. **P06** no mailboxes: all NO_MAILBOX. |
| `test:outbound-ledger` (`tests/outbound-ledger/run.ts`, 32 total) | B01–B08 | **B01** 4 items, 64-hex hash; approval itemCount 4, `transmitted:false`, excludes PURCHASE and SPEND_MONEY; 4 APPROVED events, 0 SENT. **B02** one changed byte gives BATCH_MANIFEST_MISMATCH. **B03** unnamed approver refused. **B04** STOPPED gives OUTBOUND_STOPPED; TRIPPED gives STOP_CONDITION_TRIPPED. **B05** recipient suppressed after staging gives BATCH_CONTAINS_INELIGIBLE. **B06** empty postal gives BLOCKED_COMPLIANCE, then COMPLIANCE_INCOMPLETE. **B07** next day gives BATCH_EXPIRED. **B08** `dropBatchItem` gives 3 items, a new hash, old batch SUPERSEDED. |
| | L01–L06 | **L01** A (10 sent, 9 delivered, 1 bounced, 2 replied, 1 meeting, 1 won, 150000 paid) ranks above B (10/10, 4 replied, 2 meetings, 0 paid). **L02** A replyRate 2/9. **L03** duplicate providerEventId gives `duplicate:true`, 1 row. **L04** SENT without receipt throws. **L05** a PAID of 50000 with no touch: unattributed 50000, segments unchanged. **L06** module source has no `DELETE`. |
| | K01–K06 | **K01** declaring after a SENT gives DECLARATION_AFTER_RESULTS. **K02** 10 sent: INSUFFICIENT_SAMPLE, needed 20. **K03** 20 sent, 1 bounce: KILL on bounceRate 1/20. **K04** 40 delivered, 0 positive: KILL on positiveReplyRate 0/40. **K05** 40 sent, 2 positive: VOLUME_REACHED. **K06** redeclare gives DECLARATION_IMMUTABLE. |
| | T01–T06 | **T01** 24/50 trips, reason contains `24/50`. **T02** 1/50 does not trip. **T03** 3/10 trips (absolute). **T04** 1/15 does not trip. **T05** 1 complaint trips. **T06** CRM `{verifierConfigured:true, breakerTripped:true, bounceRate:0.48}` trips; re-arm with a wrong readback throws, the right one gives ARMED with an empty window. |
| | R01–R06 | **R01** 8 fixtures from distinct senders (2 unsubscribe, "interested but take me off your list", interested, OOO, not interested, 550 5.1.1 DSN, question): 4 suppression rows, 1 BOOKING_REPLY draft, 1 OWNER_REVIEW, 7 REPLIED, 1 BOUNCED. **R02** interested with `bookingLink:null` gives OWNER_REVIEW. **R03** unsubscribe while STOPPED still suppresses. **R04** `runtime/outbound/*` imports none of gmail-send-transport, ronin-crm-mcp, comms-send-gate. **R05** new text "sounds good, Tuesday?" above a `>`-quoted footer containing "unsubscribe" gives INTERESTED, 0 suppressions. **R06** 4.2.2 and 5.7.1 DSNs: 2 BOUNCED (temporary) events, 0 suppressions, stop bounce count 0. |
| `test:outbound-daily-job` (`tests/outbound-daily-job/run.ts`, 11 total) | J01–J09 | **J01** 7 leads (ARMED, declared; L7's earlier SENT is in another campaign): found 7, eligible 2, staged 2, excluded {PATTERN_UNVERIFIED 2, SUPPRESSED_UNSUBSCRIBE 1, NO_ADDRESS 1, RECENTLY_CONTACTED 1}, verifierChecks 4, verifierCostMicros 10000 (fake 2500 each), modelCalls 0, STAGED 2, SENT 0. **J02** rerun gives ALREADY_STAGED; findLeads called once in total. **J03** new tenant (no control row): OUTBOUND_STOPPED, findLeads 0. **J04** 24/50 bounces since armedAt: STOP_CONDITION_TRIPPED, findLeads 0. **J05** undeclared segment: NO_DECLARED_TEST 1, findLeads 0 for it. **J06** 38/40 sent after declaration, 0 bounces, 5 eligible: staged 2, TEST_VOLUME_EXHAUSTED 3. **J07** FCRA blocked: NOTHING_ELIGIBLE, no batch. **J08** pending interested draft: 3 items, BOOKING_REPLY first. **J09** empty postal: BLOCKED_COMPLIANCE. |
| | H01–H02 | **H01** due `outbound.daily-stage` + `legacy.kind`: handled 1, skippedUnregistered 1, completedCount 2. **H02** a throwing handler: failed 1, no throw, recurring job rescheduled. |

Proof commands for "done": the three `npm run test:outbound-*` scripts, plus `node --experimental-sqlite ./server/node_modules/tsx/dist/cli.mjs tests/supplier-negotiation/run.ts` (must print 15/15), the same for `tests/scheduling/run.ts` (unchanged, still passes) and `tests/machine-board-lock/run.ts` (5/5), `npm run test:leadengine-pipeline`, and `npm --prefix server run build`. Do not run `test:all` (it flakes on the 8 GB host).

### 5.10 Later slices
- **Slice 2:** routes `/api/outbound/{snapshot,events(SSE),batch/approve,batch/drop,stop,arm}`, voice intents, the production tick, the Machine UI (ux-design.md), and "Stand down" also running `stopOutbound`.
- **Slice 3:** dispatch of APPROVED items through a CRM outreach-batch import that carries the manifest hash (a CRM-side change), CRM event ingestion (delivered, bounced, replied, meetings, deals, payments) by idempotent provider ids, BOOKING_REPLY sends through comms-send-gate (a per-item approval minted from the batch approval, with gate review), CRM suppression sync proposals, and follow-up steps.

### 5.11 Reconciliation with `behavior-spec.md`
- **Taken:** C1 (only 5.x.x hard bounces suppress; 4.x.x and 5.7.x never do) and C3 (unsubscribe matched in new text only).
- **Stricter on purpose:** the stop trips above 3% bounce. Warmbly quarantines at ≥5% (C6/W4), and the 3% sits nearer marketing-mindset's 2%/day warmup rule (C12), given the observed 48%.
- **Open for the build stage:** the B2 cap ramp (10/day, +10/week, up to 50) and the B3 daily target (30–45) become planner inputs, rolled deterministically from a seeded hash and stored. The 14-label reply taxonomy (O2) and D4 confidence floors map onto the 10 dispositions here: a rule-based classifier has no confidence score, so an unmatched reply goes to NEEDS_OWNER. D5 hold durations (not-now 30 d, not-interested 1 y) are added as SNOOZED/CLOSED parameters.
