# Local stack gap plan and Solomon/TSS compliance plan

Date: 2026-12-27. Base: this checkout of `kingmaker` (`8dabbbda`), `ronininc/TSS` main tree, and the TSS README.
Status: plan only. No code was changed for it. Each gap names the files it would touch.

## Status update 2026-12-29

Done in the working tree:
- **CLI for the brain slot and ability forge.** `kingmaker brain slot list | register | remove | bind | unbind | check` (`lib/brain-cli.mjs`, wired in `lib/cli.mjs`) and `kingmaker ability forge | mint-skill | gap` (`lib/ability-cli.mjs`, wired in `lib/cli.mjs`) are in place. Tests: `test/brain-slot-cli.test.mjs`, `test/ability-cli.test.mjs`. The CLI never approves, accepts or graduates an ability; forge exits 0 only for `gated`.
- **Lane ladder in the live turn (partial).** `lib/client.mjs` (`turn`) and `lib/execution-loop.mjs`
  (`createExecutionLoop().run`) call `runLaneLadder`. Callers can pass cheap read-only lane handlers; the governed
  engine turn is always the last lane. No default cheap lane is set in `client.turn()` yet. Method request already
  used the ladder (`lib/method-request.mjs`).
- **Ability forge.** `lib/ability-forge.mjs` runs requirement → draft → screens → Oracle → GATED proposal. It never
  graduates, approves or accepts. See `docs/ABILITY-FORGE.md`. Local skill mint is still blocked without an
  independent review (`INDEPENDENT_LOCAL_REVIEW_REQUIRED`).
- **Chosen-first helpers (partial).** `lib/absorb.mjs` has `rankedSkills`, `orderConnectors` and
  `connectorResultOutcome`; `skillBrief` uses `rankedSkills`. `lib/cli.mjs` now orders enabled non-MCP candidates
  with `orderConnectors` before exact-name matching and scores absorbed runs with `connectorResultOutcome`. Still
  open: selection needs an exact user-named program, and the absorbed score still measures model prose because
  `connectorTurn` does not return the real MCP tool result.
- **Brain slot.** `lib/brain-gateway.mjs` has `registerBrain`, `unregisterBrain`, `checkBrain`, `bindBrainToSeat`,
  `unbindBrainSeat`, `readBrainSlot`, `createBrainSeat` and `createBrainGateway({ state })`. CLI: `kingmaker brain
  slot list | register | remove | bind | unbind | check`. `kingmaker library serve` passes the state, so the bound brain
  answers the `kingmaker` seat; with no other model server found, `library serve | ask | chat` use the bound brain.
  The brain-neutral reply contract was already in `lib/open-jev.mjs`. The merged Open-Jev-2B GGUF is not pinned.
- **Voice claim.** `README.md`, `lib/voice.mjs` (comment), `docs/SYSTEM-REQUIREMENTS.md` and the new
  `test/voice-kokoro.test.mjs` now state one truth: Kokoro is the default English reply voice with a `say` fallback.
  No weights-hash manifest is pinned in this repo.
- **Ownership docs.** `docs/kingmaker-solomon-split-architecture.md` and
  `docs/RONIN_OWNERSHIP_KINGMAKER_SOLOMON_ARCHITECTURE.md` now state the same order: Solomon is on top when
  installed, Kingmaker runs under it, and Kingmaker runs alone when Solomon is absent. The Solomon server lives in
  `ronininc/TSS`, not this repo.
- **REA.** `lib/rea.mjs` fails closed on file-walk truncation (`unscanned.truncated`, verdict `sandboxed`, never
  `clean`) and exports `inspectRemoteUnread()` (`rejected`, `unscanned.remote`). `lib/connectors.mjs` now uses it
  for remote MCP servers (saved, disabled, never sent to the hub) and runs CLI-Hub install hooks under a network-deny
  sandbox on macOS, failing closed elsewhere. Install hooks still run before REA reads the installed target.
