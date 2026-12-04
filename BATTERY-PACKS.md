# Battery Packs — the major AI platforms as Kingmaker power sources

Owner order (2026-11-05), **corrected model (2026-11-05 13:10 MST)**: a battery
pack is an **OAuth login docked under Scripture Armor** — Armor protects both
the pack's own code and the login docking itself — producing the "battery
plugged in" effect: an optional extension that docks an external AI platform's
login and nothing more. Built in `lib/battery-packs.mjs`, on the Armor wrap in
`lib/armor-vault.mjs` and the OAuth machinery in `lib/oauth-login.mjs`; tested
in `test/battery-packs.test.mjs` + `test/pack-dock.test.mjs`; demonstrated in
`scripts/pack-dock-proof.mjs`.

> **Superseded shape:** the first build modeled a pack as a metered API adapter
> reading a platform key from the caller's environment. That model is replaced
> — no login, no dock, keys in process env was the wrong shape. The graded
> report for the corrected build is
> `~/workspace/battery-packs-oauth-2026-11-05/REPORT.md`.

## What a battery pack is (and is not)

- A pack is a **docked login**: sign in to a platform, and that platform's brain
  appears on the router's one candidate table (`lib/brain-socket.mjs`), through
  the same selection path as a Brain Library brain. Undock, and it is gone —
  no credential, no candidate, nothing resident.
- It works like the Brain Library — same mount/stream mechanics — with a
  **strict subset of the library's permissions** (`lib/pack-permissions.mjs`
  computes the diff): a pack may *mount, infer, egress to its one provider, and
  hold its sealed credential*. It may **not** stream weights, execute weights,
  read the library's knowledge or method files, or write the corpus — the
  library streams those things; a pack streams none of them. It docks a login,
  and nothing more.
- It is **not a brain**. The brains (`claude-brain`, `chatgpt-brain`,
  `grok-brain`) converse through the owner's signed-in CLIs. A pack's draw is
  metered API power the router spends under Kingmaker's governance, and its
  output is untrusted until Kingmaker judges it (sockets spec §3).
- **The brain never holds the credential.** The login exists in exactly two
  states: sealed in the installation vault (AES-256-GCM under the install key,
  bound to its slot and to this installation), or in memory inside the one
  governed draw that unsealed it. Never plaintext at rest, never in a config
  file, log, audit row, status, or result.

## The Armor wrap, both halves

1. **The login docking is protected.** Docking *is* sealing: an OAuth token set
   or an API key enters the vault and exists nowhere else. Undocking revokes
   the sealed slot. A blob carried to another installation's vault, or moved
   to another slot, does not open.
2. **The pack's own code is protected.** At first dock, the vault attests the
   adapter module's bytes (HMAC-signed hash, sealed to the installation). A
   changed adapter fails verification and the pack refuses to dock or draw.
   And no pack code is exposed on any user-facing surface: status and the
   socket's candidates carry identity, login kind, dock state, and
   permissions — never source, paths, or shapes.

## Logins — honest per provider

Only one of the six providers publishes a real OAuth login for this use. The
others' packs dock by their real sign-in equivalent rather than a faked dance:

| Pack id | Platform | Login | The honest position |
|---|---|---|---|
| `gemini-api` | Gemini — Google AI API | **OAuth 2.0 + PKCE** (fallback: API key) | Google publishes an OAuth surface for the Gemini API (desktop-app client, generative-language scope). True sign-in: authorization → loopback callback → code exchange → tokens sealed; refresh at draw time. |
| `claude-api` | Claude — Anthropic API | API key, sealed | Anthropic's terms reserve Claude.ai OAuth for Claude Code and native apps and direct third parties to API keys. No OAuth is offered or faked. |
| `openai-api` | OpenAI API | API key, sealed | ChatGPT sign-in is reserved to OpenAI's own surfaces; no third-party OAuth for API access. Stateless chat-completions shape only. |
| `grok-api` | Grok — xAI API | API key, sealed | xAI publishes no OAuth login for API access. |
| `mistral-api` | Mistral API | API key, sealed | Mistral publishes no OAuth login for La Plateforme. |
| `deepseek-api` | DeepSeek API | API key, sealed | DeepSeek publishes no OAuth login. Data-class ceiling D1 (weakest retention attestation of the six). |

## The dock (router seam)

`createBatteryRack({ vault?, vaultDir?, fetchImpl?, egress?, audit?, meter?, oauthClients?, providers? })` →

- `status()` — per pack: id, provider, host, default model, login kind(s),
  **docked state**, permission set. Never a credential.
- `dockWithKey(id, key)` — configure-time dock for key-login packs: the owner
  places the key; the dock seals it in the vault.
- `beginLogin(id, { redirectUri })` / `completeLogin(id, { code, state })` /
  `startLoopbackLogin(id)` — the OAuth dance for OAuth packs; a successful
  exchange is the dock. Requires `oauthClients[id] = { clientId, clientSecret? }`
  from configuration — Kingmaker ships blank; the client is the owner's own
  registration, and sign-in is the owner's own, in their browser.
- `undock(id)` — revoke the sealed login. Nothing stays resident.
- `complete(id, request)` / `complete(request)` — one governed draw from a named
  pack, or the first docked pack. Refusals are values: *not docked*, egress
  refused, dead login, provider error — never throws.
- `permissionDiff()` — the computed subset proof (`lib/pack-permissions.mjs`).

Draw governance (unchanged from the socket spec): intent audit before dispatch
(a failed audit write stops the call), egress allowlist when a policy is
supplied, provider-reported usage metered via `lib/token-meter.mjs`, the
credential drawn from the vault for that call alone.

## Test grade

**Fixture-grade transports, real protocol machinery** (see the build report
for per-leg grades). The suites prove: the dock lifecycle, sealing at rest
(no plaintext token/key in any vault file; foreign-install and moved-slot
blobs do not open), the full OAuth dance over real loopback HTTP against a
mock of Google's endpoints that enforces PKCE (wrong verifier →
`invalid_grant`; forged callback state refused client-side), refresh at draw
time, the plugged-in effect through the real socket on the real 41-model
catalog, adapter-integrity refusal, and the permission subset — computed and
asserted, per pack and on the socket's candidates.

**Live legs are the owner's configure-time acts** (a WALL until then, by
design): a real Google sign-in needs the owner's own Cloud OAuth client and
their browser; real draws for the other five need the owner's keys placed in
the vault. No platform credential exists on this VM and none is claimed.
