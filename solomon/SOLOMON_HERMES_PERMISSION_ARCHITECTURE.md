# Hermes (Python, read-only) ↔ Solomon (TypeScript, sole writer) — Permission Architecture (FINAL)

**Operator intent (verbatim):** Python gets READ only; TypeScript Solomon holds WRITE + read; Solomon must be a *real* governor of the single write path — not a rubber stamp, not a bottleneck.

**Design shape:** Hermes is reduced to a strict read/no-egress tool surface with **no core fork**, using stacking fail-closed seams. Every mutation or outbound action Hermes might want becomes a *proposal* that crosses the boundary into Solomon's governed execute lanes. Solomon is the only process that can approve-and-commit.

**Status of this document.** Adversarial verification refuted all three load-bearing claims of the prior draft. This FINAL design folds each refutation in as a concrete `[MITIGATION]`, or, where a refutation cannot be closed with current code, an honest `[OPEN RISK]` or `[KILL-CRITERION]`. The single most important correction up front:

> **The read-only, sole-writer, no-egress properties are NOT the shipped state of either codebase. They are an unbuilt, operator-assembled overlay.** The shipped Hermes process is fully write/exec/egress-capable by default (every `tools/*.py` self-registers on import — `tools/registry.py:111-165`, `:737`, with no allow/deny/read-only hook). Solomon governs only ~5 hardcoded categories and has no general action executor. Every guarantee below is a **build-and-verify target with an explicit acceptance gate**, not a description of current behavior. Treat unbuilt items as NOT ENFORCED until their gate passes.

All file:line references are grounded in the Hermes repo (`plugins/…`, `agent/…`, `tools/…`, `hermes_cli/…`) and the Solomon repo (`server/src/…`).

---

## 1. Read-only Python capability (enforced)

### 1.1 Tool classes Hermes keeps

Hermes retains only non-mutating, non-egress **local** tools: `read_file`, `search_files`, `session_search`, `skills_list`, `skill_view`. Their individual read paths are sound (single-quote shell escaping, arg-list `pdftotext`, `read_only=ro` session DB mode) and are not the hole.

**Explicitly excluded (never in the allowlist):** all `file`-toolset writers (`write_file`, patch — `file_tools.py:2747-2748`); `web`/`web_extract`/`browser_*`/`vision_analyze`/`image_generate` (`toolsets.py:31-92`, `:224-228`, `:393-397`); `execute_code`, `terminal`, `process`; `delegate_task`; `memory`; `todo`; `send_message`.

**`[CORRECTION — verdict 3]` MCP consumption is REMOVED from the read-only allowlist; it is not a "read-only" tool.** The prior draft kept `tools/mcp_tool.py` as an allowed read surface. That is wrong on two counts, both confirmed:
- A stdio MCP server is consumed by **spawning its command as a child process** (`stdio_client` spawn ~`tools/mcp_tool.py:2651`, PATH resolution `:786-819`, OSV malware check "before spawning" `:2663`). The `trust: untrusted` pin gates tool-*call* dispatch, **not** the server-launch subprocess — so keeping it is process execution + arbitrary child-process disk/network access with no tool call needed.
- Even an HTTP MCP server receives model-controlled arguments **POSTed over httpx** (`:2926` `client.post`, `_run_http:3018`). `readOnlyHint`/`trust` govern whether the *remote* mutates and are an **approval, not a block** (default `trust: full` = gate OFF; `:3929-3999`); neither constrains what data leaves in the request body.

**`[MITIGATION]`** If external MCP tools are ever required, they are consumed **only as a Solomon proposal** (§3), never from Python. In the read-only deployment, MCP consumption is off entirely.

### 1.2 Seam A — a **purpose-built** `pre_tool_call` tool-name allowlist plugin

**`[CORRECTION — verdict 3, defect]` The bundled `security-guidance` plugin is NOT a read-only allowlist and must not be cited as one.** The shipped plugin at `plugins/security-guidance/__init__.py:202-260` is a **secret-pattern content scanner** (`_scan_args` matches sensitive strings in write args; registers `pre_tool_call` + `transform_tool_result`). It has no tool-name allowlist and is trivially bypassed by data that doesn't match its regexes.

