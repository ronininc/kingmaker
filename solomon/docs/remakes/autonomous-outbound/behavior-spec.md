# Autonomous outbound: behavior spec (clean-room)

- **Date:** 2026-10-05
- **Belt stage:** Reverse engineer (behavior only)
- **Branch:** `claude/remake-belt-autonomous-outbound`
- **Goal it serves:** Solomon runs its own sales loop "autonomous except the send". Every external send needs the owner's approval of an exact, hash-locked batch.

## Sources and licenses

| # | Target | URL | License recorded 2026-09-25 | License seen today | Repo page today |
|---|---|---|---|---|---|
| 1 | oneshot-gtm | https://github.com/oneshot-agent/oneshot-gtm | MIT | MIT (README badge and LICENSE) | Live |
| 2 | gtm-system | https://github.com/LaGrowthMachine/gtm-system | MIT | MIT (README) | Live |
| 3 | warmbly | https://github.com/warmbly/warmbly | Apache-2.0 | Apache-2.0, "Copyright 2026 Mindroot Ltd" | Live |
| 4 | marketing-mindset | https://github.com/axelfreeman/marketing-mindset | MIT | MIT, per the npm package metadata only | **404.** The user page github.com/axelfreeman and the raw README also return 404 |

**Target 4 status.** The GitHub repo is gone or private as of today, and I could not confirm its license from the repo page. The npm package `marketing-mindset` (v1.14.4, created 2026-09-17, last modified 2026-09-22) still lists that repo URL and `license: MIT`. Everything in this spec about target 4 comes from that npm README. The owner should re-confirm the license and provenance before anything derived from target 4 ships.

**Reference keys used below** (each claim cites one or more):

- O1 oneshot README; O2 `docs/sending.md`; O3 `docs/getting-started.md`; O4 `docs/background-monitoring.md`; O5 `docs/data-storage.md`; O6 `docs/webhooks.md`; O7 `STATUS.md`. All of these are at `https://github.com/oneshot-agent/oneshot-gtm/blob/main/<path>`.
- L1 gtm-system README. L2 `https://lagrowthmachine.com/claude-skills/reply-manager/`, seen only as a search-engine snippet because the proxy blocks a direct fetch. L3 `https://lagrowthmachine.com/claude-skills/`, also snippet only. L4 the RevGenius community post "Introducing Campaign Impact Analyzer", snippet only.
- W1 warmbly README. W2–W12 are warmbly docs pages, read as the Markdown/MDX documentation files at `https://github.com/warmbly/warmbly/blob/main/docs/content/docs/guides/<page>.mdx`: W2 sending-behavior, W3 mailboxes, W4 deliverability, W5 unsubscribe, W6 inbox-tagging, W7 unibox, W8 sequences, W9 automations, W10 warmup, W11 placement-tests, W12 analytics. They are published at docs.warmbly.com, which the proxy blocks.
- M1 the npm registry README at `https://registry.npmjs.org/marketing-mindset` (the npmjs.com page returned 403). M2 the search-engine snippet of the npm listing.

## Clean-room statement

**What I read:** READMEs, `STATUS.md`, the docs folders' Markdown/MDX pages listed above, npm package metadata and README, and search-engine result snippets. I also looked at directory listings (file names only) to find the docs pages.

**What I deliberately did not read:**

- **Code:** no source or code files of any kind (`src/`, `packages/`, `apps/`, `internal/`, `cmd/`, `*.ts`, `*.tsx`, `*.go`, `*.js`, config code). That includes the docs-site code in warmbly's `docs/` folder.
- **SKILL.md files:** the `SKILL.md` and skill prompt files of gtm-system and marketing-mindset. For a skill product, those files are the implementation.
- **Clones:** I did not clone any repo or attach one to the session, and I did not run any target's CLI.

**What could not be reached:** the proxy blocked these sites: lagrowthmachine.com, docs.warmbly.com, docs.oneshotagent.com, axelfreeman.github.io, skillsllm.com, alternativeto.net and community.revgenius.com. Where a claim rests only on a search snippet, it is marked "(snippet)".

**Accuracy caveat:** the fetch tool passes each page through a summarizer. I re-asked for verbatim quotes on every key number, but the wording of short quotes may still be slightly off. Every number in this file is **their stated default, not verified** by running anything.

---

## Target 1: oneshot-gtm (MIT)

