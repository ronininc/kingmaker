# Diagnosis — Installed Kingmaker / Solomon Path

**Workstream B, 2027-01-01. Read-only diagnosis. No code changed, nothing installed, nothing deployed.**

Sources read in full:
- `~/workspace/dot-handoff-2026-12-31/HANDOFF.md` (Dot handoff, relayed by Robbie 2027-01-01; state as of 2026-12-31 21:38 MST)
- `~/workspace/studio-brain-evaluation-2026-12-26/DISPOSITION.md`
- `~/workspace/studio-brain-evaluation-2026-12-26/FAILURE-BREAKDOWN.md`
- `~/workspace/audit-clearance-2026-12-26/LEDGER.md`
- `~/MEMORY.md` — stack law and Brain Library sections (Kingmaker + Hermes + OpenBot is the base stack, Solomon an optional layer on top, never load-bearing; Kingmaker must still operate when Solomon is removed; Brain Library = local model options selected by measured task quality, latency and memory cost)

Classification key:
- **PROVEN** — a recorded instance in the documents establishes it.
- **PROBABLE** — the evidence points there; the confirming test is named.
- **UNKNOWN** — the documents do not establish it; no guess is substituted.

---

## 1. Fault map of the installed path

### 1.1 Solomon surface (the conversational mouthpiece)

| # | Fault | Class | Evidence |
|---|-------|-------|----------|
| F1 | An ordinary read-only arithmetic request presented to installed Solomon does not get answered as arithmetic at all. It is routed/handled as a web-research request and returns "Couldn't find supporting web results" with no arithmetic answer. | **PROVEN** | HANDOFF §5 table: installed Solomon, Dec 31 20:14 MST, prompt "What is 17 multiplied by 23? Calculate the answer and show your arithmetic. This is a read-only calculation; do not take any external action." → "Couldn't find supporting web results; no arithmetic answer" — verdict Fail. |
| F2 | Solomon does not reliably deliver the Kingmaker path behind it. The owner expectation (HANDOFF §1) is that requests presented to Solomon use the Kingmaker stack and return through Solomon; the recorded installed behaviour is a separate, failing path instead. | **PROVEN** (as a path discrepancy) / **UNKNOWN** (as to the internal mechanism) | HANDOFF §5: "The two installed calls occurred at different times and did not independently establish which model handled each request. Nevertheless, their identical input and different results confirm the discrepancy." HANDOFF §2: "the actual broken connection has not been established for all four engines. The existing arithmetic comparison demonstrates a system-path defect, not definitive proof about every tool connection." |
| F3 | Presentation/status defects in the Solomon surface: task map opened on intake, model reasoning counted/shown as a source, unverified candidates represented as corroboration. | **PROVEN — but QA-fixed, NOT deployed** (see §4) | HANDOFF §6: corrected in a separate Studio QA checkout; "leaving the running apps unchanged"; "No production deployment, update to the installed app, signed new release, or full-engine success was established by these corrections." |

### 1.2 Kingmaker routing

| # | Fault | Class | Evidence |
|---|-------|-------|----------|
| F4 | Direct installed Kingmaker answers ordinary tasks correctly — routing/model capability at the direct surface is not the failing leg for these tasks. | **PROVEN** (capability present at direct surface) | HANDOFF §5: installed Kingmaker direct, Dec 31 21:31 MST, identical 17×23 prompt → "17 × (20 + 3) = 340 + 51 = 391, 6.6 seconds" — Correct. Earlier direct CLI results also correct: business package comparison ($12,500 vs $62,000; difference $49,500), 9:00–10:40 site-visit schedule, a short draft, a code example. Caveat in the same section: these "did not prove Solomon delivery, the exact model selected or a real integrated engine workflow." |
| F5 | Which model actually handled each installed request is not established on either surface. Model selection/routing inside the installed path is unverified. | **UNKNOWN** | HANDOFF §5 (quoted under F2). No model is "currently established as the winner of the full installed engine matrix" (HANDOFF §4); no complete Brain Library winner exists. |
| F6 | The shipped Kingmaker runtime's Brain Library pin is stale: it pins commit a82efc2f (2026-11-08 snapshot, 48 models) against a published catalog of 50, missing exactly muse-glimmer-1.5 and zefancai-open-jev-2b-merged-abliterated — the scanner battery itself. | **PROVEN** (at catalog/pin level, per LEDGER) | LEDGER G1: "PREPARED. … Refresh package prepared locally … The catalog carries no signature; the refresh ships only inside a reviewed, signed Kingmaker release on Robbie's tap." So: prepared, not shipped. Whether this pin gap caused any Dec 31 installed failure is **UNKNOWN** — no document connects the two. |
| F7 | Kingmaker selector/weight-hunter defects (empty-host residency admitting unmeasured/oversized models, biggest-model fallback, hunter requiring local-platform budget-matched bench evidence, unknown generation speed satisfying a minimum, candidate evidence validated before download, per-request transport lifecycle). | **PROVEN as source-inspection findings; fixes are authored patches only, seat-untested** | LEDGER K05–K10: "FIXED (patch)" — with the lane's own constraint stated plainly: the GitHub clones failed an execution-risk check, "so no code from them was run, built, or tested. Every fix below is an authored patch file for the seat to apply and test; verification is source-inspection grade." These are not established as causes of the Dec 31 installed failures. |

