# SOLOMON × HERMES — APPENDAGE ADAPTER: DEEP RESEARCH PLAN (#6)

- **Date:** 2026-08-13
- **Branch:** feature/oss-procurement-wave1
- **Status:** RESEARCH PLAN (pre-design)
- **Predecessors:** transplant half done + proven (#3/#4/#5); this is the *appendage* half of the dual-mode doctrine.
- **Cloned reference:** `…/scratchpad/hermes-agent` (MIT, Python core + TS desktop)

---

## 0. Objective

Determine, with evidence, how to run the **whole Python Hermes runtime as a governed augmentation appendage** under Solomon — heavy agentic lifting (60+ tools, subagents, MCP), **autonomy OFF**, **every side-effect through Solomon's policy engine + device-action evidence square + fail-closed**, **egress pinned** — and produce (a) an adapter design spec and (b) a **Go / No-Go** recommendation. Research only; no adapter is built here, and no Hermes autonomy is enabled at any point.

---

## 1. The central question (everything serves this)

> **Can we govern every Hermes tool call from OUTSIDE the Python process (WRAP), or must we fork Hermes to intercept its tool dispatch (PATCH)?**

- **Wrap** — arm's length, upstream stays clean, low maintenance. Doctrine-preferred ([[tss-sovereign-augmentation-doctrine]]).
- **Fork** — full control but drifts from a fast-moving upstream; high maintenance; weakens the "arm's length" boundary.

The most promising wrap hypothesis to test (Track B): **invert the tool surface** — disable Hermes's native side-effectful tools and expose *only Solomon-provided MCP tools* that call back into Solomon's governed lane. Then Hermes may reason/plan/read, but every side-effect is a Solomon tool, governed by construction, no fork. Track B either proves this or forces a fork reassessment. **This gates the entire design.**

---

## 2. Research tracks

Each track: the question · where to look in the cloned Hermes tree · what a good answer looks like · the decision it unblocks.

| # | Track | Investigate (Hermes paths) | Good answer | Decides |
|---|---|---|---|---|
| **A** | **Invocation boundary** — cleanest headless seam to hand Hermes ONE task + stream results | `tui_gateway/server.py` (JSON-RPC methods), `hermes_cli/web_server.py` (`/api/*`, WS), `mcp_serve.py` (Hermes-as-MCP-server), `cli.py` / `batch_runner.py` (one-shot), `hermes_bootstrap.py` | A documented headless entrypoint accepting task+config, streaming events, runnable as a subprocess Solomon owns | Adapter transport (MCP client / HTTP / stdio subprocess) |
| **B** | **Governance interception** (THE question) — where Solomon gates allow/deny per tool call, without forking | `tools/registry.py` (register/dispatch), `agent/tool_executor.py` (`_run_agent_tool_execution_middleware`, `_ConcurrentToolAuthorizationGate`), MCP tool routing, tool allowlist/disable config | A config/hook that (a) restricts Hermes to an allowlist and (b) routes side-effects to Solomon (MCP-tool-inversion). If none → fork required | **Wrap vs fork; whole feasibility** |
| **C** | **Autonomy lockdown** — prove cron / self-improvement / background loops are OFF and can't self-enable | `cron/`, `hermes_state*.py` (persisted schedules/skills), `agent/iteration_budget.py`, closed-loop memory-graph persistence, the separate `hermes-agent-self-evolution` (DSPy/GEPA) repo | An enumerated set of config flags + a startup assertion Solomon sets that provably disables all self-driving behavior | Autonomy-off config contract ([[tss-autonomy-release-gate]]) |
| **D** | **Egress pinning** — run fully local / route network through Solomon's governed lane; model provider → local | `providers/` profiles (ollama/local/nvidia `base_url` overrides — NVIDIA_BASE_URL already supports local NIM), `tools/` web_*/tts/transcription, Nous Portal toggles, offline mode | Config that points the model at Solomon's local endpoint / the inference ladder, disables or proxies web tools through the native-internet lane, no direct outbound | Egress contract ([[tss-data-egress-security-model]]) |
| **E** | **Tool capability mapping** — which of 60+ tools to expose; each mapped to a policy verdict | enumerate `tools/registry.py` + `tools/*.py`; classify read-only / side-effect / egress / code-exec / filesystem | A tool→verdict matrix (allow / allow-with-attestation / hard-deny) + the first-cut allowlist | Policy-schema entries for Hermes tools (feeds adoption-plan §2) |
| **F** | **State / tenancy / data boundary** — keep HERMES_HOME + memory graph per-tenant and leak-free; keep customer data out of persistent memory | `hermes_state*.py`, HERMES_HOME layout, memory-graph store, per-session isolation/reset | An ephemeral or per-tenant-scoped HERMES_HOME strategy; a rule that customer data never persists in Hermes memory | Data-boundary contract ([[tss-per-node-data-layer]]) |
| **G** | **Result → evidence** — map Hermes outputs into the Truth Envelope (display vs certification) | Hermes artifact/output format + streaming event schema (from Track A) | A mapping Hermes events → Solomon evidence cards (display); certification stays Solomon-side | Evidence integration (`answer-evidence.ts`, `GroundedResponsePacket`) |
| **H** | **Runtime footprint & placement** — can it run on 8GB M3 with Solomon + Ollama, or must it be offloaded? | `uv`/constraints, `docker-compose*.yml`, `Dockerfile`, memory footprint, the "runs on a $5 VPS / serverless" intent | A placement rec (local venv / docker / remote mesh node) + a resource budget | Where the appendage runs ([[tss-solomon-mesh-distributed-compute]], [[tss-voice-naturalness-hardware-tiers]]) |
| **I** | **Licensing / vendoring / provenance** — clean adoption for the OSS audit | pin a commit; MIT notice; **transitive** dependency licenses of the 4137-file Python tree; install method (submodule / pip / docker) | A vendoring method + a transitive-license audit result | Whether it clears the permissive-gate at the *dependency* level, not just Hermes-MIT ([[tss-oss-procurement-plan]]) |

---

## 3. Method

- **Parallel Explore agents** over the cloned tree, one per track (A–I), each returning a `file:line` findings report — the same approach that produced the transplant isolation map.
- **Two prototype spikes** for the feasibility gates, run before the rest:
  - **Spike B** — stand up `hermes serve` headless and attempt an **MCP-only tool surface** (native side-effect tools disabled; a dummy Solomon MCP tool is the only writer). Does Hermes plan through it?
  - **Spike D** — point the provider at local Ollama and run a task fully **offline** (no outbound). Does it complete?
- **Cross-check** every finding against Solomon's real governance seams: policy engine (the right-hands/wrong-hands gate), device-action evidence square, credential vault, data-egress model, the new inference ladder, fail-closed.

---

## 4. Risks / kill-criteria (decide NO-GO honestly)

- **B fails** — no external governance hook AND MCP-tool-inversion doesn't hold → fork required → likely **NO-GO** (fork drift vs. building only the needed subset natively).
- **I fails** — AGPL/GPL **transitive** Python deps that can't be excluded → dependency-level license fail → **NO-GO as a shipped dependency** (may still run as an isolated remote service the product only calls over the network).
- **H fails** — can't fit the hardware budget locally AND remote placement would violate egress → appendage is constrained to specific deployments, not the default.
- **C fails** — autonomy can't be provably disabled → **NO-GO** (violates [[tss-autonomy-release-gate]] outright).

Any single NO-GO is reported plainly, not worked around — the transplant (#3/#4) already delivers the core voice value without the appendage.

---

## 5. Deliverables

1. **Findings dossier** (tracks A–I, file:line grounded).
2. **Wrap-vs-fork decision**, with the Spike B/D evidence.
3. **Adapter design spec** — transport, governance interception, autonomy-off config, egress contract, tool→verdict allowlist, data boundary, evidence mapping, placement.
4. **Go / No-Go recommendation** + first-cut scope if Go.

---

## 6. Sequencing

**Spikes B + D first** (they gate feasibility) → **A, C, E, F** in parallel → **G, H, I** → **synthesis + decision**. Stop early on any kill-criterion.

---

## 7. Non-goals

- NOT building the adapter (this is research → design).
- NOT enabling any Hermes autonomy at any point, even in spikes.
- NOT routing customer/tenant data into Hermes during research.
- NOT committing to Hermes as a dependency before the transitive-license audit (Track I) clears.
