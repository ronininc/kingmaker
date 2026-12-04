# Solomon — Supervised On-Box Session (internal release checklist)

> **Installing Solomon for use?** This is not the page you want. Follow [SETUP.md](../../SETUP.md) and its
> [First run](../../SETUP.md#first-run) section. This page is the **maintainer's release checklist**: the
> supervised proofs a release needs on the physical Mac.

Everything that **needs you on the physical Mac** — grants, keys, sign-ins, and the supervised proofs
Claude cannot run remotely — collected into one ordered session. Each step lists the **real command**
(verified against `package.json`) and the **chart bar** it unblocks. Do them top to bottom; later steps
depend on earlier ones. Legend: 🔑 = you grant/sign-in (Claude can't), ▶️ = run this command.

> Run from the root of your clone (after `./install.sh` or `npm run setup`). Most `▶️` steps are non-interactive and Claude can run them
> for you in a session; the 🔑 steps are yours alone (OS dialogs, credentials, live speech).

---

## 1 · Grants & keys (~5 min) — 🔑 you
- [ ] 🔑 **Attach a brain key** — a Claude subscription/key or an `OPENAI_API_KEY` (Settings → Connectors,
      or the env the launcher reads). *Unblocks:* **External Brains** live calls (no code needed).
- [ ] 🔑 **Full Disk Access** for the app running Solomon (System Settings → Privacy & Security → Full Disk
      Access) so it can read `~/Library/Messages/chat.db`. *Unblocks:* **Connectors** (iMessage inbound).
- [ ] ▶️ **Reset polluted mic TCC**, then 🔑 grant the mic when macOS prompts:
      `npm run mac:tcc-reset -- --apply` (without `--apply` it is a dry run). It resets the packaged app's
      `com.ronin.solomon` entries; a dev launch (`npm run desktop:run`) gets its grants through the terminal app
      instead (see [SETUP.md](../../SETUP.md#first-run)). *Unblocks:* **Voice** (see [SOLOMON_MIC_FIX_RUNBOOK] if it re-denies).

## 2 · Local data provisioning — ▶️ run
- [ ] ▶️ **Provision embeddings** (per-box, downloaded from Hugging Face into the directory the desktop app
      reads, `<userData>/runtime/data/models/static-embedding`): `npm run setup -- --models-only`
      *Unblocks:* **Knowledge** (advisory semantic re-rank goes live on this box).

## 3 · Voice live proof — 🔑 you speak once
- [ ] ▶️ **Mic/TCC self-signed proof:** `npm run solomon:mac-selfsigned-tcc-proof`
- [ ] ▶️ **Voice hardware QA:** `npm run solomon:voice-hardware-qa`
- [ ] 🔑 **One live spoken turn** on the packaged, signed app (say a wake-word command). *Unblocks:*
      **Voice** live-maturity (immature→mature). Offline fallback proof (no mic): `npm run solomon:voice-stack-proof`.

## 4 · Connector sign-ins — 🔑 you (once per platform)
- [ ] 🔑 **Sign in once** to each of the 10 social/comms portals through the governed login-once flow so
      the selectors bind to the real inbox (iMessage, SMS, Gmail, WhatsApp, Clover + Instagram, Facebook,
      TikTok, X, LinkedIn, Discord, Telegram, Google Business, Yelp, Nextdoor).
- [ ] ▶️ **Prove connector readiness:** `npm run solomon:connector-capability-readiness-proof`
      *Unblocks:* **Connectors** live selector-tuning.

## 5 · Supervised release proofs — ▶️ run (generates the artifacts the release gate reads)
These emit the proof JSONs under `.test-runtime/proofs/` that `solomon:readiness` requires.
- [ ] ▶️ `npm run solomon:deployment-runtime-proof`
- [ ] ▶️ `npm run solomon:data-leakage-proof`   (#127 tenant isolation)
- [ ] ▶️ `npm run solomon:audit-integrity-proof`
- [ ] ▶️ `node scripts/solomon-loopback-exposure-proof.mjs`   (signed-auth loopback boundary)
- [ ] ▶️ **Supervised gates** (un-defer the packaging/app-launch optionals):
      `SOLOMON_ALLOW_SUPERVISED_APP_LAUNCH=1 SOLOMON_RUN_PACKAGE_GATES=true npm run solomon:aug2-flagship-gate-runner`
      then `SOLOMON_RUN_PACKAGE_GATES=true npm run solomon:tomorrow-deployment-gate`
- [ ] ▶️ **Roll up the gate:** `npm run solomon:readiness:controlled-validation` (local profile; drops the
      public-release-only signing/SaaS holds). For a public release instead: `npm run solomon:readiness`.
      *Unblocks:* **Truth Spine** release-ready aggregate (moves it off structurally-false).

## 6 · Packaged boot + 8GB floor — ▶️ run
- [ ] ▶️ **Build the packaged Mac app:** `npm run package:mac`
- [ ] ▶️ **Clean-install validation:** `npm run solomon:validate:clean-install`
- [ ] ▶️ **Packaged smoke / health:** `npm run solomon:smoke:packaged` then `npm run solomon:packaged-health-proof`
      *Unblocks:* **Runtime** packaged-boot (Mac).
- [ ] ▶️ **Measure the real 8GB floor:** `npm run solomon:tandem-8gb-soak`  *Unblocks:* **Routing** density.
- [ ] ▶️ (optional) autonomy soak baseline: `npm run solomon:autonomy-threshold-soak`  → **Autonomy** (thresholds
      still earn on live traffic, not this soak — this only measures).

## 7 · Final report — ▶️ run
- [ ] ▶️ `npm run solomon:final-release-report`  → the honest release matrix after the above.

## 8 · Needs a 2nd physical device (separate) — 🔑 you provide hardware
- [ ] 🔑 A second machine on the LAN, then ▶️ `npm run test:mesh-2device-acceptance`.  *Unblocks:* **Mesh** capstone.
      No code closes this — it needs the hardware.

---

### What this session does NOT close (by design / hardware — not effort)
- **Autonomy** 99.99%/100% thresholds — earned on **live traffic** over time, plus your Kingmaker
  authorization to ever send/publish/move money. Claude never executes money.
- **CodeGen / Media** throughput — the **8GB ceiling**; real headroom needs a 64GB / Mac Studio class box.

[SOLOMON_MIC_FIX_RUNBOOK]: ../SOLOMON_MIC_FIX_RUNBOOK.md