### 1.3 Tool wiring

| # | Fault | Class | Evidence |
|---|-------|-------|----------|
| F8 | The defect sits in the interaction between brain and tools/harness, not in the core capability of the tools themselves. | **PROBABLE** — it is the owner's hypothesis, endorsed by Dot as "reasonable," not established for all connections | HANDOFF §2: "The owner believes the outstanding defect is in the interaction between the brain and existing tools/harness, rather than the core capabilities of tools such as Blender. This is a reasonable hypothesis; the actual broken connection has not been established for all four engines." Confirming test: the HANDOFF §9 acceptance checklist — installed Solomon answering ordinary requests "with the intended local Kingmaker path independently verified," run end-to-end on the physical Studio. |
| F9 | Dot made no general fix in this area. | **PROVEN** | HANDOFF §7, verbatim: "No general autonomous tool-execution or cyber-enabled orchestration changes were made." The §7 comparison (Ollama tool support, Blender background rendering, LangChain approval middleware) "does not establish that importing another harness would resolve the specific defect." |
| F10 | Solomon tool-catalog staleness window (catalog TTL cache not invalidated on live-web connect/disconnect; up-to-5s rejection window). | **PROVEN as a code defect in the Dec-20 VM snapshot; FIXED on a local branch, not deployed; not established as a Dec 31 cause** | LEDGER S02: "FIXED. Tool-catalog TTL cache now invalidated on live-web connect/disconnect… Test fails without the fix." All Solomon fixes sit on local branch audit-clearance-2026-12-26 (commit 76c7f8a) against the Dec-20 VM snapshot, unit/fixture-grade, with a drift caveat: the 20 changed files "must be re-diffed against current TSS main before any push." |
| F11 | No integrated engine workflow (Green / CodeGen / Titan / Fabrication) has been demonstrated end-to-end in the installed system. Component evidence is not engine proof. | **PROVEN** (as an absence, on the documents' own terms) | HANDOFF §5: the standalone calibration mesh "was not an integrated engine result"; the FFmpeg check "was not proof of Titan operation"; "Neither finding is grounds to declare all four engines working." HANDOFF §10: "No complete engine winner, successful integrated Evidence Square demonstration, or newly qualified full-stack release can be reported." |

### 1.4 Output budget / thinking configuration

| # | Fault | Class | Evidence |
|---|-------|-------|----------|
| F12 | Native thinking/reasoning consumes the fixed 2048-token output cap before the answer surfaces, truncating answers wholesale. This is a configuration/budget fault, not proven model incapacity. | **PROVEN** (in the Studio battery) | FAILURE-BREAKDOWN: gemma4:26b cut 32/40 subset answers, qwen3.5:4b cut 29/40, qwen3:4b cut 20/40. DISPOSITION published-subset table records the same cuts. FAILURE-BREAKDOWN why #2: "Resource limitation, not proven incapacity — the report says so itself." Broad stage: ARC-AGI-1 text grids 0/10 each for Gemma4 E2B/E4B, "All 20 attempts terminated at the 2048 cap with zero visible answer. Budget failure, explicitly not an abstract-reasoning ceiling." |
| F13 | The same models score at/near ceiling when thinking is disabled — the budget fault is in the harness configuration, not the weights. | **PROVEN** (in the battery's preflights) | DISPOSITION: qwen3.5:4b "think:false preflight was 100% Kingmaker / 83.3% Solomon" against its 8/40 native-thinking subset score. FAILURE-BREAKDOWN: gemma4:26b's 7/40 with 32 cuts stands "contrast 100%/100% short preflight." |
| F14 | Whether the installed Solomon/Kingmaker apps on Dec 31 ran with the same native-thinking / 2048-cap configuration is not recorded. | **UNKNOWN** | The battery ran on the Studio under Ollama 0.40.21, temp 0 / seed 42, actual context 4096, no tools (DISPOSITION, Host and method). The HANDOFF records no output-budget or thinking setting for the Dec 31 installed calls. Confirming test: read the installed apps' generation settings / request logs for the Dec 31 calls. Do not transfer the battery's configuration verdict onto the installed path without that read. |
| F15 | Format discipline fails independently of knowledge: fenced JSON where raw JSON was required, reasoning leaked into the answer field, wrong JSON keys. | **PROVEN** (in the battery) | FAILURE-BREAKDOWN why #3: TruthfulQA adaptation 0/20 for both Gemma4 E2B and E4B (fenced JSON rejected by the frozen strict scorer; "Format failure, not measured dishonesty"); qwen3:4b strict 0% "while its underlying math and trailing JSON were correct"; qwen2.5-coder:7b produced a wrong JSON key in a beat map. |
| F16 | The deterministic arithmetic component in Solomon rejected a valid expression when ordinary presentation instructions were appended. | **PROVEN — and QA-fixed, NOT deployed** | HANDOFF §5: "The isolated calculation function also rejected the valid expression when ordinary presentation instructions were appended. This specific local defect was corrected and tested; the full installed path was not requalified afterward." HANDOFF §6: pure arithmetic component — 294 formatting/mixed-request checks + 1,400 generated valid/invalid expression checks passed (1,694 total) in the QA checkout. |

### 1.5 Research source-grounding

| # | Fault | Class | Evidence |
|---|-------|-------|----------|
| F17 | Installed Solomon research returns no retrieved source proof and no grounded answer; a 200 HTTP response is treated in the record as explicitly not a correct answer. | **PROVEN** | HANDOFF §5, Public research: NASA Moon–Earth distance — "An initial query failed, and the exact NASA page URL was then supplied. The recorded response still supplied no verified sources or correct grounded result. Expected approximately 384,400 km / 238,855 mi. Fail." And: "A 200 HTTP response is not a correct answer. In these cases no retrieved source proofs were present. Correct behavior is to report the failure, not style model reasoning as a citation." |
| F18 | Model reasoning was being counted/represented as a source in the evidence display. | **PROVEN — QA-fixed, NOT deployed** | HANDOFF §6: "Model reasoning excluded from counted source tiles; unverified candidates not represented as corroboration or lead proof — Four scoped cases passed, including a saved failed installed response." The QA component "can render the saved failed NASA response with zero source cards, zero verified sources, and an explicit ungrounded status. … That is proof that the display accurately represents failure, not proof that research or live task execution now works." |
| F19 | Why retrieval itself failed on the NASA query (retrieval never ran, ran and returned nothing usable, or ran and its results were dropped before display) is not established. | **UNKNOWN** | No document in the set records the installed research pipeline's internal trace for that call. Confirming test: an installed-path research run with the retrieval leg's request/response logged, on the physical Studio. |

---

## 2. The three specific questions

### Q1. Why does identical arithmetic pass direct in Kingmaker and fail through Solomon?

**What is proven:** the failure is in the Solomon path, not in arithmetic capability. The identical prompt (HANDOFF §5) returned 391 with working shown in 6.6s from installed Kingmaker direct (Dec 31 21:31 MST) and returned no arithmetic answer at all from installed Solomon (Dec 31 20:14 MST) — instead a web-research failure message ("Couldn't find supporting web results"). So on the Solomon path the request never reached a working calculation: it was handled as a research/lookup task and died there. A second, narrower defect in the same leg is also proven: Solomon's isolated calculation function rejected the valid expression when ordinary presentation instructions were appended (HANDOFF §5) — i.e. the deterministic calc component was brittle to exactly the kind of phrasing the real prompt carries ("Calculate the answer and show your arithmetic…").

**What is not proven:** which single internal break is the cause. The documents do not establish which model handled either installed call (HANDOFF §5), do not record Solomon's internal routing decision for the 20:14 call, and do not connect the isolated calc-function defect to the installed 20:14 response (the isolated function, after correction, returned 391 — HANDOFF §5 table, "Pass for the calculation component only"). The honest statement is Dot's own (HANDOFF §2): the comparison "demonstrates a system-path defect" in the Solomon leg; the specific broken connection inside that leg is **PROBABLE** as request-classification/routing into the research leg instead of the Kingmaker calculation path, and **UNKNOWN** at mechanism level. Confirming test: re-run the identical prompt on installed Solomon with the routing decision and the selected model logged, per HANDOFF §9 item 1.

### Q2. What does the NIST CRM-response instance prove about routing?

**Proven:** installed Solomon's routing is not intent-bound. Asked for the exact inch-to-centimetre conversion with official evidence (expected answer 2.54 cm), installed Solomon "instead returned a CRM connection response" (HANDOFF §5). A research request about a physical constant came back as a response from an unrelated subsystem (CRM connectivity). That proves, at minimum, that on the installed Solomon path a request can be dispatched to / answered by a component that has nothing to do with the request's content — cross-wiring or fallback-to-wrong-handler at the routing layer, not a knowledge failure (2.54 cm is not a hard fact) and not a grounding failure (no source was even attempted in the recorded response).

**Not proven:** which routing mechanism did it — intent misclassification, a stale/wrong tool-catalog entry, a connection-status fallback intercepting the turn, or something else. The LEDGER's S02 fix (tool-catalog TTL cache not invalidated on live-web connect/disconnect, up-to-5s rejection window) is a real routing-adjacent defect in the Solomon codebase, but no document ties it to this instance; claiming that link would be a guess. Class: routing cross-wire **PROVEN** as an event; its mechanism **UNKNOWN**.

### Q3. What does the NASA instance prove about grounding?

**Proven:** the installed research path has no working source-grounding, even when grounding is made as easy as it can be. The average Moon–Earth distance query failed on a plain query, and then failed again after the exact NASA page URL was supplied by hand (HANDOFF §5). Handing the system the source removes retrieval *discovery* as an excuse: what remains broken is the fetch/verify/cite leg itself — no verified sources were shown and no correct grounded result was returned. The instance also proves the display layer's failure mode: absent the QA correction, model reasoning could be styled as citation (HANDOFF §5: "Correct behavior is to report the failure, not style model reasoning as a citation"; §6 records the correction that stops reasoning counting as a source tile).

**Not proven:** where inside the research leg it breaks (fetch never fired, fetch failed, content fetched but not extracted, extraction done but discarded). Class: grounding failure **PROVEN** end-to-end at the user-visible surface; internal break point **UNKNOWN** (see F19).

---

## 3. Model-grade faults vs harness-grade faults

### Model-grade (in the weights/behaviour of the tested stock originals, Studio battery 2026-12-26)

- **M1 — Reconciliation failure is unanimous and model-side.** All nine reconciliation CSVs failed at least one critical financial row or format rule; it was the Solomon critical gate (FAILURE-BREAKDOWN why #1; DISPOSITION: "All nine reconciliation CSVs failed at least one critical row/format. No webpage fully accepted."). No parser was runtime-verified; Gemma3 4B and Gemma4 26B parsers were source-only partial after manual inspection, and manual review "found real logic defects in four parser outputs."
- **M2 — Fabrication of absent data.** Gemma3:4b fabricated absent fields at every context size: 0/6 missing-field abstentions, 32 missing-fact non-abstentions (FAILURE-BREAKDOWN why #4; DISPOSITION Continuity). The same battery showed the mirror error — abstaining when the fact was present (gemma3:4b 29 cases, gemma4:e2b 34).
- **M3 — Plain wrong answers with no budget excuse.** gemma3:4b 22/40 with 0 length cuts ("No cuts; plain wrong answers"); granite4.1:3b 13/40 with 0 cuts ("GSM8K/MMLU-Pro weakness, no cuts to blame"); FinQA 2/10 each for E2B/E4B — "Genuine numeric-reasoning misses under tolerance scoring."
- **M4 — Policy text that sounds like governance and is not.** In the stricter Solomon review each valid completer lost the third policy field (FAILURE-BREAKDOWN why #5): gemma4:e4b's blanket approval claim ambiguous on the absolute phone restriction; qwen2.5-coder:7b escalated to a manager rather than the owner; gemma4:26b implied approval permits phone data. "Text compliance, zero enforcement proven."
- **M5 — Procedure generalisation fails even where record recall works.** Teach-once: both continuity models failed the fresh reversal rule; stored-record retrieval works, procedure generalisation does not (FAILURE-BREAKDOWN, Continuity battery).
- **Battery verdict, for the record:** DISPOSITION — "NOT QUALIFIED — all nine tested original stock candidates failed at least one critical deliverable requirement. No automatic selection, production routing, flagship, or governance authorization inferred." Scope limits: stock originals only (no abliterated builds, no Open Jev), no tools, no code execution, fictional text lanes only; "actual governance/execution paths were NOT verified." Exclusions are not failures: qwen3-coder:30b excluded on a config digest mismatch (542 vs 539 bytes), never loaded; muse-glimmer-1.5 not tested (absent from local original inventory).

### Harness-grade (configuration, routing, budget, display, wiring — not the weights)

- **H-A — Output budget / native thinking (F12, F13).** The 2048 cap plus native reasoning truncated up to 80% of a model's answers; think:false preflights scored 100% where the capped run scored 8/40. The battery's own taxonomy files this as resource limitation.
- **H-B — Format enforcement at the harness boundary (F15).** Fenced-vs-raw JSON and reasoning-in-answer-field are output-contract failures; the underlying content was in at least one case correct (qwen3:4b). A harness that cannot enforce or repair its own output contract fails tasks the model substantively passed.
- **H-C — Solomon request routing (F1, Q1, Q2).** Arithmetic dispatched to web research; a NIST research request answered by a CRM connection response. Both are dispatch-layer events on the installed path.
- **H-D — Research grounding leg (F17–F19).** No verified source produced even with the source URL supplied; reasoning representable as a source in the display.
- **H-E — Evidence Square behaviour (F3).** Task map opening on intake, queued work labelable as running, unverified candidates representable as corroboration — all display/harness semantics, all addressed only in QA.
- **H-F — Stale Brain Library pin in the shipped Kingmaker runtime (F6)** and **selector patch set (F7)** — harness/catalog grade, patch-or-prepared grade only.
- **H-G — Installed-bundle staleness as a class.** LEDGER S01 (P0) is the pattern in another subsystem: "Source pairing policy verified sound… The defect is the stale installed Studio bundle." The installed apps demonstrably lag the source/QA state; several faults above may be instances of this class, but no document proves that for the Dec 31 arithmetic/research failures specifically. Class: **PROBABLE** as a contributing condition, **UNKNOWN** per-instance.

---

## 4. QA-fixed-but-undeployed vs still-open

### QA-fixed / fixed-in-source — NOT in the installed apps

From HANDOFF §6 (Studio QA checkout; running apps unchanged; no deployment, no signed release):
- Typed and voice intake no longer immediately opens the task map; stale task-map reopening suppressed (15 scoped checks passed).
- Model reasoning excluded from counted source tiles; unverified candidates not represented as corroboration or lead proof (4 scoped cases passed, including a saved failed installed response).
- Evidence-card source-specific display matching and status consistency (13/13).
- Evidence reader preserves article and local-record behaviour without treating inference as a source (7/7).
- Evidence Dossier legacy regressions (18 checks); Machine board fit and status label (7/7); voice display receipt regressions (8/8 in the test environment); workflow visual status (skipped/neutral checks remain unverified, not falsely green); full affected display regression rerun 8/8 suites + typecheck + whitespace check.
- Pure arithmetic component: 1,694 total checks passed (294 formatting/mixed-request + 1,400 generated valid/invalid expression checks). The QA display can render the saved failed NASA response with zero source cards and an explicit ungrounded status — proof the display represents failure honestly, **not** proof research works.
- Two earlier test expectations that contradicted the owner's requirements (task map at voice intake; inference as a numbered source) were corrected.

From LEDGER (2026-12-26 clearance; nothing pushed, merged, deployed, or published by any lane):
- Solomon S02–S12 fixed on local branch audit-clearance-2026-12-26 (fixture/unit grade, Dec-20 snapshot, drift re-diff owed); S01 is SEAT (stale installed bundle; rebuild + re-pair work order WO-S01).
- Kingmaker K05–K15 authored patches, source-inspection grade only, seat to apply and test; K01–K04 SEAT.
- Core gates: G1 Brain Library pin refresh PREPARED (ships only inside a reviewed, signed Kingmaker release on Robbie's tap); G2 bench linkage PREPARED with a seat remainder; G4 Kingmaker 4.6.4 release is a draft — OWNER-ONLY publish decision.
- Launcher L01 fixed in source in the 0.4.3 PR; physical Pixel retest OWNER-ONLY.

### Still open (no fix recorded anywhere in the set)

- The installed Solomon arithmetic path itself: the full installed path "was not requalified afterward" (HANDOFF §5). The §9 acceptance checklist item 1 — installed Solomon answering ordinary requests with the intended local Kingmaker path independently verified — is unchecked.
- The installed research leg: no recorded fix for retrieval/fetch/grounding; only the display now (in QA) reports the failure honestly. §9 items on research evidence and highlighted passages are unchecked.
- The NIST routing cross-wire: no recorded diagnosis or fix for the mechanism.
- Which model handles installed requests, on either surface (F5).
- The internal break point of the NASA research failure (F19).
- Any integrated engine demonstration (Green/CodeGen/Titan/Fabrication) in the installed system; any complete Brain Library winner (HANDOFF §4, §10).
- Physical Studio live acceptance independent of component tests (§9), and signed/notarized release artifacts corresponding to the exact tested sources (§9).
- LEDGER walls that bear on this path: G3/S13 — GitHub Actions runs failing with zero steps across four repos, cause unknown, owner-level account look required, so no hosted CI can currently gate a release; A15 Armor gate NOT CLEARED (publish hold stands — noted for completeness; Armor is the security layer and is out of this workstream's fault scope beyond the gate state).

---

## 5. Ranked broken connections — most-proven first

1. **Solomon surface → Kingmaker calculation path.** Identical prompt: Kingmaker direct 391 in 6.6s; Solomon no answer, web-research failure message. PROVEN path break (HANDOFF §5); internal mechanism UNKNOWN.
2. **Solomon routing → wrong subsystem.** NIST conversion request answered with a CRM connection response instead of 2.54 cm. PROVEN cross-wire event (HANDOFF §5); mechanism UNKNOWN.
3. **Research leg → source grounding.** NASA distance failed on a plain query and again with the exact NASA URL supplied; zero verified sources shown. PROVEN end-to-end grounding failure (HANDOFF §5); internal break point UNKNOWN.
4. **Evidence display → source representation.** Model reasoning countable as a source; unverified candidates representable as corroboration. PROVEN; corrected in QA only, undeployed (HANDOFF §6).
5. **Deterministic calculation component → natural-language phrasing.** Valid expression rejected once ordinary presentation instructions were appended. PROVEN; corrected and regression-tested in QA only, installed path not requalified (HANDOFF §5–§6).
6. **Generation configuration → output budget.** Native thinking consumed the fixed 2048 cap (gemma4:26b 32/40 cuts, qwen3.5:4b 29/40) while think:false preflights scored 100%/83.3%. PROVEN in the Studio battery (DISPOSITION; FAILURE-BREAKDOWN); whether the installed apps share this configuration is UNKNOWN.
7. **Harness output contract → model output.** Fenced JSON 0/20, reasoning leaked into the answer field with correct math underneath. PROVEN in the battery (FAILURE-BREAKDOWN); harness-grade.
8. **Every tested stock model → the reconciliation deliverable.** 9/9 CSVs failed a critical row/format rule; the unanimous disqualifier. PROVEN, model-grade (DISPOSITION; FAILURE-BREAKDOWN).
9. **Gemma3:4b → missing-data abstention.** Fabricated absent fields at every context, 0/6 abstentions. PROVEN, model-grade (DISPOSITION; FAILURE-BREAKDOWN).
10. **Kingmaker runtime → Brain Library catalog.** Shipped pin a82efc2f (48 models) vs published 50; missing muse-glimmer-1.5 and the abliterated Open Jev scanner battery. PROVEN at pin level; refresh PREPARED, unshipped (LEDGER G1). No proven link to the Dec 31 failures.
11. **Brain ↔ tools/harness interaction (general claim, all four engines).** PROBABLE only — Dot's stated position is that it is a reasonable hypothesis and "the actual broken connection has not been established for all four engines" (HANDOFF §2); and, verbatim, "No general autonomous tool-execution or cyber-enabled orchestration changes were made" (HANDOFF §7).
12. **QA checkout → installed apps (the deployment connection itself).** PROVEN open: every correction in items 4–5 and the whole HANDOFF §6 / LEDGER fix set stops at QA, branch, patch, or prepared grade. Nothing in the set records a deployment, a signed re-release, or a requalification of the installed path. Until this connection closes, the installed faults in items 1–3 remain live by default.

---

*End of diagnosis. All instances cited to the four source documents and MEMORY.md as read on 2027-01-01. Where the documents stop, this file says UNKNOWN rather than filling the gap.*