- **Community learning (Mac side).** `lib/fleet-transport.mjs` and `lib/sharing.mjs` have the incoming path
  (signed `POST /learning-bundle`, one-use nonce, trial, preferences-only adopt), and `lib/cli.mjs` passes the
  transport's   `pullLearning` into `openSharing`. The daily run now calls `receive` with the kept preferences
  (`dailyCommunity` in `lib/sharing.mjs`). The Worker `POST /learning-bundle` route now serves the signed bundle from
  the `FLEET_BUNDLES` R2 store (503 if the binding or bundle is missing or invalid), and the scheduled handler
  aggregates closed inputs from `incoming/<install>/<id>.json` into `bundles/<install>.json`. Still open: a sender
  for those closed inputs, the bucket binding, and the deployment.

Still open: the rest of the items below (skip-what-is-not-needed gate, live reflex path proof, local independent
review receipt, capability-acquisition ownership split, spoken question cards, live voice proof, weight learning,
shared Kingmaker/Solomon startup and gate contract, TSS legal and compliance files, install-location compliance
profile). Release state is unchanged: PR #85 and launcher PR #47 open, no signed 4.6.4 build, no Mac proof.

## 1. Selective local stack use

Goal: use the smallest lane that can do the task. Use the full stack (harness, Hermes, OpenBot, cloud) only when the small lane fails the Oracle.

What exists now:
- `lib/profile.mjs` — picks model tiers by host RAM (`abliteratedModelEnv`, `abliteratedCoder`, `LARGE_BRAIN_MIN_GB = 16`). This is device sizing, not task sizing.
- `lib/request-intent.mjs` — classifies a request (question, investigation, language).
- `lib/decision-router.mjs` — per-question outcomes: `auto-proceed` or `route-to-reasoning`.
- `lib/reflex-layer.mjs`, `lib/reflex-producers.mjs` — reflex fast path.
- `lib/open-jev.mjs` — routes a request to one of up to 7 methods via a small local model.
- `lib/execution-loop.mjs`, `lib/indexed-weight-selector.mjs`, `lib/mac-profiles.mjs`, `lib/brain-library.mjs`.
- `README.md` lines 141–155 (Seeker, Core Loop, Oracle, Metering, Weight Hunter) describe the design.

Missing, ranked by value:
1. **One task ladder.** A single router that tries lanes in order (reflex → small model → larger local model → harness/Solomon) and escalates only on a failed Oracle check. **Done 2026-12-29, partial:** `lib/lane-router.mjs` is wired into `lib/client.mjs` (`turn`) and `lib/execution-loop.mjs` (`run`). Callers supply the cheap read-only handlers; `client.turn()` sets no default cheap lane, and model choice still comes from host memory (`lib/profile.mjs`).
2. **Skip-what-is-not-needed gate.** Before dispatch to Solomon/Hermes/OpenBot, check that the task needs that part. Not found in code. Touch: `lib/execution-loop.mjs`, `lib/twin-routing.mjs`, `lib/mcp.mjs`.
3. **Use the reflex path in the live turn.** Confirm `reflex-layer.mjs` is called on each real turn (it is tested in `tests/reflex-seam.test.mjs`, but the live wiring is not proven here). Touch: `lib/client.mjs`.

## 2. Engine for producing new abilities under Kingmaker doctrine

Goal: a requirement in plain language becomes a governed new ability: draft → isolated test → Oracle pass/fail → GATED proposal → owner approval. It never graduates on its own.

