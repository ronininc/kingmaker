# Solomon / Kingmaker North Star Lock

Status: canonical direction lock
Scope: Ronin Inc., Solomon, Kingmaker, Vault, Open Dev, future high-risk add-ons

## North Star

Solomon is a governed human capability exoskeleton.

Kingmaker is the internal Ronin executive, administrative, and capability-evolution exoskeleton.

Ronin Inc. owns the ecosystem.

The Vault accumulates governed capability.

Customers, contributors, and companies receive durable credit when their ideas expand Solomon.

Contribution must not create a price penalty.

---

## Final Product Frame

Solomon is not a chatbot.

Solomon is not merely CRM.

Solomon is not remote-AI dependency.

Solomon is a local-first, device-tiered, governed operating system for human and organizational capability.

Core path:

```text
Input
↓
Intent Classification
↓
Authority Check
↓
Governance Check
↓
Objective Registry
↓
Capability Routing
↓
Execution / Advisory / Queue
↓
Audit
↓
Response
```

The model is replaceable.

The governed pipeline is the product.

---

## Runtime Law

Solomon must run on average consumer hardware.

Phone runtime is first-class.

Average desktop runtime is the primary local worker.

Server runtime is optional acceleration or dedicated machine-host infrastructure.

CodaGen is local-first on average desktop runtime.

Fabrication belongs to dedicated machine host / server / hardware runtime.

---

## Open Dev Law

Every person, company, or team that joins Solomon Open Dev receives a Hall of Fame record.

Ideas enter a public idea pot.

Kingmaker may draw one public idea per week.

When drawn, the idea may be publicly announced.

When completed, the idea may be publicly announced again as released.

Public telemetry on ronininc.org should include:

- time since last public idea release
- number of public contribution expansions
- currently drawn idea in development
- contributor credit
- estimated completion range
- Kingmaker basis for estimate

The estimate must be based on Kingmaker operational data, not random AI guessing.

Valid estimate basis includes:

- dependencies remaining
- similar historical builds
- active queue size
- validation load
- available worker/runtime capacity
- risk class
- capability complexity

---

## Watermark Law

Any system or capability created by a customer using Solomon receives:

```text
Ronin Inc. watermark
+
Contributor / company watermark
```

The capability may become a proprietary governed Solomon capability.

The contributor receives permanent credit.

Customer data does not enter Vault.

Canon capability may not be turned into a separate standalone upsell because a user helped create it.

Contribution must expand Solomon without increasing the contributor's price.

---

## Founder Escalation Law

Only potentially dangerous, high-risk, governance-impacting, IP-exposing, privacy-impacting, liability-sensitive, medical, tax, legal, surgical, physical-risk, or constitutional ideas are sent to the Founder Table.

Green ideas may move through Kingmaker autonomously.

Yellow ideas may be researched, scoped, estimated, and briefed.

Red ideas enter Founder Review Pending.

Kingmaker continues moving the non-red queue while Red ideas wait.

This creates a legitimate founder review buffer without stalling the ecosystem.

Public wording:

```text
Founder Review Pending
```

Internal meaning:

```text
This idea touched founder-level risk. No build, release, estimate, or commitment until reviewed.
```

---

## Personality Law

Personality is presentation only.

Governance is immutable.

Rogue may explain absurd or dangerous ideas to the founder in blunt, sarcastic, high-agency language.

Analyst provides evidence, risk, feasibility, assumptions, and recommendation.

Kingmaker makes routing and escalation decisions according to governance.

```text
Rogue = presentation layer
Analyst = evidence layer
Kingmaker = decision/routing layer
```

Rogue may never become governance.

---

## Future High-Risk Add-On Parking Lot

These are future possibilities only, not current build targets:

- medical examiner capability
- surgical capability
- autonomous tax preparation
- IRS handbook optimization
- regulated legal/medical/financial workflows

All such systems are Red Class by default until a future governed compliance architecture exists.

They require founder review, professional/legal/regulatory validation, authority controls, audit trails, liability boundaries, and jurisdiction-specific governance before execution.

---

## Current Build Path

The current build returns to engineering.

Contract layer status (reconciled 2026-08-20 against a read-only code audit):

