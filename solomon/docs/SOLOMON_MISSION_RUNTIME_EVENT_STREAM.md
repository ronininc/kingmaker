# Solomon Mission Runtime Event Stream

The mission runtime event stream powers the clean idle → voice command → transcript review → mission routing → node activation → narrated Digital Twin workspace flow. Solomon is a Jarvis-style voice operated invention and decision runtime, not a static dashboard.

## Clean idle state
In clean idle, no active nodes are visible, tools stay hidden, and Solomon asks: “What are we building, deciding, or investigating?” The only visible control should be the voice command dock with typed input as fallback.

## Tools hidden until active
Nodes are tools. They remain parsed and put away until queued or active for a mission. Active nodes produce visual state for the Digital Twin workspace and a spoken narration event explaining what Solomon is doing and why.

## Voice-first command loop
Voice command → transcript review → intent classification → node selection → native retrieval / Project Twin / Digital Twin creation → visual state render → spoken narration → proof gates → operator confirmation. Chat input must route through the same runtime and never become separate chatbot logic.

## Native internet and evidence rendering
Native internet uses the machine network, not provider tokens. Solomon must retrieve live sources, create source render captures, attach EvidencePackets, highlight exact evidence regions, disclose retrieval failures, and reduce confidence when evidence is missing. No hidden internet is allowed. This pass exposes an operator-confirmed native evidence fetch endpoint using the machine network with SSRF/local-network guards, and an operator-confirmed screenshot capture endpoint backed by the existing local browser capture adapter; it returns CAPTURED, FAILED, UNSUPPORTED, or NOT_CAPTURED metadata instead of fabricating browser proof.

## Mission events
Mission events include voice_command_received, transcript_review_required, intent_classified, node_selected, native_retrieval_started, source_attached, source_render_capture_created, evidence_packet_created, evidence_region_highlighted, spoken_narration_started, spoken_narration_completed, project_twin_created, digital_twin_created, build_tree_created, node_activated, visual_state_updated, terminal_command_proposed, connector_write_proposed, deployment approval, explanation, hardware degradation, and audit events.

## Visual state events and Digital Twin workspaces
Visual state types include clean_idle, voice_command_dock, transcript_review_panel, evidence_wall, source_render_capture, evidence_card_stack, highlighted_evidence_region, app_twin_preview, build_tree_progress, codegen_live_build, game_engine_workspace, titan_scene_preview, cad_digital_twin_workspace, fabrication_design_preview, prediction_graph, proof_gate, permission_gate, os_orchestration_panel, hardware_degradation_panel, deployment_status, narration_panel, and explanation_panel.

## Web app mission
The web app mission activates Decision Console, Voice Runtime, Native Internet Retrieval, Evidence Engine, Project Twin, Build Tree, CodeGen, Tests, Terminal permission gate, Deployment permission gate, and Audit. Code is a proposal until tests/proofs pass; terminal and deployment require explicit operator permission.

## Investment mission
The investment mission activates Decision Console, Voice Runtime, Native Internet Retrieval, Evidence Engine, Prediction Graph, Truth Envelope, and Audit. Solomon teaches risk and change-mind conditions. No financial action is taken.

## Titan game/media mission
The Titan mission renders a Game/Creative Twin, game-engine-style workspace, scene preview, mechanics Build Tree, simulated glitch/failure, refactor proposal, and fixed retry preview. There is no final game claim, no protected-expression cloning, and no render complete claim without artifact.

## Fabrication design mission
The fabrication mission renders a CAD-style Digital Twin, stress preview, simulated failure, design refactor, and improved preview. Without equipment, Solomon plans and validates electronically only. There is no manufacturing readiness claim without proof.

## OS orchestration and connectors
Solomon may propose terminal commands, Gmail/Google actions, SMS/iMessage actions, connector writes, deployments, and device operations only as permission-gated proposals. This pass wires a real allowlisted terminal execution endpoint for operator-confirmed local diagnostics (`node-version`, `git-version`, `npm-version`) using direct process execution without shell expansion. SMS, email, iMessage, arbitrary OS control, and connector writes remain CONFIG_HELD until credentials, permissions, and audited apply adapters exist.