What exists now:
- `core/skills/create-skill-gen/SKILL.md` (+ `references/interfaces.md`, `scripts/verify-interfaces.sh`) — the doctrine for self-capability creation. It drives `capability-acquisition.ts`, `capability-acquisition-loop.ts`, `capability-vault.ts`, `kingmaker-mailbox.ts`, which live in the Solomon server (`server/src` in TSS), not in this checkout.
- `lib/skill-create.mjs` — writes a skill folder. It first calls `reviewSkillMint` in `lib/reusable-skill-policy.mjs`; an unreviewed skill is refused.
- `lib/ability-pipeline.mjs` — propose → review → approve → accept → revoke, with separate owner Ed25519 keys and the privacy/REA/Armor screens.
- `lib/method-conductor.mjs`, `lib/method-from-source.mjs`, `lib/method-iteration.mjs` — method parsing, test conduction, iteration.
- `lib/rea.mjs`, `lib/learning-armor-scan.mjs`, `lib/absorb.mjs`, `lib/corpus-guard.mjs` — safety screens and candidate skills.
- `docs/LEARNING-STACK.md` — maps the four learning layers and states what is built and what is partial.

Missing, ranked by value:
1. **A runnable ability-authoring driver inside Kingmaker.** **Done 2026-12-29:**   `lib/ability-forge.mjs` (`forgeAbility`) runs requirement → draft → screens → Oracle → GATED proposal via `ability-pipeline.proposeAbility`. It never approves, accepts or graduates. CLI: `kingmaker ability forge` (see `docs/ABILITY-FORGE.md`). No UI command calls it yet.
2. **Chosen-first wiring for abilities.** **Partial 2026-12-29:** `lib/absorb.mjs` has `rankedSkills`, `orderConnectors` and `connectorResultOutcome`; `lib/cli.mjs` orders candidates with `orderConnectors` and scores absorbed runs with `connectorResultOutcome`. But selection still requires an exact user-named program and the score still comes from model prose, so a new ability is not picked first from a free-form request yet. Touch: `lib/tool-discovery.mjs`, `lib/client.mjs`, `lib/absorb.mjs`.
3. **Local review receipt.** `reviewSkillMint` needs an independent review. Without Solomon running there is no local way to produce that receipt, so new skills stay blocked. Touch: `lib/reusable-skill-policy.mjs`.
4. **Split ownership of the loop.** `create-skill-gen` points at Solomon server files that are not in this repo. Decide which repo owns the acquisition lifecycle and keep one copy. Touch: `core/skills/create-skill-gen/references/interfaces.md`, TSS `server/src`.

## 3. Parakeet + Kokoro 82M conversation flow

Goal: the stack talks with the user. Parakeet turns speech into text. The harness asks structured questions with options (the "Questions 4 of 4" card in the app). Kokoro 82M speaks each question and option. The voice answer maps back to the chosen option.

What exists now:
- `lib/parakeet-runtime.mjs` — Parakeet TDT 0.6B v3 only, pinned model and engine SHA, PCM over a pipe, no audio files.
- `lib/voice.mjs` — mic → endpoint → `transcribeVoiceSamples` (Parakeet or whisper.cpp fallback) → turn → Kokoro server, `say` fallback; `SOL_GHOST_TTS=say` forces the system voice.
- `light-runtime/voice/voice.mjs`, `light-runtime/voice/vendor/kokoro/kokoro.web.js` — browser-side Kokoro.
- `lib/producers/produce-voice-synth.mjs` / `.py`, `core/skills/skill-kokoro-tts-tool/` — voice synthesis.
- `lib/phone-voice.mjs`, `test/parakeet-runtime.test.mjs`, `test/voice-synth.test.mjs`, `app/Kingmaker.swift`.
- TTS/STT claims: `README.md` and `lib/voice.mjs` now agree that Kokoro is the default English reply voice with a `say` fallback. `README.md` still says mic capture and wake word are not live-tested.

Missing, ranked by value:
1. **Settle the Kokoro claim and make 82M the default.** **Claim fixed 2026-12-29:** `README.md`, the `lib/voice.mjs` comment and `docs/SYSTEM-REQUIREMENTS.md` now agree that Kokoro is the default English reply voice with a `say` fallback. **Still open:** a pinned weights-hash manifest. The server ships in the engine runtime (TSS), not this repo.
2. **Speak the structured questions.** The question card exists in the app, not as audio. Add: question text + options to speech, a short answer grammar ("one", "the first one", option words) mapped back to the option index by Parakeet text. Touch: `app/Kingmaker.swift`, `lib/voice.mjs`, `lib/parakeet-runtime.mjs`, the question/answer module behind the card.
3. **Live proof on real hardware.** Run the full loop (mic → Parakeet → question card → Kokoro → answer) and record the evidence. Touch: `test/parakeet-runtime.test.mjs`, a new live proof script, `docs/VOICE-*`.

