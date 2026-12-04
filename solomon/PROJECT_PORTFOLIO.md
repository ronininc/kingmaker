# Ronin Inc — Project Portfolio

> A complete, honest inventory of the work built under the Ronin Inc / **Solomon** program:
> the flagship sovereign AI operating system, the paying products that run on it, and the
> library of reusable capabilities that let one operator build like a studio.
>
> **The through-line:** local-first sovereignty, governed execution, and a "**no fake PASS**"
> engineering doctrine — nothing is ever claimed done unless it is proven in its real environment.
> That discipline is why the work below is worth showing: the status labels are real.

_Last compiled: 2026-09-11 · Solomon OS `v1.0.0-rc1`_

---

## At a glance

| | |
|---|---|
| **Flagship** | Solomon OS — a sovereign, local-first AI operating system (`v1.0.0-rc1`) |
| **Shipping products** | Ronin App Forge ($500/mo) · Ronin Lead Engine ($200/mo) — both paywalled, Stripe-billed |
| **Capability library** | 25+ reusable skills/engines: website builds, lead-gen, media production, security, real estate, retail |
| **Subsystems** | ~40 engine domains under one governed runtime (voice, twin, perception, media, connectors…) |
| **Proof harness** | 389 declared proof commands · **337 PASS / 0 FAIL / 52 deferred** (source-tree matrix) · 160+ proof scripts |
| **Packaging** | Private macOS packaged runtime: **PASS** · one-command install · device-adaptive provisioning |
| **Engineering ethos** | Deterministic-first · fail-closed on missing proof · hash-chained audit of every action |

**Status legend used throughout**

- ✅ **Proven** — demonstrated end-to-end in its real environment.
- 🟢 **Built & governed** — implemented, tested, and gated; awaiting a live-account/hardware proof.
- 🧭 **Roadmap** — designed and scoped; not yet built.

---

## 1. Solomon OS — the flagship

**What it is:** Ronin Inc's sovereign, local-first operating system for turning human intent into
understood context, selectable paths, generated tools, manipulable visual experiences, audited
execution, and learned outcomes. It runs on the operator's own machine (down to an 8 GB box),
reaches the internet only through a single governed path, and never pretends an action happened
that didn't.

**The core loop**

```
operator intent
  → evidence & context assembly
  → governance & threat containment
  → path recommendations & operator choice
  → CodeGen construction
  → Titan-stack testing & rendering
  → task-shaped live evidence
  → audited execution
  → Twin & knowledge feedback
  → next operator intent
```

Business operations are the first launch use case — not the boundary of the system.

### The engines (each a substantial subsystem)

| Engine | What it does | Status |
|---|---|---|
| **Digital Twin Engine** | Maps a conversation + its evidence into people, orgs, projects, assets, machines, timelines, causal relationships, scenarios, projections, and uncertainty. Create / save / restore / project / export — without re-running research. | ✅ Proven |
| **Decision Engine / Truth Envelope** | Every output passes: validate → verdict reconcile → evidence ceiling → append-only ledger + Merkle → signed certificate → replay. The spine that makes execution auditable. | ✅ Proven |
| **Governance & security rails** | Hash-chained ledger, threat containment, fail-closed defaults, connector permission grants, and the **Kingmaker** authorization gate for high-consequence actions. | ✅ Proven |
| **CodeGen (Universal Builder)** | Natural language → real, runnable software, sandboxed and tested, on a sovereign local coder model. Generates the tool, then proves it before use. | ✅ Proven (local model path) |
| **Native-Internet Engine** | The **only** outbound path — SSRF-hardened, allow-listed, DNS-pinned transport with edge failover; every fetched source is evidence-hashed and attached to its Twin. | ✅ Proven |
| **Voice Runtime** | Wake word (sherpa), Silero VAD, Parakeet/Whisper STT, multiple TTS backends, barge-in, and a real conversation-mode toggle. The primary control surface. | 🟢 Built & governed (live-mic QA pending) |
| **Perception** | Task-context camera (MediaPipe holistic), speaker diarization, active-speaker fusion, "what do you see" vision. | 🟢 Built & governed |
| **Titan Media Stack** | Deterministic cinematic + 3D output through Titan, Blender, Godot, ffmpeg, and sovereign video adapters — real `.mp4`/`.glb`, sequenced to fit small hardware, with a mesh-geometry asset-QA gate before commit. | 🟢 Built & governed (GPU/display for full render) |
| **Connector Runtime** | OAuth2 + PKCE token vault feeding Gmail, Calendar, Drive, Docs, Sheets, Contacts; Clover, Shopify, Alibaba, Twilio, Stripe; plus a login-portal automation framework that reuses the operator's real browser sessions. | 🟢 Built & governed (live OAuth/credentials pending) |
| **Knowledge & Memory** | MemPalace store, a local vector engine, and a 24 GB offline library offer — the "second brain." | 🟢 Built & governed (vector recall wiring in progress) |
| **Self-Repair / Immune Engine** | Introspection that *acts*: auto-reverifies transient weaknesses, proposes concrete approvable fixes, and never dead-ends at "no solution." | ✅ Proven (unit-gated) |
| **Reality / Spatial / Temporal Intelligence** | The world-model layers that keep the Twin coherent across space and time. | 🟢 Built & governed |
| **Mesh Distributed-Compute** | Routing brain, peer registry, and worker attestation to run heavy media/motion off the small box. | 🧭 Roadmap (transport wiring) |
| **Fabrication** | STL/CSG topology (Manifold), CAD preview, and gated real-machine actuation. | 🟢 Built & governed |
| **Orb / Holographic Cockpit** | The conversational cockpit: a living "Ronin Atlas" ambient globe, an enlarge-to-dashboard evidence screen, and per-engine visual state (thinking / listening / speaking). | 🟢 Built & governed |
| **Hermes Wrapper** | Permission architecture and sandboxing that lets external apps run as governed "appendages" of Solomon without inheriting its authority. | 🟢 Built & governed |

