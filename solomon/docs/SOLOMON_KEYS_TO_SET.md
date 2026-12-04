# Solomon — Keys & Secrets To Set (complete pre-ignition inventory)

The one-pass credential list, built from a **full-repo audit** (every `process.env` read, every connector
config key, the voice-sidecar Python, and the vault). **No secret values live in this file** — it's *what*
to set, *where each one goes*, and *where to get it*. Everything is **off by default**; the system runs
local-only, and the CRM fulfilment spine's **local binding needs no key at all**.

## Three places a secret can live (know which before you paste)
1. **The active env file** — provider keys egressed to authenticate an API (LLMs, search, GitHub, model
   downloads, Stripe/Clover API keys). *Which file* depends on how Solomon runs (contract C8):
   `npm run desktop:run` and the packaged app read **only** `<userData>/runtime/.env`
   (`~/Library/Application Support/solomon-desktop/runtime/.env` on macOS, `~/.config/solomon-desktop/runtime/.env`
   on Linux, `%APPDATA%\solomon-desktop\runtime\.env` on Windows); `npm --prefix server run dev|start` and
   the Windows `.bat` launcher read `server/.env`. Shape in `server/.env.example`.
2. **Connector UI / credential vault** — *account* integrations Solomon acts on your behalf with
   (Google login-portal, sealed connector credentials). Entered through **Settings → Connectors**,
   encrypted at rest, never through the model/agent, and Solomon confirms each action.
3. **Generated locally** — secrets that secure Solomon itself (sealing/vault keys, worker tokens,
   release/Kingmaker keypairs). You **create** these on the box (or Solomon creates them); you don't get them from a provider.

Legend: **[BUILT]** wired, waiting on the key · **[OPT]** optional/degrades cleanly · **[PLANNED]** feature not built yet.

---

# A. `server/.env` provider keys

## A1. Kimi‑K2 overflow booster — **[BUILT]** (reasoning + delegation + codegen, one key)
- [ ] `OLLAMA_API_KEY` — **ollama.com → avatar → Settings → Keys → Create key**. *(No-key path: run
      `ollama signin`, set `SOLOMON_KIMI_BASE_URL=http://localhost:11434/v1`.)*
- [ ] `SOLOMON_KIMI_MODEL` — exact Ollama Cloud tag from **ollama.com/library** (e.g. `kimi-k2`).
- [ ] *(opt)* `SOLOMON_KIMI_BASE_URL`, `SOLOMON_KIMI_ENABLED=0` (kill-switch).
- Verify: ask me for the one-shot live smoke.  · read at `server/src/runtime/inference/kimi-provider.ts`

## A2. NVIDIA NIM fallback — **[BUILT, OPT]**
- [ ] `NVIDIA_API_KEY` (or `SOLOMON_NVIDIA_API_KEY`) — **build.nvidia.com → any model → Get API Key**. Starts `nvapi-`.

## A3. Frontier LLM brains — **[BUILT, OPT]** (Kimi is default; set only what you want reachable)
- [ ] `ANTHROPIC_API_KEY` — **console.anthropic.com → Settings → API Keys**. `sk-ant-`. *(+`ANTHROPIC_MODEL`, `ANTHROPIC_BASE_URL`)*
- [ ] `OPENAI_API_KEY` — **platform.openai.com → API keys**. `sk-`. *(+`OPENAI_MODEL`, `OPENAI_BASE_URL`)*
- [ ] **`GEMINI_API_KEY`** (or `GOOGLE_API_KEY`) — **aistudio.google.com → Get API key**. *(+`GEMINI_MODEL`/`GOOGLE_MODEL`)* — wired as a brain + coding provider (`server/src/providers/config-store.ts`). **← was missing from the list**
- [ ] **`AZURE_OPENAI_API_KEY`** — Azure Portal → your Azure OpenAI resource → Keys and Endpoint. Only if you route through Azure (Python side). **← new**

## A3b. Poe (free external AI) — **[BUILT, OPT]** (opt-in; off until you turn it on)
- [ ] **Poe API key** — **poe.com/api_key** (sign in → copy the key). Paste it in **Settings → Providers →
      Poe — free external AI**, then **Save**. It is sealed like every connector key (never in `.env`, never
      shown again — the card only says *Key: set / not set*). *(Alternative: put `POE_API_KEY=` in the
      runtime `.env`; the card seals it on the next Save. A key alone does NOT turn Poe on.)*
- [ ] Pick a **bot name** (the Poe `model`, e.g. `GPT-4o-Mini`, `Claude-Sonnet-4.5` — bot names change; press
      **List models** to see yours). Default: `POE_MODEL` if set, else `GPT-4o-Mini`.
