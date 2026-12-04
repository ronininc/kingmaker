# Solomon Holographic UI — Implementation Notes

## What this is

This is a mock/preview UI implementation pass. Solomon is a
voice-commanded holographic evidence/twin operating room — the central
product is the **Evidence/Twin Graph Engine**, not chat and not a
proof-ledger status wall. A single shared rendering substrate
(`HolographicWorkspace` + `EvidenceGraphCanvas`) is reused across Decision
Console, Evidence Dashboard, CodeGen, Fabrication, Titan, CRM, Merchant
Operations, History, Settings, and Operations.

It is **not** a final production UI, **not** a backend rewrite, and **not**
runtime proof of any capability it visually depicts.

This document covers two implementation passes on the same substrate:
the first pass (branch `aug2-claude-holographic-mock-ui`) established the
shell, workspace, and graph canvas; this pass (branch
`aug2-solomon-holographic-ui-system`) expands the graph engine's node/edge
vocabulary, adds the CRM/Merchant/Operations previews, demotes the
proof ledger out of the center, and wires the shared graph substrate
through an explicit adapter seam (`evidenceGraphAdapters.ts`).

## Visual references

Reference images for this pass were supplied directly in the Claude chat
conversation that produced it. They are visual style targets only:

- They are not committed to this repository.
- They are not runtime proof of any rendered UI.
- Any assistant mark, third-party logo, or brand element visible in a
  reference image is replaced by Solomon's own mark
  (`SolomonLogoMark` — a lightning bolt inside a ringed circle). No
  third-party logo or protected brand asset is reproduced in this
  codebase.

## What was implemented

- `app/src/dashboard/solomonHolographicUiConfig.ts` — module accent
  colors, `data-solomon-interface` selector constants, and truth-boundary
  copy used across the holographic surfaces, including the preview-only
  `crm` / `merchant` / `operations` module configs.
- `app/src/dashboard/holographicMockData.ts` — `DEMO_DATA` graph models
  (nodes/edges) per module, the game-creation voice workflow example, and
  Twin Context Rail mock state. The node-category vocabulary covers
  source, evidence, claim, assumption, unknown, person, organization,
  object, location, time, decision, recommendation, proof-gate, twin,
  project-twin, digital-twin, build-tree, code, code-file, service,
  dependency, component, cad-component, assembly, material, scene,
  character, asset, customer, merchant, audit, audit-event, and
  release-gate. Edges carry a typed `edgeType` from: supports,
  contradicts, depends-on, belongs-to, derived-from, blocks,
  requires-proof, generated-from-voice, reviewed-by-operator,
  attached-to-twin, opens-build-tree. Nothing in this file is loaded from
  a runtime API.
- `app/src/dashboard/evidenceGraphAdapters.ts` — the adapter seam between
  a module's own domain shape and the shared `HolographicGraphModel` the
  canvas renders. `SolomonDashboardContent.tsx` calls these adapter
  functions (not the raw mock data) so a future pass can make any single
  adapter runtime-backed without touching the others or the canvas.
- `app/src/dashboard/components/`:
  - `SolomonOSShell.tsx` — global holographic chrome: left nav, top
    workspace bar, central workspace area, right rail slot, bottom voice
    dock, footer/build strip.
  - `HolographicWorkspace.tsx` — the single reusable rendering substrate
    used by every module (orb presence, graph canvas, module overlay,
    central prompt, extra-panel slot).
  - `HolographicOrb.tsx`, `SolomonLogoMark.tsx` — the Solomon
    orb/lightning presence.
  - `EvidenceGraphCanvas.tsx` — the one shared graph renderer. Node
    rendering is delegated to typed sub-components — `EvidenceNode`,
    `UnknownNode`, `ProofGateNode`, `TwinNode`, `SourceCardNode` — plus
    `RelationshipEdge` for edges, so every module gets the same visual
    language for the same underlying concept instead of one graph system
    per module.
  - `VoiceCommandDock.tsx` — bottom voice/keyboard command dock. No
    auto-execution, no raw-audio-storage claim, no live-STT claim.
  - `TwinContextRail.tsx` — right rail with current Twin, Truth Envelope,
    proof ledger summary, mission context, recent activity, missing
    decisions, readiness gates, and quick tools (all `DEMO_DATA`-labeled
    preview state). Mounted in `SolomonOSShell`'s right rail and also
    directly in Decision Console's rail.
  - `ModuleModeOverlay.tsx`, `ReadinessTruthBadge.tsx`,
    `OperatorEditPanel.tsx`, `GameCreationWorkflowPreview.tsx`.
