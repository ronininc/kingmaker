# W4 Pipeline Prior — Design & Proof

Fix for the one known W4 defect (`BUILD-REPORT.md` §W4 / headline failure):
on the weights hunter's verbatim reel phrasing (`hunter-reel-long`), the
mapper ranked `weights-hunter:reel-conductor` #2 behind
`custom-skill:local-founder-metric-reel` and failed safe into a
clarification. The brief: a **domain/pipeline prior** — when a phrasing
describes a pipeline/process, methods that *are* pipelines rank ahead of
methods that merely share vocabulary. No special-casing: nothing in code
or data names the hunter, either method, or the failing phrase.

## Diagnosis — exactly which terms flip the ranking (before)

Per-term breakdown of the failing request (`test/diagnose.js`, replicating
the mapper's scoring against the pre-fix index):

| | reel-conductor | founder-metric-reel |
|---|---|---|
| raw score | 18.11 | 20.89 |
| length adj | ×0.998 (121 terms) | ×0.947 (149 terms) |
| **adjusted** | **18.1 (#2)** | **19.8 (#1)** |

Shared evidence (cancels out): `reel` 4.70 (phrase "short phone videos"),
`screen` 2.63, `card` 2.27 (phrase "on the screen"), `wrote~write` typo
1.70, `past~post` typo 0.84, `car~card` typo-synonym 0.53.

reel-conductor's unique evidence: `armor` 2.00 (literal, idf 1.0 — the
story's own content word), `word` 1.45, `own` 1.15, `road~read` typo 0.84.
Founder-metric-reel's unique evidence: `big` 1.85, `house` 1.76, `break`
1.76, `short~shoot` **typo** 1.70, `part` 1.16 — all weight-1 description
words (plus one coincidental typo) accumulated from its long prose body.
The request's words describe the *source material* (a story about a road
and a house) and the *process* ("break it up into the parts with the short
words that go up on the screen") — founder-metric-reel wins on the story
words; the process words (`card` at description weight 1) were scored as
incidental prose even though `card` is one of reel-conductor's declared
stages. Two structural facts the old scorer could not see:

1. reel-conductor's contract is a fixed chain of named stages —
   `intake → hook → beats → cards → caption → claim-check → hold`,
   "The order is fixed" — but its stage labels were indexed at ordinary
   description weight (1), like any prose word.
2. Nothing distinguished "the speaker named the method's machinery"
   from "the speaker's words coincidentally occur in the method's prose".

## The mechanism (three parts, all general)

### 1. Index time — declared-pipeline marker (`src/build-index.js`)

`derivePipeline(entry)` runs at index build and stores
`entry.pipeline = { stages: [...] }` (or `null`). A method *is* a pipeline
only when its own data declares a fixed stage chain:

- **(a)** every declared contract step is a bare stage label (≤ 2 content
  tokens — `intake`, `governor gate`), with ≥ 4 steps. Sentence-form steps
  (`Pick the metric.`, `Read the intent first.`) are operating
  instructions, not stage names, and never qualify; or
- **(b)** the method's own text writes the chain out with arrows
  (`intake → hook → beats → …`), ≥ 3 nodes.

The stage vocabulary is the labels/chain nodes **as written**. A hyphenated
label is one stage name (`claim-check`); its parts are *not* stage
vocabulary — see "Overreach caught by the negative cases" below.

Deliberately strict — it under-claims. Census over the real 331-method
index: it flags **exactly 2** — the two weights-hunter method files, the
only entries authored as fixed-order stage pipelines. (At a looser 75%
label threshold, heading lists misread as steps — media-library,
code-reviewer's "pass" headings, a tool list — creep in; that is why the
line sits at 100%.) Founder-metric-reel is **not** flagged: its steps are
sentences and it declares no chain.

For flagged entries, stage stems already present in the term table are
raised to **trigger-grade field weight 2** (from the description weight 1
contract steps normally get): a pipeline's stage labels are its declared
machinery, not prose, so a request naming a stage scores it like a
trigger word. Verified on rebuild: same 331 entries, IDF byte-identical,
zero term changes anywhere except stage stems 1→2 on the two flagged
entries.

### 2. Request time — the prior (`src/mapper.js`)

For a flagged candidate, a **stage hit** = a canonical term the speaker
produced as literal or phrase evidence, matched exactly (no typo reads,
no synonym inferences), that is one of the candidate's stage stems. When
the candidate also stands on real evidence, it earns:

```
prior = 0.75 × min(distinct stage hits, 3)
      + 0.5 if the phrasing carries process-sequencing language
```

Sequencing language is data, not code: `processPhrases` in
`data/synonyms.json` (`step by step`, `in stages`, `one by one`,
`break it up`, `in order`, `hand off`, …). It only ever amplifies a
structural stage match; on its own it scores nothing.

**Gates — the prior re-ranks, it never selects:**

- the candidate must be a declared pipeline (marker above);
- ≥ 1 stage named in the speaker's own words (literal/phrase, non-typo);
- base (pre-prior) adjusted score ≥ `AMBIG_FLOOR` (5) — a method that
  merely shares vocabulary with a process description gets nothing;
- eligibility is computed on the **base score only** (path (d) included):
  prior points can never make a candidate eligible;
- magnitude is bounded (max 2.75) and inference-grade — below one strong
  phrase hit, far below the name-grade evidence that drives selection.

The prior is recorded in the candidate's evidence array
(`origin: "pipeline-prior"`, naming the stages hit and any process
phrase), and `baseScore`/`prior` are exposed on every ranked candidate.

### 3. Ambiguity interplay (`src/mapper.js`)

The clarification margin is proportional (20%), so at the high totals a
long phrasing produces it would swallow any bounded prior and make the
prior decorative — ranking #1 yet still clarifying, which is precisely
the old outcome (see "After" below: without this rule the fixed case
still clarifies at 19.8 vs 22.2). Rule: a rival with **no** structural
corroboration of its own forces a clarification against a prior-backed
leader only if its own reading of the request beats the leader's
**unpriored** base score. A rival that out-evidences the pipeline still
clarifies (or outranks it outright); rivals that are themselves
prior-backed are compared as before. Non-pipeline leaders are untouched.

## Why this is general, not a fix for one phrase

- No method id, phrase, or word from the failing case appears in code.
  The marker is derived from each method's own contract/text at index
  time; the prior fires for any flagged method, present or future,
  whenever any speaker names its stages in plain words.
- Both flagged pipelines are exercised by the battery: the hunter's
  verbatim story phrasing (reel-conductor), a stage-naming phrasing
  (reel-conductor again, disjoint evidence), and an everyday-words
  description of the *other* pipeline (engine-ops).
- The negative cases carry the same process vocabulary the positives
  rely on; outcomes there are byte-identical to the unmutated requests.

## Overreach caught by the negative cases (design iteration, on record)

The first version of the stage vocabulary also split hyphenated labels
into parts (`claim-check` → `claim`, `check`). Negative probing killed
it: in "…go through the options one by one, **check** each one **in
order**", the everyday verb *check* impersonated the claim-check stage —
reel-conductor collected a stage hit, a stage-weight raise on `check`,
and the sequencing amplifier, jumping to #2 at 11.5 in a shopping
request. A speaker saying "check" has not named the claim-check stage.
The split was removed; hyphenated labels are single stage names. The
regression case is unaffected (its stage hit is `card`, a full label).

One disclosed side effect of the stage field-weight raise: it lifts the
`card` term for *all* match kinds on reel-conductor, including the
pre-existing inference-capped typo path (`drive` → car ~ card), worth
+0.52 in the breakdown below. That is the mapper's standing rule
(inferences cap at field weight 2) applied to a now-heavier field —
accepted and recorded, not hidden.

## Before / after on the regression case (`hunter-reel-long`)

| | before | after |
|---|---|---|
| reel-conductor base | 18.1 | 20.9 |
| reel-conductor prior | — | +1.25 (1 stage hit: `card`; + sequencing "break it up") |
| **reel-conductor final** | **18.1 (#2)** | **22.2 (#1)** |
| founder-metric-reel | 19.8 (#1) | 19.8 (unchanged; prior 0 — not a pipeline) |
| outcome | clarification (FMR named first) | **selected: reel-conductor** |

Base delta (+2.8 raw) is the stage field-weight raise on `card`:
2.27 → 4.54 (+2.27), plus the disclosed +0.52 inference-path effect
above. Selection is then decisive under the ambiguity rule: FMR's 19.8
does not beat reel-conductor's *unpriored* 20.9, so it cannot hold the
structurally corroborated leader to a clarification.

## Battery proof (`test/run-battery.js`, real index, 331 methods)

- **Before:** 27 cases → **26/27 strict hits**; sole failure
  `hunter-reel-long` (clarification, founder-metric-reel first).
- **After, original 27:** **27/27 strict hits.** Outcome mix moved by
  exactly the fixed case (selected 15→16, clarification 9→8, no-method
  3→3). No previously-passing case regressed.
- **After, extended battery (31 cases): 31/31 strict hits** —
  19 selected, 9 clarification, 3 no-method; plan-harness checks
  unchanged (code-reviewer plan, missing-input behaviour identical).

New fixture cases added (`test/battery.json` v1.1.0):

| case | kind | result |
|---|---|---|
| `pipeline-engine-plain` — the *other* pipeline (engine-ops) described in everyday words, stages paraphrased ("work out what it is… read what its format says… report back") | selected engine-ops @ 25.4, next rival 13.5 | PASS |
| `pipeline-reel-stages-plain` — reel-conductor invoked by pure stage vocabulary ("plan the beats, put short words on the cards, write the caption, check every claim…") | selected reel-conductor @ 33.6 vs founder-metric-reel 18.1 | PASS |
| `neg-pipeline-vocab-shopping` — *negative*: shopping-mixer request + full sequencing tail ("step by step… one by one, in order") | clarification, candidates live-page-checks + shopping — **identical outcome to the unmutated case**; no pipeline method in the top 5 | PASS |
| `neg-pipeline-vocab-groceries` — *negative*: groceries reorder + sequencing tail | selected groceries @ 8.5 outright; no pipeline method in the running | PASS |

## What host assembly must do to pick this up

Changed files (all inside `w4-colloquial/`):

- `src/build-index.js` — `derivePipeline()` + stage field-weight raise;
  exported for reuse. **The derivation lives in the build step**: any
  future `node src/build-index.js` re-run regenerates
  `data/method-index.json` (and `data/index-receipt.json`) with the
  `pipeline` field intact. Do not hand-edit the index JSON.
- `src/mapper.js` — prior, gates, ambiguity interplay, `baseScore`/`prior`
  on ranked output (additive — `map()`'s result shape otherwise unchanged;
  `src/plan.js` consumes it as before, verified by the battery's plan
  checks).
- `data/synonyms.json` — new `processPhrases` list (data layer; extend
  there, never in code).
- `data/method-index.json`, `data/index-receipt.json` — regenerated by
  the build step above.
- `test/battery.json` (v1.1.0, +4 cases), `test/run-battery.js`
  (unchanged), `test/BATTERY-REPORT.md`, `test/battery-results.json` —
  regenerated proof artifacts; `test/diagnose.js` — the per-term
  breakdown tool used for the diagnosis above.

No wiring changes: `invoke_colloquial` / `method_plan` interfaces are
untouched, and this lane stays manifest-ready exactly as §W4 of the build
report describes — live registration remains the release's single wiring
pass on the host.

## Known limits (named, not hidden)

- The marker under-claims by design: a genuine pipeline written with
  sentence-form steps and no arrow chain is not flagged and gets no
  prior. Flagging it would require reading intent into prose — the
  census shows the looser line misfires on heading lists.
- The prior needs at least one stage named in the speaker's own words.
  A process description that paraphrases *every* stage away from the
  method's vocabulary (the hunter case nearly does — only `card`
  survives) gets only the field-weight benefit, not the prior's full
  weight.
- Stage stems from multi-word labels are the label's individual words
  (`deep work` → `deep`, `work`); individually common words can
  therefore be stage vocabulary for a flagged method. The gates
  (base ≥ 5, literal/phrase-only, bounded size) are what keep that
  from mattering — both negative cases exercise exactly this surface.