**`[MITIGATION]`** We **build a new standalone plugin** (dropped into `~/.hermes/plugins/<name>/`, opt-in via `plugins.enabled`, zero repo edit) whose `pre_tool_call` hook returns `{"action":"block", …}` for every tool **not** on the read-only allowlist. The plugin machinery it rides is real and fail-closed: the block routes through `resolve_pre_tool_block()`, the single chokepoint on every dispatch path (`hermes_cli/plugins.py:5935-6004`); `_authorized_dispatch` computes `block_message` **before** calling `execute(final_args)` and returns an error result without invoking `execute` (`agent/tool_executor.py:545-611`); the same veto fires in the invoke helper and function-call handler (`agent/agent_runtime_helpers.py:2948-2966`, `model_tools.py:1362-1395`). This is the only seam with per-tool-name granularity (it distinguishes `read_file` from `write_file`, which share the one `file` toolset). **Acceptance gate A: a test suite proves the new plugin blocks every excluded tool name and admits only the five read tools.**

### 1.3 Seam B (defense-in-depth) — config toolset scoping

`hermes tools` writes `enabled_toolsets`/`disabled_toolsets` into `config.yaml`; `agent.valid_tool_names` is derived from the filtered defs (`agent/agent_init.py:1498-1507`) and the conversation loop refuses any out-of-set name, halting after 3 strikes (`agent/conversation_loop.py:6449-6533`). **Known limit (unchanged):** this enforces only *against the model*; write handlers remain in the registry, so direct `registry.dispatch()` bypasses it. Config scoping alone is not "process incapable of writes" — hence Seam C.

### 1.4 Seam C (hardest guarantee) — `registry.deregister()` sweep in a launcher wrapper

After `discover_builtin_tools()` self-registers every module, an in-process launcher calls `registry.deregister(name)` for each write/egress/side-effect tool. For a non-plugin caller on a built-in this is ungated (`tools/registry.py:858-945`, `:898-928`); `dispatch` then returns `tool_error('Unknown tool')` (`:1118-1120`). Core files untouched, but you run your own entrypoint.

**`[MITIGATION — verdict 1, re-registration]`** The sweep is one-shot and re-registration re-opens it (MCP `notifications/tools/list_changed` refresh or a late plugin load re-runs `discover_builtin_tools()`). The launcher therefore **re-runs the sweep on every registration event** (post-`register()` hook or a guard wrapping the list-changed handler), asserting the deregistered set stays empty. **Acceptance gate C: an automated test triggers a `list_changed` refresh mid-session and proves the write handlers do not reappear.**

**Do not rely on** `tool_guardrails.before_call()` — it enforces only per-turn runaway caps (`agent/tool_guardrails.py:295-348`), no read/write policy.

### 1.5 `[KILL-CRITERION — verdict 1]` Code-execution and native-sandbox escape

`code_execution_tool.py` spawns the model's script as an **ordinary child Python process** (`:1-90`). Raw `open('…','w')`, `socket`, and `urllib.request.urlopen()` inside it write and egress with **no Hermes tool dispatched**, so deregistration is powerless; in-sandbox tool dispatch also bypasses the `pre_tool_call` hook, and `SANDBOX_ALLOWED_TOOLS` still lists `write_file`/`terminal`/`web_*`/`patch` (`:60-72`).

**This is a hard gate, not a soft risk:** the read-only guarantee is **void** unless `execute_code`, `terminal`, and `process` are removed at *all three* seams (allowlist-block + name-refuse + deregister). Because deregistration cannot stop a child process, add an **OS-level jail** (macOS `sandbox-exec` / seccomp profile denying disk-write and outbound sockets) around the Hermes entrypoint as belt-and-suspenders. **If any code/terminal/process tool is reachable by any path, Hermes is NOT read-only — No-Go.**

### 1.6 `[OPEN RISK — verdict 1]` "Zero side-effects" is not literally true

Read/runtime paths write to disk regardless of the tool surface: the discovery cache (`tools/registry.py:190`), session DB state, schema caches, and temp files (e.g. `file_operations.py:1199` `mktemp`). The guarantee is therefore **narrowed and stated honestly**: Hermes performs **no writes to user/customer data and no writes to external systems**; it still writes its own local operational scratch (cache/DB/temp) inside its runtime dir. Any claim of "cannot perform ANY side-effect" is false and is retired.

---

## 2. Solomon as sole writer — the governed execute lanes

Solomon has per-category governed EXECUTE lanes funnelling through one spine (hash-chained ledger, operator confirmation, scope/permission-grant egress checks, biometric-egress firewall, device evidence-square). Real modules:

