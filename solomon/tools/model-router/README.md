# Solomon Model Router

A local model router for Robbie's coding agents.

- **Who uses it:** Codex (App and CLI), Claude Code, and Solomon's own engines.
- **What it does:** lets them use any model from any provider Robbie has approved, picks a model for each task, and keeps working when one provider (or the ChatGPT plan's weekly limit) runs dry.
- **What it records:** every routing decision, in a hash-chained audit trail.

It is a clean-room remake of [codex-router](https://github.com/duolahypercho/codex-router) (MIT); see [`NOTICE`](NOTICE). It has no dependencies (Node ≥ 22), phones nothing home, and listens on `127.0.0.1` only.

## Setting it up (Robbie, at his own terminal)

Every step that involves a secret or an approval reads the terminal directly. Nothing can be pasted through chat or piped in by an agent.

```sh
alias smr="node $PWD/tools/model-router/bin/smr"   # or: npm run solomon:model-router -- <command>

smr init                         # creates the encrypted vault (OS keychain, or a passphrase you choose)
smr provider approve deepseek    # your tap: shows the host prompts will go to; type the id to approve
smr key set deepseek             # hidden entry; then type the id again to approve that exact key
smr start                        # supervisor + router on 127.0.0.1:4610
smr discover deepseek            # read-only list of the provider's models
smr test-model deepseek/deepseek-chat --live --yes   # live checks; a model is offered only after this passes
smr doctor                       # must show 0 FAIL before anything is connected
smr enable codex                 # then fully quit and reopen Codex
smr enable claude-code           # then run `solomon-claude` (or: --mode settings for every `claude`)
```

Repeat the approve, key and test-model steps for each provider you already pay for. With two or more providers approved, a provider running dry fails over instead of ending the turn.

Rules:
- **No new spend.** Only add providers you already have accounts with.
- **Never paste a key into a chat.** Keys go in only through the hidden prompt.

## Using it

**Codex**
- Pick a model marked **· Solomon** in the normal picker, or **Solomon Auto** to let it choose per task.
- Your native GPT models still work, on your own sign-in. If your plan hits its weekly limit, the turn is served by your best approved provider until the plan resets.
- `codex --profile solomon` works with no OpenAI login at all.
- Long sessions compact on routed models too: the model writes the summary and the router carries it forward.

**Claude Code**
- `solomon-claude` starts Claude Code through the router. Use `/model` to pick a Solomon model, or keep Auto.
- Your normal `claude` command and login are untouched, unless you chose `--mode settings`.

**Solomon engines**
- `smr enable solomon-engines` writes a private env file pointing at the router's Chat Completions endpoint, with `model: "smr/auto"`.

## How a model is chosen

Each request is classified as one of these task kinds:

| Task kind | When |
|---|---|
| quick | a short request with no tools, or a harness's small/fast tier |
| code | tools are offered |
| reason | high reasoning effort |
| long-context | more than about 150k tokens |
| vision | the latest turn has an image |
| compaction | the harness is compacting history |
| hard | the latest instruction mentions architecture, governance, money, credentials, outreach, production, migrations, security, auth changes or legal (`hardSignals` in the policy) |

A hard task goes only to trusted models, frontier first. The router then ranks the models you approved and verified, using [`config/routing-policy.json`](config/routing-policy.json): tag preferences per kind, then subscription and free before metered, then priority. To override the ranking per machine, set your own order per kind in `~/.solomon/model-router/routing-policy.json` under `chains`. A model you pick explicitly is always honored.

**Failover** happens only when a provider runs dry:
- a 402 or an out-of-credit / quota-exhausted body;
- a ChatGPT `usage_limit_reached`;
- a 429 asking you to wait more than 60 s;
- a connection that failed before any byte was sent.

A bad key, an unknown model or a provider outage keeps its real error. Failover makes at most 2 hops within 30 s. A provider that says when it will be back is held until then (capped at 6 h). Manage it with `smr failover status | on | off | reset`.

**Budgets:**
- `smr budget set deepseek --daily-usd 5 --monthly-usd 40` (or `global`) caps spend in the governance stage.
- Cost comes from the provider's own usage report or from a price you set (`smr price set <model> --input X --output Y`). Prices are never guessed; doctor warns if a dollar budget covers an unpriced model.
- `smr usage` shows spend per day.

## Open harness: routine work at $0

The `open-harness` skill (in the skill library) runs routine coding on free or local models through a local open-source harness (OpenCode, Hermes Agent), under the router's governance. What the harness may do on its own and what needs Robbie's tap: [`docs/open-harness/behavior-spec.md`](docs/open-harness/behavior-spec.md).

```sh
smr provider approve llamacpp          # or ollama: a model on this machine, no key, prompts stay here
smr test-model llamacpp/<model> --live --yes
smr policy preset open-harness         # routine → local, then free; hard → trusted frontier
smr task run --harness opencode --repo ~/code/crm --task-file task.md --check "npm test"
smr task show <runId>                  # every turn: model, why, tokens, cost (local = $0)
smr task promote <runId>               # Robbie's tap: the patch becomes a local branch; nothing is pushed
smr bench open-harness --runs opencode,hermes-agent   # 5 routine CRM tasks, hidden checks, measured
```

- **Twin:** every run works on a throwaway copy of the repository (`<SMR_HOME>/twins/<runId>`) with no git remote, no provider key and its own `HOME`.
- **Free tiers and aggregators** (for example a self-hosted FreeLLMAPI) are untrusted: no request reaches them without a batch tap, `smr provider batch <id> --requests N --hours H`, and hard tasks never auto-route to them.
- **Not OS-sandboxed:** the harness runs as your user. See gap G1 in the spec before giving it anything sensitive.

## What is recorded

`smr audit tail` shows two kinds of entry:
- **Routing decisions:** for every request, the intent, evidence, per-model governance verdicts, the recommended model and failover chain with the reason, and a task-scoped authorization.
- **Outcomes:** the model that actually served, every failed attempt, tokens, cost and latency.

It also records approvals, key changes (fingerprints only), key releases to forwarders, harness installs and rollbacks.

Records are hash-chained like Solomon's governed ledger. `smr audit verify` names the exact record where any edit breaks the chain, and the router will not start on a broken chain. Prompts, responses and keys are never recorded.

## Undoing it

```sh
smr rollback --all     # restores ~/.codex/config.toml and Claude settings to the exact pre-install bytes
smr rollback --all --purge   # also deletes the vault and audit trail (asks you to type PURGE)
```

If you edited `config.toml` after installing, rollback removes only the router's blocks and keeps your edits. `--force` restores the snapshot instead and saves your edited file beside it.

## Security model, briefly

- **Keys:** encrypted with AES-256-GCM, each bound to its provider. The data key lives in the OS keychain (macOS Keychain, libsecret, Windows DPAPI) or is wrapped by your passphrase (scrypt).
- **Processes:**
  - the router never holds a key;
  - each provider has its own forwarder process holding only that key, which it receives over IPC;
  - the supervisor holds the vault key and listens on nothing.
- **Approvals:** signed with a key derived from the vault. A changed host, a changed key or a forged approval stops routing to that provider.
- **Forwarders** send only to the provider's allow-listed host and never follow redirects.
- **Traffic to providers** carries no Codex identity headers, no internal key and no caller key.
- **A CI hard gate** (`.github/workflows/model-router-gate.yml`) fails the build if a key appears unencrypted in any file, terminal transcript, process environment or argv.

## Proof

| Command | What it covers |
|---|---|
| `npm run test:model-router` | unit suite |
| `npm run test:model-router-credential-gate` | credential hard gate (also in CI) |
| `SMR_TEST_CODEX_BIN=… npm run test:model-router-harness-e2e` | the real Codex and Claude Code binaries end to end |
| `SMR_TEST_OPENCODE_BIN=… SMR_TEST_HERMES_BIN=… npm run test:model-router-open-harness` | open-harness wiring with the real OpenCode, Hermes Agent and Claude Code binaries against a scripted model (plumbing, not a measurement) |

Measured results: [`docs/remake/sandbox-report.md`](docs/remake/sandbox-report.md). Design: [`docs/remake/architecture.md`](docs/remake/architecture.md). What the original never solved: [`docs/remake/review-gaps.md`](docs/remake/review-gaps.md). Open items: [`docs/remake/signoff.md`](docs/remake/signoff.md).

## Not done yet

- **Status panel:** deferred. It must be a Machine-style surface (see the UI lock in `CLAUDE.md`). Its data is already served at `GET /smr/<cap>/status`.
- **OS service units:** start with `smr start` for now.
- **Keychain backends on real Mac and Windows machines:** implemented, but only the passphrase backend has been exercised so far.
