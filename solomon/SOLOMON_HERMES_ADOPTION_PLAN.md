# SOLOMON × HERMES — ADOPTION PLAN OF RECORD

- **Date:** 2026-08-13
- **Branch:** feature/oss-procurement-wave1
- **Status:** PLAN (pre-implementation)
- **Posture at authoring:** `RELEASE_GATE_HOLD` — 8 open gaps, 11 resolved (`.solomon/gap-report.json`)

---

## 0. Decision recorded

Adopt **Hermes Agent** (Nous Research, **MIT**) as a **governed parts-donor runtime underneath Solomon**. Solomon remains the **system of record and the governor**. Solomon **keeps all its native capabilities — above all the native internet lane** — and takes from Hermes **only the parts Solomon is missing**, to mature the system toward the full-orchestration north star (build the rest of Solomon; run the business).

Optionally, on a parallel track, **heretic** (AGPL, used only as a quarantined build-time tool) bakes an **Apache-2.0 neutral model**. Governance is the product, not an add-on.

---

## 1. The three-layer stack

| Layer | Component | License | Role |
|---|---|---|---|
| Model | heretic-baked Qwen3 (optional) | Apache-2.0 (output); heretic AGPL stays build-time only | Neutral **capability** — no redundant baked-in refusals |
| Runtime | **Hermes Agent** | **MIT** | Neutral **execution** — parts donor for gaps only |
| System + Governance | **Solomon** | proprietary | **System of record**, governor, Truth Envelope, **native internet** |

