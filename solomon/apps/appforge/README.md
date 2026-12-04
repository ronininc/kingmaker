# Ronin App Forge

A paywalled **creation platform** for **ronininc.org** that reproduces the Base44 outcome: describe an
app in plain language and get a **working, downloadable full-stack app** — data model, auth, and a live
preview — assembled from a **self-hosted open-source engine stack**, behind a **Stripe subscription
($500/month)**.

> **Honesty invariant:** the pipeline never claims a result it didn't produce. If a stronger engine
> (model / agent / BaaS / deploy target) isn't configured, it says so in the build log and falls back to
> a deterministic built-in generator that always yields a real, runnable app.

---

## The daisy-chain (verified OSS, all permissive)

`app-spec.json` is the single contract between every stage.

```
NL prompt
  │  1. Planner   — Qwen3-Coder (Apache-2.0) via Ollama/vLLM, constrained to emit app-spec.json.
  │                 No model? → deterministic heuristic spec (real, simpler).
  │  2. BaaS      — provisioned FIRST: Supabase (renders SQL migrations) or PocketBase (Admin API).
  │                 Neither? → generated app uses local storage.
  │  3. Codegen   — OpenHands / Aider if configured; else the built-in generator writes a real
  │                 schema-driven CRUD app (index.html) from the spec.
  │  4. Preview   — the generated app is served live (Docker sandbox for container apps; never WebContainers).
  │  5. Deploy    — Coolify (Apache-2.0) REST if configured; else download the zip.
  ▼
Working app  →  live preview  ·  downloadable .zip  ·  app-spec.json
```

## Architecture

```
backend/app/
  main.py                 FastAPI: auth + gated /appforge page + routers
  config.py               env settings (Stripe, model, BaaS, codegen engine, deploy)
  routers/builds.py       POST /builds · GET /builds/{id} · /preview · /download · /app-spec.json
  routers/billing.py      Stripe Checkout + portal ($500/mo) + dev-activate
  routers/webhooks.py     /stripe/webhook → entitlement
  jobs/runner.py          threaded background build runner + live progress
  model/provider.py       OpenAI-compatible client (Ollama / vLLM)
  forge/
    orchestrator.py       plan → provision BaaS → codegen → package → deploy
    planner.py            NL → app-spec (model, with heuristic fallback)
    spec.py               app-spec JSON schema + validation (the cross-stage contract)
    codegen_builtin.py    deterministic schema-driven CRUD generator (always runnable)
    codegen_openhands.py  optional headless OpenHands driver
    codegen_aider.py      optional scriptable Aider driver
    baas_supabase.py      render Postgres migrations (tables + RLS)
    baas_pocketbase.py    provision collections via Admin API
    sandbox.py            static preview (Docker sandbox path for container apps)
    deploy_coolify.py     optional Coolify deploy
frontend/index.html       gated /appforge premium-minimal chat UI
```

## Quick start (Docker)

```bash
cd apps/appforge
cp .env.example .env            # set SESSION_SECRET; everything else optional
docker compose up --build
```

Open <http://localhost:8090/appforge> → sign in → **Dev activate** → describe an app → open the live
preview / download the zip. Works out of the box with **zero** model/BaaS/deploy config (built-in
generator + local storage).

### Turn on the stronger engines (optional)
```bash
docker compose --profile model up     # local Qwen3-Coder via Ollama → set MODEL_BASE_URL=http://ollama:11434/v1
docker compose --profile baas  up     # local PocketBase → set POCKETBASE_URL + admin creds
# Supabase: point SUPABASE_URL/SERVICE_KEY at a self-hosted or cloud project (renders SQL migrations)
# Codegen:  CODEGEN_ENGINE=aider (install aider-chat) or =openhands (set OPENHANDS_URL)
# Deploy:   COOLIFY_URL + COOLIFY_TOKEN to auto-deploy the generated repo
```

## Local dev (no Docker)

```bash
cd apps/appforge/backend
python -m venv .venv && source .venv/bin/activate
pip install -r ../requirements.txt
uvicorn app.main:app --reload --port 8090
pytest -q          # hermetic: plan → generate → zip, no network
```

## Stripe test-mode walkthrough
Same as the Lead Engine, at **$500/month**, on the **same Stripe account**:
1. Create a Product "Ronin App Forge" with a recurring **$500/month** price; copy the Price ID.
2. `.env`: `STRIPE_SECRET_KEY`, `STRIPE_PRICE_ID`, `PUBLIC_BASE_URL=http://localhost:8090`.
3. `stripe listen --forward-to localhost:8090/stripe/webhook` → copy `whsec_...` into `STRIPE_WEBHOOK_SECRET`.
4. Restart, sign in, **Subscribe**, pay with `4242 4242 4242 4242` — the webhook unlocks the app.

## Deploy notes
- Needs a real container (Cloudflare Workers can't host it). Deploy on any Docker host / Coolify / a VPS.
- Set `DATABASE_URL` to a `postgresql+psycopg://…` URL to swap SQLite → Postgres.
- ronininc.org links to this app from its **Ronin Apps** section.