**What it is.** An "Open-source GTM workspace for founders" with a terminal CLI and a local web dashboard over one SQLite ledger [O1]. You bring your own LLM key (OpenRouter, OpenAI or Anthropic). Paid actions (research, enrichment, delivery) are paid per call in USDC on Base through the OneShot platform [O1].

**Inputs.** Founder name, website, and "one sentence describing what you sell"; an ICP (buyer role, business type, problem, geography); an LLM key; sender identities (OneShot-provisioned domains/mailboxes, Gmail/Workspace via OAuth, or Smartlead mailboxes); finder-specific credentials (GitHub token, X keys, LinkedIn session) [O1][O2][O3].

**User experience.**
1. 16 "finders" watch public signals (Show HN, funding, hiring, GitHub, podcasts, events). Each candidate passes two ICP gates before any spend [O1].
2. Candidates land in a `/queue` where the founder checks "the person, why they fit and the evidence behind the opener" [O3].
3. "Approving a queue row makes it eligible for a later drain, while Drain sends approved rows" [O3].
4. 23 named "plays" draft and send. Cadences then fire follow-ups on `cadence advance`, described as a "daily tick: poll inbox, fire follow-ups" [O1].
5. Replies and deal outcomes are logged. The Measure page shows CAC and "RoCS" (never expanded in the docs) [O1].

**Approval queue.**
- "you approve rows in a queue, plays draft and send" [O1]. The docs I read do not say whether each follow-up step needs its own approval.
- Direct-mail letters are "individually approved", with print proof and price shown, and "Bulk actions never send mailpieces" [O1].

**Receipts.**
- "Every paid action emits a signed receipt carrying a memo", plus a structured `decisionContext` and a `goalId` that groups a cadence's spend [O1].
- The local ledger keeps the "receipt envelope and short identifiers (receipt and request ids, cost, message and thread ids, URL)". The signed payload lives on the OneShot platform [O5].
- New money columns use integer micro-dollars [O5].

**Ledger.**
- `~/.oneshot-gtm/ledger.sqlite` is per workspace. It holds receipts, prospects, queue, cadences, sequence events, replies, bounces, meetings, deal outcomes, drafts, triggers, runs and mailbox sync [O5].
- A shared database holds person identities and the 7-day cross-workspace touch hold [O5].
- Files are created with mode 0600 and directories with 0700 [O5].
- "Nothing about your prospects, prompts, replies, receipts or wallet leaves your machine" [O1].

**Caps and sending.**
- Low volume, "≤50/day" [O1].
- New identities ramp "10/day, +10/week, to a 50 ceiling, per domain", and all mailboxes on a domain share one ramp and budget [O1][O2].
- "Nothing sends over cap": when every identity is at cap, steps stay due until midnight [O2].
- Sticky sender: every email to a prospect comes from the identity that sent the first touch [O1][O2].
- A 7-day cross-workspace first-touch hold [O2].
- Idempotency: sends "carry a key for what the email is (workspace, play, recipient, step), never its text" [O2].
- Daily USD spend ceiling: it resets at local midnight and halts scheduled finders and drains "with a named reason". Manual `/queue` sends are never gated by it [O4].

**Replies.**
- The inbox poll merges the OneShot inbox and every authorized Gmail account [O2].
- "Any reply, email or LinkedIn, stops every live cadence for that prospect" [O1].
- Each human reply gets one of 14 fixed labels: interested, question, partnership, meeting, intro, not_now, objection, complaint, not_interested, wrong_person, unsubscribe, pitch_back, auto_reply, other. Only `unsubscribe` opts the contact out, and the label shapes the drafted answer [O2].
- A deliberate stop records a reason (bad-timing, not-a-fit, do-not-contact). Bad-timing prospects become "breakup-revive" candidates after a 60–90 day cold window [O1].

**Bounces and deliverability.**
- A hard bounce stops the cadence and suppresses the address "at both draft and send time". A `5.7.x` policy block never suppresses [O2].
- Bounce detection is Gmail-only, using sweeps of delivery-status notifications every ~30 minutes [O2][O7].
- `gmail placement` sends one canary message between two of your own mailboxes. It reports where the message landed plus its SPF/DKIM/DMARC verdicts [O2].

