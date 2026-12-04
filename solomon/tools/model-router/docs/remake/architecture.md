# Solomon Model Router — architecture

The Solomon Model Router is a local, zero-dependency Node program in `tools/model-router/`. Coding agents (Codex, Claude Code, Solomon's own engines) send model requests to it. It decides which approved provider serves each one, under the governed chain. Provider keys stay encrypted, and each key is held only by that provider's own process.

## Processes

```
             Codex (Responses)    Claude Code (Messages)    Solomon engines (Chat)
                     │                     │                         │
                     └──── http://127.0.0.1:4610/smr/<caller-capability>/v1/… ────┘
                                           │
   ┌───────────────────────────────────────▼───────────────────────────────────┐
   │ router (router-server.mjs)          holds NO provider credential           │
   │  caller capability check · browser-origin refusal · body limits            │
   │  translate → IR (inbound.mjs) · governed decision (decide.mjs)             │
   │  audit: route.decision ─ must succeed or the request is refused            │
   │  run chain: IR → provider protocol (outbound.mjs) → forwarder              │
   │  failover on running dry (failover.mjs) · relay + re-encode (encode.mjs)   │
   │  audit: route.outcome (served model, attempts, tokens, cost, latency)      │
   │  native relay: Codex's own GPT models → its own backend (its own auth)     │
   └───────────────▲───────────────────────────────┬───────────────────────────┘
          IPC: "forwarder for X?"                  │ http://127.0.0.1:<eph>/… + internal key
   ┌───────────────┴──────────────────┐   ┌────────▼──────────────┐ ┌─────────────────────┐
   │ supervisor (supervisor.mjs)       │──▶│ forwarder: provider A │ │ forwarder: provider B│
   │  vault key in memory, no listener │   │  key A only (via IPC) │ │  key B only          │
   │  checks the signed approval, host │   │  drops internal key,  │ │  allow-listed host,  │
   │  and key fingerprint before every │   │  adds key A, refuses  │ │  no redirects,       │
   │  release; audit credential.released│  │  redirects, idles out │ │  idles out           │
   └───────────────────────────────────┘   └────────┬──────────────┘ └──────────┬──────────┘
                                                    ▼                           ▼
                                             provider A host              provider B host
```

- **Separation:** a compromise of the router process gets no key. A compromise of one forwarder gets one key. The vault key is held only by the supervisor, which listens on nothing.
- **Footprint on the 8 GB host** (measured RSS after about 600 requests): supervisor 55 MB, router 105 MB, one forwarder 91 MB. Forwarders start on first use and exit after 15 idle minutes (`SMR_FORWARDER_IDLE_MS`), so an idle install is the supervisor and the router (about 160 MB).
- **Listeners:** all are `127.0.0.1`. The doctor proves the port is closed on every non-loopback interface.

## The governed chain, per request

The stage names and hash construction mirror `server/src/runtime/sovereign-execution-chain.ts` and `server/src/utils/hashing.ts` (`chainedHash(prev, payload) = sha256(prev + "|" + canonicalJson(payload))`, genesis 64 zeros).

| Stage | What is recorded | Where |
|---|---|---|
| INTENT | Harness; requested model; mode (`auto`, `explicit`, `alias`, `native`, `verification`); task class; the signals that set it; estimated tokens; needs (images, tools) | `classify.mjs` |
| EVIDENCE | Approved providers; keys present (fingerprints only); cooldowns; candidate models (verified?, context window, modalities, billing, priced?) | `decide.mjs` |
| GOVERNANCE | Per-candidate verdict and reasons (`provider_not_approved`, `credential_changed_since_approval`, `approval_not_in_audit_chain`, `model_unverified`, `budget_exceeded`, `cooldown`, `no_image_input`, `no_tool_support`, `context_window_too_small`, `egress_not_allowlisted`) | `decide.mjs`, `governance.mjs` |
| RECOMMENDATION (Decision) | Primary model, ordered failover chain, and the reason in words | `decide.mjs` |
| AUTHORIZATION | Task-scoped grant: `authId`, `taskId`, scope (exact providers and models in the chain), basis (the audit hash of each standing approval), 30-minute expiry | `decide.mjs` |
| AUDIT | `route.decision` (all five stages plus stage hashes), then `route.outcome` (EXECUTION: served by, attempts, failover hops, tokens, cost and its source, latency), both in the hash chain | `audit.mjs` |

**Fail closed:**
- If the decision record cannot be written, the request is refused with `503 smr_audit_unavailable`.
- If the chain is broken, the router will not start.

**Authorization model:**
- **Robbie approves** each new provider (`smr provider approve`) and each new key (`smr key set`). Both are typed at a real terminal and both are written to the audit chain.
- **Routing within approved providers needs no further approval.** Each request gets a task-scoped authorization derived from those standing grants.

## State (`~/.solomon/model-router`, directory 0700, every file 0600)

| File | Contents |
|---|---|
| `vault.json` | AES-256-GCM ciphertext per provider (AAD = vault id + provider id), keyed fingerprints, and the data-key wrap (passphrase backend) or nothing (keychain backends) |
| `approvals.json` | Signed standing approvals: provider, host, key fingerprint, audit hash, HMAC |
| `audit.jsonl` | Hash-chained audit trail |
| `caller-capability` | Loopback caller key. It is not a provider credential; rotate it with `smr caller-key rotate` |
| `providers.local.json`, `models.discovered.json`, `models.verified.json` | Operator registry additions, discovery results, live verification results |
| `routing-policy.json` (optional), `budgets.json`, `usage.json`, `cooldowns.json`, `settings.json` | Policy and governance state |
| `harness/` | Codex catalog, harness install state (pre-install hashes and modes), Solomon engines env file |
| `runtime.json`, `smr.pid`, `router.log` | Process state and the redacted operational log |

## Translation

The canonical turn (IR) is: system text, user/assistant messages made of text, image, tool_call and tool_result parts, flat tools, tool choice, limits, and reasoning effort.

**Inbound:**
- Responses (Codex): `function`, `custom` and `namespace` tools. Hosted tools are dropped and the drop is recorded.
- Messages (Claude Code): `thinking` blocks are dropped when translating.
- Chat.

**Outbound:**
- OpenAI Chat Completions.
- Anthropic Messages.
- Messages → Anthropic is a **byte pass-through** with only `model` rewritten. Claude Code's thinking signatures and beta flags survive, and usage is metered from a tee of the stream.

**Compaction:** a Codex `compaction_trigger` on a routed model becomes a summarization request. The routed model's summary is returned as one router-owned `{type:"compaction"}` item (`translate/compaction.mjs`) and expanded into a labelled summary message on later turns.

Codex's freeform `apply_patch` is offered to other models as `{input: string}` and returned as a `custom_tool_call`. Namespaced tools become `namespace__tool` and come back as `{name, namespace}`. Interrupted histories get missing tool results filled and orphan results kept as text.

## Harness plugin interface (`src/harness/index.mjs`)

Each adapter implements `detect`, `plan`, `enable`, `refresh`, `disable`, `rollback` and `doctor`, and uses its harness's own configuration mechanism.

- **codex**
  - A marked root block (`openai_base_url`, `model_catalog_json`) at the top of `~/.codex/config.toml`, plus an inert `[model_providers.solomon-router]` table.
  - `~/.codex/solomon.config.toml`, the Codex 0.160+ profile-file format, for use with no OpenAI login.
  - The catalog is the native catalog (the account cache, or `codex debug models --bundled`) plus routed entries cloned from a native entry, with the identity line rewritten and `tool_search` turned off.
  - The WebSocket upgrade is answered with 426, so Codex falls back to HTTP streaming at once.
- **claude-code**
  - Launcher mode (default): a `solomon-claude` command sets the gateway environment for that process only.
  - Settings mode: the same variables are written into `~/.claude/settings.json` `env`.
  - Routed IDs use the `smr-anthropic/` prefix because Claude Code 2.1.289's gateway discovery keeps only IDs matching `/(claude|anthropic)/i` (read from the binary).
- **solomon-engines**
  - A private env file with the Chat Completions base URL and `smr/auto`.

**Rollback:**
- `enable` snapshots the pre-install bytes, sha256 and file mode once.
- `smr rollback` restores them exactly, verified by hash.
- If the operator edited the file since install, rollback removes only the router's parts and says so; `--force` restores the snapshot and saves their edits beside it.

## Interfaces with the rest of Solomon

- **Ledger:** the audit format is compatible with Solomon's ledger hashing, so `route.decision` and `route.outcome` records can be imported into the governed ledger without re-hashing.
- **Machine evidence board:** the board is the operator's UI (`CLAUDE.md` UI lock). The router ships CLI-first and exposes `GET /smr/<cap>/status` (providers, holds, usable models, session usage, last served). A future panel must be a Machine-style surface built from `app/src/machine/*`; no new board is built here.
- **Solomon engines** can route through `smr/auto` over Chat Completions (the `solomon-engines` harness).
