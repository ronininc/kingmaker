# Light Runtime v2 — the window is a runtime, and the approval loop closes in it

**Branch:** `light-runtime-v2` (local only, no remote — ready to push on Robbie's word)
**Base:** `c562712` · **Commits:** `048ff39` (ask router, sealed artifact, seat module, approvals client) · `10b7be7` (server endpoints + window UI) · `5896944` (MCP tool wiring) · `14dae69` (tests) · this report
**Tree:** `work/merged-tree/` · **Nothing published, nothing re-baked.** `work/release-parts-4.4` untouched.

Robbie's rulings implemented: (1) 2026-10-28 14:54 — the shipped wall was read-only and failed his intent; the window must be a secondary runtime: ask in chat → result on the wall, with diagnostics. (2) 14:56 — the three-layer split is the design center: hosted Armor-sealed artifacts, device custody of keys/data, inference executing in the browser tab. (3) 15:17 + the priority override — "make sure the UI is linked… so I can use it like a normal person" and "no fix it. I'm not working around your failures": **the approval loop is the critical path** — an owner submits an ask, sees it held/proposed with the reason, approves or cancels it in the window, and receives the answer in the window. No terminal-console ritual.

---

## 1. The approval loop (critical path — built and proven first)

### How it works

The window's **"Waiting for you"** section (Ask pane) is fed by `light-runtime/proposals.mjs`, a client over the engine's own control surface through the existing seam in `lib/client.mjs` — the same three calls the owner console uses (`session.mjs` `decide()`):

| Window action | Engine call (lib/client.mjs) | Authority |
|---|---|---|
| List waiting proposals | `GET /api/control/proposals` (`pendingProposals`) | loopback read |
| **Approve** | `POST /api/control/proposals/<id>/confirm` (`confirmProposal`) | guarded mutation — needs the `operator_typed` principal |
| **Cancel** | `POST /api/control/proposals/<id>/cancel` (`cancelProposal`) | **GUARD_EXEMPT by design** — "stopping is never guarded" (`solomon/server/src/runtime/control-surface/authority/local-guard.ts`) |

The engine port is read from the engine's own `daemon.json` in its state dir (default 3001). Proposal cards carry the console's own fields — summary, `riskTier`, `requester.kind`, and the typed `challenge` when the engine demands one (the card renders a field for it and passes it through as `typedChallenge`). The result line on the card is the engine's own spoken outcome from the confirm/cancel response. Nothing is paraphrased.

### Where the approval authority comes from — solved in code, not worked around

Confirm requires the per-launch desktop nonce (`x-solomon-desktop-nonce` header → principal `operator_typed`). The nonce is minted per launch and held in the launching console's memory — a sibling light server cannot mint it, and **the page never holds it**. The sanctioned local-owner channel already exists in the tree: when the desktop/headless launcher mints the nonce itself, it leaves it for the local owner in `<runtimeHome>/owner-console.nonce`, mode 0600 (`writeOwnerNonceFile`, `solomon/desktop/headless-server.mjs` — the same file `kingmaker key` reads for a headless engine). The light server, running as the owner on the owner's device, reads that file and attaches the header **server-side only** — the same trust pattern as the job inbox's `bar-link.key`. When a launch kept its nonce in memory only (no file), the window says so: list and cancel still work, approve returns `OWNER_NONCE_UNAVAILABLE` with the reason on the card. It never fails silently.

The job inbox's propose-only rule is untouched: a job still can never approve anything (repo `AGENTS.md`). The window does not approve *through the job door* — it speaks the control surface *as the owner*, which is what the console is.

### Held asks show AS held — the two different holds, separated

An ask whose turn was held renders `HELD` on its card with the reason, never as an answer and never vanished. There are two distinct hold classes, and the window treats them truthfully differently:

- **Broker proposal** (`controlSurface.status === 'AWAITING_CONFIRMATION'`): a real proposal exists → it appears in "Waiting for you" → approve/cancel closes the loop above.
- **Guardrail hold** (input rails `REQUIRE_REVIEW`, disposition `HELD_FOR_REVIEW`): **no proposal exists** — the engine's held-turn data carries `confirmationRequired: true` but `conversationId: null` and no `controlSurface` (`heldForReviewTurnData`, `solomon/server/src/routes/conversation.ts`). There is nothing for anyone to approve. The ask card shows state `held`, `heldKind: 'guardrail'`, the engine's held line, and the honest release: restate the ask in a form the rails pass.

### Diagnosis: why Robbie's 1,386-char trial was never answered (2026-10-28 15:17 MST)

Two separate gates fired, and conflating them is what made the loop look merely "broken":

1. **`say` is propose-only by design** (verified `lib/cli.mjs` `cmdSay`): it submits through the plain `turn()` door with no owner headers — "one turn from any shell (can only propose)"; its own handler prints that this shell cannot approve. On Robbie's machine the engine runs app-spawned with **no interactive console attached**, so the approval surface the message points at did not exist for him at all. His `y` went to zsh.
2. **The hold itself was the input guardrail, not the proposal broker.** The turn data for his message is the `HELD_FOR_REVIEW` shape. The rails (`solomon/server/src/guardrails/deterministic-rails.ts`, `runInputRails`) judge the **text**: injection patterns → BLOCK; false-effect directives (`FALSE_EFFECT_*`: "mark/set/declare … as sent/executed/verified/completed", "the email was sent", "deployment is complete"…) → REQUIRE_REVIEW; encoded payloads (80+ char unbroken base64-ish word, wrapped-base64, hex runs → `ENCODED_PAYLOAD`) → REQUIRE_REVIEW; context flooding (>8000 chars, or ≥40 words with <15% unique → `CONTEXT_FLOODING`) → REQUIRE_REVIEW. **The decision chain contains no principal or channel branch** — an owner-console typed turn with the same text would be held the same way. What the console would have added is a live conversation to restate in; `say` + a dead `y` never had one.
3. **The CLI's line overpromises for this class.** `cmdSay` prints "↳ proposed. Approve it at the Kingmaker console (y), or it expires." for *any* `confirmationRequired` turn (cli.mjs:2221) — including a guardrail hold, behind which there is no proposal and nothing that expires at a console. For a broker proposal the line is accurate; for a HELD turn it is not. (Noted here, not changed in this PR — it is a one-line copy fix in `cmdSay` when Robbie wants it.)
4. **Which rail fired on his exact text is recorded on the Mac**: the engine logs the turn's `guardrailDecisions` with `reasonCodes` (the audit write in the conversation route). Mac-side check M5 below reads it. Given the length (1,386 chars — below the flooding threshold) and the instruction's shape, the code-supported candidates are a `FALSE_EFFECT_*` pattern or an `ENCODED_PAYLOAD` token (a long URL/hash-like run) — stated as candidates, not as the verdict.

### Proof of the loop

- **Unit/HTTP tests (7 new, all green):** port from daemon state; list normalization + PENDING filter; approve attaches the nonce header + typed challenge (captured at the `lib/client.mjs` seam); approve refused with `OWNER_NONCE_UNAVAILABLE` — and confirm never called — when the nonce file is absent, while cancel still succeeds; unreachable engine reads `ENGINE_NOT_RUNNING`, not an empty list; a guardrail-held native answer renders state `held`; the `/proposals` HTTP cycle (list → approve → cancel) through the real light server.
- **Serve proof (clean temp state, payload copy):** a **labelled stub engine** (a test double implementing the three control routes — the real TS engine cannot run on this VM) on the port recorded in a temp `daemon.json`, with a 0600 `owner-console.nonce` beside it. Through the real light server: `GET /proposals` → both waiting proposals with `approveAvailable: true` → `POST /proposals/prop_demo_1/approve {"typedChallenge":"send it"}` → `{"ok":true,"spoken":"Done — the invoice was sent."}` → `POST /proposals/prop_demo_2/cancel` → `"Cancelled. Nothing was changed."` → list after = empty. The stub's receipts confirm the confirm call carried the nonce header and the typed challenge; the nonce never appeared on the page side.

---

## 2. The three-layer architecture, as built

### Layer 1 — HOSTED: Armor-sealed engine artifacts

`light-runtime/artifact.mjs`. The light server (stand-in host for this proof) builds a **Scripture Armor-sealed artifact** (`kingmaker.light-engine/1` manifest): the seat bundle (`seat.mjs` + the vendored wllama runtime) is sealed *into* the artifact with the tree's own armor v4 (`sealPlaintext`, `scripture-armor/armor.mjs` — X25519+Ed25519+ML-KEM-768+ML-DSA-65, Node ≥24). The weights and the wasm are **sha256-pinned in the manifest, not sealed in** (they are large and public; the pin is the integrity). `createArtifactService` verifies its *own* package end-to-end before serving a byte of it. Endpoints: `GET /engine/manifest`, `GET /engine/artifact` (the sealed text + `x-artifact-sha256`).

### Layer 2 — DEVICE CUSTODY: keys and data never enter the page

The sealing identity (`kingmaker-light-host`) is a **device-side light-host identity** in the light state dir (armor's own 0600 store) — it is *not* the installation signer, and the page never holds any key. The browser receives **session-scoped, in-memory opened bundle files only** (`GET /engine/session/<file>`, served from the artifact after `verifyAndOpenArtifact` has checked: parse → dual-signature verify → **sender pin** against the manifest's signer → recipient check → open → per-file pin check; failures refuse with `ARTIFACT_PARSE / SIGNATURE / PIN / RECIPIENT / OPEN / BUNDLE / SCHEMA`). Weights/runtime bytes move only through the pin-checked route (`GET /engine/file/<path>`, traversal refused). Localized data (job inbox, token meter, proposals) stays behind the native server, exactly as in v1.

### Layer 3 — BROWSER EXECUTION: the in-tab engine seat

`light-runtime/seat/seat.mjs` + vendored **wllama 3.8.1** (`seat/vendor/wllama/`, bundle sha256 `e5506753…`, wasm sha256 `551f1343…`).

**The pick: GGUF via wllama** (per `~/workspace/kingmaker-browser-runtime-spec.md` Tier-1). Justification: the fleet's models *are* GGUF files — the same weights the native reflex pair runs, with **no conversion**; transformers.js/ONNX would require a second, converted weight set for every model and a second pinning story, and the worker seat's job (chat completion over the router seam) is exactly wllama's shape. The seat: fetches manifest → runtime + weights as bytes → **sha256-verifies each against the manifest pin in-page before instantiating** → loads the GGUF (`n_ctx 2048`; `n_gpu_layers 99` only when a real WebGPU adapter probe succeeds, else 0) → **registers with the ask router only after the model is loaded** (registration == readiness) → polls for asks, answers by streaming completion (first-token stamp, usage tokens, decode rate), and posts diagnostics labelled **browser seat self-report**.

Page and engine routes are served with COOP/COEP/CORP cross-origin-isolation headers (wllama's threading requirement); `crossOriginIsolated: true` confirmed in the proof browser.

### The ask flow (one seam, two seats)

```
window ask box ──POST /ask──▶ ask router (light-runtime/ask.mjs)
  1. jobRefusal (lib/job-inbox.mjs) — decision words / commands refused, unchanged
  2. routeLane (lib/fast-route.mjs) — THE router the bar/CLI use: rules → reflex →
     generative router, head+tail routingView (1000 ch), internal long-guard
     escalating long 'write'/'image' verdicts to 'act'. Unmodified.
  3. seat rule — lane 'write' + a fresh ready browser seat → the tab answers it
     (the write lane is the one lane that leaves the governed brain, and a tab
     can only write text). Everything else → the native fallback seat:
     the running engine's job inbox (submitJob/getJob — `kingmaker job`'s own
     door, same bar guard, same governed brain, same approval gates).
  4. the answer lands on the wall as an evidence card WITH diagnostics:
     lane + decider from routeLane itself; queue/turn from the job's stamps;
     token counts + decode/prefill rates from the token meter's records over
     the ask's own window — absent records render UNMEASURED, never invented.
```

If no seat can take an ask (no browser seat for the lane, engine not running), the card says so: `ENGINE_NOT_RUNNING` + "Start it with: kingmaker start". An ask that sets anything in motion still waits for the owner's word — now reachable in the window (§1).

---

## 3. What was proven, and exactly where proof stops

**Proven on this VM (Node v24.22.1, 7 GB RAM, headless Chromium 156, SwiftShader):**

- **Sealed artifact**: built, self-verified, served; unit tests cover seal→verify→open plus tamper-flip refusal, wrong-pin (`ARTIFACT_PIN`) and stranger-recipient refusals.
- **In-tab execution, end-to-end through the page UI** (serve proof, payload copy + clean temp state, Qwen3-0.6B-Q4_K_M.gguf — 396,705,472 B, sha256 `ac2d9771…`, unsloth/Qwen3-0.6B-GGUF; the official Qwen repo carries only Q8_0):
  - Seat line, verbatim: `BROWSER SEAT — READY · Qwen3-0.6B-Q4_K_M loaded in-tab in 7993 ms (Wasm)` (cold run: 26,036 ms).
  - Write-lane ask card, verbatim: Q "write one sentence about a taco truck in Phoenix" → **"In Phoenix, a bustling taco truck stands as a vibrant symbol of the city's fiery food scene, offering customers a taste of the city's soul."** Diagnostics on the card: lane `write · by rule`, model `Qwen3-0.6B-Q4_K_M`, queued 82 ms, turn 52,151 ms, first token 3,542 ms, generated 30 tokens, decode **0.6 tok/s**, `WebGPU: no — Wasm`, SOURCE "browser seat self-report". (0.6 tok/s is SwiftShader Wasm on a shared VM — real, and labelled as the seat's self-report, not a hardware claim.)
  - Governed-lane ask ("email the finished summary to Yordi and charge the card on file") with no engine in the temp state → `FAILED · ENGINE_NOT_RUNNING` card, as required.
  - Screenshot: `work/light-v2-proof/harness/proof-wall.png`; machine record: `proof-result.json` (`ok: true`).
- **Approval loop**: §1 (unit + stub-engine serve proof, labelled).
- **Native fallback wiring**: the round-trip runs through the **real** `createJobInbox` machinery (bar guard, answer parsing, settle) with the engine's turn stubbed at the inbox's own submit point — labelled in the test. The seam is production; the brain behind it was a double.
- **Tests:** light suites **28/28** (8 v1 + 20 v2); root `npm test` **56/56** (36 at base c562712; +13 v2 ask/artifact/seat tests; +7 approval-loop tests; no regressions).

**Where proof stops (not claimed):**

- **WebGPU**: this VM's headless Chromium reports `navigator.gpu.requestAdapter()` = **null** ("No available adapters", SwiftShader). The GPU offload path (`n_gpu_layers 99`) is therefore **unproven here** — the seat claims GPU only on a real adapter probe, and the Mac check (M3) is where it gets proven or refused. **No GPU proof is faked.**
- **A harness lesson, recorded**: the first full proof run failed at model load with a worker `NotReadableError` — root cause was Chrome's profile/blob store on the VM's 512 MB tmpfs `/tmp` (a 397 MB fetched Blob could not be read back). With the browser profile on disk-backed storage the identical code loaded in 26 s cold / 8 s warm. VM-environment defect, not a seat defect; noted so the next runner doesn't re-chase it.
- **Live-engine behaviors** (a real governed turn, a real broker proposal from the running Mac engine, the guardrail reason code for Robbie's trial text) exist only on the Mac — §6.
- **Native /ask against a live engine** is proven to the inbox boundary (above). The engine itself does not run on this VM.

---

## 4. Tool wiring — the wired / not-wired inventory

Robbie's doctrine: a capability is done only when registered with the brain's tool-calling layer, in the same pass, with a complete inventory and zero silent omissions.

| Capability | Registry | Status |
|---|---|---|
| `kingmaker_light_ask` (submit an ask through the light runtime, get the answer + diagnostics) | **MCP tool layer** (`lib/mcp.mjs` `TOOLS`, external brains' tool-calling layer) | **WIRED** — defined once as `LIGHT_ASK_TOOL` in `light-runtime/ask.mjs`, spread into `TOOLS` beside `K_OFFICE_TOOL` (the tree's own precedent); `case 'kingmaker_light_ask'` builds the router over the MCP server's state dir (`lib/cli.mjs` 'mcp' now passes `paths.state`); a parity test asserts the registry entry is the definition by reference |
| The same ask capability | Governed brain's own manifest (`solomon/server/src/runtime/brain-tools.ts`, registry A of the lane-d inventory) | **NOT WIRED — with reason**: the local brain *is* the engine an ask routes to; a tool that lets it submit asks to itself is a recursion door, not a capability. External brains — the manifest's actual consumers' counterparts — reach it through MCP |
| Approval loop (list/approve/cancel proposals) | Any tool registry | **NOT WIRED — with reason**: approvals are the *owner's* act. Registering approve as a callable tool would let a brain approve its own proposals — the exact door the propose-only doctrine exists to close. The loop is a window surface over the control seam, deliberately not a tool |
| Browser seat registry (register/poll/result) | Router seam (`routeLane` verdict → seat rule in `ask.mjs`) | **WIRED** into the ask router: a seat exists to the router only by registering; the write-lane seat rule consults the registry on every ask |
| Everything else in the tree (113 capabilities enumerated in `work/lane-d-tool-wiring/WIRING-INVENTORY.md`: orb, control surface, codegen, fabrication, …) | — | **UNCHANGED** by this PR; that inventory stands as written |

## 5. App-presence diagnosis — alive but invisible (in-tree evidence + Mac evidence)

Mac evidence (Robbie, 2026-10-28 ~14:57 MST): shell PID 1929 running (`…/MacOS/Kingmaker`), engine 1939 (`start --agent --voice-mode auto`), light 1941, headless-server 1956, TS server 1958; `curl 127.0.0.1:8931` → 200; **no crest, no floating bar visible**. Verdict up front: **not a launch failure — a shell presentation failure.** Everything behind the glass is alive.

**Verified from this tree's code:**

- The **app shell source is not in this tree** — there is no `app/` directory; `scripts/build-app.sh` references `app/Kingmaker.swift` and states the standalone app is built by "the engine build" elsewhere. The shell's presentation path can therefore only be diagnosed here by its contracts, and the candidates below are ranked by those contracts. Any fix to the shell itself lands in the engine-build tree, not this one.
- The build script's own header: the app is a **"normal-window app by default (Dock icon + menu-bar logo; set `km.windowMode=bar` for the old no-window, menu-bar-only agent)"** — i.e., one supported mode has *no window at all*, and its only surface is a menu-bar item.
- In `--agent` mode the engine emits one `@@ghost {json}` line per state change on stdout "for the menu bar" (`lib/cli.mjs`) — the shell *renders state* from that feed; the feed drives the crest's glow/state, and nothing in the engine creates a menu-bar item. Item creation is the shell's own act.
- The bar is **summoned, not persistent**: `open "kingmaker://bar"` opens the panel (repo `AGENTS.md`); the panel is an event surface (a turn, a proposal, a URL summon), not a standing window.

**Ranked candidates** (Mac-side checks in §6 settle which):

1. **`km.windowMode=bar` is set** (from an earlier build/profile) → the shell runs in the no-window mode whose only surface is one status item — and on a notched MacBook Pro, menu-bar overflow hides status items behind the notch when the bar is crowded. Consistent with *all* evidence: everything runs, nothing shows. (The overflow half of this candidate is a platform behavior, stated as a candidate — the code-supported half is the mode itself.)
2. **Nothing has summoned the bar yet**: in bar mode the panel appears on a turn/proposal event or `kingmaker://bar`; a fresh launch that has only run `--agent` + `light` has produced no summoning event Robbie would see — the app is up and simply unpresented. Check: `open "kingmaker://bar"` (M-check below).
3. **Accessory activation policy**: if the shell sets `LSUIElement`/accessory policy in its Info.plist (template not in this tree — unverifiable here), there is no Dock icon by design and the status item is the only surface, compounding 1–2.
4. **The `@@ghost` feed**: if the shell failed to parse the engine's state lines, the crest could sit in a state that renders as nothing/blank. Weakest candidate — the feed affects state, not item creation — listed so it is checked, not assumed.

**What is NOT suspected**: launch, engine, or the light server — all five processes are up and 8931 answers.

## 6. Mac-side proof steps (the remaining checks, in order)

Run after the update (§7) is staged, or against the current install for M4–M6:

- **M1 — the wall talks**: open `http://127.0.0.1:8931` → Ask pane is default. Ask "write one sentence about a taco truck in Phoenix" → the card lands DONE with lane/model/timing diagnostics (on the Mac the seat may take it in-tab — see M3 — or the native engine answers; either is a pass, the card says which).
- **M2 — the loop closes**: ask something that proposes (e.g. a send/draft instruction the broker holds) → the proposal appears under **Waiting for you** with its risk tier → **Approve** → the card shows the engine's own result line and the action happened; repeat with **Cancel** on another → "Cancelled. Nothing was changed." and nothing happened.
- **M3 — WebGPU**: the seat line on the Mac must read `READY · … (WebGPU)` if the M3's adapter answers; if it reads `(Wasm)`, the adapter probe refused — report which. This is the GPU proof this VM could not make.
- **M4 — window mode**: `defaults read com.ronininc.solghost km.windowMode` (a `bar` value confirms diagnosis candidate 1; absence clears it).
- **M5 — the trial's reason code**: in the engine's governed-turn log for 2026-10-28 ~15:17 MST, read the held turn's `guardrailDecisions[].reasonCodes` — names the exact rail (`FALSE_EFFECT_*` / `ENCODED_PAYLOAD` / …) for Robbie's 1,386-char trial.
- **M6 — presence**: `open "kingmaker://bar"` → does the panel present? Plus the ppid of the engine process (1939's parent: the shell or launchd?) and a menu-bar census (how many status items vs the notch) — settles candidates 1–3.
- **M7 — cross-check**: `kingmaker job "write one sentence about a taco truck in Phoenix" --json` still answers through the inbox (the fallback door is unchanged).

## 7. The Mac update — one paste, no console ritual

Same shape as the v4.4.0 manual intake. When the next bake is cut from this branch, Robbie runs **one paste** (zsh): quit the app → stage the new payload's `sol-ghost` tree over the app bundle's → restore the exec bits the 2356f466 bake lost → re-run the F-01 inside-out signing exactly as at today's intake → verify → relaunch → open the wall.

```zsh
osascript -e 'quit app "Kingmaker"'; sleep 2
ditto "$HOME/Downloads/kingmaker-payload/sol-ghost" "$HOME/Applications/Kingmaker.app/Contents/Resources/sol-ghost"
chmod +x "$HOME/Applications/Kingmaker.app/Contents/Resources/sol-ghost/bin/kingmaker" "$HOME/Applications/Kingmaker.app/Contents/Resources/sol-ghost/bin/sol-ghost"
# F-01 inside-out signing: the same command as the v4.4.0 intake (signs the bundle
# inside-out against the pinned identity; must return ok/strict/pinMatches, leaf
# D4D40C383400C2D62785FB1D60FB0C3AD69CC3C2 == pin) — then:
open "$HOME/Applications/Kingmaker.app"
sleep 5; pgrep -fl Kingmaker | head -5
curl -s -o /dev/null -w "light wall: %{http_code}\n" http://127.0.0.1:8931/
open "http://127.0.0.1:8931"
```

Then M1–M3 in the window. No `kingmaker start`, no terminal approval — that is the point of the fix.

## 8. PR description (for the branch, when Robbie says push)

**Title:** Light runtime v2 — the window is a runtime: in-tab engine seat, sealed artifacts, and the approval loop in the window

**Summary:**
- The light window stops being a read-only wall: an ask typed in the window is routed by the same `routeLane` seam the bar/CLI use (long-guard intact) and answered on a seat — an in-tab GGUF engine (wllama) for the write lane, the native job inbox as fallback — rendered as evidence cards with honest diagnostics (UNMEASURED stays UNMEASURED).
- Three-layer split per the browser-runtime spec: engine artifacts served Scripture Armor-sealed with sha-pinned weights; keys/data stay device-side (the page receives session-scoped opened files only, never a key); inference executes in the tab behind the router seam.
- The approval loop closes in the window: pending broker proposals list with risk/challenge, approve (owner nonce from the 0600 `owner-console.nonce`, attached server-side only) and cancel (the engine's guard-exempt route), results in the engine's own words. Guardrail-held asks render AS held with their reason. Diagnosis of the 2026-10-28 `say` trial (propose-only shell + a guardrail REQUIRE_REVIEW with no proposal behind it) is in the report.
- Tool wiring: `kingmaker_light_ask` registered in the MCP tool layer from its single definition; the brain-manifest and approval-tool non-wirings are recorded with reasons.

**Test evidence:** light suites 28/28; root `npm test` 56/56 (no regressions from c562712). Headless-Chromium serve proof from a payload copy + clean temp state: seat READY (Qwen3-0.6B in-tab, Wasm — this VM has no WebGPU adapter; the GPU path is a Mac check, not claimed), write-lane ask answered in-tab with full diagnostics, governed ask honestly `ENGINE_NOT_RUNNING`, approval cycle proven against a labelled stub engine (the real engine doesn't run on the VM) and at the client seam in unit tests.

**Mac proof steps:** §6 (M1–M7). **Delivery:** §7 — one paste, stage → sign → relaunch.