- [ ] **Test connection** (one tiny request, a few points) → **Turn Poe on** → approve the **"Poe (external AI)"**
      external-AI permission when asked (Permissions). Online Mode must be on.
- Prompts sent to Poe **leave this machine** and **spend your Poe points** (free accounts get a limited daily
  allowance). Out of points / rate-limited (402/429) or a rejected key (401) → Solomon says so plainly and the
  local model answers. Never used in Offline / Safe-local mode. Uses: answer reasoning, overflow when the local
  model can't answer (tried before Kimi/NIM), delegated tasks (`ask poe to …`). Code: `server/src/runtime/inference/poe-provider.ts`.

## A4. Web search — **[BUILT, OPT]**
- [ ] `SEARCH_API_KEY` (+ `SEARCH_API_PROVIDER=tavily`, `SOLOMON_WEB_SEARCH_ENABLED=true`) — **tavily.com → Dashboard → API Keys**. `tvly-`.

## A5. GitHub connector — **[BUILT, OPT]** ← **new, was missing**
Powers the GitHub live-capability probe + lead-mining / capability-scout.
- [ ] `GITHUB_TOKEN` — **github.com → Settings → Developer settings → Personal access tokens → Fine-grained token**. Scope it to read-only repo/search unless a build needs writes. `github_pat_` / `ghp_`.  · `server/src/connectors/live-capability-probes.ts`

## A6. Model / media downloads — **[BUILT, OPT]** ← **new**
Only needed for the 3D/media acquisition lane (gated Hugging Face weights, background removal).
- [ ] `HF_TOKEN` (a.k.a. `HUGGING_FACE_HUB_TOKEN`) — **huggingface.co → Settings → Access Tokens** (read). Needed only to pull gated model weights.  · `server/voice-sidecar/acquire_3d_model.py`
- [ ] `WITHOUTBG_API_KEY` — **[PLANNED — no code reads it today]**. Hosted background removal is not wired; setting it does nothing.

## A7. Telemetry — **[PLANNED — no code reads it today]**
- [ ] `SENTRY_DSN` — not read by any code; Solomon sends no error telemetry. Setting it does nothing.

