# Codex task — cap conductor over-orchestration (proportionate routing)

**Scope: ONE function in ONE file. No exploration needed — everything is below.**

## Symptom (MEASURED 2026-09-04, on the operator's 8 GB M-series Mac)
A trivial informational query — *"what was the news this week"* — fires **~80 engine
events across ALL engines** (research, codegen, titan, fabrication, decision,
knowledge/memory, conductor, sandbox, digital-twin). The UI shows
`THINKING · reasoning · 80 engine events live`, every engine tile goes done/live, the
box hits **ANR (Application Not Responding)**, and the turn times out with no answer.
This violates the terse-answer contract: a simple question should be ONE research
lookup + a one-line answer, not the full ensemble.

## Root cause (INFERENCE — confirm, don't assume)
`server/src/runtime/engine-tandem-runtime.ts` → **`selectTandemRoutes(ctx)` (line 144)**
adds every route `deriveEngineChainPriors(text)` scores as required/supporting. For an
external-knowledge question the ensemble oracle over-selects, so the tandem runs
everything. **There is no proportionality gate** — query complexity never shrinks the
engine set.

## The fix (surgical, in `selectTandemRoutes` only)
Add an early PROPORTIONALITY GATE at the top of `selectTandemRoutes`:
- If the transcript is an **external-knowledge question** (news / current events /
  "what is/are/was X", "tell me about", "look up", "latest on") **AND** carries **no
  producer/action signal** (build/make/create/design/render/code/poster/logo/twin/3d/…)
  **AND no business-data/connector signal** → return `['research']` only (add `'decision'`
  only if the phrasing asks for a recommendation). Do NOT run the full tandem.
- Everything else (creation, multi-engine outcomes, business-data/CRM/connector queries)
  keeps the **existing** full-tandem behavior UNCHANGED.

### Critical trap — do NOT over-fire the gate
- A question about the operator's OWN business data ("what's my revenue", "who are my
  customers", "how many orders") is NOT web research — it needs crm/connector engines.
  Keep those on the full path. The lean gate is for EXTERNAL-KNOWLEDGE questions ONLY.
- Prefer the FALSE-NEGATIVE (fall through to the full tandem) over the FALSE-POSITIVE
  (starve a query of engines it needs). When unsure, do not gate.

## Constraints — do not regress
- 8 GB memory-bound: the fix must REDUCE work for simple queries, never add.
- Keep tandem governance verbatim (activation → execute; otherwise propose).
- **Do NOT revert these UNCOMMITTED, already-built-and-signed changes in the tree**
  (separate work): `server/src/index.ts` (SEC-001 Host/Origin DNS-rebinding guard +
  SEC-004 mission-runtime-events ROOT-gate), `server/src/runtime/sovereign-local-session.ts`
  (SEC-002), `server/src/runtime/chrome-session-import.ts` (path guard), `desktop/main.mjs`
  (IPC + nav guards), `app/src/App.tsx` (admin-login removed), `scripts/solomon-mac-selfsigned-*.mjs`
  (signing). Also leave the operator's live-capability-connectors WIP untouched
  (`ConnectorCapabilityBoard.tsx`, `lib/api.ts`, `connectors/live-capability-probes.ts`, etc.).
- **No Anthropic/Claude attribution** anywhere. Author commits as **`admin ronin inc`**.

## Verify (MEASURED, before you call it done)
- `"what was the news this week"` → `selectTandemRoutes` returns `['research']`
  (or `['research','decision']`), NOT the full set. One lookup, terse answer, no ANR.
- `"build me a poster for the taco shop"` → full tandem (create/render/…) UNCHANGED.
- `"who are my top customers"` → keeps crm/connector (NOT research-only).
- Add/adjust the `selectTandemRoutes` unit test if one exists.

## Tree
`main @ d7a588ea` + the uncommitted changes above. Your edit is confined to
`server/src/runtime/engine-tandem-runtime.ts`. Reference: `deriveEngineChainPriors`
(the ensemble oracle) and the existing keyword layer at lines 149–170.