## Hardware degradation
Solomon must assess hardware capability and degrade cleanly: FULL_LOCAL_RUNTIME, LOCAL_LIGHT_RUNTIME, HYBRID_PROVIDER_ASSISTED, TEXT_ONLY_FALLBACK, PLANNING_ONLY, CONFIG_HELD, or BLOCKED. It must naturally match the greatest number of safe tasks the device can complete without fabricating capability.

## Execution proof gates
Execution requires proof and operator confirmation. The event stream API is read-only and performs no auto-execution, provider call, hidden internet call, connector write, shell execution, manufacturing action, render completion claim, or deployment write.


## Live mission sessions
This pass adds governed mission sessions with an event log, narration queue, restore endpoint, append-event endpoint, and server-sent event snapshot stream. Sessions remain in runtime memory and do not execute connector writes or arbitrary OS actions by themselves.

## Bounded completion: Digital Twin object and EvidencePacket spine

Solomon is digital-twin-first: every source, file, article, PDF, spreadsheet, CRM row, email, code file, or document used by a mission must become a renderable Digital Twin object before it can support a conclusion. The runtime exposes this through `/api/mission-runtime-events/digital-twin-object`, which returns a renderable object, provenance, missing information, and highlightable evidence anchors.

Sources are observations, not truth. `/api/mission-runtime-events/evidence-packet/synthesize` builds an EvidencePacket-shaped conclusion from supplied observations, supporting evidence, conflicting evidence, assumptions, missing information, confidence, retrieval status, source traceability, related Digital Twin objects, highlighted evidence anchors, recommended actions, and repair/capacity decisions. If evidence is missing or retrieval fails, the packet records the gap and reduces confidence instead of silently succeeding.

Before Solomon recommends work, outreach, repairs, automation, implementation, deployment, or connector actions, `/api/mission-runtime-events/capacity/enforce` checks owner, blockers, resources, feasible alternatives, and returns proceed/defer/reroute/refuse. This keeps the Jarvis-style voice runtime from becoming unsupported automation.

## First production vertical slice: research question mission

`/api/mission-runtime-events/research-question` begins the real voice-to-evidence loop. A confirmed operator command can supply source text or candidate URLs; Solomon normalizes each observation into a Digital Twin object, creates an EvidencePacket, records retrieval attempts, returns a retry/fallback plan for failures, creates a mission session, queues spoken narration, and returns workspace visual states for an evidence wall, source card stack, highlighted evidence regions, and narration. This is still bounded: it does not silently search hidden sources, does not treat a single source as truth, and does not execute downstream actions.

## Native search candidate discovery slice

Solomon now has a bounded native search candidate discovery adapter at `/api/mission-runtime-events/native-search-candidates`. It uses this machine's network connection to request search-result candidates without provider tokens, returns candidate source URLs/snippets as observations, and marks failures with retry plans instead of silently dropping them.

Candidate discovery is not a final answer. Each candidate must still become a renderable Digital Twin object, be fetched or supplied, produce highlightable evidence anchors, and participate in an EvidencePacket before Solomon narrates a conclusion. If native search fails or returns no candidates, the workspace must show `retryPlan.required: true` and ask for alternate queries or operator-supplied sources.

## Voice runtime reliability slice

Solomon now exposes a voice/typed command reliability path under `/api/mission-runtime-events/voice/*`. Voice ingestion creates the same mission session shape as typed fallback, records a transcript review state, queues narration, and refuses to route the mission until the operator reviews the transcript. Chat input is not separate chatbot logic; it enters the same transcript-review and Decision Console routing path.

The voice runtime records interruption/barge-in events without losing the workspace state. STT/TTS recovery records degraded voice status, keeps typed fallback available, and preserves the dashboard/evidence state so Solomon can continue the same mission after audio failure.

## Evidence graph integrity slice

`/api/mission-runtime-events/evidence-graph/build` turns an EvidencePacket and its related Digital Twin objects into a renderable graph: a synthesized claim root, observation nodes for sources, missing-information nodes, assumption nodes, support/contradiction edges, and confidence blockers. The graph stays collapsed until requested so the UI remains clean, but every narrated recommendation can reveal where it came from.

The graph explicitly keeps source observations separate from conclusions. Missing information blocks confidence, conflicting evidence creates contradiction edges, and unsupported claims are marked rejected instead of being narrated as advice.
