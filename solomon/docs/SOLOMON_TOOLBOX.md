# Solomon Toolbox — Candidate Tools & Repos to Accelerate the Build

> **What this is.** A scouting list of external tools/repos that could make Solomon (ronininc/TSS)
> easier and faster to finish. Every entry was verified against a live source and judged against
> Solomon's own doctrine (local-first, offline-first, deterministic, governed providers, "no fake
> claims"). It began as a **candidate list**; five entries are now built as governed capabilities in
> Solomon (see **Build status**) with passing proofs, while the rest remain candidates. Per Law 3,
> planning is never presented as execution — live execution for the built capabilities stays operator-gated.
>
> **Scope note.** This doc lives in `ronininc/TSS` (Solomon), where it belongs. It was briefly tracked in
> a scratch branch of `ronininc/oro-talent` during the initial verification and has since been relocated here.
>
> **Verified:** 2026-08-22. Star counts and license facts are point-in-time — reconfirm before adopting.

---

## How to read this

Each candidate carries a **verdict**, its **verified facts** (license / stack / source), the **Solomon
node(s)** it maps to, and its **caveats**. This mirrors Solomon's Truth-Envelope discipline: never a bare
recommendation — always the evidence and the risk beside it.

| Verdict | Meaning |
|---|---|
| ✅ **ADOPT** | Strong fit, license-clean, maps to an active node or a known blocker. Spike it. |
| 🟡 **ADAPT / ARMS-LENGTH** | Useful, but with a real caveat (license, cloud dependency, or off-mission). Use the safe subset. |
| 🔬 **REFERENCE** | Study the architecture; don't necessarily integrate. |
| ⛔ **HOLD / AVOID** | Off-mission or blocked (usually a licensing trap for a proprietary platform). |

**License traffic light** (Solomon is proprietary — Ronin Inc, all rights reserved, so copyleft matters):
- 🟢 **MIT / Apache-2.0** — safe to integrate/link into proprietary code.
- 🟠 **GPL-3.0** — arms-length only (run as a separate, unmodified tool; do not link/derive).
- 🔴 **AGPL-3.0** — arms-length only *and* the network-service clause bites; avoid embedding or serving.
- ⚫ **Source-available / company fee** — avoid for a company build unless the fee is accepted.

---

## Part A — The tools from the scouting reel (+ the operator's addition)

Quick verdict table, then a card per tool. #6 (camofox-browser) is the operator's "one more to add."

| # | Tool | Repo | License | Verdict | Best Solomon home |
|---|---|---|---|---|---|
| 1 | HyperFrames | `heygen-com/hyperframes` | 🟢 Apache-2.0 | ✅ ADOPT | Titan video adapter · CodeGen · merchant media |
| 2 | Open-Generative-AI | `anil-matcha/open-generative-ai` | 🟢 MIT | 🟡 ADAPT (local engines only) | Titan image/video adapter |
| 3 | Claude Ads | `AgriciDaniel/claude-ads` | 🟢 MIT | ✅ ADOPT | CRM / merchant-services vertical |
| 4 | Vibe-Trading | `HKUDS/Vibe-Trading` | 🟢 MIT | 🟡 ADAPT — provider (Trading/Finance vertical) | Trading/Finance vertical · governed-agent pattern |
| 5 | Fincept Terminal | `Fincept-Corporation/FinceptTerminal` | 🔴 AGPL-3.0 | 🟡 ARMS-LENGTH | Standalone finance-data tool |
| 6 | camofox-browser | `jo-inc/camofox-browser` (engine: `daijro/camoufox`) | 🟢 MIT (engine 🟠 MPL-2.0) | 🟡 ADAPT — GOVERNED USE ONLY | Native Internet · Evidence capture · recon verticals |

---

### 1. HyperFrames — ✅ ADOPT  *(the single best fit of the five)*