**Other stated behaviors.**
- Every draft is linted against Wikipedia's "Signs of AI writing" list [O1].
- One candid "founder admission" appears in about a third of first touches [O1].
- Scale commands (`handoff templatize`, `readiness`) print soft-gate checklists that default to "not yet" [O1].
- Scheduled runs (cron `*/15 * * * *`) use exit codes: 0 means did work, 1 means a trigger errored, 2 means idle when `--fail-on-empty` is set. "Errors win over emptiness" [O4].
- Inbound webhooks (signup, calendar no-show) use HMAC-SHA256 with a timestamp, are valid five minutes, and can be used once [O6].

**Stated limits** [O7]:
- Bounce handling is not built for OneShot domains or Smartlead.
- Smartlead retries "can double-send".
- If event-log rotation fails, events are dropped silently.

## Target 2: LaGrowthMachine/gtm-system (MIT)

**What it is.** Claude skills plus an MCP server (40+ tools) over the La Growth Machine (LGM) API. LGM is a commercial LinkedIn and email outreach SaaS [L1]. You install it with one `curl … | sh` line, and it needs Node ≥18 and an agent such as Claude Code. Authentication is OAuth through the LGM login. The analytics tools need BigQuery, and HubSpot is optional [L1].

**Skills (README one-liners)** [L1]:
- **Pipeline:** Sales Nav search builder; post-to-campaign; audience ICP filter; won-deal ICP finder ("biggest closed-won deals"); outreach ICP finder ("who actually replies").
- **Meetings:** multichannel campaign builder; campaign-challenger (benchmarks copy against your history, "prioritized fixes before launch"); campaign-impact-analyzer; weekly-performance-advisor; team-performance-dashboard (ranks senders "on reply rate, your success event and conversion").
- **Replies:** reply-draft-assistant; objection-analyzer (ranks objections, grades handling); outbound-nurture-engine ("not now, vague, went quiet").
- "Secure my channels": "Coming soon."

**Ranking campaigns by revenue (campaign-impact-analyzer).**
- It "Rank[s] campaigns by real revenue impact — cross-references LGM campaigns with HubSpot deals" [L1].
- Inputs are HubSpot deals (live or CSV) and LGM campaigns (live or export). It matches every deal back to the campaign that generated it (snippet) [L4].
- The output is a commented ranking sorted by meetings booked and pipeline, "rather than reply rate". Each campaign gets a score, the variables that explain it (audience, channel, message, timing) and a verdict (snippet) [L3][L4].
- The verdict labels differ between their pages: Continue/Stop/Adapt/Investigate [L4], keep/stop/adapt, and Scale/Keep/Stop in a "90-day run" example [L3].
- "Nothing gets changed automatically" (snippet) [L4].
- **Not observable from public docs:** the matching key (email, company or contact), the attribution window and the scoring formula.

**Replies as a workflow (reply-draft-assistant).**
- It triages "your inbox or a campaign's replies, draft[s] the right answer from the full thread, and send[s] it in LGM on your approval" [L1].
- Each conversation is classified first (Interested, objection, question, wrong fit, auto-reply, "and more") and gets one draft. The draft matches the lead's language and tone and passes a self-check before it is shown. You "approve the batch and send natively" (snippet) [L2].
- Without the MCP server it drafts only for a pasted thread [L2].

**Caps, suppression and deliverability.** None are stated. These belong to the LGM platform and are not observable from public docs.

## Target 3: warmbly (Apache-2.0)

**What it is.** A self-hostable cold-email platform that sends from your own mailboxes [W1]. Features: multi-step sequences "with per-mailbox caps and spacing", one unified inbox (the "unibox"), CRM, deliverability monitoring, visual reply playbooks "with AI steps", and integrations (HubSpot, Slack, Zapier, REST, webhooks) [W1].

A control plane (API, Postgres, Redis, event bus) drives interchangeable Go workers. You "Add throughput by running more workers". Self-hosting needs Docker Compose and about 10 GB of disk, and no cloud accounts [W1].

**Per-mailbox caps and spacing.**
- Defaults: daily campaign cap 50/day (range 0–5,000) and a minimum gap of 600 s plus jitter [W3].
- With the humanized pattern on [W2]:
  - The daily target is rolled at random between 30 and 45, "once per mailbox per local day", and stored.
  - Each send gets a gap drawn fresh between 90 and 420 s, replacing the fixed gap.
  - An hourly ceiling of 5–9 "Stops the whole day landing in one burst".
  - The workday starts 09:03–09:27 and finishes 17:18–17:56, Monday to Friday, in the mailbox's own timezone.
  - A lunch break starts between 12:00 and 13:30 and lasts 30–60 minutes.
  - A send must satisfy both the campaign's window and the mailbox's workday.
  - Send-time optimization only ever delays a send.
  - Warmup mail and replies are not charged against the cold budget.
