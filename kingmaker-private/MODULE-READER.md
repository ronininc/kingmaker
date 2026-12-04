# The Brain Library module reader — design

`lib/module-reader.mjs` is the app-side context assembler the 2026-11-04 training-modules assessment
(`~/workspace/kingmaker-training-modules-assessment-2026-11-04.md`, §5 changes 1–4) called for, built with
the owner's added architecture: **MemPalace selective retrieval with quality-weighted selection**.

## What it does

The Brain Library feed carries model selection and pinned weights. It has no channel that puts text into a
model's context. The reader is that channel. For each session it assembles, in a **fixed order**:

1. **Doctrine core** — every drawer of every `kind: "doctrine"` pack, quality-ranked, budget-capped.
2. **Selected module drawers** — retrieved selectively for the current task (below).
3. **State journal** — the device-local record of prior sessions, summarized to its budget.
4. **The task itself.**

Every assembly returns a full report: what loaded (with relevance, quality and score per drawer), what was
evicted and why, what was refused or skipped, and the token account per segment.

## MemPalace structure

A pack is a markdown file decomposed by headings into a palace:

- `# Wing:` — a domain (crm, vision, core…)
- `## Room:` — a topic inside the wing
- `### Drawer:` — one verbatim chunk; the unit that is loaded or not

A `<!-- km {…} -->` JSON comment hugging a heading attaches metadata to that section (tags, roles, keys,
bench, authority); room metadata is inherited by its drawers. Drawer text is verbatim — the reader never
rewrites a drawer, it only decides whether to carry it.

**Retrieval navigates, it does not scan.** A room opens only if its tags/keys touch the task or a drawer
body carries a task term; unopened rooms are pruned whole. Inside open rooms, drawers below the relevance
floor are pruned. Only survivors are scored and selected.

## Quality-weighted selection

Each drawer resolves quality signals (drawer → room → pack manifest):

- **bench** — bench-proven score against the class reasoning pick (absent = unproven, scored 0.3)
- **authority** — `owner-doctrine` 1.0 · `owner-note` 0.8 · `bench-verified` 0.65 · `reference` 0.4 · `unvetted` 0.15
- **freshness** — decays from the pack's pinned `updatedAt` (~30-day half-life)
- **affinity** — the task's role against the drawer's declared roles

Composite = weighted mean (default weights: bench .45, authority .30, freshness .10, affinity .15 —
configurable per call). Ranking is **relevance × quality**; `maxSources` is only a cap. The fill is greedy
under the segment budget, and whatever does not fit is evicted **lowest-ranked first** and reported — an
over-budget briefing sheds its weakest sources, never its strongest. Flipping the weights flips close
calls: under bench-led weights a bench-proven reference drawer beats an unmeasured owner note; under
authority-led weights it loses. That is the owner's "source quality, not source count" control.

## Budgets

Briefing budgets (tokens) are carved per device class out of the class's measured context
(`lib/mac-profiles.mjs`): 8 GB (4096 ctx) → doctrine 384 / modules 896 / journal 256; 16–24 GB (8192) →
512 / 2048 / 512; 32–48 GB (32768) → 1024 / 6144 / 1024; 64 GB (65536) → 1536 / 12288 / 1536. The 8 GB
class is the binding constraint, as the assessment said. All budgets are overridable per call.

## Integrity and the blank-ship rule

- Every pack is verified against its manifest **SHA-256 pin before it is parsed**. A mismatch refuses the
  pack (reported, session assembles without it) — and if the pack is doctrine, assembly **aborts**
  (`ModuleIntegrityError`): no session is briefed by tampered doctrine.
- Paths escaping the module root are refused. Malformed `km` metadata is ignored, never trusted.
- `audience` defaults to **owner**. A member install skips owner modules before the file is even read, so
  proprietary reasoning modules do not stream to other installs by default. The reason is **exposure**
  (owner correction, 2026-11-04): the library is proprietary but **free** — there is no payment or
  entitlement anywhere in this design, and none should be added. Anything streamed to an install is
  exposed to whoever runs that install; the audience field marks what the owner accepts having exposed.