| Mutation category | Governed lane (module + functions) | Evidence |
|---|---|---|
| Connector WRITE (Gmail/Workspace/Twilio/Chat/Clover) | `connector-orchestration-runtime.ts` — `createProposal`→`approveProposal`→`executeApproved`; funnel `connector-transports.ts` | `connector-orchestration-runtime.ts:220,250,281,289,297`; `connector-transports.ts:347,377,397,444`; route `routes/connector-orchestration.ts:336-339` behind authSession+ROOT `index.ts:1356` |
| Clover merchant WRITE (hardest) | `clover-write-lane.ts` — `authorizeCloverWrite` (SEEN-diff approver, snapshot, per-item drift, integer-cents, ≤25-item cap, prepared rollback); live preflight re-read + re-authorize | `clover-write-lane.ts:43,138,148,159,166,182`; `connector-transports.ts:410-441` |
| Connector READ | `service-action-executor.ts` — `invokeServiceAction` behind `connector_read` grant; refuses external writes → typed `CONNECTOR_ORCHESTRATION_REQUIRED` handoff | `service-action-executor.ts:343,363-393,404-420`; SSRF pin `connector-transports.ts:167,203,232` |
| Comms SEND — native device (iMessage) | `device-comms-send.ts` — `executeDeviceCommsSend` (5 fail-closed gates incl. `SOLOMON_DEVICE_SEND_ENABLED`, confirmation-binding, idempotency) | `device-comms-send.ts:31,83,90-133`; `device-action-executor.ts:112-124,144-151`; route `routes/execution.ts:234-256` |
| Device action (generic spine) | `device-action-governance.ts` — `classifyStep`, `gateDeviceStep`; executor halts at first committing step, pins screenshot + diff; `device-action-ledger.ts` hash-chains | `device-action-governance.ts:49-60,81-116,126-138`; `device-action-executor.ts:63-165`; `device-action-ledger.ts:75-87` |
| CRM WRITE (local) | `route-dispatch.ts` — `planCrm`→`captureCrmCustomer` | `route-dispatch.ts:507-532` |
| Codegen build + deploy | `route-dispatch.ts` — `planCodegen`→`runGovernedCodeGeneration`; publish `cloudflare-pages-deployment.ts` (operatorConfirmed + hash-match) | `route-dispatch.ts:550-647`; `cloudflare-pages-deployment.ts:204-253` |

**Authority binding (cross-tenant forgery CLOSED):** `/api/execution` approve+execute require `resolveApprovalIdentity` (401 without), bind `approved_by`/`executed_by` to the session, apply `tenantAuthorizationDenial`. `EXECUTION_LEDGER_TRUSTWORTHY` is a hardcoded `true` const (`routes/execution.ts:41,55-66,169-229`). This defeats cross-tenant *attribution* forgery — but see §4.2 for why it is **not** a genuine second-party check.

---

## 3. Boundary protocol — propose → govern → execute → result

### 3.1 Transport

The boundary is **HTTP** from the read-only Hermes process to Solomon's governed routes (guarded by `authSession` + ROOT — `index.ts:1356`, `routes/connector-orchestration.ts:336-339`). Hermes emits a *proposal payload* (data, not a mutation). Reads from Solomon-owned connectors go to `invokeServiceAction`; any write attempt on the read endpoint is refused and converted into a typed `CONNECTOR_ORCHESTRATION_REQUIRED` handoff (`service-action-executor.ts:404-420`). Read = direct; write = proposal.

### 3.2 Message shape and flow

```
Hermes (read-only)                 Solomon (sole writer)
──────────────────                 ─────────────────────
[1] PROPOSE  ──────────▶  generalProposalExecutor(payload)   §4.2 #0 (MUST BUILD)
     payload = { category, provider, action, args,
                 requestedBy: <authenticated Hermes principal> }  ← NOT a literal
                          ─────────────────────────────────
[2] GOVERN   (operator)   approveProposal(id, approvedBy, operatorConfirmed)
                          approvedBy ≠ requestedBy compared on AUTHENTICATED ids
                          identity session-bound + tenant-checked   execution.ts:55-66,169-229
                          ─────────────────────────────────
[3] EXECUTE               executeApproved(id) — via /api/execution HTTP ONLY
                          fail-closed gate stack: approved-state+confirm, credential/
                          scope match, permission-grant egress, token-only payment;
                          transports: biometric-egress firewall, exact registered
                          transport only, bulk fan-out blocked
                          Clover: live preflight re-read + re-authorize   :410-441
                          Device: halt at committing step, screenshot+diff  :63-165
                          ─────────────────────────────────
[4] RESULT   ◀──────────  { executed, ledgerReceipt, before/after diff, id }
```