## 4. Open Jev: any on-device brain inherits the abilities

Goal: a user loads any brain that runs on their device. Kingmaker's skills, routing and gates work with it unchanged.

What exists now:
- `lib/open-jev.mjs` — method router. Loopback Ollama only, fixed default model `huihui_ai/qwen3-abliterated:0.6b`, reads letter scores from first-token logprobs, confidence floor 0.60, "none of these" option, falls back to keyword pick.
- `lib/open-jev-working-set.mjs`, `lib/open-jev-tensor-pull.mjs`, `bin/jev-tensors/` — bundled tensor-slot adapter and pinned pull.
- `jev-housing/` — Open-Jev-2B is an adapter package (LoRA + scalar head); the servable merged GGUF entry is `jev-merged-entry.json`.
- `lib/brain-gateway.mjs` — local `/v1` gateway on port 8765 (`connectSettings`) with recall; `seat` model.
- `lib/reflex-layer.mjs`, `lib/decision-router.mjs` — other small-model decision paths.
- `docs/BRAIN-LIBRARY-CONNECT.md`, `docs/MODEL-EVIDENCE-OWNERSHIP.md`.

Missing, ranked by value:
1. **Brain-neutral router contract.** Already in `lib/open-jev.mjs` (reply transport with two agreeing samples; tests in `test/open-jev-contract.test.mjs`). The Ollama logprobs path still works.
2. **User brain slot.** **API and CLI done 2026-12-29:** `lib/brain-gateway.mjs` has `registerBrain`, `checkBrain`, `bindBrainToSeat`, `createBrainGateway({ state })` and capability tags (`can answer`, `can route`, `can speak`, `can call tools`). It stores only a `keyEnv` env-var name, and only loopback `/v1` addresses. CLI: `kingmaker brain slot list | register | remove | bind | unbind | check`. `kingmaker library serve | ask | chat` use the bound brain. Still open: `lib/profile.mjs` does not read the slot, and the merged Open-Jev-2B GGUF is not pinned.
3. **Abilities that do not assume a model.** Each skill/method must state what it needs from the brain; a weak brain gets smaller tools and the Oracle still gates the result. Touch: `lib/tool-discovery.mjs`, `core/skills/*/SKILL.md` headers, `lib/ability-pipeline.mjs`.
4. **Servable scorer.** Ship or pin the merged Open-Jev-2B GGUF so routing does not depend on Ollama logprobs. Touch: `jev-housing/jev-merged-entry.json`, `lib/open-jev-working-set.mjs`.

## 5. Kingmaker and Solomon as one unit (Solomon = DLC governance on top)

Observed facts:
- The two docs disagree on who is on top. `docs/kingmaker-solomon-split-architecture.md` says Solomon is the customer product and Kingmaker is the founder OS; "Kingmaker must not be required for Solomon to function". `ronininc/TSS` README line 102 and 110 say Solomon is the top level, Kingmaker is the orchestration layer under it, and a request enters Solomon when Solomon is present, Kingmaker when it is not. Your stated model matches TSS. The architecture doc must change to match, or the split is ambiguous.
- The only Solomon integration in this checkout is `lib/solomon-heartbeat.mjs` (probes `http://127.0.0.1:3301/api/health`, then posts a beat to the CRM; called from `lib/runtime.mjs`). `3301` appears in no other file under `lib`, `scripts`, or `app`. The engine is driven through `SOLOMON_*` env names in `lib/profile.mjs` and `lib/runtime.mjs`, so this checkout runs the Solomon server as its backend. This checkout has no `solomon/` directory, but `AGENTS.md` refers to `solomon/AGENTS.md`.
- Solomon's own code is in TSS: `server/`, `solomon`, `hermes-wrapper/`, `extensions/`, `contracts/`. TSS has a `contracts/` tree; this checkout has `contracts/` too. No shared versioned contract between the two repos was checked in this pass.

