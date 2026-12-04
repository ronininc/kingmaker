# F12 Reversibility Reconciliation (analysis-only, no behavior change)

## Bottom line

F12 as framed — "the provider's fail-closed reversibility heuristic conflicts
with a locked doctrine that the top-level verdict's `isReversible` defaults
true" — **does not describe two competing layers that exist in this
codebase.** There is exactly **one** `isReversible` field anywhere in
`server/src`, it lives entirely inside `server/src/providers/local.ts`, and
no top-level contract (`ProviderReasoningResult`, `DecisionResponse` in
`contracts/types.ts`) carries an `isReversible` field, defaulted true or
otherwise. The only place I found written doctrine that speaks to this
directly says the opposite of the premise: **fail-closed is the locked
requirement**, and "fails-open / approved-by-default" is documented as the
defect to remove, not the standard to protect.

Recommendation: **close F12 as a non-issue** on the "two conflicting layers"
framing. Section 4 below still gives ranked options in case the operator
wants to address a real, narrower concern that *is* worth deciding — the
provider heuristic doubling as the entire safety net for the "no acute risk
signal" path (Option A), which is a design question, not a doctrine
conflict.

---

## 1. What `local.ts:302-320` actually is

`server/src/providers/local.ts:170` declares `isReversible: boolean` as one
field of the provider-internal `Signals`/`QuerySignals` type built by
`analyzeQuery()`. It is computed at `local.ts:318-323`:

```
318  const hasKnownAmount = primaryAmount > 0;
319  const statedReversible = /\b(refund|cancel|terminate|reverse|short[- ]term|trial|month[- ]to[- ]month|no commitment)\b/.test(q);
320  const isReversible = isTestBudget || (hasKnownAmount && primaryAmount < 5_000) || statedReversible;
321  // Distinguishes "we established this is reversible" from "we could not tell".
322  // Downstream prose must not present the second as the first.
323  const reversibilityUnknown = !isReversible && !hasKnownAmount && !statedReversible;
```

and returned as part of the `Signals` object at `local.ts:369`. Its only
consumers, all inside the **same file**, are:

- `local.ts:502-505` — a small `riskClarity` confidence-score nudge (prose
  driver: "Decision is reversible — downside is bounded").
- `local.ts:2246`, `local.ts:2264` — executive-summary / reasoning-trace
  prose in the high-risk branch of `buildGeneralResult`.
- `local.ts:2280-2282` — the branch that actually sets the `Verdict` for the
  "no acute risk signal" case:

  ```
  2278  // Reversibility only counts as a POSITIVE signal when it was actually
  2279  // established. Previously an unknown commitment supplied its own reassurance.
  2280  const hasPositiveSignals = signals.isTestBudget || signals.hasValidatedData
  2281    || (signals.isReversible && !signals.reversibilityUnknown && !signals.hasMissingData);
  2282  const verdict: Verdict = hasPositiveSignals ? 'APPROVED' : 'CONDITIONS';
  ```
- `local.ts:2289` — matching executive-summary prose for that same branch.

So `isReversible` is **not** "a provider-internal heuristic feeding prose"
as distinct from "the top-level verdict field" (option (a) vs (b) in the
brief) — it is a provider-internal heuristic that feeds **both** prose
*and* the one and only `Verdict` this provider emits, in the same function,
on the same line range. There is no second, independently-defaulted
`isReversible` anywhere else for it to disagree with.

## 2. Tracing the "top-level verdict" — same field, not a different one

`grep -rn "isReversible" .` (excluding `node_modules`) returns matches in
exactly two files: `server/src/providers/local.ts` (declaration + all
consumers, listed above) and `tests/fail-closed-reversibility/run.ts`
(assertions against it). Nothing in `contracts/types.ts`, `app/src`, or any
other `server/src` module references `isReversible`.

The top-level contracts that actually exist:

- `contracts/types.ts:2183-2202` — `ProviderReasoningResult`, the return
  type of `LocalProvider.runStructuredReasoning()`
  (`local.ts:113`). Fields: `framework, confidence, confidenceDrivers,
  verdict, providerDisplayName, executiveSummary, nextSteps, keyRisks,
  changeMindFactors, reasoningTrace, rawModel`, plus optional
  multi-provider/divergence fields. **No `isReversible`.**
- `contracts/types.ts:1819-1869` — `DecisionResponse`, the governed-turn
  contract returned to the caller/UI. Fields include `verdict: Verdict`,
  `executiveSummary`, `keyRisks`, etc. **No `isReversible`.**
- `contracts/types.ts:95` — `Verdict` itself is a plain closed union:
  `'APPROVED' | 'CONDITIONS' | 'ESCALATED' | 'BLOCKED'`. It is not a
  structured object and has no reversibility sub-field to default one way
  or the other.

Call path from a governed turn to the verdict the operator sees:

1. `server/src/providers/adapters/local.ts:66` — `localProvider.runStructuredReasoning(context.request)` invokes the function containing `local.ts:302-320`.
2. `local.ts:2282` sets `verdict` (APPROVED/CONDITIONS) for the no-acute-risk branch, using `signals.isReversible` computed two lines above it. This is returned inside the `ProviderReasoningResult` (`local.ts:2314` `build()`).
3. `server/src/runtime/decision-engine.ts` receives this as `aiResult: ProviderReasoningResult` and runs it through `validateOutput` (`decision-engine.ts:442`), capital-governance enforcement (`decision-engine.ts:468-494`, caps APPROVED→CONDITIONS when required capital fields are missing — independent of `isReversible`), and uncertainty enforcement (`decision-engine.ts:496-509`, same cap, independent of `isReversible`).
4. `decision-engine.ts:623` — `const finalVerdict = reconcileVerdict(aiResult.verdict, policyResult.status)`.
5. `server/src/runtime/policy-engine.ts:119-125` — `reconcileVerdict` can only escalate/block (`BLOCKED` wins outright; `ESCALATED` policy status overrides an `APPROVED`/`CONDITIONS` AI verdict to `ESCALATED`); it never downgrades toward `APPROVED`. So nothing after step 2 can turn an `isReversible`-driven `CONDITIONS` back into `APPROVED`, but plenty can push it further away from `APPROVED`.
6. `decision-engine.ts:760` (and the other `verdict: finalVerdict` sites at 803/857/892/909/927/946/971) place `finalVerdict` into the returned `DecisionResponse.verdict`.

At every step here, `isReversible` is read exactly once, at its point of
computation in `local.ts`, and only ever propagated forward as part of the
same `Verdict` value — never re-derived, never independently defaulted,
never overridden back toward "reversible."

