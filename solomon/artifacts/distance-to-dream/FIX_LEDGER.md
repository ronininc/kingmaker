# Phase 3 — Declared-Proof Matrix Fix Ledger (round 3)

Fresh clone of `ronininc/TSS`. Doctrine: **NO FAKE PASS** — a proof is PASS only at
genuine process exit 0; an honestly host/env-bound proof is **DEFERRED**, never forced
green; assertions are never weakened.

Judged by **exit code only**. Every `now` status below was re-observed by re-running the
proof alone after the change.

| id | was | now | category | one-line reason |
|----|-----|-----|----------|-----------------|
| `server:test:inquiry-pipeline` | FAIL | **PASS** | CODE-FIX | Native retrieval's target was denied by the LOCAL egress allowlist (synthetic `403 "host not in allowlist"` for `en.wikipedia.org`). `performGovernedInternetAcquisition` treated that returned-status denial as *internet unreachable* and flipped the operator's **global** Online Mode OFF, which then blocked the **same request's** approved Perplexity connector lane via the resulting SAFE_LOCAL posture (and poisoned the next request). Fix: a returned status (a reachable 4xx/5xx **or** a local governance 403) is not "the fetch itself failed" — it fails *this turn only*; genuine unreachability still throws to the catch and still disables. → GIP-05/06 now pass, suite **9/9** (exit 0). Only product source edited; **no test touched**. |
| `root:test:live-web-workspace` | FAIL | **PASS** | ENV-PROVISION | Install-ordering: imports `app/src/**` (react/vite) which live in `app/node_modules`, absent on a root+server-only clone (`MODULE_NOT_FOUND`). Provisioned the app workspace (`npm --prefix app install`) → **15/15** genuine PASS. Not a defect. |
| `root:test:engine-startstop` | FAIL | **PASS** | ENV-PROVISION | Imports `app/src/dashboard/activeEnginesStore` (react). Same app-workspace ordering; provisioned → PASS. |
| `root:test:source-portal` | FAIL | **PASS** | ENV-PROVISION | Imports `app/src/dashboard/*`. Same; provisioned → PASS. |
| `root:test:evidence-panel-live-source` | FAIL | **PASS** | ENV-PROVISION | Uses `--tsconfig app/tsconfig.json`; needs app deps. Provisioned → PASS. |
| `root:test:engine-activation-graph` | FAIL | **PASS** | ENV-PROVISION | Uses `--tsconfig app/tsconfig.json`; needs app deps. Provisioned → PASS. |
| `root:test:solomon-console-routing` | FAIL | **PASS** | ENV-PROVISION | Imports `app/src/dashboard/solomonConsole`. Provisioned → PASS. |
| `root:launch:test` | FAIL (127) | **PASS** | ENV-PROVISION | `vite: not found` without app deps. Provisioned → PASS. |
| `root:test:completion-sprint-checkpoint` | FAIL | **DEFERRED** | ENV-PROVISION → HOST | Its "app production build" sub-check exited 127 (no vite) on the raw clone → FAIL. With app deps present it exits **2** (honest self-skip) because only `final storage governance` self-skips on absent **ffmpeg** → DEFERRED, 52/53 checks pass. Not forced green. |
| `server:test:all` | FAIL | FAIL (disclosed) | DISCLOSED | Aggregate of 296 suites. Red because of **9 genuine sub-suite regressions** + **5 cwd/aggregate artifacts** (pass individually from repo root) + **1 host-bound** live-internet-synthesis. Not code-fixed this round — see "Remaining surface" below. Not faked, not skipped. |
| `server:test:all:core` | FAIL | FAIL (disclosed) | HOST/ENV + DISCLOSED | Same underlying suites; additionally exceeds the matrix's 180s per-proof budget in this sandbox (the un-gated set runs ~244s here; `server:test:all` gets a 900s budget, `:core`/`:gated` get the default). |
| `server:test:all:gated` | FAIL | FAIL (disclosed) | HOST/ENV + DISCLOSED | Same as `:core`. |

## Remaining surface inside the `server:test:all` rollups (honest disclosure)

The fresh full-matrix confirmation **revealed** a rollup failure surface that a
proof-by-proof matrix cannot see: 14 suites that live **only** inside `tests/run-all.ts`
(they have no standalone `test:<name>` matrix entry). Triaged by re-running each one both
inside the aggregate and standalone from the repo root:

