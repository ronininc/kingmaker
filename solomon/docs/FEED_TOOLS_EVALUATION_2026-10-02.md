# Feed-surfaced tools — evaluation and integration verdicts

**Date:** 2026-10-02 · **Requested by:** Robbie (company news feed → "integrate where there's a real fit") ·
**Standing rules applied:** $0 new spend (nothing bought; every price flagged below), no invented credentials,
secrets only through their proper channels, nothing money-moving.

## Bottom line

| Item | Verdict | Where it landed | Cost | Credentials needed now |
|---|---|---|---|---|
| 1. MixVio → Content Studio | **Not worth it.** Written verdict; nothing wired. | — | Free tier can't be published; paid plans $10–$40/mo **(flagged, not bought)** | None |
| 2. CData Connect AI Gateway → Solomon | **No-fit.** Written evaluation; no probe built, since the probe was only for a fit. | — | Gateway price not public (early access) **(flagged, not requested)** | None |
| 3. Black Book wholesale → Car Flipper buy box | **Integrated.** The buy box uses the current week's read. | `ronininc/ronininc-crm`, branch `claude/feed-tools-integration-1c1jxc` | **$0.** Uses the free weekly Market Insights. Per-vehicle data is paid **(flagged, not bought)** | None |
| FlowLister | **Skipped**, as instructed. | — | $20–$400/mo | eBay lane still waits on Robbie's eBay developer keys |

**Network caveat.** This cloud session's network policy blocks `mixvio.ai`, `www.blackbook.com` and
`www.cdata.com`. Vendor facts below came from web search: the vendors' own pages as indexed, the PR Newswire
release, and independent coverage. Nothing was tested hands-on against those three hosts.

---

## 1. MixVio → Content Studio — not worth integrating now

**What's verified.** The company and product are real:
- Launch went out through PR Newswire on Oct 1, 2026 and was syndicated (Manila Times, Digital Media Net and others).
- `mixvio.ai` has a live pricing page.
- An independent review dated Sep 7, 2026 shows the product existed before the launch-day announcement.

It is an **aggregator** over third-party models: Veo, Seedance, Kling, GPT Image, Seed Audio and others, adding
up to "14 public model families across 26 generation routes". Its headline claim, that a generated image moves
into image-to-video without a re-upload, is a convenience inside its browser workspace.

**What isn't verified.** No capability claim was tested. The host is blocked from this session, and a test
needs an account in Robbie's name.

**Why it's not worth it:**
1. **No API to wire.** No public developer API, API key or docs turned up.
   - Content Studio is a server-side, cron-driven publisher in the CRM worker (`worker/content-studio.ts`). It
     needs an API, not a browser workspace.
   - The "no re-uploads" benefit fixes a manual-workflow problem we don't have. Our pipeline already moves media
     programmatically: Drive media plus `/api/content/media/:token`.
2. **The free tier can't produce publishable media.** It gives 40 one-time welcome credits valid for 7 days,
   with watermarked or disclosed output, images up to 1K, video up to 480p and 6 s, and one job at a time.
3. **Real use is paid** (flagged for Robbie, **not purchased**):

   | Plan | Price | Credits |
   |---|---|---|
   | Lite | $10/mo | 200/mo |
   | Starter | $20/mo | 400/mo |
   | Pro | $40/mo | 1,000/mo |

4. **It's a middleman.** If we ever pay for API-driven image-to-video, we should go direct to a model API rather
   than through a credit reseller.

**The $0 path that fits our stack.** This was not built; say the word and it can be. The Clipper's local runner
(`tools/clipper/runner.mjs` in the CRM repo, on the Mac) already has ffmpeg. It already hands finished video to
Content Studio as drafts through `draftVideoFromBytes`. Turning a product photo into a 6–10 s vertical clip is
an ffmpeg `zoompan` (Ken Burns) step on that runner. A carousel into a reel is the same step with a concat.
Solomon's `movie-gen` path has the same deterministic ffmpeg base plus an optional local LTX-2B finish. That
means no vendor, no spend, and nothing posts until it is scheduled in Content Studio.