## Method files: the second content type

The manifest's `methods` section carries **method files** — executable procedures, not briefing text.
Kingmaker's flagship capability is reading a method file and conducting the actions in it; the owner's
updates are then just new method files, and every install runs the same baseline system capable of
digesting and acting on them.

A method file is markdown: `# Method: <title>`, then `## Step: <id>` sections in order, each step's
`km` metadata carrying `needs` (task tags the step is for), `optional`, and `estSeconds`. The reader:

- selects **at most one** method per task (relevance × quality, same signals as drawers);
- loads only the steps the task needs (a step whose `needs` the task doesn't touch is skipped, and says
  why), in **file order** — a procedure is a sequence, never re-ranked;
- under budget pressure sheds *optional* steps only; core steps are never shed (if they alone exceed
  the methods budget, the plan goes over budget and the report flags `overBudget` rather than silently
  breaking the procedure);
- places the result in the fixed order as an **Action plan** segment (after the journal, before the
  task), formatted as numbered steps — an action plan, not prose context;
- verifies and audience-filters methods exactly like modules (`validateMethodsSection`,
  `METHODS_SECTION_SCHEMA`). A tampered method is refused and never planned.

## The plan output

`buildPlan()` wraps assembly into the shape a downstream executor consumes (INTEGRATION.md records the
full target loop): the selected method as an action plan, the class's **weights picks** (per role: tag,
bench tok/s measured on that class, weights pin), **per-section token costs**, and **bench-derived
timing estimates per prep section** — section tokens ÷ the task role's measured gen speed (conservative:
prefill outruns generation), with method steps using their authored `estSeconds` when complete.
Sections stage **in parallel** when the class's `concurrent` (from the catalog) allows, else
**sequentially**; the plan reports both ETAs and the staging decision, which is what an honest ETA
clock displays. Without a bench rate in the catalog, estimates are null — never guessed.

## The Data Sets surface

`lib/brain-library-datasets.mjs` renders the catalog as the Launcher's (existing, blank) **Data Sets**
section's Kingmaker Brain Library dataset, in the exact shape `GET /admin/datasets` serves, with the
item list attached: models/weights, applications, modules, methods and knowledge — each with its
catalog detail (roles/classes, pinned version, size), each offering **download** (pinned local copy,
SHA-256-verified — heavy knowledge resident) or **stream** (on demand — heavy knowledge never resident,
which decentralizes the burden off weak machines). Knowledge, modules and methods stream **through
Kingmaker**; the rest through the library feed. Audience filtering applies to the list itself: owner
items are not listed on member-facing surfaces. No pay gate exists anywhere in the surface.

## The state journal

Device-local JSON (`kingmaker.state-journal/1`) beside the app — **never in the repo stream**, because the
repo is owner-committed only and installs cannot write there. At session end the app appends decisions,
rejections (item + reason) and pending items. Assembly re-feeds a deterministic summary: pending carried
forward first (deduped, newest first), then decisions, then rejections, fitted to the journal budget with
any overflow counted, not silently dropped. The file itself is capped at 50 sessions.

## The manifest: a `modules` section for library.json

Proposed as `MODULES_SECTION_SCHEMA` in `lib/module-reader.mjs` (same JSON-Schema style as
`LIBRARY_JSON_SCHEMA`); each entry: `id, purpose, path, sha256, version, kind (pack|doctrine), order,
roles, tokenCost, updatedAt, audience (default owner), quality {bench, authority}`. Pinned and versioned
like weights: if `main` moves, every install's reasoning changes — a deliberate, recorded event.
`validateModulesSection(library)` returns the problems list; a module without a hash pin is unmanaged
text and never loads.

## What this does not do

It does not train anything: packs change no weights (the assessment §4). It gives continuity of *posture*
identically every session, and — through the journal — continuity of *record*. Adapter/LoRA "modules", if
any ever exist, are a different form and already have a path: the weights feed itself.