```text
DECLARED BUILT — not re-audited this pass
  Runtime Sovereignty
  Capability Manifest
  Intent Manifest
  Objective Registry

PARTIAL — verified this pass (updated 2026-09-29)
  Device Routing   — voice-engine and local-model tiering are real. The
                     phone/desktop/server capability router
                     (device-tier-capability-router.ts) is in the governed turn:
                     route-dispatch.planRoute checks it before planning a lane that
                     runs a heavy local engine. BLOCKED is refused and said before
                     anything starts. DEGRADE runs the lighter variant (photoreal →
                     vector poster) and says so first. Both are audited. The tier
                     is SOLOMON_DEVICE_TIER, else the host's NOMINAL memory. On a
                     desktop OS a report of 5.5–8 GiB is the 8 GB class, so an
                     8 GB Linux/Windows box (7.6–7.9 GiB reported, or about
                     5.9 GiB with a 2 GB iGPU carve-out) is DESKTOP. A desktop
                     host is PHONE only under 5.5 GiB. On Android a 6 GB phone
                     stays PHONE. Proof:
                     tests/device-router-governed-turn. Still partial: the per-lane
                     weights are ordering estimates, not measured on hardware.

JOINED + PROVEN (2026-09-29) — one executable lifecycle, hermetic proofs green
  Kingmaker Queue  — server/src/runtime/kingmaker-lifecycle-join.ts carries ONE
                     lifecycle record Request → Risk Class → Founder Table (RED) |
                     scope brief (YELLOW) | build queue (GREEN) → Validation →
                     Vault → Release → Hall of Fame. GREEN enqueues a build
                     program directly; YELLOW is researched/scoped/estimated and
                     enters the queue only on a DISTINCT approver; RED parks at
                     Founder Review Pending (no program, no estimate) and is
                     decided only via transitionFounderReview. The queue moves:
                     transitionBuildProgram (QUEUED→IN_PROGRESS→READY_FOR_REVIEW→
                     COMPLETE|BLOCKED, illegal transitions refused + audited) and
                     claimNextQueuedBuildProgram (FIFO consumer; RED is never in it).
                     COMPLETE requires a passing validation receipt (no fake PASS).
                     Vault: approve (distinct approver) → canonize (behind
                     canCanonize, JV rule unchanged) → release (distinct releaser);
                     a release ships a software-release-lane Release linked to the
                     vault entry + program, and marks the drawn Hall of Fame idea
                     RELEASED with Ronin + contributor watermarks. Customer data is
                     refused at Vault promotion; contribution price delta is 0.
                     Public estimate = kingmaker-estimate.ts (deterministic, basis
                     listed, from the real queue). Lifecycle telemetry is computed
                     from audit events. Capability gaps: capability-gap-trigger.ts
                     (repeated unsatisfied requests → capability-build-proposal →
                     risk-classed queue item; RED never auto-runs, acquisition is
                     never auto-started).
                     Proofs: tests/build-program-transitions,
                     tests/kingmaker-queue-join, tests/capability-vault-graduation,
                     tests/capability-gap-trigger, tests/kingmaker-lifecycle-e2e.

WIRED + PROVEN (2026-09-29, kingmaker wiring) — hermetic proofs green
  Kingmaker Queue  — The dispatcher's guarded-mutation refusals feed the
                     capability-gap trigger (label only). The build worker builds
                     GREEN and approved-YELLOW programs against operator acceptance
                     tests. It is EVENT-DRIVEN: a program becoming QUEUED publishes
                     build_program.claimable, and the worker runs one iteration per
                     event, one at a time, for the program that event announced
                     (an older QUEUED program never takes its run). Kill switch:
                     SOLOMON_KINGMAKER_WORKER_AUTORUN=0. No timers. An operator
                     unblock starts a build only for a ROOT operator in their own
                     tenant, the same gate the worker's routes enforce: run-once,
                     spec and runs act in the ROOT session's home tenant and refuse
                     a request naming another (403 ROOT_IN_TENANT_REQUIRED,
                     audited). A QUEUED program no event will take (a deferral, a
                     declined unblock) is listed as awaitingOperator on GET
                     /build-worker/runs. Run-once and the autorun share one
                     serialized tail.
                     /api/vault, /api/capability-acquisition, the worker and the
                     mac-control recipe graduation share ONE Vault handle. Worker
                     capacity in the estimate is MEASURED from worker-run records
                     (busy days = days with build work, not claim-and-refuse runs),
                     with a stated default of 1 when there are too few. A confirmed companion idea enters the lifecycle
                     risk-classed (companion-ideation.ts).
                     runOperatingPipeline has a governed ROOT route
                     (/api/operating/pipeline) that records the operator as the
                     lifecycle requester, so they cannot approve their own
                     YELLOW brief. kingmaker-draw and the Vault
                     lifecycle routes take the tenant from the authenticated
                     session, and a Vault entry's lifecycle link records it.
                     Proofs: tests/kingmaker-build-worker(-events),
                     tests/vault-shared-instance, tests/kingmaker-orphans-homed,
                     tests/kingmaker-tenant-isolation, tests/kingmaker-worker-capacity.

SESSION AUTHORITY + ROOT STATE CONTROL PROVEN (2026-10-02)
  Operating routes — /api/operating and /api/capability-acquisition/gaps/*
                     bind to the authenticated session tenant; foreign header,
                     body or query claims cannot select another tenant.
                     /api/transformation/materialize records the authenticated
                     requester, preserving distinct-approver scope review.
                     /build-program/transition itself now requires ROOT in the
                     session's own tenant, before looking up or moving a program.
                     One verified binding stamps the actor and claimable authority.
                     The worker control routes check ALL explicit tenant claims;
                     a matching header cannot hide a foreign/malformed body/query.
                     Tenant refusals are audited on the caller's own chain.
                     Proofs: tests/build-program-authority (11/11, synthetic HTTP,
                     no non-fixture network, both audit chains verified),
                     tests/tenant-bound-operating-routes (12/12),
                     tests/kingmaker-build-worker-events (19/19, stub coder).
                     Internal worker transitions remain available and their events
                     cannot autorun an operator unblock without ROOT authority.

STILL PARTIAL (honest)
  Kingmaker Queue  — Every build proof uses a stub coder; a live run of the local
                     coder on the 8 GB box is still owed. Approved-RED builds stay
                     operator-attended (by design). Hardware lane weights remain
                     estimates, not measurements. Session/requester binding and
                     ROOT state control are proven above; live convergence and
                     device-weight measurement remain engineering work.

BUILT + PROVEN this pass — route-wired + reality-gate green
  Vault Registry                          — server/src/runtime/capability-vault.ts +
                                            route /api/vault (ROOT). Graduated
                                            capabilities promote (STAGED, not
                                            auto-canon); customer data never enters;
                                            no price increase; Ronin + contributor
                                            watermarks; canon GATED on Solomon
                                            Enterprises LLC JV ownership reconciliation
                                            (Company asset never silently Ronin-sole).
                                            Proof: tests/capability-vault.
  Open Dev Hall of Fame / Public Idea Pot — server/src/runtime/open-dev-hall-of-fame.ts +
                                            public route /api/hall-of-fame. Durable
                                            watermarked contributor credit; weekly
                                            idea pot + draw/release announcements;
                                            public expansion telemetry GROUNDED in the
                                            real audit (never fabricated).
                                            Proof: tests/hall-of-fame.
```

