# Solomon Claude UI Mock — Handoff

## Purpose

This document is the handoff note for the holographic mock UI pass,
covering both `aug2-claude-holographic-mock-ui` (shell/workspace/graph
canvas foundation) and its expansion on
`aug2-solomon-holographic-ui-system` (full Evidence/Twin Graph Engine
node/edge vocabulary, CRM/Merchant/Operations previews, proof ledger
demoted out of the center). It is written for the operator
reviewing/correcting the mock locally.

## Status

This is a **mockable UI implementation pass**, not final production
readiness. Build passing and proof scripts passing in this pass do not
imply signed installer readiness, public SaaS readiness, or that any
depicted capability (voice execution, rendering, manufacturing,
deployment) is proven. See `docs/TRUTH_BOUNDARIES.md` and
`docs/RELEASE_GATES.md` for the existing repository-wide gates, which this
pass does not change.

## Visual references

Reference images were provided directly in the Claude chat that produced
this pass. They are visual targets only:

- Not committed to the repository.
- Not treated as runtime proof of any UI.
- Solomon's own logo/mark (`SolomonLogoMark`) replaces any third-party
  assistant mark or brand element that appeared in a reference image. No
  third-party logo is reproduced anywhere in this codebase.

## What NOT to implement from this pass

Per repository doctrine (`README.md` → "Explicit Non-Capabilities"), this
pass does **not** implement, and must not be read as implying:

- a generic SaaS dashboard identity for Solomon
- Titan runtime, movie/game/book generation, or video model adapters
- a real CAD or render engine, or manufacturing-ready output
- autonomous execution or voice auto-execution
- public SaaS readiness
- hidden internet calls or connector writes
- fake memory or fake deployment

## How to launch locally

```bash
npm install
npm --prefix server install
npm --prefix app install
npm run build:server
npm run build:app
```

Then run the app's existing dev command (see the repository's dev/start
scripts) and open the printed local URL. The holographic mock view opens
by default over the existing dashboard shell; use the "✕ Close mock view"
control or the "⚡ Holographic View" floating button to toggle it.

## Where to correct things live

- `app/src/dashboard/solomonHolographicUiConfig.ts` — module accent
  colors, central prompts/subtitles, selector constants.
- `app/src/dashboard/holographicMockData.ts` — all graph nodes/edges,
  Twin rail mock state, and the game-creation workflow example. Everything
  here is `DEMO_DATA`; swap in real data source-by-source as backend read
  proof becomes available.
- `app/src/styles.css` (bottom section, "SOLOMON HOLOGRAPHIC UI") — colors,
  spacing, and layout for the shell/workspace/graph/dock/rail.
- `app/src/dashboard/components/SolomonOSShell.tsx` — global chrome
  layout (left nav, topbar, rail, dock, footer).
- `app/src/dashboard/components/HolographicWorkspace.tsx` and
  `EvidenceGraphCanvas.tsx` — the shared rendering substrate used by every
  module; edit once, every module workspace updates. Node rendering lives
  in the named `EvidenceNode` / `UnknownNode` / `ProofGateNode` /
  `TwinNode` / `SourceCardNode` components inside `EvidenceGraphCanvas.tsx`.
- `app/src/dashboard/evidenceGraphAdapters.ts` — the seam to wire in real
  data. Each adapter (`decisionConsoleGraphAdapter`, `crmGraphAdapter`,
  etc.) currently wraps the static mock graph for its module; replace one
  adapter's body with a real API call and every caller keeps working
  unchanged.

## Where the proof ledger / governance detail moved

Per the "do not let the proof ledger dominate the interface" correction,
`ReadmeScopeFlagshipCompletionCommandCenter` (Home) and
`PersonalSolomonDecisionConsolePanel` + `NorthStarCompletionStackPanel`
(Decision Console) are now inside a collapsed `Expander` — click to
expand, nothing was deleted. Decision Console's right rail also gained
`TwinContextRail`, which surfaces Truth Envelope / proof ledger summary /
readiness gates as a rail component instead of center-page content.

## Validation run for this pass

```bash
npm run solomon:holographic-ui-implementation-proof
npm run test:holographic-ui-implementation
npm run solomon:readme-scope-flagship-completion-proof
npm run solomon:flagship-functional-closure-proof
npm run build:server
npm run build:app
node --experimental-sqlite ./server/node_modules/tsx/dist/cli.mjs tests/solomon-os-shell/run.ts
```

## Next phase

- Replace `holographicMockData.ts` module graphs with real Project
  Twin / evidence-backed data as read APIs are proven.
- Consider promoting `SolomonOSShell` from an overlay toggle to a
  first-class route once the operator has corrected the mock and wants it
  as the default experience.
- Extend the shared `EvidenceGraphCanvas` to CRM/Merchant Operations once
  those workspaces are in scope.