**`[MITIGATION — verdict 2]` The in-process voice shortcut is removed from this path.** The current voice Clover lane creates+approves+executes inside one server-side closure with the same `ctx.userId` (`route-dispatch.ts:419-432`) and never traverses the identity/tenant-checked `/api/execution` endpoints. In this design **all commits go through the HTTP `/api/execution` approve+execute endpoints** so the identity/tenant checks and SoD comparison actually run. The in-closure create→approve→execute is prohibited for the boundary.

---

## 4. "Smart enough" — general governed-mutation lane + specific gaps

### 4.1 What makes Solomon a real governor (where it holds)

- **Live reconciliation before commit** (Clover): re-reads provider state and re-authorizes exact ops against fresh state — per-item drift, integer-cents, ≤25-item blast cap, prepared rollback (`clover-write-lane.ts:138-182`; `connector-transports.ts:410-441`). The governor acts on current reality, not the stale proposal. This is genuine and not rubber-stamp.
- **Bounded egress:** exact registered transports only, biometric-egress firewall before any secret resolves, bulk fan-out blocked (`connector-transports.ts:347,377,397,444`).
- **Cross-tenant attribution is real** (`routes/execution.ts:169-229`).

### 4.2 Gaps and defects to close (to make Solomon a *complete, non-stamp* sole writer)

**`[OPEN RISK / #0 — verdict 2, the central hole] No general proposal executor exists.** `dispatchRoute` is a fixed 8-case switch with `default:{kind:'NONE'}` (`route-dispatch.ts:178-188`); the route type is a closed 13-label union (`governed-voice-workflow.ts:12-25`); `inferWorkflowRoute` is a hand-written keyword classifier (`:215-290`). A novel `{category, provider, action, args}` (e.g. `filesystem-write "save ~/Documents/offer.pdf"`) matches nothing and falls to `question`/`research` (read-only answer) or `unknown` — it is **neither governed nor executed, and worse, may be silently answered as prose.** This is simultaneously the bottleneck failure (new capability needs a bespoke `plan*` fn + enum entry + classifier branch) and the "cannot evaluate arbitrary actions" failure.
- **`[MITIGATION]`** Build `generalProposalExecutor(payload)` keyed on `{category, provider, action, args}` on the existing spine, with **default-DENY for any unrecognized category** (fail-closed, never fall through to an answer lane). Add an explicit guard so any input carrying a proposal shape that does not resolve to a wired lane returns a typed `UNSUPPORTED_MUTATION` refusal, not a research answer. **Until this ships, Solomon is sole writer ONLY for the wired categories, and Hermes must not be told it can propose arbitrary actions.**

**`[KILL-CRITERION — verdict 2, rubber-stamp] Separation-of-duties is cosmetic on the primary write path.** `authorizeCloverWrite` implements SoD as string inequality `approvedBy !== requestedBy` (`clover-write-lane.ts:159-161`), but the voice front hardcodes `requestedBy:'solomon-voice'` (`merchant-write-voice-command.ts:11-16`) while `approvedBy` is the operator — **these can never be equal, so SoD passes automatically on every voice write.** `approveProposal` checks only that `approvedBy` is non-empty (`connector-orchestration-runtime.ts:250-280,261`) — no requester≠approver check at all. And in the sovereign loopback→ROOT-auto-admit model there is exactly one privileged identity, which is requester, approver, and executor.
- **`[MITIGATION, partial]`** (1) SoD must compare the **authenticated initiating principal**, never a hardcoded literal — replace `requestedBy:'solomon-voice'` with the real Hermes/operator identity from the session. (2) Add the requester≠approver check to `approveProposal`, not just the Clover lane. (3) Route all commits through `/api/execution` (§3.2) so `resolveApprovalIdentity` runs.
- **`[unmitigable residue → honest gate]`** In a **single-ROOT-identity deployment, SoD is structurally impossible** — one human cannot be a genuine second party. This design therefore **does not claim SoD as a control in single-operator mode.** For that mode, the real controls are: explicit per-action operator confirmation, the device evidence-square, hash-chained ledger, and the release gate on irreversible/money actions (`SOLOMON_DEVICE_SEND_ENABLED=false`). **Any deployment that requires true SoD MUST provision two distinct registered principals; claiming "separation of duties satisfied" under one ROOT identity is prohibited and is a release-blocking misstatement.**

