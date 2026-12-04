# THE 8 GB RUNWAY — Kingmaker end-to-end, at full extent, on an 8 GB Apple M3

**Mission (Robbie, 2026-10-21):** the download run matters less than the program actually
working end to end on the 8 GB machine, at full extent. *"I know there's a way — we just
have to find it."* This document is the way, built from the trees as they stand tonight
(kingmaker-private main incl. merged PR #115, kingmaker-stack registry, brain library).

**How to read the numbers:** every figure is tagged **[tree]** (file + line in the local
trees), **[vendor]** (a publisher's claim, unverified here), or **[est]** (my estimate —
with the measurement that replaces it). Nothing untagged is a fact.

---

## THE HEADLINE GAP

Full extent does **not** fit simultaneously. It was never going to. Lighting every
capability at once — writer + reflex + voice + vision + coder + image engine + streamed
35B + library index — totals **over 20 GB** of demand against 8 GiB of unified memory
(§2). The way is not a bigger machine. The way is that **almost none of it needs to be
resident at the same time**: a ~0.5 GB reflex layer answers most requests in ~33 ms, one
2.5 GB worker model does the thinking, everything else is swapped in on demand, streamed
from SSD, gated to idle gaps, or runs off-machine entirely (SPACE cells on the Linux
host, cloud brains). Full extent = *every capability reachable*, sequenced by machinery
that mostly already exists. The gaps that remain are named, small, and ordered in §5.

---

## 1. THE ENVELOPE — what an 8 GB M3 actually gives Kingmaker

| Budget line | Size | Source |
|---|---|---|
| Total unified memory | 8 GiB | hardware (hw.memsize; `lib/mac-profiles.mjs` `detectMac`) |
| macOS + WindowServer + baseline | ~2.5–3.5 GiB | **[est]** — measure on the Mac: `kingmaker` doctor prints system free % and `vm.swapusage` (`lib/cli.mjs:2444-2446`) |
| GPU wired budget | **4.8 GiB** | **[tree]** `lib/mac-profiles.mjs` — the 8 GB profile's basis: "4.8 GiB GPU budget, as the real M3 reports" (the simulation the profile was measured under) |
| Code's model cap, 8gb tier | **5 GiB** | **[tree]** `lib/model-candidate.mjs:22-28` — `TIER_MODEL_CAPS_BYTES['8gb'] = 5 GiB` |
| Per-model resident ceiling, 8 GB profile | **3.3 GB** | **[tree]** `lib/mac-profiles.mjs` `PROFILES[8].maxResidentGb` |
| KV-cache headroom the governor reserves | 2 GiB | **[tree]** `lib/compute-governor.mjs` — `KV_HEADROOM_BYTES = 2 GiB` (generic reserve; the 8 GB profile's 4k context keeps real KV far under it) |
| Memory bandwidth (decode ceiling) | 100 GB/s | **[tree]** `lib/mac-profiles.mjs` `CHIP_BANDWIDTH['M3'] = 100` — generation speed scales by bandwidth ratio vs the M5 Pro reference (307 GB/s) |
| Disk | 512 GB, **mostly full** on the acceptance Mac | observed state of the test machine, 2026-10-21 — a real constraint, not a spec |

**The pressure rules (how macOS + Kingmaker behave at the wall):**

- macOS compresses, then swaps to the internal SSD. Swap is not free and it is not
  hypothetical: `lib/cli.mjs:215` records that the doctor's 2 s Ollama probe "gave a
  false ✗ on an 8 GB Mac under swap" — the timeout had to grow because the machine
  was already swapping. Any plan that relies on swap as headroom is relying on the
  failure mode the code already met.
- Kingmaker reads macOS memory pressure and respects it: `lib/artcraft.mjs:297,313`
  refuses/waits out heavy work while pressure is `critical` ("It waits for room; it
  never gives up for a busy Mac"). `lib/runtime-degrade.mjs` degrades fidelity **only**
  on resource exhaustion (OOM / timeout / device-limit) — never on a wrong answer.
- The disk is part of the envelope: lean install ~10 GB **[tree: kingmaker-v041-scope.md]**
  + the 8 GB profile's model pack **5.2 GB** (computed from `MODEL_GB` in
  `lib/mac-profiles.mjs`: Granite 2.1 + coder 1.1 + vision 2.0) + Edge0's weights
  **24.7 GB** if the streamed tier is adopted (§2) ≈ **40 GB** that must exist as free
  space, alongside swap's own appetite, on a disk that is mostly full. A disk audit is
  a runway item, not housekeeping (§5).

**The always-on core, totaled** (the set that must co-reside for the app to feel alive):

| Resident | GB | Tag |
|---|---|---|
| macOS baseline | ~3.0 | [est] |
| Kingmaker.app (menu-bar Swift) + engine (Node) + Ollama daemon | ~0.5 | [est] — measure via doctor / Activity Monitor on the Mac |
| Worker model — Granite 4.1 3B abliterated, i1-Q4_K_M, at 4k context | **2.5** | **[tree]** `lib/mac-profiles.mjs:50-52` — "Holds 2.5 GB at 4k" (measured) |
| Reflex model — laya 421M (download 450 MB) | ~0.6 | [est] from download size + runner overhead; measure (§5) |
| **Core total** | **≈ 6.6 GiB of 8** | headroom ≈ 1.4 GiB before pressure |

That fits — with ~1.4 GiB to spare, and it is *tight by design*: the profile's own note
says every 4B model tried "holds 3.6–5.3 GB at 4k and is over the budget"
**[tree: mac-profiles PROFILES[8] notes]**. Turning voice on adds ~1 GB **[tree: same
notes — whisper + wake word + Kokoro "would take ~1 GB the model needs"]** and puts the
core at ~7.6 GiB — pressure territory. That is exactly why the 8 GB profile ships
`voice: 'off'`, and why voice at full extent is a scheduling problem (§3), not a setting.

---

## 2. FULL-EXTENT INVENTORY vs FOOTPRINT

Every capability Kingmaker is supposed to run, its resident cost on the 8 GB class, and
how it is supposed to exist there. "Resident" = must be in RAM to serve. Everything else
is disk, demand-loaded, or off-machine.

### Models (the brain library seats, 8gb class — `lib/mac-profiles.mjs` PROFILES[8])

| Seat | Model | Download | Resident | Status on 8 GB |
|---|---|---|---|---|
| router / writer / reasoning | Granite 4.1 3B abliterated (huihui, i1-Q4_K_M GGUF) | 2.1 GB | **2.5 GB @ 4k** [tree, measured] | The one resident worker. 16/18 tool cases two-step, 11/12 routes, 3/3 writing [tree] |
| coder | qwen2.5-coder-abliterate 1.5b | 1.1 GB | ~1.3 GB [est] | Swap-in seat. Switch cost **1–5 s** [tree: measured on the real 8 GB M3] |
| vision | qwen3.5-abliterated 2b | 2.0 GB | ~2.2 GB [est] | Swap-in seat |
| reflex (decision) | **laya** 421M, Apache 2.0 | 450 MB | ~0.6 GB [est] | Registry pick for 8gb [tree: `lib/decision-router.mjs` DECISION_MODEL_REGISTRY — fitsMacClass includes '8gb', published latency 33 ms]; tev1 0.8B (812 MB, 100 ms) is the alternate |
| deep tier (streamed) | Edge0-35B-A3B-preview (Qwen3.6-35B-A3B MoE, int4) | **24.7 GB on disk** | **2.9 GiB active** [vendor: edge0-candidate.json — M4 Pro 24 GB, short contexts] | See the governor math below. Triage verdict **FLAG** — no published hash, first-time publisher [tree: `lib/edge0-candidate.json`] |
| largest class | DeepSeek-V4.1-Flash, Kimi-K3, etc. | 87–1,560 GB | — | **Never on this machine** [tree: `lib/brain-library.mjs` BIG_OPTIONS — "never picked" for small classes; listed for 192–512 GB Macs] |

**The Edge0 governor math (computed from tree constants, not opinion):**
`lib/compute-governor.mjs` `planLoad` grades streaming models on their active set:
active 2.9 GiB + KV headroom 2 GiB = **4.9 GiB ≤ 5 GiB** 8gb cap → strategy `stream`
**passes — by 0.1 GiB**, carrying the governor's own warning: "8gb tier streaming:
expect reduced throughput vs larger tiers — KV headroom is thin." Two honest caveats:
(a) the 2.9 GiB is a **vendor number from an M4 Pro 24 GB**; nobody has measured the
active set on an M3 8 GB, and long contexts grow KV past the short-context figure
[triage notes]. (b) M3 bandwidth (100 GB/s) vs M4 Pro (273 GB/s) implies decode nearer
**~5–6.5 tok/s** than the vendor's 14.9–17.7 [est by the tree's own bandwidth-scaling
doctrine] — a deep-thinking tier, not a conversational one. And it can never co-reside
with Granite (2.9 + 2.5 = 5.4 GiB > the 4.8 GiB GPU budget): Edge0 is a **swap-in
replacement** for the worker during deep stages.

### The rest of the machine (kingmaker-private `lib/` + the stack registry)

| Capability | Where | Resident cost | How it fits |
|---|---|---|---|
| Governed engine, router, gates, audit chain | `lib/kingmaker.mjs`, `lib/cli.mjs`, `lib/governance-spine.mjs`, Router Phase 2 (`stack-manifest.json`: router-phase2) | the Node engine, ~0.3 GB [est] | Always on; it is the house everything else lives in |
| Reflex layer | `lib/reflex-layer.mjs` + `lib/decision-router.mjs` (PR #115, merged) | the laya seat above | Always on — see §3 for the co-residency problem |
| Voice (whisper.cpp STT, Kokoro TTS, wake word) | `lib/voice.mjs`, KUROKO via SPACE cell | ~1 GB when on [tree]; **whisper loads per utterance, nothing resident between** [tree: voice.mjs header] | Profile default OFF on 8 GB; on-demand by design |
| Image lane | `lib/image-lane.mjs` | wants **~7.5 GB free** [tree: mac-profiles 16 GB notes] | **Cannot co-reside — ever.** Time-shares: the lane already unloads every Ollama model first (`keep_alive: 0`; image-lane.mjs:3 records the Mac falling to 1.2 GB free when it didn't) |
| OSINT (LittleBrother) | stack: littlebrother (5 public methods in-product; full methods tap-gated) | ~0 (methods run in the engine; sources are remote/public) | Resident-free |
| Dark-web lane | `lib/darkweb-search.mjs` + stack obscura (operator-installed) | Obscura browser process on demand, est. several hundred MB while running; **283 MB on disk** for the intake (all platforms) [tree: kingmaker-v042/obscura] | On demand only; live-Tor E2E still owed (§4) |
| Local search / memory | stack: xerj (Rust, loopback :9200), turbovec (intake) | xerj small [est, unmeasured]; turbovec index is corpus-sized: **10M×768 embeddings = 4 GB at 4-bit, ~2 GB at 2-bit** [tree: kingmaker-v042/turbovec/INTAKE.md, upstream figures] | The library read side must run a *capped resident index + paged rest* — an uncapped float index is a non-starter (31 GB for the same corpus) |
| Knowledge / brain library on disk | `lib/brain-library.mjs` (parts of 1.9 GB, `planParts`), streamed post-install | 0 resident | Lean install + STREAM **[tree: installer picker, acceptance run sheet step 3]** |
| Sandbox / cage / digital twin / KUROKO | stack: space-cell | **0 GB on the Mac** | **[tree: kingmaker-v041/space-cell/NOTICE — SPACE "runs as external infrastructure on the operator's Linux host… never shipped in the Kingmaker payload"]**. The heaviest workloads in the system cost the 8 GB machine nothing |
| Training lane, weight synthesis | stack: unsloth (contract), weight-synthesis, training-data-pipeline | unbounded if run naively | Idle-gated only (artcraft pattern, §3). Starter proof not yet executed — owed (§4) |
| Cloud brains (Claude / Codex / Grok desks) | `lib/claude-brain.mjs` etc. | ~0 (API clients in the engine) | Resident-free by architecture |
| Phone companion, trading, fleet, meetings, CRM connectors | `lib/phone*.mjs`, `lib/trading-agents.mjs`, `lib/fleet-*.mjs`, `lib/meeting.mjs`, connectors | in-engine, small [est] | No model residency of their own |
| Content / media lanes (artcraft, ad-video, wordcraft, solidcraft, blender-mcp…) | stack + `lib/artcraft.mjs`, `lib/ad-video.mjs` | inherits the image lane's rule | Pressure-gated, unload-first, idle-aware |

### What does NOT fit simultaneously — the exact list

1. **Granite (2.5) + Edge0 active (2.9)** = 5.4 GiB > 4.8 GiB GPU budget. One worker
   at a time; Edge0 replaces, never accompanies.
2. **Image lane + any model** — the lane wants ~7.5 GB free; models unload first
   (already the implemented behavior).
3. **Voice ON (+~1 GB) + the full core** ≈ 7.6 GiB — possible only by shrinking the
   worker's context or accepting pressure; the profile's answer (voice off) stands
   until §3's scheduling lands.
4. **Two Ollama seats at once** — the profile is `concurrent: 1` [tree] because a
   switch costs 1–5 s and two seats don't fit the budget anyway. Coder and vision are
   swap-in seats, full stop.
5. **An uncapped library index in RAM** — turbovec at 4-bit for a 10M-vector corpus
   is 4 GB by itself. Cap + page, or stream.
6. **Anything + training, live** — training/weight-synthesis runs in idle gaps or it
   doesn't run on this class.

---

## 3. THE WAY — mechanisms that close the gap

Each mechanism: what it buys, what it costs, and its state — **EXISTS** (in the trees,
working), **PARTIAL** (machinery present, a named piece missing), **BUILD** (doesn't
exist yet).

### 3.1 Reflex-first routing — EXISTS (wiring of producers: PARTIAL)
Most requests are decisions, not essays. The reflex layer (merged PR #115:
`lib/reflex-layer.mjs` over `lib/decision-router.mjs`) answers typed decision requests
from laya in one forward pass — **33 ms published** [tree: registry] vs waking a
2.5 GB generative model. Calibration is Robbie's tap doctrine: ≥0.9 auto-proceed,
0.6–0.9 route-to-reasoning with the verdict attached, <0.6 escalate; router failure
falls back to reasoning, never hard-fails; kill switch `KINGMAKER_REFLEX=off`.
**Buys:** the majority of interactions never pay a model load or a generation; the
worker model can even be *unloaded* during decision-heavy stretches. **Costs:** the
reflex seat's ~0.6 GB [est]. **The missing piece (from PR #115's own report):** no
in-app caller emits decision-shaped payloads yet — gate checks, triage, and routing
must be taught to *ask* the reflex layer, or it sits armed and unused.

### 3.2 The co-residency exception — BUILD (small, load-bearing)
The 8 GB profile says `concurrent: 1`, and the reflex model runs through Ollama's
`/v1/systemone` — read strictly, laya and Granite contend for one slot, and every
reflex call would pay the 1–5 s switch that kills the reflex. The arithmetic says
they fit together (2.5 + ~0.6 ≈ 3.1 GiB < 4.8 GiB GPU budget; §1). **The build:** a
profile/governor rule that pins the reflex seat as a *non-evictable exception* to the
one-model rule, capped (say ≤0.75 GB), with the worker seat rotating beneath it.
**Buys:** the entire reflex doctrine on this class. **Costs:** ~0.6 GB of the worker's
headroom, permanently. This is the single highest-leverage item on the runway.

### 3.3 Seat rotation + pressure-aware eviction — PARTIAL
Rotation exists (profile seats, `roleModel` fallback to smaller classes' picks,
`keep_alive: '30m'` in `lib/fast-route.mjs` / `lib/connectors.mjs`, `keep_alive: 0`
unload patterns in `lib/ad-video.mjs`, `lib/image-lane.mjs`, `lib/model-bench.mjs`).
What doesn't exist: **one eviction policy** that watches memory pressure and decides
what leaves (worker first, reflex never), instead of per-call-site habits. **Buys:**
predictable behavior at the wall instead of emergent swapping. **Costs:** a switch
is 1–5 s [tree] — rotation is for stage changes, not per-message churn.

### 3.4 mmap / lazy loading — EXISTS (platform), verify on Mac
GGUF seats load through Ollama/llama.cpp, which memory-maps weights — pages fault in
on use and the OS can evict clean pages under pressure instead of swapping them out.
Whisper already loads per utterance and leaves nothing resident [tree: voice.mjs].
**Buys:** load cost paid incrementally; cold pages are free to drop. **Costs:**
first-token latency on cold pages. **Owed:** confirm the shipped engine's Ollama
configuration actually runs mmap on the acceptance Mac (a doctor line, §4).

### 3.5 Streaming tiers graded on the active set — EXISTS (governor), PARTIAL (Edge0 itself)
`lib/compute-governor.mjs` already implements the doctrine ("streaming architectures
are graded on their ACTIVE set, not their weight bytes… That gap is the moat") and
`lib/model-triage.mjs` + `lib/edge0-candidate.json` carry the candidate. The stack's
edge0-minicpm-augmentation component adds the condense/KV-correction work.
**Buys:** a 35B-class deep tier on an 8 GB machine — the flagship-on-a-mini path.
**Costs:** 24.7 GB of disk, ~5–6.5 tok/s [est], thin KV headroom, and a **flagged
candidate**: no published hash, first-time publisher. The hash/publisher gate is
Robbie's call; the 8 GB active-set measurement is owed before any adoption (§4).

### 3.6 Pipeline staging — stages time-share the machine — PARTIAL
The pattern exists in three places: the image lane unloads models before drawing;
`lib/artcraft.mjs` waits for non-critical pressure; `lib/idle-gaps.mjs` exists for
idle-window work. The acceptance loop itself (§4) is naturally staged — read,
replicate, ask, improve want *different* seats (vision/coder/writer), one at a time.
**The build:** formalize stages as the scheduler's unit — a stage declares its seat,
the scheduler swaps once per stage, heavy stages (training, synthesis, media) are
additionally idle-gated. **Buys:** full extent as a *sequence*, which is the only
form it fits in. **Costs:** 1–5 s per stage change.

### 3.7 Lean install + streamed library — EXISTS
v0.4.1's lean install (~10 GB, library not baked in) and the brain library's part-wise
streaming (1.9 GB parts, `planParts` in `lib/brain-library.mjs`) mean disk — the
acceptance Mac's scarcest resource after RAM — is spent on seats, not on a library
that can arrive later. The acceptance picks say it plainly: **8 GB · LEAN + STREAM
THE LIBRARY LATER**. **Buys:** ~17 GB of library stays off the disk until wanted.

### 3.8 Off-machine lanes — EXISTS
SPACE cells (sandbox, cage, digital twin, KUROKO voice) run on the operator's Linux
host [tree: space-cell NOTICE]; cloud brains run over the desks. Every capability
that lives there costs the 8 GB Mac **zero RAM**. **Buys:** the top of the capability
stack (untrusted-code cage, twin substrate, the AGPL voice studio) with no envelope
cost at all. **Costs:** a host dependency and network latency — acceptable, because
none of it is the conversational path.

### 3.9 Compression everywhere it counts — EXISTS / PARTIAL
The seats are already aggressive quants (i1-Q4_K_M Granite; i1-IQ4_XS / i1-IQ3_M in the
bigger classes) chosen by measurement, not by nameplate [tree: mac-profiles bench
basis]. Turbovec does the same for the read side (2–4 bits/dimension) — intake
complete, **wiring into the library read path is PARTIAL**. `lib/model-condense.mjs`
exists for model condensing. **Buys:** capability per GB is the whole game on this
class; every seat in the profile is already the compressed variant.

### 3.10 Degradation as a designed floor — EXISTS
`lib/runtime-degrade.mjs`: on resource exhaustion, fall through lighter tiers and
keep going; on logic failure, propagate. Combined with `roleModel`'s fall-to-smaller-
class picks, an 8 GB machine under pressure gets *slower or smaller*, never dead.
This is what makes the tight envelope operable instead of brittle.

---

## 4. THE END-TO-END DEFINITION — the acceptance loop, decomposed

Robbie's V4 condition (run sheet: `~/workspace/kingmaker-v042/acceptance-run-sheet-2026-10-21.md`):
fresh download → install → launch → Kingmaker drives **read → replicate → ask →
improve**. "It launches" is not the bar. Every step below names its footprint and its
proof. A FAIL on any line is the headline.

| # | Step | Footprint on the 8 GB | Proof |
|---|---|---|---|
| 1 | Fresh download of the DMG (customer path, site button) | 2.9 MB DMG; the *page copy still says 4.0* — known mismatch, run sheet records it | DMG byte size ≠ the old broken-signing build |
| 2 | Installer runs — no terminal, no quarantine workaround | — | Installer completes; any Gatekeeper block = FAIL (notarization gap), exact dialog recorded |
| 3 | Picks: **8 GB · LEAN**, **STREAM THE LIBRARY LATER**, wake word Seeker | ~10 GB install [tree: v041 scope]; library 0 GB for now | Installer completion screen + selected profile/library lines captured |
| 4 | Model pack lands | **5.2 GB** downloads (Granite 2.1 + coder 1.1 + vision 2.0) [tree: MODEL_GB] + laya 450 MB when the reflex seat is fetched | `kingmaker models profile` line reads the 8 GB standard |
| 5 | Launch from the installed app (menu-bar crest), engine resident | core ≈ 6.6 GiB [§1] | Version readout 0.4.2 (or the run's version); doctor green — incl. Ollama probe under real memory conditions [cli.mjs:215] |
| 6 | **READ** — Kingmaker reads a target it wasn't handed the answer to | worker seat (Granite) resident 2.5 GB; reflex handles the routing decisions at ~33 ms | the read product names the target's real contents (receipt: session transcript) |
| 7 | **REPLICATE** — REA + CLI replicate the target **byte-for-byte** | coder seat swaps in (1–5 s, ~1.3 GB [est]); REA itself is pure scanning in-engine [tree: rea.mjs header] | **hash/diff match output** — not eyeballed |
| 8 | **ASK** — it answers improvement questions about the target | worker seat swaps back; reflex fields the decision-shaped questions | Q&A transcript against the target's actual contents |
| 9 | **IMPROVE** — it hands back a finished, improved product | writer seat; heavy sub-steps idle/pressure-gated if needed | the finished product exists at a named location, and it runs/is valid by the target's own standard |

**Live proofs still owed on the real Mac** (checklist, not afterthoughts — each one
gates a claim this document makes):

- [ ] **Reflex live:** Ollama serving `/v1/systemone` with laya on the 8 GB M3 —
      measured latency (vs the 33 ms published figure) and measured resident RSS of
      the reflex seat co-resident with Granite (the §3.2 arithmetic, proven).
- [ ] **Real 8 GB bench:** `kingmaker models bench` on the actual M3 — the profile's
      basis is a simulation on the M5 Pro plus the 2026-10-09 run; mac-profiles says
      in its own header "the real 8 GB M3 bench is pending." Writer tok/s vs the
      brain library's SPEED_FLOOR (writer 25, router 40, coder 20) [tree: brain-library.mjs:170].
- [ ] **Obscura live-Tor E2E** on a direct-egress host (the VM's proxy-mediated
      egress stalled Tor at microdescriptors; the suite exists in the v042 tree).
- [ ] **Weight-synthesis starter proof** on the M3 — first synthesized weights,
      host wiring exists; the run itself has never been executed.
- [ ] **Edge0 8 GB measurement:** activeMemoryBytes + decode tok/s on the M3 at
      working context lengths; governor re-grade with measured numbers. (Adoption
      itself stays behind Robbie's hash/publisher call — triage verdict FLAG.)
- [ ] **Turbovec bench on the 8 GB class** (its intake set this gate): resident
      index size vs recall on the real library corpus.
- [ ] **Unlimited OCR Apple Silicon spike** — footprint unknown until run; it joins
      the inventory only with a measured number.
- [ ] **Disk audit** on the acceptance Mac: free space vs the ~40 GB full-extent
      requirement (install + pack + streamed tiers) before the run, not during it.

---

## 5. THE BUILD ORDER — sequenced by (gap closed) / (effort)

**VM-buildable now** (no Mac session needed) — in order:

1. **Reflex producers** (§3.1) — teach gate checks, triage, and routing to emit typed
   decision requests, so the merged reflex layer actually fires. *Closes the largest
   functional gap: the layer exists and nothing asks it anything.*
2. **Reflex co-residency rule** (§3.2) — profile/governor amendment: reflex seat
   pinned, exempt from `concurrent: 1`, capped ≤0.75 GB, worker rotates beneath it.
   Plus governor tests proving Granite + laya plan inside 4.8 GiB. *Makes #1 usable
   on the 8 GB class instead of theoretical.*
3. **One eviction policy** (§3.3) — a pressure-aware policy module (reflex pinned →
   worker LRU → seats unloaded on `critical`, reusing the pressure signal artcraft
   already reads), replacing per-call-site keep_alive habits.
4. **Stage scheduler formalization** (§3.6) — stages declare seats; one swap per
   stage; training/synthesis/media stages idle-gated via `lib/idle-gaps.mjs`.
5. **Turbovec wiring with a resident cap** (§3.9/§2) — library read side on the
   compressed index, cap set per class (8gb cap sized so index + core ≤ envelope),
   rest paged from disk.
6. **Doctor additions** — report reflex-seat RSS, mmap confirmation, per-seat
   residency, and free-disk vs the full-extent requirement, so every §4 proof above
   is a doctor line instead of a manual hunt.

**Needs the physical Mac + a session with Robbie** — in order:

7. **The acceptance run itself** (§4, steps 1–9) on the 8 GB M3 — with #1–#3 merged,
   this is the end-to-end proof the whole runway points at. Includes the disk audit
   first (owed proof, §4).
8. **Live reflex proof + real 8 GB bench** (§4) — one sitting: laya latency/RSS,
   `models bench`, SPEED_FLOOR verdicts. Replaces every [est] in §1–§2 that matters.
9. **Edge0 8 GB measurement** (§4) — active set + tok/s on the M3; adoption decision
   stays Robbie's (hash/publisher FLAG).
10. **Weight-synthesis starter proof** (§4) — first run on the M3, idle-gated.
11. **Obscura live-Tor E2E** (§4) — on a direct-egress host (may be the Mac on a
    plain network; cannot be this VM).
12. **Voice-on-8 GB experiment** — only after #3/#4: wake word + Kokoro against the
    scheduled envelope, measured. If it doesn't fit honestly, the profile's
    voice-off default stands and full extent keeps voice as an explicit,
    worker-shrinking mode — stated, not faked.

---

## APPENDIX — where every load-bearing number lives

- Envelope & seats: `kingmaker-private/lib/mac-profiles.mjs` (PROFILES, MODEL_GB,
  CHIP_BANDWIDTH, bench basis), `lib/model-candidate.mjs:22-28` (tier caps),
  `lib/compute-governor.mjs` (KV headroom, active-set grading).
- Reflex: `lib/decision-router.mjs` (registry, calibration), `lib/reflex-layer.mjs`
  (bands, kill switch, audit), `lib/cli.mjs` (wiring at the fastLane seam).
- Pressure & degradation: `lib/cli.mjs:215,2444`, `lib/artcraft.mjs:297,313`,
  `lib/runtime-degrade.mjs`, `lib/image-lane.mjs:3,41`.
- Edge0: `lib/edge0-candidate.json`, `~/workspace/kingmaker-v041/edge0-35b-triage-2026-10-18.json`,
  stack component `edge0-minicpm-augmentation`.
- Library: `lib/brain-library.mjs` (parts, SPEED_FLOOR, BIG_OPTIONS),
  `~/workspace/kingmaker-v042/turbovec/INTAKE.md`.
- Off-machine lanes: `~/workspace/kingmaker-v041/space-cell/NOTICE`.
- Acceptance: `~/workspace/kingmaker-v042/acceptance-run-sheet-2026-10-21.md`.
- Registry of everything: `~/workspace/kingmaker-stack/stack-manifest.json` (19
  components, 23 suites / 427 checks green 2026-10-21) and
  `~/workspace/kingmaker-v042/stack42-manifest.json` (the 4.2 fold-ins).
