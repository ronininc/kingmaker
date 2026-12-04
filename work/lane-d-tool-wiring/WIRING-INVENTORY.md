# WIRING INVENTORY — Lane D (tool-wiring doctrine pass + TS runtime wiring scoping)

**Phase:** Kingmaker 4.4, Phase 0.3 area · **Date:** 2026-10-26 · **Tree audited (READ-ONLY):**
`~/workspace/kingmaker-engine-build/src-private/` (engine `.mjs` line + `solomon/` TS line).
**Doctrine applied:** tool-wiring (Robbie, 2026-10-25) — a tool is done only when registered with the
brain's tool-calling layer (name, purpose, parameter schema) in the same build pass; inventory is
complete — wired, or not-wired-with-reason → **zero silent omissions**.

> **Baseline warning (read first):** `src-private` is **ahead of the shipped 4.3 unit** (FIX2
> touch-list §4, `kingmaker-engine-release/FIX2-TOUCH-LIST.md`): e.g. `brain-tools.ts` "is not in
> the shipped unit's SHA256SUMS." Everything below is verified against **src-private**, not against
> shipped 4.3 bytes. The 4.4 inventory baseline must be re-run on the merged shipping tree.

> **Addendum — 2026-10-27, K Office Slice 2 (merged tree, branch `k-office-slice2`):** the office
> tool `kingmaker_office` (defined once in `lib/k-office.mjs` as `K_OFFICE_TOOL`) is now adopted
> into registry A: `BRAIN_TOOL_MANIFEST` carries it as entry **A10** (name, purpose, JSON schema —
> the office tool's own `view` enum) and `buildBrainToolBundle` executes it against the same
> office store the MCP layer reads. §1.A and the §0 counts are updated in place below: registry A
> is **10 tools**, registry B is **22** on the merged tree (Slice 1 added `kingmaker_office` to
> `lib/mcp.mjs`), static enumerated total **113**, brain-wired **10 of 113**. Proof:
> `test/brain-tools-k-office.test.mjs` executes the real TS bundle (seats + tokens views, schema
> parity with `K_OFFICE_TOOL`, token strings never in results) — merged-tree `npm test` 9/9;
> companion repo (`~/workspace/k-office`) `npm test` 18/18. **Live status stays UNVERIFIED**,
> same as A1–A9: no governed live brain turn has invoked A10 on record. **Layout caveat, named:**
> the executor reaches `lib/k-office.mjs` by relative dynamic import — it resolves in the
> source/payload layout (`lib/` beside `solomon/`); in a bare `tsc` dist layout the same relative
> path lands under `solomon/dist/` and the tool fails closed with a named error until the ship
> step places the module accordingly. Office operations that are **not tools anywhere, by
> design** (not silent omissions): mint / revoke / verify — Kingmaker's own engine-side acts;
> every client surface (MCP, brain, companion dispatch) is read-only.

---

## 0. Scope, method, headline numbers

**In scope:** every *registry-shaped* tool surface in the tree — i.e. every place tools/models are
enumerated with names/purposes/schemas for a caller (brain, MCP client, orb, control surface,
executor). **Out of scope as "tools":** the ~700 ordinary TS runtime modules and ~160 `.mjs` lib
modules that are *engines/internals* (codegen, fabrication, CRM, research…) — they are not
registered as tools anywhere; the brain reaches them only through `engine_route` (§1.A, 11 routes).
Registry-shaped non-tool lists found and dispositioned so they are not silent omissions: §1.G.

**Static enumerated entries across all named registries: 111** (src-private baseline; **113 on the
merged tree** after K Office Slices 1+2 — see the addendum above)

| Registry | Entries | JSON param schema | Registered with a calling layer | Presented to the local brain (`brain-tools`) |
|---|---|---|---|---|
| A. `BRAIN_TOOL_MANIFEST` (TS) | 10 tools (+11 `engine_route` destinations, +22 template capability ops behind 2 of them) | Y (all 10) | Y — TS local brain | **Y — this is the manifest** |
| B. Kingmaker MCP `TOOLS` (`.mjs`) | 21 on src-private; **22 on the merged tree** (12 + `kingmaker_office` + 9 iPhone) | Y (all) | Y — external MCP clients only | N (but see A10: the office tool itself is now brain-wired via A) |
| C. Control-surface providers (TS) | 49 | Y (all 49) | Y — control-surface broker/turn interceptor | N |
| D. Orb tool registry (TS contracts) | 4 tools / 5 capabilities | **N** (plain-language caps, no JSON schema) | Partial — orb runtime only; **no live caller found** | N |
| E. Capability-skill templates (TS) | 5 manifests / 22 operations | Partial (method/path/mode/scopes; no body schema) | Y — dynamic, per-tenant registry + executor | Indirect (via A's 2 capability tools) |
| F. Decision-model registry (`.mjs`) | 6 models | N/A (model registry, not tool schema) | Y — `DecisionRouter` in `.mjs` line | N/A |
| (machinery) `lib/tool-call.mjs` | 0 tools — caller machinery | — | **Bench/soak only, no live turn path** | N |

**Brain-wired split (the doctrine's test): 9 of 111 enumerated entries are presented to a model
(10 of 113 on the merged tree after Slice 2 — A10 below)
as a callable tool manifest.** Everything else is wired to some *other* layer (MCP clients,
control surface, orb, executor) or to nothing live — each row below says which, and why.

**Live-evidence split:** of the 9 brain tools, **0 are end-to-end live-proven**: FIX2 §5 states the
wired path engaged (`/api/chat` calls observed in the rig's Ollama log) but every probe returned
deflection-class lines under machine contention, the lantern-file tool-invocation probe "never got
a completed live run," and the hardening re-run was incomplete at halt. Status for all 9:
**code-complete, wired in code, live UNVERIFIED.**

---

## 1. Complete tool table

Legend — Schema: JSON parameter schema present. Brain-reg: registered with a brain tool-calling
layer. Callable: strongest evidence found in this tree (code path / live record).

### A. `BRAIN_TOOL_MANIFEST` — `solomon/server/src/runtime/brain-tools.ts` (4.3 FIX2, 9 tools; 10th added by K Office Slice 2, 2026-10-27)

Wiring chain (all verified in code): `governed-conversation-service.ts` `brainToolsFor()` →
`buildBrainToolBundle({tenantId, conversationId, planRoute})` → passed as `brainTools` to
`runReasoningWithFallback` (`runtime/inference/reasoning-router.ts`) → Tier-0 local attempt calls
`runOllamaLocalToolReasoning` (`runtime/ollama-local-provider.ts`, `/api/chat` + `tools`, ≤6–10
rounds, plain-completion fallback) → each execution recorded on the bundle + `logger.audit`.
Overflow/cloud tiers never receive the manifest (wired callers are local-only).

| # | Tool | Purpose | Schema | Brain-reg | Callable today (evidence) |
|---|---|---|---|---|---|
| A1 | `calculate` | Exact arithmetic, in-file recursive-descent evaluator (no `eval`) | Y | Y | Code-complete; live UNVERIFIED (FIX2 §5) |
| A2 | `current_time` | Current date/time on this machine | Y (empty) | Y | Code-complete; live UNVERIFIED |
| A3 | `write_file` | Write text to owner workspace (`<dataRoot>/brain-workspace`, traversal refused, 100k cap) | Y | Y | Code-complete; the dedicated file-save probe never completed live (FIX2 §5/§6) |
| A4 | `read_file` | Read text file from owner workspace (20k cap) | Y | Y | Code-complete; live UNVERIFIED |
| A5 | `list_files` | List owner workspace files | Y (empty) | Y | Code-complete; live UNVERIFIED |
| A6 | `web_search` | Web search via `intelligence/grounded-answer.ts` `searchWeb` → `native-web-fetch` (TS-governed, **not** armor — see §2) | Y | Y | Code-complete; live UNVERIFIED |
| A7 | `capability_skills_list` | List tenant's registered capability skills + operations (`capability-skill-registry.ts`) | Y (empty) | Y | Code-complete; returns empty unless tenant has REGISTERED skills (§1.E) |
| A8 | `capability_skill_invoke` | Invoke one operation of a registered skill (`capability-skill-executor.ts`); writes refuse — executor is called **without** `operatorConfirmed`, governance intact by design | Y | Y | Code-complete; reads callable for REGISTERED+credential-bound (or keyless unscoped) skills; writes deliberately non-executable from the brain |
| A9 | `engine_route` | Hand a request to an operator engine via caller-injected `planRoute`; READY = proposal text only, never executes | Y (`route` enum) | Y | Code-complete; live UNVERIFIED |
| A10 | `kingmaker_office` | K Office read-out: seats registry + minted seat-token states (`lib/k-office.mjs` `officeToolResult`, the same payload the MCP tool returns). Read-only — no mint/revoke/approve path exists on this surface | Y (`view` enum: seats/tokens, optional) | Y | Code-complete; **executor proven** by `test/brain-tools-k-office.test.mjs` (real TS bundle vs a real office store); live brain turn UNVERIFIED. Layout caveat: see the Slice 2 addendum |

**A9 sub-destinations (11)** — every one backed by a real `planRoute` case in
`runtime/route-dispatch.ts` (verified: cases at lines 409–419). The manifest's own header records
the doctrine self-correction: `project` was removed (no planRoute case behind it) and `create`,
`render`, `introspection`, `guarded-mutation` were added (had cases, were missing). Note the FIX2
touch-list §2.1 still describes the *stale* 8-route list including `project` — the code is ahead of
that record.

`decision` · `crm` · `codegen` · `fabrication` · `world` · `connector` · `research` · `create` ·
`render` · `introspection` · `guarded-mutation`

### B. Kingmaker MCP surface — `lib/mcp.mjs` `TOOLS` (`.mjs` line, 21 tools)

Registered with: MCP `tools/list`/`tools/call` over stdio, served by `kingmaker mcp`
(`lib/cli.mjs` case `'mcp'` → `serveStdio`). Consumers are **external MCP clients** (Claude, Codex,
IDEs) — **not** Kingmaker's own local brain; no code path presents this list to Ollama.
All calls go through `lib/client.mjs` to the TS server on loopback (`http://127.0.0.1:<port>`,
nonce-gated owner calls) — i.e. this surface is a *client of* the TS runtime, and dies with it.
Deliberately no approve tool: proposals wait for the owner's word at the console.

| Tool | Purpose (short) | Schema | Brain-reg | Callable |
|---|---|---|---|---|
| `kingmaker_turn` | Say something to Kingmaker; actions proposed only | Y | N (MCP only) | Y — via MCP client, TS server up |
| `kingmaker_build` | CodeGen build request, read back + proposed | Y | N | Y — same dependency |
| `kingmaker_research` | Governed web research through the engine | Y | N | Y — same dependency |
| `kingmaker_merchant_dryrun` | Clover menu change dry-run; changes nothing | Y | N | Y — same dependency |
| `kingmaker_fabricate` | Fabrication planning only; no execute path on this surface | Y | N | Y — same dependency |
| `kingmaker_twins` | List/show Project Twins, read-only | Y | N | Y — same dependency |
| `kingmaker_pending` | List actions awaiting owner approval (redacted) | Y (empty) | N | Y — same dependency |
| `kingmaker_cancel` | Cancel a pending proposal by id | Y | N | Y — same dependency |
| `kingmaker_status` | Runtime up? Control surface armed/enforcing? | Y (empty) | N | Y — same dependency |
| `kingmaker_office` *(merged tree only, Slice 1)* | K Office seats + seat-token states, read-only (`lib/k-office.mjs`) | Y (`view` enum) | N via B — **Y via A10** (Slice 2 adopted the same definition into the brain manifest) | Y — answers in-process from the office store; also executed through the brain bundle in tests |
| `device_capabilities` | Device-scan map: apps, routes, gaps, proposed tools, key counts | Y | N | Y — needs a device scan present |
| `artcraft_status` | 7 ArtCraft apps: pinned/refused state + inbox | Y (empty) | N | Y — same dependency |
| `artcraft_request` | Run an ArtCraft app through the governed engine; writes proposed | Y | N | Y — same dependency |
| `see-phone-screen` (`lib/iphone-mcp.mjs`) | iPhone screen via Mirroring: elements + picture, read-only | Y | N | Y — needs iPhone bridge/permissions |
| `tap-phone` | Tap by text/coords; Touch-ID gate on sensitive taps | Y | N | Y — same dependency |
| `type-on-phone` | Type into focused field; secrets refused | Y | N | Y — same dependency |
| `press-phone-button` | Home/app-switcher/spotlight/return/delete/esc/tab/arrows | Y | N | Y — same dependency |
| `swipe-phone` | Swipe up/down/left/right | Y | N | Y — same dependency |
| `open-phone-app` | Open app by name via Spotlight; Wallet/Passwords refused | Y | N | Y — same dependency |
| `call-from-phone` | Call a contact in owner's Contacts; DNC/ambiguous refused; Touch ID | Y | N | Y — same dependency |
| `send-imessage-to-contact` | iMessage/SMS to owner's Contacts only; Touch ID | Y | N | Y — same dependency |
| `phone-bridge-status` | Bridge/helper/permissions readiness, read-only | Y (empty) | N | Y — same dependency |

### C. Control-surface tool providers — TS `runtime/control-surface/` (49 tools)

Registered with: the control-surface provider registry (`contracts.ts` `registerToolProvider`),
boot-registered in `solomon/server/src/index.ts` (`registerActuators()` ~line 1655;
`registerFileCleanup()` 1718; `registerFilesIntoDrive()` 1720; goals/runtime via
`registerTurnIntegration()`/`registerGoals()`/`registerRuntimeControls()` ~1713–1716).
Calling layer: the control-surface **turn interceptor + ActionBroker** (grammar/planner-driven,
risk-tiered, audited) — **not** the Ollama tool manifest. The brain cannot enumerate or call these
as tools; a governed turn reaches them through the interceptor, not through `brain-tools`.
Providers `mac` + `browser` **stay DISABLED until the tenant enables them** in `cs_mac_settings`
(`providers/register.ts` header). All 49 have JSON input schemas (descriptor `inputSchema`).

| Provider (file) | Tools (all schema Y, brain-reg N, CS-reg Y) |
|---|---|
| `mac` — `providers/mac/mac-provider.ts` (21) | `mac.list_apps`, `mac.frontmost`, `mac.read_screen`, `mac.find_element`, `mac.screenshot`, `mac.ocr`, `mac.ground` (READ) · `mac.open_app`, `mac.focus_app`, `mac.hide_app`, `mac.scroll`, `mac.media`, `mac.volume`, `mac.type_text`, `mac.undo` (GREEN) · `mac.click`, `mac.hotkey`, `mac.menu`, `mac.quit_app`, `mac.window_close`, `mac.run_shortcut` (YELLOW) |
| `browser` — `providers/browser/browser-provider.ts` (8) | `browser.open_url`, `browser.search`, `browser.back`, `browser.fill` (GREEN) · `browser.snapshot`, `browser.screenshot` (READ) · `browser.click`, `browser.press` (YELLOW) |
| `live-web` — `providers/live-web/live-web-provider.ts` (5) | `live-web.snapshot` (READ), `live-web.scroll` (GREEN), `live-web.click`, `live-web.fill`, `live-web.press` (YELLOW) — live only while the desktop shell's live-web stream is connected |
| `files` — `providers/files/files-provider.ts` (4) | `files.cleanup_find` (READ), `files.stage` (YELLOW), `files.restore_staged` (GREEN), `files.trash_staged` (GREEN) |
| `drive` — `providers/drive/drive-provider.ts` (2) | `drive.files_find` (READ), `drive.upload` (YELLOW, externalWrite) |
| `goals` — `runtime/goals/goal-provider.ts` (7) | `goals.capture`, `goals.update`, `goals.list`, `goals.review`, `reminders.create`, `reminders.cancel`, `reminders.list` |
| `runtime` — `providers/runtime/runtime-provider.ts` (2) | `runtime.profile.set`, `runtime.profile.status` |
| `mcp:<serverId>` — `runtime/mcp/register.ts` (dynamic) | **Dynamic, not statically enumerable:** external MCP servers' tools are discovered via `tools/list` (≤20 pages/500 tools, `runtime/mcp/client-session.ts`), snapshotted + hash-pinned in `cs_mcp_tools` (`runtime/mcp/registry.ts`), and register as a provider only after owner review/enable; a changed tool hash re-disables the tool. Count = per-tenant DB state, not source. Brain-reg: N. Reason not in the static count: no source-level list exists to enumerate. |

### D. Orb registry — `solomon/contracts/orb-tool-registry.ts` `CORE_ORB_TOOL_REGISTRY` (4 tools / 5 capabilities)

Registered with: orb membership + execution runtimes and the governance contract verifier
(`server/src/orb/membership-runtime.ts`, `orb-execution-runtime.ts`,
`governance/contract-verifier.ts`). **Not wired with a reason — stated in the registry itself:**
no JSON parameter schema exists (capabilities carry id/label/plain description/governance action/
risk/approval/audit flags only), and **no live caller of `executeOrbRequest` was found anywhere in
`solomon/server/src`** (grep: definition only). `executeOrbRequest` also defaults `adapters = []`,
so even an entitled, governance-approved request blocks as `ADAPTER_NOT_READY` unless a caller
injects adapters — and no caller does.

| Tool | Capabilities | Status fields (in registry) | Callable today |
|---|---|---|---|
| `governance` | `evaluate_action` | LOCAL_ONLY / INSTALLED / default | N — no live caller, no adapter injected |
| `crm` | `read_crm_context`, `enter_crm_record` | LOCAL_ONLY / INSTALLED / default | N — same reason |
| `codegen` | `execute_codegen_build` | UNKNOWN / **PLANNED** / executive | N — registry's own text: "execution adapter is not proven in this runtime" |
| `fabrication` | `execute_fabrication_job` | UNKNOWN / **PLANNED** / executive | N — registry's own text: "Machine/material adapter proof is still required" |

### E. Capability skills — TS `runtime/capability-skill-registry.ts` + `-executor.ts` (dynamic; 5 template manifests / 22 operations)

Registration model: manifest → validated (`validateCapabilitySkill`) → stored QUARANTINED →
`registerCapabilitySkill` (requires operator confirmation) → credential bound (sealed reference,
scope check) → `invokeCapabilitySkill` (write ops additionally require operator confirmation +
idempotency key; production financial ops refused outright). Brain access is only via A7/A8.
Schema: **partial** — each operation declares method/pathTemplate/mode/requiredScopes, **no JSON
body/parameter schema**. Transport: the executor is one of the few genuinely pinned paths in the TS
line (DNS screened, all addresses checked, `pinned-http` pinned connect, no redirects — and it
checks `network-policy` mode, refusing when not STANDARD). Template manifests shipped in code
(per-tenant instances are dynamic; user-generated manifests are unbounded by design):

| Template manifest | Operations |
|---|---|
| `github-read` (`github-workspace-read.ts`) | `repository`, `issues`, `pulls`, `workflows` (all read, scoped) |
| `clover-merchant` | `list-items` (read) |
| `square-payments` | `list-payments` (read), `create-payment` (write, idempotent, financial `capture`, sandbox template) |
| `nasa-imagery` (`nasa-imagery-manifest.ts`) | `describe-availability`, `read-imagery` (keyless reads) |
| `osiris-live-intelligence` (`osiris-live-intelligence-manifest.ts`) | `earthquakes`, `global-incidents`, `maritime`, `submarine-cables`, `news`, `live-news-directory`, `regional-cctv-directory`, `fires`, `flights`, `satellites`, `infrastructure`, `malware`, `cyber-attacks` (keyless reads) |

### F. System One decision models — `lib/decision-router.mjs` `DECISION_MODEL_REGISTRY` (6 models)

| Model | Size / download | License | Fits classes | Reachable via picker? |
|---|---|---|---|---|
| `tev1` | 0.8B / 812MB | apache-2.0 | all (8gb–spark) | **Y — always:** `pickModelForMac` returns `fits[0]`, and `tev1` is first and fits every class |
| `laya` | 0.421B / ~450MB | apache-2.0 | all | **N** — shadowed by `tev1` under first-fit picking (named only as the smaller alternative in `model-warm.mjs` comment) |
| `tev1:4b` | 4B / 4.5GB | apache-2.0 | 16gb+ | N — same first-fit reason (callable only if a caller names it in `DecisionRouter` config directly; no such caller found) |
| `nimble` | 9B / 9.5GB | apache-2.0 (HF CC BY-NC build explicitly excluded in header) | 24gb+ | N — same reason |
| `clef-flash` | unknown / unknown | apache-2.0 | 16gb+ | N — same reason; size/latency unverified in registry |
| `clef` | unknown / unknown | apache-2.0 | 24gb+ | N — same reason; size/latency unverified in registry |

#### Decision-router wiring state — VERIFIED, and it contradicts the carried record

Carried record said: "built, mocked tests pass, NOT wired into the shipped app, live-untested."
Against the **src-private tree**, that is only partly true:

**WIRED (code):**
- Entry chain: `lib/kingmaker.mjs` (the app/`bin/kingmaker` entry) → `lib/cli.mjs`, which imports
  `DecisionRouter`, `reflex-layer`, `reflex-seat`, `reflex-producers` (cli.mjs lines 78–82).
- `fastLane` checks the reflex layer **first** for decision-shaped payloads (cli.mjs ~802);
  the layer is constructed with a real router (`pickModelForMac(classFor(totalmem))`,
  `OLLAMA_HOST` base, ~887), an audit-chain sink, and governed-brain reasoning/escalation
  handlers (~879–898); kill switch `KINGMAKER_REFLEX=off`.
- Reflex seat keeper pins the decision model beside the worker on the single-slot (8GB) profile
  (~899–919); eviction policy is built from the keeper; a reflex **producer** is wired into
  fast-lane routing (`routeLane(..., reflex: reflexDecide)`, `lib/fast-route.mjs` — rules →
  reflex → generative router → `act`).
- `lib/model-warm.mjs` warms the router's pick; `scripts/coldstart-bench.mjs` exercises the REAL
  `DecisionRouter` against a **mock** `/v1/systemone` endpoint.

**NOT PROVEN / NOT WIRED (the live half):**
- **No `/v1/systemone` server implementation exists anywhere in the tree.** The only hits are the
  client (`decision-router.mjs` POSTs `${baseUrl}/v1/systemone`), comments, and the coldstart
  bench's mock. `DecisionRouter.decide()` fails soft: any transport error → `transport-failed`
  outcomes → reflex layer falls back to the governed brain. So the wiring is **fail-safe and, on
  in-tree evidence, functionally inert live** until an endpoint that serves `/v1/systemone` for a
  registry model exists on the host. No live-endpoint evidence was found in this tree.
- **No reflex/decision-router test files exist in this tree** (no root `test/` dir; FIX2 §5 notes
  test directories are packaging-excluded from src-private, shipped unit, and staging alike) — the
  "mocked tests pass" half of the record cannot be re-verified from this tree.
- Shipped-unit caveat from §0 applies with full force here: src-private wiring ≠ shipped 4.3 bytes.

**Parallel System One in TS (duplication, flagged as OD-D3):** `solomon/server/src/runtime/decide/decide.ts`
is a *second*, independent System One primitive — typed questions answered from **logprobs of a
generative local model via Ollama `/api/chat`** (default: installed `qwen3:1.7b`, else the fast
classifier; `SOLOMON_DECIDE_MODEL` pin), with real live callers (`crm-task-judge.ts`,
`crm-dm-bridge.ts`, `decide/governance.ts`). It shares **nothing** with the `.mjs` line: not the
tev1/laya registry, not `/v1/systemone`, not the calibration constants. Its optional hosted adapter
(`decide/jev-adapter.ts`, OpenRouter `…/api/v1/systemone`, model `typesafe/jev-1.13`) is OFF by
default and requires `SOLOMON_DECIDE_JEV=1` + an API key. Separately, TS `decision-reasoner.ts` is
**not** a System One router at all — it only *explains* governed verdicts with a local model
(default `qwen3:1.7b`).

### G. Registry-shaped surfaces that are NOT brain tools (dispositioned, not omitted)

| Surface | What it is | Disposition |
|---|---|---|
| `lib/tool-call.mjs` (`twoStepCall`/`nativeCall`) | Schema-forced tool-picking machinery for small local models (pick → args, each Ollama-`format`-constrained) | **Not wired to any live turn.** Only consumers: `lib/model-bench.mjs` (measures models) and `lib/soak-work.mjs`. The `.mjs` local lanes (fast-route/write) offer the local model **no tools at all** — a second, silent brain-tool gap on the `.mjs` side. |
| `lib/egress-guard.mjs` (`createEgressPolicy`/`checkEgress`) | Allowlist egress policy (ported from kingmaker-os TS) | **Zero code consumers** in the tree; the only reference is a comment in `lib/darkweb-search.mjs:101` claiming tor-only enforcement by it. Policy exists; enforcement does not. |
| `contracts/orb-execution-adapter.ts` | Adapter contract for §1.D | Contract only; no adapter implementations registered by default (see §1.D). |
| `runtime/adapter-capability-registry.ts` (36 entries) | Classification of adapter capabilities (class/authority/audit), not callable tools | Not a tool registry; no brain or executor registration; inventory-only. |
| `runtime/render-engine-registry.ts` (5), `runtime/workflow-registry.ts` | Engine/workflow-kind catalogs | Internal catalogs consumed by their own engines; not presented to any tool-calling layer. Reached, if at all, via `engine_route`. |
| `runtime/tool-selection.ts`, `runtime/tool-discovery.ts`, `runtime/capability-tool-integrations.ts` | "Which tool fits this job" research/ranking over local apps + web | Advisory surfaces that *talk about* tools; they register and execute nothing. |
| External-brain lanes (`lib/claude-brain.mjs`, `chatgpt-brain.mjs`, `grok-brain.mjs`) | Owner-selected signed-in CLI brains behind Kingmaker's MCP (§1.B) | They consume §1.B as MCP clients; they are callers, not tools. |

---

## 2. TS runtime wiring map — Phase 0.3 gap list

### 2.1 The governed doors the `.mjs` line actually has

| Door | File | Who actually uses it (verified) |
|---|---|---|
| Armor egress (classify → local / package / flow / relay / refused / direct-residual; provenance + canary return-match on every leg) | `lib/armor-egress.mjs` `createArmorEgress` | **No production consumer.** Grep over the whole tree: only harnesses — `scripture-armor/harness/{proof,live-fire,interop,two-endpoint}/`. The `.mjs` production code never calls it. |
| Vault daemon socket (requester + owner channels, owner token) | `scripture-armor/armor.mjs` `daemonRpc`; socket `$ARMOR_VAULTD_SOCKET` or `<armorDir>/vaultd.sock` (`lib/armor-native.mjs:148`) | Armor CLI + `armor-native` registration — which per BUILD-PLAN Phase 1.1 / daemon audit §1 is **non-binding** ("registration failure NEVER blocks egress") |
| Armor native library (identity, peers, wrap/open, provenance, beacons) | `lib/armor-native.mjs` | `armor-egress`, `lib/fleet-transport.mjs`, `lib/payload.mjs`, `surface/kernel/armor-bridge.mjs` |
| Kernel witness bridge (verifies kernel chain, audits connects vs armor provenance, beacons unarmored egress) | `surface/kernel/armor-bridge.mjs` | Linux kernel lane only; detection + testimony, explicitly **not** enforcement (its own header) |
| Egress allowlist policy | `lib/egress-guard.mjs` | **Nobody** (§1.G) |
| Loopback owner door to the TS server | `lib/client.mjs` (`http://127.0.0.1:<port>`, desktop nonce) | The `.mjs` line's real production "network": Ollama loopback probes (`lib/cli.mjs`, `lib/ollama-runtime.mjs` — all `127.0.0.1:11434`) + this loopback door. **All external egress in production effectively happens inside the TS server.** |

**Honest correction to the Phase 0.3 premise:** the plan says the TS runtime must wire "to the
same daemon/egress doors the `.mjs` line uses." In this tree the `.mjs` line *possesses* those
doors but its production path does not use the egress door either — `armor-egress` is
harness-proven and production-unconsumed. 0.3 is therefore not "TS catches up to a wired `.mjs`
line"; it is "both lines converge on one door, and the door gets its first production consumers."

### 2.2 What `solomon/server` calls today for network/egress

The TS line has **its own, parallel governance stack — and zero armor/daemon contact**:

- **Zero references** in `solomon/server/src` to Scripture Armor, `vaultd`, the daemon socket, or
  `armor-egress` (grep for `armor`: **0 hits**). No Unix-socket client to the vault daemon exists
  (net-connect hits are a loopback readiness probe and sandbox code).
- Its governed paths (real, and good, but a *second* mediation system):
  `internet-governance.ts` `governedFetch` (network-policy mode + channel approval + SSRF
  resolve-and-pin + redirect re-screening; callers: feature-watch, public-media-probe,
  studio-project, its own acquisition flows) · `native-web-fetch.ts` `fetchPublicPage/Json`
  (SSRF-pinned research fetch; the path `web_search`/grounded-answer rides) ·
  `pinned-http.ts` (shared pinned transport under governedFetch, native-web-fetch, and the
  capability executor) · `network-policy.ts` (STANDARD/SAFE_LOCAL/OFFLINE + named outbound
  channels) · `egress-firewall.ts` (payload-content backstop for research channels) ·
  `inference/egress-guard.ts` `assessEgressSafety` (secret backstop on cloud-provider payloads:
  poe/nim/lan-host/blender/crm-tool-bridge) · `frontier-egress-consent.ts`, `delegation-egress.ts`.
- **The unguarded remainder:** 61 files under `src` contain `fetch(` (95 `fetch(` call sites).
  **40 files call `fetch(` while importing none of the guard modules above** (method: file list of
  `fetch(` minus file list importing network-policy / egress-firewall / pinned-http /
  native-web-fetch / inference egress-guard / governedFetch). Some are loopback-only by
  construction (Ollama/local-model providers); several are plainly external. Full list = gap G4.
- **Subprocess egress** bypasses every fetch door: `runtime/studio-project/install.ts` downloads a
  GitHub CLI zip with `/usr/bin/curl` (digest-verified through governedFetch, but the bytes move
  outside the pinned/governed transport). (`runtime/crm-key-connect.ts`'s curl is loopback-only.)
- **Provenance mismatch:** TS audit is `logger.audit` + local hash-chained ledgers. No TS call
  produces an armor provenance record (target, mode, canary, responder signer fingerprint,
  return-match verdict, beacon) — the Phase 0.3 acceptance's "same fields as an engine-originated
  call" cannot be produced by any TS path today.

### 2.3 Gap list (each unwired path, with file evidence)

| # | Gap | Evidence |
|---|---|---|
| G1 | TS runtime has **no client for any governed door**: no vaultd socket, no armor-egress, no armor identity/peers | grep `armor` in `solomon/server/src` = 0; no unix-socket client (see §2.2) |
| G2 | TS egress mediation is a **second, parallel system** (network-policy/governedFetch/native-web-fetch/pinned-http) with different verdicts, records, and failure modes than armor-egress (classify/canary/return-match) | `runtime/{internet-governance,native-web-fetch,pinned-http,network-policy,egress-firewall}.ts`, `runtime/inference/egress-guard.ts` vs `lib/armor-egress.mjs` |
| G3 | Even the flagship wired tool rides the unarmored path: `brain-tools` `web_search` → `grounded-answer.searchWeb` → `native-web-fetch` (TS-pinned, never armor-wrapped, no canary/provenance) | `runtime/brain-tools.ts` (web_search case); `intelligence/grounded-answer.ts:34,653,832` |
| G4 | **40 files with raw `fetch(` and no guard-module import** — each is an unwired egress path until classified (loopback / internal / external): `src/cli/solomon.ts`, `src/intelligence/littlesis.ts`, `src/mobile-backend/adapters/commerce-adapter-utils.ts`, `src/providers/perplexity/client.ts`, `src/routes/{commerce-runtime,digital-twins,distribution,mission-runtime-events,solomon-runtime-loop,storefront-orders,vision-context}.ts`, `src/runtime/{asset-pack-download,build-loop/build-loop,cj-product-feed,codegen-premium-static-site,codegen-render-verify,codegen-snippet,codegen-storefront,coder-model-residency,commons-cc0-lane,crm-key-connect,grounding-diagnosis,hdri-environment-lane,mesh-lan-transport,model-trials/trial-campaign,ollama-local-provider,openaleph-runtime,security-analysis-runtime,service-action-executor,service-connections,sovereign-knowledge-base,sovereign-video-engine,titan-production-adapters,twin-execution-sandbox,vision-turn-lane}.ts`, `src/runtime/{artifact-store/worker-cache,control-surface/agent/planner-model,coding/spec-decomposer,media/image-generation}.ts`, `src/worker/sovereign-worker-service.ts` | grep method in §2.2; list reproduced exactly from that run |
| G5 | Subprocess egress outside every door: `curl` download in `runtime/studio-project/install.ts:92` | file:line |
| G6 | Cloud/provider egress (Poe, NIM, Kimi-class, Perplexity, LAN host) is guarded only by TS payload guards (`assessEgressSafety`, egress-firewall) — no armor wrap, no daemon record, no return-match | `runtime/inference/{reasoning-router,poe-provider,nim-speech-provider,lan-host-provider}.ts`, `providers/perplexity/client.ts` (also in G4) |
| G7 | TS provenance ≠ armor provenance: no canary, signer fingerprint, mode, or return-match fields exist on TS calls → 0.3 acceptance field-parity impossible today | §2.2; armor record shape in `lib/armor-egress.mjs` header |
| G8 | `.mjs` side mirror gap: `armor-egress` has **no production consumer** and `egress-guard` has **no consumer at all** — door unification has no live `.mjs` path to converge *onto*, only a harness-proven door | §2.1 greps |
| G9 | Brain-tool wiring exists only in the TS line; the `.mjs` local brain lanes offer the model no tools (`tool-call.mjs` bench/soak only) — two brain lines, one wired, one not | §1.G; `lib/fast-route.mjs`, `lib/local-turn.mjs` offer no tool manifest |
| G10 | Decision/System One duplication: `.mjs` DecisionRouter (tev1 registry, `/v1/systemone`, no server) vs TS `decide()` (qwen logprobs, live callers) vs TS `decision-reasoner` (explanation only) — no shared registry, calibration, or audit shape | §1.F |

---

## 3. Phase 0.3 dependency split — what closes in Phase 0 vs what defers to Phase 1

Plan 0.3 acceptance: *"a TS-runtime-originated call traverses the resolver (Phase 1) and appears
in provenance with the same fields as an engine-originated call; no TS path reaches the network
except through the governed doors."* The resolver does not exist until Phase 1 (1.1 mediation,
1.3 resolution tree). Stated honestly:

**CAN close in Phase 0 (door unification + registry completeness):**
1. **This inventory, kept live:** the §1 table as the registry-completeness baseline, plus a
   manifest-parity check (brain manifest ↔ planRoute cases ↔ MCP list) run at build time — the
   `project`-route drift in §1.A is exactly what it catches.
2. **One TS egress facade:** consolidate TS external calls behind a single internal door
   (governedFetch/native-web-fetch/pinned-http already share `pinned-http` — finish the job),
   and burn down G4's 40 files to a classified list (loopback-exempt / facade-routed), with a
   grep gate so new raw `fetch(` fails the build. G5's curl path gets the same treatment.
3. **The armor door adapter (interface + client):** a TS client for the vaultd socket and the
   armor-egress classification contract, with the facade from (2) pointed at it — built and
   unit-proven against the harness doors that already exist (`scripture-armor/harness/*`).
   This also gives `armor-egress` its **first production consumer** (closing G8 from the TS side).
4. **Provenance field parity (emission side):** TS facade emits armor-shaped provenance records
   (target, mode, canary, responder fingerprint, return-match verdict) into the same ledger the
   engine reads — the *record* half of the acceptance, without the resolver verdict.
5. **Brain-wiring live proof:** complete the FIX2 lantern-file probe class (a completed live run
   where the model actually invokes A1–A9) in the shipping layout — registry completeness is a
   claim until one live tool call per tool is on record.
6. **Decision-router endpoint question answered as a design record** (see OD-D1) — Phase 0 can
   decide and specify; it cannot honestly mark the reflex layer "live" before an endpoint exists.

**DEFERS to Phase 1 (cannot close in Phase 0, by construction):**
1. **The acceptance itself:** "traverses the resolver" — there is no resolver API, no resolution
   verdict, and no binding registration until 1.1/1.3 are built. Any Phase-0 "pass" on this
   sentence would be a claim without a mechanism.
2. **Binding daemon registration for TS-originated egress** (today non-binding even for the
   engine; making it binding is 1.1's build, not 0.3's).
3. **Responder pinning + return-match enforcement on TS legs** (1.2) — the facade can *carry*
   the expected fingerprint after Phase 0; *enforcing* it is Phase 1.
4. **Beacon/catalog integration for TS-originated failures** (1.4/1.5) — TS refusals can be
   recorded locally in Phase 0; homing/catalog verdicts arrive with Phase 1.

---

## 4. OD flags — flagged, never defaulted

| # | Flag | Why it needs Robbie's word |
|---|---|---|
| OD-D1 | **`/v1/systemone` endpoint does not exist in-tree.** Is there an intended external server (a Typesafe/Ollama fork — cf. the TS Jev adapter's hosted OpenRouter endpoint), or should Phase 0 build a shim (e.g. serve the `.mjs` router from TS `decide()`-style logprobs), or retire the tev1 line? | Each option spends differently and changes what "reflex live" means; the lane does not pick one. Until decided, the reflex layer's live status is **wired-but-inert**, not "working." |
| OD-D2 *(feeds plan OD-1)* | **Three different "allowed direct" postures coexist:** armor-egress `direct-residual` (explicit non-native policy), TS `network-policy` STANDARD mode, and TS `frontier-egress-consent`/`delegation-egress`. Are these the same exception as OD-1's parked modes (`relay`, `direct-residual`, `legacy-plain`), or separate holes? | Door unification (Phase 0 item 2) cannot be specified until the exception set is named once. |
| OD-D3 | **Two System One lines** (`.mjs` tev1 registry vs TS `decide()` on qwen logprobs, §1.F/G10): which is canonical for 4.4, and does the other retire or become an adapter of it? | Keeping both means two calibrations, two audit shapes, and a standing "which reflex answered?" ambiguity in every receipt. |
| OD-D4 | **Orb registry (§1.D): dead surface or future surface?** No live caller, no adapters, no JSON schemas. Wire it (caller + adapters + schemas), or retire it from the 4.4 inventory as not-a-tool-registry? | Doctrine forbids carrying it as silently "registered"; it is currently registered with a runtime nothing calls. |
| OD-D5 | **Baseline tree:** this inventory is src-private; the shipped 4.3 unit differs (FIX2 §4; `brain-tools.ts` absent from the unit's SHA256SUMS). Confirm the 4.4 wiring baseline is the merged shipping tree and re-run this inventory there before Phase 0 closes. | Counting from src-private alone would repeat the exact drift FIX2 documented. |
| OD-D6 *(cross-ref plan OD-3)* | TS raw-`fetch` files (G4) send Node default headers exactly as the `.mjs` HTTP leg does; if OD-3 rules FIX, the TS facade in Phase-0 item 2 is where the fix lands for the TS line — scope it there, not per-file. | Prevents 40 one-off "fixes" that drift apart. |

---

## 5. Evidence index (all paths relative to `src-private/` unless noted)

- Brain tools: `solomon/server/src/runtime/brain-tools.ts`; wiring:
  `solomon/server/src/runtime/governed-conversation-service.ts` (`brainToolsFor`, ~712 & ~1027),
  `solomon/server/src/runtime/inference/reasoning-router.ts` (~110, Tier-0),
  `solomon/server/src/runtime/ollama-local-provider.ts` (`runOllamaLocalToolReasoning`, ~999);
  routes: `solomon/server/src/runtime/route-dispatch.ts` (planRoute cases 409–419).
- Live-status record: `~/workspace/kingmaker-engine-release/FIX2-TOUCH-LIST.md` §2.1, §4, §5.
- MCP: `lib/mcp.mjs` (`TOOLS`, `tools/list` handler), `lib/iphone-mcp.mjs` (9 tools),
  `lib/cli.mjs` case `'mcp'`; transport: `lib/client.mjs` (loopback + nonce).
- Control surface: `solomon/server/src/runtime/control-surface/contracts.ts:453`,
  `.../providers/{register.ts,mac/mac-provider.ts,browser/browser-provider.ts,live-web/live-web-provider.ts,files/files-provider.ts,drive/drive-provider.ts,runtime/runtime-provider.ts}`,
  `solomon/server/src/runtime/goals/goal-provider.ts`, `solomon/server/src/runtime/mcp/{register,registry,client-session}.ts`,
  boot: `solomon/server/src/index.ts` (~1655, ~1713–1720).
- Orb: `solomon/contracts/orb-tool-registry.ts`, `solomon/server/src/orb/{membership-runtime,orb-execution-runtime}.ts`.
- Capability skills: `solomon/server/src/runtime/capability-skill-{registry,executor}.ts`,
  templates in `capability-skill-registry.ts` + `github-workspace-read.ts`,
  `nasa-imagery-manifest.ts`, `osiris-live-intelligence-manifest.ts`.
- Decision models / reflex: `lib/decision-router.mjs` (registry, `/v1/systemone` client),
  `lib/reflex-{layer,seat,producers}.mjs`, `lib/cli.mjs` (78–82, ~802, ~879–935),
  `lib/fast-route.mjs`, `lib/model-warm.mjs`, `scripts/coldstart-bench.mjs` (mock endpoint);
  TS parallel: `solomon/server/src/runtime/decide/{decide,jev-adapter,governance}.ts`,
  `solomon/server/src/runtime/decision-reasoner.ts`.
- Egress doors: `lib/armor-egress.mjs`, `lib/armor-native.mjs:148`, `lib/egress-guard.mjs`,
  `scripture-armor/armor.mjs` (`daemonRpc`), `surface/kernel/armor-bridge.mjs`;
  TS stack: `solomon/server/src/runtime/{internet-governance,native-web-fetch,pinned-http,network-policy,egress-firewall,frontier-egress-consent,delegation-egress}.ts`,
  `solomon/server/src/runtime/inference/egress-guard.ts`,
  `solomon/server/src/runtime/studio-project/install.ts:92`.
