# Increment 3 — Source-as-Portal Deep View (real engine display-view)

Makes the `source-as-portal` deep view REAL in the Solomon Decision Console. Drilling an evidence
source (or a spoken inspect of it) zooms that source to full and transitions the whole evidence
surface INTO that source's engine, with request-shaped data cards beside it. The `engine`
display-view — previously declared in `orbModeStore` but unwired (no `VIEW_LABEL`, no branch) — is
now the intended full-surface engine deep-view seam.

## What changed

- **`app/src/dashboard/sourcePortal.ts` (new, pure).** The provable logic:
  - `SOURCE_PORTAL_ENGINES` / `resolveSourcePortalEngines(rendererId)` — renderer-id → real
    `RUNTIME_ENGINE` id mapping: `data`/`website`/`document` → `evidence`+`research`,
    `website-builder` → `codegen`, `video` (render) → `titan`, `capture` → `evidence`; unknown →
    `evidence` (never empty). Returns a fresh array so the shared table can't be mutated.
  - `sourcePortalReducer` + `SourcePortalState` + `INITIAL_SOURCE_PORTAL_STATE` — the focused-source
    reducer: `drill` zooms into the source and records its engines; `exit` returns to the board and
    clears both. Pure and total; the caller performs the real activation from `engines`, so a state
    transition alone can never fake an engine as running.

- **`app/src/dashboard/evidence-renderers/types.ts`.** Added `mode?: 'inline' | 'deep'` to
  `EvidenceRendererProps` (default inline). `RegisteredEvidenceRenderer` already spreads `{...props}`,
  so `mode` threads through untouched. No renderer destructures it, so **all inline behavior is
  unchanged**; the deep view passes `mode="deep"` so a renderer *may* adapt later.

- **`app/src/dashboard/orbModeStore.ts`.** Added a `focusedSource` holder beside `displayArtifact`
  (`{ source, engines } | null`) with `getFocusedSource` / `setFocusedSource` / `useFocusedSource`.
  It is presentation state only — it never lights an engine. Lifting it into the store is what lets
  the drill (inside the board) and the router (which re-routes to `EvidenceStage` in engine mode)
  share one truth.

- **`app/src/dashboard/components/EvidenceStage.tsx`.**
  - `drillIntoSource(query, source)` — the ONLY engine-lighting seam here. Resolves the source's real
    surface (`resolveEvidenceRenderer`), stashes the focused source + its engines, activates exactly
    those via `applyEngineRuntimeEvent({ phase:'executing' })`, then `setDisplayView('engine')`.
  - `exitSourcePortal(engines)` — parks exactly those engines (`{ phase:'executed' }`), clears the
    focus, returns to `sources`.
  - New `view === 'engine' && focusedSource` branch renders `SourcePortalDeepView`: the focused source
    full-surface via `<RegisteredEvidenceRenderer mode="deep" />`, a request-shaped data-card rail
    from `answer.evidence.sources` + query (engine chips reflect the actually-lit engines; back button
    parks them). Rail cards use only existing fields (`state`, `authority.class`/`rank`, `provenance`,
    `excerpt`/`value`) — **no fabricated telemetry numbers**.
  - Drill affordance added to the selected source (`Enter <engine> ▸`) and wired into the existing
    voice inspect branch — both are real user actions.
  - `VIEW_LABEL.engine` added.

- **`app/src/dashboard/components/DecisionConsoleOrbAnswer.tsx`.** Routes `displayView === 'engine'`
  with a focused source to `EvidenceStage` (the real deep-view) instead of the generic
  `OnDemandDisplay` placeholder. The old engine path (mission-driven, no focused source) is preserved.

- **`tests/source-portal/run.ts` (new)** + `package.json` script `test:source-portal`.

## Honesty invariant

Engine activation stays event-driven: it is only ever called from a real drill event (a click on the
`Enter engine` affordance or a spoken inspect the operator actually said), never predicted from
answer/command text. `sourcePortal.ts` computes *which* engines a surface is, but performs no
activation; the single activation seam remains `applyEngineRuntimeEvent`. Exit parks exactly the
engines the drill lit — not a blanket turn reset.

## What passed — real output

| Check | Command | Result |
|---|---|---|
| App typecheck | `./app/node_modules/.bin/tsc --noEmit -p app/tsconfig.json` | **0 errors** |
| New proof | `npm run test:source-portal` | **SOURCE PORTAL: 20/20 passed** |
| Engine start/stop | `npm run test:engine-startstop` | **ENGINE START-STOP: 6/6 passed** |
| Engine installation | `npm run test:engine-installation` | **SOLOMON ENGINE INSTALLATION: 15/15 passed** |

`test:source-portal` proves the renderer-id→engine mapping, the focused-source reducer (including
purity), and the honest composition: feeding the reducer's engines through the SAME real runtime
event lights exactly those engines (the orb intentionally merges the same-accent `evidence`+`research`
into one green read arc; `video`→`titan` and `website-builder`→`codegen` are distinct single arcs),
and exit parks exactly them and clears the dominant node.

## Reality gate

`SOLOMON_REALITY_GATE_STATIC_ONLY=1 node scripts/solomon-reality-gate.mjs` → **FAIL (1/2)**, on
`server compile closure: server/dist missing — run build:server`. This is **pre-existing and
environmental** (a fresh clone has no compiled `server/dist`); it is unrelated to this diff, which is
entirely app-side (TypeScript UI + evidence store) and touches no server code. The desktop module
closure check passes.

## UI-verification-bound (not claimed)

This environment has no browser, so the **live visual render was not observed** and is not claimed:
the actual zoom-to-full transition, the deep renderer surface painting (iframe/perspective/puck/pdf
mounts), the rail layout, and the orb recolouring on drill/park must be verified by a human in-app.
The proof covers the pure logic and the honest engine activation/parking composition; the on-screen
rendering is UI-verification-bound.
