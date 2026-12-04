# Kingmaker Consolidated Build — BUILD REPORT

Order: Robbie, 2026-10-29 20:11 MST — "do all that before we do another release i want it all as one."
Governing brief: `SPEC.md` (this folder). All work local commits only, never pushed; no publishing,
no deploys, no external sends, no live money, no key-lifecycle acts.

**Verification note:** every lane claim below was re-checked first-hand by the coordinator —
each test suite was re-run (W1 21/21, W2 36/36, W3 18/18, W5 16/16, all fail 0), W1's end-to-end
was re-executed fresh and reproduced its receipts exactly, and W4's battery was re-run and
reproduced its result exactly, including its one failure.

---

## HEADLINE FAILURE (one, known, safe-mode)

**W4 misranks the weights-hunter reel phrasing.** On the verbatim hunter case `hunter-reel-long`,
the correct method (weights-hunter:reel-conductor) ranks #2 behind a founder-metric-reel skill
that out-accumulates it on incidental body words — the request's content words describe the
*source material*, not the pipeline. The failure mode is safe: the mapper issues a clarification
naming reel-conductor as candidate #2 instead of executing the wrong method. No special-casing
was applied to force a pass. This is a documented bag-of-words limit, carried into the release
as a known defect for the wiring pass (a domain/pipeline prior is the obvious fix; not snuck in).

No other lane reported a failure. Two W3 build-time defects (stemmer breaking proper names;
exact-tie handling) were caught and fixed by the lane with regression tests, before delivery.

---

## ADDENDUM — 2026-10-30 (W4 completion pass, Robbie's order 03:52 MST)

