# Solomon section 2 — unfinished capability map

Updated September 13, 2026. Baseline: [September 12 report, section 2](../reports/solomon-baseline-2026-09-12.md#2-what-is-actually-proven-and-the-remaining-boundary). Source checkpoint: `5067e80c`.

## Operator direction and sequencing

> “start mapping out the what is not yet estabished yet section on number 2 and dont bother trying to make a new app ontill all that shit is done”

**Do the section 2 capability work first. Do not build a new Solomon `.app`, installer, release bundle, or replacement installation while that work remains open.** This supersedes the package-first order in the September 12 baseline. Source edits, focused compilation, isolated test projects, source-runtime checks and real engine proofs are the working path. Creating a test project to verify CodeGen is distinct from packaging Solomon.

This document defines acceptance. Current execution results, failures and remaining work are in [the September 14 fifth-pass register](../reports/solomon-section2-pass5-2026-09-14.md) and the companion JSON, which continues S03 with safe resume of interrupted productions. [The fourth-pass register](../reports/solomon-section2-pass4-2026-09-13.md), [the third-pass register](../reports/solomon-section2-pass3-2026-09-13.md), [the second-pass register](../reports/solomon-section2-pass2-2026-09-13.md) and [the first-pass register](../reports/solomon-section2-execution-2026-09-13.md) are preserved as historical evidence. The 26 passing suites from September 12 remain bounded historical inputs. The unchecked boxes below are not a substitute for the current task statuses in the register.

Some original section 2 requirements explicitly concern the *current package*. They cannot be certified before that package exists. Their source-runtime prerequisites are mapped here first; their exact-package replays stay in the final deferred checklist. This does not silently mark those requirements done. No package attempt is justified by an unfinished prerequisite, a missing device/account, a skipped test, or a mock pass.

## What closes a task

Every task needs a receipt identifying its source commit plus working-tree changes, runtime configuration, input/expected behavior, engine/model/provider versions, actual output, independent checks, limitations and recovery result. Artifact tasks need a digest and an inspectable output. Provider tasks need actual provider receipts and resulting state. Subjective quality tasks need a recorded review; automated structural checks cannot close them.

Use statuses `OPEN`, `IN_PROGRESS`, `PASS`, `FAIL`, `BLOCKED_EXTERNAL`, and `DEFERRED_PACKAGE`. A blocked/skipped task remains unfinished. Track source-runtime and installed-package results separately. Changing code or dependencies invalidates affected proof coverage; rerun affected checks, not unrelated heavy suites.

“Every language,” “arbitrary software,” “arbitrary engineering” and “whole-product security” are coverage requirements, not statements a handful of demos can prove. Maintain explicit supported/tested/unsupported matrices and held-out challenges. Do not quietly redefine those broad goals as a few templates, or label them universally complete. Any remaining coverage limit stays visible.

## Dependency order

| Wave | Work | Exit evidence before dependent work |
| --- | --- | --- |
| 0 | Evidence register, safe test data, resource measurement, task durability and authorization inventory | Reproducible baseline; output storage; cancellation; no accidental real-account actions. |
| 1 | Memory/ingestion, reasoning quality, research truth, voice/personality | Reliable input→context→answer loop, including real microphone/speaker and offline degradation. |
| 2 | Real-model CodeGen, website quality, AppForge | Brief→real artifact→behavior checks→requested change→restart/reopen. |
| 3 | Titan/Blender/FFmpeg/Godot, generative 3D, source-frame relay | Real inspectable outputs, editable round trips and measured resource limits. |
| 4 | Fabrication/robotics and live account actions | Device/service prerequisites resolved; actual bounded outcomes, isolation and recovery. |
| 5 | Physical mesh, sustained capability acquisition, Kingmaker | Real second-host work and durable capability reuse/rollback; no mock graduation claims. |
| 6 | Integrated everyday source-runtime acceptance | All applicable tasks below passed; unresolved broad coverage/hardware/service requirements remain open. |
| Last | New Solomon package and installed-artifact replay | Deferred until prerequisite capability work is closed. Passing source proofs does not pre-pass this stage. |

Waves describe dependencies, not separate agent assignments. Read-only investigation of later work can proceed while earlier implementations are being closed. Heavy engine/inference trials run one at a time on the 8 GB host. Available disk was about 4.2 GiB on September 12; remeasure before a trial and record required scratch/output capacity. No cleanup of user projects or model acquisition is implied by this planning document.

## Shared prerequisites

- [ ] **S01 — Proof register and coverage.** Link each section 2 claim to task IDs below; store source/runtime proof separately from package replay. Record exact commands, fixtures, outputs and missing requirements. PASS requires all 14 areas represented and no skipped/mocked subcase promoted to a real-world pass.
- [ ] **S02 — Resource admission and measurement.** Instrument host pressure, Electron/source UI, backend, reasoner, browser and engine children; log cold/warm latency, peak/settled memory, swap activity, CPU and disk growth. Correct the retained-swap criterion in `server/src/runtime/memory-pressure-guardrail.ts`; test recovery hysteresis and serial heavy-job admission. PASS requires responsiveness, bounded cancellation, no accumulating workers and an explicit supported workload envelope.
- [ ] **S03 — Durable task lifecycle.** Trace `server/src/runtime/pending-production.ts`, `server/src/runtime/production-jobs.ts` and `server/src/routes/conversation.ts`. Persist the unfinished task/clarification where required; preserve original intent, output references and retry lineage across process restart. PASS: interruption at queued/running/result-written stages never loses saved work, duplicates execution or reuses stale authority.
- [ ] **S04 — Test corpus and external prerequisites.** Prepare non-sensitive versioned fixtures, expected outputs and representative held-out tasks. Inventory real accounts, model/runtime availability, physical machine and second-host requirements without exposing secrets. Missing credentials/device/access are explicit blockers, not substitute mock passes. Capture the concrete target before any externally consequential proof.
- [ ] **S05 — Integrated source-runtime proof.** After the area proofs, run the existing cockpit through voice/text, memory, research, software, media and one permitted connector workflow for an hour; inject helper failure, cancellation, restart and offline state. Record p50/p95 latency and every failed/partial step. Then repeat over ordinary work sessions. PASS requires no lost saved work, duplicate effects, stale playback, unexplained task changes or false completion, with performance within the recorded workload budgets.

## A. Governance, evidence and audit

**Unestablished:** whole-product security coverage, persistence/recovery in the final runtime, and authorization for every live connector.

Code: `server/src/runtime/governed-conversation-service.ts`, `server/src/runtime/connector-orchestration-runtime.ts`, `server/src/runtime/connector-permission-grants.ts`, `server/src/storage/credentials-vault.ts`, `server/src/routes/conversation.ts`. Starting tests: `tests/governed-conversation-hardening/run.ts`, `tests/execution-tenant-binding/run.ts`, `tests/tenant-isolation/run.ts`, `tests/recovery-qualification/run.ts`, `tests/comms-send-gate/run.ts`.

- [ ] **G01 — Attack-surface coverage.** Inventory UI/HTTP/IPC routes, upload/parser boundaries, generated execution, browser/network egress, credentials, plugins/nodes, background jobs and updates. For each entry, identify principal, tenant/account binding, allowed effect, rejection path and receipt. Exercise cross-tenant/account access, untrusted-content instruction injection, unsafe paths/redirects, altered artifacts and leaked-secret/log cases. Record residual risks; do not claim that one scanner proves arbitrary code safe.
- [ ] **G02 — Authorization coverage.** Build provider×account×action matrix and trace the live executor. PASS: missing/revoked scope, wrong account, changed payload and replayed approval reject before effect; valid authorized action produces exactly one matching receipt. Finish with the live actions in X03/X04.
- [ ] **G03 — Recovery/integrity.** With an isolated realistic profile, crash/restart during audit append, evidence save and job completion; corrupt a copied artifact and restore a backup. PASS: committed data restored, corruption detected, credentials isolated, truth state preserved and completed effects not replayed. Reapply later to final-package data paths.

Depends on S01–S04; G02 joins connector acceptance, G03 joins M03/S03. Final installed replay: P01/P02/P05 below.

## B. Local reasoning and optional helpers

**Unestablished:** general answer quality, mixed-load latency and helper operation in the eventual package.

Code: `server/src/runtime/local-first-helper.ts`, `server/src/providers/membership-brain.ts`, `server/src/runtime/governed-conversation-service.ts`. Starting tests: `tests/companion-answer-quality/run.ts`, `tests/answer-composition-mempalace/run.ts`, `tests/pending-delegation-continuity/run.ts`.

- [ ] **R01 — Real-model answer benchmark.** Create at least 40 fixed tasks spanning formatting, multi-turn intent, calculations, source-grounded answers, ambiguity and impossible/unsupported requests; reserve a held-out subset. Run the actual selected local model, score against task-specific answers and inspect failures. The observed two-sentence failure must reproduce then pass. PASS requires all deterministic requirements in the committed acceptance set and an explicit reviewed quality result; model drafts remain drafts where correctness is unverified.
- [ ] **R02 — Load and deadline behavior.** Repeat representative tasks cold/warm, with browser activity, queued media and another normal desktop workload. Separate queue, model load, inference and presentation times. Establish numerical budgets before the acceptance run. PASS: budgets met or a clear bounded partial/unavailable result; cancellation promptly stops work; completed local content survives overload/helper failure.
- [ ] **R03 — Real helper round trip.** For each selected Claude/ChatGPT transport, verify login, real complete reply, requested format and visibly retained local work. Test disabled helper, expiry, missing tool, exhausted quota, timeout and truncated output. Record transport and any cost boundary. A website-helper pass does not prove the CLI transport, or vice versa.

Depends on S02/S03/S04, M01 and O02. Final installed replay: P03.

## C. CodeGen

**Unestablished:** arbitrary build-to-spec software, programming-language coverage, debugging real projects and useful real local-model quality.

Code: `server/src/runtime/codegen-core.ts`, `server/src/runtime/coding/local-model-provider.ts`, `server/src/runtime/coding/coding-model-provider.ts`, `server/src/runtime/pending-production.ts`. Starting tests: `tests/codegen-structured-output/run.ts`, `tests/codegen-repair-convergence/run.ts`, `tests/codegen-preview-sandbox-gate/run.ts`, `tests/codegen-model-lane-honesty/run.ts`.

- [ ] **C01 — Language/toolchain matrix.** Inventory emitted project shapes separately from language/runtime support. For each supported language, define actual compile/typecheck, behavior execution, dependency handling and containment. Begin coverage with JS/TS, Python, Go, Rust, Java and C/C++; expand from task demand. An absent compiler produces an explicit unverified result. This starting set does not close “every language.”
- [ ] **C02 — Real-model build-to-spec.** Use held-out briefs beyond fixed archetypes: stateful API with persistence, file-processing CLI, frontend with accessible interactions and an existing-repo modification. Exercise actual local inference→path-safe files→execution→independent acceptance. Capture model provenance and template fallback separately. PASS: requested behavior works; no prompt echo, nonexistent files or silent fallback counted as model generation.
- [ ] **C03 — Real debugging and repair.** Introduce independent faults into isolated copies of real projects: logic bug, failing test, invalid dependency/configuration and multi-file interface mismatch. Have the real model diagnose/repair from execution feedback within a bounded attempt budget. PASS: hidden acceptance tests pass, original tests remain meaningful, unrelated behavior is preserved and exhausted attempts stop honestly.
- [ ] **C04 — Quality and editing continuity.** Review maintainability/security and brief fidelity; request two successive meaningful changes, interrupt/restart and reopen the project. PASS: requested changes survive, tests remain intact, dependencies are reproducible and the cockpit links actual files/preview. Record unsupported requests and model/hardware ceilings.

Depends on G01, S03, R01/R02. Website and AppForge consume C01–C04; do not substitute a template pass for model capability.

## D. Website creation

**Unestablished:** human design acceptance, browser/accessibility coverage, deployment and eventual installed replay.

Code: `server/src/runtime/codegen-core.ts`, `server/src/routes/conversation.ts`, `server/src/runtime/cloudflare-pages-deployment.ts`. Existing artifact: the September 6 Final Continuity Proof documented in the baseline; existing tests: `tests/pending-delegation-continuity/run.ts`, `tests/codegen-flagship-functional/run.ts`.

- [ ] **W01 — Design and brief acceptance.** Generate a new representative brief through the source cockpit, inspect actual desktop/mobile rendering against the supplied visual reference and content requirements, and record operator review. PASS requires approved visual quality and correct content; an H1 or file count cannot close this.
- [ ] **W02 — Interaction/accessibility coverage.** Exercise actual navigation/forms, responsive layout, keyboard-only use, focus, errors and basic screen-reader semantics/contrast in Chromium, Firefox and WebKit where available. PASS: agreed user journeys work with no blocking accessibility or layout failures. Missing browsers remain explicit coverage gaps.
- [ ] **W03 — Real deployment/update.** Prepare an isolated preview target and exact site; after target/authority prerequisites are established, deploy through Solomon's real path, verify public URL/assets/routes and update/rollback. PASS: independently fetched deployed version matches the artifact and failed deploys never claim publication. This concerns generated websites, not packaging Solomon; mapping is not deployment authorization.

Depends on C02/C04 and G02 for publication. Final installed replay: P04.

## E. AppForge

**Unestablished:** real database-backed app delivery, production deployment, upgrades and arbitrary app requirements.

Code: `server/src/apps/appforge/app-spec-planner.ts`, `server/src/apps/appforge/forge-orchestrator.ts`. Starting tests: `tests/appforge-app-scaffold-generator/run.ts`, `tests/appforge-external-adapters/run.ts`, `tests/appforge-forge-orchestrator/run.ts`.

- [ ] **A01 — Real stateful application.** Create a representative CRM/booking app with actual persistent database, required authentication and create/read/update/delete behavior. Restart the backend and verify data. PASS: declared backend actually stores/serves records, isolation holds and an exported archive runs independently; browser local storage cannot stand in for a promised server database.
- [ ] **A02 — Deploy and operate.** Wire/qualify actual generation/backend/hosting adapters; prove the complete pipeline with one authorized isolated target. Verify environment configuration, migrations, service failure and restored operation. Injected deployment URLs are not acceptance.
- [ ] **A03 — Upgrade and broaden requirements.** Add a new data field and behavior to the deployed test app, migrate existing records and perform rollback/recovery. Add a second held-out app shape with materially different requirements. PASS: old data preserved, new requirements work, reproducible export and known unsupported requirements documented.

Depends on G01–G03, C01–C04, W03. Production target and account availability are external prerequisites.

## F. Titan / Blender / FFmpeg / Godot

**Unestablished:** quality, editable round trips, cancellation/recovery, workload resource limits and eventual package delivery.

Code: `server/src/runtime/titan-media-production.ts`, `server/src/runtime/production-jobs.ts`, `server/src/runtime/titan-stack-coordinator.ts`. Starting tests: `tests/titan-media-production/run.ts`, `tests/titan-animation/run.ts`, `tests/titan-surfaces/run.ts`, `tests/engine-context-contracts/run.ts`.

- [ ] **T01 — Real output and quality set.** Through the source cockpit, produce a reference-driven Blender still and GLB, a Godot scene/animation, and an FFmpeg edit from supplied footage. Independently open/play/import outputs and record dimensions/duration/frame validity plus visual review. PASS: requested subject/style/action and media characteristics are satisfied, not just nonempty bytes.
- [ ] **T02 — Editable round trip.** Change geometry/camera/material/timing, export, reimport and continue editing. Verify axes, units, materials, textures, animation and reference provenance across each selected engine boundary. PASS: requested edits persist without destructive unexpected changes; interactive UI is genuinely mounted and usable.
- [ ] **T03 — Lifecycle and resource envelope.** Cancel at queue/start/render/export, force worker crash, restart backend and retry. Measure small/medium/large declared workload classes serially. PASS: no orphan processes, false completion, corrupted final file or unbounded memory/cache growth; ceilings and stronger-worker requirements are explicit.

Depends on S02/S03, C04 where generated scene code is used. O03 and D303 join the cross-engine chain. Final installed replay: P04.

## G. Generative 3D

**Unestablished:** fresh local reproduction, cockpit artifact delivery, subject coverage, quality/performance and text→image→3D.

Code: `server/src/runtime/three-d-generation.ts`, `server/voice-sidecar/triposr_worker.py`. Starting tests: `tests/three-d-generation/run.ts`, `tests/glb-mesh-qa/run.ts`.

- [ ] **D301 — Fresh local image→mesh.** Reproduce the reported chair using the actual TripoSR runtime/weights; record pins, source image, device, elapsed time and output digest. Inspect GLB geometry/colors independently and show it linked to the originating cockpit task. PASS requires actual inference and importable result, not the provider-selector suite.
- [ ] **D302 — Subject and quality coverage.** Run multiple held-out subjects including thin/open structures, an organic object and a hard-surface object. Inspect silhouette, topology, texture/color, scale and failure cases; measure time/memory and cancel/recovery. PASS is a declared reviewed quality envelope, not a guarantee that every object reconstructs correctly.
- [ ] **D303 — Text→image→3D chain.** Qualify a real text-to-image lane first, then pass its actual image into the 3D worker, validate and deliver the model into the scene/editor. Preserve the intermediate image and hashes; prove unavailable first-stage behavior. Reserved Hunyuan/TRELLIS/Meshy rows stay unsupported until their adapters and real outputs are proven.

Depends on S02, T02/T03, R01 and the selected real image runtime. Local missing dependencies or unsuitable hardware stay open; registry presence does not close them.

## H. Fabrication geometry

**Unestablished:** engineering breadth, manufacturing readiness, tolerance/material validation, real toolpaths and physical output.

Code: `server/src/runtime/fabrication-text-to-geometry.ts`, `server/src/runtime/fabrication-execution-adapters.ts`. Starting tests: `tests/fabrication-manifold/run.ts`, `tests/fabrication-text-to-geometry/run.ts`, `tests/fabrication-mesh-qualification/run.ts`.

- [ ] **F01 — Engineering requirements/geometry breadth.** Turn dimensioned briefs into explicit units, fits, loads, material/process assumptions and constraints. Prove several nontrivial parametric parts/assemblies with independent bounds/volume/topology checks. PASS: unsupported geometry/analysis refuses clearly; template enclosures do not establish arbitrary engineering capability.
- [ ] **F02 — Process/material qualification.** For a specific intended manufacturing process and material, validate minimum features, clearances, tolerances and relevant loads using appropriate analysis and expert/physical checks. Record limits for that part/process. A watertight STL alone never earns manufacturing-ready status.
- [ ] **F03 — Toolpath and physical part.** Identify one actual machine/controller and supported toolpath generator; validate units, travel, feed/process settings, dry-run/simulation, stop behavior and operator authority. Produce a bounded test part and measure it against the design. PASS: real machine receipt plus inspected part; a file export or simulated actuation is insufficient.

Depends on G02, S04, RB01/RB02 as applicable. Machine, material and operator/device access are unresolved prerequisites to map before execution. Do not invent a machine or waive physical proof.

## I. Robotics

**Unestablished:** real execution of the Python simulation worker and any physical actuator lane.

Code: `server/src/runtime/fabrication-robotics-runtime.ts`. Starting test: `tests/fabrication-robotics/run.ts` (real Python runtime branch must actually execute, not defer).

- [ ] **RB01 — Real CAD/kinematics worker.** Resolve the actual interpreter/dependencies, run the worker and independently inspect STEP/STL output and FK/IK results. Compare solved pose to intended and deliberately perturbed targets. PASS: nonconstant numerical checks meet recorded tolerance and output remains simulation-only.
- [ ] **RB02 — Planning/simulation/stop path.** For one explicit robot model, qualify joint/workspace limits, reachable/unreachable goals, collision/path checking, trajectory bounds and interrupted simulation. Implement missing pieces found in that trace. PASS: unsafe paths rejected and valid paths produce inspectable trajectories with no hardware calls.
- [ ] **RB03 — Physical adapter.** Implement/qualify a specific attested robot/controller, calibration, command transport, feedback, operator gate and emergency stop; prove bounded motion and communication-loss recovery. PASS requires real sensor/controller feedback and observed motion. Current structurally false `actuated` fields cannot be relabeled into success.

Depends on F01/F02, G02, S04. Actual hardware details and controlled test setup are external requirements; no physical action is authorized by this map.

## J. Voice and personality

**Unestablished:** the complete physical voice loop, interruption, persistence, sleep/wake and final installed parity.

Code: `app/src/dashboard/voice/liveVoiceSession.ts`, `desktop/packaged-speech-orchestrator.mjs`, `server/src/runtime/resident-system-tts.ts`, `desktop/packaged-speech-live-runners.mjs`. Starting tests: `tests/packaged-speech-orchestrator/run.ts`, `tests/resident-system-tts/run.ts`, `tests/voice-personality-settings/run.ts`.

- [ ] **V01 — Physical source-runtime loop.** Using the existing source runtime/native helpers without producing a new package, prove wake, real capture, VAD/STT, relevant answer and audible speaker output over multiple turns and background noise. Record raw-versus-corrected transcript, timings and explicit listening/hearing observation. Fixtures and synthesis-only numbers do not close this.
- [ ] **V02 — Interrupt and recover.** Barge in during synthesis/playback, replace an answer, mute/unmute, deny/regrant permission, suspend/resume and queue another job. PASS: one active turn/audio owner, old audio cannot replay, mute respected and user can recover without killing the process.
- [ ] **V03 — Personality/persistence parity.** Select several personality levels, use typed and spoken turns, confirmations and status narration, then restart. PASS: saved preference retained, appropriate speech changes are observable, underlying facts/authorization unchanged and ordinary private turns do not silently reset to Professional.

Depends on R01/R02, S03 and real microphone/speaker access. Full packaged wake/capture/playback and permission continuity remain P03, not an excuse to package early.

## K. OSIRIS / research / God's Eye

**Unestablished:** live source availability, accuracy/recency, visible rendering, reliable synthesis and real source-frame transformation.

Code: `server/src/runtime/osiris-live-intelligence.ts`, `server/src/runtime/osiris-world-context.ts`, `server/src/runtime/evidence-screenshot-capture.ts`, `server/src/runtime/governed-conversation-service.ts`. Starting tests: `tests/osiris-live-intelligence/run.ts`, `tests/osiris-news-briefing/run.ts`, `tests/osiris-world-context/run.ts`, `tests/evidence-screenshots/run.ts`.

- [ ] **O01 — Actual source/view fidelity.** Verify representative camera/map/news/imagery sources at real requested places/times. Distinguish directory link, captured still, delayed/cached content and working live stream. PASS: visible UI matches the actual source, availability and timestamp; blocked/empty source stays partial without a generated substitute.
- [ ] **O02 — Independent synthesis quality.** Use multiple source families for same-event questions, conflicting reports, stale stories, missing coverage and geographic ambiguity. Score statement-to-source support and recency. PASS: no unrelated-event fusion or inflated confidence; source counts/header/narration agree with actual evidence.
- [ ] **O03 — Captured-frame transformation.** Select a capturable permitted source, preserve original timestamped frame/digest, feed its real local path to Titan/Blender, change a requested element and show original/result side by side. Save/restore to the Twin. PASS: original pixels are actually the input, transformations identified and provenance preserved; metadata-only world context is insufficient.

Depends on G01, M02/M03, R01 and T01/T02. Source availability may block a specific case; replacing the source must preserve the intended proof and be documented.

## L. Memory and ingestion

**Unestablished:** real embedding relevance, format coverage, restart retention, correction/deletion and useful cockpit recall.

Code: `server/src/runtime/semantic-memory-recall.ts`, `server/src/ingestion/ingest-file.ts`, `server/src/routes/memory.ts`. Starting tests: `tests/semantic-memory-recall/run.ts`, `tests/answer-composition-mempalace/run.ts`, `tests/recovery-qualification/run.ts`.

- [ ] **M01 — Real semantic relevance.** Assemble a representative consented/synthetic corpus and at least 30 queries covering paraphrase, no literal overlap, similar-but-wrong documents, contradictions, dates and no-answer cases. Use the actual embedding model; measure retrieval precision/recall and compare lexical fallback. PASS: expected support retrieved and misleading/no-support answers handled correctly against committed labels.
- [ ] **M02 — Ingestion coverage.** Inventory each claimed extension and extraction dependency; exercise text, PDFs (including scans), images, spreadsheets and document formats actually advertised. Include corrupt/oversized/unsupported inputs. PASS: useful content/provenance reaches recall; unsupported extraction is disclosed; quarantine and account/project isolation preserved.
- [ ] **M03 — Durable correction/deletion.** Save, restart, edit/supersede, delete and restore memory/Twin/artifacts. Verify indexes and cached answers reflect changes and no deleted or cross-project record resurfaces. PASS: intended retention semantics and backup recovery match actual behavior, including lexical fallback when the embedding service is down.
- [ ] **M04 — Cockpit recall acceptance.** Ask natural follow-ups about earlier work and an uploaded document; show the correct supporting passages and restored artifacts without redoing unrelated research. PASS: user-visible answer matches retained context, no invented memory and uncertainty is explicit.

Depends on G01/G03, S03/S04; M01/M02 feed reasoning and research acceptance. Final package path replay: P02.

## M. Connectors

**Unestablished:** Gmail/Drive reliability, OAuth/reconnect, other requested services, multi-account isolation and real writes.

Code: `server/src/runtime/connector-oauth-runtime.ts`, `server/src/runtime/connector-orchestration-runtime.ts`, `server/src/runtime/google-workspace-readonly-auth.ts`, `server/src/runtime/connector-permission-grants.ts`. Starting tests: `tests/connector-oauth-onboarding/run.ts`, `tests/google-workspace-live-readonly/run.ts`, `tests/generic-mcp-connector/run.ts`, `tests/comms-send-gate/run.ts`.

- [ ] **X01 — Account/action coverage matrix.** Map Gmail, Drive, Calendar, GitHub, Claude/ChatGPT transports, YouTube/video sources, Discord, Ronin site, Facebook groups, LinkedIn, public imagery and multiple Clover merchants to implemented adapters, requested actions, credential/scope prerequisites and proof status. Flag unsupported actions; generic HTTP/MCP availability does not prove provider support.
- [ ] **X02 — Live reads and lifecycle.** For every required read, verify actual content, correct account, source receipt and final cockpit rendering; then expire/revoke credentials, restart the runtime, disconnect the bridge and restore access. PASS: bounded timeouts, truthful reconnect status and useful partial results; browser session/API OAuth proof stays separate.
- [ ] **X03 — Multi-account isolation.** Bind at least two real test identities/merchants where the requirement needs them. Read/switch/reconnect, then test a failure in one identity. PASS: no fallback to another account, mixed caches, leaked data or wrong-target proposal; each receipt names the correct binding.
- [ ] **X04 — Required writes.** Prepare one concrete approved test action per required write class, verify content/target then execute through Solomon and inspect provider state. Inject retry/ambiguous response/revocation/changed-payload cases in isolated tests first. PASS: exactly intended effect, no duplicate effect and auditable recovery. Sending/publishing/spending needs action-specific authorization; this planning request does not grant it.

Depends on G01/G02, S03/S04. Prior credential-exposure remediation is a prerequisite to confirm without reading/printing secrets. Missing provider access remains an open blocker.

## N. Mesh and capability acquisition

**Unestablished:** physical second-device compute, useful offload, lost-peer recovery, mature Kingmaker and sustained capability graduation.

Code: `server/src/runtime/compute-mesh-dispatch.ts`, `server/src/runtime/mesh-lan-transport.ts`, `server/src/runtime/capability-acquisition-loop.ts`, `server/src/runtime/capability-acquisition.ts`. Starting tests: `tests/compute-mesh-dispatch/run.ts`, `tests/mesh-2device-acceptance/run.ts`, `tests/capability-acquisition-loop/run.ts`, `tests/capability-acquisition-route/run.ts`.

- [ ] **K01 — Real second-host compute.** Inventory an actual available worker, pair persistent identities and dispatch a real coding/render job from this Mac. Independently verify the returned artifact and report memory/latency savings. PASS: two physical hosts and useful computation; two processes on localhost or an alert-only exchange do not qualify.
- [ ] **K02 — Lost-peer and artifact recovery.** Disconnect/restart a peer mid-job, tamper with a result and replay a completed request. PASS: wrong/tampered results rejected, retries/reassignment bounded, output hashes intact and reconnect uses the correct identity without duplicate completion. Qualify model/artifact transfer/cache behavior required for the actual job.
- [ ] **K03 — Sustained acquisition/graduation.** Run real candidate discovery→proposal→authorized acquisition/build→sandbox→behavior validation→registration→reuse, repeatedly across independent tasks. Introduce a failure to verify graduation streak resets; prove rollback and revocation. PASS: a reusable capability delivers actual outcomes, not self-reported score entries or mock extraction runs.
- [ ] **K04 — Kingmaker operational scope.** Inventory what exists versus what must be built for the intended Kingmaker authority, receiving/sandboxing reports, policy/control and acknowledged durable delivery. Run the actual receiver on its intended host, prove authorized control and refusal, and recover the outbox after interruption. PASS: end-to-end operation, not a schema, reserved service name or loopback transport. No new Solomon package is required to build/test this source/service work.

Depends on G01–G03, C02/C03, S02/S04 and actual second-host access. Missing Kingmaker service or hardware stays open rather than being reclassified as optional completion.

## First concrete engineering work packets

1. **S01/S04:** build the proof/coverage register from this map, enumerate actual service/device/model prerequisites, define labeled test fixtures. No package build.
2. **S02:** reproduce retained-swap false pressure, implement better sampling/admission/recovery and measure one local answer with browser load. No render/inference pile-up.
3. **S03/G03/M03:** close restart durability for pending tasks, results and corrected/deleted memory using an isolated profile.
4. **M01/R01/O02:** real embeddings and real-model answers against the labeled corpus; correct source/format failures before expensive generation.
5. **V01–V03:** close physical voice/personality against the source runtime/native helpers; retain final package replay as pending.
6. **C01–C04:** real-model generation and repair beyond templates, then website/AppForge acceptance; proceed through the remaining waves.

This is an ordered implementation queue, not a claim those packets ran during mapping. Component compilation/tests are allowed as part of implementation. New Solomon packaging, stamping a release candidate or installing a replacement app is not part of these packets.

## Final package-only verification — deliberately deferred

The following are not pre-package capability passes and are not available to run now under the operator's sequencing direction. Preserve them as `DEFERRED_PACKAGE` until prerequisite work is closed; then build the first candidate and perform these checks on that exact artifact.

- **P01:** cold/warm launch, relocated dependency resolution, occupied ports, native helper availability, signing and permissions with development servers stopped.
- **P02:** real installed-profile paths, history/memory/evidence integrity, crash/recovery, backup restore and upgrade retention.
- **P03:** full physical wake→answer→audio, barge-in, sleep/wake, personality persistence and helper transports in the installed app.
- **P04:** installed-cockpit website/software/app/media/3D workflows match the source-proven artifacts and behavior.
- **P05:** installed live connector identities/authorization and mixed-workload resource acceptance match source results.

Do not announce section 2 fully established until these package-specific requirements also pass. The package hold is a documented execution rule, not a new CI-enforced script in this mapping pass.
