# Battery Packs — the major AI platforms as Kingmaker power sources

Owner order (2026-11-05): *"plug you and Grok into the bottom of my king maker
as batteries"* — extended the same call to plugins for **all** the major AI
platforms. Built in `lib/battery-packs.mjs`, tested in
`test/battery-packs.test.mjs`.

## What a battery pack is (and is not)

- A pack is a **metered API adapter**: one completion in, one completion out,
  usage taken from the provider's own response and fed to `lib/token-meter.mjs`.
- It is **not a brain**. The brains (`claude-brain`, `chatgpt-brain`,
  `grok-brain`) converse through the owner's signed-in CLIs and strip API keys
  on purpose. Packs are the deliberate opposite: API power the **router** can
  spend, with no conversation, no tools, and **no execution authority** — a
  draw returns untrusted output for Kingmaker to judge, under the same
  doctrine as the cloud spine.
- Governance stays Kingmaker's: a pack **refuses without a key**, refuses
  **off-allowlist** when given an egress policy (`lib/egress-guard.mjs`), and
  writes an **audit intent row before dispatch** when given a sink (a failed
  audit write stops the call — the cloud spine's rule). Audit rows carry
  hashes and metadata only: never the key, never prompt content.
- Keys follow per-task vault discipline: read from the caller's environment
  **at call time**, never persisted, logged, or returned. The rack's
  `status()` is a fuel gauge — pack id, provider, host, default model, the
  key's env **name**, and whether fuel is present.

## The rack

| Pack id | Platform | API host | Auth (env name → header) | Default model | What Kingmaker can call |
|---|---|---|---|---|---|
| `claude-api` | Claude — Anthropic API | `api.anthropic.com` | `ANTHROPIC_API_KEY` → `x-api-key` (+ `anthropic-version`) | `claude-sonnet-4-5` | Messages API completions; system prompts extracted per Anthropic's shape |
| `openai-api` | OpenAI API | `api.openai.com` | `OPENAI_API_KEY` → `Authorization: Bearer` | `gpt-4o` | Chat completions |
| `grok-api` | Grok — xAI API | `api.x.ai` | `XAI_API_KEY` → `Authorization: Bearer` | `grok-4` | Chat completions (OpenAI-compatible) |
| `gemini-api` | Gemini — Google AI API | `generativelanguage.googleapis.com` | `GEMINI_API_KEY` (fallback `GOOGLE_API_KEY`) → `x-goog-api-key` | `gemini-2.5-flash` | `generateContent`; roles mapped (`assistant`→`model`), usage from `usageMetadata` |
| `mistral-api` | Mistral API | `api.mistral.ai` | `MISTRAL_API_KEY` → `Authorization: Bearer` | `mistral-large-latest` | Chat completions (OpenAI-compatible) |
| `deepseek-api` | DeepSeek API | `api.deepseek.com` | `DEEPSEEK_API_KEY` → `Authorization: Bearer` | `deepseek-chat` | Chat completions (OpenAI-compatible) |

Router seam: `createBatteryRack({ env, fetchImpl?, egress?, audit?, meter? })`
→ `status()`, `available()`, `complete(request)` (first pack with fuel) or
`complete(packId, request)`. Every draw returns
`{ ok, text, usage: { prompt, generated }, model, pack, provider }` or a
refusal value `{ ok: false, reason }` — refusals never throw.

## Test grade

**DONE-FIXTURE-GRADE — all six packs.** Verified on this VM 2026-11-05:
no platform API key exists in this VM's environment or any connector/vault
path readable here (the Secure Vault is write-only by design), so no live
draw was possible and none is claimed. The suite (`node --test
test/battery-packs.test.mjs`, 9/9) proves the wiring against each platform's
documented API contract with a fake transport: request URLs and bodies,
auth headers, system-prompt handling per platform, response and usage
normalization, no-key / HTTP-error / transport-error refusals, egress
refusal and pass, audit-before-dispatch (and dispatch stopped when the
sink fails), key hygiene (the key value appears in no status, audit row,
or refusal), and rack behavior.

**Live-smoke path (one step, per pack, when a key exists):** inject the
key into the caller's env for the job and call
`createBatteryRack({ env }).complete('<pack-id>', { messages })` — the
same code the suite exercises; a `{ ok: true }` with provider-reported
usage upgrades that pack to DONE-PROVEN.
