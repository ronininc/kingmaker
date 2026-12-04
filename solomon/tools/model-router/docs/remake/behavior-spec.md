# Behavior spec: codex-router (the original)

**Source:** https://github.com/duolahypercho/codex-router, MIT License,
"Copyright (c) 2026 codex-router contributors". Studied at commit
`85259b6725ced1c1f0f56325b0c97a7b6660a726` (2026-10-05). It is an independent
community project, not affiliated with OpenAI or Anthropic.

**Method:** clean-room. I read the upstream README, `SECURITY.md`,
`docs/HOW-IT-WORKS.md`, `docs/TROUBLESHOOTING.md`, the CHANGELOG, the registry
JSON under `config/`, and enough of `src/` to pin down behavior (what goes in,
what comes out, which files change, what fails). None of its code is in the
Solomon build. Facts about outside systems (Codex config keys, the Claude Code
gateway environment variables, the Codex catalog schema) were checked against
the real binaries: `@openai/codex` 0.160.1 (`codex debug models --bundled`,
binary strings) and Claude Code 2.1.289.

Plain-language summary: codex-router is a program on your own computer that
pretends to be OpenAI (for Codex) or Anthropic (for Claude Code). When Codex
asks for a model, the router decides which real provider serves it, converts
the request into that provider's format, adds the right API key, and converts
the answer back. Codex never knows the difference.

---

## 1. Local routing architecture

| # | Observed behavior |
|---|---|
| R1 | Codex sends OpenAI **Responses API** traffic (`POST /v1/responses`, SSE stream) to a loopback router. Documented ports: router `:4202` (README table), `:4102` in older docs; LiteLLM gateway `:4200`; Kimi OAuth forwarder `:4201`; API-key forwarder `:4203`. |
| R2 | Every listener binds `127.0.0.1` only. The docs forbid `0.0.0.0`, tunnels, or shared-network exposure. |
| R3 | A **LiteLLM** (Python) adapter layer translates Responses → each provider's native protocol: OpenAI-compatible Chat Completions or Anthropic Messages. Streaming and tool-call shapes are preserved both ways. |
| R4 | The router dispatches by model id. A namespaced id (`provider/model`) goes to the external route. A native GPT id goes to the ChatGPT Codex backend with only allow-listed Codex headers. A known id whose provider is hidden returns a local `provider_not_enabled` error and is never sent with Codex auth. |
| R5 | Caller authentication happens **before** the router reads a model request: a random "caller capability" is embedded in the URL path (`/_codex-router/<capability>/v1`) because Codex can't attach a custom header to the built-in provider. Model routes require JSON, reject browser `Origin` headers, and never send CORS headers. |
| R6 | Internal hops use a separate random service key. The final forwarder **throws that key away** and attaches exactly one provider credential for the selected provider. External requests never carry ChatGPT account ids, Codex installation ids, or the caller's `Authorization`. |
| R7 | Limits: 64 MiB encoded / 256 MiB decoded body, 64 concurrent inference requests, 8 MiB buffered upstream error body. Each one can be overridden by env var. |
| R8 | Claude Code target: a `claude-router` launcher starts `claude` with `ANTHROPIC_BASE_URL` (loopback, with capability), `ANTHROPIC_AUTH_TOKEN` (the caller capability), `CLAUDE_CODE_ENABLE_GATEWAY_MODEL_DISCOVERY=1`, `CLAUDE_CODE_DISABLE_UNKNOWN_MODEL_WINDOW_ENFORCEMENT=1`, `CLAUDE_CODE_ATTRIBUTION_HEADER=0`, `ENABLE_TOOL_SEARCH=false`. It clears Bedrock/Vertex/Foundry switches and points the subagent/default-tier model variables at a served model. It does **not** edit `~/.claude/settings.json` or touch the Claude login. Inbound Anthropic Messages are converted to the router's canonical Responses path. |

## 2. Config injection (Codex)

| # | Observed behavior |
|---|---|
| C1 | Adds one marked root block to `~/.codex/config.toml`: `# BEGIN codex-router-managed` … `# END codex-router-managed`, containing `openai_base_url = "http://127.0.0.1:4202/_codex-router/<capability>/v1"` and `model_catalog_json = "<abs path>/merged-models.json"`. Both keys exist in the Codex 0.160.1 binary. |
| C2 | Adds a second, inert block: `[model_providers.codex-router]` with `name`, `base_url` (same loopback URL), `wire_api = "responses"`. |
| C3 | Keeps the built-in `openai` provider, native GPT models, ChatGPT sign-in, `model`, reasoning settings, profiles, MCP settings, and project trust. It changes `model_provider` only on an explicit opt-in toggle, and records the previous value so it can be restored. |
| C4 | Refuses to overwrite an unmarked, user-owned `openai_base_url` or `model_catalog_json`. |
| C5 | Before the first change it creates `~/.codex/config.toml.pre-codex-router`, rewrites the file atomically, and limits it to the current user. `diff -u` against the backup shows the scoped change. |
| C6 | The merged catalog is the native Codex catalog (from `codex debug models [--bundled]`) plus registry models. Each registry model is cloned from a current native entry so it matches the schema, with picker fields replaced (`slug`, `display_name`, `description`, `priority`, `visibility`, `context_window`, modalities, reasoning levels). The cloned "based on GPT-5" identity line is rewritten. Codex reads `model_catalog_json` only at startup, so a change needs a full quit and reopen. |
| C7 | Rollback: `model-router codex rollback` (source revision) plus `uninstall`, which removes the managed blocks and the service. Installs and updates keep a rollback ref, and a failed install restores the previous revision. |

