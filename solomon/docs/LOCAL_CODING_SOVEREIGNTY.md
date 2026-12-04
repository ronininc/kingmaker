# Local Coding Sovereignty

Solomon's deployable coding and refactoring capability does **not** require an
external data center, hosted model, SaaS control plane, vendor account, internet
connection, or provider token. Claude is used only as a **development-time**
implementation agent; it is **not** part of Solomon's required customer runtime.

## Operating modes

Resolved by `CodingProviderRegistry.report()` — `EXTERNAL_OPTIONAL` is never the
default or the only functioning mode.

| Mode | When | Capability |
|---|---|---|
| `LOCAL_FULL` | local model + deterministic toolchain present | full local coding, incl. model-assisted generation |
| `LOCAL_DEGRADED` | no local model, deterministic toolchain present | inspection, deterministic transform, typecheck, test, proof, rollback, operator-authored — full; generative flexibility reduced |
| `OPERATOR_ONLY` | deterministic toolchain unavailable | operator-authored edits still work |
| `EXTERNAL_OPTIONAL` | external lane explicitly enabled (never default/only) | optional, auditable, removable add-on alongside local |
| `CONFIG_HOLD` | local coding toolchain not yet resolvable | truthful hold |
| `BLOCKED` | governance/policy blocks coding | fail closed |

## Core capability without external inference

With all provider tokens unset and outbound access disabled, the following run
on-device (`server/src/runtime/coding/local-coding-runtime.ts`): repository
discovery, symbol indexing, reference search, dependency analysis, structural
search, AST-based deterministic refactoring, schema-derived + template
generation, local typechecking, local tests, runtime replay + behavioral
comparison, patch/diff creation, git rollback, and proof-manifest generation.

## Network boundary

External provider access is **disabled by default**, **explicitly configured**
(`SOLOMON_ENABLE_EXTERNAL_CODING` — a provider token alone never enables it),
**separately permissioned**, **visibly labeled**, **auditable**, **removable**,
and **nonessential**. There is **no hidden fallback** from a failed local
provider to an external one (`hiddenFallbackAllowed: false`; the external adapter
throws when the lane is disabled). No internal domain service calls a hosted
model API directly, and no external model SDK is a core runtime dependency.

## Local model (reaching LOCAL_FULL)

A **customer-owned** model reached over **localhost** (Ollama by default) is the
`LOCAL_NETWORK_MODEL` provider. It is sovereign: `requiresExternalNetwork:false`,
no provider token, endpoint restricted to localhost/private (RFC1918) — a
non-sovereign endpoint is refused. Configure with `SOLOMON_LOCAL_CODING_MODEL`
(e.g. `gemma4:e2b`) and optionally `SOLOMON_LOCAL_CODING_MODEL_URL`
(default `http://localhost:11434`). When configured, the operating mode is
`LOCAL_FULL`. Absence yields `LOCAL_DEGRADED` — never loss of capability.

### Who calls it

Governed code generation (`runGovernedCodeGeneration`) uses this provider as its
**primary** source lane: the model writes `src/index.js` / `index.html`, and that
source then goes through the unchanged validate/run/proof pipeline. When no local
model is configured, the model is unreachable or too slow, or its output fails
that validation, codegen falls back to its built-in template and says so —
`generationProvenance.modelGenerated` is `false`, and the reason names the cause.
The template interpolates the prompt rather than implementing it, so a fallback
result is never described as model-generated. The lane is bounded by
`SOLOMON_CODEGEN_MODEL_TIMEOUT_MS` (default 90000, shared across retries) and
`SOLOMON_CODEGEN_MODEL_ATTEMPTS` (default 2).

## External coding agents on the local model (Aider, OpenCode — Mac setup)

Solomon can drive **Aider** (`aider-chat`) and **OpenCode** (`sst/opencode`) as
extra coding resources for multi-file **edit/repair** work. They run against the
same local Ollama coder as everything else; nothing leaves the Mac. The runner is
`server/src/runtime/coding/external-coding-agent.ts`; the registry providers are
`aider-local` and `opencode-local`.

