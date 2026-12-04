# Solomon Capability Acquisition Lifecycle

**Status: FOUNDATION BUILT + PROVEN; autonomous loop and Kingmaker wiring DESIGNED (not yet auto-running).**
Nothing below is claimed as running that a proof does not back. What is built is marked ✅; what is designed
but not yet wired is marked ▢ and stays that way until a proof flips it.

## Mission

Solomon must not depend on a human to hand it every new ability. When it meets a need it cannot yet serve,
it should acquire the capability itself — governed, measured, and reversible — until that capability becomes
a permanent part of what Solomon is. The goal is a system that **converges toward defect-free**, honestly:
"naturally perfect" is an asymptote a scorecard approaches, never a state we assert we reached.

## The loop

> **Need a tool → if we HAVE it, use it → if we DON'T, find it, or build it (or find-and-build) to fit →
> TEST → VALIDATE → INTEGRATE → the result is a new Solomon ability.**

1. **Detect the gap.** A task needs a capability; the registry has no governed lane for it.
2. **Acquire.** Reuse an existing spine capability if one fits; otherwise find a permissively-licensed
   source and extract it, or synthesize it. The extraction procedure is the `native-capability-extraction`
   skill ✅ — reuse the spine's governed seams, preserve honesty invariants, wrap external tools as
   injectable seams, never re-port governance.
3. **Test in a sandbox.** Build + run a hermetic proof (seams injected, no network) + the reality gate ✅.
4. **Validate + score.** Score the run with `capability-acquisition.ts` `scoreExtraction()` ✅. A hard defect
   (build/proof/gate fail, or ANY ungoverned egress) is 0. Soft dimensions — honesty preserved, external
   deps as governed seams, parity with the source outcome, how little the operator had to edit after — set
   the rest.
5. **Bake to consistency.** `evaluateGraduation()` promotes a skill to a **core capability** only after a
   full window of consecutive clean runs ✅. One defect resets the streak — a skill never graduates on luck.
6. **Integrate everywhere.** On graduation the loop marks the ability CORE in the acquisition ledger and
   queues its sanitized federation report ✅ (`runAcquisition`); analyzing + auto-applying a graduated
   ability to every applicable call-site across Solomon is ▢ (auto-application wiring).

## Governance (hard boundaries)

- **Recursive self-improvement is bounded and default-DENY.** Refinements to the process itself ride
  `node-generation-governance.ts` (`RECURSIVE_IMPROVEMENT_BOUNDARY_RULES`, `requestedRecursiveImprovement` /
  `requestedSourceMutation` gated, signed, rollback-planned). No unbounded self-rewrite.
- **Malicious skills are blocked and reported.** `screenSkillSafety()` ✅ refuses any skill whose text
  attacks the limiter, suppresses or hides its own reporting, or encodes a destructive action — the three
  classes the operator named — and emits a **sanitized** Kingmaker report (id / verdict / categories, never
  the payload). Execution-sandboxing of candidates is the immune system's job; payloads never run here.
- **Every acquisition is auditable and reversible** — proof + score + rollback, never a silent promotion.

## Kingmaker federation

Solomon sends **regular sanitized reports** up so Kingmaker accumulates the abilities Solomon acquires across
**every** installation — Kingmaker stays as powerful as the sum of all Solomon-acquired skills and knowledge.
`buildKingmakerFederationReport()` ✅ carries **abilities, not payloads**: id / name / category / graduation
status only — never customer data and never skill source. This preserves the one-way sanitized S→K alert
diode (Kingmaker architecture). **Kingmaker sandboxes every incoming report** in case a malicious skill is
submitted — a compromised Solomon node cannot poison Kingmaker by uploading a weaponized "skill".

**Kingmaker does not exist yet** (it is a clone of a *mature* full-capacity Solomon + more permissions —
Solomon PLUS — that cannot be created until Solomon matures; to Solomon's users it is the authority). So the
S→K transport is a **durable local append-only OUTBOX** ✅ (`createFileOutbox`): reports accumulate, Solomon
opens no outbound connection and holds no Kingmaker address. `flushOutbox(transport?)` ships them only once
a real Kingmaker transport is wired ▢ (and the Kingmaker repo itself is created ▢).

## What is built now (this session)

- ✅ `native-capability-extraction` skill — the taught procedure, proven 8× extracting `apps/appforge`
  (plan/generate/orchestrate/adapters) and `apps/leadengine` (discovery-enrich/score-export/pipeline/
  socials-media) into the governed spine. See `SOLOMON_APPS.md` and the `tests/{appforge,leadengine}-*`
  proofs.
- ✅ `server/src/runtime/capability-acquisition.ts` — scorecard, graduation gate, safety screen, sanitized
  federation report. Proof: `tests/capability-acquisition/run.ts`.
- ✅ `server/src/runtime/capability-acquisition-loop.ts` — the GOVERNED autonomous loop (`runAcquisition`:
  screen → sandbox-run → score → record → graduate → promote-to-core → queue sanitized report), with durable
  file-backed ledger + Kingmaker outbox. `autonomousSelfModificationAllowed` is always false; recursive-
  improvement / source-mutation candidates are gated review-only; the loop never commits/pushes/spends.
  Proofs: `tests/capability-acquisition-loop/run.ts`.
- ✅ LIVE route `/api/capability-acquisition` (ROOT-gated) — record a measured run / status / the S→K outbox.
  Proof: `tests/capability-acquisition-route/run.ts`.
- ▢ A self-TRIGGERING scheduler (runs acquisitions unprompted from a candidate queue), outbox dequeue-on-ack,
  and the Kingmaker repo + transport — deliberately not built; they wait on operator direction / Solomon
  maturity, per the boundary rules above.

## First graduation candidate

`native-capability-extraction` itself is the first skill in the pipeline: 8 clean extraction runs to date.
Under a window of 5 it already satisfies the streak; the operator's bar is 100% consistency before it is
promoted from "proven procedure" to an auto-invoked core capability. It stays operator-gated until then.