- Existing dashboard pages in `SolomonDashboardContent.tsx` (Decision,
  Evidence, CodeGen, Fabrication, Titan, History, Settings, plus the
  preview-only Operations/CRM/Merchant surfaces) each mount a
  `HolographicWorkspace` block. **Decision Console's graph is now the
  dominant first content** below the workspace declaration banner — the
  evidence/unknown/claim/relationship wall renders before any status or
  proof content. All pre-existing panels (README-scope command center,
  proof ledger, functional closure panels, Project Twin workspace, Build
  Tree explorer, voice privacy panel, etc.) remain mounted, not removed,
  but the two densest proof/status panels
  (`ReadmeScopeFlagshipCompletionCommandCenter` on Home,
  `PersonalSolomonDecisionConsolePanel` + `NorthStarCompletionStackPanel`
  on Decision Console) are now wrapped in a collapsed
  (`defaultOpen={false}`) `Expander` so they no longer dominate the page
  — this is the "move proof ledger out of center into a collapsible
  panel" requirement.
  - `ProjectTwinWorkspacePanel` carries the `digital-twin-render-stack`
    selector; `BuildTreeExplorerPanel` carries the `build-tree-runtime-board`
    selector — both selectors are wired onto the existing panels rather
    than rebuilt, since those panels already render the required
    lifecycle/requirement/Build Tree content.
  - Operations preview (`operations-holographic-workspace`) is mounted on
    the existing "Mission Files" page, reachable from the left nav's
    "Operations / Manage & Scale" entry. CRM and Merchant Operations
    previews (`crm-holographic-workspace`, `merchant-holographic-workspace`)
    are mounted inside a collapsed "Domain adapters (preview-only)"
    section on Settings, since neither has a first-class route yet.
- `App.tsx` mounts `SolomonOSShell` as a full-screen mock view (open by
  default, dismissible, reopenable via a floating "⚡ Holographic View"
  button) wrapping the existing `SolomonDashboardContent` so the
  holographic chrome and the existing dashboard panels are both reachable
  from a running app.
- CSS: `app/src/styles.css` gained a new `--solomon-*` variable set and a
  `solomon-os-shell` / `solomon-holographic-*` class family, additive to
  the existing design system (no existing class or variable was renamed
  or removed). Edge styling now varies by `edgeType` (dashed red for
  contradicts/blocks, dashed gold for requires-proof, etc.) and node
  color coverage was extended to the full node-category vocabulary.

## Truth boundaries preserved in this pass

- No claim that a final game, movie, or other creative artifact exists.
- No claim that protected expression (e.g. a specific existing game) is
  cloned; the game-creation workflow preview inspires at the
  mechanics/system/genre level only.
- No claim of deployed software, CAD/render/manufacturing readiness, or
  connector writes.
- No claim of autonomous execution; the voice dock explicitly states
  "Voice commands the workspace. Governance controls execution." and has
  no working STT/auto-submit wiring.
- No hardcoded "all systems operational" or "all connected apps green"
  copy — the left nav status line and connector graph nodes explicitly
  require runtime proof before changing state, and `ReadinessTruthBadge`
  defaults to `PREVIEW_ONLY`.
- Demo/mock data is labeled `DEMO_DATA` / `PREVIEW_ONLY` throughout
  `holographicMockData.ts` and is never presented as runtime proof.
- CRM preview does not claim fake customer memory — the mock graph labels
  its conversation-note node `unverified` and shows a missing-follow-up
  unknown node.
- Merchant Operations preview keeps Clover apply disabled and labels the
  diff node a proposal; Google evidence is shown as supporting context
  only, not as something that can validate Clover state by itself.

## What to correct live

This pass is meant to be launched locally and corrected by the operator.
Known areas expected to need live correction:

- Exact graph layout/positions are hand-authored percentages, not a real
  force-directed layout.
- The `SolomonOSShell` full-screen mock view is mounted as a toggleable
  overlay above the existing `SolomonDashboardFoundation` shell rather
  than replacing it, to avoid touching existing routing/tests. A future
  pass could make it a first-class route.
- Node/edge counts per module are illustrative, not derived from live
  Project Twin state.

## Next phase

Wire `HolographicWorkspace` graphs to real Project Twin / evidence data
once the corresponding backend read APIs exist, replacing
`holographicMockData.ts` module-by-module while keeping the same
component contracts and selectors.