Missing, ranked by value:
1. **One ownership statement.** **Done 2026-12-29 in this repo:** `docs/kingmaker-solomon-split-architecture.md` and `docs/RONIN_OWNERSHIP_KINGMAKER_SOLOMON_ARCHITECTURE.md` state one order (Solomon top when installed, Kingmaker under it, Kingmaker alone when Solomon is absent) and note that the Solomon server lives in `ronininc/TSS`. The TSS README was not changed here.
2. **One startup and health contract.** Kingmaker starts and supervises the Solomon backend, checks `/api/health` before any job, and does not start a second model server. Today only the heartbeat probes liveness. Touch: `lib/runtime.mjs`, `lib/solomon-heartbeat.mjs`, TSS `server/src`.
3. **One ability and gate source.** Solomon's capability acquisition and Kingmaker's `ability-pipeline` must read the same contracts and the same gates (money, outbound, connector writes, proposals). Touch: `contracts/`, TSS `contracts/`, `lib/ability-pipeline.mjs`.

## 6. TSS compliance and install-location settings

Observed facts about TSS (main branch tree):
- Root has no `LICENSE`, `PRIVACY.md`, `TERMS.md`, `SECURITY.md`, or `COMPLIANCE.md` (all five exist in Kingmaker: `LICENSE`, `PRIVACY.md`, `TERMS.md`, `COMMERCIAL-LICENSE.md`, `AI-EXCLUSION.md`, `THIRD_PARTY_NOTICES.md`).
- TSS README line 3700: "Unless otherwise stated in a separate license file, all rights are reserved. … Future licensing terms may be formalized in a dedicated LICENSE file."
- `legal/` holds only two sales documents (`Ronin-Commission-Sales-Rep-Agreement.html`, `Ronin-Reseller-5050-Partnership.html`). `security/` holds only `assistant-integrity`.
- Existing policy material: `SECURITY_TRUST_BOUNDARIES.md`, `docs/TRUTH_BOUNDARIES.md`, `docs/RELEASE_GATES.md`, `docs/security/`, `docs/SOLOMON_OWNER_VOICE_GATE.md`, `docs/CONTROLLED_VALIDATION_STATUS.md`.
- The word "compliance" appears in the README only as an example in "Deterministic Reasoning" (line 1510). No install-location or jurisdiction setting was found.
- "meets all compliance standards" cannot be proven by a repo alone. It needs counsel and, for certifications (SOC 2, ISO 27001), an audit.

Missing, ranked by value:
1. **Base legal and policy files in TSS.** `LICENSE`, `TERMS.md`, `PRIVACY.md`, `SECURITY.md`, `THIRD_PARTY_NOTICES.md`, `AI-EXCLUSION.md` at the root, consistent with Kingmaker's. High value, low cost.
2. **Install-location compliance profile.** A local module that reads the install path (`/Applications` vs user home), the OS locale and region, and an owner-set country on first run. It picks a named profile (for example `us-default`, `eu-gdpr`, `uk`, `ca`, `au`, `restricted`) that sets data-retention days, telemetry default (off), consent wording, export-control and sanctions screen on, and licence text. It writes a local decision receipt (inputs, profile, date, hash). It never calls the network to decide. Unknown or conflicting location fails closed to the strictest profile and asks the owner. Touch: new `compliance/profiles.json` + `server/src/compliance-profile.ts`; installers `install.sh`, `installer/`, `Solomon-Setup.bat`; first-run UI `app/`/`desktop/`; release gate `docs/RELEASE_GATES.md`.
3. **Compliance gates in release and start.** Refuse start when the compliance receipt is missing; add a compliance check to `docs/RELEASE_GATES.md` and the release script. Touch: `launcher.mjs`, `scripts/`, `docs/RELEASE_GATES.md`.
4. **Legal review of each profile.** The profile table is a legal claim. It must be reviewed by counsel before it ships. Not a code task.

