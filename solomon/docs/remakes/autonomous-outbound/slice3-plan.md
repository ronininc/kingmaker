# Outbound slice 3: build plan (ARCHITECT): the slice that sends

Date: 2026-10-06. TSS branch `claude/outbound-slice3`, stacked on slice 2. CRM: `ronininc-crm` main at `bc2dc35`, read only. **Everything below ships OFF.** Nothing transmits until all of the following hold: the owner approved the exact hash, Solomon control is ARMED, `SOLOMON_OUTBOUND_DISPATCH=1` is set, the CRM lane switch is on, and the verifier and bounce conditions in §8 are clear. The CRM stays the only cold sender. Solomon builds no transport of its own.

> **Owner decision already taken (2026-10-06): verification goes through the CRM.** **Flag:** `worker/email-verify.ts` on its own is an **MX-only DNS check that fails open** (`email-verify.ts:13,48-66`). It cannot prove a mailbox, and under Solomon's rule (MX-only is never eligible, `suppression.ts:3-9`) it can never make an address `deliverable`. The CRM's actual mailbox check is `worker/mailbox-verify.ts`, which calls a **paid third-party API** (`mailbox-verify.ts:42-47,65-92`). That API is **not configured** today: no key means every address comes back `risky/none` and is held (`mailbox-verify.ts:75`, `outreach.ts:821-825`). Until the owner sets `EMAIL_VERIFY_PROVIDER` and `EMAIL_VERIFY_KEY`, nothing can become eligible, so nothing can send. §5 builds the seam on both files: email-verify runs first as the free pre-filter and mailbox-verify makes the decision.

## 1. Verified facts

### 1a. TSS (Solomon)
| # | Fact | Where |
|---|---|---|
| T1 | A SENT row needs `providerMessageId` and a non-`local` source. A non-local row needs `providerEventId`, and `(source, providerEventId)` is deduped. | `attribution-ledger.ts:71,74,81-83` |
| T2 | Approval binds the hash and authorizes `DISPATCH_EXACT_OUTREACH_BATCH` only. It excludes `SPEND_MONEY` and is `transmitted:false`. | `outreach-batch.ts:75-87,336-356` |
| T3 | Manifest hash = sha256(canonicalJson({tenantId, preparedFor, items, senderIdentity, expiresAt})). canonicalJson sorts keys recursively, keeps array order, and drops undefined. | `outreach-batch.ts:90-92`, `utils/hashing.ts:10-13`, `utils/canonical-json.ts:6-32` |
| T4 | A batch expires at the end of `preparedFor` in the business zone. Approval re-runs the full cheap screen. | `outreach-batch.ts:123-124,302-329` |
| T5 | FIRST_TOUCH items carry `mailboxId` and `plannedAt` from the pure planner (cap ≤50, spacing ≥60 s). BOOKING_REPLY items have `mailboxId:null`. **The From address and the unsubscribe URL are not in the hashed item.** | `daily-job.ts:358-366,233`, `mailbox-planner.ts:25-27`, `reply-router.ts:411-425` |
| T6 | A missing control row reads as STOPPED. Stop is always allowed and idempotent, and TRIPPED stays TRIPPED. | `control.ts:221-225,249-258` |
| T7 | Every state change goes through `outboundLedger`, which calls `notifyOutboundChanged`, which fires `setImmediate` after the commit. That is the hook for pushing Stop. | `store.ts:176-185`, `events.ts:28-38` |
| T8 | Stop sources: voice, revenue-workflow stop, every stand-down, and POST `/stop`. | `outreach-voice-plan.ts:239,304`, `route-dispatch.ts:1497,1642`, `outbound-stand-down.ts:17-21`, `routes/outbound.ts:159` |
| T9 | The trailing stop is >3% of the last ≤50 (minimum 20), or 3 hard bounces, or 1 provider complaint. Only `COMPLAINED` rows count as complaints. | `kill-rules.ts:149,159-177,186-195` |
| T10 | `sendsHoldReason` trips on null deliverability or an unconfigured verifier, but **lets `breakerTripped:null` through and never checks `bounceRate`**. | `revenue-operator.ts:218-224` |
| T11 | CRM calls go through `policedCaller` (the crm channel) with a 20 s MCP timeout. `resolveRoninCrm` returns a client for the owner tenant only. The test hook is `__setRoninCrmForTests`. | `ronin-crm-mcp.ts:392-404,450-458,426`, `mcp/http-transport.ts:33` |
| T12 | **Already broken:** TSS sends `approve_wholesale_batch {manifest_hash, compliance_ack}`, but the CRM requires `{manifest_hash, attestation}`. Out of scope here; filed as a follow-up. | `ronin-crm-mcp.ts:246` vs CRM `solomon-mcp.ts:354` |
| T13 | comms-send-gate holds approvals in memory: single use, 10-minute TTL, bound to the hash of to+subject+body. The Gmail lane is gated by `COMMS_SEND_ENABLED` and consumes the approval before the POST. | `comms-send-gate.ts:43-45,122-124,133-140,240-284`, `gmail-send-transport.ts:184-215` |
| T14 | `send-email` never graduates. | `autonomy-graduation-runtime.ts:200` |
| T15 | The verify seam: absent or throwing gives `unknown`. Only `deliverable` is eligible. There is no per-run verifier cap beyond 2 segments × 20 leads. | `daily-job.ts:52,235-247,316-321`, `suppression.ts:92-104` |
| T16 | The tick is gated by env, defaults to 60 s with a 15 s floor, and reads the CRM from **outside** `runtime/outbound/` (the R04/OR11 import-closure rule). | `outbound-daily-tick.ts:20-21,34,70-80,159,176` |
| T17 | `routeReply` accepts `source:'crm'` and requires `providerEventId`. INTERESTED creates a BOOKING_REPLY draft with `inReplyToTouchId`. | `reply-router.ts:311-313,408-429` |

