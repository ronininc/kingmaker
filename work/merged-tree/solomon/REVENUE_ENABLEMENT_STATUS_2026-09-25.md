# Solomon + Ronin CRM Revenue Enablement Status

Date: 2026-09-25 (America/Phoenix)

Updated: 2026-09-26 with the owner's three-control operating model and seven-day mission.

Branch: `codex/revenue-enablement-20260925`

Scope: preparation and reviewable code only; no sends, purchases, publishing, deployment, production changes, or merges were performed.

## Executive decision

The fastest credible path to revenue is not more cold-email volume. It is to package one narrow paid service, recover the warmest safe opportunities already in the CRM, and make every reply, appointment, deal, and payment attributable. The observed 48% bounce rate makes new bulk outbound unsafe until the verifier/suppression/pause work in the active CRM session is finished and proven.

## Current funnel facts

These are recovered observations supplied from the active production sessions, not claims re-queried by this branch:

- CRM snapshot: 230 leads, 8 customers, 56 archived records, and 1 open deal.
- Deliverability review: 87 genuine bounced addresses and a 48% bounce rate.
- SMTP port 25 is unavailable from both Cloudflare Workers and the operator's home connection.
- The CRM `run_day` deployment was reported at commit `0d9b74d` with 6/6 proof; Solomon's morning-flow proof was reported at 14/14.
- This checkout contains the Solomon `run_day` integration and its explicit approval boundary. It proposes once, calls CRM `run_day` with `arm_safe: true` only after “go ahead,” and says that outbound or paid actions are not approved.
- The supplied sibling path `/Users/robbiebrown/Projects/Ronininc.org` currently contains the Ronin marketing site at `66d5de6`, is on `codex/seo-service-coverage`, and has a pre-existing modified i18n file. It does not contain object `0d9b74d`. It was inspected read-only and left untouched.

Important interpretation limits:

- Current status buckets are not a historical lead-to-customer conversion rate.
- One open deal does not reveal its stage, amount, age, or probability from the recovered facts.
- There is no grounded reply-to-appointment-to-payment attribution in the exposed `situation_report` contract.
- No customer result, ROI, or performance claim is supported yet.

## Revenue hypothesis and proposed offer

### Seven-day operator mission

The owner clarified that daily input and manual final posting are acceptable; continuous searching, routine negotiation, sorting, and one-at-a-time approvals are not. The operating objective is therefore:

- stretch outcome: **two signed wholesale contracts plus one paid CRM/build customer in seven days**;
- cash score: money actually received inside the window;
- booked score: signed contract value inside the window;
- pipeline score: grounded opportunities with a named counterparty, source evidence, next action, and expiry;
- operating input: the owner may set direction each day and perform final manual posts/builds;
- required controls: **Start**, **Send All**, and **Stop**;
- exception-only interrupts: contract signature, purchase, money movement, title/legal issue, an offer outside approved price/margin bounds, or a material change to the frozen message batch.

Twenty-four-hour searching can materially increase qualified deal flow. It cannot control seller responsiveness, title/diligence results, buyer funding, or signature timing, so the scorecard keeps discovery, signed/booked value, and collected cash separate rather than claiming they are interchangeable.

`Start` authorizes read/search/compare/draft work, not external commitments. `Send All` authorizes the exact tamper-evident batch visible to the owner; future or modified messages require a new batch authorization. `Stop` must disarm watchers/campaigns and prevent new dispatch while preserving queued work for later review.

### Offer: 14-Day Revenue Recovery Sprint

Target customer: a local service business that already has a CRM or contact list, sells a service worth enough to justify human follow-up, and can fulfill new work now.

Promise: “Turn the contacts you already have into a clean, prioritized, approval-gated follow-up system that shows the next sales action and traces replies, appointments, deals, and payments.”

Deliverables:

1. CRM/contact audit and duplicate cleanup plan.
2. Bounce, disposable, spam-trap-risk, and suppression screening before outbound.
3. One narrow ICP segment and one evidence-based offer.
4. A booking path with source/campaign identifiers.
5. Approval-gated reply and follow-up drafts; no autonomous sends.
6. A daily Solomon revenue brief with live funnel math, one ranked next action, and visible data gaps.
7. A reply → appointment → deal → payment attribution report.

Proposed founding price, requiring owner approval: **$1,500 one-time for the sprint**, followed by an optional **$500/month** monitoring and optimization plan. These are proposed prices, not existing prices or proven market acceptance.

CTA: **Book a 20-minute Revenue Recovery Audit.** The call qualifies list health, offer economics, fulfillment capacity, and access readiness. Qualified prospects receive the fixed-scope sprint proposal; unqualified prospects receive no automated sequence.

### Qualification gate

A prospect is launch-ready only when all are true:

- existing CRM/list and a lawful basis for the intended contact;
- reachable decision maker and clear service territory;
- defined offer, fulfillment capacity, and a human owner for replies;
- domain/mailbox authentication and sender identity reviewed;
- address verification and suppression completed;
- no current deliverability pause;
- source, campaign, and booking attribution identifiers assigned.

High-risk or unready records stay out of outbound: known bounces, unsubscribes, complaints, disposable addresses, suspected traps, unverifiable addresses, duplicates, and records without a defensible contact basis.

## Revenue critical path

1. **Protect the sender first.** Keep outbound paused while the 48% bounce condition remains and until the active verifier/suppression implementation is merged, deployed, and proven. This branch intentionally does not duplicate that work.
2. **Sell one offer.** Approve the sprint positioning, price, target segment, and audit CTA. Avoid advertising a general-purpose AI platform as the first purchase.
3. **Work warm intent before cold volume.** Rank unread replies, scheduled/proposed meetings, proposals, active contacts, then leads. Drafting is safe; every external send remains approval-gated.
4. **Make the funnel observable.** Use live CRM records for current mix and pipeline math, label non-measurable history, and add event-level attribution in the CRM.
5. **Run a tiny controlled launch.** After deliverability proof, manually approve a small, verified segment and stop automatically if the safety threshold is crossed.
6. **Close and learn.** Record reply disposition, appointment outcome, deal outcome, payment, objections, and loss reasons before scaling traffic or ad spend.

## Implementation completed in this branch

- Added a read-only `revenue-brief` CRM command for phrases including:
  - “show me my revenue funnel”
  - “what is our next best sales action?”
  - “what should I do next to make money?”
- Wired the command to the existing live `situation_report`; no new CRM write or external send path was added.
- Added honest funnel calculations:
  - open deal count/value;
  - revenue and payment count;
  - current contact mix and customer share of non-archived lifecycle records;
  - proposal/won/lost counts;
  - historical close rate only when decided outcomes exist.
- Added a deterministic next-action ranking:
  1. unread replies;
  2. scheduled/proposed meetings;
  3. proposals;
  4. active contacts/leads;
  5. offer/prospect capture when the CRM is empty.
- Every action that could communicate externally explicitly says approval is still required.
- The report names attribution and history gaps rather than manufacturing conversion numbers.
- Added a focused 15-check proof suite and end-to-end assertions in the existing Ronin CRM test.
- Added `docs/REVENUE_RECOVERY_LAUNCH_COPY.md` with claim-safe landing, outreach, discovery, proposal, and tracking copy. It is explicitly draft-only until owner approval.
- Added tamper-evident one-click supplier negotiation approval: the exact ordered messages, price target, walk-away price, margin, source, and timestamp are SHA-256 bound. Any changed or added message invalidates `Send All`.
- Batch authority is restricted to negotiation messages and explicitly excludes purchases, contracts, spending, listing publication, and price changes. Negotiation copy now states that final order approval is still required.

## Tests and proofs