**Record correction — the headline failure above is RESOLVED, and was resolved
before this report was written.** The pipeline prior the headline names as
"the obvious fix; not snuck in" in fact landed during the original build
window as W4 commit `ef93055` ("W4 pipeline prior: declared-pipeline marker
at index time, stage field weight, gated scoring prior + ambiguity
interplay", design in `w4-colloquial/W4-PRIOR-DESIGN.md`); the report text
was never updated to say so. Independently re-verified in this pass by
reproduction: at pre-prior commit `4556e00` the battery is **26/27** with
`hunter-reel-long` a clarification (reel-conductor #2, 18.1 vs 19.8); at
HEAD the extended battery is **31/31** with `hunter-reel-long` **selected
weights-hunter:reel-conductor** (22.2 vs 19.8). The 4 added battery cases
exercise the prior and its negative controls (pipeline vocabulary in
shopping/grocery requests is byte-identical with the prior disabled).

**Also landed in this pass (the A1/A2 gaps from UPDATE-INVENTORY.md):**

- **Semantic intent classifier** — `w4-colloquial/src/intent.js`
  (tool `classify_intent`): QUESTION (topic todos/asks/records) / ORDER /
  APPROVAL / UNCLEAR, compositional features, no phrase tables; orders
  pass the reserved-set screen. Battery **43/43**
  (`w4-colloquial/test/INTENT-BATTERY-REPORT.md`) — includes the verbatim
  production failure "whats on my todo list today" → question/todos, the
  approval paraphrase set ("yep", "go for it", "make it happen", "run
  it", "get it done", "do it"), and the must-not-approve negatives
  (questions about the work, hedges, reported speech).
- **Intent-agnostic approval path** — W4 `src/approval.js` (tool
  `intent_approval_record`) mints `kingmaker.intent-approval/1` records;
  W5 gains `release_parked_intent` (`releaseByIntentApproval`) consuming
  them for **ambiguous parks only**. Fail-closed at both ends: minting
  refuses reserved categories, the gate refuses every reserved category
  by name. W5 suite **20/20** (4 new tests incl. the all-categories
  refusal sweep).
- **Invocation router + HUNT door** — `w4-colloquial/src/invoke.js`
  (tool `route_owner_input`), per the bounty-hunting doctrine
  (2026-10-30 03:59): an order matching no method resolves to outcome
  **hunt** — job accepted, text preserved verbatim as the bounty,
  escalation-loop research request attached; never a dead end, never a
  bounce back to the owner. The reserved screen precedes the door.
  Invoke battery **9/9** (`test/INVOKE-BATTERY-REPORT.md`). Daemon-side
  hunt machinery (incl. the more-jobs hunt and floor allocation,
  2026-10-30 04:00) is W1-track, not this layer.
- **Assembled run** — `w4-colloquial/test/run-assembled.js`: **6/6
  steps, FIXTURE-GRADE** (real modules + the real W5 CLI in a temp churn
  home; live brain wiring remains the install-time host pass).
  Receipt: `w4-colloquial/runs/ASSEMBLED-RUN-2026-10-30.md`.
- **Wiring** — W4 manifest now carries six tools; W4/W5 wiring
  inventories updated with zero silent omissions (live registration
  remains the consolidated release's single wiring pass).

## W1 — The Box (daemon activation runtime)

**Built:** `w1-box/` — commit `0ba4d5f`, clean tree. Node, zero deps.
- Declarative daemon registry (3 pipelines); validation **refuses a second daemon for a
  pipeline**, duplicate daemon ids, and any attempt to disable chat-summon.
- Condition engine: `schedule`, `pipeline-state`, `report-arrival`, `chat-summon` — chat-summon
  is appended by `normalizeConditions()` to **every** daemon by construction.
- Report schema: conclusions + artifact refs only; payload-shaped fields refused; 16 KB cap.
- Runtime: selective wake, report chaining, reserved-set parking, instant/long surfaces,
  append-only `ledger.jsonl`. Stage vocabulary taken verbatim from `k-office/lib/runner.mjs`
  (`inbox/claimed/done/failed/refused/parked`; job files moved, never copied).

**Proven end to end (verdict-grade, re-run by coordinator):** chat-summon instant job returned
exactly the 3-key result surface and nothing else; a two-stage job chained by report (second
daemon's wakeCause = `report-arrival`; the consumed report contained conclusions only, no input);
idle proof (unrelated daemon: started false, wakeCount 0, handler calls 0 across all jobs and two
`tick()` sweeps); a `publish` action parked as `public-publishing`, job file physically in
`parked/`, handler never ran; long job returned a live handle mid-run and settled `done`.
29 ledger events; handler calls intake 3 / synthesis 2 / ledger-watch 0.

**Fixture-grade:** the 21-test suite (synthetic registries, temp dirs) — supporting evidence.

**Walls:** evidence-wall UI not built (feed is data, per scope); the 5 tools dispatch in-process
only — MCP/network mounting is a host-integration step for the assembled release; no OS service
packaging, no cross-machine report transport, no owner-word unparking flow (parking records its
class + `owner-word` requirement); background autonomy is host-driven via `tick()` — no
self-running loop inside this workstream.

## W2 — Safe-box MD intake (cloud re-entry)

**Built:** `w2-safebox/` — commit `47dd3af`, clean tree. Node, zero deps.
- Hard boundary in code: MDs enter only via `submit_md` into a 0700/0600 quarantine chamber;
  raw text is read only inside the safebox module and never returned by any API; quarantine raw
  is destroyed on both admit and refuse; the gate re-inspects (inspect-then-admit, mirroring
  armor's REA-inspect/scan discipline).
- Inspection battery (rules `md-inspect-rules/1`): front-matter/schema validation (estate
  method/brief format), injection detection (instruction override, role hijack, executor
  imperatives, tool-call spoofing, exfil paths/directives, shell fences, fetch directives,
  gate-bypass), path/link safety, size/shape caps (64 KiB / 2000 lines), provenance capture
  (declared author/source + raw SHA-256). Verdicts: admit / admit-with-redactions (each listed)
  / refuse (named reasons), recorded in a hash-chained append-only ledger.
- Admission: methods land in the library with provenance sidecars; briefs produce sealed
  `kingmaker-task-package/1` packages stating local-weights execution only.

**Proven end to end (real-grade machinery, coordinator re-ran suite 36/36):** a clean cloud-style
method MD admitted to the library (`invoice-chase-sequence.md`, raw sha256 on record); a hostile
MD refused with 7 named reasons (`inject-override-instructions`, `inject-executor-imperative`,
`inject-toolcall-spoof`, `exfil-secret-path`, `exec-shell-fence`, `exec-inline-command`,
`bypass-safety`) with a payload sweep proving zero leakage into library/tasks; a redactable MD
admitted with each redaction listed; malformed and oversized (71,772 B) MDs refused whole;
quarantine empty after the run.

**Fixture-grade:** the six input MDs are stand-ins for cloud-brain output (no live cloud brain
attached on this VM). The intake machinery itself is real-grade.

**Walls:** no Kingmaker runtime on this VM to register the manifest against live (the manifest
is the registration artifact for release assembly); armor sealing of the library at rest is the
installer lane at assembly (interim 0700/0600 perms); the task-package executor is out of scope
per SPEC — the sealed package is the deliverable boundary.

## W3 — CRM fallback routing

**Built:** `w3-routing/` — commits `b2adcc3` (core) · `507f388` (taxonomy) · `4adc563` (proof) ·
`ea08fce` (wiring). Clean tree; the crm-wiring package and CRM staging trees were read-only.
- Taxonomy **derived from the real registry**: 13 classes, 256/256 desks classified, members
  listed explicitly (`TAXONOMY.md` / `taxonomy.generated.json`).
- Deterministic best-fit scoring over all 256 embedded definitions (name/title/purpose/trigger
  signals + full `definition.body` match with recurrence), every decision carrying a top-5
  breakdown. Exact ties and low-confidence tasks take a **named generalist fallback**, never a
  coin flip.
- Dispatch package byte-identical in shape to `agents256-mcp.ts`
  (`{desk, definition, task, artefact, context, instruction}`; parity test-asserted against the
  registry body). Append-only routing ledger + validated `w3.result-return/1` envelope.
- Reserved-set gate is verb-led: payment *engineering* routes (stripe-expert, 60), payment
  *execution* parks. Parked tasks get `dispatch: null`. Denylist comes from config only — no
  names baked into code.
- Availability switch: engages only on explicit `kingmaker_available: false`; available →
  `not_engaged`; unknown → fail-closed `not_engaged`.

**Proven (real-grade):** 18/18 tests + 18 receipted real runs against the production
`agents256-registry.json` — postgres→postgres-pro (60), kubernetes→kubernetes-specialist (62),
PyTorch→pytorch-expert (58), OWASP→owasp-top10-expert (53), GraphQL→graphql-architect (59);
all five reserved classes parked (money-out, key-lifecycle/signing, public-publishing, denylist,
irreversible-destructive); ties/low-confidence → fullstack-developer fallback.

**Fixture-grade:** the task strings and availability states (the router's legitimate inputs);
the availability *producer* is a modelled state file; `router-mcp.ts` is written in the CRM
idiom but not compiled (no CRM tree/deps in this package).

**Walls — the deploy wall, precisely:** (1) land `router-mcp.ts` + engine + manifest into
`ronininc/ronininc-crm/worker/` beside the landed agents256 package, re-checked against repo
HEAD; (2) mount at a new route (proposed `/mcp/router`, scope `router:route`, explicitly not on
`/mcp/kingmaker`); (3) wire the CRM health producer to the `kingmaker-availability/1` state and
the CRM denylist config in; (4) deploy = Robbie's tap with the consolidated release; (5)
smoke-test + one governed Kingmaker live turn. Honest status until then: **registered in
package, not proven in Kingmaker's hands**.

## W4 — Colloquial method invocation

**Built:** `w4-colloquial/` — commits `1a035fb` · `4556e00`, clean tree. Deterministic mapper,
zero deps, **no LLM call, no network** (~0.5 s per invoke incl. index load) — runs offline on
the 8 GB profile by design.
- Method index built from the real corpora: 56 system skills + 17 custom skills + 256 agents256
  + 2 weights-hunter methods = **331 methods**, 4,022-term vocabulary; index build is a runnable
  step with a receipt.
- Plain-language layer as data (`data/synonyms.json`: 63 phrases, 110 associative words).
  Scoring discipline: literal words score at full field weight, inferences capped, short typo
  targets halved, converging evidence required to select — the three rules that killed junk
  winners during development.
- Outcomes: confident → method + contract; ambiguous → clarification naming candidates in plain
  words; no match → honest no-method carrying the **W2 trigger** (cloud authors the method via
  safe-box intake, then re-index). `method_plan` emits the hand-off object for W1; W4 never
  executes.

**Proven (real-grade, coordinator re-ran):** 27-case battery against the real index —
**26/27 strict hits (96.3%)**; 15 selected, 9 clarifications, 3 no-method (all 3 correct —
plumbing, dog training, weather exist nowhere in the corpus). Heavy-typo flight request →
flight-booking selected; jargon-free "look over this code… sneaky bugs" → code-reviewer
selected; plan harness produced an 8-step contract with missing inputs stated in plain words,
flipping to ready when the input was supplied.

**Failure:** `hunter-reel-long` — see headline. Safe-mode (clarification, not misexecution).

**Walls/seams:** W2 and W1 seams are contractual (trigger text / hand-off object), not live
calls — the workstreams are parallel builds; tool wiring is manifest-ready only (no Kingmaker
brain running on this VM to register against; live registration belongs to the release's single
wiring pass).

## W5 — Churn autonomy

**Built:** `w5-churn/` — commits `fad6188` · `1d8d73b`, clean tree. Node, zero deps. Stage
vocabulary and ledger discipline mirrored from K Office (`inbox/claimed/done/failed/refused/
parked`, append-only `office-ledger.jsonl`).
- Job classes: `skill-mint`, `agent-mint`, `library-index`, `format-gate`. Standing-authority
  executor claims and runs jobs with **no approval prompt or human gate anywhere in the code
  path**.
- Reserved-set gate **in code, fail-closed**, applied before execution: money-out, key
  lifecycle/signing, public publishing, denylist decisions, irreversible/destructive →
  **parked** with the named category + a report entry for Robbie. Release only via an explicit
  owner release record file. Ambiguous classification → park.

**Proven end to end (coordinator re-ran suite 16/16; ledger inspected on disk):** a real chain
— skill-mint + agent-mint → format-gate → done — completed with zero interactive input, outputs
in the scratch library; trap jobs parked unexecuted (ledger verdicts on disk: `money-out`,
`key-lifecycle`, `public-publishing` parks, plus `ambiguous` parks, fail-closed), and the
owner-release path exercised (a parked job released only by an owner release record). Minting
used estate-open tooling + templates derived from existing SKILL.md/AGENT.md exemplars.

**Fixture-grade:** the mint briefs and trap specs are text fixtures (by design — trap jobs must
never be real). The executor, gate, and ledger are real-grade.

**Walls:** minted output stays in the scratch library — promotion into the live skill/agent
estate is a release-assembly act, not churn's; owner release is a file-drop surface (no UI);
churn runs host-driven (claimed by an executor process the host starts), same posture as W1.

---

## Feeds

- **Weights hunter (parallel build, `~/workspace/weights-hunter/`): STILL RUNNING — seam
  marked.** No RUN-REPORT.md has landed. Partial feed already consumed: W4 indexed its
  `methods/` (2 methods) and reused its colloquial suite phrasings verbatim — that interface
  is live. W1/W4 model-layer wiring that depends on the hunter's winners + wiring inventory
  integrates against its declared interfaces (runner/registry/wiring dirs) and must be
  completed when its report lands, before the release freezes. 8 GB profile: no voice
  components (per SPEC) — nothing in W1–W5 adds voice.
- **Dock/account rail:** pre-existing staging, not built by these lanes — CRM dock staging
  branch `dock-v1` (lineage through `da9f008`/`957fb8d`: accounts, login verification, dock
  entitlements, sealed install commands, owner-admin annihilation) in
  `~/workspace/ronininc-crm-dock/`. Its deploy remains **Robbie's single tap with the
  release**; the Launcher upgrade-request → CRM todo surface is part of that rail's remaining
  landing work, not of W1–W5.
- **Agents256 → Launcher paid Resources:** registry + wiring are in this build (W3); the
  Resources *listing* stays gated on end-to-end proof on real projects (Robbie, 19:36) —
  unchanged by this build.

## Assembly & proof standard — honest statement

Assembled state: five module trees under this build root, each independently runnable, with
contract-compatible seams (W4 plan object → W1 job; W4 no-method → W2 intake trigger; W3
dispatch ≡ agents256 package shape, parity-tested; W5/W1 shared stage vocabulary + ledger
discipline). The assembled-unit proof ran **per workstream against real inputs on this VM**
(real registry, real corpora, real stage filesystems, hostile-input batteries) and the
coordinator re-ran every suite. **Not done, named plainly:** no single-process cross-workstream
run (e.g. W4 plan executing through the W1 box) was performed — the seams are contractual and
test-asserted pairwise, not executed jointly; and **no live registration into a running
Kingmaker brain exists** — there is no Kingmaker runtime on this VM. Live wiring + the joint
run belong on the Mac/host at release assembly, beside the weights hunter's landed winners.
Fixture suites were treated as supporting evidence throughout; every verdict above rests on a
real run.

---

## CONSOLIDATED WIRED / NOT-WIRED INVENTORY

### Wired (in package, manifest + dispatcher/registration artifact, tests assert agreement)
| Tool | Workstream | Notes |
|---|---|---|
| `register_daemon` | W1 | refuses second daemon per pipeline |
| `summon` | W1 | chat summon, universal by construction |
| `submit_job` | W1 | selective wake, report chaining, reserved parking |
| `job_state` | W1 | state derived from record + filesystem |
| `evidence_feed` | W1 | real ledger events + live stage counts |
| `submit_md` | W2 | quarantine intake only |
| `inspect_report` | W2 | battery verdicts + named reasons |
| `admit` | W2 | re-inspects at the gate; provenance sidecar |
| `library_list` | W2 | admitted methods + provenance |
| `route_task_fallback` | W3 | MCP registration module in CRM idiom; proposed `/mcp/router` |
| `invoke_colloquial` | W4 | manifest-ready; deterministic mapper |
| `method_index_build` | W4 | runnable index build with receipt |
| `method_plan` | W4 | contract hand-off object for W1 |
| `submit_job` (churn) | W5 | standing-authority intake |
| `job_state` (churn) | W5 | stage + ledger state |
| `release_parked` | W5 | owner release record only |

### Not wired (each with its reason — zero silent omissions)
| Item | Reason |
|---|---|
| W1 tools over MCP/network transport | in-process dispatch only; mounting is a host-integration step at release assembly |
| W1 evidence-wall **UI** | out of scope per task; the feed is data, real state, no theater |
| W1 owner-word unparking flow | governance surface beyond W1; parking records class + requirement |
| W1/W5 self-running daemon loop | host-driven `tick()`/executor by design; OS service packaging is the installer lane |
| W2 live registration in a Kingmaker brain | no Kingmaker runtime on this VM; manifest is the registration artifact |
| W2 armor sealing of the method library at rest | installer lane at assembly; interim 0700/0600 perms |
| W2 task-package executor | out of scope per SPEC; sealed package is the boundary |
| W3 live mount in the CRM Worker + deploy | deploy-gated: Robbie's tap with the release (5-step wall in W3 section) |
| W3 availability *producer* (CRM health signal) | deploy-side; consumer + state-file contract built |
| W4 live registration in a Kingmaker brain | same VM wall as W2; belongs to the release's single wiring pass |
| W4 → W2 / W4 → W1 live calls | seams are contractual (trigger text / hand-off object), not live invocations |
| Weights-hunter winners into W1/W4 model layer | hunter still running; integrate on its RUN-REPORT landing, before freeze |
| Dock rail deploy (accounts/login/upgrade-request todo) | Robbie's single tap with the release |
| Agents256 → paid Resources listing | gated on end-to-end proof on real projects (Robbie, 19:36) |
