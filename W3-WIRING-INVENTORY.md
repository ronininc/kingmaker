# W3 WIRING INVENTORY — CRM fallback router

Date: 2026-10-29 · Workstream: Kingmaker Consolidated Build W3
Doctrine applied (Robbie, 2026-10-25): a tool is wired only when
registered with the brain's tool-calling layer (name, purpose,
parameter schema). This inventory is complete — wired, or not-wired
with the reason. Zero silent omissions.

## Plain statement

**Package built. Live mount = deploy-gated wall.** The router is
registered *in this package* as an MCP tool beside agents256, in the
CRM's own registration idiom. It is **not** mounted in the deployed
CRM Worker, Kingmaker cannot call it yet, and nothing in this package
claims otherwise.

## Inventory

| # | Item | Status | Reason / evidence |
|---|---|---|---|
| 1 | Routing engine (`src/router.mjs` + taxonomy/scoring/reserved/availability/ledger) | **Built + proven locally** | 18/18 tests pass against the real registry; 18 real runs receipted in `receipts/` |
| 2 | Taxonomy derived from the registry (`TAXONOMY.md`, `taxonomy.generated.json`) | **Built** | Generated from the real registry: 256/256 desks, 13 classes |
| 3 | MCP manifest entry for the router (`tool-manifest.json`) | **Registered in package — not live** | Name `route_task_fallback`, purpose, full input schema recorded; no live surface serves it yet (see wall) |
| 4 | MCP registration module (`src/router-mcp.ts`) | **Registered in package — not live** | Written in the CRM idiom (`registerTool` + zod, mirroring `agents256-mcp.ts`); not compiled or mounted — no CRM tree/deps in this package |
| 5 | Dispatch-package parity with agents256 | **Wired (by construction)** | Router emits the exact `agents256-mcp.ts` result shape; a test asserts field-for-field parity and byte-identical definitions |
| 6 | Availability producer (CRM health signal → state) | **Not wired — deploy seam** | Consumer side built + modelled as a state file (`src/availability.mjs` names the seam). The CRM-side producer (dock/heartbeat) is the deploy's business |
| 7 | Denylist supply | **Not wired — deploy config** | Gate built; the router bakes in NO names. Live list arrives via CRM config / per-request hints at deploy |
| 8 | Live mount in the deployed CRM Worker | **NOT WIRED — the wall** | See below |
| 9 | Kingmaker-side consumption (a governed live turn pulling the router) | **Not wired** | Depends on #8; until a live turn happens the honest status is *registered in package*, not *proven in Kingmaker's hands* |

## The wall, stated precisely

Landing W3 live requires, in order — all outside this package's bounds
(local commits only; no deploys; no edits to the crm-wiring package or
the CRM staging trees):

1. **Land in-repo.** Copy `src/router-mcp.ts` + `src/*.mjs` +
   `tool-manifest.json` into the `ronininc-crm` repo (`worker/`,
   router core under `worker/w3-routing/`) alongside the already-landed
   `agents256-mcp.ts` + `agents256-registry.json`. Re-check against the
   repo's current HEAD at landing time.
2. **Mount the surface.** Add a `handleRoutingMcp` handler modelled on
   `worker/agent-mcp.ts` (same host allowlist, `authenticateMcp`,
   Ronin-tenant check, scope `router:route`) at a new route
   (proposed `/mcp/router`) in `worker/index.ts`. Do **not** mount on
   `/mcp/kingmaker` (sanitised oversight diode).
3. **Wire the availability producer.** CRM-side health signal
   (installation dock/heartbeat state) writes the
   `kingmaker-availability/1` state this router consumes; wire the
   CRM's denylist config into the router's `denylist` input.
4. **Deploy the Worker** through the repo's normal path (Robbie's tap,
   once, with the consolidated release), then smoke-test:
   `tools/list` on the new route returns `route_task_fallback`; one
   routed call with Kingmaker marked unavailable returns a dispatch
   package; one reserved-set call parks.
5. **Kingmaker-side confirmation.** One governed live turn in which
   the fallback path is exercised end to end. Only then does the
   status change from *package built* to *live-wired*.

## What "done" means here

Per the task bounds, W3's deliverable is the routing policy/engine as a
complete, proven package: classification, selection, dispatch shape,
result return, audit, reserved gate, availability switch, and the tool
registration — all real, all receipted. The deploy itself is a
separate, gated step in the consolidated release, and is named above
rather than faked.
