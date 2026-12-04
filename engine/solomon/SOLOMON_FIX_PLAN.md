# Solomon — Fix Plan (morning of 2026-08-15)

Everything found across this session's live testing + the frame-by-frame footage review, with root cause, fix approach, effort, and status. Read top-to-bottom; the **Morning execution order** at the end is the "just do this" list.

> **Standing instruction:** do NOT launch/relaunch Solomon while you're asleep. This is a plan only — no builds, no relaunch, no live probing. Nothing below has been applied to the running build yet.

---

## 0. Morning update (2026-08-15) — new failures from your live "car industry this week" test

Four things you reported, all confirmed and root-caused in code. None are applied yet.

### 0.1 "$500 million" was butchered in speech — **P0 · quick win · CONFIRMED**
- **Heard:** roughly *"five hundred dollars million."*
- **Root:** `desktop/packaged-speech-runners.mjs:383` — `.replace(/\$\s?(\d[\d,]*…)/g, (m,n) => `${n} dollars`)` matches only `$500`, appends " dollars", and leaves the trailing word **"million"** stranded → **"500 dollars million."** It never moves "dollars" after the magnitude word, and doesn't handle `$1.5B` / `$20K`.
- **Fix:** capture an optional magnitude word and reorder — `$500 million` → "500 million dollars", `$1.5 billion` → "1.5 billion dollars", `$20K` → "20 thousand dollars". ~6 lines, pure string op. **Mirror the same change into `server/src/runtime/voice-text-normalize.ts`** (the two normalizers must stay in sync per the header comment).
- **Effort:** S. Near-zero risk (isolated transform + unit test).

### 0.2 "No ceremony needed." — hallucinated junk sentence — **P0 · CONFIRMED**
- **Saw/heard:** *"…According to CNBC, this is a notable trend. **No ceremony needed.**"*
- **Root:** the grounded-research-synthesis prompt (`governed-conversation-service.ts:827`) says "answer naturally… then stop" but never forbids sign-offs / filler / meta-commentary, and there is **no post-filter**. The 8B NIM model pads with a conversational closer ("No ceremony needed") and vague attributions ("this is a notable trend").
- **Fix:** (a) tighten the prompt — "Every sentence must state a fact found in the excerpts. No sign-offs, no filler, no meta-commentary, no closing remarks. End on the last fact." (b) add a **synthesis sanitizer** after the call: drop any trailing sentence that shares no query/source term, plus a small deny-list of filler closers ("no ceremony needed", "i hope this helps", "let me know", "in conclusion", "overall"). Belt + suspenders so a chatty model can't leak filler into a grounded answer. (This is the concrete implementation of B3 below.)
- **Effort:** S (prompt) + S (sanitizer). Low risk.

### 0.3 The evidence boxes still aren't a live feed — **P1 · the big one (= C1)**
- **Saw:** the box is literally labeled **"SCREENSHOT · ONLINE EVIDENCE #1"** but shows a text headline + `news.google.com`. The "SCREENSHOT" contract is unmet.
- **Root:** `answerEvidenceSources` carry `title/url/relevantPassage` but **no screenshot / previewUrl** (`governed-conversation-service.ts:800`), so the box falls back to text. `evidence-screenshot-capture.ts` is never called on the grounding sources.
- **Fix:** unchanged from **C1** — capture the top 1–3 sources async → set `previewUrl` → box renders the faithful page image (or live `<iframe>`/Godot copy, all approved). This also closes a truth-in-labeling gap, since the box already *promises* a screenshot.
- **Effort:** L.

### 0.4 It reports dashboard problems but never fixes them — **P1 · NEW requirement**
- **Saw:** self-assessment lists issues; it "doesn't address them or try to find fixes."
- **Root:** the introspection lane (`governed-conversation-service.ts:846–890`) is **read-only by design** — `buildSelfAssessment()` → narrate. There is no remediation step.
- **Fix:** add a **governed self-repair lane**. For each CRITICAL/WARN weakness with a known *safe, reversible* remediation (web-search flag off → turn on; model not pinned → pin; SearXNG down → restart; capability disabled → enable-prompt), **attempt it and report BEFORE→AFTER** inside the evidence box (device-action evidence-square). For everything else, generate a **concrete proposed fix** and queue it (governed; never auto-run anything irreversible, money, or creds). The answer becomes *"found X, fixed X"* or *"found X — here's the fix, approve to apply"*, never a dead "no solution." This is the engine self-repair loop applied to Solomon's own health.
- **Effort:** M–L. Directly resolves the "no solution" half of 0.5.

