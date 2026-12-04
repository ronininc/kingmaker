# UPDATE INVENTORY — tonight's doctrine vs. the consolidated tree

Order: Robbie, 2026-10-30 03:44 MST — "You're going to have to update Kingmaker
and the CRM and you're going to have to finish out making the goddamn protection
extension for devices in the family so that the armor script actually applies
to them."

Scope: `~/workspace/kingmaker-consolidated-build/` (W1–W5, frozen for release
assembly) measured against the doctrine Robbie set tonight (2026-10-30,
01:55–03:44), plus the Kingmaker update and the CRM update states. CRM is
covered at inventory depth only — the CRM fix lane is separately active; its
tree was not touched. Stop-lines honored throughout: no armor-covered folder
inspected, no key-lifecycle act, no assembly, no deploy, no Solomon code read
or imported.

States: **IN TREE** (cite file/test) · **PARTIAL** (what exists + what's
missing) · **ABSENT** (build needed).

---

## A. Tonight's doctrine

### A1. Conversation, not command — the owner interface is a conversation
**PARTIAL.**
- In tree: W4 colloquial method invocation — plain-language mapping over 331
  methods with clarification-instead-of-misexecution on ambiguity
  (`w4-colloquial/src/mapper.js`, battery 26/27, `w4-colloquial/test/BATTERY-REPORT.md`);
  W1 chat-summon is a universal, non-disableable condition on every daemon
  (`w1-box/src/conditions.mjs`, `registry.mjs`).
- Missing: (1) semantic intent classification as Kingmaker product code —
  question vs. order vs. approval, read for meaning; tonight it exists only
  as CRM-side surface work (the fix lane's talk-box scope, §C). (2) The
  intent-agnostic approval path: reserved-set unparking in-tree is a
  file-drop owner release record (`w5-churn/lib/gate.mjs`; W1 parks record
  the class + an `owner-word` requirement with no flow built) — nothing
  classifies a spoken/written "anything that equals get-it-done" into a
  release. (3) The conversational surface for voice is A3 (absent).
- Build needed: an intent-classification layer at the W1/W4 seam (the
  colloquial mapper is its natural host) + an approval-execution flow that
  consumes it. Assembly-phase work, not a patch to frozen lanes.
- **COMPLETION NOTE (2026-10-30, W4 completion pass):** items (1) and (2)
  are now IN TREE. (1) `w4-colloquial/src/intent.js` — the semantic intent
  classifier as Kingmaker product code (question/order/approval/unclear,
  topic routing, reserved-set screen; compositional, no phrase tables),
  battery 43/43 including the verbatim production failure and the
  approval paraphrase set with negatives. The invocation router
  (`src/invoke.js`) and the HUNT door (order-with-no-method → accepted
  bounty + research escalation, per the 2026-10-30 bounty doctrine) ride
  with it; invoke battery 9/9. (2) The intent-agnostic approval path:
  W4 `src/approval.js` mints `kingmaker.intent-approval/1` records; W5
  `release_parked_intent` releases ambiguous parks on them and refuses
  every reserved-set category by name — the file-drop record remains the
  only release for reserved acts. W5 suite 20/20. A1 remains PARTIAL
  only on (3): the voice surface is A3.

### A2. Tool selection is the system's job
**PARTIAL.**
- In tree: the mechanism exists in three pieces — W3 best-bot routing over
  the 256-desk registry with reasoned top-5 breakdowns
  (`w3-routing/src/router.mjs`, `scoring.mjs`; 18/18, commits `b2adcc3` ·
  `507f388` · `4adc563` · `ea08fce`); W4 method mapping (A1); W1 selective
  wake (`w1-box/src/box.mjs`).
- Missing: the single live conductor wiring that makes selection one act
  instead of three contractual seams (BUILD-REPORT: seams pairwise
  test-asserted, no joint run, no brain on this VM to register against);
  W4's known misrank defect (`hunter-reel-long`, headline failure in
  BUILD-REPORT) still open — a domain/pipeline prior is the named fix.