### 1b. CRM (Ronin, `worker/…`): this is also the real-vs-stub inventory
| # | Fact | Status | Where |
|---|---|---|---|
| C1 | Cold mail is sent through the **Gmail API** `users/me/messages/send` from one account, `GOOGLE_OUTREACH_EMAIL = ronininc2026@gmail.com`, a **free Gmail**. | REAL, 1 mailbox | `outreach.ts:12,696-701`, `wrangler.jsonc:131` |
| C2 | One shared hard cap of 100/day covers campaign, reply, buyer-sheet, store and newsletter mail. Any campaign save resets `daily_limit` to 100 and the window to 0–24 h. | REAL, loose | `outreach.ts:15,249-252`, `send-cap.ts:18,27-36` |
| C3 | Spacing comes only from the 5-minute cron, which spreads the cap over 24 h. No minimum spacing exists. **No warmup or ramp code exists** (grep). | PARTIAL / MISSING | `outreach.ts:893-921`, `wrangler.jsonc:125-126` |
| C4 | The `List-Unsubscribe` header and `List-Unsubscribe-Post: One-Click` are set. `/api/unsubscribe` takes GET or POST, looks up `campaign_recipients.unsubscribe_token` (UNIQUE) and inserts a suppression. | REAL | `outreach.ts:689-690,349-363`, `index.ts:106`, `0005:39` |
| C5 | CAN-SPAM footer: sender name, postal address, unsubscribe URL. A campaign can't be activated without a postal address. | REAL | `outreach.ts:64-66,311` |
| C6 | Bounce intake: a DSN arriving on the sent Gmail thread is regex-classified as recipient or sender fault. A recipient fault suppresses; a sender fault pauses sending 24 h. Only subject and snippet are kept. Polled via Gmail history every 5 min. No webhooks. | REAL | `outreach.ts:405-485,542-576` |
| C7 | **Complaints (ARF/FBL): none.** The Gmail API gives no per-recipient complaint feed. | MISSING | grep: no `complaint` path in `outreach.ts` or `reply-followup.ts` |
| C8 | `outreach_suppressions(email PK, reason)`. No domain scope and no DELETE anywhere. | REAL | `0005:69-73`, grep |
| C9 | Mailbox verifier: local rules, then one of millionverifier, reoon, zerobounce or neverbounce. Cached 180 d in D1 `email_verifications`. A provider error returns `risky` and is **not cached**. | REAL code, **NOT CONFIGURED** | `mailbox-verify.ts:24-92`, `0107` |
| C10 | `allow_risky` **defaults to 1**: once a verifier is set, catch-all/unknown addresses (and provider outages) **send**. | FAIL-OPEN | `0107:10`, `mailbox-verify.ts:99-102`, `outreach.ts:658` |
| C11 | `email-verify.ts`: an MX/A/AAAA check over DoH (`dns.google`, free, 4 s timeout, no cache, no key). A DNS error returns **true**. The sender SPF/DKIM/DMARC audit uses the same DoH. | REAL, MX only, fail-open | `email-verify.ts:19,30-66,87-101` |
| C12 | An off-edge SMTP verifier callback exists, signed with HMAC. It needs a host with port 25, and none exists (status doc). It writes `business_contacts`, not `email_verifications`. | STUB for outreach | `discovery/verifier-callback.ts:17-52` |
| C13 | Bounce breaker: >**8%** of the last 50 sends within 7 days, minimum 20. A read error counts as **0%** in every caller. | REAL, threshold too loose, fail-open | `mailbox-verify.ts:94-125`, `outreach.ts:761,898,931`, `reply-followup.ts:616` |
| C14 | The campaign "Send all now" (`sendBurst`) has no hash, drains the whole queue, ignores pacing and the window, and **clears a standing sender pause**. | REAL, unsafe | `outreach.ts:923-972`, `admin.ts:784` |
| C15 | Hash-bound "Send All Approved": the wholesale batch (transmits nothing) and the reply-draft batch (sends through the `reply-send` daemon, re-checking Stop, suppression, DNC, cap and breaker). **Neither accepts an external manifest.** | REAL, CRM-internal only | `revenue-control.ts:53-136`, `reply-followup.ts:446-471,588-688` |
| C16 | Stop: `stop_revenue_workflow` pauses active campaigns and disarms controllable daemons. **The `outreach` daemon has no switch** (it is always on and gated only by active campaigns). The workflow row defaults to `stopped`. | REAL / gap | `revenue-control.ts:155-163`, `daemons.ts:56`, `0110:1-9` |
| C17 | `set_daemon` from Solomon arms a `sends` daemon when `operator_go_ahead:true` is passed and Revenue Control is not Stopped. | REAL | `revenue-readiness.ts:279-293` |
| C18 | `pickAndSend` claims a row `queued→sending` before the Gmail call, but a **thrown** send re-queues it (a timeout after Gmail accepted can double-send). | DOUBLE-SEND RISK | `outreach.ts:623-625,722-725` |
| C19 | More fail-open reads: the shared send count errors to 0, `isDoNotCall` errors to false, `workflowStopped` errors to false. | FAIL-OPEN | `send-cap.ts:23`, `dnc.ts:74-81`, `reply-followup.ts:96-98` |
| C20 | `transmitGmail` sends text exactly as given, with threadId, In-Reply-To and List-Unsubscribe. It returns `id` only, not `threadId`. | REAL | `reply-followup.ts:526-549` |
| C21 | The Station 1:1 hand-off inserts pre-approved bytes into `campaign_recipients` (`custom_subject/body`, a dedicated campaign). The nearest precedent for a frozen external item. | REAL | `station/client-pipeline.ts:287-322`, `0150:170-172` |
| C22 | MCP tools at `/mcp/solomon`: the 2 outreach tools (`list_campaigns`, `outreach_control`), plus `run_autopilot`, `send_booking_link`, `revenue_readiness`, `approve_wholesale_batch` and the rest. Gates are stamped per tool, and a tool missing from the table defaults to `confirm`. | REAL | `solomon-mcp.ts:259,292,303,350,364,523`, `solomon-gates.ts:21-63` |
| C23 | Revenue data: `meetings.source_reply_id → campaign_replies`; `deals.contact_id`, with `stage_won`; `wire_payments(contact_id, amount_cents, status, received_at)` has **no currency column**. | REAL | `0012:19-25`, `0001:70-78,131`, `0013:6-20` |
| C24 | Tests: Miniflare plus esbuild over the real router and every migration, with an in-worker fake `fetch` (unknown URLs get 599). Needs `npm ci` and ≥3 GiB of free disk. Not run here: the clone has no `node_modules`. | REAL harness | `_proof/local-worker.mjs:13-28`, `_proof/deliverability-gate.test.mjs:18-37` |

## 2. Answers to the six questions (details in §§3–8)
1. **How the CRM sends:** C1–C20. Real: a single free-Gmail sender, the CAN-SPAM footer, RFC 8058 headers and endpoint, DSN-on-thread bounces, the suppression list, and hash-bound approval for CRM-internal batches. Missing: per-mailbox caps, spacing, warmup, complaints, and any external manifest. Fail-open: C10, C11, C13, C14, C18, C19.
2. **What the CRM accepts from Solomon over MCP:** reads, `outreach_control`, `set_daemon` and `send_booking_link`. Nothing takes a frozen external manifest with per-item idempotency. §3 adds that.
3. **What it can report:** today, only snapshots (`situation_report`, `revenue_readiness`). §3.5 adds a cursor event feed. Delivery is an MCP **pull**: Solomon is loopback/local-first and needs no inbound port.
4. **BOOKING_REPLY:** send it through the **CRM lane**. See §6.
5. **Suppression sync:** both ways, fail-closed. See §7.
6. **The "unproven" safety work:** the code exists (C9, C13, C16) and has local proofs (`proof:mailbox` MBX-01..07, `proof:deliverability` DG-01..05). Not run here (C24), and not proven in production: the verifier secrets are unset, so recipients are held, and whether migrations 0107, 0112 and 0110 are applied remotely is unknown. The current code also shows the fail-open set C10/C11/C13/C14/C18/C19. **The new lane reuses none of those reads unwrapped** (§8).