**5 cwd/aggregate artifacts — NOT product defects** (pass at exit 0 when run from the repo
root; fail only inside `test:all`, which `run-all.ts` spawns with `cwd = server/` while
these suites resolve repo-root-relative paths via `process.cwd()`):
`HEALTH-SELF-ASSESSMENT-MOUNT`, `HERMES-SANDBOX-WRAP-READABLE`, `BACKEND-ADOPT-NONCE`,
`KOKORO-TTS-LANE`, `MAIN-ADOPT-IDENTITY`. Left as-is rather than modifying the aggregate
harness (a `cwd` change risks the other ~280 suites).

**1 host/env-bound** (→ DEFERRED-class, not a code defect): `INTERNET-SYNTHESIS` —
generates a *live* internet-synthesis artifact (SearXNG discovery + native outbound fetch);
no live outbound / SearXNG in this sandbox.

**1 test-infra coverage gap** (meta-gate): `AGGREGATE-GATE-COVERAGE` — reports **63 new
"dark" suites** added by recent merges that are neither wired into `run-all.ts` nor listed
in `known-dark.txt`. Real coverage debt, not a runtime-capability defect.

**1 tooling artifact**: `CONVERSATION-TERMINAL-FEED` — tsx `load` hook
`ERR_INVALID_RETURN_PROPERTY_VALUE` (module-resolution), not a product assertion.

**6 genuine capability regressions** (fail from any cwd — real defects the fresh matrix
surfaced; NOT fixed this round to avoid fragile changes in unfamiliar, security-sensitive
subsystems):
- `TURN-FEED-CROSS-TENANT` — "a cross-tenant publish must be dropped, not appended" (tenant isolation)
- `GOVERNED-CONVERSATION-HARDENING` — "the lane must not PREFER the cloud tier for user text" (privacy routing)
- `LEARNED-SEARCH-RECALL` — LA-01 "a remembered ANSWER recalls its full synthesis"
- `EVALUATE-CACHED-SOURCES` — CACHE-02 / CTL-01 cached-source binding
- `KNOWLEDGE-PROVISION-HONESTY` — "must emit an 'incomplete' phase for a partial library; saw ['error']"
- `REASONING-SCAFFOLD-COMPOUND-FOOTNOTES` — compound RANGE footnote `[2-3]` not stripped from composed answer

These six are the honest, code-fixable next-round backlog. They are disclosed here rather
than hidden behind the green individual-proof count or a forced aggregate pass.

---

# Phase 4 — Hidden Aggregate Regressions Closed (round 4)

Continues PR #124 on a fresh clone (branch stacked on `cloud/phase3-matrix-dream-20260827`).
Same doctrine: **NO FAKE PASS** — PASS only at genuine process exit 0; assertions never
weakened; the fix is always in **product code**. Round 3 disclosed six genuine capability
regressions living **only** inside `tests/run-all.ts` (no standalone `test:<name>` entry, so
the proof-by-proof matrix is blind to them). Round 4 **fixed four cleanly** and re-proved each
green **both** standalone from the repo root **and** inside the aggregate. The other two —
`TURN-FEED-CROSS-TENANT` and `EVALUATE-CACHED-SOURCES` — were fixed but the fixes were
**REVERTED** after a second Codex PR review round showed each introduced a real security
regression (a pre-claim live-feed DoS; stale same-source evidence reuse). Rather than ship a
security regression to keep a suite green, both files were reverted to the phase-3 baseline (no
DoS, no stale-reuse, no *new* regression) and remain the honest backlog — a correct fix for each
needs a broad refactor of the sensitive feed / evidence-provenance subsystems, exactly the
fragility phase-3 flagged. See the reverted rows and the not-fixed note. Honesty over a green count.

**Hard invariant — agentic graph loop:** `test:solomon-runtime-loop`
(`SOLOMON_RUNTIME_LOOP · 21 events from grounded voice objective to verified manipulatable
result`) exit **0 BEFORE** any change and exit **0 AFTER** every fix. Never regressed.

For every test file touched below: `git diff <base> -- <test>` is **empty** — no assertion
weakened, no test skipped. All fixes are in product source; `server` `tsc --noEmit` exits 0.

