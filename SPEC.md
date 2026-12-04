# Kingmaker Consolidated Build — ONE RELEASE

Robbie's order, 2026-10-29 20:11 MST: "do all that before we do another release i want it all as one."
No further releases (Launcher, Kingmaker, or CRM) ship until this entire wave is in,
assembled, frozen, and proven end to end as one unit. The drip line (0.3.13 retry,
v4.4.2 bake) is superseded by this consolidation.

## The five workstreams (tonight's doctrine → code)

### W1 — The Box (daemon activation runtime)
Kingmaker as Pandora's box: a daemon registry where every pipeline has exactly ONE
daemon (accountable owner). Daemons idle on background tasks under standing authority
and act only when their conditions fire. Conditions are data: schedules, pipeline
state, report arrivals, AND always a chat summon (being called in chat wakes a daemon).
Selective wake: a job activates only the daemons it needs. Multi-engine jobs chain
daemons by REPORTS: each stage concludes, writes its report, the next consumes it —
operational data stays local, conclusions travel. The user surface shows only the
instantaneous result for instant jobs; long jobs surface through the evidence-wall
UI (real state, no theater).

### W2 — Safe-box MD intake (cloud re-entry)
Cloud brains hand Kingmaker MDs written from their mental model. Kingmaker reads an
MD only inside an armor-wrapped safe box (sealed, sandboxed intake; the document is
untrusted until read inside). After intake, Kingmaker executes the task with its OWN
weights — the cloud never executes, never touches the machine. Primary use: when no
method file exists for a task, an attached cloud brain authors the method file as an
MD; after intake it joins the method library. Method files are MDs (AGENT.md/SKILL.md
estate format).

### W3 — CRM fallback routing
When a Kingmaker installation is unavailable, the CRM routes: best bot to best place.
Runs on the agents256 registry (already packaged: 256 registered, verified). Build
the routing policy/engine: task classification → best-fit bot selection from the
registry → dispatch package → result return. Bots are routed; they never
self-coordinate. Governance identical to local routing (reserved set still parks).

### W4 — Colloquial method invocation
Method files respond to colloquial commands in normal English, regardless of the
speaker's education level. The conductor maps plain-language requests to the correct
method and executes its contract. No syntax, no jargon required at the surface.
(The weights-hunter suites already test this property; W4 ships it as product code.)

### W5 — Churn autonomy
Routine production churn — minting skill/agent libraries with open-source tools is
the case of record — is Kingmaker's standing job: runs without approvals, without
Robbie conducting. Bounds: the reserved set still reaches Robbie (money out, key
lifecycle/signing, public publishing, denylist calls, irreversible/destructive acts).
Everything else churns. The 256 hand-driven episode is the counterexample this fixes.

## Feeds and dependencies
- Weights hunter (already running, ~/workspace/weights-hunter/): hunted weights +
  KB/method packaging + wiring inventory feed W1/W4 and the release's model layer.
  8 GB profile: NO voice components.
- Dock/account rail (staging): the simple framework — accounts, login verification,
  optional 2FA, free tier, Launcher upgrade request → CRM todo → owner approve/deny,
  $99/mo flat shelf, services unpriced/quoted. Its code lands in this same release;
  the deploy itself remains Robbie's tap, once, with the release.
- Agents256 registry → Launcher paid Resources stays gated on end-to-end proof on
  real projects (Robbie, 19:36) — registry + wiring in this release; listing after proof.

## Proof standard (non-negotiable)
Assemble the whole system → freeze → test the assembled unit once, end to end,
against the real thing wherever a runnable path exists. Fixture suites are supporting
evidence, never the verdict. Mac-only surfaces name their wall. A flaky result is red.
Every agent claim gets verified first-hand before it is reported as done.

## Standing bounds
Local commits only; never push closed-source. No publishing, no external sends, no
live money, no key-lifecycle acts, never look inside armor-covered folders. Reserved
set reaches Robbie via the normal channel; everything else runs.
