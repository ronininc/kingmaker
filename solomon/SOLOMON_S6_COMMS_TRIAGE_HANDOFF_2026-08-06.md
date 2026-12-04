# SOLOMON S6 · COMMS — HANDOFF 2026-08-06

## Job received

Station S6 (Comms). Build the READ + PRIORITIZE + SPEAK half of the operator's
CRM-prioritized morning briefing doctrine, on inbox data **passed in** — no sending, no
drafts, no connector calls, no egress (a separate gated ingestion lane feeds real items
later; the send lane is a separate gated station). Own ONLY `comms-*` runtime files, their
tests, and append-only `package.json` scripts.

## Changes

| File | New/Changed | What it does |
|---|---|---|
| `server/src/runtime/comms-triage.ts` | NEW | Pure, deterministic `triageInbox(items, context)` → `PrioritizedInbox`. Scores each item by CRM relevance (known-contact weight, matched by exact email then real-name overlap), urgency wording, business wording, recency, unread/attachment. Stable **total** sort (score desc → receivedAt newer → id asc). Fail-soft (missing/oddly-typed fields never throw). Never fabricates a sender or subject — every reason points at text actually present. Exports `InboxItem`, `KnownContact`, `TriageContext`, `TriagedItem`, `PrioritizedInbox`, `Priority`, `describeSender`, default keyword lists. |
| `server/src/runtime/comms-briefing.ts` | NEW | Pure `composeMorningBriefing(prioritized, opts?)` → one plain spoken line. Leads with the count that needs the operator first, names the top N (default 3) then "and N more", honest-quiet when nothing needs them. NEVER speaks an email address or an id (`stripUnspeakable` + `describeSender`), NEVER invents a sender/subject. Imports `normalizeSpokenText` from `voice-text-normalize.js` (the real export in this tree) to strip markdown; self-contained `joinPlain` in the plain-system-status style. |
| `tests/comms-triage/run.ts` | NEW | 9 checks (createResultsHarness): known merchant+urgency ranks HIGH & first; unknown newsletter ranks LOW; merchant outscores newsletter; deterministic order+scores across runs; ties break by id; fail-soft on a broken item; no fabricated known-contact reason; counts reconcile; empty inbox. |
| `tests/comms-briefing/run.ts` | NEW | 10 checks: non-empty; no raw email; no raw id; no field jargon/markdown; leads with "needs you first"; caps list with "and N more"; names a real merchant; deterministic; honest+quiet when empty; honest when nothing needs the operator but low mail exists. |
| `package.json` | APPEND-ONLY | Added `test:comms-triage` and `test:comms-briefing` scripts (2 lines, at top of `scripts`; no existing line rewritten). |

## Verified (this run, in this worktree)

- `tests/comms-triage/run.ts` → **9/9 PASSED | 0 FAILED**.
- `tests/comms-briefing/run.ts` → **10/10 PASSED | 0 FAILED**.
  - Sample output: `Good morning. 4 messages need you first. They are from La Carreta De Lily
    about URGENT payment down, Marco at Tacos Del Mar about ASAP invoice past due, and Nina
    at Bakery North about Please reply about payment, and 1 more. The other 1 can wait.`
  - Empty: `Good morning. Your inbox is quiet — nothing needs you right now.`
- **Typecheck (repo-pinned TypeScript 5.4.2):** my two source files add **0** errors.
  Proved by delta: baseline WITHOUT my files = 1 pre-existing error; WITH my files = the
  same 1 error. No error references `comms-triage.ts` / `comms-briefing.ts`.

### Typecheck caveat for the line lead (not an S6 defect)

- `npx tsc` in this worktree resolves **TypeScript 6.0.3** (floating latest), not the
  repo-pinned `^5.4.2`. TS 6's stricter `rootDir` inference emits 7 spurious `TS6059`
  errors on the `../contracts/**/*` include in `server/tsconfig.json`. Under the pinned
  TS 5.4.2 those vanish. **Verify with the pinned compiler**, e.g. `server/node_modules/.bin/tsc --noEmit`.
- The 1 remaining pinned-TS error is pre-existing and **not** S6-owned:
  `src/ingestion/text-extractor.ts(158,5): TS2578 Unused '@ts-expect-error' directive`
  (version-sensitive directive; owned by the ingestion station). Untouched by S6.
- This worktree had **no `node_modules`** installed. I installed `typescript@5.4.2` with
  `--no-save` only to run the pinned typecheck; `server/node_modules` is gitignored, so
  nothing extra is committed and `package.json` deps are unchanged.

## Design notes

- Scoring weights are named constants (`CRM_MAX`, `URGENCY_PER_HIT`, `HIGH_THRESHOLD`, …)
  so the ranking is auditable. Thresholds: HIGH ≥ 40, MEDIUM ≥ 18. A high-weight known
  contact (weight ≥ 40) alone clears HIGH by design — the operator set that weight.
- `triageInbox` treats an empty/missing `urgencyKeywords`/`businessKeywords` as "use the
  built-in defaults"; pass a non-empty array to override.

## Next pickups for S6

1. **Wire the real ingestion feed.** A separate gated lane should hand `InboxItem[]` to
   `triageInbox` (Gmail/connector read-only). S6 stays read-only; do not add egress here.
2. **CRM weight source.** Populate `TriageContext.knownContacts` from the real CRM/merchant
   store (weights per contact) instead of test fixtures.
3. **Route the briefing to voice.** Feed `composeMorningBriefing(...)` output into the
   spoken status path (S3 owns the synthesis files — hand the string across the boundary,
   don't edit voice-* here).
4. **Category read-outs.** Optional: a "read me the high ones" follow-up that speaks each
   HIGH item's sender + short subject one at a time (still speak-only).
5. **Send/draft loop is a DIFFERENT gated station** — never build send/draft/transport in
   S6. Confirmation-before-send stays with that station.
