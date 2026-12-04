# Solomon Companion Ideation — Ideate → Select → Build

An extension to the long-form no-task **companion conversation** mode
(`companion-conversation.ts`). The companion mode exists to do nothing but talk —
but real conversations surface **ideas** ("what if we built a tide-chart
widget", "maybe we could make a little inventory tracker"). This module captures
those candidate ideas, lets the operator **select** one to build, and routes the
selection to the **existing governed build path** — under the propose→confirm
invariant, so nothing is ever built silently.

## The loop

1. **Ideate** — during a no-task conversation, `captureFromTurn` detects a
   proposing turn (`detectCandidateIdea`) and appends the idea, in the operator's
   own words, to a **durable local idea list tied to the conversation** with a
   stable 1-based ordinal. Plain chat turns and selection turns capture nothing.
2. **Select** — the operator picks one ("build that", "let's build the second
   idea", "build idea 1", "build the last one"). `resolveSelectionOrdinalHint`
   maps the turn to an ordinal (or the most-recent idea), and `select` creates a
   **PROPOSED build** that references the discussed idea.
3. **Build** — the build stays `PROPOSED` (`executed: false`) until an explicit
   operator confirm. `confirmBuild` **fails closed** without `operatorConfirmed`
   — the build stays PROPOSED and nothing runs. With a confirm, it routes to the
   governed build path (`buildLane: 'codegen'`) via the injected
   `GovernedBuildRunner`, and only then is `executed` set true.

## The invariant (propose → confirm)

Selecting an idea **never** builds it. This mirrors the general-proposal /
mission-action doctrine: a proposal is not an execution.

- `proposedBuildExecutedFalseUntilConfirm: true`
- `buildRunsOnlyAfterOperatorConfirm: true`
- `neverBuildsSilently: true`
- `routesToExistingGovernedBuildPath: true`
- `neverFabricatesIdeas: true` — only ideas the operator actually raised are
  captured, in their own words.

## Local-first

The idea list and the proposed builds live in a local JSON store
(`SOLOMON_COMPANION_IDEA_STORE`, default
`.test-runtime/companion-idea-store.json`). Capture and selection are
deterministic (regex, no model call); the actual build runner is **injected** at
confirm time, so the whole capture → select → confirm loop is testable without a
codegen engine.

## Proof

- `npm run test:companion-ideation` — ≥2 candidate ideas captured in a
  conversation, selection creates a PROPOSED build referencing the idea, the
  build stays PROPOSED until confirm, and confirm routes it to codegen.
- `npm run solomon:companion-ideation-proof` — structural markers, the
  build-on-companion-conversation import, and the fail-closed confirm gate.
