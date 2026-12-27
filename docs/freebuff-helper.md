# Freebuff helper and brain lane (official APIs)

Freebuff is usable in Kingmaker in two ways: as a **helper tool** the local agent can call to check work or take a harder task, and as an optional **brain lane** for text turns. Both use only the official Freebuff APIs: the paid Developer API, or the ad-funded free API with an `fb-free-` key.

## What is not possible: the free Freebuff app pool

Freebuff's free pool is for its own chat, CLI and Desktop apps, with a person starting and staying in each session. The [Freebuff Terms of Service](https://freebuff.com/terms-of-service) (effective 2026-12-26) forbid calling free inference through scripts, wrappers, integrations or third-party software, and forbid automation that operates the products. Freebuff does not offer the free tier to other programs, and it marks its own CLI traffic.

So Kingmaker does not use a Freebuff session token, the `freebuff` CLI, the Desktop app or the ad-funded window. A session token (a UUID) is refused with a clear message. This is the same line as `docs/OPTIONAL-CLOUD-PROVIDERS.md` and `docs/MODEL-EVIDENCE-OWNERSHIP.md`.

## What is used: the two API lanes

Both lanes are OpenAI-compatible and use the same bounded client. The key prefix picks the lane.

- **Paid Developer API:** base `https://freebuff.com/api/v1/paid` (`chat/completions`; public model list at `/models`). Key from [freebuff.com/account/api](https://freebuff.com/account/api). Any key that does not start with `fb-free-` uses this lane. It spends prepaid USD API credits, separate from plan hours and the free app pool. Default model: `deepseek-v4.1-flash`.
- **Free ad-funded API:** base `https://api.freebuff.page/v1` (from its published quickstart; `chat/completions`; model list at `/models`). Keys start with `fb-free-`. You get one from the waitlist at `https://api.freebuff.page/`: no card, no credits to buy; free usage counts daily plan hours when the invite is granted. Default model: `deepseek/deepseek-v4-flash-fast`.
- On 2026-12-27 the free API address returned HTTP 404 from this VM, so the free lane is wired from the published quickstart but live calls were not tested here.
- Set the key in the environment: `FREEBUFF_API_KEY`. Kingmaker never writes the key to a file, a log, a command line or this repository. Do not paste it into chat.
- Optional model: `FREEBUFF_MODEL=<id>`; `kingmaker helper models` lists the current ids for the lane of your key. Free model ids can contain `/`.
- Privacy: only the text you pass is sent, bounded (question 4000, work 12000, task 4000, context 12000 characters; output capped; one request, no retry). Freebuff's privacy policy applies to what you send; do not send secrets, keys or disallowed private data.

## Commands

```
kingmaker helper status                       is the key set, which model is the default
kingmaker helper models [--table]            model list for the key's lane (JSON default; --table is readable text)
kingmaker helper check --question Q --work W  another model's verdict: pass / fail / unclear + issues
kingmaker helper assist --task T [--context C] help with a harder task or plan
kingmaker helper gate --question Q --work W [--report FILE]  zero-cost advisory check; adds `check` to a JSON report
kingmaker job "TEXT" --check QUESTION [--check-report FILE]    after the job answer, run the gate; never blocks the job
```

`--work -` and `--context -` read piped text from stdin. Output is one JSON object. `check` exits 0; the verdict is in the JSON.

## MCP tool: `kingmaker_helper`

Every MCP client of Kingmaker (and Kingmaker's own tool-calling agent) gets `kingmaker_helper` with `action`: `status`, `models`, `check`, or `assist`. For `check`, pass `question` and `work`; for `assist`, pass `task` and optional `context`; optional `model`.

The result is marked `advisory: true`. It is another model's opinion. It is not proof, it runs no check and it cannot act on the Mac or the CRM. A `fail` verdict is not authority to loop or spend; a caller decides what to do.

## Zero-cost check gate

`kingmaker helper gate` and `kingmaker job --check` run `check` through the zero-cost lanes: the free API key lane when an `fb-free-` key is set, or local Ollama when no key is set. The gate never throws, never blocks the task, never retries and never acts on a `fail`. The result has `ran`, `advisory: true`, `verdict`, `issues`, `suggestions`, `model` and `lane` (or `ran: false` and `error`). With `--report FILE`, it merges a `check` field into that JSON report and keeps the report's other fields.

## Brain lane: `kingmaker brain freebuff`

`kingmaker brain freebuff` (or `SOL_GHOST_BRAIN=freebuff`) sends voice/console text turns to the paid or free API (the key prefix picks the lane) with `FREEBUFF_API_KEY`. It keeps the last 12 messages in memory only ("new conversation" clears them). It has **no tools**: it cannot open apps, read the CRM, approve or change anything, and it says so. The console handles actions through its own session as usual. `kingmaker brain local` switches back.

## Zero-cost fallback: no key needed

When `FREEBUFF_API_KEY` is not set (or is a Freebuff session token), `check` and `assist` use a **local Ollama model** instead. The result has `lane: "local"` and the same fields (`verdict`, `issues`, `suggestions`, `answer`, `advisory: true`). The same happens through the CLI and the `kingmaker_helper` MCP tool.

- **Loopback only:** `127.0.0.1:11434`, `localhost` or `::1`. A non-loopback `OLLAMA_HOST` is ignored, so the lane stays free and local.
- **Model choice:** `KINGMAKER_HELPER_MODEL` if set; else a usable model already loaded in Ollama (no second load on 8 GB); else the ranked local chat model that fits this Mac; else the smallest usable one. Embedding, Jev, router, vision and cloud models are skipped.
- **Bounded:** one request, no retry, no tools, `think: false`, about 60 s/90 s timeout. Text is shortened for the local context (question/task to 1500 characters, work/context to 4000, head and tail kept).
- **Why not OpenCode here:** OpenCode is a coding agent with shell and file tools. The work being checked may be untrusted text, and in OpenCode 1.19.5 its own permission deny rules can be bypassed when it is spawned directly as a child process. So this helper does not auto-approve OpenCode tools on check text. OpenCode stays the free lane for code tasks through `catalog/methods/opencode-code-task.method.md`.
- **No lane at all:** if Ollama is down too, the error names both fixes: set `FREEBUFF_API_KEY`, or start Ollama.
- **Free API errors:** for `fb-free-` keys, 401/403 says the key is refused, 429 says the daily allowance is at its limit (wait or use local Ollama), and 5xx says the free API is unavailable (try later or use local Ollama). No message mentions credits, and no call retries.
- **Missing free model ID:** if the free API answers HTTP 400 or 404 for the chosen model, the helper reads the model list from `/models` once and shows valid IDs in the error. It does not retry the chat call.

## Follow-ups

The remaining work is ranked and mapped in `docs/freebuff-helper-followups.md`.

## Other zero-cost lanes

- Local model lane (default brain): the installed local model does turns, tool calls and Jev checking.
- OpenCode tool: `catalog/methods/opencode-code-task.method.md` (default free model `opencode/big-pickle`), for headless coding tasks when the tool is materialized.

## Check

`node --test test/freebuff-helper.test.mjs` — covers key refusal (missing, UUID session token), fixed endpoints and headers for both lanes, the model id rules, bounded no-retry transport, verdict parsing, the MCP tool, and the brain lane with an injected transport.
