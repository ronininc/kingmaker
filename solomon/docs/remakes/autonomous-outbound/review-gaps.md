# Autonomous outbound: unsolved problems in the originals and the category

Remake belt, ENTREPRENEUR stage. Branch `claude/remake-belt-autonomous-outbound`. Date: **2026-10-05**.

Ronin's own list bounced at 48%, so outbound is paused. This file lists what users of the originals and of the commercial tools keep complaining about that the products still don't fix. Each item ends with the mechanism the Solomon remake uses to fix it, so the remake does more than reach feature parity.

## Method and what was actually read

Only public sources were used. Two evidence tiers are kept apart, because most review sites could not be opened from this box.

**Tier A: read in full (GitHub, via WebFetch and the GitHub search API). 19 issues and 1 README.**

| Source | What exists | Read in full | Titles scanned only |
|---|---|---|---|
| `oneshot-agent/oneshot-gtm` | 13 open, 401 closed issues. Discussions: 404 (not enabled) | 6: #794, #663, #666, #561, #584, #586 | Open list (13); closed page 1 (25); keyword searches "bounce" (6 hits), "reply" (25 of 73 shown), "approve" (25 of 35), "revenue/attribution/paid" (25) |
| `warmbly/warmbly` | 3 open, 250 closed issues. Discussions: 0 (1 pinned idea) | 13: #798, #774, #575, #574, #186, #635, #538, #146, #168, #592, #139, #147, #470 | Open list (3); closed page 1 (25); 2 semantic searches (22 and 3 hits) |
| `LaGrowthMachine/gtm-system` | **0 issues (open and closed), 0 PRs**, 43 stars | README only | none |
| `axelfreeman/marketing-mindset` | **Not found.** The repo and issues pages return 404, and GitHub search says the user or repo doesn't exist or isn't visible | none | none |