### 0.5 It pauses, says it "has no solution," then reads the sources — **P1 · CONFIRMED (compound)**
- **Root (two causes):** (1) **sequencing** — research turns run the informational engine **then** a second synthesis model call (`:826`, up to 8s each). On a slow synthesis the first audio can be a hedge before the real answer lands → the "pause then sources." (2) The **"no solution"** wording is 0.4 leaking through: the read-only self-assessment states problems with no remedy, which sounds like giving up.
- **Fix:** compose once / speak once (no hedge preamble); run the second synthesis pass **only** when the raw summary actually reads as headlines (skip otherwise → removes the double-call pause); route the "no solution" case through the 0.4 self-repair lane so it says "fixing/queued," not "no solution."
- **Effort:** M.

---

## A. Already fixed + verified this session (live-tested, committed, and in the running build)

| # | Fix | Root cause it solved | Verified |
|---|-----|----------------------|----------|
| A1 | **Lag 60s → ~2s** | The voice answer ran on the *biggest* installed model (qwen3:4b) and main.mjs preloaded it too → 3 models thrashed 8GB. Pinned `qwen3:0.6b` at the launcher (inherited by main + server). | ✅ measured 60s→2.4s |
| A2 | **Neural voice** | macOS used the robotic `say` system voice; Kokoro was skipped. `SOLOMON_FORCE_KOKORO=1` routes darwin through Kokoro. | ✅ you said "sounded very good" |
| A3 | **Speech-speed knob** | No way to speed up without changing the voice. `SOLOMON_VOICE_SPEED` (default 1.15, dial 1.0–1.6). | ✅ verified |
| A4 | **Internet grounding fills boxes** | Packaged runtime had web search off + no SearXNG port. Enabled + pointed at the running SearXNG (8888). | ✅ "AI this week" → 5 sources |
| A5 | **NIM cloud answers** | 0.6b too weak ("butterfly"→"Büffel"). Wired the free NVIDIA key; model id fixed to `meta/llama-3.1-8b-instruct` (70b times out on free tier). | ✅ "Schmetterling", 0.5s |
| A6 | **NIM grounded synthesis** | Research answers read headlines back. One NIM call summarizes the real passages into 2–4 clean sentences. | ✅ Oregon/AI-week read as prose |
| A7 | **Retrieval synonym + snippet fallback** | "AI" never matched "OpenAI/GPT/Anthropic" → all results discarded. Added synonym expansion + kept SearXNG snippets + snippet fallback. | ✅ coverage 0→1 |
| A8 | **Routing authority** | The weak 0.6b planner overrode the deterministic regex → "best controller"→crm, "tell me about Oregon"→conversation. Regex is now authoritative; planner only rescues give-ups. | ✅ WRP 9/9, live |
| A9 | **Correction → evidence-recall** | An angry correction ("what the fuck, I wanted the articles not the video generator") launched the render + searched for slurs. Now re-shows the last evidence; never searches/creates. | ✅ live |
| A10 | **"Show me the sources you used" → evidence-recall** | Launched the video generator. Now re-displays the retained sources, no new search. | ✅ live |
| A11 | **Profanity + wake-word stripped from queries** | "fucking" became the search topic (Bible-sex/PMC-sex sources); "Solomon" matched *Evan Solomon* the politician. Both stripped from query + relevance terms. | ✅ terms clean |
| A12 | **Mute is truly deaf** | Mute only gated wake words; PCM still fed the session/follow-up detectors → it "heard" you while muted. Now gates PCM to the orchestrator (wake sidecar stays fed for "Solomon stop"). | ⚠️ needs your live mic test |
| A13 | **Cross-layer self-assessment** | "what can you do / what's broken" hit web search. Now answers from the real capability inventory (voice/grounding/inference/permissions/etc.), honestly marks layers it can't see as "unreported". Kingmaker sanitized seam wired, **off** until launch. | ✅ 16/16 + live |
| A14 | **Floating green box removed** | The live "I hear you" caption floated on every surface. Removed; the command records inside the evidence space; orb is the listening indicator. | ✅ live |
| A15 | **Adaptive orb + thread caps** | Orb dropped frames under load; STT/TTS pegged 6 cores each. Orb drops resolution while "reasoning"; STT/TTS capped to 3 threads. | ⚠️ helps thermal, needs your feel-test |