**`[MITIGATION — verdict 2, fake-success]` Fail-open lanes are downgraded to honest status.**
- `planFabrication.execute()` returns `executed:true` while doing nothing (`route-dispatch.ts:489-499`). Fix: it must return `PLAN_ONLY`/`DEFERRED`, never `executed:true`. Fabrication is **advisory** until an actuator lane is wired.
- `planCrm` writes via `captureCrmCustomer` directly behind a single "go ahead" with only name+phone-length validation — no proposal, no ledger receipt, no approver identity, no hash-chain (`route-dispatch.ts:507-532`). Fix: route CRM writes through the proposal + ledger path before CRM is listed as a "complete governed lane."

**`[OPEN RISK — verdict 2, semantic trust]` `classifyStep` trusts the self-declared label.** It governs "the PLAN, not the pixels" and fails closed only on an *unknown* `kind` (`device-action-governance.ts:49-60,55-60`); it never verifies the declared `kind` matches the effect of `target`. A planner that labels a committing action `type_draft`/`navigate`/`read` is waved through as BENIGN with no confirmation.
- **`[MITIGATION, partial]`** Derive committing/benign from an effect-model of `target` (URL/API verb/selector), and fail-closed when the declared kind and the inferred effect diverge. **Residual risk:** a sufficiently adversarial planner can still mislabel within the model's blind spots; until the effect-model is proven, the generic device spine is trusted only for the two wired actuators (iMessage send, browser), not "drive anything."

**Remaining wiring gaps (unchanged, honest):** generic filesystem-write lane missing (only `repo-edit-runtime.ts:57-171`, not its own route, and ROOT-only `self-build-runtime.ts:159,302,924`; `os_terminal` allowlisted to four non-write commands `connector-transports.ts:294-303`); no general device/app execution endpoint; native device-send built but gated OFF (`device-comms-send.ts:31`).

---

## 5. Enforcement guarantees — what actually holds, and its preconditions

**Cannot write (local/external), ONCE §1 is built and its gates pass:** three independent layers — `pre_tool_call` block (Seam A), name-refuse (Seam B), deregister sweep (Seam C, re-armed on registration events). Any one failing, the others hold — **except** for code-execution escape (§1.5), which no tool-layer seam can stop and which therefore requires the OS jail + total removal of `execute_code`/`terminal`/`process`.

**Cannot egress — REQUIRES three additional shutdowns beyond the tool seams (verdict 3):**
- **`[KILL-CRITERION]` External memory provider = tool-free cloud egress.** With honcho/mem0/supermemory enabled and a cloud `base_url`/`api_key`, `sync_turn` spawns a background thread POSTing **both user and assistant turns** to `https://api.honcho.dev` per turn (`agent/memory_manager.py:686-720,901-911`; `plugins/memory/honcho/__init__.py:1407,1443-1462`; `client.py:1249,1308-1310`). This is a **provider lifecycle hook, not `registry.dispatch`** — every §1 seam passes cleanly while customer PII (pulled in via the allowlisted read tools) leaves. **The read-only deployment MUST force the builtin local-only memory provider and assert no external provider / no cloud endpoint is configured. If any external memory provider is set, the no-egress guarantee is VOID — No-Go.**
- **`[MITIGATION]` Persistent retention + cross-session re-injection.** Memory is injected into the system prompt of every future session (`agent/agent_init.py:1762`; `agent/system_prompt.py:638-643`; `tools/memory_tool.py:682-693`), and a background review fork writes to the memory/skill stores **without the foreground allowlist** (`agent/background_review.py:654-750`; `turn_finalizer.py:748`) — enabling tenant-A data to surface in a tenant-B session. Fix: **disable `background_review` memory/skill writes in read-only mode, and either scope memory strictly per-tenant or disable persistent memory entirely for multi-tenant read-only deployments.** Acceptance gate: a two-tenant test proves no tenant-A string appears in a tenant-B system prompt.
- **`[MITIGATION]` MCP argument egress** — covered by §1.1 (MCP consumption removed; any external MCP goes through a Solomon proposal).
- Out-of-loop send surfaces (`hermes mcp serve` — which itself exposes the write tool `messages_send`, `mcp_serve.py:873-905`; the `hermes send` CLI; cron delivery; the gateway kanban notifier) are **not started** in this deployment. The only sanctioned outbound path is a proposal to Solomon.