- `tests/revenue-brief/run.ts`: **15/15 passed** using Node 24 and the repository's installed TSX toolchain.
- `tests/crm-engines/run.ts`: **14/14 passed**, including the governed `run_day` approval flow.
- `tests/supplier-negotiation/run.ts`: **15/15 passed**, including frozen-batch `Send All`, tamper rejection, named-operator enforcement, and non-binding negotiation copy.
- `tests/ronin-crm/run.ts`: all newly added language, live report, funnel-math, approval, and attribution-gap checks passed. Suite total was **35/36** because the existing unrelated assertion for “pull up the Valley Titans deal” routes to `question` instead of `crm` at this checkout's baseline.
- Full server TypeScript build (`npm --prefix server run build`): **passed**.
- No live MCP call, send, deployment, or production mutation was used as a test.

## CRM attribution patch specification for handoff

The current Solomon contract can report snapshots but cannot prove which activity produced money. The CRM should add an append-only revenue-event spine (or equivalent existing-table fields) with:

- identity: `event_id`, `tenant_id`, `contact_id`, `campaign_id`, `touch_id`, `channel`;
- acquisition: `source`, `source_detail`, `utm_source`, `utm_medium`, `utm_campaign`, `landing_variant`;
- sequence: `sent_at`, `delivered_at`, `bounced_at`, `reply_at`, `reply_disposition`, `meeting_id`, `meeting_booked_at`, `meeting_outcome`, `deal_id`, `deal_stage_at`;
- money: `payment_id`, `revenue_cents`, `currency`, `received_at`;
- governance: `approval_id`, `approved_by`, `provider_message_id`, `created_at`;
- correctness: idempotency uniqueness on provider event/message/payment identifiers and append-only corrections rather than silent overwrites.

Extend `situation_report` or add `revenue_funnel` with a bounded date window and these grounded aggregates:

- contacts reached, delivered, bounced, replied, positive replies;
- appointments booked/held;
- deals created/won/lost and open pipeline value;
- revenue received and payment count;
- source/campaign breakdown;
- stage age and cohort conversion;
- explicit numerator, denominator, and window for every rate.

No CRM patch was applied because the supplied sibling repository is not the deployed CRM source tree and has active unrelated work.

## Open-source pattern review

No third-party code was copied. The following patterns are suitable for clean-room adaptation after dependency/security review:

| Repository | License observed | Pattern worth adapting |
| --- | --- | --- |
| `oneshot-agent/oneshot-gtm` | MIT | approval queue, per-action cost/outcome receipts, local attribution ledger |
| `LaGrowthMachine/gtm-system` | MIT | rank campaigns by revenue and handle replies as a first-class workflow |
| `warmbly/warmbly` | Apache-2.0 | per-mailbox caps/spacing, shared inbox, bounce/complaint suppression, deliverability telemetry |
| `axelfreeman/marketing-mindset` | MIT | declare test volume and kill rules before interpreting results |

Source topic: <https://github.com/topics/cold-email>. License statements were checked on the repositories themselves on 2026-09-25. AGPL repositories must remain local-only unless obligations are deliberately accepted; unlicensed repositories are reference-only.

## Unresolved risks

- The 48% bounce observation is a stop condition; sending now risks sender reputation and further loss.
- The active CRM verifier work is outside this branch; its merge/deploy/proof status is unknown here.
- The production CRM source checkout was not located at the supplied sibling path.
- The revenue brief is limited by the current situation-report schema and cannot attribute revenue by source/campaign.
- Legal basis, opt-out behavior, sender identity, domain authentication, and jurisdiction-specific outreach requirements need owner/legal review before any cold campaign.
- The offer and prices have not been validated with buyers.
- The one existing route-test failure should be triaged separately; it is not caused by the revenue command.
- Ads exist, but publishing or using them before a single offer/CTA and attribution path are approved would create unmeasurable traffic.

## Exact owner approvals needed

Nothing below is implied by approval of this code branch. The owner must explicitly approve each applicable item:

1. Offer name, scope, founding price, optional monthly price, ICP, and audit CTA.
2. Which booking/landing URL will receive traffic and the exact public copy.
3. Any website or ad publication.
4. Any third-party verifier account, purchase, credentials, or spend.
5. CRM verifier/suppression/pause deployment and production migration.
6. The initial recipient segment and each outbound batch/campaign activation.
7. The exact outbound copy, sender identity, channel, schedule, and volume cap.
8. Any reply send, booking-link send, paid action, or money movement performed by Solomon.
9. Merge/deploy of this Solomon branch and the separate CRM attribution implementation.

## Next 24-hour launch sequence

This is a launch checklist, not authorization to execute external actions.

### Hours 0–2: decide

- Approve or revise the sprint offer, price, ICP, and “Revenue Recovery Audit” CTA.
- Name one human reply owner and one fulfillment owner.
- Identify the actual production CRM repository/worktree and verifier branch/commit.

### Hours 2–6: protect and segment

- Finish and test the active HTTPS verification/suppression/pause work.
- Re-verify the candidate list; exclude all unsafe/unknown records per owner policy.
- Select a tiny first segment by fit, intent, geography, recency, and contact basis.
- Keep all sending paused.

### Hours 6–10: instrument

- Add source/campaign/touch identifiers to the approved landing, booking, and CRM path.
- Prepare the attribution migration and backfill dry run.
- Run Solomon's revenue brief against a current production snapshot and inspect every metric denominator.

### Hours 10–14: prepare conversion assets

- Finalize the one-page offer and booking CTA.
- Draft one short initial message and one follow-up using only true, prospect-specific evidence.
- Prepare reply dispositions and human-reviewed response drafts.
- Do not publish or send yet.

### Hours 14–18: approval gate

- Review verifier proof, suppression totals, current trailing-50 bounce rate, authentication, recipients, copy, CTA, volume, and stop conditions.
- Obtain explicit owner approval for the named batch and exact copy.
- If any gate fails, remain paused and work only existing inbound/warm opportunities.

### Hours 18–24: controlled launch or warm-only fallback

- If—and only if—all gates and approvals pass, execute the approved tiny batch through the CRM's governed send path.
- Otherwise, work unread replies, booked meetings, proposals, and direct warm introductions only, with approval for each external send.
- Record delivery, bounce, reply disposition, appointment, deal, payment, and stop reason.
- End the day with Solomon's revenue brief; do not scale based on opens or anecdotal early results.

## 2026-09-26 CRM controller implementation

The deployed CRM source was located at `/Users/robbiebrown/Projects/ronininc-site`. Work was isolated from all Claude worktrees on branch `codex/revenue-batch-control-crm` and committed as `f0856fc`.

Implemented:

- owner-facing **Start**, **Send All Approved**, and **Stop** controls on the CRM Autopilot page;
- matching owner API routes and Solomon MCP tools;
- Start arms internal sourcing/analysis/drafting plus scheduled lead generation, without arming outbound or publishing;
- Send All Approved uses a SHA-256 manifest over the exact ordered wholesale draft content, rejects stale/changed queues, requires compliance acknowledgement, records the approval, and does not transmit;
- Stop disarms every controllable daemon, pauses active campaigns, disables scheduled lead generation, and preserves queues;
- durable workflow state and batch-approval receipts in migration `0109_revenue_batch_control.sql`.

Verification:

- `proof:revenue-control`: 6/6 pass;
- `proof:solomon-run-day`: 6/6 pass;
- TypeScript typecheck: pass;
- browser JavaScript syntax check: pass;
- the legacy live-county closer proof was attempted but did not complete in the allotted integration window and was interrupted; its governed closer behavior is covered by the new local D1 proof for this change.

No merge, deployment, external send, publishing, contract, purchase, or spend was performed. Wholesale delivery remains manual until a compliant delivery connector is deliberately added and approved.