**If Robbie still wants to try it:** sign up at mixvio.ai (40 free credits, no card) and run one product photo
through image-to-video in the browser. There is no key for us to wire either way.

## 2. CData Connect AI Gateway → Solomon governed data access — no-fit

**What it is.** CData announced it on Sep 29, 2026, with early access by request at cdata.com/ai.
- It combines a model gateway, an MCP gateway and an agent gateway under shared routing rules, guardrails,
  observability and audit.
- It enforces a person's permissions down to row and column.
- It reaches 350+ systems (Salesforce, SAP, NetSuite and more).
- **Gateway pricing isn't public.**
- CData separately offers a free **Connect AI Developer Edition**: 5 sources, 5 users, 500 tool calls/mo, no card.

**How Solomon does it today:**
- **MCP hub** (`server/src/runtime/mcp/*`):
  - A tool is READ only when the server's `readOnlyHint` **and** a read verb in its name both say so. The
    stricter of the two always wins (`mcp/classify.ts`).
  - Nothing runs until an operator reviews it and the approved tool hash matches (`mcp/registry.ts`).
  - Every call still passes a broker approval (`mcp/mcp-provider.ts`).
  - Results are marked untrusted and audited as `mcp.tool_called` (`mcp-provider.ts:136`).
  - `POST /api/mcp/servers/:id/enable-read-only` enables READ-tier tools only.
- **Network policy:**
  - Deny by default. Every outbound channel must be listed in `SOLOMON_APPROVED_OUTBOUND_CHANNELS`
    (`runtime/network-policy.ts`).
  - The MCP HTTP transport refuses private IPs, pins DNS and never follows redirects.
- **Secrets:** sealed in the AES-GCM credentials vault (`storage/credentials-vault.ts`). Header values are sealed,
  and credentials placed in a URL are refused.
- **Our own CRM:** a typed MCP client (`connectors/ronin-crm-mcp.ts`) with a vaulted token handoff.

**Evaluation:**
1. **It isn't a cleaner path; it's a second control plane.**
   - Solomon already is "one control point between AI and the systems that run the business".
   - Putting CData's gateway in front splits policy and audit across two systems: CData's cloud and Solomon's own
     audit/ledger.
   - Its model gateway duplicates Solomon's provider routing.
   - Two planes means two places for permissions to drift and two audits to reconcile.
2. **It conflicts with Solomon's doctrine.**
   - Solomon is sovereign and local-first with zero egress by default (`README.md`,
     `docs/AGENTIC_ENGINEERING_DOCTRINE.md`, `runtime/egress-firewall.ts`).
   - Connect AI is a hosted service. Client source credentials would sit in CData's cloud and client rows would
     pass through it.
   - That makes it a per-client consent and DPA decision, not a default path.
3. **It isn't $0-committable.** It is early access with no public price.
4. **What it adds is breadth, not governance.** If a client needs a source Solomon has no adapter for (Salesforce,
   NetSuite, SAP, MSSQL), the free Developer Edition's MCP server could be registered in **Solomon's existing MCP
   hub**, set read-only. That needs no new code, and Solomon stays the single governance plane. It's a later,
   per-client, consent-gated call. It was not set up here.

**Gaps in Solomon's own data access that this evaluation surfaced.** These are worth fixing regardless; none
were changed in this pass:
- `server/src/providers/adapters/postgres.ts:290` turns SSL on as `{ rejectUnauthorized: false }`, which is TLS
  without certificate verification. Its query templates also run without a read-only transaction.
- The `mcp_generic` lane in the connector-orchestration runtime calls any tool with no read/write split
  (`runtime/connector-transports.ts:626-637`). The MCP hub is the path that can actually be held to read-only.
- Connector **reads** aren't recorded in the mission action ledger, which covers writes and sends only. MCP hub
  reads are audited (`mcp.tool_called`). Reads through the `mcp_generic` lane are recorded only as connector
  proposal audit events.