- Build needed: the release wiring pass (already scoped) + the W4 prior.
- **COMPLETION NOTE (2026-10-30, W4 completion pass):** the W4 prior is
  DONE and the inventory claim above was stale when written — the prior
  landed in the original build window (W4 commit `ef93055`,
  `W4-PRIOR-DESIGN.md`) and the headline was never reconciled. Verified
  by reproduction this pass: pre-prior battery 26/27 (misrank present)
  → HEAD extended battery 31/31, `hunter-reel-long` selected
  weights-hunter:reel-conductor; negative controls byte-identical.
  BUILD-REPORT carries a dated addendum recording the correction. A2
  remains PARTIAL for one reason only: the live conductor joint run
  (single selection act across W3/W4/W1) is still absent — it belongs
  to the release wiring pass / install-time host pass, and the W4
  assembled run (6/6, FIXTURE-GRADE) is not a substitute for it.

### A3. Phone-borne voice runtime (two pickups, intent-agnostic)
**ABSENT — and the SPEC is stale against tonight's doctrine.**
- The frozen SPEC mandates "8 GB profile: NO voice components" and
  BUILD-REPORT confirms "nothing in W1–W5 adds voice." Tonight Robbie
  qualified the rule: no LOCAL voice on the 8 GB seat; the paired phone
  carries the voice runtime (speech + call transport), the Mac stays the
  brain. Both directions: command call in (owner dictates orders),
  approval call out (owner answers with intent, per A1).
- In tree that it can hang from: W1's summon/ask surfaces and the reserved
  set's parking records are the Kingmaker-side endpoints a phone call would
  drive; the K Office call-request seam exists CRM-side (§C).