**Net:** the tool-dispatch chokepoints remove the model's ability to *call* write/egress tools; they do **nothing** about code-exec child processes, memory-provider cloud sync, cross-session memory re-injection, or MCP subprocess launch. All four are closed by removal/jailing, not by the seams — and each is a named precondition above.

---

## 6. Open risks (residual, after mitigations)

**Hermes side:**
- **Code-exec / native-sandbox escape** — closed only if `execute_code`/`terminal`/`process` are fully removed at all seams **and** the OS jail is in place (§1.5). Highest-severity item.
- **Re-registration after sweep** — closed by re-arming the sweep on registration events; verify with the mid-session `list_changed` test (§1.4).
- **Memory-provider egress + cross-tenant re-injection** — closed only by forcing local-only memory, disabling background-review writes, and per-tenant scoping (§5). Until verified, treat as live.
- **Rewrite-after-gate** — relay/tool-request rewrites run after the `valid_tool_names` check (`agent/tool_executor.py:613-643`); the `pre_tool_call` plugin fires on the rewritten name, so Seam A closes it — never rely on config (Seam B) alone.
- **`delegate_task` inheritance** — child agents inherit toolsets (`delegate_tool.py:120`); block `delegate_task` and verify inheritance isn't config-wideable.
- **"Read-only via pure config" is unverified** — `create_custom_toolset()` is a runtime API with no confirmed `config.yaml` schema; per-tool granularity depends on the plugin + deregistration, not plain config.

**Solomon side:**
- **No general proposal executor** (§4.2 #0) — until built, arbitrary proposals are un-executable and must be default-DENIED, not answered.
- **SoD un-failable on the primary path / impossible under one ROOT identity** (§4.2) — the mitigations close the literal bug; the single-operator residue is a standing constraint, not a fix.
- **`classifyStep` trusts self-declared labels** (§4.2) — effect-model verification required before "drive anything" is claimed.
- **Fail-open `planFabrication`/`planCrm`** (§4.2) — must be downgraded/re-routed before either is listed as complete.
- **Generic filesystem-write lane, general device/app endpoint** — missing; native device-send gated OFF pending the voice release gate.

---

## 7. Verdict — No-Go with conditions

**No-Go as a shipped guarantee today; conditional Go once the gates below pass.** The architecture is sound in shape — read = direct, write = proposal, Solomon the sole committer through governed lanes — and the cross-tenant forgery defect is genuinely closed. But all three headline claims were refuted against real code: read-only is an unbuilt overlay, the sole-writer is not general and its SoD is cosmetic on the primary path, and "no egress" is bypassed by memory-provider cloud sync and MCP subprocess launch that never touch the tool layer. None of these are hand-waved here; each is either mitigated with a concrete build task and acceptance gate, or marked an honest open risk / kill-criterion.

**Conditions for Go (all mandatory; each has a named acceptance gate above):**
1. **Build** Seam A as a real tool-name allowlist plugin (not the secret-scanner) — gate A.
2. **Re-arm** the deregister sweep on registration events — mid-session `list_changed` test.
3. **Remove** `execute_code`/`terminal`/`process` at all three seams **and** add the OS jail — the code-exec kill-criterion.
4. **Force** builtin local-only memory, **disable** background-review writes, **scope** memory per-tenant — two-tenant no-leak test.
5. **Remove** MCP consumption from Python (route any external MCP through a Solomon proposal).
6. **Build** `generalProposalExecutor` with default-DENY for unknown categories; **remove** the in-process voice commit shortcut so every commit traverses `/api/execution`.
7. **Fix** SoD to compare authenticated principals + add the requester≠approver check to `approveProposal`; **provision two principals** wherever true SoD is required, and **stop claiming SoD** under single-ROOT mode.
8. **Downgrade** `planFabrication` off `executed:true` and **re-route** `planCrm` through the proposal+ledger path.

**Standing constraints that no amount of building removes (state them, don't hide them):** under a single loopback→ROOT identity, separation-of-duties is not a real control (rely on explicit confirmation + evidence-square + ledger + release gate instead); Hermes still writes its own local cache/DB/temp (the guarantee is "no user/customer/external writes," not "zero bytes"); and the generic device spine trusts planner-declared step labels until the effect-model lands, so it is trusted only for the two wired actuators.

Ship the read-only ↔ sole-writer boundary **only after conditions 1–8 verify green.** Until then it is a design with the right shape and the wrong default state — capable, but not yet safe to call read-only or sole-writer.