## A8. Cloudflare deploy (wrangler reads env) — **[PLANNED]**
The fulfilment spine deploys a built site/app to the **lead's own** account (`lead.accountRef` routes it).
Scoped API token, **never** the login OAuth token (can't query D1 `--remote`) or the Global API Key.
- [ ] `CLOUDFLARE_API_TOKEN` (yours — Ronin/Orosolu) — **dash.cloudflare.com → My Profile → API Tokens →
      Create → "Edit Cloudflare Workers"**; scopes: Account → Workers Scripts:Edit, D1:Edit, Pages:Edit.
- [ ] per-client CF API tokens — one per attached client account (they create it in their dashboard, or add you as a member).

---

# B. Account integrations (Stripe, Clover, Google, Plaid, CRM)

Where each one is read, as the code does it today — check before you paste. "Env" means the active env
file from section 1 (runtime `.env` for the desktop app, `server/.env` in server mode). Solomon still
confirms each action.

## B1. Stripe (client payments / hosted checkout) — **[BUILT]** ← **new, formalized**
- [ ] `STRIPE_SECRET_KEY` — **dashboard.stripe.com → Developers → API keys**. `sk_live_`/`sk_test_`.
- [ ] `STRIPE_WEBHOOK_SECRET` — **Developers → Webhooks → your endpoint → Signing secret**. `whsec_`.
- (You don't run payments yourself — this is for client builds that take cards.)
- **Read from env** (`STRIPE_SECRET_KEY` in `server/src/runtime/stripe-checkout-adapter.ts`; `STRIPE_*` probes in `server/src/connectors/`).

## B2. Clover (merchant POS) — **[BUILT]** ← **new**
- [ ] `CLOVER_API_TOKEN` / `CLOVER_ACCESS_TOKEN` + `CLOVER_MERCHANT_ID` (+ `CLOVER_ENVIRONMENT` sandbox/prod)
      — from the merchant's **Clover dashboard → Setup → API Tokens** (or the OAuth connect flow in-app).
- **Read from env** by the governed read/apply path (`server/src/runtime/service-action-executor.ts`). The Clover
  *write* API fallback instead needs a sealed Clover credential plus `SOLOMON_CLOVER_WRITE_API_FALLBACK=1`
  (`server/src/connectors/clover-write-connector.ts`).

## B3. Google (OAuth login-portal) — **[BUILT]**
- [ ] Google account connect — done through the in-app **login-portal** OAuth flow, not a pasted key.

## B4. Plaid — bank data, read-only — **[PLANNED]**
For leveling (quest completes when money is *received*) + the plot-armor decision engine. Read-only; never moves money.
- [ ] `PLAID_CLIENT_ID`, `PLAID_SECRET`, `PLAID_ENV` — **dashboard.plaid.com → Developers → Keys** (start `sandbox`).

## B5. Ronin CRM link (remote MCP) — **[BUILT, OPT]**
- [ ] Ronin CRM **Solomon token** — say **"connect my CRM"** (or Settings → Connectors → Ronin CRM → *Get a Ronin CRM key in Solomon's browser*). Solomon opens the ronininc admin on **Connections → Solomon & Kingmaker**; press **Issue Solomon token**, copy it, say "got it" — Solomon reads the clipboard once into the encrypted credentials vault (service `ronin-crm-mcp`), clears it, and asks before connecting. 90-day; redo it on expiry. Never edit `.env` for this (`RONIN_CRM_MCP_TOKEN` is only a headless/dev override). Check it with `scripts/ronin-crm-check.ts`.
  - The desktop **pre-wake screen is your live CRM** (ronininc.org in its own persistent session) by default, fresh
    install included — sign in once on that screen and it stays signed in. Waking Solomon hides that page without
    closing it; standing down brings it back as you left it. That browser sign-in is **for you only**: Solomon's CRM
    tools (read, and propose-then-approve writes) use the Solomon token above, never the page's session. Once the
    token is in the vault (or, headless/dev only, `RONIN_CRM_MCP_TOKEN` is in the runtime `.env` and Solomon was
    restarted), the CRM screen shows "Solomon's CRM tools: connected"; until then it says "not connected" and how to
    connect it.
  - `SOLOMON_IDLE_LIVE_CRM=0` (shell env or runtime `.env`) turns the CRM pre-wake screen off — the desktop then
    starts on the Decision Console; "show crm" still opens it. · `desktop/main.mjs`, `app/src/dashboard/preWakeCrm.ts`

---

# C. Generated locally (secure Solomon itself — Solomon or you create these, not a provider)

Only what you turn on needs its secret. Generate with `openssl rand -base64 32` (or a keypair) and set once.
- [ ] **Sealing + vault keys** — Solomon **creates them automatically** on first start in
      `~/.solomon-secure/keys/` (`runtime-seal.key`, `credentials-vault.key`; Windows:
      `%LOCALAPPDATA%\SolomonSecure\keys\`). **Back that folder up**: sealed logins cannot be recovered
      without it. To supply your own instead, set `SOLOMON_SEALING_KEY` / `SOLOMON_VAULT_KEY` (32 bytes, hex or
      base64) **before the first start**.  · `server/src/storage/sealed-storage.ts`, `server/src/storage/credentials-vault.ts`
- [ ] Owner identity (not a secret, but set before the first start): `SOLOMON_PRIMARY_OWNER_EMAIL` — the
      email of the automatically created local ROOT account; `owner@solomon.local` when unset. Desktop: export it
      before the first `npm run desktop:run` (it is then written into the runtime `.env`).
- [ ] Workers (only if you run separate worker processes): `SOLOMON_WORKER_SHARED_TOKEN`, `SOLOMON_WORKER_ENROLLMENT_TOKEN`
      (the desktop app creates its own enrollment token file), `SOLOMON_KS_JOIN_TOKEN`.
      `SOLOMON_MESH_TOKEN` and `SOLOMON_TRUSTED_WORKER_KEYS` are **not read** by the product (the compute mesh was
      removed; the latter appears only in a test) — setting them does nothing.
- [ ] Signed releases / Kingmaker (only if you sign builds or run Kingmaker approvals): `SOLOMON_RELEASE_ATTESTATION_PRIVATE_KEY_BASE64` (+ `_PUBLIC_`), `SOLOMON_KINGMAKER_APPROVAL_PUBLIC_KEY_BASE64`.

---

# D. Desktop build signing (only if you package the app for distribution) — **[OPT]**
- [ ] macOS: `APPLE_APP_SPECIFIC_PASSWORD`, `CSC_KEY_PASSWORD` · Windows: `WIN_CSC_KEY_PASSWORD`, `WINDOWS_SIGNING_CERTIFICATE_PASSWORD`.

---

## Ignition order (recommended)
1. **C** owner email before the first start, and back up the auto-created sealing/vault keys (or set your own first) → 2. **A1** Kimi (lights up the brains) →
3. the **A**-keys for features you want on → 4. **B** connectors as each client/integration goes live →
5. **A8** Cloudflare when the first deploy ships. Then run each feature's verify step.

*Audit basis: full `process.env` / connector-config / voice-sidecar sweep on 2026-09-19. "← new / missing"
marks credentials the code reads that this list did not previously name.*
