# Solomon Autonomy Graduation

A per-action-**class** trust ladder — **PROPOSE → CONFIRM → AUTO** — layered on
top of the existing governed-action / execution runtime. It never executes
anything itself and it never weakens a governance gate. **Autonomy is earned,
never assumed.**

> **Current wiring (control-surface authority, WP1).** The runtime is now fed by
> the control-surface broker (`server/src/runtime/control-surface/authority/autonomy-bridge.ts`):
> every action class the broker commits is registered with its real safety
> profile (`reversible` / `movesMoney` / `externalWrite` from the EffectModel
> verdict), and `recordConfirmedSuccess` is called **only** for an operator- or
> owner-confirmed run whose outcome was EXECUTED **and verified** (a post-condition
> actually observed). It **records only**: no runtime path takes an AUTO decision
> from it yet — nothing consults `authorizeRun` to skip a confirmation — because
> the Amendment V accuracy gate that would make a graduated AUTO safe is not built.
> A class's rung may read AUTO in the store; every non-READ call is still proposed
> (or approved as the owner's own direct command, FD-2) by the broker. See
> `docs/SOLOMON_CONTROL_SURFACE_AUTHORITY.md`.

## The ladder

- **PROPOSE** — every class's default. A run is drafted only; nothing executes
  without an explicit per-run operator confirm.
- **CONFIRM** — the class has ≥1 confirmed successful run and is climbing toward
  AUTO. Behaviourally identical to PROPOSE for **safety** (a run still needs an
  explicit confirm) — the rung only reflects earned trust.
- **AUTO** — reachable **only** by a class that is safe to graduate, and only
  after a configurable threshold of operator-confirmed successes. A run of an
  AUTO class auto-executes **without** a per-run confirm.

Each operator confirm of a successful run increments a durable per-class
counter (`recordConfirmedSuccess`). The rung is a **pure function** of
`(confirmedSuccesses, threshold, autoGraduatable)` — trust can never be silently
inflated, and a reset genuinely returns the class to PROPOSE.

## Which classes can earn AUTO (deeper autonomy)

Autonomy widens by adding **more reversible, local, no-money, no-external-write**
action classes to the safe catalog — never by touching the guardrail. The
`AUTO_GRADUATABLE_ACTION_CLASSES` catalog currently earns AUTO:

- `read-summarize` — read & summarize local docs
- `local-draft` — compose a **local, unsent** draft (email/doc on disk, never sent)
- `local-analysis` — analyze local data into a local report
- `local-organize` — reversibly tag/label/move an artifact within the workspace
- `sandbox-scaffold` — scaffold code into an **isolated local sandbox** (revertible)
- `local-annotation` — annotate a local artifact (removable)

Every entry satisfies `computeAutoGraduatable` **by construction**; adding a new
safe class means appending to this catalog with a `{reversible:true,
movesMoney:false, externalWrite:false}` profile. The `NEVER_GRADUATES_ACTION_CLASSES`
catalog carries one entry per unsafe **shape** — including adversarial mixes like a
reversible-yet-money class and a reversible payout that also writes externally — to
prove that **any single** unsafe dimension blocks AUTO regardless of the counter.

## Hard safety invariants (never violated, no matter the counter)

Per the autonomy-release-gate doctrine — **the agent never executes money**:

- `moneyMovementNeverGraduates` — a money-movement class can never reach AUTO.
- `irreversibleNeverGraduates` — an irreversible class can never reach AUTO.
- `externalWriteNeverGraduates` — an external-write class can never reach AUTO.
- `unsafeAlwaysRequiresConfirm` — such a class always requires an explicit
  per-run confirm, even thousands of confirmed successes past the threshold.

`autoGraduatable = reversible && !movesMoney && !externalWrite` is **re-derived
on every read** from the class's intrinsic safety (`computeAutoGraduatable`), so
no stored flag, no counter, and no caller can flip an unsafe class to AUTO. The
`authorizeRun` gate checks safety **first** and it dominates.

## Audit

Every graduation and every auto-execution writes an append-only
`AutonomyAuditRecord` with truthful flags (`operatorConfirmed`, `autoExecuted`).
The audit trail is durable and local (`auditTrail`). No unsafe class ever
produces an `AUTO_EXECUTION` record.

## Operator controls

- `list(tenantId)` / `getState(classId)` — view the current level and progress
  per class.
- `reset(classId)` — return a class to PROPOSE with a zero counter (audited).

## Local-first

Trust counters and the audit trail live in a local JSON store
(`SOLOMON_AUTONOMY_GRADUATION_STORE`; the runtime class defaults to
`.test-runtime/autonomy-graduation-store.json`, while the control-surface bridge
defaults to `autonomy-graduation-store.json` in the runtime SQLite directory).
Nothing leaves the machine.

## Proof

- `npm run test:autonomy-graduation` — the reversible-class graduates-to-AUTO
  path, the money/irreversible/external-write never-graduates invariant, and the
  audit + reset behaviour.
- `npm run solomon:autonomy-graduation-proof` — structural markers + the absence
  of any unsafe claim.