## 3. Dispatch protocol (CRM MCP tools, new file `worker/solomon-outbound.ts`)
Scopes: `crm:write` + a new **`outbound:dispatch`** scope for `verify_emails`, `outbound_batch_submit` and `outbound_dispatch`, minted the same way as `wholesale:approve`. Reads need `crm:read`. Halt and suppression adds need `crm:write`.

| Tool | Gate | Input → output |
|---|---|---|
| `outbound_lane_status` | read | `{}` → `{enabled, workflow_state, sender, daily_cap, min_spacing_sec, max_bounce_rate, lane_sent_today, shared_sent_today, shared_cap, bounce:{bounced,window}, sender_paused_until, sender_blocked, verifier:{configured, provider}, verify_cap_left, schema:'lane-v1'}`. Every read is strict: an error throws and never returns a default. |
| `verify_emails` | auto (spend capped CRM-side) | `{emails[1..50], max_age_days:1..30=30}` → per email `{email, verdict:'valid'\|'risky'\|'invalid'\|'unverified', stage:'cache'\|'local'\|'mx'\|'provider'\|'none'\|'cap', provider, reason, checked_at, billed}` (§5) |
| `outbound_batch_submit` | confirm | `{batch_id, manifest_hash, sealed:{tenantId,preparedFor,items,senderIdentity,expiresAt}, approval:{approval_id, approved_by, approved_at}}` → `{status:'ACCEPTED', items:N}`. Idempotent on (batch_id, hash). The same id with a different hash returns `MANIFEST_CONFLICT`. |
| `outbound_dispatch` | confirm | `{batch_id, item_id}` → `{status:'sent'\|'deferred'\|'refused'\|'failed'\|'unknown'\|'halted', code, receipt?:{provider:'gmail', provider_message_id, thread_id, sent_at, event_id:'sent:<b>:<i>'}}` |
| `outbound_halt` | auto | `{batch_id?, reason}` → `{halted:[ids]}`. No id means every ACCEPTED batch. Idempotent. Never resumes anything. |
| `outbound_events` | read | `{after_seq, limit≤200}` → `{events[], next_seq, has_more}` (§3.5) |
| `suppression_list` | read | `{after:{created_at,email}\|null, limit≤500}` → keyset page over `outreach_suppressions` plus `outreach_suppressed_domains` |
| `suppression_add` | auto | `{entries[≤200]:{email\|domain, reason, source_ref}}` → `{added, existing}`. Insert-or-ignore. No removal tool exists, and a test asserts that. |

**3.1 Hand-off and hash check.**
- After `approveOutreachBatch` succeeds, Solomon's dispatch tick calls `outbound_batch_submit` with the **sealed object exactly as stored** (`ob_batches.batch_json`).
- The CRM recomputes `sha256(canonicalJson(sealed))` in `worker/solomon-outbound-hash.ts`, a 20-line port of T3. It must equal `manifest_hash`. The CRM re-hashes the stored `sealed_json` on **every** dispatch.
- A shared golden vector proves the two implementations byte-equal: the same fixture JSON and expected hash in `tests/outbound-dispatch/fixtures/solomon-manifest-v1.json` and `worker/lib/_proof/fixtures/solomon-manifest-v1.json`.
- Validation:
  - each item: `to` is valid, `kind` is FIRST_TOUCH or BOOKING_REPLY, and `fromAddress` equals the lane sender (C1);
  - the body contains `senderIdentity.postalAddress` and `unsubscribeLine`;
  - `unsubscribeToken` is 48 hex characters and unused;
  - `expiresAt` is in the future.

**3.2 Three new hashed item fields (TSS).** They put "who sends, and the working opt-out" inside the owner's hash (T5):
- `fromAddress`: the mailbox address picked by the planner.
- `unsubscribeToken`: 24 random bytes as hex, minted when the item is drafted.
- `threadRef`: the CRM `campaign_replies.id`, BOOKING_REPLY only.

The freeze footer becomes `fromName / postal / unsubscribeLine <unsubscribeBaseUrl><token>`, where config `unsubscribeBaseUrl` is https, for example `https://www.ronininc.org/api/unsubscribe?token=`. The CRM stores the token as `campaign_recipients.unsubscribe_token`, so the existing endpoint (C4) handles both the body link and RFC 8058 one-click with no CRM change. Batches without these fields cannot be dispatched (`ITEM_NOT_DISPATCHABLE`).

**3.3 Idempotent per-item dispatch (key `batchId:itemId`).**
- **CRM:**
  - `solomon_outbound_items PK(batch_id,item_id)`, status `queued`.
  - The claim is `UPDATE … SET status='sending', claimed_at=? WHERE … AND status='queued'`. The same statement inserts the `campaign_recipients` row (id `sob_<sha(b:i)>`, campaign `solomon-outbound`, status `sending`, `sent_day` set at claim so the cap is never undercounted). Because the row is not `queued`, `pickAndSend`/`sendBurst` can never select it (`outreach.ts:594,605`). The campaign is created paused.
  - Gmail 2xx with an id goes to `sent` and stores id and thread (C20 is extended to return `threadId`). The rest of the CRM then handles replies, DSNs and unsubscribes through `ingestMessage` exactly as for its own rows.
  - 429 or a rate-limit response means Gmail did not accept: the row goes back to `queued` and the code is `SENDER_RATE_LIMITED` (deferred), with a pause.
  - Any other non-2xx goes to `failed`.
  - **A throw or timeout after the request goes to `unknown` and is never retried** (this fixes C18).
  - A row left `sending` for more than 10 min is marked `unknown` by the projector.
  - A replay of a key that is not `queued` returns the stored state and receipt and makes **0 Gmail calls**.
- **Solomon:** `ob_dispatch(tenant, batch_id, item_id, state, attempts, code, provider_message_id, updated_at)`.
  - States: PENDING → REQUESTED (committed **before** the MCP call) → SENT / DEFERRED / REFUSED / FAILED / UNKNOWN / NOT_SENT_EXPIRED / HALTED.
  - After a crash or timeout in REQUESTED, the next tick replays the same key. The CRM's answer is authoritative, so nothing double-sends.
  - UNKNOWN counts toward caps and recency and is shown to the owner as "may have been sent: check Sent". It is never retried.
  - SENT is written **only** from a receipt carrying `provider_message_id` (T1): `appendOutboundEvent({kind:'SENT', source:'crm', providerEventId:'sent:<b>:<i>', providerMessageId, touchId:itemId, batchId, mailboxId, approvalId})`.
- **Order and timing:** items go strictly in batch order, one in flight per tenant, only when `now ≥ plannedAt` and `now < expiresAt`. At expiry the rest become NOT_SENT_EXPIRED, with no SENT.

