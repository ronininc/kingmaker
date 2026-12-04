# Open-harness behavior spec

What a $0 harness (OpenCode, Hermes Agent) may do on its own under Solomon's
governance, and what needs Robbie's tap. Written before the wiring, kept in
step with it. The skill text itself lives in the skill library
(`open-harness/SKILL.md`); its Operating Rules are not restated or reworded
here. This file says how the router and `smr task` carry them out.

Plain-language summary: the free harness works on a throwaway copy of the
code, talks only to the router, and the router decides which model answers
each turn. Routine turns go to a model that costs nothing. Anything about
money, credentials, outreach, production or architecture goes to Claude or
Codex. The harness can read, write drafts and run tests inside the copy. It
cannot push, send, deploy or spend. Getting its work into a real repository
is a separate step only Robbie can approve.

---

## 1. What the harness may do unsupervised

Inside a digital twin started by `smr task run`, with no tap:

| # | Allowed | Where it is enforced |
|---|---|---|
| U1 | Read any file in the twin. | Twin = clone of the repository's committed state (or a copy of a plain folder). |
| U2 | Draft: create and edit files in the twin (code, tests, docs). | The twin's own git branch `solomon/<runId>`. The runner never writes to the real repository; the harness's tools are pointed at the twin (see G1 for what is and is not OS-enforced). |
| U3 | Test: run the project's tests, linters and build in the twin. | Harness shell tool, cwd = twin, HOME = twin's own home. |
| U4 | Ask the router for models. Routine classes go to local and free models first (`smr policy preset open-harness`). | Router: classify → govern → decide, per request. |
| U5 | Finish with a report: patch, check result, turns, models, tokens, cost. | `<SMR_HOME>/runs/<runId>.json`, mode 600; `harness.task` in the audit chain. |

## 2. What needs Robbie's tap

| # | Action | The tap | Notes |
|---|---|---|---|
| T1 | Enable a provider or store its key. | `smr provider approve <id>`, `smr key set <id>`: typed at his terminal, key via hidden prompt only. | Unchanged from the router build. |
| T2 | Send any request to an untrusted provider (a free tier or an aggregator such as FreeLLMAPI). | `smr provider batch <id> --requests N --hours H`: a signed grant for at most N requests before an expiry. | The router counts each request under the grant; when it runs out or expires, requests are refused (`batch_exhausted`, `batch_expired`). The supervisor will not start that provider's forwarder without a valid grant. |
| T3 | Change a provider's billing or trust. | `smr provider set <id> --billing … --trust …` | An aggregator can never be marked trusted. |
| T4 | Move a run's work into a real repository. | `smr task promote <runId>`: type `PROMOTE`. | Only for a run whose hidden check passed and whose saved patch still matches its hash. Creates a **local branch** `solomon/<runId>`; no working-tree change, no merge, no push. |
| T5 | Write to production, send (email, SMS, messages, outreach), or spend (payments, paid sign-ups). | Not available from a twin at all. | The twin has no git remote and no credentials; OpenCode's shell denies network, publish and deploy commands; the router never holds a key the harness can see. A human does these after review. |

Hard work is routed, not refused: a task that mentions money, credentials,
outreach, production or architecture still runs in a twin, but its turns go
to a frontier model (Claude or Codex) on a trusted provider, and its result
is still only a patch that needs T4.

## 3. Routing policy

| Class | Trigger | Default policy | `open-harness` preset |
|---|---|---|---|
| quick | short request, no tools; or the harness's small/fast tier | fast, cheap | local → free → subscription → metered; local models allowed |
| code | tools offered (an agent turn) | coding, frontier, balanced | local → free → subscription → metered; local models allowed |
| compaction | the harness asked to compact | fast, long-context | local first |
| hard | latest instruction matches a `hardSignals` pattern | frontier, reasoning; trusted only | frontier tag required; trusted only; subscription → metered |
| reason, long-context, vision | effort, size, images | unchanged | unchanged |

`hardSignals` (in `config/routing-policy.json`) cover: architecture,
governance, credentials / secrets / API keys / passwords / private keys,
payments / invoices / refunds / payouts / payroll / card charges, outreach /
cold email / campaigns / newsletters / sending email, SMS or messages,
deploy / release / publish / push to production, production data, database or
schema migrations, security review / fix / audit, authentication /
authorization / permission changes, legal / contract / compliance / TCPA.