- **What it is:** an open framework that turns HTML/CSS/JS + media into **deterministic** MP4 video — "write HTML, render video," built explicitly for AI coding agents (Claude Code, Cursor, Gemini CLI, Codex). ~6.6k★ within days of launch.
- **Verified facts:** `github.com/heygen-com/hyperframes` · **Apache-2.0** · Node/JS · same HTML always renders the same video.
- **Maps to:**
  - **Titan** — its first *sovereign, deterministic* video adapter (contrast with the deferred Kling/Runway/Veo/Luma cloud adapters).
  - **CodeGen** — CodeGen already writes HTML/CSS/JS; this makes video just another governed code artifact.
  - **CRM / merchant vertical** — social clips, product demos, ads, animated explainers for client sites; feeds `website-build-standard` / `site-media-fetch`.
- **Why it fits doctrine:** **determinism is a Solomon core principle** ("identical inputs → identical outputs"). A code→video path is auditable and reproducible in a way diffusion video never is. Permissive license, runs locally/offline.
- **Caveats:** it's frame/animation composition, not an actor/avatar generator. Renders can be heavy — treat render as a governed build step with evidence, not a claim.

### 2. Open-Generative-AI — 🟡 ADAPT (local engines only)

- **What it is:** a self-hosted "generation studio" advertising 500+ models (Flux, Kling, Sora, Veo, Nano-Banana), drag-and-drop Workflow Studio. ~7.5k★.
- **Verified facts:** `github.com/anil-matcha/open-generative-ai` · **MIT** · Next.js 14 / React 18.
- **Reality check on "run 200+ models on your own computer, no API bills":** mostly marketing.
  - **Actually local:** `sd.cpp` (bundled — SD 1.5 / SDXL / Z-Image on-device) and `Wan2GP` (a *separate* self-hosted GPU server — Flux, Qwen-Image, Wan 2.2, Hunyuan, LTX video).
  - **Cloud + paid:** the headline names (Kling, Sora, Veo, Nano-Banana, cloud Flux) route through the **Muapi.ai** gateway using **your paid API keys**. The app is a router in front of them.
- **Maps to:** **Titan** image/video adapter.
- **Verdict rationale:** adopt the **local engines** (sd.cpp / Wan2GP) as offline-first Titan adapters. The **cloud router** belongs in Solomon's **governed Provider lane (currently CONFIG-HOLD)** — never in the offline core and never a hidden internet call.

### 3. Claude Ads — ✅ ADOPT  *(directly monetizable for the merchant vertical)*

- **What it is:** a Claude Code **skill** for paid-media audits — 250+ checks across 12 ad platforms (Google, Meta, YouTube, LinkedIn, TikTok, Microsoft, Apple, Amazon, Reddit, Pinterest, Snapchat, X), weighted 0–100 scoring, prioritized action plans, campaign/budget/creative planning.
- **Verified facts:** `github.com/AgriciDaniel/claude-ads` · **MIT** · source-grounded audits with **dated evidence and explicit confidence**, **deterministic scoring**, **versioned JSON reports**, **capability-gated account changes**.
- **Maps to:** **CRM / merchant node** and the lead-gen / agency business — which the README names as Solomon's *first launch use case*. Runs a $1,500-class audit in ~10–15 min.
- **Why it fits doctrine — unusually well:** "dated evidence + explicit confidence + deterministic scoring + capability-gated changes" is effectively **Truth Envelope + governance + operator authority** already. Wrap its outputs in Solomon's Truth Envelopes/audit nodes and it becomes a governed revenue engine, not just a plugin.
- **Caveats:** connecting real ad accounts touches live credentials (a Solomon "connector write" — needs operator authority + confirmation). Several near-identical forks exist; pin `AgriciDaniel/claude-ads` (or vet a specific mirror) and check the version.

### 4. Vibe-Trading — 🟡 ADAPT — provider for the Trading/Finance vertical