## 3. Credential isolation

| # | Observed behavior |
|---|---|
| K1 | Keys are entered only through a **hidden terminal prompt**: `/dev/tty` with `stty -echo` on POSIX, `Read-Host -AsSecureString` via `-EncodedCommand` on Windows. On interrupt it restores the terminal state. Afterwards it reports the number of characters received, and asks before saving a value that looks like the same key pasted twice. |
| K2 | Each provider's key lives in its own file (`<provider>-api-key.secret`), mode `600`. On Windows the ACL is reduced to the current user SID. **Plaintext on disk.** Upstream's own roadmap says: "This is file protection, not an encrypted credential database." |
| K3 | Keys can also come from process env vars or legacy macOS Keychain entries (migration only). Installers never copy key env vars into launchd/systemd/Task Scheduler definitions. |
| K4 | No credential is written to the registry, catalog, Codex config, generated LiteLLM config (env references only), logs, or health responses. Doctor and status report **presence**, never values. Support bundles exclude logs by default. |
| K5 | The caller capability in Codex's config is local-only and rotatable (`caller-key rotate`). Rotation is transactional: after a restart the new key must return a model list and the old key must return exactly `401`. |
| K6 | API base-URL overrides are trusted-user config. A malicious override can send a credential elsewhere. GitHub Copilot's inference host is allow-listed to HTTPS GitHub hosts. |

## 4. Provider registry

| # | Observed behavior |
|---|---|
| P1 | `config/<provider>/*.json` is a split registry. Provider records have `id`, `displayName`, `kind`, `protocol` (`anthropic` or OpenAI-compatible), `ownedBy`, `baseUrl`, `baseUrlEnv`, and `credential{environment[], file, keychainServices[], prompt}`. OAuth providers reuse the official CLI's session (for example, Kimi). |
| P2 | Model records have `slug` (`provider/model`), `gatewayModel`, `upstreamModel`, `provider`, `listed`, `displayName`, `description`, `priority`, `defaultEffort`, `reasoningLevels[]`, `contextWindow`, `autoCompact`, `inputModalities[]`, `requestProfile`, and `compHash`. |
| P3 | `enabled-providers.json` (local policy) controls picker visibility and dispatcher access, and is read on every request. A provider appears in a picker only if it is enabled **and** has a stored credential or valid OAuth session. |
| P4 | Discovery (`discover-models`) is read-only and never edits the registry. New models stay `listed:false` until verified. |

## 5. Verification

| # | Observed behavior |
|---|---|
| V1 | `doctor` (per target: codex, claude, gemini, cursor) prints `PASS`/`WARN`/`FAIL` rows for each layer: service, ports, caller key, credentials (presence), catalog, managed config block, provider readiness, failover tier, retained-results store. `doctor --fix` regenerates config and service. A `FAIL` must be resolved before use. |
| V2 | `test-model <slug> --live --yes` runs live checks through the installed router: basic response (marker echo), streaming, tool calling, stateless tool result, and compaction. Both flags are required because it spends quota. |
| V3 | The `--no-provider --no-discovery` install is idle: zero credential reads, and traffic gets a local `503 router_idle_no_provider`. |

## 6. Failover ("keep working when a provider runs out")

| # | Observed behavior |
|---|---|
| F1 | On by default. `failover off` is remembered permanently. |
| F2 | Only narrow failures swap the model: exhausted balance or plan (`402`, or an "out of usage" body), `429` with `Retry-After` > 60 s, or a forwarder transport failure **before any byte was relayed**. A rejected key, unknown model, malformed request, or generic 5xx keeps its error so the real fault stays visible. |
| F3 | Candidates: other enabled, credentialed models, excluding the failing provider. They must fit the conversation's context window, have image support when the turn has images, not be in cooldown, and not be marked `failoverCandidate:false`. Ordering is free tier first, then the picker's priority order. Local (keyless) models are never chosen automatically. An explicit `failover chain a,b` overrides the ordering. |
| F4 | At most 2 hops and a 30 s total budget. A provider's own reset time (`Retry-After`, or a "reset at …" sentence in the body) is believed, capped at 6 h. `failover reset` clears the holds. |
| F5 | Swaps are logged in `router.log` and the usage graphs, and are **never** written into the transcript. The signed-in ChatGPT plan is not a fallback tier. |

## 7. What the original does poorly or not at all

See `review-gaps.md`. In short: no per-task model selection, no cost or budget governance, no tamper-evident audit of routing decisions, plaintext key files, setup that is manual per provider, no approval step before a new provider receives prompts, and a native-plan quota that is not covered by failover.