- Health dampening: a "watch" mailbox sends at 70% of its cold volume and a "throttled" one at 50% [W3].

**Suppression.**
- The list is per workspace and is checked "before every send" [W4].
- Entries come from permanent bounces (5.x.x; temporary 4.x.x failures never count), genuine abuse-report complaints ("not spam" reports are not counted), unsubscribes, manual entries (addresses or domains) and imported lists [W4][W5].
- A refusal because your sending domain failed its checks is "not a bad recipient". It causes no suppression and triggers a faster domain check [W4].
- Unsubscribe [W5]:
  - Three modes: reply-based (the default), a link that needs a confirm click (128-bit token, valid one year), or none.
  - The List-Unsubscribe one-click header is on by default.
  - Reply phrases such as "remove me", "stop emailing me" or "opt out" are detected in several languages, and only the new text of a reply is read.
- Suppression applies across all campaigns, the unibox and imports. Removals are audit-logged, and a reply-based entry is lifted if the text did not actually ask to stop [W5].

**Deliverability telemetry** [W4]:
- **Score:** a 0–100 deliverability score. Bounce rate takes off up to 40 points (maxed at 10%), complaint rate up to 30 (maxed at 0.30%) and spam placement up to 40 (maxed at 40%). The danger lines are highlighted at a 5% bounce rate and a 0.1% complaint rate. Views cover 7, 30 and 90 days, and at-risk mailboxes and campaigns are ranked.
- **Health bands:**
  - Watch: spam ≥10% or complaints ≥0.03%
  - Throttled: spam ≥20%
  - Quarantine: complaints ≥0.10% or bounces ≥5%. Cold sending pauses and the mailbox leaves the pool for 7 days.
  - Blocked: complaints ≥0.30% or bounces ≥10%. The mailbox leaves the pool for 30 days.
