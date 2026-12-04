# Ronin Lead Engine

A paywalled lead-generation service for **ronininc.org**. Describe your business and who you want as
leads; it returns **100 money-ranked B2B / local-business leads per run**, built from **free public
data + open-source tools**, behind a **Stripe subscription ($200/month)**.

> **Honesty invariants (enforced in code):** unknown fields are `Unknown`; contact data that can't be
> reached is *flagged, never faked*; every value carries source + timestamp provenance; coverage caps
> are logged rather than silently truncated. Leads are **marketing-use-only** — an FCRA hard block
> refuses credit / employment / insurance / tenant-screening use.

---

## Architecture

```
frontend/index.html         Gated /leadengine chat page (premium, minimal, LLM-styled). Deterministic underneath.
backend/app/
  main.py                   FastAPI app: auth + gated page + routers
  auth.py                   Signed-JWT session cookie; require_active_subscription gate
  routers/runs.py           POST /runs · GET /runs/{id} · GET /runs/{id}/leads.xlsx (+ .csv)
  routers/billing.py        Stripe Checkout + customer portal (+ dev-activate when Stripe is off)
  routers/webhooks.py       /stripe/webhook → checkout.session.completed, customer.subscription.*
  jobs/runner.py            Threaded background runner + live progress
  pipeline/                 seed → email_discovery → email_verify → socials → phone → media (+ provenance)
  scoring/money_model.py    (Fit × Trigger × Reachability × AbilityToPay − Friction) × Timing-decay
  compliance/gate.py        FCRA hard block + TCPA/CAN-SPAM/DNC stamping
  packs/                    generic.yaml (built) + home-services / b2b stubs; loader infers the pack
  export/xlsx.py            openpyxl tier-tabbed workbook + CSV
```

### The money-lead model
Score every candidate 0–100, tier A/B/C. The score **multiplies** — a perfect-fit lead with no live
trigger *or* no reachable channel collapses toward zero.

- **Fit** — matches your target description (ICP).
- **Trigger** — a public "about to spend" signal (no website / no online ordering / thin footprint / recent activity).
- **Reachability** — a **hard gate**: a verified contact channel. No channel ⇒ can't rank high.
- **AbilityToPay** — deal-size proxy (multi-location, high-ticket category, established web presence).
- **Friction** — subtracted for disqualifiers (closed, national chain, DNC).
- **Timing-decay** — down-weights stale triggers.

### Pipeline order (never enrich a lead not worth reaching)
`seed ~400 (Overpass/OSM + Nominatim)` → `cheap Fit×Trigger on all` → `keep top 150` →
`enrich only those` → `full score + compliance` → `top 100` → `xlsx + csv`.

Enrichment tools (all free / OSS, orchestrated by their CLIs/modules), each stamping provenance:
theHarvester + Photon + role-patterns (email) · `email-validator` MX by default, Reacher SMTP behind
`ENABLE_SMTP_VERIFY` (off; AGPL + port 25) · maigret/sherlock/holehe (socials) · `phonenumbers`
(line-type) · yt-dlp + ffmpeg (public media as an activity signal, server-only).

### Honest constraints
- Strong for local-business / B2B targets reachable via public email/phone.
- **Cannot** skip-trace consumer/homeowner cell numbers (proprietary). For real-estate consumer targeting
  only public-records identity + mailing address are reachable — surfaced in the UI, never faked.
- Reacher/SMTP verification is off by default (port 25 + AGPL-3.0, self-host only).

---

## Quick start (Docker)

```bash
cd apps/leadengine
cp .env.example .env            # set SESSION_SECRET at minimum; Stripe optional for a test run
docker compose up --build
```

Open <http://localhost:8080/leadengine> → enter an email → **Dev activate** (shown while Stripe is
unconfigured) → describe your business + target + area → download the spreadsheet.

## Local dev (no Docker)

```bash
cd apps/leadengine/backend
python -m venv .venv && source .venv/bin/activate
pip install -r ../requirements.txt
uvicorn app.main:app --reload --port 8080
# tests (hermetic, no network):
pytest -q
```

The OSINT CLIs (theHarvester/Photon/maigret/sherlock) aren't required to run — absent tools degrade to
coverage notes. Install them (or use Docker) for full email/social enrichment.

---

## Stripe test-mode walkthrough

1. In the Stripe **test** dashboard, create a Product "Ronin Lead Engine" with a **recurring $200/month**
   price. Copy the **Price ID** (`price_...`).
2. Put keys in `.env`:
   ```
   STRIPE_SECRET_KEY=sk_test_...
   STRIPE_PRICE_ID=price_...
   STRIPE_WEBHOOK_SECRET=whsec_...     # from step 3
   PUBLIC_BASE_URL=http://localhost:8080
   ```
3. Forward webhooks locally:
   ```bash
   stripe listen --forward-to localhost:8080/stripe/webhook
   ```
   Copy the printed `whsec_...` into `STRIPE_WEBHOOK_SECRET` and restart.
4. Restart, open `/leadengine`, sign in, click **Subscribe** → pay with test card `4242 4242 4242 4242`.
   The webhook flips your subscriber to **active** and the chat unlocks.

> **Sibling product:** *Ronin App Forge* ($500/month) uses the **same Stripe account** — create a second
> $500 recurring Price and point that app's `STRIPE_PRICE_ID` at it. One secret key + webhook secret
> serve both; each app gates on its own Price.

---

## Deploy notes
- Runs need a real container (Python + ffmpeg + outbound network) — deploy on any Docker host
  (Coolify / a VPS / Fly). Cloudflare Workers **cannot** run this backend.
- Set `DATABASE_URL` to a `postgresql+psycopg://…` URL to swap SQLite → Postgres (no code change).
- Self-host Nominatim (`--profile nominatim`) and/or an Overpass instance for volume; the public
  endpoints are rate-limited and for dev only.
- ronininc.org links to this app from its **Ronin Apps** section; the gated chat lives here.
