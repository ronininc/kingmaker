# Intigriti leads (read-only Researcher API)

`kingmaker intigriti` and the `kingmaker_intigriti` MCP tool pull programs, scope and activity from the official Intigriti Researcher API (v1.0, beta). They rank the best paying opportunities with reasons. They are read-only.

## Token

- Create a Personal Access Token in your Intigriti account settings (API / Personal access tokens).
- Save it as `INTIGRITI_TOKEN` in the environment or project secrets. Never paste it in chat, a file in this repo, or a command line.
- The token is read only from `INTIGRITI_TOKEN`. It is never logged or put in an error.

## API

- Base: `https://api.intigriti.com/external/researcher`
- Auth: `Authorization: Bearer <token>`
- Only GET calls, fixed base: `/v1/programs`, `/v1/programs/{id}`, `/v1/programs/activities`, `/v1/payouts`.
- Rate limit from Intigriti: 600 reads per 5 minutes. Every call is one request; no retries.
- The score uses max bounty (up to 45 points), scope domains (up to 20), recent activity (up to 15), bug bounty type (5) and followed programs (5). The API gives no competitor or difficulty data, so this ranks leads, not guaranteed profit.

## Commands

```
kingmaker intigriti status                          is the token set (no network)
kingmaker intigriti programs [--limit N] [--json]   programs this token can access
kingmaker intigriti show ID|HANDLE [--json]         scope domains and rules for one program
kingmaker intigriti activity [--limit N] [--json]   recent program activity
kingmaker intigriti payouts [--limit N] [--overdue-days N] [--json]   paid, pending and overdue payouts
kingmaker intigriti best [--limit N] [--json]       ranked opportunities with reasons
```

## Payout tracking (read-only)

- `kingmaker intigriti payouts` reads `GET /v1/payouts` and groups rows into `paid`, `pending`, `overdue` and `other`.
- Each row shows the amount and currency, the created date, the paid date (when paid), and the unpaid days (when open).
- `overdue` means unpaid for more than `--overdue-days` days since creation (default 30). This is a local reminder rule, not an Intigriti payment promise.
- Totals are summed per currency for paid, pending and overdue.
- It cannot request or collect a payout. Payout account changes stay in your Intigriti account.

`best --json` is the feed shape: `{ source: "intigriti", generatedAt, readOnly: true, advisory: true, best: [{ programId, handle, name, url, maxBounty, minBounty, scopeDomains, domains, rules, latestActivityAt, activityCount, score, reasons }] }`.

## MCP tool: `kingmaker_intigriti`

Actions: `status`, `programs`, `show` (with `program` id or handle), `activity`, `payouts`, `best`. Optional `limit`. The tool is marked read-only. It returns leads and payout status only; it never submits reports, contacts programs, requests payouts or runs tests.

## Not in this version

- No report submission, comments, messages or program contact. The API surface here is GET only.
- No automatic drive of Scripture Armor. The feed is meant for that later, after the local stack can handle it. Until then this tool only reads and ranks.