1. Install the tools (either or both):
   - Aider: `brew install aider`, or `pipx install aider-chat`.
   - OpenCode: `brew install sst/tap/opencode`, or `curl -fsSL https://opencode.ai/install | bash`
     (it installs to `~/.opencode/bin`). OpenCode **v2** is run as `opencode run … --standalone`
     (`buildOpencodeArgv` adds the flag when `opencode --version` is 2 or later; v1 has no such flag). Without it,
     v2's `run` attaches to — or spawns — a background `opencode serve --service` that reparents to launchd,
     escapes the run's process-group kill and outlives the per-run `HOME`: one ~83 MB orphan per run
     (reproduced on an M3 8 GB Mac with opencode 2.0.20).
2. Pull a local coder with a commercial-use licence. On an **8 GB Mac** that is `ollama pull qwen2.5-coder:1.5b`
   (Apache-2.0, ~1 GB) — the 8 GB setup tier, the `desktop:run` pin and the packaged-backend default all use it.
   **`granite-code:3b` is skipped by auto-selection**: Homebrew's `brew services` Ollama (what `install.sh` starts)
   runs `OLLAMA_KV_CACHE_TYPE=q8_0`, and granite-code:3b's key head size (80) is not a multiple of the q8_0 block
   (32), so it cannot load ("K cache type q8_0 with block size 32 does not divide n_embd_head_k=80") and every
   request was an HTTP 500 (`QUANTIZED_KV_CACHE_INCOMPATIBLE_MODELS`; granite-code 8b/20b/34b are unaffected and still
   win on bigger hosts; an explicit `SOLOMON_LOCAL_CODING_MODEL` pin is honoured and now reports Ollama's own error
   text). **`qwen2.5-coder:3b` is refused**: its weights are on Solomon's non-commercial denylist, and the runner
   enforces that list.
3. Opt in: `SOLOMON_EXTERNAL_CODER=auto` (or `aider` / `opencode`). Without it the
   tools are never selected.
4. Check `GET /api/coding/capability`. `externalCodingAgents` shows each tool's
   install state (`AVAILABLE` / `NOT_INSTALLED` / `VERSION_PROBE_FAILED`), version,
   opt-in and whether it is selectable.

Optional: `SOLOMON_EXTERNAL_CODER_MODEL` (overrides the coder model),
`SOLOMON_AIDER_BIN` / `SOLOMON_OPENCODE_BIN` (absolute paths),
`SOLOMON_EXTERNAL_CODER_TIMEOUT_MS` (default 600000).

What the runner enforces:
- **Local model only.** The model and the Ollama URL come from Solomon's local coder
  resolution. A non-loopback URL is refused unless network policy allows it.
- **No secrets in the child.** The child gets an allowlisted env with a private
  `HOME`. No hosted-model keys and no `SOLOMON_*` values reach it.
- **Never the live checkout.** Runs happen only in a scratch dir or a registered
  detached self-build worktree. Symlink escapes and planted `.aider.conf.yml` /
  `opencode.json` files are refused.
- **8 GB contract.** The run holds the coder slot (heavy-job admission). A
  wall-clock timeout kills the tool's whole process group.
- **Honest results.** Success needs exit 0 **and** a real diff. Otherwise the
  request falls back to the local model provider, and the diagnostics say so.
  Every run writes an audit line to `data/audit/external-coding-agents.jsonl`.

**OpenCode is not used with a coder under 7B (D3).** OpenCode drives the model through **tool calls** (its
edit/write tools), so it needs a model that emits real tool calls and a context of **at least ~12k tokens** for its
system prompt plus tool schemas. `qwen2.5-coder:1.5b` writes the tool calls out as plain text instead, and on a real
M3 8 GB Mac the run ended with no diff. So when the coder's tag says it is under 7B, OpenCode is not selectable: the
capability report shows it as `not used` with that reason, the registry keeps the request on the local model
provider, and a direct run is refused before OpenCode is spawned (`CODER_TOO_SMALL_FOR_TOOL`). Aider is unaffected:
its text edit formats work with a small model, and `SOLOMON_EXTERNAL_CODER=auto` already prefers it. To use
OpenCode, point `SOLOMON_EXTERNAL_CODER_MODEL` at a tool-calling coder of 7B+ (bigger hosts). A tag with no size is
not guessed at, and `SOLOMON_OPENCODE_ALLOW_SMALL_CODER=1` lifts the gate for an operator who has measured a small
coder that works.