## Suggested order

1. Ownership statement fix (§5.1) and TSS base legal files (§6.1) — cheap, remove real risk.
2. Router escalation ladder (§1.1) and brain-neutral Open Jev contract plus brain slot (§4.1, §4.2) — they unblock "any brain gets the abilities".
3. Ability-forge driver (§2.1) and chosen-first skill wiring (§2.2).
4. Voice: settle Kokoro (§3.1), speak the question card (§3.2), live proof (§3.3).
5. Install-location compliance profile (§6.2, §6.3) with counsel (§6.4).

## Follow-ups to brainstorm

Ideas beyond the gated gaps above. None is built yet.

**Lane ladder (`lib/lane-router.mjs`)**
- Give `runLaneLadder` default cheap-lane handlers and a real Oracle per request type; it is wired into `lib/client.mjs` (`turn`) and `lib/execution-loop.mjs`, but callers still supply the cheap handlers.
- Record lane cost (time, tokens, memory) on each attempt so the ladder can be tuned from evidence, not guesses.
- Cache a reflex answer as a reusable method after N passes (ties to the ability forge and to chosen-first wiring).
- A "why this lane" line in the reply, so the user can see that the small lane was used and why it escalated.

**Ability forge**
- A small cookbook of Oracle checks (file exists, command exits 0, hash matches, test passes) so each new ability states its pass rule up front.
- A regression run for every minted ability when a method or model changes; a skill that regresses is quarantined, not silently retired.
- An owner-only review screen that shows the draft, the test evidence and the gate state in one place.
- Export and import of owner-approved abilities between installs, reusing `lib/ability-pipeline.mjs` signatures.
- A test that a plain-language request with no matching skill ends in a GATED proposal, never in an auto-graduated skill.

**Parakeet + Kokoro 82M conversation**
- Barge-in: stop Kokoro speech when the user starts talking.
- Wake detector on the bundled KWS spotter instead of whisper on every segment (README line 509).
- Speak only the question and the first three options, then "or say the number"; read the rest on request.
- Short-answer map: "one", "the first", "A", or a word from the option label, tested against real Parakeet output.
- A voice receipt per spoken question (transcript, chosen option, model hashes, time) so a wrong answer is traceable.

**Open Jev and the brain slot**
- Grammar-constrained letter output where the runtime supports it (llama.cpp grammar, Ollama JSON schema); fall back to the two-sample reply contract otherwise.
- Compare the two transports (logprobs vs reply) on the same routing check and store the result per brain, so a weak brain is known before it is trusted.
- A per-brain capability record (routes / speaks / calls tools / context size) in the Brain Library entry.
- One adapter shape for the `ask({ system, user })` contract so Ollama, llama.cpp, MLX and LM Studio each need only a few lines.
- Re-test `openJevPick` callers (`lib/model-seat.mjs`, `lib/bug-evidence.mjs`, `lib/method-writing.mjs`) against the reply contract.

**Kingmaker + Solomon unit**
- A shared contract test that runs in both repos and fails when the stack order, port 3301 health route or gate list drifts apart.
- One version handshake at startup: Kingmaker states the Solomon version it expects; a mismatch is reported, never auto-upgraded.
- One gate list constant shared by both repos (money, outbound messages, connector writes, proposals).
- Decide which repo owns the capability-acquisition lifecycle and delete or point the other copy.

**TSS compliance**
- The install-location profile module and its receipt (plan §6.2).
- A compliance section in the TSS README, written in plain words, with the licence and privacy links.
- A periodic check that the saved receipt still matches the install path (an install moved across regions is flagged).
- A per-tenant compliance profile for the CRM, so one deployment can serve customers in two regions.
- A counsel sign-off record per profile, with a date and a hash of the profile table it covers.