**If Robbie ever wants a per-client trial.** None of these are needed now:
1. Robbie creates a CData Connect AI Developer Edition account (free, no card).
2. He generates a personal access token from his Connect AI account settings.
3. He registers the MCP server URL shown in the Connect AI console in Solomon's MCP hub (`POST /api/mcp/servers`
   or Settings → Connectors). The token goes in as the `Authorization` header and is sealed in the vault, never
   placed in `.env` or in the URL.
4. He adds `mcp` to `SOLOMON_APPROVED_OUTBOUND_CHANNELS` in the runtime `.env`
   (`~/Library/Application Support/solomon-desktop/runtime/.env` on macOS) and turns Online Mode on.
5. He calls `enable-read-only` on that server.

Every read is then audited as `mcp.tool_called`.

## 3. Black Book wholesale values → Car Flipper buy box — integrated ($0)

**The cheapest legitimate source is free.** Black Book publishes **Market Insights** every Tuesday at
blackbook.com/market-insights. It covers the overall, Car, and Truck/SUV weekly % change in average-condition
wholesale values, plus auction conversion, for the week ending the prior Saturday.

This week's read is the 9/29/26 report, for the week ending **Sat 2026-09-26**:

| Measure | Value |
|---|---|
| Overall | **−0.71%** |
| Cars | **−0.48%** |
| Trucks/SUVs | **−0.80%** |
| Auction conversion | **57%** (down 1 pt) |

These numbers were cross-checked across separate searches of the report.

**What it gives and what it doesn't.** It is a market-level trend, not per-vehicle values. Per-vehicle exits
still come from the operator-entered instant-buyer quotes (Carvana, CarMax, CarGurus, Peddle) and from Auto.dev
retail comps (free tier). Both are already in the Flipper.

**What was built** (in `ronininc-crm`, draft PR on `claude/feed-tools-integration-1c1jxc`):
- **`migrations/0166_flip_market_reads.sql`:**
  - Adds a `flip_market_reads` table with one row per published week and its source link.
  - Adds `flip_settings.hold_weeks` (default 2).
  - Seeds this week's read with its source cited.
- **`worker/flip-buy-box.ts`** (pure math plus storage):
  - **Projected exit** = exit × (1 + segment % per week)^hold weeks.
  - **Buy box (max buy)** = projected exit − costs − min margin. This is the most you can pay the seller and
    still clear your margin floor after the wholesale market drifts while you hold the deal.
  - The segment comes from the decoded VIN body (NHTSA / Auto.dev):
    - sedan, coupe and similar use the **Car %**
    - pickup, SUV, crossover and van use the **Truck %**
    - unknown body uses the overall %
  - Only the `car` category gets a buy box; the read doesn't cover motorcycles, RVs, boats or equipment.
  - A read older than 10 days is **STALE**.
- **`worker/flipper.ts`:**
  - Every deal on the dashboard carries its `buy_box`.
  - Add and re-price responses return it.
  - The dashboard returns `wholesale_read` with whether it is current.
- **`POST /api/admin/flipper/market-read`:**
  - Owner-only, validated, one row per week (re-entry corrects it).
  - Every entry is written to the audit log.
- **Station Car Flipper belt** (`worker/station/engine-belts.ts`):
  - When the read is **current**, the automated offer batch holds back any lead that clears today's margin
    floor but sits over this week's buy box.
  - When the read is **stale**, it doesn't gate, and it says so.
  - Approval is still required at the money gate as before. Nothing here moves money.
- **Admin UI** (Flipper tab):
  - A "Wholesale market read" card showing this week's numbers, a current or STALE badge, and the entry form.
  - A "Hold weeks" setting.
  - A buy-box line on every car: "buy box ≤ $X · ask inside / OVER by $Y · exit → projected after N wk at Z%/wk".
- **Proof:** `npm run proof:flipper-buy-box` (Miniflare, 10 checks, PASS).

