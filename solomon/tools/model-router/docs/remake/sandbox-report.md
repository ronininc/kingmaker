# Sandbox report: measured, not simulated

**Host:** the build container (Linux, Node 22.22.0, Python 3.11).

**Harness binaries:** the real Codex CLI 0.160.1 (`npm i @openai/codex@0.160.1`) and the real Claude Code 2.1.289.

**Providers:** loopback mock servers, one OpenAI-compatible (`alpha`) and one Anthropic-protocol (`beta`). Each one rejects any request that does not carry exactly its own key. No real provider was called, because this container holds none of Robbie's keys. That is the remaining live step for his machine; see `signoff.md`.

## Suites (each command was run, and its output was read)

| Command | Result | What it proves |
|---|---|---|
| `npm run test:model-router` | **23/23 pass** | Audit chain construction plus tamper detection. Vault encryption, provider binding, and wrong-passphrase refusal. Signed approvals. Registry validation. Failover rules (402, Codex `usage_limit_reached`, 429 thresholds; 401/404/500 do *not* fail over). Classifier. The six-stage decision. Translation of Codex custom/namespaced tools both ways. Codex compaction trigger and envelope round trip. Codex config and catalog rendering. Claude launcher env. At-rest scanner. |
| `npm run test:model-router-credential-gate` | **13/13 pass** | Sentinel keys entered through the real hidden prompt on a pseudo-terminal are never echoed. A key piped on stdin is refused. Each provider receives only its own key: no internal key, caller key, Codex identity header, or other provider's key. Failover plus a hold on a provider running dry. Revoked provider → 403. Forged approval → the supervisor refuses the key, and 0 requests reach the provider. Every `route.decision` has a `route.outcome`. A planted canary is detected, then a 0-hit scan of every file, transcript, `/proc/<pid>/environ` and `cmdline`. Byte-exact rollback of `config.toml` and Claude `settings.json`, including file mode. |
| `SMR_TEST_CODEX_BIN=… npm run test:model-router-harness-e2e` | **15/15 pass, 0 skipped** | With real Codex: explicit routed model; `smr/auto`; tool loop (model → `exec_command` → output → model); native `gpt-5.5` relayed with its own auth; native **weekly-limit 429 → served by an approved provider on the same turn, and the next turn skips the held plan**; **a long session compacting on a 9k-window routed model and continuing from the summary**; `codex --profile solomon` with no OpenAI login. With real Claude Code: launcher Auto; an OpenAI-compatible model behind the Anthropic protocol; a Bash tool loop on both provider protocols; settings mode routing plain `claude` with exact rollback. Doctor 18 pass / 0 fail. Codex config sha256 identical after rollback. |

## Live verification (`smr test-model … --live --yes`, through the running router)

```
Live checks for alpha/m-chat through the router (Codex Responses and Claude Messages paths)…
  PASS  responses.basic        140ms  SMRC3356E99
  PASS  responses.streaming    16ms  11 events
  PASS  responses.toolCall     14ms  smr_probe({"value":"SMRB9DB41D8"})
  PASS  responses.toolResult   11ms  SMR785D4E65
  PASS  messages.basic         11ms  SMRE9D41D12
  PASS  messages.streaming     14ms  9 events
  PASS  messages.toolCall      8ms  smr_probe({"value":"SMRE07A4ACB"})
  PASS  messages.toolResult    8ms  SMRCBBB8F98
alpha/m-chat verified and listed.
```

The first call includes starting the forwarder process. These latencies are mock-provider round trips. They measure the router's own path, not any real model's speed.

## Doctor (`smr doctor --deep`, full install with Codex and Claude Code connected)