- **Sample floors before acting:** 20+ verified warmup deliveries in 7 days for spam, and 100+ delivered in 30 days for complaints.
- **Hysteresis:** watch lifts below 7.5% spam and throttled below 15%.
- **Domain checks:** SPF and DMARC are checked about daily. A domain still failing after a 72 h grace stops cold and warmup sending, but manual sends and unibox replies still go out.
- **Address verdicts:** deliverable, unverified, undeliverable (never sent) and risky (sent only if you opt in). Newer evidence outranks older. A campaign shows "needs verification" when every remaining lead was refused.
- **Workspace posture:** trusted, watch, restricted (each mailbox's volume drops to a quarter), suspended. It is measured over 100 or more sends in 30 days and re-derived nightly.

**Shared inbox and reply handling.**
- The unibox merges every mailbox. Replies go out from the mailbox holding the thread and keep In-Reply-To/References, and the undo-send window is 30 s by default (5–120 s) [W7].
- Auto-tagging [W6]:
  - Type labels: Bounced, Out of office, Auto-reply, Notification, Sales pitch.
  - Intent labels: Interested, Meeting, Pricing, Question, Update, Not now, Not interested, Wrong person, Unsubscribe, Legal threat.
  - Below 0.70 confidence a message gets "Needs review" and nothing happens automatically.
  - Actions: Not now holds sequences 1–90 days (default 30). Not interested or Wrong person stops them for 1 year. Meeting opens a 24 h CRM task. Unsubscribe at ≥0.80 confidence suppresses the contact, and that cannot be undone.
  - Hourly follow-up labels: "Needs reply" (2+ days), "Follow up" (5+ days), "Gone quiet" (10+ days after interest).
- Automations are visual: a trigger (for example a reply), IF branches and actions. "A broken or empty expression is false", and bulk imports do not fire flows [W9].

**Sequences** [W8]:
- Up to 50 steps, with waits of 0–60 days per contact.
- Follow-ups thread as replies by default.
- A "Stop on reply" toggle.
- Out-of-office replies pause the next steps until the contact returns.
- Up to 5 A/B variants. Warmbly names a winner "with the rule and confidence used". **No minimum sample is stated.**

**Analytics.**
- Engagement only: "Revenue/Deals Attribution: Not supported" [W12].
- Bot opens are excluded (an open within 1 minute of send, or a click within 30 s). Apple MPP auto-opens are shown separately and never trigger automations [W12].
- A period is a send cohort [W12].

**Warmup and placement.**
- Warmup runs in a pool of other organizations' mailboxes, split into premium and free tiers. Its ramp is 10/day, +1/day, up to 40/day [W10].
- A single-workspace self-host warms only among its own mailboxes ("siblings are the only partners") [W10].
- Placement tests use your own seed mailboxes (up to 50) or a shared or Cloud panel. A test uses up to 20 seeds and waits up to 120 minutes [W11].

## Target 4: marketing-mindset (MIT per npm; GitHub repo 404)

**What it is.** "A marketer's operating mindset as an installable agent skill and CLI" [M1]. It is described as "pure reasoning: no scripts, no network calls, no credentials" (snippet) [M2]. It judges tests; it does not run them.

**Commands** (inputs are flags; outputs are text or JSON) [M1]: `sample` (per-arm sample size), `kill` ("the kill rule for a running test", from `--base` and `--n`), `verdict` (reads a finished test, e.g. `--a 120/4000 --b 168/4000`), `queue` and `plan` (calendar layout), `cost` and `budget` (the money side), `unit` (which funnel step can fund a verdict), `fit` (which channel can fund a verdict), `mde` (minimum detectable effect), `warmup` (day-by-day domain ramp), `utm` (link tagging), `playbook` (stage check), `brief` (Markdown plan).

**Pre-declared floors, "Volume before a verdict means anything"** [M1]:

| Test type | Floor |
|---|---|
| Cold email reply rate | ~1,500–2,000 sends per variant |
| Landing page smoke test | 100–200 targeted visitors |
| Strict A/B test | ~10,000 visitors per variation |
| Paid ads | spend gate at 1–3× target CPA, 48–72 h |

**Defaults** [M1]:
- Base rate 3% and relative lift 20%, with power 0.8 and alpha 0.05. At those settings a strict two-arm test needs "13,914 contacts per arm".
- At 500 contacts a day, one test "takes 56 days", and the `queue` output reads "1 test in 90 days".

**Verdicts** [M1].
- Each arm is conversions/sample. It uses a Wilson interval per arm and a Newcombe interval for the difference. There are three possible verdicts:
  - "not readable": the interval includes zero
  - "a lead rather than a verdict": the arms separate, but the volume is below what the observed lift would need
  - "readable"
- "Stopping before the floor buys a sample rather than a result."

**Channels and funnel** [M1]:
- A channel is chosen "not … by a better conversion rate but by how fast it can deliver those contacts".
- "a channel you cannot attribute is a channel you cannot kill, so the rule is mechanical".
- **Not observable from public docs:** the exact kill-rule math the `kill` command applies.

**Warmup stop rules** [M1]: "bounce >2%/day, complaints >0.1%, any reply ends that sequence, opens halving with flat sends → drop back two ramp days".

**UTM** [M1]:
- "Links that leave for your own property carry UTM, internal links never do."
- The rewrite is idempotent and keeps existing query parameters.

**Playbook stages** [M1]: search, then draining, then delegate (at about 6 proven moves).

---

## Capability behaviors to absorb

These are written as testable statements for Solomon. "Seen in" names the targets that showed the behavior. All numbers are **their stated default, not verified**. **Gate** marks a place where a target sends without per-batch approval, which Solomon must not copy.

### (a) Approval queue and receipts

- **A1.** Given a finder surfaces a candidate, when it passes the ICP gates, then it enters a review queue and nothing is sent. Seen in: oneshot [O1][O3].
- **A2.** Given a queued batch, when the owner reviews it, then each row shows the person, why they fit, the evidence behind the opener, the exact draft, the sender identity and the planned send time. Seen in: oneshot [O3], LGM ("approve the batch") [L2].
- **A3.** Given an approved batch, when any recipient, text, sender or step changes, then the approval is void and the batch returns to the queue. *This is Solomon's own requirement; no target documents hash-locking.* **Gate:** oneshot approves rows and then drains later, and its follow-ups fire on a daily tick [O1][O3]. Warmbly sequences send on schedule [W8].
- **A4.** Given a send is retried or redrafted, when it reaches the transport, then a key built from (workspace, play, recipient, step), never from the text, prevents a double send. Seen in: oneshot [O2]. oneshot itself notes that Smartlead retries can still double-send [O7].
- **A5.** Given any paid or external action, when it completes, then a receipt is written locally with: memo, decision context, goal or campaign id, cost in integer micro-units, request id, and message/thread ids. Seen in: oneshot [O1][O5].
- **A6.** Given a daily spend ceiling, when it is reached, then automated finders and drains halt with a named reason until local midnight. Seen in: oneshot [O4]. oneshot exempts manual sends.
- **A7.** Given a scheduled run, when it ends, then its status separates did-work, errored and idle, and an error outranks idle. Seen in: oneshot (exit codes 0, 1, 2) [O4].
- **A8.** Given a sent message, when the owner hits undo within the window, then it does not leave. Seen in: warmbly (30 s default, 5–120 s) [W7].

### (b) Sending caps and spacing per mailbox

- **B1.** Given a mailbox at its daily cap, when a step comes due, then it waits for the next day. "Nothing sends over cap." Seen in: oneshot (50) [O2], warmbly (50/day default) [W3].
- **B2.** Given a new identity, when it starts sending, then its cap ramps from 10/day by +10 each week up to 50, and mailboxes on one domain share that ramp. Seen in: oneshot [O1][O2].
- **B3.** Given a new local day, when the plan is rolled, then the mailbox gets a random daily target between 30 and 45 (never above its cap) and the roll is stored. Seen in: warmbly [W2].
- **B4.** Given consecutive sends from one mailbox, then the gap between them is drawn fresh, between 90 and 420 s, or is a 600 s fixed minimum plus jitter. Seen in: warmbly [W2][W3].
- **B5.** Given an hour of sending, then at most 5–9 cold sends go out from one mailbox. Seen in: warmbly [W2].
- **B6.** Given the mailbox's timezone, then sends happen only Monday to Friday, inside a randomized window (start 09:03–09:27, finish 17:18–17:56, lunch 30–60 min starting 12:00–13:30) that also falls inside the campaign window. Seen in: warmbly [W2].
- **B7.** Given a prospect already touched, then every later email to them comes from the identity that sent the first touch. Seen in: oneshot [O2]; warmbly keeps thread headers [W7].
- **B8.** Given a contact touched by another workspace or campaign in the last 7 days, then no new first touch goes out. Seen in: oneshot [O2].
- **B9.** Given a mailbox's health band, then its cold volume is scaled: watch to 70%, throttled to 50%, quarantine paused. Seen in: warmbly [W3][W4].
- **B10.** Given send-time optimization, then it may only delay a send, never bring it forward. Warmup mail and replies do not use up the cold budget. Seen in: warmbly [W2].

### (c) Suppression and deliverability telemetry

- **C1.** Given a permanent bounce (5.x.x), then the address is suppressed and its sequence stops. Given a temporary (4.x.x), policy (5.7.x) or domain-authentication refusal, then it is not suppressed. Seen in: oneshot [O2], warmbly [W4].
- **C2.** Given a genuine abuse report (a "mark as spam" complaint), then the address is suppressed immediately. A "not spam" report is not a complaint. Seen in: warmbly [W4][W5].
- **C3.** Given an unsubscribe by link (after a confirm click), by one-click header, or by a reply phrase found in the new text only (in any supported language), then the address is suppressed workspace-wide: in all campaigns, the inbox and imports. Seen in: warmbly [W5], oneshot (the `unsubscribe` label) [O2].
- **C4.** Given any send, then suppression is checked both when the draft is written and immediately before the send. Seen in: oneshot [O2], warmbly [W4].
- **C5.** Given a suppression entry, then its source is recorded, removals are audit-logged, and a reply-based entry is lifted if the text did not ask to stop. Seen in: warmbly [W5].
- **C6.** Given 7, 30 or 90 days of sends, then a 0–100 score is shown, built from bounce (up to −40, maxed at 10%), complaint (up to −30, maxed at 0.30%) and spam placement (up to −40, maxed at 40%). The danger lines are 5% bounce and 0.1% complaints. Seen in: warmbly [W4].
- **C7.** Given rates crossing the band thresholds, then the mailbox moves bands, but only after the sample floor (20 deliveries in 7 days for spam, 100 delivered in 30 days for complaints). Recovery uses lower thresholds than entry (7.5% and 15%). Seen in: warmbly [W4].
- **C8.** Given a sending domain whose SPF or DMARC check fails for longer than a 72 h grace, then cold sending from that domain stops. Seen in: warmbly [W4]. **Gate:** warmbly still lets manual and unibox replies through.
- **C9.** Given a placement check, when a canary is sent between two of the owner's own mailboxes, then the result reports the landing folder plus the SPF/DKIM/DMARC verdicts. Seen in: oneshot [O2], warmbly (own seeds) [W11].
- **C10.** Given an address marked undeliverable, then it is never sent to. A risky address is sent to only if the owner opts in. A campaign whose remaining leads are all refused shows "needs verification". Seen in: warmbly [W4].
- **C11.** Given open events, then bot opens (an open within 1 minute of send, or a click within 30 s) and Apple MPP auto-opens are not counted as human opens and never trigger actions. Seen in: warmbly [W12].
- **C12.** Given a warming domain, when bounces exceed 2% in a day or complaints exceed 0.1%, then the ramp stops. Seen in: marketing-mindset [M1].

### (d) Reply handling as a workflow

- **D1.** Given replies arriving in any sending mailbox, then they appear in one inbox, each matched to its prospect, campaign and cadence state. Seen in: oneshot [O2], warmbly [W7], LGM [L1].
- **D2.** Given any human reply on any channel, then every live cadence for that prospect stops. Seen in: oneshot [O1], warmbly ("Stop on reply") [W8].
- **D3.** Given a human reply, then it gets exactly one intent label from a fixed set. The sets are 14 labels in oneshot [O2], 10 intent labels plus message-type labels in warmbly [W6], and interested/objection/question/wrong fit/auto-reply in LGM [L2].
- **D4.** Given a label whose confidence is below 0.70, then the reply is marked "Needs review" and no automatic action fires. Suppressing on an unsubscribe needs ≥0.80. Seen in: warmbly [W6].
- **D5.** Given a confident label, then a pre-declared next action fires. Not now holds the sequence 1–90 days (default 30); not interested or wrong person stops it for 1 year; meeting opens a 24 h task; unsubscribe suppresses (warmbly [W6]). A bad-timing stop becomes a breakup-revive candidate after 60–90 days (oneshot [O1]).
- **D6.** Given a reply that needs an answer, then one draft is produced per conversation. It is grounded in the full thread, the contact record and the owner's voice, matches the lead's language, is shaped by the label, and is self-checked before it is shown. It is sent only inside an approved batch. Seen in: LGM [L1][L2], warmbly [W7], oneshot [O2].
- **D7.** Given time passing on open threads, then labels are recomputed hourly: "Needs reply" at 2+ days, "Follow up" at 5+ days, "Gone quiet" at 10+ days after interest. Seen in: warmbly [W6].
- **D8.** Given an auto-reply or out-of-office, then it does not count as a human reply. The next steps pause until the stated return date. Seen in: warmbly [W6][W8], oneshot (the `auto_reply` label) [O2].
- **D9.** Given unconverted "not now", vague or quiet replies, then a nurture step proposes the owner's own content for each lead. Given many objections, then they are ranked and graded. Seen in: LGM [L1].

### (e) Attribution ledger and ranking by revenue

- **E1.** Given a reply, meeting or deal outcome, then its value is tagged back to the receipts of the campaign or goal that produced it, and CAC per campaign is computed from real spend against tagged value. Seen in: oneshot [O1].
- **E2.** Given deals (live or CSV) and campaign history, then every deal is matched back to its source campaign, and campaigns are ranked by meetings and pipeline, not by reply rate. Each campaign gets a score, explaining variables and a verdict (keep, stop, adapt or investigate). Nothing changes automatically. Seen in: LGM [L1][L3][L4]. The matching key and the attribution window are not observable.
- **E3.** Given sender history, then senders are ranked on reply rate, success event and conversion, and hot leads going cold are surfaced. Seen in: LGM [L1].
- **E4.** Given closed-won deals or positive replies, then a "proven ICP" and a look-alike list are derived. Seen in: LGM [L1].
- **E5.** Given an outbound link to the owner's own property, then it carries UTM tags (source, medium, campaign). Internal links never do, and re-tagging is idempotent. Seen in: marketing-mindset [M1].
- **E6.** Given the ledger, then it is local, per workspace and owner-only (file mode 0600), and prospect data never leaves the machine. Seen in: oneshot [O1][O5]. Warmbly analytics count engagement by send cohort and explicitly do not attribute revenue [W12].

### (f) Experiment discipline

- **F1.** Given a new test, when it is declared, then it records the base rate, target lift, power and alpha (their defaults are 3%, 20%, 0.8 and 0.05) and the per-arm floor that follows, for example 13,914 per arm. This happens before any send. Seen in: marketing-mindset [M1].
- **F2.** Given a test type, then its floor is at least the declared one: cold-email reply rate ~1,500–2,000 per variant; landing smoke test 100–200; strict A/B ~10,000 per variation; paid ads at 1–3× target CPA over 48–72 h. Seen in: marketing-mindset [M1].
- **F3.** Given results, when a verdict is asked for, then it returns "not readable", "a lead rather than a verdict" or "readable" (Wilson interval per arm, Newcombe interval for the difference). It never declares a winner before the floor. Seen in: marketing-mindset [M1]. *Contrast:* warmbly names an A/B winner "with the rule and confidence used" and states no minimum sample [W8].
- **F4.** Given daily volume, then the plan shows the days needed to reach the floor and the read-out date, and how many tests fit a 90-day horizon (at 500/day: 56 days, 1 test). Seen in: marketing-mindset [M1].
- **F5.** Given cost per contact and a budget, then it shows the cost per test and the number of tests the budget buys. Given several channels, it picks the one that delivers floor volume fastest. Seen in: marketing-mindset [M1].
- **F6.** Given a running test, then a kill rule is declared up front and applied mechanically. A channel that cannot be attributed cannot be killed and is therefore not testable. Seen in: marketing-mindset [M1]. The kill-rule formula is not observable from public docs.
- **F7.** Given a "scale" move (templatize, hire, raise volume), then a readiness checklist defaults to "not yet" until signals earn it. Delegation becomes possible at about 6 proven moves. Seen in: oneshot [O1], marketing-mindset [M1].

### (g) Other notable behaviors

- **G1. Sequences:** up to 50 steps, with per-contact waits of 0–60 days. Follow-ups go out as replies in the same thread with the original subject. Seen in: warmbly [W8].
- **G2. Draft quality gate:** every draft is linted against known AI-writing tells, first touches open with a supported observation, and there is one ask or none. Seen in: oneshot [O1].
- **G3. Warmup ramp** (own mailboxes): 10/day, +1/day, up to 40/day [W10]. marketing-mindset's `warmup` gives a day-by-day plan with stop rules [M1].
- **G4. Fail-closed conditions:** a broken or empty automation condition evaluates false. Bulk imports never fire flows. Seen in: warmbly [W9].
- **G5. Scheduling:** background ticks run every 15 minutes (oneshot) [O4]. Tagging recomputes hourly (warmbly) [W6].
- **G6. Signed inbound webhooks:** HMAC-SHA256 over timestamp and body, valid 5 minutes, single use. Seen in: oneshot [O6].
- **G7. Mailbox flood guard:** sync is auto-deactivated on "thousands of new messages in a single hour". Seen in: warmbly [W3].

## Out of reach / not to remake

- **Shared warmup pools.** Warmbly's premium and free pools rely on other organizations' mailboxes, and oneshot's warmup comes from Smartlead [W10][O2]. Both need a third-party network. A single-owner, own-mailbox ramp (G3) is the only part in reach.
- **Shared and Cloud seed panels** for placement tests [W11]. These are third-party networks. Own-mailbox canaries (C9) are in reach.
- **OneShot paid platform.** Pay-per-call USDC on Base, the platform-signed receipt payloads, OneShot research and delivery, and provisioned sending domains are a paid service with a private API [O1][O5]. Solomon would sign its own local receipts instead (A5).
- **LGM platform.** The MCP tools, LinkedIn automation, Sales Navigator, the LGM inbox and sends, and BigQuery analytics are commercial SaaS [L1]. Copying LinkedIn session automation also carries terms-of-service risk.
- **Paid or credentialed data sources.** HubSpot deals, paid email verifiers, Smartlead, X API and LinkedIn-session finders, and direct mail (printing and postage). These are in reach only through a connector the owner already holds. Otherwise E1/E2 run on a local deal ledger.
- **Multi-tenant anti-abuse** ("how the workspace looks", IP clustering) [W4]. This is irrelevant to a single-owner install.
- **Not observable from public docs; do not guess:**
  - marketing-mindset's kill formula
  - LGM's deal-to-campaign matching and window
  - warmbly's A/B winner rule
  - oneshot's per-step cadence timings, and whether follow-ups need approval
- **Bypass paths in the targets: do not copy.** Manual sends that skip the spend ceiling or the domain-fail stop (oneshot, warmbly), and follow-ups that fire without approval (oneshot daily tick). In Solomon every external send goes through the hash-locked, owner-approved batch (A3).
