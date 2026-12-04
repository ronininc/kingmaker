# Solomon de-bloat / unify — wave plan (regenerated)

_Regenerated 2026-09-17 from a reproducible sweep, then corrected against ground truth. Supersedes the in-session wave list that was never committed._

## What this campaign is

The Aug-16 audit ([SOLOMON_SYSTEM_MAP.md](../SOLOMON_SYSTEM_MAP.md)) found the substrate largely built but under-wired: modules built + tested but never reached from a live entry point. The waves close them — each candidate is **wired** into a live path, **gated** as an intentionally-dormant lane, or **retired**.

- **Wave 0** (`bc9cdb6a`) — wired 3 orphans: `mac-control-recipe`→route, `render-fidelity-planner`→win-condition, `win-condition-engine`→`POST /api/pursue`. ✅
- **Wave 1** (`30be0bbf`) — fronted the **conductor** with the win-condition spine. ✅
- Follow-ons — progressive model-load (`3550d685`+), device-aware media handoff (`5bbe266e`), real pursuit engine runner (`40cd9b94`). ✅

## Sweep method + its honest limits

Script: `scratchpad/orphan-sweep.sh`. A module under `server/src/{runtime,apps,providers,ingestion}` is flagged when **no real import statement** (`from`, side-effect `import`, dynamic `import(`, or `require(`) references it across `server/src scripts desktop app` (tests excluded).

**Limit (learned the hard way): a static-import scan overcounts.** This codebase wires heavily through **dynamic `import()`, CLI/soak scripts, and string-keyed registries** that a static scan cannot see. So a flagged module is a *candidate*, not a confirmed orphan — each needs a real wire/gate/retire check. Depending on strictness the flag count runs **57–60**; treat it as soft.