### Why it's good (the parts that don't show up in a demo)

- **A real proof system, not vibes.** An exhaustive matrix runs 389 declared `solomon:*` / `test:*`
  commands in isolated runtime roots with timeouts, redaction, and exact PASS/FAIL/DEFERRED
  classification: **337 PASS / 0 FAIL / 52 deferred**. Deferrals are documented, not hidden — they
  require live credentials, hardware, or deployment authority nobody has faked.
- **Honesty is enforced in code.** Evidence carries a truthful capture state (`CAPTURED` /
  `NOT_CAPTURED` / `FAILED`); the system may understand, recommend, sandbox, and prepare work
  "without pretending an external mutation occurred."
- **Sovereign by construction.** It runs offline-first on an 8 GB machine by sequencing one heavy
  job at a time and evicting models under memory pressure; the internet is a governed, audited
  privilege, not an assumption.
- **It packages.** A private, ad-hoc-signed macOS runtime passed a real packaged smoke test —
  first-run setup, upload-informed reasoning, governed online evidence, `TESTED` CodeGen output,
  contained node execution, and workspace recovery — with a one-command fresh-clone installer and
  device-adaptive provisioning behind it.

---

## 2. Shipping products

These are productized, paywalled applications that run on the Ronin stack and link from
`ronininc.org` → **Ronin Apps**. Both share one Stripe account and enforce honesty invariants in code.

### 2a. Ronin App Forge — *$500 / month* 🟢

A paywalled **creation platform**: describe an app in plain language and get a **working,
downloadable full-stack app** — data model, auth, and a live preview — assembled entirely from a
self-hosted open-source engine stack.

- **The daisy-chain (all permissive OSS):** NL prompt → **Planner** (Qwen3-Coder) → **BaaS**
  (Supabase migrations or PocketBase) → **Codegen** (OpenHands / Aider, or a built-in
  schema-driven CRUD generator) → **live preview** (Docker sandbox) → **deploy** (Coolify) or a
  downloadable `.zip`. `app-spec.json` is the single contract between every stage.
- **Honesty invariant:** if a stronger engine isn't configured, it says so in the build log and
  falls back to a deterministic generator that always yields a real, runnable app — it never claims
  a result it didn't produce.
- **Commercial spine:** FastAPI, password auth, SQLAlchemy, Stripe Checkout + customer portal +
  webhook entitlement, Dockerized, Postgres-swappable. Works out of the box with **zero** model/BaaS
  config.

### 2b. Ronin Lead Engine — *$200 / month* 🟢

A paywalled lead-generation service: describe your business and target, get **100 money-ranked
B2B / local-business leads per run**, built from free public data and open-source OSINT tooling.

- **The money-lead model:** `(Fit × Trigger × Reachability × AbilityToPay − Friction) × Timing-decay`.
  The score *multiplies*, so a perfect-fit lead with no reachable channel or no live buying trigger
  collapses toward zero — you only pay attention to leads worth reaching.
- **Pipeline that never wastes enrichment:** seed ~400 (Overpass/OSM + Nominatim) → cheap
  Fit×Trigger on all → keep top 150 → enrich only those → full score + compliance → top 100 →
  tier-tabbed XLSX + CSV.
- **Compliance & honesty as hard gates:** an **FCRA** block refuses credit/employment/insurance/
  tenant-screening use; TCPA/CAN-SPAM/DNC stamping; every field carries source + timestamp
  provenance; unreachable contacts are flagged, **never faked**.
- **Commercial spine:** FastAPI, signed-JWT sessions, Stripe billing + webhooks, provenance-stamped
  OSINT orchestration (theHarvester, Photon, maigret/sherlock/holehe, phonenumbers, yt-dlp).

---

## 3. The capability library — building like a studio

Beyond the OS and the two apps, the program includes a library of **reusable, governed capabilities**
— each a productizable engine in its own right. Some are *vertical builders* (they ship client
deliverables); others are *meta-capabilities* (they let the system acquire new abilities safely).

### Vertical builders (client-facing outcomes)