The strongest self-improvement layer, the Capability Acquisition loop, is built and route-wired (ROOT-gated). Its trigger now exists as a bounded, deterministic gap detector (capability-gap-trigger.ts) that only proposes and routes by risk class — it never runs acquisition itself; the Kingmaker transport it reports to is opt-in (governed-ks-channel.ts).

Next engineering layer:

```text
Run the event-driven build worker against the live local coder on the 8 GB box and record how often it converges.
Measure the device-tier lane weights on real hardware (they are ordering estimates today).
Session-bound operating/gap routes and ROOT build-program state control are proven above.
```

### Reconciliation note (2026-08-20)

A prior revision listed Vault Registry and Open Dev Hall of Fame / Public Idea Pot as completed contract layers. A grounded code audit found neither is built. This section was corrected so the North Star Lock obeys Solomon's own release rule: no fake PASS. The vision for these layers is unchanged; only their status is corrected.

**Follow-up (2026-08-20): the claim was made TRUE, not re-worded.** Both layers were then built as genuine governed Solomon modules, route-wired, and backed by passing hermetic proofs (`tests/capability-vault`, `tests/hall-of-fame`); the reality-gate compile-closure rose to 681 reachable modules. The Vault reconciles ownership with the Solomon Enterprises LLC JV (a Company asset is never silently canonized as Ronin-sole), and the public Hall of Fame telemetry is grounded in the real audit rather than fabricated. Their status here is now backed by proof, per the same no-fake-PASS rule.

Purpose:

```text
Request
↓
Review
↓
Risk Class
↓
Founder Table if Red
↓
Build Queue if Green/Approved Yellow
↓
Validation
↓
Vault
↓
Release
↓
Hall of Fame / Public Telemetry
```

---

## Final Rule

Do not keep expanding philosophy unless it changes execution.

Build the governed lifecycle now.
