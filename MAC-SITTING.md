# Mac Sitting — Kingmaker end-to-end on the 8 GB M3 (consolidated 2026-10-21)

Everything VM-side is built and proven. This is the full list of what only the
physical 8 GB Mac can settle, in run order. Sources: RUNWAY.md §4, COLDSTART.md,
acceptance-run-sheet-2026-10-21.md, PRs #116–#120 caveats.

## 0. Before the sitting (chat-side, Robbie's words)
- [ ] Merge order: #119 → #117 → #120 → #116 → #118 (Muse can run this on one word)
- [ ] Combined-tree proof on merged main (Muse, VM-side, after merges)
- [ ] Registry pick: tev1 (current pick, 0.8B) vs laya — one-line order change
- [ ] Version number for the new release

## 1. Build & sign (sol-ghost checkout, same tree/commit for all three)
- [ ] scripts/build-app.sh + scripts/build-installer.sh → Kingmaker.app,
      Kingmaker Installer.app, NEW Ronin Launcher build (0.3.1's verifier is the
      stale trust anchor that refused the 4.2 manifest — the launcher must be
      rebuilt from this tree)
- [ ] scripts/release-parts.mjs with the offline key (Robbie's tap) → signed
      manifest with issuance provenance
- [ ] Codesign + notarize (Kingmaker Release identity) — no quarantine workarounds
- [ ] mirror-v2.mjs → kingmaker-releases bucket, latest.json flipped last

## 2. Install & acceptance (the V4 condition — "it launches" is NOT the bar)
- [ ] Fresh download → standalone installer → LEAN + STREAM at the picker
- [ ] Launch → Kingmaker drives the loop end-to-end:
      read → replicate (REA+CLI, byte-for-byte) → ask (improvement questions)
      → improve → receive the finished product

## 3. Live proofs owed (each settles a VM-side caveat)
- [ ] Ollama /v1/systemone live: reflex layer answers real decisions (PR #115/#116
      caveat — everything so far is fakes)
- [ ] Reflex pre-warm: SystemOne warmup schema confirmed against the real endpoint
      (Track B Mac item); first-decision latency, warm vs cold
- [ ] Cold-start bench, real: engine boot, model loads, TTFT with/without pre-warm,
      full cli.mjs import in a complete checkout, first real launch of the wiring
- [ ] Orphan adoption end-to-end: attach to a resident engine, `kingmaker stop`
      on an adopted engine, stop wait-for-exit (Track B items)
- [ ] Co-residency live: pinned reflex seat RSS beside Granite under churn;
      pair total vs the 4.8 GiB wired budget; eviction policy at real lane sites
- [ ] Real 8 GB brain-library bench (the mac-profiles basis is still a simulation —
      "pending" in its own header)
- [ ] Edge0 on the M3: active-set bytes measured (governor math says 2.9 + 2.0 KV
      = 4.9 ≤ 5 GiB cap — vendor numbers are M4 Pro; decode est. ~5–6.5 tok/s).
      Adoption still gated on Robbie's hash/publisher FLAG call
- [ ] Weight-synthesis starter proof on the 8 GB
- [ ] Obscura live-Tor E2E (needs direct egress; VM egress is proxy-mediated)
- [ ] Turbovec bench against the 8 GB gate
- [ ] Unlimited OCR Apple Silicon spike

- [ ] **Tools callable in chat — ALL FOUR MODES (Robbie's order, 2026-10-23 20:24):**
      from the chat bar, tools must actually execute (1) individually,
      (2) as a group in one instruction, (3) as a pipeline, (4) as a production
      loop. Gate evidence: the running 0.4.2 tonight answered a multi-probe
      instruction with the canned capabilities card twice, and "probe GitHub"
      twice plus a version question with "No matching Solomon project was
      found" — no probe ever ran. 4.3 does not pass the sitting unless the
      probe battery (GitHub, Stripe, CRM reads; OpenRouter, Groq, Kimi,
      Ollama test prompts) executes from chat, per item, pass/fail with the
      response or the error.

## 4. After acceptance
- [ ] Site flip at ronininc.org/kingmaker (copy review first — incl. the
      fleet-learning "on by default" correction: it is OFF/opt-in)
- [ ] Jester Episode 7's second gate clears; video-use test unlocks