> Two things only *you* can close: **NIM key** (done — it's in), and **camera**, which is environmental (see D1).

---

## B. Remaining — P0 (correctness / trust)

### B1. Retrieval picks the wrong *sense* of a keyword
- **Symptom:** "capital of **Japan**" pulled "*Capital punishment* in Japan" and "*Capital flows* in Japan" as sources.
- **Root:** relevance is pure keyword coverage (`termCoverage`), so "capital" matches the wrong sense.
- **Fix:** (a) add a light semantic re-rank over the *already-keyword-passed* set (the embeddings lane exists but is inert without the model — bootstrap it), and/or (b) have the NIM synthesis step **reject** sources that don't actually address the question ("use only excerpts that answer X; if an excerpt is off-topic, drop it and say so"). (b) is cheap and high-leverage.
- **Effort:** S (prompt) + M (re-rank). **File:** `grounded-answer.ts`, `governed-conversation-service.ts` (synthesis prompt).

### B2. A render can fire *ungrounded* with no confirmation
- **Symptom:** "Rendering 1 shot… model-only reasoning · UNGROUNDED" executed a Titan/Godot render off model-only reasoning.
- **Root:** the create/showcase lane runs its side-effecting render without a grounding or confirm gate.
- **Fix:** a render/create that will produce an artifact must either (i) be grounded, or (ii) surface a one-line confirm before it runs — never auto-run on model-only reasoning. This is the device-action evidence-square doctrine.
- **Effort:** M. **File:** the showcase/create dispatch in `governed-conversation-service.ts` + Titan lane.

### B3. Answer mis-attribution in synthesis
- **Symptom:** "The capital of Japan is Tokyo, **as stated by Shinzo Abe**" — a fabricated attribution.
- **Root:** the NIM synthesis names a source/person loosely.
- **Fix:** tighten the synthesis prompt — attribute a claim only to the source that actually contains it, or attribute to none; never invent a spokesperson.
- **Effort:** S. **File:** synthesis prompt in `governed-conversation-service.ts`.

---

## C. Remaining — P1 (the north-star: live evidence) & P2 (interaction)

### C1. Live source render in the boxes (your #1 repeated ask)
- **Symptom:** boxes show text cards (headline + snippet), not a faithful rendered copy of the page. "No live feed."
- **Root:** grounded sources carry no `previewUrl`; the bottom quick-cards don't use the live/capture pane; `evidence-screenshot-capture.ts` isn't wired to the grounding sources.
- **Fix:** two wires — (1) capture a screenshot per top source → set `previewUrl`; (2) render that (or a live `<iframe>`/Godot/Blender copy — you approved any of these) **inline** in the boxes, not only on "Open full source walkthrough". The renderer already supports capture+live modes (`EvidenceStage.tsx` `LiveSourcePane`); it just needs feeding. Screenshotting is slower, so capture the top 1–3 async and let the box fill in.
- **Effort:** L. **Files:** `answer-evidence.ts` / `governed-conversation-service.ts` (emit previewUrl), `EvidenceStage.tsx` + the bottom-box renderer, `evidence-screenshot-capture.ts`.

### C2. Godot render flashes top-left, then the box (+ tearing)
- **Symptom:** the render appears in the screen's top-left corner before settling into the box; visible tearing during the transition.
- **Root:** the Godot/Titan window is created on-screen then moved; no offscreen-first placement.
- **Fix:** render offscreen / directly into the evidence surface; never show the raw window at 0,0. Ref the Godot render lane + the live-evidence orchestration spec.
- **Effort:** M. **Files:** `godot-render-lane.ts`, the desktop window placement in `main.mjs`.

### C3. Follow-up sessions + agnostic dismiss (task #15)
- **Want:** after one wake, stay listening for follow-ups (no re-waking) until an agnostic "session over"/"you're dismissed"; nothing caches as operational data until the session ends.
- **Status:** partially there (mute-to-commit landed); the session-open-until-dismiss loop + the deferred-persistence are not built.
- **Fix:** a session state that stays open across follow-ups; an agnostic dismiss matcher (mirror the wake matcher); defer the ledger/memory writes to session end.
- **Effort:** L. **Files:** `main.mjs` (session lifecycle), `packaged-speech-orchestrator.mjs`.

### C4. Changeable / agnostic wake word (task #15)
- **Want:** set the wake word at will ("hey Mia"/"hey Dale") and have it actually take effect.
- **Status:** UNVERIFIED — the custom-keyword path exists but may need a rebuilt keyword model in the sidecar; propagation is unproven.
- **Fix:** verify `getWakePhrase()`/custom-keyword flow reaches the running detector; if the detector needs a rebuilt model, wire that; expose a simple setting.
- **Effort:** M–L. **Files:** `main.mjs` wake sidecar, the keyword config.

### C5. Conversational statements mis-grounded
- **Symptom:** "you're muted, you shouldn't have heard that" → treated as a tech-support question → grounded on "how to fix muted audio".
- **Root:** any non-command utterance falls to the question/research lane.
- **Fix:** detect statements/asides directed *at* Solomon (observations, meta-comments) → conversational handling, not a web search. (Same family as the correction detector already added.)
- **Effort:** M. **File:** `governed-voice-workflow.ts`.

### C6. The 0.6b semantic planner is unreliable + slow
- **Symptom:** times out ~8.7s and misclassifies (it's why "search for tools" hit connector-login, and corrections needed guarding).
- **Root:** an 8GB-sized classifier isn't good enough to arbitrate routing.
- **Fix:** we already made the regex authoritative; next step is to use **NIM to classify** when the key is present (one cheap call), or retire the local planner for routing entirely and rely on the (strong) deterministic regex + NIM.
- **Effort:** M. **Files:** `governed-conversation-service.ts`, `semantic-voice-planner.ts`.

---

## D. Remaining — P3 (environmental / hardware ceilings)

### D1. Camera doesn't work
- **Root:** macOS TCC won't grant camera to an **ad-hoc-signed dev build**, and camera isn't even in the permission handlers. This is not a code bug in the app logic.
- **Fix:** (1) add camera to `solomon:permissions:activate` + `foundation:get-capabilities`; (2) the real unlock is a **properly-signed built app** (Developer ID via `package:mac`) so the grant persists. Until then the dev build cannot hold the camera grant.
- **Effort:** S (add to handlers) + external (signing).

### D2. Thermal / 8GB ceiling
- **Symptom:** "cooking my motherboard" — load hit 19.5 on 8 cores.
- **Root:** neural TTS + local LLM + grounding + a Virtualization VM (47% CPU) + repeated rebuilds, all at once.
- **Fix (in progress):** STT/TTS capped to 3 threads; idle models evicted; lean on NIM (cloud) for reasoning so local stays light. Further: offload TTS to cloud on capable networks; cap Ollama threads per request. And close the VM/Chrome while testing.
- **Effort:** M (ongoing tuning).

### D3. Self-assessment is noisy
- **Symptom:** reports 42 "weaknesses," mostly un-acquired OSS tools (WORKER_REQUIRED), not real breakage.
- **Fix:** filter INFO-level capability-scout items out of the operator-facing list (they're acquisition targets, not defects); keep them for the Kingmaker feed. Severity-ranking in the spoken answer is already done.
- **Effort:** S. **File:** `self-assessment-engine.ts`.

---

## E. Morning execution order (recommended, updated with today's findings)

**Quick wins first (both S, near-zero risk, immediately audible/visible):**
1. **0.1** — currency/magnitude TTS: `$500 million` → "500 million dollars" (+ mirror into `voice-text-normalize.ts`). (S)
2. **0.2 / B3** — tighten the synthesis prompt + add the filler/off-topic sanitizer (kills "No ceremony needed" and invented attributions). (S)

**Then trust + the compound "no solution" bug:**
3. **B2** — never auto-run an ungrounded render; grounding-or-confirm gate. (M)
4. **0.4 + 0.5** — governed self-repair lane (fix/queue instead of "no solution") + compose-once/speak-once so there's no hedge-then-pause. (M–L)
5. **B1** — retrieval sense-disambiguation (off-topic excerpt rejection in synthesis + light re-rank). (S+M)

**Then the north-star UX:**
6. **C1 (= 0.3)** — live source render in the boxes (screenshot → previewUrl → inline). *Your #1 ask.* (L)
7. **C2** — Godot straight into the box, no top-left flash. (M)

**Then interaction robustness + environment:**
8. **C5 + C6** — statements → conversational; NIM-based routing when keyed. (M)
9. **C3 + C4** — follow-up sessions + changeable wake word. (L)
10. **D1 / D3** — add camera to the permission handlers + de-noise the self-assessment; flag the signed-build requirement for the real camera grant. (S)

> Each item is one focused, verified build. Given ultracode is on, the independent ones (0.1, C2, D1/D3) can fan out in parallel, but the answer-engine ones (0.2/B1/B3, 0.4/0.5, C5/C6) must be done carefully and singly — rushing routing/synthesis has caused regressions twice. **Nothing here runs until you're awake and say go** — per your instruction, no overnight launches.

## F. Two things needing you
- **NIM key:** ✅ already added. (Optional: try `meta/llama-3.3-70b-instruct` later if the free tier speeds up — it's smarter; today it times out so 8B is the pick.)
- **Camera:** needs a **Developer-ID-signed build** to hold the macOS grant. That's the real unlock, and it's your call whether to sign now or later.
