# Claude Boot Prompt — Solomon Voice/Render Failure

You are resuming work on Solomon in `/Users/robbiebrown/Projects/TSS`.

Do not begin by changing code. First reconstruct the latest failure as one causal graph and prove the root cause across the entire loop. Do not stop at the first broken node. Once the cause is evidence-backed, implement the smallest architectural repair, add regression coverage, rebuild the private macOS runtime, and verify the real supervised voice interaction.

## Product north star

Solomon is a general-purpose, voice-directed response runtime, not primarily a business operating system. Operator speech becomes governed intent; Solomon assembles local, uploaded, sensory, knowledge-base, and internet evidence; proposes the path; obtains authorization where an action requires it; and uses CodeGen plus the engine stack to create, test, render, simulate, and execute. Titan coordinates manipulatable visuals. Blender, Godot, fabrication, CodeGen, investigative/knowledge tools, and task-selected model adapters contribute capabilities when their work is useful; do not run heavyweight engines merely to claim participation. Every output must return evidence and state to the runtime loop.

The interaction contract is voice-first and human-controlled. While online evidence is being acquired, the visible state should be green. When a live visual surface is being produced, Titan should be visibly purple. The report must be a real, manipulatable surface. Spoken follow-ups must operate on that surface, and a spoken dismissal must remove it. Never narrate a supposedly visible result before the authoritative UI proves that the required surface actually mounted.

## Current checkout and runtime

- Repository: `/Users/robbiebrown/Projects/TSS`
- Starting commit observed on 2026-07-28: `638cdd8` (`repair private mac runtime packaging`)
- Latest evidence log: `~/Library/Application Support/solomon-desktop/voice-debug.log`
- Relevant server/runtime log: inspect the current Solomon application-support logs rather than relying on this handoff alone.
- This is a private program for the operator and a select group. Apple signing/notarization is not a completion requirement.

Before edits, run `git status --short`, preserve all user changes, and read any repository instructions. Never reset or discard unrelated work.

## Latest observed incident

Treat these as nodes in one failed interaction, not separate bugs.

### Turn one succeeded

- Wake, capture, transcription, and transcript review completed.
- Governed packet arrived with `renderCommits=1`, `narrationCues=1`.
- Renderer reported:
  - packet `grp:runtime_trace_ms5bj9c4_ww7nzy`
  - `mountedSourceCount=2`
  - `supportingPassageCount=2`
  - `evidenceNodes=3`
- Runtime received one visible render acknowledgement from `electron-react-evidence-stage`.
- It then narrated `2 + 2 = 4.` and entered the hot window.

### Hot-window follow-up failed

- Follow-up speech was accepted and transcribed (`transcript length 18`).
- `/api/conversation/turn` began around `2026-07-29T00:00:30.279Z`.
- Governed packet arrived at log timestamp `1785283266047` with `renderCommits=2`, `narrationCues=2`.
- Evidence became ready and the orchestrator entered `WAITING_FOR_RENDER_COMMIT`.
- Supporting server calls did run:
  - `POST /api/guardrails/verify-spoken`
  - `POST /api/grounded-godot/render`
  - `POST /api/spatial/dimos/observation`
  - `GET /api/spatial/environment/evidence-showroom-c687fdfc`
- No corresponding renderer-side `evidence_display_committed` event was logged for the second packet.
- At `1785283271265`, the turn failed with `display_commit_timeout`, then entered `DEGRADED` with `render_commit_failed`.

This evidence rules out a generic wake-word failure, generic STT failure, missing governed packet, missing evidence generation, and a simple Godot HTTP failure for this incident. The broken seam is between the answer-ready/render contract and authoritative visible-surface acknowledgement during a consecutive hot-window turn.

## High-probability mechanism to prove or disprove

In `app/src/App.tsx`, the `solomon:voice:answer-ready` subscriber updates React state, opens the evidence surface, and then performs exactly one acknowledgement attempt after two `requestAnimationFrame` callbacks. It queries the DOM and silently returns if the stage, cards, visible supporting passages, weather surface, or map surface is not ready at that instant. There is no bounded retry, layout/commit observer, explicit child mount receipt, or diagnostic reason emitted by those early returns.

That race is consistent with the first packet succeeding and the consecutive packet timing out while React replaces an already-mounted evidence surface. However, do not assume it is the only cause. Prove whether the second packet had a new/duplicate decision key, whether `openEvidenceSurfaceOnce` suppressed a needed transition, whether `displayView` remained `sources`, whether the rendered DOM still represented the first packet when checked, and whether multiple `renderPlan` commits require distinct UI acknowledgements that the current packet-level receipt collapses.

