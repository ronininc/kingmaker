# Solomon completion handoff — 2026-09-07

## Mission

Finish Solomon as a local-first, voice-operated business and production cockpit. Local engines remain authoritative; cloud memberships and connectors supplement only when the task requires them. Every completed claim needs an observed artifact, connector receipt, or cited evidence. A timeout, placeholder, proposal, or model draft is never success.

## Current live runtime

- Repository: `/Users/robbiebrown/Projects/TSS`
- App/API: `http://127.0.0.1:3001/`
- Start: `cd server && npm run dev`
- Data: `server/data/sqlite/solomon.db`
- The working tree contains extensive intentional, uncommitted work. Inspect before editing and do not reset or discard unrelated changes.
- Never copy credentials into this file. Credentials previously pasted in chat must be rotated before production use.

## Completed and proved in the latest passes

### Local-first and helper truth

- `server/src/runtime/local-first-helper.ts` rejects numbered placeholders, bracket templates, TODO/TBD, and interpolation placeholders as complete output.
- Claude membership auth status is cached for 60 seconds in `server/src/providers/membership-brain.ts`.
- Explicit helper waits are bounded at 30 seconds in `server/src/runtime/delegation-lane.ts`.
- `server/src/routes/conversation.ts` preserves a completed local result when a supplementary helper times out and suppresses incomplete templates.
- Claude membership scheduling proof returned an answer matching the deterministic local solver; this establishes one working helper path, not universal helper reliability.

### Pending task continuity and real execution

- Explicit new production commands discard stale slot questions instead of being swallowed as answers.
- Website tasks keep the original task through confirmation, create real files, open a local preview, and report incomplete validation honestly.
- Blender still requests route to Blender; video-to-still corrections ask for the missing still subject.
- Live Blender proofs produced a football and luxury-car artifact. Latest known car image: `server/data/evidence-screenshots/titan-7d61741147b686bf.png`.

### Kentucky OSIRIS routing fix

Observed failure: STT recorded `Show me life feeds in Kentucky.` The old parser required literal `live` plus `CCTV`, then Titan interpreted `show` as media and rendered the offline Phoenix sample.

Changes:

- Added `server/src/runtime/osiris-live-view-intent.ts`, a narrow live-geographic-view recognizer. It accepts `live/life view(s)/feed(s)` plus a place and rejects explicit create/render/3-D requests.
- `parseOsirisResearch` now routes that intent to `regional-cctv-directory`.
- Kentucky maps to OSIRIS's real `us-east` bucket, then results are filtered back to Kentucky. The real response currently contains `Cincinnati-Covington EarthCam`.
- Added OSIRIS support for its actual `feed_url` and `external_url` fields.
- Empty place matches now fail with `NO_CAMERAS_FOUND_FOR_<PLACE>` instead of claiming a successful live view.
- The task selector marks OSIRIS required and adds LIVE_DATA + SPATIAL_DATA.
- The engine router suppresses Titan for a pure live geographic evidence view.
- The cache key includes the requested region to prevent one area's cameras leaking into another area's result.

Live proof after restart:

- Exact command: `Show me life feeds in Kentucky.`
- Result: OSIRIS on-demand brief, one Kentucky public-camera listing, `Cincinnati-Covington EarthCam`, source marked `LIVE_LINK`, fetched at `2026-09-07T11:09:32Z`.
- Titan did not run.

Focused validation passed:

- `node --experimental-sqlite ./server/node_modules/tsx/dist/cli.mjs tests/osiris-live-intelligence/run.ts`
- `cd server && npm run build`
- `cd app && npm run build`
- Exact selector diagnostic chooses only Conductor + Evidence and requires `osiris-live-intelligence`.

## Highest-priority unfinished work

### 0. Turn useful public systems into governed build proposals

The current capability scout mostly searches curated GitHub repositories. Expand it so a useful public resource encountered during research, such as OSIRIS, can become a capability-pattern proposal:

1. Record the public source pages, documented APIs, visible inputs/outputs, update cadence, and license/terms; never copy private code or bypass access controls.
2. Decompose the observed product into neutral capabilities rather than cloning its branding or implementation.
3. Compare those capabilities with the registered local skills and working adapters.
4. Identify reuse, missing pieces, data dependencies, hardware requirements, maintenance cost, and tests.
5. Present a concise operator proposal: what Solomon found, why it matters to the current goals, what can run locally, what remains externally dependent, and the exact acceptance proof.
6. Ask the user whether to build the proposed capability. Discovery may happen in the background; code acquisition, implementation, installation, or activation remains user-gated.
7. If approved, preserve the proposal as the parent requirement through CodeGen/Fabrication/Titan execution and do not report success until the new capability passes its acceptance proof and is registered.