- **Confirmed proof it overcounts:** `local-vector-engine` / `semantic-memory-recall` were assumed unwired (GAP #1) but are wired (see Wave 2 below); `engine-tandem-runtime` looks statically dead but is reached via a dynamic `import()`.

## Wave 2 — Second brain (GAP #1): **ALREADY CLOSED**

Vector/semantic recall is wired in three live places (by the uncommitted Section-2 edit to `semantic-memory-recall.ts` + the sovereign KB):
1. `POST /api/memory` search → `retrieveRelevantMemoriesSemantic` (embeddings first, lexical fallback).
2. File ingestion (`ingest-file.ts`) → `indexMemoryForSemanticRecall`.
3. Mem-palace adapter → dynamic `sovereign-knowledge-base.searchKnowledge` (embedding + cosine `distance`).

Residual (optional, not an orphan): `knowledge-engine.searchKnowledge` is a **separate**, synchronous, keyword-only unified search (memory + files + internet by token overlap), used by `routes/knowledge.ts`, `continuity.ts`, `operator-status.ts`, `boot-briefing.ts`. Making it embedding-aware is a **design change** (sync→async ripple across 4 routes; cross-scale sort of cosine vs token-overlap; 8 GB latency on the hot path), not a wire-the-orphan job. Defer unless prioritized.

## Retirement round 1 — DONE (2026-09-17): 6 modules deleted, tsc clean (exit 0)

Of the 8 initial "zero-reference" candidates, **6 were confirmed dead and deleted**; 1 was live; 1 was ignored residue.

**Deleted (git rm, server tsc --noEmit exit 0 after):**
- `server/src/runtime/dependency-api-index.ts`
- `server/src/runtime/executive-dashboard-runtime.ts`
- `server/src/runtime/inference/generative-media-router.ts`
- `server/src/runtime/product-launch-orchestration-runtime.ts`
- `server/src/runtime/speculative-retrieval.ts`
- `server/src/runtime/voice-project-session-runtime.ts`

**NOT deleted:**
- `river-routing-adapter.ts` — **live**: imported by `governed-conversation-service.ts:79` (`predictRiverRoute`, `refreshRiverRoutingChallenger`). The sweep missed it because that consumer file contains a **NUL byte** (~offset 25173) so `rg` skipped it as binary. Restored.
- `build/language-validators.ts` — git-**ignored** build residue (`.gitignore:10 build/`), not tracked repo code. Left as-is.

**manifest.json** — pruned the 5 stale entries matching deleted files (`generative-media-router` wasn't listed), `fileCount` 1316→1311. It is an already-stale (2026-07-30) tracked source-integrity snapshot, regenerated at package time.

> ✅ **Finding (fixed 2026-09-17):** 6 tracked source files used a raw NUL byte as a delimiter (compound keys, `.join('\x00')` hashing, a control-char detector regex) instead of the `\x00` escape — which flips each file to "binary" so `rg`/grep silently skip it, hiding it from every text audit (3 are security code: `attest.mjs`, `model-integrity.ts`, `self-hardening-runtime.ts`). This is how the sweep mis-flagged `river-routing-adapter`. Replaced raw `0x00` → `\x00` escape in all 6 (`governed-conversation-service.ts`, `pending-intent.ts`, `coding/nim-secure-coding-provider.ts`, `model-integrity.ts`, `self-hardening-runtime.ts`, `security/assistant-integrity/attest.mjs`) — byte-identical runtime string, files now text-visible, server tsc exit 0.

Lower confidence, still standing (adjudicate, do not blind-delete): `operating-pipeline-runtime` (1 ref), `capability-tool-integrations` (2), `update-signer` (3, packaging), `localhost-llm` (8).

## Adjudication log

### Media/render (2026-09-17) — verdict: **WIRE cluster, retire none**
Reachability trace (`scratchpad/reach.py`, import graph incl. dynamic/require) split the render area into two parallel stacks:
- **LIVE backbone (keep):** `titan-media-production` (hub, 13 live importers), `scene-media-producer`, `outcome-engine-router`, `godot-render-lane`, `godot-city-flythrough`, `live-media-activation`.
- **Built-but-unwired creative stack:** `canonical-media-pipeline` (exports `runCanonicalMediaPipeline`, **0 callers**) + `canonical-media-plan`, `godot-export-lane`, `hdri-environment-lane`, `render-asset-authoring`, `scene-preview-surface`, `world-render-bridges`, `spatial-twin-pipeline`, `game-asset-catalog`, `asset-pack-download`, `cc-asset-acquisition`, `codegen-scene-spec`.

The live `/turn` media path is **shadow/log-only**: `governed-conversation-service.ts:1450` → `deriveLiveMediaActivationPlan` computes a plan + overrides but does not execute (overrides "not yet threaded into produceSceneMedia/produceTitanMediaArtifact"). These modules were last touched **2026-09-11** with commits like "canonical-order Blender⇄Godot⇄LTX conductor" — recent, deliberate capability, not dead code.

- **WIRE** (real Wave-3): reconnect `runCanonicalMediaPipeline` + lanes/asset-supply into the live conductor so creative/media goals actually execute (not shadow).
- **SUPERSEDE (low-pri):** `engine-tandem-runtime` — soak-test-only; live conductor uses `route-dispatch`. Retire with the soak test later.
- **RETIRE: none.**

#### WIRED — DONE (2026-09-17)
`governed-conversation-service.ts` agnostic-scene branch now routes the common case through `runCanonicalMediaPipeline` (the full Blender⇄Godot⇄LTX conductor + structural QA + sealed commit) instead of the shadow `deriveLiveMediaActivationPlan` + lighter `produceSceneMedia` preview. A pure, unit-tested `summarizeCanonicalMediaForFeed` maps the rich `CanonicalMediaResult` onto the live feed (servable URL + honest one-liner) and **never invents an artifact**.

Proven: `tests/canonical-media-feed-summary` (video/mesh/empty/degraded mapping); a real conductor run (`intent→evidence→scene_graph→…→evidence_commit`, hash-sealed commit `verifyCanonicalCommit: true`) that honestly reports `ok:false` when heavy stages are off; `server tsc --noEmit` exit 0. Heavy artifact production (Blender⇄Godot mp4/GLB) is host-bound (render-mesh cluster + heavy slot), exercised at runtime.

Documented follow-ups (not regressions): (1) teach `runCanonicalMediaPipeline` to accept pre-resolved God's-Eye render objects so the grounded path can also move off `produceSceneMedia`; (2) give canonical a servable URL (not just a filesystem path) for non-video GLB artifacts so the feed can render meshes.

### Voice perception (2026-09-17) — verdict: **GATE, retire none**
Reachability + intent/recency:
- **NOT orphans** (SERVER-LIVE, were NUL-hidden false flags): `learned-voice-intent`, `semantic-voice-planner` — both imported by `governed-conversation-service.ts`.
- **GATE** (dormant by design): `voice-speaker-sidecar-embedder`, `voiceprint-enrollment`, `voice-speaker-diarization`, `voice-diarization-sidecar-backend` — a closed voice-biometric island (embed→enroll→diarize) imported only within itself + its own tests. Voice-biometric is PERSONALIZE-ONLY, gated behind voice-perfect / Kingmaker doctrine — deliberately not live.
- **WIRE-blocked**: `active-speaker-fusion` — the pure `fuseActiveSpeaker(audio, visual)` binder (GAP #3). Its audio half is the gated biometric stack; its visual half is "dark" (server-side MediaPipe signal not flowing; live fusion is a *different* module, `perception/intent-fusion`, itself visual-dark). Wiring it alone yields only "voice-only/none" — hold until both halves land.
- **RETIRE: none.**

Meta: two clusters adjudicated (media/render, voice) → **zero retires**. This codebase's "orphans" are overwhelmingly deliberate capability (wire-now or gated/blocked), not dead code — only round-1's zero-reference set was safe-delete. The campaign is a wire/gate audit; blind retirement would destroy real work.

### Research / OSIRIS geo (2026-09-24) — verdict: **WIRE 3, GATE 5, 2 already live, 2 held**

Verified by direct grep (a haiku sweep mis-called 3 of 12 — `grounded-ensemble-packet` is a bridge INTO the live packet, not superseded; `google-3d-tiles` is a string id in `gods-eye-provider`, not an import; `structured-source-mapping` is NAMED by a plan step, not imported).

- **Already live:** `frontier-narration`, `frontier-research-turn` (both called from `governed-conversation-service`).
- **WIRED — DONE:** `claim-cite-coverage` → `evaluation-response.ts` at BOTH `answerGrounding` writers (funnel + post-attribution) as `claimCoverage`, under the rail's PROVEN-only admissibility rule; advisory (never moves confidence). Proof: `tests/claim-coverage-wired` 4/4, mutation (drop the filter) flips CCW-04; tsc exit 0; neighbours green (drift-lock fails identically on baseline — host ROOT-bootstrap, unrelated).
- **WIRED — DONE:** `grounded-ensemble-packet` (perception firewall) → `/api/evaluate`. fan-out computed each external brain's drift verdict then DROPPED it at the return; now `FanOutResult.ensembleContributors` → `DecisionResponse.ensembleContributors` → `withEnsembleFirewall(trace packet)`. MERGE, not replace: the trace packet keeps its graph + narration; the firewall's commit (per-brain attribution, drift proof gate, divergence contradiction) is appended; its cue is dropped (no double-speak). No-op when no brain was inspected; fail-closed to the unchanged base if the merge does not validate. Conversation `/turn` does not run fan-out, so it is unaffected. Proof: `tests/perception-firewall-wired` 7/7; mutation (return merged unconditionally) flips PFW-06.
- **WIRED — DONE:** `structured-source-mapping` → the **CRM import lane** (`runtime/crm-import-lane.ts`). Root cause was bigger than a missing executor: Solomon READ the Ronin CRM over MCP but WROTE contacts to its local store (no Ronin capture adapter registered, and the CRM's MCP had no create tool), and the planner did not know the CRM as a target at all ("import this sheet into my CRM" → writes Google Sheets). Fixed on both sides: ronininc-crm#36 (deployed) adds `import_contacts` (dry-run default = the diff) + `capture_contact`; Solomon resolves capture to the attached CRM, proposes a spec from headers, maps, dry-runs, and commits only on confirmation (`POST /api/merchant/crm/import/{propose,commit}`), ledgered. Planner: `import` verb, CRM target (destination-first), CSV source, MAP → `crm-import-lane`, route `crm`. Proof: `tests/crm-import-lane` 13/13; mutants (propose writes / no tenant check) flip CIL-03 / CIL-05. Live activation = the Solomon CRM token in the credentials vault ("connect my CRM").
- **GATE (dormant by design):** `geolibre-provider`, `qgis-provider` (external tool), `google-3d-tiles` (key-gated), `deflock-alpr-map` (no caller yet; public Overpass), `epistemic-truth-policy` (no live truth-verdict consumer — revisit with the truth spine).
- **HELD — needs a design call, not a wire job:**
  - `event-evidence-research` (526L) — no live event-scoped lane; wire into research when "what happened at X on date Y" is prioritized.
  - `event-evidence-research` stays HELD: a real capability (event-scoped news, ranked by date/place, network only via native-web-fetch) — wiring = the research lane recognising event questions; a feature call, not an orphan wire.
- **RETIRED — DONE:** `source-capture` (2026-09-25). Before deleting, its two live-worthy rules were moved to where captures actually run: (1) **network posture** — `captureEvidenceScreenshot` (the one egress for all 5 capture callers) had an SSRF guard but NO network-mode check, so with the internet off, cached sources were still opened in headless Chrome; it now returns NOT_CAPTURED unless STANDARD, matching `assertOutboundChannelAllowed`; (2) **elided snippets** — the text-fragment now steers on the longest run, not a string containing "…". Proof: `tests/capture-network-posture` 5/5 (mutant flips CNP-01); evidence-console 36/36 (EC-19..24 retired with the module); 9 capture suites green (titan-media-production flaked once on a Blender render timeout under load, passed on rerun).

### Connector write lanes (2026-09-25) — verdict: **RETIRE 2, GATE 2, 1 already live, 1 subsystem held**

Verified by direct grep. The haiku sweep's import counts were right, but two verdicts were wrong: it called `gmail-send-caller` a needed GATE (it is a redundant second switch) and missed that `connector-piping-runtime` is itself unwired.

- **Already live:** `credential-login-turn` (governed-conversation-service → /api/conversation/turn).
- **RETIRED — DONE:** `gmail-send-caller` — the live comms lane calls the Gmail transport (`sendGovernedReply`) directly; its own switch `COMMS_SEND_ENABLED` (read ONLY by that transport, default OFF) plus write scope plus the single-use exact-text "yes" are the live gates. The caller only added a second on-switch with another name. Its proofs already hold on the live transport (tests/gmail-send GS-04/06/07); section (c) of connectors-code-gaps retired with it. Live sending is OFF on this machine.
- **RETIRED — DONE:** `connector-execution-runtime` — a dry-run framework whose ACCEPTED/COMPLETED states nothing emits. Its lesson ("a dry run is never reported as completed") already holds live: connector-orchestration-runtime has no dry-run state and marks EXECUTED only after the transport executed. tests/connector-execution-truth retired with it.
- **GATE (external prerequisite):** `google-drive-write` (Drive write scope is restricted/blocked; biometric-egress call-site tests depend on it), `google-workspace-knowledge-store` (Workspace read not enabled — NOTE: it is IN-MEMORY; when Calendar/Contacts ingestion is wired, it must land in the durable knowledge base, not this store).
- **HELD — design call:** `connector-piping-runtime` (319L) + `cloudflare-pages-pipe-connector` (126L) — an unwired general connector-to-connector pipe (one connector's output artifact → the next). The live CodeGen → Cloudflare deploy path works without it. Wire only if multi-connector chains become a product primitive.

### Autonomy / capability / Kingmaker (2026-09-25) — verdict: **1 live, RETIRE 1, 1 retire-candidate, HOLD/GATE 5**

Import scan run directly (no sweep).

- **Already live:** `multi-step-planner` (governed-conversation-service).
- **RETIRED — DONE:** `kingmaker-mailbox` — superseded by `governed-ks-channel` (the production K↔S contract, live via routes/capability-acquisition, same two message classes, co-resident AND cross-device adapters, its own suite). `docs/solomon-kingmaker-8gb-condensation.md` re-pointed to the channel; run-all + package.json entries removed.
- **RETIRE CANDIDATE (blocked by fixtures):** `autonomous-orchestration` — planning-only goal decomposition superseded by win-condition-engine + multi-step-planner; used only as a tenant-isolation FIXTURE in tests/tenant-isolation, tests/convergence, scripts/solomon-tenancy-hardening-proof. Re-point those proofs at a live planner, then delete.
- **HOLD — design call:** `objective-tree-generator` — consumes the LIVE TransformationPlan, but wiring it means replacing `materializeTransformationPlan`'s single-objective structure (and its RED-never-queued rule) with a multi-objective tree.
- **GATE — activates with the home-base tower:** `model-improvement-pipeline` (fine-tuning / weight-souping methods gated to hardware; the CUDA methods only become real on an NVIDIA HB).
- **HOLD:** `capability-build-proposal` (deterministic "should we build this" proposals from the acquisition catalogs — wire when the operator wants a proposal inbox), `adapter-capability-registry` (static adapter-authority catalog; only adapter tests read it), `service-agent-mempalace-handoff` (agent stacking not built).
- **MESH OFFLOAD — RIPPED OUT (2026-09-25, device-keyed doctrine).** Deleted: `compute-mesh` (peer registry + OFFLOAD router + executor), `compute-mesh-dispatch` (+ POST /workers/dispatch-compute), `voice-mesh-transport` (+ /synthesize-via-mesh; /speak no longer fetches a caller-supplied peerBaseUrl), the LAN offload worker/host/compute half of `mesh-lan-transport`, and `secureLoopbackTransport`. Rewritten: `device-tier-capability-router` (LOCAL / DEGRADE / BLOCKED only), `voice-engine-tier` (no 'mesh' engine), `distributed-worker-runtime` (loopback workers only — a remote worker is refused even with a pinned key). KEPT: `mesh-secure-link` SecureChannel + `mesh-lan-transport` security primitives (the K↔S channel crosses devices with them), and the render-mesh / mesh-recombine 3D pipeline (local, not offload). Proof: tests/device-keyed-no-offload 8/8; distributed-worker-runtime, voice-engine-tier, mesh-2device-acceptance (K↔S), governed-ks-channel, capability-acquisition, first-launch-installer, titan/video suites green; tsc clean.

## Candidate clusters pending adjudication (media/render + voice adjudicated above)

The ~57 flagged modules cluster by area; each needs the wire/gate/retire call before it becomes real work. Do **not** treat this as a confirmed to-do list — Wave 2 shows why.

- **Media/render** — `engine-tandem-runtime` (dynamic-imported), `canonical-media-pipeline`, `godot-export-lane`, `hdri-environment-lane`, `render-asset-authoring`, `scene-preview-surface`, `world-render-bridges`, `spatial-twin-pipeline`, `live-media-activation`, `game-asset-catalog`, `asset-pack-download`, `cc-asset-acquisition`, `codegen-scene-spec`
- ~~**Research / OSIRIS geo**~~ (adjudicated above) — `frontier-narration`, `frontier-research-turn`, `grounded-ensemble-packet`, `epistemic-truth-policy`, `event-evidence-research`, `structured-source-mapping`, `claim-cite-coverage`, `source-capture`, `geolibre-provider`, `qgis-provider`, `google-3d-tiles`, `deflock-alpr-map`
- **Voice perception (GAP #3)** — `active-speaker-fusion`, `voice-speaker-sidecar-embedder`, `learned-voice-intent`, `semantic-voice-planner`, `voiceprint-enrollment`
- ~~**Connector write lanes (unlock #1)**~~ (adjudicated above) — `gmail-send-caller`, `google-drive-write`, `google-workspace-knowledge-store`, `connector-execution-runtime`, `credential-login-turn`, `cloudflare-pages-pipe-connector`
- ~~**Autonomy / capability / mesh / Kingmaker (GAP #2, K04)**~~ (adjudicated above) — `kingmaker-mailbox`, `capability-build-proposal`, `adapter-capability-registry`, `model-improvement-pipeline`, `autonomous-orchestration`, `objective-tree-generator`, `multi-step-planner`, `service-agent-mempalace-handoff`
- **CodeGen repo lane + self-repair (GAP #11)** — `repo-codegen-bridge`, `repo-test-runner`, `inference/secure-code-egress`; adjudicate `self-repair-engine` (retire vs live `engine-self-repair.ts`)
- **Governance / control-plane / status** — `ai-ingress-authority`, `control-plane/learning-boundary`, `control-plane/scheduler`, `operational-resilience`, `plain-system-status`, `turn-dashboard`, `engine-context-contracts`, `browser-device-actuator`

### Dormant by design — gate, do not wire
`clover-sandbox-onramp` (manual script, unlock #2), `fabrication-robotics-runtime` (BLOCKED_EXTERNAL), `update-signer` (packaging), `hf-datasets-source`. Also CLI-only, not runtime-dead: `convergence-readiness` (consumed by `scripts/solomon-readiness.mjs`).

## Note
Distinct from the **Section 2 capability-proof register** ([SOLOMON_SECTION2_CLOSURE_PLAN.md](SOLOMON_SECTION2_CLOSURE_PLAN.md)), still uncommitted on this branch.