Codegen repair passes and appforge's `aiderCodegen` seam use these tools when they
are installed (appforge) or opted in (codegen). The proof is
`npm run test:external-coding-agents`, with fake binaries (argv, config, env allowlist, `--standalone` for v2).
The real OpenCode 2.0.20 CLI has been run on an M3 8 GB Mac (that is where the orphan server and the text-only tool
calls were found); no end-to-end real-CLI edit on the 8 GB tier is claimed.

## Git-less patch/rollback

Patch/diff/rollback do **not depend on git**. Git is preferred, but a
filesystem-snapshot fallback (`snapshotRepository` / `snapshotDiff` /
`restoreSnapshot`) provides the same capability with only `fs`. So
`deterministicToolsAvailable` is always true and `OPERATOR_ONLY` is not forced
by git absence. Active backend is reported by `codingPatchBackend()`.

## AST refactor catalogue

Deterministic, AST-located (TypeScript compiler API), no model:
`rename_symbol`, `add_interface_field`, `remove_interface_field`, `add_import`
(idempotent), `add_enum_member`. Extensible.

## Proof

- `npm run solomon:local-coding-sovereignty-proof` — runs with provider tokens
  unset, `SOLOMON_OFFLINE=1`, `SOLOMON_DISABLE_EXTERNAL_PROVIDERS=1`, a temp git
  fixture, and a **network tripwire** (global `fetch` replaced with a throwing
  stub). Demonstrates all ten required steps plus the extended refactors and the
  git-less snapshot rollback, and **fails if any step silently invokes an
  external service** (0 outbound attempts).
- `npm run solomon:local-coding-model-proof` — proves the sovereign local-model
  path: real generation from a localhost model with no token and no external
  internet, reaching `LOCAL_FULL` (adaptive; honest posture if the local server
  is down).
- `npm run test:local-coding-sovereignty` — unit coverage.

## Dependency acceptance gate

Every core coding tool must be provably offline, auditable, and replaceable.

### `typescript` 5.9.3 (compiler API — symbol indexing, references, AST refactor, typecheck)

| Criterion | Answer |
|---|---|
| Fully offline | Yes — pure library, no network |
| Requires account | No |
| Requires license server | No (Apache-2.0) |
| Sends telemetry | No |
| Telemetry disableable | N/A (none) |
| Downloads executable code at runtime | No |
| Supports version pinning | Yes (`package.json` + lockfile) |
| Can be vendored | Yes (`server/node_modules`) |
| Local export format | Yes (source-available library) |
| Solomon operational after removal | Yes → `LOCAL_DEGRADED` (discovery, git patch/diff/rollback, template gen, operator-authored remain) |

**Accepted** for the core runtime.

### `git` (patch, diff, rollback)

| Criterion | Answer |
|---|---|
| Fully offline | Yes — all operations are local-repo |
| Requires account | No |
| Requires license server | No (GPL-2.0) |
| Sends telemetry | No |
| Telemetry disableable | N/A (none) |
| Downloads executable code at runtime | No |
| Supports version pinning | Yes (OS package manager) |
| Can be vendored | Yes (system binary; ubiquitous) |
| Local export format | Yes (diffs/patches are plain text) |
| Solomon operational after removal | Reduced → `deterministicToolsAvailable=false` → `OPERATOR_ONLY`; a filesystem-snapshot patch/rollback fallback is a documented follow-up |

**Accepted** for the core runtime.

### Rejection rule

Any coding tool whose offline operation, auditing, or replaceability cannot be
proven is **rejected** from the core runtime. The external provider lane is such
a case by construction: it is quarantined behind an explicit, disabled-by-default
opt-in and is never required for core operation.

## Known limitations (honest)

- The `LOCAL_NETWORK_MODEL` provider targets an Ollama-compatible `/api/generate`
  endpoint; other local runtimes need a thin adapter of the same shape.
- The external adapter is a fail-closed stub — enabling the lane requires an
  operator-supplied adapter; Solomon core embeds no hosted-model SDK.
- The snapshot diff is coarse (index-based line diff), sufficient for
  patch/rollback; a full LCS diff is a future refinement.