Who wrote them: most oneshot-gtm issues come from maintainers or contributors (the team reporting its own bugs). Several warmbly issues come from outside users (author association `NONE`, for example ClosiQode on #574, #575 and #592). All of these issues are dated Aug to Oct 2026.

**Tier B: search-result snippets only. 28 WebSearch queries; 79 separate complaint mentions pulled from them.**
27 of the queries were limited to review or forum domains. Most allowed several domains, so the per-domain counts add up to more than 27: trustpilot.com 19, g2.com 18, capterra.com 12, news.ycombinator.com 7, medium.com 1. The underlying review pages could **not** be opened, so a snippet's wording can't be checked word for word, and two snippets may describe the same review. Quotes marked *(snippet)* follow the search result's wording. Review dates were not visible; the G2 and Capterra page titles say "2026". The 1 query with no domain filter returned vendor blogs (mailreach, eesel, trulyinbox, instantly.ai/blog). Those were **not** used as evidence.

**Blocked or unreadable (counted as not read):** trustpilot.com (www and uk), g2.com, capterra.com, getapp.com, trustradius.com, softwareadvice.com, gartner.com, sitejabber.com, producthunt.com, news.ycombinator.com, hn.algolia.com, medium.com, indiehackers.com, feedback.instantly.ai, mailreach.co and eesel.ai were all refused by the egress proxy. **reddit.com could not be reached in any way**: WebFetch refuses it, and WebSearch rejected all 5 queries limited to reddit (r/coldemail, r/sales). So **0 Reddit threads were read.**

**How to read the counts:** "GH n/19" means n of the 19 issues read in full mention the problem. "Snip n/79" means n of the 79 snippet complaint mentions do. An item marked *cross* is counted under another problem too.

### The pattern across the originals: their safety checks fail open
Five of the 19 GitHub issues have the same shape. A safety check exists, but when it can't run, the send goes ahead anyway:
- #168: suppression is skipped when `organization_id` is null.
- #798: a database lookup error is treated as "no bounce match".
- #666: an unsubscribe recorded under a different field is missed.
- #592 and #794: the daily cap is checked when a send is scheduled, not when it goes out.

**Rule for the remake:** every check before a send fails closed. If a check can't run, the send is refused, and the refusal names the check on the Machine board.

---

## Ranked unsolved problems (ranked by how much they matter for Ronin's case, then by frequency)

### 1. Bad or guessed addresses go out, bounces aren't caught, and the domain burns
**GH 3/19, Snip 7/79.** This is exactly Ronin's 48% case.
- https://github.com/warmbly/warmbly/issues/146 · https://github.com/warmbly/warmbly/issues/139 · https://github.com/warmbly/warmbly/issues/798
- https://www.trustpilot.com/review/apollo.io?page=2 (snippet: "well over 65% bounce", "5 to 7%… brutally hurts your domain") · https://www.g2.com/products/apollo-io/reviews?qs=pros-and-cons (snippet: 10–15% of records outdated)
- Quote: "A campaign can keep sending to a bouncing list while every protection stays silent." (warmbly #139)

**How the Solomon remake fixes it:**
- An address is sendable only if all three hold:
  - It passed an MX and SMTP verification within the last 30 days.
  - It isn't catch-all, role-based, or pattern-guessed.
  - It isn't on the suppression ledger.
- Before the owner can approve a batch, Solomon calculates its projected hard-bounce rate. If that is over 2%, the batch can't be approved, and the board shows which rows are the problem.
- A live per-domain breaker disarms that domain when hard bounces go over 3% of the last 50 sends.
- Bounce (DSN) ingestion fails closed: a lookup error is retried and never treated as "no match". A contact whose delivery status is unknown is held.
- The `heldUnverified` and `bounce_breaker` fields that `server/src/runtime/revenue-operator.ts` already reports become hard gates instead of readouts.

### 2. Sender reputation burns and mailboxes or accounts get banned: caps overshoot, volume spikes, one bad domain sinks the rest
**GH 3/19, Snip 10/79.**
- https://github.com/oneshot-agent/oneshot-gtm/issues/794 (real case: Smartlead mailboxes hit 11/10 and 12/10 during warmup) · https://github.com/warmbly/warmbly/issues/592 · https://github.com/warmbly/warmbly/issues/147
- https://www.trustpilot.com/review/smartlead.ai (snippet: domains on SURBL "ABUSE" list) · https://www.capterra.com/p/173776/lemlist/reviews/ (snippet: one weak domain throttles all, 150–200/day down to 50) · https://www.trustpilot.com/review/gmass.co (snippet: 59+ Gmail accounts restricted on day 2) · https://www.trustpilot.com/review/apollo.io (snippet: accounts suspended without explanation)
- Quote: "Two or more sends that are in flight together each see the same `remaining > 0`, and they all go out." (oneshot #794)

**How the Solomon remake fixes it:**
- Every send first reserves a token from the mailbox's daily budget in the ledger, in a single atomic step. No token, no send. The cap is checked again at the moment of sending, not at scheduling.
- Each send has an idempotency key, so it goes out at most once.
- Ramp: a new mailbox starts at 10 per day or fewer. It moves up by at most 5 per day, and only while bounces stay under 2% and there are zero complaints.
- Sends are spaced at least N minutes apart, with random jitter.
- Health is tracked per domain, so one bad domain pauses only itself.

### 3. Sequences keep firing after "remove me", an unsubscribe, a reply, or an out-of-office
**GH 4/19, Snip 1/79.** Most of the evidence is in the originals' own bug trackers.
- https://github.com/oneshot-agent/oneshot-gtm/issues/663 · https://github.com/oneshot-agent/oneshot-gtm/issues/666 · https://github.com/warmbly/warmbly/issues/168 · https://github.com/warmbly/warmbly/issues/470
- https://www.trustpilot.com/review/instantly.ai (snippet: the removal form said "not in database" while mail kept coming)
- Quote: "they said 'remove me' and we would email them again" (oneshot #663)

**How the Solomon remake fixes it:**
- There is one suppression ledger. It is read in the last step before the SMTP call, and it fails closed: a missing tenant or an unknown status means refuse.
- Any inbound message from the contact or their domain freezes that contact's sequence until the owner re-arms it. That covers human replies, auto-replies and bounces. If any classifier field says unsubscribe, it counts as an unsubscribe.
- An unsubscribe is permanent. It applies to every play, every re-import and every "revive" sequence, keyed by a hash of the normalized address.
- An out-of-office reply holds the contact until the parsed return date, or 7 days if none is found.

### 4. Surprise sends, duplicate sends, and campaigns that are hard to stop
**GH 1/19 (+#794 cross), Snip 4/79.**
- https://github.com/oneshot-agent/oneshot-gtm/issues/561
- https://www.trustpilot.com/review/apollo.io?page=5 (snippets: picked 25 of 700 contacts and all 700 were sent; an enrichment upload started sending to 10,000+ names; some people were emailed twice)
- https://www.g2.com/products/lemlist/reviews?qs=pros-and-cons (snippet: editing a step pauses the campaign without saying so)
- Quote: "an already-sent queue row must never be approved again" (oneshot #561)

**How the Solomon remake fixes it:**
- The owner approves an exact batch manifest: each row is recipient, mailbox, subject, SHA-256 of the body, and send window.
- The approval is bound to the hash of the whole manifest. Changing one character or one recipient voids it.
- The sender executes only rows from the manifest, and each row only once, keyed by batch hash plus row number.
- Uploading, enriching or importing never enrolls anyone.
- **Stop** disarms every armed batch in one tap or one voice command. The board then shows "0 armed" with a receipt.

### 5. Warmup shows green but doesn't work
**GH 4/19, Snip 5/79.**
- https://github.com/warmbly/warmbly/issues/575 · https://github.com/warmbly/warmbly/issues/574 · https://github.com/warmbly/warmbly/issues/186 · https://github.com/warmbly/warmbly/issues/635
- https://www.g2.com/products/instantly/reviews?qs=pros-and-cons (snippet: "properly warmed" mailboxes still unpredictable) · https://www.g2.com/products/lemlist/reviews?qs=pros-and-cons (snippet: spam despite the warm-up tool) · https://www.capterra.com/p/150484/Woodpecker/reviews/ (snippet: 3 of 9 warmed mailboxes still in spam)
- Quote: "61% of received warmup mail came from our own 20 mailboxes" (warmbly #575)

**How the Solomon remake fixes it:**
- Readiness is never inferred from a warmup score. It comes only from evidence:
  - SPF, DKIM and DMARC checks pass.
  - A placement test lands in the owner's own seed inboxes at Gmail and Outlook.
  - Real bounce, complaint and reply receipts.
- A counter goes up only on a provider-accepted SMTP 250 receipt.
- Where there isn't enough evidence, the board says "unknown", never green.
- If a warmup pool is ever built, it excludes pairing an organization's mailboxes with each other and doesn't count toward readiness.

### 6. Replies missed, late, or threaded wrong
**GH 1/19, Snip 5/79.** Titles only, not read in full: warmbly #740, #752, #776, #777.
- https://github.com/warmbly/warmbly/issues/774
- https://www.g2.com/products/smartlead/reviews?qs=pros-and-cons (snippets: replies seen "after 3-5 days, sometimes 7-10 days"; no SMTP replies in the master inbox; inconsistent auto-tagging)
- https://www.trustpilot.com/review/lagrowthmachine.com (snippet: one user's emails synced into another user's inbox)
- Quote: "the subsequent emails should continue the thread from Variation B rather than always being linked to Variation A" (warmbly #774)

**How the Solomon remake fixes it:**
- Message-ID, In-Reply-To and References are stored for the variant that was actually sent.
- Step N to a contact is refused unless a reply poll of that mailbox finished within the last 15 minutes and found nothing from the contact's address or domain since step N−1. A stale or failed poll also means refuse.
- Each mailbox's replies are bound to that mailbox's owner, so mail never syncs across users.

### 7. The analytics are wrong: opens, "delivered", counters
**GH 2/19 (#538, #574 cross), Snip 5/79 (+1 cross).**
- https://github.com/warmbly/warmbly/issues/538
- https://www.capterra.com/p/173776/lemlist/reviews/ (snippet: reporting unusable, false lead scores, wrong open/click numbers) · https://www.trustpilot.com/review/smartlead.ai (snippet: "delivery" rates are really provider pixel loads) · https://www.g2.com/products/smartlead/reviews?qs=pros-and-cons
- Quote: "The open rate should only be recorded when the actual recipient opens the email, not when the sender views the sent email." (warmbly #538)

**How the Solomon remake fixes it:**
- No open pixel and no click redirect. That also removes a spam signal.
- The board counts only events with receipts: SMTP accepted, hard or soft bounce (from the DSN), human reply (classified, and the owner can override), meeting booked, paid.
- Every number on the Machine board opens the receipts behind it.

### 8. Nothing connects a send to revenue
**GH 0/19, Snip 3/79.** None of the snippets mention revenue attribution at all. The category's complaints stop at CRM sync.
- https://www.capterra.com/p/254912/Smartlead/ (snippet: HubSpot "email activity isn't sent") · https://www.g2.com/products/lemlist/reviews (snippet: CRM sync misses duplicate records) · https://www.g2.com/products/instantly/reviews (snippet: CRM sync delays)
- Quote *(snippet)*: "email activity isn't sent to HubSpot" (Smartlead, Capterra)

**How the Solomon remake fixes it:**
- Every send gets a receipt ID. Reply, meeting, invoice and payment are each linked back to it in the local ledger. Payments are matched by email or domain against the payment connector (Stripe, Clover or Square).
- The board shows paid dollars per batch and per 100 delivered sends.
- Kill rules can use revenue. Example: a play with zero positive replies after 200 delivered sends disarms itself and says why.

### 9. AI "personalization" reads as spam
**GH 2/19, Snip 5/79.**
- https://github.com/oneshot-agent/oneshot-gtm/issues/584 · https://github.com/oneshot-agent/oneshot-gtm/issues/586
- https://www.trustpilot.com/review/instantly.ai (snippet: AI-generated junk sent to harvested addresses) · https://www.g2.com/products/la-growth-machine/reviews?qs=pros-and-cons (snippet: bad data causes "strange copy and loss of credibility") · https://news.ycombinator.com/item?id=46733696 and https://news.ycombinator.com/item?id=45303734 (snippets: AI-written SDR mail reaching primary inboxes; templated automated retries). A third HN snippet, about passive-aggressive follow-ups, came from a follow-up search, but the item it came from can't be identified.
- Quote: "it reaches for the most writable angle every time" (oneshot #584)

**How the Solomon remake fixes it:**
- Every personalized claim in a draft must cite a stored evidence item for that prospect: URL plus fetch date. A draft with an uncited claim is refused.
- Code, not the writing model, picks the angle, and Solomon checks that angles spread across the batch.
- A phrase lint blocks lines like "hope this finds you" and "perhaps you missed".
- There are at most 2 follow-ups.
- A truncated or failed generation is never drafted. It is reported as failed.
- At approval, the owner sees each draft next to its evidence.

### 10. Compliance gaps: no unsubscribe link, removal requests ignored, no record of where the data came from
**GH 1/19 (#168 cross), Snip 4/79 (+1 cross).**
- https://www.trustpilot.com/review/instantly.ai (snippet: Instantly customers' mail had "no unsubscribe option")
- https://www.trustpilot.com/review/apollo.io?page=2 (snippets: data held without consent; GDPR removal requests ignored) · https://news.ycombinator.com/item?id=23956840 (an HN user found their work data in Apollo; dated 2020, outside the 2025–26 window)
- https://github.com/warmbly/warmbly/issues/168
- Quote *(snippet)*: "no unsubscribe option" (Instantly, Trustpilot)

**How the Solomon remake fixes it:**
- A send is refused unless it carries:
  - a one-click `List-Unsubscribe` header (RFC 8058);
  - a working opt-out line;
  - the sender's postal address (CAN-SPAM).
- Every lead stores where it came from, when, and the lawful basis.
- An EU address can't be approved until the owner has recorded a legitimate-interest note.
- A deletion request removes the person's data but keeps a hashed suppression tombstone, so they are never re-imported.

### 11. Per-seat or per-lead pricing, billing that won't stop, and data held hostage
**GH 0/19, Snip 18/79.** This is the most frequent category complaint, but it matters least for Ronin's own loop.
- https://www.trustpilot.com/review/smartlead.ai (snippets: "almost impossible to cancel"; still charged after cancelling; mailboxes had to be deleted to stop invoices)
- https://www.trustpilot.com/review/instantly.ai (snippets: subscription re-enabled after cancelling; tier silently switched)
- https://www.capterra.com/p/173776/lemlist/reviews/ (snippet: $60 per seat with no discount below 20 seats)
- https://www.trustpilot.com/review/lagrowthmachine.com (snippets: €150 per user tier; about $10k spent on 20 identities while "locked into the software")
- https://www.g2.com/products/lemlist/reviews and https://www.trustpilot.com/review/lemlist.com?page=3 (snippets: leads locked when payment paused; no CSV export)
- Quote *(snippet)*: "almost impossible to cancel" (Smartlead, Trustpilot)

**How the Solomon remake fixes it:**
- The system of record is a ledger on the owner's own box: prospects, suppression list, receipts, replies, revenue.
- One command exports all of it, including the suppression list.
- No pricing per seat, per lead or per mailbox.
- Stopping sends doesn't depend on billing state.

**Also frequent but not ranked**, because they are vendor-operations issues and not loop design:
- Support that's absent during a deliverability crisis: Snip 5/79.
- General bugginess and inbox disconnects: Snip 5/79.

The remake's answer to both is that every refusal or pause on the board names the exact rule and receipt that caused it, so the owner can diagnose it without filing a ticket.

---

## Sellable edge: the pitch for Ronin's customers

1. **"Your list can't burn your domain."**
   - Unverified, guessed or suppressed addresses are refused when the batch is built.
   - A batch whose projected hard-bounce rate is over 2% can't be approved.
   - A per-domain bounce breaker disarms sending automatically.

   Ronin's own 48%-bounce list would have been stopped before approval. Against Apollo's "65% bounce" reviews and Instantly's warmup-score-versus-inbox-placement gap, this is the line customers will feel.
2. **"Nothing sends that you didn't see, character for character, and Stop means stopped."**
   - The owner approves a hash-locked batch manifest, and each row sends at most once.
   - Suppression fails closed, and any inbound message freezes that contact's sequence.
   - One-tap Stop is confirmed by a receipt.

   This answers the Apollo surprise sends (700 contacts, 10,000 names) and the originals' own "remove me and we'd email them again" bugs. None of the tools reviewed offer exact-batch approval.
3. **"The board shows dollars, not opens."** Every send links forward to its reply, meeting and payment, and kill rules can use revenue. No reviewed tool attributes revenue, and their open and delivery numbers are publicly called unreliable.