**Robbie's weekly routine (about 1 minute, Tuesdays).**
1. Open blackbook.com/market-insights.
2. In Flipper → Wholesale market read, enter the week-ending date, overall %, Cars %, Trucks & SUVs % and,
   optionally, conversion and the link.
3. Save.

There is no automated fetch. The Flipper's standing doctrine is no scraping: the operator enters what they
viewed. Black Book's per-vehicle data is also its paid product.

**Paid options** (flagged for Robbie's call, **not purchased**):

| Product | What it adds | Price |
|---|---|---|
| Black Book **Used Car – Price Point** | Per-vehicle wholesale, retail, trade-in and history-adjusted values | **$717.98/yr** |
| **Black Book Cherry** | Subscription bundle | **$772.98/yr** |
| **Black Book API** | Per-VIN or bulk values for a fully automated feed | **Quote only** (contact sales) |

These prices are as listed on blackbook.com/buy-now, read via search because the page is blocked from this
session. Confirm them at checkout. Only buy if per-VIN wholesale values beat the instant-buyer quotes the Flipper
already uses.

**Deploy (Robbie or CI).** Apply the D1 migration with `npm run migrate:remote` (it is additive), then
`npm run deploy`. Nothing was deployed from this session.

## FlowLister — skipped

It is a manual reseller listing tool priced at $20–$400/mo, with no API path into our automated store sync.
It was not integrated. The eBay lane is unchanged and still waits on Robbie's eBay developer keys:
- `EBAY_CLIENT_ID`
- `EBAY_CLIENT_SECRET`
- `EBAY_REDIRECT`
- `EBAY_VERIFICATION_TOKEN`

These are Worker secrets on the CRM, set with `wrangler secret put …` from the CRM repo.

## Acceptance check

1. **Every item ends in an integration or a written verdict.**
   - MixVio: written verdict.
   - CData: written evaluation (no-fit).
   - Black Book: integrated, with a passing proof.
   - FlowLister: skipped as instructed.
2. **Nothing was bought.** Every cost is flagged with its price:
   - MixVio: $10, $20 or $40 per month.
   - CData Gateway: price not public.
   - Black Book: $717.98/yr, $772.98/yr, or API quote-only.
   - FlowLister: $20–$400/mo.
3. **Credentials.** None are needed for what shipped. Optional future credentials (a CData token, a MixVio
   account) and the pending eBay keys are listed above with where each is entered. None were invented or
   hardcoded.

### Sources
- MixVio launch: [PR Newswire via Manila Times](https://www.manilatimes.net/2026/10/02/tmt-newswire/pr-newswire/mixvio-ai-launches-unified-creative-workspace-across-26-ai-generation-routes/2437512) · [Digital Media Net](https://digitalmedianet.com/mixvio-ai-launches-unified-creative-workspace-across-26-ai-generation-routes/) · [mixvio.ai/pricing](https://mixvio.ai/pricing) · [independent review, 2026-09-07](https://www.progressiverobot.com/2026/09/07/mixvio-ai-review-credit-pricing-math/) · [Dynamic Business](https://dynamicbusiness.com/ai-tools/mixvio-ai-creative-platform-for-business.html)
- CData: [PR Newswire](https://www.prnewswire.com/news-releases/cdata-launches-connect-ai-gateway-one-control-point-between-ai-and-the-systems-that-run-the-business-302891531.html) · [SiliconANGLE](https://siliconangle.com/2026/09/29/cdatas-ai-gateway-governs-agents-access-to-enterprise-data/) · [cdata.com/ai](https://www.cdata.com/ai/) · [Connect AI Developer Edition](https://www.cdata.com/developers/ai/developer-edition/)
- Black Book: [Market Insights 9/29/26](https://www.blackbook.com/market-insights/market-insights-9-29-26/) · [Market Insights archive](https://www.blackbook.com/market-insights/) · [Buy Now (pricing)](https://www.blackbook.com/buy-now/) · [Black Book APIs](https://www.blackbook.com/api/)