| Capability | What it produces |
|---|---|
| **website-build-standard** | The house website builder — the standard path for a client marketing/business site. |
| **custom-lead-generator** (orosolu.org engine) | "Our version of Owner.com": finds & qualifies local prospects, then auto-runs a deep intelligence + media dive (menu, hours, socials, reviews, brand colors, logo, real photos) into a **Build Brief** that feeds the site builder. |
| **big-box-store** | Full e-commerce sites for high-SKU retailers (200+ items) straight from a POS/inventory export — dedupes messy categories, builds department nav + catalogue search, and generates per-item galleries in-browser. |
| **service-business-website** | Sites tuned for service businesses (contractors, clinics, trades). |
| **cloudflare-ordering-worker** | Turns a static client site into a live ordering + payment backend via a Cloudflare Worker (Stripe/Clover/Square) — no hand-rolled server. |
| **immersive-evidence-workspace** | The signature interactive centerpiece: a futuristic AR workspace where products sit on a holographic table as glowing pedestals you can enter for sourced evidence and media. |
| **movie-gen** | Cinematic/video production from a brief — a deterministic Blender + Godot + ffmpeg path (real `.mp4`/`.glb`, zero neural weights) with an optional neural finish, honest about what will and won't fit the hardware. |
| **social-media-gen** | Multi-platform social content sets — captions written locally, visuals from a deterministic poster/SVG engine — staged for a human-authorized send. |
| **wholesale-real-estate** | Real-estate owner targeting and outreach, on the same identity-resolution spine. |
| **business-profile-recon** & **profiler** | The research layer: verify a real business's facts before writing anything factual, and prove which real business an account/logo/photo/phone belongs to via a 5-test, confidence-scored match. |
| **site-media-fetch** · **spanish-regional-localization** | Supporting builders for media sourcing and regional Spanish localization. |

### Meta-capabilities (the factory line)

| Capability | What it does |
|---|---|
| **coding-gen** | The general software-build workflow: decompose a request, run the build → test → repair loop on the sovereign local coder model, sandbox before render. |
| **custom-tool-builder** | Goal → surveys the real tool registry → builds only the missing tool via the governed CodeGen path → registers it for reuse → drives the outcome. |
| **create-skill-gen** | The skill that *builds* skills — governed self-capability acquisition with a hard authorization gate before anything is promoted to a core ability. |
| **native-capability-extraction** | Ports a capability living in a foreign runtime (a Python app, a vendored tool) into the governed TypeScript spine as a native, proven skill — done repeatedly against the real apps. |
| **penetration-testing** | Authorized security testing behind a signed scope / rules-of-engagement gate, per-action in-scope checks, and a hash-chained audit trail — orchestrating standard tooling, never weaponized payloads. |
| **Solomon operations skills** | Voice-driven operation, Clover merchant operations, flagship driving, proof authoring/running, release, repo hygiene — the runtime's own operating toolkit. |

---

## 4. Supporting infrastructure

- **Distribution & onboarding:** one-command fresh-clone setup (`npm run setup`), device-adaptive
  install that scales every engine to the machine's specs, auto-download of voice models, and
  Windows/macOS launchers + desktop shortcuts.
- **`ronininc.org`** — the storefront that hosts the Ronin Apps section linking to App Forge and
  Lead Engine.
- **SmarterSwipe / Orosolu** — the merchant-operations vertical (POS-to-website, Clover ops) that
  the connector and merchant-governance work is built to serve.
- **160+ proof/build scripts** — a `solomon-*` harness that bootstraps runtimes, validates clean
  installs, and gates every flagship capability with real PASS/FAIL output.

---

## 5. What the status labels actually mean

This portfolio deliberately does **not** flatten everything to "done." The Solomon program tracks its
own honest system map, and that rigor is the point:

- **✅ Proven** work has been demonstrated end-to-end in its real environment.
- **🟢 Built & governed** work is fully implemented, tested, and gated — it is waiting on a live
  account, a credential, a piece of hardware (a mic, a GPU, a merchant sandbox), or deployment
  authority to flip to Proven. The engineering is done; the live proof is the remaining step.
- **🧭 Roadmap** work is designed and scoped but not yet built.

A source-tree proof never substitutes for a hardware/production proof, and no package, connector,
release, or deployment is ever called PASS unless proven in its real environment. **That is what makes
the green labels above trustworthy.**

---

## 6. The one-paragraph version

Ronin Inc has built **Solomon** — a sovereign, local-first AI operating system that runs on an
operator's own machine, reaches the internet only through a single governed and audited path, and
turns plain-language intent into generated, tested, and executed software, media, research, and
merchant operations. On top of that spine sit **two paying products** (an app-building platform and a
money-ranked lead engine) and a **library of 25+ reusable capabilities** that produce client websites,
e-commerce catalogues, cinematic media, social campaigns, security assessments, and real-estate and
merchant outreach — all under the same governance, all refusing to fake a result. The work spans ~40
engine subsystems, a 337-PASS proof matrix, and a packaged desktop runtime, held to a doctrine that
makes every "done" mean *actually done*.