- **What it is:** "your personal trading agent" — natural language → strategies, backtests, multi-agent debates. From **HKUDS** (HKU Data Science lab, the LightRAG group — reputable). ~31.5k★.
- **Verified facts:** `github.com/HKUDS/Vibe-Trading` · **MIT** · Python 3.11+/FastAPI + React 19 · **runs local via Ollama** (external LLM keys optional) · exposes an **MCP server with 74+ tools** · architecture includes **grounding gates (validate instrument identity + price evidence)**, a tool registry, swarm/parallel agents, **persistent memory**, and a **governance layer with audit ledgers**.
- **Verdict rationale:** the **Trading/Finance vertical is now on the roadmap (Part F)**, so this is reclassified from reference to provider. Its **MCP server (74+ tools)** becomes an optional *governed provider* feeding the vertical's Decision Engine / finance Digital Twin, and its **grounding-gate + audit-ledger** architecture is the reference for the vertical's own governed-agent loop. Guardrails hold: Solomon keeps governance/authority; market data enters only as evidence (never invented); **simulation ≠ execution**; any real order is operator-authorized, capability-gated, and audited — Solomon does not place trades autonomously.

### 5. Fincept Terminal — 🟡 ARMS-LENGTH (license + off-mission)

- **What it is:** a "free Bloomberg alternative" — 423k+ instruments, 37 built-in AI agents, institutional charting.
- **Verified facts:** `github.com/Fincept-Corporation/FinceptTerminal` · **AGPL-3.0** · C++20 + Qt6 with embedded Python.
- **The blocker — license:** **AGPL-3.0 is strong copyleft with a network clause.** Linking it into Solomon's proprietary code — *or* running it as a service others can reach — would obligate Ronin Inc to publish the corresponding source under AGPL. That is incompatible with Solomon's "all rights reserved" posture.
- **Verdict rationale:** only usable as a **separate, unmodified operator tool** (an analyst runs the app themselves), never embedded. Also off Solomon's current verticals (finance/crypto). Lowest priority of the five.

### 6. camofox-browser — 🟡 ADAPT — GOVERNED USE ONLY  *(operator's addition)*

- **What it is:** an anti-detection **browser server for AI agents** — a Node.js REST API + **MCP server** wrapping the **Camoufox** engine, giving agents a real, JS-capable browser to scrape sites, research competitors, and automate workflows "without getting blocked." ~7.5k★, npm `@askjo/camofox-browser` v2.4.6.
- **Verified facts:**
  - Wrapper: `github.com/jo-inc/camofox-browser` · **MIT** · Node.js · REST + MCP (connects Claude Desktop / Cursor / VS Code) · Playwright/Puppeteer drop-in · multi-session isolated contexts + persistent profiles.
  - Engine: `github.com/daijro/camoufox` · **MPL-2.0** · a Firefox fork that spoofs fingerprints **at the C++ level** (navigator, WebGL, screen, fonts, WebRTC, timezone/locale), **Playwright-compatible API**, Python-driven, low RAM.