**A field that does exist and is easy to confuse with this:**
`contracts/types.ts:1751-1760` defines `DeviceActionBeforeAfterView.reversible:
boolean`, used by the device-action evidence square (sending a message,
committing a device action — see `server/src/runtime/device-action-diff.ts:32-33,116`
and `device-action-governance.ts`). That field is **hardcoded to fail-closed
too** (`device-action-diff.ts:116: reversible: false,` — "Committing device
steps are treated as irreversible (fail-closed)"). It governs a completely
different subsystem (device actions, not economic decisions) and does not
default true either. It is not what F12 is about, but it rules out the
possibility that some *other* "reversible" contract field defaults true and
was meant by the brief.

## 3. What the doctrine documents actually say

I searched every `.md` file in the repo for "reversib", "fail-open",
"fails-open", "approved-by-default", and "default-reversible". The only
document that speaks to a reversibility *default* as doctrine is
`SOLOMON_HERMES_ADOPTION_PLAN.md`:

- Line 136: `Fix the **fail-closed** defaults (the fails-open /
  approved-by-default blocker). This is the prerequisite for putting a
  neutral model/runtime behind the gate.`
- Line 161: `Governance is the entire safety story once model + runtime are
  neutral; fail-closed is non-negotiable and comes first.`
- Line 139: `Exit proof: fail-closed proof passes; ...`

This is the reverse of the premise in the brief: the checked-in doctrine
names "fails-open / approved-by-default" as the **blocker to fix**, not as
a locked behavior to preserve. `tests/fail-closed-reversibility/run.ts` (the
`test:fail-closed-reversibility` exit proof referenced in that plan) is
exactly the guard that verifies F12's fail-closed logic — i.e., F12 reads
as the doctrine-compliant fix, not a violation of it.

I did not find any doctrine document, contract comment, or test asserting
that a top-level `isReversible` (or equivalent) should default `true`. If
the operator has a specific doctrine source in mind that states this, it
was not discoverable from the repository contents available to this
investigation — recommend the operator point to the specific file/line so
it can be re-checked, since none of the "LOCKED"-labeled doctrine text
found here supports it.

## 4. What `tests/fail-closed-reversibility/run.ts` asserts, and real output

The suite (`tests/fail-closed-reversibility/run.ts:1-119`) asserts 7 cases:

- **FCR-01** (`run.ts:42-51`): the two judge-caught questions (six-hour
  room-temperature rice; tip-pool skim) must have `isReversible === false`
  and `reversibilityUnknown === true`.
- **FCR-02** (`run.ts:55-59`): a silent query with no amount/language
  ("should I switch my POS vendor?") is `isReversible === false`,
  `reversibilityUnknown === true`.
- **FCR-03** (`run.ts:63-69`): a known small amount ($800 stated, or a
  `declaredValue` of $1,200) is still `isReversible === true`.
- **FCR-04** (`run.ts:72-76`): explicit reversibility language
  ("month-to-month") is `isReversible === true` even with no dollar figure.
- **FCR-05** (`run.ts:79-83`): a large stated amount ($250,000) is
  `isReversible === false` with `reversibilityUnknown === false` (known
  irreversible, distinct from unknown).
- **FCR-06** (`run.ts:88-96`): the full provider (`LocalProvider.runStructuredReasoning`)
  must not return `verdict === 'APPROVED'` for an unflagged, no-evidence
  query — i.e., the signal must reach the actual verdict, not just sit on
  the `Signals` object.
- **FCR-07** (`run.ts:98-114`): every member of the `Verdict` union (plus an
  out-of-union value) must produce a non-empty `derivePlainSummary()`
  string (`server/src/runtime/decision-engine.ts:127-149`) — a distinct
  fail-closed guarantee about the plain-language explanation, unrelated to
  `isReversible` itself but bundled in this suite.

Real run, this session, this clone (`origin/main@f61acb83`), after `npm ci`
at repo root and in `server/`:

```
$ npm run test:fail-closed-reversibility
> solomon-desktop@1.0.0 test:fail-closed-reversibility
> node --experimental-sqlite ./server/node_modules/tsx/dist/cli.mjs tests/fail-closed-reversibility/run.ts

PASS FCR-01 the two questions the judges caught no longer claim bounded downside
PASS FCR-02 an unknown commitment is treated as irreversible, not as cheap
PASS FCR-03 a KNOWN small amount is still reversible — this fails closed, it does not fail blind
PASS FCR-04 explicit reversibility language is evidence, with or without an amount
PASS FCR-05 a large stated amount is known-irreversible, distinct from unknown
{"ts":"2026-08-30T17:23:07.251Z","level":"INFO","context":"local","message":"Running Solomon Core reasoning","meta":{"framework":"operational","mode":"standard"}}
PASS FCR-06 an action with no reversibility flag is denied (verdict=ESCALATED), not approved
PASS FCR-07 every verdict — including an unrecognized one — carries a non-empty plainSummary
fail-closed reversibility PASS (7/7)
(node:2219) ExperimentalWarning: SQLite is an experimental feature and might change at any time
(node:2219) [DEP0040] DeprecationWarning: The `punycode` module is deprecated. Please use a userland alternative instead.
EXIT_CODE=0
```

Note FCR-06's actual verdict is `ESCALATED`, not the `CONDITIONS` that
`local.ts:2282` alone would produce for that query — confirming step 5 in
Section 2: `policy-engine.ts:119-125`'s `reconcileVerdict` pushed it further
away from `APPROVED`, not back toward it. The suite only asserts
`notEqual(..., 'APPROVED')` (`run.ts:94`), so this is consistent with the
assertion as written.

## 5. Reconciliation options, ranked

Because Sections 1-3 show the "two conflicting layers" premise doesn't hold
against the code as it stands, Option 1 is the recommended action. Options
2-3 are offered in case the operator has doctrine in mind that this
investigation didn't locate, or wants to preempt a *future* version of this
concern (e.g., if a genuinely separate top-level reversibility field is
added later).

**Option 1 — Close F12 as a non-issue (recommended).**
What changes: nothing in code; record in this doc (or an issue tracker)
that the two-layer conflict was investigated and not found, with a pointer
to Sections 1-3 as the evidence trail.
Constraint honored: fail-closed stays exactly as committed
(`local.ts:302-323`), matching the only doctrine text found
(`SOLOMON_HERMES_ADOPTION_PLAN.md:136,161`).
Risk: none identified — this doesn't touch behavior. The only residual risk
is organizational: if the operator's "LOCKED doctrine" claim refers to a
document or conversation not present in this repo clone, closing without
locating it could paper over a real, undiscovered doctrine. Mitigate by
asking the operator to cite the specific source before closing.

**Option 2 — Make the provider-vs-contract separation explicit and durable.**
What changes: add a short comment at `contracts/types.ts` near
`ProviderReasoningResult` (line 2183) and `DecisionResponse` (line 1819)
noting that reversibility is intentionally *not* a top-level contract field
— it is folded into `verdict` by the provider, on purpose, so no future
change can silently introduce a second, differently-defaulted
`isReversible` at the contract layer without the diff being visibly a new
field addition. This is documentation-only; no runtime behavior change.
Constraint honored: preserves fail-closed; adds a guardrail against the
exact class of confusion this investigation resolved.
Risk: near zero. Slight risk of the comment going stale if someone adds a
contract-level reversibility field later without updating it — low cost,
easy to catch in review.

**Option 3 — If the operator's intent is a *different* real concern: split
"can't classify" from "classified risky."**
The one place a legitimate design question remains is `local.ts:2280-2282`:
an *unknown* reversibility (`reversibilityUnknown === true`, e.g. "should I
switch my POS vendor?") and a *known-risky* reversibility (a stated
$250,000 lease, FCR-05) both currently fall out of `hasPositiveSignals` and
land on the same `CONDITIONS` verdict alongside identical downstream
handling, except for the prose branch at `local.ts:2289`. If the operator
wants "genuinely irreversible/external/destructive/money" classes to be
distinguishable from "we simply don't know yet" at the verdict level (not
just in prose), that would require adding a distinct signal (e.g. a
`reversibilityBasis: 'KNOWN_SMALL' | 'KNOWN_LARGE' | 'STATED' | 'UNKNOWN'`
in `Signals`, or a policy-engine rule keyed off `reversibilityUnknown`
specifically) so `CONDITIONS` decisions can be labeled by which reason
produced them.
What changes: a new signal/field, plus `policy-engine.ts`/`decision-engine.ts`
wiring to act on it — this is a real code change, not analysis, and would
need its own proof suite alongside the existing 7 FCR cases.
Constraint honored: keeps the fail-closed floor intact (nothing here would
downgrade `reversibilityUnknown` cases back toward APPROVED); it only adds
resolution to *why* something wasn't approved.
Risk: **this is the one option that touches the exact code path the three
judges flagged.** Any change here must keep FCR-01/02/05 green (rice,
tip-pool, silent query, and the $250,000 lease must all stay
non-reversible/CONDITIONS-or-worse) — re-opening the labor-law/food-safety
auto-approval bug is the direct failure mode if this is done carelessly.
Recommend: only pursue this if the operator has a concrete downstream
consumer that needs the distinction; otherwise it's speculative complexity
against a heuristic that is currently working and tested.

---

*Investigation only. No source file outside this document was modified.
No test, lint, or behavior changed. Real command output above was captured
from an actual run in this session's clone, not fabricated.*
