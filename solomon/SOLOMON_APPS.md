# SOLOMON_APPS — Ronin Apps as Governed Appendages (Integration Plan)

**Status: PLAN / STEP 0 orientation. No integration code written yet.** Every claim below is grounded
in files that exist in this repo at the time of writing; anything not yet built is marked DEFERRED, not
done. This document exists so we integrate the apps **without duplicating or damaging** what already
works.

## 1. What actually exists (read, not assumed)

**Solomon (TypeScript / Node) — reuse these, never re-implement:**
- Engine / capability registry — `server/src/runtime/capability-taxonomy.ts`,
  `adapter-capability-registry.ts`, `capability-skill-registry.ts`, `providers/provider-registry.ts`.
- Decision Engine / Truth Envelope — `server/src/runtime/decision-engine.ts` (validateOutput → verdict
  reconcile → evidence ceiling → append-only ledger + Merkle → signed certificate → replay).
- Native-internet engine (the ONLY governed outbound path) — `server/src/runtime/native-web-fetch.ts`
  + `native-internet-policy.ts` + `intelligence/grounded-answer.ts`.
- Connector-grant model — `server/src/runtime/connector-permission-grants.ts` +
  `routes/connector-permission-grants.ts` + `providers/connector-router.ts`.

**The apps (Python / FastAPI) — standalone units under `apps/`:**
- `apps/appforge` — gated chat + build/billing/webhook routers, own password auth, own SQLAlchemy DB,
  Stripe billing, and its **own** model client `app/model/provider.py` (`requests.post` to an external
  model URL with a Bearer key) — an ungoverned brain.
- `apps/leadengine` — OSM lead pipeline, scoring, compliance, XLSX export, own DB, Stripe billing.

## 2. The premise gap (why the literal task would DUPLICATE)

The prompt targets a Node `./platform` with `catalog.json`, `server.mjs` (`/auth /brain /net`), and
`db/schema.sql` (apps, app_functions, upgrade_requests, app_messages, audit_log), `db/identity.sql`
(app_secrets vault), `db/native-internet.sql`. **None of that exists** — confirmed by search: no
`catalog.json`, `app_functions`, `upgrade_requests`, or `app_secrets` anywhere under `apps/`.

Building that platform layer from scratch would create a THIRD copy of concerns that already exist
twice: the apps each already have auth + DB + billing; Solomon already has identity, native-internet,
governance, and a capability registry. **We do not build a new platform. We adapt over the real apps
and reuse Solomon's spine.**

## 3. Target architecture (non-duplicating)

```
Solomon runtime (TS)                              apps/ (Python, standalone)
─────────────────────                             ──────────────────────────
appendage-registry.ts  ──manifest per app──▶      derived from each app's real
  (reuses capability-taxonomy)                     router surface (not a catalog table)
appInvoke(app, fn, args, ctx)                      HTTP over loopback to the app
  └─ Truth Envelope (decision-engine)              (app stays a FastAPI service)
       ├─ confirm risky / connector-write
       ├─ audit → ledger + platform audit
       └─ fail closed
shared services (reused, not copied):
  • brain: app model/provider.py → Solomon's governed model endpoint (loopback), not a raw URL
  • outbound: app fetches → native-web-fetch (allowlisted, evidence-hashed)
  • secrets: app credentials → connector-grant vault; app never sees plaintext except at point of use
```

The appendage layer is an **adapter in Solomon**, not a rewrite of the apps. When Solomon is absent,
each app still boots on its own FastAPI + launcher (capability check: use Solomon's endpoints if
present, else the app's local ones).

## 4. Plan, mapped to reality — BUILD-NOW vs DEFERRED

| Step | Action | Verdict |
|------|--------|---------|
| 1. Registry | `server/src/apps/appendage-registry.ts` reads each app's manifest (id, name, category, tier, skills[], functions[]) from its real router surface + a small per-app `appendage.json` we add to each app dir. Registers via the existing capability registry. | **BUILD-NOW** (additive, TS-only, no app changes) |
| 2. Governed invoke | `appInvoke()` bridges to the app's HTTP API through the Decision Engine / Truth Envelope; risky/connector-write ⇒ confirm; audit both trails; fail closed. | **BUILD-NOW** (additive) |
| 2b. Self-upgrade | App requesting a missing capability ⇒ a *proposed* function + upgrade request routed to Solomon governance; never self-activates. | **BUILD-NOW** (registry-level; no app DB schema needed) |
| 3a. Shared brain | Point each app's `model/provider.py` at Solomon's governed model endpoint instead of a raw external URL. | **DEFERRED** — edits the apps' billing-adjacent code (concurrent peer work); needs Solomon to expose a governed model endpoint apps can call. |
| 3b. Native-internet | Route app outbound (leadengine OSM, appforge build fetches) through native-web-fetch. | **DEFERRED** — touches the apps' pipelines; do after the brdige is proven. |
| 3c. Secrets | Move app secrets (Stripe, model keys) into the connector-grant vault. | **DEFERRED** — security-sensitive; coordinate, don't race. |
| 4. Standalone | Capability check so apps run with Solomon absent. | **BUILD-NOW** (thin shim, additive) |
| 5. Proof | `scripts/solomon-apps-appendage.mjs` (see §5). | **BUILD-NOW** |

## 5. Proof design — `npm run solomon:apps` (no fake PASS)

Asserts, in the repo's proof house-pattern, all from real output:
1. Registry loads and every app registers with a valid manifest + at least its seeded functions.
2. Every `appInvoke` passes the Truth Envelope: a synthetic **risky** call **without** confirmation is
   rejected (fail-closed proof).
3. Native-internet is the only outbound path: a non-allowlisted host is denied.
4. A self-upgrade request lands as `proposed` and cannot self-activate.
Wire into `package.json` + the aggregate readiness gate. Report real PASS/FAIL.

## 6. Out of scope for the appendage work (flagged separately)

The 17 Codex findings on PR #54 include real P1 security bugs in these apps that predate this plan and
belong to the apps themselves, not the appendage layer — e.g. Stripe webhook product-verification +
idempotency (double credits), run-credit race, XLSX formula injection, Supabase RLS `true/true`. These
are worth fixing but should be coordinated with whoever owns the recent apps commits, not folded into
the appendage adapter.

## 7. Operator decisions needed before code

1. Confirm the **adapter-over-real-apps** approach (§3) rather than building the fictional Node platform.
2. Confirm the apps stay **Python/FastAPI** (bridge over HTTP) rather than being ported to TS.
3. Green-light order: BUILD-NOW items 1, 2, 2b, 4, 5 first (additive, provable, no app-billing edits);
   DEFERRED 3a/3b/3c after the bridge is proven and coordinated with the concurrent apps work.