- **Maps to:**
  - **Native Internet** — a real browser for governed web retrieval (renders JS-heavy pages a plain fetch can't).
  - **Evidence & Screenshot Workspace** — render + capture live pages as task-shaped evidence with truthful capture-state.
  - **Recon / lead-gen verticals** — `profiler`, `business-profile-recon`, `custom-lead-generator`, `site-media-fetch`, `wholesale-real-estate` all already do authorized public-business web recon; a controllable browser makes that reliable.
- **License note:** wrapper MIT (clean); engine MPL-2.0 is weak/file-level copyleft and used here as a **separate browser process/binary**, not linked into Solomon's code — so MPL is fine at arms length.
- **⚠️ The doctrine tension — be honest about it.** Camoufox's core pitch is **evasion**: "bypass Cloudflare, avoid detection," fingerprint spoofing. Solomon's Native Internet doctrine is the *opposite posture* — **operator-approved** fetches, **fail closed** on unapproved targets, **evidence + audit hash** on every retrieval, "governed internet usage," **no hidden internet calls.** Ungoverned evasion also carries ToS/legal risk, and Solomon's recon skills are explicitly *public business data only, never fabricated.*
- **Verdict rationale — where it's legitimately useful:** the valuable, defensible capability is *"give agents a real browser to render + screenshot pages the recon/evidence skills need."* Adopt it **only inside** the Native Internet governance: operator-approved targets, audited fetches, truthful evidence capture, respect robots/ToS, public data only.
  - **Do not** use fingerprint-spoofing to defeat access controls, log-in walls, or sites that prohibit automated access.
  - **Reach for it selectively:** the system **Chromium + Playwright** already in the toolchain covers most legitimate render/capture needs with no evasion at all. Use Camoufox's anti-detection only where a bot-wall blocks *legitimate, operator-authorized* public-data retrieval — and even then, governed and logged.

---

## Part B — Additional repos that map to Solomon's nodes & blockers

Found while scouting; each attacks a *named* Solomon blocker or priority. All verified license + fit.

| Repo | License | ✅/🟡 | Attacks | Why |
|---|---|---|---|---|
| **LocalAI** `mudler/LocalAI` | 🟢 MIT | ✅ | *External-Provider CONFIG-HOLD* | Local engine speaking OpenAI/Anthropic/Ollama/ElevenLabs APIs; no GPU required. A governed **local provider** so reasoning need not depend on cloud keys. |
| **Ollama** `ollama/ollama` | 🟢 MIT | ✅ | *External-Provider CONFIG-HOLD* | Simplest local-LLM runtime; already the de-facto backend the voice/agent stacks target. |
| **whisper.cpp** `ggml-org/whisper.cpp` | 🟢 MIT | ✅ | *Priority 2: Native Voice (DEFERRED)* | Offline speech-to-text, <200 MB RAM. Sovereign STT for the mic→runtime loop. |
| **Kokoro TTS** `hexgrad/kokoro` | 🟢 Apache-2.0 | ✅ | *Priority 2: Native Voice (DEFERRED)* | 82M offline neural TTS, **weights + code Apache-2.0** (commercial-safe). Use this — **Piper was archived Oct 2025**. |
| **Motion Canvas** `motion-canvas/core` | 🟢 MIT | ✅ | *Titan / merchant media* | Code-driven (TypeScript) animation & data-viz video; MIT-clean complement to HyperFrames. |
| **Aleph / OpenAleph** `alephdata/aleph` | 🟢 MIT | ✅ | *Digital Twin entity resolution · profiler recon* | Document/entity graph search (OCCRP). Already named in Solomon's stack doctrine; feeds Twin entity/relationship resolution and `profiler`/`custom-lead-generator`. |
| **ComfyUI** `comfyanonymous/ComfyUI` | 🟠 GPL-3.0 | 🟡 | *Titan local image/video* | Node-based local generation workflow — conceptually mirrors **Build Trees**. **GPL-3.0 + `custom_nodes` are derivative works** → arms-length only, like Fincept. |
| ~~Remotion~~ `remotion-dev/remotion` | ⚫ Source-available | ⛔ | — | React video-as-code, but **requires a paid company license above 3 employees**. A trap for Ronin Inc — prefer HyperFrames / Motion Canvas. Listed so it isn't picked up by mistake. |

**The sovereign voice + provider stack** (offline, license-clean, directly closes two blockers):
`whisper.cpp` (STT) → `LocalAI`/`Ollama` (governed local reasoning) → `Kokoro` (TTS). This is the offline-first
answer to both *"External Provider Reasoning is CONFIG-HOLD"* and *"Native voice is DEFERRED pending local
hardware proof."*

---

## Part C — Doctrine guardrails (apply to every candidate)

1. **License before integration.** 🟢 MIT/Apache = link freely. 🟠 GPL / 🔴 AGPL = arms-length, never linked or served (Fincept, ComfyUI). ⚫ company-fee = avoid (Remotion). Solomon is proprietary; a copyleft dependency can force source disclosure.
2. **Offline-first is the core; cloud is a governed Provider.** Any tool that calls a cloud API (Muapi.ai, cloud LLMs, hosted render) is a **Provider on CONFIG-HOLD**, not part of the offline core — and never a hidden internet call. Prefer the local engine every time one exists.
3. **Every tool output rides inside a Truth Envelope + audit node.** A tool that emits bare numbers or claims — Fincept prices, Claude-Ads "wasted spend," a generated render — must carry **source + status** (`verified` / `modeled` / `pending`) before Solomon presents it. Never a bare number.
4. **Planning ≠ execution.** Adding a tool here is a *plan*. It's only "adopted" once a governance proof shows it working in Solomon's real environment. No fake PASS.
5. **Connector writes need operator authority.** Anything that mutates a live account (Claude Ads touching real ad accounts) requires explicit operator confirmation, per Solomon's authority model.

---

## Part D — Recommended sequence (highest ROI first)

1. **Spike HyperFrames in CodeGen.** Gives Titan its first sovereign, deterministic video adapter *and* feeds the client-site/media skills. License-clean, best doctrine fit, immediate merchant value.
2. **Wire Claude Ads into the merchant/CRM vertical** as a paid audit service; wrap its (already evidence-dated) outputs in Truth Envelopes. Revenue in the first launch vertical.
3. **Stand up the sovereign voice + provider stack** — `LocalAI`/`Ollama` + `whisper.cpp` + `Kokoro`. Chips directly at the two biggest blockers (External-Provider CONFIG-HOLD, Native-Voice DEFERRED).
4. **Adopt Open-Gen-AI's local engines** (`sd.cpp`/`Wan2GP`) as a Titan image adapter; gate its cloud router into the Provider lane.
5. **Evaluate Aleph** for Digital Twin entity graphs + profiler recon.
6. **Stand up the Trading/Finance vertical (Part F)** — adopt Vibe-Trading's MCP as a governed provider + its grounding-gate/audit-ledger as the reference loop; Fincept stays arms-length data (AGPL). **Hold** ComfyUI (GPL, arms-length), Remotion (fee).

---

## Part E — Operator's "one more to add"

- [x] **camofox-browser** — received and slotted in as tool **#6** in Part A. Verdict: 🟡 ADAPT — governed use only (real-browser render/capture for Native Internet + recon; the anti-detection/evasion framing is kept inside Solomon's operator-approved, audited internet governance).

Have more? Drop the name or link and it'll be verified (license / stack / self-hostable) and slotted in with a verdict, the same way.

---

## Build status (what's actually been built in Solomon)

Four of these are no longer just candidates — they are built as **governed in-server capabilities in `ronininc/TSS`**, each with a passing deterministic proof (draft PRs, operator-review-pending; live execution stays operator-gated):

| Tool | TSS capability | Proof | PR |
|---|---|---|---|
| HyperFrames | `media.hyperframes_video` adapter | 13/13 PASS | TSS #92 |
| Claude Ads | `PAID_MEDIA_AUDIT` (BUSINESS lane) | 10/10 PASS | TSS #92 |
| Open-Gen-AI | `media.open_gen_image` adapter | 15/15 PASS | TSS #93 |
| camofox | `browser.camofox_capture` adapter | 9/9 PASS | TSS #93 |

The rest remain candidates (Vibe-Trading/Fincept map to the vertical below; LocalAI/Ollama/whisper.cpp/Kokoro/Aleph/Motion Canvas are next-up per Part D).

---

## Part F — Trading / Finance vertical (new)

Added at the operator's direction. Solomon gains a **Trading/Finance vertical** — a governed decision/twin domain for markets, alongside the merchant (CRM) and real-estate verticals. It is a **governed analysis + operator-authorized execution** domain, never an autonomous trader.

**Home in the architecture:**
- **Decision Engine** — probabilistic reasoning (the README's own example domain: forecasting, pricing, investment decisions): possible futures + confidence, never false certainty.
- **Digital Twin** — a finance/market twin for simulation *before* any real action (simulation is never confused with reality).
- **Connector + access lane** — any brokerage write reuses the same `connector_write` permission grant + three-mode access (CORPORATE approves) + audit ledger the merchant lane already uses.

**Non-negotiable guardrails (Solomon doctrine applied to markets):**
- **Never invent market facts** — prices, fills, PnL, performance enter only as verified evidence in a Truth Envelope; unknown stays unknown.
- **Simulation ≠ execution** — backtests and projections are drafts; no order is placed without explicit operator authorization.
- **No autonomous trading** — every real order is operator-confirmed, capability-gated (a `connector_write`-class action), and audit-logged. Solomon proposes; the operator disposes.
- **Provider, not authority** — external market data / LLM reasoning are governed providers (CONFIG-HOLD until unlocked), never a hidden call.
- **Suitability + honesty** — recommendations carry evidence-strength + change-mind conditions; nothing is framed as guaranteed return.

**Tools mapped to the vertical:**
- **Vibe-Trading** (`HKUDS/Vibe-Trading`, MIT) — optional **MCP provider** (74+ tools: data / backtest / analytics) **and** the **reference architecture** for the vertical's governed-agent loop (its grounding gates + audit ledger mirror Solomon's own).
- **Fincept Terminal** (`Fincept-Corporation/FinceptTerminal`, **AGPL-3.0**) — **arms-length data source only**: the AGPL copyleft still blocks embedding, so run it as a separate operator tool feeding evidence in, never linked into Solomon.

**Status:** roadmap entry + tool mapping only — **no trading code built yet**. A trading capability is a regulated build; it will be scaffolded as a governed capability (the same way Claude Ads was) on an explicit go-ahead.

---

## Verification log

| Item | Source(s) | Confirmed |
|---|---|---|
| Solomon architecture, nodes, blockers, doctrine | `ronininc/TSS` README (SHA `06fa55c…`) | ✅ read in full |
| HyperFrames | github.com/heygen-com/hyperframes; HeyGen help/site | Apache-2.0, deterministic HTML→MP4, agent-built |
| Open-Generative-AI | github.com/anil-matcha/open-generative-ai (README) | MIT; local sd.cpp/Wan2GP vs Muapi.ai cloud router |
| Claude Ads | github.com/AgriciDaniel/claude-ads | MIT; 250+ checks, dated evidence, deterministic scoring |
| Vibe-Trading | github.com/HKUDS/Vibe-Trading (README) | MIT, 31.5k★, local-capable, MCP 74+ tools, audit ledger |
| Fincept Terminal | github.com/Fincept-Corporation/FinceptTerminal; cybernews | AGPL-3.0, C++/Qt6+Python |
| camofox-browser + Camoufox | github.com/jo-inc/camofox-browser; github.com/daijro/camoufox; camoufox.com | wrapper MIT, engine MPL-2.0; MCP + Playwright-compatible; C++ fingerprint spoofing |
| LocalAI / Ollama / whisper.cpp / Kokoro | project repos + 2026 local-voice-stack guides | MIT / MIT / MIT / Apache-2.0; Piper archived Oct-2025 |
| Motion Canvas vs Remotion | remotion.dev license FAQ; comparisons | Motion Canvas MIT; Remotion company-fee >3 employees |
| Aleph | github.com/alephdata/aleph (OCCRP) | MIT |
| ComfyUI | github.com/comfyanonymous/ComfyUI LICENSE | GPL-3.0 (custom_nodes derivative) |

*Not verified this run:* whether any of these actually pass a Solomon governance proof (none run — that's the
next step, not a claim here). Star counts/licenses are point-in-time (2026-08-22); reconfirm before adopting.
