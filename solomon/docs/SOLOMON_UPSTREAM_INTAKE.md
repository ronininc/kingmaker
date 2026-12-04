# Solomon Upstream Intake — Manifest / SBOM

Mandated by the North Star "MANDATORY UPSTREAM INTAKE". Upstreams were cloned at
pinned SHAs into the git-ignored `.solomon-upstreams/` research directory (never
committed), inspected for source/examples/tests/licenses/maintenance, and — for
each adopted component is separated from Solomon's governance boundary. The
2026-07-20 foundation pass added DimOS and Playwright as bounded adapters; no
physical or browser write capability was enabled by installing them.

No upstream repositories were copied wholesale. Only the smallest maintained API
(Ollama's HTTP structured-output endpoint) was integrated, through a typed
Solomon adapter. No model weights were downloaded or committed; the local Ollama
model cache was reused.

## Pinned upstreams (cloned at intake)

| Component | Repository | Pinned SHA | License | Maintenance | Classification |
|---|---|---|---|---|---|
| Ollama | github.com/ollama/ollama | `4f7786d0baa9085e568c5d48135b5347daaddd8f` | MIT | active | **ADOPT** |
| XState | github.com/statelyai/xstate | `345e04ce66963c2a5a2a879bb4928a1b179de7f6` | MIT | active | **REJECT (this session)** |
| Pipecat | github.com/pipecat-ai/pipecat | `d9706519a36dad0a163b72bb2dc9ba0b139f201a` | BSD-2-Clause | active | **ADAPT (future)** — not integrated |
| Kokoro-82M | github.com/hexgrad/kokoro | `dfb907a02bba8152ca444717ca5d78747ccb4bec` | Apache-2.0 | active | **ADAPT (future)** — not integrated |
| faster-whisper | github.com/SYSTRAN/faster-whisper | `ed9a06cd89a93e47838f564998a6c09b655d7f43` | MIT | active | **ADAPT (future)** — not integrated |
| WhisperLive | github.com/collabora/WhisperLive | `d9459ebf2d7f5f5f0d7cb5fd01bc80827928932c` | MIT | active | **ADAPT (future)** — not integrated |
| sherpa-onnx | github.com/k2-fsa/sherpa-onnx | `7fc2ea7725425d2df7516fdc17e6abe6bd9518d7` | Apache-2.0 | active | **ADOPT (wake word)** — preferred local KWS; sidecar integration in progress |
| NeMo Guardrails | github.com/NVIDIA-NeMo/Guardrails | tag `v0.23.0` = `1f8835a7269a76e3b2c54fe31b8ec985fe5ea453` | Apache-2.0 | active | **ADAPT (semantic SHADOW rails)** — LLMRails via loopback Ollama; deterministic ENFORCING rails are Solomon-native |
| dimensionalOS / DimOS | github.com/dimensionalOS/dimos | `29f35555284bfb0b45567fce6680efd249bb0e19` | Apache-2.0 | active | **ADAPT (observation/MCP/spatial host)** — hardware actions remain unavailable outside Solomon governance |
| Playwright | npm `playwright@1.61.1` | exact npm version + Chromium revision 1228 | Apache-2.0 | active | **ADOPT (isolated browser observer)** — no persistent profile or silent writes |
| Chromium BiDi | npm `chromium-bidi@0.6.0` | exact npm version | Apache-2.0 | maintained upstream | **ADOPT (Playwright core compatibility dependency)** |

## Duck AI report review and lighter Solomon-native choices (2026-08-02)

The Duck AI report was treated as a candidate catalog rather than installation
authority. Its general architecture advice is sound, but much of its proposed
stack duplicates runtime services Solomon already owns and would increase memory
pressure on the private 8 GB coordinator.

| Proposed capability | Decision | Solomon choice |
|---|---|---|
| Durable workflow engine / Temporal | **REJECT CURRENTLY** | Keep Solomon's typed runtime graph, SQLite event ledger, signed authorization, retry and recovery contracts. Replacing these with a second workflow authority would delay closure and split truth. |
| OpenTelemetry | **ADAPT API ONLY** | Propagate trace/span identifiers through existing evidence packets and export into Solomon's local audit store. Do not add Jaeger, Grafana, Loki or Prometheus services to the 8 GB desktop profile. |
| pytest / Allure / generic CI stack | **REJECT AS DUPLICATE** | Keep the repository's Node proof runners, Playwright artifacts and declared proof matrix. Add capability-specific proofs instead of a parallel reporting authority. |
| Whisper / generic WebRTC VAD / Coqui or Piper | **REJECT AS DUPLICATE** | FluidAudio, whisper.cpp, Silero VAD, sherpa-onnx wake detection and Kokoro already cover the local voice graph with smaller, proven boundaries. |
| Pact / OpenAPI / JSON Schema | **ADAPT VALIDATION PATTERNS** | Keep Solomon's typed provider adapters and schema validation; add live provider execute/verify/rollback proofs rather than treating contract shape as execution proof. |
| pgvector / Qdrant / ChromaDB | **REJECT AS ANOTHER PRIMARY STORE** | Keep SQLite, LanceDB and DuckDB. An adopted memory tool must use a Solomon storage adapter rather than create an ungoverned parallel source of truth. |
| DSPy / RAGAS / Haystack / LangChain | **KEEP DSPY OFFLINE; REJECT EXTRA RUNTIMES** | DSPy remains an offline challenger. Prompt evaluation must use verified Solomon outcomes; no framework may route or authorize live work. |
| MemPalace | **ADOPT BOUNDED MECHANICS — PROVEN** | Verbatim drawers, scoped wings/rooms, temporal history and engine diaries now sit behind Solomon's tenant-isolated SQLite/LanceDB adapter. ChromaDB and independent action authority are not used. |
| Promptfoo | **APPROVED DESIGN; PACKAGE BLOCKED BY AUDIT** | Strong fit for local Ollama comparisons, personality/grounding regression and prompt-injection suites, but `promptfoo@0.121.20` currently brings six high-severity production dependency findings into the reviewed tree. It remains quarantined and unpromoted until a clean pin or a smaller Solomon-native evaluator is proven. |
| Dangerzone | **CANDIDATE: DOCUMENT SANITIZATION WORKER** | Strong fit for the current PDF/office-document quarantine gap. Keep its AGPL implementation in an isolated on-demand process/container and promote only a newly rendered, scanned derivative. |
| axe-core + Lighthouse | **ADOPT PINNED, DEMAND-LOADED** | Exact-pinned local packages passed a zero-high/zero-critical production audit and a no-network/no-write import proof. axe findings now join observed-page evidence; Lighthouse is reserved for isolated CodeGen preview qualification. Results are evidence packets, never automatic release authority. |

### MemPalace boundary

- Official source: `github.com/MemPalace/mempalace`.
- Intake state: pinned source remains threat-scanned in capability quarantine;
  the adopted mechanics are implemented in Solomon-native code behind the
  canonical storage and governance boundary.
- Accepted mechanics: verbatim, provenance-preserving recall; project/person
  scoping; temporal relationship invalidation; specialist-engine diaries.
- Rejected authority: independent retention policy, independent tenant model,
  unverified automatic memory writes, action authorization, or direct ChromaDB
  promotion into Solomon truth.
- Proven integration: `tests/mempalace-solomon-adapter/run.ts` writes an exact
  interaction with an evidence receipt, retrieves it under the correct
  tenant/project/engine scope, preserves source text and receipt, supersedes and
  invalidates it, and proves cross-tenant and cross-project recall remain empty.

### Memory Palace decision membrane

Every question now crosses the Palace before any broad corpus or specialist
engine retrieval:

`question -> tenant wing -> active project/domain room -> admitted knowledge drawers -> scoped recall -> admitted execution drawers -> Truth/Evidence envelopes -> Titan presentation`

- The requested artifact controls the room. A software deliverable stays in the
  software room even when its subject belongs to another industry; another
  engine's knowledge is admitted only when the requested output genuinely
  crosses that capability boundary.
- Retrieval is costed before it starts: exact local tools receive no retrieval,
  focused tasks read at most two admitted drawers with one hit each, and composed
  cross-system work may read four drawers with two hits each. Evidence can still
  wrap a result without loading a general evidence corpus.
- Titan remains the shared visual presentation drawer. Displaying a result does
  not grant Titan permission to inject unrelated visual memory into the answer.
- A stale engine badge is not enough to reopen an engine drawer. Continuation
  requires an active surface/artifact plus a referential command such as “change
  that” or “continue.”
- Unattached global knowledge is excluded. Explicit uploads, retained Palace
  entries and engine shards must match the tenant, room and admitted drawer.
- Stable equivalent questions share the bounded evidence-cache key; volatile
  questions never reuse stale results. Deterministic clock and arithmetic tools
  bypass search, Palace recall and model planning entirely.
- Proof: `tests/memory-palace-membrane/run.ts` covers software/physical/
  investigation routing, active-project continuation, stale-engine isolation and
  Titan presentation without Titan-memory leakage.

### Gap-closing open-source candidates

These are approved for threat-staged evaluation, not silent activation. Each
must remain optional and demand-loaded on the 8 GB coordinator.

| Gap | Candidate | Decision boundary |
|---|---|---|
| Television/room-noise suppression | WebRTC Audio Processing or RNNoise | Place before VAD/STT on the one canonical microphone stream; retain clean speech features, not background audio. |
| Capability and dependency malware rules | YARA-X + OSV-Scanner | Run inside quarantine before promotion; findings inform Kingmaker/escalation and never auto-waive a signature or vulnerability. |
| Distributed owned object storage | SeaweedFS or Garage | Evaluate on operator-owned LAN nodes; coordinator keeps pointers/receipts rather than model/media payloads. Do not introduce a second authorization authority. |
| Parametric fabrication | CadQuery | Demand-loaded fabrication worker for reproducible Python solids; outputs still require Sandbox, dimensional evidence and fabrication authorization. |
| Fully local translation | Argos Translate | Optional per-language worker; original transcript remains canonical and both original/translation retain provenance. |
| Cleaner website evidence text | Mozilla Readability + DOMPurify | Derivative reading view only; the captured page/screenshot/URL remains the immutable evidence source. |
| Encrypted local stores and backup | SQLCipher + restic + age | Evaluate independently: SQLCipher for at-rest DB encryption, restic for tested backups, age for portable encrypted exports. Recovery proof is mandatory before relying on them. |
| Television/room-noise suppression | DeepFilterNet | **ADAPT now.** Add the low-complexity Rust runtime before VAD/STT on the one canonical microphone stream. Use its precompiled file/runtime path first; the macOS streaming bridge still needs a bounded native adapter and physical-room proof. |
| Demand-loaded camera semantics | Moondream 0.5B, then MLX-VLM when needed | **ADAPT as a worker.** Use Moondream's smaller local model for task-scoped caption/VQA/detection and escalate to an MLX-VLM model only when the task requires richer image/audio/video understanding. Never keep either model resident merely because the camera is on. |
| Replayable live evidence on owned pages | rrweb | **ADAPT only for pages Solomon owns or can explicitly instrument.** Record a bounded interaction stream and retain the original URL/screenshot receipts. Keep Playwright or governed native screen capture for third-party and authenticated pages. |
| Connector type generation | openapi-typescript | **ADOPT the generator only.** Generate pinned TypeScript contracts from connector OpenAPI specifications, then route execution through Solomon's existing governed transports. Do not add `openapi-fetch`; its official roadmap places it in maintenance mode. |
| Additional intake malware signatures | ClamAV | **ADAPT as an on-demand quarantine worker.** Signature results supplement YARA-X, OSV and behavioral sandboxing; they never certify an object safe by themselves. |

Rejected shortcuts: `llama.cpp` RPC remains explicitly insecure/fragile for the
trusted worker plane; Nango's current license/hosted boundary conflicts with the
fully open sovereign core; Browsertrix is too heavy for the 8 GB coordinator;
exo remains experimental and does not replace Solomon's attested workers;
Appium Mac2 is outside the current critical path because this machine lacks the
full Xcode/XCTest toolchain; `mat2` is archived and is not a new intake dependency;
Speech Swift is held until a full Xcode/Metal toolchain exists, because using it
today would add setup work rather than shorten the flagship path.

### NeMo Guardrails pin (mission slice B, item 3)

- **Package**: `nemoguardrails==0.23.0` (PyPI wheel `nemoguardrails-0.23.0-py3-none-any.whl`,
  sha256 `91106c9718748fd760e873dd872915c6ed15d15c80300d538c8a1f4024eff92a`, uploaded
  2026-07-01). **requires_python `<3.14,>=3.10`** — packaged with **python3.13** (the
  wake executable's Python 3.14 is NOT compatible; a dedicated interpreter is used).
- **Repo tag SHA**: `v0.23.0` → `1f8835a7269a76e3b2c54fe31b8ec985fe5ea453`.
- **License**: Apache-2.0. Cloned/installed into the git-ignored
  `.solomon-upstreams/venv-nemo` (never committed).
- **Deps observed** (no torch; ONNX-based): aiohttp, fastembed, onnxruntime,
  huggingface-hub, pydantic, typer, rich, lark, simpleeval, jsonschema. NeMo's native
  `ollama` engine uses an OpenAI-compatible client (loopback `/v1`) — no LangChain
  required for the classifier path.
- **Telemetry**: forced OFF before import (`NEMO_GUARDRAILS_NO_USAGE_STATS=1`,
  `DO_NOT_TRACK=1`, `OTEL_INSTRUMENTATION_GENAI_CAPTURE_MESSAGE_CONTENT=false`). Proven:
  boots hermetically, no `usage_stats` write, loopback-only, no NVIDIA/cloud request.
- **Capability classification**:
  - Engine `LLMRails` + `RailsConfig.from_path` → **ADOPT** (config-driven, hermetic).
  - Native `ollama` OpenAI-compatible client → **ADOPT** (loopback `/v1`).
  - Input/output self-check colang flows → **ADAPT** (SHADOW; unqualified 0.6B model).
  - Colang mission control → **REJECT** (Colang must not control Solomon transitions).
  - NVIDIA telemetry / NIM / NVIDIA Build / cloud inference → **REJECT** (forced off).
  - Deterministic secret/injection/tenant/schema/execution-invariance checks →
    **REBUILD** as Solomon-native TypeScript ENFORCING rails (no model dependency).

Not re-cloned this session (already present locally / covered):

| Component | Where | Classification |
|---|---|---|
| whisper.cpp | `~/Hermes/whisper.cpp` (existing STT fallback) | **ADOPT (existing)** |
| llama.cpp | not cloned | **REJECT (this session)** — Ollama is the adopted local-LLM runtime; a direct binding is redundant for the current scope |

All six cloned licenses are permissive (MIT / BSD-2 / Apache-2.0) and
commercially compatible. None are non-commercial. (Contrast: `~/Hermes/OpenJarvis`
/ Jarvis is non-commercial — deliberately never referenced; the voice foundation
is a clean-room port.)

### DimOS pin and bounded integration (2026-07-20)

- **Source/runtime:** cloned to the canonical ignored `.solomon-upstreams/dimos`
  cache; installed editable as `dimos==0.0.14b1` in a dedicated managed Python
  3.12.13 environment under Solomon's Application Support runtime directory.
- **Profiles installed:** `all`, `mapping`, `scene`, `dds`, and `unitree-dds`.
  This provides perception, Open3D, spatial memory, GTSAM, MuJoCo, visualization,
  USD/scene processing, CPU inference, WebRTC, drone/manipulation, Unitree, and DDS
  libraries. It does not authorize a device action.
- **APIs adopted:** bounded CLI blueprint/MCP inventory and a Solomon-native
  observation normalization boundary. Observation frames become tenant-isolated
  compact scene graphs retaining frame, sensor, time, and confidence provenance.
- **Rejected authority:** DimOS HTTP-triggered physical mutations, direct robot
  skills, and any bypass of Solomon proposal/confirmation/audit controls.
- **Packaging:** managed external runtime (approximately 4.5 GiB with hardware
  profiles), declared in the capability inventory rather than silently assumed.

### Playwright and controlled Chromium (2026-07-20)

- `playwright@1.61.1` is exact-pinned in the root package; its matching Chromium
  revision is installed into a managed cache and staged into desktop resources.
- `chromium-bidi@0.6.0` is exact-pinned because Playwright core references its
  `lib/cjs` mapper layout during bundling.
- The adopted adapter observes public pages in an isolated context, blocks
  private/resolved-private targets, disables downloads and service workers, and
  returns bounded text/link data plus an evidence screenshot.
- Persistent signed-in profiles and page writes are rejected from this adapter;
  those belong in connector-specific governed proposal/confirmation paths.

### External CAD tools (2026-07-20)

OpenSCAD 2021.01, FreeCAD 1.1.1, and Blender 5.2.0 LTS are installed as separate
executables. They are not copied into Solomon and remain governed subprocess
adapters under their respective licenses. The adopted first capability is bounded
OpenSCAD enclosure generation with explicit dimensions, STL/preview artifacts,
hashes, and a non-manufacturing disclosure. FreeCAD/Blender are available for
engineering/render adapters but are not treated as manufacturing proof.

## Classification detail

### ADOPT — Ollama structured-output API
- **What is used:** the local Ollama HTTP API `POST /api/generate` with the
  `format` field carrying a JSON Schema (structured outputs), and `GET /api/tags`
  for model discovery. Documented at
  `.solomon-upstreams/ollama-docs/docs/capabilities/structured-outputs.mdx`.
- **How integrated:** through a typed Solomon adapter,
  `server/src/runtime/ollama-local-provider.ts::runOllamaStructuredGeneration`
  (calls the local HTTP API; no upstream code copied), consumed by
  `server/src/runtime/grounded-proposal.ts` and `routes/grounded-proposal.ts`.
- **Modifications:** none to upstream. Solomon adds its own structural validation
  of the returned JSON (never trusts the constraint alone) and wraps output in a
  versioned, non-executed `GroundedProposal`.
- **Conformance evidence (live, not README):**
  - schema-constrained extraction returned schema-valid JSON in **1.72 s** (cold)
    on `qwen3:0.6b`.
  - `probeLocalReasoningReadiness` proved local reasoning by a real generation in
    **~1.6 s** → `LOCAL_REASONING_PROVEN`.
  - a `decision_advice` proposal generated schema-valid JSON on `qwen3:0.6b` in
    **12.4 s** (executed:false).
  - Tests: `tests/grounded-proposal/run.ts`, proof
    `scripts/solomon-grounded-proposal-proof.mjs`.

### REJECT (this session) — XState
- Inspected as the candidate "one authoritative state machine". Rejected for the
  current scope: the two state machines built here (connector capability
  readiness; grounded-response sequencing) are small, finite, and deterministic,
  and the repo already has a governed `runtime/control-plane/state-machine.ts`.
  Adding XState's actor runtime is duplicative weight, not a safety/capability
  gain. Not unsafe or unmaintained — simply unjustified here. Revisit if a single
  cross-cutting mission state machine is later unified.

### ADOPT (wake word) — sherpa-onnx keyword spotting
- **Repository / SHA:** github.com/k2-fsa/sherpa-onnx @ `7fc2ea7725425d2df7516fdc17e6abe6bd9518d7` (cloned shallow into the git-ignored `.solomon-upstreams/sherpa-onnx`).
- **License:** Apache-2.0 (permissive, commercial-compatible; not non-commercial).
- **Why preferred:** local open-vocabulary keyword spotting (custom phrases via
  `keywords.txt`), macOS ARM64 support, Node bindings (`nodejs-examples/test-keyword-spotter-transducer.js`)
  suitable for the existing supervised local voice sidecar. Chosen over Porcupine
  (key-dependent) and openWakeWord (benchmark-only until Apple-Silicon behavior +
  model licensing + accuracy are independently proven). VAD stays on the already-
  integrated Silero/Pipecat path.
- **APIs used (planned):** `KeywordSpotter` (streaming zipformer transducer) —
  `CreateKeywordStream` / `AcceptWaveform` / `Decode` / `GetResult` on the ONE
  canonical audio stream (no second microphone owner). No cloud, no key.
- **Model source + checksum (downloaded to git-ignored `.solomon-upstreams/models`, NOT committed):**
  `sherpa-onnx-kws-zipformer-gigaspeech-3.3M-2024-01-01` (English, open-vocab)
  from `github.com/k2-fsa/sherpa-onnx/releases/tag/kws-models`.
  Tarball SHA-256 `f170013b4716e41b62b9bfd809687c207cef798ef9bc6534d524e17af9b6561a`.
  Model file SHA-256:
  - `encoder-…onnx` `063fbc1aeae8a9b574607a331a00e60371846ef9eaa3c1d9ea48176665dfc693`
  - `decoder-…onnx` `f61ebd3eed3773a44d088d53dfae92dbb6aec4839f4dcaee2d402414741663a3`
  - `joiner-…onnx` `0d7a37e749d8055223029318d6ffae82db1dae2d315d0892a68ba5dad17c1d2d`
  - `tokens.txt` `fd2ded4050a55d2b1578870ba8697d02371980217806b7558bd0a5cc60f3ba53`
- **Modifications:** none to upstream. Solomon adds only its own typed sidecar
  boundary + the passive-presence state machine that governs when the detector is
  armed; a wake word only ACTIVATES capture and never authorizes or executes.
- **Conformance evidence:** upstream pinned + KWS model checksum-verified, AND the
  real sherpa-onnx runtime now executes on this Mac (Python 3.14 arm64, sherpa-onnx
  1.13.4). Native detector proof `scripts/solomon-wake-detector-proof.mjs` = 12/12
  on prerecorded speech fixtures: model load (~537ms) + checksum match, "Hey
  Solomon" accepted, negative rejected, "Solomon stop" interrupt, one-utterance/
  one-wake (refractory), mute fail-closed, and self-trigger suppression (own TTS
  does not wake; interrupt still works during playback). This is DETERMINISTIC
  fixture conformance via PCM injection — NOT physical-microphone capture and NOT
  physical-room qualification (both separate, still unproven). Real "false-accepts-
  per-hour", idle CPU/battery, and physical-mic capture remain the next increment.
  Solomon keyword tokens: `server/voice-sidecar/solomon-wake-keywords.txt`
  (BPE tokens for the pinned model — config, not weights).

### ADAPT (future, not integrated this session) — Pipecat / Kokoro / faster-whisper / WhisperLive
- These target the **local voice path** (transport/turn-taking, local TTS,
  preferred STT) which was **not built this session**. They were inspected
  (license, maintenance, API surface) and classified, but no code was integrated.
  Integration requires a supervised Python sidecar (Pipecat/Kokoro/faster-whisper
  are Python) alongside the existing Node/TS runtime. See "Honest blockers".

## Model artifacts (local cache — NO weights committed)

Reused the pre-existing local Ollama cache; **no new weights were downloaded or
committed** (`.solomon-models/` is git-ignored and empty).

| Model | Ollama digest (id) | Size | Source | Used for |
|---|---|---|---|---|
| qwen3:0.6b | `7df6b6e09427` | 522 MB | Ollama registry | live proposal + readiness probe |
| gemma4:e2b | `7fbdbf8f5e45` | 7.2 GB | Ollama registry | route `/propose` connector_action |
| gemma4:e4b | `c6eb396dbd59` | 9.6 GB | Ollama registry | available (unused in tests) |
| nomic-embed-text | `0a109f422b47` | 274 MB | Ollama registry | available (embeddings) |
| kokoro-onnx (packaged TTS) | model kokoro-v1.0.onnx ~326 MB + voices-v1.0.bin ~28 MB | ~410 MB | hexgrad/kokoro @ `dfb907a0` (Apache-2.0) via kokoro-onnx (MIT) ONNX weights | packaged torch-free arm64 exe + Kokoro-82M ONNX — relocation-proven synthesis; NOT committed |
| whisper.cpp (packaged STT + Silero VAD) | binary sha per-build; models: tiny.en `921e4cf8…`, silero-v5.1.2 `868K` | ~88 MB | ~/Hermes whisper.cpp @ `6fc7c33b4c3a` (MIT) + ggerganov/whisper.cpp GGML models | packaged arm64 whisper-cli + dylibs (@loader_path) + tiny.en STT + Silero VAD — relocation-proven; NOT committed |
| sherpa-onnx-kws-zipformer-gigaspeech-3.3M | tarball sha256 `f170013b…9b6561a` | 18 MB | k2-fsa release `kws-models` | local wake-word keyword spotting (English, open-vocab) — cached in git-ignored `.solomon-upstreams/models`, NOT committed |

License: model weights are governed by their own upstream model licenses (Qwen /
Gemma) and are **not redistributed** by Solomon — they remain in the operator's
local Ollama store.