**3.4 Stop propagation (latency defined).**
1. **Local, about 0 s.** The dispatch loop reads `getOutboundControl` immediately before every CRM call. A Stop committed before that read means no further calls. **Worst case: 1 in-flight item**, bounded by the 20 s MCP timeout (T11).
2. **Push, under 1 s plus network.** A listener on `onOutboundChanged` (T7) sees `state ≠ ARMED` with an ACCEPTED batch that still has unsent items, and calls `outbound_halt`. It retries every tick (≤60 s) until acknowledged, logging ledger `outbound.dispatch.halt-sent` and `.halt-acked`.
3. **Structural.** The lane has **no autonomous sender**: the CRM sends a Solomon item only inside an `outbound_dispatch` call. An unacknowledged halt therefore cannot lead to a send. The CRM-side kill (lane off, Revenue Control Stop, or a halted batch) refuses at once.

Every Solomon stop path (pill, voice, stand-down, revenue stop, trip) passes through `stopOutbound` or `tripOutbound`, so all of them reach the CRM.

**3.5 Event feed.**
- **Table:** `solomon_outbound_events(seq INTEGER PRIMARY KEY AUTOINCREMENT, event_id UNIQUE, kind, batch_id, item_id, email, occurred_at, provider_message_id, detail_json, revenue_cents, currency)`.
- **Projector:** `worker/solomon-outbound-events.ts` runs at the start of `outbound_events` and on the 5-minute cron. It scans lane items only (bounded) and does `INSERT OR IGNORE`, which gives deterministic ids. The cursor is `seq`.

| kind | Source of truth | event_id |
|---|---|---|
| `sent` / `failed` / `unknown` / `refused` | dispatch | `sent:<b>:<i>` etc. |
| `bounce` {kind: recipient\|sender, from, text} | `campaign_recipients.status='failed'` with `error LIKE 'bounced:%'` or `'sender-blocked:%'` (C6) | `bounce:<recipient_id>` |
| `delivered` {basis:'no-dsn-72h'} | sent at least 72 h ago with no bounce. The Gmail API has no delivery receipt (C1). | `delivered:<b>:<i>` |
| `reply` {from, subject, snippet, intent, rfc_message_id, thread_id} | `campaign_replies.recipient_id` (C6) | `reply:<campaign_replies.id>` |
| `unsubscribe` | an `outreach_suppressions` row with reason `unsubscribe` or `opt-out` for the item's email, after `sent_at` (C4) | `unsub:<email>` |
| `meeting_booked` / `meeting_held` | `meetings` with `source_reply_id` in the item's replies, status booked or completed (C23) | `meeting:<id>:<status>` |
| `deal_created` / `deal_won` / `deal_lost` | `deals.contact_id` = the item contact, created after `sent_at` | `deal:<id>:<stage>` |
| `paid` {cents, currency:'USD'} | `wire_payments` received for that contact after `sent_at`, attributed to the latest lane item sent before it. USD is the lane's documented assumption (C23 has no currency column). | `paid:<id>` |
| none: complaint | not observable on the Gmail lane (C7) | none |

## 4. Ingestion design (TSS `runtime/outbound/crm-events.ts`, pure plus storage; the pull lives in `runtime/outbound-dispatch.ts`)
- **Cursor:** `ob_crm_sync(tenant, events_seq, events_ok_at, supp_after, supp_ok_at)`. Events are applied one at a time in `seq` order, and the cursor advances after each one. A crash re-applies the event, which is a no-op because every write is idempotent: the `(source,providerEventId)` dedup (T1), `recordSuppression` is idempotent, and the draft id is derived from `providerEventId` (`reply-router.ts:380`).
- **`sent`:** see §3.3. If `provider_message_id` is missing, the event is **rejected and the cursor holds**.
- **`bounce`:** Solomon's classifier runs on `{from, subject, text}` via `routeReply(source:'crm', touchId:item_id)`. If it returns NEEDS_OWNER and the CRM said `recipient`, the event is recorded as **BOUNCED/BOUNCE_HARD plus a suppression** (conservative, so it counts toward the stop). A CRM `sender` result is recorded as BOUNCE_TEMPORARY **plus `tripOutbound('the CRM reports the sending account was blocked')`**.
- **`reply`:** `routeReply` with InboundReply `{replyId:event_id, providerEventId:event_id, touchId:item_id, threadRef:crm reply id}`. This covers opt-out, holds and BOOKING_REPLY drafts (T17). Its limit: it classifies on the Gmail snippet only (C6).
- **Other kinds:**
  - `unsubscribe` becomes `UNSUBSCRIBED` plus an UNSUBSCRIBE suppression.
  - `delivered` becomes DELIVERED; the board labels it "accepted, no bounce in 72 h".
  - meeting, deal and paid events map to `MEETING_*`, `DEAL_*` and `PAID`, attributed through the touch's STAGED row (T1). PAID needs integer cents and a currency.