| id | was | now | category | root-cause → product fix (exit-code cited) | test weakened? |
|----|-----|-----|----------|--------------------------------------------|----------------|
| `TURN-FEED-CROSS-TENANT` | FAIL (exit 1) | **REVERTED — stays FAIL** | SECURITY / tenant-isolation | Fixed by restoring a claim-once ownership guard on the bare/local turn-feed path (first tenant to register owns it; a foreign re-registrant's bare publish is dropped). **Codex review P2** correctly showed this is a **pre-claim live-feed DoS**: an attacker who pre-registers a guessed `conversationId` becomes the owner, so the real operator's own bare feed events (`runGovernedConversationTurn`'s ~20 `heard`/routing publishes, all bare) are then dropped — a global plain-id ownership guard is unsafe for tenant-scoped feeds. A correct fix threads the authoritative tenant through every bare feed publisher (an explicit-publisher refactor). Per NO FAKE PASS, `server/src/runtime/turn-feed.ts` was **reverted to the phase-3 baseline** — no DoS, no *new* regression; the suite stays red as the honest backlog. `turn-feed`, `conversation-feed-tenant-scope` and consumers are green at baseline. | No (diff empty) |
| `GOVERNED-CONVERSATION-HARDENING` | FAIL (exit 1) | **PASS** (exit 0, 8/8) | PRIVACY / routing | `stableKnowledgeReasoningOptions` set `preferNim: true` for arbitrary user text, relying on a single downstream gate to keep it local — a standing zero-egress hazard ("the lane must NOT prefer the cloud tier for user text"). Fix in `server/src/runtime/governed-conversation-service.ts`: `preferNim: false` — local-first, zero-egress; the lane's own options never express a cloud preference, defence-in-depth at both layers. | No (diff empty) |
| `LEARNED-SEARCH-RECALL` (LA-01) | FAIL (exit 1) | **PASS** (exit 0, 18/18) | RECALL / durability | The durable ANSWER store's `safeTenant` fail-opened for the canonical local-first `primary` tenant (no formal tenant row in single-operator mode), so `rememberLearnedAnswer('primary', …)` returned `{stored:false}` and recall missed — Solomon **forgot every answer** in default mode. Fix in `server/src/runtime/learned-search-store.ts`: recognize `LOCAL_PRIMARY_TENANT` as an always-valid cache partition; recall now returns the complete stored synthesis (`la1.answer.answer === ANSWER.answer`). Still tenant-partitioned (LA-03b/LA-04 isolation green). Sibling `grounding-recall-provenance` exit 0. | No (diff empty) |
| `EVALUATE-CACHED-SOURCES` | FAIL (exit 1, 5/7) | **REVERTED — stays FAIL** | CACHE / source-binding | Fixed CACHE-02 (the capability regression: a source BOUND to the current query, its url stamped into the request by the acquisition, was dropped by a lexical topical floor when its snippet paraphrased the subject) by making url-identity DIRECT for a bound source in the collect gate and `toSourceMaterial`. **Codex review P1** correctly showed this over-trusts: `requestedSourceUrlsFromRequest()` also reads urls from the raw **query text** and `structuredInputs`, not just acquisition-stamped ones, and `hasVerifiedSourceMaterialForRequest()` runs before fetch — so a later question mentioning the same/root-domain url reuses **stale same-source evidence** without a topical check. A correct fix reserves url-DIRECT for urls stamped by the *current* acquisition (provenance tracking). Per NO FAKE PASS, `server/src/runtime/source-attribution.ts` was **reverted to the phase-3 baseline** (safe topical floor) — no stale-reuse, no *new* regression; CACHE-02 + CTL-01 stay red as the honest backlog. `source-attribution` (20/20) and consumers are green at baseline. | No (diff empty) |
| `KNOWLEDGE-PROVISION-HONESTY` | FAIL (exit 1) | **PASS** (exit 0) | HONESTY / provisioning | `runKnowledgeProvision` emitted `phase:'error'` (INSUFFICIENT_DISK) before the honesty check: `diskPreflight` scaled its ~40 GB working-set estimate by `(missing + stale)`, and the shard-usability check marks a one-byte seed shard stale, inflating a one-field top-up to the full 40 GB. Fix in `desktop/knowledge-provision.mjs`: scale by truly MISSING (absent) fields only — a stale shard is a top-up covered by the 4 GB disk floor, not a fresh multi-GB download. The run now reaches the honest `phase:'incomplete'` for a partial library. Siblings `knowledge-provision-required-receipts`, `knowledge-provision-shard-validate`, `index-knowledge-reindex-stale` exit 0. | No (diff empty) |
| `REASONING-SCAFFOLD-COMPOUND-FOOTNOTES` | FAIL (exit 1) | **PASS** (exit 0) | COMPOSITION / footnotes | `stripSourceMarkers` removed single `[n]` markers but left compound source-native footnotes (`[2-3]`, `[4,5]`, `[4, 5]`), which collided with the composer's own mapped `[n]`. Fix in `server/src/intelligence/reasoning-scaffold.ts`: also strip a standalone **two-element** citation pair/range of ≥1 integers, while preserving data brackets — `[0, 1]` (interval, contains 0), `[0.5]` (decimal), `beta[1]` (subscript), and (after Codex review P2) a **three-or-more** element list/vector/matrix (`[1, 2, 3]`, coordinate triples) verbatim. Siblings `synthesis-composer` (13/13), `counter-search-label` exit 0. | No (diff empty) |

**Not fixed this round (honest):** `TURN-FEED-CROSS-TENANT` and `EVALUATE-CACHED-SOURCES` —
both fixed then **reverted** (see the reverted rows above) because each fix shipped a real
security regression (a pre-claim live-feed DoS; stale same-source evidence reuse). Their correct
fixes need broad refactors of the sensitive feed / evidence-provenance subsystems and stay the
honest backlog — reverted to the phase-3 baseline, no security regression shipped. The
3 `server:test:all`
rollups may stay red (aggregate/180s-timeout); the 5 cwd/aggregate harness artifacts
(`HEALTH-SELF-ASSESSMENT-MOUNT`, `HERMES-SANDBOX-WRAP-READABLE`, `BACKEND-ADOPT-NONCE`,
`KOKORO-TTS-LANE`, `MAIN-ADOPT-IDENTITY` — pass from repo root, changing the harness risks
~280 suites); `INTERNET-SYNTHESIS` (host-bound live outbound/SearXNG → DEFERRED);
`AGGREGATE-GATE-COVERAGE` (63 dark suites) and `CONVERSATION-TERMINAL-FEED` (tsx load-hook
tooling) — coverage/tooling debt. None forced green.

---

# Phase 5 — Secure refactor of the 2 reverted regressions (round 5)

Fresh clone of `ronininc/TSS`; base = `main` (#124 round 3 and #125 round 4 both merged).
Doctrine unchanged: **NO FAKE PASS**, judged by **exit code only**, host/env-bound = DEFERRED,
no assertion weakened, **no security regression shipped to green a suite**. This round re-attacks
the two regressions round 4 fixed then **reverted** after Codex found each shipped a real
vulnerability — fix each at the root *without* the vulnerability, or leave it **honestly red**
(a truthful "not safely fixable yet" is the intended success, not a failure).

**Hard invariant — agentic graph loop:** `test:solomon-runtime-loop`
(`SOLOMON_RUNTIME_LOOP PASS · 21 events from grounded voice objective to verified manipulatable
result`) exit **0 BEFORE** any change and exit **0 AFTER** every change. Never regressed.

For every test file: `git diff origin/main -- <test>` is **empty** — no test touched. All fixes
are in product source; `server` `tsc --noEmit` exits 0.

## Target 1 — TURN-FEED-CROSS-TENANT → **LEFT_RED (honest; not safely fixable this run)**

- **The attack it must defend.** A cross-tenant publish to a guessable `conversationId` must be
  dropped, never appended to the victim's buffer or read back by the victim.
- **Why round 4 was reverted.** Its claim-once / first-registrant ownership created a **pre-claim
  live-feed DoS**: an attacker pre-registering a guessed `conversationId` becomes owner and
  permanently locks the legitimate operator's bare feed events out. **Forbidden this round:** any
  first-come / claim-once ownership.
- **Root analysis (why no safe fix satisfies the suite).** `tests/turn-feed-cross-tenant/run.ts`
  drives the **untenanted bare API**: `registerTurnConversation(id, tenant)` then
  `publishTurnEvent(id, …)` **with no tenant argument**, and asserts (XT-01) a foreign tenant's
  bare publish returns `null` and `recentTurnEvents(id)` (the local namespace) holds only the
  owner's events, and (XT-03) the owner can still publish after the hijack. The *only* state that
  distinguishes "drop tenant-b" from "allow tenant-a" is that tenant-a acted **first** — so any
  implementation that passes these assertions must record **first-come / claim-once ownership on
  the bare path**, which *is* the reverted pre-claim DoS. There is no non-claim-once code that
  satisfies the suite, and weakening the test is forbidden (`git diff` must be empty). Therefore a
  genuinely safe fix is **not reachable** this run.
- **What was done.** `server/src/runtime/turn-feed.ts` kept at the phase-3/main baseline
  (`git diff origin/main` **empty**). The baseline is already the safe tenant-keyed design: the
  effective storage key is `${tenant}␟${conversationId}`, and the **production** read/write path is
  structurally tenant-scoped — `recentTurnEventsForTenant` / `subscribeTenantScopedTurnFeed` bind
  to the **authenticated** `boundTenantId`, and every request-driven publisher passes its
  request-bound `tenantId` — so **no real cross-tenant read or denial exists** on the request path.
  The residual is only that the *unit suite* exercises the bare API with two competing tenants, a
  shape production never takes.
- **Adversarial self-check (ledgered).** "Can an attacker who guesses or pre-registers a
  `conversationId` (a) deny the legitimate operator their own feed events, or (b) read another
  tenant's events?" On the production explicit-tenant path: **NO** to both — A's feed is key
  `A␟id`, B's is `B␟id`; B can neither write into nor read `A␟id`. The bare-API claim-once guard
  that the suite demands would answer **YES to (a)** (the DoS) — which is exactly why it is not
  re-added.
- **Finding.** The suite's assertions encode the very claim-once pattern the review rejected. A
  truly safe green would require *both* threading the authoritative tenant through every bare
  publisher *and* rewriting the suite to the tenant-keyed API — a test change out of scope here.
- **Exit codes.** `tests/turn-feed-cross-tenant/run.ts` exit **1** (unchanged, honest).
  Siblings green: `turn-feed` exit 0, `conversation-feed-tenant-scope` exit 0,
  `conversation-turn-tenant-binding` exit 0. **No test weakened.**

## Target 2 — EVALUATE-CACHED-SOURCES / CACHE-02 → **FIXED_SAFE**

- **The attack it must defend.** A source **bound to the current query** — fetched for THIS request
  by the acquisition, its url stamped into the request this turn — must be retained even when its
  snippet paraphrases the subject (the lexical topical floor wrongly dropped it).
- **Why round 4 was reverted.** It made url→DIRECT **unconditionally**, over-trusting urls that came
  from the query text / `structuredInputs` / user input, so a later question merely mentioning the
  same url reused **stale same-source evidence**. **Forbidden this round:** trusting any url from
  user input / query text / a prior turn as provenance.
- **Root-cause fix (provenance-scoped binding).**
  - `server/src/runtime/governed-inquiry-pipeline.ts`: the acquisition now stamps the exact urls it
    **fetched this turn** into a **distinct** `structuredInputs.acquisitionFetchedUrls` channel — in
    the SAFE_LOCAL lane (`fetchedUrls`, never merged with prior/user `sourceUrls`) and the direct
    lane (the proof records + discovery target). `prepareGovernedInquiry` **strips** any incoming
    `acquisitionFetchedUrls` at intake, so a client cannot forge provenance.
  - `server/src/runtime/source-attribution.ts`: new `acquisitionFetchedSourceUrlsFromRequest` reads
    **only** that channel; `assessRelevance` grants **DIRECT-by-provenance only** to a url in it and
    bypasses the topical floor only there. Every other url — user input, query text,
    `structuredInputs`, a prior turn — still goes through the lexical topical floor unchanged.
- **Adversarial self-check (ledgered).** "Does my DIRECT path trust any url from user input, query
  text, `structuredInputs`, or a prior turn — rather than strictly THIS turn's acquisition fetch?"
  **NO.** Proved by an adversarial run: (A) a stale `nature.com` record named in
  `structuredInputs.sourceUrl` for an off-topic coffee query is **dropped** by the topical floor
  (not reused); (B) a **forged** `structuredInputs.acquisitionFetchedUrls` is **stripped** at intake
  and the stale source never surfaces end-to-end. Self-check **DEFENDED**.
- **CTL-01 (sibling sub-assertion) → LEFT_RED (expected).** CTL-01 demands the UNBOUND internet path
  **surface** the tenant's stale prior-turn records — incompatible with the topical-relevance
  keystone (TB-01): the topical floor correctly drops off-topic stale records even unbound, so they
  never surface. TB-01 and the topical gate were **not** weakened to green it. **Finding:** CTL-01
  is arguably a wrong control expectation (it demands the very leak the keystone prevents).
- **Exit codes.** CACHE-02 assertion **PASS** standalone (`quantum evidence = nature.com +
  arxiv.org`) **and** inside `npm run test:all` (`SOLOMON_TEST_ONLY=EVALUATE-CACHED-SOURCES,…`).
  The suite overall exits **1** only on the intentionally-red CTL-01. Consumer sweep green:
  `source-attribution` **20/20** (incl. SRC-16, SRC-08 — stale/irrelevant reuse still rejected),
  `source-attribution-token-boundary`, `answer-evidence`(+`-server`), `answer-grounding`,
  `decision-engine-grounding`, `internet-discovery-relevance`, `inquiry-engine`,
  `grounded-response-packet`, `grounded-proposal`, `structured-source-mapping`,
  `mempalace-source-extraction`, `reach-out-guard`, `answer-composition/-depth-mempalace`,
  `companion-answer-quality`, `grounded-evidence-workspace`, `persistent-answer-learning` — all
  exit 0. `INTERNET-SYNTHESIS` is host-bound (fails identically on `origin/main`) → DEFERRED.
  **No test weakened; no security check loosened.**

## Round 5 — on the record

The task's bar was explicit: fix the two reverted regressions at the root **with no security
regression**, or leave them **honestly red** — a truthful "not safely fixable yet" is success.
Result: **one fixed safely, one left red.** CACHE-02 is closed with provenance-scoped binding that
trusts *only* this turn's actual fetch, proved by an adversarial self-check to close the round-4
stale-reuse without over-trusting any user-supplied or prior-turn url. TURN-FEED-CROSS-TENANT is
left at the safe baseline because its bare-API assertions can only be met by the first-come /
claim-once ownership that *is* the reverted DoS — re-shipping the vulnerability or weakening the
test was refused. Nothing shipped broken. The agentic graph loop is exit 0 before and after; every
touched test's `git diff origin/main` is empty; `tsc --noEmit` exit 0. The matrix's standalone
gate is structurally blind to both run-all-only targets, so a full regeneration was not forced in
this network-restricted sandbox (host-bound egress would inflate FAILs with environment artifacts,
not regressions); no-standalone-regression was confirmed by the targeted re-proof and the broad
consumer sweep above.

---

# Phase 6 — Close the AGGREGATE-GATE-COVERAGE blind spot (round 6)

Fresh clone of `ronininc/TSS`; base = `main` (#124/#125/#126 merged). **Primary deliverable:
VISIBILITY, not zero fails.** Doctrine unchanged: PASS only at genuine exit 0; host/env-bound =
DEFERRED; no assertion weakened; **no suite blanket-dumped into `known-dark.txt` to fake coverage.**

## The blind spot (the same one Phase 3–5 kept hitting, now measured and closed)

Phase 3 already flagged it: suites that live **only** inside `tests/run-all.ts` with no standalone
`test:<name>` entry are invisible to the per-proof declared-proof matrix, and — worse — a runner on
disk that is in *neither* `run-all.ts` *nor* `known-dark.txt` is invisible to **both** the aggregate
and the matrix. The meta-gate **AGGREGATE-GATE-COVERAGE** (`tests/aggregate-gate-coverage/run.ts`)
exists to catch exactly this: it enumerates every `tests/<dir>/run.{ts,mjs}` on disk and FAILs if any
is neither wired nor allowlisted. It reported **63 NEW dark suites** and exited **1**. That set of 63
is precisely where a regression could hide from the per-proof count — the mechanism that let six real
regressions stay hidden in earlier rounds until an aggregate happened to surface them.

- Gate BEFORE: **FAIL** (exit 1) — `63 NEW dark suite(s)`; wired 293 / known-dark 345.
- Gate AFTER: **PASS** (exit 0) — `356/698 runners gated`; wired 356 / known-dark 342; 0 new dark.

## Disposition of the 63 — all (A) WIRED IN, zero (B) allowlisted

| id / group | was | now | category | one-line reason |
|----|-----|-----|----------|-----------------|
| 47 suites that already had a `test:<name>` matrix proof | dark (not in run-all) | **wired** | (A) RUN-ALL WIRING | Already first-class matrix proofs; only missing from `run-all.ts`. Added as run-all suites so the aggregate covers them too. All PASS standalone. |
| 16 suites with **no** standalone proof | dark + matrix-invisible | **wired + new proof** | (A) NEW MATRIX PROOF | The true blind spot. Each gained a `test:<name>` script → first-class matrix proof. **inventoryCount 598 → 614** (+16). 15 PASS, 1 FAIL (`apps-route`, below). |
| `apps-route` | dark | **wired, FAIL (disclosed)** | (A) + SURFACED-RED | Stale test: mounts `appsRouter` bare and expects an **unauthenticated** `POST /appforge/build` → 200. The route is correctly hardened — paid artifact producers require an entitled session → **401** for a guest — a contract already proven by the wired, passing `apps-entitlement` suite (guest build → 401, no ZIP). Not weakened, not force-greened, not un-wired. |
| 0 suites | — | — | (B) KNOWN-DARK | **None.** Every one of the 63 is independently runnable and non-host-bound (each verified by a direct standalone run), so allowlisting any would be the forbidden fake coverage. |

**known-dark hygiene:** pruned **3 stale** entries the gate flagged as now wired-or-removed —
`autonomous-repair` (off disk), `mission-runtime-events`, `turn-feed` (both wired earlier).
known-dark 345 → 342. No entries added.

## Newly-surfaced fail (honest disclosure, not hidden)

- **`apps-route` → FAIL (exit 1), DISCLOSED.** Root cause is a **stale test**, not a product
  regression. `tests/apps-route/run.ts` mounts `appsRouter` with no optional-auth middleware and no
  session, then asserts `POST /api/apps/appforge/build` returns 200 — pre-hardening behavior the
  security refactor deliberately removed (the paid ZIP/CSV producers now require `requireEntitledSession`
  → 401 for a guest). The **wired, passing `apps-entitlement` suite** already proves the correct
  contract (guest build → 401). **Fix left for a follow-up (out of scope: it touches a test):** correct
  the `apps-route` harness to mount with the optional-auth seam and present an entitled session for the
  artifact-producer calls (mirroring `apps-entitlement`), so `build → 200` on the legitimate path while
  the guest-401 contract holds. The security route is left untouched.

## Matrix — full fresh regeneration this round

`node scripts/solomon-declared-proof-matrix.mjs` was run to completion.

- **before:** 500 PASS / 3 FAIL / 95 DEFERRED · inventory **598** (round-5 after).
- **after:** 515 PASS / 4 FAIL / 95 DEFERRED · inventory **614** · `releaseReady:false`.
- The before→after delta is **exactly the +16 wired proofs**: **+15 PASS** and **+1 FAIL**
  (`apps-route`). DEFERRED is unchanged (host-bound proofs such as `INTERNET-SYNTHESIS` correctly
  self-skip to DEFERRED here, not FAIL).
- The 4 FAILs: `root:test:apps-route` (the one real newly-surfaced code fail, disclosed above) and
  the three `server:test:all` / `:all:core` / `:all:gated` rollups — the same aggregate rollups that
  were red in round 5 (host-bound egress + the matrix's per-proof time budget), now additionally
  carrying the `apps-route` red. Disclosed, not faked, not forced green.

## Invariant & doctrine

- **Agentic graph loop** `test:solomon-runtime-loop` — *"SOLOMON_RUNTIME_LOOP PASS · 21 events from
  grounded voice objective to verified manipulatable result"* — exit **0 BEFORE** and **0 AFTER**.
- No test assertion weakened; no test skipped; no security gate loosened; **no suite dumped into
  known-dark to buy a green** (net 0 added). One surfaced FAIL disclosed, never hidden.

---

# Phase 7 — Fix the apps-route stale test + fresh matrix confirmation (round 7)

Round 6 lit up 63 previously-dark suites and, under the new light, honestly surfaced exactly one
red — `APPS-ROUTE` — diagnosed it as a **stale test** (not a product regression), and named the
precise fix, left for follow-up. This round applies that fix, properly, and re-confirms the full
matrix.

## Target — APPS-ROUTE (`root:test:apps-route`) → **FIXED (test-harness fix; product route UNCHANGED)**

**On inspection: the ROUTE is correct, the TEST was stale.** `server/src/routes/apps.ts` hardens the
two paid artifact producers — `POST /api/apps/appforge/build` (a ZIP) and `POST /api/apps/leadengine/run`
(a CSV) — behind `requireEntitledSession`: an unauthenticated guest is refused **401 `auth_required`**
with **no** artifact, before any capability runs. This is exactly the contract the wired, passing
`apps-entitlement` suite already proves (guest build → 401, no ZIP; free tier → 402; entitled → reaches
the handler). The stale `tests/apps-route/run.ts` mounted `appsRouter` with **no auth seam** and drove
every call as a guest, then asserted an **unauthenticated build → 200** — pre-hardening behavior the
security refactor deliberately removed. So the bare test could only ever hit the `401` it did not expect:

```
AssertionError [ERR_ASSERTION]: build returns 200
401 !== 200   at tests/apps-route/run.ts:38   (exit 1)
```

**The fix is entirely in the test harness.** `tests/apps-route/run.ts` now mounts the **same
optional-auth stub** the passing `apps-entitlement` suite uses — `req.solomonAuthSession` is populated
only when the caller presents the `x-test-session: entitled` marker, mirroring the real
`optionalAuthSessionMiddleware`. The proof now asserts the **actual hardened behavior**, cross-checked
against `apps-entitlement`:

- **Guest gate (a security assertion ADDED):** a guest `build` **and** a guest `leadengine/run` are
  each rejected **401** with no `zipBase64` / `csvBase64` — the paid artifact never leaks to a guest.
- **Live capability behind the gate (entitled caller):** plan → app-spec (guest-reachable, 200);
  entitled build → **200** with a real downloadable `.zip` (verified `PK\x03\x04` signature);
  FCRA-regulated intent → **422** hard-block at the route; missing fields → 400 at the handler.

**Nothing weakened.** No security assertion was removed — one was **added** (guest→401 for both
producers). The product route `server/src/routes/apps.ts` was **not touched**. This is a test-harness
fix, not a route change.

**Exit codes — genuine PASS, before and after:**

| check | before | after |
| --- | --- | --- |
| `npm run test:apps-route` (standalone) | **exit 1** (`401 !== 200`) | **exit 0** (`APPS_ROUTE PASS`) |
| `SOLOMON_TEST_ONLY=APPS-ROUTE npm run test:all` (inside `server:test:all` aggregate) | FAIL | **exit 0** (`RESULTS: 1 passed … BUILD: PASS`) |

**Consumer sweep — no regression (all exit 0):** `apps-entitlement`, `apps-payment-entitlement`,
`apps-plan-ratelimit`, `apps-artifact-concurrency`, `apps-leadcount-validation`.
**`tsc --noEmit` clean** (server). Also updated the one-line `APPS-ROUTE` suite description in
`tests/run-all.ts` to match the new assertions (exit-code judgement is unchanged — `classifySuiteExit`).

## Matrix — full fresh regeneration this round

`node scripts/solomon-declared-proof-matrix.mjs` was run to completion.

- **before:** 515 PASS / 4 FAIL / 95 DEFERRED · inventory **614** (round-6 after, main tip).
- **after:** **516 PASS / 3 FAIL / 95 DEFERRED** · inventory **614** · `releaseReady:false`.
- The before→after delta is **exactly `apps-route` flipping FAIL → PASS** (+1 PASS, −1 FAIL).
  DEFERRED (95) and inventoryCount (614) are unchanged — no suite added, none re-classified.
- The **3 remaining FAILs** are the aggregate rollups only: `server:test:all` (exit 1),
  `server:test:all:core` (exit null = the matrix per-proof timeout) and `server:test:all:gated`
  (exit null). They are **host/egress-bound** (`INTERNET-SYNTHESIS` needs live outbound + SearXNG)
  plus the **aggregate time budget** — red in rounds 5 and 6, DEFERRED-class, **disclosed and NOT
  forced green**. `apps-route` is no longer among them.

## Bars — one honest, small nudge

- **Engine routing / tandem 78 → 79 (+1).** The apps-route **live-route integration proof** — the
  natively-extracted appforge + leadengine capabilities reachable and working *through* the governed
  `/api/apps` route (plan → app-spec, entitled build → real `.zip`, FCRA hard-block at the route) — is
  **green (exit 0) for the first time**; it was newly wired in round 6 and immediately red as a stale
  test. A genuinely + newly passing routed-capability proof warrants a small routing nudge. The route
  itself is not new — only its end-to-end green proof through the governed path — so the move is small.
- The **other six held flat.** In particular **Governed foundation stays 88**: the guest→401 gate
  apps-route now asserts was already banked in round 6 via `apps-entitlement`; counting it again would
  double-count.
- **Headline = straight average of the 7 bars:** (88+70+79+72+64+58+67)/7 = 498/7 = **71.14 → 71**.
  The rounded headline holds at 71; one bar moved. Never above the data.

## Round 7 — on the record

The task was narrow and exact: **fix the one code-fixable item properly** — no fake pass, no weakened
assertion, no un-wiring, and do **not** change the route to satisfy a stale expectation. On inspection
the route was right and the *test* was stale (exactly as round 6 diagnosed), so the fix lands in the
test harness: it now asserts the actual hardened behavior and **adds** a guest-rejection assertion,
cross-checked against the passing `apps-entitlement` suite. apps-route is PASS standalone and inside
the aggregate; the consumer sweep is clean; `tsc --noEmit` is clean. The remaining three reds are the
host/aggregate rollups, disclosed and not forced green. Product/test fix committed separately from
these docs.

## Invariant & doctrine

- **Agentic graph loop** `test:solomon-runtime-loop` — *"SOLOMON_RUNTIME_LOOP PASS · 21 events from
  grounded voice objective to verified manipulatable result"* — exit **0 BEFORE** and **0 AFTER**.
- No test assertion weakened (one **added**); no test skipped; no security gate loosened; no route
  changed to satisfy a stale test; **no suite dumped into known-dark**. The one code-fixable red is
  now genuinely green; the remaining host/aggregate reds are disclosed, never forced green.