Only the latest instruction a person wrote is matched. Tool results and
harness-injected context (Claude Code `<system-reminder>` blocks, its
system-role agent listing, Codex environment blocks) are not.

An explicitly named model is still honored (operator's authority), within
its approval, key, batch tap and budget.

## 4. The digital twin

| # | Property |
|---|---|
| W1 | `<SMR_HOME>/twins/<runId>/work`: `git clone --no-hardlinks` of the repository's committed state; the operator's uncommitted edits are not copied. A folder inside a bigger repository, or a plain folder, is copied without `node_modules`, `.git`, build and coverage folders. |
| W2 | The clone's `origin` is removed; the run refuses to start if any remote is left. |
| W3 | Environment: `PATH`, the twin's own `HOME` and `TMPDIR`, locale, `NO_PROXY` for loopback, and the host's proxy and CA settings. No provider key, cloud switch or token from the operator's shell reaches the harness. Each harness's config, cache and session data live under the twin's `HOME`, so nothing carries over from one run to the next. Harness and check output is masked for credential shapes before it is written to a report. |
| W4 | OpenCode: inline config (`OPENCODE_CONFIG_CONTENT`), project config ignored, only the `solomon` provider enabled, pointing at the router; web fetch, web search, questions, skills and directories outside the twin denied; shell commands that reach the network, push, publish or deploy denied; no auto-update, no sharing, no model-catalog download. |
| W5 | Hermes Agent: a per-run `HERMES_HOME` whose config names only the router; toolsets limited to `file,terminal,todo`; shared metrics answered "no". |
| W6 | Claude Code (baseline): router base URL, `Read,Edit,Write,Glob,Grep,Bash,TodoWrite` allowed, `WebFetch`, `WebSearch` and the same shell deny list refused, telemetry and non-essential traffic off. |
| W7 | Hidden checks are laid over a scratch clone of the result after the harness exits. The harness never sees them, and they never enter the promoted branch. |

## 5. What is logged

Every request the harness makes carries `x-smr-run: <runId>`. For each one the
audit chain holds a `route.decision` (task class, the signals that set it,
every candidate's governance verdict, the chosen model, the reason in words,
the authorization including any batch grant) and a `route.outcome` (serving
model, billing, trust, tokens, cost with its source: `local-model`,
`free-tier`, `provider-reported`, `operator-price` or `unpriced`). The run
adds `harness.task_started`, `harness.task` (result, check, totals) and, after
a tap, `harness.promoted`. A benchmark adds `bench.completed`.
`smr task show <runId>` prints the trail; `smr audit verify` checks the chain.

## 6. Known gaps

| # | Gap | Today | Next |
|---|---|---|---|
| G1 | The twin is not an OS sandbox. The harness runs as the operator's user, so its shell can reach any path that user can and the network. | Tools pointed at the twin (OpenCode also denies directories outside it), a shell deny list for network, push, publish and deploy commands (OpenCode), restricted toolsets (Hermes), no keys and no git remote in the twin, nothing shared between runs. | Run the runner under a separate OS user or a container that mounts only the twin and reaches only the router. Tested: blocking egress by proxy stalls OpenCode's own start-up (it installs `@opencode-ai/plugin` from npm on first start), so a locked-down container needs that package baked in. |
| G2 | Hermes one-shot mode (`-z`) bypasses its own command approvals. | The twin is the only wall for Hermes. | Prefer OpenCode for anything that runs shell commands until Hermes exposes a deny list for one-shot runs. |
| G3 | Prompts sent to an untrusted provider are visible to it and to whatever it relays to. | Per-batch tap; hard work never auto-routes there. | — |
| G4 | No measured success rates yet. | `smr bench open-harness` and its hidden checks are built and pass end to end with a scripted model. This build's sandbox cannot download model weights (huggingface.co, ollama.com and registry.ollama.ai are blocked by its network policy), so no real model was measured here. | Run the bench on Robbie's machine against his local or free-tier model and a Claude Code baseline. |