- **Poison handling:** an unknown kind or a validation failure gives ledger `outbound.crm-ingest.rejected` once, and the cursor holds. The ingestion clock then goes stale, gate G8 closes, dispatch halts, and the board names the event.
- **Freshness rule (review-gaps #3, #6):** dispatch needs a successful event pull **and** suppression pull within the last **15 min**, and an empty Solomon→CRM outbox (§7). Each tick runs pull → sync → readiness → dispatch, so every send sees the previous tick's replies and opt-outs.

## 5. Verification through the CRM (owner decision)
- **Seam:** `server/src/runtime/outbound-crm-verify.ts`, outside `runtime/outbound/`, the same pattern as T16. It exports `crmVerifyEmail(tenantId, {maxChecksPerRun, costMicrosPerCheck}): VerifyEmail`. It calls `verify_emails` with one address per call and `max_age_days:30`. The tick injects it as the daily job's `verifyEmail` only when `SOLOMON_OUTBOUND_VERIFY=crm` **and** config `verifier.maxChecksPerRun > 0`. Otherwise the seam stays absent, every verdict is `unknown`, and nothing is eligible.
- **CRM order, cheapest first.** The existing rule holds: no paid check for an address a cheaper rule excludes. Solomon also only calls for addresses that pass `needsVerification` (T15).
  1. Cache: `email_verifications` from a real provider, checked within `max_age_days`.
  2. `localVerdict`, free (`mailbox-verify.ts:29-38`).
  3. **email-verify.ts** strict MX: a new `domainMailStatus()` returns `'yes'|'no'|'unknown'`. `domainAcceptsMail` stays unchanged for the campaign path.
  4. The paid provider (`mailbox-verify.ts:78-90`), only while `verify_cap_left > 0`.
- **Verdict mapping** (Solomon verdict ← CRM stage/verdict):

| Solomon verdict | From the CRM |
|---|---|
| `deliverable` | `provider`/`cache` `valid` from millionverifier, reoon, zerobounce or neverbounce, checked within 30 d. **Nothing else.** |
| `risky` | provider `risky` (catch-all, unknown, role, accept-all) |
| `undeliverable` | local `invalid`, MX `no`, or provider `invalid` (invalid, disposable, spamtrap, abuse, donotmail) |
| `unknown` | MX `unknown` (a DoH error), a provider HTTP error, no status or unreachable (not cached, C9), no provider key (`none`), the CRM cap reached, a cached row older than 30 d with no budget, a tool error, or any SMTP-callback verdict (C12, ignored) |

- **What it costs and stores:**
  - email-verify.ts is free: Google Public DNS JSON, no key, 4 s timeout, no rate limit coded, no D1 cache (only a per-burst map, `outreach.ts:633`).
  - mailbox-verify.ts makes **one paid provider call per uncached address**: 15 s timeout, no retry, no batching, no coded rate limit, and the key sits in the URL query (`mailbox-verify.ts:43-46,80`). The price per check is set by the provider account and is not in the code.
  - Results are stored in D1 `email_verifications` with `checked_at`. The CRM reuses them for 180 d, but this lane accepts only 30 d.
  - Spend caps: Solomon `verifier.maxChecksPerRun` (default 0, hard max 100; a capped address is held as `VERIFIER_CAP_REACHED`) **and** CRM `solomon_outbound_settings.verify_daily_cap` (default 0, max 500) in `solomon_verify_ledger(day, checks)`. `costMicrosPerCheck` (owner-set) feeds `ActionReceipt.verifierCostMicros` when `billed:true`.
- **At send time (gate C7) the CRM reuses the stored verdict and never re-verifies.** Approval excludes `SPEND_MONEY` (T2). It needs a real-provider `valid` row no older than 30 d; anything else is refused with `VERIFICATION_REQUIRED`, and that refusal is not retried. A staged item was verified the same day, so the row is always fresh. The lane **ignores `allow_risky` and the unverified override** (C10).

## 6. BOOKING_REPLY: send it through the CRM lane (recommended)
| | CRM lane (`outbound_dispatch`, kind BOOKING_REPLY) | Solomon Gmail lane (comms-send-gate) |
|---|---|---|
| Mailbox and thread | The same outreach mailbox that received the reply. threadId and In-Reply-To come from `threadRef` → `campaign_replies.gmail_thread_id/rfc_message_id` (C6, C20). | Solomon's own Google grant, which may be a different account. The thread may be absent in that mailbox. |
| Caps, breaker, Stop, suppression | Shared cap (`send-cap.ts` gains a lane BOOKING_REPLY count), lane gates, halt | **Bypasses** the CRM cap and breaker |
| Approval | The same hash-bound batch approval and idempotency key | Needs a gate extension: per-item approvals minted from a batch, past the in-memory 10-minute TTL (T13), plus a separate `COMMS_SEND_ENABLED` and its own review |
| New code | One kind branch in the dispatch | A gate extension plus a review |

**Decision: CRM lane.** It is safer (one sender, one cap, one suppression list, one Stop) and simpler (no gate redesign). A BOOKING_REPLY skips only the never-contacted rule and the verifier (they wrote to us). It keeps suppression, holds, DNC, caps and Stop. In Solomon, `ReplyDraft` gains `threadRef`, and `fromAddress` is set to the lane sender at freeze.

## 7. Suppression sync, both ways, fail-closed
- **CRM → Solomon:** each tick pages `suppression_list` from `supp_after` and calls `recordSuppression({scope, key, reason, source:'crm', evidenceRef:'crm-supp:<reason>:<key>'})`. The reason maps as follows: unsubscribe and opt-out → UNSUBSCRIBE; bounce → BOUNCE_HARD; invalid-mailbox, invalid-domain and anything unknown → MANUAL.
- **Solomon → CRM:** `recordSuppression` also inserts into `ob_suppression_outbox`, in the same transaction, unless `source:'crm'`. Each tick pushes the outbox through `suppression_add` and marks the rows acked. Domain scope goes to the new `outreach_suppressed_domains`.
- **Failure handling:** if any pull fails or the outbox is not empty, dispatch is held (G7). The CRM also re-screens its own list at send time (C6 in §8), so each side is authoritative for its own list and the union always wins.
- **Governance:** adding a suppression is **automatic** (safety-increasing, like `outreach_control pause` in `solomon-gates.ts:44`). This is stricter than arch §5.10's "proposals" (see OWNER DECISION D5). There is never an automatic removal, on either side.

## 8. Gates (all must pass; every one fails closed; everything defaults OFF)
**Solomon, before each `outbound_dispatch`** (pure `evaluateDispatchGates` in `runtime/outbound/dispatch-store.ts`):
- **G1** `SOLOMON_OUTBOUND_DISPATCH==='1'`. Otherwise there is no timer and no listener.
- **G2** Control is ARMED. A missing row, STOPPED or TRIPPED refuses.
- **G3** The batch is APPROVED. The stored JSON re-hashes to `manifest_hash`, which equals the `outbound.batch.approved` hash, and the CRM submit is ACCEPTED.
- **G4** `plannedAt ≤ now < expiresAt`. `fromAddress` equals the config mailbox address, which equals `lane.sender`.
- **G5** A fresh (≤5 min) CRM readout through `checkAndTripOutbound`, **plus** a stricter `dispatchHoldReason`. It requires `verifierConfigured===true`, `breakerTripped===false` (null refuses, fixing T10), lane `bounce.bounced/window ≤ 0.03` once window ≥ 20, `sender_paused_until` null, `sender_blocked` false, `enabled` true and `workflow_state==='active'`. A null readout or a throw trips.
- **G6** The approval-time re-screen runs again for the item (`outreach-batch.ts:322-328`).
- **G7** Suppression pull ≤15 min old and the outbox is empty.
- **G8** Event pull ≤15 min old with the cursor not held.
- **G9** Per-mailbox: SENT plus UNKNOWN today `< min(cap,50)`, and the last SENT is at least `max(spacing,60 s)` ago. This is re-checked at send time, not only when planned.
- **G10** The `ob_dispatch` state allows it (PENDING, DEFERRED or REQUESTED for a replay).
- **G11** One in-flight call per tenant.

**CRM, inside `outbound_dispatch`.** Every read is strict (a thrown error refuses); none of the C13/C19 `.catch` defaults are reused.
- **C1** Scope `outbound:dispatch`.
- **C2** `solomon_outbound_settings.enabled=1`. This is the daemon `solomon-outbound`, tier `sends`, default 0. **It can be armed only from the CRM admin session:** `setDaemonFromSolomon` refuses `on:true` for it. Stop disarms it (C16).
- **C3** The `revenue_workflow_state` row exists and reads `active`.
- **C4** The batch is ACCEPTED, the stored hash re-verifies, and `now < expires_at`.
- **C5** The atomic claim (§3.3).
- **C6** The email is not in `outreach_suppressions`, its domain is not in `outreach_suppressed_domains`, and it is not on DNC. For FIRST_TOUCH, no `campaign_recipients` row exists for the email (the CRM's "never double contact" is stricter than Solomon's 90 days, and the CRM rule wins).
- **C7** The verifier row (§5).
- **C8** Lane bounce `≤ max_bounce_rate` (0.03, with window ≥20) **and** <3 hard bounces in the last 50, the sender is not paused, and `senderBlockStreak` is not blocked. The lane never clears a pause (unlike C14).
- **C9** Lane daily cap (default 10, max 50), shared cap (C2), and per-sender spacing ≥ `min_spacing_sec` (default 300) since the last Gmail send of any kind.
- **C10** `GOOGLE_OUTREACH_EMAIL === item.fromAddress` and a send-scope token.
- **C11** The body carries the postal address and the unsubscribe line. The lane sends `subject` and `body` **byte-for-byte**, with List-Unsubscribe headers built from the item token. **The CRM appends no footer.**

Status-doc stop conditions (f) map to G5, C8 and G9 (trailing bounce ≤3% over 50), G5 and C7 (verifier configured), and G5 and C8 (breaker not tripped).

## 9. Governance trace (Intent → Evidence → Governance → Decision → Authorization → Audit)
| Step | Intent | Evidence | Governance | Decision | Authorization | Audit |
|---|---|---|---|---|---|---|
| Verify | prove a mailbox before drafting | local / MX / provider stage | cheapest-first; run cap and CRM daily cap; 30 d | verdict | standing: owner set caps above 0 and `SOLOMON_OUTBOUND_VERIFY=crm` | `ActionReceipt.verifierChecks/CostMicros`; CRM `solomon_verify_ledger` |
| Submit | hand over the exact batch | sealed JSON, hash, approval id | CRM re-hash, validation | ACCEPTED or refused | the owner's Send All (hash) | ledger `outbound.dispatch.submitted`; CRM `audit_log` |
| Dispatch item | send one approved item | gates G1–G11 and C1–C11 | `send-email` never graduates (T14) | sent, deferred, refused or unknown | the batch approval for this item hash, plus env flag, plus CRM lane on | `ob_dispatch` and ledger ACTION; SENT only with a Gmail id; CRM `solomon_outbound_items` |
| Halt | stop the CRM side | control state change | always allowed, idempotent | HALTED | anyone (safety-increasing) | ledger `halt-sent/acked`; CRM row |
| Ingest | learn outcomes | CRM events with stable ids | idempotent; poison holds the cursor | ledger rows, suppressions, trips, drafts | none (read, safety-increasing) | `ob_events`; ledger `crm-ingest.*` |
| Suppression sync | never mail an opt-out | both lists | add-only, both ways | union | none (safety-increasing, D5) | ledger `outbound.suppression.synced` {in, out} |
| UNKNOWN | never guess a send | lost acknowledgement | counts as sent for caps; never retried | owner review | owner | ledger DECISION `dispatch.unknown` |

## 10. Work package CRM (repo `ronininc-crm`; builder C)
**New files:**
- `migrations/0187_solomon_outbound.sql`:
  - `solomon_outbound_settings(id 'default', enabled 0, daily_cap 10 CHECK 1..50, min_spacing_sec 300 CHECK ≥60, max_bounce_rate 0.03, verify_daily_cap 0 CHECK 0..500, updated_at)` plus a seed row;
  - `solomon_outbound_batches`;
  - `solomon_outbound_items`, with `unsubscribe_token UNIQUE`;
  - `solomon_outbound_events`;
  - `outreach_suppressed_domains`;
  - `solomon_verify_ledger`.
- `worker/solomon-outbound.ts`: the tools, the dispatch, and the strict reads.
- `worker/solomon-outbound-hash.ts`
- `worker/solomon-outbound-events.ts`: the projector, plus the 10-minute stale `sending`→`unknown` rule and expiry.
- `worker/lib/_proof/solomon-outbound.test.mjs`, `worker/lib/_proof/solomon-manifest-hash.test.mjs` and `worker/lib/_proof/fixtures/solomon-manifest-v1.json`.

**Edited files** (`outreach.ts` is **not** edited):
- `worker/solomon-mcp.ts` (one `registerSolomonOutboundTools(...)` call); `worker/solomon-gates.ts` (the 8 tools, classified as in §3); `worker/daemons.ts` (the `solomon-outbound` entry); `worker/revenue-readiness.ts` (refuse arming it from MCP; a `solomon_lane` block); `worker/send-cap.ts` (the BOOKING_REPLY count).
- Additive only: `worker/email-verify.ts` (`domainMailStatus`; existing exports unchanged); `worker/mailbox-verify.ts` (`verifyEmail(…, opts?:{maxAgeSec})`); `worker/reply-followup.ts` (`transmitGmail` also returns `threadId`); `worker/index.ts` (`track(env,'solomon-outbound-project', …)` in `scheduled`); `package.json` (`proof:solomon-outbound`, `proof:solomon-manifest-hash`).

**Tests** (Miniflare harness C24; fake fetch counts Gmail, DoH and verifier calls; any other URL gets 599):

| ID | Expected outcome |
|---|---|
| SO-01 | Submit with the right hash returns ACCEPTED with N queued and 0 Gmail calls. Resubmitting is idempotent. The same id with another hash returns MANIFEST_CONFLICT. |
| SO-02 | One changed body byte returns MANIFEST_MISMATCH and stores nothing. |
| SO-03 | The golden vector hash equals the constant pinned in TSS D03. |
| SO-04 | With default settings, dispatch returns LANE_DISABLED with 0 Gmail calls. `set_daemon('solomon-outbound',on,go_ahead)` over MCP is refused. |
| SO-05 | Workflow `stopped` (the migration default), a missing row, or a DB error returns WORKFLOW_STOPPED. |
| SO-06 | Happy path: 1 Gmail call. The MIME body equals `item.body` byte-for-byte. List-Unsubscribe carries the item token and One-Click is set. The receipt has `gm-1/th-1` and event `sent:<b>:<i>`. |
| SO-07 | A replay returns the same receipt, and the Gmail call count stays 1. |
| SO-08 | Gmail throws after the request: `unknown`. A replay returns `unknown` with 1 Gmail call. A row stale in `sending` for 10 min becomes `unknown`. |
| SO-09 | 429: the row goes back to `queued` and the result is deferred. The next dispatch returns SENDER_PAUSED (the lane never clears a pause). |
| SO-10 | A suppressed address, a suppressed domain or DNC returns refused with 0 Gmail calls. A DNC lookup that throws returns refused. |
| SO-11 | No verification row, provider `none`, `risky`, or `valid` from 31 days ago returns VERIFICATION_REQUIRED, with 0 verifier calls and 0 Gmail calls. |
| SO-12 | 2 bounced out of 20 returns BOUNCE_RATE. A bounce read that throws returns refused (not 0%). |
| SO-13 | `daily_cap` 2 makes the 3rd send DAILY_CAP. A second send within 300 s returns SPACING (deferred). A shared-count error returns refused. |
| SO-14 | Halt gives HALTED, after which dispatch returns BATCH_HALTED. Past expiry returns BATCH_EXPIRED. |
| SO-15 | A DSN on the thread produces a `bounce` event. An unsubscribe GET with the item token produces `unsubscribe`. A reply produces `reply` with its thread id. `seq` strictly increases, `after_seq` pages, and re-projecting adds 0 rows. |
| SO-16 | `verify_emails`: junk gives `invalid` from `local` with 0 provider calls. NXDOMAIN gives `invalid` from `mx` with 0 provider calls. A DoH error gives `unverified` from `mx`, not cached, 0 provider calls. A provider `ok` gives `valid` with `billed:true`; repeating it gives the cache with `billed:false`. A 31-day-old row is re-checked. Cap 0 gives `cap` with 0 provider calls. |
| SO-17 | BOOKING_REPLY sends with the threadId and In-Reply-To of `threadRef`, and is counted in `sharedEmailsSentOnDay`. |
| SO-18 | `suppression_add` and keyset paging work. The source has no DELETE or remove tool. |
| SO-19 | `sendBurst` and the cron send 0 lane rows, even with the `solomon-outbound` campaign set `active`. |

## 11. Work package TSS (this repo; builder S. Its files are disjoint from the CRM package)
**New files:**
- `server/src/runtime/outbound/dispatch-store.ts`: tables `ob_dispatch`, `ob_crm_sync` and `ob_suppression_outbox`, created through `ensureOutboundTables`; the state machine; `evaluateDispatchGates`; `dispatchHoldReason`.
- `server/src/runtime/outbound/crm-events.ts`
- `server/src/runtime/outbound-dispatch.ts`: `startOutboundDispatch({env, deps})`, the tick (pull, sync, readiness, dispatch) and the Stop listener.
- `server/src/runtime/outbound-crm-verify.ts`
- `tests/{outbound-dispatch, outbound-crm-ingest, outbound-crm-verify}/run.ts` plus fixtures.

**Edited files:**
- Under `runtime/outbound/`: `store.ts` (DDL); `outreach-batch.ts` (the §3.2 fields, the footer URL, an exported `sealedBatch()`); `daily-job.ts` (set `fromAddress` and the token; `VERIFIER_CAP_REACHED`); `reply-router.ts` (`threadRef`); `suppression.ts` (the outbox insert); `config.ts` (`unsubscribeBaseUrl`, `verifier {maxChecksPerRun 0..100, costMicrosPerCheck}`); `snapshot.ts`.
- `runtime/ronin-crm-mcp.ts` (8 typed methods); `runtime/outbound-daily-tick.ts` (inject the CRM verifier, §5); `server/src/index.ts` (start dispatch in the listen callback, after the tick).
- `contracts/outbound-wire.ts`: `dispatch:{enabled, lane:'ON'|'OFF'|'UNKNOWN', holdReason, counts{pending,sent,deferred,refused,unknown,notSent}, nextAt, lastEventsAt, lastSuppressionSyncAt, items{[itemId]:{state,code}}}`.
- UI, Machine primitives only, per CLAUDE.md:
  - `app/src/machine/outboundBatchView.ts`, `OutboundBatchMachine.tsx`: a DISPATCH row "SENT 3 OF 8 · NEXT 9:05 AM" or "HELD: <reason>", plus a per-tile stamp. While dispatch is off, the footer keeps "NOTHING TRANSMITTED".
  - `OutboundPill.tsx`: "SENDING 3/8".
- `tests/outbound-batch-view`, `tests/outbound-wire-contract`.
- `package.json`: 3 scripts.

| Suite | IDs and expected outcomes |
|---|---|
| `test:outbound-dispatch` | **D01** No flag: `started:false`, 0 CRM calls. **D02** STOPPED or TRIPPED: 0 dispatch calls. **D03** The submitted `sealed` re-hashes to `manifestHash`; the golden vector equals the pinned constant; only items whose `plannedAt` has come are sent (09:05 is not sent at 09:01). **D04** A receipt without an id gives no SENT, the item UNKNOWN and a ledger alert. **D05** A crash in REQUESTED replays the same key: 1 SENT row, fake CRM send counter 1. **D06** Stop after item 1: item 2 is never called; halt is called in the same tick; a throwing halt is retried and its ack logged. **D07** `broker.setArmed(false)` behaves like D06. **D08** A null or throwing readout, `breakerTripped:null` or `bounce 3/50`: 0 dispatches, TRIPPED. **D09** A suppression pull older than 15 min or a non-empty outbox: SUPPRESSION_SYNC_STALE. **D10** A stale or held event cursor: EVENTS_STALE. **D11** Mailbox cap 2 with 2 SENT is CAP_REACHED; spacing is re-checked. **D12** After `expiresAt`: NOT_SENT_EXPIRED, 0 calls. **D13** VERIFICATION_REQUIRED becomes REFUSED and is never retried; SPACING becomes DEFERRED and is retried. **D14** A sender mismatch gives MAILBOX_MISMATCH. **D15** The R04/OR11 import closure still holds, and `outbound-dispatch.ts` is outside `runtime/outbound/`. **D16** The fetch spy, the Gmail-transport spy and the comms-gate spy all stay at 0. |
| `test:outbound-crm-ingest` | **I01** A `sent` event gives SENT with its id; a duplicate is a no-op. **I02** A missing id is rejected and the cursor holds. **I03** A "550 5.1.1" text gives BOUNCED HARD, a suppression, and a count toward the stop. **I04** An unreadable text with CRM `recipient` gives HARD. **I05** `sender` gives TEMPORARY and TRIPPED. **I06** A "remove me" reply gives an UNSUBSCRIBE suppression; "interested" gives a BOOKING_REPLY draft with `threadRef`. **I07** `unsubscribe` gives UNSUBSCRIBED plus a suppression. **I08** Meeting, deal and paid events attribute to the touch's segment; paid without a currency is rejected. **I09** 3 pages with a crash mid-page 2: row counts are exact, no duplicates. **I10** CRM rows map into `ob_suppressions`; the outbox is pushed and acked; a CRM error keeps the outbox and blocks dispatch. **I11** `delivered` gives DELIVERED. **I12** An unknown kind is rejected and the cursor holds. |
| `test:outbound-crm-verify` | **V01** No env: the seam is absent and the daily job marks every address `unknown`. **V02** Every row of the §5 mapping table, plus a tool throw giving `unknown` and the request carrying `max_age_days:30`. **V03** `maxChecksPerRun` 3 with 5 candidates: 3 calls and 2 VERIFIER_CAP_REACHED; cost is counted only when `billed:true`. **V04** Addresses already excluded by a cheaper rule: 0 calls. **V05** Import closure holds. |

**Neighbours that must not move** (baselines from `slice2-qa.md`):
- outbound-screen-plan 12/12, outbound-ledger 54/54, outbound-daily-job 20/20 (plus **J10** fields set, **J11** verifier cap);
- outbound-routes 14/14, outbound-voice 17/17, outbound-tick 13/13;
- outbound-wire-contract 5/5 → 6/6, outbound-batch-view 15/15 → 17/17;
- `tests/machine-board-lock` 6/6, ronin-crm 75/75, control-surface-authority 103/103;
- local-process-guard 36/37 and control-turn-integration 52/53 (both pre-existing failures);
- server and app `tsc` exit 0.

## 12. Proof commands
- **TSS:**
  - `npm run test:outbound-dispatch`, `npm run test:outbound-crm-ingest`, `npm run test:outbound-crm-verify`;
  - every neighbour above, run as `npm run test:<x>`, or `node --experimental-sqlite ./server/node_modules/tsx/dist/cli.mjs tests/<x>/run.ts` for crm-engines, revenue-operator, scheduling, supplier-negotiation and machine-board-lock;
  - `./server/node_modules/.bin/tsc --noEmit -p server/tsconfig.json` and `app/node_modules/.bin/tsc --noEmit -p app/tsconfig.json`.
  - Never `test:all` (CLAUDE.md).
- **CRM** (from the repo root, after `npm ci`, with ≥3 GiB free):
  - `npm run typecheck`, `npm run migrations:drift`, `npm run proof:solomon-manifest-hash`, `npm run proof:solomon-outbound`;
  - regressions: `npm run proof:outreach`, `proof:deliverability`, `proof:mailbox`, `proof:email`, `proof:reply-followup`, `proof:revenue-control`, `proof:revenue-readiness`, `proof:solomon-drive` (gate classification), `node worker/lib/_proof/sender-block.test.mjs`, `node worker/lib/_proof/daemon-switchboard.test.mjs`.
  - No `wrangler` command. Proofs use Miniflare locally.

## 13. Deployment and activation checklist (owner; sending stays OFF until step 8)
1. Merge the TSS slices 1–3 and the CRM PR. No flag is set by merging; the lane defaults to `enabled 0` and `verify_daily_cap 0`.
2. CRM deploy (owner): `npm run migrations:drift`, then `npx wrangler d1 migrations apply ronin-crm --remote` (adds 0187 only), then `npx wrangler deploy`. Check `outbound_lane_status`: it should report `enabled:false` and the expected sender.
3. Sender (D1): if moving to a domain mailbox, publish SPF, DKIM and DMARC until the deliverability panel shows `dns_auth.ready:true` (`outreach.ts:862-882`). Reconnect Google as that account, set `GOOGLE_OUTREACH_EMAIL`, and redeploy.
4. Verifier (D2): `npx wrangler secret put EMAIL_VERIFY_PROVIDER` and `EMAIL_VERIFY_KEY`, buy credits, and set `verify_daily_cap` in the CRM admin.
5. **Verifier proof (required before any arm):** run `verify_emails` on 10 known addresses: 5 inboxes the owner controls, and 5 from the 87 that bounced. **Pass means exactly 5 `valid` and 5 `invalid`, all with a real provider.** Record the result in the ledger. If it fails, stay OFF.
6. **Bounce condition:** in `revenue_readiness`, the breaker must not be tripped and `sender_paused_until` must be null. Because the 7-day window will be empty after the pause, the positive proof is step 5 plus a **canary batch** (D4): 2–3 of the owner's own Gmail and Outlook seed inboxes. Expect SENT with Gmail ids, a `delivered` event at 72 h or the replies showing up, and an unsubscribe click producing an `unsubscribe` event and a suppression on both sides.
7. CRM admin (owner session): Revenue Control **Start**, then switch the daemon `solomon-outbound` **on**, with `daily_cap 5` and `min_spacing_sec 300`.
8. Solomon: set config (`unsubscribeBaseUrl`, a mailbox whose address equals the CRM sender, cap ≤5, spacing ≥300, `verifier.maxChecksPerRun`, `costMicrosPerCheck`), declare the test (D4), set `SOLOMON_OUTBOUND_VERIFY=crm` and `SOLOMON_OUTBOUND_DAILY=1`, and arm. The next morning, review the batch and Send All it, then set **`SOLOMON_OUTBOUND_DISPATCH=1`**, restart, and watch the first SENT receipt on the board.
9. Ramp: after 20 sends with 0 hard bounces and 0 sender-block events, raise the lane cap to 10/day. Never above 10/day without re-reading D1.
10. Rollback (any one of these is enough): the pill **Stop**, "stop outbound", stand down, CRM Revenue Control Stop, the CRM daemon off, or unsetting `SOLOMON_OUTBOUND_DISPATCH`.

## 14. OWNER DECISIONS
- **D1. Sending mailbox and provider.** (a) Keep `ronininc2026@gmail.com`: free, but a free Gmail with no SPF/DKIM/DMARC under ronininc.org, and the account was blocked on 2026-09-15 after 95 sends (`outreach.ts:405-408`). (b) A Google Workspace mailbox on ronininc.org, e.g. `outreach@ronininc.org` (the CRM's own `recommended_sender`, `outreach.ts:873`): same code path, needs DNS records, **costs a paid seat**. (c) An Amazon SES lane (`LEADGEN-SPINE-STATUS.md:59-63`): not built, charges per message, and the only option that would add a complaint feed (C7).
  - **Recommend (b)** for this slice, at ≤10/day, accepting no per-recipient complaint data and doing a weekly Postmaster Tools check. Revisit (c) above 50/day.
- **D2. Verifier spend** (the verifier itself is decided: the CRM path).
  - Pick one provider the code supports: millionverifier, reoon, zerobounce or neverbounce (`mailbox-verify.ts:42-47`). **Each uncached check consumes paid credits.** The price is the provider's and is not in the code.
  - Caps: **Solomon `maxChecksPerRun` 40** (2 segments × 20 leads), **CRM `verify_daily_cap` 60**, plus a one-time 10-check proof (step 5).
  - The DNS pre-check (email-verify.ts) is free and runs first, so a dead domain never costs a credit.
  - **Recommend:** the provider with the lowest per-check price that the owner holds credits for, with those caps, and also setting `allow_risky=0` for the CRM's own campaigns (C10). The lane ignores `allow_risky` regardless.
- **D3. BOOKING_REPLY lane.** **Recommend the CRM lane** (§6). The alternative is the Solomon Gmail lane, which needs a comms-send-gate extension, its own review, and `COMMS_SEND_ENABLED`.
- **D4. First segment and volume.** Day 0: a canary batch of 2–3 of the owner's own seed inboxes. Then **one** segment of local service businesses in the owner's metro, **observed** addresses only (no pattern guesses), `testVolume 40`, kill rules `bounceRate > 3% (min 20)` and `positiveReplyRate < 2.5% (min 40)`. Lane cap 5/day for days 1–3, then 10/day; spacing 300 s; window 09:00–16:00 in the business zone.
  - **Recommend exactly this.** The other option, starting with warm CRM contacts as the status doc suggests, belongs to the CRM reply lanes, not cold dispatch.
- **D5. Automatic suppression push to the CRM:** add-only and safety-increasing. Arch §5.10 said "proposals". **Recommend automatic.** An opt-out waiting for a tap is the "remove me and we emailed again" bug (review-gaps #3).
- **D6. Two-key arming:** the CRM lane can be switched on only from a CRM admin session, never over MCP. **Recommend yes.** Solomon alone can then never arm both sides.

## 15. Out of scope, filed as follow-ups
T12 (the wholesale `attestation` mismatch); hardening the CRM campaign path's fail-open reads (C10, C11, C13, C14, C18, C19) and its loose 8% breaker; a provider with complaint webhooks; resolving an UNKNOWN send by searching Sent with `rfc822msgid:` (needs proof that Gmail keeps a supplied Message-ID); the status-brief OUTREACH card.