OSIRIS is the first acceptance case: Solomon should propose a local live-intelligence fabric using independently sourced camera directories, incident/news feeds, maritime/aviation data, maps, provenance capture, and the existing evidence square, while retaining OSIRIS as one upstream source rather than a permanent architectural dependency.

### 1. Join OSIRIS evidence to Titan/Blender as a source asset

OSIRIS and Titan currently meet only in the cockpit UI. Titan receives text/scene specs, not a captured OSIRIS frame. Build a governed source-aware relay:

1. Parse commands such as `Use a live Kentucky camera as the base for ...` separately from pure `show me a live view` requests.
2. Run OSIRIS first and select a viewable `previewUrl` or capturable live page.
3. Capture a timestamped frame locally. Record original URL, retrieval time, digest, provider, and usage boundary.
4. Pass that local frame path into Titan/Blender/OpenArt as the source image instead of generating a replacement from text.
5. Keep the untouched evidence frame beside the transformed result in the evidence square.
6. If there is only a directory link or the page blocks capture, stop with `PARTIAL`; do not fabricate pixels or claim live footage.
7. Add barge-in controls so voice changes update the active transformation without losing provenance.

### 2. Fix the answer truth indicators for OSIRIS

The successful live Kentucky proof displayed a source card, but the answer header simultaneously said `NO CONFIDENCE SCORE` and `no sources`. Trace `connectorReadTurnData` in `server/src/routes/conversation.ts` through `app/src/App.tsx` and the answer contract. Populate the normal confidence/source counters from the OSIRIS result. Keep the existing 30% directory confidence and the warning that availability/content were not independently verified.

### 3. Make voice transcription correction general

The Kentucky route handles the observed `life feeds` substitution locally. The composer still needs a general, deterministic correction layer for high-confidence domain phrases, preserving the raw transcript in the ledger. Never silently rewrite names, amounts, addresses, recipients, or destructive commands.

### 4. Connector reliability

- Google: Chrome reader can inspect signed-in Gmail/Drive/Calendar previews, but it reconnects poorly after server restarts. Add extension heartbeat/reconnect and prove all three reads after restart. Mutations need explicit scopes, review, and approval receipts.
- GitHub: the detailed repository read previously returned `ABORTED`. Validate token presence/scopes without printing it, call the native GitHub reader directly, then prove issues + pull requests + workflows in one cockpit command.
- Claude: membership CLI auth works and one scheduling proof passed; retain local completion when helpers time out.
- ChatGPT website helper: still timed out. Diagnose DOM/completion detection and signed-in state; keep it advisory.
- Never use website sessions as a substitute for unsupported provider API access. Membership paths remain browser/CLI helpers with bounded failure handling.

### 5. Business workflow execution

- Wire `100 sourced leads` voice requests into Solomon's native LeadEngine. Current placeholder rejection is correct, but no real voice-to-lead execution exists.
- Add bounded, read-only proofs before writes for Gmail/Drive/Calendar, GitHub, YouTube, Discord, the Ronin site, and multiple Clover accounts.
- Outbound posts, messages, ads, financial operations, account changes, and publishing require a concrete preview plus operator approval and a receipt.

## Regression rules

- `Show me a live view of Kentucky` and the observed STT form `Show me life feeds in Kentucky` => OSIRIS CCTV evidence.
- `Show me Kentucky` => normal world/geographic view.
- `Create a live 3D view of Kentucky` => Titan/world creation.
- No cameras found => incomplete, never a generated substitute.
- Cloud/helper timeout => completed local result survives; helper status is shown separately.
- A proposal is not execution. A file is not complete until it exists, opens, and its requested behavior is checked.

## Suggested completion order

1. Rotate the Google OAuth client secret and GitHub PAT previously exposed in chat; update the local secret store without printing either value.
2. Fix OSIRIS confidence/source header contradiction.
3. Implement the OSIRIS-frame-to-Titan source relay with one Kentucky capture proof.
4. Repair Google restart reconnect and prove Gmail + Drive + Calendar.
5. Repair GitHub native read and prove issues + PRs + workflows.
6. Repair ChatGPT helper completion detection and soak local + Claude + ChatGPT fallback behavior.
7. Wire LeadEngine, then add approved business mutations one connector at a time.
8. Run a soak: simple read, complicated cross-source research, mixed local production + live evidence, helper timeout, server restart, and voice barge-in.
9. Run a network-off cold-start drill: restart with internet and cloud helpers unavailable; prove the cockpit, local STT/TTS, selector, reasoner, and one real local artifact workflow; confirm external actions remain queued/unexecuted and receipts say OFFLINE/LOCAL rather than treating cached data as live success.

## Definition of finished

Do not describe Full Solomon as finished until the cockpit can accept a voice command, preserve the task through clarification, select the required local engines/tools from the task, execute real work, display live progress/evidence, survive helper and connector failure, validate the artifact/result, and issue an accurate completion receipt across the workflows above.