- Build needed: phone voice seat + call flows, in the Kingmaker install
  phase (post-proof per Robbie's sequencing). The SPEC's no-voice line
  needs an amendment at assembly so the freeze record doesn't contradict
  the doctrine.

### A4. Weights pool gold standard (flagship bar; verification running separately)
**PARTIAL — bar set by the owner, applied outside the tree; gate code absent.**
- The bar (Robbie, 2026-10-30): industry-standard benchmarks + his engines
  end-to-end on varied tasks (research, coding, multi-step), margins over
  flagship references, task-speed + parallel-minting measures; adoption
  only on a pass.
- State of the proof: the weights-hunter tree (`~/workspace/weights-hunter/`)
  holds the machinery and partial artifacts (`registry/` bindings,
  `wiring/WIRING-INVENTORY.md`, `runner.mjs`, `verify-runner.mjs`,
  `e2e-runner.mjs`, `channel-fallback-runner.mjs`, `mint-runner.mjs`,
  `runs/`) and the verification is that lane's live work. At inventory time
  (2026-10-30 ~03:50 MST) a tree search (ollama-models pruned) found **no
  landed RUN-REPORT.md or VERIFY-REPORT.md file** — the verdict belongs to
  the running lane and is not this inventory's to state.
- In the consolidated tree: BUILD-REPORT already marks the model-layer seam
  open — hunter winners integrate into W1/W4 "when its report lands, before
  the release freezes." No pool-adoption gate implementing the gold
  standard exists as code anywhere in this tree.
- Build needed (on the verification verdict + owner's adoption word): the
  adoption gate + model-layer wiring into W1/W4. Nothing here pre-judges
  the verdict.

### A5. Titan Engine + ComfyUI / Stable Diffusion art stack
**ABSENT from the tree (vetting complete, outside it).**
- `~/workspace/titan-engine/art-stack-vetting.md` is done: ComfyUI GPL-3.0
  (from its LICENSE file), run unmodified as a separate local process,
  bot-driven via its `/prompt` + `/ws` + `/history` API, weights licenses
  stated separately (SD 1.5 RAIL-M; SDXL RAIL++-M; Turbo/SVD-XT Stability
  Community License with a registration step), 8 GB scope split (SD 1.5
  imagery + short AnimateDiff video native; SDXL animation / SVD-XT belong
  on a bigger-memory family node), defaults buffs named.
- The Titan Engine itself (Godot, Blender, the open-source Adobe stack,
  ComfyUI/SD) has no packaging in this build root; the Studio surface that
  fronts it is CRM-side (§C).
- Build needed: engine-room packaging at assembly (install = later phase);
  nothing in W1–W5 requires change for it — the Studio's production tracks
  dispatch through W1 jobs once wired.

### A6. LittleBrother active pentest capability (Shannon-class)
**ABSENT — queued by the owner's sequencing (after the current proof).**
- The passive stack exists outside this tree: `~/workspace/littlebrother/`
  — public methods `domainLookup`, `webRecon`, `ipLookup`, `usernameLookup`,
  `emailFormatCheck` (`lib/methods-public.mjs`); tap-gated full methods
  `personLookup`, `phoneLookup` (`lib/methods-full.mjs`); hash-chained
  audit (`lib/audit-log.mjs`); funnel dials all null, `AWAITING-OWNER`
  (`methods/funnel-dials.json` — a standing owner item, unchanged tonight).
- The capability decision is made (Robbie, 2026-10-30): wanted, because
  pen-testing is a marketed service; risk-out terms — full tool vetting
  first, LB governance (audit chain, kill switch, fail-closed),
  authorization-gated targets only, no autonomous execution, keys
  vault-side; integration as a peer tool under the same tool-calling
  contract as Ghidra / Reverse Engineer Anything / CLI Anything.
- Build needed, in order: Shannon vetting (not yet run) → active-scan
  extension under LB governance. Kingmaker-side lane; nothing Solomon is
  imported (K/S separation).

### A7. Comms channel fallback (DM → email → LittleBrother-found email)
**ABSENT from the tree.**
- No comms floor exists in W1–W5. The pieces live elsewhere: LB's
  `emailFormatCheck` / `usernameLookup` (A6) for the find step; the CRM
  comms surfaces (§C) for DM/email handling; and the in-tree pattern to
  reuse — W3's router is a channel-agnostic best-fit selector whose shape
  the fallback policy mirrors (try best channel, fall to next, park on the
  reserved set).
- Build needed: a comms bucket daemon + the fallback policy as method
  code, wired at assembly. Inbound/outbound DM + email handling itself is
  CRM/engine scope (§C), inventory-noted only.

---

## B. The Kingmaker update (the consolidated release itself)

**IN TREE — the five workstreams are complete and coordinator-verified:**
| Workstream | Commits | Proof |
|---|---|---|
| W1 The Box | `0ba4d5f` | 21/21 + verdict-grade E2E re-run (summon, report chaining, idle proof, reserved parking, long-job handle) |
| W2 Safe-box MD intake | `47dd3af` | 36/36 + hostile-battery E2E (7 named refusal reasons, zero leakage) |
| W3 CRM fallback routing | `b2adcc3` `507f388` `4adc563` `ea08fce` | 18/18 + 18 receipted runs on the real 256 registry |
| W4 Colloquial invocation | `1a035fb` `4556e00` | 331-method index; battery 26/27 strict |
| W5 Churn autonomy | `fad6188` `1d8d73b` | 16/16 + real mint chain E2E, trap jobs parked fail-closed |
| W6 Family protection extension | `43c4c03` | 14/14 — added tonight, §D |

**PARTIAL (assembly-phase, already named in BUILD-REPORT):** the
assembled-unit joint run (seams are contractual, not executed jointly); live
registration into a running Kingmaker brain (no runtime on this VM — the
release's single wiring pass on the host); the weights model layer (A4);
the dock/account rail deploy (staging complete at `~/workspace/ronininc-crm-dock/`,
owner's single tap with the release); Agents256 → paid Resources listing
(gated on end-to-end proof on real projects, unchanged).

**ABSENT (tonight's additions, post-freeze):** A3 phone voice, A5 Titan
packaging, A6 LB pentest extension, A7 comms fallback, and the A1/A2
completion work (intent classification + approval flow + W4 prior). These
fold into the same release by Robbie's consolidation order; none of them
reopens a frozen lane's internals — they land at the seams the lanes left.

---

## C. The CRM update (inventory depth only — fix lane separately active)

- **Agentic layer: merged + deployed.** PR #374 merged `crm-agentic-layer`
  into main at `a1f5ec8f`; Robbie deployed Worker `f09a4ce2` (2026-10-30).
  My signed-in live walk (03:28–03:38 MST) verified: Station framing, ask
  queue (28, self-reconciled), bucket manning board 83/83 no gaps, K Office
  team chat + call buttons, Studio workbench, mic hold-state with a spoken
  failure message instead of silence.
- **Open defects from that walk, all folded into the active fix lane**
  (branch `crm-charts-fix`, tree `~/workspace/crm-charts-fix-build/`, not
  touched by this inventory): (1) talk-box obedience — a question was again
  filed as ORDER · PROPOSED (03:38) instead of answered in place; (2)
  Settings → Connections & Keys holds no key rows — the one key home is
  empty, real connector blocks live in a separate Setup & Connectors app;
  (3) Market charts read a near-empty slice (industry "Not Recorded 1")
  against 1,851 website leads with the industry field populated. The fix
  lane's scope per Robbie tonight: obedience first, then the one graph
  surface (color-coded breakdown + search + bucket-scoped search —
  "Google for my CRM"), then the Settings key home; renders gate the merge.
- **Not yet live:** W3's CRM fallback routing — the 5-step deploy wall in
  BUILD-REPORT stands (`router-mcp.ts` landing, `/mcp/router` mount,
  availability producer, owner-tap deploy, smoke + governed live turn).
  The dock rail (§B) likewise awaits the release tap; its staging tree
  documents its own landing (`ronininc-crm-dock/INTEGRATION.md`) including
  the still-open account↔installation binding table.
- **Carried note:** the agentic build's four esbuild-bundled test suites
  await a clean re-run when the VM write path is healthy (close-out
  record: byte-identical to their mid-build green run). This inventory's
  own session found shell writes working again (probes + git + node all
  wrote cleanly), which the parent can use to schedule that re-run — it is
  the fix lane's tree, so the re-run is theirs to fire.
- **Tonight's doctrine on the CRM side:** A1 (talk-box classification) is
  the fix lane's first scope item; A3's call seam exists as K Office
  call-request buttons with the voice transport named as a Kingmaker-side
  seam (the phone runtime, A3, is what fills it); A5's Studio tracks and
  A7's comms surfaces are CRM faces whose engines are §A items.

---

## D. Family protection extension

**Was ABSENT — the gap Robbie named. Build started tonight:** new
workstream `w6-family-armor/` in this build root (commit `43c4c03`,
14/14 tests). Design in `w6-family-armor/DESIGN.md`; wiring state in
`w6-family-armor/WIRING-INVENTORY.md`. In brief: a family registry under
the installation's one signer pin (second signer refused in code);
enrollment carrying public identity + CRM pairing reference only
(private-shaped fields refused by name); admission that **halts at
AWAITING-OWNER-SIGNATURE**; apply packages addressed to one device's
identity that **halt at AWAITING-ARMOR-SEAL**; a loader-shaped apply plan;
coverage receipts with a gap list that names any active-but-uncovered
device; revocation with epoch advance, its list publishing likewise halted
at signing. Every signing/sealing step is the owner's tap or the armor
lane's act at assembly — the mechanism is built around those halts, never
through them.

---

## E. What this inventory queues (assembly order + owner taps)

Build order implied: (1) verification verdict → A4 adoption wiring;
(2) A1/A2 completion at the W1/W4 seams + W4 prior fix; (3) W6 assembly
integration (device runner, real sealer/signer injection, CRM binding,
revocation carriage); (4) A3 phone voice in the install phase; (5) A5/A6/A7
engine work in their lanes. Owner taps standing in the queue, by name: the
consolidated release deploy (one tap, incl. dock rail + W3 mount); the
first family admission signature and the first armor seal when a real
device enrolls; the SDXL-Turbo/SVD weights registration (Stability license
step, A5); LittleBrother funnel dial values (already outstanding); the
Shannon vetting go-ahead after the proof (A6).
