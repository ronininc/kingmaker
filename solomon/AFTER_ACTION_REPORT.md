# Solomon — After-Action Report (session of 2026-08-15)

Branch `feature/oss-procurement-wave1` · base `ce80680` → head `cfce63a` · **5 commits, 15 files, +516/−54.** Everything below is committed and test-gated; **none of it is live yet** — the rebuild is paused at your instruction.

---

## 1. What you asked for (the arc)
1. A whole-system security + bug sweep — "like a police call" — using the security plugin, then update the task list.
2. Fix as many findings as could be done *safely*, in the parallel gate-closing style, reporting between passes.
3. C4 answered your way (voice quality via NIM, small/fast local); coding-via-NIM queued with a secure envelope.
4. Build #20 (self-repair) and #21 (live source render).
5. This after-action report; **next pass = #15 + #31.**

---

## 2. The audit ("police call")
Two independent static audits ran and cross-checked each other (no app launch, read-only):
- **Custom 6-dimension sweep** — 13 agents, find → triage → adversarial verify.
- **The official Claude Security plugin's own pipeline** (found cached on disk; the `/claude-security` command isn't registered in this session, so I ran its exact methodology with general-purpose agents) — 45 agents: inventory → threat-model → per-component xhigh research → sweep → **3-lens adversarial panel**.

Result written to **`CLAUDE-SECURITY-RESULTS.md`**: 6 confirmed security findings, 6 flagged, 6 confirmed functional bugs — the security panel kept only what survived 2-of-3 adversarial voters.

---

## 3. What was fixed / built

### Commit `a3654a8` — audit pass 1 (voice + security)
| ID | Fix |
|----|-----|
| C1 | Server-side voice normalizer now mirrors the date/number/currency transform (was speaking `2026-08-15`/`$500` raw on the mesh/web path) |
| C2 | `$500 million` → "500 million dollars" (was "500 dollars million") |
| C3 | Answer-lane silent `catch` now emits a `failed` turn-event (the opacity behind "pauses / no solution") |
| A5 | Scraped web text moved into a delimited `<untrusted_sources>` block + anti-filler (prompt-injection fence; kills "No ceremony needed") |
| C5 | "show me the/your sources" recalls evidence without a "you used" clause |
| C6 | turn-feed maps bounded + `lastTurnEvidence` cleared on reset |
| A3 | Titan `reference_capture` DNS-resolves + classifies the URL before headless Chrome (SSRF) |

### Commit `51ade8c` — audit pass 2 (security)
- **A4** — the credentialed skill transport is now **socket-pinned** (node https/http + fixed lookup, single-use agent, no redirect-follow), closing the DNS-rebind TOCTOU that could hand a provider credential to an internal host. `content-length` preserved; no new port allowlist.
- **A1** — the conversation SSE feed now binds tenancy to **server authority** + an ownership check, closing the panel-3/3 cross-tenant transcript leak. Local single-owner mode preserved.

### Commit `0be663c` — C4 (your decision)
- Local general tier prefers **qwen3:0.6b** (fast/cool); **NIM carries conversational quality** (the model-first, grounded-synthesis, self-assessment, and now the self-inspection lanes all `preferNim`). 1.7b becomes the heavier local fallback only when NIM is unavailable.

### Commit `1da50bb` — #20 self-repair
- New `self-repair-engine.ts`: the introspection lane now **acts** — AUTO-REVERIFIES transient weaknesses (before→after), PROPOSES concrete approvable fixes for the rest, routes voice/permissions as CROSS-PROCESS, marks INFO items informational. Never dead-ends at "no solution." New **11/11** unit suite.

### Commit `cfce63a` — #21 live source render
- The renderer path already shipped (capture lane, `EvidenceStage` capture/live modes, `/evidence-screenshots` serving). The gap was the server never capturing — now a fresh grounded turn screenshots the top sources (bounded, serial for the 8GB box, fail-safe) and sets `previewUrl`, which flows to the boxes so they show the **actual page**.

---

## 4. Verification ledger (all green)
`server tsc --noEmit` clean after every pass. Suites run:

`spoken-acronyms 17/17` · `voice-workflow-route 6/6` · `model-first-routing 16/16` · `answer-grounding 14/14` · `answer-evidence` + `answer-evidence-server 13/13` + `answer-from-evidence 6/6` · `turn-feed 10/10` · `titan-media-production` · `tenant-isolation 7/7` · `capability-skill-execution 15/15` · `inference-ladder 13/13` · `ollama 15/15` · `apple-silicon-capacity` · `self-repair 11/11 (new)` · `self-assessment 16/16`.

One **pre-existing** red test — `voice-spoken-rail` VSR-05 — confirmed broken on clean `ce80680`, i.e. **not caused by this session** (it expects `speechChunks(evaluatedAnswer)` in `packaged-speech-live-runners.mjs`, already absent). Left as-is; flag if you want it fixed.

---

## 5. Deferred — with reasons (nothing hidden)
- **A2** (mobile-Worker header auth) — needs an auth scheme; SaaS-latent, and you said SaaS isn't near. Deferred per your call.
- **A6 + Part B** (loopback fence under `SOLOMON_REQUIRE_LOGIN`, NIM egress verify, CRM self-approval, connector fail-open, vault KDF, dual-control) — contested / non-default. Deferred per your call.
- **C4 "force 0.6b everywhere"** — resolved instead as "0.6b local + NIM quality," your stated preference.

---

## 6. Queued / next pass
- **#31 coding-via-NIM + secure code-egress envelope** — route CodeGen to a NIM code model (kills the ~6 tok/s local pain), behind a **secure envelope**: cert-pin + integrity/HMAC + never-send-sensitive + **fail-closed self-wipe of our own in-flight copy** + a tamper report + **replay-safe** retry from before the NIM call. Reality captured: the payload can't be opaque *to* NIM (it must read the code); true opacity would need a self-hosted model.
- **#15 wake word / follow-up sessions** — changeable/agnostic wake word that actually propagates, stay-listening follow-up sessions with an agnostic dismiss, deferred persistence until session end. Lives in the Electron main process.

---

## 7. Critical honesty notes
1. **Nothing is live.** All 5 commits take effect only after `build:all` + restage + relaunch — which you paused. Voice quality (C4), the `$500M`/date fix, the silent-catch, faster routing, self-repair, and the live render are all **committed but unproven on your machine**.
2. **#21's visual** is the one thing I *cannot* prove without that rebuild — but there's nothing left to build (the renderer path already ships); it's purely a "see it" step.
3. **#15** also can't be truly verified without a rebuild (Electron main).
4. Live capture adds a bounded wall-clock to a fresh grounded turn; voice uses a shorter budget, and `SOLOMON_EVIDENCE_SCREENSHOTS=0` disables it.

---

## 8. Recommended next actions
1. **One rebuild** to make the whole session real and testable (voice, lag, self-repair, live render) — highest information-per-effort.
2. Then the **next pass: #15 + #31** as you directed.
3. Optionally fix the pre-existing `voice-spoken-rail` VSR-05 so the gate is fully green.
