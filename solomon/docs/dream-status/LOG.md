# Distance to the Dream — weekly status log

Newest entry on top. One entry per weekly refresh (see [RUNBOOK.md](./RUNBOOK.md)). Every number is
`solid = banked on origin/main` / `hatched = proven, PR not yet on main` — git-verified, not PR labels.

Chart: https://claude.ai/code/artifact/1fa77377-cd72-449a-aff4-f2ffbee094fd

## 2026-10-02 — overall 78 banked / 78 projected (14 engines; was 73 / 74 at the 09-15 draw)
- **Banked to main since the last refresh** (`origin/main` @ `360d72a7`, 54 PRs #176–#232, each merge commit git-verified as an ancestor of `origin/main`):
  - **#197** banked the 09-15 hatched wave: ghost-os Mac control, the win-condition engine and the render-fidelity planner. Routing, Connectors, Media and Autonomy caps are now solid.
  - **#185** closed **pass ②**: slot stall, ack fail-closed, gated Gmail send (14/14). It also closed **pass ③**: delegated sources promoted to verified (25/25).
  - Truth Spine 92→95: the `/evaluate` hold (#185), the #127 tenant edge (#186), four guardrails now enforcing (#188), and session-bound tenant + no self-approval (#222/#223).
  - Runtime 74→80: setup and provisioning (#193/#195), first-run (#189), the Mac re-audit (#222–#225) and a fresh bare-Mac install that works (#227).
  - Evidence 72→78: the delta-stream (#185), the center screen (#196), the CCTV pair (#218), the dashboard redesign (#230) and live-web control (#232).
  - CodeGen 64→69: the code-asset library (#187), editing existing projects (#212) and local coding agents (#221).
  - Ext Brains 82→87: pass ③, vault key handoff (#214), playbooks + overflow lane (#228) and Poe (#229).
  - Knowledge 80→84 (#185, #187, #208, #215). Spatial 67→71: reearth terrain 33/33 (#187).
  - **Voice 63→70**: conversation mode (#190/#194), the runtime (#196), Kokoro cold-load (#206), the voice-gated surface 8/8 (#221), and the arming root cause (#231).
- **In flight (proven, PR not on main):** #234: voice arms (package refuses a runtime that won't arm; `speech_warm_ready` live on the operator's Mac), Voice +3; God's Eye cameras 800 → 12,617, Spatial +2. Not drawn: #238/#237 (draft); #239/#236/#235/#233 (proofs not re-run). ⚠ merged-but-not-on-main: only #182 (superseded by #183 on 09-02). Nothing to reconcile.
- **Re-scoped:** Mesh → **Home Base & Distribution** (09-25 doctrine: no compute offload, keyed to the device). 52→56 for scan-to-pair (#219) and the Kingmaker maturity gate (#209).
- **Still the frontier:** merge #234, then a full live spoken governed turn on the signed app with the spoken path wired into every lane. After that: the release-ready gate + a semantic output check, Windows packaged boot, and the phone ↔ home-base streaming link.

## 2026-09-02 — overall 73 banked / 73 projected (14 engines)
- **Banked to main this week** (`origin/main` @ `74a4e4f2`): the full 09-02 delegation wave landed.
  Via #177–#181: CRM game map; terse answer contract (14/14); comms money-loop fix (10/10);
  agentic-engineering knowledge field (188 claims, 73/73); the 10-connector completeness-enforced
  registry; external-brain spine + Claude/ChatGPT runner. **Via #183 (landed 2026-09-02):** the AI
  model playbook (8 models, 17/17), the five delegation guts (lane · egress · verify · grounding ·
  distill), the integration, and the user-gate (22/22). New engine "External Brains" is now solid at
  82; Autonomy 64→67, Evidence 70→72, Connectors 77→87, Knowledge 76→80, Truth Spine 92→93.
- **Pass ① (land the delegation stack on main) — DONE.** Verified by `git ls-tree origin/main` +
  `git merge-base --is-ancestor fb828bb5 origin/main`, not the PR label. Note: an earlier draft this
  day drew these hatched during a fetch race — the #183 merge had not yet propagated to `origin/main`
  when the evidence script ran (it correctly flagged the discrepancy; a re-fetch confirmed the landing).
- **Truth Spine — still open** (audited this week): `/evaluate` ignores REQUIRE_REVIEW (parity gap vs
  `/turn`); retrieval/tool-call/tool-result/styled rails built but unwired; no semantic OUTPUT check;
  a #127 tenant-fallback edge on grounded-* routes. The `voice-runtime.ts` tenant regression the old
  note blamed is **fixed**; `releaseReady:false` is by-design (needs a supervised host).
- **Still the frontier — 2 passes to voice:** ② connector hardening (Gmail-send caller · ack
  send-gates · browser-slot) · ③ promote delegated sources UNVERIFIED→verified. Then voice.