```
PASS  runtime                node 22.22.0 on linux
PASS  state                  <sandbox>/home/.solomon/model-router is 0700, all files owner-only
PASS  registry               11 providers, 7 models known
PASS  audit                  hash chain intact (45 records)
PASS  vault                  AES-256-GCM vault, data key wrapped by the operator's passphrase (scrypt); 2 credential(s) stored
PASS  at-rest                no credential (exact values in 5 encodings, and key shapes) in 15 files
PASS  approvals              alpha → 127.0.0.1: approved, key matches, in audit chain, signature valid
PASS  approvals              beta → 127.0.0.1: approved, key matches, in audit chain, signature valid
PASS  service                supervisor 17640 + router 17647 on 127.0.0.1:37465; caller key required (401 without), browser origins refused (403)
PASS  service                not reachable from any non-loopback interface
PASS  models                 2 usable: alpha/m-chat, beta/m-claude
PASS  failover               2 independent providers can serve (alpha, beta); quota run-out on one fails over
PASS  egress                 outbound only to approved provider hosts via forwarders (alpha=127.0.0.1 (loopback http), beta=127.0.0.1 (loopback http)) and, for Codex's own models, its own backend; no telemetry
PASS  harness:codex          managed blocks present in <sandbox>/home/.codex/config.toml
PASS  harness:codex          openai_base_url points at this router (capability redacted)
PASS  harness:codex          no-login profile <sandbox>/home/.codex/solomon.config.toml (codex --profile solomon)
PASS  harness:codex          catalog lists smr/auto + 2 routed models beside 11 native
PASS  rollback:codex         pre-install snapshot <sandbox>/home/.codex/config.toml.pre-solomon-router (sha256 63c1b0ae4178…)
PASS  harness:claude-code    claude 2.1.289 (Claude Code)
PASS  harness:claude-code    launcher <sandbox>/home/.local/bin/solomon-claude
INFO  harness:solomon-engines not enabled

20 pass, 0 warn, 0 fail
```

## Rollback (`smr rollback --all`)

```
codex: restored to the exact pre-install bytes
claude-code: restored to the exact pre-install bytes
config.toml sha256 before install: 63c1b0ae417816a68021c533a502dff0b9ef34d15d95639acc3d21d96dc56584
config.toml sha256 after rollback:  63c1b0ae417816a68021c533a502dff0b9ef34d15d95639acc3d21d96dc56584 (identical)
```

## Audit trail sample (`smr audit tail`)

```
#44 decision ROUTE reason: beta/m-claude [alpha/m-chat] — best approved fit for a reason task (tags coding/frontier, metered, context 200000)
#45 outcome beta/m-claude status 200 tokens 150+9 cost unpriced hops 0
```

## Overhead (N = 200 sequential requests, same mock provider)

| Path | p50 | p95 | mean |
|---|---|---|---|
| Direct to provider (no router) | 1.03 ms | 2.48 ms | 1.33 ms |
| Through router, Chat Completions | 5.71 ms | 7.78 ms | 5.91 ms |
| Through router, Responses streaming (translated) | 5.80 ms | 7.60 ms | 5.91 ms |

The router adds **about 4.7 ms at p50**. That covers the capability check, the governed decision, two hash-chained audit appends, translation, and the forwarder hop.

**Memory** (RSS after about 600 requests): supervisor 54.9 MB, router 104.5 MB, forwarder 90.9 MB.

**Audit size:** 1,361 bytes per record on average, so about 2.7 KB per request.

## Behaviors found by the sandbox and fixed before sign-off

1. **WebSocket hang.** Codex 0.160.1 opens a Responses WebSocket on the built-in provider first. With no upgrade handler, each attempt hung for 15 s. The router now answers `426` immediately, and Codex logs "falling back to HTTP" and proceeds.
2. **Profile location.** Codex 0.160.1 rejects `[profiles.*]` inside `config.toml`. The no-login profile now lives in `~/.codex/solomon.config.toml`, as Codex requires.
3. **`smr start` did not return.** The CLI was kept alive by the passphrase pipe. The pipe is now destroyed once the supervisor reports ready.
4. **Duplicate scanner findings.** The at-rest scanner reported one finding per encoding. It now reports one per file.
5. **Compaction failed the turn.** Codex 0.160.1 compacts with a `compaction_trigger` item and requires exactly one `compaction` output item; the first router build answered with a plain message, so Codex aborted ("remote compaction v2 expected exactly one compaction output item"). The router now produces a router-owned compaction item and expands it on later turns (real Codex resumes the session from the summary).
6. **Verification exit code.** A Codex catalog refresh failing after a successful `smr test-model` exited non-zero. The adapter now remembers the Codex binary it was enabled with, and a refresh failure is a warning, not a failed verification.