## Files and seams to inspect first

- `app/src/App.tsx`
  - `openEvidenceSurfaceOnce`
  - the `subscribeToAnswerReady` effect
  - the double-`requestAnimationFrame` DOM acknowledgement
- `app/src/dashboard/components/DecisionConsoleOrbAnswer.tsx`
- `app/src/dashboard/components/EvidenceStage.tsx`
- `app/src/dashboard/decisionAnswerStore.ts`
- `desktop/preload.mjs`
  - `confirmEvidenceDisplay`
- `desktop/main.mjs`
  - `recordEvidenceDisplayCommit`
  - `awaitEvidenceDisplayCommit`
  - pending/recent receipt maps
- `desktop/packaged-speech-live-runners.mjs`
  - answer-ready emission
  - `requiredSurfaceByPacket`
  - `render.commit`
- `desktop/packaged-speech-orchestrator.mjs`
  - render-before-speak gate and cue/commit correlation
- Existing voice, weather graph, spoken rail, heavy-field, render, and evidence tests.

## Required graph

```text
operator speech
  -> canonical audio/STT
  -> governed conversation
  -> evidence + truth envelope
  -> render plan (one or many commit IDs)
  -> required engine render work
  -> React state for the same packet
  -> authoritative surface mounts the required objects
  -> visible receipt correlated to packet ID + every required commit ID
  -> orchestrator validates the complete receipt set
  -> narration cues whose commit dependencies are satisfied
  -> hot-window follow-up or spoken dismissal
  -> updated/dismissed surface state
  -> audit/learning receipt
```

Every arrow must be observable. A server-generated render acknowledgement is not proof that the operator can see the result. A DOM receipt for stale packet content is not proof either.

## Repair constraints

- Do not fix this primarily by increasing the five-second timeout.
- Do not synthesize or fake renderer acknowledgements.
- Do not remove the render-before-speak fail-closed invariant.
- Do not special-case individual questions, words, weather, maps, or arithmetic.
- Do not weaken evidence requirements to make the test pass.
- Do not create another detached surface or parallel voice loop.
- Keep one canonical microphone stream, one governed conversation path, one authoritative visible surface, and one narration path.
- A receipt must be tied to the actual packet and required commit IDs. Reject stale, partial, duplicate, or cross-packet receipts with explicit diagnostics.
- Prefer an explicit component mount/layout receipt or bounded packet-aware observation over timing guesses.
- If the contract contains multiple render commits, define and enforce whether all commits require distinct visible receipts or one atomic receipt containing the complete validated commit-ID set. Server and UI semantics must agree.
- Preserve local-first privacy, tenant isolation, authorization gates for consequential connector writes, and surveillance data controls.

## Tests that must exist

At minimum, add deterministic coverage for:

1. A first voice turn with one render commit succeeds.
2. A hot-window follow-up replaces the visible evidence and succeeds without reopening or stale acknowledgement.
3. A packet with two render commits cannot proceed on an acknowledgement containing only one commit ID.
4. A complete multi-commit visible receipt releases only the narration cues whose dependencies are satisfied.
5. A stale receipt for the previous packet is rejected.
6. A delayed React mount is observed within a bounded window and acknowledged when genuinely visible.
7. A surface that never mounts still fails closed with a precise diagnostic.
8. Weather and live-map surfaces retain their stronger structural checks.
9. Spoken manipulation targets the active report; spoken “done”, “dismiss”, or “close the report” removes it and restores the orb.
10. Two consecutive real supervised microphone turns pass in the packaged app.

Test the causal loop, not just isolated helper functions. Include packet IDs and commit IDs in failure telemetry so another incident can be diagnosed without guessing.

## Completion procedure

1. Produce an evidence-backed root-cause statement distinguishing proven cause, contributing conditions, and ruled-out nodes.
2. Show the before/after event graph.
3. Implement the repair with minimal, coherent changes.
4. Run targeted tests, then the relevant broader suites.
5. Rebuild the private macOS application using the repository’s canonical packaging process.
6. Launch it for supervised testing and inspect the live logs during at least two consecutive voice turns.
7. Do not call the task complete if only a synthetic test passes.
8. Report any remaining hardware-only check honestly.
9. Commit only the intentional repair and tests after they pass; do not include unrelated user work.

Work in graph + loop style until the interaction is genuinely complete:

```text
observe -> correlate -> hypothesize -> falsify -> repair -> test -> package -> live proof -> feed result back
   ^                                                                                              |
   +----------------------------------------------------------------------------------------------+
```

