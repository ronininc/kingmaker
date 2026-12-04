# Solomon / TSS

System requirements (macOS, Linux, Windows, Node, disk, permissions, lean 8 GB profile, test matrix): [docs/SYSTEM-REQUIREMENTS.md](docs/SYSTEM-REQUIREMENTS.md)

## Install Solomon

> **Repository status:** private. These instructions are intentionally ready for a possible future open-source release, but this change does not make the repository or its artifacts public.

### Desktop installer

Open the private [Releases page](https://github.com/ronininc/TSS/releases/latest) and choose the artifact for the target operating system. If there is no matching artifact, use the source install below. Do not treat the Releases link as proof that a signed artifact exists: Apple notarization, a signed/notarized public DMG, Windows distribution, public-package personalization sanitization, and physical hardware acceptance remain release gates.

### Source install

Requirements: Git, Node.js 22.13+ (24 LTS recommended), and an authenticated GitHub account with access to this private repository.

```bash
git clone https://github.com/ronininc/TSS.git
cd TSS
./install.sh
npm run desktop:run
```

The detailed platform setup, troubleshooting, and alternate Ollama path are in **[SETUP.md](SETUP.md)**.

### Paste this into Claude, Codex, or another local coding agent

For a new computer—including Yordi's laptop—use the complete copy-paste prompt in
**[docs/AGENT_FRESH_DEVICE_INSTALL_PROMPT.md](docs/AGENT_FRESH_DEVICE_INSTALL_PROMPT.md)**. It covers the full
device-adaptive installation, protected vault choice, provider configuration, CRM-agnostic docking,
CLI-Anything, physical voice validation, restart persistence, and the final evidence report.

The prompt below is the shorter fallback. The linked fresh-device prompt is authoritative for a new laptop. Run the agent from the parent directory where you want the private `TSS` checkout. The agent must have terminal access, network access, and access to this private GitHub repository.

```text
Install Solomon completely on this device from the private repository https://github.com/ronininc/TSS.git.

Rules:
1. Inspect the operating system, CPU architecture, RAM, available disk, Node, Git, Xcode command-line tools where applicable, Homebrew where applicable, Ollama, and any existing Solomon installation. Report blockers before making changes. Never delete or overwrite an existing Solomon profile, vault, knowledge corpus, or credential store.
2. Require at least the free space documented in SETUP.md. If the device does not meet it, stop honestly and name the required space. Do not bypass the disk gate and do not delete user files to make room.
3. Clone the repository if it is absent. If it already exists, confirm it is the intended ronininc/TSS checkout, preserve local changes, fetch safely, and use the current approved main branch. Do not make the repository public.
4. Read README.md, SETUP.md, docs/SOLOMON_KEYS_TO_SET.md, and AGENTS.md before running installation commands.
5. On macOS or Linux run ./install.sh --full and let its RAM tiers select device-appropriate models and capability bundles. On Windows follow SETUP.md exactly; do not attempt to run install.sh through Git Bash.
6. Let the official installer perform dependency installation, npm ci, builds, model selection, embeddings, browser runtime, and supported voice provisioning. Do not replace official scripts with improvised commands unless a documented installer step fails, and explain any repair.
7. Never request that I paste a secret into chat, source code, a shell-history command, or a Git file. Open the official provider page when a credential is needed and direct me to paste it only into Solomon Settings → Providers or Connectors. Do not invent credentials. Local-only operation must remain available without optional provider keys.
8. Run `npm run desktop:run:preflight`. Launch with `./solomon` or `npm run desktop:run` only after preflight is acceptable. Verify `/api/health`, the Machine evidence board, the local model, typed response, session persistence, upload catalog, and the credential-vault boundary. On a supported voice device, verify wake, transcription, response, spoken output, mute, and barge-in with operator observation; never mark physical audio PASS without that observation.
9. Run the relevant focused proofs instead of the flaky aggregate suite: npm run test:engine-installation, npm run solomon:engine-tandem-concert-proof, npm run solomon:flagship-functional-closure-proof, npm run solomon:chained-e2e-proof, and npm run solomon:smoke:packaged when a current package exists. A SKIP is not a PASS.
10. Finish with an evidence report containing the exact commit, commands, PASS/FAIL/SKIP results, installed capability packs, model/runtime versions, remaining account/permission/hardware steps, and exact next command. Say READY only when the official installer does; otherwise say NOT READY or BLOCKED and why.
```

### Add capability packs

Install only the packs the target machine needs:

```bash
# Required local foundation: voice/browser runtimes, local services and models
npm run solomon:bootstrap-foundation

# Optional research, document, media and operator tools
npm run solomon:bootstrap-northstar-tools

# Optional private knowledge corpus preparation
npm run solomon:bootstrap-corpus

# Optional Blender/Godot/fabrication runtime
npm run solomon:bootstrap-fabrication-runtime
```

### Configure credentials safely

The full provider-by-provider inventory and official key locations are in **[docs/SOLOMON_KEYS_TO_SET.md](docs/SOLOMON_KEYS_TO_SET.md)**. Create the smallest-scope key at the provider, then paste it only into Solomon → Settings → Providers or Connectors. Do not paste provider secrets into the Ronin CRM, an issue, a commit, or this README.

To dock Ronin CRM, launch Solomon and say **“connect my CRM”**. Issue the 90-day Solomon token in Ronin CRM → Connections → Solomon & Kingmaker, copy it, return to Solomon, and say **“got it.”** Solomon seals the value in its local encrypted credential vault and clears the clipboard. Other CRMs connect through the same generic scoped MCP connector contract; Ronin is one implementation, not a hard-coded boundary.

Before calling an installation release-ready, run the focused readiness and installed-product proofs documented in [RELEASE_AUDIT.md](RELEASE_AUDIT.md). Live internet receipts, production recovery, physical multi-node/hardware acceptance, the remaining legacy storage/tenant hardening, provider-vault convergence, and public signing/distribution must stay visibly deferred until they pass in their real environment.

Solomon is Ronin Inc's sovereign, local-first operating system for turning human intent into understood context, selectable paths, generated tools, manipulatable visual experiences, audited execution, and learned outcomes.

Business operations are the first launch use case, not the boundary of the system.

## What Solomon Is

Solomon is a response runtime and continuously updated graph. Voice, typed input, uploaded material, local knowledge, task-relevant camera/audio context, and governed internet research enter one loop:

```text
operator intent
  -> evidence and context assembly
  -> governance and threat containment
  -> path recommendations and operator choice
  -> CodeGen construction
  -> Titan-stack testing and rendering
  -> task-shaped live evidence
  -> audited execution
  -> Twin and knowledge feedback
  -> next operator intent
```

The Digital Twin is the reality/project model inside that loop. It is not Solomon's sole purpose and it is not limited to merchants.

## August 2 Flagship Closure

The source tree is evaluated by `npm run solomon:declared-proof-matrix`. The latest exhaustive run on 2026-08-01 inventoried every root/server `solomon:*` and `test:*` command plus the full `launch:test` aggregate:

```text
DECLARED COMMANDS: 389
PASS: 337
FAIL: 0
DEFERRED: 52
```

`DEFERRED` is not a pass. The deferred lanes require an authorized packaged-app launch, physical microphone/operator interaction, live credentials or services, a production recovery target, Windows packaging/signing, a release artifact, or deployment authority. See `RELEASE_AUDIT.md` for the exact current ledger.

Automated voice routing, the installed local voice sidecar, and the private macOS packaged-runtime smoke are proven. The package completed first-run setup, upload-informed reasoning, governed online evidence, CodeGen `TESTED` output, node-pack containment, fabrication entry, logout, and workspace recovery. Physical microphone wake/conversation/barge-in remains a separate operator-hardware proof.

## Digital Twin Engine

The Digital Twin Engine maps a conversation and its evidence into people, organizations, projects, environments, assets, machines, time-based state, causal relationships, scenarios, projections, and uncertainty.

The engine is responsible for:

- entity and relationship resolution
- lifecycle management for the selected Twin or scenario
- evidence, screenshot, and research attachment
- activity timeline recording
- persistence and restore without re-running research
- projection, simulation, and exportable audit summaries

## Project And Merchant Capabilities

The Project Twin is the first production capability package. Merchant and operations behavior is another capability package rather than Solomon's core identity.

It supports:

- create
- save
- restore
- update lifecycle
- attach evidence
- attach screenshot metadata
- attach Build Tree
- attach requirements
- attach artifacts
- record activity timeline
- export summary

## Task-Shaped Live Evidence

Evidence is a live, task-shaped workspace, not a diagnostic card grid. Maps render as maps, websites as live/captured pages, video as playable media, and build or simulation work as manipulatable scenes. On constrained devices Solomon shows the focused surface and swaps it by voice; larger devices may show multiple live evidence squares. Evidence remains attached to its Twin and audit record, with truthful capture state:

- CAPTURED when a real screenshot exists
- NOT_CAPTURED when none was captured
- FAILED or UNSUPPORTED when the capture path was blocked or not available

## CodeGen And Titan Stack

CodeGen is the universal builder. It generates code and reproducible bundles regardless of project type, sends them through governed sandboxing, and gives the relevant engines a testable artifact rather than treating code as a separate product lane.

The Titan stack coordinates manipulatable visual and media output through Titan, Blender, Godot, sovereign video adapters, and supporting spatial/render engines. OpenAleph provides investigative/entity analysis to the wider Solomon stack. Engine observations return to the response runtime as options, corrections, and tested evidence for the operator.

## Conversational Interface

Conversation is the primary control surface. Solomon must preserve wake, listening, processing, evidence, engine, and speaking state; expose the active engines truthfully; accept voice selection and barge-in; and retain learned communication preferences without silently treating background media as task context.

## Authority And Security

Solomon may understand, recommend, sandbox, render, and prepare work without pretending an external mutation occurred. Downloads and uploads enter containment before ingestion; risky capability installation presents pros/cons and requires operator authority; connector writes, releases, and deployments require the authority appropriate to their real consequence. Evidence, authorization, and execution receipts remain distinct graph nodes in one causal process.

## Release Safety Rules

- No fake PASS is claimed.
- No package, hardware, connector, release, or deployment PASS is claimed unless proven in its real environment.
- Automated voice and physical packaged voice are reported separately.
- A source-tree proof never substitutes for an operator/hardware/production proof.
- Research and governance stay attached to the Twin rather than being re-run on restore.

## Current Status

```text
STATUS: SOURCE-TREE FLAGSHIP CLOSURE — ZERO KNOWN PROOF FAILURES
PRIVATE PACKAGED RUNTIME: PASS
PHYSICAL VOICE ACCEPTANCE: DEFERRED / FINAL OPERATOR TEST REQUIRED
PUBLIC RELEASE: HOLD
TARGET: AUGUST 2 CONTROLLED VALIDATION BUILD
ARCHITECTURE: LOCAL-FIRST / GOVERNED ONLINE
```

The source-level runtime, app, desktop assets, local CodeGen path, `launch:test` aggregate, and focused private macOS package proof are green. The historical exhaustive matrix remains 337 PASS / 0 FAIL / 52 DEFERRED because it was not rewritten after the focused package pass. Physical microphone, live connector credentials, production recovery, Windows distribution, and public deployment remain separate proofs. Production `ronininc.org` serves the Ronin Inc marketing site (ronininc/ronininc-crm), verified read-only: resolves 200 on apex and www, Kingmaker download live. The Solomon validated-artifact site is retired; this repo no longer deploys ronininc.org.

## Core Principles

- Deterministic first
- Fail closed on missing proof
- Audit-backed execution
- Local-first architecture
- Governed internet usage
- Truth Envelopes on advice
- Explicit confirmation for risky workflows
- No fake completion
- No silent fallback
- Proof before release

## Current Capabilities

### Decision Console

Structured governed reasoning with:

- confidence
- risks
- assumptions
- unknowns
- required proof
- uploaded context disclosure
- internet disclosure
- audit trace
- change-mind clause

### Voice And Typed Input

Voice and typed input share governed submit paths.

- Voice transcript is editable before submit.
- Voice does not auto-execute.
- Risky workflows require confirmation.
- TTS may speak a response, but governance metadata remains visible.

### Uploaded Context

Uploaded business context is cataloged and disclosed honestly. If extraction is incomplete, Solomon must say so instead of pretending full understanding.

### CodeGen

CodeGen can create governed local artifacts and expose:

- requirements
- validation checks
- proof manifest paths
- missing requirements
- Project Twin state
- Build Tree state

Generated artifacts are local scaffolds unless validation proves more.

### Fabrication

Fabrication is planning-only unless verified proof exists.

Solomon must not claim:

- CAD readiness
- measured render accuracy
- manufacturing readiness
- physical fabrication readiness
- video or visualization adapter execution

### Project Twins And Build Trees

CodeGen and Fabrication persist deterministic local Project Twin snapshots with:

- progress state
- dependency map
- missing requirements
- Build Tree nodes
- audit linkage
- platform-neutral visual placeholders
- adapter-ready metadata

Visual placeholders are not CAD, rendering, video, deployment, or manufacturing proof.

### Public Website

The existing Cloudflare Pages release artifact is generated by:

```bash
npm run solomon:release:cloudflare
npm run solomon:release:cloudflare:validate
```

The generated site is a Ronin Inc. public presence with Home, Mission, Projects, Roadmap, Public Notices, Documentation, and Downloads. It is checksum-only and must not include installer payloads inside the Pages zip.

### Governed Tool Capability Routes

Five governed capability surfaces are wired into the runtime as HTTP routes (`server/src/index.ts`). Each is a governance surface only. Analysis is draft-only. Every write, render, or capture fails closed. None carries execution authority.

- `/api/paid-media-audit` (Claude Ads) — draft-only paid-media audit inside a Truth Envelope; only VERIFIED metrics become evidence, the rest stay unknowns. `/plan-write` only PLANS an ad-account change (`allowed:false`, `executed:false`) behind CORPORATE approval and a connector-write grant.
- `/api/trading` (Trading / Finance vertical) — draft-only market analysis; a backtest is an explicit SIMULATION, never reality or execution; `/plan-order` is planning-only with autonomous trading always blocked, and guaranteed-return framing is refused.
- `/api/hyperframes` (video adapter) — governed contract, toolchain doctor, and validation. A render is BLOCKED without a wired executor and every produced artifact is verified independently. No video is generated.
- `/api/open-gen` (image adapter) — governed contract, doctor, and lane classification. A local render fails closed without a wired executor; a cloud model is held at CONFIG-HOLD and is never silently called. No image is generated.
- `/api/opentoonz` (game-art animation engine) — read-only contract + install doctor (filesystem only). Production runs through the governed turn: "make me an animated pixel sprite of a knight walking, 12 frames" renders a real OpenToonz scene headless (tcomposer, heavy-slot admitted) into PNG frames + sprite sheet + JSON + GIF/MP4. Listing/selling the art is a proposal only — no marketplace connector, no outbound call. OpenToonz is BSD-3-Clause and is invoked as an installed program, never vendored.
- `/api/camofox` (browser capture / evidence) — a capture fails closed unless the operator approved it and the target is a public URL. It bypasses no third-party security and never fabricates a capture.

These routes uphold the boundary in Explicit Non-Capabilities rather than crossing it: no video or image model is executed, no trade is placed, and no autonomous action is taken. Route behavior is proven by `npm run test:solomon-tools-routes` (20/20, HTTP layer) over the five runtime capability proofs.

## Explicit Non-Capabilities

Do not implement or claim:

- Titan runtime
- entertainment console
- movie generation
- game generation engine
- book generation engine
- video model adapters
- Kling, Runway, Veo, or Luma adapters
- real CAD engine
- real render engine
- manufacturing-ready output
- autonomous execution
- voice auto-execution
- public SaaS readiness
- hidden internet calls
- fake memory
- fake deployment

Titan may be referenced only as a future separate node doctrine.

## Important Commands

Install + build (full guide: [SETUP.md](SETUP.md)):

```bash
npm run setup          # npm ci + build:all (server + app + desktop) + local models + embeddings + browser
npm run desktop:run    # launch the desktop app
```

Build only (after dependencies are installed):

```bash
npm run build:all      # build:server + build:app + build:desktop — desktop:run needs all three
```

Core release proofs. `solomon:readiness` is the **public-release gate**. On a fresh clone it is expected to
exit non-zero with `RELEASE_GATE_HOLD` until the supervised proofs have been generated (see
[docs/onbox/SUPERVISED_SESSION.md](docs/onbox/SUPERVISED_SESSION.md)). For a local check use
`npm run solomon:readiness:controlled-validation`. `package:test` packages **the host OS**
(macOS, Windows or Linux) and smoke-tests it; `package:linux` builds the AppImage + deb:

```bash
npm run solomon:readiness
npm run solomon:voice-governance-proof
npm run package:test
npm run solomon:validate:clean-install
npm run solomon:deployment-runtime-proof
npm run solomon:data-leakage-proof
npm run solomon:ui-visual-qa
```

Additional focused proofs:

```bash
npm --prefix server run test:codegen
npm --prefix server run test:fabrication
npm --prefix server run test:node-system
npm run solomon:audit-integrity-proof
npm run solomon:primary-constant-audit
npm run solomon:loopback-exposure-proof
```

Governed tool capability proofs (runtime + HTTP routes):

```bash
npm run test:claude-ads-merchant-audit
npm run test:trading-vertical
npm run test:hyperframes-video-adapter
npm run test:open-gen-image-adapter
npm run test:camofox-browser-adapter
npm run test:solomon-tools-routes
```

Run real internet proofs only when explicitly operator-approved:

```bash
npm run solomon:validate:internet-proof
npm run solomon:internet-proof
npm run solomon:live-internet-validation
```

## Current Known Blockers

```text
- External Provider Reasoning is CONFIG HOLD until provider keys/unlock are configured
- production ronininc.org serves the Ronin Inc marketing site (ronininc/ronininc-crm): resolves 200, Kingmaker download live via the kingmaker-updates worker. The Solomon validated-artifact ("Cloudflare zip") site is retired, not deployed there.
- unsigned Windows/macOS release proof incomplete (no local Solomon.app artifact yet; mac-artifact-proof requires a packaging run)
- public SaaS boundary/payment/entitlement automation unproven
- true CAD/render/manufacturing engines missing
- long-duration soak testing incomplete
- D1 governance hardening not fully finalized (tenant-default fallbacks now centralized through LOCAL_PRIMARY_TENANT and audit-clean; broader D1 hardening remains)
- native voice is PROVEN_DETERMINISTIC (governed pipeline + TTS closure + 20/20 voice governance), but PROVEN_LOCAL still requires the manual live-microphone hardware QA (11-item checklist) on real hardware
```

## Repository Rules

Do not commit generated artifacts:

```text
node_modules/
dist/
build/
desktop/dist/
desktop/build/
.test-runtime/
runtime/
data/
db/
*.db
*.sqlite
*.env
*.log
installer outputs
release zip files
release metadata
```

## Release Documentation

Primary release documents:

```text
RELEASE_READINESS_REPORT.md
RELEASE_CANDIDATE_CHECKLIST.md
RELEASE_NOTES.md
README-CUSTOMER.md
SECURITY_TRUST_BOUNDARIES.md
```

## Final Principle

Solomon must never claim:

- online when offline
- remembered when not retrieved
- fabricated when estimated
- deployed when scaffolded
- validated when unproven
- manufacturing-ready when planning-only
- autonomous when operator confirmation is required

---

# Glossary

The following definitions establish the shared vocabulary used throughout the Solomon ecosystem.

These terms are considered architectural concepts rather than implementation details.

---

## Audit

A permanent, append-only record describing what occurred, when it occurred, why it occurred, and what evidence supported it.

Audit records exist to improve transparency, traceability, and accountability.

---

## Authority

The source that grants permission, ownership, or responsibility for a decision, recommendation, or action.

Authority may originate from:

- user intent
- organizational policy
- engineering requirements
- legal constraints
- governance rules
- verified evidence

Authority is never fabricated.

---

## Build Tree

A governed hierarchical representation of the work required to complete a Project.

A Build Tree organizes execution into structured, reviewable components.

Typical branches include:

- requirements
- architecture
- dependencies
- implementation
- validation
- testing
- deployment

Every Build Tree node contains governance metadata, completion state, dependencies, and audit history.

---

## CodeGen

The Solomon node responsible for governed software engineering.

CodeGen transforms ideas into software Project Twins through structured constraint discovery, architecture planning, and implementation planning.

CodeGen does not claim software exists until implementation has been completed and verified.

---

## Constraint Discovery

The governed process of identifying missing information before execution begins.

Constraint Discovery attempts to expose:

- assumptions
- engineering limitations
- resource requirements
- operational dependencies
- implementation risks
- unanswered questions

Constraint Discovery always precedes execution.

---

## Decision Engine

The governed reasoning component responsible for evaluating evidence and constructing recommendations.

The Decision Engine distinguishes deterministic problems from probabilistic ones before generating guidance.

---

## Deterministic

A process that produces identical outputs when provided identical inputs and identical governing conditions.

Deterministic behavior is a foundational property of Solomon.

---

## Digital Twin

A governed representation of a real-world system.

Unlike a Project Twin, which represents work being performed, a Digital Twin models reality itself.

Examples include:

- buildings
- software systems
- factories
- warehouses
- organizations
- logistics networks
- infrastructure

Digital Twins support simulation and operational analysis.

---

## Evidence

Information supporting or contradicting a claim.

Evidence may originate from:

- documentation
- databases
- measurements
- user input
- policies
- observations
- verified external sources

Evidence is always distinguished from assumptions.

---

## Fabrication

The Solomon node responsible for governed engineering and manufacturing planning.

Fabrication transforms ideas into manufacturable engineering workflows while preserving governance and traceability.

---

## Governance

The deterministic process that evaluates evidence, authority, constraints, uncertainty, and execution before recommendations are generated.

Governance is the defining capability of Solomon.

Every workflow passes through Governance before intelligence contributes recommendations.

---

## Governance Proof

An automated validation demonstrating that a governed capability behaves according to architectural expectations.

Governance Proofs verify deterministic behavior rather than simply functional correctness.

---

## Kingmaker

The sovereign operating environment built around Solomon.

Kingmaker integrates Solomon, CodeGen, Fabrication, CRM, Titan, and future nodes into a unified local-first ecosystem emphasizing technological sovereignty.

---

## Node

An independent capability within the Solomon ecosystem.

Examples include:

- Solomon Runtime
- CodeGen
- Fabrication
- CRM
- Titan
- Kingmaker

Nodes remain modular while sharing the same governing infrastructure.

---

## Offline-First

An architectural principle stating that Solomon should remain operational without internet connectivity whenever practical.

Cloud services extend capability.

They do not define capability.

---

## Operator

The human directing Solomon.

The Operator defines:

- objectives
- priorities
- values
- acceptable tradeoffs
- intent

The Operator always retains final authority.

---

## Project

A governed body of work created to achieve a defined objective.

Projects become Project Twins.

---

## Project Twin

The persistent governed representation of a Project.

A Project Twin stores:

- objectives
- requirements
- assumptions
- constraints
- governance state
- execution history
- audit history
- dependencies
- future work

Project Twins become the permanent memory of work.

---

## Provider

An external intelligence service connected to Solomon.

Examples include language models, search providers, speech systems, or rendering platforms.

Providers augment Solomon.

They do not replace Governance.

---

## Reality

The objective state of the world independent of observation, opinion, or belief.

Reality serves as Solomon's ultimate reference model.

---

## Recommendation

A governed proposal generated after evidence, constraints, uncertainty, and authority have been evaluated.

Recommendations are never presented as mandatory actions.

---

## Runtime

The shared governed execution layer used by every Solomon node.

The Runtime is responsible for:

- workflow routing
- governance
- truth validation
- audit logging
- Project Twin management
- Build Tree orchestration
- persistence

---

## Simulation

The governed evaluation of possible future outcomes using Project Twins or Digital Twins before real-world execution occurs.

Simulation supports planning.

Simulation is never confused with reality.

---

## Solomon

The governed intelligence platform responsible for reducing the distance between reality and decision-making through deterministic governance, evidence synthesis, executable planning, and transparent reasoning.

---

## Titan

The governed creative production node.

Titan manages:

- games
- films
- books
- worldbuilding
- creative Project Twins
- production planning

Titan governs creative work before generation begins.

---

## Truth Envelope

Structured metadata accompanying every governed recommendation.

Truth Envelopes distinguish:

- facts
- assumptions
- unknowns
- constraints
- confidence
- authority
- execution state

Truth Envelopes exist to improve transparency and reduce hallucination.

---

## Uncertainty

Information that cannot currently be resolved using available evidence.

Uncertainty is explicitly represented rather than hidden.

---

## Workflow

A governed sequence of operations that transforms an objective into a structured execution plan.

Every workflow follows the same governing lifecycle:

Input

↓

Classification

↓

Evidence

↓

Constraint Discovery

↓

Governance

↓

Recommendation

↓

Audit

↓

Persistence


# SOLOMON

# Governed Intelligence Platform

## Project Constitution • North Star • Engineering Doctrine

---

> **Mission**
>
> Build the world's most trustworthy governed intelligence platform: an operating system that reduces the distance between reality and decision-making through deterministic governance, evidence synthesis, executable planning, and transparent reasoning.
>
> Solomon exists to improve the quality of human judgment by transforming fragmented information into governed understanding while preserving truth, auditability, and human authority.

---

# Current Release Status

**Release Target:** August 2 Flagship

**Status:** Active Development

**Latest Verified Governance Proof**

- `GOVERNED_VOICE_WORKFLOW_PASS`

**Current Engineering Focus**

- Repository integrity
- Native voice workflow
- Persistent Project Twins
- Interactive Build Trees
- Production hardening
- Packaging reliability
- Customer readiness

---

# Table of Contents

1. Executive Summary
2. Reality Model
3. Philosophy
4. Mission
5. Core Principles
6. Solomon Promise
7. Product Vision
8. System Architecture
9. Node Philosophy
10. Solomon Runtime
11. Decision Engine
12. CodeGen
13. Fabrication
14. CRM
15. Titan
16. Kingmaker
17. Project Twins
18. Digital Twins
19. Build Trees
20. Governance Model
21. Truth Envelopes
22. Offline-First Doctrine
23. Runtime Profiles
24. Current Development Status
25. Verified Governance Proofs
26. August 2 Flagship
27. Immediate Engineering Priorities
28. Long-Term Roadmap
29. Build & Validation
30. Repository Standards
31. Contribution Doctrine
32. Operator Doctrine
33. Closing Declaration
34. North Star

---

# Executive Summary

Solomon is not an AI assistant.

It is not a chatbot.

It is not an autonomous agent.

It is not a search engine.

It is not an orchestration framework pretending to be intelligence.

It is a **Governed Intelligence Platform.**

Modern organizations rarely fail because they lack information.

They fail because information becomes fragmented.

Knowledge becomes siloed.

Institutional memory disappears.

Departments lose context.

Assumptions become invisible.

Execution diverges from intent.

Reality becomes increasingly distorted.

Solomon exists to reduce that distortion.

Rather than generating answers, Solomon discovers constraints, synthesizes evidence, identifies uncertainty, validates authority, and constructs governed execution paths.

Conversation is simply the interface.

Governance is the product.

Every capability inside Solomon ultimately serves a single objective:

> **Reduce the distance between imagination, reality, and execution.**

---

# Reality Model

Reality exists independently of human belief.

Reality does not become true because someone believes it.

Reality does not become false because someone ignores it.

Markets change.

Technology changes.

Resources change.

Constraints change.

Reality itself remains the source of truth those changes occur within.

Human perception introduces distortion.

Memory introduces distortion.

Incomplete evidence introduces distortion.

Incentives introduce distortion.

Bias introduces distortion.

Communication introduces distortion.

Decision quality is proportional to the quality of reality representation.

The closer a person's internal model is to reality, the better their decisions become.

Solomon exists to continually improve that representation before execution begins.

Internally, Solomon models work as a progression.

```text
Reality
      ↓
Evidence
      ↓
Context
      ↓
Governance
      ↓
Decision
      ↓
Execution
      ↓
Outcome
      ↓
Learning
```

Every stage represents an opportunity for error.

Every governed workflow attempts to expose those errors before execution.

The objective is not perfect prediction.

The objective is reducing preventable mistakes.

---

# Philosophy

Technology should increase trust.

Not dependency.

Not opacity.

Not blind automation.

Trust.

Most modern AI systems optimize for producing convincing language.

Solomon optimizes for producing governed understanding.

Those objectives are fundamentally different.

Solomon intentionally exposes uncertainty.

It distinguishes between:

- Facts
- Evidence
- Assumptions
- Possibilities
- Projections
- Constraints
- Authority
- Execution

If evidence is insufficient, Solomon says so.

If authority is missing, Solomon says so.

If multiple futures remain possible, Solomon explains why.

Unknown information remains unknown.

Planning remains planning.

Execution remains execution.

Truth is more valuable than confidence.

Governance is more valuable than speed.

Determinism is more valuable than impressive demonstrations.

Trust compounds.

Hallucinations destroy it.

---

# Mission

The mission of Solomon is to become the world's most trusted governed intelligence platform.

Its purpose is to improve decision quality by reducing the distance between reality and action.

Humans remain responsible for:

- objectives
- values
- intent
- priorities
- imagination
- acceptable tradeoffs

Solomon contributes:

- evidence synthesis
- deterministic validation
- probabilistic analysis
- constraint discovery
- project organization
- execution planning
- governance
- auditability

It does not replace human judgment.

It improves the probability that human judgment survives contact with reality.

---

# Core Principles

## Reality First

Reality exists independently of opinion.

Reality exists independently of politics.

Reality exists independently of incentives.

Reality does not negotiate.

The objective is discovering reality rather than reinforcing belief.

---

## Governance Before Intelligence

Every workflow follows the same sequence.

```text
Input
      ↓
Classification
      ↓
Governance
      ↓
Evidence
      ↓
Validation
      ↓
Reasoning
      ↓
Recommendation
      ↓
Audit
```

Generation never bypasses governance.

---

## Truth Over Fluency

Solomon must never knowingly fabricate:

- internet access
- memory
- execution
- evidence
- authority
- confidence
- certainty

Unknown information remains unknown.

The platform would rather admit uncertainty than manufacture confidence.

---

## Constraint Discovery

Ideas rarely fail because they are impossible.

Ideas fail because they are incomplete.

Every governed workflow attempts to discover:

- missing assumptions
- hidden constraints
- engineering limitations
- operational dependencies
- required resources
- implementation risks

Constraint discovery always precedes execution.

---

## Human Authority

Humans define:

- goals
- priorities
- acceptable risk
- ethics
- intent

Solomon defines:

- governed workflows
- evidence synthesis
- deterministic validation
- execution planning
- audit history
- recommendation quality

Responsibility always remains with humans.

---

# Solomon Promise

Solomon will never knowingly claim what it cannot support.

Solomon will distinguish facts from assumptions.

Solomon will distinguish evidence from speculation.

Solomon will distinguish planning from execution.

Solomon will distinguish probability from certainty.

Solomon will distinguish authority from inference.

Solomon will preserve auditability wherever technically feasible.

Every release should increase trust.

Every commit should improve determinism.

Every workflow should reduce uncertainty.

Every Project Twin should improve organizational memory.

---

# Product Vision

Imagine asking a computer:

> **"Help me build a company."**

Instead of generating another paragraph, it constructs a governed operational environment.

Imagine asking:

> **"Design a manufacturing process."**

Instead of a conversation, you receive a governed engineering project.

Imagine asking:

> **"Build this software."**

Instead of immediately generating source code, Solomon discovers constraints, organizes requirements, constructs a Project Twin, builds an execution roadmap, and only then begins implementation planning.

Conversation becomes project creation.

Projects become governed systems.

Governed systems become executable reality.

That is the future Solomon is being engineered to create.

---

# System Architecture

The Solomon ecosystem is intentionally modular.

Every major capability exists as an independent governed node.

Core architecture consists of:

- Solomon Runtime
- Governance Engine
- Decision Engine
- Project Twin Runtime
- Build Tree Runtime
- CodeGen
- Fabrication
- CRM
- Titan
- Kingmaker

Each node may be installed, licensed, updated, and distributed independently.

Every node shares the same governing infrastructure.

Shared infrastructure includes:

- governance
- truth envelopes
- Project Twins
- Build Trees
- audit logging
- evidence systems
- deterministic routing
- offline-first operation
- provider abstraction

This architecture allows Solomon to expand horizontally without becoming a monolithic application.

---

# Node Philosophy

Every major capability is implemented as a governed node.

Nodes are autonomous.

Nodes are composable.

Nodes are replaceable.

Nodes communicate through the Solomon Runtime rather than direct dependency chains.

A node may invoke another node whenever additional expertise is required.

Examples include:

- CodeGen creating software required by Fabrication.
- Fabrication designing hardware required by Kingmaker.
- CRM requesting CodeGen to generate customer software.
- Titan requesting CodeGen to generate gameplay systems.
- Kingmaker orchestrating every node simultaneously.

The objective is not building one enormous application.

The objective is building a governed ecosystem whose capabilities compound over time.
# Solomon Runtime

The Solomon Runtime is the governed intelligence layer shared by every node in the ecosystem.

Every request—regardless of origin—passes through the runtime before reaching specialized capabilities.

The runtime exists to ensure that governance remains consistent across every workflow.

Nodes provide expertise.

The runtime provides trust.

The runtime is responsible for:

- workflow routing
- governance evaluation
- authority validation
- evidence synthesis
- truth envelope generation
- deterministic execution planning
- Project Twin lifecycle management
- Build Tree orchestration
- audit logging
- policy enforcement
- offline-first operation
- provider abstraction
- persistence

Separating governance from capability allows every node to evolve independently while preserving deterministic behavior.

The runtime never attempts to replace node expertise.

It ensures every node behaves consistently.

---

# Decision Engine

The Decision Engine transforms information into governed recommendations.

Rather than immediately generating responses, the Decision Engine first determines what category of problem is being solved.

Broadly, every request falls into one of two categories.

---

## Deterministic Reasoning

Some problems already possess objectively correct answers.

Examples include:

- engineering tolerances
- manufacturing constraints
- software dependency validation
- inventory calculations
- budgeting
- scheduling conflicts
- policy compliance
- database consistency
- logistics
- resource allocation

In deterministic domains, Solomon attempts to discover reality.

If sufficient information exists, the answer already exists.

The responsibility of the Decision Engine is discovering that answer rather than inventing one.

---

## Probabilistic Reasoning

Many decisions involve uncertainty.

Examples include:

- hiring
- strategic planning
- market expansion
- pricing
- forecasting
- prioritization
- investment decisions
- operational risk

In these domains Solomon does not pretend certainty exists.

Instead it produces:

- possible futures
- projected outcomes
- identified assumptions
- supporting evidence
- confidence estimates
- governing constraints
- recommended paths

The objective is reducing uncertainty rather than eliminating it.

---

# CodeGen

CodeGen is Solomon's software engineering node.

Its purpose is not to replace software engineers.

Its purpose is to convert incomplete ideas into governed software projects.

Every software project begins with constraint discovery.

Rather than immediately producing source code, CodeGen discovers the information required for successful implementation.

Typical questions include:

- Who uses the software?
- What problem is being solved?
- Which platforms are supported?
- What permissions are required?
- What integrations exist?
- What reports are required?
- What security constraints exist?
- What performance expectations exist?
- What maintenance requirements exist?
- What deployment targets exist?

Only after sufficient constraints have been identified does implementation planning begin.

Every project follows the same progression.

```text
Idea
      ↓
Constraint Discovery
      ↓
Requirement Collection
      ↓
Architecture
      ↓
Project Twin
      ↓
Build Tree
      ↓
Implementation Planning
      ↓
Governed Execution Plan
      ↓
Deployment Planning
```

Planning is never presented as execution.

Generated code is never represented as deployed software.

CodeGen distinguishes between:

- ideas
- specifications
- implementation
- testing
- deployment
- verification

Every stage has its own governance state.

---

## Software Project Twins

Every CodeGen project creates a persistent Project Twin.

The Project Twin stores:

- requirements
- architecture
- technology stack
- dependencies
- milestones
- implementation progress
- governance state
- audit history
- decisions
- assumptions
- future work

The Project Twin remains the authoritative representation of the project.

Users should be able to leave for months and continue exactly where they stopped.

---

## Future Direction

Future versions of CodeGen will support visual software construction.

Users should be able to verbally describe an application while watching the project evolve in real time.

Example:

> Build a first-person parkour game with cooperative multiplayer.

Instead of immediately generating thousands of lines of source code, CodeGen constructs:

- gameplay systems
- rendering architecture
- networking
- persistence
- AI systems
- asset pipeline
- implementation roadmap
- Build Tree
- Project Twin

Every assumption becomes visible.

Every dependency becomes traceable.

Every engineering decision becomes reviewable.

---

# Fabrication

Fabrication is Solomon's engineering and manufacturing node.

Its purpose is transforming concepts into governed engineering workflows.

Rather than producing random CAD models, Fabrication first discovers what is actually required.

Every project follows a governed engineering process.

```text
Concept
      ↓
Constraint Discovery
      ↓
Material Selection
      ↓
Engineering Validation
      ↓
Manufacturing Constraints
      ↓
Project Twin
      ↓
Build Tree
      ↓
Manufacturing Plan
      ↓
Production Workflow
```

Every stage remains governed.

Engineering readiness is never claimed without sufficient evidence.

Manufacturing readiness is never assumed.

Planning is never presented as production.

---

## Engineering Scope

Future Fabrication capabilities include:

- CAD planning
- mechanical assemblies
- electronics planning
- bill of materials generation
- manufacturing sequencing
- additive manufacturing
- CNC workflows
- robotics planning
- inspection planning
- maintenance planning
- assembly procedures
- quality assurance

The objective is not creating parts.

The objective is creating manufacturable systems.

---

## Digital Manufacturing

Fabrication ultimately becomes the orchestration layer for governed manufacturing.

Rather than directly controlling hardware, Fabrication governs production workflows.

Future machine adapters include:

- 3D printers
- CNC machines
- laser cutters
- robotic cells
- inspection equipment
- assembly systems

Machine adapters remain replaceable.

Governance remains constant.

The engineering model should survive hardware replacement without requiring architectural redesign.

---

# CRM

CRM is Solomon's operational intelligence node.

Most organizations already possess customer information.

What they lack is governed operational context.

CRM combines:

- customer management
- merchant management
- governed conversations
- workflow planning
- operational timelines
- follow-up planning
- audit history
- decision tracking
- opportunity management

Every customer interaction becomes evidence.

Every operational decision becomes traceable.

Every recommendation becomes reviewable.

CRM is intended to become organizational memory rather than simply another database.

Its objective is preserving operational understanding across people, departments, and time.
# Titan

Titan is the creative production node of the Solomon ecosystem.

Where Solomon governs decisions,

Titan governs creation.

Titan is not an image generator.

It is not a movie generator.

It is not a game generator.

It is not a prompt generator.

Titan is a governed creative production environment.

Creative work is treated as engineering.

Projects become persistent.

Assets become organized.

Continuity becomes enforceable.

Production becomes transparent.

Governance remains visible.

---

## Creative Project Twins

Every Titan project begins with a Creative Project Twin.

The Creative Project Twin becomes the authoritative representation of the entire production.

It stores:

- project goals
- genre
- audience
- lore
- visual language
- narrative structure
- characters
- relationships
- dialogue
- gameplay systems
- mechanics
- production assets
- music
- scene hierarchy
- rendering history
- export history
- governance state
- audit history

Generated assets are outputs.

The Creative Project Twin remains the source of truth.

---

## Supported Creative Domains

Titan is designed to support governed production across multiple creative disciplines.

### Film

- feature films
- animated films
- documentaries
- commercials
- short films
- cinematics

### Games

- gameplay systems
- mechanics
- networking
- level design
- quests
- dialogue
- AI behavior
- balancing
- progression
- worldbuilding

### Literature

- novels
- comics
- manga
- scripts
- interactive fiction
- educational writing

### Audio

- narration
- podcasts
- music planning
- soundtrack organization
- sound design
- voice production

### Visual Design

- concept art
- environments
- characters
- props
- UI systems
- marketing assets
- branding assets

---

## Adapter Architecture

Titan owns the project.

External rendering systems create deliverables.

Planned adapters include:

- Kling
- Runway
- Google Veo
- Luma Dream Machine

Future adapters may include:

- local render farms
- open-source rendering pipelines
- future rendering platforms

Adapters remain replaceable.

The Creative Project Twin remains authoritative.

Titan never reports:

- a finished movie without render evidence
- a finished game without build evidence
- finished artwork without generated assets
- completed exports without verification

Planning remains planning.

Rendering remains rendering.

Verification remains verification.

---

## Visual Planning

One of Titan's long-term objectives is visual production planning.

Instead of immediately rendering media, Titan first constructs the production environment.

For example:

> Build a cyberpunk detective game.

Titan should first construct:

- audience profile
- production scope
- world architecture
- gameplay systems
- progression systems
- narrative structure
- visual direction
- technical constraints
- production schedule
- rendering strategy
- Project Twin
- Build Tree

Only after governance completes does asset generation begin.

Every creative decision becomes reviewable.

Every dependency becomes visible.

Every production becomes governed.

---

# Kingmaker

Kingmaker is the sovereign operating environment built around Solomon.

Solomon is the governed intelligence engine.

Kingmaker is the ecosystem.

Kingmaker integrates every Solomon node into a unified personal operating environment.

Long-term components include:

- Solomon
- CodeGen
- Fabrication
- CRM
- Titan
- Knowledge
- Automation
- Mobility
- Communications
- Infrastructure
- Privacy
- Local AI
- Local Compute
- Fabrication Hardware
- Sensor Networks
- Personal Devices

Kingmaker is designed around technological sovereignty.

Its objective is reducing dependence upon centralized infrastructure wherever practical while maintaining interoperability where beneficial.

Kingmaker is not another desktop application.

It is a governed operating environment.

Every node contributes expertise.

Solomon provides governance.

Kingmaker orchestrates the ecosystem.

---

# Project Twins

Everything meaningful inside Solomon becomes a Project Twin.

A Project Twin is not merely a saved conversation.

It is a governed representation of real work.

Traditional AI systems generate responses.

Solomon generates governed projects.

Every Project Twin preserves:

- objectives
- intent
- governance state
- evidence
- assumptions
- constraints
- dependencies
- implementation history
- execution history
- audit history
- recommendations
- future work
- completion state

Project Twins survive:

- application restarts
- operating system reboots
- software upgrades
- cloud provider changes
- future Solomon versions

The Project Twin becomes the permanent memory of work.

Conversations are temporary.

Projects are permanent.

---

# Digital Twins

Project Twins describe work.

Digital Twins describe reality.

The distinction is fundamental.

A Project Twin tracks:

- what is being built
- why it is being built
- governance state
- progress
- implementation history

A Digital Twin models:

- physical systems
- software systems
- manufacturing systems
- organizations
- infrastructure
- logistics
- environments
- simulations

When sufficient information exists, a Project Twin may evolve into a Digital Twin.

Examples include:

Warehouse

↓

Inventory

↓

Equipment

↓

Employee movement

↓

Loading procedures

↓

Traffic flow

↓

Demand forecasting

↓

Simulation

Digital Twins allow Solomon to evaluate possibilities before changes occur in reality.

Reality becomes less experimental.

Decision quality increases.

---

# Build Trees

Every Project Twin expands into a Build Tree.

The Build Tree represents governed execution.

Instead of exposing disconnected files or conversations, Solomon organizes work into a structured hierarchy.

Example:

```text
Project
├── Requirements
├── Constraints
├── Architecture
├── Dependencies
├── Tasks
├── Validation
├── Testing
├── Packaging
└── Deployment
```

Every branch represents governed work.

Every node contains:

- completion state
- dependencies
- governance state
- audit history
- ownership
- evidence
- priority

Nothing disappears into conversation.

Everything becomes visible.

The Build Tree is intended to become the primary visualization of governed work across every Solomon node.

---

# Governance Model

Governance is the foundation of Solomon.

Generation is secondary.

Every workflow follows the same lifecycle.

```text
Input
      ↓
Classification
      ↓
Evidence Discovery
      ↓
Constraint Discovery
      ↓
Authority Validation
      ↓
Governance
      ↓
Execution Planning
      ↓
Recommendation
      ↓
Audit
      ↓
Persistence
```

Governance answers questions before intelligence generates responses.

Questions include:

- What is known?
- What evidence exists?
- What assumptions remain?
- Who possesses authority?
- What constraints exist?
- What remains uncertain?
- What execution is permitted?

Only after those questions have been answered does Solomon generate recommendations.

Governance always precedes intelligence.

---

# Truth Envelopes

Every governed response includes a Truth Envelope.

Truth Envelopes expose reasoning rather than hiding it.

Each response identifies:

### Facts

Information supported by evidence.

### Assumptions

Information inferred from available evidence.

### Unknowns

Information currently unavailable.

### Constraints

Conditions limiting possible solutions.

### Confidence

Estimated confidence based upon available evidence.

### Authority

Who or what authorizes the recommendation.

### Execution State

Whether work has been:

- planned
- validated
- executed
- verified

Truth Envelopes exist to improve trust by making uncertainty visible rather than hiding it.
# Offline-First Doctrine

Solomon is designed to remain useful without internet connectivity.

Offline capability is not an optional feature.

It is an architectural principle.

Core functionality should remain available even when every external provider is unavailable.

Offline capability includes:

- Project Twins
- Build Trees
- Governance
- Audit History
- Local Knowledge
- Constraint Discovery
- Deterministic Routing
- CodeGen Planning
- Fabrication Planning
- CRM Planning
- Truth Envelopes

Cloud providers extend capability.

They do not define capability.

Internet connectivity should improve Solomon.

It should never determine whether Solomon functions.

The system should degrade gracefully rather than fail catastrophically.

---

# Runtime Profiles

The Solomon ecosystem supports multiple runtime profiles.

Each runtime shares the same governing architecture while exposing different capabilities.

---

## Customer Runtime

Designed for production deployment.

Characteristics include:

- governed
- deterministic
- commercially supported
- simplified
- production ready
- stable

The Customer Runtime exposes only functionality required for customer operation.

Experimental systems remain hidden.

---

## Developer Runtime

Designed for engineering.

Includes:

- diagnostics
- governance proofs
- runtime inspection
- testing
- validation
- debugging
- experimental tooling
- architectural visualization

The Developer Runtime exists to improve Solomon itself.

---

## Titan Runtime

Titan is distributed independently from Solomon.

Its runtime focuses on:

- creative production
- story planning
- gameplay planning
- media orchestration
- asset management
- rendering workflows
- production governance

Titan shares Solomon governance while maintaining an independent product identity.

---

## Kingmaker Runtime

Kingmaker represents the sovereign operating environment.

Its runtime emphasizes:

- local AI
- privacy
- automation
- fabrication
- mobility
- communications
- infrastructure
- knowledge management
- local compute
- sensor integration

Kingmaker becomes the environment where every Solomon node converges.

---

# Current Development Status

The Solomon platform has completed the foundational governed runtime.

Current completed capabilities include:

- Deterministic workflow routing
- Governance engine
- Truth Envelopes
- Audit logging
- Offline-first architecture
- Evidence-aware recommendations
- CodeGen planning
- Fabrication planning
- CRM governance
- Voice workflow routing
- Project Twin scaffolding
- Build Tree scaffolding
- Provider abstraction
- Append-only audit history
- Non-hallucination governance
- Governance proof testing
- Governed tool capability routes (paid-media audit, trading, hyperframes, open-gen, camofox) — analysis/planning/validation only, fail closed, no execution

Current engineering emphasis has shifted from feature expansion toward production readiness.

The objective is no longer adding the largest number of capabilities.

The objective is making existing capabilities trustworthy.

---

# Verified Governance Proofs

Current proof coverage validates:

- No fabricated internet access
- No fabricated memory
- No autonomous execution
- Deterministic workflow routing
- Project Twin creation
- Build Tree creation
- CodeGen planning
- Fabrication planning
- CRM governance
- Audit persistence
- Governance routing
- Truth metadata
- Voice governance workflow
- Persona Router presentation-invariance (canonical grounded packet reused; presentation-only render performs no retrieval)
- Source Triage accepted/rejected metadata and rejection reasons (LIMITED_EVIDENCE below two accepted sources)
- Governed local-tenant default (runtime paths route through LOCAL_PRIMARY_TENANT; no ungoverned scattered tenant fallbacks)
- Governed tool capability routes fail closed at the HTTP layer (paid-media audit, trading, hyperframes, open-gen, camofox): analysis is draft-only, writes/renders/captures never execute, and cloud lanes stay CONFIG-HOLD (`test:solomon-tools-routes`, 20/20, over the five runtime capability proofs)

Current verified milestone:

```text
GOVERNED_VOICE_WORKFLOW_PASS
```

Proof-driven engineering is a permanent project requirement.

Every major capability should eventually include deterministic automated proof validation.

---

# August 2 Flagship

The August 2 release represents the first public flagship demonstration of Solomon.

This release intentionally prioritizes trust over breadth.

Success is measured by reliability.

Not feature count.

Not marketing demonstrations.

Not benchmark scores.

Trust.

The purpose of the flagship is demonstrating governed intelligence that users can rely upon.

---

## Local flagship pilot

Build, qualify, and open the exact local artifact that passed the live packaged-runtime gate:

```bash
npm run solomon:pilot
```

See [Local Flagship Pilot](docs/LOCAL_FLAGSHIP_PILOT.md) for the proven scope and the remaining manual/public-production boundaries.

## Definition of Done

The August 2 flagship is complete when all of the following are true.

### Repository

- Builds from a clean clone
- Restores dependencies automatically
- Packages successfully
- Produces a working installer
- Requires no manual repair

### Governance

- Deterministic routing operational
- Governance runtime operational
- Truth Envelopes operational
- Audit logging operational
- Project Twins operational
- Build Trees operational

### Voice

- Speech recognition operational
- Voice workflow routing operational
- Shared text and voice workflows operational
- Text-to-speech operational

### CodeGen

- Constraint discovery operational
- Project Twin creation operational
- Build Tree generation operational
- Governed software planning operational

### Fabrication

- Governed engineering planning operational
- Manufacturing planning operational
- Project Twin generation operational
- Build Tree generation operational

### Reliability

- Offline-first operation
- Deterministic behavior
- No fabricated execution
- No fabricated internet
- No fabricated memory
- Governance proofs passing

### Customer Readiness

- Stable installer
- Stable runtime
- Pilot-ready deployment
- Merchant demonstrations
- Production documentation

Anything outside these objectives is intentionally deferred until after the flagship release.

---

# Immediate Engineering Priorities

The following priorities define all engineering work leading to the August 2 flagship.

Every branch, pull request, and engineering decision should move one or more of these priorities forward.

---

## Priority 1 — Repository Integrity

Repository integrity is foundational.

Every clean clone must:

- install successfully
- restore dependencies
- build without manual intervention
- pass governance proofs
- package successfully
- launch successfully
- reproduce deterministic behavior

Generated artifacts are never committed.

Repository integrity always takes precedence over feature velocity.

---

## Priority 2 — Native Voice Operation

Voice is Solomon's primary interface.

Typing remains fully supported.

Voice should become the preferred workflow.

The interaction loop becomes:

```text
Microphone
      ↓
Speech Recognition
      ↓
Governed Runtime
      ↓
Workflow Classification
      ↓
Project Twin Update
      ↓
Truth Envelope
      ↓
Governed Recommendation
      ↓
Text-to-Speech
      ↓
User
```

Voice changes only the interface.

It never bypasses governance.

---

## Priority 3 — Persistent Project Twins

Every meaningful workflow should produce a Project Twin.

Projects must survive:

- shutdown
- restart
- updates
- migration
- synchronization
- future runtime versions

Governed work should never disappear because a conversation ended.

---

## Priority 4 — Interactive Build Trees

Every Project Twin should become visually explorable.

Examples include:

Software

↓

Folders

↓

Systems

↓

Files

↓

Tasks

↓

Deployment

Engineering

↓

Assemblies

↓

Components

↓

Manufacturing

↓

Validation

Creative

↓

World

↓

Characters

↓

Scenes

↓

Assets

↓

Rendering

Business

↓

Departments

↓

Customers

↓

Operations

↓

Projects

↓

Tasks

↓

Outcomes

Users should understand an entire project visually rather than conversationally.

---

## Priority 5 — Production Hardening

Production readiness includes:

- startup reliability
- diagnostics
- crash recovery
- packaging
- installers
- update process
- telemetry
- configuration
- performance optimization

The flagship should prioritize reliability over expansion.

# Operator Roadmap Amendments

These amendments record directives issued by the operator in working sessions.

They refine the Immediate Engineering Priorities and the Definition of Done.

Each amendment is doctrine.

Each is stated at its true state.

None is claimed operational unless a proof backs it.

Nothing here is autonomous. Nothing here moves money without a human. Nothing here is claimed live that is proven only against a simulation.

---

## Amendment I — Full Orchestration

Solomon runs the whole business, and creates, by voice.

The interface is conversation.

The scope is every engine and every connector.

Every engine output is addressable input to every other engine.

Every connector chains to every other connector.

Evidence is a shared substrate, fed to whichever engine needs it.

This extends Priority 2. It carries the voice interface from a single voice-to-engine hop to universal any-to-any orchestration.

State: single-hop voice-to-engine dispatch is proven. The universal spine — engine to engine, connector to connector, and a multi-step spoken plan — is partial, and is not yet consolidated onto the flagship trunk. Target.

---

## Amendment II — The Device-Action Evidence Square

Every action Solomon takes inside the computer is shown before it happens.

Before any side effect, the evidence square renders the actual interface of the target application.

For any change to existing state, it renders the current state and the proposed state together, so the difference is visible before the change occurs.

Solomon narrates the pending action aloud.

The action commits only after the operator says yes.

No message is sent, and no state is changed, without that approval.

This requirement permeates every mutating lane. Every connector. Every Google surface. Clover. Every future adapter. No mutating lane is exempt.

This extends the governance doctrine. Propose, confirm, execute — now made visible and spoken for every device and application side effect.

State: propose-confirm-execute and vocal narration exist. The live render of a foreign application interface, and the before-and-after diff, are not yet built. Target.

---

## Amendment III — Communications Workflow

On login, Solomon reports the morning's messages.

Messages are ordered by the highest-priority items in the CRM.

For each reply, Solomon reads the message aloud, asks how the operator wishes to respond, formats a reply, and asks whether the operator approves.

The reply is sent only on approval.

Every approval trains the system toward the operator's own voice.

Solomon may initiate a call. The call is routed to the operator's physical phone. Solomon does not place the call itself.

This extends Priority 2 and the Definition of Done for Customer Readiness.

State: the message connectors exist. The morning briefing, the reply loop, the reply-learning, and call routing are not yet built. Target.

---

## Amendment IV — The Wake Word Is Identity, Not Function

The wake word is chosen by the operator.

Changing the wake word changes what the system is called.

It never changes what the system does.

The chosen wake word activates every engine identically to the name Solomon.

It permeates the whole stack.

Wherever this document says Solomon, read it as the active wake word.

The wake word is a name. It is never an authority gate. This is distinct from the fail-closed voice gate reserved for the operator's own voice.

A CRM may lend its assistant's name while Solomon is docked there.

The lent name is a lease. It sits above the operator's own wake word and never overwrites it.

It ends when the CRM releases it or the lease runs out. Then the operator's own name is what remains.

A name the wake model cannot hear is refused. The old name is never silently kept.

State: the lent-name lease is verified. `npm run solomon:identity-wake-word-lease-proof` passes: runtime suite 15 of 15, real-spotter suite 7 of 7, short-name corpus gate (2026-10-06).

The real sherpa-onnx spotter loads a lent name, answers to it, and stops answering to Solomon while it lasts.

Release, and a lease that runs out, reload the operator's own name with nothing else done.

A governed wake decision is identical under a lent name and under the operator's own name.

Spoken self-introduction and the conversational prompts use the active name. Internal engine prompts keep the machine name.

Spoken controls follow the active name through the barge-in path. The control keyword ids are machine keys and do not change.

LIMITED: a two-token lent name is unreliable on the pinned wake model.

Over 2,268 spoken fixtures (14 synthesized voices, 3 room conditions; `npm run test:identity-wake-word-lease-short-name-kws`), "Mia" woke him 14 of 42 said alone, 12 of 42 as "Mia, stop", 13 of 42 as "Mia, stand down", and 23 of 42 as "Hey Mia, what time is it".

The same keyword woke on 65 of 1,932 other utterances, mostly near-homophones ("We flew to Miami" 28 of 42, "Maya" 17 of 84).

No per-keyword boost or threshold, alternate segmentation, or line for how the model hears the name raised recall without adding false wakes, so the keyword line is unchanged.

NOT PROVEN: a live voice drive through the packaged desktop app. The installed app predates this build.

NOT CONVERTED: inbound-message auto-reply drafts still introduce him as Solomon.

---

## Amendment V — The Autonomy Release Gate

Everything is voice-manual-gated by default.

Every side-effecting action requires the operator's spoken approval on the rendered evidence square.

Autonomy is earned. It is never assumed.

A hard-coded, fail-closed accuracy gate governs when Solomon may act without per-action approval.

The gate fails closed.

It opens only when measured accuracy provably clears its threshold.

At ninety-nine point nine nine percent measured accuracy, Solomon may orchestrate responses without per-action approval.

At one hundred percent, autonomous money movement becomes permitted.

Money is decoupled from autonomy. Voice-manual money movement is permitted before the gate opens. Only the unattended form waits.

The building process never executes a financial transaction. It never enters a credential. It never configures a payment portal. This holds regardless of the gate.

Solomon prepares, renders, and asks. The operator executes the movement at the provider.

This extends the Human Authority principle and the governance doctrine.

State: doctrine. The accuracy ledger and the hard-coded gate are not yet built. Target.

---

## Amendment VI — The First Merchant Pilot

The first end-to-end test runs on the operator's own accounts, not the company's.

The product line is dropshipping technology aligned with Solomon. Mini computers. Headphones. Holographic projectors. Sound systems. Devices of that kind.

No item is priced under twenty dollars.

The target margin is twenty to fifty percent, computed net of platform, payment, shipping, and advertising cost.

Solomon researches. Solomon computes. Solomon builds skeletons. Solomon proposes.

Solomon never buys. Solomon never sells. Solomon never enters a credential.

This is a concrete instance of the Definition of Done for Customer Readiness.

State: read-only research and margin analysis are available. Listing, ordering, and payment remain operator-only. Target.

---

## Amendment VII — Universal Connectors and Sealed Credentials

There is nothing Solomon cannot integrate with, except a truly closed system.

Connectors write primarily through governed login-portal browser sessions.

The operator logs in once.

Programmatic interface access is an optional fallback. It is never required.

When a needed connector does not exist, Solomon builds it as an appendage to itself, grounded on the target's own documentation, and surfaces its login like any other connector.

Credentials are sealed in local governed storage.

Solomon never reads the plaintext.

It pulls the sealed handle and injects it into the field it belongs to, blind.

This extends the CRM and Provider architecture.

State: authenticated onboarding and sealed storage exist. On-demand connector generation, foreign-session capture, and blind reuse across sessions are not yet built. Target.

---

## Amendment VIII — Workflows Become Skills

When a multi-step task completes from start to finish, and the operator approves it, its workflow becomes a triggerable skill.

As a workflow establishes, it graduates from operator-initiated to Solomon-initiated.

The irreversible tail stays gated the longest.

The longer Solomon operates, the more it can do without being asked.

This graduation is bounded by Amendment V.

State: skills exist as a mechanism. Automatic capture and graduation are not yet built. Target.

---

## Amendment IX — Node Auto-Scaling

When a node exhausts its storage, Solomon provisions a new node with the identical architecture.

Every node shares the same schema and the same access pattern.

No node is ever confused for another.

This extends the Node architecture.

State: the per-node data layer exists. Automatic capacity-based provisioning is not yet built. Target.

---

## Amendment X — The Interface

The interface is one living surface.

Solomon is a single orb.

In standby the orb rotates and beats.

When an engine works, the orb recolours to that engine, and its name appears. Several engines blend proportionally.

On command the orb disperses, and a holographic evidence board renders in its place. On dismissal the orb reforms.

The evidence board is the universal surface. Every engine renders into it. Maps render as maps. Sites render as live or captured pages. Video renders as playable media. Build and simulation work render as manipulable scenes.

The reference for this behavior is the operator's console design. The current evidence surface does not yet match it. Bringing the surface to the reference is required.

The interface is voice-activated and voice-operated by default.

Two inputs are manual, entered by typing.

Setup is entered by hand.

Connectors are entered by hand. The operator types credentials into the real login surface once, under the device-action doctrine (Amendment II) and the sealed-credential doctrine (Amendment VII).

The Home section carries a type bar. A typed command is always available there.

Everything else is spoken.

This extends Priority 2 and the evidence doctrine.

State: the orb, the evidence renderers, and the mute-to-commit voice model exist. The single morphing surface that matches the reference, and the manual-input surfaces for setup and connectors, are not yet complete. Target.

---

Every amendment above is operator doctrine.

Every amendment above is stated at its true state.

None is claimed live that a proof does not back.

# Long-Term Roadmap

The Solomon ecosystem expands through governed capability rather than uncontrolled feature growth.

Each phase builds upon the architectural foundation established by the previous phase.

The roadmap prioritizes compounding systems over isolated features.

---

## Phase One — Governed Intelligence

The first phase establishes the governed runtime.

Core objectives include:

- Governance Runtime
- Deterministic Routing
- Truth Envelopes
- Audit History
- Offline-First Architecture
- Project Twins
- Build Trees
- CodeGen Planning
- Fabrication Planning
- CRM Governance
- Voice Workflows
- Governance Proofs

This phase establishes trust.

Trust is the prerequisite for every future capability.

---

## Phase Two — Advanced Project Twins

Project Twins evolve from static project records into living governed systems.

Capabilities include:

- long-term persistence
- dependency awareness
- historical replay
- organizational memory
- predictive planning
- collaborative workspaces
- execution tracking
- progress analytics

Project Twins become the permanent operational memory of individuals and organizations.

---

## Phase Three — Digital Twins

Project Twins evolve into Digital Twins capable of representing real-world systems.

Target domains include:

- software systems
- manufacturing
- warehouses
- logistics
- infrastructure
- business operations
- robotics
- facilities

Digital Twins enable simulation before execution.

The objective is reducing experimentation in reality by increasing experimentation inside governed models.

---

## Phase Four — Fabrication Expansion

Fabrication evolves from engineering planning into manufacturing orchestration.

Future capabilities include:

- CNC orchestration
- additive manufacturing
- robotics
- electronics production
- quality assurance
- inspection systems
- production scheduling
- machine monitoring

Machine adapters remain interchangeable.

Governance remains constant.

---

## Phase Five — Titan

Titan becomes the governed creative production platform.

Titan is intentionally developed as an independent downloadable application while sharing Solomon's governance infrastructure.

Creative domains include:

- games
- films
- television
- books
- comics
- education
- interactive experiences
- podcasts
- music
- virtual worlds

Every creative production begins with a Creative Project Twin.

Titan governs:

- continuity
- production planning
- asset organization
- rendering workflows
- publishing
- dependency management

External generation platforms remain adapters.

The Creative Project Twin remains authoritative.

---

## Phase Six — Kingmaker

Kingmaker represents the complete sovereign operating environment.

Every Solomon node converges into a unified ecosystem.

Kingmaker combines:

- Solomon
- CodeGen
- Fabrication
- CRM
- Titan
- Knowledge
- Communications
- Automation
- Mobility
- Infrastructure
- Local AI
- Local Compute
- Sensor Networks
- Personal Devices
- Privacy Systems

Kingmaker represents technological sovereignty.

Its objective is local ownership of intelligence rather than dependence upon centralized infrastructure.

---

# Build & Validation

Every release should be reproducible.

Every proof should be deterministic.

Every build should be independently verifiable.

Repository validation should include:

- clean clone
- dependency restoration
- build verification
- governance proof execution
- packaging
- installer validation
- runtime smoke testing

A feature is not complete until it survives the complete validation pipeline.

---

# Repository Standards

Repository integrity is one of Solomon's core governance principles.

A feature is not considered complete because it functions.

A feature is complete when it satisfies the engineering standards of the platform.

Every contribution should improve one or more of the following:

- trust
- determinism
- governance
- transparency
- maintainability
- reproducibility
- operational reliability

Minimum acceptance criteria include:

- Builds successfully from a clean clone
- Passes governance proofs
- Preserves deterministic behavior
- Maintains auditability
- Includes documentation
- Includes proof coverage where appropriate
- Does not introduce hidden behavior
- Does not fabricate capability
- Does not bypass governance

Generated artifacts should never be committed.

Machine-specific files should never become repository dependencies.

Repository integrity always takes precedence over feature velocity.

---

# Contribution Doctrine

Although Solomon is presently developed by its founder, the repository is intentionally structured to support future contributors, engineering teams, contractors, and AI-assisted development.

Every contribution should strengthen architecture rather than simply add functionality.

Before implementing a feature, contributors should ask:

- Does this improve governance?
- Does this reduce uncertainty?
- Does this preserve determinism?
- Does this improve maintainability?
- Does this increase trust?

Pull Requests should:

- describe the purpose of the change
- explain architectural impact
- document governance behavior
- include testing results
- preserve compatibility where practical

Contributors should never:

- fabricate implementation status
- bypass governance
- introduce hidden automation
- remove auditability
- weaken repository reproducibility

Every Pull Request should leave the repository healthier than it was found.

---

# Operator Doctrine

The following doctrine preserves Solomon's long-term architectural identity.

Architecture outlives features.

Systems outlive implementations.

Governance outlives models.

---

## Architecture Before Features

Features are temporary.

Architecture compounds.

Every engineering decision should strengthen the platform rather than merely extend it.

---

## Governance Before Intelligence

Governance determines:

- what may happen
- why it may happen
- what evidence exists
- what assumptions remain
- what authority exists

Only after governance should intelligence generate recommendations.

---

## Determinism Before Automation

Automation should never replace understanding.

Users should understand why something happened before they trust that it happened correctly.

Predictability is more valuable than cleverness.

---

## Systems Before Components

Individual features are temporary.

Permanent systems include:

- Governance
- Project Twins
- Build Trees
- Truth Envelopes
- Audit
- Runtime
- Offline Operation

Engineering effort should strengthen permanent systems whenever possible.

---

## Reality Before Demonstration

Demonstrations should never exaggerate capability.

If something is planned, describe it as planned.

If something is experimental, describe it as experimental.

If something is complete, support it with evidence.

Trust is accumulated through accuracy.

---

## Simplicity Through Structure

Complex systems should become easier to understand as they grow.

Complexity should be organized rather than hidden.

Project Twins, Build Trees, Governance, and Audit exist to expose complexity instead of concealing it.

---

## Long-Term Thinking

Solomon is engineered to support decades of development.

Short-term convenience should never compromise long-term maintainability.

Every implementation should make future work easier.

---

## Engineering Philosophy

Most AI systems optimize for convincing responses.

Solomon optimizes for governed understanding.

The objective is operational clarity.

Conversations become Projects.

Projects become Project Twins.

Project Twins become Digital Twins.

Digital Twins become operational understanding.

---

## Architectural Invariants

Unless the platform is intentionally redesigned, the following principles remain true.

- Governance precedes execution.
- Truth precedes convenience.
- Reality precedes assumption.
- Project Twins remain authoritative.
- Digital Twins represent reality.
- Build Trees expose complexity.
- Nodes remain modular.
- Solomon remains offline-first whenever practical.
- Human authority remains primary.
- Evidence outweighs confidence.
- Planning is never represented as execution.
- Auditability is preserved.
- Repository integrity is non-negotiable.

These principles define Solomon more than any individual feature.

---

# Closing Declaration

Solomon is not another AI application.

It is not another chatbot.

It is not another productivity tool.

It is an attempt to build trustworthy intelligence infrastructure.

One capable of transforming fragmented information into governed understanding.

One capable of transforming ideas into executable systems.

One capable of preserving knowledge beyond individual conversations.

One capable of making assumptions visible.

One capable of making complexity understandable.

One capable of improving software.

Engineering.

Manufacturing.

Organizations.

Creative production.

Decision making.

CodeGen transforms imagination into governed software.

Fabrication transforms imagination into governed engineering.

Titan transforms imagination into governed creative production.

CRM transforms organizations into governed operational systems.

Kingmaker unifies every capability into a sovereign operating environment.

Solomon governs them all.

The objective is not artificial intelligence.

The objective is governed intelligence.

An intelligence that is explainable.

Auditable.

Deterministic.

Transparent.

Trustworthy.

Every Project Twin should preserve knowledge.

Every Build Tree should expose complexity.

Every Truth Envelope should communicate certainty.

Every governance decision should strengthen trust.

Every proof should improve confidence.

Every commit should improve determinism.

Every release should reduce the distance between imagination, reality, and execution.

---

# North Star

Truth before convenience.

Governance before intelligence.

Reality before execution.

Systems before features.

Trust above all.
# Engineering Laws

The following laws are intended to remain true regardless of future implementations.

## Law 1

Governance always precedes execution.

## Law 2

Reality is never modified to satisfy a model.

Models are modified to better represent reality.

## Law 3

Planning is never presented as execution.

Specifications are not products.

Designs are not manufacturing.

Source code is not deployment.

Ideas are not completion.

## Law 4

Evidence outweighs confidence.

Confidence without evidence has no governing authority.

## Law 5

Determinism outweighs novelty.

Predictable systems are more valuable than surprising systems.

## Law 6

The platform remains understandable.

Complexity should be organized rather than hidden.

## Law 7

Every permanent system should become easier to extend over time.

Architecture should compound.

Technical debt should not.

## Law 8

Every release should increase trust.

If a feature weakens trust, it does not belong in Solomon.
# Final Declaration

Solomon is an attempt to engineer trustworthy intelligence.

Not by making machines appear human.

But by making reasoning observable.

Making assumptions visible.

Making evidence explicit.

Making uncertainty measurable.

Making execution governed.

If this project succeeds, users should not trust Solomon because it sounds intelligent.

They should trust Solomon because they can understand why it reached every conclusion.

That is governed intelligence.

That is Solomon.

Architecture Diagram

The following diagram summarizes Solomon’s intended ecosystem architecture.

User / Operator
      │
      ▼
Voice / Text Interface
      │
      ▼
Solomon Runtime
      │
      ├── Governance Engine
      │
      ├── Decision Engine
      │
      ├── Truth Envelope Generator
      │
      ├── Audit Ledger
      │
      ├── Project Twin Runtime
      │
      └── Build Tree Runtime
      │
      ▼
Governed Nodes
      │
      ├── CodeGen
      │     └── Software Project Twins
      │
      ├── Fabrication
      │     └── Engineering / Manufacturing Project Twins
      │
      ├── CRM
      │     └── Operational / Merchant Project Twins
      │
      ├── Titan
      │     └── Creative Project Twins
      │
      └── Kingmaker
            └── Sovereign Operator Environment
      │
      ▼
Shared Infrastructure
      │
      ├── Offline-First Storage
      ├── Provider Abstraction
      ├── Local AI / Optional Cloud AI
      ├── Governance Proofs
      ├── Packaging Runtime
      └── Diagnostics

Solomon is the governed intelligence layer.

Nodes provide specialized capability.

Project Twins preserve governed work.

Build Trees expose execution.

Truth Envelopes expose certainty.

Audit records preserve accountability.

⸻

Repository Layout

The repository is organized around Solomon’s local-first governed runtime.

TSS/
├── app/
│   └── Frontend application and user interface surfaces.
│
├── server/
│   └── Backend runtime, routes, storage, governance, and orchestration logic.
│
├── desktop/
│   └── Electron desktop packaging, assets, launchers, and packaged runtime support.
│
├── contracts/
│   └── Shared TypeScript contracts and cross-runtime type definitions.
│
├── tests/
│   └── Governance proofs, runtime validation, smoke tests, and acceptance tests.
│
├── docs/
│   └── Internal architecture notes, scope locks, doctrine, and engineering reports.
│
├── db/
│   └── Database schema and persistence assets.
│
├── scripts/
│   └── Utility scripts, diagnostics, validation helpers, and setup automation.
│
├── node-packs/
│   └── Modular node assets and future node packaging support.
│
├── assets/
│   └── Static assets, branding, icons, and runtime media.
│
├── package.json
│   └── Root package scripts and repository-level commands.
│
├── README.md
│   └── Project constitution, North Star, and engineering doctrine.
│
└── .gitignore
    └── Repository exclusion rules for generated artifacts and local-only files.

Generated artifacts should not be committed.

Examples include:

* node_modules/
* dist/
* build/
* .test-runtime/
* installers
* packaged binaries
* local databases
* logs
* environment files

⸻

Getting Started

The following commands are intended for local development and validation.

1. Clone Repository

git clone https://github.com/ronininc/TSS.git
cd TSS

2. Install Dependencies And Build (Node 22.13+, 24 LTS recommended; see SETUP.md)

./install.sh        (or: start Ollama, then npm run setup)

3. Launch

npm run desktop:run

4. Run Governance Proofs

npm run solomon:readiness:controlled-validation

npm run solomon:readiness is the public-release gate; on a fresh clone it exits with RELEASE_GATE_HOLD until the supervised proofs exist.

Additional governed voice proof:

npm run solomon:voice-governance-proof

5. Package Desktop Runtime

npm run package:test

This builds, packages and smoke-tests the desktop runtime for the host OS (macOS, Windows or Linux).

6. Expected Validation Path

A clean development validation should eventually support:

npm run setup
npm run solomon:readiness
npm run package:test

A feature is not considered ready unless it survives the relevant validation path.

⸻

Document Version

README Constitution Version: v1.0

Current Milestone: August 2 Flagship

Latest Verified Proof: GOVERNED_VOICE_WORKFLOW_PASS

Document Status: Active governing doctrine

Maintainer: Ronin Inc.

⸻

Changelog

v1.0 — August 2 Flagship Constitution

Established README as the governing project constitution.

Added:

* Solomon mission
* Reality Model
* Governance doctrine
* Truth Envelope doctrine
* Project Twin doctrine
* Digital Twin doctrine
* Build Tree doctrine
* Node architecture
* Titan architecture
* Kingmaker architecture
* August 2 North Star
* Repository standards
* Contribution doctrine
* Operator doctrine
* Architecture diagram
* Repository layout
* Getting Started instructions
* Licensing note
* Glossary

This version defines Solomon as a Governed Intelligence Platform rather than a chatbot, autonomous agent, or generic AI wrapper.

⸻

Licensing

Solomon is developed by Ronin Inc.

Unless otherwise stated in a separate license file, all rights are reserved.

The repository, source code, documentation, architecture, terminology, product doctrine, and related materials are proprietary to Ronin Inc.

Use, copying, modification, distribution, resale, sublicensing, or commercial deployment is not permitted without explicit written authorization from Ronin Inc.

Third-party dependencies remain governed by their respective licenses.

Future licensing terms may be formalized in a dedicated LICENSE file.