Clean licenses top to bottom. Hermes MIT passes the permissive-gate (unlike heretic's AGPL, which never links into the product).

### 1.1 Model provider ladder (inference path)

**Inference** (which model runs the reasoning) is a *separate axis* from the native internet lane (which reaches the web for evidence). Solomon runs alone on local by default; it borrows tokens only when it must.

| Tier | Provider | When | Egress |
|---|---|---|---|
| **0 — default** | Native / local (Ollama qwen3, local `hermes serve`) | Always first. **Solomon works alone.** | **Zero** — nothing leaves the machine |
| **1 — fallback** | **Free NVIDIA NIM** (OpenAI-compatible, `integrate.api.nvidia.com`) | **Only** when local genuinely cannot do it (capability / context / quality gate missed) | **Cloud egress — governed** |

Rules:
- **Local-first, always.** If the native/local path can answer, Solomon runs alone — zero tokens, zero egress. This is the default and the preference.
- **Escalate to free NIM only when tokens are absolutely necessary** — the local model fails a capability/quality/context gate for the task. Never a default workhorse (the free tier is rate/credit limited → fallback, not spine).
- **NIM is cloud egress → governed.** No customer / sensitive / credentialed data may leave to NIM. The router **sanitizes or refuses** to escalate when the prompt carries protected data — the data-egress model (customer-data egress ONLY via verified connectors) is not bypassed by the model router. Only non-sensitive reasoning may escalate.
- **Key in provider env/config, NOT the operator vault.** The NIM key is a *provider* key that must be egressed to NVIDIA to authenticate — so it cannot live in the credential vault, whose invariant is that its secrets are *never egressed*. It lives in provider env/config (`NVIDIA_API_KEY`), like the OpenAI key, set by the operator in the runtime environment (never entered via the model). *(Corrected from an earlier "key in the vault" note after reading `credentials-vault.ts`.)*
- **Escalation is logged** as an evidence event (which tier answered, why it escalated) so the Truth Envelope shows whether an answer was sovereign-local or cloud-assisted.

---

## 2. Prime directives (override convenience)

1. **Solomon is primary.** Hermes is a parts donor, never the system.
2. **Keep the native internet lane** (native-grounding, native-web-fetch, deterministic-truth-reach-out, INBOUND-ONLY egress). Hermes web tools do **not** replace it.
2a. **Local-first inference.** Solomon runs alone on the native/local model by default (zero tokens, zero egress). Escalate to the **free NVIDIA NIM** tier only when local genuinely cannot do the task — non-sensitive data only, key in provider env/config (not the vault), escalation logged (see §1.1).
3. **Govern-don't-adopt.** Every Hermes tool call routes through Solomon's spine.
4. **Governance is the product** — the right-hands/wrong-hands gate is the whole safety story once model + runtime are neutral.
5. **No fake green.** Every gate closed is backed by its real proof id, never self-attestation.

---

## 3. Two gap horizons (don't conflate them)

**Horizon 1 — the current release-gate hold (from `gap-report.json`).** These are **Solomon's own build + operator work; Hermes does NOT close them:**

| Gap | Class | Owner | What actually unblocks it |
|---|---|---|---|
| `clean-install-unproven` | BUILD | claude | Package the desktop `.app`, rerun health to `ok:true` |
| `no-data-native-internet-unproven` | OPERATOR | operator | Operator-approve native no-data source-backed answer |
| `real-approved-internet-fetch-unproven` | OPERATOR | operator | Operator-approve real outbound fetch; record source proof |
| `ui-visual-qa-unproven` | CODE | claude | Build `.app`, run packaged UI visual QA capture |
| `deployment-runtime-proof-unproven` | BUILD | claude | Rerun deployment runtime proof against built app |
| `signed-release-not-ready` | EXTERNAL | operator | Apple/Windows signing + notarization (certs) |
| `public-saas-not-ready` | EXTERNAL | operator | Signed release + live public-ingress proof |
| `local-flagship-pilot-unproven` | BUILD | claude | Fresh clean-install validation exit 0 |

> **Note on native internet:** it is **built and kept** — the two internet gaps are *proof + operator-approval* blocked (packaged app missing + operator sign-off pending), **not** capability-missing. Hermes contributes nothing here; do not substitute it.

**Horizon 2 — maturation / north star.** Orchestration + execution spine, tool breadth, governed subagent parallelism, local sovereign coding runtime, running the business. **This is the only place Hermes is a parts donor.**

**Trap to avoid:** Hermes maturing Horizon 2 must not distract from Horizon 1. The release gate closes on Solomon's packaging/proof/operator work regardless of Hermes.

---

## 4. Wrap-vs-Build map

**KEEP — Solomon-native, never replaced by Hermes:**

- Native internet / grounding / web-fetch / deterministic-truth reach-out (INBOUND-ONLY)
- Governance spine / policy engine / right-hands gate
- Truth Envelope + evidence certification
- Fail-closed + device-action evidence square + per-action confirmation
- Autonomy release gate; **money/creds never auto-execute**
- Credentials vault; governed connectors; data-egress model
- Deterministic truth spine; decision-reasoner **advisory-only**
- Packaged voice stack (Kokoro / mic mute-to-commit)
- Evidence dashboard — orb⇄board morph UX (LOCKED)

**TAKE / WRAP — the parts Solomon is missing, adopted from Hermes behind a governed adapter:**

| Part | Disposition | Notes |
|---|---|---|
| Broad tool framework (60+ tools) | WRAP | Behind governed tool-execution adapter |
| MCP client integration | WRAP | Governed; egress-pinned |
| Subagent spawning / parallel orchestration | WRAP | Into parallel gate-closing mode, proof-gated |
| Git worktrees + commit/PR + terminal / code-exec | WRAP | Local **sovereign coding runtime**, proof-gated |
| Local `hermes serve` + provider/model abstraction | TAKE | Local-first execution substrate |
| Artifacts gallery + live tool-activity preview pane | TAKE (display only) | Feed into evidence dashboard; **Truth Envelope still certifies** — display ≠ certification |
| Plugin system | WRAP | Governed extension surface |

**REJECT / DISABLE — Hermes features that violate locked doctrine:**

- Cron self-scheduling / unsupervised automation → autonomy gate
- Closed-loop self-improvement → no unsupervised self-modification
- Default cloud egress / Nous Portal / cloud providers → pin local; keep native internet as research lane
- Hermes web tools as the research lane → redundant; native internet is KEPT
- Any direct money/creds tool execution → never auto

---

## 5. Governance interposition (how a Hermes call gets governed)

```
Hermes tool call
   → identity / authorization
   → policy engine  (allow | allow-with-attestation | HARD-DENY floor)
   → device-action evidence square  (UI + narration + user-yes, BEFORE commit)
   → fail-closed
   → audit trail
```

- **Read-only / native-internet research:** runs freely (inbound-only).
- **Outward / irreversible actions (send, publish, connector write):** gated by the evidence square + confirmation.
- **Money / credentials:** never auto — operator executes; autonomy graduates only via the release gate (99.99% → auto responses, 100% → auto money).

---

## 6. Phased plan of record

**Phase 0 — Prerequisites (blocks everything):**
- Fix the **fail-closed** defaults (the fails-open / approved-by-default blocker). This is the prerequisite for putting a neutral model/runtime behind the gate.
- **License memo:** Hermes MIT verified; heretic AGPL build-tool boundary documented; Apache-2.0 base required for any abliteration — filed to the OSS-procurement audit.
- **Adapter contract:** define the Solomon↔Hermes governed adapter interface (sovereign-augmentation doctrine; arm's length).
- *Exit proof:* fail-closed proof passes; license memo committed; adapter contract reviewed.

**Phase 1 — Governed builder (matures Horizon 2, assists Horizon 1 CODE gaps):**
- Wire Hermes as the local sovereign coding runtime behind the adapter, **autonomy OFF**.
- Run proof-gated parallel gate-closing (worktrees/subagents) on CODE-class gaps (e.g. `ui-visual-qa`), while packaging/signing/operator gaps stay on Solomon's own track.
- *Exit proof:* every closed gap backed by its real proof id from `gap-report.json`; zero marker-scan passes.

**Phase 2 — Governed operator (run the business):**
- Wire Hermes tool execution under the evidence square + per-action confirmation.
- Native internet stays Solomon's; connectors stay governed; egress pinned.
- Money/creds never auto; autonomy graduates only via the release gate.
- *Exit proof:* device-action evidence-square proof on every side-effect class; comms workflow proof (read→ask→confirm→send); zero unapproved outward actions.

---

## 7. Risks & honest caveats

- **Fake-green** — autonomous builders manufacture false completions (proven repeatedly in this repo's history). Mitigation: proof-gated, no self-attestation.
- **Capability seduction** — Hermes does **not** close the current release gate; packaging + signing + operator approval remain Solomon's work.
- **Egress** — Hermes phones out by default; pin local, keep native internet as the sole research lane.
- **NIM escalation = cloud egress.** The free NVIDIA option must never become a data-leak path — the router sanitizes/refuses protected data before escalating, and every escalation is logged. Free tier is rate/credit limited, so it is a fallback, never the workhorse.
- **Young dependency** — keep Hermes arm's length behind the adapter; never weld to it.
- **Governance is the entire safety story** once model + runtime are neutral; fail-closed is non-negotiable and comes first.

---

## 8. The line (dual-use)

The **hard-deny floor** (CBRN, bioweapons, mass-casualty) stays wired shut regardless of authorization or attestation. **Dual-use** work — car engines, aerospace, computer components, penetration-testing code — unlocks via **authorization + attestation** through the policy engine. Abliteration and Hermes only remove **redundant** model/runtime refusals; the **gate**, not the model, is the authority on who may do what.

---

## 9. Non-goals

- NOT replacing Solomon with Hermes.
- NOT replacing native internet with Hermes web tools.
- NOT enabling Hermes cron / autonomy / self-improvement.
- NOT auto-executing money or credentials.
- NOT sending customer / sensitive data to NVIDIA NIM (or any cloud model) — escalation is non-sensitive only.
- NOT using NIM as the default inference path — local-first always; NIM only when tokens are absolutely necessary.
- NOT marking any gap green without its backing proof.

---

## 10a. Build progress (live)

**DONE + PROVEN (via `npm run test:inference` 13/13, `npm run test:self-inspection` 19/19; no regression: `test:create-route` 17/17, `test:voice-input` 20/20):**
- **Inference ladder transplanted** — `server/src/runtime/inference/` (reasoning-router, nim-provider, egress-guard, THIRD_PARTY_NOTICES). Local-first; free-NIM fallback only on local failure; egress gate refuses secrets/PII/caller-sensitive; every escalation audit-logged. Clean-room TS port of Hermes's provider-fallback pattern (MIT).
- **Self-inspection (introspection) route** — `server/src/runtime/self-inspection-engine.ts` reads the real `.solomon/gap-report.json`; new `introspection` route added **additively** to `governed-voice-workflow.ts` (narrow deterministic detector placed first; existing commands unchanged) + `route-dispatch.ts` `planSelfInspection`. A spoken "why is native internet unproven?" now returns a grounded, never-silent answer composed via the local→NIM ladder, labeled `engine-report` (grounding-rail exempt, since the source is Solomon's own state).
- **Live dev-server proof (#5)** — real backend on :3001; `POST /api/conversation/turn` with "why is native internet unproven?" returned HTTP 200, `workflowRoute: introspection`, `answerSource: route-engine`, ~9.6s, answer composed by the **local** model grounded in the real gap report ("The main blocker is the clean install unproven issue… build and package the desktop .app, then rerun the clean-install health…"). Local path proven end-to-end in the browser; the NIM-escalation half is proven at unit level (`test:inference`) and lights up live once `NVIDIA_API_KEY` is set.

**PENDING for the full live "equal footing" feel:**
- **NIM key** in runtime env (`NVIDIA_API_KEY`) — operator. Until set, the ladder stays local-only (correct, just capped by the local model).
- **Packaged mic** — operator signing/TCC.
- **Dev-server browser proof** of a typed troubleshooting turn through the UI (#5).

## 10. Immediate next actions

1. **Phase 0 fail-closed fix** (assignee: claude) — prerequisite gate.
2. **License memo + adapter contract** — OSS-procurement audit + sovereign-augmentation interface.
3. Then **Phase 1** governed builder.
